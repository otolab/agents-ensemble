import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionBeforeCompactEvent,
  SessionBeforeCompactResult,
} from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import {
  createChunkedCompactionExtension,
  estimateMessagesTokens,
  splitMessagesIntoChunks,
} from './index.js';

function usage(value: number) {
  return {
    input: value, output: value + 1, cacheRead: value + 2, cacheWrite: value + 3,
    totalTokens: value * 4 + 6,
    cost: { input: value, output: value + 1, cacheRead: value + 2, cacheWrite: value + 3, total: value * 4 + 6, totalFromProvider: true },
  };
}

function response(text: string, value = 1): AssistantMessage {
  return {
    role: 'assistant', content: [{ type: 'text', text }], api: 'openai-completions',
    provider: 'test', model: 'model', usage: usage(value), stopReason: 'stop', timestamp: 0,
  };
}

function fixture(responses: AssistantMessage[] = [response('summary')], opts: { contextWindow?: number; maxTokens?: number } = {}) {
  const requests: { prompt: string; options: Record<string, unknown> }[] = [];
  const streamSimple = vi.fn(async (_model, transcript, options) => {
    const message = transcript.messages.find((m: { role: string }) => m.role === 'user');
    requests.push({ prompt: message.content[0].text, options });
    const result = responses.shift();
    if (!result) throw new Error('Unexpected summary request');
    return { result: async () => result };
  });
  const context = {
    model: { id: 'model', name: 'Test', provider: 'test', api: 'openai-completions', contextWindow: opts.contextWindow ?? 100_000, maxTokens: opts.maxTokens ?? 16_000 },
    modelRegistry: { streamSimple },
  } as unknown as ExtensionContext;
  return { context, requests, streamSimple };
}

function handler(options: Parameters<typeof createChunkedCompactionExtension>[0]) {
  let callback: ((event: SessionBeforeCompactEvent, context: ExtensionContext) => Promise<SessionBeforeCompactResult | undefined>) | undefined;
  createChunkedCompactionExtension(options)({ on: (_event, fn) => { callback = fn as typeof callback; return () => {}; } } as unknown as ExtensionAPI);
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
  const e = event({ messagesToSummarize: [userMessage('new history')], previousSummary: 'previous summary' });
  e.branchEntries = manager.getBranch();
  return e;
}

