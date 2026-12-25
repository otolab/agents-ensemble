import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import yaml from 'js-yaml';
import { ENSEMBLE_DIR } from '../profile/profile-paths.js';
import { resolveUserEnsembleRoot } from '../resolve-user-ensemble-root.js';
import { getProjectTrust } from '../project-trust.js';
import { deepMerge } from './deep-merge.js';
import { DEFAULT_ENSEMBLE_CONFIG } from './defaults.js';
import { parseEnsembleConfig } from './parse-config.js';
import type {
  AcpModelCatalogLayerEntry,
  EnsembleAcpConfig,
  EnsembleConfig,
  EnsembleConfigLayer,
} from './types.js';

export const ENSEMBLE_CONFIG_FILE = 'config.yaml';

export interface LoadEnsembleConfigOptions {
  /** テスト用。既定は `~/.ensemble`。 */
  userEnsembleRoot?: string;
  /** user config 層の代替ファイル。指定時は標準 user config を読まず、project 層は別途適用する。 */
  configPath?: string;
  /** Project trust resolved at session startup; omitted reads the user trust store. */
  projectTrusted?: boolean;
  /** project config の解決状況を出力する。既定は stderr。 */
  writeStderr?: (message: string) => void;
}

function userConfigPath(options: LoadEnsembleConfigOptions): string {
  const root = resolveUserEnsembleRoot({
    userEnsembleRoot: options.userEnsembleRoot,
  });
  return join(root, ENSEMBLE_CONFIG_FILE);
}

function projectConfigPath(repoRoot: string): string {
  return resolve(repoRoot, ENSEMBLE_DIR, ENSEMBLE_CONFIG_FILE);
}

function resolveConfigPath(path: string): string {
  const expanded =
    path === '~'
      ? homedir()
      : path.startsWith('~/')
        ? join(homedir(), path.slice(2))
        : path;
  return isAbsolute(expanded) ? expanded : resolve(expanded);
}

async function readConfigYaml(path: string): Promise<unknown | undefined> {
  if (!existsSync(path)) {
    return undefined;
  }
  const raw = await readFile(path, 'utf8');
  try {
    return yaml.load(raw);
  } catch (error) {
    if (!(error instanceof yaml.YAMLException)) throw error;
    const location = error.mark ? `:${error.mark.line + 1}:${error.mark.column + 1}` : '';
    throw new Error(`Invalid YAML in ensemble config ${path}${location}`);
  }
}

type MergedConfig = Omit<EnsembleConfig, 'acp'> & {
  acp: Omit<EnsembleAcpConfig, 'models'> & {
    models?: Record<string, AcpModelCatalogLayerEntry>;
  };
};

function mergeConfigLayer(
  base: MergedConfig,
  layer: EnsembleConfigLayer,
): MergedConfig {
  // A structured override may add attributes to a shorthand from a lower layer.
  // Expand only entries being overlaid; unchanged shorthands retain their form
  // so existing resolved-config digests stay compatible with resume stores.
  const baseModels = base.acp.models;
  if (baseModels && layer.acp?.models) {
    const expandedModels = { ...baseModels };
    for (const [key, override] of Object.entries(layer.acp.models)) {
      const existing = baseModels[key];
      if (typeof existing === 'string' && typeof override !== 'string') {
        expandedModels[key] = { model: existing };
      }
    }
    base = { ...base, acp: { ...base.acp, models: expandedModels } };
  }
  return deepMerge(
    base as unknown as Record<string, unknown>,
    layer as unknown as Record<string, unknown>,
  ) as unknown as MergedConfig;
}

function assertCompleteModels(config: MergedConfig): asserts config is EnsembleConfig {
  for (const [key, entry] of Object.entries(config.acp.models ?? {})) {
    if (typeof entry !== 'string' && !entry.model) {
      throw new Error(`acp.models.${key}.model is required after config layers are merged`);
    }
  }
}

/**
 * 選択された user config → project config（読み込み有効時）の順で deep merge し、
 * コード内デフォルトをベースに解決する。`configPath` が指定された場合は
 * 標準 user config の代わりにそのファイルを user 層として読み、そこにある
 * `config.loadProjectConfig` の値で project 層の読み込みを制御する。
 * どちらのファイルも無い場合は {@link DEFAULT_ENSEMBLE_CONFIG} を返す。
 */
export async function loadEnsembleConfig(
  repoRoot: string,
  options: LoadEnsembleConfigOptions = {},
): Promise<EnsembleConfig> {
  const writeStderr =
    options.writeStderr ??
    ((message: string) => void process.stderr.write(`${message}\n`));
  let merged: MergedConfig = structuredClone(DEFAULT_ENSEMBLE_CONFIG);

  const explicitPath =
    options.configPath !== undefined
      ? resolveConfigPath(options.configPath)
      : undefined;
  const selectedUserPath = explicitPath ?? userConfigPath(options);
  const userRaw = await readConfigYaml(selectedUserPath);
  if (explicitPath !== undefined && userRaw === undefined) {
    throw new Error(`Explicit ensemble config file not found: ${explicitPath}`);
  }
  if (userRaw !== undefined) {
    merged = mergeConfigLayer(merged, parseEnsembleConfig(userRaw));
  }

  const projectPath = projectConfigPath(repoRoot);
  if (!merged.config.loadProjectConfig) {
    writeStderr('ensemble: project config をスキップしました（user 設定）');
  } else if (!(options.projectTrusted ?? getProjectTrust(repoRoot, options).trusted)) {
    writeStderr('ensemble: project config をスキップしました（project 未信頼）');
  } else {
    const projectRaw = await readConfigYaml(projectPath);
    if (projectRaw !== undefined) {
      const projectLayer = parseEnsembleConfig(projectRaw);
      // config.loadProjectConfig は user 層だけが決める。project YAML の
      // 同名キーは設定全体へも merge せず、user / default の値を保つ。
      delete projectLayer.config;
      merged = mergeConfigLayer(merged, projectLayer);
      writeStderr(`ensemble: project config を読み込みました: ${projectPath}`);
    }
  }

  assertCompleteModels(merged);
  const thresholds = merged.conductor.pi?.compaction?.thresholds;
  if (thresholds?.lowMark !== undefined && thresholds.highMark !== undefined && thresholds.lowMark >= thresholds.highMark) {
    throw new Error('conductor.pi.compaction.thresholds.lowMark must be less than highMark');
  }
  const resolved = merged as EnsembleConfig;
  // The default BYO runtime is represented by omission so pre-existing
  // resolved-config digests remain stable. Keep explicit BYO values through
  // layer merging above so they can override a lower layer's builtin choice.
  if (resolved.acp.pi?.runtime === 'byo') {
    delete resolved.acp.pi;
  }
  return resolved;
}
