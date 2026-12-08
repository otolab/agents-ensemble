import Ensemble.Flow.DispatchRecovery

/-! # ADR 0098 / 0099 の有限例

個々の履歴・request・停止理由の例である。これらだけで任意 relation の安全性、実行可能性、
runtime 適合を証明しない。provider の処理・副作用・最終配信も扱わない。
-/
namespace Ensemble.ToBe.DispatchRecoveryExamples

open Ensemble.Vocabulary Ensemble.Flow.DispatchRecovery

private def workerFailure : Member := ⟨10, .worker, "failure notification"⟩
private def operatorInput : Member := ⟨20, .operatorInput, "B instruction"⟩
private def a0 : Batch := ⟨1, "A body", [workerFailure], 1, .issue,
  [⟨101, none⟩], .sending⟩
private def a1 : Batch := { a0 with attempts := [⟨101, some .interrupted⟩], disposition := .interruptHeld }
private def aReady : Batch := { a1 with disposition := .ready }
private def a2 : Batch := { aReady with attempts := [⟨101, some .interrupted⟩, ⟨102, none⟩], disposition := .sending }
private def a2Interrupted : Batch := { a2 with attempts := [⟨101, some .interrupted⟩, ⟨102, some .interrupted⟩], disposition := .interruptHeld }
private def a2Failed : Batch := { a2 with attempts := [⟨101, some .interrupted⟩, ⟨102, some .failed⟩], disposition := .recoveryWaiting }
private def a3 : Batch := { a2Failed with attempts := [⟨101, some .interrupted⟩, ⟨102, some .failed⟩, ⟨103, none⟩], disposition := .sending }
private def a3Finished : Batch := { a3 with attempts := [⟨101, some .interrupted⟩, ⟨102, some .failed⟩, ⟨103, some .finished⟩], disposition := .ackWaiting }
private def b0 : Batch := ⟨2, "B body", [operatorInput], 2, .issue,
  [⟨201, none⟩], .sending⟩
private def b1 : Batch := { b0 with attempts := [⟨201, some .interrupted⟩], disposition := .interruptHeld }
private def bReady : Batch := { b1 with disposition := .ready }
private def b2 : Batch := { bReady with attempts := [⟨201, some .interrupted⟩, ⟨202, none⟩], disposition := .sending }
private def interruptedRequest : Request := ⟨1, "A body", [workerFailure], .interrupted 101, false⟩
private def reconnectRequest : Request := ⟨1, "A body", [workerFailure], .reconnect 102 .failed, false⟩
private def emptyView : View := ⟨[], none, false, [], [], none, [], [], [], [], [], [], [], [], [], []⟩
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
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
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
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [⟨101, some .interrupted⟩], rfl, rfl⟩
  · exact ⟨[⟨101, some .interrupted⟩], rfl⟩
  · simp [RecordsStart, SameContents, a2Failed, a2, aReady, a1, a0, a3]
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩,
      [⟨101, some .interrupted⟩, ⟨102, some .failed⟩], rfl, rfl⟩

/-- cancel 要求に続き finished が確定した場合の履歴。確定済み結果は中断に書き換えられない。 -/
private def aFinished : Batch := { a0 with attempts := [⟨101, some .finished⟩], disposition := .ackWaiting }
theorem finishedWinsExample : RecordsResult a0 aFinished 101 .finished := by
  exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩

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
  single beforeInterrupt (.interruptConfirmed 1 101 20) afterInterrupt

theorem interruptStepIsNonempty :
    confirmStep beforeInterrupt (.interruptConfirmed 1 101 20) afterInterrupt := by
  exact ⟨rfl, rfl, rfl⟩

theorem interruptStepCorrelated : ResultCorrelation confirmStep := by
  constructor
  · intro s t batch attempt result h
    rcases h with ⟨_, impossible, _⟩
    cases impossible
  · intro s t batch attempt interrupt h
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    refine ⟨?_, ?_, rfl, rfl, a0, a1, rfl, rfl, rfl, ?_, ?_⟩
    · decide
    · decide
    · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
    · decide

theorem interruptStepRetainsBatch : InterruptedHeld confirmStep := by
  intro s t batch attempt interrupt h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  refine ⟨rfl, rfl, ?_⟩
  intro _
  refine ⟨a0, a1, rfl, rfl, ?_, rfl, ?_, ?_, rfl, ?_⟩
  · exact ⟨[], rfl⟩
  · decide
  · simp [beforeInterrupt, emptyView]
  · simp [HeldInOriginalOrder, afterInterrupt, beforeInterrupt, emptyView]

