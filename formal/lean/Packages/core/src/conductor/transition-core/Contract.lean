import «core».src.conductor.«transition-core».formal.Send
import «core».src.conductor.«transition-core».formal.Hold
import «core».src.conductor.«transition-core».formal.InboxBudget

/-!
# conductor transition core の下部契約

この入口は send・reconnect、dispatch hold の局所契約と、inbox payload の受け渡しに関わる局所射影を公開する。実装との機械的な同値性や、上部 `Flow/Spec.lean` との
trace refinement は示さない。

`Wire.lean` は TypeScript codec に対応する JSON node table をモデル化する。
この reducer の一般化された `BoundaryPayload` は引き続き呼び出し側の述語と証拠を
受け取り、opaque 値の受け渡しだけを扱う。具体的な wire table については
`WirePayload` が wire の往復条件を述語に使う。TypeScript の validator や codec との
全入力についての同値性、wire から JavaScript 値への復元、producer と module の
接続はこの Lean 契約では証明しない。`stepConductor` は inbox gate / budget の局所 helper を
同じ state の lease・hold・lifecycle と接続する。一方、下記の payload / 受理射影 `stepInbox` は
まだ別であり、同じ state への合流は未完了。永続化、実行層との接続と外部送信は対象外。
-/

namespace ConductorTransitionContract

