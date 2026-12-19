import { describe, expect, it } from 'vitest';
import { parseChoiceSelection, parseYesNoAssent } from './index.js';

// コード読解で版1bの未モデル化から広げた部分。Lean の ContractChecks と並記。
// 語彙・正規化について残っている不一致の裁定や全域の一致は示さない。
describe('choice priority and number', () => {
  it('prefers an id over a conflicting one-based position', () => {
    const result = parseChoiceSelection('2', [
      { id: '2', label: 'first' },
      { id: 'B', label: 'second' },
    ]);
    expect(result).toBe('2');
    // 位置による誤選択への識別力を、Lean の対応例とともに示す。
    expect(result).not.toBe('B');
  });

  it('prefers a label over a conflicting one-based position', () => {
    expect(parseChoiceSelection('2', [
      { id: 'A', label: '2' },
      { id: 'B', label: 'second' },
    ])).toBe('A');
  });

  it('does not fall back from ambiguous ids to a unique label', () => {
    expect(parseChoiceSelection('a', [
      { id: 'A', label: 'a' },
      { id: 'a.', label: 'other' },
    ])).toBeUndefined();
  });

  it('does not fall back from ambiguous labels to a position', () => {
    expect(parseChoiceSelection('2', [
      { id: 'A', label: '2' },
      { id: 'B', label: '2' },
    ])).toBeUndefined();
  });

  it.each(['0', '01', '4'])('does not select an invalid number %s', (answer) => {
    expect(parseChoiceSelection(answer, [
      { id: 'A', label: 'Ship now' },
      { id: 'B', label: 'Wait for review' },
      { id: 'C', label: 'Cancel' },
    ])).toBeUndefined();
  });
});

describe('observed disagreements pending adjudication', () => {
  // TS の現状を記録するだけで、これが正しいという裁定ではない。
  it('observes a denial in a mixed assent phrase', () => {
    expect(parseYesNoAssent('了解ですが拒否します')).toBe('no');
  });

  it('observes no selection for an empty answer and id', () => {
    expect(parseChoiceSelection('', [{ id: '', label: 'x' }])).toBeUndefined();
  });
});
