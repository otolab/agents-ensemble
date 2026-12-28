import { describe, expect, it } from 'vitest';
import { SessionUsageTracker } from '../usage/session-usage-tracker.js';
import { extractPiModelCostRates } from './pi-model-resolution.js';

const ratesFor = (cost: Record<string, unknown>) => () => extractPiModelCostRates({ cost });

function recordWorkerRound(
  tracker: SessionUsageTracker,
  usage: Record<string, number>,
) {
  tracker.recordWorkerRound({
    name: 'a', kind: 'worker', prompt: '', modelId: 'provider/model',
    promptResult: { stopReason: 'end_turn', usage: usage as never },
  });
  return tracker.getWorkerAcpTokenTotals('a')?.cost;
}

describe('worker cost estimation through extracted Pi rates', () => {
  it('estimates with complete flat rates', () => {
    const tracker = new SessionUsageTracker({
      modelCostRates: ratesFor({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }),
    });
    const cost = recordWorkerRound(tracker, {
      inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0,
    });
    expect(cost?.kind).toBe('estimated');
  });

  it('marks estimates using base rates for tiered models', () => {
    const tracker = new SessionUsageTracker({
      modelCostRates: ratesFor({
        input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75,
        tiers: [{ inputTokensAbove: 200_000, input: 6 }],
      }),
    });
    expect(recordWorkerRound(tracker, {
      inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0,
    })).toEqual({ kind: 'estimated', amountUsd: 105.6 / 1_000_000, estimatedCostIgnoresTiers: true });
  });

  it('estimates positive cache writes using the extracted base rate', () => {
    const tracker = new SessionUsageTracker({
      modelCostRates: ratesFor({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }),
    });
    expect(recordWorkerRound(tracker, {
      inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1,
    })).toEqual({ kind: 'estimated', amountUsd: (30 + 75 + 0.6 + 3.75) / 1_000_000 });
  });

  it('gives no estimate when a price bucket is missing (missing cost is not 0 USD)', () => {
    const tracker = new SessionUsageTracker({
      modelCostRates: ratesFor({ input: 3, output: 15, cacheRead: 0.3 }),
    });
    expect(recordWorkerRound(tracker, {
      inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0,
    })).toBeUndefined();
  });
});
