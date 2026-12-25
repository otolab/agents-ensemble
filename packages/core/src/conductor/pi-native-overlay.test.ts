import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Model } from '@earendil-works/pi-ai';
import { afterEach, expect, it, vi } from 'vitest';
import { createPiConductorAuthContext, preparePiConductorCommandAuthForRequest } from './conductor-pi-auth.js';
import { loadPiResources } from './pi-resource-loader.js';
import { PiFileModelsStore } from './pi-models-store.js';

const dirs: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

it.each(['openai', 'radius-fixture'])('matches unauthenticated Pi compatibility headers for %s', async (id) => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'compat-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('COMPAT_FIXTURE', 'fixture-env');
  const marker = join(dir, 'commands');
  const command = `!node -e 'require("fs").appendFileSync(${JSON.stringify(marker)}, "x"); process.stdout.write("command-value")'`;
  const path = join(projectDir, 'models.json');
  for (const scenario of ['normal', 'authHeader', 'failure'] as const) {
    const provider = { ...(id === 'radius-fixture' ? { oauth: 'radius' } : {}), api: 'openai-completions', baseUrl: 'https://fixture.invalid',
      headers: { 'X-Provider': '$COMPAT_FIXTURE' }, authHeader: scenario === 'authHeader',
      models: [{ id: 'compat-model', headers: { 'X-Model': scenario === 'failure' ? "!node -e 'process.exit(1)'" : command } }],
      modelOverrides: { 'compat-model': { headers: { 'X-Override': 'override' } } } };
    await writeFile(path, JSON.stringify({ providers: { [id]: provider } }));
    const standard = await ModelRuntime.create({ modelsPath: path, authPath: join(dir, 'empty-auth'), allowModelNetwork: false, refreshOnCreate: false });
    const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
    try {
      const expected = await new ModelRegistry(standard).getApiKeyAndHeaders(standard.getModel(id, 'compat-model')!);
      const actual = await context.modelRegistry.getApiKeyAndHeaders(context.modelRuntime.getModel(id, 'compat-model')!);
      expect(actual).toEqual(expected);
      if (scenario === 'normal') {
        expect(actual).toMatchObject({ ok: true, headers: { 'X-Provider': 'fixture-env', 'X-Model': 'command-value', 'X-Override': 'override' } });
        expect(await readFile(marker, 'utf8')).toBe('xx');
      }
      if (scenario === 'authHeader') expect(actual).toMatchObject({ ok: false, error: `No API key found for "${id}"` });
      if (scenario === 'failure') expect(actual.ok).toBe(false);
    } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
    await rm(marker, { force: true });
  }
});

it.each(['openai', 'radius-fixture'])('resolves only winning raw compatibility headers for %s', async (id) => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'compat-collision-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ISSUE_1388_MISSING_HEADER', '');
  const marker = join(dir, 'commands');
  const command = (tag: string) => `!node -e 'require("fs").appendFileSync(${JSON.stringify(marker)}, "${tag}"); process.stdout.write("${tag}")'`;
  const cases = [
    { provider: command('p'), model: 'literal', expected: '' },
    { provider: "!node -e 'process.exit(1)'", model: 'literal', expected: '' },
    { provider: '$ISSUE_1388_MISSING_HEADER', model: 'literal', expected: '' },
    { provider: command('p'), model: command('m'), expected: 'm' },
    { provider: command('p'), model: command('m'), override: command('o'), expected: 'o' },
    // Pi's compatibility object spread is case-sensitive: differently cased
    // names coexist and both winning values must be resolved.
    { provider: command('p'), model: command('m'), modelName: 'x-token', expected: 'pm' },
  ];
  const path = join(projectDir, 'models.json');
  for (const item of cases) {
    const config = { ...(id === 'radius-fixture' ? { oauth: 'radius' } : {}), api: 'openai-completions', baseUrl: 'https://fixture.invalid',
      headers: { 'X-Token': item.provider }, models: [{ id: 'model', headers: { [item.modelName ?? 'X-Token']: item.model } }],
      ...(item.override ? { modelOverrides: { model: { headers: { 'X-Token': item.override } } } } : {}) };
    await writeFile(path, JSON.stringify({ providers: { [id]: config } }));
    const standard = await ModelRuntime.create({ modelsPath: path, authPath: join(dir, 'empty-auth'), allowModelNetwork: false, refreshOnCreate: false });
    const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
    try {
      const expected = await new ModelRegistry(standard).getApiKeyAndHeaders(standard.getModel(id, 'model')!);
      const expectedRuns = await readFile(marker, 'utf8').catch(() => '');
      await rm(marker, { force: true });
      const actual = await context.modelRegistry.getApiKeyAndHeaders(context.modelRuntime.getModel(id, 'model')!);
      const actualRuns = await readFile(marker, 'utf8').catch(() => '');
      expect(expected).toMatchObject({ ok: true });
      expect(expectedRuns).toBe(item.expected);
      expect(actual).toEqual(expected);
      expect(actualRuns).toBe(expectedRuns);
    } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
    await rm(marker, { force: true });
  }
});

