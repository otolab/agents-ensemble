// Issue #992: opt-in, five-request maximum production-extension probe.
// Normal CI uses only the stub provider; real communication requires both live guards.
import * as fs from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { estimateTokens, type AgentSession } from '@earendil-works/pi-coding-agent';
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import { afterEach, expect, it, vi } from 'vitest';

const probe = vi.hoisted(() => ({ wrap: undefined as undefined | ((session: AgentSession) => void) }));
vi.mock('@earendil-works/pi-coding-agent', async importOriginal => {
  const actual = await importOriginal<typeof import('@earendil-works/pi-coding-agent')>();
  return { ...actual, createAgentSession: async (options?: Parameters<typeof actual.createAgentSession>[0]) => {
    const created = await actual.createAgentSession(options);
    if (options?.sessionManager && !options.sessionManager.isPersisted()) probe.wrap?.(created.session);
    return created;
  } };
});
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { compileConductorSystemPrompt } from '../../src/prompt/compile-system-prompt.js';
import { loadEnsembleConfig } from '../../src/config/load-ensemble-config.js';
import { resolveConductorReasoning } from '../../src/conductor/resolve-conductor-reasoning.js';

// Never let proper-lockfile remove an auth lock this probe does not own.
function protectAuthLock(auth: string): () => void {
  const sdk = fs.realpathSync(new URL('../../node_modules/@earendil-works/pi-coding-agent/package.json', import.meta.url));
  const lockfile = createRequire(sdk)('proper-lockfile');
  const originalAsync = lockfile.lock; const originalSync = lockfile.lockSync;
  const matches = (path: string) => { try { return fs.realpathSync(path) === auth; } catch { return false; } };
  const guarded = (state: { owned: boolean }) => ({ ...fs,
    mkdir: (path: any, callback: any) => fs.mkdir(path, error => { if (!error) state.owned = true; callback(error); }),
    mkdirSync: (path: any) => { const result = fs.mkdirSync(path); state.owned = true; return result; },
    rmdir: (path: any, callback: any) => state.owned ? fs.rmdir(path, callback) : callback(Object.assign(new Error('auth lock exists'), { code: 'ELOCKED' })),
    rmdirSync: (path: any) => { if (!state.owned) throw Object.assign(new Error('auth lock exists'), { code: 'ELOCKED' }); return fs.rmdirSync(path); },
  });
  lockfile.lock = async (path: string, options: any) => matches(path) ? originalAsync(path, { ...options, fs: guarded({ owned: false }) }) : originalAsync(path, options);
  lockfile.lockSync = (path: string, options: any) => matches(path) ? originalSync(path, { ...options, fs: guarded({ owned: false }) }) : originalSync(path, options);
  return () => { lockfile.lock = originalAsync; lockfile.lockSync = originalSync; };
}

