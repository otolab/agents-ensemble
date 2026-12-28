import type { Context } from '@earendil-works/pi-ai';
import { createPiConductorAuthContext } from './conductor-pi-auth.js';
import { mergePiConnectionHeaders } from './pi-connection-headers.js';
import { assertPiAuxiliaryCustomLimits, assertPiAuxiliaryPhysicalModel } from './pi-auxiliary-model.js';
import { resolvePiModelConfigFromResources, sanitizePiAssistantMessage } from './pi-conductor-agent.js';
import { loadPiResources, type PiResourceLoaderOptions, type PiResources } from './pi-resource-loader.js';

/** Resolve only a direct physical model using the conductor's model/auth rules. */
export async function resolvePiRangeExtractionModel(
  options: PiResourceLoaderOptions & { modelId: string },
  resources: PiResources,
  authContext: Awaited<ReturnType<typeof createPiConductorAuthContext>>,
) {
  const separator = options.modelId.indexOf('/');
  if (separator <= 0 || separator === options.modelId.length - 1) {
    throw new Error('Extraction model must be specified as provider/model.');
  }
  const provider = options.modelId.slice(0, separator);
  const id = options.modelId.slice(separator + 1);
  const projectDefinesModel = resources.modelsLayers.at(-1)?.providers[provider]?.models?.some((model) => model.id === id);
  if (!projectDefinesModel && authContext.modelRegistry.find(provider, id)?.api === 'pi-virtual') {
    throw new Error('Virtual models are not supported for session range extraction; select a physical provider/model directly.');
  }
  const resolved = await resolvePiModelConfigFromResources(
    { cwd: options.cwd, pi: options.pi, home: options.home, env: options.env, modelId: options.modelId },
    resources, authContext,
  );
  assertPiAuxiliaryPhysicalModel(resolved.model.api, 'Extraction');
  // Pi defaults are not known limits for bounded history extraction.
  assertPiAuxiliaryCustomLimits(resources.models, provider, id, 'Extraction');
  return resolved;
}

/** One fresh runtime and registry for all chunks of one extraction. */
export async function createPiRangeExtractionContext(
  options: PiResourceLoaderOptions & { modelId: string; connectionHeaders?: Record<string, string> },
  signal?: AbortSignal,
) {
  if (!/^[^/]+\/.+/.test(options.modelId)) {
    throw new Error('Extraction model must be specified as provider/model.');
  }
  signal?.throwIfAborted();
  const fixedOptions = { cwd: options.cwd, pi: options.pi, home: options.home, projectTrusted: options.projectTrusted, env: { ...(options.env ?? process.env) } };
  const resources = await loadPiResources({ ...fixedOptions, loadExtensions: false, loadPromptResources: false });
  signal?.throwIfAborted();
  const authContext = await createPiConductorAuthContext(fixedOptions, resources);
  try {
    signal?.throwIfAborted();
    const resolved = await resolvePiRangeExtractionModel({ ...fixedOptions, modelId: options.modelId }, resources, authContext);
    signal?.throwIfAborted();
    return {
      model: {
        contextWindow: resolved.model.contextWindow,
        maxTokens: resolved.model.maxTokens,
        stream: (context: Context, requestSignal?: AbortSignal) => {
          const response = authContext.modelRegistry.streamSimple(resolved.model, context, {
            signal: requestSignal, maxTokens: resolved.model.maxTokens, cacheRetention: 'none',
            ...(options.connectionHeaders ? { transformHeaders: (headers) => mergePiConnectionHeaders(headers, options.connectionHeaders!) } : {}),
          });
          return { result: async () => sanitizePiAssistantMessage(await response.result()) };
        },
      },
      close: () => authContext.modelRuntime.settleCredentialWrites(),
    };
  } catch (error) {
    await authContext.modelRuntime.settleCredentialWrites();
    throw error;
  }
}
