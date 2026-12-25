import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  JUDGE_CONFIG_MAX_BYTES,
  PiResourceFormatError,
  PiFileModelsStore,
  createPiModelResolutionRuntime,
  hasBuiltinPiChatModel,
  parseJudgeConfiguration,
  validateJudgeConfigurationValue,
  readPiModelsFile,
  resolveConductorPiResourcePaths,
  resolveDefaultAcpSpawn,
  resolvePiResourceRoots,
  type EnsembleConfig,
} from '@agents-ensemble/core';
import { displayModelReference } from './model-mapping-check.js';

export interface JudgeModelDetails {
  selection: 'profile_and_authorizer_not_checked';
  reason?: 'not_applicable' | 'not_configured' | 'insufficient_information' | 'invalid_configuration' | 'invalid_models_resource' | 'empty_template' | 'registry_not_found' | 'registry_unavailable';
  registry?: 'found' | 'not_found' | 'unavailable';
  root?: string;
  provider?: string;
  model?: string;
  localCatalog?: 'builtin' | 'models_json_declaration' | 'not_found' | 'unavailable';
}

type JudgeCheck = { status: 'ok' | 'fail' | 'skipped'; summary: string; action?: string; details: JudgeModelDetails };

export type JudgeRuntimeFactory = typeof createPiModelResolutionRuntime;

