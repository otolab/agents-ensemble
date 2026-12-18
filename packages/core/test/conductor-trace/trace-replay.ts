import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { createConductorCoreState, stepConductorCore, createConductorInboxCoreState, stepConductorInboxCore, encodeBoundaryValue, decodeBoundaryValue } from '../../src/conductor/transition-core/index.js';
import type { ConductorCoreEvent, ConductorCoreState, ConductorCoreTransition, ConductorInboxCoreEvent } from '../../src/conductor/transition-core/index.js';
import { projectInboxBudget } from './trace-inbox-budget.js';
import { ledgerGet } from '../../src/conductor/transition-core/conductor-inbox-transition-core.js';
import { IdentityMap, attemptId, itemId, batchId, holdRefId, holdRefNat, validateIdentityTable, validateInputIdentityStrings, type HoldRef } from './trace-identities.js';

/** Fixture-specific adapter; this is not an implementation or contract change. */
export const ROOT = resolve(import.meta.dirname, '../../../../');
export const LEAN_ROOT = resolve(ROOT, 'formal/lean');
export const FIXTURE = resolve(LEAN_ROOT, 'fixtures/conductor/traces.json');
export const MANIFEST = resolve(LEAN_ROOT, 'fixtures/conductor/manifest.json');

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };
interface TraceStep { event: ConductorCoreEvent; expected: Json }
interface TraceCase {
  id: string;
  projection: 'conductor' | 'inbox' | 'inboxBudget';
  initial: Partial<ConductorCoreState>;
  ids: Record<string, number>;
  holdRefs?: { initialQueue: number[]; initialHeld: number[]; eventQueues: Record<string, number[]> };
  steps: TraceStep[];
}
interface Fixture { version: 1; cases: TraceCase[] }
interface LeanCandidate { id: number; parent: number; lastResult: { attempt: number; outcome: 'completed' | 'failed' | 'unknown' } | null; state: Json; effects: Json }
interface LeanStep { status: 'calculated' | 'unsupported' | 'unmapped'; state?: Json; effects?: Json; candidates?: LeanCandidate[]; reason?: string }
interface LeanCase { id: string; steps: LeanStep[] }
interface LeanResult { version: 1; cases: LeanCase[] }
export interface Observation {
  trace: string;
  step: number;
  event: string;
  tsExpected: 'equal' | 'different';
  comparison: 'equal' | 'different' | 'unsupported' | 'unmapped' | 'lean-unavailable';
  reason?: string;
  causeClassification?: 'pending';
  classificationReason?: string;
  followUp?: string;
  tsExpectedValue?: Json;
  tsActual?: Json;
  tsProjection?: Json;
  leanProjection?: Json;
  comparisonScope?: string;
  resultClassification?: 'unmapped' | 'completed' | 'not-observed';
  candidates?: LeanCandidate[];
  candidateContinuity?: 'preserved' | 'lost';
  resultCorrespondence?: 'consistent' | 'different';
  reconnectDisposition?: string;
}

