import type { PiModelDefinition, PiModelOverride } from '../conductor/pi-resource-loader.js';

/** The extraction tool accepts only a directly qualified model ID. */
export function splitExtractionModelId(modelId: string): { provider: string; id: string } | undefined {
  const separator = modelId.indexOf('/');
  if (separator <= 0 || separator === modelId.length - 1) return undefined;
  return { provider: modelId.slice(0, separator), id: modelId.slice(separator + 1) };
}

/** Check the raw custom definition, before Pi supplies default limits. */
export function missingExtractionLimits(definition: PiModelDefinition | undefined, override: PiModelOverride | undefined): string[] {
  if (!definition) return [];
  return (['contextWindow', 'maxTokens'] as const).filter((field) =>
    (override?.[field] ?? definition[field]) === undefined,
  );
}

export function validExtractionLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
