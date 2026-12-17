import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChildDispatchCache } from './observation.js';

const unknown = { status: 'unavailable' } as const;
const dispatch = { content: 'dispatch' };

describe('child dispatch cache', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps parallel children and multiple gates independent', () => {
    const cache = createChildDispatchCache();
    cache.start('a', 'parent', 'write', dispatch);
    cache.start('b', 'parent', 'read', { content: 'other' });
    expect(cache.get('a', 'parent', 'write')).toEqual(dispatch);
    expect(cache.get('a', 'parent', 'write')).toEqual(dispatch);
    expect(cache.get('b', 'parent', 'read')).toEqual({ content: 'other' });
    expect(cache.get('a', 'wrong', 'write')).toEqual(unknown);
    expect(cache.get('a', 'parent', 'read')).toEqual(unknown);
    cache.end('a');
    expect(cache.get('a', 'parent', 'write')).toEqual(unknown);
    expect(cache.get('b', 'parent', 'read')).toEqual({ content: 'other' });
    cache.clear();
    expect(cache.get('b', 'parent', 'read')).toEqual(unknown);
  });

  it('expires dispatch after 120 seconds', () => {
    vi.useFakeTimers();
    const cache = createChildDispatchCache();
    cache.start('a', 'p', 'write', dispatch);
    vi.advanceTimersByTime(119_999);
    expect(cache.get('a', 'p', 'write')).toEqual(dispatch);
    vi.advanceTimersByTime(1);
    expect(cache.get('a', 'p', 'write')).toEqual(unknown);
  });

  it('bounds storage and marks detected simultaneous duplicates ambiguous', () => {
    const cache = createChildDispatchCache();
    for (let i = 0; i < 500; i++) cache.start(String(i), 'p', 'write', dispatch);
    cache.start('overflow', 'p', 'write', dispatch);
    expect(cache.get('overflow', 'p', 'write')).toEqual(unknown);
    cache.start('0', 'p', 'write', { content: 'different' });
    expect(cache.get('0', 'p', 'write')).toEqual(unknown);
    cache.end('0'); // An end cannot identify which overlapping call ended.
    expect(cache.get('0', 'p', 'write')).toEqual(unknown);
    cache.end('1');
    cache.start('overflow', 'p', 'write', dispatch);
    expect(cache.get('overflow', 'p', 'write')).toEqual(dispatch);
  });

  it('rejects oversized identifiers and isolates caches', () => {
    const a = createChildDispatchCache(); const b = createChildDispatchCache();
    a.start('é'.repeat(257), 'p', 'write', dispatch);
    a.start('id', 'p', 'write', dispatch);
    expect(a.get('é'.repeat(257), 'p', 'write')).toEqual(unknown);
    expect(b.get('id', 'p', 'write')).toEqual(unknown);
  });
});
