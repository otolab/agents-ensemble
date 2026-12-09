import type { Api, Model } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { aggregateCompactionProviderUsage, createCompactionProviderUsageObserver } from './provider-usage.js';

const model = (api: Api) => ({ api } as Model<Api>);

describe('compaction provider usage observer', () => {
  it('preserves provider zero and omits absent fields without inferring cache writes', () => {
    const observer = createCompactionProviderUsageObserver();
    observer.observe({ type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 8, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } }, secret: 'never retain' } }, model('openai-responses'));
    expect(observer.get()).toEqual({ inputSemantics: 'total', inputTokens: 100, outputTokens: 8, cacheReadTokens: 0, reasoningTokens: 0 });
    expect(observer.get()).not.toHaveProperty('cacheWriteTokens');
    expect(JSON.stringify(observer.get())).not.toContain('never retain');
    observer.observe({ type: 'response.completed', response: { usage: { input_tokens: 120, output_tokens: 4, input_tokens_details: { cache_write_tokens: 77 } } } }, model('openai-responses'));
    expect(observer.get()).toEqual({ inputSemantics: 'total', inputTokens: 120, outputTokens: 4, cacheWriteTokens: 77 });
  });

  it('combines Anthropic input and output events without assuming absent fields are zero', () => {
    const observer = createCompactionProviderUsageObserver();
    observer.observe({ type: 'message_start', message: { usage: { input_tokens: 19, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 } } }, model('anthropic-messages'));
    observer.observe({ type: 'message_delta', usage: { output_tokens: 5, output_tokens_details: { thinking_tokens: 2 } } }, model('anthropic-messages'));
    expect(observer.get()).toEqual({ inputSemantics: 'noncache', inputTokens: 19, outputTokens: 5, reasoningTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0 });
  });

  it('does not mistake Anthropic initial or partial output for a final count', () => {
    const observer = createCompactionProviderUsageObserver();
    observer.observe({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } }, model('anthropic-messages'));
    expect(observer.get()).not.toHaveProperty('outputTokens');
    observer.observe({ type: 'message_delta', delta: {}, usage: { output_tokens: 5 } }, model('anthropic-messages'));
    observer.observe({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }, model('anthropic-messages'));
    expect(observer.get()).not.toHaveProperty('outputTokens');
    observer.observe({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 0 } }, model('anthropic-messages'));
    expect(observer.get()?.outputTokens).toBe(0);
  });

  it('sums only reported usage and marks missing stages without double-counting cache', () => {
    const value = aggregateCompactionProviderUsage([
      { usage: { inputSemantics: 'total', inputTokens: 100, outputTokens: 2, cacheReadTokens: 80 } },
      { usage: { inputSemantics: 'total', inputTokens: 120, outputTokens: 3 } },
      {},
    ]);
    expect(value).toEqual({ inputSemantics: 'total', startedStages: 3, observedStages: 2, allStartedStagesReported: false, inputTokens: 220, outputTokens: 5 });
    expect(aggregateCompactionProviderUsage([{ usage: { inputSemantics: 'total' } }, { usage: { inputSemantics: 'noncache' } }])).toBeUndefined();
    expect(aggregateCompactionProviderUsage([{ streamInvoked: true, usage: { inputSemantics: 'total', outputTokens: 1 } }, { streamInvoked: false }])).toMatchObject({ startedStages: 1, observedStages: 1, allStartedStagesReported: true });
  });

  it('does not fabricate usage for unsupported adapters or invalid fields', () => {
    const observer = createCompactionProviderUsageObserver();
    observer.observe({ type: 'response.completed', response: { usage: { input_tokens: 1 } } }, model('openai-completions'));
    expect(observer.get()).toBeUndefined();
    observer.observe({ type: 'response.completed', response: { usage: { input_tokens: -1, output_tokens: 2.5, input_tokens_details: { cached_tokens: '0' } } } }, model('openai-responses'));
    expect(observer.get()).toEqual({ inputSemantics: 'total' });
  });
});
