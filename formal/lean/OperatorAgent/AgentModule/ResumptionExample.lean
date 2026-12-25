import OperatorAgent.AgentModule.Resumption
import OperatorAgent.AgentModule.FormationExample

/-! # 成立経路からの既知成功保持・既受領結果反映と部分観測の境界

C2-AはReceipt受領後であり、未受領結果の再発見ではない。部分観測の一致で
比較するのはphase/Receipt/返却反映であり、Harness全知識の非識別ではない。
-/
namespace OperatorAgent.AgentModule.Resumption.Example

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary

/-- 元の成立例をそのまま使う。新initialやStartは作らない。 -/
abbrev source := Formation.Example.provision
/-- 同じ成立経路の終端直前に対する、既存settleの実引数。 -/
def finish : Settlement source (Formation.Example.wrap RuntimeExample.running) :=
  ⟨RuntimeExample.invocation, rfl, .finish 11, RuntimeExample.endedSession,
    .resolved, some (11, .stop), some (11, .stop), .finish 11, rfl, RuntimeExample.member⟩
/-- 同じFormationの非空prefixから実settle後に至る。 -/
theorem established_prefix : Formation.Path
    (Formation.moduleInterface Formation.Example.policy Formation.Example.rules source)
    Formation.Example.first finish.commit :=
  Formation.Example.to_running.append (.cons finish.commit_step (.nil _))
/-- 既存受領済み状態と同じであり、任意保存列や別Receiptへの置換ではない。 -/
theorem same_commit : finish.commit = Formation.Example.wrap RuntimeExample.completed ∧
    finish.receipt = RuntimeExample.receipt := ⟨rfl, rfl⟩
/-- 理想resume後も同じ会話状態・受領台帳を持つ。 -/
def resumed := reopen finish.commit
/-- 再開後の新しい実read。過去の空snapshotと区別する。 -/
def checked := Formation.inspect resumed source.resources.selection true
/-- 同じ既知Receiptを使って提示した状態。履歴からの再構築ではない。 -/
def shown := { checked with module := Presentation.emit checked.module (.agent 11) }

/-- 実発行/実settle所属の由来から理想resumeと新readを接続したC1。validは後付けしない。 -/
theorem c1 : Reopened finish.commit resumed ∧ source.records.prompts finish.receipt.prompt ∧
    finish.receipt.invocation.resources = source.resources ∧
    resumed.module.runtime.receipts 0 = some RuntimeExample.receipt ∧
    AgentSession.readMessages resumed.module.runtime.session source.resources.selection true = some [10, 11] ∧
    ∃ response, finish.receipt.prompt.provided = some (response, .stop) ∧ AddsPrompt finish.receipt.prompt response := by
  have kept := known_success_read Formation.Example.start Formation.Example.to_running finish ⟨rfl, 11, rfl⟩
  exact ⟨committed_reopens finish, kept⟩

/-- 元snapshotを新確認と見なさず、実readの段と新列を示す。資源対応も保存される。 -/
theorem fresh_read : resumed.inspected = some (⟨0, 0⟩, []) ∧
    Formation.Step source resumed none checked ∧ checked.inspected = some (⟨0, 0⟩, [10, 11]) ∧
    Formation.Bound checked := by
  refine ⟨rfl, .inspect _ source.resources.selection true, rfl, ?_⟩
  exact Formation.step_bound (p := source) (.inspect resumed source.resources.selection true)
    (reopen_bound (Formation.path_bound established_prefix (Formation.start_bound Formation.Example.start)))

/-- 再開後の新readから、保持した同じReceiptを使って応答を提示する非空な後続段。 -/
theorem present_kept : Formation.Step source checked (some (.agent 11)) shown ∧
    shown.module.outputs = [.agent 11] ∧ shown.module.runtime.receipts 0 = some finish.receipt :=
  ⟨.present ⟨[10, 11], rfl⟩ (.reply _ 0 finish.receipt 11 .stop rfl rfl), rfl, rfl⟩

/-- 同じ四条件を残して同じuse.valid→preservesを適用し、元供給宣言もそのまま受領する。 -/
theorem managed_kept : finish.receipt.prompt.use.valid ∧
    Preserves finish.receipt.invocation.before finish.receipt.prompt.atSettlement ∧
    resumed.module.runtime.receipts 0 = some finish.receipt :=
  managed_preserves Formation.Example.start Formation.Example.to_running finish
    ⟨rfl, rfl, rfl⟩ ⟨rfl, rfl, rfl⟩ (Or.inl rfl)

/-- 受領済みの同じcallだけを返却反映する、既存Queue段。 -/
theorem returned_step : Queue.Step Formation.Example.policy checked.module.runtime.module.core (.returned 0 .succeeded) []
    (Queue.finish checked.module.runtime.module.core 0 { Queue.Example.firstCall with issued := true }
      (.returned .succeeded) .succeeded) :=
  .returned _ _ _ _ _ rfl rfl (by decide) ⟨rfl, rfl⟩
/-- 同じ受領済みReceiptによる既存返却反映後。 -/
def reflected :=
  let runtime := Runtime.returnToQueue checked.module.runtime returned_step rfl
  { checked with module := { checked.module with runtime := runtime } }
