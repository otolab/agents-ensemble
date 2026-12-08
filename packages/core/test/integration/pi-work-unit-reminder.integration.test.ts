// Offline vertical test: real Pi 1.6.1 request pipeline, with a scripted model.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantMessageEventStream, type AssistantMessage, type Context } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { afterEach, expect, it, vi } from 'vitest';
import { PiConductorAgent } from '../../src/conductor/pi-conductor-agent.js';
import { createReportSessionStateTool } from '../../src/dispatch/report-session-state-tool.js';
import { runConductorSessionDriver } from '../../src/conductor/conductor-session-driver.js';
import { SessionEventQueue } from '../../src/conductor/session/session-event-queue.js';
import { createDispatchHoldState } from '../../src/conductor/session/dispatch-hold.js';
import { OpenQuestionRegistry } from '../../src/escalation/open-question.js';
import { PermissionPipeline } from '../../src/permission/permission-pipeline.js';

const agents: PiConductorAgent[] = [];
let root = '';
afterEach(async () => {
  while (agents.length) await agents.pop()!.close();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});
const sessionOf = (agent: PiConductorAgent) => (agent as unknown as { session: AgentSession }).session;
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function stream(kind: 'text' | 'tool' | 'boundary' | 'error') {
  const output = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: 'assistant',
    content: kind === 'tool' || kind === 'boundary'
      ? [{ type: 'toolCall', id: `call-${kind}`, name: 'report_session_state', arguments: { statusLine: 'work', workUnitStart: kind === 'boundary' } }]
      : [{ type: 'text', text: 'done' }],
    api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-6', usage,
    stopReason: kind === 'error' ? 'error' : kind === 'tool' || kind === 'boundary' ? 'toolUse' : 'stop',
    timestamp: Date.now(), ...(kind === 'error' ? { errorMessage: 'synthetic failure' } : {}),
  };
  queueMicrotask(() => {
    output.push({ type: 'start', partial: message });
    if (kind === 'error') output.push({ type: 'error', reason: 'error', error: message });
    else output.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
  });
  return output;
}
async function setup() {
  root = await mkdtemp(join(tmpdir(), 'pi-work-reminder-'));
  vi.stubEnv('ENSEMBLE_USER_ROOT', join(root, 'user'));
  const agentDir = join(root, 'agent'); const projectDir = join(root, 'project'); const sessionDir = join(root, 'sessions');
  await Promise.all([mkdir(agentDir), mkdir(projectDir), mkdir(sessionDir)]);
  const options = { cwd: root, sessionDir, pi: { agentDir, projectDir }, modelId: 'anthropic/claude-sonnet-4-6', apiKey: 'fixture-only', systemPrompt: 'Fixture.', piInternalExtensions: false, piSkills: false, piPromptResources: false, piChunkedCompaction: { enabled: false }, customTools: createReportSessionStateTool() };
  const agent = await PiConductorAgent.create(options); agents.push(agent);
  sessionOf(agent).setAutoCompactionEnabled(false);
  sessionOf(agent).setAutoRetryEnabled(false);
  return { agent, options };
}
function seed(session: AgentSession, count: number) {
  for (let i = 0; i < count; i++) session.sessionManager.appendMessage({ role: 'user', content: `history ${i}`, timestamp: i });
  session.refreshContext();
}
function scripted(session: AgentSession, kinds: Array<'text' | 'tool' | 'boundary' | 'error'>) {
  const requests: Context[] = [];
  session.agent.streamFunction = (_model, context) => {
    requests.push(structuredClone(context));
    const next = kinds.shift();
    if (!next) throw new Error('Unexpected extra model request');
    return stream(next);
  };
  return requests;
}
function hasNotice(context: Context): boolean { return JSON.stringify(context.messages).includes('【harness からの案内】'); }

it('inserts the notice during a long send and never creates a request of its own', async () => {
  const { agent } = await setup(); const session = sessionOf(agent);
  seed(session, 98); // Pi also records a system message; the prompt is message 100.
  const requests = scripted(session, ['tool', 'text', 'text']);
  expect((await agent.send('start')).status).toBe('finished');
  expect(requests.map(hasNotice)).toEqual([false, true]);
  expect(requests[1]!.messages.some(message => message.role === 'user' && JSON.stringify(message).includes('開始宣言のない履歴'))).toBe(true);
  expect(JSON.stringify(session.sessionManager.getBranch())).not.toContain('【harness からの案内】');
  expect((await agent.send('next existing round')).status).toBe('finished');
  expect(requests.map(hasNotice)).toEqual([false, true, false]);
});

