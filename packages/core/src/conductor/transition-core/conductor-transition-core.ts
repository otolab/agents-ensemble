import type { ConductorRecoveryFailureClass } from '../conductor-recovery-inbox.js';
import {
  createConductorInboxCoreState,
  stepConductorInboxCore,
  ledgerGet,
} from './conductor-inbox-transition-core.js';
import type {
  ConductorInboxCoreAction,
  ConductorInboxCoreEvent,
  ConductorInboxCoreObservation,
  ConductorInboxCoreState,
} from './conductor-inbox-transition-core.js';
import { CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT } from '../conductor-recovery-constants.js';
import type { ConductorSessionEvent as SessionEvent } from '../session/conductor-session-event.js';
import { assertBoundaryValue, type BoundaryValue } from './boundary-value.js';

export const DEFAULT_DISPATCH_HOLD_REMINDER_MS = 1_800_000;

type ConductorCoreInboxSendResult = Extract<
  ConductorInboxCoreEvent,
  { readonly type: 'inbox.send.result' }
> & {
  /** Shared lifecycle projection; the inbox reducer itself ignores these. */
  readonly failureClass?: ConductorRecoveryFailureClass;
};

type ConductorCoreInboxEvent =
  | Exclude<ConductorInboxCoreEvent, { readonly type: 'inbox.send.result' }>
  | ConductorCoreInboxSendResult;

export type ConductorCoreLease =
  | {
      readonly kind: 'send';
      readonly attemptId: string;
      readonly id?: number;
      /** Durable inbox sends share the same single-send lease. */
      readonly purpose?: 'durableInbox' | 'normalBatch';
      readonly batchId?: string;
      /** Payload kept unchanged by the lease until its matching result. */
      readonly payload: BoundaryValue;
    }
  | {
      /** The caller owns the payload after the synchronous transfer. */
      readonly kind: 'send';
      readonly attemptId: string;
      readonly id: number;
      readonly controlOnly: true;
      readonly purpose?: 'normalBatch';
      readonly batchId?: string;
      readonly payload?: never;
    }
  | {
      readonly kind: 'reconnect';
      readonly attemptId: string;
      readonly id: number;
      readonly target?: { readonly batch: { readonly scope: 'normal' | 'durable'; readonly id: string }; readonly attemptId: string; readonly generation: number };
    };

export interface ConductorCoreDispatchBatchState {
  readonly lastDispatchedSourceKey?: string;
  readonly continuationConsumed?: boolean;
}

export type ConductorAgentStatus = 'succeeded' | 'failed' | 'unknown';
export type ConductorSendOutcome = 'completed' | 'failed' | 'unknown';

export interface ConductorCoreState {
  readonly lease?: ConductorCoreLease;
  /** Last accepted send/reconnect result, not proof of provider receipt. */
  readonly agentStatus: ConductorAgentStatus;
  readonly lastFailureClass?: ConductorRecoveryFailureClass;
  /** Accepted send results supply reconnect replay reasons; no result is inferred. */
  readonly sendResults: readonly { readonly attemptId: string; readonly outcome: ConductorSendOutcome }[];
  readonly issueLoop?: IssueLoopStopInput;
  readonly queue: readonly SessionEvent[];
  readonly shutdownMode?: 'close' | 'exit' | 'signal';
  /** Execution layer observed the post-drain shutdown signal, cause unknown. */
  readonly executionShutdownObserved?: boolean;
  readonly sendStartedAttemptId?: string;
  readonly dispatchHold: boolean;
  /** Latest clock sample supplied through `tick`; the reducer never reads a clock. */
  readonly currentTime?: number;
  /** Configured reminder interval, supplied as reducer state. */
  readonly dispatchHoldReminderIntervalMs: number;
  readonly nextDispatchHoldReminderAt?: number;
  readonly heldEvents: readonly SessionEvent[];
  readonly dispatchBatchState: ConductorCoreDispatchBatchState;
  readonly autonomousTurns: number;
  /** ADR 0088 To-Be projection; the current process-local queue remains separate. */
  readonly durableInbox: ConductorInboxCoreState;
  readonly continueAfterIssueLoopStop: boolean;
  readonly workerInboxDrained: boolean;
  readonly postLoopWaiting: boolean;
  /** 非同期 inbox drain 前に得た idle operator message 適格性。 */
  readonly idleOperatorMessageReady?: boolean;
  /** idle stop check 開始時点で queue が空だったか。drain 後の再判定に使う。 */
  readonly idleStopCheckQueueEmpty?: boolean;
  readonly cursorBootstrap: CursorBootstrapProjection;
}

export interface CursorBootstrapProjection {
  readonly backend: 'cursor' | 'other';
  readonly status?: 'unknown' | 'saving' | 'complete' | 'incomplete';
  readonly persistedComplete?: boolean;
  readonly skipInitialSend: boolean;
  readonly completedThisDriver: boolean;
}

/** Operator batch occurrences, not globally stable or durable event IDs. */
export type OperatorStartMember =
  | { readonly kind: 'user'; readonly position: number }
  | { readonly kind: 'report'; readonly position: number; readonly conductorAgentId: string; readonly reportId?: string };

export interface OperatorStartData {
  readonly domain: 'operator-agent';
  readonly sourceKey: string;
  readonly members: readonly OperatorStartMember[];
}

/** Local pre-invocation marker; it is not an external delivery receipt. */
export type OperatorStartObservation = OperatorStartData & {
  readonly type: 'operator.send.startMarker';
  readonly attemptId: string;
};
export type OperatorStartEffect = { readonly kind: 'observation'; readonly observation: OperatorStartObservation };

export type ConductorCoreObservation =
  | OperatorStartObservation
  | ConductorInboxCoreObservation
  | { type: 'accepted'; event: SessionEvent; stored: boolean }
  | {
      type: 'scheduled';
      sourceKey: string;
      events: readonly SessionEvent[];
    }
  | {
      type: 'dispatched';
      attemptId: string;
      sourceKey: string;
      events: readonly SessionEvent[];
    }
  | {
      type: 'send.result';
      attemptId: string;
      completed: boolean;
      outcome: ConductorSendOutcome;
      failureClass?: ConductorRecoveryFailureClass;
    }
  | { type: 'reconnect.result'; attemptId: string; succeeded: boolean };

export type ConductorCoreAction =
  | ConductorInboxCoreAction
  /** The reducer forwards this payload unchanged. */
  | { type: 'startSend'; attemptId: string; payload: BoundaryValue }
  | { type: 'startReconnect'; attemptId: string }
  /** Stop at an execution-layer safe point; this does not revoke a lease. */
  | { type: 'stopExecution' }
  | { type: 'dispatchSelection'; result?: SelectDispatchBatchResult }
  | { type: 'dispatchGate'; allowed: boolean }
  | {
      type: 'issueLoopStop';
      shouldStop: boolean;
      stopReason: IssueLoopStopReason;
    }
  | {
      type: 'issueLoopDecision';
      decision: 'stop' | 'continue' | 'drainWorkerInbox';
      stopReason: IssueLoopStopReason;
      notifyIssueLoopStop?: boolean;
      idleOperatorMessageReady?: boolean;
      idleStopCheckQueueEmpty?: boolean;
    }
  | { type: 'idleOperatorMessageGate'; allowed: boolean }
  | {
      type: 'cursorBootstrapDecision';
      needsDecision: boolean;
      pending: boolean;
    }
  | {
      type: 'dispatchHoldChanged';
      status: 'enabled' | 'updated' | 'released';
      hold: boolean;
      heldEventCount: number;
      flushedEventCount?: number;
    }
  | {
      type: 'dispatchHoldReminder';
      heldEventCount: number;
      reminderIntervalMs: number;
    }
  | { type: 'turnsUpdated'; autonomousTurns: number };

