import type { PromptResult } from '../acp/types.js';
import type { ConductorTokenUsage } from '../conductor/conductor-agent.js';
import { estimateTokenUsageFromText } from './estimate-token-usage.js';
import { getDisplayUsageValidity, validateDisplayUsage, type DisplayUsageValidity } from './display-usage-validation.js';
import type {
  LlmTokenCounts,
  LlmUsageRecord,
  RecordedUsageGroup,
  SessionContextUtilization,
  SessionUsageAgentTotals,
  DisplayTokenCost,
  ModelTokenRates,
  SessionUsageCacheStats,
  SessionUsageCacheSummary,
  SessionUsageRound,
  SessionUsageSummary,
} from './types.js';

export interface SessionUsageTrackerOptions {
  /** SDK が limit を返さないため、指定時のみ利用率を算出する。 */
  contextLimitTokens?: number;
  /** Enable only when the selected backend exposes a reliable compaction counter. */
  trackCompactions?: boolean;
  /** Unit rates (USD per 1M tokens) for a reliably-known model id, if any. */
  modelCostRates?: (modelId: string) => ModelTokenRates | undefined;
}

export interface DisplayTokenTotals {
  inputTokens: number | null;
  outputTokens: number | null;
  cost?: DisplayTokenCost;
}

let roundCounter = 0;

export class SessionUsageTracker {
  private readonly rounds: SessionUsageRound[] = [];
  private readonly displayValidity = new WeakMap<SessionUsageRound, DisplayUsageValidity>();
  private readonly contextLimitTokens?: number;
  private readonly trackCompactions: boolean;
  private readonly modelCostRates?: (modelId: string) => ModelTokenRates | undefined;
  private conductorChargedCostUsd: number | null = null;
  private compactionCount = 0;

  constructor(options: SessionUsageTrackerOptions = {}) {
    this.contextLimitTokens = options.contextLimitTokens;
    this.trackCompactions = options.trackCompactions ?? false;
    this.modelCostRates = options.modelCostRates;
  }

  /** Replace (never add to) the conductor charged-cost snapshot. The backend
   * billing getter returns a session cumulative, so summing snapshots would
   * double count. */
  setConductorChargedCostSnapshot(amountUsd: number | null): void {
    this.conductorChargedCostUsd =
      amountUsd != null && Number.isFinite(amountUsd) && amountUsd >= 0 ? amountUsd : null;
  }

  recordContextCompaction(): void {
    if (this.trackCompactions) {
      this.compactionCount += 1;
    }
  }

  recordConductorRound(input: {
    runId: string;
    status: string;
    usage?: ConductorTokenUsage;
    modelId?: string;
    /** Backend-computed estimate fixed at round time (e.g. Pi per-message cost). */
    estimatedCostUsd?: number;
  }): SessionUsageRound {
    const usage = input.usage ? fromConductorTokenUsage(input.usage) : null;
    const round: SessionUsageRound = {
      roundId: nextRoundId(),
      agentKind: 'conductor',
      runId: input.runId,
      modelId: input.modelId,
      stopReason: input.status,
      usage,
      recordedAt: Date.now(),
    };
    if (
      input.modelId &&
      input.estimatedCostUsd != null &&
      Number.isFinite(input.estimatedCostUsd) &&
      input.estimatedCostUsd >= 0
    ) {
      round.estimatedCostUsd = input.estimatedCostUsd;
    }
    if (input.usage) this.displayValidity.set(round, displayValidityFor(input.usage));
    this.rounds.push(round);
    return round;
  }

  recordWorkerRound(input: {
    name: string;
    kind: string;
    source?: 'harness' | 'conductor';
    prompt: string;
    promptResult: PromptResult;
    /** Actual model only when reliably known (e.g. builtin Pi worker). */
    modelId?: string;
  }): SessionUsageRound {
    const usage =
      input.promptResult.usage != null
        ? fromAcpUsage(input.promptResult.usage)
        : estimateTokenUsageFromText({
            promptText: input.prompt,
            responseText: input.promptResult.responseText,
          });

    const round: SessionUsageRound = {
      roundId: nextRoundId(),
      agentKind: 'worker',
      agentName: input.name,
      workerKind: input.kind,
      source: input.source,
      ...(input.modelId ? { modelId: input.modelId } : {}),
      stopReason: input.promptResult.stopReason,
      usage,
      recordedAt: Date.now(),
    };
    if (input.promptResult.usage != null) {
      this.displayValidity.set(round, displayValidityFor(input.promptResult.usage));
    }
    const estimated = this.estimateWorkerRoundCost(round);
    if (estimated != null) Object.assign(round, estimated);
    this.rounds.push(round);
    return round;
  }