/--
Durable inbox が永続化前に保持する item の識別子と opaque payload。
ID の具体型は呼び出し側が選ぶ。型の一般化だけでは実際の境界との同一性対応を示さない。
-/
structure InboxItem (ItemId Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 呼び出し側が指定する item ID。 -/
  id : ItemId
  /-- reducer が内容を参照しない item payload。 -/
  payload : BoundaryPayload Payload isJsonSerializable

/-- restart recovery 用 batch のうち ID と再開通知だけを抜き出した射影。 -/
structure InboxBatch (BatchId Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 呼び出し側が指定する batch ID。 -/
  id : BatchId
  /-- 復元時に受け取り、restart recovery action にだけ渡す opaque 通知。 -/
  processResumeNotice : Option (BoundaryPayload Payload isJsonSerializable)

/-- 重複判定に必要な batch の member ID の射影。batch の他の状態は扱わない。 -/
structure InboxBatchMembership (ItemId : Type) where
  /-- batch に記録された item ID。 -/
  itemIds : List ItemId

/--
inbox reducer の受理待ち・pending item・重複判定履歴と復元通知の状態射影。
tombstone や membership の生成・保存・復元はこの局所契約の外にある。
-/
structure InboxState (ItemId BatchId Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 永続化結果を待つ item。 -/
  pendingAcceptances : List (InboxItem ItemId Payload isJsonSerializable)
  /-- commit 済みで dispatch を待つ item。 -/
  pendingItems : List (InboxItem ItemId Payload isJsonSerializable)
  /-- 破棄済みとして呼び出し側が保持する ID。 -/
  discardedItemIds : List ItemId
  /-- 重複判定に使う各 batch の membership。 -/
  batches : List (InboxBatchMembership ItemId)
  /-- restart recovery notice を持つ復元 batch の射影。membership とは別の局所射影。 -/
  deliveryUnknownBatch : Option (InboxBatch BatchId Payload isJsonSerializable)

/-- inbox reducer に対応する payload 受け渡しイベントの射影。 -/
inductive InboxEvent (ItemId BatchId Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- item を永続化前の受理待ちにする。 -/
  | accept (item : InboxItem ItemId Payload isJsonSerializable)
  /-- 復元した delivery-unknown batch と通知を保持する。 -/
  | restoreDeliveryUnknown (batchId : BatchId)
      (notice : Option (BoundaryPayload Payload isJsonSerializable))
  /-- restart recovery action の payload 受け渡しを表す。 -/
  | startRestartRecovery (batchId : BatchId) (attempt : AttemptId)

/-- inbox reducer から実行層へ返す payload 関連 action の射影。 -/
inductive InboxAction (ItemId BatchId Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- item を durable inbox に保存する要求。 -/
  | persistInboxItem (item : InboxItem ItemId Payload isJsonSerializable)
  /-- batch 送信要求。process resume notice は値がある場合だけ含める。 -/
  | startInboxBatchSend (batchId : BatchId) (attempt : AttemptId)
      (processResumeNotice : Option (BoundaryPayload Payload isJsonSerializable))

/-- Inbox reducer の次状態と action 列。 -/
structure InboxTransition (ItemId BatchId Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 次の reducer state。 -/
  state : InboxState ItemId BatchId Payload isJsonSerializable
  /-- 永続化または send の要求。 -/
  actions : List (InboxAction ItemId BatchId Payload isJsonSerializable)

/--
item ID を受理待ち、pending、discard tombstone、各 batch の membership で照合する。
#955 で B と裁定された tombstone の欠落を反映する。これらの状態が実際に保存・復元され、
TS の状態に対応することは、この判定だけでは示さない。
-/
def inboxHasItemId {ItemId BatchId Payload : Type} [DecidableEq ItemId]
    {isJsonSerializable : Payload → Prop}
    (state : InboxState ItemId BatchId Payload isJsonSerializable) (itemId : ItemId) : Bool :=
  state.pendingAcceptances.any (fun item => decide (item.id = itemId)) ||
    state.pendingItems.any (fun item => decide (item.id = itemId)) ||
    state.discardedItemIds.any (fun id => decide (id = itemId)) ||
    state.batches.any (fun batch => batch.itemIds.any (fun id => decide (id = itemId)))

/--
Inbox reducer の payload 受け渡し射影。accept は四箇所に ID がない場合だけ保存を要求し、
restart recovery は復元 batch の通知を内容を見ずに action へ渡す。
復元通知と membership は別の射影であり、この遷移は membership や tombstone を生成しない。
retry budget、hold、discard 操作、batch の全状態遷移、永続化は扱わない。
-/
def stepInbox {ItemId BatchId Payload : Type} [DecidableEq ItemId] [DecidableEq BatchId]
    {isJsonSerializable : Payload → Prop}
    (state : InboxState ItemId BatchId Payload isJsonSerializable)
    (event : InboxEvent ItemId BatchId Payload isJsonSerializable) :
    InboxTransition ItemId BatchId Payload isJsonSerializable :=
  match event with
  | .accept item =>
      if inboxHasItemId state item.id then
        { state := state, actions := [] }
      else
        { state := { state with pendingAcceptances := state.pendingAcceptances ++ [item] }
          actions := [.persistInboxItem item] }
  | .restoreDeliveryUnknown batchId notice =>
      let batch : InboxBatch BatchId Payload isJsonSerializable :=
        { id := batchId, processResumeNotice := notice }
      { state := { state with deliveryUnknownBatch := some batch }, actions := [] }
  | .startRestartRecovery batchId attempt =>
      match state.deliveryUnknownBatch with
      | some batch =>
          if batch.id = batchId then
            { state := state
              actions := [.startInboxBatchSend batch.id attempt batch.processResumeNotice] }
          else
            { state := state, actions := [] }
      | none => { state := state, actions := [] }

/-- Operator batch occurrence の局所射影。位置は attempt 内のみで永続 ID ではない。 -/
inductive OperatorStartMember where
  | user (position : Nat)
  | report (position : Nat) (conductorId : Nat) (reportId : Option Nat)
  deriving DecidableEq, Repr

/-- normal / durable-inbox lease の区別を含む開始 marker 射影。 -/
structure OperatorMarkerState where
  /-- attempt と、durable inbox の lease かどうか。 -/
  lease : Option (AttemptId × Bool)
  /-- local marker の attempt。 -/
  started : Option AttemptId
  deriving DecidableEq, Repr

/-- owner と source は局所 fixture の `Nat`。TS string ID との変換は未定義。 -/
structure OperatorMarker where
  attempt : AttemptId
  source : Nat
  members : List OperatorStartMember
  deriving DecidableEq, Repr

/-- 開始 marker の state と、順序を保った一つの observation。 -/
structure OperatorMarkerTransition where
  state : OperatorMarkerState
  observations : List OperatorMarker
  deriving DecidableEq, Repr

/--
matching non-inbox lease だけを更新し、DTO をそのまま返す局所遷移。
同じ marker の再入力は observation を再生成する。実 `agent.send` の呼出し、
外部受理、例外、停止、永続化、Flow の `dispatched` との対応は扱わない。
-/
def stepOperatorMarker (state : OperatorMarkerState) (marker : OperatorMarker) :
    OperatorMarkerTransition :=
  match state.lease with
  | some (attempt, false) =>
      if attempt == marker.attempt then
        { state := { state with started := some marker.attempt }, observations := [marker] }
      else { state := state, observations := [] }
  | _ => { state := state, observations := [] }

end ConductorTransitionContract