export type ConductorCoreEffect =
  | { kind: 'action'; action: ConductorCoreAction }
  | { kind: 'observation'; observation: ConductorCoreObservation };

export interface ConductorCoreTransition {
  state: ConductorCoreState;
  effects: readonly ConductorCoreEffect[];
}

export interface DispatchBatch {
  events: SessionEvent[];
  sourceKey: string;
}

export interface SelectDispatchBatchResult {
  batch: DispatchBatch;
  remainingQueue: SessionEvent[];
  /** The selected events are owned by the dispatch hold buffer. */
  fromHeldEvents?: boolean;
}

export interface SelectDispatchBatchInput {
  queue: readonly SessionEvent[];
  state: ConductorCoreDispatchBatchState;
  autonomousTurns: number;
  maxTurns: number;
  allowIdleOperatorMessages?: boolean;
  maxOperatorInputBytes?: number;
}

export type DispatchScheduleOptions = Omit<
  SelectDispatchBatchInput,
  'queue' | 'state' | 'autonomousTurns'
>;

export interface IssueLoopStopInput {
  autonomousTurns: number;
  maxTurns: number;
  lastStatus: string;
  dispatchesThisTurn: number;
  runningWorkers?: number;
  pendingPermissions?: number;
  openQuestions?: number;
  continueOnConductorError?: boolean;
  stopOnUnansweredInput?: boolean;
}

export type IssueLoopStopReason =
  | 'completed'
  | 'error'
  | 'cancelled'
  | 'max_turns'
  | 'interrupted';

export type ConductorCoreEvent =
  | { type: 'queue.arrival'; event: SessionEvent; waiterMatched: boolean }
  | { type: 'queue.remove'; events: readonly SessionEvent[] }
  | { type: 'tick'; time: number; heldEventCount?: number }
  | { type: 'session.shutdown'; mode: 'close' | 'exit' | 'signal' }
  | { type: 'session.executionShutdownObserved' }
  | { type: 'dispatch.schedule'; input: DispatchScheduleOptions }
  | {
      type: 'send.requested';
      attemptId: string;
      id: number;
      /** Input copied unchanged into the send lease and `startSend` action. */
      payload: BoundaryValue;
    }
  | { type: 'send.transferControl'; attemptId: string }
  | { type: 'send.abortUnsent'; attemptId: string }
  | {
      type: 'send.started';
      attemptId: string;
      sourceKey: string;
      events: readonly SessionEvent[];
    }
  | (OperatorStartData & { type: 'operator.send.started'; attemptId: string })
  | {
      type: 'send.result';
      attemptId: string;
      outcome: ConductorSendOutcome;
      failureClass?: ConductorRecoveryFailureClass;
    }
  | { type: 'reconnect.requested'; attemptId: string; id: number;
      target?: { batch: { scope: 'normal' | 'durable'; id: string }; attemptId: string; generation: number } }
  | { type: 'reconnect.result'; attemptId: string; succeeded: boolean }
  | { type: 'agent.availability'; available: boolean }
  | { type: 'dispatchHold.set'; enabled: boolean }
  | { type: 'dispatchHold.buffer'; queue: readonly SessionEvent[] }
  | { type: 'dispatchHold.remove'; events: readonly SessionEvent[] }
  | {
      type: 'permissions.prune';
      queue: readonly SessionEvent[];
      pendingPermissionIds: readonly string[];
    }
  | { type: 'dispatch.continuationConsumed'; selected: SelectDispatchBatchResult }
  | { type: 'dispatch.batchSettled'; sourceKey: string }
  | {
      type: 'dispatch.turnsAfterSend';
      event: SessionEvent;
    }
  | { type: 'dispatch.turnsAfterBatch'; events: readonly SessionEvent[] }
  | {
      type: 'dispatch.canSend';
      event: SessionEvent;
      maxTurns: number;
    }
  | { type: 'dispatch.idleOperatorMessageGate' }
  | { type: 'cursorBootstrap.status'; status?: CursorBootstrapProjection['status'] }
  | { type: 'cursorBootstrap.check' }
  | {
      type: 'cursorBootstrap.dispatchResult';
      status: string;
      bootstrapIncluded: boolean;
    }
  | { type: 'issueLoop.stopCheck' }
  | {
      type: 'issueLoop.driverStopCheck';
      phase?: 'afterSend' | 'idle';
    }
  | ConductorCoreInboxEvent;

const EMPTY_EFFECTS: readonly ConductorCoreEffect[] = [];

const STATIC_SOURCE_PRIORITY: Record<string, number> = {
  permission: 0,
  'operator.reconnect': 0,
  'worker.failed': 1,
  'worker.session.recovered': 1,
  'worker.completed': 2,
  github: 3,
  'permission.stall': 4,
  'github.recovered': 5,
  'conductor.recovery.report': 0,
};

export function createConductorCoreState(
  initial: Partial<ConductorCoreState> = {},
): ConductorCoreState {
  return {
    agentStatus: 'unknown',
    sendResults: [],
    queue: [],
    dispatchHold: false,
    dispatchHoldReminderIntervalMs: DEFAULT_DISPATCH_HOLD_REMINDER_MS,
    heldEvents: [],
    dispatchBatchState: {},
    autonomousTurns: 0,
    durableInbox: createConductorInboxCoreState(),
    continueAfterIssueLoopStop: false,
    workerInboxDrained: false,
    postLoopWaiting: false,
    cursorBootstrap: {
      backend: 'other',
      skipInitialSend: false,
      completedThisDriver: false,
    },
    ...initial,
  };
}

/**
 * Pure conductor lifecycle and dispatch transition.
 *
 * SessionEvent object references identify items only within the current
 * process. They are not stable or persistent event IDs.
 */
