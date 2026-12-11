import Ensemble.Flow.DispatchRecovery

/-! # ADR 0098 / 0099 の有限例

個々の履歴・request・停止理由の例である。これらだけで任意 relation の安全性、実行可能性、
runtime 適合を証明しない。provider の処理・副作用・最終配信も扱わない。
-/
namespace Ensemble.ToBe.DispatchRecoveryExamples

open Ensemble.Vocabulary Ensemble.Flow.DispatchRecovery

/-- 既存順序例は未計上根拠を仮定する。owner からの供給は別途検査する。 -/
private def exampleEvidence (batch : BatchId) (attempt : AttemptId) : ChargeEvidence :=
  ⟨batch, attempt, 0, .uncharged, 3, false⟩

private def workerFailure : Member := ⟨10, .worker, "failure notification"⟩
private def operatorInput : Member := ⟨20, .operatorInput, "B instruction"⟩
private def a0 : Batch := ⟨1, "A body", [workerFailure], 1, .issue, .durable,
  [⟨101, none⟩], .sending⟩
private def a1 : Batch := { a0 with attempts := [⟨101, some .interrupted⟩], disposition := .interruptHeld }
private def aReady : Batch := { a1 with disposition := .ready }
private def a2 : Batch := { aReady with attempts := [⟨101, some .interrupted⟩, ⟨102, none⟩], disposition := .sending }
private def a2Interrupted : Batch := { a2 with attempts := [⟨101, some .interrupted⟩, ⟨102, some .interrupted⟩], disposition := .interruptHeld }
private def a2Failed : Batch := { a2 with attempts := [⟨101, some .interrupted⟩, ⟨102, some .failed⟩], disposition := .recoveryWaiting }
private def a3 : Batch := { a2Failed with attempts := [⟨101, some .interrupted⟩, ⟨102, some .failed⟩, ⟨103, none⟩], disposition := .sending }
private def a3Finished : Batch := { a3 with attempts := [⟨101, some .interrupted⟩, ⟨102, some .failed⟩, ⟨103, some .finished⟩], disposition := .ackWaiting }
private def b0 : Batch := ⟨2, "B body", [operatorInput], 2, .issue, .durable,
  [⟨201, none⟩], .sending⟩
private def b1 : Batch := { b0 with attempts := [⟨201, some .interrupted⟩], disposition := .interruptHeld }
private def bReady : Batch := { b1 with disposition := .ready }
private def b2 : Batch := { bReady with attempts := [⟨201, some .interrupted⟩, ⟨202, none⟩], disposition := .sending }
private def interruptedRequest : Request := ⟨1, "A body", [workerFailure], .interrupted 101, false⟩
private def reconnectRequest : Request := ⟨1, "A body", [workerFailure], .reconnect 102 .failed, false⟩
private def emptyView : View := ⟨[], none, false, [], [], none, [], [], [], none, [], [], [], [], [], [], [], [], []⟩
private def triggerBatch : Batch := ⟨2, "B body", [operatorInput], 2, .issue, .normal, [], .ready⟩
private def triggerRequest : Request := ⟨2, "B body", [operatorInput], .normal, false⟩
private def recoveryTriggerView : View := { emptyView with
  batches := [a1, triggerBatch], gates := [.recoveryExclusive 1],
  interruptRequests := [(1, 101, 20)], orderBarriers := [(1, 20)] }

/-- 限定例: 因果と未消費の順序がある trigger のみ。hold・相関違いは別。 -/
theorem recoveryTriggerExample : RecoveryTrigger recoveryTriggerView triggerRequest 1 := by
  refine ⟨rfl, rfl, by decide, rfl, operatorInput, 1, [20], triggerBatch, rfl, rfl, ?_, rfl, ?_, ?_⟩
  · simp [recoveryTriggerView, emptyView, findBatch, a1, a0, triggerBatch, triggerRequest]
  · simp [recoveryTriggerView, emptyView, operatorInput]
  · apply ConfirmedTriggerChain.direct 101 20 a1
    all_goals simp [recoveryTriggerView, emptyView, findBatch, a1, a0, LastResult]

theorem recoveryTriggerRespectsHold :
    ¬ RecoveryTrigger { recoveryTriggerView with dispatchHold := true } triggerRequest 1 := by
  simp [RecoveryTrigger]

private def nextInput : Member := ⟨30, .operatorInput, "C instruction"⟩
private def intermediateInterrupted : Batch := { triggerBatch with
  attempts := [⟨201, some .interrupted⟩], disposition := .ready }
private def nextBatch : Batch := ⟨3, "C body", [nextInput], 3, .issue, .normal, [], .ready⟩
private def nextRequest : Request := ⟨3, "C body", [nextInput], .normal, false⟩
private def chainedView : View := { emptyView with
  batches := [a1, intermediateInterrupted, nextBatch]
  gates := [.recoveryExclusive 1]
  interruptRequests := [(1, 101, 20), (2, 201, 30)]
  orderBarriers := [(2, 30)]
  observations := [.sendStarted 2 201] }

/-- 上部の二段例。観測・確認された履歴を前提とし runtime 配線は意味しない。 -/
theorem chainedRecoveryTriggerExample : RecoveryTrigger chainedView nextRequest 1 := by
  refine ⟨rfl, rfl, by decide, rfl, nextInput, 2, [30, 20], nextBatch, rfl, rfl, ?_, rfl, ?_, ?_⟩
  · simp [chainedView, emptyView, findBatch, a1, a0, intermediateInterrupted, triggerBatch, nextBatch, nextRequest]
  · simp [chainedView, emptyView, nextInput]
  · apply ConfirmedTriggerChain.next 20 30 1 2 201 [20] intermediateInterrupted operatorInput
    · apply ConfirmedTriggerChain.direct 101 20 a1
      all_goals simp [chainedView, emptyView, findBatch, a1, a0, LastResult]
    all_goals simp [chainedView, emptyView, findBatch, a1, a0, intermediateInterrupted, triggerBatch,
      operatorInput, LastResult]

private def heldAB : View := { emptyView with batches := [a1, b1], dispatchHold := true, held := [1, 2] }
private def heldAgain : View := { heldAB with batches := [a2Interrupted, b1] }
private def releasedAB : View := { emptyView with batches := [aReady, bReady], ready := [1, 2, 3] }

/-- A/a1 と B/b1 の確認、解除後の A/a2 と B/b2。再中断時も A → B。 -/
theorem orderedInterruptExamples :
    RecordsResult a0 a1 101 .interrupted ∧ RecordsResult b0 b1 201 .interrupted ∧
    RecordsStart aReady a2 102 ∧ RecordsStart bReady b2 202 ∧
    SameRequest aReady interruptedRequest ∧
    HeldInOriginalOrder heldAB ∧ HeldInOriginalOrder heldAgain ∧
    releasedAB.ready = heldAB.held ++ [3] := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, rfl⟩
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
  · simp [RecordsStart, SameContents, aReady, a1, a0, a2]
  · simp [RecordsStart, SameContents, bReady, b1, b0, b2]
  · exact ⟨rfl, rfl, rfl⟩
  · simp [HeldInOriginalOrder, heldAB, emptyView, findBatch, a1, a0, b1, b0]
  · simp [HeldInOriginalOrder, heldAgain, heldAB, emptyView, findBatch, a2Interrupted, a2, aReady, a1, a0, b1, b0]

/-- a1 中断、a2 failed、a3 finished の各結果は別の履歴に残る。 -/
theorem failedAfterInterruptExamples :
    RecordsResult a2 a2Failed 102 .failed ∧ LastResult a2Failed 102 .failed ∧
    SameRequest a2Failed reconnectRequest ∧ RecordsStart a2Failed a3 103 ∧
    RecordsResult a3 a3Finished 103 .finished := by
  refine ⟨?_, ?_, ⟨rfl, rfl, rfl⟩, ?_, ?_⟩
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩, [⟨101, some .interrupted⟩], rfl, rfl⟩
  · exact ⟨[⟨101, some .interrupted⟩], rfl⟩
  · simp [RecordsStart, SameContents, a2Failed, a2, aReady, a1, a0, a3]
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩,
      [⟨101, some .interrupted⟩, ⟨102, some .failed⟩], rfl, rfl⟩

/-- cancel 要求に続き finished が確定した場合の履歴。確定済み結果は中断に書き換えられない。 -/
private def aFinished : Batch := { a0 with attempts := [⟨101, some .finished⟩], disposition := .ackWaiting }
theorem finishedWinsExample : RecordsResult a0 aFinished 101 .finished := by
  exact ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩

theorem cannotReplaceFinishedWithInterrupt : ¬ PendingAttempt aFinished 101 := by
  intro ⟨prior, h⟩
  have last := congrArg List.getLast? h
  simp [aFinished, a0] at last

/-- membership coverage と ordered content の一致は異なる。 -/
theorem sameIdsDoNotPreserveContent :
    ¬ SameRequest aReady { interruptedRequest with members := [⟨10, .worker, "changed"⟩] } := by
  simp [SameRequest, aReady, a1, a0, interruptedRequest, workerFailure]

theorem reverseOrderIsNotSameRequest :
    MemberCoverage { aReady with members := [workerFailure, operatorInput] }
      { interruptedRequest with members := [operatorInput, workerFailure] } ∧
    ¬ SameRequest { aReady with members := [workerFailure, operatorInput] }
      { interruptedRequest with members := [operatorInput, workerFailure] } := by
  constructor
  · exact List.Perm.swap _ _ _
  · simp [SameRequest, aReady, a1, a0, interruptedRequest, workerFailure, operatorInput]

/-- 明示成功の対象だけを reset。自動接続成功では budget は維持する。 -/
theorem targetResetExample :
    ([(1, 3), (2, 2)] : List (BatchId × Nat)).map
      (fun entry => if entry.1 = 1 then (1, 0) else entry) = [(1, 0), (2, 2)] := by
  decide

/-- ack 中は同じ batch だけでなく後続送信も停止し、接続成功を ack と混同しない。 -/
theorem ackGateIsDistinct : Gate.ack 1 ≠ Gate.recoveryExclusive 1 := by decide

theorem bootstrapUnknownIsNotIncomplete : Bootstrap.unknown ≠ Bootstrap.incomplete := by decide

theorem shutdownCannotStartOneShot : ¬ OneShotRecoveryAllowed true 2 true := by
  simp [OneShotRecoveryAllowed]

/-- 小さな非空 relation。証明するのはこの一段に記載した性質だけ。 -/
private def single (s₀ : View) (e₀ : Event) (t₀ : View) : Transition :=
  fun s e t => s = s₀ ∧ e = e₀ ∧ t = t₀

private def beforeInterrupt : View := { emptyView with
  batches := [a0], lease := some (.send 1 101), dispatchHold := true,
  budget := [(1, 2)], interruptRequests := [(1, 101, 20)] }
private def afterInterrupt : View := { beforeInterrupt with
  batches := [a1], lease := none, held := [1],
  observations := [.sendResult 1 101 .interrupted] }
private def confirmStep : Transition :=
  single beforeInterrupt (.interruptConfirmed 1 101 20 (exampleEvidence 1 101)) afterInterrupt

theorem interruptStepIsNonempty :
    confirmStep beforeInterrupt (.interruptConfirmed 1 101 20 (exampleEvidence 1 101)) afterInterrupt := by
  exact ⟨rfl, rfl, rfl⟩

theorem interruptStepCorrelated : ResultCorrelation confirmStep := by
  constructor
  · intro s t batch attempt result h
    rcases h with ⟨_, impossible, _⟩
    cases impossible
  · intro s t batch attempt interrupt ev h
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    refine ⟨?_, ?_, rfl, Or.inl ⟨rfl, ?_⟩, a0, a1, rfl, rfl, rfl, ?_, ?_⟩
    · decide
    · decide
    · intro op impossible
      cases impossible
    · exact ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
    · decide

theorem interruptStepRetainsBatch : InterruptedHeld confirmStep := by
  intro s t batch attempt interrupt ev h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  refine ⟨by simp [InterruptBudgetCorrection, CrossedThreshold, CorrectedBelow, exampleEvidence, beforeInterrupt, afterInterrupt], rfl, a0, a1, rfl, rfl, ⟨[], rfl⟩, rfl, ?_⟩
  simp [beforeInterrupt, afterInterrupt, emptyView, HeldInOriginalOrder, a1]

