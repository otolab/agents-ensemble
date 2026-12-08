import { DEFAULT_JUDGE_MAX_TOKENS, validJudgeMaxTokens } from './judge.js';

export const JUDGE_CONFIG_MAX_BYTES = 16_384;
export interface JudgeConfiguration {
  provider: string;
  model: string;
  timeoutMs: number;
  maxTokens: number;
}

/** Shared by the worker and read-only diagnostics. Invalid input defers. */
export function parseJudgeConfiguration(source: string): JudgeConfiguration | undefined {
  try {
    const value: unknown = JSON.parse(source);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const { provider, model, timeoutMs = 15_000, maxTokens = DEFAULT_JUDGE_MAX_TOKENS } = value as Record<string, unknown>;
    if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()
      || typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000 || !validJudgeMaxTokens(maxTokens)) return undefined;
    return { provider, model, timeoutMs, maxTokens };
  } catch { return undefined; }
}
