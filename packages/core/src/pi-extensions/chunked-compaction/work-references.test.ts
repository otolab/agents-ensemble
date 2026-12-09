import { SessionManager } from '@earendil-works/pi-coding-agent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as history from '../../conductor/pi-transcript-history.js';
import { selectWorkReferences } from './work-units.js';

function report(manager: SessionManager, id: string, statusLine: string, workUnitStart: boolean): string {
  manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'report_session_state', arguments: { statusLine, workUnitStart } }], api: 'openai-responses', provider: 'test', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  return manager.appendMessage({ role: 'toolResult', toolCallId: id, toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
}
function user(manager: SessionManager, text: string): string {
  return manager.appendMessage({ role: 'user', content: [{ type: 'text', text }], timestamp: 3 });
}

afterEach(() => vi.restoreAllMocks());

describe('work references at the cut', () => {
  it('uses the newest starts before the cut, including a unit spanning it, but not later status updates', () => {
    const manager = SessionManager.inMemory('/tmp');
    const a = report(manager, 'a', 'first start', true);
    const b = report(manager, 'b', 'second start', true);
    const c = report(manager, 'c', 'third start', true);
    const cut = user(manager, 'retained');
    report(manager, 'update', 'future status', false);
    const future = report(manager, 'future', 'future start', true);
    const selected = selectWorkReferences(manager.getBranch(), cut, 2);
    expect(selected).toEqual({ outcome: 'included', entries: [
      { startEntryId: c, statusLine: 'third start' },
      { startEntryId: b, statusLine: 'second start' },
    ] });
    expect(JSON.stringify(selected)).not.toContain('future');
    expect(JSON.stringify(selected)).not.toContain(a);
    expect(JSON.stringify(selected)).not.toContain(future);
  });

  it('includes starts before an earlier checkpoint and defaults to the newest five', () => {
    const manager = SessionManager.inMemory('/tmp');
    const starts = Array.from({ length: 7 }, (_, i) => report(manager, `unit-${i}`, `start ${i}`, true));
    const oldCut = user(manager, 'old retained');
    manager.appendCompaction('previous', oldCut, 100);
    const cut = user(manager, 'new retained');
    expect(selectWorkReferences(manager.getBranch(), cut)).toEqual({ outcome: 'included', entries: starts.slice(-5).reverse().map((startEntryId, i) => ({ startEntryId, statusLine: `start ${6 - i}` })) });
  });

  it('excludes a unit whose start result is the first retained entry', () => {
    const manager = SessionManager.inMemory('/tmp');
    const start = report(manager, 'on-cut', 'retained start', true);
    expect(selectWorkReferences(manager.getBranch(), start)).toEqual({ outcome: 'empty', entries: [] });
  });

  it('treats ambiguous tool calls as unavailable without guessing', () => {
    const manager = SessionManager.inMemory('/tmp');
    manager.appendMessage({ role: 'assistant', content: [
      { type: 'toolCall', id: 'duplicate', name: 'report_session_state', arguments: { statusLine: 'first', workUnitStart: true } },
      { type: 'toolCall', id: 'duplicate', name: 'report_session_state', arguments: { statusLine: 'second', workUnitStart: true } },
    ], api: 'openai-responses', provider: 'test', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    manager.appendMessage({ role: 'toolResult', toolCallId: 'duplicate', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
    const cut = user(manager, 'retained');
    expect(selectWorkReferences(manager.getBranch(), cut)).toEqual({ outcome: 'unavailable', entries: [] });
  });

  it('does not claim readable references when ambiguity is in the retained suffix', () => {
    const manager = SessionManager.inMemory('/tmp');
    report(manager, 'valid', 'valid start', true);
    const cut = user(manager, 'retained');
    manager.appendMessage({ role: 'assistant', content: [
      { type: 'toolCall', id: 'later-duplicate', name: 'report_session_state', arguments: { statusLine: 'one', workUnitStart: true } },
      { type: 'toolCall', id: 'later-duplicate', name: 'report_session_state', arguments: { statusLine: 'two', workUnitStart: true } },
    ], api: 'openai-responses', provider: 'test', model: 'fixture', stopReason: 'toolUse', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    manager.appendMessage({ role: 'toolResult', toolCallId: 'later-duplicate', toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: 2 });
    expect(selectWorkReferences(manager.getBranch(), cut)).toEqual({ outcome: 'unavailable', entries: [] });
  });

  it('distinguishes disabled, empty and an unavailable ambiguous snapshot', () => {
    const manager = SessionManager.inMemory('/tmp');
    const cut = user(manager, 'retained');
    const snapshot = vi.spyOn(history, 'createPiTranscriptHistorySnapshot');
    expect(selectWorkReferences(manager.getBranch(), cut, 0)).toEqual({ outcome: 'disabled', entries: [] });
    expect(snapshot).not.toHaveBeenCalled();
    expect(selectWorkReferences(manager.getBranch(), cut)).toEqual({ outcome: 'empty', entries: [] });
    snapshot.mockImplementation(() => { throw new history.PiTranscriptAmbiguousToolCallError(['same']); });
    expect(selectWorkReferences(manager.getBranch(), cut)).toEqual({ outcome: 'unavailable', entries: [] });
  });

  it('rejects invalid cuts, limits and unexpected failures rather than hiding them', () => {
    const manager = SessionManager.inMemory('/tmp');
    const cut = user(manager, 'retained');
    expect(() => selectWorkReferences(manager.getBranch(), 'missing')).toThrow(/first retained/);
    for (const limit of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => selectWorkReferences(manager.getBranch(), cut, limit)).toThrow(/limit/);
    }
    vi.spyOn(history, 'createPiTranscriptHistorySnapshot').mockImplementation(() => { throw new Error('unexpected'); });
    expect(() => selectWorkReferences(manager.getBranch(), cut)).toThrow('unexpected');
  });
});
