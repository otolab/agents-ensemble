import { isDeepStrictEqual } from 'node:util';
import type { Context, Message } from '@earendil-works/pi-ai';
import { buildSessionProjection, type AgentSession, type SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AdjustedPreparation } from './adjust-cut.js';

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
type MappedEntry = { id: string; position: number; messages: Message[] };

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
 * No source body or retained suffix is copied into the metadata. Providers may
 * fold messages or system state, so positions are only descriptive.
 */
export async function buildWorkStateScope(input: {
  session: AgentSession;
  branch: SessionEntry[];
  preparation: AdjustedPreparation;
  prefix: Context;
}): Promise<{ text: string; firstKeptMessageIndex: number }> {
  const { session, branch, preparation, prefix } = input;
  const projection = buildSessionProjection(branch);
  const entries = projection.entries;
  const cut = preparation.firstKeptEntryId === null ? entries.length : entries.findIndex(entry => entry.sourceEntry.id === preparation.firstKeptEntryId);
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
    if (!branchIndices.has(entry.sourceEntry.id)) throw new WorkStateScopeError('cut');
    const messages = await session.agent.convertToLlm(entry.messages);
    mapped.push({ id: entry.sourceEntry.id, position: converted.length + 1, messages });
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

  const firstKeptMessageIndex = cut === mapped.length ? converted.length : mapped[cut]!.position - 1;
  const metadata = {
    logicalPrefixMessages: firstKeptMessageIndex,
    splitTurn: preparation.isSplitTurn,
    ...(checkpoint ? { previousCheckpointEntryId: checkpoint.id, previousCheckpoint: range(mapped.slice(previous, previous + 1)) } : {}),
    newlySummarized: range(mapped.slice(start, cut)),
    newlySummarizedEntries: entryRange(mapped.slice(start, cut)),
    ...(preparation.isSplitTurn ? { history: range(mapped.slice(start, historyEnd)), turnPrefix: range(mapped.slice(historyEnd, cut)) } : {}),
  };
  return { firstKeptMessageIndex, text: [
    'All conversation in this request is at or before the compaction cut. The previous checkpoint may contain legacy content; carry forward useful information without treating it as newly observed. The retained conversation after the cut is not included.',
    'Scope metadata uses 1-based inclusive logical message positions; system messages are context, not newly summarized conversation.',
    JSON.stringify(metadata),
  ].join('\n') };
}
