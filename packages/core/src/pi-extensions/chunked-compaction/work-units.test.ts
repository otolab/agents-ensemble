import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';
import { selectCompactionWorkUnits } from './work-units.js';

function mark(manager: SessionManager, id: string, statusLine: string): string {
  manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'report_session_state', arguments: { statusLine, workUnitStart: true } }], api: 'openai-responses', provider: 'test', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  return manager.appendMessage({ role: 'toolResult', toolCallId: id, toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
}
function user(text: string): AgentMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp: 3 };
}

describe('compaction work-unit selection', () => {
  it('selects only units overlapping the newly compressed projection, including one across the cut', () => {
    const manager = SessionManager.inMemory('/tmp');
    const old = mark(manager, 'one', 'old');
    manager.appendMessage(user('old work'));
    const middle = mark(manager, 'two', 'middle');
    const retained = manager.appendMessage(user('previously kept'));
    manager.appendCompaction('previous summary', retained, 100);
    const latest = mark(manager, 'three', 'latest');
    const cut = manager.appendMessage(user('keep this'));
    const selected = selectCompactionWorkUnits(manager.getBranch(), cut);
    expect(selected.referencesAvailable).toBe(true);
    expect(selected.newlySummarized.map(unit => unit.startEntryId)).toEqual([middle, latest]);
    expect(selected.newlySummarized.map(unit => unit.startEntryId)).not.toContain(old);
    expect(selected.latest?.startEntryId).toBe(latest);
  });

  it('does not invent references for old sessions or a missing cut', () => {
    const manager = SessionManager.inMemory('/tmp');
    manager.appendMessage(user('old format'));
    const kept = manager.appendMessage(user('kept'));
    expect(selectCompactionWorkUnits(manager.getBranch(), kept)).toEqual({ newlySummarized: [], referencesAvailable: true });
    expect(() => selectCompactionWorkUnits(manager.getBranch(), 'missing')).toThrow('active session projection');
  });

  it('marks ambiguous history as unindexed rather than guessing or causing permanent cancellation', () => {
    const manager = SessionManager.inMemory('/tmp');
    const malformed = { role: 'assistant', content: [{ type: 'toolCall', id: 'same', name: 'report_session_state', arguments: { statusLine: 'first', workUnitStart: true } }, { type: 'toolCall', id: 'same', name: 'report_session_state', arguments: { statusLine: 'second', workUnitStart: true } }], api: 'openai-responses', provider: 'test', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as AgentMessage;
    manager.appendMessage(malformed);
    manager.appendMessage({ role: 'toolResult', toolCallId: 'same', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
    const kept = manager.appendMessage(user('kept'));
    expect(selectCompactionWorkUnits(manager.getBranch(), kept)).toEqual({ newlySummarized: [], referencesAvailable: false });
  });
});
