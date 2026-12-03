import { describe, expect, it } from 'vitest';
import { stepHold, type HoldEdge, type HoldEvent, type HoldState } from './index.js';

// The same 4 × 4 transition table appears in ContractChecks.lean.
const events: HoldEvent[] = [
  { type: 'set-conversation-hold', hold: false },
  { type: 'set-conversation-hold', hold: true },
  { type: 'set-report-hold', hold: false },
  { type: 'set-report-hold', hold: true },
];
const rows: Array<{ state: HoldState; expected: Array<[boolean, boolean, HoldEdge]> }> = [
  { state: { conversationHold: false, reportHold: false }, expected: [
    [false, false, 'unchanged'], [true, false, 'entered'],
    [false, false, 'unchanged'], [false, true, 'entered'],
  ] },
  { state: { conversationHold: false, reportHold: true }, expected: [
    [false, true, 'unchanged'], [true, true, 'unchanged'],
    [false, false, 'released'], [false, true, 'unchanged'],
  ] },
  { state: { conversationHold: true, reportHold: false }, expected: [
    [false, false, 'released'], [true, false, 'unchanged'],
    [true, false, 'unchanged'], [true, true, 'unchanged'],
  ] },
  { state: { conversationHold: true, reportHold: true }, expected: [
    [false, true, 'unchanged'], [true, true, 'unchanged'],
    [true, false, 'unchanged'], [true, true, 'unchanged'],
  ] },
];

describe('hold transition', () => {
  it.each(rows.flatMap(({ state, expected }) => events.map((event, i) => ({
    state, event, expected: expected[i]!,
  }))))('maps $state and $event', ({ state, event, expected }) => {
    const before = { ...state };
    expect(stepHold(state, event)).toEqual({
      state: { conversationHold: expected[0], reportHold: expected[1] },
      edge: expected[2],
    });
    expect(state).toEqual(before);
  });
});
