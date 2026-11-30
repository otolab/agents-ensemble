import { ENSEMBLE_DEFAULT_ACP_CLI_ENV } from '../acp/resolve-acp-spawn.js';
import type { WorkerWorktreeMode } from '../worktree/worktree.js';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { DEFAULT_CONDUCTOR_BACKEND, DEFAULT_ENSEMBLE_CONFIG } from './defaults.js';
import type {
  ConductorBackend,
  EnsembleConfig,
  TuiForceHyperlinkMode,
  TuiLayoutMode,
} from './types.js';

/** `--profile` 未指定時の team profile（`load-profile` と共有）。 */
export const ENSEMBLE_DEFAULT_PROFILE_ENV = 'ENSEMBLE_DEFAULT_PROFILE';

/** conductor モデル id（`resolve-conductor-model-id` と共有）。 */
export const CONDUCTOR_MODEL_ID_ENV = 'CONDUCTOR_MODEL_ID';

/** conductor reasoning / thinking level（`resolve-conductor-reasoning` と共有）。 */
export const CONDUCTOR_REASONING_ENV = 'CONDUCTOR_REASONING';

/** conductor の詳細 harness telemetry 表示（`ensemble issue --verbose` と共有）。 */
export const CONDUCTOR_VERBOSE_ENV = 'CONDUCTOR_VERBOSE';

/** TTY レイアウト（`resolveTuiLayoutSetting` と共有）。 */
export const TUI_LAYOUT_ENV = 'ENSEMBLE_TUI_LAYOUT';

/** OSC 8 ハイパーリンク強制 on/off（`resolveForceHyperlinkSetting` と共有）。 */
export const FORCE_HYPERLINK_ENV = 'FORCE_HYPERLINK';

function normalizeConductorModelId(modelId: string): string {
  return modelId === 'auto' ? 'default' : modelId;
}

function parseBooleanEnv(value: string | undefined): boolean | undefined {
  const normalized = trimString(value)?.toLowerCase();
  if (normalized === undefined) {
    return undefined;
  }
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return undefined;
}

/** 解決順: CLI 明示 > env > config > コード内 default */
export interface ResolveStringSettingOptions {
  cli?: string;
  env?: string;
  config?: string;
  defaultValue?: string;
}

export interface ResolveBooleanSettingOptions {
  cli?: boolean;
  env?: boolean;
  config?: boolean;
  defaultValue: boolean;
}

export interface ResolveNumberSettingOptions {
  cli?: number;
  env?: number;
  config?: number;
  defaultValue: number;
}

function trimString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function resolveStringSetting(options: ResolveStringSettingOptions): string | undefined {
  const fromCli = trimString(options.cli);
  if (fromCli !== undefined) {
    return fromCli;
  }
  const fromEnv = trimString(options.env);
  if (fromEnv !== undefined) {
    return fromEnv;
  }
  const fromConfig = trimString(options.config);
  if (fromConfig !== undefined) {
    return fromConfig;
  }
  return options.defaultValue;
}

export function resolveBooleanSetting(options: ResolveBooleanSettingOptions): boolean {
  if (options.cli !== undefined) {
    return options.cli;
  }
  if (options.env !== undefined) {
    return options.env;
  }
  if (options.config !== undefined) {
    return options.config;
  }
  return options.defaultValue;
}

export function resolveNumberSetting(options: ResolveNumberSettingOptions): number {
  if (options.cli !== undefined) {
    return options.cli;
  }
  if (options.env !== undefined) {
    return options.env;
  }
  if (options.config !== undefined) {
    return options.config;
  }
  return options.defaultValue;
}

export function resolveProfileDefaultRef(options: {
  cliProfile?: string;
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
}): string | undefined {
  return resolveStringSetting({
    cli: options.cliProfile,
    env: options.env?.[ENSEMBLE_DEFAULT_PROFILE_ENV],
    config: options.config?.profile.default,
  });
}

