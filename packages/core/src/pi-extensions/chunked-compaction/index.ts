import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { RetryCallbacks, RetryPolicy, Usage } from '@earendil-works/pi-ai';
import {
  compact,
  convertToLlm,
  generateSummaryWithUsage,
  serializeConversation,
  type ExtensionFactory,
  type SessionBeforeCompactEvent,
} from '@earendil-works/pi-coding-agent';
import type { ConductorRetryEvent } from '../../conductor/conductor-agent.js';

export const DEFAULT_CHUNKED_COMPACTION_TOKENS = 32_000;

const SUMMARIZATION_PROMPT_RESERVE_TOKENS = 4_096;

export interface ChunkedCompactionFailureState {
  errorMessage?: string;
}

export interface ChunkedCompactionOptions {
  /** Omit or set true to keep Pi's automatic/manual compaction enabled. */
  enabled?: boolean;
  /** Maximum estimated conversation tokens in each summary request. */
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
      const messagesTokenEstimate =
        estimateMessagesTokens(messagesToSummarize) +
        estimateMessagesTokens(turnPrefixMessages);

      if (options.enabled === false || messagesTokenEstimate === 0) {
        return undefined;
      }

      const currentModel = context.model;
      if (!currentModel) return undefined;

      const availableTokens =
        currentModel.contextWindow -
        currentModel.maxTokens -
        SUMMARIZATION_PROMPT_RESERVE_TOKENS;
      if (availableTokens <= 0) return undefined;

      const chunkBudget = Math.min(
        options.chunkTokens ?? DEFAULT_CHUNKED_COMPACTION_TOKENS,
        availableTokens,
      );
      if (messagesTokenEstimate <= chunkBudget) return undefined;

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
          chunkBudget,
          common,
        });
        const historyText = history.summary ?? 'No prior history.';

        let summary: string;
        let usage = history.usage;
        let fileOperationsAlreadyAppended = false;

        if (turnPrefixMessages.length > 0) {
          const prefixTokenEstimate = estimateMessagesTokens(turnPrefixMessages);
          if (prefixTokenEstimate <= chunkBudget) {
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
              chunkBudget,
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
  return messages.reduce(
    (total, message) => total + estimateMessageTokens(message),
    0,
  );
}

export function splitMessagesIntoChunks(
  messages: readonly AgentMessage[],
  tokenBudget: number,
): AgentMessage[][] {
  if (!Number.isFinite(tokenBudget) || tokenBudget <= 0) {
    throw new Error('Chunked compaction token budget must be positive.');
  }

  const turns = groupMessagesIntoTurns(messages);
  const chunks: AgentMessage[][] = [];
  let current: AgentMessage[] = [];
  let currentTokens = 0;

  const flush = () => {
    if (current.length > 0) chunks.push(current);
    current = [];
    currentTokens = 0;
  };

  for (const turn of turns) {
    const turnTokens = turn.reduce(
      (total, message) => total + estimateMessageTokens(message),
      0,
    );
    if (turnTokens <= tokenBudget) {
      if (current.length > 0 && currentTokens + turnTokens > tokenBudget) {
        flush();
      }
      current.push(...turn);
      currentTokens += turnTokens;
      continue;
    }

    flush();
    for (const unit of groupToolCallResults(turn)) {
      const unitTokens = unit.reduce(
        (total, message) => total + estimateMessageTokens(message),
        0,
      );
      if (current.length > 0 && currentTokens + unitTokens > tokenBudget) {
        flush();
      }
      current.push(...unit);
      currentTokens += unitTokens;
      if (currentTokens >= tokenBudget) flush();
    }
    flush();
  }
  flush();
  return chunks;
}

function estimateMessageTokens(message: AgentMessage): number {
  return estimateSerializedTokens(
    serializeConversation(convertToLlm([message])),
  );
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

async function summarizeMessages(input: {
  messages: readonly AgentMessage[];
  initialSummary?: string;
  customInstructions?: string;
  chunkBudget: number;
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
    const summaryTokens = summary ? estimateTextTokens(summary) : 0;
    const effectiveBudget = input.chunkBudget - summaryTokens;
    if (effectiveBudget <= 0) {
      throw new Error(
        'Previous compaction summary leaves no room for another summary chunk.',
      );
    }
    const [chunk] = splitMessagesIntoChunks(remaining, effectiveBudget);
    if (!chunk || chunk.length === 0) {
      throw new Error('Could not form a compaction summary chunk.');
    }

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

function estimateTextTokens(value: string): number {
  return estimateSerializedTokens(value);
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
