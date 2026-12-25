import Ensemble.RetryBudget.Interface
import core.formal.conductor.«transition-core».InboxBudget

/-! # retry budget の限定比較用射影

下部 state と明示された比較入力から旧上部 view を作る。全遷移の接続ではない。
-/
namespace Bridges.RetryBudgetBridgeChecks
open ConductorTransitionContract.InboxBudget
namespace U
abbrev Reason := Ensemble.Flow.RetryBudget.Reason
abbrev Gate := Ensemble.Flow.RetryBudget.Gate
abbrev View := Ensemble.Flow.RetryBudget.View
abbrev Result := Ensemble.Flow.RetryBudget.Result
abbrev ExhaustionStops := Ensemble.Flow.RetryBudget.ExhaustionStops
abbrev ConservativeCharge := Ensemble.Flow.RetryBudget.ConservativeCharge
abbrev IndependentStops := Ensemble.Flow.RetryBudget.IndependentStops
abbrev ExcludeKnownPreCall := Ensemble.Flow.RetryBudget.ExcludeKnownPreCall
abbrev ResolutionIsolation := Ensemble.Flow.RetryBudget.ResolutionIsolation
abbrev ExplicitResend := Ensemble.Flow.RetryBudget.ExplicitResend
end U

/-- 旧 RetryBudget は recoveryExclusive を表さない。budget と誤認せず未射影とする。 -/
def upperReason : Reason → Option U.Reason
  | .budget => some .budget | .size => some .size | .ack => some .ack | .recovery => none

def upperGate (g : Gate) : Option U.Gate := (upperReason g.reason).map fun reason => ⟨g.batch.id, reason⟩

/-- 旧語彙に recovery がないため、その停止を含む state は比較対象外。
charged / notices 等も独立の比較仮定。 -/
def view (s : State) (charged : List Nat) (notices : List U.Gate)
    (options resend retry : Bool) (selections : List Nat := [])
    (_noRecovery : s.gates.all (fun g => g.reason != .recovery) = true := by decide) : U.View :=
  { batch := 1
    units := if (findBatch s 1).isSome then budgetLookup s.budget 1 else 0
    charged := charged
    gates := (s.gates.filter (fun g => g.batch.scope == .durable)).filterMap upperGate
    hold := s.hold
    retained := (findBatch s 1).isSome && s.items.any (·.id == 10)
    notices := notices
    budgetOptions := options
    resendPermitted := resend
    selectionsUsed := selections
    ackRetryRequested := retry }

end Bridges.RetryBudgetBridgeChecks
