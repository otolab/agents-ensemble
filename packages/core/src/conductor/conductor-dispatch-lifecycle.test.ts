import { describe, expect, it, vi } from 'vitest';
import {
  ConductorDispatchLifecycle,
  settleConductorDispatch,
} from './conductor-dispatch-lifecycle.js';
import { ConductorRecoveryInbox } from './conductor-recovery-inbox.js';
import { assertBoundaryValue } from './transition-core/index.js';

describe('ConductorDispatchLifecycle', () => {
  it('owns one send until it is settled', () => {
    const lifecycle = new ConductorDispatchLifecycle<{ events: string[] }>();
    const lease = lifecycle.beginSend({ events: ['first'] });

    expect(lease).toMatchObject({
      kind: 'send',
      payload: { events: ['first'] },
    });
    expect(lifecycle.state).toBe('in_flight');
    expect(lifecycle.beginSend({ events: ['second'] })).toBeUndefined();

    lifecycle.settleSend(lease!, { completed: true });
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
    expect(lifecycle.confirmRecovery()).toBe(false);
    lifecycle.settleSend(lease, { completed: true });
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
      expect(outcome).toMatchObject({ completed: false, settlementIssue: 'recovery-commit-failed', snapshot: { recoveryId: `conductor-recovery-${lease.attemptId}` } });
      expect(inbox.list()).toHaveLength(1);
      expect(lifecycle.state).toBe('attention');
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
    lifecycle.settleSend(first, { completed: true });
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
      lifecycle.settleSend(next, { completed: true });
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
    lifecycle.settleSend(second, { completed: true });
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
    lifecycle.settleSend(lease, { completed: true });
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
    lifecycle.settleSend(lease, { completed: true });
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

  it('requires explicit confirmation after an incomplete send', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('operator input')!;

    lifecycle.settleSend(lease, {
      completed: false,
      failureClass: 'transport',
    });

    expect(lifecycle.state).toBe('attention');
    expect(lifecycle.pendingAttemptId).toBe(lease.attemptId);
    expect(lifecycle.lastFailure).toBe('transport');
    expect(lifecycle.beginSend('later input')).toBeUndefined();
    expect(lifecycle.confirmRecovery('other-attempt')).toBe(false);
    const reconnect = lifecycle.beginReconnect()!;
    expect(lifecycle.confirmRecovery(lease.attemptId)).toBe(false);
    lifecycle.settleReconnect(reconnect, true);
    expect(lifecycle.confirmRecovery(lease.attemptId)).toBe(true);
    expect(lifecycle.confirmRecovery(lease.attemptId)).toBe(false);
    expect(lifecycle.state).toBe('ready');
    expect(lifecycle.lastFailure).toBe('transport');
  });

  it('keeps availability and confirmation as independent state', () => {
    const lifecycle = new ConductorDispatchLifecycle<undefined>();
    const failedSend = lifecycle.beginSend(undefined)!;
    lifecycle.settleSend(failedSend, {
      completed: false,
      agentAvailable: false,
    });

    expect(lifecycle.state).toBe('unavailable');
    expect(lifecycle.confirmationRequired).toBe(true);
    expect(lifecycle.beginSend(undefined)).toBeUndefined();

    const reconnect = lifecycle.beginReconnect()!;
    lifecycle.settleReconnect(reconnect, true);
    expect(lifecycle.state).toBe('attention');
    expect(lifecycle.confirmationRequired).toBe(true);

    expect(lifecycle.confirmRecovery()).toBe(true);
    expect(lifecycle.state).toBe('ready');
  });

  it('does not impose confirmation on workflow-specific retry settlements', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const lease = lifecycle.beginSend('watch report')!;

    lifecycle.settleSend(lease, {
      completed: false,
      requiresConfirmation: false,
    });

    expect(lifecycle.state).toBe('ready');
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
      requiresConfirmation: true,
    });

    expect(operatorResult.completed).toBe(false);
    expect(operatorLifecycle.confirmationRequired).toBe(true);
    expect(
      operatorInbox.get(operatorResult.snapshot!.recoveryId)?.inputTexts,
    ).toEqual(['operator input']);
    issueInbox.dispose();
    operatorInbox.dispose();
  });

  it('notifies subscribers when an operator confirms recovery', () => {
    const lifecycle = new ConductorDispatchLifecycle<undefined>();
    const lease = lifecycle.beginSend(undefined)!;
    lifecycle.settleSend(lease, { completed: false });
    const listener = vi.fn();
    lifecycle.subscribe(listener);

    lifecycle.confirmRecovery();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('rejects a stale lease instead of settling another attempt', () => {
    const lifecycle = new ConductorDispatchLifecycle<string>();
    const first = lifecycle.beginSend('first')!;
    lifecycle.settleSend(first, { completed: true });
    const second = lifecycle.beginSend('second')!;

    expect(() =>
      lifecycle.settleSend(first, { completed: false }),
    ).toThrow('Cannot settle inactive conductor send lease.');
    expect(lifecycle.state).toBe('in_flight');

    lifecycle.settleSend(second, { completed: true });
  });
});
