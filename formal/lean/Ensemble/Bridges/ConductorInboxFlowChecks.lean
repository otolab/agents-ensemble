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

/-- 指定された種類対応の有限 trace について、開始・結果の観測が正規 step から得られる。 -/
theorem initialInboxStartedAndResult :
    invokedStep.2 =
        some (.batchSendStarted 21 [⟨11, .worker⟩] 31, [.dispatched 11 31]) ∧
      unknownStep.2 = some (.batchSendResult 21 31 .unknown, []) := by decide

#print axioms initialInboxStartedAndResult

end Ensemble.Bridges.ConductorInboxFlowChecks