export function stepConductorCore(
  state: ConductorCoreState,
  event: ConductorCoreEvent,
): ConductorCoreTransition {
  switch (event.type) {
    case 'tick': {
      if (event.heldEventCount !== undefined &&
          (!Number.isSafeInteger(event.heldEventCount) || event.heldEventCount < 0)) {
        throw new TypeError('Invalid dispatch hold reminder count.');
      }
      const currentTime = event.time;
      if (!state.dispatchHold) {
        return {
          state: {
            ...state,
            currentTime,
            nextDispatchHoldReminderAt: undefined,
          },
          effects: EMPTY_EFFECTS,
        };
      }

      const reminderAt = state.nextDispatchHoldReminderAt;
      if (reminderAt === undefined) {
        return {
          state: {
            ...state,
            currentTime,
            nextDispatchHoldReminderAt:
              currentTime + state.dispatchHoldReminderIntervalMs,
          },
          effects: EMPTY_EFFECTS,
        };
      }
      if (currentTime < reminderAt) {
        return {
          state: { ...state, currentTime },
          effects: EMPTY_EFFECTS,
        };
      }

      return {
        state: {
          ...state,
          currentTime,
          nextDispatchHoldReminderAt:
            currentTime + state.dispatchHoldReminderIntervalMs,
        },
        effects: [
          action({
            type: 'dispatchHoldReminder',
            heldEventCount: event.heldEventCount ?? state.heldEvents.length,
            reminderIntervalMs: state.dispatchHoldReminderIntervalMs,
          }),
        ],
      };
    }
    case 'queue.arrival': {
      const queue = event.waiterMatched
        ? state.queue
        : [...state.queue, event.event];
      return {
        state: { ...state, queue },
        effects: [
          observation({
            type: 'accepted',
            event: event.event,
            stored: !event.waiterMatched,
          }),
        ],
      };
    }
    case 'queue.remove': {
      const selected = new Set(event.events);
      const queue = state.queue.filter((item) => !selected.has(item));
      return queue.length === state.queue.length
        ? { state, effects: EMPTY_EFFECTS }
        : { state: { ...state, queue }, effects: EMPTY_EFFECTS };
    }
    case 'session.shutdown': {
      // Shutdown prevents new work; it does not revoke an already issued send.
      return {
        state: {
          ...state,
          shutdownMode: state.shutdownMode ?? event.mode,
        },
        effects: EMPTY_EFFECTS,
      };
    }
    case 'session.executionShutdownObserved':
      return {
        state: { ...state, executionShutdownObserved: true },
        effects: [action({ type: 'stopExecution' })],
      };
    case 'dispatch.schedule': {
      if (
        isConductorShutdown(state) ||
        state.durableInbox.stopGates.length > 0
      ) {
        return {
          state,
          effects: [action({ type: 'dispatchSelection' })],
        };
      }
      const result = selectConductorDispatchBatchCore(state, event.input);
      const effects: ConductorCoreEffect[] = [
        action({ type: 'dispatchSelection', ...(result ? { result } : {}) }),
      ];
      if (result) {
        effects.push(
          observation({
            type: 'scheduled',
            sourceKey: result.batch.sourceKey,
            events: result.batch.events,
          }),
        );
      }
      return { state, effects };
    }
    case 'send.requested': {
      if (!canDispatchConductorCore(state)) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: {
          ...state,
          lease: {
            kind: 'send',
            attemptId: event.attemptId,
            id: event.id,
            payload: event.payload,
          },
        },
        effects: [
          action({
            type: 'startSend',
            attemptId: event.attemptId,
            payload: event.payload,
          }),
        ],
      };
    }
    case 'send.transferControl': {
      const lease = state.lease;
      if (lease?.kind !== 'send' || lease.purpose === 'durableInbox' ||
          lease.attemptId !== event.attemptId || lease.id === undefined ||
          'controlOnly' in lease) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: { ...state, lease: { kind: 'send', id: lease.id, attemptId: lease.attemptId, controlOnly: true,
          ...(lease.purpose === 'normalBatch' ? { purpose: lease.purpose, batchId: lease.batchId } : {}) } },
        effects: EMPTY_EFFECTS,
      };
    }
    case 'send.abortUnsent': {
      if (state.lease?.kind !== 'send' || state.lease.purpose === 'durableInbox' ||
          state.lease.attemptId !== event.attemptId) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const retry = state.lease.purpose === 'normalBatch'
        ? stepConductorInboxCore(state.durableInbox, { type: 'inbox.send.preInvocationTransientFailure', attemptId: event.attemptId }, state.dispatchHold)
        : undefined;
      return { state: { ...state, ...(retry ? { durableInbox: retry.state } : {}), lease: undefined, sendStartedAttemptId: undefined }, effects: retry?.effects ?? EMPTY_EFFECTS };
    }
    case 'send.started': {
      if (
        state.lease?.kind !== 'send' ||
        state.lease.purpose === 'durableInbox' ||
        state.lease.attemptId !== event.attemptId
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: { ...state, sendStartedAttemptId: event.attemptId },
        effects: [
          observation({
            type: 'dispatched',
            attemptId: event.attemptId,
            sourceKey: event.sourceKey,
            events: event.events,
          }),
        ],
      };
    }
    case 'operator.send.started': {
      if (
        state.lease?.kind !== 'send' ||
        state.lease.purpose === 'durableInbox' ||
        state.lease.attemptId !== event.attemptId
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: { ...state, sendStartedAttemptId: event.attemptId },
        effects: [observation({
          type: 'operator.send.startMarker',
          domain: event.domain,
          attemptId: event.attemptId,
          sourceKey: event.sourceKey,
          members: event.members,
        })],
      };
    }
    case 'send.result': {
      if (
        state.lease?.kind !== 'send' ||
        state.lease.purpose === 'durableInbox' ||
        state.lease.attemptId !== event.attemptId
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const batchResult = state.lease.purpose === 'normalBatch'
        ? stepConductorInboxCore(state.durableInbox, { type: 'inbox.send.result', attemptId: event.attemptId,
            outcome: event.outcome === 'completed' ? 'finished' : 'deliveryUnknown' }, state.dispatchHold)
        : undefined;
      if (batchResult && batchResult.state === state.durableInbox) return { state, effects: EMPTY_EFFECTS };
      const nextState = applySendResultLifecycle(
        {
          ...state,
          ...(batchResult ? { durableInbox: batchResult.state } : {}),
          sendResults: [...state.sendResults, { attemptId: event.attemptId, outcome: event.outcome }],
          lease: undefined,
          sendStartedAttemptId: undefined,
        },
        event,
      );
      return {
        state: nextState,
        effects: [
          ...(batchResult?.effects ?? []),
          observation({
            type: 'send.result',
            attemptId: event.attemptId,
            completed: event.outcome === 'completed',
            outcome: event.outcome,
            ...(event.failureClass ? { failureClass: event.failureClass } : {}),
          }),
        ],
      };
    }
    case 'reconnect.requested': {
      if (isConductorShutdown(state) || state.lease !== undefined) {
        return { state, effects: EMPTY_EFFECTS };
      }
      if (event.target) {
        const batch = state.durableInbox.batches.find(item => item.scope === event.target!.batch.scope && item.id === event.target!.batch.id);
        if (!batch || batch.lastAttemptId !== event.target.attemptId ||
            (batch.status !== 'deliveryUnknown' && batch.status !== 'retryExhausted') ||
            ledgerGet(state.durableInbox.generations, event.target.batch) !== event.target.generation) return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: {
          ...state,
          lease: {
            kind: 'reconnect',
            attemptId: event.attemptId,
            id: event.id,
            ...(event.target ? { target: event.target } : {}),
          },
        },
        effects: [
          action({ type: 'startReconnect', attemptId: event.attemptId }),
        ],
      };
    }
    case 'reconnect.result': {
      if (
        state.lease?.kind !== 'reconnect' ||
        state.lease.attemptId !== event.attemptId
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const target = state.lease.target;
      let inbox = state.durableInbox;
      if (target) {
        const batch = inbox.batches.find(item => item.scope === target.batch.scope && item.id === target.batch.id);
        if (!batch || batch.lastAttemptId !== target.attemptId || ledgerGet(inbox.generations, target.batch) !== target.generation ||
            (batch.status !== 'deliveryUnknown' && batch.status !== 'retryExhausted')) return { state, effects: EMPTY_EFFECTS };
        if (event.succeeded) inbox = stepConductorInboxCore(inbox, { type: 'inbox.explicitReconnect.success', ...target }, state.dispatchHold).state;
      }
      return {
        state: {
          ...state,
          durableInbox: inbox,
          lease: undefined,
          agentStatus: event.succeeded ? 'unknown' : 'failed',
        },
        effects: [
          observation({
            type: 'reconnect.result',
            attemptId: event.attemptId,
            succeeded: event.succeeded,
          }),
        ],
      };
    }
    case 'agent.availability':
      // The legacy callback has no attempt/generation correlation. The fixed
      // lower contract does not accept it as evidence of the agent result.
      return { state, effects: EMPTY_EFFECTS };
    case 'dispatchHold.set': {
      const status = event.enabled
        ? state.dispatchHold
          ? 'updated'
          : 'enabled'
        : 'released';
      let nextDispatchHoldReminderAt: number | undefined;
      if (event.enabled) {
        if (state.dispatchHold) {
          nextDispatchHoldReminderAt = state.nextDispatchHoldReminderAt;
        } else if (state.currentTime !== undefined) {
          nextDispatchHoldReminderAt =
            state.currentTime + state.dispatchHoldReminderIntervalMs;
        }
      }
      const nextState = { ...state, dispatchHold: event.enabled };
      return {
        state: { ...nextState, nextDispatchHoldReminderAt },
        effects: [
          action({
            type: 'dispatchHoldChanged',
            status,
            hold: event.enabled,
            heldEventCount: state.heldEvents.length,
            ...(!event.enabled
              ? { flushedEventCount: state.heldEvents.length }
              : {}),
          }),
        ],
      };
    }
    case 'dispatchHold.buffer': {
      if (!state.dispatchHold) return { state, effects: EMPTY_EFFECTS };
      const held = event.queue.filter(isHoldableDispatchEvent);
      if (held.length === 0) return { state, effects: EMPTY_EFFECTS };
      const heldSet = new Set(held);
      const queue = event.queue.filter((item) => !heldSet.has(item));
      const heldEvents = [...state.heldEvents, ...held];
      return {
        state: { ...state, queue, heldEvents },
        effects: [
          action({
            type: 'dispatchHoldChanged',
            status: 'updated',
            hold: true,
            heldEventCount: heldEvents.length,
          }),
        ],
      };
    }
    case 'dispatchHold.remove': {
      const selected = new Set(event.events);
      const heldEvents = state.heldEvents.filter(
        (item) => !selected.has(item),
      );
      if (heldEvents.length === state.heldEvents.length) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: { ...state, heldEvents },
        effects: [
          action({
            type: 'dispatchHoldChanged',
            status: 'updated',
            hold: state.dispatchHold,
            heldEventCount: heldEvents.length,
          }),
        ],
      };
    }
    case 'permissions.prune': {
      const pending = new Set(event.pendingPermissionIds);
      const queue = filterActivePermissionEvents(event.queue, pending);
      const heldEvents = filterActivePermissionEvents(state.heldEvents, pending);
      const heldChanged = heldEvents.length !== state.heldEvents.length;
      const nextState =
        queue.length === event.queue.length && !heldChanged
          ? state
          : { ...state, queue, heldEvents };
      return {
        state: nextState,
        effects:
          heldChanged
            ? [
                action({
                  type: 'dispatchHoldChanged',
                  status: 'updated',
                  hold: state.dispatchHold,
                  heldEventCount: heldEvents.length,
                }),
              ]
            : EMPTY_EFFECTS,
      };
    }
    case 'dispatch.continuationConsumed':
      return {
        state: {
          ...state,
          dispatchBatchState: markContinuationConsumedCore(
            state.dispatchBatchState,
            event.selected,
          ),
        },
        effects: EMPTY_EFFECTS,
      };
    case 'dispatch.batchSettled':
      return {
        state: {
          ...state,
          dispatchBatchState: {
            lastDispatchedSourceKey: event.sourceKey,
            continuationConsumed: false,
          },
        },
        effects: EMPTY_EFFECTS,
      };
    case 'dispatch.turnsAfterBatch': {
      const autonomousTurns = autonomousTurnsAfterConductorBatchCore(
        event.events,
        state.autonomousTurns,
      );
      return {
        state: { ...state, autonomousTurns },
        effects: [action({ type: 'turnsUpdated', autonomousTurns })],
      };
    }
    case 'dispatch.turnsAfterSend': {
      const autonomousTurns = autonomousTurnsAfterConductorSendCore(
        event.event,
        state.autonomousTurns,
      );
      return {
        state: { ...state, autonomousTurns },
        effects: [action({ type: 'turnsUpdated', autonomousTurns })],
      };
    }
    case 'dispatch.canSend':
      return {
        state,
        effects: [
          action({
            type: 'dispatchGate',
            allowed: canDispatchConductorSendCore(
              event.event,
              state.autonomousTurns,
              event.maxTurns,
            ),
          }),
        ],
      };
    case 'dispatch.idleOperatorMessageGate': {
      return {
        state,
        effects: [
          action({
            type: 'idleOperatorMessageGate',
            allowed:
              !isConductorShutdown(state) &&
              canDispatchIdleOperatorMessageCore(state),
          }),
        ],
      };
    }
    case 'cursorBootstrap.status':
      return {
        state: {
          ...state,
          cursorBootstrap: {
            ...state.cursorBootstrap,
            status: event.status,
          },
        },
        effects: EMPTY_EFFECTS,
      };
    case 'cursorBootstrap.check': {
      const bootstrap = state.cursorBootstrap;
      const needsDecision =
        (bootstrap.status === 'unknown' || bootstrap.status === 'saving');
      const pending =
        bootstrap.backend === 'cursor' &&
        !bootstrap.completedThisDriver &&
        (bootstrap.status === undefined
          ? bootstrap.persistedComplete === undefined
            ? !bootstrap.skipInitialSend
            : !bootstrap.persistedComplete
          : bootstrap.status === 'incomplete');
      return {
        state,
        effects: [
          action({
            type: 'cursorBootstrapDecision',
            needsDecision,
            pending,
          }),
        ],
      };
    }
    case 'cursorBootstrap.dispatchResult':
      if (
        !event.bootstrapIncluded ||
        state.cursorBootstrap.backend !== 'cursor' ||
        !isConductorDispatchCompletedCore(event.status, 'issue')
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: {
          ...state,
          cursorBootstrap: {
            ...state.cursorBootstrap,
            completedThisDriver: true,
          },
        },
        effects: EMPTY_EFFECTS,
      };
    case 'issueLoop.stopCheck': {
      const input = state.issueLoop;
      return {
        state,
        effects: [
          action({
            type: 'issueLoopStop',
            shouldStop: input ? shouldStopIssueLoopCore(input) : false,
            stopReason: input
              ? resolveIssueLoopStopReasonCore(input)
              : 'completed',
          }),
        ],
      };
    }
    case 'issueLoop.driverStopCheck': {
      const input = state.issueLoop;
      const phase = event.phase ?? 'afterSend';
      if (!input) {
        return {
          state,
          effects: [
            action({
              type: 'issueLoopDecision',
              decision: 'continue',
              stopReason: 'completed',
            }),
          ],
        };
      }

      let stopReason = resolveIssueLoopStopReasonCore(input);
      const shouldStop = shouldStopIssueLoopCore(input);
      if (isConductorShutdown(state)) {
        return {
          state,
          effects: [
            action({
              type: 'issueLoopDecision',
              decision: 'stop',
              stopReason: 'interrupted',
            }),
          ],
        };
      }
      const idleStopCheckQueueEmpty =
        phase === 'idle'
          ? (state.idleStopCheckQueueEmpty ?? (state.queue.length === 0))
          : undefined;
      if (
        phase === 'idle' &&
        (!idleStopCheckQueueEmpty ||
          (input.runningWorkers ?? 0) !== 0 ||
          (state.heldEvents.length > 0 &&
            input.stopOnUnansweredInput !== true))
      ) {
        return {
          state: {
            ...state,
            idleStopCheckQueueEmpty,
            postLoopWaiting: false,
          },
          effects: [
            action({
              type: 'issueLoopDecision',
              decision: 'continue',
              stopReason,
            }),
          ],
        };
      }

      const holdBlocksStop =
        state.heldEvents.length > 0 &&
        input.stopOnUnansweredInput !== true &&
        input.lastStatus !== 'error' &&
        input.lastStatus !== 'send_rejected' &&
        input.lastStatus !== 'cancelled';
      if (holdBlocksStop) {
        return {
          state: { ...state, postLoopWaiting: false },
          effects: [
            action({
              type: 'issueLoopDecision',
              decision: 'continue',
              stopReason,
            }),
          ],
        };
      }
      if (!shouldStop) {
        return {
          state: { ...state, postLoopWaiting: false },
          effects: [
            action({
              type: 'issueLoopDecision',
              decision: 'continue',
              stopReason,
            }),
          ],
        };
      }

      const canHavePendingWorkerOutcome =
        input.lastStatus === 'finished' &&
        input.dispatchesThisTurn === 0 &&
        (input.pendingPermissions ?? 0) === 0 &&
        (input.openQuestions ?? 0) === 0;
      if (canHavePendingWorkerOutcome && !state.workerInboxDrained) {
        const idleOperatorMessageReady = hasIdleOperatorMessageReadyCore(
          state,
          input.maxTurns,
        );
        return {
          state: {
            ...state,
            idleOperatorMessageReady,
            ...(idleStopCheckQueueEmpty === undefined
              ? {}
              : { idleStopCheckQueueEmpty }),
          },
          effects: [
            action({
              type: 'issueLoopDecision',
              decision: 'drainWorkerInbox',
              stopReason,
              idleOperatorMessageReady,
              ...(idleStopCheckQueueEmpty === undefined
                ? {}
                : { idleStopCheckQueueEmpty }),
            }),
          ],
        };
      }
      if (
        canHavePendingWorkerOutcome &&
        (hasDispatchableWorkerOutcomeCore(state, input.maxTurns) ||
          (input.runningWorkers ?? 0) !== 0)
      ) {
        return {
          state: { ...state, postLoopWaiting: false },
          effects: [
            action({
              type: 'issueLoopDecision',
              decision: 'continue',
              stopReason,
            }),
          ],
        };
      }
      if (!state.continueAfterIssueLoopStop) {
        const deferForIdleOperatorMessage =
          input.stopOnUnansweredInput !== true &&
          (state.idleOperatorMessageReady ??
            hasIdleOperatorMessageReadyCore(state, input.maxTurns));
        return {
          state,
          effects: [
            action({
              type: 'issueLoopDecision',
              decision: deferForIdleOperatorMessage ? 'continue' : 'stop',
              stopReason,
            }),
          ],
        };
      }

      return {
        state: { ...state, postLoopWaiting: true },
        effects: [
          action({
            type: 'issueLoopDecision',
            decision: 'continue',
            stopReason,
            ...(!state.postLoopWaiting ? { notifyIssueLoopStop: true } : {}),
          }),
        ],
      };
    }
    case 'inbox.restore': {
      const transition = stepConductorInboxCore(
        state.durableInbox,
        event,
        state.dispatchHold,
      );
      return {
        state: {
          ...state,
          durableInbox: transition.state,
          dispatchHold: event.dispatchHold,
        },
        effects: transition.effects,
      };
    }
    case 'inbox.batch.select': {
      if (!canDispatchConductorCore(state)) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const transition = stepConductorInboxCore(
        state.durableInbox,
        event,
        state.dispatchHold,
      );
      return {
        state: { ...state, durableInbox: transition.state },
        effects: transition.effects,
      };
    }
    case 'inbox.batch.start': {
      const canStart =
        event.reason === 'operatorResend'
          ? !isConductorShutdown(state) &&
            state.lease === undefined &&
            state.agentStatus !== 'failed'
          : canDispatchConductorCore(state);
      if (!canStart) return { state, effects: EMPTY_EFFECTS };
      const transition = stepConductorInboxCore(
        state.durableInbox,
        event,
        state.dispatchHold,
      );
      const startEffect = transition.effects.find(
        (effect) =>
          effect.kind === 'action' &&
          effect.action.type === 'startInboxBatchSend',
      );
      if (
        !startEffect ||
        startEffect.kind !== 'action' ||
        startEffect.action.type !== 'startInboxBatchSend'
      ) {
        return { state, effects: transition.effects };
      }
      // The action is an interface rather than an index-signature object;
      // validate it before using the same object as a boundary payload.
      assertBoundaryValue(startEffect.action);
      return {
        state: {
          ...state,
          durableInbox: transition.state,
          lease: event.scope === 'normal' ? {
            kind: 'send', purpose: 'normalBatch', attemptId: event.attemptId,
            id: event.leaseId, batchId: event.batchId, payload: startEffect.action,
          } : {
            kind: 'send', purpose: 'durableInbox', attemptId: event.attemptId, payload: startEffect.action,
          },
        },
        effects: transition.effects,
      };
    }
    case 'inbox.send.invoked': {
      if (
        state.lease?.kind !== 'send' ||
        (state.lease.purpose !== 'durableInbox' && state.lease.purpose !== 'normalBatch') ||
        state.lease.attemptId !== event.attemptId
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const transition = stepConductorInboxCore(
        state.durableInbox,
        event,
        state.dispatchHold,
      );
      if (transition.state === state.durableInbox) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: {
          ...state,
          durableInbox: transition.state,
          sendStartedAttemptId: event.attemptId,
        },
        effects: transition.effects,
      };
    }
    case 'inbox.send.preInvocationTransientFailure': {
      if (
        state.lease?.kind !== 'send' ||
        state.lease.purpose !== 'durableInbox' ||
        state.lease.attemptId !== event.attemptId
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const transition = stepConductorInboxCore(
        state.durableInbox,
        event,
        state.dispatchHold,
      );
      if (transition.state === state.durableInbox) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: {
          ...state,
          durableInbox: transition.state,
          lease: undefined,
          sendStartedAttemptId: undefined,
        },
        effects: transition.effects,
      };
    }
    case 'inbox.send.result': {
      if (
        state.lease?.kind !== 'send' ||
        state.lease.purpose !== 'durableInbox' ||
        state.lease.attemptId !== event.attemptId
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const transition = stepConductorInboxCore(
        state.durableInbox,
        event,
        state.dispatchHold,
      );
      if (transition.state === state.durableInbox) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: applySendResultLifecycle(
          {
            ...state,
            durableInbox: transition.state,
            sendResults: [...state.sendResults, { attemptId: event.attemptId, outcome: (event.outcome === 'finished' ? 'completed' : event.outcome === 'operatorResendFailureConfirmed' ? 'failed' : 'unknown') as ConductorSendOutcome }],
            lease: undefined,
            sendStartedAttemptId: undefined,
          },
          {
            outcome: event.outcome === 'finished' ? 'completed' :
              event.outcome === 'operatorResendFailureConfirmed' ? 'failed' : 'unknown',
            failureClass: event.failureClass,
          },
        ),
        effects: [
          observation({
            type: 'send.result',
            attemptId: event.attemptId,
            completed: event.outcome === 'finished',
            outcome: event.outcome === 'finished' ? 'completed' :
              event.outcome === 'operatorResendFailureConfirmed' ? 'failed' : 'unknown',
            ...(event.failureClass
              ? { failureClass: event.failureClass }
              : {}),
          }),
          ...transition.effects,
        ],
      };
    }
    case 'inbox.interrupt.confirmed': {
      const lease = state.lease;
      if (lease?.kind !== 'send' || lease.attemptId !== event.attemptId ||
          (event.batch.scope === 'normal' ? lease.purpose !== 'normalBatch' || lease.batchId !== event.batch.id :
            lease.purpose !== 'durableInbox')) return { state, effects: EMPTY_EFFECTS };
      const transition = stepConductorInboxCore(state.durableInbox, event, state.dispatchHold);
      if (transition.state === state.durableInbox) return { state, effects: EMPTY_EFFECTS };
      return { state: { ...state, durableInbox: transition.state, lease: undefined, sendStartedAttemptId: undefined }, effects: transition.effects };
    }
    case 'inbox.reconnect.success': {
      if (state.lease) return { state, effects: EMPTY_EFFECTS };
      const batch = state.durableInbox.batches.find(item => item.scope === event.batch.scope && item.id === event.batch.id);
      if (!batch || batch.lastAttemptId !== event.attemptId || ledgerGet(state.durableInbox.generations, event.batch) !== event.generation)
        return { state, effects: EMPTY_EFFECTS };
      const transition = stepConductorInboxCore(state.durableInbox, event, state.dispatchHold);
      return { state: { ...state, durableInbox: transition.state, agentStatus: 'unknown' }, effects: transition.effects };
    }
    case 'inbox.explicitReconnect.success':
      // Only a matching reconnect result can reset a batch generation.
      return { state, effects: EMPTY_EFFECTS };
    case 'inbox.normal.select': {
      if (!canDispatchConductorCore(state)) return { state, effects: EMPTY_EFFECTS };
      const transition = stepConductorInboxCore(state.durableInbox, event, state.dispatchHold);
      return { state: { ...state, durableInbox: transition.state }, effects: transition.effects };
    }
    case 'inbox.accept':
    case 'inbox.accept.result':
    case 'inbox.sizePreflight.result':
    case 'inbox.deliveryAck.result':
    case 'inbox.batch.discard':
    case 'inbox.batch.discard.result': {
      const transition = stepConductorInboxCore(
        state.durableInbox,
        event,
        state.dispatchHold,
      );
      return {
        state: { ...state, durableInbox: transition.state },
        effects: transition.effects,
      };
    }
  }
}

