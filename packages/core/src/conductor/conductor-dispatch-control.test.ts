import { describe, expect, it } from 'vitest';
import { settleSendAttemptControl, type SendAttemptControl, type SendAttemptOutcome } from './conductor-dispatch-control.js';
import { createConductorCoreState, stepConductorCore } from './transition-core/index.js';

const attempt: SendAttemptControl = {
  lease: { kind: 'send', id: 1, attemptId: '1' },
  agentAvailable: true,
};

describe('payload-independent send control', () => {
  it.each<SendAttemptOutcome>([
    { completed: true },
    { completed: false, failureClass: 'transport' },
    { completed: false, failureClass: 'send_rejected', agentAvailable: false },
    { completed: false, failureClass: 'cancelled', requiresConfirmation: false },
  ])('agrees with send.result on the control projection: $completed', (outcome) => {
    const payload = { value: -0, optional: undefined };
    const requested = stepConductorCore(createConductorCoreState(), {
      type: 'send.requested', attemptId: '1', id: 1, payload,
    });
    const result = stepConductorCore(requested.state, {
      type: 'send.result', attemptId: '1', ...outcome,
    });
    const control = settleSendAttemptControl(attempt, outcome);
    expect(control.agentAvailable).toBe(result.state.agentAvailable);
    expect(control.attentionAttemptId).toBe(result.state.attentionAttemptId);
    expect(control.lastFailureClass).toBe(result.state.lastFailureClass);
    expect(result.state.lease).toBeUndefined();
    expect(Object.is(payload.value, -0)).toBe(true);
    expect(Object.hasOwn(payload, 'optional')).toBe(true);
  });

  it('rejects invalid or extra fields rather than accepting a payload in control state', () => {
    expect(() => settleSendAttemptControl({
      ...attempt, lease: { ...attempt.lease, id: Infinity },
    }, { completed: true })).toThrow();
    expect(() => settleSendAttemptControl({
      ...attempt, payload: { value: 1 },
    } as SendAttemptControl, { completed: true })).toThrow();
    expect(() => settleSendAttemptControl(attempt, {
      completed: true, agentAvailable: 'yes',
    } as unknown as SendAttemptOutcome)).toThrow();
  });
});
