import OperatorAgent.AgentModule.ToolConnectionProperties
import OperatorAgent.Tool.Worker
import OperatorAgent.Tool.Thread
import OperatorAgent.Core.Example

/-! # 具体Toolと共通経路の統合例

有限の実行例であり、結果の必達、終結、実物適合を主張しない。
-/
namespace OperatorAgent.AgentModule.Integration
open OperatorAgent.AgentModule
open OperatorAgent.Harness External.Runtime External.Runtime.ToolProtocol
open OperatorAgent.AgentModule.PeerTools.Example
open OperatorAgent.AgentModule.Connection
open OperatorAgent.Tool

namespace Worker
/-- call前から同じ具体世界を保持する。 -/
def initial : ToolConnection.State OperatorAgent.Tool.Worker.Example.cfg policy rules := ⟨configured, fun _ => OperatorAgent.Tool.Worker.Example.qEmpty, OperatorAgent.Tool.Worker.Example.preparedWorld⟩

/-- Conductorの実callを、同じWorker接続の要求段にする。 -/
theorem call : ToolConnection.Step OperatorAgent.Tool.Worker.Example.cfg (provision .left) initial (.module (.request OperatorAgent.Tool.Worker.Example.request)) OperatorAgent.Tool.Worker.Example.jointStart := by
  have run := ToolConnection.local_available (p := provision .left) (s := initial)
    (Tools.Step.call configured calling) (by intro r; intro h; cases h)
  simpa [initial, OperatorAgent.Tool.Worker.Example.jointStart, OperatorAgent.Tool.Worker.Example.callerRequested, OperatorAgent.Tool.Worker.Example.request] using run

/-- 提供された応答を元slotで受領した状態。 -/
def received : ToolConnection.State OperatorAgent.Tool.Worker.Example.cfg policy rules :=
  { OperatorAgent.Tool.Worker.Example.jointProvided with module := Tools.advance OperatorAgent.Tool.Worker.Example.jointProvided.module calling.origin (.received 11) }

/-- 提供済みの同じPacketをModuleが実受領する。 -/
theorem receive : ToolConnection.Step OperatorAgent.Tool.Worker.Example.cfg (provision .left) OperatorAgent.Tool.Worker.Example.jointProvided (.module (.receive ⟨OperatorAgent.Tool.Worker.Example.request, 11⟩)) received := by
  apply ToolConnection.Step.module
  · exact .receive _ calling.origin ⟨OperatorAgent.Tool.Worker.Example.request, 11⟩ rfl rfl
  · intro r h; cases h

/-- 同じ応答を元Agentに返した状態。最終応答ではない。 -/
def returned : ToolConnection.State OperatorAgent.Tool.Worker.Example.cfg policy rules :=
  { received with module := Tools.returned received.module calling.origin 11 rfl conductorReturn }

/-- 受領した応答を元InvocationのAgentへ実際に返す。 -/
theorem returning : ToolConnection.Step OperatorAgent.Tool.Worker.Example.cfg (provision .left) received (.module (.returning ⟨OperatorAgent.Tool.Worker.Example.request, 11⟩)) returned := by
  apply ToolConnection.Step.module
  · exact .returning _ calling.origin 11 rfl rfl conductorReturn rfl
  · intro r h; cases h

/-- 実callからBの発行・取得・提示・提供を通り、同じ応答の受領に至る。 -/
theorem path : ToolConnection.Properties.Path OperatorAgent.Tool.Worker.Example.cfg (provision .left) initial received := by
  exact .snoc (.snoc (.snoc (.snoc (.snoc (.snoc (.snoc (.snoc (.snoc (.snoc
    (.nil initial) call) OperatorAgent.Tool.Worker.Example.handoffCommon) OperatorAgent.Tool.Worker.Example.issuedCommon) OperatorAgent.Tool.Worker.Example.savedCommon) OperatorAgent.Tool.Worker.Example.runningCommon)
    OperatorAgent.Tool.Worker.Example.supplyCommon) OperatorAgent.Tool.Worker.Example.acquiredCommon) OperatorAgent.Tool.Worker.Example.shownCommon) OperatorAgent.Tool.Worker.Example.providedCommon) receive


