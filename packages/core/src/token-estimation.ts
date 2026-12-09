import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { normalizeContext, type Context, type Message, type Model } from '@earendil-works/pi-ai';
import { clampMaxTokensToContext } from '@earendil-works/pi-ai/api/simple-options';
import { calculateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import { getSystemMessageText } from '@earendil-works/pi-ai/utils/text';
import { encode } from 'gpt-tokenizer/encoding/o200k_base';

/** A provider-independent approximation, not provider usage. Treat special-token spellings as text. */
export function estimateTextTokens(text: string): number {
  return encode(text, { disallowedSpecial: new Set() }).length;
}

// Pi reserves 4,800 characters per image. Preserve its context-estimator reservation.
const IMAGE_TOKENS = Math.ceil(4_800 / 3.5);
const COMPACTION_IMAGE_TOKENS = 1_200;

function estimateContent(content: string | readonly { type: string; text?: string }[], imageTokens: number): number {
  if (typeof content === 'string') return estimateTextTokens(content);
  return content.reduce((sum, block) => sum + (block.type === 'text' ? estimateTextTokens(block.text ?? '') : block.type === 'image' ? imageTokens : 0), 0);
}

function jsonTokens(value: unknown): number {
  // Pi's context estimator uses these same placeholders for non-serializable values.
  let text: string;
  try { text = JSON.stringify(value) ?? 'undefined'; } catch { text = '[unserializable]'; }
  return estimateTextTokens(text);
}

/** Estimate the text and images of Pi messages without counting timestamps or usage as text. */
export function estimateAgentMessageTokens(message: AgentMessage, imageTokens = COMPACTION_IMAGE_TOKENS): number {
  switch (message.role) {
    case 'system':
      return estimateTextTokens(getSystemMessageText(message))
        + (message.toolsAdded?.length ? jsonTokens(message.toolsAdded) : 0)
        + (message.toolsRemoved?.length ? jsonTokens(message.toolsRemoved) : 0);
    case 'user':
    case 'toolResult':
    case 'custom':
      return estimateContent(message.content, imageTokens);
    case 'assistant':
      return message.content.reduce((sum, block) => sum + (block.type === 'text' ? estimateTextTokens(block.text)
        : block.type === 'thinking' ? estimateTextTokens(block.thinking)
          : estimateTextTokens(block.name) + jsonTokens(block.arguments)), 0);
    case 'bashExecution':
      return estimateTextTokens(message.command) + estimateTextTokens(message.output);
    case 'branchSummary':
    case 'compactionSummary':
      return estimateTextTokens(message.summary);
    default:
      return 0;
  }
}

/** Use Pi's latest valid usage anchor and estimate only the subsequent messages. */
export function estimateContextTokens(context: Context): number {
  const { messages } = normalizeContext(context);
  let latestPrefixTimestamp = Number.NEGATIVE_INFINITY;
  let anchor: { index: number; tokens: number } | undefined;
  messages.forEach((message, index) => {
    if (message.role === 'assistant' && message.timestamp >= latestPrefixTimestamp
      && message.stopReason !== 'aborted' && message.stopReason !== 'error') {
      const tokens = calculateContextTokens(message.usage);
      if (tokens > 0) anchor = { index, tokens };
    }
    latestPrefixTimestamp = Math.max(latestPrefixTimestamp, message.timestamp);
  });
  return (anchor?.tokens ?? 0) + messages.slice((anchor?.index ?? -1) + 1)
    .reduce((sum, message) => sum + estimateAgentMessageTokens(message, IMAGE_TOKENS), 0);
}

/** Apply Pi's existing context margin and clamp to our estimate, without changing the request context. */
export function clampEstimatedMaxTokens(model: Model<any>, estimatedInputTokens: number, requested: number): number {
  const usage = { input: estimatedInputTokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: estimatedInputTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const anchor: Message = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
    usage, stopReason: 'stop', timestamp: 0 };
  return clampMaxTokensToContext(model, normalizeContext({ messages: [anchor] }), requested);
}
