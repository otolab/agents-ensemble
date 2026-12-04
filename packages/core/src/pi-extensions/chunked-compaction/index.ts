import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  contentText,
  normalizeContext,
  retryAssistantCall,
  uuidv7,
  type RetryCallbacks,
  type RetryPolicy,
  type Usage,
} from '@earendil-works/pi-ai';
import {
  buildSessionProjection,
  convertToLlm,
  estimateTokens,
  serializeConversation,
  type ExtensionFactory,
  type SessionBeforeCompactEvent,
  type generateSummaryWithUsage,
} from '@earendil-works/pi-coding-agent';
import type { ConductorRetryEvent } from '../../conductor/conductor-agent.js';
import {
  INITIAL_SUMMARY_PROMPT,
  SUMMARY_SYSTEM_PROMPT,
  TURN_PREFIX_INSTRUCTIONS,
  UPDATE_SUMMARY_PROMPT,
} from './prompts.js';

export const DEFAULT_CHUNKED_COMPACTION_TOKENS = 32_000;

export const DEFAULT_CHUNKED_COMPACTION_LOW_RATIO = 0.5;

const SUMMARIZATION_PROMPT_RESERVE_TOKENS = 4_096;

export interface ChunkedCompactionFailureState {
  errorMessage?: string;
}

export interface ChunkedCompactionOptions {
  /** Omit or set true to keep Pi's automatic/manual compaction enabled. */
  enabled?: boolean;
  /** High watermark for estimated message tokens in each summary batch. */
  chunkTokens?: number;
  /** Retry policy from Pi's SettingsManager. */
  retry?: RetryPolicy;
  onRetryEvent?: (event: ConductorRetryEvent) => void;
  failureState?: ChunkedCompactionFailureState;
}

interface SummaryResult {
  summary?: string;
  usage?: Usage;
}

/**
 * Use ensemble's compaction prompts and split large inputs into summary batches.
 * The preparation itself is owned by Pi so its cut point, retained entry, token
 * count, and file-operation history remain canonical.
 */
export function createChunkedCompactionExtension(
  options: ChunkedCompactionOptions = {},
): ExtensionFactory {
  return (pi) => {
    pi.on('session_before_compact', async (event, context) => {
      const { preparation } = event;
      const messagesToSummarize = preparation.messagesToSummarize;
      const turnPrefixMessages = preparation.isSplitTurn
        ? preparation.turnPrefixMessages
        : [];
      if (
        // Disabled delegates to Pi for compatibility; see issue #1004.
        options.enabled === false ||
        (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0)
      ) {
        return undefined;
      }

      const currentModel = context.model;
      if (!currentModel) return undefined;

      const highTokens =
        options.chunkTokens ?? DEFAULT_CHUNKED_COMPACTION_TOKENS;
      // streamSimple resolves credentials and virtual-model routing at request
      // time, as Pi's model runtime does for summaries.
      const streamFn = (
        streamModel: typeof currentModel,
        transcript: Parameters<typeof context.modelRegistry.streamSimple>[1],
        streamOptions?: Parameters<typeof context.modelRegistry.streamSimple>[2],
      ) => context.modelRegistry.streamSimple(streamModel, transcript, streamOptions);
      const retryCallbacks = createRetryCallbacks(
        event,
        options.onRetryEvent,
      );
      const common = {
        model: currentModel,
        signal: event.signal,
        customInstructions: event.customInstructions,
        thinkingLevel: context.thinkingLevel,
        streamFn,
        retry: options.retry,
        callbacks: retryCallbacks,
      };

      try {
        const history = await summarizeMessages({
          messages: messagesToSummarize,
          initialSummary: preparation.previousSummary,
          highTokens,
          contextWindow: currentModel.contextWindow,
          outputReserveTokens: currentModel.maxTokens,
          common,
        });
        const prefix = await summarizeMessages({
          messages: turnPrefixMessages,
          initialSummary: history.summary,
          isTurnPrefix: true,
          highTokens,
          contextWindow: currentModel.contextWindow,
          outputReserveTokens: currentModel.maxTokens,
          common,
        });
        const usage = combineUsage(history.usage, prefix.usage);
        const { readFiles, modifiedFiles } = getFileLists(
          preparation.fileOps,
          previousExtensionFileLists(event),
        );
        const summary =
          (prefix.summary ?? '') + formatFileOperationDetails(readFiles, modifiedFiles);

        if (options.failureState) delete options.failureState.errorMessage;
        return {
          compaction: {
            summary,
            firstKeptEntryId: preparation.firstKeptEntryId,
            tokensBefore: preparation.tokensBefore,
            ...(usage ? { usage } : {}),
            details: { readFiles, modifiedFiles },
          },
        };
      } catch (error) {
        if (!event.signal.aborted && options.failureState) {
          options.failureState.errorMessage =
            error instanceof Error ? error.message : String(error);
        }
        // The extension runner otherwise falls through to Pi's one-shot summary.
        // Cancel here so failed intermediate summaries can never be persisted.
        return { cancel: true };
      }
    });
  };
}

