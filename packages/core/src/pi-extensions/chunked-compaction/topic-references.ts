import { createPiTranscriptHistorySnapshot, PiTranscriptAmbiguousToolCallError, type PiTranscriptHistorySnapshot, type PiTranscriptWorkUnit } from '../../conductor/pi-transcript-history.js';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';

export interface TopicReferenceContract {
  /** Real start IDs from the same immutable branch as the fork. */
  allowedIds: string[];
  /** At least one of these newly summarized IDs must be referenced when nonempty. */
  requiredIds: string[];
  allowUnindexed: boolean;
  snapshot?: PiTranscriptHistorySnapshot;
  units: PiTranscriptWorkUnit[];
}

export function createTopicReferenceContract(input: {
  branch: SessionEntry[];
  referencesAvailable: boolean;
  newlySummarizedIds: string[];
  previousSummary?: string;
  allowUnindexed: boolean;
}): TopicReferenceContract {
  if (!input.referencesAvailable) return { allowedIds: [], units: [], requiredIds: [], allowUnindexed: true };
  const snapshot = createPiTranscriptHistorySnapshot(input.branch);
  try {
    const units = snapshot.listWorkUnits();
    const allIds = units.map(unit => unit.startEntryId);
    const all = new Set(allIds);
    const base: TopicReferenceContract = { snapshot, units, allowedIds: allIds, requiredIds: [], allowUnindexed: true };
    const prior = input.previousSummary?.match(/^## Topics\n([^\n]+)\n\n## Continuation(?:\n|$)/)?.[1];
    const priorIds: string[] = prior && validateTopicReferences(prior, base)
      ? (JSON.parse(prior) as { topics: Array<{ workUnitStartEntryIds: string[] }> }).topics.flatMap(topic => topic.workUnitStartEntryIds)
      : [];
    const requiredIds = [...new Set(input.newlySummarizedIds)];
    if (requiredIds.some(id => !all.has(id))) throw new Error('Work-unit index changed during scope construction.');
    const eligible = new Set([...requiredIds, ...priorIds]);
    return { snapshot, units, allowedIds: allIds.filter(id => eligible.has(id)), requiredIds, allowUnindexed: input.allowUnindexed };
  } catch (error) {
    if (!(error instanceof PiTranscriptAmbiguousToolCallError)) throw error;
    return { allowedIds: [], units: [], requiredIds: [], allowUnindexed: true };
  }
}

/**
 * Topics are JSON, not free-form references or model-supplied ranges. Validate
 * every reference with the #988 snapshot reader on the captured branch. This
 * checks existence/readability and exact logical range, not semantic relevance.
 */
export function validateTopicReferences(text: string, contract: TopicReferenceContract): boolean {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return false; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const object = value as Record<string, unknown>;
  if (Object.keys(object).length !== 1 || !Array.isArray(object.topics) || object.topics.length === 0) return false;
  const units = new Map(contract.units.map(unit => [unit.startEntryId, unit]));
  const allowed = new Set(contract.allowedIds);
  const checked = new Set<string>();
  for (const value of object.topics) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const topic = value as Record<string, unknown>;
    if (Object.keys(topic).some(key => key !== 'text' && key !== 'workUnitStartEntryIds' && key !== 'unindexed')) return false;
    if (typeof topic.text !== 'string' || !topic.text.trim() || /\[work-unit\s*:/i.test(topic.text)) return false;
    if (!Array.isArray(topic.workUnitStartEntryIds) || topic.workUnitStartEntryIds.some(id => typeof id !== 'string' || !id)) return false;
    if (topic.unindexed !== undefined && typeof topic.unindexed !== 'boolean') return false;
    const ids = topic.workUnitStartEntryIds as string[];
    if (new Set(ids).size !== ids.length) return false;
    if (!ids.length && (topic.unindexed !== true || !contract.allowUnindexed)) return false;
    if (topic.unindexed === true && !contract.allowUnindexed) return false;
    for (const id of ids) {
      const unit = units.get(id);
      if (!unit || !allowed.has(id) || !contract.snapshot) return false;
      if (checked.has(id)) continue;
      try {
        const page = contract.snapshot.readRange({ selection: { kind: 'workUnit', startEntryId: id }, limit: 1 });
        if (page.logicalRange.startEntryId !== id || page.logicalRange.endEntryId !== unit.endEntryId) return false;
      } catch { return false; }
      checked.add(id);
    }
  }
  return !contract.requiredIds.length || contract.requiredIds.some(id => checked.has(id));
}
