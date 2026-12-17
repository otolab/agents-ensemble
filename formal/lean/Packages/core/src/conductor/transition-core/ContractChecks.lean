import core.src.conductor.«transition-core».Contract
import Ensemble.Shared.BatchLedger

/-!
一般化された opaque payload の受け渡しと、具体的な wire table の例を確認する。
Nat fixture の predicate は引き続き `True` であり JSON 互換性を示さない。
wire fixture の判定も個別例であり、TypeScript との全入力同値性の証明ではない。
-/

namespace ConductorTransitionContractChecks

open ConductorTransitionContract

/- ADR 0099 の三状態。正規 stepConductor の有限例は以下に置く。 -/
#guard initialAgentStatus == .unknown
#guard agentMaySend .succeeded && agentMaySend .unknown && !agentMaySend .failed
#guard agentAfterSend .completed == .succeeded
#guard agentAfterSend .failed == .failed && agentAfterSend .unknown == .failed
#guard agentAfterCancellation .succeeded == .succeeded &&
  agentAfterCancellation .failed == .failed && agentAfterCancellation .unknown == .unknown
#guard ([.succeeded, .failed, .unknown] : List AgentStatus).all (fun status =>
  agentAfterReconnect status true == .unknown && agentAfterReconnect status false == .failed)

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
    | .startReconnect _ | .startBatchSend _ _ _ | .cancelForInterrupt _ _ _ | .interruptWarningNext _ _ _ _ _
    | .holdChanged _ _ _ _ | .heldSelected _ | .stallSelected _
    | .operatorSelected _ | .stopExecution | .selectionBlocked | .selectionWithHeldSuppressed | .selectionUnmodelled => none

/-- send action へ渡された attempt ID を取り出す。 -/
def sentAttempts
    (actions : List (ConductorAction Nat fixtureAssumption)) : List AttemptId :=
  actions.filterMap fun
    | .startSend attempt _ => some attempt
    | .startBatchSend _ attempt _ => some attempt
    | .startReconnect _ | .cancelForInterrupt _ _ _ | .interruptWarningNext _ _ _ _ _
    | .holdChanged _ _ _ _ | .heldSelected _ | .stallSelected _
    | .operatorSelected _ | .stopExecution | .selectionBlocked | .selectionWithHeldSuppressed | .selectionUnmodelled => none

/-- すべての dispatch gate が開いた初期 state。 -/
def readyConductor : ConductorState Nat fixtureAssumption :=
  { lease := none
    agentStatus := .unknown
    stops := [] }

/-- 正規経路: 受理・selection・preflight・start・invoked・result。 -/
def verticalPending : InboxPending Nat Nat fixtureAssumption :=
  ⟨⟨11, fixturePayload 41⟩, true⟩

def verticalAccept := (stepConductor readyConductor (.inboxAccept verticalPending)).state

def verticalCommitted := (stepConductor verticalAccept (.inboxAcceptResult 11 true)).state

def verticalSelected := (stepConductor verticalCommitted
  (.inboxEvent (.select 21 [11]) none none)).state

def verticalWaitingStart := (stepConductor verticalSelected
  (.inboxEvent (.start 21 31 .initial) none none)).state

def verticalReady := (stepConductor verticalSelected
  (.inboxEvent (.sizeResult 21 true) none none)).state

def verticalLeased := (stepConductor verticalReady
  (.inboxEvent (.start 21 31 .initial) none none)).state

def verticalInvoked := (stepConductor verticalLeased
  (.inboxEvent (.invoked 31) none none)).state

def verticalUnknown := (stepConductor verticalInvoked
  (.inboxEvent (.result 31 .unknown) none none)).state

def verticalEarlyUnknown := (stepConductor verticalLeased
  (.inboxEvent (.result 31 .unknown) none none)).state

def verticalStaleInvoked := (stepConductor verticalLeased
  (.inboxEvent (.invoked 32) none none)).state

def verticalRepeatedInvoked := (stepConductor verticalInvoked
  (.inboxEvent (.invoked 31) none none)).state

def verticalOversized := (stepConductor verticalSelected
  (.inboxEvent (.sizeResult 21 false) none none)).state

def verticalRejectedStart := (stepConductor verticalOversized
  (.inboxEvent (.start 21 31 .initial) none none)).state

def verticalCompleted := (stepConductor verticalInvoked
  (.inboxEvent (.result 31 .finished) none none)).state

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
#guard !verticalUnknown.agentAvailable
#guard !(stepConductor verticalInvoked
  (.inboxEvent (.result 31 .unknown) (some false) none)).state.agentAvailable
#guard !(stepConductor { verticalInvoked with agentStatus := .failed }
  (.inboxEvent (.result 31 .unknown) none none)).state.agentAvailable
#guard (stepConductor verticalInvoked
  (.inboxEvent (.result 32 .unknown) (some false) none)).state.agentAvailable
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
  (.inboxEvent (.ackResult 21 false) none none)).state
/-- 失敗後に外部から成功を受け取り、対象 batch を確定する例。 -/
def verticalAckCommitted := (stepConductor verticalAckRetry
  (.inboxEvent (.ackResult 21 true) none none)).state
#guard verticalAckRetry.inbox.gates == [⟨21, .ack⟩]
#guard verticalAckRetry.inbox.batches.map (·.phase) == [.acknowledging]
#guard verticalAckCommitted.inbox.gates.isEmpty && verticalAckCommitted.inbox.batches.isEmpty
#guard verticalAckCommitted.inbox.items.isEmpty

/-- 復元した unknown batch の recovery 受理と結果。 -/
def recoveryRestored := (stepConductor readyConductor
  (.inboxRestore [verticalPending] [(⟨21, [11], 1, .unknown, true⟩, none)] [] false)).state

def recoveryLeased := (stepConductor recoveryRestored
  (.inboxEvent (.start 21 41 .recovery) none none)).state

def recoveryInvoked := (stepConductor recoveryLeased
  (.inboxEvent (.invoked 41) none none)).state

def recoveryUnknown := (stepConductor recoveryInvoked
  (.inboxEvent (.result 41 .unknown) none none)).state

def recoveryEarlyUnknown := (stepConductor recoveryLeased
  (.inboxEvent (.result 41 .unknown) none none)).state

/-- retry gate からの明示 resend の受理と結果。 -/
def resendRestored := (stepConductor readyConductor
  (.inboxRestore [verticalPending] [(⟨21, [11], 3, .unknown, true⟩, none)] [] false)).state

def resendLeased := (stepConductor resendRestored
  (.inboxEvent (.start 21 51 .explicit) none none)).state

def resendInvoked := (stepConductor resendLeased
  (.inboxEvent (.invoked 51) none none)).state

def resendFailed := (stepConductor resendInvoked
  (.inboxEvent (.result 51 .explicitFailure) none none)).state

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

/-- 開始・結果の固定有限例。分類は外部からの入力である。 -/
def sendStarted := stepConductor sendRequestResult.state (.sendStarted 7 (fixturePayload 5))
def success := stepConductor sendStarted.state (.sendResult 7 .completed none none)
def failed := stepConductor sendStarted.state (.sendResult 7 .failed none none)
def unknown := stepConductor sendStarted.state (.sendResult 7 .unknown none none)
def earlyResult := stepConductor sendRequestResult.state (.sendResult 7 .unknown none none)
def staleResult := stepConductor sendStarted.state (.sendResult 8 .failed none none)

/- abortUnsent は結果を作らず matching send lease だけを解放する。 -/
#guard (stepConductor sendStarted.state (.abortUnsent 7)).state.lease.isNone
#guard (stepConductor sendStarted.state (.abortUnsent 7)).state.started.isNone
#guard (stepConductor sendStarted.state (.abortUnsent 7)).state.lastResult == sendStarted.state.lastResult
#guard (stepConductor { sendStarted.state with
  history := { sendStarted.state.history with results := [⟨5, none, .normal .failed⟩] } }
  (.abortUnsent 7)).state.lastResult == some (5, .failed)
#guard (stepConductor sendStarted.state (.abortUnsent 8)).state.lease.isSome
/- provider 呼出し前の lease と lease なし経路。結果・状態・budget を作らない。 -/
private def preSendAbort := stepConductor sendRequestResult.state (.abortUnsent 7)
private def noLeaseAbort := stepConductor readyConductor (.abortUnsent 7)
#guard preSendAbort.state.lease.isNone && preSendAbort.state.history.current.isNone
#guard preSendAbort.state.history.attempts == sendRequestResult.state.history.attempts
#guard preSendAbort.state.history.seen == sendRequestResult.state.history.seen
#guard preSendAbort.state.history.attempts.any (fun fact => fact.id == 7 && fact.leaseAccepted && !fact.invocationObserved)
#guard preSendAbort.state.history.seen.contains 7
#guard preSendAbort.state.agentStatus == sendRequestResult.state.agentStatus
#guard preSendAbort.state.history.results == sendRequestResult.state.history.results
#guard preSendAbort.state.inbox.budget == sendRequestResult.state.inbox.budget
#guard preSendAbort.actions.isEmpty && preSendAbort.observations.isEmpty
#guard noLeaseAbort.state.lease.isNone && noLeaseAbort.state.history == readyConductor.history
#guard noLeaseAbort.state.agentStatus == readyConductor.agentStatus
#guard noLeaseAbort.state.inbox.budget == readyConductor.inbox.budget
#guard noLeaseAbort.actions.isEmpty && noLeaseAbort.observations.isEmpty

/- 非空の結果履歴と budget を与えた有限例。runtime 到達性は主張しない。 -/
private def preSendAbortWithPrior := { sendRequestResult.state with
  agentStatus := .succeeded
  history := { sendRequestResult.state.history with results := [⟨5, none, .normal .failed⟩] }
  inbox := { sendRequestResult.state.inbox with budget := [(⟨.durable, 9⟩, 2)] } }
private def abortedWithPrior := stepConductor preSendAbortWithPrior (.abortUnsent 7)
private def noLeaseWithPrior := stepConductor abortedWithPrior.state (.abortUnsent 8)
#guard abortedWithPrior.state.lease.isNone && abortedWithPrior.state.history.current.isNone
#guard abortedWithPrior.state.history.attempts == preSendAbortWithPrior.history.attempts
#guard abortedWithPrior.state.history.seen == preSendAbortWithPrior.history.seen
#guard abortedWithPrior.state.history.results == preSendAbortWithPrior.history.results
#guard abortedWithPrior.state.lastResult == some (5, .failed)
#guard abortedWithPrior.state.agentStatus == .succeeded
#guard abortedWithPrior.state.inbox.budget == [(⟨.durable, 9⟩, 2)]
#guard abortedWithPrior.actions.isEmpty && abortedWithPrior.observations.isEmpty
#guard noLeaseWithPrior.state.lease.isNone
#guard noLeaseWithPrior.state.history.attempts == abortedWithPrior.state.history.attempts
#guard noLeaseWithPrior.state.history.seen == abortedWithPrior.state.history.seen
#guard noLeaseWithPrior.state.history.results == abortedWithPrior.state.history.results
#guard noLeaseWithPrior.state.agentStatus == abortedWithPrior.state.agentStatus
#guard noLeaseWithPrior.state.inbox.budget == abortedWithPrior.state.inbox.budget
#guard noLeaseWithPrior.actions.isEmpty && noLeaseWithPrior.observations.isEmpty

