import { InMemoryCredentialStore, InMemoryModelsStore, isModelType, type AnyModel, type Provider, type ProviderHeaders } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { getApiProvider, getClassifierApiProvider, getImagesApiProvider } from '@earendil-works/pi-ai/compat';
import type { PiProviderConfig } from './pi-resource-loader.js';
import { toPiProviderRegistration } from './pi-model-registration.js';
import { piConfigContextEnv, piConfigEnvNames } from './pi-config-env.js';

type Registration = Parameters<ModelRuntime['registerProvider']>[1];
type GetAuth = ModelRuntime['getAuth'];
type AuthResult = Awaited<ReturnType<GetAuth>>;
interface OverlayEntry {
  helper: ModelRuntime;
  compatibilityHelper: ModelRuntime;
  headers: Map<string, Record<string, string>>;
  env: NodeJS.ProcessEnv;
  setApiKey(apiKey: string): void;
}
interface OverlayState {
  entries: Map<string, OverlayEntry>;
  helpers: Set<ModelRuntime>;
}
const overlayStates = new WeakMap<ModelRuntime, OverlayState>();
const pendingOverlays = new WeakMap<Provider, { state: OverlayState; id: string; entry: OverlayEntry }>();

function overlayState(runtime: ModelRuntime): OverlayState {
  const existing = overlayStates.get(runtime);
  if (existing) return existing;
  const state: OverlayState = { entries: new Map(), helpers: new Set() };
  const previousGetAuth = runtime.getAuth.bind(runtime);
  runtime.getAuth = (async (target: string | AnyModel, options: { env?: Record<string, string> } = {}) => {
    const entry = typeof target === 'string' ? undefined : state.entries.get(target.provider);
    const result = typeof target === 'string' ? await previousGetAuth(target, options) : await previousGetAuth(target, options);
    const key = typeof target === 'string' ? undefined : `${target.type ?? 'chat'}\0${target.id}`;
    if (!result || typeof target === 'string' || !key || !entry?.headers.has(key)) return result;
    const names = piConfigEnvNames(Object.values(entry.headers.get(key) ?? {}));
    const defaults = Object.fromEntries(names.flatMap(name => entry.env[name] === undefined ? [] : [[name, entry.env[name]!] ]));
    const extra = await entry.helper.getAuth(target, { apiKey: 'fixture', env: { ...defaults, ...result.env, ...options.env } });
    return { ...result, auth: { ...result.auth, headers: mergeHeaders(result.auth.headers, extra?.auth.headers) } };
  }) as GetAuth;
  const previousCompatibility = runtime.getCompatibilityRequestConfig.bind(runtime);
  runtime.getCompatibilityRequestConfig = (model) => {
    const base = previousCompatibility(model);
    const entry = state.entries.get(model.provider);
    if (!entry) return base;
    const bare = { ...model, headers: undefined };
    // Pi merges the raw provider and model/override headers before resolving
    // them. The separate authenticated helpers must not be used here: they
    // would execute commands which a later layer replaces.
    const configured = entry.compatibilityHelper.getCompatibilityRequestConfig(bare);
    const headers = base.headers || configured.headers ? { ...base.headers, ...configured.headers } : undefined;
    return { headers, authHeader: configured.authHeader };
  };
  const previousDispose = runtime.dispose.bind(runtime);
  runtime.dispose = async () => { await Promise.all([previousDispose(), ...[...state.helpers].map(helper => helper.dispose())]); };
  overlayStates.set(runtime, state);
  return state;
}

/** Atomically activate the header resolver after its native provider is registered. */
export function activatePiNativeOverlay(provider: Provider): void {
  const pending = pendingOverlays.get(provider);
  if (pending) pending.state.entries.set(pending.id, pending.entry);
}

/** Keep request-time commands on the native channel instead of replacing it. */
export function setPiNativeOverlayApiKey(runtime: ModelRuntime, providerId: string, apiKey: string): boolean {
  const entry = overlayStates.get(runtime)?.entries.get(providerId);
  if (!entry) return false;
  entry.setApiKey(apiKey);
  return true;
}

/** Stop applying a removed provider's handwritten header configuration. */
export function removePiNativeOverlay(runtime: ModelRuntime, providerId: string): void {
  overlayStates.get(runtime)?.entries.delete(providerId);
}

function mergeHeaders(base?: ProviderHeaders, extra?: ProviderHeaders) {
  if (!base && !extra) return undefined;
  const result = { ...base };
  for (const [name, value] of Object.entries(extra ?? {})) {
    for (const existing of Object.keys(result)) if (existing.toLowerCase() === name.toLowerCase()) delete result[existing];
    result[name] = value;
  }
  return result;
}

