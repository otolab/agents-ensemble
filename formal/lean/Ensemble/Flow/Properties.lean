import Ensemble.Flow.RecoveryEligibility

/-! # 旧 Flow view の条件付き性質。新 view との接続や実装適合は未証明。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/--
到達可能な状態の保留項目ごとに、解除操作と環境結果・時刻からなる有限列を経て
その項目が dispatch 可能になる経路が存在する。hold、held、retry、frozen も判定する。
環境が実際に成功すること、経路が実行されること、配信や有限時間での回復は保証しない。
項目が存在しない状態に特定の配信先を要求しない。環境結果を含む緩和の採否は要レビュー。
-/
def RecoveryPossible (initial : State → Prop) (step : Transition) : Prop :=
  ∀ s id kind, Reachable initial step s → Pending s id kind → ∃ trace t,
    Run step s trace t ∧ (∀ entry ∈ trace, RecoveryEvent entry.1) ∧ Eligible t id

/--
reconnect の成功は availability を回復する。他の停止要因の解除や実際の配信、
成功そのものは保証しない。成功後も unavailable のままの遷移を排除する。
-/
def ReconnectRestoresAvailability (step : Transition) : Prop :=
  ∀ s t obs, step s (.reconnectResult true) obs t → t.available = true

/--
選択された dispatch 可能な項目は同じ遷移で dispatch される。選択そのものは保証せず、
send の完了や副作用の成功も保証しない。公平性とは別にモデルに要求する性質。
-/
def ScheduledDispatches (step : Transition) : Prop :=
  ∀ s t id obs, Eligible s id → step s (.schedule id) obs t →
    ∃ attempt, .dispatched id attempt ∈ obs

/--
hold 中の permission stall は、dispatch まで他の停止要因がなく、scheduler が弱公平な
無限実行ではいつか dispatch される。公平性は選択についての前提で、配信を前提にしない。
時間や遷移回数の上限、send の完了、hold の解除は保証しない。有限実行しかないモデルでは空虚に成立する。
-/
def HoldExemptDelivered (step : Transition) : Prop :=
  ∀ run n id, ValidExecution step run → (run.state n).dispatchHold = true →
    Pending (run.state n) id .permissionStall → EligibleUntilDispatch run n id →
    SchedulerFair run id → ∃ m, n ≤ m ∧ DispatchAt run m id

/--
受理済みの保留項目は、dispatch または明示破棄されるまで有限実行の終わりに残る。
永続化、再起動後の保持、最終的な配信や順序は保証しない。
-/
def NoEventLoss (initial : State → Prop) (step : Transition) : Prop :=
  ∀ s trace t id kind, Reachable initial step s → Pending s id kind → Run step s trace t →
    ¬ Dispatched trace id → ¬ Observed trace (.discarded id) → Pending t id kind

/--
受理観測の直後から、dispatch または明示破棄まで同じ種類の項目が残る。受理遷移の
状態への反映と、その後の保持をともに要求する。永続化や最終的な配信は保証しない。
-/
def AcceptedEventRetained (initial : State → Prop) (step : Transition) : Prop :=
  ∀ s t u e obs trace id kind, Reachable initial step s → step s e obs t →
    .accepted id kind ∈ obs → Run step t trace u → ¬ Dispatched trace id →
    ¬ Observed trace (.discarded id) → Pending u id kind

/--
reconnect 成功後、対象が dispatch まで可能であり続け、scheduler が弱公平な無限実行
ではいつか dispatch される。成功自体、他の停止要因の解消、send の完了、時間や遷移
回数の上限は保証しない。公平性は選択を仮定し、配信を仮定しない。有限実行しか
ないモデルではこの命題は空虚に成立する。availability 回復は別命題で検査する。
-/
def ReconnectResumes (step : Transition) : Prop :=
  ∀ run n id, ValidExecution step run → run.event n = .reconnectResult true →
    EligibleUntilDispatch run (n + 1) id → SchedulerFair run id →
    ∃ m, n + 1 ≤ m ∧ DispatchAt run m id

/--
`/resume-watch` は手動 report hold を変えない。操作の成功や他の解除操作の独立性は
この命題単体では保証しない。
-/
def ResumeWatchPreservesReportHold (step : Transition) : Prop :=
  ∀ s t obs, step s (.operation .resumeWatch) obs t → t.reportHold = s.reportHold

/--
各解除操作は対象外の停止要因を変更しない。すべての操作で retry と frozen を保持し、
`setDispatchHold(false)` 以外は held を保持する。reconnect 要求以外は lease と
pending reconnect も保持する。reconnect はその開始・待機を変更しうる。dispatch hold
解除は保留イベントを戻せるため held の変更を許す。対象 hold や attention 自体の解除成功、
操作後の別イベントで起こる回復、項目の配信は保証しない。
-/
def ReleaseIndependent (step : Transition) : Prop :=
  ∀ s t obs op, step s (.operation op) obs t →
    (op = .resumeWatch ∨ op = .recoveryContinue ∨ op = .reconnect ∨
      op = .setDispatchHold false ∨ op = .setReportHold false) →
    t.retry = s.retry ∧ t.frozen = s.frozen ∧
    (op ≠ .setDispatchHold false → t.held = s.held) ∧
    (op ≠ .reconnect → t.lease = s.lease ∧ t.pendingReconnects = s.pendingReconnects) ∧
    (op = .resumeWatch → t.reportHold = s.reportHold ∧ t.dispatchHold = s.dispatchHold ∧
      t.available = s.available ∧ t.attention = s.attention) ∧
    (op = .recoveryContinue → t.reportHold = s.reportHold ∧ t.conversationHold = s.conversationHold ∧
      t.dispatchHold = s.dispatchHold ∧ t.available = s.available) ∧
    (op = .setDispatchHold false → t.reportHold = s.reportHold ∧ t.conversationHold = s.conversationHold ∧
      t.available = s.available ∧ t.attention = s.attention) ∧
    (op = .setReportHold false → t.conversationHold = s.conversationHold ∧ t.dispatchHold = s.dispatchHold ∧
      t.available = s.available ∧ t.attention = s.attention) ∧
    (op = .reconnect → t.reportHold = s.reportHold ∧ t.conversationHold = s.conversationHold ∧
      t.dispatchHold = s.dispatchHold ∧ t.attention = s.attention)

end Ensemble.Flow
