// Offline representative conductor: inspect its existing creation inputs and use a
// separately loaded extension runtime for the official history fork.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentSession, CreateAgentSessionOptions } from '@earendil-works/pi-coding-agent';
import type { Context } from '@earendil-works/pi-ai';
import { estimateContextTokens, estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate';
import { estimateContextTokens as estimateSharedContextTokens } from '../../src/token-estimation.js';

const capture = vi.hoisted(() => ({ sessionOptions: undefined as CreateAgentSessionOptions | undefined, loaderOptions: undefined as any, contexts: [] as Context[] }));
vi.mock('@earendil-works/pi-coding-agent', async importOriginal => {
  const sdk = await importOriginal<typeof import('@earendil-works/pi-coding-agent')>();
  return {
    ...sdk,
    DefaultResourceLoader: class extends sdk.DefaultResourceLoader {
      constructor(options: ConstructorParameters<typeof sdk.DefaultResourceLoader>[0]) {
        super(options);
        capture.loaderOptions = options;
      }
    },
    createAgentSession: async (options?: CreateAgentSessionOptions) => {
      capture.sessionOptions = options;
      const result = await sdk.createAgentSession(options);
      if (process.env.ISSUE_992_BUDGET_TRACE === '1' && options?.sessionManager && !options.sessionManager.isPersisted()) {
        const stream = result.session.agent.streamFunction;
        result.session.agent.streamFunction = (model, context, streamOptions) => {
          capture.contexts.push(structuredClone(context));
          return stream(model, context, streamOptions);
        };
      }
      return result;
    },
  };
});
import { createAgentSession, DefaultResourceLoader, estimateTokens } from '@earendil-works/pi-coding-agent';
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { loadEnsembleConfig } from '../../src/config/load-ensemble-config.js';
import { setProjectTrust } from '../../src/project-trust.js';
import { createCompactionBranchSession, disposeCompactionBranchSession } from '../../src/pi-extensions/chunked-compaction/branch-session.js';

let root = '';
let conductor: PiConductorAgent | undefined;
let fork: AgentSession | undefined;
afterEach(async () => {
  fork?.dispose(); fork = undefined;
  await conductor?.close(); conductor = undefined;
  capture.sessionOptions = undefined; capture.loaderOptions = undefined; capture.contexts.length = 0;
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});
function textSse(text: string, stopReason = 'end_turn', inputTokens = 10, outputTokens = 2) {
  const events = [
    ['message_start', { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', content: [], model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: inputTokens, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: outputTokens } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}
it('keeps the actual conductor usable and compares its request prefix with a fresh loader', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-history-fork-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  const bodies: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (bodies.length >= 3) throw new Error('Unexpected request');
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(textSse(['Synthetic normal.', 'Synthetic summary.', 'Synthetic continuation.'][bodies.length - 1]!), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'low' });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('Synthetic original task.')).status).toBe('finished');
  const branch = structuredClone(main.sessionManager.getBranch());
  const id = main.sessionId; const file = main.sessionFile;
  const disposeMain = vi.spyOn(main, 'dispose');
  const loaderOptions = capture.loaderOptions;
  const options = capture.sessionOptions!;
  fork = await createCompactionBranchSession({ cwd: root, branch, leafId: main.sessionManager.getLeafId()!, mainSessionId: id, createSession: async sessionManager => {
    const loader = new DefaultResourceLoader(loaderOptions);
    await loader.reload();
    const { session } = await createAgentSession({ ...options, resourceLoader: loader, sessionManager, sessionStartEvent: { type: 'session_start', reason: 'fork', previousSessionFile: file } });
    try { await session.bindExtensions({}); } catch (error) { session.dispose(); throw error; }
    return session;
  } });
  await fork.prompt('Synthetic summary request.');
  const normal = bodies[0]; const summary = bodies[1];
  expect(summary.system).toEqual(normal.system);
  // Anthropic moves its automatic cache breakpoint as conversation advances:
  // the textual prefix is preserved, but the provider payload is not identical.
  expect(normal.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
  expect(summary.messages[0].content[0].cache_control).toBeUndefined();
  const withoutCacheControl = (messages: any[]) => messages.map(message => ({
    ...message,
    content: message.content.map(({ cache_control: _cacheControl, ...block }: any) => block),
  }));
  expect(withoutCacheControl(summary.messages.slice(0, normal.messages.length))).toEqual(withoutCacheControl(normal.messages));
  expect(summary.tools).toEqual(normal.tools);
  expect(summary.model).toBe(normal.model);
  expect(summary.prompt_cache_key).toBeUndefined();
  expect(main.sessionId).toBe(id); expect(main.sessionFile).toBe(file);
  expect(main.sessionManager.getBranch()).toEqual(branch);
  expect(disposeMain).not.toHaveBeenCalled();
  await disposeCompactionBranchSession(fork); fork = undefined;
  expect((await conductor.send('Synthetic normal continuation.')).status).toBe('finished');
  expect(bodies).toHaveLength(3);
  expect(JSON.stringify(bodies[2])).not.toContain('Synthetic summary request.');
  expect(disposeMain).not.toHaveBeenCalled();
});

it.each([
  { failedStage: 0, configured: false, partial: false },
  { failedStage: 1, configured: false, partial: false },
  { failedStage: 2, configured: false, partial: false },
  { failedStage: 3, configured: false, partial: false },
  { failedStage: 0, configured: true, partial: false },
  { failedStage: 0, configured: true, partial: true },
])('saves history-fork compaction ($configured configured, failed stage: $failedStage, partial: $partial)', async ({ failedStage, configured, partial }) => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-default-work-state-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  const bodies: any[] = []; const events: any[] = []; const requestHeaders: Headers[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    requestHeaders.push(new Headers(init?.headers));
    if (bodies.length >= 5) throw new Error('Unexpected request');
    const body = JSON.parse(String(init?.body)); bodies.push(body);
    const text = bodies.length === 1 ? 'Synthetic initial answer.'
      : bodies.length === 2 ? JSON.stringify({ topics: [{ text: 'Synthetic topic.', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'Synthetic earlier continuation.', activeInstructions: 'Synthetic earlier instructions.' })
        : bodies.length === 3 ? 'Synthetic current continuation.' : 'Synthetic explicit instructions.';
    return new Response(textSse(text, failedStage && bodies.length === failedStage + 1 ? 'max_tokens' : 'end_turn'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  let stageMaxTokens: { topics?: number; continuation?: number; instructions?: number } | undefined;
  if (configured) {
    const userRoot = join(root, 'user');
    await mkdir(join(root, '.ensemble'));
    await mkdir(userRoot, { recursive: true });
    await writeFile(join(userRoot, 'config.yaml'), 'conductor:\n  pi:\n    compaction:\n      stageMaxTokens:\n        topics: 10000\n        continuation: 3000\n');
    await writeFile(join(root, '.ensemble', 'config.yaml'), `conductor:\n  pi:\n    compaction:\n      stageMaxTokens:\n        continuation: 5000\n${partial ? '' : '        instructions: 3000\n'}`);
    stageMaxTokens = (await loadEnsembleConfig(root, { userEnsembleRoot: userRoot, writeStderr: () => {} })).conductor.pi?.compaction?.stageMaxTokens;
  }
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'off', connectionHeaders: { 'user-agent': 'ensemble-compaction-fixture' }, piCompaction: { ...(stageMaxTokens ? { stageMaxTokens } : {}) }, onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('Synthetic initial task.')).status).toBe('finished');
  const manager = main.sessionManager;
  const timestamp = Date.now();
  manager.appendMessage({ role: 'user', content: 'Synthetic earlier work.', timestamp });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Synthetic earlier result.' }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'stop', timestamp, usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  manager.appendMessage({ role: 'user', content: 'Synthetic recent work.', timestamp });
  main.refreshContext();
  const before = structuredClone(manager.getBranch()); const id = main.sessionId; const file = main.sessionFile;
  const autoCompaction = main.autoCompactionEnabled; const autoRetry = main.autoRetryEnabled;
  const disposeMain = vi.spyOn(main, 'dispose');
  if (failedStage) {
    const result = await main.compact();
    expect(manager.getBranch().slice(0, before.length)).toEqual(before);
    expect(manager.getBranch().at(-1)?.type).toBe('compaction');
    expect(result.summary).toContain('Incomplete checkpoint');
    expect(result.summary).toContain('Synthetic topic.');
    if (failedStage >= 2) expect(result.summary).toContain('Synthetic current continuation.');
    if (failedStage >= 3) expect(result.summary).toContain('Synthetic explicit instructions.');
    expect(events.filter(event => event.type === 'stage').map(event => event.diagnostic.outcome)).toEqual([...Array(failedStage - 1).fill('success'), 'non-stop']);
    expect(events.filter(event => event.type === 'stage').at(-1).diagnostic.stopReason).toBe('length');
    expect(bodies).toHaveLength(failedStage + 1);
  } else {
    const result = await main.compact();
    expect(result.summary).toContain('Synthetic topic.');
    expect(result.summary).toContain('Synthetic current continuation.');
    expect(result.summary).toContain('Synthetic explicit instructions.');
    expect(events.filter(event => event.type === 'stage').map(event => event.diagnostic.outcome)).toEqual(['success', 'success', 'success']);
    expect(events.some(event => event.type === 'state' && event.targetTokens === 10000)).toBe(true);
    expect(bodies).toHaveLength(4);
    expect(requestHeaders.map(headers => headers.get('user-agent'))).toEqual(Array(4).fill('ensemble-compaction-fixture'));
    const expectedLimits = configured ? [10000, 5000, partial ? 6000 : 3000] : [15000, 9000, 6000];
    const stageEvents = events.filter(event => event.type === 'stage');
    expect(stageEvents.map(event => event.requestedMaxTokens)).toEqual(expectedLimits);
    expect(bodies.slice(1).map(body => body.max_tokens)).toEqual(expectedLimits);
    expect(stageEvents.map(event => event.diagnostic.request.maxTokens)).toEqual(expectedLimits);
    for (const [index, target] of [5000, 3000, 2000].entries()) {
      expect(JSON.stringify(bodies[index + 1].messages.at(-1))).toContain(`Aim for at most ${target} tokens`);
    }
    expect(bodies[1].system).toEqual(bodies[2].system);
    expect(bodies[1].tools).toEqual(bodies[2].tools);
    expect(JSON.stringify(bodies[1].messages.slice(0, -1))).toContain('Synthetic earlier work.');
    expect(JSON.stringify(bodies[1].messages.slice(0, -1))).toContain('Synthetic recent work.');
    for (const body of bodies.slice(1)) {
      expect(JSON.stringify(body.messages.slice(0, -1))).toContain('Synthetic earlier work.');
      expect(JSON.stringify(body.messages.slice(0, -1))).toContain('Synthetic recent work.');
    }
    const saved = manager.getBranch().findLast(entry => entry.type === 'compaction')!;
    expect(saved.firstKeptEntryId).toBe(saved.id);
    expect(result.firstKeptEntryId).toBe(saved.id);
  }
  expect(main.sessionId).toBe(id); expect(main.sessionFile).toBe(file);
  expect(main.autoCompactionEnabled).toBe(autoCompaction);
  expect(main.autoRetryEnabled).toBe(autoRetry);
  expect(disposeMain).not.toHaveBeenCalled();
  const end = events.find(event => event.type === 'end');
  expect(end.elapsedMs).toBeGreaterThanOrEqual(0);
  if (failedStage) expect(end).toMatchObject({ outcome: 'success', incomplete: { stage: ['topics', 'continuation', 'instructions'][failedStage - 1], outcome: 'non-stop', stopReason: 'length' } });
  else expect(end.incomplete).toBeUndefined();
  const startedStages = failedStage || 3;
  expect(end.providerUsage).toMatchObject({ inputSemantics: 'noncache', startedStages, observedStages: startedStages, allStartedStagesReported: true, inputTokens: startedStages * 10, outputTokens: startedStages * 2 });
});

it.each([false, true])('retries oversized output through the real fork and adapter (later length: %s)', async laterLength => {
  root = await mkdtemp(join(tmpdir(), 'pi-compaction-rewrite-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  const bodies: any[] = []; const events: any[] = [];
  const topic = (text: string) => JSON.stringify({ topics: [{ text, workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'earlier state', activeInstructions: 'active constraint' });
  const responses = [
    ['initial answer', 2], [topic('first draft'), 5001], [topic('smaller draft'), 5000],
    ['continuation', 3000], ['instructions', 2000],
  ] as const;
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const item = responses[bodies.length - 1];
    if (!item) throw new Error('Unexpected request');
    return new Response(textSse(item[0], laterLength && bodies.length === 4 ? 'max_tokens' : 'end_turn', 10, item[1]), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'off', onCompactionEvent: event => events.push(event) });
  expect((await conductor.send('Synthetic initial task.')).status).toBe('finished');
  const main = (conductor as unknown as { session: AgentSession }).session;
  const timestamp = Date.now();
  main.sessionManager.appendMessage({ role: 'user', content: 'Earlier source.', timestamp });
  main.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Earlier result.' }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'stop', timestamp, usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  main.sessionManager.appendMessage({ role: 'user', content: 'Retained source.', timestamp });
  main.refreshContext();
  const result = await main.compact();
  expect(result.summary).toContain('smaller draft');
  expect(result.summary).not.toContain('first draft');
  expect(result.usage?.output).toBe(laterLength ? 13001 : 15001);
  if (laterLength) {
    expect(result.summary).toContain('Incomplete checkpoint');
    expect(result.summary).toContain('continuation candidate is from attempt 1 and is truncated');
    expect(result.summary).toContain('active constraint');
    expect(bodies).toHaveLength(4);
  }
  const stripCache = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stripCache);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'cache_control').map(([key, item]) => [key, stripCache(item)]));
  };
  const first = bodies[1]; const retry = bodies[2];
  expect(stripCache(retry.system)).toEqual(stripCache(first.system));
  expect(stripCache(retry.messages.slice(0, first.messages.length))).toEqual(stripCache(first.messages));
  expect(retry.messages.slice(-2).map((m: any) => m.role)).toEqual(['assistant', 'user']);
  expect(JSON.stringify(retry.messages.at(-2))).toContain('first draft');
  expect(JSON.stringify(retry.messages.at(-1))).toContain('5001 tokens');
  expect(JSON.stringify(bodies[3].messages)).not.toContain('first draft');
  expect(events.filter(e => e.type === 'stage').map(e => [e.diagnostic.stage, e.diagnostic.attempt, e.diagnostic.outcome, e.diagnostic.outputTokensSource])).toEqual([
    ['topics', 1, 'retry', 'provider'], ['topics', 2, 'success', 'provider'],
    ['continuation', 1, laterLength ? 'non-stop' : 'success', 'provider'],
    ...(laterLength ? [] : [['instructions', 1, 'success', 'provider']]),
  ]);
  const end = events.find(e => e.type === 'end');
  expect(end).toMatchObject({ outcome: 'success' });
  if (laterLength) expect(end.incomplete).toMatchObject({ stage: 'continuation', outcome: 'non-stop', stopReason: 'length' });
  else expect(end.incomplete).toBeUndefined();
  expect(end.providerUsage).toMatchObject({ startedStages: laterLength ? 3 : 4, observedStages: laterLength ? 3 : 4, outputTokens: laterLength ? 13001 : 15001 });
});

it('reports the actual default model selection for auxiliary extraction', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-default-selection-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'claude-sonnet-4-6' }));
  const selected: string[] = [];
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'default', apiKey: 'main-key', systemPrompt: 'Synthetic instruction.', onPiModelResolved: id => selected.push(id) });
  expect(selected).toEqual(['anthropic/claude-sonnet-4-6']);
});