/-- 具体offerが同じ元要求の専用ResultInputになる。 -/
theorem result_input : ToolPort.ResultInput OperatorAgent.Tool.Worker.Example.jointShown.module
    ⟨OperatorAgent.Tool.Worker.Example.request, 11⟩ OperatorAgent.Tool.Worker.Example.jointProvided.module :=
  .supply _ calling.origin _ rfl rfl

/-- 同じReceiptの実Invocationは依頼7を含むBatchを持ち、応答11を提供する。 -/
theorem actual_response :
    OperatorAgent.Tool.Worker.Example.showing.receipt.invocation.batch = [message 7] ∧
    OperatorAgent.Tool.Worker.Example.showing.receipt.prompt.provided = some (11, .stop) ∧
    OperatorAgent.Tool.Worker.Example.showing.receipt.invocation.call = 0 := ⟨rfl, rfl, rfl⟩

set_option linter.defProp false in
/-- A2の全分解を、この実経路・返却・初期pendingなしへ適用する。 -/
def provenance_full := ToolConnection.Properties.returning_source path (by rfl) returning

/-- 同じA2証明の元要求と実Agent返却。 -/
theorem provenance : ∃ origin : Tools.Origin,
    origin.request = OperatorAgent.Tool.Worker.Example.request ∧
    External.Runtime.ToolProtocol.Returning (Tools.agent received.module) (Tools.agent returned.module) 11 := by
  obtain ⟨origin, i, operation, started, evidence, result, ca, cb, ha, hb, ea, eb, ga, gb, oa, ob, ra, rb, source, value, current, agent, rest⟩ :=
    provenance_full
  exact ⟨origin, source.symm, agent⟩
end Worker

namespace Thread
open OperatorAgent.Tool.Thread.Example
/-- 別接続でも同じAgent modelを使う。実Tool引数はAgentのcallにある。 -/
def caller : Tools.Calling config configured where
  invocation := calling.invocation
  known := rfl
  raw := 40
  call := ⟨3, [0, 77]⟩
  meaning := rfl
  next := calling.next
  valid := rfl

/-- 実call前のcaller、空の私的状態、既存の共有Thread。 -/
def start : ToolConnection.State cfg policy rules := ⟨configured, fun _ => ⟨⟨none, none, none⟩⟩, before⟩
/-- 実call後、まだToolへ引き渡していない状態。 -/
def requested : ToolConnection.State cfg policy rules := { start with module := Tools.called configured caller }
/-- 同じ要求をThread Toolが受領した状態。 -/
def handed : ToolConnection.State cfg policy rules :=
  ⟨Tools.advance requested.module caller.origin .handed,
    fun _ => ⟨⟨some (caller.origin.request, ⟨0, 0, 77⟩), none, none⟩⟩, before⟩

/-- Agentの実callを共通接続の要求段にする。 -/
theorem call : ToolConnection.Step cfg (provision .left) start (.module (.request caller.origin.request)) requested := by
  exact .module _ _ _ (.call _ caller) (by intro r h; cases h)

/-- 同じ実handoffとThread Toolの受領を一段に結ぶ。 -/
theorem handoff : ToolConnection.Step cfg (provision .left) requested (.receive () caller.origin.request) handed := by
  have step := ToolConnection.receive_available (s := requested) (p := provision .left) (i := ())
    (origin := caller.origin) (operation := ⟨0, 0, 77⟩)
    (nextModule := Tools.advance requested.module caller.origin .handed)
    (nextPrivate := ⟨⟨some (caller.origin.request, ⟨0, 0, 77⟩), none, none⟩⟩)
    (by rfl) (by rfl) ⟨.handoff _ _ rfl, rfl⟩ (.accept _ _ _ rfl)
  have eq : ToolConnection.replace requested.tools ()
      (⟨⟨some (caller.origin.request, ⟨0, 0, 77⟩), none, none⟩⟩ : OperatorAgent.Tool.UseCases.Thread.Private) =
      (fun _ => ⟨⟨some (caller.origin.request, ⟨0, 0, 77⟩), none, none⟩⟩) := by
    funext i; cases i; exact ToolConnection.replace_same _ _ _
  rw [eq] at step
  exact step

