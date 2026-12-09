import Ensemble.Flow.Core

/-! # 旧 Flow view の回復・選択条件と弱公平性の前提。新 view の policy と同一視しない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- 回復列で許す利用者操作と環境イベント。 -/
def RecoveryEvent : Event → Prop
  | .operation .reconnect | .operation .recoveryContinue | .operation .resumeWatch
  | .operation (.setDispatchHold false) | .operation (.setReportHold false)
  | .sendResult _ _ | .batchSendResult _ _ _ | .reconnectResult _ | .tick _ => True
  | _ => False

/-- lifecycle が新しい send を受け付けられる状態。個別項目の hold は含まない。 -/
def LifecycleReady (s : State) : Prop :=
  s.lease = none ∧ s.available = true ∧ s.attention = false ∧ s.pendingReconnects = 0

/-- 項目別の hold と retry を含めた dispatch 可能性。 -/
def Eligible (s : State) (id : EventId) : Prop :=
  ∃ kind, Pending s id kind ∧ LifecycleReady s ∧
    (kind = .operatorInput ∨ kind = .permissionStall ∨
      (s.dispatchHold = false ∧ ¬ s.held id)) ∧
    (kind ≠ .watchReport ∨ (s.conversationHold = false ∧ s.reportHold = false ∧
      (s.retry = .none ∨ ∃ deadline, s.retry = .send deadline ∧ deadline ≤ s.now) ∧
      ((∀ other, ¬ s.frozen other) ∨ s.frozen id)))

/--
対象がある時点以降ずっと dispatch 可能なら、scheduler はそれ以降に対象を選ぶ。
無関係なイベントはいくつでも、無限に挟まってよい。選択は入力の観測であり、
dispatch の成功や send の完了ではない。この弱公平性は環境に対する前提である。
-/
def SchedulerFair (run : Execution) (id : EventId) : Prop :=
  ∀ n, (∀ m, n ≤ m → Eligible (run.state m) id) →
    ∃ m, n ≤ m ∧ run.event m = .schedule id

/--
ある時点から dispatch されるまで、対象が各時点で dispatch 可能であり続ける。
他の停止要因が介入しないという前提であり、それらの回復を保証しない。
-/
def EligibleUntilDispatch (run : Execution) (n : Nat) (id : EventId) : Prop :=
  ∀ m, n ≤ m → (∀ k, n ≤ k → k < m → ¬ DispatchAt run k id) →
    Eligible (run.state m) id

end Ensemble.Flow