export function estimateMessagesTokens(
  messages: readonly AgentMessage[],
): number {
  return estimateTextTokens(
    serializeConversation(convertToLlm([...messages])),
  );
}

export function splitMessagesIntoChunks(
  messages: readonly AgentMessage[],
  highTokens: number,
  lowTokens = Math.max(
    1,
    Math.floor(highTokens * DEFAULT_CHUNKED_COMPACTION_LOW_RATIO),
  ),
): AgentMessage[][] {
  validateWatermarks(highTokens, lowTokens);
  const chunks: AgentMessage[][] = [];
  const remaining = [...messages];
  while (remaining.length > 0) {
    const batch = selectNextMessageBatch(
      remaining,
      highTokens,
      lowTokens,
      () => true,
    );
    chunks.push(batch);
    remaining.splice(0, batch.length);
  }
  return chunks;
}

function estimateTextTokens(value: string): number {
  const piEstimate = estimateTokens({
    role: 'user',
    content: [{ type: 'text', text: value }],
    timestamp: 0,
  });
  return Math.max(piEstimate, estimateSerializedTokens(value));
}

function groupMessagesIntoTurns(
  messages: readonly AgentMessage[],
): AgentMessage[][] {
  const turns: AgentMessage[][] = [];
  let current: AgentMessage[] = [];
  for (const unit of groupToolCallResults(messages)) {
    if (current.length > 0 && isTurnStart(unit[0])) {
      turns.push(current);
      current = [];
    }
    current.push(...unit);
  }
  if (current.length > 0) turns.push(current);
  return turns;
}

function groupToolCallResults(
  messages: readonly AgentMessage[],
): AgentMessage[][] {
  const units: AgentMessage[][] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const unit = [message];
    if (message.role === 'assistant' && hasToolCall(message)) {
      while (messages[index + 1]?.role === 'toolResult') {
        index += 1;
        unit.push(messages[index]);
      }
    }
    units.push(unit);
  }
  return units;
}

function hasToolCall(
  message: Extract<AgentMessage, { role: 'assistant' }>,
): boolean {
  return (
    Array.isArray(message.content) &&
    message.content.some((block) => block.type === 'toolCall')
  );
}

function isTurnStart(message: AgentMessage): boolean {
  return (
    message.role === 'user' ||
    message.role === 'bashExecution' ||
    message.role === 'custom' ||
    message.role === 'branchSummary' ||
    message.role === 'compactionSummary'
  );
}

function estimateSummaryInputTokens(input: {
  messages: readonly AgentMessage[];
  previousSummary?: string;
  customInstructions?: string;
}): number {
  let tokens =
    SUMMARIZATION_PROMPT_RESERVE_TOKENS +
    estimateMessagesTokens(input.messages);
  if (input.previousSummary) {
    tokens += estimateTextTokens(
      `<previous-summary>\n${input.previousSummary}\n</previous-summary>\n\n`,
    );
  }
  if (input.customInstructions) {
    tokens += estimateTextTokens(
      `Additional focus: ${input.customInstructions}`,
    );
  }
  return tokens;
}

function requestFitsHardLimit(input: {
  messages: readonly AgentMessage[];
  previousSummary?: string;
  customInstructions?: string;
  contextWindow: number;
  outputReserveTokens: number;
}): boolean {
  return (
    estimateSummaryInputTokens(input) + input.outputReserveTokens <=
    input.contextWindow
  );
}