/-- a2 failed を対象とする明示 reconnect 成功の非空の一段。 -/
private def reconnectBefore : View := { emptyView with
  activeReconnect := some (.explicit, 55, 1, 102), reconnectOperations := [55],
  batches := [a2Failed], lease := some (.reconnect 55 1 102),
  gates := [.budget 1, .other 42], budget := [(1, 3), (2, 2)] }
private def reconnectAfter : View := { reconnectBefore with
  activeReconnect := none, lease := none, gates := [.recoveryExclusive 1, .other 42],
  budget := [(1, 0), (2, 2)], resetOperations := [55],
  observations := [.reconnectSucceeded 55 1 102] }
private def reconnectStep : Transition :=
  single reconnectBefore (.reconnectResult .explicit 55 1 102 true) reconnectAfter

theorem reconnectStepIsNonempty :
    reconnectStep reconnectBefore (.reconnectResult .explicit 55 1 102 true) reconnectAfter := by
  exact ⟨rfl, rfl, rfl⟩

theorem reconnectStepCorrelated : ReconnectCorrelation reconnectStep := by
  intro s t kind op batch source success h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  refine ⟨Or.inl ⟨rfl, rfl⟩, ?_, ?_, ?_, ?_⟩
  · exact Or.inr ⟨a2Failed, rfl, Or.inr (Or.inl ⟨[⟨101, some .interrupted⟩], rfl⟩)⟩
  · intro _; decide
  · intro h; cases h
  · intro h; cases h

theorem reconnectStepResetsOnlyTarget : ExplicitReconnectReset reconnectStep := by
  intro s t op batch source h _
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  exact ⟨rfl, rfl⟩

theorem reconnectStepPreservesOtherGate : ReconnectIsolation reconnectStep := by
  intro s t kind op batch source success h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  simp [reconnectBefore, reconnectAfter, emptyView]

/-- cancel 要求と finished が競合した二段の、同一中間 view を共有する例。 -/
private def raceBefore : View := { emptyView with
  batches := [a0], lease := some (.send 1 101) }
private def raceRequested : View := { raceBefore with
  dispatchHold := true, interruptRequests := [(1, 101, 20)] }
private def raceFinished : View := { raceRequested with
  batches := [aFinished], lease := none, gates := [.ack 1],
  observations := [.sendResult 1 101 .finished, .notificationCleared 1 101] }
private def raceStep : Transition := fun s e t =>
  single raceBefore (.cancelRequested 1 101 20) raceRequested s e t ∨
  single raceRequested (.result 1 101 .finished) raceFinished s e t

theorem cancelFinishedTrace :
    Run raceStep raceBefore [.cancelRequested 1 101 20, .result 1 101 .finished] raceFinished := by
  exact .cons (Or.inl ⟨rfl, rfl, rfl⟩) (.cons (Or.inr ⟨rfl, rfl, rfl⟩) (.nil _))

theorem raceResultCorrelated : ResultCorrelation raceStep := by
  constructor
  · intro s t batch attempt result h
    rcases h with ⟨_, impossible, _⟩ | ⟨rfl, he, rfl⟩
    · cases impossible
    · cases he
      refine ⟨by decide, rfl, Or.inl ⟨rfl, ?_⟩, a0, aFinished, rfl, rfl, ?_, ?_⟩
      · intro op impossible
        cases impossible
      · exact ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
      · decide
  · intro s t batch attempt interrupt ev h
    rcases h with ⟨_, impossible, _⟩ | ⟨_, impossible, _⟩ <;> cases impossible

theorem raceRequestKeepsLease : CancelDoesNotSettle raceStep := by
  constructor
  · intro s t batch attempt interrupt h _
    rcases h with ⟨rfl, he, rfl⟩ | ⟨_, impossible, _⟩
    · cases he
      exact ⟨rfl, by decide, rfl, rfl, rfl, rfl, rfl⟩
    · cases impossible
  · intro s t batch attempt generation interrupt reason h
    rcases h with ⟨_, impossible, _⟩ | ⟨_, impossible, _⟩ <;> cases impossible

theorem raceAckWaits :
    .ack 1 ∈ raceFinished.gates ∧ raceFinished.lease = none ∧
    findBatch raceFinished 1 = some aFinished := by
  exact ⟨by decide, rfl, rfl⟩

/- 先行 release 後の因果不明でも hold を戻さず、対象の barrier と lease を保つ。 -/
private def conservativeBefore : View := { raceRequested with
  dispatchHold := false, orderBarriers := [(1, 20)] }
private def conservativeAfter : View := { conservativeBefore with
  fallbackNext := [20], observations := [.cancelWarning 1 101 7 20 .causalUnknown] }
private def conservativeStep : Transition :=
  single conservativeBefore (.cancelFallback 1 101 7 20 .causalUnknown) conservativeAfter

theorem conservativeFallbackRule : CancelDoesNotSettle conservativeStep := by
  constructor
  · intro s t batch attempt interrupt h _
    rcases h with ⟨_, impossible, _⟩
    cases impossible
  · intro s t batch attempt generation interrupt reason h
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    decide

theorem conservativeFallbackKeepsBarrier :
    (1, 20) ∈ conservativeAfter.orderBarriers ∧ conservativeAfter.dispatchHold = false ∧
    ¬ BarrierConsumed conservativeBefore (.cancelFallback 1 101 7 20 .causalUnknown) 1 20 ∧
    ¬ BarrierConsumed conservativeBefore (.result 1 101 .unknown) 1 20 := by
  simp [conservativeAfter, conservativeBefore, raceRequested, BarrierConsumed]

/-! ### 連続 trace の局所検査

以下は同じ `View` と `Event` を使う有限例。各辺は相関・本文／履歴・lease・hold・ack・
budget の関係を具体値で検査する。全上部述語の証明や runtime 到達性の証明ではない。 -/
private def putBatch (s : View) (b : Batch) : View :=
  { s with batches := s.batches.map (fun old => if old.id = b.id then b else old) }

private def has (s : View) (o : Observation) : Bool := s.observations.contains o
private def sameContents (a b : Batch) : Bool :=
  decide (a.id = b.id ∧ a.body = b.body ∧ a.members = b.members ∧
    a.order = b.order ∧ a.workflow = b.workflow ∧ a.scope = b.scope)
private def recordResultOK (a b : Batch) (attempt : AttemptId) (result : Result) : Bool :=
  sameContents a b &&
    decide (a.attempts.getLast? = some ⟨attempt, none⟩) &&
    decide (b.attempts = a.attempts.dropLast ++ [⟨attempt, some result⟩])
private def recordStartOK (a b : Batch) (request : Request) (attempt : AttemptId) : Bool :=
  sameContents a b && decide (request.batch = a.id ∧ request.body = a.body ∧
    request.members = a.members) &&
    !(a.attempts.any (fun previous => previous.id == attempt)) &&
    decide (b.attempts = a.attempts ++ [⟨attempt, none⟩])
private def otherHistoryOK (s t : View) (target : Option BatchId) : Bool :=
  s.batches.all (fun before => match findBatch t before.id with
    | none => false
    | some after => sameContents before after &&
        (target == some before.id || decide (before.attempts = after.attempts)))
private def heldOrderOK (s : View) : Bool :=
  let orders := s.held.filterMap (fun id => (findBatch s id).map (·.order))
  decide (orders.length = s.held.length ∧ s.held.Nodup ∧ orders.Pairwise (· < ·))
private def wellFormedOK (s : View) : Bool :=
  decide ((s.batches.map (·.id)).Nodup ∧ (s.batches.map (·.order)).Nodup ∧
    (s.budget.map (·.1)).Nodup ∧ s.reconnectOperations.Nodup ∧
    s.resetOperations.Nodup ∧ s.resendOperations.Nodup) &&
  heldOrderOK s && s.batches.all (fun b => decide (b.members ≠ [] ∧
    (b.members.map (·.id)).Nodup ∧ (b.attempts.map (·.id)).Nodup)) &&
  s.held.all (fun id => match findBatch s id with
    | some b => decide (b.disposition = .interruptHeld)
    | none => false)
private def lastIs (b : Batch) (attempt : AttemptId) (result : Result) : Bool :=
  decide (b.attempts.getLast? = some ⟨attempt, some result⟩)
private def releasedPriorityOK (s : View) (request : Request) : Bool :=
  if s.dispatchHold || !s.ready.contains request.batch then true else
    match s.ready.head? with
    | none => true
    | some first => match findBatch s first with
      | some b =>
          if b.disposition = .ready ∧
              (b.attempts.getLast?.map (fun a => a.result == some .interrupted)).getD false then
            request.batch == first || request.members.any (fun member =>
              s.orderBarriers.contains (first, member.id))
          else true
      | none => true
private def isInterruptedReady (s : View) (id : BatchId) : Bool :=
  match findBatch s id with
  | some b => b.disposition == .ready &&
      (b.attempts.getLast?.map (fun a => a.result == some .interrupted)).getD false
  | none => false
private def readyPairOK (s : View) (left right : BatchId) : Bool :=
  if !isInterruptedReady s right then true else
    match findBatch s left, findBatch s right with
    | some earlier, some later => isInterruptedReady s left && earlier.order < later.order
    | _, _ => false
private def restoreReadyOK (s t : View) (added : List BatchId) : Bool :=
  decide (t.ready.Perm (added ++ s.ready) ∧ s.ready.Sublist t.ready ∧
    added.Sublist t.ready ∧ t.ready.Pairwise (fun left right => readyPairOK t left right = true))
private def failuresRetained (s t : View) (b : Batch) : Bool :=
  b.members.all (fun member => !s.pendingFailures.contains member.id || t.pendingFailures.contains member.id)
private def failuresCleared (s t : View) (b : Batch) (attempt : AttemptId) : Bool :=
  let relevant := b.members.filter (fun member => s.pendingFailures.contains member.id)
  relevant.all (fun member => !t.pendingFailures.contains member.id) &&
    (relevant.isEmpty || has t (.notificationCleared b.id attempt))

