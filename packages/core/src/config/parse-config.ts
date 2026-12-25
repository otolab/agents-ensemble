import { validateHeaderName, validateHeaderValue } from 'node:http';
import {
  isBuiltinAcpPresetId,
  type BuiltinAcpPresetId,
} from '../acp/resolve-acp-spawn.js';
import type { WorkerWorktreeMode } from '../worktree/worktree.js';
import { MIN_TOOL_RESULT_TRUNCATE_TOKENS } from './types.js';
import type {
  ConductorBackend,
  AcpModelCatalogLayerEntry,
  AcpModelTag,
  EnsembleAcpPiConfig,
  EnsembleAcpPiAutoReviewConfig,
  EnsembleConfigControlConfig,
  EnsembleConductorConfig,
  EnsembleConfig,
  EnsembleConfigLayer,
  EnsembleConductorPiConfig,
  EnsembleGitHubAuthConfig,
  EnsembleGitHubConfig,
  EnsembleGitHubMonitorConfig,
  EnsembleProfileConfig,
  EnsembleSessionConfig,
  EnsembleSessionMaxTurnsConfig,
  EnsembleSessionPostLoopConfig,
  EnsembleTuiConfig,
  TuiForceHyperlinkMode,
  TuiLayoutMode,
} from './types.js';

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function setRecordEntry<T>(
  record: Record<string, T>,
  key: string,
  value: T,
): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function parseWorktreeMode(value: unknown): WorkerWorktreeMode | undefined {
  const raw = readString(value);
  if (!raw) {
    return undefined;
  }
  const normalized = raw.toLowerCase().replace(/_/g, '-');
  if (normalized === 'isolated') {
    return 'isolated';
  }
  if (normalized === 'in-repo') {
    return 'in_repo';
  }
  return undefined;
}

function parseProfileConfig(raw: unknown): EnsembleProfileConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const defaultProfile = readString(obj.default);
  const runDefault = readString(obj.runDefault);
  return {
    ...(defaultProfile ? { default: defaultProfile } : {}),
    ...(runDefault ? { runDefault } : {}),
  };
}

function parseConfigControlConfig(
  raw: unknown,
): EnsembleConfigControlConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const loadProjectConfig = readBoolean(obj.loadProjectConfig);
  return loadProjectConfig === undefined ? undefined : { loadProjectConfig };
}

function parseConductorConfig(raw: unknown): EnsembleConductorConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const model = readString(obj.model);
  const reasoning = readString(obj.reasoning);
  if (obj.reasoning !== undefined && reasoning === undefined) {
    throw new Error('conductor.reasoning must be a non-empty string');
  }
  const backend = parseConductorBackend(obj.backend);
  const verbose = readBoolean(obj.verbose);
  const pi = parseConductorPiConfig(obj.pi);
  const connection = parseConductorConnection(obj.connection);
  let mcp: { servers: string[] } | undefined;
  if (obj.mcp !== undefined) {
    const rawMcp = readObject(obj.mcp);
    if (!rawMcp || !Array.isArray(rawMcp.servers) || !rawMcp.servers.every((name: unknown) => typeof name === 'string' && name.trim().length > 0)) {
      throw new Error('conductor.mcp.servers must be an array of non-empty strings');
    }
    mcp = { servers: rawMcp.servers as string[] };
  }
  if (
    model === undefined &&
    reasoning === undefined &&
    backend === undefined &&
    verbose === undefined &&
    pi === undefined &&
    connection === undefined &&
    mcp === undefined
  ) {
    return undefined;
  }
  return {
    ...(model !== undefined ? { model } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(backend !== undefined ? { backend } : {}),
    ...(verbose !== undefined ? { verbose } : {}),
    ...(pi !== undefined ? { pi } : {}),
    ...(connection !== undefined ? { connection } : {}),
    ...(mcp !== undefined ? { mcp } : {}),
  } as EnsembleConductorConfig;
}

