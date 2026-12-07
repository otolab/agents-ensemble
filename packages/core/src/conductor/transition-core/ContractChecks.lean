import core.src.conductor.«transition-core».Contract

/-!
一般化された opaque payload の受け渡しと、具体的な wire table の例を確認する。
Nat fixture の predicate は引き続き `True` であり JSON 互換性を示さない。
wire fixture の判定も個別例であり、TypeScript との全入力同値性の証明ではない。
-/

namespace ConductorTransitionContractChecks

open ConductorTransitionContract

/-- fixture 用のシリアライズ可能性仮定。JSON 互換性を検査しない。 -/
def fixtureAssumption (_ : Nat) : Prop := True

/-- 契約上の仮定を添えた fixture payload を作る。 -/
def fixturePayload (value : Nat) : BoundaryPayload Nat fixtureAssumption :=
  { value := value, serializabilityAssumption := True.intro }

/-- send action 列から opaque payload の値を取り出す。 -/
def sentPayloads
    (actions : List (ConductorAction Nat fixtureAssumption)) : List Nat :=
  actions.filterMap fun
    | .startSend _ payload => some payload.value
    | .startReconnect _ => none

/-- send action へ渡された attempt ID を取り出す。 -/
def sentAttempts
    (actions : List (ConductorAction Nat fixtureAssumption)) : List AttemptId :=
  actions.filterMap fun
    | .startSend attempt _ => some attempt
    | .startReconnect _ => none

/-- すべての dispatch gate が開いた初期 state。 -/
def readyConductor : ConductorState Nat fixtureAssumption :=
  { lease := none
    agentAvailable := true
    attentionAttempt := none
    shutdown := false
    inboxBlocked := false }

/-- send 要求の opaque payload は lease と action の両方に保たれる。 -/
def sendRequestResult :=
  stepConductor readyConductor (.sendRequested 7 (fixturePayload 41))

#guard match sendRequestResult.state.lease with
  | some (.send attempt payload) => attempt == 7 && payload.value == 41
  | _ => false
#guard sentAttempts sendRequestResult.actions == [7]
#guard sentPayloads sendRequestResult.actions == [41]

/-- 開始・結果・確認の固定有限例。分類は外部からの入力である。 -/
def sendStarted := stepConductor sendRequestResult.state (.sendStarted 7 (fixturePayload 5))
def success := stepConductor sendStarted.state (.sendResult 7 .completed true none none)
def failed := stepConductor sendStarted.state (.sendResult 7 .failed true none none)
def unknown := stepConductor sendStarted.state (.sendResult 7 .unknown true none none)
def earlyResult := stepConductor sendRequestResult.state (.sendResult 7 .unknown true none none)
def staleResult := stepConductor sendStarted.state (.sendResult 8 .failed true none none)
def staleConfirm := stepConductor failed.state (.recoveryConfirm 8)
def matchingConfirm := stepConductor failed.state (.recoveryConfirm 7)
def activeConfirm := stepConductor { sendStarted.state with attentionAttempt := some 7 } (.recoveryConfirm 7)

#guard sendStarted.state.started == some 7
#guard sendStarted.observations.length == 1
#guard success.state.lease.isNone && success.state.attentionAttempt.isNone
#guard success.state.lastResult == some (7, .completed)
#guard failed.state.lease.isNone && failed.state.attentionAttempt == some 7
#guard failed.state.lastResult == some (7, .failed)
#guard unknown.state.lease.isNone && unknown.state.attentionAttempt == some 7
#guard unknown.state.lastResult == some (7, .unknown)
#guard earlyResult.state.lease.isNone && earlyResult.state.started.isNone
#guard match earlyResult.observations with
  | [.result attempt .unknown none] => attempt == 7
  | _ => false
#guard staleResult.state.lease.isSome && staleResult.observations.isEmpty
#guard staleConfirm.state.attentionAttempt == some 7
#guard matchingConfirm.state.attentionAttempt.isNone
#guard activeConfirm.state.attentionAttempt == some 7

/--
明示 reconnect と、相関を仮定しない外部 availability 更新の有限例。
attention 維持と send action を返さないことは現行の決定に対応する検査であり、
将来の意図を固定するものではない。見直しは Issue #1057 で議論中。
-/
def reconnectStart := stepConductor { readyConductor with agentAvailable := false, attentionAttempt := some 7 } (.reconnectRequested 8)
def reconnectSuccess := stepConductor reconnectStart.state (.reconnectResult 8 true)
def reconnectFailure := stepConductor reconnectStart.state (.reconnectResult 8 false)
def reconnectStale := stepConductor reconnectStart.state (.reconnectResult 9 true)
def reconnectRejected := stepConductor sendStarted.state (.reconnectRequested 8)
def autoDuringSend := stepConductor sendStarted.state (.availabilityUpdated false)
def autoDuringReconnect := stepConductor reconnectStart.state (.availabilityUpdated true)
def failureAfterAuto := stepConductor autoDuringReconnect.state (.reconnectResult 8 false)
def autoAfterFailure := stepConductor reconnectFailure.state (.availabilityUpdated true)
def secondReconnect := stepConductor reconnectSuccess.state (.reconnectRequested 9)
def oldResult := stepConductor secondReconnect.state (.reconnectResult 8 false)
def autoAfterSuccess := stepConductor reconnectSuccess.state (.availabilityUpdated false)
def blockedSend := stepConductor reconnectStart.state (.sendRequested 10 (fixturePayload 5))
def blockedReconnect := stepConductor { readyConductor with shutdown := true } (.reconnectRequested 8)
def confirmDuringReconnect := stepConductor reconnectStart.state (.recoveryConfirm 7)
def confirmAfterReconnect := stepConductor reconnectSuccess.state (.recoveryConfirm 7)

