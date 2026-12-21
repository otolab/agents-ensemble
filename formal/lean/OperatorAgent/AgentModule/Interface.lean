import OperatorAgent.Harness.Vocabulary

/-! # AgentModule の独立外形：局所安全性

要求受付・保持、呼出し準備とモデル内実発行、意図適合と対象保持の対象部分。
入力ごとの公開追跡は要請せず、観測は契約上区別する論理事象として残す。
会話の根拠付き提示はPresentationInterfaceに分け、席向けの全件照会APIとはしない。
開始／resumeの操作責任・利用可能性の案（inq-4）は未採用で、公開RPCは置かない。
内部 Flow、Queue.Input、Queue.State は参照しない。
-/
namespace OperatorAgent.AgentModule

open OperatorAgent.Harness
open OperatorAgent.Harness.Queue (Ref Request Batch)

/-- 受付ごとの元意図。値の意味と評価規則は外形のパラメータで与える。 -/
structure Intent where
  ref : Ref
  value : Nat
  deriving DecidableEq, Repr

/-- 具体化・確認した元意図、評価状況、対象。状況の値は時刻そのものではない。 -/
structure Checked where
  intent : Intent
  situation : Nat
  target : Ref
  deriving DecidableEq, Repr

/-- 固定した意図解釈と、各意図受付に対応する評価状況。
実運用の意図・状況への忠実性は、この関数に名前を付けるだけでは示せない。 -/
structure Interpretation where
  meaning : Nat → Nat → Ref → Prop
  evaluation : Intent → Nat

/-- 独立した境界観測。内部のチェック待ち・予定列・試行表の構造は含めない。
held 等は論理的な対応であり、全件を照会できる API の要求ではない。 -/
structure View where
  held : Request → Prop
  prepared : Ref → Prop
  included : Ref → Request → Prop
  handed : Ref → Prop
  pending : Ref → Prop
  previous : Previous
  stopped : Prop
  executed : Ref → Prop
  controls : Ref → Option Checked

/-- 要求と実行の境界で区別する観測。空の観測は内部遷移を隠す。
prepared は作用出力の相関で、実発行・引渡しとは異なる。 -/
structure Observation where
  accepted : Option Request := none
  prepared : List (Ref × Batch) := []
  executed : Option Ref := none
  controlled : Option (Ref × Checked) := none
  returned : Option (Ref × SendResult) := none

/-- 一遷移の局所的な約束。結論全体を環境へ仮定するための型ではない。 -/
structure LocalGuarantees (rules : Interpretation) (before : View)
    (event : Observation) (after : View) : Prop where
  accepted : ∀ r, event.accepted = some r → after.held r
  retained : ∀ r, before.held r → after.held r ∨
    ∃ call, after.included call r ∧ after.handed call
  serialOutput : ∀ call batch, (call, batch) ∈ event.prepared →
    before.previous ≠ .failed ∧ ¬ before.stopped ∧ ∀ old, ¬ before.pending old
  outputMembers : ∀ call batch, (call, batch) ∈ event.prepared →
    ∀ r ∈ batch, before.held r ∧ after.included call r
  outputPending : ∀ call batch, (call, batch) ∈ event.prepared → after.pending call
  outputCount : event.prepared.length ≤ 1
  executionKnown : ∀ call, event.executed = some call →
    before.prepared call ∧ ¬ before.executed call ∧ after.executed call
  executionPending : ∀ call, event.executed = some call → before.pending call
  unknown : ∀ call, event.returned = some (call, .unknown) →
    before.pending call ∧ ¬ after.pending call ∧ after.previous = .failed
  controlMatches : ∀ attempt checked, event.controlled = some (attempt, checked) →
    checked.situation = rules.evaluation checked.intent ∧
    rules.meaning checked.intent.value checked.situation checked.target ∧
    before.pending checked.target ∧ after.controls attempt = some checked
  targetRetained : ∀ attempt checked, before.controls attempt = some checked →
    after.controls attempt = some checked

/-- Flowと独立した局所外形。会話提示責務は別に書き、全項目公開APIとはしない。 -/
structure Interface where
  State : Type
  view : State → View
  initial : State → Prop
  step : State → Observation → State → Prop

/-- 未終結の非重複と failed 時の未終結不在。出力一遷移の条件だけとは区別する。 -/
def Invariant (v : View) : Prop :=
  (∀ a b, v.pending a → v.pending b → a = b) ∧
  (v.previous = .failed → ∀ call, ¬ v.pending call)

/-- この段階の対象部分の充足。未採用の公開約束を含む全面充足ではない。 -/
def Satisfies (i : Interface) (rules : Interpretation) : Prop :=
  (∀ s, Invariant (i.view s)) ∧
  ∀ {s event t}, i.step s event t → LocalGuarantees rules (i.view s) event (i.view t)

end OperatorAgent.AgentModule