/** A native model overlay; helpers exist only to use Pi's public header resolver. */
export async function createPiNativeOverlay(runtime: ModelRuntime, native: Provider, config: PiProviderConfig, envDefaults: NodeJS.ProcessEnv = {}): Promise<Provider> {
  const id = native.id;
  const sample = native.getModels()[0];
  const api = config.api ?? sample?.api;
  const baseUrl = config.baseUrl ?? native.baseUrl ?? sample?.baseUrl;
  const helper = async (registration: Registration) => {
    const r = await ModelRuntime.create({ modelsPath: null, credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), allowModelNetwork: false, refreshOnCreate: false });
    try {
      r.registerProvider(id, registration);
      return r;
    } catch (error) {
      await r.dispose();
      throw error;
    }
  };
  const providerHelper = await helper({ ...(api ? { api } : {}), ...(baseUrl ? { baseUrl } : {}), apiKey: config.apiKey ?? 'fixture', ...(config.headers ? { headers: config.headers } : {}), ...(config.authHeader !== undefined ? { authHeader: config.authHeader } : {}) });
  const modelHeaders = new Map<string, Record<string, string>>();
  for (const model of config.models ?? []) if (model.headers) modelHeaders.set(`${model.type ?? 'chat'}\0${model.id}`, model.headers);
  const raw = config as unknown as Record<string, unknown>;
  for (const [type, overrides] of [['chat', config.modelOverrides], ['image', raw.imageModelOverrides], ['classifier', raw.classifierModelOverrides]] as const) {
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) continue;
    for (const [modelId, value] of Object.entries(overrides)) {
      const override = value as { headers?: Record<string, string> };
      const key = `${type}\0${modelId}`;
      if (override.headers) modelHeaders.set(key, { ...modelHeaders.get(key), ...override.headers });
    }
  }
  const definitions = [...modelHeaders].map(([key, headers]) => {
    const [type, modelId] = key.split('\0');
    if (type === 'image') return { id: modelId, type, api: 'pi-image', headers };
    if (type === 'classifier') return { id: modelId, type, api: 'pi-decision', contextWindow: 1, headers };
    return { id: modelId, headers };
  });
  let modelHelper: ModelRuntime;
  try {
    modelHelper = await helper({ ...(api ? { api } : {}), ...(baseUrl ? { baseUrl } : {}), apiKey: 'fixture', models: definitions as Registration['models'] });
  } catch (error) {
    await providerHelper.dispose();
    throw error;
  }
  let compatibilityHelper: ModelRuntime;
  try {
    compatibilityHelper = await helper({ ...(api ? { api } : {}), ...(baseUrl ? { baseUrl } : {}),
      ...(config.headers ? { headers: config.headers } : {}),
      ...(config.authHeader !== undefined ? { authHeader: config.authHeader } : {}),
      models: definitions as Registration['models'] });
  } catch (error) {
    await Promise.all([providerHelper.dispose(), modelHelper.dispose()]);
    throw error;
  }
  const state = overlayState(runtime);
  state.helpers.add(providerHelper);
  state.helpers.add(modelHelper);
  state.helpers.add(compatibilityHelper);

  let configuredKey = config.apiKey;
  const headerValues = Object.values(config.headers ?? {});
  const headerDefaults = Object.fromEntries(piConfigEnvNames(headerValues).flatMap(name => envDefaults[name] === undefined ? [] : [[name, envDefaults[name]!]]));
  const originalApiKey = native.auth.apiKey;
  const providerHeaders = async (auth: NonNullable<AuthResult>['auth'], env?: Record<string, string>) => {
    try {
      const result = await providerHelper.getAuth(id, { ...(auth.apiKey !== undefined ? { apiKey: auth.apiKey } : {}), env });
      return { ...auth, headers: { ...auth.headers, ...result?.auth.headers } };
    } catch (error) { throw (error instanceof Error && error.cause ? error.cause : error); }
  };
  const apiKey = originalApiKey && {
    ...originalApiKey,
    check: async (input: Parameters<NonNullable<typeof originalApiKey.check>>[0]) => {
      if (input.credential) {
        if (originalApiKey.check) return originalApiKey.check(input);
        const result = await originalApiKey.resolve(input);
        return result ? { type: 'api_key' as const, source: result.source } : undefined;
      }
      if (configuredKey !== undefined) {
        if (configuredKey.startsWith('!')) return { type: 'api_key' as const, source: 'configured API key' };
        const env = await piConfigContextEnv([configuredKey], { env: async name => (await input.ctx.env(name)) ?? envDefaults[name] });
        // Readiness must not execute commands. The helper checks templates with
        // the environment collected from Pi's request auth context.
        const names = piConfigEnvNames([configuredKey]);
        if (names.some(name => env?.[name] === undefined)) return undefined;
        return { type: 'api_key' as const, source: 'configured API key' };
      }
      if (originalApiKey.check) return originalApiKey.check(input);
      const result = await originalApiKey.resolve(input);
      return result ? { type: 'api_key' as const, source: result.source } : undefined;
    },
    resolve: async (input: Parameters<typeof originalApiKey.resolve>[0]) => {
      const env = await piConfigContextEnv([...headerValues, ...(configuredKey ? [configuredKey] : [])], { env: async name => (await input.ctx.env(name)) ?? envDefaults[name] }, input.credential?.env);
      let resolved;
      if (!input.credential && configuredKey !== undefined) {
        const configured = await providerHelper.getAuth(id, { env });
        if (!configured?.auth.apiKey) return undefined;
        resolved = await originalApiKey.resolve({ ...input, credential: { type: 'api_key', key: configured.auth.apiKey } });
        if (!resolved) return undefined;
        return { ...resolved, auth: configured.auth };
      }
      resolved = await originalApiKey.resolve(input);
      if (!resolved) return undefined;
      return { ...resolved, auth: await providerHeaders(resolved.auth, { ...env, ...resolved.env }) };
    },
  };
  const oauth = native.auth.oauth && {
    ...native.auth.oauth,
    toAuth: async (credential: Parameters<NonNullable<typeof native.auth.oauth>['toAuth']>[0]) => providerHeaders(await native.auth.oauth!.toAuth(credential), { ...headerDefaults, ...(credential.env as Record<string, string> | undefined) }),
  };
  const projectModels = () => {
    const catalog = native.getAllModels?.() ?? native.getModels();
    const projected = toPiProviderRegistration(config, catalog).models ?? [];
    return projected.map((entry) => {
      const item = entry as unknown as Record<string, unknown>;
      const old = catalog.find(model => model.id === item.id && (model.type ?? 'chat') === (item.type ?? 'chat'));
      const helperModel = providerHelper.getModel(id, String(item.id));
      const handwritten = config.models?.some(model => model.id === item.id && (model.type ?? 'chat') === (item.type ?? 'chat'));
      // Catalog headers remain literal; handwritten headers are resolved in
      // the second phase and are not properties of Pi's effective model.
      return { ...helperModel, ...item, provider: id, api: item.api ?? helperModel?.api ?? api, baseUrl: item.baseUrl ?? helperModel?.baseUrl ?? baseUrl, headers: handwritten ? undefined : old?.headers } as AnyModel;
    });
  };
  const overlay: Provider = {
    ...native,
    auth: { ...native.auth, ...(apiKey ? { apiKey } : {}), ...(oauth ? { oauth } : {}) },
    getAllModels: projectModels,
    getModels: () => projectModels().filter(model => isModelType(model, 'chat')),
    stream: (model, context, options) => {
      if (native.chatApis?.includes(model.api) || native.getModels().some(entry => entry.api === model.api)) return native.stream(model, context, options);
      const implementation = getApiProvider(model.api);
      if (!implementation) throw new Error(`No API provider registered for api: ${model.api}`);
      return implementation.stream(model, context, options);
    },
    streamSimple: (model, context, options) => {
      if (native.chatApis?.includes(model.api) || native.getModels().some(entry => entry.api === model.api)) return native.streamSimple(model, context, options);
      const implementation = getApiProvider(model.api);
      if (!implementation) throw new Error(`No API provider registered for api: ${model.api}`);
      return implementation.streamSimple(model, context, options);
    },
    generateImages: (model, context, options) => {
      const implementsApi = native.imageApis?.includes(model.api) || (native.getAllModels?.() ?? []).some(entry => isModelType(entry, 'image') && entry.api === model.api);
      if (implementsApi && native.generateImages) return native.generateImages(model, context, options);
      const implementation = getImagesApiProvider(model.api);
      if (!implementation) throw new Error(`No image API provider registered for api: ${model.api}`);
      return implementation.generateImages(model, context, options);
    },
    classify: (model, context, options) => {
      const implementsApi = native.classifierApis?.includes(model.api) || (native.getAllModels?.() ?? []).some(entry => isModelType(entry, 'classifier') && entry.api === model.api);
      if (implementsApi && native.classify) return native.classify(model, context, options);
      const implementation = getClassifierApiProvider(model.api);
      if (!implementation) throw new Error(`No classifier API provider registered for api: ${model.api}`);
      return implementation.classify(model, context, options);
    },
  };
  pendingOverlays.set(overlay, { state, id, entry: {
    helper: modelHelper, compatibilityHelper, headers: modelHeaders, env: envDefaults,
    setApiKey: apiKey => {
      if (configuredKey === apiKey) return;
      providerHelper.registerProvider(id, { apiKey });
      configuredKey = apiKey;
    },
  } });
  return overlay;
}
