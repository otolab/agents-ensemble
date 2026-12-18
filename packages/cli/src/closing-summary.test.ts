import { describe, expect, it } from 'vitest';
import type { ConductorSessionResult } from '@agents-ensemble/core';
import { closingFromError, formatClosingSummary } from './closing-summary.js';
import { issueCommandExitCode } from './issue-command.js';
import { runCommandExitCode } from './run-command.js';

type Closing = NonNullable<ConductorSessionResult['closing']>;
const closing: Closing = {
  state: { reason: 'autonomous-turn-limit', startedAt: 10, deadline: 60_010 },
  operatorQueue: 1, operatorHeld: 2,
  retainedBatches: [{ batchId: 'batch-1', status: 'deliveryUnknown', operatorInputCount: 1 }],
  unsentAttention: [{ id: 'batch-2', eventCount: 3, operatorInputCount: 1 }],
  recoverySnapshots: 1, recoveryInputCount: 1,
  workerInstructions: { resident: 2, attaching: 1 },
  workerInstructionsBeforeTeardown: { resident: 1, attaching: 0 },
  workerStop: { targeted: 1, confirmed: 1, unconfirmed: 0, timedOut: false, initializationConfirmed: true },
  connectionClose: 'confirmed', teardownConfirmed: true,
};

describe('autonomous-turn-limit CLI result', () => {
  it.each([issueCommandExitCode, runCommandExitCode])('requires all stop and close receipts', exitCode => {
    expect(exitCode({ stopReason: 'completed', closing })).toBe(0);
    expect(exitCode({ stopReason: 'completed', closing: { ...closing, workerStop: undefined } })).toBe(2);
    expect(exitCode({ stopReason: 'completed', closing: { ...closing, workerStop: { ...closing.workerStop!, timedOut: true } } })).toBe(2);
    expect(exitCode({ stopReason: 'completed', closing: { ...closing, workerStop: { ...closing.workerStop!, unconfirmed: 1, confirmed: 0 } } })).toBe(2);
    expect(exitCode({ stopReason: 'completed', closing: { ...closing, workerStop: { ...closing.workerStop!, initializationConfirmed: false } } })).toBe(2);
    expect(exitCode({ stopReason: 'completed', closing: { ...closing, connectionClose: 'unconfirmed' } })).toBe(2);
    expect(exitCode({ stopReason: 'completed', closing: { ...closing, teardownConfirmed: false } })).toBe(2);
    expect(exitCode({ stopReason: 'error', closing })).toBe(2);
    expect(exitCode({ stopReason: 'completed' })).toBe(0);
    expect(exitCode({ stopReason: 'error' })).toBe(2);
  });

  it('preserves closing on AggregateError without changing unrelated errors', () => {
    const error = new AggregateError([new Error('private content')], 'failed');
    Object.defineProperty(error, 'closing', { value: closing });
    expect(closingFromError(error)).toBe(closing);
    expect(closingFromError(new Error('ordinary failure'))).toBeUndefined();
    // The CLI catch treats this exception as exit 2 regardless of receipts.
    expect(closingFromError(error)).toBeDefined();
  });

  it('reports an unavailable snapshot without inventing counts', () => {
    const error = new AggregateError([], 'failure');
    Object.defineProperty(error, 'closing', { value: { state: closing.state, snapshotUnavailable: true, connectionClose: 'unconfirmed', teardownConfirmed: false } });
    const metadata = closingFromError(error);
    expect(metadata).toBeDefined();
    const text = formatClosingSummary(metadata!);
    expect(text).toContain('所在 snapshot: 取得不能');
    expect(text).toContain('worker stop: 未確認');
    expect(text).not.toContain('queue=0');
  });

  it('prints ownership metadata without copying body fields, distinguishing time and unknown', () => {
    const withBodies = { ...closing, operatorText: 'secret-operator', permissionInput: 'secret-permission', stopResponse: 'secret-stop' };
    const text = formatClosingSummary(withBodies);
    expect(text).toContain('teardown 前 snapshot: operator queue=1, held=2');
    expect(text).toContain('id=batch-1 status=deliveryUnknown');
    expect(text).toContain('id=batch-2 events=3');
    expect(text).toContain('gate 時点');
    expect(text).toContain('teardown 前の未実行 worker 指示: resident=1, attaching=0');
    expect(text).toContain('process-local');
    expect(text).not.toContain('secret-');
  });
});
