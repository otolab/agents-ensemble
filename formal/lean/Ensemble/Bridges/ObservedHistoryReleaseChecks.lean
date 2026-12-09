import Ensemble.Bridges.ObservedHistory

/-! 観測履歴の限定された検査。 -/
namespace Ensemble.Bridges.ObservedHistory
open Ensemble.Bridges.Composition
open Ensemble.Bridges.ConductorDispatchLifecycle
open Ensemble.Flow
open Ensemble.Vocabulary

/-- hold・入力終了を含む固定 prefix を、同じ具体履歴に適用する。 -/
def releasePrefix (events : List Ensemble.Bridges.Composition.Event) : History :=
  events.foldl (fun h event => match event with
    | .operatorInput input _ _ => accept h input .operatorInput
    | .operatorReport report _ _ _ => accept h report .watchReport
    | .operatorHold enabled => operatorReportHold h enabled
    | .operatorResumeWatch => operatorResumeWatch h
    | .operatorRecoveryContinue => operatorRecoveryContinue h
    | .operatorRequestReconnect => operatorRequestReconnect h
    | other => internal h other) {}

/-- #855 ReleaseIndependent の各 operator 操作に対応する具体履歴。 -/
def releaseOperation (h : History) (op : Ensemble.Flow.Operation) : History :=
  match op with
  | .resumeWatch => operatorResumeWatch h
  | .recoveryContinue => operatorRecoveryContinue h
  | .reconnect => operatorRequestReconnect h
  | .setDispatchHold false => conductorDispatchHold h false
  | .setReportHold false => operatorReportHold h false
  | _ => h

/-- 観測対象 item の report frozen 状態を concrete queue から bool で読む。 -/
def concreteReportFrozen (h : History) (id : Nat) : Bool :=
  match h.items.find? (fun item => item.actor == .operator && item.logicalId == id) with
  | none => false
  | some item =>
      (h.concrete.operator.queue.pending ++ h.concrete.operator.queue.held).any
        (fun event => event.id == item.concreteId && event.frozenBatchId.isSome)

/-- 限定履歴上で ReleaseIndependent が保護する抽象 field を比較する。 -/
def releaseFieldsPreserved (h : History) (op : Ensemble.Flow.Operation) : Bool := Id.run do
  let before := observeDispatchHeld h .operator
  let nextHistory := releaseOperation h op
  let after := observeDispatchHeld nextHistory .operator
  let ids := h.items.map (·.logicalId)
  let retained := ids.all fun id =>
    decide (before.items id = after.items id) &&
    (concreteReportFrozen h id == concreteReportFrozen nextHistory id)
  let shared := decide (before.retry = after.retry) && retained
  if !shared then return false
  match op with
  | .resumeWatch =>
      before.lease == after.lease &&
        before.pendingReconnects == after.pendingReconnects &&
        before.reportHold == after.reportHold &&
        before.dispatchHold == after.dispatchHold &&
        before.available == after.available &&
        before.attention == after.attention
  | .recoveryContinue =>
      before.lease == after.lease &&
        before.pendingReconnects == after.pendingReconnects &&
        before.reportHold == after.reportHold &&
        before.conversationHold == after.conversationHold &&
        before.dispatchHold == after.dispatchHold &&
        before.available == after.available
  | .reconnect =>
      before.reportHold == after.reportHold &&
        before.conversationHold == after.conversationHold &&
        before.dispatchHold == after.dispatchHold &&
        before.attention == after.attention
  | .setDispatchHold false =>
      before.reportHold == after.reportHold &&
        before.conversationHold == after.conversationHold &&
        before.available == after.available &&
        before.attention == after.attention
  | .setReportHold false =>
      before.conversationHold == after.conversationHold &&
        before.dispatchHold == after.dispatchHold &&
        before.available == after.available &&
        before.attention == after.attention
  | _ => true

/-- 固定探索で対象にする解除操作。 -/
def releaseOperations : List Ensemble.Flow.Operation :=
  [.resumeWatch, .recoveryContinue, .reconnect, .setReportHold false]

/- 初期状態・固定7操作の長さ4以下2801 prefix それぞれで、operator 側の4種類を検査する。
   operator item の held は候補観測で隠しているため、物理的な held の検査ではない。 -/
#guard ((tracesUpTo resumeAlphabet 4).length == 2801)
#guard ((tracesUpTo resumeAlphabet 4).all fun events =>
  (releaseOperations.all fun op => releaseFieldsPreserved (releasePrefix events) op))

