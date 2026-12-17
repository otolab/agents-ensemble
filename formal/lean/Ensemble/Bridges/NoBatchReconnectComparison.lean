import Ensemble.DispatchRecovery.Interface
import «core».src.conductor.«transition-core».ContractChecks

/-!
# no-batch reconnect の有限比較（修正前）

下部の一回の通常 send 失敗と明示 reconnect 成功だけを比較する。bootstrap と上部 budget は
外側が与える値で、実 bootstrap 保存や runtime 到達性を主張しない。sendCount はこの例の
send attempt 数、観測は当該一段の reconnectResult から写す。上部・下部全体の射影ではない。
-/
namespace Ensemble.Bridges.NoBatchReconnectComparison

open ConductorTransitionContract ConductorTransitionContractChecks
open Ensemble.Flow.DispatchRecovery

private def failure := failed
private def reconnect := stepConductor failure.state (.reconnectRequested 8)
private def connected := stepConductor reconnect.state (.reconnectResult 8 true)

/-- この有限例に限り、下部の一段の接続結果を no-batch 観測へ写す。 -/
private def projectObservation : ConductorObservation Nat fixtureAssumption → Option NoBatchObservation
  | .reconnectResult op true => some (.reconnectSucceededNoBatch op)
  | .reconnectResult op false => some (.reconnectFailedNoBatch op)
  | _ => none

/-- 外側の bootstrap と空 budget/gates はこの例の前提。attention だけを confirmation に写す。 -/
private def project (s : ConductorState Nat fixtureAssumption)
    (obs : List (ConductorObservation Nat fixtureAssumption)) : NoBatchBootstrapView :=
  { bootstrap := .incomplete
    confirmationPending := s.attentionAttempt.isSome
    budget := []
    hold := s.hold.enabled
    gates := []
    sendCount := s.history.attempts.length
    observations := obs.filterMap projectObservation }

private def before := project reconnect.state []
private def after := project connected.state connected.observations

#guard failure.state.agentStatus == .failed && failure.state.attentionAttempt == some 7
#guard reconnect.state.lease.isSome && connected.state.lease.isNone
#guard connected.state.agentStatus == .unknown && connected.state.attentionAttempt == some 7
#guard reconnect.state.inbox.gates.isEmpty && connected.state.inbox.gates.isEmpty
#guard reconnect.state.inbox.budget == connected.state.inbox.budget
#guard before.bootstrap == after.bootstrap && before.budget == after.budget && before.hold == after.hold
#guard before.gates == after.gates && before.sendCount == after.sendCount
#guard before.observations == [] && after.observations == [.reconnectSucceededNoBatch 8]
#guard before.confirmationPending && after.confirmationPending

/-- 同じ観測とその他の欄で confirmation だけを除けば上部の有限条件を満たす。 -/
theorem onlyAttentionMismatch :
    NoBatchReconnect before { after with confirmationPending := false } 8 true := by
  change NoBatchReconnect
    ⟨.incomplete, true, [], false, [], 1, []⟩
    ⟨.incomplete, false, [], false, [], 1, [.reconnectSucceededNoBatch 8]⟩ 8 true
  simp [NoBatchReconnect, NoBatchObservationEvidence]

/-- 観測と不変条件は成立しても、残った attention が成功条件を破る。 -/
theorem historicalMismatch : ¬ NoBatchReconnect before after 8 true := by
  intro h
  have pending := (h.2.2.2.2.2.2.2.1 rfl).1
  contradiction

#print axioms onlyAttentionMismatch
#print axioms historicalMismatch
end Ensemble.Bridges.NoBatchReconnectComparison
