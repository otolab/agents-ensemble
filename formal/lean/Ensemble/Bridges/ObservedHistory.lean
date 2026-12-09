import Ensemble.Bridges.CompositionChecks
import Ensemble.Bridges.StoppedRecovery

/-! # 具体操作と観測履歴の接続（operator の初期部分）

TS の `run-operator-conversation.ts` と `operator-watch-dispatch.ts` に対応する。
具体 `System` を各段階で更新し、観測項目は論理 ID と report ID を別に保持する。
operator の report は空でない report ID を持つものに限定する。未対応の具体遷移、
conductor の未追跡項目を含む batch および全履歴の抽象状態への接続は含まない。
-/
namespace Ensemble.Bridges.ObservedHistory

open Ensemble.Bridges.Composition
open Ensemble.Bridges.ConductorDispatchLifecycle
open Ensemble.Flow
open Ensemble.Vocabulary

/-- 個々の観測と、その観測を生じた具体側の主体。 -/
inductive Actor where
  | conductor | operator
  deriving Repr, BEq, DecidableEq

/-- 同一 report の再投入時に queue の数値 ID が変わっても保持する論理項目。 -/
structure TrackedItem where
  actor : Actor
  logicalId : Nat
  concreteId : Nat
  kind : ItemKind
  reportId : Option String := none
  pending : Bool := true
  lastAttempt : Option Nat := none
  missingFromDispatch : Bool := false
  deriving BEq, DecidableEq

/-- 一つの抽象イベントと、同じ具体履歴から得た観測。 -/
structure Entry where
  actor : Actor
  event : Ensemble.Flow.Event
  observations : List Observation
  deriving DecidableEq

/-- 実際の batch 選択と send 開始は別の時点に記録する。ID は具体 queue の ID。 -/
inductive ConcreteMark where
  | selected (actor : Actor) (ids : List Nat)
  | dispatched (actor : Actor) (ids : List Nat) (attempt : Nat)
  deriving BEq, DecidableEq

/-- 具体状態と operator の論理項目、未完了 attempt、および観測履歴。 -/
structure History where
  concrete : System := {}
  items : List TrackedItem := []
  entries : List Entry := []
  delayedFailure : Option Nat := none
  completed : List (Actor × Nat) := []
  concreteMarks : List ConcreteMark := []
  operatorNow : Nat := 0
  supported : Bool := true

/-- 空の履歴から、入力または report を受け付ける。ID は履歴中で一意とする。 -/
def accept (h : History) (event : Ensemble.Bridges.OperatorDispatch.Event) (kind : ItemKind) : History :=
  if (kind != .operatorInput && kind != .watchReport) ||
      (kind == .watchReport && event.usableReportId.isNone) ||
      h.items.any (fun item => item.actor == .operator && item.logicalId == event.id) ||
      (h.concrete.operator.queue.pending ++ h.concrete.operator.queue.held).any (fun item => item.id == event.id) then h else
  let next := if kind == .operatorInput then
      step h.concrete (.operatorInput event true 1048576)
    else step h.concrete (.operatorReport event h.operatorNow 0 0)
  let accepted := (next.operator.queue.pending ++ next.operator.queue.held).any (fun item => item.id == event.id)
  if !accepted then { h with concrete := next } else
  let item : TrackedItem := ⟨.operator, event.id, event.id, kind, event.reportId, true, none, false⟩
  let abstractEvent := if kind == .operatorInput then Ensemble.Flow.Event.operation (.input event.id)
    else Ensemble.Flow.Event.arrival kind event.id
  { h with concrete := next, items := h.items ++ [item], entries := h.entries ++ [⟨.operator, abstractEvent, [.accepted event.id kind]⟩] }

