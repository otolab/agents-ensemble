import { describe, expect, it, beforeEach } from 'vitest';
import {
  resetSessionUsageRoundCounter,
  SessionUsageTracker,
} from './session-usage-tracker.js';

describe('SessionUsageTracker', () => {
  beforeEach(() => {
    resetSessionUsageRoundCounter();
  });

  it('aggregates conductor SDK usage and worker estimated usage', () => {
    const tracker = new SessionUsageTracker({ contextLimitTokens: 1000 });

    tracker.recordConductorRound({
      runId: 'run-1',
      status: 'finished',
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 150,
      },
      modelId: 'composer-2.5',
    });

    tracker.recordWorkerRound({
      name: 'implementer',
      kind: 'implementer',
      source: 'harness',
      prompt: 'hello world',
      promptResult: {
        stopReason: 'end_turn',
        responseText: 'ok',
      },
    });

    const summary = tracker.getSessionSummary();

    expect(summary.tokenScope).toBe('recorded-usage-only');
    expect(summary.totals.rounds).toBe(2);
    expect(summary.totals.roundsWithUsage).toBe(2);
    expect(summary.totals.tokens).toMatchObject({
      inputTokens: 103,
      outputTokens: 51,
    });
    expect(summary.byAgent.conductor.rounds).toBe(1);
    expect(summary.byAgent.workers.implementer?.rounds).toBe(1);
    expect(summary.byAgent.workers.implementer?.tokens?.inputTokens).toBeGreaterThan(0);
    expect(summary.context).toMatchObject({
      limit: 1000,
      usedInputTokens: 103,
      percent: 10,
    });
  });

  it('freezes grouped source and reported model alongside the token summary', () => {
    const tracker = new SessionUsageTracker();
    tracker.recordConductorRound({ runId: 'one', status: 'finished', modelId: 'a', usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } });
    tracker.recordConductorRound({ runId: 'two', status: 'finished', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } });
    tracker.recordWorkerRound({ name: 'worker', kind: 'reviewer', prompt: 'hello', promptResult: { stopReason: 'end_turn', responseText: 'ok' } });
    tracker.recordWorkerRound({ name: 'worker', kind: 'reviewer', prompt: 'ignored', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } });
    const summary = tracker.getSessionSummary();
    const groups = tracker.getRecordedUsageGroups();
    const before = structuredClone(groups);
    tracker.recordConductorRound({ runId: 'late', status: 'finished', modelId: 'b', usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200 } });
    tracker.recordWorkerRound({ name: 'worker', kind: 'reviewer', prompt: 'late', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 20, totalTokens: 40 } } });
    expect(groups).toEqual(before);
    expect(groups.filter((group) => group.agentKind === 'conductor')).toMatchObject([{ modelId: 'a', tokens: { inputTokens: 2 } }, { tokens: { inputTokens: 4 } }]);
    expect(groups[1]).not.toHaveProperty('modelId');
    expect(groups.filter((group) => group.agentKind === 'worker').map((group) => group.source)).toEqual(['estimated', 'acp']);
    expect(summary.byAgent.workers.worker?.estimated).toBe(true);
    expect(summary.byAgent.conductor.tokens?.inputTokens).toBe(6);
  });

  it('projects only recorded ACP totals by worker and preserves unknown counters', () => {
    const tracker = new SessionUsageTracker();
    const record = (name: string, usage?: { inputTokens: number; outputTokens: number }, kind = 'implementer') =>
      tracker.recordWorkerRound({ name, kind, prompt: 'estimated input', promptResult: { stopReason: 'end_turn', responseText: 'estimated output', ...(usage ? { usage } : {}) } });
    expect(tracker.getWorkerAcpTokenTotals('a')).toBeNull();
    record('a');
    expect(tracker.getWorkerAcpTokenTotals('a')).toBeNull();
    record('a', { inputTokens: 0, outputTokens: 0 });
    record('b', { inputTokens: 500, outputTokens: 30 });
    record('a', { inputTokens: 12000, outputTokens: 20 }, 'new-kind');
    record('a');
    expect(tracker.getWorkerAcpTokenTotals('a')).toEqual({ inputTokens: 12000, outputTokens: 20 });
    expect(tracker.getWorkerAcpTokenTotals('b')).toEqual({ inputTokens: 500, outputTokens: 30 });
    record('a', { inputTokens: 1, outputTokens: undefined as unknown as number });
    record('a', { inputTokens: 2, outputTokens: 50 });
    expect(tracker.getWorkerAcpTokenTotals('a')).toEqual({ inputTokens: 12003, outputTokens: null });
    record('b', { inputTokens: null as unknown as number, outputTokens: 0 });
    expect(tracker.getWorkerAcpTokenTotals('b')).toEqual({ inputTokens: null, outputTokens: 30 });
  });

  it('sums reported cache buckets for SDK and ACP without estimated rounds', () => {
    const tracker = new SessionUsageTracker();
    tracker.recordConductorRound({ runId: '1', status: 'finished', usage: { inputTokens: 12, outputTokens: 2, totalTokens: 14, cacheReadTokens: 68, cacheWriteTokens: 23 } });
    tracker.recordConductorRound({ runId: '2', status: 'error', usage: { inputTokens: 1, outputTokens: 3, totalTokens: 4 } });
    tracker.recordConductorRound({ runId: '3', status: 'finished' });
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: 'estimated', promptResult: { stopReason: 'end_turn', responseText: 'estimated' } });
    expect(tracker.getWorkerAcpTokenTotals('a')).toBeNull();
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 0, cacheReadTokens: 5 } } });
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 4, cacheWriteTokens: 6 } } });
    expect(tracker.getConductorSdkTokenTotals()).toEqual({ inputTokens: 104, outputTokens: 5 });
    expect(tracker.getWorkerAcpTokenTotals('a')).toEqual({ inputTokens: 16, outputTokens: 4 });
    expect(tracker.getSessionSummary().byAgent.conductor.tokens).toMatchObject({ inputTokens: 13, outputTokens: 5, cacheReadTokens: 68, cacheWriteTokens: 23 });
  });

  it.each([null, 'bad', -1, NaN, Infinity])('keeps invalid cache input unknown after later valid rounds: %s', (bad) => {
    const tracker = new SessionUsageTracker();
    const usage = { inputTokens: 2, outputTokens: 3, totalTokens: 5, cacheReadTokens: bad as number };
    tracker.recordConductorRound({ runId: '1', status: 'finished', usage });
    tracker.recordConductorRound({ runId: '2', status: 'finished', usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } });
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: { stopReason: 'end_turn', usage } });
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 1 } } });
    expect(tracker.getConductorSdkTokenTotals()).toEqual({ inputTokens: null, outputTokens: 4 });
    expect(tracker.getWorkerAcpTokenTotals('a')).toEqual({ inputTokens: null, outputTokens: 4 });
  });

  it.each([undefined, null, 'bad', -1, NaN, Infinity])('keeps missing or invalid required input unknown: %s', (bad) => {
    const tracker = new SessionUsageTracker();
    const usage = { inputTokens: bad as number, outputTokens: 1, totalTokens: 1 };
    tracker.recordConductorRound({ runId: '1', status: 'finished', usage });
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: { stopReason: 'end_turn', usage } });
    expect(tracker.getConductorSdkTokenTotals()).toEqual({ inputTokens: null, outputTokens: 1 });
    expect(tracker.getWorkerAcpTokenTotals('a')).toEqual({ inputTokens: null, outputTokens: 1 });
  });

  it.each([undefined, null, 'bad', -1, NaN, Infinity])('keeps missing or invalid required output unknown: %s', (bad) => {
    const tracker = new SessionUsageTracker();
    const usage = { inputTokens: 1, outputTokens: bad as number, totalTokens: 1 };
    tracker.recordConductorRound({ runId: '1', status: 'finished', usage });
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: { stopReason: 'end_turn', usage } });
    expect(tracker.getConductorSdkTokenTotals()).toEqual({ inputTokens: 1, outputTokens: null });
    expect(tracker.getWorkerAcpTokenTotals('a')).toEqual({ inputTokens: 1, outputTokens: null });
  });

  it('rejects overflow of either display total', () => {
    const tracker = new SessionUsageTracker();
    for (let i = 0; i < 2; i++) tracker.recordConductorRound({ runId: String(i), status: 'finished', usage: { inputTokens: Number.MAX_VALUE, outputTokens: Number.MAX_VALUE, totalTokens: 0 } });
    expect(tracker.getConductorSdkTokenTotals()).toEqual({ inputTokens: null, outputTokens: null });
  });

  it('prefers ACP usage when worker prompt reports it', () => {
    const tracker = new SessionUsageTracker();

    tracker.recordWorkerRound({
      name: 'reviewer',
      kind: 'reviewer',
      prompt: 'ignored for usage',
      promptResult: {
        stopReason: 'end_turn',
        usage: {
          inputTokens: 20,
          outputTokens: 10,
          totalTokens: 30,
        },
      },
    });

    const latest = tracker.getLatestRound({ agent: 'reviewer' });
    expect(latest?.usage).toMatchObject({
      source: 'acp',
      inputTokens: 20,
      outputTokens: 10,
    });
  });

  it('keeps optional Pi partial metadata in the in-memory record and JSON roundtrip without affecting totals', () => {
    const tracker = new SessionUsageTracker();
    const metadata = { usageComplete: false as const, measuredMessages: 1, unmeasuredMessages: 2 };
    const partial = tracker.recordWorkerRound({
      name: 'partial', kind: 'implementer', prompt: 'task',
      promptResult: { stopReason: 'end_turn', usage: {
        inputTokens: 65, outputTokens: 10, totalTokens: 90, cacheReadTokens: 12,
        piAcp: metadata,
      } },
    });
    expect(partial.usage?.piAcp).toEqual(metadata);
    expect(partial.usage?.piAcp).not.toBe(metadata);
    expect(JSON.parse(JSON.stringify(partial)).usage).toEqual({
      source: 'acp', inputTokens: 65, outputTokens: 10, totalTokens: 90,
      cacheReadTokens: 12, piAcp: metadata,
    });
    const legacy = tracker.recordWorkerRound({
      name: 'legacy', kind: 'implementer', prompt: 'task',
      promptResult: { stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 3 } },
    });
    expect(JSON.parse(JSON.stringify(legacy)).usage).toEqual({
      source: 'acp', inputTokens: 2, outputTokens: 3, totalTokens: 5,
    });
    expect(tracker.getLatestRound({ agent: 'partial' })?.usage?.piAcp).toEqual(metadata);
    expect(tracker.getSessionSummary().totals.tokens).toEqual({
      inputTokens: 67, outputTokens: 13, totalTokens: 95, cacheReadTokens: 12,
    });
    expect(tracker.getSessionSummary().latestRound?.usage).not.toHaveProperty('piAcp');
  });

  it('does not attach Pi metadata to estimated usage', () => {
    const tracker = new SessionUsageTracker();
    const round = tracker.recordWorkerRound({
      name: 'worker', kind: 'implementer', prompt: 'hello world',
      promptResult: { stopReason: 'end_turn', responseText: 'ok' },
    });
    expect(round.usage).toMatchObject({ source: 'estimated', inputTokens: 3, outputTokens: 1 });
    expect(round.usage).not.toHaveProperty('piAcp');
    expect(JSON.parse(JSON.stringify(round)).usage).not.toHaveProperty('piAcp');
  });

  it('returns null context percent without limit', () => {
    const tracker = new SessionUsageTracker();
    tracker.recordConductorRound({
      runId: 'run-1',
      status: 'finished',
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 15,
      },
    });

    expect(tracker.getSessionSummary().context).toMatchObject({
      limit: null,
      percent: null,
      usedInputTokens: 10,
    });
  });

  it('aggregates cache rates by scope using only rounds with cache-read data', () => {
    const tracker = new SessionUsageTracker();
    tracker.recordConductorRound({
      runId: 'run-cache',
      status: 'finished',
      usage: {
        inputTokens: 80,
        outputTokens: 10,
        totalTokens: 90,
        cacheReadTokens: 20,
        cacheWriteTokens: 3,
      },
    });
    tracker.recordConductorRound({
      runId: 'run-no-cache',
      status: 'finished',
      usage: {
        inputTokens: 120,
        outputTokens: 10,
        totalTokens: 130,
      },
    });
    tracker.recordWorkerRound({
      name: 'implementer',
      kind: 'implementer',
      prompt: 'task',
      promptResult: {
        stopReason: 'end_turn',
        usage: {
          inputTokens: 30,
          outputTokens: 5,
          totalTokens: 35,
          cacheReadTokens: 10,
          cacheWriteTokens: 0,
        },
      },
    });
    tracker.recordWorkerRound({
      name: 'reviewer',
      kind: 'reviewer',
      prompt: 'task',
      promptResult: {
        stopReason: 'end_turn',
        usage: { inputTokens: 15, outputTokens: 5, totalTokens: 20 },
      },
    });

    expect(tracker.getSessionSummary().cacheStats).toEqual({
      totals: {
        cacheHitRate: 30 / 140,
        cacheReadTokens: 30,
        cacheWriteTokens: 3,
      },
      byAgent: {
        conductor: {
          cacheHitRate: 20 / 100,
          cacheReadTokens: 20,
          cacheWriteTokens: 3,
        },
        workers: {
          implementer: {
            cacheHitRate: 10 / 40,
            cacheReadTokens: 10,
            cacheWriteTokens: 0,
          },
          reviewer: null,
        },
      },
    });
  });

  it('omits cache summary without cache data and omits a zero-denominator rate', () => {
    const tracker = new SessionUsageTracker();
    tracker.recordConductorRound({
      runId: 'run-no-cache',
      status: 'finished',
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
      },
    });
    expect(tracker.getSessionSummary()).not.toHaveProperty('cacheStats');

    const zeroDenominator = new SessionUsageTracker();
    zeroDenominator.recordConductorRound({
      runId: 'run-zero',
      status: 'finished',
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
      },
    });
    expect(zeroDenominator.getSessionSummary().cacheStats).toEqual({
      totals: { cacheReadTokens: 0 },
      byAgent: { conductor: { cacheReadTokens: 0 }, workers: {} },
    });
  });

  it('includes compaction count only when reliable counting is enabled', () => {
    const unsupportedTracker = new SessionUsageTracker();
    expect(unsupportedTracker.getSessionSummary()).not.toHaveProperty(
      'compactionCount',
    );

    const piTracker = new SessionUsageTracker({ trackCompactions: true });
    expect(piTracker.getSessionSummary().compactionCount).toBe(0);
    piTracker.recordContextCompaction();
    expect(piTracker.getSessionSummary().compactionCount).toBe(1);
  });
});

