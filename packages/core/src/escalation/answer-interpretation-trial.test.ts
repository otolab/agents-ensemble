import { describe, expect, it } from 'vitest';
import { parseChoiceSelection, parseYesNoAssent } from './index.js';

// #1327 の最初の小循環。Lean の仮置きを製品の期待値にはしない。
// 同じ生入力を ContractChecks.lean でも別に計算し、両実行の出力を記録で比較する。
// TS は正規化せず、製品の公開 export が返した値をそのまま観測する。
const options = [{ id: 'A', label: 'Keep' }, { id: 'B', label: 'Wait' }];
const conflictOptions = [{ id: '2', label: '2' }, { id: 'B', label: '2' }];
const choiceCases = [
  { name: 'id', answer: ' B ', choices: options },
  { name: 'label', answer: 'Keep', choices: options },
  { name: 'number', answer: '2', choices: options },
  { name: 'duplicate-label', answer: 'Keep', choices: [
    { id: 'A', label: 'Keep' }, { id: 'B', label: 'Keep' },
  ] },
  { name: 'competing-methods', answer: '2', choices: conflictOptions },
];
const assentCases = [' はい ', 'no', 'は・い'];

// 比較器は選んだ ID と非選択、assent の三分類を落とさず比べる。
// null は出力用の undefined の表記だけであり、未モデル化を表さない。
const sameResult = (left: string | null, right: string | null): boolean => left === right;

describe('answer interpretation: provisional-model trial #1327', () => {
  it('records five raw choice inputs without asserting provisional product semantics', () => {
    for (const { name, answer, choices } of choiceCases) {
      const result = parseChoiceSelection(answer, choices) ?? null;
      console.log(JSON.stringify({ trial: 1327, name, answer, choices, result }));
      expect(result === null || typeof result === 'string').toBe(true);
    }
  });

  it('records three raw assent inputs without asserting provisional product semantics', () => {
    for (const answer of assentCases) {
      const result = parseYesNoAssent(answer);
      console.log(JSON.stringify({ trial: 1327, answer, result }));
      expect(['yes', 'no', 'unclear']).toContain(result);
    }
  });

  it('distinguishes a wrong candidate id and an inverted assent', () => {
    const selected = parseChoiceSelection(' B ', options) ?? null;
    const assent = parseYesNoAssent(' はい ');
    expect(sameResult(selected, selected)).toBe(true);
    expect(sameResult(selected, 'A')).toBe(false);
    expect(sameResult(assent, assent)).toBe(true);
    expect(sameResult(assent, 'no')).toBe(false);
    expect(sameResult(null, '2')).toBe(false);
  });
});
