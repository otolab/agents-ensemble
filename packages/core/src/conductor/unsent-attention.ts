import { randomUUID } from 'node:crypto';

/** Metadata only: the invalid references must never be serialized or logged. */
export interface UnsentAttentionSummary {
  id: string;
  /** Present only if a send lease was actually accepted. */
  attemptId?: string;
  workflow: 'issue' | 'operator';
  reason: 'invalid-boundary-before-send' | 'pre-send-check-or-callback-failed' | 'watch-commit-uncertain-before-send';
  outcome: 'not-sent';
  location: 'process-memory';
  eventCount: number;
  operatorInputCount: number;
  frozenBatchId?: string;
}

// Strong ownership outside the transition core until process exit. No path
// requeues these values or passes them through normal runtime validation.
const retained = new Map<string, { summary: UnsentAttentionSummary; references: readonly unknown[]; inputTexts: readonly string[] }>();

export function retainUnsentAttention(input: {
  attemptId?: string;
  workflow: 'issue' | 'operator';
  references: readonly unknown[];
  inputTexts: readonly string[];
  reason?: UnsentAttentionSummary['reason'];
  frozenBatchId?: string;
}): UnsentAttentionSummary {
  const summary: UnsentAttentionSummary = {
    id: `unsent-${randomUUID()}`,
    ...(input.attemptId !== undefined ? { attemptId: input.attemptId } : {}),
    workflow: input.workflow,
    reason: input.reason ?? 'pre-send-check-or-callback-failed',
    outcome: 'not-sent',
    location: 'process-memory',
    eventCount: input.references.length,
    operatorInputCount: input.inputTexts.length,
    ...(input.frozenBatchId ? { frozenBatchId: input.frozenBatchId } : {}),
  };
  retained.set(summary.id, { summary, references: [...input.references], inputTexts: [...input.inputTexts] });
  return { ...summary };
}

export function listUnsentAttention(): UnsentAttentionSummary[] {
  return [...retained.values()].map(({ summary }) => ({ ...summary }));
}

/** Local debugging / inspection only. Do not pass references to JSON or logging. */
export function getUnsentAttentionReferences(id: string): readonly unknown[] | undefined {
  return retained.get(id)?.references.slice();
}

/** Only the pre-validation string snapshot, for a local sensitive inspection. */
export function getUnsentAttentionInputTexts(id: string): readonly string[] | undefined {
  return retained.get(id)?.inputTexts.slice();
}
