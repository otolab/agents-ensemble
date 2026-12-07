import { isDeepStrictEqual } from 'node:util';
import type { Context, Message } from '@earendil-works/pi-ai';
import { buildSessionProjection, type AgentSession, type SessionBeforeCompactEvent, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { selectCompactionWorkUnits } from './work-units.js';
import { createTopicReferenceContract, type TopicReferenceContract } from './topic-references.js';

/** Safe, body-free reason for refusing to use an inconsistent cut. */
export class WorkStateScopeError extends Error {
  constructor(readonly reason: 'branch-changed' | 'cut' | 'preparation' | 'prefix-mapping' | 'tool-boundary') {
    super(`Work-state scope mismatch: ${reason}`);
    this.name = 'WorkStateScopeError';
  }
}

export function assertCompactionBranch(session: AgentSession, branch: SessionEntry[]): void {
  if (!isDeepStrictEqual(session.sessionManager.getBranch(), branch)) throw new WorkStateScopeError('branch-changed');
}

type MessageRange = { first: number; last: number };
type MappedEntry = { id: string; branchIndex: number; position: number; messages: Message[] };

function range(entries: readonly MappedEntry[]): MessageRange | undefined {
  const visible = entries.filter(entry => entry.messages.length > 0);
  if (!visible.length) return undefined;
  const first = visible[0]!;
  const last = visible[visible.length - 1]!;
  return { first: first.position, last: last.position + last.messages.length - 1 };
}

function entryRange(entries: readonly MappedEntry[]): { startEntryId: string; endEntryId: string } | undefined {
  const visible = entries.filter(entry => entry.messages.length > 0);
  return visible.length ? { startEntryId: visible[0]!.id, endEntryId: visible[visible.length - 1]!.id } : undefined;
}

/**
 * Describe Pi's cut in the unchanged, converted logical fork prefix. Positions
 * are 1-based logical messages, not provider token offsets or annotated text.
 * No source body or status line is copied into the metadata. Providers may fold
 * messages or system state, so a model is not guaranteed to recover these
 * positions or follow the references. Reference validation checks readability,
 * not whether a model chose the semantically relevant unit. Raw history reads
 * may include omitted/edited entries and expand tool pairs.
 * Metadata grows with the number of selected units; it has no independent cap.
 */
export async function buildWorkStateScope(input: {
  session: AgentSession;
  branch: SessionEntry[];
  preparation: SessionBeforeCompactEvent['preparation'];
  prefix: Context;
}): Promise<{ text: string; topicsText: string; firstKeptMessageIndex: number; references: TopicReferenceContract }> {
  const { session, branch, preparation, prefix } = input;
  const projection = buildSessionProjection(branch);
  const entries = projection.entries;
  const cut = entries.findIndex(entry => entry.sourceEntry.id === preparation.firstKeptEntryId);
  const previous = entries.findIndex(entry => entry.sourceEntry.type === 'compaction' && entry.messages.length > 0);
  const start = previous < 0 ? 0 : previous + 1;
  if (cut < start || cut < 0) throw new WorkStateScopeError('cut');
  const checkpoint = previous < 0 ? undefined : entries[previous]!.sourceEntry;
  if ((checkpoint?.type === 'compaction' ? checkpoint.summary : undefined) !== preparation.previousSummary) {
    throw new WorkStateScopeError('preparation');
  }
  // Mirrors Pi's projection extraction: system state and nested compactions
  // are not summarized as conversation. Both split-turn pieces precede cut.
  const summarized = entries.slice(start, cut).flatMap(entry => entry.sourceEntry.type === 'compaction'
    ? [] : entry.messages.filter(message => message.role !== 'system'));
  if ((!preparation.isSplitTurn && preparation.turnPrefixMessages.length > 0) ||
      !isDeepStrictEqual(summarized, [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages])) {
    throw new WorkStateScopeError('preparation');
  }

  const branchIndices = new Map(branch.map((entry, index) => [entry.id, index]));
  if (branchIndices.size !== branch.length) throw new WorkStateScopeError('cut');
  const mapped: MappedEntry[] = [];
  const converted: Message[] = [];
  for (const entry of entries) {
    const branchIndex = branchIndices.get(entry.sourceEntry.id);
    if (branchIndex === undefined) throw new WorkStateScopeError('cut');
    const messages = await session.agent.convertToLlm(entry.messages);
    mapped.push({ id: entry.sourceEntry.id, branchIndex, position: converted.length + 1, messages });
    converted.push(...messages);
  }
  // Do not guess positions if a context hook or converter reordered/edited the
  // transcript, or if conversion of individual entries is not compositional.
  if (!isDeepStrictEqual(converted, prefix.messages)) throw new WorkStateScopeError('prefix-mapping');

  // Detect known pairs crossing the actual cut, without rejecting incomplete or
  // ambiguous legacy records that do not establish a crossing. Pi's normal cut
  // points already keep an assistant call with its following results.
  const pending = new Map<string, boolean[]>();
  for (let i = start; i < mapped.length; i++) {
    const retained = i >= cut;
    for (const message of mapped[i]!.messages) {
      if (message.role === 'assistant') {
        for (const block of message.content) {
          if (block.type !== 'toolCall') continue;
          const calls = pending.get(block.id) ?? [];
          calls.push(retained);
          pending.set(block.id, calls);
        }
      } else if (message.role === 'toolResult') {
        const calls = pending.get(message.toolCallId);
        if (!calls?.length) continue;
        // Multiple outstanding same IDs are ambiguous; reject only when any
        // possible match would cross the boundary, otherwise retain legacy data.
        if (calls.some(side => side !== retained)) throw new WorkStateScopeError('tool-boundary');
        calls.shift();
        if (!calls.length) pending.delete(message.toolCallId);
      }
    }
  }

  let historyEnd = cut;
  if (preparation.isSplitTurn && preparation.turnPrefixMessages.length) {
    let count = 0;
    for (let i = start; i < cut; i++) {
      const entry = entries[i]!;
      const length = entry.sourceEntry.type === 'compaction' ? 0 : entry.messages.filter(message => message.role !== 'system').length;
      if (length && count === preparation.messagesToSummarize.length) { historyEnd = i; break; }
      count += length;
    }
    if (historyEnd === cut) throw new WorkStateScopeError('preparation');
  }

  const selection = selectCompactionWorkUnits(branch, preparation.firstKeptEntryId);
  const firstUnitIndex = selection.newlySummarized.reduce(
    (first, unit) => Math.min(first, branchIndices.get(unit.startEntryId)!),
    Number.POSITIVE_INFINITY,
  );
  const allowUnindexed = Boolean(checkpoint) || !selection.referencesAvailable || entries.slice(start, cut).some(entry =>
    entry.sourceEntry.type !== 'compaction' && entry.messages.some(message => message.role !== 'system') &&
    branchIndices.get(entry.sourceEntry.id)! < firstUnitIndex);
  const references = createTopicReferenceContract({
    branch,
    referencesAvailable: selection.referencesAvailable,
    newlySummarizedIds: selection.newlySummarized.map(unit => unit.startEntryId),
    previousSummary: preparation.previousSummary,
    allowUnindexed,
  });
  const selected = [...selection.newlySummarized];
  if (selection.latest && !selected.some(unit => unit.startEntryId === selection.latest!.startEntryId)) selected.push(selection.latest);
  const spans = selected.map(unit => ({
    unit,
    first: branchIndices.get(unit.startEntryId)!,
    last: branchIndices.get(unit.endEntryId)!,
    summarizedEntries: [] as MappedEntry[],
    retainedEntries: [] as MappedEntry[],
  })).sort((a, b) => a.first - b.first);
  for (let index = start; index < mapped.length; index++) {
    const entry = mapped[index]!;
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (spans[middle]!.first <= entry.branchIndex) low = middle + 1;
      else high = middle;
    }
    const span = spans[low - 1];
    if (span && entry.branchIndex <= span.last) {
      (index < cut ? span.summarizedEntries : span.retainedEntries).push(entry);
    }
  }
  const units = spans.map(({ unit, summarizedEntries, retainedEntries }) => {
    const newlySummarized = range(summarizedEntries);
    const retained = range(retainedEntries);
    return {
      startEntryId: unit.startEntryId,
      ...(newlySummarized ? { newlySummarized, newlySummarizedEntries: entryRange(summarizedEntries) } : {}),
      ...(retained ? { retained, retainedEntries: entryRange(retainedEntries) } : {}),
    };
  });
  const metadata = {
    version: 1,
    logicalPrefixMessages: prefix.messages.length,
    firstKeptEntryId: preparation.firstKeptEntryId,
    splitTurn: preparation.isSplitTurn,
    ...(checkpoint ? { previousCheckpointEntryId: checkpoint.id, previousCheckpoint: range(mapped.slice(previous, previous + 1)) } : {}),
    newlySummarized: range(mapped.slice(start, cut)),
    newlySummarizedEntries: entryRange(mapped.slice(start, cut)),
    ...(preparation.isSplitTurn ? { history: range(mapped.slice(start, historyEnd)), turnPrefix: range(mapped.slice(historyEnd, cut)) } : {}),
    retained: range(mapped.slice(cut)),
    retainedEntries: entryRange(mapped.slice(cut)),
    workUnitReferencesAvailable: selection.referencesAvailable,
    referenceableWorkUnitStartEntryIds: references.allowedIds,
    unindexedTopicsAllowed: references.allowUnindexed,
    newlySummarizedWorkUnitStartEntryIds: references.requiredIds,
    ...(selection.latest ? { latestWorkUnitStartEntryId: selection.latest.startEntryId } : {}),
    workUnits: units,
  };
  const firstKeptMessageIndex = mapped[cut]!.position - 1;
  const topicsMetadata = {
    ...metadata,
    logicalPrefixMessages: firstKeptMessageIndex,
    retained: undefined,
    retainedEntries: undefined,
    workUnits: units.filter(unit => unit.newlySummarized).map(({ retained: _retained, retainedEntries: _retainedEntries, ...unit }) => unit),
    latestWorkUnitStartEntryId: undefined,
  };
  const topicsText = [
    'Scope metadata for the selected logical prefix (1-based inclusive message positions, including system messages). Entry IDs are transcript references, not labels inserted in the input.',
    'Update from the previous checkpoint and newlySummarized only. The retained suffix is not in this request; do not claim its contents are current. Preserve active explicit instructions and their cancellations through the cut, including newly summarized user instructions, for the later stages. Use only referenceableWorkUnitStartEntryIds for topic references.',
    JSON.stringify(topicsMetadata),
  ].join('\n');
  return { references, topicsText, firstKeptMessageIndex, text: [
    'Scope metadata for the shared logical prefix (1-based inclusive message positions, counting every logical message including system messages). The prefix is unchanged; IDs below are transcript references, not labels inserted into it. Entry ranges are inclusive raw-history references: a history reader may expand tool pairs and raw records may differ from edited context.',
    'Update topics from the previous checkpoint and newlySummarized only, including any unindexed history. System messages are model context, not newly summarized conversation. In a split turn, turnPrefix is the earlier part of the ongoing turn and retained contains its later messages; do not reconstruct or discard the retained part. Use retained context for current continuation and active user instructions. Work-unit ranges intersect these regions; use only referenceableWorkUnitStartEntryIds as references. When a range or work-unit reference is absent, do not invent one.',
    JSON.stringify(metadata),
  ].join('\n') };
}