/-- 実追記後、同じ位置を成立と根拠に保持した状態。 -/
def appended : ToolConnection.State cfg policy rules :=
  ⟨handed.module, fun _ => ⟨⟨some (caller.origin.request, ⟨0, 0, 77⟩), some (1 : Nat), some (1 : Nat)⟩⟩, after⟩

/-- 非archiveの同じ実appendを共通progressへ渡す。 -/
theorem append : ToolConnection.Step cfg (provision .left) handed (.progress ()) appended := by
  simpa [handed, requested, start, OperatorAgent.Tool.Thread.Example.cfg, OperatorAgent.Tool.Thread.setting,
    OperatorAgent.Tool.Thread.resourceView, before, beforeView,
    OperatorAgent.ThreadDialogue.Examples.initial, OperatorAgent.Tool.Thread.authorCode,
    ToolConnection.replace, appended] using
    (OperatorAgent.Tool.Thread.append_common (s := handed) (target := after) (request := caller.origin.request)
      (thread := 0) (body := 77) native available rfl rfl)

/-- 同じ実追記のAckを元slotへ提供した状態。 -/
def provided : ToolConnection.State cfg policy rules :=
  ⟨Tools.advance appended.module caller.origin (.produced 1), fun _ => ⟨⟨none, none, none⟩⟩, after⟩

/-- 実追記位置に基づく成功Ackを元slotに提供する。 -/
theorem offer : ToolConnection.Step cfg (provision .left) appended (.provide () ⟨caller.origin.request, 1⟩) provided := by
  have step := OperatorAgent.Tool.Thread.provide_common (p := provision .left) (s := appended) (origin := caller.origin)
      (operation := ⟨0, 0, 77⟩) (position := 1) rfl rfl rfl rfl rfl
  have eq : ToolConnection.replace appended.tools ()
      (⟨⟨none, none, none⟩⟩ : OperatorAgent.Tool.UseCases.Thread.Private) =
      (fun _ => ⟨⟨none, none, none⟩⟩) := by
    funext i; cases i; exact ToolConnection.replace_same _ _ _
  change ToolConnection.Step cfg (provision .left) appended (.provide () ⟨caller.origin.request, 1⟩)
    ⟨Tools.advance appended.module caller.origin (.produced 1),
      ToolConnection.replace appended.tools () ⟨⟨none, none, none⟩⟩, appended.resource⟩ at step
  rw [eq] at step
  exact step

/-- 提供されたAckをModuleが受領した状態。 -/
def received : ToolConnection.State cfg policy rules :=
  { provided with module := Tools.advance provided.module caller.origin (.received 1) }
/-- 同じAck PacketをModuleが実受領する。 -/
theorem receive : ToolConnection.Step cfg (provision .left) provided (.module (.receive ⟨caller.origin.request, 1⟩)) received := by
  exact .module _ _ _ (.receive _ caller.origin _ rfl rfl) (by intro r h; cases h)

/-- AckのtoolResult後も実行中である元Agentの会話状態。 -/
def resultSession : AgentSession.State := ⟨⟨0, 0⟩, [23, 40, 1], [], .running 23, [.message 23, .message 40, .message 1]⟩
/-- 受領済みAckを元Agentに返した状態。 -/
def returned : ToolConnection.State cfg policy rules :=
  { received with module := Tools.returned received.module caller.origin 1 rfl resultSession }