/-- 只检查有限例所需的局所条件；例如 eligibility 本身仍是 view 的输入。 -/
private def edgeSpecific (s : View) (e : Event) (t : View) : Bool :=
  match e with
  | .cancelRequested batch attempt interrupt =>
      decide (s.lease = some (.send batch attempt) ∧ t.lease = s.lease ∧
        t.held = s.held ∧ t.dispatchHold = true ∧ t.pendingFailures = s.pendingFailures ∧
        (batch, attempt, interrupt) ∈ t.interruptRequests ∧ t.budget = s.budget ∧
        t.resetOperations = s.resetOperations)
  | .interruptConfirmed batch attempt interrupt ev =>
      match findBatch s batch, findBatch t batch with
      | some before, some after =>
          decide (s.lease = some (.send batch attempt) ∧
            (batch, attempt, interrupt) ∈ s.interruptRequests ∧
            interrupt ∉ s.fallbackNext ∧ t.dispatchHold = s.dispatchHold ∧
            before.workflow = .issue ∧ InterruptBudgetCorrection s t batch attempt ev ∧
            t.resetOperations = s.resetOperations) &&
          (match s.activeReconnect with
           | some (.automatic, op, b, a) =>
               if b = batch ∧ a = attempt then decide (t.lease = some (.reconnect op batch attempt))
               else decide (t.lease = none)
           | _ => decide (t.lease = none)) &&
          (if s.dispatchHold then
            decide (after.disposition = .interruptHeld ∧ batch ∈ t.held ∧
              (∀ old ∈ s.held, old ∈ t.held)) && heldOrderOK t
           else decide (after.disposition = .ready ∧ t.held = s.held) && restoreReadyOK s t [batch]) &&
          recordResultOK before after attempt .interrupted && otherHistoryOK s t (some batch) &&
          failuresRetained s t before && has t (.sendResult batch attempt .interrupted)
      | _, _ => false
  | .releaseHold =>
      decide (s.dispatchHold = true ∧ t.dispatchHold = false ∧ t.held = []) &&
      restoreReadyOK s t s.held && heldOrderOK s &&
      s.held.all (fun id => match findBatch t id with
        | some b => decide (b.disposition = .ready)
        | none => false)
  | .start request source attempt =>
      match findBatch s request.batch, findBatch t request.batch with
      | some before, some after =>
          decide (s.lease = none ∧ t.lease = some (.send request.batch attempt) ∧
            request.batch ∈ s.eligible ∧ after.disposition = .sending ∧
            before.disposition ≠ .completed ∧ before.disposition ≠ .discarded) &&
          !(before.attempts.getLast?.map (fun a => a.result == some .finished)).getD false &&
          !(s.gates.any (fun gate => match gate with
            | .ack _ | .budget _ => true
            | .recoveryExclusive batch => batch != request.batch
            | _ => false)) &&
          recordStartOK before after request attempt && otherHistoryOK s t (some request.batch) &&
          releasedPriorityOK s request && failuresRetained s t before && decide (DispatchedMembers s request.batch attempt = [] ∧
            (DispatchedMembers t request.batch attempt).Perm (before.members.map (·.id))) &&
          has t (.sendStarted request.batch attempt) &&
          (match request.notice with
           | .interrupted prior => prior == source && lastIs before source .interrupted &&
               decide (before.workflow = .issue ∧ before.disposition = .ready ∧ s.dispatchHold = false ∧ s.ready.head? = some request.batch ∧
                 t.budget = s.budget ∧ t.resetOperations = s.resetOperations)
           | .reconnect prior result => prior == source && lastIs before source result &&
               decide (before.disposition = .recoveryWaiting ∧ (result = .failed ∨ result = .unknown)) &&
               s.observations.any (fun o => match o with
                 | .reconnectSucceeded _ batch a => batch == request.batch && a == source
                 | _ => false)
           | .normal => decide (before.disposition = .ready ∧ before.attempts = [] ∧ request.batch ∉ s.held)
           | .operatorResend _ _ | .restart => false)
      | _, _ => false
  | .result batch attempt result =>
      match findBatch s batch, findBatch t batch with
      | some before, some after =>
          decide (s.lease = some (.send batch attempt) ∧ result ≠ .interrupted) &&
          (match s.activeReconnect with
           | some (.automatic, op, b, a) =>
               if b = batch ∧ a = attempt then
                 decide (t.lease = some (.reconnect op batch attempt))
               else decide (t.lease = none)
           | _ => decide (t.lease = none)) &&
          recordResultOK before after attempt result &&
          otherHistoryOK s t (some batch) && has t (.sendResult batch attempt result) &&
          (match result with
           | .finished =>
               (if before.scope = .normal then
                 decide (after.disposition = .completed ∧ batch ∉ s.held ∧
                   t.gates = s.gates.filter (fun gate => decide (gate ≠ .budget batch)) ∧
                   t.budget = s.budget ∧ t.resetOperations = s.resetOperations ∧
                   t.dispatchHold = s.dispatchHold ∧ t.held = s.held)
                else decide (after.disposition = .ackWaiting ∧ .ack batch ∈ t.gates)) &&
               failuresCleared s t before attempt
           | .failed | .unknown => decide (after.disposition = .recoveryWaiting) && failuresRetained s t before
           | .running => failuresCleared s t before attempt
           | .interrupted => false)
      | _, _ => false
  | .reconnectStarted kind op batch source =>
      decide (s.activeReconnect = none ∧ op ∉ s.reconnectOperations ∧
        t.activeReconnect = some (kind, op, batch, source) ∧
        t.reconnectOperations = op :: s.reconnectOperations) &&
      decide (((s.lease = none ∧ t.lease = some (.reconnect op batch source)) ∨
        (kind = .automatic ∧ s.lease = some (.send batch source) ∧ t.lease = s.lease)) ∧
        t.budget = s.budget ∧ t.resetOperations = s.resetOperations ∧ op ∉ s.resetOperations) &&
      !(s.observations.any (fun o => match o with
        | .reconnectSucceeded previous _ _ | .reconnectFailed previous _ _ => previous == op
        | _ => false)) &&
      (match findBatch s batch with
       | some b => lastIs b source .failed || lastIs b source .unknown ||
           decide (b.attempts.getLast? = some ⟨source, none⟩)
       | none => false)
  | .reconnectResult kind op batch source success =>
      decide (s.activeReconnect = some (kind, op, batch, source) ∧ op ∈ s.reconnectOperations ∧
        t.activeReconnect = none ∧ t.reconnectOperations = s.reconnectOperations) &&
      match findBatch s batch with
      | none => false
      | some before =>
          decide (((s.lease = some (.reconnect op batch source) ∧ t.lease = none) ∨
            (kind = .automatic ∧ s.lease = some (.send batch source) ∧ t.lease = s.lease ∧
              before.attempts.getLast? = some ⟨source, none⟩)) ∧
            t.dispatchHold = s.dispatchHold) &&
          (kind == .automatic || lastIs before source .failed || lastIs before source .unknown ||
            decide (before.attempts.getLast? = some ⟨source, none⟩)) &&
          (if success then has t (.reconnectSucceeded op batch source)
            else has t (.reconnectFailed op batch source)) &&
          (if kind = .explicit ∧ success ∧ op ∉ s.resetOperations then
            decide (t.resetOperations = op :: s.resetOperations ∧
              t.budget = s.budget.map (fun entry => if entry.1 = batch then (batch, 0) else entry))
           else decide (t.budget = s.budget ∧ t.resetOperations = s.resetOperations))
  | .ackCommitted batch =>
      match findBatch s batch, findBatch t batch with
      | some before, some after =>
          decide (.ack batch ∈ s.gates ∧ .ack batch ∉ t.gates ∧
            before.disposition = .ackWaiting ∧ after.disposition = .completed ∧
            t.dispatchHold = s.dispatchHold ∧ t.budget = s.budget) &&
          (before.attempts.getLast?.map (fun a => a.result == some .finished)).getD false &&
          otherHistoryOK s t none
      | _, _ => false
  | _ => false

/-- 具体例で、列の消費理由・後続順と、新観測の対応事象を検査する。 -/
private def pendingOrderOK (s : View) (e : Event) (t : View) : Bool :=
  let release := e == .releaseHold && s.dispatchHold
  let retained := match e with
    | .start request _ _ => s.ready.erase request.batch
    | .discardCommitted id => s.ready.erase id
    | _ => s.ready
  (if release then restoreReadyOK s t s.held else
    match e with
    | .interruptConfirmed batch _ _ _ =>
        if !s.dispatchHold then restoreReadyOK s t [batch]
        else decide (t.ready.take retained.length = retained)
    | _ => decide (t.ready.take retained.length = retained)) &&
  decide t.ready.Nodup &&
  (match e with
   | .start request _ _ => !t.ready.contains request.batch
   | .discardCommitted id => !t.ready.contains id && !t.held.contains id
   | _ => true) &&
  s.held.all (fun id => release || e == .discardCommitted id ||
    (t.held.contains id && match findBatch t id with
      | some b => b.disposition == .interruptHeld
      | none => false)) &&
  t.held.all (fun id => s.held.contains id || match e with
    | .interruptConfirmed target _ _ _ => id == target
    | _ => false) &&
  s.ready.all (fun id => match findBatch s id with
    | some b => if b.disposition == .ready &&
        (b.attempts.getLast?.map (fun a => a.result == some .interrupted)).getD false then
          (match e with
           | .start request _ _ => request.batch == id
           | .discardCommitted target => target == id
           | _ => false) ||
          (t.ready.contains id && match findBatch t id with
            | some after => after.disposition == .ready && after.attempts == b.attempts
            | none => false)
        else true
    | none => true)

