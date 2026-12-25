import Ensemble.DispatchRecovery.Interface

/-! # ADR 0098 / 0099 の有限例

非空の一段 relation と有限状態の例である。全履歴の安全性、runtime 到達、backend session log、
保存・通知の外部完了、provider の副作用や最終配信は示さない。 -/
namespace Ensemble.ToBe.DispatchRecoveryExamples
open Ensemble.Vocabulary Ensemble.Flow.DispatchRecovery

private def emptyView : View := ⟨[], none, false, none, [], [], [], none, [], [], [], [], [], [], [], [], .unknown⟩
private def worker : Member := ⟨10, .worker, "failure notification"⟩
private def input : Member := ⟨20, .operatorInput, "interrupt"⟩
private def sending : Batch := ⟨1, "A", [worker], .issue, .durable, [⟨101, none⟩], .sending⟩
private def cancelled : Batch := { sending with attempts := [⟨101, some .cancelled⟩], disposition := .ackWaiting }
private def finished : Batch := { sending with attempts := [⟨101, some .finished⟩], disposition := .ackWaiting }
private def failed : Batch := { sending with attempts := [⟨101, some .failed⟩], disposition := .recoveryWaiting }
private def unknown : Batch := { sending with attempts := [⟨101, some .unknown⟩], disposition := .recoveryWaiting }
private def charge : ChargeEvidence := ⟨1, 101, 1, .charged, 3, true⟩
private def before : View := { emptyView with
  batches := [sending], lease := some (.send 1 101), budget := [(1, 3), (2, 1)],
  gates := [.budget 1, .other 7], interruptRequests := [(1, 101, 20)], pendingFailures := [10] }
private def after : View := { before with
  batches := [cancelled], lease := none, budget := [(1, 2), (2, 1)], gates := [.other 7, .ack 1],
  observations := [.sendResult 1 101 .cancelled, .retryCorrectionRequested 1 101 1] }
private def single (s₀ : View) (e₀ : Event) (t₀ : View) : Transition :=
  fun s e t => s = s₀ ∧ e = e₀ ∧ t = t₀
private def cancellation : Transition := single before (.interruptConfirmed 1 101 20 charge) after

/-- cancellation は非空で、通常成功とは異なる記録を持つ。 -/
theorem cancellationNonempty : cancellation before (.interruptConfirmed 1 101 20 charge) after :=
  ⟨rfl, rfl, rfl⟩

example : RecordsResult sending cancelled 101 .cancelled :=
  ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
example : ¬ RecordsResult sending cancelled 101 .finished := by
  rintro ⟨_, prior, _, history⟩
  have last := congrArg List.getLast? history
  simp [cancelled, sending] at last
example : ¬ PendingAttempt cancelled 101 := by
  rintro ⟨prior, history⟩
  have last := congrArg List.getLast? history
  simp [cancelled, sending] at last
example : InterruptBudgetCorrection before after 1 101 charge := by decide

/-- この一段の対象・lease・結果観測は一致する。 -/
theorem cancellationCorrelated : ResultCorrelation cancellation := by
  constructor
  · intro s t batch attempt result h
    rcases h with ⟨_, impossible, _⟩
    cases impossible
  · intro s t batch attempt interrupt ev h
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    refine ⟨?_, ?_, rfl, Or.inl ⟨rfl, ?_⟩, sending, cancelled, rfl, rfl, rfl, ?_, ?_⟩
    · decide
    · decide
    · intro op impossible
      cases impossible
    · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
    · decide

/-- 閾値跨ぎの訂正と durable ack 待ちを同じ一段で確認する。 -/
theorem cancellationTerminates : CancelTermination cancellation := by
  intro s t batch attempt interrupt ev h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  refine ⟨rfl, rfl, sending, cancelled, rfl, rfl, ?_, by decide, ?_⟩
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
  · decide