  getLatestRound(filter?: {
    agent?: 'conductor' | string;
  }): SessionUsageRound | null {
    if (!filter?.agent) {
      return this.rounds.at(-1) ?? null;
    }
    if (filter.agent === 'conductor') {
      return findLast(this.rounds, (round) => round.agentKind === 'conductor');
    }
    return findLast(
      this.rounds,
      (round) => round.agentKind === 'worker' && round.agentName === filter.agent,
    );
  }

  getSessionSummary(): SessionUsageSummary {
    const conductorRounds = this.rounds.filter((round) => round.agentKind === 'conductor');
    const workerNames = [
      ...new Set(
        this.rounds
          .filter((round) => round.agentKind === 'worker' && round.agentName)
          .map((round) => round.agentName!),
      ),
    ];

    const workers: Record<string, SessionUsageAgentTotals> = {};
    for (const name of workerNames) {
      workers[name] = summarizeAgent(
        this.rounds.filter(
          (round) => round.agentKind === 'worker' && round.agentName === name,
        ),
      );
    }

    const allWithUsage = this.rounds.filter((round) => round.usage != null);
    const cacheStats = this.buildCacheSummary(workerNames);

    return {
      tokenScope: 'recorded-usage-only',
      totals: {
        rounds: this.rounds.length,
        roundsWithUsage: allWithUsage.length,
        tokens: sumUsageRecords(allWithUsage.map((round) => round.usage!)),
      },
      byAgent: {
        conductor: summarizeAgent(conductorRounds),
        workers,
      },
      context: this.buildContextUtilization(),
      latestRound: this.getLatestRound(),
      ...(cacheStats ? { cacheStats } : {}),
      ...(this.trackCompactions ? { compactionCount: this.compactionCount } : {}),
    };
  }

  /** ACP-only worker totals for display in the current run. */
  getWorkerAcpTokenTotals(name: string): DisplayTokenTotals | null {
    return this.getDisplayTokenTotals((round) =>
      round.agentKind === 'worker' && round.agentName === name && round.usage?.source === 'acp');
  }

  /** SDK-only conductor totals for display in the current run. */
  getConductorSdkTokenTotals(): DisplayTokenTotals | null {
    return this.getDisplayTokenTotals((round) => round.agentKind === 'conductor' && round.usage?.source === 'sdk');
  }

  private estimateWorkerRoundCost(round: SessionUsageRound): { estimatedCostUsd: number; estimatedCostIgnoresTiers?: true } | null {
    const usage = round.usage;
    const modelId = round.modelId;
    if (!usage || !modelId || usage.source !== 'acp' || !this.modelCostRates) return null;
    const validity = this.displayValidity.get(round);
    if (!validity?.input || !validity?.output) return null;
    // Require the full basic breakdown; a missing bucket is unknown, not zero.
    if (usage.cacheReadTokens == null || usage.cacheWriteTokens == null) return null;
    // cacheWrite1h split is not reported through ACP, so a positive cache-write
    // bucket may be billed at a different (1h) rate. Estimate only when it is 0.
    if (usage.cacheWriteTokens > 0) return null;
    const rates = this.modelCostRates(modelId);
    if (!rates) return null;
    const values = [rates.input, rates.output, rates.cacheRead, rates.cacheWrite];
    if (!values.every((v) => Number.isFinite(v) && v >= 0)) return null;
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = usage;
    return {
      estimatedCostUsd: (
        inputTokens * rates.input +
        outputTokens * rates.output +
        cacheReadTokens * rates.cacheRead +
        cacheWriteTokens * rates.cacheWrite
      ) / 1_000_000,
      ...((rates.tiers?.length ?? 0) > 0 ? { estimatedCostIgnoresTiers: true as const } : {}),
    };
  }