function parseConductorConnection(raw: unknown): EnsembleConductorConfig['connection'] {
  if (raw === undefined) return undefined;
  const connection = readObject(raw);
  if (!connection) throw new Error('conductor.connection must be an object');
  if (connection.headers === undefined) return {};
  const source = readObject(connection.headers);
  if (!source) throw new Error('conductor.connection.headers must be a string map');
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (typeof value !== 'string') throw new Error('conductor.connection.headers values must be strings');
    try {
      validateHeaderName(name);
      validateHeaderValue(name, value);
    } catch {
      throw new Error('conductor.connection.headers contains an invalid HTTP header');
    }
    const normalized = name.toLowerCase();
    if (Object.hasOwn(headers, normalized)) throw new Error('conductor.connection.headers contains duplicate header names');
    setRecordEntry(headers, normalized, value);
  }
  return { headers };
}

function parseConductorPiConfig(raw: unknown): EnsembleConductorPiConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const agentDir = readString(obj.agentDir);
  const projectDir = readString(obj.projectDir);
  if (obj.chunkedCompaction !== undefined) {
    throw new Error('conductor.pi.chunkedCompaction was removed; migrate to conductor.pi.compaction and remove chunkTokens');
  }
  const parseModel = (value: unknown, path: string) => {
    if (value === undefined) return undefined;
    const model = readString(value);
    if (!model || !/^[^/\s]+\/[^\s]+$/.test(model)) {
      throw new Error(`${path} must be a physical provider/model`);
    }
    return model;
  };
  let extraction: EnsembleConductorPiConfig['extraction'];
  if (obj.extraction !== undefined) {
    const rawExtraction = readObject(obj.extraction);
    if (!rawExtraction) throw new Error('conductor.pi.extraction must be an object');
    const model = parseModel(rawExtraction.model, 'conductor.pi.extraction.model');
    extraction = { ...(model !== undefined ? { model } : {}) };
  }
  let compaction: EnsembleConductorPiConfig['compaction'];
  if (obj.compaction !== undefined) {
    const rawCompaction = readObject(obj.compaction);
    if (!rawCompaction) throw new Error('conductor.pi.compaction must be an object');
    if (rawCompaction.chunkTokens !== undefined) throw new Error('conductor.pi.compaction.chunkTokens was removed');
    if (rawCompaction.mode !== undefined) throw new Error('conductor.pi.compaction.mode is not supported; no public mode switch is available.');
    const enabled = readBoolean(rawCompaction.enabled);
    if (rawCompaction.enabled !== undefined && enabled === undefined) {
      throw new Error('conductor.pi.compaction.enabled must be a boolean');
    }
    const model = parseModel(rawCompaction.model, 'conductor.pi.compaction.model');
    const toolResultTruncateTokens = rawCompaction.toolResultTruncateTokens;
    if (toolResultTruncateTokens !== undefined && (typeof toolResultTruncateTokens !== 'number' || !Number.isSafeInteger(toolResultTruncateTokens) || toolResultTruncateTokens < MIN_TOOL_RESULT_TRUNCATE_TOKENS)) {
      throw new Error(`conductor.pi.compaction.toolResultTruncateTokens must be a safe integer >= ${MIN_TOOL_RESULT_TRUNCATE_TOKENS}`);
    }
    const maxWorkReferences = rawCompaction.maxWorkReferences;
    if (maxWorkReferences !== undefined && (typeof maxWorkReferences !== 'number' || !Number.isSafeInteger(maxWorkReferences) || maxWorkReferences < 0)) {
      throw new Error('conductor.pi.compaction.maxWorkReferences must be a non-negative safe integer');
    }
    let stageMaxTokens: NonNullable<EnsembleConductorPiConfig['compaction']>['stageMaxTokens'];
    if (rawCompaction.stageMaxTokens !== undefined) {
      const source = 'conductor.pi.compaction.stageMaxTokens';
      const stages = readObject(rawCompaction.stageMaxTokens);
      if (!stages) throw new Error(`${source} must be an object`);
      stageMaxTokens = {};
      for (const [key, value] of Object.entries(stages)) {
        if (key !== 'topics' && key !== 'continuation' && key !== 'instructions') {
          throw new Error(`${source}.${key} is not a recognized stage`);
        }
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
          throw new Error(`${source}.${key} must be a positive safe integer`);
        }
        stageMaxTokens[key] = value;
      }
    }
    let thresholds: NonNullable<EnsembleConductorPiConfig['compaction']>['thresholds'];
    if (rawCompaction.thresholds !== undefined) {
      const source = 'conductor.pi.compaction.thresholds';
      const record = readObject(rawCompaction.thresholds);
      if (!record) throw new Error(`${source} must be an object`);
      thresholds = {};
      for (const [key, value] of Object.entries(record)) {
        if (key !== 'highMark' && key !== 'lowMark') throw new Error(`${source}.${key} is not recognized`);
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
          throw new Error(`${source}.${key} must be a non-negative safe integer`);
        }
        thresholds[key] = value;
      }
    }
    compaction = { ...(toolResultTruncateTokens !== undefined ? { toolResultTruncateTokens } : {}), ...(enabled !== undefined ? { enabled } : {}), ...(model !== undefined ? { model } : {}), ...(maxWorkReferences !== undefined ? { maxWorkReferences } : {}), ...(stageMaxTokens !== undefined ? { stageMaxTokens } : {}), ...(thresholds !== undefined ? { thresholds } : {}) };
  }
  if (agentDir === undefined && projectDir === undefined && extraction === undefined && compaction === undefined) return undefined;
  return {
    ...(agentDir !== undefined ? { agentDir } : {}),
    ...(projectDir !== undefined ? { projectDir } : {}),
    ...(extraction !== undefined ? { extraction } : {}),
    ...(compaction !== undefined ? { compaction } : {}),
  };
}

