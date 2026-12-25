import { link, mkdir, mkdtemp, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPiConductorAuthContext, ensurePiModelsStore, listPiSetupProviders, removePiUserModel, selectPiUserModel, setPiConductorCommandAuth, syncPiModelsStore, updatePiUserModelDocument } from './conductor-pi-auth.js';
import { loadPiModelResources, loadPiResources } from './pi-resource-loader.js';
import { resolvePiModelConfigFromResources, resolvePiModelSelection } from './pi-conductor-agent.js';
import { resolveConductorModelId } from './resolve-conductor-model-id.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pi-model-management-'));
  const cwd = join(root, 'repo');
  const agentDir = join(root, 'user');
  const projectDir = join(cwd, '.ensemble', 'pi');
  await mkdir(agentDir, { recursive: true });
  await mkdir(projectDir, { recursive: true });
  return { root, cwd, pi: { agentDir, projectDir }, env: {} };
}

describe('Pi user model management', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('selects a slash-containing model for default and auto without changing project settings', async () => {
    const f = await fixture();
    await writeFile(join(f.pi.agentDir, 'models.json'), JSON.stringify({ providers: { local: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'team/model' }] } } }));
    await selectPiUserModel({ ...f, provider: 'local', modelId: 'team/model' });
    let resources = await loadPiModelResources(f);
    for (const model of [undefined, 'default', 'auto']) {
      const requested = resolveConductorModelId(model, { env: {} });
      expect(resolvePiModelSelection(requested, resources.settings, resources.models)).toMatchObject({ provider: 'local', modelId: 'team/model' });
      const runtimeResources = await loadPiResources({ ...f, loadExtensions: false, loadPromptResources: false });
      const context = await createPiConductorAuthContext(f, runtimeResources);
      try {
        await expect(resolvePiModelConfigFromResources({ ...f, modelId: requested, apiKey: 'fixture' }, runtimeResources, context)).resolves.toMatchObject({ provider: 'local', modelId: 'team/model' });
      } finally { await context.modelRuntime.settleCredentialWrites(); }
    }
    const project = '{"defaultProvider":"other","defaultModel":"other/existing"}';
    await writeFile(join(f.pi.projectDir, 'settings.json'), project);
    await selectPiUserModel({ ...f, provider: 'local', modelId: 'team/model' });
    expect(await readFile(join(f.pi.projectDir, 'settings.json'), 'utf8')).toBe(project);
    resources = await loadPiModelResources({ ...f, projectTrusted: true });
    expect(resolvePiModelSelection(undefined, resources.settings, resources.models)).toMatchObject({ provider: 'other', modelId: 'existing' });
  });

  it('removes only a user model and preserves provider metadata and project model', async () => {
    const f = await fixture();
    await writeFile(join(f.pi.agentDir, 'models.json'), JSON.stringify({ providers: { local: { api: 'x', models: [{ id: 'team/model' }, { id: 'keep' }] } }, other: true }));
    const project = JSON.stringify({ providers: { local: { models: [{ id: 'team/model' }] } } });
    await writeFile(join(f.pi.projectDir, 'models.json'), project);
    await removePiUserModel({ ...f, provider: 'local', modelId: 'team/model' });
    expect(JSON.parse(await readFile(join(f.pi.agentDir, 'models.json'), 'utf8'))).toEqual({ providers: { local: { api: 'x', models: [{ id: 'keep' }] } }, other: true });
    expect(await readFile(join(f.pi.projectDir, 'models.json'), 'utf8')).toBe(project);
    await expect(removePiUserModel({ ...f, provider: 'local', modelId: 'missing' })).rejects.toThrow('not found');
  });

  it('rejects project target and a user settings symlink to project', async () => {
    const f = await fixture();
    await expect(updatePiUserModelDocument({ ...f, target: 'project' }, 'models.json', () => ({ changed: true, result: undefined }))).rejects.toThrow('only user');
    await writeFile(join(f.pi.projectDir, 'settings.json'), '{}');
    await symlink(join(f.pi.projectDir, 'settings.json'), join(f.pi.agentDir, 'settings.json'));
    await expect(selectPiUserModel({ ...f, provider: 'openai', modelId: 'gpt-4o' })).rejects.toThrow('project-owned');
  });

  it('detaches hard-linked user store and credentials before sync', async () => {
    const f = await fixture();
    const store = await ensurePiModelsStore(f);
    const projectStore = join(f.pi.projectDir, 'models-store.json');
    const projectAuth = join(f.pi.projectDir, 'auth.json');
    const auth = JSON.stringify({ openai: { type: 'api_key', key: 'fixture-key' } });
    await writeFile(projectStore, '{}');
    await writeFile(projectAuth, auth);
    await unlink(store);
    await link(projectStore, store);
    await link(projectAuth, join(f.pi.agentDir, 'auth.json'));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ id: 'fixture', api: 'openai-responses' }])));
    await syncPiModelsStore({ ...f, provider: 'openai' });
    expect(await readFile(projectStore, 'utf8')).toBe('{}');
    expect(await readFile(projectAuth, 'utf8')).toBe(auth);
    expect(JSON.parse(await readFile(store, 'utf8'))).toHaveProperty('openai');
  });

  it('fails on malformed user models without logging its contents or contacting network', async () => {
    const f = await fixture();
    await writeFile(join(f.pi.agentDir, 'models.json'), '{"apiKey":"fake-secret",');
    const fetch = vi.fn(() => { throw new Error('network forbidden'); });
    vi.stubGlobal('fetch', fetch);
    const error = await syncPiModelsStore({ ...f, provider: 'openai' }).catch((value: Error) => value);
    expect(error.message).toContain('Could not load Pi models.json');
    expect(error.message).not.toContain('fake-secret');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('runs a settings command only for explicit sync and refreshes the store', async () => {
    const f = await fixture();
    const marker = join(f.root, 'command-ran');
    const command = `!printf x >> '${marker}'; printf synthetic-key`;
    const fetch = vi.fn(async () => Response.json([{ id: 'synthetic-model', api: 'openai-responses' }], { headers: { 'last-modified': 'Wed, 01 Jan 2099 00:00:00 GMT' } }));
    vi.stubGlobal('fetch', fetch);
    await setPiConductorCommandAuth({ ...f, provider: 'openai', command });
    await ensurePiModelsStore(f);
    await listPiSetupProviders(f);
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fetch).not.toHaveBeenCalled();
    const result = await syncPiModelsStore({ ...f, provider: 'openai' });
    expect(result.errors).toEqual([]);
    expect(await readFile(marker, 'utf8')).not.toHaveLength(0);
    expect(fetch).toHaveBeenCalled();
    const store = JSON.parse(await readFile(join(f.pi.agentDir, 'models-store.json'), 'utf8'));
    expect(store.openai.models.some((model: { id: string }) => model.id === 'synthetic-model')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('synthetic-key');
  });

  it('uses a static settings key during a mocked sync', async () => {
    const f = await fixture();
    await writeFile(join(f.pi.agentDir, 'settings.json'), JSON.stringify({ apiKeys: { openai: 'synthetic-key' } }));
    const fetch = vi.fn(async () => Response.json([{ id: 'synthetic-model', api: 'openai-responses' }]));
    vi.stubGlobal('fetch', fetch);
    const result = await syncPiModelsStore({ ...f, provider: 'openai' });
    expect(result.errors).toEqual([]);
    expect(fetch).toHaveBeenCalled();
    expect(JSON.parse(await readFile(join(f.pi.agentDir, 'models-store.json'), 'utf8')).openai.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'synthetic-model' })]));
    expect(JSON.stringify(result)).not.toContain('synthetic-key');
  });

  it('does not report a failed settings command as successful', async () => {
    const f = await fixture();
    await setPiConductorCommandAuth({ ...f, provider: 'openai', command: '!exit 1' });
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('network forbidden'); }));
    await expect(syncPiModelsStore({ ...f, provider: 'openai' })).rejects.toThrow('failed to resolve API key');
  });

  it('syncs only through mocked network and reports errors and empty cache', async () => {
    const f = await fixture();
    await ensurePiModelsStore(f);
    await writeFile(join(f.pi.agentDir, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'fake-fixture-key' } }));
    vi.unstubAllEnvs();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ id: 'fake-model', api: 'openai-responses' }], { headers: { 'last-modified': 'Wed, 01 Jan 2099 00:00:00 GMT' } })));
    const result = await syncPiModelsStore({ ...f, provider: 'openai' });
    expect(result.errors).toEqual([]);
    expect(result.providers).toContain('openai');
    expect(JSON.stringify(result)).not.toContain('fake-fixture-key');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 400 })));
    const failed = await syncPiModelsStore({ ...f, provider: 'openai' });
    expect(failed.errors).toContain('openai');
    expect(failed.providers).toContain('openai');
  });
});
