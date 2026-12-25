import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { lock } from 'proper-lockfile';
import type { ModelsStore, ModelsStoreEntry, ModelsStoreOperationOptions } from '@earendil-works/pi-ai';

type StoreData = Record<string, ModelsStoreEntry>;
interface ReadState {
  revision?: string;
  data: StoreData;
  reload?: { controller: AbortController; promise: Promise<StoreData>; readers: number };
}
const readStates = new Map<string, ReadState>();

function waitForRead<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function canonicalStorePath(path: string): string {
  try { return realpathSync(path); } catch {
    try { return join(realpathSync(dirname(path)), basename(path)); }
    catch { return resolve(path); }
  }
}

/**
 * Pi-compatible file store for the runtime. This is separate from Ensemble's
 * user-root-locked store management operations and does not perform their
 * project-boundary checks or hard-link detachment.
 */
export class PiFileModelsStore implements ModelsStore {
  constructor(
    private readonly path: string,
    private readonly options: { createOnRead?: boolean } = {},
  ) {}

  private getState(): ReadState {
    const key = canonicalStorePath(this.path);
    let state = readStates.get(key);
    if (!state) { state = { data: {} }; readStates.set(key, state); }
    return state;
  }

  async read(providerId: string, options?: ModelsStoreOperationOptions): Promise<ModelsStoreEntry | undefined> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    if (this.options.createOnRead === false) {
      try {
        statSync(this.path);
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
          return undefined;
        }
        throw error;
      }
    }
    const state = this.getState();
    const revision = this.fileRevision();
    if (revision !== undefined && revision === state.revision) {
      const entry = state.data[providerId];
      return entry ? structuredClone(entry) : undefined;
    }
    if (!state.reload) {
      const controller = new AbortController();
      const reload = { controller, readers: 0, promise: this.withLock(async (data) => {
        state.data = data;
        state.revision = this.fileRevision();
        return { result: data };
      }, { signal: controller.signal, createIfMissing: this.options.createOnRead !== false }).catch((error: unknown) => {
        if (this.options.createOnRead === false && typeof error === 'object' && error !== null &&
            'code' in error && error.code === 'ENOENT') return {} as StoreData;
        throw error;
      }) };
      state.reload = reload;
      void reload.promise.then(() => {
        if (state.reload === reload) state.reload = undefined;
      }, () => {
        if (state.reload === reload) state.reload = undefined;
      });
    }
    const reload = state.reload;
    reload.readers++;
    try {
      const data = await waitForRead(reload.promise, signal);
      signal?.throwIfAborted();
      const entry = data[providerId];
      return entry ? structuredClone(entry) : undefined;
    } finally {
      if (--reload.readers === 0 && state.reload === reload) {
        state.reload = undefined;
        reload.controller.abort();
      }
    }
  }

  private fileRevision(): string | undefined {
    try {
      const stats = statSync(this.path, { bigint: true });
      return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
    } catch {
      return undefined;
    }
  }

  async write(providerId: string, entry: ModelsStoreEntry, options?: ModelsStoreOperationOptions): Promise<void> {
    await this.withLock(async (data) => {
      data[providerId] = structuredClone(entry);
      return { result: undefined, next: JSON.stringify(data, null, 2) };
    }, options);
  }

  async delete(providerId: string, options?: ModelsStoreOperationOptions): Promise<void> {
    await this.withLock(async (data) => {
      delete data[providerId];
      return { result: undefined, next: JSON.stringify(data, null, 2) };
    }, options);
  }

  private async withLock<T>(
    operation: (data: Record<string, ModelsStoreEntry>) => Promise<{ result: T; next?: string }>,
    options?: ModelsStoreOperationOptions & { createIfMissing?: boolean },
  ): Promise<T> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    if (options?.createIfMissing !== false) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      if (!existsSync(this.path)) writeFileSync(this.path, '{}', { encoding: 'utf8', mode: 0o600, flag: 'a' });
    }

    let compromised: Error | undefined;
    const deadline = Date.now() + 30_000;
    let retry = 0;
    let epermRetries = 0;
    let release: (() => Promise<void>) | undefined;
    while (!release) {
      signal?.throwIfAborted();
      try {
        release = await lock(this.path, {
          retries: 0,
          stale: 30_000,
          onCompromised: (error) => { compromised = error; },
        });
      } catch (error) {
        signal?.throwIfAborted();
        const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
        const retryable = code === 'ELOCKED' || (code === 'EPERM' && process.platform === 'win32');
        const remaining = deadline - Date.now();
        if (!retryable || remaining <= 0 || (code === 'EPERM' && ++epermRetries > 5)) throw error;
        const baseDelay = Math.min(10 * 2 ** retry++, 1_000);
        const delay = Math.min(Math.round(baseDelay * (1 + Math.random())), remaining);
        await sleep(delay, undefined, signal ? { signal } : undefined);
      }
    }
    const check = () => {
      if (compromised) throw compromised;
      signal?.throwIfAborted();
    };
    try {
      check();
      const content = existsSync(this.path) ? readFileSync(this.path, 'utf8') : '';
      const data = content ? JSON.parse(content.replace(/^\uFEFF/, '')) as Record<string, ModelsStoreEntry> : {};
      const { result, next } = await operation(data);
      check();
      if (next !== undefined) {
        writeFileSync(this.path, next, { encoding: 'utf8', mode: 0o600 });
        this.getState().revision = undefined;
      }
      check();
      return result;
    } finally {
      try { await release(); } catch { /* Pi ignores unlock errors after compromise. */ }
    }
  }
}
