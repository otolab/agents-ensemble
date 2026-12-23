import type { WorkerDispatchResult } from '../dispatch/worker-dispatch.js';
import type { ProfileConductorReflection } from '../profile/types.js';
import { ensureMaxTurnsOpenQuestion } from '../escalation/enqueue-max-turns-question.js';
import type { OpenQuestion } from '../escalation/open-question.js';
import type { OpenQuestionRegistry } from '../escalation/open-question.js';
import type { PermissionPipeline } from '../permission/permission-pipeline.js';
import type { WorkerFailureRecord } from '../runtime/types.js';
import type { WorkerSession } from '../runtime/worker-session.js';
import type { ResumeNotice } from '../session/session-resume-store.js';
import { formatResumeNoticeInput } from './resume-notice-input.js';
import type { ConductorSendResult } from './conductor-agent.js';
import {
  ConductorDispatchLifecycle,
  settleConductorDispatch,
} from './conductor-dispatch-lifecycle.js';
import {
  assertBoundaryValue,
  createConductorCoreState,
  stepConductorCore,
} from './transition-core/index.js';
import type {
  ConductorDispatchLease,
  ConductorReconnectLease,
} from './conductor-dispatch-lifecycle.js';
import { ConductorRecoveryInbox } from './conductor-recovery-inbox.js';
import { retainUnsentAttention, type UnsentAttentionSummary } from './unsent-attention.js';
import type {
  ConductorRecoveryBackend,
  ConductorRecoveryFailureClass,
  ConductorRecoverySnapshotSummary,
  ConductorRecoveryReservation,
  ConductorRecoveryReconnect,
} from './conductor-recovery-inbox.js';
import type {
  ConductorAgentHandle,
  ConductorReconnectCompleteInfo,
  ConductorSendReconnectOptions,
} from './conductor-send-reconnect.js';
import type { CursorBootstrapState } from './cursor-bootstrap-state.js';
import {
  reconnectConductorAgent,
  sendConductorWithReconnect,
} from './conductor-send-reconnect.js';
import { formatSessionEventsForConductor } from './session/format-session-event.js';
import { SessionEventQueue } from './session/session-event-queue.js';
import type {
  SessionEvent,
} from './session/session-event.js';
import type { ConductorSessionEvent } from './session/conductor-session-event.js';
import {
  beginProvisionalHeldRemoval,
  detachRejectedHeldSelection,
  bufferDispatchHoldEvents,
  createDispatchHoldState,
  visibleHeldEvents,
  pruneStalePermissionEvents,
  type DispatchHoldChange,
  type DispatchHoldState,
} from './session/dispatch-hold.js';
import {
  isTriggerSessionEvent,
} from './session/dispatch-mode.js';
import {
  countWorkerOutcomesInBatch,
  dispatchBatchStateAfterSend,
  eventSourceKey,
  markContinuationConsumed,
  selectConductorDispatchBatch,
  selectDispatchBatch,
  type DispatchBatchState,
} from './session/select-dispatch-batch.js';
import {
  autonomousTurnsAfterConductorBatch,
  allowIdleOperatorMessages,
  buildIssueLoopStopInput,
  canDispatchConductorSend,
  decideIssueLoopDriver,
  isMaxTurnsLimited,
  type IssueLoopStopInput,
  type IssueLoopStopReason,
} from './session-policy.js';

export interface ConductorSendStartedInfo {
  /** これから実行する send の通し番号（1 始まり）。 */
  sendCount: number;
  /** dispatch 束の source key（`operator` / `permission` / `permission.stall` / `worker:*` / `conductor.recovery.report` / `initial`）。 */
  dispatchSource?: string;
}

export interface ConductorSendProgressInfo {
  sendCount: number;
  runId: string;
  tool: string;
}

export interface ConductorInboundInfo {
  /** 今回の `agent.send` に束ねた trigger 数。 */
  triggers: number;
  /** 束に含まれる SessionEvent の source key。initial を含む。 */
  sources: string[];
}

export interface ConductorSendCompleteInfo {
  sendCount: number;
  runId: string;
  status: ConductorSendResult['status'];
  /** Exact user message passed to this agent.send. */
  inbound: string;
  /** User event text to retain locally when `inbound` also restores Cursor bootstrap context. */
  historyInbound?: string;
  dispatchSource?: string;
  /** GitHub update IDs included in this send; used to acknowledge the durable outbox. */
  githubUpdateIds?: string[];
  result?: string;
  error?: ConductorSendResult['error'];
  usage?: ConductorSendResult['usage'];
  modelId?: string;
  estimatedCostUsd?: ConductorSendResult['estimatedCostUsd'];
  /** 束内の worker 完了 / 失敗件数（harness 向け）。 */
  workerDispatches: number;
  workerFailures: number;
  /** conductor がこの send で新規 dispatch した worker 件数（ループ停止判定向け）。 */
  conductorDispatchesThisTurn: number;
  autonomousTurns: number;
}

/** Observation only: never settles a lease, acknowledges input, or updates usage. */
export type ConductorLateSendInfo = Pick<ConductorSendCompleteInfo,
  'sendCount' | 'runId' | 'status' | 'result' | 'error' | 'workerDispatches' | 'workerFailures'>;

export interface ConductorSessionDriverOptions {
  issueUrl: string;
  /** Compiled system prompt sent as the SDK backend's initial user turn. */
  initialPrompt: string;
  conductorHandle: ConductorAgentHandle;
  sendReconnect: ConductorSendReconnectOptions;
  eventQueue: SessionEventQueue;
  workerSession: WorkerSession;
  permissionPipeline: PermissionPipeline;
  /** PermissionPipeline.pending を dispatch の authoritative source として参照する predicate。 */
  isPermissionPending?: (requestId: string) => boolean;
  openQuestions: OpenQuestionRegistry;
  shutdownSignal: AbortSignal;
  maxTurns: number;
  /** Synchronous state-only admission barrier; must not start shutdown work or notify observers. */
  onAutonomousTurnLimit?: () => void;
  /** 次の既存入力に追記する、profile 単位の振り返り。 */
  reflection?: ProfileConductorReflection;
  continueOnConductorError: boolean;
  /** one-shot 入力時は未回答の operator 入力や held trigger の解放を待たずに停止する。 */
  stopOnUnansweredInput?: boolean;
  workerDispatches: WorkerDispatchResult[];
  workerFailures: WorkerFailureRecord[];
  /** `agent.send` 直前の harness → conductor 境界要約。 */
  onConductorInbound?: (info: ConductorInboundInfo) => void;
  onOperatorQueueChanged?: () => void;
  onOperatorDispatched?: (events: SessionEvent[]) => void;
  onWorkerFailuresDelivered?: (events: SessionEvent[]) => void;
  onWorkerFailuresUnconfirmed?: (attemptId: string, events: SessionEvent[]) => void;
  onSendStarted?: (info: ConductorSendStartedInfo) => void;
  onSendProgress?: (info: ConductorSendProgressInfo) => void;
  onOutputPhase?: (phase: 'thinking' | 'writing') => void;
  onSendComplete: (info: ConductorSendCompleteInfo) => void;
  /** Best-effort observation of a result arriving after shutdown settled it unknown. */
  onLateSendComplete?: (info: ConductorLateSendInfo) => void;
  /** Isolation-only handoff: events may no longer satisfy the normal boundary. */
  onUnsentDispatchBatch?: (input: { events: readonly ConductorSessionEvent[]; summary: UnsentAttentionSummary; error: Error }) => void;
  onDispatchBatchSettled?: (input: {
    events: SessionEvent[];
    result?: ConductorSendResult;
    error?: unknown;
  }) => void;
  onOpenQuestionEnqueued?: (question: OpenQuestion) => void;
  /** `true` のときは自律ループ停止後もイベントを待ち続ける（TTY post-loop 用）。 */
  continueAfterIssueLoopStop?: boolean;
  /** 自律ループ停止相当の状態へ入ったときに post-loop UX を通知する。 */
  onIssueLoopStop?: () => void;
  /** Retained harness observations, attached only to selected resume inputs. */
  resumeNotices?: readonly ResumeNotice[];
  currentResumeNotices?: ReadonlySet<ResumeNotice>;
  importantResumeNotices?: ReadonlySet<ResumeNotice>;
  resumeNoticeStorePath?: string;
  /** 既存の conductor 会話を再開するときは初回 `agent.send`（system + ブリーフィング）を省略する。 */
  skipInitialSend?: boolean;
  /** `skipInitialSend` 時に引き継ぐ Driver 状態。 */
  resumeStore?: Pick<
    ConductorSessionDriverResult,
    'sendCount' | 'autonomousTurns' | 'lastSendResult'
  > & { lastDispatchesThisTurn: number };
  /** Cursor の compiled prompt が既存 provider session に bootstrap 済みか。 */
  cursorBootstrapComplete?: boolean;
  /** Cursor resume 中の未知状態を operator が解決するまで dispatch を止める。 */
  cursorBootstrapState?: CursorBootstrapState;
  /** conductor send 中だけ有効な dispatch 保留状態。SessionResumeStore には保存しない。 */
  dispatchHoldState?: DispatchHoldState;
  /** dispatch 保留の切替・件数変化を TUI/観測へ通知する。 */
  onDispatchHoldChanged?: (change: DispatchHoldChange) => void;
  /** conductor send 開始時に outbound dispatch カウンタをリセットする。 */
  resetOutboundDispatchesThisSend?: () => void;
  /** `prompt_worker` 等の outbound dispatch 件数（ループ停止判定向け）。 */
  getOutboundDispatchesThisSend?: () => number;
  /** Process-local, operator-only storage for failed operator-authored input. */
  recoveryInbox?: ConductorRecoveryInbox;
  recoveryBackend?: ConductorRecoveryBackend;
  /** Shared lifecycle for send and reconnect operations. */
  dispatchLifecycle?: ConductorDispatchLifecycle<ConductorDispatchPayload>;
  /** Sensitive recovery inspection is available through an interactive TTY binding. */
  operatorCanInspectRecovery?: boolean;
  onRecoveryAttention?: (input: {
    attemptId: string;
    sourceKey: string;
    status: string;
    failureClass: ConductorRecoveryFailureClass;
    agentStatus: 'succeeded' | 'failed' | 'unknown';
    pendingOperatorMessageCount: number;
    snapshot?: ConductorRecoverySnapshotSummary;
  }) => void;
  onRecoveryCapacityBlocked?: () => void;
  /** Observational only: a retained batch is blocked by the autonomous turn policy. */
  onRecoveryTurnBlocked?: (input: { batchId: string; stopped: boolean }) => void;
  /** Observational only: the batch remains owned by the lifecycle. */
  onRetainedNormalBatch?: (input: { batchId: string; attemptId: string; snapshotLocation: 'not-installed' | 'installed' | 'indeterminate' }) => void;
}

