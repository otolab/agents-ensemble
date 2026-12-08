"""Exercise the built CLI through Windows ConPTY, including a competing instance."""
import hashlib
import json
import os
import select
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from winpty import PtyProcess
from winpty.enums import Backend

node, cli = sys.argv[1:]


def start(env, args):
    # pywinpty treats integer 0 as an unspecified backend before converting it.
    return PtyProcess.spawn([node, *args], env=env, dimensions=(40, 160), backend=str(Backend.ConPTY))


def read_until(process, marker, timeout=30):
    output = ''
    deadline = time.monotonic() + timeout
    while marker not in output and time.monotonic() < deadline:
        if select.select([process.fileobj], [], [], 0.1)[0]:
            try:
                output += process.read(8192)
            except EOFError:
                break
        elif not process.isalive():
            break
    if marker not in output:
        raise AssertionError(f'missing {marker!r}, output={output!r}')
    return output


def finish(process, timeout=30):
    output = ''
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if select.select([process.fileobj], [], [], 0.1)[0]:
            try:
                output += process.read(8192)
            except EOFError:
                break
        elif not process.isalive():
            break
    if process.isalive():
        raise AssertionError(f'process timed out, output={output!r}')
    return process.exitstatus, output


def cleanup(process):
    if process.isalive():
        os.kill(process.pid, signal.SIGTERM)
        finish(process)
    process.close(force=True)


probe = start(os.environ.copy(), ['-e',
    'console.log("CONPTY_IS_TTY=" + Boolean(process.stdin.isTTY && process.stdout.isTTY))'])
try:
    read_until(probe, 'CONPTY_IS_TTY=true')
    code, _ = finish(probe)
    assert code == 0, code
finally:
    cleanup(probe)

for action in ('complete', 'cancel', 'kill'):
    with tempfile.TemporaryDirectory(prefix='ensemble-workspace-conpty-') as temp:
        root = Path(temp).resolve()
        workspace = root / 'operator-agents' / 'test'
        workspace.mkdir(parents=True)
        (root / 'operator-agents.config.yaml').write_text(
            'version: 1\ndefaultProfile: test\ncommon:\n  conductor:\n'
            '    backend: pi\n    model: smoke-model\nprofiles:\n  test: {}\n',
            encoding='utf-8',
        )
        canonical = subprocess.check_output(
            [node, '-e', 'process.stdout.write(require("node:fs").realpathSync(process.argv[1]))', str(workspace)],
            encoding='utf-8',
        )
        digest = hashlib.sha256(canonical.encode('utf-8')).hexdigest()
        journal = workspace.parent / f'.ensemble-workspace-move-{digest}.json'
        journal.write_text('corrupt journal', encoding='utf-8')
        env = {**os.environ, 'ENSEMBLE_USER_ROOT': str(root)}
        process = start(env, [cli, 'operator-workspace-maintain', '--profile', 'test'])
        try:
            read_until(process, 'type COMPLETE')
            other = start(env, [cli, 'operator-agent', '--profile', 'test', '--new'])
            try:
                code, output = finish(other)
                assert code == 1 and 'Could not acquire operator workspace lock' in output, (code, output)
            finally:
                cleanup(other)
            if action == 'kill':
                os.kill(process.pid, signal.SIGTERM)
            else:
                process.write('COMPLETE\r\n' if action == 'complete' else 'cancel\r\n')
            code, output = finish(process)
            assert journal.exists() == (action != 'complete'), (action, output)
            if action != 'kill':
                assert code == 0, (action, code, output)
            if action != 'complete':
                verify = start(env, [cli, 'operator-workspace-maintain', '--profile', 'test'])
                try:
                    read_until(verify, 'type COMPLETE')
                    verify.write('cancel\r\n')
                    code, output = finish(verify)
                    assert code == 0 and journal.exists(), (code, output)
                finally:
                    cleanup(verify)
        finally:
            cleanup(process)
    print(f'ConPTY {action}: ok', flush=True)

