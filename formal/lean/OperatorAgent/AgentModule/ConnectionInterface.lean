import OperatorAgent.AgentModule.Interface
import External.Runtime.AgentBoundary

/-! # 同じModuleを別会話へ配置する接続の独立した対象外形

内部Flow・Thread・具体的な役割や席には依存しない。履歴非共有は値の不一致ではなく、
局所操作が他方を書き換えないことを指す。明示的に同じ値を提示することは許す。
-/
namespace OperatorAgent.AgentModule.Connection

open OperatorAgent.Harness.Queue

/-- 二つの配置を区別する論理的な側。人の席やAgentの内部IDではない。 -/
inductive Side where
  | left | right
  deriving DecidableEq, Repr

/-- 他方の配置。 -/
def Side.other : Side → Side
  | .left => .right
  | .right => .left

/-- 観測済みの材料と、それから明示的に提示する受付要求。 -/
structure Presentation (Payload : Type) where
  source : Payload
  request : Request

/-- 会話履歴・提示・Module受付を区別する親の観測。 -/
structure View (Payload : Type) where
  history : Side → List Nat
  module : Side → AgentModule.View
  observed : Side → Option Payload
  presented : Side → List (Presentation Payload)
  notices : Side → List Nat

/-- 局所操作・共有媒体・通知・内容観測・提示・受付は別の事象である。 -/
inductive Event (Payload : Type) where
  | module (side : Side)
  | medium
  | notice (side : Side) (reference : Nat)
  | observe (side : Side) (payload : Payload)
  | present (side : Side) (presentation : Presentation Payload)
  | accept (side : Side) (presentation : Presentation Payload)

/-- 親が要求する局所的な分離と受渡し。子の型や配線そのものから定義しない。 -/
structure Guarantees (before : View Payload) (event : Event Payload) (after : View Payload) : Prop where
  historyFrame : ∀ side, match event with
    | .module chosen => side ≠ chosen → after.history side = before.history side
    | _ => after.history side = before.history side
  moduleFrame : ∀ side, match event with
    | .module chosen | .accept chosen _ => side ≠ chosen → after.module side = before.module side
    | _ => after.module side = before.module side
  presentationFrame : ∀ side, match event with
    | .present chosen _ => side ≠ chosen → after.presented side = before.presented side
    | _ => after.presented side = before.presented side
  observedFrame : ∀ side, match event with
    | .observe chosen _ => side ≠ chosen → after.observed side = before.observed side
    | _ => after.observed side = before.observed side
  noticeFrame : ∀ side, match event with
    | .notice chosen _ => side ≠ chosen → after.notices side = before.notices side
    | _ => after.notices side = before.notices side
  noticed : ∀ side reference, event = .notice side reference →
    after.notices side = before.notices side ++ [reference]
  presentedSource : ∀ side item, event = .present side item →
    before.observed side = some item.source ∧ after.presented side = before.presented side ++ [item]
  acceptedSource : ∀ side item, event = .accept side item →
    item ∈ before.presented side ∧ (after.module side).held item.request

/-- 配線から独立した接続外形。Payloadの表現は接続環境が選ぶ。 -/
structure Interface (Payload : Type) where
  State : Type
  view : State → View Payload
  step : State → Event Payload → State → Prop

/-- 接続外形の対象部分の充足。進行や実runtime適合は含まない。 -/
def Satisfies (i : Interface Payload) : Prop :=
  ∀ {s event t}, i.step s event t → Guarantees (i.view s) event (i.view t)

namespace Peer

/-- 接続環境での役割。kindの違いを別Moduleモデルにはしない。 -/
inductive Role where
  | conductor
  | worker (kind : Nat)
  deriving DecidableEq, Repr

/-- 依頼と内部Agent応答の受渡し材料。Moduleの公開結果形式ではない。 -/
inductive Payload where
  | request (value : Request)
  | response (call value : Nat) (reason : External.Runtime.AgentBoundary.RunEnd)

/-- 役割と応答観測を含む親の独立観測。 -/
structure View where
  conversations : Connection.View Payload
  responses : Side → Ref → Option (Nat × External.Runtime.AgentBoundary.RunEnd)

/-- 受渡しは相手が保持した依頼／相手callの応答へ結び付く。業務上の成功は含まない。 -/
structure Guarantees (roles : Side → Role) (before : View) (event : Event Payload) (after : View) : Prop where
  separation : Connection.Guarantees before.conversations event after.conversations
  requestSource : ∀ side request, event = .observe side (.request request) →
    (before.conversations.module side.other).held request ∧
      roles side.other = .conductor ∧ ∃ kind, roles side = .worker kind
  responseSource : ∀ side call response reason, event = .observe side (.response call response reason) →
    before.responses side.other call = some (response, reason) ∧
      roles side = .conductor ∧ ∃ kind, roles side.other = .worker kind

/-- 役割付き親の独立外形。具体的な二Moduleの組には定義しない。 -/
structure Interface where
  State : Type
  view : State → View
  step : State → Event Payload → State → Prop

/-- 役割付きの依頼元・応答元保証を含む対象部分の充足。 -/
def Satisfies (i : Interface) (roles : Side → Role) : Prop :=
  ∀ {s event t}, i.step s event t → Guarantees roles (i.view s) event (i.view t)

end Peer

end OperatorAgent.AgentModule.Connection