it.each(['static', 'command'] as const)('uses a separate provider and preserves main %s authentication', async (authMode) => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-aux-model-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  const marker = join(root, 'aux-auth'); const mainMarker = join(root, 'main-auth');
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: {
    auxiliary: { api: 'anthropic-messages', baseUrl: 'https://aux.example.invalid', apiKey: 'lower-key', models: [{ id: 'small', name: 'small', reasoning: false, contextWindow: 16000, maxTokens: 1000 }] },
    ...(authMode === 'command' ? { main: { api: 'anthropic-messages', baseUrl: 'https://main.example.invalid', apiKey: `!printf x >> '${mainMarker}'; printf main-key`, models: [{ id: 'main', reasoning: true, contextWindow: 200000, maxTokens: 8192 }] } } : {}),
  } }));
  await writeFile(join(projectDir, 'auth.json'), JSON.stringify({ auxiliary: { type: 'api_key', key: `!printf x >> '${marker}'; printf aux-key` } }));
  await mkdir(join(root, '.ensemble'));
  await writeFile(join(root, '.ensemble', 'config.yaml'), 'conductor:\n  pi:\n    compaction:\n      model: auxiliary/small\n');
  const config = await loadEnsembleConfig(root, { userEnsembleRoot: join(root, 'user'), writeStderr: () => {} });
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16384 }, cacheWarming: 'off' }));
  const calls: Array<{ url: string; body: any; headers: Headers }> = []; const events: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(url), body, headers: new Headers(init?.headers) });
    const text = calls.length === 2 ? JSON.stringify({ topics: [{ text: 'topic', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'earlier', activeInstructions: '(none)' })
      : calls.length === 3 ? 'continuation' : calls.length === 4 ? 'instructions' : 'main response';
    return new Response(textSse(text), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: authMode === 'command' ? 'main/main' : 'anthropic/claude-sonnet-4-6', ...(authMode === 'static' ? { apiKey: 'main-key' } : {}), systemPrompt: 'Synthetic instruction.', reasoning: 'low', piCompaction: config.conductor.pi?.compaction, onCompactionEvent: event => events.push(event) });
  await expect(readFile(marker, 'utf8')).rejects.toThrow();
  await expect(readFile(mainMarker, 'utf8')).rejects.toThrow();
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('Initial work.')).status).toBe('finished');
  if (authMode === 'command') expect(await readFile(mainMarker, 'utf8')).toBeTruthy();
  await expect(readFile(marker, 'utf8')).rejects.toThrow();
  main.sessionManager.appendMessage({ role: 'user', content: 'Recent work.', timestamp: Date.now() }); main.refreshContext();
  const model = main.model; const thinking = main.thinkingLevel; const sessionId = main.sessionId;
  const result = await main.compact();
  expect(result.summary).toContain('continuation');
  expect(calls.slice(1, 4)).toHaveLength(3);
  for (const call of calls.slice(1, 4)) {
    expect(call.url).toContain('aux.example.invalid');
    expect(call.body.model).toBe('small');
    expect(call.body.max_tokens).toBeLessThanOrEqual(1000);
    expect(call.body.thinking).toBeUndefined();
    expect(call.headers.get('x-api-key')).toBe('aux-key');
  }
  expect(await readFile(marker, 'utf8')).toBeTruthy();
  expect(main.model).toEqual(model); expect(main.thinkingLevel).toBe(thinking); expect(main.sessionId).toBe(sessionId);
  expect(events.filter(event => event.type === 'stage').map(event => event.diagnostic.outcome)).toEqual(['success', 'success', 'success']);
  expect((await conductor.send('Continue.')).status).toBe('finished');
  expect(calls.at(-1)!.url).not.toContain('aux.example.invalid');
  expect(calls.at(-1)!.headers.get('x-api-key')).toBe('main-key');
});

