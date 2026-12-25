import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  ModelRegistry,
  ModelRuntime,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import {
  findEnvKeys,
  getApiProviders,
  getEnvApiKey,
  getModels,
  getProviders,
  type Model,
  type OAuthLoginCallbacks,
} from '@earendil-works/pi-ai/compat';
import { InMemoryCredentialStore, type AuthInteraction, type AuthPrompt, type AuthEvent, type ModelsRefreshOptions, type Provider } from '@earendil-works/pi-ai';
import { radiusProvider } from '@earendil-works/pi-ai/providers/radius';
import { withPiUserRootLock } from './pi-user-root-lock.js';
import {
  canonicalPath,
  getProjectWriteBoundaryPaths,
  isPathWithin,
  isPathWithinAnyRoot,
} from './conductor-path-safety.js';
import {
  loadPiResources,
  normalizePiModelsStore,
  readPiSettingsFile,
  readPiModelsFile,
  readPiModelsStoreFile,
  resolvePiResourceRoots,
  stripJsonComments,
  type PiModelDefinition,
  type PiModelsFile,
  type PiProviderConfig,
  type PiResourceLoaderOptions,
  type PiResources,
  type PiSettingsFile,
} from './pi-resource-loader.js';
import { getPiHeadlessSetting } from './pi-headless-settings.js';
import { createPiModelResolutionRuntime } from './pi-model-resolution.js';
import { validatePiHandwrittenSources } from './pi-model-validation.js';
import { composePiModelLayers } from './pi-model-composition.js';
import { toPiProviderRegistration } from './pi-model-registration.js';
import { PiFileModelsStore } from './pi-models-store.js';
import { createPiStoreOnlyProvider } from './pi-store-only-provider.js';
import { activatePiNativeOverlay, createPiNativeOverlay, removePiNativeOverlay, setPiNativeOverlayApiKey } from './pi-native-overlay.js';
import { emptyPiModelCost } from './pi-model-cost.js';

/** Auth and model services for the Pi conductor's user resource layer. */
export interface PiConductorAuthContext {
  agentDir: string;
  authPath: string;
  modelsPath: string;
  modelRuntime: ModelRuntime;
  modelRegistry: ModelRegistry;
}

export interface PiProviderAuthStatus {
  provider: string;
  configured: boolean;
  source?: string;
  mode?: 'oauth' | 'api_key' | 'command';
  scope?: 'user' | 'project';
  configurationPath?: string;
  /** Configured settings command metadata when it is not the selected source. */
  commandConfiguration?: {
    source: 'settings_json';
    scope: 'user' | 'project';
    path: string;
    effective: boolean;
  };
  label?: string;
}

export interface PiConductorAuthStatus {
  backend: 'pi';
  authPath: string;
  providers: PiProviderAuthStatus[];
}

export interface PiConductorLoginResult {
  backend: 'pi';
  provider: string;
  method: 'api_key' | 'oauth';
  authPath: string;
}

export interface PiConductorLogoutResult {
  backend: 'pi';
  provider: string;
  authPath: string;
}

export interface PiConductorModelListEntry {
  id: string;
  displayName: string;
  provider: string;
  description?: string;
}

export interface PiConductorAuthOptions extends PiResourceLoaderOptions {
  provider?: string;
  modelId?: string;
}

export type PiConductorAuthTarget = 'user' | 'project';

export interface PiConductorCommandAuthResult {
  backend: 'pi';
  provider: string;
  target: PiConductorAuthTarget;
  settingsPath: string;
  cleared?: boolean;
}

type PiOAuthPrompt = Parameters<OAuthLoginCallbacks['onPrompt']>[0] & {
  type: 'text' | 'secret' | 'manual_code';
  signal?: AbortSignal;
};

type PiOAuthManualCodePrompt = {
  message?: string;
  placeholder?: string;
  signal?: AbortSignal;
};

type PiOAuthSelectPrompt = Parameters<OAuthLoginCallbacks['onSelect']>[0] & {
  signal?: AbortSignal;
};

/** Pi prompts carry per-prompt cancellation signals through the CLI callbacks. */
export type PiConductorOAuthLoginCallbacks = Omit<
  OAuthLoginCallbacks,
  'onPrompt' | 'onManualCodeInput' | 'onSelect'
> & {
  onPrompt(prompt: PiOAuthPrompt): Promise<string>;
  onManualCodeInput?(prompt?: PiOAuthManualCodePrompt): Promise<string>;
  onSelect(prompt: PiOAuthSelectPrompt): Promise<string | undefined>;
};

/** Create the Pi 1.x model runtime and registry for the resolved resource roots. */
export async function createPiConductorAuthContext(
  options: PiResourceLoaderOptions,
  resources?: PiResources,
): Promise<PiConductorAuthContext> {
  return createPiConductorAuthContextWithAuthPath(options, resources);
}

async function createPiConductorAuthContextWithAuthPath(
  options: PiResourceLoaderOptions,
  resources: PiResources | undefined,
  runtimeAuthPath?: string,
): Promise<PiConductorAuthContext> {
  const roots = resolvePiResourceRoots(options);
  const authPath = join(roots.agentDir, 'auth.json');
  const modelsPath = join(roots.agentDir, 'models.json');
  const resolvedResources = resources ?? (await loadPiResources(options));
  const modelRuntime = await createPiModelRuntime(
    options,
    resolvedResources,
    runtimeAuthPath ?? authPath,
  );
  return {
    agentDir: roots.agentDir,
    authPath,
    modelsPath,
    modelRuntime,
    modelRegistry: new ModelRegistry(modelRuntime),
  };
}

/** Resolve the provider used by `ensemble auth` from an explicit/default model. */
export async function resolvePiConductorProvider(
  options: PiConductorAuthOptions,
): Promise<string> {
  const resources = await loadPiResources(options);
  const context = await createPiConductorAuthContext(options, resources);
  return resolvePiConductorProviderFromResources(options, resources, context);
}

/** Login to a Pi provider. API-key login persists only in the user auth file. */
export async function loginPiConductor(
  options: PiConductorAuthOptions & {
    apiKey?: string;
    oauthCallbacks?: PiConductorOAuthLoginCallbacks;
  },
): Promise<PiConductorLoginResult> {
  const roots = resolvePiResourceRoots(options);
  const authPath = join(roots.agentDir, 'auth.json');
  const getProtectedProjectRoots = () =>
    getProjectWriteBoundaryPaths(options.cwd, [roots.projectDir]);
  const protectedProjectRoots = await getProtectedProjectRoots();
  const runtimeAuthPath = await resolveSafePiUserAuthPath(authPath, protectedProjectRoots);

  const resources = await loadPiResources(options);
  const context = await createPiConductorAuthContextWithAuthPath(
    options,
    resources,
    runtimeAuthPath,
  );
  const provider = await resolveConductorProviderOrThrow(options, resources, context);
  const oauthProvider = Boolean(context.modelRuntime.getProvider(provider)?.auth.oauth);

  if (oauthProvider && options.apiKey === undefined) {
    if (!options.oauthCallbacks) {
      throw new Error(
        `Pi provider "${provider}" uses OAuth. Run this command from a TTY so the OAuth login flow can interact with you.`,
      );
    }
    // Pi 1.2.0's OpenAI ChatGPT OAuth is the only built-in flow that requests
    // a device ID. Other providers must not depend on user settings being writable.
    const requiresDeviceId = provider === 'openai';
    const settingsPath = join(roots.agentDir, 'settings.json');
    let loginOptions: { getDeviceId: () => string } | undefined;
    if (requiresDeviceId) {
      const deviceId = await withPiUserRootLock(
        roots.agentDir,
        options.cwd,
        [roots.projectDir],
        async () => {
          // The hardlink split is a settings write too; keep it in the same
          // read/create/persist transaction as the device ID.
          await ensurePiUserSettingsSafeForOAuth(
            settingsPath,
            await getProtectedProjectRoots(),
          );
          const securedAuthPath = await ensurePrivatePiUserAuthFile(
            context.authPath,
            await getProtectedProjectRoots(),
          );
          if (securedAuthPath !== runtimeAuthPath) {
            throw new Error(
              'Pi user auth.json target changed while preparing OAuth login; no credentials were written. Retry login after checking the auth.json symlink.',
            );
          }
          const settingsManager = SettingsManager.create(
            options.cwd,
            roots.agentDir,
          );
          const deviceId = settingsManager.getOrCreateDeviceId();
          await settingsManager.flush();
          const settingsErrors = settingsManager
            .drainErrors()
            .filter(({ scope }) => scope === 'global');
          if (settingsErrors.length > 0) {
            const details = settingsErrors
              .map(({ error }) => error.message)
              .join('; ');
            throw new Error(
              `Failed to persist the Pi OAuth device ID to user settings.json; OAuth login was not started: ${details}`,
            );
          }
          return deviceId;
        },
      );
      loginOptions = {
        getDeviceId: () => deviceId,
      };
    } else {
      const securedAuthPath = await ensurePrivatePiUserAuthFile(
        context.authPath,
        await getProtectedProjectRoots(),
      );
      if (securedAuthPath !== runtimeAuthPath) {
        throw new Error(
          'Pi user auth.json target changed while preparing OAuth login; no credentials were written. Retry login after checking the auth.json symlink.',
        );
      }
    }
    await context.modelRuntime.login(
      provider,
      'oauth',
      toPiAuthInteraction(options.oauthCallbacks),
      loginOptions,
    );
    return {
      backend: 'pi',
      provider,
      method: 'oauth',
      authPath: context.authPath,
    };
  }

  const apiKey = options.apiKey?.trim();
  if (!apiKey) {
    throw new Error(
      `Pi provider "${provider}" requires an API key. Use --api-key-prompt from a TTY or --api-key-stdin with piped input to store one, or set ${formatPiProviderEnvHint(provider)} for request-time authentication.`,
    );
  }
  await writePiApiKey(
    context.authPath,
    await getProtectedProjectRoots(),
    provider,
    apiKey,
  );
  await context.modelRuntime.setRuntimeApiKey(provider, apiKey);
  return {
    backend: 'pi',
    provider,
    method: 'api_key',
    authPath: context.authPath,
  };
}

/** Whether the selected Pi provider exposes Pi's native OAuth login flow. */
export async function isPiConductorOAuthProvider(
  options: PiConductorAuthOptions,
): Promise<boolean> {
  const resources = await loadPiResources(options);
  const context = await createPiConductorAuthContext(options, resources);
  const provider = await resolveConductorProviderOrThrow(options, resources, context);
  return Boolean(context.modelRuntime.getProvider(provider)?.auth.oauth);
}

/** Pi's known chat protocol types (`KnownApi` in `@earendil-works/pi-ai`). */
export const PI_KNOWN_APIS = [
  'openai-completions',
  'mistral-conversations',
  'openai-responses',
  'azure-openai-responses',
  'openai-codex-responses',
  'anthropic-messages',
  'bedrock-converse-stream',
  'google-generative-ai',
  'google-vertex',
  'pi-messages',
] as const;

export interface PiConductorProviderListEntry {
  id: string;
  name: string;
  baseUrl?: string;
  auth: { apiKey: boolean; oauth: boolean };
  /** Protocol types (`api`) derived from this provider's models. */
  apis: string[];
}

