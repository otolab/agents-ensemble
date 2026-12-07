// Issue #992: bounded, explicitly enabled Runtime.fork cache measurement.
// All session data is synthetic; credentials are used only by Pi's normal runtime.
import * as fs from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
  ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type AgentSessionRuntime, type CreateAgentSessionRuntimeFactory,
} from '@earendil-works/pi-coding-agent';

// Do not let proper-lockfile remove a pre-existing stale auth lock. Only locks
// acquired by this process can be released; no on-disk SDK files are changed.
function protectAuthLock(auth: string): () => void {
  const sdk = fs.realpathSync(new URL('../../node_modules/@earendil-works/pi-coding-agent/package.json', import.meta.url));
  const lockfile = createRequire(sdk)('proper-lockfile');
  const originalAsync = lockfile.lock;
  const originalSync = lockfile.lockSync;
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

type Usage = { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null };
type Metric = Usage & { label: string; elapsedMs: number; http: number | null; finish: string; bytes: number | null };
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const stop = (value: unknown) => ['stop', 'error', 'length', 'toolUse', 'aborted'].includes(String(value)) ? String(value) : 'unknown';
function category(error: unknown): string {
  const value = error instanceof Error ? `${error.name} ${error.message}` : typeof error === 'string' ? error : '';
  if (/EACCES|EPERM|permission|operation not permitted/i.test(value)) return 'permission';
  if (/ELOCKED|auth lock exists/i.test(value)) return 'auth-lock';
  if (/auth|credential|api key/i.test(value)) return 'auth';
  if (/usage/i.test(value)) return 'usage';
  if (/guard|limit|unexpected/i.test(value)) return 'guard';
  if (/abort/i.test(value)) return 'aborted';
  return 'other';
}
function fixtureSse(missing: boolean) {
  const item = { id: 'msg_synthetic', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Synthetic response.', annotations: [] }] };
  const usage = { input_tokens: 2500, output_tokens: 5, total_tokens: 2505, input_tokens_details: missing ? {} : { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
  const events = [
    { type: 'response.created', response: { id: 'resp_synthetic' } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_synthetic', status: 'completed', output: [item], usage } },
  ];
  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
}

let root = '';
let runtime: AgentSessionRuntime | undefined;
let restoreLock = () => {};
afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
  restoreLock(); restoreLock = () => {};
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

async function runProbe(mode: 'offline' | 'missing' | 'live', useMainCacheKey = false, captureDir?: string) {
  const live = mode === 'live';
  const result: { attempts: number; metrics: Metric[]; outcome: string; forkVerified: boolean; prefixMatches: boolean | null; toolsMatch: boolean | null; sameCacheKey: boolean | null; sameAffinity: boolean | null; affinityMatchesSession: boolean | null; settingsMatch: boolean | null; keyOnlyChanged: boolean | null; keyMatchedBeforeOverride: boolean | null; normalHasContinuation: boolean | null; forkHasContinuation: boolean | null } = {
    attempts: 0, metrics: [], outcome: 'setup', forkVerified: false, prefixMatches: null, toolsMatch: null, sameCacheKey: null, sameAffinity: null, affinityMatchesSession: null, settingsMatch: null, keyOnlyChanged: null, keyMatchedBeforeOverride: null, normalHasContinuation: null, forkHasContinuation: null,
  };
  let current: { label: string; expectedSessionId: string; originalPayload?: any; body?: any; raw?: any; http: number | null; bytes: number | null; affinity: string | null } | undefined;
  let lastNormal: { body: any; affinity: string | null } | undefined;
  const originalFetch = globalThis.fetch;
  try {
    if (live && useMainCacheKey && !captureDir) throw new Error('capture directory guard');
    if (captureDir) {
      if (!useMainCacheKey || !isAbsolute(captureDir) || !fs.statSync(captureDir).isDirectory()) throw new Error('capture directory guard');
      if (['main1', 'main2', 'fork'].some(label => fs.existsSync(join(captureDir, `${label}.json`)))) throw new Error('capture files guard');
    }
    root = await mkdtemp(join(tmpdir(), 'issue-992-runtime-live-'));
    const sessionDir = join(root, 'sessions');
    await mkdir(sessionDir);
    const agentDir = live ? process.env.PI_CODING_AGENT_DIR : join(root, 'agent');
    if (!agentDir) throw new Error('missing agent directory');
    if (!live) await mkdir(agentDir);
    vi.stubEnv('PI_CACHE_RETENTION', 'short');
    let endpoint: URL;
    if (live) {
      const auth = fs.realpathSync(join(agentDir, 'auth.json'));
      if (fs.existsSync(`${auth}.lock`)) throw Object.assign(new Error('auth lock exists'), { code: 'ELOCKED' });
      restoreLock = protectAuthLock(auth);
      const models = JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8'));
      endpoint = new URL(models.providers['litellm-local'].baseUrl);
      if (endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(endpoint.hostname)) throw new Error('endpoint guard');
    } else endpoint = new URL('http://127.0.0.1:1/v1');
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const expectedPath = `${endpoint.pathname.replace(/\/$/, '')}/responses`;
      if (url.origin !== endpoint.origin || url.pathname !== expectedPath || !current || result.attempts >= 3) throw new Error('network guard');
      if (typeof init?.body !== 'string') throw new Error('body guard');
      const body = JSON.parse(init.body);
      const bytes = Buffer.byteLength(init.body, 'utf8');
      if (body.model !== 'gpt-6-luna' || body.store !== false || bytes > 28_000 || body.max_output_tokens !== 512 || body.reasoning?.effort !== 'none' || body.tool_choice !== 'none') throw new Error('payload guard');
      const affinity = new Headers(init.headers).get('x-client-request-id');
      if (useMainCacheKey && current.label === 'fork') {
        const before = current.originalPayload;
        const key = lastNormal?.body?.prompt_cache_key;
        const withoutKey = (value: any) => { const { prompt_cache_key: _key, ...rest } = value; return rest; };
        const settings = ['model', 'store', 'reasoning', 'max_output_tokens', 'tool_choice', 'prompt_cache_retention', 'prompt_cache_options'];
        if (!before || typeof key !== 'string' || !key || before.prompt_cache_key === key || body.prompt_cache_key !== key ||
            JSON.stringify(withoutKey(before)) !== JSON.stringify(withoutKey(body)) ||
            JSON.stringify(body.input?.slice(0, lastNormal!.body.input?.length)) !== JSON.stringify(lastNormal!.body.input) ||
            JSON.stringify(body.tools) !== JSON.stringify(lastNormal!.body.tools) ||
            !settings.every(name => JSON.stringify(body[name]) === JSON.stringify(lastNormal!.body[name])) ||
            !affinity || affinity !== current.expectedSessionId || !lastNormal!.affinity || affinity === lastNormal!.affinity) {
          throw new Error('fork comparison guard');
        }
      }
      current.body = body;
      current.bytes = bytes;
      current.affinity = affinity;
      result.attempts++;
      const response = live ? await originalFetch(input, init) : new Response(fixtureSse(mode === 'missing'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      current.http = response.status;
      if (captureDir) {
        // Save only the actual synthetic request body, never headers. Exclusive
        // creation prevents accidental overwrites and a write failure stops the run.
        await writeFile(join(captureDir, `${current.label}.json`), init.body, { flag: 'wx', mode: 0o600 });
      }
      return response;
    }));
    const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: live ? join(agentDir, 'models.json') : null, modelsStorePath: join(root, 'models-store.json'), allowModelNetwork: false, refreshOnCreate: false });
    if (!live) modelRuntime.registerProvider('litellm-local', { api: 'openai-responses', baseUrl: endpoint.href, apiKey: 'fixture-only', authHeader: true, models: [{ id: 'gpt-6-luna', name: 'Fixture', input: ['text'], reasoning: true, contextWindow: 100_000, maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
    const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: 'off', retry: { enabled: false } });
    const factory: CreateAgentSessionRuntimeFactory = async ({ cwd, agentDir: dir, sessionManager, sessionStartEvent }) => {
      const services = await createAgentSessionServices({ cwd, agentDir: dir, modelRuntime, settingsManager, resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: 'You are a test assistant. Follow the synthetic task and respond briefly. Do not use tools.' } });
      const model = modelRuntime.getModel('litellm-local', 'gpt-6-luna');
      if (!model || model.api !== 'openai-responses') throw new Error('model guard');
      const created = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, thinkingLevel: 'off', tools: ['read'] });
      return { ...created, services, diagnostics: services.diagnostics };
    };
    runtime = await createAgentSessionRuntime(factory, { cwd: root, agentDir, sessionManager: SessionManager.create(root, sessionDir) });
    async function send(session: AgentSession, label: string, prompt: string) {
      await session.bindExtensions({});
      session.setAutoRetryEnabled(false);
      session.agent.beforeToolCall = async () => { session.agent.abort(); return { block: true, reason: 'Synthetic probe does not allow tools.' }; };
      const stream = session.agent.streamFunction;
      let responsePromise: Promise<any> | undefined;
      const active = { label, expectedSessionId: session.sessionId, http: null as number | null, bytes: null as number | null, affinity: null as string | null, body: undefined as any, originalPayload: undefined as any, raw: undefined as any };
      current = active;
      const start = Date.now();
      session.agent.streamFunction = async (model, context, options) => {
        if (responsePromise) throw new Error('extra stream guard');
        const previous = options?.onProviderStreamEvent;
        const previousPayload = options?.onPayload;
        const resultStream = await stream(model, context, { ...options, maxTokens: 512, maxRetries: 0, reasoning: undefined, toolChoice: 'none', cacheRetention: 'short',
          ...(label === 'fork' && useMainCacheKey ? { onPayload: async (payload: unknown, m: typeof model) => {
            const replacement = await previousPayload?.(payload, m);
            const finalPayload = replacement === undefined ? payload : replacement;
            const key = lastNormal?.body?.prompt_cache_key;
            if (!finalPayload || typeof finalPayload !== 'object' || Array.isArray(finalPayload) || typeof key !== 'string' || !key) throw new Error('cache key guard');
            active.originalPayload = structuredClone(finalPayload);
            return { ...finalPayload, prompt_cache_key: key };
          } } : {}),
          onProviderStreamEvent: async (event: any, m) => {
          if (['response.completed', 'response.incomplete', 'response.failed'].includes(event?.type) && event.response?.usage) active.raw = event.response.usage;
          await previous?.(event, m);
        } });
        responsePromise = resultStream.result();
        return resultStream;
      };
      try {
        await session.prompt(prompt);
        const response = await responsePromise;
        const u = active.raw;
        const metric: Metric = { label, http: active.http, elapsedMs: Date.now() - start, finish: stop(response?.stopReason), bytes: active.bytes,
          input: count(u?.input_tokens), output: count(u?.output_tokens), cacheRead: count(u?.input_tokens_details?.cached_tokens), cacheWrite: count(u?.input_tokens_details?.cache_write_tokens) };
        result.metrics.push(metric);
        if (metric.finish === 'error') {
          const reason = category(response?.errorMessage);
          if (reason === 'permission') throw new Error('permission denied');
          if (reason === 'auth' || reason === 'auth-lock') throw new Error('auth failure');
        }
        if (metric.http !== 200 || metric.finish !== 'stop' || !active.body) throw new Error('response guard');
        if (metric.input === null || metric.output === null || metric.cacheRead === null) throw new Error('missing usage');
        if (metric.input > 30_000 || metric.output > 512) throw new Error('usage limit');
        if (label === 'main2') lastNormal = { body: active.body, affinity: active.affinity };
        if (label === 'fork') {
          if (!lastNormal) throw new Error('baseline guard');
          result.prefixMatches = JSON.stringify(active.body.input?.slice(0, lastNormal.body.input?.length)) === JSON.stringify(lastNormal.body.input);
          result.toolsMatch = JSON.stringify(active.body.tools) === JSON.stringify(lastNormal.body.tools);
          result.sameCacheKey = active.body.prompt_cache_key === lastNormal.body.prompt_cache_key;
          result.sameAffinity = active.affinity === lastNormal.affinity;
          result.affinityMatchesSession = !!active.affinity && active.affinity === session.sessionId;
          const settings = ['model', 'store', 'reasoning', 'max_output_tokens', 'tool_choice', 'prompt_cache_retention', 'prompt_cache_options'];
          result.settingsMatch = settings.every(key => JSON.stringify(active.body[key]) === JSON.stringify(lastNormal!.body[key]));
          if (useMainCacheKey) {
            const withoutCacheKey = (body: any) => { const { prompt_cache_key: _key, ...rest } = body; return rest; };
            if (!active.originalPayload) throw new Error('payload callback guard');
            result.keyMatchedBeforeOverride = active.originalPayload.prompt_cache_key === lastNormal.body.prompt_cache_key;
            result.keyOnlyChanged = JSON.stringify(withoutCacheKey(active.body)) === JSON.stringify(withoutCacheKey(active.originalPayload));
          }
          result.normalHasContinuation = lastNormal.body.previous_response_id !== undefined;
          result.forkHasContinuation = active.body.previous_response_id !== undefined;
        }
      } catch (error) {
        if (!result.metrics.some(metric => metric.label === label)) {
          const u = active.raw;
          result.metrics.push({ label, http: active.http, elapsedMs: Date.now() - start, finish: 'unknown', bytes: active.bytes,
            input: count(u?.input_tokens), output: count(u?.output_tokens), cacheRead: count(u?.input_tokens_details?.cached_tokens), cacheWrite: count(u?.input_tokens_details?.cache_write_tokens) });
        }
        throw error;
      } finally {
        session.agent.streamFunction = stream;
        current = undefined;
      }
    }
    const source = runtime.session;
    const synthetic = Array.from({ length: 180 }, (_, i) => `Item ${i}: synthetic work note alpha beta gamma delta.`).join('\n');
    await send(source, 'main1', `Synthetic task data:\n${synthetic}\nGive a short acknowledgment.`);
    await send(source, 'main2', 'Continue the synthetic task. Give a short progress update.');
    const leaf = source.sessionManager.getLeafId();
    if (!leaf) throw new Error('leaf guard');
    const branch = JSON.stringify(source.sessionManager.getBranch());
    const oldId = source.sessionId;
    const fork = await runtime.fork(leaf, { position: 'at' });
    const cloned = runtime.session;
    result.forkVerified = !fork.cancelled && cloned !== source && cloned.sessionId !== oldId && JSON.stringify(cloned.sessionManager.getBranch()) === branch;
    if (!result.forkVerified) throw new Error('fork guard');
    await send(cloned, 'fork', 'Summarize the synthetic work briefly, without using tools.');
    result.outcome = 'completed';
  } catch (error) {
    result.outcome = category(error);
  }
  return result;
}

it('checks the three-request guard with a stub provider', async () => {
  const result = await runProbe('offline');
  expect(result.outcome).toBe('completed');
  expect(result.attempts).toBe(3);
  expect(result.forkVerified).toBe(true);
  expect(result.prefixMatches).toBe(true);
  expect(result.toolsMatch).toBe(true);
  expect(result.sameCacheKey).toBe(false);
  expect(result.metrics.map(metric => metric.cacheRead)).toEqual([0, 0, 0]);
});

it('overrides only the cloned request cache key while preserving the fork session and affinity', async () => {
  const result = await runProbe('offline', true);
  expect(result.outcome).toBe('completed');
  expect(result.attempts).toBe(3);
  expect(result.forkVerified).toBe(true);
  expect(result.prefixMatches).toBe(true);
  expect(result.toolsMatch).toBe(true);
  expect(result.settingsMatch).toBe(true);
  expect(result.keyMatchedBeforeOverride).toBe(false);
  expect(result.keyOnlyChanged).toBe(true);
  expect(result.sameCacheKey).toBe(true);
  expect(result.sameAffinity).toBe(false);
  expect(result.affinityMatchesSession).toBe(true);
  expect(result.normalHasContinuation).toBe(false);
  expect(result.forkHasContinuation).toBe(false);
});

it('saves the three exact synthetic request bodies without headers', async () => {
  const captureDir = await mkdtemp(join(tmpdir(), 'issue-992-body-fixture-'));
  try {
    const result = await runProbe('offline', true, captureDir);
    expect(result.outcome).toBe('completed');
    const [main1, main2, fork] = await Promise.all(['main1', 'main2', 'fork'].map(label => readFile(join(captureDir, `${label}.json`), 'utf8')));
    for (const body of [main1!, main2!, fork!]) {
      expect(body).not.toContain('fixture-only');
      expect(JSON.parse(body).model).toBe('gpt-6-luna');
    }
    expect(JSON.parse(fork!).prompt_cache_key).toBe(JSON.parse(main2!).prompt_cache_key);
    expect(result.forkVerified).toBe(true);
    expect(result.sameAffinity).toBe(false);
  } finally {
    await rm(captureDir, { recursive: true, force: true });
  }
});

it('refuses to overwrite existing captured bodies before sending', async () => {
  const captureDir = await mkdtemp(join(tmpdir(), 'issue-992-body-existing-'));
  try {
    await writeFile(join(captureDir, 'main1.json'), 'existing');
    const result = await runProbe('offline', true, captureDir);
    expect(result.outcome).toBe('guard');
    expect(result.attempts).toBe(0);
    expect(await readFile(join(captureDir, 'main1.json'), 'utf8')).toBe('existing');
  } finally {
    await rm(captureDir, { recursive: true, force: true });
  }
});

it('stops before later requests when cache usage is missing', async () => {
  const result = await runProbe('missing');
  expect(result.outcome).toBe('usage');
  expect(result.attempts).toBe(1);
  expect(result.metrics[0]?.cacheRead).toBeNull();
});

it.skipIf(process.env.ISSUE_992_RUNTIME_LIVE !== '1' || process.env.ISSUE_992_MAIN_CACHE_KEY === '1')('performs the separately approved bounded live probe', async () => {
  const result = await runProbe('live');
  console.log('ISSUE_992_RUNTIME_RESULT', JSON.stringify(result));
  // An exit status is not the measurement; expose a failing status on any stop.
  expect(result.outcome).toBe('completed');
});

it.skipIf(process.env.ISSUE_992_RUNTIME_LIVE !== '1' || process.env.ISSUE_992_MAIN_CACHE_KEY !== '1')('performs the separately approved main-cache-key live probe', async () => {
  const result = await runProbe('live', true, process.env.ISSUE_992_CAPTURE_DIR);
  console.log('ISSUE_992_RUNTIME_RESULT', JSON.stringify(result));
  expect(result.outcome).toBe('completed');
  expect(result.keyOnlyChanged).toBe(true);
  expect(result.sameCacheKey).toBe(true);
});