/-- 不一致の trigger や attempt を同じ確認として受理しない有限例。 -/
example : ¬ cancellation before (.interruptConfirmed 1 102 20 charge) after := by
  simp [cancellation, single]
example : ¬ cancellation before (.interruptConfirmed 1 101 21 charge) after := by
  simp [cancellation, single]

private def wrongLease : View := { before with lease := some (.send 2 101) }
private def wrongCancellation : Transition := single wrongLease (.interruptConfirmed 1 101 20 charge) after
example : ¬ ResultCorrelation wrongCancellation := by
  intro h
  have owned := (h.2 wrongLease after 1 101 20 charge ⟨rfl, rfl, rfl⟩).2.2.1
  cases owned

/-- 取消は agent の直前結果を変えない。 -/
theorem cancellationAgentRecord : AgentResultRecord cancellation := by
  simp [AgentResultRecord, cancellation, single, before, after]
  intro s t _ _ _ _ hs _ _ _ _ ht
  subst s
  subst t
  rfl

/- 上層の一段 relation は全起点の reconnect と相関報告の結果を区別する。
   受理の根拠・上下の射影・runtime 到達性は別。 -/
private def reportBefore : View := { before with agentStatus := .succeeded }
private def reportAfter : View := { reportBefore with agentStatus := .failed }
private def reportStep : Transition := single reportBefore (.availabilityReported 1 101 1 false) reportAfter
example : AgentResultRecord reportStep := by
  simp [AgentResultRecord, reportStep, single, reportBefore, reportAfter]
  intros
  simp_all
private def statusReconnectBefore : View := { before with agentStatus := .unknown }
private def statusReconnectAfter : View := { statusReconnectBefore with agentStatus := .unknown }
private def statusReconnectStep : Transition := single statusReconnectBefore (.reconnectResult .automatic 8 1 101 true) statusReconnectAfter
example : AgentResultRecord statusReconnectStep := by
  simp [AgentResultRecord, statusReconnectStep, single, statusReconnectBefore, statusReconnectAfter]
  intros
  simp_all

/- normal 取消の寿命終了は未計上・非閾値跨ぎでも対象 gate だけを除く。 -/
private def normalSending : Batch := { sending with scope := .normal }
private def normalCancelled : Batch := { cancelled with scope := .normal, disposition := .completed }
private def normalBefore : View := { before with
  batches := [normalSending], budget := [(1, 1), (2, 4)],
  gates := [.budget 1, .budget 2, .other 7, .ack 3, .recoveryExclusive 3] }
private def normalAfter : View := { normalBefore with
  batches := [normalCancelled], lease := none,
  gates := [.budget 2, .other 7, .ack 3, .recoveryExclusive 3],
  observations := [.sendResult 1 101 .cancelled] }
private def uncharged : ChargeEvidence := ⟨1, 101, 1, .uncharged, 3, false⟩
private def normalCancellation : Transition := single normalBefore (.interruptConfirmed 1 101 20 uncharged) normalAfter
example : InterruptBudgetCorrection normalBefore normalAfter 1 101 uncharged true := by decide
example : ¬ InterruptBudgetCorrection normalBefore normalAfter 1 101 uncharged := by decide
example : NormalCancelEvidence normalBefore normalAfter 1 101 20 := by
  refine ⟨by decide, by decide, rfl, normalSending, normalCancelled, rfl, rfl, rfl, rfl, rfl, ?_⟩
  exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
example : ¬ NormalCancelEvidence normalBefore normalAfter 1 102 20 := by
  intro h
  have request := h.1
  simp [normalBefore, before] at request
example : ¬ NormalCancelEvidence normalBefore normalAfter 1 101 21 := by
  intro h
  have request := h.1
  simp [normalBefore, before] at request
example : CancelTermination normalCancellation := by
  intro s t batch attempt interrupt ev h
  rcases h with ⟨rfl, he, rfl⟩
  cases he
  refine ⟨rfl, rfl, normalSending, normalCancelled, rfl, rfl, ?_, by decide, ?_⟩
  · exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
  · exact ⟨rfl, rfl⟩
