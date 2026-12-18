import type { AgentSession } from '@earendil-works/pi-coding-agent';

/** Bridge Pi 1.6's nullable hook cut to its persisted self-reference for manual compaction. */
export function normalizeEmptyCompactionResult(session: AgentSession): void {
  const compact = session.compact.bind(session);
  session.compact = async (...args) => {
    const existing = new Set(session.sessionManager.getEntries().map(entry => entry.id));
    const result = await compact(...args);
    if (result.firstKeptEntryId !== null) return result;
    const candidates = session.sessionManager.getEntries().filter(entry =>
      entry.type === 'compaction' && !existing.has(entry.id) && entry.fromHook === true &&
      entry.firstKeptEntryId === entry.id && entry.summary === result.summary && entry.tokensBefore === result.tokensBefore);
    if (candidates.length !== 1) throw new Error('Could not identify the saved empty-tail compaction.');
    return { ...result, firstKeptEntryId: candidates[0]!.id };
  };
}
