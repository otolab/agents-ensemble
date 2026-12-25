import type { WorkerWorktreeMode } from '../worktree/worktree.js';
import type { BuiltinAcpPresetId } from '../acp/resolve-acp-spawn.js';

export interface EnsembleProfileConfig {
  /** `--profile` 未指定時の team profile 参照（名前またはパス）。 */
  default?: string;
  /** `ensemble run` 用の既定 team profile 参照。 */
  runDefault?: string;
}

export interface EnsembleConfigControlConfig {
  /** user config で project `.ensemble/config.yaml` の読み込みを無効にする。 */
  loadProjectConfig: boolean;
}

export type ConductorBackend = 'cursor' | 'pi';

/** Built-in team tier names; profiles may also use custom model tag strings. */
export type BuiltinAcpModelTag = 'high' | 'default' | 'low' | 'lite';

/** Open string type that keeps built-in tier names available to TypeScript tooling. */
export type AcpModelTag = BuiltinAcpModelTag | (string & {});

export type AcpPiRuntime = 'byo' | 'builtin';

// reasoning の許容値は pi/model-judge/judge.ts の JUDGE_REASONING_LEVELS が正本。
export type AcpPiAutoReviewReasoning =
  | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface EnsembleAcpPiAutoReviewConfig {
  provider?: string;
  model?: string;
  timeoutMs?: number;
  maxTokens?: number;
  reasoning?: AcpPiAutoReviewReasoning;
}

export interface EnsembleAcpPiConfig {
  /** `pi` worker の実行・保存先。既定は既存の BYO runtime。 */
  runtime?: AcpPiRuntime;
  /** builtin Pi worker の model judge 設定。user層固定（project層は無視）。 */
  autoReview?: EnsembleAcpPiAutoReviewConfig;
}

export const DEFAULT_TOOL_RESULT_TRUNCATE_TOKENS = 2_000;
/** Enough room for the omission marker, including conservative framing. */
export const MIN_TOOL_RESULT_TRUNCATE_TOKENS = 32;

export interface CompactionStageMaxTokens {
  topics?: number;
  continuation?: number;
  instructions?: number;
}

export interface CompactionThresholds {
  highMark?: number;
  lowMark?: number;
}

export interface EnsemblePiCompactionConfig {
  /** Defaults to enabled. */
  enabled?: boolean;
  /** Physical provider/model used by the work-state fork. */
  model?: string;
  /** Requested output budgets for the work-state stages. */
  stageMaxTokens?: CompactionStageMaxTokens;
  /** Maximum recent work-unit references; zero disables them. */
  maxWorkReferences?: number;
  /** Per-result body estimate, including omission marker; defaults to 2,000. */
  toolResultTruncateTokens?: number;
  thresholds?: CompactionThresholds;
}

/** Model catalog entry after all config layers have been merged. */
export interface AcpModelDefinition {
  model: string;
  reasoning?: string;
  /** Cursor ACP の `fast` option。未指定なら agent の選択を使う。 */
  cursorFast?: boolean;
}

export type AcpModelCatalogEntry = string | AcpModelDefinition;

/** A single config layer may override only one attribute of an entry. */
export type AcpModelCatalogLayerEntry = string | Partial<AcpModelDefinition>;

export interface EnsembleConductorPiConfig {
  /** Pi の user resource root。絶対パスまたは repoRoot 基準の相対パス。 */
  agentDir?: string;
  /** Pi の project resource root。絶対パスまたは repoRoot 基準の相対パス。 */
  projectDir?: string;
  /** 抽出先。省略時は conductor のモデル設定を使う。 */
  extraction?: { model?: string };
  /** work-state compaction の設定。無効時は Pi 標準に委ねる。 */
  compaction?: EnsemblePiCompactionConfig;
}

