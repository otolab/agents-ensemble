import Ensemble.Bridges.ConductorInboxFlow
import «core».src.conductor.«transition-core».ContractChecks

/-! 正規 step と Flow 射影を接続する有限検査。実行時到達性や全域同値は主張しない。 -/
namespace Ensemble.Bridges.ConductorInboxFlowChecks

open Ensemble.Vocabulary
open ConductorTransitionContract
open ConductorTransitionContractChecks
open Ensemble.Bridges.ConductorInboxFlow

/-- この fixture の種類対応は外部から与える。 -/
def fixtureKind (id : Nat) : Option ItemKind :=
  if id == 11 then some .worker else none

/-- selection 後の preflight 結果を外部から入力する、正規 step の縦経路。 -/
def selectedStep := stepWithFlowObservation fixtureKind verticalCommitted
  (.inboxEvent (.select 21 [11]) false none none)

def startWhileWaiting := stepWithFlowObservation fixtureKind selectedStep.1.state
  (.inboxEvent (.start 21 31 .initial) false none none)

def preflightStep := stepWithFlowObservation fixtureKind selectedStep.1.state
  (.inboxEvent (.sizeResult 21 true) false none none)

def failedPreflightStep := stepWithFlowObservation fixtureKind selectedStep.1.state
  (.inboxEvent (.sizeResult 21 false) false none none)

def startAfterFailure := stepWithFlowObservation fixtureKind failedPreflightStep.1.state
  (.inboxEvent (.start 21 31 .initial) false none none)

def startedLeaseStep := stepWithFlowObservation fixtureKind preflightStep.1.state
  (.inboxEvent (.start 21 31 .initial) false none none)

def invokedStep := stepWithFlowObservation fixtureKind startedLeaseStep.1.state
  (.inboxEvent (.invoked 31) false none none)

def unknownStep := stepWithFlowObservation fixtureKind invokedStep.1.state
  (.inboxEvent (.result 31 .unknown) false none none)

def invokedTransition := invokedStep.1

def unknownTransition := unknownStep.1

def earlyUnknownTransition := stepConductor verticalLeased
  (.inboxEvent (.result 31 .unknown) false none none)

def staleTransition := stepConductor verticalLeased
  (.inboxEvent (.invoked 32) false none none)

#guard selectedStep.2.isNone
#guard startWhileWaiting.1.state.lease.isNone
#guard startWhileWaiting.1.state.observedInboxHistory.isEmpty
#guard preflightStep.2.isNone
#guard failedPreflightStep.1.state.inboxBlocked
#guard startAfterFailure.1.state.lease.isNone
#guard startAfterFailure.1.state.observedInboxHistory.isEmpty
#guard startAfterFailure.2.isNone
#guard startedLeaseStep.2.isNone
#guard invokedStep.2 == some (.batchSendStarted 21 [⟨11, .worker⟩] 31, [.dispatched 11 31])
#guard unknownStep.2 == some (.batchSendResult 21 31 .unknown, [])
#guard projectInitialStarted fixtureKind invokedTransition ==
  some (.batchSendStarted 21 [⟨11, .worker⟩] 31, [.dispatched 11 31])
#guard (projectInitialStarted (fun _ => none) invokedTransition).isNone
#guard (projectInitialStarted fixtureKind staleTransition).isNone
#guard projectInitialResult fixtureKind invokedTransition.state unknownTransition ==
  some (.batchSendResult 21 31 .unknown)
#guard (projectInitialResult (fun _ => none) invokedTransition.state unknownTransition).isNone
#guard (projectInitialResult fixtureKind verticalLeased earlyUnknownTransition).isNone
#guard (stepWithFlowObservation fixtureKind recoveryLeased
  (.inboxEvent (.invoked 41) false none none)).2.isNone
#guard (stepWithFlowObservation fixtureKind recoveryInvoked
  (.inboxEvent (.result 41 .unknown) false none none)).2.isNone
#guard (stepWithFlowObservation fixtureKind resendLeased
  (.inboxEvent (.invoked 51) false none none)).2.isNone

/-- 指定された種類対応の有限 trace について、開始・結果の観測が正規 step から得られる。 -/
theorem initialInboxStartedAndResult :
    invokedStep.2 =
        some (.batchSendStarted 21 [⟨11, .worker⟩] 31, [.dispatched 11 31]) ∧
      unknownStep.2 = some (.batchSendResult 21 31 .unknown, []) := by decide

