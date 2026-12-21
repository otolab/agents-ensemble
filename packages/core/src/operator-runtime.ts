/**
 * Small public surface for role runtimes that reuse conductor configuration
 * and the embedded backend without depending on the Issue session harness.
 */
export { loadEnsembleConfig } from './config/load-ensemble-config.js';
export {
  DOCTOR_CONFIG_SETTING_PATHS,
  readDoctorConfigSettings,
  writeDoctorConfigSetting,
} from './config/doctor-settings.js';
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
} from './config/doctor-settings.js';
export {
  resolveEnsemblePaths,
  type EnsemblePaths,
  type ResolveEnsemblePathsOptions,
} from './ensemble-paths.js';
export { resolveUserEnsembleRoot } from './resolve-user-ensemble-root.js';
export {
  MCP_CONFIG_FILE,
  resolveUserMcpServers,
} from './mcp/load-mcp-config.js';
export type {
  McpServerConfig,
  McpServerConfigMap,
} from './mcp/load-mcp-config.js';
export type { EnsembleConfig, EnsembleConfigControlConfig } from './config/types.js';
export { MIN_TOOL_RESULT_TRUNCATE_TOKENS } from './config/types.js';
export {
  resolveConductorBackendSetting,
  resolveConductorPiResourcePaths,
} from './config/resolve-settings.js';
export type { ConductorBackend } from './config/types.js';
export { resolveConductorModelId } from './conductor/resolve-conductor-model-id.js';
export {
  CONDUCTOR_REASONING_ENV,
  resolveConductorReasoning,
} from './conductor/resolve-conductor-reasoning.js';
export { createConductorAgentFactory } from './conductor/conductor-agent-factory.js';
export {
  CONDUCTOR_PROVIDER_HISTORY_LIMIT,
  listConductorProviderHistory,
  type ConductorProviderHistoryMessage,
  type ConductorProviderHistoryQuery,
  type ConductorProviderHistoryResult,
  type ConductorProviderHistorySanitizer,
  type ConductorProviderHistoryTextField,
} from './conductor/conductor-history.js';
export { isOperatorCommand } from './conductor/operator-command.js';
export {
  escapeTerminalControlCharacters,
} from './representation/escape-terminal-control-characters.js';
export {
  formatConductorAuthRecoveryHint,
  isConductorSendAuthError,
} from './conductor/conductor-auth.js';
export { resolvePiConductorProvider } from './conductor/conductor-pi-auth.js';
export {
  closeConductorAgentOnce,
  reconnectConductorAgent,
  sendConductorWithReconnect,
  sendOperatorWithReconnect,
} from './conductor/conductor-send-reconnect.js';
export type { OperatorSendInvocation } from './conductor/conductor-send-reconnect.js';
export type { OperatorStartData, OperatorStartEffect, OperatorStartMember, OperatorStartObservation } from './conductor/transition-core/index.js';
export {
  ConductorDispatchLifecycle,
  settleConductorDispatch,
} from './conductor/conductor-dispatch-lifecycle.js';
/** @internal Validate the actual dispatch value without transforming it. */
export { assertBoundaryValue as assertConductorDispatchValue } from './conductor/transition-core/boundary-value.js';
export { ConductorRecoveryInbox } from './conductor/conductor-recovery-inbox.js';
export {
  CONDUCTOR_RECOVERY_INPUT_BYTE_LIMIT,
  CONDUCTOR_RECOVERY_SNAPSHOT_LIMIT,
  CONDUCTOR_RECOVERY_SNAPSHOT_TTL_MS,
  CONDUCTOR_RECOVERY_TOTAL_BYTE_LIMIT,
} from './conductor/conductor-recovery-inbox.js';
export { executeRecoveryInboxCommand } from './conductor/recovery-inbox-command.js';
export type {
  ConductorDispatchLease,
  ConductorDispatchState,
  ConductorReconnectLease,
} from './conductor/conductor-dispatch-lifecycle.js';
export type {
  ConductorRecoveryAttemptMetadata,
  ConductorRecoveryBackend,
  ConductorRecoveryFailureClass,
  ConductorRecoveryReconnect,
  ConductorRecoveryReservation,
  ConductorRecoveryReservationResult,
  ConductorRecoverySnapshot,
  ConductorRecoverySnapshotSummary,
  ConductorRecoveryWorkflow,
} from './conductor/conductor-recovery-inbox.js';
export type {
  ExecuteRecoveryInboxCommandOptions,
  OperatorRecoveryInspection,
  RecoveryInboxCommandApi,
  RecoveryInboxCommandResult,
} from './conductor/recovery-inbox-command.js';
export type {
  ConductorAgentHandle,
  ConductorReconnectCompleteInfo,
  ConductorSendReconnectOptions,
} from './conductor/conductor-send-reconnect.js';
export type {
  ConductorAgent,
  ConductorAgentCreateOptions,
  ConductorPiCompactionOptions,
  ConductorRetryEvent,
  ConductorCompactionEvent,
  ConductorAgentFactory,
  ConductorSendResult,
} from './conductor/conductor-agent.js';
export type {
  ConductorJsonValue,
  ConductorTool,
  ConductorToolSet,
} from './conductor/conductor-tool.js';
export { loadProfile } from './profile/load-profile.js';
export type {
  ResolvedProfile,
  ResolvedProfileMaterial,
} from './profile/types.js';
export {
  filterMaterialsForKind,
  resolveAgentPromptModule,
  sessionStateFromProfile,
} from './profile/types.js';
export { profilePromptModule } from './prompt/modules/shared/profile-prompt-module.js';
export { renderCompiledPrompt } from './prompt/render-compiled-prompt.js';
export {
  loadSessionResumeStore,
  harnessPhaseFromLegacyLifecycle,
  findUserSessionResumeStore,
  findSessionResumeStoreBySelector,
  findSessionResumeStore,
  listLocatedSessionResumeStoresPage,
  listUserLocatedSessionResumeStoresPage,
  listLocatedSessionResumeStores,
  listSessionResumeStoresPage,
  listSessionResumeStores,
  type HarnessPhase,
  type LocatedSessionResumeStore,
  type SessionLifecycle,
  type SessionResumeStoreDuplicateDiagnostic,
  type SessionResumeStorePage,
  type SessionResumeStoreQuery,
  type SessionResumeStoreSelector,
  type SessionResumeStoreLocation,
  type SessionResumeStore,
  type WorkerSessionFailure,
  type WorkerSessionGeneration,
} from './session/session-resume-store.js';
export {
  sessionSnapshotPaths,
  userSessionSnapshotPaths,
  type SessionSnapshotKind,
} from './session/session-snapshot-paths.js';
/** @deprecated Use the SessionResumeStore exports; supported for one release only. */
export {
  listSessionSidecars,
  loadSessionSidecar,
} from './session/session-resume-store.js';
/** @deprecated Use SessionResumeStore; supported for one release only. */
export type { SessionSidecar } from './session/session-resume-store.js';
export {
  CONDUCTOR_MESSAGE_HISTORY_MAX_ENTRIES,
  CONDUCTOR_MESSAGE_PAGE_DEFAULT_LIMIT,
  CONDUCTOR_MESSAGE_PAGE_MAX_LIMIT,
  OPEN_QUESTION_CONTROL_METHODS,
  OpenQuestionControlRemoteError,
  OpenQuestionControlTransportError,
  sendOpenQuestionControlRequest,
} from './session/open-question-control.js';
export type {
  OpenQuestionControlAnswerResult,
  OpenQuestionControlConductorMessage,
  OpenQuestionControlConductorMessagesQuery,
  OpenQuestionControlConductorMessagesResult,
  OpenQuestionControlErrorData,
  OpenQuestionControlLastConductorMessage,
  OpenQuestionControlListItem,
  OpenQuestionControlRemoteErrorData,
  OversizedConductorMessageErrorData,
  OperatorSessionShutdownMode,
  OperatorSessionShutdownResult,
  SessionObservationSnapshot,
} from './session/open-question-control.js';
export {
  loadOpenQuestionsStore,
  legacyOpenQuestionsStorePath,
  openQuestionsStorePath,
} from './session/open-questions-store.js';
export type { OpenQuestionsStoreDocument } from './session/open-questions-store.js';
export {
  loadSessionStateStore,
  legacySessionStateStorePath,
  sessionStateStorePath,
  type SessionStateStore,
  type SessionStatusLine,
} from './session/session-state-store.js';
export {
  getWorkerSessionHistoryReaderSupport,
  readWorkerSessionHistory,
  type WorkerSessionHistoryMessage,
  type WorkerSessionHistoryMessageRole,
  type WorkerSessionHistoryReader,
  type WorkerSessionHistoryReaderInput,
  type WorkerSessionHistoryReaderStatus,
  type WorkerSessionHistoryReaderSupport,
  type WorkerSessionHistoryResult,
} from './session/worker-session-history.js';
export { readWorkerJudgeHistory, type JudgeRecord } from './session/worker-judge-history.js';
export {
  exportSessionBundle,
  type ExportSessionBundleInput,
  type ExportSessionBundleResult,
  type SessionBundleFile,
  type SessionBundleManifest,
  type SessionBundleSource,
  type SessionBundleSourceStatus,
  type SessionBundleStatus,
} from './session/export-session-bundle.js';
export { parseIssueUrl } from './issue/issue-ref.js';
export type { IssueRef } from './issue/issue-ref.js';
export {
  resolveGitHubRepositoryFromOrigin,
} from './issue/resolve-issue-url.js';
