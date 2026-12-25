import { randomUUID } from 'node:crypto';
import { setTimeout as scheduleTimeout, clearTimeout as cancelTimeout } from 'node:timers';
import { extractAcpToolName } from '../acp/extract-acp-tool-name.js';
import { AcpSessionConfigOptionError } from '../acp/acp-client.js';
import { AcpBridgeCleanupError } from '../acp/acp-bridge.js';
import { JsonRpcResponseError } from '../acp/json-rpc-peer.js';
import type { SpawnAcpProcessOptions } from '../acp/acp-process.js';
import {
  attachWorker,
  buildWorkerAttachPrompt,
  runAttachedWorkerPrompt,
  type AttachedWorker,
  type AttachWorkerOptions,
} from '../dispatch/attach-worker.js';
import {
  cancelWorkerAcpPrompt,
  closeWorkerAcpSession,
  WorkerAcpCleanupError,
  type WorkerAcpSession,
  isUnrecoverableAcpSessionHistoryError,
  type ConnectWorkerAcpFn,
  type WorkerSessionRecovery,
} from '../dispatch/worker-acp-session.js';
import type { WorkerPromptSource } from '../dispatch/worker-dispatch.js';
import type { ResolvedProfileMaterial } from '../profile/types.js';
import { deny } from '../permission/permission-broker.js';
import { parsePermissionRequest } from '../permission/permission-request.js';
import { ConductorInbox } from './conductor-inbox.js';
import type {
  SendWorkerMessageOptions,
  SendWorkerMessageResult,
} from './send-worker-message.js';
import type {
  WorkerPromptTelemetry,
  WorkerAcpUpdateTelemetry,
  WorkerSessionRecoveredNotification,
  WorkerSessionAttachedNotification,
  WorkerSessionRestartedNotification,
  WorkerStateTelemetry,
  WorkerStartedInfo,
  WorkerStartParams,
} from './types.js';
import { summarizeWorkspacePath } from '../profile/resolve-worker-workspace.js';
import type {
  WorkerStatusDetail,
  WorkerStatusSummary,
  WorkerHarnessState,
} from './worker-status.js';

export interface WorkerRuntimeOptions {
  inbox: ConductorInbox;
  /** Session admission barrier; does not cancel or track running prompts. */
  isClosing?: () => boolean;
  /** harness 表示で workspace パスを repo 相対に要約する際の基準。 */
  repoRoot?: string;
  userInstructions?: ResolvedProfileMaterial;
  connectAcp?: ConnectWorkerAcpFn;
  spawn?: SpawnAcpProcessOptions;
  /** integration の共有 bridge 注入時は false。 */
  ownsWorkerAcpConnections?: boolean;
  onPromptTelemetry?: (event: WorkerPromptTelemetry) => void;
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
  onAcpUpdate?: (event: WorkerAcpUpdateTelemetry) => void;
  onWorkerState?: (event: WorkerStateTelemetry) => void;
}

interface ActiveWorkerRound {
  readonly source: WorkerPromptSource;
  readonly done: Promise<void>;
  finish(): void;
  promptPending: boolean;
  settled: boolean;
}

interface ClosingTarget {
  resident: ResidentWorker;
  round: ActiveWorkerRound;
}

export interface WorkerClosingSummary {
  targeted: number;
  confirmed: number;
  unconfirmed: number;
  timedOut: boolean;
  initializationConfirmed: boolean;
}

const STOP_WORKER_PROMPT = '新しい業務を開始せず、現在の状態と未完了事項を報告して終了してください。';

interface ResidentWorker {
  activeRound?: ActiveWorkerRound;
  workerId: string;
  started: WorkerStartedInfo;
  attached: AttachedWorker;
  state: 'idle' | 'processing';
  queue: string[];
  /** Lazy attach init stays active when conductor preempts its queued instruction. */
  lazyInitInFlight: boolean;
  /** `session/cancel` 応答待ちの新指示。 */
  preemptInstruction?: string;
  cancelInFlight: boolean;
  /** resumed thread からの新 session 切替は worker ごとに一度だけ。 */
  sessionRecoveryAttempted: boolean;
  /** bootstrap 完了後に通知・永続化する復旧情報。 */
  pendingSessionRecovery?: WorkerSessionRecovery;
  /** true の間は未初期化 session を通常指示へ使わない。 */
  sessionRecoveryInProgress: boolean;
  /** 復旧中は閉じた thread への cancel を避け、bootstrap を完了させる。 */
  sessionRecoveryPhase?: 'preparing' | 'bootstrap';
}

interface AttachingWorker {
  workerId: string;
  name: string;
  kind: string;
  queue: string[];
  /** attach/init 中の preempt は init を止めず、待機 instruction を置き換える。 */
  preemptInstruction?: string;
}

interface FailedWorker {
  workerId: string;
  name: string;
  kind: string;
  failureStage: 'attach' | 'init' | 'restart';
  error: string;
  /** Current session eligible for strict restart, never a historical generation. */
  sessionId?: string;
  /** Session involved in the failure; may be an uncommitted replacement. */
  failureSessionId?: string;
  /** A process whose shutdown failed; retry its close before spawning another. */
  cleanupSession?: WorkerAcpSession;
}

function failedAcpSessionId(error: unknown): string | undefined {
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    if (
      current instanceof AcpSessionConfigOptionError &&
      current.acpSessionId
    ) {
      return current.acpSessionId;
    }
    if (current instanceof AggregateError) {
      pending.push(...current.errors);
    }
    if (current instanceof Error && current.cause !== undefined) {
      pending.push(current.cause);
    }
  }
  return undefined;
}

class InterruptedInstructionAfterHandoffError extends Error {
  constructor(message: string, readonly report: string, options: ErrorOptions) {
    super(message, options);
  }
}

export class WorkerRuntime {
  private readonly configuredWorkers = new Map<string, WorkerStartedInfo>();
  private readonly processing = new Map<string, WorkerStartedInfo>();
  private readonly residents = new Map<string, ResidentWorker>();
  private readonly attaching = new Map<string, AttachingWorker>();
  private readonly sleeping = new Map<string, WorkerStartedInfo>();
  private readonly failedWorkers = new Map<string, FailedWorker>();
  private readonly recreating = new Map<string, AttachedWorker | undefined>();
  private readonly restarting = new Map<string, AttachedWorker | undefined>();
  private readonly handoffPending = new Set<string>();
  private readonly recreationRequired = new Set<string>();
  private readonly handoffReports = new Map<string, { sessionId: string; report: string }>();
  private readonly handoffTokens = new Map<string, { sessionId: string; token: string }>();
  private readonly confirmingHandoffs = new Set<string>();
  private readonly idleResolvers = new Set<() => void>();
  private readonly closingSessions = new WeakMap<WorkerAcpSession, Promise<void>>();
  private readonly clearPermissionFallbacks = new WeakMap<WorkerAcpSession, () => void>();
  private readonly closedSessions = new WeakSet<WorkerAcpSession>();
  private readonly unconfirmedSessionCloses = new Set<WorkerAcpSession>();
  private attachInFlight = 0;
  private acpTransitionsInFlight = 0;
  private acpCleanupUnconfirmed = false;
  private forceShutdownRequested = false;
  private closing: { deadline: number; targets: ClosingTarget[]; recoveryUnconfirmed: number; expired: boolean; work?: Promise<WorkerClosingSummary> } | undefined;

  constructor(private readonly options: WorkerRuntimeOptions) {}

  private isClosing(): boolean {
    return this.closing !== undefined || this.options.isClosing?.() === true;
  }

  /** Synchronous admission change and snapshot. Does not cancel or send. */
  beginClosing(deadline: number): void {
    if (this.closing) return;
    const targets: ClosingTarget[] = [];
    let recoveryUnconfirmed = 0;
    for (const resident of this.residents.values()) {
      const round = resident.activeRound;
      if (!round || round.source !== 'conductor' || !round.promptPending) continue;
      if (resident.sessionRecoveryInProgress || resident.sessionRecoveryPhase) recoveryUnconfirmed++;
      else targets.push({ resident, round });
    }
    this.closing = { deadline, targets, recoveryUnconfirmed, expired: false };
  }