  private getDisplayTokenTotals(filter: (round: SessionUsageRound) => boolean): DisplayTokenTotals | null {
    const rounds = this.rounds.filter(filter);
    if (rounds.length === 0) return null;
    let inputTokens = 0;
    let outputTokens = 0;
    let inputValid = true;
    let outputValid = true;
    for (const round of rounds) {
      const usage = round.usage!;
      const validity = this.displayValidity.get(round)!;
      inputValid &&= validity.input;
      outputValid &&= validity.output;
      if (validity.input) inputTokens += usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
      if (validity.output) outputTokens += usage.outputTokens;
    }
    const estimatedUsd =
      rounds.length > 0 && rounds.every((round) => round.estimatedCostUsd != null)
        ? rounds.reduce((sum, round) => sum + round.estimatedCostUsd!, 0)
        : null;
    const isConductor = rounds.some((round) => round.agentKind === 'conductor');
    const cost: DisplayTokenCost | undefined =
      isConductor && this.conductorChargedCostUsd != null
        ? { kind: 'charged', amountUsd: this.conductorChargedCostUsd }
        : estimatedUsd != null
          ? { kind: 'estimated', amountUsd: estimatedUsd, ...(rounds.some((round) => round.estimatedCostIgnoresTiers) ? { estimatedCostIgnoresTiers: true } : {}) }
          : undefined;
    return {
      inputTokens: inputValid && Number.isFinite(inputTokens) ? inputTokens : null,
      outputTokens: outputValid && Number.isFinite(outputTokens) ? outputTokens : null,
      ...(cost ? { cost } : {}),
    };
  }

  /** Copy the recorded rounds into source/model groups without retaining tracker references. */
  getRecordedUsageGroups(): RecordedUsageGroup[] {
    const groups = new Map<string, { group: Omit<RecordedUsageGroup, 'tokens'>; records: LlmUsageRecord[] }>();
    for (const round of this.rounds) {
      if (!round.usage) continue;
      const group: Omit<RecordedUsageGroup, 'tokens'> = {
        agentKind: round.agentKind,
        ...(round.agentName ? { agentName: round.agentName } : {}),
        ...(round.workerKind ? { workerKind: round.workerKind } : {}),
        ...(round.agentKind === 'conductor' && round.modelId ? { modelId: round.modelId } : {}),
        source: round.usage.source,
      };
      const key = JSON.stringify(group);
      const existing = groups.get(key);
      if (existing) existing.records.push(round.usage);
      else groups.set(key, { group, records: [round.usage] });
    }
    return [...groups.values()].map(({ group, records }) => ({
      ...group,
      tokens: sumUsageRecords(records)!,
    }));
  }

  private buildCacheSummary(
    workerNames: string[],
  ): SessionUsageCacheSummary | undefined {
    const totals = summarizeCacheStats(this.rounds);
    if (!totals) {
      return undefined;
    }

    return {
      totals,
      byAgent: {
        conductor: summarizeCacheStats(
          this.rounds.filter((round) => round.agentKind === 'conductor'),
        ),
        workers: Object.fromEntries(
          workerNames.map((name) => [
            name,
            summarizeCacheStats(
              this.rounds.filter(
                (round) =>
                  round.agentKind === 'worker' && round.agentName === name,
              ),
            ),
          ]),
        ),
      },
    };
  }

  private buildContextUtilization(): SessionContextUtilization {
    const usedInputTokens = sumInputTokens(this.rounds);
    if (this.contextLimitTokens == null || this.contextLimitTokens <= 0) {
      return {
        limit: null,
        usedInputTokens,
        percent: null,
        limitUnavailableReason:
          '@cursor/sdk 1.0.27 の RunResult / ModelListItem に context limit が無い。RunConductorSessionOptions.contextLimitTokens 未指定。',
      };
    }

    const percent = Math.min(
      100,
      Math.round((usedInputTokens / this.contextLimitTokens) * 100),
    );
    return {
      limit: this.contextLimitTokens,
      usedInputTokens,
      percent,
    };
  }
}