function validateWatermarks(highTokens: number, lowTokens: number): void {
  if (
    !Number.isSafeInteger(highTokens) ||
    highTokens <= 0 ||
    !Number.isSafeInteger(lowTokens) ||
    lowTokens <= 0 ||
    lowTokens > highTokens
  ) {
    throw new Error('Compaction low/high watermarks must be positive integers with low <= high.');
  }
}

function selectNextMessageBatch(
  messages: readonly AgentMessage[],
  highTokens: number,
  lowTokens: number,
  canFitHardLimit: (candidate: readonly AgentMessage[]) => boolean,
): AgentMessage[] {
  validateWatermarks(highTokens, lowTokens);
  const turns = groupMessagesIntoTurns(messages);
  let current: AgentMessage[] = [];

  for (const turn of turns) {
    const withTurn = [...current, ...turn];
    if (
      estimateMessagesTokens(withTurn) <= highTokens &&
      canFitHardLimit(withTurn)
    ) {
      current = withTurn;
      if (estimateMessagesTokens(current) >= lowTokens) return current;
      continue;
    }

    if (current.length > 0) return current;

    // A turn can cross a watermark, so split only at tool-call/result groups.
    // Preserve an atomic group even when it is over the soft high watermark;
    // the caller separately enforces the model's hard context limit.
    for (const unit of groupToolCallResults(turn)) {
      if (!canFitHardLimit(unit)) {
        throw new Error(
          'An indivisible compaction message group exceeds the estimated model input limit.',
        );
      }
      const withUnit = [...current, ...unit];
      if (
        current.length > 0 &&
        (estimateMessagesTokens(withUnit) > highTokens ||
          !canFitHardLimit(withUnit))
      ) {
        return current;
      }
      if (current.length === 0 && estimateMessagesTokens(unit) > highTokens) {
        return unit;
      }
      current = withUnit;
      if (estimateMessagesTokens(current) >= lowTokens) return current;
    }
  }

  if (current.length === 0) {
    throw new Error('Could not form a compaction summary batch.');
  }
  return current;
}

async function generateSummary(input: {
  messages: readonly AgentMessage[];
  previousSummary?: string;
  isTurnPrefix?: boolean;
  model: Parameters<typeof generateSummaryWithUsage>[1];
  signal: AbortSignal;
  customInstructions?: string;
  thinkingLevel?: Parameters<typeof generateSummaryWithUsage>[8];
  streamFn: NonNullable<Parameters<typeof generateSummaryWithUsage>[9]>;
  retry?: RetryPolicy;
  callbacks?: RetryCallbacks;
}): Promise<{ text: string; usage: Usage }> {
  const conversation = serializeConversation(convertToLlm([...input.messages]));
  let prompt = `<conversation>\n${conversation}\n</conversation>\n\n`;
  if (input.previousSummary) {
    prompt += `<previous-summary>\n${input.previousSummary}\n</previous-summary>\n\n`;
  }
  prompt += input.previousSummary ? UPDATE_SUMMARY_PROMPT : INITIAL_SUMMARY_PROMPT;
  if (input.isTurnPrefix) prompt += `\n\n${TURN_PREFIX_INSTRUCTIONS}`;
  if (input.customInstructions) {
    prompt += `\n\nAdditional focus: ${input.customInstructions}`;
  }

  const context = normalizeContext({
    systemPrompt: SUMMARY_SYSTEM_PROMPT,
    messages: [
      { role: 'user', content: [{ type: 'text', text: prompt }], timestamp: Date.now() },
    ],
  });
  const options = {
    signal: input.signal,
    cacheRetention: 'none' as const,
    sessionId: uuidv7(),
    ...(input.model.reasoning && input.thinkingLevel && input.thinkingLevel !== 'off'
      ? { reasoning: input.thinkingLevel }
      : {}),
  };
  const response = await retryAssistantCall(
    async () => (await input.streamFn(input.model, context, options)).result(),
    input.retry,
    input.signal,
    input.callbacks,
  );
  if (response.stopReason === 'error') {
    throw new Error(`Summarization failed: ${response.errorMessage || 'Unknown error'}`);
  }
  if (response.stopReason === 'length') {
    throw new Error(
      'Summarization failed: generation hit the token cap and the summary is incomplete',
    );
  }
  if (response.content.some((block) => block.type === 'toolCall')) {
    throw new Error('Summarization attempted to call a tool');
  }
  return { text: contentText(response.content), usage: response.usage };
}

