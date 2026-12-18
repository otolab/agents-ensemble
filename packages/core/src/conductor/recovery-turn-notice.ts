/** Describe the retained recovery separately from the preceding send's result. */
export function formatRecoveryTurnBlockedWarning(batchId: string, stopped: boolean): string {
  return stopped
    ? `復旧 batch ${batchId} は自律ターン上限のため復旧送信されず保持中です。既存の停止条件により終了します。配達は確認されておらず、process 終了後に保持 batch は復元されません。`
    : `復旧 batch ${batchId} は自律ターン上限のため待機中です。operator 入力後、他の条件も満たせば同じ batch を復旧送信します。`;
}