  /** Starts parallel cancellation/stop prompts after the conductor lease settles. */
  startClosingWork(): Promise<WorkerClosingSummary> {
    const closing = this.closing;
    if (!closing) throw new Error('Worker closing has not started.');
    if (closing.work) return closing.work;
    const beforeDeadline = () => !closing.expired && performance.now() < closing.deadline;
    const stop = async ({ resident, round }: ClosingTarget): Promise<boolean> => {
      if (!beforeDeadline()) return false;
      try {
        if (!round.settled && !resident.cancelInFlight) {
          resident.cancelInFlight = true;
          cancelWorkerAcpPrompt(resident.attached.session);
        }
        await round.done;
        if (!beforeDeadline()) return false;
        const result = await this.runAttachedPrompt(resident, STOP_WORKER_PROMPT, undefined, true);
        return beforeDeadline() && result.promptResult.stopReason === 'end_turn';
      } catch { return false; }
    };
    closing.work = (async () => {
      const outcomes = closing.targets.map(() => false);
      const stopResults = closing.targets.map((target, index) => stop(target).then(confirmed => {
        if (beforeDeadline()) outcomes[index] = confirmed;
        return confirmed;
      }));
      let initializationConfirmed = false;
      const idle = this.waitForIdle().then(() => {
        if (beforeDeadline()) initializationConfirmed = true;
      });
      const work = Promise.all([Promise.all(stopResults), idle]);
      const remaining = Math.max(0, closing.deadline - performance.now());
      let timer: ReturnType<typeof scheduleTimeout> | undefined;
      const outcome = await Promise.race([
        work.then(([results]) => results),
        new Promise<undefined>(resolve => { timer = scheduleTimeout(() => resolve(undefined), remaining); }),
      ]);
      if (timer) cancelTimeout(timer);
      const timedOut = outcome === undefined || performance.now() >= closing.deadline;
      if (timedOut) closing.expired = true;
      const confirmed = outcomes.filter(Boolean).length;
      return {
        targeted: closing.targets.length + closing.recoveryUnconfirmed,
        confirmed,
        unconfirmed: closing.targets.length - confirmed + closing.recoveryUnconfirmed,
        timedOut,
        initializationConfirmed,
      };
    })();
    return closing.work;
  }

  /** 進行中の prompt / permission 待ち数 + attach 中（conductor ループ用）。 */
  get runningCount(): number {
    // A permission request can arrive just after an ACP prompt reports idle.
    // Keep the session alive until the inbox has either dispatched or fulfilled
    // that request, so the stop gate cannot miss the permission event.
    return (
      this.processing.size +
      this.attachInFlight +
      this.options.inbox.pendingPermissionCount
    );
  }

  /** attach 済み worker 数。 */
  get attachedCount(): number {
    return this.residents.size;
  }

  /** ACP attach 中（init prompt 前の接続フェーズ）の worker 数。 */
  get attachInFlightCount(): number {
    return this.attachInFlight;
  }

  listAttached(): AttachedWorker[] {
    return [...this.residents.values()].map((resident) => resident.attached);
  }

  /**
   * `/close` の resume snapshot に使える attach 済み worker 一覧。
   * 復旧 bootstrap が終わる前の置換 session は、次回 resume できないため除外する。
   */
  listAttachedForResume(): AttachedWorker[] {
    return [...this.residents.values()]
      .filter((resident) => !resident.sessionRecoveryInProgress)
      .map((resident) => resident.attached);
  }

  getAttached(name: string): AttachedWorker | undefined {
    return this.residents.get(name)?.attached;
  }

  /** Select only the runtime's current resident or its explicit recreate candidate. */
  getPermissionInputTarget(workerId: string): { workerId: string; session: WorkerAcpSession } | undefined {
    if (this.forceShutdownRequested) return undefined;
    for (const [name, started] of this.configuredWorkers) {
      if (started.workerId !== workerId) continue;
      if (this.restarting.has(name)) return undefined;
      // While recreating, never fall back to the old resident. The candidate is
      // published only after attach has established its session and bridge.
      const attached = this.recreating.has(name)
        ? this.recreating.get(name)
        : this.failedWorkers.has(name) ? undefined : this.residents.get(name)?.attached;
      if (!attached) return undefined;
      const session = attached.session;
      if (this.closingSessions.has(session) || this.closedSessions.has(session)) return undefined;
      return { workerId, session };
    }
    return undefined;
  }

  listRunning(): WorkerStartedInfo[] {
    return [...this.processing.values()];
  }

  /** profile に登録された全 worker の harness 状態一覧。 */
  listWorkerStatuses(): WorkerStatusSummary[] {
    return [...this.configuredWorkers.keys()].map((name) =>
      this.summarizeWorkerStatus(name),
    );
  }

  /** worker UUID から kind（なければ name）を返す。 */
  resolveWorkerLabel(workerId: string): string | undefined {
    for (const started of this.configuredWorkers.values()) {
      if (started.workerId === workerId) {
        return started.kind;
      }
    }

    for (const resident of this.residents.values()) {
      if (resident.workerId === workerId) {
        return resident.started.kind;
      }
    }

    for (const attaching of this.attaching.values()) {
      if (attaching.workerId === workerId) {
        return attaching.kind;
      }
    }

    for (const failed of this.failedWorkers.values()) {
      if (failed.workerId === workerId) {
        return failed.kind;
      }
    }

    for (const started of this.processing.values()) {
      if (started.workerId === workerId) {
        return started.kind;
      }
    }

    return undefined;
  }

  /** Shared bridges and unfinished attach/close cannot establish an owned close receipt. */
  closingConnectionsConfirmable(): boolean {
    if (this.attachInFlight > 0 || this.acpTransitionsInFlight > 0 || this.acpCleanupUnconfirmed) return false;
    const sessions = [
      ...[...this.residents.values()].map(resident => resident.attached.session),
      ...[...this.restarting.values()].flatMap(candidate => candidate ? [candidate.session] : []),
      ...[...this.recreating.values()].flatMap(candidate => candidate ? [candidate.session] : []),
      ...[...this.failedWorkers.values()].flatMap(failed => failed.cleanupSession ? [failed.cleanupSession] : []),
    ];
    return sessions.every(session => session.ownsBridge);
  }

  /** Undelivered instructions by owner, without instruction bodies. */
  pendingInstructionCounts(): { resident: number; attaching: number } {
    return {
      resident: [...this.residents.values()].reduce((n, r) => n + r.queue.length + (r.preemptInstruction ? 1 : 0), 0),
      attaching: [...this.attaching.values()].reduce((n, a) => n + a.queue.length + (a.preemptInstruction ? 1 : 0), 0),
    };
  }

  getWorkerStatus(name: string): WorkerStatusDetail | undefined {
    const started = this.configuredWorkers.get(name);
    if (!started) {
      return undefined;
    }

    const summary = this.summarizeWorkerStatus(name);
    const resident = this.residents.get(name);
    if (!resident) {
      const attaching = this.attaching.get(name);
      return {
        ...summary,
        workerId: started.workerId,
        queuePreview:
          attaching?.queue.map((instruction) =>
            summarizeInstruction(instruction),
          ) ?? [],
        preemptPending: attaching?.preemptInstruction !== undefined,
        cancelInFlight: false,
      };
    }

    return {
      ...summary,
      workerId: resident.workerId,
      queuePreview: resident.queue.map((instruction) => summarizeInstruction(instruction)),
      preemptPending: resident.preemptInstruction !== undefined,
      cancelInFlight: resident.cancelInFlight,
    };
  }

  start(params: WorkerStartParams, options?: { lazy?: boolean }): string {
    if (this.isClosing()) throw new Error('Worker start is unavailable during shutdown.');
    if (this.configuredWorkers.has(params.name)) {
      throw new Error(`Worker "${params.name}" is already registered`);
    }
    const workerId = randomUUID();
    const started: WorkerStartedInfo = { workerId, ...params };
    this.configuredWorkers.set(params.name, started);
    if (params.recreateRequired) {
      this.recreationRequired.add(params.name);
      this.sleeping.set(params.name, started);
      this.emitWorkerState(workerId, params.name, params.kind, 'sleeping');
      return workerId;
    }
    if (params.handoffPending) this.handoffPending.add(params.name);
    if (options?.lazy && !params.handoffPending) {
      this.sleeping.set(params.name, started);
      this.emitWorkerState(workerId, params.name, params.kind, 'sleeping');
    } else {
      void this.attachAndInit(started);
    }
    return workerId;
  }

