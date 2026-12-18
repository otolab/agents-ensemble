import type { PermissionDecision } from '../acp/types.js';
import type { PermissionRequest } from '../permission/permission-request.js';
import type { WorkerDispatchResult } from '../dispatch/worker-dispatch.js';
import type { WorkerFailureRecord } from './types.js';
import { ConductorInbox } from './conductor-inbox.js';

export type PermissionDecisionOutcome =
  | PermissionDecision
  | null;

export interface InboxProcessorOptions {
  inbox: ConductorInbox;
  decidePermission: (
    request: PermissionRequest,
    workerId: string,
    requestId: string,
  ) => PermissionDecisionOutcome | Promise<PermissionDecisionOutcome>;
  onWorkerCompleted?: (result: WorkerDispatchResult) => void;
  onWorkerFailed?: (failure: WorkerFailureRecord) => void | Promise<void>;
}

export interface InboxProcessorHandle {
  stop(): Promise<void>;
}

export function startInboxProcessor(
  options: InboxProcessorOptions,
): InboxProcessorHandle {
  const { inbox } = options;
  const unsubscribe = inbox.subscribe(async (message) => {
    if (message.type === 'permission.request') {
      try {
        // A queued notification can outlive shutdown's synchronous denial.
        if (!inbox.hasPermissionWaiter(message.id)) return;
        const candidate = options.decidePermission(
          message.request,
          message.workerId,
          message.id,
        );
        // Synchronous decisions commit immediately. Async decisions commit at
        // fulfillment; a closing gate can deny them while they are pending.
        const decision = candidate !== null && 'then' in candidate
          ? await candidate
          : candidate;
        if (decision !== null) {
          inbox.fulfillPermission(message.id, decision);
        }
      } catch (error) {
        inbox.rejectPermission(message.id, error);
      }
      return;
    }

    if (message.type === 'worker.completed') {
      options.onWorkerCompleted?.(message.result);
      return;
    }

    if (message.type === 'worker.failed') {
      await options.onWorkerFailed?.({
        workerId: message.workerId,
        name: message.name,
        error: message.error,
        issueUrl: message.issueUrl,
        kind: message.kind,
        ...(message.scope ? { scope: message.scope } : {}),
        ...(message.failureStage ? { failureStage: message.failureStage } : {}),
        ...(message.acpSessionId ? { acpSessionId: message.acpSessionId } : {}),
        ...(message.restartSessionId
          ? { restartSessionId: message.restartSessionId }
          : {}),
        ...(message.failedAt !== undefined ? { failedAt: message.failedAt } : {}),
        ...(message.processAttemptId ? { processAttemptId: message.processAttemptId } : {}),
      });
    }
  });

  return {
    async stop() {
      try {
        await inbox.drain();
      } finally {
        unsubscribe();
      }
    },
  };
}