private def normalChargedBefore : View := { normalBefore with budget := [(1, 4), (2, 4)] }
private def normalChargedAfter : View := { normalAfter with budget := [(1, 3), (2, 4)] }
example : InterruptBudgetCorrection normalChargedBefore normalChargedAfter 1 101 charge true := by decide
example : ¬ CrossedThreshold normalChargedBefore 1 charge := by decide
example : normalAfter.gates = [.budget 2, .other 7, .ack 3, .recoveryExclusive 3] := rfl
example : GateRemovalEvidence normalCancellation := by
  intro s e t gate h present removed
  rcases h with ⟨rfl, rfl, rfl⟩
  have target : gate = .budget 1 := by
    simp [normalBefore, normalAfter, before] at present removed
    rcases present with target | target | target | target | target
    · exact target
    all_goals subst gate <;> contradiction
  subst gate
  right; right; right; right; right
  refine ⟨101, 20, uncharged, rfl, rfl, rfl, ?_⟩
  refine ⟨by decide, by decide, rfl, normalSending, normalCancelled, rfl, rfl, rfl, rfl, rfl, ?_⟩
  exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩

/- 取り消せなければ警告付き fallback。send の lease / hold / budget は維持する。 -/
private def fallbackAfter : View := { before with
  fallbackNext := [20], observations := [.cancelWarning 1 101 1 20 .apiFailure] }
private def fallback : Transition := single before (.cancelFallback 1 101 1 20 .apiFailure) fallbackAfter
theorem fallbackDoesNotSettle : CancelDoesNotSettle fallback := by
  constructor
  · intro s t batch attempt interrupt h
    rcases h with ⟨_, impossible, _⟩
    cases impossible
  · intro s t batch attempt generation interrupt reason h
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    simp [before, fallbackAfter, emptyView]

/- 通常の hold は取消によって自動的に解除・設定しない。 -/
private def heldBefore : View := { before with dispatchHold := true }
private def heldAfter : View := { after with dispatchHold := true }
example : heldAfter.dispatchHold = heldBefore.dispatchHold := rfl

/- 通常解除は batch 不在でも send 中でも、cancel 待ち中でも lease を保持する。 -/
private def idleHeld : View := { emptyView with dispatchHold := true }
private def idleReleased : View := { idleHeld with dispatchHold := false }
theorem idleHoldRelease : HoldRelease (single idleHeld .releaseHold idleReleased) := by
  intro s t h _
  rcases h with ⟨rfl, _, rfl⟩
  exact ⟨rfl, rfl⟩

private def sendingHeld : View := { heldBefore with interruptRequests := [] }
private def sendingReleased : View := { sendingHeld with dispatchHold := false }
theorem sendingHoldRelease : HoldRelease (single sendingHeld .releaseHold sendingReleased) := by
  intro s t h _
  rcases h with ⟨rfl, _, rfl⟩
  exact ⟨rfl, rfl⟩

private def cancelReleased : View := { heldBefore with dispatchHold := false }
theorem pendingCancelHoldRelease : HoldRelease (single heldBefore .releaseHold cancelReleased) := by
  intro s t h _
  rcases h with ⟨rfl, _, rfl⟩
  exact ⟨rfl, rfl⟩

/-- hold が解除されない、または send lease が失われる関係は規則を満たさない。 -/
example : ¬ HoldRelease (single idleHeld .releaseHold idleHeld) := by
  intro h
  have released := (h idleHeld idleHeld ⟨rfl, rfl, rfl⟩ rfl).1
  cases released
private def droppedLease : View := { cancelReleased with lease := none }
example : ¬ HoldRelease (single heldBefore .releaseHold droppedLease) := by
  intro h
  have preserved := (h heldBefore droppedLease ⟨rfl, rfl, rfl⟩ rfl).2
  cases preserved

