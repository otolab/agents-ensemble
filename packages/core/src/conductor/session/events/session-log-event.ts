import type { ConductorCompactionEvent, ConductorRetryEvent } from '../../conductor-agent.js';
import type { EscalationRecord } from '../../../escalation/human-inquiry.js';
import type { OpenQuestion } from '../../../escalation/open-question.js';
import type { WorkerHarnessState } from '../../../runtime/worker-status.js';
import type { WorkerWorktreeMode } from '../../../worktree/worktree.js';
import type { IssueLoopStopReason } from '../../session-policy.js';
import type { PermissionPendingHarnessPayload } from './shared/permission-pending.js';
import type { WorkerPromptLifecycleSource } from './shared/worker-prompt-source.js';
import type { OperatorMessageDelivery } from './session-event.js';
import type {
  WorkerFailureOutcome,
  WorkerRoundOutcome,
} from './shared/worker-outcome.js';

export interface HarnessWorktreeEvent {
  type: 'harness.worktree';
  path: string;
  branch: string;
  mode: WorkerWorktreeMode;
}

export interface HarnessWorktreeRemovedEvent {
  type: 'harness.worktree.removed';
  path: string;
  branch: string;
}

export interface HarnessWorktreeRemoveSkippedEvent {
  type: 'harness.worktree.remove_skipped';
  path: string;
  branch: string;
  reason: 'dirty';
}

export interface HarnessWorktreeRemoveFailedEvent {
  type: 'harness.worktree.remove_failed';
  path: string;
  branch: string;
  error: string;
}

export interface HarnessWorkerPromptStartedEvent {
  type: 'harness.worker.prompt.started';
  name: string;
  kind: string;
  workerId: string;
  source: WorkerPromptLifecycleSource;
}

export interface HarnessWorkerPromptCompletedEvent {
  type: 'harness.worker.prompt.completed';
  name: string;
  kind: string;
  workerId: string;
  source: WorkerPromptLifecycleSource;
  stopReason: string;
}

export interface HarnessWorkerPromptFailedEvent {
  type: 'harness.worker.prompt.failed';
  name: string;
  kind: string;
  workerId: string;
  source: WorkerPromptLifecycleSource;
  error: string;
}

export interface HarnessWorkerAcpUpdateEvent {
  type: 'harness.worker.acp.update';
  name: string;
  kind: string;
  workerId: string;
  sessionUpdate: string;
  sessionId?: string;
  /** `tool_call` / `tool_call_update` 時の tool 名（あれば）。 */
  toolName?: string;
}

export interface HarnessWorkerStateEvent {
  type: 'harness.worker.state';
  name: string;
  kind: string;
  workerId: string;
  state: WorkerHarnessState;
}

/** Operator-visible request metadata; this event never contains the submitted value. */
export interface WorkerSecretRequestedEvent {
  type: 'worker.secret.requested';
  requestId: string;
  socketPath: string;
  workerName: string;
  label: string;
  envName: string;
  command: string;
  args: string[];
  cwd: string;
  expiresAt: number;
}

export interface HarnessSessionWorkersEvent {
  type: 'harness.session.workers';
  workers: Array<{ name: string; kind: string }>;
  /** `sleeping` は profile 登録のみ、`idle` は eager 起動。省略時は `idle`。 */
  initialState?: 'idle' | 'sleeping';
}

export interface OperatorInputEvent {
  type: 'operator.input';
  conductorTurn: number;
  text: string;
  delivery?: OperatorMessageDelivery;
}

/** UI のキュー更新、または conductor へ渡された operator message。 */
export interface OperatorQueueChangedEvent {
  type: 'operator.queue.changed';
}

export interface OperatorDispatchedEvent {
  type: 'operator.dispatched';
  text: string;
}

/** harness から conductor へ渡す SessionEvent の束を要約する境界イベント。 */
export interface ConductorInboundEvent {
  type: 'conductor.inbound';
  triggers: number;
  sources: string[];
}

export interface ConductorSendStartedEvent {
  type: 'conductor.send.started';
  /** これから実行する send の通し番号（1 始まり）。 */
  sendCount: number;
  /** dispatch 束の source key（`operator` / `permission` / `worker:*` / `initial`）。 */
  dispatchSource?: string;
}

export interface ConductorSendProgressEvent {
  type: 'conductor.send.progress';
  sendCount: number;
  runId: string;
  tool: string;
}

export interface ConductorSendEvent {
  type: 'conductor.send';
  /** Observation after shutdown settled the attempt unknown; not a new settlement. */
  late?: true;
  sendCount: number;
  runId: string;
  status: string;
  result?: string;
  error?: { message: string; code?: string };
  workerDispatches: number;
  workerFailures: number;
  /** Recorded SDK-only conductor totals for this run; null counters are unknown. */
  sdkTokenTotals?: { inputTokens: number | null; outputTokens: number | null };
}

/** conductor から worker へ prompt_worker で送った prompt の要約。 */
export interface ConductorOutboundEvent {
  type: 'conductor.outbound';
  workers: string[];
  mode: 'conductor';
}

/** セッション開始時に harness が各 worker へ送る init prompt の要約。 */
export interface HarnessWorkerBootstrapEvent {
  type: 'harness.worker.bootstrap';
  workers: Array<{ name: string; kind: string }>;
  mode: 'init';
}

export interface ConductorDispatchHoldEvent {
  type: 'conductor.dispatch_hold';
  status: 'enabled' | 'updated' | 'released';
  hold: boolean;
  heldEventCount: number;
  flushedEventCount?: number;
}

