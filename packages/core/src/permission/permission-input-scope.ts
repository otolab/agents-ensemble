import type { WorkerAcpSession } from '../dispatch/worker-acp-session.js';
import type { PermissionRequest } from './permission-request.js';

/** The target must come from the worker runtime, not the permission request. */
export interface PermissionInputTarget {
  readonly workerId: string;
  readonly session: WorkerAcpSession;
}

interface BoundScope extends PermissionInputTarget {
  readonly sessionId: string;
  readonly bridge: WorkerAcpSession['bridge'];
}

// A private, short-lived sidecar avoids adding scope or decoded input to inbox
// messages, PermissionRequest, and the existing event/log payloads.
const requests = new WeakMap<PermissionRequest, BoundScope>();

/** Snapshot the existing session and connection at handler creation. */
export function capturePermissionInputScope(target: PermissionInputTarget): BoundScope | undefined {
  const { workerId, session } = target;
  if (!workerId.trim() || typeof session.sessionId !== 'string' || !session.sessionId.trim() || !session.bridge) return undefined;
  return { workerId, session, sessionId: session.sessionId, bridge: session.bridge };
}

/** Bind only a request whose claimed ID matches the captured runtime session. */
export function bindPermissionInputScope(request: PermissionRequest, scope: BoundScope | undefined): void {
  requests.delete(request);
  if (scope && request.sessionId === scope.sessionId &&
      scope.session.sessionId === scope.sessionId && scope.session.bridge === scope.bridge) {
    requests.set(request, scope);
  }
}

export function takePermissionInputScope(request: PermissionRequest): BoundScope | undefined {
  const scope = requests.get(request);
  requests.delete(request);
  return scope;
}

export function clearPermissionInputScope(request: PermissionRequest): void {
  requests.delete(request);
}

/** A different worker, session instance, or replacement bridge is unavailable. */
export function matchesPermissionInputTarget(scope: BoundScope, target: PermissionInputTarget): boolean {
  return target.workerId === scope.workerId && target.session === scope.session &&
    target.session.sessionId === scope.sessionId && target.session.bridge === scope.bridge;
}
