import { types } from 'node:util';

/**
 * Values accepted at the transition boundary. The runtime validator additionally
 * enforces finite numbers, plain prototypes, data properties and dense arrays.
 * Sharing is allowed; cycles are not. Property descriptor flags and reference
 * identity are not part of the wire contract.
 */
export type BoundaryValue =
  | undefined
  | null
  | boolean
  | string
  | number
  | readonly BoundaryValue[]
  | { readonly [key: string]: BoundaryValue };

/**
 * Structural check for named interfaces, which TypeScript does not consider
 * assignable to a string-indexed BoundaryValue object. Runtime validation is
 * still required for finite numbers, prototypes, descriptors and cycles.
 */
export type BoundaryRoot = undefined | null | boolean | string | number | object;

type BoundaryMember<T> =
  0 extends 1 & T ? never
  : [BoundaryValue] extends [T] ? [T] extends [BoundaryValue] ? T : never
  : T extends unknown
    ? T extends undefined | null | boolean | string | number ? T
      : T extends (...args: never[]) => unknown ? never
      : keyof T extends never ? never
      : T extends object ? BoundaryCompatible<T>
      : never
    : never;

export type BoundaryCompatible<T> = {
  [K in keyof T]: K extends symbol ? never : BoundaryMember<T[K]>;
};

/** A payload must not contain an unbounded object, any, or a callable. */
export type BoundaryPayload<T> = BoundaryMember<T>;

/**
 * Wire sequences are arrays with null prototypes when encoded. They have no
 * array methods or iterator until parsed from JSON; indexed access is safe.
 */
export interface BoundaryWireSequence<T> {
  readonly length: number;
  readonly [index: number]: T;
}

export interface BoundaryWireEntry {
  readonly length: 2;
  readonly 0: BoundaryWireSequence<number>;
  readonly 1: number;
}

/** A flat node table keeps JSON serialization depth independent of value depth. */
export type BoundaryWireNode =
  | { readonly kind: 'undefined' | 'null' | 'negativeZero' }
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'string'; readonly value: BoundaryWireSequence<number> }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'array'; readonly items: BoundaryWireSequence<number> }
  | {
      readonly kind: 'object';
      readonly prototype: 'object' | 'null';
      readonly entries: BoundaryWireSequence<BoundaryWireEntry>;
    };

export interface BoundaryWire {
  readonly version: 1;
  readonly root: number;
  readonly nodes: BoundaryWireSequence<BoundaryWireNode>;
}

/** Does not include user-controlled property names or values in diagnostics. */
export class BoundaryValueError extends Error {
  constructor(reason: string) {
    super(`Invalid transition boundary value: ${reason}`);
    this.name = 'BoundaryValueError';
  }
}

function fail(reason: string): never {
  throw new BoundaryValueError(reason);
}

type Container = object;
type Entry = readonly [string, unknown];

// Internal lists have no inherited numeric setters or methods. This also keeps
// a polluted Array.prototype from executing a getter during validation.
function list<T>(): T[] {
  return Object.setPrototypeOf([], null) as T[];
}

function append<T>(items: T[], value: T): void {
  items[items.length] = value;
}

function take<T>(items: T[]): T {
  const index = items.length - 1;
  const value = items[index]!;
  items.length = index;
  return value;
}

/**
 * Inspect own descriptors only, after excluding proxies. In particular, never
 * read a caller property, enumerate via for..in, or call toJSON. Array length
 * is the sole permitted non-enumerable own property.
 */
function inspectContainer(value: Container, wireArrays: boolean): Entry[] {
  if (types.isProxy(value)) fail('proxy');
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array) {
    if (prototype !== Array.prototype && !(wireArrays && prototype === null)) {
      fail('array prototype');
    }
  } else if (prototype !== Object.prototype && prototype !== null) {
    fail('object prototype');
  }

  const keys = Reflect.ownKeys(value);
  const entries = list<Entry>();
  if (array) {
    const length = Object.getOwnPropertyDescriptor(value, 'length');
    if (!length || !Object.hasOwn(length, 'value') || typeof length.value !== 'number') {
      fail('array length');
    }
    // Reject holes and extra keys before iterating the length, including an
    // enormous sparse array. Array length itself is always an own key.
    if (keys.length !== length.value + 1) fail('sparse array or extra property');
    for (let i = 0; i < length.value; i += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
      if (!descriptor) fail('sparse array or extra property');
      if (!descriptor.enumerable) fail('non-enumerable property');
      if (!Object.hasOwn(descriptor, 'value')) fail('accessor property');
      append(entries, [String(i), descriptor.value]);
    }
    return entries;
  }

  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (typeof key !== 'string') fail('symbol key');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) fail('missing property descriptor');
    if (!descriptor.enumerable) fail('non-enumerable property');
    if (!Object.hasOwn(descriptor, 'value')) fail('accessor property');
    append(entries, [key, descriptor.value]);
  }
  return entries;
}

