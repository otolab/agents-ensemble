import { describe, expect, it } from 'vitest';
import { createConductorInboxCoreState, ledgerGet, stepConductorInboxCore } from './conductor-inbox-transition-core.js';

const normal = { scope: 'normal' as const, id: 'same' };
const durable = { scope: 'durable' as const, id: 'same' };

describe('scoped inbox budget migration', () => {
  it('observes invocation before notifying a newly exhausted retry budget', () => {
    let state = createConductorInboxCoreState();
    state = stepConductorInboxCore(state, { type: 'inbox.restore', dispatchHold: false,
      pendingItems: [{ id: 'item', holdClass: 'ordinary', payload: 'payload' }],
      deliveryUnknownBatches: [{ id: 'same', itemIds: ['item'], automaticRetryBudgetUnits: 2, processResumeNotice: null }],
      sizeBlockedBatches: [] }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.batch.start', batchId: 'same', attemptId: 'attempt', reason: 'restartRecovery' }, false).state;
    const invoked = stepConductorInboxCore(state, { type: 'inbox.send.invoked', attemptId: 'attempt' }, false);
    expect(invoked.effects).toMatchObject([
      { kind: 'observation', observation: { type: 'inbox.dispatched', attemptId: 'attempt' } },
      { kind: 'action', action: { type: 'notifyInboxOperator', reason: 'retryExhausted' } },
    ]);
  });

  it('retains membership, charges the matching generation, and excludes a matched interrupt once', () => {
    let state = createConductorInboxCoreState();
    state = stepConductorInboxCore(state, { type: 'inbox.normal.select', batchId: 'same', itemIds: ['member'],
      sourceKey: 'operator', selectedMembers: [{ text: 'original' }], holdClass: 'ordinary' }, false).state;
    expect(ledgerGet(state.generations, normal)).toBe(1);
    expect(ledgerGet(state.generations, durable)).toBe(0);
    state = stepConductorInboxCore(state, { type: 'inbox.batch.start', scope: 'normal', batchId: 'same', attemptId: 'attempt', reason: 'initial' }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.send.invoked', attemptId: 'attempt' }, false).state;
    expect(ledgerGet(state.budget, normal)).toBe(1);
    expect(state.charges).toMatchObject([{ batch: normal, attemptId: 'attempt', generation: 1, excluded: false }]);
    const stale = stepConductorInboxCore(state, { type: 'inbox.interrupt.confirmed', batch: normal, attemptId: 'attempt', generation: 0 }, false);
    expect(stale.state).toBe(state);
    state = stepConductorInboxCore(state, { type: 'inbox.interrupt.confirmed', batch: normal, attemptId: 'attempt', generation: 1 }, false).state;
    expect(state.batches).toEqual([]);
    expect(ledgerGet(state.budget, normal)).toBe(0);
    expect(state.charges[0]?.excluded).toBe(true);
    expect(stepConductorInboxCore(state, { type: 'inbox.interrupt.confirmed', batch: normal, attemptId: 'attempt', generation: 1 }, false).state).toBe(state);
  });

  it('keeps the batch and members after an unknown result and only enables a matching reconnect', () => {
    let state = createConductorInboxCoreState();
    state = stepConductorInboxCore(state, { type: 'inbox.normal.select', batchId: 'same', itemIds: ['member'],
      sourceKey: 'operator', selectedMembers: [{ text: 'original' }], holdClass: 'ordinary' }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.batch.start', scope: 'normal', batchId: 'same', attemptId: 'attempt', reason: 'initial' }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.send.invoked', attemptId: 'attempt' }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.send.result', attemptId: 'attempt', outcome: 'deliveryUnknown' }, false).state;
    expect(state.batches[0]).toMatchObject({ itemIds: ['member'], selectedMembers: [{ text: 'original' }], status: 'deliveryUnknown' });
    expect(stepConductorInboxCore(state, { type: 'inbox.reconnect.success', batch: normal, attemptId: 'attempt', generation: 0 }, false).state).toBe(state);
    state = stepConductorInboxCore(state, { type: 'inbox.reconnect.success', batch: normal, attemptId: 'attempt', generation: 1 }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.batch.start', scope: 'normal', batchId: 'same', attemptId: 'retry', reason: 'reconnectRecovery' }, false).state;
    expect(state.batches[0]).toMatchObject({ itemIds: ['member'], sendAttempt: { attemptId: 'retry', generation: 1 } });
    expect(ledgerGet(state.budget, normal)).toBe(1);
  });

  it('increments only the matching batch generation on explicit reconnect', () => {
    let state = createConductorInboxCoreState();
    state = stepConductorInboxCore(state, { type: 'inbox.normal.select', batchId: 'same', itemIds: ['member'],
      sourceKey: 'operator', selectedMembers: ['original'], holdClass: 'ordinary' }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.batch.start', scope: 'normal', batchId: 'same', attemptId: 'attempt', reason: 'initial' }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.send.invoked', attemptId: 'attempt' }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.send.result', attemptId: 'attempt', outcome: 'deliveryUnknown' }, false).state;
    expect(stepConductorInboxCore(state, { type: 'inbox.explicitReconnect.success', batch: normal, attemptId: 'attempt', generation: 0 }, false).state).toBe(state);
    state = stepConductorInboxCore(state, { type: 'inbox.explicitReconnect.success', batch: normal, attemptId: 'attempt', generation: 1 }, false).state;
    expect(ledgerGet(state.budget, normal)).toBe(0);
    expect(ledgerGet(state.generations, normal)).toBe(2);
    expect(ledgerGet(state.generations, durable)).toBe(0);
    expect(state.charges[0]).toMatchObject({ generation: 1, excluded: false });
    expect(state.batches[0]).toMatchObject({ itemIds: ['member'], status: 'deliveryUnknown', restartRecoveryAvailable: true });
  });

  it('sends matched durable cancellation to ack and preserves items until ack commits', () => {
    let state = createConductorInboxCoreState();
    const item = { id: 'item', payload: 'original', holdClass: 'ordinary' as const };
    state = stepConductorInboxCore(state, { type: 'inbox.accept', item }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.accept.result', itemId: item.id, committed: true }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.batch.select', batchId: 'same', itemIds: [item.id] }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.sizePreflight.result', batchId: 'same', withinLimit: true }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.batch.start', batchId: 'same', attemptId: 'durable-attempt', reason: 'initial' }, false).state;
    state = stepConductorInboxCore(state, { type: 'inbox.send.invoked', attemptId: 'durable-attempt' }, false).state;
    const cancelled = stepConductorInboxCore(state, { type: 'inbox.interrupt.confirmed', batch: durable, attemptId: 'durable-attempt', generation: 1 }, false);
    expect(cancelled.effects).toContainEqual({ kind: 'action', action: { type: 'persistInboxDeliveryAck', batchId: 'same', itemIds: ['item'] } });
    expect(cancelled.state.pendingItems).toEqual([item]);
    const failure = stepConductorInboxCore(cancelled.state, { type: 'inbox.deliveryAck.result', batchId: 'same', committed: false }, false);
    expect(failure.state.pendingItems).toEqual([item]);
    expect(failure.effects).toContainEqual({ kind: 'action', action: { type: 'retryInboxDeliveryAck', batchId: 'same' } });
    const committed = stepConductorInboxCore(failure.state, { type: 'inbox.deliveryAck.result', batchId: 'same', committed: true }, false);
    expect(committed.state.pendingItems).toEqual([]);
  });
});
