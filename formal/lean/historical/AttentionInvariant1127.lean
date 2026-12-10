/-
Historical proof for issue #1127, against commit c6ecfa0cbbb4b68d5553fe4484d2be61df416c9b.
This file intentionally requires the old independent fields, not the migrated State.
See historical/ConductorCoreStages1127.md (inq-8) for isolated build instructions.
The old import below is required by that revision; this file is not a current build target.
-/
import Ensemble.ToBe

open Ensemble.ToBe.ConductorCore
open Ensemble.ToBe.ConductorRestore

def AttentionConsistent (s : State) : Prop := s.attention = s.attentionAttemptId.isSome

theorem initialConsistent : AttentionConsistent initialState := rfl

@[simp] theorem markAttention (s : State) (ids : List EventId) (attempt : AttemptId) :
    (markDispatched s ids attempt).attention = s.attention ∧
    (markDispatched s ids attempt).attentionAttemptId = s.attentionAttemptId := by
  induction ids generalizing s with
  | nil => simp [markDispatched]
  | cons id rest ih => simp only [markDispatched]; exact ih _

@[simp] theorem causeAttention (s : State) (ids : List EventId) (cause : DispatchCause) :
    (recordDispatchCause s ids cause).attention = s.attention ∧
    (recordDispatchCause s ids cause).attentionAttemptId = s.attentionAttemptId := by
  induction ids generalizing s with
  | nil => simp [recordDispatchCause]
  | cons id rest ih => simp only [recordDispatchCause]; exact ih _

@[simp] theorem batchStartAttention (s : State) (selection : Selection) (attempt : AttemptId) :
    (recordBatchStart s selection attempt).attention = s.attention ∧
    (recordBatchStart s selection attempt).attentionAttemptId = s.attentionAttemptId := by
  cases h : selection.cause <;> simp [recordBatchStart, h]
  all_goals split <;> simp_all

@[simp] theorem budgetAttention (s : State) (selection : Selection) :
    (recordAutomaticBudgetUnit s selection).attention = s.attention ∧
    (recordAutomaticBudgetUnit s selection).attentionAttemptId = s.attentionAttemptId := by
  cases h : selection.cause <;> simp [recordAutomaticBudgetUnit, h]

@[simp] theorem batchResultAttention (s : State) (batch attempt : Nat)
    (result : Ensemble.Vocabulary.SendResult) :
    (recordBatchResult s batch attempt result).attention = s.attention ∧
    (recordBatchResult s batch attempt result).attentionAttemptId = s.attentionAttemptId := by
  cases h : s.batchHistory batch <;> simp [recordBatchResult, h]

@[simp] theorem confirmConsistent (s : State) (expected : Option AttemptId)
    (h : AttentionConsistent s) : AttentionConsistent (stepRecoveryConfirm s expected).1 := by
  by_cases hActive : s.active.isSome
  · simpa [stepRecoveryConfirm, hActive] using h
  · cases hAttention : s.attentionAttemptId with
    | none => simpa [stepRecoveryConfirm, hActive, hAttention] using h
    | some id =>
        by_cases hMatch : expected.isNone || expected == some id
        · simp [stepRecoveryConfirm, hActive, hAttention, hMatch, AttentionConsistent]
        · simpa [stepRecoveryConfirm, hActive, hAttention, hMatch] using h

@[simp] theorem gateConsistent (s : State) (event : InboxGateEvent)
    (h : AttentionConsistent s) : AttentionConsistent (stepInboxGate s event).1 := by
  have fields := Ensemble.ToBe.ConductorGateTrace.inboxGateStepPreservesCorePayload s event
  unfold AttentionConsistent at *
  rw [fields.2.2.2.1, fields.2.2.2.2.1]
  exact h

