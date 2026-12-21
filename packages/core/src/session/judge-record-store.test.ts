import { appendFile, chmod, link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  encodeJudgeRecord, isJudgeRecord, JUDGE_RECORD_MAX_BYTES, JUDGE_SYSTEM_DEFER_REASONS,
  newJudgeRecord, type JudgeRecord, type JudgeRecordFact, type JudgeRecordScope,
} from './judge-record.js';
import { createJudgeRecordBuffer, createJudgeRecordWriter, judgeRecordStore, readJudgeRecords, type JudgeRecordCursor } from './judge-record-store.js';

const scope: JudgeRecordScope = {
  workspace: { kind: 'issue', id: 'https://github.com/example/project/issues/1', repoRoot: '/fixture/project' },
  conductorSessionId: 'conductor-1', workerId: 'implementer', workerSessionId: 'worker-session-1',
};
const time = '2026-12-21T00:00:00.000Z';
const common = { gate: { requestId: 'gate-1', surface: 'write' },
  operation: { status: 'available' as const, executionId: 'exec-1', toolCallId: 'exec-1', toolName: 'write', parent: { status: 'root' as const } } };
const evaluation = (outcome: 'allow' | 'deny' | 'defer' = 'allow'): Extract<JudgeRecordFact, { kind: 'evaluation' }> => ({
  ...common, gate: { ...common.gate }, kind: 'evaluation', evaluationId: randomUUID(), startedAt: time, completedAt: time,
  result: { kind: 'model', verdict: { outcome, rationale: 'Fixture reason: 記録された説明。', risk_level: 'low', user_authorization: 'unknown' } },
});
const gate = (): JudgeRecordFact => ({ ...common, kind: 'gate_resolution', result: 'deny', resolution: 'user_denied' });
const record = (fact: JudgeRecordFact = evaluation(), s = scope) => newJudgeRecord(s, fact, time);
const encoded = (value: JudgeRecord) => encodeJudgeRecord(value)!;

