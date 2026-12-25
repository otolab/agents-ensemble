import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPiConductorAuthContext, resolvePiConductorApiKey } from './conductor-pi-auth.js';
import { loadPiResources } from './pi-resource-loader.js';

const provider = 'ensemble-auth-fixture';
const modelId = 'fixture';
const sse = () => new Response([
  'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\n\n',
  'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
  'data: [DONE]\n\n',
].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });

describe('Pi runtime project static auth precedence', () => {
  const roots: string[] = [];
  afterEach(async () => {
    vi.unstubAllGlobals();
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
  async function setup(input: { settings?: string; project?: { type: string; key?: string }; modelKey?: string }) {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-auth-precedence-'));
    roots.push(cwd);
    const agentDir = join(cwd, 'user');
    const projectDir = join(cwd, 'project');
    await mkdir(agentDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { [provider]: {
      api: 'openai-completions', baseUrl: 'https://example.invalid/v1', authHeader: false,
      ...(input.modelKey ? { apiKey: input.modelKey } : {}),
      headers: { 'x-fixture': 'provider-header' },
      models: [{ id: modelId, contextWindow: 4096, maxTokens: 512 }],
    } } }));
    if (input.settings) await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: input.settings } }));
    if (input.project) await writeFile(join(projectDir, 'auth.json'), JSON.stringify({ [provider]: input.project }));
    const options = { cwd, pi: { agentDir, projectDir }, projectTrusted: true, env: {} };
    const resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
    const context = await createPiConductorAuthContext(options, resources);
    return { options, resources, context, marker: join(cwd, 'lower-command') };
  }
  async function expectRequest(fixture: Awaited<ReturnType<typeof setup>>, expected: string) {
    const { context, resources } = fixture;
    expect(await resolvePiConductorApiKey({ modelRuntime: context.modelRuntime, resources, provider, env: {} })).toBe(expected);
    expect((await context.modelRuntime.getAuth(provider))?.auth.apiKey).toBe(expected);
    const model = context.modelRegistry.find(provider, modelId)!;
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => sse());
    vi.stubGlobal('fetch', fetchMock);
    const result = await context.modelRegistry.streamSimple(model, { messages: [{ role: 'user', content: 'fixture', timestamp: 0 }] }).result();
    expect(result.stopReason).toBe('stop');
    expect(fetchMock).toHaveBeenCalledOnce();
    const headers = new Headers(fetchMock.mock.calls[0]![1]?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${expected}`);
    expect(headers.get('x-fixture')).toBe('provider-header');
    await context.modelRuntime.settleCredentialWrites();
  }
  it('leaves missing auth unconfigured', async () => {
    const { context, resources } = await setup({});
    expect(await resolvePiConductorApiKey({ modelRuntime: context.modelRuntime, resources, provider, env: {} })).toBeUndefined();
    expect(await context.modelRuntime.getAuth(provider)).toBeUndefined();
    await context.modelRuntime.settleCredentialWrites();
  });
  it('keeps settings as fallback without a project key', async () => {
    await expectRequest(await setup({ settings: 'settings-fixture', modelKey: 'model-fixture' }), 'settings-fixture');
  });
  it('uses project static over settings and model for runtime and actual request', async () => {
    await expectRequest(await setup({ settings: 'settings-fixture', modelKey: 'model-fixture', project: { type: 'api_key', key: 'project-fixture' } }), 'project-fixture');
  });
  it('does not execute a lower-priority settings command', async () => {
    const fixture = await setup({ project: { type: 'api_key', key: 'project-fixture' } });
    const marker = fixture.marker;
    await writeFile(join(fixture.options.pi.agentDir, 'settings.json'), JSON.stringify({ apiKeys: { [provider]: `!touch '${marker}'; printf lower-fixture` } }));
    const resources = await loadPiResources({ ...fixture.options, loadExtensions: false, loadPromptResources: false });
    const context = await createPiConductorAuthContext(fixture.options, resources);
    await expectRequest({ ...fixture, resources, context }, 'project-fixture');
    expect(existsSync(marker)).toBe(false);
    await fixture.context.modelRuntime.settleCredentialWrites();
  });
  it('leaves an explicit conductor runtime key above project auth', async () => {
    const fixture = await setup({ settings: 'settings-fixture', project: { type: 'api_key', key: 'project-fixture' } });
    await fixture.context.modelRuntime.setRuntimeApiKey(provider, 'explicit-fixture');
    expect(await resolvePiConductorApiKey({ modelRuntime: fixture.context.modelRuntime, resources: fixture.resources, provider, explicitApiKey: 'explicit-fixture', env: {} })).toBe('explicit-fixture');
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => sse());
    vi.stubGlobal('fetch', fetchMock);
    const model = fixture.context.modelRegistry.find(provider, modelId)!;
    const result = await fixture.context.modelRegistry.streamSimple(model, { messages: [{ role: 'user', content: 'fixture', timestamp: 0 }] }).result();
    expect(result.stopReason).toBe('stop');
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get('authorization')).toBe('Bearer explicit-fixture');
    await fixture.context.modelRuntime.settleCredentialWrites();
  });
  it('continues rejecting project OAuth', async () => {
    const fixture = await setup({ settings: 'settings-fixture', project: { type: 'oauth' } });
    await expect(resolvePiConductorApiKey({ modelRuntime: fixture.context.modelRuntime, resources: fixture.resources, provider, env: {} })).rejects.toThrow(/project .*OAuth/i);
    await fixture.context.modelRuntime.settleCredentialWrites();
  });
});
