import OperatorAgent.AgentModule.Peer
import OperatorAgent.AgentModule.RuntimeExample

/-! # Conductor↔kind付きWorkerの同じModuleモデルによる非空な接続例 -/
namespace OperatorAgent.AgentModule.Connection.Peer.Example

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime.AgentBoundary

/-- この例の共通投入規則。 -/
abbrev policy := RuntimeExample.policy
/-- この例の共通意図解釈。 -/
abbrev rules := RuntimeExample.rules
/-- kindは配置の属性であり、Moduleの別モデルを作らない。 -/
def roles : Side → Role
  | .left => .conductor
  | .right => .worker 4
/-- 同じ契約を別instanceに適用する例。 -/
def records (_ : Side) : SessionRecords := RuntimeExample.records
/-- 各instanceの具体的な外部契約。 -/
theorem contracts (_ : Side) : AdoptedAgentContract RuntimeExample.records := RuntimeExample.contract
/-- 別session・別履歴を持ち、元依頼を保持したConductor Module。 -/
def conductor : Runtime.State policy rules := Runtime.frame
  (Runtime.initial policy rules .succeeded ⟨50, 0⟩ [50]) AgentModule.Example.accepted rfl rfl
/-- ConductorとWorkerは同じ型の別instance。 -/
def start : Connection.State Payload policy rules where
  agents side := match side with
    | .left => conductor
    | .right => RuntimeExample.start
/-- Workerが依頼を観測しただけの状態。 -/
def observed : Connection.State Payload policy rules := Connection.observe start .right (.request Queue.Example.m1)
/-- 観測した同じ依頼と受付要求。 -/
def item : Presentation Payload := ⟨.request Queue.Example.m1, Queue.Example.m1⟩
/-- Workerへ明示提示した後。 -/
def presented : Connection.State Payload policy rules := Connection.present observed .right item
/-- 初回受付のfreshness。 -/
theorem fresh : ∀ old ∈ (presented.agents .right).module.core.requests, old.ref ≠ item.request.ref := by
  change ∀ old ∈ ([] : List Request), old.ref ≠ item.request.ref
  simp
/-- 同じWorker Moduleへ受付する。 -/
def accepted : Connection.State Payload policy rules := Connection.accept presented .right item fresh trivial
/-- 受付後に同じ共通Moduleの既検証経路を再利用できる。 -/
theorem accepted_agent : accepted.agents .right = RuntimeExample.accepted := rfl
/-- Workerの同じcallが完了した状態。 -/
def closed : Connection.State Payload policy rules := Connection.atAgent accepted .right RuntimeExample.closed
/-- 同じWorker callの応答をConductorが別操作で観測した後。 -/
def replied : Connection.State Payload policy rules := Connection.observe closed .left (.response 0 11 .stop)

/-- 元依頼の保持から、Workerへの観測・提示・受付・実prompt終結まで。 -/
theorem request_path : Peer.Path policy rules roles records contracts start closed := by
  apply Peer.Path.cons (Peer.Step.dispatch start .right Queue.Example.m1 4 (List.Mem.head _) rfl rfl)
  apply Peer.Path.cons (Peer.Step.present observed .right item rfl)
  apply Peer.Path.cons (Peer.Step.accept presented .right item (List.mem_append_right _ (List.Mem.head _)) fresh trivial)
  exact Peer.lift_runtime .right RuntimeExample.execution_path accepted accepted_agent

/-- 返答は同じWorker callの提供値からだけ渡る。Module公開結果の形式は採用しない。 -/
theorem reply_step : Peer.Step policy rules roles records contracts closed
    (.observe .left (.response 0 11 .stop)) replied :=
  .reply closed .left 0 RuntimeExample.receipt 11 .stop 4 rfl rfl rfl rfl rfl

/-- 依頼と返答を一つの親経路でつなぐ。 -/
theorem request_reply_path : Peer.Path policy rules roles records contracts start replied :=
  request_path.append (.cons reply_step (.nil _))

/-- 観測した依頼を同じ要求として受付し、そのBatchから作った実入力まで追う。 -/
theorem request_to_input : Peer.Path policy rules roles records contracts start closed ∧
    item.source = .request item.request ∧
    (closed.agents .right).receipts 0 = some RuntimeExample.receipt ∧
    RuntimeExample.receipt.invocation.batch = [item.request] ∧
    RuntimeExample.receipt.prompt.input = RuntimeExample.encode [item.request] :=
  ⟨request_path, rfl, rfl, rfl, rfl⟩

/-- 相手応答の観測はConductorの履歴やprompt実行に自動反映しない。 -/
theorem endpoint : (replied.agents .left).session.messages = [50] ∧
    (replied.agents .right).session.messages = [10, 11] ∧
    replied.observed .left = some (.response 0 11 .stop) ∧ replied.presented .left = [] := ⟨rfl, rfl, rfl, rfl⟩

/-- 依頼・返答越しにも、初期の別会話識別を保持する。 -/
theorem sessions_distinct : (replied.agents .left).session.selection ≠
    (replied.agents .right).session.selection :=
  Connection.distinct_selections (Peer.connection_path request_reply_path) (by decide)

/-- Workerの同じcallの記録がないのに応答を渡すことはできない。 -/
theorem no_fabricated_reply (step : Peer.Step policy rules roles records contracts start
    (.observe .left (.response 0 11 .stop)) target) : False := by
  cases step
  case reply => simp_all [start, Side.other, RuntimeExample.start, Runtime.initial]

end OperatorAgent.AgentModule.Connection.Peer.Example
