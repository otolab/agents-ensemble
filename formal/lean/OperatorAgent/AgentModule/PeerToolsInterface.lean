import OperatorAgent.AgentModule.ConnectionInterface
import OperatorAgent.AgentModule.ToolInterface

/-! # Agentが生成した依頼を別会話のWorkerへ渡す独立した親外形

既存Peerの「Conductorの保持入力が元」という前提を再利用しない。
固定解釈/resolverと、実Tool要求・引渡しから作った明示的受付内容を結ぶ。
実応答をTool結果へ接続する対象部分を含むが、必達・全要求の同期政策は含まない。
-/
namespace OperatorAgent.AgentModule.PeerTools
open Connection
open External.Runtime.ToolProtocol

/-- Agentの論理kind/body指定と、環境による実配置解決は開始前に固定する。 -/
structure Routing where
  roles : Side → Peer.Role
  meaning : Call → Option (Nat × Nat)
  resolve : Nat → Option Side

/-- 解決した依頼内容。参照は受付occurrenceのためで、Agent本文とは分ける。 -/
structure Destination where
  worker : Side
  kind : Nat
  body : Nat
  reference : Nat
  deriving DecidableEq

/-- 同じ元要求と実宛先を伴う境界上の材料。内部Invocationを外形にしない。 -/
structure Delivery where
  source : Side
  request : Request
  destination : Destination
  deriving DecidableEq

/-- 解釈済み本文だけから受付要求を作る。元の保持入力を複写しない。 -/
def Delivery.message (d : Delivery) : Harness.Queue.Request :=
  ⟨d.destination.reference, .message ⟨d.destination.body, 0⟩, .unclassified⟩
/-- 内容観測と明示提示で同じ材料を使う。 -/
def Delivery.item (d : Delivery) : Connection.Presentation Peer.Payload :=
  ⟨.request d.message, d.message⟩

/-- 実提示の境界occurrence。内部Receipt/Invocationは公開しない。 -/
structure Reply where
  delivery : Delivery
  position : Nat
  value : Nat
  reason : External.Runtime.AgentBoundary.RunEnd

/-- 観測材料の参照は元配送の受付参照で、Runtime台帳のcallではない。 -/
def Reply.payload (r : Reply) : Peer.Payload :=
  .response r.delivery.destination.reference r.value r.reason

/-- 捕捉と実引渡しを区別する。受付・発行も別の事象。 -/
inductive Event where
  | child (side : Side) (event : Tool.Event)
  | capture (side : Side) (request : Request)
  | dispatch (delivery : Delivery)
  | present (delivery : Delivery)
  | accept (delivery : Delivery)
  | issue (delivery : Delivery)
  | showReply (reply : Reply)
  | observeReply (reply : Reply)
  | result (reply : Reply)

/-- 共通Connectionの関心事への射影。 -/
def Event.connection : Event → Connection.Event Peer.Payload
  | .child side _ | .capture side _ => .module side
  | .dispatch d => .observe d.destination.worker d.item.source
  | .present d => .present d.destination.worker d.item
  | .accept d => .accept d.destination.worker d.item
  | .issue d => .module d.destination.worker
  | .showReply r => .module r.delivery.destination.worker
  | .observeReply r => .observe r.delivery.source r.payload
  | .result r => .module r.delivery.source

/-- Runtimeや具体配置構造を持たない論理view。 -/
structure View where
  conversations : Connection.View Peer.Payload
  tools : Side → Tool.View
  captured : Side → Request → Prop
  replyCaptured : Reply → Prop
  replyObserved : Reply → Prop

/-- 共通分離に加え、捕捉元とAgent指定kind/bodyと実宛先を接続する。 -/
structure Guarantees (routing : Routing) (before : View) (event : Event) (after : View) : Prop where
  separation : Connection.Guarantees before.conversations event.connection after.conversations
  requestSource : ∀ d, event = .dispatch d → before.captured d.source d.request ∧
    (before.tools d.source).pending = some (d.request, .requested) ∧
    (after.tools d.source).pending = some (d.request, .handed) ∧
    routing.meaning d.request.call = some (d.destination.kind, d.destination.body) ∧
    routing.resolve d.destination.kind = some d.destination.worker ∧
    routing.roles d.source = .conductor ∧
    routing.roles d.destination.worker = .worker d.destination.kind
  replyObservation : ∀ r, event = .observeReply r → before.replyCaptured r ∧ after.replyObserved r
  resultSource : ∀ r, event = .result r → before.replyObserved r ∧
    (before.tools r.delivery.source).pending = some (r.delivery.request, .handed) ∧
    (after.tools r.delivery.source).pending = some (r.delivery.request, .produced r.value)
  replyCapture : ∀ r, event = .showReply r → after.replyCaptured r ∧
    (after.tools r.delivery.destination.worker).position = r.position + 1

/-- 同じModule群の親が満たす、配線から独立した対象部分。 -/
structure Interface where
  State : Type
  view : State → View
  step : State → Event → State → Prop

/-- 各実親事象が独立した生成依頼契約を守る。 -/
def Satisfies (i : Interface) (routing : Routing) : Prop :=
  ∀ {s event t}, i.step s event t → Guarantees routing (i.view s) event (i.view t)
end OperatorAgent.AgentModule.PeerTools
