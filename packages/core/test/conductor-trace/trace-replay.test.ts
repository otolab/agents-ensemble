import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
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

  it('treats source drift as an infrastructure error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-trace-'));
    try {
      const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
      manifest.sha256['packages/core/src/conductor/transition-core/Contract.lean'] = 'incorrect';
      const path = join(dir, 'manifest.json');
      writeFileSync(path, JSON.stringify(manifest));
      expect(() => checkManifest(path)).toThrow('source drift');
      writeFileSync(path, '{broken');
      expect(() => readFixture(path)).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('actually detects equality, changed values, unsupported steps, and lost continuity', () => {
    const fixture = readFixture();
    const c = fixture.cases[0]!;
    const first = observe({ version: 1, cases: [c] });
    expect(first[0]?.tsExpected).toBe('equal');
    const expected = c.steps[0]!.expected as { state: { lease: { payload: unknown } } };
    const fake = {
      version: 1,
      cases: [{ id: c.id, steps: [
        { status: 'calculated', state: { lease: { attempt: 1, payload: expected.state.lease.payload }, agentAvailable: true, attention: false, shutdown: false, inboxBlocked: false }, effects: [{ type: 'startSend', attempt: 1, payload: expected.state.lease.payload }] },
        { status: 'unsupported', reason: 'test' },
      ] }],
    };
    const parsed = parseLean(JSON.stringify(fake), { version: 1, cases: [c] });
    expect(observe({ version: 1, cases: [c] }, parsed).map(r => r.comparison)).toEqual(['equal', 'unsupported']);
    fake.cases[0]!.steps[0]!.state!.agentAvailable = false;
    const changed = parseLean(JSON.stringify(fake), { version: 1, cases: [c] });
    expect(observe({ version: 1, cases: [c] }, changed)[0]?.comparison).toBe('different');
    const altered = structuredClone(c);
    (altered.steps[0]!.expected as { effects: unknown[] }).effects = [];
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
    // Ensure the oracle was actually exercised, without asserting semantic equality.
    expect(parsed.cases.flatMap(c => c.steps).some(s => s.status === 'calculated')).toBe(true);
    report(observe(fixture, parsed));
  });
});

function resolveBinary(): string {
  return `${ROOT}/.lake/build/bin/conductorTrace${process.platform === 'win32' ? '.exe' : ''}`;
}