/-- 有限例の Flow state。正規 state からこの対応が一般に得られると仮定しない。 -/
def fixtureFlowBefore : Ensemble.Flow.State :=
  { lease := none, available := true, attention := false, dispatchHold := false,
    conversationHold := false, reportHold := false, held := fun _ => False,
    pendingReconnects := 0, retry := .none, frozen := fun _ => False,
    items := fun id => if id == 11 then some ⟨.worker, .pending⟩ else none,
    lastAttempt := fun _ => none, completed := fun _ => False, now := 0 }

/-- 明示した Flow state に対し、正規 invocation 射影が Flow の開始 relation に入る。 -/
theorem fixtureInitialFlowStep :
    ∃ event observations,
      (stepWithFlowObservation fixtureKind startedLeaseStep.1.state
        (.inboxEvent (.invoked 31) false none none)).2 = some (event, observations) ∧
      Ensemble.Flow.BatchRecoveryStep fixtureFlowBefore event observations
        (Ensemble.Flow.batchSendStartedState fixtureFlowBefore 21 [⟨11, .worker⟩] 31) := by
  apply projectedInitialStartCorresponds fixtureKind startedLeaseStep.1.state 31 21
    [⟨11, .worker⟩] fixtureFlowBefore
  · decide
  · simp [Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique, fixtureFlowBefore]
  · rfl
  · simp [Ensemble.Shared.BatchLedger.ValidBatchMembers]
  · simp [Ensemble.Shared.BatchLedger.BatchAttemptRecorded, fixtureFlowBefore]
  · simp [Ensemble.Flow.BatchAttemptFreshInFlowState, fixtureFlowBefore]
  · intro member hMember
    simp at hMember
    subst member
    rfl

/-- 開始後の fixture state と、同じ ID・kind・attempt の上部 record。 -/
def fixtureFlowAfterStart :=
  Ensemble.Flow.batchSendStartedState fixtureFlowBefore 21 [⟨11, .worker⟩] 31

def fixtureFlowRecord : BatchRecord :=
  ⟨21, [⟨11, .worker⟩], [⟨31, .initialSend, none⟩]⟩

/-- 明示した Flow state 上の結果 relation。一般的な state 対応は仮定していない。 -/
theorem fixtureInitialFlowResult :
    ∃ event observations,
      (stepWithFlowObservation fixtureKind invokedStep.1.state
        (.inboxEvent (.result 31 .unknown) false none none)).2 = some (event, observations) ∧
      Ensemble.Flow.BatchRecoveryStep fixtureFlowAfterStart event observations
        (Ensemble.Flow.batchSendResultState fixtureFlowAfterStart 21 fixtureFlowRecord 31 .unknown) := by
  apply projectedInitialResultCorresponds fixtureKind invokedStep.1.state 31 21
    .unknown .unknown fixtureFlowAfterStart fixtureFlowRecord
  · decide
  · apply Ensemble.Shared.BatchLedger.setBatchRecord_preserves_unique
    · simp [Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique, fixtureFlowBefore]
    · simp [Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique]
  · simp [fixtureFlowAfterStart, Ensemble.Flow.batchSendStartedState,
      Ensemble.Shared.BatchLedger.setBatchRecord, fixtureFlowRecord]
  · rfl
  · simp [Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique, fixtureFlowRecord]
  · exact ⟨[], .initialSend, rfl⟩
  · intro member hMember
    simp [fixtureFlowRecord] at hMember
    subst member
    simp [fixtureFlowAfterStart, Ensemble.Flow.batchSendStartedState,
      Ensemble.Shared.BatchLedger.setBatchMemberAttempts]
  · intro member hMember
    simp [fixtureFlowRecord] at hMember
    subst member
    simp [fixtureFlowAfterStart, Ensemble.Flow.batchSendStartedState,
      Ensemble.Flow.dispatchBatchItems, fixtureFlowBefore]
  · simp [fixtureFlowAfterStart, Ensemble.Flow.batchSendStartedState, fixtureFlowBefore]

#print axioms initialInboxStartedAndResult
#print axioms fixtureInitialFlowStep
#print axioms fixtureInitialFlowResult

end Ensemble.Bridges.ConductorInboxFlowChecks
