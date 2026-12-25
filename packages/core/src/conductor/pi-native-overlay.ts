import { InMemoryCredentialStore, InMemoryModelsStore, isModelType, type AnyModel, type Provider, type ProviderHeaders } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { getApiProvider } from '@earendil-works/pi-ai/compat';
import type { PiProviderConfig } from './pi-resource-loader.js';
import { toPiProviderRegistration } from './pi-model-registration.js';
import { piConfigContextEnv, piConfigEnvNames } from './pi-config-env.js';

type Registration = Parameters<ModelRuntime['registerProvider']>[1];
type GetAuth = ModelRuntime['getAuth'];
type AuthResult = Awaited<ReturnType<GetAuth>>;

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
  for (const model of config.models ?? []) if (model.headers) modelHeaders.set(model.id, model.headers);
  for (const [modelId, override] of Object.entries(config.modelOverrides ?? {})) {
    if (override.headers) modelHeaders.set(modelId, { ...modelHeaders.get(modelId), ...override.headers });
  }
  const definitions = [...modelHeaders].map(([modelId, headers]) => ({ id: modelId, headers }));
  let modelHelper: ModelRuntime;
  try {
    modelHelper = await helper({ ...(api ? { api } : {}), ...(baseUrl ? { baseUrl } : {}), apiKey: 'fixture', models: definitions as Registration['models'] });
  } catch (error) {
    await providerHelper.dispose();
    throw error;
  }
  const previousDispose = runtime.dispose.bind(runtime);
  runtime.dispose = async () => { await Promise.all([previousDispose(), providerHelper.dispose(), modelHelper.dispose()]); };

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
      if (config.apiKey !== undefined) {
        if (config.apiKey.startsWith('!')) return { type: 'api_key' as const, source: 'configured API key' };
        const env = await piConfigContextEnv([config.apiKey], { env: async name => (await input.ctx.env(name)) ?? envDefaults[name] });
        // Readiness must not execute commands. The helper checks templates with
        // the environment collected from Pi's request auth context.
        const names = piConfigEnvNames([config.apiKey]);
        if (names.some(name => env?.[name] === undefined)) return undefined;
        return { type: 'api_key' as const, source: 'configured API key' };
      }
      if (originalApiKey.check) return originalApiKey.check(input);
      const result = await originalApiKey.resolve(input);
      return result ? { type: 'api_key' as const, source: result.source } : undefined;
    },
    resolve: async (input: Parameters<typeof originalApiKey.resolve>[0]) => {
      const env = await piConfigContextEnv([...headerValues, ...(config.apiKey ? [config.apiKey] : [])], { env: async name => (await input.ctx.env(name)) ?? envDefaults[name] }, input.credential?.env);
      let resolved;
      if (!input.credential && config.apiKey !== undefined) {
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
  const previousGetAuth = runtime.getAuth.bind(runtime);
  runtime.getAuth = (async (target: string | AnyModel, options: { env?: Record<string, string> } = {}) => {
    const result = typeof target === 'string' ? await previousGetAuth(target, options) : await previousGetAuth(target, options);
    if (!result || typeof target === 'string' || target.provider !== id || !modelHeaders.has(target.id)) return result;
    const names = piConfigEnvNames(Object.values(modelHeaders.get(target.id) ?? {}));
    const defaults = Object.fromEntries(names.flatMap(name => envDefaults[name] === undefined ? [] : [[name, envDefaults[name]!]]));
    const extra = await modelHelper.getAuth(target, { apiKey: 'fixture', env: { ...defaults, ...result.env, ...options.env } });
    return { ...result, auth: { ...result.auth, headers: mergeHeaders(result.auth.headers, extra?.auth.headers) } };
  }) as GetAuth;
  return {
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
  };
}
