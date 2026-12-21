import { describe, expect, it } from 'vitest';
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import type { Context, Message } from '@earendil-works/pi-ai';
import { estimateAgentMessageTokens, estimateContextTokens, estimateTextTokens } from '../../token-estimation.js';
import { CompactionInputBudgetError, OMISSION_MARKER, prepareCompactionInput, prepareToolResults } from './input-policy.js';

const model = { ...getBuiltinModel('anthropic', 'claude-sonnet-4-5'), contextWindow: 20_000 };
const user = (content: string): Message => ({ role: 'user', content, timestamp: 1 });
const result = (text: string): Message => ({ role: 'toolResult', toolCallId: 'real-call', toolName: 'real-tool', content: [{ type: 'text', text }], isError: false, timestamp: 1 });
function prepare(messages: Message[], sourceEnd = messages.length - 1) {
  return prepareCompactionInput({ context: { messages }, model, sourceEnd, options: { maxTokens: 1000 } });
}

describe('compaction input policy', () => {
  it('caps each tool result, including all text blocks and the marker, without mutating deep content', () => {
    const message = result('HEAD ' + '日本語🙂xyz '.repeat(3000) + ' TAIL');
    if (message.role !== 'toolResult') throw new Error();
    message.content.push({ type: 'text', text: 'SECOND ' + 'abc '.repeat(3000) + ' END' });
    const context: Context = { messages: [message, result('short')] };
    const original = structuredClone(context);
    const prepared = prepareToolResults(context);
    const shortened = prepared.context.messages[0]!;
    expect(prepared.omitted).toBe(true);
    expect(estimateAgentMessageTokens(shortened)).toBeLessThanOrEqual(2000);
    expect(JSON.stringify(shortened)).toContain('HEAD');
    expect(JSON.stringify(shortened)).toContain(' END');
    expect(JSON.stringify(shortened)).toContain(OMISSION_MARKER.trim());
    expect(prepared.context.messages[1]).toBe(context.messages[1]);
    expect(context).toEqual(original);
    expect(shortened).toMatchObject({ toolCallId: 'real-call', toolName: 'real-tool', isError: false });
    expect(JSON.stringify(shortened)).not.toMatch(/\\ud[89ab][0-9a-f]{2}|\\ud[c-f][0-9a-f]{2}/i);
  });

  it('keeps a result at the exact token boundary and truncates a one-token excess', () => {
    const message = result('hello '.repeat(100));
    const cap = estimateAgentMessageTokens(message);
    expect(prepareToolResults({ messages: [message] }, cap).omitted).toBe(false);
    const changed = prepareToolResults({ messages: [message] }, cap - 1);
    expect(changed.omitted).toBe(true);
    expect(estimateAgentMessageTokens(changed.context.messages[0]!)).toBeLessThanOrEqual(cap - 1);
  });

  it('preserves image blocks, budgets them, and refuses an unshortenable result', () => {
    const image = { type: 'image' as const, data: 'opaque', mimeType: 'image/png' };
    const message = result('text '.repeat(5000));
    if (message.role !== 'toolResult') throw new Error();
    message.content.push(image);
    const prepared = prepareToolResults({ messages: [message] });
    expect(estimateAgentMessageTokens(prepared.context.messages[0]!)).toBeLessThanOrEqual(2000);
    expect((prepared.context.messages[0] as typeof message).content).toContain(image);
    expect(() => prepareToolResults({ messages: [message] }, 100)).toThrow('tool-result-non-text');
    expect(() => prepareToolResults({ messages: [{ ...message, content: [image, image] }] })).toThrow('tool-result-non-text');
  });

  it.each([0, -1, 31, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid cap %s', cap => {
    expect(() => prepareToolResults({ messages: [] }, cap)).toThrow('safe integer >= 32');
  });
  it('can fit the minimum cap including the omission marker', () => {
    expect(estimateTextTokens(OMISSION_MARKER)).toBeLessThan(32);
    expect(estimateAgentMessageTokens(prepareToolResults({ messages: [result('x '.repeat(3000))] }, 32).context.messages[0]!)).toBeLessThanOrEqual(32);
  });

  it('shortens a single giant source text but not prompt or ordinary messages', () => {
    const messages = [user('ordinary'), user('HEAD ' + 'a b '.repeat(30_000) + ' TAIL'), user('stage instruction')];
    const original = structuredClone(messages);
    const prepared = prepare(messages);
    expect(prepared.omitted).toBe(true);
    expect(estimateContextTokens(prepared.context)).toBeLessThan(model.contextWindow - 1000);
    expect(prepared.context.messages[0]).toBe(messages[0]);
    expect(prepared.context.messages[2]).toBe(messages[2]);
    expect(JSON.stringify(prepared.context.messages[1])).toContain(OMISSION_MARKER.trim());
    expect(messages).toEqual(original);
  });

  it('preserves signed text and thinking blocks while shortening ordinary text', () => {
    const base = getBuiltinModel('anthropic', 'claude-sonnet-4-5');
    const signed = { type: 'text' as const, text: 'signed real text', textSignature: 'real-signature' };
    const thinking = { type: 'thinking' as const, thinking: 'real thought', thinkingSignature: 'real-thinking-signature' };
    const message: Message = { role: 'assistant', content: [signed, thinking, { type: 'text', text: 'a b '.repeat(30_000) }], api: base.api, provider: base.provider, model: base.id, stopReason: 'stop', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const original = structuredClone(message);
    const shortened = prepare([message, user('prompt')]).context.messages[0]!;
    expect(shortened.role === 'assistant' && shortened.content).toContain(signed);
    expect(shortened.role === 'assistant' && shortened.content).toContain(thinking);
    expect(message).toEqual(original);
  });

  it('accounts for thinking exactly once in the reserve without changing source signatures', () => {
    const context = { messages: [user('a b '.repeat(30_000)), user('prompt')] };
    const prepared = prepareCompactionInput({ context, model, sourceEnd: 1, options: { maxTokens: 1000, reasoning: 'high', thinkingBudgets: { high: 2000 } } });
    expect(estimateContextTokens(prepared.context)).toBeLessThanOrEqual(model.contextWindow - 4096 - 3000);
  });

  it('does not invoke giant policy below the window even when output is clamped', () => {
    const messages = [user('a b '.repeat(8000)), user('prompt')];
    expect(estimateContextTokens({ messages })).toBeLessThan(model.contextWindow);
    const prepared = prepare(messages);
    expect(prepared.omitted).toBe(false);
    expect(prepared.context.messages).toEqual(messages);
  });

  it('uses the whole message text, not individual blocks, to identify a giant', () => {
    const giant: Message = { role: 'user', content: [{ type: 'text', text: 'a b '.repeat(6000) }, { type: 'text', text: 'c d '.repeat(6000) }], timestamp: 1 };
    expect(prepare([giant, user('prompt')]).omitted).toBe(true);
    expect(() => prepare([user('a b '.repeat(6000)), user('c d '.repeat(6000)), user('prompt')])).toThrow('fixed-or-small-messages');
  });

  it('caps results individually, not their aggregate', () => {
    const messages = [result('x '.repeat(1500)), result('y '.repeat(1500))];
    expect(prepareToolResults({ messages }).omitted).toBe(false);
    expect(prepareToolResults({ messages }).context.messages).toEqual(messages);
  });

  it('does not mistake the SDK one-token clamp floor for available input room', () => {
    const context = { messages: [user('a b '.repeat(30000)), user('prompt')] };
    const prepared = prepareCompactionInput({ context, model, sourceEnd: 1, options: { maxTokens: 1 } });
    expect(estimateContextTokens(prepared.context)).toBeLessThanOrEqual(model.contextWindow - 4096 - 2);
  });

  it('selects the giant policy at the exact input-window boundary', () => {
    const context = { messages: [user('a b '.repeat(15000)), user('prompt')] };
    const count = estimateContextTokens(context);
    const at = { ...model, contextWindow: count };
    expect(prepareCompactionInput({ context, model: at, sourceEnd: 1, options: { maxTokens: 1000 } }).omitted).toBe(true);
    expect(prepareCompactionInput({ context, model: { ...at, contextWindow: count + 1 }, sourceEnd: 1, options: { maxTokens: 1000 } }).omitted).toBe(false);
  });

  it('stops rather than thinning many small messages', () => {
    const messages = [...Array.from({ length: 100 }, () => user('small '.repeat(300))), user('prompt')];
    expect(() => prepare(messages)).toThrow('fixed-or-small-messages');
  });

  it('never edits tool arguments, thinking signatures, or the fixed prompt to manufacture room', () => {
    const base = getBuiltinModel('anthropic', 'claude-sonnet-4-5');
    const call: Message = { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'tool', arguments: { real: 'a b '.repeat(30_000) } }], api: base.api, provider: base.provider, model: base.id, stopReason: 'toolUse', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const original = structuredClone(call);
    expect(() => prepare([call, user('prompt')])).toThrow(CompactionInputBudgetError);
    expect(call).toEqual(original);
    expect(() => prepare([user('small'), user('a b '.repeat(30_000))])).toThrow('insufficient-room');
  });
});
