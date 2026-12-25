import type { CompactionStageMaxTokens, CompactionThresholds } from '../config/types.js';
import type { McpServerConfigMap } from '../mcp/load-mcp-config.js';
import type { ConductorToolSet } from './conductor-tool.js';

export interface ConductorPiResourceOptions {
  /** Optional Pi user resource root override. */
  agentDir?: string;
  /** Optional Pi project resource root override. */
  projectDir?: string;
}

export interface ConductorPiCompactionOptions {
  /** Defaults to enabled for Pi conductor sessions. */
  enabled?: boolean;
  /** Physical provider/model for the work-state fork. */
  model?: string;
  /** Requested output budgets for the work-state stages. */
  stageMaxTokens?: CompactionStageMaxTokens;
  /** Maximum recent work-unit references; zero disables them. */
  maxWorkReferences?: number;
  /** Per-result body estimate including omission marker; defaults to 2,000. */
  toolResultTruncateTokens?: number;
  thresholds?: CompactionThresholds;
}

/** Pi retry lifecycle events. Summarization completion does not report an outcome. */
export type ConductorRetryEvent =
  | { type: 'auto_retry_start'; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
  | { type: 'auto_retry_end'; success: boolean; attempt: number; finalError?: string }
  | { type: 'summarization_retry_scheduled'; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
  | { type: 'summarization_retry_attempt_start'; source: 'branchSummary' | 'compaction'; reason?: 'manual' | 'threshold' | 'overflow' }
  | { type: 'summarization_retry_finished' };
export type ConductorCompactionEvent =
  | { type: 'stage'; reason: 'manual' | 'threshold' | 'overflow'; requestedMaxTokens: number; diagnostic: import('../pi-extensions/chunked-compaction/state-update.js').CompactionStageDiagnostic }
  | { type: 'state'; reason: 'manual' | 'threshold' | 'overflow'; estimatedTokens: number; targetTokens: number; targetRatio: number; workReferences?: { outcome: 'disabled' | 'empty' | 'unavailable' | 'included'; count: number } }
  | { type: 'start'; reason: 'manual' | 'threshold' | 'overflow'; trigger?: 'highMark' }
  | {
      type: 'input';
      reason: 'manual' | 'threshold' | 'overflow';
      messagesToSummarize: number;
      estimatedTokens: number;
      tokensBefore: number;
      isSplitTurn: boolean;
    }
  | {
      type: 'end';
      reason: 'manual' | 'threshold' | 'overflow';
      outcome: 'success' | 'failed' | 'aborted';
      /** The compaction was saved, but a generation stage did not complete. */
      incomplete?: Pick<import('../pi-extensions/chunked-compaction/state-update.js').CompactionStageDiagnostic, 'stage' | 'outcome' | 'stopReason' | 'candidate'>;
      tokensBefore?: number;
      estimatedTokensAfter?: number;
      elapsedMs?: number;
      usage?: ConductorTokenUsage;
      providerUsage?: import('../pi-extensions/chunked-compaction/provider-usage.js').CompactionProviderUsage & { startedStages: number; observedStages: number; allStartedStagesReported: boolean };
      errorMessage?: string;
    };

/** Backend-neutral options used when creating or resuming a conductor. */
export interface ConductorAgentCreateOptions {
  cwd: string;
  /** Project trust snapshot resolved from the session's source project root. */
  projectTrusted?: boolean;
  /** Second Pi resource root belongs to an explicitly selected user profile. */
  userScopedPiRoot?: boolean;
  /** Compiled conductor instructions; Issue background is sent separately at startup. */
  systemPrompt: string;
  /** Whether backend built-in coding tools are available; omitted means enabled. */
  builtinTools?: boolean;
  /**
   * Pi backend only: load and expand Pi prompt templates and explicit skill
   * invocations; omitted means enabled.
   */
  piPromptResources?: boolean;
  /** Pi backend only: use Pi standard skill discovery; omitted means enabled. */
  piSkills?: boolean;
  /** Pi backend only: load configured extension modules and tools; omitted means enabled. */
  piExtensions?: boolean;
  /**
   * Pi backend only: register Pi's built-in MCP, Codemode, and Tool Search
   * extensions; omitted means enabled.
   */
  piInternalExtensions?: boolean;
  /** Pi backend only: additional provider request headers. */
  connectionHeaders?: Record<string, string>;
  /** Pi backend only: configure work-state compaction or delegate to Pi. */
  piCompaction?: ConductorPiCompactionOptions;
  /** Pi backend only: report its startup model selection for auxiliary calls. */
  onPiModelResolved?: (modelId: string) => void;
  /**
   * Operator-agent Pi only: publish MCP tools directly and omit the Codemode extension.
   * Omitted for Issue conductors, which keep the existing MCP exposure policy.
   */
  operatorPiMcpMode?: 'direct';
  /** Pi backend only: called when `compaction_end` reports a successful compaction. */
  onContextCompaction?: () => void;
  /** Pi backend only: provider and summarization retry lifecycle. */
  onRetryEvent?: (event: ConductorRetryEvent) => void;
  /** Pi backend only: observational compaction lifecycle notifications. */
  onCompactionEvent?: (event: ConductorCompactionEvent) => void;
  /** Pi backend only: non-fatal settings and startup warnings. */
  onWarning?: (message: string) => void;
  apiKey?: string;
  /**
   * Resolved model override. `default` selects the backend default; omission
   * lets custom factories keep their existing default.
   */
  modelId?: string;
  /** Resolved conductor reasoning / thinking level; each backend validates its own support. */
  reasoning?: string;
  mcpServers?: McpServerConfigMap;
  /** Cursor SDK only: prevent loading ambient settings files and MCP servers. */
  disableCursorAmbientSettings?: boolean;
  /** Pi-only resource root overrides; ignored by other backends. */
  pi?: ConductorPiResourceOptions;
  /** Pi-only Issue identity used to resolve the canonical transcript directory. */
  issueUrl?: string;
  /** Pi-only explicit transcript directory override. Defaults to the canonical user store from issueUrl. */
  sessionDir?: string;
  /** CWDs from the saved session whose Pi transcript may be resumed in this clone. */
  resumeCwds?: readonly string[];
  customTools?: ConductorToolSet;
  onStreamText?: (text: string) => void;
}

/** @deprecated Use `ConductorAgentCreateOptions` instead. */
export type ConductorAgentOptions = ConductorAgentCreateOptions;

export interface ConductorSendError {
  message: string;
  code?: string;
}

export interface ConductorTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ConductorUsageCost {
  /** Raw cost in cents from a backend billing record; omit estimates. */
  rawCostCents: number;
  /** Charged cost in cents from a backend billing record; omit estimates. */
  chargedCents: number;
}

export interface ConductorAgentUsage {
  /** Backend-reported billing data. Model-rate estimates do not belong here. */
  cost?: ConductorUsageCost;
}

export interface ConductorSendResult {
  runId: string;
  status: string;
  /** This prompt's normal completion was observed by the backend. Absence is unknown. */
  promptCompleted?: boolean;
  result?: string;
  error?: ConductorSendError;
  /** Backend proves it rejected before invoking its prompt/run API. */
  invocation?: 'not-invoked';
  /** A backend-observed terminal failure; absence does not prove receipt or failure. */
  failureOutcome?: 'failed';
  usage?: ConductorTokenUsage;
  modelId?: string;
  /** Display-only estimate fixed by the backend at round time (USD). Never billing. */
  estimatedCostUsd?: number;
}

export interface ConductorToolCallStartedInfo {
  runId: string;
  tool: string;
  callId: string;
}

export interface ConductorSendCallbacks {
  /** Observable output phases; no reasoning content is exposed. */
  onOutputPhase?: (phase: 'thinking' | 'writing') => void;
  onToolCallStarted?: (info: ConductorToolCallStartedInfo) => void;
  onToolCallCompleted?: (info: ConductorToolCallStartedInfo) => void;
  /** Harness metadata used by provider history projections; never sent to the model. */
  history?: {
    sendCount: number;
    dispatchSource?: string;
  };
}

/** Backend-neutral conductor session handle used by the harness. */
export interface ConductorAgent {
  readonly agentId: string;
  send(
    prompt: string,
    callbacks?: ConductorSendCallbacks,
  ): Promise<ConductorSendResult>;
  /** Cancel the current backend run when supported. */
  cancel?(): Promise<void>;
  reload(): Promise<void>;
  getUsage(): Promise<ConductorAgentUsage>;
  setSystemPrompt(systemPrompt: string): Promise<void>;
  close(): Promise<void>;
  /** Close resources for a resumable TTY session without changing normal exit cleanup. */
  closeForResume?(): Promise<void>;
}

/** Factory boundary used by the harness to select a conductor backend. */
export interface ConductorAgentFactory {
  create(options: ConductorAgentCreateOptions): Promise<ConductorAgent>;
  resume(
    agentId: string,
    options: ConductorAgentCreateOptions,
  ): Promise<ConductorAgent>;
}