/-- commit などの中間具体操作。抽象 dispatch は send 開始まで発行しない。 -/
def internal (h : History) (event : Ensemble.Bridges.Composition.Event) : History :=
  match event with
  | .operatorBeginCommit _ cfg now _ canInspect =>
    if now < h.operatorNow then { h with supported := false } else
    let next := step h.concrete event
    let s := h.concrete
    let maySelect := !s.operator.stopped && !s.operator.retryPending &&
      s.operator.pendingReconnects == 0 && s.operator.ack == .idle &&
      s.operatorPreparing.isNone && s.operator.lifecycle.canDispatch &&
      canInspect == s.operatorCanInspectRecovery
    let (_, selected) := s.operator.queue.selectBatch s.operator.selection cfg now
    match if maySelect then selected else none with
    | some batch =>
      { h with concrete := next, operatorNow := now, concreteMarks := h.concreteMarks ++ [.selected .operator (batch.events.map (·.id))] }
    | none => { h with concrete := next, operatorNow := now }
  | .operatorCommitApply _ _ now =>
    if now < h.operatorNow then { h with supported := false }
    else { h with concrete := step h.concrete event, operatorNow := now }
  | .operatorRefreshReport persisted _persistedReadyAt =>
    let present := (h.concrete.operator.queue.pending ++ h.concrete.operator.queue.held).any
      (fun queued => !queued.user && persisted.usableReportId.isSome &&
        queued.usableReportId == persisted.usableReportId)
    let next := step h.concrete event
    if !present then { h with concrete := next, supported := false }
    else { h with concrete := next, entries := h.entries ++
      [⟨.operator, .tick h.operatorNow, []⟩] }
  | .operatorCommitStopped .. =>
    let next := step h.concrete event
    if next.operator.stopped && !h.concrete.operator.stopped then
      { h with concrete := next, entries := h.entries ++ [⟨.operator, .tick 0, []⟩] }
    else { h with concrete := next }
  | .operatorInputEnd | .operatorRequestStop =>
    { h with concrete := step h.concrete event }
  | .operatorWaitStopped =>
    let next := step h.concrete event
    if next.operator.stopped && !h.concrete.operator.stopped then
      { h with concrete := next, entries := h.entries ++
        [⟨.operator, .tick h.operatorNow, []⟩] }
    else { h with concrete := next, supported := false }
  | .operatorFinishInput =>
    let next := step h.concrete event
    if next.operator.stopped && !h.concrete.operator.stopped then
      { h with concrete := next, entries := h.entries ++ [⟨.operator, .tick h.operatorNow, []⟩] }
    else { h with concrete := next }
  | _ => { h with concrete := step h.concrete event, supported := false }

/- 入力終了後の loop return を履歴に残す。pending user がある間は return しない。 -/
#guard (decide (
  let ended := internal {} .operatorInputEnd
  let finished := internal ended .operatorFinishInput
  let pending := accept {} { id := 7, user := true } .operatorInput
  let pending := internal pending .operatorInputEnd
  let waiting := internal pending .operatorFinishInput
  finished.supported && finished.concrete.operator.stopped &&
    finished.entries = [⟨.operator, .tick 0, []⟩] &&
    waiting.supported && !waiting.concrete.operator.stopped &&
    waiting.entries = pending.entries
))

/- 未対応の観測は明示しつつ、具体遷移自体は履歴から落とさない。 -/
#guard (decide (
  let h := internal {} (.operatorHold true)
  !h.supported && h.concrete.operator.queue.reportHold && h.entries.isEmpty
))

