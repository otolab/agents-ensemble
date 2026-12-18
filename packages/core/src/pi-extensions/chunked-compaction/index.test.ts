import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { AgentSession, ExtensionAPI, ExtensionContext, SessionBeforeCompactEvent, SessionBeforeCompactResult } from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./fork-context.js', () => ({ buildCompactionForkContext: vi.fn(async () => ({ prefix: { messages: [] }, model: {} })) }));
vi.mock('./adjust-cut.js', () => ({ adjustCompactionCut: vi.fn((_branch, preparation) => preparation) }));
vi.mock('./scope.js', () => ({
  assertCompactionBranch: vi.fn(),
  buildWorkStateScope: vi.fn(async () => ({ text: 'fixture', firstKeptMessageIndex: 0 })),
  WorkStateScopeError: class WorkStateScopeError extends Error {},
}));
vi.mock('./branch-session.js', () => ({ disposeCompactionBranchSession: vi.fn(async () => {}) }));
vi.mock('./state-update.js', () => ({
  CompactionStageError: class CompactionStageError extends Error {},
  runCompactionStateUpdate: vi.fn(async () => ({ summary: 'summary', usages: [usage(1), usage(2), usage(3)] })),
}));

import { createForkedWorkStateCompactionExtension } from './index.js';
import { runCompactionStateUpdate } from './state-update.js';
import { estimateTextTokens } from '../../token-estimation.js';
import * as history from '../../conductor/pi-transcript-history.js';

function usage(value: number) {
  return {
    input: value, output: value + 1, cacheRead: value + 2, cacheWrite: value + 3,
    totalTokens: value * 4 + 6,
    cost: { input: value, output: value + 1, cacheRead: value + 2, cacheWrite: value + 3, total: value * 4 + 6, totalFromProvider: true },
  };
}

function handler(stageMaxTokens?: { topics?: number; continuation?: number; instructions?: number }, historyToolsAvailable = false) {
  let callback: ((event: SessionBeforeCompactEvent, context: ExtensionContext) => Promise<SessionBeforeCompactResult | undefined>) | undefined;
  const session = { agent: { streamFunction: vi.fn() } } as unknown as AgentSession;
  createForkedWorkStateCompactionExtension({ getSession: () => session, createSession: async () => session, stageMaxTokens, historyToolsAvailable })({
    on: (event, fn) => { if (event === 'session_before_compact') callback = fn as typeof callback; return () => {}; },
  } as unknown as ExtensionAPI);
  if (!callback) throw new Error('Missing handler');
  return callback;
}

function event(overrides: Partial<SessionBeforeCompactEvent['preparation']> = {}): SessionBeforeCompactEvent {
  return {
    type: 'session_before_compact', preparation: {
      firstKeptEntryId: 'kept-entry', messagesToSummarize: [], turnPrefixMessages: [], isSplitTurn: false,
      tokensBefore: 123_456, previousSummary: undefined,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 }, ...overrides,
    }, branchEntries: [], reason: 'threshold', willRetry: false, signal: new AbortController().signal,
  };
}

function userMessage(text: string): AgentMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp: 0 };
}

function eventWithPreviousFiles(details: unknown, fromHook = true): SessionBeforeCompactEvent {
  const manager = SessionManager.inMemory('/tmp');
  const kept = manager.appendMessage(userMessage('kept'));
  manager.appendCompaction('previous summary', kept, 100, details, fromHook);
  manager.appendMessage(userMessage('new history'));
  const e = event({ firstKeptEntryId: kept, messagesToSummarize: [userMessage('new history')], previousSummary: 'previous summary' });
  e.branchEntries = manager.getBranch();
  return e;
}

const context = { modelRegistry: {} } as unknown as ExtensionContext;

