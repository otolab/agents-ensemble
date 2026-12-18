import { isDeepStrictEqual } from 'node:util';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { buildSessionProjection, estimateTokens, type SessionBeforeCompactEvent, type SessionEntry } from '@earendil-works/pi-coding-agent';
import { WorkStateScopeError } from './scope.js';

type Preparation = SessionBeforeCompactEvent['preparation'];
export type AdjustedPreparation = Omit<Preparation, 'firstKeptEntryId'> & { firstKeptEntryId: string | null };
type ProjectedEntry = ReturnType<typeof buildSessionProjection>['entries'][number];

function conversation(entry: ProjectedEntry): AgentMessage[] {
  return entry.sourceEntry.type === 'compaction' ? [] : entry.messages.filter(message => message.role !== 'system');
}

function startsTurn(entry: ProjectedEntry): boolean {
  return entry.sourceEntry.type !== 'compaction' && entry.messages.some(message =>
    message.role === 'user' || message.role === 'bashExecution' || message.role === 'custom' ||
    message.role === 'branchSummary' || message.role === 'compactionSummary');
}

function validCut(entry: ProjectedEntry): boolean {
  return entry.sourceEntry.type !== 'compaction' && entry.messages.some(message =>
    message.role === 'assistant' || message.role === 'user' || message.role === 'bashExecution' ||
    message.role === 'custom' || message.role === 'branchSummary' || message.role === 'compactionSummary');
}

function splitTurnStart(entries: ProjectedEntry[], start: number, cut: number): number {
  if (cut === entries.length || startsTurn(entries[cut]!)) return -1;
  for (let i = cut; i >= start; i--) if (startsTurn(entries[i]!)) return i;
  return -1;
}

function crossesToolPair(entries: ProjectedEntry[], start: number, cut: number): boolean {
  const pending = new Map<string, boolean[]>();
  for (let i = start; i < entries.length; i++) {
    for (const message of entries[i]!.messages) {
      if (message.role === 'assistant') {
        for (const block of message.content) if (block.type === 'toolCall') {
          const calls = pending.get(block.id) ?? [];
          calls.push(i >= cut);
          pending.set(block.id, calls);
        }
      } else if (message.role === 'toolResult') {
        const calls = pending.get(message.toolCallId);
        if (!calls?.length) continue;
        if (calls.some(side => side !== (i >= cut))) return true;
        calls.shift();
        if (!calls.length) pending.delete(message.toolCallId);
      }
    }
  }
  return false;
}

// Pi's extractor is not exported. Mirror only its existing file-operation
// extraction, including codemode nested calls, for messages newly summarized.
function addFileOperations(messages: AgentMessage[], fileOps: Preparation['fileOps']): void {
  const add = (name: string, args: unknown) => {
    if (!args || typeof args !== 'object' || !('path' in args) || typeof args.path !== 'string' || !args.path) return;
    if (name === 'read') fileOps.read.add(args.path);
    else if (name === 'write') fileOps.written.add(args.path);
    else if (name === 'edit') fileOps.edited.add(args.path);
  };
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) if (block.type === 'toolCall') add(block.name, block.arguments);
    } else if (message.role === 'toolResult') {
      for (const call of message.nestedCalls?.calls ?? []) add(call.name, call.arguments);
    }
  }
}

/** Advance Pi's cut only when its projected retained tail meets or exceeds the positive budget. */
export function adjustCompactionCut(branch: SessionEntry[], preparation: Preparation): AdjustedPreparation {
  const entries = buildSessionProjection(branch).entries;
  const original = entries.findIndex(entry => entry.sourceEntry.id === preparation.firstKeptEntryId);
  const previous = entries.findIndex(entry => entry.sourceEntry.type === 'compaction' && entry.messages.length > 0);
  const start = previous < 0 ? 0 : previous + 1;
  if (original < start) throw new WorkStateScopeError('cut');
  const checkpoint = previous < 0 ? undefined : entries[previous]!.sourceEntry;
  const originalTurnStart = splitTurnStart(entries, start, original);
  const originalHistoryEnd = originalTurnStart < 0 ? original : originalTurnStart;
  if ((checkpoint?.type === 'compaction' ? checkpoint.summary : undefined) !== preparation.previousSummary ||
      preparation.isSplitTurn !== (originalTurnStart >= 0) ||
      !isDeepStrictEqual(entries.slice(start, originalHistoryEnd).flatMap(conversation), preparation.messagesToSummarize) ||
      !isDeepStrictEqual(originalTurnStart < 0 ? [] : entries.slice(originalTurnStart, original).flatMap(conversation), preparation.turnPrefixMessages)) {
    throw new WorkStateScopeError('preparation');
  }
  const budget = preparation.settings.keepRecentTokens;
  let retained = entries.slice(original).flatMap(entry => entry.messages).reduce((sum, message) => sum + estimateTokens(message), 0);
  if (budget > 0 && retained < budget) return preparation;
  let cut = entries.length;
  for (let i = original + 1; budget > 0 && i < entries.length; i++) {
    retained -= entries[i - 1]!.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
    if (retained < budget && validCut(entries[i]!) && !crossesToolPair(entries, start, i)) {
      cut = i;
      break;
    }
  }
  const turnStart = splitTurnStart(entries, start, cut);
  const isSplitTurn = turnStart >= 0;
  const historyEnd = isSplitTurn ? turnStart : cut;
  const fileOps = {
    read: new Set(preparation.fileOps.read),
    written: new Set(preparation.fileOps.written),
    edited: new Set(preparation.fileOps.edited),
  };
  addFileOperations(entries.slice(original, cut).flatMap(conversation), fileOps);
  return {
    ...preparation,
    firstKeptEntryId: cut === entries.length ? null : entries[cut]!.sourceEntry.id,
    messagesToSummarize: entries.slice(start, historyEnd).flatMap(conversation),
    turnPrefixMessages: isSplitTurn ? entries.slice(turnStart, cut).flatMap(conversation) : [],
    isSplitTurn,
    fileOps,
  };
}