export interface ConductorDispatchPayload {
  events: ConductorSessionEvent[];
  sourceKey: string;
  operatorInputTexts: string[];
}

type IssueDispatchLease = ConductorDispatchLease<ConductorDispatchPayload>;
type IssueReconnectLease = ConductorReconnectLease;

export interface ConductorSessionDriverResult {
  stopReason: IssueLoopStopReason;
  sendCount: number;
  lastSendResult: ConductorSendResult;
  autonomousTurns: number;
  lastDispatchesThisTurn: number;
}

/**
 * ConductorSession のイベント消費ループ（SessionDriver）。
 * dispatch / stop 判定は SessionPolicy を参照する。
 */
export async function runConductorSessionDriver(
  options: ConductorSessionDriverOptions,
): Promise<ConductorSessionDriverResult> {
  let sendCount = options.resumeStore?.sendCount ?? 0;
  let lastDispatchesThisTurn = options.resumeStore?.lastDispatchesThisTurn ?? 0;
  let autonomousTurns = options.resumeStore?.autonomousTurns ?? 0;
  let turnLimitTransitioned = false;
  const transitionAtTurnLimit = () => {
    if (!turnLimitTransitioned && options.onAutonomousTurnLimit &&
        isMaxTurnsLimited(options.maxTurns) && autonomousTurns >= options.maxTurns) {
      turnLimitTransitioned = true;
      options.onAutonomousTurnLimit();
    }
  };
  // Pending reflection belongs to this driver execution, not the persisted session.
  let reflectionPending = false;
  // This suppresses repeated attachment in this process after a completed
  // prompt, not a claim of durable delivery or a change to the stored records.
  let resumeNoticesPromptCompleted = false;
  const reachedReflectionBoundary = (before: number, after: number): boolean =>
    options.reflection !== undefined && after > before && after % options.reflection.intervalTurns === 0;
  let dispatchBatchState: DispatchBatchState = {};
  let stopReason: IssueLoopStopReason = 'completed';
  // Only the post-drain signal is visible here. Never infer close/exit/signal.
  // Consume the reducer's cause-independent action at existing safe points;
  // in particular, it does not revoke a lease issued before synchronous reentry.
  const executionShutdownObserved = (): boolean => {
    if (!options.shutdownSignal.aborted) return false;
    const transition = stepConductorCore(createConductorCoreState(), {
      type: 'session.executionShutdownObserved',
    });
    return transition.effects.some(effect =>
      effect.kind === 'action' && effect.action.type === 'stopExecution',
    );
  };
  let lastSendResult: ConductorSendResult = options.resumeStore?.lastSendResult ?? {
    runId: '',
    status: 'finished',
  };
  let cursorBootstrapCoreState = createConductorCoreState({
    cursorBootstrap: {
      backend:
        options.recoveryBackend === 'cursor' ? 'cursor' : 'other',
      ...(options.cursorBootstrapComplete === undefined
        ? {}
        : { persistedComplete: options.cursorBootstrapComplete }),
      skipInitialSend: options.skipInitialSend === true,
      completedThisDriver: false,
    },
  });
  let inFlightSend: Promise<ConductorSendResult> | undefined;
  const interruptedResults = new WeakSet<ConductorSendResult>();
  const recoveredResults = new WeakSet<ConductorSendResult>();
  let inFlightOnShutdown: (() => void) | undefined;
  let postLoopWaiting = false;
  const lifecycle =
    options.dispatchLifecycle ??
    new ConductorDispatchLifecycle<ConductorDispatchPayload>();
  const recoveryInbox = options.recoveryInbox ?? new ConductorRecoveryInbox();
  const dispatchHoldState =
    options.dispatchHoldState ?? createDispatchHoldState();
  const getCursorBootstrapDecision = () => {
    cursorBootstrapCoreState = stepConductorCore(cursorBootstrapCoreState, {
      type: 'cursorBootstrap.status',
      status: options.cursorBootstrapState?.status,
    }).state;
    const transition = stepConductorCore(cursorBootstrapCoreState, {
      type: 'cursorBootstrap.check',
    });
    cursorBootstrapCoreState = transition.state;
    const decision = transition.effects.find(
      (effect) =>
        effect.kind === 'action' &&
        effect.action.type === 'cursorBootstrapDecision',
    );
    return decision?.kind === 'action' &&
      decision.action.type === 'cursorBootstrapDecision'
      ? {
          needsDecision: decision.action.needsDecision,
          pending: decision.action.pending,
        }
      : { needsDecision: false, pending: false };
  };
  const cursorBootstrapNeedsDecision = (): boolean =>
    getCursorBootstrapDecision().needsDecision;
  const isCursorBootstrapPending = (): boolean =>
    getCursorBootstrapDecision().pending;
  const settleAttempt = (input: {
    lease: IssueDispatchLease;
    eventTypes: string[];
    operatorInputTexts: string[];
    onNotificationError: (error: unknown) => void;
    sourceKey: string;
    sendCount: number;
    result: ConductorSendResult;
    reservation?: ConductorRecoveryReservation;
    toolCallStarted: boolean;
    automaticReconnect?: ConductorRecoveryReconnect;
    matchedInterrupt?: boolean;
    workerFailureEvents?: SessionEvent[];
  }) => {
    const outcome = settleConductorDispatch({
      lifecycle,
      lease: input.lease,
      inbox: recoveryInbox,
      ...(input.reservation ? { reservation: input.reservation } : {}),
      workflow: 'issue',
      backend: options.recoveryBackend ?? 'pi',
      sendCount: input.sendCount,
      sourceKey: input.sourceKey,
      eventTypes: input.eventTypes,
      operatorInputTexts: input.operatorInputTexts,
      result: input.result,
      ...(input.matchedInterrupt ? { matchedInterrupt: true } : {}),
      ...(input.automaticReconnect
        ? { automaticReconnect: { ...input.automaticReconnect } }
        : {}),
      toolCallStarted: input.toolCallStarted,
      captureFailure:
        !options.shutdownSignal.aborted &&
        options.operatorCanInspectRecovery === true,
    });
    // Worker failure bookkeeping belongs to the settled attempt. A matched
    // interrupt ends the batch but is not a completed worker notification.
    // Record uncertainty before publishing the recovery warning that reads it.
    if (input.workerFailureEvents) {
      try {
        if (outcome.completed) options.onWorkerFailuresDelivered?.(input.workerFailureEvents);
        else options.onWorkerFailuresUnconfirmed?.(input.lease.attemptId, input.workerFailureEvents);
      } catch (error) { input.onNotificationError(error); }
    }
    if (
      !outcome.completed &&
      !options.shutdownSignal.aborted &&
      outcome.failureClass
    ) {
      try { options.onRecoveryAttention?.({
        attemptId: input.lease.attemptId,
        sourceKey: input.sourceKey,
        status: input.result.status,
        failureClass: outcome.failureClass,
        agentStatus: lifecycle.agentStatus,
        pendingOperatorMessageCount: options.eventQueue
          .snapshot()
          .filter((event) => event.type === 'operator.message').length,
        ...(outcome.snapshot ? { snapshot: outcome.snapshot } : {}),
      }); } catch (error) { input.onNotificationError(error); }
    }
    return outcome;
  };

  const shouldBreakAfterLoopState = async (
    loopState: IssueLoopStopInput,
    phase: 'afterSend' | 'idle',
  ): Promise<boolean> => {
    const decide = (
      workerInboxDrained: boolean,
      runningWorkers = loopState.runningWorkers,
      idleOperatorMessageReady?: boolean,
      idleStopCheckQueueEmpty?: boolean,
    ) =>
      decideIssueLoopDriver({
        ...loopState,
        ...(runningWorkers === undefined ? {} : { runningWorkers }),
        queue: options.eventQueue.snapshot(),
        dispatchHold: dispatchHoldState.dispatchHold,
        heldEvents: visibleHeldEvents(dispatchHoldState),
        dispatchBatchState,
        continueAfterIssueLoopStop:
          options.continueAfterIssueLoopStop === true,
        workerInboxDrained,
        postLoopWaiting,
        phase,
        ...(idleOperatorMessageReady === undefined
          ? {}
          : { idleOperatorMessageReady }),
        ...(idleStopCheckQueueEmpty === undefined
          ? {}
          : { idleStopCheckQueueEmpty }),
      });
    let decision = decide(false);
    stopReason = decision.stopReason;
    postLoopWaiting = decision.postLoopWaiting;
    if (decision.notifyIssueLoopStop) options.onIssueLoopStop?.();
    if (decision.decision === 'drainWorkerInbox') {
      // The inbox is an external owner. The reducer decides when its
      // notification chain must be drained before the final stop decision.
      await options.workerSession.inbox.drain();
      decision = decide(
        true,
        options.workerSession.runtime.runningCount,
        decision.idleOperatorMessageReady,
        decision.idleStopCheckQueueEmpty,
      );
      stopReason = decision.stopReason;
      postLoopWaiting = decision.postLoopWaiting;
      if (decision.notifyIssueLoopStop) options.onIssueLoopStop?.();
    }
    return decision.decision === 'stop';
  };

  if (executionShutdownObserved()) {
    stopReason = 'interrupted';
    return {
      stopReason,
      sendCount,
      lastSendResult,
      autonomousTurns,
      lastDispatchesThisTurn,
    };
  }

  transitionAtTurnLimit();
  if (turnLimitTransitioned) {
    return { stopReason, sendCount, lastSendResult, autonomousTurns, lastDispatchesThisTurn };
  }

  if (options.cursorBootstrapState && !options.skipInitialSend) {
    try {
      await waitForCursorBootstrapDecision({
        needsDecision: cursorBootstrapNeedsDecision,
        lifecycle,
        eventQueue: options.eventQueue,
        onOperatorQueueChanged: options.onOperatorQueueChanged,
        signal: options.shutdownSignal,
      });
    } catch (error) {
      if (!isAbortError(error)) throw error;
      executionShutdownObserved();
      stopReason = 'interrupted';
      return {
        stopReason,
        sendCount,
        lastSendResult,
        autonomousTurns,
        lastDispatchesThisTurn,
      };
    }
  }

  if (!options.skipInitialSend) {
    const initialPrompt = await Promise.resolve(options.initialPrompt);
    if (executionShutdownObserved()) {
      stopReason = 'interrupted';
      return {
        stopReason,
        sendCount,
        lastSendResult,
        autonomousTurns,
        lastDispatchesThisTurn,
      };
    }
    const initialLease = lifecycle.beginSend({
      events: [],
      sourceKey: 'initial',
      operatorInputTexts: [],
    });
    if (!initialLease) {
      throw new Error('Could not acquire the initial conductor send lease.');
    }
    let initialReconnect: ConductorRecoveryReconnect | undefined;
    let initialReconnectLease: ConductorReconnectLease | undefined;
    let initialToolCallStarted = false;
    let initialNotificationError: unknown;
    let initialCompletion: ConductorSendCompleteInfo | undefined;
    let initialTerminal = false;
    let initialAbandoned = false;
    let freezeInitialLateCounts = () => {};
    const noteInitialError = (error: unknown) => { initialNotificationError ??= error; };
    const settleInitial = (result: ConductorSendResult) => {
      try {
        cursorBootstrapCoreState = stepConductorCore(cursorBootstrapCoreState, {
          type: 'cursorBootstrap.dispatchResult', status: result.status,
          bootstrapIncluded: options.recoveryBackend === 'cursor',
        }).state;
      } catch (error) { noteInitialError(error); }
      const settled = settleAttempt({
        lease: initialLease, eventTypes: [], operatorInputTexts: [], onNotificationError: noteInitialError,
        sourceKey: 'initial', sendCount: Math.max(sendCount, 1), result,
        toolCallStarted: initialToolCallStarted,
        ...(initialReconnect ? { automaticReconnect: initialReconnect } : {}),
      });
      initialTerminal = true;
      if (settled.settlementIssue) noteInitialError(settled.settlementIssue);
      return settled;
    };
    let initialSend: Promise<ConductorSendResult>;
    try {
    options.onConductorInbound?.({
      triggers: 1,
      sources: ['initial'],
    });
    initialSend = runEventConductorSend({
      // The initial result is consumed before the event loop begins, but the
      // wait still follows the same shutdown interruption contract as sends.
      message: initialPrompt,
      conductorHandle: options.conductorHandle,
      sendReconnect: withAgentAvailabilityCallbacks({
        ...options.sendReconnect,
        onBeforeAutomaticReconnect: (result) => {
          if (initialAbandoned) return;
          // No synthetic batch: finish the actual send before acquiring the
          // independent reconnect lease that encloses close/resume.
          settleInitial(result);
          initialReconnectLease = lifecycle.beginReconnect();
          if (!initialReconnectLease) throw new Error('Could not acquire the initial reconnect lease.');
        },
      }, (reason, info) => {
        if (!initialAbandoned && info.source === 'automatic') {
          initialReconnect = { reason, succeeded: info.success };
          if (initialReconnectLease) {
            const lease = initialReconnectLease;
            initialReconnectLease = undefined;
            try { lifecycle.settleReconnect(lease, info.success); } catch (error) { noteInitialError(error); }
          }
        }
      }),
      signal: options.shutdownSignal,
      workerDispatches: options.workerDispatches,
      workerFailures: options.workerFailures,
      sendCount: 0,
      turnsAfterResult: (result) =>
        result.status === 'finished' && result.promptCompleted === true
          ? autonomousTurns + 1
          : autonomousTurns,
      dispatchSource: 'initial',
      githubUpdateIds: [],
      beforeSend: () => {
        assertBoundaryValue(initialLease.payload);
        lifecycle.markSendStarted(initialLease, 'initial', []);
      },
      isActive: () => !initialAbandoned,
      onNotificationError: noteInitialError,
      onLateSendComplete: options.onLateSendComplete,
      onAbandonReady: (freeze) => { freezeInitialLateCounts = freeze; },
      resetOutboundDispatchesThisSend: options.resetOutboundDispatchesThisSend,
      getOutboundDispatchesThisSend: options.getOutboundDispatchesThisSend,
      onSendStarted: options.onSendStarted,
      onOutputPhase: options.onOutputPhase,
      onSendProgress: (info) => {
        initialToolCallStarted = true;
        options.onSendProgress?.(info);
      },
      onSendComplete: (info) => {
        sendCount = info.sendCount;
        lastDispatchesThisTurn = info.conductorDispatchesThisTurn;
        reflectionPending = reachedReflectionBoundary(autonomousTurns, info.autonomousTurns);
        autonomousTurns = info.autonomousTurns;
        transitionAtTurnLimit();
        if (turnLimitTransitioned) initialCompletion = info;
        else options.onSendComplete(info);
      },
    }).then((result) => {
      if (initialAbandoned) return result;
      if (result.invocation === 'not-invoked') {
        lifecycle.abortUnsent(initialLease);
        initialTerminal = true;
        throw new Error('Initial conductor prompt was rejected before backend invocation; it was not sent.');
      }
      const settled = initialTerminal ? undefined : settleInitial(result);
      if (initialCompletion) {
        try { options.onSendComplete(initialCompletion); } catch (error) { noteInitialError(error); }
      }
      if (initialNotificationError || settled?.settlementIssue) {
        throw postSendNotificationFailure(result, initialNotificationError ?? settled?.settlementIssue, settled?.recoveryLocation);
      }
      return result;
    });
    } catch (error) {
      lifecycle.abortUnsent(initialLease);
      throw error;
    }
    const awaitedInitialSend = await awaitWithAbort(
      initialSend,
      options.shutdownSignal,
    );
    if (executionShutdownObserved() || awaitedInitialSend.aborted) {
      initialAbandoned = true;
      freezeInitialLateCounts();
      if (!initialTerminal) {
        lifecycle.settleSend(initialLease, { outcome: 'unknown' });
      }
      stopReason = 'interrupted';
      return {
        stopReason,
        sendCount,
        lastSendResult,
        autonomousTurns,
        lastDispatchesThisTurn,
      };
    }
    lastSendResult = awaitedInitialSend.value!;
    // Apply the same after-send stop policy to bootstrap failures as to later
    // sends. Otherwise a failed reconnect with queued input waits forever on
    // the unavailable dispatch gate even when error continuation is disabled.
    if (lastSendResult.status === 'error' && !options.continueOnConductorError) {
      const loopState = buildIssueLoopStopInput({
        autonomousTurns, maxTurns: options.maxTurns, lastSendResult,
        dispatchesThisTurn: lastDispatchesThisTurn, workerSession: options.workerSession,
        permissionPipeline: options.permissionPipeline, openQuestions: options.openQuestions,
        continueOnConductorError: options.continueOnConductorError,
        stopOnUnansweredInput: options.stopOnUnansweredInput,
      });
      if (await shouldBreakAfterLoopState(loopState, 'afterSend')) {
        return { stopReason, sendCount, lastSendResult, autonomousTurns, lastDispatchesThisTurn };
      }
    }
  }

  while (true) {
    if (executionShutdownObserved()) {
      inFlightOnShutdown?.();
      stopReason = 'interrupted';
      break;
    }
    if (!inFlightSend) transitionAtTurnLimit();
    if (turnLimitTransitioned && !inFlightSend) break;

    if (options.cursorBootstrapState && cursorBootstrapNeedsDecision()) {
      try {
        await waitForCursorBootstrapDecision({
          needsDecision: cursorBootstrapNeedsDecision,
          lifecycle,
          eventQueue: options.eventQueue,
          onOperatorQueueChanged: options.onOperatorQueueChanged,
          signal: options.shutdownSignal,
        });
      } catch (error) {
        if (!isAbortError(error)) throw error;
        executionShutdownObserved();
        stopReason = 'interrupted';
        break;
      }
      if (executionShutdownObserved()) {
        stopReason = 'interrupted';
        break;
      }
    }

    if (options.isPermissionPending) {
      pruneStalePermissionEvents({
        state: dispatchHoldState,
        eventQueue: options.eventQueue,
        isPermissionPending: options.isPermissionPending,
        onChanged: options.onDispatchHoldChanged,
      });
    }

    if (
      !inFlightSend &&
      isMaxTurnsLimited(options.maxTurns) &&
      autonomousTurns >= options.maxTurns
    ) {
      ensureMaxTurnsOpenQuestion(options.openQuestions, {
        issueUrl: options.issueUrl,
        autonomousTurns,
        maxTurns: options.maxTurns,
        turnCount: sendCount,
        workerDispatchCount: options.workerDispatches.length,
        workerFailureCount: options.workerFailures.length,
        lastResult: lastSendResult.result,
      }, options.onOpenQuestionEnqueued);
    }

    if (inFlightSend) {
      const awaited = await awaitWithAbort(inFlightSend, options.shutdownSignal);
      if (executionShutdownObserved() || awaited.aborted) {
        inFlightOnShutdown?.();
        stopReason = 'interrupted';
        break;
      }
      const result = awaited.value!;
      inFlightSend = undefined;
      inFlightOnShutdown = undefined;
      if (result.invocation === 'not-invoked') continue;
      lastSendResult = result;
      if (turnLimitTransitioned) break;
      if (interruptedResults.has(result)) { interruptedResults.delete(result); continue; }
      if (recoveredResults.has(result)) { recoveredResults.delete(result); continue; }
      // A retained recovery must be evaluated before the idle stop policy.
      if (lifecycle.normalRecovery()) continue;

      const loopState = buildIssueLoopStopInput({
        autonomousTurns,
        maxTurns: options.maxTurns,
        lastSendResult,
        dispatchesThisTurn: lastDispatchesThisTurn,
        workerSession: options.workerSession,
        permissionPipeline: options.permissionPipeline,
        openQuestions: options.openQuestions,
        continueOnConductorError: options.continueOnConductorError,
        stopOnUnansweredInput: options.stopOnUnansweredInput,
      });
      if (await shouldBreakAfterLoopState(loopState, 'afterSend')) {
        break;
      }
      continue;
    }

    const loopState = buildIssueLoopStopInput({
      autonomousTurns,
      maxTurns: options.maxTurns,
      lastSendResult,
      dispatchesThisTurn: lastDispatchesThisTurn,
      workerSession: options.workerSession,
      permissionPipeline: options.permissionPipeline,
      openQuestions: options.openQuestions,
      continueOnConductorError: options.continueOnConductorError,
      stopOnUnansweredInput: options.stopOnUnansweredInput,
    });
    if (!lifecycle.normalRecovery() && await shouldBreakAfterLoopState(loopState, 'idle')) {
      break;
    }

    let dispatchResult: DispatchBatchResult | 'loop-stopped' | undefined;
    try {
      dispatchResult = await waitForDispatchBatch({
        eventQueue: options.eventQueue,
        dispatchBatchState,
        autonomousTurns,
        maxTurns: options.maxTurns,
        lifecycle,
        recoveryInbox,
        operatorCanInspectRecovery:
          options.operatorCanInspectRecovery === true,
        signal: options.shutdownSignal,
        dispatchHoldState,
        onDispatchHoldChanged: options.onDispatchHoldChanged,
        onOperatorQueueChanged: options.onOperatorQueueChanged,
        onRecoveryCapacityBlocked: options.onRecoveryCapacityBlocked,
        onRecoveryTurnBlocked: options.onRecoveryTurnBlocked,
        shouldBreakForTurnBlocked: () => shouldBreakAfterLoopState(buildIssueLoopStopInput({
          autonomousTurns, maxTurns: options.maxTurns, lastSendResult,
          dispatchesThisTurn: lastDispatchesThisTurn, workerSession: options.workerSession,
          permissionPipeline: options.permissionPipeline, openQuestions: options.openQuestions,
          continueOnConductorError: options.continueOnConductorError,
          stopOnUnansweredInput: options.stopOnUnansweredInput,
        }), 'idle'),
        onInvalidReservationSelection: ({ events, inputTexts, fromHeldEvents }) => {
          const summary = retainUnsentAttention({ workflow: 'issue', references: events, inputTexts, reason: 'invalid-boundary-before-send' });
          const rejection = new Error(`Conductor batch rejected before send (not sent; ${summary.reason}; ${summary.id}; process-memory until exit). Inspect /recovery list and /recovery held-show ${summary.id}; restart does not restore it.`);
          let cleanupError: unknown;
          try {
            if (fromHeldEvents) detachRejectedHeldSelection(dispatchHoldState, events);
            else options.eventQueue.detachRejectedSelection(events);
          } catch (error) { cleanupError = error; }
          try { options.onUnsentDispatchBatch?.({ events, summary, error: rejection }); } catch (error) { cleanupError ??= error; }
          if (cleanupError !== undefined) Object.defineProperty(rejection, 'cleanupError', { value: cleanupError });
        },
        isPermissionPending: options.isPermissionPending,
        canDispatchIdleOperatorMessage: () =>
          canDispatchIdleOperatorMessage({
            eventQueue: options.eventQueue,
            dispatchHoldState,
            workerSession: options.workerSession,
            dispatchBatchState,
            autonomousTurns,
            maxTurns: options.maxTurns,
          }),
      });
    } catch (error) {
      if (isAbortError(error)) {
        executionShutdownObserved();
        stopReason = 'interrupted';
        break;
      }
      throw error;
    }

    if (dispatchResult === 'loop-stopped') break;
    if (!dispatchResult) {
      continue;
    }
    if (executionShutdownObserved()) {
      if (dispatchResult.reservation) {
        recoveryInbox.release(dispatchResult.reservation);
      }
      stopReason = 'interrupted';
      break;
    }

    const { events: batch, selected, reservation } = dispatchResult;
    postLoopWaiting = false;

    if (dispatchResult.sourceKey === 'operator.reconnect') {
      const reconnectLease = lifecycle.beginReconnect();
      if (!reconnectLease) continue;
      options.eventQueue.removeEvents(batch);
      if (selected) {
        dispatchBatchState = markContinuationConsumed(
          dispatchBatchState,
          selected,
        );
      }
      dispatchBatchState = dispatchBatchStateAfterSend(dispatchResult.sourceKey);
      const reconnected = await runOperatorReconnect(options);
      lifecycle.settleReconnect(reconnectLease, reconnected);
      if (reconnected && !options.shutdownSignal.aborted) {
        // 再接続待ちの間に積まれた /reconnect は今回の復旧で満たされた。
        options.eventQueue.findSendEvents(
          (event) => event.type === 'operator.reconnect',
        );
      }
      continue;
    }

    const payload: ConductorDispatchPayload = {
      events: batch,
      sourceKey: dispatchResult.sourceKey,
      operatorInputTexts: dispatchResult.operatorInputTexts,
    };
    let lease: ReturnType<typeof lifecycle.beginSend>;
    const selectedEvents = dispatchResult.selectedEvents ?? [];
    const selectedEventTypes = dispatchResult.selectedEventTypes ?? [];
    const holdUnsent = (attemptId?: string, leaseToSettle?: ConductorDispatchLease<ConductorDispatchPayload>): Error => {
      let reason: UnsentAttentionSummary['reason'] = 'pre-send-check-or-callback-failed';
      try { assertBoundaryValue(payload); } catch { reason = 'invalid-boundary-before-send'; }
      const summary = retainUnsentAttention({ ...(attemptId !== undefined ? { attemptId } : {}), workflow: 'issue', references: selectedEvents, inputTexts: dispatchResult.operatorInputTexts, reason });
      const rejection = new Error(`Conductor batch rejected before send (not sent; ${summary.reason}; ${summary.id}; process-memory until exit). Inspect /recovery list and /recovery held-show ${summary.id}; restart does not restore it.`);
      let cleanupError: unknown;
      try {
        if (dispatchResult.fromHeldEvents) detachRejectedHeldSelection(dispatchHoldState, selectedEvents);
        else options.eventQueue.detachRejectedSelection(selectedEvents);
      } catch (error) { cleanupError = error; }
      try { if (reservation) recoveryInbox.release(reservation); } catch (error) { cleanupError ??= error; }
      try { if (leaseToSettle) lifecycle.abortUnsent(leaseToSettle); }
      catch (error) { cleanupError ??= error; }
      try { options.onUnsentDispatchBatch?.({ events: selectedEvents, summary, error: rejection }); }
      catch (error) { cleanupError ??= error; }
      if (cleanupError !== undefined) Object.defineProperty(rejection, 'cleanupError', { value: cleanupError });
      return rejection;
    };
    try {
      assertBoundaryValue(payload);
      const holdExempt = batch.every(event => event.type !== 'harness.connectivity.recovered' &&
        (!isTriggerSessionEvent(event) || event.type === 'operator.message' ||
          event.type === 'operator.reconnect' || event.type === 'permission.stall'));
      lease = lifecycle.beginNormalSend(payload, dispatchResult.sourceKey, selectedEvents,
        holdExempt ? 'permissionStall' : 'ordinary', dispatchResult.recoveryBatchId);
    } catch (error) {
      try { assertBoundaryValue(payload); }
      catch {
        const rejection = holdUnsent();
        if (!options.operatorCanInspectRecovery) throw rejection;
        continue;
      }
      try { if (reservation) recoveryInbox.release(reservation); }
      finally {
        if (selectedEventTypes.includes('operator.message')) {
          try { options.onDispatchBatchSettled?.({ events: selectedEvents, error }); } catch { /* preserve admission failure */ }
        }
      }
      throw error;
    }
    if (!lease) {
      if (reservation) recoveryInbox.release(reservation);
      continue;
    }
    const batchCorrelation = lifecycle.normalSendCorrelation(lease);
    let sendNotificationError: unknown;
    let sendCompletion: ConductorSendCompleteInfo | undefined;
    let sendTerminal = false;
    let sendAbandoned = false;
    let freezeLateCounts = () => {};
    const noteSendError = (error: unknown) => { sendNotificationError ??= error; };
    let dispatchSend: Promise<ConductorSendResult>;
    let provisionalRemoval: ReturnType<SessionEventQueue['beginProvisionalRemoval']> | undefined;
    let provisionalHeldRemoval: ReturnType<typeof beginProvisionalHeldRemoval> | undefined;
    try {
    assertBoundaryValue(lease.payload);
    if (dispatchResult.recoveryBatchId) {
      // The inbox owner already holds these members; they are not queue entries.
    } else if (dispatchResult.fromHeldEvents) {
      provisionalHeldRemoval = beginProvisionalHeldRemoval(dispatchHoldState, batch);
      notifyHeldDispatchProgress({ dispatchHoldState, onDispatchHoldChanged: options.onDispatchHoldChanged });
    } else {
      provisionalRemoval = options.eventQueue.beginProvisionalRemoval(batch);
    }
    if (selected) dispatchBatchState = markContinuationConsumed(dispatchBatchState, selected);
    assertBoundaryValue(lease.payload);
    const { workerDispatches, workerFailures } = countWorkerOutcomesInBatch(batch);
    options.onOperatorDispatched?.(batch);
    options.onConductorInbound?.({
      triggers: batch.filter(isTriggerSessionEvent).length,
      sources: uniqueSources(batch, dispatchResult.sourceKey),
    });
    const eventMessage = formatSessionEventsForConductor(batch);
    const replayNotice = lease.replayNotice
      ? `\n\n## 再接続後の復旧（harness）\n\n先行 attempt ${lease.replayNotice.previousAttemptId} の送信結果は${lease.replayNotice.reason === 'reconnectFailed' ? '失敗' : '不明'}です。同じ batch を復旧送信しています。`
      : '';
    const includedResumeNotices = options.skipInitialSend === true &&
      !resumeNoticesPromptCompleted && (options.resumeNotices?.length ?? 0) > 0;
    const resumeNoticeText = includedResumeNotices
      ? formatResumeNoticeInput({
          notices: options.resumeNotices!,
          currentNotices: options.currentResumeNotices,
          importantNotices: options.importantResumeNotices,
          storePath: options.resumeNoticeStorePath,
        })
      : '';
    const inbound = reflectionPending && options.reflection
      ? `${eventMessage}${replayNotice}${resumeNoticeText}\n\n## 振り返り（harness）\n\n${options.reflection.message}`
      : `${eventMessage}${replayNotice}${resumeNoticeText}`;
    const restoreCursorBootstrap = isCursorBootstrapPending();
    const message = restoreCursorBootstrap
      ? `${options.initialPrompt}\n\n## 今回のセッションイベント\n\n${inbound}`
      : inbound;
    let dispatchHadToolCalls = false;
    const sentEvents = selectedEvents; // capture identities, not copies of event payloads
    const eventTypes = selectedEventTypes;
    const sentOperatorTexts = [...dispatchResult.operatorInputTexts];
    const githubUpdateIds = batch.flatMap(event => event.type === 'github.update' ? event.items.map(item => item.id) : []);
    const hadOperatorMessage = eventTypes.includes('operator.message');
    inFlightOnShutdown = () => {
      if (sendTerminal || sendAbandoned) return;
      sendAbandoned = true;
      freezeLateCounts();
      let shutdownError: unknown;
      try { if (reservation) recoveryInbox.release(reservation); } catch (error) { shutdownError = error; }
      try { lifecycle.settleSend(lease, { outcome: 'unknown' }); } catch (error) { shutdownError ??= error; }
      try { options.onWorkerFailuresUnconfirmed?.(lease.attemptId, sentEvents); } catch (error) { shutdownError ??= error; }
      if (hadOperatorMessage) {
        try { options.onDispatchBatchSettled?.({ events: sentEvents, error: new Error('Send outcome is unknown after shutdown.') }); }
        catch (error) { shutdownError ??= error; }
      }
      if (shutdownError !== undefined) throw new Error('Send outcome is unknown after shutdown; cleanup or notification failed.', { cause: shutdownError });
    };
    let attemptReconnect: ConductorRecoveryReconnect | undefined;
    dispatchSend = runEventConductorSend({
      message,
      ...(restoreCursorBootstrap ? { historyInbound: inbound } : {}),
      conductorHandle: options.conductorHandle,
      sendReconnect: withAgentAvailabilityCallbacks({
        ...options.sendReconnect,
        onSendInvocation: (agent) => lifecycle.trackSendInvocation(lease, agent),
      }, (reason, info) => {
        if (!sendAbandoned && info.source === 'automatic') {
          attemptReconnect = { reason, succeeded: info.success };
        }
      }),
      signal: options.shutdownSignal,
      workerDispatches: options.workerDispatches,
      workerFailures: options.workerFailures,
      sendCount,
      turnsAfterResult: (result, sendCalled) => {
        if (hadOperatorMessage && sendCalled) {
          return autonomousTurnsAfterConductorBatch(batch, autonomousTurns);
        }
        return result.status === 'finished' && result.promptCompleted === true
          ? autonomousTurnsAfterConductorBatch(batch, autonomousTurns)
          : autonomousTurns;
      },
      dispatchSource: dispatchResult.sourceKey,
      onNotificationError: noteSendError,
      onLateSendComplete: options.onLateSendComplete,
      onAbandonReady: (freeze) => { freezeLateCounts = freeze; },
      isActive: () => !sendAbandoned,
      beforeSend: () => {
        assertBoundaryValue(lease.payload);
        if (batch.length !== selectedEvents.length || batch.some((event, i) => event !== selectedEvents[i] || event.type !== selectedEventTypes[i])) {
          throw new Error('Selected event identities changed before send.');
        }
        const currentInputs = batch.flatMap(event => event.type === 'operator.message' ? [event.operatorInput ?? event.text] : []);
        const currentIds = batch.flatMap(event => event.type === 'github.update' ? event.items.map(item => item.id) : []);
        if (currentInputs.length !== sentOperatorTexts.length || currentInputs.some((value, i) => value !== sentOperatorTexts[i]) ||
            currentIds.length !== githubUpdateIds.length || currentIds.some((value, i) => value !== githubUpdateIds[i]) ||
            formatSessionEventsForConductor(batch) !== eventMessage) {
          throw new Error('Selected event content changed after preparation.');
        }
        provisionalRemoval?.finish();
        provisionalHeldRemoval?.finish();
        lifecycle.markSendStarted(lease, dispatchResult.sourceKey, batch);
        reflectionPending = false;
      },
      workerOutcomeDispatches: workerDispatches,
      workerOutcomeFailures: workerFailures,
      githubUpdateIds,
      resetOutboundDispatchesThisSend: options.resetOutboundDispatchesThisSend,
      getOutboundDispatchesThisSend: options.getOutboundDispatchesThisSend,
      onSendStarted: options.onSendStarted,
      onOutputPhase: options.onOutputPhase,
      onSendProgress: (info) => {
        dispatchHadToolCalls = true;
        options.onSendProgress?.(info);
      },
      onSendComplete: (info) => {
        sendCount = info.sendCount;
        lastDispatchesThisTurn = info.conductorDispatchesThisTurn;
        reflectionPending = reachedReflectionBoundary(autonomousTurns, info.autonomousTurns);
        autonomousTurns = info.autonomousTurns;
        transitionAtTurnLimit();
        if (turnLimitTransitioned) sendCompletion = info;
        else options.onSendComplete(info);
      },
    }).then(async (result) => {
      if (sendAbandoned) return result;
      if (result.invocation === 'not-invoked') {
        const rejection = holdUnsent(lease.attemptId, lease);
        sendTerminal = true;
        if (!options.operatorCanInspectRecovery) throw rejection;
        return result;
      }
      lifecycle.markBatchInvoked(lease);
      if (includedResumeNotices && result.status === 'finished' && result.promptCompleted === true) {
        resumeNoticesPromptCompleted = true;
      }
      const matchedInterrupt = result.status === 'cancelled' && await lifecycle.matchesInterrupt(lease);
      if (sendAbandoned) return result;
      let payloadInvalid = false;
      try { assertBoundaryValue(lease.payload); } catch { payloadInvalid = true; }
      try {
        cursorBootstrapCoreState = stepConductorCore(cursorBootstrapCoreState, {
          type: 'cursorBootstrap.dispatchResult', status: result.status,
          bootstrapIncluded: restoreCursorBootstrap,
        }).state;
      } catch (error) { noteSendError(error); }
      const settled = settleAttempt({
        lease,
        eventTypes,
        operatorInputTexts: sentOperatorTexts,
        onNotificationError: noteSendError,
        sourceKey: dispatchResult.sourceKey,
        sendCount,
        result,
        workerFailureEvents: sentEvents,
        ...(matchedInterrupt ? { matchedInterrupt: true } : {}),
        ...(reservation ? { reservation } : {}),
        toolCallStarted: dispatchHadToolCalls,
        ...(attemptReconnect ? { automaticReconnect: attemptReconnect } : {}),
      });
      sendTerminal = true;
      if (sendCompletion) {
        try { options.onSendComplete(sendCompletion); } catch (error) { noteSendError(error); }
      }
      const ownedCommitFailure = settled.settlementIssue === 'recovery-commit-failed' &&
        settled.recoveryLocation !== undefined && batchCorrelation !== undefined &&
        lifecycle.inspectNormalBatch(batchCorrelation.batchId, lease.attemptId) !== undefined;
      if (ownedCommitFailure) {
        try { options.onRetainedNormalBatch?.({ batchId: batchCorrelation.batchId, attemptId: lease.attemptId, snapshotLocation: settled.recoveryLocation! }); }
        catch { /* diagnostic observation cannot change recovery eligibility */ }
      }
      if (settled.interrupted) interruptedResults.add(result);
      if (!settled.interrupted && attemptReconnect?.succeeded && batchCorrelation) {
        lifecycle.automaticReconnectSucceeded(batchCorrelation);
        if (lifecycle.normalRecovery()) recoveredResults.add(result);
      }
      if (options.onDispatchBatchSettled && hadOperatorMessage) {
        try { options.onDispatchBatchSettled({ events: sentEvents, result }); }
        catch (error) { noteSendError(error); }
      }
      if (payloadInvalid || sendNotificationError || settled.additionalSettlementIssues?.length ||
          (settled.settlementIssue && !ownedCommitFailure)) {
        throw postSendNotificationFailure(result, sendNotificationError ?? settled.additionalSettlementIssues ?? settled.settlementIssue ?? 'payload invalid after send', settled.recoveryLocation);
      }
      return result;
    });
    } catch {
      inFlightOnShutdown = undefined;
      const rejection = holdUnsent(lease.attemptId, lease);
      if (!options.operatorCanInspectRecovery) throw rejection;
      continue;
    }
    inFlightSend = dispatchSend;
    dispatchBatchState = dispatchBatchStateAfterSend(dispatchResult.sourceKey);
  }

  if (inFlightSend && stopReason !== 'interrupted') {
    lastSendResult = await inFlightSend;
  }

  return {
    stopReason,
    sendCount,
    lastSendResult,
    autonomousTurns,
    lastDispatchesThisTurn,
  };
}