function object(value: unknown, context: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${context}: expected object`);
}
function array(value: unknown, context: string): asserts value is unknown[] {
  if (!Array.isArray(value)) throw new Error(`${context}: expected array`);
}
function json(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}

/** Reject malformed fixture data before running either reducer. */
export function readFixture(path = FIXTURE): Fixture {
  const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
  object(data, 'fixture');
  if (data.version !== 1) throw new Error('unsupported fixture version');
  array(data.cases, 'cases');
  const names = new Set<string>();
  for (const c of data.cases) {
    object(c, 'case');
    if (typeof c.id !== 'string' || !c.id || names.has(c.id)) throw new Error('invalid or duplicate case id');
    names.add(c.id);
    if (c.projection !== 'conductor' && c.projection !== 'inbox' && c.projection !== 'inboxBudget') throw new Error(`${c.id}: invalid projection`);
    object(c.initial, `${c.id}.initial`);
    object(c.ids, `${c.id}.ids`);
    try { validateIdentityTable(c.ids); validateInputIdentityStrings(c.initial); }
    catch (error) { throw new Error(`${c.id}: ${error instanceof Error ? error.message : String(error)}`); }
    array(c.steps, `${c.id}.steps`);
    if (!c.steps.length) throw new Error(`${c.id}: empty trace`);
    for (const step of c.steps) {
      object(step, 'step'); object(step.event, 'event');
      if (typeof step.event.type !== 'string' || !step.event.type) throw new Error('missing event type');
      if (step.event.type === 'send.result' &&
          (!['completed', 'failed', 'unknown'].includes(String(step.event.outcome)) ||
           step.event.completed !== (step.event.outcome === 'completed'))) {
        throw new Error(`${c.id}: inconsistent send result projection`);
      }
      validateInputIdentityStrings(step.event);
      const expected = decodeBoundaryValue(step.expected);
      object(expected, 'expected');
      object(expected.state, 'expected.state');
      array(expected.effects, 'expected.effects');
    }
  }
  return data as unknown as Fixture;
}

/** Pin the migration's reducer and comparison adapter sources against drift. */
export function checkManifest(path = MANIFEST): void {
  const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'));
  object(manifest, 'manifest');
  if (manifest.version !== 1 ||
      manifest.sourceCommit !== '266ff40a30b9e667baf3a7c6e3e961ff0050d66f' ||
      manifest.contractCommit !== 'd9dd044626654e0b6f85aa8cf69b6c2b8926db7b') throw new Error('invalid manifest');
  object(manifest.sha256, 'sha256');
  const required = [
    'packages/core/src/conductor/transition-core/conductor-transition-core.ts',
    'packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts',
    'packages/core/src/conductor/transition-core/boundary-value.ts',
    'packages/core/src/conductor/transition-core/index.ts',
    'packages/core/test/conductor-trace/trace-replay.ts',
    'packages/core/test/conductor-trace/trace-identities.ts',
    'packages/core/test/conductor-trace/trace-inbox-budget.ts',
  ];
  if (Object.keys(manifest.sha256).length !== required.length) throw new Error('incomplete source manifest');
  for (const path of required) {
    const hash = createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');
    if (manifest.sha256[path] !== hash) throw new Error(`source drift: ${path}`);
  }
}

/** Reference IDs are fixture-local; equal values are not treated as identical objects. */
function holdReferenceMap(c: TraceCase): WeakMap<object, HoldRef> | undefined {
  if (!c.holdRefs) return undefined;
  const refs = c.holdRefs;
  const byObject = new WeakMap<object, HoldRef>();
  const byId = new Map<HoldRef, object>();
  const register = (items: readonly object[], ids: number[]) => {
    if (items.length !== ids.length) throw new Error('hold reference count mismatch');
    items.forEach((item, i) => {
      const value = holdRefId(ids[i]!);
      if ((byObject.has(item) && byObject.get(item) !== value) || (byId.has(value) && byId.get(value) !== item)) {
        throw new Error('hold reference correspondence is not injective');
      }
      byObject.set(item, value); byId.set(value, item);
    });
  };
  register(c.initial.queue ?? [], refs.initialQueue);
  register(c.initial.heldEvents ?? [], refs.initialHeld);
  const used = new Set<string>();
  c.steps.forEach((step, index) => {
    if (step.event.type !== 'dispatchHold.buffer') return;
    const key = String(index + 1); const ids = refs.eventQueues[key];
    if (!ids) throw new Error('missing hold event references');
    used.add(key); register(step.event.queue, ids);
  });
  if (Object.keys(refs.eventQueues).some(key => !used.has(key))) throw new Error('unused hold event references');
  return byObject;
}

const supportedHoldKinds = new Set(['worker.completed', 'worker.failed', 'worker.session.recovered',
  'operator.message', 'operator.reconnect', 'permission.stall']);

function holdInitialMappable(c: TraceCase): boolean {
  if (!c.holdRefs) return true;
  const turns = c.initial.autonomousTurns ?? 0;
  return Number.isSafeInteger(turns) && turns >= 0 &&
    [...(c.initial.queue ?? []), ...(c.initial.heldEvents ?? [])].every(item => supportedHoldKinds.has(item.type));
}

function holdRef(refs: WeakMap<object, HoldRef>, item: object): number {
  const value = refs.get(item);
  if (value === undefined) throw new Error('unmapped hold object reference');
  return holdRefNat(value);
}

/** D is computed from input state, never from the TS selection result. */
function allHeldDomain(state: ConductorCoreState, event: ConductorCoreEvent): boolean {
  if (event.type !== 'dispatch.schedule') return false;
  const max = event.input.maxTurns;
  if (!Number.isSafeInteger(max) || max < 0 || state.shutdownMode !== undefined ||
      state.executionShutdownObserved || state.durableInbox.stopGates.length > 0) return false;
  const heldDomain = !state.dispatchHold && state.queue.length === 0 && state.heldEvents.length > 0 &&
    state.heldEvents.every(item => item.type === 'worker.completed' || item.type === 'worker.failed' ||
      item.type === 'worker.session.recovered') && (max === 0 || state.autonomousTurns < max);
  const only = state.queue[0];
  const stallDomain = state.dispatchHold && state.queue.length === 1 && only?.type === 'permission.stall' &&
    (!('dispatchMode' in only) || !only.dispatchMode || only.dispatchMode === 'trigger');
  const operator = state.queue[0];
  const text = operator?.type === 'operator.message' ? operator.operatorInput ?? operator.text : undefined;
  const operatorDomain = !state.dispatchHold && state.heldEvents.length === 0 && state.queue.length === 1 &&
    operator?.type === 'operator.message' && operator.delivery !== 'idle' &&
    (!('dispatchMode' in operator) || !operator.dispatchMode || operator.dispatchMode === 'trigger') &&
    event.input.maxOperatorInputBytes === undefined && typeof text === 'string' &&
    /^[\x00-\x7f]*$/.test(text) && text.length <= 1_048_576;
  return heldDomain || stallDomain || operatorDomain;
}

/** Project only fields represented by the current lower contract. */
export function project(c: TraceCase, event: ConductorCoreEvent, result: ConductorCoreTransition,
  refs?: WeakMap<object, HoldRef>): { state: Json; effects: Json } | undefined {
  const state = result.state;
  const ids = new IdentityMap(c.ids);
  if (c.projection === 'conductor') {
    if (state.lease?.kind === 'send' && !('payload' in state.lease)) return undefined;
    const effects: Json[] = [];
    for (const effect of result.effects) {
      if (effect.kind === 'action' && effect.action.type === 'startSend') {
        effects.push({ type: 'startSend', attempt: ids.attempt(attemptId(effect.action.attemptId)), payload: json(effect.action.payload) });
      } else if (effect.kind === 'action' && effect.action.type === 'startReconnect') {
        effects.push({ type: 'startReconnect', attempt: ids.attempt(attemptId(effect.action.attemptId)) });
      } else if (effect.kind === 'action' && effect.action.type === 'stopExecution') {
        effects.push({ type: 'stopExecution' });
      } else if (effect.kind === 'observation' && effect.observation.type === 'reconnect.result') {
        effects.push({ type: 'reconnect.result', attempt: ids.attempt(attemptId(effect.observation.attemptId)), succeeded: effect.observation.succeeded });
      } else if (effect.kind === 'observation' && effect.observation.type === 'dispatched') {
        effects.push({ type: 'dispatched', attempt: ids.attempt(attemptId(effect.observation.attemptId)),
          data: json({ sourceKey: effect.observation.sourceKey, events: effect.observation.events }) });
      } else if (effect.kind === 'observation' && effect.observation.type === 'send.result') {
        effects.push({ type: 'send.result', attempt: ids.attempt(attemptId(effect.observation.attemptId)),
          completed: effect.observation.completed, failureClass: effect.observation.failureClass ?? null });
      } else if (refs && effect.kind === 'action' && effect.action.type === 'dispatchHoldChanged') {
        effects.push({ type: 'holdChanged', status: effect.action.status, enabled: effect.action.hold,
          heldCount: effect.action.heldEventCount, flushed: effect.action.flushedEventCount ?? null });
      } else if (refs && effect.kind === 'action' && effect.action.type === 'dispatchSelection' && effect.action.result) {
        const selected = effect.action.result;
        effects.push({ type: 'heldSelected', ids: selected.batch.events.map(item => holdRef(refs, item)),
          source: selected.batch.sourceKey, remaining: selected.remainingQueue.map(item => holdRef(refs, item)),
          fromHeld: selected.fromHeldEvents ?? false });
      } else if (refs && effect.kind === 'observation' && effect.observation.type === 'scheduled') {
        effects.push({ type: 'scheduled', ids: effect.observation.events.map(item => holdRef(refs, item)),
          source: effect.observation.sourceKey });
      } else return undefined;
    }
    return {
      state: {
        lease: !state.lease ? null : state.lease.kind === 'reconnect'
          ? { kind: 'reconnect', attempt: ids.attempt(attemptId(state.lease.attemptId)) }
          : { attempt: ids.attempt(attemptId(state.lease.attemptId)), payload: json(state.lease.payload) },
        agentAvailable: state.agentStatus !== 'failed',
        started: state.sendStartedAttemptId === undefined ? null : ids.attempt(attemptId(state.sendStartedAttemptId)),
        lastFailureClass: state.lastFailureClass ?? null,
        shutdown: state.shutdownMode !== undefined || state.executionShutdownObserved === true,
        shutdownMode: state.shutdownMode ?? null,
        executionShutdownObserved: state.executionShutdownObserved === true,
        inboxBlocked: state.durableInbox.stopGates.length > 0,
        ...(refs ? { dispatchHold: state.dispatchHold, queue: state.queue.map(item => holdRef(refs, item)),
          held: state.heldEvents.map(item => holdRef(refs, item)), autonomousTurns: state.autonomousTurns } : {}),
      }, effects,
    };
  }
  const inbox = state.durableInbox;
  if (event.type === 'inbox.restore' || (event.type === 'inbox.batch.start' && event.reason === 'restartRecovery')) {
    // Only the notice projection for one eligible batch; no claim about restored items,
    // delivery status, retry budget, persistence, or dispatch eligibility.
    if (inbox.batches.length !== 1 || inbox.stopGates.length || state.dispatchHold ||
        state.agentStatus === 'failed' || state.shutdownMode !== undefined) return undefined;
    const batch = inbox.batches[0]!;
    if (ledgerGet(inbox.budget, { scope: batch.scope, id: batch.id }) >= 3 || !['deliveryUnknown', 'sending'].includes(batch.status)) return undefined;
    const effects: Json[] = [];
    for (const effect of result.effects) {
      if (effect.kind !== 'action' || effect.action.type !== 'startInboxBatchSend') return undefined;
      effects.push({ type: 'startInboxBatchSend', batch: ids.batch(batchId(effect.action.batchId)),
        attempt: ids.attempt(attemptId(effect.action.attemptId)), notice: effect.action.processResumeNotice === undefined ? null : json(effect.action.processResumeNotice) });
    }
    return { state: { deliveryUnknownBatch: { id: ids.batch(batchId(batch.id)),
      notice: batch.processResumeNotice === undefined ? null : json(batch.processResumeNotice) } }, effects };
  }
  // Compare the four ID sources, not just the resulting accept actions.
  const item = (i: (typeof inbox.pendingItems)[number]): Json => ({ id: ids.item(itemId(i.id)), payload: json(i.payload) });
  const effects: Json[] = [];
  for (const effect of result.effects) {
    if (effect.kind !== 'action' || effect.action.type !== 'persistInboxItem') return undefined;
    effects.push({ type: 'persistInboxItem', item: item(effect.action.item) });
  }
  return { state: { pendingAcceptances: inbox.pendingAcceptances.map(item), pendingItems: inbox.pendingItems.map(item),
    discardedItemIds: inbox.discardedItemIds.map(value => ids.item(itemId(value))),
    batches: inbox.batches.map(batch => batch.itemIds.map(value => ids.item(itemId(value)))) }, effects };
}

function keys(value: Record<string, unknown>, required: string[], context: string): void {
  if (Object.keys(value).sort().join(',') !== [...required].sort().join(',')) throw new Error(`${context}: invalid fields`);
}
function nat(value: unknown, context: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${context}: invalid ID`);
}
function item(value: unknown): void {
  object(value, 'Lean item'); keys(value, ['id', 'payload'], 'Lean item'); nat(value.id, 'Lean item ID');
}
function validateProjection(c: TraceCase, index: number, step: Record<string, unknown>): void {
  object(step.state, 'Lean state'); array(step.effects, 'Lean effects');
  const state = step.state;
  if (c.projection === 'inboxBudget') {
    validateInboxBudgetProjection(state, step.effects);
    return;
  }
  if (c.projection === 'conductor') {
    keys(state, ['lease', 'agentAvailable', 'started', 'lastFailureClass', 'shutdown', 'shutdownMode', 'executionShutdownObserved', 'inboxBlocked',
      ...(c.holdRefs ? ['dispatchHold', 'queue', 'held', 'autonomousTurns'] : [])], 'Lean conductor state');
    if (c.holdRefs) {
      if (typeof state.dispatchHold !== 'boolean') throw new Error('Lean dispatchHold');
      array(state.queue, 'Lean hold queue'); array(state.held, 'Lean held');
      state.queue.forEach(value => nat(value, 'Lean queue reference'));
      state.held.forEach(value => nat(value, 'Lean held reference'));
      nat(state.autonomousTurns, 'Lean autonomous turns');
    }
    if (state.started !== null) nat(state.started, 'Lean started');
    if (state.lastFailureClass !== null && typeof state.lastFailureClass !== 'string') throw new Error('Lean failure class: expected string or null');
    if (state.shutdownMode !== null && !['close', 'exit', 'signal'].includes(String(state.shutdownMode))) throw new Error('Lean shutdown mode');
    for (const key of ['agentAvailable', 'shutdown', 'executionShutdownObserved', 'inboxBlocked']) {
      if (typeof state[key] !== 'boolean') throw new Error(`Lean state ${key}: expected boolean`);
    }
    if (state.lease !== null) {
      object(state.lease, 'Lean lease');
      if (state.lease.kind === 'reconnect') keys(state.lease, ['kind', 'attempt'], 'Lean reconnect lease');
      else keys(state.lease, ['attempt', 'payload'], 'Lean send lease');
      nat(state.lease.attempt, 'Lean attempt');
    }
  } else if (c.steps[index]!.event.type === 'inbox.accept') {
    keys(state, ['pendingAcceptances', 'pendingItems', 'discardedItemIds', 'batches'], 'Lean accept state');
    array(state.pendingAcceptances, 'Lean pending acceptances'); array(state.pendingItems, 'Lean pending items');
    state.pendingAcceptances.forEach(item); state.pendingItems.forEach(item);
    array(state.discardedItemIds, 'Lean discarded IDs');
    state.discardedItemIds.forEach(value => nat(value, 'Lean discarded ID'));
    array(state.batches, 'Lean batch memberships');
    state.batches.forEach(batch => {
      array(batch, 'Lean batch membership');
      batch.forEach(value => nat(value, 'Lean batch member ID'));
    });
  } else {
    keys(state, ['deliveryUnknownBatch'], 'Lean recovery state');
    if (state.deliveryUnknownBatch !== null) {
      object(state.deliveryUnknownBatch, 'Lean batch'); keys(state.deliveryUnknownBatch, ['id', 'notice'], 'Lean batch');
      nat(state.deliveryUnknownBatch.id, 'Lean batch ID');
    }
  }
  for (const effect of step.effects) {
    object(effect, 'Lean effect');
    // Validate the action sum type, not which action a particular transition should emit.
    if (c.projection === 'conductor' ? !['startSend', 'startReconnect', 'stopExecution', 'dispatched', 'send.result', 'reconnect.result',
      ...(c.holdRefs ? ['holdChanged', 'heldSelected', 'scheduled'] : [])].includes(String(effect.type)) :
      effect.type !== 'persistInboxItem' && effect.type !== 'startInboxBatchSend') {
      throw new Error(`Lean ${c.projection} effect: invalid type`);
    }
    if (effect.type === 'stopExecution') { keys(effect, ['type'], 'Lean stopExecution'); }
    else if (effect.type === 'startSend') { keys(effect, ['type', 'attempt', 'payload'], 'Lean startSend'); nat(effect.attempt, 'Lean attempt'); }
    else if (effect.type === 'startReconnect') { keys(effect, ['type', 'attempt'], 'Lean startReconnect'); nat(effect.attempt, 'Lean attempt'); }
    else if (effect.type === 'reconnect.result') { keys(effect, ['type', 'attempt', 'succeeded'], 'Lean reconnect result'); nat(effect.attempt, 'Lean attempt'); if (typeof effect.succeeded !== 'boolean') throw new Error('Lean reconnect result succeeded'); }
    else if (effect.type === 'dispatched') { keys(effect, ['type', 'attempt', 'data'], 'Lean dispatched'); nat(effect.attempt, 'Lean attempt'); object(effect.data, 'Lean dispatched data'); keys(effect.data, ['sourceKey', 'events'], 'Lean dispatched data'); if (typeof effect.data.sourceKey !== 'string') throw new Error('Lean dispatched sourceKey'); array(effect.data.events, 'Lean dispatched events'); }
    else if (effect.type === 'send.result') { keys(effect, ['type', 'attempt', 'completed', 'failureClass'], 'Lean send result'); nat(effect.attempt, 'Lean attempt'); if (typeof effect.completed !== 'boolean') throw new Error('Lean send result completed'); if (effect.failureClass !== null && typeof effect.failureClass !== 'string') throw new Error('Lean result failure class'); }
    else if (effect.type === 'holdChanged') {
      keys(effect, ['type', 'status', 'enabled', 'heldCount', 'flushed'], 'Lean hold change');
      if (typeof effect.status !== 'string' || typeof effect.enabled !== 'boolean') throw new Error('Lean hold change values');
      nat(effect.heldCount, 'Lean held count'); if (effect.flushed !== null) nat(effect.flushed, 'Lean flushed count');
    } else if (effect.type === 'heldSelected') {
      keys(effect, ['type', 'ids', 'source', 'remaining', 'fromHeld'], 'Lean held selection');
      array(effect.ids, 'Lean selected IDs'); effect.ids.forEach(value => nat(value, 'Lean selected ID'));
      array(effect.remaining, 'Lean remaining IDs'); effect.remaining.forEach(value => nat(value, 'Lean remaining ID'));
      if (typeof effect.source !== 'string' || typeof effect.fromHeld !== 'boolean') throw new Error('Lean selection values');
    } else if (effect.type === 'scheduled') {
      keys(effect, ['type', 'ids', 'source'], 'Lean schedule'); array(effect.ids, 'Lean scheduled IDs');
      effect.ids.forEach(value => nat(value, 'Lean scheduled ID')); if (typeof effect.source !== 'string') throw new Error('Lean scheduled source');
    } else if (effect.type === 'persistInboxItem') { keys(effect, ['type', 'item'], 'Lean persist'); item(effect.item); }
    else if (effect.type === 'startInboxBatchSend') { keys(effect, ['type', 'batch', 'attempt', 'notice'], 'Lean startInboxBatchSend'); nat(effect.batch, 'Lean batch'); nat(effect.attempt, 'Lean attempt'); }
    else throw new Error('Lean effect: unknown type');
  }
}