it('uses the configured fork model after closing and resuming the main session', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-aux-resume-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { auxiliary: {
    api: 'anthropic-messages', baseUrl: 'https://aux.example.invalid', apiKey: 'aux-key',
    models: [{ id: 'small', contextWindow: 16000, maxTokens: 1000 }],
  } } }));
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 16384 }, cacheWarming: 'off' }));
  let auxCount = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const auxiliary = String(url).includes('aux.example.invalid');
    if (auxiliary) auxCount++;
    const text = !auxiliary ? 'main response' : auxCount === 1
      ? JSON.stringify({ topics: [{ text: 'topic', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'earlier', activeInstructions: '(none)' })
      : auxCount === 2 ? 'continuation' : 'instructions';
    return new Response(textSse(text), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  const selected: string[] = [];
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'main-key', systemPrompt: 'Synthetic resume instruction.', piCompaction: { model: 'auxiliary/small' }, onPiModelResolved: (id: string) => selected.push(id) };
  conductor = await PiConductorAgent.create(options);
  const agentId = conductor.agentId;
  expect((await conductor.send('Initial task.')).status).toBe('finished');
  await conductor.closeForResume(); conductor = undefined;
  conductor = await PiConductorAgent.resume(agentId, options);
  expect((await conductor.send('Resume task.')).status).toBe('finished');
  const main = (conductor as unknown as { session: AgentSession }).session;
  main.sessionManager.appendMessage({ role: 'user', content: 'Recent work.', timestamp: Date.now() }); main.refreshContext();
  expect((await main.compact()).summary).toContain('continuation');
  expect(auxCount).toBe(3);
  expect(selected).toEqual(['anthropic/claude-sonnet-4-6', 'anthropic/claude-sonnet-4-6']);
  expect(main.model?.provider).toBe('anthropic');
});

