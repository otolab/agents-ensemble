import { describe, expect, it } from 'vitest';
import {
  createAckState,
  stepAck,
  type AckEvent,
  type AckState,
} from './index.js';

function run(events: readonly AckEvent[]): AckState {
  return events.reduce((state, event) => stepAck(state, event).state, createAckState());
}

const start: AckEvent = { type: 'start' };
const failed: AckEvent = { type: 'ack.failed' };
const succeeded: AckEvent = { type: 'ack.succeeded' };
const finished: AckEvent = { type: 'wait.finished' };
const stopped: AckEvent = { type: 'wait.stopped' };

describe('ack transition core (ContractChecks cases)', () => {
  it('starts one attempt and completes the first successful ack', () => {
    const initial = Object.freeze(createAckState());
    expect(stepAck(initial, start)).toEqual({
      state: { phase: 'attempting', attempts: 1, retries: 0 },
      effects: [{ type: 'acknowledge' }],
    });
    expect(initial).toEqual(createAckState());
    expect(run([start, succeeded])).toEqual({ phase: 'acknowledged', attempts: 1, retries: 0 });
  });

  it('requests notification and a five-second wait after the first failure', () => {
    const state = run([start]);
    expect(stepAck(state, failed)).toEqual({
      state: { phase: 'waiting', attempts: 1, retries: 1 },
      effects: [{ type: 'notify-and-wait', retry: 1, delayMs: 5_000 }],
    });
    expect(stepAck(run([start, failed]), finished)).toEqual({
      state: { phase: 'attempting', attempts: 2, retries: 1 }, effects: [{ type: 'acknowledge' }],
    });
    expect(run([start, failed, stopped])).toEqual({ phase: 'stopped', attempts: 1, retries: 1 });
  });

  it('requests retries two and three with their respective notification numbers', () => {
    expect(stepAck(run([start, failed, finished]), failed)).toEqual({
      state: { phase: 'waiting', attempts: 2, retries: 2 },
      effects: [{ type: 'notify-and-wait', retry: 2, delayMs: 5_000 }],
    });
    expect(stepAck(run([start, failed, finished, failed, finished]), failed)).toEqual({
      state: { phase: 'waiting', attempts: 3, retries: 3 },
      effects: [{ type: 'notify-and-wait', retry: 3, delayMs: 5_000 }],
    });
  });

  it('can succeed after two failures and two completed waits', () => {
    expect(run([start, failed, finished, failed, finished, succeeded])).toEqual({
      phase: 'acknowledged', attempts: 3, retries: 2,
    });
  });

  it('exhausts after four failures and ignores a new start', () => {
    const beforeLast = run([start, failed, finished, failed, finished, failed, finished]);
    const exhausted = stepAck(beforeLast, failed);
    expect(exhausted).toEqual({
      state: { phase: 'exhausted', attempts: 4, retries: 3 }, effects: [],
    });
    expect(stepAck(exhausted.state, start)).toEqual({ state: exhausted.state, effects: [] });
  });

  it('ignores out-of-phase events without requesting work', () => {
    const waiting = run([start, failed]);
    expect(stepAck(waiting, succeeded)).toEqual({ state: waiting, effects: [] });
    const attempting = run([start]);
    expect(stepAck(attempting, stopped)).toEqual({ state: attempting, effects: [] });
  });
});
