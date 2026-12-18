import type { ConductorAgent, ConductorSendResult } from './conductor-agent.js';
import { assertSendAttemptOutcome, type SendAttemptOutcome } from './conductor-dispatch-control.js';
import type { ConductorSessionEvent } from './session/conductor-session-event.js';
import {
  assertBoundaryValue,
  type BoundaryCompatible,
  type BoundaryPayload,
  type BoundaryRoot,
} from './transition-core/boundary-value.js';
import {
  classifyConductorRecoveryFailure,
  type ConductorRecoveryAttemptMetadata,
  type ConductorRecoveryBackend,
  type ConductorRecoveryFailureClass,
  type ConductorRecoveryReservation,
  type ConductorRecoverySnapshotSummary,
  type ConductorRecoveryWorkflow,
  ConductorRecoveryInbox,
  RecoveryReleaseNotificationError,
  CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT,
} from './conductor-recovery-inbox.js';
import { ledgerGet } from './transition-core/conductor-inbox-transition-core.js';
import {
  canDispatchConductorCore,
  createConductorCoreState,
  dispatchStateFromCore,
  isConductorDispatchCompletedCore,
  stepConductorCore,
  type ConductorCoreState,
  type ConductorSendOutcome,
  type OperatorStartData,
  type OperatorStartEffect,
} from './transition-core/index.js';

export type ConductorDispatchState =
  | 'ready'
  | 'in_flight'
  | 'reconnecting'
  | 'unavailable';

export interface ConductorDispatchLease<T extends BoundaryRoot & BoundaryCompatible<T>> {
  readonly id: number;
  readonly attemptId: string;
  readonly kind: 'send';
  readonly payload: T;
  readonly token: symbol;
  readonly replayNotice?: { readonly previousAttemptId: string; readonly reason: 'reconnectFailed' | 'reconnectUnknown' };
}

export interface RetainedNormalBatch {
  readonly batchId: string;
  readonly attemptId: string;
  readonly sourceKey: string;
  readonly itemIds: readonly string[];
  readonly eventTypes: readonly string[];
  readonly operatorInputTexts: readonly string[];
}

export interface RetainedBatchInspection extends RetainedNormalBatch {
  readonly id: string;
  readonly snapshotLocation: 'not-installed' | 'installed' | 'indeterminate';
}

export interface ConductorReconnectLease {
  readonly id: number;
  readonly attemptId: string;
  readonly kind: 'reconnect';
  readonly token: symbol;
}

export interface SettleConductorDispatchInput<T extends BoundaryRoot & BoundaryCompatible<T>> {
  lifecycle: ConductorDispatchLifecycle<T>;
  lease: ConductorDispatchLease<T>;
  inbox?: ConductorRecoveryInbox;
  reservation?: ConductorRecoveryReservation;
  workflow: ConductorRecoveryWorkflow;
  backend: ConductorRecoveryBackend;
  sendCount: number;
  sourceKey: string;
  eventTypes: readonly string[];
  operatorInputTexts: readonly string[];
  result: ConductorSendResult;
  automaticReconnect?: ConductorRecoveryAttemptMetadata['automaticReconnect'];
  toolCallStarted: boolean;
  /** Shutdown does not leave process-local recovery content behind. */
  captureFailure?: boolean;
  failureClass?: ConductorRecoveryFailureClass;
  /** Matched against the active interrupt request before settlement. */
  matchedInterrupt?: boolean;
}

export interface SettleConductorDispatchResult {
  completed: boolean;
  interrupted?: boolean;
  outcome: ConductorSendOutcome;
  failureClass?: ConductorRecoveryFailureClass;
  snapshot?: ConductorRecoverySnapshotSummary;
  /** Location of this attempt's input after a failed recovery commit. */
  recoveryLocation?: 'not-installed' | 'installed' | 'indeterminate';
  /** Cleanup/notification failed; caller must report and stop after any success ack. */
  settlementIssue?: 'recovery-commit-failed' | 'recovery-release-failed' | 'recovery-release-notification-failed' | 'lifecycle-notification-failed';
  /** Additional failures must not be hidden by a preceding snapshot exception. */
  additionalSettlementIssues?: Array<'recovery-release-failed' | 'recovery-release-notification-failed' | 'lifecycle-notification-failed'>;
}

