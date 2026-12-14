import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createObservationTracker } from './observation.js';
import type { ModelJudgeInput } from './judge.js';

const key = Symbol.for('@agents-ensemble/model-judge-observations/v1');
const input: ModelJudgeInput = { complete: true, dispatch: { content: 'fixture' }, cwd: '/work', operation: { name: 'write', input: { path: 'marker' } }, history: [] };

describe('model judge observation lifetime', () => {
  beforeEach(() => { Reflect.deleteProperty(globalThis, key); });
  afterEach(() => { vi.useRealTimers(); Reflect.deleteProperty(globalThis, key); });

  it('cleans up on end, abort and shutdown without reusing IDs', () => {
    const tracker = createObservationTracker();
    const signal = new AbortController();
    tracker.start('end', input, signal.signal);
    tracker.start('abort', input, signal.signal);
    tracker.start('clear', input, signal.signal);
    const aborted = tracker.get('abort')!;
    tracker.end('end');
    signal.abort();
    expect(aborted.controller.signal.aborted).toBe(true);
    tracker.clear();
    for (const id of ['end', 'abort', 'clear']) {
      tracker.start(id, input, new AbortController().signal);
      expect(tracker.get(id)).toBeUndefined();
    }
  });

  it('invalidates a collision across owners and ignores stale end', () => {
    const first = createObservationTracker(); const second = createObservationTracker();
    first.start('shared', input, new AbortController().signal);
    const previous = first.get('shared')!;
    second.start('shared', input, new AbortController().signal);
    expect(previous.controller.signal.aborted).toBe(true);
    expect(first.get('shared')).toBeUndefined(); expect(second.get('shared')).toBeUndefined();
    first.end('shared'); second.start('shared', input, new AbortController().signal);
    expect(second.get('shared')).toBeUndefined();
  });

  it('expires after 120 seconds even when the parent never aborts', () => {
    vi.useFakeTimers();
    const tracker = createObservationTracker();
    tracker.start('expired', input, new AbortController().signal);
    const record = tracker.get('expired')!;
    vi.advanceTimersByTime(120_000);
    expect(record.controller.signal.aborted).toBe(true);
    expect(tracker.get('expired')).toBeUndefined();
    tracker.start('expired', input, new AbortController().signal);
    expect(tracker.get('expired')).toBeUndefined();
  });

  it('saturates active and ID budgets rather than forgetting an old ID', () => {
    const tracker = createObservationTracker();
    const start = (id: string, value: ModelJudgeInput | undefined = input) => tracker.start(id, value, new AbortController().signal);
    for (let i = 0; i < 500; i++) start(`id-${i}`);
    for (let i = 0; i < 500; i++) expect(tracker.get(`id-${i}`)).toBeDefined();
    start('id-500');
    expect(tracker.get('id-500')).toBeUndefined();

    tracker.end('id-0');
    start('id-500'); // The rejected ID remains a tombstone even with a free slot.
    expect(tracker.get('id-500')).toBeUndefined();
    start('id-501');
    expect(tracker.get('id-501')).toBeDefined();
    tracker.clear();

    for (let i = 502; i < 4095; i++) tracker.start(`id-${i}`, undefined, new AbortController().signal);
    start('id-4095');
    expect(tracker.get('id-4095')).toBeDefined();
    start('overflow');
    expect(tracker.get('overflow')).toBeUndefined();
    tracker.end('id-4095');
    start('id-0');
    expect(tracker.get('id-0')).toBeUndefined();
  });

  it('tracks parallel children independently even when the parent input is too large', () => {
    const tracker = createObservationTracker(); const signal = new AbortController().signal;
    tracker.start('parent', undefined, signal, 'codemode');
    tracker.start('parent/1', input, signal, 'write', 'parent');
    tracker.start('parent/2', input, signal, 'write', 'parent');
    expect(tracker.get('parent')).toBeUndefined();
    const first = tracker.get('parent/1')!; const second = tracker.get('parent/2')!;
    expect(first).toBeDefined(); expect(second).toBeDefined(); expect(first).not.toBe(second);
    tracker.end('parent/2');
    expect(tracker.get('parent/1')).toBe(first);
    tracker.end('parent');
    expect(first.controller.signal.aborted).toBe(true);
    expect(tracker.get('parent/1')).toBeUndefined();
  });

  it('rejects unmatched parents, invalid child IDs and deeper nesting', () => {
    const tracker = createObservationTracker(); const signal = new AbortController().signal;
    tracker.start('parent', undefined, signal, 'codemode');
    tracker.start('parent/1', input, signal, 'write', 'parent');
    tracker.start('other/1', input, signal, 'write', 'parent');
    tracker.start('parent/0', input, signal, 'write', 'parent');
    tracker.start('parent/1/1', input, signal, 'write', 'parent/1');
    for (const id of ['other/1', 'parent/0', 'parent/1/1']) expect(tracker.get(id)).toBeUndefined();
  });

  it('does not store oversized IDs or missing/aborted evidence', () => {
    const tracker = createObservationTracker(); const controller = new AbortController();
    tracker.start('é'.repeat(257), input, controller.signal);
    tracker.start('missing', undefined, controller.signal);
    controller.abort(); tracker.start('aborted', input, controller.signal);
    for (const id of ['é'.repeat(257), 'missing', 'aborted']) expect(tracker.get(id)).toBeUndefined();
  });
});
