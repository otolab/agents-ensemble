import type { ConductorSendResult } from './conductor-agent.js';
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
  CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT,
} from './conductor-recovery-inbox.js';
import {
  canDispatchConductorCore,
  createConductorCoreState,
  dispatchStateFromCore,
  isConductorDispatchCompletedCore,
  stepConductorCore,
  type ConductorCoreState,
  type OperatorStartData,
  type OperatorStartEffect,
} from './transition-core/index.js';

export type ConductorDispatchState =
  | 'ready'
  | 'in_flight'
  | 'reconnecting'
  | 'unavailable'
  | 'attention';

export interface ConductorDispatchLease<T extends BoundaryRoot & BoundaryCompatible<T>> {
  readonly id: number;
  readonly attemptId: string;
  readonly kind: 'send';
  readonly payload: T;
  readonly token: symbol;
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
  /** A workflow-specific retry can keep its existing settlement contract. */
  requiresConfirmation?: boolean;
  failureClass?: ConductorRecoveryFailureClass;
  /** A rejected send closes the handle until an explicit reconnect. */
  agentAvailable?: boolean;
}

export interface SettleConductorDispatchResult {
  completed: boolean;
  failureClass?: ConductorRecoveryFailureClass;
  snapshot?: ConductorRecoverySnapshotSummary;
  /** Cleanup/notification failed; caller must report and stop after any success ack. */
  settlementIssue?: 'recovery-commit-failed' | 'recovery-release-failed' | 'lifecycle-notification-failed';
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
  const completed = isConductorDispatchCompletedCore(
    input.result.status,
    input.workflow,
  );
  const failureClass = completed ? undefined : classifyConductorRecoveryFailure(input.result);
  if ((input.agentAvailable !== undefined && typeof input.agentAvailable !== 'boolean') ||
      (input.requiresConfirmation !== undefined && typeof input.requiresConfirmation !== 'boolean')) {
    throw new TypeError('Invalid conductor send control outcome.');
  }
  // Claim before touching reservations; listener reentrancy and stale callbacks cannot
  // release or commit another attempt's data.
  input.lifecycle[claimSendAttempt](input.lease);
  let snapshot: ConductorRecoverySnapshotSummary | undefined;
  let settlementIssue: SettleConductorDispatchResult['settlementIssue'];
  let committed = false;
  const recoveryId = `conductor-recovery-${input.lease.attemptId}`;
  try {
    if (!completed && input.captureFailure !== false && input.operatorInputTexts.length > 0) {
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
      snapshot = input.inbox.commit(input.reservation, metadata, input.operatorInputTexts);
      if (!snapshot) throw new Error('Recovery input could not be committed.');
      committed = true;
    }
  } catch {
    settlementIssue = 'recovery-commit-failed';
    // A listener can throw *after* commit installed the snapshot. Never re-commit.
    try {
      snapshot = input.inbox?.list().find(item => item.recoveryId === recoveryId);
      committed = snapshot !== undefined;
    } catch { /* The location remains uncertain and must be reported. */ }
  } finally {
    if (input.reservation && input.inbox && !committed) {
      try { input.inbox.release(input.reservation); }
      catch { settlementIssue ??= 'recovery-release-failed'; }
    }
    try {
      input.lifecycle[finishSendAttempt](input.lease, {
        completed,
        ...(failureClass ? { failureClass } : {}),
        ...(input.agentAvailable !== undefined ? { agentAvailable: input.agentAvailable } : {}),
        ...(settlementIssue && !completed ? { requiresConfirmation: true } :
          input.requiresConfirmation !== undefined ? { requiresConfirmation: input.requiresConfirmation } : {}),
      });
    } catch (error) {
      // A listener can throw only after the terminal state has been committed.
      if (input.lifecycle.state === 'in_flight') throw error;
      settlementIssue ??= 'lifecycle-notification-failed';
    }
  }
  return { completed, ...(failureClass ? { failureClass } : {}),
    ...(snapshot ? { snapshot } : {}), ...(settlementIssue ? { settlementIssue } : {}) };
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
  private readonly listeners = new Set<() => void>();

  get state(): ConductorDispatchState {
    return dispatchStateFromCore(this.coreState);
  }

  get available(): boolean {
    return this.coreState.agentAvailable;
  }

  get confirmationRequired(): boolean {
    return this.coreState.attentionAttemptId !== undefined;
  }

  get pendingAttemptId(): string | undefined {
    return this.coreState.attentionAttemptId;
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

  beginReconnect(): ConductorReconnectLease | undefined {
    if (this.settlingSend || this.coreState.lease !== undefined) return undefined;
    const id = this.sequence + 1;
    const attemptId = String(id);
    const token = Symbol(`conductor-reconnect-${id}`);
    const transition = stepConductorCore(this.coreState, {
      type: 'reconnect.requested',
      attemptId,
      id,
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
    outcome: {
      completed: boolean;
      failureClass?: ConductorRecoveryFailureClass;
      /** Omit to preserve availability reported by an automatic reconnect. */
      agentAvailable?: boolean;
      /** Report-only retries keep their existing workflow-specific contract. */
      requiresConfirmation?: boolean;
    },
  ): void {
    this[claimSendAttempt](lease);
    this[finishSendAttempt](lease, outcome);
  }

  /** Gate dispatch when a selected input is rejected before a lease exists. */
  markUnleasedUnsentAttention(): void {
    if (!this.canDispatch || this.coreState.lease !== undefined) throw new Error('Cannot mark unsent attention during another operation.');
    const attemptId = String(++this.sequence);
    const state = { ...this.coreState, attentionAttemptId: attemptId };
    assertBoundaryValue(state);
    this.coreState = state;
    this.notify();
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

  setAgentAvailable(available: boolean): void {
    const previousState = this.coreState;
    this.applyCoreEvent({ type: 'agent.availability', available });
    if (this.coreState === previousState) return;
    this.notify();
  }

  /** Explicit operator confirmation releases the later-dispatch gate. */
  confirmRecovery(expectedAttemptId?: string): boolean {
    if (this.settlingSend || this.coreState.lease?.kind === 'send') return false;
    const previousState = this.coreState;
    this.applyCoreEvent({
      type: 'recovery.confirm',
      ...(expectedAttemptId !== undefined ? { expectedAttemptId } : {}),
    });
    if (this.coreState === previousState) return false;
    this.notify();
    return true;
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
