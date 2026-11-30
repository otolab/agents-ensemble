import { randomUUID } from 'node:crypto';
import type { PermissionDecision, PermissionHandler } from '../acp/types.js';
import { parsePermissionRequest } from '../permission/permission-request.js';
import type { WorkerDispatchResult } from '../dispatch/worker-dispatch.js';
import type {
  InboxListener,
  InboxMessage,
  WorkerFailureRecord,
  WorkerStartedInfo,
} from './types.js';

interface PermissionWaiter {
  resolve: (decision: PermissionDecision) => void;
  reject: (error: unknown) => void;
}

export class ConductorInbox {
  private readonly listeners = new Set<InboxListener>();
  private readonly permissionWaiters = new Map<string, PermissionWaiter>();
  private readonly permissionIdleResolvers = new Set<() => void>();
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

  createPermissionHandler(workerId: string): PermissionHandler {
    return (params) => this.requestPermission(workerId, params);
  }

  async requestPermission(
    workerId: string,
    params: unknown,
  ): Promise<PermissionDecision> {
    const id = randomUUID();
    const request = parsePermissionRequest(params);

    return new Promise<PermissionDecision>((resolve, reject) => {
      this.permissionWaiters.set(id, { resolve, reject });
      this.enqueueNotify({ type: 'permission.request', id, workerId, request });
    });
  }

  fulfillPermission(id: string, decision: PermissionDecision): void {
    const waiter = this.permissionWaiters.get(id);
    if (!waiter) return;
    this.permissionWaiters.delete(id);
    this.resolvePermissionIdleWaiters();
    waiter.resolve(decision);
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
    const message = error instanceof Error ? error.message : String(error);
    this.enqueueNotify({
      type: 'worker.failed',
      workerId: started.workerId,
      name: started.name,
      error: message,
      issueUrl: started.issueUrl,
      kind: started.kind,
      ...details,
      failedAt: details.failedAt ?? Date.now(),
    });
  }

  private enqueueNotify(message: InboxMessage): void {
    this.notifyChain = this.notifyChain.then(() => this.notify(message));
  }

  private async notify(message: InboxMessage): Promise<void> {
    for (const listener of this.listeners) {
      await listener(message);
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
