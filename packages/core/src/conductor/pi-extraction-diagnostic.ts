import { join } from 'node:path';
import { getModel } from '@earendil-works/pi-ai/compat';
import { missingExtractionLimits, splitExtractionModelId, validExtractionLimit } from '../dispatch/session-range-extraction-conditions.js';
import { loadPiResources, type PiResourceLoaderOptions } from './pi-resource-loader.js';

export interface PiExtractionDiagnosticCheck {
  id: 'format' | 'model' | 'physical' | 'contextWindow' | 'maxTokens';
  status: 'ok' | 'fail' | 'unknown';
  message: string;
  action?: string;
}

export interface PiExtractionDiagnostic {
  usage: 'extraction';
  model: string;
  status: 'ok' | 'fail' | 'unknown';
  checks: PiExtractionDiagnosticCheck[];
  note: string;
}

/** Inspect only local configuration; do not create a runtime or resolve credentials. */
export async function diagnosePiExtractionModel(
  options: PiResourceLoaderOptions & { modelId: string },
): Promise<PiExtractionDiagnostic> {
  const checks: PiExtractionDiagnosticCheck[] = [];
  const selection = splitExtractionModelId(options.modelId);
  const finish = (): PiExtractionDiagnostic => ({
    usage: 'extraction',
    model: options.modelId,
    status: checks.some((check) => check.status === 'fail') ? 'fail'
      : checks.some((check) => check.status === 'unknown') ? 'unknown' : 'ok',
    checks,
    note: 'Local configuration checks only; runtime registry, authentication, provider limits, input budget and future configuration changes are not verified.',
  });
  if (!selection) {
    checks.push({ id: 'format', status: 'fail', message: 'Extraction requires a direct provider/model.', action: 'Specify the physical provider/model passed to extract_session_range.' });
    return finish();
  }
  checks.push({ id: 'format', status: 'ok', message: 'Direct provider/model specified.' });
  if (options.modelId !== options.modelId.trim()) {
    checks.push({ id: 'model', status: 'unknown', message: 'The model ID has surrounding whitespace; runtime selection normalizes it.', action: 'Specify the exact provider/model without surrounding whitespace.' });
    return finish();
  }
  const resources = await loadPiResources({ ...options, loadExtensions: false, loadPromptResources: false, loadSkillContents: false });
  const { provider, id } = selection;
  const config = resources.models.providers[provider];
  const definition = config?.models?.find((candidate) => candidate.id === id);
  const override = config?.modelOverrides?.[id];
  const builtin = getModel(provider as never, id as never);
  const location = `${join(resources.roots.agentDir, 'models.json')} (user) or ${join(resources.roots.projectDir, 'models.json')} (project takes precedence)`;
  if (!definition && !builtin) {
    checks.push({ id: 'model', status: 'unknown', message: 'Model is not in the local built-in catalog or models.json; runtime registry was not inspected.', action: `Check provider/model and ${location}.` });
    return finish();
  }
  if (definition && (!(definition.api ?? config?.api) || !(definition.baseUrl ?? config?.baseUrl))) {
    checks.push({ id: 'model', status: 'unknown', message: 'Custom model is present, but its local API or baseUrl is missing; runtime resolution was not checked.', action: `Check the model and provider in ${location}.` });
  } else {
    checks.push({ id: 'model', status: 'ok', message: definition ? 'Custom model found in merged models.json.' : 'Model found in the built-in catalog.' });
  }
  const api = definition ? (definition.api ?? config?.api) : builtin?.api;
  if (api === 'pi-virtual') {
    checks.push({ id: 'physical', status: 'fail', message: 'Virtual models are not supported for extraction.', action: 'Select a physical provider/model.' });
  } else if (typeof api !== 'string' || !api) {
    checks.push({ id: 'physical', status: 'unknown', message: 'Model API is not known from local configuration.', action: `Check the model API in ${location}.` });
  } else {
    checks.push({ id: 'physical', status: 'ok', message: 'Local model API is not virtual.' });
  }
  const missing = missingExtractionLimits(definition, override);
  for (const field of ['contextWindow', 'maxTokens'] as const) {
    // applyPiModelOverride applies every value except undefined, including null.
    const value = override?.[field] !== undefined ? override[field] : (definition ? definition[field] : builtin?.[field]);
    if (missing.includes(field)) {
      checks.push({ id: field, status: 'fail', message: `${field} is not explicitly configured for this custom model.`, action: `Set ${field} on the model or modelOverrides in ${location}.` });
    } else if (!validExtractionLimit(value)) {
      checks.push({ id: field, status: 'fail', message: `${field} must be a positive safe integer.`, action: `Correct ${field} in ${location}.` });
    } else {
      checks.push({ id: field, status: 'ok', message: `${field}: ${value} (local configuration).` });
    }
  }
  return finish();
}
