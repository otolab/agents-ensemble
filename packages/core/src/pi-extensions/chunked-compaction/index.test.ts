import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionBeforeCompactEvent,
  SessionBeforeCompactResult,
} from '@earendil-works/pi-coding-agent';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { mockCompact, mockGenerateSummaryWithUsage } = vi.hoisted(() => ({
  mockCompact: vi.fn(),
  mockGenerateSummaryWithUsage: vi.fn(),
}));

vi.mock('@earendil-works/pi-coding-agent', async () => {
  const actual =
    await vi.importActual<typeof import('@earendil-works/pi-coding-agent')>(
      '@earendil-works/pi-coding-agent',
    );
  return {
    ...actual,
    compact: mockCompact,
    generateSummaryWithUsage: mockGenerateSummaryWithUsage,
  };
});

import {
  createChunkedCompactionExtension,
  estimateMessagesTokens,
  splitMessagesIntoChunks,
} from './index.js';

describe('chunked compaction extension', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('leaves inputs within budget to Pi and accounts for Japanese text', async () => {
    const message = userMessage('日本語の要約対象。'.repeat(12));
    expect(estimateMessagesTokens([message])).toBeGreaterThan(
      estimateMessagesTokens([userMessage('a'.repeat(120))]),
    );

    const handler = createHandler({ chunkTokens: 100_000 });
    await expect(
      handler(event({ messagesToSummarize: [message] }), context()),
    ).resolves.toBeUndefined();
    expect(mockGenerateSummaryWithUsage).not.toHaveBeenCalled();
  });

  it('gathers message batches to low and stops before crossing high', () => {
    const messages = [
      userMessage('a'.repeat(160)),
      userMessage('b'.repeat(160)),
      userMessage('c'.repeat(160)),
    ];
    const oneMessageTokens = estimateMessagesTokens([messages[0]]);
    const chunks = splitMessagesIntoChunks(
      messages,
      oneMessageTokens * 3,
      oneMessageTokens * 2,
    );

    expect(chunks).toEqual([
      [messages[0], messages[1]],
      [messages[2]],
    ]);
    expect(chunks.flat()).toEqual(messages);
  });

  it('summarizes chunks in order, carries previous summaries, and returns Pi-compatible file details and usage', async () => {
    const messages = [
      userMessage('a'.repeat(200)),
      userMessage('b'.repeat(200)),
    ];
    const budget = estimateMessagesTokens([messages[0]]) + 1;
    mockGenerateSummaryWithUsage
      .mockResolvedValueOnce({ text: 'updated history 1', usage: usage(2) })
      .mockResolvedValueOnce({ text: 'updated history 2', usage: usage(3) });

    const handler = createHandler({ chunkTokens: budget });
    const piContext = context();
    const result = await handler(
      event({
        messagesToSummarize: messages,
        previousSummary: 'earlier compaction',
        fileOps: {
          read: new Set(['src/z.ts', 'src/a.ts', 'src/changed.ts']),
          written: new Set(['src/changed.ts']),
          edited: new Set(),
        },
      }),
      piContext,
    );

    expect(mockGenerateSummaryWithUsage).toHaveBeenCalledTimes(2);
    expect(mockGenerateSummaryWithUsage.mock.calls[0]?.[7]).toBe(
      'earlier compaction',
    );
    expect(mockGenerateSummaryWithUsage.mock.calls[1]?.[7]).toBe(
      'updated history 1',
    );
    const streamFn = mockGenerateSummaryWithUsage.mock.calls[0]?.[9];
    expect(streamFn).toBeTypeOf('function');
    streamFn?.(
      mockGenerateSummaryWithUsage.mock.calls[0]?.[1],
      {} as Parameters<typeof piContext.modelRegistry.streamSimple>[1],
    );
    expect(piContext.modelRegistry.getApiKeyAndHeaders).not.toHaveBeenCalled();
    expect(piContext.modelRegistry.streamSimple).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      compaction: {
        summary:
          'updated history 2\n\n<read-files>\nsrc/a.ts\nsrc/z.ts\n</read-files>\n\n' +
          '<modified-files>\nsrc/changed.ts\n</modified-files>',
        firstKeptEntryId: 'kept-entry',
        tokensBefore: 123_456,
        usage: combinedUsage(usage(2), usage(3)),
        details: {
          readFiles: ['src/a.ts', 'src/z.ts'],
          modifiedFiles: ['src/changed.ts'],
        },
      },
    });
  });

  it('includes previousSummary in the hard budget and recalculates after each update', async () => {
    const messages = [
      userMessage('a'.repeat(12_000)),
      userMessage('b'.repeat(12_000)),
      userMessage('c'.repeat(12_000)),
    ];
    const previousSummary = 's'.repeat(300_000);
    mockGenerateSummaryWithUsage
      .mockResolvedValueOnce({ text: 'updated summary', usage: usage(2) })
      .mockResolvedValueOnce({ text: 'final summary', usage: usage(3) });

    const handler = createHandler({ chunkTokens: 100_000 });
    const result = await handler(
      event({
        messagesToSummarize: messages,
        previousSummary,
      }),
      context(),
    );

    expect(mockGenerateSummaryWithUsage).toHaveBeenCalledTimes(2);
    expect(mockGenerateSummaryWithUsage.mock.calls[0]?.[0]).toEqual([
      messages[0],
    ]);
    expect(mockGenerateSummaryWithUsage.mock.calls[0]?.[7]).toBe(
      previousSummary,
    );
    expect(mockGenerateSummaryWithUsage.mock.calls[1]?.[0]).toEqual([
      messages[1],
      messages[2],
    ]);
    expect(mockGenerateSummaryWithUsage.mock.calls[1]?.[7]).toBe(
      'updated summary',
    );
    expect(result?.compaction?.summary).toContain('final summary');
  });

  it('fails without calling Pi when previousSummary alone exceeds the hard limit', async () => {
    const failureState: { errorMessage?: string } = {};
    const handler = createHandler({
      chunkTokens: 100,
      failureState,
    });
    const result = await handler(
      event({
        messagesToSummarize: [userMessage('new message')],
        previousSummary: 's'.repeat(400_000),
      }),
      context(),
    );

    expect(result).toEqual({ cancel: true });
    expect(failureState.errorMessage).toContain(
      'Previous compaction summary exceeds',
    );
    expect(mockGenerateSummaryWithUsage).not.toHaveBeenCalled();
  });

  it('fails without splitting an indivisible message over the hard limit', async () => {
    const failureState: { errorMessage?: string } = {};
    const handler = createHandler({
      chunkTokens: 1_000,
      failureState,
    });
    const result = await handler(
      event({
        messagesToSummarize: [userMessage('x'.repeat(400_000))],
      }),
      context(),
    );

    expect(result).toEqual({ cancel: true });
    expect(failureState.errorMessage).toContain(
      'indivisible compaction message group',
    );
    expect(mockGenerateSummaryWithUsage).not.toHaveBeenCalled();
  });

  it('keeps Pi’s native split-turn prefix summary when the prefix fits the chunk budget', async () => {
    const historyMessages = [
      userMessage('a'.repeat(200)),
      userMessage('b'.repeat(200)),
    ];
    const budget = estimateMessagesTokens([historyMessages[0]]) + 1;
    mockGenerateSummaryWithUsage
      .mockResolvedValueOnce({ text: 'history 1', usage: usage(2) })
      .mockResolvedValueOnce({ text: 'history 2', usage: usage(3) });
    mockCompact.mockResolvedValue({
      summary: 'history 2\n\n---\n\n**Turn Context (split turn):**\n\nnative prefix',
      firstKeptEntryId: 'kept-entry',
      tokensBefore: 123_456,
      usage: usage(4),
      details: { readFiles: [], modifiedFiles: [] },
    });

    const handler = createHandler({ chunkTokens: budget });
    const result = await handler(
      event({
        isSplitTurn: true,
        messagesToSummarize: historyMessages,
        turnPrefixMessages: [userMessage('prefix')],
      }),
      context(),
    );

    expect(mockCompact).toHaveBeenCalledTimes(1);
    const nativePreparation = mockCompact.mock.calls[0]?.[0];
    expect(nativePreparation).toMatchObject({
      messagesToSummarize: [],
      previousSummary: 'history 2',
      firstKeptEntryId: 'kept-entry',
      tokensBefore: 123_456,
    });
    expect(result).toMatchObject({
      compaction: {
        summary: 'history 2\n\n---\n\n**Turn Context (split turn):**\n\nnative prefix',
        usage: combinedUsage(combinedUsage(usage(2), usage(3)), usage(4)),
        details: { readFiles: [], modifiedFiles: [] },
      },
    });
    expect(result?.compaction?.summary.match(/<read-files>/gu)).toBeNull();
  });

  it('chunks an oversized split-turn prefix through the public summary API', async () => {
    const historyMessages = [
      userMessage('a'.repeat(200)),
      userMessage('b'.repeat(200)),
    ];
    const prefixMessages = [
      userMessage('c'.repeat(200)),
      userMessage('d'.repeat(200)),
    ];
    const budget = estimateMessagesTokens([historyMessages[0]]) + 1;
    mockGenerateSummaryWithUsage
      .mockResolvedValueOnce({ text: 'history 1', usage: usage(2) })
      .mockResolvedValueOnce({ text: 'history 2', usage: usage(3) })
      .mockResolvedValueOnce({ text: 'prefix 1', usage: usage(4) })
      .mockResolvedValueOnce({ text: 'prefix 2', usage: usage(5) });

    const handler = createHandler({ chunkTokens: budget });
    const result = await handler(
      event({
        isSplitTurn: true,
        messagesToSummarize: historyMessages,
        turnPrefixMessages: prefixMessages,
      }),
      context(),
    );

    expect(mockCompact).not.toHaveBeenCalled();
    expect(mockGenerateSummaryWithUsage).toHaveBeenCalledTimes(4);
    const calls = mockGenerateSummaryWithUsage.mock.calls;
    expect(calls.map((call) => call[0])).toEqual([
      [historyMessages[0]],
      [historyMessages[1]],
      [prefixMessages[0]],
      [prefixMessages[1]],
    ]);
    expect(calls[2]?.[6]).toContain('Summarize only this earlier prefix');
    expect(calls[3]?.[6]).toContain('Summarize only this earlier prefix');
    expect(calls[2]?.[7]).toBeUndefined();
    expect(calls[3]?.[7]).toBe('prefix 1');
    expect(result?.compaction?.summary).toBe(
      'history 2\n\n---\n\n**Turn Context (split turn):**\n\nprefix 2',
    );
    expect(
      result?.compaction?.summary.match(/\*\*Turn Context \(split turn\):\*\*/gu),
    ).toHaveLength(1);
    expect(result?.compaction?.usage).toEqual(
      combinedUsage(
        combinedUsage(
          combinedUsage(usage(2), usage(3)),
          usage(4),
        ),
        usage(5),
      ),
    );
  });

  it('chunks large split-turn history when the prefix is empty', async () => {
    const historyMessages = [
      userMessage('a'.repeat(200)),
      userMessage('b'.repeat(200)),
    ];
    const budget = estimateMessagesTokens([historyMessages[0]]) + 1;
    mockGenerateSummaryWithUsage
      .mockResolvedValueOnce({ text: 'history 1', usage: usage(2) })
      .mockResolvedValueOnce({ text: 'history 2', usage: usage(3) });

    const handler = createHandler({ chunkTokens: budget });
    const result = await handler(
      event({
        isSplitTurn: true,
        messagesToSummarize: historyMessages,
        turnPrefixMessages: [],
      }),
      context(),
    );

    expect(mockCompact).not.toHaveBeenCalled();
    expect(mockGenerateSummaryWithUsage).toHaveBeenCalledTimes(2);
    expect(mockGenerateSummaryWithUsage.mock.calls[0]?.[0]).toEqual([
      historyMessages[0],
    ]);
    expect(mockGenerateSummaryWithUsage.mock.calls[1]?.[0]).toEqual([
      historyMessages[1],
    ]);
    expect(result?.compaction?.summary).toBe('history 2');
    expect(result?.compaction?.summary).not.toContain(
      'Turn Context (split turn)',
    );
    expect(result?.compaction?.usage).toEqual(
      combinedUsage(usage(2), usage(3)),
    );
  });

  it('cancels on an intermediate failure without returning a partial summary', async () => {
    const failureState: { errorMessage?: string } = {};
    const messages = [
      userMessage('a'.repeat(200)),
      userMessage('b'.repeat(200)),
    ];
    const budget = estimateMessagesTokens([messages[0]]) + 1;
    mockGenerateSummaryWithUsage
      .mockResolvedValueOnce({ text: 'partial summary', usage: usage(2) })
      .mockRejectedValueOnce(new Error('second chunk failed'));

    const handler = createHandler({ chunkTokens: budget, failureState });
    const result = await handler(
      event({ messagesToSummarize: messages }),
      context(),
    );

    expect(result).toEqual({ cancel: true });
    expect(failureState.errorMessage).toBe('second chunk failed');
  });

  it('cancels a split-turn prefix failure without returning a partial summary', async () => {
    const failureState: { errorMessage?: string } = {};
    const prefixMessages = [
      userMessage('a'.repeat(200)),
      userMessage('b'.repeat(200)),
    ];
    const budget = estimateMessagesTokens([prefixMessages[0]]) + 1;
    mockGenerateSummaryWithUsage
      .mockResolvedValueOnce({ text: 'partial prefix', usage: usage(2) })
      .mockRejectedValueOnce(new Error('second prefix chunk failed'));

    const handler = createHandler({ chunkTokens: budget, failureState });
    const result = await handler(
      event({
        isSplitTurn: true,
        messagesToSummarize: [],
        turnPrefixMessages: prefixMessages,
      }),
      context(),
    );

    expect(mockGenerateSummaryWithUsage).toHaveBeenCalledTimes(2);
    expect(mockGenerateSummaryWithUsage.mock.calls[0]?.[0]).toEqual([
      prefixMessages[0],
    ]);
    expect(mockGenerateSummaryWithUsage.mock.calls[1]?.[0]).toEqual([
      prefixMessages[1],
    ]);
    expect(mockGenerateSummaryWithUsage.mock.calls[1]?.[7]).toBe(
      'partial prefix',
    );
    expect(result).toEqual({ cancel: true });
    expect(result).not.toHaveProperty('compaction');
    expect(failureState.errorMessage).toBe('second prefix chunk failed');
  });

  it('keeps tool calls and their results in one chunk', () => {
    const toolCall = {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'call-1',
          name: 'read',
          arguments: { path: 'file.ts' },
        },
      ],
      api: 'openai-completions',
      provider: 'test',
      model: 'model',
      responseModel: 'model',
      usage: usage(1),
      stopReason: 'toolUse',
      timestamp: 1,
    } as AgentMessage;
    const toolResult = {
      role: 'toolResult',
      toolCallId: 'call-1',
      toolName: 'read',
      content: [{ type: 'text', text: 'result' }],
      isError: false,
      timestamp: 2,
    } as AgentMessage;
    const chunks = splitMessagesIntoChunks([toolCall, toolResult], 1);

    expect(chunks).toEqual([[toolCall, toolResult]]);
  });

  it('keeps tool call/result groups intact while batching in message order', () => {
    const toolCall = {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'call-2',
          name: 'read',
          arguments: { path: 'file.ts' },
        },
      ],
      api: 'openai-completions',
      provider: 'test',
      model: 'model',
      responseModel: 'model',
      usage: usage(1),
      stopReason: 'toolUse',
      timestamp: 1,
    } as AgentMessage;
    const toolResult = {
      role: 'toolResult',
      toolCallId: 'call-2',
      toolName: 'read',
      content: [{ type: 'text', text: 'result' }],
      isError: false,
      timestamp: 2,
    } as AgentMessage;
    const messages = [
      userMessage('before'),
      toolCall,
      toolResult,
      userMessage('after'),
    ];
    const pairTokens = estimateMessagesTokens([toolCall, toolResult]);
    const chunks = splitMessagesIntoChunks(
      messages,
      pairTokens + estimateMessagesTokens([messages[0], messages[3]]),
      pairTokens,
    );

    expect(chunks.flat()).toEqual(messages);
    for (const chunk of chunks) {
      expect(chunk.includes(toolCall)).toBe(chunk.includes(toolResult));
    }
  });
});

