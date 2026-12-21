import type { Context, Message, Model, SimpleStreamOptions, TextContent, ImageContent, ThinkingContent, ToolCall } from '@earendil-works/pi-ai';
import { thinkingBudgetForLevel } from '@earendil-works/pi-ai/api/simple-options';
import { DEFAULT_TOOL_RESULT_TRUNCATE_TOKENS, MIN_TOOL_RESULT_TRUNCATE_TOKENS } from '../../config/types.js';
import { clampEstimatedMaxTokens, estimateAgentMessageTokens, estimateContextTokens, estimateTextTokens } from '../../token-estimation.js';

export const OMISSION_MARKER = '\n[Content truncated for compaction; original remains in session history.]\n';
export const INPUT_OMISSION_NOTICE = 'Some source text was truncated before summarization. Original records remain in session history. Use available history read/extraction tools selectively; if recovery is difficult or unavailable, ask the operator. Missing text was not read by the summarizer.';

/** Body-free, actionable preparation failure, not a user abort or provider error. */
export class CompactionInputBudgetError extends Error {
  constructor(reason: 'tool-result-non-text' | 'fixed-or-small-messages' | 'unsupported-content' | 'insufficient-room') {
    super(`Compaction input budget exceeded (${reason}). Reduce fixed context or use a larger compaction model before retrying.`);
    this.name = 'CompactionInputBudgetError';
  }
}

function editableText(block: TextContent | ImageContent | ThinkingContent | ToolCall): block is TextContent {
  return block.type === 'text' && !block.textSignature;
}

function textSize(message: Message): number {
  if (message.role === 'system') return 0;
  if (typeof message.content === 'string') return estimateTextTokens(message.content);
  return message.content.reduce((sum, block) => sum + (editableText(block) ? estimateTextTokens(block.text) : 0), 0);
}

function boundary(text: string, end: number): number {
  return end > 0 && end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1]!) && /[\uDC00-\uDFFF]/u.test(text[end]!) ? end - 1 : end;
}

/** Keep both ends of text across blocks, without changing any non-text block. */
function textCopy(message: Message, characters: number): Message {
  if (message.role === 'system') return message;
  const blocks: (TextContent | ImageContent | ThinkingContent | ToolCall)[] = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content;
  const all = blocks.map(block => editableText(block) ? block.text : '').join('');
  const head = boundary(all, Math.ceil(characters / 2));
  const tail = boundary(all, all.length - Math.floor(characters / 2));
  let offset = 0;
  let marked = false;
  const content = blocks.flatMap<(typeof blocks)[number]>(block => {
    if (!editableText(block)) return [block];
    const start = offset; offset += block.text.length;
    const prefix = block.text.slice(0, Math.max(0, Math.min(block.text.length, head - start)));
    const suffix = block.text.slice(Math.max(0, Math.min(block.text.length, tail - start)));
    const intersects = start < tail && offset > head;
    const marker = intersects && !marked ? OMISSION_MARKER : '';
    if (marker) marked = true;
    const text = prefix + marker + suffix;
    return text ? [{ ...block, text }] : [];
  });
  return { ...message, content: typeof message.content === 'string' ? content.map(block => block.type === 'text' ? block.text : '').join('') : content } as Message;
}