/** Validate the inbox budget protocol shape without testing a reducer decision. */
function validateInboxBudgetProjection(state: Record<string, unknown>, effects: unknown[]): void {
  keys(state, ['items', 'batches', 'gates', 'hold', 'discard'], 'Lean inbox budget state');
  if (typeof state.hold !== 'boolean') throw new Error('Lean inbox hold');
  array(state.items, 'Lean inbox items');
  for (const item of state.items) {
    object(item, 'Lean inbox item'); keys(item, ['id', 'exempt'], 'Lean inbox item');
    nat(item.id, 'Lean inbox item ID');
    if (typeof item.exempt !== 'boolean') throw new Error('Lean item exempt');
  }
  const gate = (value: unknown) => {
    object(value, 'Lean inbox gate'); keys(value, ['batch', 'reason'], 'Lean inbox gate');
    nat(value.batch, 'Lean gate batch');
    if (!['retryExhausted', 'sizeBlocked', 'ackPending'].includes(String(value.reason))) throw new Error('Lean gate reason');
  };
  array(state.gates, 'Lean inbox gates'); state.gates.forEach(gate);
  if (state.discard !== null) gate(state.discard);
  array(state.batches, 'Lean inbox batches');
  for (const batch of state.batches) {
    object(batch, 'Lean inbox batch');
    keys(batch, ['id', 'items', 'exempt', 'phase', 'units', 'recovery', 'attempt'], 'Lean inbox batch');
    nat(batch.id, 'Lean batch ID'); nat(batch.units, 'Lean batch units');
    array(batch.items, 'Lean batch items'); batch.items.forEach(value => nat(value, 'Lean member ID'));
    if (typeof batch.exempt !== 'boolean' || typeof batch.recovery !== 'boolean' ||
        !['selected', 'sizeChecking', 'ready', 'sending', 'deliveryUnknown', 'retryExhausted', 'sizeBlocked', 'ackPending'].includes(String(batch.phase))) throw new Error('Lean batch fields');
    if (batch.attempt !== null) {
      object(batch.attempt, 'Lean inbox attempt'); keys(batch.attempt, ['id', 'origin', 'invoked'], 'Lean inbox attempt');
      nat(batch.attempt.id, 'Lean attempt ID');
      if (!['initial', 'restartRecovery', 'operatorResend'].includes(String(batch.attempt.origin)) || typeof batch.attempt.invoked !== 'boolean') throw new Error('Lean inbox attempt fields');
    }
  }
  for (const effect of effects) {
    object(effect, 'Lean inbox effect'); keys(effect, ['kind', 'batch', 'items', 'attempt', 'reason'], 'Lean inbox effect');
    if (!['preflight', 'scheduled', 'start', 'dispatched', 'retryPreCall', 'persistAck', 'retryAck', 'notify', 'persistDiscard', 'discarded'].includes(String(effect.kind))) throw new Error('Lean inbox effect kind');
    nat(effect.batch, 'Lean effect batch'); array(effect.items, 'Lean effect items');
    effect.items.forEach(value => nat(value, 'Lean effect item'));
    if (effect.attempt !== null) nat(effect.attempt, 'Lean effect attempt');
    if (effect.reason !== null && typeof effect.reason !== 'string') throw new Error('Lean effect reason');
  }
}