function createHandler(options: Parameters<
  typeof createChunkedCompactionExtension
>[0]): (
  event: SessionBeforeCompactEvent,
  context: ExtensionContext,
) => Promise<SessionBeforeCompactResult | undefined> {
  let handler:
    | ((
        event: SessionBeforeCompactEvent,
        context: ExtensionContext,
      ) => Promise<SessionBeforeCompactResult | undefined>)
    | undefined;
  const extension = createChunkedCompactionExtension(options ?? {});
  extension({
    on: (_event, callback) => {
      handler = callback as typeof handler;
      return () => {};
    },
  } as unknown as ExtensionAPI);
  if (!handler) throw new Error('Compaction handler was not registered.');
  return handler;
}

function event(
  overrides: Partial<SessionBeforeCompactEvent['preparation']> = {},
): SessionBeforeCompactEvent {
  return {
    type: 'session_before_compact',
    preparation: {
      firstKeptEntryId: 'kept-entry',
      messagesToSummarize: [],
      turnPrefixMessages: [],
      isSplitTurn: false,
      tokensBefore: 123_456,
      previousSummary: undefined,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: {
        enabled: true,
        reserveTokens: 16_384,
        keepRecentTokens: 20_000,
      },
      ...overrides,
    },
    branchEntries: [],
    reason: 'threshold',
    willRetry: false,
    signal: new AbortController().signal,
  };
}

