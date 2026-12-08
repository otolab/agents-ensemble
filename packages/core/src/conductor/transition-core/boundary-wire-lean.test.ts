import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeBoundaryValue, encodeBoundaryValue } from './boundary-value.js';

// Lean is an optional development dependency. Opt in after `lake build --wfail`.
const lake = process.env.ENSEMBLE_LEAN_WIRE_LAKE;
const leanRoot = fileURLToPath(new URL('../../../../../formal/lean/', import.meta.url));

function throughLean(input: unknown) {
  if (!lake) throw new Error('ENSEMBLE_LEAN_WIRE_LAKE is required');
  return spawnSync(lake, ['env', 'lean', '--run', 'BoundaryWireRoundTrip.lean'], {
    cwd: leanRoot,
    input: `${JSON.stringify(input)}\n`,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

describe.skipIf(!lake)('TypeScript ↔ Lean boundary wire', () => {
  it('round-trips JSON, all value tags, null prototypes and UTF-16 without losing values', () => {
    const object = Object.assign(Object.create(null) as Record<string, unknown>, {
      '\ud800': '\udc00', emoji: '😀', replacement: '\ufffd', missing: undefined,
      nullValue: null, negZero: -0, positiveZero: 0,
      numbers: [Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE, 0.1, 1e-200],
      array: [true, false, '', undefined],
    });
    const wire = encodeBoundaryValue(object);
    const result = throughLean(wire);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const restored = decodeBoundaryValue(JSON.parse(result.stdout) as unknown);
    expect(Object.getPrototypeOf(restored)).toBeNull();
    expect(restored).toEqual(object);
    expect(Object.is((restored as Record<string, unknown>).negZero, -0)).toBe(true);
  });

  it.each([
    { version: 1, root: 0, nodes: [{ kind: 'array', items: [0] }] },
    { version: 1, root: 0, nodes: [{ kind: 'null' }, { kind: 'null' }] },
    { version: 1, root: 0, nodes: [{ kind: 'string', value: [65536] }] },
    { version: 1, root: 0, nodes: [{ kind: 'object', prototype: 'null', entries: [[[55296], 1], [[55296], 1]] }, { kind: 'null' }] },
  ])('rejects malformed wire in Lean', (wire) => {
    const result = throughLean(wire);
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(() => decodeBoundaryValue(wire)).toThrow();
  });
});