export function resolveConductorModelSetting(options: {
  cliModel?: string;
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
}): string {
  const resolved = resolveStringSetting({
    cli: options.cliModel,
    env: options.env?.[CONDUCTOR_MODEL_ID_ENV],
    config: options.config?.conductor.model,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.conductor.model,
  });
  return normalizeConductorModelId(resolved ?? DEFAULT_ENSEMBLE_CONFIG.conductor.model);
}

/** conductor reasoning を解決する。指定がない場合は backend の既定に委ねる。 */
export function resolveConductorReasoningSetting(options: {
  cliReasoning?: string;
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
}): string | undefined {
  return resolveStringSetting({
    cli: options.cliReasoning,
    env: options.env?.[CONDUCTOR_REASONING_ENV],
    config: options.config?.conductor.reasoning,
  });
}

/** 解決順: CLI `--verbose` > `CONDUCTOR_VERBOSE` > config > false。 */
export function resolveConductorVerboseSetting(options: {
  cliVerbose?: boolean;
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
}): boolean {
  return resolveBooleanSetting({
    cli: options.cliVerbose,
    env: parseBooleanEnv((options.env ?? process.env)[CONDUCTOR_VERBOSE_ENV]),
    config: options.config?.conductor.verbose,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.conductor.verbose ?? false,
  });
}

/** profile の明示設定 > config（project/user merge 済み） > pi。 */
export function resolveConductorBackendSetting(options: {
  profile?: { conductor?: { backend?: ConductorBackend } };
  config?: EnsembleConfig;
}): ConductorBackend {
  return (
    options.profile?.conductor?.backend ??
    options.config?.conductor.backend ??
    DEFAULT_ENSEMBLE_CONFIG.conductor.backend ??
    DEFAULT_CONDUCTOR_BACKEND
  );
}

/**
 * Resolve the Pi resource roots from the merged ensemble config.
 * `conductor.pi.agentDir` takes precedence over Pi's `PI_CODING_AGENT_DIR`.
 *
 * The project root is always anchored at repoRoot so a different conductor
 * cwd cannot accidentally select another repository's `.ensemble/pi`.
 * Relative configured paths use repoRoot as their base; `~` is expanded to
 * the current user's home directory.
 */
export function resolveConductorPiResourcePaths(options: {
  repoRoot: string;
  config?: EnsembleConfig;
  env?: NodeJS.ProcessEnv;
}): { agentDir?: string; projectDir: string } {
  const env = options.env ?? process.env;
  const home = env.HOME || homedir();
  const configured = options.config?.conductor?.pi;
  const agentDir = configured?.agentDir ?? env.PI_CODING_AGENT_DIR;
  return {
    ...(agentDir
      ? { agentDir: resolveConfiguredPath(agentDir, options.repoRoot, home) }
      : {}),
    projectDir: configured?.projectDir
      ? resolveConfiguredPath(configured.projectDir, options.repoRoot, home)
      : join(options.repoRoot, '.ensemble', 'pi'),
  };
}

function resolveConfiguredPath(
  path: string,
  repoRoot: string,
  home: string,
): string {
  if (path === '~') {
    return home;
  }
  if (path.startsWith('~/')) {
    return join(home, path.slice(2));
  }
  return isAbsolute(path) ? path : resolve(repoRoot, path);
}

export function resolveDefaultAcpPresetSetting(options: {
  cliPreset?: string;
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
}): string | undefined {
  return resolveStringSetting({
    cli: options.cliPreset,
    env: options.env?.[ENSEMBLE_DEFAULT_ACP_CLI_ENV],
    config: options.config?.acp.defaultPreset,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.acp.defaultPreset,
  });
}

export function resolveSessionWorktreeMode(options: {
  cliWorktree?: string;
  config?: EnsembleConfig;
}): WorkerWorktreeMode {
  const resolved = resolveStringSetting({
    cli: options.cliWorktree,
    config: options.config?.session.worktree,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.session.worktree,
  });
  return (resolved ?? DEFAULT_ENSEMBLE_CONFIG.session.worktree) as WorkerWorktreeMode;
}

