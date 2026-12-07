import { buildSessionProjection, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { createPiTranscriptHistorySnapshot, PiTranscriptAmbiguousToolCallError, type PiTranscriptWorkUnit } from '../../conductor/pi-transcript-history.js';

export interface CompactionWorkUnits {
  /** Units overlapping the newly summarized part of the active projection. */
  newlySummarized: PiTranscriptWorkUnit[];
  /** The newest recorded unit, including one which crosses the retained cut. */
  latest?: PiTranscriptWorkUnit;
  /** False when the transcript has ambiguous call IDs, so references cannot be inferred safely. */
  referencesAvailable: boolean;
}

/**
 * Select #987 boundaries from the same immutable active branch used by #988.
 * Projection order, not raw branch order, decides which entries are still
 * uncompressed: a compaction can retain entries preceding its own record.
 */
export function selectCompactionWorkUnits(branch: SessionEntry[], firstKeptEntryId: string): CompactionWorkUnits {
  const projection = buildSessionProjection(branch).entries;
  const cut = projection.findIndex(entry => entry.sourceEntry.id === firstKeptEntryId);
  if (cut < 0) throw new Error('The first retained entry is not in the active session projection.');
  const previous = projection.findIndex(entry => entry.sourceEntry.type === 'compaction' && entry.messages.length > 0);
  const start = previous < 0 ? 0 : previous + 1;
  if (cut < start) throw new Error('The retained entry precedes the current compaction boundary.');
  const indices = new Map(branch.map((entry, index) => [entry.id, index]));
  const summarized = projection.slice(start, cut)
    .filter(entry => entry.messages.length > 0 && entry.sourceEntry.type !== 'compaction')
    .map(entry => indices.get(entry.sourceEntry.id))
    .filter((index): index is number => index !== undefined)
    .sort((a, b) => a - b);
  let units: PiTranscriptWorkUnit[];
  try {
    units = createPiTranscriptHistorySnapshot(branch).listWorkUnits();
  } catch (error) {
    if (!(error instanceof PiTranscriptAmbiguousToolCallError)) throw error;
    // Do not fabricate references or make a legacy ambiguous transcript
    // permanently uncompacted; callers can describe it as unindexed history.
    return { newlySummarized: [], referencesAvailable: false };
  }
  const newlySummarized = units.filter(unit => {
    const first = indices.get(unit.startEntryId);
    const last = indices.get(unit.endEntryId);
    if (first === undefined || last === undefined) return false;
    let low = 0;
    let high = summarized.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (summarized[middle]! < first) low = middle + 1;
      else high = middle;
    }
    return low < summarized.length && summarized[low]! <= last;
  });
  const latest = units[units.length - 1];
  return { newlySummarized, ...(latest ? { latest } : {}), referencesAvailable: true };
}