/** Adapter v2 protocol domain only; does not predict state, effects, or reducer guards. */
function supportedEvent(c: TraceCase, event: ConductorCoreEvent): boolean {
  if (c.projection === 'inboxBudget') return [
    'inbox.restore', 'inbox.batch.select', 'inbox.batch.start', 'inbox.send.invoked',
    'inbox.send.preInvocationTransientFailure', 'inbox.send.result', 'inbox.sizePreflight.result',
    'inbox.deliveryAck.result', 'inbox.batch.discard', 'inbox.batch.discard.result',
  ].includes(event.type);
  if (c.projection === 'conductor') return (!!c.holdRefs && event.type === 'dispatchHold.set') ||
    event.type === 'send.requested' || event.type === 'send.started' ||
    event.type === 'send.result' || event.type === 'session.shutdown' || event.type === 'session.executionShutdownObserved' ||
    event.type === 'reconnect.requested' || event.type === 'reconnect.result';
  return event.type === 'inbox.accept' || event.type === 'inbox.restore' ||
    (event.type === 'inbox.batch.start' && event.reason === 'restartRecovery');
}

/** Validate the executable protocol before interpreting any mismatch semantically. */
export function parseLean(text: string, fixture: Fixture): LeanResult {
  const data: unknown = JSON.parse(text);
  object(data, 'Lean output');
  keys(data, ['version', 'cases'], 'Lean output');
  if (data.version !== 1) throw new Error('Lean output version');
  array(data.cases, 'Lean output cases');
  if (data.cases.length !== fixture.cases.length) throw new Error('Lean output case count');
  for (let i = 0; i < data.cases.length; i++) {
    const c = data.cases[i]; const expected = fixture.cases[i]!;
    object(c, 'Lean output case');
    keys(c, ['id', 'steps'], 'Lean output case');
    if (c.id !== expected.id) throw new Error('Lean output case order');
    array(c.steps, 'Lean output steps');
    if (c.steps.length !== expected.steps.length) throw new Error('Lean output step count');
    let disconnected = !holdInitialMappable(expected);
    let previousIds = new Set<number>([0]);
    const usedIds = new Set<number>([0]);
    for (let si = 0; si < c.steps.length; si++) {
      const step = c.steps[si];
      object(step, 'Lean output step');
      const event = expected.steps[si]!.event;
      // The Lean fixture adapter cannot infer a generation for an attempt
      // supplied in an old initial snapshot. Preserve that unsupported boundary.
      const initialAttemptId = expected.projection === 'inboxBudget' &&
        (event.type === 'inbox.send.invoked' || event.type === 'inbox.send.result') &&
        expected.initial.durableInbox?.batches?.some(batch => batch.sendAttempt?.attemptId === event.attemptId)
        ? event.attemptId : undefined;
      const previousStep = si > 0 ? c.steps[si - 1] as { status?: string; state?: { batches?: Array<{ attempt?: { id?: number } | null }> } } : undefined;
      const initialAttemptStillActive = initialAttemptId !== undefined && (si === 0 || (previousStep?.status === 'calculated' &&
        previousStep.state?.batches?.some(batch => batch.attempt?.id === new IdentityMap(expected.ids).attempt(attemptId(initialAttemptId)))));
      const required = disconnected ? 'unmapped' : initialAttemptStillActive ? 'unsupported' :
        supportedEvent(expected, event) ? 'calculated' : 'unsupported';
      const domainSelection = !disconnected && !!expected.holdRefs && expected.steps[si]!.event.type === 'dispatch.schedule';
      if (domainSelection ? !['calculated', 'unsupported'].includes(String(step.status)) : step.status !== required) {
        throw new Error(`Lean output ${expected.id}:${si + 1}: expected ${required}, got ${String(step.status)}`);
      }
      if (step.status === 'calculated') {
        keys(step, expected.projection === 'conductor' ? ['status', 'candidates'] : ['status', 'state', 'effects'], 'Lean calculated step');
        if (expected.projection === 'conductor') {
          array(step.candidates, 'Lean candidates');
          if (!step.candidates.length) throw new Error('Lean candidates: empty');
          const nextIds = new Set<number>();
          for (const candidate of step.candidates) {
            object(candidate, 'Lean candidate');
            keys(candidate, ['id', 'parent', 'lastResult', 'state', 'effects'], 'Lean candidate');
            nat(candidate.id, 'Lean candidate ID'); nat(candidate.parent, 'Lean candidate parent');
            const candidateId = candidate.id as number; const parent = candidate.parent as number;
            if (usedIds.has(candidateId) || nextIds.has(candidateId)) throw new Error('Lean candidate ID reused');
            if (!previousIds.has(parent)) throw new Error('Lean candidate parent missing');
            nextIds.add(candidateId);
            if (candidate.lastResult !== null) {
              object(candidate.lastResult, 'Lean last result');
              keys(candidate.lastResult, ['attempt', 'outcome'], 'Lean last result');
              nat(candidate.lastResult.attempt, 'Lean result attempt');
              if (!['completed', 'failed', 'unknown'].includes(String(candidate.lastResult.outcome))) throw new Error('Lean invalid result outcome');
            }
            validateProjection(expected, si, candidate);
          }
          for (const candidateId of nextIds) usedIds.add(candidateId);
          previousIds = nextIds;
        } else validateProjection(expected, si, step);
      } else {
        keys(step, ['status', 'reason'], 'Lean unavailable step');
        if (typeof step.reason !== 'string' || !step.reason) throw new Error('Lean output missing reason');
        disconnected = true;
      }
    }
  }
  return data as unknown as LeanResult;
}

