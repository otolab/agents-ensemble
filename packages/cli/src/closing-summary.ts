import type { ConductorSessionResult } from '@agents-ensemble/core';

type Closing = NonNullable<ConductorSessionResult['closing']>;
type ClosingUnavailable = Pick<Closing, 'state' | 'workerStop' | 'connectionClose' | 'teardownConfirmed'> & { snapshotUnavailable: true };
type ClosingMetadata = Closing | ClosingUnavailable;
type ExitResult = Pick<ConductorSessionResult, 'stopReason'> & Partial<Pick<ConductorSessionResult, 'closing'>>;

/** Stop response and connection close are independent receipts. */
export function closingExitCode(result: ExitResult): number {
  if (result.stopReason === 'error') return 2;
  const closing = result.closing;
  if (!closing) return 0;
  const stop = closing.workerStop;
  return stop && !stop.timedOut && stop.initializationConfirmed &&
    stop.unconfirmed === 0 && stop.confirmed === stop.targeted &&
    closing.connectionClose === 'confirmed' && closing.teardownConfirmed ? 0 : 2;
}

/** Only errors explicitly carrying this session's closing snapshot use exit 2. */
export function closingFromError(error: unknown): ClosingMetadata | undefined {
  if (!(error instanceof AggregateError)) return undefined;
  const closing = (error as AggregateError & { closing?: ClosingMetadata }).closing;
  return closing?.state?.reason === 'autonomous-turn-limit' ? closing : undefined;
}

function safeId(value: string): string {
  return /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : '[invalid-id]';
}

/** Metadata only: no operator input, permission input or worker response text. */
export function formatClosingSummary(closing: ClosingMetadata): string {
  if ('snapshotUnavailable' in closing) {
    const stop = closing.workerStop;
    return [
      '[closing] autonomous-turn-limit: 通常業務を停止しました。',
      '[closing] 所在 snapshot: 取得不能（配送状態は不明）',
      stop ? `[closing] worker stop: 対象=${stop.targeted}, 確認=${stop.confirmed}, 未確認=${stop.unconfirmed}, timeout=${stop.timedOut}, runtime 収束=${stop.initializationConfirmed}` : '[closing] worker stop: 未確認',
      `[closing] connection close: ${closing.connectionClose}, teardown 確認=${closing.teardownConfirmed}`,
      '[closing] 停止確認は配送・Issue 解決・副作用完了の保証ではありません。',
    ].join('\n');
  }
  const lines = [
    '[closing] autonomous-turn-limit: 通常業務を停止しました。',
    `[closing] teardown 前 snapshot: operator queue=${closing.operatorQueue}, held=${closing.operatorHeld}`,
    `[closing] recovery snapshot: count=${closing.recoverySnapshots}, operator inputs=${closing.recoveryInputCount} (配送結果は不明)`,
  ];
  for (const batch of closing.retainedBatches) {
    lines.push(`[closing] lifecycle batch id=${safeId(batch.batchId)} status=${safeId(batch.status)} operator inputs=${batch.operatorInputCount} (配送状態は status に依存)`);
  }
  for (const attention of closing.unsentAttention) {
    lines.push(`[closing] unsent attention id=${safeId(attention.id)} events=${attention.eventCount} operator inputs=${attention.operatorInputCount} (未送信)`);
  }
  lines.push(`[closing] gate 時点の未実行 worker 指示: resident=${closing.workerInstructions.resident}, attaching=${closing.workerInstructions.attaching}`);
  lines.push(`[closing] teardown 前の未実行 worker 指示: resident=${closing.workerInstructionsBeforeTeardown.resident}, attaching=${closing.workerInstructionsBeforeTeardown.attaching}`);
  const stop = closing.workerStop;
  lines.push(stop
    ? `[closing] worker stop: 対象=${stop.targeted}, 確認=${stop.confirmed}, 未確認=${stop.unconfirmed}, timeout=${stop.timedOut}, runtime 収束=${stop.initializationConfirmed}`
    : '[closing] worker stop: 未確認');
  lines.push(`[closing] connection close: ${closing.connectionClose}, teardown 確認=${closing.teardownConfirmed}`);
  lines.push('[closing] 所在は重複し得ます。queue / held 等は process-local で終了後に失われ得ます。停止確認は配送・Issue 解決・副作用完了の保証ではありません。');
  return lines.join('\n');
}
