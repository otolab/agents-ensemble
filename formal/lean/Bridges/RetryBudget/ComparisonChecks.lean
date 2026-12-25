import Ensemble.RetryBudget.Interface
import core.formal.conductor.«transition-core».InboxBudgetChecks
import Bridges.RetryBudget.Projection

/-!
有限の上下比較。下層と上層 event / attempt の対応は fixture の仮定であり、runtime 接続ではない。
通知の未観測部分を補わない。未決の再分類関係には踏み込まない。
-/
namespace Bridges.RetryBudgetBridgeChecks
open ConductorTransitionContract.InboxBudget
open ConductorTransitionContract.InboxBudgetChecks
/-- 復元2単位に別の抽象 attempt が対応し、20が fresh とする比較仮定。 -/
def before : U.View := view started [90, 91] [] false false false

def after (notices : List U.Gate) (options : Bool) : U.View :=
  view invoked [20, 90, 91] notices options false false

-- #1105 の旧定理は invoked 直後の gate 欠落を示した。新しい下層では同段で gate を出す。
-- 通知の本文・選択肢・受領と上層への対応は引き続き未接続である。
#guard invoked.gates == [⟨1, .budget⟩]

/--
TS の committed result を上層の保存確定 / 再取込防止を含む event に写す場合の有限差。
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

-- 保存 action / 通知 action を上層の要求 / 発出に写すという限定的な仮定。
#guard U.ResolutionIsolation (view ackState [90] [] false false true) .ackFailed
  (view (step limit ackState (.ackResult 1 false)).1 [90] [⟨1, .ack⟩] false false true)
#guard U.ResolutionIsolation (view ackState [90] [] false false true) (.ackCommitted 1)
  (view (step limit ackState (.ackResult 1 true)).1 [90] [] false false false)

-- 選択 ID は下層に存在しない。ここでは selection ledger を仮定した例であり接続証明ではない。
#guard U.ExplicitResend (view unknown [90, 91, 20] [] false true false) (.resend 1 900)
  (view (step limit unknown (.start 1 21 .explicit)).1 [90, 91, 20] [] false true false [900])

end Bridges.RetryBudgetBridgeChecks