function displayValidityFor(usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }): DisplayUsageValidity {
  const raw = getDisplayUsageValidity(usage);
  const normalized = validateDisplayUsage({
    input: usage.inputTokens, output: usage.outputTokens,
    cacheRead: usage.cacheReadTokens, cacheWrite: usage.cacheWriteTokens,
  });
  return {
    input: normalized.input && (raw?.input ?? true),
    output: normalized.output && (raw?.output ?? true),
  };
}

function summarizeCacheStats(
  rounds: SessionUsageRound[],
): SessionUsageCacheStats | null {
  const withUsage = rounds.flatMap((round) =>
    round.usage ? [round.usage] : [],
  );
  const withCacheRead = withUsage.filter(
    (usage) => usage.cacheReadTokens != null,
  );
  const withCacheWrite = withUsage.filter(
    (usage) => usage.cacheWriteTokens != null,
  );
  if (withCacheRead.length === 0 && withCacheWrite.length === 0) {
    return null;
  }

  const cacheReadTokens =
    withCacheRead.length > 0
      ? withCacheRead.reduce((sum, usage) => sum + usage.cacheReadTokens!, 0)
      : undefined;
  const cacheWriteTokens =
    withCacheWrite.length > 0
      ? withCacheWrite.reduce((sum, usage) => sum + usage.cacheWriteTokens!, 0)
      : undefined;
  const cacheReadInputTokens = withCacheRead.reduce(
    (sum, usage) => sum + usage.inputTokens,
    0,
  );
  const cacheHitDenominator =
    cacheReadInputTokens + (cacheReadTokens ?? 0);

  return {
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(cacheReadTokens !== undefined && cacheHitDenominator > 0
      ? { cacheHitRate: cacheReadTokens / cacheHitDenominator }
      : {}),
  };
}

function nextRoundId(): string {
  roundCounter += 1;
  return `usage-round-${roundCounter}`;
}

function fromConductorTokenUsage(usage: ConductorTokenUsage): LlmUsageRecord {
  return {
    source: 'sdk',
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    reasoningTokens: usage.reasoningTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
  };
}

function fromAcpUsage(usage: NonNullable<PromptResult['usage']>): LlmUsageRecord {
  return {
    source: 'acp',
    ...(usage.piAcp ? { piAcp: { ...usage.piAcp } } : {}),
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens:
      usage.totalTokens ?? usage.inputTokens + usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
  };
}

function summarizeAgent(rounds: SessionUsageRound[]): SessionUsageAgentTotals {
  const withUsage = rounds.filter((round) => round.usage != null);
  return {
    rounds: rounds.length,
    roundsWithUsage: withUsage.length,
    tokens: sumUsageRecords(withUsage.map((round) => round.usage!)),
    estimated: withUsage.some((round) => round.usage?.source === 'estimated'),
  };
}

function sumUsageRecords(records: LlmUsageRecord[]): LlmTokenCounts | null {
  if (records.length === 0) {
    return null;
  }

  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let reasoningTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let hasReasoning = false;
  let hasCacheRead = false;
  let hasCacheWrite = false;

  for (const record of records) {
    inputTokens += record.inputTokens;
    outputTokens += record.outputTokens;
    totalTokens += record.totalTokens;
    if (record.reasoningTokens != null) {
      hasReasoning = true;
      reasoningTokens += record.reasoningTokens;
    }
    if (record.cacheReadTokens != null) {
      hasCacheRead = true;
      cacheReadTokens += record.cacheReadTokens;
    }
    if (record.cacheWriteTokens != null) {
      hasCacheWrite = true;
      cacheWriteTokens += record.cacheWriteTokens;
    }
  }

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(hasReasoning ? { reasoningTokens } : {}),
    ...(hasCacheRead ? { cacheReadTokens } : {}),
    ...(hasCacheWrite ? { cacheWriteTokens } : {}),
  };
}

function sumInputTokens(rounds: SessionUsageRound[]): number {
  return rounds.reduce((sum, round) => sum + (round.usage?.inputTokens ?? 0), 0);
}

function findLast<T>(items: T[], predicate: (item: T) => boolean): T | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index]!)) {
      return items[index]!;
    }
  }
  return null;
}

/** テスト用。 */
export function resetSessionUsageRoundCounter(): void {
  roundCounter = 0;
}
