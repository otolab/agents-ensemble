import { randomUUID } from 'node:crypto';
import { extractJudgeVerdict, type JudgeVerdict, type Outcome } from '../pi/model-judge/verdict.js';

/** Supplied by the trusted caller, never selected from a record or a cursor. */
export interface JudgeRecordScope {
  workspace: { kind: 'issue' | 'workspace'; id: string; repoRoot: string };
  conductorSessionId: string;
  workerId: string;
  workerSessionId: string;
}

export type JudgeOperation =
  | { status: 'available'; executionId: string; toolCallId: string; toolName: string;
      parent: { status: 'root' } | { status: 'known'; executionId: string } | { status: 'unavailable' } }
  | { status: 'unavailable' };

export const JUDGE_SYSTEM_DEFER_REASONS = [
  'forwarded', 'observation_unavailable', 'configuration_unavailable', 'incomplete_input',
  'input_too_large', 'model_unconfigured', 'model_unavailable', 'invalid_configuration',
  'model_failure', 'invalid_response', 'timeout', 'aborted', 'unknown',
] as const;
export const JUDGE_GATE_RESOLUTIONS = [
  'policy_allow', 'policy_deny', 'session_approved', 'infrastructure_auto_allowed',
  'user_approved', 'user_approved_for_session', 'user_denied', 'auto_approved',
  'confirmation_unavailable', 'prompt_unanswered', 'authorizer_allowed', 'authorizer_denied', 'gate_error',
] as const;

export type JudgeAuthorizerReturn = { kind: 'allow' | 'defer' } | { kind: 'deny'; reason?: string };
type Fact =
  | { kind: 'evaluation'; evaluationId: string; startedAt: string; completedAt: string;
      authorizerReturn?: JudgeAuthorizerReturn;
      result: { kind: 'model'; verdict: JudgeVerdict }
        | { kind: 'system_defer'; reason: typeof JUDGE_SYSTEM_DEFER_REASONS[number];
            modelCall: 'not_started' | 'started' | 'unknown' } }
  | { kind: 'authorizer_return'; evaluationId: string;
      returned: JudgeAuthorizerReturn }
  // Gate facts deliberately do not claim which evaluation/authorizer was adopted.
  | { kind: 'gate_resolution'; result: 'allow' | 'deny'; resolution: typeof JUDGE_GATE_RESOLUTIONS[number] }
  // A returned permission response is neither a gate decision nor execution completion.
  | { kind: 'harness_response'; pendingId: string; decision: 'allow' | 'deny' | 'select' | 'cancelled'; optionId?: string };

export type JudgeRecordFact = Fact & {
  gate: { requestId: string; surface: string | null };
  operation: JudgeOperation;
};
export type JudgeRecord = JudgeRecordFact & {
  version: 1;
  recordId: string;
  scope: JudgeRecordScope;
  recordedAt: string;
};

export const JUDGE_RECORD_MAX_BYTES = 16 * 1024;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && Buffer.byteLength(v) <= 512;
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)
  && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const oneOf = (v: unknown, choices: readonly string[]) => typeof v === 'string' && choices.includes(v);
function keys(v: Record<string, unknown>, required: string[], optional: string[] = []): boolean {
  return required.every((key) => Object.hasOwn(v, key)) && Object.keys(v).every((key) => required.includes(key) || optional.includes(key));
}

export function isJudgeRecordScope(v: unknown): v is JudgeRecordScope {
  if (!object(v) || !keys(v, ['workspace', 'conductorSessionId', 'workerId', 'workerSessionId'])) return false;
  const w = v.workspace;
  return object(w) && keys(w, ['kind', 'id', 'repoRoot']) && oneOf(w.kind, ['issue', 'workspace'])
    && text(w.id) && typeof w.repoRoot === 'string' && w.repoRoot.trim().length > 0 && Buffer.byteLength(w.repoRoot) <= 4096
    && text(v.conductorSessionId) && text(v.workerId) && text(v.workerSessionId);
}

/** Stable identity includes the session, not just worker name or execution ID. */
export function judgeScopeIdentity(scope: JudgeRecordScope): string {
  if (!isJudgeRecordScope(scope)) throw new Error('Invalid judge record scope.');
  return JSON.stringify([scope.workspace.kind, scope.workspace.id, scope.workspace.repoRoot,
    scope.conductorSessionId, scope.workerId, scope.workerSessionId]);
}

function authorizerReturn(v: unknown): boolean {
  if (!object(v)) return false;
  return v.kind === 'deny' ? keys(v, ['kind'], ['reason']) && (v.reason === undefined
    || (typeof v.reason === 'string' && Array.from(v.reason).length <= 512))
    : oneOf(v.kind, ['allow', 'defer']) && keys(v, ['kind']);
}

function operation(v: unknown): boolean {
  if (!object(v)) return false;
  if (v.status === 'unavailable') return keys(v, ['status']);
  if (v.status !== 'available' || !keys(v, ['status', 'executionId', 'toolCallId', 'toolName', 'parent'])
    || !text(v.executionId) || !text(v.toolCallId) || !text(v.toolName) || !object(v.parent)) return false;
  const p = v.parent;
  return p.status === 'known' ? keys(p, ['status', 'executionId']) && text(p.executionId)
    : oneOf(p.status, ['root', 'unavailable']) && keys(p, ['status']);
}