it('does not send a stale notice after a successful boundary in the same turn', async () => {
  const { agent } = await setup(); const session = sessionOf(agent);
  seed(session, 98);
  const requests = scripted(session, ['boundary', 'text']);
  expect((await agent.send('start')).status).toBe('finished');
  expect(requests.map(hasNotice)).toEqual([false, false]);
});

it.each([true, false])('respects driver hold=%s, max-turns, and shutdown with an overdue notice', async hold => {
  const { agent, options } = await setup(); const session = sessionOf(agent);
  seed(session, 101);
  const requests = scripted(session, ['text']);
  const queue = new SessionEventQueue();
  const holdState = createDispatchHoldState(); holdState.dispatchHold = hold;
  const shutdown = new AbortController();
  queue.enqueue({ type: 'worker.completed', result: { name: 'worker', acpSessionId: 'worker', status: 'finished', result: 'held work' } });
  const driver = runConductorSessionDriver({
    issueUrl: 'https://github.com/org/repo/issues/1', initialPrompt: 'initial',
    conductorHandle: { conductor: agent },
    sendReconnect: { conductorOptions: options, conductorAgentFactory: { create: PiConductorAgent.create, resume: PiConductorAgent.resume } },
    eventQueue: queue, workerSession: { runtime: { runningCount: 1 }, inbox: { drain: async () => undefined } },
    permissionPipeline: new PermissionPipeline({}), openQuestions: new OpenQuestionRegistry(), shutdownSignal: shutdown.signal,
    maxTurns: 1, continueOnConductorError: false, stopOnUnansweredInput: false, workerDispatches: [], workerFailures: [],
    onSendComplete: () => shutdown.abort(), dispatchHoldState: holdState, skipInitialSend: true,
    resumeStore: { sendCount: 1, autonomousTurns: 1, lastSendResult: { runId: 'previous', status: 'running' }, lastDispatchesThisTurn: 0 },
  });
  try {
    if (hold) await vi.waitFor(() => expect(holdState.heldEvents).toHaveLength(1));
    else await new Promise(resolve => setTimeout(resolve, 20));
    expect(requests).toHaveLength(0); // A notice alone neither bypasses the gate nor starts a send.
    queue.enqueue({ type: 'operator.message', text: 'normal operator input' });
    expect((await driver).stopReason).toBe('interrupted');
    expect(requests.map(hasNotice)).toEqual([true]);
    expect(holdState.dispatchHold).toBe(hold);
  } finally { shutdown.abort(); }
});

it('retries after failure, suppresses within the session, and may remind after a fresh resume', async () => {
  const { agent, options } = await setup(); const session = sessionOf(agent);
  seed(session, 101);
  const requests = scripted(session, ['error', 'text', 'text']);
  expect((await agent.send('first')).status).toBe('error');
  expect((await agent.send('retry at an existing opportunity')).status).toBe('finished');
  expect((await agent.send('normal next round')).status).toBe('finished');
  expect(requests.map(hasNotice)).toEqual([true, true, false]);
  await agent.close();
  const reconnected = await PiConductorAgent.resume(agent.agentId, options); agents.push(reconnected);
  const reconnectedSession = sessionOf(reconnected); reconnectedSession.setAutoCompactionEnabled(false); reconnectedSession.setAutoRetryEnabled(false);
  const reconnectedRequests = scripted(reconnectedSession, ['text']);
  expect((await reconnected.send('in-process reconnect')).status).toBe('finished');
  expect(reconnectedRequests.map(hasNotice)).toEqual([false]);
  await reconnected.close();
  // A new options lifetime represents a newly started harness process.
  const resumed = await PiConductorAgent.resume(agent.agentId, { ...options }); agents.push(resumed);
  const after = sessionOf(resumed); after.setAutoCompactionEnabled(false); after.setAutoRetryEnabled(false);
  const resumedRequests = scripted(after, ['text']);
  expect((await resumed.send('resume')).status).toBe('finished');
  expect(resumedRequests.map(hasNotice)).toEqual([true]);
});
