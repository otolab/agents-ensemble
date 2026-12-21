import OperatorAgent.AgentModule.FormationPlacements
import OperatorAgent.AgentModule.PeerExample
import OperatorAgent.Core.Example
import OperatorAgent.Core.Formation

/-! # 新規成立→確認→同じ実発行→受領→提示の非空例と破れの境界 -/
namespace OperatorAgent.AgentModule.Formation.Example

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary

/-- 既存例の投入政策。一般の新規開始政策を追加しない。 -/
abbrev policy := RuntimeExample.policy
/-- 既存例の意図解釈。 -/
abbrev rules := RuntimeExample.rules

/-- 非空の既存契約を、選ぶ資源へ束ねる。実create成功の代用ではない。 -/
def provision : Provision :=
  ⟨Resources.example ⟨0, 0⟩, RuntimeExample.start.session, RuntimeExample.records, RuntimeExample.contract⟩
/-- 同じ資源・call 0に対する既存の利用宣言。persistentSessionの充足は設定から導かない。 -/
def supply : CallSupply := ⟨provision.resources, 0, RuntimeExample.use⟩
/-- previousを勝手に成功へ固定しない、新規成立条件。 -/
def conditions : Conditions := ⟨provision.resources, .succeeded⟩
/-- 用意だけの状態。確認根拠はまだない。 -/
def first : State policy rules := prepare provision .succeeded
/-- 同じ資源の列を実際に読む。 -/
def checked : State policy rules := inspect first provision.resources.selection true
/-- 既存の実行状態に、同じ成功readのsnapshotを保持する。 -/
def wrap (runtime : Runtime.State policy rules) : State policy rules :=
  ⟨⟨runtime, []⟩, provision.resources, some (⟨0, 0⟩, [])⟩
/-- 同じ受領を使う提示後状態。 -/
def shown : State policy rules :=
  { wrap RuntimeExample.completed with module := Presentation.emit (wrap RuntimeExample.completed).module (.agent 11) }

/-- 実Agentについて必要な意味的条件を明示して新規成立を示す。 -/
theorem start : Start provision conditions first :=
  ⟨rfl, rfl, rfl, ⟨rfl, rfl, rfl, rfl⟩, rfl, rfl⟩
/-- 理想Freshを仮定してもHarnessが確認を済ませたことにはならない。 -/
theorem not_yet_checked : ¬ Confirmed first := by
  rintro ⟨values, impossible⟩
  cases impossible
/-- 読取成功は呼出し実行ではなく、同じ選択・実際の列の根拠を保持する。 -/
theorem checked_snapshot : checked = wrap RuntimeExample.start ∧ Confirmed checked :=
  ⟨rfl, [], rfl⟩

/-- 成立、実read、受付、準備まで。供給側条件を設定から生成する段階はない。 -/
theorem to_prepared : Path (moduleInterface policy rules provision) first (wrap RuntimeExample.prepared) := by
  apply Path.cons (i := moduleInterface policy rules provision) (Step.inspect first provision.resources.selection true)
  apply Path.cons (i := moduleInterface policy rules provision) (Step.ordinary
    (.internal RuntimeExample.start AgentModule.Example.accepted { accepted := some Queue.Example.m1 }
      (.queue _ AgentModule.Example.accept_core (by simp) (by intro call; simp)) rfl rfl rfl rfl) rfl)
  exact .cons (Step.ordinary (.prepare RuntimeExample.accepted 0 [Queue.Example.m1] RuntimeExample.ready rfl) rfl) (.nil _)