theorem stepConsistent (s : State) (event : Event)
    (h : AttentionConsistent s) : AttentionConsistent (step s event).1 := by
  cases event with
  | operation op =>
      cases op with
      | reconnect => by_cases hg : !s.stopped && s.active.isNone <;> simpa [step, hg, AttentionConsistent] using h
      | recoveryContinue => simpa [step] using confirmConsistent s none h
      | setDispatchHold enabled => simpa [step, AttentionConsistent] using h
  | recoveryConfirm expected => simpa [step] using confirmConsistent s expected h
  | inboxGate gate => simpa [step] using gateConsistent s gate h
  | arrival kind id =>
      by_cases hg : s.stopped = false ∧ s.items id = none <;> simpa [step, hg, AttentionConsistent] using h
  | schedule selection =>
      by_cases hg : selectionEligible s selection <;> simpa [step, hg, AttentionConsistent] using h
  | sendStarted attempt =>
      cases ha : s.active with
      | none => simpa [step, ha] using h
      | some active =>
          cases active with
          | reconnect id => simpa [step, ha] using h
          | send id selection started =>
              cases started <;> by_cases hm : id = attempt <;>
                simpa [step, ha, hm, AttentionConsistent] using h
  | sendResult attempt result =>
      cases ha : s.active with
      | none => simpa [step, ha] using h
      | some active =>
          cases active with
          | reconnect id => simpa [step, ha] using h
          | send id selection started =>
              cases started <;> by_cases hm : id = attempt <;>
                cases result <;> simp_all [step, AttentionConsistent]
  | reconnectResult attempt success =>
      cases ha : s.active with
      | none => simpa [step, ha] using h
      | some active =>
          cases active with
          | send id selection started => simpa [step, ha] using h
          | reconnect id => by_cases hm : id = attempt <;> simpa [step, ha, hm, AttentionConsistent] using h
  | automaticReconnectAvailability attempt success => simpa [step, AttentionConsistent] using h
  | discard id =>
      cases ha : s.active with
      | none =>
          cases hi : s.items id with
          | none => simpa [step, ha, hi] using h
          | some item => cases hs : item.status <;> simpa [step, ha, hi, hs, AttentionConsistent] using h
      | some active =>
          cases active with
          | reconnect attempt =>
              cases hi : s.items id with
              | none => simpa [step, ha, hi] using h
              | some item => cases hs : item.status <;> simpa [step, ha, hi, hs, AttentionConsistent] using h
          | send attempt selection started =>
              by_cases hSelected : id ∈ selection.ids
              · simpa [step, ha, hSelected] using h
              · cases hi : s.items id with
                | none => simpa [step, ha, hSelected, hi] using h
                | some item => cases hs : item.status <;> simpa [step, ha, hSelected, hi, hs, AttentionConsistent] using h
  | tick time => simpa [step, AttentionConsistent] using h
  | shutdown => simpa [step, AttentionConsistent] using h

theorem beforeStartRestoreConsistent (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id))
    (h : AttentionConsistent snapshot.core) :
    AttentionConsistent (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).core := by
  simpa [restoreSelectedUnknownBeforeStart, AttentionConsistent] using h

theorem restoreCandidateConsistent (snapshot : DurableSnapshot) :
    AttentionConsistent (restoreSelectedUnknown snapshot).core := by
  simp [restoreSelectedUnknown, AttentionConsistent]

theorem runConsistent (s t : State) (trace : List (Event × List CoreObservation))
    (hRun : CoreRun transition s trace t) (h : AttentionConsistent s) :
    AttentionConsistent t := by
  induction hRun with
  | nil => exact h
  | @cons start middle finish event obs rest hStep hTail ih =>
      simp only [transition] at hStep
      rcases hStep with ⟨rfl, _⟩
      exact ih (stepConsistent start event h)

theorem reachableConsistent (s : State)
    (hReachable : CoreReachable (fun state => state = initialState) transition s) :
    AttentionConsistent s := by
  rcases hReachable with ⟨start, trace, rfl, run⟩
  exact runConsistent initialState s trace run initialConsistent

theorem beforeStartRestoreAgainConsistent (bridge : SelectedUnknownBeforeStartBridge)
    (h : AttentionConsistent bridge.core) :
    AttentionConsistent (restoreSelectedUnknownBeforeStartAgain bridge).core := by
  simpa [restoreSelectedUnknownBeforeStartAgain, restoreSelectedUnknownBeforeStart,
    snapshotSelectedUnknownBeforeStartBridge, AttentionConsistent] using h

#print axioms initialConsistent
#print axioms stepConsistent
#print axioms reachableConsistent
#print axioms beforeStartRestoreConsistent
#print axioms beforeStartRestoreAgainConsistent
#print axioms restoreCandidateConsistent

/-- The old type could express an inconsistent state; this is not a reachability claim. -/
def oldInconsistent : State := { initialState with attention := true, attentionAttemptId := none }
example : ¬ AttentionConsistent oldInconsistent := by
  simp [AttentionConsistent, oldInconsistent]