/** Map the fixture's legacy durable budget values to scoped ledgers on the TS side.
 * The same original input initializes Lean independently. Initial send attempts lack
 * a contract generation, so their invocation/result remains unsupported by Lean. */
function initialBudgetState(c: TraceCase) {
  const inbox = c.initial.durableInbox;
  if (!inbox) return createConductorInboxCoreState();
  const legacy = (inbox.batches ?? []) as readonly (typeof inbox.batches[number] & { automaticRetryBudgetUnits: number })[];
  const budget = legacy.map(batch => {
    if (!Number.isSafeInteger(batch.automaticRetryBudgetUnits) || batch.automaticRetryBudgetUnits < 0) {
      throw new Error('invalid initial durable budget');
    }
    return { batch: { scope: 'durable' as const, id: batch.id }, value: batch.automaticRetryBudgetUnits };
  });
  const batches = legacy.map(({ automaticRetryBudgetUnits: _units, ...batch }) => ({
    ...batch, scope: 'durable' as const,
    ...(batch.sendAttempt ? { sendAttempt: { ...batch.sendAttempt, generation: 0 } } : {}),
  }));
  const stopGates = (inbox.stopGates ?? []).map(gate => ({ ...gate, scope: 'durable' as const }));
  return createConductorInboxCoreState({ ...inbox, batches, budget, stopGates });
}

