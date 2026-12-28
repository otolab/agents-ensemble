import { describe, expect, it } from 'vitest';
import { SessionUsageTracker } from '@agents-ensemble/core';
import {
  INITIAL_SESSION_DISPLAY_STATE,
  reduceDisplayState,
} from './session-display-reducer.js';

const TEST_DISPATCH = {
  name: 'implementer',
  kind: 'implementer',
  issue: {
    owner: 'o',
    repo: 'r',
    number: 1,
    url: 'https://github.com/o/r/issues/1',
  },
  worktree: {
    path: '/wt',
    branch: 'b',
    issue: {
      owner: 'o',
      repo: 'r',
      number: 1,
      url: 'https://github.com/o/r/issues/1',
    },
  },
  prompt: 'p',
  promptResult: { stopReason: 'end_turn', responseText: 'done' },
  acpSessionId: 's',
} as const;

const OPEN_QUESTION = {
  id: 'inq-1',
  question: 'approve merge?',
  responseType: 'yes_no' as const,
  source: 'conductor' as const,
  status: 'open' as const,
  askedAt: 1,
};

describe('reduceDisplayState', () => {
  it('tracks worker prompt lifecycle as running then idle', () => {
    let state = INITIAL_SESSION_DISPLAY_STATE;

    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.started',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'harness',
    });
    expect(state.workers.implementer).toEqual({
      kind: 'implementer',
      status: 'running',
    });

    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.completed',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'harness',
      stopReason: 'end_turn',
    });
    expect(state.workers.implementer).toEqual({
      kind: 'implementer',
      status: 'idle',
    });
  });

  it('does not project prompt failure telemetry as lifecycle state', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [{ name: 'reviewer', kind: 'reviewer' }],
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.failed',
      name: 'reviewer',
      kind: 'reviewer',
      workerId: 'w-2',
      source: 'harness',
      error: 'attach failed',
    });

    expect(state.workers.reviewer).toEqual({
      kind: 'reviewer',
      status: 'idle',
    });
  });

  it('keeps idle when delayed worker.failed follows a nonterminal prompt failure', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [{ name: 'implementer', kind: 'implementer' }],
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'processing',
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.failed',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'conductor',
      error: 'prompt failed',
    });
    expect(state.workers.implementer?.status).toBe('running');

    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'idle',
    });
    state = reduceDisplayState(state, {
      type: 'worker.failed',
      failure: {
        workerId: 'w-1',
        name: 'implementer',
        kind: 'implementer',
        error: 'prompt failed',
        issueUrl: 'https://github.com/o/r/issues/1',
      },
    });
    expect(state.workers.implementer?.status).toBe('idle');
  });

  it('keeps the next prompt running when delayed worker.failed arrives', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'processing',
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.failed',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'conductor',
      error: 'previous prompt failed',
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'processing',
    });
    state = reduceDisplayState(state, {
      type: 'worker.failed',
      failure: {
        workerId: 'w-1',
        name: 'implementer',
        kind: 'implementer',
        error: 'previous prompt failed',
        issueUrl: 'https://github.com/o/r/issues/1',
      },
    });

    expect(state.workers.implementer?.status).toBe('running');
  });

  it('keeps failed on attach fatal failure via harness.worker.state failed', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [{ name: 'reviewer', kind: 'reviewer' }],
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'reviewer',
      kind: 'reviewer',
      workerId: 'w-2',
      state: 'failed',
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.failed',
      name: 'reviewer',
      kind: 'reviewer',
      workerId: 'w-2',
      source: 'harness',
      error: 'attach failed',
    });
    state = reduceDisplayState(state, {
      type: 'worker.failed',
      failure: {
        workerId: 'w-2',
        name: 'reviewer',
        kind: 'reviewer',
        error: 'attach failed',
        issueUrl: 'https://github.com/o/r/issues/1',
      },
    });

    expect(state.workers.reviewer).toEqual({
      kind: 'reviewer',
      status: 'failed',
    });
  });

  it('keeps failed on lazy init failure after delayed worker.failed', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [{ name: 'reviewer', kind: 'reviewer' }],
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.failed',
      name: 'reviewer',
      kind: 'reviewer',
      workerId: 'w-2',
      source: 'harness',
      error: 'init failed',
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'reviewer',
      kind: 'reviewer',
      workerId: 'w-2',
      state: 'failed',
    });
    state = reduceDisplayState(state, {
      type: 'worker.failed',
      failure: {
        workerId: 'w-2',
        name: 'reviewer',
        kind: 'reviewer',
        error: 'init failed',
        issueUrl: 'https://github.com/o/r/issues/1',
      },
    });

    expect(state.workers.reviewer).toEqual({
      kind: 'reviewer',
      status: 'failed',
    });
  });

  it('tracks conductor-sourced prompt as running then idle', () => {
    let state = INITIAL_SESSION_DISPLAY_STATE;

    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.started',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'conductor',
    });
    expect(state.workers.implementer?.status).toBe('running');

    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.completed',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'conductor',
      stopReason: 'end_turn',
    });
    expect(state.workers.implementer).toEqual({
      kind: 'implementer',
      status: 'idle',
    });
  });

  it('seeds profile workers as idle on harness.session.workers', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [
        { name: 'implementer', kind: 'implementer' },
        { name: 'reviewer', kind: 'reviewer' },
      ],
    });

    expect(state.workers.implementer).toEqual({
      kind: 'implementer',
      status: 'idle',
    });
    expect(state.workers.reviewer).toEqual({
      kind: 'reviewer',
      status: 'idle',
    });
  });

  it('seeds profile workers as sleep when lazy attach is enabled', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [{ name: 'implementer', kind: 'implementer' }],
      initialState: 'sleeping',
    });

    expect(state.workers.implementer).toEqual({
      kind: 'implementer',
      status: 'sleep',
    });
  });

  it('maps harness.worker.state attaching and processing to running', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [{ name: 'implementer', kind: 'implementer' }],
    });

    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'attaching',
    });
    expect(state.workers.implementer?.status).toBe('running');

    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'processing',
    });
    expect(state.workers.implementer?.status).toBe('running');

    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'idle',
    });
    expect(state.workers.implementer?.status).toBe('idle');
  });

  it('does not force idle on harness worker.round when worker is not running', () => {
    const seeded = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [{ name: 'implementer', kind: 'implementer' }],
    });
    const processing = reduceDisplayState(seeded, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'processing',
    });

    const state = reduceDisplayState(processing, {
      type: 'worker.round',
      dispatch: { ...TEST_DISPATCH, source: 'harness' },
    });

    expect(state.workers.implementer?.status).toBe('running');
  });

  it('retains ACP totals across init, lifecycle changes and worker recreation', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers', workers: [{ name: 'implementer', kind: 'implementer' }],
    });
    state = reduceDisplayState(state, { type: 'harness.worker.state', name: 'implementer', kind: 'implementer', workerId: 'old', state: 'processing' });
    state = reduceDisplayState(state, {
      type: 'worker.round', dispatch: { ...TEST_DISPATCH, source: 'harness' },
      acpTokenTotals: { inputTokens: 0, outputTokens: null },
    });
    expect(state.workers.implementer).toMatchObject({ status: 'running', tokenTotals: { inputTokens: 0, outputTokens: null } });
    state = reduceDisplayState(state, { type: 'harness.worker.state', name: 'implementer', kind: 'implementer', workerId: 'new', state: 'failed' });
    state = reduceDisplayState(state, { type: 'harness.worker.prompt.started', name: 'implementer', kind: 'implementer', workerId: 'new', source: 'conductor' });
    state = reduceDisplayState(state, { type: 'worker.round', dispatch: { ...TEST_DISPATCH, source: 'conductor' }, acpTokenTotals: { inputTokens: 15, outputTokens: null } });
    expect(state.workers.implementer).toMatchObject({ status: 'idle', tokenTotals: { inputTokens: 15, outputTokens: null } });
    state = reduceDisplayState(state, { type: 'harness.worker.state', name: 'implementer', kind: 'implementer', workerId: 'new', state: 'idle' });
    expect(state.workers.implementer?.tokenTotals).toEqual({ inputTokens: 15, outputTokens: null });
  });

  it('preserves the tier disclosure from a recorded worker round through the display event', () => {
    const tracker = new SessionUsageTracker({ modelCostRates: () => ({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, tiers: [{}] }) });
    tracker.recordWorkerRound({ name: 'implementer', kind: 'implementer', prompt: '', modelId: 'model', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } });
    const totals = tracker.getWorkerAcpTokenTotals('implementer')!;
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, { type: 'harness.session.workers', workers: [{ name: 'implementer', kind: 'implementer' }] });
    state = reduceDisplayState(state, { type: 'worker.round', dispatch: TEST_DISPATCH, acpTokenTotals: totals });
    expect(state.workers.implementer?.tokenTotals?.cost).toEqual({ kind: 'estimated', amountUsd: 3, estimatedCostIgnoresTiers: true });
  });

  it('updates invalidated conductor and worker totals without losing them on status changes', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, { type: 'conductor.send.started', sendCount: 1 });
    state = reduceDisplayState(state, { type: 'conductor.send', sendCount: 1, runId: '1', status: 'finished', workerDispatches: 0, workerFailures: 0, sdkTokenTotals: { inputTokens: 10, outputTokens: 2 } });
    state = reduceDisplayState(state, { type: 'conductor.send.started', sendCount: 2 });
    expect(state.workers.conductor?.tokenTotals).toEqual({ inputTokens: 10, outputTokens: 2 });
    state = reduceDisplayState(state, { type: 'conductor.send', sendCount: 2, runId: '2', status: 'error', workerDispatches: 0, workerFailures: 0, sdkTokenTotals: { inputTokens: null, outputTokens: 3 } });
    expect(state.workers.conductor?.tokenTotals).toEqual({ inputTokens: null, outputTokens: 3 });
    state = reduceDisplayState(state, { type: 'harness.session.workers', workers: [{ name: 'implementer', kind: 'implementer' }] });
    state = reduceDisplayState(state, { type: 'worker.round', dispatch: { ...TEST_DISPATCH, source: 'harness' }, acpTokenTotals: { inputTokens: 5, outputTokens: 2 } });
    state = reduceDisplayState(state, { type: 'worker.round', dispatch: { ...TEST_DISPATCH, source: 'harness' }, acpTokenTotals: { inputTokens: null, outputTokens: 2 } });
    expect(state.workers.implementer?.tokenTotals).toEqual({ inputTokens: null, outputTokens: 2 });
  });

  it('keeps running across preempt cancel without completed', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.session.workers',
      workers: [{ name: 'implementer', kind: 'implementer' }],
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.started',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'conductor',
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.state',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      state: 'processing',
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.started',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'conductor',
    });

    expect(state.workers.implementer?.status).toBe('running');
  });

  it('sets worker idle after instruction round via worker.round fallback', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'worker.round',
      dispatch: { ...TEST_DISPATCH, source: 'conductor' },
    });

    expect(state.workers.implementer).toEqual({
      kind: 'implementer',
      status: 'idle',
    });
  });

  it('sets worker running on harness.worker.acp.update during prompt', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.worker.acp.update',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      sessionUpdate: 'agent_thought_chunk',
      sessionId: 'sess-1',
    });

    expect(state.workers.implementer).toEqual({
      kind: 'implementer',
      status: 'running',
      activity: 'thinking',
    });
  });

  it('ignores unclassified harness.worker.acp.update chunks', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.worker.acp.update',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      sessionUpdate: 'session_info_update',
    });

    expect(state.workers.implementer).toBeUndefined();
  });

  it('updates activity hint only when phase changes', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.worker.acp.update',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      sessionUpdate: 'agent_thought_chunk',
    });
    const afterThinking = state;

    state = reduceDisplayState(state, {
      type: 'harness.worker.acp.update',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      sessionUpdate: 'agent_thought_chunk',
    });
    expect(state).toBe(afterThinking);

    state = reduceDisplayState(state, {
      type: 'harness.worker.acp.update',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      sessionUpdate: 'tool_call',
      toolName: 'Shell',
    });
    expect(state.workers.implementer?.activity).toBe('calling: Shell');
  });

  it('tracks running via acp update then idle after round completion', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.worker.acp.update',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      sessionUpdate: 'tool_call_update',
      toolName: 'Edit',
    });
    expect(state.workers.implementer?.status).toBe('running');
    expect(state.workers.implementer?.activity).toBe('editing: Edit');

    state = reduceDisplayState(state, {
      type: 'worker.round',
      dispatch: { ...TEST_DISPATCH, source: 'conductor' },
    });
    expect(state.workers.implementer?.status).toBe('idle');
  });

  it('does not create a lifecycle status from worker.failed alone', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'worker.failed',
      failure: {
        workerId: 'w-1',
        name: 'implementer',
        kind: 'implementer',
        error: 'prompt failed',
        issueUrl: 'https://github.com/o/r/issues/1',
      },
    });

    expect(state).toBe(INITIAL_SESSION_DISPLAY_STATE);
  });

  it('updates conductorOutput on finished conductor.send', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'conductor.send',
      sendCount: 1,
      runId: 'run-1',
      status: 'finished',
      result: '  hello conductor  ',
      workerDispatches: 0,
      workerFailures: 0,
    });

    expect(state.conductorOutput).toBe('hello conductor');
    expect(state.workers.conductor).toEqual({
      kind: 'conductor',
      status: 'idle',
    });
  });

  it('tracks dispatch hold state and buffered trigger count through pending flush', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'conductor.dispatch_hold',
      status: 'updated',
      hold: true,
      heldEventCount: 3,
    });

    expect(state.dispatchHold).toEqual({
      hold: true,
      heldEventCount: 3,
    });

    const released = reduceDisplayState(state, {
      type: 'conductor.dispatch_hold',
      status: 'released',
      hold: false,
      heldEventCount: 1,
      flushedEventCount: 3,
    });
    expect(released.dispatchHold).toEqual({
      hold: false,
      heldEventCount: 1,
    });

    const flushed = reduceDisplayState(released, {
      type: 'conductor.dispatch_hold',
      status: 'updated',
      hold: false,
      heldEventCount: 0,
    });
    expect(flushed.dispatchHold).toEqual({
      hold: false,
      heldEventCount: 0,
    });
  });

  it('does not update conductorOutput on error conductor.send', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'conductor.send',
      sendCount: 1,
      runId: 'run-1',
      status: 'error',
      error: { message: 'Model Blocked' },
      workerDispatches: 0,
      workerFailures: 0,
    });

    expect(state.conductorOutput).toBeNull();
    expect(state.workers.conductor).toEqual({
      kind: 'conductor',
      status: 'idle',
    });
  });

  it('tracks conductor in-flight lifecycle as running then idle', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'conductor.send.started',
      sendCount: 1,
      dispatchSource: 'operator',
    });
    expect(state.workers.conductor).toEqual({
      kind: 'conductor',
      status: 'running',
    });

    state = reduceDisplayState(state, {
      type: 'conductor.send',
      sendCount: 1,
      runId: 'run-1',
      status: 'finished',
      result: 'done',
      workerDispatches: 0,
      workerFailures: 0,
    });
    expect(state.workers.conductor).toEqual({
      kind: 'conductor',
      status: 'idle',
    });
  });

  it('updates conductor activity hint on send.progress', () => {
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'conductor.send.started',
      sendCount: 1,
    });
    state = reduceDisplayState(state, {
      type: 'conductor.send.progress',
      sendCount: 1,
      runId: 'run-1',
      tool: 'read',
    });
    expect(state.workers.conductor).toEqual({
      kind: 'conductor',
      status: 'running',
      activity: 'reading',
    });

    const afterReading = state;
    state = reduceDisplayState(state, {
      type: 'conductor.send.progress',
      sendCount: 1,
      runId: 'run-1',
      tool: 'read',
    });
    expect(state).toBe(afterReading);

    state = reduceDisplayState(state, {
      type: 'conductor.send.progress',
      sendCount: 1,
      runId: 'run-1',
      tool: 'shell',
    });
    expect(state.workers.conductor?.activity).toBe('calling: Shell');
  });

  it('clears conductor in-flight on cancelled conductor.send', () => {
    const inFlight = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'conductor.send.started',
      sendCount: 2,
      dispatchSource: 'worker:implementer',
    });

    const state = reduceDisplayState(inFlight, {
      type: 'conductor.send',
      sendCount: 2,
      runId: 'run-2',
      status: 'cancelled',
      workerDispatches: 0,
      workerFailures: 0,
    });

    expect(state.workers.conductor).toEqual({
      kind: 'conductor',
      status: 'idle',
    });
  });

  it('tracks open questions via open.question.enqueued', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'open.question.enqueued',
      question: OPEN_QUESTION,
    });

    expect(state.openQuestions).toEqual([OPEN_QUESTION]);
  });

  it('removes answered open question on escalation.recorded', () => {
    const withQuestion = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'open.question.enqueued',
      question: OPEN_QUESTION,
    });

    const state = reduceDisplayState(withQuestion, {
      type: 'escalation.recorded',
      record: {
        question: 'approve merge?',
        responseType: 'yes_no',
        answer: 'yes',
      },
    });

    expect(state.openQuestions).toEqual([]);
  });

  it('ignores harness events outside display state', () => {
    const state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, {
      type: 'harness.worktree',
      path: '/wt',
      branch: 'b',
      mode: 'isolated',
    });

    expect(state).toBe(INITIAL_SESSION_DISPLAY_STATE);
  });

  it('covers four-pane state in one session flow', () => {
    let state = INITIAL_SESSION_DISPLAY_STATE;

    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.started',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'harness',
    });
    state = reduceDisplayState(state, {
      type: 'harness.worker.prompt.completed',
      name: 'implementer',
      kind: 'implementer',
      workerId: 'w-1',
      source: 'harness',
      stopReason: 'end_turn',
    });
    state = reduceDisplayState(state, {
      type: 'conductor.send',
      sendCount: 1,
      runId: 'run-1',
      status: 'finished',
      result: 'proceed',
      workerDispatches: 0,
      workerFailures: 0,
    });
    state = reduceDisplayState(state, {
      type: 'open.question.enqueued',
      question: OPEN_QUESTION,
    });
    state = reduceDisplayState(state, {
      type: 'worker.round',
      dispatch: TEST_DISPATCH,
    });

    expect(state.workers.implementer?.status).toBe('idle');
    expect(state.conductorOutput).toBe('proceed');
    expect(state.openQuestions).toHaveLength(1);
  });
});