it.each([5000, 16000])('does not fall back after auxiliary input preparation/provider failure (window=%s)', async contextWindow => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-aux-small-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { auxiliary: {
    api: 'anthropic-messages', baseUrl: 'https://aux.example.invalid', apiKey: 'aux-key',
    models: [{ id: 'small', contextWindow, maxTokens: 200 }],
  } } }));
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 16384 }, cacheWarming: 'off' }));
  const urls: string[] = []; const events: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    urls.push(String(url));
    return urls.length === 1
      ? new Response(textSse('initial'), { status: 200, headers: { 'content-type': 'text/event-stream' } })
      : new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'input too long' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'main-key', systemPrompt: 'Synthetic instruction.', piCompaction: { model: 'auxiliary/small' }, onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('initial')).status).toBe('finished');
  main.sessionManager.appendMessage({ role: 'user', content: 'large input '.repeat(3000), timestamp: Date.now() });
  main.refreshContext();
  const before = structuredClone(main.sessionManager.getBranch());
  if (contextWindow === 5000) {
    // The original large fixture is unchanged. Fixed context plus SDK margin
    // cannot fit this model; stop before invoking the provider.
    await expect(main.compact()).rejects.toThrow('cancelled');
    expect(main.sessionManager.getBranch()).toEqual(before);
    expect(urls).toHaveLength(1);
    expect(events.some(event => event.type === 'end' && event.outcome === 'failed' && event.errorMessage?.includes('input budget exceeded'))).toBe(true);
    return;
  }
  // The larger-window control reaches the provider rejection and preserves
  // generation-failure behavior without changing the source data.
  const result = await main.compact();
  expect(result.summary).toContain('Incomplete checkpoint');
  expect(main.sessionManager.getBranch().slice(0, before.length)).toEqual(before);
  expect(main.sessionManager.getBranch().at(-1)?.type).toBe('compaction');
  expect(urls.slice(1).every(url => url.includes('aux.example.invalid'))).toBe(true);
  expect(events.some(event => event.type === 'end' && event.outcome === 'success' && event.incomplete?.outcome === 'error')).toBe(true);
});

it('keeps a validated draft when retry context is exhausted before invoking the adapter', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-compaction-retry-context-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { auxiliary: {
    api: 'anthropic-messages', baseUrl: 'https://aux.example.invalid', apiKey: 'aux-key',
    models: [{ id: 'small', contextWindow: 5000, maxTokens: 15000 }],
  } } }));
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 16384 }, cacheWarming: 'off' }));
  const urls: string[] = []; const events: any[] = [];
  const draft = JSON.stringify({ topics: [{ text: 'first valid topic', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'first cut', activeInstructions: 'FIRST_INSTRUCTION ' + 'x'.repeat(60000) });
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    urls.push(String(url));
    if (urls.length > 2) throw new Error('Retry must not reach the adapter');
    return new Response(urls.length === 1 ? textSse('initial') : textSse(draft, 'end_turn', 10, 5001), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'main-key', systemPrompt: 'Synthetic instruction.', piCompaction: { model: 'auxiliary/small' }, onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('initial')).status).toBe('finished');
  main.sessionManager.appendMessage({ role: 'user', content: 'Earlier work.', timestamp: Date.now() });
  main.sessionManager.appendMessage({ role: 'user', content: 'Recent work.', timestamp: Date.now() });
  main.refreshContext();
  const before = structuredClone(main.sessionManager.getBranch());
  const result = await main.compact();
  expect(result.summary).toContain('Incomplete checkpoint');
  expect(result.summary).toContain('first valid topic');
  expect(result.summary).toContain('first cut');
  expect(result.summary).toContain('FIRST_INSTRUCTION');
  expect(result.summary).not.toContain('(truncated)');
  expect(main.sessionManager.getBranch().slice(0, before.length)).toEqual(before);
  expect(urls).toHaveLength(2);
  const stages = events.filter(event => event.type === 'stage').map(event => event.diagnostic);
  expect(stages.map((d: any) => [d.attempt, d.outcome, d.streamInvoked])).toEqual([[1, 'retry', true], [2, 'context-exhausted', false]]);
  expect(stages[1]).toMatchObject({ candidate: { attempt: 1, state: 'complete', outputTokens: 5001, outputTokensSource: 'provider' } });
  expect(stages[1]).not.toHaveProperty('usage');
  expect(events.find(event => event.type === 'end')).toMatchObject({ outcome: 'success', incomplete: { stage: 'topics', outcome: 'context-exhausted', candidate: { attempt: 1, state: 'complete' } }, providerUsage: { startedStages: 1, observedStages: 1, outputTokens: 5001 } });
  expect(result.usage?.output).toBe(5001);
});

it('does not fall back when an auxiliary credential command fails', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-aux-auth-failure-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { auxiliary: {
    api: 'anthropic-messages', baseUrl: 'https://aux.example.invalid', apiKey: '!printf secret >&2; exit 1',
    models: [{ id: 'small', contextWindow: 16000, maxTokens: 1000 }],
  } } }));
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 16384 }, cacheWarming: 'off' }));
  const urls: string[] = []; const events: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    urls.push(String(url));
    return new Response(textSse('main response'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'main-key', systemPrompt: 'Synthetic instruction.', piCompaction: { model: 'auxiliary/small' }, onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('initial')).status).toBe('finished');
  main.sessionManager.appendMessage({ role: 'user', content: 'Recent work.', timestamp: Date.now() }); main.refreshContext();
  const before = structuredClone(main.sessionManager.getBranch());
  const result = await main.compact();
  expect(result.summary).toContain('Incomplete checkpoint');
  expect(main.sessionManager.getBranch().slice(0, before.length)).toEqual(before);
  expect(main.sessionManager.getBranch().at(-1)?.type).toBe('compaction');
  expect(urls).toHaveLength(1);
  expect(events.some(event => event.type === 'end' && event.outcome === 'success' && event.incomplete?.outcome === 'error')).toBe(true);
  expect(JSON.stringify(events)).not.toContain('secret');
  expect((await conductor.send('continue')).status).toBe('finished');
});

