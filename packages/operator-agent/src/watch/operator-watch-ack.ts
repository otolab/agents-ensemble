import {
  ACK_MAX_RETRIES,
  ACK_RETRY_DELAY_MS,
  createAckState,
  stepAck,
} from './ack-transition-core/index.js';

export const OPERATOR_WATCH_ACK_RETRY_DELAY_MS = ACK_RETRY_DELAY_MS;
export const OPERATOR_WATCH_ACK_MAX_RETRIES = ACK_MAX_RETRIES;

export type OperatorWatchAcknowledgementRetryResult =
  | {
      status: 'acknowledged';
      attempts: number;
      retries: number;
    }
  | {
      status: 'stopped';
      attempts: number;
      retries: number;
    }
  | {
      status: 'exhausted';
      attempts: number;
      retries: number;
      error: unknown;
    };

export async function retryOperatorWatchAcknowledgement(
  acknowledge: () => Promise<void>,
  waitBeforeRetry: (delayMs: number) => Promise<boolean>,
  onRetry: (retryNumber: number) => void = () => {},
): Promise<OperatorWatchAcknowledgementRetryResult> {
  let transition = stepAck(createAckState(), { type: 'start' });
  let lastError: unknown;

  while (true) {
    const { state, effects } = transition;
    const effect = effects[0];
    if (effect?.type === 'acknowledge') {
      let succeeded = false;
      try {
        await acknowledge();
        succeeded = true;
      } catch (error) {
        lastError = error;
      }
      transition = stepAck(state, { type: succeeded ? 'ack.succeeded' : 'ack.failed' });
    } else if (effect?.type === 'notify-and-wait') {
      onRetry(effect.retry);
      const stopped = await waitBeforeRetry(effect.delayMs);
      transition = stepAck(state, { type: stopped ? 'wait.stopped' : 'wait.finished' });
    } else if (state.phase === 'acknowledged' || state.phase === 'stopped') {
      return { status: state.phase, attempts: state.attempts, retries: state.retries };
    } else if (state.phase === 'exhausted') {
      return { status: 'exhausted', attempts: state.attempts, retries: state.retries, error: lastError };
    } else {
      throw new Error('Invalid acknowledgement transition');
    }
  }
}
