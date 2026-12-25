import type { PiModelCost } from './pi-resource-loader.js';

/** Defaults for model construction, not for deciding whether a cost estimate exists. */
export function emptyPiModelCost(): PiModelCost {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}