it('does not fall back when a configured compaction model is invalid', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-bad-aux-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'main-key', systemPrompt: 'Synthetic instruction.' };
  await expect(PiConductorAgent.create({ ...options, piCompaction: { model: 'missing/model' } })).rejects.toThrow(/model.*not found/i);
  await expect(PiConductorAgent.create({ ...options, piCompaction: { model: 'default' } })).rejects.toThrow(/provider\/model/);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { auxiliary: { api: 'anthropic-messages', baseUrl: 'https://aux.example.invalid', apiKey: 'aux-key', models: [{ id: 'missing-limits' }] } } }));
  await expect(PiConductorAgent.create({ ...options, piCompaction: { model: 'auxiliary/missing-limits' } })).rejects.toThrow(/contextWindow and maxTokens.*explicitly/);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { auxiliary: { api: 'anthropic-messages', baseUrl: 'https://aux.example.invalid', apiKey: 'aux-key', models: [{ id: 'small', contextWindow: 8000, maxTokens: 500 }], modelOverrides: { small: { maxTokens: 0 } } } } }));
  await expect(PiConductorAgent.create({ ...options, piCompaction: { model: 'auxiliary/small' } })).rejects.toThrow(/positive integers/);
  await writeFile(join(projectDir, 'models.json'), JSON.stringify({ providers: { auxiliary: { api: 'anthropic-messages', baseUrl: 'https://aux.example.invalid', apiKey: 'aux-key', models: [{ id: 'small', contextWindow: 8000 }], modelOverrides: { small: { maxTokens: 500 } } } } }));
  conductor = await PiConductorAgent.create({ ...options, piCompaction: { model: 'auxiliary/small' } });
  await conductor.close();
  conductor = undefined;
});

it('aborts a pending fork request without saving an intermediate checkpoint', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-fork-abort-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  let count = 0; let started!: () => void;
  const requestStarted = new Promise<void>(resolve => { started = resolve; });
  const events: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    count++;
    if (count === 1) return new Response(textSse('Synthetic initial answer.'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    if (count > 2) throw new Error('Unexpected request after abort');
    started();
    return await new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) reject(new DOMException('Aborted', 'AbortError'));
      else signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'low', onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('Synthetic initial task.')).status).toBe('finished');
  main.sessionManager.appendMessage({ role: 'user', content: 'Synthetic recent work.', timestamp: Date.now() });
  main.refreshContext();
  const branch = structuredClone(main.sessionManager.getBranch());
  const autoRetry = main.autoRetryEnabled; const autoCompaction = main.autoCompactionEnabled;
  const compact = main.compact();
  await requestStarted;
  main.abortCompaction();
  await expect(compact).rejects.toThrow();
  expect(count).toBe(2);
  expect(main.sessionManager.getBranch()).toEqual(branch);
  expect(main.autoRetryEnabled).toBe(autoRetry); expect(main.autoCompactionEnabled).toBe(autoCompaction);
  expect(events.some(event => event.type === 'stage' && event.diagnostic.outcome === 'aborted')).toBe(true);
});

it.each([
  { input: 175_000, output: 12_400, succeeds: true },
  { input: 197_000, output: 2_000, succeeds: false },
])('handles a manual high-thinking boundary with keepRecent=1 ($input/$output)', async ({ input, output, succeeds }) => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-fork-budget-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  const bodies: any[] = []; const events: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (bodies.length >= 4) throw new Error('Unexpected request');
    const body = JSON.parse(String(init?.body)); bodies.push(body);
    const text = bodies.length === 1 ? 'Synthetic initial answer.' : bodies.length === 2
      ? JSON.stringify({ topics: [{ text: 'Synthetic topic.', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'Earlier continuation.', activeInstructions: 'Earlier instructions.' }) : 'Synthetic section.';
    return new Response(textSse(text), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'high', onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('Synthetic task.')).status).toBe('finished');
  const timestamp = Date.now();
  const inputChars = succeeds ? 600_000 : 700_000;
  main.sessionManager.appendMessage({ role: 'user', content: 'x'.repeat(inputChars), timestamp });
  const beforeCompletionUsage = main.getContextUsage();
  main.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'y'.repeat(output * 3) }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'stop', timestamp, usage: { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  main.sessionManager.appendMessage({ role: 'user', content: 'Synthetic recent work.', timestamp }); main.refreshContext();
  const before = structuredClone(main.sessionManager.getBranch());
  const beforeUsage = main.getContextUsage();
  const compactionSettings = main.settingsManager.getCompactionSettings(main.model);
  if (succeeds) {
    expect(beforeCompletionUsage!.tokens!).toBeLessThan(main.model!.contextWindow - compactionSettings.reserveTokens);
  }
  if (succeeds) {
    const result = await main.compact();
    expect(result.summary).toContain('Synthetic topic.');
    expect(bodies).toHaveLength(4);
    for (const body of bodies.slice(1)) expect(body.max_tokens).toBeGreaterThan(body.thinking.budget_tokens);
  } else {
    const result = await main.compact();
    expect(result.summary).toContain('Incomplete checkpoint');
    expect(main.sessionManager.getBranch().slice(0, before.length)).toEqual(before);
    expect(main.sessionManager.getBranch().at(-1)?.type).toBe('compaction');
    expect(events.filter(event => event.type === 'stage' && event.diagnostic.outcome === 'request-constraint')).toHaveLength(1);
    expect(bodies).toHaveLength(1);
  }
  if (process.env.ISSUE_992_BUDGET_TRACE === '1') {
    const stages = capture.contexts.map((context, index) => {
      const last = context.messages.at(-1)!;
      const prompt = typeof last.content === 'string' ? last.content : last.content.map(block => block.type === 'text' ? block.text : '').join('');
      const metadata = prompt.split('\n').find(line => line.startsWith('{"logicalPrefixMessages":')) ?? '';
      const metadataValue = metadata ? JSON.parse(metadata) : {};
      return { stage: events.filter(event => event.type === 'stage')[index]?.diagnostic, prefixEstimate: estimateContextTokens({ ...context, messages: context.messages.slice(0, -1) }), fullEstimate: estimateContextTokens(context), promptChars: prompt.length, promptEstimatedTokens: estimateTextTokens(prompt), metadataChars: metadata.length, metadataEstimatedTokens: estimateTextTokens(metadata), logicalPrefixMessages: metadataValue.logicalPrefixMessages };
    });
    console.log('Synthetic budget trace:', JSON.stringify({ input, output, succeeds, model: { contextWindow: main.model?.contextWindow, maxTokens: main.model?.maxTokens }, beforeCompletionUsage, beforeUsage, compactionSettings, stages }));
  }
});