/** Only an explicitly observed terminal failure is failed; an error may also
 * originate before or during invocation. Neither classification proves receipt. */
export function classifyConductorSendOutcome(
  result: ConductorSendResult,
  workflow: ConductorRecoveryWorkflow,
): ConductorSendOutcome {
  if (isConductorDispatchCompletedCore(result.status, workflow)) return 'completed';
  return result.status === 'error' && result.failureOutcome === 'failed'
    ? 'failed'
    : 'unknown';
}

const claimSendAttempt = Symbol('claimSendAttempt');
const finishSendAttempt = Symbol('finishSendAttempt');

/**
 * Applies one final send result to the shared lifecycle and optional inbox.
 * Workflow queues retain their own event-specific acknowledgement behavior.
 */
export function settleConductorDispatch<T extends BoundaryRoot & BoundaryCompatible<T>>(
  input: SettleConductorDispatchInput<T>,
): SettleConductorDispatchResult {
  if (input.result.invocation === 'not-invoked') {
    throw new Error('Unsent rejection must abort its matching lease, not settle a send result.');
  }
  const interrupted = input.matchedInterrupt === true && input.result.status === 'cancelled';
  const outcome = classifyConductorSendOutcome(input.result, input.workflow);
  const completed = outcome === 'completed';
  const failureClass = completed || interrupted ? undefined : classifyConductorRecoveryFailure(input.result);
  // Claim before touching reservations; listener reentrancy and stale callbacks cannot
  // release or commit another attempt's data.
  input.lifecycle[claimSendAttempt](input.lease);
  let snapshot: ConductorRecoverySnapshotSummary | undefined;
  let settlementIssue: SettleConductorDispatchResult['settlementIssue'];
  const additionalSettlementIssues: NonNullable<SettleConductorDispatchResult['additionalSettlementIssues']> = [];
  const recordSettlementIssue = (issue: 'recovery-release-failed' | 'recovery-release-notification-failed' | 'lifecycle-notification-failed') => {
    if (settlementIssue) additionalSettlementIssues.push(issue);
    else settlementIssue = issue;
  };
  let recoveryLocation: SettleConductorDispatchResult['recoveryLocation'];
  let commitCalled = false;
  let commitReturned = false;
  let committed = false;
  const recoveryId = `conductor-recovery-${input.lease.attemptId}`;
  try {
    if (!completed && !interrupted && input.captureFailure !== false && input.operatorInputTexts.length > 0) {
      if (!input.inbox || !input.reservation ||
          input.operatorInputTexts.reduce((total, text) => total + Buffer.byteLength(text, 'utf8'), 0) > CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT) {
        throw new Error('Recovery input could not be committed.');
      }
      const metadata: ConductorRecoveryAttemptMetadata = {
        recoveryId, workflow: input.workflow, backend: input.backend, sendCount: input.sendCount,
        ...(input.result.runId ? { runId: input.result.runId } : {}),
        sourceKey: input.sourceKey, eventTypes: [...new Set(input.eventTypes)],
        status: input.result.status, failureClass: failureClass!,
        ...(input.automaticReconnect ? { automaticReconnect: { ...input.automaticReconnect } } : {}),
        automaticRetryAttempts: 0, toolCallStarted: input.toolCallStarted,
      };
      commitCalled = true;
      snapshot = input.inbox.commit(input.reservation, metadata, input.operatorInputTexts);
      commitReturned = true;
      if (!snapshot) throw new Error('Recovery input could not be committed.');
      committed = true;
    }
  } catch {
    settlementIssue = 'recovery-commit-failed';
    // A thrown commit may have installed data before notification. Neither a
    // matching ID nor a missing listing alone proves ownership or location.
    recoveryLocation = !commitCalled || commitReturned ? 'not-installed' : 'indeterminate';
    if (recoveryLocation === 'indeterminate' && input.inbox && input.reservation) {
      try {
        const listed = input.inbox.list().find(item => item.recoveryId === recoveryId);
        const stored = input.inbox.getCommittedReservation(input.reservation, recoveryId);
        if (listed && stored && stored.workflow === input.workflow && stored.backend === input.backend &&
            stored.sendCount === input.sendCount && stored.sourceKey === input.sourceKey &&
            stored.inputTexts.length === input.operatorInputTexts.length &&
            stored.inputTexts.every((text, index) => text === input.operatorInputTexts[index])) {
          snapshot = listed;
          committed = true;
          recoveryLocation = 'installed';
        }
      } catch { /* Preserve indeterminate location when inspection fails. */ }
    }
  } finally {
    if (input.reservation && input.inbox && !committed) {
      try { input.inbox.release(input.reservation); }
      catch (error) {
        recordSettlementIssue(error instanceof RecoveryReleaseNotificationError
          ? 'recovery-release-notification-failed' : 'recovery-release-failed');
      }
    }
    try {
      if (interrupted) input.lifecycle.finishInterrupted(input.lease);
      else input.lifecycle[finishSendAttempt](input.lease, {
        outcome,
        ...(failureClass ? { failureClass } : {}),
      });
    } catch (error) {
      // A listener can throw only after the terminal state has been committed.
      if (input.lifecycle.state === 'in_flight') throw error;
      recordSettlementIssue('lifecycle-notification-failed');
    }
  }
  return { completed, ...(interrupted ? { interrupted: true } : {}), outcome, ...(failureClass ? { failureClass } : {}),
    ...(snapshot ? { snapshot } : {}), ...(recoveryLocation ? { recoveryLocation } : {}),
    ...(settlementIssue ? { settlementIssue } : {}),
    ...(additionalSettlementIssues.length ? { additionalSettlementIssues } : {}) };
}

