import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryCredentialStore, InMemoryModelsStore, type Model } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPiConductorAuthContext, preparePiConductorCommandAuthForRequest } from './conductor-pi-auth.js';
import { loadPiModelResources, loadPiResources } from './pi-resource-loader.js';
import { resolvePiModelConfigFromResources, resolvePiModelDetailsFromResources } from './pi-conductor-agent.js';
import { PiFileModelsStore } from './pi-models-store.js';
import {
  collectPiWorkerModelCostRates,
  createPiModelResolutionRuntime,
  extractPiModelCostRates,
  piModelCostRatesByModelId,
} from './pi-model-resolution.js';

const agentDirs: string[] = [];
afterEach(async () => {
  await Promise.all(agentDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeAgentDir(files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pi-model-resolution-'));
  agentDirs.push(dir);
  for (const [name, value] of Object.entries(files)) {
    await writeFile(join(dir, name), JSON.stringify(value));
  }
  return dir;
}

const probeModel = (cost: Record<string, number>) => ({
  id: 'probe-1', name: 'Probe', api: 'openai-responses', provider: 'openai',
  baseUrl: 'https://example.invalid/v1', reasoning: false, input: ['text'],
  cost, contextWindow: 1000, maxTokens: 100,
});

describe('createPiModelResolutionRuntime (Pi 1.11.0 precedence)', () => {
  it('restores an injected store without creating a store file', async () => {
    const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'injected-store-'));
    agentDirs.push(dir);
    const store = new InMemoryModelsStore();
    const model: Model<'openai-responses'> = {
      id: 'injected-model', name: 'injected-model', api: 'openai-responses', provider: 'openai',
      baseUrl: 'https://fixture.invalid/v1', reasoning: false, input: ['text'],
      cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, contextWindow: 1000, maxTokens: 100,
    };
    await store.write('openai', { models: [model], lastModified: 9_999_999_999_999 });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir, modelsPath: null, modelsStore: store });
    try {
      expect(runtime.getModel('openai', model.id)?.cost.input).toBe(1);
      await expect(import('node:fs/promises').then(({ stat }) => stat(join(dir, 'models-store.json')))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await runtime.dispose();
    }
  });

  it('uses the file adapter without creating a missing store during offline resolution', async () => {
    const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'file-adapter-'));
    agentDirs.push(dir);
    const path = join(dir, 'models-store.json');
    const store = new PiFileModelsStore(path, { createOnRead: false });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir, modelsPath: null, modelsStore: store });
    try {
      await expect(import('node:fs/promises').then(({ stat }) => stat(path))).rejects.toMatchObject({ code: 'ENOENT' });
      const model: Model<'openai-responses'> = {
        id: 'file-adapter-model', name: 'file-adapter-model', api: 'openai-responses', provider: 'openai',
        baseUrl: 'https://fixture.invalid/v1', reasoning: false, input: ['text'],
        cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, contextWindow: 1000, maxTokens: 100,
      };
      await store.write('openai', { models: [model], lastModified: 9_999_999_999_999 });
      await runtime.refresh({ allowNetwork: false });
      expect(runtime.getModel('openai', model.id)?.cost.input).toBe(1);
    } finally {
      await runtime.dispose();
    }
  });

  it('registers a handwritten-only project provider with effective overrides and headers', async () => {
    const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'handwritten-conductor-'));
    agentDirs.push(dir);
    const cwd = join(dir, 'project');
    const agentDir = join(dir, 'user');
    const projectDir = join(cwd, '.ensemble', 'pi');
    await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
    await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { handwritten: {
      api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey: 'fixture-key',
      headers: { 'X-Provider': '$FIXTURE_VALUE' },
      models: [{ id: 'model', headers: { 'X-Model': '${FIXTURE_VALUE}' }, futureModelField: 'ignored' }],
      modelOverrides: { model: { contextWindow: 2048, headers: { 'X-Override': 'override' } } },
    } } }));
    const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
    try {
      const model = context.modelRuntime.getModel('handwritten', 'model');
      expect(model?.contextWindow).toBe(2048);
      expect(model).not.toHaveProperty('futureModelField');
      const auth = await context.modelRuntime.getAuth(model!, { env: { FIXTURE_VALUE: 'fixture-value' } });
      expect(auth?.source).toBe('configured API key');
      expect(auth?.auth.headers).toEqual({ 'X-Provider': 'fixture-value', 'X-Model': 'fixture-value', 'X-Override': 'override' });
    } finally {
      await context.modelRuntime.dispose();
    }
  });

  it('keeps handwritten provider commands in registration without running them at readiness', async () => {
    const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'handwritten-command-'));
    agentDirs.push(dir);
    const cwd = join(dir, 'project');
    const agentDir = join(dir, 'user');
    const projectDir = join(cwd, '.ensemble', 'pi');
    await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
    const marker = join(dir, 'events');
    const script = join(dir, 'command.cjs');
    await writeFile(script, `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'x');process.stdout.write('fixture-key')`);
    const apiKey = `!${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`;
    await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { handwritten: {
      api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey, models: [{ id: 'model' }],
    } } }));
    const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
    try {
      expect(context.modelRuntime.getRegisteredProviderConfig('handwritten')?.apiKey).toBe(apiKey);
      expect(context.modelRuntime.getProviderAuthStatus('handwritten')).toMatchObject({ configured: true, source: 'models_json_command' });
      expect(await context.modelRuntime.listCredentials()).toEqual([]);
      const resources = await loadPiResources({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
      const register = vi.spyOn(context.modelRuntime, 'registerProvider');
      await preparePiConductorCommandAuthForRequest({ modelRuntime: context.modelRuntime, resources, provider: 'handwritten', env: {} });
      expect(register).not.toHaveBeenCalled();
      register.mockRestore();
      await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await context.modelRuntime.getAuth('handwritten'))?.auth.apiKey).toBe('fixture-key');
      expect((await context.modelRuntime.getAuth('handwritten'))?.auth.apiKey).toBe('fixture-key');
      expect(await readFile(marker, 'utf8')).toBe('xx');
    } finally {
      await context.modelRuntime.dispose();
    }
  });

  it('rejects an invalid handwritten contextWindow before provider registration', async () => {
    const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'handwritten-invalid-'));
    agentDirs.push(dir);
    const cwd = join(dir, 'project');
    const agentDir = join(dir, 'user');
    const projectDir = join(cwd, '.ensemble', 'pi');
    await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
    await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { handwritten: {
      api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey: 'fixture-key',
      models: [{ id: 'model', contextWindow: -1 }],
    } } }));
    await expect(createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } })).rejects.toThrow('contextWindow');
  });

  it('uses the file store adapter for the conductor runtime', async () => {
    const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(join(root, 'conductor-adapter-'));
    agentDirs.push(dir);
    const cwd = join(dir, 'project');
    const agentDir = join(dir, 'user');
    await Promise.all([mkdir(cwd), mkdir(agentDir)]);
    const read = vi.spyOn(PiFileModelsStore.prototype, 'read');
    try {
      const context = await createPiConductorAuthContext({ cwd, env: {}, pi: { agentDir } });
      try {
        expect(read).toHaveBeenCalled();
      } finally {
        await context.modelRuntime.dispose();
      }
    } finally {
      read.mockRestore();
    }
  });

  it('enumerates builtin providers offline without credentials', async () => {
    const dir = await makeAgentDir({});
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getError()).toBeUndefined();
    expect(runtime.getProviders().map((p) => p.id)).toContain('openai');
    expect(runtime.getModels('openai').length).toBeGreaterThan(0);
  });

  it('resolves meta/muse-ember-1.1 from the builtin catalog without network or credentials', async () => {
    const dir = await makeAgentDir({});
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getError()).toBeUndefined();
    expect(runtime.getModel('openrouter', 'meta/muse-ember-1.1')).toBeDefined();
  });

  it('reads synthetic pre-1.11 personal files (auth.json, settings.json, models-store.json without source)', async () => {
    const dir = await makeAgentDir({
      'auth.json': { openai: { type: 'api_key', key: 'synthetic-key' } },
      'settings.json': { enableInstallTelemetry: true },
      'models-store.json': {
        openai: { models: [probeModel({ input: 7, output: 7, cacheRead: 7, cacheWrite: 7 })], lastModified: 9_999_999_999_999 },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getError()).toBeUndefined();
    expect(runtime.getModel('openai', 'probe-1')?.cost.input).toBe(7);
  });

  it('adopts a store overlay only when lastModified is newer than the builtin generation', async () => {
    const fresh = await makeAgentDir({
      'models-store.json': {
        openai: { models: [probeModel({ input: 9, output: 9, cacheRead: 9, cacheWrite: 9 })], lastModified: 9_999_999_999_999 },
      },
    });
    const freshRuntime = await createPiModelResolutionRuntime({ agentDir: fresh });
    expect(freshRuntime.getModel('openai', 'probe-1')?.cost.input).toBe(9);

    const stale = await makeAgentDir({
      'models-store.json': {
        openai: { models: [probeModel({ input: 9, output: 9, cacheRead: 9, cacheWrite: 9 })], lastModified: 0 },
      },
    });
    const staleRuntime = await createPiModelResolutionRuntime({ agentDir: stale });
    expect(staleRuntime.getModel('openai', 'probe-1')).toBeUndefined();
  });

  it('lets models.json define a custom provider and modelOverrides.cost win per bucket', async () => {
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [{ id: 'probe-1', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }],
            modelOverrides: { 'probe-1': { cost: { input: 10 } } },
          },
        },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getProviders().map((p) => p.id)).toContain('probe');
    expect(runtime.getModel('probe', 'probe-1')?.cost).toMatchObject({ input: 10, output: 2, cacheRead: 3, cacheWrite: 4 });
  });

  it('upserts same-id handwritten definitions whole: fields do not fall through from the builtin', async () => {
    const bare = await makeAgentDir({});
    const builtinId = (await createPiModelResolutionRuntime({ agentDir: bare })).getModels('openai')[0]!.id;
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          openai: {
            models: [{ id: builtinId, api: 'openai-responses', baseUrl: 'https://example.invalid/v1', cost: { input: 5, output: 5, cacheRead: 5, cacheWrite: 5 } }],
          },
        },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    const model = runtime.getModel('openai', builtinId);
    // Definition-unit replacement: name falls back to the id, not the builtin name.
    expect(model?.name).toBe(builtinId);
    expect(model?.cost.input).toBe(5);
  });

  it('project-layer registration replaces definitions whole (no field inheritance from the user layer)', async () => {
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [{ id: 'probe-1', name: 'User Probe', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }],
          },
        },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getModel('probe', 'probe-1')?.cost.input).toBe(1);
    runtime.registerProvider('probe', {
      baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
      models: [{
        type: 'chat' as const, id: 'probe-1', name: 'Project Probe', api: 'openai-completions',
        baseUrl: 'https://probe.invalid/v1', input: ['text'], reasoning: false,
        contextWindow: 128000, maxTokens: 16384,
      }],
    } as never);
    await runtime.refresh({ allowNetwork: false });
    const model = runtime.getModel('probe', 'probe-1');
    expect(model?.name).toBe('Project Probe');
    // No cost in the winning definition: the user-layer cost does not
    // fall through (Pi leaves cost unset on the registerProvider path;
    // the conductor's registration conversion zero-fills it there).
    expect(model?.cost).toBeUndefined();
    expect(extractPiModelCostRates(model ?? {})).toBeUndefined();
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])(
    'compares user-root model entrypoints with store=%s models.json=%s', async (hasStore, hasModels) => {
      // Same user agentDir and empty project for every entrypoint. Project-layer
      // behavior and setup candidate comparisons are follow-up #1397, not
      // claims of this user-root comparison.
      const root = await mkdtemp(join(tmpdir(), 'pi-model-resolution-entry-')); agentDirs.push(root);
      const dir = join(root, 'user'), projectDir = join(root, 'empty-project');
      await Promise.all([mkdir(dir), mkdir(projectDir)]);
      if (hasModels) await writeFile(join(dir, 'models.json'), JSON.stringify({ providers: {
        probe: { baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key', models: [{ id: 'probe-1', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }] },
      } }));
      if (hasStore) await writeFile(join(dir, 'models-store.json'), JSON.stringify({
        openai: { models: [probeModel({ input: 9, output: 9, cacheRead: 9, cacheWrite: 9 })], lastModified: 9_999_999_999_999 },
      }));
      const options = { cwd: root, home: root, env: {}, pi: { agentDir: dir, projectDir } };
      const resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
      const staticResources = await loadPiModelResources(options);
      const context = await createPiConductorAuthContext(options, resources);
      const standard = await ModelRuntime.create({ modelsPath: join(dir, 'models.json'), credentials: new InMemoryCredentialStore(), modelsStore: new PiFileModelsStore(join(dir, 'models-store.json')), allowModelNetwork: false });
      try {
        const definitions = (runtime: ModelRuntime) => [...runtime.getModels()].sort((a, b) => `${a.provider}/${a.id}`.localeCompare(`${b.provider}/${b.id}`));
        expect(definitions(context.modelRuntime)).toEqual(definitions(standard));
        for (const modelId of ['openai/gpt-4o', ...(hasModels ? ['probe/probe-1'] : []), ...(hasStore ? ['openai/probe-1'] : [])]) {
          const details = resolvePiModelDetailsFromResources({ modelId }, staticResources);
          const selected = await resolvePiModelConfigFromResources({ ...options, modelId, apiKey: 'fixture' }, resources, context);
          const expected = standard.getModel(selected.provider, selected.modelId)!;
          expect(selected.model).toEqual(expected);
          expect(details).toMatchObject({ provider: expected.provider, id: expected.id, contextWindow: expected.contextWindow, maxTokens: expected.maxTokens });
        }
        expect(await collectPiWorkerModelCostRates([dir])).toEqual(piModelCostRatesByModelId(standard));
      } finally { await Promise.all([context.modelRuntime.dispose(), standard.dispose()]); }
    },
  );

  it('collectPiWorkerModelCostRates falls back to builtin rates when no candidate has files', async () => {
    const empty = await makeAgentDir({});
    const rates = await collectPiWorkerModelCostRates([empty]);
    expect(rates.size).toBeGreaterThan(0);
    expect([...rates.keys()].some((id) => id.startsWith('openai/'))).toBe(true);
  });

  it('collectPiWorkerModelCostRates keeps file-bearing fallback priority over an empty primary', async () => {
    const primary = await makeAgentDir({});
    const fallback = await makeAgentDir({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [{ id: 'probe-1', cost: { input: 7, output: 8, cacheRead: 9, cacheWrite: 10 } }],
          },
        },
      },
    });
    const rates = await collectPiWorkerModelCostRates([primary, fallback]);
    expect(rates.get('probe/probe-1')).toEqual({ input: 7, output: 8, cacheRead: 9, cacheWrite: 10 });
  });

  it('collectPiWorkerModelCostRates lets the primary win over the fallback for the same model', async () => {
    const custom = (input: number) => ({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [{ id: 'probe-1', cost: { input, output: 2, cacheRead: 3, cacheWrite: 4 } }],
          },
        },
      },
    });
    const primary = await makeAgentDir(custom(1));
    const fallback = await makeAgentDir(custom(99));
    const rates = await collectPiWorkerModelCostRates([primary, fallback]);
    expect(rates.get('probe/probe-1')?.input).toBe(1);
  });
});

