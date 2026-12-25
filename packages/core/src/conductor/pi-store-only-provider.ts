import { envApiKeyAuth, isModelType, type AnyModel, type Provider } from '@earendil-works/pi-ai';
import { getApiProvider, getClassifierApiProvider, getImagesApiProvider } from '@earendil-works/pi-ai/compat';

const storeOnlyMarker = Symbol('pi-store-only-provider');

type StoreOnlyProvider = Provider & { [storeOnlyMarker]?: true };

export function isPiStoreOnlyProvider(provider: Provider | undefined): boolean {
  return (provider as StoreOnlyProvider | undefined)?.[storeOnlyMarker] === true;
}

/** A custom cached catalog with no handwritten provider definition.
 *
 * Catalog models stay native: in particular, their headers are not copied to
 * extension definitions, where Pi would interpret literal values as commands.
 * Pi's credential store owns auth resolution and availability checks.
 */
export function createPiStoreOnlyProvider(id: string): Provider {
  let models: readonly AnyModel[] = [];
  return {
    [storeOnlyMarker]: true,
    id,
    name: id,
    auth: { apiKey: envApiKeyAuth('API key', []) },
    getModels: () => models.filter((model) => isModelType(model, 'chat')),
    getAllModels: () => models,
    refreshModels: async (context) => {
      await context.publish({ update: () => { models = context.stored?.models ?? []; } });
    },
    stream: (model, context, options) => {
      const api = getApiProvider(model.api);
      if (!api) throw new Error(`No Pi API provider registered for ${model.api}`);
      return api.stream(model, context, options);
    },
    streamSimple: (model, context, options) => {
      const api = getApiProvider(model.api);
      if (!api) throw new Error(`No Pi API provider registered for ${model.api}`);
      return api.streamSimple(model, context, options);
    },
    generateImages: (model, context, options) => {
      const api = getImagesApiProvider(model.api);
      if (!api) throw new Error(`No Pi image API provider registered for ${model.api}`);
      return api.generateImages(model, context, options);
    },
    classify: (model, context, options) => {
      const api = getClassifierApiProvider(model.api);
      if (!api) throw new Error(`No Pi classifier API provider registered for ${model.api}`);
      return api.classify(model, context, options);
    },
  } as StoreOnlyProvider;
}
