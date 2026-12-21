import «operator-agent».formal.RuntimeComposition

/-! # 具体合成 step の局所定理

任意の合成状態における hold(true) の性質。実装との一般的な適合は示さない。 -/

namespace Bridges.FairExecution
open Bridges.Composition

/- Composition 上の hold(true) は、既に有効なら同じ具体状態を保つ。 -/
theorem hold_true_noop (s : System) (active : s.conductor.hold.active = true) :
    step s (.conductorHold true) = s := by
  cases s with
  | mk conductor operator conductorReconnect operatorReconnect operatorSend operatorInbox
      conductorSend conductorInbox conductorError autonomousTurns maxTurns nextAutonomousTurns
      operatorRetryExit operatorInputEnded operatorStopRequested operatorPreparing operatorReservation
      operatorNextReservationId operatorCanInspectRecovery operatorCommitLease
      operatorCommitInputEndedAtStart operatorCommitApplied operatorCommitConfig =>
    cases conductor with
    | mk hold queue batchState lifecycle =>
      cases hold with
      | mk wasActive held =>
        simp_all [step, Bridges.ConductorQueue.setHold, ConductorTransitionContract.setHold]

end Bridges.FairExecution