#guard sendStarted.state.started == some 7
#guard sendStarted.observations.length == 1
#guard success.state.lease.isNone && success.state.stops.isEmpty && success.state.agentStatus == .succeeded
#guard success.state.lastResult == some (7, .completed)
#guard failed.state.lease.isNone && failed.state.stops.isEmpty && failed.state.agentStatus == .failed
#guard failed.state.lastResult == some (7, .failed)
#guard unknown.state.lease.isNone && unknown.state.stops.isEmpty && unknown.state.agentStatus == .failed
#guard unknown.state.lastResult == some (7, .unknown)
#guard earlyResult.state.lease.isNone && earlyResult.state.started.isNone
#guard match earlyResult.observations with
  | [.result attempt .unknown none] => attempt == 7
  | _ => false
#guard staleResult.state.lease.isSome && staleResult.observations.isEmpty
#guard !(stepConductor sendStarted.state (.sendResult 7 .failed (some false) none)).state.agentAvailable
#guard !(stepConductor { sendStarted.state with agentStatus := .failed }
  (.sendResult 7 .failed none none)).state.agentAvailable
#guard (stepConductor sendStarted.state (.sendResult 8 .failed (some false) none)).state.agentAvailable

/-- 明示 reconnect と、相関を仮定しない外部 availability 更新の有限例。 -/
def reconnectStart := stepConductor failed.state (.reconnectRequested 8)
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

#guard match reconnectStart.actions with
  | [.startReconnect attempt] => attempt == 8 && reconnectStart.state.stops.isEmpty
  | _ => false
#guard reconnectSuccess.state.agentStatus == .unknown && reconnectSuccess.state.lease.isNone && reconnectSuccess.state.stops.isEmpty
#guard reconnectFailure.state.agentStatus == .failed && reconnectFailure.state.lease.isNone && reconnectFailure.state.stops.isEmpty
#guard reconnectStale.state.lease.isSome && !reconnectStale.state.agentAvailable && reconnectStale.observations.isEmpty
#guard reconnectRejected.state.lease.isSome && reconnectRejected.actions.isEmpty
#guard autoDuringSend.state.agentAvailable && autoDuringSend.state.lease.isSome && autoDuringSend.state.started == some 7 && autoDuringSend.actions.isEmpty
#guard !autoDuringReconnect.state.agentAvailable && autoDuringReconnect.state.lease.isSome && autoDuringReconnect.state.stops.isEmpty
#guard !failureAfterAuto.state.agentAvailable && failureAfterAuto.state.lease.isNone
#guard !autoAfterFailure.state.agentAvailable && autoAfterFailure.state.lease.isNone
#guard autoAfterSuccess.state.agentAvailable && autoAfterSuccess.state.stops.isEmpty
#guard blockedSend.actions.isEmpty && blockedSend.state.lease.isSome
#guard blockedReconnect.actions.isEmpty && blockedReconnect.state.lease.isNone
#guard canDispatch reconnectSuccess.state
#guard sentAttempts (stepConductor reconnectSuccess.state (.sendRequested 10 (fixturePayload 5))).actions == [10]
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
def resultAfterStop := stepConductor startedAfterStop.state (.sendResult 7 .completed none none)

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
  { lease := none, agentStatus := .unknown, stops := [] }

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
  { lease := none, agentStatus := .unknown, stops := [] }

/-- 有効な wire payload は send 後の lease に保持される。 -/
theorem concreteSendRetains (payload : WirePayload) :
    ((stepConductor concreteReady (.sendRequested 7 payload)).state.lease.map
      fun lease => match lease with
        | .send _ p => p.value
        | .inboxSend _ | .batchSend _ _ | .batchReconnect _ _ _ _ _ | .reconnect _ => payload.value) = some payload.value := by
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
def coreHoldBuffered := stepConductor coreHoldOn.state .holdBuffer
def coreHoldReleased := stepConductor coreHoldBuffered.state (.holdSet false)
#guard coreHoldReleased.state.hold.held == [holdWorker]
#guard coreHoldReleased.state.agentAvailable == holdCore.agentAvailable
#guard coreHoldReleased.state.stops == holdCore.stops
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
  (.inboxEvent (.start 1 20 .recovery) none none)
def inboxRestoredExhausted := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 23 }, true⟩]
    [(⟨1, [10], 3, .unknown, true⟩, none)] [] false)
def inboxExhaustedStart := stepConductor inboxRestoredExhausted.state
  (.inboxEvent (.start 1 20 .recovery) none none)
def inboxInvoked := stepConductor inboxStarted.state
  (.inboxEvent (.invoked 20) none none)
def inboxUnknown := stepConductor inboxInvoked.state
  (.inboxEvent (.result 20 .unknown) none none)
def inboxEarlyUnknown := stepConductor inboxStarted.state
  (.inboxEvent (.result 20 .unknown) none none)
def inboxPreTransient := stepConductor inboxStarted.state
  (.inboxEvent (.preTransient 20) none none)
def inboxRestoredDuringSend := stepConductor inboxInvoked.state
  (.inboxRestore [] [] [] true)
def inboxFresh := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 23 }, false⟩] [] [] false)
def inboxSelected := stepConductor inboxFresh.state
  (.inboxEvent (.select 1 [10]) none none)
def inboxOversized := stepConductor inboxSelected.state
  (.inboxEvent (.sizeResult 1 false) none none)
def inboxDiscard := stepConductor inboxOversized.state
  (.inboxEvent (.discard 1 .size) none none)
def inboxDiscarded := stepConductor inboxDiscard.state
  (.inboxEvent (.discardResult 1 .size true) none none)
def inboxFinished := stepConductor inboxInvoked.state
  (.inboxEvent (.result 20 .finished) none none)
def inboxAcked := stepConductor inboxFinished.state
  (.inboxEvent (.ackResult 1 true) none none)

#guard match inboxStarted.state.lease with
  | some (.inboxSend 20) => true
  | _ => false
#guard inboxStarted.inboxEffects.map (·.kind) == ["start"]
#guard inboxExhaustedStart.inboxEffects == [] && inboxExhaustedStart.state.lease.isNone
#guard inboxInvoked.state.inbox.batchUnits == [3]
#guard inboxInvoked.state.inbox.gates == [⟨1, .budget⟩]
#guard inboxInvoked.state.started == some 20
#guard inboxInvoked.inboxEffects.map (·.kind) == ["dispatched", "notify"]
#guard inboxUnknown.state.inboxBlocked && inboxUnknown.state.lease.isNone
#guard inboxUnknown.state.stops == [.batchRecovery 1]
#guard inboxUnknown.state.inbox.gates == [⟨1, .budget⟩]
#guard inboxEarlyUnknown.state.inbox.batchUnits == [3]
#guard inboxEarlyUnknown.state.started.isNone && inboxEarlyUnknown.state.lease.isNone
#guard inboxEarlyUnknown.inboxEffects.map (·.kind) == ["notify"]
#guard inboxPreTransient.state.inbox.batchUnits == [2]
#guard inboxPreTransient.state.lease.isNone && inboxPreTransient.state.stops.isEmpty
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
#guard inboxFinished.state.inbox.gates == [⟨1, .budget⟩, ⟨1, .ack⟩]
#guard !inboxAcked.state.inboxBlocked && inboxAcked.state.inbox.items.isEmpty
#guard (stepConductor { inboxFresh.state with hold := { enabled := true } }
  (.inboxEvent (.select 1 [10]) none none)).inboxEffects.isEmpty
#guard (stepConductor inboxStarted.state
  (.inboxEvent (.invoked 21) none none)).inboxEffects == []
#guard (stepConductor inboxUnknown.state
  (.sendRequested 30 (fixturePayload 3))).actions.isEmpty
#guard (stepConductor inboxStarted.state
  (.inboxEvent (.result 20 .finished) none none)).state.lease.isSome

/- 正規入口の縦断例。復元 count の内訳を捏造せず、別 batch の消費と停止を維持する。 -/
def interruptRestored := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 10 }, true⟩,
                  ⟨{ id := 11, payload := fixturePayload 11 }, true⟩,
                  ⟨{ id := 12, payload := fixturePayload 12 }, false⟩,
                  ⟨{ id := 13, payload := fixturePayload 13 }, true⟩]
    [(⟨1, [10, 11], 2, .unknown, true⟩, none),
     (⟨3, [13], 1, .unknown, true⟩, none)] [] false)
def interruptOtherSelected := stepConductor interruptRestored.state
  (.inboxEvent (.select 2 [12]) none none)
def interruptStarted := stepConductor interruptOtherSelected.state
  (.inboxEvent (.start 1 20 .recovery) none none)
def interruptInvoked := stepConductor interruptStarted.state
  (.inboxEvent (.invoked 20) none none)
def interruptOtherBlocked := stepConductor interruptInvoked.state
  (.inboxEvent (.sizeResult 2 false) none none)
def interruptTrigger : HoldItem Nat :=
  { id := 90, kind := .operatorInput, selection := some { kind := .operator } }
def interruptQueued := stepConductor interruptOtherBlocked.state (.queueArrival interruptTrigger (fixturePayload 90) false)
def interruptHeld := stepConductor interruptQueued.state (.interruptBegin 1 20 1 90)
def interruptCorrected := stepConductor interruptHeld.state (.interruptConfirmed 1 20 1 90)
#guard interruptStarted.state.lease.isSome
#guard (interruptStarted.state.inbox.batches.find? (·.id == 1)).any fun b =>
  b.items == [10, 11] && b.attempt.any (fun a => a.id == 20 && a.generation == some 1)
#guard InboxBudget.budgetLookup interruptInvoked.state.inbox.budget 1 == 3
#guard interruptInvoked.state.inbox.gates == [⟨1, .budget⟩]
#guard interruptInvoked.inboxEffects.map (·.kind) == ["dispatched", "notify"]
#guard interruptCorrected.state.lease.isNone && interruptCorrected.state.started.isNone
#guard interruptCorrected.state.agentAvailable && interruptCorrected.state.stops.isEmpty
#guard !interruptCorrected.state.hold.enabled && interruptCorrected.state.pendingCancel.isNone
#guard InboxBudget.budgetLookup interruptCorrected.state.inbox.budget 1 == 2
#guard InboxBudget.budgetLookup interruptCorrected.state.inbox.budget 3 == 1
#guard interruptCorrected.state.inbox.gates == [⟨2, .size⟩, ⟨1, .ack⟩]
#guard interruptCorrected.inboxEffects.map (·.kind) == ["interrupted", "persistAck", "correctRetryExhausted"]
#guard interruptCorrected.inboxEffects[2]? ==
  some { kind := "correctRetryExhausted", batch := 1, attempt := some 20 }
#guard itemPayloads interruptCorrected.state.inboxPayloads == [10, 11, 12, 13]
#guard (interruptCorrected.state.inbox.batches.find? (·.id == 1)).any fun b =>
  b.items == [10, 11] && b.phase == .acknowledging && b.attempt.isNone