export async function checkJudgeModel(input: { repoRoot: string; config: EnsembleConfig; env?: NodeJS.ProcessEnv; createRuntime?: JudgeRuntimeFactory }): Promise<JudgeCheck> {
  const env = input.env ?? process.env;
  const selection = 'profile_and_authorizer_not_checked' as const;
  let preset: string;
  try { preset = resolveDefaultAcpSpawn({ config: input.config, env }).preset; }
  catch {
    return { status: 'skipped', summary: 'worker preset を解決できないため model judge は未確認です。', details: { selection, reason: 'insufficient_information' } };
  }
  if (preset !== 'pi' || input.config.acp.pi?.runtime !== 'builtin') {
    return { status: 'skipped', summary: 'builtin Pi worker model judge は現在の worker preset/runtime では対象外です。', details: { selection, reason: 'not_applicable' } };
  }
  const pi = resolveConductorPiResourcePaths({ repoRoot: input.repoRoot, config: input.config, env });
  const root = resolvePiResourceRoots({ cwd: input.repoRoot, pi, env }).agentDir;
  const details: JudgeModelDetails = { selection, root: displayModelReference(root) };
  const autoReview = input.config.acp.pi?.autoReview;
  let parsed: ReturnType<typeof parseJudgeConfiguration>;
  if (autoReview !== undefined) {
    parsed = validateJudgeConfigurationValue(autoReview);
    if (!parsed && isEmptyJudgeTemplate(autoReview)) {
      return {
        status: 'fail',
        summary: `model judge 設定が空テンプレートのままです（acp.pi.autoReview、root: ${details.root}）。設定されていないため使用時は判断が defer されます。authorizer の選択は未確認。`,
        action: 'user の ensemble config の acp.pi.autoReview の provider と model を設定してください。',
        details: { ...details, reason: 'empty_template' },
      };
    }
    if (!parsed) {
      return {
        status: 'fail',
        summary: `model judge 設定が不正です（acp.pi.autoReview、root: ${details.root}）。使用時は判断が defer されます。authorizer の選択は未確認。`,
        action: 'user の ensemble config の acp.pi.autoReview の provider、model、timeoutMs、maxTokens、reasoning を確認してください。',
        details: { ...details, reason: 'invalid_configuration' },
      };
    }
  } else {
    const path = join(root, 'extensions', 'ensemble-model-judge', 'config.json');
    let source: string;
    try {
      const size = (await stat(path)).size;
      if (size > JUDGE_CONFIG_MAX_BYTES) return invalid(details);
      source = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { status: 'skipped', summary: `model judge 設定が未作成です（root: ${details.root}）。起動時に空の bundled 既定が作成されます。使用可否は未確認。`, details: { ...details, reason: 'not_configured' } };
      }
      return { status: 'skipped', summary: 'model judge 設定を読み取れないため未確認です。', details: { ...details, reason: 'insufficient_information' } };
    }
    parsed = parseJudgeConfiguration(source);
    if (!parsed) {
      let value: unknown;
      try { value = JSON.parse(source); } catch { value = undefined; }
      if (isEmptyJudgeTemplate(value)) return emptyTemplate(details);
      return invalid(details);
    }
  }
  if (!parsed) return invalid(details);
  let localCatalog: NonNullable<JudgeModelDetails['localCatalog']> = 'not_found';
  try {
    const models = await readPiModelsFile(join(root, 'models.json'));
    if (models.providers[parsed.provider]?.models?.some((model) => model.id === parsed.model)) localCatalog = 'models_json_declaration';
    else if (hasBuiltinPiChatModel(parsed.provider, parsed.model)) localCatalog = 'builtin';
  } catch (error) {
    if (error instanceof PiResourceFormatError) {
      return {
        status: 'fail',
        summary: `model judge のローカル models.json の形式が不正です（root: ${details.root}）。judge 設定の形式は確認済み、実行時 registry は未確認。`,
        action: 'builtin Pi worker の models.json の構文と形式を確認してください。',
        details: { ...details, provider: displayModelReference(parsed.provider), model: displayModelReference(parsed.model), reason: 'invalid_models_resource', localCatalog: 'unavailable' },
      };
    }
    localCatalog = 'unavailable';
  }
  const provider = displayModelReference(parsed.provider);
  const model = displayModelReference(parsed.model);
  // F前提確認: builtin Pi worker は Pi セッションの ModelRuntime（builtin +
  // store overlay + handwritten）で解決するため、同じ runtime をオフラインで
  // 生成して find 可否だけを観測する。stream はせず認証も読まない。
  // restoreStoredCatalog 既定=true の offline refresh が store overlay を復元し、
  // lastModified が古い entry は Pi 側で採用されないため、未findはそのまま
  // 「workerでも引けない」に対応する。
  const createRuntime = input.createRuntime ?? createPiModelResolutionRuntime;
  try {
    const runtime = await createRuntime({
      agentDir: root,
      allowModelNetwork: false,
      refreshOnCreate: false,
      // store ファイルを作らずに読むため、conductor と同じ注入ストアを使う。
      modelsStore: new PiFileModelsStore(join(root, 'models-store.json'), { createOnRead: false }),
    });
    if (runtime.getError()) {
      return {
        status: 'fail',
        summary: `model judge ${provider}/${model}（root: ${details.root}）の registry を解決できませんでした。local catalog: ${localCatalog}。`,
        action: 'builtin Pi worker の models.json と models-store.json の形式を確認してください。',
        details: { ...details, provider, model, localCatalog, registry: 'unavailable', reason: 'registry_unavailable' },
      };
    }
    const found = runtime.getModels().some((m) => m.provider === parsed.provider && m.id === parsed.model);
    if (!found) {
      return {
        status: 'fail',
        summary: `model judge ${provider}/${model}（root: ${details.root}）は worker の registry で引けません。local catalog: ${localCatalog}。使用時は判断が defer されます。`,
        action: 'user の models.json で provider と model を定義するか、builtin に存在する model を acp.pi.autoReview または judge 設定に指定してください。models-store が古い場合は同期し直してください。',
        details: { ...details, provider, model, localCatalog, registry: 'not_found', reason: 'registry_not_found' },
      };
    }
    return {
      status: 'ok',
      summary: `model judge ${provider}/${model}（root: ${details.root}）の設定形式と worker registry での解決を確認。local catalog: ${localCatalog}; worker の選択・authorizer 有効化・認証は未確認。`,
      details: { ...details, provider, model, localCatalog, registry: 'found' },
    };
  } catch (error) {
    if (error instanceof PiResourceFormatError) {
      return {
        status: 'fail',
        summary: `model judge のローカル models.json の形式が不正です（root: ${details.root}）。judge 設定の形式は確認済み、実行時 registry は未確認。`,
        action: 'builtin Pi worker の models.json の構文と形式を確認してください。',
        details: { ...details, provider, model, localCatalog: 'unavailable', reason: 'invalid_models_resource', registry: 'unavailable' },
      };
    }
    return {
      status: 'skipped',
      summary: `model judge ${provider}/${model}（root: ${details.root}）の設定形式を確認。local catalog: ${localCatalog}; worker registry は未確認。`,
      details: { ...details, provider, model, localCatalog, registry: 'unavailable', reason: 'insufficient_information' },
    };
  }
}

function isEmptyJudgeTemplate(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const empty = (x: unknown) => x === undefined || x === null || (typeof x === 'string' && !x.trim());
  return empty(v.provider) && empty(v.model);
}

function emptyTemplate(details: JudgeModelDetails): JudgeCheck {
  return {
    status: 'fail',
    summary: `model judge 設定が未作成の空テンプレートです（root: ${details.root}）。設定されていないため使用時は判断が defer されます。authorizer の選択は未確認。`,
    action: 'ensemble-model-judge/config.json の provider と model を設定してください。',
    details: { ...details, reason: 'empty_template' },
  };
}

function invalid(details: JudgeModelDetails): JudgeCheck {
  return {
    status: 'fail',
    summary: `model judge 設定が不正です（root: ${details.root}）。使用時は判断が defer されます。authorizer の選択は未確認。`,
    action: 'ensemble-model-judge/config.json の provider、model、timeoutMs、maxTokens を確認してください。',
    details: { ...details, reason: 'invalid_configuration' },
  };
}
