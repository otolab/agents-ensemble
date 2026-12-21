import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseJudgeRecordingSetting, readJudgeRecordingSetting } from './recording-configuration.js';
import { bindJudgeRecordWorkerEnv, createConfiguredJudgeRecorder, judgeRecordContext, JUDGE_RECORD_CONTEXT_ENV } from '../../session/judge-record-runtime.js';
import { judgeRecordStore, readJudgeRecords } from '../../session/judge-record-store.js';
import type { JudgeRecordFact, JudgeRecordScope } from '../../session/judge-record.js';
import { createReadJudgeRecordsTool } from '../../dispatch/read-judge-records-tool.js';
import { conductorJudgeReadTarget } from '../../dispatch/judge-record-target.js';
import { resolvePiAcpSessionMapPaths } from '../../acp/pi-session-map.js';
import type { PermissionInputTarget } from '../../permission/permission-input-scope.js';

const scope: JudgeRecordScope = { workspace: { kind: 'issue', id: 'https://github.com/org/repo/issues/1331', repoRoot: '/repo' },
  conductorSessionId: 'conductor', workerId: 'worker', workerSessionId: 'session' };
const fact: JudgeRecordFact = { kind: 'evaluation', evaluationId: 'evaluation', startedAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:00:00.000Z',
  gate: { requestId: 'gate', surface: 'write' }, operation: { status: 'unavailable' },
  result: { kind: 'model', verdict: { outcome: 'allow', rationale: 'Concise reason.', risk_level: 'low', user_authorization: 'high' } }, authorizerReturn: { kind: 'allow' } };

