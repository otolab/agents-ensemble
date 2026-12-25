// Adapter-boundary diagnostics tests. All provider HTTP is intercepted.
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeContext } from '@earendil-works/pi-ai';
import { streamSimple } from '@earendil-works/pi-ai/compat';
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import { createCompactionProviderUsageObserver } from '../../src/pi-extensions/chunked-compaction/provider-usage.js';

const context = normalizeContext({ messages: [{ role: 'user', content: 'synthetic', timestamp: 0 }] });
afterEach(() => vi.unstubAllGlobals());
function sse(events: object[]): string {
  return events.map(event => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}
function responseEvents(usage: object): string {
  const item = { id: 'item', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'synthetic answer', annotations: [] }] };
  return sse([
    { type: 'response.created', response: { id: 'response' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.output_text.delta', output_index: 0, delta: 'synthetic answer' },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'response', status: 'completed', output: [item], usage, secret: 'must not be retained' } },
  ]) + 'data: [DONE]\n\n';
}

it.each([
  ['missing', { cached_tokens: 0 }, undefined],
  ['explicit zero', { cached_tokens: 0, cache_write_tokens: 0 }, 0],
  ['provider value', { cached_tokens: 0, cache_write_tokens: 77 }, 77],
])('observes Responses cache write %s without confusing SDK-normalized usage', async (_label, details, expected) => {
  const fetch = vi.fn(async () => new Response(responseEvents({ input_tokens: 100, output_tokens: 5, total_tokens: 105, input_tokens_details: details, output_tokens_details: { reasoning_tokens: 0 } }), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetch);
  const observer = createCompactionProviderUsageObserver();
  const result = await streamSimple(getBuiltinModel('openai', 'gpt-5.1'), context, {
    apiKey: 'sk-fixture-only', maxTokens: 512, maxRetries: 0,
    onProviderStreamEvent: (event, model) => observer.observe(event, model),
  }).result();
  expect(result.stopReason).toBe('stop');
  expect(fetch).toHaveBeenCalledOnce();
  const usage = observer.get();
  expect(usage).toMatchObject({ inputSemantics: 'total', inputTokens: 100, outputTokens: 5, cacheReadTokens: 0, reasoningTokens: 0 });
  if (expected === undefined) expect(usage).not.toHaveProperty('cacheWriteTokens');
  else expect(usage?.cacheWriteTokens).toBe(expected);
  expect(result.usage.cacheWrite).toBe(expected ?? 0);
  expect(result.usage.input).toBe(100 - (expected ?? 0));
  expect(JSON.stringify(usage)).not.toContain('must not be retained');
});

it('observes Anthropic streaming input and output as noncache without manufacturing cache write', async () => {
  const events = [
    { type: 'message_start', message: { id: 'message', type: 'message', role: 'assistant', content: [], model: 'claude-sonnet-4-6', stop_reason: null, usage: { input_tokens: 19, output_tokens: 0, cache_read_input_tokens: 3 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'synthetic answer' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
  const fetch = vi.fn(async () => new Response(sse(events), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetch);
  const observer = createCompactionProviderUsageObserver();
  const result = await streamSimple(getBuiltinModel('anthropic', 'claude-sonnet-4-6'), context, {
    apiKey: 'fixture-only', maxTokens: 512, maxRetries: 0, disableContinuation: true,
    onProviderStreamEvent: (event, model) => observer.observe(event, model),
  }).result();
  expect(result.stopReason).toBe('stop');
  expect(fetch).toHaveBeenCalledOnce();
  expect(observer.get()).toEqual({ inputSemantics: 'noncache', inputTokens: 19, outputTokens: 5, cacheReadTokens: 3 });
  expect(result.usage.cacheWrite).toBe(0);
  expect(observer.get()).not.toHaveProperty('cacheWriteTokens');
});
