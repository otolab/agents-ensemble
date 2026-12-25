import type { EnsembleConfigWarning, EnsembleConfigWarningKind } from '@agents-ensemble/core';

export interface ConfigWarningsDetails {
  counts: Partial<Record<EnsembleConfigWarningKind, number>>;
  total: number;
}

/**
 * config.yaml の警告は常時 ok とし、分類と件数だけを details に集約する。
 * autoReview 不正の fail は judge チェックが担当するため二重 fail にしない。
 * 文言は分類の正本にせず、kind のみを見る。
 */
export function checkConfigWarnings(warnings: readonly EnsembleConfigWarning[]): {
  status: 'ok';
  summary: string;
  details: ConfigWarningsDetails;
} {
  const counts: Partial<Record<EnsembleConfigWarningKind, number>> = {};
  for (const warning of warnings) counts[warning.kind] = (counts[warning.kind] ?? 0) + 1;
  const total = warnings.length;
  return {
    status: 'ok',
    summary: total
      ? `config 読み込み警告が ${total} 件ありました（分類と件数は details を参照）。詳細な可否は各チェックの結果を確認してください。`
      : 'config 読み込み警告はありませんでした。',
    details: { counts, total },
  };
}
