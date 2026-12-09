import { describe, expect, it } from 'vitest';
import { encode } from 'gpt-tokenizer/encoding/o200k_base';
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import { clampMaxTokensToContext } from '@earendil-works/pi-ai/api/simple-options';
import { normalizeContext, type AssistantMessage } from '@earendil-works/pi-ai';
import { clampEstimatedMaxTokens, estimateAgentMessageTokens, estimateContextTokens, estimateTextTokens } from './token-estimation.js';

const usage = { input: 70, output: 10, cacheRead: 15, cacheWrite: 5, totalTokens: 100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (timestamp: number, stopReason: AssistantMessage['stopReason'] = 'stop'): AssistantMessage => ({
  role: 'assistant', content: [{ type: 'text', text: 'response' }], api: 'anthropic-messages', provider: 'fixture', model: 'fixture', usage, stopReason, timestamp,
});

describe('shared token estimates', () => {
  it.each(['', 'hello world', '日本語の文章です。', 'emoji 👩‍💻 and JSON \\"\\n', '<|endoftext|> <|fim_prefix|>'])('counts arbitrary text with the single encoding: %s', text => {
    expect(estimateTextTokens(text)).toBe(encode(text, { disallowedSpecial: new Set() }).length);
  });

  it('counts system sections, tool changes, calls, results and images but not metadata', () => {
    const system = { role: 'system' as const, content: '指示', sections: { extra: '追加' }, toolsAdded: [{ name: '道具', description: '説明', parameters: { type: 'object' as const, properties: {} } }], toolsRemoved: [{ name: '古い' }], timestamp: 0 };
    const call = { ...assistant(2), content: [{ type: 'toolCall' as const, id: 'id', name: '道具', arguments: { text: '日本語<|endoftext|>' } }] };
    const result = { role: 'toolResult' as const, toolCallId: 'id', toolName: '道具', content: [{ type: 'text' as const, text: '結果' }, { type: 'image' as const, data: 'ignored', mimeType: 'image/png' }], isError: false, timestamp: 3 };
    const expected = estimateTextTokens('指示\n\n追加') + estimateTextTokens(JSON.stringify(system.toolsAdded))
      + estimateTextTokens(JSON.stringify(system.toolsRemoved)) + estimateTextTokens('道具')
      + estimateTextTokens(JSON.stringify(call.content[0]!.arguments)) + estimateTextTokens('結果') + 1_200;
    expect(estimateAgentMessageTokens(system) + estimateAgentMessageTokens(call) + estimateAgentMessageTokens(result)).toBe(expected);
    expect(estimateAgentMessageTokens({ ...call, timestamp: 999, usage: { ...usage, totalTokens: 9999 } })).toBe(estimateAgentMessageTokens(call));
  });

  it('uses Pi usage as an anchor and counts trailing text with the shared tokenizer', () => {
    const context = { systemPrompt: 'system', messages: [
      { role: 'user' as const, content: 'earlier', timestamp: 1 }, assistant(2),
      { role: 'user' as const, content: '日本語の追加入力', timestamp: 3 },
    ] };
    expect(estimateContextTokens(context)).toBe(100 + estimateTextTokens('日本語の追加入力'));
    const noUsage = { ...context, messages: [context.messages[0]!, assistant(2, 'error'), context.messages[2]!] };
    expect(estimateContextTokens(noUsage)).toBe(estimateTextTokens('system') + estimateTextTokens('earlier') + estimateTextTokens('response') + estimateTextTokens('日本語の追加入力'));
    const invalidTimestamp = { ...context, messages: [{ role: 'user' as const, content: 'later', timestamp: 5 }, assistant(2)] };
    expect(estimateContextTokens(invalidTimestamp)).toBe(estimateTextTokens('system') + estimateTextTokens('later') + estimateTextTokens('response'));
  });

  it('reuses the Pi clamp and its margin with a synthetic usage anchor', () => {
    const model = { ...getBuiltinModel('anthropic', 'claude-sonnet-4-5'), contextWindow: 10_000 };
    const synthetic = normalizeContext({ messages: [{ ...assistant(0), usage: { ...usage, input: 5_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 5_000 } }] });
    expect(clampEstimatedMaxTokens(model, 5_000, 2_048)).toBe(clampMaxTokensToContext(model, synthetic, 2_048));
    expect(clampEstimatedMaxTokens(model, 5_000, 2_048)).toBe(904);
  });
});
