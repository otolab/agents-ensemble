import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { createConductorCoreState, stepConductorCore, encodeBoundaryValue, decodeBoundaryValue } from '../../src/conductor/transition-core/index.js';
import type { ConductorCoreEvent, ConductorCoreState, ConductorCoreTransition } from '../../src/conductor/transition-core/index.js';

/** Fixture-specific adapter; this is not an implementation or contract change. */
export const ROOT = resolve(import.meta.dirname, '../../../../');
export const FIXTURE = resolve(ROOT, 'formal/lean/fixtures/conductor/traces.json');
export const MANIFEST = resolve(ROOT, 'formal/lean/fixtures/conductor/manifest.json');

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Obj = { [key: string]: Json };
interface TraceStep { event: ConductorCoreEvent; expected: Json }
interface TraceCase {
  id: string;
  projection: 'conductor' | 'inbox';
  initial: Partial<ConductorCoreState>;
  ids: Record<string, number>;
  steps: TraceStep[];
}
interface Fixture { version: 1; cases: TraceCase[] }
interface LeanStep { status: 'calculated' | 'unsupported' | 'unmapped'; state?: Json; effects?: Json; reason?: string }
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
    if (c.projection !== 'conductor' && c.projection !== 'inbox') throw new Error(`${c.id}: invalid projection`);
    object(c.initial, `${c.id}.initial`);
    object(c.ids, `${c.id}.ids`);
    const values = Object.values(c.ids);
    if (values.some(v => !Number.isSafeInteger(v) || (v as number) < 0) || new Set(values).size !== values.length) {
      throw new Error(`${c.id}: ID mapping must be injective natural numbers`);
    }
    array(c.steps, `${c.id}.steps`);
    if (!c.steps.length) throw new Error(`${c.id}: empty trace`);
    for (const step of c.steps) {
      object(step, 'step'); object(step.event, 'event');
      if (typeof step.event.type !== 'string' || !step.event.type) throw new Error('missing event type');
      const expected = decodeBoundaryValue(step.expected);
      object(expected, 'expected');
      object(expected.state, 'expected.state');
      array(expected.effects, 'expected.effects');
    }
  }
  return data as unknown as Fixture;
}

/** Only the four frozen TypeScript files are guarded against drift. */
export function checkManifest(path = MANIFEST): void {
  const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'));
  object(manifest, 'manifest');
  if (manifest.version !== 1 ||
      manifest.sourceCommit !== '266ff40a30b9e667baf3a7c6e3e961ff0050d66f') throw new Error('invalid manifest');
  object(manifest.sha256, 'sha256');
  const required = [
    'packages/core/src/conductor/transition-core/conductor-transition-core.ts',
    'packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts',
    'packages/core/src/conductor/transition-core/boundary-value.ts',
    'packages/core/src/conductor/transition-core/index.ts',
  ];
  if (Object.keys(manifest.sha256).length !== required.length) throw new Error('incomplete source manifest');
  for (const path of required) {
    const hash = createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');
    if (manifest.sha256[path] !== hash) throw new Error(`source drift: ${path}`);
  }
}

function id(ids: Record<string, number>, key: string): number {
  if (!Object.hasOwn(ids, key)) throw new Error(`missing fixture ID mapping for ${key}`);
  return ids[key]!;
}

