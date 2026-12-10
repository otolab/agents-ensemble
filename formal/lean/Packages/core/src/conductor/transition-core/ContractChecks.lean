import core.src.conductor.«transition-core».Contract
import Ensemble.Shared.BatchLedger

/-!
一般化された opaque payload の受け渡しと、具体的な wire table の例を確認する。
Nat fixture の predicate は引き続き `True` であり JSON 互換性を示さない。
wire fixture の判定も個別例であり、TypeScript との全入力同値性の証明ではない。
-/

namespace ConductorTransitionContractChecks

open ConductorTransitionContract

/-- 文字列 ID でも共有台帳と selection は同じ ID を保持する。 -/
def stringSelection : Selection String :=
  ⟨["item-a"], .restartRecovery, "batch-a", some "attempt-a"⟩

def stringUnknownRecord : Ensemble.Vocabulary.BatchRecord String :=
  ⟨"batch-a", [⟨"item-a", .worker⟩], [⟨"attempt-a", .initialSend, some .unknown⟩]⟩

#guard stringSelection.batch == stringUnknownRecord.id
#guard Ensemble.Shared.BatchLedger.sourceEligible stringSelection.cause stringUnknownRecord "attempt-a"
#guard !(Ensemble.Shared.BatchLedger.sourceEligible stringSelection.cause stringUnknownRecord "other")

/- status の射影は workflow ごとの完了判定を区別する。 -/
#guard (isDispatchCompleted .issue .running)
#guard (!(isDispatchCompleted .operatorAgent .running))
#guard (isDispatchCompleted .operatorAgent .completed)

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
    | .startReconnect _ | .holdChanged _ _ _ _ | .heldSelected _ | .stallSelected _
    | .operatorSelected _ | .stopExecution | .selectionBlocked | .selectionWithHeldSuppressed | .selectionUnmodelled => none

/-- send action へ渡された attempt ID を取り出す。 -/
def sentAttempts
    (actions : List (ConductorAction Nat fixtureAssumption)) : List AttemptId :=
  actions.filterMap fun
    | .startSend attempt _ => some attempt
    | .startReconnect _ | .holdChanged _ _ _ _ | .heldSelected _ | .stallSelected _
    | .operatorSelected _ | .stopExecution | .selectionBlocked | .selectionWithHeldSuppressed | .selectionUnmodelled => none

/-- すべての dispatch gate が開いた初期 state。 -/
def readyConductor : ConductorState Nat fixtureAssumption :=
  { lease := none
    agentAvailable := true
    attentionAttempt := none }

/-- 正規経路: 受理・selection・preflight・start・invoked・result。 -/
def verticalPending : InboxPending Nat Nat fixtureAssumption :=
  ⟨⟨11, fixturePayload 41⟩, true⟩

def verticalAccept := (stepConductor readyConductor (.inboxAccept verticalPending)).state

def verticalCommitted := (stepConductor verticalAccept (.inboxAcceptResult 11 true)).state

def verticalSelected := (stepConductor verticalCommitted
  (.inboxEvent (.select 21 [11]) false none none)).state

def verticalWaitingStart := (stepConductor verticalSelected
  (.inboxEvent (.start 21 31 .initial) false none none)).state

def verticalReady := (stepConductor verticalSelected
  (.inboxEvent (.sizeResult 21 true) false none none)).state

def verticalLeased := (stepConductor verticalReady
  (.inboxEvent (.start 21 31 .initial) false none none)).state

def verticalInvoked := (stepConductor verticalLeased
  (.inboxEvent (.invoked 31) false none none)).state

def verticalUnknown := (stepConductor verticalInvoked
  (.inboxEvent (.result 31 .unknown) false none none)).state

def verticalEarlyUnknown := (stepConductor verticalLeased
  (.inboxEvent (.result 31 .unknown) false none none)).state

def verticalStaleInvoked := (stepConductor verticalLeased
  (.inboxEvent (.invoked 32) false none none)).state

def verticalRepeatedInvoked := (stepConductor verticalInvoked
  (.inboxEvent (.invoked 31) false none none)).state

def verticalOversized := (stepConductor verticalSelected
  (.inboxEvent (.sizeResult 21 false) false none none)).state

def verticalRejectedStart := (stepConductor verticalOversized
  (.inboxEvent (.start 21 31 .initial) false none none)).state

def verticalCompleted := (stepConductor verticalInvoked
  (.inboxEvent (.result 31 .finished) false none none)).state

#guard verticalAccept.inboxAcceptances.map (·.item.id) == [11]
#guard verticalCommitted.inbox.items.map (·.id) == [11]
#guard verticalSelected.inbox.batches.map (·.items) == [[11]]
#guard verticalSelected.inbox.batches.map (·.phase) == [.checking]
#guard verticalWaitingStart.lease.isNone && verticalWaitingStart.inbox.batches.map (·.phase) == [.checking]
#guard verticalReady.inbox.batches.map (·.phase) == [.ready]
#guard match verticalLeased.lease with | some (.inboxSend 31) => true | _ => false
#guard verticalLeased.started.isNone && verticalLeased.inbox.batches.map (·.phase) == [.sending]
#guard verticalInvoked.started == some 31 && verticalInvoked.inbox.batchUnits == [1]
#guard verticalStaleInvoked.started.isNone && verticalStaleInvoked.inbox == verticalLeased.inbox
#guard verticalRepeatedInvoked.started == some 31 && verticalRepeatedInvoked.inbox == verticalInvoked.inbox
#guard verticalUnknown.lease.isNone && verticalUnknown.started.isNone
#guard verticalUnknown.agentAvailable
#guard !(stepConductor verticalInvoked
  (.inboxEvent (.result 31 .unknown) false (some false) none)).state.agentAvailable