#guard interruptCorrected.state.history.interruptions == [(1, 20, 1)]
#guard interruptCorrected.state.history.results.isEmpty && interruptCorrected.state.lastResult.isNone
#guard (stepConductor interruptStarted.state
  (.inboxEvent (.interruptConfirmed 1 20 1) none none)).state.lease.isSome
#guard (stepConductor interruptHeld.state
  (.inboxEvent (.interruptConfirmed 2 20 1) none none)).state.inbox == interruptHeld.state.inbox
#guard (stepConductor interruptHeld.state
  (.inboxEvent (.interruptConfirmed 1 21 1) none none)).state.inbox == interruptHeld.state.inbox
#guard (stepConductor interruptHeld.state
  (.inboxEvent (.interruptConfirmed 1 20 2) none none)).state.inbox == interruptHeld.state.inbox
#guard (stepConductor interruptCorrected.state
  (.inboxEvent (.interruptConfirmed 1 20 1) none none)).state.inbox == interruptCorrected.state.inbox
#guard (stepConductor interruptCorrected.state
  (.inboxEvent (.result 20 .unknown) none none)).state.inbox == interruptCorrected.state.inbox

-- 異なる世代の人工状態は stale な結果も遅延 invocation も計上させない。
-- reset の正規 reconnect への接続を表すものではない。
def interruptLaterGeneration := { interruptHeld.state with inbox :=
  (InboxBudget.resetBatchBudget (interruptHeld.state.inbox.view true) 1).core }
def interruptStaleAfterReset := stepConductor interruptLaterGeneration
  (.inboxEvent (.interruptConfirmed 1 20 1) none none)
#guard interruptStaleAfterReset.state.inbox == interruptLaterGeneration.inbox
#guard interruptStaleAfterReset.state.lease.isSome && interruptStaleAfterReset.inboxEffects.isEmpty
def interruptBeforeInvokeLaterGeneration := { interruptStarted.state with inbox :=
  (InboxBudget.resetBatchBudget (interruptStarted.state.inbox.view false) 1).core }
#guard (stepConductor interruptBeforeInvokeLaterGeneration
  (.inboxEvent (.invoked 20) none none)).state.inbox == interruptBeforeInvokeLaterGeneration.inbox
#guard (stepConductor interruptBeforeInvokeLaterGeneration
  (.inboxEvent (.result 20 .unknown) none none)).state.inbox == interruptBeforeInvokeLaterGeneration.inbox

-- 閾値通知のない場合は除外しても訂正要求を作らない。
def interruptBelowRestored := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 10, payload := fixturePayload 10 }, true⟩]
    [(⟨1, [10], 1, .unknown, true⟩, none)] [] false)
def interruptBelowStarted := stepConductor interruptBelowRestored.state
  (.inboxEvent (.start 1 22 .recovery) none none)
def interruptBelowInvoked := stepConductor interruptBelowStarted.state
  (.inboxEvent (.invoked 22) none none)
def interruptBelowQueued := stepConductor interruptBelowInvoked.state (.queueArrival interruptTrigger (fixturePayload 90) false)
def interruptBelowHeld := stepConductor interruptBelowQueued.state (.interruptBegin 1 22 1 90)
def interruptBelowCorrected := stepConductor interruptBelowHeld.state (.interruptConfirmed 1 22 1 90)
#guard interruptBelowInvoked.inboxEffects.map (·.kind) == ["dispatched"]
#guard interruptBelowCorrected.inboxEffects.map (·.kind) == ["interrupted", "persistAck"]
#guard InboxBudget.budgetLookup interruptBelowCorrected.state.inbox.budget 1 == 1
#guard interruptBelowCorrected.state.inbox.gates == [⟨1, .ack⟩]
private def cancelledAckFailed := stepConductor interruptBelowCorrected.state (.inboxEvent (.ackResult 1 false) none none)
private def cancelledAckSaved := stepConductor cancelledAckFailed.state (.inboxEvent (.ackResult 1 true) none none)
#guard cancelledAckFailed.inboxEffects.map (·.kind) == ["retryAck", "notify"]
#guard cancelledAckFailed.state.inbox.gates == [⟨1, .ack⟩]
#guard (stepConductor cancelledAckFailed.state (.batchSendRequested 1 42)).actions.isEmpty
#guard (stepConductor cancelledAckFailed.state (.dispatchCommit 40 0 true none)).dispatchSelection.isNone
#guard cancelledAckSaved.state.inbox.gates.isEmpty && cancelledAckSaved.state.inbox.items.isEmpty
#guard cancelledAckSaved.state.history.interruptions == [(1, 22, 1)]
#guard cancelledAckSaved.state.history.ackResults == [(1, [10], false), (1, [10], true)]
private def cancelledWithStops := stepConductor
  { interruptBelowHeld.state with stops := [.batchRecovery 1, .batchRecovery 99] }
  (.interruptConfirmed 1 22 1 90)
private def cancelledStopsAck := stepConductor cancelledWithStops.state (.inboxEvent (.ackResult 1 true) none none)
#guard cancelledWithStops.state.stops == [.batchRecovery 1, .batchRecovery 99]
#guard cancelledStopsAck.state.stops == [.batchRecovery 99]

/- durable の明示 reset で budget と ack までの対象限定復旧停止を分離する。 -/
private def durableExhausted := stepConductor readyConductor
  (.inboxRestore [⟨{ id := 80, payload := fixturePayload 80 }, true⟩]
    [(⟨8, [80], 3, .unknown, true⟩, none)] [] false)
private def durableExplicit := stepConductor durableExhausted.state (.inboxEvent (.start 8 44 .explicit) none none)
private def durableExplicitInvoked := stepConductor durableExplicit.state (.inboxEvent (.invoked 44) none none)
private def durableExplicitFailed := stepConductor durableExplicitInvoked.state (.inboxEvent (.result 44 .explicitFailure) none none)
private def durableReconnect := stepConductor durableExplicitFailed.state (.batchReconnectRequested 45 8 44 1 true)
private def durableReconnected := stepConductor durableReconnect.state (.reconnectResult 45 true)
private def durableRecoveryStart := stepConductor durableReconnected.state (.batchSendRequested 8 46)
private def durableRecoveryInvoked := stepConductor durableRecoveryStart.state (.sendStarted 46 (fixturePayload 80))
private def durableRecoveryDone := stepConductor durableRecoveryInvoked.state (.sendResult 46 .completed none none)
private def durableRecoveryAck := stepConductor durableRecoveryDone.state (.inboxEvent (.ackResult 8 true) none none)
#guard durableReconnected.state.inbox.gates == [⟨8, .recovery⟩]
private def durableInboxRecovery := stepConductor durableReconnected.state (.inboxEvent (.start 8 47 .reconnect) none none)
private def durableInboxOtherGate := { durableReconnected.state with inbox := { durableReconnected.state.inbox with
  gates := durableReconnected.state.inbox.gates ++ [(⟨9, .size⟩ : InboxBudget.Gate Nat)] } }
private def durableInboxStopped := { durableReconnected.state with stops := [.batchRecovery 99] }
#guard durableInboxRecovery.inboxEffects.map (·.kind) == ["start"]
#guard durableInboxRecovery.state.inbox.gates == [⟨8, .recovery⟩]
#guard (stepConductor durableInboxOtherGate (.inboxEvent (.start 8 47 .reconnect) none none)).inboxEffects.isEmpty
#guard (stepConductor durableInboxStopped (.inboxEvent (.start 8 47 .reconnect) none none)).inboxEffects.isEmpty
#guard durableRecoveryStart.actions.length == 1
#guard durableRecoveryDone.state.inbox.gates == [⟨8, .recovery⟩, ⟨8, .ack⟩]
private def durableAckFailed := stepConductor durableRecoveryDone.state (.inboxEvent (.ackResult 8 false) none none)
#guard durableAckFailed.state.inbox.gates == [⟨8, .recovery⟩, ⟨8, .ack⟩]
#guard durableAckFailed.inboxEffects.map (·.kind) == ["retryAck", "notify"]
#guard durableRecoveryAck.state.inbox.gates.isEmpty
private def durableAckOtherInbox := { durableRecoveryDone.state.inbox with
  gates := durableRecoveryDone.state.inbox.gates ++ [(⟨9, .size⟩ : InboxBudget.Gate Nat)] }
private def durableAckOther := { durableRecoveryDone.state with
  inbox := durableAckOtherInbox
  hold := { durableRecoveryDone.state.hold with enabled := true } }
private def durableAckOtherDone := stepConductor durableAckOther (.inboxEvent (.ackResult 8 true) none none)
#guard durableAckOtherDone.state.inbox.gates == [⟨9, .size⟩]
#guard durableAckOtherDone.state.hold.enabled

/- discard の保存失敗は復旧停止を保ち、対象の確定のみ対象 recovery を除く。
   追加の recovery と他 gate は局所条件を分ける注入状態。 -/
private def discardRecoveryState := { durableExplicitFailed.state with inbox := { durableExplicitFailed.state.inbox with
  gates := durableExplicitFailed.state.inbox.gates ++
    [(⟨8, .recovery⟩ : InboxBudget.Gate Nat), (⟨9, .size⟩ : InboxBudget.Gate Nat)] } }
private def discardRecoveryRequested := stepConductor discardRecoveryState (.inboxEvent (.discard 8 .budget) none none)
private def discardRecoveryFailed := stepConductor discardRecoveryRequested.state (.inboxEvent (.discardResult 8 .budget false) none none)
private def discardRecoveryCommitted := stepConductor discardRecoveryRequested.state (.inboxEvent (.discardResult 8 .budget true) none none)
#guard discardRecoveryRequested.state.inbox.discard == some ⟨8, .budget⟩
#guard discardRecoveryFailed.state.inbox.gates.contains ⟨8, .recovery⟩
#guard discardRecoveryFailed.state.inbox.gates.contains ⟨8, .budget⟩
#guard !(discardRecoveryCommitted.state.inbox.gates.contains ⟨8, .recovery⟩)
#guard !(discardRecoveryCommitted.state.inbox.gates.contains ⟨8, .budget⟩)
#guard discardRecoveryCommitted.state.inbox.gates.contains ⟨9, .size⟩

/- 対象 batch の保存確定だけが、その batchRecovery stop を解く。
   不明な保存は結果入力を出さず、失敗・不一致結果では stop を保持する。 -/
private def discardScopedState := { discardRecoveryState with
  stops := [.batchRecovery 8, .batchRecovery 99, .batchRecovery 9, .batchRecovery ⟨.normal, 8⟩]
  hold := { discardRecoveryState.hold with enabled := true } }