describe('chunked compaction extension', () => {
  it('merges compatible extension file lists with current operations, without mutating preparation', async () => {
    const e = eventWithPreviousFiles({ readFiles: ['z.ts', 'old.ts', 'old.ts'], modifiedFiles: ['b.ts', 'changed.ts'] });
    e.preparation.fileOps = { read: new Set(['a.ts', 'b.ts']), written: new Set(['z.ts']), edited: new Set(['changed.ts']) };
    const result = await handler({})(e, fixture().context);
    expect(result?.compaction?.details).toEqual({ readFiles: ['a.ts', 'old.ts'], modifiedFiles: ['b.ts', 'changed.ts', 'z.ts'] });
    expect(result?.compaction?.summary).toBe('summary\n\n<read-files>\na.ts\nold.ts\n</read-files>\n\n<modified-files>\nb.ts\nchanged.ts\nz.ts\n</modified-files>');
    expect([...e.preparation.fileOps.read]).toEqual(['a.ts', 'b.ts']);
    expect([...e.preparation.fileOps.written]).toEqual(['z.ts']);
  });

  it.each([
    undefined, null, [], { readFiles: ['x.ts'] },
    { readFiles: ['x.ts'], modifiedFiles: [5] },
    { readFiles: 'x.ts', modifiedFiles: [] },
    { readFiles: ['x.ts'], modifiedFiles: [], foreign: true },
  ])('ignores incompatible extension details %#', async details => {
    const e = eventWithPreviousFiles(details);
    const result = await handler({})(e, fixture().context);
    expect(result?.compaction?.details).toEqual({ readFiles: [], modifiedFiles: [] });
  });

  it('does not reinterpret native compaction details already handled by Pi', async () => {
    const e = eventWithPreviousFiles({ readFiles: ['native.ts'], modifiedFiles: [] }, false);
    const result = await handler({})(e, fixture().context);
    expect(result?.compaction?.details).toEqual({ readFiles: [], modifiedFiles: [] });
  });

  it('does not use an entry that does not match the prepared previous summary', async () => {
    const e = eventWithPreviousFiles({ readFiles: ['not-selected.ts'], modifiedFiles: [] });
    e.preparation.previousSummary = 'different summary';
    const result = await handler({})(e, fixture().context);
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
    const e = event({ messagesToSummarize: [userMessage('new history')], previousSummary: 'right summary' });
    e.branchEntries = manager.getBranch();
    const result = await handler({})(e, fixture().context);
    expect(result?.compaction?.details).toEqual({ readFiles: ['right.ts'], modifiedFiles: [] });
  });
  it('leaves compaction to Pi when disabled, including split turns', async () => {
    const f = fixture();
    const result = await handler({ enabled: false })(event({
      messagesToSummarize: [userMessage('history')],
      turnPrefixMessages: [userMessage('prefix')],
      isSplitTurn: true,
    }), f.context);
    expect(result).toBeUndefined();
    expect(f.streamSimple).not.toHaveBeenCalled();
  });

  it('uses the initial ensemble prompt even when the input fits in one batch', async () => {
    const f = fixture();
    const e = event({ messagesToSummarize: [userMessage('small input')] });
    e.customInstructions = 'focus on constraints';
    const result = await handler({ chunkTokens: 100_000 })(e, f.context);
    expect(result?.compaction?.summary).toBe('summary');
    expect(f.requests).toHaveLength(1);
    const prompt = f.requests[0].prompt;
    expect(prompt).toContain('small input');
    expect(prompt).toContain('## Goal');
    expect(prompt).toContain('## Critical Context');
    expect(prompt).toContain('use one paragraph per distinct point as a guide');
    expect(prompt).toContain('Preserve exact file paths, function names, and error messages');
    expect(prompt).toContain('Additional focus: focus on constraints');
    expect(f.requests[0].options).toMatchObject({ cacheRetention: 'none', signal: e.signal });
  });

  it('keeps a multi-message input within the high watermark in one request', async () => {
    const messages = [userMessage('a'.repeat(200)), userMessage('b'.repeat(200))];
    const total = estimateMessagesTokens(messages);
    const f = fixture();
    const result = await handler({ chunkTokens: total + 1 })(event({ messagesToSummarize: messages }), f.context);
    expect(result?.compaction?.summary).toBe('summary');
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0].prompt).toContain('a'.repeat(200));
    expect(f.requests[0].prompt).toContain('b'.repeat(200));
  });

  it('updates the previous summary with a distillation instruction', async () => {
    const f = fixture();
    await handler({})(event({ messagesToSummarize: [userMessage('new input')], previousSummary: 'old summary' }), f.context);
    const prompt = f.requests[0].prompt;
    expect(prompt).toContain('<previous-summary>\nold summary\n</previous-summary>');
    expect(prompt).toContain('not everything can fit');
    expect(prompt).toContain('Distill the essentials');
    expect(prompt).toContain('As a guide, keep it about as long as the previous summary');
    expect(prompt).toContain("the user's requests and constraints, decisions and their rationale");
    expect(prompt).toContain('file paths, identifiers, and error messages');
    expect(prompt).toContain('Investigation history, failed attempts, and tool output');
    expect(prompt).toContain('can be summarized more broadly when appropriate');
    expect(prompt).toContain('Or "(none)" if none apply');
    expect(prompt).toContain('Preserve exact file paths, function names, and error messages');
    expect(prompt).not.toMatch(/PRESERVE all existing information|Include previously done items AND newly completed items|preserve all previous/i);
  });

  it.each([1, 2])('merges history and %i prefix batches, preserving metadata and file lists', async (prefixCount) => {
    const history = [userMessage('history A '.repeat(30)), userMessage('history B '.repeat(30))];
    const prefixes = Array.from({ length: prefixCount }, (_, i) => userMessage(`prefix ${i} `.repeat(30)));
    const budget = Math.max(...[...history, ...prefixes].map(m => estimateMessagesTokens([m]))) + 1;
    const f = fixture(Array.from({ length: 2 + prefixCount }, (_, i) => response(`summary ${i}`, i + 1)));
    const e = event({
      messagesToSummarize: history, turnPrefixMessages: prefixes, isSplitTurn: true, previousSummary: 'old summary',
      fileOps: { read: new Set(['z.ts', 'changed.ts', 'a.ts']), written: new Set(['changed.ts']), edited: new Set() },
    });
    e.customInstructions = 'focus';
    const result = await handler({ chunkTokens: budget })(e, f.context);
    expect(f.requests).toHaveLength(2 + prefixCount);
    f.requests.forEach((request, i) => {
      expect(request.prompt).toContain(i === 0 ? 'old summary' : `summary ${i - 1}`);
      expect(request.prompt).toContain('Additional focus: focus');
      if (i >= 2) expect(request.prompt).toContain('Do not infer or recreate later messages');
    });
    expect(result?.compaction).toMatchObject({
      summary: `summary ${1 + prefixCount}\n\n<read-files>\na.ts\nz.ts\n</read-files>\n\n<modified-files>\nchanged.ts\n</modified-files>`,
      firstKeptEntryId: 'kept-entry', tokensBefore: 123_456,
      details: { readFiles: ['a.ts', 'z.ts'], modifiedFiles: ['changed.ts'] },
      usage: { input: Array.from({ length: 2 + prefixCount }, (_, i) => i + 1).reduce((a, b) => a + b, 0) },
    });
    expect(result?.compaction?.summary).not.toContain('Turn Context (split turn)');
    const count = 2 + prefixCount;
    const sum = count * (count + 1) / 2;
    expect(result?.compaction?.usage).toEqual({
      input: sum, output: sum + count, cacheRead: sum + 2 * count, cacheWrite: sum + 3 * count,
      totalTokens: 4 * sum + 6 * count,
      cost: { input: sum, output: sum + count, cacheRead: sum + 2 * count, cacheWrite: sum + 3 * count, total: 4 * sum + 6 * count, totalFromProvider: true },
    });
  });

  it('uses the prefix prompt from the first request when there is no history', async () => {
    const f = fixture();
    const result = await handler({})(event({ isSplitTurn: true, turnPrefixMessages: [userMessage('original request')] }), f.context);
    expect(result?.compaction?.summary).toBe('summary');
    expect(f.requests[0].prompt).toContain('original request');
    expect(f.requests[0].prompt).toContain('use one paragraph per distinct point as a guide');
    expect(f.requests[0].prompt).toContain('record it in Goal as the latest request, keeping its wording');
    expect(f.requests[0].prompt).toContain('Record its explicit constraints in Constraints & Preferences');
    expect(f.requests[0].prompt).toContain('Do not merge it into older goals');
    expect(f.requests[0].prompt).toContain('Do not infer or recreate later messages');
    expect(f.requests[0].prompt).not.toContain('<previous-summary>');
  });

  it('recalculates the hard budget after each update', async () => {
    const messages = ['a', 'b', 'c'].map(c => userMessage(c.repeat(12_000)));
    const f = fixture([response('short summary'), response('final summary')]);
    const result = await handler({ chunkTokens: 100_000 })(event({ messagesToSummarize: messages, previousSummary: 's'.repeat(300_000) }), f.context);
    expect(f.requests).toHaveLength(2);
    expect(f.requests[0].prompt).toContain('a'.repeat(12_000));
    expect(f.requests[0].prompt).not.toContain('b'.repeat(12_000));
    expect(f.requests[1].prompt).toContain('b'.repeat(12_000));
    expect(f.requests[1].prompt).toContain('c'.repeat(12_000));
    expect(result?.compaction?.summary).toBe('final summary');
  });

  it.each([
    ['previous summary', { messagesToSummarize: [userMessage('new')], previousSummary: 's'.repeat(400_000) }, 'Previous compaction summary exceeds'],
    ['indivisible group', { messagesToSummarize: [userMessage('x'.repeat(400_000))] }, 'indivisible compaction message group'],
  ])('cancels on an oversized %s without a provider call', async (_label, prep, error) => {
    const failureState: { errorMessage?: string } = {};
    const f = fixture();
    expect(await handler({ chunkTokens: 100, failureState })(event(prep), f.context)).toEqual({ cancel: true });
    expect(failureState.errorMessage).toContain(error);
    expect(f.streamSimple).not.toHaveBeenCalled();
  });

  it('cancels if the history checkpoint leaves no room for the prefix', async () => {
    const failureState: { errorMessage?: string } = {};
    const f = fixture([response('s'.repeat(400_000))]);
    const result = await handler({ failureState })(event({
      messagesToSummarize: [userMessage('history')],
      turnPrefixMessages: [userMessage('prefix')],
      isSplitTurn: true,
    }), f.context);
    expect(result).toEqual({ cancel: true });
    expect(f.streamSimple).toHaveBeenCalledTimes(1);
    expect(failureState.errorMessage).toContain('Previous compaction summary exceeds');
  });

  it('cancels without persisting a partial summary on prefix failure', async () => {
    const failureState: { errorMessage?: string } = {};
    const failed = { ...response(''), stopReason: 'error' as const, errorMessage: 'provider failure' };
    const f = fixture([response('history'), failed]);
    const result = await handler({ failureState })(event({ messagesToSummarize: [userMessage('history')], turnPrefixMessages: [userMessage('prefix')], isSplitTurn: true }), f.context);
    expect(result).toEqual({ cancel: true });
    expect(failureState.errorMessage).toBe('Summarization failed: provider failure');
  });

  it.each(['length', 'toolUse'] as const)('rejects an incomplete or tool-calling response (%s)', async stopReason => {
    const failed = { ...response('partial'), stopReason, ...(stopReason === 'toolUse' ? { content: [{ type: 'toolCall' as const, id: 'x', name: 'read', arguments: {} }] } : {}) };
    const f = fixture([failed]);
    expect(await handler({})(event({ messagesToSummarize: [userMessage('history')] }), f.context)).toEqual({ cancel: true });
  });

  it('forwards reasoning and signal through the model registry', async () => {
    const f = fixture();
    f.context.model!.reasoning = true;
    f.context.thinkingLevel = 'high';
    const e = event({ messagesToSummarize: [userMessage('history')] });
    await handler({})(e, f.context);
    expect(f.streamSimple).toHaveBeenCalledWith(f.context.model, expect.anything(), expect.objectContaining({
      signal: e.signal, reasoning: 'high', cacheRetention: 'none', sessionId: expect.any(String),
    }));
  });

  it('retains retry policy and callbacks', async () => {
    const failed = { ...response(''), stopReason: 'error' as const, errorMessage: 'socket hang up' };
    const f = fixture([failed, response('recovered')]);
    const onRetryEvent = vi.fn();
    const result = await handler({ retry: { enabled: true, maxRetries: 1, baseDelayMs: 0 }, onRetryEvent })(event({ messagesToSummarize: [userMessage('history')] }), f.context);
    expect(result?.compaction?.summary).toBe('recovered');
    expect(f.streamSimple).toHaveBeenCalledTimes(2);
    expect(onRetryEvent).toHaveBeenCalled();
  });

  it('gathers batches to the low watermark without crossing the high watermark', () => {
    const messages = ['a', 'b', 'c'].map(c => userMessage(c.repeat(160)));
    const one = estimateMessagesTokens([messages[0]]);
    expect(splitMessagesIntoChunks(messages, one * 3, one * 2)).toEqual([
      [messages[0], messages[1]], [messages[2]],
    ]);
  });

  it('passes an existing summary directly into a prefix-only update', async () => {
    const f = fixture();
    await handler({})(event({ previousSummary: 'earlier checkpoint', isSplitTurn: true, turnPrefixMessages: [userMessage('prefix')] }), f.context);
    expect(f.requests[0].prompt).toContain('<previous-summary>\nearlier checkpoint\n</previous-summary>');
    expect(f.requests[0].prompt).toContain('not everything can fit');
    expect(f.requests[0].prompt).toContain('Original Request');
    expect(f.requests[0].prompt).toContain('As a guide, keep it about as long as the previous summary');
    expect(f.requests[0].prompt).toContain('record it in Goal as the latest request, keeping its wording');
    expect(f.requests[0].prompt).toContain('Do not merge it into older goals');
  });

  it('clears the existing failure state after a successful compaction', async () => {
    const failureState: { errorMessage?: string } = { errorMessage: 'old failure' };
    const f = fixture();
    await handler({ failureState })(event({ messagesToSummarize: [userMessage('history')] }), f.context);
    expect(failureState.errorMessage).toBeUndefined();
  });

  it('estimates Japanese text and groups tool calls with their results', () => {
    expect(estimateMessagesTokens([userMessage('日本語の要約対象。'.repeat(12))])).toBeGreaterThan(estimateMessagesTokens([userMessage('a'.repeat(120))]));
    const toolCall = { ...response(''), content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'file.ts' } }], stopReason: 'toolUse' } as AgentMessage;
    const toolResult = { role: 'toolResult', toolCallId: 'call-1', toolName: 'read', content: [{ type: 'text', text: 'result' }], isError: false, timestamp: 2 } as AgentMessage;
    const messages = [userMessage('before'), toolCall, toolResult, userMessage('after')];
    const chunks = splitMessagesIntoChunks(messages, 1);
    expect(chunks.flat()).toEqual(messages);
    expect(chunks.find(chunk => chunk.includes(toolCall))).toEqual([toolCall, toolResult]);
  });
});