it('matches standard Pi for builtin, store and project handwritten models after refresh', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-overlay-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const provider = 'openai';
  const old: Model<'openai-completions'> = { id: 'stored-model', name: 'stored-model', provider, api: 'openai-completions', baseUrl: 'https://fixture.invalid', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1024, maxTokens: 200, headers: { 'X-Store': '!literal-store-header' } };
  const store = new PiFileModelsStore(join(agentDir, 'models-store.json'));
  await store.write(provider, { models: [old], lastModified: 9_999_999_999_999 });
  const authPath = join(agentDir, 'auth.json');
  await writeFile(authPath, JSON.stringify({ [provider]: { type: 'api_key', key: 'fixture-key' } }));
  const modelsPath = join(projectDir, 'models.json');
  const user = { api: 'openai-completions', baseUrl: 'https://user.invalid', headers: { 'X-User': 'user' }, models: [{ id: 'user-model' }, { id: 'custom-model', contextWindow: 4096 }] };
  const project = { api: 'openai-completions', baseUrl: 'https://configured.invalid', headers: { 'X-Provider': '$FIXTURE_HEADER' }, models: [{ id: 'custom-model', headers: { 'X-Model': '$FIXTURE_HEADER' } }], modelOverrides: { 'stored-model': { contextWindow: 2048, headers: { 'X-Override': '$FIXTURE_HEADER' } } } };
  const baselinePath = join(dir, 'baseline-models.json');
  await Promise.all([
    writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: user } })),
    writeFile(modelsPath, JSON.stringify({ providers: { [provider]: project } })),
    writeFile(baselinePath, JSON.stringify({ providers: { [provider]: { ...user, ...project, headers: { ...user.headers, ...project.headers }, models: [user.models[0], ...project.models] } } })),
  ]);
  const standard = await ModelRuntime.create({ authPath, modelsPath: baselinePath, modelsStore: store, allowModelNetwork: false, refreshOnCreate: false });
  const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
  try {
    await standard.refresh({ allowNetwork: false });
    await context.modelRuntime.refresh({ allowNetwork: false });
    const observe = async (runtime: ModelRuntime, id: string) => {
      const model = runtime.getModel(provider, id);
      if (!model) return null;
      const auth = await runtime.getAuth(model, { env: { FIXTURE_HEADER: 'header-value' } });
      let seen: unknown;
      const mock = vi.spyOn(runtime.getProvider(provider)!, 'streamSimple').mockImplementation((_model, _context, options) => { seen = options?.headers; throw new Error('mock stop'); });
      await runtime.streamSimple(model, { messages: [] }, { env: { FIXTURE_HEADER: 'header-value' } }).result();
      mock.mockRestore();
      return { definition: model, source: auth?.source, headers: auth?.auth.headers, stream: seen };
    };
    for (const id of ['stored-model', 'user-model', 'custom-model', 'gpt-4o']) {
      const expected = await observe(standard, id);
      expect(expected).not.toBeNull();
      expect(await observe(context.modelRuntime, id), id).toEqual(expected);
    }
    await store.write(provider, { models: [{ ...old, id: 'updated-store', name: 'updated-store' }], lastModified: 9_999_999_999_999 });
    await Promise.all([standard.refresh({ allowNetwork: false, providers: [provider] }), context.modelRuntime.refresh({ allowNetwork: false, providers: [provider] })]);
    for (const id of ['updated-store', 'user-model', 'custom-model', 'gpt-4o']) {
      expect(await observe(context.modelRuntime, id), id).toEqual(await observe(standard, id));
    }
    expect(context.modelRuntime.getModel(provider, 'stored-model')).toBeUndefined();
  } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
});