private def discardScopedRequested := stepConductor discardScopedState (.inboxEvent (.discard 8 .budget) none none)
private def discardScopedFailed := stepConductor discardScopedRequested.state (.inboxEvent (.discardResult 8 .budget false) none none)
private def discardScopedWrongReason := stepConductor discardScopedRequested.state (.inboxEvent (.discardResult 8 .size true) none none)
private def discardScopedWrongBatch := stepConductor discardScopedRequested.state (.inboxEvent (.discardResult 9 .budget true) none none)
private def discardScopedCommitted := stepConductor discardScopedRequested.state (.inboxEvent (.discardResult 8 .budget true) none none)
#guard discardScopedRequested.state.stops == discardScopedState.stops
#guard discardScopedFailed.state.stops == discardScopedState.stops
#guard (stepConductor discardScopedFailed.state (.inboxEvent (.discardResult 8 .budget true) none none)).state.stops == discardScopedState.stops
#guard discardScopedWrongReason.state.stops == discardScopedState.stops
#guard discardScopedWrongBatch.state.stops == discardScopedState.stops
#guard discardScopedCommitted.state.stops == [.batchRecovery 99, .batchRecovery 9, .batchRecovery ⟨.normal, 8⟩]
#guard discardScopedCommitted.state.inbox.gates.contains ⟨9, .size⟩
#guard discardScopedCommitted.state.hold.enabled
#guard discardScopedCommitted.state.agentStatus == discardScopedState.agentStatus
#guard discardScopedCommitted.state.inbox.budget == discardScopedState.inbox.budget
#guard discardScopedCommitted.state.inboxDiscarded.contains 80
#guard (stepConductor discardScopedCommitted.state (.inboxEvent (.discardResult 8 .budget true) none none)).state.stops == discardScopedCommitted.state.stops

private def discardSizeStopped := { inboxOversized.state with stops := [.batchRecovery 1, .batchRecovery 99] }
private def discardSizeRequested := stepConductor discardSizeStopped (.inboxEvent (.discard 1 .size) none none)
private def discardSizeCommitted := stepConductor discardSizeRequested.state (.inboxEvent (.discardResult 1 .size true) none none)
#guard discardSizeRequested.state.stops == discardSizeStopped.stops
#guard discardSizeCommitted.state.stops == [.batchRecovery 99]
#guard discardSizeCommitted.state.inboxDiscarded.contains 10

/- 未関係な gate がなく availability が許す場合のみ、次の item を選択できる。 -/
private def discardLaterState := { durableExplicitFailed.state with
  agentStatus := .unknown
  stops := [.batchRecovery 8]
  inbox := { durableExplicitFailed.state.inbox with items := durableExplicitFailed.state.inbox.items ++ [(⟨81, true⟩ : InboxBudget.Item Nat)] }
  inboxPayloads := durableExplicitFailed.state.inboxPayloads ++ [(⟨81, fixturePayload 81⟩ : InboxItem Nat Nat fixtureAssumption)] }
private def discardLaterRequested := stepConductor discardLaterState (.inboxEvent (.discard 8 .budget) none none)
private def discardLaterCommitted := stepConductor discardLaterRequested.state (.inboxEvent (.discardResult 8 .budget true) none none)
private def discardLaterSelected := stepConductor discardLaterCommitted.state (.inboxEvent (.select 9 [81]) none none)
#guard discardLaterCommitted.state.stops.isEmpty
#guard discardLaterSelected.inboxEffects.map (·.kind) == ["preflight", "scheduled"]

/- ack 待ち batch は、同じ batch の budget gate があっても discard できない。 -/
private def discardAckState := { durableRecoveryDone.state with
  inbox := { durableRecoveryDone.state.inbox with gates := durableRecoveryDone.state.inbox.gates ++ [(⟨8, .budget⟩ : InboxBudget.Gate Nat)] } }
private def discardAckRequested := stepConductor discardAckState (.inboxEvent (.discard 8 .budget) none none)
#guard discardAckRequested.state.inbox.discard.isNone
#guard discardAckRequested.state.stops == discardAckState.stops
#guard discardAckRequested.state.inbox.batches == discardAckState.inbox.batches
#guard (stepConductor discardAckRequested.state (.inboxEvent (.discardResult 8 .budget true) none none)).state.stops == discardAckState.stops

/-- 受理、commit、選択、size、実際の lease と payload が一つの state を通る。 -/
def payloadAccept := stepConductor readyConductor (.inboxAccept ⟨inboxItem, false⟩)
def payloadCommit := stepConductor payloadAccept.state (.inboxAcceptResult 11 true)
def payloadSelect := stepConductor payloadCommit.state
  (.inboxEvent (.select 1 [11]) none none)
def payloadSized := stepConductor payloadSelect.state
  (.inboxEvent (.sizeResult 1 true) none none)
def payloadStart := stepConductor payloadSized.state
  (.inboxEvent (.start 1 20 .initial) none none)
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
  (.inboxEvent (.start 1 20 .recovery) none none)
def noticeBlocked := stepConductor { noticeRestore.state with agentStatus := .failed }
  (.inboxEvent (.start 1 20 .recovery) none none)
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

/- 停止理由は独立して残る。reconnect は inbox gate を解除しない。 -/
private def stopSend := stepConductor readyConductor (.sendRequested 70 (fixturePayload 1))
private def stopFailed := stepConductor stopSend.state (.sendResult 70 .failed (some false) none)
private def stopRestored := stepConductor stopFailed.state
  (.inboxRestore [] [(⟨80, [], 3, .unknown, true⟩, none)] [] true)
private def stopReconnect := stepConductor stopRestored.state (.reconnectRequested 71)
private def stopConnected := stepConductor stopReconnect.state (.reconnectResult 71 true)
private def stopDiscard := stepConductor stopConnected.state
  (.inboxEvent (.discard 80 .budget) none none)
private def stopDiscarded := stepConductor stopDiscard.state
  (.inboxEvent (.discardResult 80 .budget true) none none)
#guard stopConnected.state.agentStatus == .unknown && stopConnected.state.stops.isEmpty
#guard stopConnected.state.hold.enabled && stopConnected.state.inboxBlocked
#guard (stepConductor stopConnected.state (.sendRequested 72 (fixturePayload 2))).actions.isEmpty
#guard (stepConductor stopConnected.state (.dispatchSchedule 0 true (some 1048576))).dispatchSelection == some none
#guard !stopDiscarded.state.inboxBlocked && stopDiscarded.state.hold.enabled
#guard canDispatch stopDiscarded.state

/- 通常 queue の inform は選択主体にならないが、解除済み held の全件選択は mode を見ない。 -/
private def informConnectivity : HoldItem Nat :=
  { id := 81, kind := .holdable, trigger := false,
    selection := some { kind := .connectivity, mode := .inform } }
private def informQueued := (stepConductor readyConductor
  (.queueArrival informConnectivity (fixturePayload 81) false)).state
private def informOrdinary := stepConductor informQueued (.dispatchSchedule 0 true (some 1048576))
private def informHeld := (stepConductor { informQueued with hold := { informQueued.hold with enabled := true } }
  .holdBuffer).state
private def informReleased := (stepConductor informHeld (.holdSet false)).state
private def informSelected := stepConductor informReleased (.dispatchSchedule 0 true (some 1048576))
#guard informOrdinary.dispatchSelection == some none
#guard informHeld.hold.held.map (·.id) == [81]
#guard match informSelected.dispatchSelection with
  | some (some selected) => selected.fromHeld && selected.result.batch.source == .held &&
      selected.result.batch.events.map (·.id) == [81]
  | _ => false
#guard informSelected.state.hold.held.map (·.id) == [81]
#guard (stepConductor informSelected.state (.holdRemove [81])).state.hold.held.map (·.id) == [81]

/- 正規 queue 入力は内容を保持し、複製・単純削除を拒否する。batch 移管は未接続。 -/
private def queuedMemberA : HoldItem Nat :=
  { id := 91, kind := .worker, selection := some { kind := .workerCompleted, name := "a" } }
private def queuedMemberB : HoldItem Nat :=
  { id := 92, kind := .worker, selection := some { kind := .workerCompleted, name := "a" } }
private def queueContentA := stepConductor readyConductor (.queueArrival queuedMemberA (fixturePayload 101) false)
private def queueContentB := stepConductor queueContentA.state (.queueArrival queuedMemberB (fixturePayload 102) false)
private def queueDuplicate := stepConductor queueContentB.state (.queueArrival queuedMemberA (fixturePayload 999) false)
private def queueHold := stepConductor queueContentB.state (.holdSet true)
private def queueBuffered := stepConductor queueHold.state .holdBuffer
private def queueReleased := stepConductor queueBuffered.state (.holdSet false)
#guard queueContentB.state.hold.queue.map (·.id) == [91, 92]
#guard queueContentB.state.queuedContents.map (fun x => x.payload.value) == [101, 102]
#guard queueDuplicate.queueAccepted.isNone
#guard queueDuplicate.state.queuedContents.map (fun x => x.payload.value) == [101, 102]
#guard (stepConductor queueContentB.state (.queueRemove [91])).state.hold.queue.map (·.id) == [91, 92]
#guard queueReleased.state.hold.held.map (·.id) == [91, 92]
#guard queueReleased.state.queuedContents.map (fun x => x.payload.value) == [101, 102]
#guard (stepConductor queueReleased.state (.queueArrival queuedMemberA (fixturePayload 999) false)).queueAccepted.isNone
#guard (stepConductor queueReleased.state (.holdRemove [91])).state.hold.held.map (·.id) == [91, 92]
#guard (stepConductor readyConductor (.queueArrival queuedMemberA (fixturePayload 101) true)).state.queuedContents.isEmpty

-- 同じ外部 ID は現在の queue / durable 別欄では干渉しない。共通 batch の識別は未接続。
private def queuedLease := stepConductor queueContentB.state (.sendRequested 93 (fixturePayload 103))
private def queuedDuringRestore := stepConductor queuedLease.state
  (.inboxRestore [⟨{ id := 91, payload := fixturePayload 201 }, true⟩]
    [(⟨1, [91], 1, .unknown, true⟩, none)] [] false)
#guard queuedDuringRestore.state.hold.queue.map (·.id) == [91, 92]
#guard queuedDuringRestore.state.queuedContents.map (fun x => x.payload.value) == [101, 102]
#guard itemPayloads queuedDuringRestore.state.inboxPayloads == [201]
#guard match queuedDuringRestore.state.lease with
  | some (.send 93 payload) => payload.value == 103
  | _ => false

/- 選択確定から明示 reconnect 後の同一 batch 再送までを正規入口で通す。 -/
private def normalKey : InboxBudget.BatchKey Nat := ⟨.normal, 1⟩
private def durableSameKey : InboxBudget.BatchKey Nat := ⟨.durable, 1⟩
private def normalSeed : ConductorState Nat fixtureAssumption :=
  { queueContentB.state with inbox := {
    batches := [{ id := durableSameKey, items := [77], exempt := false, phase := .unknown }]
    budget := [(durableSameKey, 2)]
    generations := [(durableSameKey, 4)] } }
private def normalCommitted := stepConductor normalSeed (.dispatchCommit 1 0 true none)
private def collidingDurableAccept := stepConductor normalCommitted.state
  (.inboxAccept ⟨{ id := 91, payload := fixturePayload 901 }, true⟩)
