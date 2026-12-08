import type { PiModelsFile } from './pi-resource-loader.js';

export type PiAuxiliaryUsage = 'Extraction' | 'Compaction';
export class PiAuxiliaryModelError extends Error {
  constructor(readonly code: 'virtual' | 'missing_limits' | 'invalid_limits', message: string) {
    super(message);
    this.name = 'PiAuxiliaryModelError';
  }
}

/** Runtime checks shared with the static doctor, without resolving credentials. */
export function assertPiAuxiliaryPhysicalModel(api: string, usage: PiAuxiliaryUsage): void {
  if (api !== 'pi-virtual') return;
  throw new PiAuxiliaryModelError('virtual', usage === 'Extraction'
    ? 'Virtual models are not supported for session range extraction; select a physical provider/model directly.'
    : 'Compaction model must be a physical provider/model.');
}

export function assertPiAuxiliaryCustomLimits(models: PiModelsFile, provider: string, modelId: string, usage: PiAuxiliaryUsage): void {
  const config = models.providers[provider];
  const definition = config?.models?.find((candidate) => candidate.id === modelId);
  const override = config?.modelOverrides?.[modelId];
  if (definition && ((override?.contextWindow ?? definition.contextWindow) === undefined ||
      (override?.maxTokens ?? definition.maxTokens) === undefined)) {
    throw new PiAuxiliaryModelError('missing_limits', `${usage} model contextWindow and maxTokens must be explicitly configured for a custom model.`);
  }
}

export function assertPiAuxiliaryPositiveLimits(model: { contextWindow: unknown; maxTokens: unknown }, usage: PiAuxiliaryUsage): void {
  if (!Number.isSafeInteger(model.contextWindow) || (model.contextWindow as number) <= 0 ||
      !Number.isSafeInteger(model.maxTokens) || (model.maxTokens as number) <= 0) {
    throw new PiAuxiliaryModelError('invalid_limits', `${usage} model contextWindow and maxTokens must be known positive integers.`);
  }
}