/-- 同じ資源/当該callの供給宣言を同じ発行へ保存し、入力確定・実行へ進む。 -/
theorem to_running : Path (moduleInterface policy rules provision) first (wrap RuntimeExample.running) := by
  apply Path.append to_prepared
  apply Path.cons (Step.invoke (wrap RuntimeExample.prepared) provision.resources rfl ⟨[], rfl⟩
    0 Queue.Example.firstCall RuntimeExample.found RuntimeExample.fresh RuntimeExample.pending
    RuntimeExample.encode supply rfl)
  apply Path.cons (Step.ordinary (.progress RuntimeExample.issued RuntimeExample.invocation rfl
    .saveInput RuntimeExample.savedSession rfl
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)) rfl)
  apply Path.cons (Step.ordinary (.progress RuntimeExample.saved RuntimeExample.invocation rfl
    (.start [.message 10]) RuntimeExample.runningSession (by decide)
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)) rfl)
  exact .nil _

/-- 同じcallの受領まで、成立時の資源対応を維持する。 -/
theorem to_received : Path (moduleInterface policy rules provision) first (wrap RuntimeExample.completed) :=
  to_running.append (.cons (Step.ordinary (.settle RuntimeExample.running RuntimeExample.invocation rfl (.finish 11)
    RuntimeExample.endedSession .resolved (some (11, .stop)) (some (11, .stop)) (.finish 11) rfl RuntimeExample.member) rfl) (.nil _))

/-- 既存PromptSpecへ、同じcallの内部管理されたuse.validを実際に渡す非空例。 -/
theorem managed_preserves : RuntimeExample.receipt.prompt.use.valid ∧
    Preserves RuntimeExample.receipt.invocation.before RuntimeExample.receipt.prompt.atSettlement :=
  completion_preserves_managed start to_running
    ⟨RuntimeExample.invocation, .finish 11, RuntimeExample.endedSession, .resolved,
      some (11, .stop), some (11, .stop), rfl, rfl, .finish 11, rfl, rfl, rfl⟩
    ⟨rfl, rfl, rfl⟩ ⟨rfl, rfl, rfl⟩ (Or.inl rfl)

/-- 受領後の提示は実際に可能であり、Queue返却やThread投稿を必要としない。 -/
theorem show_step : Step provision (wrap RuntimeExample.completed) (some (.agent 11)) shown :=
  .present ⟨[], rfl⟩ (.reply _ 0 RuntimeExample.receipt 11 .stop rfl rfl)
/-- 新規成立から同じAgent応答の外向き提示までの非空経路。 -/
theorem response_path : Path (moduleInterface policy rules provision) first shown :=
  to_received.append (.cons show_step (.nil _))
/-- 受付と提示に公開入力ID・個別結果を足さず、実使用資源と応答由来が非空である。 -/
theorem grounded : Bound shown ∧ shown.module.outputs = [.agent 11] ∧
    RuntimeExample.receipt.invocation.resources = provision.resources ∧
    RuntimeExample.receipt.prompt.actualFinal = some (11, .stop) :=
  ⟨path_bound response_path (start_bound start), rfl, rfl, rfl⟩

/-- 観測snapshotが空でも、進行中の呼出しがidleになったとは判断できない。 -/
theorem confirmation_is_not_idle : Confirmed (wrap RuntimeExample.issued) ∧
    (wrap RuntimeExample.issued).module.runtime.session.phase ≠ .idle :=
  ⟨⟨[], rfl⟩, by decide⟩
/-- 間違ったsessionのreadを成功根拠へ変換しない。 -/
theorem wrong_read_not_establishment : ¬ Confirmed (inspect first ⟨9, 0⟩ true) := by
  rintro ⟨values, impossible⟩
  cases impossible
/-- 新規条件は、履歴のある任意Stateを初期化へ渡すだけでは満たせない。 -/
theorem old_session_not_fresh : ¬ Fresh RuntimeExample.endedSession := by
  intro fresh
  have impossible := fresh.1
  cases impossible

/-- 内部をprepareし直しても、渡された古いAgentを新規生成済みとはできない。 -/
theorem old_provision_not_start (c : Conditions) (s : State policy rules) :
    ¬ Start { provision with initialAgent := RuntimeExample.endedSession } c s :=
  nonfresh_start_impossible old_session_not_fresh