/-- Ackを元InvocationのAgentへ実際に返す。 -/
theorem returning : ToolConnection.Step cfg (provision .left) received (.module (.returning ⟨caller.origin.request, 1⟩)) returned := by
  exact .module _ _ _ (.returning _ caller.origin 1 rfl rfl resultSession rfl) (by intro r h; cases h)

/-- 同じAck提供を元slotへの専用ResultInputとして示す。 -/
theorem result_input : ToolPort.ResultInput appended.module ⟨caller.origin.request, 1⟩ provided.module :=
  .supply _ caller.origin _ rfl rfl

/-- 実callから受領・追記・Ack提供を通り、Module受領に至る。 -/
theorem path : ToolConnection.Properties.Path cfg (provision .left) start received :=
  .snoc (.snoc (.snoc (.snoc (.snoc (.nil start) call) handoff) append) offer) receive

set_option linter.defProp false in
/-- Cの実経路についてもA2の全分解を適用する。 -/
def provenance_full := ToolConnection.Properties.returning_source path (by rfl) returning

/-- A2の分解から、この実返却の元要求を取り出す。 -/
theorem provenance : ∃ origin : Tools.Origin,
    origin.request = caller.origin.request ∧
    External.Runtime.ToolProtocol.Returning (Tools.agent received.module) (Tools.agent returned.module) 1 := by
  obtain ⟨origin, i, operation, started, evidence, result, ca, cb, ha, hb, ea, eb, ga, gb, oa, ob, ra, rb, source, value, current, agent, rest⟩ :=
    provenance_full
  exact ⟨origin, source.symm, agent⟩
end Thread

namespace Shared
open OperatorAgent.Core.Conversation
open OperatorAgent.AgentModule.Connection

/-- 具体Tool側の実Runtimeと共有Threadを、独立Assistantと同じ二会話の状態へ置く。 -/
def embed (s : ToolConnection.State OperatorAgent.Tool.Thread.Example.cfg policy rules) :
    OperatorAgent.Core.Conversation.State OperatorAgent.Core.Conversation.Example.thread policy rules :=
  ⟨{ agents := fun side => match side with
    | .left => s.module.formation.module.runtime
    | .right => Runtime.initial policy rules .succeeded ⟨1, 0⟩ [] }, s.resource⟩

/-- 返却後のOperatorと独立Assistantの会話対。 -/
def pair := (embed Thread.returned).pair
/-- 同じ返却後Runtimeと同じ追記後Threadを持つ親状態。 -/
def written : OperatorAgent.Core.Conversation.State OperatorAgent.Core.Conversation.Example.thread policy rules := embed Thread.returned
/-- 今回実際に追記されたOperatorのnote。 -/
def entry : OperatorAgent.ThreadDialogue.Entry := ⟨0, .operator, .note 77⟩
/-- 今回の追記より前に共有ThreadにあるEntry。 -/
def previous : OperatorAgent.ThreadDialogue.Entry := ⟨0, .assistant, .note 99⟩
/-- 同じThreadのlookupで得られる既存Entryと新Entry。 -/
def view : OperatorAgent.Thread.ThreadView OperatorAgent.ThreadDialogue.Entry Nat := ⟨0, false = true, [previous, entry]⟩

/-- 共有履歴に旧Entryと今回の新Entryが順に現れる。 -/
theorem actual_entry : written.shared.val.durable.entries = [previous, entry] := by
  exact OperatorAgent.Tool.Thread.Example.actual_entry

/-- 同じ返却後Threadの実lookupがこのviewを返す。 -/
theorem found : OperatorAgent.Core.Conversation.Example.thread.lookup written.shared (0 : Nat) = some view := rfl

/-- Assistantが共有Threadの内容を観測した状態。 -/
def observed : OperatorAgent.Core.Conversation.State OperatorAgent.Core.Conversation.Example.thread policy rules := withPair written (Connection.observe written.pair .right ((0 : Nat), [previous, entry]))
/-- この例では観測した新noteの本文77を提示要求に選ぶ。 -/
def item : Presentation (Nat × List OperatorAgent.ThreadDialogue.Entry) :=
  ⟨(0, [previous, entry]), ⟨0, .message ⟨77, 0⟩, .unclassified⟩⟩
