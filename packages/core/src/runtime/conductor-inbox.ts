import { randomUUID } from 'node:crypto';
import { AcpProcessFailureError } from '../acp/acp-client.js';
import { AcpBridgeCleanupError } from '../acp/acp-bridge.js';
import { WorkerAcpCleanupError } from '../dispatch/worker-acp-session.js';
import type { PermissionDecision, PermissionHandler } from '../acp/types.js';
import { parsePermissionRequest, type PermissionRequest } from '../permission/permission-request.js';
import { deny } from '../permission/permission-broker.js';
import { decodePermissionInputMetadata, type PermissionParent } from '../permission/permission-input-frame.js';
import { bindPermissionInputScope, capturePermissionInputScope, clearPermissionInputScope } from '../permission/permission-input-scope.js';
import type { WorkerAcpSession } from '../dispatch/worker-acp-session.js';
import type { WorkerDispatchResult } from '../dispatch/worker-dispatch.js';
import type {
  InboxListener,
  InboxMessage,
  WorkerFailureRecord,
  WorkerStartedInfo,
} from './types.js';

export interface PermissionResponseObservation {
  pendingId: string;
  workerId: string;
  sessionId?: string;
  /** Identifiers projected before pending cleanup; never retain raw operation input. */
  permissionInput?: { gateRequestId: string; executionId: string; toolName: string; parent: PermissionParent };
  scope: ReturnType<typeof capturePermissionInputScope>;
}
export type PermissionResponseObserver = (input: PermissionResponseObservation, decision: PermissionDecision) => void | Promise<void>;

interface PermissionWaiter {
  request: PermissionRequest;
  observation: PermissionResponseObservation;
  resolve: (decision: PermissionDecision) => void;
  reject: (error: unknown) => void;
}

function findProcessFailure(error: unknown): AcpProcessFailureError | undefined {
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length) {
    const current = pending.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    if (current instanceof AcpProcessFailureError) return current;
    if (current instanceof AggregateError) pending.push(...current.errors);
    if (current instanceof Error && current.cause !== undefined) pending.push(current.cause);
  }
  return undefined;
}

export class ConductorInbox {
  private readonly listeners = new Set<InboxListener>();
  private readonly permissionWaiters = new Map<string, PermissionWaiter>();
  private readonly responseObservers = new Set<PermissionResponseObserver>();
  private queuedResponseObservations = 0;
  private droppedResponseObservations = 0;

  get permissionResponseObservationDrops(): number { return this.droppedResponseObservations; }

  observePermissionResponses(observer: PermissionResponseObserver): () => void {
    this.responseObservers.add(observer);
    return () => { this.responseObservers.delete(observer); };
  }

  private observeResponse(input: PermissionResponseObservation, decision: PermissionDecision): void {
    // Return the response without invoking observer code or awaiting any observation IO.
    if (!this.responseObservers.size) return;
    if (this.queuedResponseObservations >= 100) { this.droppedResponseObservations++; return; }
    this.queuedResponseObservations++;
    const observers = [...this.responseObservers];
    const response: PermissionDecision = { outcome: { ...decision.outcome } };
    void Promise.resolve().then(() => {
      try {
        for (const observer of observers) {
          try { void Promise.resolve(observer(input, response)).catch(() => {}); }
          catch { /* Observation cannot change permission. */ }
        }
      } finally { this.queuedResponseObservations--; }
    });
  }
  private readonly permissionIdleResolvers = new Set<() => void>();
  private permissionsClosing = false;
  private notifyChain: Promise<void> = Promise.resolve();

  /** ACP permission requests that are waiting for a decision or dispatch. */
  get pendingPermissionCount(): number {
    return this.permissionWaiters.size;
  }

  async waitForPermissionsIdle(): Promise<void> {
    if (this.permissionWaiters.size === 0) return;
    await new Promise<void>((resolve) => {
      this.permissionIdleResolvers.add(resolve);
    });
  }

