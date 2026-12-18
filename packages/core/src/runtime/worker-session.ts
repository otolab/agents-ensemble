import { WORKSPACE_WORKER_PROMPT_VERSION } from '../workspace-run/worker-prompt-version.js';
import { parseWorkspaceSessionUrl } from '../workspace-run/session-url.js';
import type { SpawnAcpProcessOptions } from '../acp/acp-process.js';
import type { AcpSpawnFingerprint } from '../acp/resolve-acp-spawn.js';
import type { PermissionDecision } from '../acp/types.js';
import type { WorktreeRef } from '../worktree/worktree.js';
import type { WorkerDispatchResult } from '../dispatch/worker-dispatch.js';
import type { ConnectWorkerAcpFn } from '../dispatch/worker-acp-session.js';
import type { SendWorkerMessageOptions, SendWorkerMessageResult } from './send-worker-message.js';
import type { PermissionPipeline } from '../permission/permission-pipeline.js';
import type { PermissionRequest } from '../permission/permission-request.js';
import type { PendingPermission } from '../permission/pending-permission.js';
import { ConductorInbox } from './conductor-inbox.js';
import { startInboxProcessor } from './inbox-processor.js';
import type {
  WorkerFailureRecord,
  WorkerSessionAttachedNotification,
  WorkerSessionRecoveredNotification,
  WorkerSessionRestartedNotification,
} from './types.js';
import { WorkerRuntime } from './worker-runtime.js';
import type {
  EnsembleSessionState,
  ResolvedProfileMaterial,
  SessionWorkerSpec,
} from '../profile/types.js';

export type { SessionWorkerSpec };

export interface WorkerSessionOptions {
  issueUrl: string;
  /** Conductor が worker 起動前に resolve した作業ディレクトリ（worker ありのとき必須）。 */
  worktree?: WorktreeRef;
  repoRoot?: string;
  workers: SessionWorkerSpec[];
  /** 全 worker を登録し、初回 `sendWorkerMessage` で attach する。 */
  lazyWorkers?: boolean;
  sessionState: EnsembleSessionState;
  userInstructions?: ResolvedProfileMaterial;
  /** resume 時に復元する worker 名 → ACP session 情報。 */
  restoredWorkerSessions?: Record<
    string,
    | string
    | {
        acpSessionId: string;
        acpCwd?: string;
        acpSpawn?: AcpSpawnFingerprint;
        handoffPending?: boolean;
        workspacePromptVersion?: number;
        recreateRequired?: boolean;
      }
  >;
  connectAcp?: ConnectWorkerAcpFn;
  spawn?: SpawnAcpProcessOptions;
  /** integration の共有 bridge 注入時は false（既定 true）。 */
  ownsWorkerAcpConnections?: boolean;
  permissionPipeline?: PermissionPipeline;
  /** Internal session admission barrier shared with the runtime. */
  isClosing?: () => boolean;
  decidePermission?: (
    request: PermissionRequest,
    workerId: string,
    requestId: string,
  ) => PermissionDecision | null | Promise<PermissionDecision | null>;
  onWorkerCompleted?: (result: WorkerDispatchResult) => void;
  onWorkerSessionRecovered?: (
    notification: WorkerSessionRecoveredNotification,
  ) => void | Promise<void>;
  onWorkerSessionAttached?: (
    notification: WorkerSessionAttachedNotification,
  ) => void | Promise<void>;
  onWorkerSessionRestarted?: (
    notification: WorkerSessionRestartedNotification,
  ) => void | Promise<void>;
  onWorkerHandoffConfirmed?: (name: string, sessionId: string) => Promise<void>;
  onPermissionCleanup?: (event: {
    workerId: string;
    entries: PendingPermission[];
  }) => void;
  onWorkerFailed?: (failure: WorkerFailureRecord) => void | Promise<void>;
  onPromptTelemetry?: (event: import('./types.js').WorkerPromptTelemetry) => void;
  onAcpUpdate?: (event: import('./types.js').WorkerAcpUpdateTelemetry) => void;
  onWorkerState?: (event: import('./types.js').WorkerStateTelemetry) => void;
}

/**
 * 1 Issue セッションの worker 群。
 * conductor とは inbox 経由で接続し、eager または初回 dispatch 時に worker を attach する。
 */
export class WorkerSession {
  readonly inbox = new ConductorInbox();
  readonly runtime: WorkerRuntime;
  readonly startedWorkerIds: string[] = [];

  private readonly processor;

