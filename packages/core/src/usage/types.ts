import type { ConductorUsageCost } from '../conductor/conductor-agent.js';
import type { PiAcpUsageMetadata } from '../acp/types.js';

/** Token counts for one LLM round or an aggregate. */
export interface LlmTokenCounts {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export type LlmUsageSource = 'sdk' | 'acp' | 'estimated';

export interface LlmUsageRecord extends LlmTokenCounts {
  source: LlmUsageSource;
  /** Pi ACP partial-message report, if supplied; absence is not completeness. */
  piAcp?: PiAcpUsageMetadata;
}

export type SessionUsageAgentKind = 'conductor' | 'worker';

export interface ModelTokenRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Present when pricing is tiered; base-rate estimates must disclose it. */
  tiers?: readonly unknown[];
}

/** Display-only cost for the TUI row. Never part of `sessionUsage.cost`. */
export type DisplayTokenCost =
  | { kind: 'estimated'; amountUsd: number; estimatedCostIgnoresTiers?: true }
  | { kind: 'charged'; amountUsd: number };

export interface SessionUsageRound {
  roundId: string;
  agentKind: SessionUsageAgentKind;
  /** worker 名。conductor のときは省略。 */
  agentName?: string;
  workerKind?: string;
  source?: 'harness' | 'conductor';
  runId?: string;
  modelId?: string;
  /** Round-fixed estimated cost in USD from the model's unit rates, when computable. */
  estimatedCostUsd?: number;
  /** The worker estimate uses base rates without applying tier pricing. */
  estimatedCostIgnoresTiers?: true;
  stopReason?: string;
  usage: LlmUsageRecord | null;
  recordedAt: number;
}

export interface SessionUsageAgentTotals {
  rounds: number;
  roundsWithUsage: number;
  tokens: LlmTokenCounts | null;
  /** Whether any included usage was estimated. */
  estimated?: boolean;
}

/** A group of recorded token counts with the source and reported conductor model preserved. */
export interface RecordedUsageGroup {
  agentKind: SessionUsageAgentKind;
  agentName?: string;
  workerKind?: string;
  modelId?: string;
  source: LlmUsageSource;
  tokens: LlmTokenCounts;
}

export interface SessionUsageCacheStats {
  /** Input-token cache hits divided by input tokens plus cache hits (0–1). */
  cacheHitRate?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface SessionUsageCacheSummary {
  totals: SessionUsageCacheStats;
  byAgent: {
    conductor: SessionUsageCacheStats | null;
    workers: Record<string, SessionUsageCacheStats | null>;
  };
}

export interface SessionContextUtilization {
  limit: number | null;
  /** limit 算出に使った累計 input tokens。limit 不明時も参考値として返す。 */
  usedInputTokens: number;
  percent: number | null;
  limitUnavailableReason?: string;
}

/** Reported conductor billing only; worker charges are not included. */
export interface SessionUsageCost extends ConductorUsageCost {
  /** Present on runtime-enriched summaries; optional for source compatibility. */
  scope?: 'conductor-only';
}

export type SessionUsageTokenScope = 'recorded-usage-only';

export interface SessionUsageSummary {
  /**
   * Totals include recorded usage only; failed rounds without usage are absent.
   * Runtime tracker summaries always set this field.
   */
  tokenScope?: SessionUsageTokenScope;
  totals: {
    rounds: number;
    roundsWithUsage: number;
    tokens: LlmTokenCounts | null;
  };
  byAgent: {
    conductor: SessionUsageAgentTotals;
    workers: Record<string, SessionUsageAgentTotals>;
  };
  context: SessionContextUtilization;
  latestRound: SessionUsageRound | null;
  /** Cache-derived metrics. Omitted when no round reported cache counters. */
  cacheStats?: SessionUsageCacheSummary;
  /** Successful context compactions, when the selected backend has a reliable counter. */
  compactionCount?: number;
  /** Conductor の請求記録（worker 分を含まない。推定値・未取得時は省略）。 */
  cost?: SessionUsageCost;
}
