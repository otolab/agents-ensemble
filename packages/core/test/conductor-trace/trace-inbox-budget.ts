import type { ConductorInboxCoreEffect, ConductorInboxCoreState } from '../../src/conductor/transition-core/index.js';

/** TS 側の観測射影のみ。遷移・適格性の判断には使わない。 */
export function projectInboxBudget(ids: Record<string, number>, state: ConductorInboxCoreState,
  hold: boolean, effects: readonly ConductorInboxCoreEffect[]) {
  const id = (value: string): number => {
    if (!Object.hasOwn(ids, value)) throw new Error(`missing fixture ID mapping for ${value}`);
    return ids[value]!;
  };
  const values = (items: readonly string[]) => items.map(id);
  const mappedEffects = effects.map(effect => {
    if (effect.kind === 'action') {
      const a = effect.action;
      switch (a.type) {
        case 'preflightInboxBatchSize': return { kind: 'preflight', batch: id(a.batchId), items: values(a.itemIds), attempt: null, reason: null };
        case 'startInboxBatchSend': return { kind: 'start', batch: id(a.batchId), items: values(a.itemIds), attempt: id(a.attemptId), reason: a.reason };
        case 'retryInboxSendBeforeInvocation': return { kind: 'retryPreCall', batch: id(a.batchId), items: values(a.itemIds), attempt: null, reason: a.reason };
        case 'persistInboxDeliveryAck': return { kind: 'persistAck', batch: id(a.batchId), items: values(a.itemIds), attempt: null, reason: null };
        case 'retryInboxDeliveryAck': return { kind: 'retryAck', batch: id(a.batchId), items: [], attempt: null, reason: null };
        case 'persistInboxBatchDiscard': return { kind: 'persistDiscard', batch: id(a.batchId), items: values(a.itemIds), attempt: null, reason: a.gateKind };
        case 'notifyInboxOperator': return { kind: 'notify', batch: id(a.batchId), items: [], attempt: null, reason: a.reason };
        default: return undefined;
      }
    }
    const o = effect.observation;
    switch (o.type) {
      case 'inbox.scheduled': return { kind: 'scheduled', batch: id(o.batchId), items: values(o.itemIds), attempt: null, reason: null };
      case 'inbox.dispatched': return { kind: 'dispatched', batch: id(o.batchId), items: values(o.itemIds), attempt: id(o.attemptId), reason: null };
      case 'inbox.discarded': return { kind: 'discarded', batch: id(o.batchId), items: values(o.itemIds), attempt: null, reason: null };
      default: return undefined;
    }
  });
  if (mappedEffects.some(effect => effect === undefined)) return undefined;
  return {
    state: {
      items: state.pendingItems.map(item => ({ id: id(item.id), exempt: item.holdClass !== 'ordinary' })),
      batches: state.batches.map(batch => ({ id: id(batch.id), items: values(batch.itemIds),
        exempt: batch.holdClass !== 'ordinary', phase: batch.status, units: batch.automaticRetryBudgetUnits,
        recovery: batch.restartRecoveryAvailable ?? false,
        attempt: batch.sendAttempt ? { id: id(batch.sendAttempt.attemptId), origin: batch.sendAttempt.reason,
          invoked: batch.sendAttempt.invoked } : null })),
      gates: state.stopGates.map(gate => ({ batch: id(gate.batchId), reason: gate.kind })),
      hold,
      discard: state.pendingDiscard ? { batch: id(state.pendingDiscard.batchId), reason: state.pendingDiscard.gateKind } : null,
    },
    effects: mappedEffects,
  };
}
