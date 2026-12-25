import OperatorAgent.Harness.Vocabulary

/-! # 同じAgentModuleの会話提示に関する独立外形

稼働中sliceで、入力別の結果・call照会ではなくAgent発言とHarness状況を根拠付きで示す責務。
未生成・物理接続断での提示可能性を約束するものではない。
局所Interfaceの受付occurrence等は論理的な識別として残し、公開追跡APIへ昇格させない。
開始／resumeの操作責任と利用可能性の案（inq-4）はここでは採用しない。
-/
namespace OperatorAgent.AgentModule.Presentation

/-- Agentが提供した応答内容の抽象値。内部のstop分類や入力別の結果型は公開しない。 -/
abbrev Reply := Nat

/-- このsliceで根拠を区別するHarness状況。利用可能性全体や回復政策ではない。 -/
inductive Activity where
  | processing | promptRejected | issuanceBlocked
  deriving DecidableEq, Repr

/-- Agentの発言とHarness由来の状況を混同しない外向き提示。内部IDを含めない。 -/
inductive Output where
  | agent (reply : Reply)
  | harness (activity : Activity)
  deriving DecidableEq, Repr

/-- 契約の根拠となる論理事実。全項目を照会する公開APIではない。 -/
structure View where
  received : Reply → Prop
  agentOrigin : Reply → Prop
  activity : Activity → Prop

/-- 示した発言・状況に当該会話の根拠がある。入力との一対一対応は要求しない。 -/
structure Guarantees (before : View) (event : Option Output) : Prop where
  agent : ∀ reply, event = some (.agent reply) → before.agentOrigin reply
  harness : ∀ activity, event = some (.harness activity) → before.activity activity

/-- 会話提示責務だけの外形。局所受付・制御の外形を置き換える第二のAgentではない。 -/
structure Interface where
  State : Type
  view : State → View
  step : State → Option Output → State → Prop

/-- 真正性に加え、実応答を受け取った状態で提示不能な常時沈黙関係を排除する。
遷移の可能性であって必実行・全call必応答・配送必達ではない。非空の受取例は別に示す。 -/
def Satisfies (i : Interface) : Prop :=
  (∀ {s event t}, i.step s event t → Guarantees (i.view s) event) ∧
  ∀ s reply, (i.view s).received reply → ∃ t, i.step s (some (.agent reply)) t

end OperatorAgent.AgentModule.Presentation