/-- C2-A: 終端/受領後でもQueueは未反映であり、既存returnedで同じcallに反映できる。 -/
theorem c2_a : Active checked.module.runtime.module.core 0 ∧
    Formation.Step source checked none reflected ∧
    (reflected.module.runtime.module.core.calls 0).bind Call.ending = some (.returned .succeeded) ∧
    reflected.module.runtime.receipts 0 = some finish.receipt :=
  ⟨⟨_, rfl, rfl⟩, .ordinary (.returned _ 0 finish.receipt .succeeded rfl rfl
    (.success ⟨rfl, 11, rfl⟩) returned_step rfl) rfl, rfl, rfl⟩

/-- read後もidleだけでは次sendを許さない。元callのActiveを保存している。 -/
theorem idle_not_next_send : checked.module.runtime.session.phase = .idle ∧
    ∀ call batch, ¬ CanSend Formation.Example.policy checked.module.runtime.module.core call batch := by
  refine ⟨rfl, ?_⟩
  intro call batch ready
  exact ready.2.2.2.1 0 c2_a.1

/-- read不能と別selectionはnoneであり、新snapshotを作らない。旧snapshotは残す。 -/
theorem failed_read :
    AgentSession.readMessages resumed.module.runtime.session source.resources.selection false = none ∧
    AgentSession.readMessages resumed.module.runtime.session ⟨0, 1⟩ true = none ∧
    (Formation.inspect resumed source.resources.selection false).inspected = resumed.inspected ∧
    (Formation.inspect resumed ⟨0, 1⟩ true).inspected = resumed.inspected := ⟨rfl, rfl, rfl, rfl⟩
/-- 実在する空列のread成功とread失敗は異なる。空列から旧callの不在は導かない。 -/
theorem empty_not_failure :
    AgentSession.readMessages Formation.Example.first.module.runtime.session ⟨0, 0⟩ true = some [] ∧
    AgentSession.readMessages Formation.Example.first.module.runtime.session ⟨0, 0⟩ false = none := ⟨rfl, rfl⟩
/-- 同じ確定列でも外国selectionへの置換は、同じ会話の限定resumeにはならない。 -/
theorem foreign_not_reopened : ¬ Reopened finish.commit
    { resumed with chosen := Resources.example ⟨9, 0⟩ } := by
  rintro ⟨_, same⟩
  have impossible := congrArg (fun s => s.chosen.selection.session) same
  cases impossible

/-- 比較する両状態は同じ実発行から到達する。Externalだけの可能性を結合到達性にしない。 -/
theorem compared_reachable : Runtime.Path RuntimeExample.policy RuntimeExample.rules RuntimeExample.records
    RuntimeExample.contract RuntimeExample.start RuntimeExample.saved ∧
    Runtime.Path RuntimeExample.policy RuntimeExample.rules RuntimeExample.records RuntimeExample.contract
      RuntimeExample.start RuntimeExample.rejectedCompleted :=
  ⟨RuntimeExample.to_saved, RuntimeExample.to_saved.append
    (.cons (.settle _ RuntimeExample.invocation rfl .reject RuntimeExample.rejectedSession .rejected none none
      .reject rfl RuntimeExample.rejected_member) (.nil _))⟩
/-- 部分観測read/resumeは一致するが、phaseとReceipt有無は違う。
Receiptを含むHarness全知識の一致や、未受領終端の到達を主張する例ではない。 -/
theorem partial_observations :
    AgentSession.readMessages RuntimeExample.saved.session ⟨0, 0⟩ true =
      AgentSession.readMessages RuntimeExample.rejectedCompleted.session ⟨0, 0⟩ true ∧
    AgentSession.resume RuntimeExample.saved.session = AgentSession.resume RuntimeExample.rejectedCompleted.session ∧
    RuntimeExample.saved.session.phase ≠ .idle ∧ RuntimeExample.rejectedCompleted.session.phase = .idle ∧
    RuntimeExample.saved.receipts 0 = none ∧ RuntimeExample.rejectedCompleted.receipts 0 = some RuntimeExample.rejectedReceipt :=
  ⟨rfl, rfl, by decide, rfl, rfl, rfl⟩
/-- unknownは返却観測済みであり、未反映と違う。read列はその差を示さない。 -/
theorem observed_unknown :
    (RuntimeExample.rejectedCompleted.module.core.calls 0).bind Call.ending = none ∧
    (RuntimeExample.unknownClosed.module.core.calls 0).bind Call.ending = some (.returned .unknown) ∧
    RuntimeExample.unknownClosed.module.core.previous = .failed ∧
    AgentSession.readMessages RuntimeExample.rejectedCompleted.session ⟨0, 0⟩ true =
      AgentSession.readMessages RuntimeExample.unknownClosed.session ⟨0, 0⟩ true := ⟨rfl, rfl, rfl, rfl⟩

/-- 相関した制御返却も対象callの終結にはならない。既存frameをそのまま用いる。 -/
theorem control_return_not_end {policy : Policy} {before after : Queue.State} {attempt effects call}
    (step : Queue.Step policy before (.controlReturned attempt) effects after) (active : Active before call) :
    Active after call := by
  rw [Active, (Queue.control_return_frame step).1]
  exact active

end OperatorAgent.AgentModule.Resumption.Example
