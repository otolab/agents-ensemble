// Offline only: Pi's history fork with separate extension runtimes and stub HTTP.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type ExtensionFactory,
} from '@earendil-works/pi-coding-agent';
import { createCompactionBranchSession, createCompactionBranchSessionManager, disposeCompactionBranchSession } from '../../src/pi-extensions/chunked-compaction/branch-session.js';

let root = '';
const sessions: AgentSession[] = [];
afterEach(async () => {
  while (sessions.length) sessions.pop()!.dispose();
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

function response(kind: 'tool' | 'normal' | 'summary' | 'continued') {
  const item = kind === 'tool'
    ? { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'fixture_lookup', arguments: '{}', status: 'completed' }
    : { id: `msg_${kind}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: `Synthetic ${kind}.`, annotations: [] }] };
  const events = [
    { type: 'response.created', response: { id: `resp_${kind}` } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: `resp_${kind}`, status: 'completed', output: [item], usage: { input_tokens: 100, output_tokens: 5, total_tokens: 105, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ];
  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';
}

it('forks a frozen branch, preserves the provider prefix, and leaves the conductor usable after cleanup', async () => {
  root = await mkdtemp(join(tmpdir(), 'pi-compaction-history-fork-'));
  const agentDir = join(root, 'agent'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(sessionDir)]);
  vi.stubEnv('PI_CODING_AGENT_DIR', agentDir); vi.stubEnv('PI_CACHE_RETENTION', 'short');
  const bodies: any[] = []; const requestIds: Array<string | null> = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (bodies.length >= 5) throw new Error('Unexpected request');
    bodies.push(JSON.parse(String(init?.body)));
    requestIds.push(new Headers(init?.headers).get('x-client-request-id'));
    return new Response(response((['tool', 'normal', 'summary', 'tool', 'continued'] as const)[bodies.length - 1]!), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerProvider('fixture', { api: 'openai-responses', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'fixture-only', authHeader: true,
    models: [{ id: 'fixture-model', name: 'Fixture', input: ['text'], reasoning: false, contextWindow: 100_000, maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  const model = modelRuntime.getModel('fixture', 'fixture-model')!;
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: 'off' });
  const lookup = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'Synthetic lookup result.' }], details: {} }));
  // Use the same inputs but independently loaded extension runtimes. Sharing a
  // loader would make dispose() invalidate the live extension runtime as well.
  const shutdowns: number[] = []; let extensionInstance = 0;
  const extension: ExtensionFactory = pi => {
    const instance = ++extensionInstance;
    pi.on('before_agent_start', event => ({ systemPrompt: `${event.systemPrompt}\nSynthetic extension instruction.` }));
    pi.on('session_shutdown', async () => { shutdowns.push(instance); });
  };
  const create = async (sessionManager: SessionManager) => {
    const loader = new DefaultResourceLoader({ cwd: root, agentDir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: 'Synthetic conductor instruction.', extensionFactories: [extension] });
    await loader.reload();
    const { session } = await createAgentSession({ cwd: root, agentDir, modelRuntime, model, thinkingLevel: 'off', settingsManager, resourceLoader: loader, sessionManager,
      tools: ['fixture_lookup'], customTools: [{ name: 'fixture_lookup', label: 'Fixture', description: 'Read synthetic work data.', parameters: { type: 'object', properties: {} }, execute: lookup }] });
    sessions.push(session);
    await session.bindExtensions({});
    return session;
  };
  const main = await create(SessionManager.create(root, sessionDir));
  await main.prompt('Perform the synthetic task using fixture_lookup.');
  expect(lookup).toHaveBeenCalledOnce();
  const branch = structuredClone(main.sessionManager.getBranch());
  const leaf = main.sessionManager.getLeafId()!;
  const mainId = main.sessionId; const mainFile = main.sessionFile;
  const mainTools = main.getActiveToolNames();
  const disposeMain = vi.spyOn(main, 'dispose');
  const fork = await createCompactionBranchSession({ cwd: root, branch, leafId: leaf, mainSessionId: mainId, createSession: create });
  expect(fork.sessionManager.getBranch()).toEqual(branch);
  expect(fork.sessionId).not.toBe(mainId);
  expect(fork.sessionManager.isPersisted()).toBe(false);
  let beforeOverride: any;
  const beforePayload = fork.agent.onPayload;
  fork.agent.onPayload = async (payload, model) => {
    const replacement = await beforePayload?.(payload, model);
    beforeOverride = structuredClone(replacement === undefined ? payload : replacement);
    return replacement;
  };
  await fork.prompt('Summarize the synthetic work without tools.');
  expect(bodies).toHaveLength(3);
  const normal = bodies[1]; const summary = bodies[2];
  expect(summary.input.slice(0, normal.input.length)).toEqual(normal.input);
  expect(summary.tools).toEqual(normal.tools);
  expect(summary.model).toBe(normal.model);
  expect(JSON.stringify(summary.input)).toContain('Synthetic extension instruction.');
  expect(summary.prompt_cache_key).toBe(mainId);
  expect(beforeOverride.prompt_cache_key).toBe(fork.sessionId);
  const withoutKey = (body: any) => { const { prompt_cache_key: _key, ...rest } = body; return rest; };
  expect(withoutKey(summary)).toEqual(withoutKey(beforeOverride));
  expect(requestIds[1]).toBe(mainId);
  expect(requestIds[2]).toBe(fork.sessionId);
  expect(requestIds[2]).not.toBe(mainId);
  expect(main.sessionManager.getBranch()).toEqual(branch);
  expect(main.sessionId).toBe(mainId); expect(main.sessionFile).toBe(mainFile);
  expect(disposeMain).not.toHaveBeenCalled();
  await disposeCompactionBranchSession(fork); sessions.splice(sessions.indexOf(fork), 1);
  expect(shutdowns).toEqual([2]);
  const toolAttempt = await createCompactionBranchSession({ cwd: root, branch, leafId: leaf, mainSessionId: mainId, createSession: create });
  await toolAttempt.prompt('Synthetic request that attempts a tool.');
  expect(bodies).toHaveLength(4); // no follow-up after the tool attempt
  expect(bodies[3].tools).toEqual(normal.tools); // declaration remains present
  expect(lookup).toHaveBeenCalledOnce(); // the summary session did not execute it
  await disposeCompactionBranchSession(toolAttempt); sessions.splice(sessions.indexOf(toolAttempt), 1);
  expect(shutdowns).toEqual([2, 3]);
  expect(main.getActiveToolNames()).toEqual(mainTools);
  expect(main.sessionManager.getBranch()).toEqual(branch);
  await main.prompt('Continue normal work.');
  expect(bodies).toHaveLength(5);
  expect(bodies[4].prompt_cache_key).toBe(mainId);
  expect(requestIds[4]).toBe(mainId);
  expect(JSON.stringify(bodies[4].input)).not.toContain('Summarize the synthetic work without tools.');
  expect(disposeMain).not.toHaveBeenCalled();
});

it('rejects a leaf that is not the snapshot leaf', () => {
  const manager = SessionManager.inMemory('/tmp');
  manager.appendMessage({ role: 'user', content: 'synthetic', timestamp: 1 });
  expect(() => createCompactionBranchSessionManager('/tmp', manager.getBranch(), 'wrong-leaf')).toThrow('leaf does not match');
});
