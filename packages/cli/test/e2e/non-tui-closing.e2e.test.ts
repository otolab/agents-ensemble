import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const loader = fileURLToPath(new URL('../process-fixtures/non-tui-closing-loader.mjs', import.meta.url));

async function rpc(path: string, text: string): Promise<{ result?: { queued: boolean }; error?: { message: string } }> {
  return new Promise((resolveRpc, reject) => {
    const socket = net.createConnection(path);
    let response = '';
    socket.on('connect', () => socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'operator.message.send', params: { text } })}\n`));
    socket.on('data', chunk => { response += chunk; if (response.includes('\n')) { socket.destroy(); resolveRpc(JSON.parse(response)); } });
    socket.on('error', reject);
  });
}

async function runFixture(command: 'issue' | 'run', mode: string, message?: string) {
  const root = await mkdtemp('../../.tmp/closing-process-');
  const repo = resolve(root);
  const home = resolve(root, 'home');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-qm', 'init']);
  const args = command === 'issue'
    ? ['issue', 'https://github.com/org/repo/issues/1', ...(message ? [message] : [])]
    : ['run', 'brief.md', ...(message ? [message] : [])];
  args.push('--repo-root', repo, '--conductor-cwd', repo, '--max-turns', '1');
  if (command === 'issue') args.push('--worktree', 'in_repo', '--no-github-monitor');
  try {
    return await new Promise<{ code: number | null; stdout: string; stderr: string; before?: boolean; lateError?: string; socketExisted?: boolean; socketRemoved?: boolean }>((ok, fail) => {
      const child = spawn(process.execPath, [loader, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: {
        ...process.env, TMPDIR: root, HOME: home, CLOSING_FIXTURE_HOME: home, CLOSING_FIXTURE_MODE: mode, GITHUB_TOKEN: 'fixture-token',
      } });
      let stdout = ''; let stderr = ''; let lines = '';
      let before: boolean | undefined; let lateError: string | undefined; let socketPath: string | undefined; let socketExisted: boolean | undefined;
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk; lines += chunk;
        const parts = lines.split('\n'); lines = parts.pop()!;
        for (const line of parts) {
          if (line.startsWith('FIXTURE_SOCKET ')) { socketPath = line.slice('FIXTURE_SOCKET '.length); socketExisted = existsSync(socketPath); }
          if (line.startsWith('FIXTURE_BOOTSTRAP_SOCKET ')) {
            socketPath = line.slice('FIXTURE_BOOTSTRAP_SOCKET '.length);
            void rpc(socketPath, 'PRIVATE_QUEUED_UDS_TEXT').then(reply => { before = reply.result?.queued; child.stdin.write('continue\n'); }, fail);
          }
          if (line.startsWith('FIXTURE_CLOSING_SOCKET ')) {
            const path = line.slice('FIXTURE_CLOSING_SOCKET '.length);
            void rpc(path, 'PRIVATE_LATE_UDS_TEXT').then(reply => { lateError = reply.error?.message; child.stdin.end('continue\n'); }, fail);
          }
        }
      });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      const timer = setTimeout(() => { child.kill('SIGKILL'); fail(new Error(`child timed out: ${stdout}\n${stderr}`)); }, 15_000);
      child.on('error', error => { clearTimeout(timer); fail(error); });
      child.on('close', code => { clearTimeout(timer); ok({ code, stdout, stderr, before, lateError, socketExisted, socketRemoved: socketPath === undefined ? undefined : !existsSync(socketPath) }); });
      if (mode !== 'uds') child.stdin.end();
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}

describe.skipIf(process.platform === 'win32')('non-TUI CLI closing process', () => {
  it.each(['issue', 'run'] as const)('%s exits naturally after a completed limit', async command => {
    const result = await runFixture(command, 'idle');
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain('[closing]');
    expect(result.stderr).toContain('connection close: confirmed');
    expect(result.stdout).toContain('FIXTURE_CONDUCTOR_CLOSE');
  }, 20_000);
  it.each(['issue', 'run'] as const)('%s reports accepted one-shot input remaining in its own queue', async command => {
    const secret = 'PRIVATE_OPERATOR_FIXTURE_TEXT';
    const result = await runFixture(command, 'idle', secret);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain('operator queue=1');
    expect(result.stdout).toContain(`operator> ${secret}`);
    const closingLines = result.stderr.split('\n').filter(line => line.startsWith('[closing]')).join('\n');
    expect(closingLines).not.toContain(secret);
  }, 20_000);
  it.each([
    ['issue', 'active', 0], ['issue', 'stop-fail', 2], ['issue', 'close-fail', 2],
    ['run', 'active', 0], ['run', 'stop-fail', 2], ['run', 'close-fail', 2],
  ] as const)('%s tracks worker stop and close (%s)', async (command, mode, code) => {
    const result = await runFixture(command, mode);
    expect(result.code, result.stderr).toBe(code);
    expect(result.stdout).toContain('FIXTURE_CANCEL');
    expect(result.stdout).toContain('FIXTURE_STOP_PROMPT');
    expect(result.stdout).toContain('FIXTURE_CLOSE');
    if (mode === 'stop-fail' || mode === 'close-fail') expect(result.stdout).toContain('FIXTURE_FORCE_TEARDOWN');
    else expect(result.stdout).not.toContain('FIXTURE_FORCE_TEARDOWN');
    expect(result.stdout + result.stderr).not.toContain('PRIVATE_STOP_RESPONSE');
  }, 20_000);
  it.each([
    ['issue', 'disposer'], ['issue', 'phase-workers'], ['issue', 'phase-conductor'],
    ['run', 'disposer'], ['run', 'phase-workers'], ['run', 'phase-conductor'],
  ] as const)('%s naturally exits after %s cleanup failure', async (command, mode) => {
    const result = await runFixture(command, mode);
    expect(result.code, result.stderr).toBe(2);
    expect(result.socketExisted).toBe(true);
    expect(result.socketRemoved).toBe(true);
    expect(result.stdout).toContain('FIXTURE_CLOSE');
    expect(result.stdout).toContain('FIXTURE_CONDUCTOR_CLOSE');
    expect(result.stderr).toContain('[closing]');
    expect(result.stdout + result.stderr).not.toContain('PRIVATE_PHASE_FAILURE');
    expect(result.stdout + result.stderr).not.toContain('PRIVATE_DISPOSER_FAILURE');
  }, 20_000);
  it.each(['issue', 'run'] as const)('%s rejects a late UDS input and removes the socket', async command => {
    const result = await runFixture(command, 'uds');
    expect(result.code, result.stderr).toBe(0);
    expect(result.before).toBe(true);
    expect(result.lateError).toMatch(/shutting down/);
    expect(result.socketRemoved).toBe(true);
    expect(result.stderr).toContain('operator queue=1');
    const closingLines = result.stderr.split('\n').filter(line => line.startsWith('[closing]')).join('\n');
    expect(closingLines).not.toContain('PRIVATE_QUEUED_UDS_TEXT');
    expect(result.stdout + result.stderr).not.toContain('PRIVATE_LATE_UDS_TEXT');
  }, 20_000);
  it.each(['issue', 'run'] as const)('%s reports a closing exception without its body', async command => {
    const result = await runFixture(command, 'closing-exception');
    expect(result.code, result.stderr).toBe(2);
    expect(result.stderr).toContain('[closing]');
    expect(result.stdout).toContain('FIXTURE_CONDUCTOR_CLOSE');
    expect(result.stdout + result.stderr).not.toContain('PRIVATE_CLOSING_EXCEPTION');
  }, 20_000);
  it('keeps the ordinary pre-session error exit', async () => {
    const result = await runFixture('issue', 'ordinary-error');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('fixture ordinary error');
  }, 20_000);
});
