import type { BoundaryValue } from './boundary-value.js';

export type ConductorInboxHoldClass =
  | 'ordinary'
  | 'permissionStall'
  | 'githubConnectivity'
  | 'deliveryUnknown'
  | 'processResume';

export interface ConductorInboxItem {
  readonly id: string;
  /** Data carried unchanged through persistence actions. */
  readonly payload: BoundaryValue;
  readonly holdClass: ConductorInboxHoldClass;
}

export type ConductorInboxBatchStatus =
  | 'selected'
  | 'sizeChecking'
  | 'ready'
  | 'sending'
  | 'deliveryUnknown'
  | 'ackPending'
  | 'retryExhausted'
  | 'sizeBlocked';

export type ConductorBatchScope = 'normal' | 'durable';
export interface ConductorBatchKey { readonly scope: ConductorBatchScope; readonly id: string }
export interface ConductorBudgetEntry { readonly batch: ConductorBatchKey; readonly value: number }
export interface ConductorBudgetCharge {
  readonly batch: ConductorBatchKey; readonly attemptId: string; readonly generation: number;
  readonly excluded: boolean; readonly notified: boolean;
}

export interface ConductorInboxBatch {
  readonly id: string;
  readonly scope: ConductorBatchScope;
  /** Original selected data, owned until normal batch completion. */
  readonly selectedMembers?: BoundaryValue;
  readonly sourceKey?: string;
  readonly lastAttemptId?: string;
  readonly itemIds: readonly string[];
  readonly holdClass: ConductorInboxHoldClass;
  readonly status: ConductorInboxBatchStatus;
  readonly restartRecoveryAvailable?: boolean;
  /**
   * Resume metadata forwarded only for a restart-recovery send.
   */
  readonly processResumeNotice?: BoundaryValue;
  readonly sendAttempt?: {
    readonly attemptId: string;
    readonly reason: 'initial' | 'restartRecovery' | 'reconnectRecovery' | 'operatorResend';
    readonly invoked: boolean;
    readonly generation: number;
  };
}

export type ConductorInboxStopGateKind =
  | 'ackPending'
  | 'retryExhausted'
  | 'sizeBlocked';

export interface ConductorInboxStopGate {
  readonly kind: ConductorInboxStopGateKind;
  readonly batchId: string;
  readonly scope: ConductorBatchScope;
}

export interface ConductorInboxCoreState {
  /** Committed items remain here until delivery acknowledgement or discard. */
  readonly pendingItems: readonly ConductorInboxItem[];
  /** Awaiting the inbox application-commit result; these are not accepted yet. */
  readonly pendingAcceptances: readonly ConductorInboxItem[];
  /** Identity tombstones prevent a committed discard from being re-imported. */
  readonly discardedItemIds: readonly string[];
  readonly batches: readonly ConductorInboxBatch[];
  /** Per-scoped-batch ledgers survive removal; generations change only on reset/restore. */
  readonly budget: readonly ConductorBudgetEntry[];
  readonly generations: readonly ConductorBudgetEntry[];
  readonly charges: readonly ConductorBudgetCharge[];
  readonly seenAttempts: readonly string[];
  readonly stopGates: readonly ConductorInboxStopGate[];
  readonly pendingDiscard?: {
    readonly batchId: string;
    readonly gateKind: 'retryExhausted' | 'sizeBlocked';
  };
}

export type ConductorInboxCoreAction =
  | { readonly type: 'correctRetryExhausted'; readonly batch: ConductorBatchKey; readonly attemptId: string }
  | { readonly type: 'persistInboxItem'; readonly item: ConductorInboxItem }
  | {
      readonly type: 'preflightInboxBatchSize';
      readonly batchId: string;
      readonly itemIds: readonly string[];
    }
  | {
      readonly type: 'startInboxBatchSend';
      readonly attemptId: string;
      readonly batchId: string;
      readonly itemIds: readonly string[];
      readonly reason: 'initial' | 'restartRecovery' | 'reconnectRecovery' | 'operatorResend';
      /** Forwarded unchanged from the restored batch on restart recovery. */
      readonly processResumeNotice?: BoundaryValue;
    }
  | {
      readonly type: 'retryInboxSendBeforeInvocation';
      readonly batchId: string;
      readonly itemIds: readonly string[];
      readonly reason: 'initial' | 'restartRecovery' | 'reconnectRecovery' | 'operatorResend';
    }
  | {
      readonly type: 'persistInboxDeliveryAck';
      readonly batchId: string;
      readonly itemIds: readonly string[];
    }
  | { readonly type: 'retryInboxDeliveryAck'; readonly batchId: string }
  | {
      readonly type: 'persistInboxBatchDiscard';
      readonly batchId: string;
      readonly itemIds: readonly string[];
      readonly gateKind: 'retryExhausted' | 'sizeBlocked';
    }
  | {
      readonly type: 'notifyInboxOperator';
      readonly reason:
        | 'ackPending'
        | 'retryExhausted'
        | 'sizeBlocked'
        | 'discardFailed';
      readonly batchId: string;
    };