interface SendResultLifecycleFields {
  readonly agentStatus: ConductorAgentStatus;
  readonly lastFailureClass?: ConductorRecoveryFailureClass;
}

export function applySendResultLifecycle<T extends SendResultLifecycleFields>(
  state: T,
  result: {
    readonly outcome: ConductorSendOutcome;
    readonly failureClass?: ConductorRecoveryFailureClass;
  },
): Omit<T, keyof SendResultLifecycleFields> & SendResultLifecycleFields {
  return {
    ...state,
    agentStatus: result.outcome === 'completed' ? 'succeeded' : 'failed',
    lastFailureClass: result.outcome === 'completed' ? undefined : result.failureClass,
  };
}

function isConductorShutdown(state: ConductorCoreState): boolean {
  return state.shutdownMode !== undefined || state.executionShutdownObserved === true;
}

export function canDispatchConductorCore(state: ConductorCoreState): boolean {
  return (
    !isConductorShutdown(state) &&
    state.durableInbox.stopGates.length === 0 &&
    state.lease === undefined &&
    state.agentStatus !== 'failed'
  );
}

export function dispatchStateFromCore(
  state: ConductorCoreState,
): 'ready' | 'in_flight' | 'reconnecting' | 'unavailable' {
  if (state.lease?.kind === 'send') return 'in_flight';
  if (state.lease?.kind === 'reconnect') return 'reconnecting';
  if (state.agentStatus === 'failed') return 'unavailable';
  return 'ready';
}

