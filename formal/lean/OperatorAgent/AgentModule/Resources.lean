import External.Runtime.AgentSession
import External.Runtime.AgentBoundary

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

/-- 同じ資源・当該callに対する供給側の既存利用宣言。trueの意味は従来のAgentUse条件で、
設定タグからその充足を導かない。falseも保持し、発行禁止や復旧政策にはしない。 -/
structure CallSupply where
  resources : Resources
  call : Nat
  use : External.Runtime.AgentBoundary.AgentUse
  deriving DecidableEq, BEq, Repr

/-- 資源・callが一致し、そのcallの既存persistentSession条件が供給されるという前提。
valid全体、物理fsync/crash耐久/I/O成功は要求しない。 -/
def CallSupply.PersistentAt (supply : CallSupply) (resources : Resources) (call : Nat) : Prop :=
  supply.resources = resources ∧ supply.call = call ∧ supply.use.persistentSession = true

/-- 内部照合と方式選択に加え、供給側の既存条件も必要。供給falseをtrueへ上書きしない。 -/
def CallSupply.persistentFlag (supply : CallSupply) (resources : Resources) (call : Nat) : Bool :=
  decide (supply.resources = resources) && decide (supply.call = call) &&
    decide (resources.recording = .persistent) && supply.use.persistentSession

/-- flagがtrueになるには、その資源/当該callの元の供給条件が必須である。 -/
theorem CallSupply.persistentFlag_requires_supply {supply : CallSupply} {resources : Resources} {call : Nat}
    (flag : supply.persistentFlag resources call = true) : supply.PersistentAt resources call := by
  simp only [persistentFlag, Bool.and_eq_true, decide_eq_true_eq] at flag
  exact ⟨flag.1.1.1, flag.1.1.2, flag.2⟩

end OperatorAgent.AgentModule
