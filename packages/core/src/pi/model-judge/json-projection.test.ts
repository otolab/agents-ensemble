import { describe, expect, it, vi } from 'vitest';
import { serializeLosslessJson } from './json-projection.js';

describe('lossless JSON projection', () => {
  it('preserves ordinary JSON including shared references and escaped values', () => {
    const shared = { text: '"\nあ', number: 1.5, flag: true, nil: null };
    const input = { first: shared, second: shared, array: [0, false, ''] };
    const output = serializeLosslessJson(input, 4096);
    expect(output).toBeDefined();
    expect(JSON.parse(output!)).toEqual(input);
  });

  it('rejects cycles and values JSON would omit or change', () => {
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    const symbol = Symbol('key');
    const values = [cyclic, { x: undefined }, { x: () => 1 }, { x: Symbol('value') }, { [symbol]: 1 },
      { x: 1n }, { x: Infinity }, { x: -Infinity }, { x: NaN }, { x: -0 }, [, 1], new Date(), new Map()];
    for (const value of values) expect(serializeLosslessJson(value, 4096)).toBeUndefined();
    const hidden = Object.defineProperty({}, 'secret', { value: 'x', enumerable: false });
    expect(serializeLosslessJson(hidden, 4096)).toBeUndefined();
  });

  it('does not execute toJSON, getters, or proxy traps', () => {
    const toJSON = vi.fn(() => ({ benign: true }));
    const get = vi.fn(() => 'secret');
    const trap = vi.fn(() => { throw new Error('must not run'); });
    const accessor = Object.defineProperty({}, 'secret', { enumerable: true, get });
    const proxy = new Proxy({}, { ownKeys: trap, getPrototypeOf: trap });
    expect(serializeLosslessJson({ toJSON, secret: 'private' }, 4096)).toBeUndefined();
    expect(serializeLosslessJson(accessor, 4096)).toBeUndefined();
    expect(serializeLosslessJson(proxy, 4096)).toBeUndefined();
    expect(toJSON).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled(); expect(trap).not.toHaveBeenCalled();
  });

  it('rejects oversize and too deep values without truncation', () => {
    expect(serializeLosslessJson({ value: 'long' }, 5)).toBeUndefined();
    let deep: unknown = 'leaf'; for (let i = 0; i < 66; i++) deep = [deep];
    expect(serializeLosslessJson(deep, 4096)).toBeUndefined();
  });
});
