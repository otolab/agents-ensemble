import type { Model, Api } from '@earendil-works/pi-ai';

/** Provider fields, not Pi's zero-filled normalized usage or a billing estimate. */
export interface CompactionProviderUsage {
  inputSemantics: 'total' | 'noncache';
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** Sum only observed fields; completeness explicitly distinguishes partial runs. */
export function aggregateCompactionProviderUsage(stages: readonly { usage?: CompactionProviderUsage; streamInvoked?: boolean }[]): (CompactionProviderUsage & { startedStages: number; observedStages: number; allStartedStagesReported: boolean }) | undefined {
  const started = stages.filter(stage => stage.streamInvoked !== false);
  const observed = started.flatMap(stage => stage.usage ? [stage.usage] : []);
  if (!observed.length || observed.some(item => item.inputSemantics !== observed[0]!.inputSemantics)) return undefined;
  const result: CompactionProviderUsage & { startedStages: number; observedStages: number; allStartedStagesReported: boolean } = {
    inputSemantics: observed[0]!.inputSemantics, startedStages: started.length, observedStages: observed.length, allStartedStagesReported: observed.length === started.length,
  };
  for (const key of ['inputTokens', 'outputTokens', 'reasoningTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const) {
    if (observed.every(item => item[key] !== undefined)) result[key] = observed.reduce((total, item) => total + item[key]!, 0);
  }
  return result;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function set(target: CompactionProviderUsage, key: keyof Omit<CompactionProviderUsage, 'inputSemantics'>, value: unknown): void {
  const n = count(value);
  if (n !== undefined) target[key] = n;
}

/**
 * Read only numeric usage fields from adapters with a known raw stream format.
 * No raw event, payload, error text, headers or authentication data is retained.
 * Missing fields remain missing, including providers that do not expose events.
 */
export function createCompactionProviderUsageObserver(): {
  observe: (event: unknown, model: Model<Api>) => void;
  get: () => CompactionProviderUsage | undefined;
} {
  let usage: CompactionProviderUsage | undefined;
  return {
    observe(event, model) {
      const raw = record(event);
      if (!raw) return;
      if (model.api === 'openai-responses' || model.api === 'azure-openai-responses') {
        if (raw.type !== 'response.completed' && raw.type !== 'response.incomplete' && raw.type !== 'response.failed') return;
        const data = record(record(raw.response)?.usage);
        if (!data) return;
        const next: CompactionProviderUsage = { inputSemantics: 'total' };
        set(next, 'inputTokens', data.input_tokens);
        set(next, 'outputTokens', data.output_tokens);
        const input = record(data.input_tokens_details);
        const output = record(data.output_tokens_details);
        set(next, 'cacheReadTokens', input?.cached_tokens);
        set(next, 'cacheWriteTokens', input?.cache_write_tokens);
        set(next, 'reasoningTokens', output?.reasoning_tokens);
        usage = next;
      } else if (model.api === 'anthropic-messages') {
        const data = raw.type === 'message_start' ? record(record(raw.message)?.usage)
          : raw.type === 'message_delta' ? record(raw.usage) : undefined;
        if (!data) {
          if (raw.type === 'message_delta' && record(raw.delta)?.stop_reason && usage) delete usage.outputTokens;
          return;
        }
        const next = usage ?? { inputSemantics: 'noncache' as const };
        set(next, 'inputTokens', data.input_tokens);
        // message_start output is an initial count, not a completed output.
        if (raw.type === 'message_delta') {
          set(next, 'outputTokens', data.output_tokens);
          set(next, 'reasoningTokens', record(data.output_tokens_details)?.thinking_tokens);
          const delta = record(raw.delta);
          if (delta?.stop_reason && count(data.output_tokens) === undefined) delete next.outputTokens;
        }
        set(next, 'cacheReadTokens', data.cache_read_input_tokens);
        set(next, 'cacheWriteTokens', data.cache_creation_input_tokens);
        usage = next;
      }
    },
    get() { return usage ? { ...usage } : undefined; },
  };
}
