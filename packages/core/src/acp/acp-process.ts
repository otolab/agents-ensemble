import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { AcpProcessObserver, deliverProcessDiagnostic, type AcpProcessDiagnostic, type AcpProcessIdentity } from './acp-process-diagnostics.js';
import { AcpClient, AcpProcessFailureError, type AcpClientOptions } from './acp-client.js';
import {
  attachChildProcessStderrCapture,
  type WorkerProcessStdioLine,
  type WorkerProcessStdioLineHandler,
} from './process-stream-capture.js';
import type { PermissionHandler, PromptResult } from './types.js';
import type { SessionUpdateHandler } from './acp-client.js';

export interface SpawnAcpProcessOptions extends AcpClientOptions {
  command?: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** worker attach 時に設定。子プロセス stdio capture のラベル用。 */
  workerName?: string;
  /** stderr 行を harness へ渡す（SessionLogger 等）。 */
  onProcessStdioLine?: WorkerProcessStdioLineHandler;
  processIdentity?: AcpProcessIdentity;
  onProcessDiagnostic?: (diagnostic: AcpProcessDiagnostic, workerName?: string) => void;
}

export type { WorkerProcessStdioLine, WorkerProcessStdioLineHandler };

export interface RunAcpSessionOptions {
  cwd: string;
  prompt: string;
  onUpdate?: SessionUpdateHandler;
  permissionHandler?: PermissionHandler;
  spawn?: SpawnAcpProcessOptions;
}

/**
 * Spawn `agent acp` and return a connected client.
 */
export async function spawnAcpProcess(
  options: SpawnAcpProcessOptions = {},
): Promise<AcpClient> {
  const command = options.command ?? 'agent';
  const args = options.args ?? ['acp'];
  const identity = options.processIdentity === 'builtin-pi-wrapper' || options.processIdentity === 'external'
    ? options.processIdentity : 'unknown';

  const env = options.env ?? process.env;
  let child: ChildProcess;
  try {
    child = spawn(command, args, {
      cwd: options.cwd ?? process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
  } catch (error) {
    const diagnostic: AcpProcessDiagnostic = {
      attemptId: randomUUID(), observedAt: Date.now(), identity, outcome: 'spawn-error',
      exitCode: null, signal: null,
      stderr: process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG === '1'
        ? { state: 'complete', truncated: false, tail: '' }
        : { state: 'disabled', truncated: false },
    };
    deliverProcessDiagnostic(() => options.onProcessDiagnostic?.(diagnostic, options.workerName));
    throw new AcpProcessFailureError(diagnostic, error);
  }

  if (!child.stdin || !child.stdout || !child.stderr) {
    child.kill();
    throw new Error('Failed to open ACP worker process stdio');
  }

  const observer = new AcpProcessObserver(child, identity, env, (diagnostic) => options.onProcessDiagnostic?.(diagnostic, options.workerName));
  const { drainStderr, stopCapture } = attachChildProcessStderrCapture(child.stderr, {
    workerName: options.workerName,
    onLine: options.onProcessStdioLine,
  });

  const drainChildStderr = async (): Promise<void> => {
    if (!(await drainStderr(1_000))) stopCapture();
  };

  const client = AcpClient.create(
    { readable: child.stdout, writable: child.stdin },
    { ...options, childProcess: child, drainChildStderr, processObserver: observer },
  );
  observer.setTerminationHandler(() => {
    // stdout can still contain a complete response after `exit`. Give the pipe
    // a bounded opportunity to deliver it before rejecting pending requests.
    const timer = setTimeout(() => client.peer.failProcess(new Error('ACP worker process terminated')), 250);
    timer.unref();
  });
  return client;
}

/**
 * One-shot: spawn → connect → session/new → session/prompt → cleanup.
 */
export async function runAcpSession(
  options: RunAcpSessionOptions,
): Promise<PromptResult> {
  const client = await spawnAcpProcess(options.spawn);
  try {
    await client.connect();
    const sessionId = await client.newSession(options.cwd);
    return await client.prompt(sessionId, options.prompt, options.onUpdate);
  } finally {
    await client.close();
  }
}

export type { ChildProcess };
