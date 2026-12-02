import type { PermissionDecision } from '../../acp/types.js';
import type { PendingPermission } from '../../permission/pending-permission.js';
import type { PermissionPipeline } from '../../permission/permission-pipeline.js';
import type { PermissionRequest } from '../../permission/permission-request.js';
import { assertBoundaryValue } from '../transition-core/boundary-value.js';

/**
 * Admit conductor-facing permission data before policy or pending registration.
 * The inbox processor rejects the associated waiter when this function throws.
 */
export function admitConductorPermission(input: {
  pipeline: PermissionPipeline;
  requestId: string;
  workerId: string;
  request: PermissionRequest;
  onDeferred: (pending: PendingPermission) => void;
}): PermissionDecision | null {
  const { pipeline, requestId, workerId, request, onDeferred } = input;
  assertBoundaryValue(request);
  const previous = pipeline.pending.get(requestId);
  try {
    const outcome = pipeline.evaluate(requestId, workerId, request);
    if (outcome.status === 'resolved') return outcome.decision;
    const pending = pipeline.pending.get(requestId);
    if (!pending) throw new Error('Deferred conductor permission has no pending entry.');
    onDeferred(pending);
    return null;
  } catch (error) {
    const pending = pipeline.pending.get(requestId);
    if (pending && pending !== previous && pending.request === request) {
      pipeline.pending.take(requestId);
    }
    throw error;
  }
}
