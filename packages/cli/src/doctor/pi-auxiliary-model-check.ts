import {
  PiAuxiliaryModelError,
  PiModelDefinitionError,
  PiModelSelectionError,
  PiResourceFormatError,
  assertPiAuxiliaryCustomLimits,
  assertPiAuxiliaryPhysicalModel,
  assertPiAuxiliaryPositiveLimits,
  loadPiModelResources,
  resolveConductorModelSetting,
  resolveConductorPiResourcePaths,
  resolvePiStaticModelInfoFromResources,
  resolvePiModelSelection,
  type EnsembleConfig,
  type PiModelResources,
} from '@agents-ensemble/core';
import { displayModelReference } from './model-mapping-check.js';
import type { PiConductorModelDetails } from './pi-model-check.js';

type Usage = 'extraction' | 'compaction';
type Status = 'ok' | 'fail' | 'skipped';
export interface PiAuxiliaryModelDetails {
  usage: Usage;
  selection: 'dedicated' | 'inherited_conductor' | 'session_or_history' | 'pi_standard' | 'not_applicable';
  source: string;
  requested?: string;
  provider?: string;
  model?: string;
  reason?: string;
}
type Result = { status: Status; summary: string; action?: string; details: PiAuxiliaryModelDetails };

class ExtractionInputBudgetError extends Error {}

// Call only after positive integer validation. This is the input-independent
// necessary condition; the runtime still checks the actual estimated input.
function assertExtractionInputBudget(model: { contextWindow: unknown; maxTokens: unknown }): void {
  if (typeof model.contextWindow === 'number' && typeof model.maxTokens === 'number' && model.contextWindow <= model.maxTokens) {
    throw new ExtractionInputBudgetError();
  }
}