export function sessionEventDispatchModeCore(
  event: SessionEvent,
): 'telemetry' | 'inform' | 'trigger' {
  if ('dispatchMode' in event && event.dispatchMode) {
    return event.dispatchMode;
  }
  return 'trigger';
}

export function canTriggerConductorDispatchCore(
  mode: 'telemetry' | 'inform' | 'trigger',
): boolean {
  return mode === 'trigger';
}

export function isTriggerSessionEventCore(event: SessionEvent): boolean {
  return canTriggerConductorDispatchCore(sessionEventDispatchModeCore(event));
}

export function eventSourceKeyCore(event: SessionEvent): string {
  switch (event.type) {
    case 'operator.message':
      return 'operator';
    case 'operator.reconnect':
      return 'operator.reconnect';
    case 'permission.pending':
      return 'permission';
    case 'permission.stall':
      return 'permission.stall';
    case 'worker.completed':
      return `worker:${event.result.name}`;
    case 'worker.failed':
      return `worker:${event.failure.name}`;
    case 'worker.session.recovered':
      return `worker:${event.name}`;
    case 'github.update':
      return 'github';
    case 'harness.connectivity.recovered':
      return 'github';
    case 'conductor.recovery.report':
      return 'conductor.recovery.report';
    default: {
      const _exhaustive: never = event;
      return String(_exhaustive);
    }
  }
}

