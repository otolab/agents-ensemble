import { describe, expect, it } from 'vitest';
import { buildSessionProjection, convertToLlm, DEFAULT_COMPACTION_SETTINGS, SessionManager, type AgentSession, type SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';
import { createPiTranscriptHistorySnapshot } from '../../conductor/pi-transcript-history.js';
import { assertCompactionBranch, buildWorkStateScope } from './scope.js';

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function user(manager: SessionManager, text: string): string {
  return manager.appendMessage({ role: 'user', content: text, timestamp: 1 });
}
function call(manager: SessionManager, id: string, name = 'report_session_state'): string {
  return manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: { statusLine: 'fixture private status', workUnitStart: true } }], api: 'openai-responses', provider: 'test', model: 'test', stopReason: 'toolUse', timestamp: 1, usage });
}
function result(manager: SessionManager, id: string, name = 'report_session_state'): string {
  return manager.appendMessage({ role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text: 'private result' }], isError: false, timestamp: 1 });
}
function setup(manager: SessionManager, cutId: string, splitAt?: number) {
  const branch = manager.getBranch();
  const projection = buildSessionProjection(branch);
  const cut = projection.entries.findIndex(entry => entry.sourceEntry.id === cutId);
  const previous = projection.entries.findIndex(entry => entry.sourceEntry.type === 'compaction' && entry.messages.length > 0);
  const start = previous < 0 ? 0 : previous + 1;
  const summarized = projection.entries.slice(start, cut).flatMap(entry => entry.sourceEntry.type === 'compaction' ? [] : entry.messages.filter(message => message.role !== 'system'));
  const checkpoint = previous < 0 ? undefined : projection.entries[previous]!.sourceEntry;
  const preparation: SessionBeforeCompactEvent['preparation'] = {
    firstKeptEntryId: cutId,
    messagesToSummarize: summarized.slice(0, splitAt),
    turnPrefixMessages: splitAt === undefined ? [] : summarized.slice(splitAt),
    isSplitTurn: splitAt !== undefined,
    previousSummary: checkpoint?.type === 'compaction' ? checkpoint.summary : undefined,
    tokensBefore: 100,
    settings: DEFAULT_COMPACTION_SETTINGS,
    fileOps: { read: new Set(), written: new Set(), edited: new Set() },
  };
  const session = { sessionManager: manager, agent: { convertToLlm } } as unknown as AgentSession;
  const prefix = { messages: convertToLlm(projection.messages) };
  const input = { session, branch, preparation, prefix };
  return { input, metadata: async () => JSON.parse((await buildWorkStateScope(input)).text.split('\n').at(-1)!) };
}