/**
 * Owns the single in-flight conductor operation and its post-failure gate.
 * Workflow queues keep their selectors and settle their own event types.
 */
export class ConductorDispatchLifecycle<T extends BoundaryRoot & BoundaryCompatible<T>> {
  private sequence = 0;
  // Payload remains on the caller's lease; only attempt identity is retained here.
  private coreState: ConductorCoreState = createConductorCoreState();
  private activeToken: symbol | undefined;
  private settlingSend = false;
  private invocation: { token: symbol; agent: ConductorAgent } | undefined;
  private pendingInterrupt: { token: symbol; attemptId: string; trigger: ConductorSessionEvent } | undefined;
  // Recovery sends use immutable member copies; retain the original identity for
  // process-local bookkeeping without reading potentially mutated values.
  private readonly originalMembers = new WeakMap<ConductorSessionEvent, ConductorSessionEvent>();
  private readonly listeners = new Set<() => void>();

  get state(): ConductorDispatchState {
    return dispatchStateFromCore(this.coreState);
  }

  get agentStatus(): ConductorCoreState['agentStatus'] {
    return this.coreState.agentStatus;
  }

  get available(): boolean {
    return this.coreState.agentStatus !== 'failed';
  }

  get lastFailure(): ConductorRecoveryFailureClass | undefined {
    return this.coreState.lastFailureClass;
  }

