import { describe, expect, it } from 'vitest';
import {
  assertBoundaryValue,
  BoundaryValueError,
  decodeBoundaryValue,
  encodeBoundaryValue,
} from './boundary-value.js';

function roundTrip(value: unknown): unknown {
  return decodeBoundaryValue(JSON.parse(JSON.stringify(encodeBoundaryValue(value))) as unknown);
}

function nullRecord(entries: Record<string, unknown>): Record<string, unknown> {
  return Object.assign(Object.create(null) as Record<string, unknown>, entries);
}

describe('transition boundary value', () => {
  it('round-trips supported primitives, arrays and objects without confusing reserved-looking keys', () => {
    const input = {
      kind: 'undefined',
      version: 1,
      root: null,
      nodes: [{ kind: 'negativeZero', value: -0 }, true, false, '', 0, -1, 1.25, Number.MAX_VALUE],
      undefinedValue: undefined,
      nullValue: null,
      toJSON: 'not a function',
      list: [undefined, null, -0, 0],
    };
    const decoded = roundTrip(input) as typeof input;
    expect(decoded).toEqual(input);
    expect(Object.hasOwn(decoded, 'undefinedValue')).toBe(true);
    expect(Object.hasOwn(decoded, 'absent')).toBe(false);
    expect(decoded.list[0]).toBeUndefined();
    expect(decoded.list[1]).toBeNull();
    expect(Object.is(decoded.list[2], -0)).toBe(true);
    expect(Object.is(decoded.list[3], 0)).toBe(true);
    for (const primitive of [undefined, null, true, false, '', 0, -0, 1.5]) {
      expect(Object.is(roundTrip(primitive), primitive)).toBe(true);
    }
  });

  it('preserves UTF-16 code units, including lone surrogates in values and keys', () => {
    const input = { '\ud800': '\udc00', '\udc00': '\ud800', text: 'A😀\ud800\ufffd' };
    const wire = encodeBoundaryValue(input);
    const serialized = JSON.stringify(wire);
    expect(serialized).not.toContain('\\ud800');
    expect(serialized).not.toContain('\\udc00');
    expect(decodeBoundaryValue(JSON.parse(serialized) as unknown)).toEqual(input);
  });

  it('preserves null prototypes and builds dangerous property names as own data', () => {
    const input = nullRecord({ nested: nullRecord({ key: undefined }) });
    Object.defineProperty(input, '__proto__', {
      value: { polluted: true }, enumerable: true, configurable: true, writable: true,
    });
    Object.defineProperty(input, 'constructor', {
      value: 'own', enumerable: true, configurable: true, writable: true,
    });
    const result = roundTrip(input) as Record<string, unknown>;
    expect(Object.getPrototypeOf(result)).toBeNull();
    expect(Object.getPrototypeOf(result.nested)).toBeNull();
    expect(Object.hasOwn(result, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(result, '__proto__')?.value).toEqual({ polluted: true });
    expect(result.constructor).toBe('own');
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);

    const ordinary = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const restored = roundTrip(ordinary) as object;
    expect(Object.getPrototypeOf(restored)).toBe(Object.prototype);
    expect(Object.hasOwn(restored, '__proto__')).toBe(true);
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
  });

  it('accepts frozen data without freezing or otherwise changing the input', () => {
    const child = Object.freeze({ nested: undefined });
    const input = Object.freeze([child]);
    assertBoundaryValue(input);
    expect(roundTrip(input)).toEqual(input);
    expect(Object.isFrozen(input)).toBe(true);
    expect(Object.isFrozen(child)).toBe(true);
  });

  it('allows shared references but rejects direct and indirect cycles', () => {
    const shared = { value: [undefined, -0] };
    const value = { a: shared, b: shared };
    assertBoundaryValue(value);
    const decoded = roundTrip(value) as typeof value;
    expect(decoded.a).toEqual(shared);
    expect(decoded.b).toEqual(shared);
    // No assertion about decoded.a === decoded.b: sharing is not a guarantee.
    const cycle: { next?: unknown } = {};
    cycle.next = cycle;
    expect(() => assertBoundaryValue(cycle)).toThrow(BoundaryValueError);
    const a: unknown[] = [];
    const b = { a };
    a.push(b);
    expect(() => encodeBoundaryValue(a)).toThrow(/cycle/);
  });

  it.each([
    ['function', () => {}],
    ['bigint', 1n],
    ['symbol', Symbol('secret')],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['negative Infinity', -Infinity],
    ['date', new Date()],
    ['map', new Map()],
    ['boxed primitive', new Number(1)],
    ['class instance', new (class Example { value = 1; })()],
    ['custom object prototype', Object.create({})],
    ['array subclass', new (class Example extends Array {})()],
    ['null-prototype array', Object.setPrototypeOf([], null)],
    ['hole', new Array(1)],
    ['undefined hole', [undefined, , 1]],
  ])('rejects unsupported %s', (_name, value) => {
    expect(() => assertBoundaryValue(value)).toThrow(BoundaryValueError);
    expect(() => encodeBoundaryValue({ nested: value })).toThrow(BoundaryValueError);
  });

  it('rejects hidden, symbol and extra array keys even when their values are valid', () => {
    const hidden = Object.defineProperty({}, 'secret', { value: 1, enumerable: false });
    const symbol = { [Symbol('secret')]: 1 };
    const array = Object.assign([1], { extra: 2 });
    const symbolArray = [1];
    Object.defineProperty(symbolArray, Symbol('secret'), { value: 1 });
    const hiddenArray = [1];
    Object.defineProperty(hiddenArray, 'extra', { value: 2 });
    const substitutedIndex = [1, 2];
    delete substitutedIndex[1];
    Object.assign(substitutedIndex, { extra: 1 });
    for (const input of [hidden, symbol, array, symbolArray, hiddenArray, substitutedIndex]) {
      expect(() => assertBoundaryValue(input)).toThrow(BoundaryValueError);
    }
  });

  it('never invokes own getters, toJSON, or proxy traps during validation or encoding', () => {
    let calls = 0;
    const getter = Object.defineProperty({}, 'secret', {
      enumerable: true,
      get() { calls += 1; return 3; },
    });
    const toJSON = Object.defineProperty({}, 'toJSON', {
      enumerable: true,
      get() { calls += 1; return () => 3; },
    });
    const proxy = new Proxy({ safe: true }, {
      ownKeys() { calls += 1; throw new Error('trap'); },
      get() { calls += 1; throw new Error('trap'); },
      getPrototypeOf() { calls += 1; throw new Error('trap'); },
      getOwnPropertyDescriptor() { calls += 1; throw new Error('trap'); },
    });
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();
    for (const input of [getter, toJSON, proxy, revocable.proxy]) {
      expect(() => assertBoundaryValue(input)).toThrow(BoundaryValueError);
      expect(() => encodeBoundaryValue(input)).toThrow(BoundaryValueError);
    }
    expect(() => encodeBoundaryValue({ toJSON() { calls += 1; return 1; } })).toThrow(BoundaryValueError);
    expect(calls).toBe(0);
  });

  it('does not call inherited toJSON on input or JSON serialization of wire', () => {
    const previousObject = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
    const previousArray = Object.getOwnPropertyDescriptor(Array.prototype, 'toJSON');
    let calls = 0;
    let serialized = '';
    let decoded: unknown;
    try {
      Object.defineProperty(Object.prototype, 'toJSON', {
        configurable: true, value() { calls += 1; throw new Error('object toJSON'); },
      });
      Object.defineProperty(Array.prototype, 'toJSON', {
        configurable: true, value() { calls += 1; throw new Error('array toJSON'); },
      });
      const input = { values: [1, undefined, { key: 'ok' }] };
      assertBoundaryValue(input);
      serialized = JSON.stringify(encodeBoundaryValue(input));
      decoded = decodeBoundaryValue(JSON.parse(serialized) as unknown);
    } finally {
      if (previousObject) Object.defineProperty(Object.prototype, 'toJSON', previousObject);
      else delete (Object.prototype as { toJSON?: unknown }).toJSON;
      if (previousArray) Object.defineProperty(Array.prototype, 'toJSON', previousArray);
      else delete (Array.prototype as { toJSON?: unknown }).toJSON;
    }
    expect(calls).toBe(0);
    expect(serialized).not.toBe('');
    expect(decoded).toEqual({ values: [1, undefined, { key: 'ok' }] });
  });

  it('does not execute polluted prototype accessors while inspecting or constructing', () => {
    const previousValue = Object.getOwnPropertyDescriptor(Object.prototype, 'value');
    const previousGet = Object.getOwnPropertyDescriptor(Object.prototype, 'get');
    const previousIndex = Object.getOwnPropertyDescriptor(Array.prototype, '0');
    const input = { values: ['ok', { answer: 1 }] };
    const accessor = Object.defineProperty({}, 'hiddenGetter', {
      enumerable: true, get() { throw new Error('input getter'); },
    });
    let calls = 0;
    let decoded: unknown;
    let rejected = false;
    try {
      Object.defineProperty(Array.prototype, '0', {
        configurable: true,
        get() { calls += 1; return 'polluted'; },
        set() { calls += 1; },
      });
      const getDescriptor = Object.assign(Object.create(null), {
        configurable: true, get() { calls += 1; return () => {}; },
      });
      const valueDescriptor = Object.assign(Object.create(null), {
        configurable: true, get() { calls += 1; return 123; },
      });
      Object.defineProperty(Object.prototype, 'get', getDescriptor);
      Object.defineProperty(Object.prototype, 'value', valueDescriptor);
      assertBoundaryValue(input);
      try { assertBoundaryValue(accessor); } catch (error) { rejected = error instanceof BoundaryValueError; }
      decoded = decodeBoundaryValue(JSON.parse(JSON.stringify(encodeBoundaryValue(input))) as unknown);
    } finally {
      if (previousValue) Object.defineProperty(Object.prototype, 'value', previousValue);
      else delete (Object.prototype as { value?: unknown }).value;
      if (previousGet) Object.defineProperty(Object.prototype, 'get', previousGet);
      else delete (Object.prototype as { get?: unknown }).get;
      if (previousIndex) Object.defineProperty(Array.prototype, '0', previousIndex);
      else delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }
    expect(calls).toBe(0);
    expect(rejected).toBe(true);
    expect(decoded).toEqual(input);
  });

  it('revalidates at encoding after a previously accepted value is mutated', () => {
    const input: { nested: unknown } = { nested: { answer: 42 } };
    assertBoundaryValue(input);
    input.nested = () => 'invalid';
    expect(() => encodeBoundaryValue(input)).toThrow(BoundaryValueError);
    input.nested = input;
    expect(() => encodeBoundaryValue(input)).toThrow(/cycle/);
  });

  it('handles very deep data and reports a deep cycle without overflowing the stack', () => {
    const root: { child?: unknown } = {};
    let cursor = root;
    const depth = 15_000;
    for (let i = 0; i < depth; i += 1) {
      const next = {};
      cursor.child = next;
      cursor = next;
    }
    const decoded = roundTrip(root) as { child?: unknown };
    let result = decoded;
    for (let i = 0; i < depth; i += 1) result = result.child as typeof result;
    expect(result).toEqual({});
    cursor.child = root;
    expect(() => encodeBoundaryValue(root)).toThrow(/cycle/);
  });
});