it.each(['auto-success', 'auto-limit', 'manual-trailing', 'manual-overflow'] as const)('uses default retention and the latest usage (%s)', async mode => {
  const nearLimit = mode === 'auto-limit'; const trailing = mode.startsWith('manual'); const overflow = mode === 'manual-overflow';
  const trace = process.env.ISSUE_992_BUDGET_TRACE === '1';
  vi.stubEnv('ISSUE_992_BUDGET_TRACE', '1'); // Capture synthetic fork contexts, not request bodies or headers.
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-auto-budget-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ cacheWarming: 'off' }));
  const events: any[] = []; const requests: { kind: string; max?: number; thinking?: number }[] = [];
  let normalRequests = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const last = body.messages.at(-1);
    const prompt = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map((block: any) => block.text ?? '').join('');
    const kind = prompt.includes('Summarize the topics') ? 'topics'
      : prompt.includes('Describe the goal, progress') ? 'continuation'
        : prompt.includes('Extract explicit user instructions') ? 'instructions' : 'main';
    requests.push({ kind, max: body.max_tokens, thinking: body.thinking?.budget_tokens });
    if (kind === 'topics') return new Response(textSse('Synthetic topic.'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    if (kind !== 'main') return new Response(textSse('Synthetic section.'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    normalRequests++;
    const text = normalRequests === 2 ? 'y'.repeat(nearLimit ? 57_000 : trailing ? 6_000 : 37_200) : 'Synthetic normal answer.';
    const input = normalRequests === 2 ? (nearLimit ? 180_000 : 175_000) : 10;
    const output = normalRequests === 2 ? (nearLimit ? 19_000 : trailing ? 2_000 : 12_400) : 2;
    return new Response(textSse(text, 'end_turn', input, output), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'high', onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect(main.settingsManager.getCompactionSettings(main.model)).toMatchObject({ enabled: true, keepRecentTokens: 20_000, reserveTokens: 16_384 });
  const id = main.sessionId; const file = main.sessionFile; const disposeMain = vi.spyOn(main, 'dispose');
  expect((await conductor.send('Synthetic initial task.')).status).toBe('finished');
  const firstBranch = structuredClone(main.sessionManager.getBranch());
  expect((await conductor.send('x'.repeat(600_000))).status).toBe('finished');
  expect(requests[1]!.max!).toBeGreaterThanOrEqual(nearLimit ? 19_000 : trailing ? 2_000 : 12_400);
  let trailingUsage: ReturnType<AgentSession['getContextUsage']> = undefined;
  if (trailing) {
    expect(main.getContextUsage()?.tokens).toBe(177_000);
    main.sessionManager.appendMessage({ role: 'user', content: 'z'.repeat(overflow ? 750_000 : 65_000), timestamp: Date.now() });
    main.refreshContext();
    trailingUsage = main.getContextUsage();
    expect(trailingUsage?.tokens).toBe(overflow ? 364_500 : 193_250); // Pi uses chars/4 after the latest usage.
    const beforeManual = structuredClone(main.sessionManager.getBranch());
    const result = await main.compact();
    expect(main.sessionManager.getBranch().slice(0, beforeManual.length)).toEqual(beforeManual);
    const saved = main.sessionManager.getBranch().at(-1)!;
    expect(saved.type).toBe('compaction');
    if (overflow) {
      expect(result.summary).toContain('Incomplete checkpoint');
      expect(result.summary).toContain('topics stage failed (request-constraint');
      expect(result.summary).toContain('## Topics\n(unavailable)');
      expect(result.summary).toContain('## Continuation\n(unavailable)');
      expect(saved.type === 'compaction' && saved.firstKeptEntryId).toBe(saved.id);
      expect(result.firstKeptEntryId).toBe(saved.id);
      const retained = main.sessionManager.buildSessionProjection().entries.slice(1).flatMap(entry => entry.messages);
      expect(retained.reduce((sum, message) => sum + estimateTokens(message), 0)).toBe(0);
      expect(events.filter(event => event.type === 'stage').map(event => event.diagnostic.outcome)).toEqual(['request-constraint']);
      expect(events.find(event => event.type === 'stage')?.diagnostic).toMatchObject({ stage: 'topics', request: { maxTokens: 1, thinkingBudgetTokens: 1024 } });
      expect(events.find(event => event.type === 'end')).toMatchObject({ incomplete: { stage: 'topics', outcome: 'request-constraint' } });
      expect(requests.map(request => request.kind)).toEqual(['main', 'main']);
    } else {
      expect(result.summary).not.toContain('Incomplete checkpoint');
      expect(events.filter(event => event.type === 'stage').map(event => event.diagnostic.outcome)).toEqual(['success', 'success', 'success']);
      expect(requests.map(request => request.kind)).toEqual(['main', 'main', 'topics', 'continuation', 'instructions']);
    }
  } else {
    expect(events.filter(event => event.type === 'stage').map(event => event.diagnostic.outcome)).toEqual(['success', 'success', 'success']);
    const compactions = main.sessionManager.getBranch().filter(entry => entry.type === 'compaction');
    expect(compactions).toHaveLength(1);
    const kept = main.sessionManager.getEntry(compactions[0]!.firstKeptEntryId);
    expect(kept?.type === 'message' && kept.message.role).toBe('assistant');
    const keptText = kept?.type === 'message' && kept.message.role === 'assistant' ? kept.message.content.map(block => block.type === 'text' ? block.text : '').join('') : '';
    expect(keptText.length).toBe(nearLimit ? 57_000 : 37_200);
    const suffix = main.sessionManager.buildSessionProjection().entries.slice(1).flatMap(entry => entry.messages);
    expect(suffix.reduce((sum, message) => sum + estimateTokens(message), 0)).toBeLessThan(20_000);
    expect(requests.map(request => request.kind)).toEqual(['main', 'main', 'topics', 'continuation', 'instructions']);
    expect(main.sessionManager.getBranch().slice(0, firstBranch.length)).toEqual(firstBranch);
    expect((await conductor.send('Synthetic post-compaction continuation.')).status).toBe('finished');
  }
  expect(capture.contexts).toHaveLength(overflow ? 1 : 3);
  for (const [index, context] of capture.contexts.entries()) {
    // Selected history invalidates provider usage for the original full prefix.
    const estimate = estimateContextTokens(context);
    expect(estimate.usageTokens).toBe(0);
    expect(events.filter(event => event.type === 'stage')[index]?.diagnostic.estimatedInputTokens).toBe(estimateSharedContextTokens(context));
  }
  const topicPrefix = JSON.stringify(capture.contexts[0]!.messages.slice(0, -1));
  for (const context of capture.contexts.slice(1)) expect(JSON.stringify(context.messages.slice(0, -1))).toBe(topicPrefix);
  expect(topicPrefix).toContain('x'.repeat(1_000));
  if (overflow) expect(topicPrefix).toContain('z'.repeat(1_000));
  else if (trailing) expect(topicPrefix).not.toContain('z'.repeat(1_000));
  expect(events.some(event => event.type === 'start' && event.reason === (trailing ? 'manual' : 'threshold'))).toBe(true);
  expect(main.sessionId).toBe(id); expect(main.sessionFile).toBe(file);
  expect(main.autoCompactionEnabled).toBe(true); expect(disposeMain).not.toHaveBeenCalled();
  expect(main.settingsManager.getCompactionSettings(main.model)).toMatchObject({ enabled: true, keepRecentTokens: 20_000, reserveTokens: 16_384 });
  if (trace) console.log('Synthetic auto budget trace:', JSON.stringify({ mode, trailingUsage, requests, stages: capture.contexts.map((context, index) => {
    const last = context.messages.at(-1)!;
    const prompt = typeof last.content === 'string' ? last.content : last.content.map(block => block.type === 'text' ? block.text : '').join('');
    const line = prompt.split('\n').find(value => value.startsWith('{"logicalPrefixMessages":'));
    return { prefix: estimateContextTokens({ ...context, messages: context.messages.slice(0, -1) }), full: estimateContextTokens(context), logicalPrefixMessages: line && JSON.parse(line).logicalPrefixMessages, diagnostic: events.filter(event => event.type === 'stage')[index]?.diagnostic };
  }) }));
});

it('compacts accumulated ordinary turns while keeping the default recent suffix', async () => {
  const trace = process.env.ISSUE_992_BUDGET_TRACE === '1';
  vi.stubEnv('ISSUE_992_BUDGET_TRACE', '1');
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-many-turns-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ cacheWarming: 'off' }));
  let requests = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    requests++;
    const body = JSON.parse(String(init?.body));
    const last = body.messages.at(-1);
    const prompt = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map((block: any) => block.text ?? '').join('');
    if (prompt.includes('Summarize the topics')) return new Response(textSse('Synthetic accumulated work.'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    return new Response(textSse('Synthetic section.'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'low' });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect(main.settingsManager.getCompactionSettings(main.model)).toMatchObject({ keepRecentTokens: 20_000, reserveTokens: 16_384 });
  expect((await conductor.send('Synthetic initial task.')).status).toBe('finished');
  const manager = main.sessionManager; const timestamp = Date.now(); const turnIds: string[] = [];
  for (let index = 0; index < 40; index++) {
    turnIds.push(manager.appendMessage({ role: 'user', content: `Synthetic-turn-${String(index).padStart(2, '0')}: ${'x'.repeat(4_000)}`, timestamp }));
    manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: `Synthetic-result-${index}: ${'y'.repeat(800)}` }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'stop', timestamp, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  }
  main.refreshContext();
  const beforeBranch = structuredClone(manager.getBranch());
  const beforeProjection = manager.buildSessionProjection();
  const beforeEstimate = beforeProjection.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  const result = await main.compact();
  const cut = beforeBranch.findIndex(entry => entry.id === result.firstKeptEntryId);
  const compressed = turnIds.filter(id => beforeBranch.findIndex(entry => entry.id === id) < cut);
  const retained = turnIds.filter(id => beforeBranch.findIndex(entry => entry.id === id) >= cut);
  expect(compressed.length).toBeGreaterThan(10); expect(retained.length).toBeGreaterThan(10);
  expect(capture.contexts).toHaveLength(3);
  const topicsPrefix = JSON.stringify(capture.contexts[0]!.messages.slice(0, -1));
  const laterPrefix = JSON.stringify(capture.contexts[1]!.messages.slice(0, -1));
  for (const [index, id] of turnIds.entries()) {
    const marker = `Synthetic-turn-${String(index).padStart(2, '0')}:`;
    expect(topicsPrefix.includes(marker)).toBe(compressed.includes(id));
    expect(laterPrefix.includes(marker)).toBe(compressed.includes(id));
  }
  const afterProjection = manager.buildSessionProjection();
  const afterEstimate = afterProjection.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  expect(afterEstimate).toBeLessThan(beforeEstimate * 0.7);
  expect(manager.getBranch().slice(0, beforeBranch.length)).toEqual(beforeBranch);
  expect(result.summary).toContain('Synthetic accumulated work.');
  expect(requests).toBe(4);
  if (trace) console.log('Synthetic accumulated-turn projection:', JSON.stringify({ compressedTurns: compressed.length, retainedTurns: retained.length, beforeEstimate, afterEstimate, topicInput: estimateContextTokens(capture.contexts[0]!).tokens }));
});

it('excludes retained completion, cancellation, and policy change from all stages at the Pi cut', async () => {
  vi.stubEnv('ISSUE_992_BUDGET_TRACE', '1');
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-continuation-cut-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ cacheWarming: 'off' }));
  const kinds: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const last = body.messages.at(-1);
    const prompt = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map((block: any) => block.text ?? '').join('');
    const kind = prompt.includes('Summarize the topics') ? 'topics'
      : prompt.includes('Describe the goal, progress') ? 'continuation'
        : prompt.includes('Extract explicit user instructions') ? 'instructions' : 'main';
    kinds.push(kind);
    const text = kind === 'topics' ? 'Earlier synthetic work.'
      : kind === 'continuation' ? 'A is in progress; B is active; policy A.'
        : kind === 'instructions' ? 'Use policy A; always use --strict and --safety.' : 'A is in progress. B is active. Use policy A.';
    return new Response(textSse(text), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'low' });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect(main.settingsManager.getCompactionSettings(main.model).keepRecentTokens).toBe(20_000);
  expect((await conductor.send('Initial state: A is in progress; B is active; use policy A.')).status).toBe('finished');
  const manager = main.sessionManager;
  const initial = manager.getBranch().find(entry => entry.type === 'message' && entry.message.role === 'user')!;
  manager.appendCompaction('## Topics\n{"topics":[{"text":"Prior topic.","workUnitStartEntryIds":[],"unindexed":true}]}\n\n## Continuation\nPrevious work.\n\n## Explicit Instructions\nAlways use --safety.', initial.id, 100, { readFiles: ['old-read.ts'], modifiedFiles: ['old-edit.ts'] }, true);
  const timestamp = Date.now();
  manager.appendMessage({ role: 'user', content: 'New explicit instruction: always use --strict.', timestamp });
  const retainedStart = manager.appendMessage({ role: 'user', content: 'x'.repeat(90_000), timestamp });
  const changes = manager.appendMessage({ role: 'user', content: 'A completed. Cancel B. Replace policy A with policy B. Cancel --strict.', timestamp });
  const confirmation = manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'A completed. B cancelled. Policy B is current.' }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'stop', timestamp, usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  main.refreshContext();
  const before = structuredClone(manager.getBranch());
  const result = await main.compact();
  expect(result.firstKeptEntryId).toBe(changes);
  expect(before.findIndex(entry => entry.id === changes)).toBeGreaterThan(before.findIndex(entry => entry.id === retainedStart));
  expect(before.findIndex(entry => entry.id === confirmation)).toBeGreaterThan(before.findIndex(entry => entry.id === changes));
  expect(kinds).toEqual(['main', 'topics', 'continuation', 'instructions']);
  expect(capture.contexts).toHaveLength(3);
  const topicPrefix = JSON.stringify(capture.contexts[0]!.messages.slice(0, -1));
  expect(topicPrefix).toContain('always use --strict');
  expect(topicPrefix).toContain('x'.repeat(1_000));
  expect(topicPrefix).toContain('--safety');
  expect(topicPrefix).toContain('Prior topic.'); // Legacy JSON checkpoint is passed through as content.
  expect(topicPrefix).not.toContain('A completed. Cancel B.');
  expect(topicPrefix).not.toContain('Cancel --strict.');
  for (const context of capture.contexts) {
    const prefix = JSON.stringify(context.messages.slice(0, -1));
    expect(prefix).toBe(topicPrefix);
    expect(prefix).not.toContain('A completed. Cancel B.');
    expect(prefix).not.toContain('A completed. B cancelled. Policy B is current.');
  }
  expect(result.summary).toContain('A is in progress; B is active; policy A.');
  expect(result.summary).toContain('Use policy A; always use --strict and --safety.');
  expect(result.summary).not.toContain('B cancelled');
  expect(result.details).toMatchObject({ readFiles: ['old-read.ts'], modifiedFiles: ['old-edit.ts'] });
  const projectionIds = manager.buildSessionProjection().entries.map(entry => entry.sourceEntry.id);
  expect(projectionIds).not.toContain(retainedStart);
  expect(projectionIds).toContain(changes); expect(projectionIds).toContain(confirmation);
});

