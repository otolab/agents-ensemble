import OperatorAgent.AgentModule.Resources
import OperatorAgent.AgentModule.PresentationInterface

/-! # 既知記録を保つ限定再開の独立外形

新RPC・call検索・履歴からのReceipt復元ではない。同じ会話を介在変更なく
開き直せる理想条件下の保持だけを扱い、終結の再発見や配送を約束しない。
-/
namespace OperatorAgent.AgentModule.Resumption

open External.Runtime External.Runtime.AgentBoundary

/-- 再開で保つ選択・確定列・既受領記録。receivedは論理述語で公開照会APIではない。 -/
structure View where
  resources : Resources
  selection : AgentSession.Selection
  messages : List Nat
  summaries : List Nat
  received : PromptAttempt → Prop
  outputs : List Presentation.Output

/-- 同じ会話の既知記録を保存する。idleを旧callの決着根拠にはしない。 -/
structure Guarantees (before after : View) : Prop where
  resources : after.resources = before.resources
  selection : after.selection = before.selection
  messages : after.messages = before.messages
  summaries : after.summaries = before.summaries
  received : ∀ prompt, after.received prompt ↔ before.received prompt
  outputs : after.outputs = before.outputs

/-- 具体Flowから独立した理想再開と読取りの対象外形。 -/
structure Interface where
  State : Type
  view : State → View
  resume : State → State → Prop
  read : State → AgentSession.Selection → Bool → Option (List Nat)

/-- 理想再開での保持と、同じ選択を完全に読める条件下の新しい読取り。 -/
structure Satisfies (i : Interface) : Prop where
  keeps : ∀ {s t}, i.resume s t → Guarantees (i.view s) (i.view t)
  reads : ∀ {s t}, i.resume s t →
    i.read t (i.view s).selection true = some (i.view s).messages

end OperatorAgent.AgentModule.Resumption