/-- 観測内容に基づく要求を明示的に提示した状態。 -/
def presented : OperatorAgent.Core.Conversation.State OperatorAgent.Core.Conversation.Example.thread policy rules := withPair observed (Connection.present observed.pair .right item)
/-- この提示要求の参照はAssistantの既受付に存在しない。 -/
theorem fresh : ∀ old ∈ (presented.pair.agents .right).module.core.requests, old.ref ≠ item.request.ref := by
  simp [presented, observed, written, embed, withPair, Connection.present, Connection.observe,
    Runtime.initial, Flow.initial, Harness.Queue.initial]

/-- 提示済み要求をAssistant Moduleが受付した状態。 -/
def accepted : OperatorAgent.Core.Conversation.State OperatorAgent.Core.Conversation.Example.thread policy rules := withPair presented (Connection.accept presented.pair .right item fresh trivial)

/-- 左のRuntimeだけを置き換え、右のRuntimeを保持する。 -/
@[simp] theorem replace_left (a b c : Runtime.State policy rules) :
    Connection.replace (fun side => match side with | .left => a | .right => b) .left c =
      (fun side => match side with | .left => c | .right => b) := by
  funext side; cases side <;> rfl

/-- 同じ親状態で実call・同じ実append・実返却を通す。Tool内部段は親からstutter。 -/
theorem parent_path : OperatorAgent.Core.Conversation.Path OperatorAgent.Core.Conversation.Example.thread policy rules
    (fun side => (provision side).records) (fun side => (provision side).contract)
    (embed Thread.start) written := by
  have called : OperatorAgent.Core.Conversation.Step OperatorAgent.Core.Conversation.Example.thread policy rules
      (fun side => (provision side).records) (fun side => (provision side).contract)
      (embed Thread.start) (.module .left) (embed Thread.requested) := by
    simpa [embed, Thread.start, Thread.requested, Connection.atAgent, withPair,
      Tools.called, Runtime.progress] using
      (OperatorAgent.Core.Conversation.Step.agent (records := fun side => (provision side).records)
        (contracts := fun side => (provision side).contract) (embed Thread.start) .left _ _ (Thread.caller.run (p := provision .left)))
  have appended : OperatorAgent.Core.Conversation.Step OperatorAgent.Core.Conversation.Example.thread policy rules
      (fun side => (provision side).records) (fun side => (provision side).contract)
      (embed Thread.requested) .medium (embed Thread.appended) := by
    simpa [embed, Thread.appended, Thread.handed, Thread.requested, Tools.advance, withShared] using
      (OperatorAgent.Core.Conversation.Step.medium (embed Thread.requested) (.append (0 : Nat)) .other
        OperatorAgent.Tool.Thread.Example.after
        ⟨.append .operator 0 (.note 77), OperatorAgent.Tool.Thread.Example.native, rfl, rfl⟩)
  have returned : OperatorAgent.Core.Conversation.Step OperatorAgent.Core.Conversation.Example.thread policy rules
      (fun side => (provision side).records) (fun side => (provision side).contract)
      (embed Thread.appended) (.module .left) written := by
    have runtime : Runtime.Step policy rules (provision .left).records (provision .left).contract
        Thread.received.module.formation.module.runtime {} Thread.returned.module.formation.module.runtime :=
      .progress _ _ rfl (.toolResult 1) Thread.resultSession rfl
        (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)
    simpa [written, embed, Thread.returned, Thread.received, Thread.provided, Thread.appended,
      Thread.handed, Thread.requested, Thread.start, Tools.advance, Tools.returned,
      Connection.atAgent, withPair] using
      (OperatorAgent.Core.Conversation.Step.agent (records := fun side => (provision side).records)
        (contracts := fun side => (provision side).contract) (embed Thread.appended) .left _ _ runtime)
  exact .cons called (.cons appended (.cons returned (.nil _)))