describe('configured judge recording', () => {
  let root = ''; let config = '';
  beforeEach(async () => {
    const base = resolve('../../.tmp/judge-record-unit'); await mkdir(base, { recursive: true });
    root = await mkdtemp(join(base, 'case-'));
    await mkdir(join(root, 'extensions/ensemble-model-judge'), { recursive: true });
    config = join(root, 'extensions/ensemble-model-judge/config.json');
  });
  afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

  it.each(['{}', '{"provider":"","model":""}', '{"provider":false,"recording":true}'])('resolves recording independently of model configuration: %s', source => {
    expect(parseJudgeRecordingSetting(source)).toEqual({ enabled: true });
  });
  it.each(['[]', 'null', '{', '{"recording":null}', '{"recording":"false"}'])('does not enable an invalid recording setting: %s', source => {
    expect(parseJudgeRecordingSetting(source)).toEqual({ enabled: false, reason: 'invalid_recording_configuration' });
  });
  it('diagnoses missing and oversized files without falling back to enabled', async () => {
    expect(await readJudgeRecordingSetting(root)).toEqual({ enabled: false, reason: 'configuration_unavailable' });
    await writeFile(config, ' '.repeat(16385));
    expect(await readJudgeRecordingSetting(root)).toEqual({ enabled: false, reason: 'invalid_recording_configuration' });
  });
  it('applies edits to both independent streams and leaves old records readable', async () => {
    const worker = judgeRecordStore(root, scope, 'worker'); const harness = judgeRecordStore(root, scope, 'harness');
    const a = createConfiguredJudgeRecorder(worker, root); const b = createConfiguredJudgeRecorder(harness, root);
    const response: JudgeRecordFact = { kind: 'harness_response', pendingId: 'pending', decision: 'cancelled', gate: fact.gate, operation: fact.operation };
    await writeFile(config, '{}'); a.enqueue(fact); b.enqueue(response); await Promise.all([a.drain(), b.drain()]);
    await writeFile(config, '{"recording":false}'); a.enqueue(fact); b.enqueue(response); await Promise.all([a.drain(), b.drain()]);
    expect((await readJudgeRecords(worker)).records).toHaveLength(1); expect((await readJudgeRecords(harness)).records).toHaveLength(1);
    expect(a.diagnostics()).toMatchObject({ persisted: 1, skipped: 1, setting: { enabled: false, reason: 'disabled' } });
    await writeFile(config, '{'); a.enqueue(fact); await a.drain();
    expect(a.diagnostics().setting).toEqual({ enabled: false, reason: 'invalid_recording_configuration' });
    await writeFile(config, '{}'); a.enqueue(fact); await a.drain();
    const first = await readJudgeRecords(worker, { limit: 1 });
    await expect(readJudgeRecords(harness, { cursor: first.next })).rejects.toThrow('scope/filter mismatch');
    expect((await readJudgeRecords(worker)).records).toHaveLength(2);
    a.close(); b.close();
  });
  it('contains IO failure and closes admission without losing the original verdict', async () => {
    await writeFile(config, '{}');
    const writer = createConfiguredJudgeRecorder(judgeRecordStore(join(root, 'missing-root'), scope), root);
    expect(writer.enqueue(fact)).toBe('queued'); await writer.drain();
    expect(writer.diagnostics()).toMatchObject({ failed: 1, persisted: 0 }); writer.close(); expect(writer.enqueue(fact)).toBe('closed');
    expect(fact.result).toEqual({ kind: 'model', verdict: { outcome: 'allow', rationale: 'Concise reason.', risk_level: 'low', user_authorization: 'high' } });
  });
  it('overrides claimed worker identity only through the runtime binding and rejects incomplete scope', () => {
    const env = { HOME: root, ENSEMBLE_PI_BUILTIN_RUNTIME: '1', [JUDGE_RECORD_CONTEXT_ENV]: JSON.stringify({ protectedRoot: root, agentDir: root,
      workspace: scope.workspace, conductorSessionId: scope.conductorSessionId, workerId: 'claimed' }) };
    const bound = bindJudgeRecordWorkerEnv(env, 'actual');
    expect(judgeRecordContext(bound?.[JUDGE_RECORD_CONTEXT_ENV], 'session')?.scope.workerId).toBe('actual');
    expect(judgeRecordContext(JSON.stringify({ protectedRoot: root }), 'session')).toBeUndefined();
    expect(JSON.parse(env[JUDGE_RECORD_CONTEXT_ENV]).workerId).toBe('claimed');
  });
  it('binds conductor reads to runtime identity and validated map/header, not the session map alone', async () => {
    const file = join(root, 'sessions/session.jsonl'); await mkdir(dirname(file));
    await writeFile(file, JSON.stringify({ type: 'session', id: 'session', cwd: root }) + '\n');
    const map = resolvePiAcpSessionMapPaths(root).upstreamPath; await mkdir(dirname(map), { recursive: true });
    await writeFile(map, JSON.stringify({ version: 1, sessions: { session: { sessionId: 'session', cwd: root, sessionFile: file } } }));
    const env = { HOME: root, ENSEMBLE_PI_BUILTIN_RUNTIME: '1', [JUDGE_RECORD_CONTEXT_ENV]: JSON.stringify({ protectedRoot: root, agentDir: root,
      workspace: scope.workspace, conductorSessionId: 'conductor' }) };
    let current: PermissionInputTarget | undefined = { workerId: 'runtime-worker', session: { sessionId: 'session', acpCwd: root, bridge: {} } } as PermissionInputTarget;
    const get = () => current;
    const target = await conductorJudgeReadTarget(env, get);
    expect(target?.store.scope.workerId).toBe('runtime-worker'); expect(target?.isCurrent()).toBe(true);
    current = { ...current!, session: { ...current!.session, bridge: {} } } as PermissionInputTarget;
    expect(target?.isCurrent()).toBe(false);
    await writeFile(file, JSON.stringify({ type: 'session', id: 'other', cwd: root }) + '\n');
    expect(await conductorJudgeReadTarget(env, get)).toBeUndefined();
    current = undefined; expect(await conductorJudgeReadTarget(env, get)).toBeUndefined();
  });

  it('reads bounded filtered pages, rejects path/scope arguments and rejects a changed runtime target', async () => {
    await writeFile(config, '{}'); const store = judgeRecordStore(root, scope);
    const writer = createConfiguredJudgeRecorder(store, root); writer.enqueue(fact); writer.enqueue({ ...fact, evaluationId: 'second' }); await writer.drain();
    let current = true;
    const tool = createReadJudgeRecordsTool({ workers: ['worker'], resolve: () => ({ store, isCurrent: () => current }) }).read_judge_records!;
    const call = async (args: any) => JSON.parse((await tool.execute(args)).content[0]!.text!);
    expect((await call({ worker: 'worker', filter: { evaluationId: 'second' } })).records).toHaveLength(1);
    const page = await call({ worker: 'worker', limit: 1 }); expect(page.next).toBeDefined();
    expect((await call({ worker: 'worker', cursor: page.next })).records[0].evaluationId).toBe('second');
    await expect(call({ worker: 'worker', path: store.path })).rejects.toThrow('Unexpected');
    await expect(call({ worker: 'other' })).rejects.toThrow('configured worker');
    current = false; expect(await call({ worker: 'worker' })).toMatchObject({ status: 'unavailable', records: [] });
    const changed = createReadJudgeRecordsTool({ resolve: () => ({ store, isCurrent: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) }) }).read_judge_records!;
    expect(JSON.parse((await changed.execute({})).content[0]!.text!)).toMatchObject({ reason: 'current_scope_changed', records: [] });
    expect(await readFile(store.path, 'utf8')).not.toContain('prompt'); writer.close();
  });
});