/-- 実際の send 開始を確認して batch の schedule と dispatch を記録する。 -/
def dispatch (h : History) (batchId payload : String) : History :=
  let next := step h.concrete (.operatorCommitSuccess batchId payload)
  match h.concrete.operatorSend, next.operatorSend, next.operator.batch with
  | none, some lease, event :: events =>
    let selected := (event :: events).filterMap fun e =>
      h.items.find? (fun item => item.actor == .operator && item.pending && item.concreteId == e.id)
    if selected.length != events.length + 1 then { h with concrete := next, supported := false } else
    match selected with
    | [] => { h with concrete := next }
    | item :: _ =>
      let items := h.items.map fun x => if x.actor == .operator && selected.any (fun y => y.logicalId == x.logicalId) then
        { x with pending := false, lastAttempt := some lease.id } else x
      let observations := selected.map fun selectedItem => Observation.dispatched selectedItem.logicalId lease.id
      { h with concrete := next, items, entries := h.entries ++ [⟨.operator, .schedule item.logicalId, observations⟩], concreteMarks := h.concreteMarks ++ [.dispatched .operator ((event :: events).map (·.id)) lease.id] }
  | _, _, _ => { h with concrete := next }

/-- send 完了を観測し、失敗は report の再投入または停止まで遅延する。 -/
def sendResult (h : History) (input : SettlementInput) : History :=
  let next := step h.concrete (.operatorSendResult input h.operatorNow)
  match h.concrete.operatorSend, next.operatorSend with
  | some lease, none =>
    if next.operator.retryPending then { h with concrete := next, delayedFailure := some lease.id }
    else if next.operator.ack != .idle then
      { h with concrete := next, completed := h.completed ++ [(.operator, lease.id)], entries := h.entries ++ [⟨.operator, .sendResult lease.id .completed, []⟩] }
    else { h with concrete := next, supported := false }
  | _, _ => { h with concrete := next }

/-- 保存成功後、同一 deadline での report 再投入を記録する。 -/
def retrySaved (h : History) : History :=
  let next := step h.concrete (.operatorRetryResult true)
  match h.delayedFailure with
  | none => { h with concrete := next }
  | some attempt =>
    if next.operator.retryPending || next.operator.stopped then { h with concrete := next } else
    let updates := h.items.filterMap fun item =>
      if item.actor != .operator || item.kind != .watchReport || item.lastAttempt != some attempt then none else
      (next.operator.queue.pending ++ next.operator.queue.held).find? (fun e => e.reportId.isSome && e.reportId == item.reportId) |>.map (fun event => (item.logicalId, event.id))
    let expected := h.items.filter fun item =>
      item.actor == .operator && item.kind == .watchReport && item.lastAttempt == some attempt
    let items := h.items.map fun item => match if item.actor == .operator then updates.find? (fun x => x.1 == item.logicalId) else none with
      | none => item
      | some (_, concreteId) => { item with concreteId, pending := true }
    { h with concrete := next, items, entries := h.entries ++ [⟨.operator, .sendResult attempt .failed, updates.map (fun x => .requeued x.1)⟩], delayedFailure := none, supported := h.supported && updates.length == expected.length }

/-- retry 保存待ちの停止後、遅延した失敗結果を再投入なしで記録する。 -/
def retryStopped (h : History) : History :=
  let next := step h.concrete .operatorRetryStopped
  match h.delayedFailure with
  | some attempt => if next.operator.stopped && !h.concrete.operator.stopped then
      { h with concrete := next, entries := h.entries ++ [⟨.operator, .sendResult attempt .failed, []⟩], delayedFailure := none }
    else { h with concrete := next }
  | none => { h with concrete := next }

/-- 保存の例外終了も未完了結果を記録するが、停止理由は具体状態に残す。 -/
def retryException (h : History) : History :=
  let next := step h.concrete .operatorRetryException
  match h.delayedFailure with
  | some attempt => if next.operator.stopped && !h.concrete.operator.stopped then
      { h with concrete := next, entries := h.entries ++ [⟨.operator, .sendResult attempt .failed, []⟩], delayedFailure := none }
    else { h with concrete := next }
  | none => { h with concrete := next }

/-- send 待機中断は未完了・確認待ちを確定し、停止を記録する。 -/
def interruptSend (h : History) : History :=
  let next := step h.concrete .operatorInterruptSend
  if next.operator.stopped && !h.concrete.operator.stopped then
    { h with concrete := next, entries := h.entries ++ [⟨.operator, .tick h.operatorNow, []⟩] }
  else { h with concrete := next }

