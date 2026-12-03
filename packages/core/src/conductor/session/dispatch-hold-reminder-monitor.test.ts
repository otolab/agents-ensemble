import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDispatchHoldReminderMonitor,
  DEFAULT_DISPATCH_HOLD_REMINDER_MS,
  DEFAULT_DISPATCH_HOLD_REMINDER_POLL_MS,
  formatDispatchHoldReminderMessage,
} from './dispatch-hold-reminder-monitor.js';

describe('createDispatchHoldReminderMonitor', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reminds after the configured interval with the current held event count', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let hold = false;
    let heldEventCount = 0;
    const reminders: number[] = [];
    const monitor = createDispatchHoldReminderMonitor({
      getSnapshot: () => ({ hold, heldEventCount }),
      onReminder: ({ heldEventCount: count }) => reminders.push(count),
      reminderIntervalMs: 5_000,
      pollIntervalMs: 1_000,
    });

    monitor.start();
    hold = true;
    monitor.onHoldChanged(true);
    heldEventCount = 3;
    vi.advanceTimersByTime(4_999);
    expect(reminders).toEqual([]);

    heldEventCount = 4;
    vi.advanceTimersByTime(1);
    monitor.stop();

    expect(reminders).toEqual([4]);
  });

  it('repeats reminders while the same hold episode continues', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const snapshot = { hold: true, heldEventCount: 2 };
    const reminders: number[] = [];
    const monitor = createDispatchHoldReminderMonitor({
      getSnapshot: () => snapshot,
      onReminder: ({ heldEventCount }) => reminders.push(heldEventCount),
      reminderIntervalMs: 5_000,
      pollIntervalMs: 1_000,
    });

    monitor.start();
    monitor.onHoldChanged(true);
    vi.advanceTimersByTime(5_000);
    snapshot.heldEventCount = 7;
    vi.advanceTimersByTime(5_000);
    monitor.stop();

    expect(reminders).toEqual([2, 7]);
  });

  it('resets reminder timing on release and starts a new episode on re-hold', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let hold = false;
    const reminders: number[] = [];
    const monitor = createDispatchHoldReminderMonitor({
      getSnapshot: () => ({ hold, heldEventCount: 1 }),
      onReminder: ({ heldEventCount }) => reminders.push(heldEventCount),
      reminderIntervalMs: 5_000,
      pollIntervalMs: 1_000,
    });

    monitor.start();
    hold = true;
    monitor.onHoldChanged(true);
    vi.advanceTimersByTime(4_000);
    hold = false;
    monitor.onHoldChanged(false);
    vi.advanceTimersByTime(10_000);

    hold = true;
    monitor.onHoldChanged(true);
    vi.advanceTimersByTime(4_999);
    expect(reminders).toEqual([]);
    vi.advanceTimersByTime(1);
    monitor.stop();

    expect(reminders).toEqual([1]);
  });

  it('retains callback reentry but commits the old poll deadline after notification', () => {
    vi.useFakeTimers();
    let clock = 0;
    let hold = true;
    const reminders: number[] = [];
    const monitor = createDispatchHoldReminderMonitor({
      now: () => clock,
      getSnapshot: () => ({ hold, heldEventCount: reminders.length + 2 }),
      onReminder: ({ heldEventCount }) => {
        reminders.push(heldEventCount);
        if (reminders.length === 1) {
          hold = false;
          monitor.onHoldChanged(false);
          clock = 100;
          hold = true;
          monitor.onHoldChanged(true);
        }
      },
      reminderIntervalMs: 5,
      pollIntervalMs: 1,
    });
    monitor.start();
    monitor.onHoldChanged(true);
    clock = 5;
    vi.advanceTimersByTime(1);
    expect(reminders).toEqual([2]);
    clock = 10;
    vi.advanceTimersByTime(1);
    expect(reminders).toEqual([2, 3]);
    monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not advance or reschedule after a reminder callback throws', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onReminder = vi.fn(() => { throw new Error('reminder failed'); });
    const monitor = createDispatchHoldReminderMonitor({
      getSnapshot: () => ({ hold: true, heldEventCount: 1 }),
      onReminder,
      reminderIntervalMs: 5,
      pollIntervalMs: 1,
    });
    monitor.start();
    monitor.onHoldChanged(true);
    expect(() => vi.advanceTimersByTime(5)).toThrow('reminder failed');
    expect(onReminder).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    monitor.start(); // A started monitor does not silently restart after the exception.
    expect(vi.getTimerCount()).toBe(0);
    monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid snapshot count %s at the reducer boundary', (heldEventCount) => {
    vi.useFakeTimers();
    const monitor = createDispatchHoldReminderMonitor({
      getSnapshot: () => ({ hold: true, heldEventCount }),
      onReminder: vi.fn(),
      reminderIntervalMs: 5,
      pollIntervalMs: 1,
    });
    monitor.start();
    monitor.onHoldChanged(true);
    expect(() => vi.advanceTimersByTime(1)).toThrow('Invalid dispatch hold reminder count');
    monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { interval: NaN, expected: [1, 1] },
    { interval: Infinity, expected: [] },
    { interval: -Infinity, expected: [1, 1] },
  ])('preserves the historical behavior for interval $interval', ({ interval, expected }) => {
    vi.useFakeTimers();
    let clock = 0;
    const reminders: number[] = [];
    const monitor = createDispatchHoldReminderMonitor({
      now: () => clock,
      getSnapshot: () => ({ hold: true, heldEventCount: 1 }),
      onReminder: ({ heldEventCount }) => reminders.push(heldEventCount),
      reminderIntervalMs: interval,
      pollIntervalMs: 1,
    });
    monitor.start();
    monitor.onHoldChanged(true);
    clock = 1; vi.advanceTimersByTime(1);
    clock = 2; vi.advanceTimersByTime(1);
    expect(reminders).toEqual(expected);
    monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still validates the real snapshot count on the non-finite compatibility path', () => {
    vi.useFakeTimers();
    const monitor = createDispatchHoldReminderMonitor({
      getSnapshot: () => ({ hold: true, heldEventCount: -1 }),
      onReminder: vi.fn(),
      reminderIntervalMs: Infinity,
      pollIntervalMs: 1,
    });
    monitor.start(); monitor.onHoldChanged(true);
    expect(() => vi.advanceTimersByTime(1)).toThrow('Invalid dispatch hold reminder count');
    monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves NaN comparisons and returns to finite deadlines on a later tick', () => {
    vi.useFakeTimers();
    let clock = 0;
    let count = 1;
    const reminders: number[] = [];
    const monitor = createDispatchHoldReminderMonitor({
      now: () => clock,
      getSnapshot: () => ({ hold: true, heldEventCount: count }),
      onReminder: ({ heldEventCount }) => reminders.push(heldEventCount),
      reminderIntervalMs: 5,
      pollIntervalMs: 1,
    });
    monitor.start();
    monitor.onHoldChanged(true);
    clock = NaN; vi.advanceTimersByTime(1); // NaN < 5 is false; deadline becomes NaN.
    count = 2; clock = 1; vi.advanceTimersByTime(1); // 1 < NaN is false; deadline becomes 6.
    count = 3; clock = 5; vi.advanceTimersByTime(1);
    expect(reminders).toEqual([1, 2]);
    clock = 6; vi.advanceTimersByTime(1);
    expect(reminders).toEqual([1, 2, 3]);
    monitor.stop();
  });

  it('preserves positive and negative infinite tick comparisons', () => {
    vi.useFakeTimers();
    let clock = 0;
    const reminders: number[] = [];
    let count = 0;
    const monitor = createDispatchHoldReminderMonitor({
      now: () => clock,
      getSnapshot: () => ({ hold: true, heldEventCount: ++count }),
      onReminder: ({ heldEventCount }) => reminders.push(heldEventCount),
      reminderIntervalMs: 5,
      pollIntervalMs: 1,
    });
    monitor.start();
    monitor.onHoldChanged(true);
    clock = -Infinity; vi.advanceTimersByTime(1);
    clock = 5; vi.advanceTimersByTime(1);
    clock = Infinity; vi.advanceTimersByTime(1);
    clock = 100; vi.advanceTimersByTime(1);
    clock = Infinity; vi.advanceTimersByTime(1);
    expect(reminders).toEqual([2, 3, 5]);
    monitor.stop();
  });

  it.each([
    { clock: Number.MAX_VALUE, interval: Number.MAX_VALUE, expected: [] },
    { clock: -Number.MAX_VALUE, interval: -Number.MAX_VALUE, expected: [1] },
  ])('preserves a deadline overflowing from finite inputs', ({ clock: initial, interval, expected }) => {
    vi.useFakeTimers();
    let clock = initial;
    const reminders: number[] = [];
    const monitor = createDispatchHoldReminderMonitor({
      now: () => clock,
      getSnapshot: () => ({ hold: true, heldEventCount: 1 }),
      onReminder: ({ heldEventCount }) => reminders.push(heldEventCount),
      reminderIntervalMs: interval,
      pollIntervalMs: 1,
    });
    monitor.start();
    monitor.onHoldChanged(true);
    clock = 0; vi.advanceTimersByTime(1);
    expect(reminders).toEqual(expected);
    monitor.stop();
  });

  it('retains reentrant changes and post-callback ordering across non-finite time', () => {
    vi.useFakeTimers();
    let clock = 0;
    let hold = true;
    let calls = 0;
    const monitor = createDispatchHoldReminderMonitor({
      now: () => clock,
      getSnapshot: () => ({ hold, heldEventCount: 1 }),
      onReminder: () => {
        calls++;
        if (calls === 1) {
          hold = false; monitor.onHoldChanged(false);
          clock = NaN;
          hold = true; monitor.onHoldChanged(true);
        }
      },
      reminderIntervalMs: 5,
      pollIntervalMs: 1,
    });
    monitor.start(); monitor.onHoldChanged(true);
    clock = 5; vi.advanceTimersByTime(1);
    clock = 9; vi.advanceTimersByTime(1);
    expect(calls).toBe(1);
    clock = 10; vi.advanceTimersByTime(1);
    expect(calls).toBe(2);
    monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves thrown callback and timer cleanup on a non-finite tick', () => {
    vi.useFakeTimers();
    let clock = 0;
    const monitor = createDispatchHoldReminderMonitor({
      now: () => clock,
      getSnapshot: () => ({ hold: true, heldEventCount: 1 }),
      onReminder: () => { throw new Error('non-finite reminder failed'); },
      reminderIntervalMs: 5,
      pollIntervalMs: 1,
    });
    monitor.start(); monitor.onHoldChanged(true);
    clock = NaN;
    expect(() => vi.advanceTimersByTime(1)).toThrow('non-finite reminder failed');
    expect(vi.getTimerCount()).toBe(0);
    monitor.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the documented default interval and message', () => {
    expect(DEFAULT_DISPATCH_HOLD_REMINDER_MS).toBe(1_800_000);
    expect(DEFAULT_DISPATCH_HOLD_REMINDER_POLL_MS).toBe(5_000);
    expect(formatDispatchHoldReminderMessage(3)).toContain('30 分');
    expect(formatDispatchHoldReminderMessage(3)).toContain('3 件');
    expect(formatDispatchHoldReminderMessage(3)).toContain(
      'set_dispatch_hold({ hold: false })',
    );
  });
});
