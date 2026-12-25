import OperatorAgent.AgentModule.Formation
import OperatorAgent.AgentModule.Peer

/-! # 成立済みの同じModuleの二配置への接続

成立・確認・提示は各Moduleのもの。親に提示を観測/投稿させるD1/D2の追加ではない。
既存親のagent操作へ実Runtime経路を投影し、他方の履歴とThreadを変えない。
-/
namespace OperatorAgent.AgentModule.Formation

open OperatorAgent.Harness OperatorAgent.Harness.Queue Connection

variable {policy : Harness.Queue.Policy} {rules : Interpretation} {p : Provision} {c : Conditions}
  {first last : State policy rules}

/-- 到達したModuleは、成立時に選んだ資源の会話を使い続ける。 -/
theorem conversation_bound (start : Start p c first)
    (path : Path (moduleInterface policy rules p) first last) :
    Bound last ∧ last.chosen = p.resources ∧ last.module.runtime.session.selection = p.resources.selection := by
  have bound := path_bound path (start_bound start)
  have chosen := path_chosen path
  obtain ⟨_, _, initial, _⟩ := start
  have firstChosen : first.chosen = p.resources := by rw [initial]; rfl
  have actual := chosen.trans firstChosen
  exact ⟨bound, actual, bound.1.trans (congrArg Resources.selection actual)⟩

/-- 二つとも同じモデルで別々に成立・維持し、別資源のReceiptは交差して使えない。 -/
theorem two_conversations (supplies : Side → Provision) (conditions : Side → Conditions)
    (first last : Side → State policy rules)
    (starts : ∀ side, Start (supplies side) (conditions side) (first side))
    (paths : ∀ side, Path (moduleInterface policy rules (supplies side)) (first side) (last side))
    (different : (supplies .left).resources ≠ (supplies .right).resources) :
    (∀ side, Bound (last side) ∧ (last side).chosen = (supplies side).resources) ∧
    (∀ call receipt, (last .left).module.runtime.receipts call = some receipt →
      (last .right).module.runtime.receipts call ≠ some receipt) := by
  constructor
  · intro side
    exact ⟨(conversation_bound (starts side) (paths side)).1,
      (conversation_bound (starts side) (paths side)).2.1⟩
  · intro call receipt known
    have left := conversation_bound (starts .left) (paths .left)
    have origin := (left.1.2.2.2 call receipt known).1.trans left.2.1
    apply foreign_receipt_impossible (starts .right) (paths .right)
    rw [origin]
    exact different

/-- Conductor↔kind付きWorkerの既存agent配線を実際に通し、他方のAgent状態を変えない。 -/
theorem peer_placement (supplies : Side → Provision) (roles : Side → Peer.Role) (side : Side)
    (start : Start (supplies side) c first)
    (path : Path (moduleInterface policy rules (supplies side)) first last)
    (parent : Connection.State Peer.Payload policy rules) (known : parent.agents side = first.module.runtime) :
    Bound last ∧
    Peer.Path policy rules roles (fun side => (supplies side).records) (fun side => (supplies side).contract)
      parent (Connection.atAgent parent side last.module.runtime) ∧
    (Connection.atAgent parent side last.module.runtime).agents side.other = parent.agents side.other := by
  exact ⟨(conversation_bound start path).1,
    Peer.lift_runtime side (Presentation.runtime_path (presentation_path path)) parent known,
    Connection.other_agent_unchanged parent side _⟩

end OperatorAgent.AgentModule.Formation