describe('production work-state scope', () => {
  it('maps an existing checkpoint, real unit IDs and a split turn without copying the prefix body', async () => {
    const manager = SessionManager.inMemory('/tmp');
    user(manager, 'private earlier');
    call(manager, 'old');
    const old = result(manager, 'old');
    const kept = user(manager, 'private retained from prior checkpoint');
    const checkpoint = manager.appendCompaction('private legacy checkpoint', kept, 100, { readFiles: ['old.ts'], modifiedFiles: [] }, true);
    user(manager, 'private current task');
    call(manager, 'new');
    const current = result(manager, 'new');
    const cut = user(manager, 'private kept tail');
    const f = setup(manager, cut, 1);
    const { text: scope } = await buildWorkStateScope(f.input);
    const metadata = await f.metadata();
    expect(metadata).toMatchObject({ firstKeptEntryId: cut, splitTurn: true, previousCheckpointEntryId: checkpoint, latestWorkUnitStartEntryId: current, workUnitReferencesAvailable: true });
    expect(metadata.workUnits.map((item: { startEntryId: string }) => item.startEntryId)).toEqual([old, current]);
    expect(metadata.turnPrefix.last).toBe(metadata.retained.first - 1);
    expect(metadata.history.last).toBe(metadata.turnPrefix.first - 1);
    expect(metadata.workUnits[1].newlySummarized).toBeDefined();
    expect(metadata.workUnits[1].retained).toBeDefined();
    const unitRange = metadata.workUnits[1].newlySummarizedEntries;
    expect(unitRange.startEntryId).toBe(current);
    const page = createPiTranscriptHistorySnapshot(f.input.branch).readRange({ selection: { kind: 'entries', ...unitRange }, limit: 100 });
    expect(page.logicalRange).toEqual(unitRange);
    expect(page.messages.some(item => item.entryId === current)).toBe(true);
    expect(page.actualRange.startEntryId).not.toBe(current); // #988 expands the marker's call/result pair.
    expect(scope).not.toContain('private');
    expect(f.input.prefix.messages.length).toBe(metadata.logicalPrefixMessages);
    assertCompactionBranch(f.input.session, f.input.branch);
  });

  it('summarizes unindexed legacy data without inventing unit references', async () => {
    const manager = SessionManager.inMemory('/tmp');
    user(manager, 'legacy');
    const cut = user(manager, 'retained');
    const metadata = await setup(manager, cut).metadata();
    expect(metadata.workUnitReferencesAvailable).toBe(true);
    expect(metadata.workUnits).toEqual([]);
    expect(metadata.newlySummarized).toBeDefined();
    expect(metadata.latestWorkUnitStartEntryId).toBeUndefined();
  });

  it('maps edited context by the original entry ID without restoring the raw body', async () => {
    const manager = SessionManager.inMemory('/tmp');
    const edited = user(manager, 'raw private value');
    manager.appendContextEdit(edited, { content: 'replacement' });
    const cut = user(manager, 'retained');
    const f = setup(manager, cut);
    const metadata = await f.metadata();
    expect(metadata.newlySummarizedEntries.startEntryId).toBe(edited);
    expect(JSON.stringify(f.input.prefix)).toContain('replacement');
    expect(JSON.stringify(f.input.prefix)).not.toContain('raw private value');
    const page = createPiTranscriptHistorySnapshot(f.input.branch).readRange({ selection: { kind: 'entries', ...metadata.newlySummarizedEntries }, limit: 100 });
    expect(JSON.stringify(page)).toContain('raw private value'); // #988 reads raw history, not projection.
  });

  it('does not fabricate work-unit references for ambiguous call IDs', async () => {
    const manager = SessionManager.inMemory('/tmp');
    user(manager, 'before');
    call(manager, 'same');
    call(manager, 'same');
    result(manager, 'same');
    const cut = user(manager, 'kept');
    const metadata = await setup(manager, cut).metadata();
    expect(metadata.workUnitReferencesAvailable).toBe(false);
    expect(metadata.workUnits).toEqual([]);
    expect(metadata.newlySummarized).toBeDefined();
  });

  it('rejects a known call/result crossing the cut but accepts orphan legacy results', async () => {
    const manager = SessionManager.inMemory('/tmp');
    user(manager, 'before');
    call(manager, 'cross', 'read');
    const cut = result(manager, 'cross', 'read');
    await expect(buildWorkStateScope(setup(manager, cut).input)).rejects.toThrow('tool-boundary');
    const legacy = SessionManager.inMemory('/tmp');
    user(legacy, 'before');
    const orphan = result(legacy, 'missing', 'read');
    await expect(buildWorkStateScope(setup(legacy, orphan).input)).resolves.toMatchObject({ text: expect.stringContaining('firstKeptEntryId') });
  });

  it('rejects stale preparation, changed prefix and branch mutation without exposing contents', async () => {
    const manager = SessionManager.inMemory('/tmp');
    user(manager, 'secret');
    const cut = user(manager, 'kept');
    const f = setup(manager, cut);
    f.input.preparation.messagesToSummarize = [];
    await expect(buildWorkStateScope(f.input)).rejects.toThrow('preparation');
    const g = setup(manager, cut);
    g.input.prefix.messages.reverse();
    await expect(buildWorkStateScope(g.input)).rejects.toThrow('prefix-mapping');
    user(manager, 'new');
    expect(() => assertCompactionBranch(g.input.session, g.input.branch)).toThrow('branch-changed');
  });
});