private def collidingDurableCommit := stepConductor collidingDurableAccept.state (.inboxAcceptResult 91 true)
private def collidingDurableSelect := stepConductor collidingDurableCommit.state (.inboxEvent (.select 4 [91]) none none)
private def collidingDurableSize := stepConductor collidingDurableSelect.state (.inboxEvent (.sizeResult 4 true) none none)
private def collidingDurableStart := stepConductor collidingDurableSize.state (.inboxEvent (.start 4 401 .initial) none none)
private def collidingDurableInvoked := stepConductor collidingDurableStart.state (.inboxEvent (.invoked 401) none none)
private def collidingDurableFinished := stepConductor collidingDurableInvoked.state (.inboxEvent (.result 401 .finished) none none)
private def collidingDurableAck := stepConductor collidingDurableFinished.state (.inboxEvent (.ackResult 4 true) none none)
private def normalFirstStart := stepConductor normalCommitted.state (.batchSendRequested normalKey 301)
private def normalRestoreDuringSend := stepConductor normalFirstStart.state (.inboxRestore [] [] [] false)
private def normalInvokedAfterRestore := stepConductor normalRestoreDuringSend.state (.sendStarted 301 (fixturePayload 10))
private def normalFirstInvoked := stepConductor normalFirstStart.state (.sendStarted 301 (fixturePayload 10))
private def correlatedUnavailable := stepConductor normalFirstInvoked.state (.batchAvailabilityUpdated normalKey 301 1 false)
private def staleAvailability := stepConductor normalFirstInvoked.state (.batchAvailabilityUpdated normalKey 301 2 false)
private def wrongLeaseAvailability := stepConductor normalFirstInvoked.state (.batchAvailabilityUpdated durableSameKey 301 1 false)
private def normalFirstFailed := stepConductor normalFirstInvoked.state (.sendResult 301 .failed none none)
private def normalReconnect := stepConductor normalFirstFailed.state
  (.batchReconnectRequested 302 normalKey 301 1 true)
private def normalConnected := stepConductor normalReconnect.state (.reconnectResult 302 true)
private def normalSecondStart := stepConductor normalConnected.state (.batchSendRequested normalKey 303)
private def normalDuplicateSuccess := stepConductor normalSecondStart.state (.reconnectResult 302 true)
#guard collidingDurableSelect.inboxEffects.map (·.kind) == ["preflight", "scheduled"]
#guard collidingDurableAck.state.queuedContents.map (fun x => x.payload.value) == [101, 102]
#guard (collidingDurableAck.state.inbox.batches.find? (fun b => b.id == normalKey)).any (fun b => b.items == [91, 92])
#guard collidingDurableAck.state.inboxPayloads.isEmpty
#guard normalCommitted.state.hold.queue.isEmpty
#guard InboxBudget.budgetLookup normalCommitted.state.inbox.budget normalKey == 0
#guard (normalCommitted.state.inbox.batches.find? (fun b => b.id == normalKey)).any fun b =>
  b.items == [91, 92] && b.selectedMembers.any (fun events => events.map (·.id) == [91, 92])
#guard normalCommitted.state.queuedContents.map (fun x => x.payload.value) == [101, 102]
#guard InboxBudget.budgetLookup normalFirstStart.state.inbox.budget normalKey == 0
#guard normalRestoreDuringSend.state.history.current == normalFirstStart.state.history.current
#guard normalInvokedAfterRestore.state.history.attempts.map (·.id) == [301]
#guard InboxBudget.budgetLookup normalInvokedAfterRestore.state.inbox.budget normalKey == 1
#guard InboxBudget.budgetLookup normalFirstInvoked.state.inbox.budget normalKey == 1
#guard !correlatedUnavailable.state.agentAvailable && correlatedUnavailable.state.history.availabilityUpdates == [false]
#guard staleAvailability.state.agentAvailable && staleAvailability.state.history.availabilityUpdates.isEmpty
#guard wrongLeaseAvailability.state.agentAvailable && wrongLeaseAvailability.state.history.availabilityUpdates.isEmpty
#guard normalFirstFailed.state.lastResult == some (301, .failed)
#guard (normalFirstFailed.state.inbox.batches.find? (fun b => b.id == normalKey)).any fun b =>
  b.items == [91, 92] && b.lastAttempt == some 301
#guard InboxBudget.budgetLookup normalConnected.state.inbox.budget normalKey == 0
#guard InboxBudget.budgetLookup normalConnected.state.inbox.generations normalKey == 2
#guard InboxBudget.budgetLookup normalConnected.state.inbox.budget durableSameKey == 2
#guard InboxBudget.budgetLookup normalConnected.state.inbox.generations durableSameKey == 4
#guard (normalConnected.state.inbox.batches.find? (fun b => b.id == durableSameKey)).any (fun b => b.items == [77])
#guard normalConnected.state.lastResult == some (301, .failed)
#guard normalSecondStart.state.queuedContents.map (fun x => x.payload.value) == [101, 102]
#guard normalSecondStart.replayNotice == some ⟨301, .reconnectFailed⟩
#guard normalSecondStart.state.history.attempts.map (·.id) == [301, 303]
#guard normalSecondStart.state.history.results.any (fun result => result.id == 301 && result.result == .normal .failed)
#guard (normalSecondStart.state.inbox.batches.find? (fun b => b.id == normalKey)).any fun b =>
  b.items == [91, 92] && b.attempt.any (fun a => a.id == 303 && a.generation == some 2)
#guard normalDuplicateSuccess.state.inbox == normalSecondStart.state.inbox
#guard match normalDuplicateSuccess.state.lease with
  | some (.batchSend key 303) => key == normalKey
  | _ => false

/- 自動成功は既存 budget を保つ。失敗・相関違い・古い成功も reset しない。 -/
private def autoReconnect := stepConductor normalFirstFailed.state
  (.batchReconnectRequested 311 normalKey 301 1 false)
private def autoConnected := stepConductor autoReconnect.state (.reconnectResult 311 true)
private def autoRetry := stepConductor autoConnected.state (.batchSendRequested normalKey 312)
private def failedReconnect := stepConductor normalReconnect.state (.reconnectResult 302 false)
private def staleReconnect := stepConductor normalReconnect.state (.reconnectResult 999 true)
private def wrongPrevious := stepConductor normalFirstFailed.state
  (.batchReconnectRequested 313 normalKey 999 1 true)
private def wrongGeneration := stepConductor normalFirstFailed.state
  (.batchReconnectRequested 314 normalKey 301 2 true)
private def wrongBatch := stepConductor normalFirstFailed.state
  (.batchReconnectRequested 319 durableSameKey 301 4 true)
private def duplicateAfterNewGeneration := stepConductor normalConnected.state (.reconnectResult 302 true)
private def secondInvoked := stepConductor normalSecondStart.state (.sendStarted 303 (fixturePayload 10))
private def secondFailed := stepConductor secondInvoked.state (.sendResult 303 .failed none none)
private def oldOperation := stepConductor secondFailed.state (.batchReconnectRequested 317 normalKey 301 1 true)
private def nextBatchReconnect := stepConductor secondFailed.state (.batchReconnectRequested 318 normalKey 303 2 true)
private def lateFirstResult := stepConductor nextBatchReconnect.state (.reconnectResult 302 true)
private def stoppedByOther : ConductorState Nat fixtureAssumption := { normalFirstFailed.state with
  inbox := { normalFirstFailed.state.inbox with gates := [⟨durableSameKey, .size⟩] } }
private def reconnectWithOtherGate := stepConductor stoppedByOther (.batchReconnectRequested 315 normalKey 301 1 true)
private def connectedWithOtherGate := stepConductor reconnectWithOtherGate.state (.reconnectResult 315 true)
private def blockedRetry := stepConductor connectedWithOtherGate.state (.batchSendRequested normalKey 316)
private def unrelatedStopDuringSend := { normalFirstInvoked.state with stops := [.batchRecovery 999] }
private def normalCompletedOtherStop := stepConductor unrelatedStopDuringSend (.sendResult 301 .completed none none)
#guard normalCompletedOtherStop.state.stops == [.batchRecovery 999]
#guard (stepConductor unrelatedStopDuringSend (.sendResult 301 .failed none none)).state.stops ==
  [.batchRecovery 999, .batchRecovery normalKey]
#guard InboxBudget.budgetLookup autoConnected.state.inbox.budget normalKey == 1
#guard InboxBudget.budgetLookup autoConnected.state.inbox.generations normalKey == 1
#guard InboxBudget.budgetLookup autoConnected.state.inbox.budget durableSameKey == 2
#guard match autoRetry.state.lease with
  | some (.batchSend key 312) => key == normalKey
  | _ => false
#guard failedReconnect.state.inbox == normalFirstFailed.state.inbox
#guard failedReconnect.state.lastResult == some (301, .failed)
#guard failedReconnect.state.stops == [.batchRecovery normalKey]
#guard staleReconnect.state.inbox == normalReconnect.state.inbox
#guard match staleReconnect.state.lease with
  | some (.batchReconnect 302 key 301 1 true) => key == normalKey
  | _ => false
#guard wrongPrevious.state.inbox == normalFirstFailed.state.inbox && wrongPrevious.state.lease.isNone
#guard wrongGeneration.state.inbox == normalFirstFailed.state.inbox && wrongGeneration.state.lease.isNone
#guard wrongBatch.state.inbox == normalFirstFailed.state.inbox && wrongBatch.state.lease.isNone
#guard duplicateAfterNewGeneration.state.inbox == normalConnected.state.inbox
#guard oldOperation.state.inbox == secondFailed.state.inbox && oldOperation.state.lease.isNone
#guard lateFirstResult.state.inbox == nextBatchReconnect.state.inbox
#guard match lateFirstResult.state.lease with
  | some (.batchReconnect 318 key 303 2 true) => key == normalKey
  | _ => false
#guard InboxBudget.budgetLookup lateFirstResult.state.inbox.budget normalKey == 1
#guard InboxBudget.budgetLookup lateFirstResult.state.inbox.generations normalKey == 2
#guard connectedWithOtherGate.state.inbox.gates == [⟨durableSameKey, .size⟩]
#guard InboxBudget.budgetLookup connectedWithOtherGate.state.inbox.budget normalKey == 0
#guard blockedRetry.state.lease.isNone && blockedRetry.actions.isEmpty
private def multipleStops : ConductorState Nat fixtureAssumption :=
  { normalFirstFailed.state with stops := [.batchRecovery normalKey, .batchRecovery 999] }
private def multipleReconnect := stepConductor multipleStops (.batchReconnectRequested 320 normalKey 301 1 true)
private def multipleConnected := stepConductor multipleReconnect.state (.reconnectResult 320 true)
private def multipleRetry := stepConductor multipleConnected.state (.batchSendRequested normalKey 321)
#guard multipleConnected.state.stops == [.batchRecovery 999]
#guard multipleRetry.state.lease.isNone && multipleRetry.actions.isEmpty

