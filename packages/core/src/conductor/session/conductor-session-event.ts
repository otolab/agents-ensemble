import type { PendingPermission } from '../../permission/pending-permission.js';
import type { PermissionRequest } from '../../permission/permission-request.js';
import { assertBoundaryValue, type BoundaryValue } from '../transition-core/boundary-value.js';
import type { PermissionPendingEvent, SessionEvent } from './session-event.js';

/** Permission data after validation for the conductor transition boundary. */
export type ConductorPendingPermission = PendingPermission & {
  request: PermissionRequest & { raw: BoundaryValue };
};

/** Session events retained and dispatched by the conductor transition core. */
export type ConductorSessionEvent =
  | Exclude<SessionEvent, PermissionPendingEvent>
  | (PermissionPendingEvent & { permission: ConductorPendingPermission });

/** Validate the entire event and retain the original object and nested references. */
export function assertConductorSessionEvent(
  event: SessionEvent,
): asserts event is ConductorSessionEvent {
  assertBoundaryValue(event);
}

/** Validate at each mutable re-entry without copying the event array. */
export function assertConductorSessionEvents(
  events: readonly SessionEvent[],
): asserts events is readonly ConductorSessionEvent[] {
  assertBoundaryValue(events);
}
