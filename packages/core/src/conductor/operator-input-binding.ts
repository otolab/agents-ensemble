import type { OpenQuestion } from '../escalation/open-question.js';
import type { OperatorMessageDelivery } from './session/session-event.js';
import type {
  ConductorRecoverySnapshot,
  ConductorRecoverySnapshotSummary,
} from './conductor-recovery-inbox.js';
import type {
  PiAuthRecoverySnapshot,
  PiAuthRecoverySnapshotSummary,
} from './pi-auth-recovery-snapshot-store.js';
import type {
  CursorBootstrapAssumption,
  CursorBootstrapStatus,
} from './cursor-bootstrap-state.js';

export interface OperatorInputContext {
  /** これから実行する conductor send 番号（1 始まり）。 */
  conductorTurn: number;
  autonomousTurns: number;
  /** 無制限時は `null`。 */
  maxTurns: number | null;
  openQuestions: OpenQuestion[];
  /** harness queue に残る未 dispatch の operator message。 */
  queuedMessages?: Array<{
    text: string;
    delivery: OperatorMessageDelivery;
    openQuestionAnswer: boolean;
    answerPreview?: string;
  }>;
}

/** TUI で回答先の open question を明示指定する回答送信。 */
export interface TargetedOpenQuestionSubmitOptions {
  targetOpenQuestionId: string;
  /**
   * 配信モード。質問回答は常に `next` 固定のため、指定しても無視される。
   * 後方互換のため型上は受理する。
   */
  delivery?: OperatorMessageDelivery;
}

/**
 * 回答先を指定しない通常メッセージ送信。
 *
 * `general: true` を明示すると、未回答が1件でも回答として自動適用せず、
 * 通常の `operator.message` として送る。`targetOpenQuestionId` とは排他的。
 */
export interface GeneralOperatorMessageSubmitOptions {
  general: true;
  /** 配信モード。未指定時は本文先頭の mode prefix、なければ `next`。 */
  delivery?: OperatorMessageDelivery;
}

/**
 * オペレータ入力の送信オプション。
 *
 * 回答先の指定（`targetOpenQuestionId`）と通常メッセージ指定（`general`）は
 * 排他的で、併記は型で拒否する。未指定は件数による既存の解釈に従う。
 */
export type OperatorInputSubmitOptions =
  | TargetedOpenQuestionSubmitOptions
  | GeneralOperatorMessageSubmitOptions;

export interface OperatorInputBindingApi {
  submit: (message: string, options?: OperatorInputSubmitOptions) => boolean;
  getContext: () => OperatorInputContext;
  /** Process-local recovery payloads; available only to the bound operator UI. */
  listRecoverySnapshots?: () => ConductorRecoverySnapshotSummary[];
  getRecoverySnapshot?: (
    recoveryId: string,
  ) => ConductorRecoverySnapshot | undefined;
  clearRecoverySnapshot?: (recoveryId: string) => boolean;
  continueAfterRecovery?: () => boolean;
  /** Atomically confirm only the still-current attempt; false leaves it untouched. */
  continueAfterRecoveryForAttempt?: (expectedAttemptId: string) => boolean;
  recoveryAttentionAttemptId?: () => string | undefined;
  getCursorBootstrapStatus?: () => CursorBootstrapStatus;
  resolveCursorBootstrapUnknown?: (
    assumption: CursorBootstrapAssumption,
  ) => boolean;
  /** @deprecated Use the generic recovery inbox methods above. */
  listPiAuthRecoverySnapshots?: () => PiAuthRecoverySnapshotSummary[];
  /** @deprecated Use the generic recovery inbox methods above. */
  getPiAuthRecoverySnapshot?: (
    recoveryId: string,
  ) => PiAuthRecoverySnapshot | undefined;
  /** @deprecated Use the generic recovery inbox methods above. */
  clearPiAuthRecoverySnapshot?: (recoveryId: string) => boolean;
}

/** 非ブロッキングのオペレータ入力源。戻り値で購読を解除する。 */
export type OperatorInputBinding = (
  api: OperatorInputBindingApi,
) => void | (() => void);
