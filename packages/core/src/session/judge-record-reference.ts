import { createHash } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { isJudgeRecordScope, judgeScopeIdentity, type JudgeRecordScope } from './judge-record.js';
import type { WorkerSessionResumeStore } from './session-resume-store.js';

/** Persisted only by the harness alongside its existing confirmed session/generation references. */
export interface JudgeRecordReference { scope: JudgeRecordScope; protectedRoot: string; acpCwd: string }
export function judgeRecordReferenceId(reference: JudgeRecordReference): string {
  return createHash('sha256').update(judgeScopeIdentity(reference.scope)).digest('hex');
}
export function parseJudgeRecordReferences(value: unknown): JudgeRecordReference[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid judge record references.');
  return value.map(item => {
    if (!item || typeof item !== 'object' || !isJudgeRecordScope(item.scope)
      || Object.keys(item).sort().join(',') !== 'acpCwd,protectedRoot,scope'
      || typeof item.protectedRoot !== 'string' || !isAbsolute(item.protectedRoot) || resolve(item.protectedRoot) !== item.protectedRoot
      || typeof item.acpCwd !== 'string' || !isAbsolute(item.acpCwd)) throw new Error('Invalid judge record reference.');
    return structuredClone(item) as JudgeRecordReference;
  });
}
export function authorizedJudgeRecordReferences(worker: WorkerSessionResumeStore | undefined, conductorSessionId: string,
  workspace: Pick<JudgeRecordScope['workspace'], 'kind' | 'id'>): JudgeRecordReference[] {
  if (!worker) return [];
  const generations = [{ acpSessionId: worker.acpSessionId, acpCwd: worker.acpCwd, piWorkerHome: worker.piWorkerHome }, ...(worker.generations ?? [])];
  return (worker.judgeRecordReferences ?? []).filter(ref => ref.scope.conductorSessionId === conductorSessionId
    && ref.scope.workspace.kind === workspace.kind && ref.scope.workspace.id === workspace.id
    && generations.some(generation => generation.acpSessionId === ref.scope.workerSessionId
      && generation.piWorkerHome === ref.protectedRoot && generation.acpCwd === ref.acpCwd));
}
export function addJudgeRecordReference(references: JudgeRecordReference[] | undefined, reference: JudgeRecordReference | undefined): JudgeRecordReference[] {
  if (!reference) return references ?? [];
  const id = judgeRecordReferenceId(reference);
  return [...(references ?? []).filter(item => judgeRecordReferenceId(item) !== id), reference];
}
