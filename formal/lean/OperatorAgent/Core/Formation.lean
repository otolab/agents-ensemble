import OperatorAgent.AgentModule.Formation
import OperatorAgent.Core.Wiring

/-! # 成立した同じModuleのOperator/Assistant配置

子はCoreを参照せず、親の側で既存の実行配線へ接続する。
提示を親が観測するD1や、Agentが投稿を選ぶD2の追加ではない。
-/
namespace OperatorAgent.Core.Conversation

open OperatorAgent.AgentModule OperatorAgent.AgentModule.Connection
open OperatorAgent.Harness OperatorAgent.Harness.Queue

/-- Operator→Thread→Assistantでも同じ資源対応を使い、他方のAgentと共有Threadを変えない。 -/
theorem formation_placement (supplies : Side → Formation.Provision) (side : Side)
    {first last : Formation.State policy rules}
    (start : Formation.Start (supplies side) c first)
    (path : Formation.Path (Formation.moduleInterface policy rules (supplies side)) first last)
    (parent : State thread policy rules) (known : parent.pair.agents side = first.module.runtime) :
    Formation.Bound last ∧
    Path thread policy rules (fun side => (supplies side).records) (fun side => (supplies side).contract)
      parent (withPair parent (Connection.atAgent parent.pair side last.module.runtime)) ∧
    (Connection.atAgent parent.pair side last.module.runtime).agents side.other = parent.pair.agents side.other ∧
    (withPair parent (Connection.atAgent parent.pair side last.module.runtime)).shared = parent.shared := by
  exact ⟨Formation.path_bound path (Formation.start_bound start),
    lift_runtime side (Presentation.runtime_path (Formation.presentation_path path)) parent known,
    Connection.other_agent_unchanged parent.pair side _, rfl⟩

end OperatorAgent.Core.Conversation