#guard !(stepConductor { verticalInvoked with agentAvailable := false }
  (.inboxEvent (.result 31 .unknown) false none none)).state.agentAvailable
#guard (stepConductor verticalInvoked
  (.inboxEvent (.result 32 .unknown) false (some false) none)).state.agentAvailable
#guard verticalUnknown.inbox.batches.map (·.phase) == [.unknown]
#guard verticalUnknown.inbox.batchUnits == [1] && verticalUnknown.inbox.gates.isEmpty
#guard verticalEarlyUnknown.lease.isNone && verticalEarlyUnknown.started.isNone
#guard verticalEarlyUnknown.inbox.batches.map (·.phase) == [.unknown]
#guard verticalEarlyUnknown.inbox.batchUnits == [1]
#guard verticalOversized.inbox.gates == [⟨21, .size⟩]
#guard verticalRejectedStart.lease.isNone && verticalRejectedStart.inbox.batches.map (·.phase) == [.oversized]
#guard verticalCompleted.lease.isNone && verticalCompleted.started.isNone
#guard verticalCompleted.inbox.batches.map (·.phase) == [.acknowledging]
#guard verticalCompleted.inbox.gates == [⟨21, .ack⟩]

/-- 外部 ack の失敗と成功を明示入力し、同じ正規 state の経路で処理する。 -/
def verticalAckRetry := (stepConductor verticalCompleted
  (.inboxEvent (.ackResult 21 false) false none none)).state
/-- 失敗後に外部から成功を受け取り、対象 batch を確定する例。 -/
def verticalAckCommitted := (stepConductor verticalAckRetry
  (.inboxEvent (.ackResult 21 true) false none none)).state
#guard verticalAckRetry.inbox.gates == [⟨21, .ack⟩]
#guard verticalAckRetry.inbox.batches.map (·.phase) == [.acknowledging]
#guard verticalAckCommitted.inbox.gates.isEmpty && verticalAckCommitted.inbox.batches.isEmpty
#guard verticalAckCommitted.inbox.items.isEmpty

/-- 復元した unknown batch の recovery 受理と結果。 -/
def recoveryRestored := (stepConductor readyConductor
  (.inboxRestore [verticalPending] [(⟨21, [11], 1, .unknown, true⟩, none)] [] false)).state

def recoveryLeased := (stepConductor recoveryRestored
  (.inboxEvent (.start 21 41 .recovery) false none none)).state

def recoveryInvoked := (stepConductor recoveryLeased
  (.inboxEvent (.invoked 41) false none none)).state

def recoveryUnknown := (stepConductor recoveryInvoked
  (.inboxEvent (.result 41 .unknown) false none none)).state

def recoveryEarlyUnknown := (stepConductor recoveryLeased
  (.inboxEvent (.result 41 .unknown) false none none)).state

/-- retry gate からの明示 resend の受理と結果。 -/
def resendRestored := (stepConductor readyConductor
  (.inboxRestore [verticalPending] [(⟨21, [11], 3, .unknown, true⟩, none)] [] false)).state

def resendLeased := (stepConductor resendRestored
  (.inboxEvent (.start 21 51 .explicit) false none none)).state

def resendInvoked := (stepConductor resendLeased
  (.inboxEvent (.invoked 51) false none none)).state

def resendFailed := (stepConductor resendInvoked
  (.inboxEvent (.result 51 .explicitFailure) false none none)).state

#guard recoveryRestored.inbox.batches.map (·.phase) == [.unknown]
#guard match recoveryLeased.lease with | some (.inboxSend 41) => recoveryLeased.started.isNone | _ => false
#guard recoveryInvoked.started == some 41 && recoveryInvoked.inbox.batchUnits == [2]
#guard recoveryUnknown.lease.isNone && recoveryUnknown.started.isNone
#guard recoveryUnknown.inbox.batches.map (·.phase) == [.unknown]
#guard recoveryUnknown.inbox.batchUnits == [2] && recoveryUnknown.inbox.gates.isEmpty
#guard recoveryEarlyUnknown.lease.isNone && recoveryEarlyUnknown.started.isNone
#guard recoveryEarlyUnknown.inbox.batchUnits == [2]
#guard resendRestored.inbox.gates == [⟨21, .budget⟩]
#guard match resendLeased.lease with | some (.inboxSend 51) => resendLeased.started.isNone | _ => false
#guard resendInvoked.started == some 51 && resendInvoked.inbox.batchUnits == [3]
#guard resendFailed.lease.isNone && resendFailed.started.isNone
#guard resendFailed.inbox.batches.map (·.phase) == [.exhausted]
#guard resendFailed.inbox.batchUnits == [3] && resendFailed.inbox.gates == [⟨21, .budget⟩]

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