/-- 同じcall・同じ入力・同じ応答内容を持っていても、別sessionの発行は別物である。 -/
def foreignReceipt : Runtime.Receipt :=
  { RuntimeExample.receipt with invocation :=
    { RuntimeExample.invocation with resources := Resources.example ⟨9, 0⟩ } }
/-- 文字列/値の一致では会話の差替えを正当化できない。 -/
theorem foreign_rejected : foreignReceipt.prompt = RuntimeExample.receipt.prompt ∧
    (wrap RuntimeExample.completed).module.runtime.receipts 0 ≠ some foreignReceipt :=
  ⟨rfl, foreign_receipt_impossible start to_received (by decide)⟩

/-- 外部の宣言がtrueでも、内部が違うhandle/managerを使えば対応保証は出ない。 -/
def unmanaged : State policy rules := wrap (Runtime.invoke RuntimeExample.prepared 0 Queue.Example.firstCall
  RuntimeExample.found RuntimeExample.fresh RuntimeExample.pending RuntimeExample.encode RuntimeExample.use
  { provision.resources with agent := 8, manager := 9 })
/-- 環境のvalidだけから資源対応を導く構成ではない。 -/
theorem management_necessary : RuntimeExample.use.valid ∧ ¬ Bound unmanaged := by
  refine ⟨by simp [AgentUse.valid, RuntimeExample.use], ?_⟩
  intro bound
  have resource := (bound.2.2.1 _ rfl).1
  have impossible := congrArg Resources.manager resource
  cases impossible

/-- serialは内部から補うが、persistentSessionは同じ資源/当該callの供給を必要とする。
元宣言と内部根拠を実際の同じInvocationに保存し、そのuse.validを導く。 -/
theorem actual_use_managed :
    let supplied : CallSupply := ⟨provision.resources, 0, ⟨false, true, true, true, true⟩⟩
    let actual := Runtime.invoke RuntimeExample.prepared 0 Queue.Example.firstCall RuntimeExample.found
      RuntimeExample.fresh RuntimeExample.pending RuntimeExample.encode
      (issueUse (wrap RuntimeExample.prepared) provision.resources 0 supplied) provision.resources supplied
    ∀ invocation, actual.current = some invocation → invocation.supply = supplied ∧ invocation.use.valid := by
  dsimp only
  intro invocation known
  cases Option.some.inj known
  exact ⟨rfl, controlled_use_valid (supply := ⟨provision.resources, 0, ⟨false, true, true, true, true⟩⟩)
    (wrap RuntimeExample.prepared) (path_bound to_prepared (start_bound start))
    rfl RuntimeExample.fresh RuntimeExample.pending ⟨rfl, rfl, rfl⟩ ⟨rfl, rfl, rfl⟩⟩

/-- 同じ受領PromptAttemptにも、保存された同じ資源/当該callの供給条件が必要である。 -/
theorem received_condition : RuntimeExample.receipt.prompt.use.persistentSession = true :=
  received_persistent (path_bound to_received (start_bound start)) (call := 0) rfl ⟨rfl, rfl, rfl⟩

/-- persistent方式を選んでいても供給宣言がfalseである場合。タグから補わない。 -/
def missingSupply : CallSupply :=
  ⟨provision.resources, 0, { RuntimeExample.use with persistentSession := false }⟩
/-- 供給不足の同じ発行を保持する状態。発行の一律禁止や復旧政策は追加しない。 -/
def missingIssued : State policy rules :=
  let before := wrap RuntimeExample.prepared
  let actual := Runtime.invoke RuntimeExample.prepared 0 Queue.Example.firstCall RuntimeExample.found
    RuntimeExample.fresh RuntimeExample.pending RuntimeExample.encode
    (issueUse before provision.resources 0 missingSupply) provision.resources missingSupply
  { before with module := { before.module with runtime := actual } }
