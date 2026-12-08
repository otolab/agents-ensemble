import { describe, expect, it, vi } from 'vitest';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { createTopicReferenceContract, validateTopicReferences } from './topic-references.js';

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function fixture() {
  const manager = SessionManager.inMemory('/tmp');
  const user = manager.appendMessage({ role: 'user', content: 'original task', timestamp: 1 });
  const call = manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'mark', name: 'report_session_state', arguments: { statusLine: 'working', workUnitStart: true } }], api: 'openai-responses', provider: 'fixture', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage });
  const id = manager.appendMessage({ role: 'toolResult', toolCallId: 'mark', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
  const end = manager.appendMessage({ role: 'user', content: 'work detail', timestamp: 3 });
  const contract = createTopicReferenceContract({ branch: manager.getBranch(), referencesAvailable: true, newlySummarizedIds: [id], allowUnindexed: true });
  return { manager, user, call, id, end, contract };
}
const topic = (ids: string[], extra: Record<string, unknown> = {}) => JSON.stringify({ topics: [{ text: 'topic', workUnitStartEntryIds: ids, ...extra }] });

describe('topic reference contract', () => {
  it('accepts only a real work-unit start whose #988 reader returns its exact logical range', () => {
    const f = fixture();
    expect(validateTopicReferences(topic([f.id]), f.contract)).toBe(true);
    expect(f.contract.allowedIds).toEqual([f.id]);
    const page = f.contract.snapshot!.readRange({ selection: { kind: 'workUnit', startEntryId: f.id }, limit: 1 });
    expect(page.logicalRange).toEqual({ startEntryId: f.id, endEntryId: f.end });
    expect(page.actualRange.startEntryId).toBe(f.call);
  });

  it('rejects invented, non-start, cross-branch, missing and ambiguous reference forms', () => {
    const f = fixture();
    const other = fixture();
    for (const invalid of [
      topic(['invented-private-id']), topic([f.user]), topic([f.call]), topic([other.id]),
      topic([]), topic([], { unindexed: true }), topic([f.id, f.id]),
      topic([f.id], { endEntryId: f.user }), topic([f.id], { range: { startEntryId: f.id, endEntryId: f.user } }),
      JSON.stringify({ topics: [{ text: 'topic [work-unit:fake]', workUnitStartEntryIds: [f.id] }] }),
      '{"topics":[]}', 'plain summary',
    ]) expect(validateTopicReferences(invalid, f.contract)).toBe(false);
  });

  it('rejects a real unit outside the summarized or checkpoint scope', () => {
    const f = fixture();
    f.manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'later', name: 'report_session_state', arguments: { statusLine: 'later', workUnitStart: true } }], api: 'openai-responses', provider: 'fixture', model: 'fixture', stopReason: 'toolUse', timestamp: 3, usage });
    const retained = f.manager.appendMessage({ role: 'toolResult', toolCallId: 'later', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 4 });
    const contract = createTopicReferenceContract({ branch: f.manager.getBranch(), referencesAvailable: true, newlySummarizedIds: [f.id], allowUnindexed: true });
    expect(contract.units.some(unit => unit.startEntryId === retained)).toBe(true);
    expect(contract.allowedIds).toEqual([f.id]);
    expect(validateTopicReferences(topic([retained]), contract)).toBe(false);
  });

  it('carries validated checkpoint references and still requires a newly summarized unit', () => {
    const f = fixture();
    f.manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'later', name: 'report_session_state', arguments: { statusLine: 'later', workUnitStart: true } }], api: 'openai-responses', provider: 'fixture', model: 'fixture', stopReason: 'toolUse', timestamp: 3, usage });
    const latest = f.manager.appendMessage({ role: 'toolResult', toolCallId: 'later', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 4 });
    const previousSummary = `## Topics\n${topic([f.id])}\n\n## Continuation\nold`;
    const contract = createTopicReferenceContract({ branch: f.manager.getBranch(), referencesAvailable: true, newlySummarizedIds: [latest], previousSummary, allowUnindexed: true });
    expect(contract.allowedIds).toEqual([f.id, latest]);
    expect(validateTopicReferences(topic([f.id]), contract)).toBe(false);
    expect(validateTopicReferences(topic([f.id, latest]), contract)).toBe(true);
    const incomplete = createTopicReferenceContract({ branch: f.manager.getBranch(), referencesAvailable: true, newlySummarizedIds: [latest], previousSummary: `## Incomplete checkpoint\nEarlier state may be missing.\n\n## Topics\n${topic([f.id])}\n\n## Earlier state at the cut\nold`, allowUnindexed: true });
    expect(incomplete.allowedIds).toEqual([f.id, latest]);
    const malformed = createTopicReferenceContract({ branch: f.manager.getBranch(), referencesAvailable: true, newlySummarizedIds: [latest], previousSummary: `## Topics\n${topic(['bogus'])}\n\n## Continuation\nold`, allowUnindexed: true });
    expect(malformed.allowedIds).toEqual([latest]);
  });

  it('rejects a reader that returns the wrong logical range even for an existing ID', () => {
    const f = fixture();
    const original = f.contract.snapshot!;
    const snapshot = { ...original, listWorkUnits: () => original.listWorkUnits(), readRange: vi.fn(() => ({ logicalRange: { startEntryId: f.id, endEntryId: f.user } })) } as unknown as typeof original;
    expect(validateTopicReferences(topic([f.id]), { ...f.contract, snapshot })).toBe(false);
  });

  it('permits explicit unindexed topics for old sessions but not fabricated references', () => {
    const manager = SessionManager.inMemory('/tmp');
    manager.appendMessage({ role: 'user', content: 'old session', timestamp: 1 });
    const contract = createTopicReferenceContract({ branch: manager.getBranch(), referencesAvailable: true, newlySummarizedIds: [], allowUnindexed: true });
    expect(validateTopicReferences(topic([], { unindexed: true }), contract)).toBe(true);
    expect(validateTopicReferences(topic([]), contract)).toBe(false);
    expect(validateTopicReferences(topic(['invented']), contract)).toBe(false);
    expect(validateTopicReferences(topic([fixture().id]), contract)).toBe(false);
  });

  it('allows unindexed material alongside indexed topics without weakening indexed coverage', () => {
    const f = fixture();
    const mixed = JSON.stringify({ topics: [{ text: 'indexed', workUnitStartEntryIds: [f.id] }, { text: 'old', workUnitStartEntryIds: [], unindexed: true }] });
    expect(validateTopicReferences(mixed, f.contract)).toBe(true);
    expect(validateTopicReferences(mixed, { ...f.contract, allowUnindexed: false })).toBe(false);
  });
});