function uniqueSources(batch: SessionEvent[], fallback: string): string[] {
  const sources = [...new Set(batch.map((event) => eventSourceKey(event)))];
  return sources.length > 0 ? sources : [fallback];
}

function withAgentAvailabilityCallbacks(
  options: ConductorSendReconnectOptions,
  onAvailabilityChanged: (
    reason: 'auth' | 'transport',
    info: ConductorReconnectCompleteInfo,
  ) => void,
): ConductorSendReconnectOptions {
  return {
    ...options,
    onAuthReconnectComplete: (info: ConductorReconnectCompleteInfo) => {
      onAvailabilityChanged('auth', info);
      (options.onAuthReconnectComplete ?? options.onReconnectComplete)?.(info);
    },
    onTransportReconnectComplete: (
      info: ConductorReconnectCompleteInfo,
    ) => {
      onAvailabilityChanged('transport', info);
      (options.onTransportReconnectComplete ?? options.onReconnectComplete)?.(
        info,
      );
    },
  };
}

function runEventConductorSend(input: {
  message: string;
  historyInbound?: string;
  conductorHandle: ConductorAgentHandle;
  sendReconnect: ConductorSendReconnectOptions;
  signal: AbortSignal;
  workerDispatches: WorkerDispatchResult[];
  workerFailures: WorkerFailureRecord[];
  sendCount: number;
  turnsAfterResult: (result: ConductorSendResult, sendCalled: boolean) => number;
  dispatchSource?: string;
  githubUpdateIds: string[];
  workerOutcomeDispatches?: number;
  workerOutcomeFailures?: number;
  resetOutboundDispatchesThisSend?: () => void;
  getOutboundDispatchesThisSend?: () => number;
  onSendStarted?: (info: ConductorSendStartedInfo) => void;
  onSendProgress?: (info: ConductorSendProgressInfo) => void;
  onOutputPhase?: (phase: 'thinking' | 'writing') => void;
  onSendComplete: (info: ConductorSendCompleteInfo) => void;
  onLateSendComplete?: (info: ConductorLateSendInfo) => void;
  onAbandonReady: (freezeCounts: () => void) => void;
  beforeSend: () => void;
  isActive: () => boolean;
  onNotificationError: (error: unknown) => void;
}): Promise<ConductorSendResult> {
  const workersBefore = input.workerDispatches.length;
  const failuresBefore = input.workerFailures.length;
  const nextSendCount = input.sendCount + 1;
  let lateCounts = { workerDispatches: input.workerOutcomeDispatches ?? 0, workerFailures: input.workerOutcomeFailures ?? 0 };
  input.onAbandonReady(() => {
    // Freeze counts at abandonment: later sends may mutate these shared arrays.
    let outbound = 0;
    try { outbound = input.getOutboundDispatchesThisSend?.() ?? 0; } catch { /* observation only */ }
    lateCounts = {
      workerDispatches: input.workerOutcomeDispatches ?? Math.max(0, outbound, input.workerDispatches.length - workersBefore),
      workerFailures: input.workerOutcomeFailures ?? Math.max(0, input.workerFailures.length - failuresBefore),
    };
  });

  input.resetOutboundDispatchesThisSend?.();

  input.onSendStarted?.({
    sendCount: nextSendCount,
    dispatchSource: input.dispatchSource,
  });

  input.beforeSend();
  let sendCalled = false;
  return sendConductorWithReconnect(
    input.conductorHandle,
    input.message,
    {
      ...input.sendReconnect,
      signal: input.signal,
      onAgentSendCall: () => { sendCalled = true; },
      history: {
        sendCount: nextSendCount,
        ...(input.dispatchSource ? { dispatchSource: input.dispatchSource } : {}),
      },
      onOutputPhase: input.onOutputPhase && ((phase) => { if (input.isActive()) input.onOutputPhase?.(phase); }),
      onToolCallStarted: (info) => {
        if (!input.isActive()) return;
        input.onSendProgress?.({
          sendCount: nextSendCount,
          runId: info.runId,
          tool: info.tool,
        });
      },
    },
  )
    .catch(() => {
      // Keep sendConductorWithReconnect's public rejection contract. A rejected
      // send has an unknown provider outcome, so this workflow settles it
      // locally without retaining the raw exception or retrying the prompt.
      return { runId: '', status: 'send_rejected' } as ConductorSendResult;
    })
    .then((sendResult) => {
    if (sendResult.invocation === 'not-invoked') return sendResult;
    if (!input.isActive()) {
      // The attempt is already settled unknown. Notify only the observation
      // channel; never call completion/acknowledgement or touch a newer lease.
      try {
        input.onLateSendComplete?.({
          sendCount: nextSendCount, runId: sendResult.runId, status: sendResult.status,
          result: sendResult.result, error: sendResult.error, ...lateCounts,
        });
      } catch { /* Observation after shutdown must not reject the abandoned send. */ }
      return sendResult;
    }
    try {
    const completedDuringSend = input.workerDispatches.length - workersBefore;
    const outboundDispatches = input.getOutboundDispatchesThisSend?.() ?? 0;
    const conductorDispatches = Math.max(completedDuringSend, outboundDispatches);
    const conductorFailures = input.workerFailures.length - failuresBefore;

    input.onSendComplete({
      sendCount: nextSendCount,
      runId: sendResult.runId,
      status: sendResult.status,
      inbound: input.message,
      ...(input.historyInbound !== undefined
        ? { historyInbound: input.historyInbound }
        : {}),
      dispatchSource: input.dispatchSource,
      result: sendResult.result,
      error: sendResult.error,
      usage: sendResult.usage,
      modelId: sendResult.modelId,
      ...(sendResult.estimatedCostUsd != null
        ? { estimatedCostUsd: sendResult.estimatedCostUsd }
        : {}),
      workerDispatches: input.workerOutcomeDispatches ?? conductorDispatches,
      workerFailures: input.workerOutcomeFailures ?? conductorFailures,
      conductorDispatchesThisTurn: conductorDispatches + conductorFailures,
      autonomousTurns: input.turnsAfterResult(sendResult, sendCalled),
      githubUpdateIds: input.githubUpdateIds,
    });
    } catch (error) { input.onNotificationError(error); }

    return sendResult;
  });
}