  /** 常駐 worker へ user メッセージ（ACP `session/prompt`）を送る。busy 時はキュー、preempt 時は割り込み。 */
  sendWorkerMessage(
    name: string,
    instruction: string,
    options?: SendWorkerMessageOptions,
  ): SendWorkerMessageResult {
    if (this.isClosing()) {
      return { status: 'error', worker: name, message: 'Worker instructions are unavailable during shutdown.' };
    }
    if (this.recreationRequired.has(name)) {
      return { status: 'error', worker: name, message: `Worker "${name}" must be recreated before receiving instructions.` };
    }
    if (this.recreating.has(name)) {
      return { status: 'error', worker: name, message: `Worker "${name}" is being recreated; retry after it finishes.` };
    }
    if (this.restarting.has(name)) {
      return { status: 'error', worker: name, message: `Worker "${name}" is being restarted; retry after it finishes.` };
    }
    if (this.handoffPending.has(name)) {
      return { status: 'error', worker: name, message: `Worker "${name}" is waiting for handoff confirmation. Inspect the interrupted work before confirming.` };
    }
    if (this.forceShutdownRequested) {
      return {
        status: 'error',
        worker: name,
        message: 'Worker runtime has been shut down',
      };
    }

    const text = instruction.trim();
    if (!text) {
      return {
        status: 'error',
        worker: name,
        message: 'instruction must not be empty',
      };
    }

    const failed = this.failedWorkers.get(name);
    if (failed) {
      return {
        status: 'error',
        worker: name,
        message:
          failed.failureStage === 'init'
            ? `Worker "${name}" failed to initialize: ${failed.error}`
            : failed.failureStage === 'restart'
              ? `Worker "${name}" failed to restart: ${failed.error}`
              : `Worker "${name}" failed to attach: ${failed.error}`,
      };
    }

    const resident = this.residents.get(name);
    if (!resident) {
      const started = this.sleeping.get(name);
      if (started) {
        this.sleeping.delete(name);
        void this.attachAndInit(started, text);
        return { status: 'sent', worker: name };
      }

      const attaching = this.attaching.get(name);
      if (attaching) {
        if (options?.preempt) {
          attaching.queue.length = 0;
          attaching.preemptInstruction = text;
          return { status: 'queued', worker: name, position: 1 };
        }
        attaching.queue.push(text);
        return {
          status: 'queued',
          worker: name,
          position: attaching.queue.length,
        };
      }

      const known = this.configuredWorkers.has(name);
      return {
        status: 'error',
        worker: name,
        message: known
          ? `Worker "${name}" is not available`
          : `Worker "${name}" is not registered`,
      };
    }

    if (resident.state === 'processing') {
      if (options?.preempt) {
        resident.queue.length = 0;
        resident.preemptInstruction = text;
        if (resident.lazyInitInFlight) {
          return { status: 'queued', worker: name, position: 1 };
        }
        if (!resident.cancelInFlight) {
          resident.cancelInFlight = true;
          if (
            resident.sessionRecoveryPhase !== 'preparing' &&
            resident.sessionRecoveryPhase !== 'bootstrap'
          ) {
            cancelWorkerAcpPrompt(resident.attached.session);
          }
        }
        return { status: 'preempted', worker: name };
      }

      resident.queue.push(text);
      return {
        status: 'queued',
        worker: name,
        position: resident.queue.length,
      };
    }

    // Mark processing synchronously so harness stop checks (runningCount) see
    // in-flight conductor dispatches before the async executeRound runs.
    resident.state = 'processing';
    resident.cancelInFlight = false;
    this.processing.set(resident.workerId, resident.started);
    void this.executeRound(resident, text, 'conductor');
    return { status: 'sent', worker: name };
  }

  inspectWorkerHandoff(name: string): { report: string; token: string } {
    const entry = this.handoffReports.get(name);
    const currentId = this.residents.get(name)?.attached.session.sessionId;
    if (this.forceShutdownRequested || this.confirmingHandoffs.has(name) || !this.handoffPending.has(name) ||
        !entry || entry.sessionId !== currentId || this.recreating.has(name) || this.restarting.has(name)) {
      throw new Error(`Worker "${name}" has not completed its handoff report. Wait for the report before inspecting.`);
    }
    const token = randomUUID();
    this.handoffTokens.set(name, { sessionId: entry.sessionId, token });
    return { report: entry.report, token };
  }

  async confirmWorkerHandoff(name: string, token: string): Promise<void> {
    if (!this.handoffPending.has(name)) {
      throw new Error(`Worker "${name}" has no handoff awaiting confirmation.`);
    }
    const entry = this.handoffReports.get(name);
    const currentId = this.residents.get(name)?.attached.session.sessionId;
    if (this.forceShutdownRequested || this.confirmingHandoffs.has(name) || this.recreating.has(name) || this.restarting.has(name) ||
        !entry || entry.sessionId !== currentId) {
      throw new Error(`Worker "${name}" has not completed its handoff report. Wait for the report before confirming.`);
    }
    const issued = this.handoffTokens.get(name);
    if (!token || issued?.token !== token || issued.sessionId !== entry.sessionId) {
      throw new Error(`Inspect the handoff report for worker "${name}" and provide its confirmation token.`);
    }
    this.confirmingHandoffs.add(name);
    this.handoffTokens.delete(name);
    try {
      await this.options.onWorkerHandoffConfirmed?.(name, entry.sessionId);
      this.handoffPending.delete(name);
      this.handoffReports.delete(name);
    } finally {
      this.confirmingHandoffs.delete(name);
    }
  }