/** Project only fields represented by the current lower contract. */
export function project(c: TraceCase, event: ConductorCoreEvent, result: ConductorCoreTransition): { state: Json; effects: Json } | undefined {
  const state = result.state;
  if (c.projection === 'conductor') {
    if (state.lease && state.lease.kind !== 'send') return undefined;
    const effects: Json[] = [];
    for (const effect of result.effects) {
      if (effect.kind !== 'action' || effect.action.type !== 'startSend') return undefined;
      effects.push({ type: 'startSend', attempt: id(c.ids, effect.action.attemptId), payload: json(effect.action.payload) });
    }
    return {
      state: {
        lease: state.lease ? { attempt: id(c.ids, state.lease.attemptId), payload: json(state.lease.payload) } : null,
        agentAvailable: state.agentAvailable,
        attention: state.attentionAttemptId !== undefined,
        shutdown: state.shutdownMode !== undefined,
        inboxBlocked: state.durableInbox.stopGates.length > 0,
      }, effects,
    };
  }
  const inbox = state.durableInbox;
  if (event.type === 'inbox.restore' || (event.type === 'inbox.batch.start' && event.reason === 'restartRecovery')) {
    // Only the notice projection for one eligible batch; no claim about restored items,
    // delivery status, retry budget, persistence, or dispatch eligibility.
    if (inbox.batches.length !== 1 || inbox.stopGates.length || state.dispatchHold ||
        !state.agentAvailable || state.attentionAttemptId !== undefined || state.shutdownMode !== undefined) return undefined;
    const batch = inbox.batches[0]!;
    if (batch.automaticRetryBudgetUnits >= 3 || !['deliveryUnknown', 'sending'].includes(batch.status)) return undefined;
    const effects: Json[] = [];
    for (const effect of result.effects) {
      if (effect.kind !== 'action' || effect.action.type !== 'startInboxBatchSend') return undefined;
      effects.push({ type: 'startInboxBatchSend', batch: id(c.ids, effect.action.batchId),
        attempt: id(c.ids, effect.action.attemptId), notice: effect.action.processResumeNotice === undefined ? null : json(effect.action.processResumeNotice) });
    }
    return { state: { deliveryUnknownBatch: { id: id(c.ids, batch.id),
      notice: batch.processResumeNotice === undefined ? null : json(batch.processResumeNotice) } }, effects };
  }
  // Compare the four ID sources, not just the resulting accept actions.
  const item = (i: (typeof inbox.pendingItems)[number]): Json => ({ id: id(c.ids, i.id), payload: json(i.payload) });
  const effects: Json[] = [];
  for (const effect of result.effects) {
    if (effect.kind !== 'action' || effect.action.type !== 'persistInboxItem') return undefined;
    effects.push({ type: 'persistInboxItem', item: item(effect.action.item) });
  }
  return { state: { pendingAcceptances: inbox.pendingAcceptances.map(item), pendingItems: inbox.pendingItems.map(item),
    discardedItemIds: inbox.discardedItemIds.map(itemId => id(c.ids, itemId)),
    batches: inbox.batches.map(batch => batch.itemIds.map(itemId => id(c.ids, itemId))) }, effects };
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
  if (c.projection === 'conductor') {
    keys(state, ['lease', 'agentAvailable', 'attention', 'shutdown', 'inboxBlocked'], 'Lean conductor state');
    for (const key of ['agentAvailable', 'attention', 'shutdown', 'inboxBlocked']) {
      if (typeof state[key] !== 'boolean') throw new Error(`Lean state ${key}: expected boolean`);
    }
    if (state.lease !== null) { object(state.lease, 'Lean lease'); keys(state.lease, ['attempt', 'payload'], 'Lean lease'); nat(state.lease.attempt, 'Lean attempt'); }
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
    if (c.projection === 'conductor' ? effect.type !== 'startSend' :
      effect.type !== 'persistInboxItem' && effect.type !== 'startInboxBatchSend') {
      throw new Error(`Lean ${c.projection} effect: invalid type`);
    }
    if (effect.type === 'startSend') { keys(effect, ['type', 'attempt', 'payload'], 'Lean startSend'); nat(effect.attempt, 'Lean attempt'); }
    else if (effect.type === 'persistInboxItem') { keys(effect, ['type', 'item'], 'Lean persist'); item(effect.item); }
    else if (effect.type === 'startInboxBatchSend') { keys(effect, ['type', 'batch', 'attempt', 'notice'], 'Lean startInboxBatchSend'); nat(effect.batch, 'Lean batch'); nat(effect.attempt, 'Lean attempt'); }
    else throw new Error('Lean effect: unknown type');
  }
}