function parseConductorBackend(value: unknown): ConductorBackend | undefined {
  const raw = readString(value);
  return raw === 'cursor' || raw === 'pi' ? raw : undefined;
}

function parseStringMap(
  raw: unknown,
  label: string,
): Record<string, string> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') {
      continue;
    }
    env[key] = value;
  }
  return Object.keys(env).length > 0 ? env : undefined;
}

function parseAcpModels(
  raw: unknown,
): Record<string, AcpModelCatalogLayerEntry> | undefined {
  const obj = readObject(raw);
  if (!obj) return undefined;
  const models: Record<string, AcpModelCatalogLayerEntry> = {};
  for (const [key, value] of Object.entries(obj)) {
    const modelKey = key.trim();
    if (!modelKey) continue;
    const modelId = readString(value);
    if (modelId) {
      setRecordEntry(models, modelKey, modelId);
      continue;
    }

    const entry = readObject(value);
    if (!entry) continue;
    const model = readString(entry.model);
    const reasoning = readString(entry.reasoning);
    const cursorFast = entry.cursorFast;
    if (entry.model !== undefined && !model) {
      throw new Error(`acp.models.${modelKey}.model must be a non-empty string`);
    }
    if (entry.reasoning !== undefined && !reasoning) {
      throw new Error(`acp.models.${modelKey}.reasoning must be a non-empty string`);
    }
    if (cursorFast !== undefined && typeof cursorFast !== 'boolean') {
      throw new Error(`acp.models.${modelKey}.cursorFast must be a boolean`);
    }
    if (model || reasoning || cursorFast !== undefined) {
      setRecordEntry(models, modelKey, {
        ...(model ? { model } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(cursorFast !== undefined ? { cursorFast } : {}),
      });
    }
  }
  return Object.keys(models).length > 0 ? models : undefined;
}

function parseAcpTags(
  raw: unknown,
): Record<string, string> | undefined {
  const obj = readObject(raw);
  if (!obj) return undefined;
  const tags: Record<string, string> = {};
  for (const [tag, rawModelKey] of Object.entries(obj)) {
    const modelKey = readString(rawModelKey);
    if (modelKey) {
      setRecordEntry(tags, tag, modelKey);
    }
  }
  return Object.keys(tags).length > 0 ? tags : undefined;
}

function parseAutoReview(raw: unknown): EnsembleAcpPiAutoReviewConfig | undefined {
  const obj = readObject(raw);
  // オブジェクトでない autoReview も「存在するが不正」として空オブジェクトで残す。
  if (!obj) return {};
  // 不正値は throw しない。警告＋defer は load / judge 側で扱うため、
  // 型の取れる項目だけを素通しで残す（検証は pi judge の規則で後段に行う）。
  const provider = readString(obj.provider);
  const model = readString(obj.model);
  const timeoutMs = readNumber(obj.timeoutMs);
  const maxTokens = readNumber(obj.maxTokens);
  const reasoning = readString(obj.reasoning);
  return {
    // 型が合わない項目も「存在するが不正」として残す。落とすと未設定と区別できず、
    // 既存 config.json へフォールバックしてしまうため、生値をそのまま保持する。
    ...(obj.provider !== undefined ? { provider: (provider ?? obj.provider) as never } : {}),
    ...(obj.model !== undefined ? { model: (model ?? obj.model) as never } : {}),
    ...(obj.timeoutMs !== undefined ? { timeoutMs: (timeoutMs ?? obj.timeoutMs) as never } : {}),
    ...(obj.maxTokens !== undefined ? { maxTokens: (maxTokens ?? obj.maxTokens) as never } : {}),
    ...(obj.reasoning !== undefined ? { reasoning: (reasoning ?? obj.reasoning) as never } : {}),
  };
}

function parseAcpPiConfig(raw: unknown): EnsembleAcpPiConfig | undefined {
  const obj = readObject(raw);
  if (!obj) return undefined;

  const runtime = readString(obj.runtime);
  if (
    obj.runtime !== undefined &&
    runtime !== 'byo' &&
    runtime !== 'builtin'
  ) {
    throw new Error('acp.pi.runtime must be "byo" or "builtin"');
  }
  const autoReview =
    obj.autoReview !== undefined ? parseAutoReview(obj.autoReview) : undefined;

  // Keep an explicit `byo` while merging layers so it can override a lower
  // layer's `builtin`. loadEnsembleConfig removes the default after merging.
  if (runtime !== 'byo' && runtime !== 'builtin' && autoReview === undefined) return undefined;
  return {
    ...(runtime === 'byo' || runtime === 'builtin' ? { runtime } : {}),
    ...(autoReview !== undefined ? { autoReview } : {}),
  };
}

function parseAcpConfig(raw: unknown): EnsembleConfigLayer['acp'] {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const preset = readString(obj.defaultPreset);
  const env = parseStringMap(obj.env, 'acp.env');
  const models = parseAcpModels(obj.models);
  const tags = parseAcpTags(obj.tags);
  const pi = parseAcpPiConfig(obj.pi);
  const validPreset =
    preset && isBuiltinAcpPresetId(preset) ? (preset as BuiltinAcpPresetId) : undefined;
  if (
    validPreset === undefined &&
    env === undefined &&
    models === undefined &&
    tags === undefined &&
    pi === undefined
  ) {
    return undefined;
  }
  return {
    ...(validPreset !== undefined ? { defaultPreset: validPreset } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(models !== undefined ? { models } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(pi !== undefined ? { pi } : {}),
  };
}

function parseSessionMaxTurns(raw: unknown): EnsembleSessionMaxTurnsConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const tty = readNumber(obj.tty);
  const nonTty = readNumber(obj.nonTty);
  if (tty === undefined && nonTty === undefined) {
    return undefined;
  }
  return {
    ...(tty !== undefined ? { tty } : {}),
    ...(nonTty !== undefined ? { nonTty } : {}),
  } as EnsembleSessionMaxTurnsConfig;
}

function parseSessionPostLoop(raw: unknown): EnsembleSessionPostLoopConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const wait = readBoolean(obj.wait);
  return wait === undefined ? undefined : { wait };
}

function parseSessionConfig(raw: unknown): EnsembleSessionConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const worktree = parseWorktreeMode(obj.worktree);
  const lazyWorkers = readBoolean(obj.lazyWorkers);
  const maxTurns = parseSessionMaxTurns(obj.maxTurns);
  const postLoop = parseSessionPostLoop(obj.postLoop);
  if (
    worktree === undefined &&
    lazyWorkers === undefined &&
    maxTurns === undefined &&
    postLoop === undefined
  ) {
    return undefined;
  }
  return {
    ...(worktree !== undefined ? { worktree } : {}),
    ...(lazyWorkers !== undefined ? { lazyWorkers } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(postLoop !== undefined ? { postLoop } : {}),
  } as EnsembleSessionConfig;
}

function parseGitHubAuthConfig(raw: unknown): EnsembleGitHubAuthConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const allowGhAuthTokenFallback = readBoolean(obj.allowGhAuthTokenFallback);
  return allowGhAuthTokenFallback === undefined
    ? undefined
    : { allowGhAuthTokenFallback };
}