let root = '';
beforeEach(async () => {
  const base = resolve(import.meta.dirname, '../../../../.tmp');
  await mkdir(base, { recursive: true });
  root = await realpath(await mkdtemp(resolve(base, 'judge-records-test-')));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function save(facts: JudgeRecordFact[]) {
  const store = judgeRecordStore(root, scope);
  const writer = createJudgeRecordWriter(store);
  for (const fact of facts) expect(writer.enqueue(fact, time)).toBe('queued');
  writer.close(); await writer.drain();
  expect(writer.stats().failed).toBe(0);
  return store;
}

describe('judge fact schema', () => {
  it.each(['allow', 'deny', 'defer'] as const)('preserves all four fields of model %s, separately from authorizer/gate/response', async (outcome) => {
    const fact = evaluation(outcome);
    if (fact.kind !== 'evaluation') throw new Error('fixture');
    const store = await save([fact,
      { ...common, kind: 'authorizer_return', evaluationId: fact.evaluationId, returned: { kind: 'allow' } },
      gate(), { ...common, kind: 'harness_response', pendingId: 'pending-1', decision: 'select', optionId: 'No' }]);
    const page = await readJudgeRecords(store);
    expect(page.records.map((r) => r.kind)).toEqual(['evaluation', 'authorizer_return', 'gate_resolution', 'harness_response']);
    expect(page.records[0]).toMatchObject({ result: { kind: 'model', verdict: { outcome, risk_level: 'low', user_authorization: 'unknown', rationale: 'Fixture reason: 記録された説明。' } } });
    expect(page.records[2]).not.toHaveProperty('evaluationId');
    expect(page.records[3]).not.toHaveProperty('result');
    expect(new Set(page.records.map((r) => r.recordId)).size).toBe(4);
  });

  it('represents every system defer reason and transmission state without fabricated rationale', () => {
    for (const reason of JUDGE_SYSTEM_DEFER_REASONS) for (const modelCall of ['not_started', 'started', 'unknown'] as const) {
      const value = record({ ...common, kind: 'evaluation', evaluationId: randomUUID(), startedAt: time, completedAt: time,
        result: { kind: 'system_defer', reason, modelCall } });
      expect(isJudgeRecord(value)).toBe(true);
      expect(value).not.toHaveProperty('result.verdict');
      expect(value).not.toHaveProperty('result.rationale');
    }
  });

  it('supports each authorizer return and unavailable evidence without implying a model call', () => {
    for (const returned of [{ kind: 'allow' }, { kind: 'defer' }, { kind: 'deny' }, { kind: 'deny', reason: 'Fixture refusal' }] as const) {
      expect(isJudgeRecord(record({ kind: 'authorizer_return', evaluationId: 'evaluation', returned,
        gate: { requestId: 'gate', surface: null }, operation: { status: 'unavailable' } }))).toBe(true);
    }
  });

  it('rejects extra fields, invalid verdicts, invalid times, oversized IDs and implicit select', () => {
    const original = record();
    expect(encodeJudgeRecord({ ...original, prompt: 'do not collect' })).toBeUndefined();
    expect(encodeJudgeRecord({ ...original, scope: { ...scope, token: 'do not collect' } })).toBeUndefined();
    expect(encodeJudgeRecord({ ...original, operation: { ...common.operation, input: { secret: 'do not collect' } } })).toBeUndefined();
    expect(encodeJudgeRecord({ ...original, result: { kind: 'model', verdict: { outcome: 'allow', risk_level: 'low', user_authorization: 'unknown', rationale: 'x'.repeat(513) } } })).toBeUndefined();
    expect(encodeJudgeRecord({ ...original, completedAt: '2000-01-01T00:00:00.000Z' })).toBeUndefined();
    expect(encodeJudgeRecord({ ...original, recordedAt: 'today' })).toBeUndefined();
    expect(encodeJudgeRecord({ ...original, recordId: 'x'.repeat(513) })).toBeUndefined();
    expect(() => record({ ...common, kind: 'harness_response', pendingId: 'pending', decision: 'select' })).toThrow('Invalid judge record');
    const hidden = Object.create({ toJSON: () => ({ ...original, thinking: 'do not collect' }) });
    expect(encodeJudgeRecord(hidden)).toBeUndefined();
  });

  it('detaches mutable caller objects at creation and queue admission', async () => {
    const fact = evaluation();
    const value = record(fact);
    fact.gate.requestId = 'mutated';
    expect(value.gate.requestId).toBe('gate-1');
    const lines: string[] = [];
    const buffer = createJudgeRecordBuffer({ scope, append: async (line) => { lines.push(line); } });
    expect(buffer.enqueue(value, time)).toBe('invalid'); // Full records cannot be mistaken for new facts.
    expect(buffer.enqueue(fact, time)).toBe('queued');
    fact.gate.requestId = 'mutated-again';
    await buffer.drain();
    expect(JSON.parse(lines[0]!).gate.requestId).toBe('mutated');
  });
});

describe('session-bound append store and reader', () => {
  it('accepts only ancestor aliases, pins IO root, and keeps HOME provenance and physical writer ownership separate', async () => {
    const physicalParent = resolve(root, 'parent'); const alias = resolve(root, 'alias');
    const home = resolve(physicalParent, 'home'); await mkdir(home, { recursive: true, mode: 0o700 });
    await symlink(physicalParent, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const logical = judgeRecordStore(resolve(alias, 'home'), scope);
    const physical = judgeRecordStore(home, scope);
    expect(logical.protectedRoot).toBe(resolve(alias, 'home'));
    const first = createJudgeRecordWriter(logical); first.enqueue(evaluation(), time); await first.drain();
    expect(first.stats().written).toBe(1);
    const competing = createJudgeRecordWriter(physical); competing.enqueue(gate(), time); await competing.drain();
    expect(competing.stats().failed).toBe(1);
    expect((await readJudgeRecords(physical)).records).toHaveLength(1); // Readers need no lease.
    first.close(); await first.drain();
    competing.enqueue(gate(), time); await competing.drain(); competing.close(); await competing.drain();
    expect(competing.stats().written).toBe(1);
    expect((await readJudgeRecords(logical)).records).toHaveLength(2);
    await symlink(home, resolve(root, 'home-link'), process.platform === 'win32' ? 'junction' : 'dir');
    expect((await readJudgeRecords(judgeRecordStore(resolve(root, 'home-link'), scope))).status).toBe('unavailable');
    const replacement = resolve(root, 'replacement'); await mkdir(resolve(replacement, 'home'), { recursive: true, mode: 0o700 });
    await rm(alias); await symlink(replacement, alias, process.platform === 'win32' ? 'junction' : 'dir');
    expect((await readJudgeRecords(logical)).status).toBe('unavailable'); // Not an implicit root migration.
  });

  it('distinguishes reevaluations, codemode parents/children and gates of one execution', async () => {
    const first = evaluation('allow');
    const second = evaluation('defer');
    const parent = { ...evaluation(), operation: { ...common.operation, executionId: 'parent', toolCallId: 'parent', toolName: 'codemode' } };
    const child = { ...evaluation('deny'), gate: { requestId: 'child-path', surface: 'path_read' }, operation: {
      ...common.operation, executionId: 'child', toolCallId: 'child', toolName: 'read', parent: { status: 'known' as const, executionId: 'parent' } } };
    const childTool = { ...child, ...{ evaluationId: randomUUID(), gate: { requestId: 'child-tool', surface: 'read' } } };
    const store = await save([first, second, parent, child, childTool]);
    const page = await readJudgeRecords(store);
    expect(page.records).toHaveLength(5);
    const again = await readJudgeRecords(store, { filter: { requestId: 'gate-1', executionId: 'exec-1' } });
    expect(again.records).toHaveLength(2);
    expect(new Set(again.records.map((r) => 'evaluationId' in r && r.evaluationId)).size).toBe(2);
    expect((await readJudgeRecords(store, { filter: { parentExecutionId: 'parent' } })).records).toHaveLength(2);
    expect((await readJudgeRecords(store, { filter: { surface: 'read' } })).records).toHaveLength(1);
  });

  it('filters only observed facts and never equates system defer or a gate result with model outcome', async () => {
    const model = evaluation('defer');
    const store = await save([model, gate(), { ...common, kind: 'evaluation', evaluationId: randomUUID(), startedAt: time, completedAt: time,
      result: { kind: 'system_defer', reason: 'timeout', modelCall: 'started' } }]);
    expect((await readJudgeRecords(store, { filter: { modelOutcome: 'defer' } })).records).toHaveLength(1);
    expect((await readJudgeRecords(store, { filter: { modelOutcome: 'deny' } })).records).toEqual([]);
    expect((await readJudgeRecords(store, { filter: { kind: 'gate_resolution', since: time, until: time } })).records).toHaveLength(1);
    expect((await readJudgeRecords(store, { filter: { evaluationId: 'absent' } })).records).toEqual([]);
    expect((await readJudgeRecords(store, { filter: { since: '2026-12-22T00:00:00.000Z' } })).records).toEqual([]);
  });

  it('paginates a fixed append end without a retained snapshot and reads new records only on a fresh query', async () => {
    const store = await save([evaluation('allow'), evaluation('deny'), evaluation('defer')]);
    const first = await readJudgeRecords(store, { limit: 1 });
    expect(first.records).toHaveLength(1);
    const writer = createJudgeRecordWriter(store);
    writer.enqueue(gate(), time); await writer.drain();
    const all = [...first.records];
    let cursor = first.next;
    while (cursor) {
      const page = await readJudgeRecords(store, { cursor, limit: 1 });
      expect(page.end).toBe(first.end);
      all.push(...page.records); cursor = page.next;
    }
    expect(all).toHaveLength(3);
    expect(new Set(all.map((r) => r.recordId)).size).toBe(3);
    expect((await readJudgeRecords(store)).records).toHaveLength(4);
  });

  it('obeys byte delivery budgets and allows a larger retry instead of dropping a record', async () => {
    const store = await save([evaluation(), evaluation()]);
    const small = await readJudgeRecords(store, { maxBytes: 256 });
    expect(small.records).toEqual([]);
    expect(small.reason).toBe('record_exceeds_page_budget');
    expect(small.next?.offset).toBe(0);
    const enough = await readJudgeRecords(store, { cursor: small.next, maxBytes: small.requiredRecordBytes });
    expect(enough.records).toHaveLength(1);
    expect(Buffer.byteLength(JSON.stringify(enough.records))).toBe(enough.recordBytes);
    expect(enough.recordBytes).toBeLessThanOrEqual(small.requiredRecordBytes!);
    const rest = await readJudgeRecords(store, { cursor: enough.next });
    expect(rest.records).toHaveLength(1);
  });

  it('rejects cross-scope or changed-filter cursors and does not infer ownership from tool IDs', async () => {
    const store = await save([evaluation(), evaluation()]);
    const page = await readJudgeRecords(store, { limit: 1 });
    const other = judgeRecordStore(root, { ...scope, workerSessionId: 'other-session' });
    expect(other.path).not.toBe(store.path);
    await expect(readJudgeRecords(other, { cursor: page.next })).rejects.toThrow('scope/filter mismatch');
    await expect(readJudgeRecords(store, { cursor: page.next, filter: { requestId: 'gate-1' } })).rejects.toThrow('scope/filter mismatch');
    await appendFile(store.path, encoded(record(evaluation(), { ...scope, workerId: 'reviewer' })));
    const scanned = await readJudgeRecords(store);
    expect(scanned.records).toHaveLength(2);
    expect(scanned.diagnostics.foreignScope).toBe(1);
    expect((await readJudgeRecords(other)).status).toBe('missing');
    for (const foreign of [
      { ...scope, workspace: { ...scope.workspace, kind: 'workspace' as const } },
      { ...scope, workspace: { ...scope.workspace, id: 'another-workspace' } },
      { ...scope, workspace: { ...scope.workspace, repoRoot: '/another/repository' } },
      { ...scope, conductorSessionId: 'another-conductor' },
      { ...scope, workerId: 'another-worker' },
      { ...scope, workerSessionId: 'another-worker-session' },
    ]) {
      const target = judgeRecordStore(root, foreign);
      expect(target.path).not.toBe(store.path);
      await expect(readJudgeRecords(target, { cursor: page.next })).rejects.toThrow('scope/filter mismatch');
    }
  });

  it('reports missing, malformed, old/unknown schema and incomplete tail without fabricating explanations', async () => {
    const store = judgeRecordStore(root, scope);
    expect((await readJudgeRecords(store)).status).toBe('missing');
    await save([evaluation()]);
    await appendFile(store.path, 'not json\n{"event":"ensemble_model_judge.defer.model_deferred"}\n' + JSON.stringify({ ...record(), version: 2 }) + '\n{"partial":');
    const page = await readJudgeRecords(store);
    expect(page.status).toBe('available');
    expect(page.records).toHaveLength(1);
    expect(page.diagnostics).toEqual({ malformed: 3, foreignScope: 0, oversized: 0, incompleteTail: true });
    expect(page.next).toBeUndefined();
    // A subsequent writer separates the torn tail from its own new row.
    const writer = createJudgeRecordWriter(store);
    writer.enqueue(gate(), time); await writer.drain();
    const recovered = await readJudgeRecords(store);
    expect(recovered.records).toHaveLength(2);
    expect(recovered.diagnostics.malformed).toBe(4);
  });

  it('bounds scans even across oversized rows, UTF-8 corruption and filtered logs', async () => {
    const store = await save([evaluation()]);
    const good = await readFile(store.path);
    await writeFile(store.path, Buffer.concat([Buffer.from('x'.repeat(JUDGE_RECORD_MAX_BYTES * 3) + '\n'), Buffer.from([0xff, 10]), good]));
    let cursor: JudgeRecordCursor | undefined;
    let oversized = 0;
    let malformed = 0;
    let matches = 0;
    let pages = 0;
    do {
      const page = await readJudgeRecords(store, { cursor, maxScanBytes: JUDGE_RECORD_MAX_BYTES });
      expect(page.scannedBytes).toBeLessThanOrEqual(JUDGE_RECORD_MAX_BYTES);
      oversized += page.diagnostics.oversized; malformed += page.diagnostics.malformed;
      matches += page.records.length; cursor = page.next; pages++;
      expect(pages).toBeLessThan(10);
    } while (cursor);
    expect({ oversized, malformed, matches }).toEqual({ oversized: 1, malformed: 1, matches: 1 });
    const filtered = await readJudgeRecords(store, { maxScanBytes: JUDGE_RECORD_MAX_BYTES, filter: { requestId: 'absent' } });
    expect(filtered.next).toBeDefined();
    expect(filtered.records).toEqual([]);
  });

  it('detects truncation and replacement between pages', async () => {
    const store = await save([evaluation(), evaluation()]);
    const page = await readJudgeRecords(store, { limit: 1 });
    const original = await readFile(store.path);
    await truncate(store.path, 0);
    expect((await readJudgeRecords(store, { cursor: page.next })).status).toBe('changed');
    await rename(store.path, store.path + '.old');
    await writeFile(store.path, original, { mode: 0o600 });
    expect((await readJudgeRecords(store, { cursor: page.next })).status).toBe('changed');
  });

  it('validates limits, filters and cursor boundaries', async () => {
    const store = await save([evaluation(), evaluation()]);
    await expect(readJudgeRecords(store, { limit: 0 })).rejects.toThrow();
    await expect(readJudgeRecords(store, { maxBytes: 1 })).rejects.toThrow();
    await expect(readJudgeRecords(store, { maxScanBytes: Infinity })).rejects.toThrow();
    await expect(readJudgeRecords(store, { filter: { since: 'yesterday' } })).rejects.toThrow();
    const page = await readJudgeRecords(store, { limit: 1 });
    await expect(readJudgeRecords(store, { cursor: { ...page.next!, offset: -1 } })).rejects.toThrow();
    await expect(readJudgeRecords(store, { cursor: { ...page.next!, offset: page.end! + 1 } })).rejects.toThrow();
  });

  it('creates private POSIX directories/files and rejects unsafe links and permissions', async () => {
    if (process.platform === 'win32') return; // Windows ACL preparation is a caller precondition, not proven by POSIX mode.
    const store = await save([evaluation()]);
    expect((await stat(store.directory)).mode & 0o777).toBe(0o700);
    expect((await stat(store.path)).mode & 0o777).toBe(0o600);
    await chmod(store.path, 0o644);
    expect((await readJudgeRecords(store)).status).toBe('unavailable');
    const writer = createJudgeRecordWriter(store);
    expect(writer.enqueue(gate(), time)).toBe('queued'); await writer.drain();
    expect(writer.stats().failed).toBe(1);
    await chmod(store.path, 0o600);
    await link(store.path, store.path + '.hardlink');
    expect((await readJudgeRecords(store)).status).toBe('unavailable');
    await rm(store.path + '.hardlink');
    await rename(store.path, store.path + '.real');
    await symlink(store.path + '.real', store.path);
    expect((await readJudgeRecords(store)).status).toBe('unavailable');
    await rm(store.path);
    await rename(store.path + '.real', store.path);
    await rename(store.directory, store.directory + '.real');
    await symlink(store.directory + '.real', store.directory);
    expect((await readJudgeRecords(store)).status).toBe('unavailable');
    expect(() => judgeRecordStore('relative-root', scope)).toThrow();
    expect(dirname(store.directory)).toBe(resolve(root, 'judge-records'));
  });
});

describe('non-blocking admission boundary (not runtime permission integration)', () => {
  it('does not start or await the delayed sink before returning and bounds outstanding records', async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolveWait) => { release = resolveWait; });
    let calls = 0;
    const buffer = createJudgeRecordBuffer({ scope, maxQueuedRecords: 1, append: async () => { calls++; await wait; } });
    const admission = buffer.enqueue(evaluation(), time);
    expect(admission).toBe('queued');
    expect(calls).toBe(0);
    await Promise.resolve();
    expect(calls).toBe(1);
    expect(buffer.enqueue(gate(), time)).toBe('full');
    expect(buffer.stats().queued).toBe(1);
    buffer.close();
    expect(buffer.enqueue(gate(), time)).toBe('closed');
    release(); await buffer.drain();
    expect(buffer.stats()).toMatchObject({ queued: 0, written: 1, failed: 0, dropped: 1 });
  });

  it('contains synchronous throws and asynchronous failures, then continues in order', async () => {
    let calls = 0;
    const lines: string[] = [];
    const buffer = createJudgeRecordBuffer({ scope, append: (line) => {
      calls++;
      if (calls === 1) throw new Error('must not escape or be stored');
      if (calls === 2) return Promise.reject(new Error('must not escape or be stored'));
      lines.push(line); return Promise.resolve();
    } });
    for (let i = 0; i < 3; i++) expect(buffer.enqueue(evaluation(), time)).toBe('queued');
    await expect(buffer.drain()).resolves.toBeUndefined();
    expect(buffer.stats()).toMatchObject({ queued: 0, failed: 2, written: 1 });
    expect(lines.join('')).not.toContain('must not escape');
    expect(buffer.enqueue(gate(), time)).toBe('queued'); await buffer.drain();
    expect(lines).toHaveLength(2);
  });

  it('bounds queued bytes including an in-flight record', async () => {
    let release!: () => void;
    const wait = new Promise<void>((r) => { release = r; });
    const buffer = createJudgeRecordBuffer({ scope, maxQueuedBytes: JUDGE_RECORD_MAX_BYTES, append: () => wait });
    let queued = 0;
    while (buffer.enqueue(evaluation(), time) === 'queued') queued++;
    expect(queued).toBeGreaterThan(0);
    expect(buffer.stats().queuedBytes).toBeLessThanOrEqual(JUDGE_RECORD_MAX_BYTES);
    release(); await buffer.drain();
    expect(buffer.stats().written).toBe(queued);
  });
});
