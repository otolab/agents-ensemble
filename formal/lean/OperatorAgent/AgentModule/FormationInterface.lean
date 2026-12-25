import OperatorAgent.AgentModule.Resources
import OperatorAgent.AgentModule.Interface
import OperatorAgent.AgentModule.PresentationInterface

/-! # Moduleの成立条件と成立後の資源対応の独立外形

成立関係は実createの公開RPCではない。確認・実発行・記録・提示で同じ資源を使う。
参照は論理識別であり、利用者向けの入力別追跡機能ではない。
-/
namespace OperatorAgent.AgentModule.Formation

open OperatorAgent.Harness

/-- 新規の会話として要求する資源・内部previous。成功を初期値に固定しない。 -/
structure Conditions where
  resources : Resources
  previous : Previous

/-- このsliceの資源選択条件。物理永続性や実生成成功の保証ではない。 -/
def Conditions.admissible (c : Conditions) : Prop := c.resources.recording = .persistent

/-- 成立・確認と実利用の論理射影。確認履歴と実Agentの理想状態を同一視しない。 -/
structure View where
  resources : Resources
  newConversation : Prop
  confirmed : Prop
  invocation : Resources → Prop
  receipt : Resources → Prop
  offered : Nat → Resources → Prop
  presentation : Presentation.View

/-- 成立後も資源対応を保ち、確認済みの同じ会話に由来する発言だけを示す。 -/
structure Guarantees (before : View) (event : Option Presentation.Output) (after : View) : Prop where
  resources : after.resources = before.resources
  confirmed : before.confirmed → after.confirmed
  invocation : ∀ used, after.invocation used → used = after.resources
  receipt : ∀ used, after.receipt used → used = after.resources
  presented : ∀ reply, event = some (.agent reply) →
    before.confirmed ∧ before.offered reply before.resources ∧ before.presentation.agentOrigin reply

/-- 子のRuntimeを含まない、成立と維持の外形。残る利用義務・再開の全面契約ではない。 -/
structure Interface where
  State : Type
  view : State → View
  start : Conditions → State → Prop
  step : State → Option Presentation.Output → State → Prop

/-- この外形上の有限経路。新規成立と任意復元を区別する。 -/
inductive Path (i : Interface) : i.State → i.State → Prop where
  | nil (s) : Path i s s
  | cons {s u t event} : i.step s event u → Path i u t → Path i s t

/-- 新規成立の条件と、そこから到達する各遷移の保証を対にする。 -/
def Satisfies (i : Interface) : Prop :=
  (∀ c s, i.start c s → c.admissible ∧ (i.view s).resources = c.resources ∧ (i.view s).newConversation) ∧
  ∀ c first s event t, i.start c first → Path i first s → i.step s event t →
    Guarantees (i.view s) event (i.view t)

end OperatorAgent.AgentModule.Formation
