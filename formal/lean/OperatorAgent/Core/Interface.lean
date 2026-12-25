import OperatorAgent.AgentModule.ConnectionInterface

/-! # operator-agent 本体の外形（骨組み）

二つの独立した会話と共有スレッドを用いて協働する本体の置き場。
人は operator と対話し、人以外の入力は基本的に assistant が受け、
conductor への依頼・返答の手段も assistant 側にある。
意思決定者の選択や応答は保証せず、各手段の提供と実際の判断を区別する。
従来のInterfaceは骨組みとして保存し、Conversationに二会話と共有媒体の独立した
稼働中対象外形を置く。公開開始・結果提供・実runtimeへの接続は未完成。 -/
namespace OperatorAgent.Core

/-- 本体の独立した仮定と保証の置き場。 -/
structure Interface where
  /-- runtime・保存・外部接続先に必要な条件。 -/
  assumptions : Prop
  /-- 対話・再開・失敗の識別など本体に期待する約束。 -/
  guarantees : Prop

namespace Conversation

open OperatorAgent.AgentModule.Connection

/-- 二会話の対象観測と、どちらのLLM履歴でもない共有媒体の履歴。 -/
structure View (ThreadId Entry : Type) where
  conversations : AgentModule.Connection.View (ThreadId × List Entry)
  shared : List (ThreadId × Entry)

/-- 親の独立した局所保証。通知先行は内容観測の条件にしない。
Threadの書込みと会話の入力提示・Module受付・prompt実行は別である。 -/
structure Guarantees [DecidableEq ThreadId] (before : View ThreadId Entry)
    (event : Event (ThreadId × List Entry)) (after : View ThreadId Entry) : Prop where
  separation : AgentModule.Connection.Guarantees before.conversations event after.conversations
  sharedPrefix : ∃ suffix, after.shared = before.shared ++ suffix
  observedContent : ∀ side payload, event = .observe side payload →
    payload.2 = before.shared.filterMap (fun (id, entry) => if id = payload.1 then some entry else none)

/-- 共有媒体と二会話を持つ親外形。具体的なModuleやThreadの組には定義しない。 -/
structure Interface (ThreadId Entry : Type) where
  State : Type
  view : State → View ThreadId Entry
  step : State → Event (ThreadId × List Entry) → State → Prop

/-- この段階で扱う独立外形の対象部分の充足。 -/
def Satisfies [DecidableEq ThreadId] (i : Interface ThreadId Entry) : Prop :=
  ∀ {s event t}, i.step s event t → Guarantees (i.view s) event (i.view t)

end Conversation

end OperatorAgent.Core
