import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore, type CredentialStore, type ModelsStore } from '@earendil-works/pi-ai';
import type { ModelTokenRates } from '../usage/types.js';

/**
 * Unified Pi model / model-store resolution for Ensemble.
 *
 * The resolution core is Pi 1.11.0's own `ModelRuntime.create`, so the
 * precedence below is Pi's behavior rather than a re-implementation.
 * When upgrading the Pi version, re-verify these spec points against the
 * new Pi internals (provider-composer / remote catalog provider):
 *
 * - Composition order: builtin catalog -> remote catalog overlay from
 *   `models-store.json` -> handwritten `models.json` definitions
 *   (same provider+id upserted whole) -> extension providers ->
 *   `modelOverrides` always last and on top.
 * - Remote overlay adoption: a store entry replaces a builtin model of
 *   the same id only when the entry's `lastModified` is newer than the
 *   builtin generation time; stale store entries are ignored.
 * - Same-id collisions are last-wins at definition granularity. There is
 *   no field-level inheritance between layers (a field absent from the
 *   winning definition does not fall through to the losing one), except
 *   inside `modelOverrides.cost`, which merges per price bucket.
 * - Cost supply order follows the same layering. `modelOverrides.cost`
 *   is the topmost cost source. A handwritten definition without `cost`
 *   is filled with all-zero rates by Pi itself; callers that must tell
 *   "missing" from "free" have to check before Pi composition or use
 *   {@link extractPiModelCostRates} semantics documented there.
 *
 * Ensemble-specific deviation, kept deliberately: the conductor's
 * project-layer `models.json` is registered on top of the Pi-resolved
 * runtime via `registerProvider` (performed by the caller, see
 * `createPiModelRuntime`). Project definitions therefore upsert whole
 * definitions over the user resolution, and project `modelOverrides`
 * apply after user-layer overrides, so the project layer wins tier
 * crossings. Pi session runtimes do not have this layer; it exists
 * because Ensemble merges user and project resources for the conductor.
 *
 * One deliberate fallback lives in the caller, not here: when Pi's
 * composition of the user `models.json` fails outright (e.g. a
 * definition whose `api`/`baseUrl` only another Ensemble layer
 * supplies), `createPiModelRuntime` discards this resolution and
 * registers the legacy merged resource view instead, preserving the
 * pre-unification behavior for those definitions.
 *
 * The saved-history aggregation (`session-usage-history.ts`) is
 * intentionally not routed through this module: recorded runs do not
 * store the rates in effect at record time, and resolving cost
 * afterwards would mix today's catalog into yesterday's runs.
 */
export interface PiModelResolutionOptions {
  /** Directory holding `models.json` / `models-store.json`. Defaults for both paths derive from it. */
  agentDir?: string;
  /** Explicit models.json path. Pass `null` to not read any models.json (Pi semantics). */
  modelsPath?: string | null;
  /** Explicit models-store.json path. */
  modelsStorePath?: string;
  /** Inject a store adapter instead of having Pi open a file-backed store. */
  modelsStore?: ModelsStore;
  /** Credential store. Defaults to in-memory when no `authPath` is given, so resolution never reads auth. */
  credentials?: CredentialStore;
  /** File credential store location; only meaningful without explicit `credentials`. */
  authPath?: string;
  allowModelNetwork?: boolean;
  refreshOnCreate?: boolean;
  /**
   * After creation, run an offline `refresh({ allowNetwork: false })` so
   * the stored remote-catalog overlay is restored into the definition
   * set. Pi only restores `models-store.json` overlays during a refresh;
   * without this step a freshly created runtime sees builtin models
   * only. Defaults to true; store-writing callers that refresh
   * themselves (`syncPiModelsStore`, initial store generation) opt out.
   */
  restoreStoredCatalog?: boolean;
}

/**
 * Create a Pi runtime resolved under one explicit set of premises.
 * The same options always yield the same definition set (provider+id)
 * regardless of which Ensemble call site asks.
 */
export async function createPiModelResolutionRuntime(
  options: PiModelResolutionOptions = {},
): Promise<ModelRuntime> {
  const modelsPath = options.modelsPath !== undefined
    ? options.modelsPath
    : options.agentDir ? join(options.agentDir, 'models.json') : undefined;
  const modelsStorePath = options.modelsStorePath
    ?? (options.agentDir ? join(options.agentDir, 'models-store.json') : undefined);
  const runtime = await ModelRuntime.create({
    ...(options.credentials ? { credentials: options.credentials } : options.authPath ? {} : { credentials: new InMemoryCredentialStore() }),
    ...(options.authPath ? { authPath: options.authPath } : {}),
    ...(modelsPath !== undefined ? { modelsPath } : {}),
    ...(options.modelsStore ? { modelsStore: options.modelsStore } : modelsStorePath ? { modelsStorePath } : {}),
    allowModelNetwork: options.allowModelNetwork ?? false,
    refreshOnCreate: options.refreshOnCreate ?? false,
  });
  if (options.restoreStoredCatalog ?? true) {
    await runtime.refresh({ allowNetwork: false });
  }
  return runtime;
}

