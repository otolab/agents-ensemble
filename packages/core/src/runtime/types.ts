import type { PromptModule } from '@modular-prompt/core';
import type { SpawnAcpProcessOptions } from '../acp/acp-process.js';
import type { AcpSpawnFingerprint } from '../acp/resolve-acp-spawn.js';
import type { WorktreeRef } from '../worktree/worktree.js';
import type { WorkerDispatchResult } from '../dispatch/worker-dispatch.js';
import type { WorkerPromptSource } from '../dispatch/worker-dispatch.js';
import type { WorkerSessionRecoveryReason } from '../dispatch/worker-acp-session.js';
import type { PermissionRequest } from '../permission/permission-request.js';

import type { EnsembleSessionState } from '../profile/types.js';

export interface WorkerStartParams {
  name: string;
  kind: string;
  prompt?: PromptModule;
  issueUrl: string;
  worktree: WorktreeRef;
  sessionState: EnsembleSessionState;
  resolvedWorkspacePath?: string;
  expectedResumeAcpCwd?: string;
  expectedResumeAcpSpawn?: AcpSpawnFingerprint;
  resumeAcpSessionId?: string;
  handoffPending?: boolean;
  migrateWorkspacePrompt?: boolean;
  recreateRequired?: boolean;
  spawn?: SpawnAcpProcessOptions;
  acpFingerprint?: AcpSpawnFingerprint;
}

export interface WorkerStartedInfo extends WorkerStartParams {
  workerId: string;
}

export interface WorkerFailureRecord {
  workerId: string;
  name: string;
  error: string;
  issueUrl: string;
  kind: string;
  /** Distinguishes a failed dispatch or recreation attempt from a failed worker. */
  scope?: 'round' | 'worker' | 'recreate';
  failureStage?: 'attach' | 'init' | 'restart' | 'round' | 'recreate';
  /** Session involved in the failure; it may differ from the saved restart target. */
  acpSessionId?: string;
  /** Current ID strict restart would load; never inferred from generation history. */
  restartSessionId?: string;
  failedAt?: number;
  /** Internal correlation between a transport failure and its process observation. */
  processAttemptId?: string;
}

export interface WorkerSessionRecoveredNotification {
  workerId: string;
  name: string;
  kind: string;
  reason: WorkerSessionRecoveryReason;
  previousSessionId: string;
  acpSessionId: string;
  acpCwd: string;
}

export interface WorkerSessionAttachedNotification {
  workerId: string;
  name: string;
  kind: string;
  acpSessionId: string;
  acpCwd: string;
}

export type WorkerSessionRestartedNotification =
  WorkerSessionAttachedNotification;

export type InboxMessage =
  | {
      type: 'permission.request';
      id: string;
      workerId: string;
      request: PermissionRequest;
    }
  | {
      type: 'worker.completed';
      workerId: string;
      result: WorkerDispatchResult;
    }
  | {
      type: 'worker.failed';
      workerId: string;
      name: string;
      error: string;
      issueUrl: string;
      kind: string;
      scope?: WorkerFailureRecord['scope'];
      failureStage?: WorkerFailureRecord['failureStage'];
      acpSessionId?: string;
      restartSessionId?: string;
      failedAt?: number;
      processAttemptId?: string;
    };

export type InboxListener = (message: InboxMessage) => void | Promise<void>;

export interface WorkerPromptTelemetry {
  phase: 'started' | 'completed' | 'failed';
  source: WorkerPromptSource;
  workerId: string;
  name: string;
  kind: string;
  stopReason?: string;
  error?: string;
}

export interface WorkerAcpUpdateTelemetry {
  workerId: string;
  name: string;
  kind: string;
  sessionUpdate: string;
  sessionId?: string;
  /** `tool_call` / `tool_call_update` 時の tool 名（あれば）。 */
  toolName?: string;
  /** Full ACP update payload, forwarded for tool-call snapshot accumulation. */
  toolCallUpdate?: Record<string, unknown>;
}

export interface WorkerStateTelemetry {
  workerId: string;
  name: string;
  kind: string;
  state: import('./worker-status.js').WorkerHarnessState;
}
