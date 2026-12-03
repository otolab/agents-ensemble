import { assertBoundaryValue } from './transition-core/boundary-value.js';
import type { ConductorRecoveryFailureClass } from './conductor-recovery-inbox.js';

export interface SendAttemptOutcome {
  readonly completed: boolean;
  readonly failureClass?: ConductorRecoveryFailureClass;
  readonly agentAvailable?: boolean;
  readonly requiresConfirmation?: boolean;
}

const failureClasses = new Set<ConductorRecoveryFailureClass>([
  'auth', 'transport', 'provider_error', 'cancelled', 'send_rejected', 'incomplete_status',
]);

/** Validate caller-supplied control only, never the shared send payload. */
export function assertSendAttemptOutcome(outcome: SendAttemptOutcome): void {
  assertBoundaryValue(outcome);
  if (
    Object.keys(outcome).some(key => !['completed', 'failureClass', 'agentAvailable', 'requiresConfirmation'].includes(key)) ||
    typeof outcome.completed !== 'boolean' ||
    (outcome.failureClass !== undefined && !failureClasses.has(outcome.failureClass)) ||
    (outcome.agentAvailable !== undefined && typeof outcome.agentAvailable !== 'boolean') ||
    (outcome.requiresConfirmation !== undefined && typeof outcome.requiresConfirmation !== 'boolean')
  ) {
    throw new TypeError('Invalid conductor send control state or outcome.');
  }
}