export function dispatchBatchStateAfterSendCore(
  sourceKey: string,
): ConductorCoreDispatchBatchState {
  return {
    lastDispatchedSourceKey: sourceKey,
    continuationConsumed: false,
  };
}

export function autonomousTurnsAfterConductorBatchCore(
  events: readonly SessionEvent[],
  autonomousTurns: number,
): number {
  if (
    events.every(
      (event) =>
        event.type === 'operator.reconnect' ||
        event.type === 'conductor.recovery.report',
    )
  ) {
    return autonomousTurns;
  }
  if (events.some((event) => event.type === 'operator.message')) {
    return 0;
  }
  return autonomousTurns + 1;
}

export function autonomousTurnsAfterConductorSendCore(
  event: SessionEvent,
  autonomousTurns: number,
): number {
  return event.type === 'operator.message' ? 0 : autonomousTurns + 1;
}

export function isMaxTurnsLimitedCore(maxTurns: number): boolean {
  return maxTurns > 0;
}

export function canDispatchConductorSendCore(
  event: SessionEvent,
  autonomousTurns: number,
  maxTurns: number,
): boolean {
  if (
    event.type === 'operator.message' ||
    event.type === 'operator.reconnect' ||
    event.type === 'permission.pending' ||
    event.type === 'permission.stall' ||
    event.type === 'conductor.recovery.report'
  ) {
    return true;
  }
  return !isMaxTurnsLimitedCore(maxTurns) || autonomousTurns < maxTurns;
}