/- abortUnsent は結果を作らず matching send lease だけを解放する。 -/
#guard (stepConductor sendStarted.state (.abortUnsent 7)).state.lease.isNone
#guard (stepConductor sendStarted.state (.abortUnsent 7)).state.started.isNone
#guard (stepConductor sendStarted.state (.abortUnsent 7)).state.lastResult == sendStarted.state.lastResult
#guard (stepConductor { sendStarted.state with
  history := { sendStarted.state.history with results := [⟨5, none, .normal .failed⟩] } }
  (.abortUnsent 7)).state.lastResult == some (5, .failed)
#guard (stepConductor sendStarted.state (.abortUnsent 8)).state.lease.isSome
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
#guard !(stepConductor sendStarted.state (.sendResult 7 .failed true (some false) none)).state.agentAvailable
#guard !(stepConductor { sendStarted.state with agentAvailable := false }
  (.sendResult 7 .failed true none none)).state.agentAvailable
#guard (stepConductor sendStarted.state (.sendResult 8 .failed true (some false) none)).state.agentAvailable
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
def blockedReconnect := stepConductor { readyConductor with executionShutdownObserved := true } (.reconnectRequested 8)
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
  { readyConductor with executionShutdownObserved := true }

def blockedSendResult :=
  stepConductor shutdownConductor (.sendRequested 8 (fixturePayload 42))

#guard isShutdown blockedSendResult.state
#guard blockedSendResult.actions.isEmpty

/-- mode と実行停止観測を別に扱う固定有限例。再観測の action は現行局所決定の記録。 -/
def requestedClose := stepConductor sendStarted.state (.shutdownRequested .close)
def requestedAgain := stepConductor requestedClose.state (.shutdownRequested .signal)
def requestThenObserved := stepConductor requestedAgain.state .executionShutdownObserved
def observedOnly := stepConductor sendStarted.state .executionShutdownObserved
def observedThenRequest := stepConductor observedOnly.state (.shutdownRequested .close)
def observedAgain := stepConductor observedOnly.state .executionShutdownObserved
def stoppedBeforeStart := stepConductor sendRequestResult.state (.shutdownRequested .signal)
def startedAfterStop := stepConductor stoppedBeforeStart.state (.sendStarted 7 (fixturePayload 5))
def resultAfterStop := stepConductor startedAfterStop.state (.sendResult 7 .completed true none none)

#guard requestedClose.state.shutdownMode == some .close && !requestedClose.state.executionShutdownObserved
#guard requestedAgain.state.shutdownMode == some .close && requestedAgain.actions.isEmpty
#guard requestThenObserved.state.shutdownMode == some .close && requestThenObserved.state.executionShutdownObserved
#guard observedOnly.state.shutdownMode.isNone && observedOnly.state.executionShutdownObserved
#guard observedThenRequest.state.shutdownMode == some .close && observedThenRequest.state.executionShutdownObserved
#guard isShutdown requestedClose.state && isShutdown observedOnly.state && isShutdown requestThenObserved.state
#guard requestedClose.state.started == some 7 && requestedClose.state.lease.isSome
#guard observedOnly.state.started == some 7 && observedOnly.state.lease.isSome
#guard startedAfterStop.state.started == some 7 && startedAfterStop.observations.length == 1
#guard resultAfterStop.state.lease.isNone && resultAfterStop.state.lastResult == some (7, .completed)
#guard match requestThenObserved.actions, observedOnly.actions, observedAgain.actions with
  | [.stopExecution], [.stopExecution], [.stopExecution] => true
  | _, _, _ => false
#guard (stepConductor requestedClose.state (.sendRequested 8 (fixturePayload 42))).actions.isEmpty
#guard (stepConductor observedOnly.state (.reconnectRequested 8)).actions.isEmpty

/-- 単独 operator 選択と追加候補の有限例。eligible は caller が選択前に検査する。 -/
def operatorItem : HoldItem Nat := { id := 11, kind := .operatorInput, operatorEligible := true }
def operatorState := { readyConductor with hold := { queue := [operatorItem] } }
def operatorSelected := stepConductor operatorState (.holdSelect 5 true)
#guard match operatorSelected.actions with
  | [.operatorSelected 11] => true
  | _ => false
#guard match operatorSelected.observations with
  | [.operatorScheduled 11] => true
  | _ => false
#guard operatorSelected.state.hold.queue == [operatorItem]
#guard !singleOperatorDomain { operatorState.hold with queue := [operatorItem, operatorItem] }
#guard !singleOperatorDomain { operatorState.hold with held := [operatorItem] }
#guard !singleOperatorDomain { operatorState.hold with enabled := true }
#guard !singleOperatorDomain { operatorState.hold with queue := [{ operatorItem with operatorEligible := false }] }
#guard match (stepConductor operatorState (.holdSelect 5 false)).actions with
  | [.selectionUnmodelled] => true
  | _ => false

