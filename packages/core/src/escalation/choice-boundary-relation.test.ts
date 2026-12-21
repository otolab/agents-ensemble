import { describe, expect, it } from 'vitest';
import { parseChoiceSelection } from './index.js';

type Choice = { id: string; label: string };

// Lean selectedIdInChoices / noSelectionForEmptyChoices と静的に並記する局所関係。
// Lean を呼び出す自動差分ではない。回答の意味・一意解決は検査しない。
function selectedIdInChoices(choices: Choice[], result: string | undefined): boolean {
  return result === undefined || choices.some((choice) => choice.id === result);
}

function noSelectionForEmptyChoices(choices: Choice[], result: string | undefined): boolean {
  return choices.length !== 0 || result === undefined;
}

const choices: Choice[] = [
  { id: 'A', label: 'Ship now' },
  { id: 'B', label: 'Wait for review' },
  { id: 'C', label: 'Cancel' },
];

// いずれも通常の密な配列。期待出力ではなく、実際の戻り値への制約を調べる。
const inputs: { answer: string; choices: Choice[] }[] = [
  { answer: '', choices: [] },
  { answer: 'A', choices: [] },
  { answer: '2', choices: [] },
  { answer: 'A', choices },
  { answer: '2', choices },
  { answer: 'Wait for review.', choices },
  { answer: 'unknown', choices },
  { answer: '', choices: [{ id: '', label: 'x' }] },
  { answer: 'Keep', choices: [{ id: 'A', label: 'Keep' }, { id: 'B', label: 'Keep' }] },
  { answer: 'A', choices: [{ id: 'A', label: 'x' }, { id: 'a.', label: 'y' }] },
  { answer: 'ｶﾞ', choices: [{ id: 'ガ', label: 'x' }] },
  { answer: '2', choices: [{ id: '2', label: 'first' }, { id: 'B', label: 'second' }] },
];

describe('parseChoiceSelection: directly checkable boundary relations', () => {
  it.each(inputs)('checks the actual result for $answer with $choices', ({ answer, choices: options }) => {
    const result = parseChoiceSelection(answer, options);
    expect(selectedIdInChoices(options, result)).toBe(true);
    expect(noSelectionForEmptyChoices(options, result)).toBe(true);
  });

  it('rejects hypothetical results outside the relation', () => {
    // ContractChecks.lean と同じ仮の値。製品の観測結果ではない。
    const one = [{ id: 'A', label: 'Keep' }];
    expect(selectedIdInChoices(one, 'outside')).toBe(false);
    expect(noSelectionForEmptyChoices([], 'A')).toBe(false);
    expect(selectedIdInChoices(one, 'A')).toBe(true);
    expect(noSelectionForEmptyChoices([], undefined)).toBe(true);
  });
});