export function shouldStopIssueLoopCore(input: IssueLoopStopInput): boolean {
  if (
    input.lastStatus === 'cancelled' ||
    input.lastStatus === 'send_rejected'
  ) {
    return true;
  }
  if (input.lastStatus === 'error') {
    return !input.continueOnConductorError;
  }
  if (
    input.stopOnUnansweredInput &&
    ((input.pendingPermissions ?? 0) > 0 || (input.openQuestions ?? 0) > 0)
  ) {
    return true;
  }
  if ((input.runningWorkers ?? 0) > 0) return false;
  if ((input.pendingPermissions ?? 0) > 0) return false;
  if ((input.openQuestions ?? 0) > 0) return false;
  if (input.dispatchesThisTurn === 0 && input.lastStatus === 'finished') {
    return true;
  }
  return false;
}

export function resolveIssueLoopStopReasonCore(
  input: IssueLoopStopInput,
): IssueLoopStopReason {
  if (input.lastStatus === 'cancelled') return 'cancelled';
  if (input.lastStatus === 'error' || input.lastStatus === 'send_rejected') {
    return 'error';
  }
  return 'completed';
}

export function isConductorDispatchCompletedCore(
  status: string,
  workflow: 'issue' | 'operator-agent',
): boolean {
  return (
    status === 'finished' ||
    status === 'completed' ||
    (workflow === 'issue' && status === 'running')
  );
}

export function selectDispatchBatchCore(
  input: SelectDispatchBatchInput,
): SelectDispatchBatchResult | undefined {
  const {
    queue,
    state,
    autonomousTurns,
    maxTurns,
    allowIdleOperatorMessages = true,
    maxOperatorInputBytes,
  } = input;
  const eligible = queue.filter((event) =>
    isDispatchable(
      event,
      autonomousTurns,
      maxTurns,
      allowIdleOperatorMessages,
    ),
  );
  if (eligible.length === 0) return undefined;

  const eligibleKeys = new Set(eligible.map(eventSourceKeyCore));
  let chosenKey: string;
  if (eligibleKeys.has('operator')) {
    chosenKey = 'operator';
  } else if (eligibleKeys.has('permission')) {
    chosenKey = 'permission';
  } else if (canUseWorkerContinuationCore(state, eligibleKeys)) {
    chosenKey = state.lastDispatchedSourceKey!;
  } else {
    chosenKey = pickStaticSourceKey(queue, eligible);
  }

  let batchEvents = queue.filter((event) => {
    if (eventSourceKeyCore(event) !== chosenKey) return false;
    if (
      isDispatchable(
        event,
        autonomousTurns,
        maxTurns,
        allowIdleOperatorMessages,
      )
    ) {
      return true;
    }
    return (
      sessionEventDispatchModeCore(event) === 'inform' &&
      canDispatchConductorSendCore(event, autonomousTurns, maxTurns)
    );
  });
  const operatorInputByteLimit =
    maxOperatorInputBytes ?? CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT;
  if (chosenKey === 'operator' && operatorInputByteLimit >= 0) {
    const boundedEvents: SessionEvent[] = [];
    let inputBytes = 0;
    for (const event of batchEvents) {
      if (event.type !== 'operator.message') break;
      const eventBytes = Buffer.byteLength(
        event.operatorInput ?? event.text,
        'utf8',
      );
      if (eventBytes > operatorInputByteLimit) break;
      if (
        boundedEvents.length > 0 &&
        inputBytes + eventBytes > operatorInputByteLimit
      ) {
        break;
      }
      boundedEvents.push(event);
      inputBytes += eventBytes;
    }
    batchEvents = boundedEvents;
  }
  if (batchEvents.length === 0) return undefined;
  const batchSet = new Set(batchEvents);
  return {
    batch: { events: batchEvents, sourceKey: chosenKey },
    remainingQueue: queue.filter((event) => !batchSet.has(event)),
  };
}

/**
 * Selects between the ordinary queue and a released dispatch hold.
 *
 * This preserves the Driver's established order: immediate queue sources win;
 * otherwise a dispatchable released held batch wins over the ordinary queue.
 * A held batch that is currently ineligible does not block the queue.
 */
export function selectConductorDispatchBatchCore(
  state: ConductorCoreState,
  options: DispatchScheduleOptions,
): SelectDispatchBatchResult | undefined {
  const selectedQueue = selectDispatchBatchCore({
    queue: state.queue,
    state: state.dispatchBatchState,
    autonomousTurns: state.autonomousTurns,
    ...options,
  });
  if (
    selectedQueue &&
    isImmediateDispatchSourceCore(selectedQueue.batch.sourceKey)
  ) {
    return selectedQueue;
  }

  if (!state.dispatchHold && state.heldEvents.length > 0) {
    const allHeldEventsDispatchable = state.heldEvents.every((event) =>
      canDispatchConductorSendCore(
        event,
        state.autonomousTurns,
        options.maxTurns,
      ),
    );
    const selectedHeld = allHeldEventsDispatchable
      ? undefined
      : selectDispatchBatchCore({
          queue: state.heldEvents,
          state: state.dispatchBatchState,
          autonomousTurns: state.autonomousTurns,
          maxTurns: options.maxTurns,
        });
    const heldBatch =
      selectedHeld?.batch ??
      (allHeldEventsDispatchable
        ? { events: [...state.heldEvents], sourceKey: 'dispatch-hold' }
        : undefined);
    if (heldBatch && heldBatch.events.length > 0) {
      return {
        batch: heldBatch,
        remainingQueue:
          selectedHeld?.remainingQueue ?? [...state.heldEvents].filter(
            (event) => !heldBatch.events.includes(event),
          ),
        fromHeldEvents: true,
      };
    }
  }

  return selectedQueue;
}