/--
空の inbox state に新規 ID 11 を渡したときの未分類 persist 要求と payload pass-through。
commit された受入ではなく、この例だけでは TypeScript の重複判定との一致を示さない。
-/
def inboxItem : InboxItem Nat Nat fixtureAssumption :=
  { id := 11, payload := fixturePayload 23 }

/-- 未分類の persist 要求結果。item の commit ではない。 -/
def acceptedInboxItem := stepConductor readyConductor (.inboxAcceptUnclassified inboxItem)

/-- item 列から payload の値を取り出す。 -/
def itemPayloads {ItemId : Type} (items : List (InboxItem ItemId Nat fixtureAssumption)) : List Nat :=
  items.map fun item => item.payload.value

/-- 永続化 action 列から item payload の値を取り出す。 -/
def persistedPayloads {ItemId BatchId Attempt : Type}
    (actions : List (InboxAction ItemId BatchId Nat fixtureAssumption Attempt)) : List Nat :=
  actions.filterMap fun
    | .persistInboxItem item => some item.payload.value
    | .startInboxBatchSend _ _ _ => none

#guard itemPayloads acceptedInboxItem.state.inboxUnclassifiedAcceptances == [23]
#guard persistedPayloads acceptedInboxItem.inboxPayloadActions == [23]

/-- String ID を使った、tombstone と membership のない基本状態。 -/
def stringInbox : ConductorState Nat fixtureAssumption String :=
  { lease := none, agentAvailable := true, attentionAttempt := none }

/-- 同じ payload を異なる ID で受理する例。 -/
def stringItem (id : String) : InboxItem String Nat fixtureAssumption :=
  { id := id, payload := fixturePayload 23 }

/-- tombstone にある ID の受理要求。 -/
def tombstoneRejected :=
  stepConductor { stringInbox with inboxDiscarded := ["old"] } (.inboxAcceptUnclassified (stringItem "old"))

/-- tombstone があっても別の fresh ID は受理する。 -/
def tombstoneFreshAccepted :=
  stepConductor { stringInbox with inboxDiscarded := ["old"] } (.inboxAcceptUnclassified (stringItem "new"))

#guard tombstoneRejected.state.inboxUnclassifiedAcceptances.isEmpty
#guard tombstoneRejected.state.inboxDiscarded == ["old"]
#guard tombstoneRejected.inboxPayloadActions.isEmpty
#guard (tombstoneFreshAccepted.state.inboxUnclassifiedAcceptances.map (·.id)) == ["new"]
#guard persistedPayloads tombstoneFreshAccepted.inboxPayloadActions == [23]

/-- 他の三箇所にないが、batch の member にある ID の受理要求。 -/
def batchMemberRejected :=
  stepConductor { stringInbox with inboxAnonymousMemberships := [["member"]] }
    (.inboxAcceptUnclassified (stringItem "member"))

/-- batch があっても別の fresh ID は受理する。 -/
def batchFreshAccepted :=
  stepConductor { stringInbox with inboxAnonymousMemberships := [["member"]] }
    (.inboxAcceptUnclassified (stringItem "new"))

#guard batchMemberRejected.state.inboxUnclassifiedAcceptances.isEmpty
#guard batchMemberRejected.state.inboxAnonymousMemberships == [["member"]]
#guard batchMemberRejected.inboxPayloadActions.isEmpty
#guard (batchFreshAccepted.state.inboxUnclassifiedAcceptances.map (·.id)) == ["new"]
#guard persistedPayloads batchFreshAccepted.inboxPayloadActions == [23]

/-- restart recovery action 列から process resume notice の値を取り出す。 -/
def resumedNotices (actions : List (InboxAction Nat Nat Nat fixtureAssumption)) : List Nat :=
  actions.filterMap fun
    | .persistInboxItem _ => none
    | .startInboxBatchSend _ _ notice => notice.map fun payload => payload.value

/-- 復元時に受け取った opaque notice は restart recovery action に保たれる。 -/
def recoveryNoticeResult : List (InboxAction Nat Nat Nat fixtureAssumption) :=
  [recoveryStartCandidate ⟨19, some (fixturePayload 31)⟩ 9]

#guard resumedNotices recoveryNoticeResult == [31]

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
  { lease := none, agentAvailable := true, attentionAttempt := none }

/-- 有効な wire payload は send 後の lease に保持される。 -/
theorem concreteSendRetains (payload : WirePayload) :
    ((stepConductor concreteReady (.sendRequested 7 payload)).state.lease.map
      fun lease => match lease with
        | .send _ p => p.value
        | .inboxSend _ | .reconnect _ => payload.value) = some payload.value := by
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