/-- dispatch hold で実際に held へ移した conductor worker の具体履歴。 -/
def heldConductorReleaseHistory : History :=
  conductorDispatch
    (conductorDispatchHold
      (conductorAcceptWorker {} { id := 31, kind := .workerCompleted, name := "held" })
      true)
    1

/-- conductor の hold 解除後、held worker は次の選択まで buffer に残る。 -/
def conductorReleaseFieldsPreserved : Bool := Id.run do
  let h := heldConductorReleaseHistory
  let released := releaseOperation h (.setDispatchHold false)
  let sent := conductorDispatch released 2
  let heldBefore := h.concrete.conductor.hold.held.any (fun event => event.id == 31)
  let heldAfterRelease := released.concrete.conductor.hold.held.any (fun event => event.id == 31)
  let heldAfterSend := sent.concrete.conductor.hold.held.any (fun event => event.id == 31)
  return heldBefore &&
    h.concrete.conductor.hold.active && !released.concrete.conductor.hold.active &&
    heldAfterRelease && !heldAfterSend &&
    released.concrete.conductor.lifecycle == h.concrete.conductor.lifecycle &&
    released.concrete.conductor.batchState == h.concrete.conductor.batchState &&
    released.concrete.conductorSend == h.concrete.conductorSend &&
    released.concrete.conductorReconnect == h.concrete.conductorReconnect &&
    released.concrete.operator == h.concrete.operator &&
    released.concrete.autonomousTurns == h.concrete.autonomousTurns &&
    released.concrete.maxTurns == h.concrete.maxTurns &&
    sent.concrete.conductorSend.isSome &&
    sent.concreteMarks.any (fun mark => mark == .dispatched .conductor [31] 1)

#guard (conductorReleaseFieldsPreserved)

/- 会話 hold だけで保留された report は resume-watch で held から戻る。
   これは本ファイルの暫定観測であり、抽象 held の唯一の解釈を主張しない。 -/
/-- user 入力後の report は会話 hold に入る。 -/
def resumeHeldExample : History :=
  let h := accept {} { id := 1, user := true, bytes := 1 } .operatorInput
  accept h { id := 2, user := false, session := "s", reportId := some "r" } .watchReport

/- 同じ具体履歴で report の所在が held から pending に移る。 -/
#guard (decide (
  let h := resumeHeldExample
  let next := operatorResumeWatch h
  h.concrete.operator.queue.held.any (fun event => event.id == 2) &&
    !(next.concrete.operator.queue.held.any (fun event => event.id == 2)) &&
    next.concrete.operator.queue.pending.any (fun event => event.id == 2) &&
    next.concrete.operator.queue.reportHold == h.concrete.operator.queue.reportHold
))

/- hold 中の stall は held に移らず、具体 dispatch と受理観測を保つ。 -/
#guard (decide (
  let h := conductorDispatchHold {} true
  let h := conductorAcceptStall h { id := 4, kind := .stall }
  let sent := conductorDispatch h 1
  sent.supported && sent.concrete.conductor.hold.active &&
    sent.concreteMarks.any (fun mark => mark == .dispatched .conductor [4] 1) &&
    sent.entries.any (fun entry => entry.actor == .conductor &&
      entry.observations.contains (.accepted 4 .permissionStall)) &&
    sent.entries.any (fun entry => entry.actor == .conductor &&
      entry.observations.contains (.dispatched 4 1))
))

/- 同じ worker の複数項目を一束で dispatch し、各項目を同じ attempt に記録する。 -/
#guard (decide (
  let h := conductorAcceptWorker {} { id := 1, kind := .workerCompleted, name := "w" }
  let h := conductorAcceptWorker h { id := 2, kind := .workerCompleted, name := "w" }
  let sent := conductorDispatch h 1
  sent.supported &&
    h.items.all (fun item => item.pending) &&
    sent.items.all (fun item => !item.pending && item.lastAttempt == some 1) &&
    sent.concreteMarks.any (fun mark => mark == .dispatched .conductor [1, 2] 1) &&
    sent.entries.any (fun entry =>
      entry.observations.contains (.dispatched 1 1) &&
        entry.observations.contains (.dispatched 2 1))
))

/- 手動 hold も有効なら会話 hold の解除後も report は held に残る。 -/
#guard (decide (
  let h := operatorReportHold resumeHeldExample true
  let next := operatorResumeWatch h
  !next.concrete.operator.queue.conversationHold &&
    next.concrete.operator.queue.reportHold &&
    next.concrete.operator.queue.held.any (fun event => event.id == 2) &&
    !(next.concrete.operator.queue.pending.any (fun event => event.id == 2))
))

