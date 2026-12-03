import { describe, expect, it } from 'vitest';
import { SessionLogger } from '../conductor/session/session-logger.js';
import { spawnAcpProcess } from './acp-process.js';
import { AcpBridge } from './acp-bridge.js';
import { AcpSessionConfigOptionError } from './acp-client.js';
import type { AcpProcessDiagnostic } from './acp-process-diagnostics.js';

const STDERR_AFTER_STDIN_EOF_SCRIPT = [
  'process.stderr.write("ACP_CHILD_READY\\n");',
  'process.stdin.resume();',
  'process.stdin.once("end", () => {',
  '  process.stderr.write("HARNESS_TEST_STDERR_CAPTURE\\n");',
  '  process.stderr.write("LOGGER_STDERR_LINE\\n");',
  '});',
].join('\n');

const SIGTERM_STDERR_SCRIPT = [
  'process.on("SIGTERM", () => {',
  '  process.stderr.write("ACP_SIGTERM_DIAGNOSTIC\\n");',
  '});',
  'process.stdin.resume();',
  'process.stderr.write("ACP_CHILD_READY\\n");',
  'setInterval(() => {}, 60_000);',
].join('\n');

async function withinTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

describe('spawnAcpProcess', () => {
  it('records an immediate exit without saving stderr by default', async () => {
    const diagnostics: AcpProcessDiagnostic[] = [];
    await expect(withinTimeout(AcpBridge.connect({
      command: process.execPath,
      args: ['-e', 'process.stderr.write("private-test-value\\n"); process.exitCode = 23;'],
      onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }), 5_000)).rejects.toThrow('ACP worker process exited (code=23, signal=none)');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ outcome: 'exit', exitCode: 23, signal: null, stderr: { state: 'disabled' } });
    expect(JSON.stringify(diagnostics)).not.toContain('private-test-value');
  });

  it('assigns a fresh attempt ID to each independently spawned process', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      await expect(withinTimeout(AcpBridge.connect({
        command: process.execPath, args: ['-e', 'process.exit(2)'],
        onProcessDiagnostic: (diagnostic) => ids.push(diagnostic.attemptId),
      }), 5_000)).rejects.toThrow('code=2');
    }
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('records a natural signal without mistaking normal close for failure', async () => {
    if (process.platform === 'win32') return;
    const diagnostics: AcpProcessDiagnostic[] = [];
    await expect(withinTimeout(AcpBridge.connect({
      command: process.execPath,
      args: ['-e', 'process.kill(process.pid, "SIGTERM")'],
      onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }), 5_000)).rejects.toThrow('signal=SIGTERM');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ exitCode: null, signal: 'SIGTERM' });

    const clean: AcpProcessDiagnostic[] = [];
    const client = await spawnAcpProcess({
      command: process.execPath,
      args: ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0))'],
      onProcessDiagnostic: (diagnostic) => clean.push(diagnostic),
    });
    await client.close();
    expect(clean).toEqual([]);
  });

  it('handles a failed spawn without leaking the command', async () => {
    const diagnostics: AcpProcessDiagnostic[] = [];
    await expect(withinTimeout(AcpBridge.connect({
      command: '/missing-private-command-984',
      onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }), 5_000)).rejects.toThrow('ACP worker process failed to spawn');
    expect(diagnostics).toHaveLength(1);
    expect(JSON.stringify(diagnostics)).not.toContain('private-command');
  });

  it('sanitizes a synchronous spawn failure', async () => {
    const diagnostics: AcpProcessDiagnostic[] = [];
    let failure: unknown;
    try {
      await spawnAcpProcess({ command: 'private-command\0bad', args: ['--token=private-arg'], onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic) });
    } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('ACP worker process failed to spawn');
    expect(JSON.stringify(diagnostics)).not.toMatch(/private-command|private-arg/);
    expect(diagnostics).toHaveLength(1);
  });

  it('saves a bounded masked tail only with debug explicitly enabled', async () => {
    const previous = process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG;
    process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = '1';
    try {
      const diagnostics: AcpProcessDiagnostic[] = [];
      await expect(withinTimeout(AcpBridge.connect({
        command: process.execPath,
        args: ['-e', 'process.stderr.write("x".repeat(20000) + "\\nsecret="); process.stderr.write("private-value\\nfinished\\n"); process.exitCode = 9;'],
        env: { ...process.env, TEST_SECRET: 'private-value' },
        onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      }), 5_000)).rejects.toThrow('code=9');
      expect(diagnostics[0]?.stderr).toMatchObject({ state: 'complete', truncated: true });
      expect(diagnostics[0]?.stderr.tail).toContain('finished');
      expect(diagnostics[0]?.stderr.tail).not.toContain('private-value');
      expect(Buffer.byteLength(diagnostics[0]?.stderr.tail ?? '')).toBeLessThanOrEqual(16 * 1024);
    } finally {
      if (previous === undefined) delete process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG;
      else process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = previous;
    }
  });

  it('does not replace an ACP configuration error with a later process exit', async () => {
    const script = [
      'require("node:readline").createInterface({input:process.stdin}).on("line", line => {',
      ' const m=JSON.parse(line); if(!m.id) return;',
      ' const result=m.method==="session/new" ? {sessionId:"kept-id",configOptions:[]} : {};',
      ' process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\\n", () => {if(m.method==="session/new") process.exit(6);});',
      '});',
    ].join('\n');
    const bridge = await AcpBridge.connect({ command: process.execPath, args: ['-e', script], authenticate: { kind: 'skip' },
      sessionConfigOptionOverrides: [{ id: 'model', value: 'chosen' }] });
    try {
      await expect(bridge.newSession(process.cwd())).rejects.toMatchObject({
        name: 'AcpSessionConfigOptionError', acpSessionId: 'kept-id',
      } satisfies Partial<AcpSessionConfigOptionError>);
    } finally {
      await bridge.close();
    }
  });

  it('preserves a complete response emitted immediately before exit', async () => {
    const script = [
      'const rl = require("node:readline").createInterface({input:process.stdin});',
      'rl.on("line", line => {',
      '  const m = JSON.parse(line); if (!m.id) return;',
      '  const result = m.method === "session/new" ? {sessionId:"fixture"} : m.method === "session/prompt" ? {stopReason:"end_turn"} : {};',
      '  process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result}) + "\\n", () => { if (m.method === "session/prompt") process.exit(0); });',
      '});',
    ].join('\n');
    const bridge = await AcpBridge.connect({ command: process.execPath, args: ['-e', script], authenticate: { kind: 'skip' } });
    const session = await bridge.newSession(process.cwd());
    expect(await withinTimeout(bridge.prompt(session, 'hello'), 5_000)).toMatchObject({ stopReason: 'end_turn' });
    await bridge.close();
  });

  it('releases pending communication when a descendant holds the pipes open', async () => {
    const diagnostics: AcpProcessDiagnostic[] = [];
    const script = [
      'const { spawn } = require("node:child_process");',
      'spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 8000)"], { stdio: "inherit" }).unref();',
      'process.exit(11);',
    ].join('\n');
    await expect(withinTimeout(AcpBridge.connect({
      command: process.execPath,
      args: ['-e', script],
      onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }), 4_500)).rejects.toThrow('code=11');
    expect(diagnostics[0]?.stderr.state).toBe('disabled');
  }, 6_000);
  it('marks debug stderr as incomplete when a descendant keeps the pipe open', async () => {
    const previous = process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG;
    process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = '1';
    try {
      const diagnostics: AcpProcessDiagnostic[] = [];
      const script = [
        'require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{}, 8000)"], {stdio:"inherit"}).unref();',
        'process.stderr.write("secret=known-token\\n"); process.exit(7);',
      ].join('\n');
      await expect(withinTimeout(AcpBridge.connect({
        command: process.execPath, args: ['-e', script], env: { ...process.env, TEST_SECRET: 'known-token' },
        onProcessDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      }), 4_500)).rejects.toThrow('code=7');
      expect(diagnostics[0]?.stderr.state).toBe('incomplete');
      expect(diagnostics[0]?.stderr.tail).not.toContain('known-token');
    } finally {
      if (previous === undefined) delete process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG;
      else process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = previous;
    }
  }, 6_000);

  it('captures stderr emitted after stdin EOF from a ready child', async () => {
    const captured: string[] = [];
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const client = await spawnAcpProcess({
      command: process.execPath,
      args: ['-e', STDERR_AFTER_STDIN_EOF_SCRIPT],
      onProcessStdioLine: ({ line }) => {
        captured.push(line);
        if (line === 'ACP_CHILD_READY') resolveReady();
      },
    });

    await ready;
    await client.close();

    expect(captured).toContain('HARNESS_TEST_STDERR_CAPTURE');
  });

  it('forwards stderr emitted after stdin EOF to SessionLogger', async () => {
    const logger = new SessionLogger({
      issueUrl: 'https://github.com/org/repo/issues/1',
      repoRoot: '/repo',
    });
    const events: Array<{ line: string; workerName?: string }> = [];
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    logger.subscribe((event) => {
      if (event.type === 'worker.process.stderr') {
        events.push({ line: event.line, workerName: event.workerName });
      }
    });
    const client = await spawnAcpProcess({
      command: process.execPath,
      args: ['-e', STDERR_AFTER_STDIN_EOF_SCRIPT],
      workerName: 'implementer',
      onProcessStdioLine: ({ stream, line, workerName }) => {
        if (stream !== 'stderr') return;
        if (line === 'ACP_CHILD_READY') resolveReady();
        logger.emit({
          type: 'worker.process.stderr',
          line,
          stream: 'stderr',
          workerName,
        });
      },
    });

    await ready;
    await client.close();

    expect(events).toEqual([
      { line: 'ACP_CHILD_READY', workerName: 'implementer' },
      { line: 'HARNESS_TEST_STDERR_CAPTURE', workerName: 'implementer' },
      { line: 'LOGGER_STDERR_LINE', workerName: 'implementer' },
    ]);
  });

  it(
    'captures and logs SIGTERM diagnostics before force-killing the ACP child',
    async () => {
      const logger = new SessionLogger({
        issueUrl: 'https://github.com/org/repo/issues/1',
        repoRoot: '/repo',
      });
      const captured: string[] = [];
      const events: Array<{ line: string; workerName?: string }> = [];
      let resolveReady!: () => void;
      const ready = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      logger.subscribe((event) => {
        if (event.type === 'worker.process.stderr') {
          events.push({ line: event.line, workerName: event.workerName });
        }
      });

      const client = await spawnAcpProcess({
        command: process.execPath,
        args: ['-e', SIGTERM_STDERR_SCRIPT],
        workerName: 'implementer',
        onProcessStdioLine: ({ stream, line, workerName }) => {
          if (stream !== 'stderr') return;
          captured.push(line);
          logger.emit({
            type: 'worker.process.stderr',
            line,
            stream,
            workerName,
          });
          if (line === 'ACP_CHILD_READY') resolveReady();
        },
      });

      await withinTimeout(ready, 2_000);
      const child = client.childProcess;
      if (!child) throw new Error('Expected spawnAcpProcess to own a child');
      let childExited = false;
      child.once('exit', () => {
        childExited = true;
      });
      const closeStartedAt = Date.now();
      await withinTimeout(client.close(), 7_500);

      expect(Date.now() - closeStartedAt).toBeLessThan(7_500);
      expect(childExited).toBe(true);
      expect(child.signalCode).toBe('SIGKILL');
      expect(child.exitCode).toBeNull();
      expect(captured).toContain('ACP_SIGTERM_DIAGNOSTIC');
      expect(events).toContainEqual({
        line: 'ACP_SIGTERM_DIAGNOSTIC',
        workerName: 'implementer',
      });
    },
    9_000,
  );
});
