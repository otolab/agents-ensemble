import «core».src.conductor.«transition-core».formal.Send

/-!
# conductor transition core の下部契約

この入口は send の局所契約と、inbox payload の受け渡しに関わる局所射影を公開する。実装との機械的な同値性や、上部 `Flow/Spec.lean` との
trace refinement は示さない。

`Wire.lean` は TypeScript codec に対応する JSON node table をモデル化する。
この reducer の一般化された `BoundaryPayload` は引き続き呼び出し側の述語と証拠を
受け取り、opaque 値の受け渡しだけを扱う。具体的な wire table については
`WirePayload` が wire の往復条件を述語に使う。TypeScript の validator や codec との
全入力についての同値性、wire から JavaScript 値への復元、producer と module の
接続はこの Lean 契約では証明しない。inbox の全 gate、永続化、外部送信も対象外。
-/

namespace ConductorTransitionContract

/--
Durable inbox が永続化前に保持する item の識別子と opaque payload。
TypeScript 側の item ID は `string`。この `Nat` との変換や同一性を保つ条件は
定義しておらず、Lean 内の比較だけでは境界 ID の対応を示さない（C）。
-/
structure InboxItem (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- item ID の `Nat` 射影。対応関係が未定義のため TypeScript の string ID とは照合できない。 -/
  id : Nat
  /-- reducer が内容を参照しない item payload。 -/
  payload : BoundaryPayload Payload isJsonSerializable

/--
restart recovery 用 batch のうち ID と再開通知だけを抜き出した射影。
TypeScript 側の batch ID は `string` だが、この射影の `Nat` との変換・同一性条件は
定義していない（C）。
-/
structure InboxBatch (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- batch ID の `Nat` 射影。TypeScript の string ID との対応は未定義。 -/
  id : Nat
  /-- 復元時に受け取り、restart recovery action にだけ渡す opaque 通知。 -/
  processResumeNotice : Option (BoundaryPayload Payload isJsonSerializable)

/--
inbox reducer の受理待ち・pending item・復元 batch の状態射影。
TypeScript の `hasItemId` が重複判定に使う `discardedItemIds`（discard tombstone）と
`batches[].itemIds` はこの state にない。Lean の受理判定を TypeScript と照合できるのは、
対象 ID がそれら二つの集合に含まれないという前提の範囲に限る。その前提が到達可能な
全状態で成り立つか、batch membership が独立した判定差を生むかは確認していない。
-/
structure InboxState (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 永続化結果を待つ item。 -/
  pendingAcceptances : List (InboxItem Payload isJsonSerializable)
  /-- commit 済みで dispatch を待つ item。 -/
  pendingItems : List (InboxItem Payload isJsonSerializable)
  /-- restart recovery notice を持つ復元 batch の射影。 -/
  deliveryUnknownBatch : Option (InboxBatch Payload isJsonSerializable)

/-- inbox reducer に対応する payload 受け渡しイベントの射影。 -/
inductive InboxEvent (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- item を永続化前の受理待ちにする。 -/
  | accept (item : InboxItem Payload isJsonSerializable)
  /-- 復元した delivery-unknown batch と通知を保持する。 -/
  | restoreDeliveryUnknown (batchId : Nat)
      (notice : Option (BoundaryPayload Payload isJsonSerializable))
  /-- restart recovery action の payload 受け渡しを表す。 -/
  | startRestartRecovery (batchId : Nat) (attempt : AttemptId)

/-- inbox reducer から実行層へ返す payload 関連 action の射影。 -/
inductive InboxAction (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- item を durable inbox に保存する要求。 -/
  | persistInboxItem (item : InboxItem Payload isJsonSerializable)
  /-- batch 送信要求。process resume notice は値がある場合だけ含める。 -/
  | startInboxBatchSend (batchId : Nat) (attempt : AttemptId)
      (processResumeNotice : Option (BoundaryPayload Payload isJsonSerializable))

/-- Inbox reducer の次状態と action 列。 -/
structure InboxTransition (Payload : Type) (isJsonSerializable : Payload → Prop) where
  /-- 次の reducer state。 -/
  state : InboxState Payload isJsonSerializable
  /-- 永続化または send の要求。 -/
  actions : List (InboxAction Payload isJsonSerializable)

/--
item ID が受理待ちまたは pending にあるかだけを判定する。
TypeScript の `hasItemId` はこの二集合に加え、`discardedItemIds` と
`batches[].itemIds` も照合する。従って TypeScript と重複判定を比べるには、
対象 ID が後者二集合にないことが事前条件になる（string / `Nat` の対応自体も未定義）。
discard 完了後の ID は TypeScript では tombstone により再取り込みを拒否するが、
この射影には tombstone がなく、その拒否を表現できない。オペレータはこの重複判定の差を
契約の見落とし（B）と裁定した（[Issue #955 の判断記録](https://github.com/otolab/agents-ensemble/issues/955#issuecomment-7306330534)）。
このパイロットでは Lean の状態・判定を拡張せず、未モデル化の事実を記録するにとどめる。
`batches[].itemIds` も射影にないが、そこだけで独立した差になる到達可能状態は未確認である。
-/
def inboxHasItemId {Payload : Type} {isJsonSerializable : Payload → Prop}
    (state : InboxState Payload isJsonSerializable) (itemId : Nat) : Bool :=
  state.pendingAcceptances.any (fun item => item.id == itemId) ||
    state.pendingItems.any (fun item => item.id == itemId)

/--
Inbox reducer の payload 受け渡し射影。accept では item 全体を保存 action に渡し、
restart recovery では復元 batch の通知を内容を見ずに action へ渡す。
accept の重複判定は pending acceptance / pending item のみを参照する。TypeScript の
`hasItemId` が参照する discard tombstone と batch membership はモデル化していないため、
両者を照合する場合は対象 ID がその集合にないことが前提となる。重複判定差はオペレータにより
B（Lean 契約側の見落とし）と裁定された（[Issue #955 の判断記録](https://github.com/otolab/agents-ensemble/issues/955#issuecomment-7306330534)）。
fresh ID の受理を示す guard は tombstone 後の再取り込み拒否を検証しない。このパイロットでは
モデルを拡張しておらず、batch membership が独立した差になる到達可能状態も未確認である。
retry budget、hold、batch の全状態遷移も省略している。
-/
def stepInbox {Payload : Type} {isJsonSerializable : Payload → Prop}
    (state : InboxState Payload isJsonSerializable)
    (event : InboxEvent Payload isJsonSerializable) :
    InboxTransition Payload isJsonSerializable :=
  match event with
  | .accept item =>
      if inboxHasItemId state item.id then
        { state := state, actions := [] }
      else
        { state := { state with pendingAcceptances := state.pendingAcceptances ++ [item] }
          actions := [.persistInboxItem item] }
  | .restoreDeliveryUnknown batchId notice =>
      let batch : InboxBatch Payload isJsonSerializable :=
        { id := batchId, processResumeNotice := notice }
      { state := { state with deliveryUnknownBatch := some batch }, actions := [] }
  | .startRestartRecovery batchId attempt =>
      match state.deliveryUnknownBatch with
      | some batch =>
          if batch.id == batchId then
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