private def observationEvidenceOK (s : View) (e : Event) (t : View) (obs : Observation) : Bool :=
  match obs, e with
  | .reconnectSucceeded op b a, .reconnectResult kind op' b' a' true
  | .reconnectFailed op b a, .reconnectResult kind op' b' a' false =>
      decide (op = op' ∧ b = b' ∧ a = a' ∧ s.activeReconnect = some (kind, op, b, a))
  | .sendStarted b a, .start request _ a' =>
      decide (b = request.batch ∧ a = a') &&
        (match findBatch t b with
         | some batch => decide (batch.attempts.getLast? = some ⟨a, none⟩)
         | none => false)
  | .memberDispatched b a id, .start request _ a' =>
      decide (b = request.batch ∧ a = a') &&
        (match findBatch t b with
         | some batch => decide (batch.attempts.getLast? = some ⟨a, none⟩) &&
             batch.members.any (fun member => member.id == id)
         | none => false)
  | .sendResult b a result, .result b' a' result' =>
      decide (b = b' ∧ a = a' ∧ result = result') &&
        (match findBatch t b with | some batch => lastIs batch a result | none => false)
  | .sendResult b a result, .interruptConfirmed b' a' _ _ =>
      decide (b = b' ∧ a = a' ∧ result = .interrupted) &&
        (match findBatch t b with | some batch => lastIs batch a result | none => false)
  | .retryCorrectionRequested b a generation, .interruptConfirmed b' a' _ ev =>
      decide (b = b' ∧ a = a' ∧ generation = ev.generation ∧ ev.batch = b ∧
        ev.attempt = a ∧ ev.notified = true ∧ CrossedThreshold s b ev)
  | .cancelWarning b a generation interrupt reason, .cancelFallback b' a' generation' interrupt' reason' =>
      decide (b = b' ∧ a = a' ∧ generation = generation' ∧ interrupt = interrupt' ∧ reason = reason' ∧
        s.lease = some (.send b a) ∧ (b, a, interrupt) ∈ s.interruptRequests)
  | .notificationCleared _ _, _ | .warning, _ => true
  | _, _ => false

private def barrierConsumedOK (s : View) (e : Event) (batch : BatchId) (interrupt : EventId) : Bool :=
  match e with
  | .start request _ _ => request.members.any (fun member => member.id == interrupt)
  | .result target attempt _ => target == batch && !(s.interruptRequests.contains (target, attempt, interrupt))
  | .discardCommitted target => target == batch
  | _ => false
private def barrierOK (s : View) (e : Event) (t : View) : Bool :=
  s.orderBarriers.all (fun (batch, interrupt) =>
    t.orderBarriers.contains (batch, interrupt) != barrierConsumedOK s e batch interrupt) &&
  t.orderBarriers.all (fun (batch, interrupt) =>
    s.orderBarriers.contains (batch, interrupt) || match e with
      | .cancelRequested target _ input => input == interrupt &&
          (batch == target || s.held.contains batch ||
            (s.ready.contains batch && isInterruptedReady s batch))
      | _ => false) &&
  (match e with
   | .cancelRequested target _ interrupt =>
       t.orderBarriers.contains (target, interrupt) &&
       s.held.all (fun batch => t.orderBarriers.contains (batch, interrupt)) &&
       s.ready.all (fun batch => !isInterruptedReady s batch ||
         t.orderBarriers.contains (batch, interrupt))
   | .start request _ _ => !(s.orderBarriers.any (fun pair => pair.1 == request.batch))
   | _ => true)

/-- 辺を通して履歴・観測・無関係な gate と hold を保持する。 -/
private def edgeOK (s : View) (e : Event) (t : View) : Bool :=
  let target := match e with
    | .start request _ _ => some request.batch
    | .result batch _ _ | .interruptConfirmed batch _ _ _ => some batch
    | _ => none
  edgeSpecific s e t && otherHistoryOK s t target &&
  (match s.lease, t.lease with
   | some (.send batch attempt), _ => if t.lease = s.lease then true else
       match e with
       | .result b a _ | .interruptConfirmed b a _ _ => batch == b && attempt == a
       | _ => false
   | some (.reconnect op batch source), _ => if t.lease = s.lease then true else
       match e with
       | .reconnectResult _ o b a _ => op == o && batch == b && source == a
       | .unmatchedReconnect o => op == o
       | _ => false
   | none, some (.send batch attempt) => match e with
       | .start request _ a => request.batch == batch && a == attempt
       | _ => false
   | none, some (.reconnect op batch source) => match e with
       | .reconnectStarted _ o b a => op == o && batch == b && source == a
       | _ => false
   | none, none => true) &&
  s.observations.all (has t) && wellFormedOK s && wellFormedOK t &&
  pendingOrderOK s e t && barrierOK s e t &&
  (if e = .releaseHold then true else decide (s.dispatchHold = true → t.dispatchHold = true)) &&
  (match e with
   | .reconnectStarted _ _ _ _ | .reconnectResult _ _ _ _ _ => true
   | .unmatchedReconnect _ => true
   | _ => decide (t.activeReconnect = s.activeReconnect ∧
       t.reconnectOperations = s.reconnectOperations)) &&
  s.gates.all (fun gate => t.gates.contains gate ||
    match e, gate with
    | .reconnectResult .explicit _ batch _ true, .budget target => batch == target
    | .interruptConfirmed batch attempt _ ev, .budget target =>
        decide (batch = target ∧ ev.batch = batch ∧ ev.attempt = attempt ∧ CrossedThreshold s batch ev)
    | .result batch _ .finished, .budget target =>
        batch == target && (findBatch s batch).any (fun b => decide (b.scope = .normal))
    | .ackCommitted batch, .ack target | .ackCommitted batch, .budget target
    | .ackCommitted batch, .recoveryExclusive target => batch == target
    | .discardCommitted batch, .budget target | .discardCommitted batch, .recoveryExclusive target => batch == target
    | .externalGateCleared key, .other target => key == target
    | _, _ => false) &&
  t.observations.all (fun obs => if s.observations.contains obs then true else
    observationEvidenceOK s e t obs && match obs with
    | .notificationCleared batch attempt =>
        match findBatch t batch with
        | some b => lastIs b attempt .finished || lastIs b attempt .running
        | none => false
    | _ => true)

/-- 各辺の後状態を次辺の前状態に渡す。中間 view を共有する有限経路。 -/
private def traceOK : View → List (Event × View) → Bool
  | _, [] => true
  | s, (e, t) :: rest => edgeOK s e t && traceOK t rest

private def bInitial : Batch := { b0 with attempts := [], disposition := .ready }
private def cInitial : Batch := ⟨3, "C body", [⟨30, .operatorInput, "C instruction"⟩],
  3, .issue, .durable, [], .ready⟩
private def c0 : Batch := { cInitial with attempts := [⟨301, none⟩], disposition := .sending }
private def cFinished : Batch := { c0 with attempts := [⟨301, some .finished⟩], disposition := .ackWaiting }
private def cDone : Batch := { cFinished with disposition := .completed }
private def a2Finished : Batch := { a2 with attempts := [⟨101, some .interrupted⟩, ⟨102, some .finished⟩], disposition := .ackWaiting }
private def a2Done : Batch := { a2Finished with disposition := .completed }
private def a3Done : Batch := { a3Finished with disposition := .completed }
private def aDone : Batch := { aFinished with disposition := .completed }
private def bNormal : Request := ⟨2, "B body", [operatorInput], .normal, false⟩
private def bInterrupted : Request := ⟨2, "B body", [operatorInput], .interrupted 201, false⟩
private def cNormal : Request := ⟨3, "C body", [⟨30, .operatorInput, "C instruction"⟩], .normal, false⟩

/- A/a1 → B/b1 → C → 明示解除 → A/a2 → B/b2。C と A は ack を確定させる。 -/
private def o0 : View := { emptyView with
  batches := [a0, bInitial, cInitial],
  lease := some (.send 1 101), ready := [4], eligible := [1, 2, 3],
  budget := [(1, 2), (2, 0), (3, 0)], pendingFailures := [10] }
private def o1 : View := { o0 with
  dispatchHold := true, interruptRequests := [(1, 101, 20)], orderBarriers := [(1, 20)] }
private def o2 : View := { (putBatch o1 a1) with
  lease := none, held := [1],
  observations := [.sendResult 1 101 .interrupted] }
private def o3 : View := { (putBatch o2 b0) with
  lease := some (.send 2 201), orderBarriers := [],
  observations := o2.observations ++ [.sendStarted 2 201, .memberDispatched 2 201 20] }
private def o4 : View := { o3 with
  interruptRequests := o3.interruptRequests ++ [(2, 201, 30)], orderBarriers := [(2, 30), (1, 30)] }
private def o5 : View := { (putBatch o4 b1) with
  lease := none, held := [1, 2],
  observations := o4.observations ++ [.sendResult 2 201 .interrupted] }
private def o6 : View := { (putBatch o5 c0) with
  lease := some (.send 3 301), orderBarriers := [],
  observations := o5.observations ++ [.sendStarted 3 301, .memberDispatched 3 301 30] }
private def o7 : View := { (putBatch o6 cFinished) with
  lease := none, gates := [.ack 3],
  observations := o6.observations ++ [.sendResult 3 301 .finished] }
private def o8 : View := { (putBatch o7 cDone) with gates := [] }
private def o9 : View := { (putBatch (putBatch o8 aReady) bReady) with
  dispatchHold := false, held := [], ready := [1, 2, 4] }
private def o10 : View := { (putBatch o9 a2) with
  lease := some (.send 1 102), ready := [2, 4],
  observations := o9.observations ++ [.sendStarted 1 102, .memberDispatched 1 102 10] }
private def o11 : View := { (putBatch o10 a2Finished) with
  lease := none, gates := [.ack 1], pendingFailures := [],
  observations := o10.observations ++ [.sendResult 1 102 .finished, .notificationCleared 1 102] }
private def o12 : View := { (putBatch o11 a2Done) with gates := [] }
private def o13 : View := { (putBatch o12 b2) with
  lease := some (.send 2 202), ready := [4],
  observations := o12.observations ++ [.sendStarted 2 202, .memberDispatched 2 202 20] }

/-- 同一 view を継いだ A/B/C の全辺を検査する。 -/
theorem orderedInterruptTrace : traceOK o0 [
  (.cancelRequested 1 101 20, o1), (.interruptConfirmed 1 101 20 (exampleEvidence 1 101), o2),
  (.start bNormal 0 201, o3), (.cancelRequested 2 201 30, o4),
  (.interruptConfirmed 2 201 30 (exampleEvidence 2 201), o5), (.start cNormal 0 301, o6),
  (.result 3 301 .finished, o7), (.ackCommitted 3, o8), (.releaseHold, o9),
  (.start interruptedRequest 101 102, o10), (.result 1 102 .finished, o11),
  (.ackCommitted 1, o12), (.start bInterrupted 201 202, o13)] = true := by decide

private def bBeforeA : View := { (putBatch o9 b2) with
  lease := some (.send 2 202), observations := o9.observations ++
    [.sendStarted 2 202, .memberDispatched 2 202 20] }
theorem bCannotPassHeldA : edgeOK o9 (.start bInterrupted 201 202) bBeforeA = false := by decide

/-- R1: review の `.other` による消失と、解除後の順序入替は上部条件自体が拒否する。 -/
private def vanishedHeld : View := { o2 with held := [] }
private def swappedReady : View := { o9 with ready := [2, 1, 4] }

theorem heldCannotVanish : ¬ PendingInterruptRetained (single o2 .other vanishedHeld) := by
  intro h
  have keep := (h o2 .other vanishedHeld ⟨rfl, rfl, rfl⟩).1 1 (by decide)
  simp [vanishedHeld] at keep

theorem releasedOrderCannotSwap : ¬ PendingInterruptRetained (single o9 .other swappedReady) := by
  intro h
  have queue := (h o9 .other swappedReady ⟨rfl, rfl, rfl⟩).2.2.2.1
  change ∃ suffix : List BatchId, [2, 1, 4] = [1, 2, 4] ++ suffix at queue
  simp at queue

/-- R3: hold 解除は独立 gate を落とせないが、管理側の解除は許す。 -/
private def gateBeforeRelease : View := { o8 with gates := [.other 9] }
private def gateAfterRelease : View := { o9 with gates := [.other 9] }
private def gateLostOnRelease : View := { o9 with gates := [] }
private def externalGateBefore : View := { emptyView with gates := [.other 9] }

theorem holdReleasePreservesOtherGate :
    edgeOK gateBeforeRelease .releaseHold gateAfterRelease = true ∧
    edgeOK gateBeforeRelease .releaseHold gateLostOnRelease = false ∧
    ¬ GateRemovalEvidence (single gateBeforeRelease .releaseHold gateLostOnRelease) := by
  refine ⟨by decide, by decide, ?_⟩
  intro h
  have bad := h gateBeforeRelease .releaseHold gateLostOnRelease (.other 9)
    ⟨rfl, rfl, rfl⟩ (by decide) (by decide)
  cases bad

theorem externalGateMayClear :
    GateRemovalEvidence (single externalGateBefore (.externalGateCleared 9) emptyView) := by
  intro s e t gate step present _
  rcases step with ⟨rfl, rfl, rfl⟩
  have same : gate = .other 9 := by simpa [externalGateBefore] using present
  subst gate
  rfl

/-- normal の完了 record は観測上の履歴であり、active inbox の残存ではない。 -/
private def normalSending : Batch := { a0 with
  scope := .normal, attempts := [⟨101, some .failed⟩, ⟨102, none⟩] }
private def normalCompleted : Batch := { normalSending with
  disposition := .completed, attempts := [⟨101, some .failed⟩, ⟨102, some .finished⟩] }
private def normalBefore : View := { emptyView with
  batches := [normalSending], lease := some (.send 1 102), budget := [(1, 3), (2, 1)],
  gates := [.budget 1, .ack 1, .other 9, .budget 2] }
private def normalAfter : View := { (putBatch normalBefore normalCompleted) with
  lease := none, gates := [.ack 1, .other 9, .budget 2],
  observations := [.sendResult 1 102 .finished] }
private def normalFailureBatch : Batch := { normalSending with
  disposition := .recoveryWaiting, attempts := [⟨101, some .failed⟩, ⟨102, some .failed⟩] }
private def normalFailed : View := { (putBatch normalBefore normalFailureBatch) with
  lease := none, observations := [.sendResult 1 102 .failed] }
private def normalUnknownBatch : Batch := { normalSending with
  disposition := .recoveryWaiting, attempts := [⟨101, some .failed⟩, ⟨102, some .unknown⟩] }
private def normalUnknown : View := { (putBatch normalBefore normalUnknownBatch) with
  lease := none, observations := [.sendResult 1 102 .unknown] }
private def durableBefore : View := { normalBefore with
  batches := [{ normalSending with scope := .durable }], gates := [.budget 1, .other 9, .budget 2] }
private def durableAfter : View := { durableBefore with
  lease := none, batches := [{ normalCompleted with scope := .durable, disposition := .ackWaiting }],
  gates := [.budget 1, .ack 1, .other 9, .budget 2], observations := [.sendResult 1 102 .finished] }
private def normalHeldBefore : View := { normalBefore with
  batches := [{ normalSending with disposition := .interruptHeld }], held := [1] }

theorem normalFinishMatchesResult : NormalFinishEvidence normalBefore normalAfter 1 102 := by
  refine ⟨rfl, normalSending, normalCompleted, rfl, rfl, rfl, by decide, rfl, rfl, ?_⟩
  exact ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩, [⟨101, some .failed⟩], rfl, rfl⟩

theorem normalFinishReleaseRule : NormalFinishRelease (single normalBefore (.result 1 102 .finished) normalAfter) := by
  intro s t batch attempt h before found _
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  have lookup : findBatch normalBefore 1 = some normalSending := rfl
  rw [lookup] at found
  have equal : before = normalSending := (Option.some.inj found).symm
  subst before
  exact ⟨normalFinishMatchesResult, by decide, rfl, rfl, rfl, rfl⟩

theorem normalFinishIsGateEvidence :
    GateRemovalEvidence (single normalBefore (.result 1 102 .finished) normalAfter) := by
  intro s e t gate step present missing
  rcases step with ⟨rfl, rfl, rfl⟩
  have only : gate = .budget 1 := by
    simp [normalBefore, normalAfter, putBatch, emptyView] at present missing
    rcases present with h | h | h | h <;> simp_all
  subst gate
  exact Or.inr (Or.inr (Or.inr (Or.inr ⟨102, rfl, normalFinishMatchesResult⟩)))

/-- 現在の lease と attempt に相関する正常完了だけが対象 gate を除く。 -/
theorem normalFinishLimitedExamples :
    edgeOK normalBefore (.result 1 102 .finished) normalAfter = true ∧
    edgeOK normalBefore (.result 1 999 .finished) normalAfter = false ∧
    edgeOK normalBefore (.result 1 102 .failed) normalFailed = true ∧
    edgeOK normalBefore (.result 1 102 .failed) { normalFailed with gates := normalAfter.gates } = false ∧
    edgeOK normalBefore (.result 1 102 .unknown) normalUnknown = true ∧
    edgeOK normalBefore (.result 1 102 .unknown) { normalUnknown with gates := normalAfter.gates } = false ∧
    edgeOK durableBefore (.result 1 102 .finished) durableAfter = true ∧
    edgeOK durableBefore (.result 1 102 .finished) { durableAfter with gates := normalAfter.gates } = false ∧
    edgeOK normalHeldBefore (.result 1 102 .finished) normalAfter = false ∧
    edgeOK normalBefore (.result 1 102 .finished) { normalAfter with gates := [] } = false := by
  decide

theorem normalFinishPreservesBudgetAndOtherGates :
    normalAfter.budget = normalBefore.budget ∧ normalAfter.resetOperations = normalBefore.resetOperations ∧
    normalAfter.gates = [.ack 1, .other 9, .budget 2] ∧
    normalAfter.dispatchHold = normalBefore.dispatchHold := by decide

/-- A/a2 が再中断された場合も B の前に A を戻す。 -/
private def repeatRequested : View := { o10 with
  dispatchHold := true, interruptRequests := o10.interruptRequests ++ [(1, 102, 99)],
  orderBarriers := [(1, 99), (2, 99)] }
private def repeatHeld : View := { (putBatch repeatRequested a2Interrupted) with
  lease := none, held := [1], observations := repeatRequested.observations ++
    [.sendResult 1 102 .interrupted] }
private def repeatReleased : View := { (putBatch repeatHeld { a2Interrupted with disposition := .ready }) with
  dispatchHold := false, held := [], ready := [1, 2, 4] }

theorem reinterruptPreservesOrder : traceOK o10 [
  (.cancelRequested 1 102 99, repeatRequested),
  (.interruptConfirmed 1 102 99 (exampleEvidence 1 102), repeatHeld), (.releaseHold, repeatReleased)] = true := by decide

/- A の cancel 待機中に hold を先に解除し、確認後も B の先行責務を保持する。 -/
private def early2 : View := { o1 with dispatchHold := false }
private def early3 : View := { (putBatch early2 aReady) with
  lease := none, ready := [1, 4], observations := [.sendResult 1 101 .interrupted] }
private def early4 : View := { (putBatch early3 b0) with
  lease := some (.send 2 201), orderBarriers := [],
  observations := early3.observations ++ [.sendStarted 2 201, .memberDispatched 2 201 20] }
private def early5 : View := { early4 with
  dispatchHold := true, interruptRequests := early4.interruptRequests ++ [(2, 201, 30)],
  orderBarriers := [(2, 30), (1, 30)] }
private def early6 : View := { (putBatch early5 b1) with
  lease := none, held := [2], observations := early5.observations ++ [.sendResult 2 201 .interrupted] }
private def early7 : View := { (putBatch early6 bReady) with
  dispatchHold := false, held := [], ready := [1, 2, 4] }
private def early8 : View := { (putBatch early7 c0) with
  lease := some (.send 3 301), orderBarriers := [],
  observations := early7.observations ++ [.sendStarted 3 301, .memberDispatched 3 301 30] }
private def early9 : View := { (putBatch early8 cFinished) with
  lease := none, gates := [.ack 3], observations := early8.observations ++ [.sendResult 3 301 .finished] }
private def early10 : View := { (putBatch early9 cDone) with gates := [] }
private def early11 : View := { (putBatch early10 a2) with
  lease := some (.send 1 102), ready := [2, 4],
  observations := early10.observations ++ [.sendStarted 1 102, .memberDispatched 1 102 10] }

/-- cancel の一段で対象と先行責務を登録する。 -/
theorem cancelRegistersBarrier : InterruptOrderRecorded (single o0 (.cancelRequested 1 101 20) o1) := by
  intro s t batch attempt interrupt h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  refine ⟨rfl, ⟨a0, rfl, rfl, ⟨[], rfl⟩⟩, by decide, rfl, by decide, ?_, ?_⟩
  · simp [o0, emptyView]
  · simp [o0, o1, emptyView, findBatch, a0, bInitial, b0, cInitial]
    intro id b previous hid
    subst id
    simp

/-- send 中でも hold 解除は有効で、lease 自体は別の根拠があるまで継続する。 -/
theorem earlyReleaseIsAllowed : ReleaseHeldInOrder (single o1 .releaseHold early2) := by
  intro s t h _ _
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  simp [RestoreReady, ReadyInterruptOrder, early2, o1, o0, emptyView]

theorem earlyReleaseKeepsLease : early2.lease = o1.lease := rfl

/-- 先行解除後の確認も、上部の中断処遇規則を満たす。 -/
theorem earlyConfirmationRetainsBatch :
    InterruptedHeld (single early2 (.interruptConfirmed 1 101 20 (exampleEvidence 1 101)) early3) := by
  intro s t batch attempt interrupt ev h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  refine ⟨by simp [InterruptBudgetCorrection, CrossedThreshold, CorrectedBelow, exampleEvidence, early2, early3, putBatch], rfl, a0, aReady, rfl, rfl, ⟨[], rfl⟩, rfl, ?_⟩
  simp [early2, early3, o1, o0, emptyView, putBatch, aReady, a1, a0, bInitial, b0, cInitial,
    RestoreReady, ReadyInterruptOrder, findBatch]

theorem earlyReleaseReinterruptTrace : traceOK o0 [
  (.cancelRequested 1 101 20, o1), (.releaseHold, early2),
  (.interruptConfirmed 1 101 20 (exampleEvidence 1 101), early3), (.start bNormal 0 201, early4),
  (.cancelRequested 2 201 30, early5), (.interruptConfirmed 2 201 30 (exampleEvidence 2 201), early6),
  (.releaseHold, early7), (.start cNormal 0 301, early8),
  (.result 3 301 .finished, early9), (.ackCommitted 3, early10),
  (.start interruptedRequest 101 102, early11)] = true := by decide

/-- B の開始前に A を戻すことは順序責務そのものが拒否する。 -/
private def earlyWrong : View := { (putBatch early3 a2) with
  lease := some (.send 1 102), ready := [4],
  observations := early3.observations ++ [.sendStarted 1 102, .memberDispatched 1 102 10] }
theorem earlyRedispatchRejected : edgeOK early3 (.start interruptedRequest 101 102) earlyWrong = false := by decide

theorem earlyBarrierBlocksA :
    ¬ InterruptPrecedesRedispatch (single early3 (.start interruptedRequest 101 102) earlyWrong) := by
  intro h
  have blocked := h early3 earlyWrong interruptedRequest 101 102 ⟨rfl, rfl, rfl⟩ 20
  exact blocked (by decide)

private def lostBarrier : View := { early2 with orderBarriers := [] }
theorem earlyBarrierCannotVanish : ¬ InterruptOrderPreserved (single early2 .other lostBarrier) := by
  intro h
  have retained := (h early2 .other lostBarrier ⟨rfl, rfl, rfl⟩).1 1 20 (by decide)
  rcases retained with consumed | stillThere
  · cases consumed
  · exact (by decide : (1, 20) ∉ lostBarrier.orderBarriers) stillThere

private def earlyResetHold : View := { early3 with dispatchHold := true }
theorem earlyConfirmationCannotResetHold :
    ¬ InterruptedHeld (single early2 (.interruptConfirmed 1 101 20 (exampleEvidence 1 101)) earlyResetHold) := by
  intro h
  rcases h early2 earlyResetHold 1 101 20 (exampleEvidence 1 101) ⟨rfl, rfl, rfl⟩ with
    ⟨_, _, _, _, _, _, _, hold, _⟩
  cases hold

/-- 再 hold の解除は新しい B を古い A より前に置かない。 -/
private def earlyWrongOrder : View := { early7 with ready := [2, 1, 4] }
theorem earlyReleasedOrderCannotSwap : edgeOK early6 .releaseHold earlyWrongOrder = false := by decide

/-- B が ready 列にもある場合も、A の優先と B の先行責務が衝突しない。 -/
private def queued0 : View := { o0 with ready := [2, 4] }
private def queued1 : View := { queued0 with
  dispatchHold := true, interruptRequests := [(1, 101, 20)], orderBarriers := [(1, 20)] }
private def queued2 : View := { queued1 with dispatchHold := false }
private def queued3 : View := { (putBatch queued2 aReady) with
  lease := none, ready := [1, 2, 4], observations := [.sendResult 1 101 .interrupted] }
private def queued4 : View := { (putBatch queued3 b0) with
  lease := some (.send 2 201), ready := [1, 4], orderBarriers := [],
  observations := queued3.observations ++ [.sendStarted 2 201, .memberDispatched 2 201 20] }

theorem queuedInterruptCanPrecedeA : traceOK queued0 [
  (.cancelRequested 1 101 20, queued1), (.releaseHold, queued2),
  (.interruptConfirmed 1 101 20 (exampleEvidence 1 101), queued3), (.start bNormal 0 201, queued4)] = true := by decide

theorem queuedInterruptHasPriority :
    ReleasedHeldPriority (single queued3 (.start bNormal 0 201) queued4) := by
  intro s t request source attempt first h _ head _ _
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  simp [queued3] at head
  subst first
  right
  exact ⟨20, operatorInput, by decide, by decide, rfl⟩

/-- B/C が結果待ちに到着し、既存選択が同じ operator batch にまとめる有限例。 -/
private def bcInitial : Batch := ⟨5, "BC body", [operatorInput, ⟨30, .operatorInput, "C instruction"⟩],
  5, .issue, .durable, [], .ready⟩
private def bcSending : Batch := { bcInitial with attempts := [⟨501, none⟩], disposition := .sending }
private def bcFinished : Batch := { bcSending with attempts := [⟨501, some .finished⟩], disposition := .ackWaiting }
private def bcDone : Batch := { bcFinished with disposition := .completed }
private def bcRequest : Request := ⟨5, "BC body", bcInitial.members, .normal, false⟩
private def both0 : View := { o0 with batches := [a0, bcInitial], eligible := [1, 5] }
private def both1 : View := { both0 with
  dispatchHold := true, interruptRequests := [(1, 101, 20)], orderBarriers := [(1, 20)] }
private def both2 : View := { both1 with
  interruptRequests := [(1, 101, 20), (1, 101, 30)], orderBarriers := [(1, 20), (1, 30)] }
private def both3 : View := { (putBatch both2 a1) with
  lease := none, held := [1], observations := [.sendResult 1 101 .interrupted] }
private def both4 : View := { (putBatch both3 bcSending) with
  lease := some (.send 5 501), orderBarriers := [], observations := both3.observations ++
    [.sendStarted 5 501, .memberDispatched 5 501 20, .memberDispatched 5 501 30] }
private def both5 : View := { (putBatch both4 bcFinished) with
  lease := none, gates := [.ack 5], observations := both4.observations ++ [.sendResult 5 501 .finished] }
private def both6 : View := { (putBatch both5 bcDone) with gates := [] }
private def both7 : View := { (putBatch both6 aReady) with dispatchHold := false, held := [], ready := [1, 4] }
private def both8 : View := { (putBatch both7 a2) with
  lease := some (.send 1 102), ready := [4], observations := both7.observations ++
    [.sendStarted 1 102, .memberDispatched 1 102 10] }

theorem bothArriveWhileCancelWaiting : traceOK both0 [
  (.cancelRequested 1 101 20, both1), (.cancelRequested 1 101 30, both2),
  (.interruptConfirmed 1 101 20 (exampleEvidence 1 101), both3), (.start bcRequest 0 501, both4),
  (.result 5 501 .finished, both5), (.ackCommitted 5, both6), (.releaseHold, both7),
  (.start interruptedRequest 101 102, both8)] = true := by decide

/- 保存済み A/B の中断保留を復元し、明示解除後に A → B の順で戻す。 -/
theorem savedInterruptedHoldValid : SavedInterruptWellFormed o8 := by
  simp [SavedInterruptWellFormed, HeldInOriginalOrder, ReadyInterruptOrder, LastResult,
    o8, o7, o6, o5, o4, o3, o2, o1, o0, emptyView, putBatch, findBatch,
    a0, a1, b0, b1, bInitial, c0, cInitial, cFinished, cDone]
  exact ⟨⟨101, [], rfl⟩, ⟨201, [], rfl⟩⟩

private def restoredAfterRestart : View := { o8 with eligible := [1, 2] }
theorem savedInterruptRestartThenRelease :
    RestartRestoresSavedInterrupts o8 restoredAfterRestart ∧
    edgeOK restoredAfterRestart .releaseHold o9 = true ∧
    edgeOK o9 (.start interruptedRequest 101 102) o10 = true ∧
    edgeOK o10 (.result 1 102 .finished) o11 = true ∧
    edgeOK o11 (.ackCommitted 1) o12 = true ∧
    edgeOK o12 (.start bInterrupted 201 202) o13 = true := by
  refine ⟨?_, by decide, by decide, by decide, by decide, by decide⟩
  intro valid
  exact savedInterruptIdentityRestore (saved := o8) rfl valid

theorem restoredInterruptWaitsForRelease (step : Transition) (after : View)
    (noBypass : HeldDoesNotBypass step)
    (start : step restoredAfterRestart (.start interruptedRequest 101 102) after) : False := by
  exact restoredHoldBlocksStart savedInterruptedHoldValid savedInterruptRestartThenRelease.1
    rfl (by decide) noBypass rfl start

private def restoreWithoutHold : View := { o8 with dispatchHold := false, held := [] }
theorem savedHoldCannotBeDropped : ¬ RestartRestoresSavedInterrupts o8 restoreWithoutHold := by
  intro restore
  have sameHold := (restore savedInterruptedHoldValid).1
  cases sameHold

private def restoreSwapped : View := { o8 with held := [2, 1] }
theorem savedInterruptOrderCannotSwap : ¬ RestartRestoresSavedInterrupts o8 restoreSwapped := by
  intro restore
  have sameHeld := (restore savedInterruptedHoldValid).2.1
  exact (by decide : restoreSwapped.held ≠ o8.held) sameHeld

private def unknownHeld : Batch := { a1 with attempts := [⟨101, some .unknown⟩] }
private def restoreAsUnknown : View := { (putBatch o8 unknownHeld) with held := [1, 2] }
theorem savedInterruptCannotBecomeUnknown : ¬ RestartRestoresSavedInterrupts o8 restoreAsUnknown := by
  intro restore
  rcases restoredInterruptIsNotUnknown savedInterruptedHoldValid restore (id := 1)
      (before := a1) (attempt := 101) (Or.inl (by decide)) rfl ⟨[], rfl⟩ with ⟨after, found, _, notUnknown⟩
  have foundUnknown : findBatch restoreAsUnknown 1 = some unknownHeld := rfl
  have same : after = unknownHeld := Option.some.inj (found.symm.trans foundUnknown)
  subst after
  exact notUnknown ⟨[], rfl⟩

/-- 既に明示解除され保存された A は、restart だけで再 hold しない。 -/
theorem releasedSavedInterruptValid : SavedInterruptWellFormed early3 := by
  simp [SavedInterruptWellFormed, HeldInOriginalOrder, ReadyInterruptOrder, early3, early2,
    o1, o0, emptyView, putBatch, findBatch, aReady, a1, a0, bInitial, b0, cInitial]

theorem releasedInterruptSurvivesRestart :
    SavedInterruptWellFormed early3 ∧ RestartRestoresSavedInterrupts early3 early3 ∧
      early3.dispatchHold = false ∧ (1, 20) ∈ early3.orderBarriers := by
  exact ⟨releasedSavedInterruptValid, savedInterruptIdentityRestore rfl, rfl, by decide⟩

private def releasedAsUnknown : Batch := { aReady with attempts := [⟨101, some .unknown⟩] }
private def badReleasedRestore : View := putBatch early3 releasedAsUnknown
theorem releasedInterruptCannotBecomeUnknown : ¬ RestartRestoresSavedInterrupts early3 badReleasedRestore := by
  intro restore
  rcases restoredInterruptIsNotUnknown releasedSavedInterruptValid restore (id := 1)
      (before := aReady) (attempt := 101) (Or.inr (by decide)) rfl ⟨[], rfl⟩ with
    ⟨after, found, _, notUnknown⟩
  have foundUnknown : findBatch badReleasedRestore 1 = some releasedAsUnknown := rfl
  have same : after = releasedAsUnknown := Option.some.inj (found.symm.trans foundUnknown)
  subst after
  exact notUnknown ⟨[], rfl⟩

private def reholdAfterRestart : View := { early3 with dispatchHold := true }
theorem releasedInterruptCannotBeReheld : ¬ RestartRestoresSavedInterrupts early3 reholdAfterRestart := by
  intro restore
  have sameHold := (restore releasedSavedInterruptValid).1
  cases sameHold

private def lostSavedBarrier : View := { early3 with orderBarriers := [] }
theorem savedInterruptBarrierCannotVanish : ¬ RestartRestoresSavedInterrupts early3 lostSavedBarrier := by
  intro restore
  rcases restore releasedSavedInterruptValid with ⟨_, _, _, _, _, _, _, barriers⟩
  have kept := barriers 1 20 (by decide) (Or.inr (by decide))
  exact (by decide : (1, 20) ∉ lostSavedBarrier.orderBarriers) kept

/-- 中断結果が保存されず unknown しか確認できない場合は別の旧 recovery 起点。 -/
private def onlyUnknown : Batch := { a1 with
  attempts := [⟨101, some .unknown⟩], disposition := .recoveryWaiting }
theorem unknownOnlyIsNotSavedInterrupted :
    LastResult onlyUnknown 101 .unknown ∧ ¬ LastResult onlyUnknown 101 .interrupted := by
  refine ⟨⟨[], rfl⟩, ?_⟩
  intro interrupted
  rcases interrupted with ⟨prior, h⟩
  have sameLast := congrArg List.getLast? h
  simp [onlyUnknown, a1, a0] at sameLast

/- 短い整合更新中の到着は cancel ではなく、区間終了後に現在の send を選ぶ。 -/
private def checkedDispatch : Transition := fun s e t => edgeOK s e t = true
private def deferred0 : DeferredInterruptView := ⟨o1, some .settling, [], [], []⟩
private def deferred1 : DeferredInterruptView := { deferred0 with arrivals := [30], pending := [30] }
private def deferred2 : DeferredInterruptView := { deferred1 with dispatch := o2, updating := none }
private def deferredNoSend : DeferredInterruptView := { deferred2 with pending := [], applied := [(30, none)] }
private def deferredCurrent : DeferredInterruptView := { deferred2 with dispatch := o3 }
private def deferredOnB : DeferredInterruptView := { deferredCurrent with
  dispatch := o4, pending := [], applied := [(30, some (2, 201))] }

theorem deferAfterSettlingWithoutSend :
    DeferredInterruptStep checkedDispatch deferred0 (.arrive 30) deferred1 ∧
    DeferredInterruptStep checkedDispatch deferred1 (.commit (.interruptConfirmed 1 101 20 (exampleEvidence 1 101))) deferred2 ∧
    DeferredInterruptStep checkedDispatch deferred2 (.apply 30 none) deferredNoSend ∧
    deferred1.dispatch = deferred0.dispatch ∧ deferred1.applied = [] := by
  simp only [DeferredInterruptStep, checkedDispatch, deferred0, deferred1, deferred2,
    deferredNoSend, CurrentSend]
  decide

theorem deferTargetsCurrentSend :
    DeferredInterruptStep checkedDispatch deferred2 (.advance (.start bNormal 0 201)) deferredCurrent ∧
    DeferredInterruptStep checkedDispatch deferredCurrent (.apply 30 (some (2, 201))) deferredOnB ∧
    deferredOnB.dispatch.lease = some (.send 2 201) := by
  unfold DeferredInterruptStep checkedDispatch
  decide

theorem deferredRejectsOldAttempt :
    ¬ DeferredInterruptStep checkedDispatch deferredCurrent (.apply 30 (some (1, 101))) deferredOnB := by
  unfold DeferredInterruptStep checkedDispatch
  decide

theorem deferredCannotApplyInsideUpdate :
    ¬ DeferredInterruptStep checkedDispatch deferred1 (.apply 30 (some (1, 101))) deferredOnB := by
  unfold DeferredInterruptStep checkedDispatch
  decide

private def falseImmediateInterrupt : DeferredInterruptView := { deferred1 with dispatch := o2 }
theorem arrivalIsNotImmediateInterrupt :
    ¬ DeferredInterruptStep checkedDispatch deferred0 (.arrive 30) falseImmediateInterrupt := by
  unfold DeferredInterruptStep checkedDispatch
  decide

theorem receiptCannotBeDisplayedAsInterrupted :
    ¬ DeferredPresentationHonest deferred1 (fun _ => .interrupted) := by
  intro honest
  exact honest.1 30 (by decide) rfl

private def startDeferred0 : DeferredInterruptView := ⟨o0, some .starting, [], [], []⟩
private def startDeferred1 : DeferredInterruptView := { startDeferred0 with arrivals := [30], pending := [30] }
private def startDeferred2 : DeferredInterruptView := { startDeferred1 with dispatch := o1, updating := none }
private def twoRequests : View := { o1 with
  interruptRequests := o1.interruptRequests ++ [(1, 101, 30)], orderBarriers := [(1, 20), (1, 30)] }
private def startDeferred3 : DeferredInterruptView := { startDeferred2 with
  dispatch := twoRequests, pending := [], applied := [(30, some (1, 101))] }

theorem deferDuringStartingUpdate :
    DeferredInterruptStep checkedDispatch startDeferred0 (.arrive 30) startDeferred1 ∧
    DeferredInterruptStep checkedDispatch startDeferred1 (.commit (.cancelRequested 1 101 20)) startDeferred2 ∧
    DeferredInterruptStep checkedDispatch startDeferred2 (.apply 30 (some (1, 101))) startDeferred3 := by
  simp only [DeferredInterruptStep, checkedDispatch, startDeferred0, startDeferred1,
    startDeferred2, startDeferred3, CurrentSend]
  decide

/-- 中断結果が自動 reconnect の結果より先でも、操作は相関された lease で決着する。 -/
private def autoInterrupt1 : View := { o0 with
  activeReconnect := some (.automatic, 77, 1, 101), reconnectOperations := [77] }
private def autoInterrupt2 : View := { autoInterrupt1 with
  dispatchHold := true, interruptRequests := [(1, 101, 20)], orderBarriers := [(1, 20)] }
private def autoInterrupt3 : View := { (putBatch autoInterrupt2 a1) with
  lease := some (.reconnect 77 1 101), held := [1],
  observations := [.sendResult 1 101 .interrupted] }
private def autoInterrupt4 : View := { autoInterrupt3 with
  activeReconnect := none, lease := none,
  observations := autoInterrupt3.observations ++ [.reconnectSucceeded 77 1 101] }
private def autoInterrupt5 : View := { (putBatch autoInterrupt4 b0) with
  lease := some (.send 2 201), orderBarriers := [], observations := autoInterrupt4.observations ++
    [.sendStarted 2 201, .memberDispatched 2 201 20] }

theorem automaticResultAfterInterrupt : traceOK o0 [
  (.reconnectStarted .automatic 77 1 101, autoInterrupt1),
  (.cancelRequested 1 101 20, autoInterrupt2),
  (.interruptConfirmed 1 101 20 (exampleEvidence 1 101), autoInterrupt3),
  (.reconnectResult .automatic 77 1 101 true, autoInterrupt4),
  (.start bNormal 0 201, autoInterrupt5)] = true := by decide

theorem automaticResultAfterInterruptCorrelated :
    ReconnectCorrelation (single autoInterrupt3 (.reconnectResult .automatic 77 1 101 true) autoInterrupt4) := by
  intro s t kind op batch source success h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  refine ⟨Or.inl ⟨rfl, rfl⟩, Or.inl rfl, ?_, ?_, ?_⟩
  · intro _; decide
  · intro impossible; cases impossible
  · intro _; exact ⟨rfl, rfl⟩

/- 中断 → B を先行処理 → 明示解除 → failed → 明示 reconnect → finished → ack。 -/
private def r0 : View := { beforeInterrupt with
  batches := [a0, bInitial], eligible := [1, 2], orderBarriers := [(1, 20)], pendingFailures := [10] }
private def r1 : View := { (putBatch r0 a1) with
  lease := none, held := [1],
  observations := [.sendResult 1 101 .interrupted] }
private def r1b : View := { (putBatch r1 b0) with
  lease := some (.send 2 201), orderBarriers := [],
  observations := r1.observations ++ [.sendStarted 2 201, .memberDispatched 2 201 20] }
private def bFinished : Batch := { b0 with attempts := [⟨201, some .finished⟩], disposition := .ackWaiting }
private def bDone : Batch := { bFinished with disposition := .completed }
private def r1c : View := { (putBatch r1b bFinished) with
  lease := none, gates := [.ack 2], observations := r1b.observations ++ [.sendResult 2 201 .finished] }
private def r1d : View := { (putBatch r1c bDone) with gates := [] }
private def r2 : View := { (putBatch r1d aReady) with dispatchHold := false, held := [], ready := [1] }
/-- R1 の正例: 明示解除で保留 A が ready に戻る。 -/
theorem releaseRetainsInterrupt : PendingInterruptRetained (single r1d .releaseHold r2) := by
  intro s e t step
  rcases step with ⟨rfl, rfl, rfl⟩
  simp [HeldInOriginalOrder, RestoreReady, ReadyInterruptOrder, r1d, r1c, r1b, r1, r2, r0,
    beforeInterrupt, emptyView, putBatch]

private def r3 : View := { (putBatch r2 a2) with
  lease := some (.send 1 102), ready := [],
  observations := r2.observations ++ [.sendStarted 1 102, .memberDispatched 1 102 10] }
private def r4 : View := { (putBatch r3 a2Failed) with
  lease := none, budget := [(1, 3)],
  gates := [.budget 1], observations := r3.observations ++ [.sendResult 1 102 .failed] }
private def r5 : View := { r4 with
  lease := some (.reconnect 55 1 102), activeReconnect := some (.explicit, 55, 1, 102),
  reconnectOperations := [55] }
private def r6 : View := { r5 with
  activeReconnect := none, lease := none, budget := [(1, 0)], resetOperations := [55],
  gates := [.recoveryExclusive 1], observations := r5.observations ++ [.reconnectSucceeded 55 1 102] }
private def r7 : View := { (putBatch r6 a3) with
  lease := some (.send 1 103),
  observations := r6.observations ++ [.sendStarted 1 103, .memberDispatched 1 103 10] }
private def r8 : View := { (putBatch r7 a3Finished) with
  lease := none, budget := [(1, 1)], pendingFailures := [],
  gates := [.recoveryExclusive 1, .ack 1], observations := r7.observations ++
    [.sendResult 1 103 .finished, .notificationCleared 1 103] }
private def r9 : View := { (putBatch r8 a3Done) with gates := [] }

theorem reconnectRecoveryTrace : traceOK r0 [
  (.interruptConfirmed 1 101 20 (exampleEvidence 1 101), r1), (.start bNormal 0 201, r1b),
  (.result 2 201 .finished, r1c), (.ackCommitted 2, r1d), (.releaseHold, r2),
  (.start interruptedRequest 101 102, r3), (.result 1 102 .failed, r4),
  (.reconnectStarted .explicit 55 1 102, r5),
  (.reconnectResult .explicit 55 1 102 true, r6),
  (.start reconnectRequest 102 103, r7), (.result 1 103 .finished, r8),
  (.ackCommitted 1, r9)] = true := by decide

/-- 中断と解除は非消費、通常 failed は 1 加算、明示成功は reset、復旧 send は 1 加算。 -/
theorem reconnectBudgetTrace :
    r0.budget = [(1, 2)] ∧ r1.budget = r0.budget ∧ r2.budget = r1.budget ∧
    r3.budget = r2.budget ∧ r4.budget = [(1, 3)] ∧ r5.budget = r4.budget ∧
    r6.budget = [(1, 0)] ∧ r7.budget = r6.budget ∧ r8.budget = [(1, 1)] ∧
    r9.budget = r8.budget := by decide

/- cancel 要求後に finished が勝つ。ack 中の B 開始は拒否し、確定後に開始する。 -/
private def q0 : View := { emptyView with
  batches := [a0, bInitial],
  lease := some (.send 1 101), ready := [2], eligible := [2], pendingFailures := [10] }
private def q1 : View := { q0 with
  dispatchHold := true, interruptRequests := [(1, 101, 20)], orderBarriers := [(1, 20)] }
private def q2 : View := { (putBatch q1 aFinished) with
  lease := none, gates := [.ack 1], pendingFailures := [],
  observations := [.sendResult 1 101 .finished, .notificationCleared 1 101] }
private def q3 : View := { (putBatch q2 aDone) with gates := [] }
private def q4 : View := { (putBatch q3 b0) with
  lease := some (.send 2 201), ready := [], orderBarriers := [],
  observations := q3.observations ++ [.sendStarted 2 201, .memberDispatched 2 201 20] }
private def qBad : View := { (putBatch q2 b0) with
  lease := some (.send 2 201),
  observations := q2.observations ++ [.sendStarted 2 201, .memberDispatched 2 201 20] }

theorem cancelFinishedAckTrace : traceOK q0 [
  (.cancelRequested 1 101 20, q1), (.result 1 101 .finished, q2),
  (.ackCommitted 1, q3), (.start bNormal 0 201, q4)] = true := by decide

theorem ackRejectsEarlyB : edgeOK q2 (.start bNormal 0 201) qBad = false := by decide

/-- 保留と再 dispatch の開始だけでは failure の未処理状態を整理しない。 -/
private def badInterruptCleared : View := { r1 with pendingFailures := [] }
theorem interruptedCannotClearNotification :
    edgeOK r0 (.interruptConfirmed 1 101 20 (exampleEvidence 1 101)) badInterruptCleared = false := by decide

/-- running の通知整理例。処遇を変更しないのはこの fixture の選択で、一般規則ではない。 -/
private def runningBatch : Batch := { a0 with attempts := [⟨101, some .running⟩] }
private def runningBefore : View := { emptyView with
  batches := [a0], lease := some (.send 1 101), pendingFailures := [10] }
private def runningAfter : View := { (putBatch runningBefore runningBatch) with
  lease := none, pendingFailures := [], observations :=
    [.sendResult 1 101 .running, .notificationCleared 1 101] }
theorem runningClearsWithoutAck :
    edgeOK runningBefore (.result 1 101 .running) runningAfter = true ∧
    Gate.ack 1 ∉ runningAfter.gates := by decide

/-- reconnect の古い attempt や別 batch は、対応する lease と取り違えない。 -/
theorem reconnectRejectsWrongSource :
    edgeOK r5 (.reconnectResult .explicit 55 1 101 true) r6 = false := by decide

theorem reconnectRejectsWrongBatch :
    edgeOK r5 (.reconnectResult .explicit 55 2 102 true) r6 = false := by decide

private def autoReconnect : View := { r5 with activeReconnect := some (.automatic, 55, 1, 102) }
private def automaticSuccess : View := { autoReconnect with
  activeReconnect := none, lease := none,
  observations := autoReconnect.observations ++ [.reconnectSucceeded 55 1 102] }

theorem automaticReconnectDoesNotReset :
    edgeOK r4 (.reconnectStarted .automatic 55 1 102) autoReconnect = true ∧
    edgeOK autoReconnect (.reconnectResult .automatic 55 1 102 true) automaticSuccess = true ∧
    edgeOK autoReconnect (.reconnectResult .automatic 55 1 102 true) r6 = false := by decide

theorem reconnectKindMismatchRejected :
    edgeOK autoReconnect (.reconnectResult .explicit 55 1 102 true) r6 = false ∧
    edgeOK r5 (.reconnectResult .automatic 55 1 102 true) automaticSuccess = false := by decide

/-- R2: それぞれの正しい操作種別を要求から結果へ引き継ぐ。 -/
theorem reconnectKindMatched :
    ReconnectOperationCorrelation (single r4 (.reconnectStarted .explicit 55 1 102) r5) ∧
    ReconnectOperationCorrelation (single r5 (.reconnectResult .explicit 55 1 102 true) r6) ∧
    ReconnectOperationCorrelation (single r4 (.reconnectStarted .automatic 55 1 102) autoReconnect) ∧
    ReconnectOperationCorrelation (single autoReconnect (.reconnectResult .automatic 55 1 102 true) automaticSuccess) := by
  repeat' constructor
  all_goals
    intro s e t h
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    first | exact ⟨rfl, by decide, rfl, rfl⟩ | exact ⟨rfl, by decide, rfl, rfl⟩

/-- checker だけでなく、操作相関の上部条件も両方向の kind 変更を拒否する。 -/
theorem reconnectKindMismatchViolatesRule :
    ¬ ReconnectOperationCorrelation (single autoReconnect (.reconnectResult .explicit 55 1 102 true) r6) ∧
    ¬ ReconnectOperationCorrelation (single r5 (.reconnectResult .automatic 55 1 102 true) automaticSuccess) := by
  constructor <;> intro h
  · have evidence := h autoReconnect (.reconnectResult .explicit 55 1 102 true) r6 ⟨rfl, rfl, rfl⟩
    have : autoReconnect.activeReconnect = some (.explicit, 55, 1, 102) := evidence.1
    contradiction
  · have evidence := h r5 (.reconnectResult .automatic 55 1 102 true) automaticSuccess ⟨rfl, rfl, rfl⟩
    have : r5.activeReconnect = some (.automatic, 55, 1, 102) := evidence.1
    contradiction

/-- send 結果未確定での自動 reconnect 成功は、その send の lease を保持する。 -/
private def autoPending : View := { r3 with
  activeReconnect := some (.automatic, 77, 1, 102), reconnectOperations := [77] }
private def autoWhileSending : View := { autoPending with
  activeReconnect := none, observations := r3.observations ++ [.reconnectSucceeded 77 1 102] }
private def overlappingSend : View := { (putBatch autoWhileSending a3) with
  lease := some (.send 1 103), observations := autoWhileSending.observations ++
    [.sendStarted 1 103, .memberDispatched 1 103 10] }

theorem automaticBeforeResultKeepsLease :
    traceOK r3 [(.reconnectStarted .automatic 77 1 102, autoPending),
      (.reconnectResult .automatic 77 1 102 true, autoWhileSending)] = true ∧
    edgeOK autoWhileSending (.start reconnectRequest 102 103) overlappingSend = false := by decide

/-- 逆順でも、send の確定後に進行中の自動 reconnect へ lease を引き継ぐ。 -/
private def autoSendFailedFirst : View := { (putBatch autoPending a2Failed) with
  lease := some (.reconnect 77 1 102), budget := [(1, 3)], gates := [.budget 1],
  observations := autoPending.observations ++ [.sendResult 1 102 .failed] }
private def autoReconnectAfterFailure : View := { autoSendFailedFirst with
  lease := none, activeReconnect := none,
  observations := autoSendFailedFirst.observations ++ [.reconnectSucceeded 77 1 102] }

theorem automaticResultAfterSendFailure :
    traceOK r3 [(.reconnectStarted .automatic 77 1 102, autoPending),
      (.result 1 102 .failed, autoSendFailedFirst),
      (.reconnectResult .automatic 77 1 102 true, autoReconnectAfterFailure)] = true ∧
    SendSettledLease autoPending autoSendFailedFirst 1 102 ∧
    autoReconnectAfterFailure.budget = autoSendFailedFirst.budget ∧
    Gate.budget 1 ∈ autoReconnectAfterFailure.gates := by
  refine ⟨by decide, Or.inr ⟨77, rfl, rfl⟩, rfl, by decide⟩

/-- R4: failed と矛盾する finished の併記や、架空の接続成功を上部条件が拒否する。 -/
private def contradictoryResult : View := { r4 with observations :=
  r4.observations ++ [.sendResult 1 102 .finished] }
private def fabricatedReconnect : View := { r4 with observations :=
  r4.observations ++ [.reconnectSucceeded 99 1 102] }

theorem contradictoryResultRejected :
    ¬ NewObservationsSupported (single r3 (.result 1 102 .failed) contradictoryResult) := by
  intro h
  have bad := h r3 (.result 1 102 .failed) contradictoryResult (.sendResult 1 102 .finished)
    ⟨rfl, rfl, rfl⟩ (by decide) (by decide)
  simp [ObservationEvidence] at bad

theorem fabricatedReconnectRejected :
    ¬ NewObservationsSupported (single r4 .other fabricatedReconnect) := by
  intro h
  have bad := h r4 .other fabricatedReconnect (.reconnectSucceeded 99 1 102)
    ⟨rfl, rfl, rfl⟩ (by decide) (by decide)
  exact bad

theorem reconnectObservationHasEvidence :
    ObservationEvidence r5 (.reconnectResult .explicit 55 1 102 true) r6
      (.reconnectSucceeded 55 1 102) := by exact ⟨rfl, rfl, rfl, rfl⟩

private def duplicateReconnect : View := { r6 with lease := some (.reconnect 55 1 102) }
theorem duplicateOperationCannotRestart :
    edgeOK r6 (.reconnectStarted .explicit 55 1 102) duplicateReconnect = false := by decide

/-- 明示 resend は自動 budget を変えず、操作 ID を使用済みにする。 -/
private def resendRequest : Request := { reconnectRequest with notice := .operatorResend 102 91 }
private def resendAfter : View := { (putBatch r4 a3) with
  lease := some (.send 1 103), resendOperations := [91],
  observations := r4.observations ++ [.sendStarted 1 103, .memberDispatched 1 103 10] }
private def resendStep : Transition := single r4 (.start resendRequest 102 103) resendAfter

theorem explicitResendExample :
    resendStep r4 (.start resendRequest 102 103) resendAfter ∧ ExplicitResendOnce resendStep := by
  refine ⟨⟨rfl, rfl, rfl⟩, ?_, ?_⟩
  · intro s t request source attempt op h notice
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    have hop : op = 91 := by
      simpa [resendRequest] using notice.symm
    subst op
    exact ⟨by decide, rfl, rfl, rfl⟩
  · intro s e t h
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    intro op _ present
    change op ∈ ([] : List Nat) at present
    simp at present

/-- 明示 resend 成功後、ack 確定は当該 budget gate のみを解く。予算値と他 gate は残る。 -/
private def manualFinished : View := { (putBatch resendAfter a3Finished) with
  lease := none, gates := [.budget 1, .ack 1, .other 9], pendingFailures := [],
  observations := resendAfter.observations ++
    [.sendResult 1 103 .finished, .notificationCleared 1 103] }
private def manualAck : View := { (putBatch manualFinished a3Done) with gates := [.other 9] }
private def manualAckDropsOther : View := { manualAck with gates := [] }

theorem manualResendAckClearsOnlyOwnGate :
    edgeOK resendAfter (.result 1 103 .finished) manualFinished = true ∧
    edgeOK manualFinished (.ackCommitted 1) manualAck = true ∧
    edgeOK manualFinished (.ackCommitted 1) manualAckDropsOther = false ∧
    manualAck.budget = resendAfter.budget := by decide

theorem manualAckGateRemovalHasEvidence :
    GateRemovalEvidence (single manualFinished (.ackCommitted 1) manualAck) := by
  intro s e t gate step present absent
  rcases step with ⟨rfl, rfl, rfl⟩
  change gate ∈ [.budget 1, .ack 1, .other 9] at present
  change gate ∉ [.other 9] at absent
  simp only [List.mem_cons, List.not_mem_nil, or_false] at present
  rcases present with budget | ack | other
  · subst gate
    exact Or.inr (Or.inl rfl)
  · subst gate
    rfl
  · subst gate
    exact False.elim (absent (by simp))

/- Cursor 初回には batch がない。接続成功は send ではない。 -/
private def noBatchBefore : NoBatchBootstrapView :=
  ⟨.incomplete, true, [(1, 2)], true, [.other 9], 4, []⟩
private def noBatchAfter : NoBatchBootstrapView := { noBatchBefore with
  confirmationPending := false, observations := [.reconnectSucceededNoBatch 8] }
private def bootstrappedRequest : Request := { bNormal with bootstrap := true }

theorem noBatchReconnectExample : NoBatchReconnect noBatchBefore noBatchAfter 8 true := by
  simp [NoBatchReconnect, NoBatchObservationEvidence, noBatchBefore, noBatchAfter]

private def noBatchBeforeWithHistory : NoBatchBootstrapView := { noBatchBefore with
  observations := [.reconnectFailedNoBatch 7] }
private def noBatchFailed : NoBatchBootstrapView := { noBatchBeforeWithHistory with
  observations := [.reconnectFailedNoBatch 7, .reconnectFailedNoBatch 8] }
private def noBatchSucceededWithHistory : NoBatchBootstrapView := { noBatchBeforeWithHistory with
  confirmationPending := false,
  observations := [.reconnectFailedNoBatch 7, .reconnectSucceededNoBatch 8] }

theorem noBatchFailureKeepsHistory : NoBatchReconnect noBatchBeforeWithHistory noBatchFailed 8 false := by
  simp [NoBatchReconnect, NoBatchObservationEvidence, noBatchBeforeWithHistory, noBatchFailed, noBatchBefore]

theorem noBatchSuccessKeepsHistory :
    NoBatchReconnect noBatchBeforeWithHistory noBatchSucceededWithHistory 8 true := by
  simp [NoBatchReconnect, NoBatchObservationEvidence, noBatchBeforeWithHistory,
    noBatchSucceededWithHistory, noBatchBefore]

/-- レビューの反例: 今回の失敗に加え同操作の成功を新たに観測してはならない。 -/
private def noBatchContradictoryFailure : NoBatchBootstrapView := { noBatchBefore with
  observations := [.reconnectFailedNoBatch 8, .reconnectSucceededNoBatch 8] }
theorem noBatchFailureCannotInventSuccess :
    ¬ NoBatchReconnect noBatchBefore noBatchContradictoryFailure 8 false := by
  simp [NoBatchReconnect, NoBatchObservationEvidence, noBatchBefore, noBatchContradictoryFailure]

private def noBatchContradictorySuccess : NoBatchBootstrapView := { noBatchAfter with
  observations := [.reconnectSucceededNoBatch 8, .reconnectFailedNoBatch 8] }
theorem noBatchSuccessCannotInventFailure :
    ¬ NoBatchReconnect noBatchBefore noBatchContradictorySuccess 8 true := by
  simp [NoBatchReconnect, NoBatchObservationEvidence, noBatchBefore, noBatchAfter, noBatchContradictorySuccess]

private def noBatchWrongOperation : NoBatchBootstrapView := { noBatchFailed with
  observations := [.reconnectFailedNoBatch 7, .reconnectFailedNoBatch 8, .reconnectFailedNoBatch 9] }
theorem noBatchCannotInventOtherOperation :
    ¬ NoBatchReconnect noBatchBeforeWithHistory noBatchWrongOperation 8 false := by
  simp [NoBatchReconnect, NoBatchObservationEvidence, noBatchBeforeWithHistory,
    noBatchWrongOperation, noBatchFailed, noBatchBefore]

private def noBatchLostHistory : NoBatchBootstrapView := { noBatchFailed with
  observations := [.reconnectFailedNoBatch 8] }
theorem noBatchCannotLoseHistory : ¬ NoBatchReconnect noBatchBeforeWithHistory noBatchLostHistory 8 false := by
  simp [NoBatchReconnect, noBatchBeforeWithHistory, noBatchLostHistory, noBatchFailed, noBatchBefore]

theorem bootstrapNextEventExample :
    NoBatchNextRequest .incomplete true (some bootstrappedRequest) ∧
    NoBatchNextRequest .incomplete false none := by
  simp [NoBatchNextRequest, BootstrapRequest, bootstrappedRequest, bNormal]

theorem unknownBootstrapDoesNotSelect (request : Request) :
    ¬ NoBatchNextRequest .unknown true (some request) := by
  simp [NoBatchNextRequest, BootstrapRequest]

/- この例示 relation の環境は、条件が合えば自動操作を受け付ける。 -/
private def oneShotStep : OneShotTransition := fun s event t =>
  match event with
  | .automaticReconnect =>
      OneShotReconnectAllowed s.shutdown s.remaining ∧
      s.reconnectEligible = true ∧ s.recoveryImpossible = false ∧ s.stopped = false ∧
      t = { s with observations := .reconnectStarted :: s.observations }
  | .automaticSend =>
      OneShotRecoveryAllowed s.shutdown s.remaining s.otherGatesClear ∧
      s.sendEligible = true ∧ s.reconnectSucceeded = true ∧ s.recoveryImpossible = false ∧
      s.stopped = false ∧ .reconnectSucceeded ∈ s.observations ∧
      t = { s with observations := .recoveryStarted :: s.observations }
  | .errorExit => t.stopped = true ∧ t.bodyShown = false ∧
      (∀ observation, observation ∈ s.observations → observation ∈ t.observations) ∧
      ((s.remaining = 0 ∧ .errorStopped .budgetExhausted ∈ t.observations) ∨
       (s.recoveryImpossible = true ∧ .errorStopped .automaticUnavailable ∈ t.observations)) ∧
      (∀ observation, observation ∈ t.observations → observation ∉ s.observations →
        OneShotObservationEvidence s .errorExit observation)
  | .reconnectResult _ | .sendResult _ | .other => False

/-- 接続開始だけで send 完了を表示する one-shot は、観測根拠の規則で拒否する。 -/
private def oneShotBefore : OneShotView := ⟨false, 2, true, true, true, false, false, false, false, []⟩
private def oneShotFalseFinished : OneShotView := { oneShotBefore with
  observations := [.reconnectStarted, .recoveryFinished] }
private def oneShotFalseStep : OneShotTransition := fun s e t =>
  s = oneShotBefore ∧ e = .automaticReconnect ∧ t = oneShotFalseFinished

theorem connectionIsNotSendSuccess : ¬ OneShotObservationsSupported oneShotFalseStep := by
  intro h
  have bad := h oneShotBefore .automaticReconnect oneShotFalseFinished .recoveryFinished
    ⟨rfl, rfl, rfl⟩ (by decide) (by decide)
  exact bad

theorem oneShotFinishedHasSendEvidence :
    OneShotObservationEvidence { oneShotBefore with observations := [.recoveryStarted] }
      (.sendResult .finished) .recoveryFinished := by simp [OneShotObservationEvidence]

theorem oneShotExampleSafety : OneShotSafety oneShotStep := by
  constructor
  · intro s t h
    rcases h with ⟨allowed, eligible, possible, running, rfl⟩
    exact ⟨allowed, eligible, possible, running, by simp⟩
  constructor
  · intro s t h
    rcases h with ⟨allowed, eligible, connected, possible, running, observed, rfl⟩
    exact ⟨allowed, eligible, connected, possible, running, observed, by simp⟩
  · intro s t h
    exact ⟨h.1, h.2.1, h.2.2.1, h.2.2.2.1⟩

theorem oneShotExampleObservations : OneShotObservationsSupported oneShotStep := by
  intro s e t observation step present fresh
  cases e with
  | automaticReconnect =>
      rcases step with ⟨_, _, _, _, rfl⟩
      have eq : observation = .reconnectStarted := by simpa [fresh] using present
      subst observation
      trivial
  | automaticSend =>
      rcases step with ⟨_, _, connected, _, _, observed, rfl⟩
      have eq : observation = .recoveryStarted := by simpa [fresh] using present
      subst observation
      exact ⟨connected, observed⟩
  | errorExit => exact step.2.2.2.2 observation present fresh
  | reconnectResult _ | sendResult _ | other => contradiction

theorem oneShotExampleOpportunity : OneShotOpportunity oneShotStep := by
  constructor
  · intro s allowed eligible possible running
    exact ⟨{ s with observations := .reconnectStarted :: s.observations },
      allowed, eligible, possible, running, rfl⟩
  constructor
  · intro s allowed eligible connected possible running observed
    exact ⟨{ s with observations := .recoveryStarted :: s.observations },
      allowed, eligible, connected, possible, running, observed, rfl⟩
  · intro s _ reason
    rcases reason with exhausted | impossible
    · refine ⟨{ s with
          stopped := true, bodyShown := false,
          observations := .errorStopped .budgetExhausted :: s.observations }, ?_⟩
      refine ⟨rfl, rfl, (by intro observation present; simp [present]), Or.inl ⟨exhausted, by simp⟩, ?_⟩
      intro observation present fresh
      have eq : observation = .errorStopped .budgetExhausted := by simpa [fresh] using present
      subst observation
      trivial
    · refine ⟨{ s with
          stopped := true, bodyShown := false,
          observations := .errorStopped .automaticUnavailable :: s.observations }, ?_⟩
      refine ⟨rfl, rfl, (by intro observation present; simp [present]), Or.inr ⟨impossible, by simp⟩, ?_⟩
      intro observation present fresh
      have eq : observation = .errorStopped .automaticUnavailable := by simpa [fresh] using present
      subst observation
      trivial

end Ensemble.ToBe.DispatchRecoveryExamples