/-- 一つの worker と免除項目を使う hold の有限検査。 -/
def holdWorker : HoldItem Nat := { id := 1, kind := .worker }
def holdStall : HoldItem Nat := { id := 2, kind := .permissionStall }
def holdOperator : HoldItem Nat := { id := 3, kind := .operatorInput }
def holdReconnect : HoldItem Nat := { id := 4, kind := .reconnect }
def holdEmpty : HoldState Nat := {}
def holdOn := setHold holdEmpty true
def holdBuffered := bufferHold holdOn [holdWorker, holdStall, holdOperator, holdReconnect]
def holdReleased := setHold holdBuffered false
#guard holdBuffered.held == [holdWorker]
#guard holdBuffered.queue == [holdStall, holdOperator, holdReconnect]
#guard holdReleased.held == [holdWorker]
#guard selectAllHeld holdReleased 5 == none
#guard selectAllHeld { holdReleased with queue := [] } 5 == some [1]
#guard selectAllHeld { holdReleased with queue := [], autonomousTurns := 5 } 5 == none
#guard selectAllHeld { holdBuffered with queue := [] } 5 == none
#guard singleStallDomain { holdBuffered with queue := [holdStall] }
#guard !singleStallDomain { holdBuffered with queue := [{ holdStall with trigger := false }] }
#guard (removeHeld holdReleased [1]).held == []
#guard (removeHeld holdReleased [2]).held == [holdWorker]

/- 新しい実入力だけを後から buffer する。末尾順、免除、trigger と保持を検査する。
   入力が実 queue であることは caller の責務であり、重複 ID の検証ではない。 -/
def holdWorker2 : HoldItem Nat := { id := 5, kind := .worker }
def holdNonTrigger : HoldItem Nat := { id := 6, kind := .worker, trigger := false }
def holdAppended := bufferHold holdBuffered [holdWorker2, holdNonTrigger, holdOperator]
def holdAppendReleased := setHold holdAppended false
#guard holdAppended.held == [holdWorker, holdWorker2]
#guard holdAppended.queue == [holdNonTrigger, holdOperator]
#guard selectAllHeld holdAppendReleased 0 == none
#guard selectAllHeld { holdAppendReleased with queue := [] } 0 == some [1, 5]
#guard selectAllHeld { holdAppendReleased with queue := [], autonomousTurns := 5 } 5 == none
#guard selectAllHeld { holdAppendReleased with queue := [], held := [holdOperator] } 0 == none
#guard (setHold holdAppendReleased true).held == [holdWorker, holdWorker2]
#guard selectAllHeld { (setHold holdAppendReleased true) with queue := [] } 0 == none

/-- hold と send が同じ conductor state を受け渡す有限例。 -/
def holdCore := { concreteReady with hold := { holdEmpty with queue := [holdWorker] } }
def coreHoldOn := stepConductor holdCore (.holdSet true)
def coreHoldBuffered := stepConductor coreHoldOn.state (.holdBuffer [holdWorker])
def coreHoldReleased := stepConductor coreHoldBuffered.state (.holdSet false)
#guard coreHoldReleased.state.hold.held == [holdWorker]
#guard coreHoldReleased.state.agentAvailable == holdCore.agentAvailable
#guard coreHoldReleased.state.attentionAttempt == holdCore.attentionAttempt
#guard isShutdown coreHoldReleased.state == isShutdown holdCore
#guard coreHoldReleased.state.inboxBlocked == holdCore.inboxBlocked
#guard (stepConductor coreHoldReleased.state (.holdSelect 5 false)).actions.length == 1
#guard (stepConductor coreHoldReleased.state (.holdSelect 5 false)).state.hold.held == [holdWorker]
#guard (stepConductor coreHoldReleased.state (.availabilityUpdated false)).state.hold.held == [holdWorker]
#guard match (stepConductor { coreHoldReleased.state with executionShutdownObserved := true } (.holdSelect 5 false)).actions with
  | [.selectionBlocked] => true
  | _ => false
#guard match (stepConductor coreHoldBuffered.state (.holdSelect 5 false)).actions with
  | [.selectionWithHeldSuppressed] => true
  | _ => false
#guard match (stepConductor { holdCore with hold := { holdBuffered with queue := [holdStall] } } (.holdSelect 5 false)).actions with
  | [.stallSelected 2] => true
  | _ => false

/- 旧 notice 構築は budget / phase / gate を判断しない。 -/
#guard resumedNotices ([recoveryStartCandidate ⟨1, some (fixturePayload 31)⟩ 20] :
  List (InboxAction Nat Nat Nat fixtureAssumption)) == [31]

def inboxRestored := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 23 }, true⟩]
    [(⟨1, [10], 2, .unknown, true⟩, none)] [] false)
def inboxStarted := stepConductor inboxRestored.state
  (.inboxEvent (.start 1 20 .recovery) false none none)
def inboxRestoredExhausted := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 23 }, true⟩]
    [(⟨1, [10], 3, .unknown, true⟩, none)] [] false)
def inboxExhaustedStart := stepConductor inboxRestoredExhausted.state
  (.inboxEvent (.start 1 20 .recovery) false none none)
def inboxInvoked := stepConductor inboxStarted.state
  (.inboxEvent (.invoked 20) false none none)
def inboxUnknown := stepConductor inboxInvoked.state
  (.inboxEvent (.result 20 .unknown) true none none)
def inboxEarlyUnknown := stepConductor inboxStarted.state
  (.inboxEvent (.result 20 .unknown) true none none)
def inboxPreTransient := stepConductor inboxStarted.state
  (.inboxEvent (.preTransient 20) false none none)
def inboxRestoredDuringSend := stepConductor inboxInvoked.state
  (.inboxRestore [] [] [] true)