export interface PermissionPendingLogEvent extends PermissionPendingHarnessPayload {
  type: 'permission.pending';
}

export interface PermissionCleanupEvent {
  type: 'permission.cleanup';
  reason: 'worker.failed' | 'teardown';
  workerId?: string;
  entries: Array<{ id: string; workerId: string }>;
}

export interface WorkerRoundLogEvent {
  type: 'worker.round';
  dispatch: WorkerRoundOutcome;
  /** Recorded ACP-only worker totals for this run; null counters are unknown. */
  acpTokenTotals?: { inputTokens: number | null; outputTokens: number | null };
}

export interface WorkerFailedLogEvent {
  type: 'worker.failed';
  failure: WorkerFailureOutcome;
}

export interface WorkerProcessStderrEvent {
  type: 'worker.process.stderr';
  line: string;
  stream: 'stderr';
  workerName?: string;
}

export interface SessionStopEvent {
  type: 'session.stop';
  stopReason: IssueLoopStopReason;
}

export interface OpenQuestionEnqueuedEvent {
  type: 'open.question.enqueued';
  question: OpenQuestion;
}

export interface EscalationRecordedEvent {
  type: 'escalation.recorded';
  record: EscalationRecord;
}

export interface SessionWorktreeNoticeEvent {
  type: 'session.worktree.notice';
  mode: WorkerWorktreeMode;
}

export interface SessionContinueEvent {
  type: 'session.continue';
  conductorAgentId: string;
}

export interface SessionPostLoopWaitEvent {
  type: 'session.post_loop_wait';
}

export interface SessionOperatorExitEvent {
  type: 'session.operator_exit';
}

export interface SessionOperatorCloseEvent {
  type: 'session.operator_close';
}

export interface HarnessTeardownSummaryEvent {
  type: 'harness.teardown';
  force: boolean;
  durationMs: number;
  phases: Record<string, number>;
}

export interface HarnessTeardownPhaseEvent {
  type: 'harness.teardown.phase';
  phase: string;
}

export interface ConductorAuthRecoveryEvent {
  type: 'conductor.auth.recovery';
  agentId: string;
  hint: string;
}

export interface ConductorAuthReconnectEvent {
  type: 'conductor.auth.reconnect';
  agentId: string;
  status?: 'attempt' | 'succeeded' | 'failed';
  source?: 'automatic' | 'manual';
  error?: string;
}

export interface ConductorTransportReconnectEvent {
  type: 'conductor.transport.reconnect';
  agentId: string;
  status: 'attempt' | 'succeeded' | 'failed';
  source?: 'automatic' | 'manual';
  error?: string;
}

export interface HarnessGitHubUpdateEvent {
  type: 'harness.github.update';
  itemCount: number;
}

export interface HarnessGitHubMonitorErrorEvent {
  type: 'harness.github.monitor_error';
  message: string;
  phase?: 'issue_comments' | 'pr_search' | 'pr_reviews' | 'pr_review_comments' | 'pr_status_checks';
  prNumber?: number;
  retryable?: boolean;
  cause?: 'parse' | 'gh_cli' | 'auth' | 'rate_limit' | 'network' | 'unknown';
}

export interface HarnessGitHubMonitorRecoveredEvent {
  type: 'harness.github.monitor_recovered';
  suppressedErrorCount: number;
}

export interface HarnessWarningEvent {
  type: 'harness.warning';
  message: string;
}

/** harness / TUI / snapshot 向けの時系列テレメトリイベント。 */
export type SessionLogEvent =
  | { type: 'conductor.output_phase'; phase: 'thinking' | 'writing' }
  | { type: 'conductor.compaction'; event: ConductorCompactionEvent }
  | { type: 'conductor.retry'; event: ConductorRetryEvent }
  | HarnessWorktreeEvent
  | HarnessWorktreeRemovedEvent
  | HarnessWorktreeRemoveSkippedEvent
  | HarnessWorktreeRemoveFailedEvent
  | HarnessWorkerPromptStartedEvent
  | HarnessWorkerPromptCompletedEvent
  | HarnessWorkerPromptFailedEvent
  | HarnessWorkerAcpUpdateEvent
  | HarnessWorkerStateEvent
  | WorkerSecretRequestedEvent
  | HarnessSessionWorkersEvent
  | OperatorInputEvent
  | OperatorQueueChangedEvent
  | OperatorDispatchedEvent
  | ConductorInboundEvent
  | ConductorSendStartedEvent
  | ConductorSendProgressEvent
  | ConductorSendEvent
  | ConductorOutboundEvent
  | HarnessWorkerBootstrapEvent
  | ConductorDispatchHoldEvent
  | PermissionPendingLogEvent
  | PermissionCleanupEvent
  | WorkerRoundLogEvent
  | WorkerFailedLogEvent
  | WorkerProcessStderrEvent
  | SessionStopEvent
  | OpenQuestionEnqueuedEvent
  | EscalationRecordedEvent
  | SessionWorktreeNoticeEvent
  | SessionContinueEvent
  | SessionPostLoopWaitEvent
  | SessionOperatorExitEvent
  | SessionOperatorCloseEvent
  | HarnessTeardownSummaryEvent
  | HarnessTeardownPhaseEvent
  | ConductorAuthRecoveryEvent
  | ConductorAuthReconnectEvent
  | ConductorTransportReconnectEvent
  | HarnessGitHubUpdateEvent
  | HarnessGitHubMonitorErrorEvent
  | HarnessGitHubMonitorRecoveredEvent
  | HarnessWarningEvent;

export type SessionLogSink = (event: SessionLogEvent) => void;