function parseGitHubMonitorConfig(raw: unknown): EnsembleGitHubMonitorConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const enabled = readBoolean(obj.enabled);
  const debounceMs = readNumber(obj.debounceMs);
  const pollIntervalMs = readNumber(obj.pollIntervalMs);
  const activePollIntervalMs = readNumber(obj.activePollIntervalMs);
  const stopPollWaitMs = readNumber(obj.stopPollWaitMs);
  if (
    enabled === undefined &&
    debounceMs === undefined &&
    pollIntervalMs === undefined &&
    activePollIntervalMs === undefined &&
    stopPollWaitMs === undefined
  ) {
    return undefined;
  }
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(debounceMs !== undefined ? { debounceMs } : {}),
    ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
    ...(activePollIntervalMs !== undefined ? { activePollIntervalMs } : {}),
    ...(stopPollWaitMs !== undefined ? { stopPollWaitMs } : {}),
  } as EnsembleGitHubMonitorConfig;
}

function parseGitHubConfig(raw: unknown): EnsembleGitHubConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const auth = parseGitHubAuthConfig(obj.auth);
  const monitor = parseGitHubMonitorConfig(obj.monitor);
  if (auth === undefined && monitor === undefined) {
    return undefined;
  }
  return {
    ...(auth !== undefined ? { auth } : {}),
    ...(monitor !== undefined ? { monitor } : {}),
  } as EnsembleGitHubConfig;
}

