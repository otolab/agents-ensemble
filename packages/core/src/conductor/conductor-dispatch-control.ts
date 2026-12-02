import { assertBoundaryValue } from './transition-core/boundary-value.js';
import { applySendResultLifecycle } from './transition-core/conductor-transition-core.js';
import type { ConductorRecoveryFailureClass } from './conductor-recovery-inbox.js';

/** Payload-free control projection. The caller's actual payload is not stored here. */
export interface SendAttemptControl {
  readonly lease: { readonly id: number; readonly attemptId: string; readonly kind: 'send' };
  readonly agentAvailable: boolean;
  readonly attentionAttemptId?: string;
  readonly lastFailureClass?: ConductorRecoveryFailureClass;
}

export interface SendAttemptOutcome {
  readonly completed: boolean;
  readonly failureClass?: ConductorRecoveryFailureClass;
  readonly agentAvailable?: boolean;
  readonly requiresConfirmation?: boolean;
}

const failureClasses = new Set<ConductorRecoveryFailureClass>([
  'auth', 'transport', 'provider_error', 'cancelled', 'send_rejected', 'incomplete_status',
]);

function validateBoundary(value: unknown): void {
  assertBoundaryValue(value);
}

function optionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function optionalFailureClass(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && failureClasses.has(value as ConductorRecoveryFailureClass));
}

/** Validate the entire control input and output, never the unrelated caller payload. */
export function settleSendAttemptControl(
  state: SendAttemptControl,
  outcome: SendAttemptOutcome,
): Omit<SendAttemptControl, 'lease'> {
  validateBoundary(state);
  validateBoundary(outcome);
  if (
    Object.keys(state).some(key => !['lease', 'agentAvailable', 'attentionAttemptId', 'lastFailureClass'].includes(key)) ||
    Object.keys(state.lease).some(key => !['kind', 'id', 'attemptId'].includes(key)) ||
    state.lease.kind !== 'send' || !Number.isSafeInteger(state.lease.id) || state.lease.id < 1 ||
    typeof state.lease.attemptId !== 'string' || !state.lease.attemptId ||
    typeof state.agentAvailable !== 'boolean' ||
    (state.attentionAttemptId !== undefined && typeof state.attentionAttemptId !== 'string') ||
    !optionalFailureClass(state.lastFailureClass) ||
    Object.keys(outcome).some(key => !['completed', 'failureClass', 'agentAvailable', 'requiresConfirmation'].includes(key)) ||
    typeof outcome.completed !== 'boolean' || !optionalFailureClass(outcome.failureClass) ||
    !optionalBoolean(outcome.agentAvailable) || !optionalBoolean(outcome.requiresConfirmation)
  ) {
    throw new TypeError('Invalid conductor send control state or outcome.');
  }
  const { lease, ...current } = state;
  const next = applySendResultLifecycle(current, { attemptId: lease.attemptId, ...outcome });
  validateBoundary(next);
  return next;
}
