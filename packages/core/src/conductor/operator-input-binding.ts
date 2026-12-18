import type { OpenQuestion } from '../escalation/open-question.js';
import type { OperatorMessageDelivery } from './session/session-event.js';
import type { RetainedBatchInspection } from './conductor-dispatch-lifecycle.js';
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

/** 明示 general の送信で指定してはいけない属性。 */
type NoTargetedQuestion = {
  /** general と併記できない。 */
  targetOpenQuestionId?: never;
};

/** 回答送信で指定してはいけない属性。 */
type NoGeneralFlag = {
  /** 回答と併記できない。 */
  general?: never;
};

/** TUI で回答先の open question を明示指定する回答送信。 */
export type TargetedOpenQuestionSubmitOptions = {
  targetOpenQuestionId: string;
  /**
   * 配信モード。質問回答は常に `next` 固定のため、指定しても無視される。
   * 後方互換のため型上は受理する。
   */
  delivery?: OperatorMessageDelivery;
} & NoGeneralFlag;

/**
 * 回答先を指定しない通常メッセージ送信。
 *
 * `general: true` を明示すると、未回答が1件でも回答として自動適用せず、
 * 通常の `operator.message` として送る。`targetOpenQuestionId` とは排他的。
 */
export type GeneralOperatorMessageSubmitOptions = {
  general: true;
  /** 配信モード。未指定時は本文先頭の mode prefix、なければ `next`。 */
  delivery?: OperatorMessageDelivery;
} & NoTargetedQuestion;

/**
 * 回答先も general も指定しない送信。件数による既存の解釈に従う。
 *
 * `delivery` だけを指定する従来の呼び出し（delivery-only）を受理するための
 * 後方互換 branch。単独質問への既存の自動適用はこの経路で起きる。
 */
export type AutoOperatorMessageSubmitOptions = {
  targetOpenQuestionId?: undefined;
  general?: undefined;
  /** 配信モード。未指定時は本文先頭の mode prefix、なければ `next`。 */
  delivery?: OperatorMessageDelivery;
};

/**
 * オペレータ入力の送信オプション。
 *
 * 次の 3 意図を型で区別する。
 * 1. 回答: `targetOpenQuestionId` を指定（`general` は指定不可）。
 * 2. 明示 general: `general: true` を指定（`targetOpenQuestionId` は指定不可）。
 * 3. auto: どちらも指定しない。`delivery` だけを指定できる（後方互換）。
 *
 * 他人の属性を併記する呼び出しは型で拒否する。JS 呼び出しなど型の外からの
 * 曖昧な指定は binding の入口で runtime 拒否する。
 */
export type OperatorInputSubmitOptions =
  | TargetedOpenQuestionSubmitOptions
  | GeneralOperatorMessageSubmitOptions
  | AutoOperatorMessageSubmitOptions;

/**
 * runtime で submit options の曖昧な併記を検査する。
 *
 * 型の外から渡された `targetOpenQuestionId` と `general` の併記、
 * `targetOpenQuestionId: undefined` 属性付きの general 併記などを拒否する。
 * 副作用の前に呼ぶこと。
 */
export function hasConflictingOperatorInputSubmitOptions(
  options: OperatorInputSubmitOptions | undefined,
): boolean {
  if (!options) {
    return false;
  }
  const record = options as Record<string, unknown>;
  const hasTargetAttribute = Object.hasOwn(record, 'targetOpenQuestionId');
  const hasGeneralAttribute = Object.hasOwn(record, 'general');
  const targetValue = record['targetOpenQuestionId'];
  const generalValue = record['general'];
  // 明示 general と対象 ID 属性（undefined 含む）の併記は曖昧。
  if (generalValue === true && hasTargetAttribute) {
    return true;
  }
  // 対象 ID を持つ回答に general 属性（false/undefined 含む）が付くのは曖昧。
  if (typeof targetValue === 'string' && hasGeneralAttribute) {
    return true;
  }
  return false;
}

export interface OperatorInputBindingApi {
  submit: (message: string, options?: OperatorInputSubmitOptions) => boolean;
  getContext: () => OperatorInputContext;
  /** Process-local recovery payloads; available only to the bound operator UI. */
  listRecoverySnapshots?: () => ConductorRecoverySnapshotSummary[];
  getRecoverySnapshot?: (
    recoveryId: string,
  ) => ConductorRecoverySnapshot | undefined;
  clearRecoverySnapshot?: (recoveryId: string) => boolean;
  listRetainedRecoveryBatches?: () => Omit<RetainedBatchInspection, 'operatorInputTexts'>[];
  getRetainedRecoveryBatch?: (id: string) => RetainedBatchInspection | undefined;
  clearRetainedRecoveryBatch?: (id: string) => boolean;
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
