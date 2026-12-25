import { DEFAULT_JUDGE_MAX_TOKENS, validJudgeMaxTokens, validJudgeReasoning, type JudgeReasoning } from './judge.js';

export const JUDGE_CONFIG_MAX_BYTES = 16_384;
export interface JudgeConfiguration {
  provider: string;
  model: string;
  timeoutMs: number;
  maxTokens: number;
  reasoning?: JudgeReasoning;
}

/** Value-level validation shared by file, env-injected, and YAML-resolved judge settings. Invalid input defers. */
export function validateJudgeConfigurationValue(value: unknown): JudgeConfiguration | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { provider, model, timeoutMs = 15_000, maxTokens = DEFAULT_JUDGE_MAX_TOKENS, reasoning } = value as Record<string, unknown>;
  if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()
    || typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000 || !validJudgeMaxTokens(maxTokens) || !validJudgeReasoning(reasoning)) return undefined;
  return { provider, model, timeoutMs, maxTokens, ...(reasoning ? { reasoning } : {}) };
}

/** Shared by the worker and read-only diagnostics. Invalid input defers. */
export function parseJudgeConfiguration(source: string): JudgeConfiguration | undefined {
  try {
    return validateJudgeConfigurationValue(JSON.parse(source));
  } catch { return undefined; }
}
