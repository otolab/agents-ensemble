import { describe, expect, it } from 'vitest';
import { selectPriority, type RankedCandidate, type SelectionDecision, type SelectionProjection } from './index.js';

// The same fixed inputs and expected outputs appear in ContractChecks.lean.
const empty: SelectionProjection = {
  readyUser: false, focus: [], questions: [], continuation: [], continuationConsumed: false,
  normal: [], fallback: [],
};
const normal: RankedCandidate = { position: 4, aged: false, normal: true };
const aged: RankedCandidate = { position: 5, aged: true, normal: false };
const idle: RankedCandidate = { position: 6, aged: false, normal: false };
const candidate = (position: number, selectionReason: Extract<SelectionDecision, { type: 'candidate' }>['selectionReason'], usedContinuation = false): SelectionDecision =>
  ({ type: 'candidate', position, selectionReason, usedContinuation });
const cases: Array<{ input: SelectionProjection; expected: SelectionDecision }> = [
  { input: empty, expected: { type: 'none' } },
  { input: { ...empty, readyUser: true, focus: [1], questions: [2], continuation: [3], normal: [normal], fallback: [idle] }, expected: { type: 'user' } },
  { input: { ...empty, focus: [1], questions: [2], continuation: [3], normal: [normal] }, expected: candidate(1, 'focus') },
  { input: { ...empty, questions: [2], continuation: [3], normal: [normal] }, expected: candidate(2, 'oq') },
  { input: { ...empty, continuation: [3], normal: [normal] }, expected: candidate(3, 'continuation', true) },
  { input: { ...empty, continuation: [3], continuationConsumed: true, normal: [normal], fallback: [idle] }, expected: candidate(4, 'normal_fifo') },
  { input: { ...empty, normal: [aged, normal], fallback: [idle] }, expected: candidate(5, 'aged_idle') },
  { input: { ...empty, normal: [normal, aged], fallback: [idle] }, expected: candidate(4, 'normal_fifo') },
  { input: { ...empty, fallback: [idle] }, expected: candidate(6, 'idle_fifo') },
  { input: { ...empty, focus: [2, 2], questions: [2, 2], continuation: [2] }, expected: candidate(2, 'focus') },
  { input: { ...empty, questions: [7, 2, 7] }, expected: candidate(7, 'oq') },
  { input: { ...empty, fallback: [{ position: 9, aged: true, normal: true }] }, expected: candidate(9, 'aged_idle') },
];

describe('selector priority over branch-specific projections', () => {
  it.each(cases)('selects $expected', ({ input, expected }) => {
    const before = structuredClone(input);
    expect(selectPriority(input)).toEqual(expected);
    expect(input).toEqual(before);
  });
});