/-- reconnect 要求が具体側で受理された場合に操作を記録する。 -/
def operatorRequestReconnect (h : History) : History :=
  let next := step h.concrete .operatorRequestReconnect
  if next.operator.pendingReconnects > h.concrete.operator.pendingReconnects then
    { h with concrete := next, entries := h.entries ++ [⟨.operator, .operation .reconnect, []⟩] }
  else { h with concrete := next }

/-- lease 取得は内部遷移として記録する。#855 の tick は内部遷移も許す。 -/
def operatorBeginReconnect (h : History) (token : Nat) : History :=
  let next := step h.concrete (.operatorBeginReconnect token)
  if h.concrete.operatorReconnect.isNone && next.operatorReconnect.isSome then
    { h with concrete := next, entries := h.entries ++ [⟨.operator, .tick 0, []⟩] }
  else { h with concrete := next }

/-- 実際に lease が決済された場合だけ結果を記録する。 -/
def operatorReconnectResult (h : History) (success : Bool) : History :=
  let next := step h.concrete (.operatorReconnectResult success)
  if h.concrete.operatorReconnect.isSome && next.operatorReconnect.isNone then
    { h with concrete := next, entries := h.entries ++ [⟨.operator, .reconnectResult success, []⟩] }
  else { h with concrete := next }

/-- operator の解除操作は、停止・入力終了による受付拒否を区別して記録する。 -/
def operatorResumeWatch (h : History) : History :=
  let next := step h.concrete .operatorResumeWatch
  if h.concrete.operator.stopped || h.concrete.operatorInputEnded then
    { h with concrete := next }
  else
    { h with concrete := next, entries := h.entries ++ [⟨.operator, .operation .resumeWatch, []⟩] }

/-- operator の recovery continue を具体状態と履歴に反映する。 -/
def operatorRecoveryContinue (h : History) : History :=
  let next := step h.concrete .operatorRecoveryContinue
  if h.concrete.operator.stopped || h.concrete.operatorInputEnded then
    { h with concrete := next }
  else
    { h with concrete := next, entries := h.entries ++ [⟨.operator, .operation .recoveryContinue, []⟩] }

/-- operator の report hold 操作を主体別に記録する。 -/
def operatorReportHold (h : History) (enabled : Bool) : History :=
  let next := step h.concrete (.operatorHold enabled)
  if h.concrete.operator.stopped then { h with concrete := next }
  else
    { h with concrete := next, entries := h.entries ++ [⟨.operator, .operation (.setReportHold enabled), []⟩] }

/-- conductor の hold は operator と別の主体に記録する。 -/
def conductorDispatchHold (h : History) (enabled : Bool) : History :=
  let next := step h.concrete (.conductorHold enabled)
  { h with concrete := next, entries := h.entries ++ [⟨.conductor, .operation (.setDispatchHold enabled), []⟩] }

/-- 送信済み batch の ack 成否・待機・後処理。send の再実行は行わない。 -/
def operatorAckStep (h : History) (event : Ensemble.Bridges.Composition.Event) : History :=
  match event with
  | .operatorAckResult _ now | .operatorAdvanceAck now _ =>
    if now < h.operatorNow then { h with supported := false } else
    let next := step h.concrete event
    if next.operator.ack != h.concrete.operator.ack then
      { h with concrete := next, operatorNow := now, entries := h.entries ++ [⟨.operator, .tick now, []⟩] }
    else { h with concrete := next, operatorNow := now }
  | .operatorFinishAcknowledged =>
    let next := step h.concrete event
    if next.operator.ack != h.concrete.operator.ack then
      { h with concrete := next, entries := h.entries ++ [⟨.operator, .tick h.operatorNow, []⟩] }
    else { h with concrete := next }
  | _ => { h with supported := false }

