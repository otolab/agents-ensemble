import Ensemble.Bridges.ConductorQueue
import Ensemble.Bridges.OperatorDispatch
import Ensemble.Flow.Spec

/-! # conductor と operator の具体状態

両者は別プロセスの状態を保持し、同じ lifecycle の定義をそれぞれ使用する。
`operatorMessageDelivered` は UDS が通常 message を受け付けた結果を外部から与える。
operator 自身の agent send が conductor への message を自動生成するとは仮定しない。
watch report の到着も外部入力であり、poll、永続化、通信の成否は表さない。
このファイルは操作の接続を作る途中段階であり、全イベントや抽象仕様をまだ網羅しない。
TS との対応状況と各性質の検査範囲は `../AsIs/Composition.md` を参照する。
-/
/-! 各 step がまとめる順序はこの限定モデルの遷移粒度であり、TS の全 callback・例外に対する原子性保証ではない。 -/

namespace Ensemble.Bridges.Composition

open Ensemble.Bridges.ConductorDispatchLifecycle

/-- retry 保存待ちから抜けた理由。timeout は継続であり終了理由ではない。 -/
inductive RetryExit where
  | stopped | exception
  deriving Repr, BEq, DecidableEq

/-- process 内で払い出す reservation の識別子と入力 byte 数。 -/
structure Reservation where
  id : Nat
  bytes : Nat
  deriving Repr, BEq, DecidableEq

/-- 二つの独立した実行主体と、各主体が保有する reconnect lease。 -/
structure System where
  conductor : Ensemble.Bridges.ConductorQueue.Driver := {}
  operator : Ensemble.Bridges.OperatorDispatch.Runner := {}
  conductorReconnect : Option Lease := none
  operatorReconnect : Option Lease := none
  operatorSend : Option Lease := none
  operatorInbox : Inbox := {}
  conductorSend : Option Lease := none
  conductorInbox : Inbox := {}
  conductorError : Option SettlementError := none
  autonomousTurns : Nat := 0
  maxTurns : Nat := 0
  nextAutonomousTurns : Option Nat := none
  operatorRetryExit : Option RetryExit := none
  /-- TTY の入力終了。送信の停止や lifecycle の availability とは別。 -/
  operatorInputEnded : Bool := false
  /-- requestStop による送信抑止。入力終了とは独立する。 -/
  operatorStopRequested : Bool := false
  /-- commit 待機中に保持する batch と、その予約。 -/
  operatorPreparing : Option Ensemble.Bridges.OperatorDispatch.Batch := none
  operatorReservation : Option Reservation := none
  operatorNextReservationId : Nat := 0
  operatorCanInspectRecovery : Bool := false
  operatorCommitLease : Option Lease := none
  operatorCommitInputEndedAtStart : Bool := false
  operatorCommitApplied : Option Bool := none
  operatorCommitConfig : Option Ensemble.Bridges.OperatorDispatch.Scheduling := none

/-- それぞれの実行主体に渡す操作と外部から返る reconnect の結果。 -/
inductive Event where
  | conductorEnqueue (event : ConductorTransitionContract.Selection.Event)
  | operatorMessageDelivered (id : Nat) (bytes : Nat)
  | conductorHold (enabled : Bool)
  | conductorBeginReconnect (token : Nat)
  | conductorReconnectResult (success aborted : Bool)
  | conductorBeginSend (token running : Nat)
      (pending : Option (List String)) (byteLimit : Option Nat) (reservationOk : Bool)
  | conductorSendResult (input : SettlementInput)
  | operatorInput (event : Ensemble.Bridges.OperatorDispatch.Event) (nonblank : Bool) (limit : Nat)
  | operatorInputEnd
  | operatorRequestStop
  | operatorWaitStopped
  | operatorFinishInput
  | operatorReport (event : Ensemble.Bridges.OperatorDispatch.Event) (now delay maxWait : Nat)
  | operatorHold (enabled : Bool)
  | operatorResumeWatch
  | operatorRecoveryContinue
  | operatorRequestReconnect
  | operatorBeginReconnect (token : Nat)
  | operatorReconnectResult (success : Bool)
  | operatorBeginCommit (token : Nat) (config : Ensemble.Bridges.OperatorDispatch.Scheduling)
      (now : Nat) (reservationOk hasReservation : Bool)
  | operatorCommitSuccess (batchId payload : String)
  | operatorCommitApply (batchId payload : String) (now : Nat)
  | operatorCommitStopped (batchId payload : String) (committed : Bool)
  | operatorCommitException (batchId payload : String) (committed durable : Bool)
  | operatorSendResult (input : SettlementInput) (now : Nat)
  | operatorInterruptSend
  | operatorRetryResult (success : Bool)
  | operatorRefreshReport (persisted : Ensemble.Bridges.OperatorDispatch.Event) (persistedReadyAt : Nat)
  | operatorRetryStopped
  | operatorRetryException
  | operatorAckResult (success : Bool) (now : Nat)
  | operatorAdvanceAck (now : Nat) (stopped : Bool)
  | operatorFinishAcknowledged