function validate(value: unknown, wireArrays: boolean): void {
  const active = new WeakSet<object>();
  const done = new WeakSet<object>();
  const stack = list<{ value: unknown; exit: boolean }>();
  append(stack, { value, exit: false });
  while (stack.length > 0) {
    const current = take(stack);
    const item = current.value;
    if (current.exit) {
      active.delete(item as object);
      done.add(item as object);
      continue;
    }
    if (item === null || item === undefined || typeof item === 'string' || typeof item === 'boolean') continue;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) fail('non-finite number');
      continue;
    }
    if (typeof item !== 'object') fail('unsupported primitive');
    if (types.isProxy(item)) fail('proxy');
    if (active.has(item)) fail('cycle');
    if (done.has(item)) continue;
    const entries = inspectContainer(item, wireArrays);
    active.add(item);
    append(stack, { value: item, exit: true });
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      append(stack, { value: entries[i]![1], exit: false });
    }
  }
}

export function assertBoundaryValue(value: unknown): asserts value is BoundaryValue {
  validate(value, false);
}

// Null-prototype wire containers ensure even an inherited Object/Array
// prototype toJSON is not invoked by JSON.stringify on the encoder's result.
function wireObject<T extends object>(properties: T): T {
  return Object.assign(Object.create(null) as T, properties);
}

function wireArray<T>(): T[] {
  return list<T>();
}

// Lean strings contain Unicode scalar values, whereas JavaScript strings may
// contain lone UTF-16 surrogates. Encode code units as numbers so JSON parsers
// cannot silently replace those valid JavaScript strings with U+FFFD.
function encodeString(value: string): number[] {
  const units = wireArray<number>();
  for (let i = 0; i < value.length; i += 1) append(units, value.charCodeAt(i));
  return units;
}

function decodeString(value: unknown): string {
  if (!Array.isArray(value)) fail('wire string');
  let result = '';
  for (let i = 0; i < value.length; i += 1) {
    const unit: unknown = value[i];
    if (typeof unit !== 'number' || !Number.isInteger(unit) || Object.is(unit, -0) || unit < 0 || unit > 0xffff) {
      fail('wire string code unit');
    }
    result += String.fromCharCode(unit);
  }
  return result;
}

/** Validate at the time of encoding, then build a JSON-safe tagged wire table. */
export function encodeBoundaryValue(value: unknown): BoundaryWire {
  assertBoundaryValue(value);
  const nodes = wireArray<BoundaryWireNode>();
  const seen = new WeakMap<object, number>();
  const pending = list<{ value: object; index: number }>();

  function add(item: unknown): number {
    if (item !== null && typeof item === 'object') {
      const previous = seen.get(item);
      if (previous !== undefined) return previous;
      const index = nodes.length;
      // Reserve the position before visiting children, also for shared objects.
      nodes[index] = wireObject({ kind: 'null' });
      seen.set(item, index);
      append(pending, { value: item, index });
      return index;
    }
    const index = nodes.length;
    if (item === undefined) nodes[index] = wireObject({ kind: 'undefined' });
    else if (item === null) nodes[index] = wireObject({ kind: 'null' });
    else if (typeof item === 'boolean') nodes[index] = wireObject({ kind: 'boolean', value: item });
    else if (typeof item === 'string') nodes[index] = wireObject({ kind: 'string', value: encodeString(item) });
    else if (typeof item === 'number') {
      nodes[index] = Object.is(item, -0)
        ? wireObject({ kind: 'negativeZero' })
        : wireObject({ kind: 'number', value: item });
    } else {
      // The validation above makes this unreachable.
      fail('unsupported primitive');
    }
    return index;
  }

  const root = add(value);
  while (pending.length > 0) {
    const { value: container, index } = take(pending);
    const entries = inspectContainer(container, false);
    if (Array.isArray(container)) {
      const items = wireArray<number>();
      for (let i = 0; i < entries.length; i += 1) append(items, add(entries[i]![1]));
      nodes[index] = wireObject({ kind: 'array', items });
    } else {
      const pairs = wireArray<BoundaryWireEntry>();
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        const key = entry[0];
        const child = entry[1];
        const pair = wireArray<BoundaryWireSequence<number> | number>();
        pair[0] = encodeString(key);
        pair[1] = add(child);
        append(pairs, pair as unknown as BoundaryWireEntry);
      }
      nodes[index] = wireObject({
        kind: 'object',
        prototype: Object.getPrototypeOf(container) === null ? 'null' : 'object',
        entries: pairs,
      });
    }
  }
  return wireObject({ version: 1, root, nodes });
}

function record(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('wire object');
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length) fail('wire fields');
  for (let i = 0; i < fields.length; i += 1) {
    if (!Object.hasOwn(value, fields[i]!)) fail('wire fields');
  }
  return value as Record<string, unknown>;
}