# Exercise the explicit-config CLI path with a long workspace, including cancel
# and a later successful completion. Node creates and removes the fixture so
# Python's own Windows path handling does not determine the result.
with tempfile.TemporaryDirectory(prefix='ensemble-workspace-explicit-') as temp:
    setup = r'''
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const hash = value => createHash('sha256').update(value).digest('hex');
const root = path.join(process.argv[1], 'long-workspace-root-'.repeat(8));
fs.mkdirSync(root, { recursive: true });
const config = path.join(root, 'alternate.yaml');
fs.writeFileSync(config, 'version: 1\n');
const scope = hash(fs.realpathSync(config));
const workspace = path.join(root, 'operator-agents', '.config-scopes', scope, 'test');
const legacy = path.join(root, 'operator-agents', 'test');
fs.mkdirSync(workspace, { recursive: true });
fs.mkdirSync(legacy, { recursive: true });
const journal = dir => path.join(path.dirname(dir), `.ensemble-workspace-move-${hash(dir)}.json`);
const alternateJournal = journal(fs.realpathSync(workspace));
const legacyJournal = journal(fs.realpathSync(legacy));
fs.writeFileSync(alternateJournal, 'alternate journal');
fs.writeFileSync(legacyJournal, 'legacy journal');
console.log(JSON.stringify({ root, config, alternateJournal, legacyJournal }));
'''
    fixture = json.loads(subprocess.check_output([node, '-e', setup, temp], encoding='utf-8'))
    env = {**os.environ, 'ENSEMBLE_USER_ROOT': fixture['root']}
    args = [cli, 'operator-workspace-maintain', '--profile', 'test', '--config', fixture['config']]
    try:
        # Temporary diagnostic: compare the CLI process environment and resolved path.
        print('fixture=' + json.dumps(fixture), flush=True)
        diagnostic = r'''
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
(async () => {
  const config = process.argv[1];
  const canonical = await fs.realpath(config);
  const scope = createHash('sha256').update(canonical).digest('hex');
  const root = process.env.ENSEMBLE_USER_ROOT;
  const workspace = path.join(root, 'operator-agents', '.config-scopes', scope, 'test');
  let stat;
  try { stat = { directory: (await fs.lstat(workspace)).isDirectory() }; }
  catch (e) { stat = { code: e.code, message: e.message }; }
  console.log(JSON.stringify({root, config, canonical, scope, workspace, stat}));
  console.log('DIAGNOSTIC_END');
})().catch(e => { console.error(e); process.exitCode = 1; });
'''
        probe = start(env, ['-e', ' '.join(diagnostic.splitlines()), fixture['config']])
        try:
            print('pty diagnostic=' + read_until(probe, 'DIAGNOSTIC_END'), flush=True)
            code, output = finish(probe)
            assert code == 0, (code, output)
        finally:
            cleanup(probe)
        for action in ('cancel', 'complete'):
            process = start(env, args)
            try:
                read_until(process, 'type COMPLETE')
                process.write('COMPLETE\r\n' if action == 'complete' else 'cancel\r\n')
                code, output = finish(process)
                assert code == 0, (action, code, output)
            finally:
                cleanup(process)
            verify = r'''
const fs = require('node:fs');
const [alternate, legacy, action] = process.argv.slice(1);
if (fs.existsSync(alternate) !== (action === 'cancel')) throw Error('unexpected alternate journal state');
if (fs.readFileSync(legacy, 'utf8') !== 'legacy journal') throw Error('legacy journal changed');
'''
            subprocess.run([node, '-e', verify, fixture['alternateJournal'], fixture['legacyJournal'], action], check=True)
    finally:
        subprocess.run([node, '-e', 'require("node:fs").rmSync(process.argv[1], {recursive: true, force: true})', fixture['root']], check=True)
    print('ConPTY explicit-config long workspace cancel and complete: ok', flush=True)
