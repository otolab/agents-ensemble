import { describe, expect, it } from 'vitest';
import { parseChoiceSelection, parseYesNoAssent } from './index.js';

// 一時段階: 版1bが known とした結果を期待値にして差を露出する。
// 意図的に失敗するテストであり、現行挙動への更新後に完了する。
describe('test-first assumptions versus current behavior', () => {
  it.each([
    ['了解待ち', 'yes'],
    ['了解ですが拒否します', 'yes'],
    ['no more', 'no'],
    ['okay', 'unclear'],
    ['は。い', 'unclear'],
    ['は・い', 'unclear'],
  ] as const)('assent %j was expected to be %s', (answer, expected) => {
    expect(parseYesNoAssent(answer)).toBe(expected);
  });

  it.each([
    ['AB', [{ id: 'A-B', label: 'x' }], undefined],
    ['', [{ id: '', label: 'x' }], ''],
    ['A-B', [{ id: 'AB', label: 'x' }], undefined],
    ['A B', [{ id: 'AB', label: 'x' }], undefined],
    ['が', [{ id: 'が', label: 'x' }], undefined],
    ['-2', [{ id: 'A', label: 'x' }, { id: 'B', label: 'y' }], undefined],
  ] as const)('choice %j with %j was expected to be %j', (answer, choices, expected) => {
    expect(parseChoiceSelection(answer, [...choices])).toBe(expected);
  });
});
