import type { Context } from '@earendil-works/pi-ai';
import { missingExtractionLimits, splitExtractionModelId } from '../dispatch/session-range-extraction-conditions.js';
import { createPiConductorAuthContext } from './conductor-pi-auth.js';
import { resolvePiModelConfigFromResources, sanitizePiAssistantMessage } from './pi-conductor-agent.js';
import { loadPiResources, type PiResourceLoaderOptions, type PiResources } from './pi-resource-loader.js';

/** Resolve only a direct physical model using the conductor's model/auth rules. */
export async function resolvePiRangeExtractionModel(
  options: PiResourceLoaderOptions & { modelId: string },
  resources: PiResources,
  authContext: Awaited<ReturnType<typeof createPiConductorAuthContext>>,
) {
  const selection = splitExtractionModelId(options.modelId);
  if (!selection) {
    throw new Error('Extraction model must be specified as provider/model. Use ensemble models show <provider/model> --usage extraction before retrying.');
  }
  const { provider, id } = selection;
  const projectDefinesModel = resources.modelsLayers.at(-1)?.providers[provider]?.models?.some((model) => model.id === id);
  if (!projectDefinesModel && authContext.modelRegistry.find(provider, id)?.api === 'pi-virtual') {
    throw new Error('Virtual models are not supported for session range extraction; select a physical provider/model and use ensemble models show <provider/model> --usage extraction before retrying.');
  }
  let resolved: Awaited<ReturnType<typeof resolvePiModelConfigFromResources>>;
  try {
    resolved = await resolvePiModelConfigFromResources(
      { cwd: options.cwd, pi: options.pi, home: options.home, env: options.env, modelId: options.modelId },
      resources, authContext,
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Pi conductor model "') && error.message.includes('was not found in pi-ai or models.json')) {
      throw new Error(`${error.message} Check ensemble models show <provider/model> --usage extraction and fix the model selection before retrying.`);
    }
    throw error;
  }
  if (resolved.model.api === 'pi-virtual') {
    throw new Error('Virtual models are not supported for session range extraction; select a physical provider/model and use ensemble models show <provider/model> --usage extraction before retrying.');
  }
  // Pi supplies defaults for omitted custom model limits. They are useful for
  // ordinary chat but are not known limits for bounded history extraction.
  const config = resources.models.providers[provider];
  const definition = config?.models?.find((candidate) => candidate.id === id);
  const override = config?.modelOverrides?.[id];
  if (missingExtractionLimits(definition, override).length) {
    throw new Error('Extraction model contextWindow and maxTokens must be explicitly configured for a custom model. Fix models.json and use ensemble models show <provider/model> --usage extraction before retrying.');
  }
  return resolved;
}

/** One fresh runtime and registry for all chunks of one extraction. */
export async function createPiRangeExtractionContext(
  options: PiResourceLoaderOptions & { modelId: string },
  signal?: AbortSignal,
) {
  if (!/^[^/]+\/.+/.test(options.modelId)) {
    throw new Error('Extraction model must be specified as provider/model. Use ensemble models show <provider/model> --usage extraction before retrying.');
  }
  signal?.throwIfAborted();
  const fixedOptions = { cwd: options.cwd, pi: options.pi, home: options.home, env: { ...(options.env ?? process.env) } };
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
