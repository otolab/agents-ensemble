import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenQuestionRegistry } from '../escalation/open-question.js';
import { PermissionPipeline } from '../permission/permission-pipeline.js';
import { MAX_TURNS_OPEN_QUESTION_TEXT } from '../escalation/enqueue-max-turns-question.js';
import type { ConductorAgent } from './conductor-agent.js';
import type { ConductorAgentHandle } from './conductor-send-reconnect.js';
import type { CursorBootstrapState } from './cursor-bootstrap-state.js';
import { ConductorDispatchLifecycle } from './conductor-dispatch-lifecycle.js';
import { ConductorRecoveryInbox } from './conductor-recovery-inbox.js';
import { formatRecoveryTurnBlockedWarning } from './recovery-turn-notice.js';
import type { ConductorCoreState } from './transition-core/index.js';
import { enqueueOperatorMessage } from './submit-operator-input.js';
import { getUnsentAttentionReferences, listUnsentAttention } from './unsent-attention.js';
import { runConductorSessionDriver, type ConductorDispatchPayload } from './conductor-session-driver.js';
import type { SessionEvent } from './session/session-event.js';
import { createSetDispatchHoldTool } from '../dispatch/set-dispatch-hold-tool.js';
import {
  bufferDispatchHoldEvents,
  createDispatchHoldState,
  pruneStalePermissionEvents,
  visibleHeldEvents,
  type DispatchHoldChange,
} from './session/dispatch-hold.js';
import { SessionEventQueue } from './session/session-event-queue.js';
import { createDispatchHoldReminderMonitor } from './session/dispatch-hold-reminder-monitor.js';

const TEST_ISSUE = {
  owner: 'org',
  repo: 'repo',
  number: 1,
  url: 'https://github.com/org/repo/issues/1',
};

const PI_API_KEY_RESOLUTION_ERROR =
  'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.';

const { mockResume, mockCreate } = vi.hoisted(() => ({
  mockResume: vi.fn(),
  mockCreate: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function createWorkerSessionStub(runningCount = 0) {
  return {
    runtime: { runningCount },
    inbox: { drain: vi.fn().mockResolvedValue(undefined) },
  };
}

function createDriverOptions(input: {
  eventQueue: SessionEventQueue;
  conductor: ConductorAgent;
  openQuestions?: OpenQuestionRegistry;
  permissionPipeline?: PermissionPipeline;
  isPermissionPending?: (requestId: string) => boolean;
  maxTurns?: number;
  runningCount?: number;
  stopOnUnansweredInput?: boolean;
  initialPrompt?: string;
}) {
  const workerDispatches: never[] = [];
  const workerFailures: never[] = [];
  const openQuestions = input.openQuestions ?? new OpenQuestionRegistry();
  const permissionPipeline = input.permissionPipeline ?? new PermissionPipeline({});
  const conductorHandle: ConductorAgentHandle = { conductor: input.conductor };

  return {
    issueUrl: TEST_ISSUE.url,
    initialPrompt: input.initialPrompt ?? 'compiled conductor system prompt',
    conductorHandle,
    sendReconnect: {
      conductorAgentFactory: { create: mockCreate, resume: mockResume },
      conductorOptions: { cwd: '/repo', systemPrompt: 'compiled conductor system prompt' },
    },
    eventQueue: input.eventQueue,
    workerSession: createWorkerSessionStub(input.runningCount ?? 0),
    permissionPipeline,
    ...(input.isPermissionPending
      ? { isPermissionPending: input.isPermissionPending }
      : {}),
    openQuestions,
    shutdownSignal: new AbortController().signal,
    maxTurns: input.maxTurns ?? 5,
    continueOnConductorError: false,
    stopOnUnansweredInput: input.stopOnUnansweredInput ?? false,
    workerDispatches,
    workerFailures,
    onSendComplete: vi.fn(),
  };
}

function createPendingPermissionEvent(
  pipeline: PermissionPipeline,
  id: string,
  workerId = 'worker-1',
) {
  pipeline.evaluate(id, workerId, {
    toolName: 'Shell',
    sessionId: 'sess-1',
  });
  return {
    type: 'permission.pending' as const,
    permission: pipeline.pending.get(id)!,
  };
}

async function awaitDriverWithTimeout<T>(
  promise: Promise<T>,
  shutdown: AbortController,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          shutdown.abort();
          reject(new Error('SessionDriver did not stop within the test timeout'));
        }, 1_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Exercise a retained attempt made below an earlier limit, then re-enter the
// driver with a lower limit. Failed sends no longer manufacture the last turn.
async function prepareTurnBlockedRecovery(
  options: ReturnType<typeof createDriverOptions>,
  lifecycle: ConductorDispatchLifecycle<ConductorDispatchPayload>,
  onOperatorDispatched?: (events: SessionEvent[]) => void,
) {
  const shutdown = new AbortController();
  const reconnect = lifecycle.automaticReconnectSucceeded.bind(lifecycle);
  const observed = vi.spyOn(lifecycle, 'automaticReconnectSucceeded').mockImplementation(correlation => {
    reconnect(correlation);
    shutdown.abort();
  });
  try {
    const previous = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options, maxTurns: 2,
      skipInitialSend: true, continueOnConductorError: true, continueAfterIssueLoopStop: true,
      resumeStore: { sendCount: 1, autonomousTurns: 1, lastSendResult: { runId: 'prior', status: 'finished', promptCompleted: true }, lastDispatchesThisTurn: 0 },
      dispatchLifecycle: lifecycle, shutdownSignal: shutdown.signal, onOperatorDispatched }), shutdown);
    expect(previous.autonomousTurns).toBe(1);
    expect(observed).toHaveBeenCalledWith({ batchId: 'normal-1', attemptId: '1', generation: 1 });
    return previous;
  } finally { observed.mockRestore(); }
}