async function summarizeMessages(input: {
  messages: readonly AgentMessage[];
  initialSummary?: string;
  isTurnPrefix?: boolean;
  highTokens: number;
  contextWindow: number;
  outputReserveTokens: number;
  common: {
    model: Parameters<typeof generateSummaryWithUsage>[1];
    signal: AbortSignal;
    customInstructions?: string;
    thinkingLevel?: Parameters<typeof generateSummaryWithUsage>[8];
    streamFn: NonNullable<Parameters<typeof generateSummaryWithUsage>[9]>;
    retry?: RetryPolicy;
    callbacks?: RetryCallbacks;
  };
}): Promise<SummaryResult> {
  const remaining = [...input.messages];
  let summary = input.initialSummary;
  let usage: Usage | undefined;
  // Small inputs previously went to Pi as one request. Keep that behavior
  // while applying our prompts instead of splitting at the low watermark.
  const singleBatch =
    estimateMessagesTokens(remaining) <= input.highTokens &&
    requestFitsHardLimit({
      messages: remaining,
      previousSummary: summary,
      customInstructions: input.common.customInstructions,
      contextWindow: input.contextWindow,
      outputReserveTokens: input.outputReserveTokens,
    });

  while (remaining.length > 0) {
    const customInstructions = input.common.customInstructions;
    const emptyRequestFits = requestFitsHardLimit({
      messages: [],
      previousSummary: summary,
      customInstructions,
      contextWindow: input.contextWindow,
      outputReserveTokens: input.outputReserveTokens,
    });
    if (!emptyRequestFits) {
      throw new Error(
        'Previous compaction summary exceeds the estimated model input limit.',
      );
    }
    const fixedRequestTokens = estimateSummaryInputTokens({
      messages: [],
      previousSummary: summary,
      customInstructions,
    });
    const hardMessageRoom =
      input.contextWindow -
      input.outputReserveTokens -
      fixedRequestTokens;
    if (hardMessageRoom <= 0) {
      throw new Error(
        'The current summary leaves no room for another compaction message group.',
      );
    }
    const effectiveHigh = Math.min(input.highTokens, hardMessageRoom);
    const effectiveLow = Math.max(
      1,
      Math.floor(
        effectiveHigh * DEFAULT_CHUNKED_COMPACTION_LOW_RATIO,
      ),
    );
    const chunk = singleBatch
      ? remaining
      : selectNextMessageBatch(
          remaining,
          effectiveHigh,
          effectiveLow,
          (candidate) =>
            requestFitsHardLimit({
              messages: candidate,
              previousSummary: summary,
              customInstructions,
              contextWindow: input.contextWindow,
              outputReserveTokens: input.outputReserveTokens,
            }),
        );

    const result = await generateSummary({
      messages: chunk,
      previousSummary: summary,
      isTurnPrefix: input.isTurnPrefix,
      ...input.common,
    });
    summary = result.text;
    usage = combineUsage(usage, result.usage);
    remaining.splice(0, chunk.length);
  }

  return {
    ...(summary !== undefined ? { summary } : {}),
    ...(usage ? { usage } : {}),
  };
}

function estimateSerializedTokens(value: string): number {
  let asciiCharacters = 0;
  let nonAsciiCodePoints = 0;
  for (const character of value) {
    if (character.codePointAt(0)! <= 0x7f) asciiCharacters += 1;
    else nonAsciiCodePoints += 1;
  }
  // Pi's chars/4 estimate materially undercounts Japanese text. Count each
  // non-ASCII code point as at least one token while measuring serialized input.
  return Math.ceil(asciiCharacters / 4 + nonAsciiCodePoints);
}

interface FileLists {
  readFiles: string[];
  modifiedFiles: string[];
}