  subscribe(listener: InboxListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  createPermissionHandler(workerId: string, session?: WorkerAcpSession): PermissionHandler {
    const scope = session ? capturePermissionInputScope({ workerId, session }) : undefined;
    return (params) => this.requestPermissionWithScope(workerId, params, scope);
  }

  requestPermission(workerId: string, params: unknown): Promise<PermissionDecision> {
    return this.requestPermissionWithScope(workerId, params);
  }

  private async requestPermissionWithScope(
    workerId: string,
    params: unknown,
    scope?: ReturnType<typeof capturePermissionInputScope>,
  ): Promise<PermissionDecision> {
    const id = randomUUID();
    const request = parsePermissionRequest(params);
    // Capture the handler's verified runtime reference before pending sidecars can be removed.
    const verifiedScope = scope && request.sessionId === scope.sessionId
      && scope.session.sessionId === scope.sessionId && scope.session.bridge === scope.bridge ? { ...scope } : undefined;
    const frame = decodePermissionInputMetadata(verifiedScope && this.responseObservers.size ? request.raw : undefined);
    const permissionInput = 'gateRequestId' in frame && frame.gateRequestId && frame.toolName && frame.parent
      // Strict v2 decoder has already validated parent, including sender-input-unavailable metadata.
      ? { gateRequestId: frame.gateRequestId, executionId: frame.executionId, toolName: frame.toolName, parent: { ...frame.parent as PermissionParent } } : undefined;
    const observation = { pendingId: id, workerId, sessionId: request.sessionId, permissionInput, scope: verifiedScope };
    if (this.permissionsClosing) {
      const decision = deny(request); this.observeResponse(observation, decision); return decision;
    }
    bindPermissionInputScope(request, scope);

    return new Promise<PermissionDecision>((resolve, reject) => {
      this.permissionWaiters.set(id, { request, resolve, reject, observation });
      this.enqueueNotify({ type: 'permission.request', id, workerId, request });
    });
  }

  /** Close ACP escalation and deny every undecided waiter, including queued notifications. */
  closePermissionRequests(): void {
    if (this.permissionsClosing) return;
    this.permissionsClosing = true;
    for (const [id, waiter] of this.permissionWaiters) {
      clearPermissionInputScope(waiter.request);
      this.fulfillPermission(id, deny(waiter.request));
    }
  }

  hasPermissionWaiter(id: string): boolean {
    return this.permissionWaiters.has(id);
  }

  fulfillPermission(id: string, decision: PermissionDecision): void {
    const waiter = this.permissionWaiters.get(id);
    if (!waiter) return;
    this.permissionWaiters.delete(id);
    this.resolvePermissionIdleWaiters();
    waiter.resolve(decision);
    this.observeResponse(waiter.observation, decision);
  }

  rejectPermission(id: string, error: unknown): void {
    const waiter = this.permissionWaiters.get(id);
    if (!waiter) return;
    this.permissionWaiters.delete(id);
    this.resolvePermissionIdleWaiters();
    waiter.reject(error);
  }

  publishWorkerCompleted(
    workerId: string,
    result: WorkerDispatchResult,
  ): void {
    this.enqueueNotify({ type: 'worker.completed', workerId, result });
  }

  publishWorkerFailed(
    started: WorkerStartedInfo,
    error: unknown,
    details: Pick<
      WorkerFailureRecord,
      'scope' | 'failureStage' | 'acpSessionId' | 'restartSessionId' | 'failedAt'
    > = {},
  ): void {
    const processFailure = findProcessFailure(error);
    const message = processFailure
      ? `${processFailure.message}${error instanceof AcpBridgeCleanupError || error instanceof WorkerAcpCleanupError ? '; ACP cleanup could not be confirmed' : ''}`
      : error instanceof Error ? error.message : String(error);
    this.enqueueNotify({
      type: 'worker.failed',
      workerId: started.workerId,
      name: started.name,
      error: message,
      issueUrl: started.issueUrl,
      kind: started.kind,
      ...details,
      ...(processFailure ? { processAttemptId: processFailure.diagnostic.attemptId } : {}),
      failedAt: details.failedAt ?? Date.now(),
    });
  }

  private enqueueNotify(message: InboxMessage): void {
    this.notifyChain = this.notifyChain.then(() => this.notify(message));
  }

  private async notify(message: InboxMessage): Promise<void> {
    try {
      for (const listener of this.listeners) {
        await listener(message);
      }
    } finally {
      if (message.type === 'permission.request') clearPermissionInputScope(message.request);
    }
  }

  async drain(): Promise<void> {
    await this.notifyChain;
  }

  private resolvePermissionIdleWaiters(): void {
    if (this.permissionWaiters.size > 0) return;
    for (const resolve of this.permissionIdleResolvers) {
      resolve();
    }
    this.permissionIdleResolvers.clear();
  }
}