it('delegates to Pi without work-state stages when disabled', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-compaction-disabled-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  const bodies: any[] = []; const events: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(textSse('Synthetic Pi summary.'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'low', piCompaction: { enabled: false, model: 'missing/model', toolResultTruncateTokens: 32 }, onCompactionEvent: event => events.push(event) });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('Synthetic task.')).status).toBe('finished');
  const untouched = 'NATIVE_ORIGINAL ' + 'real result '.repeat(100);
  main.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'native-call', name: 'fixture', arguments: {} }], api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', stopReason: 'toolUse', timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  main.sessionManager.appendMessage({ role: 'toolResult', toolCallId: 'native-call', toolName: 'fixture', content: [{ type: 'text', text: untouched }], isError: false, timestamp: Date.now() });
  main.sessionManager.appendMessage({ role: 'user', content: 'Synthetic recent work.', timestamp: Date.now() }); main.refreshContext();
  const result = await main.compact();
  expect(result.summary).toContain('Synthetic Pi summary.');
  expect(bodies).toHaveLength(2);
  expect(JSON.stringify(bodies[1])).toContain(untouched);
  expect(JSON.stringify(bodies[1])).not.toContain('Content truncated for compaction');
  expect(events.some(event => event.type === 'stage' || event.type === 'state')).toBe(false);
});