  async waitForIdle(): Promise<void> {
    const promptsIdle = this.processing.size === 0 && this.attachInFlight === 0;
    const promptIdle = promptsIdle
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          this.idleResolvers.add(resolve);
        });
    await Promise.all([promptIdle, this.options.inbox.waitForPermissionsIdle()]);
  }

  /** 進行中の全 resident prompt を `session/cancel` する（明示 exit 用）。 */
  cancelAllActivePrompts(): void {
    for (const candidate of this.recreating.values()) {
      if (candidate) cancelWorkerAcpPrompt(candidate.session);
    }
    for (const candidate of this.restarting.values()) {
      if (candidate) cancelWorkerAcpPrompt(candidate.session);
    }
    for (const resident of this.residents.values()) {
      if (resident.state === 'processing' && !resident.cancelInFlight) {
        resident.cancelInFlight = true;
        cancelWorkerAcpPrompt(resident.attached.session);
      }
    }
  }

  /** ensemble 終了時に全 resident の ACP 接続を閉じる。 */
  async shutdown(options?: { force?: boolean }): Promise<void> {
    if (options?.force) {
      this.forceShutdownRequested = true;
      this.sleeping.clear();
      this.attaching.clear();
      for (const resident of this.residents.values()) {
        resident.queue.length = 0;
        resident.preemptInstruction = undefined;
      }
      this.cancelAllActivePrompts();
      const pendingAcpTransition = this.acpTransitionsInFlight > 0 || this.recreating.size > 0 || this.restarting.size > 0;
      const residents = [...this.residents.values()];
      const closes = Promise.allSettled(
        [
          ...residents.map((resident) => this.closeTrackedAcpSession(resident.attached.session)),
          ...[...this.recreating.values()].filter((candidate): candidate is AttachedWorker => candidate !== undefined)
            .map((candidate) => this.closeTrackedAcpSession(candidate.session)),
          ...[...this.restarting.values()].filter((candidate): candidate is AttachedWorker => candidate !== undefined)
            .map((candidate) => this.closeTrackedAcpSession(candidate.session)),
          ...[...this.failedWorkers.values()]
            .map((failed) => failed.cleanupSession)
            .filter((session): session is WorkerAcpSession => session !== undefined)
            .map((session) => this.closeTrackedAcpSession(session)),
        ],
      );
      let timeout: number | NodeJS.Timeout | undefined;
      const results = pendingAcpTransition ? undefined : await Promise.race([
        closes,
        new Promise<undefined>((resolve) => { timeout = scheduleTimeout(resolve, 1_000); }),
      ]);
      if (timeout) cancelTimeout(timeout);
      const failures = (results ?? []).filter((result) => result.status === 'rejected').map((failure) => failure.reason);
      if (pendingAcpTransition || !results || this.acpCleanupUnconfirmed || this.unconfirmedSessionCloses.size > 0) {
        failures.push(new Error('Worker ACP shutdown could not be confirmed; restart the owning process before resuming.'));
      }
      if (failures.length) throw new AggregateError(failures, 'Worker ACP shutdown failed');
      this.residents.clear();
      this.resolveIdleWaiters();
      return;
    }

    await this.waitForIdle();
    const results = await Promise.allSettled([
      ...[...this.residents.values()].map((resident) => this.closeTrackedAcpSession(resident.attached.session)),
      ...[...this.failedWorkers.values()]
        .map((failed) => failed.cleanupSession)
        .filter((session): session is WorkerAcpSession => session !== undefined)
        .map((session) => this.closeTrackedAcpSession(session)),
    ]);
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length || this.acpCleanupUnconfirmed || this.unconfirmedSessionCloses.size > 0) {
      throw new AggregateError(failures.map((failure) => failure.reason), 'Worker ACP shutdown could not be confirmed; restart the owning process before resuming.');
    }
    this.residents.clear();
  }

  private async closeTrackedAcpSession(session: WorkerAcpSession): Promise<void> {
    if (this.closedSessions.has(session)) return;
    const existing = this.closingSessions.get(session);
    if (existing) return existing;
    this.clearPermissionFallbacks.get(session)?.();
    this.clearPermissionFallbacks.delete(session);
    this.acpTransitionsInFlight++;
    const close = closeWorkerAcpSession(session)
      .then(() => {
        this.closedSessions.add(session);
        this.unconfirmedSessionCloses.delete(session);
      })
      .catch((error) => {
        this.unconfirmedSessionCloses.add(session);
        throw error;
      })
      .finally(() => {
        this.acpTransitionsInFlight--;
        this.closingSessions.delete(session);
        this.resolveIdleIfReady();
      });
    this.closingSessions.set(session, close);
    return close;
  }

  /** Restart an idle or failed worker by loading its existing ACP session ID. */
  async restartWorker(
    name: string,
    expectedCurrentSessionId?: string,
  ): Promise<string> {
    const started = this.configuredWorkers.get(name);
    if (!started) throw new Error(`Worker "${name}" is not registered.`);
    if (
      this.forceShutdownRequested || this.isClosing() ||
      this.restarting.has(name) ||
      this.recreating.has(name) ||
      this.confirmingHandoffs.has(name) ||
      this.attaching.has(name) ||
      this.sleeping.has(name)
    ) {
      throw new Error(`Worker "${name}" is busy, not attached, or shutting down.`);
    }
    if (this.options.ownsWorkerAcpConnections === false) {
      throw new Error(`Worker "${name}" does not own its ACP connection, so its process cannot be restarted safely.`);
    }
    if (this.acpCleanupUnconfirmed) {
      throw new Error(`Worker "${name}" cannot be restarted because an earlier ACP process cleanup could not be confirmed.`);
    }

    const previous = this.residents.get(name);
    const failed = this.failedWorkers.get(name);
    if (this.processing.has(previous?.workerId ?? '') || (previous && !failed && (
      previous.state !== 'idle' ||
      previous.queue.length > 0 ||
      previous.preemptInstruction !== undefined ||
      previous.lazyInitInFlight
    ))) {
      throw new Error(`Worker "${name}" is processing or has queued work; restart is only available while idle or failed.`);
    }
    if (!previous && !failed) {
      throw new Error(`Worker "${name}" is not idle or failed and cannot be restarted.`);
    }

    const sessionId =
      failed?.sessionId ??
      previous?.attached.session.sessionId ??
      started.resumeAcpSessionId;
    if (!sessionId?.trim()) {
      throw new Error(
        `Worker "${name}" has no confirmed ACP session ID. restart_worker cannot guess one, and recreate_worker also requires a saved prior ID to record the history boundary. Inspect the saved state before choosing another recovery path.`,
      );
    }
    if (
      expectedCurrentSessionId !== undefined &&
      sessionId !== expectedCurrentSessionId
    ) {
      throw new Error(
        `Worker "${name}" runtime session ID does not match the SessionResumeStore current ID. Refusing to load either ID; inspect the saved and in-memory state before retrying.`,
      );
    }

    this.restarting.set(name, undefined);
    this.attachInFlight++;
    this.handoffTokens.delete(name);
    this.emitWorkerState(started.workerId, name, started.kind, 'attaching');
    let candidate: AttachedWorker | undefined;
    let previousClosed = false;
    try {
      // Drain completed rounds before the same ID is reinstalled. This prevents
      // a queued completion from the old bridge from racing the durable update.
      await this.options.inbox.drain();
      if (this.forceShutdownRequested || this.isClosing()) throw new Error('Shutdown interrupted worker restart.');

      const cleanupSession = previous?.attached.session ?? failed?.cleanupSession;
      if (cleanupSession) {
        await this.closeTrackedAcpSession(cleanupSession);
        previousClosed = true;
        this.residents.delete(name);
      }
      if (failed) failed.cleanupSession = undefined;
      if (this.forceShutdownRequested || this.isClosing()) throw new Error('Shutdown interrupted worker restart.');

      candidate = await this.attachStartedWorker(started, false, sessionId);
      this.restarting.set(name, candidate);
      if (candidate.session.sessionId !== sessionId) {
        throw new Error(`Worker "${name}" returned an unexpected ACP session ID during strict restart.`);
      }
      if (this.forceShutdownRequested || this.isClosing()) throw new Error('Shutdown interrupted worker restart.');

      await this.options.onWorkerSessionRestarted?.({
        workerId: started.workerId,
        name,
        kind: started.kind,
        acpSessionId: sessionId,
        acpCwd: candidate.session.acpCwd,
      });
      if (this.forceShutdownRequested || this.isClosing()) {
        throw new Error('Worker restart was saved during shutdown; resume from the saved session.');
      }

      const resident: ResidentWorker = {
        workerId: started.workerId,
        started,
        attached: candidate,
        state: 'idle',
        queue: [],
        lazyInitInFlight: false,
        cancelInFlight: false,
        sessionRecoveryAttempted: true,
        sessionRecoveryInProgress: false,
      };
      this.residents.set(name, resident);
      this.failedWorkers.delete(name);
      this.sleeping.delete(name);
      this.emitWorkerState(started.workerId, name, started.kind, 'idle');
      return sessionId;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.failedWorkers.set(name, {
        workerId: started.workerId,
        name,
        kind: started.kind,
        failureStage: 'restart',
        error: detail,
        sessionId,
        failureSessionId: candidate?.session.sessionId ?? sessionId,
        ...(!previousClosed && (previous?.attached.session ?? failed?.cleanupSession)
          ? { cleanupSession: previous?.attached.session ?? failed?.cleanupSession }
          : {}),
      });
      this.emitWorkerState(started.workerId, name, started.kind, 'failed');
      this.options.inbox.publishWorkerFailed(started, error, {
        scope: 'worker',
        failureStage: 'restart',
        acpSessionId: candidate?.session.sessionId ?? sessionId,
        restartSessionId: sessionId,
      });
      await this.options.inbox.drain();
      if (candidate) {
        try {
          await this.closeTrackedAcpSession(candidate.session);
        } catch (cleanupError) {
          this.failedWorkers.get(name)!.cleanupSession = candidate.session;
          throw new AggregateError(
            [error, cleanupError],
            `Worker "${name}" restart failed and the new ACP process could not be confirmed stopped. Restart the owning process before retrying.`,
          );
        }
      }
      if (previous && !previousClosed) this.residents.set(name, previous);
      if (this.acpCleanupUnconfirmed) {
        throw new Error(
          `Worker "${name}" restart failed and ACP process cleanup could not be confirmed. The saved session ID was retained; restart the owning process before resuming.`,
          { cause: error },
        );
      }
      throw new Error(
        `Worker "${name}" could not be restarted with saved session "${sessionId}". The saved ID and worker connection settings were kept; retry restart_worker. If history may be discarded, use recreate_worker to start a new session. Cause: ${detail}`,
        { cause: error },
      );
    } finally {
      this.restarting.delete(name);
      this.attachInFlight--;
      this.resolveIdleIfReady();
    }
  }

  /** Recreate an idle or failed worker without replaying an interrupted instruction. */
  async recreateWorker(name: string, previousSessionId: string): Promise<string> {
    const started = this.configuredWorkers.get(name);
    const previous = this.residents.get(name);
    const failed = this.failedWorkers.get(name);
    if (!started || !previousSessionId.trim()) throw new Error(`No saved worker session for "${name}".`);
    if (this.forceShutdownRequested || this.isClosing() || this.recreating.has(name) || this.restarting.has(name) || this.confirmingHandoffs.has(name) || this.attaching.has(name) ||
        failed?.cleanupSession ||
        (previous && (previous.state !== 'idle' || previous.queue.length > 0 || previous.preemptInstruction))) {
      throw new Error(`Worker "${name}" is busy or shutting down.`);
    }
    if (previous && previous.attached.session.sessionId !== previousSessionId) {
      throw new Error(`Worker "${name}" no longer uses the expected session.`);
    }
    this.recreating.set(name, undefined);
    this.handoffTokens.delete(name);
    this.attachInFlight++;
    let candidate: AttachedWorker | undefined;
    let committed = false;
    let commitAttempted = false;
    try {
      candidate = await this.attachStartedWorker(started, false);
      this.recreating.set(name, candidate);
      if (this.forceShutdownRequested || this.isClosing()) throw new Error('Shutdown interrupted worker recreation.');
      const recovery: WorkerSessionRecovery = {
        reason: 'explicit', previousSessionId, newSessionId: candidate.session.sessionId,
      };
      candidate.session.recovery = recovery;
      const resident: ResidentWorker = {
        workerId: started.workerId, started, attached: candidate,
        state: 'processing', queue: [], lazyInitInFlight: false, cancelInFlight: false,
        sessionRecoveryAttempted: true, pendingSessionRecovery: recovery,
        sessionRecoveryInProgress: true, sessionRecoveryPhase: 'bootstrap',
      };
      const bootstrap = await this.runAttachedPrompt(resident, buildWorkerAttachPrompt(
        this.workerAttachOptions(started, false), candidate.session,
      ));
      if (this.forceShutdownRequested || this.isClosing()) throw new Error('Shutdown interrupted worker recreation.');
      if (bootstrap.promptResult.stopReason !== 'end_turn' || !bootstrap.promptResult.responseText?.trim()) {
        throw new Error(`Worker "${name}" recovery bootstrap did not produce a complete handoff report`);
      }
      commitAttempted = true;
      await this.completeWorkerSessionRecovery(resident, bootstrap);
      if (this.forceShutdownRequested || this.isClosing()) throw new Error('Shutdown interrupted worker recreation.');
      committed = true;
      this.recreationRequired.delete(name);
      this.handoffReports.set(name, { sessionId: candidate.session.sessionId, report: bootstrap.promptResult.responseText!.trim() });
      this.handoffTokens.delete(name);
      if (this.forceShutdownRequested || this.isClosing()) {
        await this.closeTrackedAcpSession(candidate.session);
        throw new Error('Worker recreation was saved during shutdown; resume from the saved session.');
      }
      resident.state = 'idle';
      resident.sessionRecoveryPhase = undefined;
      this.residents.set(name, resident);
      this.failedWorkers.delete(name);
      this.sleeping.delete(name);
      this.emitWorkerState(started.workerId, name, started.kind, 'idle');
      if (previous) {
        try {
          await this.closeTrackedAcpSession(previous.attached.session);
        } catch (error) {
          throw new Error('Worker recreation was saved, but the old connection did not close. Inspect it before sending work.', { cause: error });
        }
      }
      return bootstrap.promptResult.responseText ?? '';
    } catch (error) {
      if (!committed && !this.forceShutdownRequested && !this.isClosing()) {
        const failureSessionId =
          candidate?.session.sessionId ?? failedAcpSessionId(error);
        const failureStage = candidate ? 'init' : 'attach';
        if (failed) {
          this.failedWorkers.set(name, {
            ...failed,
            failureStage,
            error: error instanceof Error ? error.message : String(error),
            sessionId: previousSessionId,
            ...(failureSessionId ? { failureSessionId } : {}),
          });
          this.emitWorkerState(started.workerId, name, started.kind, 'failed');
        }
        this.options.inbox.publishWorkerFailed(started, error, {
          scope: 'recreate',
          failureStage: commitAttempted ? 'recreate' : failureStage,
          ...(failureSessionId ? { acpSessionId: failureSessionId } : {}),
          restartSessionId: previousSessionId,
        });
        await this.options.inbox.drain();
      }
      throw error;
    } finally {
      if (commitAttempted && !committed) this.handoffReports.delete(name);
      this.recreating.delete(name);
      this.attachInFlight--;
      this.resolveIdleIfReady();
      if (candidate && !committed) await this.closeTrackedAcpSession(candidate.session);
    }
  }

  private resolveIdleWaiters(): void {
    for (const resolve of this.idleResolvers) {
      resolve();
    }
    this.idleResolvers.clear();
  }

  private summarizeWorkerStatus(name: string): WorkerStatusSummary {
    if (this.restarting.has(name)) {
      const started = this.configuredWorkers.get(name)!;
      return {
        name: started.name,
        kind: started.kind,
        state: 'attaching',
        queueDepth: 0,
        worktreePath: started.worktree.path,
        ...(started.resolvedWorkspacePath
          ? { workspacePath: this.summarizeAcpCwd(started.resolvedWorkspacePath) }
          : {}),
      };
    }

    const failed = this.failedWorkers.get(name);
    if (failed) {
      return {
        name: failed.name,
        kind: failed.kind,
        state: 'failed',
        queueDepth: 0,
        error: failed.error,
      };
    }

    const attaching = this.attaching.get(name);
    if (attaching) {
      return {
        name: attaching.name,
        kind: attaching.kind,
        state: 'attaching',
        queueDepth: attaching.queue.length,
      };
    }

    const resident = this.residents.get(name);
    const started = this.configuredWorkers.get(name);
    if (!started) {
      throw new Error(`summarizeWorkerStatus: unknown worker ${name}`);
    }

    return {
      name: resident?.attached.name ?? started.name,
      kind: resident?.attached.kind ?? started.kind,
      state: resident
        ? resident.state === 'processing'
          ? 'processing'
          : 'idle'
        : this.sleeping.has(name)
          ? 'sleeping'
          : 'attaching',
      queueDepth:
        resident?.queue.length ?? this.attaching.get(name)?.queue.length ?? 0,
      worktreePath: started.worktree.path,
      ...(resident
        ? {
            workspacePath: this.summarizeAcpCwd(
              resident.attached.session.acpCwd,
            ),
            acpSessionId: resident.attached.session.sessionId,
          }
        : started.resolvedWorkspacePath
          ? { workspacePath: this.summarizeAcpCwd(started.resolvedWorkspacePath) }
          : {}),
    };
  }

  private summarizeAcpCwd(acpCwd: string): string {
    if (this.options.repoRoot) {
      return summarizeWorkspacePath(acpCwd, this.options.repoRoot);
    }
    return acpCwd;
  }

  private emitPromptTelemetry(event: WorkerPromptTelemetry): void {
    this.options.onPromptTelemetry?.(event);
  }

  private emitWorkerState(
    workerId: string,
    name: string,
    kind: string,
    state: WorkerHarnessState,
  ): void {
    this.options.onWorkerState?.({ workerId, name, kind, state });
  }

  private emitAcpUpdate(
    resident: ResidentWorker,
    sessionUpdate: string,
    sessionId?: string,
    toolName?: string,
    toolCallUpdate?: Record<string, unknown>,
  ): void {
    if (this.forceShutdownRequested) return;
    this.options.onAcpUpdate?.({
      workerId: resident.workerId,
      name: resident.started.name,
      kind: resident.started.kind,
      sessionUpdate,
      sessionId,
      ...(toolName ? { toolName } : {}),
      ...(toolCallUpdate ? { toolCallUpdate } : {}),
    });
  }

  private workerAttachOptions(
    started: WorkerStartedInfo,
    resumeSavedSession = true,
    strictResumeSessionId?: string,
  ): AttachWorkerOptions {
    return {
      name: started.name,
      issueUrl: started.issueUrl,
      kind: started.kind,
      prompt: started.prompt,
      worktree: started.worktree,
      sessionState: started.sessionState,
      userInstructions: this.options.userInstructions,
      resolvedWorkspacePath: started.resolvedWorkspacePath,
      expectedResumeAcpCwd: started.expectedResumeAcpCwd,
      expectedResumeAcpSpawn: started.expectedResumeAcpSpawn,
      currentAcpSpawn: started.acpFingerprint,
      handoffPending: this.handoffPending.has(started.name),
      ...(strictResumeSessionId
        ? {
            resumeAcpSessionId: strictResumeSessionId,
            requireResume: true,
          }
        : {}),
      migrateWorkspacePrompt: resumeSavedSession && started.migrateWorkspacePrompt,
      ...(!strictResumeSessionId && resumeSavedSession && started.resumeAcpSessionId
        ? { resumeAcpSessionId: started.resumeAcpSessionId }
        : {}),
      connectAcp: this.options.connectAcp,
      spawn: {
        ...this.options.spawn,
        ...started.spawn,
        processIdentity: started.acpFingerprint?.preset === 'pi' && started.acpFingerprint.piRuntime === 'builtin'
          ? 'builtin-pi-wrapper'
          : started.acpFingerprint ? 'external' : 'unknown',
      },
      ownsBridge: this.options.ownsWorkerAcpConnections,
      shouldStop: () => this.isClosing(),
      permissionHandler: this.options.inbox.createPermissionHandler(
        started.workerId,
      ),
    };
  }

  private async attachStartedWorker(
    started: WorkerStartedInfo,
    resumeSavedSession = true,
    strictResumeSessionId?: string,
  ): Promise<AttachedWorker> {
    this.acpTransitionsInFlight++;
    const unbound = this.options.inbox.createPermissionHandler(started.workerId);
    let fallback = unbound;
    try {
      const attached = await attachWorker({
        ...this.workerAttachOptions(started, resumeSavedSession, strictResumeSessionId),
        permissionHandler: (params) => fallback(params),
      });
      // Only an owned connection can be assigned to this one session. A shared
      // injected bridge may route its fallback to a different worker/session.
      // Before new/load succeeds, the fallback is always unbound.
      if (this.options.ownsWorkerAcpConnections !== false) {
        fallback = this.options.inbox.createPermissionHandler(started.workerId, attached.session);
        this.clearPermissionFallbacks.set(attached.session, () => { fallback = unbound; });
      }
      return attached;
    } catch (error) {
      if (error instanceof WorkerAcpCleanupError || error instanceof AcpBridgeCleanupError) this.acpCleanupUnconfirmed = true;
      throw error;
    } finally {
      this.acpTransitionsInFlight--;
    }
  }

  private async notifyWorkerSessionRecovered(
    resident: ResidentWorker,
    recovery: WorkerSessionRecovery,
  ): Promise<void> {
    await this.options.onWorkerSessionRecovered?.({
      workerId: resident.workerId,
      name: resident.started.name,
      kind: resident.started.kind,
      reason: recovery.reason,
      previousSessionId: recovery.previousSessionId,
      acpSessionId: recovery.newSessionId,
      acpCwd: resident.attached.session.acpCwd,
    });
  }

  private async recoverUnreadableResumedSession(
    resident: ResidentWorker,
  ): Promise<WorkerSessionRecovery | undefined> {
    const previousSession = resident.attached.session;
    if (
      this.forceShutdownRequested || this.isClosing() ||
      !previousSession.resumed ||
      resident.sessionRecoveryAttempted
    ) {
      return undefined;
    }

    resident.sessionRecoveryAttempted = true;
    const previousSessionId = previousSession.sessionId;
    await this.closeTrackedAcpSession(previousSession);
    if (this.forceShutdownRequested || this.isClosing()) return undefined;

    const replacement = await this.attachStartedWorker(
      resident.started,
      false,
    );
    if (this.forceShutdownRequested || this.isClosing()) {
      await this.closeTrackedAcpSession(replacement.session);
      return undefined;
    }

    resident.attached = replacement;
    const recovery: WorkerSessionRecovery = {
      reason: 'prompt_history_unreadable',
      previousSessionId,
      newSessionId: replacement.session.sessionId,
    };
    replacement.session.recovery = recovery;
    resident.pendingSessionRecovery = recovery;
    return recovery;
  }

  private async runAttachedPrompt(
    resident: ResidentWorker,
    prompt: string,
    onToolActivityObserved?: () => void,
    denyEscalatedPermissions = false,
  ) {
    const attached = resident.attached;
    return runAttachedWorkerPrompt(attached, prompt, {
      // This handler receives only ACP session/request_permission requests;
      // decisions made inside the worker never pass through it.
      permissionHandler: denyEscalatedPermissions
        ? params => deny(parsePermissionRequest(params))
        : this.options.inbox.createPermissionHandler(resident.workerId, attached.session),
      onUpdate: (update) => {
        const sessionUpdate = update.update?.sessionUpdate;
        if (typeof sessionUpdate === 'string' && sessionUpdate.length > 0) {
          if (
            sessionUpdate === 'tool_call' ||
            sessionUpdate === 'tool_call_update'
          ) {
            onToolActivityObserved?.();
          }
          const toolName = extractAcpToolName(update.update);
          this.emitAcpUpdate(
            resident,
            sessionUpdate,
            update.sessionId,
            toolName,
            sessionUpdate === 'tool_call' ||
              sessionUpdate === 'tool_call_update'
              ? update.update
              : undefined,
          );
        }
      },
    });
  }

  private async completeWorkerSessionRecovery(
    resident: ResidentWorker,
    bootstrapResult: Awaited<ReturnType<typeof this.runAttachedPrompt>>,
  ): Promise<void> {
    if (!resident.pendingSessionRecovery) return;
    if (bootstrapResult.promptResult.stopReason !== 'end_turn' || !bootstrapResult.promptResult.responseText?.trim()) {
      throw new Error(
        `Worker "${resident.started.name}" recovery bootstrap did not produce a complete handoff report`,
      );
    }

    await this.notifyWorkerSessionRecovered(
      resident,
      resident.pendingSessionRecovery,
    );
    if (this.isClosing()) return;
    this.handoffPending.add(resident.started.name);
    const discarded = resident.queue.length + (resident.preemptInstruction ? 1 : 0);
    if (discarded) {
      resident.queue.length = 0;
      resident.preemptInstruction = undefined;
      this.options.inbox.publishWorkerFailed(
        resident.started,
        new Error(`Worker "${resident.started.name}" changed session; ${discarded} queued instructions were discarded. Inspect interrupted work before sending new instructions.`),
        {
          scope: 'round',
          failureStage: 'round',
          acpSessionId: resident.attached.session.sessionId,
          restartSessionId: resident.attached.session.sessionId,
        },
      );
    }
    resident.pendingSessionRecovery = undefined;
    resident.sessionRecoveryInProgress = false;
  }

  private async runPromptWithSessionRecovery(
    resident: ResidentWorker,
    prompt: string,
    source: WorkerPromptSource,
  ) {
    let toolActivityObserved = false;
    try {
      const result = await this.runAttachedPrompt(resident, prompt, () => {
        toolActivityObserved = true;
      });
      if (resident.pendingSessionRecovery && !this.forceShutdownRequested && !this.isClosing()) {
        await this.completeWorkerSessionRecovery(resident, result);
      }
      return {
        result,
        superseded: false,
      };
    } catch (error) {
      if (
        !isUnrecoverableAcpSessionHistoryError(error) ||
        !resident.attached.session.resumed ||
        resident.sessionRecoveryAttempted ||
        this.forceShutdownRequested || this.isClosing()
      ) {
        throw error;
      }

      resident.sessionRecoveryInProgress = true;
      resident.sessionRecoveryPhase = 'preparing';
      try {
        const recovery = await this.recoverUnreadableResumedSession(resident);
        if (!recovery || this.forceShutdownRequested || this.isClosing()) throw error;

        resident.sessionRecoveryPhase = 'bootstrap';
        const bootstrapPrompt = buildWorkerAttachPrompt(
          this.workerAttachOptions(resident.started, false),
          resident.attached.session,
        );
        const bootstrapResult = await this.runAttachedPrompt(
          resident,
          bootstrapPrompt,
        );
        if (this.forceShutdownRequested || this.isClosing()) {
          return { result: bootstrapResult, superseded: false };
        }
        await this.completeWorkerSessionRecovery(resident, bootstrapResult);

        if (source === 'conductor') {
          const discarded = resident.queue.length + (resident.preemptInstruction ? 1 : 0);
          resident.queue.length = 0;
          resident.preemptInstruction = undefined;
          const activityNote = toolActivityObserved
            ? ' ACP had reported tool activity before the history error.'
            : '';
          throw new InterruptedInstructionAfterHandoffError(
            `Worker "${resident.started.name}" recovered onto a new session, but the interrupted instruction was not replayed.${activityNote} ${discarded} queued instructions were discarded. Inspect the worktree before sending follow-up work. Worker handoff: ${bootstrapResult.promptResult.responseText ?? '(no response)'}`,
            bootstrapResult.promptResult.responseText!.trim(),
            { cause: error },
          );
        }

        return { result: bootstrapResult, superseded: false };
      } finally {
        resident.sessionRecoveryPhase = undefined;
      }
    }
  }

  private async attachAndInit(
    started: WorkerStartedInfo,
    firstInstruction?: string,
  ): Promise<void> {
    this.attachInFlight++;
    const attaching: AttachingWorker = {
      workerId: started.workerId,
      name: started.name,
      kind: started.kind,
      queue: firstInstruction ? [firstInstruction] : [],
    };
    this.attaching.set(started.name, attaching);
    this.emitWorkerState(
      started.workerId,
      started.name,
      started.kind,
      'attaching',
    );
    this.emitPromptTelemetry({
      phase: 'started',
      source: 'harness',
      workerId: started.workerId,
      name: started.name,
      kind: started.kind,
    });
    let attached: AttachedWorker | undefined;
    let sessionIdSaveFailed = false;
    try {
      attached = await this.attachStartedWorker(started);

      if (this.forceShutdownRequested) {
        attaching.queue.length = 0;
        attaching.preemptInstruction = undefined;
        await this.closeTrackedAcpSession(attached.session);
        return;
      }

      if (!attached.session.recovery && !this.isClosing()) {
        try {
          await this.options.onWorkerSessionAttached?.({
            workerId: started.workerId,
            name: started.name,
            kind: started.kind,
            acpSessionId: attached.session.sessionId,
            acpCwd: attached.session.acpCwd,
          });
        } catch (error) {
          sessionIdSaveFailed = true;
          throw error;
        }
      }
      if (this.forceShutdownRequested) {
        attaching.queue.length = 0;
        attaching.preemptInstruction = undefined;
        await this.closeTrackedAcpSession(attached.session);
        return;
      }

      const resident: ResidentWorker = {
        workerId: started.workerId,
        started,
        attached,
        state: 'idle',
        queue: attaching.queue,
        lazyInitInFlight: firstInstruction !== undefined,
        ...(attaching.preemptInstruction
          ? { preemptInstruction: attaching.preemptInstruction }
          : {}),
        cancelInFlight: false,
        sessionRecoveryAttempted: Boolean(attached.session.recovery),
        ...(attached.session.recovery
          ? { pendingSessionRecovery: attached.session.recovery }
          : {}),
        sessionRecoveryInProgress: Boolean(attached.session.recovery),
      };
      this.residents.set(started.name, resident);
      this.attaching.delete(started.name);
      if (this.isClosing()) return;

      const prompt = buildWorkerAttachPrompt(
        this.workerAttachOptions(started),
        attached.session,
      );

      await this.executeRound(resident, prompt, 'harness');
    } catch (error) {
      this.residents.delete(started.name);
      this.attaching.delete(started.name);
      if (this.forceShutdownRequested && !this.isClosing()) return;
      if (this.isClosing()) {
        if (attached) {
          try { await this.closeTrackedAcpSession(attached.session); }
          catch {
            this.acpCleanupUnconfirmed = true;
            this.failedWorkers.set(started.name, { workerId: started.workerId, name: started.name, kind: started.kind,
              failureStage: 'attach', error: 'ACP cleanup was not confirmed during shutdown.', cleanupSession: attached.session });
          }
        } else if (!(error instanceof Error && error.message === 'Worker attach interrupted by shutdown.')) {
          this.acpCleanupUnconfirmed = true;
        }
        return;
      }
      const failureError = error;
      const failureSessionId =
        attached?.session.recovery?.newSessionId ??
        attached?.session.sessionId ??
        failedAcpSessionId(error) ??
        started.resumeAcpSessionId;
      const restartSessionId = sessionIdSaveFailed
        ? undefined
        : attached?.session.recovery?.previousSessionId ??
          started.resumeAcpSessionId ??
          (attached ? attached.session.sessionId : undefined);
      const message =
        failureError instanceof Error ? failureError.message : String(failureError);
      this.failedWorkers.set(started.name, {
        workerId: started.workerId,
        name: started.name,
        kind: started.kind,
        failureStage: 'attach',
        error: message,
        ...(restartSessionId ? { sessionId: restartSessionId } : {}),
        ...(failureSessionId ? { failureSessionId } : {}),
        ...(attached ? { cleanupSession: attached.session } : {}),
      });
      if (attached) {
        try {
          await this.closeTrackedAcpSession(attached.session);
          this.failedWorkers.get(started.name)!.cleanupSession = undefined;
        } catch (cleanupError) {
          const cleanupDetail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
          const failure = this.failedWorkers.get(started.name)!;
          failure.cleanupSession = attached.session;
          failure.error +=
            ` ACP process cleanup could not be confirmed: ${cleanupDetail}`;
        }
      }
      this.emitWorkerState(
        started.workerId,
        started.name,
        started.kind,
        'failed',
      );
      this.emitPromptTelemetry({
        phase: 'failed',
        source: 'harness',
        workerId: started.workerId,
        name: started.name,
        kind: started.kind,
        error: message,
      });
      this.options.inbox.publishWorkerFailed(started, failureError, {
        scope: 'worker',
        failureStage: 'attach',
        ...(failureSessionId ? { acpSessionId: failureSessionId } : {}),
        ...(restartSessionId ? { restartSessionId } : {}),
      });
    } finally {
      this.attachInFlight--;
      this.resolveIdleIfReady();
    }
  }

  private async executeRound(
    resident: ResidentWorker,
    prompt: string,
    source: WorkerPromptSource,
  ): Promise<void> {
    let finishRound!: () => void;
    const round: ActiveWorkerRound = { source, promptPending: false, settled: false, done: new Promise<void>(resolve => { finishRound = resolve; }), finish: () => finishRound() };
    resident.activeRound = round;
    resident.state = 'processing';
    resident.cancelInFlight = false;
    this.processing.set(resident.workerId, resident.started);
    this.emitWorkerState(
      resident.workerId,
      resident.started.name,
      resident.started.kind,
      'processing',
    );
    if (source === 'conductor') {
      this.emitPromptTelemetry({
        phase: 'started',
        source,
        workerId: resident.workerId,
        name: resident.started.name,
        kind: resident.started.kind,
      });
    }
    let skipCompletion = false;
    const isLazyInit =
      source === 'harness' && resident.lazyInitInFlight;
    let initCancelled = false;
    let lazyInitFailed = false;
    let sessionRecoveryFailed = false;
    try {
      if (this.isClosing()) return;
      round.promptPending = true;
      const promptOutcome = await this.runPromptWithSessionRecovery(
        resident,
        prompt,
        source,
      );
      round.promptPending = false;
      const result = promptOutcome.result;
      if (this.forceShutdownRequested || this.isClosing()) {
        return;
      }
      if (isLazyInit && result.promptResult.stopReason === 'cancelled') {
        initCancelled = true;
        throw new Error('init prompt was cancelled');
      }
      const isHandoffReport = this.handoffPending.has(resident.started.name);
      if (isHandoffReport && (result.promptResult.stopReason !== 'end_turn' || !result.promptResult.responseText?.trim())) {
        throw new Error(`Worker "${resident.started.name}" did not provide a complete handoff report`);
      }
      const dispatch = { ...result, source };
      skipCompletion =
        promptOutcome.superseded ||
        (result.promptResult.stopReason === 'cancelled' &&
          resident.preemptInstruction !== undefined);
      if (!skipCompletion) {
        this.emitPromptTelemetry({
          phase: 'completed',
          source,
          workerId: resident.workerId,
          name: resident.started.name,
          kind: resident.started.kind,
          stopReason: result.promptResult.stopReason,
        });
        this.options.inbox.publishWorkerCompleted(resident.workerId, dispatch);
        if (isHandoffReport) {
          await this.options.inbox.drain();
          if (!this.forceShutdownRequested) {
            this.handoffReports.set(resident.started.name, { sessionId: resident.attached.session.sessionId, report: result.promptResult.responseText!.trim() });
            this.handoffTokens.delete(resident.started.name);
          }
        }
      }
    } catch (error) {
      if (this.isClosing()) return;
      if (isLazyInit && !this.forceShutdownRequested) {
        const queuedCount =
          resident.queue.length + (resident.preemptInstruction ? 1 : 0);
        const reason = initCancelled
          ? 'was cancelled'
          : `failed: ${error instanceof Error ? error.message : String(error)}`;
        const queuedLabel = `${queuedCount} queued instruction${queuedCount === 1 ? '' : 's'}`;
        const failureMessage =
          `Worker "${resident.started.name}" lazy init prompt ${reason}; ` +
          `discarded ${queuedLabel}`;
        const failure = new Error(failureMessage, { cause: error });
        lazyInitFailed = true;
        resident.queue.length = 0;
        resident.preemptInstruction = undefined;
        resident.lazyInitInFlight = false;
        this.failedWorkers.set(resident.started.name, {
          workerId: resident.workerId,
          name: resident.started.name,
          kind: resident.started.kind,
          failureStage: 'init',
          error: failureMessage,
          sessionId:
            resident.pendingSessionRecovery?.previousSessionId ??
            resident.attached.session.recovery?.previousSessionId ??
            resident.attached.session.sessionId,
          failureSessionId:
            resident.attached.session.recovery?.newSessionId ??
            resident.attached.session.sessionId,
        });
        this.residents.delete(resident.started.name);
        this.emitPromptTelemetry({
          phase: 'failed',
          source,
          workerId: resident.workerId,
          name: resident.started.name,
          kind: resident.started.kind,
          error: failureMessage,
        });
        this.emitWorkerState(
          resident.workerId,
          resident.started.name,
          resident.started.kind,
          'failed',
        );
        this.options.inbox.publishWorkerFailed(resident.started, failure, {
          scope: 'worker',
          failureStage: 'init',
          acpSessionId:
            resident.attached.session.recovery?.newSessionId ??
            resident.attached.session.sessionId,
          restartSessionId:
            resident.pendingSessionRecovery?.previousSessionId ??
            resident.attached.session.recovery?.previousSessionId ??
            resident.attached.session.sessionId,
        });
      } else if (
        resident.sessionRecoveryInProgress &&
        !this.forceShutdownRequested
      ) {
        const message = error instanceof Error ? error.message : String(error);
        const failureMessage =
          `Worker "${resident.started.name}" session recovery did not complete: ${message}`;
        sessionRecoveryFailed = true;
        resident.queue.length = 0;
        resident.preemptInstruction = undefined;
        this.failedWorkers.set(resident.started.name, {
          workerId: resident.workerId,
          name: resident.started.name,
          kind: resident.started.kind,
          failureStage: 'init',
          error: failureMessage,
          sessionId:
            resident.pendingSessionRecovery?.previousSessionId ??
            resident.attached.session.recovery?.previousSessionId ??
            resident.attached.session.sessionId,
          failureSessionId:
            resident.attached.session.recovery?.newSessionId ??
            resident.attached.session.sessionId,
        });
        this.residents.delete(resident.started.name);
        this.emitPromptTelemetry({
          phase: 'failed',
          source,
          workerId: resident.workerId,
          name: resident.started.name,
          kind: resident.started.kind,
          error: failureMessage,
        });
        this.emitWorkerState(
          resident.workerId,
          resident.started.name,
          resident.started.kind,
          'failed',
        );
        this.options.inbox.publishWorkerFailed(
          resident.started,
          new Error(failureMessage, { cause: error }),
          {
            scope: 'worker',
            failureStage: 'init',
            acpSessionId:
              resident.attached.session.recovery?.newSessionId ??
              resident.attached.session.sessionId,
            restartSessionId:
              resident.pendingSessionRecovery?.previousSessionId ??
              resident.attached.session.recovery?.previousSessionId ??
              resident.attached.session.sessionId,
          },
        );
      } else if (
        !this.forceShutdownRequested &&
        (!resident.preemptInstruction || isBuiltinPiPromptFailure(resident.started, error))
      ) {
        const message = error instanceof Error ? error.message : String(error);
        this.emitPromptTelemetry({
          phase: 'failed',
          source,
          workerId: resident.workerId,
          name: resident.started.name,
          kind: resident.started.kind,
          error: message,
        });
        this.options.inbox.publishWorkerFailed(resident.started, error, {
          scope: 'round',
          failureStage: 'round',
          acpSessionId: resident.attached.session.sessionId,
          restartSessionId: resident.attached.session.sessionId,
        });
        if (error instanceof InterruptedInstructionAfterHandoffError) {
          await this.options.inbox.drain();
          if (!this.forceShutdownRequested) {
            this.handoffReports.set(resident.started.name, { sessionId: resident.attached.session.sessionId, report: error.report });
            this.handoffTokens.delete(resident.started.name);
          }
        }
      }
    } finally {
      if (source === 'harness' && resident.lazyInitInFlight) {
        resident.lazyInitInFlight = false;
      }
      this.finishPromptRound(resident.workerId);
      round.promptPending = false;
      if (resident.activeRound === round) resident.activeRound = undefined;
      round.settled = true;
      round.finish();
      if (this.isClosing()) {
        resident.state = 'idle';
        return;
      }
      if (this.forceShutdownRequested) {
        resident.queue.length = 0;
        resident.preemptInstruction = undefined;
        return;
      }
      if (lazyInitFailed || sessionRecoveryFailed) {
        const failed = this.failedWorkers.get(resident.started.name);
        if (failed) failed.cleanupSession = resident.attached.session;
        try {
          await this.closeTrackedAcpSession(resident.attached.session);
          if (failed) failed.cleanupSession = undefined;
        } catch {
          // Retain the session so a later non-forced shutdown can retry cleanup.
          this.residents.set(resident.started.name, resident);
        }
        return;
      }
      const preempt = resident.preemptInstruction;
      if (preempt) {
        resident.preemptInstruction = undefined;
        await this.executeRound(resident, preempt, 'conductor');
      } else {
        const next = resident.queue.shift();
        if (next) {
          await this.executeRound(resident, next, 'conductor');
        } else {
          resident.state = 'idle';
          this.emitWorkerState(
            resident.workerId,
            resident.started.name,
            resident.started.kind,
            'idle',
          );
        }
      }
    }
  }

  private finishPromptRound(workerId: string): void {
    this.processing.delete(workerId);
    this.resolveIdleIfReady();
  }

  private resolveIdleIfReady(): void {
    if (this.processing.size === 0 && this.attachInFlight === 0) {
      this.resolveIdleWaiters();
    }
  }
}

function isBuiltinPiPromptFailure(started: WorkerStartedInfo, error: unknown): boolean {
  if (started.acpFingerprint?.preset !== 'pi' || started.acpFingerprint.piRuntime !== 'builtin') return false;
  if (!(error instanceof JsonRpcResponseError) || !error.data || typeof error.data !== 'object') return false;
  const marker = (error.data as { piAcp?: unknown }).piAcp;
  return Boolean(marker && typeof marker === 'object' && (marker as { kind?: unknown }).kind === 'prompt_failure');
}

function summarizeInstruction(instruction: string): string {
  const normalized = instruction.replace(/\s+/g, ' ').trim();
  if (normalized.length <= 120) {
    return normalized;
  }
  return `${normalized.slice(0, 117)}...`;
}