function postSendNotificationFailure(result: ConductorSendResult, cause: unknown, recoveryLocation?: 'not-installed' | 'installed' | 'indeterminate'): Error {
  const location = recoveryLocation ? ` Recovery snapshot location: ${recoveryLocation}; reconcile the send and any snapshot before resuming.` : '';
  const error = new Error(`Conductor send result was ${result.status}, but payload validation, recovery, or notification failed; stop and inspect before resuming.${location}`, { cause });
  // Preserve the actual result for local reconciliation without logging its payload.
  Object.defineProperty(error, 'sendResult', { value: result });
  if (recoveryLocation) Object.defineProperty(error, 'recoveryLocation', { value: recoveryLocation });
  return error;
}

interface DispatchBatchResult {
  events: ConductorSessionEvent[];
  sourceKey: string;
  operatorInputTexts: string[];
  selectedEvents?: ConductorSessionEvent[];
  selectedEventTypes?: ConductorSessionEvent['type'][];
  selected?: NonNullable<ReturnType<typeof selectDispatchBatch>>;
  reservation?: ConductorRecoveryReservation;
  fromHeldEvents?: boolean;
  recoveryBatchId?: string;
}

async function waitForDispatchBatch(input: {
  eventQueue: SessionEventQueue;
  dispatchBatchState: DispatchBatchState;
  autonomousTurns: number;
  maxTurns: number;
  lifecycle: ConductorDispatchLifecycle<ConductorDispatchPayload>;
  recoveryInbox: ConductorRecoveryInbox;
  operatorCanInspectRecovery: boolean;
  signal: AbortSignal;
  dispatchHoldState: DispatchHoldState;
  onDispatchHoldChanged?: (change: DispatchHoldChange) => void;
  onOperatorQueueChanged?: () => void;
  onRecoveryCapacityBlocked?: () => void;
  onRecoveryTurnBlocked?: (input: { batchId: string; stopped: boolean }) => void;
  shouldBreakForTurnBlocked: () => Promise<boolean>;
  onInvalidReservationSelection: (input: { events: ConductorSessionEvent[]; inputTexts: string[]; fromHeldEvents: boolean }) => void;
  isPermissionPending?: (requestId: string) => boolean;
  canDispatchIdleOperatorMessage: () => boolean;
}): Promise<DispatchBatchResult | 'loop-stopped' | undefined> {
  let capacityNoticeSent = false;
  let turnNoticeBatchId: string | undefined;
  for (;;) {
    if (!input.lifecycle.canDispatch) {
      const queuedReconnects = input.eventQueue
        .snapshot()
        .filter((event) => event.type === 'operator.reconnect');
      if (queuedReconnects.length > 0) {
        if (
          input.eventQueue
            .snapshot()
            .some((event) => event.type === 'operator.message')
        ) {
          input.onOperatorQueueChanged?.();
        }
        return {
          events: queuedReconnects,
          sourceKey: 'operator.reconnect',
          operatorInputTexts: [],
        };
      }

      await waitForDispatchChange(input);
      continue;
    }

    if (input.dispatchHoldState.dispatchHold) {
      bufferDispatchHoldEvents({
        state: input.dispatchHoldState,
        eventQueue: input.eventQueue,
        onChanged: input.onDispatchHoldChanged,
      });
    }

    if (input.isPermissionPending) {
      pruneStalePermissionEvents({
        state: input.dispatchHoldState,
        eventQueue: input.eventQueue,
        isPermissionPending: input.isPermissionPending,
        onChanged: input.onDispatchHoldChanged,
      });
    }

    const selected = selectConductorDispatchBatch({
      queue: input.eventQueue.snapshot(),
      state: input.dispatchBatchState,
      autonomousTurns: input.autonomousTurns,
      maxTurns: input.maxTurns,
      allowIdleOperatorMessages: input.canDispatchIdleOperatorMessage(),
      dispatchHold: input.dispatchHoldState.dispatchHold,
      heldEvents: visibleHeldEvents(input.dispatchHoldState),
    });

    const prepareDispatch = (dispatch: {
      events: ConductorSessionEvent[];
      sourceKey: string;
      selected?: NonNullable<ReturnType<typeof selectDispatchBatch>>;
      fromHeldEvents?: boolean;
      recoveryBatchId?: string;
    }): DispatchBatchResult | undefined => {
      assertBoundaryValue(dispatch.events);
      const selectedEvents = [...dispatch.events];
      const selectedEventTypes = selectedEvents.map(event => event.type);
      const operatorInputTexts = dispatch.events.flatMap((event) =>
        event.type === 'operator.message'
          ? [event.operatorInput ?? event.text]
          : [],
      );
      let reserved: ReturnType<ConductorRecoveryInbox['reserve']>;
      try {
        reserved = input.operatorCanInspectRecovery
          ? input.recoveryInbox.reserve(operatorInputTexts)
          : { ok: true, reservation: undefined };
      } catch (error) {
        try { assertBoundaryValue(dispatch.events); } catch {
          input.onInvalidReservationSelection({ events: selectedEvents, inputTexts: operatorInputTexts, fromHeldEvents: dispatch.fromHeldEvents === true });
          return undefined;
        }
        throw error;
      }
      if (!reserved.ok) {
        if (reserved.reason === 'input_too_large') {
          throw new Error(
            'An operator input reached dispatch without passing the recovery admission limit.',
          );
        }
        if (!capacityNoticeSent) {
          capacityNoticeSent = true;
          input.onRecoveryCapacityBlocked?.();
        }
        return undefined;
      }
      return {
        events: dispatch.events,
        sourceKey: dispatch.sourceKey,
        operatorInputTexts,
        selectedEvents,
        selectedEventTypes,
        ...(dispatch.selected ? { selected: dispatch.selected } : {}),
        ...(reserved.reservation ? { reservation: reserved.reservation } : {}),
        ...(dispatch.fromHeldEvents ? { fromHeldEvents: true } : {}),
        ...(dispatch.recoveryBatchId ? { recoveryBatchId: dispatch.recoveryBatchId } : {}),
      };
    };

    const oldestRecovery = input.lifecycle.normalRecovery();
    const recovery = input.lifecycle.normalRecovery(members => members.every(event =>
      canDispatchConductorSend(event, input.autonomousTurns, input.maxTurns)));
    const turnBlocked = oldestRecovery !== undefined && recovery === undefined;
    if (recovery && (!input.dispatchHoldState.dispatchHold || recovery.holdClass !== 'ordinary')) {
      const dispatch = prepareDispatch({ events: [...recovery.members], sourceKey: recovery.sourceKey, recoveryBatchId: recovery.batchId });
      if (dispatch) return dispatch;
      await waitForDispatchChange(input);
      continue;
    }

    if (selected && selected.batch.events.length > 0) {
      const dispatch = prepareDispatch({
        events: selected.batch.events,
        sourceKey: selected.batch.sourceKey,
        selected,
        ...(selected.fromHeldEvents ? { fromHeldEvents: true } : {}),
      });
      if (dispatch) return dispatch;
      await waitForDispatchChange(input);
      continue;
    }

    if (turnBlocked) {
      // Subscribe before the asynchronous stop check so arrivals during an
      // inbox drain cannot be missed. Re-select if anything changed.
      const cancelWait = new AbortController();
      let changed = false;
      const change = waitForDispatchChange({ ...input, signal: AbortSignal.any([input.signal, cancelWait.signal]) })
        .then(() => { changed = true; return undefined; }, error =>
          cancelWait.signal.aborted && !input.signal.aborted ? undefined : error);
      try {
        const stopped = await input.shouldBreakForTurnBlocked();
        if (input.signal.aborted) throw new DOMException('Conductor dispatch wait aborted', 'AbortError');
        if (changed) continue;
        if (stopped) {
          // The loop stop decision is committed before reporting it.
          input.onRecoveryTurnBlocked?.({ batchId: oldestRecovery.batchId, stopped: true });
          return 'loop-stopped';
        }
        if (turnNoticeBatchId !== oldestRecovery.batchId) {
          turnNoticeBatchId = oldestRecovery.batchId;
          input.onRecoveryTurnBlocked?.({ batchId: oldestRecovery.batchId, stopped: false });
        }
        // The waiting observer may synchronously enqueue another eligible event.
        await Promise.resolve();
        if (changed) continue;
        const error = await change;
        if (error !== undefined) throw error;
      } finally {
        cancelWait.abort();
        await change;
      }
      continue;
    }
    await waitForDispatchChange(input);
  }
}