/-- ack の対象とする各操作は dispatch の具体記録を追加しない。 -/
theorem operatorAckStep_preserves_dispatch_marks (h : History)
    (event : Ensemble.Bridges.Composition.Event) :
    (operatorAckStep h event).concreteMarks = h.concreteMarks := by
  cases event <;> simp [operatorAckStep] <;> split <;> (try split) <;> rfl

/-- conductor が worker 完了を受理し、その主体に属する項目として記録する。 -/
def conductorAcceptWorker (h : History) (event : ConductorTransitionContract.Selection.Event) : History :=
  if event.kind != .workerCompleted ||
      h.items.any (fun item => item.actor == .conductor && item.logicalId == event.id) ||
      h.concrete.conductor.queue.any (fun item => item.id == event.id) then h else
  let next := step h.concrete (.conductorEnqueue event)
  let item : TrackedItem := ⟨.conductor, event.id, event.id, .worker, none, true, none, false⟩
  { h with concrete := next, items := h.items ++ [item], entries := h.entries ++ [⟨.conductor, .arrival .worker event.id, [.accepted event.id .worker]⟩] }

/-- permission stall を conductor の独立した受理項目として記録する。 -/
def conductorAcceptStall (h : History) (event : ConductorTransitionContract.Selection.Event) : History :=
  if event.kind != .stall ||
      h.items.any (fun item => item.actor == .conductor && item.logicalId == event.id) ||
      h.concrete.conductor.queue.any (fun item => item.id == event.id) then h else
  let next := step h.concrete (.conductorEnqueue event)
  let item : TrackedItem := ⟨.conductor, event.id, event.id, .permissionStall, none, true, none, false⟩
  { h with concrete := next, items := h.items ++ [item], entries := h.entries ++
    [⟨.conductor, .arrival .permissionStall event.id, [.accepted event.id .permissionStall]⟩] }

/-- conductor が追跡済み項目を batch として dispatch した場合に観測を記録する。 -/
def conductorDispatch (h : History) (token : Nat) : History :=
  let next := step h.concrete (.conductorBeginSend token 0 none none true)
  match h.concrete.conductorSend, next.conductorSend with
  | none, some lease =>
    let removed := h.items.filter fun item =>
      item.actor == .conductor && item.pending &&
        (h.concrete.conductor.queue.any (fun e => e.id == item.concreteId) ||
          h.concrete.conductor.hold.held.any (fun e => e.id == item.concreteId)) &&
        !(next.conductor.queue.any (fun e => e.id == item.concreteId)) &&
        !(next.conductor.hold.held.any (fun e => e.id == item.concreteId))
    let removedConcrete := (h.concrete.conductor.queue ++ h.concrete.conductor.hold.held).filter fun e =>
      !(next.conductor.queue.any (fun x => x.id == e.id)) &&
        !(next.conductor.hold.held.any (fun x => x.id == e.id))
    if removed.length != removedConcrete.length then { h with concrete := next, supported := false } else
    match removed with
    | item :: _ =>
      let items := h.items.map fun x => if x.actor == .conductor &&
          removed.any (fun item => item.logicalId == x.logicalId) then
        { x with pending := false, lastAttempt := some lease.id } else x
      let ids := removed.map (·.concreteId)
      let observations := removed.map fun item => Observation.dispatched item.logicalId lease.id
      { h with concrete := next, items, entries := h.entries ++ [⟨.conductor, .schedule item.logicalId, observations⟩], concreteMarks := h.concreteMarks ++ [.selected .conductor ids, .dispatched .conductor ids lease.id] }
    | _ => { h with concrete := next, supported := false }
  | _, _ => { h with concrete := next }

