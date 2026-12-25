import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai';

/** Validate source schemas with Pi without auth, store creation, or network. */
export async function validatePiHandwrittenSources(paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    const validation = await ModelRuntime.create({ modelsPath: path, credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(), allowModelNetwork: false, refreshOnCreate: false });
    try {
      const error = validation.getError();
      // A provider can legitimately need fields from the other source layer.
      if (error && /(?:Invalid models\.json schema|Failed to (?:load|parse) models\.json):/.test(error)) throw new Error(error);
    } finally { await validation.dispose(); }
  }
}
