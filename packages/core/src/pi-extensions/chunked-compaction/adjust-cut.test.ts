import { describe, expect, it } from 'vitest';
import { buildSessionProjection, convertToLlm, estimateTokens, SessionManager, type AgentSession, type SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';
import { adjustCompactionCut } from './adjust-cut.js';
import { buildWorkStateScope } from './scope.js';

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function user(manager: SessionManager, content: string) { return manager.appendMessage({ role: 'user', content, timestamp: 1 }); }
function call(manager: SessionManager, id: string) {
  return manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'edit', arguments: { path: 'edited.ts' } }], api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage });
}
function result(manager: SessionManager, id: string, content: string) {
  return manager.appendMessage({ role: 'toolResult', toolCallId: id, toolName: 'edit', content: [{ type: 'text', text: content }], isError: false, timestamp: 1 });
}
function preparation(manager: SessionManager, cut: string, budget: number): SessionBeforeCompactEvent['preparation'] {
  const entries = buildSessionProjection(manager.getBranch()).entries;
  const index = entries.findIndex(entry => entry.sourceEntry.id === cut);
  const isAssistant = entries[index]!.messages.some(message => message.role === 'assistant');
  const turnStart = isAssistant ? entries.findLastIndex((entry, i) => i <= index && entry.messages.some(message => message.role === 'user')) : -1;
  const split = turnStart >= 0;
  const messages = (from: number, to: number) => entries.slice(from, to).flatMap(entry => entry.messages.filter(message => message.role !== 'system'));
  return { firstKeptEntryId: cut, messagesToSummarize: messages(0, split ? turnStart : index), turnPrefixMessages: split ? messages(turnStart, index) : [], isSplitTurn: split, tokensBefore: 100, settings: { enabled: true, reserveTokens: 100, keepRecentTokens: budget }, fileOps: { read: new Set(), written: new Set(), edited: new Set() } };
}

