import {
  DEFAULT_DISPATCH_HOLD_REMINDER_MS,
  createConductorCoreState,
  stepConductorCore,
} from '../transition-core/index.js';
import { stepConductorCore as stepConductorCoreUnchecked } from '../transition-core/conductor-transition-core.js';
import type { ConductorCoreEvent, ConductorCoreState } from '../transition-core/index.js';

/** dispatch hold の operator 向けリマインド間隔（ms）。 */
export { DEFAULT_DISPATCH_HOLD_REMINDER_MS };

/** dispatch hold reminder の poll 間隔（ms）。 */
export const DEFAULT_DISPATCH_HOLD_REMINDER_POLL_MS = 5_000;

export interface DispatchHoldReminderSnapshot {
  hold: boolean;
  heldEventCount: number;
}

export interface DispatchHoldReminderOptions {
  getSnapshot: () => DispatchHoldReminderSnapshot;
  onReminder: (snapshot: DispatchHoldReminderSnapshot) => void;
  reminderIntervalMs?: number;
  pollIntervalMs?: number;
  shutdownSignal?: AbortSignal;
  now?: () => number;
}

export interface DispatchHoldReminderMonitor {
  start(): void;
  stop(): void;
  onHoldChanged(hold: boolean): void;
}

/**
 * dispatch hold が続いている間、一定間隔で operator 向け reminder を発火する。
 * hold の episode は DispatchHoldChange で同期的に更新し、件数は発火時に snapshot から読む。
 */
export function createDispatchHoldReminderMonitor(
  options: DispatchHoldReminderOptions,
): DispatchHoldReminderMonitor {
  const reminderIntervalMs =
    options.reminderIntervalMs ?? DEFAULT_DISPATCH_HOLD_REMINDER_MS;
  const pollIntervalMs =
    options.pollIntervalMs ?? DEFAULT_DISPATCH_HOLD_REMINDER_POLL_MS;
  const now = options.now ?? Date.now;

  let started = false;
  let stopped = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  // The checked boundary normally admits finite numbers only. The monitor's
  // historical public API also accepted non-finite clocks/intervals, including
  // deadlines produced by finite arithmetic overflow. Keep those values solely
  // in this reminder projection and use the same reducer without the checked
  // wrapper until the projection is finite again. Count remains validated by
  // the reducer in both paths; no event or count is synthesized.
  let coreState: ConductorCoreState = {
    ...createConductorCoreState(),
    dispatchHoldReminderIntervalMs: reminderIntervalMs,
  };
  const stepReminder = (event: Extract<ConductorCoreEvent, { type: 'tick' | 'dispatchHold.set' }>) => {
    const nonFinite = (value: number | undefined) => value !== undefined && !Number.isFinite(value);
    const time = event.type === 'tick' ? event.time : coreState.currentTime;
    const compatibility =
      nonFinite(coreState.dispatchHoldReminderIntervalMs) ||
      nonFinite(coreState.currentTime) ||
      nonFinite(coreState.nextDispatchHoldReminderAt) ||
      nonFinite(time) ||
      (time !== undefined && !Number.isFinite(time + coreState.dispatchHoldReminderIntervalMs));
    return (compatibility ? stepConductorCoreUnchecked : stepConductorCore)(coreState, event);
  };

  const observeHold = (hold: boolean): void => {
    if (hold && coreState.dispatchHold) return;
    if (hold) {
      // Sample the start of a new hold episode, as the previous monitor did.
      coreState = stepReminder({ type: 'tick', time: now() }).state;
    }
    coreState = stepReminder({ type: 'dispatchHold.set', enabled: hold }).state;
  };

  const check = (): void => {
    // Count is the live visible-held snapshot at this poll, not a second buffer.
    const snapshot = options.getSnapshot();
    observeHold(snapshot.hold);
    if (!snapshot.hold || coreState.nextDispatchHoldReminderAt === undefined) return;

    const transition = stepReminder({
      type: 'tick', time: now(), heldEventCount: snapshot.heldEventCount,
    });
    const reminder = transition.effects.find(effect =>
      effect.kind === 'action' && effect.action.type === 'dispatchHoldReminder',
    );
    if (!reminder) {
      coreState = transition.state;
      return;
    }

    // The old monitor updates its deadline only after a successful callback.
    // Apply just that update to the current state so callback reentry is kept.
    options.onReminder(snapshot);
    coreState = {
      ...coreState,
      currentTime: transition.state.currentTime,
      nextDispatchHoldReminderAt: transition.state.nextDispatchHoldReminderAt,
    };
  };

  const schedulePoll = (): void => {
    if (stopped || !started) return;
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      check();
      schedulePoll();
    }, pollIntervalMs);
  };

  const stopMonitor = (): void => {
    if (stopped) return;
    stopped = true;
    started = false;
    options.shutdownSignal?.removeEventListener('abort', onAbort);
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
  };

  const onAbort = (): void => {
    stopMonitor();
  };

  return {
    start() {
      if (started || stopped) return;
      started = true;
      options.shutdownSignal?.addEventListener('abort', onAbort, {
        once: true,
      });
      schedulePoll();
    },
    stop() {
      stopMonitor();
    },
    onHoldChanged(hold) {
      observeHold(hold);
    },
  };
}

export function formatDispatchHoldReminderMessage(
  heldEventCount: number,
  reminderIntervalMs: number = DEFAULT_DISPATCH_HOLD_REMINDER_MS,
): string {
  const seconds = Math.round(reminderIntervalMs / 1000);
  const elapsed =
    seconds >= 60 && seconds % 60 === 0
      ? `${seconds / 60} 分`
      : `${seconds} 秒`;
  return `conductor dispatch の保留が ${elapsed} 続いています。held buffer に現在 ${heldEventCount} 件あります。可能であれば set_dispatch_hold({ hold: false }) で解除してください。`;
}