export function isImmediateDispatchSourceCore(sourceKey: string): boolean {
  return (
    sourceKey === 'operator' ||
    sourceKey === 'operator.reconnect' ||
    sourceKey === 'permission'
  );
}

export function markContinuationConsumedCore(
  state: ConductorCoreDispatchBatchState,
  selected: SelectDispatchBatchResult,
): ConductorCoreDispatchBatchState {
  if (
    canUseWorkerContinuationCore(
      state,
      new Set([selected.batch.sourceKey]),
    ) &&
    selected.batch.sourceKey === state.lastDispatchedSourceKey
  ) {
    return { ...state, continuationConsumed: true };
  }
  return state;
}

export function countWorkerOutcomesInBatchCore(events: readonly SessionEvent[]): {
  workerDispatches: number;
  workerFailures: number;
} {
  let workerDispatches = 0;
  let workerFailures = 0;
  for (const event of events) {
    if (event.type === 'worker.completed') workerDispatches++;
    else if (event.type === 'worker.failed') workerFailures++;
  }
  return { workerDispatches, workerFailures };
}

function action(
  value: ConductorCoreAction,
): ConductorCoreEffect {
  return { kind: 'action', action: value };
}

function observation(
  value: ConductorCoreObservation,
): ConductorCoreEffect {
  return { kind: 'observation', observation: value };
}

function hasDispatchableWorkerOutcomeCore(
  state: ConductorCoreState,
  maxTurns: number,
): boolean {
  return (
    selectDispatchBatchCore({
      queue: state.queue.filter(
        (event) =>
          event.type === 'worker.completed' || event.type === 'worker.failed',
      ),
      state: state.dispatchBatchState,
      autonomousTurns: state.autonomousTurns,
      maxTurns,
    }) !== undefined
  );
}

function canDispatchIdleOperatorMessageCore(
  state: ConductorCoreState,
): boolean {
  const maxTurns = state.issueLoop?.maxTurns ?? 0;
  if ((state.issueLoop?.runningWorkers ?? 0) > 0) return false;

  const heldWorkReady =
    !state.dispatchHold &&
    state.heldEvents.length > 0 &&
    (state.heldEvents.every((event) =>
      canDispatchConductorSendCore(
        event,
        state.autonomousTurns,
        maxTurns,
      ),
    ) ||
      selectDispatchBatchCore({
        queue: state.heldEvents,
        state: state.dispatchBatchState,
        autonomousTurns: state.autonomousTurns,
        maxTurns,
      }) !== undefined);
  const nonOperatorTriggers = state.queue.filter(
    (event) =>
      event.type !== 'operator.message' &&
      event.type !== 'operator.reconnect',
  );
  return (
    !heldWorkReady &&
    selectDispatchBatchCore({
      queue: nonOperatorTriggers,
      state: state.dispatchBatchState,
      autonomousTurns: state.autonomousTurns,
      maxTurns,
    }) === undefined
  );
}

function hasIdleOperatorMessageReadyCore(
  state: ConductorCoreState,
  maxTurns: number,
): boolean {
  if (!canDispatchIdleOperatorMessageCore(state)) return false;
  return (
    selectDispatchBatchCore({
      queue: state.queue,
      state: state.dispatchBatchState,
      autonomousTurns: state.autonomousTurns,
      maxTurns,
      allowIdleOperatorMessages: true,
    })?.batch.events.some(
      (event) =>
        event.type === 'operator.message' && event.delivery === 'idle',
    ) ?? false
  );
}

function isDispatchable(
  event: SessionEvent,
  autonomousTurns: number,
  maxTurns: number,
  allowIdleOperatorMessages = true,
): boolean {
  return (
    (event.type !== 'operator.message' ||
      event.delivery !== 'idle' ||
      allowIdleOperatorMessages) &&
    isTriggerSessionEventCore(event) &&
    canDispatchConductorSendCore(event, autonomousTurns, maxTurns)
  );
}

function pickStaticSourceKey(
  queue: readonly SessionEvent[],
  eligible: readonly SessionEvent[],
): string {
  const keys = new Map<string, { priority: number; firstIndex: number }>();
  for (const event of eligible) {
    const key = eventSourceKeyCore(event);
    const firstIndex = queue.indexOf(event);
    const priority = staticEventPriority(event);
    const existing = keys.get(key);
    if (!existing) {
      keys.set(key, { priority, firstIndex });
    } else {
      existing.priority = Math.min(existing.priority, priority);
      existing.firstIndex = Math.min(existing.firstIndex, firstIndex);
    }
  }

  let chosenKey: string | undefined;
  let bestPriority = Number.MAX_SAFE_INTEGER;
  let bestIndex = Number.MAX_SAFE_INTEGER;
  for (const [key, meta] of keys) {
    if (
      meta.priority < bestPriority ||
      (meta.priority === bestPriority && meta.firstIndex < bestIndex)
    ) {
      chosenKey = key;
      bestPriority = meta.priority;
      bestIndex = meta.firstIndex;
    }
  }
  return chosenKey ?? eventSourceKeyCore(eligible[0]!);
}

function staticEventPriority(event: SessionEvent): number {
  switch (event.type) {
    case 'operator.message':
      return -1;
    case 'operator.reconnect':
      return STATIC_SOURCE_PRIORITY['operator.reconnect'];
    case 'permission.pending':
      return STATIC_SOURCE_PRIORITY.permission;
    case 'permission.stall':
      return STATIC_SOURCE_PRIORITY['permission.stall'];
    case 'worker.failed':
      return STATIC_SOURCE_PRIORITY['worker.failed'];
    case 'worker.session.recovered':
      return STATIC_SOURCE_PRIORITY['worker.session.recovered'];
    case 'worker.completed':
      return STATIC_SOURCE_PRIORITY['worker.completed'];
    case 'github.update':
      return STATIC_SOURCE_PRIORITY.github;
    case 'harness.connectivity.recovered':
      return STATIC_SOURCE_PRIORITY['github.recovered'];
    case 'conductor.recovery.report':
      return STATIC_SOURCE_PRIORITY['conductor.recovery.report'];
    default:
      return Number.MAX_SAFE_INTEGER;
  }
}

function canUseWorkerContinuationCore(
  state: ConductorCoreDispatchBatchState,
  eligibleKeys: ReadonlySet<string>,
): boolean {
  return (
    state.lastDispatchedSourceKey?.startsWith('worker:') === true &&
    !state.continuationConsumed &&
    eligibleKeys.has(state.lastDispatchedSourceKey)
  );
}

function filterActivePermissionEvents(
  events: readonly SessionEvent[],
  pendingPermissionIds: ReadonlySet<string>,
): SessionEvent[] {
  return events.filter(
    (event) =>
      event.type !== 'permission.pending' ||
      pendingPermissionIds.has(event.permission.id),
  );
}

function isHoldableDispatchEvent(event: SessionEvent): boolean {
  return (
    event.type === 'harness.connectivity.recovered' ||
    (isTriggerSessionEventCore(event) &&
      event.type !== 'operator.message' &&
      event.type !== 'operator.reconnect' &&
      event.type !== 'permission.stall')
  );
}