export interface EnsembleConductorConfig {
  /** conductor モデル id（`auto` は `default` と同義）。 */
  model: string;
  /** conductor reasoning / thinking level（対応値は選択した backend / model に依存）。 */
  reasoning?: string;
  /** conductor LLM backend（未指定時は `pi`）。 */
  backend?: ConductorBackend;
  /** harness の詳細 telemetry を人間向け出力へ表示するか。 */
  verbose?: boolean;
  /** conductor が使用する MCP server 名。 */
  mcp?: { servers: string[] };
  /** Pi provider requests の追加ヘッダー。Cursor は検証後に無視する。 */
  connection?: { headers?: Record<string, string> };
  /** Pi resource root のパス上書き（Pi の設定スキーマではない）。 */
  pi?: EnsembleConductorPiConfig;
}

export interface EnsembleAcpConfig {
  /** 全 worker に適用する built-in preset。 */
  defaultPreset: BuiltinAcpPresetId;
  /** Pi worker 専用の runtime 選択。省略時は従来の BYO。 */
  pi?: EnsembleAcpPiConfig;
  /** codex-acp 等の子プロセス spawn に渡す env（user → project deep merge）。 */
  env?: Record<string, string>;
  /** 環境ごとの ACP model catalog。tag mapping から参照する。 */
  models?: Record<string, AcpModelCatalogEntry>;
  /** profile worker の modelTag から models key への共通 mapping。 */
  tags?: Record<string, string>;
}

export interface EnsembleSessionMaxTurnsConfig {
  /** TTY 時の max-turns（0 = 無制限）。 */
  tty: number;
  /** 非 TTY 時の max-turns（0 = 無制限）。 */
  nonTty: number;
}

export interface EnsembleSessionPostLoopConfig {
  /** 自律ループ停止後にオペレータ入力を待つか（TTY 時のみ有効）。 */
  wait: boolean;
}

export interface EnsembleSessionConfig {
  worktree: WorkerWorktreeMode;
  /** ACP worker attach を初回 `prompt_worker` まで遅延する。既定は eager。 */
  lazyWorkers: boolean;
  maxTurns: EnsembleSessionMaxTurnsConfig;
  postLoop: EnsembleSessionPostLoopConfig;
}

export interface EnsembleGitHubAuthConfig {
  /** GITHUB_TOKEN / GH_TOKEN が無いとき `gh auth token` を試すか（既定: true）。 */
  allowGhAuthTokenFallback: boolean;
}

export interface EnsembleGitHubMonitorConfig {
  enabled: boolean;
  debounceMs: number;
  pollIntervalMs: number;
  activePollIntervalMs: number;
  stopPollWaitMs: number;
}

export interface EnsembleGitHubConfig {
  auth: EnsembleGitHubAuthConfig;
  monitor: EnsembleGitHubMonitorConfig;
}

/** TTY レイアウト（`pane` = 4 ペイン windowing、`stream` = Static + scrollback）。 */
export type TuiLayoutMode = 'pane' | 'stream';

/** OSC 8 ハイパーリンク判定の上書き（`auto` = 端末自動判定）。 */
export type TuiForceHyperlinkMode = 'auto' | 'on' | 'off';

export interface EnsembleTuiConfig {
  /** TTY レイアウト（非 TTY では `pane` にフォールバック）。 */
  layout: TuiLayoutMode;
  /** TUI / Pi OAuth URL の OSC 8 強制 on/off / 自動。 */
  forceHyperlink: TuiForceHyperlinkMode;
}

export interface EnsembleConfig {
  config: EnsembleConfigControlConfig;
  profile: EnsembleProfileConfig;
  conductor: EnsembleConductorConfig;
  acp: EnsembleAcpConfig;
  session: EnsembleSessionConfig;
  github: EnsembleGitHubConfig;
  tui: EnsembleTuiConfig;
}

/** YAML 1 層分の parse 結果（deep merge 前）。各セクションは部分指定可。 */
type PartialEnsembleConfig = {
  [K in keyof EnsembleConfig]?: Partial<EnsembleConfig[K]>;
};

export type EnsembleConfigLayer = Omit<PartialEnsembleConfig, 'acp'> & {
  acp?: Omit<Partial<EnsembleAcpConfig>, 'models'> & {
    models?: Record<string, AcpModelCatalogLayerEntry>;
  };
};