/** Inspect only configuration and the static catalog; never create a Pi runtime. */
export async function checkPiAuxiliaryModels(input: {
  repoRoot: string;
  config: EnsembleConfig;
  backend: 'pi' | 'cursor';
  projectTrusted?: boolean;
  conductor: { status: Status; details: PiConductorModelDetails };
  env?: NodeJS.ProcessEnv;
}): Promise<{ extraction: Result; compaction: Result }> {
  const pi = input.config.conductor.pi;
  const extractionModel = pi?.extraction?.model;
  const compactionModel = pi?.compaction?.model;
  const extractionDetails: PiAuxiliaryModelDetails = extractionModel
    ? { usage: 'extraction', selection: 'dedicated', source: 'conductor.pi.extraction.model', requested: displayModelReference(extractionModel) }
    : { usage: 'extraction', selection: 'inherited_conductor', source: '起動時の実効 conductor model' };
  const compactionDetails: PiAuxiliaryModelDetails = pi?.compaction?.enabled === false
    ? { usage: 'compaction', selection: 'pi_standard', source: 'conductor.pi.compaction.enabled' }
    : compactionModel
      ? { usage: 'compaction', selection: 'dedicated', source: 'conductor.pi.compaction.model', requested: displayModelReference(compactionModel) }
      : { usage: 'compaction', selection: 'session_or_history', source: 'live session / 履歴' };

  if (input.backend !== 'pi') {
    const skip = (details: PiAuxiliaryModelDetails): Result => ({ status: 'skipped', summary: `Pi ${details.usage} は Cursor backend では対象外です。`, details: { ...details, selection: 'not_applicable', reason: 'not_applicable' } });
    return { extraction: skip(extractionDetails), compaction: skip(compactionDetails) };
  }
  const delegated: Result | undefined = compactionDetails.selection === 'pi_standard'
    ? { status: 'skipped', summary: 'Pi compaction は無効です。ensemble の専用 compaction は使わず、Pi 標準に委譲します。', details: { ...compactionDetails, reason: 'disabled' } }
    : compactionDetails.selection === 'session_or_history'
      ? { status: 'skipped', summary: 'Pi compaction は専用モデル未指定。実行時に直近 assistant 履歴のモデル、なければ live session model を使うため、実効モデルは未確定です。', details: { ...compactionDetails, reason: 'runtime_session_or_history' } }
      : undefined;

  let resources: PiModelResources;
  try {
    const env = input.env ?? process.env;
    const paths = resolveConductorPiResourcePaths({ repoRoot: input.repoRoot, config: input.config, env });
    resources = await loadPiModelResources({ cwd: input.repoRoot, pi: paths, env, projectTrusted: input.projectTrusted });
  } catch (error) {
    const failed = error instanceof PiResourceFormatError;
    const invalidSchema = failed && error.message.startsWith('Invalid models.json schema:');
    const unavailable = (details: PiAuxiliaryModelDetails): Result => ({
      status: failed ? 'fail' : 'skipped',
      summary: `Pi ${details.usage} のモデル設定は${invalidSchema ? 'models.json が Pi の schema に不適合' : failed ? 'Pi settings.json / models.json の形式が不正' : 'Pi resource の読取不能'}のため解決できません。`,
      ...(failed ? { action: invalidSchema ? 'Pi models.json の schema とモデルの contextWindow / maxTokens を含む各値を確認してください。' : 'Pi settings.json / models.json の構文と形式を確認してください。' } : {}),
      details: { ...details, reason: failed ? 'invalid_resource' : 'insufficient_information' },
    });
    return { extraction: unavailable(extractionDetails), compaction: delegated ?? unavailable(compactionDetails) };
  }

  const inspect = (details: PiAuxiliaryModelDetails, requested: string): Result => {
    const usage = details.usage === 'extraction' ? 'Extraction' : 'Compaction';
    const label = details.selection === 'dedicated' ? '専用' : '起動時の実効 conductor から継承';
    let provider: string | undefined;
    let modelId: string | undefined;
    try {
      const selection = resolvePiModelSelection(requested, resources.settings, resources.models);
      provider = selection.provider;
      modelId = selection.modelId;
      const config = resources.models.providers[provider];
      const definition = config?.models?.find((item) => item.id === modelId);
      const override = config?.modelOverrides?.[modelId];
      // An explicit virtual API cannot be a physical auxiliary model. Check it
      // first, as runtime does, and inspect limits even if registry defaults are unknown.
      if (definition && (definition.api ?? config?.api) === 'pi-virtual') assertPiAuxiliaryPhysicalModel('pi-virtual', usage);
      assertPiAuxiliaryCustomLimits(resources.models, provider, modelId, usage);
      if (definition) {
        const limits = {
          contextWindow: override?.contextWindow !== undefined ? override.contextWindow : definition.contextWindow,
          maxTokens: override?.maxTokens !== undefined ? override.maxTokens : definition.maxTokens,
        };
        assertPiAuxiliaryPositiveLimits(limits, usage);
        if (details.usage === 'extraction') assertExtractionInputBudget(limits);
      }
      const { details: model, api } = resolvePiStaticModelInfoFromResources({ modelId: requested }, resources);
      assertPiAuxiliaryPhysicalModel(api, usage);
      assertPiAuxiliaryPositiveLimits(model, usage);
      if (details.usage === 'extraction') assertExtractionInputBudget(model);
      const safeProvider = displayModelReference(model.provider);
      const safeModel = displayModelReference(model.id);
      const resolvedDetails = { ...details, provider: safeProvider, model: safeModel };
      if (details.selection === 'inherited_conductor' && input.conductor.status !== 'ok') {
        return { status: 'skipped', summary: `Pi extraction は起動時 conductor model ${safeProvider}/${safeModel} を継承予定ですが、conductor の解決が未確認のため実効値は未確定です。`, details: { ...resolvedDetails, reason: 'conductor_unavailable' } };
      }
      return {
        status: 'ok',
        summary: `Pi ${details.usage} model ${safeProvider}/${safeModel}（${label}; ${details.source}）。ローカルのモデル・用途条件のみ確認、認証・実呼出し・入力依存の成功は未確認。`,
        details: resolvedDetails,
      };
    } catch (error) {
      const safeProvider = provider === undefined ? undefined : displayModelReference(provider);
      const safeModel = modelId === undefined ? undefined : displayModelReference(modelId);
      const reference = safeModel ? `${safeProvider ? `${safeProvider}/` : ''}${safeModel}` : (details.requested ?? displayModelReference(requested));
      const identified = { ...details, ...(safeProvider === undefined ? {} : { provider: safeProvider }), ...(safeModel === undefined ? {} : { model: safeModel }) };
      if (error instanceof PiAuxiliaryModelError) {
        const reason = error.code === 'virtual' ? 'virtual model は使用不可' : error.code === 'missing_limits' ? 'custom model の contextWindow / maxTokens 明示値が不足' : 'contextWindow / maxTokens は正の安全な整数が必要';
        return { status: 'fail', summary: `Pi ${details.usage} model ${reference}（${label}）は使用できません: ${reason}。`, action: `${details.source} と Pi models.json のモデルおよび上限を確認してください。`, details: { ...identified, reason: error.code } };
      }
      if (error instanceof ExtractionInputBudgetError) {
        return {
          status: 'fail',
          summary: `Pi extraction model ${reference}（${label}）は contextWindow が maxTokens 以下のため入力予算がありません。`,
          action: `${details.source} と Pi models.json の model / modelOverrides の上限を確認し、contextWindow を maxTokens より大きくしてください。`,
          details: { ...identified, reason: 'insufficient_input_budget' },
        };
      }
      if (error instanceof PiModelSelectionError) {
        // An inherited selection that cannot start is not an independent model.
        if (details.selection === 'inherited_conductor') return { status: 'skipped', summary: 'Pi extraction は起動時の実効 conductor model を継承しますが、conductor model を解決できず未確定です。', details: { ...identified, reason: 'conductor_unavailable' } };
        return { status: 'fail', summary: `Pi ${details.usage} model ${reference}（専用）はローカルで見つかりません。`, action: `${details.source} と Pi models.json のモデル指定を確認してください。`, details: { ...identified, reason: error.code } };
      }
      if (error instanceof PiModelDefinitionError) {
        const projectDefines = resources.modelsLayers.at(-1)?.providers[error.provider]?.models?.some((item) => item.id === error.modelId);
        if (projectDefines) return { status: 'fail', summary: `Pi ${details.usage} model ${reference} の project 定義に api または baseUrl がありません。`, action: 'Pi models.json のモデルまたは provider に api と baseUrl を設定してください。', details: { ...identified, reason: 'invalid_definition' } };
        return { status: 'skipped', summary: `Pi ${details.usage} model ${reference}（${label}）は user 定義です。実行時 registry の既定値・構成は未確認。`, details: { ...identified, reason: 'runtime_registry_required' } };
      }
      return { status: 'skipped', summary: `Pi ${details.usage} model ${reference}（${label}）を静的に確認できません。`, details: { ...identified, reason: 'insufficient_information' } };
    }
  };

  const conductorRequest = resolveConductorModelSetting({ config: input.config, env: input.env ?? process.env });
  return { extraction: inspect(extractionDetails, extractionModel ?? conductorRequest), compaction: delegated ?? inspect(compactionDetails, compactionModel!) };
}