/-- 同じ到達状態から供給不足でも発行関係自体は存在する。利用条件充足とは別である。 -/
theorem missing_supply_step : Step provision (wrap RuntimeExample.prepared) none missingIssued :=
  .invoke _ provision.resources rfl ⟨[], rfl⟩ 0 Queue.Example.firstCall RuntimeExample.found
    RuntimeExample.fresh RuntimeExample.pending RuntimeExample.encode missingSupply rfl
/-- 設定がpersistentでも、元の供給falseは保存され、その発行のvalidを導けない。 -/
theorem setting_not_supply :
    Path (moduleInterface policy rules provision) first missingIssued ∧ Bound missingIssued ∧
    missingIssued.chosen.recording = .persistent ∧
    ∀ invocation, missingIssued.module.runtime.current = some invocation →
      invocation.supply = missingSupply ∧ invocation.use.persistentSession = false ∧ ¬ invocation.use.valid := by
  have path := to_prepared.append (.cons missing_supply_step (.nil _))
  have bound := path_bound path (start_bound start)
  refine ⟨path, bound, rfl, ?_⟩
  intro invocation known
  refine ⟨?_, ?_, missing_supply_not_valid bound known ?_⟩
  · cases Option.some.inj known
    rfl
  · cases Option.some.inj known
    rfl
  · cases Option.some.inj known
    intro supplied
    cases supplied.2.2

/-- 低水準Runtime入口でも、供給falseを管理済みuse=trueで上書きして保存しない。 -/
theorem raw_supply_not_overridden :
    ∀ invocation, (Runtime.invoke RuntimeExample.prepared 0 Queue.Example.firstCall RuntimeExample.found
      RuntimeExample.fresh RuntimeExample.pending RuntimeExample.encode RuntimeExample.use
      provision.resources missingSupply).current = some invocation →
      invocation.supply = missingSupply ∧ invocation.use.persistentSession = false := by
  intro invocation known
  cases Option.some.inj known
  exact ⟨rfl, rfl⟩

/-- 他資源・他callの供給trueでも、当該発行の既存利用条件へ流用しない。 -/
theorem other_supply_not_valid (other : CallSupply)
    (wrong : other.resources ≠ provision.resources ∨ other.call ≠ 0) :
    ¬ (Runtime.callUse RuntimeExample.prepared
      (issueUse (wrap RuntimeExample.prepared) provision.resources 0 other)).valid := by
  intro valid
  have persistent := valid.2.2.2.2
  change other.persistentFlag provision.resources 0 = true at persistent
  have supplied := CallSupply.persistentFlag_requires_supply persistent
  rcases wrong with resource | call
  · exact resource supplied.1
  · exact call supplied.2.1

/-- 新規の準備がpreviousの全値を保存することも確認する。 -/
theorem previous_retained (previous : Previous) :
    (prepare provision previous : State policy rules).module.runtime.module.core.previous = previous := rfl

/-- 選択の対応が壊れた状態。次の発行をidleや空列だけで許す根拠はない。 -/
def broken : State policy rules := { wrap RuntimeExample.prepared with chosen := Resources.example ⟨9, 0⟩ }
/-- 対応崩壊では、確認済み・資源対応・同じ列を使う利用条件を主張できない。 -/
theorem broken_correspondence : ¬ Bound broken ∧ ¬ Confirmed broken ∧
    (issueUse broken broken.chosen 0 supply).sameLog = false := by
  refine ⟨?_, ?_, rfl⟩
  · intro bound
    have impossible := bound.1
    cases impossible
  · rintro ⟨values, impossible⟩
    cases impossible

/-- 二つの独立したAgent/session/記録資源。ここでは双方に同じ有限記録契約を再利用する。 -/
def supplies : Connection.Side → Provision
  | .left => { provision with
      resources := { Resources.example ⟨9, 0⟩ with agent := 9, manager := 9 }
      initialAgent := { RuntimeExample.start.session with selection := ⟨9, 0⟩ } }
  | .right => provision
