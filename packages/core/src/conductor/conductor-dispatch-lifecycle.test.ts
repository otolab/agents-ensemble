import { describe, expect, it, vi } from 'vitest';
import {
  ConductorDispatchLifecycle,
  classifyConductorSendOutcome,
  settleConductorDispatch,
} from './conductor-dispatch-lifecycle.js';
import { ConductorRecoveryInbox } from './conductor-recovery-inbox.js';
import { assertBoundaryValue } from './transition-core/index.js';
import type { ConductorAgent } from './conductor-agent.js';

describe('ConductorDispatchLifecycle', () => {
  it.each([
    ['issue', 'finished', 'completed'],
    ['issue', 'running', 'completed'],
    ['operator-agent', 'running', 'unknown'],
    ['issue', 'error', 'unknown'],
    ['issue', 'send_rejected', 'unknown'],
    ['issue', 'cancelled', 'unknown'],
  ] as const)('classifies %s status %s as %s without inferring receipt', (workflow, status, expected) => {
    expect(classifyConductorSendOutcome({ runId: 'run', status }, workflow)).toBe(expected);
  });

  it('distinguishes an explicitly observed terminal error from an unclassified error', () => {
    expect(classifyConductorSendOutcome({ runId: 'run', status: 'error', failureOutcome: 'failed' }, 'issue')).toBe('failed');
    expect(classifyConductorSendOutcome({ runId: '', status: 'error' }, 'issue')).toBe('unknown');
  });

  it.each([
    ['issue', 'finished', 'completed', 'succeeded'],
    ['issue', 'error', 'unknown', 'failed'],
    ['issue', 'send_rejected', 'unknown', 'failed'],
    ['issue', 'cancelled', 'unknown', 'failed'],
    ['operator-agent', 'running', 'unknown', 'failed'],
  ] as const)('settles a %s %s result as %s', (workflow, status, expected, agentStatus) => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('input')!;
    const settled = settleConductorDispatch({
      lifecycle, lease, workflow, backend: 'pi', sendCount: 1, sourceKey: 'test',
      eventTypes: [], operatorInputTexts: [], result: { runId: 'run', status }, toolCallStarted: false,
    });
    expect(settled.outcome).toBe(expected);
    expect(lifecycle.agentStatus).toBe(agentStatus);
  });

  it('records a backend-confirmed terminal failure as failed', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('input')!;
    const settled = settleConductorDispatch({
      lifecycle, lease, workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'test',
      eventTypes: [], operatorInputTexts: [],
      result: { runId: 'run', status: 'error', failureOutcome: 'failed' }, toolCallStarted: false,
    });
    expect(settled.outcome).toBe('failed');
    expect(lifecycle.agentStatus).toBe('failed');
  });

  it('targets only the active send invocation, not an idle or reconnect lease', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const trigger = { type: 'operator.message', text: 'interrupt', delivery: 'interrupt' } as const;
    const cancel = vi.fn().mockResolvedValue(undefined);
    const agent = { cancel } as unknown as ConductorAgent;
    expect(lifecycle.requestInterrupt(trigger, vi.fn())).toBe('not-running');
    const lease = lifecycle.beginSend('input')!;
    expect(lifecycle.requestInterrupt(trigger, vi.fn())).toBe('not-running');
    const end = lifecycle.trackSendInvocation(lease, agent);
    expect(lifecycle.requestInterrupt(trigger, vi.fn())).toBe('started');
    expect((lifecycle as unknown as { pendingInterrupt: unknown }).pendingInterrupt).toMatchObject({
      token: lease.token, attemptId: lease.attemptId, trigger,
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(lifecycle.requestInterrupt(trigger, vi.fn())).toBe('pending');
    end();
    expect(lifecycle.requestInterrupt(trigger, vi.fn())).toBe('not-running');
    lifecycle.settleSend(lease, { outcome: 'completed' });
    const reconnect = lifecycle.beginReconnect()!;
    expect(lifecycle.requestInterrupt(trigger, vi.fn())).toBe('not-running');
    lifecycle.settleReconnect(reconnect, true);
  });

  it.each(['pending', 'rejected'] as const)('matches the recorded target without waiting for cancel to be %s', async (cancelState) => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('input')!;
    const cancel = cancelState === 'pending' ? vi.fn(() => new Promise<void>(() => {})) : vi.fn().mockRejectedValue(new Error('cancel failed'));
    const warning = vi.fn();
    lifecycle.trackSendInvocation(lease, { cancel } as unknown as ConductorAgent);
    expect(lifecycle.requestInterrupt({ type: 'operator.message', text: 'interrupt', delivery: 'interrupt' }, warning)).toBe('started');
    await Promise.resolve();
    expect(await lifecycle.matchesInterrupt(lease)).toBe(true);
    if (cancelState === 'rejected') expect(warning).toHaveBeenCalledOnce();
    lifecycle.settleSend(lease, { outcome: 'completed' });
    expect(await lifecycle.matchesInterrupt(lease)).toBe(false);
  });

  it('inspects only operator-authored text from a mixed lifecycle-owned batch', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const events = [
      { type: 'operator.message' as const, text: 'visible input', delivery: 'next' as const },
      { type: 'worker.failed' as const, failure: { workerId: 'worker-1', issueUrl: 'https://example.test/1', name: 'worker', kind: 'implementer', error: 'private worker error' } },
    ];
    const lease = lifecycle.beginNormalSend('payload', 'worker.failed', events, 'ordinary')!;
    const correlation = lifecycle.normalSendCorrelation(lease)!;
    lifecycle.settleSend(lease, { outcome: 'unknown' });
    const inspection = lifecycle.inspectNormalBatch(correlation.batchId, lease.attemptId)!;
    expect(inspection.operatorInputTexts).toEqual(['visible input']);
    expect(inspection.eventTypes).toEqual(['operator.message', 'worker.failed']);
    expect(inspection.itemIds).toHaveLength(2);
    expect(JSON.stringify(inspection)).not.toContain('private worker error');
    expect(lifecycle.inspectNormalBatch(correlation.batchId, 'stale')).toBeUndefined();
  });

  it.each(['not-installed', 'indeterminate'] as const)('retains original normal batch content for reconnect after snapshot location %s', (location) => {
    const lifecycle = new ConductorDispatchLifecycle<{ events: { type: 'operator.message'; text: string; delivery: 'next' }[] }>();
    const inbox = new ConductorRecoveryInbox();
    const events = [{ type: 'operator.message' as const, text: 'original', delivery: 'next' as const }];
    const reservation = inbox.reserve(['original']);
    if (!reservation.ok || !reservation.reservation) throw new Error('missing reservation');
    const lease = lifecycle.beginNormalSend({ events }, 'operator', events, 'permissionStall')!;
    lifecycle.markSendStarted(lease, 'operator', events);
    lifecycle.markBatchInvoked(lease);
    const unsubscribe = location === 'indeterminate' ? inbox.subscribe(() => { throw new Error('after commit'); }) : () => {};
    if (location === 'not-installed') vi.spyOn(inbox, 'commit').mockReturnValueOnce(undefined);
    else vi.spyOn(inbox, 'list').mockImplementationOnce(() => { throw new Error('listing failed'); });
    try {
      const result = settleConductorDispatch({ lifecycle, lease, inbox, reservation: reservation.reservation,
        workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'operator', eventTypes: ['operator.message'],
        operatorInputTexts: ['original'], result: { runId: 'run', status: 'error' }, toolCallStarted: false });
      expect(result.recoveryLocation).toBe(location);
      events[0]!.text = 'mutated later';
      const reconnect = lifecycle.beginReconnect()!;
      lifecycle.settleReconnect(reconnect, true);
      expect(lifecycle.normalRecovery()).toMatchObject({ batchId: 'normal-1', sourceKey: 'operator',
        members: [{ type: 'operator.message', text: 'original', delivery: 'next' }] });
    } finally { unsubscribe(); inbox.dispose(); }
  });

  it('owns one send until it is settled', () => {
    const lifecycle = new ConductorDispatchLifecycle<{ events: string[] }>();
    const lease = lifecycle.beginSend({ events: ['first'] });

    expect(lease).toMatchObject({
      kind: 'send',
      payload: { events: ['first'] },
    });
    expect(lifecycle.state).toBe('in_flight');
    expect(lifecycle.beginSend({ events: ['second'] })).toBeUndefined();

    lifecycle.settleSend(lease!, { outcome: 'completed' });
    expect(lifecycle.state).toBe('ready');
    expect(lifecycle.beginSend({ events: ['second'] })?.payload.events).toEqual([
      'second',
    ]);
  });

  it('retains the payload while terminal control is independent of its mutation', () => {
    const lifecycle = new ConductorDispatchLifecycle<{ value: number; optional?: undefined }>();
    const payload = { value: -0, optional: undefined };
    const lease = lifecycle.beginSend(payload)!;
    expect(lease.payload).toBe(payload);
    expect(Object.is(lease.payload.value, -0)).toBe(true);

    const listener = vi.fn();
    lifecycle.subscribe(listener);
    payload.value = Number.POSITIVE_INFINITY;
    expect(() => assertBoundaryValue(lease.payload)).toThrow('Invalid transition boundary value');
    expect(lifecycle.state).toBe('in_flight');
    expect(lifecycle.canDispatch).toBe(false);
    lifecycle.settleSend(lease, { outcome: 'completed' });
    expect(listener).toHaveBeenCalledOnce();
    expect(lifecycle.state).toBe('ready');
    expect(lease.payload).toBe(payload);
  });

  it('does not retry a recovery commit when its post-commit listener throws', () => {
    const lifecycle = new ConductorDispatchLifecycle<{ value: number }>();
    const inbox = new ConductorRecoveryInbox();
    const reservation = inbox.reserve(['input']);
    if (!reservation.ok || !reservation.reservation) throw new Error('missing reservation');
    const lease = lifecycle.beginSend({ value: 1 })!;
    const commit = vi.spyOn(inbox, 'commit');
    const release = vi.spyOn(inbox, 'release');
    const unsubscribe = inbox.subscribe(() => { throw new Error('listener after commit'); });
    try {
      lease.payload.value = Infinity;
      const outcome = settleConductorDispatch({
        lifecycle, lease, inbox, reservation: reservation.reservation,
        workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'operator',
        eventTypes: ['operator.message'], operatorInputTexts: ['input'],
        result: { runId: 'known', status: 'error' }, toolCallStarted: false,
      });
      expect(commit).toHaveBeenCalledOnce();
      expect(release).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ completed: false, recoveryLocation: 'installed', settlementIssue: 'recovery-commit-failed', snapshot: { recoveryId: `conductor-recovery-${lease.attemptId}` } });
      expect(inbox.getCommittedReservation(reservation.reservation, `conductor-recovery-${lease.attemptId}`)?.inputTexts).toEqual(['input']);
      expect(inbox.list()).toHaveLength(1);
      expect(lifecycle.state).toBe('unavailable');
    } finally { unsubscribe(); inbox.dispose(); }
  });

  it('does not commit a recovery snapshot after a completed send', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const inbox = new ConductorRecoveryInbox();
    const admission = inbox.reserve(['input']);
    if (!admission.ok || !admission.reservation) throw new Error('missing reservation');
    const lease = lifecycle.beginSend('input')!;
    const commit = vi.spyOn(inbox, 'commit');
    try {
      expect(settleConductorDispatch({ lifecycle, lease, inbox, reservation: admission.reservation,
        workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'operator', eventTypes: ['operator.message'],
        operatorInputTexts: ['input'], result: { runId: 'run', status: 'finished' }, toolCallStarted: false }).completed).toBe(true);
      expect(commit).not.toHaveBeenCalled();
    } finally { inbox.dispose(); }
  });

  it('does not hide release or lifecycle notification failures behind a snapshot exception', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const inbox = new ConductorRecoveryInbox();
    const admission = inbox.reserve(['input']);
    if (!admission.ok || !admission.reservation) throw new Error('missing reservation');
    const lease = lifecycle.beginSend('input')!;
    vi.spyOn(inbox, 'commit').mockReturnValueOnce(undefined);
    const release = inbox.release.bind(inbox);
    vi.spyOn(inbox, 'release').mockImplementationOnce(reservation => { release(reservation); throw new Error('release notification'); });
    const unsubscribe = lifecycle.subscribe(() => { throw new Error('lifecycle notification'); });
    try {
      expect(settleConductorDispatch({ lifecycle, lease, inbox, reservation: admission.reservation,
        workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'operator', eventTypes: ['operator.message'],
        operatorInputTexts: ['input'], result: { runId: 'run', status: 'error' }, toolCallStarted: false }))
        .toMatchObject({ settlementIssue: 'recovery-commit-failed', additionalSettlementIssues: ['recovery-release-failed', 'lifecycle-notification-failed'] });
    } finally { unsubscribe(); inbox.dispose(); }
  });

  it('reports a release observer failure separately after the token was removed', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const inbox = new ConductorRecoveryInbox();
    const admission = inbox.reserve(['input']);
    if (!admission.ok || !admission.reservation) throw new Error('missing reservation');
    const lease = lifecycle.beginSend('input')!;
    vi.spyOn(inbox, 'commit').mockReturnValueOnce(undefined);
    const unsubscribe = inbox.subscribe(() => { throw new Error('observer failed'); });
    try {
      const result = settleConductorDispatch({ lifecycle, lease, inbox, reservation: admission.reservation,
        workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'operator', eventTypes: ['operator.message'],
        operatorInputTexts: ['input'], result: { runId: 'run', status: 'error' }, toolCallStarted: false });
      expect(result).toMatchObject({ outcome: 'unknown', recoveryLocation: 'not-installed',
        settlementIssue: 'recovery-commit-failed', additionalSettlementIssues: ['recovery-release-notification-failed'] });
      unsubscribe();
      expect(inbox.release(admission.reservation)).toBe(false);
      expect(inbox.list()).toEqual([]);
    } finally { unsubscribe(); inbox.dispose(); }
  });

  it('distinguishes a definite rejection before snapshot installation', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const inbox = new ConductorRecoveryInbox();
    const reservation = inbox.reserve(['original']);
    if (!reservation.ok || !reservation.reservation) throw new Error('missing reservation');
    const lease = lifecycle.beginSend('original')!;
    vi.spyOn(inbox, 'commit').mockReturnValueOnce(undefined);
    try {
      const result = settleConductorDispatch({ lifecycle, lease, inbox, reservation: reservation.reservation,
        workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'operator', eventTypes: ['operator.message'],
        operatorInputTexts: ['original'], result: { runId: 'run', status: 'error' }, toolCallStarted: false });
      expect(result).toMatchObject({ recoveryLocation: 'not-installed', settlementIssue: 'recovery-commit-failed' });
      expect(inbox.list()).toEqual([]);
      expect(inbox.getCommittedReservation(reservation.reservation, `conductor-recovery-${lease.attemptId}`)).toBeUndefined();
    } finally { inbox.dispose(); }
  });

  it('reports an indeterminate location when inspection fails after commit throws', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const inbox = new ConductorRecoveryInbox();
    const reservation = inbox.reserve(['original']);
    if (!reservation.ok || !reservation.reservation) throw new Error('missing reservation');
    const lease = lifecycle.beginSend('original')!;
    const unsubscribe = inbox.subscribe(() => { throw new Error('after install'); });
    const list = vi.spyOn(inbox, 'list').mockImplementationOnce(() => { throw new Error('listing failed'); });
    try {
      const result = settleConductorDispatch({ lifecycle, lease, inbox, reservation: reservation.reservation,
        workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'operator', eventTypes: ['operator.message'],
        operatorInputTexts: ['original'], result: { runId: 'run', status: 'error' }, toolCallStarted: false });
      expect(result).toMatchObject({ recoveryLocation: 'indeterminate', settlementIssue: 'recovery-commit-failed' });
      expect(result.snapshot).toBeUndefined();
      expect(list).toHaveBeenCalledOnce();
      expect(inbox.getCommittedReservation(reservation.reservation, `conductor-recovery-${lease.attemptId}`))
        .toMatchObject({ sourceKey: 'operator', inputTexts: ['original'] });
    } finally { unsubscribe(); inbox.dispose(); }
  });

  it('blocks reentrant attempts until terminal notification has finished', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('first')!;
    let reentrantSend: unknown;
    let reentrantReconnect: unknown;
    const unsubscribe = lifecycle.subscribe(() => {
      reentrantSend = lifecycle.beginSend('next');
      reentrantReconnect = lifecycle.beginReconnect();
      throw new Error('notification failed after terminal');
    });
    const outcome = settleConductorDispatch({ lifecycle, lease, workflow: 'issue', backend: 'pi',
      sendCount: 1, sourceKey: 'operator', eventTypes: [], operatorInputTexts: [],
      result: { runId: 'known', status: 'finished' }, toolCallStarted: false });
    unsubscribe();
    expect(outcome).toMatchObject({ completed: true, settlementIssue: 'lifecycle-notification-failed' });
    expect(reentrantSend).toBeUndefined();
    expect(reentrantReconnect).toBeUndefined();
    expect(lifecycle.state).toBe('ready');
    expect(lifecycle.beginSend('later')).toBeDefined();
  });

  it('rejects a stale settlement before touching another attempt reservation', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const first = lifecycle.beginSend('first')!;
    lifecycle.settleSend(first, { outcome: 'completed' });
    const next = lifecycle.beginSend('next')!;
    const inbox = new ConductorRecoveryInbox();
    const admission = inbox.reserve(['next']);
    if (!admission.ok || !admission.reservation) throw new Error('missing reservation');
    const release = vi.spyOn(inbox, 'release');
    try {
      expect(() => settleConductorDispatch({
        lifecycle, lease: first, inbox, reservation: admission.reservation,
        workflow: 'issue', backend: 'pi', sendCount: 1, sourceKey: 'operator',
        eventTypes: [], operatorInputTexts: ['next'], result: { runId: 'old', status: 'finished' }, toolCallStarted: false,
      })).toThrow('inactive conductor send lease');
      expect(release).not.toHaveBeenCalled();
      expect(lifecycle.state).toBe('in_flight');
      lifecycle.settleSend(next, { outcome: 'completed' });
    } finally { inbox.dispose(); }
  });

  it('aborts an unsent control after payload mutation without affecting a later lease', () => {
    const lifecycle = new ConductorDispatchLifecycle<{ value: number }>();
    const first = lifecycle.beginSend({ value: 1 })!;
    first.payload.value = Infinity;
    lifecycle.abortUnsent(first);
    expect(lifecycle.state).toBe('ready');
    const second = lifecycle.beginSend({ value: 2 })!;
    expect(() => lifecycle.abortUnsent(first)).toThrow('inactive conductor send lease');
    expect(lifecycle.state).toBe('in_flight');
    lifecycle.settleSend(second, { outcome: 'completed' });
  });

  it('records actual start without retaining events or notifying', () => {
    const lifecycle = new ConductorDispatchLifecycle<{ value: number }>();
    const lease = lifecycle.beginSend({ value: 1 })!;
    const listener = vi.fn();
    lifecycle.subscribe(listener);
    lifecycle.markSendStarted(lease, 'operator', [{ type: 'operator.message', text: 'sent' }]);
    expect(listener).not.toHaveBeenCalled();
    expect(lifecycle.state).toBe('in_flight');
    lease.payload.value = NaN;
    lifecycle.settleSend(lease, { outcome: 'completed' });
    expect(lifecycle.state).toBe('ready');
    expect(listener).toHaveBeenCalledOnce();
  });

  it('returns the operator occurrence marker atomically without notifying', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('payload')!;
    const listener = vi.fn();
    lifecycle.subscribe(listener);
    const members = [
      { kind: 'user' as const, position: 0 },
      { kind: 'report' as const, position: 1, conductorAgentId: 'issue', reportId: '' },
      { kind: 'report' as const, position: 2, conductorAgentId: 'issue' },
    ];
    const input = { domain: 'operator-agent' as const, sourceKey: 'user', members };
    const before = (lifecycle as unknown as { coreState: unknown }).coreState;
    expect(() => lifecycle.markOperatorSendStarted(lease, {
      ...input, members: [{ kind: 'user', position: NaN }],
    })).toThrow('Invalid transition boundary value');
    expect((lifecycle as unknown as { coreState: unknown }).coreState).toBe(before);
    const getter = vi.fn(() => members);
    const accessorInput = { ...input };
    Object.defineProperty(accessorInput, 'members', { enumerable: true, get: getter });
    expect(() => lifecycle.markOperatorSendStarted(lease, accessorInput)).toThrow('accessor property');
    expect(getter).not.toHaveBeenCalled();
    expect((lifecycle as unknown as { coreState: unknown }).coreState).toBe(before);
    const marker = lifecycle.markOperatorSendStarted(lease, input);
    expect(marker).toEqual({ kind: 'observation', observation: {
      type: 'operator.send.startMarker', attemptId: lease.attemptId, ...input,
    } });
    expect(marker.observation.members).toBe(members);
    expect(listener).not.toHaveBeenCalled();
    lifecycle.settleSend(lease, { outcome: 'completed' });
    expect(() => lifecycle.markOperatorSendStarted(lease, input)).toThrow('inactive conductor send lease');
  });

  it('rejects an invalid payload before changing state or notifying', () => {
    const lifecycle = new ConductorDispatchLifecycle<{ value: number }>();
    const listener = vi.fn();
    lifecycle.subscribe(listener);
    expect(() => lifecycle.beginSend({ value: Number.NaN })).toThrow(
      'Invalid transition boundary value',
    );
    expect(lifecycle.state).toBe('ready');
    expect(listener).not.toHaveBeenCalled();
  });

  it.each(['failed', 'unknown'] as const)('blocks after %s until a matching successful reconnect', (outcome) => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('operator input')!;
    lifecycle.settleSend(lease, { outcome, failureClass: 'transport' });
    expect(lifecycle.state).toBe('unavailable');
    expect(lifecycle.agentStatus).toBe('failed');
    expect(lifecycle.lastFailure).toBe('transport');
    expect(lifecycle.beginSend('later input')).toBeUndefined();
    const reconnect = lifecycle.beginReconnect()!;
    lifecycle.settleReconnect(reconnect, true);
    expect(lifecycle.agentStatus).toBe('unknown');
    expect(lifecycle.state).toBe('ready');
    expect(lifecycle.beginSend('later input')).toBeDefined();
  });

  it('keeps Issue running results normal while gating operator-agent user input', () => {
    const issueLifecycle = new ConductorDispatchLifecycle<string>();
    const issueInbox = new ConductorRecoveryInbox();
    const issueLease = issueLifecycle.beginSend('issue input')!;
    const issueReservation = issueInbox.reserve(['issue input']);
    if (!issueReservation.ok || !issueReservation.reservation) {
      throw new Error('Expected an Issue recovery reservation.');
    }

    const issueResult = settleConductorDispatch({
      lifecycle: issueLifecycle,
      lease: issueLease,
      inbox: issueInbox,
      reservation: issueReservation.reservation,
      workflow: 'issue',
      backend: 'cursor',
      sendCount: 1,
      sourceKey: 'operator',
      eventTypes: ['operator.message'],
      operatorInputTexts: ['issue input'],
      result: { runId: 'issue-run', status: 'running' },
      toolCallStarted: false,
    });

    expect(issueResult.completed).toBe(true);
    expect(issueLifecycle.state).toBe('ready');
    expect(issueInbox.list()).toEqual([]);

    const operatorLifecycle = new ConductorDispatchLifecycle<string>();
    const operatorInbox = new ConductorRecoveryInbox();
    const operatorLease = operatorLifecycle.beginSend('operator input')!;
    const operatorReservation = operatorInbox.reserve(['operator input']);
    if (!operatorReservation.ok || !operatorReservation.reservation) {
      throw new Error('Expected an operator-agent recovery reservation.');
    }

    const operatorResult = settleConductorDispatch({
      lifecycle: operatorLifecycle,
      lease: operatorLease,
      inbox: operatorInbox,
      reservation: operatorReservation.reservation,
      workflow: 'operator-agent',
      backend: 'cursor',
      sendCount: 1,
      sourceKey: 'user',
      eventTypes: ['operator.message'],
      operatorInputTexts: ['operator input'],
      result: { runId: 'operator-run', status: 'running' },
      toolCallStarted: false,
    });

    expect(operatorResult.completed).toBe(false);
    expect(operatorLifecycle.agentStatus).toBe('failed');
    expect(
      operatorInbox.get(operatorResult.snapshot!.recoveryId)?.inputTexts,
    ).toEqual(['operator input']);
    issueInbox.dispose();
    operatorInbox.dispose();
  });

  it('notifies subscribers when the correlated reconnect completes', () => {
    const lifecycle = new ConductorDispatchLifecycle<undefined>();
    const lease = lifecycle.beginSend(undefined)!;
    lifecycle.settleSend(lease, { outcome: 'unknown' });
    const reconnect = lifecycle.beginReconnect()!;
    const listener = vi.fn();
    lifecycle.subscribe(listener);
    lifecycle.settleReconnect(reconnect, true);
    expect(listener).toHaveBeenCalledOnce();
    expect(lifecycle.agentStatus).toBe('unknown');
  });

  it('rejects a stale lease instead of settling another attempt', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const first = lifecycle.beginSend('first')!;
    lifecycle.settleSend(first, { outcome: 'completed' });
    const second = lifecycle.beginSend('second')!;

    expect(() =>
      lifecycle.settleSend(first, { outcome: 'unknown' }),
    ).toThrow('Cannot settle inactive conductor send lease.');
    expect(lifecycle.state).toBe('in_flight');

    lifecycle.settleSend(second, { outcome: 'completed' });
  });
});
