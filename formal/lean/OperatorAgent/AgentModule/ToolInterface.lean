import External.Runtime.ToolProtocol
import OperatorAgent.AgentModule.PresentationInterface

/-! # 同じAgentModuleのTool提供・要求・対応結果返却の独立外形

内部Runtimeの別名にしない。環境はTool構成を提供し、要求の受取経路を維持して
結果を返す。ModuleはAgent行為に由来する要求を渡し、同じ要求の結果だけをAgentへ返す。
通常の会話出力、結果の生成・受領・返却、最終応答を区別する局所安全性の契約。
-/
namespace OperatorAgent.AgentModule.Tool
open External.Runtime.ToolProtocol

/-- 要求後・引渡し後・環境結果生成後・Module受領後を分ける。操作成功の分類ではない。 -/
inductive Stage where
  | requested | handed | produced (value : Nat) | received (value : Nat)
  deriving DecidableEq, Repr

/-- 境界上の論理事象。route/positionは私的相関の証人で、公開照会APIではない。
produceは条件付き環境段であり、Moduleからの成功通知ではない。 -/
inductive Event where
  | provide (tools : List Nat)
  | request (request : Request)
  | handoff (request : Request)
  | produce (packet : Packet)
  | receive (packet : Packet)
  | returning (packet : Packet)
  | ordinary (output : Option Presentation.Output)
  deriving DecidableEq, Repr

/-- 外形の論理view。Agent側の提供と行為を、Harnessのpendingと区別する。
positionは発行位置の私的証人であり、Runtime/AgentSession状態を外形に埋め込まない。 -/
structure View where
  provided : Option (List Nat)
  agentAction : Option Call
  pending : Option (Request × Stage)
  position : Nat

/-- 環境の正しい受取経路を利用した場合にModuleが守る一段の責務。
解釈不能な行為、取消/復旧の分類、全要求の送達・終結をこの文面から決めない。 -/
def Guarantees (tools : List Nat) (before : View) (event : Event) (after : View) : Prop :=
  after.position = before.position + 1 ∧
  match event with
  | .provide supplied => supplied = tools ∧ before.provided = none ∧ after.provided = some supplied ∧
      after.pending = before.pending
  | .request request => before.provided = some tools ∧ request.call.tool ∈ tools ∧
      after.agentAction = some request.call ∧ after.pending = some (request, .requested) ∧
      request.route.position = before.position ∧ after.provided = before.provided
  | .handoff request => before.pending = some (request, .requested) ∧
      after.pending = some (request, .handed) ∧ after.provided = before.provided
  | .produce packet => before.pending = some (packet.source, .handed) ∧
      after.pending = some (packet.source, .produced packet.value) ∧ after.provided = before.provided
  | .receive packet => before.pending = some (packet.source, .produced packet.value) ∧
      after.pending = some (packet.source, .received packet.value) ∧ after.provided = before.provided
  | .returning packet => before.pending = some (packet.source, .received packet.value) ∧
      after.pending = none ∧ after.provided = before.provided
  | .ordinary _ => after.provided = before.provided ∧ after.pending = before.pending ∧
      after.agentAction = before.agentAction

/-- Tool関心事の外形。同じModuleの受付・成立・提示の外形を置き換えない。 -/
structure Interface where
  State : Type
  tools : List Nat
  view : State → View
  step : State → Event → State → Prop

/-- 真正性・相関・段階分離の局所充足。非空の往復例は具体接続側で別に示す。 -/
def Satisfies (i : Interface) : Prop :=
  ∀ {s event t}, i.step s event t → Guarantees i.tools (i.view s) event (i.view t)

end OperatorAgent.AgentModule.Tool