function parseTuiLayoutMode(value: unknown): TuiLayoutMode | undefined {
  const raw = readString(value);
  if (raw === 'stream') {
    return 'stream';
  }
  if (raw === 'pane') {
    return 'pane';
  }
  return undefined;
}

function parseTuiForceHyperlinkMode(value: unknown): TuiForceHyperlinkMode | undefined {
  const raw = readString(value);
  if (raw === 'auto' || raw === 'on' || raw === 'off') {
    return raw;
  }
  return undefined;
}

function parseTuiConfig(raw: unknown): EnsembleTuiConfig | undefined {
  const obj = readObject(raw);
  if (!obj) {
    return undefined;
  }
  const layout = parseTuiLayoutMode(obj.layout);
  const forceHyperlink = parseTuiForceHyperlinkMode(obj.forceHyperlink);
  if (layout === undefined && forceHyperlink === undefined) {
    return undefined;
  }
  return {
    ...(layout !== undefined ? { layout } : {}),
    ...(forceHyperlink !== undefined ? { forceHyperlink } : {}),
  } as EnsembleTuiConfig;
}

/**
 * YAML から既知スキーマのみ抽出する。未知キーは無視（将来拡張用）。
 * 無効な型の既知キーは原則無視する。構造化 ACP model の不正値はエラーにする。
 */
export function parseEnsembleConfig(raw: unknown): EnsembleConfigLayer {
  if (!raw || typeof raw !== 'object') {
    return {};
  }

  const root = raw as Record<string, unknown>;
  const result: EnsembleConfigLayer = {};

  const config = parseConfigControlConfig(root.config);
  if (config !== undefined) {
    result.config = config;
  }

  const profile = parseProfileConfig(root.profile);
  if (profile !== undefined) {
    result.profile = profile;
  }

  const conductor = parseConductorConfig(root.conductor);
  if (conductor !== undefined) {
    result.conductor = conductor;
  }

  const acp = parseAcpConfig(root.acp);
  if (acp !== undefined) {
    result.acp = acp;
  }

  const session = parseSessionConfig(root.session);
  if (session !== undefined) {
    result.session = session;
  }

  const github = parseGitHubConfig(root.github);
  if (github !== undefined) {
    result.github = github;
  }

  const tui = parseTuiConfig(root.tui);
  if (tui !== undefined) {
    result.tui = tui;
  }

  return result;
}
