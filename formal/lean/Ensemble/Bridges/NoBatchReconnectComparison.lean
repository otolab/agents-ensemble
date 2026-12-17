import Ensemble.DispatchRecovery.Interface
import «core».src.conductor.«transition-core».ContractChecks

/-!
# no-batch reconnect の有限比較

修正前の実行結果は commit 690754bb で検査した有限観測として残す。旧状態機械の再実装ではない。
修正後は同じ通常 send 7 の失敗から reconnect 8 成功までを下部遷移で再実行する。
bootstrap と上部 budget は外側が与える値で、実 bootstrap 保存や runtime 到達性を主張しない。
sendCount はこの例の send attempt 数。上部・下部全体の射影ではない。
-/
namespace Ensemble.Bridges.NoBatchReconnectComparison

open ConductorTransitionContract ConductorTransitionContractChecks
open Ensemble.Flow.DispatchRecovery

/-- 修正前に下部を実行した結果。attention の存在を confirmationPending に写した。 -/
private def historicalBefore : NoBatchBootstrapView :=
  ⟨.incomplete, true, [], false, [], 1, []⟩
/-- 修正前の下部 reconnectResult 8 true を上部の no-batch 観測に写した。 -/
private def historicalAfter : NoBatchBootstrapView :=
  ⟨.incomplete, true, [], false, [], 1, [.reconnectSucceededNoBatch 8]⟩

/-- 同じ観測とその他の欄で confirmation だけを除けば上部の有限条件を満たす。 -/
theorem onlyAttentionMismatch :
    NoBatchReconnect historicalBefore { historicalAfter with confirmationPending := false } 8 true := by
  simp [NoBatchReconnect, NoBatchObservationEvidence, historicalBefore, historicalAfter]

/-- 観測と不変条件は成立しても、修正前の attention が成功条件を破る。 -/
theorem historicalMismatch : ¬ NoBatchReconnect historicalBefore historicalAfter 8 true := by
  intro h
  have pending := (h.2.2.2.2.2.2.2.1 rfl).1
  contradiction

/-- この有限例に限り、下部の一段の接続結果を no-batch 観測へ写す。 -/
private def projectObservation : ConductorObservation Nat fixtureAssumption → Option NoBatchObservation
  | .reconnectResult op true => some (.reconnectSucceededNoBatch op)
  | .reconnectResult op false => some (.reconnectFailedNoBatch op)
  | _ => none

/-- attention のない下部からは confirmationPending=false。batch stop は別に検査する。 -/
private def project (s : ConductorState Nat fixtureAssumption)
    (obs : List (ConductorObservation Nat fixtureAssumption)) : NoBatchBootstrapView :=
  { bootstrap := .incomplete
    confirmationPending := false
    budget := []
    hold := s.hold.enabled
    gates := []
    sendCount := s.history.attempts.length
    observations := obs.filterMap projectObservation }

private def before := project reconnectStart.state []
private def after := project reconnectSuccess.state reconnectSuccess.observations
#guard failed.state.agentStatus == .failed && failed.state.stops.isEmpty
#guard reconnectStart.state.lease.isSome && reconnectSuccess.state.lease.isNone
#guard reconnectSuccess.state.agentStatus == .unknown && reconnectSuccess.state.stops.isEmpty
#guard reconnectStart.state.inbox.gates.isEmpty && reconnectSuccess.state.inbox.gates.isEmpty
#guard reconnectStart.state.inbox.budget == reconnectSuccess.state.inbox.budget
#guard before.bootstrap == after.bootstrap && before.budget == after.budget && before.hold == after.hold
#guard before.gates == after.gates && before.sendCount == after.sendCount
#guard before.observations == [] && after.observations == [.reconnectSucceededNoBatch 8]

/-- 同じ修正後有限列は上部の no-batch reconnect 規則に一致する。 -/
theorem fixedComparison : NoBatchReconnect before after 8 true := by
  change NoBatchReconnect
    ⟨.incomplete, false, [], false, [], 1, []⟩
    ⟨.incomplete, false, [], false, [], 1, [.reconnectSucceededNoBatch 8]⟩ 8 true
  simp [NoBatchReconnect, NoBatchObservationEvidence]

/- confirmationPending=false だけでなく、failed から unknown へ変わり、他 gate がないときに
   実際に新しい send action を開始する。provider の受領・成功は示さない。 -/
#guard !(canDispatch failed.state)
#guard canDispatch reconnectSuccess.state
#guard sentAttempts (stepConductor reconnectSuccess.state (.sendRequested 10 (fixturePayload 5))).actions == [10]

#print axioms onlyAttentionMismatch
#print axioms historicalMismatch
#print axioms fixedComparison
end Ensemble.Bridges.NoBatchReconnectComparison