function indexValue(value: unknown, length: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    Object.is(value, -0) ||
    value < 0 ||
    value >= length
  ) {
    fail('wire node reference');
  }
  return value;
}

/** Validate the entire wire, including graph structure, before constructing values. */
export function decodeBoundaryValue(input: unknown): BoundaryValue {
  // Encoder-produced wire arrays have null prototypes; parsed JSON arrays use
  // Array.prototype. Both are accepted only by the wire validator.
  validate(input, true);
  const wire = record(input, ['version', 'root', 'nodes']);
  if (wire.version !== 1 || !Array.isArray(wire.nodes) || wire.nodes.length === 0) fail('wire header');
  const nodes = wire.nodes as unknown[];
  const root = indexValue(wire.root, nodes.length);
  const values = list<BoundaryValue>();
  const edges = list<number[]>();
  const objectKeys = list<string[] | undefined>();

  for (let i = 0; i < nodes.length; i += 1) {
    const node = record(nodes[i], nodeFields(nodes[i]));
    const children = list<number>();
    switch (node.kind) {
      case 'undefined': values[i] = undefined; break;
      case 'null': values[i] = null; break;
      case 'negativeZero': values[i] = -0; break;
      case 'boolean':
        if (typeof node.value !== 'boolean') fail('wire boolean');
        values[i] = node.value;
        break;
      case 'string':
        values[i] = decodeString(node.value);
        break;
      case 'number':
        if (typeof node.value !== 'number' || !Number.isFinite(node.value) || Object.is(node.value, -0)) fail('wire number');
        values[i] = node.value;
        break;
      case 'array':
        if (!Array.isArray(node.items)) fail('wire array');
        for (let j = 0; j < node.items.length; j += 1) {
          append(children, indexValue(node.items[j], nodes.length));
        }
        values[i] = [];
        break;
      case 'object': {
        if (
          (node.prototype !== 'object' && node.prototype !== 'null') ||
          !Array.isArray(node.entries)
        ) fail('wire object entries');
        const keys = list<string>();
        const unique = new Set<string>();
        for (let j = 0; j < node.entries.length; j += 1) {
          const pair: unknown = node.entries[j];
          if (!Array.isArray(pair) || pair.length !== 2) fail('wire entry');
          const key = decodeString(pair[0]);
          if (unique.has(key)) fail('duplicate wire key');
          unique.add(key);
          append(keys, key);
          append(children, indexValue(pair[1], nodes.length));
        }
        objectKeys[i] = keys;
        values[i] = Object.create(node.prototype === 'null' ? null : Object.prototype) as BoundaryValue;
        break;
      }
      default: fail('wire node kind');
    }
    edges[i] = children;
  }

  // Reject cycles and unreachable nodes; shared descendants are valid. Iterative
  // traversal avoids a call-stack limit for deep but otherwise valid values.
  const colors = new Uint8Array(nodes.length);
  const stack = list<{ index: number; exit: boolean }>();
  append(stack, { index: root, exit: false });
  let reached = 0;
  while (stack.length > 0) {
    const current = take(stack);
    if (current.exit) {
      colors[current.index] = 2;
      continue;
    }
    if (colors[current.index] === 1) fail('wire cycle');
    if (colors[current.index] === 2) continue;
    colors[current.index] = 1;
    reached += 1;
    append(stack, { index: current.index, exit: true });
    const children = edges[current.index]!;
    for (let i = children.length - 1; i >= 0; i -= 1) append(stack, { index: children[i]!, exit: false });
  }
  if (reached !== nodes.length) fail('unreachable wire node');

  for (let i = 0; i < nodes.length; i += 1) {
    const keys = objectKeys[i];
    const children = edges[i]!;
    if (keys) {
      const target = values[i] as object;
      for (let j = 0; j < keys.length; j += 1) {
        Object.defineProperty(target, keys[j]!, wireObject({
          value: values[children[j]!], enumerable: true, writable: true, configurable: true,
        }));
      }
    } else if (Array.isArray(values[i])) {
      const target = values[i] as BoundaryValue[];
      for (let j = 0; j < children.length; j += 1) {
        Object.defineProperty(target, String(j), wireObject({
          value: values[children[j]!], enumerable: true, writable: true, configurable: true,
        }));
      }
    }
  }
  return values[root];
}

/** Read only an already validated own data descriptor, never an inherited key. */
function nodeFields(value: unknown): readonly string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('wire node');
  const kind = Object.getOwnPropertyDescriptor(value, 'kind')?.value;
  switch (kind) {
    case 'undefined': case 'null': case 'negativeZero': return ['kind'];
    case 'boolean': case 'string': case 'number': return ['kind', 'value'];
    case 'array': return ['kind', 'items'];
    case 'object': return ['kind', 'prototype', 'entries'];
    default: return fail('wire node kind');
  }
}