const labels = ['main1', 'main2', 'topics', 'continuation', 'instructions'] as const;
const caps = [512, 512, 8192, 4096, 4096];
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
function sse(text: string) {
  const item = { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
  const events = [
    { type: 'response.created', response: { id: 'response_fixture' } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'response_fixture', status: 'completed', output: [item], usage: { input_tokens: 2000, output_tokens: 20, total_tokens: 2020, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ];
  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
}

let root = ''; let conductor: PiConductorAgent | undefined; let restoreLock = () => {};
afterEach(async () => {
  await conductor?.close(); conductor = undefined; probe.wrap = undefined;
  restoreLock(); restoreLock = () => {};
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

async function runProbe(mode: 'offline' | 'live', mutation?: 'cap' | 'usage' | 'extra' | 'topics-cap' | 'topics-usage') {
  const live = mode === 'live';
  if (live && (process.env.ISSUE_992_PRODUCTION_LIVE !== '1' || process.env.ISSUE_992_PRODUCTION_APPROVED !== '1')) throw new Error('live approval guard');
  const expectedThinking = live ? process.env.ISSUE_992_EXPECT_THINKING : 'medium';
  if (!expectedThinking || !['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(expectedThinking)) throw new Error('expected thinking guard');
  if (process.env.CONDUCTOR_REASONING) throw new Error('reasoning override guard');
  root = await mkdtemp(join(tmpdir(), 'issue-992-production-probe-'));
  const sessionDir = join(root, 'sessions'); const projectDir = join(root, 'project'); const fakeAgent = join(root, 'agent');
  await Promise.all([mkdir(sessionDir), mkdir(projectDir), mkdir(fakeAgent)]);
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  const configPath = live ? '/Users/naoto.kato/.ensemble/config.yaml' : join(root, 'ensemble.yaml');
  if (!live) await writeFile(configPath, 'conductor:\n  reasoning: medium\n');
  const config = await loadEnsembleConfig(root, { configPath, writeStderr: () => {} });
  const reasoning = resolveConductorReasoning(undefined, { config, env: process.env });
  if (reasoning !== expectedThinking) throw new Error('resolved configured reasoning guard');
  const agentDir = live ? process.env.PI_CODING_AGENT_DIR : fakeAgent;
  if (!agentDir || (live && (!isAbsolute(agentDir) || agentDir !== '/Users/naoto.kato/.ensemble/pi'))) throw new Error('agent root guard');
  if (!live) {
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { 'litellm-local': { api: 'openai-responses', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only', models: [{ id: 'gpt-6-luna', name: 'fixture', reasoning: true, input: ['text'], contextWindow: 922000, maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 30000, modelOverrides: { 'litellm-local/gpt-6-luna': { reserveTokens: 700000 } } } }));
  } else {
    const auth = fs.realpathSync(join(agentDir, 'auth.json'));
    if (fs.existsSync(`${auth}.lock`)) throw new Error('auth lock exists');
    restoreLock = protectAuthLock(auth);
    const output = process.env.ISSUE_992_PROBE_OUTPUT;
    if (!output || !isAbsolute(output) || fs.existsSync(output) || !fs.statSync(join(output, '..')).isDirectory()) throw new Error('output path guard');
  }
  const models = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8'));
  const endpoint = new URL(models.providers['litellm-local'].baseUrl);
  if (endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(endpoint.hostname)) throw new Error('endpoint guard');
  let attempts = 0; let current: typeof labels[number] | undefined;
  let topicsIds: string[] = []; let mainCacheKey: string | undefined;
  let lastNormalInput: unknown[] | undefined; let lastNormalTools: string | undefined;
  const requestFacts = new Map<string, Record<string, unknown>>();
  const metrics: Array<Record<string, unknown>> = []; const raw = globalThis.fetch;
  const wrap = (session: AgentSession, normal: boolean) => {
    const original = session.agent.streamFunction;
    session.agent.streamFunction = (model, context, options) => {
      const label = current; const index = labels.indexOf(label!);
      if (index < 0 || index !== attempts || normal !== (index < 2)) throw new Error('stream order guard');
      const estimate = estimateContextTokens(context).tokens;
      if (!Number.isFinite(estimate) || estimate > 60000) throw new Error('input estimate guard');
      if (label === 'topics') {
        const last = context.messages.at(-1)!;
        const text = typeof last.content === 'string' ? last.content : last.content.map(item => item.type === 'text' ? item.text : '').join('');
        const line = text.split('\n').find(value => value.startsWith('{"version":1,'));
        if (line) topicsIds = JSON.parse(line).newlySummarizedWorkUnitStartEntryIds;
      }
      const previous = options?.onProviderStreamEvent;
      const started = Date.now();
      return original(model, context, {
        ...options,
        ...(normal ? { maxTokens: 512, maxRetries: 0, disableContinuation: true } : {}),
        onProviderStreamEvent: async (event: any, selectedModel) => {
          await previous?.(event, selectedModel);
          if (event?.type !== 'response.completed') return;
          const usage = event.response?.usage;
          const input = number(usage?.input_tokens); const output = number(usage?.output_tokens);
          const cached = number(usage?.input_tokens_details?.cached_tokens);
          const cacheWrite = number(usage?.input_tokens_details?.cache_write_tokens);
          if (input === undefined || output === undefined || cached === undefined || input > 60000 || output > caps[index]! || mutation === 'usage' || (mutation === 'topics-usage' && index === 2)) throw new Error('provider usage guard');
          const reasoning = number(usage?.output_tokens_details?.reasoning_tokens);
          metrics.push({ label, estimatedInput: estimate, input, output, cacheRead: cached, ...(cacheWrite === undefined ? {} : { cacheWrite }), ...(reasoning === undefined ? {} : { reasoning }), elapsedMs: Date.now() - started, ...requestFacts.get(label!) });
        },
      });
    };
  };
  probe.wrap = session => wrap(session, false);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const index = attempts;
    if (!current || labels[index] !== current || index >= 5 || url.origin !== endpoint.origin || url.pathname !== `${endpoint.pathname.replace(/\/$/, '')}/responses`) throw new Error('network order guard');
    if (typeof init?.body !== 'string' || Buffer.byteLength(init.body) > 650000) throw new Error('body guard');
    const body = JSON.parse(init.body);
    const cap = number(body.max_output_tokens);
    if (body.model !== 'gpt-6-luna' || body.store !== false || cap === undefined || cap > caps[index]! || mutation === 'cap' || (mutation === 'topics-cap' && index === 2) || body.reasoning?.effort !== (expectedThinking === 'off' ? 'none' : expectedThinking)) throw new Error('payload guard');
    if (typeof body.prompt_cache_key !== 'string' || !body.prompt_cache_key) throw new Error('cache key guard');
    if (index === 1) { mainCacheKey = body.prompt_cache_key; lastNormalInput = body.input; lastNormalTools = JSON.stringify(body.tools); }
    if (index >= 2 && body.prompt_cache_key !== mainCacheKey) throw new Error('fork cache key guard');
    if (index >= 2 && JSON.stringify(body.tools) !== lastNormalTools) throw new Error('fork tool declaration guard');
    requestFacts.set(current, { outputLimit: cap, bytes: Buffer.byteLength(init.body), ...(index >= 2 ? { sameCacheKey: true, prefixMatchesMain2: Array.isArray(body.input) && Array.isArray(lastNormalInput) && JSON.stringify(body.input.slice(0, lastNormalInput.length)) === JSON.stringify(lastNormalInput), toolsMatchMain2: JSON.stringify(body.tools) === lastNormalTools } : {}) });
    attempts++;
    if (live) {
      const timeout = AbortSignal.timeout(45_000);
      const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      const response = await raw(input, { ...init, signal });
      if (!response.ok) throw new Error('provider HTTP guard');
      return response;
    }
    const text = index === 2 ? JSON.stringify({ topics: [{ text: 'Synthetic decision A.', workUnitStartEntryIds: topicsIds, ...(topicsIds.length ? {} : { unindexed: true }) }], cutContinuation: 'Synthetic earlier work.', activeInstructions: 'Use --strict.' }) : index === 3 ? 'Synthetic next step.' : index === 4 ? 'Use --strict.' : 'Synthetic acknowledged.';
    if (mutation === 'extra' && index === 0) attempts = 5;
    return new Response(sse(text), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  const events: any[] = [];
  const systemPrompt = compileConductorSystemPrompt({ issueUrl: 'https://github.com/synthetic/probe/issues/1', profile: { workers: [{ name: 'implementer', kind: 'implementer' }, { name: 'reviewer', kind: 'reviewer' }], agents: { conductor: {}, implementer: {}, reviewer: {} }, materials: [] } });
  // Keep the offline fixture's stage requests within the probe's existing safety guards.
  // The separately approved live probe retains its original configuration and guards.
  conductor = await PiConductorAgent.create({ cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'litellm-local/gpt-6-luna', reasoning, ...(live ? {} : { apiKey: 'fixture-only', piCompaction: { stageMaxTokens: { topics: caps[2]!, continuation: caps[3]!, instructions: caps[4]! } } }), systemPrompt, onCompactionEvent: event => {
    events.push(event);
    if (event.type === 'stage' && event.diagnostic.outcome === 'success') current = event.diagnostic.stage === 'topics' ? 'continuation' : event.diagnostic.stage === 'continuation' ? 'instructions' : undefined;
  } });
  const main = (conductor as unknown as { session: AgentSession }).session;
  if (main.model?.provider !== 'litellm-local' || main.model.id !== 'gpt-6-luna' || main.thinkingLevel !== expectedThinking) throw new Error('resolved model or thinking guard');
  main.settingsManager.setCacheWarmingMode('off'); main.setAutoRetryEnabled(false); main.settingsManager.setRetryEnabled(false);
  if (main.settingsManager.getCacheWarmingMode() !== 'off' || main.autoRetryEnabled) throw new Error('warming or retry guard');
  main.agent.beforeToolCall = async () => { main.agent.abort(); return { block: true, reason: 'Probe forbids tool execution.' }; };
  wrap(main, true);
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const timestampBase = Date.now() - 10_000;
  for (let index = 0; index < 40; index++) {
    const timestamp = timestampBase + index * 4;
    const instruction = index === 4 ? 'Decision A: use the blue design. User instruction: use --safety.'
      : index === 8 ? 'Replace --safety with --strict.'
        : index === 32 ? 'Cancel --strict; use --review instead.'
          : index === 35 ? 'Decision A is implemented; the next step is review.' : 'Synthetic work item.';
    main.sessionManager.appendMessage({ role: 'user', content: `Synthetic work ${index}: ${instruction} ${'x'.repeat(4000)}`, timestamp });
    if (index === 5) {
      main.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'synthetic-work-start', name: 'report_session_state', arguments: { statusLine: 'synthetic decision A', workUnitStart: true } }], api: 'openai-responses', provider: 'litellm-local', model: 'gpt-6-luna', stopReason: 'toolUse', timestamp: timestamp + 1, usage });
      main.sessionManager.appendMessage({ role: 'toolResult', toolCallId: 'synthetic-work-start', toolName: 'report_session_state', content: [{ type: 'text', text: 'Synthetic work unit recorded.' }], isError: false, timestamp: timestamp + 2 });
    }
    main.sessionManager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: `Synthetic progress ${index}: ${'y'.repeat(800)}` }], api: 'openai-responses', provider: 'litellm-local', model: 'gpt-6-luna', stopReason: 'stop', timestamp: timestamp + 3, usage });
  }
  main.refreshContext();
  const compaction = main.settingsManager.getCompactionSettings(main.model);
  if ((main.getContextUsage()?.tokens ?? Infinity) >= main.model.contextWindow - compaction.reserveTokens) throw new Error('auto compaction threshold guard');
  for (const [index, prompt] of ['Acknowledge synthetic work. No tools.', 'Continue synthetic work; current next step is review. No tools.'].entries()) {
    current = labels[index]!;
    const result = await conductor.send(prompt);
    const lastAssistant = main.state.messages.findLast(message => message.role === 'assistant');
    if (result.status !== 'finished' || lastAssistant?.stopReason !== 'stop' || attempts !== index + 1 || metrics.length !== index + 1) throw new Error('normal response guard');
  }
  const beforeProjection = main.sessionManager.buildSessionProjection().messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  current = 'topics';
  // The stage callback advances the guard before the next request.
  events.length = 0;
  const result = await main.compact();
  if (attempts !== 5 || metrics.length !== 5 || events.filter(event => event.type === 'stage' && event.diagnostic.outcome === 'success').length !== 3) throw new Error('compaction response guard');
  const afterProjection = main.sessionManager.buildSessionProjection().messages.reduce((sum, message) => sum + estimateTokens(message), 0);
  if (live) await writeFile(process.env.ISSUE_992_PROBE_OUTPUT!, result.summary, { flag: 'wx', mode: 0o600 });
  return { attempts, metrics, thinking: main.thinkingLevel, compaction, beforeProjection, afterProjection, topicsIds, summary: result.summary };
}

it('runs the actual production extension through five guarded stub requests', async () => {
  const result = await runProbe('offline');
  expect(result.attempts).toBe(5);
  expect(result.metrics.map(item => item.label)).toEqual(labels);
  expect(result.metrics.map(item => item.outputLimit)).toEqual(caps);
  expect(result.metrics.slice(2).every(item => item.toolsMatchMain2 === true && item.sameCacheKey === true)).toBe(true);
  expect(result.thinking).toBe('medium');
  expect(result.topicsIds).toHaveLength(1);
  expect(result.afterProjection).toBeLessThan(result.beforeProjection);
  expect(result.summary).toContain('Synthetic decision A.');
  expect(result.summary).toContain('## Continuation\nSynthetic next step.');
  expect(result.summary).toContain('## Explicit Instructions\nUse --strict.');
  expect(result.summary).not.toContain('Incomplete checkpoint');
});

it.each([
  { mutation: 'cap', fetches: 1 }, { mutation: 'usage', fetches: 1 }, { mutation: 'extra', fetches: 1 },
  { mutation: 'topics-cap', fetches: 3 }, { mutation: 'topics-usage', fetches: 3 },
] as const)('stops before later requests on the $mutation guard', async ({ mutation, fetches }) => {
  await expect(runProbe('offline', mutation)).rejects.toThrow();
  expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(fetches);
});

it.skipIf(process.env.ISSUE_992_PRODUCTION_LIVE !== '1' || process.env.ISSUE_992_PRODUCTION_APPROVED !== '1')('runs the separately approved production-extension measurement', async () => {
  try {
    const result = await runProbe('live');
    console.log('ISSUE_992_PRODUCTION_RESULT', JSON.stringify({ attempts: result.attempts, thinking: result.thinking, compaction: result.compaction, beforeProjection: result.beforeProjection, afterProjection: result.afterProjection, metrics: result.metrics }));
  } catch {
    throw new Error('Production probe stopped; inspect local conditions without publishing input or credentials.');
  }
}, 300_000);