/** Direct inbox replay: the fixture, not TS state, also initializes the Lean side. */
function observeInboxBudget(c: TraceCase, lean: LeanCase | undefined,
  transform?: (value: { state: Json; effects: Json }, trace: string, step: number) => { state: Json; effects: Json }): Observation[] {
  let state = initialBudgetState(c);
  let hold = c.initial.dispatchHold ?? false;
  let disconnected = false;
  return c.steps.map((step, i) => {
    const event = step.event as ConductorInboxCoreEvent;
    const transition = stepConductorInboxCore(state, event, hold);
    state = transition.state;
    if (event.type === 'inbox.restore') hold = event.dispatchHold;
    const actual = json(encodeBoundaryValue(transition));
    const tsExpected = isDeepStrictEqual(actual, step.expected) ? 'equal' : 'different';
    const leanStep = lean?.steps[i];
    let comparison: Observation['comparison'] = 'lean-unavailable';
    let reason: string | undefined;
    let tsValue: { state: Json; effects: Json } | undefined;
    let leanValue: Json | undefined;
    if (leanStep && disconnected) {
      comparison = 'unmapped'; reason = '先行段の未接続により連続性を失った';
    } else if (leanStep?.status === 'calculated') {
      const raw = projectInboxBudget(c.ids, state, hold, transition.effects);
      if (!raw) { comparison = 'unmapped'; reason = 'TS effect を局所射影できない'; disconnected = true; }
      else {
        const projected = json(raw) as { state: Json; effects: Json };
        tsValue = transform ? transform(projected, c.id, i + 1) : projected;
        leanValue = { state: leanStep.state!, effects: leanStep.effects! };
        comparison = isDeepStrictEqual(tsValue, leanValue) ? 'equal' : 'different';
      }
    } else if (leanStep) { comparison = leanStep.status; reason = leanStep.reason; disconnected = true; }
    const needsReview = tsExpected === 'different' || ['different', 'unsupported', 'unmapped'].includes(comparison);
    return { trace: c.id, step: i + 1, event: step.event.type, tsExpected, comparison,
      comparisonScope: '内側 inbox gate / budget の局所射影（外側 lease は対象外）',
      ...(reason ? { reason } : {}),
      ...(needsReview ? { causeClassification: 'pending' as const,
        classificationReason: '局所射影の比較だけでは原因・契約の責任を裁定できない',
        followUp: 'formal/lean/TRACE-COMPARISON.md と #1030 を確認し、人に相談する' } : {}),
      ...(tsExpected === 'different' ? { tsExpectedValue: step.expected, tsActual: actual } : {}),
      ...(comparison === 'different' && tsValue && leanValue ? { tsProjection: tsValue, leanProjection: leanValue } : {}),
    };
  });
}