describe('retained cut adjustment', () => {
  it('keeps Pi cut when the projected suffix is already strictly under the limit', () => {
    const manager = SessionManager.inMemory('/tmp'); user(manager, 'old'); const kept = user(manager, 'four');
    const prep = preparation(manager, kept, 2);
    expect(adjustCompactionCut(manager.getBranch(), prep)).toBe(prep);
  });

  it('moves at equality and selects the first fitting boundary in an ordinary history', () => {
    const manager = SessionManager.inMemory('/tmp'); user(manager, 'old'); const first = user(manager, '1234'); const second = user(manager, '5678');
    const prep = preparation(manager, first, 2);
    const adjusted = adjustCompactionCut(manager.getBranch(), prep);
    expect(adjusted.firstKeptEntryId).toBe(second);
    expect(adjusted.messagesToSummarize).toHaveLength(2);
    expect(estimateTokens(buildSessionProjection(manager.getBranch()).entries.at(-1)!.messages[0]!)).toBe(1);
  });

  it('moves a large tool result and its call together, preserving file operations', () => {
    const manager = SessionManager.inMemory('/tmp'); user(manager, 'old'); const first = call(manager, 'a'); result(manager, 'a', 'x'.repeat(4000)); const kept = user(manager, 'next');
    const prep = preparation(manager, first, 5);
    const adjusted = adjustCompactionCut(manager.getBranch(), prep);
    expect(adjusted.firstKeptEntryId).toBe(kept);
    expect(adjusted.messagesToSummarize.map(message => message.role)).toEqual(['user', 'assistant', 'toolResult']);
    expect([...adjusted.fileOps.edited]).toEqual(['edited.ts']);
    expect([...prep.fileOps.edited]).toEqual([]);
  });

  it('includes Pi-style nested file calls from newly summarized tool results', () => {
    const manager = SessionManager.inMemory('/tmp'); user(manager, 'old');
    const first = manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'script', name: 'codemode', arguments: {} }], api: 'anthropic-messages', provider: 'anthropic', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage });
    manager.appendMessage({ role: 'toolResult', toolCallId: 'script', toolName: 'codemode', content: [{ type: 'text', text: 'x'.repeat(4000) }], isError: false, timestamp: 1, nestedCalls: { complete: true, calls: [{ id: 'script/1', name: 'read', arguments: { path: 'nested.ts' }, status: 'ok' }] } });
    const kept = user(manager, 'tail');
    const adjusted = adjustCompactionCut(manager.getBranch(), preparation(manager, first, 5));
    expect(adjusted.firstKeptEntryId).toBe(kept);
    expect([...adjusted.fileOps.read]).toEqual(['nested.ts']);
  });

  it('keeps nothing if the final call/result exceeds the budget, and for zero', () => {
    const manager = SessionManager.inMemory('/tmp'); user(manager, 'old'); const first = call(manager, 'a'); result(manager, 'a', 'x'.repeat(4000));
    for (const limit of [1, 0]) {
      const adjusted = adjustCompactionCut(manager.getBranch(), preparation(manager, first, limit));
      expect(adjusted.firstKeptEntryId).toBeNull();
      expect(adjusted.messagesToSummarize.map(message => message.role)).toEqual(['user', 'assistant', 'toolResult']);
    }
  });

  it('moves a context-edited entry after a previous checkpoint without exposing the original value', async () => {
    const manager = SessionManager.inMemory('/tmp');
    user(manager, 'old history');
    manager.appendCompaction('previous checkpoint', null, 100);
    const before = user(manager, 'new earlier');
    const original = user(manager, 'PRIVATE_RAW_VALUE');
    manager.appendContextEdit(original, { content: 'replacement '.repeat(30) });
    const kept = user(manager, 'tail');
    const entries = buildSessionProjection(manager.getBranch()).entries;
    const previous = entries.find(entry => entry.sourceEntry.id === before)!.messages;
    const prep: SessionBeforeCompactEvent['preparation'] = {
      firstKeptEntryId: original, messagesToSummarize: previous, turnPrefixMessages: [], isSplitTurn: false,
      previousSummary: 'previous checkpoint', tokensBefore: 100,
      settings: { enabled: true, reserveTokens: 100, keepRecentTokens: 5 }, fileOps: { read: new Set(), written: new Set(), edited: new Set() },
    };
    const adjusted = adjustCompactionCut(manager.getBranch(), prep);
    expect(adjusted.firstKeptEntryId).toBe(kept);
    expect(adjusted.previousSummary).toBe('previous checkpoint');
    expect(JSON.stringify(adjusted.messagesToSummarize)).toContain('replacement');
    expect(JSON.stringify(adjusted.messagesToSummarize)).not.toContain('PRIVATE_RAW_VALUE');
    const session = { sessionManager: manager, agent: { convertToLlm } } as unknown as AgentSession;
    const prefix = { messages: convertToLlm(buildSessionProjection(manager.getBranch()).messages) };
    const scope = await buildWorkStateScope({ session, branch: manager.getBranch(), preparation: adjusted, prefix });
    const metadata = JSON.parse(scope.text.split('\n').at(-1)!);
    expect(metadata.newlySummarizedEntries).toEqual({ startEntryId: before, endEntryId: original });
    expect(JSON.stringify(prefix.messages.slice(0, scope.firstKeptMessageIndex))).toContain('replacement');
    expect(JSON.stringify(prefix.messages.slice(scope.firstKeptMessageIndex))).toContain('tail');
  });

  it('rejects a mismatched original preparation', () => {
    const manager = SessionManager.inMemory('/tmp'); user(manager, 'old'); const kept = user(manager, 'kept');
    const prep = preparation(manager, kept, 1); prep.messagesToSummarize = [];
    expect(() => adjustCompactionCut(manager.getBranch(), prep)).toThrow('preparation');
  });
});
