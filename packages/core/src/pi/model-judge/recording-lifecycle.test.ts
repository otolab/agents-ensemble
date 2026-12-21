import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { installJudgeRecording, judgeRecordOperation } from './recording.js';
import * as configuration from './recording-configuration.js';
import { JUDGE_RECORD_CONTEXT_ENV } from '../../session/judge-record-runtime.js';
import { judgeRecordStore, readJudgeRecords } from '../../session/judge-record-store.js';
import type { JudgeRecordFact } from '../../session/judge-record.js';

const workspace = { kind: 'issue' as const, id: 'https://github.com/org/repo/issues/1331', repoRoot: '/repo' };
const details = (requestId = 'gate', parent = { status: 'known', executionId: 'parent' }) => ({ requestId,
  toolCallId: 'child', toolName: 'write', execution: { executionId: 'child', toolName: 'write', parent }, payload: { request: { surface: 'write' } } });
const evaluation = (id: string, requestId = 'gate', outcome: 'allow' | 'deny' = 'allow'): JudgeRecordFact => ({ kind: 'evaluation', evaluationId: id,
  startedAt: '2026-01-01T00:00:00.000Z', completedAt: '2026-01-01T00:00:00.000Z', gate: { requestId, surface: 'write' },
  operation: judgeRecordOperation(details(requestId)), result: { kind: 'model', verdict: { outcome, rationale: 'Original verdict.', risk_level: 'low', user_authorization: 'high' } } });

