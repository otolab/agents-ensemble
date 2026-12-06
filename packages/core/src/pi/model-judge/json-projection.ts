import { types } from 'node:util';

/**
 * Serialize only plain, lossless JSON values without calling getters or toJSON.
 * A bounded walk is preferable to JSON.stringify on extension-supplied values:
 * stringify can run arbitrary code and silently discard data.
 */
export function serializeLosslessJson(value: unknown, maxBytes: number): string | undefined {
  const chunks: string[] = [];
  const ancestors = new Set<object>();
  let bytes = 0;
  const append = (chunk: string): boolean => {
    bytes += Buffer.byteLength(chunk, 'utf8');
    if (bytes > maxBytes) return false;
    chunks.push(chunk);
    return true;
  };
  const string = (value: string): boolean =>
    Buffer.byteLength(value, 'utf8') <= maxBytes && append(JSON.stringify(value));
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 64) return false;
    if (value === null) return append('null');
    if (typeof value === 'string') return string(value);
    if (typeof value === 'boolean') return append(value ? 'true' : 'false');
    if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) && append(JSON.stringify(value));
    if (typeof value !== 'object' || types.isProxy(value) || ancestors.has(value)) return false;
    const array = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(value);
    if (keys.length > maxBytes) return false;
    ancestors.add(value);
    try {
      if (array) {
        const length = Object.getOwnPropertyDescriptor(value, 'length')?.value;
        if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes || keys.length !== length + 1) return false;
        if (!append('[')) return false;
        for (let i = 0; i < length; i++) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
          if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return false;
          if ((i > 0 && !append(',')) || !visit(descriptor.value, depth + 1)) return false;
        }
        return append(']');
      }
      if (!append('{')) return false;
      let first = true;
      for (const key of keys) {
        if (typeof key !== 'string') return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return false;
        if ((!first && !append(',')) || !string(key) || !append(':') || !visit(descriptor.value, depth + 1)) return false;
        first = false;
      }
      return append('}');
    } finally {
      ancestors.delete(value);
    }
  };
  try { return visit(value, 0) ? chunks.join('') : undefined; } catch { return undefined; }
}
