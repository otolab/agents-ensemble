import { describe, expect, it } from 'vitest';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { createPiTranscriptHistorySnapshot, PiTranscriptAmbiguousToolCallError } from './pi-transcript-history.js';

const time = '2027-01-01T00:00:00.000Z';
function entry(id: string, parentId: string | null, message: object): SessionEntry {
  return { type: 'message', id, parentId, timestamp: time, message } as SessionEntry;
}
function call(id: string, parentId: string | null, callId: string): SessionEntry {
  return entry(id, parentId, {
    role: 'assistant', timestamp: 1, api: 'anthropic-messages', provider: 'fixture', model: 'fixture',
    usage: {}, stopReason: 'toolUse',
    content: [{ type: 'toolCall', id: callId, name: 'report_session_state', arguments: { statusLine: 'working', workUnitStart: true } }],
  });
}
function result(id: string, parentId: string, callId: string, isError = false): SessionEntry {
  return entry(id, parentId, { role: 'toolResult', timestamp: 1, toolCallId: callId, toolName: 'report_session_state', content: [{ type: 'text', text: 'ok' }], isError });
}

describe('active-branch transcript snapshot', () => {
  it('uses the same successful-result boundary and tool-pair expansion as file-backed history', () => {
    const branch = [call('call', null, 'one'), result('start', 'call', 'one'), entry('last', 'start', { role: 'user', content: 'hello', timestamp: 1 })];
    const snapshot = createPiTranscriptHistorySnapshot(branch);
    expect(snapshot.listWorkUnits()).toEqual([{ startEntryId: 'start', endEntryId: 'last', startedAt: time, statusLine: 'working', messageCount: 2 }]);
    const page = snapshot.readRange({ selection: { kind: 'workUnit', startEntryId: 'start' }, limit: 1 });
    expect(page.actualRange).toEqual({ startEntryId: 'call', endEntryId: 'last' });
    expect(page.messages.map(item => item.entryId)).toEqual(['call', 'start']);
    expect(page.cursor).toBeDefined();
    expect(snapshot.readRange({ cursor: page.cursor!, limit: 1 }).messages.map(item => item.entryId)).toEqual(['last']);
  });

  it('lists compactions without requiring work-unit boundaries or unambiguous tool calls', () => {
    const compaction = { type: 'compaction', id: 'c', parentId: null, timestamp: time, summary: 'summary', firstKeptEntryId: 'c', tokensBefore: 1 } as SessionEntry;
    const snapshot = createPiTranscriptHistorySnapshot([compaction, call('a', 'c', 'x'), call('b', 'a', 'x'), result('r', 'b', 'x')]);
    expect(snapshot.listCompactions()).toEqual([{ entryId: 'c', timestamp: time, firstEntryId: 'c' }]);
    expect(snapshot.listWorkUnits.bind(snapshot)).toThrow(PiTranscriptAmbiguousToolCallError);
    const found = snapshot.listCompactions();
    found[0]!.entryId = 'changed';
    expect(snapshot.listCompactions()[0]!.entryId).toBe('c');
  });

  it('captures a private snapshot and does not turn failed or ambiguous calls into boundaries', () => {
    const branch = [call('failed-call', null, 'one'), result('failed', 'failed-call', 'one', true)];
    const snapshot = createPiTranscriptHistorySnapshot(branch);
    branch.push(call('new-call', 'failed', 'two'), result('new', 'new-call', 'two'));
    expect(snapshot.listWorkUnits()).toEqual([]);
    expect(createPiTranscriptHistorySnapshot(branch).listWorkUnits().map(unit => unit.startEntryId)).toEqual(['new']);
    const ambiguous = createPiTranscriptHistorySnapshot([call('a', null, 'x'), call('b', 'a', 'x'), result('r', 'b', 'x')]);
    expect(() => ambiguous.listWorkUnits()).toThrow(PiTranscriptAmbiguousToolCallError);
  });
});
