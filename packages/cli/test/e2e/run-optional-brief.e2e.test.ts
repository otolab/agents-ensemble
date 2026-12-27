import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { setProjectTrust } from '@agents-ensemble/core';

const loader = fileURLToPath(new URL('../process-fixtures/non-tui-closing-loader.mjs', import.meta.url));

const ptyRunner = String.raw`
import errno, os, pty, select, signal, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
def stop(signum, frame):
    try: os.kill(pid, signal.SIGKILL)
    except ProcessLookupError: pass
    os.waitpid(pid, 0)
    sys.exit(128 + signum)
signal.signal(signal.SIGTERM, stop)
while True:
    ready, _, _ = select.select([fd, sys.stdin.fileno()], [], [], 0.05)
    if fd in ready:
        try: data = os.read(fd, 8192)
        except OSError as error:
            if error.errno != errno.EIO: raise
            data = b''
        if data: os.write(sys.stdout.fileno(), data)
    if sys.stdin.fileno() in ready:
        data = os.read(sys.stdin.fileno(), 8192)
        if data: os.write(fd, data)
    ended, status = os.waitpid(pid, os.WNOHANG)
    if ended:
        sys.exit(os.waitstatus_to_exitcode(status))
`;

async function runFixture(
  args: string[],
  options: { tty?: boolean; envMessage?: string } = {},
): Promise<{ code: number | null; output: string }> {
  await mkdir('../../.tmp', { recursive: true });
  const root = resolve(await mkdtemp('../../.tmp/run-optional-brief-'));
  const userRoot = resolve(root, 'user');
  setProjectTrust(root, true, { userEnsembleRoot: userRoot });
  const command = [process.execPath, loader, 'run', ...args, '--repo-root', root, '--conductor-cwd', root];
  const env = {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    ENSEMBLE_USER_ROOT: userRoot,
    ENSEMBLE_OPERATOR_MESSAGE: options.envMessage ?? '',
    CLOSING_FIXTURE_HOME: userRoot,
    CLOSING_FIXTURE_MODE: 'run-input',
  };
  const child = options.tty
    ? spawn('python3', ['-u', '-c', ptyRunner, ...command], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(command[0]!, command.slice(1), { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout!.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr!.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const closed = new Promise<number | null>((resolveClose, reject) => {
    child.once('error', reject);
    child.once('close', resolveClose);
  });
  const waitFor = async (text: string, start = 0) => {
    const deadline = Date.now() + 10_000;
    while (!output.slice(start).includes(text)) {
      if (child.exitCode !== null || Date.now() >= deadline) {
        throw new Error(`Did not see ${text}; output: ${output}`);
      }
      await new Promise(resolveWait => setTimeout(resolveWait, 25));
    }
  };
  try {
    if (options.tty) {
      await waitFor('FIXTURE_POST_LOOP');
      expect(child.exitCode).toBeNull();
      child.stdin!.write('later instruction');
      await waitFor('later instruction');
      child.stdin!.write('\r');
      await waitFor('FIXTURE_SEND "later instruction"');
      const closeStart = output.length;
      child.stdin!.write('/close');
      await waitFor('/close', closeStart);
      child.stdin!.write('\r');
    } else {
      child.stdin!.end();
    }
    const code = await Promise.race([
      closed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`CLI timed out: ${output}`)), 15_000)),
    ]);
    return { code, output };
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await rm(root, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === 'win32')('ensemble run optional brief', () => {
  it('delivers --message after the no-brief kickoff through the operator queue', async () => {
    const result = await runFixture(['--message', 'do this task']);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('No brief was provided. Wait for the operator');
    expect(result.output).toContain('FIXTURE_SEND "do this task"');
  }, 20_000);

  it('keeps a TTY open without a brief until a later operator instruction', async () => {
    const result = await runFixture([], { tty: true });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('No brief was provided. Wait for the operator');
    expect(result.output).toContain('FIXTURE_POST_LOOP');
    expect(result.output).toContain('FIXTURE_SEND "later instruction"');
  }, 20_000);

  it('keeps the positional brief and message form', async () => {
    const result = await runFixture(['brief.md', 'existing instruction']);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('Follow the brief in Prepared Materials');
    expect(result.output).toContain('FIXTURE_SEND "existing instruction"');
  }, 20_000);

  it('accepts the existing environment message without a brief', async () => {
    const result = await runFixture([], { envMessage: 'from environment' });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('FIXTURE_SEND "from environment"');
  }, 20_000);

  it.each([
    { args: ['brief.md', 'positional', '--message', 'option'], envMessage: undefined, error: 'Cannot use --message together with a positional operator message' },
    { args: ['--message', 'option'], envMessage: 'environment', error: 'Cannot use a CLI operator message together with ENSEMBLE_OPERATOR_MESSAGE' },
  ])('rejects conflicting message sources', async ({ args, envMessage, error }) => {
    const result = await runFixture(args, { envMessage });
    expect(result.code).toBe(1);
    expect(result.output).toContain(error);
    expect(result.output).not.toContain('FIXTURE_SEND');
  }, 20_000);
});