/-- a2 failed を対象とする明示 reconnect 成功の非空の一段。 -/
private def reconnectBefore : View := { emptyView with
  batches := [a2Failed], lease := some (.reconnect 55 1 102),
  gates := [.budget 1, .other 42], budget := [(1, 3), (2, 2)] }
private def reconnectAfter : View := { reconnectBefore with
  lease := none, gates := [.recoveryExclusive 1, .other 42],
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
  · exact ⟨a2Failed, rfl, Or.inr (Or.inl ⟨[⟨101, some .interrupted⟩], rfl⟩)⟩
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
      refine ⟨by decide, rfl, rfl, a0, aFinished, rfl, rfl, ?_, ?_⟩
      · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
      · decide
  · intro s t batch attempt interrupt h
    rcases h with ⟨_, impossible, _⟩ | ⟨_, impossible, _⟩ <;> cases impossible

theorem raceRequestKeepsLease : CancelDoesNotSettle raceStep := by
  constructor
  · intro s t batch attempt interrupt h _
    rcases h with ⟨rfl, he, rfl⟩ | ⟨_, impossible, _⟩
    · cases he
      exact ⟨rfl, by decide, rfl, rfl, rfl, rfl, rfl⟩
    · cases impossible
  · intro s t batch attempt interrupt h _
    rcases h with ⟨_, impossible, _⟩ | ⟨_, impossible, _⟩ <;> cases impossible

theorem raceAckWaits :
    .ack 1 ∈ raceFinished.gates ∧ raceFinished.lease = none ∧
    findBatch raceFinished 1 = some aFinished := by
  exact ⟨by decide, rfl, rfl⟩

/-! ### 連続 trace の局所検査

以下は同じ `View` と `Event` を使う有限例。各辺は相関・本文／履歴・lease・hold・ack・
budget の関係を具体値で検査する。全上部述語の証明や runtime 到達性の証明ではない。 -/
private def putBatch (s : View) (b : Batch) : View :=
  { s with batches := s.batches.map (fun old => if old.id = b.id then b else old) }

private def has (s : View) (o : Observation) : Bool := s.observations.contains o
private def sameContents (a b : Batch) : Bool :=
  decide (a.id = b.id ∧ a.body = b.body ∧ a.members = b.members ∧
    a.order = b.order ∧ a.workflow = b.workflow)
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
    (s.budget.map (·.1)).Nodup ∧ s.resetOperations.Nodup ∧ s.resendOperations.Nodup) &&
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
            request.batch == first
          else true
      | none => true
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
  | .interruptConfirmed batch attempt interrupt =>
      match findBatch s batch, findBatch t batch with
      | some before, some after =>
          decide (s.lease = some (.send batch attempt) ∧ t.lease = none ∧
            (batch, attempt, interrupt) ∈ s.interruptRequests ∧
            interrupt ∉ s.fallbackNext ∧ s.dispatchHold = true ∧ t.dispatchHold = true ∧
            after.disposition = .interruptHeld ∧ batch ∈ t.held ∧
            (∀ old ∈ s.held, old ∈ t.held) ∧ before.workflow = .issue ∧ t.budget = s.budget ∧
            t.resetOperations = s.resetOperations) &&
          recordResultOK before after attempt .interrupted && otherHistoryOK s t (some batch) &&
          heldOrderOK t && failuresRetained s t before && has t (.sendResult batch attempt .interrupted)
      | _, _ => false
  | .releaseHold =>
      decide (s.lease = none ∧ s.dispatchHold = true ∧ t.dispatchHold = false ∧
        t.held = [] ∧ t.ready = s.held ++ s.ready) && heldOrderOK s &&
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
          decide (s.lease = some (.send batch attempt) ∧ t.lease = none ∧
            result ≠ .interrupted) && recordResultOK before after attempt result &&
          otherHistoryOK s t (some batch) && has t (.sendResult batch attempt result) &&
          (match result with
           | .finished => decide (after.disposition = .ackWaiting ∧ .ack batch ∈ t.gates) &&
               failuresCleared s t before attempt
           | .failed | .unknown => decide (after.disposition = .recoveryWaiting) && failuresRetained s t before
           | .running => failuresCleared s t before attempt
           | .interrupted => false)
      | _, _ => false
  | .reconnectStarted kind op batch source =>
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
      match findBatch s batch with
      | none => false
      | some before =>
          decide (((s.lease = some (.reconnect op batch source) ∧ t.lease = none) ∨
            (kind = .automatic ∧ s.lease = some (.send batch source) ∧ t.lease = s.lease ∧
              before.attempts.getLast? = some ⟨source, none⟩)) ∧
            t.dispatchHold = s.dispatchHold) &&
          (lastIs before source .failed || lastIs before source .unknown ||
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

/-- 辺を通して履歴・観測・無関係な gate と hold を保持する。 -/
private def edgeOK (s : View) (e : Event) (t : View) : Bool :=
  let target := match e with
    | .start request _ _ => some request.batch
    | .result batch _ _ | .interruptConfirmed batch _ _ => some batch
    | _ => none
  edgeSpecific s e t && otherHistoryOK s t target &&
  (match s.lease, t.lease with
   | some (.send batch attempt), _ => if t.lease = s.lease then true else
       match e with
       | .result b a _ | .interruptConfirmed b a _ => batch == b && attempt == a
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
  (if e = .releaseHold then true else
    decide ((s.dispatchHold = true → t.dispatchHold = true) ∧
      (∀ old ∈ s.held, old ∈ t.held))) &&
  s.gates.all (fun gate => t.gates.contains gate ||
    match e, gate with
    | .reconnectResult .explicit _ batch _ true, .budget target => batch == target
    | .ackCommitted batch, .ack target | .ackCommitted batch, .recoveryExclusive target => batch == target
    | _, _ => false) &&
  t.observations.all (fun obs => if s.observations.contains obs then true else
    match obs with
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
  3, .issue, [], .ready⟩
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
private def o1 : View := { o0 with dispatchHold := true, interruptRequests := [(1, 101, 20)] }
private def o2 : View := { (putBatch o1 a1) with
  lease := none, held := [1],
  observations := [.sendResult 1 101 .interrupted] }
private def o3 : View := { (putBatch o2 b0) with
  lease := some (.send 2 201),
  observations := o2.observations ++ [.sendStarted 2 201, .memberDispatched 2 201 20] }
private def o4 : View := { o3 with interruptRequests := o3.interruptRequests ++ [(2, 201, 30)] }
private def o5 : View := { (putBatch o4 b1) with
  lease := none, held := [1, 2],
  observations := o4.observations ++ [.sendResult 2 201 .interrupted] }
private def o6 : View := { (putBatch o5 c0) with
  lease := some (.send 3 301),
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
  (.cancelRequested 1 101 20, o1), (.interruptConfirmed 1 101 20, o2),
  (.start bNormal 0 201, o3), (.cancelRequested 2 201 30, o4),
  (.interruptConfirmed 2 201 30, o5), (.start cNormal 0 301, o6),
  (.result 3 301 .finished, o7), (.ackCommitted 3, o8), (.releaseHold, o9),
  (.start interruptedRequest 101 102, o10), (.result 1 102 .finished, o11),
  (.ackCommitted 1, o12), (.start bInterrupted 201 202, o13)] = true := by decide

private def bBeforeA : View := { (putBatch o9 b2) with
  lease := some (.send 2 202), observations := o9.observations ++
    [.sendStarted 2 202, .memberDispatched 2 202 20] }
theorem bCannotPassHeldA : edgeOK o9 (.start bInterrupted 201 202) bBeforeA = false := by decide

/-- A/a2 が再中断された場合も B の前に A を戻す。 -/
private def repeatRequested : View := { o10 with
  dispatchHold := true, interruptRequests := o10.interruptRequests ++ [(1, 102, 99)] }
private def repeatHeld : View := { (putBatch repeatRequested a2Interrupted) with
  lease := none, held := [1], observations := repeatRequested.observations ++
    [.sendResult 1 102 .interrupted] }
private def repeatReleased : View := { (putBatch repeatHeld { a2Interrupted with disposition := .ready }) with
  dispatchHold := false, held := [], ready := [1, 2, 4] }

theorem reinterruptPreservesOrder : traceOK o10 [
  (.cancelRequested 1 102 99, repeatRequested),
  (.interruptConfirmed 1 102 99, repeatHeld), (.releaseHold, repeatReleased)] = true := by decide

/- 中断 → 明示解除 → failed → 明示 reconnect → finished → ack。 -/
private def r0 : View := { beforeInterrupt with eligible := [1], pendingFailures := [10] }
private def r1 : View := { (putBatch r0 a1) with
  lease := none, held := [1],
  observations := [.sendResult 1 101 .interrupted] }
private def r2 : View := { (putBatch r1 aReady) with dispatchHold := false, held := [], ready := [1] }
private def r3 : View := { (putBatch r2 a2) with
  lease := some (.send 1 102), ready := [],
  observations := r2.observations ++ [.sendStarted 1 102, .memberDispatched 1 102 10] }
private def r4 : View := { (putBatch r3 a2Failed) with
  lease := none, budget := [(1, 3)],
  gates := [.budget 1], observations := r3.observations ++ [.sendResult 1 102 .failed] }
private def r5 : View := { r4 with lease := some (.reconnect 55 1 102) }
private def r6 : View := { r5 with
  lease := none, budget := [(1, 0)], resetOperations := [55],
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
  (.interruptConfirmed 1 101 20, r1), (.releaseHold, r2),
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
private def q1 : View := { q0 with dispatchHold := true, interruptRequests := [(1, 101, 20)] }
private def q2 : View := { (putBatch q1 aFinished) with
  lease := none, gates := [.ack 1], pendingFailures := [],
  observations := [.sendResult 1 101 .finished, .notificationCleared 1 101] }
private def q3 : View := { (putBatch q2 aDone) with gates := [] }
private def q4 : View := { (putBatch q3 b0) with
  lease := some (.send 2 201), ready := [],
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
    edgeOK r0 (.interruptConfirmed 1 101 20) badInterruptCleared = false := by decide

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

private def automaticSuccess : View := { r5 with
  lease := none, observations := r5.observations ++ [.reconnectSucceeded 55 1 102] }

theorem automaticReconnectDoesNotReset :
    edgeOK r5 (.reconnectResult .automatic 55 1 102 true) automaticSuccess = true ∧
    edgeOK r5 (.reconnectResult .automatic 55 1 102 true) r6 = false := by decide

/-- send 結果未確定での自動 reconnect 成功は、その send の lease を保持する。 -/
private def autoWhileSending : View := { r3 with
  observations := r3.observations ++ [.reconnectSucceeded 77 1 102] }
private def overlappingSend : View := { (putBatch autoWhileSending a3) with
  lease := some (.send 1 103), observations := autoWhileSending.observations ++
    [.sendStarted 1 103, .memberDispatched 1 103 10] }

theorem automaticBeforeResultKeepsLease :
    traceOK r3 [(.reconnectStarted .automatic 77 1 102, r3),
      (.reconnectResult .automatic 77 1 102 true, autoWhileSending)] = true ∧
    edgeOK autoWhileSending (.start reconnectRequest 102 103) overlappingSend = false := by decide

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

/- Cursor 初回には batch がない。接続成功は send ではない。 -/
private def noBatchBefore : NoBatchBootstrapView :=
  ⟨.incomplete, true, [(1, 2)], true, [.other 9], 4, []⟩
private def noBatchAfter : NoBatchBootstrapView := { noBatchBefore with
  confirmationPending := false, observations := [.reconnectSucceededNoBatch 8] }
private def bootstrappedRequest : Request := { bNormal with bootstrap := true }

theorem noBatchReconnectExample : NoBatchReconnect noBatchBefore noBatchAfter 8 true := by
  simp [NoBatchReconnect, noBatchBefore, noBatchAfter]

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
       (s.recoveryImpossible = true ∧ .errorStopped .automaticUnavailable ∈ t.observations))
  | .other => False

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
    exact h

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
      exact ⟨rfl, rfl, (by intro observation present; simp [present]), Or.inl ⟨exhausted, by simp⟩⟩
    · refine ⟨{ s with
          stopped := true, bodyShown := false,
          observations := .errorStopped .automaticUnavailable :: s.observations }, ?_⟩
      exact ⟨rfl, rfl, (by intro observation present; simp [present]), Or.inr ⟨impossible, by simp⟩⟩

end Ensemble.ToBe.DispatchRecoveryExamples
