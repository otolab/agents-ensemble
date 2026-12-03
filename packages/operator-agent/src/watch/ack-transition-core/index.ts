/** One acknowledgement operation; errors, reports, timers and I/O stay outside. */
export const ACK_MAX_RETRIES = 3;
export const ACK_RETRY_DELAY_MS = 5_000;

export type AckPhase = 'idle' | 'attempting' | 'waiting' | 'acknowledged' | 'stopped' | 'exhausted';

export interface AckState {
  readonly phase: AckPhase;
  readonly attempts: number;
  readonly retries: number;
}

export type AckEvent =
  | { readonly type: 'start' }
  | { readonly type: 'ack.succeeded' }
  | { readonly type: 'ack.failed' }
  | { readonly type: 'wait.finished' }
  | { readonly type: 'wait.stopped' };

export type AckEffect =
  | { readonly type: 'acknowledge' }
  | { readonly type: 'notify-and-wait'; readonly retry: number; readonly delayMs: number };

export interface AckTransition {
  readonly state: AckState;
  readonly effects: readonly AckEffect[];
}

export function createAckState(): AckState {
  return { phase: 'idle', attempts: 0, retries: 0 };
}

/** Advance a single operation. Events that do not match its phase are ignored. */
export function stepAck(state: AckState, event: AckEvent): AckTransition {
  if (state.phase === 'idle' && event.type === 'start') {
    return {
      state: { phase: 'attempting', attempts: 1, retries: 0 },
      effects: [{ type: 'acknowledge' }],
    };
  }
  if (state.phase === 'attempting') {
    if (event.type === 'ack.succeeded') {
      return { state: { ...state, phase: 'acknowledged' }, effects: [] };
    }
    if (event.type === 'ack.failed') {
      if (state.retries >= ACK_MAX_RETRIES) {
        return { state: { ...state, phase: 'exhausted' }, effects: [] };
      }
      const retries = state.retries + 1;
      return {
        state: { ...state, phase: 'waiting', retries },
        effects: [{ type: 'notify-and-wait', retry: retries, delayMs: ACK_RETRY_DELAY_MS }],
      };
    }
  }
  if (state.phase === 'waiting') {
    if (event.type === 'wait.stopped') {
      return { state: { ...state, phase: 'stopped' }, effects: [] };
    }
    if (event.type === 'wait.finished') {
      return {
        state: { ...state, phase: 'attempting', attempts: state.attempts + 1 },
        effects: [{ type: 'acknowledge' }],
      };
    }
  }
  return { state, effects: [] };
}
