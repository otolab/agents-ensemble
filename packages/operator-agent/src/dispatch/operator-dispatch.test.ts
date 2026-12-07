import { describe, expect, it, vi } from 'vitest';
import {
  createOperatorDispatchQueue,
  DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
  formatOperatorDispatchBatch,
  selectOperatorDispatchBatch,
  type OperatorDispatchEvent,
} from './operator-dispatch.js';
import { CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT } from '@agents-ensemble/core/operator-runtime';

function report(
  conductorAgentId: string,
  reportType:
    | 'session_state'
    | 'open_question'
    | 'conductor_message'
    | 'idle_candidate' =
    'session_state',
  text = conductorAgentId,
  arrival = 0,
  sendCount?: number,
): OperatorDispatchEvent {
  return {
    type: 'report',
    reportType,
    conductorAgentId,
    issueUrl: `https://github.com/example/repo/issues/${conductorAgentId}`,
    text,
    ...(sendCount !== undefined ? { sendCount } : {}),
    arrival,
    readyAt: 0,
  };
}

describe('operator dispatch batching', () => {
  it.each([
    { focus: 'one', weight: 1, debounce: 0, request: false, expected: false },
    { focus: 'other', weight: 1, debounce: 0, request: false, expected: false },
    { focus: 'one', weight: 10, debounce: 1000, request: false, expected: false },
    { focus: 'one', weight: 10, debounce: 0, request: false, expected: true },
    { focus: 'other', weight: 10, debounce: 0, request: false, expected: true },
    { focus: undefined, weight: 10, debounce: 0, request: false, expected: false },
    { focus: 'one', weight: 1, debounce: 0, request: true, expected: false },
  ])('records only a report selected without focus: $focus $weight $debounce $request', ({ focus, weight, debounce, request, expected }) => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    try {
      const events: Record<string, unknown>[] = [];
      const queue = createOperatorDispatchQueue({ ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
        pushThreshold: 10, reportWeights: { session_state: weight, open_question: 10, conductor_message: 5, idle_candidate: 1 },
      }, undefined, (event) => events.push(event));
      queue.enqueueReport({ type: 'report', reportType: 'session_state', reportId: 'r', conductorAgentId: 'one', issueUrl: 'https://example.com/1', text: 'x' }, debounce);
      if (focus) queue.setFocus(focus);
      if (request) queue.requestReports('one');
      queue.selectBatch({ continuationConsumed: false }, 100);
      queue.selectBatch({ continuationConsumed: false }, 100);
      expect(events.filter((event) => event.type === 'report.deferred_by_focus')).toHaveLength(expected ? 1 : 0);
    } finally { now.mockRestore(); }
  });

  it('does not attribute normal priority or user selection to focus', () => {
    const events: Record<string, unknown>[] = [];
    const queue = createOperatorDispatchQueue(DEFAULT_OPERATOR_DISPATCH_SCHEDULING, undefined, (event) => events.push(event));
    queue.enqueueReport({ type: 'report', reportType: 'open_question', reportId: 'focused', conductorAgentId: 'one', issueUrl: 'https://example.com/1', text: 'x' }, 0);
    queue.enqueueReport({ type: 'report', reportType: 'session_state', reportId: 'other', conductorAgentId: 'two', issueUrl: 'https://example.com/2', text: 'x' }, 0);
    queue.setFocus('one');
    queue.selectBatch({ continuationConsumed: false });
    queue.enqueueUser('hello');
    queue.selectBatch({ continuationConsumed: false });
    expect(events.filter((event) => event.type === 'report.deferred_by_focus')).toHaveLength(0);
  });

  it('holds low weight reports until requested, including during focus', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const queue = createOperatorDispatchQueue({
        ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
        pushThreshold: 10,
        reportWeights: { session_state: 1, open_question: 10, conductor_message: 5, idle_candidate: 1 },
      });
      queue.enqueueReport({
        type: 'report', reportType: 'session_state', reportId: 'one',
        conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'one',
      }, 60_000);
      now.mockReturnValue(100_000);
      expect(queue.selectBatch({ continuationConsumed: false })).toBeUndefined();
      queue.setFocus('one');
      queue.setHold(true);
      expect(queue.requestReports('one')).toBe(true);
      expect(queue.selectBatch({ continuationConsumed: false })).toBeUndefined();
      queue.setHold(false);
      const batch = queue.selectBatch({ continuationConsumed: false });
      expect(batch?.events).toHaveLength(1);
      expect(batch?.eligibility).toBe('request');
      expect(batch?.deadlineReason).toBe('unknown');
    } finally {
      now.mockRestore();
    }
  });

  it('waits from threshold crossing and keeps a frozen retry ahead of new reports', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const queue = createOperatorDispatchQueue({
        ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
        batchMaxWaitMs: 30_000,
        pushThreshold: 2,
        reportWeights: { session_state: 1, open_question: 10, conductor_message: 5, idle_candidate: 1 },
      });
      const event = (reportId: string) => ({
        type: 'report' as const, reportType: 'session_state' as const, reportId,
        conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: reportId,
      });
      queue.enqueueReport(event('first'), 120_000);
      now.mockReturnValue(50_000);
      queue.enqueueDebouncedReports([event('second')], 120_000);
      expect(queue.nextReadyAt()).toBe(80_000);
      expect(queue.selectBatch({ continuationConsumed: false }, 79_999)).toBeUndefined();
      now.mockReturnValue(80_000);
      const batch = queue.selectBatch({ continuationConsumed: false })!;
      expect(batch.eligibility).toBe('threshold');
      expect(batch.deadlineReason).toBe('cap');
      expect(batch.events.map((item) => item.type === 'report' && item.reportId)).toEqual(['first', 'second']);
      queue.commitBatch(batch);
      for (const item of batch.events) queue.requeue(item, Date.now() + 5_000);
      queue.enqueueReport(event('third'), 0);
      expect(queue.requestReports('one')).toBe(true);
      expect(queue.selectBatch({ continuationConsumed: false })).toBeUndefined();
      now.mockReturnValue(85_000);
      const retry = queue.selectBatch({ continuationConsumed: false })!;
      expect(retry.batchId).toBe(batch.batchId);
      expect(retry.events.map((item) => item.type === 'report' && item.reportId)).toEqual(['first', 'second']);
    } finally {
      now.mockRestore();
    }
  });

  it('preserves a quiet deadline after a later update and reports equal deadlines as a tie', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const add = (queue: ReturnType<typeof createOperatorDispatchQueue>, reportId: string, debounceMs: number) =>
        queue.enqueueDebouncedReports([{
          type: 'report', reportType: 'session_state', reportId,
          conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: reportId,
        }], debounceMs);
      const queue = createOperatorDispatchQueue({ ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING, batchMaxWaitMs: 30_000 });
      add(queue, 'first', 1_000);
      now.mockReturnValue(3_000);
      add(queue, 'second', 60_000);
      now.mockReturnValue(40_000);
      expect(queue.selectBatch({ continuationConsumed: false })?.deadlineReason).toBe('quiet');

      now.mockReturnValue(50_000);
      const tied = createOperatorDispatchQueue({ ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING, batchMaxWaitMs: 30_000 });
      add(tied, 'tie', 30_000);
      now.mockReturnValue(80_000);
      expect(tied.selectBatch({ continuationConsumed: false })?.deadlineReason).toBe('tie');
    } finally {
      now.mockRestore();
    }
  });

  it('records focus deferral once without changing the selected session', () => {
    const events: Record<string, unknown>[] = [];
    const queue = createOperatorDispatchQueue(DEFAULT_OPERATOR_DISPATCH_SCHEDULING, undefined, (event) => events.push(event));
    for (const id of ['two', 'one']) {
      queue.enqueueReport({ type: 'report', reportType: 'session_state', reportId: id, conductorAgentId: id, issueUrl: `https://github.com/example/repo/issues/${id}`, text: 'private' }, 0);
    }
    queue.setFocus('one');
    expect(queue.selectBatch({ continuationConsumed: false })?.sourceKey).toBe('session:one');
    expect(queue.selectBatch({ continuationConsumed: false })?.sourceKey).toBe('session:one');
    expect(events.filter((event) => event.type === 'report.deferred_by_focus')).toMatchObject([{ reportId: 'two' }]);
    expect(JSON.stringify(events)).not.toContain('private');
  });

  it('retains an explicit request if freezing fails and is rolled back', () => {
    const queue = createOperatorDispatchQueue({
      ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      pushThreshold: 10,
      reportWeights: { session_state: 1, open_question: 10, conductor_message: 5, idle_candidate: 1 },
    });
    queue.setFocus('one');
    queue.enqueueReport({
      type: 'report', reportType: 'session_state', reportId: 'first',
      conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'first',
    }, 0);
    expect(queue.requestReports('one')).toBe(true);
    const batch = queue.selectBatch({ continuationConsumed: false })!;
    expect(() => queue.commitBatch(batch, () => { throw new Error('freeze failed'); })).toThrow('freeze failed');
    queue.rollbackBatchCommit(batch);
    expect(queue.selectBatch({ continuationConsumed: false })?.events).toHaveLength(1);
  });

  it('keeps a later requested report eligible after the earlier frozen retry is acknowledged', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const queue = createOperatorDispatchQueue({
        ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING, pushThreshold: 10,
        reportWeights: { session_state: 1, open_question: 10, conductor_message: 5, idle_candidate: 1 },
      });
      const state = { continuationConsumed: false };
      queue.setFocus('one');
      const add = (reportId: string) => queue.enqueueReport({
        type: 'report', reportType: 'session_state', reportId,
        conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: reportId,
      }, 0);
      add('first');
      expect(queue.requestReports('one')).toBe(true);
      const first = queue.selectBatch(state)!;
      expect(queue.commitBatch(first)).toBe(true);
      add('later');
      expect(queue.requestReports('one')).toBe(true);
      queue.requeue(first.events[0]!, Date.now() + 5_000);
      now.mockReturnValue(6_000);
      const retry = queue.selectBatch(state)!;
      expect(retry.events.map((event) => event.type === 'report' && event.reportId)).toEqual(['first']);
      expect(queue.commitBatch(retry)).toBe(true);
      queue.completeReportRequest(retry.events);
      const later = queue.selectBatch(state)!;
      expect(later.events.map((event) => event.type === 'report' && event.reportId)).toEqual(['later']);
      expect(queue.commitBatch(later)).toBe(true);
      queue.completeReportRequest(later.events);
      add('unrequested');
      expect(queue.selectBatch(state)).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it('keeps a requested retry eligible during focus until acknowledgement', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const queue = createOperatorDispatchQueue({
        ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
        pushThreshold: 10,
        reportWeights: { session_state: 1, open_question: 10, conductor_message: 5, idle_candidate: 1 },
      });
      queue.setFocus('one');
      queue.enqueueReport({
        type: 'report', reportType: 'session_state', reportId: 'first',
        conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'first',
      }, 0);
      expect(queue.requestReports('one')).toBe(true);
      const first = queue.selectBatch({ continuationConsumed: false })!;
      queue.commitBatch(first);
      queue.requeue(first.events[0]!, Date.now() + 5_000);
      expect(queue.selectBatch({ continuationConsumed: false })).toBeUndefined();
      now.mockReturnValue(6_000);
      expect(queue.selectBatch({ continuationConsumed: false })?.batchId).toBe(first.batchId);
      queue.completeReportRequest(first.events);
      expect(queue.selectBatch({ continuationConsumed: false })).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });
  it('preserves branch-specific sorting for NaN and every selected batch reference', () => {
    const a = { ...report('a', 'open_question', 'a', 0), arrivalOrder: 2 };
    const b = { ...report('b', 'session_state', 'b', 1), arrivalOrder: NaN };
    const c1 = { ...report('c', 'open_question', 'c1', 2), arrivalOrder: 1 };
    const c2 = { ...report('c', 'session_state', 'c2', 3), arrivalOrder: 1 };
    const selected = selectOperatorDispatchBatch([a, b, c1, c2], { continuationConsumed: false }, 0)!;
    expect(selected.batch.sourceKey).toBe('session:c');
    expect(selected.batch.selectionReason).toBe('oq');
    expect(selected.batch.events).toHaveLength(2);
    expect(selected.batch.events[0]).toBe(c1);
    expect(selected.batch.events[1]).toBe(c2);
    expect(selected.remaining).toHaveLength(2);
    expect(selected.remaining[0]).toBe(a);
    expect(selected.remaining[1]).toBe(b);
  });

  it('keeps infinite and tied orders in the existing branch and arrival order', () => {
    const plusFirst = { ...report('plus-first', 'open_question', 'first', 0), arrivalOrder: Infinity };
    const plusSecond = { ...report('plus-second', 'open_question', 'second', 1), arrivalOrder: Infinity };
    const minus = { ...report('minus', 'session_state', 'minus', 2), arrivalOrder: -Infinity };
    const plusSelected = selectOperatorDispatchBatch([plusFirst, plusSecond, minus], { continuationConsumed: false }, 0)!;
    expect(plusSelected.batch.sourceKey).toBe('session:plus-first');
    expect(plusSelected.batch.events[0]).toBe(plusFirst);
    const minusQuestion = { ...minus, reportType: 'open_question' as const };
    const minusSelected = selectOperatorDispatchBatch([plusFirst, plusSecond, minusQuestion], { continuationConsumed: false }, 0)!;
    expect(minusSelected.batch.sourceKey).toBe('session:minus');
    expect(minusSelected.batch.events[0]).toBe(minusQuestion);

    const later = { ...report('later', 'open_question', 'later', 8), arrivalOrder: 7 };
    const earlier = { ...report('earlier', 'open_question', 'earlier', 1), arrivalOrder: 7 };
    const tied = selectOperatorDispatchBatch([later, earlier], { continuationConsumed: false }, 0)!;
    expect(tied.batch.sourceKey).toBe('session:earlier');
    expect(tied.batch.events[0]).toBe(earlier);
  });

  it('uses focus before question and continuation without equating priority and report type', () => {
    const question = { ...report('question', 'open_question', 'question', 0), priority: 'normal' as const };
    const focus = { ...report('focus', 'session_state', 'focus', 1), priority: 'open_question' as const };
    const state = { focusSessionId: 'focus', lastDispatchedSourceKey: 'session:question', continuationConsumed: false };
    const focused = selectOperatorDispatchBatch([question, focus], state, 0)!;
    expect(focused.batch).toMatchObject({ sourceKey: 'session:focus', selectionReason: 'focus', usedContinuation: false });
    expect(focused.batch.events[0]).toBe(focus);
    const withoutFocus = selectOperatorDispatchBatch([question, focus], { ...state, focusSessionId: undefined }, 0)!;
    expect(withoutFocus.batch).toMatchObject({ sourceKey: 'session:question', selectionReason: 'oq', usedContinuation: false });
    expect(withoutFocus.batch.events[0]).toBe(question);
    const priorityOnly = selectOperatorDispatchBatch([focus], { continuationConsumed: false }, 0)!;
    expect(priorityOnly.batch).toMatchObject({ sourceKey: 'session:focus', selectionReason: 'idle_fifo' });
  });

  it('latches ready report metadata even when user wins or exceeds the byte limit', () => {
    const watched = report('one', 'session_state', 'report', 0);
    const user: OperatorDispatchEvent = { type: 'user', text: 'large', arrival: 1, readyAt: 0 };
    const ready = new WeakSet<OperatorDispatchEvent>();
    const reasons = new WeakMap<OperatorDispatchEvent, NonNullable<import('./operator-dispatch.js').OperatorDispatchBatch['deadlineReason']>>();
    const selected = selectOperatorDispatchBatch([watched, user], { continuationConsumed: false }, 0, 100,
      DEFAULT_OPERATOR_DISPATCH_SCHEDULING, undefined, ready, reasons)!;
    expect(selected.batch.sourceKey).toBe('user');
    expect(ready.has(watched)).toBe(true);
    expect(reasons.get(watched)).toBe('quiet');
    const readyAgain = new WeakSet<OperatorDispatchEvent>();
    const reasonsAgain = new WeakMap<OperatorDispatchEvent, NonNullable<import('./operator-dispatch.js').OperatorDispatchBatch['deadlineReason']>>();
    expect(selectOperatorDispatchBatch([watched, user], { continuationConsumed: false }, 0, 2,
      DEFAULT_OPERATOR_DISPATCH_SCHEDULING, undefined, readyAgain, reasonsAgain)).toBeUndefined();
    expect(readyAgain.has(watched)).toBe(true);
    expect(reasonsAgain.get(watched)).toBe('quiet');
  });

  it('keeps frozen batch members separate from new reports with each identity intact', () => {
    const first = { ...report('one', 'session_state', 'first', 0), frozenBatchId: 'frozen', frozenPayload: 'payload', retryReadyAt: 0 };
    const second = { ...report('one', 'session_state', 'second', 1), frozenBatchId: 'frozen', frozenPayload: 'payload', retryReadyAt: 0 };
    const fresh = report('one', 'session_state', 'fresh', 2);
    const selected = selectOperatorDispatchBatch([first, second, fresh], { continuationConsumed: false }, 0)!;
    expect(selected.batch.batchId).toBe('frozen');
    expect(selected.batch.payload).toBe('payload');
    expect(selected.batch.events).toHaveLength(2);
    expect(selected.batch.events[0]).toBe(first);
    expect(selected.batch.events[1]).toBe(second);
    expect(selected.remaining).toHaveLength(1);
    expect(selected.remaining[0]).toBe(fresh);
  });

  it('revalidates the selected head by reference after same-source and competing arrivals', () => {
    const clock = { now: () => 100, setTimeout, clearTimeout };
    const queue = createOperatorDispatchQueue(DEFAULT_OPERATOR_DISPATCH_SCHEDULING, clock);
    const event = { type: 'report' as const, reportType: 'session_state' as const,
      conductorAgentId: 'one', issueUrl: 'https://example.com/1', text: 'first' };
    queue.enqueueReport(event, 0);
    queue.enqueueReport({ ...event, text: 'second' }, 0);
    const state = { continuationConsumed: false };
    const batch = queue.selectBatch(state, 100)!;
    expect(batch.events).toHaveLength(2);
    const first = batch.events[0];
    const second = batch.events[1];
    expect(queue.isBatchCurrent(batch, state)).toBe(true);
    queue.enqueueReport({ ...event, text: 'third' }, 0);
    expect(queue.isBatchCurrent(batch, state)).toBe(true);
    const refreshed = queue.selectBatch(state, 100)!;
    expect(refreshed.events).toHaveLength(3);
    expect(refreshed.events[0]).toBe(first);
    expect(refreshed.events[1]).toBe(second);
    queue.enqueueReport({ ...event, reportType: 'open_question', conductorAgentId: 'two', text: 'question' }, 0);
    expect(queue.isBatchCurrent(batch, state)).toBe(false);
    expect(batch.events[0]).toBe(first);
    expect(batch.events[1]).toBe(second);
  });

  it('does not leak focus counterfactual deadline latches into the real path', () => {
    const clock = { now: () => 0, setTimeout, clearTimeout };
    const events: Record<string, unknown>[] = [];
    const queue = createOperatorDispatchQueue({ ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      batchMaxWaitMs: 50, pushThreshold: 1,
      reportWeights: { session_state: 1, open_question: 1, conductor_message: 1, idle_candidate: 1 },
    }, clock, (event) => events.push(event));
    const other = { type: 'report' as const, reportType: 'session_state' as const, reportId: 'other',
      conductorAgentId: 'other', issueUrl: 'https://example.com/other', text: 'other' };
    queue.enqueueReport(other, 0);
    queue.enqueueReport({ ...other, reportId: 'focus', conductorAgentId: 'focus', text: 'focus' }, 0);
    expect(queue.requestReports('focus')).toBe(true);
    queue.setFocus('focus', 0);
    expect(queue.selectBatch({ continuationConsumed: false }, 0)?.sourceKey).toBe('session:focus');
    expect(events.filter((event) => event.type === 'report.deferred_by_focus')).toMatchObject([{ reportId: 'other' }]);
    queue.reconcileReports!([{ event: { ...other, priority: 'normal', arrivalOrder: 0, firstQueuedAt: 0 }, readyAt: 100 }]);
    queue.setFocus(undefined, 0);
    const selected = queue.selectBatch({ continuationConsumed: false }, 50)!;
    expect(selected.sourceKey).toBe('session:other');
    expect(selected.deadlineReason).toBe('cap');
  });

  it('selects user input first, then open questions, then one-shot session continuation', () => {
    const queue = [
      report('one', 'session_state'),
      report('two', 'session_state'),
      report('one', 'open_question'),
    ];
    const first = selectOperatorDispatchBatch(
      queue,
      { lastDispatchedSourceKey: 'session:one', continuationConsumed: false },
      0,
    );
    expect(first?.batch.sourceKey).toBe('session:one');

    const user: OperatorDispatchEvent = {
      type: 'user',
      text: 'please summarize',
      arrival: 4,
      readyAt: 0,
    };
    const userFirst = selectOperatorDispatchBatch(
      [...queue, user],
      {
        lastDispatchedSourceKey: 'session:one',
        continuationConsumed: false,
        focusSessionId: 'two',
      },
      0,
    );
    expect(userFirst?.batch.events).toEqual([user]);

    const continued = selectOperatorDispatchBatch(
      [report('two', 'session_state'), report('one', 'session_state', 'follow-up', 1)],
      { lastDispatchedSourceKey: 'session:one', continuationConsumed: false },
      0,
    );
    expect(continued?.batch.sourceKey).toBe('session:one');
    expect(continued?.batch.usedContinuation).toBe(true);
    expect(continued?.batch.events.map((event) => event.text)).toEqual(['follow-up']);

    const afterContinuation = selectOperatorDispatchBatch(
      [report('two', 'session_state', 'earlier', 0), report('one', 'session_state')],
      { lastDispatchedSourceKey: 'session:one', continuationConsumed: true },
      0,
    );
    expect(afterContinuation?.batch.sourceKey).toBe('session:two');
  });

  it('consumes session continuation for one selection only', () => {
    const first = selectOperatorDispatchBatch(
      [report('one'), report('two')],
      { continuationConsumed: false },
      0,
    );
    expect(first?.batch.sourceKey).toBe('session:one');
    expect(first?.batch.usedContinuation).toBe(false);

    const stateAfterFirst = {
      lastDispatchedSourceKey: first!.batch.sourceKey,
      continuationConsumed: first!.batch.usedContinuation,
    };
    const continued = selectOperatorDispatchBatch(
      [report('two'), report('one', 'session_state', 'follow-up', 3)],
      stateAfterFirst,
      0,
    );
    expect(continued?.batch.sourceKey).toBe('session:one');
    expect(continued?.batch.usedContinuation).toBe(true);

    const stateAfterContinuation = {
      lastDispatchedSourceKey: continued!.batch.sourceKey,
      continuationConsumed: continued!.batch.usedContinuation,
    };
    const next = selectOperatorDispatchBatch(
      [report('two'), report('one', 'session_state', 'later', 4)],
      stateAfterContinuation,
      0,
    );
    expect(next?.batch.sourceKey).toBe('session:two');
    expect(next?.batch.usedContinuation).toBe(false);
  });

  it('batches same-source reports in arrival order and formats numbered sections', () => {
    const queue = [
      report('session-1', 'session_state', 'first', 0),
      report('session-2', 'session_state', 'other source', 1),
      report('session-1', 'session_state', 'second', 2),
    ];
    const selected = selectOperatorDispatchBatch(
      queue,
      { continuationConsumed: false },
      0,
    );
    expect(selected?.batch.events.map((event) => event.text)).toEqual([
      'first',
      'second',
    ]);
    expect(selected?.remaining).toEqual([queue[1]]);
    expect(formatOperatorDispatchBatch(selected!.batch.events)).toContain(
      '### 2/2\n\nsecond',
    );
  });

  it('splits user batches by UTF-8 byte budget without mixing watch reports', () => {
    const firstUser: OperatorDispatchEvent = {
      type: 'user',
      text: '1234',
      arrival: 0,
      readyAt: 0,
    };
    const watchedReport = report('session-1', 'open_question', 'watch report', 1);
    const secondUser: OperatorDispatchEvent = {
      type: 'user',
      text: '56',
      arrival: 2,
      readyAt: 0,
    };

    const first = selectOperatorDispatchBatch(
      [firstUser, watchedReport, secondUser],
      { continuationConsumed: false },
      0,
      5,
    );
    expect(first?.batch.events).toEqual([firstUser]);
    expect(first?.remaining).toEqual([watchedReport, secondUser]);

    const second = selectOperatorDispatchBatch(
      first!.remaining,
      { continuationConsumed: false },
      0,
      5,
    );
    expect(second?.batch.events).toEqual([secondUser]);
    expect(second?.remaining).toEqual([watchedReport]);

    const reportBatch = selectOperatorDispatchBatch(
      second!.remaining,
      { continuationConsumed: false },
      0,
      5,
    );
    expect(reportBatch?.batch.events).toEqual([watchedReport]);
  });

  it('rejects user input above the recovery admission limit before enqueue', () => {
    const queue = createOperatorDispatchQueue();
    const oversized = 'x'.repeat(CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT + 1);

    expect(queue.enqueueUser(oversized)).toBe(false);
    expect(queue.pendingUserCount).toBe(0);
    expect(queue.enqueueUser('within limit')).toBe(true);
    expect(queue.pendingUserCount).toBe(1);
  });

  it('preserves user whitespace while rejecting whitespace-only input', () => {
    const queue = createOperatorDispatchQueue();
    const message = '  first line\n    second line  ';

    expect(queue.enqueueUser(' \n\t ')).toBe(false);
    expect(queue.enqueueUser(message)).toBe(true);

    const batch = queue.selectBatch({ continuationConsumed: false });
    expect(batch?.events).toMatchObject([{ type: 'user', text: message }]);
    expect(formatOperatorDispatchBatch(batch!.events)).toBe(message);
  });

  it('labels Open Question additions and keeps simultaneous sessions distinct', () => {
    const one = report('session-1', 'open_question', 'Issue 1 / inq-1');
    const two = report('session-2', 'open_question', 'Issue 2 / inq-1', 1);
    const first = selectOperatorDispatchBatch(
      [one, two],
      { continuationConsumed: false },
      0,
    );
    expect(first?.batch.sourceKey).toBe('session:session-1');
    expect(formatOperatorDispatchBatch(first!.batch.events)).toContain(
      '## Open Question 追加',
    );
    expect(formatOperatorDispatchBatch(first!.batch.events)).toContain(
      'Issue 1 / inq-1',
    );
    const second = selectOperatorDispatchBatch(
      first!.remaining,
      { continuationConsumed: false },
      0,
    );
    expect(second?.batch.sourceKey).toBe('session:session-2');
    expect(formatOperatorDispatchBatch(second!.batch.events)).toContain(
      'Issue 2 / inq-1',
    );
  });

  it('keeps distinct reports while grouping oversized-message warnings in a mixed batch', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReports(
      [
        {
          type: 'report',
          reportType: 'open_question',
          reportId: 'question-report',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: '解決: inq-1 / operator の回答',
        },
        {
          type: 'report',
          reportType: 'conductor_message',
          reportId: 'oversized-3',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'oversized sendCount 3',
          sendCount: 3,
          oversizedSendCounts: [3],
        },
        {
          type: 'report',
          reportType: 'conductor_message',
          reportId: 'oversized-4',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'oversized sendCount 4',
          sendCount: 4,
          oversizedSendCounts: [4],
        },
        {
          type: 'report',
          reportType: 'session_state',
          reportId: 'status-report',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: '状態: 完了',
        },
      ],
      0,
    );

    const batch = queue.takeBatch(
      { continuationConsumed: false },
      Date.now(),
    )!;
    expect(batch.events.map((event) => event.reportId)).toEqual([
      'question-report',
      'oversized-3',
      'oversized-4',
      'status-report',
    ]);
    const formatted = formatOperatorDispatchBatch(batch.events);
    expect(formatted.match(/⚠/g)).toHaveLength(1);
    expect(formatted).toContain('2件の発言');
    expect(formatted).toContain('sendCount: 3, 4');
    expect(formatted).toContain('解決: inq-1');
    expect(formatted).toContain('状態: 完了');
  });

  it('does not move grouped oversized warnings across intervening messages or reports', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReports(
      [
        {
          type: 'report',
          reportType: 'open_question',
          reportId: 'question-report',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: '解決: inq-1 / operator の回答',
        },
        {
          type: 'report',
          reportType: 'conductor_message',
          reportId: 'oversized-3',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: '⚠ oversized sendCount: 3',
          sendCount: 3,
          oversizedSendCounts: [3],
        },
        {
          type: 'report',
          reportType: 'conductor_message',
          reportId: 'message-4',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'readable message 4',
          sendCount: 4,
        },
        {
          type: 'report',
          reportType: 'session_state',
          reportId: 'status-report',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: '状態: 完了',
        },
        {
          type: 'report',
          reportType: 'conductor_message',
          reportId: 'oversized-5',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: '⚠ oversized sendCount: 5',
          sendCount: 5,
          oversizedSendCounts: [5],
        },
      ],
      0,
    );

    const batch = queue.takeBatch(
      { continuationConsumed: false },
      Date.now(),
    )!;
    expect(batch.events).toHaveLength(5);
    expect(queue.pendingEventCount).toBe(0);
    const formatted = formatOperatorDispatchBatch(batch.events);
    const warningThree = formatted.indexOf('sendCount: 3');
    const readableFour = formatted.indexOf('readable message 4');
    const warningFive = formatted.indexOf('sendCount: 5');
    expect(warningThree).toBeGreaterThanOrEqual(0);
    expect(readableFour).toBeGreaterThan(warningThree);
    expect(warningFive).toBeGreaterThan(readableFour);
    expect(formatted.match(/⚠/g)).toHaveLength(2);
  });

  it('gives reports from one observation a shared debounce deadline', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReports(
      [
        {
          type: 'report',
          reportType: 'session_state',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'first update',
        },
        {
          type: 'report',
          reportType: 'session_state',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'second update',
        },
      ],
      10_000,
    );

    const batch = queue.takeBatch(
      { continuationConsumed: false },
      queue.nextReadyAt(),
    );
    expect(batch?.events.map((event) => event.text)).toEqual([
      'first update',
      'second update',
    ]);
  });

  it('extends conductor-message debounce and formats a window by sendCount', () => {
    const queue = createOperatorDispatchQueue();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValueOnce(1_000).mockReturnValueOnce(9_000);
    queue.enqueueDebouncedReports(
      [
        {
          type: 'report',
          reportType: 'conductor_message',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'send 12\n#### inbound\ncontext 12\n#### response\nreply 12',
          sendCount: 12,
        },
      ],
      10_000,
    );
    queue.enqueueDebouncedReports(
      [
        {
          type: 'report',
          reportType: 'conductor_message',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'send 11\n#### inbound\ncontext 11\n#### response\nreply 11',
          sendCount: 11,
        },
      ],
      10_000,
    );

    try {
      expect(
        queue.takeBatch({ continuationConsumed: false }, 10_999),
      ).toBeUndefined();
      const batch = queue.takeBatch(
        { continuationConsumed: false },
        19_000,
      )!;
      expect(batch.events.map((event) => event.sendCount)).toEqual([12, 11]);
      expect(formatOperatorDispatchBatch(batch.events)).toBe(
        [
          '## Conductor の発言（2 件）',
          '',
          '### 1/2',
          '',
          'send 12\n#### inbound\ncontext 12\n#### response\nreply 12',
          '',
          '### 2/2',
          '',
          'send 11\n#### inbound\ncontext 11\n#### response\nreply 11',
        ].join('\n'),
      );
    } finally {
      now.mockRestore();
    }
  });

  it('holds related watch reports for the message-listen window and extends it on new messages', () => {
    const queue = createOperatorDispatchQueue();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000);
    queue.enqueueReports(
      [
        {
          type: 'report',
          reportType: 'open_question',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'question answered',
        },
        {
          type: 'report',
          reportType: 'session_state',
          conductorAgentId: 'session-1',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'status updated',
        },
      ],
      10_000,
    );
    expect(queue.deferWatchReports).toBeTypeOf('function');
    queue.deferWatchReports?.('session-1', 10_000);
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'session_state',
        conductorAgentId: 'session-2',
        issueUrl: 'https://github.com/example/repo/issues/2',
        text: 'independent session',
      },
      0,
    );

    try {
      const independent = queue.takeBatch(
        { continuationConsumed: false },
        1_000,
      )!;
      expect(independent.sourceKey).toBe('session:session-2');

      now.mockReturnValue(2_000);
      queue.enqueueDebouncedReports(
        [
          {
            type: 'report',
            reportType: 'conductor_message',
            conductorAgentId: 'session-1',
            issueUrl: 'https://github.com/example/repo/issues/1',
            text: 'first conductor reply',
            sendCount: 1,
          },
        ],
        10_000,
      );
      now.mockReturnValue(9_000);
      queue.enqueueDebouncedReports(
        [
          {
            type: 'report',
            reportType: 'conductor_message',
            conductorAgentId: 'session-1',
            issueUrl: 'https://github.com/example/repo/issues/1',
            text: 'second conductor reply',
            sendCount: 2,
          },
        ],
        10_000,
      );

      expect(
        queue.takeBatch({ continuationConsumed: false }, 18_999),
      ).toBeUndefined();
      const combined = queue.takeBatch(
        { continuationConsumed: false },
        19_000,
      )!;
      expect(combined.sourceKey).toBe('session:session-1');
      expect(combined.events.map((event) =>
        event.type === 'report' ? event.reportType : event.type,
      )).toEqual([
        'open_question',
        'session_state',
        'conductor_message',
        'conductor_message',
      ]);
      expect(combined.events.map((event) => event.text)).toContain(
        'question answered',
      );
      expect(combined.events.map((event) => event.text)).toContain(
        'status updated',
      );
    } finally {
      now.mockRestore();
    }
  });

  it('schedules wake-up at the latest deadline for a blocked session batch', () => {
    const queue = createOperatorDispatchQueue();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000);
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'open_question',
        conductorAgentId: 'session-1',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'early report',
      },
      2_000,
    );
    now.mockReturnValue(2_000);
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'conductor_message',
        conductorAgentId: 'session-1',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'later report',
      },
      5_000,
    );
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'session_state',
        conductorAgentId: 'session-2',
        issueUrl: 'https://github.com/example/repo/issues/2',
        text: 'independent report',
      },
      0,
    );

    try {
      expect(queue.nextReadyAt()).toBe(7_000);
      expect(
        queue.takeBatch({ continuationConsumed: false }, 2_000)?.sourceKey,
      ).toBe('session:session-2');
      expect(queue.nextReadyAt()).toBe(7_000);
      expect(
        queue.takeBatch({ continuationConsumed: false }, 6_999),
      ).toBeUndefined();
      expect(
        queue.takeBatch({ continuationConsumed: false }, 7_000)?.events.map(
          (event) => event.text,
        ),
      ).toEqual(['early report', 'later report']);
    } finally {
      now.mockRestore();
    }
  });

  it('keeps a retry deadline that passes between selection and wakeup calculation', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const queue = createOperatorDispatchQueue({
        ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
        pushThreshold: 10,
        reportWeights: { session_state: 1, open_question: 10, conductor_message: 5, idle_candidate: 1 },
      });
      const persisted = [{
        event: {
          type: 'report' as const, reportType: 'open_question' as const, reportId: 'retry',
          conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'retry', frozenBatchId: 'frozen', frozenPayload: 'retry', retryReadyAt: 1_001,
        },
        readyAt: 1_001,
      }];
      queue.reconcileReports!(persisted);
      expect(queue.selectBatch({ continuationConsumed: false }, 1_000)).toBeUndefined();
      now.mockReturnValue(1_001);
      // The former call sampled time again and discarded the expired deadline.
      expect(queue.nextReadyAt()).toBeUndefined();
      const notified = vi.fn();
      queue.subscribe(notified);
      queue.reconcileReports!(persisted);
      expect(notified).not.toHaveBeenCalled();
      expect(queue.nextReadyAt(1_000)).toBe(1_001);
      expect(queue.selectBatch({ continuationConsumed: false }, 1_001)?.events).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
  });

  it('keeps a threshold batch deadline that passes after selection', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const queue = createOperatorDispatchQueue({
        ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
        pushThreshold: 10,
        reportWeights: { session_state: 1, open_question: 10, conductor_message: 5, idle_candidate: 1 },
      });
      queue.enqueueReport({
        type: 'report', reportType: 'open_question', reportId: 'question',
        conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'question',
      }, 1);
      expect(queue.selectBatch({ continuationConsumed: false }, 1_000)).toBeUndefined();
      now.mockReturnValue(1_001);
      expect(queue.nextReadyAt()).toBeUndefined();
      expect(queue.nextReadyAt(1_000)).toBe(1_001);
      expect(queue.selectBatch({ continuationConsumed: false }, 1_001)?.events).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
  });

  it('requeues an unconfirmed report with its stable report id', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'open_question',
        reportId: 'report-1',
        conductorAgentId: 'session-1',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'Review the release?',
      },
      0,
    );

    const firstAttempt = queue.takeBatch(
      { continuationConsumed: false },
      Date.now(),
    )!;
    expect(firstAttempt.events[0]).toMatchObject({ reportId: 'report-1' });
    queue.requeue(firstAttempt.events[0]!, Date.now() + 5_000);

    expect(queue.pendingEventCount).toBe(1);
    expect(
      queue.takeBatch({ continuationConsumed: false }, Date.now()),
    ).toBeUndefined();
    const retry = queue.takeBatch(
      { continuationConsumed: false },
      queue.nextReadyAt()!,
    );
    expect(retry?.events[0]).toMatchObject({
      type: 'report',
      reportId: 'report-1',
      text: 'Review the release?',
    });
  });

  it('notifies for unchanged setters and preserves the other hold', () => {
    const queue = createOperatorDispatchQueue();
    const observed: Array<[boolean, boolean, boolean]> = [];
    queue.subscribe(() => observed.push([queue.conversationHold, queue.reportHold, queue.hold]));

    queue.setConversationHold(false);
    queue.setHold(false);
    queue.setConversationHold(true);
    queue.setConversationHold(true);
    queue.setHold(true);
    queue.setConversationHold(false);
    queue.setHold(false);
    queue.setHold(false);

    expect(observed).toEqual([
      [false, false, false], [false, false, false], [true, false, true],
      [true, false, true], [true, true, true], [false, true, true],
      [false, false, false], [false, false, false],
    ]);
  });

  it('moves existing and later reports without changing their references or order', () => {
    const clock = { now: () => 100, setTimeout, clearTimeout };
    const queue = createOperatorDispatchQueue(DEFAULT_OPERATOR_DISPATCH_SCHEDULING, clock);
    const first = { type: 'report' as const, reportType: 'session_state' as const,
      conductorAgentId: 'one', issueUrl: 'https://example.com/1', text: 'before' };
    queue.enqueueReport(first, 0);
    const original = queue.selectBatch({ continuationConsumed: false }, 100)!.events[0];
    queue.setConversationHold(true);
    queue.enqueueReport({ ...first, text: 'during' }, 0);
    queue.enqueueUser('user');
    expect(queue.heldEventCount).toBe(2);
    expect(queue.takeBatch({ continuationConsumed: false }, 100)!.events[0]!.text).toBe('user');
    expect(queue.setConversationHold(false)).toEqual({ heldEventCount: 0, releasedEventCount: 2 });
    queue.enqueueReport({ ...first, text: 'after' }, 0);
    const selected = queue.selectBatch({ continuationConsumed: false }, 100)!;
    expect(selected.events.map(event => event.text)).toEqual(['before', 'during', 'after']);
    expect(selected.events[0]).toBe(original);
  });

  it('keeps gate and queue mutations when a synchronous hold listener throws', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReport({ type: 'report', reportType: 'session_state', conductorAgentId: 'one',
      issueUrl: 'https://example.com/1', text: 'report' }, 0);
    const error = new Error('listener failed');
    const later = vi.fn();
    const unsubscribe = queue.subscribe(() => { throw error; });
    queue.subscribe(later);
    expect(() => queue.setHold(true)).toThrow(error);
    expect(queue).toMatchObject({ reportHold: true, conversationHold: false, heldEventCount: 1, pendingEventCount: 0 });
    expect(later).not.toHaveBeenCalled();
    unsubscribe();
    expect(queue.setHold(false)).toEqual({ heldEventCount: 0, releasedEventCount: 1 });
    expect(later).toHaveBeenCalledTimes(1);
  });

  it('keeps released reports pending when a synchronous listener throws', () => {
    const queue = createOperatorDispatchQueue();
    queue.setHold(true);
    queue.enqueueReport({ type: 'report', reportType: 'session_state', conductorAgentId: 'one',
      issueUrl: 'https://example.com/1', text: 'report' }, 0);
    const error = new Error('listener failed on release');
    const later = vi.fn();
    queue.subscribe(() => { throw error; });
    queue.subscribe(later);
    expect(() => queue.setHold(false)).toThrow(error);
    expect(queue).toMatchObject({ reportHold: false, heldEventCount: 0, pendingEventCount: 1 });
    expect(later).not.toHaveBeenCalled();
  });

  it('preserves synchronous listener reentry and the outer setter result', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReport({ type: 'report', reportType: 'session_state', conductorAgentId: 'one',
      issueUrl: 'https://example.com/1', text: 'report' }, 0);
    const observed: string[] = [];
    let inner: ReturnType<typeof queue.setHold> | undefined;
    let reentered = false;
    queue.subscribe(() => {
      observed.push(`first:${queue.hold}:${queue.heldEventCount}`);
      if (!reentered) {
        reentered = true;
        inner = queue.setHold(false);
      }
    });
    queue.subscribe(() => observed.push(`second:${queue.hold}:${queue.heldEventCount}`));
    const outer = queue.setHold(true);
    expect(inner).toEqual({ heldEventCount: 0, releasedEventCount: 1 });
    expect(outer).toEqual({ heldEventCount: 0, releasedEventCount: 0 });
    expect(observed).toEqual(['first:true:1', 'first:false:0', 'second:false:0', 'second:false:0']);
    expect(queue).toMatchObject({ reportHold: false, heldEventCount: 0, pendingEventCount: 1 });
  });

  it('keeps the captured release count even when a listener reenters and holds again', () => {
    const queue = createOperatorDispatchQueue();
    queue.setHold(true);
    queue.enqueueReport({ type: 'report', reportType: 'session_state', conductorAgentId: 'one',
      issueUrl: 'https://example.com/1', text: 'report' }, 0);
    let reentered = false;
    queue.subscribe(() => {
      if (!reentered) {
        reentered = true;
        queue.setHold(true);
      }
    });
    expect(queue.setHold(false)).toEqual({ heldEventCount: 0, releasedEventCount: 1 });
    expect(queue).toMatchObject({ reportHold: true, heldEventCount: 1, pendingEventCount: 0 });
  });

  it('holds automatic reports, lets user speech through, and releases held reports together', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'open_question',
        conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'already queued report',
      },
      0,
    );
    queue.setHold(true);
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'open_question',
        conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'held report',
      },
      0,
    );
    queue.enqueueUser('urgent user input');

    expect(queue.heldEventCount).toBe(2);
    expect(
      queue.takeBatch({ continuationConsumed: false }, Date.now())?.events[0],
    ).toMatchObject({ type: 'user', text: 'urgent user input' });

    expect(queue.setHold(false)).toEqual({
      heldEventCount: 0,
      releasedEventCount: 2,
    });
    expect(
      queue
        .takeBatch({ continuationConsumed: false }, Date.now())
        ?.events.map((event) => event.text),
    ).toEqual(['already queued report', 'held report']);
  });

  it('composes conversation and manual holds with OR semantics', () => {
    const queue = createOperatorDispatchQueue();
    queue.setConversationHold(true);
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'session_state',
        conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'first report',
      },
      0,
    );
    queue.setHold(true);
    expect(queue).toMatchObject({
      conversationHold: true,
      reportHold: true,
      hold: true,
      heldEventCount: 1,
    });

    const releasedConversation = queue.setConversationHold(false);
    expect(releasedConversation).toEqual({
      heldEventCount: 1,
      releasedEventCount: 0,
    });
    expect(queue.hold).toBe(true);
    expect(queue.pendingEventCount).toBe(0);

    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'session_state',
        conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'second report',
      },
      0,
    );
    const releasedManual = queue.setHold(false);
    expect(releasedManual).toEqual({
      heldEventCount: 0,
      releasedEventCount: 2,
    });
    expect(queue.hold).toBe(false);
    expect(
      queue.takeBatch({ continuationConsumed: false }, Date.now())?.events.map(
        (event) => event.text,
      ),
    ).toEqual(['first report', 'second report']);
  });

  it('batches related report types from one session after both holds release', () => {
    const queue = createOperatorDispatchQueue();
    queue.setConversationHold(true);
    queue.setHold(true);
    queue.enqueueReports(
      [
        {
          type: 'report',
          reportType: 'open_question',
          reportId: 'question-report',
          conductorAgentId: 'session-one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: '解決: inq-1 / operator の回答',
        },
        {
          type: 'report',
          reportType: 'session_state',
          reportId: 'status-report',
          conductorAgentId: 'session-one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: '状態 (2026-11-16T00:00:00.000Z): CI 待ち',
        },
      ],
      0,
    );
    queue.enqueueDebouncedReports(
      [
        {
          type: 'report',
          reportType: 'conductor_message',
          reportId: 'message-report',
          conductorAgentId: 'session-one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'sendCount: 12\n#### inbound\n回答確認\n#### response\n対応します',
          sendCount: 12,
        },
      ],
      0,
    );
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'session_state',
        reportId: 'other-session-report',
        conductorAgentId: 'session-two',
        issueUrl: 'https://github.com/example/repo/issues/2',
        text: '状態 (2026-11-16T00:00:01.000Z): 別 Issue',
      },
      0,
    );

    expect(queue.setHold(false)).toEqual({
      heldEventCount: 4,
      releasedEventCount: 0,
    });
    expect(queue.conversationHold).toBe(true);
    expect(queue.pendingEventCount).toBe(0);
    expect(queue.setConversationHold(false)).toEqual({
      heldEventCount: 0,
      releasedEventCount: 4,
    });

    const first = queue.takeBatch(
      { continuationConsumed: false },
      Date.now(),
    )!;
    expect(first.sourceKey).toBe('session:session-one');
    expect(first.events.map((event) => event.reportId)).toEqual([
      'question-report',
      'status-report',
      'message-report',
    ]);
    const formatted = formatOperatorDispatchBatch(first.events);
    expect(formatted).toContain('解決: inq-1');
    expect(formatted).toContain('状態 (2026-11-16T00:00:00.000Z)');
    expect(formatted).toContain('sendCount: 12');
    expect(formatted.indexOf('解決: inq-1')).toBeLessThan(
      formatted.indexOf('sendCount: 12'),
    );

    for (const event of first.events) queue.requeue(event, Date.now() + 5_000);
    const retry = queue.takeBatch(
      { lastDispatchedSourceKey: first.sourceKey, continuationConsumed: false },
      Math.max(...first.events.map(() => Date.now() + 5_000)),
    )!;
    expect(retry.events.map((event) => event.reportId)).toEqual([
      'question-report',
      'status-report',
      'message-report',
    ]);

    const second = queue.takeBatch(
      { lastDispatchedSourceKey: retry.sourceKey, continuationConsumed: true },
      Date.now() + 5_000,
    )!;
    expect(second.events.map((event) => event.reportId)).toEqual([
      'other-session-report',
    ]);
  });

  it('keeps reports held when conversation hold starts during manual hold', () => {
    const queue = createOperatorDispatchQueue();
    queue.setHold(true);
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'session_state',
        conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'held report',
      },
      0,
    );

    queue.setConversationHold(true);
    const manualRelease = queue.setHold(false);
    expect(manualRelease).toEqual({
      heldEventCount: 1,
      releasedEventCount: 0,
    });
    expect(queue).toMatchObject({
      conversationHold: true,
      reportHold: false,
      hold: true,
      heldEventCount: 1,
    });
    expect(queue.pendingEventCount).toBe(0);

    expect(queue.setConversationHold(false)).toEqual({
      heldEventCount: 0,
      releasedEventCount: 1,
    });
    expect(queue.pendingEventCount).toBe(1);
  });

  it('does not dispatch reports before their configured debounce deadline', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'session_state',
        conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'report',
      },
      5_000,
    );
    expect(queue.takeBatch({ continuationConsumed: false }, Date.now())).toBeUndefined();
    expect(queue.nextReadyAt()).toBeGreaterThan(Date.now());
  });

  it('uses the earlier quiet deadline or first-report batch cap', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const queue = createOperatorDispatchQueue({
      ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      batchMaxWaitMs: 30_000,
    });
    try {
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'session_state',
          reportId: 'first',
          conductorAgentId: 'one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'first',
        },
        120_000,
      );
      now.mockReturnValue(20_000);
      queue.enqueueDebouncedReports(
        [
          {
            type: 'report',
            reportType: 'session_state',
            reportId: 'second',
            conductorAgentId: 'one',
            issueUrl: 'https://github.com/example/repo/issues/1',
            text: 'second',
          },
        ],
        120_000,
      );

      expect(queue.nextReadyAt()).toBe(31_000);
      expect(
        queue.selectBatch({ continuationConsumed: false }, 30_999),
      ).toBeUndefined();
      expect(
        queue.selectBatch({ continuationConsumed: false }, 31_000)?.events.map(
          (event) => event.reportId,
        ),
      ).toEqual(['first', 'second']);
      expect(
        queue.selectBatch({ continuationConsumed: false }, 31_000)?.events.map(
          (event) =>
            event.type === 'report' ? event.firstQueuedAt : undefined,
        ),
      ).toEqual([1_000, 20_000]);
    } finally {
      now.mockRestore();
    }
  });

  it('keeps a batch ready when a report arrives during hold after its quiet deadline', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const queue = createOperatorDispatchQueue();
    try {
      queue.setHold(true);
      queue.enqueueDebouncedReports([{
        type: 'report', reportType: 'session_state', reportId: 'first',
        conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'first',
      }], 10_000);
      now.mockReturnValue(12_000);
      queue.enqueueDebouncedReports([{
        type: 'report', reportType: 'open_question', reportId: 'second',
        conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'second',
      }], 10_000);
      queue.setHold(false);
      const batch = queue.selectBatch({ continuationConsumed: false })!;
      expect(batch.events.map((event) => event.reportId)).toEqual(['first', 'second']);
      expect(batch.priority).toBe('open_question');
    } finally {
      now.mockRestore();
    }
  });

  it('appends same-session reports through commit and freezes one payload', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const queue = createOperatorDispatchQueue();
    try {
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'session_state',
          reportId: 'first',
          conductorAgentId: 'one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'first',
        },
        0,
      );
      const batch = queue.selectBatch({ continuationConsumed: false }, 1_000)!;
      now.mockReturnValue(2_000);
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'open_question',
          reportId: 'question',
          conductorAgentId: 'one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'question',
        },
        90_000,
      );
      expect(queue.commitBatch(batch)).toBe(true);
      expect(batch.events.map((event) => event.reportId)).toEqual([
        'first',
        'question',
      ]);
      expect(batch.priority).toBe('open_question');
      expect(batch.payload).toContain('first');
      expect(batch.payload).toContain('question');
      expect(queue.pendingEventCount).toBe(0);

      for (const event of batch.events) queue.requeue(event, Date.now() + 5_000);
      expect(
        queue.selectBatch({ continuationConsumed: false }, 6_999),
      ).toBeUndefined();
      const retry = queue.selectBatch(
        { continuationConsumed: false },
        7_000,
      )!;
      expect(retry.events.map((event) => event.reportId)).toEqual([
        'first',
        'question',
      ]);
      expect(retry.batchId).toBe(batch.batchId);
      expect(retry.payload).toBe(batch.payload);
    } finally {
      now.mockRestore();
    }
  });

  it('restores a captured batch after durable commit failure without losing arrival order', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'session_state',
        reportId: 'first',
        conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'first',
      },
      0,
    );
    const batch = queue.selectBatch({ continuationConsumed: false })!;
    expect(queue.commitBatch(batch)).toBe(true);

    queue.enqueueReport(
      {
        type: 'report',
        reportType: 'open_question',
        reportId: 'arrived-during-persist',
        conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1',
        text: 'later arrival',
      },
      0,
    );
    queue.rollbackBatchCommit(batch);

    expect(batch.batchId).toBeUndefined();
    expect(batch.payload).toBeUndefined();
    expect(queue.pendingEventCount).toBe(2);
    const retry = queue.selectBatch({ continuationConsumed: false })!;
    expect(retry.events.map((event) =>
      event.type === 'report' ? event.reportId : undefined,
    )).toEqual(['first', 'arrived-during-persist']);
    expect(retry.events.every(
      (event) => event.type !== 'report' || event.frozenBatchId === undefined,
    )).toBe(true);
  });

  it('keeps a frozen batch ahead of later reports on retry and after ack', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const queue = createOperatorDispatchQueue();
    try {
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'session_state',
          reportId: 'frozen',
          conductorAgentId: 'one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'frozen payload member',
        },
        0,
      );
      const initial = queue.selectBatch({ continuationConsumed: false }, 1_000)!;
      queue.commitBatch(initial);
      const frozenPayload = initial.payload;
      now.mockReturnValue(2_000);
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'open_question',
          reportId: 'later',
          conductorAgentId: 'one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'later batch',
        },
        0,
      );
      queue.requeue(initial.events[0]!, Date.now() + 5_000);
      expect(
        queue.selectBatch({ continuationConsumed: false }, 6_999),
      ).toBeUndefined();
      const retry = queue.selectBatch(
        { continuationConsumed: false },
        7_000,
      )!;
      expect(retry.events.map((event) => event.reportId)).toEqual(['frozen']);
      expect(retry.payload).toBe(frozenPayload);
      queue.commitBatch(retry);
      queue.discardQueuedReports?.(['frozen']);
      expect(
        queue.selectBatch({ continuationConsumed: false }, 7_000)?.events.map(
          (event) => event.reportId,
        ),
      ).toEqual(['later']);
    } finally {
      now.mockRestore();
    }
  });

  it('replays a frozen batch without waiting for member quiet deadlines', () => {
    const event = {
      type: 'report' as const,
      reportType: 'session_state' as const,
      reportId: 'frozen',
      conductorAgentId: 'one',
      issueUrl: 'https://github.com/example/repo/issues/1',
      text: 'frozen payload',
      arrivalOrder: 1,
      firstQueuedAt: 1_000,
      frozenBatchId: 'batch-1',
      frozenPayload: 'frozen payload',
      arrival: 0,
      readyAt: 120_000,
    };

    const selected = selectOperatorDispatchBatch(
      [event],
      { continuationConsumed: false },
      2_000,
    );

    expect(selected?.batch).toMatchObject({
      batchId: 'batch-1',
      payload: 'frozen payload',
      events: [event],
    });
  });

  it('uses highest member priority without changing same-session order', () => {
    const queue = createOperatorDispatchQueue();
    queue.enqueueReports(
      [
        {
          type: 'report',
          reportType: 'idle_candidate',
          reportId: 'idle',
          conductorAgentId: 'one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'idle evidence',
          priority: 'idle',
          eligibleAt: Date.now(),
        },
        {
          type: 'report',
          reportType: 'open_question',
          reportId: 'question',
          conductorAgentId: 'one',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'OQ',
          priority: 'open_question',
        },
      ],
      0,
    );
    const batch = queue.takeBatch({ continuationConsumed: false })!;
    expect(batch.priority).toBe('open_question');
    expect(batch.events.map((event) => event.reportId)).toEqual([
      'idle',
      'question',
    ]);
    expect(batch.payload).toContain('稼働 session の確認候補');
  });

  it('prefers every focused-session batch over outside OQ and expires only on human inactivity', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const queue = createOperatorDispatchQueue({
      ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      focusInactivityTimeoutMs: 10_000,
    });
    try {
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'session_state',
          conductorAgentId: 'focus',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'focused report',
        },
        0,
      );
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'open_question',
          conductorAgentId: 'outside',
          issueUrl: 'https://github.com/example/repo/issues/2',
          text: 'outside OQ',
        },
        0,
      );
      queue.setFocus('focus', 1_000);
      queue.noteOperatorInput(5_000);
      now.mockReturnValue(8_000);
      // A tool invocation may set the same focus, but it is not a human input
      // event and therefore must not move the sliding deadline.
      queue.setFocus('focus', 8_000);
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'session_state',
          conductorAgentId: 'automated',
          issueUrl: 'https://github.com/example/repo/issues/3',
          text: 'automatic watch update',
        },
        0,
      );
      expect(
        queue.selectBatch({ continuationConsumed: false }, 14_999)?.sourceKey,
      ).toBe('session:focus');
      expect(queue.focusSessionId).toBe('focus');
      expect(
        queue.selectBatch({ continuationConsumed: false }, 15_000)?.sourceKey,
      ).toBe('session:outside');
      expect(queue.focusSessionId).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it('starts a TTY-selected focus from the preceding human input timestamp', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const queue = createOperatorDispatchQueue({
      ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      focusInactivityTimeoutMs: 10_000,
    });
    try {
      queue.noteOperatorInput();
      now.mockReturnValue(1_500);
      queue.setFocus('focus');
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'session_state',
          conductorAgentId: 'focus',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'focused',
        },
        0,
      );
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'open_question',
          conductorAgentId: 'outside',
          issueUrl: 'https://github.com/example/repo/issues/2',
          text: 'outside OQ',
        },
        0,
      );

      expect(
        queue.selectBatch({ continuationConsumed: false }, 10_999)?.sourceKey,
      ).toBe('session:focus');
      expect(
        queue.selectBatch({ continuationConsumed: false }, 11_000)?.sourceKey,
      ).toBe('session:outside');
      expect(queue.focusSessionId).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it('does not let caller-supplied stale eligibility predate queue admission', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(50_000);
    const queue = createOperatorDispatchQueue({
      ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      idleAgingMs: 5_000,
    });
    try {
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'idle_candidate',
          conductorAgentId: 'idle',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'idle candidate',
          priority: 'idle',
          eligibleAt: 1_000,
        },
        0,
      );

      const batch = queue.selectBatch({ continuationConsumed: false }, 50_000)!;
      expect(batch.events[0]).toMatchObject({
        type: 'report',
        eligibleAt: 50_000,
      });
      expect(queue.selectBatch({ continuationConsumed: false }, 54_999)?.priority)
        .toBe('idle');
      expect(queue.selectBatch({ continuationConsumed: false }, 55_000)?.priority)
        .toBe('normal');
    } finally {
      now.mockRestore();
    }
  });

  it('promotes only idle-only batches after aging and carries the age across holds', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const queue = createOperatorDispatchQueue({
      ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      idleAgingMs: 5_000,
    });
    try {
      queue.setHold(true);
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'idle_candidate',
          reportId: 'idle',
          conductorAgentId: 'idle-session',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'idle only',
          priority: 'idle',
          eligibleAt: 1_000,
        },
        0,
      );
      now.mockReturnValue(7_000);
      queue.setConversationHold(true);
      queue.setHold(false);
      expect(
        queue.selectBatch({ continuationConsumed: false }, 7_000),
      ).toBeUndefined();
      queue.setConversationHold(false);
      expect(queue.nextReadyAt()).toBeUndefined();
      const batch = queue.selectBatch(
        { continuationConsumed: false },
        7_000,
      )!;
      expect(batch.events.map((event) => event.reportId)).toEqual(['idle']);
      expect(batch.priority).toBe('normal');
      expect(batch.events[0]).toMatchObject({ eligibleAt: 1_000, priority: 'idle' });
    } finally {
      now.mockRestore();
    }
  });

  it('keeps idle age and arrival order through focus service and report refresh', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const queue = createOperatorDispatchQueue({
      ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      batchMaxWaitMs: 0,
      idleAgingMs: 5_000,
    });
    const state = { continuationConsumed: true };
    const idleCandidate = {
      type: 'report' as const,
      reportType: 'idle_candidate' as const,
      reportId: 'idle-aged-through-focus',
      conductorAgentId: 'idle-session',
      issueUrl: 'https://github.com/example/repo/issues/1',
      text: 'idle candidate',
      priority: 'idle' as const,
      eligibleAt: 1_000,
      arrivalOrder: 11,
    };
    try {
      queue.reconcileReports?.([
        { event: idleCandidate, readyAt: 1_000 },
      ]);
      queue.setFocus('focused-session');
      now.mockReturnValue(2_000);
      const focusedReport = {
        type: 'report' as const,
        reportType: 'open_question' as const,
        reportId: 'focused-open-question',
        conductorAgentId: 'focused-session',
        issueUrl: 'https://github.com/example/repo/issues/2',
        text: 'focused OQ',
        priority: 'open_question' as const,
        arrivalOrder: 12,
      };
      queue.enqueueReport(focusedReport, 0);
      queue.reconcileReports?.([
        { event: idleCandidate, readyAt: 1_000 },
        { event: focusedReport, readyAt: 2_000 },
      ]);

      const focusedBatch = queue.takeBatch(state, 2_000)!;
      expect(focusedBatch.events.map((event) => event.reportId)).toEqual([
        'focused-open-question',
      ]);
      expect(focusedBatch.priority).toBe('open_question');

      now.mockReturnValue(7_000);
      queue.setFocus(undefined);
      const agedIdleBatch = queue.takeBatch(state, 7_000)!;
      expect(agedIdleBatch.events.map((event) => event.reportId)).toEqual([
        'idle-aged-through-focus',
      ]);
      expect(agedIdleBatch.priority).toBe('normal');
      expect(agedIdleBatch.events[0]).toMatchObject({
        eligibleAt: 1_000,
        arrivalOrder: 11,
      });
    } finally {
      now.mockRestore();
    }
  });

  it('does not starve aged idle under continuing normal arrivals and preserves FIFO ties', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    const queue = createOperatorDispatchQueue({
      ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING,
      batchMaxWaitMs: 0,
      idleAgingMs: 5_000,
    });
    const state = { continuationConsumed: true };
    try {
      for (const [index, sessionId] of [
        'idle-first',
        'idle-second',
      ].entries()) {
        queue.enqueueReport(
          {
            type: 'report',
            reportType: 'idle_candidate',
            reportId: sessionId,
            conductorAgentId: sessionId,
            issueUrl: 'https://github.com/example/repo/issues/1',
            text: sessionId,
            priority: 'idle',
            eligibleAt: 0,
            arrivalOrder: index,
          },
          0,
        );
      }

      for (let second = 1; second < 5; second += 1) {
        now.mockReturnValue(second * 1_000);
        const reportId = `normal-${second}`;
        queue.enqueueReport(
          {
            type: 'report',
            reportType: 'session_state',
            reportId,
            conductorAgentId: reportId,
            issueUrl: 'https://github.com/example/repo/issues/1',
            text: reportId,
          },
          0,
        );
        const batch = queue.takeBatch(state, second * 1_000)!;
        expect(batch.events.map((event) =>
          event.type === 'report' ? event.reportId : undefined,
        )).toEqual([reportId]);
      }

      now.mockReturnValue(5_000);
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'session_state',
          reportId: 'normal-5',
          conductorAgentId: 'normal-5',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'normal-5',
        },
        0,
      );

      const firstAgedIdle = queue.takeBatch(state, 5_000)!;
      now.mockReturnValue(6_000);
      queue.enqueueReport(
        {
          type: 'report',
          reportType: 'session_state',
          reportId: 'normal-6',
          conductorAgentId: 'normal-6',
          issueUrl: 'https://github.com/example/repo/issues/1',
          text: 'normal-6',
        },
        0,
      );
      const secondAgedIdle = queue.takeBatch(state, 6_000)!;
      const continuingNormal = queue.takeBatch(state, 6_000)!;
      const nextNormal = queue.takeBatch(state, 6_000)!;
      expect(firstAgedIdle.priority).toBe('normal');
      expect(secondAgedIdle.priority).toBe('normal');
      expect(firstAgedIdle.events.map((event) =>
        event.type === 'report' ? event.reportId : undefined,
      )).toEqual(['idle-first']);
      expect(secondAgedIdle.events.map((event) =>
        event.type === 'report' ? event.reportId : undefined,
      )).toEqual(['idle-second']);
      expect(continuingNormal.events.map((event) =>
        event.type === 'report' ? event.reportId : undefined,
      )).toEqual(['normal-5']);
      expect(nextNormal.events.map((event) =>
        event.type === 'report' ? event.reportId : undefined,
      )).toEqual(['normal-6']);
    } finally {
      now.mockRestore();
    }
  });
});