describe('history-fork work-state compaction file and usage preservation', () => {
  it('uses the shared tokenizer for the saved state diagnostic', async () => {
    const callbacks = new Map<string, Function>();
    const events: any[] = [];
    const session = { agent: { streamFunction: vi.fn() } } as unknown as AgentSession;
    createForkedWorkStateCompactionExtension({ getSession: () => session, createSession: async () => session, onCompactionEvent: event => events.push(event) })({
      on: (name, fn) => { callbacks.set(name, fn); return () => {}; },
    } as unknown as ExtensionAPI);
    const compact = callbacks.get('session_before_compact')!;
    const result = await compact(eventWithPreviousFiles({ readFiles: [], modifiedFiles: [] }), context);
    const summary = result.compaction.summary as string;
    callbacks.get('session_compact')!({ fromExtension: true, compactionEntry: { summary }, reason: 'threshold' });
    expect(events.find(event => event.type === 'state')).toMatchObject({ estimatedTokens: estimateTextTokens(summary), targetTokens: 10_000 });
  });

  it('cancels on an unexpected work-reference failure rather than reporting success', async () => {
    const snapshot = vi.spyOn(history, 'createPiTranscriptHistorySnapshot').mockImplementation(() => { throw new Error('unexpected'); });
    const callbacks = new Map<string, Function>();
    const failureState: { errorMessage?: string } = {};
    const session = { agent: { streamFunction: vi.fn() } } as unknown as AgentSession;
    try {
      createForkedWorkStateCompactionExtension({ getSession: () => session, createSession: async () => session, failureState })({ on: (name, fn) => { callbacks.set(name, fn); return () => {}; } } as unknown as ExtensionAPI);
      expect(await callbacks.get('session_before_compact')!(eventWithPreviousFiles({ readFiles: [], modifiedFiles: [] }), context)).toEqual({ cancel: true });
      expect(failureState.errorMessage).toBe('Work-state compaction preparation failed.');
    } finally { snapshot.mockRestore(); }
  });

  it.each([true, false])('explains incomplete checkpoints with available recovery tools=%s', async historyToolsAvailable => {
    vi.mocked(runCompactionStateUpdate).mockResolvedValueOnce({ summary: '## Incomplete checkpoint', usages: [], failure: { stage: 'topics', outcome: 'empty' } });
    const manager = SessionManager.inMemory('/tmp');
    const prior = manager.appendMessage(userMessage('original request'));
    const kept = manager.appendMessage(userMessage('retained'));
    const e = event({ firstKeptEntryId: kept, messagesToSummarize: [userMessage('original request')] });
    e.branchEntries = manager.getBranch();
    const result = await handler(undefined, historyToolsAvailable)(e, context);
    const summary = result?.compaction?.summary ?? '';
    expect(summary).toContain('current request and instructions needed to continue may be missing');
    expect(summary).toContain('Before resuming work');
    expect(summary).toContain('do not guess');
    if (historyToolsAvailable) {
      expect(summary).toContain('list_work_units');
      expect(summary).toContain('read_session_range');
      expect(summary).toContain(prior);
      expect(summary).toContain('may not be the current request');
    } else {
      expect(summary).toContain('Ask the operator');
      expect(summary).not.toContain('list_work_units');
      expect(summary).not.toContain('read_session_range');
    }
  });

  it.each([
    { config: undefined, expected: [15000, 9000, 6000] },
    { config: { continuation: 8000 }, expected: [15000, 8000, 6000] },
  ])('resolves default and partial stage budgets', async ({ config, expected }) => {
    await handler(config)(eventWithPreviousFiles({ readFiles: [], modifiedFiles: [] }), context);
    const input = vi.mocked(runCompactionStateUpdate).mock.lastCall![0];
    expect(input.targetTokens).toBe(10000);
    expect(['topics', 'continuation', 'instructions'].map(stage => input.stageOptions[stage as keyof typeof input.stageOptions].maxTokens)).toEqual(expected);
  });

  it('merges extension file lists with current operations without mutating preparation, and combines stage usage once', async () => {
    const e = eventWithPreviousFiles({ readFiles: ['z.ts', 'old.ts', 'old.ts'], modifiedFiles: ['b.ts', 'changed.ts'] });
    e.preparation.fileOps = { read: new Set(['a.ts', 'b.ts']), written: new Set(['z.ts']), edited: new Set(['changed.ts']) };
    const result = await handler()(e, context);
    expect(result?.compaction?.details).toEqual({ readFiles: ['a.ts', 'old.ts'], modifiedFiles: ['b.ts', 'changed.ts', 'z.ts'] });
    expect(result?.compaction?.summary).toBe('summary\n\n### Files\n\n<read-files>\na.ts\nold.ts\n</read-files>\n\n<modified-files>\nb.ts\nchanged.ts\nz.ts\n</modified-files>');
    expect(result?.compaction?.usage).toEqual({ input: 6, output: 9, cacheRead: 12, cacheWrite: 15, totalTokens: 42, cost: { input: 6, output: 9, cacheRead: 12, cacheWrite: 15, total: 42, totalFromProvider: true } });
    expect([...e.preparation.fileOps.read]).toEqual(['a.ts', 'b.ts']);
    expect([...e.preparation.fileOps.written]).toEqual(['z.ts']);
  });

  it.each([
    undefined, null, [], { readFiles: ['x.ts'] },
    { readFiles: ['x.ts'], modifiedFiles: [5] },
    { readFiles: 'x.ts', modifiedFiles: [] },
    { readFiles: ['x.ts'], modifiedFiles: [], foreign: true },
  ])('ignores incompatible extension details %#', async details => {
    const result = await handler()(eventWithPreviousFiles(details), context);
    expect(result?.compaction?.details).toEqual({ readFiles: [], modifiedFiles: [] });
  });

  it('does not reinterpret native compaction details already handled by Pi', async () => {
    const result = await handler()(eventWithPreviousFiles({ readFiles: ['native.ts'], modifiedFiles: [] }, false), context);
    expect(result?.compaction?.details).toEqual({ readFiles: [], modifiedFiles: [] });
  });

  it('does not use an entry that does not match the prepared previous summary', async () => {
    const e = eventWithPreviousFiles({ readFiles: ['not-selected.ts'], modifiedFiles: [] });
    e.preparation.previousSummary = 'different summary';
    const result = await handler()(e, context);
    expect(result?.compaction?.details).toEqual({ readFiles: [], modifiedFiles: [] });
  });

  it('uses the active projection rather than an older or unrelated branch', async () => {
    const manager = SessionManager.inMemory('/tmp');
    const kept = manager.appendMessage(userMessage('kept'));
    manager.appendCompaction('old', kept, 100, { readFiles: ['old.ts'], modifiedFiles: [] }, true);
    const fork = manager.getLeafId()!;
    manager.appendMessage(userMessage('left'));
    manager.appendCompaction('left summary', kept, 100, { readFiles: ['left.ts'], modifiedFiles: [] }, true);
    manager.branch(fork);
    manager.appendMessage(userMessage('right'));
    manager.appendCompaction('right summary', kept, 100, { readFiles: ['right.ts'], modifiedFiles: [] }, true);
    manager.appendMessage(userMessage('new history'));
    const e = event({ firstKeptEntryId: kept, messagesToSummarize: [userMessage('new history')], previousSummary: 'right summary' });
    e.branchEntries = manager.getBranch();
    const result = await handler()(e, context);
    expect(result?.compaction?.details).toEqual({ readFiles: ['right.ts'], modifiedFiles: [] });
  });
});
