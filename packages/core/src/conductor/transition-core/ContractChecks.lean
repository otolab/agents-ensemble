import core.src.conductor.«transition-core».Contract

/-!
`BoundaryPayload` の仮定を与えた場合に、opaque 値が遷移の出力へ保たれることを
小さな例で確認する。ここで使う predicate は fixture を構成するための `True` であり、
JSON シリアライズ可能性の定義・検証ではない。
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

/-- send action へ渡された attempt ID を取り出す。 -/
def sentAttempts
    (actions : List (ConductorAction Nat fixtureAssumption)) : List AttemptId :=
  actions.filterMap fun
    | .startSend attempt _ => some attempt

/-- すべての dispatch gate が開いた初期 state。 -/
def readyConductor : ConductorState Nat fixtureAssumption :=
  { lease := none
    agentAvailable := true
    attention := false
    shutdown := false
    inboxBlocked := false }

/-- send 要求の opaque payload は lease と action の両方に保たれる。 -/
def sendRequestResult :=
  stepConductor readyConductor (.sendRequested 7 (fixturePayload 41))

#guard (sendRequestResult.state.lease.map fun lease => lease.1) == some 7
#guard (sendRequestResult.state.lease.map fun lease => lease.2.value) == some 41
#guard sentAttempts sendRequestResult.actions == [7]
#guard sentPayloads sendRequestResult.actions == [41]

/-- shutdown 中は send action を返さず state を変えない。 -/
def shutdownConductor : ConductorState Nat fixtureAssumption :=
  { readyConductor with shutdown := true }

def blockedSendResult :=
  stepConductor shutdownConductor (.sendRequested 8 (fixturePayload 42))

#guard blockedSendResult.state.shutdown
#guard blockedSendResult.actions.isEmpty

/--
空の inbox state に新規 ID 11 を渡したときの受理と payload pass-through。
これは fresh ID の受理だけを確認する。重複 ID、discard tombstone、
batch membership は試しておらず、TypeScript の重複判定との一致を示さない。
-/
def inboxItem : InboxItem Nat fixtureAssumption :=
  { id := 11, payload := fixturePayload 23 }

/-- item 受理の遷移結果。 -/
def acceptedInboxItem :=
  stepInbox
    { pendingAcceptances := [], pendingItems := [], deliveryUnknownBatch := none }
    (.accept inboxItem)

/-- item 列から payload の値を取り出す。 -/
def itemPayloads (items : List (InboxItem Nat fixtureAssumption)) : List Nat :=
  items.map fun item => item.payload.value

/-- 永続化 action 列から item payload の値を取り出す。 -/
def persistedPayloads
    (actions : List (InboxAction Nat fixtureAssumption)) : List Nat :=
  actions.filterMap fun
    | .persistInboxItem item => some item.payload.value
    | .startInboxBatchSend _ _ _ => none

#guard itemPayloads acceptedInboxItem.state.pendingAcceptances == [23]
#guard persistedPayloads acceptedInboxItem.actions == [23]

/-- restart recovery action 列から process resume notice の値を取り出す。 -/
def resumedNotices (actions : List (InboxAction Nat fixtureAssumption)) : List Nat :=
  actions.filterMap fun
    | .persistInboxItem _ => none
    | .startInboxBatchSend _ _ notice => notice.map fun payload => payload.value

/-- 復元時に受け取った opaque notice は restart recovery action に保たれる。 -/
def recoveryNoticeResult :=
  let initial : InboxState Nat fixtureAssumption :=
    { pendingAcceptances := [], pendingItems := [], deliveryUnknownBatch := none }
  let restored := stepInbox initial (.restoreDeliveryUnknown 19 (some (fixturePayload 31)))
  stepInbox restored.state (.startRestartRecovery 19 9)

#guard resumedNotices recoveryNoticeResult.actions == [31]

end ConductorTransitionContractChecks
