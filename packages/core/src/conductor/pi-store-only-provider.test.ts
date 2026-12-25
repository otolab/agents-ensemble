import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Model } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPiConductorAuthContext, hasPiConductorAuth, listPiConductorModels } from './conductor-pi-auth.js';
import { loadPiResources } from './pi-resource-loader.js';
import { resolvePiModelConfigFromResources } from './pi-conductor-agent.js';
import { PiFileModelsStore } from './pi-models-store.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

async function fixture(credential?: Record<string, unknown>) {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'store-only-runtime-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const marker = join(dir, 'events'), script = join(dir, 'fixture.cjs');
  await writeFile(script, "require('node:fs').appendFileSync(process.argv[2], process.argv[3]+'\\n');if(process.argv[3]==='fail')process.exit(3);if(process.argv[3]!=='empty')process.stdout.write(process.argv[3]+'-value')");
  const command = (arg: string) => `!${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(marker)} ${arg}`;
  const model = (id: string): Model<'openai-completions'> => ({ id, name: id, provider: 'custom-store', api: 'openai-completions', baseUrl: 'https://fixture.invalid', input: ['text'], reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1024, maxTokens: 200, headers: { 'X-Store': command('header') } });
  const store = new PiFileModelsStore(join(agentDir, 'models-store.json'));
  await store.write('custom-store', { models: [model('old')], lastModified: 9_999_999_999_999 });
  if (credential) await writeFile(join(agentDir, 'auth.json'), JSON.stringify({ 'custom-store': credential.key === '@command' ? { ...credential, key: command(String(credential.command)), command: undefined } : credential }));
  const options = { cwd, env: {}, pi: { agentDir, projectDir }, modelId: 'custom-store/old' };
  const events = async () => { try { return (await readFile(marker, 'utf8')).trim().split('\n').filter(Boolean); } catch { return []; } };
  return { options, store, model, command, events };
}

