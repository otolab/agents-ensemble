import { describe, expect, it } from 'vitest';
import { assertSendAttemptOutcome, type SendAttemptOutcome } from './conductor-dispatch-control.js';
import { createConductorCoreState, stepConductorCore } from './transition-core/index.js';

describe('payload-independent send control', () => {
  it.each<SendAttemptOutcome>([
    { completed: true },
    { completed: false, failureClass: 'transport' },
    { completed: false, failureClass: 'send_rejected', agentAvailable: false },
    { completed: false, failureClass: 'cancelled', requiresConfirmation: false },
  ])('settles transferred control like the original send lease: $completed', (outcome) => {
    const payload = { value: -0, optional: undefined };
    const requested = stepConductorCore(createConductorCoreState(), {
      type: 'send.requested', attemptId: '1', id: 1, payload,
    });
    const direct = stepConductorCore(requested.state, {
      type: 'send.result', attemptId: '1', ...outcome,
    });
    const transferred = stepConductorCore(requested.state, {
      type: 'send.transferControl', attemptId: '1',
    });
    expect(transferred.state.lease).toEqual({ kind: 'send', id: 1, attemptId: '1', controlOnly: true });
    payload.value = Infinity;
    const result = stepConductorCore(transferred.state, {
      type: 'send.result', attemptId: '1', ...outcome,
    });
    expect(result.state).toEqual(direct.state);
    expect(result.effects).toEqual(direct.effects);
    expect(Object.hasOwn(payload, 'optional')).toBe(true);
  });

  it('validates caller outcome without inspecting a payload', () => {
    expect(() => assertSendAttemptOutcome({ completed: true })).not.toThrow();
    expect(() => assertSendAttemptOutcome({
      completed: true, agentAvailable: 'yes',
    } as unknown as SendAttemptOutcome)).toThrow();
    expect(() => assertSendAttemptOutcome({
      completed: true, extra: 1,
    } as unknown as SendAttemptOutcome)).toThrow();
  });
});
