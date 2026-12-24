import type { ModelTokenRates } from '../usage/types.js';

interface PiModelsJsonCost {
  models?: Array<{ id?: unknown; cost?: Record<string, unknown> }>;
  modelOverrides?: Record<string, { cost?: Record<string, unknown> }>;
}

/**
 * Resolve flat/tiered unit rates for `provider/model` from a parsed Pi
 * models.json document. Returns rates only when every bucket is present;
 * `tiers` is preserved so callers can refuse to flat-rate-estimate tiered
 * models instead of silently dropping the tier information.
 */
export function parsePiWorkerModelCostRates(
  parsed: { providers?: Record<string, PiModelsJsonCost> },
  modelId: string,
): ModelTokenRates | undefined {
  const slash = modelId.indexOf('/');
  if (slash <= 0) return undefined;
  const provider = modelId.slice(0, slash);
  const id = modelId.slice(slash + 1);
  const providerConfig = parsed.providers?.[provider];
  const definition = providerConfig?.models?.find((m) => m.id === id);
  const merged: Record<string, unknown> = {
    ...(definition?.cost ?? {}),
    ...(providerConfig?.modelOverrides?.[id]?.cost ?? {}),
  };
  const numeric = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
  const input = numeric(merged.input);
  const output = numeric(merged.output);
  const cacheRead = numeric(merged.cacheRead);
  const cacheWrite = numeric(merged.cacheWrite);
  if (input == null || output == null || cacheRead == null || cacheWrite == null) {
    return undefined;
  }
  const tiers = Array.isArray(merged.tiers) ? merged.tiers : undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(tiers && tiers.length > 0 ? { tiers } : {}),
  };
}
