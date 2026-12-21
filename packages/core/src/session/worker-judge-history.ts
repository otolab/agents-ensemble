import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { findSessionResumeStoreBySelector } from './session-resume-store.js';
import { readWorkerSessionHistory } from './worker-session-history.js';
import { authorizedJudgeRecordReferences, judgeRecordReferenceId } from './judge-record-reference.js';
import { resolveSessionPersistenceScope } from './session-persistence-scope.js';

const REQUEST_ID = /^perm-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JUDGE = 'ensemble-model-judge';
type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): string | null => typeof value === 'string' && value.length > 0 ? value : null;
const numeric = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const isJudgeEvidence = (row: RecordValue): boolean =>
  (typeof row.event === 'string' && row.event.startsWith('ensemble_model_judge.')) ||
  ((row.event === 'permission_request.approved' || row.event === 'permission_request.denied') &&
    object(row.decidedBy) && row.decidedBy.kind === 'authorizer' && row.decidedBy.name === JUDGE);
const usableToolCallId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && !value.endsWith('…');

export interface JudgeRecord {
  worker: string;
  requestId: string;
  toolCallId: string;
  toolName: string | null;
  inputPreview: string | null;
  /** Distinct observed evidence; a request can contain both defer and allow. */
  outcomes: Array<'allow' | 'defer' | 'deny'>;
  deferReasons: string[];
  diagnostics: string[];
  /** Review-log order, not a guarantee of causal order across concurrent writers. */
  history: Array<{ event: string; decidedBy: string | null; judgeVerdict: string | null; elapsedMs: number | null; usageOutput: number | null; usageReasoning: number | null; requestedOutputLimit: number | null }>;
  decisionConflicts: Array<{ event: string; verdict: string }>;
  elapsedMs: number | null;
  usageOutput: number | null;
  usageReasoning: number | null;
  requestedOutputLimit: number | null;
  resolution: string;
  ambiguous: boolean;
}

