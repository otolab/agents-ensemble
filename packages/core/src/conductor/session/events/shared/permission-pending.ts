import type { PendingPermission } from '../../../../permission/pending-permission.js';
import type { PermissionBrief } from '../../../../permission/permission-brief.js';

/** `SessionEvent.permission.pending` の payload。 */
export interface PermissionPendingConductorPayload {
  permission: PendingPermission;
  /** Operator-facing worker label; `workerId` remains the harness identifier. */
  worker?: string;
  /** Structured decision context; generated from params if omitted by callers. */
  brief?: PermissionBrief;
  /** worker / tool / operation / request id を含む operator 向け要約。 */
  operatorSummary?: string;
  /** The raw title is a display copy with a possible input frame removed. */
  rawIsFrameRedacted?: true;
  /** The request-level input metadata was removed from the display copy. */
  rawIsInputRedacted?: true;
  /** Availability can change; use the tool with this pending id to recheck. */
  inputRetrieval?: {
    tool: 'get_permission_input';
    pendingId: string;
    statusAtNotification: 'available' | 'unavailable';
  };
}

/** `SessionLogEvent.permission.pending` の payload（オペレータ向けラベル付き）。 */
export interface PermissionPendingHarnessPayload
  extends PermissionPendingConductorPayload {
  /** worker kind など、オペレータ向けの短いラベル。 */
  workerLabel: string;
}