#guard match reconnectStart.actions with
  | [.startReconnect attempt] => attempt == 8 && reconnectStart.state.attentionAttempt == some 7
  | _ => false
#guard reconnectSuccess.state.agentAvailable && reconnectSuccess.state.lease.isNone && reconnectSuccess.state.attentionAttempt == some 7
#guard !reconnectFailure.state.agentAvailable && reconnectFailure.state.lease.isNone && reconnectFailure.state.attentionAttempt == some 7
#guard reconnectStale.state.lease.isSome && !reconnectStale.state.agentAvailable && reconnectStale.observations.isEmpty
#guard reconnectRejected.state.lease.isSome && reconnectRejected.actions.isEmpty
#guard !autoDuringSend.state.agentAvailable && autoDuringSend.state.lease.isSome && autoDuringSend.state.started == some 7 && autoDuringSend.actions.isEmpty
#guard autoDuringReconnect.state.agentAvailable && autoDuringReconnect.state.lease.isSome && autoDuringReconnect.state.attentionAttempt == some 7
#guard !failureAfterAuto.state.agentAvailable && failureAfterAuto.state.lease.isNone
#guard autoAfterFailure.state.agentAvailable && autoAfterFailure.state.lease.isNone
#guard !autoAfterSuccess.state.agentAvailable && autoAfterSuccess.state.attentionAttempt == some 7
#guard blockedSend.actions.isEmpty && blockedSend.state.lease.isSome
#guard blockedReconnect.actions.isEmpty && blockedReconnect.state.lease.isNone
#guard confirmDuringReconnect.state.attentionAttempt == some 7 && confirmDuringReconnect.state.lease.isSome
#guard !canDispatch reconnectSuccess.state && canDispatch confirmAfterReconnect.state
#guard confirmAfterReconnect.state.agentAvailable && confirmAfterReconnect.state.attentionAttempt.isNone
#guard match reconnectSuccess.observations, reconnectFailure.observations with
  | [.reconnectResult 8 true], [.reconnectResult 8 false] => true
  | _, _ => false
#guard match oldResult.state.lease with
  | some (.reconnect attempt) => attempt == 9 && oldResult.state.agentAvailable && oldResult.observations.isEmpty
  | _ => false

/-- shutdown 中は send action を返さず state を変えない。 -/
def shutdownConductor : ConductorState Nat fixtureAssumption :=
  { readyConductor with shutdown := true }

def blockedSendResult :=
  stepConductor shutdownConductor (.sendRequested 8 (fixturePayload 42))

#guard blockedSendResult.state.shutdown
#guard blockedSendResult.actions.isEmpty

/--
空の inbox state に新規 ID 11 を渡したときの受理と payload pass-through。
この例だけでは TypeScript の重複判定との一致を示さない。
-/
def inboxItem : InboxItem Nat Nat fixtureAssumption :=
  { id := 11, payload := fixturePayload 23 }

/-- item 受理の遷移結果。 -/
def acceptedInboxItem :=
  let empty : InboxState Nat Nat Nat fixtureAssumption :=
    { pendingAcceptances := [], pendingItems := [], discardedItemIds := [], batches := [],
      deliveryUnknownBatch := none }
  stepInbox empty (.accept inboxItem)

/-- item 列から payload の値を取り出す。 -/
def itemPayloads {ItemId : Type} (items : List (InboxItem ItemId Nat fixtureAssumption)) : List Nat :=
  items.map fun item => item.payload.value

/-- 永続化 action 列から item payload の値を取り出す。 -/
def persistedPayloads {ItemId BatchId : Type}
    (actions : List (InboxAction ItemId BatchId Nat fixtureAssumption)) : List Nat :=
  actions.filterMap fun
    | .persistInboxItem item => some item.payload.value
    | .startInboxBatchSend _ _ _ => none

#guard itemPayloads acceptedInboxItem.state.pendingAcceptances == [23]
#guard persistedPayloads acceptedInboxItem.actions == [23]

/-- String ID を使った、tombstone と membership のない基本状態。 -/
def stringInbox : InboxState String String Nat fixtureAssumption :=
  { pendingAcceptances := [], pendingItems := [], discardedItemIds := [], batches := [],
    deliveryUnknownBatch := none }