/- B1: 3 単位目の成功で対象 budget gate を除き、通常後続へ進む。 -/
private def b1Start100 := stepConductor normalCommitted.state (.batchSendRequested normalKey 100)
private def b1Invoked100 := stepConductor b1Start100.state (.sendStarted 100 (fixturePayload 1))
private def b1Failed100 := stepConductor b1Invoked100.state (.sendResult 100 .failed none none)
private def b1Reconnect100 := stepConductor b1Failed100.state (.batchReconnectRequested 200 normalKey 100 1 false)
private def b1Connected100 := stepConductor b1Reconnect100.state (.reconnectResult 200 true)
private def b1Start101 := stepConductor b1Connected100.state (.batchSendRequested normalKey 101)
private def b1Invoked101 := stepConductor b1Start101.state (.sendStarted 101 (fixturePayload 2))
private def b1Failed101 := stepConductor b1Invoked101.state (.sendResult 101 .failed none none)
private def b1Reconnect101 := stepConductor b1Failed101.state (.batchReconnectRequested 201 normalKey 101 1 false)
private def b1Connected101 := stepConductor b1Reconnect101.state (.reconnectResult 201 true)
private def b1Start102 := stepConductor b1Connected101.state (.batchSendRequested normalKey 102)
private def b1Invoked102 := stepConductor b1Start102.state (.sendStarted 102 (fixturePayload 3))
private def b1WrongResult := stepConductor b1Invoked102.state (.sendResult 999 .completed none none)
private def b1Failed102 := stepConductor b1Invoked102.state (.sendResult 102 .failed none none)
private def b1Finished102 := stepConductor b1Invoked102.state (.sendResult 102 .completed none none)
private def b1NextItem : HoldItem Nat :=
  { id := 93, kind := .worker, selection := some { kind := .workerCompleted, name := "b" } }
private def b1NextQueued := stepConductor b1Finished102.state (.queueArrival b1NextItem (fixturePayload 103) false)
private def b1NextCommitted := stepConductor b1NextQueued.state (.dispatchCommit 2 0 true none)
private def b1NextStarted := stepConductor b1NextCommitted.state (.batchSendRequested ⟨.normal, 2⟩ 103)
private def b1NextInvoked := stepConductor b1NextStarted.state (.sendStarted 103 (fixturePayload 4))
#guard InboxBudget.budgetLookup b1Connected100.state.inbox.budget normalKey == 1
#guard InboxBudget.budgetLookup b1Connected101.state.inbox.budget normalKey == 2
#guard InboxBudget.budgetLookup b1Invoked102.state.inbox.budget normalKey == 3
#guard b1Invoked102.state.inbox.gates == [⟨normalKey, .budget⟩]
#guard b1WrongResult.state.inbox.gates == [⟨normalKey, .budget⟩]
#guard b1Failed102.state.inbox.gates == [⟨normalKey, .budget⟩]
#guard b1Finished102.state.inbox.gates.isEmpty && canDispatch b1Finished102.state
#guard (b1Finished102.state.inbox.batches.find? (fun b => b.id == normalKey)).isNone
#guard InboxBudget.budgetLookup b1Finished102.state.inbox.budget normalKey == 3
#guard b1Finished102.state.inbox.generations == b1Invoked102.state.inbox.generations
#guard b1Finished102.state.inbox.charges == b1Invoked102.state.inbox.charges
#guard b1Finished102.state.history.attempts.map (·.id) == [100, 101, 102]
#guard b1Finished102.state.history.results.map (·.result) == [.normal .failed, .normal .failed, .normal .completed]
#guard match b1NextStarted.state.lease with
  | some (.batchSend key 103) => key == ⟨.normal, 2⟩
  | _ => false
#guard b1NextInvoked.state.history.attempts.any (fun fact => fact.id == 103 && fact.invocationObserved)

/- 他 gate と stop を注入した状態でも、正規完了は対象の budget 理由だけを除く。 -/
private def b1OtherGates : List (InboxBudget.Gate Nat) :=
  [⟨normalKey, .budget⟩, ⟨normalKey, .size⟩, ⟨normalKey, .ack⟩,
   ⟨durableSameKey, .budget⟩, ⟨durableSameKey, .size⟩, ⟨durableSameKey, .ack⟩]
private def b1OtherStops : ConductorState Nat fixtureAssumption := { b1Invoked102.state with
  inbox := { b1Invoked102.state.inbox with gates := b1OtherGates }
  stops := [.batchRecovery 999, .batchRecovery durableSameKey] }
private def b1Held := stepConductor b1OtherStops (.holdSet true)
private def b1Shutdown := stepConductor b1Held.state (.shutdownRequested .close)
private def b1FinishedWithOtherStops := stepConductor b1Shutdown.state (.sendResult 102 .completed none none)
#guard b1FinishedWithOtherStops.state.inbox.gates == b1OtherGates.drop 1
#guard b1FinishedWithOtherStops.state.stops == [.batchRecovery 999, .batchRecovery durableSameKey]
#guard b1FinishedWithOtherStops.state.hold.enabled
#guard b1FinishedWithOtherStops.state.shutdownMode == some .close
#guard !canDispatch b1FinishedWithOtherStops.state
#guard b1FinishedWithOtherStops.state.history.results.map (·.result) == [.normal .failed, .normal .failed, .normal .completed]

/- A を B が、B を C が取り消し、それぞれ送り直さない。 -/
private def nestedWorker : HoldItem Nat :=
  { id := 501, kind := .worker, selection := some { kind := .workerFailed, name := "a" } }
private def nestedB : HoldItem Nat :=
  { id := 502, kind := .operatorInput, selection := some { kind := .operator } }
private def nestedC : HoldItem Nat :=
  { id := 503, kind := .operatorInput, selection := some { kind := .operator } }
private def nestedLater : HoldItem Nat :=
  { id := 504, kind := .worker, selection := some { kind := .workerCompleted, name := "later" } }
private def keyA : InboxBudget.BatchKey Nat := ⟨.normal, 100⟩
private def keyB : InboxBudget.BatchKey Nat := ⟨.normal, 101⟩
private def keyC : InboxBudget.BatchKey Nat := ⟨.normal, 102⟩
private def nestedAQueued := stepConductor readyConductor (.queueArrival nestedWorker (fixturePayload 601) false)
private def nestedACommit := stepConductor nestedAQueued.state (.dispatchCommit 100 0 true none)
private def nestedAStart := stepConductor nestedACommit.state (.batchSendRequested keyA 1000)
private def nestedAInvoked := stepConductor nestedAStart.state (.sendStarted 1000 (fixturePayload 1))
private def nestedBArrived := stepConductor nestedAInvoked.state (.queueArrival nestedB (fixturePayload 602) false)
private def nestedABegin := stepConductor nestedBArrived.state (.interruptBegin keyA 1000 1 502)
private def nestedAConfirmed := stepConductor nestedABegin.state (.interruptConfirmed keyA 1000 1 502)
private def nestedBCommit := stepConductor nestedAConfirmed.state (.dispatchCommit 101 0 true none)
private def nestedBStart := stepConductor nestedBCommit.state (.batchSendRequested keyB 1001)
private def nestedBInvoked := stepConductor nestedBStart.state (.sendStarted 1001 (fixturePayload 2))
private def nestedCArrived := stepConductor nestedBInvoked.state (.queueArrival nestedC (fixturePayload 603) false)
private def nestedBBegin := stepConductor nestedCArrived.state (.interruptBegin keyB 1001 1 503)
private def nestedBConfirmed := stepConductor nestedBBegin.state (.interruptConfirmed keyB 1001 1 503)
private def nestedCCommit := stepConductor nestedBConfirmed.state (.dispatchCommit 102 0 true none)
private def nestedCStart := stepConductor nestedCCommit.state (.batchSendRequested keyC 1002)
private def nestedCInvoked := stepConductor nestedCStart.state (.sendStarted 1002 (fixturePayload 3))
private def nestedCFinished := stepConductor nestedCInvoked.state (.sendResult 1002 .completed none none)
#guard !nestedABegin.state.hold.enabled && nestedABegin.actions.length == 1
#guard nestedABegin.state.pendingCancel == some ⟨keyA, 1000, 1, 502⟩
#guard nestedAConfirmed.state.pendingCancel.isNone && nestedAConfirmed.workerFailuresDelivered.isEmpty
#guard (nestedAConfirmed.state.inbox.batches.find? (fun b => b.id == keyA)).isNone
#guard nestedBConfirmed.state.pendingCancel.isNone
#guard (nestedBConfirmed.state.inbox.batches.find? (fun b => b.id == keyB)).isNone
#guard InboxBudget.budgetLookup nestedBConfirmed.state.inbox.budget keyA == 0
#guard InboxBudget.budgetLookup nestedBConfirmed.state.inbox.budget keyB == 0
#guard nestedBConfirmed.state.history.interruptions == [(keyA, 1000, 1), (keyB, 1001, 1)]
#guard nestedCStart.actions.length == 1 && nestedCInvoked.state.started == some 1002
#guard !nestedCFinished.state.hold.enabled && nestedCFinished.state.pendingCancel.isNone
#guard (stepConductor nestedCFinished.state (.batchSendRequested keyA 1003)).actions.isEmpty
#guard (stepConductor nestedCFinished.state (.batchSendRequested keyB 1004)).actions.isEmpty

/- normal 取消の寿命終了は、閾値非跨ぎや未計上でも対象 budget gate だけを除く。 -/
private def normalOtherGates : List (InboxBudget.Gate Nat) :=
  [⟨keyA, .size⟩, ⟨keyA, .ack⟩, ⟨keyA, .recovery⟩, ⟨keyB, .budget⟩]
private def normalCancelWithGate := { nestedABegin.state with inbox :=
  { nestedABegin.state.inbox with gates := ⟨keyA, .budget⟩ :: normalOtherGates } }
private def normalCancelledGate := stepConductor normalCancelWithGate (.interruptConfirmed keyA 1000 1 502)
#guard normalCancelledGate.state.inbox.gates == normalOtherGates
#guard InboxBudget.budgetLookup normalCancelWithGate.inbox.budget keyA == 1
#guard InboxBudget.budgetLookup normalCancelledGate.state.inbox.budget keyA == 0
#guard normalCancelledGate.inboxEffects.map (·.kind) == ["interrupted"]
#guard normalCancelledGate.state.agentStatus == normalCancelWithGate.agentStatus
#guard (normalCancelledGate.state.inbox.batches.find? (fun b => b.id == keyA)).isNone
#guard (stepConductor normalCancelWithGate (.interruptConfirmed keyB 1000 1 502)).state.inbox == normalCancelWithGate.inbox
#guard (stepConductor normalCancelWithGate (.interruptConfirmed keyA 1001 1 502)).state.inbox == normalCancelWithGate.inbox
#guard (stepConductor normalCancelWithGate (.interruptConfirmed keyA 1000 2 502)).state.inbox == normalCancelWithGate.inbox
#guard (stepConductor normalCancelWithGate (.interruptConfirmed keyA 1000 1 503)).state.inbox == normalCancelWithGate.inbox
private def normalStale := { normalCancelWithGate with inbox :=
  (InboxBudget.resetBatchBudget (normalCancelWithGate.inbox.view true) keyA).core }
#guard normalStale.inbox.gates.contains ⟨keyA, .budget⟩
#guard (stepConductor normalStale (.interruptConfirmed keyA 1000 1 502)).state.inbox == normalStale.inbox
private def normalUnchargedArrival := stepConductor nestedAStart.state (.queueArrival nestedB (fixturePayload 602) false)
private def normalUnchargedBegin := stepConductor normalUnchargedArrival.state (.interruptBegin keyA 1000 1 502)
private def normalUnchargedGated := { normalUnchargedBegin.state with inbox :=
  { normalUnchargedBegin.state.inbox with gates := ⟨keyA, .budget⟩ :: normalOtherGates } }