it('matches Pi Radius OAuth provider and model headers without login or network', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-radius-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const id = 'radius-fixture', authPath = join(agentDir, 'auth.json'), modelsPath = join(projectDir, 'models.json');
  await writeFile(authPath, JSON.stringify({ [id]: { type: 'oauth', access: 'fixture-token', refresh: 'fixture-refresh', expires: Date.now() + 3_600_000, gateway: 'https://radius.invalid', env: { FIXTURE_HEADER: 'credential-value' } } }));
  await writeFile(modelsPath, JSON.stringify({ providers: { [id]: { oauth: 'radius', api: 'openai-completions', baseUrl: 'https://radius.invalid/v1', headers: { 'X-Provider': '$FIXTURE_HEADER' }, models: [{ id: 'custom', headers: { 'X-Model': '$FIXTURE_HEADER' } }] } } }));
  const standard = await ModelRuntime.create({ authPath, modelsPath, allowModelNetwork: false, refreshOnCreate: false });
  const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
  try {
    await standard.refresh({ allowNetwork: false });
    const expectedModel = standard.getModel(id, 'custom')!, actualModel = context.modelRuntime.getModel(id, 'custom')!;
    expect(actualModel).toEqual(expectedModel);
    const options = { env: { FIXTURE_HEADER: 'request-value' } };
    const expected = await standard.getAuth(expectedModel, options);
    const actual = await context.modelRuntime.getAuth(actualModel, options);
    expect(actual).toEqual(expected);
    expect(actual?.source).toBe('OAuth');
    expect(actual?.auth.headers).toMatchObject({ 'X-Provider': 'credential-value', 'X-Model': 'request-value' });
    expect(context.modelRuntime.getProvider(id)?.auth.oauth?.login).toBeTypeOf('function');
    const seen: unknown[] = [];
    const mocks = [standard, context.modelRuntime].map(runtime => vi.spyOn(runtime.getProvider(id)!, 'streamSimple').mockImplementation((_model, _context, request) => { seen.push(request?.headers); throw new Error('mock stop'); }));
    await standard.streamSimple(expectedModel, { messages: [] }, options).result();
    await context.modelRuntime.streamSimple(actualModel, { messages: [] }, options).result();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(seen[0]);
    mocks.forEach(mock => mock.mockRestore());
  } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
});

it('resolves image and classifier headers separately from chat models with the same ID', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-types-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const authPath = join(agentDir, 'auth.json'), modelsPath = join(projectDir, 'models.json');
  await writeFile(authPath, JSON.stringify({ openai: { type: 'api_key', key: 'fixture-key' } }));
  await writeFile(modelsPath, JSON.stringify({ providers: { openai: {
    api: 'openai-completions', baseUrl: 'https://fixture.invalid',
    models: [
      { id: 'shared', headers: { 'X-Type': 'chat' } },
      { id: 'shared', type: 'image', api: 'pi-image', headers: { 'X-Type': 'image' } },
      { id: 'shared', type: 'classifier', api: 'pi-decision', contextWindow: 300, headers: { 'X-Type': 'classifier' } },
    ],
    imageModelOverrides: { shared: { headers: { 'X-Override': 'image' } } },
    classifierModelOverrides: { shared: { headers: { 'X-Override': 'classifier' } } },
  } } }));
  const standard = await ModelRuntime.create({ authPath, modelsPath, allowModelNetwork: false, refreshOnCreate: false });
  const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
  try {
    await standard.refresh({ allowNetwork: false });
    for (const type of ['chat', 'image', 'classifier'] as const) {
      const expectedModel = standard.getModelOfType(type, 'openai', 'shared')!;
      const actualModel = context.modelRuntime.getModelOfType(type, 'openai', 'shared')!;
      expect(actualModel, type).toEqual(expectedModel);
      expect(await context.modelRuntime.getAuth(actualModel), type).toEqual(await standard.getAuth(expectedModel));
    }
  } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
});

it('matches Pi header casing and authHeader precedence', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-header-case-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const authPath = join(agentDir, 'auth.json'), modelsPath = join(projectDir, 'models.json');
  await writeFile(authPath, JSON.stringify({ openai: { type: 'api_key', key: 'fixture-key' } }));
  await writeFile(modelsPath, JSON.stringify({ providers: { openai: {
    api: 'openai-completions', baseUrl: 'https://fixture.invalid', authHeader: true,
    headers: { authorization: 'provider' }, models: [{ id: 'custom', headers: { AUTHORIZATION: 'model' } }],
    modelOverrides: { custom: { headers: { Authorization: 'override' } } },
  } } }));
  const standard = await ModelRuntime.create({ authPath, modelsPath, allowModelNetwork: false, refreshOnCreate: false });
  const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
  try {
    await standard.refresh({ allowNetwork: false });
    const expected = await standard.getAuth(standard.getModel('openai', 'custom')!);
    const actual = await context.modelRuntime.getAuth(context.modelRuntime.getModel('openai', 'custom')!);
    expect(actual).toEqual(expected);
  } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
});

