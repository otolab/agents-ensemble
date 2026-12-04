import { describe, expect, it, vi } from 'vitest';
import { createOperatorWaiters } from '../run/run-operator-waiters.js';
import { retryOperatorWatchAcknowledgement } from './operator-watch-ack.js';

describe('ack adapter boundary', () => {
  it('notifies before each wait and never invokes a send', async () => {
    const operations: string[] = [];
    const failures = [new Error('first'), new Error('second')];
    const result = await retryOperatorWatchAcknowledgement(
      async () => {
        operations.push('ack');
        const error = failures.shift();
        if (error) throw error;
      },
      async (delay) => { operations.push(`wait:${delay}`); return false; },
      (retry) => operations.push(`notify:${retry}`),
    );
    expect(operations).toEqual(['ack', 'notify:1', 'wait:5000', 'ack', 'notify:2', 'wait:5000', 'ack']);
    expect(result).toEqual({ status: 'acknowledged', attempts: 3, retries: 2 });
  });

  it('preserves the final error, including a synchronous acknowledgement throw', async () => {
    const errors = Array.from({ length: 4 }, (_, i) => new Error(`failure ${i}`));
    let count = 0;
    const result = await retryOperatorWatchAcknowledgement(
      () => { throw errors[count++]; },
      async () => false,
    );
    expect(result).toEqual({ status: 'exhausted', attempts: 4, retries: 3, error: errors[3] });
    if (result.status === 'exhausted') expect(result.error).toBe(errors[3]);
  });

  it('propagates notification throws and does not begin the wait', async () => {
    const error = new Error('notification');
    const wait = vi.fn(async () => false);
    await expect(retryOperatorWatchAcknowledgement(
      async () => { throw new Error('ack'); }, wait, () => { throw error; },
    )).rejects.toBe(error);
    expect(wait).not.toHaveBeenCalled();
  });

  it('propagates a rejected wait without another acknowledgement', async () => {
    const error = new Error('wait');
    const ack = vi.fn(async () => { throw new Error('ack'); });
    await expect(retryOperatorWatchAcknowledgement(ack, async () => { throw error; })).rejects.toBe(error);
    expect(ack).toHaveBeenCalledOnce();
  });

  it('keeps EOF separate from stop while waiting for ack retry', async () => {
    vi.useFakeTimers();
    try {
      const stop = new AbortController();
      const eof = new AbortController();
      const waiters = createOperatorWaiters(stop, eof, () => eof.signal.aborted, () => {});
      const ack = vi.fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('ack'))
        .mockResolvedValueOnce(undefined);
      let notifyFirst!: () => void;
      const firstRetry = new Promise<void>((resolve) => { notifyFirst = resolve; });
      const waiting = retryOperatorWatchAcknowledgement(ack, waiters.waitForAcknowledgementRetry, notifyFirst);
      await firstRetry;
      eof.abort();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await waiting).toEqual({ status: 'acknowledged', attempts: 2, retries: 1 });

      const failing = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('ack'));
      let notifySecond!: () => void;
      const secondRetry = new Promise<void>((resolve) => { notifySecond = resolve; });
      const interrupted = retryOperatorWatchAcknowledgement(failing, waiters.waitForAcknowledgementRetry, notifySecond);
      await secondRetry;
      stop.abort();
      expect(await interrupted).toEqual({ status: 'stopped', attempts: 1, retries: 1 });
      expect(failing).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