describe('Pi judge record ownership and gate observation', () => {
  let root = ''; let recording: ReturnType<typeof installJudgeRecording>;
  let events: Map<string, (value: any) => void>; let tools: Map<string, any>;
  const ctx = (id: string): ExtensionContext => ({ cwd: root, sessionManager: {
    getSessionId: () => id, getSessionFile: () => join(root, 'sessions', `${id}.jsonl`), getHeader: () => ({ id, cwd: root }),
  } }) as ExtensionContext;
  const records = async (id: string, count: number) => {
    const store = judgeRecordStore(root, { workspace, conductorSessionId: 'conductor', workerId: 'worker', workerSessionId: id });
    for (let i = 0; i < 100; i++) {
      const result = await readJudgeRecords(store);
      if (result.records.length === count) return result.records;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error(`Expected ${count} persisted facts for ${id}`);
  };
  beforeEach(async () => {
    const base = resolve('../../.tmp/judge-lifecycle-unit'); await mkdir(base, { recursive: true }); root = await mkdtemp(join(base, 'case-'));
    await mkdir(join(root, 'extensions/ensemble-model-judge'), { recursive: true });
    await writeFile(join(root, 'extensions/ensemble-model-judge/config.json'), '{}');
    vi.stubEnv(JUDGE_RECORD_CONTEXT_ENV, JSON.stringify({ protectedRoot: root, agentDir: root, workspace, conductorSessionId: 'conductor', workerId: 'worker' }));
    events = new Map(); tools = new Map();
    recording = installJudgeRecording({ events: { on: (name: string, listener: any) => events.set(name, listener) },
      registerTool: (tool: any) => tools.set(tool.name, tool) } as unknown as ExtensionAPI);
  });
  afterEach(async () => { recording.shutdown(); vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

  it('keeps multiple gates and reevaluations separate, links parent identity without claiming adoption', async () => {
    const context = ctx('session'); recording.startSession(context);
    recording.capture(context, details())(evaluation('first', 'gate', 'deny'));
    recording.capture(context, details())(evaluation('second'));
    recording.capture(context, details('other-gate'))(evaluation('third', 'other-gate'));
    events.get('permissions:decision')!({ requestId: 'gate', surface: 'write', result: 'allow', resolution: 'authorizer_allowed' });
    events.get('permissions:decision')!({ requestId: 'other-gate', surface: 'write', result: 'deny', resolution: 'user_denied' });
    const rows = await records('session', 5);
    expect(rows.filter(row => row.kind === 'evaluation')).toHaveLength(3);
    expect(rows.filter(row => row.kind === 'gate_resolution')).toHaveLength(2);
    expect(rows.every(row => row.operation.status === 'available' && row.operation.parent.status === 'known' && row.operation.parent.executionId === 'parent')).toBe(true);
    expect(rows.filter(row => row.kind === 'gate_resolution').every(row => !('evaluationId' in row))).toBe(true);
    const result = await tools.get('read_judge_records').execute('read', { filter: { modelOutcome: 'deny' } }, undefined, undefined, context);
    const page = JSON.parse(result.content[0].text);
    expect(page.records).toHaveLength(1); expect(page.interpretation.absentFacts).toBe('not_evidence_of_unresolved_or_no_judgment');
  });
  it('does not link forwarded, mismatched, ambiguous or duplicate gate observations', async () => {
    const context = ctx('session'); recording.startSession(context);
    recording.capture(context, details())(evaluation('first'));
    recording.capture(context, { ...details(), toolCallId: 'different' })(evaluation('collision'));
    events.get('permissions:decision')!({ requestId: 'gate', surface: 'write', result: 'allow', resolution: 'authorizer_allowed' });
    recording.capture(context, { ...details('forwarded'), forwarding: {} })(evaluation('forwarded', 'forwarded'));
    events.get('permissions:decision')!({ requestId: 'forwarded', surface: 'write', result: 'deny', resolution: 'user_denied' });
    recording.capture(context, details('mismatch'))(evaluation('mismatch', 'mismatch'));
    events.get('permissions:decision')!({ requestId: 'mismatch', surface: 'read', result: 'allow', resolution: 'authorizer_allowed' });
    recording.capture(context, details('valid'))(evaluation('valid', 'valid'));
    const event = { requestId: 'valid', surface: 'write', result: 'allow', resolution: 'authorizer_allowed' };
    events.get('permissions:decision')!(event); events.get('permissions:decision')!(event);
    expect((await records('session', 6)).filter(row => row.kind === 'gate_resolution')).toHaveLength(1);
  });
  it('reclaims retired session slots rather than imposing a four-session lifetime limit', async () => {
    for (let i = 0; i < 12; i++) {
      const context = ctx(`session-${i}`); recording.startSession(context);
      recording.capture(context, details())(evaluation(`evaluation-${i}`));
      expect(await records(`session-${i}`, 1)).toHaveLength(1);
    }
  });
  it('bounds concurrent retiring sessions during slow IO and recovers slots once they drain', async () => {
    let release!: (value: configuration.JudgeRecordingSetting) => void;
    vi.spyOn(configuration, 'readJudgeRecordingSetting').mockReturnValue(new Promise(resolve => { release = resolve; }));
    for (let i = 0; i < 5; i++) {
      const context = ctx(`slow-${i}`); recording.startSession(context);
      recording.capture(context, details())(evaluation(`evaluation-${i}`));
    }
    const fifth = ctx('slow-4');
    expect(JSON.parse((await tools.get('read_judge_records').execute('read', {}, undefined, undefined, fifth)).content[0].text)).toMatchObject({ status: 'missing', records: [] });
    release({ enabled: true });
    for (let i = 0; i < 4; i++) await records(`slow-${i}`, 1);
    // The temporary bound never becomes a lifetime ban after the old writers finish.
    recording.startSession(fifth); recording.capture(fifth, details())(evaluation('recovered'));
    expect((await records('slow-4', 1))[0]).toMatchObject({ evaluationId: 'recovered', result: { verdict: { outcome: 'allow' } } });
  });
  it('keeps one writer across extension replacement without blocking new permission decisions or reads', async () => {
    let release!: (value: configuration.JudgeRecordingSetting) => void;
    vi.spyOn(configuration, 'readJudgeRecordingSetting').mockReturnValue(new Promise(resolve => { release = resolve; }));
    const context = ctx('session'); const oldSave = recording.capture(context, details()); recording.shutdown();
    recording = installJudgeRecording({ events: { on: (name: string, listener: any) => events.set(name, listener) },
      registerTool: (tool: any) => tools.set(tool.name, tool) } as unknown as ExtensionAPI);
    recording.startSession(context);
    recording.capture(context, details())(evaluation('not-admitted-during-old-lease'));
    oldSave(evaluation('old-in-flight'));
    const read = await tools.get('read_judge_records').execute('read', {}, undefined, undefined, context);
    expect(JSON.parse(read.content[0].text)).toMatchObject({ records: [] }); // Read does not acquire a writer.
    release({ enabled: true }); await records('session', 1);
    recording.capture(context, details())(evaluation('new-after-drain'));
    expect((await records('session', 2)).map(row => row.kind === 'evaluation' && row.evaluationId)).toEqual(['old-in-flight', 'new-after-drain']);
  });
  it('never awaits slow settings/drain on shutdown and preserves an in-flight original evaluation', async () => {
    let release!: (value: configuration.JudgeRecordingSetting) => void;
    const pending = new Promise<configuration.JudgeRecordingSetting>(resolve => { release = resolve; });
    vi.spyOn(configuration, 'readJudgeRecordingSetting').mockReturnValue(pending);
    const context = ctx('session'); recording.startSession(context);
    const save = recording.capture(context, details());
    expect(recording.shutdown()).toBeUndefined();
    save(evaluation('late')); save(evaluation('duplicate')); // A captured evaluation is released exactly once.
    release({ enabled: true });
    expect((await records('session', 1))[0]).toMatchObject({ kind: 'evaluation', evaluationId: 'late', result: { verdict: { outcome: 'allow' } } });
  });
});
