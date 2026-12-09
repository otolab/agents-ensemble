import Ensemble.ToBe.ConductorRestore

/-!
# 移行中の availability の局所検査

旧 state は正規 state の availability だけを使用する。他の正規欄と旧欄の整合や
旧 reducer の受理を正規 reducer に統合済みであることは主張しない。
-/
namespace Ensemble.ToBe.ConductorAvailabilityChecks

open Ensemble.ToBe.ConductorCore
open Ensemble.ToBe.ConductorRestore

/-- 局所更新は availability 以外を変更せず、none は値を保持する。 -/
theorem updateOnlyAvailability {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    (s : ConductorTransitionContract.ConductorState Payload serializable Id) (value : Option Bool) :
    ConductorTransitionContract.updateAgentAvailability s value =
      { s with agentAvailable := value.getD s.agentAvailable } := rfl

@[simp] theorem markDispatchedPreservesCanonical (s : State) (ids : List EventId)
    (attempt : AttemptId) : (markDispatched s ids attempt).canonical = s.canonical := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [markDispatched]
      rw [ih]

@[simp] theorem recordDispatchCausePreservesCanonical (s : State) (ids : List EventId)
    (cause : DispatchCause) : (recordDispatchCause s ids cause).canonical = s.canonical := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [recordDispatchCause]
      rw [ih]

@[simp] theorem recordBatchStartPreservesCanonical (s : State) (selection : Selection)
    (attempt : AttemptId) : (recordBatchStart s selection attempt).canonical = s.canonical := by
  cases hCause : selection.cause <;>
    simp [recordBatchStart, hCause, markDispatchedPreservesCanonical,
      recordDispatchCausePreservesCanonical]
  all_goals split <;> simp_all

@[simp] theorem recordBatchResultPreservesCanonical (s : State) (batch attempt : Nat)
    (result : Ensemble.Vocabulary.SendResult) :
    (recordBatchResult s batch attempt result).canonical = s.canonical := by
  cases h : s.batchHistory batch <;> simp [recordBatchResult, h]

@[simp] theorem recordAutomaticBudgetUnitPreservesCanonical (s : State) (selection : Selection) :
    (recordAutomaticBudgetUnit s selection).canonical = s.canonical := by
  cases h : selection.cause <;> simp [recordAutomaticBudgetUnit, h]

/-- 旧の二つの restore 候補は availability を再初期化せず snapshot の正規欄を保持する。 -/
theorem restoreCandidatesPreserveAvailability (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).core.available =
        snapshot.core.available ∧
      (restoreSelectedUnknown snapshot).core.available = snapshot.core.available := by
  simp [restoreSelectedUnknownBeforeStart, restoreSelectedUnknown]

/-- 旧分岐条件のまま、明示 reconnect は一致時だけ availability を書き換える。 -/
theorem reconnectAvailability (s : State) (attempt : AttemptId) (success : Bool) :
    (step s (.reconnectResult attempt success)).1.available =
      match s.active with
      | some (.reconnect id) => if id = attempt then success else s.available
      | _ => s.available := by
  cases hActive : s.active with
  | none => simp [step, hActive]
  | some active =>
      cases active with
      | send id selection started => simp [step, hActive]
      | reconnect id => by_cases h : id = attempt <;> simp [step, hActive, h]

/-- 旧 callback は開始済み matching send のみ更新する。inq-2 の無相関入力は未移行。 -/
theorem automaticAvailability (s : State) (attempt : AttemptId) (success : Bool) :
    (step s (.automaticReconnectAvailability attempt success)).1.available =
      match s.active with
      | some (.send id _ true) => if id = attempt then success else s.available
      | _ => s.available := by
  cases hActive : s.active with
  | none => simp [step, hActive]
  | some active =>
      cases active with
      | reconnect id => simp [step, hActive]
      | send id selection started =>
          cases started <;> by_cases h : id = attempt <;> simp [step, hActive, h]

@[simp] theorem recoveryConfirmPreservesCanonical (s : State) (expected : Option AttemptId) :
    (stepRecoveryConfirm s expected).1.canonical = s.canonical := by
  by_cases hActive : s.active.isSome
  · simp [stepRecoveryConfirm, hActive]
  · cases hAttention : s.attentionAttemptId with
    | none => simp [stepRecoveryConfirm, hActive, hAttention]
    | some id =>
        by_cases hMatch : expected.isNone || expected == some id <;>
          simp [stepRecoveryConfirm, hActive, hAttention, hMatch]

@[simp] theorem inboxGatePreservesCanonical (s : State) (event : InboxGateEvent) :
    (stepInboxGate s event).1.canonical = s.canonical := by
  cases event with
  | sizePreflightBlocked batch => simp [stepInboxGate]
  | deliveryAckResult batch committed =>
      by_cases h : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates <;>
        cases committed <;> simp [stepInboxGate, h]
  | discardRequested batch kind ids =>
      by_cases hk : kind == .ackPending <;>
        by_cases hg : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates <;>
        by_cases hp : s.pendingDiscard.isSome <;> simp [stepInboxGate, hk, hg, hp]
  | discardResult batch kind ids committed =>
      by_cases hp : s.pendingDiscard = some (batch, kind) <;>
        by_cases hg : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates <;>
        cases committed <;> simp [stepInboxGate, hp, hg]

/-- availability の二入力以外では、旧 step は正規 state を変更しない。 -/
theorem otherEventsPreserveCanonical (s : State) (event : Event)
    (hReconnect : ∀ attempt success, event ≠ .reconnectResult attempt success)
    (hAutomatic : ∀ attempt success, event ≠ .automaticReconnectAvailability attempt success) :
    (step s event).1.canonical = s.canonical := by
  cases event with
  | reconnectResult attempt success => exact False.elim (hReconnect attempt success rfl)
  | automaticReconnectAvailability attempt success => exact False.elim (hAutomatic attempt success rfl)
  | operation op =>
      cases op with
      | reconnect =>
          by_cases h : !s.stopped && s.active.isNone <;> simp [step, h]
      | recoveryContinue => simp [step]
      | setDispatchHold enabled => simp [step]
  | recoveryConfirm expected => simp [step]
  | inboxGate gate => simp [step]
  | arrival kind id =>
      by_cases h : s.stopped = false ∧ s.items id = none <;> simp [step, h]
  | schedule selection =>
      by_cases h : selectionEligible s selection <;> simp [step, h]
  | sendStarted attempt =>
      cases hActive : s.active with
      | none => simp [step, hActive]
      | some active =>
          cases active with
          | reconnect id => simp [step, hActive]
          | send id selection started =>
              cases started <;> by_cases h : id = attempt <;> simp [step, hActive, h]
  | sendResult attempt result =>
      cases hActive : s.active with
      | none => simp [step, hActive]
      | some active =>
          cases active with
          | reconnect id => simp [step, hActive]
          | send id selection started =>
              cases started <;> by_cases h : id = attempt <;>
                cases result <;> simp [step, hActive, h]
  | discard id =>
      cases hActive : s.active with
      | none =>
          cases hItem : s.items id with
          | none => simp [step, hActive, hItem]
          | some item => cases hStatus : item.status <;> simp [step, hActive, hItem, hStatus]
      | some active =>
          cases active with
          | reconnect attempt =>
              cases hItem : s.items id with
              | none => simp [step, hActive, hItem]
              | some item => cases hStatus : item.status <;> simp [step, hActive, hItem, hStatus]
          | send attempt selection started =>
              by_cases hSelected : id ∈ selection.ids
              · simp [step, hActive, hSelected]
              · cases hItem : s.items id with
                | none => simp [step, hActive, hSelected, hItem]
                | some item =>
                    cases hStatus : item.status <;> simp [step, hActive, hSelected, hItem, hStatus]
  | tick time => simp [step]
  | shutdown => simp [step]

/-- 旧明示 reconnect の成功・失敗は正規 state 全体に局所更新を適用するだけ。 -/
theorem reconnectUsesCanonicalUpdate (s : State) (attempt : AttemptId) (success : Bool)
    (hLease : s.active = some (.reconnect attempt)) :
    (step s (.reconnectResult attempt success)).1.canonical =
      ConductorTransitionContract.updateAgentAvailability s.canonical (some success) := by
  simp [step, hLease]

/-- 旧 callback も同じ局所更新を使う。lease の整合は仮定しない。 -/
theorem automaticUsesCanonicalUpdate (s : State) (attempt : AttemptId)
    (selection : Selection) (success : Bool)
    (hSend : s.active = some (.send attempt selection true)) :
    (step s (.automaticReconnectAvailability attempt success)).1.canonical =
      ConductorTransitionContract.updateAgentAvailability s.canonical (some success) := by
  simp [step, hSend]

private def unavailable : State :=
  { initialState with canonical :=
      ConductorTransitionContract.updateAgentAvailability initialState.canonical (some false) }

private def reconnecting : State := (step initialState (.operation .reconnect)).1
private def started : State :=
  { initialState with active := some (.send 9 mixedRecoverySelection true) }
private def unstarted : State :=
  { initialState with active := some (.send 9 mixedRecoverySelection false) }

/- 基点と変更後で同じ入力を比較した availability の有限観測。 -/
#guard [initialState.available, reconnecting.available,
  (step reconnecting (.reconnectResult 0 false)).1.available,
  (step reconnecting (.reconnectResult 1 false)).1.available,
  (step started (.automaticReconnectAvailability 9 false)).1.available,
  (step started (.automaticReconnectAvailability 8 false)).1.available,
  (step unstarted (.automaticReconnectAvailability 9 false)).1.available,
  (step unavailable .shutdown).1.available,
  (step unavailable (.arrival .worker 7)).1.available,
  (step started (.sendResult 9 .unknown)).1.available,
  (recordAutomaticBudgetUnit unavailable mixedRecoverySelection).available,
  (recordBatchStart unavailable mixedRecoverySelection 9).available,
  (recordBatchResult unavailable 7 9 .unknown).available,
  (markDispatched unavailable [7] 9).available] ==
  [true, true, false, true, false, true, true, false, false, true,
    false, false, false, false]

/- 初期化、reconnect 成功、各旧 event と helper の false 保持を検査する。 -/
#guard initialState.canonical.agentAvailable
#guard (step { reconnecting with canonical := unavailable.canonical }
  (.reconnectResult 0 true)).1.available
#guard !(step unavailable (.operation .recoveryContinue)).1.available
#guard !(step unavailable (.recoveryConfirm none)).1.available
#guard !(step unavailable (.operation (.setDispatchHold true))).1.available
#guard !(step unavailable (.inboxGate (.sizePreflightBlocked 7))).1.available
#guard !(step unavailable (.schedule mixedRecoverySelection)).1.available
#guard !(step unavailable (.sendStarted 9)).1.available
#guard !(step unavailable (.sendResult 9 .completed)).1.available
#guard !(step unavailable (.reconnectResult 9 true)).1.available
#guard !(step unavailable (.automaticReconnectAvailability 9 true)).1.available
#guard !(step unavailable (.discard 7)).1.available
#guard !(step unavailable (.tick 10)).1.available
#guard !(recordDispatchCause unavailable [7] .scheduled).available

end Ensemble.ToBe.ConductorAvailabilityChecks