describe('runConductorSessionDriver', () => {
  afterEach(() => {
    mockResume.mockReset();
    mockCreate.mockReset();
  });

  it('attaches retained resume observations to the first selected input without changing its source', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'continue work', delivery: 'next' });
    const send = vi.fn().mockResolvedValue({ runId: 'one', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const onConductorInbound = vi.fn();
    const notices = [{ source: 'harness' as const, observedAt: 123, message: 'branch may have changed' }];
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor, maxTurns: 1 }),
      skipInitialSend: true, resumeNotices: notices, onConductorInbound });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toContain('continue work');
    expect(send.mock.calls[0]![0]).toContain('branch may have changed');
    expect(send.mock.calls[0]![0]).toContain('Unix ms 123');
    expect(onConductorInbound).toHaveBeenCalledWith(expect.objectContaining({ sources: ['operator'] }));
    expect(notices).toEqual([{ source: 'harness', observedAt: 123, message: 'branch may have changed' }]);
  });

  it('bounds observations, prioritizes the current branch, and discloses omitted records and their store', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'continue', delivery: 'next' });
    const send = vi.fn().mockResolvedValue({ runId: 'one', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const branch = 'current branch: followup';
    const notices = [
      ...Array.from({ length: 100 }, (_, i) => ({ source: 'harness' as const, observedAt: i + 1000, message: `old-${i}` })),
      { source: 'harness' as const, observedAt: 1, message: branch },
      { source: 'harness' as const, observedAt: 2, message: 'current configuration' },
    ];
    const before = structuredClone(notices);
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor, maxTurns: 1 }),
      skipInitialSend: true, resumeNotices: notices, currentResumeNotices: new Set(notices.slice(-2)),
      importantResumeNotices: new Set([notices[100]!]), resumeNoticeStorePath: '/state/session.json' });
    const message = String(send.mock.calls[0]![0]);
    expect(message.indexOf(branch)).toBeLessThan(message.indexOf('current configuration'));
    expect(message).toContain('old-99');
    expect(message).not.toContain('old-0"');
    expect(message).toContain('省略: 52 件');
    expect(message).toContain('完全な記録: /state/session.json');
    expect(message.slice(message.indexOf('\n\n## 再開時の観測')).length).toBeLessThanOrEqual(16_000);
    expect(notices).toEqual(before);
  });

  it('prioritizes the current branch record rather than identical historical messages', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'continue', delivery: 'next' });
    const send = vi.fn().mockResolvedValue({ runId: 'one', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const old = Array.from({ length: 70 }, (_, i) => ({ source: 'harness' as const, observedAt: 1000 + i, message: 'same branch notice' }));
    const current = { source: 'harness' as const, observedAt: 1, message: 'same branch notice' };
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor, maxTurns: 1 }),
      skipInitialSend: true, resumeNotices: [...old, current], currentResumeNotices: new Set([current]),
      importantResumeNotices: new Set([current]), resumeNoticeStorePath: '/state/session.json' });
    const input = String(send.mock.calls[0]![0]);
    const firstRecord = input.indexOf('- 観測時刻 Unix ms');
    expect(input.slice(firstRecord)).toMatch(/^- 観測時刻 Unix ms 1: "same branch notice"/);
    expect(input).toContain('省略: 21 件');
  });

  it('excerpts huge observations with an omitted character count without losing the following branch', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'continue', delivery: 'next' });
    const send = vi.fn().mockResolvedValue({ runId: 'one', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const huge = 'x'.repeat(30_000);
    const notices = [
      { source: 'harness' as const, observedAt: 10, message: huge },
      { source: 'harness' as const, observedAt: 1, message: 'current branch' },
    ];
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor, maxTurns: 1 }),
      skipInitialSend: true, resumeNotices: notices, currentResumeNotices: new Set(notices),
      importantResumeNotices: new Set([notices[1]!]), resumeNoticeStorePath: '/state/session.json' });
    const message = String(send.mock.calls[0]![0]);
    expect(message).toContain('current branch');
    expect(message).toMatch(/\d+ 文字省略/);
    expect(message).toContain('省略: 0 件');
    expect(message.length).toBeLessThan(16_000);
    expect(notices[0]!.message).toBe(huge);
  });

  it('discloses record omissions caused by the character budget as well as the full store path', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'continue', delivery: 'next' });
    const send = vi.fn().mockResolvedValue({ runId: 'one', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const notices = Array.from({ length: 49 }, (_, i) => ({ source: 'harness' as const, observedAt: i, message: `record-${i}-${'x'.repeat(2000)}` }));
    const branch = { source: 'harness' as const, observedAt: 0, message: 'current branch: feature' };
    notices.unshift(branch);
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor, maxTurns: 1 }),
      skipInitialSend: true, resumeNotices: notices, importantResumeNotices: new Set([branch]),
      resumeNoticeStorePath: '/state/session.json' });
    const input = String(send.mock.calls[0]![0]);
    const section = input.slice(input.indexOf('\n\n## 再開時の観測'));
    const included = (section.match(/- 観測時刻 Unix ms/g) ?? []).length;
    expect(section.length).toBeLessThanOrEqual(16_000);
    expect(section).toContain(branch.message);
    expect(section).toContain(`省略: ${notices.length - included} 件`);
    expect(notices.length - included).toBeGreaterThan(0);
    expect(section).toContain('完全な記録: /state/session.json');
    expect(notices[1]!.message).toHaveLength('record-0-'.length + 2000);
  });

  it('repeats notices after an unknown result, then suppresses them only in this process', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'one', delivery: 'next' });
    const send = vi.fn().mockResolvedValueOnce({ runId: 'one', status: 'finished' })
      .mockResolvedValue({ runId: 'later', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    let completed = 0;
    const driver = runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor }),
      skipInitialSend: true, continueAfterIssueLoopStop: true, continueOnConductorError: true, shutdownSignal: shutdown.signal,
      resumeNotices: [{ source: 'harness', observedAt: 123, message: 'branch notice' }],
      onSendComplete: () => {
        completed += 1;
        if (completed === 3) shutdown.abort();
        else eventQueue.enqueue({ type: 'operator.message', text: `next-${completed}`, delivery: 'next' });
      },
    });
    try {
      await awaitDriverWithTimeout(driver, shutdown);
      expect(send).toHaveBeenCalledTimes(3);
      expect(send.mock.calls[0]![0]).toContain('branch notice');
      expect(send.mock.calls[1]![0]).toContain('branch notice');
      expect(send.mock.calls[2]![0]).not.toContain('branch notice');
    } finally { shutdown.abort(); }
  });

  it.each(['error', 'rejected'] as const)('retains notices for a later resume after send %s', async (outcome) => {
    const notices = [{ source: 'harness' as const, observedAt: 123, message: 'branch notice' }];
    const queue = new SessionEventQueue();
    queue.enqueue({ type: 'operator.message', text: 'first', delivery: 'next' });
    const send = vi.fn();
    if (outcome === 'rejected') send.mockRejectedValueOnce(new Error('outcome unknown'));
    else send.mockResolvedValueOnce({ runId: 'one', status: 'error', error: { message: 'failed' } });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    await awaitDriverWithTimeout(runConductorSessionDriver({ ...createDriverOptions({ eventQueue: queue, conductor }),
      skipInitialSend: true, continueOnConductorError: true, shutdownSignal: shutdown.signal,
      resumeNotices: notices, onDispatchBatchSettled: () => shutdown.abort() }), shutdown);
    expect(String(send.mock.calls[0]![0])).toContain('branch notice');
    expect(notices).toEqual([{ source: 'harness', observedAt: 123, message: 'branch notice' }]);
    const next = new SessionEventQueue();
    next.enqueue({ type: 'operator.message', text: 'next resume', delivery: 'next' });
    send.mockResolvedValue({ runId: 'two', status: 'finished', promptCompleted: true });
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue: next, conductor, maxTurns: 1 }),
      skipInitialSend: true, resumeNotices: notices });
    expect(String(send.mock.calls[1]![0])).toContain('branch notice');
  });

  it('transitions at the completed bootstrap before sending prequeued operator input', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'queued input', delivery: 'next' });
    const send = vi.fn().mockResolvedValue({ runId: 'initial', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const options = createDriverOptions({ eventQueue, conductor, maxTurns: 1 });
    const transition = vi.fn(() => { expect(eventQueue.snapshot()).toHaveLength(1); });
    const result = await runConductorSessionDriver({ ...options, onAutonomousTurnLimit: transition });
    expect(result.autonomousTurns).toBe(1);
    expect(send).toHaveBeenCalledOnce();
    expect(eventQueue.snapshot()).toHaveLength(1);
    expect(options.openQuestions.listOpen()).toEqual([]);
  });

  it('finishes settling the current batch but starts no dispatch after the limit transition', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'worker.completed', result: { name: 'worker', acpSessionId: 's', status: 'finished', result: 'done' } });
    const send = vi.fn().mockResolvedValue({ runId: 'worker', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const options = createDriverOptions({ eventQueue, conductor, maxTurns: 2 });
    const transition = vi.fn(() => { expect(lifecycle.state).toBe('in_flight'); });
    const complete = vi.fn((info: { autonomousTurns: number }) => {
      expect(info.autonomousTurns).toBe(2);
      expect(transition).toHaveBeenCalledOnce();
      expect(lifecycle.state).toBe('ready');
      eventQueue.enqueue({ type: 'operator.message', text: 'after', delivery: 'next' });
    });
    const result = await runConductorSessionDriver({ ...options, skipInitialSend: true, dispatchLifecycle: lifecycle,
      resumeStore: { sendCount: 1, autonomousTurns: 1, lastSendResult: { runId: 'prior', status: 'finished', promptCompleted: true }, lastDispatchesThisTurn: 0 },
      onAutonomousTurnLimit: transition, onSendComplete: complete,
    });
    expect(complete).toHaveBeenCalledOnce();
    expect(transition).toHaveBeenCalledOnce();
    expect(result.autonomousTurns).toBe(2);
    expect(result.lastSendResult.runId).toBe('worker');
    expect(lifecycle.state).toBe('ready');
    expect(send).toHaveBeenCalledOnce();
    expect(eventQueue.snapshot()).toEqual([expect.objectContaining({ type: 'operator.message', text: 'after' })]);
  });

  it.each([true, false])('transitions before queued work / Cursor bootstrap at a resumed limit (skip initial=%s)', async (skipInitialSend) => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'queued', delivery: 'next' });
    const send = vi.fn();
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const transition = vi.fn();
    const result = await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor, maxTurns: 1 }), skipInitialSend,
      recoveryBackend: 'cursor', cursorBootstrapState: { status: 'unknown' },
      resumeStore: { sendCount: 1, autonomousTurns: 1, lastSendResult: { runId: 'prior', status: 'finished' }, lastDispatchesThisTurn: 0 },
      onAutonomousTurnLimit: transition,
    });
    expect(transition).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(result.autonomousTurns).toBe(1);
    expect(eventQueue.snapshot()).toHaveLength(1);
  });

  it('does not close the turn-limit gate for a successful result arriving after shutdown', async () => {
    const pending = deferred<{ runId: string; status: 'finished'; promptCompleted: true }>();
    const send = vi.fn(() => pending.promise);
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const transition = vi.fn();
    const late = vi.fn();
    const driver = runConductorSessionDriver({ ...createDriverOptions({ eventQueue: new SessionEventQueue(), conductor, maxTurns: 1 }),
      shutdownSignal: shutdown.signal, onAutonomousTurnLimit: transition, onLateSendComplete: late });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    shutdown.abort();
    const result = await driver;
    pending.resolve({ runId: 'late', status: 'finished', promptCompleted: true });
    await vi.waitFor(() => expect(late).toHaveBeenCalledOnce());
    expect(result.autonomousTurns).toBe(0);
    expect(transition).not.toHaveBeenCalled();
  });

  it('preserves retained unknown batches and reconnect input at a resumed limit', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.reconnect' });
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const members = [{ type: 'operator.message' as const, text: 'secret retained input', delivery: 'next' as const }];
    const lease = lifecycle.beginNormalSend({ events: members, sourceKey: 'operator.message', operatorInputTexts: ['secret retained input'] }, 'operator.message', members, 'ordinary')!;
    lifecycle.settleSend(lease, { outcome: 'unknown' });
    const before = lifecycle.normalOwnedBatchSummaries();
    const send = vi.fn();
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const transition = vi.fn();
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor, maxTurns: 1 }), skipInitialSend: true, dispatchLifecycle: lifecycle,
      resumeStore: { sendCount: 1, autonomousTurns: 1, lastSendResult: { runId: 'prior', status: 'finished' }, lastDispatchesThisTurn: 0 },
      onAutonomousTurnLimit: transition,
    });
    expect(transition).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(eventQueue.snapshot()).toEqual([{ type: 'operator.reconnect' }]);
    expect(lifecycle.normalOwnedBatchSummaries()).toEqual(before);
    expect(before).toEqual([expect.objectContaining({ operatorInputCount: 1, status: 'deliveryUnknown' })]);
    expect(JSON.stringify(before)).not.toContain('secret retained input');
  });

  it.each([
    ['normal completion', { status: 'finished', promptCompleted: true }, 1],
    ['unknown completion', { status: 'finished', promptCompleted: undefined }, 0],
    ['failed completion', { status: 'error', promptCompleted: false }, 0],
    ['cancelled completion', { status: 'cancelled', promptCompleted: false }, 0],
  ] as const)('counts bootstrap only with normal completion: %s', async (_name, result, expected) => {
    const shutdown = new AbortController();
    const send = vi.fn().mockResolvedValue({ runId: 'initial', ...result });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const traces: number[] = [];
    const options = createDriverOptions({ eventQueue: new SessionEventQueue(), conductor, maxTurns: 1 });
    const transition = vi.fn();
    await awaitDriverWithTimeout(runConductorSessionDriver({
      ...options,
      shutdownSignal: shutdown.signal,
      onAutonomousTurnLimit: transition,
      onSendComplete: (info) => { traces.push(info.autonomousTurns); shutdown.abort(); },
    }), shutdown);
    expect(traces).toEqual([expected]);
    expect(transition).toHaveBeenCalledTimes(expected);
  });

  it.each([
    ['normal', { runId: 'normal', status: 'finished', promptCompleted: true }, 3],
    ['unknown', { runId: 'unknown', status: 'finished' }, 2],
    ['error', { runId: 'error', status: 'error', error: { message: 'failed' } }, 2],
    ['cancelled', { runId: 'cancelled', status: 'cancelled' }, 2],
  ] as const)('counts an autonomous batch only for %s', async (_name, outcome, expected) => {
    const queue = new SessionEventQueue();
    queue.enqueue({ type: 'worker.completed', result: { name: 'worker', acpSessionId: 's', status: 'finished', result: 'done' } });
    const send = vi.fn().mockResolvedValue(outcome);
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const trace: number[] = [];
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...createDriverOptions({ eventQueue: queue, conductor }), skipInitialSend: true,
      resumeStore: { sendCount: 2, autonomousTurns: 2, lastSendResult: { runId: 'prior', status: 'finished', promptCompleted: true }, lastDispatchesThisTurn: 0 },
      continueOnConductorError: true, shutdownSignal: shutdown.signal,
      onSendComplete: info => { trace.push(info.autonomousTurns); shutdown.abort(); },
    }), shutdown);
    expect(send).toHaveBeenCalledOnce();
    expect(trace).toEqual([expected]);
    expect(result.autonomousTurns).toBe(expected);
  });

  it('counts a separate bootstrap before delivering prequeued operator input at max one', async () => {
    const queue = new SessionEventQueue();
    queue.enqueue({ type: 'operator.message', text: 'queued input', delivery: 'next' });
    const initial = deferred<{ runId: string; status: 'finished'; promptCompleted: true }>();
    const send = vi.fn().mockImplementationOnce(() => initial.promise)
      .mockResolvedValueOnce({ runId: 'operator', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const trace: number[] = [];
    const driver = runConductorSessionDriver({ ...createDriverOptions({ eventQueue: queue, conductor, maxTurns: 1 }),
      shutdownSignal: shutdown.signal,
      onSendComplete: info => { trace.push(info.autonomousTurns); if (trace.length === 2) shutdown.abort(); },
    });
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      expect(String(send.mock.calls[0]![0])).not.toContain('queued input');
      expect(queue.snapshot()).toHaveLength(1);
      initial.resolve({ runId: 'initial', status: 'finished', promptCompleted: true });
      await awaitDriverWithTimeout(driver, shutdown);
      expect(String(send.mock.calls[1]![0])).toContain('queued input');
      expect(trace).toEqual([1, 0]);
      expect(queue.snapshot()).toEqual([]);
    } finally { initial.resolve({ runId: 'initial', status: 'finished', promptCompleted: true }); shutdown.abort(); await driver; }
  });

  it.each([
    ['normal', { runId: 'normal', status: 'finished', promptCompleted: true }],
    ['unknown', { runId: 'unknown', status: 'finished' }],
    ['error', { runId: 'error', status: 'error', error: { message: 'failed' } }],
    ['cancelled', { runId: 'cancelled', status: 'cancelled' }],
  ] as const)('resets operator input after an invoked %s outcome', async (_name, outcome) => {
    const queue = new SessionEventQueue();
    queue.enqueue({ type: 'operator.message', text: 'input', delivery: 'next' });
    const send = vi.fn().mockResolvedValue(outcome);
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const options = createDriverOptions({ eventQueue: queue, conductor });
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options, skipInitialSend: true,
      resumeStore: { sendCount: 2, autonomousTurns: 2, lastSendResult: { runId: 'prior', status: 'finished', promptCompleted: true }, lastDispatchesThisTurn: 0 },
      continueOnConductorError: true, shutdownSignal: shutdown.signal,
      onDispatchBatchSettled: () => shutdown.abort(),
    }), shutdown);
    expect(send).toHaveBeenCalledOnce();
    expect(options.onSendComplete).toHaveBeenCalledWith(expect.objectContaining({ autonomousTurns: 0, status: outcome.status }));
    expect(result.autonomousTurns).toBe(0);
  });

  it.each([
    ['normal', { runId: 'replay', status: 'finished', promptCompleted: true }],
    ['unknown', { runId: 'replay', status: 'error', error: { message: 'unknown outcome' } }],
  ] as const)('resets a recovered mixed operator and worker batch on %s', async (_name, outcome) => {
    const events: SessionEvent[] = [
      { type: 'operator.message', text: 'operator input', delivery: 'next' },
      { type: 'worker.completed', result: { name: 'worker', acpSessionId: 's', status: 'finished', result: 'worker output' } },
    ];
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const lease = lifecycle.beginNormalSend({ events, sourceKey: 'mixed', operatorInputTexts: ['operator input'] }, 'mixed', events, 'ordinary')!;
    lifecycle.markSendStarted(lease, 'mixed', events);
    lifecycle.markBatchInvoked(lease);
    lifecycle.settleSend(lease, { outcome: 'unknown' });
    const reconnect = lifecycle.beginReconnect()!;
    lifecycle.settleReconnect(reconnect, true);
    expect(lifecycle.normalRecovery()?.members).toHaveLength(2);
    const queue = new SessionEventQueue();
    const send = vi.fn().mockResolvedValue(outcome);
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const options = createDriverOptions({ eventQueue: queue, conductor });
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options, skipInitialSend: true,
      resumeStore: { sendCount: 2, autonomousTurns: 2, lastSendResult: { runId: 'prior', status: 'running' }, lastDispatchesThisTurn: 0 },
      continueOnConductorError: true, dispatchLifecycle: lifecycle, shutdownSignal: shutdown.signal,
      onDispatchBatchSettled: () => shutdown.abort(),
    }), shutdown);
    expect(send).toHaveBeenCalledOnce();
    expect(String(send.mock.calls[0]![0])).toContain('operator input');
    expect(String(send.mock.calls[0]![0])).toContain('worker output');
    expect(options.onSendComplete).toHaveBeenCalledWith(expect.objectContaining({ autonomousTurns: 0 }));
    expect(result.autonomousTurns).toBe(0);
  });

  it('resets an operator input when agent.send rejects after invocation', async () => {
    const queue = new SessionEventQueue();
    queue.enqueue({ type: 'operator.message', text: 'input', delivery: 'next' });
    const send = vi.fn().mockRejectedValue(new Error('unknown outcome'));
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const options = createDriverOptions({ eventQueue: queue, conductor });
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options, skipInitialSend: true,
      resumeStore: { sendCount: 2, autonomousTurns: 2, lastSendResult: { runId: 'prior', status: 'finished', promptCompleted: true }, lastDispatchesThisTurn: 0 },
      continueOnConductorError: true, shutdownSignal: shutdown.signal,
      onDispatchBatchSettled: () => shutdown.abort(),
    }), shutdown);
    expect(send).toHaveBeenCalledOnce();
    expect(options.onSendComplete).toHaveBeenCalledWith(expect.objectContaining({ status: 'send_rejected', autonomousTurns: 0 }));
    expect(result.autonomousTurns).toBe(0);
  });

  it('counts a recovered autonomous batch once only after the retry completes normally', async () => {
    const queue = new SessionEventQueue();
    queue.enqueue({ type: 'worker.completed', result: { name: 'worker', acpSessionId: 's', status: 'finished', result: 'done' } });
    const first = vi.fn().mockResolvedValue({ runId: 'failed', status: 'error', error: { code: 'transport', message: 'network error' } });
    const retry = vi.fn().mockResolvedValue({ runId: 'retry', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: retry, close: vi.fn() });
    const shutdown = new AbortController();
    const options = createDriverOptions({ eventQueue: queue, conductor });
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options, skipInitialSend: true,
      resumeStore: { sendCount: 1, autonomousTurns: 1, lastSendResult: { runId: 'prior', status: 'finished', promptCompleted: true }, lastDispatchesThisTurn: 0 },
      continueOnConductorError: true, shutdownSignal: shutdown.signal,
    }), shutdown);
    expect(first).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledOnce();
    expect(String(retry.mock.calls[0]![0])).toContain('worker.completed');
    expect(options.onSendComplete.mock.calls.map(([info]) => info.autonomousTurns)).toEqual([1, 2]);
    expect(result.autonomousTurns).toBe(2);
  });

  it('does not reset an explicitly not-invoked operator input', async () => {
    const queue = new SessionEventQueue();
    queue.enqueue({ type: 'operator.message', text: 'input', delivery: 'next' });
    const send = vi.fn().mockResolvedValue({ runId: 'closed', status: 'error', invocation: 'not-invoked' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const inbox = new ConductorRecoveryInbox();
    const options = createDriverOptions({ eventQueue: queue, conductor, maxTurns: 3 });
    const transition = vi.fn();
    try {
      const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options, skipInitialSend: true,
        resumeStore: { sendCount: 2, autonomousTurns: 2, lastSendResult: { runId: 'prior', status: 'finished', promptCompleted: true }, lastDispatchesThisTurn: 0 },
        operatorCanInspectRecovery: true, recoveryInbox: inbox, shutdownSignal: shutdown.signal,
        onAutonomousTurnLimit: transition,
        onUnsentDispatchBatch: () => shutdown.abort(),
      }), shutdown);
      expect(send).toHaveBeenCalledOnce();
      expect(options.onSendComplete).not.toHaveBeenCalled();
      expect(transition).not.toHaveBeenCalled();
      expect(result.autonomousTurns).toBe(2);
    } finally { inbox.dispose(); }
  });

  it('does not reset an operator input when the invocation hook throws before send', async () => {
    const queue = new SessionEventQueue();
    queue.enqueue({ type: 'operator.message', text: 'input', delivery: 'next' });
    const send = vi.fn();
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    vi.spyOn(lifecycle, 'trackSendInvocation').mockImplementation(() => { throw new Error('before send'); });
    const options = createDriverOptions({ eventQueue: queue, conductor });
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options, skipInitialSend: true,
      resumeStore: { sendCount: 2, autonomousTurns: 2, lastSendResult: { runId: 'prior', status: 'finished', promptCompleted: true }, lastDispatchesThisTurn: 0 },
      continueOnConductorError: true, dispatchLifecycle: lifecycle, shutdownSignal: shutdown.signal,
      onDispatchBatchSettled: () => shutdown.abort(),
    }), shutdown);
    expect(send).not.toHaveBeenCalled();
    expect(options.onSendComplete).toHaveBeenCalledWith(expect.objectContaining({ status: 'send_rejected', autonomousTurns: 2 }));
    expect(result.autonomousTurns).toBe(2);
  });

  it('holds a recovered worker at max turns while eligible permission and operator input proceed', async () => {
    const queue = new SessionEventQueue();
    const worker: SessionEvent = { type: 'worker.completed', result: { name: 'worker', acpSessionId: 'session-1', status: 'finished', result: 'original worker body' } };
    const later: SessionEvent = { type: 'worker.completed', result: { name: 'later', acpSessionId: 'session-2', status: 'finished', result: 'later worker body' } };
    queue.enqueue(worker);
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const openQuestions = new OpenQuestionRegistry();
    const pipeline = new PermissionPipeline({});
    const shutdown = new AbortController();
    const first = vi.fn().mockResolvedValue({ runId: 'first', status: 'error', error: { code: 'transport', message: 'network error' } });
    const resumedSend = vi.fn().mockResolvedValue({ runId: 'next', status: 'finished', promptCompleted: true, result: 'ok' });
    const original = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: resumedSend, close: vi.fn() });
    const blocked = vi.fn();
    const dispatched = vi.fn();
    const options = createDriverOptions({ eventQueue: queue, conductor: original, openQuestions, permissionPipeline: pipeline, maxTurns: 1 });
    const previous = await prepareTurnBlockedRecovery(options, lifecycle, dispatched);
    expect(first).toHaveBeenCalledOnce();
    const driver = runConductorSessionDriver({ ...options,
      skipInitialSend: true, continueOnConductorError: true, continueAfterIssueLoopStop: true,
      resumeStore: { sendCount: 2, autonomousTurns: previous.autonomousTurns, lastSendResult: { runId: 'first', status: 'error' }, lastDispatchesThisTurn: 0 },
      dispatchLifecycle: lifecycle, shutdownSignal: shutdown.signal, onRecoveryTurnBlocked: blocked, onOperatorDispatched: dispatched });
    try {
      await vi.waitFor(() => expect(blocked).toHaveBeenCalledWith({ batchId: 'normal-1', stopped: false }));
      expect(openQuestions.listOpen().some(q => q.source === 'max_turns')).toBe(true);
      expect(lifecycle.agentStatus).toBe('unknown');
      const recovery = lifecycle.normalRecovery()!;
      expect(recovery.batchId).toBe('normal-1');
      expect(recovery.members).toEqual([worker]);
      expect(lifecycle.originalMember(recovery.members[0]!)).toBe(worker);
      expect(resumedSend).not.toHaveBeenCalled();
      queue.enqueue(later);
      const permission = createPendingPermissionEvent(pipeline, 'permission-at-limit');
      queue.enqueue(permission);
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledTimes(1));
      expect(String(resumedSend.mock.calls[0]![0])).toContain('permission.pending');
      expect(lifecycle.normalRecovery()?.batchId).toBe('normal-1');
      expect(queue.snapshot()).toContain(later);
      queue.enqueue({ type: 'operator.message', text: 'continue after limit', delivery: 'next' });
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledTimes(3));
      expect(String(resumedSend.mock.calls[1]![0])).toContain('continue after limit');
      expect(String(resumedSend.mock.calls[2]![0])).toContain('original worker body');
      expect(String(resumedSend.mock.calls[2]![0])).not.toContain('later worker body');
      expect(dispatched.mock.calls[3]![0][0]).toBe(recovery.members[0]);
      expect(queue.snapshot()).toContain(later);
    } finally { shutdown.abort(); await driver; }
  });

  it('retries an eligible permission after its automatic reconnect while an older worker is turn-blocked', async () => {
    const queue = new SessionEventQueue();
    const worker: SessionEvent = { type: 'worker.completed', result: { name: 'worker', acpSessionId: 'session-1', status: 'finished', result: 'original worker' } };
    queue.enqueue(worker);
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const pipeline = new PermissionPipeline({});
    const shutdown = new AbortController();
    const first = vi.fn().mockResolvedValue({ runId: 'worker-failed', status: 'error', error: { code: 'transport', message: 'network error' } });
    const permissionSend = vi.fn().mockResolvedValue({ runId: 'permission-failed', status: 'error', error: { code: 'transport', message: 'network error' } });
    const retryResult = deferred<{ runId: string; status: 'finished'; promptCompleted: true }>();
    const permissionRetry = vi.fn().mockImplementationOnce(() => retryResult.promise)
      .mockResolvedValue({ runId: 'later', status: 'finished', promptCompleted: true });
    const original = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValueOnce({ agentId: 'agent-1', send: permissionSend, close: vi.fn() })
      .mockResolvedValueOnce({ agentId: 'agent-1', send: permissionRetry, close: vi.fn() });
    const blocked = vi.fn();
    const options = createDriverOptions({ eventQueue: queue, conductor: original, permissionPipeline: pipeline, maxTurns: 1 });
    const previous = await prepareTurnBlockedRecovery(options, lifecycle);
    const matchingApplied = deferred<void>();
    const automaticReconnectSucceeded = lifecycle.automaticReconnectSucceeded.bind(lifecycle);
    let matchingState: ConductorCoreState | undefined;
    const applied = vi.spyOn(lifecycle, 'automaticReconnectSucceeded').mockImplementation(correlation => {
      automaticReconnectSucceeded(correlation);
      if (correlation.batchId === 'normal-2') {
        matchingState = (lifecycle as unknown as { coreState: ConductorCoreState }).coreState;
        matchingApplied.resolve();
      }
    });
    const begin = vi.spyOn(lifecycle, 'beginNormalSend');
    const dispatched = vi.fn();
    const driver = runConductorSessionDriver({ ...options,
      skipInitialSend: true, continueOnConductorError: true, continueAfterIssueLoopStop: true,
      resumeStore: { sendCount: 2, autonomousTurns: previous.autonomousTurns, lastSendResult: { runId: 'worker-failed', status: 'error' }, lastDispatchesThisTurn: 0 },
      dispatchLifecycle: lifecycle, shutdownSignal: shutdown.signal, onRecoveryTurnBlocked: blocked, onOperatorDispatched: dispatched });
    try {
      await vi.waitFor(() => expect(blocked).toHaveBeenCalled());
      const later: SessionEvent = { type: 'worker.completed', result: { name: 'later', acpSessionId: 'session-2', status: 'finished', result: 'later worker' } };
      queue.enqueue(later);
      const permission = createPendingPermissionEvent(pipeline, 'permission-retry');
      queue.enqueue(permission);
      await matchingApplied.promise;
      expect(applied.mock.calls[0]![0]).toEqual({ batchId: 'normal-2', attemptId: '2', generation: 1 });
      const state = matchingState!;
      expect(state.agentStatus).toBe('unknown');
      expect(state.durableInbox.stopGates).toEqual([]);
      expect(state.durableInbox.batches.map(batch => [batch.id, batch.status, batch.lastAttemptId, batch.restartRecoveryAvailable])).toEqual([
        ['normal-1', 'deliveryUnknown', '1', true], ['normal-2', 'deliveryUnknown', '2', true],
      ]);
      const workerBudget = state.durableInbox.budget.find(entry => entry.batch.id === 'normal-1')?.value;
      const workerGeneration = state.durableInbox.generations.find(entry => entry.batch.id === 'normal-1')?.value;
      await vi.waitFor(() => expect(permissionRetry).toHaveBeenCalledOnce());
      const current = (lifecycle as unknown as { coreState: ConductorCoreState }).coreState;
      expect(current.durableInbox.budget.find(entry => entry.batch.id === 'normal-1')?.value).toBe(workerBudget);
      expect(current.durableInbox.generations.find(entry => entry.batch.id === 'normal-1')?.value).toBe(workerGeneration);
      expect(begin.mock.calls[1]![4]).toBe('normal-2');
      const retryLease = begin.mock.results[1]!.value!;
      expect(retryLease.attemptId).not.toBe('2');
      expect(lifecycle.normalSendCorrelation(retryLease)).toEqual({ batchId: 'normal-2', attemptId: retryLease.attemptId, generation: 1 });
      const permissionMember = begin.mock.calls[1]![2][0]!;
      expect(lifecycle.originalMember(permissionMember)).toBe(permission);
      expect(String(permissionRetry.mock.calls[0]![0])).toContain('permission.pending');
      expect(lifecycle.normalRecovery()?.batchId).toBe('normal-1');
      expect(lifecycle.originalMember(lifecycle.normalRecovery()!.members[0]!)).toBe(worker);
      retryResult.resolve({ runId: 'permission-retried', status: 'finished', promptCompleted: true });
      await vi.waitFor(() => expect(lifecycle.inspectNormalBatch('normal-2', '2')).toBeUndefined());
      expect(permissionRetry).toHaveBeenCalledTimes(1);
      queue.enqueue({ type: 'operator.message', text: 'reset turn', delivery: 'next' });
      await vi.waitFor(() => expect(permissionRetry).toHaveBeenCalledTimes(3));
      expect(String(permissionRetry.mock.calls[1]![0])).toContain('reset turn');
      expect(String(permissionRetry.mock.calls[2]![0])).toContain('original worker');
      expect(String(permissionRetry.mock.calls[2]![0])).not.toContain('later worker');
      expect(begin.mock.calls[3]![4]).toBe('normal-1');
      expect(queue.snapshot()).toContain(later);
      await vi.waitFor(() => expect(lifecycle.normalRecovery()).toBeUndefined());
      queue.enqueue({ type: 'operator.message', text: 'reset for later', delivery: 'next' });
      await vi.waitFor(() => expect(permissionRetry).toHaveBeenCalledTimes(5));
      expect(String(permissionRetry.mock.calls[3]![0])).toContain('reset for later');
      expect(String(permissionRetry.mock.calls[4]![0])).toContain('later worker');
    } finally { retryResult.resolve({ runId: 'cleanup', status: 'finished', promptCompleted: true }); shutdown.abort(); await driver; }
  });

  it('reports a retained batch when the existing error policy stops at max turns', async () => {
    const queue = new SessionEventQueue();
    const worker: SessionEvent = { type: 'worker.completed', result: { name: 'worker', acpSessionId: 'session-1', status: 'finished', result: 'private worker body' } };
    queue.enqueue(worker);
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const shutdown = new AbortController();
    const first = vi.fn().mockResolvedValue({ runId: 'first', status: 'error', error: { code: 'transport', message: 'network error' } });
    const resumedSend = vi.fn().mockResolvedValue({ runId: 'retry', status: 'finished' });
    const original = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: resumedSend, close: vi.fn() });
    const blocked = vi.fn();
    const options = createDriverOptions({ eventQueue: queue, conductor: original, maxTurns: 1, stopOnUnansweredInput: true });
    const previous = await prepareTurnBlockedRecovery(options, lifecycle);
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options,
      skipInitialSend: true, continueOnConductorError: false, operatorCanInspectRecovery: false,
      resumeStore: { sendCount: 2, autonomousTurns: previous.autonomousTurns, lastSendResult: { runId: 'first', status: 'error' }, lastDispatchesThisTurn: 0 },
      shutdownSignal: shutdown.signal, dispatchLifecycle: lifecycle, onRecoveryTurnBlocked: blocked }), shutdown);
    expect(result.stopReason).toBe('error');
    expect(blocked).toHaveBeenCalledWith({ batchId: 'normal-1', stopped: true });
    expect(JSON.stringify(blocked.mock.calls)).not.toContain('private worker body');
    expect(resumedSend).not.toHaveBeenCalled();
    expect(lifecycle.agentStatus).toBe('unknown');
    expect(lifecycle.originalMember(lifecycle.normalRecovery()!.members[0]!)).toBe(worker);
  });

  it('reports an undelivered retained batch even if the existing loop result is completed', async () => {
    const queue = new SessionEventQueue();
    const worker: SessionEvent = { type: 'worker.completed', result: { name: 'worker', acpSessionId: 'session-1', status: 'finished', result: 'worker' } };
    queue.enqueue(worker);
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const pipeline = new PermissionPipeline({});
    const shutdown = new AbortController();
    const first = vi.fn().mockResolvedValue({ runId: 'failed', status: 'error', error: { code: 'transport', message: 'network error' } });
    const resumed = vi.fn().mockResolvedValue({ runId: 'permission', status: 'finished', promptCompleted: true });
    const original = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: resumed, close: vi.fn() });
    const blocked = vi.fn();
    const options = createDriverOptions({ eventQueue: queue, conductor: original, permissionPipeline: pipeline, maxTurns: 1, stopOnUnansweredInput: true });
    const previous = await prepareTurnBlockedRecovery(options, lifecycle);
    const driver = runConductorSessionDriver({ ...options,
      skipInitialSend: true, continueOnConductorError: true, shutdownSignal: shutdown.signal,
      resumeStore: { sendCount: 2, autonomousTurns: previous.autonomousTurns, lastSendResult: { runId: 'failed', status: 'error' }, lastDispatchesThisTurn: 0 },
      dispatchLifecycle: lifecycle, onRecoveryTurnBlocked: blocked });
    try {
      await vi.waitFor(() => expect(blocked).toHaveBeenCalledWith({ batchId: 'normal-1', stopped: false }));
      queue.enqueue(createPendingPermissionEvent(pipeline, 'completed-while-worker-held'));
      const result = await awaitDriverWithTimeout(driver, shutdown);
      expect(result.stopReason).toBe('completed');
      expect(result.lastSendResult.status).toBe('finished');
      expect(blocked).toHaveBeenLastCalledWith({ batchId: 'normal-1', stopped: true });
      const warning = formatRecoveryTurnBlockedWarning('normal-1', true);
      expect(warning).toContain('配達は確認されておらず');
      expect(warning).toContain('process 終了後に保持 batch は復元されません');
      expect(resumed).toHaveBeenCalledOnce();
      expect(lifecycle.originalMember(lifecycle.normalRecovery()!.members[0]!)).toBe(worker);
    } finally { shutdown.abort(); await driver; }
  });

  it('waits without spinning on an ineligible queue and retains hold through operator input', async () => {
    const queue = new SessionEventQueue();
    const worker: SessionEvent = { type: 'worker.completed', result: { name: 'worker', acpSessionId: 'session-1', status: 'finished', result: 'original worker' } };
    const later: SessionEvent = { type: 'worker.completed', result: { name: 'later', acpSessionId: 'session-2', status: 'finished', result: 'held worker' } };
    queue.enqueue(worker);
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const hold = createDispatchHoldState();
    const shutdown = new AbortController();
    const first = vi.fn().mockResolvedValue({ runId: 'failed', status: 'error', error: { code: 'transport', message: 'network error' } });
    const resumed = vi.fn().mockResolvedValue({ runId: 'resumed', status: 'finished', promptCompleted: true });
    const original = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: resumed, close: vi.fn() });
    const blocked = vi.fn();
    const options = createDriverOptions({ eventQueue: queue, conductor: original, maxTurns: 1 });
    const previous = await prepareTurnBlockedRecovery(options, lifecycle);
    let subscriptions = 0;
    const subscribe = lifecycle.subscribe.bind(lifecycle);
    vi.spyOn(lifecycle, 'subscribe').mockImplementation(listener => { subscriptions++; return subscribe(listener); });
    const driver = runConductorSessionDriver({ ...options,
      skipInitialSend: true, continueOnConductorError: true, continueAfterIssueLoopStop: true,
      resumeStore: { sendCount: 2, autonomousTurns: previous.autonomousTurns, lastSendResult: { runId: 'failed', status: 'error' }, lastDispatchesThisTurn: 0 },
      shutdownSignal: shutdown.signal, dispatchLifecycle: lifecycle, dispatchHoldState: hold, onRecoveryTurnBlocked: blocked });
    try {
      await vi.waitFor(() => expect(blocked).toHaveBeenCalledWith({ batchId: 'normal-1', stopped: false }));
      const before = subscriptions;
      hold.dispatchHold = true;
      queue.enqueue(later);
      lifecycle.wake();
      await vi.waitFor(() => {
        expect(visibleHeldEvents(hold)).toContain(later);
        expect(subscriptions).toBeGreaterThan(before);
      });
      const waiting = subscriptions;
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(subscriptions).toBe(waiting);
      expect(resumed).not.toHaveBeenCalled();
      queue.enqueue({ type: 'operator.message', text: 'resume under hold', delivery: 'next' });
      await vi.waitFor(() => expect(resumed).toHaveBeenCalledOnce());
      expect(hold.dispatchHold).toBe(true);
      expect(lifecycle.normalRecovery()?.batchId).toBe('normal-1');
      hold.dispatchHold = false;
      lifecycle.wake();
      await vi.waitFor(() => expect(resumed).toHaveBeenCalledTimes(2));
      expect(String(resumed.mock.calls[1]![0])).toContain('original worker');
      expect(visibleHeldEvents(hold)).toContain(later);
    } finally { shutdown.abort(); await driver; }
  });

  it.each([false, true])('applies the CLI-default loop policy at the turn limit with inspection=%s', async (operatorCanInspectRecovery) => {
    const queue = new SessionEventQueue();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const shutdown = new AbortController();
    const first = vi.fn().mockResolvedValueOnce({ runId: 'initial', status: 'finished', promptCompleted: true })
      .mockResolvedValueOnce({ runId: 'one', status: 'finished', promptCompleted: true })
      .mockResolvedValueOnce({ runId: 'two', status: 'finished', promptCompleted: true })
      .mockResolvedValueOnce({ runId: 'three', status: 'finished', promptCompleted: true })
      .mockResolvedValueOnce({ runId: 'failed', status: 'error', error: { code: 'transport', message: 'network error' } });
    const retry = vi.fn().mockResolvedValue({ runId: 'retry', status: 'finished' });
    const original = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: retry, close: vi.fn() });
    const blocked = vi.fn();
    const prepareShutdown = new AbortController();
    const reconnect = lifecycle.automaticReconnectSucceeded.bind(lifecycle);
    const applied = vi.spyOn(lifecycle, 'automaticReconnectSucceeded').mockImplementation(correlation => {
      reconnect(correlation);
      prepareShutdown.abort();
    });
    const options = createDriverOptions({ eventQueue: queue, conductor: original, maxTurns: 5 });
    const preparation = runConductorSessionDriver({ ...options, operatorCanInspectRecovery,
      continueAfterIssueLoopStop: true, continueOnConductorError: true,
      shutdownSignal: prepareShutdown.signal, dispatchLifecycle: lifecycle });
    try {
      await vi.waitFor(() => expect(options.onSendComplete).toHaveBeenCalledTimes(1));
      for (let i = 0; i < 4; i++) {
        queue.enqueue({ type: 'worker.completed', result: { name: `worker-${i}`, acpSessionId: `session-${i}`, status: 'finished', result: 'worker' } });
        await vi.waitFor(() => expect(options.onSendComplete).toHaveBeenCalledTimes(i + 2));
      }
      const previous = await awaitDriverWithTimeout(preparation, prepareShutdown);
      expect(previous.autonomousTurns).toBe(4);
      const result = await awaitDriverWithTimeout(runConductorSessionDriver({ ...options, maxTurns: 4, operatorCanInspectRecovery,
        skipInitialSend: true, resumeStore: { sendCount: 5, autonomousTurns: previous.autonomousTurns, lastSendResult: { runId: 'failed', status: 'error' }, lastDispatchesThisTurn: 0 },
        shutdownSignal: shutdown.signal, dispatchLifecycle: lifecycle, onRecoveryTurnBlocked: blocked }), shutdown);
      expect(blocked).toHaveBeenCalledWith({ batchId: 'normal-5', stopped: true });
      expect(applied).toHaveBeenCalledWith({ batchId: 'normal-5', attemptId: '5', generation: 1 });
      expect(result.stopReason).toBe('error');
      expect(result.lastSendResult.status).toBe('error');
      expect(retry).not.toHaveBeenCalled();
      expect(lifecycle.agentStatus).toBe('unknown');
      expect(lifecycle.normalRecovery()?.batchId).toBe('normal-5');
    } finally { prepareShutdown.abort(); shutdown.abort(); await preparation; }
  });

  it('retries the same normal members after a correlated automatic reconnect without a TTY', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'original member', delivery: 'next' });
    const first = vi.fn().mockResolvedValue({ runId: 'first', status: 'error', error: { message: 'network error' } });
    const retried = vi.fn().mockResolvedValue({ runId: 'retry', status: 'finished', result: 'ok' });
    const conductor = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: retried, close: vi.fn() });
    const shutdown = new AbortController();
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
      continueOnConductorError: true, operatorCanInspectRecovery: false, shutdownSignal: shutdown.signal,
    }), shutdown);
    expect(first).toHaveBeenCalledOnce();
    expect(retried).toHaveBeenCalledOnce();
    expect(String(retried.mock.calls[0]![0])).toContain('original member');
    expect(String(retried.mock.calls[0]![0])).toContain('先行 attempt 1 の送信結果は不明');
    expect(result.stopReason).toBe('completed');
  });

  it.each([true, false])('keeps correlated automatic recovery independent of inspection availability (%s)', async (operatorCanInspectRecovery) => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'same owner', delivery: 'next' });
    const first = vi.fn().mockResolvedValue({ runId: 'first', status: 'error', error: { message: 'network error' } });
    const retried = vi.fn().mockResolvedValue({ runId: 'retry', status: 'finished', result: 'ok' });
    const conductor = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: retried, close: vi.fn() });
    const inbox = new ConductorRecoveryInbox();
    const commit = vi.spyOn(inbox, 'commit').mockReturnValueOnce(undefined);
    const diagnostic = vi.fn(() => { throw new Error('inspection observer failed'); });
    const shutdown = new AbortController();
    try {
      const result = await awaitDriverWithTimeout(runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
        continueOnConductorError: true, operatorCanInspectRecovery, shutdownSignal: shutdown.signal,
        recoveryInbox: inbox, onRetainedNormalBatch: diagnostic,
      }), shutdown);
      expect(first).toHaveBeenCalledOnce();
      expect(retried).toHaveBeenCalledOnce();
      expect(String(retried.mock.calls[0]![0])).toContain('same owner');
      expect(commit).toHaveBeenCalledTimes(operatorCanInspectRecovery ? 1 : 0);
      expect(diagnostic).toHaveBeenCalledTimes(operatorCanInspectRecovery ? 1 : 0);
      expect(result.stopReason).toBe('completed');
    } finally { inbox.dispose(); }
  });

  it('reconnects a failed normal batch explicitly and retries its original members', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'manual recovery member', delivery: 'next' });
    const first = vi.fn().mockResolvedValue({ runId: 'failed', status: 'error', error: { message: 'unclassified' } });
    const retried = vi.fn().mockResolvedValue({ runId: 'retry', status: 'finished', result: 'ok' });
    const conductor = { agentId: 'agent-1', send: first, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue({ agentId: 'agent-1', send: retried, close: vi.fn() });
    const shutdown = new AbortController();
    const result = await awaitDriverWithTimeout(runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
      continueOnConductorError: true, operatorCanInspectRecovery: false, shutdownSignal: shutdown.signal,
      onSendComplete: info => { if (info.runId === 'failed') eventQueue.enqueue({ type: 'operator.reconnect' }); },
    }), shutdown);
    expect(mockResume).toHaveBeenCalledOnce();
    expect(retried).toHaveBeenCalledOnce();
    expect(String(retried.mock.calls[0]![0])).toContain('manual recovery member');
    expect(String(retried.mock.calls[0]![0])).toContain('先行 attempt 1 の送信結果は不明');
    expect(result.stopReason).toBe('completed');
  });

  it.each(['pi', 'cursor'] as const)('adds reflection once to the next existing %s input and resets after operator input', async (backend) => {
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const send = vi.fn().mockResolvedValue({ runId: 'run', status: 'finished', promptCompleted: true, result: 'ok' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const onSendComplete = vi.fn();
    const driver = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, maxTurns: 0 }),
      recoveryBackend: backend,
      reflection: { intervalTurns: 2, message: '考え直す' },
      shutdownSignal: shutdown.signal,
      continueAfterIssueLoopStop: true,
      onSendComplete,
    });
    const worker = (): SessionEvent => ({
      type: 'worker.completed',
      result: { name: 'implementer', acpSessionId: 'worker-session', status: 'finished', result: 'done' },
    });
    const recovery = (): SessionEvent => ({
      type: 'conductor.recovery.report', recoveryId: 'recovery',
      failedDispatch: { sendCount: 1, runId: 'run', sourceKey: 'worker', eventTypes: [], eventCount: 0, eventReferences: [], eventReferencesTruncated: false },
      failure: { kind: 'pi_api_key_resolution', automaticRetryAttempts: 0, toolCallStarted: false },
      reconnect: { kind: 'manual', succeeded: true },
    });
    let count = 1;
    const dispatch = async (event: SessionEvent) => {
      eventQueue.enqueue(event);
      count += 1;
      await vi.waitFor(() => expect(onSendComplete).toHaveBeenCalledTimes(count), { timeout: 1000 });
    };
    try {
      await vi.waitFor(() => expect(onSendComplete).toHaveBeenCalledTimes(1)); // initial = 1
      await dispatch(worker()); // 2
      expect(send.mock.calls[1]![0]).not.toContain('考え直す');
      await dispatch(recovery()); // 2, consumes reminder
      await dispatch(recovery()); // 2, no duplicate
      await dispatch(worker()); // 3
      await dispatch(worker()); // 4
      await dispatch({ type: 'operator.message', text: '優先する指示' }); // 0, consumes 4
      await dispatch(worker()); // 1
      await dispatch(worker()); // 2
      await dispatch(worker()); // 3, consumes 2
      expect(onSendComplete.mock.calls.map(([info]) => info.autonomousTurns)).toEqual([1, 2, 2, 2, 3, 4, 0, 1, 2, 3]);
      expect(send.mock.calls.map(([message]) => String(message).includes('考え直す'))).toEqual([false, false, true, false, false, false, true, false, false, true]);
      expect(send.mock.calls[6]![0]).toContain('優先する指示');
      expect(onSendComplete.mock.calls[6]![0].inbound).toContain('考え直す');
      expect(send).toHaveBeenCalledTimes(10); // no notification-only dispatch
    } finally {
      shutdown.abort();
      await driver;
    }
  });

  it.each([false, true])('leaves maxTurns eligibility unchanged (reflection enabled: %s)', async (enabled) => {
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const send = vi.fn().mockResolvedValue({ runId: 'run', status: 'finished', promptCompleted: true, result: 'ok' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const options = createDriverOptions({ eventQueue, conductor, maxTurns: 1 });
    const driver = runConductorSessionDriver({ ...options, ...(enabled ? { reflection: { intervalTurns: 1, message: 'reminder' } } : {}), shutdownSignal: shutdown.signal, continueAfterIssueLoopStop: true });
    try {
      await vi.waitFor(() => expect(options.onSendComplete).toHaveBeenCalledTimes(1));
      eventQueue.enqueue({ type: 'worker.completed', result: { name: 'worker', acpSessionId: 's', status: 'finished', result: 'done' } });
      eventQueue.enqueue({ type: 'operator.message', text: 'continue' });
      await vi.waitFor(() => expect(options.onSendComplete).toHaveBeenCalledTimes(3));
      expect(send.mock.calls.map(([message]) => String(message).includes('## 振り返り'))).toEqual([false, enabled, false]);
      expect(send.mock.calls[1]![0]).toContain('continue');
    } finally { shutdown.abort(); await driver; }
  });

  it('runs initial send then stops when conductor finishes', async () => {
    const onSendStarted = vi.fn();
    const onConductorInbound = vi.fn();
    const send = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    const conductor = {
      agentId: 'agent-1',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();

    const result = await runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      onConductorInbound,
      onSendStarted,
    });

    expect(onConductorInbound).toHaveBeenCalledWith({
      triggers: 1,
      sources: ['initial'],
    });

    expect(onSendStarted).toHaveBeenCalledWith({
      sendCount: 1,
      dispatchSource: 'initial',
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toBe('compiled conductor system prompt');
    expect(result.sendCount).toBe(1);
    expect(result.stopReason).toBe('completed');
  });

  it('releases an inbox reservation when shutdown arrives after selection but before lease', async () => {
    const shutdown = new AbortController();
    const eventQueue = new SessionEventQueue();
    const operatorMessage: SessionEvent = {
      type: 'operator.message',
      text: 'keep queued on shutdown',
    };
    eventQueue.enqueue(operatorMessage);
    const recoveryInbox = new ConductorRecoveryInbox();
    const reserve = recoveryInbox.reserve.bind(recoveryInbox);
    const reserveSpy = vi
      .spyOn(recoveryInbox, 'reserve')
      .mockImplementation((inputTexts) => {
        const result = reserve(inputTexts);
        shutdown.abort();
        return result;
      });
    const releaseSpy = vi.spyOn(recoveryInbox, 'release');
    const send = vi.fn();
    const conductor = {
      agentId: 'agent-1',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;

    try {
      const result = await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }),
        skipInitialSend: true,
        operatorCanInspectRecovery: true,
        recoveryInbox,
        shutdownSignal: shutdown.signal,
      });

      const reservationResult = reserveSpy.mock.results[0]?.value;
      expect(reservationResult).toMatchObject({ ok: true });
      expect(reservationResult.reservation).toBeDefined();
      expect(releaseSpy).toHaveBeenCalledExactlyOnceWith(
        reservationResult.reservation,
      );
      expect(releaseSpy.mock.results[0]?.value).toBe(true);
      expect(eventQueue.snapshot()).toEqual([operatorMessage]);
      expect(send).not.toHaveBeenCalled();
      expect(result.stopReason).toBe('interrupted');
    } finally {
      recoveryInbox.dispose();
    }
  });

  it('releases the reservation and retains the selected event when beginSend rejects a mutated payload', async () => {
    const eventQueue = new SessionEventQueue();
    const operatorMessage = { type: 'operator.message' as const, text: 'keep on validation failure' };
    eventQueue.enqueue(operatorMessage);
    const recoveryInbox = new ConductorRecoveryInbox();
    const reserve = recoveryInbox.reserve.bind(recoveryInbox);
    const reserveSpy = vi.spyOn(recoveryInbox, 'reserve').mockImplementation((texts) => {
      const result = reserve(texts);
      Object.assign(operatorMessage, { invalid: () => undefined });
      return result;
    });
    const releaseSpy = vi.spyOn(recoveryInbox, 'release');
    const send = vi.fn();
    const shutdown = new AbortController();
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;

    try {
      await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }),
        skipInitialSend: true,
        operatorCanInspectRecovery: true,
        recoveryInbox, shutdownSignal: shutdown.signal,
        onUnsentDispatchBatch: () => shutdown.abort(),
      });
      const result = reserveSpy.mock.results[0]?.value;
      if (!result?.ok || !result.reservation) throw new Error('expected reservation');
      expect(releaseSpy).toHaveBeenCalledExactlyOnceWith(result.reservation);
      expect(releaseSpy.mock.results[0]?.value).toBe(true);
      const retained = listUnsentAttention().at(-1)!;
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(operatorMessage);
      expect(eventQueue.snapshot()).toEqual([]);
      expect(send).not.toHaveBeenCalled();
    } finally {
      recoveryInbox.dispose();
    }
  });

  it('isolates a selection even when the reservation notification mutates and throws', async () => {
    const event = { type: 'operator.message' as const, text: 'reservation notification' };
    const eventQueue = new SessionEventQueue(); eventQueue.enqueue(event);
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const shutdown = new AbortController();
    const send = vi.fn();
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const unsubscribe = inbox.subscribe(() => { Object.assign(event, { invalid: Infinity }); throw new Error('notification failed'); });
    try {
      await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true, operatorCanInspectRecovery: true,
        recoveryInbox: inbox, dispatchLifecycle: lifecycle, shutdownSignal: shutdown.signal,
        onUnsentDispatchBatch: () => shutdown.abort(),
      });
      const retained = listUnsentAttention().at(-1)!;
      expect(retained.reason).toBe('invalid-boundary-before-send');
      expect(retained.attemptId).toBeUndefined();
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(event);
      expect(eventQueue.snapshot()).toEqual([]);
      expect(lifecycle.state).toBe('ready');
      expect(lifecycle.canDispatch).toBe(true);
      expect(send).not.toHaveBeenCalled();
      unsubscribe();
      const slots = Array.from({ length: 4 }, () => inbox.reserve(['next']));
      expect(slots.every(slot => slot.ok)).toBe(true);
      for (const slot of slots) if (slot.ok && slot.reservation) inbox.release(slot.reservation);
    } finally { unsubscribe(); inbox.dispose(); }
  });

  it('sends normally when a valid metadata mutation does not change the prepared input', async () => {
    const event = { type: 'operator.message' as const, text: 'unchanged input' };
    const eventQueue = new SessionEventQueue(); eventQueue.enqueue(event);
    const inbox = new ConductorRecoveryInbox();
    const shutdown = new AbortController();
    const send = vi.fn().mockResolvedValue({ runId: 'valid', status: 'finished' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const unsent = vi.fn();
    try {
      await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true, recoveryInbox: inbox,
        operatorCanInspectRecovery: true, shutdownSignal: shutdown.signal, onUnsentDispatchBatch: unsent,
        onSendStarted: () => Object.assign(event, { metadata: 'valid' }),
        onDispatchBatchSettled: () => shutdown.abort(),
      });
      expect(send).toHaveBeenCalledOnce();
      expect(unsent).not.toHaveBeenCalled();
      expect(eventQueue.snapshot()).toEqual([]);
    } finally { inbox.dispose(); }
  });

  it('retains a selected event if onSendStarted makes it invalid before the provider send', async () => {
    const event = { type: 'operator.message' as const, text: 'must remain recoverable' };
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue(event);
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const send = vi.fn();
    const settled = vi.fn();
    const shutdown = new AbortController();
    let failure: Error & { cleanupError?: unknown };
    const unsent = vi.fn(({ error }: { error: Error }) => { failure = error; shutdown.abort(); throw new Error('notification failed'); });
    const release = vi.spyOn(inbox, 'release');
    const later = { type: 'operator.message' as const, text: 'arrived during callback' };
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    try {
      await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
        operatorCanInspectRecovery: true, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        shutdownSignal: shutdown.signal, onDispatchBatchSettled: settled, onUnsentDispatchBatch: unsent,
        onSendStarted: () => { eventQueue.enqueue(later); Object.assign(event, { invalid: Infinity }); },
      });
      const retained = listUnsentAttention().at(-1)!;
      expect(failure!.message).toContain(retained.id);
      expect(failure!.message).toContain('not sent');
      expect(failure!.message).toContain('invalid-boundary-before-send');
      expect(failure!.cleanupError).toEqual(expect.any(Error));
      expect(retained).toMatchObject({ attemptId: '1', location: 'process-memory', outcome: 'not-sent' });
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(event);
      expect(send).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
      expect(lifecycle.state).toBe('ready');
      expect(lifecycle.canDispatch).toBe(true);
      expect(settled).not.toHaveBeenCalled();
      expect(unsent).toHaveBeenCalledOnce();
      expect(eventQueue.snapshot()).toEqual([later]);
    } finally { inbox.dispose(); }
  });

  it('isolates a pre-send rejection and sends a later input without confirmation', async () => {
    const rejected = { type: 'operator.message' as const, text: 'rejected input' };
    const later = { type: 'operator.message' as const, text: 'later input' };
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue(rejected);
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const shutdown = new AbortController();
    const send = vi.fn().mockResolvedValue({ runId: 'later', status: 'finished' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const unsent = vi.fn(() => eventQueue.enqueue(later));
    let firstStart = true;
    try {
      await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
        operatorCanInspectRecovery: true, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        shutdownSignal: shutdown.signal, onUnsentDispatchBatch: unsent,
        onSendStarted: () => {
          if (firstStart) {
            firstStart = false;
            Object.assign(rejected, { invalid: Infinity });
          }
        },
        onDispatchBatchSettled: () => shutdown.abort(),
      });
      expect(unsent).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledOnce();
      expect(String(send.mock.calls[0]?.[0])).toContain('later input');
      expect(String(send.mock.calls[0]?.[0])).not.toContain('rejected input');
      const retained = listUnsentAttention().at(-1)!;
      expect(retained.attemptId).toBe('1');
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(rejected);
    } finally { inbox.dispose(); }
  });

  it('aborts a Pi pre-prompt rejection and isolates its original input without a result', async () => {
    const rejected = { type: 'operator.message' as const, text: 'not invoked' };
    const later = { type: 'operator.message' as const, text: 'later independent input' };
    const eventQueue = new SessionEventQueue(); eventQueue.enqueue(rejected);
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const abort = vi.spyOn(lifecycle, 'abortUnsent');
    const shutdown = new AbortController();
    const send = vi.fn().mockResolvedValueOnce({ runId: 'closed', status: 'error', invocation: 'not-invoked' })
      .mockResolvedValueOnce({ runId: 'later', status: 'finished' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const options = createDriverOptions({ eventQueue, conductor });
    const settled = vi.fn(() => shutdown.abort());
    try {
      await runConductorSessionDriver({
        ...options, skipInitialSend: true, operatorCanInspectRecovery: true,
        recoveryInbox: inbox, dispatchLifecycle: lifecycle, shutdownSignal: shutdown.signal,
        onUnsentDispatchBatch: () => eventQueue.enqueue(later), onDispatchBatchSettled: settled,
      });
      expect(abort).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledTimes(2);
      expect(String(send.mock.calls[1]![0])).toContain(later.text);
      expect(String(send.mock.calls[1]![0])).not.toContain(rejected.text);
      expect(options.onSendComplete).toHaveBeenCalledOnce();
      expect(options.onSendComplete.mock.calls[0]![0]).toMatchObject({ runId: 'later' });
      expect(settled).toHaveBeenCalledOnce();
      const retained = listUnsentAttention().at(-1)!;
      expect(retained.attemptId).toBe('1');
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(rejected);
      expect(inbox.list()).toEqual([]);
      expect(lifecycle.agentStatus).toBe('succeeded');
    } finally { inbox.dispose(); }
  });

  it('stops before sending the initial Issue material when already interrupted', async () => {
    const eventQueue = new SessionEventQueue();
    const send = vi.fn();
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    shutdown.abort();
    const result = await runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, initialPrompt: 'ISSUE_MATERIAL_SENTINEL' }),
      recoveryBackend: 'pi', shutdownSignal: shutdown.signal,
    });
    expect(result.stopReason).toBe('interrupted');
    expect(send).not.toHaveBeenCalled();
  });

  it('aborts an initial pre-prompt rejection without recording a send result', async () => {
    const eventQueue = new SessionEventQueue();
    const send = vi.fn().mockResolvedValue({ runId: 'closed', status: 'error', invocation: 'not-invoked' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const options = createDriverOptions({ eventQueue, conductor, initialPrompt: 'ISSUE_MATERIAL_SENTINEL' });
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    await expect(runConductorSessionDriver({ ...options, recoveryBackend: 'pi', dispatchLifecycle: lifecycle }))
      .rejects.toThrow('rejected before backend invocation');
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toContain('ISSUE_MATERIAL_SENTINEL');
    expect(lifecycle.agentStatus).toBe('unknown');
    expect(lifecycle.state).toBe('ready');
    expect(options.onSendComplete).not.toHaveBeenCalled();
  });

  it('settles the selected receipt if a reservation notification invalidates its shared event', async () => {
    const event = { type: 'operator.message' as const, text: 'before reserve' };
    const eventQueue = new SessionEventQueue(); eventQueue.enqueue(event);
    const inbox = new ConductorRecoveryInbox();
    const reserve = inbox.reserve.bind(inbox);
    vi.spyOn(inbox, 'reserve').mockImplementation(texts => {
      const result = reserve(texts);
      Object.assign(event, { invalid: Infinity });
      return result;
    });
    const release = vi.spyOn(inbox, 'release');
    const send = vi.fn();
    const shutdown = new AbortController();
    const settled = vi.fn(() => shutdown.abort());
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    try {
      await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
        operatorCanInspectRecovery: true, recoveryInbox: inbox, shutdownSignal: shutdown.signal, onUnsentDispatchBatch: settled,
      });
      expect(send).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
      expect(settled).toHaveBeenCalledOnce();
      expect(settled.mock.calls[0]![0]).toMatchObject({ events: [event], error: expect.any(Error) });
      const retained = listUnsentAttention().at(-1)!;
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(event);
      expect(eventQueue.snapshot()).toEqual([]);
    } finally { inbox.dispose(); }
  });

  it('does not send stale formatted input when a shared event changes validly in onSendStarted', async () => {
    const event = { type: 'operator.message' as const, text: 'before' };
    const eventQueue = new SessionEventQueue(); eventQueue.enqueue(event);
    const inbox = new ConductorRecoveryInbox();
    const send = vi.fn();
    const shutdown = new AbortController();
    const settled = vi.fn(() => shutdown.abort());
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    try {
      await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
        operatorCanInspectRecovery: true, recoveryInbox: inbox, shutdownSignal: shutdown.signal, onUnsentDispatchBatch: settled,
        onSendStarted: () => { event.text = 'after'; },
      });
      expect(send).not.toHaveBeenCalled();
      expect(settled).toHaveBeenCalledOnce();
      const retained = listUnsentAttention().at(-1)!;
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(event);
      expect(eventQueue.snapshot()).toEqual([]);
    } finally { inbox.dispose(); }
  });

  it('retains a held event if it becomes invalid before the provider send', async () => {
    const event = { type: 'worker.completed' as const, result: { name: 'worker', acpSessionId: 's', status: 'finished' as const, result: 'held' } };
    const held = createDispatchHoldState();
    held.heldEvents.push(event);
    const eventQueue = new SessionEventQueue();
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const send = vi.fn();
    const shutdown = new AbortController();
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    try {
      await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true, dispatchHoldState: held,
        operatorCanInspectRecovery: true, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
        shutdownSignal: shutdown.signal, onUnsentDispatchBatch: () => shutdown.abort(),
        onSendStarted: () => { Object.assign(event, { invalid: Infinity }); },
      });
      expect(send).not.toHaveBeenCalled();
      expect(lifecycle.state).toBe('ready');
      expect(lifecycle.canDispatch).toBe(true);
      const retained = listUnsentAttention().at(-1)!;
      expect(getUnsentAttentionReferences(retained.id)?.[0]).toBe(event);
      expect(held.heldEvents).toEqual([]);
    } finally { inbox.dispose(); }
  });

  it.each(['finished', 'error'] as const)('preserves %s across post-send mutation and notification failure', async (status) => {
    const event = { type: 'operator.message' as const, text: 'retained operator input' };
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue(event);
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const release = vi.spyOn(inbox, 'release');
    const commit = vi.spyOn(inbox, 'commit');
    let unsubscribe = () => {};
    const result = { runId: 'known-result', status, result: 'actual result' };
    const send = vi.fn(() => {
      Object.assign(event, { invalid: Infinity });
      if (status === 'error') unsubscribe = inbox.subscribe(() => { throw new Error('post-commit notification'); });
      return Promise.resolve(result);
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const delivered = vi.fn();
    const settled = vi.fn();
    try {
      let error: (Error & { sendResult?: unknown }) | undefined;
      try {
        await runConductorSessionDriver({
          ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
          operatorCanInspectRecovery: true, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
          onSendComplete: () => { throw new Error('completion notification'); },
          onWorkerFailuresDelivered: delivered, onDispatchBatchSettled: settled,
        });
      } catch (caught) { error = caught as typeof error; }
      expect(error?.message).toContain(`send result was ${status}`);
      expect(error?.sendResult).toBe(result);
      expect(send).toHaveBeenCalledOnce();
      expect(settled).toHaveBeenCalledExactlyOnceWith({ events: [event], result });
      expect(lifecycle.state).toBe(status === 'finished' ? 'ready' : 'unavailable');
      if (status === 'finished') {
        expect(delivered).toHaveBeenCalledExactlyOnceWith([event]);
        expect(release).toHaveBeenCalledOnce();
        expect(commit).not.toHaveBeenCalled();
      } else {
        expect(delivered).not.toHaveBeenCalled();
        expect(commit).toHaveBeenCalledOnce();
        expect(release).not.toHaveBeenCalled();
        expect(inbox.list()).toHaveLength(1);
      }
    } finally { unsubscribe(); inbox.dispose(); }
  });

  it('continues the leased send through synchronous shutdown reentry after queue removal', async () => {
    const shutdown = new AbortController();
    const eventQueue = new SessionEventQueue();
    const operatorMessage: SessionEvent = {
      type: 'operator.message',
      text: 'send already leased',
    };
    eventQueue.enqueue(operatorMessage);
    const later: SessionEvent = { type: 'operator.message', text: 'arrived after lease' };
    const trace: string[] = [];
    let resolveSend!: (result: { runId: string; status: 'finished'; result: string }) => void;
    const sendGate = new Promise<{ runId: string; status: 'finished'; result: string }>(resolve => { resolveSend = resolve; });
    let resolveLate!: () => void;
    const lateObserved = new Promise<void>(resolve => { resolveLate = resolve; });
    const send = vi.fn().mockImplementation(() => {
      trace.push('agent.send');
      return sendGate;
    });
    const conductor = {
      agentId: 'agent-1',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const markStarted = lifecycle.markSendStarted.bind(lifecycle);
    const markSpy = vi.spyOn(lifecycle, 'markSendStarted').mockImplementation((...args) => {
      trace.push('core.send.started');
      return markStarted(...args);
    });
    const release = vi.spyOn(inbox, 'release');
    const settled = vi.fn();
    const completed = vi.fn();
    const late = vi.fn(() => resolveLate());
    try {
      const result = await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }),
        skipInitialSend: true,
        shutdownSignal: shutdown.signal,
        operatorCanInspectRecovery: true,
        recoveryInbox: inbox,
        dispatchLifecycle: lifecycle,
        onDispatchBatchSettled: settled,
        onSendComplete: completed,
        onLateSendComplete: late,
        onOperatorDispatched: (events) => {
          expect(events).toEqual([operatorMessage]);
          expect(eventQueue.snapshot()).toEqual([]);
          trace.push('queue.removed');
          eventQueue.enqueue(later);
          shutdown.abort();
        },
        onSendStarted: () => { trace.push('send.started'); },
      });

      expect(trace).toEqual(['queue.removed', 'send.started', 'core.send.started', 'agent.send']);
      expect(markSpy).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledOnce();
      expect(result.stopReason).toBe('interrupted');
      expect(eventQueue.snapshot()).toEqual([later]);
      expect(release).toHaveBeenCalledOnce();
      expect(inbox.list()).toEqual([]);
      expect(lifecycle.agentStatus).toBe('failed');
      expect(settled).toHaveBeenCalledOnce();
      expect(settled.mock.calls[0]![0]).toMatchObject({ events: [operatorMessage], error: expect.any(Error) });
      expect(completed).not.toHaveBeenCalled();

      resolveSend({ runId: 'run-operator', status: 'finished', result: 'sent' });
      await lateObserved;
      expect(late).toHaveBeenCalledOnce();
      expect(completed).not.toHaveBeenCalled();
      expect(settled).toHaveBeenCalledOnce();
      expect(eventQueue.snapshot()).toEqual([later]);
      expect(lifecycle.agentStatus).toBe('failed');
    } finally { inbox.dispose(); }
  });

  it('summarizes the sources of a regular conductor inbound batch', async () => {
    const send = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'next' });
    const onConductorInbound = vi.fn();

    await runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      onConductorInbound,
    });

    expect(onConductorInbound).toHaveBeenNthCalledWith(1, {
      triggers: 1,
      sources: ['initial'],
    });
    expect(onConductorInbound).toHaveBeenNthCalledWith(2, {
      triggers: 1,
      sources: ['operator'],
    });
  });

  it('forwards a short backend-specific kickoff without modifying it', async () => {
    const send = vi.fn().mockResolvedValue({
      runId: 'run-pi-kickoff',
      status: 'finished',
      result: 'started',
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const kickoff = `Start the conductor workflow for ${TEST_ISSUE.url}.`;

    await runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue: new SessionEventQueue(),
        conductor,
        initialPrompt: kickoff,
      }),
    });

    expect(send).toHaveBeenCalledWith(kickoff, expect.any(Object));
  });

  it.each(['finished', 'completed', 'running', 'error'] as const)('tracks worker failure delivery after the send settles (%s)', async (status) => {
    const eventQueue = new SessionEventQueue();
    const failure = { type: 'worker.failed' as const, failure: { workerId: 'worker-1', name: 'worker', kind: 'implementer', error: 'round failed', issueUrl: TEST_ISSUE.url } };
    eventQueue.enqueue(failure);
    const send = vi.fn().mockResolvedValueOnce({ runId: 'initial', status: 'finished', result: 'ready' }).mockResolvedValueOnce({ runId: 'failure', status, result: 'handled' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const onWorkerFailuresDelivered = vi.fn(() => shutdown.abort());
    const onWorkerFailuresUnconfirmed = vi.fn(() => shutdown.abort());
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor }), shutdownSignal: shutdown.signal, onWorkerFailuresDelivered, onWorkerFailuresUnconfirmed });
    if (status !== 'error') {
      expect(onWorkerFailuresDelivered).toHaveBeenCalledExactlyOnceWith([failure]);
      expect(onWorkerFailuresUnconfirmed).not.toHaveBeenCalled();
    } else {
      expect(onWorkerFailuresDelivered).not.toHaveBeenCalled();
      expect(onWorkerFailuresUnconfirmed).toHaveBeenCalledExactlyOnceWith(expect.any(String), [failure]);
    }
  });

  it('retains worker failure notification after a matched interrupt without replaying the batch', async () => {
    const eventQueue = new SessionEventQueue();
    const failure = { type: 'worker.failed' as const, failure: { workerId: 'worker-1', name: 'worker', kind: 'implementer', error: 'round failed', issueUrl: TEST_ISSUE.url } };
    eventQueue.enqueue(failure);
    const first = deferred<{ runId: string; status: 'cancelled' }>();
    const send = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce({ runId: 'next', status: 'finished', result: 'done' });
    const cancel = vi.fn().mockResolvedValue(undefined);
    const conductor = { agentId: 'agent-1', send, cancel, close: vi.fn() } as unknown as ConductorAgent;
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const delivered = vi.fn();
    const unconfirmed = vi.fn();
    const shutdown = new AbortController();
    const driver = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
      shutdownSignal: shutdown.signal, dispatchLifecycle: lifecycle,
      onWorkerFailuresDelivered: delivered, onWorkerFailuresUnconfirmed: unconfirmed,
    });
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      expect(enqueueOperatorMessage({ message: 'interrupt', delivery: 'interrupt', conductorTurn: 1,
        eventQueue, sessionLogger: { emit: vi.fn() },
        onOperatorMessageQueued: (event) => { expect(lifecycle.requestInterrupt(event, vi.fn())).toBe('started'); },
      })).toBe(true);
      first.resolve({ runId: 'worker-failure-send', status: 'cancelled' });
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(unconfirmed).toHaveBeenCalledExactlyOnceWith(expect.any(String), [failure]);
      expect(delivered.mock.calls.every(([events]) => !events.includes(failure))).toBe(true);
      expect(String(send.mock.calls[1]![0])).toContain('interrupt');
      expect(String(send.mock.calls[1]![0])).not.toContain('round failed');
    } finally { shutdown.abort(); await driver; }
  });

  it('records an uncertain worker failure before publishing the recovery warning', async () => {
    const eventQueue = new SessionEventQueue();
    const failure = { type: 'worker.failed' as const, failure: { workerId: 'worker-1', name: 'worker', kind: 'implementer', error: 'round failed', issueUrl: TEST_ISSUE.url } };
    eventQueue.enqueue(failure);
    const send = vi.fn().mockResolvedValue({ runId: 'failure', status: 'error', failureOutcome: 'failed', error: { code: 'provider', message: 'not auth' } });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const unconfirmed = vi.fn();
    const attention = vi.fn(() => expect(unconfirmed).toHaveBeenCalledExactlyOnceWith(expect.any(String), [failure]));
    await runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
      onWorkerFailuresUnconfirmed: unconfirmed, onRecoveryAttention: attention });
    expect(attention).toHaveBeenCalledOnce();
  });

  it('drains worker outcome notifications before stopping on an idle queue', async () => {
    const send = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({
      type: 'worker.failed',
      failure: {
        workerId: 'worker-failed',
        name: 'fail-1',
        kind: 'fail',
        error: 'attach failed',
        issueUrl: TEST_ISSUE.url,
      },
    });

    let drainCount = 0;
    const inbox = {
      drain: vi.fn(async () => {
        drainCount += 1;
        if (drainCount === 1) {
          eventQueue.enqueue({
            type: 'worker.completed',
            result: {
              name: 'ping-1',
              kind: 'ping',
              issue: TEST_ISSUE,
              worktree: {
                path: '/tmp/wt',
                branch: 'ensemble/issue-1',
                issue: TEST_ISSUE,
              },
              prompt: 'done',
              promptResult: { stopReason: 'end_turn' },
              acpSessionId: 'sess-1',
              source: 'harness',
            },
          });
        }
      }),
    };
    const options = createDriverOptions({ eventQueue, conductor });
    options.workerSession.inbox = inbox;

    const result = await runConductorSessionDriver(options);

    expect(send).toHaveBeenCalledTimes(3);
    expect(String(send.mock.calls[1]![0])).toContain('worker.failed');
    expect(String(send.mock.calls[2]![0])).toContain('worker.completed');
    expect(inbox.drain).toHaveBeenCalledTimes(2);
    expect(result.stopReason).toBe('completed');
  });

  it('keeps an idle input received during inbox drain queued when the loop stop was already decided', async () => {
    const send = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'done',
    });
    const conductor = {
      agentId: 'agent-1',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const idleMessage: SessionEvent = {
      type: 'operator.message',
      text: 'arrived while draining',
      delivery: 'idle',
    };
    const inbox = {
      drain: vi.fn(async () => {
        eventQueue.enqueue(idleMessage);
      }),
    };
    const options = createDriverOptions({ eventQueue, conductor });
    options.workerSession.inbox = inbox;

    const result = await runConductorSessionDriver(options);

    expect(inbox.drain).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(eventQueue.snapshot()).toEqual([idleMessage]);
    expect(result.stopReason).toBe('completed');
  });

  it('dispatches late worker outcomes before stopping a one-shot session', async () => {
    const eventQueue = new SessionEventQueue();
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'worker outcomes delivered',
      });
    const inbox = {
      drain: vi.fn().mockImplementationOnce(async () => {
        await Promise.resolve();
        eventQueue.enqueue({
          type: 'worker.completed',
          result: {
            name: 'late-worker',
            kind: 'implementer',
            issue: TEST_ISSUE,
            worktree: {
              path: '/tmp/wt',
              branch: 'ensemble/issue-1',
              issue: TEST_ISSUE,
            },
            prompt: 'done',
            promptResult: { stopReason: 'end_turn' },
            acpSessionId: 'sess-completed',
            source: 'harness',
          },
        });
        eventQueue.enqueue({
          type: 'worker.failed',
          failure: {
            name: 'late-worker',
            kind: 'implementer',
            error: 'late failure',
          },
        });
      }).mockResolvedValueOnce(undefined),
    };
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const options = createDriverOptions({
      eventQueue,
      conductor,
      stopOnUnansweredInput: true,
    });
    options.workerSession.inbox = inbox;

    expect(eventQueue.isEmpty()).toBe(true);

    const result = await runConductorSessionDriver(options);

    expect(send).toHaveBeenCalledTimes(2);
    expect(inbox.drain).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[1]![0])).toContain('worker.completed');
    expect(String(send.mock.calls[1]![0])).toContain('worker.failed');
    expect(result.stopReason).toBe('completed');
  });

  it('continues after conductor send when outbound worker dispatches have no completions yet', async () => {
    let outboundDispatches = 0;
    const onSendComplete = vi.fn();
    const send = vi.fn().mockImplementation(async () => {
      outboundDispatches = 2;
      return {
        runId: 'run-1',
        status: 'finished',
        result: 'dispatched workers',
      };
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();

    const resultPromise = runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue,
        conductor,
        runningCount: 0,
      }),
      resetOutboundDispatchesThisSend: () => {
        outboundDispatches = 0;
      },
      getOutboundDispatchesThisSend: () => outboundDispatches,
      onSendComplete,
      shutdownSignal: shutdown.signal,
    });

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledOnce();
    });
    expect(onSendComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        conductorDispatchesThisTurn: 2,
      }),
    );

    let settled = false;
    void resultPromise.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    shutdown.abort();
    const result = await resultPromise;
    expect(result.stopReason).toBe('interrupted');
  });

  it('stops a one-shot session when the SDK run is cancelled', async () => {
    const holdState = createDispatchHoldState();
    holdState.dispatchHold = true;
    holdState.heldEvents.push({
      type: 'worker.completed',
      result: {
        name: 'implementer',
        acpSessionId: 'sess-1',
        status: 'finished',
        result: 'held result',
      },
    });
    const send = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'cancelled',
      result: 'cancelled by SDK',
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();

    const resultPromise = runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue,
        conductor,
        maxTurns: 0,
        stopOnUnansweredInput: true,
      }),
      dispatchHoldState: holdState,
      shutdownSignal: shutdown.signal,
    });
    const result = await awaitDriverWithTimeout(resultPromise, shutdown);

    expect(send).toHaveBeenCalledTimes(1);
    expect(result.lastSendResult.status).toBe('cancelled');
    expect(result.stopReason).toBe('cancelled');
    expect(holdState.heldEvents).toHaveLength(1);
  });

  it('does not wait on held events when a one-shot has an unanswered question', async () => {
    const holdState = createDispatchHoldState();
    holdState.dispatchHold = true;
    holdState.heldEvents.push({
      type: 'worker.completed',
      result: {
        name: 'implementer',
        acpSessionId: 'sess-1',
        status: 'finished',
        result: 'held result',
      },
    });
    const openQuestions = new OpenQuestionRegistry();
    openQuestions.enqueue({
      question: 'Should the one-shot session continue?',
      responseType: 'yes_no',
    });
    const send = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'needs operator',
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();

    const resultPromise = runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue,
        conductor,
        openQuestions,
        maxTurns: 0,
        stopOnUnansweredInput: true,
      }),
      dispatchHoldState: holdState,
      shutdownSignal: shutdown.signal,
    });
    const result = await awaitDriverWithTimeout(resultPromise, shutdown);

    expect(send).toHaveBeenCalledTimes(1);
    expect(result.stopReason).toBe('completed');
    expect(holdState).toMatchObject({ dispatchHold: true });
    expect(holdState.heldEvents).toHaveLength(1);
    expect(openQuestions.openCount).toBe(1);
  });

  it('continues consuming events after the issue loop stops when configured', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'github update handled',
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const onIssueLoopStop = vi.fn();

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      shutdownSignal: shutdown.signal,
      continueAfterIssueLoopStop: true,
      onIssueLoopStop,
    });

    await vi.waitFor(() => expect(onIssueLoopStop).toHaveBeenCalledOnce());
    eventQueue.enqueue({
      type: 'github.update',
      items: [
        {
          id: 'ci:1',
          kind: 'ci.completed',
          summary: 'build passed',
        },
      ],
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onIssueLoopStop).toHaveBeenCalledTimes(2));
    expect(String(send.mock.calls[1]![0])).toContain('## GitHub 更新');
    expect(String(send.mock.calls[1]![0])).toContain('build passed');

    shutdown.abort();
    const result = await driverPromise;
    expect(result.stopReason).toBe('interrupted');
  });

  it('reports only the GitHub update IDs included in each completed send', async () => {
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const onSendComplete = vi.fn();
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'github update handled',
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      shutdownSignal: shutdown.signal,
      continueAfterIssueLoopStop: true,
      onSendComplete,
    });

    await vi.waitFor(() =>
      expect(onSendComplete).toHaveBeenCalledWith(
        expect.objectContaining({ sendCount: 1, githubUpdateIds: [] }),
      ),
    );
    eventQueue.enqueue({
      type: 'github.update',
      items: [
        { id: 'review:10', kind: 'pr.review', summary: 'review' },
        { id: 'ci:sha-1:failed', kind: 'ci.completed', summary: 'failed' },
      ],
    });
    await vi.waitFor(() =>
      expect(onSendComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          sendCount: 2,
          githubUpdateIds: ['review:10', 'ci:sha-1:failed'],
        }),
      ),
    );

    shutdown.abort();
    await driverPromise;
  });

  it('keeps dispatching permission events after a permission-only turn completes', async () => {
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const firstPermission = {
      type: 'permission.pending' as const,
      permission: {
        id: 'permission-first',
        workerId: 'worker-1',
        createdAt: 1,
        request: { toolName: 'Shell', sessionId: 'sess-1' },
      },
    };
    const secondPermission = {
      type: 'permission.pending' as const,
      permission: {
        id: 'permission-second',
        workerId: 'worker-1',
        createdAt: 2,
        request: { toolName: 'Shell', sessionId: 'sess-1' },
      },
    };
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      })
      .mockImplementationOnce(async () => {
        // The worker can issue its next permission immediately after the
        // conductor finishes resolving the previous one.
        await Promise.resolve();
        eventQueue.enqueue(secondPermission);
        return {
          runId: 'run-2',
          status: 'finished',
          result: 'permission handled',
        };
      })
      .mockResolvedValueOnce({
        runId: 'run-3',
        status: 'finished',
        result: 'second permission handled',
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    let postLoopStops = 0;

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, runningCount: 0 }),
      shutdownSignal: shutdown.signal,
      continueAfterIssueLoopStop: true,
      onIssueLoopStop: () => {
        postLoopStops += 1;
        if (postLoopStops === 1) {
          eventQueue.enqueue(firstPermission);
        }
      },
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(String(send.mock.calls[1]![0])).toContain('permission-first');
    expect(String(send.mock.calls[2]![0])).toContain('permission-second');
    expect(postLoopStops).toBeGreaterThanOrEqual(3);

    shutdown.abort();
    const result = await driverPromise;
    expect(result.stopReason).toBe('interrupted');
  });

  it('does not dispatch a cleanup-stale permission before worker.failed', async () => {
    const eventQueue = new SessionEventQueue();
    const permissionPipeline = new PermissionPipeline({
      policy: { allowTools: [], allowReadOnlyTools: false },
    });
    const stalePermission = createPendingPermissionEvent(
      permissionPipeline,
      'permission-stale-queued',
    );
    permissionPipeline.pending.take(stalePermission.permission.id);
    eventQueue.enqueue(stalePermission);
    eventQueue.enqueue({
      type: 'worker.failed',
      failure: {
        workerId: 'worker-1',
        name: 'worker-1',
        kind: 'implementer',
        error: 'worker failed',
        issueUrl: TEST_ISSUE.url,
      },
    });
    const send = vi.fn().mockResolvedValue({
      runId: 'run-failure',
      status: 'finished',
      result: 'failure handled',
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;

    await runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue,
        conductor,
        permissionPipeline,
        isPermissionPending: (id) => permissionPipeline.pending.get(id) !== undefined,
      }),
      skipInitialSend: true,
    });

    expect(send).toHaveBeenCalledOnce();
    expect(String(send.mock.calls[0]![0])).toContain('worker.failed');
    expect(String(send.mock.calls[0]![0])).not.toContain('permission-stale-queued');
  });

  it('prunes a permission cleaned during held release while preserving worker.failed', async () => {
    const eventQueue = new SessionEventQueue();
    const holdState = createDispatchHoldState();
    holdState.dispatchHold = true;
    const permissionPipeline = new PermissionPipeline({
      policy: { allowTools: [], allowReadOnlyTools: false },
    });
    const stalePermission = createPendingPermissionEvent(
      permissionPipeline,
      'permission-stale-held',
    );
    holdState.heldEvents.push(stalePermission, {
      type: 'worker.failed',
      failure: {
        workerId: 'worker-1',
        name: 'worker-1',
        kind: 'implementer',
        error: 'worker failed',
        issueUrl: TEST_ISSUE.url,
      },
    });
    eventQueue.enqueue({ type: 'operator.message', text: 'release' });

    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onBeforeRelease: () => {
        permissionPipeline.pending.take(stalePermission.permission.id);
        pruneStalePermissionEvents({
          state: holdState,
          eventQueue,
          isPermissionPending: (id) =>
            permissionPipeline.pending.get(id) !== undefined,
        });
      },
    });
    const send = vi.fn().mockImplementation(async (message: string) => {
      if (message === 'release') {
        await holdTool.set_dispatch_hold!.execute({ hold: false });
      }
      return {
        runId: `run-${send.mock.calls.length}`,
        status: message === 'release' ? 'running' : 'finished',
        result: message,
      };
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;

    await runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue,
        conductor,
        permissionPipeline,
        isPermissionPending: (id) => permissionPipeline.pending.get(id) !== undefined,
      }),
      dispatchHoldState: holdState,
      skipInitialSend: true,
    });

    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[0]![0])).toBe('release');
    expect(String(send.mock.calls[1]![0])).toContain('worker.failed');
    expect(String(send.mock.calls[1]![0])).not.toContain('permission-stale-held');
    expect(holdState.heldEvents).toEqual([]);
  });

  it('does not rescue a cleanup-stale permission from held max-turns events', async () => {
    const eventQueue = new SessionEventQueue();
    const holdState = createDispatchHoldState();
    const permissionPipeline = new PermissionPipeline({
      policy: { allowTools: [], allowReadOnlyTools: false },
    });
    const stalePermission = createPendingPermissionEvent(
      permissionPipeline,
      'permission-stale-max-turns',
    );
    const livePermission = createPendingPermissionEvent(
      permissionPipeline,
      'permission-live-max-turns',
    );
    permissionPipeline.pending.take(stalePermission.permission.id);
    holdState.heldEvents.push(
      stalePermission,
      livePermission,
      {
        type: 'worker.completed',
        result: {
          name: 'worker-1',
          kind: 'implementer',
          acpSessionId: 'sess-1',
          status: 'finished',
          result: 'held worker result',
        },
      },
    );
    const shutdown = new AbortController();
    const send = vi.fn().mockImplementation(async () => {
      setTimeout(() => shutdown.abort(), 0);
      return {
        runId: 'run-permission',
        status: 'finished',
        result: 'permission handled',
      };
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const options = createDriverOptions({
      eventQueue,
      conductor,
      permissionPipeline,
      isPermissionPending: (id) => permissionPipeline.pending.get(id) !== undefined,
      maxTurns: 1,
    });

    const result = await runConductorSessionDriver({
      ...options,
      shutdownSignal: shutdown.signal,
      dispatchHoldState: holdState,
      skipInitialSend: true,
      resumeStore: {
        sendCount: 1,
        autonomousTurns: 1,
        lastDispatchesThisTurn: 0,
        lastSendResult: {
          runId: 'run-initial',
          status: 'finished',
          result: 'initial',
        },
      },
    });

    expect(send).toHaveBeenCalledOnce();
    expect(String(send.mock.calls[0]![0])).toContain('permission-live-max-turns');
    expect(String(send.mock.calls[0]![0])).not.toContain('permission-stale-max-turns');
    expect(result.stopReason).toBe('interrupted');
  });

  it('dispatches operator.message before worker.completed when both are queued', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'running',
        result: 'working',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'running',
        result: 'operator done',
      })
      .mockResolvedValueOnce({
        runId: 'run-3',
        status: 'finished',
        promptCompleted: true,
        result: 'worker done',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();

    const driverPromise = runConductorSessionDriver(
      createDriverOptions({ eventQueue, conductor, maxTurns: 5 }),
    );

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'worker',
        acpSessionId: 'sess-1',
        status: 'finished',
        result: 'ok',
      },
    });
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'continue please',
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(3);
    expect(String(send.mock.calls[1]![0])).toContain('continue please');
    expect(String(send.mock.calls[2]![0])).toContain('worker.completed');
    expect(result.sendCount).toBe(3);
    expect(result.autonomousTurns).toBe(1);
    expect(result.stopReason).toBe('completed');
  });

  it('dispatches permission.stall after operator.message and permission.pending', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'running',
        result: 'working',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'running',
        result: 'operator handled',
      })
      .mockResolvedValueOnce({
        runId: 'run-3',
        status: 'running',
        result: 'permission handled',
      })
      .mockResolvedValueOnce({
        runId: 'run-4',
        status: 'finished',
        result: 'stall handled',
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();

    eventQueue.enqueue({
      type: 'permission.stall',
      message: 'permission stalled for a long time',
      pendingPermissionIds: ['permission-1'],
      pendingPermissionCount: 1,
      oldestPermissionCreatedAt: 1,
      stallAgeMs: 300_000,
      stallThresholdMs: 300_000,
    });
    eventQueue.enqueue({
      type: 'permission.pending',
      permission: {
        id: 'permission-1',
        workerId: 'worker-1',
        createdAt: 1,
        request: { toolName: 'Shell', sessionId: 'sess-1' },
      },
    });
    eventQueue.enqueue({ type: 'operator.message', text: 'operator takes priority' });
    const result = await runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue,
        conductor,
        maxTurns: 2,
      }),
    });

    expect(send).toHaveBeenCalledTimes(4);
    expect(String(send.mock.calls[1]![0])).toBe('operator takes priority');
    expect(String(send.mock.calls[2]![0])).toContain('permission.pending');
    expect(String(send.mock.calls[3]![0])).toContain('permission.stall');
    expect(result.stopReason).toBe('completed');
  });

  it('dispatches operator.reconnect without sending it to the conductor', async () => {
    const recoveredSend = vi.fn().mockResolvedValue({
      runId: 'run-2',
      status: 'finished',
      result: 'recovered',
    });
    const initialSend = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'finished',
      result: 'waiting',
    });
    const oldClose = vi.fn();
    const resumedClose = vi.fn();
    const conductor = {
      agentId: 'agent-1',
      send: initialSend,
      close: oldClose,
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const onTransportReconnectAttempt = vi.fn();
    const onTransportReconnectComplete = vi.fn();
    mockResume.mockResolvedValue({
      agentId: 'agent-1',
      send: recoveredSend,
      close: resumedClose,
    });

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      shutdownSignal: shutdown.signal,
      continueAfterIssueLoopStop: true,
      sendReconnect: {
        conductorAgentFactory: { create: mockCreate, resume: mockResume },
        conductorOptions: {
          cwd: '/repo',
          systemPrompt: 'compiled conductor system prompt',
        },
        onTransportReconnectAttempt,
        onTransportReconnectComplete,
      },
    });

    await vi.waitFor(() => expect(initialSend).toHaveBeenCalledOnce());
    eventQueue.enqueue({ type: 'operator.reconnect' });
    await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());

    expect(oldClose).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledWith('agent-1', {
      cwd: '/repo',
      systemPrompt: 'compiled conductor system prompt',
    });
    expect(onTransportReconnectAttempt).toHaveBeenCalledWith({
      agentId: 'agent-1',
      source: 'manual',
    });
    expect(onTransportReconnectComplete).toHaveBeenCalledWith({
      agentId: 'agent-1',
      success: true,
      source: 'manual',
    });
    expect(initialSend).toHaveBeenCalledOnce();

    eventQueue.enqueue({ type: 'operator.message', text: 'continue after reconnect' });
    await vi.waitFor(() => expect(recoveredSend).toHaveBeenCalledOnce());
    expect(recoveredSend).toHaveBeenCalledWith(
      'continue after reconnect',
      expect.any(Object),
    );

    shutdown.abort();
    const result = await driverPromise;
    expect(result.stopReason).toBe('interrupted');
  });

  it('freezes operator identity and preserves reconnect, recovery ordering and the independent worker hold', async () => {
    const operatorEvent = {
      type: 'operator.message' as const,
      text: 'generated Open Question context\nprivate operator instruction',
      operatorInput: 'private operator instruction',
    };
    const later = { type: 'operator.message' as const, text: 'later operator instruction' };
    const worker = { type: 'worker.completed' as const, result: {
      name: 'worker', acpSessionId: 'worker-1', status: 'finished' as const, result: 'held worker result',
    } };
    const automaticResume = deferred<ConductorAgent>();
    const manualResume = deferred<ConductorAgent>();
    const recoveryResult = deferred<{ runId: string; status: 'finished'; result: string }>();
    const initialSend = vi.fn().mockResolvedValueOnce({ runId: 'initial', status: 'finished', result: 'ready' })
      .mockImplementationOnce(async () => {
        operatorEvent.operatorInput = 'changed operator instruction';
        return { runId: 'failed', status: 'error', error: { code: 'auth', message: 'authentication failed at /private/secret/provider-token' } };
      });
    const resumedSend = vi.fn().mockReturnValueOnce(recoveryResult.promise)
      .mockResolvedValueOnce({ runId: 'later', status: 'finished', result: 'done' })
      .mockResolvedValueOnce({ runId: 'worker', status: 'finished', result: 'done' });
    const conductor = { agentId: 'agent-1', send: initialSend, close: vi.fn() } as unknown as ConductorAgent;
    const resumed = { agentId: 'agent-1', send: resumedSend, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockReturnValueOnce(automaticResume.promise).mockReturnValueOnce(manualResume.promise);
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const hold = createDispatchHoldState();
    const onRecoveryAttention = vi.fn();
    const dispatched = vi.fn();
    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }), initialPrompt: 'compiled issue system prompt',
      shutdownSignal: shutdown.signal, continueOnConductorError: true, continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true, recoveryBackend: 'cursor', recoveryInbox,
      dispatchLifecycle: lifecycle, dispatchHoldState: hold, onRecoveryAttention, onOperatorDispatched: dispatched,
    });
    try {
      await vi.waitFor(() => expect(initialSend).toHaveBeenCalledOnce());
      eventQueue.enqueue(operatorEvent);
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
      expect(initialSend.mock.calls[1]![0]).toContain('generated Open Question context');
      expect(eventQueue.isEmpty()).toBe(true);
      hold.dispatchHold = true;
      eventQueue.enqueue(later);
      eventQueue.enqueue(worker);
      automaticResume.reject(new Error('reconnect failed'));
      await vi.waitFor(() => expect(lifecycle.state).toBe('unavailable'));
      expect(resumedSend).not.toHaveBeenCalled();
      const [summary] = recoveryInbox.list();
      expect(summary).toMatchObject({ workflow: 'issue', backend: 'cursor', failureClass: 'auth',
        status: 'error', automaticReconnect: { reason: 'auth', succeeded: false }, automaticRetryAttempts: 0, toolCallStarted: false });
      const snapshot = recoveryInbox.get(summary!.recoveryId)!;
      expect(snapshot.inputTexts).toEqual(['private operator instruction']);
      expect(JSON.stringify(snapshot)).not.toContain('compiled issue system prompt');
      expect(JSON.stringify(snapshot)).not.toContain('generated Open Question context');
      expect(JSON.stringify(snapshot)).not.toContain('/private/secret/provider-token');
      expect(JSON.stringify(onRecoveryAttention.mock.calls)).not.toContain('private operator instruction');
      expect(eventQueue.snapshot()).toContain(later);
      eventQueue.enqueue({ type: 'operator.reconnect' });
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledTimes(2));
      expect(resumedSend).not.toHaveBeenCalled();
      manualResume.resolve(resumed);
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledOnce());
      const recovered = dispatched.mock.calls[1]![0][0];
      expect(recovered).not.toBe(operatorEvent);
      expect(lifecycle.originalMember(recovered)).toBe(operatorEvent);
      expect(recovered.operatorInput).toBe('private operator instruction');
      expect(String(resumedSend.mock.calls[0]![0])).toContain('private operator instruction');
      expect(String(resumedSend.mock.calls[0]![0])).toContain('先行 attempt');
      expect(String(resumedSend.mock.calls[0]![0])).not.toContain(later.text);
      expect(eventQueue.snapshot()).toContain(later);
      expect(resumedSend).toHaveBeenCalledOnce();
      recoveryResult.resolve({ runId: 'recovered', status: 'finished', result: 'recovered' });
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledTimes(2));
      expect(String(resumedSend.mock.calls[1]![0])).toContain(later.text);
      expect(String(resumedSend.mock.calls[1]![0])).not.toContain(worker.result.result);
      await vi.waitFor(() => expect(visibleHeldEvents(hold)).toContain(worker));
      expect(resumedSend).toHaveBeenCalledTimes(2);
      hold.dispatchHold = false;
      lifecycle.wake();
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledTimes(3));
      expect(String(resumedSend.mock.calls[2]![0])).toContain(worker.result.result);
      expect(eventQueue.isEmpty()).toBe(true);
    } finally {
      shutdown.abort();
      await driverPromise;
      recoveryInbox.dispose();
    }
  });

  it('does not capture the compiled initial prompt and dispatches queued input after reconnect', async () => {
    const authError = {
      runId: 'run-initial-auth-failed',
      status: 'error',
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    };
    const initialSend = vi.fn().mockResolvedValue(authError);
    const resumedSend = vi.fn().mockResolvedValue({
      runId: 'run-operator-input',
      status: 'finished',
      result: 'continued',
    });
    const conductor = {
      agentId: 'agent-1',
      send: initialSend,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const initialOperatorInput = {
      type: 'operator.message' as const,
      text: 'initial CLI operator input',
      operatorInput: 'initial CLI operator input',
    };
    eventQueue.enqueue(initialOperatorInput);
    mockResume.mockResolvedValueOnce({
      agentId: 'agent-1',
      send: resumedSend,
      close: vi.fn(),
    });

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      initialPrompt: 'compiled Cursor system prompt with private config',
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox,
      dispatchLifecycle: lifecycle,
    });

    try {
      await vi.waitFor(() => expect(initialSend).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
      expect(initialSend).toHaveBeenCalledWith(
        'compiled Cursor system prompt with private config',
        expect.any(Object),
      );
      expect(recoveryInbox.list()).toEqual([]);
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledOnce());
      expect(resumedSend.mock.calls[0]![0]).toBe(
        'initial CLI operator input',
      );
      expect(eventQueue.isEmpty()).toBe(true);
    } finally {
      shutdown.abort();
      await driverPromise;
      recoveryInbox.dispose();
    }
  });

  it('restores the Cursor bootstrap with the next event after initial failure and reconnect', async () => {
    const authError = {
      runId: 'run-initial-auth-failed',
      status: 'error',
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    };
    const rolePrompt = 'compiled Cursor role prompt with private config';
    const issueMaterial = '# Issue 資料（起動時）\nISSUE_MATERIAL_SENTINEL';
    const compiledPrompt = `${rolePrompt}\n\n---\n\n${issueMaterial}`;
    const initialSend = vi.fn().mockResolvedValue(authError);
    const resumedSend = vi.fn().mockResolvedValue({
      runId: 'run-after-bootstrap',
      status: 'finished',
      result: 'continued',
    });
    const conductor = {
      agentId: 'agent-1',
      send: initialSend,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const recoveryInbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const shutdown = new AbortController();
    const operatorInput = {
      type: 'operator.message' as const,
      text: 'initial CLI operator input',
      operatorInput: 'initial CLI operator input',
    };
    eventQueue.enqueue(operatorInput);
    mockResume.mockResolvedValueOnce({
      agentId: 'agent-1',
      send: resumedSend,
      close: vi.fn(),
    });
    const driverOptions = createDriverOptions({ eventQueue, conductor });

    const driverPromise = runConductorSessionDriver({
      ...driverOptions,
      initialPrompt: compiledPrompt,
      recoveryBackend: 'cursor',
      reflection: { intervalTurns: 1, message: 'bootstrap reflection' },
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox,
      dispatchLifecycle: lifecycle,
    });

    try {
      await vi.waitFor(() => expect(initialSend).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
      expect(initialSend).toHaveBeenCalledWith(
        compiledPrompt,
        expect.any(Object),
      );
      expect(recoveryInbox.list()).toEqual([]);
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledOnce());
      const sentMessage = resumedSend.mock.calls[0]![0] as string;
      expect(sentMessage).toContain(compiledPrompt);
      expect(sentMessage.indexOf(rolePrompt)).toBeLessThan(sentMessage.indexOf(issueMaterial));
      expect(sentMessage.match(/ISSUE_MATERIAL_SENTINEL/g)).toHaveLength(1);
      expect(sentMessage.indexOf(issueMaterial)).toBeLessThan(sentMessage.indexOf('## 今回のセッションイベント'));
      expect(sentMessage).toContain('## 今回のセッションイベント');
      expect(sentMessage).toContain(operatorInput.text);
      expect(eventQueue.isEmpty()).toBe(true);
      expect(recoveryInbox.list()).toEqual([]);

      const completion =
        driverOptions.onSendComplete.mock.calls.at(-1)?.[0];
      expect(completion?.inbound).toContain(compiledPrompt);
      // The failed bootstrap did not reach the reflection interval.
      expect(completion?.inbound).not.toContain('bootstrap reflection');
      expect(completion?.historyInbound).toContain(operatorInput.text);
      expect(completion?.historyInbound).not.toContain('bootstrap reflection');
      expect(completion?.historyInbound).not.toContain(compiledPrompt);
    } finally {
      shutdown.abort();
      await driverPromise;
      recoveryInbox.dispose();
    }
  });

  it('holds legacy Cursor bootstrap decisions and recovers the failed batch before later inputs', async () => {
    const compiledPrompt = 'compiled Cursor prompt with private config';
    const firstInput = {
      type: 'operator.message' as const,
      text: 'first fresh instruction',
      operatorInput: 'first fresh instruction',
    };
    const laterInputA = {
      type: 'operator.message' as const,
      text: 'later instruction A',
      operatorInput: 'later instruction A',
    };
    const laterInputB = {
      type: 'operator.message' as const,
      text: 'later instruction B',
      operatorInput: 'later instruction B',
    };
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue(firstInput);
    const conductor = {
      agentId: 'agent-legacy-cursor',
      send: vi.fn(),
      close: vi.fn(),
    } as unknown as ConductorAgent;
    let notifyFirstSendStarted!: () => void;
    const firstSendStarted = new Promise<void>((resolve) => {
      notifyFirstSendStarted = resolve;
    });
    let finishFirstSend!: (result: {
      runId: string;
      status: 'cancelled';
    }) => void;
    const firstSendResult = new Promise<{
      runId: string;
      status: 'cancelled';
    }>((resolve) => {
      finishFirstSend = resolve;
    });
    const send = vi
      .fn()
      .mockImplementationOnce(() => {
        notifyFirstSendStarted();
        return firstSendResult;
      })
      .mockResolvedValueOnce({
        runId: 'run-recovered-input', status: 'finished', result: 'recovered',
      })
      .mockResolvedValueOnce({
        runId: 'run-later-inputs', status: 'finished', result: 'continued',
      });
    conductor.send = send;
    mockResume.mockResolvedValueOnce(conductor);
    const bootstrapState: CursorBootstrapState = { status: 'unknown' };
    const lifecycle = new ConductorDispatchLifecycle();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const onOperatorQueueChanged = vi.fn();
    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      initialPrompt: compiledPrompt,
      skipInitialSend: true,
      recoveryBackend: 'cursor',
      cursorBootstrapState: bootstrapState,
      shutdownSignal: shutdown.signal,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      dispatchLifecycle: lifecycle,
      recoveryInbox,
      onOperatorQueueChanged,
    });

    try {
      await vi.waitFor(() =>
        expect(onOperatorQueueChanged).toHaveBeenCalledOnce(),
      );
      expect(send).not.toHaveBeenCalled();
      expect(eventQueue.snapshot()).toEqual([firstInput]);

      bootstrapState.status = 'saving';
      lifecycle.wake();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(send).not.toHaveBeenCalled();
      expect(eventQueue.snapshot()).toEqual([firstInput]);

      bootstrapState.status = 'incomplete';
      lifecycle.wake();
      await firstSendStarted;
      expect(send).toHaveBeenCalledOnce();
      const firstMessage = send.mock.calls[0]![0] as string;
      expect(firstMessage).toContain(compiledPrompt);
      expect(firstMessage).toContain(firstInput.text);

      eventQueue.enqueue(laterInputA);
      eventQueue.enqueue(laterInputB);
      finishFirstSend({
        runId: 'run-first-fresh-input',
        status: 'cancelled',
      });
      await vi.waitFor(() => expect(lifecycle.state).toBe('unavailable'));
      expect(send).toHaveBeenCalledOnce();
      const failedSnapshot = recoveryInbox.get(recoveryInbox.list()[0]!.recoveryId);
      expect(failedSnapshot?.inputTexts).toEqual([firstInput.text]);
      expect(eventQueue.snapshot()).toEqual([laterInputA, laterInputB]);

      eventQueue.enqueue({ type: 'operator.reconnect' });
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      const recoveredMessage = send.mock.calls[1]![0] as string;
      expect(recoveredMessage).toContain(compiledPrompt);
      expect(recoveredMessage).toContain(firstInput.text);
      expect(recoveredMessage).not.toContain(laterInputA.text);
      expect(recoveredMessage).toContain('先行 attempt');
      const laterMessage = send.mock.calls[2]![0] as string;
      expect(laterMessage).not.toContain(firstInput.text);
      expect(laterMessage.indexOf(laterInputA.text)).toBeLessThan(laterMessage.indexOf(laterInputB.text));
      expect(eventQueue.isEmpty()).toBe(true);
    } finally {
      shutdown.abort();
      await driverPromise;
      recoveryInbox.dispose();
    }
  });

  it('honors assume-complete without adding the compiled prompt to the next event', async () => {
    const compiledPrompt = 'compiled Cursor prompt with private config';
    const inputEvent = {
      type: 'operator.message' as const,
      text: 'new instruction after explicit choice',
      operatorInput: 'new instruction after explicit choice',
    };
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue(inputEvent);
    const send = vi.fn().mockResolvedValue({
      runId: 'run-after-assume-complete',
      status: 'finished',
      result: 'continued',
    });
    const conductor = {
      agentId: 'agent-legacy-cursor-complete',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const bootstrapState: CursorBootstrapState = { status: 'unknown' };
    const lifecycle = new ConductorDispatchLifecycle();
    const shutdown = new AbortController();
    const onOperatorQueueChanged = vi.fn();
    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      initialPrompt: compiledPrompt,
      skipInitialSend: true,
      recoveryBackend: 'cursor',
      cursorBootstrapState: bootstrapState,
      shutdownSignal: shutdown.signal,
      continueAfterIssueLoopStop: true,
      dispatchLifecycle: lifecycle,
      onOperatorQueueChanged,
    });

    try {
      await vi.waitFor(() =>
        expect(onOperatorQueueChanged).toHaveBeenCalledOnce(),
      );
      expect(send).not.toHaveBeenCalled();
      bootstrapState.status = 'complete';
      lifecycle.wake();

      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      expect(send.mock.calls[0]![0]).toContain(inputEvent.text);
      expect(send.mock.calls[0]![0]).not.toContain(compiledPrompt);
    } finally {
      shutdown.abort();
      await driverPromise;
    }
  });

  it.each(['not-installed', 'installed', 'indeterminate'] as const)(
    'retains and recovers the same owner after snapshot commit %s',
    async (location) => {
      const event = { type: 'operator.message' as const, text: 'original private input' };
      const eventQueue = new SessionEventQueue();
      eventQueue.enqueue(event);
      const inbox = new ConductorRecoveryInbox();
      const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
      const reserve = vi.spyOn(inbox, 'reserve');
      const commitOriginal = inbox.commit.bind(inbox);
      const commit = vi.spyOn(inbox, 'commit');
      if (location === 'not-installed') commit.mockReturnValueOnce(undefined);
      else {
        commit.mockImplementationOnce((...args) => {
          commitOriginal(...args);
          throw new Error('commit notification failed');
        });
        if (location === 'indeterminate') {
          vi.spyOn(inbox, 'getCommittedReservation').mockImplementationOnce(() => {
            throw new Error('inspection unavailable');
          });
        }
      }
      const send = vi.fn().mockResolvedValueOnce({ runId: 'original-run', status: 'error', error: { message: 'provider failure' } })
        .mockResolvedValue({ runId: 'recovered', status: 'finished' });
      const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
      mockResume.mockResolvedValue(conductor);
      const shutdown = new AbortController();
      const onRetainedNormalBatch = vi.fn();
      const driver = runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }),
        skipInitialSend: true, operatorCanInspectRecovery: true,
        continueOnConductorError: true, continueAfterIssueLoopStop: true,
        shutdownSignal: shutdown.signal, onRetainedNormalBatch,
        recoveryInbox: inbox, dispatchLifecycle: lifecycle,
      });
      try {
        await vi.waitFor(() => expect(onRetainedNormalBatch).toHaveBeenCalledWith({ batchId: 'normal-1', attemptId: '1', snapshotLocation: location }));
        expect(send).toHaveBeenCalledOnce();
        expect(commit).toHaveBeenCalledOnce();
        expect(eventQueue.isEmpty()).toBe(true);
        const reservationResult = reserve.mock.results[0]!.value;
        if (!reservationResult.ok || !reservationResult.reservation) throw new Error('missing reservation');
        const [reservation, metadata] = commit.mock.calls[0]!;
        expect(reservation.token).toBe(reservationResult.reservation.token);
        const snapshot = inbox.getCommittedReservation(reservation, metadata.recoveryId);
        if (location === 'not-installed') expect(snapshot).toBeUndefined();
        else expect(snapshot?.inputTexts).toEqual([event.text]);
        event.text = 'changed after send';
        expect(lifecycle.inspectNormalBatch('normal-1', '1')?.operatorInputTexts).toEqual(['original private input']);
        eventQueue.enqueue({ type: 'operator.reconnect' });
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
        expect(String(send.mock.calls[1]![0])).toContain('original private input');
        expect(String(send.mock.calls[1]![0])).not.toContain('changed after send');
      } finally {
        shutdown.abort();
        await driver;
        inbox.dispose();
      }
    },
  );

  it.each(['not-installed', 'installed', 'indeterminate'] as const)(
    'accounts for snapshot capacity before retry after %s commit', async (location) => {
      const eventQueue = new SessionEventQueue();
      eventQueue.enqueue({ type: 'operator.message', text: 'original capacity input' });
      const inbox = new ConductorRecoveryInbox();
      for (let i = 0; i < 3; i++) {
        const reserved = inbox.reserve([`prior-${i}`]);
        if (!reserved.ok || !reserved.reservation) throw new Error('reservation missing');
        inbox.commit(reserved.reservation, {
          recoveryId: `prior-${i}`, workflow: 'issue', backend: 'cursor', sendCount: i,
          sourceKey: 'operator', eventTypes: ['operator.message'], status: 'error',
          failureClass: 'auth', automaticRetryAttempts: 0, toolCallStarted: false,
        }, [`prior-${i}`]);
      }
      const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
      const beginNormalSend = vi.spyOn(lifecycle, 'beginNormalSend');
      const commitOriginal = inbox.commit.bind(inbox);
      const commit = vi.spyOn(inbox, 'commit');
      // This fake rejects before installation; no snapshot was installed.
      if (location === 'not-installed') commit.mockReturnValueOnce(undefined);
      else {
        // Even for indeterminate, this fixture really installs before lookup fails;
        // the location label alone does not imply capacity is occupied.
        commit.mockImplementationOnce((...args) => { commitOriginal(...args); throw new Error('after install'); });
        if (location === 'indeterminate') vi.spyOn(inbox, 'getCommittedReservation').mockImplementationOnce(() => { throw new Error('lookup failed'); });
      }
      const reserve = vi.spyOn(inbox, 'reserve');
      const release = vi.spyOn(inbox, 'release');
      const send = vi.fn().mockResolvedValueOnce({ runId: 'failed', status: 'error', error: { message: 'failure' } })
        .mockResolvedValue({ runId: 'recovered', status: 'finished' });
      const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
      mockResume.mockResolvedValue(conductor);
      const shutdown = new AbortController();
      const onRetainedNormalBatch = vi.fn();
      const onRecoveryCapacityBlocked = vi.fn();
      const driver = runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
        operatorCanInspectRecovery: true, continueOnConductorError: true,
        continueAfterIssueLoopStop: true, shutdownSignal: shutdown.signal,
        onRetainedNormalBatch, onRecoveryCapacityBlocked, recoveryInbox: inbox, dispatchLifecycle: lifecycle,
      });
      try {
        await vi.waitFor(() => expect(onRetainedNormalBatch).toHaveBeenCalledWith({ batchId: 'normal-1', attemptId: '1', snapshotLocation: location }));
        const firstReservation = reserve.mock.results[0]!.value;
        if (!firstReservation.ok || !firstReservation.reservation) throw new Error('attempt reservation missing');
        expect(inbox.list()).toHaveLength(location === 'not-installed' ? 3 : 4);
        expect(release).toHaveBeenCalledTimes(location === 'installed' ? 0 : 1);
        eventQueue.enqueue({ type: 'operator.reconnect' });
        if (location !== 'not-installed') {
          await vi.waitFor(() => expect(onRecoveryCapacityBlocked).toHaveBeenCalledOnce());
          expect(send).toHaveBeenCalledOnce();
          expect(lifecycle.normalRecovery()?.members[0]).toMatchObject({ type: 'operator.message', text: 'original capacity input' });
          expect(inbox.remove('prior-0')).toBe(true);
        }
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
        const retryReservation = reserve.mock.results.find((result, index) => index > 0 && result.value.ok && result.value.reservation)?.value;
        if (!retryReservation?.ok || !retryReservation.reservation) throw new Error('retry reservation missing');
        expect(retryReservation.reservation.token).not.toBe(firstReservation.reservation.token);
        expect(beginNormalSend.mock.calls.at(-1)?.[4]).toBe('normal-1');
        expect(String(send.mock.calls[1]![0])).toContain('original capacity input');
        if (location !== 'not-installed') expect(inbox.list().some(item => item.recoveryId.startsWith('conductor-recovery-'))).toBe(true);
      } finally {
        shutdown.abort();
        await driver;
        inbox.dispose();
      }
    },
  );

  it('resumes an owned retry when snapshot TTL frees the existing capacity gate', async () => {
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({ type: 'operator.message', text: 'ttl recovery input' });
    const inbox = new ConductorRecoveryInbox();
    for (let i = 0; i < 3; i++) {
      const reserved = inbox.reserve([`prior-${i}`]);
      if (!reserved.ok || !reserved.reservation) throw new Error('reservation missing');
      inbox.commit(reserved.reservation, { recoveryId: `prior-${i}`, workflow: 'issue', backend: 'pi',
        sendCount: i, sourceKey: 'operator', eventTypes: ['operator.message'], status: 'error',
        failureClass: 'auth', automaticRetryAttempts: 0, toolCallStarted: false }, [`prior-${i}`]);
    }
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const send = vi.fn().mockResolvedValueOnce({ runId: 'failed', status: 'error', error: { message: 'failure' } })
      .mockResolvedValue({ runId: 'recovered', status: 'finished' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    mockResume.mockResolvedValue(conductor);
    const shutdown = new AbortController();
    const onRecoveryCapacityBlocked = vi.fn();
    const driver = runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor }),
      skipInitialSend: true, operatorCanInspectRecovery: true, continueOnConductorError: true,
      continueAfterIssueLoopStop: true, shutdownSignal: shutdown.signal,
      onRecoveryCapacityBlocked, recoveryInbox: inbox, dispatchLifecycle: lifecycle });
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      await vi.waitFor(() => expect(inbox.list()).toHaveLength(4));
      eventQueue.enqueue({ type: 'operator.reconnect' });
      await vi.waitFor(() => expect(onRecoveryCapacityBlocked).toHaveBeenCalledOnce());
      expect(send).toHaveBeenCalledOnce();
      const ownedMembers = lifecycle.normalRecovery()?.members;
      expect(ownedMembers).toBeDefined();
      // list() observes the existing TTL at a future time; expiry notification wakes the driver.
      clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60_000);
      expect(inbox.list()).toEqual([]);
      clock.mockRestore();
      clock = undefined;
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(String(send.mock.calls[1]![0])).toContain('ttl recovery input');
    } finally {
      clock?.mockRestore();
      shutdown.abort();
      await driver;
      inbox.dispose();
    }
  });

  it('continues queued input after no-batch automatic reconnect without TTY confirmation', async () => {
    const authError = {
      runId: 'run-initial-auth-failed',
      status: 'error',
      error: { code: 'auth', message: '/private/secret/provider-token' },
    };
    const initialSend = vi.fn().mockResolvedValue(authError);
    const conductor = {
      agentId: 'agent-1',
      send: initialSend,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const queuedInput = {
      type: 'operator.message' as const,
      text: 'queued input after bootstrap',
      operatorInput: 'queued input after bootstrap',
    };
    eventQueue.enqueue(queuedInput);
    const recoveryInbox = new ConductorRecoveryInbox();
    const onRecoveryAttention = vi.fn();
    const resumedSend = vi.fn().mockResolvedValue({ runId: 'queued', status: 'finished', result: 'ok' });
    mockResume.mockResolvedValueOnce({
      agentId: 'agent-1',
      send: resumedSend,
      close: vi.fn(),
    });

    try {
      const result = await runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }),
        continueOnConductorError: true,
        operatorCanInspectRecovery: false,
        recoveryInbox,
        onRecoveryAttention,
      });

      expect(result.stopReason).toBe('completed');
      expect(initialSend).toHaveBeenCalledOnce();
      expect(mockResume).toHaveBeenCalledOnce();
      expect(resumedSend).toHaveBeenCalledOnce();
      expect(String(resumedSend.mock.calls[0]![0])).toContain(queuedInput.text);
      expect(eventQueue.snapshot()).toEqual([]);
      expect(recoveryInbox.list()).toEqual([]);
      expect(onRecoveryAttention).toHaveBeenCalledWith(
        expect.objectContaining({
          failureClass: 'auth',
        }),
      );
      expect(onRecoveryAttention.mock.calls[0]?.[0]).not.toHaveProperty(
        'snapshot',
      );
      expect(JSON.stringify(onRecoveryAttention.mock.calls)).not.toContain(
        '/private/secret/provider-token',
      );
    } finally {
      recoveryInbox.dispose();
    }
  });

  it('keeps the initial failure and queued input when no-batch reconnect fails', async () => {
    const send = vi.fn().mockResolvedValue({ runId: 'initial', status: 'error', error: { message: 'network error' } });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const queue = new SessionEventQueue();
    const queued = { type: 'operator.message' as const, text: 'must remain queued', delivery: 'next' as const };
    queue.enqueue(queued);
    mockResume.mockRejectedValueOnce(new Error('resume failed'));
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const result = await runConductorSessionDriver({ ...createDriverOptions({ eventQueue: queue, conductor }),
      dispatchLifecycle: lifecycle, continueOnConductorError: false });
    expect(result.stopReason).toBe('error');
    expect(result.lastSendResult).toMatchObject({ runId: 'initial', status: 'error' });
    expect(send).toHaveBeenCalledOnce();
    expect(mockResume).toHaveBeenCalledOnce();
    expect(lifecycle.agentStatus).toBe('failed');
    expect(queue.snapshot()).toEqual([queued]);
  });

  it('keeps a selected input queued when inbox capacity is full and resumes after clear', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-initial',
        status: 'finished',
        result: 'ready',
      })
      .mockResolvedValueOnce({
        runId: 'run-operator',
        status: 'finished',
        result: 'continued',
      });
    const conductor = {
      agentId: 'agent-1',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const recoveryInbox = new ConductorRecoveryInbox();
    const shutdown = new AbortController();
    const onRecoveryCapacityBlocked = vi.fn();
    const operatorEvent = {
      type: 'operator.message' as const,
      text: 'complete operator input',
      operatorInput: 'complete operator input',
    };
    eventQueue.enqueue(operatorEvent);

    for (let index = 1; index <= 4; index += 1) {
      const inputTexts = [`existing complete input ${index}`];
      const reservation = recoveryInbox.reserve(inputTexts);
      if (!reservation.ok || !reservation.reservation) {
        throw new Error('Expected to reserve recovery capacity.');
      }
      recoveryInbox.commit(
        reservation.reservation,
        {
          recoveryId: `conductor-recovery-${100 + index}`,
          workflow: 'issue',
          backend: 'cursor',
          sendCount: index,
          sourceKey: 'operator',
          eventTypes: ['operator.message'],
          status: 'error',
          failureClass: 'auth',
          automaticRetryAttempts: 0,
          toolCallStarted: false,
        },
        inputTexts,
      );
    }
    const existingRecoveryIds = recoveryInbox
      .list()
      .map((snapshot) => snapshot.recoveryId);

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      shutdownSignal: shutdown.signal,
      operatorCanInspectRecovery: true,
      recoveryInbox,
      onRecoveryCapacityBlocked,
    });

    try {
      await vi.waitFor(() =>
        expect(onRecoveryCapacityBlocked).toHaveBeenCalledOnce(),
      );
      expect(send).toHaveBeenCalledOnce();
      expect(eventQueue.snapshot()).toEqual([operatorEvent]);
      expect(recoveryInbox.list().map((item) => item.recoveryId)).toEqual(
        existingRecoveryIds,
      );

      expect(recoveryInbox.remove(existingRecoveryIds[0]!)).toBe(true);
      const result = await driverPromise;

      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1]![0]).toBe('complete operator input');
      expect(result.stopReason).toBe('completed');
      expect(recoveryInbox.list()).toHaveLength(3);
    } finally {
      shutdown.abort();
      recoveryInbox.dispose();
    }
  });

  it('recovers the unknown batch before independent input after manual reconnect', async () => {
    const initialSend = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-initial',
        status: 'finished',
        result: 'ready',
      })
      .mockRejectedValueOnce(new Error('raw rejected error with secret-token'));
    const statusAtResumedSend: string[] = [];
    const resumedSend = vi.fn().mockImplementation(async (_message: string) => {
      statusAtResumedSend.push(lifecycle.agentStatus);
      return { runId: 'run-after-reconnect', status: 'finished', result: 'continued' };
    });
    const oldClose = vi
      .fn()
      .mockRejectedValue(new Error('close cleanup failed'));
    const conductor = {
      agentId: 'agent-1',
      send: initialSend,
      close: oldClose,
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const reconnectComplete = vi.fn();
    const driverOptions = createDriverOptions({ eventQueue, conductor });
    mockResume.mockResolvedValueOnce({
      agentId: 'agent-1',
      send: resumedSend,
      close: vi.fn(),
    });

    const driverPromise = runConductorSessionDriver({
      ...driverOptions,
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox,
      dispatchLifecycle: lifecycle,
      sendReconnect: {
        ...driverOptions.sendReconnect,
        onTransportReconnectComplete: reconnectComplete,
      },
    });

    try {
      await vi.waitFor(() => expect(initialSend).toHaveBeenCalledOnce());
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'the request whose outcome is unknown',
      });
      await vi.waitFor(() => expect(initialSend).toHaveBeenCalledTimes(2));
      expect(mockResume).not.toHaveBeenCalled();
      expect(recoveryInbox.list()[0]).toMatchObject({
        failureClass: 'send_rejected',
        status: 'send_rejected',
        automaticRetryAttempts: 0,
      });
      expect(
        JSON.stringify(recoveryInbox.get(recoveryInbox.list()[0]!.recoveryId)),
      ).not.toContain('secret-token');
      expect(lifecycle.agentStatus).toBe('failed');

      eventQueue.enqueue({ type: 'operator.reconnect' });
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'continue after checking the current state',
      });
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
      expect(reconnectComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          source: 'manual',
          closeFailed: true,
        }),
      );
      expect(oldClose).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledTimes(2));
      expect(statusAtResumedSend[0]).toBe('unknown');
      expect(resumedSend.mock.calls[0]![0]).toContain('the request whose outcome is unknown');
      expect(resumedSend.mock.calls[0]![0]).toContain('先行 attempt');
      expect(resumedSend.mock.calls[0]![0]).not.toContain('continue after checking the current state');
      expect(resumedSend.mock.calls[1]![0]).toContain('continue after checking the current state');
      expect(resumedSend.mock.calls[1]![0]).not.toContain('the request whose outcome is unknown');
    } finally {
      shutdown.abort();
      await driverPromise;
      recoveryInbox.dispose();
    }
  });

  it('coalesces reconnects queued during a failed resume into one retry', async () => {
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const operatorMessage = {
      type: 'operator.message' as const,
      text: 'keep this while the agent is closed',
      delivery: 'next' as const,
    };
    let rejectFirstResume!: (error: Error) => void;
    let resolveSecondResume!: (agent: ConductorAgent) => void;
    const firstResume = new Promise<ConductorAgent>((_, reject) => {
      rejectFirstResume = reject;
    });
    const secondResume = new Promise<ConductorAgent>((resolve) => {
      resolveSecondResume = resolve;
    });
    const oldClose = vi.fn();
    const resumedSend = vi.fn().mockResolvedValue({
      runId: 'run-after-reconnect',
      status: 'finished',
      result: 'queued message delivered',
    });
    const conductor = {
      agentId: 'agent-1',
      send: vi.fn(),
      close: oldClose,
    } as unknown as ConductorAgent;
    const driverOptions = createDriverOptions({ eventQueue, conductor });
    const onTransportReconnectComplete = vi.fn();
    mockResume.mockReturnValueOnce(firstResume).mockReturnValueOnce(secondResume);

    const driverPromise = runConductorSessionDriver({
      ...driverOptions,
      skipInitialSend: true,
      resumeStore: {
        sendCount: 1,
        autonomousTurns: 0,
        lastSendResult: { runId: 'run-before-reconnect', status: 'running' },
        lastDispatchesThisTurn: 0,
      },
      shutdownSignal: shutdown.signal,
      continueAfterIssueLoopStop: true,
      sendReconnect: {
        ...driverOptions.sendReconnect,
        onTransportReconnectComplete,
      },
    });

    eventQueue.enqueue({ type: 'operator.reconnect' });
    await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
    eventQueue.enqueue(operatorMessage);
    eventQueue.enqueue({ type: 'operator.reconnect' });
    eventQueue.enqueue({ type: 'operator.reconnect' });

    rejectFirstResume(new Error('resume unavailable'));
    await vi.waitFor(() => expect(mockResume).toHaveBeenCalledTimes(2));
    expect(onTransportReconnectComplete).toHaveBeenCalledWith(
      expect.objectContaining({ success: false }),
    );
    expect(eventQueue.snapshot()).toEqual([operatorMessage]);
    expect(oldClose).toHaveBeenCalledOnce();

    resolveSecondResume({
      agentId: 'agent-1',
      send: resumedSend,
      close: vi.fn(),
    } as unknown as ConductorAgent);
    await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(onTransportReconnectComplete).toHaveBeenCalledWith(
        expect.objectContaining({ success: true }),
      ),
    );
    expect(resumedSend.mock.calls[0]![0]).toContain(
      'keep this while the agent is closed',
    );
    expect(mockResume).toHaveBeenCalledTimes(2);
    expect(oldClose).toHaveBeenCalledOnce();

    shutdown.abort();
    const result = await driverPromise;
    expect(result.stopReason).toBe('interrupted');
  });

  it('does not dispatch queued input after shutdown while manual reconnect is pending', async () => {
    const authError = {
      runId: 'run-auth-error',
      status: 'error' as const,
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    };
    const originalSend = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-initial',
        status: 'finished' as const,
        result: 'ready',
      })
      .mockResolvedValueOnce(authError);
    const reportSend = vi.fn().mockResolvedValue({
      runId: 'run-report',
      status: 'finished',
      result: 'should not be sent',
    });
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    let resolveManualResume!: (agent: ConductorAgent) => void;
    const manualResume = new Promise<ConductorAgent>((resolve) => {
      resolveManualResume = resolve;
    });
    const conductor = {
      agentId: 'agent-1',
      send: originalSend,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const driverOptions = createDriverOptions({ eventQueue, conductor });

    mockResume
      .mockRejectedValueOnce(new Error('automatic resume unavailable'))
      .mockReturnValueOnce(manualResume);

    const driverPromise = runConductorSessionDriver({
      ...driverOptions,
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox,
      dispatchLifecycle: lifecycle,
    });

    await vi.waitFor(() => expect(originalSend).toHaveBeenCalledOnce());
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'failed input',
    });
    await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(driverOptions.onSendComplete).toHaveBeenCalledTimes(2),
    );

    eventQueue.enqueue({ type: 'operator.reconnect' });
    await vi.waitFor(() => expect(mockResume).toHaveBeenCalledTimes(2));
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'arrived while reconnect was pending',
    });
    shutdown.abort();
    resolveManualResume({
      agentId: 'agent-1',
      send: reportSend,
      close: vi.fn(),
    } as unknown as ConductorAgent);

    const result = await driverPromise;
    expect(result.stopReason).toBe('interrupted');
    expect(reportSend).not.toHaveBeenCalled();
    expect(originalSend).toHaveBeenCalledTimes(2);
    expect(eventQueue.snapshot()).toEqual([
      {
        type: 'operator.message',
        text: 'arrived while reconnect was pending',
      },
    ]);
    recoveryInbox.dispose();
  });

  it('closes an automatic resume that resolves after Issue shutdown', async () => {
    const authError = {
      runId: 'run-auth-error',
      status: 'error' as const,
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    };
    const originalSend = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-initial',
        status: 'finished' as const,
        result: 'ready',
      })
      .mockResolvedValueOnce(authError);
    const originalClose = vi.fn();
    const conductor = {
      agentId: 'agent-1',
      send: originalSend,
      close: originalClose,
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const driverOptions = createDriverOptions({ eventQueue, conductor });
    let resolveResume!: (agent: ConductorAgent) => void;
    const pendingResume = new Promise<ConductorAgent>((resolve) => {
      resolveResume = resolve;
    });
    const lateAgentClose = vi.fn().mockResolvedValue(undefined);
    const resumedSend = vi.fn();
    const lateAgent = {
      agentId: 'agent-1',
      send: resumedSend,
      close: lateAgentClose,
    } as unknown as ConductorAgent;
    mockResume.mockReturnValueOnce(pendingResume);

    const driverPromise = runConductorSessionDriver({
      ...driverOptions,
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox,
    });

    try {
      await vi.waitFor(() => expect(originalSend).toHaveBeenCalledOnce());
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'failed user input',
      });
      await vi.waitFor(() => expect(originalSend).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'arrived while automatic resume was pending',
      });

      shutdown.abort();
      const result = await driverPromise;
      expect(result.stopReason).toBe('interrupted');
      expect(eventQueue.snapshot()).toEqual([
        {
          type: 'operator.message',
          text: 'arrived while automatic resume was pending',
        },
      ]);

      resolveResume(lateAgent);
      await vi.waitFor(() => expect(lateAgentClose).toHaveBeenCalledOnce());
      expect(driverOptions.onSendComplete).toHaveBeenCalledOnce();
      expect(driverOptions.conductorHandle.conductor).toBe(conductor);
      expect(resumedSend).not.toHaveBeenCalled();
      expect(originalClose).toHaveBeenCalledOnce();
    } finally {
      shutdown.abort();
      recoveryInbox.dispose();
    }
  });

  it('does not bypass dispatch hold when retrying a recovered worker batch', async () => {
    const worker = { type: 'worker.failed' as const, failure: { workerId: 'worker-1', name: 'worker', kind: 'implementer', error: 'original worker failure', issueUrl: TEST_ISSUE.url } };
    const queue = new SessionEventQueue();
    queue.enqueue(worker);
    const hold = createDispatchHoldState();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const shutdown = new AbortController();
    const resume = deferred<ConductorAgent>();
    const entered = deferred<void>();
    mockResume.mockImplementationOnce(() => { entered.resolve(); return resume.promise; });
    const originalSend = vi.fn().mockResolvedValue({ runId: 'failed', status: 'error', error: { code: 'transport', message: 'transport error' } });
    const recoveredSend = vi.fn().mockResolvedValue({ runId: 'recovered', status: 'finished', result: 'done' });
    const original = { agentId: 'agent-1', send: originalSend, close: vi.fn() } as unknown as ConductorAgent;
    const resumed = { agentId: 'agent-1', send: recoveredSend, close: vi.fn() } as unknown as ConductorAgent;
    const failureIds = new WeakMap<object, number>([[worker, 7]]);
    const dispatched = vi.fn((events: SessionEvent[]) => {
      for (const event of events) {
        const originalEvent = lifecycle.originalMember(event);
        const id = originalEvent && failureIds.get(originalEvent);
        if (id !== undefined) failureIds.set(event, id);
      }
    });
    const delivered = vi.fn();
    const driver = runConductorSessionDriver({ ...createDriverOptions({ eventQueue: queue, conductor: original }),
      skipInitialSend: true, continueOnConductorError: true, continueAfterIssueLoopStop: true,
      shutdownSignal: shutdown.signal, dispatchLifecycle: lifecycle, dispatchHoldState: hold,
      onOperatorDispatched: dispatched, onWorkerFailuresDelivered: delivered });
    try {
      await entered.promise;
      hold.dispatchHold = true;
      resume.resolve(resumed);
      await vi.waitFor(() => expect(lifecycle.normalRecovery()).toBeDefined());
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(recoveredSend).not.toHaveBeenCalled();
      expect(queue.isEmpty()).toBe(true);
      hold.dispatchHold = false;
      lifecycle.wake();
      await vi.waitFor(() => expect(recoveredSend).toHaveBeenCalledOnce());
      expect(String(recoveredSend.mock.calls[0]![0])).toContain('original worker failure');
      expect(String(recoveredSend.mock.calls[0]![0])).toContain('先行 attempt');
      expect(originalSend).toHaveBeenCalledOnce();
      expect(dispatched).toHaveBeenCalledTimes(2);
      const recovered = dispatched.mock.calls[1]![0][0]!;
      expect(recovered).not.toBe(worker);
      expect(lifecycle.originalMember(recovered)).toBe(worker);
      await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce());
      expect(failureIds.get(delivered.mock.calls[0]![0][0]!)).toBe(7);
    } finally { shutdown.abort(); await driver; }
  });

  it('keeps the reconnect gate and recovers the original batch before later queued input', async () => {
    const queue = new SessionEventQueue();
    const failed: SessionEvent = { type: 'operator.message', text: 'failed original' };
    const later: SessionEvent = { type: 'operator.message', text: 'arrived during automatic resume' };
    const latest: SessionEvent = { type: 'operator.message', text: 'arrived during manual resume' };
    queue.enqueue(failed);
    const shutdown = new AbortController();
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const autoEntered = deferred<void>();
    const autoResume = deferred<ConductorAgent>();
    const failedManualEntered = deferred<void>();
    const failedManual = deferred<ConductorAgent>();
    const successManualEntered = deferred<void>();
    const successManual = deferred<ConductorAgent>();
    const attention = deferred<void>();
    const recoverySendEntered = deferred<void>();
    const recoverySend = deferred<{ runId: string; status: 'finished' }>();
    const laterSendEntered = deferred<void>();
    const laterSend = deferred<{ runId: string; status: 'finished' }>();
    const delivered = deferred<void>();
    mockResume
      .mockImplementationOnce(() => { autoEntered.resolve(); return autoResume.promise; })
      .mockImplementationOnce(() => { failedManualEntered.resolve(); return failedManual.promise; })
      .mockImplementationOnce(() => { successManualEntered.resolve(); return successManual.promise; });
    const originalSend = vi.fn(async () => ({
      runId: 'failed', status: 'error' as const,
      error: { code: 'transport', message: 'transport error' },
    }));
    const resumedSend = vi.fn((message: string) => {
      if (resumedSend.mock.calls.length === 1) {
        expect(message).toContain(failed.text);
        expect(message).toContain('先行 attempt');
        expect(message).not.toContain(later.text);
        expect(message).not.toContain(latest.text);
        recoverySendEntered.resolve();
        return recoverySend.promise;
      }
      expect(message).toContain(later.text);
      expect(message).toContain(latest.text);
      expect(message).not.toContain(failed.text);
      laterSendEntered.resolve();
      return laterSend.promise;
    });
    const conductor = { agentId: 'agent-1', send: originalSend, close: vi.fn() } as unknown as ConductorAgent;
    const resumed = { agentId: 'agent-1', send: resumedSend, close: vi.fn() } as unknown as ConductorAgent;
    const waitForState = (state: string) => new Promise<void>(resolve => {
      const unsubscribe = lifecycle.subscribe(() => {
        if (lifecycle.state === state) { unsubscribe(); resolve(); }
      });
    });
    const driver = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue: queue, conductor }),
      skipInitialSend: true,
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox: inbox,
      dispatchLifecycle: lifecycle,
      onRecoveryAttention: () => attention.resolve(),
      onDispatchBatchSettled: ({ result }) => { if (result?.status === 'finished') delivered.resolve(); },
    });
    try {
      await autoEntered.promise;
      queue.enqueue(later);
      autoResume.reject(new Error('automatic resume failed'));
      await attention.promise;
      expect(lifecycle.available).toBe(false);
      expect(lifecycle.state).toBe('unavailable');
      expect(inbox.list()).toHaveLength(1);
      expect(queue.snapshot()).toEqual([later]);
      expect(originalSend).toHaveBeenCalledOnce();

      queue.enqueue({ type: 'operator.reconnect' });
      await failedManualEntered.promise;
      queue.enqueue(latest);
      const manualFailed = waitForState('unavailable');
      failedManual.reject(new Error('manual resume failed'));
      await manualFailed;
      expect(lifecycle.state).toBe('unavailable');
      expect(queue.snapshot()).toEqual([later, latest]);
      expect(resumedSend).not.toHaveBeenCalled();

      queue.enqueue({ type: 'operator.reconnect' });
      await successManualEntered.promise;
      expect(resumedSend).not.toHaveBeenCalled();
      expect(queue.snapshot()).toEqual([later, latest]);
      successManual.resolve(resumed);
      await recoverySendEntered.promise;
      expect(lifecycle.available).toBe(true);
      expect(queue.snapshot()).toEqual([later, latest]);
      recoverySend.resolve({ runId: 'recovery', status: 'finished' });
      await laterSendEntered.promise;
      laterSend.resolve({ runId: 'later', status: 'finished' });
      await delivered.promise;
      shutdown.abort();
      expect((await driver).stopReason).toBe('interrupted');
      expect(originalSend).toHaveBeenCalledOnce();
      expect(resumedSend).toHaveBeenCalledTimes(2);
      expect(queue.snapshot()).toEqual([]);
    } finally { shutdown.abort(); inbox.dispose(); }
  });

  it('keeps queued input through failed reconnects, then recovers before operator and worker events', async () => {
    const authError = {
      runId: 'run-auth-error',
      status: 'error' as const,
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    };
    const originalSend = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-initial',
        status: 'finished' as const,
        result: 'ready',
      })
      .mockResolvedValueOnce(authError);
    let resolveOperatorBatch!: (result: {
      runId: string;
      status: 'finished';
      result: string;
    }) => void;
    const operatorBatchSend = new Promise<{
      runId: string;
      status: 'finished';
      result: string;
    }>((resolve) => {
      resolveOperatorBatch = resolve;
    });
    const resumedSend = vi.fn((message: string) => {
      if (resumedSend.mock.calls.length === 1) {
        expect(message).toContain('original failed dispatch');
        expect(message).toContain('先行 attempt');
        expect(message).not.toContain('first message while reconnect is pending');
        expect(message).not.toContain('worker event retained');
        return Promise.resolve({ runId: 'run-recovery', status: 'finished' as const, result: 'recovered' });
      }
      if (resumedSend.mock.calls.length === 2) {
        expect(message).toContain('first message while reconnect is pending');
        expect(message).toContain('second message while agent remains closed');
        expect(message.indexOf('first message while reconnect is pending')).toBeLessThan(
          message.indexOf('second message while agent remains closed'),
        );
        expect(message).not.toContain('original failed dispatch');
        expect(message).not.toContain('worker event retained');
        return operatorBatchSend;
      }
      expect(message).toContain('worker.completed');
      return Promise.resolve({
        runId: 'run-worker-after-reconnect',
        status: 'finished' as const,
        result: 'worker event delivered',
      });
    });
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    let rejectAutomaticResume!: (error: Error) => void;
    let rejectFirstManualResume!: (error: Error) => void;
    const automaticResume = new Promise<ConductorAgent>((_, reject) => {
      rejectAutomaticResume = reject;
    });
    const failedManualResume = new Promise<ConductorAgent>((_, reject) => {
      rejectFirstManualResume = reject;
    });
    const originalClose = vi.fn();
    const conductor = {
      agentId: 'agent-1',
      send: originalSend,
      close: originalClose,
    } as unknown as ConductorAgent;
    const driverOptions = createDriverOptions({ eventQueue, conductor });
    const onTransportReconnectComplete = vi.fn();
    mockResume
      .mockReturnValueOnce(automaticResume)
      .mockReturnValueOnce(failedManualResume)
      .mockResolvedValueOnce({
        agentId: 'agent-1',
        send: resumedSend,
        close: vi.fn(),
      });

    const driverPromise = runConductorSessionDriver({
      ...driverOptions,
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox,
      dispatchLifecycle: lifecycle,
      sendReconnect: {
        ...driverOptions.sendReconnect,
        onTransportReconnectComplete,
      },
    });

    try {
      await vi.waitFor(() => expect(originalSend).toHaveBeenCalledOnce());
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'original failed dispatch',
      });
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'first message while reconnect is pending',
      });
      const workerEvent = {
        type: 'worker.completed' as const,
        result: {
          name: 'implementer',
          acpSessionId: 'worker-session',
          status: 'finished' as const,
          result: 'worker event retained',
        },
      };
      eventQueue.enqueue(workerEvent);
      rejectAutomaticResume(new Error('automatic resume unavailable'));
      await vi.waitFor(() =>
        expect(driverOptions.onSendComplete).toHaveBeenCalledTimes(2),
      );
      expect(eventQueue.snapshot()).toEqual([
        {
          type: 'operator.message',
          text: 'first message while reconnect is pending',
        },
        workerEvent,
      ]);
      expect(recoveryInbox.list()[0]).toMatchObject({
        automaticReconnect: { reason: 'auth', succeeded: false },
      });

      eventQueue.enqueue({ type: 'operator.reconnect' });
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledTimes(2));
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'second message while agent remains closed',
      });
      rejectFirstManualResume(new Error('manual resume still unavailable'));
      await vi.waitFor(() =>
        expect(onTransportReconnectComplete).toHaveBeenCalledWith(
          expect.objectContaining({ success: false, source: 'manual' }),
        ),
      );
      expect(originalSend).toHaveBeenCalledTimes(2);
      expect(eventQueue.snapshot()).toEqual([
        {
          type: 'operator.message',
          text: 'first message while reconnect is pending',
        },
        workerEvent,
        {
          type: 'operator.message',
          text: 'second message while agent remains closed',
        },
      ]);

      eventQueue.enqueue({ type: 'operator.reconnect' });
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledTimes(3));
      await vi.waitFor(() =>
        expect(onTransportReconnectComplete).toHaveBeenCalledWith(
          expect.objectContaining({ success: true, source: 'manual' }),
        ),
      );
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledTimes(2));
      expect(lifecycle.available).toBe(true);
      expect(eventQueue.snapshot()).toEqual([workerEvent]);
      resolveOperatorBatch({
        runId: 'run-after-reconnect',
        status: 'finished',
        result: 'continued',
      });
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledTimes(3));
      await vi.waitFor(() =>
        expect(driverOptions.onSendComplete).toHaveBeenCalledTimes(5),
      );
      expect(eventQueue.isEmpty()).toBe(true);
      expect(recoveryInbox.list()).toHaveLength(1);
      expect(originalClose).toHaveBeenCalledOnce();
    } finally {
      shutdown.abort();
      await driverPromise;
      recoveryInbox.dispose();
    }
  });

  it('captures an ambiguous transport failure once and gates later input behind recovery', async () => {
    const transportError = {
      runId: 'run-transport-error',
      status: 'error',
      error: { message: 'Connection stalled repeatedly' },
    };
    const originalSend = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-initial',
        status: 'finished',
        result: 'ready',
      })
      .mockResolvedValueOnce(transportError);
    const recoveryResult = deferred<{ runId: string; status: 'finished'; result: string }>();
    const resumedSend = vi.fn().mockReturnValueOnce(recoveryResult.promise).mockResolvedValueOnce({
      runId: 'run-after-recovery', status: 'finished', result: 'continued',
    });
    const conductor = {
      agentId: 'agent-1',
      send: originalSend,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const driverOptions = createDriverOptions({ eventQueue, conductor });
    mockResume.mockResolvedValueOnce({
      agentId: 'agent-1',
      send: resumedSend,
      close: vi.fn(),
    });

    const driverPromise = runConductorSessionDriver({
      ...driverOptions,
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox,
      dispatchLifecycle: lifecycle,
    });

    try {
      await vi.waitFor(() => expect(originalSend).toHaveBeenCalledOnce());
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'possibly completed remote work',
      });
      await vi.waitFor(() => expect(originalSend).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledOnce());
      expect(String(resumedSend.mock.calls[0]![0])).toContain('possibly completed remote work');
      expect(String(resumedSend.mock.calls[0]![0])).toContain('先行 attempt');
      expect(recoveryInbox.list()[0]).toMatchObject({
        failureClass: 'transport',
        automaticReconnect: { reason: 'transport', succeeded: true },
        automaticRetryAttempts: 0,
      });

      eventQueue.enqueue({
        type: 'operator.message',
        text: 'send a fresh operator request',
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(resumedSend).toHaveBeenCalledOnce();
      expect(eventQueue.snapshot()).toEqual([
        { type: 'operator.message', text: 'send a fresh operator request' },
      ]);
      recoveryResult.resolve({ runId: 'recovery', status: 'finished', result: 'recovered' });
      await vi.waitFor(() => expect(resumedSend).toHaveBeenCalledTimes(2));
      expect(resumedSend.mock.calls[1]![0]).toContain('send a fresh operator request');
      expect(resumedSend.mock.calls[1]![0]).not.toContain('possibly completed remote work');
    } finally {
      shutdown.abort();
      await driverPromise;
      recoveryInbox.dispose();
    }
  });

  it('records tool-start observation and keeps manual reconnect local', async () => {
    const authError = {
      runId: 'run-auth-error',
      status: 'error' as const,
      error: { code: 'auth', message: PI_API_KEY_RESOLUTION_ERROR },
    };
    const originalSend = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-initial',
        status: 'finished' as const,
        result: 'ready',
      })
      .mockImplementationOnce(
        async (
          _prompt: string,
          callbacks?: {
            onToolCallStarted?: (info: {
              runId: string;
              tool: string;
              callId: string;
            }) => void;
          },
        ) => {
          callbacks?.onToolCallStarted?.({
            runId: 'run-partial',
            tool: 'prompt_worker',
            callId: 'call-1',
          });
          return authError;
        },
      );
    const recoveryResult = deferred<{ runId: string; status: 'finished'; result: string }>();
    const automaticResumeSend = vi.fn().mockReturnValueOnce(recoveryResult.promise);
    const manualResumeSend = vi.fn().mockResolvedValue({
      runId: 'run-fresh',
      status: 'finished',
      result: 'continued after state check',
    });
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const recoveryInbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle();
    const conductor = {
      agentId: 'agent-1',
      send: originalSend,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    mockResume
      .mockResolvedValueOnce({
        agentId: 'agent-1',
        send: automaticResumeSend,
        close: vi.fn(),
      })
      .mockResolvedValueOnce({
        agentId: 'agent-1',
        send: manualResumeSend,
        close: vi.fn(),
      });

    const driverOptions = createDriverOptions({ eventQueue, conductor });
    const driverPromise = runConductorSessionDriver({
      ...driverOptions,
      shutdownSignal: shutdown.signal,
      continueOnConductorError: true,
      continueAfterIssueLoopStop: true,
      operatorCanInspectRecovery: true,
      recoveryInbox,
      dispatchLifecycle: lifecycle,
    });

    try {
      await vi.waitFor(() => expect(originalSend).toHaveBeenCalledOnce());
      eventQueue.enqueue({
        type: 'operator.message',
        text: 'perform work that may run tools',
      });
      await vi.waitFor(() => expect(originalSend).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledOnce());
      const failedPrompt = originalSend.mock.calls[1]![0] as string;
      await vi.waitFor(() => expect(automaticResumeSend).toHaveBeenCalledOnce());
      expect(automaticResumeSend.mock.calls[0]![0]).toContain('perform work that may run tools');
      expect(automaticResumeSend.mock.calls[0]![0]).toContain('先行 attempt');
      expect(recoveryInbox.get(recoveryInbox.list()[0]!.recoveryId)?.inputTexts).toEqual([
        'perform work that may run tools',
      ]);
      expect(recoveryInbox.list()[0]).toMatchObject({ toolCallStarted: true });

      eventQueue.enqueue({
        type: 'operator.message',
        text: 'inspect current state and continue only unfinished work',
      });
      eventQueue.enqueue({ type: 'operator.reconnect' });
      expect(mockResume).toHaveBeenCalledOnce();
      expect(manualResumeSend).not.toHaveBeenCalled();
      expect(eventQueue.snapshot()).toEqual([
        { type: 'operator.message', text: 'inspect current state and continue only unfinished work' },
        { type: 'operator.reconnect' },
      ]);
      recoveryResult.resolve({ runId: 'recovery', status: 'finished', result: 'recovered' });
      await vi.waitFor(() => expect(mockResume).toHaveBeenCalledTimes(2));
      expect(originalSend.mock.calls[1]![0]).toBe(failedPrompt);
      expect(originalSend.mock.calls[1]![0]).not.toContain(
        'conductor.recovery.report',
      );

      await vi.waitFor(() => expect(manualResumeSend).toHaveBeenCalledOnce());
      const freshPrompt = manualResumeSend.mock.calls[0]![0] as string;
      expect(freshPrompt).toContain(
        'inspect current state and continue only unfinished work',
      );
      expect(freshPrompt).not.toBe(failedPrompt);
      expect(freshPrompt).not.toContain('conductor.recovery.report');
    } finally {
      shutdown.abort();
      await driverPromise;
      recoveryInbox.dispose();
    }
  });

  it('batches multiple operator messages into one conductor send', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'running',
        result: 'working',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'operator done',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();

    const driverPromise = runConductorSessionDriver(
      createDriverOptions({ eventQueue, conductor, maxTurns: 5 }),
    );

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    eventQueue.enqueue({ type: 'operator.message', text: 'line one' });
    eventQueue.enqueue({ type: 'operator.message', text: 'line two' });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[1]![0])).toContain('## オペレータ入力（2 件）');
    expect(String(send.mock.calls[1]![0])).toContain('line one');
    expect(String(send.mock.calls[1]![0])).toContain('line two');
    expect(result.sendCount).toBe(2);
  });

  it('holds trigger events and flushes them as one mixed batch after release', async () => {
    const holdState = createDispatchHoldState();
    const onSendComplete = vi.fn();
    const eventQueue = new SessionEventQueue();
    const holdChanges: Array<{ status: string; hold: boolean; count: number }> = [];
    const recordHoldChange = (change: DispatchHoldChange) => {
      holdChanges.push({
        status: change.status,
        hold: change.hold,
        count: change.heldEventCount,
      });
    };
    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onChanged: recordHoldChange,
      onBeforeRelease: () =>
        bufferDispatchHoldEvents({
          state: holdState,
          eventQueue,
          onChanged: recordHoldChange,
        }),
    });
    const send = vi
      .fn()
      .mockImplementationOnce(async () => {
        await holdTool.set_dispatch_hold!.execute({ hold: true });
        return {
          runId: 'run-1',
          status: 'finished',
          promptCompleted: true,
          result: 'holding',
        };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toBe('operator can still interrupt');
        await holdTool.set_dispatch_hold!.execute({ hold: false });
        return {
          runId: 'run-2',
          status: 'running',
          result: 'released',
        };
      })
      .mockResolvedValueOnce({
        runId: 'run-3',
        status: 'finished',
        promptCompleted: true,
        result: 'flushed',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const options = createDriverOptions({ eventQueue, conductor, maxTurns: 5, runningCount: 1 });
    const driverPromise = runConductorSessionDriver({
      ...options,
      dispatchHoldState: holdState,
      onDispatchHoldChanged: recordHoldChange,
      onSendComplete,
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'implementer',
        acpSessionId: 'sess-1',
        status: 'finished',
        result: 'done',
      },
    });
    eventQueue.enqueue({
      type: 'worker.failed',
      failure: {
        name: 'reviewer',
        kind: 'reviewer',
        error: 'failed',
      },
    });

    await vi.waitFor(() => expect(holdState.heldEvents).toHaveLength(2));
    options.workerSession.runtime.runningCount = 0;
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'operator can still interrupt',
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(3);
    expect(String(send.mock.calls[2]![0])).toContain('## worker 通知（implementer・2 件）');
    expect(String(send.mock.calls[2]![0])).toContain('worker.completed');
    expect(String(send.mock.calls[2]![0])).toContain('worker.failed');
    expect(holdState).toEqual({ dispatchHold: false, heldEvents: [] });
    expect(holdChanges).toEqual([
      { status: 'enabled', hold: true, count: 0 },
      { status: 'updated', hold: true, count: 2 },
      { status: 'released', hold: false, count: 2 },
      { status: 'updated', hold: false, count: 0 },
    ]);
    expect(onSendComplete.mock.calls.map(([info]) => info.autonomousTurns)).toEqual([
      1,
      0,
      1,
    ]);
    expect(onSendComplete.mock.calls[2]?.[0]).toMatchObject({
      workerDispatches: 1,
      workerFailures: 1,
    });
    expect(result.autonomousTurns).toBe(1);
  });

  it('attaches resume notices to an eligible operator input without releasing held worker events', async () => {
    const holdState = createDispatchHoldState();
    const eventQueue = new SessionEventQueue();
    const tool = createSetDispatchHoldTool({ state: holdState,
      onBeforeRelease: () => bufferDispatchHoldEvents({ state: holdState, eventQueue }) });
    await tool.set_dispatch_hold!.execute({ hold: true });
    eventQueue.enqueue({ type: 'worker.completed', result: { name: 'worker', acpSessionId: 's', status: 'finished', result: 'done' } });
    eventQueue.enqueue({ type: 'operator.message', text: 'operator input', delivery: 'idle' });
    const send = vi.fn().mockResolvedValue({ runId: 'one', status: 'finished', promptCompleted: true });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const shutdown = new AbortController();
    const inbound = vi.fn();
    await awaitDriverWithTimeout(runConductorSessionDriver({ ...createDriverOptions({ eventQueue, conductor }),
      skipInitialSend: true, dispatchHoldState: holdState, shutdownSignal: shutdown.signal,
      resumeNotices: [{ source: 'harness', observedAt: 123, message: 'branch notice' }],
      onConductorInbound: inbound, onSendComplete: () => shutdown.abort() }), shutdown);
    expect(send).toHaveBeenCalledOnce();
    expect(String(send.mock.calls[0]![0])).toContain('branch notice');
    expect(inbound).toHaveBeenCalledWith(expect.objectContaining({ sources: ['operator'] }));
    expect(holdState.dispatchHold).toBe(true);
    expect(holdState.heldEvents).toHaveLength(1);
  });

  it('allows idle operator messages while dispatch hold remains active', async () => {
    const holdState = createDispatchHoldState();
    const eventQueue = new SessionEventQueue();
    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onBeforeRelease: () =>
        bufferDispatchHoldEvents({
          state: holdState,
          eventQueue,
        }),
    });
    const shutdown = new AbortController();
    const idleMessage = 'deliver during the active hold';
    const send = vi
      .fn()
      .mockImplementationOnce(async () => {
        await holdTool.set_dispatch_hold!.execute({ hold: true });
        return { runId: 'run-1', status: 'running', result: 'holding' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain(idleMessage);
        expect(holdState.dispatchHold).toBe(true);
        expect(holdState.heldEvents).toHaveLength(1);
        await holdTool.set_dispatch_hold!.execute({ hold: false });
        return { runId: 'run-2', status: 'running', result: 'released' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain('worker.completed');
        return { runId: 'run-3', status: 'finished', result: 'worker processed' };
      });
    const conductor = {
      agentId: 'agent-1',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const options = createDriverOptions({
      eventQueue,
      conductor,
      maxTurns: 5,
      runningCount: 1,
    });
    const dispatched = vi.fn();
    const driverPromise = runConductorSessionDriver({
      ...options,
      shutdownSignal: shutdown.signal,
      dispatchHoldState: holdState,
      onOperatorDispatched: (events) => {
        if (events.some((event) => event.type === 'operator.message')) {
          dispatched(holdState.dispatchHold, eventQueue.snapshot());
        }
      },
    });

    await vi.waitFor(() => expect(holdState.dispatchHold).toBe(true));
    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'implementer',
        kind: 'implementer',
        acpSessionId: 'worker-session',
        status: 'finished',
        result: 'worker finished',
      },
    });
    await vi.waitFor(() => expect(holdState.heldEvents).toHaveLength(1));
    options.workerSession.runtime.runningCount = 0;
    eventQueue.enqueue({
      type: 'operator.message',
      text: idleMessage,
      delivery: 'idle',
    });

    await awaitDriverWithTimeout(driverPromise, shutdown);

    expect(send).toHaveBeenCalledTimes(3);
    expect(String(send.mock.calls[1]![0])).toContain(idleMessage);
    expect(String(send.mock.calls[2]![0])).toContain('worker.completed');
    expect(dispatched).toHaveBeenCalledWith(true, []);
    expect(holdState).toEqual({ dispatchHold: false, heldEvents: [] });
  });

  it('dispatches held autonomous work before idle operator messages after hold release', async () => {
    const holdState = createDispatchHoldState();
    const eventQueue = new SessionEventQueue();
    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onBeforeRelease: () =>
        bufferDispatchHoldEvents({
          state: holdState,
          eventQueue,
        }),
    });
    const idleMessage = 'wait for held worker outcome';
    const send = vi
      .fn()
      .mockImplementationOnce(async () => {
        await holdTool.set_dispatch_hold!.execute({ hold: true });
        return { runId: 'run-1', status: 'running', result: 'holding' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toBe('release dispatch hold');
        await holdTool.set_dispatch_hold!.execute({ hold: false });
        expect(holdState.heldEvents).toHaveLength(1);
        eventQueue.enqueue({
          type: 'operator.message',
          text: idleMessage,
          delivery: 'idle',
        });
        return { runId: 'run-2', status: 'running', result: 'released' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain('worker.completed');
        expect(message).not.toContain(idleMessage);
        return { runId: 'run-3', status: 'running', result: 'worker processed' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain(idleMessage);
        return { runId: 'run-4', status: 'finished', result: 'operator handled' };
      });
    const conductor = {
      agentId: 'agent-1',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const options = createDriverOptions({
      eventQueue,
      conductor,
      maxTurns: 5,
      runningCount: 1,
    });
    const driverPromise = runConductorSessionDriver({
      ...options,
      dispatchHoldState: holdState,
    });

    await vi.waitFor(() => expect(holdState.dispatchHold).toBe(true));
    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'implementer',
        kind: 'implementer',
        acpSessionId: 'worker-session',
        status: 'finished',
        result: 'worker finished',
      },
    });
    await vi.waitFor(() => expect(holdState.heldEvents).toHaveLength(1));
    options.workerSession.runtime.runningCount = 0;
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'release dispatch hold',
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(4);
    expect(String(send.mock.calls[2]![0])).toContain('worker.completed');
    expect(String(send.mock.calls[2]![0])).not.toContain(idleMessage);
    expect(String(send.mock.calls[3]![0])).toContain(idleMessage);
    expect(holdState).toEqual({ dispatchHold: false, heldEvents: [] });
    expect(options.onSendComplete).toHaveBeenCalledWith(
      expect.objectContaining({ workerDispatches: 1 }),
    );
    expect(result.autonomousTurns).toBe(0);
  });

  it('collects queued triggers before an in-flight release and flushes one mixed batch', async () => {
    const holdState = createDispatchHoldState();
    const eventQueue = new SessionEventQueue();
    const holdChanges: DispatchHoldChange[] = [];
    let releaseResult: { structuredContent?: unknown } | undefined;
    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onChanged: (change) => holdChanges.push(change),
      onBeforeRelease: () =>
        bufferDispatchHoldEvents({
          state: holdState,
          eventQueue,
          onChanged: (change) => holdChanges.push(change),
        }),
    });
    const onSendComplete = vi.fn();
    const send = vi
      .fn()
      .mockImplementationOnce(async () => {
        await holdTool.set_dispatch_hold!.execute({ hold: true });
        eventQueue.enqueue({
          type: 'worker.completed',
          result: {
            name: 'implementer',
            acpSessionId: 'sess-1',
            status: 'finished',
            result: 'done',
          },
        });
        eventQueue.enqueue({
          type: 'worker.failed',
          failure: {
            name: 'reviewer',
            kind: 'reviewer',
            error: 'failed',
          },
        });
        releaseResult = await holdTool.set_dispatch_hold!.execute({ hold: false });
        return {
          runId: 'run-1',
          status: 'finished',
          promptCompleted: true,
          result: 'holding and releasing',
        };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain('## worker 通知（implementer・2 件）');
        eventQueue.enqueue({
          type: 'worker.completed',
          result: {
            name: 'late-worker',
            acpSessionId: 'sess-2',
            status: 'finished',
            result: 'late outcome',
          },
        });
        return {
          runId: 'run-2',
          status: 'finished',
          promptCompleted: true,
          result: 'flushed',
        };
      })
      .mockResolvedValueOnce({
        runId: 'run-3',
        status: 'finished',
        promptCompleted: true,
        result: 'late outcome delivered',
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, maxTurns: 5 }),
      dispatchHoldState: holdState,
      onDispatchHoldChanged: (change) => holdChanges.push(change),
      onSendComplete,
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(3);
    expect(String(send.mock.calls[1]![0])).toContain('## worker 通知（implementer・2 件）');
    expect(String(send.mock.calls[1]![0])).toContain('worker.completed');
    expect(String(send.mock.calls[1]![0])).toContain('worker.failed');
    expect(String(send.mock.calls[2]![0])).toContain('late-worker');
    expect(releaseResult?.structuredContent).toEqual({
      dispatchHold: false,
      flushedEventCount: 2,
      sendScheduled: true,
    });
    expect(holdChanges).toEqual([
      { status: 'enabled', hold: true, heldEventCount: 0 },
      { status: 'updated', hold: true, heldEventCount: 2 },
      {
        status: 'released',
        hold: false,
        heldEventCount: 2,
        flushedEventCount: 2,
      },
      { status: 'updated', hold: false, heldEventCount: 0 },
    ]);
    expect(onSendComplete.mock.calls.map(([info]) => info.autonomousTurns)).toEqual([1, 2, 3]);
    expect(onSendComplete.mock.calls[1]?.[0]).toMatchObject({
      workerDispatches: 1,
      workerFailures: 1,
    });
    expect(result.autonomousTurns).toBe(3);
    expect(holdState).toEqual({ dispatchHold: false, heldEvents: [] });
  });

  it('holds permission.pending with trigger events and flushes it after release', async () => {
    const holdState = createDispatchHoldState();
    const holdChanges: DispatchHoldChange[] = [];
    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onChanged: (change) => holdChanges.push(change),
    });
    const send = vi
      .fn()
      .mockImplementationOnce(async () => {
        await holdTool.set_dispatch_hold!.execute({ hold: true });
        return { runId: 'run-1', status: 'running', result: 'holding' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toBe('operator can still interrupt');
        await holdTool.set_dispatch_hold!.execute({ hold: false });
        return { runId: 'run-2', status: 'running', result: 'released' };
      })
      .mockResolvedValueOnce({ runId: 'run-3', status: 'finished', result: 'flushed' });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, maxTurns: 5 }),
      dispatchHoldState: holdState,
      onDispatchHoldChanged: (change) => holdChanges.push(change),
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'implementer',
        acpSessionId: 'sess-1',
        status: 'finished',
        result: 'done',
      },
    });
    await vi.waitFor(() => expect(holdState.heldEvents).toHaveLength(1));
    eventQueue.enqueue({
      type: 'permission.pending',
      permission: {
        id: 'permission-1',
        workerId: 'worker-1',
        createdAt: 1,
        request: { toolName: 'Shell', sessionId: 'sess-1' },
      },
    });

    await vi.waitFor(() => expect(holdState.heldEvents).toHaveLength(2));
    expect(send).toHaveBeenCalledTimes(1);
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'operator can still interrupt',
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(3);
    expect(String(send.mock.calls[1]![0])).toBe('operator can still interrupt');
    expect(String(send.mock.calls[2]![0])).toContain('worker.completed');
    expect(String(send.mock.calls[2]![0])).toContain('permission.pending');
    expect(holdChanges).toEqual([
      { status: 'enabled', hold: true, heldEventCount: 0 },
      { status: 'updated', hold: true, heldEventCount: 1 },
      { status: 'updated', hold: true, heldEventCount: 2 },
      {
        status: 'released',
        hold: false,
        heldEventCount: 2,
        flushedEventCount: 2,
      },
      { status: 'updated', hold: false, heldEventCount: 0 },
    ]);
    expect(holdState).toEqual({ dispatchHold: false, heldEvents: [] });
    expect(result.sendCount).toBe(3);
  });

  it('connects hold snapshots, reminder timing, bypass and release through the driver', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const holdState = createDispatchHoldState();
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const permissionPipeline = new PermissionPipeline({});
    const pending = createPendingPermissionEvent(permissionPipeline, 'hold-permission');
    const worker: SessionEvent = { type: 'worker.completed', result: {
      name: 'implementer', acpSessionId: 'worker', status: 'finished', result: 'held worker',
    } };
    const stall: SessionEvent = {
      type: 'permission.stall', message: 'bypass hold', pendingPermissionIds: [pending.permission.id],
      pendingPermissionCount: 1, oldestPermissionCreatedAt: pending.permission.createdAt,
      stallAgeMs: 300_000, stallThresholdMs: 300_000,
    };
    const changes: DispatchHoldChange[] = [];
    const reminders: number[] = [];
    const monitor = createDispatchHoldReminderMonitor({
      getSnapshot: () => ({ hold: holdState.dispatchHold, heldEventCount: visibleHeldEvents(holdState).length }),
      onReminder: ({ heldEventCount }) => reminders.push(heldEventCount),
      reminderIntervalMs: 5, pollIntervalMs: 1,
      shutdownSignal: shutdown.signal,
    });
    const changed = (change: DispatchHoldChange) => { changes.push(change); monitor.onHoldChanged(change.hold); };
    const holdTool = createSetDispatchHoldTool({
      state: holdState, onChanged: changed,
      onBeforeRelease: () => bufferDispatchHoldEvents({ state: holdState, eventQueue, onChanged: changed }),
    });
    const firstEntered = deferred<void>();
    const secondEntered = deferred<void>();
    const firstSend = deferred<{ runId: string; status: 'running' }>();
    const secondSend = deferred<{ runId: string; status: 'running' }>();
    const send = vi.fn((message: string) => {
      if (send.mock.calls.length === 1) {
        expect(message).toContain('permission.stall');
        expect(message).not.toContain('permission.pending');
        firstEntered.resolve();
        return firstSend.promise;
      }
      expect(message).toContain('permission.pending');
      expect(message).not.toContain('worker.completed');
      secondEntered.resolve();
      return secondSend.promise;
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    try {
      monitor.start();
      await holdTool.set_dispatch_hold!.execute({ hold: true });
      eventQueue.enqueue(worker); eventQueue.enqueue(pending); eventQueue.enqueue(stall);
      const driver = runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor, permissionPipeline,
          isPermissionPending: id => permissionPipeline.pending.get(id) !== undefined, maxTurns: 1, runningCount: 1 }),
        dispatchHoldState: holdState, onDispatchHoldChanged: changed,
        dispatchLifecycle: lifecycle, skipInitialSend: true, shutdownSignal: shutdown.signal,
        resumeStore: { sendCount: 1, autonomousTurns: 1, lastSendResult: { runId: 'prior', status: 'running' }, lastDispatchesThisTurn: 0 },
      });
      await firstEntered.promise;
      expect(visibleHeldEvents(holdState)).toEqual([worker, pending]);
      vi.advanceTimersByTime(5);
      expect(reminders).toEqual([2]);
      await holdTool.set_dispatch_hold!.execute({ hold: false });
      expect(changes).toContainEqual({ status: 'released', hold: false, heldEventCount: 2, flushedEventCount: 2 });
      firstSend.resolve({ runId: 'stall', status: 'running' });
      await secondEntered.promise;
      expect(visibleHeldEvents(holdState)).toEqual([worker]);
      const settled = new Promise<void>(resolve => {
        const unsubscribe = lifecycle.subscribe(() => {
          if (lifecycle.state === 'ready') { unsubscribe(); resolve(); }
        });
      });
      secondSend.resolve({ runId: 'pending', status: 'running' });
      await settled;
      vi.advanceTimersByTime(20);
      expect(reminders).toEqual([2]);
      shutdown.abort();
      expect((await driver).stopReason).toBe('interrupted');
      expect(send).toHaveBeenCalledTimes(2);
      expect(visibleHeldEvents(holdState)).toEqual([worker]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { shutdown.abort(); monitor.stop(); vi.useRealTimers(); }
  });

  it('dispatches permission.stall during hold at max turns and releases pending ahead of held work', async () => {
    const holdState = createDispatchHoldState();
    const holdChanges: DispatchHoldChange[] = [];
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();
    const permissionPipeline = new PermissionPipeline({});
    const pendingEvent = createPendingPermissionEvent(
      permissionPipeline,
      'permission-stalled',
    );
    const workerEvent = {
      type: 'worker.completed' as const,
      result: {
        name: 'implementer',
        acpSessionId: 'sess-1',
        status: 'finished' as const,
        result: 'work finished',
      },
    };
    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onChanged: (change) => holdChanges.push(change),
      onBeforeRelease: () =>
        bufferDispatchHoldEvents({
          state: holdState,
          eventQueue,
          onChanged: (change) => holdChanges.push(change),
        }),
    });
    await holdTool.set_dispatch_hold!.execute({ hold: true });
    eventQueue.enqueue(workerEvent);
    eventQueue.enqueue(pendingEvent);
    eventQueue.enqueue({
      type: 'permission.stall',
      message: 'permission stalled for a long time',
      pendingPermissionIds: [pendingEvent.permission.id],
      pendingPermissionCount: 1,
      oldestPermissionCreatedAt: pendingEvent.permission.createdAt,
      stallAgeMs: 300_000,
      stallThresholdMs: 300_000,
    });

    const send = vi
      .fn()
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain('permission.stall');
        expect(message).not.toContain('permission.pending');
        expect(holdState.dispatchHold).toBe(true);
        expect(holdState.heldEvents).toEqual([workerEvent, pendingEvent]);
        await holdTool.set_dispatch_hold!.execute({ hold: false });
        return { runId: 'run-stall', status: 'running', result: 'released for recovery' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain('permission.pending');
        expect(message).not.toContain('worker.completed');
        expect(holdState.dispatchHold).toBe(false);
        expect(holdState.heldEvents).toEqual([workerEvent]);
        return { runId: 'run-pending', status: 'running', result: 'permission handled' };
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue,
        conductor,
        permissionPipeline,
        isPermissionPending: (requestId) =>
          permissionPipeline.pending.get(requestId) !== undefined,
        maxTurns: 1,
        runningCount: 1,
      }),
      dispatchHoldState: holdState,
      onDispatchHoldChanged: (change) => holdChanges.push(change),
      skipInitialSend: true,
      resumeStore: {
        sendCount: 1,
        autonomousTurns: 1,
        lastSendResult: { runId: 'run-before-hold', status: 'running' },
        lastDispatchesThisTurn: 0,
      },
      shutdownSignal: shutdown.signal,
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    shutdown.abort();
    const result = await awaitDriverWithTimeout(driverPromise, shutdown);

    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[0]![0])).toContain('permission.stall');
    expect(String(send.mock.calls[1]![0])).toContain('permission.pending');
    expect(result.stopReason).toBe('interrupted');
    expect(holdChanges).toContainEqual({
      status: 'released',
      hold: false,
      heldEventCount: 2,
      flushedEventCount: 2,
    });
    expect(holdState).toEqual({
      dispatchHold: false,
      heldEvents: [workerEvent],
    });
  });

  it('holds same-poll GitHub recovery with its update and flushes once released', async () => {
    const holdState = createDispatchHoldState();
    const eventQueue = new SessionEventQueue();
    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onBeforeRelease: () =>
        bufferDispatchHoldEvents({
          state: holdState,
          eventQueue,
        }),
    });
    const send = vi
      .fn()
      .mockImplementationOnce(async () => {
        await holdTool.set_dispatch_hold!.execute({ hold: true });
        eventQueue.enqueue({
          type: 'harness.connectivity.recovered',
          source: 'github_monitor',
          suppressedErrorCount: 3,
          dispatchMode: 'inform',
        });
        eventQueue.enqueue({
          type: 'github.update',
          items: [
            {
              id: 'issue-comment:recovered',
              kind: 'issue.comment',
              summary: 'recovered update',
            },
          ],
        });
        await holdTool.set_dispatch_hold!.execute({ hold: false });
        return { runId: 'run-1', status: 'finished', result: 'hold released' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain('## GitHub 更新・接続復旧（2 件）');
        expect(message).toContain('suppressedErrorCount: 3');
        expect(message).toContain('recovered update');
        return { runId: 'run-2', status: 'finished', result: 'recovery handled' };
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({
        eventQueue,
        conductor,
      }),
      dispatchHoldState: holdState,
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[1]![0])).toContain(
      '## GitHub 更新・接続復旧（2 件）',
    );
    expect(holdState).toEqual({ dispatchHold: false, heldEvents: [] });
    expect(result.stopReason).toBe('completed');
  });

  it('flushes held permission before max-turns-blocked worker events after release', async () => {
    const holdState = createDispatchHoldState();
    const eventQueue = new SessionEventQueue();
    const holdChanges: DispatchHoldChange[] = [];
    let releaseResult: { structuredContent?: unknown } | undefined;
    const holdTool = createSetDispatchHoldTool({
      state: holdState,
      onChanged: (change) => holdChanges.push(change),
      onBeforeRelease: () =>
        bufferDispatchHoldEvents({
          state: holdState,
          eventQueue,
          onChanged: (change) => holdChanges.push(change),
        }),
    });
    const send = vi
      .fn()
      .mockImplementationOnce(async () => {
        await holdTool.set_dispatch_hold!.execute({ hold: true });
        eventQueue.enqueue({
          type: 'worker.completed',
          result: {
            name: 'implementer',
            acpSessionId: 'sess-1',
            status: 'finished',
            result: 'done',
          },
        });
        eventQueue.enqueue({
          type: 'permission.pending',
          permission: {
            id: 'permission-1',
            workerId: 'worker-1',
            createdAt: 1,
            request: { toolName: 'Shell', sessionId: 'sess-1' },
          },
        });
        releaseResult = await holdTool.set_dispatch_hold!.execute({ hold: false });
        return { runId: 'run-1', status: 'finished', promptCompleted: true, result: 'holding' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain('permission.pending');
        expect(message).not.toContain('worker.completed');
        return { runId: 'run-2', status: 'running', result: 'permission handled' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toBe('operator resumes');
        return { runId: 'run-3', status: 'running', result: 'turns reset' };
      })
      .mockImplementationOnce(async (message: string) => {
        expect(message).toContain('worker.completed');
        return { runId: 'run-4', status: 'finished', result: 'worker flushed' };
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const openQuestions = new OpenQuestionRegistry();
    const shutdown = new AbortController();

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, maxTurns: 1, openQuestions }),
      dispatchHoldState: holdState,
      onDispatchHoldChanged: (change) => holdChanges.push(change),
      shutdownSignal: shutdown.signal,
    });

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledTimes(2);
      expect(holdState.heldEvents).toHaveLength(1);
    });
    expect(String(send.mock.calls[1]![0])).toContain('permission.pending');
    expect(String(send.mock.calls[1]![0])).not.toContain('worker.completed');
    expect(releaseResult?.structuredContent).toEqual({
      dispatchHold: false,
      flushedEventCount: 2,
      sendScheduled: true,
    });
    expect(holdChanges).toEqual([
      { status: 'enabled', hold: true, heldEventCount: 0 },
      { status: 'updated', hold: true, heldEventCount: 2 },
      {
        status: 'released',
        hold: false,
        heldEventCount: 2,
        flushedEventCount: 2,
      },
      { status: 'updated', hold: false, heldEventCount: 1 },
    ]);

    const maxTurnsQuestion = openQuestions.listOpen().find(
      (question) => question.source === 'max_turns',
    );
    expect(maxTurnsQuestion).toBeDefined();
    openQuestions.answer(maxTurnsQuestion!.id, {
      answer: 'go ahead',
      answeredBy: 'operator',
    });
    eventQueue.enqueue({ type: 'operator.message', text: 'operator resumes' });
    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(4);
    expect(String(send.mock.calls[2]![0])).toBe('operator resumes');
    expect(String(send.mock.calls[3]![0])).toContain('worker.completed');
    expect(holdState).toEqual({ dispatchHold: false, heldEvents: [] });
    expect(holdChanges.at(-1)).toEqual({
      status: 'updated',
      hold: false,
      heldEventCount: 0,
    });
    expect(result.stopReason).toBe('completed');
  });

  it('reports autonomousTurns on each send complete', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        promptCompleted: true,
        result: 'working',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'done',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const autonomousTurnsTrace: number[] = [];
    const options = createDriverOptions({ eventQueue, conductor, maxTurns: 5, runningCount: 1 });

    const driverPromise = runConductorSessionDriver({
      ...options,
      onSendComplete: (info) => {
        autonomousTurnsTrace.push(info.autonomousTurns);
      },
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    options.workerSession.runtime.runningCount = 0;
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'continue',
    });

    await driverPromise;

    expect(autonomousTurnsTrace).toEqual([1, 0]);
  });

  it('blocks worker.completed at max turns until operator.message', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        promptCompleted: true,
        result: 'working',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'operator resumed',
      })
      .mockResolvedValueOnce({
        runId: 'run-3',
        status: 'finished',
        promptCompleted: true,
        result: 'late worker delivered',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const openQuestions = new OpenQuestionRegistry();

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, openQuestions, maxTurns: 1 }),
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'worker',
        acpSessionId: 'sess-1',
        status: 'finished',
        result: 'late worker',
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).toHaveBeenCalledTimes(1);

    const maxTurnsQuestion = openQuestions.listOpen().find(
      (question) => question.source === 'max_turns',
    );
    openQuestions.answer(maxTurnsQuestion!.id, {
      answer: 'go ahead',
      answeredBy: 'operator',
    });
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'go ahead',
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(3);
    expect(String(send.mock.calls[1]![0])).toContain('go ahead');
    expect(String(send.mock.calls[2]![0])).toContain('late worker');
    expect(result.autonomousTurns).toBe(1);
    expect(result.stopReason).toBe('completed');
  });

  it('dispatches operator.message at max turns after registering max-turns question', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        promptCompleted: true,
        result: 'working',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'operator resumed',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const openQuestions = new OpenQuestionRegistry();
    const onOpenQuestionEnqueued = vi.fn();

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, openQuestions, maxTurns: 1 }),
      onOpenQuestionEnqueued,
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(onOpenQuestionEnqueued).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'max_turns',
        question: MAX_TURNS_OPEN_QUESTION_TEXT,
      }),
    );

    const maxTurnsQuestion = openQuestions.listOpen().find(
      (question) => question.source === 'max_turns',
    );
    openQuestions.answer(maxTurnsQuestion!.id, {
      answer: 'go ahead',
      answeredBy: 'operator',
    });
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'go ahead',
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[1]![0])).toContain('go ahead');
    expect(result.autonomousTurns).toBe(0);
    expect(result.stopReason).toBe('completed');
  });

  it('dispatches idle operator.message at max turns before blocked worker events', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        promptCompleted: true,
        result: 'working',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'operator resumed',
      })
      .mockResolvedValueOnce({
        runId: 'run-3',
        status: 'finished',
        result: 'late worker delivered',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const openQuestions = new OpenQuestionRegistry();
    const driverPromise = runConductorSessionDriver(
      createDriverOptions({ eventQueue, conductor, openQuestions, maxTurns: 1 }),
    );

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'worker',
        acpSessionId: 'sess-1',
        status: 'finished',
        result: 'late worker',
      },
    });
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'wait until autonomous work is idle',
      delivery: 'idle',
    });

    await vi.waitFor(() =>
      expect(
        openQuestions.listOpen().find((question) => question.source === 'max_turns'),
      ).toBeDefined(),
    );
    const maxTurnsQuestion = openQuestions.listOpen().find(
      (question) => question.source === 'max_turns',
    );
    openQuestions.answer(maxTurnsQuestion!.id, {
      answer: 'continue',
      answeredBy: 'operator',
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(3);
    expect(String(send.mock.calls[1]![0])).toContain(
      'wait until autonomous work is idle',
    );
    expect(String(send.mock.calls[2]![0])).toContain('worker.completed');
    expect(result.stopReason).toBe('completed');
  });

  it('stops with interrupted when shutdown signal aborts', async () => {
    const send = vi.fn().mockResolvedValue({
      runId: 'run-1',
      status: 'running',
      result: 'working',
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      shutdownSignal: shutdown.signal,
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    shutdown.abort();

    const result = await driverPromise;
    expect(result.stopReason).toBe('interrupted');
  });

  it('stops with interrupted when shutdown aborts during in-flight conductor send', async () => {
    let resolveSlowSend!: (value: {
      runId: string;
      status: string;
      result: string;
    }) => void;
    const slowSend = new Promise<{
      runId: string;
      status: string;
      result: string;
    }>((resolve) => {
      resolveSlowSend = resolve;
    });

    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        result: 'done',
      })
      .mockReturnValueOnce(slowSend);

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const shutdown = new AbortController();

    eventQueue.enqueue({
      type: 'operator.message',
      text: 'continue',
    });

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      shutdownSignal: shutdown.signal,
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    shutdown.abort();

    const result = await driverPromise;
    expect(result.stopReason).toBe('interrupted');

    resolveSlowSend({
      runId: 'run-2',
      status: 'finished',
      result: 'late',
    });
  });

  it('settles an unknown shutdown and its receipt even if reservation release notification throws', async () => {
    let resolveSend!: (value: { runId: string; status: string; result: string }) => void;
    const slowSend = new Promise<{ runId: string; status: string; result: string }>(resolve => { resolveSend = resolve; });
    const send = vi.fn().mockReturnValue(slowSend);
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const event = { type: 'operator.message' as const, text: 'retain receipt' }; eventQueue.enqueue(event);
    const shutdown = new AbortController();
    const inbox = new ConductorRecoveryInbox();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const release = inbox.release.bind(inbox);
    vi.spyOn(inbox, 'release').mockImplementation(reservation => { release(reservation); throw new Error('release notification'); });
    const settled = vi.fn();
    const late = vi.fn();
    try {
      const driver = runConductorSessionDriver({
        ...createDriverOptions({ eventQueue, conductor }), skipInitialSend: true,
        shutdownSignal: shutdown.signal, operatorCanInspectRecovery: true, recoveryInbox: inbox,
        dispatchLifecycle: lifecycle, onDispatchBatchSettled: settled, onLateSendComplete: late,
      });
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      shutdown.abort();
      await expect(driver).rejects.toThrow('cleanup or notification failed');
      expect(lifecycle.state).toBe('unavailable');
      expect(settled).toHaveBeenCalledOnce();
      expect(settled.mock.calls[0]![0]).toMatchObject({ events: [event], error: expect.any(Error) });
      const reconnect = lifecycle.beginReconnect()!;
      lifecycle.settleReconnect(reconnect, true);
      const nextLease = lifecycle.beginSend({ events: [], sourceKey: 'next', operatorInputTexts: [] })!;
      resolveSend({ runId: 'late', status: 'finished', result: 'late result' });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(late).toHaveBeenCalledWith(expect.objectContaining({ runId: 'late', status: 'finished', result: 'late result' }));
      expect(settled).toHaveBeenCalledOnce();
      expect(lifecycle.state).toBe('in_flight');
      lifecycle.settleSend(nextLease, { outcome: 'completed' });
    } finally { inbox.dispose(); }
  });

  it('stops with interrupted when shutdown aborts during the initial conductor send', async () => {
    let resolveInitialSend!: (value: {
      runId: string;
      status: string;
      result: string;
      promptCompleted: true;
    }) => void;
    const initialSend = new Promise<{
      runId: string;
      status: string;
      result: string;
      promptCompleted: true;
    }>((resolve) => {
      resolveInitialSend = resolve;
    });
    const send = vi.fn().mockReturnValue(initialSend);
    const conductor = {
      agentId: 'agent-1',
      send,
      close: vi.fn(),
    } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'must remain queued during bootstrap',
    });
    const shutdown = new AbortController();
    const dispatchLifecycle = new ConductorDispatchLifecycle();
    const onSendComplete = vi.fn();
    const onLateSendComplete = vi.fn(() => { throw new Error('late observer failed'); });
    const baseOptions = createDriverOptions({ eventQueue, conductor });

    const driverPromise = runConductorSessionDriver({
      ...baseOptions,
      dispatchLifecycle,
      shutdownSignal: shutdown.signal,
      onSendComplete,
      onLateSendComplete,
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    shutdown.abort();

    const result = await awaitDriverWithTimeout(driverPromise, shutdown);

    expect(result.stopReason).toBe('interrupted');
    expect(result.autonomousTurns).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(eventQueue.snapshot()).toEqual([
      expect.objectContaining({
        type: 'operator.message',
        text: 'must remain queued during bootstrap',
      }),
    ]);
    expect(dispatchLifecycle.state).toBe('unavailable');
    const reconnect = dispatchLifecycle.beginReconnect()!;
    dispatchLifecycle.settleReconnect(reconnect, true);
    const nextLease = dispatchLifecycle.beginSend({ events: [], sourceKey: 'next', operatorInputTexts: [] })!;
    // Work from a later attempt must not be attributed to the abandoned send.
    baseOptions.workerDispatches.push({} as never);
    baseOptions.workerFailures.push({} as never);

    resolveInitialSend({
      runId: 'run-initial',
      status: 'finished',
      promptCompleted: true,
      result: 'late bootstrap completion',
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(dispatchLifecycle.state).toBe('in_flight');
    expect(onSendComplete).not.toHaveBeenCalled();
    expect(onLateSendComplete).toHaveBeenCalledOnce();
    expect(onLateSendComplete).toHaveBeenCalledWith(expect.objectContaining({
      runId: 'run-initial', status: 'finished', result: 'late bootstrap completion',
      workerDispatches: 0, workerFailures: 0,
    }));
    dispatchLifecycle.settleSend(nextLease, { outcome: 'completed' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('dispatches worker.completed without limit when maxTurns is unlimited', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'finished',
        promptCompleted: true,
        result: 'working',
      })
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        promptCompleted: true,
        result: 'done',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const openQuestions = new OpenQuestionRegistry();
    const onOpenQuestionEnqueued = vi.fn();
    const options = createDriverOptions({ eventQueue, conductor, openQuestions, maxTurns: 0, runningCount: 1 });

    const driverPromise = runConductorSessionDriver({
      ...options,
      onOpenQuestionEnqueued,
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    options.workerSession.runtime.runningCount = 0;

    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'worker',
        acpSessionId: 'sess-1',
        status: 'finished',
        result: 'ok',
      },
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(2);
    expect(onOpenQuestionEnqueued).not.toHaveBeenCalled();
    expect(openQuestions.listOpen()).toEqual([]);
    expect(result.autonomousTurns).toBe(2);
    expect(result.stopReason).toBe('completed');
  });

  it('emits started → phase → progress → completed in order', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'running',
        result: 'working',
      })
      .mockImplementationOnce(async (_message, callbacks) => {
        callbacks?.onOutputPhase?.('thinking');
        callbacks?.onToolCallStarted?.({
          runId: 'run-2',
          tool: 'shell',
          callId: 'call-1',
        });
        return {
          runId: 'run-2',
          status: 'finished',
          result: 'done',
        };
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const lifecycle: string[] = [];

    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, maxTurns: 5 }),
      onSendStarted: () => {
        lifecycle.push('started');
      },
      onSendProgress: () => {
        lifecycle.push('progress');
      },
      onOutputPhase: (phase) => {
        lifecycle.push(phase);
      },
      onSendComplete: () => {
        lifecycle.push('completed');
      },
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    lifecycle.push('after-initial-started');

    eventQueue.enqueue({
      type: 'operator.message',
      text: 'continue',
    });

    await driverPromise;

    expect(lifecycle).toEqual([
      'started',
      'completed',
      'after-initial-started',
      'started',
      'thinking',
      'progress',
      'completed',
    ]);
  });

  it('does not start a second dispatch while conductor send is in-flight', async () => {
    let resolveSecondSend!: (value: {
      runId: string;
      status: string;
      result: string;
    }) => void;
    const secondSendPromise = new Promise<{
      runId: string;
      status: string;
      result: string;
    }>((resolve) => {
      resolveSecondSend = resolve;
    });

    const send = vi
      .fn()
      .mockResolvedValueOnce({
        runId: 'run-1',
        status: 'running',
        result: 'working',
      })
      .mockReturnValueOnce(secondSendPromise)
      .mockResolvedValueOnce({
        runId: 'run-3',
        status: 'finished',
        result: 'done',
      });

    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();

    const driverPromise = runConductorSessionDriver(
      createDriverOptions({ eventQueue, conductor, maxTurns: 5 }),
    );

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    eventQueue.enqueue({ type: 'operator.message', text: 'first while in-flight' });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenCalledTimes(2);

    eventQueue.enqueue({ type: 'operator.message', text: 'second after first completes' });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).toHaveBeenCalledTimes(2);

    resolveSecondSend({
      runId: 'run-2',
      status: 'running',
      result: 'still working',
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    await driverPromise;
  });

  it('notifies the view when an idle message arrives through a queue waiter', async () => {
    const shutdown = new AbortController();
    const eventQueue = new SessionEventQueue();
    const send = vi.fn().mockResolvedValue({
      runId: 'initial', status: 'finished', result: 'working',
    });
    const options = createDriverOptions({
      eventQueue,
      conductor: { agentId: 'agent', send, close: vi.fn() } as unknown as ConductorAgent,
      runningCount: 1,
    });
    const snapshots: unknown[] = [];
    const driver = runConductorSessionDriver({
      ...options,
      shutdownSignal: shutdown.signal,
      onOperatorQueueChanged: () => snapshots.push(eventQueue.snapshot()),
    });
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(options.onSendComplete).toHaveBeenCalled());
      eventQueue.enqueue({ type: 'operator.message', text: 'wait', delivery: 'idle' });
      await vi.waitFor(() => expect(snapshots).toContainEqual([
        { type: 'operator.message', text: 'wait', delivery: 'idle' },
      ]));
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      shutdown.abort();
      await driver;
    }
  });

  it('holds idle operator input through active worker work, then dispatches it', async () => {
    let resolveInitialSend!: (value: {
      runId: string;
      status: string;
      result: string;
    }) => void;
    const initialSend = new Promise<{
      runId: string;
      status: string;
      result: string;
    }>((resolve) => {
      resolveInitialSend = resolve;
    });
    let resolveWorkerSend!: (value: {
      runId: string;
      status: string;
      result: string;
    }) => void;
    const workerSend = new Promise<{
      runId: string;
      status: string;
      result: string;
    }>((resolve) => {
      resolveWorkerSend = resolve;
    });
    const send = vi
      .fn()
      .mockReturnValueOnce(initialSend)
      .mockReturnValueOnce(workerSend)
      .mockResolvedValueOnce({
        runId: 'run-operator',
        status: 'finished',
        result: 'operator handled',
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const options = createDriverOptions({
      eventQueue,
      conductor,
      runningCount: 1,
      maxTurns: 5,
    });
    const dispatched = vi.fn();
    const driverPromise = runConductorSessionDriver({
      ...options,
      onOperatorDispatched: (events) => {
        if (events.some((event) => event.type === 'operator.message')) {
          dispatched(events, eventQueue.snapshot());
        }
      },
    });

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    eventQueue.enqueue({
      type: 'operator.message',
      text: 'wait until workers settle',
      delivery: 'idle',
    });
    eventQueue.enqueue({
      type: 'worker.completed',
      result: {
        name: 'implementer',
        kind: 'implementer',
        acpSessionId: 'worker-session',
        status: 'finished',
        result: 'worker finished',
      },
    });

    resolveInitialSend({
      runId: 'run-initial',
      status: 'finished',
      result: 'dispatched work',
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(String(send.mock.calls[1]![0])).toContain('worker.completed');
    expect(String(send.mock.calls[1]![0])).not.toContain(
      'wait until workers settle',
    );
    expect(eventQueue.snapshot()).toContainEqual({
      type: 'operator.message', text: 'wait until workers settle', delivery: 'idle',
    });
    expect(dispatched).not.toHaveBeenCalled();

    options.workerSession.runtime.runningCount = 0;
    resolveWorkerSend({
      runId: 'run-worker',
      status: 'finished',
      result: 'worker acknowledged',
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(String(send.mock.calls[2]![0])).toContain(
      'wait until workers settle',
    );
    expect(dispatched).toHaveBeenCalledWith(
      [expect.objectContaining({ type: 'operator.message', delivery: 'idle' })],
      [],
    );
    await driverPromise;
  });

  it.each(['resolved', 'pending'] as const)('applies a queued interrupt to the active normal attempt when cancel is %s', async (cancelState) => {
    const firstSend = deferred<{ runId: string; status: 'cancelled'; result: string }>();
    const send = vi.fn().mockReturnValueOnce(firstSend.promise).mockResolvedValueOnce({
      runId: 'run-operator', status: 'finished', result: 'operator handled',
    });
    const cancel = cancelState === 'pending' ? vi.fn(() => new Promise<void>(() => {})) : vi.fn().mockResolvedValue(undefined);
    const conductor = { agentId: 'agent-1', send, cancel, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    const lifecycle = new ConductorDispatchLifecycle<ConductorDispatchPayload>();
    const begin = vi.spyOn(lifecycle, 'beginNormalSend');
    const matches = vi.spyOn(lifecycle, 'matchesInterrupt');
    const shutdown = new AbortController();
    eventQueue.enqueue({ type: 'operator.message', text: 'original batch' });
    const driverPromise = runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor }),
      skipInitialSend: true, dispatchLifecycle: lifecycle, shutdownSignal: shutdown.signal,
    });

    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      const target = begin.mock.results[0]!.value!;
      const onOperatorMessageQueued = vi.fn((event) => lifecycle.requestInterrupt(event, vi.fn()));
      expect(enqueueOperatorMessage({
        message: 'stop the current turn', delivery: 'interrupt', conductorTurn: 1,
        eventQueue, sessionLogger: { emit: vi.fn() }, onOperatorMessageQueued,
      })).toBe(true);
      expect(onOperatorMessageQueued).toHaveReturnedWith('started');
      expect(cancel).toHaveBeenCalledOnce();
      firstSend.resolve({ runId: 'run-original', status: 'cancelled', result: 'partial output' });
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(matches).toHaveBeenCalledWith(target);
      expect(String(send.mock.calls[1]![0])).toContain('stop the current turn');
      expect(String(send.mock.calls[1]![0])).not.toContain('original batch');
      expect(lifecycle.agentStatus).toBe('succeeded');
    } finally {
      shutdown.abort();
      await driverPromise;
    }
  });

  it('does not dispatch permission.pending until the initial send completes', async () => {
    let resolveInitialSend!: (value: {
      runId: string;
      status: 'running';
      result: string;
    }) => void;
    const initialSend = new Promise<{
      runId: string;
      status: 'running';
      result: string;
    }>((resolve) => {
      resolveInitialSend = resolve;
    });
    const send = vi
      .fn()
      .mockReturnValueOnce(initialSend)
      .mockResolvedValueOnce({
        runId: 'run-2',
        status: 'finished',
        result: 'permission handled',
      });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();

    const driverPromise = runConductorSessionDriver(
      createDriverOptions({ eventQueue, conductor, maxTurns: 5 }),
    );

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    eventQueue.enqueue({
      type: 'permission.pending',
      permission: {
        id: 'permission-initial-send',
        workerId: 'worker-1',
        createdAt: 1,
        request: { toolName: 'Shell', sessionId: 'sess-1' },
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).toHaveBeenCalledTimes(1);

    resolveInitialSend({
      runId: 'run-1',
      status: 'running',
      result: 'initial send completed',
    });

    const result = await driverPromise;

    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[1]![0])).toContain('permission.pending');
    expect(result.stopReason).toBe('completed');
  });

  it('dispatches queued permission.pending immediately when the initial send is skipped', async () => {
    const send = vi.fn().mockResolvedValue({
      runId: 'run-permission',
      status: 'finished',
      result: 'permission handled',
    });
    const conductor = { agentId: 'agent-1', send, close: vi.fn() } as unknown as ConductorAgent;
    const eventQueue = new SessionEventQueue();
    eventQueue.enqueue({
      type: 'permission.pending',
      permission: {
        id: 'permission-resume',
        workerId: 'worker-1',
        createdAt: 1,
        request: { toolName: 'Shell', sessionId: 'sess-1' },
      },
    });

    const result = await runConductorSessionDriver({
      ...createDriverOptions({ eventQueue, conductor, maxTurns: 5 }),
      skipInitialSend: true,
    });

    expect(send).toHaveBeenCalledOnce();
    expect(String(send.mock.calls[0]![0])).toContain('permission.pending');
    expect(result.sendCount).toBe(1);
    expect(result.stopReason).toBe('completed');
  });
});