def inboxFresh := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 23 }, false⟩] [] [] false)
def inboxSelected := stepConductor inboxFresh.state
  (.inboxEvent (.select 1 [10]) false none none)
def inboxOversized := stepConductor inboxSelected.state
  (.inboxEvent (.sizeResult 1 false) false none none)
def inboxDiscard := stepConductor inboxOversized.state
  (.inboxEvent (.discard 1 .size) false none none)
def inboxDiscarded := stepConductor inboxDiscard.state
  (.inboxEvent (.discardResult 1 .size true) false none none)
def inboxFinished := stepConductor inboxInvoked.state
  (.inboxEvent (.result 20 .finished) false none none)
def inboxAcked := stepConductor inboxFinished.state
  (.inboxEvent (.ackResult 1 true) false none none)

#guard match inboxStarted.state.lease with
  | some (.inboxSend 20) => true
  | _ => false
#guard inboxStarted.inboxEffects.map (·.kind) == ["start"]
#guard inboxExhaustedStart.inboxEffects == [] && inboxExhaustedStart.state.lease.isNone
#guard inboxInvoked.state.inbox.batchUnits == [3]
#guard inboxInvoked.state.inbox.gates == []
#guard inboxInvoked.state.started == some 20
#guard inboxInvoked.inboxEffects.map (·.kind) == ["dispatched"]
#guard inboxUnknown.state.inboxBlocked && inboxUnknown.state.lease.isNone
#guard inboxUnknown.state.attentionAttempt == some 20
#guard inboxUnknown.state.inbox.gates == [⟨1, .budget⟩]
#guard inboxEarlyUnknown.state.inbox.batchUnits == [3]
#guard inboxEarlyUnknown.state.started.isNone && inboxEarlyUnknown.state.lease.isNone
#guard inboxEarlyUnknown.inboxEffects.map (·.kind) == ["notify"]
#guard inboxPreTransient.state.inbox.batchUnits == [2]
#guard inboxPreTransient.state.lease.isNone && inboxPreTransient.state.attentionAttempt.isNone
#guard inboxRestoredDuringSend.state.hold.enabled
#guard inboxRestoredDuringSend.state.inbox.batches.isEmpty
#guard inboxRestoredDuringSend.state.started == some 20

-- 外側の完全 restore も重複 ID では state、payload、hold、effects を更新しない。
def invalidInboxRestore := stepConductor inboxInvoked.state
  (.inboxRestore [⟨{ id := 99, payload := fixturePayload 99 }, false⟩]
    [(⟨1, [10], 1, .unknown, true⟩, none), (⟨1, [99], 3, .size, false⟩, none)] [99] true)
#guard invalidInboxRestore.state.inbox == inboxInvoked.state.inbox
#guard invalidInboxRestore.state.hold == inboxInvoked.state.hold
#guard itemPayloads invalidInboxRestore.state.inboxPayloads == itemPayloads inboxInvoked.state.inboxPayloads
#guard invalidInboxRestore.state.started == inboxInvoked.state.started
#guard invalidInboxRestore.state.inboxDiscarded == inboxInvoked.state.inboxDiscarded
#guard invalidInboxRestore.inboxEffects.isEmpty && invalidInboxRestore.inboxPayloadActions.isEmpty
#guard invalidInboxRestore.actions.isEmpty
#guard inboxSelected.inboxEffects.map (·.kind) == ["preflight", "scheduled"]
#guard inboxOversized.state.inboxBlocked
#guard inboxDiscard.inboxEffects.map (·.kind) == ["persistDiscard"]
#guard !inboxDiscarded.state.inboxBlocked && inboxDiscarded.state.inbox.items.isEmpty
#guard inboxFinished.state.inbox.gates == [⟨1, .ack⟩]
#guard !inboxAcked.state.inboxBlocked && inboxAcked.state.inbox.items.isEmpty
#guard (stepConductor { inboxFresh.state with hold := { enabled := true } }
  (.inboxEvent (.select 1 [10]) false none none)).inboxEffects.isEmpty
#guard (stepConductor inboxStarted.state
  (.inboxEvent (.invoked 21) false none none)).inboxEffects == []
#guard (stepConductor inboxUnknown.state
  (.sendRequested 30 (fixturePayload 3))).actions.isEmpty
#guard (stepConductor inboxStarted.state
  (.inboxEvent (.result 20 .finished) false none none)).state.lease.isSome

/-- 受理、commit、選択、size、実際の lease と payload が一つの state を通る。 -/
def payloadAccept := stepConductor readyConductor (.inboxAccept ⟨inboxItem, false⟩)
def payloadCommit := stepConductor payloadAccept.state (.inboxAcceptResult 11 true)
def payloadSelect := stepConductor payloadCommit.state
  (.inboxEvent (.select 1 [11]) false none none)
def payloadSized := stepConductor payloadSelect.state
  (.inboxEvent (.sizeResult 1 true) false none none)
def payloadStart := stepConductor payloadSized.state
  (.inboxEvent (.start 1 20 .initial) false none none)
