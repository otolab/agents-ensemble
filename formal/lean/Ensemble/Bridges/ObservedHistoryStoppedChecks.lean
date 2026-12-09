import Ensemble.Bridges.ObservedHistoryReleaseChecks

/-! 観測履歴の限定された検査。 -/
namespace Ensemble.Bridges.ObservedHistory
open Ensemble.Bridges.Composition
open Ensemble.Bridges.ConductorDispatchLifecycle
open Ensemble.Flow
open Ensemble.Vocabulary

/-- report 失敗後に入力終了して停止した、初期状態からの具体履歴。 -/
def stoppedReportHistory : History :=
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let input : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .other, failureClass := .transport }
  let h := accept {} { id := 7, user := false, session := "s", reportId := some "r" } .watchReport
  let h := internal h (.operatorBeginCommit 10 cfg 0 true false)
  let h := internal h (.operatorCommitApply "batch" "payload" 0)
  let h := dispatch h "batch" "payload"
  let h := sendResult h input
  let h := accept h { id := 8, user := true } .operatorInput
  let h := internal h .operatorInputEnd
  retryStopped h

deriving instance DecidableEq for Item

/- 空の具体状態から要求・lease 取得・成功決済までの限定列。 -/
#guard (decide (
  let h := operatorRequestReconnect {}
  let h := operatorBeginReconnect h 3
  let h := operatorReconnectResult h true
  h.entries = [
    ⟨.operator, .operation .reconnect, []⟩,
    ⟨.operator, .tick 0, []⟩,
    ⟨.operator, .reconnectResult true, []⟩
  ] && h.concrete.operator.lifecycle.available &&
    h.concrete.operatorReconnect.isNone
))

/- 選択と send は同時ではない。停止要求で選択済み batch が send に至らない列。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let h := accept {} { id := 7, user := true } .operatorInput
  let selected := internal h (.operatorBeginCommit 10 cfg 0 true false)
  let requested := internal selected .operatorRequestStop
  let after := dispatch requested "" ""
  selected.concrete.operatorPreparing.isSome &&
    selected.concrete.operatorSend.isNone &&
    after.concrete.operatorSend.isNone &&
    after.concreteMarks = [.selected .operator [7]] &&
    after.entries = h.entries
))

/- send 前の停止では暫定 user commit が戻され、入力は保留として残る。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let h := accept {} { id := 7, user := true } .operatorInput
  let h := internal h (.operatorBeginCommit 10 cfg 0 true false)
  let h := internal h .operatorRequestStop
  let h := internal h (.operatorCommitStopped "" "" true)
  h.items.any (fun item => item.logicalId == 7 && !item.missingFromDispatch) &&
    ((observe h .operator).items 7).isSome &&
    (h.concrete.operator.queue.pending.any (fun item => item.id == 7)) &&
    h.concrete.operatorSend.isNone && h.concrete.operator.stopped &&
    h.concrete.operatorPreparing.isNone
))

/-- 停止済み runner の後続入力を暫定観測が eligible と判定する。 -/
theorem stopped_report_observed_eligible :
    stoppedReportHistory.concrete.operator.stopped = true ∧
      Eligible (observe stoppedReportHistory .operator) 8 := by
  constructor
  · decide +kernel
  · refine ⟨.operatorInput, ?_, ?_, Or.inl rfl, Or.inl (by decide)⟩
    · unfold Pending
      decide +kernel
    · constructor <;> first | decide +kernel | constructor
      all_goals decide +kernel

/-- 停止した同じ runner では、どの指定値でも新しい commit は開始できない。 -/
theorem stopped_report_no_commit (token now : Nat) (cfg : Ensemble.Bridges.OperatorDispatch.Scheduling)
    (reservationOk canInspect : Bool) :
    step stoppedReportHistory.concrete (.operatorBeginCommit token cfg now reservationOk canInspect) =
      stoppedReportHistory.concrete := by
  simp [step, stopped_report_observed_eligible.1]

/-- 具体 runner の dispatch に必要な条件。availability とは別に停止を保持する。
    これは十分条件ではなく、batch 選択や予約の成功は含まない。 -/
def operatorDispatchReady (s : System) : Prop :=
  s.operator.stopped = false ∧ s.operator.lifecycle.available = true ∧
    s.operator.retryPending = false ∧ s.operator.pendingReconnects = 0 ∧
    s.operator.ack = .idle ∧ s.operatorPreparing = none

/-- 指定された回復操作の任意の有限列では、停止済み runner は必要条件を満たさない。
    対象操作は StoppedRecovery.Action に限り、再起動は含まない。 -/
theorem stopped_report_not_ready_after_recovery
    (events : List Ensemble.Bridges.StoppedRecovery.Action) :
    ¬ operatorDispatchReady
      (Ensemble.Bridges.StoppedRecovery.runActions stoppedReportHistory.concrete events) := by
  intro ready
  have same := Ensemble.Bridges.StoppedRecovery.actions_preserve_stopped_operator
    stoppedReportHistory.concrete stopped_report_observed_eligible.1 events
  have stopped :
      (Ensemble.Bridges.StoppedRecovery.runActions stoppedReportHistory.concrete events).operator.stopped = true := by
    rw [same]
    exact stopped_report_observed_eligible.1
  have running := ready.1
  rw [stopped] at running
  contradiction

/-- 同じ具体操作列の後も、新しい commit は開始できない。 -/
theorem stopped_report_no_commit_after_recovery
    (events : List Ensemble.Bridges.StoppedRecovery.Action)
    (token now : Nat) (cfg : Ensemble.Bridges.OperatorDispatch.Scheduling)
    (reservationOk canInspect : Bool) :
    let s := Ensemble.Bridges.StoppedRecovery.runActions stoppedReportHistory.concrete events
    step s (.operatorBeginCommit token cfg now reservationOk canInspect) = s := by
  have same := Ensemble.Bridges.StoppedRecovery.actions_preserve_stopped_operator
    stoppedReportHistory.concrete stopped_report_observed_eligible.1 events
  have stopped :
      (Ensemble.Bridges.StoppedRecovery.runActions stoppedReportHistory.concrete events).operator.stopped = true := by
    rw [same]
    exact stopped_report_observed_eligible.1
  simp [step, stopped]

end Ensemble.Bridges.ObservedHistory
