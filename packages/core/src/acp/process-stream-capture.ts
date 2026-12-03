import type { Readable } from 'node:stream';
import { NdJsonLineBuffer } from './json-rpc.js';

export interface WorkerProcessStdioLine {
  stream: 'stderr' | 'stdout';
  line: string;
  workerName?: string;
}

export type WorkerProcessStdioLineHandler = (event: WorkerProcessStdioLine) => void;

export interface AttachChildProcessStreamCaptureOptions {
  workerName?: string;
  onLine?: WorkerProcessStdioLineHandler;
}

export interface ChildProcessStderrCapture {
  /** 子プロセス終了後も pipe に残った stderr を読み切る。 */
  drainStderr: (timeoutMs?: number) => Promise<boolean>;
  /** Stop emitting lines while continuing to consume an inherited pipe. */
  stopCapture: () => void;
}

/** 子プロセスの stderr を行単位で読み、ハンドラへ渡す。 */
export function attachChildProcessStderrCapture(
  stderr: Readable,
  options: AttachChildProcessStreamCaptureOptions,
): ChildProcessStderrCapture {
  const buffer = new NdJsonLineBuffer();

  const emitLines = (lines: string[]) => {
    if (!options.onLine) return;
    for (const line of lines) {
      options.onLine({
        stream: 'stderr',
        line,
        workerName: options.workerName,
      });
    }
  };

  const onData = (chunk: Buffer | string) => {
    emitLines(buffer.push(String(chunk)));
  };
  const onEnd = () => {
    emitLines(buffer.flush());
  };
  stderr.on('data', onData);
  stderr.on('end', onEnd);
  // Pipe failures leave the diagnostic incomplete; they must not crash the harness.
  stderr.on('error', () => {});

  // 速く終了する子プロセスは listener 登録前に stderr を書き終えることがある。
  stderr.resume();
  let pending: Buffer | string | null;
  while ((pending = stderr.read()) !== null) {
    emitLines(buffer.push(String(pending)));
  }

  const drainStderr = (timeoutMs?: number): Promise<boolean> => {
    let chunk: Buffer | string | null;
    while ((chunk = stderr.read()) !== null) {
      emitLines(buffer.push(String(chunk)));
    }

    if (stderr.readableEnded || stderr.destroyed) {
      emitLines(buffer.flush());
      return Promise.resolve(stderr.readableEnded);
    }

    return new Promise((resolve) => {
      const finish = (complete: boolean) => {
        if (timer) clearTimeout(timer);
        stderr.off('end', onDrainEnd);
        stderr.off('close', onDrainClose);
        emitLines(buffer.flush());
        resolve(complete);
      };
      const onDrainEnd = () => finish(true);
      const onDrainClose = () => finish(stderr.readableEnded);
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => finish(false), timeoutMs);
      stderr.once('end', onDrainEnd);
      stderr.once('close', onDrainClose);
    });
  };

  let captureStopped = false;
  const stopCapture = (): void => {
    if (captureStopped) return;
    captureStopped = true;
    stderr.off('data', onData);
    stderr.off('end', onEnd);
    buffer.flush();
    // Do not close the pipe: a descendant may still have its write end open.
    stderr.on('data', () => {});
    stderr.resume();
  };

  return { drainStderr, stopCapture };
}