/** Replay TS expectations and compare the separate lower-contract projection. */
export function observe(fixture: Fixture, lean?: LeanResult,
  transformProjection?: (value: { state: Json; effects: Json }, trace: string, step: number) => { state: Json; effects: Json }): Observation[] {
  const rows: Observation[] = [];
  for (let ci = 0; ci < fixture.cases.length; ci++) {
    const c = fixture.cases[ci]!;
    if (c.projection === 'inboxBudget') {
      rows.push(...observeInboxBudget(c, lean?.cases[ci], transformProjection));
      continue;
    }
    const refs = holdReferenceMap(c);
    const ids = new IdentityMap(c.ids);
    let state = createConductorCoreState(c.initial);
    const initialProjectionLost = !holdInitialMappable(c);
    let projectionLost = initialProjectionLost;
    let previousIds = new Set<number>([0]);
    let lastObservedResult: { attempt: number; completed: boolean } | null = null;
    for (let i = 0; i < c.steps.length; i++) {
      const step = c.steps[i]!;
      const previousState = state;
      if (refs) {
        previousState.queue.forEach(item => holdRef(refs, item));
        previousState.heldEvents.forEach(item => holdRef(refs, item));
      }
      const inDomain = refs && step.event.type === 'dispatch.schedule' ? allHeldDomain(previousState, step.event) : undefined;
      const transition = stepConductorCore(state, step.event);
      if (!transition || !transition.state || !Array.isArray(transition.effects)) throw new Error('invalid TS transition ' + c.id + ':' + i);
      state = transition.state;
      const reconnectDisposition = step.event.type === 'reconnect.requested'
        ? (transition.effects.some(e => e.kind === 'action' && e.action.type === 'startReconnect') ? '要求受理'
          : previousState.shutdownMode !== undefined || previousState.executionShutdownObserved === true || previousState.lease !== undefined
            ? '要求拒否（shutdown または lease）' : '開始 action なし（理由未確認）')
        : step.event.type === 'reconnect.result'
          ? (transition.effects.some(e => e.kind === 'observation' && e.observation.type === 'reconnect.result') ? 'matching 結果受理'
            : previousState.lease?.kind !== 'reconnect' || previousState.lease.attemptId !== step.event.attemptId
              ? '結果無視（matching reconnect lease なし）' : '結果観測なし（理由未確認）')
          : step.event.type === 'agent.availability'
            ? (previousState.agentStatus === state.agentStatus ? '外部更新（値は不変）' : '外部更新（値が変化）')
            : undefined;
      // Use emitted observations, not a second implementation of reducer guards.
      for (const effect of transition.effects) {
        if (effect.kind === 'observation' && effect.observation.type === 'send.result' && c.projection === 'conductor') {
          lastObservedResult = { attempt: ids.attempt(attemptId(effect.observation.attemptId)), completed: effect.observation.completed };
        }
      }
      const actual = json(encodeBoundaryValue(transition));
      const tsExpected = isDeepStrictEqual(actual, step.expected) ? 'equal' : 'different';
      const leanStep = lean?.cases[ci]?.steps[i];
      const domainMismatch = !projectionLost && !!leanStep && inDomain !== undefined &&
        leanStep.status !== (inDomain ? 'calculated' : 'unsupported');
      let comparison: Observation['comparison'] = 'lean-unavailable';
      let reason: string | undefined;
      let leanValue: Json | undefined;
      let tsValue: { state: Json; effects: Json } | undefined;
      let comparisonScope: string | undefined;
      let resultClassification: Observation['resultClassification'];
      let candidateContinuity: Observation['candidateContinuity'];
      let resultCorrespondence: Observation['resultCorrespondence'];
      let candidateSummary: Observation['candidates'];
      // Keep candidate data visible even when the TS projection is unavailable.
      if (c.projection === 'conductor' && leanStep?.status === 'calculated') {
        const candidates = leanStep.candidates!;
        candidateSummary = candidates;
        const parents = new Set(candidates.map(candidate => candidate.parent));
        candidateContinuity = [...previousIds].every(candidateId => parents.has(candidateId)) ? 'preserved' : 'lost';
        previousIds = new Set(candidates.map(candidate => candidate.id));
        resultCorrespondence = candidates.every(candidate => {
          const result = candidate.lastResult;
          if (lastObservedResult === null) return result === null;
          return result !== null && result.attempt === lastObservedResult.attempt &&
            (result.outcome === 'completed') === lastObservedResult.completed;
        }) ? 'consistent' : 'different';
        resultClassification = lastObservedResult === null ? 'not-observed' : lastObservedResult.completed ? 'completed' : 'unmapped';
      }
      if (domainMismatch) {
        comparison = 'different'; reason = '選択前の入力と下部状態で全件選択領域の判定が異なる';
        projectionLost = true;
      } else if (leanStep && projectionLost) {
        comparison = 'unmapped'; reason = initialProjectionLost ? '初期 hold 項目または turn 数を写せない' : '先行段の未接続により連続性を失った';
      } else if (leanStep?.status === 'calculated') {
        // The restore projection models notice only, not the four accept ID sources.
        // Do not compare a later accept against stale Lean inbox state.
        const afterRestore = c.projection === 'inbox' && step.event.type === 'inbox.accept' &&
          c.steps.slice(0, i).some(previous => previous.event.type === 'inbox.restore');
        const rawProjection = afterRestore ? undefined : project(c, step.event, transition, refs);
        const projected = rawProjection && transformProjection ? transformProjection(rawProjection, c.id, i + 1) : rawProjection;
        tsValue = projected;
        if (!projected) { comparison = 'unmapped'; reason = 'TS の状態または effect を対象契約に射影できない'; projectionLost = true; }
        else if (c.projection === 'conductor') {
          const projections = leanStep.candidates!.map(candidate => ({ state: candidate.state, effects: candidate.effects }));
          leanValue = json(projections);
          if (candidateContinuity === 'lost' || resultCorrespondence === 'different') {
            comparison = 'different'; reason = '候補の継続または結果 attempt / 完了区分が観測と異なる';
          } else if (!projections.every(value => isDeepStrictEqual(value, projections[0]))) {
            comparison = 'unmapped'; reason = '候補の比較射影が一致しない';
          } else {
            comparison = isDeepStrictEqual(projected, projections[0]) ? 'equal' : 'different';
            comparisonScope = resultClassification === 'unmapped' ? '共通観測一致／結果分類未接続' : '局所観測';
            if (comparison !== 'equal') comparisonScope = '共通観測の比較／結果分類は別';
          }
        } else {
          leanValue = { state: leanStep.state!, effects: leanStep.effects! };
          comparison = isDeepStrictEqual(projected, leanValue) ? 'equal' : 'different';
        }
      } else if (leanStep) { comparison = leanStep.status; reason = leanStep.reason; projectionLost = true; }
      if (comparison === 'unmapped' && candidateSummary) {
        comparisonScope = resultClassification === 'unmapped' ? '共通射影未接続／結果分類未接続' : '比較射影未接続';
      }
      const needsReview = tsExpected === 'different' || ['different', 'unsupported', 'unmapped'].includes(comparison);
      rows.push({ trace: c.id, step: i + 1, event: step.event.type, tsExpected, comparison,
        ...(reason ? { reason } : {}),
        ...(comparisonScope ? { comparisonScope } : {}),
        ...(reconnectDisposition ? { reconnectDisposition } : {}),
        ...(resultClassification ? { resultClassification } : {}),
        ...(candidateSummary ? { candidates: candidateSummary, candidateContinuity, resultCorrespondence } : {}),
        ...(needsReview ? { causeClassification: 'pending' as const,
          classificationReason: '再生状態だけでは原因・契約の責任を裁定できない',
          followUp: 'formal/lean/TRACE-COMPARISON.md の境界表と #899 を確認し、人に相談する' } : {}),
        ...(tsExpected === 'different' ? { tsExpectedValue: step.expected, tsActual: actual } : {}),
        ...(comparison === 'different' || (comparison === 'unmapped' && leanValue) ?
          { ...(tsValue ? { tsProjection: json(tsValue) } : {}), ...(leanValue ? { leanProjection: leanValue } : {}) } : {}),
      });
    }
  }
  return rows;
}

/** Print every row, and optionally persist exactly the same machine-readable report. */
export function report(rows: Observation[]): void {
  const output = JSON.stringify({ version: 1, rows }, null, 2);
  console.log(output);
  if (process.env.CONDUCTOR_TRACE_REPORT) writeFileSync(process.env.CONDUCTOR_TRACE_REPORT, output + '\n');
}