#guard persistedPayloads payloadAccept.inboxPayloadActions == [23]
#guard payloadAccept.inboxAccepted.isEmpty && payloadAccept.state.inbox.items.isEmpty
#guard payloadAccept.state.inboxPayloads.isEmpty
private def payloadFailed := stepConductor payloadAccept.state (.inboxAcceptResult 11 false)
private def payloadWrong := stepConductor payloadAccept.state (.inboxAcceptResult 12 true)
#guard payloadFailed.inboxAccepted.isEmpty && payloadFailed.state.inbox.items.isEmpty
#guard payloadFailed.state.inboxAcceptances.isEmpty
#guard payloadWrong.inboxAccepted.isEmpty && payloadWrong.state.inbox.items.isEmpty
#guard payloadWrong.state.inboxAcceptances.length == 1
#guard (stepConductor payloadCommit.state (.inboxAcceptResult 11 true)).inboxAccepted.isEmpty
/- 未分類の別入力は persist 要求だけであり、同 ID の結果も classified commit にはならない。 -/
#guard acceptedInboxItem.inboxAccepted.isEmpty && acceptedInboxItem.state.inbox.items.isEmpty
#guard (stepConductor acceptedInboxItem.state (.inboxAcceptResult 11 true)).inboxAccepted.isEmpty
#guard (stepConductor acceptedInboxItem.state (.inboxAccept ⟨inboxItem, false⟩)).inboxPayloadActions.isEmpty
#guard payloadCommit.state.inbox.items.map (·.id) == [11]
#guard itemPayloads payloadCommit.state.inboxPayloads == [23]
#guard itemPayloads payloadCommit.inboxAccepted == [23]
#guard payloadStart.inboxEffects.map (·.kind) == ["start"]
#guard payloadStart.inboxPayloadActions.length == 1
#guard (stepConductor payloadCommit.state (.inboxAccept ⟨inboxItem, false⟩)).inboxPayloadActions.isEmpty
#guard (stepConductor { readyConductor with inboxAnonymousMemberships := [[11]] }
  (.inboxAccept ⟨inboxItem, false⟩)).inboxPayloadActions.isEmpty
#guard inboxDiscarded.state.inboxDiscarded == [10]
#guard (stepConductor inboxDiscarded.state
  (.inboxAccept ⟨{ id := 10, payload := fixturePayload 23 }, false⟩)).inboxPayloadActions.isEmpty

/-- restore の notice は候補構築で保持し、gate と lease は正規 step が決める。 -/
def noticeRestore := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 23 }, true⟩]
    [(⟨1, [10], 2, .unknown, true⟩, some (fixturePayload 31))] [] false)
def noticeStart := stepConductor noticeRestore.state
  (.inboxEvent (.start 1 20 .recovery) false none none)
def noticeBlocked := stepConductor { noticeRestore.state with agentAvailable := false }
  (.inboxEvent (.start 1 20 .recovery) false none none)
#guard resumedNotices noticeStart.inboxPayloadActions == [31]
#guard noticeBlocked.inboxPayloadActions.isEmpty && noticeBlocked.state.lease.isNone
#guard itemPayloads noticeRestore.state.inboxPayloads == [23]

/- TS selectDispatchBatchCore の値域を絞った代表検査。 -/
namespace SelectionChecks
open ConductorTransitionContract.Selection

#guard (immediate .operator && immediate .reconnect && immediate .permission && !(immediate .stall))

/- operator、permission、worker continuation、静的優先の順に選択する。 -/
#guard (decide (
  let w : Event := { id := 1, kind := .workerCompleted, name := "w" }
  let p : Event := { id := 2, kind := .permission }
  let o : Event := { id := 3, kind := .operator }
  let f : Event := { id := 4, kind := .workerFailed, name := "other" }
  let state := afterSend (.worker "w")
  ((selectBatch [w, p, o] state 0 0).map (fun s => s.batch.source),
   (selectBatch [w, p] state 0 0).map (fun s => s.batch.source),
   (selectBatch [f, w] state 0 0).map (fun s => s.batch.source),
   (selectBatch [f, w] { state with consumed := true } 0 0).map (fun s => s.batch.source)) =
   (some .operator, some .permission, some (.worker "w"), some (.worker "other"))
))

/- 同一 source の inform を同梱し、operator 入力は byte 上限で分割する。 -/
#guard (decide (
  let g : Event := { id := 1, kind := .github }
  let i : Event := { id := 2, kind := .connectivity, mode := .inform }
  let a : Event := { id := 3, kind := .operator, bytes := 3 }
  let b : Event := { id := 4, kind := .operator, bytes := 3 }
  ((selectBatch [i, g] {} 0 0).map (fun s => s.batch.events.map _root_.ConductorTransitionContract.Selection.Event.id),
   (selectBatch [a, b] {} 0 0 true (some 5)).map (fun s => s.batch.events.map _root_.ConductorTransitionContract.Selection.Event.id)) = (some [2, 1], some [3])
))


end SelectionChecks

/- 停止理由は独立して残る。reconnect は confirmation や inbox gate を解除しない。 -/
private def stopSend := stepConductor readyConductor (.sendRequested 70 (fixturePayload 1))
private def stopFailed := stepConductor stopSend.state (.sendResult 70 .failed true (some false) none)
private def stopRestored := stepConductor stopFailed.state
  (.inboxRestore [] [(⟨80, [], 3, .unknown, true⟩, none)] [] true)
