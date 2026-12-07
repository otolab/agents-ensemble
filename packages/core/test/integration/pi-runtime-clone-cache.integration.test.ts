// Issue #992: an isolated Pi runtime clone; fetch is always stubbed.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
  ModelRuntime, SessionManager, SettingsManager,
  type AgentSessionRuntime, type CreateAgentSessionRuntimeFactory,
} from '@earendil-works/pi-coding-agent';

let root = '';
let runtime: AgentSessionRuntime | undefined;
afterEach(async () => {
  await runtime?.dispose();
  runtime = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

function sse(kind: 'tool' | 'normal' | 'clone') {
  const item = kind === 'tool'
    ? { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'fixture_lookup', arguments: '{}', status: 'completed' }
    : { id: `msg_${kind}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: kind === 'normal' ? 'Synthetic work completed.' : 'Synthetic summary.', annotations: [] }] };
  const events = [
    { type: 'response.created', response: { id: `resp_${kind}` } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: `resp_${kind}`, status: 'completed', output: [item], usage: { input_tokens: 2048, output_tokens: 5, total_tokens: 2053, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ];
  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
}

it('uses runtime fork at the active leaf and compares the normal and cloned provider requests', async () => {
  root = await mkdtemp(join(tmpdir(), 'issue-992-runtime-clone-'));
  const agentDir = join(root, 'agent');
  const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(sessionDir)]);
  vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);
  vi.stubEnv('PI_CACHE_RETENTION', 'short');
  const bodies: any[] = [];
  const rawBodies: string[] = [];
  const authPresent: boolean[] = [];
  const requestIds: Array<string | null> = [];
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (bodies.length >= 3) throw new Error('Unexpected request');
    const headers = new Headers(init?.headers);
    authPresent.push(headers.has('authorization'));
    requestIds.push(headers.get('x-client-request-id'));
    const rawBody = String(init?.body);
    rawBodies.push(rawBody);
    bodies.push(JSON.parse(rawBody));
    return new Response(sse((['tool', 'normal', 'clone'] as const)[bodies.length - 1]!), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerProvider('clone-fixture', {
    api: 'openai-responses', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only', authHeader: true,
    models: [{ id: 'fixture-model', name: 'Fixture', input: ['text'], reasoning: false, contextWindow: 100_000, maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
  const model = modelRuntime.getModel('clone-fixture', 'fixture-model');
  expect(model).toBeDefined();
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: 'off' });
  const lookup = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'Synthetic lookup result.' }], details: {} }));
  const factory: CreateAgentSessionRuntimeFactory = async ({ cwd, agentDir: dir, sessionManager, sessionStartEvent }) => {
    const services = await createAgentSessionServices({ cwd, agentDir: dir, modelRuntime, settingsManager,
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: 'Synthetic system instruction: work carefully.' } });
    const result = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, thinkingLevel: 'off', tools: ['fixture_lookup'], customTools: [{
      name: 'fixture_lookup', label: 'Fixture lookup', description: 'Read synthetic work data.', parameters: { type: 'object', properties: {} }, execute: lookup,
    }] });
    return { ...result, services, diagnostics: services.diagnostics };
  };
  runtime = await createAgentSessionRuntime(factory, { cwd: root, agentDir, sessionManager: SessionManager.create(root, sessionDir) });
  const original = runtime.session;
  await original.bindExtensions({});
  await original.prompt('Perform the synthetic task using fixture_lookup.');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(bodies).toHaveLength(2);
  const originalId = original.sessionId;
  const originalFile = original.sessionFile;
  const leaf = original.sessionManager.getLeafId();
  expect(leaf).toBeTruthy();
  const before = structuredClone(original.sessionManager.getBranch());
  const disposeOriginal = vi.spyOn(original, 'dispose');
  expect(await runtime.fork(leaf!, { position: 'at' })).toEqual({ cancelled: false, selectedText: undefined });
  expect(disposeOriginal).toHaveBeenCalledOnce();
  const cloned = runtime.session;
  expect(cloned).not.toBe(original);
  expect(cloned.sessionId).not.toBe(originalId);
  expect(cloned.sessionFile).not.toBe(originalFile);
  expect(cloned.sessionManager.getBranch()).toEqual(before);
  await cloned.bindExtensions({});
  await cloned.prompt('Summarize the synthetic work without tools.');
  expect(bodies).toHaveLength(3);
  const normal = bodies[1];
  const clone = bodies[2];
  expect(authPresent).toEqual([true, true, true]);
  expect(normal.model).toBe(clone.model);
  expect(normal.tools).toEqual(clone.tools);
  expect(normal.input).toEqual(clone.input.slice(0, normal.input.length));
  expect(JSON.stringify(normal.input)).toContain('Synthetic system instruction: work carefully.');
  expect(JSON.stringify(normal.input)).toContain('Synthetic lookup result.');
  expect(normal.prompt_cache_key).toBe(originalId);
  expect(clone.prompt_cache_key).toBe(cloned.sessionId);
  expect(clone.prompt_cache_key).not.toBe(normal.prompt_cache_key);
  expect(requestIds[1]).toBe(originalId);
  expect(requestIds[2]).toBe(cloned.sessionId);
  expect(clone.prompt_cache_retention).toEqual(normal.prompt_cache_retention);
  expect(clone.prompt_cache_options).toEqual(normal.prompt_cache_options);
  expect(clone.reasoning).toEqual(normal.reasoning);
  expect(clone.max_output_tokens).toEqual(normal.max_output_tokens);
  expect(normal.store).toBe(false);
  expect(clone.store).toBe(false);
  expect(normal.previous_response_id).toBeUndefined();
  expect(clone.previous_response_id).toBeUndefined();
  const addedInput = clone.input.slice(normal.input.length);
  expect(JSON.stringify(addedInput)).toContain('Summarize the synthetic work without tools.');

  // Opt-in artifact output is restricted to this synthetic fixture's request
  // bodies. Never write request/response headers or the fixture credential.
  const outputDir = process.env.ISSUE_992_CLONE_CAPTURE_DIR;
  if (outputDir) {
    if (rawBodies.some(body => body.includes('fixture-only'))) throw new Error('Fixture credential found in request body');
    const changedFields = [...new Set([...Object.keys(normal), ...Object.keys(clone)])]
      .filter(key => JSON.stringify(normal[key]) !== JSON.stringify(clone[key]));
    const comparison = {
      note: 'Synthetic fixture only; request headers are not recorded. Session IDs and cache keys below are synthetic.',
      commonInput: normal.input,
      addedInput,
      commonTools: normal.tools,
      identity: {
        normalSessionId: originalId, cloneSessionId: cloned.sessionId,
        normalCacheKey: normal.prompt_cache_key, cloneCacheKey: clone.prompt_cache_key,
        sameSessionId: originalId === cloned.sessionId,
        sameCacheKey: normal.prompt_cache_key === clone.prompt_cache_key,
        normalAffinityMatchesSession: requestIds[1] === originalId,
        cloneAffinityMatchesSession: requestIds[2] === cloned.sessionId,
      },
      model: { normal: normal.model, clone: clone.model, equal: normal.model === clone.model },
      changedTopLevelFields: changedFields,
      otherChangedFields: Object.fromEntries(changedFields.filter(key => key !== 'input' && key !== 'prompt_cache_key')
        .map(key => [key, { normal: normal[key] ?? null, clone: clone[key] ?? null }])),
    };
    await Promise.all([
      writeFile(join(outputDir, 'normal-request.json'), rawBodies[1]!),
      writeFile(join(outputDir, 'clone-request.json'), rawBodies[2]!),
      writeFile(join(outputDir, 'comparison.json'), `${JSON.stringify(comparison, null, 2)}\n`),
    ]);
    console.log(`Synthetic request artifacts: ${outputDir}`);
  }
});
