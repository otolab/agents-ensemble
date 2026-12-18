import * as conductor from './conductor-transition-core.js';
import * as inbox from './conductor-inbox-transition-core.js';
import { assertBoundaryValue } from './boundary-value.js';
export type { ConductorSessionEvent, ConductorPendingPermission } from '../session/conductor-session-event.js';

/** Validate at every public boundary crossing, without cloning caller values. */
function checked<Args extends unknown[], Result>(
  fn: (...args: Args) => Result,
): (...args: Args) => Result {
  return (...args) => {
    validateValue(args);
    const result = fn(...args);
    validateValue(result);
    return result;
  };
}

function validateValue(value: unknown): void {
  assertBoundaryValue(value);
}

export const DEFAULT_DISPATCH_HOLD_REMINDER_MS = conductor.DEFAULT_DISPATCH_HOLD_REMINDER_MS;
export const autonomousTurnsAfterConductorBatchCore = checked(conductor.autonomousTurnsAfterConductorBatchCore);
export const autonomousTurnsAfterConductorSendCore = checked(conductor.autonomousTurnsAfterConductorSendCore);
export const canDispatchConductorCore = checked(conductor.canDispatchConductorCore);
export const canDispatchConductorSendCore = checked(conductor.canDispatchConductorSendCore);
export const canTriggerConductorDispatchCore = checked(conductor.canTriggerConductorDispatchCore);
export const countWorkerOutcomesInBatchCore = checked(conductor.countWorkerOutcomesInBatchCore);
export const createConductorCoreState = checked(conductor.createConductorCoreState);
export const dispatchBatchStateAfterSendCore = checked(conductor.dispatchBatchStateAfterSendCore);
export const dispatchStateFromCore = checked(conductor.dispatchStateFromCore);
export const eventSourceKeyCore = checked(conductor.eventSourceKeyCore);
export const isConductorDispatchCompletedCore = checked(conductor.isConductorDispatchCompletedCore);
export const isImmediateDispatchSourceCore = checked(conductor.isImmediateDispatchSourceCore);
export const isMaxTurnsLimitedCore = checked(conductor.isMaxTurnsLimitedCore);
export const isTriggerSessionEventCore = checked(conductor.isTriggerSessionEventCore);
export const markContinuationConsumedCore = checked(conductor.markContinuationConsumedCore);
export const resolveIssueLoopStopReasonCore = checked(conductor.resolveIssueLoopStopReasonCore);
export const selectConductorDispatchBatchCore = checked(conductor.selectConductorDispatchBatchCore);
export const selectDispatchBatchCore = checked(conductor.selectDispatchBatchCore);
export const sessionEventDispatchModeCore = checked(conductor.sessionEventDispatchModeCore);
export const shouldStopIssueLoopCore = checked(conductor.shouldStopIssueLoopCore);
export const stepConductorCore = checked(conductor.stepConductorCore);

export {
  assertBoundaryValue,
  BoundaryValueError,
  decodeBoundaryValue,
  encodeBoundaryValue,
} from './boundary-value.js';
export type {
  BoundaryCompatible,
  BoundaryPayload,
  BoundaryRoot,
  BoundaryValue,
  BoundaryWire,
  BoundaryWireEntry,
  BoundaryWireNode,
  BoundaryWireSequence,
} from './boundary-value.js';
export type {
  ConductorCoreAction,
  ConductorCoreDispatchBatchState,
  ConductorCoreEffect,
  ConductorCoreEvent,
  ConductorCoreLease,
  ConductorCoreObservation,
  OperatorStartData,
  OperatorStartEffect,
  OperatorStartMember,
  OperatorStartObservation,
  ConductorCoreState,
  ConductorCoreTransition,
  ConductorSendOutcome,
  CursorBootstrapProjection,
  DispatchBatch,
  DispatchScheduleOptions,
  IssueLoopStopInput,
  IssueLoopStopReason,
  SelectDispatchBatchInput,
  SelectDispatchBatchResult,
} from './conductor-transition-core.js';

export const createConductorInboxCoreState = checked(inbox.createConductorInboxCoreState);
export const stepConductorInboxCore = checked(inbox.stepConductorInboxCore);
export type {
  ConductorInboxBatch,
  ConductorInboxBatchStatus,
  ConductorInboxCoreAction,
  ConductorInboxCoreEffect,
  ConductorInboxCoreEvent,
  ConductorInboxCoreObservation,
  ConductorInboxCoreState,
  ConductorInboxCoreTransition,
  ConductorInboxHoldClass,
  ConductorInboxItem,
  ConductorInboxStopGate,
  ConductorInboxStopGateKind,
} from './conductor-inbox-transition-core.js';
