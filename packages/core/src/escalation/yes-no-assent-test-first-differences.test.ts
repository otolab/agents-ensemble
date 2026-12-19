import { describe, expect, it } from 'vitest';
import { parseChoiceSelection, parseYesNoAssent } from './index.js';

// 今回見つけた差について現行挙動を記録する。理想の仕様の承認ではない。
// 版1bの期待による意図的な失敗はコミット 58db1af5 と Issue に残す。
describe('observed behavior for test-first differences', () => {
  it.each([
    ['了解待ち', 'unclear'],
    ['了解ですが拒否します', 'no'],
    ['no more', 'unclear'],
    ['okay', 'yes'],
    ['は。い', 'yes'],
    ['は・い', 'yes'],
    // 以下は版1bでは unmodeled だった入力で、旧期待を捏造していない。
    ['ＹＥＳ', 'yes'],
  ] as const)('assent %j currently returns %s', (answer, expected) => {
    expect(parseYesNoAssent(answer)).toBe(expected);
  });

  it.each([
    ['AB', [{ id: 'A-B', label: 'x' }], 'A-B'],
    ['', [{ id: '', label: 'x' }], undefined],
    ['A-B', [{ id: 'AB', label: 'x' }], 'AB'],
    ['A B', [{ id: 'AB', label: 'x' }], 'AB'],
    ['が', [{ id: 'が', label: 'x' }], 'が'],
    ['-2', [{ id: 'A', label: 'x' }, { id: 'B', label: 'y' }], 'B'],
    // 以下は版1bでは unmodeled だった入力で、旧期待を捏造していない。
    ['ｶﾞ', [{ id: 'ガ', label: 'x' }], 'ガ'],
    ['①', [{ id: '1', label: 'x' }], '1'],
  ] as const)('choice %j with %j currently returns %j', (answer, choices, expected) => {
    expect(parseChoiceSelection(answer, [...choices])).toBe(expected);
  });
});