function context(options: {
  contextWindow?: number;
  maxTokens?: number;
} = {}): ExtensionContext {
  return {
    model: {
      id: 'model',
      name: 'Test',
      provider: 'test',
      api: 'openai-completions',
      contextWindow: options.contextWindow ?? 100_000,
      maxTokens: options.maxTokens ?? 16_000,
    } as ExtensionContext['model'],
    modelRegistry: {
      getApiKeyAndHeaders: vi.fn(async () => ({
        ok: true,
        apiKey: 'test-key',
        headers: { 'x-delete-me': null },
        env: {},
      })),
      streamSimple: vi.fn(),
    } as unknown as ExtensionContext['modelRegistry'],
  } as unknown as ExtensionContext;
}

function userMessage(text: string): AgentMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    timestamp: 0,
  };
}

function usage(value: number) {
  return {
    input: value,
    output: value + 1,
    cacheRead: value + 2,
    cacheWrite: value + 3,
    totalTokens: value * 4 + 6,
    cost: {
      input: value,
      output: value + 1,
      cacheRead: value + 2,
      cacheWrite: value + 3,
      total: value * 4 + 6,
      totalFromProvider: true,
    },
  };
}

function combinedUsage(first: ReturnType<typeof usage>, second: ReturnType<typeof usage>) {
  return {
    input: first.input + second.input,
    output: first.output + second.output,
    cacheRead: first.cacheRead + second.cacheRead,
    cacheWrite: first.cacheWrite + second.cacheWrite,
    totalTokens: first.totalTokens + second.totalTokens,
    cost: {
      input: first.cost.input + second.cost.input,
      output: first.cost.output + second.cost.output,
      cacheRead: first.cost.cacheRead + second.cost.cacheRead,
      cacheWrite: first.cost.cacheWrite + second.cost.cacheWrite,
      total: first.cost.total + second.cost.total,
      totalFromProvider: true,
    },
  };
}
