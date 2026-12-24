import type { DisplayTokenCost, OpenQuestion, WorkerDisplayStatus } from '@agents-ensemble/core';

export type { WorkerDisplayStatus };

export interface WorkerDisplayState {
  kind: string;
  status: WorkerDisplayStatus;
  /** processing 中の活動ヒント（例: `calling: Shell`）。 */
  activity?: string;
  /** この run で記録した実測 usage の表示用累計。null は不明。 */
  tokenTotals?: { inputTokens: number | null; outputTokens: number | null; cost?: DisplayTokenCost };
}

export interface DispatchHoldDisplayState {
  hold: boolean;
  heldEventCount: number;
}

/** #54 最小 UI の表示ペイン用 state（入力欄は含めない）。 */
export interface SessionDisplayState {
  workers: Record<string, WorkerDisplayState>;
  conductorOutput: string | null;
  openQuestions: OpenQuestion[];
  dispatchHold: DispatchHoldDisplayState;
}

export const INITIAL_SESSION_DISPLAY_STATE: SessionDisplayState = {
  workers: {},
  conductorOutput: null,
  openQuestions: [],
  dispatchHold: {
    hold: false,
    heldEventCount: 0,
  },
};