describe('display cost estimation', () => {
  const rates = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };

  it('fixes a backend-provided conductor estimate at round time', () => {
    const tracker = new SessionUsageTracker();
    tracker.recordConductorRound({
      runId: '1', status: 'finished', modelId: 'provider/model',
      usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110, cacheReadTokens: 0, cacheWriteTokens: 0 },
      estimatedCostUsd: 0.42,
    });
    expect(tracker.getConductorSdkTokenTotals()?.cost).toEqual({ kind: 'estimated', amountUsd: 0.42 });
  });

  it('does not surface a conductor estimate without a model id', () => {
    const tracker = new SessionUsageTracker();
    tracker.recordConductorRound({
      runId: '1', status: 'finished',
      usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 },
      estimatedCostUsd: 0.42,
    });
    expect(tracker.getConductorSdkTokenTotals()?.cost).toBeUndefined();
  });

  it('replaces (never adds) charged snapshots and prefers charged over estimated', () => {
    const tracker = new SessionUsageTracker();
    tracker.recordConductorRound({
      runId: '1', status: 'finished', modelId: 'm',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      estimatedCostUsd: 0.1,
    });
    tracker.setConductorChargedCostSnapshot(1.5);
    tracker.setConductorChargedCostSnapshot(2.5);
    expect(tracker.getConductorSdkTokenTotals()?.cost).toEqual({ kind: 'charged', amountUsd: 2.5 });
  });

  it('estimates a worker round with a known model, full breakdown, and zero cache writes', () => {
    const tracker = new SessionUsageTracker({
      modelCostRates: (modelId) => (modelId === 'provider/model' ? rates : undefined),
    });
    tracker.recordWorkerRound({
      name: 'a', kind: 'worker', prompt: '', modelId: 'provider/model',
      promptResult: { stopReason: 'end_turn', usage: { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 500_000, cacheWriteTokens: 0 } },
    });
    // 1M*3 + 0.1M*15 + 0.5M*0.3 = 4.65 USD
    expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toEqual({ kind: 'estimated', amountUsd: 4.65 });
  });

  it('does not estimate worker rounds with missing breakdown or unknown model', () => {
    const make = (modelCostRates?: (id: string) => typeof rates | undefined) =>
      new SessionUsageTracker({ modelCostRates });
    const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0 };

    const noModel = make(() => rates);
    noModel.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', promptResult: { stopReason: 'end_turn', usage } });
    expect(noModel.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();

    const partial = make(() => rates);
    partial.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', modelId: 'm', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2 } } });
    expect(partial.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();

    const unknown = make(() => undefined);
    unknown.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', modelId: 'm', promptResult: { stopReason: 'end_turn', usage } });
    expect(unknown.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();
  });

  it('marks tiered base estimates and propagates the mark only to complete totals', () => {
    const tracker = new SessionUsageTracker({ modelCostRates: (id) => id === 'tier' ? { ...rates, tiers: [{ inputTokensAbove: 100, input: 30 }] } : { ...rates, tiers: [] } });
    const usage = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 500_000, cacheWriteTokens: 0 };
    const record = (modelId?: string) => tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', modelId, promptResult: { stopReason: 'end_turn', usage } });
    const flat = record('flat');
    expect(flat.estimatedCostUsd).toBe(4.65);
    expect(flat.estimatedCostIgnoresTiers).toBeUndefined();
    expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toEqual({ kind: 'estimated', amountUsd: 4.65 });
    const tier = record('tier');
    expect(tier.estimatedCostUsd).toBe(4.65);
    expect(tier.estimatedCostIgnoresTiers).toBe(true);
    expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toEqual({ kind: 'estimated', amountUsd: 9.3, estimatedCostIgnoresTiers: true });
    record();
    expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();
  });

  it('still rejects tiered estimates with incomplete usage, unknown rates or invalid rates', () => {
    const tiered = { ...rates, tiers: [{ inputTokensAbove: 100 }] };
    const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0 };
    for (const [modelCostRates, currentUsage] of [
      [() => tiered, { inputTokens: 10, outputTokens: 5, cacheWriteTokens: 0 }],
      [() => undefined, usage],
      [() => ({ ...tiered, input: NaN }), usage],
    ] as const) {
      const tracker = new SessionUsageTracker({ modelCostRates });
      const round = tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', modelId: 'm', promptResult: { stopReason: 'end_turn', usage: currentUsage } });
      expect(round.estimatedCostUsd).toBeUndefined();
      expect(round.estimatedCostIgnoresTiers).toBeUndefined();
      expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();
    }
  });

  it('estimates positive cache writes and combines complete flat and tiered rounds', () => {
    const tracker = new SessionUsageTracker({ modelCostRates: (id) => id === 'tier' ? { ...rates, tiers: [{}] } : rates });
    const usage = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 500_000, cacheWriteTokens: 200_000 };
    const record = (modelId: string, cacheWriteTokens: number) => tracker.recordWorkerRound({
      name: 'a', kind: 'worker', prompt: '', modelId,
      promptResult: { stopReason: 'end_turn', usage: { ...usage, cacheWriteTokens } },
    });
    expect(record('flat', 0).estimatedCostUsd).toBe(4.65);
    const write = record('flat', 200_000);
    expect(write.estimatedCostUsd).toBe(5.4);
    expect(write.estimatedCostIgnoresTiers).toBeUndefined();
    expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toEqual({ kind: 'estimated', amountUsd: 10.05 });
    const tier = record('tier', 200_000);
    expect(tier.estimatedCostUsd).toBe(5.4);
    expect(tier.estimatedCostIgnoresTiers).toBe(true);
    const total = tracker.getWorkerAcpTokenTotals('a')?.cost;
    expect(total).toMatchObject({ kind: 'estimated', estimatedCostIgnoresTiers: true });
    expect(total?.amountUsd).toBeCloseTo(15.45);
    tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', modelId: 'flat', promptResult: { stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 1 } } });
    expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();
  });

  it('rejects missing and invalid usage buckets and rates even with positive cache writes', () => {
    const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 3 };
    for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const) {
      for (const value of [undefined, -1, NaN, Infinity]) {
        const tracker = new SessionUsageTracker({ modelCostRates: () => rates });
        const round = tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', modelId: 'm', promptResult: { stopReason: 'end_turn', usage: { ...usage, [key]: value } as typeof usage } });
        expect(round.estimatedCostUsd, `${key}=${value}`).toBeUndefined();
        expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();
      }
    }
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
      for (const value of [undefined, -1, NaN, Infinity]) {
        const tracker = new SessionUsageTracker({ modelCostRates: () => ({ ...rates, [key]: value } as typeof rates) });
        const round = tracker.recordWorkerRound({ name: 'a', kind: 'worker', prompt: '', modelId: 'm', promptResult: { stopReason: 'end_turn', usage } });
        expect(round.estimatedCostUsd, `${key}=${value}`).toBeUndefined();
        expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();
      }
    }
  });

  it('omits the worker total cost when any included round lacks an estimate', () => {
    const tracker = new SessionUsageTracker({ modelCostRates: () => rates });
    tracker.recordWorkerRound({
      name: 'a', kind: 'worker', prompt: '', modelId: 'm',
      promptResult: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0 } },
    });
    tracker.recordWorkerRound({
      name: 'a', kind: 'worker', prompt: '',
      promptResult: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0 } },
    });
    expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();
  });
});
