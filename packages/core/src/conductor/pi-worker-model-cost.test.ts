import { describe, expect, it } from 'vitest';
import { SessionUsageTracker } from '../usage/session-usage-tracker.js';
import { parsePiWorkerModelCostRates } from './pi-worker-model-cost.js';

const modelsJson = (cost: Record<string, unknown>) => ({
  providers: {
    provider: { models: [{ id: 'model', cost }] },
  },
});

describe('parsePiWorkerModelCostRates', () => {
  it('returns flat rates when every bucket is present', () => {
    expect(
      parsePiWorkerModelCostRates(
        modelsJson({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }),
        'provider/model',
      ),
    ).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 });
  });

  it('preserves tiers so tiered models are not flat-rate estimated', () => {
    const rates = parsePiWorkerModelCostRates(
      modelsJson({
        input: 3,
        output: 15,
        cacheRead: 0.3,
        cacheWrite: 3.75,
        tiers: [{ inputTokensAbove: 200_000, input: 6 }],
      }),
      'provider/model',
    );
    expect(rates?.tiers).toHaveLength(1);

    // Through the resolution layer: a tracker fed by the parser must not
    // estimate a tiered builtin Pi worker round.
    const tracker = new SessionUsageTracker({
      modelCostRates: (modelId) => parsePiWorkerModelCostRates(
        modelsJson({
          input: 3,
          output: 15,
          cacheRead: 0.3,
          cacheWrite: 3.75,
          tiers: [{ inputTokensAbove: 200_000, input: 6 }],
        }),
        modelId,
      ),
    });
    tracker.recordWorkerRound({
      name: 'a', kind: 'worker', prompt: '', modelId: 'provider/model',
      promptResult: {
        stopReason: 'end_turn',
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0 },
      },
    });
    expect(tracker.getWorkerAcpTokenTotals('a')?.cost).toBeUndefined();
  });

  it('returns undefined when a bucket is missing', () => {
    expect(
      parsePiWorkerModelCostRates(
        modelsJson({ input: 3, output: 15, cacheRead: 0.3 }),
        'provider/model',
      ),
    ).toBeUndefined();
  });
});