/** Adapter v2 protocol domain only; does not predict state, effects, or reducer guards. */
function supportedEvent(c: TraceCase, event: ConductorCoreEvent): boolean {
  if (c.projection === 'conductor') return event.type === 'send.requested';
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
    let disconnected = false;
    for (let si = 0; si < c.steps.length; si++) {
      const step = c.steps[si];
      object(step, 'Lean output step');
      const required = disconnected ? 'unmapped' :
        supportedEvent(expected, expected.steps[si]!.event) ? 'calculated' : 'unsupported';
      if (step.status !== required) {
        throw new Error(`Lean output ${expected.id}:${si + 1}: expected ${required}, got ${String(step.status)}`);
      }
      if (step.status === 'calculated') {
        keys(step, ['status', 'state', 'effects'], 'Lean calculated step');
        validateProjection(expected, si, step);
      } else {
        keys(step, ['status', 'reason'], 'Lean unavailable step');
        if (typeof step.reason !== 'string' || !step.reason) throw new Error('Lean output missing reason');
        disconnected = true;
      }
    }
  }
  return data as unknown as LeanResult;
}

/** Replay TS expectations and compare the separate lower-contract projection. */
export function observe(fixture: Fixture, lean?: LeanResult): Observation[] {
  const rows: Observation[] = [];
  for (let ci = 0; ci < fixture.cases.length; ci++) {
    const c = fixture.cases[ci]!;
    let state = createConductorCoreState(c.initial);
    let projectionLost = false;
    for (let i = 0; i < c.steps.length; i++) {
      const step = c.steps[i]!;
      const transition = stepConductorCore(state, step.event);
      if (!transition || !transition.state || !Array.isArray(transition.effects)) throw new Error(`invalid TS transition ${c.id}:${i}`);
      state = transition.state;
      // The complete TS transition is saved in #956 wire form, separately from
      // the ordinary JSON projection sent to the current Lean oracle.
      const actual = json(encodeBoundaryValue(transition));
      const tsExpected = isDeepStrictEqual(actual, step.expected) ? 'equal' : 'different';
      const leanStep = lean?.cases[ci]?.steps[i];
      let comparison: Observation['comparison'] = 'lean-unavailable';
      let reason: string | undefined;
      let leanValue: Json | undefined;
      if (leanStep && projectionLost) {
        comparison = 'unmapped'; reason = '先行段の未接続により連続性を失った';
      } else if (leanStep?.status === 'calculated') {
        // The restore projection models notice only, not the four accept ID sources.
        // Do not compare a later accept against stale Lean inbox state.
        const afterRestore = c.projection === 'inbox' && step.event.type === 'inbox.accept' &&
          c.steps.slice(0, i).some(previous => previous.event.type === 'inbox.restore');
        const projected = afterRestore ? undefined : project(c, step.event, transition);
        if (!projected) { comparison = 'unmapped'; reason = 'TS の状態または effect を対象契約に射影できない'; projectionLost = true; }
        else {
          leanValue = { state: leanStep.state!, effects: leanStep.effects! };
          comparison = isDeepStrictEqual(projected, leanValue) ? 'equal' : 'different';
        }
      } else if (leanStep) { comparison = leanStep.status; reason = leanStep.reason; projectionLost = true; }
      const needsReview = tsExpected === 'different' || ['different', 'unsupported', 'unmapped'].includes(comparison);
      rows.push({ trace: c.id, step: i + 1, event: step.event.type, tsExpected, comparison,
        ...(reason ? { reason } : {}),
        ...(needsReview ? { causeClassification: 'pending' as const,
          classificationReason: '再生状態だけでは原因・契約の責任を裁定できない',
          followUp: 'formal/lean/TRACE-COMPARISON.md の境界表と #899 を確認し、人に相談する' } : {}),
        ...(tsExpected === 'different' ? { tsExpectedValue: step.expected, tsActual: actual } : {}),
        ...(comparison === 'different' ? { tsProjection: json(project(c, step.event, transition)), leanProjection: leanValue } : {}),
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
