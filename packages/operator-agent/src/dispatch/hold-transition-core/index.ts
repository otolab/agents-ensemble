/** Two process-local hold gates; the queue owns the state and executes the edge. */
export interface HoldState {
  readonly conversationHold: boolean;
  readonly reportHold: boolean;
}

export type HoldEvent =
  | { readonly type: 'set-conversation-hold'; readonly hold: boolean }
  | { readonly type: 'set-report-hold'; readonly hold: boolean };

export type HoldEdge = 'entered' | 'released' | 'unchanged';

export interface HoldTransition {
  readonly state: HoldState;
  readonly edge: HoldEdge;
}

/** Compute the new gates and OR edge without moving reports or notifying listeners. */
export function stepHold(state: HoldState, event: HoldEvent): HoldTransition {
  const next = event.type === 'set-conversation-hold'
    ? { conversationHold: event.hold, reportHold: state.reportHold }
    : { conversationHold: state.conversationHold, reportHold: event.hold };
  const before = state.conversationHold || state.reportHold;
  const after = next.conversationHold || next.reportHold;
  return { state: next, edge: before === after ? 'unchanged' : after ? 'entered' : 'released' };
}
