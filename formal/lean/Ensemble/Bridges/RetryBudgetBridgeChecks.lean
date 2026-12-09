import Ensemble.Flow.RetryBudget
import core.src.conductor.«transition-core».formal.InboxBudgetChecks

/-!
有限の上下比較。下部と上部 event / attempt の対応は fixture の仮定であり、runtime 接続ではない。
通知の未観測部分を補わない。未決の再分類関係には踏み込まない。
-/
namespace Ensemble.Bridges.RetryBudgetBridgeChecks
open ConductorTransitionContract.InboxBudget
open ConductorTransitionContract.InboxBudgetChecks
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

def upperReason : Reason → U.Reason
  | .budget => .budget | .size => .size | .ack => .ack

def upperGate (g : Gate) : U.Gate := ⟨g.batch, upperReason g.reason⟩

/-- 対象 batch / item に関する局所的な保持。charged / notices 等は独立の比較仮定。 -/
def view (s : State) (charged : List Nat) (notices : List U.Gate)
    (options resend retry : Bool) (selections : List Nat := []) : U.View :=
  { batch := 1
    units := if (findBatch s 1).isSome then budgetLookup s.budget 1 else 0
    charged := charged
    gates := s.gates.map upperGate
    hold := s.hold
    retained := (findBatch s 1).isSome && s.items.any (·.id == 10)
    notices := notices
    budgetOptions := options
    resendPermitted := resend
    selectionsUsed := selections
    ackRetryRequested := retry }

/-- 復元2単位に別の抽象 attempt が対応し、20が fresh とする比較仮定。 -/
def before : U.View := view started [90, 91] [] false false false

def after (notices : List U.Gate) (options : Bool) : U.View :=
  view invoked [20, 90, 91] notices options false false

-- invoked の結果は future result から取得しない。全 result に対して gate 欠落は残る。
theorem exhaustedInvocationWithoutGate (result : U.Result) (notices : List U.Gate) (options : Bool) :
    U.ExhaustionStops 3 before (.invoked 20 result) (after notices options) = false := by
  cases result <;> cases options <;> rfl

#print axioms exhaustedInvocationWithoutGate

/--
TS の committed result を上部の保存確定 / 再取込防止を含む event に写す場合の有限差。
その対応の根拠や入力順の runtime 到達性はこの定理では仮定も証明もしない。
-/
theorem discardCommittedWhileAckPending (notices : List U.Gate) (retry : Bool) :
    U.ResolutionIsolation (view pendingAck [90, 91, 20] notices false false retry)
      (.discardCommitted 1) (view pendingCommitted [90, 91, 20] notices false false retry) = false := by
  cases retry <;> rfl

#print axioms discardCommittedWhileAckPending

-- 対応仮定つきの通常計上 / pre-call と局所 size の例。
#guard U.ConservativeCharge before (.invoked 20 .unknown) (after [] false)
#guard U.IndependentStops 3 before (.invoked 20 .unknown) (after [] false)
#guard U.ExcludeKnownPreCall before (.preTransient 20)
  (view (step limit started (.preTransient 20)).1 [90, 91] [] false false false)

def beforeSize := (step limit fresh (.select 1 [10])).1
def afterSize := (step limit beforeSize (.sizeResult 1 false)).1
#guard U.IndependentStops 3 (view beforeSize [] [] false false false) .sizeExceeded
  (view afterSize [] [⟨1, .size⟩] false false false)

-- 保存 action / 通知 action を上部の要求 / 発出に写すという限定的な仮定。
#guard U.ResolutionIsolation (view ackState [90] [] false false true) .ackFailed
  (view (step limit ackState (.ackResult 1 false)).1 [90] [⟨1, .ack⟩] false false true)
#guard U.ResolutionIsolation (view ackState [90] [] false false true) (.ackCommitted 1)
  (view (step limit ackState (.ackResult 1 true)).1 [90] [] false false false)

-- 選択 ID は下部に存在しない。ここでは selection ledger を仮定した例であり接続証明ではない。
#guard U.ExplicitResend (view unknown [90, 91, 20] [] false true false) (.resend 1 900)
  (view (step limit unknown (.start 1 21 .explicit)).1 [90, 91, 20] [] false true false [900])

end Ensemble.Bridges.RetryBudgetBridgeChecks
