// Test-only three-stage runner against the real SDK adapter and a guarded SSE stub.
// This is not the production extension and performs no network requests.
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeContext, type Context, type SimpleStreamOptions } from '@earendil-works/pi-ai';
import { streamSimple } from '@earendil-works/pi-ai/compat';
import { getBuiltinModel } from '@earendil-works/pi-ai/providers/all';
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate';
import { clampMaxTokensToContext } from '@earendil-works/pi-ai/api/simple-options';
import { runCompactionStateUpdate, type CompactionStageDiagnostic } from '../../src/pi-extensions/chunked-compaction/state-update.js';
import { estimateContextTokens as estimateSharedContextTokens } from '../../src/token-estimation.js';

afterEach(() => vi.unstubAllGlobals());
const model = getBuiltinModel('anthropic', 'claude-sonnet-4-5');
function fixtureSse(text: string, reportedOutput: number) {
  const events = [
    { type: 'message_start', message: { id: 'fixture', type: 'message', role: 'assistant', content: [], model: model.id, stop_reason: null, usage: { input_tokens: 100, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: reportedOutput } },
    { type: 'message_stop' },
  ];
  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}
function prefixAt(thresholdExcess: number): Context {
  const usage = model.contextWindow - 16_384 + thresholdExcess;
  // +7,400 can arise when an input 5,000 below threshold gets a 12,400-token response.
  const responseOutput = thresholdExcess === 7_400 ? 12_400 : 0;
  return normalizeContext({ messages: [
    { role: 'system', content: 'fixture system', toolsAdded: [{ name: 'fixture_lookup', description: 'A synthetic tool', parameters: { type: 'object', properties: {} } }], timestamp: 1 },
    // A real-sized synthetic prefix; usage is deliberately synthetic, not measured.
    { role: 'user', content: 'x'.repeat(Math.floor((usage - responseOutput) * 3.5) - 1_000), timestamp: 2 },
    { role: 'assistant', content: [{ type: 'text', text: responseOutput ? 'x'.repeat(responseOutput * 3.5) : 'prior synthetic response' }], api: model.api, provider: model.provider, model: model.id, stopReason: 'stop', timestamp: 3, usage: { input: usage - responseOutput, output: responseOutput, cacheRead: 0, cacheWrite: 0, totalTokens: usage, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
  ] });
}

type Body = { max_tokens: number; thinking?: { budget_tokens?: number }; system?: unknown; tools?: Array<{ name: string }>; messages?: unknown };
it.each([
  { name: 'threshold +1, short outputs', excess: 1, near: false },
  { name: 'threshold +1, near planned output', excess: 1, near: true },
  { name: 'threshold +7400, short outputs', excess: 7400, near: false },
  { name: 'threshold +7400, near planned output', excess: 7400, near: true },
])('$name recalculates the adapter ceiling on every actual stage input', async ({ excess, near }) => {
  const prefix = prefixAt(excess);
  const bodies: Body[] = [];
  const estimates: number[] = [];
  const contexts: Context[] = [];
  const diagnostics: CompactionStageDiagnostic[] = [];
  const markers = ['TOPIC_OUTPUT_SENTINEL', 'CONTINUATION_OUTPUT_SENTINEL', 'INSTRUCTION_OUTPUT_SENTINEL'];
  const reportedOutput = near ? 2_048 : 5;
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Body;
    bodies.push(body);
    // A guard for internally contradictory payloads, not a claim about upstream validation.
    if (body.thinking?.budget_tokens !== undefined && body.max_tokens <= body.thinking.budget_tokens) {
      return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'fixture budget guard' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    if (body.max_tokens < reportedOutput) throw new Error('fixture output exceeds requested total');
    const marker = markers[bodies.length - 1] ?? 'DIRECT_COMPARISON_SENTINEL';
    const text = near ? marker + 'x'.repeat(7_168 - marker.length) : marker;
    return new Response(fixtureSse(text, reportedOutput), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }));
  const options: SimpleStreamOptions = { apiKey: 'fixture-only', reasoning: 'high', maxRetries: 0, disableContinuation: true };
  const run = runCompactionStateUpdate({
    prefix, model, options, targetTokens: 11_000, scope: 'Synthetic scope: process work-unit entries fixture-a through fixture-b; preserve other work.',
    stageOptions: { topics: { maxTokens: 2_048 }, continuation: { maxTokens: 2_048 }, instructions: { maxTokens: 2_048 } },
    stream: (m, context, stageOptions) => {
      expect(stageOptions?.reasoning).toBe('high');
      expect(stageOptions?.maxTokens).toBe(2_048);
      expect(stageOptions?.thinkingBudgets).toBeUndefined();
      contexts.push(context);
      estimates.push(estimateContextTokens(context).tokens);
      return streamSimple(m, context, stageOptions);
    },
    onStage: item => diagnostics.push(item),
  });
  const result = await run;
  for (const marker of markers) expect(result.summary).toContain(marker);
  expect(bodies).toHaveLength(3);
  expect(diagnostics.map(item => item.outcome)).toEqual(['success', 'success', 'success']);
  expect(estimates[0]).toBeGreaterThan(model.contextWindow - 16_384 + excess);
  for (const [index, body] of bodies.entries()) {
    expect(body.system).toBeDefined();
    expect(body.tools?.some(tool => tool.name === 'fixture_lookup')).toBe(true);
    const messages = JSON.stringify(body.messages);
    expect(messages.length).toBeGreaterThan(600_000);
    expect(messages).toContain('Synthetic scope');
    expect(messages).not.toContain('TOPIC_OUTPUT_SENTINEL');
    expect(messages).not.toContain('CONTINUATION_OUTPUT_SENTINEL');
    expect(contexts[index]!.messages.slice(0, prefix.messages.length)).toEqual(prefix.messages);
    expect(body.max_tokens).toBeGreaterThan(0);
    const base = clampMaxTokensToContext(model, contexts[index]!, 2_048);
    const expanded = Math.min(base + 16_384, model.maxTokens);
    expect(body.max_tokens).toBe(clampMaxTokensToContext(model, contexts[index]!, expanded));
    expect(diagnostics[index]).toMatchObject({
      estimatedInputTokens: estimateSharedContextTokens(contexts[index]!),
      request: { capField: 'max_tokens', maxTokens: body.max_tokens, thinkingBudgetTokens: body.thinking!.budget_tokens },
      usage: { inputSemantics: 'noncache', inputTokens: 100, outputTokens: reportedOutput },
    });
  }
  expect(bodies.every(body => body.thinking!.budget_tokens! >= 1_024 && body.max_tokens > body.thinking!.budget_tokens!)).toBe(true);
  if (process.env.ISSUE_992_BUDGET_TRACE === '1') {
    console.log(JSON.stringify({ excess, near, stages: bodies.map((body, index) => ({ inputEstimate: estimates[index], sdkMaxTokens: 2_048, bodyMax: body.max_tokens, bodyThinking: body.thinking?.budget_tokens, answerRoomIfThinkingFull: body.max_tokens - body.thinking!.budget_tokens!, outcome: diagnostics[index]?.outcome })) }));
  }
  if (excess === 7_400 && near) {
    // Decision material only: neither a fork override nor an earlier trigger is implemented.
    await streamSimple(model, contexts[0]!, { ...options, maxTokens: 2_048, thinkingBudgets: { high: 1_024 } }).result();
    expect(bodies[3]).toMatchObject({ max_tokens: 3_072, thinking: { budget_tokens: 1_024 } });
    const earlierPrefix = prefixAt(-6_318);
    const earlierContext = normalizeContext({ messages: [...earlierPrefix.messages, contexts[0]!.messages.at(-1)!] });
    expect(estimateContextTokens(earlierContext).tokens).toBeLessThan(model.contextWindow - 4_096 - 16_384);
    await streamSimple(model, earlierContext, { ...options, maxTokens: 2_048 }).result();
    const base = clampMaxTokensToContext(model, earlierContext, 2_048);
    const expectedCap = clampMaxTokensToContext(model, earlierContext, Math.min(base + 16_384, model.maxTokens));
    expect(bodies[4]).toMatchObject({ max_tokens: expectedCap, thinking: { budget_tokens: 16_384 } });
    expect(bodies[4]!.max_tokens).toBeGreaterThan(16_384);
  }
});
