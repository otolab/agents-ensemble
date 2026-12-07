import «core».src.conductor.«transition-core».formal.Wire

/-!
# conductor transition core の下部契約

この契約は二つの reducer のうち、dispatch lease と inbox payload の受け渡しに
関わる局所射影を記述する。実装との機械的な同値性や、上部 `Flow/Spec.lean` との
trace refinement は示さない。

`Wire.lean` は TypeScript codec に対応する JSON node table をモデル化する。
この reducer の一般化された `BoundaryPayload` は引き続き呼び出し側の述語と証拠を
受け取り、opaque 値の受け渡しだけを扱う。具体的な wire table については
`WirePayload` が wire の往復条件を述語に使う。TypeScript の validator や codec との
全入力についての同値性、wire から JavaScript 値への復元、producer と module の
接続はこの Lean 契約では証明しない。inbox の全 gate、永続化、外部送信も対象外。
-/

namespace ConductorTransitionContract

/-- 呼び出し側が述語の証拠を渡す、不透明な境界値。 -/
structure BoundaryPayload (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- reducer が内容を解釈しない値。 -/
  value : Payload
  /-- 呼び出し側が選んだ述語の証拠。 -/
  serializabilityAssumption : isJsonSerializable value

/-- Lean の JSON decoder で往復できる wire table を有効とする。 -/
def WireValid (table : Wire.Table) : Prop :=
  match Wire.fromJson (Wire.toJson table) with
  | .ok decoded => decoded = table
  | .error _ => False

instance (table : Wire.Table) : Decidable (WireValid table) := by
  unfold WireValid
  split <;> infer_instance

/-- 具体的な JSON wire table に特化した payload。 -/
abbrev WirePayload := BoundaryPayload Wire.Table WireValid

/--
dispatch を開始する send lease の attempt ID。
TypeScript 側は `string` だが、この射影では `Nat` を使う。両表現の変換、
同一性を保つ対応、または一意性の条件は定義していない。`#guard` が比べるのは
`Nat` 上の値だけであり、TypeScript の ID と同じ意味だとは示さない（C）。
-/
abbrev AttemptId := Nat

/-- reducer が参照する dispatch gate と、opaque payload を持つ lease の射影。 -/
structure ConductorState (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 進行中 send lease。 -/
  lease : Option (AttemptId × BoundaryPayload Payload isJsonSerializable)
  /-- agent が send を受け付けられる状態か。 -/
  agentAvailable : Bool
  /-- 利用者確認待ちの gate。 -/
  attention : Bool
  /-- shutdown 後の新規 dispatch 禁止。 -/
  shutdown : Bool
  /-- durable inbox が dispatch を止めているか。 -/
  inboxBlocked : Bool

/-- Conductor reducer に関係する send 要求の入力射影。 -/
inductive ConductorEvent (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- send payload は内容を調べず lease と action へ引き継ぐ。 -/
  | sendRequested (attempt : AttemptId)
      (payload : BoundaryPayload Payload isJsonSerializable)

/-- Conductor reducer が実行層へ返す send action の射影。 -/
inductive ConductorAction (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 外部 send の開始要求。実際の呼び出し・結果は実行層の責務。 -/
  | startSend (attempt : AttemptId)
      (payload : BoundaryPayload Payload isJsonSerializable)

/-- Conductor reducer の次状態と action 列。 -/
structure ConductorTransition (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 次の reducer state。 -/
  state : ConductorState Payload isJsonSerializable
  /-- 実行層への要求。 -/
  actions : List (ConductorAction Payload isJsonSerializable)

/-- send 要求を受け付けられるかを、この契約で扱う gate に限って判定する。 -/
def canDispatch {Payload : Type} {isJsonSerializable : Payload → Prop}
    (state : ConductorState Payload isJsonSerializable) : Bool :=
  state.lease.isNone && state.agentAvailable && !state.attention &&
    !state.shutdown && !state.inboxBlocked

/-- send 要求を lease と action に反映する同期遷移。 -/
def stepConductor {Payload : Type} {isJsonSerializable : Payload → Prop}
    (state : ConductorState Payload isJsonSerializable)
    (event : ConductorEvent Payload isJsonSerializable) :
    ConductorTransition Payload isJsonSerializable :=
  match event with
  | .sendRequested attempt payload =>
      if canDispatch state then
        { state := { state with lease := some (attempt, payload) }
          actions := [.startSend attempt payload] }
      else
        { state := state, actions := [] }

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