export async function readWorkerJudgeHistory(input: {
  repoRoot: string;
  conductorAgentId: string;
  githubRepo?: string;
  issueUrl?: string;
  workerName?: string;
  generation?: number;
  reviewLog: string;
}) {
  if (input.generation !== undefined && (!input.workerName || !Number.isSafeInteger(input.generation) || input.generation < 1)) {
    throw new Error('--generation requires --worker and a positive integer.');
  }
  const located = await findSessionResumeStoreBySelector(input.repoRoot, input);
  if (!located) throw new Error(`No saved session found for ${input.conductorAgentId}.`);
  if (!object(located.resumeStore.profile) || !Array.isArray(located.resumeStore.profile.workers) ||
      !located.resumeStore.profile.workers.every((worker: unknown) => object(worker) && typeof worker.name === 'string' && worker.name.length > 0)) {
    throw new Error('Saved session profile has no valid worker roster.');
  }
  const registered = new Set([
    ...located.resumeStore.profile.workers.map((worker) => worker.name),
    ...Object.keys(located.resumeStore.workers), ...Object.keys(located.resumeStore.workerFailures ?? {}),
  ]);
  const names = input.workerName ? [input.workerName] : [...registered].sort();
  if (input.workerName && !registered.has(input.workerName)) {
    throw new Error(`No saved worker session found for ${input.workerName}.`);
  }
  const workers: Array<{ worker: string; status: string; reason?: string; incomplete?: boolean }> = [];
  const owners = new Map<string, string[]>();
  for (const worker of names) {
    try {
      const result = await readWorkerSessionHistory({ ...input, workerName: worker, includePiToolCalls: true });
      if (result.status !== 'supported' || !result.piToolCalls) {
        workers.push({ worker, status: result.status === 'supported' ? 'unsupported' : result.status, reason: result.reason ?? 'Pi worker transcript required.' });
        continue;
      }
      workers.push({ worker, status: 'available', incomplete: result.piToolCalls.incomplete });
      for (const id of result.piToolCalls.ids) owners.set(id, [...(owners.get(id) ?? []), worker]);
    } catch (error) {
      workers.push({ worker, status: 'unavailable', reason: error instanceof Error ? error.message : String(error) });
    }
  }

  const groups = new Map<string, RecordValue[]>();
  let malformedLines = 0;
  let unlinkedJudgeLines = 0;
  let logError: string | null = null;
  try {
    const stream = createReadStream(input.reviewLog, { encoding: 'utf8' });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.trim()) continue;
      let item: unknown;
      try { item = JSON.parse(line); } catch { malformedLines++; continue; }
      if (!object(item) || typeof item.event !== 'string') { malformedLines++; continue; }
      const id = item.requestId;
      if (typeof id !== 'string' || !REQUEST_ID.test(id)) {
        if (isJudgeEvidence(item)) unlinkedJudgeLines++;
        continue;
      }
      const group = groups.get(id) ?? [];
      group.push(item); groups.set(id, group);
    }
  } catch (error) { logError = error instanceof Error ? error.message : String(error); }

  const records: JudgeRecord[] = [];
  let ambiguousRequests = 0;
  let judgeLinesWithoutWaiting = 0;
  let judgeLinesWithoutToolCallId = 0;
  if (!logError) for (const [requestId, group] of groups) {
    const waiting = group.filter((r) => r.event === 'permission_request.waiting');
    const candidates = waiting.filter((r) => usableToolCallId(r.toolCallId) && owners.has(r.toolCallId));
    if (candidates.length === 0) {
      // These are shared-log diagnostics, not evidence about the selected session.
      const judgeLines = group.filter(isJudgeEvidence).length;
      if (waiting.length === 0) judgeLinesWithoutWaiting += judgeLines;
      else if (waiting.some((r) => !usableToolCallId(r.toolCallId))) judgeLinesWithoutToolCallId += judgeLines;
      continue;
    }
    const first = candidates[0]!;
    const toolCallId = first.toolCallId as string;
    const matches = owners.get(toolCallId)!;
    if (waiting.length !== 1 || matches.length !== 1) { ambiguousRequests++; continue; }
    const defers = group.filter((r) => typeof r.event === 'string' && r.event.startsWith('ensemble_model_judge.defer.'));
    const diagnosticRows = group.filter((r) => typeof r.event === 'string' && (r.event.startsWith('ensemble_model_judge.invalid_response.') || r.event.startsWith('ensemble_model_judge.invalid_verdict.stop.')));
    const decisions = group.filter((r) => r.event === 'permission_request.approved' || r.event === 'permission_request.denied');
    const judgeDecisions = decisions.filter((r) => object(r.decidedBy) && r.decidedBy.kind === 'authorizer' && r.decidedBy.name === JUDGE && (r.decidedBy.verdict === 'allow' || r.decidedBy.verdict === 'deny'));
    const conflictingDecisions = judgeDecisions.filter((r) => object(r.decidedBy) &&
      ((r.event === 'permission_request.approved' && r.decidedBy.verdict === 'deny') ||
       (r.event === 'permission_request.denied' && r.decidedBy.verdict === 'allow')));
    const consistentDecisions = judgeDecisions.filter((r) => !conflictingDecisions.includes(r));
    if (defers.length === 0 && judgeDecisions.length === 0) continue;
    const outcomes: JudgeRecord['outcomes'] = [];
    if (defers.length) outcomes.push('defer');
    if (consistentDecisions.some((r) => object(r.decidedBy) && r.decidedBy.verdict === 'allow')) outcomes.push('allow');
    if (consistentDecisions.some((r) => object(r.decidedBy) && r.decidedBy.verdict === 'deny')) outcomes.push('deny');
    const metric = (key: string): number | null => {
      const values = defers.map((r) => numeric(r[key]));
      return values.length === 1 ? values[0]! : null;
    };
    let resolution = 'not-recorded';
    if (conflictingDecisions.length > 0) resolution = 'contradictory';
    else if (decisions.length > 1) resolution = 'ambiguous';
    else if (decisions.length === 1) {
      const decision = decisions[0]!;
      const source = object(decision.decidedBy) ? decision.decidedBy : {};
      const result = decision.event === 'permission_request.approved' ? 'approved' : 'denied';
      resolution = `${string(source.kind) ?? 'unknown'}${source.via === 'select' ? '/select' : ''}:${result}`;
    }
    records.push({ worker: matches[0]!, requestId, toolCallId,
      toolName: string(first.toolName), inputPreview: string(first.toolInputPreview) ?? string(first.command) ?? string(first.path) ?? string(first.target),
      outcomes, deferReasons: [...new Set(defers.map((r) => (r.event as string).slice('ensemble_model_judge.defer.'.length)))],
      diagnostics: [...new Set(diagnosticRows.map((r) => r.event as string))],
      decisionConflicts: conflictingDecisions.map((r) => ({ event: r.event as string, verdict: (r.decidedBy as RecordValue).verdict as string })),
      history: group.filter((r) => defers.includes(r) || diagnosticRows.includes(r) || decisions.includes(r)).map((r) => {
        const source = object(r.decidedBy) ? r.decidedBy : {};
        return { event: r.event as string,
          decidedBy: source.kind ? `${string(source.kind) ?? 'unknown'}${source.name ? `/${string(source.name)}` : ''}${source.via ? `/${string(source.via)}` : ''}` : null,
          judgeVerdict: source.kind === 'authorizer' && source.name === JUDGE ? string(source.verdict) : null,
          elapsedMs: numeric(r.elapsedMs), usageOutput: numeric(r.usageOutput),
          usageReasoning: numeric(r.usageReasoning), requestedOutputLimit: numeric(r.requestedOutputLimit) };
      }),
      elapsedMs: metric('elapsedMs'), usageOutput: metric('usageOutput'), usageReasoning: metric('usageReasoning'), requestedOutputLimit: metric('requestedOutputLimit'),
      resolution, ambiguous: conflictingDecisions.length > 0 || defers.length > 1 || decisions.length > 1,
    });
  }
  const totals = { requests: records.filter((record) => record.outcomes.length > 0).length, allow: 0, defer: 0, deny: 0,
    deferReasons: Object.create(null) as Record<string, number>,
    diagnostics: Object.create(null) as Record<string, number>,
    resolutions: Object.create(null) as Record<string, number>,
    deferredResolutions: Object.create(null) as Record<string, number> };
  for (const record of records) {
    for (const outcome of record.outcomes) totals[outcome]++;
    for (const reason of record.deferReasons) totals.deferReasons[reason] = (totals.deferReasons[reason] ?? 0) + 1;
    for (const diagnostic of record.diagnostics) totals.diagnostics[diagnostic] = (totals.diagnostics[diagnostic] ?? 0) + 1;
    if (record.outcomes.length > 0) totals.resolutions[record.resolution] = (totals.resolutions[record.resolution] ?? 0) + 1;
    if (record.outcomes.includes('defer')) totals.deferredResolutions[record.resolution] = (totals.deferredResolutions[record.resolution] ?? 0) + 1;
  }
  const contradictoryRequests = records.filter((record) => record.decisionConflicts.length > 0).length;
  const recordingReferences = names.flatMap(worker => {
    const saved = located.resumeStore.workers[worker];
    const generations = saved?.generations ?? [];
    const selected = input.generation ?? generations.length + 1;
    const sessionId = selected === generations.length + 1 ? saved?.acpSessionId : generations[selected - 1]?.acpSessionId;
    return authorizedJudgeRecordReferences(saved, located.resumeStore.conductorAgentId, { kind: resolveSessionPersistenceScope(located.resumeStore.issueUrl).kind, id: located.resumeStore.issueUrl })
      .filter(ref => ref.scope.workerSessionId === sessionId)
      .map(ref => ({ worker, scopeId: judgeRecordReferenceId(ref), scope: ref.scope }));
  });
  const recordingReferenceDiagnostics = names.flatMap(worker => {
    const code = located.resumeStore.workers[worker]?.judgeRecordReferenceDiagnostic;
    return code ? [{ worker, code }] : [];
  });
  // References are provenance only. Never fold evaluation rows into the legacy request-level counts.
  return { conductorAgentId: input.conductorAgentId, recordingReferences, ...(recordingReferenceDiagnostics.length ? { recordingReferenceDiagnostics } : {}), unit: 'permission-request', coverage: 'identified-records-only',
    complete: false, workers, log: { path: input.reviewLog, status: logError ? 'unavailable' : 'available', error: logError, malformedLines, unlinkedJudgeLines, judgeLinesWithoutWaiting, judgeLinesWithoutToolCallId, ambiguousRequests, contradictoryRequests }, totals: logError ? null : totals, records };
}