export type ConductorInboxCoreObservation =
  | { readonly type: 'inbox.accepted'; readonly item: ConductorInboxItem }
  | {
      readonly type: 'inbox.scheduled';
      readonly batchId: string;
      readonly itemIds: readonly string[];
    }
  | {
      readonly type: 'inbox.dispatched';
      readonly attemptId: string;
      readonly batchId: string;
      readonly itemIds: readonly string[];
    }
  | {
      readonly type: 'inbox.discarded';
      readonly batchId: string;
      readonly itemIds: readonly string[];
    };

export type ConductorInboxCoreEffect =
  | { readonly kind: 'action'; readonly action: ConductorInboxCoreAction }
  | {
      readonly kind: 'observation';
      readonly observation: ConductorInboxCoreObservation;
    };

export interface ConductorInboxCoreTransition {
  readonly state: ConductorInboxCoreState;
  readonly effects: readonly ConductorInboxCoreEffect[];
}

export type ConductorInboxCoreEvent =
  | { readonly type: 'inbox.accept'; readonly item: ConductorInboxItem }
  | {
      readonly type: 'inbox.accept.result';
      readonly itemId: string;
      readonly committed: boolean;
    }
  | {
      readonly type: 'inbox.restore';
      readonly pendingItems: readonly ConductorInboxItem[];
      readonly discardedItemIds?: readonly string[];
      readonly dispatchHold: boolean;
      readonly deliveryUnknownBatches?: readonly {
        readonly id: string;
        readonly itemIds: readonly string[];
        readonly automaticRetryBudgetUnits: number;
        /** Opaque restored metadata; only forwarded for restart recovery. */
        readonly processResumeNotice: BoundaryValue;
      }[];
      readonly sizeBlockedBatches?: readonly {
        readonly id: string;
        readonly itemIds: readonly string[];
        readonly automaticRetryBudgetUnits: number;
        readonly holdClass: ConductorInboxHoldClass;
      }[];
    }
  | {
      readonly type: 'inbox.batch.select';
      readonly batchId: string;
      readonly itemIds: readonly string[];
    }
  | { readonly type: 'inbox.normal.select'; readonly batchId: string; readonly itemIds: readonly string[];
      readonly selectedMembers: BoundaryValue; readonly sourceKey: string; readonly holdClass: ConductorInboxHoldClass }
  | { readonly type: 'inbox.explicitReconnect.success'; readonly batch: ConductorBatchKey; readonly attemptId: string; readonly generation: number }
  | { readonly type: 'inbox.reconnect.success'; readonly batch: ConductorBatchKey; readonly attemptId: string; readonly generation: number }
  | { readonly type: 'inbox.interrupt.confirmed'; readonly batch: ConductorBatchKey; readonly attemptId: string; readonly generation: number }
  | {
      readonly type: 'inbox.batch.start';
      readonly batchId: string;
      readonly scope?: ConductorBatchScope;
      readonly leaseId?: number;
      readonly attemptId: string;
      readonly reason: 'initial' | 'restartRecovery' | 'reconnectRecovery' | 'operatorResend';
    }
  | {
      readonly type: 'inbox.send.invoked';
      readonly attemptId: string;
    }
  | {
      readonly type: 'inbox.send.preInvocationTransientFailure';
      readonly attemptId: string;
    }
  | {
      readonly type: 'inbox.send.result';
      readonly attemptId: string;
      /** deliveryUnknown also covers attempts whose invocation was not confirmed. */
      readonly outcome:
        | 'finished'
        | 'deliveryUnknown'
        | 'operatorResendFailureConfirmed';
    }
  | {
      readonly type: 'inbox.sizePreflight.result';
      readonly batchId: string;
      readonly withinLimit: boolean;
    }
  | {
      readonly type: 'inbox.deliveryAck.result';
      readonly batchId: string;
      readonly committed: boolean;
    }
  | {
      readonly type: 'inbox.batch.discard';
      readonly batchId: string;
      readonly gateKind: 'retryExhausted' | 'sizeBlocked';
    }
  | {
      readonly type: 'inbox.batch.discard.result';
      readonly batchId: string;
      readonly gateKind: 'retryExhausted' | 'sizeBlocked';
      readonly committed: boolean;
    };

