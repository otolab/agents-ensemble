import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createConductorCoreState, createConductorInboxCoreState, decodeBoundaryValue, encodeBoundaryValue, stepConductorCore, stepConductorInboxCore, type ConductorInboxCoreEvent } from '../../src/conductor/transition-core/index.js';
import { ledgerGet } from '../../src/conductor/transition-core/conductor-inbox-transition-core.js';
import { checkManifest, FIXTURE, MANIFEST, observe, parseLean, project, readFixture, report, LEAN_ROOT } from './trace-replay.js';
import { IdentityMap, attemptId, itemId, batchId, holdRefId, validateIdentityTable, type HoldRef } from './trace-identities.js';

const lake = spawnSync('lake', ['--version'], { cwd: LEAN_ROOT, encoding: 'utf8' });
const lakeMissing = lake.error && 'code' in lake.error && lake.error.code === 'ENOENT';

function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd: LEAN_ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}): ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout;
}

describe('shared finite trace fixture', () => {
  it('checks fixture identity domains and Unicode without changing payload encoding', () => {
    const ids = new IdentityMap({ same: 1, other: 2, '日本😀': 3 });
    expect(ids.attempt(attemptId('same'))).toBe(ids.item(itemId('same')));
    expect(ids.batch(batchId('same'))).toBe(1);
    expect(ids.item(itemId('other'))).not.toBe(ids.item(itemId('same')));
    expect(ids.item(itemId('日本😀'))).toBe(3);
    expect(() => ids.attempt(attemptId('missing'))).toThrow('missing fixture ID');
    expect(() => validateIdentityTable({ a: 1, b: 1 })).toThrow('injective');
    expect(() => validateIdentityTable({ a: -1 })).toThrow('injective');
    expect(() => validateIdentityTable({ '\ud800': 1 })).toThrow('well-formed');
    expect(() => itemId('\udc00')).toThrow('well-formed');
    expect(() => holdRefId(-1)).toThrow('invalid hold reference');
    // Independent owners may give the same spelling different meanings and numbers.
    expect(new IdentityMap({ same: 9 }).attempt(attemptId('same'))).not.toBe(ids.attempt(attemptId('same')));
  });

  it('rejects colliding and malformed fixture tables before replay', () => {
    const fixture = structuredClone(readFixture());
    const dir = mkdtempSync(join(tmpdir(), 'conductor-id-validation-'));
    try {
      const path = join(dir, 'fixture.json');
      fixture.cases[0]!.ids = { a: 1, b: 1 };
      writeFileSync(path, JSON.stringify(fixture));
      expect(() => readFixture(path)).toThrow('injective');
      fixture.cases[0]!.ids = { '\ud800': 1 };
      writeFileSync(path, JSON.stringify(fixture));
      expect(() => readFixture(path)).toThrow('well-formed');
      fixture.cases[0]!.ids = { valid: 1 };
      const first = fixture.cases[0]!.steps[0]!;
      if (first.event.type !== 'send.requested') throw new Error('send fixture changed');
      first.event = { ...first.event, attemptId: '\ud800' };
      writeFileSync(path, JSON.stringify(fixture));
      expect(() => readFixture(path)).toThrow('well-formed');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('preserves identity across restore, equal cross-kind strings and stale attempts', () => {
    const c = structuredClone(readFixture().cases.find(entry => entry.id === 'budget-threshold-prefix-and-resend')!);
    c.id = 'identity-collision-by-kind';
    c.ids = { '日本😀': 1, stale: 2 };
    c.steps = [
      { type: 'inbox.restore', pendingItems: [{ id: '日本😀', holdClass: 'ordinary', payload: {} }],
        deliveryUnknownBatches: [{ id: '日本😀', itemIds: ['日本😀'], automaticRetryBudgetUnits: 0, processResumeNotice: {} }],
        sizeBlockedBatches: [], dispatchHold: false },
      { type: 'inbox.batch.start', batchId: '日本😀', attemptId: '日本😀', reason: 'restartRecovery' },
      { type: 'inbox.send.invoked', attemptId: 'stale' },
      { type: 'inbox.send.invoked', attemptId: '日本😀' },
      { type: 'inbox.send.result', attemptId: '日本😀', outcome: 'deliveryUnknown' },
    ].map(event => ({ event: event as ConductorInboxCoreEvent, expected: null })) as typeof c.steps;
    let state = createConductorInboxCoreState();
    for (const step of c.steps) {
      const transition = stepConductorInboxCore(state, step.event as ConductorInboxCoreEvent, false);
      state = transition.state;
      step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
    }
    const fixture = { version: 1 as const, cases: [c] };
    const dir = mkdtempSync(join(tmpdir(), 'conductor-identities-'));
    try {
      const path = join(dir, 'fixture.json');
      writeFileSync(path, JSON.stringify(fixture));
      const loaded = readFixture(path);
      const lean = parseLean(run(resolveBinary(), [path]), loaded);
      const rows = observe(loaded, lean);
      expect(rows.map(row => row.tsExpected)).toEqual(Array(5).fill('equal'));
      expect(rows.map(row => row.comparison)).toEqual(Array(5).fill('equal'));
      expect(lean.cases[0]!.steps[2]!.effects).toEqual([]);
      expect(lean.cases[0]!.steps[3]!.effects).not.toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('validates pinned files and separately replays all TS expected states and effects', () => {
    checkManifest();
    const fixture = readFixture();
    const rows = observe(fixture);
    expect(rows.length).toBeGreaterThan(0);
    // Semantic disagreements are reported, not made a merge gate.
    if (lakeMissing) {
      console.info('Lean comparison skipped: lake is not installed or not on PATH');
      report(rows);
    }
  });

  it.skipIf(Boolean(lakeMissing))('preserves the opaque initial conductor gate projection', () => {
    run('lake', ['build', '--wfail', 'conductorTrace']);
    const dir = mkdtempSync(join(tmpdir(), 'conductor-gate-domain-'));
    try {
      const gates = [[], [{ kind: 'ackPending', batchId: 'not-mapped' }],
        [{ kind: 'unrecognised', batchId: 'not-mapped' }], [null, 42]];
      const cases = gates.map((stopGates, i) => ({
        id: `gate-${i}`, projection: 'conductor', ids: { attempt: 1 },
        initial: { durableInbox: { stopGates } },
        steps: [
          { event: { type: 'send.requested', attemptId: 'attempt', payload: {} } },
          { event: { type: 'session.executionShutdownObserved' } },
          { event: { type: 'agent.availability', available: false } },
        ],
      }));
      const path = join(dir, 'fixture.json');
      writeFileSync(path, JSON.stringify({ version: 1, cases }));
      const output = JSON.parse(run(resolveBinary(), [path]));
      for (const [i, result] of output.cases.entries()) {
        expect(result.steps.map((step: { status: string }) => step.status)).toEqual(['calculated', 'calculated', 'unsupported']);
        expect(result.steps[0].candidates[0].state.inboxBlocked).toBe(i !== 0);
        expect(result.steps[0].candidates[0].effects).toHaveLength(i === 0 ? 1 : 0);
        expect(result.steps[1].candidates[0].state.inboxBlocked).toBe(i !== 0);
        expect(result.steps[1].candidates[0].state.executionShutdownObserved).toBe(true);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('compares a composed inbox and conductor trace', () => {
    const lean = JSON.parse(run('lake', ['env', 'lean', 'Ensemble/Oracle/ComposedInboxExample.lean']));
    const fixture = readFixture();
    const budget = fixture.cases.find(c => c.id === 'budget-threshold-prefix-and-resend')!;
    const send = fixture.cases.find(c => c.id === 'send-lease-and-rejected-second-send')!;
    const events = [budget.steps[0]!.event, budget.steps[1]!.event, budget.steps[2]!.event,
      budget.steps[5]!.event, send.steps[0]!.event];
    let state = createConductorCoreState({});
    const actual = events.map(event => {
      const transition = stepConductorCore(state, event);
      state = transition.state;
      const start = transition.effects.find(effect => effect.kind === 'action' && effect.action.type === 'startInboxBatchSend');
      return {
        lease: state.lease !== undefined,
        started: state.sendStartedAttemptId !== undefined,
        blocked: state.durableInbox.stopGates.length > 0,
        hold: state.dispatchHold,
        units: state.durableInbox.batches.map(batch => ledgerGet(state.durableInbox.budget, { scope: batch.scope, id: batch.id })),
        notice: start?.kind === 'action' && start.action.type === 'startInboxBatchSend'
          ? start.action.processResumeNotice ?? null : null,
        normalStart: transition.effects.some(effect => effect.kind === 'action' && effect.action.type === 'startSend'),
      };
    });
    expect(actual).toEqual(lean);
  });

  it('compares complete snapshots in boundary wire form', () => {
    const c = structuredClone(readFixture().cases[0]!);
    const event = c.steps[0]!.event;
    if (event.type !== 'send.requested') throw new Error('unexpected fixture event');
    c.steps[0]!.event = { ...event, payload: Object.assign(Object.create(null), { missing: undefined, negativeZero: -0, text: '\ud800' }) };
    let state = createConductorCoreState(c.initial);
    for (const step of c.steps) {
      const transition = stepConductorCore(state, step.event);
      state = transition.state;
      step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
    }
    const snapshot = decodeBoundaryValue(c.steps[0]!.expected) as { state: { lease: { payload: Record<string, unknown> } } };
    const payload = snapshot.state.lease.payload;
    expect(Object.getPrototypeOf(payload)).toBeNull();
    expect(Object.hasOwn(payload, 'missing')).toBe(true);
    expect(Object.is(payload.negativeZero, -0)).toBe(true);
    expect(payload.text).toBe('\ud800');
    expect(observe({ version: 1, cases: [c] }).every(row => row.tsExpected === 'equal')).toBe(true);
    delete payload.missing;
    c.steps[0]!.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(snapshot)));
    expect(observe({ version: 1, cases: [c] })[0]?.tsExpected).toBe('different');
  });

  it('treats source drift as an infrastructure error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-trace-'));
    try {
      const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
      manifest.sha256['packages/core/src/conductor/transition-core/boundary-value.ts'] = 'incorrect';
      const path = join(dir, 'manifest.json');
      writeFileSync(path, JSON.stringify(manifest));
      expect(() => checkManifest(path)).toThrow('source drift');
      writeFileSync(path, '{broken');
      expect(() => readFixture(path)).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('actually detects equality, changed values, unsupported steps, and lost continuity', () => {
    const fixture = readFixture();
    // Use an independent in-memory snapshot so a real snapshot difference is
    // reported by the comparison, rather than failing this protocol test.
    const c = structuredClone(fixture.cases[0]!);
    let state = createConductorCoreState(c.initial);
    for (const step of c.steps) {
      const transition = stepConductorCore(state, step.event);
      state = transition.state;
      step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
    }
    const expected = decodeBoundaryValue(c.steps[0]!.expected) as { state: { lease: { payload: unknown } } };
    const fake = {
      version: 1,
      cases: [{ id: c.id, steps: [
        { status: 'calculated', candidates: [{ id: 1, parent: 0, lastResult: null, state: { lease: { attempt: 1, payload: expected.state.lease.payload }, agentAvailable: true, started: null, lastFailureClass: null, shutdown: false, shutdownMode: null, executionShutdownObserved: false, inboxBlocked: false }, effects: [{ type: 'startSend', attempt: 1, payload: expected.state.lease.payload }] }] },
        { status: 'calculated', candidates: [{ id: 2, parent: 1, lastResult: null, state: { lease: { attempt: 1, payload: expected.state.lease.payload }, agentAvailable: true, started: null, lastFailureClass: null, shutdown: false, shutdownMode: null, executionShutdownObserved: false, inboxBlocked: false }, effects: [] }] },
      ] }],
    };
    const parsed = parseLean(JSON.stringify(fake), { version: 1, cases: [c] });
    expect(observe({ version: 1, cases: [c] }, parsed).map(r => r.comparison)).toEqual(['equal', 'equal']);
    for (const status of ['unsupported', 'unmapped']) {
      const damaged = JSON.parse(JSON.stringify(fake));
      damaged.cases[0].steps[0] = { status, reason: 'damaged output' };
      expect(() => parseLean(JSON.stringify(damaged), { version: 1, cases: [c] })).toThrow('expected calculated');
    }
    const wrongEffect = JSON.parse(JSON.stringify(fake));
    wrongEffect.cases[0].steps[0].candidates[0].effects = [{ type: 'persistInboxItem', item: { id: 1, payload: null } }];
    expect(() => parseLean(JSON.stringify(wrongEffect), { version: 1, cases: [c] })).toThrow('Lean conductor effect: invalid type');
    fake.cases[0]!.steps[0]!.candidates[0]!.state.agentAvailable = false;
    const changed = parseLean(JSON.stringify(fake), { version: 1, cases: [c] });
    expect(observe({ version: 1, cases: [c] }, changed)[0]?.comparison).toBe('different');
    const altered = structuredClone(c);
    const alteredExpected = decodeBoundaryValue(altered.steps[0]!.expected) as { effects: unknown[] };
    alteredExpected.effects = [];
    altered.steps[0]!.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(alteredExpected)));
    expect(observe({ version: 1, cases: [altered] })[0]?.tsExpected).toBe('different');
    const selection = structuredClone(fixture.cases.find(item => item.id === 'selection-shutdown-before-send')!);
    delete selection.holdRefs;
    const disconnected = { version: 1, cases: [{ id: selection.id, steps: [
      { status: 'unsupported', reason: 'not modelled' },
      { status: 'unmapped', reason: 'continuity lost' },
      { status: 'unmapped', reason: 'continuity lost' },
    ] }] };
    const parsedDisconnected = parseLean(JSON.stringify(disconnected), { version: 1, cases: [selection] });
    expect(observe({ version: 1, cases: [selection] }, parsedDisconnected).map(r => r.comparison))
      .toEqual(['unsupported', 'unmapped', 'unmapped']);
    expect(observe({ version: 1, cases: [selection] }, parsedDisconnected)[0]?.causeClassification).toBe('pending');
    for (const [index, status, expectedStatus] of [[0, 'unmapped', 'unsupported'], [1, 'unsupported', 'unmapped'], [2, 'calculated', 'unmapped']] as const) {
      const damaged = structuredClone(disconnected);
      damaged.cases[0]!.steps[index]!.status = status;
      expect(() => parseLean(JSON.stringify(damaged), { version: 1, cases: [selection] })).toThrow(`expected ${expectedStatus}`);
    }
    expect(() => parseLean('{bad', fixture)).toThrow();
    const wrong = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    expect(() => parseLean(JSON.stringify(wrong), fixture)).toThrow();
    const malformedProjection = structuredClone(fake);
    delete (malformedProjection.cases[0]!.steps[0]!.candidates[0]!.state as { shutdown?: boolean }).shutdown;
    expect(() => parseLean(JSON.stringify(malformedProjection), { version: 1, cases: [c] })).toThrow();
  });

  it.skipIf(Boolean(lakeMissing))('independently checks candidate lineage and observation mutations', () => {
    run('lake', ['build', '--wfail', 'conductorTrace']);
    const fixture = readFixture();
    const output = run(resolveBinary(), [FIXTURE]);
    const real = JSON.parse(output);
    const index = fixture.cases.findIndex(c => c.id === 'failure-and-stale-reconnect');
    expect(index).toBeGreaterThanOrEqual(0);
    const trace = fixture.cases[index]!;
    const attempt = trace.ids['send-a']!;

    // This finite fixture has one accepted non-completed result. Assert both
    // classifications and their parent-linked continuation, independently of observe.
    const checkHistory = (parsed: ReturnType<typeof parseLean>) => {
      const steps = parsed.cases[index]!.steps;
      const before = steps[1]!.candidates!;
      let previous = new Map(before.map(candidate => [candidate.id, candidate]));
      for (const si of [2, 3, 4]) {
        const candidates = steps[si]!.candidates!;
        expect(candidates).toHaveLength(2);
        expect(candidates.map(candidate => candidate.lastResult?.outcome).sort()).toEqual(['failed', 'unknown']);
        for (const candidate of candidates) {
          expect(candidate.lastResult?.attempt).toBe(attempt);
          const parent = previous.get(candidate.parent);
          expect(parent).toBeDefined();
          if (si > 2) expect(candidate.lastResult).toEqual(parent!.lastResult);
        }
        previous = new Map(candidates.map(candidate => [candidate.id, candidate]));
      }
    };
    const parsed = parseLean(output, fixture);
    checkHistory(parsed);
    // Build artificial equal projections for the protocol tests. Do not make
    // the live TS / Lean semantic comparison an assertion or a merge gate.
    const artificial = structuredClone(real);
    let tsState = createConductorCoreState(trace.initial);
    for (let si = 0; si < trace.steps.length; si++) {
      const event = trace.steps[si]!.event;
      const transition = stepConductorCore(tsState, event);
      tsState = transition.state;
      const projection = project(trace, event, transition);
      if (!projection) throw new Error('synthetic projection unavailable');
      for (const candidate of artificial.cases[index].steps[si].candidates) {
        candidate.state = structuredClone(projection.state);
        candidate.effects = structuredClone(projection.effects);
      }
    }
    const rows = observe(fixture, parseLean(JSON.stringify(artificial), fixture));
    const sendRows = rows.filter(row => row.trace === trace.id);
    expect(sendRows.slice(2).every(row => row.resultClassification === 'unmapped' &&
      row.comparisonScope === '共通観測一致／結果分類未接続' && row.candidateContinuity === 'preserved')).toBe(true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const reportPath = process.env.CONDUCTOR_TRACE_REPORT;
    delete process.env.CONDUCTOR_TRACE_REPORT;
    try {
      report(rows);
      const machine = JSON.parse(String(log.mock.calls[0]![0]));
      expect(machine.rows.find((row: { trace: string; step: number }) => row.trace === trace.id && row.step === 3).comparisonScope)
        .toBe('共通観測一致／結果分類未接続');
    } finally {
      if (reportPath !== undefined) process.env.CONDUCTOR_TRACE_REPORT = reportPath;
      log.mockRestore();
    }

    const mutate = (change: (copy: any) => void) => {
      const copy = structuredClone(artificial);
      change(copy.cases[index].steps);
      return parseLean(JSON.stringify(copy), fixture);
    };
    const comparisonAt = (result: ReturnType<typeof parseLean>, step: number) =>
      observe(fixture, result).find(row => row.trace === trace.id && row.step === step)?.comparison;
    // Values remain well-typed; they are differences, not parser errors.
    for (const [si, change] of [
      [1, (candidate: any) => { candidate.state.started = trace.ids.stale; }],
      [1, (candidate: any) => { candidate.effects[0].data.sourceKey = 'other'; }],
      [2, (candidate: any) => { candidate.state.agentAvailable = !candidate.state.agentAvailable; }],
      [2, (candidate: any) => { candidate.state.lastFailureClass = 'auth'; }],
      [2, (candidate: any) => { candidate.effects[0].failureClass = 'auth'; }],
      [2, (candidate: any) => { candidate.lastResult.attempt = trace.ids.stale; }],
      [2, (candidate: any) => { candidate.lastResult.outcome = 'completed'; }],
      [2, (candidate: any) => { candidate.effects.push({ type: 'dispatched', attempt, data: { sourceKey: 'operator', events: [] } }); }],
    ] as Array<[number, (candidate: any) => void]>) {
      const modified = mutate(steps => steps[si].candidates.forEach(change));
      expect(comparisonAt(modified, si + 1)).toBe('different');
    }
    const divergent = mutate(steps => { steps[2].candidates[0].state.lastFailureClass = 'auth'; });
    expect(comparisonAt(divergent, 3)).toBe('unmapped');
    expect(comparisonAt(divergent, 4)).toBe('equal'); // the candidate states, not a reason string, determine each projection
    const lost = mutate(steps => {
      const removed = steps[3].candidates.pop();
      steps[4].candidates = steps[4].candidates.filter((candidate: any) => candidate.parent !== removed.id);
    });
    expect(comparisonAt(lost, 4)).toBe('different');
    expect(() => checkHistory(lost)).toThrow();
    const switchedAttempt = mutate(steps => { steps[3].candidates[0].lastResult.attempt = trace.ids.stale; });
    expect(comparisonAt(switchedAttempt, 4)).toBe('different');
    expect(() => checkHistory(switchedAttempt)).toThrow();
    const switchedParent = mutate(steps => {
      const [a, b] = steps[3].candidates;
      [a.parent, b.parent] = [b.parent, a.parent];
    });
    expect(() => checkHistory(switchedParent)).toThrow();
    const missingClassification = mutate(steps => { steps[2].candidates[0].lastResult.outcome = 'unknown'; });
    expect(() => checkHistory(missingClassification)).toThrow();
    const badDispatch = structuredClone(real);
    badDispatch.cases[index].steps[1].candidates[0].effects[0].data.events = 'not an array';
    expect(() => parseLean(JSON.stringify(badDispatch), fixture)).toThrow('Lean dispatched events: expected array');
    const badParent = structuredClone(real);
    badParent.cases[index].steps[3].candidates[0].parent = 999;
    expect(() => parseLean(JSON.stringify(badParent), fixture)).toThrow('Lean candidate parent missing');
    const badMetadata = structuredClone(real);
    delete badMetadata.cases[index].steps[2].candidates[0].lastResult;
    expect(() => parseLean(JSON.stringify(badMetadata), fixture)).toThrow('Lean candidate: invalid fields');
    const fakeReason = structuredClone(real);
    fakeReason.cases[index].steps[2] = { status: 'unmapped', reason: '候補の比較射影が一致しない' };
    expect(() => parseLean(JSON.stringify(fakeReason), fixture)).toThrow('expected calculated');

    // The contract permits result before started, but must not invent a dispatch.
    const early = structuredClone(trace);
    early.steps = [early.steps[0]!, early.steps[2]!];
    const variant = { version: 1 as const, cases: [early] };
    const dir = mkdtempSync(join(tmpdir(), 'conductor-trace-early-'));
    try {
      const path = join(dir, 'fixture.json');
      writeFileSync(path, JSON.stringify(variant));
      const earlyOutput = JSON.parse(run(resolveBinary(), [path]));
      const earlyParsed = parseLean(JSON.stringify(earlyOutput), variant);
      for (const candidate of earlyParsed.cases[0]!.steps[1]!.candidates!) {
        expect((candidate.effects as Array<{ type: string }>).map(effect => effect.type)).toEqual(['send.result']);
      }
      // Isolate the comparison tool from any live semantic difference.
      let earlyState = createConductorCoreState(early.initial);
      for (let si = 0; si < early.steps.length; si++) {
        const event = early.steps[si]!.event;
        const transition = stepConductorCore(earlyState, event);
        earlyState = transition.state;
        const projection = project(early, event, transition);
        if (!projection) throw new Error('synthetic early projection unavailable');
        for (const candidate of earlyOutput.cases[0].steps[si].candidates) {
          candidate.state = structuredClone(projection.state);
          candidate.effects = structuredClone(projection.effects);
        }
      }
      for (const candidate of earlyOutput.cases[0].steps[1].candidates) {
        candidate.effects.push({ type: 'dispatched', attempt, data: { sourceKey: 'operator', events: [] } });
      }
      expect(observe(variant, parseLean(JSON.stringify(earlyOutput), variant))[1]?.comparison).toBe('different');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('exposes reconnect ordering and detects mutations on every new comparison', () => {
    run('lake', ['build', '--wfail', 'conductorTrace']);
    const fixture = readFixture();
    const base = fixture.cases.find(c => c.id === 'reconnect-success-and-failure')!;
    const dir = mkdtempSync(join(tmpdir(), 'conductor-trace-reconnect-'));
    try {
      const cases = [structuredClone(base)];
      const create = (name: string, events: Parameters<typeof stepConductorCore>[1][], stopped = false) => {
        const c = structuredClone(base);
        c.id = name;
        if (stopped) c.initial = { ...c.initial, executionShutdownObserved: true };
        c.ids = { 'send-failed': 1, a: 2, b: 3, send: 4 };
        let state = createConductorCoreState(c.initial);
        c.steps = events.map(event => {
          const transition = stepConductorCore(state, event);
          state = transition.state;
          return { event, expected: JSON.parse(JSON.stringify(encodeBoundaryValue(transition))) };
        });
        return c;
      };
      cases.push(create('manual-reconnect-order-and-stale', [
        { type: 'reconnect.requested', attemptId: 'a', id: 1 },
        { type: 'reconnect.result', attemptId: 'b', succeeded: true },
        { type: 'reconnect.result', attemptId: 'a', succeeded: false },
        { type: 'reconnect.requested', attemptId: 'b', id: 2 },
        { type: 'reconnect.result', attemptId: 'a', succeeded: true },
        { type: 'reconnect.result', attemptId: 'b', succeeded: true },
        { type: 'reconnect.requested', attemptId: 'a', id: 1 },
        { type: 'reconnect.result', attemptId: 'a', succeeded: false },
      ]));
      cases.push(create('reconnect-during-send', [
        { type: 'reconnect.requested', attemptId: 'a', id: 1 },
        { type: 'reconnect.result', attemptId: 'a', succeeded: true },
        { type: 'send.requested', attemptId: 'send', id: 3, payload: { text: 'x' } },
        { type: 'reconnect.requested', attemptId: 'a', id: 1 },
        { type: 'reconnect.result', attemptId: 'a', succeeded: true },
        { type: 'send.result', attemptId: 'send', completed: true, outcome: 'completed' },
        { type: 'reconnect.requested', attemptId: 'b', id: 2 },
        { type: 'reconnect.result', attemptId: 'a', succeeded: false },
        { type: 'reconnect.result', attemptId: 'b', succeeded: true },
      ]));
      cases.push(create('execution-shutdown-initial', [
        { type: 'reconnect.requested', attemptId: 'a', id: 1 },
        { type: 'reconnect.result', attemptId: 'a', succeeded: true },
      ], true));
      const variant = { version: 1 as const, cases };
      const path = join(dir, 'fixture.json');
      writeFileSync(path, JSON.stringify(variant));
      const output = JSON.parse(run(resolveBinary(), [path]));
      const real = parseLean(JSON.stringify(output), variant);
      expect(real.cases.flatMap(c => c.steps).every(s => s.status === 'calculated')).toBe(true);
      const rows = observe(variant, real);
      const order = rows.filter(r => r.trace === 'manual-reconnect-order-and-stale');
      expect(order.map(r => r.reconnectDisposition)).toEqual([
        '要求受理', '結果無視（matching reconnect lease なし）', 'matching 結果受理', '要求受理',
        '結果無視（matching reconnect lease なし）', 'matching 結果受理', '要求受理', 'matching 結果受理',
      ]);
      const interference = rows.filter(r => r.trace === 'reconnect-during-send');
      expect(interference[3]?.reconnectDisposition).toBe('要求拒否（shutdown または lease）');
      expect(interference[4]?.reconnectDisposition).toBe('結果無視（matching reconnect lease なし）');
      const snapshot = (ci: number, si: number) => decodeBoundaryValue(cases[ci]!.steps[si]!.expected) as {
        state: { agentStatus: string; lease?: { kind: string; attemptId: string } };
        effects: unknown[];
      };
      expect(snapshot(1, 1).state.lease).toMatchObject({ kind: 'reconnect', attemptId: 'a' });
      expect(snapshot(1, 1).effects).toEqual([]);
      expect(snapshot(1, 2).state.agentStatus).toBe('failed');
      expect(snapshot(1, 4).state.lease).toMatchObject({ kind: 'reconnect', attemptId: 'b' });
      expect(snapshot(1, 4).effects).toEqual([]);
      expect(snapshot(1, 5).state.agentStatus).toBe('unknown');
      expect(snapshot(1, 7).state.agentStatus).toBe('failed');
      expect(snapshot(2, 3).state.lease).toMatchObject({ kind: 'send', attemptId: 'send' });
      expect(snapshot(2, 4).state.lease).toMatchObject({ kind: 'send', attemptId: 'send' });
      expect(snapshot(2, 4).effects).toEqual([]);
      expect(snapshot(2, 7).state.lease).toMatchObject({ kind: 'reconnect', attemptId: 'b' });
      const stopped = rows.filter(r => r.trace === 'execution-shutdown-initial');
      expect(stopped[0]?.reconnectDisposition).toBe('要求拒否（shutdown または lease）');
      expect((real.cases[3]!.steps[0]!.candidates![0]!.state as { shutdown: boolean }).shutdown).toBe(true);
      const stoppedProjection = project(cases[3]!, cases[3]!.steps[1]!.event,
        stepConductorCore(createConductorCoreState(cases[3]!.initial), cases[3]!.steps[1]!.event));
      expect((stoppedProjection?.state as { shutdown: boolean }).shutdown).toBe(true);
      // Synthetic equality isolates the comparator from any live semantic mismatch.
      for (let ci = 0; ci < cases.length; ci++) {
        const c = cases[ci]!;
        let state = createConductorCoreState(c.initial);
        for (let si = 0; si < c.steps.length; si++) {
          const event = c.steps[si]!.event;
          const transition = stepConductorCore(state, event);
          state = transition.state;
          const projection = project(c, event, transition);
          if (!projection) throw new Error('reconnect test projection unavailable');
          for (const candidate of output.cases[ci].steps[si].candidates) {
            candidate.state = structuredClone(projection.state);
            candidate.effects = structuredClone(projection.effects);
          }
        }
      }
      const synthetic = parseLean(JSON.stringify(output), variant);
      // Mutate one TS-side projected value, independently for each original reconnect step.
      for (const c of cases) for (let si = 1; si <= c.steps.length; si++) {
        const mutated = observe(variant, synthetic, (projection, trace, step) => {
          if (trace !== c.id || step !== si) return projection;
          const altered = structuredClone(projection);
          const state = altered.state as { agentAvailable: boolean };
          state.agentAvailable = !state.agentAvailable;
          return altered;
        });
        expect(mutated.find(r => r.trace === c.id && r.step === si)?.comparison).toBe('different');
      }
      // The shutdown gate itself must remain visible in both artificial stopped steps.
      for (let si = 1; si <= cases[3]!.steps.length; si++) {
        const mutated = observe(variant, synthetic, (projection, trace, step) => {
          if (trace !== 'execution-shutdown-initial' || step !== si) return projection;
          const altered = structuredClone(projection);
          (altered.state as { shutdown: boolean }).shutdown = false;
          return altered;
        });
        expect(mutated.find(r => r.trace === 'execution-shutdown-initial' && r.step === si)?.comparison).toBe('different');
      }
      for (let si = 1; si <= base.steps.length; si++) {
        const mutated = observe(variant, synthetic, (projection, trace, step) => {
          if (trace !== base.id || step !== si) return projection;
          const altered = structuredClone(projection);
          if (si === 1 || si === 3) {
            const lease = (altered.state as { lease: { attempt: number } }).lease;
            lease.attempt = lease.attempt === 2 ? 3 : 2;
          } else {
            const effect = (altered.effects as Array<{ succeeded: boolean }>)[0]!;
            effect.succeeded = !effect.succeeded;
          }
          return altered;
        });
        expect(mutated.find(r => r.trace === base.id && r.step === si)?.comparison).toBe('different');
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('retains hold reference identity and detects mutations in each newly compared step', () => {
    const fixture = readFixture();
    const lean = parseLean(run(resolveBinary(), [FIXTURE]), fixture);
    const names = ['dispatch-hold-set-release', 'held-item-release-and-reselection', 'hold-permission-stall'];
    for (const name of names) {
      const ci = fixture.cases.findIndex(c => c.id === name);
      const c = fixture.cases[ci]!;
      for (let index = 0; index < c.steps.length; index++) {
        if (lean.cases[ci]!.steps[index]!.status !== 'calculated') continue;
        const expectedState = lean.cases[ci]!.steps[index]!.candidates![0]!.state as { dispatchHold: boolean };
        const mutated = observe(fixture, lean, (value, trace, step) => {
          if (trace === name && step === index + 1) {
            const state = value.state as { dispatchHold: boolean };
            state.dispatchHold = !expectedState.dispatchHold;
          }
          return value;
        });
        expect(mutated.find(row => row.trace === name && row.step === index + 1)?.comparison).toBe('different');
      }
    }
    const ci = fixture.cases.findIndex(c => c.id === 'held-item-release-and-reselection');
    type HoldProjection = { state: { queue: number[]; held: number[] }; effects: Array<{ ids: number[] }> };
    const checkField = (step: number, change: (value: HoldProjection) => void) => {
      const mutated = observe(fixture, lean, (value, trace, n) => {
        if (trace === fixture.cases[ci]!.id && n === step) change(value as unknown as HoldProjection);
        return value;
      });
      expect(mutated.find(row => row.trace === fixture.cases[ci]!.id && row.step === step)?.comparison).toBe('different');
    };
    checkField(1, value => { value.state.queue = [2]; });
    // The old buffer supplies an external queue copy; the fixed adapter cannot
    // establish ownership from it. Do not treat its continuation as compared.
    expect(lean.cases[ci]!.steps.map(step => step.status))
      .toEqual(['calculated', 'unsupported', 'unmapped', 'unmapped']);
    const invalid = structuredClone(fixture);
    invalid.cases[ci]!.holdRefs!.eventQueues['2'] = [1];
    expect(() => observe(invalid)).toThrow('not injective');
  });

  it.skipIf(Boolean(lakeMissing))('compares an owned held batch from initial state and detects a partial-selection mutation', () => {
    const c = structuredClone(readFixture().cases.find(item => item.id === 'held-item-release-and-reselection')!);
    const buffer = c.steps[1]!.event;
    if (buffer.type !== 'dispatchHold.buffer') throw new Error('hold fixture changed');
    const first = structuredClone(buffer.queue[0]!);
    const second = structuredClone(buffer.queue[0]!);
    c.id = 'owned-held-release-and-selection';
    c.initial = { dispatchHold: true, queue: [], heldEvents: [first, second] };
    c.holdRefs = { initialQueue: [], initialHeld: [2, 3], eventQueues: {} };
    c.steps = [c.steps[2]!, c.steps[3]!];
    let state = createConductorCoreState(c.initial);
    for (const step of c.steps) {
      const transition = stepConductorCore(state, step.event);
      state = transition.state;
      step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
    }
    const fixture = { version: 1 as const, cases: [c] };
    const dir = mkdtempSync(join(tmpdir(), 'owned-hold-'));
    try {
      const path = join(dir, 'fixture.json');
      writeFileSync(path, JSON.stringify(fixture));
      const lean = parseLean(run(resolveBinary(), [path]), fixture);
      expect(lean.cases[0]!.steps.map(step => step.status)).toEqual(['calculated', 'calculated']);
      expect(observe(fixture, lean).map(row => row.comparison)).toEqual(['equal', 'equal']);
      const changes: Array<[number, (projection: { state: any; effects: any }) => void]> = [
        [1, value => { value.state.held = []; }],
        [1, value => { value.state.held = [3, 2]; }],
        [2, value => { value.effects[0].ids = [2]; }],
        [2, value => { value.effects[1].ids = [2]; }],
      ];
      for (const [target, change] of changes) {
        const mutated = observe(fixture, lean, (projection, _trace, step) => {
          if (step === target) change(projection);
          return projection;
        });
        expect(mutated[target - 1]!.comparison).toBe('different');
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('reports a simulated partial selection inside the input domain as different', () => {
    const c = structuredClone(readFixture().cases.find(item => item.id === 'held-item-release-and-reselection')!);
    const buffer = c.steps[1]!.event;
    if (buffer.type !== 'dispatchHold.buffer') throw new Error('hold fixture changed');
    const held = [structuredClone(buffer.queue[0]!), structuredClone(buffer.queue[0]!)];
    c.initial = { dispatchHold: true, queue: [], heldEvents: held };
    c.holdRefs = { initialQueue: [], initialHeld: [2, 3], eventQueues: {} };
    c.steps = [c.steps[2]!, c.steps[3]!];
    let state = createConductorCoreState(c.initial);
    for (const step of c.steps) {
      const transition = stepConductorCore(state, step.event); state = transition.state;
      step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
    }
    const fixture = { version: 1 as const, cases: [c] };
    const dir = mkdtempSync(join(tmpdir(), 'hold-partial-'));
    try {
      const path = join(dir, 'fixture.json'); writeFileSync(path, JSON.stringify(fixture));
      const parsed = parseLean(run(resolveBinary(), [path]), fixture);
      expect(parsed.cases[0]!.steps[1]!.status).toBe('calculated');
      const rows = observe(fixture, parsed, (value, _trace, step) => {
        if (step === 2) (value.effects as Array<{ ids: number[] }>)[0]!.ids = [2];
        return value;
      });
      expect(rows[1]!.comparison).toBe('different');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('leaves held partial selection unmapped from the pre-state, not the result', () => {
    const c = structuredClone(readFixture().cases.find(item => item.id === 'held-item-release-and-reselection')!);
    const initialBuffer = c.steps[1]!.event;
    if (initialBuffer.type !== 'dispatchHold.buffer') throw new Error('hold fixture changed');
    c.initial = { dispatchHold: true, queue: [], heldEvents: [structuredClone(initialBuffer.queue[0]!)], autonomousTurns: 5 };
    c.holdRefs = { initialQueue: [], initialHeld: [2], eventQueues: {} };
    c.steps = [c.steps[2]!, c.steps[3]!];
    let state = createConductorCoreState(c.initial);
    for (const step of c.steps) {
      const transition = stepConductorCore(state, step.event); state = transition.state;
      step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
    }
    const fixture = { version: 1 as const, cases: [c] };
    const dir = mkdtempSync(join(tmpdir(), 'hold-domain-'));
    try {
      const path = join(dir, 'fixture.json'); writeFileSync(path, JSON.stringify(fixture));
      const parsed = parseLean(run(resolveBinary(), [path]), fixture);
      const rows = observe(fixture, parsed);
      expect(parsed.cases[0]!.steps.map(step => step.status)).toEqual(['calculated', 'unsupported']);
      expect(rows[1]!.comparison).toBe('unsupported');
      expect(rows[0]!.candidates![0]!.state).toMatchObject({ dispatchHold: false, held: [2], autonomousTurns: 5 });
      c.initial = { ...c.initial, autonomousTurns: 0 };
      const event = c.steps[1]!.event;
      if (event.type !== 'dispatch.schedule') throw new Error('hold fixture changed');
      c.steps[1]!.event = { ...event, input: { ...event.input, maxTurns: -1 } };
      state = createConductorCoreState(c.initial);
      for (const step of c.steps) {
        const transition = stepConductorCore(state, step.event); state = transition.state;
        step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
      }
      writeFileSync(path, JSON.stringify(fixture));
      const unmappable = parseLean(run(resolveBinary(), [path]), fixture);
      expect(unmappable.cases[0]!.steps[1]!.status).toBe('unsupported');
      expect(unmappable.cases[0]!.steps[1]!.reason).toContain('非負整数');
      expect(observe(fixture, unmappable)[1]!.comparison).toBe('unsupported');
      c.initial = { ...c.initial, autonomousTurns: -1 };
      state = createConductorCoreState(c.initial);
      for (const step of c.steps) {
        const transition = stepConductorCore(state, step.event); state = transition.state;
        step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
      }
      writeFileSync(path, JSON.stringify(fixture));
      const badInitial = parseLean(run(resolveBinary(), [path]), fixture);
      expect(observe(fixture, badInitial).map(row => row.comparison)).toEqual(['unmapped', 'unmapped']);
      expect(badInitial.cases[0]!.steps[0]!.reason).toContain('初期 hold');
      const bufferCase = structuredClone(readFixture().cases.find(item => item.id === 'held-item-release-and-reselection')!);
      const buffer = bufferCase.steps[1]!.event;
      if (buffer.type !== 'dispatchHold.buffer') throw new Error('hold fixture changed');
      bufferCase.steps[1]!.event = { ...buffer, queue: [...buffer.queue, { type: 'permission.pending', permission: {
        id: 'p', workerId: 'worker', createdAt: 1, request: { toolName: 'shell', sessionId: 's', raw: null },
      } }] };
      bufferCase.holdRefs!.eventQueues['2'] = [2, 3];
      state = createConductorCoreState(bufferCase.initial);
      for (const step of bufferCase.steps) {
        const transition = stepConductorCore(state, step.event); state = transition.state;
        step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
      }
      const bufferFixture = { version: 1 as const, cases: [bufferCase] };
      writeFileSync(path, JSON.stringify(bufferFixture));
      const unknownKind = parseLean(run(resolveBinary(), [path]), bufferFixture);
      expect(unknownKind.cases[0]!.steps.map(step => step.status)).toEqual(['calculated', 'unsupported', 'unmapped', 'unmapped']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('detects a single-field mutation at each newly comparable shutdown step', () => {
    const fixture = readFixture();
    const raw = JSON.parse(run(resolveBinary(), [FIXTURE]));
    const targets = ['shutdown-after-lease-before-start', 'selection-shutdown-before-send'];
    for (const name of targets) {
      const ci = fixture.cases.findIndex(c => c.id === name); const c = fixture.cases[ci]!;
      let state = createConductorCoreState(c.initial);
      const refs = c.holdRefs ? new WeakMap<object, HoldRef>() : undefined;
      c.initial.queue?.forEach((item, index) => refs?.set(item, holdRefId(c.holdRefs!.initialQueue[index]!)));
      let lastResult: { attempt: number; outcome: 'completed' } | null = null;
      raw.cases[ci].steps = c.steps.map((step, si) => {
        const transition = stepConductorCore(state, step.event); state = transition.state;
        if (step.event.type === 'send.result' && step.event.completed) {
          lastResult = { attempt: c.ids[step.event.attemptId]!, outcome: 'completed' };
        }
        const projection = project(c, step.event, transition, refs);
        if (!projection) throw new Error('synthetic projection unavailable');
        return { status: 'calculated', candidates: [{ id: si + 1, parent: si,
          lastResult, state: projection.state, effects: projection.effects }] };
      });
    }
    const artificial = parseLean(JSON.stringify(raw), fixture);
    for (const [name, steps] of [['shutdown-after-lease-before-start', [2, 3, 4]], ['selection-shutdown-before-send', [1, 2, 3]]] as const) {
      for (const index of steps) {
        const changed = observe(fixture, artificial, (value, trace, step) => {
          if (trace === name && step === index) {
            const state = value.state as { agentAvailable: boolean }; state.agentAvailable = !state.agentAvailable;
          }
          return value;
        });
        expect(changed.find(row => row.trace === name && row.step === index)?.comparison).toBe('different');
      }
    }
    for (const effectIndex of [0, 1]) {
      const changed = observe(fixture, artificial, (value, trace, step) => {
        if (trace === 'selection-shutdown-before-send' && step === 1) {
          (value.effects as Array<{ ids: number[] }>)[effectIndex]!.ids = [99];
        }
        return value;
      });
      expect(changed.find(row => row.trace === 'selection-shutdown-before-send' && row.step === 1)?.comparison).toBe('different');
    }
  });

  it.skipIf(Boolean(lakeMissing))('distinguishes shutdown inputs, mode and repeated observation', () => {
    const template = structuredClone(readFixture().cases.find(c => c.id === 'shutdown-after-lease-before-start')!);
    const scenarios = [
      ['request-first', [{ type: 'session.shutdown', mode: 'close' }, { type: 'session.shutdown', mode: 'signal' },
        { type: 'session.executionShutdownObserved' }, { type: 'session.executionShutdownObserved' }]],
      ['observation-first', [{ type: 'session.executionShutdownObserved' }, { type: 'session.shutdown', mode: 'exit' },
        { type: 'session.executionShutdownObserved' }]],
    ] as const;
    const cases = scenarios.map(([name, events]) => {
      const c = structuredClone(template);
      c.id = name;
      c.steps = events.map(event => ({ event, expected: null }));
      let state = createConductorCoreState(c.initial);
      for (const step of c.steps) {
        const transition = stepConductorCore(state, step.event); state = transition.state;
        step.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(transition)));
      }
      return c;
    });
    const tsRows = cases.map(c => c.steps.map(step => decodeBoundaryValue(step.expected) as {
      state: { shutdownMode?: string; executionShutdownObserved?: boolean }; effects: Array<{ kind: string; action?: { type: string } }>;
    }));
    expect(tsRows[0]!.map(row => row.state.shutdownMode)).toEqual(['close', 'close', 'close', 'close']);
    expect(tsRows[0]!.map(row => row.state.executionShutdownObserved === true)).toEqual([false, false, true, true]);
    expect(tsRows[1]!.map(row => row.state.shutdownMode ?? null)).toEqual([null, 'exit', 'exit']);
    expect(tsRows[1]!.map(row => row.state.executionShutdownObserved === true)).toEqual([true, true, true]);
    const actions = (row: typeof tsRows[number][number]) => row.effects.filter(effect => effect.kind === 'action').map(effect => effect.action?.type);
    expect(tsRows[0]!.map(actions)).toEqual([[], [], ['stopExecution'], ['stopExecution']]);
    expect(tsRows[1]!.map(actions)).toEqual([['stopExecution'], [], ['stopExecution']]);
    const fixture = { version: 1 as const, cases };
    const dir = mkdtempSync(join(tmpdir(), 'shutdown-order-'));
    try {
      const path = join(dir, 'fixture.json'); writeFileSync(path, JSON.stringify(fixture));
      const raw = JSON.parse(run(resolveBinary(), [path]));
      const parsed = parseLean(JSON.stringify(raw), fixture);
      const a = parsed.cases[0]!.steps.map(s => s.candidates![0]!);
      const b = parsed.cases[1]!.steps.map(s => s.candidates![0]!);
      expect(a.map(x => x.state)).toMatchObject([
        { shutdown: true, shutdownMode: 'close', executionShutdownObserved: false },
        { shutdown: true, shutdownMode: 'close', executionShutdownObserved: false },
        { shutdown: true, shutdownMode: 'close', executionShutdownObserved: true },
        { shutdown: true, shutdownMode: 'close', executionShutdownObserved: true },
      ]);
      expect(b.map(x => x.state)).toMatchObject([
        { shutdown: true, shutdownMode: null, executionShutdownObserved: true },
        { shutdown: true, shutdownMode: 'exit', executionShutdownObserved: true },
        { shutdown: true, shutdownMode: 'exit', executionShutdownObserved: true },
      ]);
      expect(a.map(x => x.effects)).toEqual([[], [], [{ type: 'stopExecution' }], [{ type: 'stopExecution' }]]);
      expect(b.map(x => x.effects)).toEqual([[{ type: 'stopExecution' }], [], [{ type: 'stopExecution' }]]);
      // Artificially equal projections test the comparator without making runtime agreement a gate.
      for (let ci = 0; ci < cases.length; ci++) {
        const c = cases[ci]!; let state = createConductorCoreState(c.initial);
        for (let si = 0; si < c.steps.length; si++) {
          const transition = stepConductorCore(state, c.steps[si]!.event); state = transition.state;
          const p = project(c, c.steps[si]!.event, transition)!;
          raw.cases[ci].steps[si].candidates[0].state = p.state;
          raw.cases[ci].steps[si].candidates[0].effects = p.effects;
        }
      }
      const artificial = parseLean(JSON.stringify(raw), fixture);
      const mutate = (name: string, step: number, field: 'shutdownMode' | 'executionShutdownObserved' | 'effect') => {
        const rows = observe(fixture, artificial, (value, trace, index) => {
          if (trace !== name || index !== step) return value;
          if (field === 'effect') value.effects = [];
          else if (field === 'shutdownMode') (value.state as { shutdownMode: string | null }).shutdownMode = 'signal';
          else (value.state as { executionShutdownObserved: boolean }).executionShutdownObserved = false;
          return value;
        });
        expect(rows.find(row => row.trace === name && row.step === step)?.comparison).toBe('different');
      };
      mutate('request-first', 2, 'shutdownMode');
      mutate('request-first', 3, 'executionShutdownObserved');
      mutate('request-first', 4, 'effect');
      mutate('observation-first', 1, 'effect');
      mutate('observation-first', 2, 'shutdownMode');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('limits operator selection using the input state, not the selected result', () => {
    const base = structuredClone(readFixture().cases.find(c => c.id === 'selection-shutdown-before-send')!);
    const cases = [base, structuredClone(base), structuredClone(base), structuredClone(base), structuredClone(base)];
    cases.forEach((c, i) => { c.id = `operator-domain-${i}`; c.steps = [c.steps[0]!]; });
    const original = base.initial.queue![0]!;
    if (original.type !== 'operator.message') throw new Error('selection fixture changed');
    cases[1]!.initial = { ...cases[1]!.initial, queue: [original, structuredClone(original)] }; cases[1]!.holdRefs!.initialQueue = [1, 2];
    cases[2]!.initial = { ...cases[2]!.initial, heldEvents: [structuredClone(original)] }; cases[2]!.holdRefs!.initialHeld = [2];
    cases[3]!.initial = { ...cases[3]!.initial, queue: [{ ...original, delivery: 'idle' }] };
    const select = cases[4]!.steps[0]!.event;
    if (select.type !== 'dispatch.schedule') throw new Error('selection fixture changed');
    cases[4]!.steps[0]!.event = { ...select, input: { ...select.input, maxOperatorInputBytes: 0 } };
    for (const c of cases) {
      const t = stepConductorCore(createConductorCoreState(c.initial), c.steps[0]!.event);
      c.steps[0]!.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(t)));
    }
    const fixture = { version: 1 as const, cases }; const dir = mkdtempSync(join(tmpdir(), 'operator-domain-'));
    try {
      const path = join(dir, 'fixture.json'); writeFileSync(path, JSON.stringify(fixture));
      const parsed = parseLean(run(resolveBinary(), [path]), fixture);
      expect(parsed.cases.map(c => c.steps[0]!.status)).toEqual(['calculated', 'unsupported', 'unsupported', 'unsupported', 'unsupported']);
      expect(observe(fixture, parsed).slice(1).map(row => row.comparison)).toEqual(['unsupported', 'unsupported', 'unsupported', 'unsupported']);
      // null is not a typed schedule option; make sure the oracle does not silently treat it as absent.
      const nullOption = structuredClone(base) as unknown as { steps: Array<{ event: { input: { maxOperatorInputBytes?: unknown } } }> };
      nullOption.steps[0]!.event.input.maxOperatorInputBytes = null;
      writeFileSync(path, JSON.stringify({ version: 1, cases: [nullOption] }));
      const nullOutput = JSON.parse(run(resolveBinary(), [path]));
      expect(nullOutput.cases[0].steps[0].status).toBe('unsupported');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('keeps inbox budget protocol errors and unsupported steps distinct', () => {
    run('lake', ['build', '--wfail', 'conductorTrace']);
    const fixture = readFixture();
    const output = JSON.parse(run(resolveBinary(), [FIXTURE]));
    const ci = fixture.cases.findIndex(c => c.id === 'budget-threshold-prefix-and-resend');
    const broken = structuredClone(output);
    broken.cases[ci].steps[5].state.gates[0].reason = 'unknown';
    expect(() => parseLean(JSON.stringify(broken), fixture)).toThrow('Lean gate reason');
    const variant = structuredClone(fixture.cases[ci]!);
    variant.steps[0]!.event = { type: 'inbox.accept', item: { id: 'i', holdClass: 'ordinary', payload: null } };
    const single = { version: 1 as const, cases: [variant] };
    const dir = mkdtempSync(join(tmpdir(), 'conductor-trace-inbox-budget-'));
    try {
      const path = join(dir, 'fixture.json'); writeFileSync(path, JSON.stringify(single));
      const parsed = parseLean(run(resolveBinary(), [path]), single);
      expect(parsed.cases[0]!.steps.map(step => step.status)).toEqual([
        'unsupported', ...Array(variant.steps.length - 1).fill('unmapped'),
      ]);
      expect(observe(single, parsed).map(row => row.comparison)).toEqual([
        'unsupported', ...Array(variant.steps.length - 1).fill('unmapped'),
      ]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(Boolean(lakeMissing))('detects inbox budget mutations where comparable and exposes original trace gaps', () => {
    run('lake', ['build', '--wfail', 'conductorTrace']);
    const fixture = readFixture();
    const parsed = parseLean(run(resolveBinary(), [FIXTURE]), fixture);
    const baseline = observe(fixture, parsed).filter(row => row.trace.startsWith('budget-'));
    const mutated = observe(fixture, parsed, (value, trace) => {
      if (!trace.startsWith('budget-')) return value;
      const copy = structuredClone(value);
      const state = copy.state as { hold: boolean };
      state.hold = !state.hold;
      expect(copy.state).not.toEqual(value.state);
      return copy;
    }).filter(row => row.trace.startsWith('budget-'));
    expect(baseline.length).toBeGreaterThan(0);
    expect(mutated).toHaveLength(baseline.length);
    baseline.forEach((row, index) => {
      if (row.comparison === 'equal') expect(mutated[index]!.comparison).toBe('different');
      else expect(mutated[index]!.comparison).toBe(row.comparison);
    });
    // The fixed Lean fixture adapter cannot recover a generation from an old
    // initial active attempt; retain the unsupported boundary and continuity loss.
    expect(baseline.filter(row => row.trace === 'budget-multiple-gates-pending-discard').map(row => row.comparison))
      .toEqual(['equal', 'equal', 'unsupported', 'unmapped', 'unmapped', 'unmapped', 'unmapped', 'unmapped']);
    expect(baseline.filter(row => row.trace === 'budget-ack-clear-reasons').map(row => row.comparison))
      .toEqual(['equal', 'equal', 'equal', 'equal', 'unsupported']);

    type BudgetProjection = { gates: Array<{ batch: number; reason: string }>;
      batches: Array<{ units: number; attempt: { invoked: boolean }; items: number[] }>;
      items: Array<{ id: number }> };
    type BudgetEffect = { reason: string | null };
    // Preserve the original same-trace mutation positions as an explicit gap.
    // The transform cannot run after the initial attempt loses its generation;
    // these checks do not claim that the mutations are detected.
    const unavailableMutations: Array<[number, (state: BudgetProjection) => void]> = [
      [3, state => { state.batches[1].units++; }],
      [3, state => { state.batches[1].attempt.invoked = false; }],
      [3, state => { state.batches[1].items[0]++; }],
      [6, state => { state.gates.pop(); }],
    ];
    for (const [stage, mutate] of unavailableMutations) {
      let reached = false;
      const rows = observe(fixture, parsed, (value, trace, step) => {
        if (trace === 'budget-multiple-gates-pending-discard' && step === stage) {
          reached = true;
          const copy = structuredClone(value);
          mutate(copy.state as unknown as BudgetProjection);
          return copy;
        }
        return value;
      });
      expect(reached).toBe(false);
      expect(rows.find(row => row.trace === 'budget-multiple-gates-pending-discard' && row.step === stage)?.comparison)
        .toBe(stage === 3 ? 'unsupported' : 'unmapped');
    }
    const mutations: Array<[string, number, (state: BudgetProjection, effects: BudgetEffect[]) => void]> = [
      ['budget-threshold-prefix-and-resend', 3, state => { state.gates.push({ batch: 1, reason: 'retryExhausted' }); }],
      ['budget-threshold-prefix-and-resend', 4, state => { state.batches[0].attempt.invoked = false; }],
      ['budget-threshold-prefix-and-resend', 6, state => { state.batches[0].units++; }],
      ['budget-threshold-prefix-and-resend', 3, (_state, effects) => { effects[1].reason = 'sizeBlocked'; }],
      ['budget-multiple-gates-pending-discard', 1, state => { state.gates[1].batch = 2; }],
      ['budget-multiple-gates-pending-discard', 1, state => { state.gates[1].reason = 'ackPending'; }],
      ['budget-threshold-prefix-and-resend', 3, state => { state.batches[0].units++; }],
      ['budget-threshold-prefix-and-resend', 3, state => { state.batches[0].attempt.invoked = false; }],
      ['budget-threshold-prefix-and-resend', 3, state => { state.batches[0].items[0]++; }],
      ['budget-multiple-gates-pending-discard', 1, state => { state.gates.pop(); }],
      ['budget-ack-clear-reasons', 3, state => { state.items[0].id++; }],
      ['budget-discard-pending-resend-ack', 5, state => { state.gates[1].reason = 'sizeBlocked'; }],
      ['budget-discard-pending-resend-ack', 6, state => { state.gates.pop(); }],
    ];
    for (const [trace, stage, mutate] of mutations) {
      const rows = observe(fixture, parsed, (value, id, step) => {
        if (id !== trace || step !== stage) return value;
        const copy = structuredClone(value);
        mutate(copy.state as unknown as BudgetProjection, copy.effects as unknown as BudgetEffect[]);
        expect(copy).not.toEqual(value);
        return copy;
      });
      const before = baseline.find(row => row.trace === trace && row.step === stage);
      const after = rows.find(row => row.trace === trace && row.step === stage);
      expect(before).toBeDefined(); expect(after).toBeDefined();
      expect(before!.comparison).toBe('equal');
      expect(after!.comparison).toBe('different');
    }
  });

  it.skipIf(Boolean(lakeMissing))('builds Lean and compares the actual lower-core output', () => {
    if (lake.error || lake.status !== 0) throw new Error(`lake exists but is unusable: ${lake.error?.message ?? lake.stderr}`);
    checkManifest();
    const fixture = readFixture();
    run('lake', ['build', '--wfail', 'conductorTrace']);
    const output = run(resolveBinary(), [FIXTURE]);
    const parsed = parseLean(output, fixture);
    // Reproduce the review: other calculated steps remain, but both send steps disappear.
    const damaged = JSON.parse(output);
    damaged.cases[0].steps = [
      { status: 'unsupported', reason: 'damaged output' },
      { status: 'unmapped', reason: 'damaged output' },
    ];
    expect(() => parseLean(JSON.stringify(damaged), fixture)).toThrow('expected calculated');
    // Check each supported event against both spurious statuses, and each disconnected
    // step against an attempted reconnection. Only the status domain is asserted.
    const real = JSON.parse(output);
    for (let ci = 0; ci < real.cases.length; ci++) {
      for (let si = 0; si < real.cases[ci].steps.length; si++) {
        const status = real.cases[ci].steps[si].status;
        const forbidden = status === 'calculated' ? ['unsupported', 'unmapped'] :
          status === 'unsupported' ? ['unmapped', 'calculated'] : ['unsupported', 'calculated'];
        for (const replacement of forbidden) {
          const copy = structuredClone(real);
          copy.cases[ci].steps[si] = { status: replacement, reason: 'damaged output' };
          const dynamicSelection = fixture.cases[ci]!.holdRefs &&
            fixture.cases[ci]!.steps[si]!.event.type === 'dispatch.schedule';
          if (dynamicSelection && replacement === 'unsupported' && status === 'calculated') {
            for (let later = si + 1; later < copy.cases[ci].steps.length; later++) {
              copy.cases[ci].steps[later] = { status: 'unmapped', reason: 'continuity lost' };
            }
            const rows = observe(fixture, parseLean(JSON.stringify(copy), fixture));
            expect(rows.find(row => row.trace === fixture.cases[ci]!.id && row.step === si + 1)?.comparison).toBe('different');
          } else {
            expect(() => parseLean(JSON.stringify(copy), fixture)).toThrow();
          }
        }
      }
    }
    const inboxEffect = structuredClone(real);
    const inboxIndex = fixture.cases.findIndex(c => c.id === 'inbox-accept-and-duplicate');
    inboxEffect.cases[inboxIndex].steps[0].effects = [{ type: 'startSend', attempt: 1, payload: null }];
    expect(() => parseLean(JSON.stringify(inboxEffect), fixture)).toThrow('Lean inbox effect: invalid type');
    // A valid inbox constructor is a semantic difference, even on an accept step.
    const validButDifferent = structuredClone(real);
    validButDifferent.cases[inboxIndex].steps[0].effects = [{ type: 'startInboxBatchSend', batch: 2, attempt: 3, notice: null }];
    expect(observe(fixture, parseLean(JSON.stringify(validButDifferent), fixture))
      .find(row => row.trace === 'inbox-accept-and-duplicate' && row.step === 1)?.comparison).toBe('different');
    const semanticDifference = structuredClone(real);
    semanticDifference.cases[0].steps[0].candidates[0].state.agentAvailable = false;
    expect(observe(fixture, parseLean(JSON.stringify(semanticDifference), fixture))[0]?.comparison).toBe('different');
    // The same event type with a non-recovery reason is genuinely unsupported.
    const recovery = structuredClone(fixture.cases.find(c => c.id === 'restore-and-restart-recovery')!);
    const start = recovery.steps[1]!.event;
    if (start.type !== 'inbox.batch.start') throw new Error('recovery fixture changed');
    recovery.steps[1]!.event = { ...start, reason: 'initial' };
    const variant = { version: 1 as const, cases: [recovery] };
    const dir = mkdtempSync(join(tmpdir(), 'conductor-trace-variant-'));
    try {
      const path = join(dir, 'fixture.json');
      writeFileSync(path, JSON.stringify(variant));
      const variantLean = parseLean(run(resolveBinary(), [path]), variant);
      expect(variantLean.cases[0]!.steps.map(step => step.status)).toEqual(['calculated', 'unsupported']);
      expect(observe(variant, variantLean)[1]?.comparison).toBe('unsupported');
    } finally { rmSync(dir, { recursive: true, force: true }); }
    // Ensure the oracle was actually exercised, without asserting semantic equality.
    expect(parsed.cases.flatMap(c => c.steps).some(s => s.status === 'calculated')).toBe(true);
    report(observe(fixture, parsed));
  });
});

function resolveBinary(): string {
  return `${LEAN_ROOT}/.lake/build/bin/conductorTrace${process.platform === 'win32' ? '.exe' : ''}`;
}
