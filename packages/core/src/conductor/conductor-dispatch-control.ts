import { assertBoundaryValue } from './transition-core/boundary-value.js';
import type { ConductorRecoveryFailureClass } from './conductor-recovery-inbox.js';
import type { ConductorSendOutcome } from './transition-core/conductor-transition-core.js';

export interface SendAttemptOutcome {
  readonly outcome: ConductorSendOutcome;
  readonly failureClass?: ConductorRecoveryFailureClass;
}

const failureClasses = new Set<ConductorRecoveryFailureClass>([
  'auth', 'transport', 'provider_error', 'cancelled', 'send_rejected', 'incomplete_status',
]);

/** Validate caller-supplied control only, never the shared send payload. */
export function assertSendAttemptOutcome(outcome: SendAttemptOutcome): void {
  assertBoundaryValue(outcome);
  if (
    Object.keys(outcome).some(key => !['outcome', 'failureClass'].includes(key)) ||
    !['completed', 'failed', 'unknown'].includes(outcome.outcome) ||
    (outcome.failureClass !== undefined && !failureClasses.has(outcome.failureClass))
  ) {
    throw new TypeError('Invalid conductor send control state or outcome.');
  }
}
