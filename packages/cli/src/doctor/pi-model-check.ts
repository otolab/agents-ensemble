import {
  CONDUCTOR_MODEL_ID_ENV,
  PiModelSelectionError,
  PiModelDefinitionError,
  PiResourceFormatError,
  loadPiModelResources,
  resolveConductorModelSetting,
  resolveConductorPiResourcePaths,
  resolvePiModelDetailsFromResources,
  type EnsembleConfig,
  type PiModelResources,
} from '@agents-ensemble/core';
import { displayModelReference } from './model-mapping-check.js';

export interface PiConductorModelDetails {
  source: 'environment' | 'merged_config';
  requested: string;
  provider?: string;
  model?: string;
  modelSelection?: string;
  providerSelection?: string;
  reason?: 'not_applicable' | 'insufficient_information' | 'invalid_resource' | 'invalid_definition' | 'runtime_registry_required' | 'unconfigured' | 'ambiguous' | 'not_found' | 'provider_conflict';
}

export async function checkPiConductorModel(input: {
  repoRoot: string;
  config: EnsembleConfig;
  backend: 'pi' | 'cursor';
  projectTrusted?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<{ status: 'ok' | 'fail' | 'skipped'; summary: string; action?: string; details: PiConductorModelDetails }> {
  const env = input.env ?? process.env;
  const requested = resolveConductorModelSetting({ config: input.config, env });
  const source = env[CONDUCTOR_MODEL_ID_ENV]?.trim() ? 'environment' : 'merged_config';
  const details: PiConductorModelDetails = { source, requested: displayModelReference(requested) };
  if (input.backend !== 'pi') {
    return { status: 'skipped', summary: `conductor model ${details.requested}（${source}）は Cursor backend に委譲。Pi catalog は対象外です。`, details: { ...details, reason: 'not_applicable' } };
  }
  let resources: PiModelResources | undefined;
  try {
    const pi = resolveConductorPiResourcePaths({ repoRoot: input.repoRoot, config: input.config, env });
    resources = await loadPiModelResources({ cwd: input.repoRoot, pi, env, projectTrusted: input.projectTrusted });
    const model = resolvePiModelDetailsFromResources({ modelId: requested }, resources);
    const provider = displayModelReference(model.provider);
    const id = displayModelReference(model.id);
    return {
      status: 'ok',
      summary: `Pi conductor model ${provider}/${id}（指定: ${details.requested}, ${source}; model: ${model.selection.model}, provider: ${model.selection.provider}）。ローカル選択のみ確認、認証・実呼出しは未確認。`,
      details: { ...details, provider, model: id, modelSelection: model.selection.model, providerSelection: model.selection.provider },
    };
  } catch (error) {
    if (error instanceof PiModelDefinitionError) {
      const projectDefinesModel = resources?.modelsLayers.at(-1)?.providers[error.provider]?.models?.some((model) => model.id === error.modelId);
      if (projectDefinesModel) {
        return {
          status: 'fail',
          summary: `Pi conductor model ${displayModelReference(error.provider)}/${displayModelReference(error.modelId)} の project 定義に api または baseUrl がありません。`,
          action: 'Pi models.json のモデルまたは provider に api と baseUrl を設定してください。',
          details: { ...details, reason: 'invalid_definition', provider: displayModelReference(error.provider), model: displayModelReference(error.modelId) },
        };
      }
      return {
        status: 'skipped',
        summary: `Pi conductor model ${displayModelReference(error.provider)}/${displayModelReference(error.modelId)}（指定: ${details.requested}）は user 定義です。registry の既定値・構成は未確認。`,
        details: { ...details, reason: 'runtime_registry_required', provider: displayModelReference(error.provider), model: displayModelReference(error.modelId) },
      };
    }
    if (error instanceof PiResourceFormatError) {
      return {
        status: 'fail',
        summary: 'Pi settings.json または models.json の形式が不正です。conductor model を解決できません。',
        action: 'Pi settings.json / models.json の構文と形式を確認してください。',
        details: { ...details, reason: 'invalid_resource' },
      };
    }
    if (error instanceof PiModelSelectionError) {
      const provider = error.provider === undefined ? undefined : displayModelReference(error.provider);
      const model = error.modelId === undefined ? undefined : displayModelReference(error.modelId);
      const selected = model ? `${provider ? `${provider}/` : ''}${model}` : details.requested;
      return {
        status: 'fail',
        summary: `Pi conductor model ${selected}（指定: ${details.requested}, ${source}）をローカルで解決できません（${error.code === 'not_found' ? 'モデルが見つかりません' : error.code === 'ambiguous' ? 'ID が複数 provider に一致します' : error.code === 'unconfigured' ? 'モデル未設定' : 'provider 指定が競合'}）。`,
        action: 'conductor.model と Pi settings.json / models.json のモデル指定を確認してください。',
        details: { ...details, reason: error.code, ...(provider === undefined ? {} : { provider }), ...(model === undefined ? {} : { model }) },
      };
    }
    return {
      status: 'skipped',
      summary: `Pi conductor model ${details.requested}（${source}）のローカル解決は確認できません。Pi 設定の読取・構成を確認してください。`,
      details: { ...details, reason: 'insufficient_information' },
    };
  }
}