function truncateText(message: Message, limit: number, measure: (message: Message) => number): Message {
  const empty = textCopy(message, 0);
  if (measure(empty) > limit) throw new CompactionInputBudgetError('unsupported-content');
  // Token counts need not be monotone in character length. Every accepted
  // candidate is measured; binary search need not find the longest possible one.
  let best = empty;
  let lo = 1;
  let hi = 0;
  if (message.role !== 'system') {
    const content = message.content;
    hi = (typeof content === 'string' ? content.length : content.reduce((sum, block) => sum + (editableText(block) ? block.text.length : 0), 0)) - 1;
  }
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = textCopy(message, mid);
    if (measure(candidate) <= limit) { best = candidate; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

/** Mode-independent preprocessing. Never alters the transcript or call metadata. */
export function prepareToolResults(context: Context, cap = DEFAULT_TOOL_RESULT_TRUNCATE_TOKENS): { context: Context; omitted: boolean } {
  if (!Number.isSafeInteger(cap) || cap < MIN_TOOL_RESULT_TRUNCATE_TOKENS) throw new Error(`toolResultTruncateTokens must be a safe integer >= ${MIN_TOOL_RESULT_TRUNCATE_TOKENS}`);
  let omitted = false;
  const messages = context.messages.map(message => {
    if (message.role !== 'toolResult' || estimateAgentMessageTokens(message) <= cap) return message;
    if (!textSize(message)) throw new CompactionInputBudgetError('tool-result-non-text');
    let result: Message;
    try { result = truncateText(message, cap, estimateAgentMessageTokens); }
    catch (error) { if (error instanceof CompactionInputBudgetError) throw new CompactionInputBudgetError('tool-result-non-text'); throw error; }
    omitted = true;
    return result;
  });
  return { context: { ...context, messages }, omitted };
}

/** Largest estimated input accepted by the existing SDK margin for this reserve. */
function inputCapacity(model: Model<any>, reserve: number): number {
  // SDK clamp floors at one even when no room exists. Probe at least two so
  // that floor cannot be mistaken for a feasible input/output budget.
  const required = Math.max(2, reserve);
  let lo = 0, hi = model.contextWindow, best = -1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (clampEstimatedMaxTokens(model, mid, required) >= required) { best = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

function truncateOversizedSource(input: {
  context: Context; model: Model<any>; options: SimpleStreamOptions; sourceEnd: number;
}): { context: Context; omitted: boolean } {
  const { context, model, options, sourceEnd } = input;
  // Preserve existing near-window output clamping. Only an input reaching the
  // window invokes the giant-message policy, not ordinary accumulated turns.
  if (!(model.contextWindow > 0) || estimateContextTokens(context) < model.contextWindow) return { context, omitted: false };
  const requested = Math.min(options.maxTokens ?? model.maxTokens, model.maxTokens);
  const thinking = model.api === 'anthropic-messages' && options.reasoning && !(model.compat && 'forceAdaptiveThinking' in model.compat && model.compat.forceAdaptiveThinking)
    ? (thinkingBudgetForLevel(options.reasoning, options.thinkingBudgets) ?? 0) : 0;
  const capacity = inputCapacity(model, Math.min(model.maxTokens, requested + thinking));
  const fixed = context.messages.filter((message, index) => index >= sourceEnd || message.role === 'system');
  const fixedTokens = estimateContextTokens({ messages: fixed });
  const conversationCapacity = capacity - fixedTokens;
  if (conversationCapacity <= 0) throw new CompactionInputBudgetError('insufficient-room');
  // A giant is one source message whose ordinary text alone exceeds the entire
  // conversation allowance. Many small messages are never selected or dropped.
  const giants = new Set(context.messages.flatMap((message, index) => index < sourceEnd && message.role !== 'system'
    && message.role !== 'toolResult' && textSize(message) > conversationCapacity ? [index] : []));
  if (!giants.size) throw new CompactionInputBudgetError('fixed-or-small-messages');
  const baseline = context.messages.map((message, index) => giants.has(index) ? textCopy(message, 0) : message);
  if (estimateContextTokens({ messages: baseline }) > capacity) throw new CompactionInputBudgetError('unsupported-content');
  let remaining = giants.size;
  const messages = [...baseline];
  for (const index of giants) {
    const room = capacity - estimateContextTokens({ messages }) + estimateAgentMessageTokens(messages[index]!);
    const own = estimateAgentMessageTokens(messages[index]!);
    const allowance = own + Math.floor((room - own) / remaining--);
    messages[index] = truncateText(context.messages[index]!, allowance, estimateAgentMessageTokens);
  }
  const result = { ...context, messages };
  if (estimateContextTokens(result) > capacity) throw new CompactionInputBudgetError('insufficient-room');
  return { context: result, omitted: true };
}

/** The single strategy-selection boundary: add a future chunked strategy here,
 * after shared tool-result preprocessing, not inside that preprocessing. */
export function prepareCompactionInput(input: {
  context: Context; model: Model<any>; options: SimpleStreamOptions; sourceEnd: number; toolResultTruncateTokens?: number;
}): { context: Context; omitted: boolean } {
  const tools = prepareToolResults(input.context, input.toolResultTruncateTokens);
  const selectedStrategy = truncateOversizedSource;
  const source = selectedStrategy({ ...input, context: tools.context });
  return { context: source.context, omitted: tools.omitted || source.omitted };
}
