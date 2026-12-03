import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { attachChildProcessStderrCapture } from './process-stream-capture.js';

describe('attachChildProcessStderrCapture', () => {
  it('stops capturing after a bounded drain while leaving the pipe open', async () => {
    const stderr = new PassThrough();
    const captured: string[] = [];
    const capture = attachChildProcessStderrCapture(stderr, { onLine: ({ line }) => captured.push(line) });
    stderr.write('before\n');
    expect(await capture.drainStderr(10)).toBe(false);
    capture.stopCapture();
    stderr.write('ignored\n');
    stderr.end();
    await new Promise<void>((resolve) => stderr.once('end', resolve));
    expect(captured).toEqual(['before']);
  });
  it('captures stderr from a fast-exiting child', async () => {
    const captured: string[] = [];
    const child = spawn(process.execPath, [
      '-e',
      'console.error("CAPTURE_LINE")',
    ], { stdio: ['pipe', 'pipe', 'pipe'] });

    const { drainStderr } = attachChildProcessStderrCapture(child.stderr!, {
      onLine: ({ line }) => captured.push(line),
    });

    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => child.once('exit', () => resolve()));
    }
    await drainStderr();

    expect(captured).toContain('CAPTURE_LINE');
  });
});
