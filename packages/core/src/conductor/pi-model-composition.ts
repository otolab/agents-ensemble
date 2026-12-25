import type { PiModelDefinition, PiModelsFile, PiProviderConfig } from './pi-resource-loader.js';

/**
 * Compose handwritten model layers before registration. Model definitions are
 * replaced as a unit; provider fields and per-model overrides are composed
 * separately. Unknown fields are retained for Pi and future schema versions.
 */
export function composePiModelLayers(layers: readonly PiModelsFile[]): PiModelsFile {
  const providers: Record<string, PiProviderConfig> = Object.create(null);
  for (const layer of layers) {
    validatePiModelLayer(layer);
    for (const [id, config] of Object.entries(layer.providers)) {
      const previous = providers[id] as Record<string, unknown> | undefined;
      const next = config as unknown as Record<string, unknown>;
      const merged = mergeObjects(previous ?? {}, next);
      if (Array.isArray(previous?.models) || Array.isArray(next.models)) {
        const models = new Map<string, PiModelDefinition>();
        for (const model of [...((previous?.models ?? []) as PiModelDefinition[]), ...((next.models ?? []) as PiModelDefinition[])]) {
          models.set(`${model.type ?? 'chat'}\0${model.id}`, model);
        }
        merged.models = [...models.values()];
      }
      providers[id] = merged as PiProviderConfig;
    }
  }
  return { providers };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeObjects(base: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  const result = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    const previous = Object.hasOwn(result, key) ? result[key] : undefined;
    Object.defineProperty(result, key, {
      value: isRecord(value) && isRecord(previous) ? mergeObjects(previous, value) : value,
      enumerable: true, configurable: true, writable: true,
    });
  }
  return result;
}

/**
 * Registration does not run Pi's JSON schema validator. Validate the subset
 * used here before composing: container and header types, model identity,
 * provider strings/booleans, and positive context/output token limits.
 * This is not a substitute for Pi's complete models.json schema.
 */
export function validatePiModelLayer(layer: unknown): asserts layer is PiModelsFile {
  const fail = (path: string, expectation: string): never => {
    throw new Error(`Invalid Pi models: ${path} ${expectation}`);
  };
  if (!isRecord(layer)) return fail('models', 'must be an object');
  if (!isRecord(layer.providers)) return fail('providers', 'must be an object');
  const stringFields = ['name', 'baseUrl', 'apiKey', 'api', 'oauth'];
  const validateHeaders = (value: unknown, path: string) => {
    if (value === undefined) return;
    if (!isRecord(value) || Object.values(value).some((v) => typeof v !== 'string')) {
      fail(path, 'must be an object of strings');
    }
  };
  const validateLimits = (value: Record<string, unknown>, path: string) => {
    for (const key of ['contextWindow', 'maxTokens']) {
      const v = value[key];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) {
        fail(`${path}.${key}`, 'must be a positive finite number');
      }
    }
    validateHeaders(value.headers, `${path}.headers`);
  };
  for (const [provider, value] of Object.entries(layer.providers)) {
    const path = `providers.${provider}`;
    if (!isRecord(value)) return fail(path, 'must be an object');
    for (const field of stringFields) {
      if (value[field] !== undefined && typeof value[field] !== 'string') fail(`${path}.${field}`, 'must be a string');
    }
    if (value.oauth !== undefined && value.oauth !== 'radius') fail(`${path}.oauth`, 'must be radius');
    if (value.authHeader !== undefined && typeof value.authHeader !== 'boolean') fail(`${path}.authHeader`, 'must be a boolean');
    validateHeaders(value.headers, `${path}.headers`);
    if (value.models !== undefined) {
      if (!Array.isArray(value.models)) return fail(`${path}.models`, 'must be an array');
      for (const [index, model] of value.models.entries()) {
        const modelPath = `${path}.models.${index}`;
        if (!isRecord(model)) return fail(modelPath, 'must be an object');
        if (typeof model.id !== 'string' || !model.id.trim()) fail(`${modelPath}.id`, 'must be a non-empty string');
        for (const field of ['name', 'api', 'baseUrl', 'type']) {
          if (model[field] !== undefined && typeof model[field] !== 'string') fail(`${modelPath}.${field}`, 'must be a string');
        }
        if (model.reasoning !== undefined && typeof model.reasoning !== 'boolean') fail(`${modelPath}.reasoning`, 'must be a boolean');
        validateLimits(model, modelPath);
      }
    }
    for (const field of ['modelOverrides', 'imageModelOverrides', 'classifierModelOverrides']) {
      const overrides = value[field];
      if (overrides === undefined) continue;
      if (!isRecord(overrides)) return fail(`${path}.${field}`, 'must be an object');
      for (const [id, override] of Object.entries(overrides)) {
        if (!isRecord(override)) return fail(`${path}.${field}.${id}`, 'must be an object');
        validateLimits(override, `${path}.${field}.${id}`);
      }
    }
  }
}
