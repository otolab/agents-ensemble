import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPiModelResolutionRuntime,
  extractPiModelCostRates,
  piModelCostRatesByModelId,
} from './pi-model-resolution.js';

const agentDirs: string[] = [];
afterEach(async () => {
  await Promise.all(agentDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeAgentDir(files: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pi-model-resolution-'));
  agentDirs.push(dir);
  for (const [name, value] of Object.entries(files)) {
    await writeFile(join(dir, name), JSON.stringify(value));
  }
  return dir;
}

const probeModel = (cost: Record<string, number>) => ({
  id: 'probe-1', name: 'Probe', api: 'openai-responses', provider: 'openai',
  baseUrl: 'https://example.invalid/v1', reasoning: false, input: ['text'],
  cost, contextWindow: 1000, maxTokens: 100,
});

describe('createPiModelResolutionRuntime (Pi 1.6.1 precedence)', () => {
  it('enumerates builtin providers offline without credentials', async () => {
    const dir = await makeAgentDir({});
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getError()).toBeUndefined();
    expect(runtime.getProviders().map((p) => p.id)).toContain('openai');
    expect(runtime.getModels('openai').length).toBeGreaterThan(0);
  });

  it('adopts a store overlay only when lastModified is newer than the builtin generation', async () => {
    const fresh = await makeAgentDir({
      'models-store.json': {
        openai: { models: [probeModel({ input: 9, output: 9, cacheRead: 9, cacheWrite: 9 })], lastModified: 9_999_999_999_999 },
      },
    });
    const freshRuntime = await createPiModelResolutionRuntime({ agentDir: fresh });
    expect(freshRuntime.getModel('openai', 'probe-1')?.cost.input).toBe(9);

    const stale = await makeAgentDir({
      'models-store.json': {
        openai: { models: [probeModel({ input: 9, output: 9, cacheRead: 9, cacheWrite: 9 })], lastModified: 0 },
      },
    });
    const staleRuntime = await createPiModelResolutionRuntime({ agentDir: stale });
    expect(staleRuntime.getModel('openai', 'probe-1')).toBeUndefined();
  });

  it('lets models.json define a custom provider and modelOverrides.cost win per bucket', async () => {
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [{ id: 'probe-1', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }],
            modelOverrides: { 'probe-1': { cost: { input: 10 } } },
          },
        },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getProviders().map((p) => p.id)).toContain('probe');
    expect(runtime.getModel('probe', 'probe-1')?.cost).toMatchObject({ input: 10, output: 2, cacheRead: 3, cacheWrite: 4 });
  });

  it('upserts same-id handwritten definitions whole: fields do not fall through from the builtin', async () => {
    const bare = await makeAgentDir({});
    const builtinId = (await createPiModelResolutionRuntime({ agentDir: bare })).getModels('openai')[0]!.id;
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          openai: {
            models: [{ id: builtinId, api: 'openai-responses', baseUrl: 'https://example.invalid/v1', cost: { input: 5, output: 5, cacheRead: 5, cacheWrite: 5 } }],
          },
        },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    const model = runtime.getModel('openai', builtinId);
    // Definition-unit replacement: name falls back to the id, not the builtin name.
    expect(model?.name).toBe(builtinId);
    expect(model?.cost.input).toBe(5);
  });

  it('project-layer registration replaces definitions whole (no field inheritance from the user layer)', async () => {
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [{ id: 'probe-1', name: 'User Probe', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }],
          },
        },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getModel('probe', 'probe-1')?.cost.input).toBe(1);
    runtime.registerProvider('probe', {
      baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
      models: [{
        type: 'chat' as const, id: 'probe-1', name: 'Project Probe', api: 'openai-completions',
        baseUrl: 'https://probe.invalid/v1', input: ['text'], reasoning: false,
        contextWindow: 128000, maxTokens: 16384,
      }],
    } as never);
    await runtime.refresh({ allowNetwork: false });
    const model = runtime.getModel('probe', 'probe-1');
    expect(model?.name).toBe('Project Probe');
    // No cost in the winning definition: the user-layer cost does not
    // fall through (Pi leaves cost unset on the registerProvider path;
    // the conductor's registration conversion zero-fills it there).
    expect(model?.cost).toBeUndefined();
    expect(extractPiModelCostRates(model ?? {})).toBeUndefined();
  });

  it('yields the same definition set through the resolution module regardless of entry point', async () => {
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [{ id: 'probe-1', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }],
          },
        },
      },
      'models-store.json': {
        openai: { models: [probeModel({ input: 9, output: 9, cacheRead: 9, cacheWrite: 9 })], lastModified: 9_999_999_999_999 },
      },
    });
    const snapshot = async () => {
      const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
      return runtime.getAllModels().map((m) => `${m.provider}/${m.id}`).sort();
    };
    expect(await snapshot()).toEqual(await snapshot());
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    expect(runtime.getModel('probe', 'probe-1')).toBeDefined();
    expect(runtime.getModel('openai', 'probe-1')).toBeDefined();
  });
});

describe('extractPiModelCostRates / piModelCostRatesByModelId', () => {
  it('returns undefined unless all four buckets are finite and non-negative', () => {
    expect(extractPiModelCostRates({ cost: { input: 1, output: 2, cacheRead: 3 } })).toBeUndefined();
    expect(extractPiModelCostRates({ cost: { input: -1, output: 2, cacheRead: 3, cacheWrite: 4 } })).toBeUndefined();
    expect(extractPiModelCostRates({})).toBeUndefined();
  });

  it('preserves tiers so flat-rate estimation can refuse them', () => {
    const rates = extractPiModelCostRates({
      cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, tiers: [{ inputTokensAbove: 200_000 }] },
    });
    expect(rates?.tiers).toHaveLength(1);
  });

  it('distinguishes missing cost from priced models in the runtime snapshot', async () => {
    const dir = await makeAgentDir({
      'models.json': {
        providers: {
          probe: {
            baseUrl: 'https://probe.invalid/v1', api: 'openai-completions', apiKey: 'probe-key',
            models: [
              { id: 'priced', cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } },
              { id: 'unpriced' },
            ],
          },
        },
      },
    });
    const runtime = await createPiModelResolutionRuntime({ agentDir: dir });
    const rates = piModelCostRatesByModelId(runtime);
    expect(rates.get('probe/priced')).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });
    expect(rates.has('probe/unpriced')).toBe(false);
  });
});