it('recomposes only scoped providers after refresh and removes deleted definitions', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-refresh-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const path = join(projectDir, 'models.json');
  const config = (suffix: string) => ({ providers: {
    openai: { api: 'openai-completions', baseUrl: 'https://fixture.invalid', headers: { 'X-Version': suffix }, models: [{ id: `openai-${suffix}`, headers: { 'X-Model': suffix } }] },
    anthropic: { api: 'anthropic-messages', baseUrl: 'https://fixture.invalid', models: [{ id: `anthropic-${suffix}` }] },
  } });
  await writeFile(path, JSON.stringify(config('old')));
  await writeFile(join(agentDir, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'fixture' }, anthropic: { type: 'api_key', key: 'fixture' } }));
  const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
  try {
    const runtime = context.modelRuntime;
    await writeFile(path, JSON.stringify(config('new')));
    const canceled = new AbortController(); canceled.abort();
    expect((await runtime.refresh({ allowNetwork: false, providers: ['openai'], signal: canceled.signal })).aborted).toBe(true);
    expect(runtime.getModel('openai', 'openai-old')).toBeDefined();
    const result = await runtime.refresh({ allowNetwork: false, providers: ['openai'] });
    expect([...result.errors]).toEqual([]);
    expect(runtime.getModel('openai', 'openai-old')).toBeUndefined();
    const model = runtime.getModel('openai', 'openai-new')!;
    expect(model).toBeDefined();
    expect((await runtime.getAuth(model))?.auth.headers).toMatchObject({ 'X-Version': 'new', 'X-Model': 'new' });
    expect(runtime.getModel('anthropic', 'anthropic-old')).toBeDefined();
    expect(runtime.getModel('anthropic', 'anthropic-new')).toBeUndefined();
    const concurrent = await Promise.all([1, 2, 3].map(() => runtime.refresh({ allowNetwork: false })));
    expect(concurrent.every(item => !item.aborted && item.errors.size === 0)).toBe(true);
    expect(runtime.getModel('anthropic', 'anthropic-old')).toBeUndefined();
    expect(runtime.getModel('anthropic', 'anthropic-new')).toBeDefined();
    await writeFile(path, JSON.stringify({ providers: { openai: { models: [{ id: 'invalid', input: ['bad-modality'] }] } } }));
    const invalid = await runtime.refresh({ allowNetwork: false, providers: ['openai'] });
    expect(invalid.errors.get('models.json')?.message).toContain('Invalid models.json schema');
    expect(runtime.getError()).toContain('Invalid models.json schema');
    expect(runtime.getModel('openai', 'openai-new')).toBeDefined();
    await writeFile(path, JSON.stringify({ providers: {} }));
    await runtime.refresh({ allowNetwork: false, providers: ['openai'] });
    expect(runtime.getError()).toBeUndefined();
    expect(runtime.getModel('openai', 'openai-new')).toBeUndefined();
    expect(runtime.getModel('openai', 'gpt-4o')).toBeDefined();
    expect(runtime.getModel('anthropic', 'anthropic-new')).toBeDefined();
  } finally { await context.modelRuntime.dispose(); }
});

it('returns promptly when an in-flight scoped refresh is canceled', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-cancel-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const path = join(projectDir, 'models.json');
  const write = (id: string) => writeFile(path, JSON.stringify({ providers: { openai: { api: 'openai-completions', baseUrl: 'https://fixture.invalid', models: [{ id }] } } }));
  await write('old');
  const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
  try {
    const runtime = context.modelRuntime;
    const native = runtime.getRegisteredNativeProvider('openai')!;
    const original = native.refreshModels!;
    let start!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const spy = vi.spyOn(native, 'refreshModels').mockImplementation(async input => { start(); await waiting; await original(input); });
    await write('new');
    const controller = new AbortController();
    const pending = runtime.refresh({ allowNetwork: false, providers: ['openai'], signal: controller.signal });
    await started;
    controller.abort();
    expect((await pending).aborted).toBe(true);
    release(); spy.mockRestore();
    const next = await runtime.refresh({ allowNetwork: false, providers: ['openai'] });
    expect(next.aborted).toBe(false);
    expect([...next.errors]).toEqual([]);
    expect(runtime.getModel('openai', 'old')).toBeUndefined();
    expect(runtime.getModel('openai', 'new')).toBeDefined();
  } finally { await context.modelRuntime.dispose(); }
});

