import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createConductorCoreState, decodeBoundaryValue, encodeBoundaryValue, stepConductorCore } from '../../src/conductor/transition-core/index.js';
import { checkManifest, FIXTURE, MANIFEST, observe, parseLean, readFixture, report, ROOT } from './trace-replay.js';

const lake = spawnSync('lake', ['--version'], { cwd: ROOT, encoding: 'utf8' });
const lakeMissing = lake.error && 'code' in lake.error && lake.error.code === 'ENOENT';

function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status}): ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout;
}

describe('shared finite trace fixture', () => {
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
        { status: 'calculated', state: { lease: { attempt: 1, payload: expected.state.lease.payload }, agentAvailable: true, attention: false, shutdown: false, inboxBlocked: false }, effects: [{ type: 'startSend', attempt: 1, payload: expected.state.lease.payload }] },
        { status: 'calculated', state: { lease: { attempt: 1, payload: expected.state.lease.payload }, agentAvailable: true, attention: false, shutdown: false, inboxBlocked: false }, effects: [] },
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
    wrongEffect.cases[0].steps[0].effects = [{ type: 'persistInboxItem', item: { id: 1, payload: null } }];
    expect(() => parseLean(JSON.stringify(wrongEffect), { version: 1, cases: [c] })).toThrow('Lean conductor effect: invalid type');
    fake.cases[0]!.steps[0]!.state!.agentAvailable = false;
    const changed = parseLean(JSON.stringify(fake), { version: 1, cases: [c] });
    expect(observe({ version: 1, cases: [c] }, changed)[0]?.comparison).toBe('different');
    const altered = structuredClone(c);
    const alteredExpected = decodeBoundaryValue(altered.steps[0]!.expected) as { effects: unknown[] };
    alteredExpected.effects = [];
    altered.steps[0]!.expected = JSON.parse(JSON.stringify(encodeBoundaryValue(alteredExpected)));
    expect(observe({ version: 1, cases: [altered] })[0]?.tsExpected).toBe('different');
    const selection = fixture.cases.find(item => item.id === 'selection-shutdown-before-send')!;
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
    delete (malformedProjection.cases[0]!.steps[0]!.state as { shutdown?: boolean }).shutdown;
    expect(() => parseLean(JSON.stringify(malformedProjection), { version: 1, cases: [c] })).toThrow();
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
          expect(() => parseLean(JSON.stringify(copy), fixture)).toThrow();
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
    semanticDifference.cases[0].steps[0].state.agentAvailable = false;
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
  return `${ROOT}/.lake/build/bin/conductorTrace${process.platform === 'win32' ? '.exe' : ''}`;
}