describe('extractPiModelCostRates / piModelCostRatesByModelId', () => {
  it('returns undefined unless all four buckets are finite and non-negative', () => {
    expect(extractPiModelCostRates({ cost: { input: 1, output: 2, cacheRead: 3 } })).toBeUndefined();
    expect(extractPiModelCostRates({ cost: { input: -1, output: 2, cacheRead: 3, cacheWrite: 4 } })).toBeUndefined();
    expect(extractPiModelCostRates({})).toBeUndefined();
  });

  it('preserves tiers so base-rate estimation can disclose them', () => {
    const rates = extractPiModelCostRates({
      cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, tiers: [{ inputTokensAbove: 200_000 }] },
    });
    expect(rates?.tiers).toHaveLength(1);
  });

  it('distinguishes missing cost from priced models in the runtime snapshot', async () => {
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [
              { id: 'priced', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } },
              { id: 'unpriced' },
              { id: 'free', cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
              { id: 'tiered', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, tiers: [{ inputTokensAbove: 1000, input: 5, output: 6, cacheRead: 7, cacheWrite: 8 }] } },
            ],
          },
        },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    const rates = piModelCostRatesByModelId(runtime);
    expect(rates.get('probe/priced')).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });
    expect(rates.has('probe/unpriced')).toBe(false);
    // Pi produces the same zero cost for missing and explicitly free definitions.
    expect(runtime.getModel('probe', 'unpriced')?.cost).toEqual(runtime.getModel('probe', 'free')?.cost);
    expect(rates.has('probe/free')).toBe(false);
    expect(rates.get('probe/tiered')?.tiers).toEqual([{ inputTokensAbove: 1000, input: 5, output: 6, cacheRead: 7, cacheWrite: 8 }]);
  });
});