  get canDispatch(): boolean {
    return !this.settlingSend && canDispatchConductorCore(this.coreState);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  beginSend(payload: T & BoundaryPayload<T>): ConductorDispatchLease<T> | undefined {
    assertBoundaryValue(payload);
    if (!this.canDispatch) return undefined;
    const id = this.sequence + 1;
    const attemptId = String(id);
    const token = Symbol(`conductor-send-${id}`);
    const transition = stepConductorCore(this.coreState, {
      type: 'send.requested',
      attemptId,
      id,
      payload,
    });
    if (
      !transition.effects.some(
        (effect) =>
          effect.kind === 'action' &&
          effect.action.type === 'startSend' &&
          effect.action.attemptId === attemptId,
      )
    ) {
      return undefined;
    }
    const previousState = this.coreState;
    this.sequence = id;
    // No callback or await between acceptance and transfer: the payload stays
    // on the caller lease while the core owns only the attempt control.
    this.coreState = stepConductorCore(transition.state, {
      type: 'send.transferControl', attemptId,
    }).state;
    this.activeToken = token;
    try {
      this.notify();
    } catch (error) {
      this.coreState = previousState;
      this.activeToken = undefined;
      throw error;
    }
    return {
      id,
      attemptId,
      kind: 'send',
      payload,
      token,
    };
  }

  /** Transfer a selected normal batch into the same inbox budget owner before sending. */
  beginNormalSend(payload: T, sourceKey: string, members: readonly ConductorSessionEvent[], holdClass: 'ordinary' | 'permissionStall' | 'githubConnectivity' | 'deliveryUnknown' | 'processResume', recoveryBatchId?: string): ConductorDispatchLease<T> | undefined {
    assertBoundaryValue(payload);
    assertBoundaryValue(members);
    if (!this.canDispatch) return undefined;
    const id = this.sequence + 1;
    const attemptId = String(id);
    const batchId = recoveryBatchId ?? `normal-${id}`;
    const previousAttempt = recoveryBatchId ? this.coreState.durableInbox.batches.find(batch => batch.scope === 'normal' && batch.id === batchId)?.lastAttemptId : undefined;
    const result = previousAttempt ? this.coreState.sendResults.find(fact => fact.attemptId === previousAttempt) : undefined;
    const replayNotice = result?.outcome === 'failed' ? { previousAttemptId: result.attemptId, reason: 'reconnectFailed' as const } :
      result?.outcome === 'unknown' ? { previousAttemptId: result.attemptId, reason: 'reconnectUnknown' as const } : undefined;
    if (recoveryBatchId && !replayNotice) return undefined;
    const copiedMembers = recoveryBatchId ? undefined : structuredClone(members);
    const selected = recoveryBatchId ? { state: this.coreState } : stepConductorCore(this.coreState, { type: 'inbox.normal.select', batchId,
      itemIds: members.map((_, index) => `${batchId}:${index}`), selectedMembers: copiedMembers!, sourceKey, holdClass });
    if (!selected.state.durableInbox.batches.some(batch => batch.scope === 'normal' && batch.id === batchId)) return undefined;
    const started = stepConductorCore(selected.state, { type: 'inbox.batch.start', scope: 'normal', batchId, leaseId: id,
      attemptId, reason: recoveryBatchId ? 'reconnectRecovery' : 'initial' });
    if (started.state.lease?.kind !== 'send' || started.state.lease.purpose !== 'normalBatch') return undefined;
    const previous = this.coreState;
    const token = Symbol(`conductor-send-${id}`);
    this.coreState = stepConductorCore(started.state, { type: 'send.transferControl', attemptId }).state;
    this.sequence = id;
    this.activeToken = token;
    if (copiedMembers) copiedMembers.forEach((member, index) => this.originalMembers.set(member, members[index]!));
    try { this.notify(); } catch (error) { this.coreState = previous; this.activeToken = undefined; throw error; }
    return { id, attemptId, kind: 'send', payload, token, ...(replayNotice ? { replayNotice } : {}) };
  }

  /** Original identity of an owned recovery copy, for local receipt bookkeeping only. */
  originalMember(member: ConductorSessionEvent): ConductorSessionEvent | undefined {
    return this.originalMembers.get(member);
  }

  normalSendCorrelation(lease: ConductorDispatchLease<T>): { batchId: string; attemptId: string; generation: number } | undefined {
    this.assertActiveLease(lease, 'send');
    const active = this.coreState.lease;
    if (active?.kind !== 'send' || active.purpose !== 'normalBatch' || !active.batchId) return undefined;
    const batch = this.coreState.durableInbox.batches.find(item => item.scope === 'normal' && item.id === active.batchId);
    return batch?.sendAttempt ? { batchId: active.batchId, attemptId: lease.attemptId, generation: batch.sendAttempt.generation } : undefined;
  }

  automaticReconnectSucceeded(correlation: { batchId: string; attemptId: string; generation: number }): void {
    this.applyCoreEvent({ type: 'inbox.reconnect.success', batch: { scope: 'normal', id: correlation.batchId },
      attemptId: correlation.attemptId, generation: correlation.generation });
    this.notify();
  }

  normalRecovery(eligible?: (members: readonly ConductorSessionEvent[]) => boolean): { batchId: string; sourceKey: string; members: readonly ConductorSessionEvent[]; holdClass: string } | undefined {
    for (const batch of this.coreState.durableInbox.batches) {
      if (batch.scope !== 'normal' || batch.status !== 'deliveryUnknown' || !batch.restartRecoveryAvailable ||
          !batch.sourceKey || !Array.isArray(batch.selectedMembers)) continue;
      const members = batch.selectedMembers as unknown as readonly ConductorSessionEvent[];
      if (eligible && !eligible(members)) continue;
      return { batchId: batch.id, sourceKey: batch.sourceKey, members, holdClass: batch.holdClass };
    }
    return undefined;
  }

  /** Metadata only; the owning batch and its input remain untouched. */
  normalOwnedBatchSummaries(): Array<{ batchId: string; status: string; operatorInputCount: number }> {
    return this.coreState.durableInbox.batches.flatMap(batch => {
      if (batch.scope !== 'normal' || !Array.isArray(batch.selectedMembers)) return [];
      const members = batch.selectedMembers as unknown as readonly ConductorSessionEvent[];
      return [{ batchId: batch.id, status: batch.status, operatorInputCount: members.filter(member => member.type === 'operator.message').length }];
    });
  }

  /** Inspect the owning batch without changing its recovery eligibility or identity. */
  inspectNormalBatch(batchId: string, attemptId: string): RetainedNormalBatch | undefined {
    const batch = this.coreState.durableInbox.batches.find(item =>
      item.scope === 'normal' && item.id === batchId && item.lastAttemptId === attemptId);
    if (!batch || !batch.sourceKey || !Array.isArray(batch.selectedMembers)) return undefined;
    const members = batch.selectedMembers as unknown as readonly ConductorSessionEvent[];
    return {
      batchId: batch.id, attemptId, sourceKey: batch.sourceKey,
      itemIds: [...batch.itemIds], eventTypes: members.map(member => member.type),
      operatorInputTexts: members.flatMap(member => member.type === 'operator.message' ? [member.operatorInput ?? member.text] : []),
    };
  }

  beginReconnect(): ConductorReconnectLease | undefined {
    if (this.settlingSend || this.coreState.lease !== undefined) return undefined;
    const id = this.sequence + 1;
    const attemptId = String(id);
    const token = Symbol(`conductor-reconnect-${id}`);
    const candidates = this.coreState.durableInbox.batches.filter(batch =>
      (batch.status === 'deliveryUnknown' || batch.status === 'retryExhausted') && batch.lastAttemptId !== undefined);
    const candidate = candidates.length === 1 ? candidates[0] : undefined;
    const key = candidate ? { scope: candidate.scope, id: candidate.id } : undefined;
    const target = candidate && key ? { batch: key, attemptId: candidate.lastAttemptId!, generation: ledgerGet(this.coreState.durableInbox.generations, key) } : undefined;
    const transition = stepConductorCore(this.coreState, {
      type: 'reconnect.requested',
      attemptId,
      id,
      ...(target ? { target } : {}),
    });
    if (
      !transition.effects.some(
        (effect) =>
          effect.kind === 'action' &&
          effect.action.type === 'startReconnect' &&
          effect.action.attemptId === attemptId,
      )
    ) {
      return undefined;
    }
    this.sequence = id;
    this.coreState = transition.state;
    this.activeToken = token;
    this.notify();
    return { id, attemptId, kind: 'reconnect', token };
  }

  settleSend(
    lease: ConductorDispatchLease<T>,
    outcome: SendAttemptOutcome,
  ): void {
    this[claimSendAttempt](lease);
    this[finishSendAttempt](lease, outcome);
  }

  /** Scope the actual send call, excluding helper close/resume. */
  trackSendInvocation(lease: ConductorDispatchLease<T>, agent: ConductorAgent): () => void {
    this.assertActiveLease(lease, 'send');
    const invocation = { token: lease.token, agent };
    this.invocation = invocation;
    return () => { if (this.invocation === invocation) this.invocation = undefined; };
  }

  /** Record the target at interrupt application, not at queue arrival. */
  requestInterrupt(trigger: ConductorSessionEvent, onFailure: (error: unknown) => void): 'not-running' | 'unsupported' | 'pending' | 'started' {
    const invocation = this.invocation;
    const lease = this.coreState.lease;
    if (!invocation || lease?.kind !== 'send' || this.activeToken !== invocation.token || this.settlingSend) return 'not-running';
    if (this.pendingInterrupt) return 'pending';
    const cancel = invocation.agent.cancel;
    if (!cancel) return 'unsupported';
    this.pendingInterrupt = { token: invocation.token, attemptId: lease.attemptId, trigger };
    const failed = (error: unknown) => {
      try { onFailure(error); } catch { /* warning is observational */ }
    };
    try { void Promise.resolve(cancel.call(invocation.agent)).catch(failed); }
    catch (error) { failed(error); }
    return 'started';
  }

  async matchesInterrupt(lease: ConductorDispatchLease<T>): Promise<boolean> {
    const pending = this.pendingInterrupt;
    return !!pending && pending.token === lease.token && pending.attemptId === lease.attemptId &&
      this.activeToken === lease.token && this.coreState.lease?.kind === 'send' &&
      this.coreState.lease.attemptId === lease.attemptId;
  }

  finishInterrupted(lease: ConductorDispatchLease<T>): void {
    this.assertActiveLease(lease, 'send');
    if (!this.settlingSend) throw new Error('Conductor send settlement was not claimed.');
    const active = this.coreState.lease;
    if (active?.kind !== 'send' || active.purpose !== 'normalBatch' || !active.batchId) throw new Error('No matching normal batch.');
    const batch = this.coreState.durableInbox.batches.find(item => item.scope === 'normal' && item.id === active.batchId);
    const generation = batch?.sendAttempt?.generation;
    if (generation === undefined) throw new Error('No matching batch generation.');
    const transition = stepConductorCore(this.coreState, { type: 'inbox.interrupt.confirmed', batch: { scope: 'normal', id: active.batchId }, attemptId: lease.attemptId, generation });
    if (transition.state === this.coreState) throw new Error('Interrupt was not accepted by the batch owner.');
    this.coreState = transition.state;
    this.activeToken = undefined;
    this.invocation = undefined;
    this.pendingInterrupt = undefined;
    this.settlingSend = false;
    this.notify();
  }

  /** Charge the matching batch once invocation is not known to be rejected. */
  markBatchInvoked(lease: ConductorDispatchLease<T>): void {
    this.assertActiveLease(lease, 'send');
    if (this.coreState.lease?.kind === 'send' && this.coreState.lease.purpose === 'normalBatch')
      this.applyCoreEvent({ type: 'inbox.send.invoked', attemptId: lease.attemptId });
  }

  /** Record provider invocation after the caller's final pre-send checks. */
  markSendStarted(lease: ConductorDispatchLease<T>, sourceKey: string, events: readonly ConductorSessionEvent[]): void {
    this.assertActiveLease(lease, 'send');
    this.applyCoreEvent({ type: 'send.started', attemptId: lease.attemptId, sourceKey, events });
  }

  /** Return the local operator marker; no notification or external receipt is emitted. */
  markOperatorSendStarted(lease: ConductorDispatchLease<T>, input: OperatorStartData): OperatorStartEffect {
    this.assertActiveLease(lease, 'send');
    assertBoundaryValue(input as unknown);
    const transition = stepConductorCore(this.coreState, {
      ...input, type: 'operator.send.started', attemptId: lease.attemptId,
    });
    const effect = transition.effects[0];
    if (transition.effects.length !== 1 || effect?.kind !== 'observation' ||
        effect.observation.type !== 'operator.send.startMarker') {
      throw new Error('Operator send start did not produce its marker.');
    }
    const result: OperatorStartEffect = { kind: 'observation', observation: effect.observation };
    this.coreState = transition.state;
    return result;
  }

  /** Only for a matching attempt whose actual send was not started. */
  abortUnsent(lease: ConductorDispatchLease<T>): void {
    this[claimSendAttempt](lease);
    try {
      this.applyCoreEvent({ type: 'send.abortUnsent', attemptId: lease.attemptId });
      this.activeToken = undefined;
      this.invocation = undefined;
      this.pendingInterrupt = undefined;
      this.notify();
    } finally { this.settlingSend = false; }
  }

  [claimSendAttempt](lease: ConductorDispatchLease<T>): void {
    this.assertActiveLease(lease, 'send');
    if (this.settlingSend) throw new Error('Conductor send settlement is already in progress.');
    this.settlingSend = true;
  }

  [finishSendAttempt](lease: ConductorDispatchLease<T>, outcome: SendAttemptOutcome): void {
    if (!this.settlingSend) throw new Error('Conductor send settlement was not claimed.');
    try { this.finishSend(lease, outcome); }
    finally { this.settlingSend = false; }
  }

  private finishSend(lease: ConductorDispatchLease<T>, outcome: SendAttemptOutcome): void {
    this.assertActiveLease(lease, 'send');
    assertSendAttemptOutcome(outcome);
    this.applyCoreEvent({ type: 'send.result', attemptId: lease.attemptId, ...outcome });
    this.activeToken = undefined;
    this.invocation = undefined;
    this.pendingInterrupt = undefined;
    this.notify();
  }

  settleReconnect(
    lease: ConductorReconnectLease,
    succeeded: boolean,
  ): void {
    this.assertActiveLease(lease, 'reconnect');
    this.applyCoreEvent({
      type: 'reconnect.result',
      attemptId: lease.attemptId,
      succeeded,
    });
    this.activeToken = undefined;
    this.notify();
  }

  wake(): void {
    this.notify();
  }

  private assertActiveLease(
    lease: {
      token: symbol;
      id: number;
      attemptId: string;
      kind: 'send' | 'reconnect';
    },
    kind: 'send' | 'reconnect',
  ): void {
    const activeLease = this.coreState.lease;
    if (
      this.activeToken !== lease.token ||
      activeLease === undefined ||
      activeLease.id !== lease.id ||
      activeLease.attemptId !== lease.attemptId ||
      activeLease.kind !== kind ||
      lease.kind !== kind
    ) {
      throw new Error(`Cannot settle inactive conductor ${kind} lease.`);
    }
  }

  private applyCoreEvent(
    event: Parameters<typeof stepConductorCore>[1],
  ): void {
    this.coreState = stepConductorCore(this.coreState, event).state;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}
