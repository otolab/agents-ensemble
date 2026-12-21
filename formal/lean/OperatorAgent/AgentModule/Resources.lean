import External.Runtime.AgentSession

/-! # Moduleが選び、同じ呼出しへ渡す資源の共有語彙

抽象handle・manager・session/branch・記録方式を区別する。物理pathや公開IDではない。
方式の選択は物理永続性、実create成功、実handleの忠実性の証明ではない。
-/
namespace OperatorAgent.AgentModule

/-- 記録可能なsessionを選ぶ設定。inMemoryと混同しない。 -/
inductive Recording where
  | persistent | inMemory
  deriving DecidableEq, BEq, Repr

/-- Agent handleとsession/branch、同じ列を扱うmanager、記録方式の選択。 -/
structure Resources where
  agent : Nat
  selection : External.Runtime.AgentSession.Selection
  manager : Nat
  recording : Recording
  deriving DecidableEq, BEq, Repr

/-- 既存の有限例用の資源選択。全Moduleの生成規則ではない。 -/
def Resources.example (selection : External.Runtime.AgentSession.Selection) : Resources :=
  ⟨0, selection, 0, .persistent⟩

end OperatorAgent.AgentModule
