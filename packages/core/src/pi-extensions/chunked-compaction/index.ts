import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { RetryCallbacks, RetryPolicy, Usage } from '@earendil-works/pi-ai';
import {
  compact,
  convertToLlm,
  estimateTokens,
  generateSummaryWithUsage,
  serializeConversation,
  type ExtensionFactory,
  type SessionBeforeCompactEvent,
} from '@earendil-works/pi-coding-agent';
import type { ConductorRetryEvent } from '../../conductor/conductor-agent.js';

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
 * Extend Pi compaction only when the input is too large for one summary request.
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
        options.enabled === false ||
        (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0)
      ) {
        return undefined;
      }

      const currentModel = context.model;
      if (!currentModel) return undefined;

      const highTokens =
        options.chunkTokens ?? DEFAULT_CHUNKED_COMPACTION_TOKENS;
      const historyNeedsChunking = needsChunkedCompaction({
        messages: messagesToSummarize,
        previousSummary: preparation.previousSummary,
        customInstructions: event.customInstructions,
        highTokens,
        contextWindow: currentModel.contextWindow,
        outputReserveTokens: currentModel.maxTokens,
      });
      const prefixNeedsChunking =
        turnPrefixMessages.length > 0 &&
        needsChunkedCompaction({
          messages: turnPrefixMessages,
          customInstructions: event.customInstructions,
          highTokens,
          contextWindow: currentModel.contextWindow,
          outputReserveTokens: currentModel.maxTokens,
        });
      if (!historyNeedsChunking && !prefixNeedsChunking) return undefined;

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
        const historyText = history.summary ?? 'No prior history.';

        let summary: string;
        let usage = history.usage;
        let fileOperationsAlreadyAppended = false;

        if (turnPrefixMessages.length > 0) {
          const prefixFitsOneRequest = requestFitsHardLimit({
            messages: turnPrefixMessages,
            customInstructions: event.customInstructions,
            contextWindow: currentModel.contextWindow,
            outputReserveTokens: currentModel.maxTokens,
          });
          const prefixFitsOneBatch =
            estimateMessagesTokens(turnPrefixMessages) <= highTokens;
          if (prefixFitsOneRequest && prefixFitsOneBatch) {
            // Pi's public compact() keeps its native split-turn prompt and output
            // format. Only the already summarized history is supplied as context.
            const nativePrefix = await compact(
              {
                ...preparation,
                messagesToSummarize: [],
                previousSummary: historyText,
              },
              currentModel,
              undefined,
              undefined,
              event.customInstructions,
              event.signal,
              context.thinkingLevel,
              streamFn,
              undefined,
              options.retry,
              retryCallbacks,
            );
            summary = nativePrefix.summary;
            usage = combineUsage(usage, nativePrefix.usage);
            fileOperationsAlreadyAppended = true;
          } else {
            const prefix = await summarizeMessages({
              messages: turnPrefixMessages,
              customInstructions: [
                event.customInstructions,
                'Summarize only this earlier prefix of the current user-message span. Preserve the original request, progress made before the retained suffix, and context needed to continue. Do not infer anything from the later messages that remain in the session.',
              ]
                .filter(Boolean)
                .join('\n\n'),
              highTokens,
              contextWindow: currentModel.contextWindow,
              outputReserveTokens: currentModel.maxTokens,
              common: {
                ...common,
                customInstructions: undefined,
              },
            });
            summary =
              `${historyText}\n\n---\n\n` +
              `**Turn Context (split turn):**\n\n${prefix.summary}`;
            usage = combineUsage(usage, prefix.usage);
          }
        } else {
          summary = history.summary ?? '';
        }

        const { readFiles, modifiedFiles } = getFileLists(preparation.fileOps);
        if (!fileOperationsAlreadyAppended) {
          summary += formatFileOperationDetails(readFiles, modifiedFiles);
        }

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

function needsChunkedCompaction(input: {
  messages: readonly AgentMessage[];
  previousSummary?: string;
  customInstructions?: string;
  highTokens: number;
  contextWindow: number;
  outputReserveTokens: number;
}): boolean {
  if (input.messages.length === 0) return false;
  return (
    estimateMessagesTokens(input.messages) > input.highTokens ||
    !requestFitsHardLimit(input)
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

async function summarizeMessages(input: {
  messages: readonly AgentMessage[];
  initialSummary?: string;
  customInstructions?: string;
  highTokens: number;
  contextWindow: number;
  outputReserveTokens: number;
  common: {
    model: Parameters<typeof generateSummaryWithUsage>[1];
    signal: AbortSignal;
    customInstructions?: string;
    thinkingLevel?: Parameters<typeof generateSummaryWithUsage>[8];
    streamFn: Parameters<typeof generateSummaryWithUsage>[9];
    retry?: RetryPolicy;
    callbacks?: RetryCallbacks;
  };
}): Promise<SummaryResult> {
  const remaining = [...input.messages];
  let summary = input.initialSummary;
  let usage: Usage | undefined;

  while (remaining.length > 0) {
    const customInstructions =
      input.customInstructions ?? input.common.customInstructions;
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
    const chunk = selectNextMessageBatch(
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

    const result = await generateSummaryWithUsage(
      chunk,
      input.common.model,
      undefined,
      undefined,
      undefined,
      input.common.signal,
      input.customInstructions ?? input.common.customInstructions,
      summary,
      input.common.thinkingLevel,
      input.common.streamFn,
      undefined,
      input.common.retry,
      input.common.callbacks,
    );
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

function getFileLists(
  fileOps: SessionBeforeCompactEvent['preparation']['fileOps'],
): { readFiles: string[]; modifiedFiles: string[] } {
  const modified = new Set([...fileOps.edited, ...fileOps.written]);
  return {
    readFiles: [...fileOps.read]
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