private def stopReconnect := stepConductor stopRestored.state (.reconnectRequested 71)
private def stopConnected := stepConductor stopReconnect.state (.reconnectResult 71 true)
private def stopConfirmed := stepConductor stopConnected.state .recoveryConfirmUnspecified
private def stopDiscard := stepConductor stopConfirmed.state
  (.inboxEvent (.discard 80 .budget) false none none)
private def stopDiscarded := stepConductor stopDiscard.state
  (.inboxEvent (.discardResult 80 .budget true) false none none)
#guard stopConnected.state.agentAvailable && stopConnected.state.attentionAttempt == some 70
#guard stopConnected.state.hold.enabled && stopConnected.state.inboxBlocked
#guard stopConfirmed.state.attentionAttempt.isNone && stopConfirmed.state.inboxBlocked
#guard (stepConductor stopConfirmed.state (.sendRequested 72 (fixturePayload 2))).actions.isEmpty
#guard (stepConductor stopConfirmed.state (.dispatchSchedule 0 true (some 1048576))).dispatchSelection == some none
#guard !stopDiscarded.state.inboxBlocked && stopDiscarded.state.hold.enabled
#guard canDispatch stopDiscarded.state

/- 通常 queue の inform は選択主体にならないが、解除済み held の全件選択は mode を見ない。 -/
private def informConnectivity : HoldItem Nat :=
  { id := 81, kind := .holdable, trigger := false,
    selection := some { kind := .connectivity, mode := .inform } }
private def informQueued := (stepConductor readyConductor (.queueArrival informConnectivity false)).state
private def informOrdinary := stepConductor informQueued (.dispatchSchedule 0 true (some 1048576))
private def informHeld := (stepConductor { informQueued with hold := { informQueued.hold with enabled := true } }
  (.holdBuffer [informConnectivity])).state
private def informReleased := (stepConductor informHeld (.holdSet false)).state
private def informSelected := stepConductor informReleased (.dispatchSchedule 0 true (some 1048576))
#guard informOrdinary.dispatchSelection == some none
#guard informHeld.hold.held.map (·.id) == [81]
#guard match informSelected.dispatchSelection with
  | some (some selected) => selected.fromHeld && selected.result.batch.source == .held &&
      selected.result.batch.events.map (·.id) == [81]
  | _ => false
#guard informSelected.state.hold.held.map (·.id) == [81]
#guard (stepConductor informSelected.state (.holdRemove [81])).state.hold.held.isEmpty

/- 一般選択は即時 source、continuation、byte 制限を state 上で使う。 -/
private def choiceWorker : HoldItem Nat :=
  { id := 82, kind := .worker, selection := some { kind := .workerCompleted, name := "worker" } }
private def choiceFailed : HoldItem Nat :=
  { id := 83, kind := .worker, selection := some { kind := .workerFailed, name := "other" } }
private def choiceOperator1 : HoldItem Nat :=
  { id := 84, kind := .operatorInput, selection := some { kind := .operator, bytes := 3 } }
private def choiceOperator2 : HoldItem Nat :=
  { id := 85, kind := .operatorInput, selection := some { kind := .operator, bytes := 3 } }
private def choiceState := { readyConductor with hold :=
  { queue := [choiceFailed, choiceWorker, choiceOperator1, choiceOperator2],
    batchState := Selection.afterSend (.worker "worker") } }
private def choiceOperator := stepConductor choiceState (.dispatchSchedule 0 true (some 5))
private def choiceAfterRemoval := (stepConductor choiceState (.queueRemove [84, 85])).state
private def choiceContinuation := stepConductor choiceAfterRemoval (.dispatchSchedule 0 true (some 5))
#guard match choiceOperator.dispatchSelection with
  | some (some selected) => !selected.fromHeld && selected.result.batch.events.map (·.id) == [84]
  | _ => false
#guard match choiceContinuation.dispatchSelection with
  | some (some selected) => selected.result.batch.source == .worker "worker"
  | _ => false

/- schedule は send と違い availability / attention / lease を直接 gate にしない。 -/
private def choiceWithLease := { choiceState with
  agentAvailable := false, attentionAttempt := some 70, lease := some (.reconnect 71) }
#guard !canDispatch choiceWithLease
#guard match (stepConductor choiceWithLease (.dispatchSchedule 0 true (some 5))).dispatchSelection with
  | some (some selected) => selected.result.batch.source == .operator
  | _ => false

/- turn 上限で held 全件を選べない場合は通常 selector で部分選択する。 -/
private def choiceStall : HoldItem Nat :=
  { id := 86, kind := .permissionStall, selection := some { kind := .stall } }
private def partialHeld := { readyConductor with hold :=
  { held := [choiceWorker, choiceStall], autonomousTurns := 1 } }
#guard match (stepConductor partialHeld (.dispatchSchedule 1 false (some 2))).dispatchSelection with
  | some (some selected) => selected.fromHeld && selected.result.batch.events.map (·.id) == [86] &&
      selected.result.remaining.map (·.id) == [82]
  | _ => false

end ConductorTransitionContractChecks
