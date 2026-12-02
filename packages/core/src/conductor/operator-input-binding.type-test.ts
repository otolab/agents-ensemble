import type {
  AutoOperatorMessageSubmitOptions,
  GeneralOperatorMessageSubmitOptions,
  OperatorInputSubmitOptions,
  TargetedOpenQuestionSubmitOptions,
} from './operator-input-binding.js';

// このファイルは tsc の対象に含まれる（`*.test.ts` の除外に当たらない）。
// 型レベルの排他性をコンパイル時に検証する。

const targeted: TargetedOpenQuestionSubmitOptions = { targetOpenQuestionId: 'inq-1' };
const targetedWithDelivery: TargetedOpenQuestionSubmitOptions = {
  targetOpenQuestionId: 'inq-1',
  delivery: 'idle',
};
const general: GeneralOperatorMessageSubmitOptions = { general: true };
const generalWithDelivery: GeneralOperatorMessageSubmitOptions = {
  general: true,
  delivery: 'next',
};
const auto: AutoOperatorMessageSubmitOptions = {};
const deliveryOnly: AutoOperatorMessageSubmitOptions = { delivery: 'idle' };

const options: OperatorInputSubmitOptions[] = [
  targeted,
  targetedWithDelivery,
  general,
  generalWithDelivery,
  auto,
  deliveryOnly,
];

// 相手側の属性を併記する呼び出しは型エラーになる。
// @ts-expect-error general と targetOpenQuestionId は排他。
const conflicting: OperatorInputSubmitOptions = { targetOpenQuestionId: 'inq-1', general: true };
// @ts-expect-error 回答は targetOpenQuestionId が必須。
const missingTarget: TargetedOpenQuestionSubmitOptions = {};
// @ts-expect-error general は true のみ。
const generalFalse: GeneralOperatorMessageSubmitOptions = { general: false };

// 注: TypeScript は `exactOptionalPropertyTypes` 無効のため、`never` 型の省略可能
// プロパティに明示的な `undefined` を渡す組合せ（例:
// `{ targetOpenQuestionId: undefined, general: true }`）は型では弾けない。
// これは binding 入口の runtime ガード
// (`hasConflictingOperatorInputSubmitOptions`) が拒否する。
void options;
void conflicting;
void missingTarget;
void generalFalse;

export {};