function waitForDispatchChange(input: {
  eventQueue: SessionEventQueue;
  lifecycle: ConductorDispatchLifecycle<ConductorDispatchPayload>;
  recoveryInbox: ConductorRecoveryInbox;
  signal: AbortSignal;
  onOperatorQueueChanged?: () => void;
}): Promise<void> {
  if (input.signal.aborted) {
    return Promise.reject(
      new DOMException('Conductor dispatch wait aborted', 'AbortError'),
    );
  }

  return new Promise((resolve, reject) => {
    const subscriptions: Array<() => void> = [];
    const queuedOperatorMessages = input.eventQueue
      .snapshot()
      .filter((event) => event.type === 'operator.message').length;
    const cleanup = () => {
      for (const unsubscribe of subscriptions) unsubscribe();
      input.signal.removeEventListener('abort', onAbort);
    };
    const onChange = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Conductor dispatch wait aborted', 'AbortError'));
    };
    const onQueueChanged = () => {
      const nextOperatorMessageCount = input.eventQueue
        .snapshot()
        .filter((event) => event.type === 'operator.message').length;
      if (nextOperatorMessageCount > queuedOperatorMessages) {
        input.onOperatorQueueChanged?.();
      }
      onChange();
    };
    subscriptions.push(
      input.eventQueue.subscribe(onQueueChanged),
      input.lifecycle.subscribe(onChange),
      input.recoveryInbox.subscribe(onChange),
    );
    if (input.signal.aborted) {
      onAbort();
    } else {
      input.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function waitForCursorBootstrapDecision(input: {
  needsDecision: () => boolean;
  lifecycle: ConductorDispatchLifecycle<ConductorDispatchPayload>;
  eventQueue: SessionEventQueue;
  onOperatorQueueChanged?: () => void;
  signal: AbortSignal;
}): Promise<void> {
  while (input.needsDecision()) {
    if (input.signal.aborted) {
      throw new DOMException('Cursor bootstrap decision wait aborted', 'AbortError');
    }

    await new Promise<void>((resolve, reject) => {
      let unsubscribe = () => {};
      let unsubscribeFromEventQueue = () => {};
      let queuedOperatorMessages = input.eventQueue
        .snapshot()
        .filter((event) => event.type === 'operator.message').length;
      if (queuedOperatorMessages > 0) {
        input.onOperatorQueueChanged?.();
      }
      const cleanup = () => {
        unsubscribe();
        unsubscribeFromEventQueue();
        input.signal.removeEventListener('abort', onAbort);
      };
      const finish = () => {
        cleanup();
        resolve();
      };
      const onStatusChanged = () => {
        if (input.needsDecision()) return;
        finish();
      };
      const onQueueChanged = () => {
        const nextOperatorMessageCount = input.eventQueue
          .snapshot()
          .filter((event) => event.type === 'operator.message').length;
        if (nextOperatorMessageCount > queuedOperatorMessages) {
          input.onOperatorQueueChanged?.();
        }
        queuedOperatorMessages = nextOperatorMessageCount;
      };
      const onAbort = () => {
        cleanup();
        reject(
          new DOMException(
            'Cursor bootstrap decision wait aborted',
            'AbortError',
          ),
        );
      };

      unsubscribe = input.lifecycle.subscribe(onStatusChanged);
      unsubscribeFromEventQueue = input.eventQueue.subscribe(onQueueChanged);
      if (input.signal.aborted) {
        onAbort();
      } else {
        input.signal.addEventListener('abort', onAbort, { once: true });
        onStatusChanged();
      }
    });
  }
}

function canDispatchIdleOperatorMessage(input: {
  eventQueue: SessionEventQueue;
  dispatchHoldState: DispatchHoldState;
  workerSession: WorkerSession;
  dispatchBatchState: DispatchBatchState;
  autonomousTurns: number;
  maxTurns: number;
}): boolean {
  return allowIdleOperatorMessages({
    queue: input.eventQueue.snapshot(),
    dispatchHold: input.dispatchHoldState.dispatchHold,
    heldEvents: visibleHeldEvents(input.dispatchHoldState),
    dispatchBatchState: input.dispatchBatchState,
    autonomousTurns: input.autonomousTurns,
    maxTurns: input.maxTurns,
    runningWorkers: input.workerSession.runtime.runningCount,
  });
}

/** `/reconnect` は conductor へ送らず、直近 send 完了後に agent だけ差し替える。 */
async function runOperatorReconnect(
  options: ConductorSessionDriverOptions,
): Promise<boolean> {
  try {
    await reconnectConductorAgent(options.conductorHandle, {
      conductorAgentFactory: options.sendReconnect.conductorAgentFactory,
      conductorOptions: options.sendReconnect.conductorOptions,
      signal: options.shutdownSignal,
      onReconnectAttempt:
        options.sendReconnect.onTransportReconnectAttempt ??
        options.sendReconnect.onReconnectAttempt,
      onReconnectComplete:
        options.sendReconnect.onTransportReconnectComplete ??
        options.sendReconnect.onReconnectComplete,
      onReconnectNotificationError: options.sendReconnect.onReconnectNotificationError,
    });
    return true;
  } catch {
    // Reconnect failures are observable through the callback above. Keep the
    // session alive so the operator can retry or submit another message.
    return false;
  }
}

function notifyHeldDispatchProgress(input: {
  dispatchHoldState: DispatchHoldState;
  onDispatchHoldChanged?: (change: DispatchHoldChange) => void;
}): void {
  input.onDispatchHoldChanged?.({
    status: 'updated',
    hold: input.dispatchHoldState.dispatchHold,
    heldEventCount: visibleHeldEvents(input.dispatchHoldState).length,
  });
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error as { name: string }).name === 'AbortError')
  );
}

async function awaitWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<{ value?: T; aborted: boolean }> {
  if (signal.aborted) {
    return { aborted: true };
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      resolve({ aborted: true });
    };

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve({ value, aborted: false });
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}
