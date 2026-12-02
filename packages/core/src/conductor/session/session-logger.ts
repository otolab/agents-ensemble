import type { EscalationRecord } from '../../escalation/human-inquiry.js';
import type { OpenQuestion } from '../../escalation/open-question.js';
import type { WorkerDispatchResult } from '../../dispatch/worker-dispatch.js';
import type { WorkerFailureRecord } from '../../runtime/types.js';
import type { IssueLoopStopReason } from '../session-policy.js';
import type { ConductorSessionResult } from '../conductor-session.js';
import type { SessionLogEvent } from './events/session-log-event.js';

export type {
  SessionLogEvent,
  SessionLogSink,
} from './events/session-log-event.js';

/** @deprecated Use {@link ConductorSessionResult}. */
export type SessionSummary = ConductorSessionResult;

export interface SessionLoggerOptions {
  issueUrl: string;
  repoRoot: string;
}

/** セッション中のイベントを時系列で記録し、終了時に SessionSummary を生成する。 */
export class SessionLogger {
  readonly workerDispatches: WorkerDispatchResult[] = [];
  readonly workerFailures: WorkerFailureRecord[] = [];
  readonly startedAt: number;

  private readonly sinks = new Set<
    (event: SessionLogEvent) => void
  >();
  private sendCount = 0;
  private lastRunStatus = 'finished';
  private lastResult?: string;
  private lastError?: { message: string; code?: string };
  private stopReason: IssueLoopStopReason = 'completed';

  constructor(private readonly options: SessionLoggerOptions) {
    this.startedAt = Date.now();
  }

  subscribe(sink: (event: SessionLogEvent) => void): () => void {
    this.sinks.add(sink);
    return () => {
      this.sinks.delete(sink);
    };
  }

  emit(event: SessionLogEvent): void {
    switch (event.type) {
      case 'conductor.send':
        this.sendCount = event.sendCount;
        this.lastRunStatus = event.status;
        this.lastResult = event.result;
        this.lastError = event.error;
        break;
      case 'worker.round':
        this.workerDispatches.push(event.dispatch);
        break;
      case 'worker.failed':
        this.workerFailures.push(event.failure);
        break;
      case 'session.stop':
        this.stopReason = event.stopReason;
        break;
      case 'harness.worktree':
      case 'harness.worktree.removed':
      case 'harness.worktree.remove_skipped':
      case 'harness.worktree.remove_failed':
      case 'harness.worker.prompt.started':
      case 'harness.worker.prompt.completed':
      case 'harness.worker.prompt.failed':
      case 'harness.worker.acp.update':
      case 'harness.worker.state':
      case 'worker.secret.requested':
      case 'harness.session.workers':
      case 'operator.input':
      case 'operator.queue.changed':
      case 'operator.dispatched':
      case 'conductor.inbound':
      case 'conductor.output_phase':
      case 'conductor.compaction':
      case 'conductor.retry':
      case 'conductor.send.started':
      case 'conductor.send.progress':
      case 'conductor.outbound':
      case 'harness.worker.bootstrap':
      case 'conductor.dispatch_hold':
      case 'permission.pending':
      case 'permission.cleanup':
      case 'worker.process.stderr':
      case 'open.question.enqueued':
      case 'escalation.recorded':
      case 'session.worktree.notice':
      case 'session.continue':
      case 'session.post_loop_wait':
      case 'session.operator_exit':
      case 'session.operator_close':
      case 'harness.teardown':
      case 'harness.teardown.phase':
      case 'conductor.auth.recovery':
      case 'conductor.auth.reconnect':
      case 'conductor.transport.reconnect':
      case 'harness.github.update':
      case 'harness.github.monitor_error':
      case 'harness.github.monitor_recovered':
      case 'harness.warning':
        break;
    }

    this.notifySinks(event);
  }

  /** Publish an abandoned send's eventual result without changing the summary. */
  emitLateConductorSend(event: Extract<SessionLogEvent, { type: 'conductor.send' }>): void {
    this.notifySinks({ ...event, late: true });
  }

  private notifySinks(event: SessionLogEvent): void {
    for (const sink of this.sinks) {
      sink(event);
    }
  }

  finish(stopReason: IssueLoopStopReason): void {
    this.emit({ type: 'session.stop', stopReason });
  }

  snapshot(input: {
    agentId: string;
    escalations: EscalationRecord[];
    openQuestions: OpenQuestion[];
    sessionModels: SessionSummary['sessionModels'];
    sessionUsage?: SessionSummary['sessionUsage'];
  }): SessionSummary {
    return {
      agentId: input.agentId,
      issueUrl: this.options.issueUrl,
      repoRoot: this.options.repoRoot,
      startedAt: this.startedAt,
      durationMs: Date.now() - this.startedAt,
      sendCount: this.sendCount,
      stopReason: this.stopReason,
      lastRunStatus: this.lastRunStatus,
      lastResult: this.lastResult,
      lastError: this.lastError,
      workerDispatches: [...this.workerDispatches],
      workerFailures: [...this.workerFailures],
      escalations: [...input.escalations],
      openQuestions: [...input.openQuestions],
      sessionModels: input.sessionModels,
      ...(input.sessionUsage ? { sessionUsage: input.sessionUsage } : {}),
    };
  }
}
