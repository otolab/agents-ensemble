import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { declarePiConductorProvider, ensurePiModelsStore, listPiSetupApis, listPiSetupProviders } from './conductor-pi-auth.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ensemble-store-init-'));
  const cwd = join(root, 'project');
  const agentDir = join(root, 'user');
  return { cwd, pi: { agentDir, projectDir: join(cwd, '.ensemble', 'pi') } };
}

describe('Pi model store initialization', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('creates only the empty store offline and leaves an existing store untouched', async () => {
    const options = await fixture();
    const fetch = vi.fn(() => { throw new Error('network forbidden'); });
    vi.stubGlobal('fetch', fetch);
    const store = await ensurePiModelsStore(options);
    expect(JSON.parse(await readFile(store, 'utf8'))).toEqual({});
    expect(fetch).not.toHaveBeenCalled();
    await expect(readFile(join(options.pi.agentDir, 'models.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(options.pi.agentDir, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    const existing = '{"custom":{"models":[]}}';
    await writeFile(store, existing);
    await ensurePiModelsStore(options);
    expect(await readFile(store, 'utf8')).toBe(existing);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not load existing user models or credentials when creating the store', async () => {
    const options = await fixture();
    await mkdir(options.pi.agentDir, { recursive: true });
    const marker = join(options.pi.agentDir, 'command-ran');
    const auth = JSON.stringify({ openai: { type: 'api_key', key: `!touch ${marker}` } });
    const models = JSON.stringify({ providers: { openai: { apiKey: `!touch ${marker}` } } });
    await writeFile(join(options.pi.agentDir, 'auth.json'), auth);
    await writeFile(join(options.pi.agentDir, 'models.json'), models);
    const fetch = vi.fn(() => { throw new Error('network forbidden'); });
    vi.stubGlobal('fetch', fetch);
    await ensurePiModelsStore(options);
    expect(await readFile(join(options.pi.agentDir, 'auth.json'), 'utf8')).toBe(auth);
    expect(await readFile(join(options.pi.agentDir, 'models.json'), 'utf8')).toBe(models);
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retries a failed initialization and serializes concurrent initializations', async () => {
    const options = await fixture();
    vi.spyOn(ModelRuntime.prototype, 'refresh').mockRejectedValueOnce(new Error('synthetic failure'));
    await expect(ensurePiModelsStore(options)).rejects.toThrow('synthetic failure');
    await expect(readFile(join(options.pi.agentDir, 'models-store.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    const paths = await Promise.all([ensurePiModelsStore(options), ensurePiModelsStore(options)]);
    expect(paths[0]).toBe(paths[1]);
    expect(JSON.parse(await readFile(paths[0]!, 'utf8'))).toEqual({});
  });

  it('reports a corrupt existing store without rewriting it', async () => {
    const options = await fixture();
    const store = await ensurePiModelsStore(options);
    await writeFile(store, '{invalid');
    await expect(ensurePiModelsStore(options)).rejects.toThrow('invalid JSON');
    expect(await readFile(store, 'utf8')).toBe('{invalid');
  });

  it('unions store entries with runtime providers and preserves independent auth capabilities', async () => {
    const options = await fixture();
    const store = await ensurePiModelsStore(options);
    await writeFile(store, JSON.stringify({ openai: { models: [] }, cached: { models: [{ id: 'x', api: 'custom-api' }] } }));
    const providers = await listPiSetupProviders(options);
    expect(providers.filter((provider) => provider.id === 'openai')).toHaveLength(1);
    expect(providers.find((provider) => provider.id === 'anthropic')?.auth).toEqual({ apiKey: true, oauth: true });
    expect(providers.find((provider) => provider.id === 'cached')?.apis).toContain('custom-api');
    expect(providers.some((provider) => provider.auth.apiKey && !provider.auth.oauth)).toBe(true);
    expect(listPiSetupApis()).toContain('openai-completions');
  });

  it('rejects custom provider declarations that already occur in the store', async () => {
    const options = await fixture();
    const store = await ensurePiModelsStore(options);
    await writeFile(store, '{"existing":{"models":[]}}');
    await expect(declarePiConductorProvider({ ...options, providerId: 'existing', api: 'openai-completions' })).rejects.toThrow('already exists');
    await expect(readFile(join(options.pi.agentDir, 'models.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
