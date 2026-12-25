import «core».src.conductor.«transition-core».ContractChecks

/-! # 中断時 budget の下層局所有限例

人工入力の検査であり、runtime 到達性や下層の一般保証ではない。
旧 namespace は公開名の互換のため維持する。
-/
namespace Bridges.DispatchRecoveryBudgetChecks

open ConductorTransitionContract
open ConductorTransitionContractChecks

/-- 指定された下層 batch key の現在の計上単位。 -/
def chargedUnits (state : ConductorState Nat fixtureAssumption)
    (batch : InboxBudget.BatchKey Nat) : Nat :=
  InboxBudget.budgetLookup state.inbox.budget batch

/- count 4 を注入した人工状態では、１単位訂正後も閾値 3 なので対象 gate を保つ。
   この注入状態が runtime で到達することを意味しない。 -/
private def aboveHeld := { interruptHeld.state with inbox := { interruptHeld.state.inbox with
  budget := InboxBudget.budgetSet interruptHeld.state.inbox.budget 1 4
  gates := interruptHeld.state.inbox.gates ++ [(⟨4, .ack⟩ : InboxBudget.Gate Nat)] } }
private def aboveCorrected := stepConductor aboveHeld (.interruptConfirmed 1 20 1 90)
#guard chargedUnits aboveHeld 1 == 4 && chargedUnits aboveCorrected.state 1 == 3
#guard aboveCorrected.state.inbox.gates.contains ⟨1, .budget⟩
#guard aboveCorrected.state.inbox.gates.contains ⟨2, .size⟩
#guard aboveCorrected.state.inbox.gates.contains ⟨4, .ack⟩
#guard chargedUnits aboveCorrected.state 3 == chargedUnits aboveHeld 3
#guard !aboveCorrected.state.hold.enabled
#guard aboveCorrected.inboxEffects.map (·.kind) == ["interrupted", "persistAck"]

/- 閾値跨ぎの訂正は予算停止だけを解除し、同対象 recovery と他の停止を保つ。
   ここは条件を切り分けるための注入状態であり、runtime 到達性を示さない。 -/
private def bothHeld := { interruptHeld.state with inbox := { interruptHeld.state.inbox with
  gates := interruptHeld.state.inbox.gates ++
    [(⟨1, .recovery⟩ : InboxBudget.Gate Nat), (⟨4, .ack⟩ : InboxBudget.Gate Nat)] } }
private def bothConfirmed := stepConductor bothHeld (.interruptConfirmed 1 20 1 90)
#guard chargedUnits bothConfirmed.state 1 == 2
#guard !(bothConfirmed.state.inbox.gates.contains ⟨1, .budget⟩)
#guard bothConfirmed.state.inbox.gates.contains ⟨1, .recovery⟩
#guard bothConfirmed.state.inbox.gates.contains ⟨2, .size⟩
#guard bothConfirmed.state.inbox.gates.contains ⟨4, .ack⟩
#guard !bothConfirmed.state.hold.enabled && bothConfirmed.state.pendingCancel.isNone
#guard bothConfirmed.inboxEffects.any (fun e => e.kind == "correctRetryExhausted")

end Bridges.DispatchRecoveryBudgetChecks