/- conductor の worker は hold 中に held に移り、解除後の dispatch で観測される。 -/
#guard (decide (
  let h := conductorAcceptWorker {} { id := 3, kind := .workerCompleted, name := "w" }
  let h := conductorDispatchHold h true
  let held := conductorDispatch h 1
  let released := conductorDispatchHold held false
  let sent := conductorDispatch released 2
  held.concrete.conductor.hold.held.any (fun event => event.id == 3) &&
    held.items.any (fun item => item.actor == .conductor && item.logicalId == 3 && item.pending) &&
    !(released.concrete.conductor.hold.active) &&
    released.concrete.conductor.hold.held.any (fun event => event.id == 3) &&
    !(sent.concrete.conductor.hold.held.any (fun event => event.id == 3)) &&
    sent.concrete.conductorSend.isSome && sent.supported &&
    sent.items.any (fun item => item.actor == .conductor && item.logicalId == 3 && !item.pending) &&
    sent.concreteMarks.any (fun mark => mark == .dispatched .conductor [3] 1)
))

/-- 有効な成功結果を記録する履歴では、観測上の availability も回復する。 -/
theorem observed_operator_reconnect_success (h : History) (lease : Ensemble.Bridges.ConductorDispatchLifecycle.Lease)
    (running : h.concrete.operator.stopped = false)
    (pending : h.concrete.operatorReconnect = some lease)
    (matching : h.concrete.operator.lifecycle.matches lease .reconnect = true) :
    (observe (operatorReconnectResult h true) .operator).available = true := by
  have available := operator_reconnect_success_available h.concrete lease running pending matching
  have same : (operatorReconnectResult h true).concrete = step h.concrete (.operatorReconnectResult true) := by
    simp only [operatorReconnectResult]
    split <;> rfl
  change (operatorReconnectResult h true).concrete.operator.lifecycle.available = true
  rw [same]
  exact available

/-- 履歴上の resume-watch も、手動 report hold を変えない。 -/
theorem observed_resume_preserves_reportHold (h : History) :
    (observe (operatorResumeWatch h) .operator).reportHold =
      (observe h .operator).reportHold := by
  have same : (operatorResumeWatch h).concrete = step h.concrete .operatorResumeWatch := by
    simp only [operatorResumeWatch]
    split <;> rfl
  change (operatorResumeWatch h).concrete.operator.queue.reportHold = h.concrete.operator.queue.reportHold
  rw [same]
  exact resumeWatch_preserves_reportHold h.concrete

/-- dispatch-held 観測でも resume-watch は手動 report hold を保持する。 -/
theorem dispatchHeld_resume_preserves_reportHold (h : History) :
    (observeDispatchHeld (operatorResumeWatch h) .operator).reportHold =
      (observeDispatchHeld h .operator).reportHold :=
  observed_resume_preserves_reportHold h

/- それぞれの hold を別主体の操作として保持し、resume-watch は report hold を維持する。 -/
#guard (decide (
  let h := operatorReportHold {} true
  let h := conductorDispatchHold h true
  let h := operatorResumeWatch h
  let h := conductorDispatchHold h false
  (observe h .operator).reportHold &&
    !(observe h .conductor).dispatchHold &&
    h.entries = [
      ⟨.operator, .operation (.setReportHold true), []⟩,
      ⟨.conductor, .operation (.setDispatchHold true), []⟩,
      ⟨.operator, .operation .resumeWatch, []⟩,
      ⟨.conductor, .operation (.setDispatchHold false), []⟩
    ]
))

/- 完了後の ack 失敗・待機・成功は send を繰り返さず、期限を観測する。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let input : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .completed, failureClass := .transport }
  let h := accept {} { id := 7, user := true, bytes := 1 } .operatorInput
  let h := internal h (.operatorBeginCommit 10 cfg 0 true false)
  let h := dispatch h "" ""
  let h := sendResult h input
  let waiting := operatorAckStep h (.operatorAckResult false 0)
  let retrying := operatorAckStep waiting (.operatorAdvanceAck 5000 false)
  let acknowledged := operatorAckStep retrying (.operatorAckResult true 5000)
  let done := operatorAckStep acknowledged .operatorFinishAcknowledged
  (observe waiting .operator).retry == .ack 5000 &&
    (observe retrying .operator).now == 5000 &&
    done.concrete.operator.ack == .idle &&
    done.concreteMarks == h.concreteMarks &&
    done.completed == h.completed
))