/**
 * Extract flat token rates from a resolved Pi model definition.
 * Returns rates only when all four price buckets are finite and
 * non-negative; `tiers` is preserved so callers can refuse to
 * flat-rate-estimate tiered models instead of silently dropping the
 * tier information. A definition whose cost Pi filled with zeros for a
 * handwritten model without `cost` is indistinguishable from a
 * genuinely free model at this layer and is returned as zero rates;
 * the worker-cost path treats only genuinely resolved definitions
 * (compiled from any layer) through this function.
 */
export function extractPiModelCostRates(model: {
  cost?: {
    input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown;
    tiers?: readonly unknown[];
  };
}): ModelTokenRates | undefined {
  const numeric = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
  const input = numeric(model.cost?.input);
  const output = numeric(model.cost?.output);
  const cacheRead = numeric(model.cost?.cacheRead);
  const cacheWrite = numeric(model.cost?.cacheWrite);
  if (input == null || output == null || cacheRead == null || cacheWrite == null) {
    return undefined;
  }
  const tiers = model.cost?.tiers && model.cost.tiers.length > 0 ? model.cost.tiers : undefined;
  return { input, output, cacheRead, cacheWrite, ...(tiers ? { tiers } : {}) };
}

/**
 * Snapshot every chat model's cost rates from a resolved runtime,
 * keyed by `provider/modelId`. Models without complete rates are
 * absent from the map (not zero-filled), so absence means "no
 * estimate", never "0 USD".
 *
 * After Pi composition, a handwritten definition that omits `cost`
 * is indistinguishable from a genuinely free (all-zero) model,
 * because Pi fills the missing cost with zeros. Worker estimation
 * prefers no estimate over a false 0 USD, so all-zero rates are
 * reported as absent here. {@link extractPiModelCostRates} itself
 * keeps the pure four-bucket semantics.
 */
/**
 * Resolve worker-cost rates across candidate agentDirs, in priority
 * order (first complete rates win per `provider/modelId`).
 *
 * Candidate selection: dirs that contain `models.json` or
 * `models-store.json` are resolved in the given order. If no
 * candidate has either file, resolution falls back to the first
 * candidate alone, so builtin-only premises still resolve builtin
 * rates instead of silently producing no estimates. Note the
 * fallback does not shadow file-bearing fallbacks: when any
 * candidate has files, only file-bearing candidates are resolved.
 *
 * Structural resolution failures (runtime error or exception) are
 * reported via `onStructuralError` and skipped, never silently
 * treated as "no such model".
 */
export async function collectPiWorkerModelCostRates(
  agentDirs: readonly string[],
  options: { onStructuralError?: (message: string) => void } = {},
): Promise<Map<string, ModelTokenRates>> {
  const rates = new Map<string, ModelTokenRates>();
  const withFiles = agentDirs.filter((dir) =>
    existsSync(join(dir, 'models.json')) || existsSync(join(dir, 'models-store.json')));
  const candidates = withFiles.length > 0 ? withFiles : agentDirs.slice(0, 1);
  for (const agentDir of candidates) {
    try {
      const runtime = await createPiModelResolutionRuntime({ agentDir });
      const resolutionError = runtime.getError();
      if (resolutionError) {
        options.onStructuralError?.(
          `Pi model resolution failed for worker cost estimation (${agentDir}): ${resolutionError}`,
        );
        continue;
      }
      for (const [modelId, modelRates] of piModelCostRatesByModelId(runtime)) {
        if (modelRates && !rates.has(modelId)) rates.set(modelId, modelRates);
      }
    } catch (error) {
      options.onStructuralError?.(
        `Pi model resolution failed for worker cost estimation (${agentDir}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return rates;
}

export function piModelCostRatesByModelId(
  runtime: ModelRuntime,
): Map<string, ModelTokenRates | undefined> {
  const rates = new Map<string, ModelTokenRates | undefined>();
  for (const model of runtime.getModels()) {
    const extracted = extractPiModelCostRates(model);
    if (!extracted) continue;
    if (extracted.input === 0 && extracted.output === 0
      && extracted.cacheRead === 0 && extracted.cacheWrite === 0) continue;
    rates.set(`${model.provider}/${model.id}`, extracted);
  }
  return rates;
}