/-- 同じ payload を異なる ID で受理する例。 -/
def stringItem (id : String) : InboxItem String Nat fixtureAssumption :=
  { id := id, payload := fixturePayload 23 }

/-- tombstone にある ID の受理要求。 -/
def tombstoneRejected :=
  stepInbox { stringInbox with discardedItemIds := ["old"] } (.accept (stringItem "old"))

/-- tombstone があっても別の fresh ID は受理する。 -/
def tombstoneFreshAccepted :=
  stepInbox { stringInbox with discardedItemIds := ["old"] } (.accept (stringItem "new"))

#guard tombstoneRejected.state.pendingAcceptances.isEmpty
#guard tombstoneRejected.state.discardedItemIds == ["old"]
#guard tombstoneRejected.actions.isEmpty
#guard (tombstoneFreshAccepted.state.pendingAcceptances.map (·.id)) == ["new"]
#guard persistedPayloads tombstoneFreshAccepted.actions == [23]

/-- 他の三箇所にないが、batch の member にある ID の受理要求。 -/
def batchMemberRejected :=
  stepInbox { stringInbox with batches := [{ itemIds := ["member"] }] }
    (.accept (stringItem "member"))

/-- batch があっても別の fresh ID は受理する。 -/
def batchFreshAccepted :=
  stepInbox { stringInbox with batches := [{ itemIds := ["member"] }] }
    (.accept (stringItem "new"))

#guard batchMemberRejected.state.pendingAcceptances.isEmpty
#guard (batchMemberRejected.state.batches.map (·.itemIds)) == [["member"]]
#guard batchMemberRejected.actions.isEmpty
#guard (batchFreshAccepted.state.pendingAcceptances.map (·.id)) == ["new"]
#guard persistedPayloads batchFreshAccepted.actions == [23]

/-- restart recovery action 列から process resume notice の値を取り出す。 -/
def resumedNotices (actions : List (InboxAction Nat Nat Nat fixtureAssumption)) : List Nat :=
  actions.filterMap fun
    | .persistInboxItem _ => none
    | .startInboxBatchSend _ _ notice => notice.map fun payload => payload.value

/-- 復元時に受け取った opaque notice は restart recovery action に保たれる。 -/
def recoveryNoticeResult :=
  let initial : InboxState Nat Nat Nat fixtureAssumption :=
    { pendingAcceptances := [], pendingItems := [], discardedItemIds := [], batches := [],
      deliveryUnknownBatch := none }
  let restored := stepInbox initial (.restoreDeliveryUnknown 19 (some (fixturePayload 31)))
  stepInbox restored.state (.startRestartRecovery 19 9)

#guard resumedNotices recoveryNoticeResult.actions == [31]

/-- 孤立 surrogate の key、undefined と負のゼロを含む fixture。 -/
def wireFixture : Wire.Table :=
  { root := 0, nodes := #[
      .object .null #[ (#[55296], 1), (#[120], 2), (#[121], 3) ],
      .string #[56320], .undefined, .negativeZero ] }

#guard match Wire.fromJson (Wire.toJson wireFixture) with
  | .ok result => result == wireFixture
  | .error _ => false
#guard match Wire.fromJson (Wire.toJson { root := 0, nodes := #[.array #[0]] }) with
  | .error _ => true
  | .ok _ => false
#guard match Wire.fromJson (Wire.toJson { root := 0, nodes := #[.null, .null] }) with
  | .error _ => true
  | .ok _ => false

/-- 有効 wire payload を受理できる状態。 -/
def concreteReady : ConductorState Wire.Table WireValid :=
  { lease := none, agentAvailable := true, attentionAttempt := none, shutdown := false,
    inboxBlocked := false }

/-- 有効な wire payload は send 後の lease に保持される。 -/
theorem concreteSendRetains (payload : WirePayload) :
    ((stepConductor concreteReady (.sendRequested 7 payload)).state.lease.map
      fun lease => match lease with
        | .send _ p => p.value
        | .reconnect _ => payload.value) = some payload.value := by
  rfl

/-- TS の marker test に対応する、順序付き occurrence の有限例。 -/
def markerFixture : OperatorMarker :=
  { attempt := 1, source := 2,
    members := [.user 0, .report 1 3 (some 4), .report 2 3 none] }
def markerLease : OperatorMarkerState := { lease := some (1, false), started := none }
def marked := stepOperatorMarker markerLease markerFixture
#guard marked.state.started == some 1
#guard marked.observations == [markerFixture]
#guard (stepOperatorMarker marked.state markerFixture).observations == [markerFixture]
#guard (stepOperatorMarker { lease := some (2, false), started := none } markerFixture).observations == []
#guard (stepOperatorMarker { lease := some (1, true), started := none } markerFixture).observations == []
#guard (stepOperatorMarker { lease := none, started := none } markerFixture).observations == []

end ConductorTransitionContractChecks