function previousExtensionFileLists(
  event: SessionBeforeCompactEvent,
): FileLists | undefined {
  const previous = buildSessionProjection(event.branchEntries).entries.find(
    (entry) => entry.sourceEntry.type === 'compaction' && entry.messages.length > 0,
  )?.sourceEntry;
  // Pi already includes native details, but skips extension details (#1004).
  if (
    previous?.type !== 'compaction' ||
    !previous.fromHook ||
    previous.summary !== event.preparation.previousSummary
  ) return undefined;
  const details = previous.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const record = details as Record<string, unknown>;
  const keys = Object.keys(record);
  // Legacy entries have no extension identity. Accept only our exact file-list shape.
  if (
    keys.length !== 2 ||
    !keys.includes('readFiles') ||
    !keys.includes('modifiedFiles') ||
    !Array.isArray(record.readFiles) ||
    !record.readFiles.every((path) => typeof path === 'string') ||
    !Array.isArray(record.modifiedFiles) ||
    !record.modifiedFiles.every((path) => typeof path === 'string')
  ) return undefined;
  return { readFiles: record.readFiles, modifiedFiles: record.modifiedFiles };
}

function getFileLists(
  fileOps: SessionBeforeCompactEvent['preparation']['fileOps'],
  previous?: FileLists,
): FileLists {
  const modified = new Set([
    ...fileOps.edited, ...fileOps.written, ...(previous?.modifiedFiles ?? []),
  ]);
  return {
    readFiles: [...new Set([...fileOps.read, ...(previous?.readFiles ?? [])])]
      .filter((path) => !modified.has(path))
      .sort(),
    modifiedFiles: [...modified].sort(),
  };
}

function formatFileOperationDetails(
  readFiles: readonly string[],
  modifiedFiles: readonly string[],
): string {
  const sections: string[] = [];
  if (readFiles.length > 0) {
    sections.push(`<read-files>\n${readFiles.join('\n')}\n</read-files>`);
  }
  if (modifiedFiles.length > 0) {
    sections.push(
      `<modified-files>\n${modifiedFiles.join('\n')}\n</modified-files>`,
    );
  }
  return sections.length > 0 ? `\n\n${sections.join('\n\n')}` : '';
}

function combineUsage(
  first: Usage | undefined,
  second: Usage | undefined,
): Usage | undefined {
  if (!first) return second;
  if (!second) return first;
  return {
    input: first.input + second.input,
    output: first.output + second.output,
    cacheRead: first.cacheRead + second.cacheRead,
    cacheWrite: first.cacheWrite + second.cacheWrite,
    ...(first.cacheWrite1h !== undefined || second.cacheWrite1h !== undefined
      ? {
          cacheWrite1h:
            (first.cacheWrite1h ?? 0) + (second.cacheWrite1h ?? 0),
        }
      : {}),
    ...(first.reasoning !== undefined || second.reasoning !== undefined
      ? { reasoning: (first.reasoning ?? 0) + (second.reasoning ?? 0) }
      : {}),
    totalTokens: first.totalTokens + second.totalTokens,
    cost: {
      input: first.cost.input + second.cost.input,
      output: first.cost.output + second.cost.output,
      cacheRead: first.cost.cacheRead + second.cost.cacheRead,
      cacheWrite: first.cost.cacheWrite + second.cost.cacheWrite,
      total: first.cost.total + second.cost.total,
      totalFromProvider:
        first.cost.totalFromProvider === true &&
        second.cost.totalFromProvider === true,
    },
  };
}

function createRetryCallbacks(
  event: SessionBeforeCompactEvent,
  onRetryEvent?: (event: ConductorRetryEvent) => void,
): RetryCallbacks {
  const emit = (retryEvent: ConductorRetryEvent) => {
    try {
      onRetryEvent?.(retryEvent);
    } catch {
      // Retry observers are telemetry and must not affect compaction.
    }
  };
  return {
    onRetryScheduled: (attempt, maxAttempts, delayMs, errorMessage) => {
      emit({
        type: 'summarization_retry_scheduled',
        attempt,
        maxAttempts,
        delayMs,
        errorMessage,
      });
    },
    onRetryAttemptStart: () => {
      emit({
        type: 'summarization_retry_attempt_start',
        source: 'compaction',
        reason: event.reason,
      });
    },
    onRetryFinished: () => {
      emit({ type: 'summarization_retry_finished' });
    },
  };
}

export default createChunkedCompactionExtension;