describe('synthetic store-only custom provider', () => {
  it('uses stored auth, preserves literal store headers, dispatches a mock request and follows refresh', async () => {
    const f = await fixture({ type: 'api_key', key: 'fixture-key' });
    const resources = await loadPiResources({ ...f.options, loadExtensions: false, loadPromptResources: false });
    const context = await createPiConductorAuthContext(f.options, resources);
    try {
      const runtime = context.modelRuntime;
      const model = runtime.getModel('custom-store', 'old')!;
      expect(runtime.getRegisteredNativeProvider('custom-store')).toBeDefined();
      expect(runtime.getAvailableSnapshot()).toContainEqual(model);
      expect(await resolvePiModelConfigFromResources(f.options, resources, context)).toMatchObject({ provider: 'custom-store', modelId: 'old' });
      expect(await listPiConductorModels({ ...f.options, provider: 'custom-store' })).toEqual([expect.objectContaining({ id: 'custom-store/old' })]);
      const auth = await runtime.getAuth(model);
      expect(auth).toMatchObject({ source: 'stored credential', auth: { apiKey: 'fixture-key', headers: { 'X-Store': f.command('header') } } });
      const dispatch = vi.spyOn(runtime.getProvider('custom-store')!, 'streamSimple').mockImplementation((_m, _c, options) => {
        expect(options?.headers).toMatchObject({ 'X-Store': f.command('header') });
        expect(options?.apiKey).toBe('fixture-key');
        throw new Error('mock transport stop');
      });
      const response = await runtime.streamSimple(model, { messages: [] }).result();
      expect(response.errorMessage).toBe('mock transport stop');
      expect(dispatch).toHaveBeenCalledOnce();
      expect(await f.events()).toEqual([]);
      await f.store.write('custom-store', { models: [f.model('new')], lastModified: 9_999_999_999_999 });
      await runtime.refresh({ allowNetwork: false, providers: ['custom-store'] });
      expect(runtime.getModel('custom-store', 'old')).toBeUndefined();
      expect(runtime.getModel('custom-store', 'new')).toBeDefined();
      expect(runtime.getAvailableSnapshot().some((m) => m.provider === 'custom-store' && m.id === 'new')).toBe(true);
      await f.store.delete('custom-store');
      await runtime.refresh({ allowNetwork: false, providers: ['custom-store'] });
      expect(runtime.getModel('custom-store', 'new')).toBeUndefined();
    } finally { await context.modelRuntime.dispose(); }
  });

  it('composes a user-side model-less custom provider over its stored catalog', async () => {
    const f = await fixture({ type: 'api_key', key: 'fixture-key' });
    await writeFile(join(f.options.pi.agentDir, 'models.json'), JSON.stringify({ providers: {
      'custom-store': { api: 'openai-completions', baseUrl: 'https://configured.invalid', headers: { 'X-Provider': 'configured' }, modelOverrides: { old: { contextWindow: 2048 } } },
    } }));
    const context = await createPiConductorAuthContext(f.options);
    try {
      const runtime = context.modelRuntime;
      const model = runtime.getModel('custom-store', 'old')!;
      expect(runtime.getRegisteredNativeProvider('custom-store')).toBeDefined();
      expect(model.contextWindow).toBe(2048);
      const auth = await runtime.getAuth(model);
      expect(auth).toMatchObject({ source: 'stored credential', auth: { headers: { 'X-Provider': 'configured', 'X-Store': f.command('header') } } });
      expect(await f.events()).toEqual([]);
    } finally { await context.modelRuntime.dispose(); }
  });

  it('retains a stored catalog under a model-less project overlay', async () => {
    const f = await fixture({ type: 'api_key', key: 'fixture-key' });
    await writeFile(join(f.options.pi.projectDir, 'models.json'), JSON.stringify({ providers: {
      'custom-store': { api: 'openai-completions', baseUrl: 'https://configured.invalid', headers: { 'X-Project': '$FIXTURE_HEADER' }, modelOverrides: { old: { contextWindow: 2048 } } },
    } }));
    const context = await createPiConductorAuthContext({ ...f.options, projectTrusted: true });
    try {
      const runtime = context.modelRuntime;
      const model = runtime.getModel('custom-store', 'old')!;
      expect(runtime.getRegisteredNativeProvider('custom-store')).toBeDefined();
      expect(runtime.getRegisteredProviderConfig('custom-store')).toBeUndefined();
      expect(model.contextWindow).toBe(2048);
      expect(await runtime.getAuth(model, { env: { FIXTURE_HEADER: 'value' } })).toMatchObject({
        source: 'stored credential', auth: { headers: { 'X-Project': 'value', 'X-Store': f.command('header') } },
      });
      expect(await f.events()).toEqual([]);
    } finally { await context.modelRuntime.dispose(); }
  });

  it('does not expose a model-less configured custom catalog without a stored entry', async () => {
    const f = await fixture();
    await writeFile(join(f.options.pi.agentDir, 'models.json'), JSON.stringify({ providers: {
      'custom-store': { api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey: 'configured-key' },
    } }));
    const context = await createPiConductorAuthContext(f.options);
    try {
      expect(context.modelRuntime.getRegisteredNativeProvider('custom-store')).toBeUndefined();
      expect(context.modelRuntime.getModel('custom-store', 'old')).toBeUndefined();
    } finally { await context.modelRuntime.dispose(); }
  });

  it('keeps scoped refresh and cancellation isolated across store-only providers', async () => {
    const f = await fixture({ type: 'api_key', key: 'fixture-key' });
    await writeFile(join(f.options.pi.agentDir, 'auth.json'), JSON.stringify({
      'custom-store': { type: 'api_key', key: 'fixture-key' }, second: { type: 'api_key', key: 'fixture-key' },
    }));
    const second = (id: string) => ({ ...f.model(id), provider: 'second' });
    await f.store.write('second', { models: [second('other-old')], lastModified: 9_999_999_999_999 });
    const context = await createPiConductorAuthContext(f.options);
    try {
      const runtime = context.modelRuntime;
      expect(runtime.getModel('custom-store', 'old')).toBeDefined();
      expect(runtime.getModel('second', 'other-old')).toBeDefined();
      await f.store.write('custom-store', { models: [f.model('new')], lastModified: 9_999_999_999_999 });
      await f.store.write('second', { models: [second('other-new')], lastModified: 9_999_999_999_999 });
      const aborted = new AbortController(); aborted.abort();
      const canceled = await runtime.refresh({ allowNetwork: false, providers: ['custom-store'], signal: aborted.signal });
      expect(canceled.aborted).toBe(true);
      expect(runtime.getModel('custom-store', 'old')).toBeDefined();
      await runtime.refresh({ allowNetwork: false, providers: ['custom-store'] });
      expect(runtime.getModel('custom-store', 'new')).toBeDefined();
      expect(runtime.getModel('second', 'other-old')).toBeDefined();
      expect(runtime.getModel('second', 'other-new')).toBeUndefined();
      await runtime.refresh({ allowNetwork: false, providers: ['second'] });
      expect(runtime.getModel('second', 'other-new')).toBeDefined();
    } finally { await context.modelRuntime.dispose(); }
  });

  it('reconciles a stored credential added and removed after runtime creation', async () => {
    const f = await fixture();
    const context = await createPiConductorAuthContext(f.options);
    try {
      const runtime = context.modelRuntime;
      expect(runtime.getModel('custom-store', 'old')).toBeUndefined();
      await writeFile(join(f.options.pi.agentDir, 'auth.json'), JSON.stringify({ 'custom-store': { type: 'api_key', key: 'fixture-key' } }));
      const added = await runtime.refresh({ allowNetwork: false, providers: ['custom-store'] });
      expect([...added.errors]).toEqual([]);
      expect(runtime.getModel('custom-store', 'old')).toBeDefined();
      expect(runtime.getAvailableSnapshot().some(model => model.provider === 'custom-store')).toBe(true);
      await writeFile(join(f.options.pi.agentDir, 'auth.json'), '{}');
      const removed = await runtime.refresh({ allowNetwork: false, providers: ['custom-store'] });
      expect([...removed.errors]).toEqual([]);
      expect(runtime.getRegisteredNativeProvider('custom-store')).toBeUndefined();
      expect(runtime.getModel('custom-store', 'old')).toBeUndefined();
    } finally { await context.modelRuntime.dispose(); }
  });

  it('does not register or display an orphan without any stored credential', async () => {
    const f = await fixture();
    const context = await createPiConductorAuthContext(f.options);
    try {
      expect(context.modelRuntime.getRegisteredNativeProvider('custom-store')).toBeUndefined();
      expect(context.modelRuntime.getModel('custom-store', 'old')).toBeUndefined();
      expect(await hasPiConductorAuth(f.options)).toBe(false);
      await expect(listPiConductorModels({ ...f.options, provider: 'custom-store' })).rejects.toThrow('No authenticated Pi models');
      expect(await f.events()).toEqual([]);
    } finally { await context.modelRuntime.dispose(); }
  });

  it.each([['good', true], ['fail', false], ['empty', false]] as const)('uses Pi availability for a stored %s command', async (kind, available) => {
    const f = await fixture({ type: 'api_key', key: '@command', command: kind });
    expect(await hasPiConductorAuth(f.options)).toBe(true);
    expect(await f.events()).toEqual([]);
    const context = await createPiConductorAuthContext(f.options);
    try {
      const runtime = context.modelRuntime;
      expect(runtime.getRegisteredNativeProvider('custom-store')).toBeDefined();
      expect(runtime.getAvailableSnapshot().some((m) => m.provider === 'custom-store' && m.id === 'old')).toBe(available);
      const auth = await runtime.getAuth('custom-store');
      if (available) {
        expect(auth).toMatchObject({ source: 'stored credential', auth: { apiKey: 'good-value' } });
        expect(await listPiConductorModels({ ...f.options, provider: 'custom-store' })).toEqual([expect.objectContaining({ id: 'custom-store/old' })]);
      } else {
        expect(auth).toBeUndefined();
        await expect(listPiConductorModels({ ...f.options, provider: 'custom-store' })).rejects.toThrow('No authenticated Pi models');
      }
      await runtime.refresh({ allowNetwork: false, providers: ['custom-store'] });
      expect(await f.events()).toEqual([kind]);
    } finally { await context.modelRuntime.dispose(); }
  });
});