private def normalUnchargedDone := stepConductor normalUnchargedGated (.interruptConfirmed keyA 1000 1 502)
#guard normalUnchargedBegin.state.pendingCancel.isSome
#guard normalUnchargedDone.state.inbox.gates == normalOtherGates
#guard normalUnchargedDone.state.inbox.budget == normalUnchargedGated.inbox.budget
#guard normalUnchargedDone.state.inbox.charges == normalUnchargedGated.inbox.charges
#guard (normalUnchargedDone.state.inbox.batches.find? (fun b => b.id == keyA)).isNone
private def ordinaryHoldDuringCancel := { nestedABegin.state with hold := { nestedABegin.state.hold with enabled := true } }
private def cancelledWithOrdinaryHold := stepConductor ordinaryHoldDuringCancel (.interruptConfirmed keyA 1000 1 502)
#guard cancelledWithOrdinaryHold.state.hold.enabled
#guard cancelledWithOrdinaryHold.state.pendingCancel.isNone

/- cancel 不可 / 失敗は warning を出し、進行中 batch を保留としない。 -/
private def earlyReleased := stepConductor nestedABegin.state (.holdSet false)
private def cancelFailed := stepConductor nestedABegin.state (.interruptCancelFailed keyA 1000 1 502)
private def falseConfirmation := stepConductor cancelFailed.state (.interruptConfirmed keyA 1000 1 502)
private def fallbackACompleted := stepConductor cancelFailed.state (.sendResult 1000 .completed none none)
private def fallbackBCommit := stepConductor fallbackACompleted.state (.dispatchCommit 121 0 true none)
private def fallbackBStart := stepConductor fallbackBCommit.state (.batchSendRequested ⟨.normal, 121⟩ 1021)
private def fallbackBInvoked := stepConductor fallbackBStart.state (.sendStarted 1021 (fixturePayload 2))
private def unknownDuringCancel := stepConductor nestedABegin.state (.sendResult 1000 .unknown none none)
#guard match cancelFailed.actions with
  | [.interruptWarningNext key 1000 1 502 .apiFailure] => key == keyA
  | _ => false
#guard cancelFailed.state.lease.isSome
#guard falseConfirmation.state.inbox == cancelFailed.state.inbox
#guard fallbackACompleted.state.pendingCancel.isNone
#guard !(fallbackACompleted.state.inbox.batches.any (fun b => b.id == keyA))
#guard fallbackBInvoked.state.started == some 1021 && fallbackBInvoked.state.pendingCancel.isNone
#guard (unknownDuringCancel.state.inbox.batches.find? (fun b => b.id == keyA)).any (fun b => b.phase == .unknown)
#guard unknownDuringCancel.state.pendingCancel.isNone

/- inq-6: 成功 return だけでは因果を確認せず、結果を別に待つ。 -/
private def cancelUncertain := stepConductor nestedABegin.state (.interruptCausalityUnknown keyA 1000 1 502)
private def cancelUncertainReleased := stepConductor earlyReleased.state (.interruptCausalityUnknown keyA 1000 1 502)
private def uncertainFalseConfirmation := stepConductor cancelUncertain.state (.interruptConfirmed keyA 1000 1 502)
private def uncertainUnknown := stepConductor cancelUncertain.state (.sendResult 1000 .unknown none none)
private def uncertainFinished := stepConductor cancelUncertain.state (.sendResult 1000 .completed none none)
private def uncertainLate := stepConductor uncertainFinished.state (.interruptCausalityUnknown keyA 1000 1 502)
private def unknownLate := stepConductor unknownDuringCancel.state (.interruptCancelFailed keyA 1000 1 502)
private def uncertainWrong := stepConductor nestedABegin.state (.interruptCausalityUnknown keyA 1000 2 502)
private def uncertainStaleState := { nestedABegin.state with inbox :=
  (InboxBudget.resetBatchBudget (nestedABegin.state.inbox.view true) keyA).core }
private def uncertainStale := stepConductor uncertainStaleState (.interruptCausalityUnknown keyA 1000 1 502)
#guard match cancelUncertain.actions with
  | [.interruptWarningNext key 1000 1 502 .causalUnknown] => key == keyA
  | _ => false
#guard cancelUncertain.state.lease.isSome && cancelUncertain.state.inbox == nestedABegin.state.inbox
#guard cancelUncertain.state.history.interruptions == nestedABegin.state.history.interruptions
#guard cancelUncertain.state.pendingCancel.isNone
#guard !cancelUncertainReleased.state.hold.enabled && cancelUncertainReleased.state.lease.isSome
#guard cancelUncertainReleased.state.pendingCancel.isNone
#guard uncertainFalseConfirmation.state.inbox == cancelUncertain.state.inbox
#guard uncertainUnknown.state.history.interruptions.isEmpty && uncertainUnknown.state.stops.contains (.batchRecovery keyA)
#guard InboxBudget.budgetLookup uncertainUnknown.state.inbox.budget keyA == 1
#guard uncertainUnknown.state.inbox.charges.any (fun charge => charge.batch == keyA && charge.attempt == 1000 && !charge.excluded)
#guard uncertainUnknown.state.pendingCancel.isNone
#guard (stepConductor uncertainUnknown.state (.batchSendRequested keyA 1022)).actions.isEmpty
#guard uncertainFinished.state.history.results.any (fun result => result.id == 1000 && result.result == .normal .completed)
#guard uncertainLate.actions.isEmpty && uncertainLate.state.history.results == uncertainFinished.state.history.results
#guard unknownLate.actions.isEmpty && unknownLate.state.history.results == unknownDuringCancel.state.history.results
#guard uncertainWrong.actions.isEmpty && uncertainWrong.state.pendingCancel.isSome
#guard uncertainStale.actions.isEmpty && uncertainStale.state.pendingCancel.isSome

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

/- schedule は send と違い availability / batch stop / lease を直接 gate にしない。 -/
private def choiceWithLease := { choiceState with
  agentStatus := .failed, stops := [.batchRecovery 70], lease := some (.reconnect 71) }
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

/- inq-4: 開始済み自動 operation は send と重なり、未完了なら lease を継ぐ。 -/
private def activeStarted := stepConductor normalFirstInvoked.state
  (.automaticReconnectStarted 800 normalKey 301 1)
private def activeDuplicate := stepConductor activeStarted.state
  (.automaticReconnectStarted 800 normalKey 301 1)
private def activeWrongStart := stepConductor normalFirstInvoked.state
  (.automaticReconnectStarted 801 durableSameKey 301 1)
private def activeWrongAttempt := stepConductor activeStarted.state
  (.automaticReconnectResult 800 normalKey 999 1 true)
private def activeWrongBatch := stepConductor activeStarted.state
  (.automaticReconnectResult 800 durableSameKey 301 1 true)
private def activeWrongGeneration := stepConductor activeStarted.state
  (.automaticReconnectResult 800 normalKey 301 2 true)
private def activeWrongOperation := stepConductor activeStarted.state
  (.automaticReconnectResult 801 normalKey 301 1 true)
private def activeSendFirst := stepConductor activeStarted.state (.sendResult 301 .failed none none)
private def activeLegacyResult := stepConductor activeSendFirst.state (.reconnectResult 800 true)
private def activeSendFirstDone := stepConductor activeSendFirst.state
  (.automaticReconnectResult 800 normalKey 301 1 true)
private def activeDuplicateResult := stepConductor activeSendFirstDone.state
  (.automaticReconnectResult 800 normalKey 301 1 true)
private def activeReconnectFirst := stepConductor activeStarted.state
  (.automaticReconnectResult 800 normalKey 301 1 true)
private def activeReconnectFirstDuplicate := stepConductor activeReconnectFirst.state
  (.automaticReconnectResult 800 normalKey 301 1 false)
private def activeReconnectFirstDone := stepConductor activeReconnectFirst.state
  (.sendResult 301 .failed none none)
private def activeFailure := stepConductor activeSendFirst.state
  (.automaticReconnectResult 800 normalKey 301 1 false)
private def activeFinishedFirst := stepConductor activeStarted.state (.sendResult 301 .completed none none)
private def activeAfterFinished := stepConductor activeFinishedFirst.state
  (.automaticReconnectResult 800 normalKey 301 1 true)
private def activeStaleSeed := { activeSendFirst.state with inbox :=
  { activeSendFirst.state.inbox with generations := [(normalKey, 2)] } }
private def activeStale := stepConductor activeStaleSeed (.automaticReconnectResult 800 normalKey 301 1 true)
/- 消失した対象と lease だけが残る人工状態では結果を推測しない。 -/
private def activeMissingTarget := { activeStarted.state with inbox :=
  { activeStarted.state.inbox with batches := [] } }
private def activeMissingResult := stepConductor activeMissingTarget (.automaticReconnectResult 800 normalKey 301 1 true)
private def activeBlockedSend := stepConductor activeReconnectFirstDone.state (.batchSendRequested normalKey 802)
private def activeNextSend := stepConductor activeSendFirstDone.state (.batchSendRequested normalKey 802)
private def activeReused := stepConductor activeNextSend.state
  (.automaticReconnectStarted 800 normalKey 802 1)
#guard activeStarted.actions.isEmpty && activeStarted.state.activeReconnect.isSome
#guard activeStarted.state.history.reconnects.map (·.id) == [800]
#guard activeDuplicate.state.history.reconnects.length == 1 && activeDuplicate.actions.isEmpty
#guard activeWrongStart.state.activeReconnect.isNone
#guard activeWrongAttempt.observations.isEmpty && activeWrongBatch.observations.isEmpty &&
  activeWrongGeneration.observations.isEmpty && activeWrongOperation.observations.isEmpty
#guard match activeSendFirst.state.lease with
  | some (.batchReconnect 800 key 301 1 false) => key == normalKey
  | _ => false
#guard activeLegacyResult.observations.isEmpty && activeLegacyResult.state.activeReconnect.isSome
#guard activeSendFirstDone.state.lease.isNone && activeSendFirstDone.state.activeReconnect.isNone
#guard activeDuplicateResult.observations.isEmpty
#guard activeStale.observations.isEmpty && activeStale.state.activeReconnect.isSome
#guard activeMissingResult.observations.isEmpty && activeMissingResult.state.activeReconnect.isSome
#guard activeReconnectFirstDone.state.agentStatus == .failed && activeBlockedSend.actions.isEmpty
#guard activeSendFirstDone.state.agentStatus == .unknown && activeNextSend.actions.length == 1
#guard activeReused.actions.isEmpty && activeReused.state.activeReconnect.isNone
#guard match activeReconnectFirst.state.lease with
  | some (.batchSend key 301) => key == normalKey
  | _ => false
#guard activeReconnectFirstDuplicate.observations.isEmpty
#guard activeReconnectFirstDone.state.lease.isNone && activeReconnectFirstDone.state.activeReconnect.isNone
#guard activeSendFirstDone.state.inbox == activeReconnectFirstDone.state.inbox
#guard activeSendFirstDone.state.stops == activeReconnectFirstDone.state.stops
#guard InboxBudget.budgetLookup activeSendFirstDone.state.inbox.budget normalKey == 1
#guard InboxBudget.budgetLookup activeSendFirstDone.state.inbox.generations normalKey == 1
#guard activeFailure.state.stops.contains (.batchRecovery normalKey)
#guard activeAfterFinished.state.lease.isNone && activeAfterFinished.state.activeReconnect.isNone
#guard activeAfterFinished.state.history.results.map (·.result) == [.normal .completed]