/** List Pi providers from the internal runtime API (no store scanning). */
export async function listPiConductorProviders(
  options: PiConductorAuthOptions,
): Promise<PiConductorProviderListEntry[]> {
  const resources = await loadPiResources(options);
  const context = await createPiConductorAuthContext(options, resources);
  const providers = context.modelRuntime.getProviders();
  return providers
    .map((provider) => {
      const apis = new Set<string>();
      for (const model of provider.getModels()) {
        if (typeof model.api === 'string' && model.api.trim() !== '') apis.add(model.api);
      }
      return {
        id: provider.id,
        name: provider.name,
        ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
        auth: {
          apiKey: Boolean(provider.auth.apiKey),
          oauth: Boolean(provider.auth.oauth),
        },
        apis: [...apis].sort(),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Ensure the Pi cache exists without using persistent credentials or network access. */
export async function ensurePiModelsStore(options: PiResourceLoaderOptions): Promise<string> {
  const roots = resolvePiResourceRoots(options);
  const storePath = join(roots.agentDir, 'models-store.json');
  const assertSafe = async () => {
    const protectedRoots = await getProjectWriteBoundaryPaths(options.cwd, [roots.projectDir]);
    if (await isPathWithinAnyRoot(roots.agentDir, protectedRoots) ||
        await isPathWithinAnyRoot(storePath, protectedRoots)) {
      throw new Error('Refusing to create Pi user model store inside a project-owned resource.');
    }
  };
  await assertSafe();
  await mkdir(roots.agentDir, { recursive: true, mode: 0o700 });
  await withPiUserRootLock(roots.agentDir, options.cwd, [roots.projectDir], async () => {
    await assertSafe();
    let raw: string | undefined;
    try {
      raw = await readFile(storePath, 'utf8');
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    if (raw !== undefined) {
      validatePiModelsStore(raw, storePath);
      return;
    }
    const scratch = await mkdtemp(join(roots.agentDir, '.models-store-init-'));
    try {
      const runtime = await createPiModelResolutionRuntime({
        credentials: new InMemoryCredentialStore(),
        modelsPath: join(scratch, 'models.json'),
        modelsStorePath: join(scratch, 'models-store.json'),
        allowModelNetwork: false,
        refreshOnCreate: false,
        restoreStoredCatalog: false,
      });
      const result = await runtime.refresh({ providers: ['openai'], allowNetwork: false });
      if (result.aborted || result.errors.size > 0) {
        throw new Error('Pi could not initialize the model store offline.');
      }
      const scratchStore = join(scratch, 'models-store.json');
      validatePiModelsStore(await readFile(scratchStore, 'utf8'), scratchStore);
      await assertSafe();
      try {
        await link(scratchStore, storePath);
      } catch (error) {
        if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST')) throw error;
      }
      validatePiModelsStore(await readFile(storePath, 'utf8'), storePath);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  return storePath;
}

function validatePiModelsStore(raw: string, path: string): void {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`Pi model store ${path} is invalid JSON; it was left unchanged.`);
  }
  if (!isRecord(value) || Object.values(value).some((entry) =>
    !isRecord(entry) || !Array.isArray(entry.models))) {
    throw new Error(`Pi model store ${path} has an invalid format; it was left unchanged.`);
  }
}

/** Setup candidates are cached providers plus the Pi runtime's built-ins. */
export async function listPiSetupProviders(
  options: PiResourceLoaderOptions,
): Promise<PiConductorProviderListEntry[]> {
  const storePath = await ensurePiModelsStore(options);
  const raw = await readFile(storePath, 'utf8');
  validatePiModelsStore(raw, storePath);
  const store = JSON.parse(raw) as Record<string, { models: Array<{ api?: unknown }> }>;
  // Resolve through the unified module with the real agentDir premises
  // (models.json + store), so providers defined only in models.json are
  // listed too. Unauthenticated providers are still enumerated by Pi.
  const runtime = await createPiModelResolutionRuntime({
    credentials: new InMemoryCredentialStore(),
    agentDir: resolvePiResourceRoots(options).agentDir,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const candidates = new Map<string, PiConductorProviderListEntry>();
  for (const provider of runtime.getProviders()) {
    const apis = provider.getModels().map((model) => model.api).filter(Boolean);
    candidates.set(provider.id, {
      id: provider.id,
      name: provider.name,
      ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
      auth: { apiKey: Boolean(provider.auth.apiKey), oauth: Boolean(provider.auth.oauth) },
      apis: [...new Set(apis)].sort(),
    });
  }
  for (const [id, entry] of Object.entries(store)) {
    const existing = candidates.get(id);
    const apis = entry.models.flatMap((model) =>
      isRecord(model) && typeof model.api === 'string' ? [model.api] : []);
    if (existing) {
      existing.apis = [...new Set([...existing.apis, ...apis])].sort();
    } else {
      candidates.set(id, { id, name: id, auth: { apiKey: false, oauth: false }, apis: [...new Set(apis)].sort() });
    }
  }
  return [...candidates.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Registry-backed API suggestions, not a complete protocol compatibility list. */
export function listPiSetupApis(): string[] {
  const registered = getApiProviders().map((provider) => provider.api).filter(Boolean);
  return [...new Set(registered.length ? registered : PI_KNOWN_APIS)].sort();
}

/** Update a user models/settings document under the existing user-root lock. */
export async function updatePiUserModelDocument<T>(
  options: PiResourceLoaderOptions & { target?: 'user' | 'project' },
  file: 'models.json' | 'settings.json',
  update: (document: Record<string, unknown>) => { result: T; changed: boolean },
): Promise<{ result: T; path: string }> {
  if (options.target !== undefined && options.target !== 'user') throw new Error('Models commands may write only user Pi resources.');
  const roots = resolvePiResourceRoots(options);
  const path = join(roots.agentDir, file);
  const assertSafe = async () => {
    const protectedRoots = await getProjectWriteBoundaryPaths(options.cwd, [roots.projectDir]);
    if (await isPathWithinAnyRoot(roots.agentDir, protectedRoots) || await isPathWithinAnyRoot(path, protectedRoots)) {
      throw new Error('Refusing to write Pi user models inside a project-owned resource.');
    }
  };
  await assertSafe();
  await mkdir(roots.agentDir, { recursive: true, mode: 0o700 });
  return withPiUserRootLock(roots.agentDir, options.cwd, [roots.projectDir], async () => {
    await assertSafe();
    const target = await canonicalPath(path);
    let document: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(stripJsonComments(await readFile(target, 'utf8')));
      if (!isRecord(parsed)) throw new Error(`Pi ${file} must be an object.`);
      document = parsed;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    const { result, changed } = update(document);
    if (changed) {
      await assertSafe();
      await atomicWritePrivatePiUserFile(target, `${JSON.stringify(document, null, 2)}\n`);
    }
    return { result, path };
  });
}

/** Persist a fully qualified model so model IDs containing slashes remain intact. */
export async function selectPiUserModel(options: PiResourceLoaderOptions & { provider: string; modelId: string; target?: 'user' | 'project' }) {
  const { provider, modelId } = options;
  if (!provider || /[\s/]/.test(provider) || !modelId.trim()) throw new Error('Specify a non-empty provider/model.');
  return updatePiUserModelDocument(options, 'settings.json', (settings) => {
    settings.defaultProvider = provider;
    settings.defaultModel = `${provider}/${modelId}`;
    return { result: { provider, modelId }, changed: true };
  });
}

/** Remove only an individual model definition from user models.json. */
export async function removePiUserModel(options: PiResourceLoaderOptions & { provider: string; modelId: string; target?: 'user' | 'project' }) {
  if (!options.provider?.trim() || !options.modelId?.trim()) throw new Error('Specify a provider and model ID.');
  return updatePiUserModelDocument(options, 'models.json', (document) => {
    const providers = document.providers;
    if (!isRecord(providers) || !isRecord(providers[options.provider])) throw new Error('User model definition not found.');
    const provider = providers[options.provider];
    if (!Array.isArray(provider.models)) throw new Error('User model definition not found.');
    const models = provider.models.filter((model: unknown) => !isRecord(model) || model.id !== options.modelId);
    if (models.length === provider.models.length) throw new Error('User model definition not found.');
    provider.models = models;
    return { result: { provider: options.provider, modelId: options.modelId }, changed: true };
  });
}

/** Explicitly refresh Pi's user model cache; provider errors are returned without secret-bearing messages. */
export async function syncPiModelsStore(options: PiResourceLoaderOptions & { provider?: string }) {
  const storePath = await ensurePiModelsStore(options);
  const roots = resolvePiResourceRoots(options);
  return withPiUserRootLock(roots.agentDir, options.cwd, [roots.projectDir], async () => {
    const protectedRoots = await getProjectWriteBoundaryPaths(options.cwd, [roots.projectDir]);
    const modelsPath = join(roots.agentDir, 'models.json');
    if (await isPathWithinAnyRoot(storePath, protectedRoots) || await isPathWithinAnyRoot(modelsPath, protectedRoots)) {
      throw new Error('Refusing to refresh Pi user models inside a project-owned resource.');
    }
    const beforeRaw = await readFile(storePath, 'utf8');
    validatePiModelsStore(beforeRaw, storePath);
    const storeTarget = await canonicalPath(storePath);
    const storeDetails = await lstat(storeTarget);
    if (!storeDetails.isFile()) throw new Error('Pi model store must be a regular file.');
    if (storeDetails.nlink > 1) {
      if (await isPathWithinAnyRoot(storePath, await getProjectWriteBoundaryPaths(options.cwd, [roots.projectDir]))) throw new Error('Pi model store entered a project-owned resource.');
      await atomicWritePrivatePiUserFile(storeTarget, beforeRaw);
    }
    const authPath = await ensurePrivatePiUserAuthFile(join(roots.agentDir, 'auth.json'), protectedRoots);
    const before = JSON.parse(beforeRaw) as Record<string, unknown>;
    const runtime = await createPiModelResolutionRuntime({ authPath, modelsPath, modelsStorePath: storePath, allowModelNetwork: true, refreshOnCreate: false, restoreStoredCatalog: false });
    if (runtime.getError()) throw new Error('Could not load Pi models.json for store refresh.');
    if (options.provider && !runtime.getProvider(options.provider)) throw new Error(`Unknown Pi provider: ${options.provider}`);
    const resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false });
    const network = process.env.PI_OFFLINE === undefined;
    let result;
    try {
      await applyPiRuntimeAuthOverrides(runtime, resources, options.env ?? process.env);
      for (const provider of options.provider ? [options.provider] : runtime.getProviders().map((entry) => entry.id)) {
        await preparePiConductorCommandAuthForRequest({ modelRuntime: runtime, resources, provider, env: options.env });
        if (hasPiConductorCommandCredential(resources, provider, options.env ?? process.env)) {
          try {
            if (!await runtime.getAuth(provider)) throw formatPiCommandResolutionError();
          } catch {
            throw formatPiCommandResolutionError();
          }
        }
      }
      result = await runtime.refresh({ ...(options.provider ? { providers: [options.provider] } : {}), allowNetwork: network, force: true });
    } finally {
      await runtime.settleCredentialWrites();
    }
    const raw = await readFile(storePath, 'utf8');
    validatePiModelsStore(raw, storePath);
    const after = JSON.parse(raw) as Record<string, { models: unknown[] }>;
    const providers = Object.keys(after).sort();
    const refreshed = providers.filter((id) => JSON.stringify(after[id]) !== JSON.stringify(before[id]));
    const modelCount = Object.values(after).reduce((count, entry) => count + entry.models.length, 0);
    return { path: storePath, providers, refreshed, modelCount, errors: [...result.errors.keys()].sort(), runtimeError: Boolean(runtime.getError()), aborted: result.aborted, network };
  });
}

export interface PiConductorProviderDeclaration {
  providerId: string;
  api: string;
  baseUrl?: string;
  name?: string;
}

export interface PiConductorProviderDeclarationResult {
  backend: 'pi';
  provider: string;
  modelsPath: string;
}

/**
 * Declare a custom provider in the user-layer `models.json`.
 * Existing handwritten entries are preserved; only missing fields are filled.
 */
export async function declarePiConductorProvider(
  options: PiConductorAuthOptions & PiConductorProviderDeclaration,
): Promise<PiConductorProviderDeclarationResult> {
  const providerId = options.providerId?.trim();
  if (!providerId || /[\s/]/.test(providerId)) {
    throw new Error('Custom Pi provider ID must be a single non-empty token without spaces or "/".');
  }
  const api = options.api?.trim();
  if (!api) throw new Error('Custom Pi provider protocol type (api) must not be empty.');
  const baseUrl = options.baseUrl?.trim() || undefined;
  const name = options.name?.trim() || undefined;

  const roots = resolvePiResourceRoots(options);
  const modelsPath = join(roots.agentDir, 'models.json');
  const protectedRoots = await getProjectWriteBoundaryPaths(options.cwd, [roots.projectDir]);
  if (roots.agentDir !== roots.projectDir && (await isPathWithinAnyRoot(modelsPath, protectedRoots))) {
    throw new Error(`Refusing to write user Pi models.json at ${modelsPath} inside a project-owned resource.`);
  }
  await mkdir(roots.agentDir, { recursive: true, mode: 0o700 });
  await withPiUserRootLock(roots.agentDir, options.cwd, [roots.projectDir], async () => {
    const currentProtected = await getProjectWriteBoundaryPaths(options.cwd, [roots.projectDir]);
    if (await isPathWithinAnyRoot(modelsPath, currentProtected)) {
      throw new Error(`Refusing to write user Pi models.json at ${modelsPath} inside a project-owned resource.`);
    }
    const targetPath = await canonicalPath(modelsPath);
    let store: unknown;
    try {
      const raw = await readFile(join(roots.agentDir, 'models-store.json'), 'utf8');
      validatePiModelsStore(raw, join(roots.agentDir, 'models-store.json'));
      store = JSON.parse(raw);
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    if (isRecord(store) && Object.prototype.hasOwnProperty.call(store, providerId)) {
      throw new Error(`Pi provider "${providerId}" already exists in the model store.`);
    }
    let models: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(targetPath, 'utf8'));
      if (!isRecord(parsed)) throw new Error(`Pi models.json at ${modelsPath} must be an object; the file was left unchanged.`);
      models = parsed;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    const existingProviders = models.providers;
    if (existingProviders !== undefined && !isRecord(existingProviders)) {
      throw new Error('Pi models.json providers must be an object; the file was left unchanged.');
    }
    const providers: Record<string, unknown> = { ...(existingProviders as Record<string, unknown> | undefined) };
    const existingEntry = providers[providerId];
    if (existingEntry !== undefined && !isRecord(existingEntry)) {
      throw new Error(`Pi models.json provider "${providerId}" must be an object; the file was left unchanged.`);
    }
    const entry: Record<string, unknown> = { ...(existingEntry as Record<string, unknown> | undefined) };
    if (entry.api === undefined) entry.api = api;
    if (entry.baseUrl === undefined && baseUrl) entry.baseUrl = baseUrl;
    if (entry.name === undefined && name) entry.name = name;
    Object.defineProperty(providers, providerId, { configurable: true, enumerable: true, writable: true, value: entry });
    await atomicWritePrivatePiUserFile(targetPath, `${JSON.stringify({ ...models, providers }, null, 2)}\n`);
  });
  return { backend: 'pi', provider: providerId, modelsPath };
}

/** Remove a Pi provider's user-layer credential. */
export async function logoutPiConductor(
  options: PiConductorAuthOptions,
): Promise<PiConductorLogoutResult> {
  const roots = resolvePiResourceRoots(options);
  const authPath = join(roots.agentDir, 'auth.json');
  const protectedProjectRoots = await getProjectWriteBoundaryPaths(options.cwd, [
    roots.projectDir,
  ]);
  const runtimeAuthPath = await resolveSafePiUserAuthPath(authPath, protectedProjectRoots);

  const resources = await loadPiResources(options);
  const context = await createPiConductorAuthContextWithAuthPath(
    options,
    resources,
    runtimeAuthPath,
  );
  const provider = await resolveConductorProviderOrThrow(options, resources, context);
  const securedAuthPath = await ensurePrivatePiUserAuthFile(
    context.authPath,
    await getProjectWriteBoundaryPaths(options.cwd, [roots.projectDir]),
  );
  if (securedAuthPath !== runtimeAuthPath) {
    throw new Error(
      'Pi user auth.json target changed while preparing logout; no credentials were written. Retry after checking the auth.json symlink.',
    );
  }
  await context.modelRuntime.logout(provider);
  return {
    backend: 'pi',
    provider,
    authPath: context.authPath,
  };
}

/** Register a Pi `!command` in the selected settings.json apiKeys entry. */
export async function setPiConductorCommandAuth(
  options: PiConductorAuthOptions & {
    command: string;
    target?: PiConductorAuthTarget;
  },
): Promise<PiConductorCommandAuthResult> {
  const provider = requireCommandAuthProvider(options.provider);
  validatePiCommandCredential(options.command);
  const target = requireCommandAuthTarget(options.target);
  const roots = resolvePiResourceRoots(options);
  const settingsPath = join(
    target === 'project' ? roots.projectDir : roots.agentDir,
    'settings.json',
  );

  const userSettingsPath = join(roots.agentDir, 'settings.json');
  const projectSettingsPath = join(roots.projectDir, 'settings.json');
  const [userSettings, projectSettings] = await Promise.all([
    readPiSettingsFile(userSettingsPath),
    roots.agentDir === roots.projectDir
      ? Promise.resolve(undefined)
      : readPiSettingsFile(projectSettingsPath),
  ]);
  const effectiveScalarApiKey =
    projectSettings !== undefined &&
    Object.prototype.hasOwnProperty.call(projectSettings, 'apiKey')
    ? projectSettings.apiKey
    : userSettings.apiKey;
  if (typeof effectiveScalarApiKey === 'string') {
    throw new Error(
      'Pi settings apiKey takes precedence over apiKeys[provider]; remove or change the scalar setting before registering a provider command.',
    );
  }
  if (
    target === 'user' &&
    roots.agentDir !== roots.projectDir &&
    isRecord(projectSettings?.apiKeys) &&
    Object.prototype.hasOwnProperty.call(projectSettings.apiKeys, provider)
  ) {
    throw new Error(
      'Project Pi settings already define apiKeys for this provider; use --target project to update that entry.',
    );
  }

  if (target === 'user') {
    const protectedProjectRoots = await getProjectWriteBoundaryPaths(
      options.cwd,
      [roots.projectDir],
    );
    if (await isPathWithinAnyRoot(settingsPath, protectedProjectRoots)) {
      throw new Error(
        'Refusing to write user Pi settings.json inside a project-owned resource.',
      );
    }
    await mkdir(roots.agentDir, { recursive: true, mode: 0o700 });
    await withPiUserRootLock(
      roots.agentDir,
      options.cwd,
      [roots.projectDir],
      async () => {
        const currentProjectRoots = await getProjectWriteBoundaryPaths(
          options.cwd,
          [roots.projectDir],
        );
        const targetPath = await resolveSafePiUserSettingsPath(
          settingsPath,
          currentProjectRoots,
        );
        await writePiSettingsCommand(targetPath, provider, options.command);
      },
    );
  } else {
    await mkdir(roots.projectDir, { recursive: true });
    const targetPath = await resolveSafePiProjectSettingsPath(
      settingsPath,
      roots.projectDir,
    );
    await writePiSettingsCommand(targetPath, provider, options.command);
  }

  return { backend: 'pi', provider, target, settingsPath };
}

/** Remove only a command value from the selected settings.json apiKeys entry. */
export async function clearPiConductorCommandAuth(
  options: PiConductorAuthOptions & { target?: PiConductorAuthTarget },
): Promise<PiConductorCommandAuthResult> {
  const provider = requireCommandAuthProvider(options.provider);
  const target = requireCommandAuthTarget(options.target);
  const roots = resolvePiResourceRoots(options);
  const targetRoot = target === 'project' ? roots.projectDir : roots.agentDir;
  const settingsPath = join(targetRoot, 'settings.json');

  if (target === 'user') {
    const protectedProjectRoots = await getProjectWriteBoundaryPaths(
      options.cwd,
      [roots.projectDir],
    );
    if (await isPathWithinAnyRoot(settingsPath, protectedProjectRoots)) {
      throw new Error(
        'Refusing to update user Pi settings.json inside a project-owned resource.',
      );
    }
    if (!(await pathExists(roots.agentDir))) {
      return { backend: 'pi', provider, target, settingsPath, cleared: false };
    }
    const cleared = await withPiUserRootLock(
      roots.agentDir,
      options.cwd,
      [roots.projectDir],
      async () => {
        const currentProjectRoots = await getProjectWriteBoundaryPaths(
          options.cwd,
          [roots.projectDir],
        );
        const targetPath = await resolveSafePiUserSettingsPath(
          settingsPath,
          currentProjectRoots,
        );
        return clearPiSettingsCommand(targetPath, provider);
      },
    );
    return { backend: 'pi', provider, target, settingsPath, cleared };
  }

  if (!(await pathExists(roots.projectDir))) {
    return { backend: 'pi', provider, target, settingsPath, cleared: false };
  }
  const targetPath = await resolveSafePiProjectSettingsPath(
    settingsPath,
    roots.projectDir,
  );
  const cleared = await clearPiSettingsCommand(targetPath, provider);
  return { backend: 'pi', provider, target, settingsPath, cleared };
}

/** Return non-secret Pi auth metadata for the selected/default provider. */
export async function getPiConductorAuthStatus(
  options: PiConductorAuthOptions,
): Promise<PiConductorAuthStatus> {
  const resources = await loadPiResources(options);
  const context = await createPiConductorAuthContext(options, resources);
  const providers = await resolveStatusProviders(options, resources, context);
  return {
    backend: 'pi',
    authPath: context.authPath,
    providers: providers.map((provider) =>
      getPiProviderAuthStatus(provider, context, resources, options.env ?? process.env),
    ),
  };
}

/** List only Pi models whose provider has usable configured auth. */
export async function listPiConductorModels(
  options: PiConductorAuthOptions = { cwd: process.cwd() },
): Promise<PiConductorModelListEntry[]> {
  const resources = await loadPiResources(options);
  const context = await createPiConductorAuthContext(options, resources);
  const requestedProvider =
    normalizeProvider(options.provider) ?? providerFromModelId(options.modelId);
  const entries = new Map<string, PiConductorModelListEntry>();

  // Filter the complete Pi 1.x runtime catalog through the merged
  // project-over-user auth view before listing models.
  for (const model of context.modelRegistry.getAll()) {
    if (requestedProvider && model.provider !== requestedProvider) continue;
    if (!hasPiProviderAuth(model.provider, context, resources, options.env ?? process.env)) {
      continue;
    }
    addPiModelEntry(entries, model);
  }

  // The runtime is built from the merged models resource, so custom models are
  // already included in the registry above.

  const result = [...entries.values()].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
  if (result.length === 0) {
    const providerHint = requestedProvider ? ` for provider "${requestedProvider}"` : '';
    throw new Error(
      `No authenticated Pi models are available${providerHint}. ` +
        `Run ensemble auth login --provider <provider>, set provider credentials in ${context.agentDir}, ` +
        'or configure a provider environment variable.',
    );
  }
  return result;
}

/** Resolve a key while retaining project-over-user auth precedence. */
export async function resolvePiConductorApiKey(options: {
  modelRuntime: ModelRuntime;
  resources: Pick<PiResources, 'roots' | 'authLayers' | 'settings' | 'models'>;
  provider: string;
  explicitApiKey?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<string | undefined> {
  const env = options.env ?? process.env;
  if (options.explicitApiKey !== undefined) return options.explicitApiKey;

  // A project auth file intentionally remains above the user auth layer. When
  // both roots point at the same file, ModelRuntime is the canonical reader so
  // OAuth refresh is not bypassed by the resource-layer compatibility parser.
  const projectEntry = options.resources.authLayers.at(-1)?.[options.provider];
  const projectKey =
    options.resources.roots.agentDir !== options.resources.roots.projectDir
      ? resolvePiAuthEntry(projectEntry, env)
      : undefined;
  const settingsKey = resolvePiSettingsApiKey(
    options.resources.settings,
    options.provider,
    env,
  );
  const modelsKey = resolvePiModelsApiKey(
    options.resources.models.providers[options.provider],
    env,
  );

  if (options.resources.roots.agentDir !== options.resources.roots.projectDir) {
    if (isPiOAuthAuthEntry(projectEntry)) {
      throw new Error(formatProjectOAuthAuthError(options.provider));
    }
    if (projectKey !== undefined && !isPiCommandConfigValue(projectKey)) {
      return projectKey;
    }
    if (projectKey !== undefined) {
      // A project auth entry intentionally outranks the user credential. Use
      // the Pi resolver through an isolated provider id so ModelRuntime does
      // not select the lower-precedence user auth.json entry first.
      return resolvePiProjectCommandApiKey(
        options.modelRuntime,
        options.provider,
        projectKey,
      );
    }
  }

  // Pi resolves command references from the provider configuration at request
  // time. Settings/auth are loaded by ensemble rather than Pi's resource
  // loader, so register command references through the same public runtime API
  // before asking the runtime for the request credential. Project auth keeps
  // its higher precedence over settings and models.
  if (settingsKey !== undefined && isPiCommandConfigValue(settingsKey)) {
    registerPiRuntimeCommandIfChanged(options.modelRuntime, options.provider, settingsKey);
  } else if (modelsKey !== undefined && isPiCommandConfigValue(modelsKey)) {
    registerPiRuntimeCommandIfChanged(options.modelRuntime, options.provider, modelsKey);
  }
  // ModelRuntime owns the Pi 1.x credential store, OAuth refresh, and locking.
  // Resolve it on every request instead of capturing the key at construction.
  try {
    const runtimeAuth = await options.modelRuntime.getAuth(options.provider);
    if (runtimeAuth?.auth.apiKey !== undefined) return runtimeAuth.auth.apiKey;
  } catch {
    // Non-command references can still use the ensemble fallback chain. A
    // command reference is reported below without preserving the raw error.
  }

  const commandKey = [settingsKey, modelsKey].find(
    (value): value is string => value !== undefined && isPiCommandConfigValue(value),
  );
  if (commandKey !== undefined) {
    throw formatPiCommandResolutionError();
  }

  if (settingsKey !== undefined) return settingsKey;

  if (modelsKey !== undefined) return modelsKey;

  return getEnvApiKey(options.provider, toProviderEnv(env));
}

/** Prepare configured Pi commands when a provider request asks ModelRuntime for auth. */
export async function preparePiConductorCommandAuthForRequest(options: {
  modelRuntime: ModelRuntime;
  resources: Pick<PiResources, 'roots' | 'authLayers' | 'settings' | 'models'>;
  provider: string;
  env?: NodeJS.ProcessEnv;
}): Promise<void> {
  const env = options.env ?? process.env;
  const projectEntry = options.resources.authLayers.at(-1)?.[options.provider];
  const projectKey =
    options.resources.roots.agentDir !== options.resources.roots.projectDir
      ? resolvePiAuthEntry(projectEntry, env)
      : undefined;

  if (options.resources.roots.agentDir !== options.resources.roots.projectDir) {
    if (isPiOAuthAuthEntry(projectEntry)) {
      throw new Error(formatProjectOAuthAuthError(options.provider));
    }
    if (projectKey !== undefined) {
      if (isPiCommandConfigValue(projectKey)) {
        await resolvePiProjectCommandApiKey(
          options.modelRuntime,
          options.provider,
          projectKey,
        );
      }
      // Any project auth entry remains above user/settings/model credentials.
      return;
    }
  }

  const settingsKey = resolvePiSettingsApiKey(
    options.resources.settings,
    options.provider,
    env,
  );
  const modelsKey = resolvePiModelsApiKey(
    options.resources.models.providers[options.provider],
    env,
  );
  if (settingsKey !== undefined && isPiCommandConfigValue(settingsKey)) {
    registerPiRuntimeCommandIfChanged(options.modelRuntime, options.provider, settingsKey);
  } else if (modelsKey !== undefined && isPiCommandConfigValue(modelsKey)) {
    registerPiRuntimeCommandIfChanged(options.modelRuntime, options.provider, modelsKey);
  }
}

function registerPiRuntimeCommandIfChanged(runtime: ModelRuntime, provider: string, apiKey: string): void {
  if (setPiNativeOverlayApiKey(runtime, provider, apiKey)) return;
  if (runtime.getRegisteredProviderConfig(provider)?.apiKey === apiKey) return;
  runtime.registerProvider(provider, { apiKey });
}

/** Whether resolving this provider's configured Pi credential can run a command. */
export function hasPiConductorCommandCredential(
  resources: Pick<
    PiResources,
    'roots' | 'authLayers' | 'settings' | 'models'
  >,
  provider: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (resources.roots.agentDir !== resources.roots.projectDir) {
    const projectEntry = resources.authLayers.at(-1)?.[provider];
    if (isPiOAuthAuthEntry(projectEntry)) return false;
    const projectKey = resolvePiAuthEntry(projectEntry, env);
    if (projectKey !== undefined) return isPiCommandConfigValue(projectKey);
  }

  const settingsKey = resolvePiSettingsApiKey(resources.settings, provider, env);
  if (settingsKey !== undefined) return isPiCommandConfigValue(settingsKey);

  const modelsKey = resolvePiModelsApiKey(resources.models.providers[provider], env);
  return modelsKey !== undefined && isPiCommandConfigValue(modelsKey);
}

/** Return whether a provider has configured auth without exposing its value. */
export function hasPiProviderAuth(
  provider: string,
  context: PiConductorAuthContext,
  resources: Pick<
    PiResources,
    | 'roots'
    | 'authLayers'
    | 'settings'
    | 'settingsLayers'
    | 'models'
    | 'modelsLayers'
  >,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const status = getPiProviderAuthStatus(provider, context, resources, env);
  return status.configured;
}

/** Readiness check used by CLI/e2e guards without executing configured commands. */
export async function hasPiConductorAuth(options: PiConductorAuthOptions): Promise<boolean> {
  const env = options.env ?? process.env;
  const roots = resolvePiResourceRoots(options);
  const userAuth = readPiJsonSync(join(roots.agentDir, 'auth.json'));
  const projectAuth = readPiJsonSync(join(roots.projectDir, 'auth.json'));
  const settings = readPiSettingsSync(roots);
  const models = readPiModelsForReadiness(roots);
  const selection = resolvePiConductorSelectionSync(options, settings, models, userAuth);

  if (selection.provider) {
    return hasPiProviderAuthSync({
      provider: selection.provider,
      roots,
      userAuth,
      projectAuth,
      settings,
      models,
      env,
    });
  }

  // A configured model that cannot be mapped to one provider is not a
  // usable conductor selection, even if another provider happens to have
  // credentials.
  if (selection.modelId) return false;

  return hasAnyPiConductorAuthSync({
    roots,
    userAuth,
    projectAuth,
    settings,
    models,
    env,
  });
}

interface PiConductorSelection {
  provider?: string;
  modelId?: string;
}

interface PiConductorAuthSyncContext {
  roots: ReturnType<typeof resolvePiResourceRoots>;
  userAuth: Record<string, any> | undefined;
  projectAuth: Record<string, any> | undefined;
  settings: PiSettingsFile;
  models: PiModelsFile;
  env: NodeJS.ProcessEnv;
}

/**
 * Mirror PiConductorAgent's synchronous provider/model selection for guards.
 * The async agent receives the same merged settings and model layers.
 */
function resolvePiConductorSelectionSync(
  options: PiConductorAuthOptions,
  settings: PiSettingsFile,
  models: PiModelsFile,
  userAuth: Record<string, any> | undefined,
): PiConductorSelection {
  const requestedModel = normalizeModelId(options.modelId);
  const configuredModel = normalizeModelId(
    firstString(
      getPiHeadlessSetting(settings, 'defaultModel', 'model-selection'),
      getPiHeadlessSetting(settings, 'model', 'model-selection'),
      getPiHeadlessSetting(settings, 'modelId', 'model-selection'),
    ),
  );
  const selectedModel = requestedModel ?? configuredModel;
  let provider = normalizeProvider(options.provider);
  let modelId = selectedModel;

  if (selectedModel?.includes('/')) {
    const separator = selectedModel.indexOf('/');
    if (!provider) {
      provider = normalizeProvider(selectedModel.slice(0, separator));
    }
    modelId = normalizeModelId(selectedModel.slice(separator + 1));
  }

  if (!provider) {
    provider = normalizeProvider(
      getPiHeadlessSetting(settings, 'defaultProvider', 'model-selection'),
    );
  }

  if (!provider && modelId) {
    const matches = new Set<string>();
    for (const model of knownPiModelsSync(models, userAuth)) {
      if (model.id === modelId) matches.add(model.provider);
    }
    for (const [candidate, config] of Object.entries(models.providers)) {
      if (config.models?.some((model) => model.id === modelId)) {
        matches.add(candidate);
      }
    }
    if (matches.size === 1) provider = [...matches][0];
  }

  return {
    ...(provider ? { provider } : {}),
    ...(modelId ? { modelId } : {}),
  };
}

function hasPiProviderAuthSync(
  options: PiConductorAuthSyncContext & { provider: string },
): boolean {
  const projectEntry = options.projectAuth?.[options.provider];
  if (
    options.roots.agentDir !== options.roots.projectDir &&
    isPiOAuthAuthEntry(projectEntry)
  ) {
    return false;
  }
  if (resolvePiAuthEntry(projectEntry, options.env) !== undefined) return true;
  if (resolvePiAuthEntry(options.userAuth?.[options.provider], options.env) !== undefined) {
    return true;
  }
  if (
    resolvePiSettingsApiKey(options.settings, options.provider, options.env) !== undefined
  ) {
    return true;
  }
  if (
    resolvePiModelsApiKey(
      options.models.providers[options.provider],
      options.env,
    ) !== undefined
  ) {
    return true;
  }
  return getEnvApiKey(options.provider, toProviderEnv(options.env)) !== undefined;
}

function hasAnyPiConductorAuthSync(options: PiConductorAuthSyncContext): boolean {
  const providers = new Set<string>([
    ...Object.keys(options.userAuth ?? {}),
    ...knownPiModelsSync(options.models, options.userAuth).map((model) => model.provider),
    ...Object.keys(options.models.providers),
    ...Object.keys(options.projectAuth ?? {}),
    ...getProviders(),
  ]);
  for (const provider of providers) {
    if (hasPiProviderAuthSync({ ...options, provider })) return true;
  }

  if (
    typeof getPiHeadlessSetting(options.settings, 'apiKey', 'auth-fallback') === 'string' ||
    (isRecord(getPiHeadlessSetting(options.settings, 'apiKeys', 'auth-fallback')) &&
      Object.values(
        getPiHeadlessSetting(
          options.settings,
          'apiKeys',
          'auth-fallback',
        ) as Record<string, unknown>,
      ).some((entry) => typeof entry === 'string'))
  ) {
    return true;
  }
  return false;
}

function readPiSettingsSync(
  roots: ReturnType<typeof resolvePiResourceRoots>,
): PiSettingsFile {
  return mergePiRecords(
    readPiJsonSync(join(roots.agentDir, 'settings.json')) ?? {},
    readPiJsonSync(join(roots.projectDir, 'settings.json')) ?? {},
  ) as PiSettingsFile;
}

function readPiModelsForReadiness(
  roots: ReturnType<typeof resolvePiResourceRoots>,
): PiModelsFile {
  const asModelsFile = (value: Record<string, any>): PiModelsFile => ({
    providers: isRecord(value.providers) ? (value.providers as Record<string, PiProviderConfig>) : {},
  });
  let store: PiModelsFile = { providers: {} };
  try {
    const raw = readPiJsonSync(join(roots.agentDir, 'models-store.json'));
    if (raw !== undefined) store = normalizePiModelsStore(raw);
  } catch { /* a broken store never blocks the synchronous guard */ }
  try {
    return composePiModelLayers([
      store,
      asModelsFile(readPiJsonSync(join(roots.agentDir, 'models.json')) ?? {}),
      asModelsFile(readPiJsonSync(join(roots.projectDir, 'models.json')) ?? {}),
    ]);
  } catch {
    // The synchronous guard must answer boolean even for malformed
    // handwritten models.json; fall back to an empty catalog.
    return { providers: {} };
  }
}

async function resolveConductorProviderOrThrow(
  options: PiConductorAuthOptions,
  resources: PiResources,
  context: PiConductorAuthContext,
): Promise<string> {
  const provider = resolvePiConductorProviderFromResources(options, resources, context);
  if (provider) return provider;
  throw new Error(
    `Pi provider is not configured. Set defaultProvider in ${join(context.agentDir, 'settings.json')} or pass --provider <id>.`,
  );
}

function resolvePiConductorProviderFromResources(
  options: PiConductorAuthOptions,
  resources: PiResources,
  context: PiConductorAuthContext,
): string {
  const explicit = normalizeProvider(options.provider);
  if (explicit) return explicit;

  const requestedModel = normalizeModelId(options.modelId);
  const configuredModel = normalizeModelId(
    firstString(
      getPiHeadlessSetting(resources.settings, 'defaultModel', 'model-selection'),
      getPiHeadlessSetting(resources.settings, 'model', 'model-selection'),
      getPiHeadlessSetting(resources.settings, 'modelId', 'model-selection'),
    ),
  );
  const selectedModel = requestedModel ?? configuredModel;
  if (selectedModel?.includes('/')) {
    return selectedModel.slice(0, selectedModel.indexOf('/'));
  }

  const configuredProvider = normalizeProvider(
    getPiHeadlessSetting(resources.settings, 'defaultProvider', 'model-selection'),
  );
  if (configuredProvider) return configuredProvider;

  if (selectedModel) {
    const matches = new Set<string>();
    for (const model of context.modelRegistry.getAll()) {
      if (model.id === selectedModel) matches.add(model.provider);
    }
    for (const [provider, config] of Object.entries(resources.models.providers)) {
      if (config.models?.some((model) => model.id === selectedModel)) {
        matches.add(provider);
      }
    }
    if (matches.size === 1) return [...matches][0]!;
  }

  return '';
}

async function resolveStatusProviders(
  options: PiConductorAuthOptions,
  resources: PiResources,
  context: PiConductorAuthContext,
): Promise<string[]> {
  const explicit = normalizeProvider(options.provider);
  if (explicit) return [explicit];

  const configured = resolvePiConductorProviderFromResources(options, resources, context);
  if (configured) return [configured];

  const settingsApiKeys = getPiHeadlessSetting(
    resources.settings,
    'apiKeys',
    'auth-fallback',
  );
  const providers = new Set<string>([
    ...(await context.modelRuntime.listCredentials()).map((entry) => entry.providerId),
    ...context.modelRegistry.getAll().map((model) => model.provider),
    ...Object.keys(resources.models.providers),
    ...(isRecord(settingsApiKeys)
      ? Object.entries(settingsApiKeys)
          .filter(([, value]) => typeof value === 'string')
          .map(([provider]) => provider)
      : []),
  ]);
  return [...providers].sort();
}

function getPiProviderAuthStatus(
  provider: string,
  context: PiConductorAuthContext,
  resources: Pick<
    PiResources,
    | 'roots'
    | 'authLayers'
    | 'settings'
    | 'settingsLayers'
    | 'models'
    | 'modelsLayers'
  >,
  env: NodeJS.ProcessEnv,
): PiProviderAuthStatus {
  const settingsCommand = getPiSettingsCommandSource(resources, provider, env);
  if (resources.roots.agentDir !== resources.roots.projectDir) {
    const projectEntry = resources.authLayers.at(-1)?.[provider];
    if (isPiOAuthAuthEntry(projectEntry)) {
      return {
        provider,
        configured: false,
        source: 'project_oauth_unsupported',
        ...(settingsCommand
          ? {
              commandConfiguration: {
                source: 'settings_json' as const,
                scope: settingsCommand.scope,
                path: settingsCommand.path,
                effective: false,
              },
            }
          : {}),
      };
    }
    const projectKey = resolvePiAuthEntry(projectEntry, env);
    if (projectKey !== undefined) {
      return {
        provider,
        configured: true,
        source: 'project_stored',
        ...getKnownAuthMode(projectEntry),
        scope: 'project',
        configurationPath: join(resources.roots.projectDir, 'auth.json'),
        ...(settingsCommand
          ? {
              commandConfiguration: {
                source: 'settings_json' as const,
                scope: settingsCommand.scope,
                path: settingsCommand.path,
                effective: false,
              },
            }
          : {}),
      };
    }
  }

  const registryStatus = context.modelRuntime.getProviderAuthStatus(provider);
  if (registryStatus.source === 'stored' || registryStatus.source === 'runtime') {
    const stored = registryStatus.source === 'stored';
    const runtimeSettings = stored
      ? undefined
      : getPiSettingsApiKeysSource(resources, provider, env);
    return {
      ...normalizePiAuthStatus(provider, registryStatus, true),
      ...(stored
        ? getKnownAuthMode(resources.authLayers[0]?.[provider])
        : { mode: 'api_key' as const }),
      ...(stored
        ? { scope: 'user' as const, configurationPath: context.authPath }
        : runtimeSettings
          ? {
              scope: runtimeSettings.scope,
              configurationPath: runtimeSettings.path,
            }
          : {}),
      ...(settingsCommand
        ? {
            commandConfiguration: {
              source: 'settings_json' as const,
              scope: settingsCommand.scope,
              path: settingsCommand.path,
              effective: false,
            },
          }
        : {}),
    };
  }

  if (settingsCommand?.selected) {
    return {
      provider,
      configured: true,
      source: 'settings_json',
      mode: 'command',
      scope: settingsCommand.scope,
      configurationPath: settingsCommand.path,
    };
  }

  if (registryStatus.configured) {
    const modelsCommand =
      registryStatus.source === 'models_json_command'
        ? getPiModelsCommandSource(resources, provider, env)
        : undefined;
    return {
      ...normalizePiAuthStatus(provider, registryStatus, true),
      ...(modelsCommand
        ? {
            mode: 'command' as const,
            scope: modelsCommand.scope,
            configurationPath: modelsCommand.path,
          }
        : {}),
      ...(settingsCommand
        ? {
            commandConfiguration: {
              source: 'settings_json' as const,
              scope: settingsCommand.scope,
              path: settingsCommand.path,
              effective: false,
            },
          }
        : {}),
    };
  }

  const settingsKey = resolvePiSettingsApiKey(resources.settings, provider, env);
  if (settingsKey !== undefined) {
    const settingsSource = getPiSettingsApiKeySource(resources, provider, env);
    return {
      provider,
      configured: true,
      source: 'settings_json',
      ...(settingsSource
        ? {
            scope: settingsSource.scope,
            configurationPath: settingsSource.path,
          }
        : {}),
      ...(settingsCommand
        ? {
            commandConfiguration: {
              source: 'settings_json' as const,
              scope: settingsCommand.scope,
              path: settingsCommand.path,
              effective: false,
            },
          }
        : {}),
    };
  }

  const modelsKey = resolvePiModelsApiKey(resources.models.providers[provider], env);
  if (modelsKey !== undefined) {
    const modelsSource = getPiModelsApiKeySource(resources, provider, env);
    return {
      provider,
      configured: true,
      source: 'models_json_key',
      ...(modelsSource
        ? {
            scope: modelsSource.scope,
            configurationPath: modelsSource.path,
            ...(isPiCommandConfigValue(modelsKey) ? { mode: 'command' as const } : {}),
          }
        : {}),
      ...(settingsCommand
        ? {
            commandConfiguration: {
              source: 'settings_json' as const,
              scope: settingsCommand.scope,
              path: settingsCommand.path,
              effective: false,
            },
          }
        : {}),
    };
  }

  const envKey = getEnvApiKey(provider, toProviderEnv(env));
  if (envKey !== undefined) {
    return {
      provider,
      configured: true,
      source: 'environment',
      label: formatPiProviderEnvHint(provider),
      ...(settingsCommand
        ? {
            commandConfiguration: {
              source: 'settings_json' as const,
              scope: settingsCommand.scope,
              path: settingsCommand.path,
              effective: false,
            },
          }
        : {}),
    };
  }
  return {
    ...normalizePiAuthStatus(provider, registryStatus, false),
    ...(settingsCommand
      ? {
          commandConfiguration: {
            source: 'settings_json' as const,
            scope: settingsCommand.scope,
            path: settingsCommand.path,
            effective: false,
          },
        }
      : {}),
  };
}

function normalizePiAuthStatus(
  provider: string,
  status: PiRuntimeAuthStatus,
  configured: boolean,
): PiProviderAuthStatus {
  return {
    provider,
    configured,
    ...(status.source ? { source: status.source } : {}),
    ...(status.label ? { label: status.label } : {}),
  };
}

interface PiResourceCredentialConfigSource {
  scope: PiConductorAuthTarget;
  path: string;
}

interface PiSettingsCommandSource extends PiResourceCredentialConfigSource {
  selected: boolean;
}

function getPiSettingsApiKeySource(
  resources: Pick<PiResources, 'roots' | 'settings' | 'settingsLayers'>,
  provider: string,
  env: NodeJS.ProcessEnv,
): PiResourceCredentialConfigSource | undefined {
  const scalarValue = getPiHeadlessSetting(
    resources.settings,
    'apiKey',
    'auth-fallback',
  );
  const usesScalar = typeof scalarValue === 'string';
  const apiKeys = getPiHeadlessSetting(
    resources.settings,
    'apiKeys',
    'auth-fallback',
  );
  const providerValue =
    !usesScalar &&
    isRecord(apiKeys) &&
    Object.prototype.hasOwnProperty.call(apiKeys, provider)
      ? apiKeys[provider]
      : undefined;
  const selected = usesScalar ? scalarValue : providerValue;
  if (typeof selected !== 'string') return undefined;
  return getPiSettingsLayerSource(
    resources,
    provider,
    env,
    usesScalar ? 'apiKey' : 'apiKeys',
    expandEnvReference(selected, env),
  );
}

function getPiSettingsApiKeysSource(
  resources: Pick<PiResources, 'roots' | 'settings' | 'settingsLayers'>,
  provider: string,
  env: NodeJS.ProcessEnv,
): PiResourceCredentialConfigSource | undefined {
  const apiKeys = getPiHeadlessSetting(
    resources.settings,
    'apiKeys',
    'auth-fallback',
  );
  if (!isRecord(apiKeys) || !Object.prototype.hasOwnProperty.call(apiKeys, provider)) {
    return undefined;
  }
  const selected = apiKeys[provider];
  if (typeof selected !== 'string') return undefined;
  return getPiSettingsLayerSource(
    resources,
    provider,
    env,
    'apiKeys',
    expandEnvReference(selected, env),
  );
}

function getPiSettingsLayerSource(
  resources: Pick<PiResources, 'roots' | 'settingsLayers'>,
  provider: string,
  env: NodeJS.ProcessEnv,
  field: 'apiKey' | 'apiKeys',
  resolved: string | undefined,
): PiResourceCredentialConfigSource | undefined {
  if (resolved === undefined) return undefined;

  for (let index = resources.settingsLayers.length - 1; index >= 0; index -= 1) {
    const layer = resources.settingsLayers[index]!;
    const layerApiKeys = getPiHeadlessSetting(layer, 'apiKeys', 'auth-fallback');
    const layerValue =
      field === 'apiKey'
        ? getPiHeadlessSetting(layer, 'apiKey', 'auth-fallback')
        : isRecord(layerApiKeys) &&
            Object.prototype.hasOwnProperty.call(layerApiKeys, provider)
          ? layerApiKeys[provider]
          : undefined;
    if (
      typeof layerValue === 'string' &&
      expandEnvReference(layerValue, env) === resolved
    ) {
      const isProject =
        index === resources.settingsLayers.length - 1 &&
        resources.roots.agentDir !== resources.roots.projectDir;
      return {
        scope: isProject ? 'project' : 'user',
        path: join(
          isProject ? resources.roots.projectDir : resources.roots.agentDir,
          'settings.json',
        ),
      };
    }
  }
  return undefined;
}

function getPiSettingsCommandSource(
  resources: Pick<PiResources, 'roots' | 'settings' | 'settingsLayers'>,
  provider: string,
  env: NodeJS.ProcessEnv,
): PiSettingsCommandSource | undefined {
  const scalarApiKey = getPiHeadlessSetting(
    resources.settings,
    'apiKey',
    'auth-fallback',
  );
  if (typeof scalarApiKey === 'string') {
    const resolvedScalar = expandEnvReference(scalarApiKey, env);
    if (resolvedScalar !== undefined && isPiCommandConfigValue(resolvedScalar)) {
      const source = getPiSettingsLayerSource(
        resources,
        provider,
        env,
        'apiKey',
        resolvedScalar,
      );
      return source ? { ...source, selected: true } : undefined;
    }
  }

  const apiKeys = getPiHeadlessSetting(
    resources.settings,
    'apiKeys',
    'auth-fallback',
  );
  if (
    !isRecord(apiKeys) ||
    !Object.prototype.hasOwnProperty.call(apiKeys, provider) ||
    typeof apiKeys[provider] !== 'string'
  ) {
    return undefined;
  }
  const resolvedProviderKey = expandEnvReference(apiKeys[provider] as string, env);
  if (resolvedProviderKey === undefined || !isPiCommandConfigValue(resolvedProviderKey)) {
    return undefined;
  }
  const source = getPiSettingsLayerSource(
    resources,
    provider,
    env,
    'apiKeys',
    resolvedProviderKey,
  );
  return source
    ? {
        ...source,
        selected: typeof scalarApiKey !== 'string',
      }
    : undefined;
}

function getPiModelsApiKeySource(
  resources: Pick<PiResources, 'roots' | 'models' | 'modelsLayers'>,
  provider: string,
  env: NodeJS.ProcessEnv,
): PiResourceCredentialConfigSource | undefined {
  const selected = resolvePiModelsApiKey(resources.models.providers[provider], env);
  if (selected === undefined) return undefined;
  for (let index = resources.modelsLayers.length - 1; index >= 0; index -= 1) {
    const layerValue = resources.modelsLayers[index]?.providers[provider]?.apiKey;
    if (
      typeof layerValue === 'string' &&
      expandEnvReference(layerValue, env) === selected
    ) {
      const isProject =
        index === resources.modelsLayers.length - 1 &&
        resources.roots.agentDir !== resources.roots.projectDir;
      return {
        scope: isProject ? 'project' : 'user',
        path: join(
          isProject ? resources.roots.projectDir : resources.roots.agentDir,
          'models.json',
        ),
      };
    }
  }
  return undefined;
}

function getPiModelsCommandSource(
  resources: Pick<PiResources, 'roots' | 'models' | 'modelsLayers'>,
  provider: string,
  env: NodeJS.ProcessEnv,
): PiResourceCredentialConfigSource | undefined {
  const selected = resolvePiModelsApiKey(resources.models.providers[provider], env);
  if (selected === undefined || !isPiCommandConfigValue(selected)) return undefined;
  return getPiModelsApiKeySource(resources, provider, env);
}

function getKnownAuthMode(
  entry: unknown,
): Pick<PiProviderAuthStatus, 'mode'> | undefined {
  if (!isRecord(entry)) return undefined;
  if (entry.type === 'oauth') return { mode: 'oauth' };
  if (entry.type === 'api_key') {
    const key = [entry.key, entry.apiKey, entry.token, entry.accessToken, entry.access]
      .find((value): value is string => typeof value === 'string');
    return { mode: key?.startsWith('!') ? 'command' : 'api_key' };
  }
  return undefined;
}

type PiRuntimeAuthStatus = {
  configured: boolean;
  source?: string;
  label?: string;
};

function addPiModelEntry(
  entries: Map<string, PiConductorModelListEntry>,
  model: Model<any>,
): void {
  const id = `${model.provider}/${model.id}`;
  entries.set(id, {
    id,
    displayName: model.name || model.id,
    provider: model.provider,
  });
}

function resolvePiAuthEntry(
  entry: unknown,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (typeof entry === 'string') return expandEnvReference(entry, env);
  if (!isRecord(entry)) return undefined;
  if (isPiOAuthAuthEntry(entry)) return undefined;
  for (const key of ['key', 'apiKey', 'token', 'accessToken', 'access']) {
    const value = entry[key];
    if (typeof value === 'string') return expandEnvReference(value, env);
  }
  return undefined;
}

function isPiOAuthAuthEntry(entry: unknown): boolean {
  return isRecord(entry) && entry.type === 'oauth';
}

function formatProjectOAuthAuthError(provider: string): string {
  return (
    `Project Pi OAuth credentials for provider "${provider}" are not supported in ` +
    'project .ensemble/pi/auth.json because that layer cannot refresh them safely. ' +
    `Run ensemble auth login --provider ${provider} to store the credential in the user Pi runtime.`
  );
}

function resolvePiSettingsApiKey(
  settings: PiSettingsFile,
  provider: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const apiKey = getPiHeadlessSetting(settings, 'apiKey', 'auth-fallback');
  if (typeof apiKey === 'string') {
    return expandEnvReference(apiKey, env);
  }
  const apiKeys = getPiHeadlessSetting(settings, 'apiKeys', 'auth-fallback');
  if (!isRecord(apiKeys)) return undefined;
  if (!Object.prototype.hasOwnProperty.call(apiKeys, provider)) return undefined;
  const value = apiKeys[provider];
  return typeof value === 'string' ? expandEnvReference(value, env) : undefined;
}

function resolvePiModelsApiKey(
  providerConfig: PiProviderConfig | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined {
  return providerConfig?.apiKey
    ? expandEnvReference(providerConfig.apiKey, env)
    : undefined;
}

function expandEnvReference(value: string, env: NodeJS.ProcessEnv): string | undefined {
  // Keep Pi command references opaque here. ModelRuntime's public provider
  // registration path resolves `!command` with Pi's resolver at request time.
  const variable = /^\$\{([^}]+)\}$/.exec(value) ?? /^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(value);
  return variable ? env[variable[1]] : value;
}

function isPiCommandConfigValue(value: string): boolean {
  return value.startsWith('!');
}

function formatPiCommandResolutionError(): Error {
  return new Error(
    'API key auth failed for provider: failed to resolve API key for Pi provider from the configured command.',
  );
}

async function resolvePiProjectCommandApiKey(
  modelRuntime: ModelRuntime,
  provider: string,
  command: string,
): Promise<string> {
  const isolatedProvider = `__agents_ensemble_project_auth__${provider}`;
  modelRuntime.registerProvider(isolatedProvider, { apiKey: command });
  try {
    const runtimeAuth = await modelRuntime.getAuth(isolatedProvider);
    if (runtimeAuth?.auth.apiKey !== undefined) {
      // Keep the resolved project credential as an in-memory runtime override
      // so the actual conductor request also uses project-over-user auth.
      await modelRuntime.setRuntimeApiKey(provider, runtimeAuth.auth.apiKey);
      return runtimeAuth.auth.apiKey;
    }
  } catch {
    throw formatPiCommandResolutionError();
  }
  throw formatPiCommandResolutionError();
}

function toProviderEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

/** Build the Pi 1.x runtime from the already-resolved ensemble resource view. */
async function createPiModelRuntime(
  options: PiResourceLoaderOptions,
  resources: PiResources,
  authPath: string,
): Promise<ModelRuntime> {
  await validatePiHandwrittenSources([...new Set([join(resources.roots.agentDir, 'models.json'), join(resources.roots.projectDir, 'models.json')])]);
  const runtime = await createPiModelResolutionRuntime({
    authPath,
    modelsPath: null,
    agentDir: resources.roots.agentDir,
    modelsStore: new PiFileModelsStore(join(resources.roots.agentDir, 'models-store.json')),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });

  // Pi registration starts an unawaited full refresh. During construction,
  // suppress those re-entrant calls and perform one awaited refresh after all
  // providers are installed; otherwise a later availability pass can race the
  // pass we await and leave provisional auth visible on return.
  const baseRefresh = runtime.refresh.bind(runtime);
  const bases = new Map<string, Provider>(runtime.getProviders().map(provider => [provider.id, provider]));
  const registered = new Map<string, string>();
  let registering = true;
  runtime.refresh = (refreshOptions) => registering
    ? Promise.resolve({ aborted: false, errors: new Map() })
    : baseRefresh(refreshOptions);
  try {
    const env = options.env ?? process.env;
    const layers = resources.roots.projectDir === resources.roots.agentDir ? resources.modelsLayers.slice(0, 1) : resources.modelsLayers;
    const handwritten = composePiModelLayers(layers).providers;
    const stored = await readPiModelsStoreFile(join(resources.roots.agentDir, 'models-store.json'));
    for (const provider of new Set([...Object.keys(stored.providers), ...Object.keys(handwritten)])) {
      const config = handwritten[provider];
      const raw = config as unknown as Record<string, unknown> | undefined;
      let native = raw?.oauth === 'radius' && config?.baseUrl
        ? radiusProvider({ id: provider, name: config.name ?? provider, gateway: config.baseUrl.replace(/\/v1\/?$/u, '') })
        : runtime.getProvider(provider);
      if (!native && Object.hasOwn(stored.providers, provider) && resources.authLayers.some(layer => Object.hasOwn(layer, provider))) {
        native = createPiStoreOnlyProvider(provider);
      }
      if (native && config) {
        const overlay = await createPiNativeOverlay(runtime, native, config, env);
        runtime.registerNativeProvider(overlay);
        activatePiNativeOverlay(overlay);
      } else if (native && !runtime.getProvider(provider)) {
        runtime.registerNativeProvider(native);
      } else if (config) {
        registerPiProviderConfig(runtime, provider, config, env, true);
      }
      if (runtime.getRegisteredNativeProvider(provider) || runtime.getRegisteredProviderConfig(provider)) {
        registered.set(provider, JSON.stringify({ config: config ?? null, store: Boolean(native && Object.hasOwn(stored.providers, provider)) }));
        if (native && !bases.has(provider)) bases.set(provider, native);
      }
    }

    await applyPiRuntimeAuthOverrides(runtime, resources, env);

    registering = false;
    await runtime.refresh({ allowNetwork: false });
    runtime.refresh = installPiComposedRefresh(runtime, baseRefresh, options, resources, authPath, bases, registered);
    return runtime;
  } catch (error) {
    await runtime.dispose().catch(() => {});
    runtime.refresh = baseRefresh;
    throw error;
  }
}

function installPiComposedRefresh(
  runtime: ModelRuntime,
  baseRefresh: ModelRuntime['refresh'],
  options: PiResourceLoaderOptions,
  resources: PiResources,
  authPath: string,
  bases: Map<string, Provider>,
  registered: Map<string, string>,
): ModelRuntime['refresh'] {
  let reentering = false;
  let registeringProvider: string | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  const internalRefreshes = new Set<Promise<unknown>>();
  const registerProvider = runtime.registerProvider.bind(runtime);
  const registerNative = runtime.registerNativeProvider.bind(runtime);
  const unregister = runtime.unregisterProvider.bind(runtime);
  runtime.registerProvider = (provider, config) => {
    registeringProvider = provider;
    try { registerProvider(provider, config); } finally { registeringProvider = undefined; }
  };
  runtime.registerNativeProvider = provider => {
    registeringProvider = provider.id;
    try { registerNative(provider); } finally { registeringProvider = undefined; }
  };
  runtime.unregisterProvider = provider => {
    registeringProvider = provider;
    try { unregister(provider); } finally { registeringProvider = undefined; }
  };
  const dispose = runtime.dispose.bind(runtime);
  runtime.dispose = async () => { await dispose(); await Promise.allSettled([...internalRefreshes, tail]); };
  let compositionError: string | undefined;
  const baseGetError = runtime.getError.bind(runtime);
  runtime.getError = () => [baseGetError(), compositionError].filter(Boolean).join('\n\n') || undefined;
  const refresh: ModelRuntime['refresh'] = (refreshOptions: ModelsRefreshOptions = {}) => {
    if (reentering) return Promise.resolve({ aborted: false, errors: new Map() });
    if (registeringProvider) {
      const internal = baseRefresh({ ...refreshOptions, providers: [registeringProvider] });
      internalRefreshes.add(internal);
      void internal.then(() => internalRefreshes.delete(internal), () => internalRefreshes.delete(internal));
      return internal;
    }
    const execute = async () => {
      if (refreshOptions.signal?.aborted) return { aborted: true, errors: new Map<string, Error>() };
      const first = await baseRefresh(refreshOptions);
      if (first.aborted || refreshOptions.signal?.aborted) return { ...first, aborted: true };
      const errors = new Map(first.errors);
      try {
        const roots = resources.roots;
        const paths = [...new Set([join(roots.agentDir, 'models.json'), join(roots.projectDir, 'models.json')])];
        await validatePiHandwrittenSources(paths);
        const layers = await Promise.all(paths.map(readPiModelsFile));
        const configs = composePiModelLayers(layers).providers;
        compositionError = undefined;
        const stored = await readPiModelsStoreFile(join(roots.agentDir, 'models-store.json'));
        const userAuth = readPiJsonSync(authPath) ?? {};
        const projectAuth = readPiJsonSync(join(roots.projectDir, 'auth.json')) ?? {};
        const ids = new Set([...registered.keys(), ...Object.keys(configs), ...Object.keys(stored.providers)]);
        const changed: string[] = [];
        for (const provider of ids) {
          if (refreshOptions.signal?.aborted) return { aborted: true, errors };
          if (refreshOptions.providers && !refreshOptions.providers.includes(provider)) continue;
          const config = configs[provider];
          const raw = config as unknown as Record<string, unknown> | undefined;
          const hasStore = Object.hasOwn(stored.providers, provider);
          const hasCredential = Object.hasOwn(userAuth, provider) || Object.hasOwn(projectAuth, provider);
          const builtin = getProviders().includes(provider as never);
          let native = raw?.oauth === 'radius' && config?.baseUrl
            ? radiusProvider({ id: provider, name: config.name ?? provider, gateway: config.baseUrl.replace(/\/v1\/?$/u, '') })
            : builtin ? bases.get(provider) : hasStore && hasCredential ? bases.get(provider) ?? createPiStoreOnlyProvider(provider) : undefined;
          const key = config || native ? JSON.stringify({ config: config ?? null, store: Boolean(native && hasStore) }) : undefined;
          if (registered.get(provider) === key) continue;
          let overlay: Provider | undefined;
          if (native && config) overlay = await createPiNativeOverlay(runtime, native, config, options.env ?? process.env);
          if (refreshOptions.signal?.aborted) return { aborted: true, errors };
          reentering = true;
          try {
            if (registered.has(provider)) runtime.unregisterProvider(provider);
            if (!overlay) removePiNativeOverlay(runtime, provider);
            if (overlay) { runtime.registerNativeProvider(overlay); activatePiNativeOverlay(overlay); }
            else if (native && !builtin) runtime.registerNativeProvider(native);
            else if (config && !native) registerPiProviderConfig(runtime, provider, config, options.env ?? process.env, true);
          } finally { reentering = false; }
          if (key !== undefined) registered.set(provider, key); else registered.delete(provider);
          if (native && !bases.has(provider)) bases.set(provider, native);
          changed.push(provider);
        }
        if (changed.length) {
          const targeted = await baseRefresh({ ...refreshOptions, providers: changed });
          for (const [provider, error] of targeted.errors) errors.set(provider, error);
          return { aborted: targeted.aborted || Boolean(refreshOptions.signal?.aborted), errors };
        }
      } catch (error) {
        if (refreshOptions.signal?.aborted) return { aborted: true, errors };
        const failure = error instanceof Error ? error : new Error(String(error));
        compositionError = failure.message;
        errors.set('models.json', failure);
      }
      return { aborted: false, errors };
    };
    const pending = tail.then(execute, execute);
    tail = pending.catch(() => {});
    if (!refreshOptions.signal) return pending;
    const signal = refreshOptions.signal;
    if (signal.aborted) return Promise.resolve({ aborted: true, errors: new Map() });
    return new Promise((resolve, reject) => {
      const abort = () => resolve({ aborted: true, errors: new Map() });
      signal.addEventListener('abort', abort, { once: true });
      pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  };
  return refresh;
}

function registerPiProviderConfig(
  runtime: ModelRuntime,
  provider: string,
  config: PiProviderConfig,
  env: NodeJS.ProcessEnv,
  handwrittenOnly = false,
): void {
  const legacyConfig = toPiRuntimeProviderConfig(config, env);
  const modelApiKey = resolvePiModelsApiKey(config, env);
  const runtimeConfig = handwrittenOnly
    ? { ...toPiProviderRegistration(config, []), apiKey: modelApiKey !== undefined && isPiCommandConfigValue(modelApiKey) ? modelApiKey : legacyConfig.apiKey }
    : legacyConfig;
  if (!handwrittenOnly && modelApiKey !== undefined && isPiCommandConfigValue(modelApiKey)) {
    // registerProvider() starts a ModelRuntime availability refresh. Keep a
    // models.json command out of that startup refresh and register it later,
    // when the selected provider request resolves its auth.
    runtime.registerProvider(provider, { ...runtimeConfig, apiKey: undefined });
  } else {
    runtime.registerProvider(provider, runtimeConfig);
  }
}

/** Apply the same non-command settings and project-auth overrides to either runtime. */
async function applyPiRuntimeAuthOverrides(
  runtime: ModelRuntime,
  resources: Pick<PiResources, 'roots' | 'settings' | 'authLayers'>,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const apiKeys = getPiHeadlessSetting(resources.settings, 'apiKeys', 'auth-fallback');
  if (isRecord(apiKeys)) {
    for (const [provider, value] of Object.entries(apiKeys)) {
      if (typeof value !== 'string') continue;
      const key = expandEnvReference(value, env);
      if (key !== undefined && !isPiCommandConfigValue(key)) {
        await runtime.setRuntimeApiKey(provider, key);
      }
    }
  }
  // Project auth overrides settings, as in normal conductor execution.
  if (resources.roots.agentDir !== resources.roots.projectDir) {
    for (const [provider, entry] of Object.entries(resources.authLayers.at(-1) ?? {})) {
      if (isPiOAuthAuthEntry(entry)) continue;
      const key = resolvePiAuthEntry(entry, env);
      if (key !== undefined && !isPiCommandConfigValue(key)) {
        await runtime.setRuntimeApiKey(provider, key);
      }
    }
  }
}

function toPiRuntimeProviderConfig(
  config: PiProviderConfig,
  env: NodeJS.ProcessEnv,
): Parameters<ModelRuntime['registerProvider']>[1] {
  const models = config.models?.map((model) => ({
    type: 'chat' as const,
    id: model.id,
    name: model.name ?? model.id,
    ...(model.api ?? config.api ? { api: model.api ?? config.api } : {}),
    ...(model.baseUrl ?? config.baseUrl
      ? { baseUrl: model.baseUrl ?? config.baseUrl }
      : {}),
    input: model.input ?? ['text'],
    ...(model.inputLimits ? { inputLimits: model.inputLimits } : {}),
    reasoning: model.reasoning ?? false,
    ...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
    // Pi also zero-fills missing handwritten model costs at composition.
    cost: model.cost ?? emptyPiModelCost(),
    contextWindow: model.contextWindow ?? 128000,
    maxTokens: model.maxTokens ?? 16384,
    ...(model.headers ? { headers: model.headers } : {}),
    ...(config.compat || model.compat ? { compat: { ...(config.compat ?? {}), ...(model.compat ?? {}) } } : {}),
  }));

  return {
    ...(config.name ? { name: config.name } : {}),
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    ...(config.apiKey
      ? { apiKey: expandEnvReference(config.apiKey, env) ?? undefined }
      : {}),
    ...(config.api ? { api: config.api as any } : {}),
    ...(config.headers ? { headers: config.headers } : {}),
    ...(config.authHeader !== undefined ? { authHeader: config.authHeader } : {}),
    ...(models ? { models } : {}),
  } as Parameters<ModelRuntime['registerProvider']>[1];
}

async function writePiApiKey(
  authPath: string,
  protectedProjectRoots: readonly string[],
  provider: string,
  apiKey: string,
): Promise<void> {
  await mkdir(dirname(authPath), { recursive: true, mode: 0o700 });
  const targetPath = await resolveSafePiUserAuthPath(authPath, protectedProjectRoots);
  let auth: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(targetPath, 'utf8'));
    if (isRecord(parsed)) auth = parsed;
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
  auth[provider] = { type: 'api_key', key: apiKey };
  await atomicWritePrivatePiUserFile(targetPath, `${JSON.stringify(auth, null, 2)}\n`);
}

async function resolveSafePiUserAuthPath(
  authPath: string,
  protectedProjectRoots: readonly string[],
): Promise<string> {
  if (await isPathWithinAnyRoot(authPath, protectedProjectRoots)) {
    throw new Error(
      `Refusing to use Pi user auth.json at ${authPath} because its configured path or a symlink target enters the project Pi resource root or project .ensemble layer, or resolves to a target linked from either project layer. Configure a user agentDir outside those project paths.`,
    );
  }
  return canonicalPath(authPath);
}

async function resolveSafePiUserSettingsPath(
  settingsPath: string,
  protectedProjectRoots: readonly string[],
): Promise<string> {
  if (await isPathWithinAnyRoot(settingsPath, protectedProjectRoots)) {
    throw new Error(
      `Refusing to use Pi user settings.json at ${settingsPath} because its configured path or a symlink target enters the project Pi resource root or project .ensemble layer, or resolves to a target linked from either project layer. Configure a user agentDir outside those project paths.`,
    );
  }
  return canonicalPath(settingsPath);
}

async function resolveSafePiProjectSettingsPath(
  settingsPath: string,
  projectDir: string,
): Promise<string> {
  const projectRoot = await canonicalPath(projectDir);
  const targetPath = await canonicalPath(settingsPath);
  if (!(await isPathWithin(projectRoot, targetPath))) {
    throw new Error(
      'Refusing to write Pi project settings.json outside the configured project resource root.',
    );
  }
  await assertRegularSettingsTarget(targetPath, settingsPath);
  return targetPath;
}

async function assertRegularSettingsTarget(
  targetPath: string,
  displayPath: string,
): Promise<void> {
  let details: Awaited<ReturnType<typeof lstat>>;
  try {
    details = await lstat(targetPath);
  } catch (error) {
    if (isMissingFile(error)) return;
    throw error;
  }
  if (!details.isFile()) {
    throw new Error(
      `Refusing to update Pi settings at ${displayPath} because the destination is not a regular file.`,
    );
  }
}

async function writePiSettingsCommand(
  settingsPath: string,
  provider: string,
  command: string,
): Promise<void> {
  await assertRegularSettingsTarget(settingsPath, settingsPath);
  const settings = await readPiSettingsFile(settingsPath);
  const existingApiKeys = settings.apiKeys;
  if (existingApiKeys !== undefined && !isRecord(existingApiKeys)) {
    throw new Error(
      'Pi settings apiKeys must be an object; the file was left unchanged.',
    );
  }
  const apiKeys = { ...(existingApiKeys as Record<string, unknown> | undefined) };
  Object.defineProperty(apiKeys, provider, {
    configurable: true,
    enumerable: true,
    value: command,
    writable: true,
  });
  const updated = { ...settings, apiKeys };
  await atomicWritePrivatePiUserFile(
    settingsPath,
    `${JSON.stringify(updated, null, 2)}\n`,
  );
}

async function clearPiSettingsCommand(
  settingsPath: string,
  provider: string,
): Promise<boolean> {
  await assertRegularSettingsTarget(settingsPath, settingsPath);
  let settings: PiSettingsFile;
  try {
    settings = await readPiSettingsFile(settingsPath);
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
  if (settings.apiKeys !== undefined && !isRecord(settings.apiKeys)) {
    throw new Error(
      'Pi settings apiKeys must be an object; the file was left unchanged.',
    );
  }
  const apiKeys = settings.apiKeys as Record<string, unknown> | undefined;
  if (
    !apiKeys ||
    !Object.prototype.hasOwnProperty.call(apiKeys, provider) ||
    typeof apiKeys[provider] !== 'string' ||
    !isPiCommandConfigValue(apiKeys[provider] as string)
  ) {
    return false;
  }

  const updatedApiKeys = { ...apiKeys };
  delete updatedApiKeys[provider];
  const updated = { ...settings };
  if (Object.keys(updatedApiKeys).length === 0) {
    delete updated.apiKeys;
  } else {
    updated.apiKeys = updatedApiKeys;
  }
  await atomicWritePrivatePiUserFile(
    settingsPath,
    `${JSON.stringify(updated, null, 2)}\n`,
  );
  return true;
}

function requireCommandAuthProvider(provider: string | undefined): string {
  const normalized = normalizeProvider(provider);
  if (
    !normalized ||
    normalized !== provider ||
    /[\u0000-\u001f\u007f]/u.test(normalized)
  ) {
    throw new Error('A valid Pi provider ID is required for command credentials.');
  }
  return normalized;
}

function requireCommandAuthTarget(
  target: PiConductorAuthTarget | undefined,
): PiConductorAuthTarget {
  if (target === undefined || target === 'user') return 'user';
  if (target === 'project') return 'project';
  throw new Error('Pi command credentials can target only user or project settings.');
}

function validatePiCommandCredential(command: string): void {
  if (
    typeof command !== 'string' ||
    !command.startsWith('!') ||
    command.slice(1).trim() === '' ||
    command.includes('\0')
  ) {
    throw new Error(
      'A Pi command credential must start with ! and include a non-empty command.',
    );
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

async function ensurePiUserSettingsSafeForOAuth(
  settingsPath: string,
  protectedProjectRoots: readonly string[],
): Promise<void> {
  const targetPath = await resolveSafePiUserSettingsPath(
    settingsPath,
    protectedProjectRoots,
  );
  let details: Awaited<ReturnType<typeof lstat>>;
  try {
    details = await lstat(targetPath);
  } catch (error) {
    if (isMissingFile(error)) return;
    throw error;
  }
  if (!details.isFile()) {
    throw new Error(
      `Refusing to use Pi user settings.json at ${settingsPath} because it is not a regular file.`,
    );
  }

  const needsPrivateModeReset =
    process.platform !== 'win32' && (details.mode & 0o777) !== 0o600;
  if (details.nlink > 1) {
    const contents = await readFile(targetPath, 'utf8');
    const safeTargetPath = await resolveSafePiUserSettingsPath(
      settingsPath,
      protectedProjectRoots,
    );
    if (safeTargetPath !== targetPath) {
      throw new Error(
        'Pi user settings.json target changed while preparing OAuth login; no credentials were written. Retry login after checking the settings.json symlink.',
      );
    }
    await atomicWritePrivatePiUserFile(targetPath, contents);
  } else if (needsPrivateModeReset) {
    await chmod(targetPath, 0o600);
  }
}

async function atomicWritePrivatePiUserFile(
  path: string,
  contents: string,
): Promise<void> {
  const directory = dirname(path);
  const temporaryPath = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
  let file: Awaited<ReturnType<typeof open>> | undefined;

  try {
    file = await open(temporaryPath, 'wx', 0o600);
    // Set the final private mode before any credential bytes reach the file.
    await file.chmod(0o600);
    await file.writeFile(contents, 'utf8');
    await file.sync();
    await file.close();
    file = undefined;
    await rename(temporaryPath, path);
  } catch (error) {
    await file?.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

async function ensurePrivatePiUserAuthFile(
  authPath: string,
  protectedProjectRoots: readonly string[],
): Promise<string> {
  // The Pi auth store only applies its mode when creating a file. Replace any
  // permissive or hard-linked user file before OAuth or logout can mutate it.
  const targetPath = await resolveSafePiUserAuthPath(authPath, protectedProjectRoots);
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
  const safeTargetPath = await resolveSafePiUserAuthPath(authPath, protectedProjectRoots);
  let details: Awaited<ReturnType<typeof lstat>>;
  try {
    details = await lstat(safeTargetPath);
  } catch (error) {
    if (!isMissingFile(error)) throw error;
    await atomicWritePrivatePiUserFile(safeTargetPath, '{}\n');
    return safeTargetPath;
  }
  if (!details.isFile()) {
    throw new Error(
      `Refusing to use Pi user auth.json at ${authPath} because it is not a regular file.`,
    );
  }
  // Windows mode bits cannot distinguish owner/group/others ACLs. Treating a
  // writable Windows file as non-private by mode alone would replace it on
  // every OAuth login or logout and discard any file-specific ACL. Hardlinks
  // still require replacement on every platform before runtime mutation.
  const needsPrivateModeReset =
    process.platform !== 'win32' && (details.mode & 0o777) !== 0o600;
  if (details.nlink > 1 || needsPrivateModeReset) {
    const contents = await readFile(safeTargetPath, 'utf8');
    await atomicWritePrivatePiUserFile(safeTargetPath, contents);
  }
  return safeTargetPath;
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

function toPiAuthInteraction(
  callbacks: PiConductorOAuthLoginCallbacks,
): AuthInteraction {
  return {
    signal: callbacks.signal,
    prompt: async (prompt: AuthPrompt) => {
      if (prompt.type === 'select') {
        const selected = await callbacks.onSelect({
          message: prompt.message,
          options: prompt.options.map((option) => ({
            id: option.id,
            label: option.label,
          })),
          ...(prompt.signal ? { signal: prompt.signal } : {}),
        });
        if (selected === undefined) throw new Error('OAuth login was cancelled.');
        return selected;
      }
      if (prompt.type === 'manual_code' && callbacks.onManualCodeInput) {
        return callbacks.onManualCodeInput({
          message: prompt.message,
          ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
          ...(prompt.signal ? { signal: prompt.signal } : {}),
        });
      }
      return callbacks.onPrompt({
        message: prompt.message,
        type: prompt.type,
        ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
        ...(prompt.signal ? { signal: prompt.signal } : {}),
      });
    },
    notify: (event: AuthEvent) => {
      if (event.type === 'auth_url') {
        callbacks.onAuth({ url: event.url, instructions: event.instructions });
      } else if (event.type === 'device_code') {
        callbacks.onDeviceCode({
          userCode: event.userCode,
          verificationUri: event.verificationUri,
          ...(event.intervalSeconds !== undefined
            ? { intervalSeconds: event.intervalSeconds }
            : {}),
          ...(event.expiresInSeconds !== undefined
            ? { expiresInSeconds: event.expiresInSeconds }
            : {}),
        });
      } else if (callbacks.onProgress) {
        callbacks.onProgress(event.message);
      }
    },
  };
}

function knownPiModelsSync(
  models: PiModelsFile,
  _userAuth?: Record<string, any>,
): Array<Pick<Model<any>, 'id' | 'provider'> & Partial<Pick<Model<any>, 'name'>>> {
  const result: Array<Pick<Model<any>, 'id' | 'provider'> & Partial<Pick<Model<any>, 'name'>>> = [];
  for (const provider of getProviders()) {
    try {
      for (const model of getModels(provider as never) ?? []) result.push(model);
    } catch {
      // A static provider catalog failure must not make the sync auth guard fail.
    }
  }
  for (const [provider, config] of Object.entries(models.providers)) {
    for (const model of config.models ?? []) {
      result.push({ provider, id: model.id, name: model.name });
    }
  }
  return result;
}

function normalizeProvider(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized && normalized !== 'default' && normalized !== 'auto'
    ? normalized
    : undefined;
}

function normalizeModelId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized && normalized !== 'default' && normalized !== 'auto'
    ? normalized
    : undefined;
}

function providerFromModelId(value: unknown): string | undefined {
  const modelId = normalizeModelId(value);
  if (!modelId?.includes('/')) return undefined;
  return normalizeProvider(modelId.slice(0, modelId.indexOf('/')));
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const normalized = value.trim();
    if (normalized && normalized !== 'default' && normalized !== 'auto') return normalized;
  }
  return undefined;
}

/** Return the concrete environment variables recognised by Pi for a provider. */
export function formatPiProviderEnvHint(provider: string): string {
  // `findEnvKeys` normally reports only variables that are currently set. A
  // truthy probe lets the SDK expose its existing provider mapping even for a
  // missing credential, which is the case where this recovery hint is used.
  const envKeys = findEnvKeys(provider, PI_ENV_HINT_PROBE);
  if (envKeys) return envKeys.join(' / ');

  if (provider === 'google-vertex') {
    return 'GOOGLE_APPLICATION_CREDENTIALS / GOOGLE_CLOUD_PROJECT / GOOGLE_CLOUD_LOCATION';
  }
  if (provider === 'amazon-bedrock') {
    return (
      'AWS_PROFILE / AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY / ' +
      'AWS_BEARER_TOKEN_BEDROCK'
    );
  }

  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
}

const PI_ENV_HINT_PROBE = new Proxy<Record<string, string>>(
  {},
  { get: (_target, property) => (typeof property === 'string' ? 'configured' : undefined) },
);

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readPiJsonSync(path: string): Record<string, any> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function mergePiRecords(
  base: Record<string, any>,
  override: Record<string, any>,
): Record<string, any> {
  const merged: Record<string, any> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const previous = merged[key];
    merged[key] =
      isRecord(previous) && isRecord(value)
        ? mergePiRecords(previous, value)
        : value;
  }
  return merged;
}
