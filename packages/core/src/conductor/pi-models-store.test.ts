import { execFile } from 'node:child_process';
import { link, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { lock } from 'proper-lockfile';
import { afterEach, describe, expect, it } from 'vitest';
import type { ModelsStoreEntry } from '@earendil-works/pi-ai';
import { PiFileModelsStore } from './pi-models-store.js';

const entry: ModelsStoreEntry = { models: [], lastModified: 42 };
const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pi-models-store-'));
  roots.push(root);
  return root;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

// Only the test imports Pi's private class, to compare behavior against Pi 1.11.0.
async function piStore(path: string): Promise<PiFileModelsStore> {
  const pathToInternal = pathToFileURL(join(process.cwd(), 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'core', 'models-store.js')).href;
  const internal = await import(/* @vite-ignore */ pathToInternal);
  return new internal.FileModelsStore(path);
}

describe('PiFileModelsStore', () => {
  it('can read a missing store without creating it and later observes writes', async () => {
    const tempRoot = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(tempRoot, { recursive: true });
    const root = await mkdtemp(join(tempRoot, 'read-only-store-'));
    roots.push(root);
    const path = join(root, 'models-store.json');
    const store = new PiFileModelsStore(path, { createOnRead: false });
    await expect(store.read('probe')).resolves.toBeUndefined();
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    await store.write('probe', entry);
    await expect(store.read('probe')).resolves.toEqual(entry);
  });

  it('does not recreate a store removed while a no-create read waits for the lock', async () => {
    const tempRoot = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(tempRoot, { recursive: true });
    const root = await mkdtemp(join(tempRoot, 'disappearing-store-'));
    roots.push(root);
    const path = join(root, 'models-store.json');
    await writeFile(path, JSON.stringify({ probe: entry }));
    const release = await lock(path);
    const pending = new PiFileModelsStore(path, { createOnRead: false }).read('probe');
    try {
      await sleep(30);
      await rm(path);
    } finally {
      await release();
    }
    await expect(pending).resolves.toBeUndefined();
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('shares the cache across instances while the store is locked', async () => {
    const root = await fixture();
    const path = join(root, 'models-store.json');
    await writeFile(path, JSON.stringify({ probe: entry }));
    const firstPi = await piStore(path);
    expect(await firstPi.read('probe')).toEqual(entry);
    const firstAdapter = new PiFileModelsStore(path);
    expect(await firstAdapter.read('probe')).toEqual(entry);
    const secondPi = await piStore(path);
    const secondAdapter = new PiFileModelsStore(path);
    const release = await lock(path);
    try {
      expect(await secondPi.read('probe')).toEqual(entry);
      expect(await secondAdapter.read('probe')).toEqual(entry);
    } finally {
      await release();
    }
  });

  it('shares cached reads across a symbolic path alias', async () => {
    const root = await fixture();
    const path = join(root, 'models-store.json');
    const alias = join(root, 'alias.json');
    await writeFile(path, JSON.stringify({ probe: entry }));
    await symlink(path, alias);
    expect(await new PiFileModelsStore(path).read('probe')).toEqual(entry);
    const release = await lock(path);
    try {
      expect(await new PiFileModelsStore(alias).read('probe')).toEqual(entry);
    } finally {
      await release();
    }
  });

  it('lets one reader abort without cancelling another shared read', async () => {
    const root = await fixture();
    const path = join(root, 'models-store.json');
    await writeFile(path, JSON.stringify({ probe: entry }));
    const release = await lock(path);
    const controller = new AbortController();
    const first = new PiFileModelsStore(path).read('probe', { signal: controller.signal });
    const second = new PiFileModelsStore(path).read('probe');
    try {
      controller.abort();
      await expect(first).rejects.toThrow();
    } finally {
      await release();
    }
    await expect(second).resolves.toEqual(entry);
  });

  for (const kind of ['hard', 'symbolic'] as const) {
    it(`matches Pi in-place writes through a ${kind} link`, async () => {
      for (const create of [piStore, async (path: string) => new PiFileModelsStore(path)]) {
        const root = await fixture();
        const original = join(root, 'original.json');
        const alias = join(root, 'alias.json');
        await writeFile(original, '{}');
        if (kind === 'hard') await link(original, alias);
        else await symlink(original, alias);
        const store = await create(alias);
        await store.write('probe', entry);
        expect(JSON.parse(await readFile(original, 'utf8')).probe).toEqual(entry);
        expect(JSON.parse(await readFile(alias, 'utf8')).probe).toEqual(entry);
        expect((await stat(original)).ino).toBe((await stat(alias)).ino);
        expect((await lstat(alias)).isSymbolicLink()).toBe(kind === 'symbolic');
      }
    });
  }

  it('coordinates concurrent updates with a Pi writer in a separate process', async () => {
    const root = await fixture();
    const path = join(root, 'models-store.json');
    await writeFile(path, '{}');
    const internal = pathToFileURL(join(process.cwd(), 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'core', 'models-store.js')).href;
    const script = `const {FileModelsStore} = await import(process.argv[1]); const s = new FileModelsStore(process.argv[2]); for (let i = 0; i < 10; i++) await s.write('pi-' + i, {models: []});`;
    const child = promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, internal, path]);
    const adapter = new PiFileModelsStore(path);
    await Promise.all([child, (async () => {
      for (let i = 0; i < 10; i++) await adapter.write(`adapter-${i}`, { models: [] });
    })()]);
    const stored = JSON.parse(await readFile(path, 'utf8'));
    expect(Object.keys(stored)).toHaveLength(20);
  });

  it('matches Pi cached reads while the file is locked', async () => {
    const root = await fixture();
    const path = join(root, 'models-store.json');
    await writeFile(path, JSON.stringify({ probe: entry }));
    const pi = await piStore(path);
    const adapter = new PiFileModelsStore(path);
    expect(await pi.read('probe')).toEqual(entry);
    expect(await adapter.read('probe')).toEqual(entry);
    const release = await lock(path);
    try {
      expect(await pi.read('probe')).toEqual(entry);
      expect(await adapter.read('probe')).toEqual(entry);
    } finally {
      await release();
    }
  });

  it('coordinates updates with Pi on the same path and rejects malformed JSON', async () => {
    const root = await fixture();
    const path = join(root, 'models-store.json');
    await writeFile(path, '{}');
    const pi = await piStore(path);
    const adapter = new PiFileModelsStore(path);
    await Promise.all([pi.write('one', entry), adapter.write('two', entry)]);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ one: entry, two: entry });
    await writeFile(path, '{invalid');
    await expect(adapter.write('three', entry)).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe('{invalid');
  });
});