/-- 状態を共有せず、指定した主体の既存モデルを呼び出す同期遷移。 -/
def step (s : System) : Event → System
  | .conductorEnqueue event =>
    { s with conductor := { s.conductor with queue := Ensemble.Bridges.ConductorQueue.enqueue s.conductor.queue event } }
  | .operatorMessageDelivered id bytes =>
    let event : ConductorTransitionContract.Selection.Event := { id, kind := .operator, bytes }
    { s with conductor := { s.conductor with queue := Ensemble.Bridges.ConductorQueue.enqueue s.conductor.queue event } }
  | .conductorHold enabled =>
    let (hold, queue) := Ensemble.Bridges.ConductorQueue.setHold s.conductor.hold s.conductor.queue enabled
    { s with conductor := { s.conductor with hold, queue } }
  | .conductorBeginReconnect token =>
    if s.conductorError.isSome then s else
    let (d, selected) := Ensemble.Bridges.ConductorQueue.chooseDispatch s.conductor 0 0 0 none none true
    match selected with
    | some dispatch =>
      if dispatch.batch.source == .reconnect then
        let (d, lease) := Ensemble.Bridges.ConductorQueue.beginDispatch d dispatch token
        { s with conductor := d, conductorReconnect := lease.orElse (fun _ => s.conductorReconnect) }
      else { s with conductor := d }
    | none => { s with conductor := d }
  | .conductorReconnectResult success aborted =>
    if s.conductorError.isSome then s else
    match s.conductorReconnect with
    | none => s
    | some lease =>
      match Ensemble.Bridges.ConductorQueue.settleReconnect s.conductor lease success aborted with
      | .error _ => s
      | .ok d => { s with conductor := d, conductorReconnect := none }
  | .conductorBeginSend token running pending byteLimit reservationOk =>
    if s.conductorError.isSome then s else
    let (d, selected) := Ensemble.Bridges.ConductorQueue.chooseDispatch s.conductor s.autonomousTurns s.maxTurns running pending byteLimit reservationOk
    match selected with
    | none => { s with conductor := d }
    | some dispatch =>
      if dispatch.batch.source == .reconnect then { s with conductor := d } else
      let (d, lease) := Ensemble.Bridges.ConductorQueue.beginDispatch d dispatch token
      match lease with
      | none => { s with conductor := d }
      | some lease =>
        let events := dispatch.batch.events
        let nextTurns :=
          if events.all (fun e => e.kind == .reconnect || e.kind == .recoveryReport) then s.autonomousTurns
          else if events.any (fun e => e.kind == .operator) then 0
          else s.autonomousTurns + 1
        { s with conductor := Ensemble.Bridges.ConductorQueue.recordSend d dispatch, conductorSend := some lease, nextAutonomousTurns := some nextTurns }
  | .conductorSendResult input =>
    if s.conductorError.isSome then s else
    match s.conductorSend with
    | none => s
    | some lease =>
      let result := settleConductorDispatch s.conductor.lifecycle { input with lease, workflow := .issue } s.conductorInbox
      let conductor := { s.conductor with lifecycle := result.lifecycle }
      match result.result with
      | .ok _ => { s with conductor, conductorInbox := result.inbox, conductorSend := none, autonomousTurns := s.nextAutonomousTurns.getD s.autonomousTurns, nextAutonomousTurns := none }
      | .error error => { s with conductor, conductorInbox := result.inbox, conductorError := some error }
  | .operatorInput event nonblank limit =>
    if s.operator.stopped || s.operatorInputEnded then s else
    let (queue, _) := s.operator.queue.handleUser event nonblank limit
    { s with operator := { s.operator with queue } }
  | .operatorInputEnd =>
    { s with operatorInputEnded := true }
  | .operatorRequestStop =>
    { s with operatorStopRequested := true }
  | .operatorWaitStopped =>
    if s.operatorStopRequested && s.operatorSend.isNone &&
        s.operatorPreparing.isNone && !s.operator.retryPending &&
        s.operator.ack == .idle then
      { s with operator := { s.operator with stopped := true } }
    else s
  | .operatorFinishInput =>
    if s.operatorInputEnded && !s.operator.stopped &&
        !(s.operator.queue.pending.any (·.user)) &&
        s.operator.pendingReconnects == 0 &&
        s.operatorSend.isNone && !s.operator.retryPending &&
        s.operatorPreparing.isNone &&
        s.operatorReconnect.isNone && s.operator.ack == .idle then
      { s with operator := { s.operator with stopped := true } }
    else s
  | .operatorReport event now delay maxWait =>
    if s.operator.stopped then s else
    let queue := s.operator.queue.enqueueReport event now delay maxWait
    { s with operator := { s.operator with queue } }
  | .operatorHold enabled =>
    if s.operator.stopped then s else
    let (queue, _) := s.operator.queue.setHold enabled
    { s with operator := { s.operator with queue } }
  | .operatorResumeWatch =>
    if s.operator.stopped || s.operatorInputEnded then s else
    let (queue, _) := s.operator.queue.resumeWatch
    { s with operator := { s.operator with queue } }
  | .operatorRecoveryContinue =>
    if s.operatorInputEnded then s else
    { s with operator := (s.operator.recoveryContinue none).1 }
  | .operatorRequestReconnect =>
    if s.operatorInputEnded then s else
    { s with operator := s.operator.requestReconnect }
  | .operatorBeginReconnect token =>
    let (operator, lease) := s.operator.beginReconnect token
    { s with operator, operatorReconnect := lease.orElse (fun _ => s.operatorReconnect) }
  | .operatorReconnectResult success =>
    if s.operator.stopped then s else
    match s.operatorReconnect with
    | none => s
    | some lease =>
      match s.operator.settleReconnect lease success with
      | .error _ => s
      | .ok operator => { s with operator, operatorReconnect := none }
  | .operatorBeginCommit token config now reservationOk canInspect =>
    if s.operator.stopped || !s.operator.lifecycle.canDispatch || s.operator.retryPending || s.operator.pendingReconnects > 0 ||
        s.operator.ack != .idle || s.operatorPreparing.isSome ||
        canInspect != s.operatorCanInspectRecovery then s else
    let (queue, selected) := s.operator.queue.selectBatch s.operator.selection config now
    let s := { s with operator := { s.operator with queue } }
    match selected with
    | none => s
    | some batch =>
      let users := batch.events.filter (·.user)
      let bytes := users.foldl (fun n event => n + event.bytes) 0
      if canInspect && (!reservationOk || (!users.isEmpty && bytes > 1048576)) then s else
      let (operator, lease) := s.operator.beginSend token
      match lease with
      | none => { s with operator }
      | some lease =>
        let reservation := if canInspect && !users.isEmpty then some ⟨s.operatorNextReservationId, bytes⟩ else none
        let (operator, batch, applied) := if batch.session.isNone || batch.batchId.isSome then
          let (queue, batch, current) := if batch.batchId.isSome then operator.queue.isBatchCurrent operator.selection config now batch else (operator.queue, batch, true)
          if current then
            let (queue, batch, applied) := queue.commitBatch batch "" ""
            ({ operator with queue }, batch, some applied)
          else ({ operator with queue }, batch, some false)
          else (operator, batch, none)
        { s with operator, operatorPreparing := some batch, operatorCommitLease := some lease, operatorReservation := reservation, operatorNextReservationId := s.operatorNextReservationId + if reservation.isSome then 1 else 0, operatorCommitInputEndedAtStart := s.operatorInputEnded, operatorCommitApplied := applied, operatorCommitConfig := some config }
  | .operatorCommitApply batchId payload now =>
    match s.operatorPreparing, s.operatorCommitLease, s.operatorCommitConfig with
    | some batch, some _, some config =>
      if s.operatorCommitApplied.isSome then s else
      let (queue, batch, current) := s.operator.queue.isBatchCurrent s.operator.selection config now batch
      let (queue, batch, applied) := if current then queue.commitBatch batch batchId payload else (queue, batch, false)
      { s with operator := { s.operator with queue }, operatorPreparing := some batch, operatorCommitApplied := some applied }
    | _, _, _ => s
  | .operatorCommitSuccess batchId payload =>
    match s.operatorPreparing, s.operatorCommitLease with
    | some batch, some lease =>
      if s.operator.stopped || s.operatorStopRequested ||
          (s.operatorInputEnded && !s.operatorCommitInputEndedAtStart) then s else
      let _ := (batchId, payload)
      match s.operatorCommitApplied with
      | none => s
      | some committed =>
      let operator := s.operator
      if !committed then
        match operator.settleBeforeSend lease .rejected with
        | .ok operator => { s with operator, operatorPreparing := none, operatorCommitLease := none, operatorReservation := none, operatorCommitApplied := none }
        | .error _ => s
      else
        let operator := { operator with batch := batch.events, batchUsedContinuation := batch.usedContinuation }
        { s with operator, operatorPreparing := none, operatorCommitLease := none, operatorSend := some lease, operatorCommitApplied := none }
    | _, _ => s
  | .operatorCommitStopped batchId payload committed =>
    match s.operatorPreparing, s.operatorCommitLease with
    | some batch, some lease =>
      if !(s.operatorStopRequested || (s.operatorInputEnded && !s.operatorCommitInputEndedAtStart)) then s else
      let _ := (batchId, payload)
      if (committed && s.operatorCommitApplied != some true) ||
          (!committed && s.operatorCommitApplied == some true) then s else
      let queue := if committed && batch.session.isNone then
          let pending := batch.events.foldl (fun pending event =>
            if pending.any (fun present => present.id == event.id) then pending else pending ++ [event])
            s.operator.queue.pending
          { s.operator.queue with pending := Ensemble.Bridges.OperatorDispatch.orderEvents pending }
        else s.operator.queue
      match ({ s.operator with queue }).settleBeforeSend lease .stopped with
      | .ok operator => { s with operator := { operator with stopped := true }, operatorPreparing := none, operatorCommitLease := none, operatorReservation := none, operatorCommitApplied := none }
      | .error _ => s
    | _, _ => s
  | .operatorCommitException batchId payload committed durable =>
    match s.operatorPreparing, s.operatorCommitLease with
    | some batch, some lease =>
      if s.operatorCommitApplied.isSome && s.operatorCommitApplied != some committed then s else
      let (queue, batch) := if committed && s.operatorCommitApplied.isNone then
        let (q, b, _) := s.operator.queue.commitBatch batch batchId payload
        (q, b)
        else (s.operator.queue, batch)
      let (queue, _) := queue.afterCommitError batch committed durable
      match ({ s.operator with queue }).settleBeforeSend lease .error with
      | .ok operator => { s with operator, operatorPreparing := none, operatorCommitLease := none, operatorReservation := none, operatorCommitApplied := none }
      | .error _ => s
    | _, _ => s
  | .operatorSendResult input now =>
    match s.operatorSend with
    | none => s
    | some lease =>
      if s.operator.stopped then s else
      let (operator, result) := s.operator.settleSend
        { input with lease, hasInbox := true, hasReservation := s.operatorReservation.isSome, inputTooLarge := false, captureFailure := s.operatorCanInspectRecovery } s.operatorInbox now
      match result with
      | none => { s with operator }
      | some result =>
        { s with operator, operatorInbox := result.inbox, operatorSend := none, operatorReservation := if result.inboxEffect == .none then s.operatorReservation else none }
  | .operatorInterruptSend =>
    if s.operatorSend.isNone || !s.operatorStopRequested then s else
    { s with operator := s.operator.interruptSend, operatorReservation := none, operatorSend := none }
  | .operatorRetryResult success =>
    if !success || s.operatorInputEnded || s.operatorStopRequested then s else
    { s with operator := s.operator.finishRetryRecord true }
  | .operatorRefreshReport persisted persistedReadyAt =>
    { s with operator := { s.operator with
        queue := s.operator.queue.reconcileQueuedReport persisted persistedReadyAt } }
  | .operatorRetryStopped =>
    if s.operator.stopped || !s.operator.retryPending ||
        !(s.operatorInputEnded || s.operatorStopRequested) then s else
    { s with operator := s.operator.finishRetryRecord false, operatorRetryExit := some .stopped }
  | .operatorRetryException =>
    if s.operator.stopped || !s.operator.retryPending then s else
    { s with operator := s.operator.finishRetryRecord false, operatorRetryExit := some .exception }
  | .operatorAckResult success now =>
    { s with operator := s.operator.ackResult success now }
  | .operatorAdvanceAck now stopped =>
    if stopped && !s.operatorStopRequested then s else
    { s with operator := s.operator.advanceAck now stopped }
  | .operatorFinishAcknowledged =>
    { s with operator := s.operator.finishAcknowledged }

/-- 初期状態から操作列を順に実行する。 -/
def run (s : System) (events : List Event) : System := events.foldl step s

end Ensemble.Bridges.Composition