it('keeps a local MCP tool declared and shuts down only the fork connections', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-conductor-fork-mcp-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  setProjectTrust(root, true, { userEnsembleRoot: join(root, 'user') });
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  await writeFile(join(projectDir, 'settings.json'), JSON.stringify({ compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 16_384 }, cacheWarming: 'off' }));
  const counts = join(root, 'mcp-counts'); const server = join(root, 'fixture.cjs');
  await writeFile(server, `
const fs = require('node:fs'); const readline = require('node:readline');
const log = ${JSON.stringify(counts)}; fs.appendFileSync(log, 'start\\n');
process.on('exit', () => fs.appendFileSync(log, 'exit\\n'));
readline.createInterface({ input: process.stdin }).on('line', line => {
  const req = JSON.parse(line); if (req.id === undefined) return;
  const result = req.method === 'initialize' ? { protocolVersion: req.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    : req.method === 'tools/list' ? { tools: [{ name: 'lookup', description: 'Synthetic MCP lookup.', inputSchema: { type: 'object', properties: {} } }] }
    : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
});
`);
  const bodies: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (bodies.length >= 4) throw new Error('Unexpected request');
    bodies.push(JSON.parse(String(init?.body)));
    const text = bodies.length === 1 ? 'Synthetic initial answer.' : bodies.length === 2
      ? JSON.stringify({ topics: [{ text: 'Synthetic topic.', workUnitStartEntryIds: [], unindexed: true }], cutContinuation: 'Earlier continuation.', activeInstructions: 'Earlier instructions.' }) : 'Synthetic section.';
    return new Response(textSse(text), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Synthetic conductor instruction.', reasoning: 'low', operatorPiMcpMode: 'direct', mcpServers: { fixture: { type: 'stdio', command: process.execPath, args: [server] } } });
  const main = (conductor as unknown as { session: AgentSession }).session;
  expect((await conductor.send('Synthetic task.')).status).toBe('finished');
  expect(bodies[0].tools.some((tool: any) => tool.name === 'mcp__fixture__lookup')).toBe(true);
  main.sessionManager.appendMessage({ role: 'user', content: 'Synthetic recent work.', timestamp: Date.now() }); main.refreshContext();
  const active = main.getActiveToolNames();
  await main.compact();
  expect(bodies).toHaveLength(4);
  for (const body of bodies.slice(1)) expect(body.tools).toEqual(bodies[0].tools);
  expect(main.getActiveToolNames()).toEqual(active);
  await vi.waitFor(async () => {
    const lines = (await readFile(counts, 'utf8')).trim().split('\n');
    expect(lines.filter(line => line === 'start')).toHaveLength(2);
    expect(lines.filter(line => line === 'exit')).toHaveLength(1);
  });
  await conductor.close(); conductor = undefined;
  await vi.waitFor(async () => expect((await readFile(counts, 'utf8')).trim().split('\n').filter(line => line === 'exit')).toHaveLength(2));
});