// Operational stop threshold; explicit resend is separate from this budget.
const AUTOMATIC_RETRY_BUDGET_THRESHOLD = 3;
const EMPTY_EFFECTS: readonly ConductorInboxCoreEffect[] = [];

export function createConductorInboxCoreState(
  initial: Partial<ConductorInboxCoreState> = {},
): ConductorInboxCoreState {
  return {
    pendingItems: [],
    pendingAcceptances: [],
    discardedItemIds: [],
    batches: [],
    budget: [],
    generations: [],
    charges: [],
    seenAttempts: [],
    stopGates: [],
    ...initial,
  };
}

/**
 * Pure projection of ADR 0088's inbox lifecycle and ADR 0091's retry budget.
 *
 * Persistence, formatting, producer handoff, size calculation, timers, and
 * provider calls are represented only by actions and result events. The
 * process-wide dispatch hold is supplied by the owning conductor state.
 */
export function stepConductorInboxCore(
  state: ConductorInboxCoreState,
  event: ConductorInboxCoreEvent,
  dispatchHold: boolean,
): ConductorInboxCoreTransition {
  switch (event.type) {
    case 'inbox.accept': {
      if (hasItemId(state, event.item.id)) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: {
          ...state,
          pendingAcceptances: [...state.pendingAcceptances, event.item],
        },
        effects: [inboxAction({ type: 'persistInboxItem', item: event.item })],
      };
    }
    case 'inbox.accept.result': {
      const item = state.pendingAcceptances.find(
        (candidate) => candidate.id === event.itemId,
      );
      if (!item) return { state, effects: EMPTY_EFFECTS };
      const pendingAcceptances = state.pendingAcceptances.filter(
        (candidate) => candidate.id !== event.itemId,
      );
      if (!event.committed) {
        return {
          state: { ...state, pendingAcceptances },
          effects: EMPTY_EFFECTS,
        };
      }
      return {
        state: {
          ...state,
          pendingAcceptances,
          pendingItems: [...state.pendingItems, item],
        },
        effects: [
          inboxObservation({ type: 'inbox.accepted', item }),
        ],
      };
    }
    case 'inbox.restore': {
      const restored = [...(event.deliveryUnknownBatches ?? []), ...(event.sizeBlockedBatches ?? [])];
      if (new Set(restored.map(batch => batch.id)).size !== restored.length) return { state, effects: EMPTY_EFFECTS };
      const batches: ConductorInboxBatch[] = [
        ...(event.deliveryUnknownBatches ?? []).map(({ automaticRetryBudgetUnits, ...batch }) => ({
          ...batch,
          scope: 'durable' as const,
          holdClass: 'deliveryUnknown' as const,
          restartRecoveryAvailable:
            automaticRetryBudgetUnits <
            AUTOMATIC_RETRY_BUDGET_THRESHOLD,
          status:
            automaticRetryBudgetUnits >=
            AUTOMATIC_RETRY_BUDGET_THRESHOLD
              ? ('retryExhausted' as const)
              : ('deliveryUnknown' as const),
        })),
        ...(event.sizeBlockedBatches ?? []).map(({ automaticRetryBudgetUnits: _units, ...batch }) => ({
          ...batch,
          scope: 'durable' as const,
          status: 'sizeBlocked' as const,
        })),
      ];
      const stopGates = batches.flatMap<ConductorInboxStopGate>((batch) =>
        batch.status === 'retryExhausted'
          ? [{ kind: 'retryExhausted', batchId: batch.id, scope: batch.scope }]
          : batch.status === 'sizeBlocked'
            ? [{ kind: 'sizeBlocked', batchId: batch.id, scope: batch.scope }]
            : [],
      );
      return {
        state: {
          ...state,
          pendingItems: [...event.pendingItems],
          pendingAcceptances: [],
          discardedItemIds: [...(event.discardedItemIds ?? [])],
          batches: [...state.batches.filter(batch => batch.scope === 'normal'), ...batches],
          budget: restored.reduce((ledger, batch) => ledgerSet(ledger, { scope: 'durable', id: batch.id }, batch.automaticRetryBudgetUnits), state.budget),
          generations: restored.reduce((ledger, batch) => ledgerSet(ledger, { scope: 'durable', id: batch.id }, ledgerGet(ledger, { scope: 'durable', id: batch.id }) + 1), state.generations),
          stopGates: [...state.stopGates.filter(gate => gate.scope === 'normal'), ...stopGates],
          pendingDiscard: undefined,
        },
        effects: EMPTY_EFFECTS,
      };
    }
    case 'inbox.batch.select': {
      if (
        state.stopGates.length > 0 ||
        findBatch(state, event.batchId) !== undefined ||
        event.itemIds.length === 0 ||
        new Set(event.itemIds).size !== event.itemIds.length ||
        !event.itemIds.every((id) =>
          state.pendingItems.some((item) => item.id === id),
        ) ||
        event.itemIds.some((id) =>
          state.batches.some((batch) => batch.scope === 'durable' && batch.itemIds.includes(id)),
        ) ||
        (dispatchHold &&
          !event.itemIds.every((id) => {
            const item = state.pendingItems.find(
              (candidate) => candidate.id === id,
            );
            return item !== undefined && isHoldExempt(item.holdClass);
          }))
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const items = event.itemIds.map(
        (id) => state.pendingItems.find((item) => item.id === id)!,
      );
      const batch: ConductorInboxBatch = {
        id: event.batchId,
        scope: 'durable',
        itemIds: [...event.itemIds],
        holdClass: holdClassForBatch(items),
        status: 'sizeChecking',
      };
      return {
        state: { ...state, batches: [...state.batches, batch],
          budget: ledgerSet(state.budget, batchKey(batch), 0),
          generations: ledgerSet(state.generations, batchKey(batch), ledgerGet(state.generations, batchKey(batch)) + 1) },
        effects: [
          inboxAction({
            type: 'preflightInboxBatchSize',
            batchId: batch.id,
            itemIds: batch.itemIds,
          }),
          inboxObservation({
            type: 'inbox.scheduled',
            batchId: batch.id,
            itemIds: batch.itemIds,
          }),
        ],
      };
    }
    case 'inbox.normal.select': {
      const key: ConductorBatchKey = { scope: 'normal', id: event.batchId };
      if (state.stopGates.length || findBatch(state, key.id, key.scope) || !event.itemIds.length ||
          new Set(event.itemIds).size !== event.itemIds.length ||
          state.batches.some(batch => batch.scope === 'normal' && batch.itemIds.some(id => event.itemIds.includes(id))) ||
          (dispatchHold && !isHoldExempt(event.holdClass))) return { state, effects: EMPTY_EFFECTS };
      const batch: ConductorInboxBatch = { ...key, itemIds: [...event.itemIds], holdClass: event.holdClass,
        status: 'ready', selectedMembers: event.selectedMembers, sourceKey: event.sourceKey };
      return { state: { ...state, batches: [...state.batches, batch],
        budget: ledgerSet(state.budget, key, 0),
        generations: ledgerSet(state.generations, key, ledgerGet(state.generations, key) + 1) }, effects: EMPTY_EFFECTS };
    }
    case 'inbox.explicitReconnect.success': {
      const batch = findBatch(state, event.batch.id, event.batch.scope);
      if (!batch || batch.lastAttemptId !== event.attemptId || ledgerGet(state.generations, event.batch) !== event.generation ||
          (batch.status !== 'deliveryUnknown' && batch.status !== 'retryExhausted')) return { state, effects: EMPTY_EFFECTS };
      const gates = removeStopGate(state.stopGates, 'retryExhausted', event.batch.id, event.batch.scope);
      return { state: { ...replaceBatch(state, { ...batch, status: 'deliveryUnknown', restartRecoveryAvailable: true }),
        budget: ledgerSet(state.budget, event.batch, 0), generations: ledgerSet(state.generations, event.batch, event.generation + 1), stopGates: gates }, effects: EMPTY_EFFECTS };
    }
    case 'inbox.reconnect.success': {
      const batch = findBatch(state, event.batch.id, event.batch.scope);
      if (!batch || batch.lastAttemptId !== event.attemptId || ledgerGet(state.generations, event.batch) !== event.generation ||
          (batch.status !== 'deliveryUnknown' && batch.status !== 'retryExhausted') || ledgerGet(state.budget, event.batch) >= AUTOMATIC_RETRY_BUDGET_THRESHOLD) return { state, effects: EMPTY_EFFECTS };
      return { state: replaceBatch(state, { ...batch, status: 'deliveryUnknown', restartRecoveryAvailable: true }), effects: EMPTY_EFFECTS };
    }
    case 'inbox.interrupt.confirmed': {
      const batch = findBatch(state, event.batch.id, event.batch.scope);
      const attempt = batch?.sendAttempt;
      if (!batch || batch.status !== 'sending' || !attempt || attempt.attemptId !== event.attemptId ||
          attempt.generation !== event.generation || ledgerGet(state.generations, event.batch) !== event.generation) return { state, effects: EMPTY_EFFECTS };
      const charges = state.charges.filter(c => sameKey(c.batch, event.batch) && c.attemptId === event.attemptId && c.generation === event.generation);
      const charged = attempt.invoked && attempt.reason !== 'operatorResend';
      const units = ledgerGet(state.budget, event.batch);
      if (charged && (units === 0 || charges.length !== 1 || charges[0]!.excluded)) return { state, effects: EMPTY_EFFECTS };
      const next = charged ? { ...state,
        budget: ledgerSet(state.budget, event.batch, units - 1),
        charges: state.charges.map(c => c === charges[0] ? { ...c, excluded: true } : c),
        stopGates: units - 1 < AUTOMATIC_RETRY_BUDGET_THRESHOLD ? removeStopGate(state.stopGates, 'retryExhausted', batch.id, batch.scope) : state.stopGates,
      } : state;
      const correction = charged && charges[0]!.notified && units >= AUTOMATIC_RETRY_BUDGET_THRESHOLD && units - 1 < AUTOMATIC_RETRY_BUDGET_THRESHOLD
        ? [inboxAction({ type: 'correctRetryExhausted', batch: event.batch, attemptId: event.attemptId })] : EMPTY_EFFECTS;
      if (batch.scope === 'normal') return { state: { ...removeBatchAndItems(next, batch), stopGates: removeStopGate(next.stopGates, 'retryExhausted', batch.id, batch.scope) }, effects: correction };
      return { state: { ...replaceBatch(next, { ...batch, status: 'ackPending', sendAttempt: undefined }),
        stopGates: addStopGate(next.stopGates, { kind: 'ackPending', batchId: batch.id, scope: batch.scope }) },
        effects: [inboxAction({ type: 'persistInboxDeliveryAck', batchId: batch.id, itemIds: batch.itemIds }), ...correction] };
    }
    case 'inbox.batch.start': {
      const batch = findBatch(state, event.batchId, event.scope ?? 'durable');
      if (
        !batch ||
        !canStartBatch(state, batch, event.reason) ||
        batch.sendAttempt !== undefined || state.seenAttempts.includes(event.attemptId) ||
        (dispatchHold && !isHoldExempt(batch.holdClass))
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const processResumeNotice =
        event.reason === 'restartRecovery'
          ? batch.processResumeNotice
          : undefined;
      const updatedBatch: ConductorInboxBatch = {
        ...batch,
        status: 'sending',
        sendAttempt: {
          attemptId: event.attemptId,
          reason: event.reason,
          invoked: false,
          generation: ledgerGet(state.generations, batchKey(batch)),
        },
        ...(event.reason === 'restartRecovery'
          ? { restartRecoveryAvailable: false }
          : {}),
      };
      return {
        state: { ...replaceBatch(state, updatedBatch), seenAttempts: [...state.seenAttempts, event.attemptId] },
        effects: [
          inboxAction({
            type: 'startInboxBatchSend',
            attemptId: event.attemptId,
            batchId: batch.id,
            itemIds: batch.itemIds,
            reason: event.reason,
            ...(processResumeNotice === undefined
              ? {}
              : { processResumeNotice }),
          }),
        ],
      };
    }
    case 'inbox.send.invoked': {
      const batch = state.batches.find(
        (candidate) =>
          candidate.sendAttempt?.attemptId === event.attemptId,
      );
      const active = batch?.sendAttempt;
      if (!batch || !active || active.invoked || active.generation !== ledgerGet(state.generations, batchKey(batch))) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const updatedBatch: ConductorInboxBatch = { ...batch, sendAttempt: { ...active, invoked: true } };
      const charged = active.reason === 'operatorResend' ? { state, effects: EMPTY_EFFECTS } : chargeAttempt(state, batchKey(batch), active.attemptId);
      return {
        state: replaceBatch(charged.state, updatedBatch),
        effects: [
          inboxObservation({
            type: 'inbox.dispatched',
            attemptId: active.attemptId,
            batchId: updatedBatch.id,
            itemIds: updatedBatch.itemIds,
          }),
          ...charged.effects,
        ],
      };
    }
    case 'inbox.send.preInvocationTransientFailure': {
      const batch = state.batches.find(
        (candidate) =>
          candidate.sendAttempt?.attemptId === event.attemptId,
      );
      const attempt = batch?.sendAttempt;
      if (!batch || !attempt || attempt.invoked) {
        return { state, effects: EMPTY_EFFECTS };
      }
      const updated: ConductorInboxBatch = {
        ...batch,
        status:
          attempt.reason === 'initial'
            ? 'ready'
            : attempt.reason === 'restartRecovery' || attempt.reason === 'reconnectRecovery'
              ? 'deliveryUnknown'
              : 'retryExhausted',
        sendAttempt: undefined,
        ...(attempt.reason === 'restartRecovery' || attempt.reason === 'reconnectRecovery'
          ? { restartRecoveryAvailable: true }
          : {}),
      };
      return {
        state: replaceBatch(state, updated),
        effects: [
          inboxAction({
            type: 'retryInboxSendBeforeInvocation',
            batchId: batch.id,
            itemIds: batch.itemIds,
            reason: attempt.reason,
          }),
        ],
      };
    }
    case 'inbox.send.result': {
      const batch = state.batches.find(
        (candidate) =>
          candidate.sendAttempt?.attemptId === event.attemptId,
      );
      const active = batch?.sendAttempt;
      if (
        !batch ||
        !active || active.generation !== ledgerGet(state.generations, batchKey(batch)) ||
        (!active.invoked && event.outcome !== 'deliveryUnknown')
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      if (
        event.outcome === 'operatorResendFailureConfirmed' &&
        active.reason !== 'operatorResend'
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      if (event.outcome === 'finished') {
        if (batch.scope === 'normal') return { state: { ...removeBatchAndItems(state, batch),
          stopGates: removeStopGate(state.stopGates, 'retryExhausted', batch.id, batch.scope) }, effects: EMPTY_EFFECTS };
        const updated = {
          ...batch,
          sendAttempt: undefined,
          status: 'ackPending' as const,
        };
        return {
          state: {
            ...replaceBatch(state, updated),
            stopGates: addStopGate(state.stopGates, {
              kind: 'ackPending',
              batchId: batch.id, scope: batch.scope,
            }),
          },
          effects: [
            inboxAction({
              type: 'persistInboxDeliveryAck',
              batchId: batch.id,
              itemIds: batch.itemIds,
            }),
          ],
        };
      }
      const charged = active.reason !== 'operatorResend' && !active.invoked
        ? chargeAttempt(state, batchKey(batch), active.attemptId) : { state, effects: EMPTY_EFFECTS };
      const automaticRetryBudgetUnits = ledgerGet(charged.state.budget, batchKey(batch));
      const retryExhausted =
        active.reason === 'operatorResend' ||
        event.outcome === 'operatorResendFailureConfirmed' ||
        automaticRetryBudgetUnits >= AUTOMATIC_RETRY_BUDGET_THRESHOLD;
      const updated = {
        ...batch,
        lastAttemptId: active.attemptId,
        sendAttempt: undefined,
        status: retryExhausted
          ? ('retryExhausted' as const)
          : ('deliveryUnknown' as const),
      };
      return {
        state: {
          ...replaceBatch(charged.state, updated),
          stopGates: retryExhausted
            ? addStopGate(charged.state.stopGates, { kind: 'retryExhausted', batchId: batch.id, scope: batch.scope })
            : charged.state.stopGates,
        },
        effects: active.reason === 'operatorResend' && retryExhausted
          ? [...charged.effects, inboxAction({ type: 'notifyInboxOperator', reason: 'retryExhausted', batchId: batch.id })]
          : charged.effects,
      };
    }
    case 'inbox.sizePreflight.result': {
      const batch = findBatch(state, event.batchId);
      if (!batch || batch.status !== 'sizeChecking') {
        return { state, effects: EMPTY_EFFECTS };
      }
      if (event.withinLimit) {
        return {
          state: replaceBatch(state, { ...batch, status: 'ready' }),
          effects: EMPTY_EFFECTS,
        };
      }
      const updated = { ...batch, status: 'sizeBlocked' as const };
      return {
        state: {
          ...replaceBatch(state, updated),
          stopGates: addStopGate(state.stopGates, {
            kind: 'sizeBlocked',
            batchId: batch.id, scope: batch.scope,
          }),
        },
        effects: [
          inboxAction({
            type: 'notifyInboxOperator',
            reason: 'sizeBlocked',
            batchId: batch.id,
          }),
        ],
      };
    }
    case 'inbox.deliveryAck.result': {
      const batch = findBatch(state, event.batchId);
      if (!batch || batch.status !== 'ackPending') {
        return { state, effects: EMPTY_EFFECTS };
      }
      if (!event.committed) {
        return {
          state,
          effects: [
            inboxAction({
              type: 'retryInboxDeliveryAck',
              batchId: batch.id,
            }),
            inboxAction({
              type: 'notifyInboxOperator',
              reason: 'ackPending',
              batchId: batch.id,
            }),
          ],
        };
      }
      return {
        state: {
          ...removeBatchAndItems(state, batch),
          stopGates: state.stopGates.filter(
            (gate) =>
              gate.scope !== batch.scope || gate.batchId !== batch.id ||
              (gate.kind !== 'ackPending' && gate.kind !== 'retryExhausted'),
          ),
        },
        effects: EMPTY_EFFECTS,
      };
    }
    case 'inbox.batch.discard': {
      const batch = findBatch(state, event.batchId);
      const gate = state.stopGates.find(
        (candidate) =>
          candidate.kind === event.gateKind && candidate.scope === 'durable' &&
          candidate.batchId === event.batchId,
      );
      if (
        !batch ||
        !gate ||
        (batch.status !== 'retryExhausted' &&
          batch.status !== 'sizeBlocked') ||
        state.pendingDiscard !== undefined
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      return {
        state: {
          ...state,
          pendingDiscard: {
            batchId: batch.id,
            gateKind: event.gateKind,
          },
        },
        effects: [
          inboxAction({
            type: 'persistInboxBatchDiscard',
            batchId: batch.id,
            itemIds: batch.itemIds,
            gateKind: event.gateKind,
          }),
        ],
      };
    }
    case 'inbox.batch.discard.result': {
      const pending = state.pendingDiscard;
      const batch = findBatch(state, event.batchId);
      if (
        !pending ||
        pending.batchId !== event.batchId ||
        pending.gateKind !== event.gateKind ||
        !batch
      ) {
        return { state, effects: EMPTY_EFFECTS };
      }
      if (!event.committed) {
        return {
          state: { ...state, pendingDiscard: undefined },
          effects: [
            inboxAction({
              type: 'notifyInboxOperator',
              reason: 'discardFailed',
              batchId: batch.id,
            }),
          ],
        };
      }
      return {
        state: {
          ...removeBatchAndItems(state, batch),
          discardedItemIds: [
            ...new Set([...state.discardedItemIds, ...batch.itemIds]),
          ],
          pendingDiscard: undefined,
          stopGates: removeStopGate(state.stopGates, event.gateKind, batch.id, batch.scope),
        },
        effects: [
          inboxObservation({
            type: 'inbox.discarded',
            batchId: batch.id,
            itemIds: batch.itemIds,
          }),
        ],
      };
    }
  }
}

function isHoldExempt(holdClass: ConductorInboxHoldClass): boolean {
  return holdClass !== 'ordinary';
}

function holdClassForBatch(
  items: readonly ConductorInboxItem[],
): ConductorInboxHoldClass {
  if (items.some((item) => !isHoldExempt(item.holdClass))) {
    return 'ordinary';
  }
  for (const holdClass of [
    'deliveryUnknown',
    'processResume',
    'githubConnectivity',
    'permissionStall',
  ] as const) {
    if (items.some((item) => item.holdClass === holdClass)) return holdClass;
  }
  return 'ordinary';
}

function canStartBatch(
  state: ConductorInboxCoreState,
  batch: ConductorInboxBatch,
  reason: 'initial' | 'restartRecovery' | 'reconnectRecovery' | 'operatorResend',
): boolean {
  const own = (gate: ConductorInboxStopGate) => gate.batchId === batch.id && gate.scope === batch.scope;
  if (reason === 'operatorResend') {
    return batch.status === 'retryExhausted' && state.stopGates.some(gate => own(gate) && gate.kind === 'retryExhausted') &&
      state.stopGates.every(gate => own(gate) && gate.kind === 'retryExhausted');
  }
  if (state.stopGates.length > 0 && !(reason === 'reconnectRecovery' &&
      state.stopGates.every(gate => own(gate) && gate.kind === 'retryExhausted'))) return false;
  return reason === 'initial'
    ? batch.status === 'ready'
    : batch.status === 'deliveryUnknown' &&
        batch.restartRecoveryAvailable === true;
}

function hasItemId(state: ConductorInboxCoreState, id: string): boolean {
  return (
    state.pendingItems.some((item) => item.id === id) ||
    state.pendingAcceptances.some((item) => item.id === id) ||
    state.discardedItemIds.includes(id) ||
    state.batches.some((batch) => batch.itemIds.includes(id))
  );
}

function findBatch(
  state: ConductorInboxCoreState,
  batchId: string,
  scope: ConductorBatchScope = 'durable',
): ConductorInboxBatch | undefined {
  return state.batches.find((batch) => batch.id === batchId && batch.scope === scope);
}

function replaceBatch(
  state: ConductorInboxCoreState,
  batch: ConductorInboxBatch,
): ConductorInboxCoreState {
  return {
    ...state,
    batches: state.batches.map((candidate) =>
      candidate.id === batch.id && candidate.scope === batch.scope ? batch : candidate,
    ),
  };
}

function removeBatchAndItems(
  state: ConductorInboxCoreState,
  batch: ConductorInboxBatch,
): ConductorInboxCoreState {
  const itemIds = new Set(batch.itemIds);
  return {
    ...state,
    batches: state.batches.filter((candidate) => candidate.id !== batch.id || candidate.scope !== batch.scope),
    pendingItems: batch.scope === 'durable' ? state.pendingItems.filter((item) => !itemIds.has(item.id)) : state.pendingItems,
  };
}

function addStopGate(
  gates: readonly ConductorInboxStopGate[],
  gate: ConductorInboxStopGate,
): ConductorInboxStopGate[] {
  return gates.some(
    (candidate) =>
      candidate.kind === gate.kind && candidate.batchId === gate.batchId && candidate.scope === gate.scope,
  )
    ? [...gates]
    : [...gates, gate];
}

function removeStopGate(
  gates: readonly ConductorInboxStopGate[],
  kind: ConductorInboxStopGateKind,
  batchId: string,
  scope: ConductorBatchScope = 'durable',
): ConductorInboxStopGate[] {
  return gates.filter(
    (gate) => gate.kind !== kind || gate.batchId !== batchId || gate.scope !== scope,
  );
}

function sameKey(a: ConductorBatchKey, b: ConductorBatchKey): boolean { return a.scope === b.scope && a.id === b.id; }
function batchKey(batch: ConductorInboxBatch): ConductorBatchKey { return { scope: batch.scope, id: batch.id }; }
export function ledgerGet(ledger: readonly ConductorBudgetEntry[], key: ConductorBatchKey): number {
  return ledger.find(entry => sameKey(entry.batch, key))?.value ?? 0;
}
function ledgerSet(ledger: readonly ConductorBudgetEntry[], key: ConductorBatchKey, value: number): ConductorBudgetEntry[] {
  return [{ batch: key, value }, ...ledger.filter(entry => !sameKey(entry.batch, key))];
}
function chargeAttempt(state: ConductorInboxCoreState, key: ConductorBatchKey, attemptId: string): ConductorInboxCoreTransition {
  const value = ledgerGet(state.budget, key) + 1;
  const reached = value >= AUTOMATIC_RETRY_BUDGET_THRESHOLD && !state.stopGates.some(g => g.kind === 'retryExhausted' && g.scope === key.scope && g.batchId === key.id);
  return { state: { ...state, budget: ledgerSet(state.budget, key, value),
    charges: [...state.charges, { batch: key, attemptId, generation: ledgerGet(state.generations, key), excluded: false, notified: reached }],
    stopGates: reached ? addStopGate(state.stopGates, { scope: key.scope, batchId: key.id, kind: 'retryExhausted' }) : state.stopGates },
    effects: reached ? [inboxAction({ type: 'notifyInboxOperator', reason: 'retryExhausted', batchId: key.id })] : EMPTY_EFFECTS };
}

function inboxAction(
  action: ConductorInboxCoreAction,
): ConductorInboxCoreEffect {
  return { kind: 'action', action };
}

function inboxObservation(
  observation: ConductorInboxCoreObservation,
): ConductorInboxCoreEffect {
  return { kind: 'observation', observation };
}