describe('transition boundary wire decoder', () => {
  it.each([
    ['unknown version', { version: 2, root: 0, nodes: [{ kind: 'null' }] }],
    ['unknown tag', { version: 1, root: 0, nodes: [{ kind: 'missing' }] }],
    ['extra field', { version: 1, root: 0, nodes: [{ kind: 'null', value: 1 }] }],
    ['missing field', { version: 1, root: 0, nodes: [{ kind: 'string' }] }],
    ['wrong payload type', { version: 1, root: 0, nodes: [{ kind: 'boolean', value: 1 }] }],
    ['non-finite number', { version: 1, root: 0, nodes: [{ kind: 'number', value: Infinity }] }],
    ['noncanonical negative zero', { version: 1, root: 0, nodes: [{ kind: 'number', value: -0 }] }],
    ['bad root', { version: 1, root: 1, nodes: [{ kind: 'null' }] }],
    ['negative zero reference', { version: 1, root: -0, nodes: [{ kind: 'null' }] }],
    ['bad child', { version: 1, root: 0, nodes: [{ kind: 'array', items: [1] }] }],
    ['cycle', { version: 1, root: 0, nodes: [{ kind: 'array', items: [0] }] }],
    ['unreachable', { version: 1, root: 0, nodes: [{ kind: 'null' }, { kind: 'null' }] }],
    ['duplicate key', { version: 1, root: 0, nodes: [{ kind: 'object', prototype: 'object', entries: [[[120], 1], [[120], 1]] }, { kind: 'null' }] }],
    ['string outside UTF-16 range', { version: 1, root: 0, nodes: [{ kind: 'string', value: [65536] }] }],
    ['string negative zero unit', { version: 1, root: 0, nodes: [{ kind: 'string', value: [-0] }] }],
    ['string fraction unit', { version: 1, root: 0, nodes: [{ kind: 'string', value: [1.5] }] }],
    ['string is not a unit array', { version: 1, root: 0, nodes: [{ kind: 'string', value: 'x' }] }],
    ['bad prototype', { version: 1, root: 0, nodes: [{ kind: 'object', prototype: 'class', entries: [] }] }],
    ['bad pair', { version: 1, root: 0, nodes: [{ kind: 'object', prototype: 'null', entries: [['x']] }] }],
  ])('rejects malformed wire: %s', (_name, wire) => {
    expect(() => decodeBoundaryValue(wire)).toThrow(BoundaryValueError);
  });

  it('rejects a deep cyclic wire without overflowing the stack', () => {
    const depth = 15_000;
    const nodes: Array<{ kind: string; items: number[] }> = [];
    for (let i = 0; i < depth; i += 1) {
      nodes.push({ kind: 'array', items: [i + 1 === depth ? 0 : i + 1] });
    }
    const wire = JSON.parse(JSON.stringify({ version: 1, root: 0, nodes })) as unknown;
    expect(() => decodeBoundaryValue(wire)).toThrow(/wire cycle/);
  });

  it('rejects numbers that become non-finite while parsing wire JSON', () => {
    const wire = JSON.parse('{"version":1,"root":0,"nodes":[{"kind":"number","value":1e400}]}') as unknown;
    expect(() => decodeBoundaryValue(wire)).toThrow(/non-finite/);
  });

  it('rejects wire getters, toJSON and proxies without executing them', () => {
    let calls = 0;
    const getter = Object.defineProperty({ version: 1, root: 0, nodes: [] }, 'nodes', {
      enumerable: true, get() { calls += 1; return []; },
    });
    const proxy = new Proxy({}, { ownKeys() { calls += 1; return []; } });
    const method = { version: 1, root: 0, nodes: [], toJSON() { calls += 1; return {}; } };
    for (const wire of [getter, proxy, method, { version: 1, root: 0, nodes: [proxy] }]) {
      expect(() => decodeBoundaryValue(wire)).toThrow(BoundaryValueError);
    }
    expect(calls).toBe(0);
  });
});
