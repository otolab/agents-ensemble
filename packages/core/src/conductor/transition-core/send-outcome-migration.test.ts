import { describe, expect, it } from 'vitest';
import { createConductorCoreState, stepConductorCore } from './index.js';

describe('send outcome and reconnect local projection', () => {
  it.each(['completed', 'failed', 'unknown'] as const)(
    'records a matching %s result, but rejects a different attempt', (outcome) => {
      const initial = createConductorCoreState();
      expect(initial.agentStatus).toBe('unknown');
      const leased = stepConductorCore(initial, {
        type: 'send.requested', attemptId: 'send-1', id: 1, payload: null,
      }).state;
      const stale = stepConductorCore(leased, { type: 'send.result', attemptId: 'other', outcome });
      expect(stale.state).toBe(leased);
      expect(stale.effects).toEqual([]);
      const accepted = stepConductorCore(leased, { type: 'send.result', attemptId: 'send-1', outcome });
      expect(accepted.state.lease).toBeUndefined();
      expect(accepted.state.agentStatus).toBe(outcome === 'completed' ? 'succeeded' : 'failed');
      expect(accepted.effects).toEqual([{ kind: 'observation', observation: {
        type: 'send.result', attemptId: 'send-1', outcome, completed: outcome === 'completed',
      } }]);
    },
  );

  it('only accepts the correlated reconnect and never treats success as delivery', () => {
    const failed = createConductorCoreState({ agentStatus: 'failed' });
    expect(stepConductorCore(failed, { type: 'agent.availability', available: true }).state).toBe(failed);
    expect(stepConductorCore(failed, { type: 'send.requested', attemptId: 'send', id: 1, payload: null }).effects).toEqual([]);
    const reconnecting = stepConductorCore(failed, { type: 'reconnect.requested', attemptId: 'reconnect', id: 2 }).state;
    expect(stepConductorCore(reconnecting, { type: 'reconnect.result', attemptId: 'stale', succeeded: true }).state).toBe(reconnecting);
    const reconnected = stepConductorCore(reconnecting, { type: 'reconnect.result', attemptId: 'reconnect', succeeded: true });
    expect(reconnected.state.agentStatus).toBe('unknown');
    expect(reconnected.effects).toEqual([{ kind: 'observation', observation: {
      type: 'reconnect.result', attemptId: 'reconnect', succeeded: true,
    } }]);
    expect(stepConductorCore(reconnected.state, { type: 'send.requested', attemptId: 'send', id: 3, payload: null }).effects).toHaveLength(1);
  });

  it('records a failed reconnect as failed', () => {
    const reconnecting = stepConductorCore(createConductorCoreState(), {
      type: 'reconnect.requested', attemptId: 'r', id: 1,
    }).state;
    const result = stepConductorCore(reconnecting, { type: 'reconnect.result', attemptId: 'r', succeeded: false });
    expect(result.state.agentStatus).toBe('failed');
    expect(stepConductorCore(result.state, { type: 'send.requested', attemptId: 's', id: 2, payload: null }).effects).toEqual([]);
  });
});