it('propagates a Pi models.json schema error rather than registering a fallback', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-invalid-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { openai: { models: [{ id: 'custom', input: ['not-a-modality'] }] } } }));
  await expect(createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } })).rejects.toThrow('Invalid models.json schema');
});

it('uses the caller env for a project provider key without modifying process.env', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-env-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { openai: {
    api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey: '$ISOLATED_FIXTURE_KEY', models: [{ id: 'custom', headers: { 'X-Model': '$ISOLATED_FIXTURE_KEY' } }],
  } } }));
  const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: { ISOLATED_FIXTURE_KEY: 'fixture-key' }, pi: { agentDir, projectDir } });
  try {
    expect(context.modelRuntime.getAvailableSnapshot().some(model => model.provider === 'openai' && model.id === 'custom')).toBe(true);
    expect((await context.modelRuntime.getAuth('openai'))?.auth.apiKey).toBe('fixture-key');
    expect((await context.modelRuntime.getAuth(context.modelRuntime.getModel('openai', 'custom')!))?.auth.headers).toMatchObject({ 'X-Model': 'fixture-key' });
  } finally { await context.modelRuntime.dispose(); }
});

it('prepares a settings command without replacing the native provider', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-settings-command-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const marker = join(dir, 'events'), script = join(dir, 'command.cjs');
  await writeFile(script, "require('node:fs').appendFileSync(process.argv[2],'x');process.stdout.write('fixture-key')");
  const command = `!${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(marker)}`;
  await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ apiKeys: { openai: command } }));
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { openai: { api: 'openai-completions', baseUrl: 'https://fixture.invalid', models: [{ id: 'custom' }] } } }));
  const options = { cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir }, loadExtensions: false, loadPromptResources: false };
  const resources = await loadPiResources(options);
  const context = await createPiConductorAuthContext(options, resources);
  try {
    await preparePiConductorCommandAuthForRequest({ modelRuntime: context.modelRuntime, resources, provider: 'openai', env: {} });
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(context.modelRuntime.getRegisteredNativeProvider('openai')).toBeDefined();
    expect(context.modelRuntime.getRegisteredProviderConfig('openai')).toBeUndefined();
    const model = context.modelRuntime.getModel('openai', 'custom')!;
    expect((await context.modelRuntime.getAuth(model))?.auth.apiKey).toBe('fixture-key');
    expect(await readFile(marker, 'utf8')).toBe('x');
  } finally { await context.modelRuntime.dispose(); }
});

it('does not run a project provider command during readiness and matches Pi request-time source', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-command-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  const script = join(dir, 'command.cjs');
  await writeFile(script, "require('node:fs').appendFileSync(process.argv[2],'x');process.stdout.write('fixture-key')");
  const makeCommand = (marker: string) => `!${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(marker)}`;
  const projectMarker = join(dir, 'project-events'), baselineMarker = join(dir, 'baseline-events');
  const config = (marker: string) => ({ providers: { openai: { api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey: makeCommand(marker), models: [{ id: 'custom' }] } } });
  const modelsPath = join(projectDir, 'models.json'), baselinePath = join(dir, 'baseline.json');
  await Promise.all([writeFile(modelsPath, JSON.stringify(config(projectMarker))), writeFile(baselinePath, JSON.stringify(config(baselineMarker)))]);
  const standard = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: baselinePath, allowModelNetwork: false, refreshOnCreate: false });
  const context = await createPiConductorAuthContext({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir } });
  try {
    await standard.refresh({ allowNetwork: false });
    await expect(readFile(projectMarker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(baselineMarker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    const resources = await loadPiResources({ cwd, projectTrusted: true, env: {}, pi: { agentDir, projectDir }, loadExtensions: false, loadPromptResources: false });
    await preparePiConductorCommandAuthForRequest({ modelRuntime: context.modelRuntime, resources, provider: 'openai', env: {} });
    expect(context.modelRuntime.getRegisteredNativeProvider('openai')).toBeDefined();
    expect(context.modelRuntime.getRegisteredProviderConfig('openai')).toBeUndefined();
    await expect(readFile(projectMarker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    for (let n = 0; n < 2; n++) {
      const expected = await standard.getAuth(standard.getModel('openai', 'custom')!);
      const actual = await context.modelRuntime.getAuth(context.modelRuntime.getModel('openai', 'custom')!);
      expect(actual).toMatchObject({ source: expected?.source, auth: { apiKey: 'fixture-key' } });
    }
    expect(await readFile(projectMarker, 'utf8')).toBe('xx');
    expect(await readFile(baselineMarker, 'utf8')).toBe('xx');
  } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
});
