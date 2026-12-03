import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpProcessObserver, MAX_ACP_DIAGNOSTIC_TAIL_BYTES } from './acp-process-diagnostics.js';

const previous = process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG;
afterEach(() => {
  if (previous === undefined) delete process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG;
  else process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = previous;
});

describe('AcpProcessObserver', () => {
  it('reports a callback failure without exposing its error text', async () => {
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    try {
      const stderr = new PassThrough();
      const child = Object.assign(new EventEmitter(), { stderr, pid: 123 }) as unknown as ChildProcess;
      const observer = new AcpProcessObserver(child, 'external', {}, () => { throw new Error('secret callback detail'); });
      child.emit('exit', 1, null);
      stderr.end();
      await observer.result;
      expect(warning).toHaveBeenCalledWith('ACP process diagnostic could not be delivered');
      expect(JSON.stringify(warning.mock.calls)).not.toContain('secret callback detail');
    } finally {
      warning.mockRestore();
    }
  });
  it('masks a known secret split across stderr chunks', async () => {
    process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = '1';
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stderr, pid: 123 }) as unknown as ChildProcess;
    const observer = new AcpProcessObserver(child, 'external', { API_TOKEN: 'split-secret-value' });
    stderr.write('failure: split-');
    stderr.write('secret-value\n');
    child.emit('exit', 3, null);
    stderr.end();
    const result = await observer.result;
    expect(result?.stderr).toMatchObject({ state: 'complete', truncated: false });
    expect(result?.stderr.tail).toContain('[REDACTED]');
    expect(result?.stderr.tail).not.toContain('split-secret-value');
  });

  it('bounds the UTF-8 result after many short secret replacements', async () => {
    process.env.ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG = '1';
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stderr, pid: 123 }) as unknown as ChildProcess;
    const observer = new AcpProcessObserver(child, 'external', { SECRET: 'x' });
    stderr.write('あ'.repeat(500) + 'x'.repeat(2_000));
    child.emit('exit', 3, null);
    stderr.end();
    const result = await observer.result;
    expect(result?.stderr.truncated).toBe(true);
    expect(Buffer.byteLength(result?.stderr.tail ?? '')).toBeLessThanOrEqual(MAX_ACP_DIAGNOSTIC_TAIL_BYTES);
    expect(result?.stderr.tail).not.toContain('x');
  });
});
