import { buildSessionProjection, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { createPiTranscriptHistorySnapshot, PiTranscriptAmbiguousToolCallError, type PiTranscriptWorkUnit } from '../../conductor/pi-transcript-history.js';

export const DEFAULT_MAX_WORK_REFERENCES = 5;

export type WorkReferences =
  | { outcome: 'disabled' | 'empty' | 'unavailable'; entries: [] }
  | { outcome: 'included'; entries: { startEntryId: string; statusLine: string }[] };

/** Select recorded start markers, never later status updates or unit end details. */
export function selectWorkReferences(branch: SessionEntry[], firstKeptEntryId: string | null, limit = DEFAULT_MAX_WORK_REFERENCES): WorkReferences {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('Work reference limit must be a non-negative safe integer.');
  if (limit === 0) return { outcome: 'disabled', entries: [] };
  const projection = buildSessionProjection(branch).entries;
  if (firstKeptEntryId !== null && !projection.some(entry => entry.sourceEntry.id === firstKeptEntryId)) {
    throw new Error('The first retained entry is not in the active session projection.');
  }
  const indices = new Map(branch.map((entry, index) => [entry.id, index]));
  if (indices.size !== branch.length) throw new Error('Duplicate branch entry ID.');
  const cut = firstKeptEntryId === null ? branch.length : indices.get(firstKeptEntryId);
  if (cut === undefined) throw new Error('The first retained entry is not in the active branch.');
  let units: PiTranscriptWorkUnit[];
  try {
    units = createPiTranscriptHistorySnapshot(branch).listWorkUnits();
  } catch (error) {
    if (!(error instanceof PiTranscriptAmbiguousToolCallError)) throw error;
    return { outcome: 'unavailable', entries: [] };
  }
  const eligible = units.filter(unit => {
    const start = indices.get(unit.startEntryId);
    if (start === undefined) throw new Error('Work-unit start is not in the active branch.');
    return start < cut;
  });
  const entries = eligible.slice(-limit).reverse().map(({ startEntryId, statusLine }) => ({ startEntryId, statusLine }));
  return entries.length ? { outcome: 'included', entries } : { outcome: 'empty', entries: [] };
}

/** Render only source values; neither status text nor IDs may create markup. */
export function formatWorkReferences(references: WorkReferences): string | undefined {
  if (references.outcome === 'disabled') return undefined;
  if (references.outcome === 'empty') return '(none)';
  if (references.outcome === 'unavailable') return '(unavailable: ambiguous tool calls)';
  const escape = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_{}\[\]()#+.!|~-]/g, '\\$&');
  return references.entries.map(({ startEntryId, statusLine }) => `- ${escape(startEntryId)}: ${escape(statusLine)}`).join('\n');
}
