import type { AnyModel } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { emptyPiModelCost } from './pi-model-cost.js';
import type { PiModelDefinition, PiProviderConfig } from './pi-resource-loader.js';

type Registration = Parameters<ModelRuntime['registerProvider']>[1];
type ObjectValue = Record<string, unknown>;

function record(value: unknown): value is ObjectValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pi's modelOverrides merges only these nested metadata fields. Other supported
 * override fields replace the value. Unknown fields are retained in the layer
 * composition but, as with Pi's models.json path, are not model properties.
 */
const overrideFields = [
  'name', 'reasoning', 'thinkingLevelMap', 'input', 'inputLimits', 'cost', 'promptCache',
  'contextWindow', 'maxTokens', 'samplingParams', 'samplingParamsByThinkingLevel', 'headers', 'compat', 'output',
] as const;
const mergedOverrideFields = new Set(['thinkingLevelMap', 'cost', 'promptCache', 'headers', 'compat']);

function applyOverride(model: ObjectValue, override: unknown): ObjectValue {
  if (!record(override)) return model;
  const result = { ...model };
  for (const field of overrideFields) {
    const value = override[field];
    if (value === undefined) continue;
    result[field] = mergedOverrideFields.has(field) && record(result[field]) && record(value)
      ? { ...result[field], ...value }
      : value;
  }
  return result;
}

function modelKey(model: { id: string; type?: string }): string {
  return `${model.type ?? 'chat'}\0${model.id}`;
}

function definitionModel(definition: PiModelDefinition, provider: PiProviderConfig): ObjectValue {
  const type = definition.type ?? 'chat';
  const common: ObjectValue = {
    id: definition.id,
    name: definition.name ?? definition.id,
    ...(definition.api !== undefined ? { api: definition.api } : {}),
    ...(definition.baseUrl !== undefined ? { baseUrl: definition.baseUrl } : {}),
    input: definition.input ?? ['text'],
    ...(definition.inputLimits !== undefined ? { inputLimits: definition.inputLimits } : {}),
    cost: definition.cost ?? emptyPiModelCost(),
    ...(definition.headers !== undefined ? { headers: definition.headers } : {}),
  };
  if (type === 'image') return { ...common, type, output: definition.output ?? ['image'] };
  if (type === 'classifier') return {
    ...common, type, contextWindow: definition.contextWindow,
    ...(definition.compat !== undefined ? { compat: definition.compat } : {}),
  };
  return {
    ...common,
    ...(definition.type !== undefined ? { type: definition.type } : {}),
    reasoning: definition.reasoning ?? false,
    ...(definition.thinkingLevelMap !== undefined ? { thinkingLevelMap: definition.thinkingLevelMap } : {}),
    ...(definition.promptCache !== undefined ? { promptCache: definition.promptCache } : {}),
    contextWindow: definition.contextWindow ?? 128000,
    maxTokens: definition.maxTokens ?? 16384,
    ...(definition.samplingParams !== undefined ? { samplingParams: definition.samplingParams } : {}),
    ...(definition.samplingParamsByThinkingLevel !== undefined ? { samplingParamsByThinkingLevel: definition.samplingParamsByThinkingLevel } : {}),
    ...(provider.compat || definition.compat ? { compat: { ...provider.compat, ...definition.compat } } : {}),
  };
}

/**
 * The handwritten-only path may use this with an empty catalog. Do not use it
 * with a catalog in production: copying catalog model headers into extension
 * definitions makes Pi resolve catalog command strings that the standard
 * models.json route leaves literal (see the regression fixture).
 */
export function toPiProviderRegistration(config: PiProviderConfig, catalog: readonly AnyModel[]): Registration {
  const raw = config as unknown as ObjectValue;
  const models = new Map<string, ObjectValue>();
  for (const item of catalog) {
    const model = { ...item } as ObjectValue;
    if (config.baseUrl !== undefined && raw.oauth !== 'radius') model.baseUrl = config.baseUrl;
    if ((item.type ?? 'chat') === 'chat' && config.compat) {
      model.compat = { ...(record(model.compat) ? model.compat : {}), ...config.compat };
    }
    models.set(modelKey(item), model);
  }
  for (const definition of config.models ?? []) {
    models.set(modelKey(definition), definitionModel(definition, config));
  }
  for (const [key, model] of models) {
    const type = model.type ?? 'chat';
    const overrideMap = type === 'image' ? raw.imageModelOverrides
      : type === 'classifier' ? raw.classifierModelOverrides : raw.modelOverrides;
    if (record(overrideMap)) models.set(key, applyOverride(model, overrideMap[String(model.id)]));
  }
  return {
    ...(config.name !== undefined ? { name: config.name } : {}),
    ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
    ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
    ...(config.api !== undefined ? { api: config.api } : {}),
    ...(config.headers !== undefined ? { headers: config.headers } : {}),
    ...(config.authHeader !== undefined ? { authHeader: config.authHeader } : {}),
    ...(models.size > 0 ? { models: [...models.values()] } : {}),
  } as Registration;
}