/- 保存未確定では ack を維持し、成功後も別 gate は残る。 -/
private def ackedBatch : Batch := { cancelled with disposition := .completed }
private def acked : View := { after with batches := [ackedBatch], gates := [.other 7] }
example : LastResult cancelled 101 .cancelled := ⟨[], rfl⟩
example : Gate.ack 1 ∈ after.gates ∧ Gate.ack 1 ∉ acked.gates ∧ Gate.other 7 ∈ acked.gates := by decide
private def ackStep : Transition := single after (.ackCommitted 1) acked

/-- 取消済み durable batch の ack commit は独立 gate を保つ一段 relation。 -/
theorem cancelledAckCommit : FinishedAndAck ackStep := by
  constructor
  · intro s t batch attempt h
    rcases h with ⟨_, impossible, _⟩
    cases impossible
  constructor
  · intro s e t batch h gate
    rcases h with ⟨rfl, rfl, rfl⟩
    have target : batch = 1 := by simpa [after, before] using gate
    subst batch
    exact ⟨Or.inl rfl, cancelled, ackedBatch, rfl, rfl, ⟨rfl, rfl, rfl, rfl, rfl⟩⟩
  constructor
  · intro s t batch h
    rcases h with ⟨rfl, he, rfl⟩
    cases he
    refine ⟨by decide, cancelled, ackedBatch, 101, rfl, rfl, rfl, Or.inr ⟨[], rfl⟩,
      rfl, rfl, by decide, by decide, rfl, ?_⟩
    intro gate present notAck _ _
    have cases : gate = .other 7 ∨ gate = .ack 1 := by simpa [after, before] using present
    rcases cases with other | ack
    · simp [acked, other]
    · exact False.elim (notAck ack)
  · intro s t batch h
    rcases h with ⟨_, impossible, _⟩
    cases impossible

/-- 取消観測を持つ状態では、同じ batch の新規開始は上層条件と両立しない。 -/
example (step : Transition) (h : StartCorrelation step) (t : View) (notice : Notice)
    (source attempt : AttemptId)
    (start : step after (.start ⟨1, "A", [worker], notice, false⟩ source attempt) t) : False := by
  exact cancelledObservationBlocksStart h (previous := 101) (by simp [after]) start

example : Gate.ack 1 ≠ Gate.recoveryExclusive 1 := by decide
example : finished.attempts ≠ cancelled.attempts := by decide

/- 普通の failed / unknown は区別して保持し、同じ request の reconnect へ渡す。 -/
example : LastResult failed 101 .failed ∧ LastResult unknown 101 .unknown := ⟨⟨[], rfl⟩, ⟨[], rfl⟩⟩
example : ¬ LastResult failed 101 .unknown := by
  rintro ⟨prior, history⟩
  have last := congrArg List.getLast? history
  simp [failed, sending] at last
private def reconnectBefore : View := { emptyView with
  activeReconnect := some (.explicit, 55, 1, 101), reconnectOperations := [55],
  batches := [failed], lease := some (.reconnect 55 1 101),
  gates := [.budget 1, .other 7], budget := [(1, 3), (2, 2)] }
private def reconnectAfter : View := { reconnectBefore with
  activeReconnect := none, lease := none, gates := [.recoveryExclusive 1, .other 7],
  budget := [(1, 0), (2, 2)], resetOperations := [55],
  observations := [.reconnectSucceeded 55 1 101] }
private def reconnectStep : Transition := single reconnectBefore (.reconnectResult .explicit 55 1 101 true) reconnectAfter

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

/- hold 中に eligibility を注入した条件付き例。実 selector の到達性は示さない。 -/
private def heldEligibleRecovery : View := { reconnectAfter with
  dispatchHold := true, eligible := [1], gates := [.recoveryExclusive 1] }