/- 人工的に各起点を与え、正規受理入口の両結果順と最後の受理結果を有限検査する。
   runtime 到達性や通知の同一性・重複無害性は示さない。 -/
private def agentOrigins : List AgentStatus := [.succeeded, .failed, .unknown]
private def sendOutcomes : List SendOutcome := [.completed, .failed, .unknown]
#guard readyConductor.agentStatus == .unknown
#guard agentOrigins.all fun status =>
  let seeded := { readyConductor with agentStatus := status }
  (canDispatch seeded == (status != .failed)) &&
  ((stepConductor seeded (.sendRequested 999 (fixturePayload 0))).actions.isEmpty == (status == .failed))
#guard agentOrigins.all fun status => sendOutcomes.all fun outcome =>
  ([none, some true, some false] : List (Option Bool)).all fun available =>
    let input := { activeStarted.state with agentStatus := status }
    let sendFirst := stepConductor input (.sendResult 301 outcome available none)
    let reconnectFirst := stepConductor input (.automaticReconnectResult 800 normalKey 301 1 true)
    let sendLast := stepConductor reconnectFirst.state (.sendResult 301 outcome available none)
    sendFirst.state.agentStatus == agentAfterSend outcome &&
    sendFirst.observations.length == 1 && sendLast.state.agentStatus == agentAfterSend outcome &&
    sendLast.observations.length == 1
#guard agentOrigins.all fun status => sendOutcomes.all fun outcome =>
  [true, false].all fun success =>
    let input := { activeStarted.state with agentStatus := status }
    let reconnectFirst := stepConductor input (.automaticReconnectResult 800 normalKey 301 1 success)
    let sendLast := stepConductor reconnectFirst.state (.sendResult 301 outcome none none)
    let sendFirst := stepConductor input (.sendResult 301 outcome none none)
    let reconnectLast := stepConductor sendFirst.state (.automaticReconnectResult 800 normalKey 301 1 success)
    reconnectFirst.observations.length == 1 && reconnectFirst.state.agentStatus == agentAfterReconnect status success &&
    sendLast.observations.length == 1 && sendLast.state.agentStatus == agentAfterSend outcome &&
    reconnectLast.observations.length == 1 && reconnectLast.state.agentStatus == agentAfterReconnect status success &&
    sendLast.state.lease.isNone && reconnectLast.state.lease.isNone &&
    sendLast.state.activeReconnect.isNone && reconnectLast.state.activeReconnect.isNone
#guard agentOrigins.all fun status => sendOutcomes.all fun outcome =>
  ([none, some true, some false] : List (Option Bool)).all fun available =>
    let input := { sendStarted.state with agentStatus := status }
    (stepConductor input (.sendResult 7 outcome available none)).state.agentStatus == agentAfterSend outcome
#guard agentOrigins.all fun status =>
  ([none, some true, some false] : List (Option Bool)).all fun available =>
    let input := { verticalInvoked with agentStatus := status }
    (stepConductor input (.inboxEvent (.result 31 .unknown) available none)).state.agentStatus == .failed &&
    (stepConductor input (.inboxEvent (.result 31 .finished) available none)).state.agentStatus == .succeeded

/- 相関済み報告は既存 guard のまま後着値を記録し、受理ごとに履歴を追加する。 -/
#guard agentOrigins.all fun status => [true, false].all fun value =>
  let input := { activeStarted.state with agentStatus := status }
  let reported := stepConductor input (.batchAvailabilityUpdated normalKey 301 1 value)
  reported.state.agentStatus == agentAfterReconnect status value &&
    reported.state.history.availabilityUpdates == [value] &&
    reported.state.lease.isSome && reported.state.activeReconnect.isSome
private def availabilityTrue := stepConductor activeStarted.state (.batchAvailabilityUpdated normalKey 301 1 true)
private def availabilityFalse := stepConductor availabilityTrue.state (.batchAvailabilityUpdated normalKey 301 1 false)
private def availabilityAgain := stepConductor availabilityFalse.state (.batchAvailabilityUpdated normalKey 301 1 true)
#guard availabilityAgain.state.agentStatus == .unknown
#guard availabilityAgain.state.history.availabilityUpdates == [true, false, true]
private def repeatedFalse := stepConductor availabilityFalse.state (.batchAvailabilityUpdated normalKey 301 1 false)
#guard repeatedFalse.state.agentStatus == .failed && repeatedFalse.state.history.availabilityUpdates == [true, false, false]
private def failedReconnectAfterReport := stepConductor availabilityTrue.state (.automaticReconnectResult 800 normalKey 301 1 false)
private def repeatedTrueAfterFailure := stepConductor failedReconnectAfterReport.state (.batchAvailabilityUpdated normalKey 301 1 true)
#guard failedReconnectAfterReport.state.agentStatus == .failed && failedReconnectAfterReport.observations.length == 1
#guard repeatedTrueAfterFailure.state.agentStatus == .unknown && repeatedTrueAfterFailure.state.history.availabilityUpdates == [true, true]
#guard (stepConductor activeStarted.state (.batchAvailabilityUpdated normalKey 302 1 false)).state.agentStatus == activeStarted.state.agentStatus
#guard (stepConductor activeStarted.state (.batchAvailabilityUpdated durableSameKey 301 1 false)).state.history.availabilityUpdates.isEmpty
#guard (stepConductor activeStarted.state (.batchAvailabilityUpdated normalKey 301 2 false)).state.history.availabilityUpdates.isEmpty
private def availabilityStaleState := { activeStarted.state with inbox :=
  { activeStarted.state.inbox with generations := [(normalKey, 2)] } }
#guard (stepConductor availabilityStaleState (.batchAvailabilityUpdated normalKey 301 1 false)).state.agentStatus == availabilityStaleState.agentStatus
#guard (stepConductor availabilityStaleState (.batchAvailabilityUpdated normalKey 301 1 false)).state.history.availabilityUpdates.isEmpty
private def availabilityAfterReconnect := stepConductor activeReconnectFirst.state (.batchAvailabilityUpdated normalKey 301 1 false)
#guard availabilityAfterReconnect.state.agentStatus == .failed && availabilityAfterReconnect.state.history.availabilityUpdates == [false]
private def reconnectAfterAvailability := stepConductor availabilityFalse.state (.automaticReconnectResult 800 normalKey 301 1 true)
#guard reconnectAfterAvailability.state.agentStatus == .unknown && reconnectAfterAvailability.state.history.availabilityUpdates == [true, false]

/- 別 gate と、cancel の waiting / confirmed は自動成功で消えない。 -/
private def activeOtherGateSeed := { normalFirstInvoked.state with
  inbox := { normalFirstInvoked.state.inbox with gates := [⟨durableSameKey, .size⟩] } }
private def activeOtherGateStart := stepConductor activeOtherGateSeed (.automaticReconnectStarted 810 normalKey 301 1)
private def activeOtherGateSend := stepConductor activeOtherGateStart.state (.sendResult 301 .unknown none none)
private def activeOtherGateDone := stepConductor activeOtherGateSend.state (.automaticReconnectResult 810 normalKey 301 1 true)
#guard activeOtherGateDone.state.inbox.gates == [⟨durableSameKey, .size⟩]
#guard (stepConductor activeOtherGateDone.state (.batchSendRequested normalKey 811)).actions.isEmpty
private def activeCancelStart := stepConductor nestedABegin.state (.automaticReconnectStarted 820 keyA 1000 1)
private def activeCancelConfirmed := stepConductor activeCancelStart.state (.interruptConfirmed keyA 1000 1 502)
private def activeCancelDone := stepConductor activeCancelConfirmed.state (.automaticReconnectResult 820 keyA 1000 1 true)
#guard match activeCancelConfirmed.state.lease with
  | some (.batchReconnect 820 key 1000 1 false) => key == keyA
  | _ => false
#guard !activeCancelDone.state.hold.enabled && activeCancelDone.state.pendingCancel.isNone
#guard activeCancelDone.state.history.interruptions == [(keyA, 1000, 1)]
#guard activeCancelDone.state.lease.isNone
private def activeCancelFallback := stepConductor activeCancelStart.state (.interruptCancelFailed keyA 1000 1 502)
#guard activeCancelFallback.state.activeReconnect.isSome && activeCancelFallback.state.pendingCancel.isNone
private def activeCancelFirstResult := stepConductor activeCancelStart.state (.automaticReconnectResult 820 keyA 1000 1 true)
private def activeCancelThenConfirmed := stepConductor activeCancelFirstResult.state (.interruptConfirmed keyA 1000 1 502)
#guard activeCancelThenConfirmed.state.lease.isNone && activeCancelThenConfirmed.state.activeReconnect.isNone
#guard !activeCancelThenConfirmed.state.hold.enabled && activeCancelThenConfirmed.state.pendingCancel.isNone
#guard agentOrigins.all fun status => [true, false].all fun success =>
  let input := { activeCancelStart.state with agentStatus := status }
  let cancelFirst := stepConductor input (.interruptConfirmed keyA 1000 1 502)
  let reconnectLast := stepConductor cancelFirst.state (.automaticReconnectResult 820 keyA 1000 1 success)
  let reconnectFirst := stepConductor input (.automaticReconnectResult 820 keyA 1000 1 success)
  let cancelLast := stepConductor reconnectFirst.state (.interruptConfirmed keyA 1000 1 502)
  cancelFirst.state.agentStatus == status && cancelFirst.state.pendingCancel.isNone &&
  reconnectLast.state.agentStatus == agentAfterReconnect status success && reconnectLast.observations.length == 1 &&
  reconnectFirst.state.agentStatus == agentAfterReconnect status success &&
  cancelLast.state.agentStatus == reconnectFirst.state.agentStatus && cancelLast.state.pendingCancel.isNone

/- 旧 durable inboxSend 入口でも同じ相関・引継ぎを行う。 -/
private def activeDurableStart := stepConductor durableExplicitInvoked.state (.automaticReconnectStarted 830 8 44 1)
private def activeDurableSend := stepConductor activeDurableStart.state (.inboxEvent (.result 44 .explicitFailure) none none)
private def activeDurableDone := stepConductor activeDurableSend.state (.automaticReconnectResult 830 8 44 1 true)
#guard activeDurableStart.state.activeReconnect.isSome
#guard match activeDurableSend.state.lease with
  | some (.batchReconnect 830 key 44 1 false) => key == (8 : InboxBudget.BatchKey Nat)
  | _ => false
#guard activeDurableDone.state.lease.isNone && activeDurableDone.state.inbox.gates == [⟨8, .budget⟩]
#guard InboxBudget.budgetLookup activeDurableDone.state.inbox.budget 8 == 3
#guard InboxBudget.budgetLookup activeDurableDone.state.inbox.generations 8 == 1

end ConductorTransitionContractChecks