describe('operator dispatch clock', () => {
  it('reads focus at send time without clearing or emitting expiry', () => {
    let now = 100;
    const events: Record<string, unknown>[] = [];
    const clock = { now: () => now, setTimeout, clearTimeout };
    const queue = createOperatorDispatchQueue({ ...DEFAULT_OPERATOR_DISPATCH_SCHEDULING, focusInactivityTimeoutMs: 1_000 }, clock, (event) => events.push(event));
    queue.setFocus('one');
    expect(queue.focusSessionIdAt(1_099)).toBe('one');
    expect(queue.focusSessionIdAt(1_100)).toBeUndefined();
    expect(events.map((event) => event.type)).toEqual(['focus.set']);
    now = 1_100;
    expect(queue.focusSessionId).toBeUndefined();
    expect(events.map((event) => event.type)).toEqual(['focus.set', 'focus.clear']);
  });

  it('still requeues user events immediately, regardless of the report deadline argument', () => {
    let now = 1_000;
    const queue = createOperatorDispatchQueue(undefined, { now: () => now, setTimeout, clearTimeout });
    const state = { continuationConsumed: false };
    queue.enqueueUser('hello');
    const batch = queue.takeBatch(state)!;
    now = 1_100;
    queue.requeue(batch.events[0]!, 99_000);
    expect(queue.selectBatch(state)?.events[0]).toMatchObject({ type: 'user', text: 'hello', readyAt: 1_100 });
  });

  it('preserves held reports and frozen retry identity with an injected clock', () => {
    let now = 1_000;
    const clock = {
      now: () => now,
      setTimeout: (callback: () => void, delayMs: number) => setTimeout(callback, delayMs),
      clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
    };
    const queue = createOperatorDispatchQueue(undefined, clock);
    const state = { continuationConsumed: false };
    queue.setHold(true);
    queue.enqueueReport({
      type: 'report', reportType: 'open_question', reportId: 'held',
      conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'hello',
    }, 100);
    now = 1_100;
    expect(queue.selectBatch(state)).toBeUndefined();
    queue.setHold(false);
    const first = queue.selectBatch(state)!;
    expect(queue.commitBatch(first)).toBe(true);
    queue.requeue(first.events[0]!, 6_100);
    now = 6_099;
    expect(queue.selectBatch(state)).toBeUndefined();
    now = 6_100;
    const retry = queue.selectBatch(state)!;
    expect(retry.batchId).toBe(first.batchId);
    expect(retry.events[0]).toMatchObject({ reportId: 'held', readyAt: 1_100, retryReadyAt: 6_100 });
  });

  it('keeps local retry deadlines through stale reconciliation and clears them at the next attempt or removal', () => {
    let now = 1_000;
    const queue = createOperatorDispatchQueue(undefined, { now: () => now, setTimeout, clearTimeout });
    const state = { continuationConsumed: false };
    const report = {
      type: 'report' as const, reportType: 'open_question' as const, reportId: 'one',
      conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'one',
      arrivalOrder: 0, firstQueuedAt: 1_000, priority: 'open_question' as const,
    };
    queue.reconcileReports!([{ event: report, readyAt: 1_000 }]);
    const first = queue.selectBatch(state)!;
    expect(queue.commitBatch(first)).toBe(true);
    queue.requeue(first.events[0]!, 6_000);
    const frozen = { ...report, frozenBatchId: first.batchId!, frozenPayload: first.payload! };
    for (const retryReadyAt of [2_000, undefined]) {
      queue.reconcileReports!([{ event: { ...frozen, retryReadyAt }, readyAt: 1_000 }]);
      expect(queue.nextReadyAt()).toBe(6_000);
      expect(queue.selectBatch(state, 5_999)).toBeUndefined();
    }
    queue.reconcileReports!([{ event: { ...report, frozenBatchId: undefined, frozenPayload: undefined }, readyAt: 1_000 }]);
    expect(queue.selectBatch(state, 5_999)).toBeUndefined();
    now = 6_000;
    const selected = queue.selectBatch(state)!;
    expect(selected.batchId).toBe(first.batchId);
    expect(selected.payload).toBe(first.payload);
    queue.reconcileReports!([{ event: { ...frozen, retryReadyAt: 7_000 }, readyAt: 1_000 }]);
    expect(queue.isBatchCurrent(selected, state)).toBe(false);
    expect(queue.nextReadyAt()).toBe(7_000);
    now = 7_000;
    const retry = queue.selectBatch(state)!;
    expect(queue.commitBatch(retry)).toBe(true);
    queue.requeue(retry.events[0]!, 11_000);
    queue.reconcileReports!([{ event: { ...frozen, retryReadyAt: 6_000 }, readyAt: 1_000 }]);
    expect(queue.selectBatch(state, 10_999)).toBeUndefined();
    expect(queue.nextReadyAt()).toBe(11_000);
    queue.reconcileReports!([]); // Ack or other durable removal takes precedence.
    expect(queue.pendingEventCount).toBe(0);
    queue.reconcileReports!([{ event: { ...frozen, retryReadyAt: 6_000 }, readyAt: 1_000 }]);
    queue.reconcileReports!([{ event: { ...frozen, retryReadyAt: 2_000 }, readyAt: 1_000 }]);
    expect(queue.selectBatch(state, 5_999)).toBeUndefined();
    expect(queue.selectBatch(state, 6_000)?.batchId).toBe(first.batchId);
    queue.discardQueuedReports!(['one']);
    expect(queue.pendingEventCount).toBe(0);
  });

  it('uses the injected clock for deadlines and honors explicit times', () => {
    let now = 1_000;
    const clock = {
      now: () => now,
      setTimeout: (callback: () => void, delayMs: number) => setTimeout(callback, delayMs),
      clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
    };
    const queue = createOperatorDispatchQueue(undefined, clock);
    queue.enqueueReport({
      type: 'report', reportType: 'open_question', reportId: 'clock-report',
      conductorAgentId: 'one', issueUrl: 'https://github.com/example/repo/issues/1', text: 'hello',
    }, 500);
    expect(queue.nextReadyAt()).toBe(1_500);
    expect(queue.selectBatch({ continuationConsumed: false }, 1_499)).toBeUndefined();
    expect(queue.selectBatch({ continuationConsumed: false }, 1_500)?.events).toHaveLength(1);
    now = 1_500;
    expect(queue.selectBatch({ continuationConsumed: false })?.events).toHaveLength(1);
    queue.setFocus('one', 2_000);
    queue.noteOperatorInput(2_100);
    expect(queue.focusSessionId).toBe('one');
    now = 2_100 + DEFAULT_OPERATOR_DISPATCH_SCHEDULING.focusInactivityTimeoutMs;
    expect(queue.focusSessionId).toBeUndefined();
  });

  it('unrefs and clears injected timers on wake and on timeout', async () => {
    let callback: (() => void) | undefined;
    const unref = vi.fn();
    const timer = { unref } as unknown as NodeJS.Timeout;
    const clock = {
      now: () => 0,
      setTimeout: vi.fn((next: () => void, _delayMs: number) => { callback = next; return timer; }),
      clearTimeout: vi.fn(),
    };
    const queue = createOperatorDispatchQueue(undefined, clock);
    const wake = queue.waitForChange(25);
    expect(clock.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 25);
    expect(unref).toHaveBeenCalledTimes(1);
    queue.wake();
    await wake;
    expect(clock.clearTimeout).toHaveBeenCalledWith(timer);
    const timeout = queue.waitForChange(-1);
    expect(clock.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 0);
    callback!();
    await timeout;
    expect(unref).toHaveBeenCalledTimes(2);
    expect(clock.clearTimeout).toHaveBeenCalledTimes(2);
  });

  it('keeps using real clock functions by default', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      const queue = createOperatorDispatchQueue();
      queue.enqueueReport({
        type: 'report', reportType: 'open_question', conductorAgentId: 'one',
        issueUrl: 'https://github.com/example/repo/issues/1', text: 'hello',
      }, 100);
      expect(queue.nextReadyAt()).toBe(10_100);
      const waiting = queue.waitForChange(50);
      await vi.advanceTimersByTimeAsync(50);
      await waiting;
    } finally {
      vi.useRealTimers();
    }
  });
});