/-- conductor の成功結果を観測する。失敗や settlement 例外は未接続。 -/
def conductorCompleted (h : History) : History :=
  let input : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .issue, status := .completed, failureClass := .transport }
  let next := step h.concrete (.conductorSendResult input)
  match h.concrete.conductorSend, next.conductorSend with
  | some lease, none =>
    { h with concrete := next, completed := h.completed ++ [(.conductor, lease.id)], entries := h.entries ++ [⟨.conductor, .sendResult lease.id .completed, []⟩] }
  | _, _ => { h with concrete := next }

/-- 対象主体の具体 lifecycle と追跡履歴を #855 の状態へ写す試作。 -/
def observe (h : History) (actor : Actor) : State :=
  let lifecycle := if actor == .operator then h.concrete.operator.lifecycle else h.concrete.conductor.lifecycle
  let itemAt := fun id => h.items.find? (fun item => item.actor == actor && item.logicalId == id && !item.missingFromDispatch)
  { lease := lifecycle.activeLease.map (fun lease => if lease.kind == .send then .send lease.id else .reconnect)
    available := lifecycle.available
    attention := lifecycle.pendingAttemptId.isSome
    dispatchHold := if actor == .conductor then h.concrete.conductor.hold.active else false
    conversationHold := if actor == .operator then h.concrete.operator.queue.conversationHold else false
    reportHold := if actor == .operator then h.concrete.operator.queue.reportHold else false
    held := fun id => match itemAt id with
      | none => False
      | some item => if actor == .operator then
          h.concrete.operator.queue.held.any (fun event => event.id == item.concreteId) = true
        else h.concrete.conductor.hold.held.any (fun event => event.id == item.concreteId) = true
    pendingReconnects := if actor == .operator then h.concrete.operator.pendingReconnects else 0
    retry := if actor == .operator && h.concrete.operator.retryPending then .send (h.concrete.operator.retryStoredAt.getD 0)
      else if actor == .operator then match h.concrete.operator.ack with
        | .waiting _ _ readyAt => .ack readyAt
        | _ => .none
      else .none
    frozen := fun id => match itemAt id with
      | none => False
      | some item => actor == .operator ∧
          (h.concrete.operator.queue.pending ++ h.concrete.operator.queue.held).any
            (fun event => event.id == item.concreteId && event.frozenBatchId.isSome) = true
    items := fun id => (itemAt id).map fun item => ⟨item.kind, if item.pending then .pending else .dispatched⟩
    lastAttempt := fun id => (itemAt id).bind (·.lastAttempt)
    completed := fun attempt => (actor, attempt) ∈ h.completed
    now := if actor == .operator then h.operatorNow else 0 }

/-- `held` を conductor の dispatch hold に対応させる別の試作観測。
    operator の会話 hold と手動 hold は独立した field に残し、物理 queue の所在は
    具体履歴で保持する。全遷移での忠実性はまだ示していない。 -/
def observeDispatchHeld (h : History) (actor : Actor) : State :=
  { observe h actor with
    held := fun id => if actor == .operator then False else (observe h actor).held id }

/-- この観測では operator の会話・手動 hold を元の具体状態から読む。 -/
theorem dispatchHeld_operator_holds (h : History) :
    (observeDispatchHeld h .operator).conversationHold = h.concrete.operator.queue.conversationHold ∧
    (observeDispatchHeld h .operator).reportHold = h.concrete.operator.queue.reportHold := by
  exact ⟨rfl, rfl⟩

/-- operator の物理 queue 移動は、conductor の dispatch-held 観測を変えない。 -/
theorem dispatchHeld_resume_operator_held (h : History) :
    (observeDispatchHeld (operatorResumeWatch h) .operator).held =
      (observeDispatchHeld h .operator).held := by
  rfl

/-- operator の physical held queue は、この観測の抽象 `held` に入れない。 -/
theorem dispatchHeld_operator_held_false (h : History) (id : EventId) :
    (observeDispatchHeld h .operator).held id = False := by
  rfl

end Ensemble.Bridges.ObservedHistory
