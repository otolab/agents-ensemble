import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Model } from '@earendil-works/pi-ai';
import { afterEach, expect, it, vi } from 'vitest';
import { createPiConductorAuthContext } from './conductor-pi-auth.js';
import { PiFileModelsStore } from './pi-models-store.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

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
  const context = await createPiConductorAuthContext({ cwd, env: {}, pi: { agentDir, projectDir } });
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
  const context = await createPiConductorAuthContext({ cwd, env: {}, pi: { agentDir, projectDir } });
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
  const context = await createPiConductorAuthContext({ cwd, env: {}, pi: { agentDir, projectDir } });
  try {
    await standard.refresh({ allowNetwork: false });
    const expected = await standard.getAuth(standard.getModel('openai', 'custom')!);
    const actual = await context.modelRuntime.getAuth(context.modelRuntime.getModel('openai', 'custom')!);
    expect(actual).toEqual(expected);
  } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
});

it('propagates a Pi models.json schema error rather than registering a fallback', async () => {
  const root = fileURLToPath(new URL('../../../../.tmp/issue-1388/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'native-invalid-')); dirs.push(dir);
  const cwd = join(dir, 'project'), agentDir = join(dir, 'user'), projectDir = join(cwd, '.ensemble', 'pi');
  await Promise.all([mkdir(agentDir), mkdir(projectDir, { recursive: true })]);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { openai: { models: [{ id: 'custom', input: ['not-a-modality'] }] } } }));
  await expect(createPiConductorAuthContext({ cwd, env: {}, pi: { agentDir, projectDir } })).rejects.toThrow('Invalid models.json schema');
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
  const context = await createPiConductorAuthContext({ cwd, env: { ISOLATED_FIXTURE_KEY: 'fixture-key' }, pi: { agentDir, projectDir } });
  try {
    expect(context.modelRuntime.getAvailableSnapshot().some(model => model.provider === 'openai' && model.id === 'custom')).toBe(true);
    expect((await context.modelRuntime.getAuth('openai'))?.auth.apiKey).toBe('fixture-key');
    expect((await context.modelRuntime.getAuth(context.modelRuntime.getModel('openai', 'custom')!))?.auth.headers).toMatchObject({ 'X-Model': 'fixture-key' });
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
  const context = await createPiConductorAuthContext({ cwd, env: {}, pi: { agentDir, projectDir } });
  try {
    await standard.refresh({ allowNetwork: false });
    await expect(readFile(projectMarker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(baselineMarker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    for (let n = 0; n < 2; n++) {
      const expected = await standard.getAuth(standard.getModel('openai', 'custom')!);
      const actual = await context.modelRuntime.getAuth(context.modelRuntime.getModel('openai', 'custom')!);
      expect(actual).toMatchObject({ source: expected?.source, auth: { apiKey: 'fixture-key' } });
    }
    expect(await readFile(projectMarker, 'utf8')).toBe('xx');
    expect(await readFile(baselineMarker, 'utf8')).toBe('xx');
  } finally { await Promise.all([standard.dispose(), context.modelRuntime.dispose()]); }
});
