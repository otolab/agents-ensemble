import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const coreDir = path.join(repoRoot, 'packages', 'core');

// POSIX only: Windows has no executable bit, and the builtin Pi runtime uses
// the .cmd launcher there.
const posix = process.platform !== 'win32';

test(
  'packed @agents-ensemble/core keeps the POSIX wrapper executable without a bin',
  { skip: !posix },
  async () => {
    const dest = mkdtempSync(path.join(os.tmpdir(), 'core-pack-mode-'));
    try {
      execFileSync('pnpm', ['pack', '--pack-destination', dest], {
        cwd: coreDir,
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      const tarballs = readdirSync(dest).filter((name) => name.endsWith('.tgz'));
      assert.equal(tarballs.length, 1, `expected one tarball, got ${tarballs}`);
      const tarball = path.join(dest, tarballs[0]);
      const manifest = JSON.parse(
        execFileSync('tar', ['-xOf', tarball, 'package/package.json'], { encoding: 'utf8' }),
      );
      assert.equal(manifest.bin, undefined, 'core must not expose a bin');
      const entries = execFileSync('tar', ['-tf', tarball], { encoding: 'utf8' }).split('\n');
      for (const name of ['extension', 'judge', 'observation', 'session-context', 'json-projection', 'prompt', 'verdict']) {
        assert.ok(entries.includes(`package/dist/pi/model-judge/${name}.js`), `packed judge module missing: ${name}`);
      }
      assert.ok(entries.includes('package/assets/pi/pi-cli-env-wrapper.cmd'), 'Windows launcher missing');
      execFileSync('tar', ['-xf', tarball, '-C', dest]);
      const runtime = await import(pathToFileURL(path.join(dest, 'package/dist/acp/pi-runtime.js')).href);
      assert.equal(realpathSync(runtime.resolveBundledPiJudgeExtensionPath()), realpathSync(path.join(dest, 'package/dist/pi/model-judge/extension.js')));
      const permission = JSON.parse(execFileSync('tar', ['-xOf', tarball, 'package/assets/pi/permission-config.json'], { encoding: 'utf8' }));
      assert.deepEqual(permission, { permission: { '*': 'ask' }, authorizerChain: ['ensemble-model-judge'] });
      const list = execFileSync('tar', ['-tvf', tarball], { encoding: 'utf8' });
      const wrapperLine = list
        .split('\n')
        .find((line) => line.endsWith('package/assets/pi/pi-cli-env-wrapper.sh'));
      assert.ok(wrapperLine, `wrapper not found in tarball:\n${list}`);
      assert.match(
        wrapperLine,
        /^-rwxr-xr-x/,
        `packed wrapper must have mode 0755: ${wrapperLine}`,
      );
    } finally {
      rmSync(dest, { recursive: true, force: true });
    }
  },
);

test('POSIX launcher restores the Pi home, forwards argv and removes its internal env', { skip: !posix }, () => {
  const dest = mkdtempSync(path.join(os.tmpdir(), 'pi-launcher-env-'));
  try {
    const fixture = path.join(dest, 'pi fixture.mjs');
    writeFileSync(fixture, `process.stdout.write(JSON.stringify({argv: process.argv.slice(2), env: process.env}));`);
    const wrapper = path.join(coreDir, 'assets', 'pi', 'pi-cli-env-wrapper.sh');
    const env = {
      ...process.env,
      ENSEMBLE_PI_PROJECT_TRUSTED: undefined,
      HOME: '/worker home', USERPROFILE: '/worker profile',
      ENSEMBLE_PI_CLI_NODE: process.execPath,
      ENSEMBLE_PI_CLI_EXECUTABLE: fixture,
      ENSEMBLE_PI_PERMISSION_EXTENSION: path.join(dest, 'permission extension.ts'),
      ENSEMBLE_PI_SANDBOX_EXTENSION: path.join(dest, 'sandbox extension.ts'),
      ENSEMBLE_PI_JUDGE_EXTENSION: path.join(dest, 'judge extension.js'),
      ENSEMBLE_PI_CLI_HOME: '/operator home',
      ENSEMBLE_PI_CLI_USERPROFILE: '/operator profile',
      PI_ACP_PI_COMMAND: wrapper,
      ENSEMBLE_PI_RESUME_SESSION_ID: 'saved-session',
      ENSEMBLE_PI_RESUME_CWD: '/saved cwd',
    };
    const result = JSON.parse(execFileSync(wrapper, ['--mode', 'rpc', '--session', '/path with spaces'], { env, encoding: 'utf8' }));
    const prefix = ['-e', path.join(dest, 'sandbox extension.ts'), '-e', path.join(dest, 'judge extension.js'), '-e', path.join(dest, 'permission extension.ts')];
    const args = ['--mode', 'rpc', '--session', '/path with spaces'];
    assert.deepEqual(result.argv, [...prefix, '--no-approve', ...args]);
    for (const [trust, flag] of [['0', '--no-approve'], ['1', '--approve']]) {
      const trustedResult = JSON.parse(execFileSync(wrapper, args, { env: { ...env, ENSEMBLE_PI_PROJECT_TRUSTED: trust }, encoding: 'utf8' }));
      assert.deepEqual(trustedResult.argv, [...prefix, flag, ...args]);
    }
    assert.equal(result.env.HOME, '/operator home');
    assert.equal(result.env.USERPROFILE, '/operator profile');
    assert.equal(result.env.ENSEMBLE_PI_RESUME_SESSION_ID, 'saved-session');
    assert.equal(result.env.ENSEMBLE_PI_RESUME_CWD, '/saved cwd');
    for (const name of ['ENSEMBLE_PI_CLI_NODE', 'ENSEMBLE_PI_CLI_EXECUTABLE', 'ENSEMBLE_PI_PERMISSION_EXTENSION', 'ENSEMBLE_PI_SANDBOX_EXTENSION', 'ENSEMBLE_PI_JUDGE_EXTENSION', 'ENSEMBLE_PI_CLI_HOME', 'ENSEMBLE_PI_CLI_USERPROFILE', 'PI_ACP_PI_COMMAND']) {
      assert.equal(result.env[name], undefined, `${name} must not reach Pi`);
    }
    const direct = spawnSync(wrapper, [], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
    assert.notEqual(direct.status, 0);
    assert.match(direct.stderr, /builtin Pi Node\.js executable was not configured/);
  } finally {
    rmSync(dest, { recursive: true, force: true });
  }
});
