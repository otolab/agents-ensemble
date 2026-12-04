/** One candidate position in a branch-specific ordering prepared by the caller. */
export interface RankedCandidate {
  readonly position: number;
  readonly aged: boolean;
  readonly normal: boolean;
}

/** Positions refer only to this invocation's candidate array; sorting stays outside. */
export interface SelectionProjection {
  readonly readyUser: boolean;
  readonly focus: readonly number[];
  readonly questions: readonly number[];
  readonly continuation: readonly number[];
  readonly continuationConsumed: boolean;
  readonly normal: readonly RankedCandidate[];
  readonly fallback: readonly RankedCandidate[];
}

export type SelectionReason = 'focus' | 'oq' | 'continuation' | 'aged_idle' | 'normal_fifo' | 'idle_fifo';
export type SelectionDecision =
  | { readonly type: 'none' }
  | { readonly type: 'user' }
  | { readonly type: 'candidate'; readonly position: number; readonly selectionReason: SelectionReason; readonly usedContinuation: boolean };

/** Choose between the caller's branch-specific orderings without changing them. */
export function selectPriority(input: SelectionProjection): SelectionDecision {
  if (input.readyUser) return { type: 'user' };
  const focus = input.focus[0];
  if (focus !== undefined) return { type: 'candidate', position: focus, selectionReason: 'focus', usedContinuation: false };
  const question = input.questions[0];
  if (question !== undefined) return { type: 'candidate', position: question, selectionReason: 'oq', usedContinuation: false };
  const continuation = input.continuation[0];
  if (!input.continuationConsumed && continuation !== undefined) {
    return { type: 'candidate', position: continuation, selectionReason: 'continuation', usedContinuation: true };
  }
  const selected = input.normal[0] ?? input.fallback[0];
  if (!selected) return { type: 'none' };
  return {
    type: 'candidate', position: selected.position, usedContinuation: false,
    selectionReason: selected.aged ? 'aged_idle' : selected.normal ? 'normal_fifo' : 'idle_fifo',
  };
}