/-- 同じThreadの観測・明示提示・受付を親経路で結ぶ。 -/
theorem observation_path : OperatorAgent.Core.Conversation.Path OperatorAgent.Core.Conversation.Example.thread policy rules (fun side => (provision side).records) (fun side => (provision side).contract) written accepted := by
  apply OperatorAgent.Core.Conversation.Path.cons (OperatorAgent.Core.Conversation.Step.observe written .right (0 : Nat) view found)
  apply OperatorAgent.Core.Conversation.Path.cons (OperatorAgent.Core.Conversation.Step.present observed .right item rfl)
  apply OperatorAgent.Core.Conversation.Path.cons (OperatorAgent.Core.Conversation.Step.accept presented .right item (List.mem_append_right _ (List.Mem.head _)) fresh trivial)
  exact .nil _

/-- 一つの親経路でcallから明示的なAssistant受付まで接続する。 -/
theorem full_path : OperatorAgent.Core.Conversation.Path OperatorAgent.Core.Conversation.Example.thread policy rules
    (fun side => (provision side).records) (fun side => (provision side).contract)
    (embed Thread.start) accepted := by
  have combine {a b c : OperatorAgent.Core.Conversation.State OperatorAgent.Core.Conversation.Example.thread policy rules}
      (left : OperatorAgent.Core.Conversation.Path OperatorAgent.Core.Conversation.Example.thread policy rules
        (fun side => (provision side).records) (fun side => (provision side).contract) a b)
      (right : OperatorAgent.Core.Conversation.Path OperatorAgent.Core.Conversation.Example.thread policy rules
        (fun side => (provision side).records) (fun side => (provision side).contract) b c) :
      OperatorAgent.Core.Conversation.Path OperatorAgent.Core.Conversation.Example.thread policy rules
        (fun side => (provision side).records) (fun side => (provision side).contract) a c := by
    induction left with
    | nil => exact right
    | cons step rest ih => exact .cons step (ih right)
  exact combine parent_path observation_path

/-- 同一modelを別instanceとして置き、書込み時には相手の会話を更新しない。 -/
theorem separated :
    ((embed Thread.start).pair.agents .left).session.selection ≠
      ((embed Thread.start).pair.agents .right).session.selection ∧
    (written.pair.agents .right).session.messages = [] ∧
    (presented.pair.agents .right).module.core.requests = [] ∧
    (accepted.pair.agents .left).session.messages = [23, 40, 1] := by decide

/-- 同じ観測と本文由来の受付、およびOperator履歴の保持を示す。 -/
theorem facts : observed.pair.observed .right = some item.source ∧
    item.source.2 = [previous, entry] ∧ item.request.body = .message ⟨77, 0⟩ ∧
    (accepted.pair.agents .right).module.core.requests = [item.request] ∧
    (accepted.pair.agents .left).session.messages = [23, 40, 1] := by
  exact ⟨rfl, rfl, rfl, rfl, rfl⟩
end Shared

/-- 両環境は同じRuntime/AgentSession型だが、同一instanceや履歴共有ではない。 -/
theorem same_model_separate_histories :
    (Worker.returned.module.formation.module.runtime : Runtime.State policy rules).session.messages = [23, 40, 11] ∧
    (OperatorAgent.Tool.Worker.Example.shownWorld.worker.formation.module.runtime : Runtime.State policy rules).session.messages = [10, 11] ∧
    (Thread.returned.module.formation.module.runtime : Runtime.State policy rules).session.messages = [23, 40, 1] ∧
    (Shared.accepted.pair.agents .right : Runtime.State policy rules).session.messages = [] :=
  ⟨rfl, rfl, rfl, rfl⟩

end OperatorAgent.AgentModule.Integration