  constructor(private readonly options: WorkerSessionOptions) {
    if (!options.permissionPipeline && !options.decidePermission) {
      throw new Error(
        'WorkerSession requires permissionPipeline or decidePermission',
      );
    }

    const decidePermission =
      options.decidePermission ??
      ((request, workerId, requestId) => {
        const outcome = options.permissionPipeline!.evaluate(
          requestId,
          workerId,
          request,
        );
        return outcome.status === 'resolved' ? outcome.decision : null;
      });

    this.runtime = new WorkerRuntime({
      inbox: this.inbox,
      isClosing: options.isClosing,
      ...(options.repoRoot ? { repoRoot: options.repoRoot } : {}),
      ...(options.userInstructions
        ? { userInstructions: options.userInstructions }
        : {}),
      ...(options.connectAcp ? { connectAcp: options.connectAcp } : {}),
      ...(options.spawn ? { spawn: options.spawn } : {}),
      ...(options.ownsWorkerAcpConnections !== undefined
        ? { ownsWorkerAcpConnections: options.ownsWorkerAcpConnections }
        : {}),
      onWorkerSessionRecovered: options.onWorkerSessionRecovered,
      onWorkerSessionAttached: options.onWorkerSessionAttached,
      onWorkerSessionRestarted: options.onWorkerSessionRestarted,
      onWorkerHandoffConfirmed: options.onWorkerHandoffConfirmed,
      ...(options.onPromptTelemetry
        ? { onPromptTelemetry: options.onPromptTelemetry }
        : {}),
      ...(options.onAcpUpdate ? { onAcpUpdate: options.onAcpUpdate } : {}),
      ...(options.onWorkerState ? { onWorkerState: options.onWorkerState } : {}),
    });
    this.processor = startInboxProcessor({
      inbox: this.inbox,
      decidePermission,
      onWorkerCompleted: options.onWorkerCompleted,
      onWorkerFailed: (failure) => {
        const entries =
          options.permissionPipeline?.denyPendingForWorker(
            this.inbox,
            failure.workerId,
          ) ?? [];
        options.onPermissionCleanup?.({
          workerId: failure.workerId,
          entries,
        });
        return options.onWorkerFailed?.(failure);
      },
    });
  }

  /** プロファイル worker を登録し、設定に応じて eager attach または sleeping にする。 */
  startWorkers(): void {
    if (this.options.workers.length > 0 && !this.options.worktree) {
      throw new Error('WorkerSession requires worktree when workers are configured');
    }
    for (const worker of this.options.workers) {
      const restored = this.options.restoredWorkerSessions?.[worker.name];
      const resumeAcpSessionId =
        typeof restored === 'string' ? restored : restored?.acpSessionId;
      const expectedResumeAcpCwd =
        typeof restored === 'string' ? undefined : restored?.acpCwd;
      const expectedResumeAcpSpawn =
        typeof restored === 'string' ? undefined : restored?.acpSpawn;
      const workerId = this.runtime.start({
        name: worker.name,
        issueUrl: this.options.issueUrl,
        kind: worker.kind,
        prompt: worker.prompt,
        worktree: this.options.worktree!,
        sessionState: this.options.sessionState,
        resolvedWorkspacePath: worker.resolvedWorkspacePath,
        expectedResumeAcpCwd,
        expectedResumeAcpSpawn,
        resumeAcpSessionId,
        migrateWorkspacePrompt: Boolean(resumeAcpSessionId && parseWorkspaceSessionUrl(this.options.issueUrl) && (typeof restored === 'string' || restored?.workspacePromptVersion !== WORKSPACE_WORKER_PROMPT_VERSION)),
        handoffPending: typeof restored === 'object' && restored?.handoffPending === true,
        recreateRequired: typeof restored === 'object' && restored?.recreateRequired === true,
        spawn: worker.spawn,
        acpFingerprint: worker.acpFingerprint,
      }, {
        lazy: Boolean(this.options.lazyWorkers && !resumeAcpSessionId),
      });
      this.startedWorkerIds.push(workerId);
    }
  }

  /**
   * @deprecated Use {@link WorkerSession.startWorkers}.
   */
  bootstrap(): void {
    this.startWorkers();
  }

  /** 常駐 worker へ作業指示を送る（`session/prompt`）。 */
  sendWorkerMessage(
    name: string,
    instruction: string,
    options?: SendWorkerMessageOptions,
  ): SendWorkerMessageResult {
    return this.runtime.sendWorkerMessage(name, instruction, options);
  }

  async stop(options?: { force?: boolean }): Promise<void> {
    let shutdownError: unknown;
    let shutdownFailed = false;
    try {
      await this.runtime.shutdown(options);
    } catch (error) {
      shutdownFailed = true;
      shutdownError = error;
    }
    try {
      await this.processor.stop();
    } catch (error) {
      if (shutdownFailed) {
        throw new AggregateError([shutdownError, error], 'Worker session shutdown failed');
      }
      throw error;
    }
    if (shutdownFailed) throw shutdownError;
  }
}
