import «core».src.conductor.«transition-core».formal.Base

/-! # inbox payload の純粋な構築

境界値は解釈せずに渡す。候補 action の構築は lease、gate、hold、budget の判断でも、
外部の永続化や送信でもない。実行受理は `stepConductor` が所有する。
-/
namespace ConductorTransitionContract

/-- Durable inbox が永続化前に保持する item の識別子と opaque payload。 -/
structure InboxItem (ItemId Payload : Type) (isJsonSerializable : Payload → Prop) where
  id : ItemId
  payload : BoundaryPayload Payload isJsonSerializable

/-- pending item の opaque payload と hold 判定に必要な属性。 -/
structure InboxPending (Id Payload : Type) (isJsonSerializable : Payload → Prop) where
  item : InboxItem Id Payload isJsonSerializable
  exempt : Bool

/-- restart recovery 用 batch の ID と再開通知。 -/
structure InboxBatch (BatchId Payload : Type) (isJsonSerializable : Payload → Prop) where
  id : BatchId
  processResumeNotice : Option (BoundaryPayload Payload isJsonSerializable)

/-- payload 関連の候補 action。これ自体は実行受理を意味しない。 -/
inductive InboxAction (ItemId BatchId Payload : Type) (isJsonSerializable : Payload → Prop)
    (Attempt : Type := Nat) where
  | persistInboxItem (item : InboxItem ItemId Payload isJsonSerializable)
  | startInboxBatchSend (batchId : BatchId) (attempt : Attempt)
      (processResumeNotice : Option (BoundaryPayload Payload isJsonSerializable))

/-- 四種類の ID 射影から、既知の item を重複受理しないための判定を作る。 -/
def knownInboxItemId {Id : Type} [BEq Id] (accepting pending discarded : List Id)
    (memberships : List (List Id)) (id : Id) : Bool :=
  accepting.contains id || pending.contains id || discarded.contains id ||
    memberships.any (fun members => members.contains id)

/-- restart recovery の notice を保持する候補を構築する。 -/
def recoveryStartCandidate {ItemId BatchId Payload Attempt : Type} {isJsonSerializable : Payload → Prop}
    (batch : InboxBatch BatchId Payload isJsonSerializable) (attempt : Attempt) :
    InboxAction ItemId BatchId Payload isJsonSerializable Attempt :=
  .startInboxBatchSend batch.id attempt batch.processResumeNotice

end ConductorTransitionContract
