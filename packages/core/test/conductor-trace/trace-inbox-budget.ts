import type { ConductorInboxCoreEffect, ConductorInboxCoreState } from '../../src/conductor/transition-core/index.js';
import { IdentityMap, attemptId, itemId, batchId } from './trace-identities.js';
import { ledgerGet } from '../../src/conductor/transition-core/conductor-inbox-transition-core.js';

/** TS 側の観測射影のみ。遷移・適格性の判断には使わない。 */
export function projectInboxBudget(ids: Record<string, number>, state: ConductorInboxCoreState,
  hold: boolean, effects: readonly ConductorInboxCoreEffect[]) {
  const mapping = new IdentityMap(ids);
  const attempt = (value: string) => mapping.attempt(attemptId(value));
  const batch = (value: string) => mapping.batch(batchId(value));
  const item = (value: string) => mapping.item(itemId(value));
  const values = (items: readonly string[]) => items.map(item);
  const mappedEffects = effects.map(effect => {
    if (effect.kind === 'action') {
      const a = effect.action;
      switch (a.type) {
        case 'preflightInboxBatchSize': return { kind: 'preflight', batch: batch(a.batchId), items: values(a.itemIds), attempt: null, reason: null };
        case 'startInboxBatchSend': return { kind: 'start', batch: batch(a.batchId), items: values(a.itemIds), attempt: attempt(a.attemptId), reason: a.reason };
        case 'retryInboxSendBeforeInvocation': return { kind: 'retryPreCall', batch: batch(a.batchId), items: values(a.itemIds), attempt: null, reason: a.reason };
        case 'persistInboxDeliveryAck': return { kind: 'persistAck', batch: batch(a.batchId), items: values(a.itemIds), attempt: null, reason: null };
        case 'retryInboxDeliveryAck': return { kind: 'retryAck', batch: batch(a.batchId), items: [], attempt: null, reason: null };
        case 'persistInboxBatchDiscard': return { kind: 'persistDiscard', batch: batch(a.batchId), items: values(a.itemIds), attempt: null, reason: a.gateKind };
        case 'notifyInboxOperator': return { kind: 'notify', batch: batch(a.batchId), items: [], attempt: null, reason: a.reason };
        default: return undefined;
      }
    }
    const o = effect.observation;
    switch (o.type) {
      case 'inbox.scheduled': return { kind: 'scheduled', batch: batch(o.batchId), items: values(o.itemIds), attempt: null, reason: null };
      case 'inbox.dispatched': return { kind: 'dispatched', batch: batch(o.batchId), items: values(o.itemIds), attempt: attempt(o.attemptId), reason: null };
      case 'inbox.discarded': return { kind: 'discarded', batch: batch(o.batchId), items: values(o.itemIds), attempt: null, reason: null };
      default: return undefined;
    }
  });
  if (mappedEffects.some(effect => effect === undefined)) return undefined;
  return {
    state: {
      items: state.pendingItems.map(entry => ({ id: item(entry.id), exempt: entry.holdClass !== 'ordinary' })),
      batches: state.batches.filter(entry => entry.scope === 'durable').map(entry => ({ id: batch(entry.id), items: values(entry.itemIds),
        exempt: entry.holdClass !== 'ordinary', phase: entry.status, units: ledgerGet(state.budget, { scope: entry.scope, id: entry.id }),
        recovery: entry.restartRecoveryAvailable ?? false,
        attempt: entry.sendAttempt ? { id: attempt(entry.sendAttempt.attemptId), origin: entry.sendAttempt.reason,
          invoked: entry.sendAttempt.invoked } : null })),
      gates: state.stopGates.filter(gate => gate.scope === 'durable').map(gate => ({ batch: batch(gate.batchId), reason: gate.kind })),
      hold,
      discard: state.pendingDiscard ? { batch: batch(state.pendingDiscard.batchId), reason: state.pendingDiscard.gateKind } : null,
    },
    effects: mappedEffects,
  };
}
