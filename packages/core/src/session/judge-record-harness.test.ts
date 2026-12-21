import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarnessJudgeRecording } from './judge-record-harness.js';
import { JUDGE_RECORD_CONTEXT_ENV } from './judge-record-runtime.js';
import { judgeRecordStore, readJudgeRecords } from './judge-record-store.js';
import { capturePermissionInputScope } from '../permission/permission-input-scope.js';
import type { WorkerAcpSession } from '../dispatch/worker-acp-session.js';
import type { PermissionResponseObservation } from '../runtime/conductor-inbox.js';
import * as configuration from '../pi/model-judge/recording-configuration.js';

const workspace = { kind: 'issue' as const, id: 'https://github.com/org/repo/issues/1331', repoRoot: '/repo' };
describe('harness judge response recording', () => {
  let root = ''; let recorder: ReturnType<typeof createHarnessJudgeRecording>; let input: PermissionResponseObservation;
  beforeEach(async () => {
    const base = resolve('../../.tmp/judge-harness-unit'); await mkdir(base, { recursive: true }); root = await mkdtemp(join(base, 'case-'));
    await mkdir(join(root, 'extensions/ensemble-model-judge'), { recursive: true });
    await writeFile(join(root, 'extensions/ensemble-model-judge/config.json'), '{}');
    const env = { HOME: root, ENSEMBLE_PI_BUILTIN_RUNTIME: '1', [JUDGE_RECORD_CONTEXT_ENV]: JSON.stringify({ protectedRoot: root, agentDir: root, workspace, conductorSessionId: 'conductor' }) };
    recorder = createHarnessJudgeRecording(workerId => workerId === 'worker' ? env : undefined);
    const session = { sessionId: 'session', acpCwd: root, bridge: {} } as WorkerAcpSession;
    input = { pendingId: 'pending', workerId: 'worker', sessionId: 'session', scope: capturePermissionInputScope({ workerId: 'worker', session }),
      permissionInput: { gateRequestId: 'gate', executionId: 'execution', toolName: 'write', parent: { status: 'root' } } };
  });
  afterEach(async () => { recorder.close(); await recorder.drain(); vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });
  const selected = { outcome: { outcome: 'selected' as const, optionId: 'allow-once' } };
  it('stores actual common-boundary selection/cancellation without inventing gate result, adoption or completion', async () => {
    recorder.observe(input, selected);
    recorder.observe({ ...input, pendingId: 'cancelled' }, { outcome: { outcome: 'cancelled' } });
    recorder.observe({ ...input, permissionInput: { ...input.permissionInput!, parent: { status: 'known', executionId: 'execution' } } }, selected);
    await recorder.drain();
    const store = judgeRecordStore(root, { workspace, conductorSessionId: 'conductor', workerId: 'worker', workerSessionId: 'session' }, 'harness');
    const page = await readJudgeRecords(store); expect(page.records).toHaveLength(3);
    expect(page.records[0]).toMatchObject({ kind: 'harness_response', pendingId: 'pending', decision: 'select', optionId: 'allow-once', gate: { requestId: 'gate', surface: null } });
    expect(page.records[1]).toMatchObject({ decision: 'cancelled' });
    expect(page.records[2]).toMatchObject({ operation: { parent: { status: 'unavailable' } } });
    expect(page.records.every(row => !('evaluationId' in row) && !('result' in row))).toBe(true);
    expect((await readJudgeRecords(judgeRecordStore(root, store.scope))).status).toBe('missing');
  });
  it('refuses absent/mismatched captured affiliation and unverified input identifiers', async () => {
    recorder.observe({ ...input, scope: undefined }, selected);
    recorder.observe({ ...input, workerId: 'foreign' }, selected);
    recorder.observe({ ...input, sessionId: 'other' }, selected);
    recorder.observe({ ...input, permissionInput: undefined }, selected);
    expect(recorder.diagnostics()).toMatchObject({ unavailable: 4, activeWriters: 0 });
  });
  it('bounds slow IO and dropped admissions, returns synchronously, and releases idle writer ownership', async () => {
    let release!: (setting: configuration.JudgeRecordingSetting) => void;
    vi.spyOn(configuration, 'readJudgeRecordingSetting').mockReturnValue(new Promise(resolve => { release = resolve; }));
    for (let i = 0; i < 1000; i++) expect(recorder.observe({ ...input, pendingId: `pending-${i}` }, selected)).toBeUndefined();
    expect(recorder.diagnostics()).toMatchObject({ activeWriters: 1, queued: 100, dropped: 900 });
    expect(recorder.close()).toBeUndefined(); release({ enabled: true }); await recorder.drain();
    expect(recorder.diagnostics()).toMatchObject({ activeWriters: 0, queued: 0, persisted: 100, dropped: 900 });
  });
  it('reclaims slots across more than 100 completed scopes without a lifetime cap', async () => {
    for (let i = 0; i < 105; i++) {
      recorder.observe({ ...input, sessionId: `session-${i}`, scope: { ...input.scope!, sessionId: `session-${i}` } }, selected);
      await recorder.drain();
    }
    expect(recorder.diagnostics()).toMatchObject({ activeWriters: 0, persisted: 105, unavailable: 0 });
  });
});