example (step : Transition) (opportunity : ReconnectOpportunity step) :
    ∃ t request attempt, request.batch = 1 ∧ request.notice = .reconnect 101 .failed ∧
      step heldEligibleRecovery (.start request 101 attempt) t := by
  apply opportunity heldEligibleRecovery 1 101 .failed 55
  · simp [ViewWellFormed, UniqueBatches, heldEligibleRecovery, reconnectAfter, reconnectBefore,
      emptyView, failed, sending, worker]
  · rfl
  · simp [heldEligibleRecovery]
  · simp [heldEligibleRecovery, reconnectAfter, reconnectBefore, emptyView]
  · simp [heldEligibleRecovery]
  · simp [heldEligibleRecovery]
  · simp [heldEligibleRecovery]
  · decide
  · simp [heldEligibleRecovery, reconnectAfter]
  · exact Or.inl rfl
  · exact ⟨failed, rfl, rfl, [], rfl⟩

/- 自動操作は send lease を保ち、send 決着後も未完了なら reconnect に引き継ぐ。 -/
private def autoBefore : View := { before with activeReconnect := some (.automatic, 55, 1, 101) }
private def autoAfter : View := { after with
  activeReconnect := autoBefore.activeReconnect, lease := some (.reconnect 55 1 101) }
example : SendSettledLease autoBefore autoAfter 1 101 := by
  right
  exact ⟨55, rfl, rfl⟩
example : CurrentSend autoAfter = none := rfl

/- defer は適用時点の send を参照し、過去の attempt を使わない。 -/
private def deferred : DeferredInterruptView := ⟨before, some .settling, [], [], []⟩
private def arrived : DeferredInterruptView := { deferred with arrivals := [30], pending := [30] }
example : DeferredInterruptStep cancellation deferred (.arrive 30) arrived := by
  simp [DeferredInterruptStep, deferred, arrived]
private def deferredIdle : DeferredInterruptView := { arrived with dispatch := autoAfter, updating := none }
private def appliedNone : DeferredInterruptView := { deferredIdle with pending := [], applied := [(30, none)] }
example : DeferredInterruptStep cancellation deferredIdle (.apply 30 none) appliedNone := by
  simp [DeferredInterruptStep, deferredIdle, appliedNone, arrived, deferred, CurrentSend, autoAfter]
example : ¬ DeferredInterruptStep cancellation deferredIdle (.apply 30 (some (1, 101))) appliedNone := by
  simp [DeferredInterruptStep, deferredIdle, CurrentSend, autoAfter]

/- 通常 batch の完了は対象 budget gate のみ解除し、消費値を reset しない。 -/
private def normalFinished : Batch := { finished with scope := .normal, disposition := .completed }
private def finishBefore : View := { before with batches := [{ sending with scope := .normal }] }
private def finishAfter : View := { finishBefore with
  batches := [normalFinished], lease := none, gates := [.other 7],
  observations := [.sendResult 1 101 .finished] }
example : NormalFinishEvidence finishBefore finishAfter 1 101 := by
  refine ⟨rfl, { sending with scope := .normal }, normalFinished, rfl, rfl, rfl, rfl, rfl, ?_⟩
  exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, [], rfl, rfl⟩
example : finishAfter.budget = finishBefore.budget ∧ Gate.other 7 ∈ finishAfter.gates := by decide
example : Bootstrap.unknown ≠ Bootstrap.incomplete := by decide
example : ¬ OneShotRecoveryAllowed true 2 true := by simp [OneShotRecoveryAllowed]

/- Cursor 初回には batch がない。接続成功は send ではない。 -/
private def noBatchBefore : NoBatchBootstrapView :=
  ⟨.incomplete, true, [(1, 2)], true, [.other 9], 4, []⟩
private def noBatchAfter : NoBatchBootstrapView := { noBatchBefore with
  confirmationPending := false, observations := [.reconnectSucceededNoBatch 8] }
private def bootstrappedRequest : Request := ⟨1, "A", [worker], .normal, true⟩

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
  simp [NoBatchNextRequest, BootstrapRequest, bootstrappedRequest]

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
