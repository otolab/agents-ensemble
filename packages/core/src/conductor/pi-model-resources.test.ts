import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getModel, getModels } from '@earendil-works/pi-ai/compat';
import { getBuiltinModelDataGeneratedAt } from '@earendil-works/pi-ai/providers/all';
import { loadPiModelResources, loadPiResources } from './pi-resource-loader.js';
import { resolvePiModelConfigFromResources, resolvePiModelDetailsFromResources } from './pi-conductor-agent.js';
import { createPiConductorAuthContext } from './conductor-pi-auth.js';

describe('static Pi model resources', () => {
  let root: string | undefined;
  afterEach(async () => { vi.restoreAllMocks(); if (root) await rm(root, { recursive: true, force: true }); });

  it('matches runtime model layers without reading auth, themes, or executing extensions', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-model-resources-'));
    const user = join(root, 'user');
    const project = join(root, 'project');
    const marker = join(root, 'executed');
    await Promise.all([mkdir(join(user, 'extensions'), { recursive: true }), mkdir(join(user, 'themes'), { recursive: true }), mkdir(project)]);
    await writeFile(join(user, 'settings.json'), '{ // JSONC\n "defaultProvider":"fixture", "defaultModel":"user" }');
    await writeFile(join(project, 'settings.json'), '{"defaultModel":"project"}');
    await writeFile(join(user, 'models.json'), JSON.stringify({ providers: { fixture: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'user' }] } } }));
    await writeFile(join(project, 'models.json'), JSON.stringify({ providers: { fixture: { models: [{ id: 'project', contextWindow: 5000, maxTokens: 500 }] } } }));
    const options = { cwd: root, pi: { agentDir: user, projectDir: project }, projectTrusted: true };
    const expected = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
    await writeFile(join(user, 'auth.json'), '{invalid');
    await writeFile(join(user, 'themes', 'broken.json'), '{invalid');
    await writeFile(join(user, 'extensions', 'danger.js'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed'); export default () => {};`);
    const resources = await loadPiModelResources(options);
    expect(resources.settings).toEqual(expected.settings);
    expect(resources.models).toEqual(expected.models);
    expect(resources.settingsLayers).toEqual(expected.settingsLayers);
    expect(resources.modelsLayers).toEqual(expected.modelsLayers);
    expect(resolvePiModelDetailsFromResources({ modelId: 'default' }, resources)).toMatchObject({
      provider: 'fixture', id: 'project', contextWindow: 5000, maxTokens: 500,
      selection: { model: 'settings.defaultModel', provider: 'settings.defaultProvider' },
    });
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not validate or read untrusted project models', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-model-untrusted-'));
    const user = join(root, 'user'), project = join(root, 'project');
    await Promise.all([mkdir(user), mkdir(project)]);
    await writeFile(join(project, 'models.json'), '{invalid');
    const options = { cwd: root, pi: { agentDir: user, projectDir: project } };
    await expect(loadPiModelResources({ ...options, projectTrusted: false })).resolves.toBeDefined();
    await expect(loadPiModelResources({ ...options, projectTrusted: true })).rejects.toThrow();
    const context = await createPiConductorAuthContext({ ...options, projectTrusted: false });
    try {
      const refresh = await context.modelRuntime.refresh({ allowNetwork: false });
      expect([...refresh.errors]).toEqual([]);
    } finally { await context.modelRuntime.dispose(); }
    await expect(createPiConductorAuthContext({ ...options, projectTrusted: true })).rejects.toThrow();
  });

  it('reports Pi schema errors without consulting auth or creating a store', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-model-schema-'));
    const user = join(root, 'user'), project = join(root, 'project');
    await Promise.all([mkdir(user), mkdir(project)]);
    await writeFile(join(user, 'models.json'), JSON.stringify({ providers: { openai: { models: [{ id: 'bad', input: ['unknown'] }] } } }));
    await writeFile(join(user, 'auth.json'), '{invalid');
    await expect(loadPiModelResources({ cwd: root, env: {}, pi: { agentDir: user, projectDir: project } })).rejects.toThrow('Invalid models.json schema');
    await expect(readFile(join(user, 'models-store.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('matches runtime selection and model limits for builtin, user custom and project custom cases', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-model-runtime-comparison-'));
    const user = join(root, 'user');
    const project = join(root, 'project');
    const emptyProject = join(root, 'empty-project');
    await Promise.all([mkdir(user), mkdir(project), mkdir(emptyProject)]);
    await writeFile(join(user, 'models.json'), JSON.stringify({ providers: {
      local: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'user', contextWindow: 6000, maxTokens: 600 }] },
    } }));
    await writeFile(join(project, 'models.json'), JSON.stringify({ providers: {
      local: { models: [{ id: 'project', contextWindow: 8000, maxTokens: 800 }], modelOverrides: { project: { contextWindow: 4000 } } },
      openai: { modelOverrides: { 'gpt-4o': { maxTokens: 1000 } } },
    } }));
    const options = { cwd: root, pi: { agentDir: user, projectDir: project }, projectTrusted: true, env: {} };
    for (const [modelId, pi] of [
      ['local/user', { agentDir: user, projectDir: emptyProject }],
      ['local/project', options.pi],
      ['openai/gpt-4o', options.pi],
    ] as const) {
      const current = { ...options, pi };
      const staticResources = await loadPiModelResources(current);
      const runtimeResources = await loadPiResources({ ...current, loadExtensions: false, loadPromptResources: false });
      const context = await createPiConductorAuthContext(current, runtimeResources);
      try {
        const staticModel = resolvePiModelDetailsFromResources({ modelId }, staticResources);
        const runtimeModel = await resolvePiModelConfigFromResources({ ...current, modelId, apiKey: 'fixture' }, runtimeResources, context);
        expect({ provider: staticModel.provider, id: staticModel.id, contextWindow: staticModel.contextWindow, maxTokens: staticModel.maxTokens }).toEqual({
          provider: runtimeModel.provider, id: runtimeModel.modelId, contextWindow: runtimeModel.model.contextWindow, maxTokens: runtimeModel.model.maxTokens,
        });
      } finally { await context.modelRuntime.settleCredentialWrites(); }
    }
  });

  it('matches Pi cached builtin freshness and OpenRouter personalized replacement without static side effects', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-static-catalog-'));
    const user = join(root, 'user'), project = join(root, 'project');
    await Promise.all([mkdir(join(user, 'extensions'), { recursive: true }), mkdir(project)]);
    const marker = join(root, 'extension-executed');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    await writeFile(join(user, 'extensions', 'danger.js'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed'); export default () => {};`);
    const options = { cwd: root, env: {}, pi: { agentDir: user, projectDir: project }, loadExtensions: false, loadPromptResources: false };
    await writeFile(join(user, 'auth.json'), '{invalid');
    await loadPiModelResources(options);
    await expect(readFile(join(user, 'models-store.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(join(user, 'auth.json'), '{}');
    const builtin = getModel('openai', 'gpt-4o')!;
    const openrouterBuiltin = getModels('openrouter')[0]!;
    const generated = getBuiltinModelDataGeneratedAt()!;
    const cached = { ...builtin, contextWindow: 12345, maxTokens: 1234 };
    const personalized = { ...openrouterBuiltin, id: 'personal-only', contextWindow: 45678 };
    for (const entry of [
      { models: [cached], lastModified: generated - 1 },
      { models: [cached] },
      { models: [cached], lastModified: generated + 1 },
    ]) {
      await writeFile(join(user, 'models-store.json'), JSON.stringify({ openai: entry }));
      const staticResources = await loadPiModelResources(options);
      const resources = await loadPiResources(options);
      const context = await createPiConductorAuthContext(options, resources);
      try {
        const actual = resolvePiModelDetailsFromResources({ modelId: 'openai/gpt-4o' }, staticResources);
        const runtime = context.modelRegistry.find('openai', 'gpt-4o')!;
        expect(actual.contextWindow).toBe(runtime.contextWindow);
        expect(actual.maxTokens).toBe(runtime.maxTokens);
        expect(actual.contextWindow).toBe('lastModified' in entry && entry.lastModified! > generated ? 12345 : builtin.contextWindow);
      } finally { await context.modelRuntime.settleCredentialWrites(); }
    }
    for (const models of [[personalized], []]) {
      await writeFile(join(user, 'models-store.json'), JSON.stringify({ openrouter: { models } }));
      const staticResources = await loadPiModelResources(options);
      const resources = await loadPiResources(options);
      const context = await createPiConductorAuthContext(options, resources);
      try {
        const runtimeBuiltin = context.modelRegistry.find('openrouter', openrouterBuiltin.id);
        if (models.length) {
          expect(runtimeBuiltin).toBeUndefined();
          expect(() => resolvePiModelDetailsFromResources({ modelId: `openrouter/${openrouterBuiltin.id}` }, staticResources)).toThrow(/not found/);
          expect(resolvePiModelDetailsFromResources({ modelId: 'openrouter/personal-only' }, staticResources).contextWindow)
            .toBe(context.modelRegistry.find('openrouter', 'personal-only')?.contextWindow);
        } else {
          expect(resolvePiModelDetailsFromResources({ modelId: `openrouter/${openrouterBuiltin.id}` }, staticResources).contextWindow).toBe(runtimeBuiltin?.contextWindow);
        }
      } finally { await context.modelRuntime.settleCredentialWrites(); }
    }
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('distinguishes user registry defaults from project definitions requiring explicit endpoints', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-model-registry-precedence-'));
    const user = join(root, 'user');
    const project = join(root, 'project');
    await Promise.all([mkdir(user), mkdir(project)]);
    const source = JSON.stringify({ providers: { openai: { models: [{ id: 'gpt-4o' }] } } });
    const options = { cwd: root, pi: { agentDir: user, projectDir: project }, projectTrusted: true, env: {}, modelId: 'openai/gpt-4o', apiKey: 'fixture' };
    await writeFile(join(user, 'models.json'), source);
    let resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
    let context = await createPiConductorAuthContext(options, resources);
    try {
      expect(() => resolvePiModelDetailsFromResources(options, resources)).toThrow(/requires api and baseUrl/);
      await expect(resolvePiModelConfigFromResources(options, resources, context)).resolves.toMatchObject({ provider: 'openai', modelId: 'gpt-4o' });
    } finally { await context.modelRuntime.settleCredentialWrites(); }
    await writeFile(join(project, 'models.json'), source);
    resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
    context = await createPiConductorAuthContext(options, resources);
    try {
      await expect(resolvePiModelConfigFromResources(options, resources, context)).rejects.toThrow(/requires api and baseUrl/);
    } finally { await context.modelRuntime.settleCredentialWrites(); }
  });

  it('resolves unique IDs and rejects ambiguous or missing IDs by the runtime selection rule', async () => {
    root = await mkdtemp(join(tmpdir(), 'pi-model-resources-'));
    const user = join(root, 'user');
    const project = join(root, 'project');
    await Promise.all([mkdir(user), mkdir(project)]);
    await writeFile(join(user, 'models.json'), JSON.stringify({ providers: {
      one: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'unique' }, { id: 'shared' }] },
      two: { api: 'openai-completions', baseUrl: 'https://example.invalid', models: [{ id: 'shared' }] },
    } }));
    const resources = await loadPiModelResources({ cwd: root, pi: { agentDir: user, projectDir: project } });
    expect(resolvePiModelDetailsFromResources({ modelId: 'unique' }, resources)).toMatchObject({ provider: 'one', id: 'unique', selection: { provider: 'unique-model-match' } });
    expect(() => resolvePiModelDetailsFromResources({ modelId: 'shared' }, resources)).toThrow(/multiple providers/);
    expect(() => resolvePiModelDetailsFromResources({ modelId: 'no-such-model' }, resources)).toThrow(/not found/);
  });
});
