import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getApiProviders, getModels } from '@earendil-works/pi-ai/compat';
import { createPiConductorAuthContext } from './conductor-pi-auth.js';
import { resolvePiModelConfigFromResources } from './pi-conductor-agent.js';
import { createPiRangeExtractionContext, resolvePiRangeExtractionModel } from './pi-range-extraction-model.js';
import { loadPiResources } from './pi-resource-loader.js';
import { piConductorSessionDir } from './pi-conductor-session-dir.js';
import { openPiTranscriptHistorySnapshot } from './pi-transcript-history.js';
import { createSessionRangeExtractionTool } from '../dispatch/session-range-extraction-tool.js';

const prompt = { messages: [{ role: 'user' as const, content: 'test', timestamp: 0 }] };
const response = () => new Response([
  'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\n\n',
  'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
  'data: [DONE]\n\n',
].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });

describe('independent Pi extraction context', () => {
  const roots: string[] = [];
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
  async function fixture() {
    const cwd = await mkdtemp(join(tmpdir(), 'ensemble-extraction-auth-'));
    roots.push(cwd);
    const agentDir = join(cwd, 'user');
    const projectDir = join(cwd, 'project');
    await mkdir(agentDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    return { cwd, pi: { agentDir, projectDir }, env: {}, modelId: 'target/fixture' };
  }
  async function conductor(options: Awaited<ReturnType<typeof fixture>>) {
    const resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
    const context = await createPiConductorAuthContext(options, resources);
    const resolved = await resolvePiModelConfigFromResources(options, resources, context);
    return { ...context, resolved };
  }
  const config = (key: string, authHeader = true) => ({
    api: 'openai-completions', baseUrl: 'https://example.invalid/v1', apiKey: key, authHeader,
    headers: { 'x-provider-fixture': 'provider-header' },
    models: [{ id: 'fixture', name: 'fixture', contextWindow: 8192, maxTokens: 1024 }],
    modelOverrides: { fixture: { contextWindow: 4096, headers: { 'x-model-fixture': 'override-header' } } },
  });

  it.each(['static', 'models-command', 'settings-command', 'project', 'project-command', 'project-oauth', 'empty-command', 'failed-command'] as const)(
    'matches conductor model selection and request authentication: %s', async (mode) => {
      const options = await fixture();
      const selected = join(options.cwd, 'selected');
      const other = join(options.cwd, 'other');
      const command = (value: string) => `!touch '${selected}'; ${value}`;
      const key = mode === 'models-command' ? command('printf model-key') : 'model-key';
      await writeFile(join(options.pi.projectDir, 'models.json'), JSON.stringify({ providers: {
        target: config(key), other: config(`!touch '${other}'; printf other`),
      } }));
      if (mode === 'settings-command') await writeFile(join(options.pi.agentDir, 'settings.json'), JSON.stringify({ apiKeys: { target: command('printf settings-key') } }));
      if (['project', 'project-command', 'project-oauth', 'empty-command', 'failed-command'].includes(mode)) {
        await writeFile(join(options.pi.agentDir, 'settings.json'), JSON.stringify({ apiKeys: { target: 'lower-key' } }));
        const value = mode === 'project-oauth' ? { type: 'oauth', access: 'fixture', refresh: 'fixture', expires: 0 } : {
          type: 'api_key', key: mode === 'project' ? 'project-key' : command(mode === 'empty-command' ? 'printf ""' : mode === 'failed-command' ? 'exit 1' : 'printf project-key'),
        };
        await writeFile(join(options.pi.projectDir, 'auth.json'), JSON.stringify({ target: value }));
      }
      if (mode === 'project-oauth') {
        await expect(conductor(options)).rejects.toThrow(/project .*OAuth/i);
        await expect(createPiRangeExtractionContext(options)).rejects.toThrow(/project .*OAuth/i);
        expect(existsSync(other)).toBe(false);
        return;
      }
      const normal = await conductor(options);
      const independent = await createPiRangeExtractionContext(options);
      expect(normal.resolved.model.contextWindow).toBe(4096);
      expect(independent.model.contextWindow).toBe(normal.resolved.model.contextWindow);
      expect(existsSync(selected)).toBe(false);
      expect(existsSync(other)).toBe(false);
      const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => response());
      vi.stubGlobal('fetch', fetchMock);
      const first = await normal.modelRegistry.streamSimple(normal.resolved.model, prompt, { maxTokens: normal.resolved.model.maxTokens, cacheRetention: 'none' }).result();
      const selectedHeaders = (init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        return { authorization: headers.get('authorization'), provider: headers.get('x-provider-fixture'), model: headers.get('x-model-fixture') };
      };
      const normalHeaders = fetchMock.mock.calls.map(([, init]) => selectedHeaders(init));
      fetchMock.mockClear();
      const second = await independent.model.stream(prompt).result();
      const independentHeaders = fetchMock.mock.calls.map(([, init]) => selectedHeaders(init));
      expect(second.stopReason).toBe(first.stopReason);
      expect(independentHeaders).toEqual(normalHeaders);
      if (mode === 'empty-command' || mode === 'failed-command') expect(first.stopReason).toBe('error');
      else expect(first.stopReason).toBe('stop');
      if (mode === 'project' || mode === 'project-command') expect(independentHeaders).toEqual([{ authorization: 'Bearer project-key', provider: 'provider-header', model: 'override-header' }]);
      expect(existsSync(selected)).toBe(['models-command', 'settings-command', 'project-command', 'empty-command', 'failed-command'].includes(mode));
      expect(existsSync(other)).toBe(false);
      await independent.close();
      await normal.modelRuntime.settleCredentialWrites();
    },
  );

  it('runs the real configured Pi context through extraction and replays without model or command reruns', async () => {
    const options = await fixture();
    const marker = join(options.cwd, 'command');
    await writeFile(join(options.pi.projectDir, 'models.json'), JSON.stringify({ providers: { target: {
      ...config(`!printf x >> '${marker}'; printf fixture-key`),
      models: [{ id: 'fixture', contextWindow: 2048, maxTokens: 512 }], modelOverrides: {},
    } } }));
    const issueUrl = 'https://github.com/example/repo/issues/989';
    vi.stubEnv('ENSEMBLE_USER_ROOT', join(options.cwd, 'storage'));
    const directory = piConductorSessionDir({ cwd: options.cwd, issueUrl });
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'history.jsonl'), [
      { type: 'session', version: 3, id: 'session', cwd: options.cwd, timestamp: '2027-01-01T00:00:00Z' },
      { type: 'message', id: 'large', parentId: null, timestamp: '2027-01-01T00:00:00Z', message: { role: 'user', content: '😀日本語\\\"\n'.repeat(1500), timestamp: 1 } },
    ].map((item) => JSON.stringify(item)).join('\n') + '\n');
    const snap = await openPiTranscriptHistorySnapshot({ cwd: options.cwd, issueUrl, conductorAgentId: 'session' });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(init!.body as string);
      const user = body.messages.find((message: any) => message.role === 'user');
      const text = typeof user.content === 'string' ? user.content : user.content.map((part: any) => part.text).join('');
      const data = JSON.parse(text);
      const content = JSON.stringify({ findings: [{ text: '😀\\\"\n'.repeat(3000), refs: [data.fragments[0].ref] }] });
      return new Response([
        `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
        'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const prepare = vi.fn((modelId: string, signal?: AbortSignal) => createPiRangeExtractionContext({ ...options, modelId }, signal));
    const extraction = createSessionRangeExtractionTool({ acquireSnapshot: async () => ({ snapshotId: 'fixture', snapshot: snap }), prepareModel: prepare });
    const invoke = async (args: any) => {
      const output = await extraction.tools.extract_session_range!.execute(args);
      expect(Buffer.byteLength(JSON.stringify({ ...output, details: {} }))).toBeLessThanOrEqual(16 * 1024);
      return JSON.parse(output.content[0]!.text);
    };
    let part = await invoke({ startEntryId: 'large', endEntryId: 'large', focus: 'decisions', model: options.modelId });
    const replay = part.replayCursor;
    let result = '';
    let fragments = 0;
    while (true) {
      expect(part.offset).toBe(result.length);
      result += part.fragment; fragments++;
      if (part.complete) break;
      part = await invoke({ cursor: part.cursor });
    }
    expect(fragments).toBeGreaterThan(1);
    expect(JSON.parse(result).findings.every((item: any) => item.entryIds.includes('large'))).toBe(true);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    const calls = fetchMock.mock.calls.length;
    const commands = await readFile(marker, 'utf8');
    await invoke({ cursor: replay });
    expect(prepare).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    expect(await readFile(marker, 'utf8')).toBe(commands);
    extraction.dispose();
  });

  it('keeps an explicit conductor key untouched during overlapping independent project-command requests', async () => {
    const options = await fixture();
    const marker = join(options.cwd, 'command');
    await writeFile(join(options.pi.projectDir, 'models.json'), JSON.stringify({ providers: { target: config('model-key', false) } }));
    await writeFile(join(options.pi.projectDir, 'auth.json'), JSON.stringify({ target: { type: 'api_key', key: `!touch '${marker}'; printf extraction-key` } }));
    const resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
    const normal = await createPiConductorAuthContext(options, resources);
    const resolved = await resolvePiModelConfigFromResources({ ...options, apiKey: 'conductor-key' }, resources, normal);
    await normal.modelRuntime.setRuntimeApiKey('target', 'conductor-key');
    const [a, b] = await Promise.all([createPiRangeExtractionContext(options), createPiRangeExtractionContext(options)]);
    const headers: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      headers.push(new Headers(init?.headers).get('authorization') ?? '');
      await blocked;
      return response();
    });
    vi.stubGlobal('fetch', fetchMock);
    const results = Promise.all([
      normal.modelRegistry.streamSimple(resolved.model, prompt, { maxTokens: resolved.model.maxTokens }).result(),
      a.model.stream(prompt).result(), b.model.stream(prompt).result(),
    ]);
    await vi.waitFor(() => expect(headers).toHaveLength(3));
    expect(headers.filter((header) => header === 'Bearer conductor-key')).toHaveLength(1);
    expect(headers.filter((header) => header === 'Bearer extraction-key')).toHaveLength(2);
    expect((await normal.modelRuntime.getAuth('target'))?.auth.apiKey).toBe('conductor-key');
    release();
    expect((await results).map((r) => r.stopReason)).toEqual(['stop', 'stop', 'stop']);
    expect((await normal.modelRuntime.getAuth('target'))?.auth.apiKey).toBe('conductor-key');
    expect(existsSync(marker)).toBe(true);
    await Promise.all([a.close(), b.close(), normal.modelRuntime.settleCredentialWrites()]);
  });

  it('uses project static auth for both conductor and extraction when authHeader is disabled', async () => {
    const options = await fixture();
    await writeFile(join(options.pi.projectDir, 'models.json'), JSON.stringify({ providers: { target: config('model-key', false) } }));
    await writeFile(join(options.pi.agentDir, 'settings.json'), JSON.stringify({ apiKeys: { target: 'lower-key' } }));
    await writeFile(join(options.pi.projectDir, 'auth.json'), JSON.stringify({ target: { type: 'api_key', key: 'project-key' } }));
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => response());
    vi.stubGlobal('fetch', fetchMock);
    const normal = await conductor(options);
    const independent = await createPiRangeExtractionContext(options);
    expect(normal.resolved.apiKey).toBe('project-key');
    expect((await normal.modelRegistry.streamSimple(normal.resolved.model, prompt).result()).stopReason).toBe('stop');
    expect((await independent.model.stream(prompt).result()).stopReason).toBe('stop');
    expect(fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))).toEqual(['Bearer project-key', 'Bearer project-key']);
    await Promise.all([normal.modelRuntime.settleCredentialWrites(), independent.close()]);
  });

  it('matches normal conductor user OAuth authentication and headers without refreshing', async () => {
    const fixtureOptions = await fixture();
    const builtin = getModels('anthropic')[0]!;
    const options = { ...fixtureOptions, modelId: `anthropic/${builtin.id}` };
    await writeFile(join(options.pi.agentDir, 'auth.json'), JSON.stringify({ anthropic: { type: 'oauth', access: 'sk-ant-oat01-fixture', refresh: 'unused', expires: Date.now() + 3_600_000 } }));
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => response());
    vi.stubGlobal('fetch', fetchMock);
    const normal = await conductor(options);
    const independent = await createPiRangeExtractionContext(options);
    const first = await normal.modelRegistry.streamSimple(normal.resolved.model, prompt, { maxTokens: normal.resolved.model.maxTokens, cacheRetention: 'none' }).result();
    expect(fetchMock).toHaveBeenCalledOnce();
    const normalHeaders = Object.fromEntries(new Headers(fetchMock.mock.calls[0]![1]?.headers));
    fetchMock.mockClear();
    const second = await independent.model.stream(prompt).result();
    expect(fetchMock).toHaveBeenCalledOnce();
    const independentHeaders = Object.fromEntries(new Headers(fetchMock.mock.calls[0]![1]?.headers));
    expect(second.stopReason).toBe(first.stopReason);
    expect(independentHeaders).toEqual(normalHeaders);
    expect(independentHeaders.authorization).toBe('Bearer sk-ant-oat01-fixture');
    await Promise.all([normal.modelRuntime.settleCredentialWrites(), independent.close()]);
  });

  it.each(['static', 'command'] as const)('matches the existing OAuth-only provider failure with project %s auth', async (mode) => {
    const fixtureOptions = await fixture();
    const builtin = getModels('openai-codex')[0]!;
    const options = { ...fixtureOptions, modelId: `openai-codex/${builtin.id}` };
    await writeFile(join(options.pi.agentDir, 'auth.json'), JSON.stringify({ 'openai-codex': { type: 'oauth', access: 'oauth-fixture', refresh: 'unused', expires: Date.now() + 3_600_000 } }));
    await writeFile(join(options.pi.projectDir, 'auth.json'), JSON.stringify({ 'openai-codex': { type: 'api_key', key: mode === 'static' ? 'project-fixture' : '!printf project-fixture' } }));
    const fetchMock = vi.fn(async () => { throw new Error('network must not run'); });
    vi.stubGlobal('fetch', fetchMock);
    const normal = await conductor(options);
    const independent = await createPiRangeExtractionContext(options);
    const first = await normal.modelRegistry.streamSimple(normal.resolved.model, prompt, { maxTokens: normal.resolved.model.maxTokens, cacheRetention: 'none' }).result();
    const second = await independent.model.stream(prompt).result();
    expect(first.stopReason).toBe('error');
    expect(second.stopReason).toBe(first.stopReason);
    expect(fetchMock).not.toHaveBeenCalled();
    await Promise.all([normal.modelRuntime.settleCredentialWrites(), independent.close()]);
  });

  it('keeps the starting model configuration and project command across requests', async () => {
    const options = await fixture();
    const modelFile = join(options.pi.projectDir, 'models.json');
    const authFile = join(options.pi.projectDir, 'auth.json');
    await writeFile(modelFile, JSON.stringify({ providers: { target: config('model-key', false) } }));
    await writeFile(authFile, JSON.stringify({ target: { type: 'api_key', key: '!printf original-key' } }));
    const independent = await createPiRangeExtractionContext(options);
    await writeFile(modelFile, JSON.stringify({ providers: { target: { ...config('new-key', false), modelOverrides: { fixture: { contextWindow: 1000 } } } } }));
    await writeFile(authFile, JSON.stringify({ target: { type: 'api_key', key: '!printf changed-key' } }));
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => response());
    vi.stubGlobal('fetch', fetchMock);
    expect((await independent.model.stream(prompt).result()).stopReason).toBe('stop');
    expect((await independent.model.stream(prompt).result()).stopReason).toBe('stop');
    expect(independent.model.contextWindow).toBe(4096);
    expect(fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))).toEqual(['Bearer original-key', 'Bearer original-key']);
    await independent.close();
  });

  it('does not alter the process-global compatibility provider registry', async () => {
    const options = await fixture();
    await writeFile(join(options.pi.projectDir, 'models.json'), JSON.stringify({ providers: { target: config('fixture') } }));
    const before = getApiProviders().map((provider) => [provider.api, provider]);
    const [a, b] = await Promise.all([createPiRangeExtractionContext(options), createPiRangeExtractionContext(options)]);
    await Promise.all([a.close(), b.close()]);
    expect(getApiProviders().map((provider) => [provider.api, provider])).toEqual(before);
  });

  it('honors explicit provider/model and project overrides instead of conductor defaults', async () => {
    const options = await fixture();
    await writeFile(join(options.pi.agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'other', defaultModel: 'other/wrong' }));
    await writeFile(join(options.pi.agentDir, 'models.json'), JSON.stringify({ providers: { target: config('user-key') } }));
    await writeFile(join(options.pi.projectDir, 'models.json'), JSON.stringify({ providers: { target: { modelOverrides: { fixture: { contextWindow: 6000, maxTokens: 600 } } } } }));
    const normal = await conductor(options);
    const independent = await createPiRangeExtractionContext(options);
    expect(normal.resolved.provider).toBe('target');
    expect(normal.resolved.modelId).toBe('fixture');
    expect(independent.model.contextWindow).toBe(6000);
    expect(independent.model.maxTokens).toBe(600);
    expect(normal.resolved.model.contextWindow).toBe(independent.model.contextWindow);
    expect(normal.resolved.model.maxTokens).toBe(independent.model.maxTokens);
    await Promise.all([normal.modelRuntime.settleCredentialWrites(), independent.close()]);
  });

  it('does not accept Pi defaulted limits as known custom model limits', async () => {
    const options = await fixture();
    await writeFile(join(options.pi.projectDir, 'models.json'), JSON.stringify({ providers: { target: {
      api: 'openai-completions', baseUrl: 'https://example.invalid', apiKey: 'fixture', models: [{ id: 'fixture' }],
    } } }));
    await expect(createPiRangeExtractionContext(options)).rejects.toThrow(/contextWindow and maxTokens.*explicitly/);
  });

  it('rejects a registered virtual model before invoking its router', async () => {
    const options = await fixture();
    const resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
    const context = await createPiConductorAuthContext(options, resources);
    const route = vi.fn(() => { throw new Error('must not route'); });
    context.modelRuntime.registerVirtualModel({ provider: 'router', id: 'auto', name: 'Router', contextWindow: 4096, maxTokens: 512, route });
    await expect(resolvePiRangeExtractionModel({ ...options, modelId: 'router/auto' }, resources, context)).rejects.toThrow(/Virtual models.*physical/);
    expect(route).not.toHaveBeenCalled();
    await context.modelRuntime.settleCredentialWrites();
  });

  it('reports unknown catalog entries without assuming they are virtual', async () => {
    const options = await fixture();
    await expect(createPiRangeExtractionContext({ ...options, modelId: 'unknown/unknown' })).rejects.toThrow(/model/i);
    await expect(createPiRangeExtractionContext({ ...options, modelId: 'unknown/unknown' })).rejects.not.toThrow(/virtual/i);
    await expect(createPiRangeExtractionContext({ ...options, modelId: 'unqualified' })).rejects.toThrow(/provider\/model/);
  });
});