export function resolveSessionMaxTurns(options: {
  interactive: boolean;
  cliNoMaxTurns?: boolean;
  cliMaxTurns?: number;
  config?: EnsembleConfig;
}): number {
  if (options.cliNoMaxTurns) {
    return 0;
  }
  if (options.cliMaxTurns !== undefined) {
    return options.cliMaxTurns;
  }
  const configMaxTurns = options.config?.session.maxTurns ?? DEFAULT_ENSEMBLE_CONFIG.session.maxTurns;
  return options.interactive ? configMaxTurns.tty : configMaxTurns.nonTty;
}

export function resolveSessionPostLoopWait(options: {
  cliNoWait?: boolean;
  config?: EnsembleConfig;
}): boolean {
  if (options.cliNoWait) {
    return false;
  }
  return resolveBooleanSetting({
    config: options.config?.session.postLoop.wait,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.session.postLoop.wait,
  });
}

export function resolveGitHubMonitorEnabled(options: {
  cliDisabled?: boolean;
  config?: EnsembleConfig;
}): boolean {
  if (options.cliDisabled) {
    return false;
  }
  return resolveBooleanSetting({
    config: options.config?.github.monitor.enabled,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.github.monitor.enabled,
  });
}

export function resolveGitHubMonitorDebounceMs(options: {
  cliDebounceMs?: number;
  config?: EnsembleConfig;
}): number {
  return resolveNumberSetting({
    cli: options.cliDebounceMs,
    config: options.config?.github.monitor.debounceMs,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.github.monitor.debounceMs,
  });
}

export function resolveGitHubMonitorPollIntervalMs(options: {
  cliPollIntervalMs?: number;
  config?: EnsembleConfig;
}): number {
  return resolveNumberSetting({
    cli: options.cliPollIntervalMs,
    config: options.config?.github.monitor.pollIntervalMs,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.github.monitor.pollIntervalMs,
  });
}

export function resolveGitHubMonitorActivePollIntervalMs(options: {
  cliActivePollIntervalMs?: number;
  config?: EnsembleConfig;
}): number {
  return resolveNumberSetting({
    cli: options.cliActivePollIntervalMs,
    config: options.config?.github.monitor.activePollIntervalMs,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.github.monitor.activePollIntervalMs,
  });
}

export function resolveGitHubMonitorStopPollWaitMs(options: {
  cliStopPollWaitMs?: number;
  config?: EnsembleConfig;
}): number {
  return resolveNumberSetting({
    cli: options.cliStopPollWaitMs,
    config: options.config?.github.monitor.stopPollWaitMs,
    defaultValue: DEFAULT_ENSEMBLE_CONFIG.github.monitor.stopPollWaitMs,
  });
}

function parseTuiLayoutEnv(value: string | undefined): TuiLayoutMode | undefined {
  if (value === 'stream') {
    return 'stream';
  }
  if (value !== undefined) {
    return 'pane';
  }
  return undefined;
}

function parseForceHyperlinkEnv(value: string | undefined): TuiForceHyperlinkMode | undefined {
  if (value === '1') {
    return 'on';
  }
  if (value === '0') {
    return 'off';
  }
  return undefined;
}

export function resolveTuiLayoutSetting(options: {
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
}): TuiLayoutMode {
  const fromEnv = parseTuiLayoutEnv(trimString(options.env?.[TUI_LAYOUT_ENV]));
  if (fromEnv !== undefined) {
    return fromEnv;
  }
  const fromConfig = options.config?.tui.layout;
  if (fromConfig !== undefined) {
    return fromConfig;
  }
  return DEFAULT_ENSEMBLE_CONFIG.tui.layout;
}

export function resolveForceHyperlinkSetting(options: {
  env?: NodeJS.ProcessEnv;
  config?: EnsembleConfig;
}): TuiForceHyperlinkMode {
  const fromEnv = parseForceHyperlinkEnv(trimString(options.env?.[FORCE_HYPERLINK_ENV]));
  if (fromEnv !== undefined) {
    return fromEnv;
  }
  const fromConfig = options.config?.tui.forceHyperlink;
  if (fromConfig !== undefined) {
    return fromConfig;
  }
  return DEFAULT_ENSEMBLE_CONFIG.tui.forceHyperlink;
}
