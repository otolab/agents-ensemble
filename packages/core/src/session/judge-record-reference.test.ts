import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addJudgeRecordReference, authorizedJudgeRecordReferences, judgeRecordReferenceId, parseJudgeRecordReferences, type JudgeRecordReference } from './judge-record-reference.js';
import { savedJudgeReadTarget } from '../dispatch/judge-record-target.js';
import { createReadJudgeRecordsTool } from '../dispatch/read-judge-records-tool.js';
import { resolvePiAcpSessionMapPaths } from '../acp/pi-session-map.js';
import type { WorkerSessionResumeStore } from './session-resume-store.js';

const workspace = { kind: 'issue' as const, id: 'https://github.com/org/repo/issues/1331', repoRoot: '/repo' };
const root = resolve('.tmp/judge-ref-root');
const ref: JudgeRecordReference = { scope: { workspace, conductorSessionId: 'owner', workerId: 'worker', workerSessionId: 'old' }, protectedRoot: root, acpCwd: root };
const worker: WorkerSessionResumeStore = { acpSessionId: 'current', acpCwd: root, piWorkerHome: root, judgeRecordReferences: [ref], generations: [
  { acpSessionId: 'old', acpCwd: root, piWorkerHome: root, repoRoot: root, issueUrl: workspace.id, replacedAt: 1, reason: 'explicit', nextSessionId: 'current' },
] };

describe('trusted saved judge scope references', () => {
  let directory: string | undefined;
  afterEach(async () => { if (directory) await rm(directory, { recursive: true, force: true }); directory = undefined; });
  it('preserves legitimate generations but never inherits an old owner through the same Pi session', () => {
    expect(authorizedJudgeRecordReferences(worker, 'owner', workspace)).toEqual([ref]);
    expect(authorizedJudgeRecordReferences(worker, 'different-conductor', workspace)).toEqual([]);
    expect(authorizedJudgeRecordReferences(worker, 'owner', { ...workspace, id: 'other-issue' })).toEqual([]);
    expect(authorizedJudgeRecordReferences({ ...worker, generations: [] }, 'owner', workspace)).toEqual([]);
    expect(authorizedJudgeRecordReferences({ ...worker, generations: [{ ...worker.generations![0]!, piWorkerHome: resolve(root, 'other') }] }, 'owner', workspace)).toEqual([]);
    expect(authorizedJudgeRecordReferences({ ...worker, judgeRecordReferences: undefined }, 'owner', workspace)).toEqual([]); // Legacy absence is not reconstructed.
  });
  it('strictly parses, detaches and deduplicates only the complete recording scope', () => {
    expect(parseJudgeRecordReferences(undefined)).toEqual([]);
    const parsed = parseJudgeRecordReferences([ref]); parsed[0]!.scope.workerId = 'mutated'; expect(ref.scope.workerId).toBe('worker');
    expect(() => parseJudgeRecordReferences([{ ...ref, path: '/untrusted' }])).toThrow('Invalid');
    expect(() => parseJudgeRecordReferences([{ ...ref, protectedRoot: 'relative' }])).toThrow('Invalid');
    expect(addJudgeRecordReference([ref], ref)).toHaveLength(1);
    const next = { ...ref, scope: { ...ref.scope, workerId: 'new-runtime' } };
    expect(judgeRecordReferenceId(next)).not.toBe(judgeRecordReferenceId(ref));
    expect(addJudgeRecordReference([ref], next)).toHaveLength(2);
  });
  it('validates existing map/header without requiring a currently attached runtime or inventing facts', async () => {
    const base = resolve('../../.tmp/judge-reference-unit'); await mkdir(base, { recursive: true }); directory = await mkdtemp(join(base, 'case-'));
    const file = join(directory, 'sessions/old.jsonl'); await mkdir(dirname(file));
    await writeFile(file, JSON.stringify({ type: 'session', id: 'old', cwd: directory }) + '\n');
    const map = resolvePiAcpSessionMapPaths(directory).upstreamPath; await mkdir(dirname(map), { recursive: true });
    await writeFile(map, JSON.stringify({ version: 1, sessions: { old: { sessionId: 'old', cwd: directory, sessionFile: file } } }));
    const saved = { ...ref, protectedRoot: directory, acpCwd: directory };
    const target = await savedJudgeReadTarget(saved, directory, 'harness'); expect(target?.isCurrent()).toBe(true); expect(target?.store.path.endsWith('harness.jsonl')).toBe(true);
    await writeFile(file, JSON.stringify({ type: 'session', id: 'foreign', cwd: directory }) + '\n');
    expect(await savedJudgeReadTarget(saved, directory)).toBeUndefined();
  });
  it('lists bounded authorized selectors and rejects arbitrary path, scope and stream arguments', async () => {
    const scopeId = judgeRecordReferenceId(ref); const scopes = [{ scopeId, scope: ref.scope }, { scopeId: 'b'.repeat(64), scope: { ...ref.scope, workerId: 'second' } }];
    const tools = createReadJudgeRecordsTool({ workers: ['worker'], list: async () => scopes, resolve: (_worker, selected) => {
      expect(selected).toBe('f'.repeat(64)); return undefined;
    } });
    const list = async (args: any) => JSON.parse((await tools.list_judge_record_scopes!.execute(args)).content[0]!.text!);
    expect(await list({ worker: 'worker', limit: 1 })).toMatchObject({ scopes: [scopes[0]], nextOffset: 1, total: 2 });
    expect(await list({ worker: 'worker', maxBytes: 256 })).toMatchObject({ scopes: [scopes[0]], byteLimited: true, nextOffset: 1 });
    await expect(list({ worker: 'worker', offset: -1 })).rejects.toThrow('bounds');
    await expect(list({ worker: 'worker', path: root })).rejects.toThrow('Unexpected');
    const read = tools.read_judge_records!;
    await expect(read.execute({ worker: 'worker', scope: ref.scope as any })).rejects.toThrow('Unexpected');
    await expect(read.execute({ worker: 'worker', stream: 'other' })).rejects.toThrow('stream');
    expect(JSON.parse((await read.execute({ worker: 'worker', scopeId: 'f'.repeat(64) })).content[0]!.text!)).toMatchObject({ status: 'unavailable', records: [] });
  });
});