/-- 同じ新規成立条件を別々の資源で用いる。 -/
def startsAt (side : Connection.Side) : Conditions := ⟨(supplies side).resources, .succeeded⟩
/-- 同じModuleモデルの二instance。 -/
def begins (side : Connection.Side) : State policy rules := prepare (supplies side) .succeeded
/-- 一方は待機、一方は実発行・受領・提示まで進む。 -/
def ends : Connection.Side → State policy rules
  | .left => begins .left
  | .right => shown
/-- 双方について意味的な新規条件が必要であり、片方の成立で他方を済ませない。 -/
theorem starts (side : Connection.Side) : Start (supplies side) (startsAt side) (begins side) := by
  cases side with
  | left => exact ⟨rfl, rfl, rfl, ⟨rfl, rfl, rfl, rfl⟩, rfl, rfl⟩
  | right => exact start
/-- 各会話の有限経路を別々に保持する。 -/
theorem paths (side : Connection.Side) :
    Path (moduleInterface policy rules (supplies side)) (begins side) (ends side) := by
  cases side with
  | left => exact .nil _
  | right => exact response_path

/-- 二配置で会話別対応を保ち、同じReceiptの交差流用もできない。 -/
theorem independent_bindings :
    (∀ side, Bound (ends side) ∧ (ends side).chosen = (supplies side).resources) ∧
    (∀ call receipt, (ends .left).module.runtime.receipts call = some receipt →
      (ends .right).module.runtime.receipts call ≠ some receipt) :=
  two_conversations supplies startsAt begins ends starts paths (by decide)

/-- Conductor/Workerも同じ新規の二会話から始める。 -/
def peerStart : Connection.State Connection.Peer.Payload policy rules where
  agents side := (begins side).module.runtime
/-- kind付きWorkerの非空経路を既存の親の実行遷移へ通す。Module提示は親観測と別である。 -/
theorem peer_run :
    Bound shown ∧
    Connection.Peer.Path policy rules Connection.Peer.Example.roles
      (fun side => (supplies side).records) (fun side => (supplies side).contract)
      peerStart (Connection.atAgent peerStart .right shown.module.runtime) ∧
    (Connection.atAgent peerStart .right shown.module.runtime).agents .left = peerStart.agents .left :=
  peer_placement supplies Connection.Peer.Example.roles .right (starts .right) (paths .right) peerStart rfl

/-- OperatorとAssistantも同じ二つの成立済みModuleを配置し、共有Threadだけを追加する。 -/
def coreStart : Core.Conversation.State Core.Conversation.Example.thread policy rules :=
  ⟨{ agents := fun side => (begins side).module.runtime }, Core.Conversation.Example.start.shared⟩
/-- Assistantの同じ非空経路を通してもOperatorとThreadは変わらず、自動投稿はない。 -/
theorem core_run :
    Bound shown ∧
    Core.Conversation.Path Core.Conversation.Example.thread policy rules
      (fun side => (supplies side).records) (fun side => (supplies side).contract)
      coreStart (Core.Conversation.withPair coreStart (Connection.atAgent coreStart.pair .right shown.module.runtime)) ∧
    (Connection.atAgent coreStart.pair .right shown.module.runtime).agents .left = coreStart.pair.agents .left ∧
    (Core.Conversation.withPair coreStart (Connection.atAgent coreStart.pair .right shown.module.runtime)).shared = coreStart.shared :=
  Core.Conversation.formation_placement supplies .right (starts .right) (paths .right) coreStart rfl

/-- 応答列だけでなく会話選択も別々のまま維持する、非空の到達点。 -/
theorem separated_endpoint :
    (ends .left).module.runtime.session.selection = ⟨9, 0⟩ ∧
    (ends .right).module.runtime.session.selection = ⟨0, 0⟩ ∧
    (ends .left).module.runtime.session.messages = [] ∧
    (ends .right).module.runtime.session.messages = [10, 11] := ⟨rfl, rfl, rfl, rfl⟩

end OperatorAgent.AgentModule.Formation.Example