/- send 開始後の中断では、結果の有無と lease を区別する。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let h := accept {} { id := 7, user := true, bytes := 1 } .operatorInput
  let h := internal h (.operatorBeginCommit 10 cfg 0 true false)
  let h := dispatch h "" ""
  let h := internal h .operatorRequestStop
  let h := interruptSend h
  h.concrete.operator.stopped && h.concrete.operatorSend.isNone &&
    (observe h .operator).lease.isNone && h.concrete.operator.lifecycle.confirmationRequired &&
    h.entries = [
      ⟨.operator, .operation (.input 7), [.accepted 7 .operatorInput]⟩,
      ⟨.operator, .schedule 7, [.dispatched 7 1]⟩,
      ⟨.operator, .tick 0, []⟩
    ]
))

/- 同じ ID を別主体で保持しても、conductor の観測は operator の項目を変更しない。 -/
#guard (decide (
  let h := accept {} { id := 7, user := true } .operatorInput
  let h := conductorAcceptWorker h { id := 7, kind := .workerCompleted, name := "worker" }
  let h := conductorDispatch h 10
  let h := conductorCompleted h
  h.items.any (fun item => item.actor == .operator && item.logicalId == 7 && item.pending) &&
  h.items.any (fun item => item.actor == .conductor && item.logicalId == 7 && !item.pending) &&
  h.entries = [
    ⟨.operator, .operation (.input 7), [.accepted 7 .operatorInput]⟩,
    ⟨.conductor, .arrival .worker 7, [.accepted 7 .worker]⟩,
    ⟨.conductor, .schedule 7, [.dispatched 7 1]⟩,
    ⟨.conductor, .sendResult 1 .completed, []⟩
  ]
))

/- 正常実行で #855 の項目状態・attempt・完了が受理、dispatch、結果に対応する。
   これはこの固定列の検査であり、全遷移の観測整合性ではない。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let input : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .completed, failureClass := .transport }
  let accepted := accept {} { id := 7, user := true } .operatorInput
  let ready := internal accepted (.operatorBeginCommit 10 cfg 0 true false)
  let sending := dispatch ready "" ""
  let completed := sendResult sending input
  ((observe accepted .operator).items 7).map (fun x => x.kind == .operatorInput && x.status == .pending) == some true &&
  ((observe sending .operator).items 7).map (fun x => x.kind == .operatorInput && x.status == .dispatched) == some true &&
  (observe sending .operator).lastAttempt 7 == some 1 &&
  completed.completed.contains (Actor.operator, 1) && completed.supported
))

/- 空履歴から user を受理し、具体的な lease と単一 batch から schedule と
   dispatch を記録して send 完了を観測する。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let input : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .completed, failureClass := .transport }
  let h := accept {} { id := 7, user := true } .operatorInput
  let h := internal h (.operatorBeginCommit 10 cfg 0 true false)
  let h := dispatch h "" ""
  let h := sendResult h input
  h.entries = [
    ⟨.operator, .operation (.input 7), [.accepted 7 .operatorInput]⟩,
    ⟨.operator, .schedule 7, [.dispatched 7 1]⟩,
    ⟨.operator, .sendResult 1 .completed, []⟩
  ] && h.concrete.operator.ack != .idle
))

/- report 再投入は新たな物理 ID を得るが論理 ID を保ち、未完了結果と
   同じ観測上の遷移に requeue を記録する。 -/
#guard (decide (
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
  let h := retrySaved h
  h.entries = [
    ⟨.operator, .arrival .watchReport 7, [.accepted 7 .watchReport]⟩,
    ⟨.operator, .schedule 7, [.dispatched 7 1]⟩,
    ⟨.operator, .sendResult 1 .failed, [.requeued 7]⟩
  ] && h.items.any (fun item => item.logicalId == 7 && item.pending && item.concreteId != 7)
))

/- retry 保存待ちで入力終了すると、同じ失敗 attempt を requeue なしで
   記録し、後から受理した入力は保留状態を保つ。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let input : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .other, failureClass := .transport }
  let h := accept {} { id := 7, user := true } .operatorInput
  let h := internal h (.operatorBeginCommit 10 cfg 0 true false)
  let h := dispatch h "" ""
  let h := sendResult h input
  let h := accept h { id := 8, user := true } .operatorInput
  let h := internal h .operatorInputEnd
  let h := retryStopped h
  h.entries = [
    ⟨.operator, .operation (.input 7), [.accepted 7 .operatorInput]⟩,
    ⟨.operator, .schedule 7, [.dispatched 7 1]⟩,
    ⟨.operator, .operation (.input 8), [.accepted 8 .operatorInput]⟩,
    ⟨.operator, .sendResult 1 .failed, []⟩
  ] && h.concrete.operator.stopped && h.items.any (fun item => item.logicalId == 8 && item.pending)
))

end Ensemble.Bridges.ObservedHistory
