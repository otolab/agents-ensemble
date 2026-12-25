export {
  DEFAULT_CONDUCTOR_BACKEND,
  DEFAULT_ENSEMBLE_CONFIG,
  DEFAULT_SESSION_MAX_TURNS_NON_TTY,
} from './defaults.js';
export { deepMerge } from './deep-merge.js';
export {
  ENSEMBLE_CONFIG_FILE,
  loadEnsembleConfig,
  resolveEnsembleConfigPath,
} from './load-ensemble-config.js';
export type {
  EnsembleConfigWarning,
  EnsembleConfigWarningKind,
  LoadEnsembleConfigOptions,
} from './load-ensemble-config.js';
export {
  DOCTOR_CONFIG_SETTING_PATHS,
  readDoctorConfigSettings,
  writeDoctorConfigSetting,
} from './doctor-settings.js';
export type {
  DoctorConfigLayer,
  DoctorConfigSettingKey,
  DoctorConfigSettingSnapshot,
  DoctorConfigSettingSource,
  DoctorConfigSettingValue,
  DoctorConfigSettingValues,
  DoctorConfigSnapshot,
  DoctorConfigWriteProposal,
  ReadDoctorConfigOptions,
  WriteDoctorConfigOptions,
  WriteDoctorConfigResult,
} from './doctor-settings.js';
export { parseEnsembleConfig } from './parse-config.js';
export {
  resolveBooleanSetting,
  resolveConductorBackendSetting,
  resolveConductorPiResourcePaths,
  resolveConductorModelSetting,
  resolveConductorReasoningSetting,
  resolveConductorVerboseSetting,
  resolveDefaultAcpPresetSetting,
  CONDUCTOR_MODEL_ID_ENV,
  CONDUCTOR_REASONING_ENV,
  CONDUCTOR_VERBOSE_ENV,
  ENSEMBLE_DEFAULT_PROFILE_ENV,
  FORCE_HYPERLINK_ENV,
  resolveForceHyperlinkSetting,
  resolveGitHubMonitorActivePollIntervalMs,
  resolveGitHubMonitorDebounceMs,
  resolveGitHubMonitorEnabled,
  resolveGitHubMonitorPollIntervalMs,
  resolveGitHubMonitorStopPollWaitMs,
  resolveNumberSetting,
  resolveProfileDefaultRef,
  resolveSessionMaxTurns,
  resolveSessionPostLoopWait,
  resolveSessionWorktreeMode,
  resolveStringSetting,
  TUI_LAYOUT_ENV,
  resolveTuiLayoutSetting,
} from './resolve-settings.js';
export type {
  ResolveBooleanSettingOptions,
  ResolveNumberSettingOptions,
  ResolveStringSettingOptions,
} from './resolve-settings.js';
export type {
  EnsembleConfigControlConfig,
  EnsembleAcpConfig,
  AcpModelCatalogEntry,
  AcpModelCatalogLayerEntry,
  AcpModelDefinition,
  AcpModelTag,
  BuiltinAcpModelTag,
  ConductorBackend,
  EnsembleConductorConfig,
  EnsembleConductorPiConfig,
  EnsemblePiCompactionConfig,
  EnsembleConfig,
  EnsembleConfigLayer,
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