/** Strict allowlist: unknown fields (including prompt/input/thinking) are rejected, not copied. */
export function isJudgeRecord(value: unknown): value is JudgeRecord {
  if (!object(value) || value.version !== 1 || !text(value.recordId) || !isJudgeRecordScope(value.scope)
    || !date(value.recordedAt) || !object(value.gate) || !keys(value.gate, ['requestId', 'surface'])
    || !text(value.gate.requestId) || !(value.gate.surface === null || text(value.gate.surface)) || !operation(value.operation)) return false;
  const common = ['version', 'recordId', 'scope', 'recordedAt', 'gate', 'operation', 'kind'];
  switch (value.kind) {
    case 'evaluation': {
      if (!keys(value, [...common, 'evaluationId', 'startedAt', 'completedAt', 'result'], ['authorizerReturn'])
        || (value.authorizerReturn !== undefined && !authorizerReturn(value.authorizerReturn)) || !text(value.evaluationId)
        || !date(value.startedAt) || !date(value.completedAt) || value.completedAt < value.startedAt || !object(value.result)) return false;
      const r = value.result;
      if (r.kind === 'model') return keys(r, ['kind', 'verdict']) && object(r.verdict) && !!extractJudgeVerdict(JSON.stringify(r.verdict));
      return r.kind === 'system_defer' && keys(r, ['kind', 'reason', 'modelCall'])
        && oneOf(r.reason, JUDGE_SYSTEM_DEFER_REASONS) && oneOf(r.modelCall, ['not_started', 'started', 'unknown']);
    }
    case 'authorizer_return': {
      return keys(value, [...common, 'evaluationId', 'returned']) && text(value.evaluationId) && authorizerReturn(value.returned);
    }
    case 'gate_resolution':
      return keys(value, [...common, 'result', 'resolution']) && oneOf(value.result, ['allow', 'deny']) && oneOf(value.resolution, JUDGE_GATE_RESOLUTIONS);
    case 'harness_response':
      return keys(value, [...common, 'pendingId', 'decision'], ['optionId']) && text(value.pendingId)
        && oneOf(value.decision, ['allow', 'deny', 'select', 'cancelled'])
        && (value.optionId === undefined || text(value.optionId)) && (value.decision !== 'select' || text(value.optionId));
    default: return false;
  }
}

/** Also detaches the record from mutable caller-owned objects. No model invocation. */
export function encodeJudgeRecord(value: unknown): string | undefined {
  try {
    const line = JSON.stringify(value) + '\n';
    if (Buffer.byteLength(line) > JUDGE_RECORD_MAX_BYTES || !isJudgeRecord(JSON.parse(line))) return undefined;
    return line;
  } catch { return undefined; }
}

export function newJudgeRecord(scope: JudgeRecordScope, fact: JudgeRecordFact, recordedAt = new Date().toISOString()): JudgeRecord {
  if (['version', 'recordId', 'scope', 'recordedAt'].some((key) => Object.hasOwn(fact, key))) throw new Error('Invalid judge record fact.');
  const value = { ...fact, version: 1 as const, recordId: randomUUID(), scope, recordedAt };
  const encoded = encodeJudgeRecord(value);
  if (!encoded) throw new Error('Invalid judge record.');
  return JSON.parse(encoded) as JudgeRecord;
}

export interface JudgeRecordFilter {
  kind?: JudgeRecord['kind'];
  evaluationId?: string;
  requestId?: string;
  surface?: string;
  executionId?: string;
  parentExecutionId?: string;
  modelOutcome?: Outcome;
  since?: string;
  until?: string;
}

export function matchesJudgeRecord(record: JudgeRecord, filter: JudgeRecordFilter): boolean {
  return (filter.kind === undefined || record.kind === filter.kind)
    && (filter.evaluationId === undefined || ('evaluationId' in record && record.evaluationId === filter.evaluationId))
    && (filter.requestId === undefined || record.gate.requestId === filter.requestId)
    && (filter.surface === undefined || record.gate.surface === filter.surface)
    && (filter.executionId === undefined || (record.operation.status === 'available' && record.operation.executionId === filter.executionId))
    && (filter.parentExecutionId === undefined || (record.operation.status === 'available' && record.operation.parent.status === 'known' && record.operation.parent.executionId === filter.parentExecutionId))
    && (filter.modelOutcome === undefined || (record.kind === 'evaluation' && record.result.kind === 'model' && record.result.verdict.outcome === filter.modelOutcome))
    && (filter.since === undefined || record.recordedAt >= filter.since)
    && (filter.until === undefined || record.recordedAt <= filter.until);
}

export function normalizeJudgeRecordFilter(filter: JudgeRecordFilter = {}): JudgeRecordFilter {
  const result: JudgeRecordFilter = {};
  const allowed = ['kind', 'evaluationId', 'requestId', 'surface', 'executionId', 'parentExecutionId', 'modelOutcome', 'since', 'until'];
  if (!object(filter) || Object.keys(filter).some((key) => !allowed.includes(key))) throw new Error('Invalid judge record filter.');
  for (const key of allowed) {
    const value = filter[key as keyof JudgeRecordFilter];
    if (value === undefined) continue;
    if (!text(value)) throw new Error('Invalid judge record filter.');
    Object.assign(result, { [key]: value });
  }
  if ((result.kind !== undefined && !oneOf(result.kind, ['evaluation', 'authorizer_return', 'gate_resolution', 'harness_response']))
    || (result.modelOutcome !== undefined && !oneOf(result.modelOutcome, ['allow', 'deny', 'defer']))
    || (result.since !== undefined && !date(result.since)) || (result.until !== undefined && !date(result.until))
    || (result.since !== undefined && result.until !== undefined && result.since > result.until)) throw new Error('Invalid judge record filter.');
  return result;
}
