import Ensemble.Flow.BatchRecovery
import Ensemble.Shared.BatchLedger
import «core».src.conductor.«transition-core».formal.Send

/-!
# conductor の To-Be 遷移コア

旧 selection / schedule と未分類 result の実行入口は退役済み。残存 `sendStarted` は
明示された旧未開始 lease を前提とし、正規 lease・phase と接続されていない。
有限 trace の性質は残存旧 event に限る。Flow との対応は明示 reconnect、入力済み lease・
ordered members・source・freshness 等を前提とする batch start、既存 ledger の結果更新に
限る局所性質であり、正規実行受理や初期 state からの send lease 到達ではない。
process 再起動・durable restore、外部 send の実行や副作用、全 trace の refinement と
公平性保存は検証しない。
-/
namespace Ensemble.ToBe.ConductorCore

open Ensemble.Flow
open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- conductor が dispatch する抽象項目の識別子。 -/
abbrev EventId := Ensemble.Vocabulary.EventId

/-- send の試行を区別する識別子。 -/
abbrev AttemptId := Ensemble.Vocabulary.AttemptId

/-- core に明示的に入力する時刻。 -/
abbrev Time := Ensemble.Flow.Time

/-- conductor の状態を変更する利用者操作。operator core 固有の操作は含めない。 -/
inductive Operation where
  | reconnect
  | recoveryContinue
  deriving DecidableEq

/-- send の由来は下部の共有する分類を参照する。 -/
abbrev DispatchCause := ConductorTransitionContract.DispatchCause

/-- durable inbox 全体の dispatch を止める gate の理由。 -/
inductive StopGateKind where
  | ackPending
  | retryExhausted
  | sizeBlocked
  deriving DecidableEq

/-- 旧理由を正規 inbox が保持する同じ理由へ写す。受理条件は判定しない。 -/
def StopGateKind.toReason : StopGateKind → ConductorTransitionContract.InboxBudget.Reason
  | .ackPending => .ack
  | .retryExhausted => .budget
  | .sizeBlocked => .size

/-- 正規 inbox の理由を旧 gate 語彙として読む。 -/
def StopGateKind.ofReason : ConductorTransitionContract.InboxBudget.Reason → StopGateKind
  | .ack => .ackPending
  | .budget => .retryExhausted
  | .size => .sizeBlocked

/-- 旧理由からの往復は全 constructor について同一。 -/
@[simp] theorem StopGateKind.ofReason_toReason (kind : StopGateKind) :
    StopGateKind.ofReason kind.toReason = kind := by cases kind <;> rfl

/-- 正規理由からの往復は全 constructor について同一。 -/
@[simp] theorem StopGateKind.toReason_ofReason
    (reason : ConductorTransitionContract.InboxBudget.Reason) :
    (StopGateKind.ofReason reason).toReason = reason := by cases reason <;> rfl

/-- inbox gate は全体に作用するが、発生理由と所有 batch を保持する。 -/
structure StopGate where
  batch : Ensemble.Vocabulary.BatchId
  kind : StopGateKind
  deriving DecidableEq

/-- batch と理由を正規 inbox gate へ写す。 -/
def StopGate.toGate (gate : StopGate) : ConductorTransitionContract.InboxBudget.Gate AttemptId :=
  ⟨gate.batch, gate.kind.toReason⟩

/-- 正規 inbox gate を旧語彙で読む。 -/
def StopGate.ofGate (gate : ConductorTransitionContract.InboxBudget.Gate AttemptId) : StopGate :=
  ⟨gate.batch, StopGateKind.ofReason gate.reason⟩

/-- 旧 gate の batch と理由を往復で保持する。 -/
@[simp] theorem StopGate.ofGate_toGate (gate : StopGate) :
    StopGate.ofGate gate.toGate = gate := by
  cases gate with | mk batch kind => cases kind <;> rfl

/-- 正規 gate の batch と理由を往復で保持する。 -/
@[simp] theorem StopGate.toGate_ofGate
    (gate : ConductorTransitionContract.InboxBudget.Gate AttemptId) :
    (StopGate.ofGate gate).toGate = gate := by
  cases gate with | mk batch reason => cases reason <;> rfl

/-- 旧 gate 列の変換は順序と重複を保って往復する。 -/
theorem StopGate.list_roundtrip (gates : List StopGate) :
    (gates.map StopGate.toGate).map StopGate.ofGate = gates := by
  simp [List.map_map, Function.comp_def]

/-- 正規 gate 列も旧語彙との往復で変化しない。 -/
theorem StopGate.canonicalList_roundtrip
    (gates : List (ConductorTransitionContract.InboxBudget.Gate AttemptId)) :
    (gates.map StopGate.ofGate).map StopGate.toGate = gates := by
  simp [List.map_map, Function.comp_def]

/-- scheduler が選んだ一 batch は下部の selection を参照する。 -/
abbrev Selection := ConductorTransitionContract.Selection

/-- 実行中 lease が所有する send または reconnect。 -/
inductive Active where
  | send (attempt : AttemptId) (selection : Selection) (started : Bool)
  | reconnect (attempt : AttemptId)

/-- 未移行の旧 lease metadata。started の Bool は保存しない。 -/
inductive ActiveMetadata where
  | send (attempt : AttemptId) (selection : Selection)
  | reconnect (attempt : AttemptId)

/-- 残存旧 core の一回の入力。選択と result の旧入口は退役済み。 -/
inductive Event where
  | operation (op : Operation)
  /-- API の optional attempt ID。`none` は TS の引数省略 / `undefined` に対応する。 -/
  | recoveryConfirm (expectedAttemptId : Option AttemptId)
  | sendStarted (attempt : AttemptId)
  /-- 明示 reconnect lease の settle。 -/
  | reconnectResult (attempt : AttemptId) (success : Bool)
  /-- 自動 reconnect の availability 入力。attempt は旧 event の互換情報で相関に使わない。 -/
  | automaticReconnectAvailability (attempt : AttemptId) (success : Bool)
  | discard (id : EventId)
  | tick (time : Time)
  | shutdown
  deriving DecidableEq

/-- 実行層へ依頼する作用。作用の依頼自体は外部処理の開始・成功を意味しない。 -/
inductive Action where
  | startReconnect (attempt : AttemptId)
  deriving DecidableEq

/-- core の状態遷移を記録する観測。 -/
inductive CoreObservation where
  | flow (observation : Ensemble.Flow.Observation)
  /-- batch の各 dispatch observation に対応する Flow event tag を記録する。 -/
  | taggedDispatches (entries : List (Ensemble.Flow.Event × Ensemble.Flow.Observation))
  deriving DecidableEq

/-- reducer が返す作用依頼または状態遷移の観測。 -/
inductive Effect where
  | action (action : Action)
  | observation (observation : CoreObservation)
  deriving DecidableEq

/-- lifecycle、受理項目、selector に渡される選択を支える conductor 側の状態。 -/
structure State where
  activeMetadata : Option ActiveMetadata
  /-- availability・hold・attention・gate・discard・started marker・budget の所在。lease や batch / phase の整合は仮定しない。 -/
  canonical : ConductorTransitionContract.ConductorState Unit (fun _ => True) AttemptId
  items : EventId → Option Item
  lastAttempt : EventId → Option AttemptId
  lastDispatchCause : EventId → Option DispatchCause
  completed : AttemptId → Bool
  sendResults : AttemptId → Option SendResult
  /-- process 内で保持する logical batch 履歴。durable restore は表さない。 -/
  batchHistory : Ensemble.Vocabulary.BatchId → Option Ensemble.Vocabulary.BatchRecord
  nextAttempt : AttemptId
  now : Time
  stopped : Bool

/-- 旧 active view は未移行 metadata と正規の局所 marker から作る。
正規 inbox lease の invoked を優先する `ConductorState.started` とは異なる。 -/
def State.active (s : State) : Option Active :=
  s.activeMetadata.map fun metadata =>
    match metadata with
    | .send attempt selection =>
        .send attempt selection (s.canonical.unrepresentedStarted == some attempt)
    | .reconnect attempt => .reconnect attempt

/-- active view は metadata と marker 以外の record 更新に依存しない。 -/
@[simp] theorem State.active_fields (s : State)
    (canonical : ConductorTransitionContract.ConductorState Unit (fun _ => True) AttemptId)
    (items : EventId → Option Item)
    (lastAttempt : EventId → Option AttemptId) (lastDispatchCause : EventId → Option DispatchCause)
    (completed : AttemptId → Bool) (sendResults : AttemptId → Option SendResult)
    (batchHistory : Ensemble.Vocabulary.BatchId → Option Ensemble.Vocabulary.BatchRecord)
    (nextAttempt : AttemptId)
    (now : Time) (stopped : Bool)
    (hMarker : canonical.unrepresentedStarted = s.canonical.unrepresentedStarted) :
    ({ activeMetadata := s.activeMetadata, canonical := canonical, items := items,
       lastAttempt := lastAttempt, lastDispatchCause := lastDispatchCause, completed := completed,
       sendResults := sendResults, batchHistory := batchHistory, nextAttempt := nextAttempt,
       now := now, stopped := stopped } : State).active = s.active := by
  cases hMetadata : s.activeMetadata with
  | none => simp only [State.active, hMetadata, Option.map_none]
  | some metadata =>
      cases metadata with
      | reconnect attempt => simp only [State.active, hMetadata, Option.map_some]
      | send attempt selection =>
          simp only [State.active, hMetadata, Option.map_some]
          rw [hMarker]

/-- 構築された metadata から旧 view を評価する。 -/
@[simp low] theorem State.active_constructed
    (metadata : Option ActiveMetadata)
    (canonical : ConductorTransitionContract.ConductorState Unit (fun _ => True) AttemptId)
    (items : EventId → Option Item)
    (lastAttempt : EventId → Option AttemptId) (lastDispatchCause : EventId → Option DispatchCause)
    (completed : AttemptId → Bool) (sendResults : AttemptId → Option SendResult)
    (batchHistory : Ensemble.Vocabulary.BatchId → Option Ensemble.Vocabulary.BatchRecord)
    (nextAttempt : AttemptId)
    (now : Time) (stopped : Bool) :
    ({ activeMetadata := metadata, canonical := canonical, items := items,
       lastAttempt := lastAttempt, lastDispatchCause := lastDispatchCause, completed := completed,
       sendResults := sendResults, batchHistory := batchHistory, nextAttempt := nextAttempt,
       now := now, stopped := stopped } : State).active =
      metadata.map (fun m => match m with
        | .send attempt selection => .send attempt selection (canonical.unrepresentedStarted == some attempt)
        | .reconnect attempt => .reconnect attempt) := rfl

/-- 旧 budget reader は正規の有限 ledger を参照する。batch の存在は要求しない。 -/
def State.autoSendBudgetUnits (s : State) (batch : Ensemble.Vocabulary.BatchId) : Nat :=
  ConductorTransitionContract.InboxBudget.budgetLookup s.canonical.inbox.budget batch

/-- 旧名による読み取り。値の所在は正規 conductor state のみ。 -/
@[simp] def State.available (s : State) : Bool := s.canonical.agentAvailable

/-- 旧名による読み取り。hold flag の所在は正規 conductor state のみ。 -/
@[simp] def State.dispatchHold (s : State) : Bool := s.canonical.hold.enabled

/-- 旧 attention 名は正規 attempt を読むだけであり、Bool の独立保存はない。 -/
def State.attentionAttemptId (s : State) : Option AttemptId := s.canonical.attentionAttempt
def State.attention (s : State) : Bool := s.attentionAttemptId.isSome

/-- 旧 gate 列は正規 inbox の唯一の gate 列を語彙変換して読む。 -/
def State.stopGates (s : State) : List StopGate :=
  s.canonical.inbox.gates.map StopGate.ofGate

/-- 他の正規欄を保持し、観測済みの attempt または解除を設定する。 -/
@[simp] def State.withAttentionAttempt (s : State) (attempt : Option AttemptId) : State :=
  { s with canonical := { s.canonical with attentionAttempt := attempt } }

/-- attention の変更は正規 gate 列を変更しない。 -/
@[simp] theorem State.stopGates_withAttentionAttempt (s : State) (attempt : Option AttemptId) :
    (s.withAttentionAttempt attempt).stopGates = s.stopGates := rfl

/-- 外部処理・operator core の状態を neutral 値に置く Flow state projection。 -/
def projectState (s : State) : Ensemble.Flow.State where
  lease :=
    match s.active with
    | none => none
    | some (.send attempt _ _) => some (.send attempt)
    | some (.reconnect _) => some .reconnect
  available := s.available
  attention := s.attention
  dispatchHold := s.dispatchHold
  conversationHold := false
  reportHold := false
  held := fun id => id ∈ s.canonical.hold.held.map (·.id)
  pendingReconnects := 0
  retry := .none
  frozen := fun _ => False
  items := s.items
  lastAttempt := s.lastAttempt
  completed := fun attempt => s.completed attempt
  now := s.now
  batchHistory := s.batchHistory

/--
batch ledger の局所対応に使う射影。lease・hold・availability など lifecycle 側の欄は
中立化し、item・attempt・completed・batch history だけを比較する。
-/
def projectBatchLedgerState (s : State) : Ensemble.Flow.State where
  lease := none
  available := true
  attention := false
  dispatchHold := false
  conversationHold := false
  reportHold := false
  held := fun _ => False
  pendingReconnects := 0
  retry := .none
  frozen := fun _ => False
  items := s.items
  lastAttempt := s.lastAttempt
  completed := fun attempt => s.completed attempt
  now := 0
  batchHistory := s.batchHistory

/-- Flow の reconnect 結果として受理するのは、現行 lease に一致する明示 settle だけ。 -/
def projectReconnectResult
    (s : State) (attempt : AttemptId) (success : Bool) :
    Option Ensemble.Flow.Event :=
  match s.active with
  | some (.reconnect activeAttempt) =>
      if activeAttempt = attempt then some (.reconnectResult success) else none
  | _ => none

/-- active send に属する自動 callback は Flow の明示 reconnect event へ射影しない。 -/
def projectAutomaticReconnectAvailability
    (_s : State) (_attempt : AttemptId) (_success : Bool) :
    Option Ensemble.Flow.Event :=
  none

/--
reconnect の局所対応だけを定める event 射影。Flow の成功 reconnect event を生める
core event は、現在の reconnect lease に一致する明示 settle に限る。
自動 callback など他の event は Flow event に射影しない。
-/
def projectReconnectEvent (s : State) : Event → Option Ensemble.Flow.Event
  | .reconnectResult attempt success =>
      projectReconnectResult s attempt success
  | _ => none

/-- 有効な明示 lease settle だけが Flow の reconnect result になる。 -/
theorem projectValidReconnectResult
    (s : State) (attempt : AttemptId) (success : Bool)
    (hLease : s.active = some (.reconnect attempt)) :
    projectReconnectResult s attempt success =
      some (.reconnectResult success) := by
  simp [projectReconnectResult, hLease]

/-- 古い明示 settle は Flow event に射影しない。 -/
theorem projectStaleReconnectResult
    (s : State) (attempt : AttemptId) (success : Bool)
    (hStale : s.active ≠ some (.reconnect attempt)) :
    projectReconnectResult s attempt success = none := by
  cases hActive : s.active with
  | none =>
      simp [projectReconnectResult, hActive]
  | some active =>
      cases active with
      | send activeAttempt selection started =>
          simp [projectReconnectResult, hActive]
      | reconnect activeAttempt =>
          by_cases hMatch : activeAttempt = attempt
          · subst activeAttempt
            exact False.elim (hStale hActive)
          · simp [projectReconnectResult, hActive, hMatch]

/-- 成功 reconnect event への射影元は、有効な明示 lease settle に限られる。 -/
theorem projectedReconnectSuccessHasExplicitLease
    (s : State) (event : Event)
    (hProjection :
      projectReconnectEvent s event =
        some (.reconnectResult true)) :
    ∃ attempt, event = .reconnectResult attempt true ∧
      s.active = some (.reconnect attempt) := by
  cases event with
  | operation op =>
      simp [projectReconnectEvent] at hProjection
  | recoveryConfirm expectedAttemptId =>
      simp [projectReconnectEvent] at hProjection
  | sendStarted attempt =>
      simp [projectReconnectEvent] at hProjection
  | reconnectResult attempt success =>
      cases success with
      | false =>
          cases hActive : s.active with
          | none =>
              simp [projectReconnectEvent, projectReconnectResult, hActive] at hProjection
          | some active =>
              cases active with
              | send activeAttempt selection started =>
                  simp [projectReconnectEvent, projectReconnectResult, hActive] at hProjection
              | reconnect activeAttempt =>
                  by_cases hMatch : activeAttempt = attempt
                  · simp [projectReconnectEvent, projectReconnectResult, hActive, hMatch]
                      at hProjection
                  · simp [projectReconnectEvent, projectReconnectResult, hActive, hMatch]
                      at hProjection
      | true =>
          cases hActive : s.active with
          | none =>
              simp [projectReconnectEvent, projectReconnectResult, hActive] at hProjection
          | some active =>
              cases active with
              | send activeAttempt selection started =>
                  simp [projectReconnectEvent, projectReconnectResult, hActive] at hProjection
              | reconnect activeAttempt =>
                  by_cases hMatch : activeAttempt = attempt
                  · subst activeAttempt
                    exact ⟨attempt, rfl, rfl⟩
                  · simp [projectReconnectEvent, projectReconnectResult, hActive, hMatch]
                    at hProjection
  | automaticReconnectAvailability attempt success =>
      simp [projectReconnectEvent] at hProjection
  | discard id =>
      simp [projectReconnectEvent] at hProjection
  | tick time =>
      simp [projectReconnectEvent] at hProjection
  | shutdown =>
      simp [projectReconnectEvent] at hProjection

/-- 受理項目を queue、held buffer、lease payload のいずれかに保持する初期状態。 -/
def initialState : State where
  activeMetadata := none
  canonical := { lease := none, agentAvailable := true, attentionAttempt := none }
  items := fun _ => none
  lastAttempt := fun _ => none
  lastDispatchCause := fun _ => none
  completed := fun _ => false
  sendResults := fun _ => none
  batchHistory := fun _ => none
  nextAttempt := 0
  now := 0
  stopped := false

/--
TS `recovery.confirm(expectedAttemptId?)` の pure reducer 対応。`none` は引数省略と
明示的な `undefined` を同じ値として表す。active lease 中、attention の対象がない場合、
または指定 ID が対象と異なる場合は state / effect とも変更しない。
-/
def stepRecoveryConfirm (s : State) (expectedAttemptId : Option AttemptId) :
    State × List Effect :=
  if s.active.isSome then
    (s, [])
  else
    match s.attentionAttemptId with
    | none => (s, [])
    | some attentionAttempt =>
        if expectedAttemptId.isNone || expectedAttemptId == some attentionAttempt then
          (s.withAttentionAttempt none, [])
        else
          (s, [])

/-- 古い attempt を指定した confirmation は state と effect の両方を変えない。 -/
theorem staleRecoveryConfirmationIsNoop
    (s : State) (expectedAttempt attentionAttempt : AttemptId)
    (hNoActive : s.active = none)
    (hAttention : s.attentionAttemptId = some attentionAttempt)
    (hStale : expectedAttempt ≠ attentionAttempt) :
    stepRecoveryConfirm s (some expectedAttempt) = (s, []) := by
  simp [stepRecoveryConfirm, hNoActive, hAttention, hStale]

/-- TS の optional 省略は、active lease がなく attention target があればそれを解除する。 -/
theorem omittedRecoveryConfirmationClearsAttention
    (s : State) (attentionAttempt : AttemptId)
    (hNoActive : s.active = none)
    (hAttention : s.attentionAttemptId = some attentionAttempt) :
    stepRecoveryConfirm s none =
      (s.withAttentionAttempt none, []) := by
  simp [stepRecoveryConfirm, hNoActive, hAttention]

/-- 対象 attempt の明示 confirmation は attention のみを解除し、gate 等を保持する。 -/
theorem matchingRecoveryConfirmationClearsAttention
    (s : State) (attentionAttempt : AttemptId)
    (hNoActive : s.active = none)
    (hAttention : s.attentionAttemptId = some attentionAttempt) :
    stepRecoveryConfirm s (some attentionAttempt) =
      (s.withAttentionAttempt none, []) := by
  simp [stepRecoveryConfirm, hNoActive, hAttention]

/-- attention がない state では optional ID の値にかかわらず confirmation は no-op。 -/
theorem recoveryConfirmationWithoutAttentionIsNoop
    (s : State) (expectedAttempt : Option AttemptId)
    (hNoAttention : s.attentionAttemptId = none) :
    stepRecoveryConfirm s expectedAttempt = (s, []) := by
  simp [stepRecoveryConfirm, hNoAttention]

/-- active lease 中は一致する confirmation も no-op。 -/
theorem recoveryConfirmationDuringActiveLeaseIsNoop
    (s : State) (expectedAttempt : Option AttemptId) (active : Active)
    (hActive : s.active = some active) :
    stepRecoveryConfirm s expectedAttempt = (s, []) := by
  simp [stepRecoveryConfirm, hActive]

/-- confirmation は attempt allocator と batch ledger を変更しない。 -/
theorem stepRecoveryConfirmPreservesCoreAttemptView
    (s : State) (expectedAttempt : Option AttemptId) :
    (stepRecoveryConfirm s expectedAttempt).1.active = s.active ∧
      (stepRecoveryConfirm s expectedAttempt).1.nextAttempt = s.nextAttempt ∧
      (stepRecoveryConfirm s expectedAttempt).1.batchHistory = s.batchHistory ∧
      (stepRecoveryConfirm s expectedAttempt).1.lastAttempt = s.lastAttempt ∧
      (stepRecoveryConfirm s expectedAttempt).1.completed = s.completed := by
  cases hActive : s.active with
  | none =>
      cases hAttention : s.attentionAttemptId with
      | none => simp [stepRecoveryConfirm, hActive, hAttention]
      | some attentionAttempt =>
          by_cases hExpected :
              expectedAttempt.isNone || expectedAttempt == some attentionAttempt
          · simp [stepRecoveryConfirm, hActive, hAttention, hExpected]
          · simp [stepRecoveryConfirm, hActive, hAttention, hExpected]
  | some active =>
      simp [stepRecoveryConfirm, hActive]

/-- confirmation は inbox item payload と observation effect を変更しない。 -/
theorem stepRecoveryConfirmPreservesItemsAndHasNoEffects
    (s : State) (expectedAttempt : Option AttemptId) :
    (stepRecoveryConfirm s expectedAttempt).1.items = s.items ∧
      (stepRecoveryConfirm s expectedAttempt).2 = [] := by
  cases hActive : s.active with
  | none =>
      cases hAttention : s.attentionAttemptId with
      | none => simp [stepRecoveryConfirm, hActive, hAttention]
      | some attentionAttempt =>
          by_cases hExpected :
              expectedAttempt.isNone || expectedAttempt == some attentionAttempt
          · simp [stepRecoveryConfirm, hActive, hAttention, hExpected]
          · simp [stepRecoveryConfirm, hActive, hAttention, hExpected]
  | some active =>
      simp [stepRecoveryConfirm, hActive]

/-- batch source 判定の互換名。定義は上下に依存しない共有台帳が所有する。 -/
abbrev batchSourceEligible (cause : DispatchCause) (record : Ensemble.Vocabulary.BatchRecord)
    (source : AttemptId) : Bool := Ensemble.Shared.BatchLedger.sourceEligible cause record source

/-- 選択中の ID 列から、現在の項目 kind を含む Flow batch membership を組み立てる。 -/
def selectionMembers (s : State) (selection : Selection) :
    List Ensemble.Vocabulary.BatchMember :=
  selection.ids.filterMap fun id =>
    (s.items id).map fun item => ⟨id, item.kind⟩

/-- 一つの selection が Flow に対応する batch transition event。 -/
def flowBatchEvent (s : State) (selection : Selection) (attempt : AttemptId) :
    Ensemble.Flow.Event :=
  match selection.cause with
  | .scheduled => .batchSendStarted selection.batch (selectionMembers s selection) attempt
  | .restartRecovery =>
      .batchRecoverySendStarted selection.batch (selection.sourceAttempt.getD 0) attempt
        .processRestartNotice
  | .operatorResend =>
      .batchOperatorResendStarted selection.batch (selection.sourceAttempt.getD 0) attempt

/-- batch の各 observation に、共通する Flow batch event を対応付ける。 -/
def dispatchTags (s : State) (selection : Selection) (attempt : AttemptId) :
    List (Ensemble.Flow.Event × Ensemble.Flow.Observation) :=
  selection.ids.map fun id =>
    (flowBatchEvent s selection attempt, .dispatched id attempt)

/-- 選択された各 ID の tag は、同じ attempt の Flow dispatch event に結び付く。 -/
theorem dispatchTagsContainSelectedMember
    (s : State) (selection : Selection) (attempt id : EventId)
    (hMember : id ∈ selection.ids) :
    (flowBatchEvent s selection attempt, .dispatched id attempt) ∈
      dispatchTags s selection attempt :=
  List.mem_map.mpr ⟨id, hMember, rfl⟩

/--
旧来の単一 ID event `.restartRecoveryDispatch` は、更新済み Flow でも batch recovery の
event domain ではない。worker の復旧は batch event の枝で扱い、この補題は旧 event を
Flow の observation consistency に混ぜられないことだけを示す。
-/
theorem observationConsistentForbidsLegacyWorkerRecoveryDispatch
    (flowStep : Ensemble.Flow.Transition)
    (s t : Ensemble.Flow.State) (id attempt : EventId)
    (obs : List Ensemble.Flow.Observation)
    (hWorker : s.items id = some ⟨.worker, .dispatched⟩)
    (hObserved : .dispatched id attempt ∈ obs)
    (hStep : flowStep s (.restartRecoveryDispatch id attempt) obs t) :
    ¬ Ensemble.Flow.ObservationConsistent flowStep := by
  intro hConsistent
  have hDispatchCorrespondence :=
    (hConsistent s (.restartRecoveryDispatch id attempt) obs t hStep).2.1
  rcases hDispatchCorrespondence id attempt hObserved with
    ⟨kind, hPending, _hTarget, _hAttempt, _hIncomplete⟩ |
    ⟨_hEvent, hInput, _hTarget, _hPrevious, _hAttempt, _hIncomplete⟩ |
    ⟨_kind, _batch, _source, _envelope, _record, hBatchEvent, _recorded,
      _identity, _unknown, _member, _sourceItem, _targetItem, _attempt, _incomplete⟩ |
    ⟨_batch, _source, _record, hBatchEvent, _recorded, _identity, _sourceAllowed,
      _member⟩
  · change s.items id = some ⟨kind, .pending⟩ at hPending
    rw [hWorker] at hPending
    cases hPending
  · rw [hWorker] at hInput
    cases hInput
  · cases hBatchEvent
  · cases hBatchEvent

/-- sendStarted で tag 対応と個々の Flow observation を同時に返す。 -/
def dispatchStartedObservations (s : State) (selection : Selection) (attempt : AttemptId) :
    List CoreObservation :=
  .taggedDispatches (dispatchTags s selection attempt) ::
    selection.ids.map fun id => .flow (.dispatched id attempt)

/-- start observation を reducer effect として返す。 -/
def dispatchStartedEffects (s : State) (selection : Selection) (attempt : AttemptId) :
    List Effect :=
  (dispatchStartedObservations s selection attempt).map Effect.observation

/-- batch 内の既存項目の状態を更新する。 -/
def updateItemStatus
    (items : EventId → Option Item) (id : EventId) (status : ItemStatus) :
    EventId → Option Item :=
  fun query =>
    if query = id then
      (items id).map fun item => { item with status := status }
    else
      items query

/-- 更新対象の ID を引いたとき、項目状態を指定した値へ写す。 -/
theorem updateItemStatus_at
    (items : EventId → Option Item) (id : EventId) (status : ItemStatus) :
    updateItemStatus items id status id =
      (items id).map fun item => { item with status := status } := by
  simp [updateItemStatus]

/-- 更新対象でない ID の lookup は項目状態の更新後も変わらない。 -/
theorem updateItemStatus_away
    (items : EventId → Option Item) (updatedId query : EventId)
    (status : ItemStatus) (hAway : query ≠ updatedId) :
    updateItemStatus items updatedId status query = items query := by
  simp [updateItemStatus, hAway]

/-- 実 send 開始時に batch を dispatch 済みにし、attempt の対応を記録する。 -/
def markDispatched (s : State) (ids : List EventId) (attempt : AttemptId) : State :=
  match ids with
  | [] => s
  | id :: rest =>
      let next := {
        s with
        items := updateItemStatus s.items id .dispatched
        lastAttempt := fun query => if query = id then some attempt else s.lastAttempt query
      }
      markDispatched next rest attempt

/-- 完了した batch send の結果を Flow ledger に追記する。 -/
def recordBatchResult (s : State) (batch : Ensemble.Vocabulary.BatchId)
    (attempt : AttemptId) (result : SendResult) : State :=
  match s.batchHistory batch with
  | some record =>
      { s with
        batchHistory := Ensemble.Shared.BatchLedger.setBatchRecord s.batchHistory batch
          (some (Ensemble.Shared.BatchLedger.recordBatchResult record attempt result))
        completed := fun prior =>
          s.completed prior || (prior = attempt && result = .completed) }
  | none => s

/-- batch 開始時に、各構成 item の dispatch cause を記録する。 -/
def recordDispatchCause (s : State) (ids : List EventId) (cause : DispatchCause) : State :=
  match ids with
  | [] => s
  | id :: rest =>
      let next := {
        s with
        lastDispatchCause :=
          fun query => if query = id then some cause else s.lastDispatchCause query
      }
      recordDispatchCause next rest cause

/-- cause の記録は項目状態を変えない。 -/
theorem recordDispatchCausePreservesItems
    (s : State) (ids : List EventId) (cause : DispatchCause) :
    (recordDispatchCause s ids cause).items = s.items := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [recordDispatchCause]
      rw [ih]

/-- cause の記録は lastAttempt 対応を変えない。 -/
theorem recordDispatchCausePreservesLastAttempt
    (s : State) (ids : List EventId) (cause : DispatchCause) :
    (recordDispatchCause s ids cause).lastAttempt = s.lastAttempt := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [recordDispatchCause]
      rw [ih]

/-- cause の記録は completed attempt ledger を変更しない。 -/
theorem recordDispatchCausePreservesCompleted
    (s : State) (ids : List EventId) (cause : DispatchCause) :
    (recordDispatchCause s ids cause).completed = s.completed := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [recordDispatchCause]
      rw [ih]

/-- cause の記録は allocator counter を変更しない。 -/
theorem recordDispatchCausePreservesNextAttempt
    (s : State) (ids : List EventId) (cause : DispatchCause) :
    (recordDispatchCause s ids cause).nextAttempt = s.nextAttempt := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [recordDispatchCause]
      rw [ih]

/-- sendStarted 時に cause ごとの Flow ledger 更新を core state に反映する。 -/
def recordBatchStart (s : State) (selection : Selection) (attempt : AttemptId) : State :=
  match selection.cause with
  | .scheduled =>
      let dispatched := markDispatched s selection.ids attempt
      let causeRecorded := recordDispatchCause dispatched selection.ids .scheduled
      let initialRecord : Ensemble.Vocabulary.BatchRecord :=
        Ensemble.Shared.BatchLedger.initialBatchRecord
          selection.batch (selectionMembers s selection) attempt
      let nextHistory := Ensemble.Shared.BatchLedger.setBatchRecord s.batchHistory selection.batch
        (some initialRecord)
      { causeRecorded with batchHistory := nextHistory }
  | .restartRecovery =>
      match selection.sourceAttempt, s.batchHistory selection.batch with
      | some _, some record =>
          let causeRecorded := recordDispatchCause s selection.ids .restartRecovery
          let nextRecord : Ensemble.Vocabulary.BatchRecord :=
            { record with attempts := record.attempts ++
              [{ attempt := attempt, origin := .processRestartRecovery, result := none }] }
          let nextHistory := Ensemble.Shared.BatchLedger.setBatchRecord s.batchHistory selection.batch
            (some nextRecord)
          { causeRecorded with
            lastAttempt := Ensemble.Shared.BatchLedger.setBatchMemberAttempts s.lastAttempt
              record.members attempt
            batchHistory := nextHistory }
      | _, _ => s
  | .operatorResend =>
      match selection.sourceAttempt, s.batchHistory selection.batch with
      | some _, some record =>
          let causeRecorded := recordDispatchCause s selection.ids .operatorResend
          let nextRecord : Ensemble.Vocabulary.BatchRecord :=
            { record with attempts := record.attempts ++
              [{ attempt := attempt, origin := .operatorResend, result := none }] }
          let nextHistory := Ensemble.Shared.BatchLedger.setBatchRecord s.batchHistory selection.batch
            (some nextRecord)
          { causeRecorded with
            lastAttempt := Ensemble.Shared.BatchLedger.setBatchMemberAttempts s.lastAttempt
              record.members attempt
            batchHistory := nextHistory }
      | _, _ => s

/-- batch 更新が触れない項目の lookup は batch 適用後も同じ値を返す。 -/
theorem markDispatchedPreservesUnlisted
    (s : State) (ids : List EventId) (attempt id : EventId)
    (hUnlisted : id ∉ ids) :
    (markDispatched s ids attempt).items id = s.items id := by
  induction ids generalizing s with
  | nil =>
      rfl
  | cons head rest ih =>
      simp only [List.mem_cons, not_or] at hUnlisted
      simp only [markDispatched]
      rw [ih _ hUnlisted.2]
      simp [updateItemStatus, hUnlisted.1]

/-- batch 適用で項目 lookup が変わった ID は batch に含まれている。 -/
theorem markDispatchedChangedIsListed
    (s : State) (ids : List EventId) (attempt id : EventId)
    (hChanged : (markDispatched s ids attempt).items id ≠ s.items id) :
    id ∈ ids := by
  by_cases hListed : id ∈ ids
  · exact hListed
  · exact False.elim
      (hChanged (markDispatchedPreservesUnlisted s ids attempt id hListed))

/-- batch 適用で対象外 ID の attempt lookup は変わらない。 -/
theorem markDispatchedPreservesUnlistedLastAttempt
    (s : State) (ids : List EventId) (attempt id : EventId)
    (hUnlisted : id ∉ ids) :
    (markDispatched s ids attempt).lastAttempt id = s.lastAttempt id := by
  induction ids generalizing s with
  | nil =>
      rfl
  | cons head rest ih =>
      simp only [List.mem_cons, not_or] at hUnlisted
      simp only [markDispatched]
      rw [ih _ hUnlisted.2]
      simp [hUnlisted.1]

/-- markDispatched 後の ID attempt lookup は、batch membership で一意に決まる。 -/
theorem markDispatched_lastAttempt_eq
    (s : State) (ids : List EventId) (attempt id : EventId) :
    (markDispatched s ids attempt).lastAttempt id =
      if id ∈ ids then some attempt else s.lastAttempt id := by
  induction ids generalizing s with
  | nil =>
      simp [markDispatched]
  | cons head rest ih =>
      by_cases hHead : id = head
      · subst id
        simp only [markDispatched]
        rw [ih]
        simp
      · have hIh := ih
        simp only [markDispatched] at hIh ⊢
        rw [hIh]
        simp [hHead]

/-- markDispatched は completed attempt ledger を変更しない。 -/
theorem markDispatched_preserves_completed
    (s : State) (ids : List EventId) (attempt : AttemptId) :
    (markDispatched s ids attempt).completed = s.completed := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [markDispatched]
      rw [ih]

/-- markDispatched は allocator counter を変更しない。 -/
theorem markDispatched_preserves_nextAttempt
    (s : State) (ids : List EventId) (attempt : AttemptId) :
    (markDispatched s ids attempt).nextAttempt = s.nextAttempt := by
  induction ids generalizing s with
  | nil => rfl
  | cons id rest ih =>
      simp only [markDispatched]
      rw [ih]

/-- 重複のない batch に含まれる pending item は、開始時に同じ attempt で dispatch 済みになる。 -/
theorem markDispatchedMarksListed
    (s : State) (ids : List EventId) (attempt id : EventId) (kind : ItemKind)
    (hNodup : ids.Nodup) (hListed : id ∈ ids)
    (hPending : s.items id = some ⟨kind, .pending⟩) :
    (markDispatched s ids attempt).items id =
        some ⟨kind, .dispatched⟩ ∧
      (markDispatched s ids attempt).lastAttempt id = some attempt := by
  induction ids generalizing s with
  | nil =>
      simp at hListed
  | cons head rest ih =>
      simp only [List.nodup_cons] at hNodup
      rcases hNodup with ⟨hHeadNotTail, hTailNodup⟩
      simp only [List.mem_cons] at hListed
      by_cases hHead : id = head
      · subst id
        have hItemAway :
            (markDispatched
              { s with
                items := updateItemStatus s.items head .dispatched
                lastAttempt := fun query =>
                  if query = head then some attempt else s.lastAttempt query }
              rest attempt).items head =
              (updateItemStatus s.items head .dispatched) head :=
          markDispatchedPreservesUnlisted
            { s with
              items := updateItemStatus s.items head .dispatched
              lastAttempt := fun query =>
                if query = head then some attempt else s.lastAttempt query }
            rest attempt head hHeadNotTail
        have hAttemptAway :
            (markDispatched
              { s with
                items := updateItemStatus s.items head .dispatched
                lastAttempt := fun query =>
                  if query = head then some attempt else s.lastAttempt query }
              rest attempt).lastAttempt head =
              (if head = head then some attempt else s.lastAttempt head) :=
          markDispatchedPreservesUnlistedLastAttempt
            { s with
              items := updateItemStatus s.items head .dispatched
              lastAttempt := fun query =>
                if query = head then some attempt else s.lastAttempt query }
            rest attempt head hHeadNotTail
        constructor
        · simpa [markDispatched, updateItemStatus, hPending] using hItemAway
        · simpa [markDispatched] using hAttemptAway
      · have hIdNotHead : id ≠ head := hHead
        have hTailListed : id ∈ rest := hListed.resolve_left hHead
        have hTailPending :
            ({ s with
                items := updateItemStatus s.items head .dispatched
                lastAttempt := fun query =>
                  if query = head then some attempt else s.lastAttempt query }).items id =
              some ⟨kind, .pending⟩ := by
          simp [updateItemStatus, hIdNotHead, hPending]
        have hTailResult :=
          ih
            { s with
              items := updateItemStatus s.items head .dispatched
              lastAttempt := fun query =>
                if query = head then some attempt else s.lastAttempt query }
            hTailNodup hTailListed hTailPending
        simpa [markDispatched, hIdNotHead, updateItemStatus, hPending] using hTailResult

/-- effect 列から状態遷移の観測を取り出す。 -/
def observations (effects : List Effect) : List CoreObservation :=
  effects.filterMap fun
    | .action _ => none
    | .observation observation => some observation

/-- observation effect の map を展開すると、同じ core observation 列に戻る。 -/
theorem observations_observationMap (values : List CoreObservation) :
    observations (values.map Effect.observation) = values := by
  induction values with
  | nil => rfl
  | cons head tail ih =>
      change head :: observations (tail.map Effect.observation) = head :: tail
      rw [ih]

/-- core の schedule 観測を除き、Flow 共通の観測だけを射影する。 -/
def projectObservations (observations : List CoreObservation) :
    List Ensemble.Flow.Observation :=
  observations.filterMap fun
    | .flow observation => some observation
    | .taggedDispatches _ => none

/-- 観測列の連結は Flow 射影後も連結に対応する。 -/
theorem projectObservations_append (left right : List CoreObservation) :
    projectObservations (left ++ right) =
      projectObservations left ++ projectObservations right := by
  simp [projectObservations]

/-- Flow observation だけを並べた列は射影で順序ごと保たれる。 -/
theorem projectFlowObservationMap (values : List Ensemble.Flow.Observation) :
    projectObservations (values.map CoreObservation.flow) = values := by
  induction values with
  | nil => rfl
  | cons head tail ih =>
      change head :: projectObservations (tail.map CoreObservation.flow) =
        head :: tail
      rw [ih]

/-- ID / attempt ごとに生成した dispatch observation の射影を順序ごと保つ。 -/
theorem projectDispatchedObservationMap (ids : List EventId) (attempt : AttemptId) :
    projectObservations (ids.map fun id => .flow (.dispatched id attempt)) =
      ids.map fun id => .dispatched id attempt := by
  induction ids with
  | nil => rfl
  | cons id rest ih =>
      change .dispatched id attempt :: projectObservations
          (rest.map fun id => .flow (.dispatched id attempt)) =
        .dispatched id attempt :: rest.map fun id => .dispatched id attempt
      rw [ih]

/-- sendStarted がまとめて返す batch observation を Flow の同じ順序へ射影する。 -/
theorem projectSendStartedBatchObservations
    (s : State) (selection : Selection) (attempt : AttemptId) :
    projectObservations
        (observations (dispatchStartedEffects s selection attempt)) =
      selection.ids.map fun id => .dispatched id attempt := by
  change projectObservations
    (observations ((dispatchStartedObservations s selection attempt).map Effect.observation)) =
      selection.ids.map fun id => .dispatched id attempt
  rw [observations_observationMap]
  calc
    projectObservations
        ([.taggedDispatches (dispatchTags s selection attempt)] ++
          selection.ids.map fun id => .flow (.dispatched id attempt)) =
      projectObservations [.taggedDispatches (dispatchTags s selection attempt)] ++
        projectObservations
          (selection.ids.map fun id => .flow (.dispatched id attempt)) := by
        rw [projectObservations_append]
    _ = [] ++ selection.ids.map fun id => .dispatched id attempt := by
      have hTag :
          projectObservations
            [.taggedDispatches (dispatchTags s selection attempt)] = [] := rfl
      rw [hTag, projectDispatchedObservationMap]
    _ = selection.ids.map fun id => .dispatched id attempt := by rfl

/-- pure reducer。外部 I/O は action effect として返し、結果は別 event で受け取る。 -/
def step (s : State) : Event → State × List Effect
  | .operation .reconnect =>
      if !s.stopped && s.active.isNone then
        let attempt := s.nextAttempt
        ({ s with activeMetadata := some (.reconnect attempt), nextAttempt := attempt + 1 },
          [.action (.startReconnect attempt)])
      else
        (s, [])
  | .operation .recoveryContinue =>
      stepRecoveryConfirm s none
  | .recoveryConfirm expectedAttemptId =>
      stepRecoveryConfirm s expectedAttemptId
  | .sendStarted attempt =>
      match s.active with
      | some (.send activeAttempt selection false) =>
          if activeAttempt = attempt then
            let next := recordBatchStart s selection attempt
            ({ next with
                activeMetadata := some (.send attempt selection)
                canonical := { next.canonical with unrepresentedStarted := some attempt } },
              dispatchStartedEffects s selection attempt)
          else
            (s, [])
      | _ => (s, [])
  | .reconnectResult attempt success =>
      match s.active with
      | some (.reconnect activeAttempt) =>
          if activeAttempt = attempt then
            ({ s with activeMetadata := none, canonical :=
              ConductorTransitionContract.updateAgentAvailability s.canonical (some success) }, [])
          else
            (s, [])
      | _ => (s, [])
  | .automaticReconnectAvailability _ success =>
      ({ s with canonical :=
        ConductorTransitionContract.updateAgentAvailability s.canonical (some success) }, [])
  | .discard id =>
      let selected :=
        match s.active with
        | some (.send _ selection _) => selection.ids.contains id
        | _ => false
      if !selected then
        match s.items id with
        | some item =>
            if item.status == .pending then
              ({ s with
                items := fun query =>
                  if query = id then some { item with status := .discarded }
                  else s.items query
              }, [.observation (.flow (.discarded id))])
            else
              (s, [])
        | none => (s, [])
      else
        (s, [])
  | .tick time => ({ s with now := time }, [])
  | .shutdown => ({ s with stopped := true }, [])

/- 人工 lease seed からの局所例。開始入力は明示し、正規受理や到達性は仮定しない。 -/
private def budgetOwnershipSelection : Selection := ⟨[17], .scheduled, 7, none⟩
private def budgetOwnershipSeed : State := { initialState with
  items := fun id => if id = 17 then some ⟨.worker, .pending⟩ else none
  activeMetadata := some (.send 0 budgetOwnershipSelection)
  nextAttempt := 1 }
private def budgetOwnershipStarted := (step budgetOwnershipSeed (.sendStarted 0)).1
#guard budgetOwnershipStarted.autoSendBudgetUnits 7 == 0
#guard budgetOwnershipStarted.canonical.inbox.batches.isEmpty

/--
matching sendStarted の先頭観測に selection の全 tag を残し、個別 Flow observation は
同じ ID / attempt の順で射影される。
-/
theorem matchingSendStartedCarriesSelectionTags
    (s : State) (attempt : AttemptId) (selection : Selection)
    (hLease : s.active = some (.send attempt selection false)) :
    (observations (step s (.sendStarted attempt)).2).head? =
        some (.taggedDispatches (dispatchTags s selection attempt)) ∧
      projectObservations (observations (step s (.sendStarted attempt)).2) =
        selection.ids.map fun id => .dispatched id attempt := by
  constructor
  · have hEffects :
        (step s (.sendStarted attempt)).2 =
          (dispatchStartedObservations s selection attempt).map Effect.observation := by
      simp [step, hLease, dispatchStartedEffects]
    rw [hEffects, observations_observationMap]
    rfl
  · simpa [step, hLease] using
      projectSendStartedBatchObservations s selection attempt

/--
一回の通常 send start は、同じ batch ID・membership・attempt の Flow transition として
記録できる。Flow の batch ledger と各 member の item / lastAttempt を照合するが、
lifecycle / held 欄や実際の provider 呼び出しはこの局所定理の対象にしない。
-/
theorem scheduledBatchSendStartedCorresponds
    (s : State) (attempt : AttemptId) (selection : Selection)
    (members : List Ensemble.Vocabulary.BatchMember)
    (hLease : s.active = some (.send attempt selection false))
    (hCause : selection.cause = .scheduled)
    (hMembers : selectionMembers s selection = members)
    (hIds : selection.ids = members.map (·.id))
    (historyUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique s.batchHistory)
    (batchUnused : s.batchHistory selection.batch = none)
    (membersValid : Ensemble.Shared.BatchLedger.ValidBatchMembers members)
    (attemptFresh : ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded s.batchHistory attempt)
    (attemptFreshInFlowState :
      Ensemble.Flow.BatchAttemptFreshInFlowState (projectBatchLedgerState s) attempt)
    (membersPending : ∀ member, member ∈ members →
      s.items member.id = some ⟨member.kind, .pending⟩) :
    flowBatchEvent s selection attempt =
        .batchSendStarted selection.batch members attempt ∧
      projectObservations (observations (step s (.sendStarted attempt)).2) =
        Ensemble.Flow.BatchMemberObservations members attempt ∧
      Ensemble.Flow.BatchRecoveryStep (projectBatchLedgerState s)
        (.batchSendStarted selection.batch members attempt)
        (Ensemble.Flow.BatchMemberObservations members attempt)
        (Ensemble.Flow.batchSendStartedState
          (projectBatchLedgerState s) selection.batch members attempt) ∧
      (∀ member, member ∈ members →
        (Ensemble.Flow.batchSendStartedState
            (projectBatchLedgerState s) selection.batch members attempt).items member.id =
            (step s (.sendStarted attempt)).1.items member.id ∧
          (Ensemble.Flow.batchSendStartedState
            (projectBatchLedgerState s) selection.batch members attempt).lastAttempt member.id =
            (step s (.sendStarted attempt)).1.lastAttempt member.id) ∧
      (Ensemble.Flow.batchSendStartedState
          (projectBatchLedgerState s) selection.batch members attempt).batchHistory =
        (step s (.sendStarted attempt)).1.batchHistory := by
  have idsNodup : selection.ids.Nodup := by
    rw [hIds]
    exact membersValid.2
  constructor
  · simp [flowBatchEvent, hCause, hMembers]
  constructor
  · have hObserved :=
      (matchingSendStartedCarriesSelectionTags s attempt selection hLease).2
    simpa [Ensemble.Flow.BatchMemberObservations, List.map_map, Function.comp_def,
      hIds] using hObserved
  constructor
  · apply Ensemble.Flow.BatchRecoveryStep.batchSendStarted
    · simpa [projectBatchLedgerState] using historyUnique
    · exact batchUnused
    · exact membersValid
    · exact attemptFresh
    · simpa [projectBatchLedgerState] using attemptFreshInFlowState
    · intro member memberPresent
      simpa [projectBatchLedgerState] using membersPending member memberPresent
    · exact List.Perm.refl _
  constructor
  · intro member memberPresent
    have idListed : member.id ∈ selection.ids := by
      rw [hIds]
      exact List.mem_map.mpr ⟨member, memberPresent, rfl⟩
    have hMarked :=
      markDispatchedMarksListed s selection.ids attempt member.id member.kind
        idsNodup idListed (membersPending member memberPresent)
    have hFlowItem :
        (Ensemble.Flow.batchSendStartedState
          (projectBatchLedgerState s) selection.batch members attempt).items member.id =
            some ⟨member.kind, .dispatched⟩ := by
      simpa [Ensemble.Flow.batchSendStartedState, projectBatchLedgerState] using
        Ensemble.Flow.dispatchBatchItems_of_member s.items members member
          memberPresent (membersPending member memberPresent)
    have hFlowAttempt :
        (Ensemble.Flow.batchSendStartedState
          (projectBatchLedgerState s) selection.batch members attempt).lastAttempt member.id =
            some attempt := by
      simpa [Ensemble.Flow.batchSendStartedState, projectBatchLedgerState] using
        Ensemble.Shared.BatchLedger.setBatchMemberAttempts_of_mem s.lastAttempt members attempt
          member memberPresent
    have hCoreItem :
        (step s (.sendStarted attempt)).1.items member.id =
          some ⟨member.kind, .dispatched⟩ := by
      simpa [step, hLease, hCause, recordBatchStart,
        recordDispatchCausePreservesItems] using hMarked.1
    have hCoreAttempt :
        (step s (.sendStarted attempt)).1.lastAttempt member.id = some attempt := by
      simpa [step, hLease, hCause, recordBatchStart,
        recordDispatchCausePreservesLastAttempt] using hMarked.2
    exact ⟨hFlowItem.trans hCoreItem.symm, hFlowAttempt.trans hCoreAttempt.symm⟩
  · simp [step, hLease, hCause, recordBatchStart,
      Ensemble.Flow.batchSendStartedState, projectBatchLedgerState, hMembers]

/--
結果不明 batch の recovery send start を Flow の一段 batch transition に対応付ける。
membership は初回 record の列をそのまま使い、全 member の kind・status・source attempt と
新 attempt の ledger 更新を照合する。process restart 自体や durable restore は前提の外にある。
-/
theorem recoveryBatchSendStartedCorresponds
    (s : State) (attempt source : AttemptId) (selection : Selection)
    (record : Ensemble.Vocabulary.BatchRecord)
    (hLease : s.active = some (.send attempt selection false))
    (hCause : selection.cause = .restartRecovery)
    (hSource : selection.sourceAttempt = some source)
    (hRecord : s.batchHistory selection.batch = some record)
    (hRecordId : record.id = selection.batch)
    (hIds : selection.ids = record.members.map (·.id))
    (membersValid : Ensemble.Shared.BatchLedger.ValidBatchMembers record.members)
    (recordAttemptsUnique : Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique record)
    (sourceUnknown :
      Ensemble.Flow.LastUnknownBatchAttemptNotOperatorResend record source)
    (membersLastAttempt : ∀ member, member ∈ record.members →
      s.lastAttempt member.id = some source)
    (membersDispatched : ∀ member, member ∈ record.members →
      s.items member.id = some ⟨member.kind, .dispatched⟩)
    (historyUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique s.batchHistory)
    (attemptFresh : ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded s.batchHistory attempt)
    (attemptFreshInFlowState :
      Ensemble.Flow.BatchAttemptFreshInFlowState (projectBatchLedgerState s) attempt) :
    flowBatchEvent s selection attempt =
        .batchRecoverySendStarted selection.batch source attempt .processRestartNotice ∧
      List.Perm
        (projectObservations (observations (step s (.sendStarted attempt)).2))
        (Ensemble.Flow.BatchMemberObservations record.members attempt) ∧
      Ensemble.Flow.BatchRecoveryStep (projectBatchLedgerState s)
        (.batchRecoverySendStarted selection.batch source attempt .processRestartNotice)
        (projectObservations (observations (step s (.sendStarted attempt)).2))
        (Ensemble.Flow.batchRecoverySendStartedState
          (projectBatchLedgerState s) selection.batch record attempt) ∧
      (∀ member, member ∈ record.members →
        (Ensemble.Flow.batchRecoverySendStartedState
            (projectBatchLedgerState s) selection.batch record attempt).items member.id =
            (step s (.sendStarted attempt)).1.items member.id ∧
          (Ensemble.Flow.batchRecoverySendStartedState
            (projectBatchLedgerState s) selection.batch record attempt).lastAttempt member.id =
            (step s (.sendStarted attempt)).1.lastAttempt member.id) ∧
      (Ensemble.Flow.batchRecoverySendStartedState
          (projectBatchLedgerState s) selection.batch record attempt).batchHistory =
        (step s (.sendStarted attempt)).1.batchHistory := by
  constructor
  · simp [flowBatchEvent, hCause, hSource]
  constructor
  · have hObserved :=
      (matchingSendStartedCarriesSelectionTags s attempt selection hLease).2
    rw [hObserved, hIds]
    simp [Ensemble.Flow.BatchMemberObservations, List.map_map, Function.comp_def]
  constructor
  · apply Ensemble.Flow.BatchRecoveryStep.batchRecoverySendStarted
    · simpa [projectBatchLedgerState] using historyUnique
    · exact hRecord
    · exact hRecordId
    · exact membersValid
    · exact recordAttemptsUnique
    · exact sourceUnknown
    · intro member memberPresent
      simpa [projectBatchLedgerState] using membersLastAttempt member memberPresent
    · intro member memberPresent
      simpa [projectBatchLedgerState] using membersDispatched member memberPresent
    · exact attemptFresh
    · simpa [projectBatchLedgerState] using attemptFreshInFlowState
    · rw [(matchingSendStartedCarriesSelectionTags s attempt selection hLease).2, hIds]
      simp [Ensemble.Flow.BatchMemberObservations, List.map_map, Function.comp_def]
    · rfl
  constructor
  · intro member memberPresent
    have hFlowItem :
        (Ensemble.Flow.batchRecoverySendStartedState
          (projectBatchLedgerState s) selection.batch record attempt).items member.id =
            some ⟨member.kind, .dispatched⟩ := by
      simp [Ensemble.Flow.batchRecoverySendStartedState, projectBatchLedgerState,
        hRecordId]
      exact membersDispatched member memberPresent
    have hFlowAttempt :
        (Ensemble.Flow.batchRecoverySendStartedState
          (projectBatchLedgerState s) selection.batch record attempt).lastAttempt member.id =
            some attempt := by
      simpa [Ensemble.Flow.batchRecoverySendStartedState, projectBatchLedgerState] using
        Ensemble.Shared.BatchLedger.setBatchMemberAttempts_of_mem s.lastAttempt record.members attempt
          member memberPresent
    have hCoreItem :
        (step s (.sendStarted attempt)).1.items member.id =
          some ⟨member.kind, .dispatched⟩ := by
      simp [step, hLease, hCause, recordBatchStart, hSource, hRecord,
        recordDispatchCausePreservesItems]
      exact membersDispatched member memberPresent
    have hCoreAttempt :
        (step s (.sendStarted attempt)).1.lastAttempt member.id = some attempt := by
      simp [step, hLease, hCause, recordBatchStart, hSource, hRecord]
      exact Ensemble.Shared.BatchLedger.setBatchMemberAttempts_of_mem s.lastAttempt record.members
        attempt member memberPresent
    exact ⟨hFlowItem.trans hCoreItem.symm, hFlowAttempt.trans hCoreAttempt.symm⟩
  · simp [step, hLease, hCause, recordBatchStart, hSource, hRecord,
      Ensemble.Flow.batchRecoverySendStartedState, projectBatchLedgerState]

/-- 明示 operator resend も同じ logical batch の全 member を一段で開始する。 -/
theorem operatorResendBatchSendStartedCorresponds
    (s : State) (attempt source : AttemptId) (selection : Selection)
    (record : Ensemble.Vocabulary.BatchRecord)
    (hLease : s.active = some (.send attempt selection false))
    (hCause : selection.cause = .operatorResend)
    (hSource : selection.sourceAttempt = some source)
    (hRecord : s.batchHistory selection.batch = some record)
    (hRecordId : record.id = selection.batch)
    (hIds : selection.ids = record.members.map (·.id))
    (membersValid : Ensemble.Shared.BatchLedger.ValidBatchMembers record.members)
    (recordAttemptsUnique : Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique record)
    (sourceAllowed :
      Ensemble.Shared.BatchLedger.LastUnknownBatchAttempt record source ∨
        Ensemble.Shared.BatchLedger.LastFailedOperatorResendBatchAttempt record source)
    (membersLastAttempt : ∀ member, member ∈ record.members →
      s.lastAttempt member.id = some source)
    (membersDispatched : ∀ member, member ∈ record.members →
      s.items member.id = some ⟨member.kind, .dispatched⟩)
    (historyUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique s.batchHistory)
    (attemptFresh : ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded s.batchHistory attempt)
    (attemptFreshInFlowState :
      Ensemble.Flow.BatchAttemptFreshInFlowState (projectBatchLedgerState s) attempt) :
    flowBatchEvent s selection attempt =
        .batchOperatorResendStarted selection.batch source attempt ∧
      List.Perm
        (projectObservations (observations (step s (.sendStarted attempt)).2))
        (Ensemble.Flow.BatchMemberObservations record.members attempt) ∧
      Ensemble.Flow.BatchRecoveryStep (projectBatchLedgerState s)
        (.batchOperatorResendStarted selection.batch source attempt)
        (projectObservations (observations (step s (.sendStarted attempt)).2))
        (Ensemble.Flow.batchOperatorResendStartedState
          (projectBatchLedgerState s) selection.batch record attempt) ∧
      (∀ member, member ∈ record.members →
        (Ensemble.Flow.batchOperatorResendStartedState
            (projectBatchLedgerState s) selection.batch record attempt).items member.id =
            (step s (.sendStarted attempt)).1.items member.id ∧
          (Ensemble.Flow.batchOperatorResendStartedState
            (projectBatchLedgerState s) selection.batch record attempt).lastAttempt member.id =
            (step s (.sendStarted attempt)).1.lastAttempt member.id) ∧
      (Ensemble.Flow.batchOperatorResendStartedState
          (projectBatchLedgerState s) selection.batch record attempt).batchHistory =
        (step s (.sendStarted attempt)).1.batchHistory := by
  constructor
  · simp [flowBatchEvent, hCause, hSource]
  constructor
  · have hObserved :=
      (matchingSendStartedCarriesSelectionTags s attempt selection hLease).2
    rw [hObserved, hIds]
    simp [Ensemble.Flow.BatchMemberObservations, List.map_map, Function.comp_def]
  constructor
  · apply Ensemble.Flow.BatchRecoveryStep.batchOperatorResendStarted
    · simpa [projectBatchLedgerState] using historyUnique
    · exact hRecord
    · exact hRecordId
    · exact membersValid
    · exact recordAttemptsUnique
    · exact sourceAllowed
    · intro member memberPresent
      simpa [projectBatchLedgerState] using membersLastAttempt member memberPresent
    · intro member memberPresent
      simpa [projectBatchLedgerState] using membersDispatched member memberPresent
    · exact attemptFresh
    · simpa [projectBatchLedgerState] using attemptFreshInFlowState
    · rw [(matchingSendStartedCarriesSelectionTags s attempt selection hLease).2, hIds]
      simp [Ensemble.Flow.BatchMemberObservations, List.map_map, Function.comp_def]
  constructor
  · intro member memberPresent
    have hFlowItem :
        (Ensemble.Flow.batchOperatorResendStartedState
          (projectBatchLedgerState s) selection.batch record attempt).items member.id =
            some ⟨member.kind, .dispatched⟩ := by
      simp [Ensemble.Flow.batchOperatorResendStartedState, projectBatchLedgerState,
        hRecordId]
      exact membersDispatched member memberPresent
    have hFlowAttempt :
        (Ensemble.Flow.batchOperatorResendStartedState
          (projectBatchLedgerState s) selection.batch record attempt).lastAttempt member.id =
            some attempt := by
      simpa [Ensemble.Flow.batchOperatorResendStartedState, projectBatchLedgerState] using
        Ensemble.Shared.BatchLedger.setBatchMemberAttempts_of_mem s.lastAttempt record.members attempt
          member memberPresent
    have hCoreItem :
        (step s (.sendStarted attempt)).1.items member.id =
          some ⟨member.kind, .dispatched⟩ := by
      simp [step, hLease, hCause, recordBatchStart, hSource, hRecord,
        recordDispatchCausePreservesItems]
      exact membersDispatched member memberPresent
    have hCoreAttempt :
        (step s (.sendStarted attempt)).1.lastAttempt member.id = some attempt := by
      simp [step, hLease, hCause, recordBatchStart, hSource, hRecord]
      exact Ensemble.Shared.BatchLedger.setBatchMemberAttempts_of_mem s.lastAttempt record.members
        attempt member memberPresent
    exact ⟨hFlowItem.trans hCoreItem.symm, hFlowAttempt.trans hCoreAttempt.symm⟩
  · simp [step, hLease, hCause, recordBatchStart, hSource, hRecord,
      Ensemble.Flow.batchOperatorResendStartedState, projectBatchLedgerState]

/--
既存 logical ledger の結果更新と Flow の局所対応。record・全 member の状態・attempt
履歴は明示的な入力条件であり、旧 result event や正規 inbox の全履歴を仮定しない。
この等式は result の受理・実行・runtime 到達性を示さない。
-/
theorem batchResultLedgerUpdateCorresponds
    (s : State) (attempt : AttemptId) (result : SendResult)
    (selection : Selection) (record : Ensemble.Vocabulary.BatchRecord)
    (hRecord : s.batchHistory selection.batch = some record)
    (hRecordId : record.id = selection.batch)
    (recordAttemptsUnique : Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique record)
    (attemptLatest : Ensemble.Shared.BatchLedger.LastStartedBatchAttempt record attempt)
    (membersLastAttempt : ∀ member, member ∈ record.members →
      s.lastAttempt member.id = some attempt)
    (membersDispatched : ∀ member, member ∈ record.members →
      s.items member.id = some ⟨member.kind, .dispatched⟩)
    (attemptNotCompleted : ¬ s.completed attempt)
    (historyUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique s.batchHistory) :
    Ensemble.Flow.BatchRecoveryStep (projectBatchLedgerState s)
      (.batchSendResult selection.batch attempt result) []
      (Ensemble.Flow.batchSendResultState
        (projectBatchLedgerState s) selection.batch record attempt result) ∧
    projectBatchLedgerState (recordBatchResult s selection.batch attempt result) =
      Ensemble.Flow.batchSendResultState
        (projectBatchLedgerState s) selection.batch record attempt result := by
  constructor
  · apply Ensemble.Flow.BatchRecoveryStep.batchSendResult
    · simpa [projectBatchLedgerState] using historyUnique
    · exact hRecord
    · exact hRecordId
    · exact recordAttemptsUnique
    · exact attemptLatest
    · intro member memberPresent
      simpa [projectBatchLedgerState] using membersLastAttempt member memberPresent
    · intro member memberPresent
      simpa [projectBatchLedgerState] using membersDispatched member memberPresent
    · simpa [projectBatchLedgerState] using attemptNotCompleted
  · cases result <;>
      simp [projectBatchLedgerState, recordBatchResult, hRecord,
        Ensemble.Flow.batchSendResultState]

/-- operator input と worker を含む、結果不明後の同一 logical batch の例。 -/
def mixedRecoveryMembers : List Ensemble.Vocabulary.BatchMember :=
  [⟨101, .operatorInput⟩, ⟨202, .worker⟩]

/-- 初回 attempt が結果不明として記録された mixed batch。 -/
def mixedUnknownRecord : Ensemble.Vocabulary.BatchRecord :=
  ⟨7, mixedRecoveryMembers,
    [{ attempt := 3, origin := .initialSend, result := some .unknown }]⟩

/--
batch 全 member が同じ unknown attempt のまま残る core state。
この状態の具体 ID は例示用で、runtime ID や process restart の実行を表さない。
-/
def mixedRecoveryReadyState : State where
  activeMetadata := none
  canonical := { lease := none, agentAvailable := true, attentionAttempt := none,
                 inbox := { budget := [(7, 1)] } }
  items := fun id =>
    if id = 101 then some ⟨.operatorInput, .dispatched⟩
    else if id = 202 then some ⟨.worker, .dispatched⟩
    else none
  lastAttempt := fun id =>
    if id = 101 ∨ id = 202 then some 3 else none
  lastDispatchCause := fun _ => some .scheduled
  completed := fun _ => false
  sendResults := fun _ => none
  batchHistory := fun batch => if batch = 7 then some mixedUnknownRecord else none
  nextAttempt := 4
  now := 0
  stopped := false

/-- 元 record と同じ ordered membership を持つ mixed batch recovery selection。 -/
def mixedRecoverySelection : Selection where
  ids := [101, 202]
  cause := .restartRecovery
  batch := 7
  sourceAttempt := some 3

/-- 明示的な混在 batch lease の人工 state。正規 selection からの到達は主張しない。 -/
def mixedRecoveryLeasedState : State :=
  { mixedRecoveryReadyState with
    activeMetadata := some (.send 4 mixedRecoverySelection)
    canonical := { mixedRecoveryReadyState.canonical with unrepresentedStarted := none }
    nextAttempt := 5 }

/--
operator input と worker の mixed recovery は Flow の一つの batch event を生成し、
元 record の ordered membership に対応する全 member 観測を出す。Flow への coverage は
順序非依存の `List.Perm` で示す。これは既知の unknown ledger からの局所例で、durability や
process restart の実行可能性を主張しない。
-/
theorem mixedBatchRecoveryCarriesFlowTransition :
    flowBatchEvent mixedRecoveryLeasedState mixedRecoverySelection 4 =
        .batchRecoverySendStarted 7 3 4 .processRestartNotice ∧
      List.Perm
        (projectObservations
          (observations (step mixedRecoveryLeasedState (.sendStarted 4)).2))
        (Ensemble.Flow.BatchMemberObservations mixedRecoveryMembers 4) ∧
      Ensemble.Flow.BatchRecoveryStep
        (projectBatchLedgerState mixedRecoveryLeasedState)
        (.batchRecoverySendStarted 7 3 4 .processRestartNotice)
        (projectObservations
          (observations (step mixedRecoveryLeasedState (.sendStarted 4)).2))
        (Ensemble.Flow.batchRecoverySendStartedState
          (projectBatchLedgerState mixedRecoveryLeasedState) 7 mixedUnknownRecord 4) := by
  have hLease :
      mixedRecoveryLeasedState.active =
        some (.send 4 mixedRecoverySelection false) := by
    rfl
  have hRecord :
      mixedRecoveryLeasedState.batchHistory 7 = some mixedUnknownRecord := by
    rfl
  have hSourceUnknown :
      Ensemble.Flow.LastUnknownBatchAttemptNotOperatorResend mixedUnknownRecord 3 := by
    exact ⟨[], .initialSend, by decide, rfl⟩
  have hMembersValid :
      Ensemble.Shared.BatchLedger.ValidBatchMembers mixedRecoveryMembers := by
    unfold Ensemble.Shared.BatchLedger.ValidBatchMembers mixedRecoveryMembers
    decide
  have hRecordAttemptsUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique mixedUnknownRecord := by
    unfold Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique mixedUnknownRecord
    decide
  have hMembersLastAttempt :
      ∀ member, member ∈ mixedRecoveryMembers →
        mixedRecoveryLeasedState.lastAttempt member.id = some 3 := by
    intro member memberPresent
    simp [mixedRecoveryMembers] at memberPresent
    rcases memberPresent with memberPresent | memberPresent
    · cases memberPresent
      rfl
    · cases memberPresent
      rfl
  have hMembersDispatched :
      ∀ member, member ∈ mixedRecoveryMembers →
        mixedRecoveryLeasedState.items member.id =
          some ⟨member.kind, .dispatched⟩ := by
    intro member memberPresent
    simp [mixedRecoveryMembers] at memberPresent
    rcases memberPresent with memberPresent | memberPresent
    · cases memberPresent
      rfl
    · cases memberPresent
      rfl
  have hHistoryUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique mixedRecoveryLeasedState.batchHistory := by
    intro batch record recordPresent
    by_cases hBatch : batch = 7
    · subst batch
      change some mixedUnknownRecord = some record at recordPresent
      cases recordPresent
      simp [Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique, mixedUnknownRecord]
    · simp [mixedRecoveryLeasedState, mixedRecoveryReadyState, hBatch] at recordPresent
  have hAttemptFresh :
      ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded mixedRecoveryLeasedState.batchHistory 4 := by
    simp [Ensemble.Shared.BatchLedger.BatchAttemptRecorded, mixedRecoveryLeasedState,
      mixedRecoveryReadyState, mixedUnknownRecord, mixedRecoveryMembers]
  have hAttemptFreshInFlowState :
      Ensemble.Flow.BatchAttemptFreshInFlowState
        (projectBatchLedgerState mixedRecoveryLeasedState) 4 := by
    constructor
    · simp [projectBatchLedgerState,
        mixedRecoveryLeasedState, mixedRecoveryReadyState]
    · intro id
      simp [projectBatchLedgerState,
        mixedRecoveryLeasedState, mixedRecoveryReadyState]
  have hCorrespondence := recoveryBatchSendStartedCorresponds
    mixedRecoveryLeasedState 4 3 mixedRecoverySelection mixedUnknownRecord
    hLease rfl rfl hRecord rfl rfl hMembersValid
    hRecordAttemptsUnique hSourceUnknown hMembersLastAttempt hMembersDispatched
    hHistoryUnique hAttemptFresh hAttemptFreshInFlowState
  exact ⟨hCorrespondence.1, hCorrespondence.2.1, hCorrespondence.2.2.1⟩

/-- active send lease の attempt と batch payload が一致していること。 -/
def OwnsSendLease (s : State) (attempt : AttemptId) (selection : Selection) : Prop :=
  ∃ started, s.active = some (.send attempt selection started)

/-- 旧 reducer に result 入口がなくなった後、旧 send lease は解放されない。正規 lease の解放は別境界。 -/
theorem activeSendLeasePreserved
    (s : State) (event : Event) (attempt : AttemptId) (selection : Selection)
    (started : Bool)
    (hLease : s.active = some (.send attempt selection started)) :
    OwnsSendLease (step s event).1 attempt selection := by
  cases event with
  | operation op =>
      cases op with
      | reconnect =>
          exact ⟨started, by simp [step, hLease]⟩
      | recoveryContinue =>
          exact ⟨started, by simp [step, stepRecoveryConfirm, hLease]⟩
  | recoveryConfirm expectedAttemptId =>
      exact ⟨started, by simp [step, stepRecoveryConfirm, hLease]⟩
  | sendStarted sentAttempt =>
      cases started with
      | false =>
          by_cases hMatch : attempt = sentAttempt
          · subst sentAttempt
            exact ⟨true, by simp [step, hLease]⟩
          · exact ⟨false, by simp [step, hLease, hMatch]⟩
      | true =>
          exact ⟨true, by simp [step, hLease]⟩
  | reconnectResult reconnectAttempt success =>
      exact ⟨started, by simp [step, hLease]⟩
  | automaticReconnectAvailability callbackAttempt success =>
      cases started with
      | false =>
          exact ⟨false, by simp [step, hLease]⟩
      | true =>
          refine ⟨true, ?_⟩
          by_cases hMatch : attempt = callbackAttempt <;>
            simp [step, hLease, hMatch]
  | discard id =>
      by_cases hSelected : id ∈ selection.ids
      · exact ⟨started, by simp [step, hLease, hSelected]⟩
      · refine ⟨started, ?_⟩
        cases hItem : s.items id with
        | none => simp [step, hLease, hSelected, hItem]
        | some item =>
            by_cases hPending : item.status == .pending <;>
              simp [step, hLease, hSelected, hItem, hPending]
  | tick time =>
      exact ⟨started, by simp [step, hLease]⟩
  | shutdown =>
      exact ⟨started, by simp [step, hLease]⟩

/-- 現行の reconnect lease と一致しない結果は reducer state / effect を一切変えない。 -/
theorem staleReconnectResultIsStutter
    (s : State) (attempt : AttemptId) (success : Bool)
    (hStale : s.active ≠ some (.reconnect attempt)) :
    step s (.reconnectResult attempt success) = (s, []) := by
  cases hActive : s.active with
  | none =>
      simp [step, hActive]
  | some active =>
      cases active with
      | send activeAttempt selection started =>
          simp [step, hActive]
      | reconnect activeAttempt =>
          by_cases hMatch : activeAttempt = attempt
          · subst activeAttempt
            exact False.elim (hStale hActive)
          · simp [step, hActive, hMatch]

/-- 受理された明示 reconnect 成功は lease を解放し availability を true にする。 -/
theorem validReconnectSuccessSettles
    (s : State) (attempt : AttemptId)
    (hLease : s.active = some (.reconnect attempt)) :
    (step s (.reconnectResult attempt true)).1.active = none ∧
      (step s (.reconnectResult attempt true)).1.available = true ∧
      (step s (.reconnectResult attempt true)).2 = [] := by
  simp [step, hLease]

/-- 有効な明示 reconnect 成功は Flow event と成功後の state の両方へ対応する。 -/
theorem explicitReconnectSuccessCorresponds
    (s : State) (attempt : AttemptId)
    (hLease : s.active = some (.reconnect attempt)) :
    projectReconnectEvent s (.reconnectResult attempt true) =
        some (.reconnectResult true) ∧
      (projectState (step s (.reconnectResult attempt true)).1).available = true := by
  simp [projectReconnectEvent, projectReconnectResult, step, hLease, projectState]

/--
自動 callback は lease・attempt に相関せず availability を更新する。次の補題は実際の
reducer state の局所性を述べる。event 射影が none であることから state stutter や trace
refinement を導くものではない。
-/
theorem automaticReconnectCallbackPreservesOtherCoreState
    (s : State) (attempt : AttemptId) (success : Bool) :
    let next := (step s (.automaticReconnectAvailability attempt success)).1
    next.available = success ∧
      next.active = s.active ∧
      next.attention = s.attention ∧
      next.dispatchHold = s.dispatchHold ∧
      next.canonical.hold.held = s.canonical.hold.held ∧
      next.items = s.items ∧
      next.lastAttempt = s.lastAttempt ∧
      next.completed = s.completed ∧
      next.nextAttempt = s.nextAttempt ∧
      next.now = s.now ∧
      next.stopped = s.stopped := by
  simp [step, State.attention, State.attentionAttemptId]

/-- callback は Flow event を生まない一方、availability は成功値へ変わる。 -/
theorem automaticReconnectCallbackIsLocal
    (s : State) (attempt : AttemptId) (success : Bool) :
    projectAutomaticReconnectAvailability s attempt success = none ∧
      (step s (.automaticReconnectAvailability attempt success)).1.available = success ∧
      (step s (.automaticReconnectAvailability attempt success)).1.active = s.active ∧
      (step s (.automaticReconnectAvailability attempt success)).2 = [] := by
  simp [projectAutomaticReconnectAvailability, step]

/-- core の遷移関係の型。 -/
abbrev CoreTransition :=
  State → Event → List CoreObservation → State → Prop

/-- reducer の一段遷移と、そこで返る state / observations の関係。 -/
def transition (s : State) (event : Event)
    (obs : List CoreObservation) (t : State) : Prop :=
  let (next, effects) := step s event
  t = next ∧ obs = observations effects

/-- reducer が返す一段遷移を主 transition 関係の event として記録できる。 -/
theorem transitionOfReducerStep (s : State) (event : Event) :
    transition s event (observations (step s event).2) (step s event).1 :=
  ⟨rfl, rfl⟩

/--
明示 reconnect 射影が定める Flow の一段関係。成功 event を生める core event を
射影条件で全て含め、自動 callback など射影されない event は含めない。
-/
def projectedReconnectTransition : Ensemble.Flow.Transition :=
  fun before event obs after =>
    ∃ coreBefore coreEvent coreObs coreAfter,
      projectState coreBefore = before ∧
      projectReconnectEvent coreBefore coreEvent = some event ∧
      transition coreBefore coreEvent coreObs coreAfter ∧
      obs = projectObservations coreObs ∧
      projectState coreAfter = after

/--
成功した Flow reconnect event に対応する core 遷移は、明示 settle の有効 lease に限られ、
その後の Flow state では availability が true になる。event 射影の全分岐を場合分けする
ため、自動 callback や他の core event を同じ Flow event と取り違えない。
-/
theorem projectedReconnectSuccessRestoresAvailability
    (s t : State) (event : Event) (obs : List CoreObservation)
    (hStep : transition s event obs t)
    (hProjection :
      projectReconnectEvent s event =
        some (.reconnectResult true)) :
    (projectState t).available = true := by
  obtain ⟨attempt, rfl, hLease⟩ :=
    projectedReconnectSuccessHasExplicitLease s event hProjection
  simp only [transition] at hStep
  rcases hStep with ⟨rfl, _⟩
  simp [step, hLease, projectState]

/-- 明示 reconnect の projected transition では Flow の成功 reconnect 性質が成立する。 -/
theorem projectedReconnectTransitionRestoresAvailability :
    Ensemble.Flow.ReconnectRestoresAvailability projectedReconnectTransition := by
  intro before after obs hStep
  rcases hStep with
    ⟨coreBefore, coreEvent, coreObs, coreAfter, _hBefore, hProjection, hCoreStep,
      _hObs, hAfter⟩
  have hCoreAvailable :=
    projectedReconnectSuccessRestoresAvailability
      coreBefore coreAfter coreEvent coreObs hCoreStep hProjection
  simpa [hAfter] using hCoreAvailable

/-- core の有限実行。中間 state と各 event の観測を保つ。 -/
inductive CoreRun (step : CoreTransition) : State → List (Event × List CoreObservation) → State → Prop where
  | nil (s : State) : CoreRun step s [] s
  | cons {s t u : State} {event : Event} {obs : List CoreObservation}
      {rest : List (Event × List CoreObservation)} :
      step s event obs t → CoreRun step t rest u →
      CoreRun step s ((event, obs) :: rest) u

/-- 二つの連続する有限 core run を連結する。 -/
theorem coreRun_append
    {step : CoreTransition} {s middle t : State}
    {first rest : List (Event × List CoreObservation)}
    (hFirst : CoreRun step s first middle)
    (hRest : CoreRun step middle rest t) :
    CoreRun step s (first ++ rest) t := by
  induction hFirst with
  | nil =>
      simpa using hRest
  | @cons s next middle event obs tail hStep hTail ih =>
      simp only [List.cons_append]
      exact CoreRun.cons hStep (ih hRest)

/-- core の無限実行を、各時点の状態・event・観測で表す。 -/
structure CoreInfiniteExecution where
  state : Nat → State
  event : Nat → Event
  observations : Nat → List CoreObservation

/-- 無限実行の各隣接状態が reducer の一段遷移に従う。 -/
def CoreInfiniteExecutionValid
    (run : CoreInfiniteExecution) : Prop :=
  ∀ n, transition (run.state n) (run.event n) (run.observations n)
    (run.state (n + 1))

/-- 無限実行の有限 prefix を core の有限 run として取り出す。 -/
def coreExecutionPrefix (run : CoreInfiniteExecution) (start : Nat) :
    Nat → List (Event × List CoreObservation)
  | 0 => []
  | length + 1 =>
      (run.event start, run.observations start) ::
        coreExecutionPrefix run (start + 1) length

/-- 指定 attempt の `sendStarted` より前に一致する開始 event がない有限 trace。 -/
def NoEarlierMatchingSendStarted
    (run : CoreInfiniteExecution) (start length : Nat)
    (attempt : AttemptId) : Prop :=
  ∀ offset, offset < length →
    run.event (start + offset) ≠ .sendStarted attempt

/-- valid な無限実行の有限 prefix は、同じ state 列を結ぶ `CoreRun` になる。 -/
theorem coreExecutionPrefixIsRun
    (run : CoreInfiniteExecution) (hValid : CoreInfiniteExecutionValid run)
    (start length : Nat) :
    CoreRun transition (run.state start)
      (coreExecutionPrefix run start length) (run.state (start + length)) := by
  induction length generalizing start with
  | zero =>
      simp [coreExecutionPrefix]
      exact CoreRun.nil _
  | succ length ih =>
      simp only [coreExecutionPrefix]
      have hTail := ih (start + 1)
      have hEnd : (start + 1) + length = start + (length + 1) := by omega
      rw [hEnd] at hTail
      exact CoreRun.cons (hValid start) hTail

/-- stream 上で matching start より前の event に限った有限 prefix には start がない。 -/
theorem coreExecutionPrefixHasNoEarlierMatchingStart
    (run : CoreInfiniteExecution) (start length : Nat) (attempt : AttemptId)
    (hNoEarlier : NoEarlierMatchingSendStarted run start length attempt) :
    ∀ entry, entry ∈ coreExecutionPrefix run start length →
      entry.1 ≠ .sendStarted attempt := by
  induction length generalizing start with
  | zero =>
      intro entry hEntry
      simp [coreExecutionPrefix] at hEntry
  | succ length ih =>
      intro entry hEntry
      simp only [coreExecutionPrefix, List.mem_cons] at hEntry
      rcases hEntry with hHead | hTail
      · cases hHead
        exact hNoEarlier 0 (by omega)
      · have hTailNoEarlier :
            NoEarlierMatchingSendStarted run (start + 1) length attempt := by
          intro offset hOffset
          have hOriginal := hNoEarlier (offset + 1) (by omega)
          have hIndex : start + 1 + offset = start + (offset + 1) := by omega
          rw [hIndex]
          exact hOriginal
        exact ih (start + 1) hTailNoEarlier entry hTail

/--
非停止中の active 未開始 send lease に対し、shutdown を挟まず実行層が有限個の core
event の後に matching `sendStarted` を返す条件。途中に同じ attempt の開始 event が
ないことも明示する。これは条件付き進行性 theorem の環境前提で、現行 runtime の
shutdown 後の応答保証ではない。dispatch observation、send result、provider の受理・
配送成功は前提にしない。
-/
def CoreSendStartedEventuallyResponds
    (run : CoreInfiniteExecution) : Prop :=
  ∀ n attempt selection,
    (run.state n).active = some (.send attempt selection false) →
    (run.state n).stopped = false →
    ∃ delay,
      run.event (n + delay) = .sendStarted attempt ∧
      NoEarlierMatchingSendStarted run n delay attempt ∧
      (∀ offset, offset ≤ delay →
        (run.state (n + offset)).stopped = false)

/-- 指定時点の core observations を Flow observation へ射影した列に dispatch がある。 -/
def CoreFlowDispatchAt
    (run : CoreInfiniteExecution) (n : Nat) (id : EventId) : Prop :=
  ∃ attempt,
    .dispatched id attempt ∈ projectObservations (run.observations n)

/-- counter 未満にある batch attempt・item attempt・completed attempt をまとめる。 -/
def AttemptLedgerBelow (s : State) (bound : AttemptId) : Prop :=
  (∀ batch record, s.batchHistory batch = some record →
    ∀ entry, entry ∈ record.attempts → entry.attempt < bound) ∧
  (∀ id attempt, s.lastAttempt id = some attempt → attempt < bound) ∧
  (∀ attempt, s.completed attempt → attempt < bound)

/--
到達可能 core state での batch attempt 整合性。履歴は record ごとに一意で、
記録済み attempt は allocator counter より小さい。未開始 lease は予約時の counter を
保持し、その lease attempt より古い履歴・item attempt・completed だけを持つ。
schedule 時に確認した batch slot が未使用であること、recovery lease が参照する record
も記録する。これは process 内 reducer の性質で、永続 restore は含まない。
-/
def CoreBatchAttemptInvariant (s : State) : Prop :=
  AttemptLedgerBelow s s.nextAttempt ∧
    match s.active with
    | none => True
    | some (.reconnect attempt) => attempt < s.nextAttempt
    | some (.send attempt _ true) => attempt < s.nextAttempt
    | some (.send attempt selection false) =>
        attempt + 1 = s.nextAttempt ∧ AttemptLedgerBelow s attempt ∧
          (selection.cause = .scheduled →
            s.batchHistory selection.batch = none)

/-- 各 batch record 内で attempt ID が重複しないこと。 -/
def CoreBatchHistoryInvariant (s : State) : Prop :=
  Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique s.batchHistory

/-- attempt ledger に関係する field が等しい state へ invariant を移す。 -/
theorem coreBatchAttemptInvariant_ofAttemptViewEq
    (s t : State) (hInvariant : CoreBatchAttemptInvariant s)
    (hHistory : t.batchHistory = s.batchHistory)
    (hLastAttempt : t.lastAttempt = s.lastAttempt)
    (hCompleted : t.completed = s.completed)
    (hNextAttempt : t.nextAttempt = s.nextAttempt)
    (hActive : t.active = s.active) :
    CoreBatchAttemptInvariant t := by
  simpa [CoreBatchAttemptInvariant, AttemptLedgerBelow,
    hHistory, hLastAttempt, hCompleted, hNextAttempt, hActive] using hInvariant

/-- attempt counter の増加は、既存 ledger の下界を保つ。 -/
theorem attemptLedgerBelow_mono
    (s : State) (lower upper : AttemptId)
    (hBelow : AttemptLedgerBelow s lower) (hLe : lower ≤ upper) :
    AttemptLedgerBelow s upper := by
  rcases hBelow with ⟨historyBelow, lastBelow, completedBelow⟩
  refine ⟨?_, ?_, ?_⟩
  · intro batch record present entry entryPresent
    exact Nat.lt_of_lt_of_le
      (historyBelow batch record present entry entryPresent) hLe
  · intro id attempt present
    exact Nat.lt_of_lt_of_le (lastBelow id attempt present) hLe
  · intro attempt present
    exact Nat.lt_of_lt_of_le (completedBelow attempt present) hLe

/-- sendStarted は、予約 attempt より古い記録を保ち新 attempt を counter 未満に記録する。 -/
theorem attemptLedgerBelow_recordBatchStart
    (s : State) (selection : Selection) (attempt bound : AttemptId)
    (hBelow : AttemptLedgerBelow s attempt) (hAttemptLt : attempt < bound) :
    AttemptLedgerBelow (recordBatchStart s selection attempt) bound := by
  rcases hBelow with ⟨historyBelow, lastBelow, completedBelow⟩
  refine ⟨?_, ?_, ?_⟩
  · intro batch found present entry entryPresent
    cases hCause : selection.cause with
    | scheduled =>
        by_cases hSame : batch = selection.batch
        · subst batch
          simp [recordBatchStart, hCause, Ensemble.Shared.BatchLedger.setBatchRecord] at present
          subst found
          simp only [List.mem_singleton] at entryPresent
          rcases entryPresent with rfl
          exact hAttemptLt
        · have oldPresent : s.batchHistory batch = some found := by
            simpa [recordBatchStart, hCause, Ensemble.Shared.BatchLedger.setBatchRecord, hSame]
              using present
          exact Nat.lt_trans
            (historyBelow batch found oldPresent entry entryPresent) hAttemptLt
    | restartRecovery =>
        cases hSource : selection.sourceAttempt with
        | none =>
            have oldPresent : s.batchHistory batch = some found := by
              simpa [recordBatchStart, hCause, hSource] using present
            exact Nat.lt_trans
              (historyBelow batch found oldPresent entry entryPresent) hAttemptLt
        | some source =>
            cases hRecord : s.batchHistory selection.batch with
            | none =>
                have oldPresent : s.batchHistory batch = some found := by
                  simpa [recordBatchStart, hCause, hSource, hRecord] using present
                exact Nat.lt_trans
                  (historyBelow batch found oldPresent entry entryPresent) hAttemptLt
            | some record =>
                by_cases hSame : batch = selection.batch
                · subst batch
                  simp [recordBatchStart, hCause, hSource, hRecord,
                    Ensemble.Shared.BatchLedger.setBatchRecord] at present
                  subst found
                  rcases List.mem_append.mp entryPresent with hOld | hNew
                  · exact Nat.lt_trans
                      (historyBelow selection.batch record hRecord entry hOld) hAttemptLt
                  · simp only [List.mem_singleton] at hNew
                    rcases hNew with rfl
                    exact hAttemptLt
                · have oldPresent : s.batchHistory batch = some found := by
                    simpa [recordBatchStart, hCause, hSource, hRecord,
                      Ensemble.Shared.BatchLedger.setBatchRecord, hSame] using present
                  exact Nat.lt_trans
                    (historyBelow batch found oldPresent entry entryPresent) hAttemptLt
    | operatorResend =>
        cases hSource : selection.sourceAttempt with
        | none =>
            have oldPresent : s.batchHistory batch = some found := by
              simpa [recordBatchStart, hCause, hSource] using present
            exact Nat.lt_trans
              (historyBelow batch found oldPresent entry entryPresent) hAttemptLt
        | some source =>
            cases hRecord : s.batchHistory selection.batch with
            | none =>
                have oldPresent : s.batchHistory batch = some found := by
                  simpa [recordBatchStart, hCause, hSource, hRecord] using present
                exact Nat.lt_trans
                  (historyBelow batch found oldPresent entry entryPresent) hAttemptLt
            | some record =>
                by_cases hSame : batch = selection.batch
                · subst batch
                  simp [recordBatchStart, hCause, hSource, hRecord,
                    Ensemble.Shared.BatchLedger.setBatchRecord] at present
                  subst found
                  rcases List.mem_append.mp entryPresent with hOld | hNew
                  · exact Nat.lt_trans
                      (historyBelow selection.batch record hRecord entry hOld) hAttemptLt
                  · simp only [List.mem_singleton] at hNew
                    rcases hNew with rfl
                    exact hAttemptLt
                · have oldPresent : s.batchHistory batch = some found := by
                    simpa [recordBatchStart, hCause, hSource, hRecord,
                      Ensemble.Shared.BatchLedger.setBatchRecord, hSame] using present
                  exact Nat.lt_trans
                    (historyBelow batch found oldPresent entry entryPresent) hAttemptLt
  · intro id recorded present
    cases hCause : selection.cause with
    | scheduled =>
        have hFormula :
            (recordBatchStart s selection attempt).lastAttempt id =
              if id ∈ selection.ids then some attempt else s.lastAttempt id := by
          simp only [recordBatchStart, hCause]
          rw [recordDispatchCausePreservesLastAttempt]
          exact markDispatched_lastAttempt_eq s selection.ids attempt id
        rw [hFormula] at present
        by_cases hMember : id ∈ selection.ids
        · simp [hMember] at present
          cases present
          exact hAttemptLt
        · simp [hMember] at present
          exact Nat.lt_trans (lastBelow id recorded present) hAttemptLt
    | restartRecovery =>
        cases hSource : selection.sourceAttempt with
        | none =>
            exact Nat.lt_trans (lastBelow id recorded (by simpa [recordBatchStart, hCause, hSource] using present))
              hAttemptLt
        | some source =>
            cases hRecord : s.batchHistory selection.batch with
            | none =>
                exact Nat.lt_trans
                  (lastBelow id recorded
                    (by simpa [recordBatchStart, hCause, hSource, hRecord] using present))
                  hAttemptLt
            | some record =>
                have hFormula :
                    (recordBatchStart s selection attempt).lastAttempt id =
                      Ensemble.Shared.BatchLedger.setBatchMemberAttempts s.lastAttempt
                        record.members attempt id := by
                  simp only [recordBatchStart, hCause, hSource, hRecord]
                rw [hFormula] at present
                by_cases hMember :
                    record.members.any (fun member => member.id == id) = true
                · simp [Ensemble.Shared.BatchLedger.setBatchMemberAttempts, hMember] at present
                  cases present
                  exact hAttemptLt
                · have oldPresent : s.lastAttempt id = some recorded := by
                    simpa [Ensemble.Shared.BatchLedger.setBatchMemberAttempts, hMember] using present
                  exact Nat.lt_trans (lastBelow id recorded oldPresent) hAttemptLt
    | operatorResend =>
        cases hSource : selection.sourceAttempt with
        | none =>
            exact Nat.lt_trans (lastBelow id recorded (by simpa [recordBatchStart, hCause, hSource] using present))
              hAttemptLt
        | some source =>
            cases hRecord : s.batchHistory selection.batch with
            | none =>
                exact Nat.lt_trans
                  (lastBelow id recorded
                    (by simpa [recordBatchStart, hCause, hSource, hRecord] using present))
                  hAttemptLt
            | some record =>
                have hFormula :
                    (recordBatchStart s selection attempt).lastAttempt id =
                      Ensemble.Shared.BatchLedger.setBatchMemberAttempts s.lastAttempt
                        record.members attempt id := by
                  simp only [recordBatchStart, hCause, hSource, hRecord]
                rw [hFormula] at present
                by_cases hMember :
                    record.members.any (fun member => member.id == id) = true
                · simp [Ensemble.Shared.BatchLedger.setBatchMemberAttempts, hMember] at present
                  cases present
                  exact hAttemptLt
                · have oldPresent : s.lastAttempt id = some recorded := by
                    simpa [Ensemble.Shared.BatchLedger.setBatchMemberAttempts, hMember] using present
                  exact Nat.lt_trans (lastBelow id recorded oldPresent) hAttemptLt
  · intro completed present
    have hCompleted :
        (recordBatchStart s selection attempt).completed = s.completed := by
      cases hCause : selection.cause with
      | scheduled =>
          simp only [recordBatchStart, hCause]
          rw [recordDispatchCausePreservesCompleted,
            markDispatched_preserves_completed]
      | restartRecovery =>
          cases hSource : selection.sourceAttempt with
          | none => simp [recordBatchStart, hCause, hSource]
          | some source =>
              cases hRecord : s.batchHistory selection.batch with
              | none => simp [recordBatchStart, hCause, hSource, hRecord]
              | some record =>
                  simp only [recordBatchStart, hCause, hSource, hRecord]
                  rw [recordDispatchCausePreservesCompleted]
      | operatorResend =>
          cases hSource : selection.sourceAttempt with
          | none => simp [recordBatchStart, hCause, hSource]
          | some source =>
              cases hRecord : s.batchHistory selection.batch with
              | none => simp [recordBatchStart, hCause, hSource, hRecord]
              | some record =>
                  simp only [recordBatchStart, hCause, hSource, hRecord]
                  rw [recordDispatchCausePreservesCompleted]
    rw [hCompleted] at present
    exact Nat.lt_trans (completedBelow completed present) hAttemptLt

/-- send result は attempt ID を保ち、成功 completion だけ既存 lease attempt を追加する。 -/
theorem attemptLedgerBelow_recordBatchResult
    (s : State) (batch : Ensemble.Vocabulary.BatchId) (attempt bound : AttemptId)
    (result : SendResult) (hBelow : AttemptLedgerBelow s bound)
    (hAttemptLt : attempt < bound) :
    AttemptLedgerBelow (recordBatchResult s batch attempt result) bound := by
  rcases hBelow with ⟨historyBelow, lastBelow, completedBelow⟩
  refine ⟨?_, ?_, ?_⟩
  · intro other found present entry entryPresent
    by_cases hSame : other = batch
    · subst other
      cases hRecord : s.batchHistory batch with
      | none =>
          simp [recordBatchResult, hRecord] at present
      | some record =>
          simp [recordBatchResult, hRecord,
            Ensemble.Shared.BatchLedger.setBatchRecord] at present
          subst found
          obtain ⟨previous, previousPresent, hAttempt, _hOrigin⟩ :=
            Ensemble.Shared.BatchLedger.recordBatchResult_attempt_preimage
              record attempt result entry entryPresent
          have hPrevious := historyBelow batch record hRecord previous previousPresent
          rw [hAttempt] at hPrevious
          exact hPrevious
    · cases hRecord : s.batchHistory batch with
      | none =>
          exact historyBelow other found (by simpa [recordBatchResult, hRecord] using present)
            entry entryPresent
      | some record =>
          have oldPresent : s.batchHistory other = some found := by
            simpa [recordBatchResult, hRecord,
              Ensemble.Shared.BatchLedger.setBatchRecord, hSame] using present
          exact historyBelow other found oldPresent entry entryPresent
  · intro id recorded present
    have hLast :
        (recordBatchResult s batch attempt result).lastAttempt id =
          s.lastAttempt id := by
      cases hRecord : s.batchHistory batch <;>
        simp [recordBatchResult, hRecord]
    rw [hLast] at present
    exact lastBelow id recorded present
  · intro completed present
    cases hRecord : s.batchHistory batch with
    | none =>
        exact completedBelow completed (by simpa [recordBatchResult, hRecord] using present)
    | some record =>
        have hOr :
            s.completed completed = true ∨
              (completed = attempt ∧ result = .completed) := by
          simpa [recordBatchResult, hRecord, Bool.or_eq_true] using present
        rcases hOr with hOld | ⟨rfl, hCompletedResult⟩
        · exact completedBelow completed hOld
        · cases result with
          | completed => exact hAttemptLt
          | failed => cases hCompletedResult
          | unknown => cases hCompletedResult

/-- start 記録が更新する各 batch record で attempt ID の一意性を保つ。 -/
theorem recordBatchStart_preserves_historyUnique
    (s : State) (selection : Selection) (attempt : AttemptId)
    (hUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique s.batchHistory)
    (hFresh : ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded s.batchHistory attempt) :
    Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique
      (recordBatchStart s selection attempt).batchHistory := by
  cases hCause : selection.cause with
  | scheduled =>
      simp only [recordBatchStart, hCause]
      apply Ensemble.Shared.BatchLedger.setBatchRecord_preserves_unique
      · exact hUnique
      · simp [Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique]
  | restartRecovery =>
      cases hSource : selection.sourceAttempt with
      | none =>
          simpa [recordBatchStart, hCause, hSource] using hUnique
      | some source =>
          cases hRecord : s.batchHistory selection.batch with
          | none =>
              simpa [recordBatchStart, hCause, hSource, hRecord] using hUnique
          | some record =>
              simp only [recordBatchStart, hCause, hSource, hRecord]
              apply Ensemble.Shared.BatchLedger.setBatchRecord_preserves_unique
              · exact hUnique
              · apply Ensemble.Shared.BatchLedger.appendBatchAttempt_preserves_unique
                    record attempt .processRestartRecovery
                    (hUnique selection.batch record hRecord)
                intro hPresent
                obtain ⟨entry, hEntry, hAttempt⟩ :=
                  List.mem_map.mp hPresent
                exact hFresh ⟨selection.batch, record, entry,
                  hRecord, hEntry, hAttempt⟩
  | operatorResend =>
      cases hSource : selection.sourceAttempt with
      | none =>
          simpa [recordBatchStart, hCause, hSource] using hUnique
      | some source =>
          cases hRecord : s.batchHistory selection.batch with
          | none =>
              simpa [recordBatchStart, hCause, hSource, hRecord] using hUnique
          | some record =>
              simp only [recordBatchStart, hCause, hSource, hRecord]
              apply Ensemble.Shared.BatchLedger.setBatchRecord_preserves_unique
              · exact hUnique
              · apply Ensemble.Shared.BatchLedger.appendBatchAttempt_preserves_unique
                    record attempt .operatorResend
                    (hUnique selection.batch record hRecord)
                intro hPresent
                obtain ⟨entry, hEntry, hAttempt⟩ :=
                  List.mem_map.mp hPresent
                exact hFresh ⟨selection.batch, record, entry,
                  hRecord, hEntry, hAttempt⟩

/-- result 記録は attempt ID を変えず、batch history の一意性を保つ。 -/
theorem recordBatchResult_preserves_historyUnique
    (s : State) (batch : Ensemble.Vocabulary.BatchId) (attempt : AttemptId)
    (result : SendResult)
    (hUnique : Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique s.batchHistory) :
    Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique
      (recordBatchResult s batch attempt result).batchHistory := by
  cases hRecord : s.batchHistory batch with
  | none =>
      simpa [recordBatchResult, hRecord] using hUnique
  | some record =>
      simp only [recordBatchResult, hRecord]
      apply Ensemble.Shared.BatchLedger.setBatchRecord_preserves_unique
      · exact hUnique
      · exact Ensemble.Shared.BatchLedger.recordBatchResult_preserves_unique_attempt_ids
          record attempt result (hUnique batch record hRecord)

/-- batch history が同じなら、record 内 attempt 一意性も移る。 -/
theorem coreBatchHistoryInvariant_ofHistoryEq
    (s t : State) (hInvariant : CoreBatchHistoryInvariant s)
    (hHistory : t.batchHistory = s.batchHistory) :
    CoreBatchHistoryInvariant t := by
  intro batch record present
  apply hInvariant batch record
  simpa [CoreBatchHistoryInvariant, hHistory] using present

/-- 任意の core event は reachable batch history の record 内 attempt 一意性を保つ。 -/
theorem coreBatchHistoryInvariant_preserved
    (s : State) (event : Event)
    (hHistory : CoreBatchHistoryInvariant s)
    (hAttempt : CoreBatchAttemptInvariant s) :
    CoreBatchHistoryInvariant (step s event).1 := by
  cases event with
  | operation op =>
      cases op with
      | reconnect =>
          by_cases hCanStart : !s.stopped && s.active.isNone
          · have hNext : (step s (.operation .reconnect)).1.batchHistory =
                s.batchHistory := by simp [step, hCanStart]
            exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
          · have hNext : (step s (.operation .reconnect)).1.batchHistory =
                s.batchHistory := by simp [step, hCanStart]
            exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
      | recoveryContinue =>
          have hNext : (step s (.operation .recoveryContinue)).1.batchHistory =
              s.batchHistory :=
            (stepRecoveryConfirmPreservesCoreAttemptView s none).2.2.1
          exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | recoveryConfirm expectedAttemptId =>
      have hNext : (step s (.recoveryConfirm expectedAttemptId)).1.batchHistory =
          s.batchHistory :=
        (stepRecoveryConfirmPreservesCoreAttemptView s expectedAttemptId).2.2.1
      exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | sendStarted attempt =>
      cases hActive : s.active with
      | none =>
          have hNext : (step s (.sendStarted attempt)).1.batchHistory =
              s.batchHistory := by simp [step, hActive]
          exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              have hNext : (step s (.sendStarted attempt)).1.batchHistory =
                  s.batchHistory := by simp [step, hActive]
              exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
          | send activeAttempt selection started =>
              cases started with
              | true =>
                  have hNext : (step s (.sendStarted attempt)).1.batchHistory =
                      s.batchHistory := by simp [step, hActive]
                  exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
              | false =>
                  by_cases hMatch : activeAttempt = attempt
                  · subst attempt
                    rcases hAttempt with ⟨_counterBelow, hActiveInvariant⟩
                    rw [hActive] at hActiveInvariant
                    rcases hActiveInvariant with ⟨_allocated, hBelow, _scheduledUnused⟩
                    rcases hBelow with ⟨historyBelow, _lastBelow, _completedBelow⟩
                    have hFresh :
                        ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded s.batchHistory activeAttempt := by
                      intro hRecorded
                      obtain ⟨batch, record, entry, hRecord, hEntry, hAttemptEq⟩ :=
                        hRecorded
                      have hLess :=
                        historyBelow batch record hRecord entry hEntry
                      rw [hAttemptEq] at hLess
                      exact Nat.lt_irrefl activeAttempt hLess
                    have hNext :
                        (step s (.sendStarted activeAttempt)).1.batchHistory =
                          (recordBatchStart s selection activeAttempt).batchHistory := by
                      simp [step, hActive]
                    simp only [CoreBatchHistoryInvariant]
                    rw [hNext]
                    exact recordBatchStart_preserves_historyUnique
                      s selection activeAttempt hHistory hFresh
                  · have hNext : (step s (.sendStarted attempt)).1.batchHistory =
                        s.batchHistory := by simp [step, hActive, hMatch]
                    exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | reconnectResult attempt success =>
      cases hActive : s.active with
      | none =>
          have hNext : (step s (.reconnectResult attempt success)).1.batchHistory =
              s.batchHistory := by simp [step, hActive]
          exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
      | some active =>
          cases active with
          | send activeAttempt selection started =>
              have hNext : (step s (.reconnectResult attempt success)).1.batchHistory =
                  s.batchHistory := by simp [step, hActive]
              exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
          | reconnect activeAttempt =>
              by_cases hMatch : activeAttempt = attempt
              · have hNext : (step s (.reconnectResult attempt success)).1.batchHistory =
                    s.batchHistory := by simp [step, hActive, hMatch]
                exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
              · have hNext : (step s (.reconnectResult attempt success)).1.batchHistory =
                    s.batchHistory := by simp [step, hActive, hMatch]
                exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | automaticReconnectAvailability attempt success =>
      have hNext : (step s (.automaticReconnectAvailability attempt success)).1.batchHistory =
          s.batchHistory := by simp [step]
      exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | discard id =>
      cases hActive : s.active with
      | none =>
          cases hItem : s.items id with
          | none =>
              have hNext : (step s (.discard id)).1.batchHistory = s.batchHistory := by
                simp [step, hActive, hItem]
              exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
          | some item =>
              by_cases hPending : item.status == .pending <;>
                have hNext : (step s (.discard id)).1.batchHistory = s.batchHistory := by
                  simp [step, hActive, hItem, hPending]
              all_goals exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              cases hItem : s.items id with
              | none =>
                  have hNext : (step s (.discard id)).1.batchHistory = s.batchHistory := by
                    simp [step, hActive, hItem]
                  exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
              | some item =>
                  by_cases hPending : item.status == .pending <;>
                    have hNext : (step s (.discard id)).1.batchHistory = s.batchHistory := by
                      simp [step, hActive, hItem, hPending]
                  all_goals exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
          | send activeAttempt selection started =>
              by_cases hSelected : id ∈ selection.ids
              · have hNext : (step s (.discard id)).1.batchHistory = s.batchHistory := by
                  simp [step, hActive, hSelected]
                exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
              · cases hItem : s.items id with
                | none =>
                    have hNext : (step s (.discard id)).1.batchHistory = s.batchHistory := by
                      simp [step, hActive, hSelected, hItem]
                    exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
                | some item =>
                    by_cases hPending : item.status == .pending <;>
                      have hNext : (step s (.discard id)).1.batchHistory = s.batchHistory := by
                        simp [step, hActive, hSelected, hItem, hPending]
                    all_goals exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | tick time =>
      have hNext : (step s (.tick time)).1.batchHistory = s.batchHistory := by simp [step]
      exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | shutdown =>
      have hNext : (step s .shutdown).1.batchHistory = s.batchHistory := by simp [step]
      exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext

/-- 任意の core event は attempt allocator invariant を保つ。 -/
theorem coreBatchAttemptInvariant_preserved
    (s : State) (event : Event)
    (hInvariant : CoreBatchAttemptInvariant s) :
    CoreBatchAttemptInvariant (step s event).1 := by
  cases event with
  | operation op =>
      cases op with
      | reconnect =>
          by_cases hCanStart : !s.stopped && s.active.isNone
          · rcases hInvariant with ⟨hBelow, _hActive⟩
            have hNext :
                (step s (.operation .reconnect)).1 =
                  { s with
                    activeMetadata := some (.reconnect s.nextAttempt)
                    nextAttempt := s.nextAttempt + 1 } := by
              simp [step, hCanStart]
            rw [hNext]
            simp only [CoreBatchAttemptInvariant]
            exact ⟨
              attemptLedgerBelow_mono s s.nextAttempt (s.nextAttempt + 1)
                hBelow (Nat.le_succ _),
              Nat.lt_succ_self _⟩
          · simpa [step, hCanStart] using hInvariant
      | recoveryContinue =>
          rcases stepRecoveryConfirmPreservesCoreAttemptView s none with
            ⟨hActive, hNext, hHistory, hLast, hCompleted⟩
          exact coreBatchAttemptInvariant_ofAttemptViewEq s
            (step s (.operation .recoveryContinue)).1 hInvariant
            (by simpa [step] using hHistory)
            hLast hCompleted hNext hActive
  | recoveryConfirm expectedAttemptId =>
      rcases stepRecoveryConfirmPreservesCoreAttemptView s expectedAttemptId with
        ⟨hActive, hNext, hHistory, hLast, hCompleted⟩
      exact coreBatchAttemptInvariant_ofAttemptViewEq s
        (step s (.recoveryConfirm expectedAttemptId)).1 hInvariant
        (by simpa [step] using hHistory)
        hLast hCompleted hNext hActive
  | sendStarted attempt =>
      cases hActive : s.active with
      | none =>
          simpa [step, hActive] using hInvariant
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              simpa [step, hActive] using hInvariant
          | send activeAttempt selection started =>
              cases started with
              | true =>
                  by_cases hMatch : activeAttempt = attempt
                  · simpa [step, hActive, hMatch] using hInvariant
                  · simpa [step, hActive, hMatch] using hInvariant
              | false =>
                  by_cases hMatch : activeAttempt = attempt
                  · subst attempt
                    rcases hInvariant with ⟨_counterBelow, hActiveInvariant⟩
                    rw [hActive] at hActiveInvariant
                    rcases hActiveInvariant with
                      ⟨hAllocated, hBelow, _scheduledBatchUnused⟩
                    have hAttemptLt : activeAttempt < s.nextAttempt := by
                      rw [← hAllocated]
                      exact Nat.lt_succ_self _
                    have hNext :
                        (step s (.sendStarted activeAttempt)).1 =
                          { recordBatchStart s selection activeAttempt with
                            activeMetadata := some (.send activeAttempt selection)
                            canonical := { (recordBatchStart s selection activeAttempt).canonical with
                              unrepresentedStarted := some activeAttempt } } := by
                      simp [step, hActive]
                    have hBatchCounter :
                        (recordBatchStart s selection activeAttempt).nextAttempt =
                          s.nextAttempt := by
                      cases hCause : selection.cause with
                      | scheduled =>
                          simp [recordBatchStart, hCause,
                            markDispatched_preserves_nextAttempt,
                            recordDispatchCausePreservesNextAttempt]
                      | restartRecovery =>
                          cases hSource : selection.sourceAttempt <;>
                            cases hRecord : s.batchHistory selection.batch <;>
                            simp [recordBatchStart, hCause, hSource, hRecord,
                              recordDispatchCausePreservesNextAttempt]
                      | operatorResend =>
                          cases hSource : selection.sourceAttempt <;>
                            cases hRecord : s.batchHistory selection.batch <;>
                            simp [recordBatchStart, hCause, hSource, hRecord,
                              recordDispatchCausePreservesNextAttempt]
                    rw [hNext]
                    simp only [CoreBatchAttemptInvariant]
                    rw [hBatchCounter]
                    have hBelowAfterStart :=
                      attemptLedgerBelow_recordBatchStart s selection activeAttempt
                        s.nextAttempt hBelow hAttemptLt
                    refine ⟨hBelowAfterStart, ?_⟩
                    simpa [State.active] using hAttemptLt
                  · simpa [step, hActive, hMatch] using hInvariant
  | reconnectResult attempt success =>
      cases hActive : s.active with
      | none =>
          simpa [step, hActive] using hInvariant
      | some active =>
          cases active with
          | send activeAttempt selection started =>
              simpa [step, hActive] using hInvariant
          | reconnect activeAttempt =>
              by_cases hMatch : activeAttempt = attempt
              · rcases hInvariant with ⟨hBelow, _hActiveInvariant⟩
                have hNext :
                    (step s (.reconnectResult attempt success)).1 =
                      { s with activeMetadata := none, canonical :=
                        ConductorTransitionContract.updateAgentAvailability s.canonical (some success) } := by
                  simp [step, hActive, hMatch]
                rw [hNext]
                simp only [CoreBatchAttemptInvariant]
                exact ⟨by simpa [AttemptLedgerBelow] using hBelow, trivial⟩
              · simpa [step, hActive, hMatch] using hInvariant
  | automaticReconnectAvailability attempt success =>
      refine coreBatchAttemptInvariant_ofAttemptViewEq
        s (step s (.automaticReconnectAvailability attempt success)).1
        hInvariant ?_ ?_ ?_ ?_ ?_
      all_goals simp [step]
  | discard id =>
      cases hActive : s.active with
      | none =>
          cases hItem : s.items id with
          | none =>
              refine coreBatchAttemptInvariant_ofAttemptViewEq
                s (step s (.discard id)).1 hInvariant ?_ ?_ ?_ ?_ ?_
              all_goals simp [step, hActive, hItem]
          | some item =>
              by_cases hPending : item.status == .pending <;>
                (refine coreBatchAttemptInvariant_ofAttemptViewEq
                  s (step s (.discard id)).1 hInvariant ?_ ?_ ?_ ?_ ?_ <;>
                  simp [step, hActive, hItem, hPending])
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              cases hItem : s.items id with
              | none =>
                  refine coreBatchAttemptInvariant_ofAttemptViewEq
                    s (step s (.discard id)).1 hInvariant ?_ ?_ ?_ ?_ ?_
                  all_goals simp [step, hActive, hItem]
              | some item =>
                  by_cases hPending : item.status == .pending <;>
                    (refine coreBatchAttemptInvariant_ofAttemptViewEq
                      s (step s (.discard id)).1 hInvariant ?_ ?_ ?_ ?_ ?_ <;>
                      simp [step, hActive, hItem, hPending])
          | send activeAttempt selection started =>
              by_cases hSelected : id ∈ selection.ids
              · refine coreBatchAttemptInvariant_ofAttemptViewEq
                  s (step s (.discard id)).1 hInvariant ?_ ?_ ?_ ?_ ?_
                all_goals simp [step, hActive, hSelected]
              · cases hItem : s.items id with
                | none =>
                    refine coreBatchAttemptInvariant_ofAttemptViewEq
                      s (step s (.discard id)).1 hInvariant ?_ ?_ ?_ ?_ ?_
                    all_goals simp [step, hActive, hSelected, hItem]
                | some item =>
                    by_cases hPending : item.status == .pending <;>
                      (refine coreBatchAttemptInvariant_ofAttemptViewEq
                        s (step s (.discard id)).1 hInvariant ?_ ?_ ?_ ?_ ?_ <;>
                        simp [step, hActive, hSelected, hItem, hPending])
  | tick time =>
      simpa [step, CoreBatchAttemptInvariant, AttemptLedgerBelow] using hInvariant
  | shutdown =>
      simpa [step, CoreBatchAttemptInvariant, AttemptLedgerBelow] using hInvariant

/-- core の有限実行全体で allocator invariant を保つ。 -/
theorem coreBatchAttemptInvariant_alongRun
    (s t : State) (trace : List (Event × List CoreObservation))
    (hRun : CoreRun transition s trace t)
    (hInvariant : CoreBatchAttemptInvariant s) :
    CoreBatchAttemptInvariant t := by
  induction hRun with
  | nil => exact hInvariant
  | @cons s middle t event obs rest hStep hRest ih =>
      simp only [transition] at hStep
      rcases hStep with ⟨rfl, _hObs⟩
      exact ih (coreBatchAttemptInvariant_preserved s event hInvariant)

/-- 初期 state からの有限実行全体で record 内 attempt 一意性を保つ。 -/
theorem coreBatchHistoryInvariant_alongRun
    (s t : State) (trace : List (Event × List CoreObservation))
    (hRun : CoreRun transition s trace t)
    (hAttempt : CoreBatchAttemptInvariant s)
    (hHistory : CoreBatchHistoryInvariant s) :
    CoreBatchHistoryInvariant t := by
  induction hRun with
  | nil => exact hHistory
  | @cons s middle t event obs rest hStep hRest ih =>
      simp only [transition] at hStep
      rcases hStep with ⟨rfl, _hObs⟩
      exact ih
        (coreBatchAttemptInvariant_preserved s event hAttempt)
        (coreBatchHistoryInvariant_preserved s event hHistory hAttempt)

/-- 初期 core state の batch attempt ledger は空で、counter invariant を満たす。 -/
theorem initialState_coreBatchAttemptInvariant :
    CoreBatchAttemptInvariant initialState := by
  simp [CoreBatchAttemptInvariant, AttemptLedgerBelow, initialState]

/-- 初期 batch history は record 内 attempt ID が一意である。 -/
theorem initialState_coreBatchHistoryInvariant :
    CoreBatchHistoryInvariant initialState := by
  simp [CoreBatchHistoryInvariant, Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique,
    initialState]

/--
counter invariant があれば、未開始 send lease の attempt は batch history・item の
lastAttempt・completed のどれとも衝突しない。Flow 対応定理の freshness premise を
allocator state から導く局所補題である。
-/
theorem activeSendLeaseAttemptFresh
    (s : State) (attempt : AttemptId) (selection : Selection)
    (hInvariant : CoreBatchAttemptInvariant s)
    (hLease : s.active = some (.send attempt selection false)) :
    Ensemble.Flow.BatchAttemptFreshInFlowState
        (projectBatchLedgerState s) attempt ∧
      ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded s.batchHistory attempt := by
  rcases hInvariant with ⟨_counterBelow, hActive⟩
  rw [hLease] at hActive
  rcases hActive with ⟨_allocatedAtCounter, hBelow, _scheduledBatchUnused⟩
  rcases hBelow with ⟨historyBelow, lastBelow, completedBelow⟩
  constructor
  · constructor
    · intro hCompleted
      exact (Nat.lt_irrefl attempt)
        (completedBelow attempt hCompleted)
    · intro id hLast
      exact (Nat.lt_irrefl attempt)
        (lastBelow id attempt hLast)
  · intro hRecorded
    obtain ⟨batch, record, entry, hRecord, hEntry, hAttempt⟩ := hRecorded
    have hLess := historyBelow batch record hRecord entry hEntry
    rw [hAttempt] at hLess
    exact (Nat.lt_irrefl attempt) hLess

/-- finite prefix に、対象 send lease の matching sendStarted が含まれない。 -/
def NoMatchingSendStarted
    (trace : List (Event × List CoreObservation)) (attempt : AttemptId) : Prop :=
  ∀ entry, entry ∈ trace → entry.1 ≠ .sendStarted attempt

/--
未開始 send lease の間、matching sendStarted 以外の event は batch attempt ledger と
allocator invariant を変えない。schedule / reconnect は active lease により受理されず、
sendResult は未開始 phase では作用しない。
-/
theorem coreAttemptView_preservedBeforeSendStarted
    (s : State) (event : Event) (attempt : AttemptId) (selection : Selection)
    (hLease : s.active = some (.send attempt selection false))
    (hNoStart : event ≠ .sendStarted attempt) :
    (step s event).1.batchHistory = s.batchHistory ∧
      (step s event).1.lastAttempt = s.lastAttempt ∧
      (step s event).1.completed = s.completed ∧
      (step s event).1.nextAttempt = s.nextAttempt ∧
      (step s event).1.active = s.active := by
  cases event with
  | operation op =>
      cases op with
      | reconnect =>
          simp [step, hLease]
      | recoveryContinue =>
          simp [step, stepRecoveryConfirm, hLease]
  | recoveryConfirm expectedAttemptId =>
      simp [step, stepRecoveryConfirm, hLease]
  | sendStarted startedAttempt =>
      by_cases hMatch : startedAttempt = attempt
      · subst startedAttempt
        exact False.elim (hNoStart rfl)
      · have hNe : attempt ≠ startedAttempt := Ne.symm hMatch
        simp [step, hLease, hNe]
  | reconnectResult reconnectAttempt success =>
      simp [step, hLease]
  | automaticReconnectAvailability callbackAttempt success =>
      simp [step, hLease]
  | discard id =>
      simp only [step, hLease]
      split
      · cases hItem : s.items id with
        | none => simp [hLease]
        | some item =>
            by_cases hPending : item.status == .pending
            · simp [hPending, hLease]
            · simp [hPending, hLease]
      · simp [hLease]
  | tick time =>
      simp [step]
  | shutdown =>
      simp [step]

/-- 未開始 lease の間、選択済みの既存 item は matching start 前に置き換わらない。 -/
theorem selectedItemPreservedBeforeSendStarted
    (s : State) (event : Event) (attempt : AttemptId) (selection : Selection)
    (id : EventId)
    (hLease : s.active = some (.send attempt selection false))
    (hNoStart : event ≠ .sendStarted attempt)
    (hMember : id ∈ selection.ids)
    (_hPresent : s.items id ≠ none) :
    (step s event).1.items id = s.items id := by
  cases event with
  | operation op =>
      cases op <;> simp [step, stepRecoveryConfirm, hLease]
  | recoveryConfirm expectedAttemptId =>
      simp [step, stepRecoveryConfirm, hLease]
  | sendStarted startedAttempt =>
      by_cases hMatch : startedAttempt = attempt
      · subst startedAttempt
        exact False.elim (hNoStart rfl)
      · have hNe : attempt ≠ startedAttempt := Ne.symm hMatch
        simp [step, hLease, hNe]
  | reconnectResult reconnectAttempt success =>
      simp [step, hLease]
  | automaticReconnectAvailability callbackAttempt success =>
      simp [step]
  | discard discardedId =>
      by_cases hDiscardMember : discardedId ∈ selection.ids
      · simp [step, hLease, hDiscardMember]
      · have hDifferent : id ≠ discardedId := by
          intro hEqual
          subst discardedId
          exact hDiscardMember hMember
        cases hItem : s.items discardedId with
        | none =>
            simp [step, hLease, hDiscardMember, hItem]
        | some item =>
            by_cases hPending : item.status == .pending <;>
              simp [step, hLease, hDiscardMember, hItem, hPending, hDifferent]
  | tick time =>
      simp [step]
  | shutdown =>
      simp [step]

/--
matching sendStarted 前の有限 prefix は、未開始 lease の選択 item と batch attempt view を
保つ。イベント種は制限せず、選択項目の item が存在する条件だけを置く。
-/
theorem unstartedLeasePrefixPreservesSelectedItemAndAttemptView
    (s t : State) (trace : List (Event × List CoreObservation))
    (attempt : AttemptId) (selection : Selection) (id : EventId)
    (hRun : CoreRun transition s trace t)
    (hLease : s.active = some (.send attempt selection false))
    (hNoStart : NoMatchingSendStarted trace attempt)
    (hMember : id ∈ selection.ids)
    (hPresent : s.items id ≠ none) :
    t.items id = s.items id ∧
      t.batchHistory = s.batchHistory ∧
      t.lastAttempt = s.lastAttempt ∧
      t.completed = s.completed ∧
      t.nextAttempt = s.nextAttempt ∧
      t.active = s.active := by
  induction hRun generalizing attempt selection id with
  | nil =>
      simp
  | @cons s middle t event obs rest hStep hRest ih =>
      simp only [transition] at hStep
      rcases hStep with ⟨rfl, _hObs⟩
      have hNoHead : event ≠ .sendStarted attempt := by
        apply hNoStart (event, obs)
        simp
      have hNoTail : NoMatchingSendStarted rest attempt := by
        intro entry hEntry
        exact hNoStart entry (List.mem_cons_of_mem _ hEntry)
      have hView := coreAttemptView_preservedBeforeSendStarted
        s event attempt selection hLease hNoHead
      have hItem := selectedItemPreservedBeforeSendStarted
        s event attempt selection id hLease hNoHead hMember hPresent
      have hTail :=
        ih attempt selection id (hView.2.2.2.2.trans hLease) hNoTail hMember
          (by rw [hItem]; exact hPresent)
      exact ⟨hTail.1.trans hItem, hTail.2.1.trans hView.1,
        hTail.2.2.1.trans hView.2.1,
        hTail.2.2.2.1.trans hView.2.2.1,
        hTail.2.2.2.2.1.trans hView.2.2.2.1,
        hTail.2.2.2.2.2.trans hView.2.2.2.2⟩

/-- 関連 field が同じなら allocator invariant も同じ state から移せる。 -/
theorem coreBatchAttemptInvariant_preservedBeforeSendStarted
    (s : State) (event : Event) (attempt : AttemptId) (selection : Selection)
    (hInvariant : CoreBatchAttemptInvariant s)
    (hLease : s.active = some (.send attempt selection false))
    (hNoStart : event ≠ .sendStarted attempt) :
    CoreBatchAttemptInvariant (step s event).1 ∧
      (step s event).1.active = some (.send attempt selection false) := by
  have hView := coreAttemptView_preservedBeforeSendStarted
    s event attempt selection hLease hNoStart
  rcases hView with ⟨hHistory, hLast, hCompleted, hNext, hActive⟩
  constructor
  · simpa [CoreBatchAttemptInvariant, AttemptLedgerBelow,
      hHistory, hLast, hCompleted, hNext, hActive] using hInvariant
  · exact hActive.trans hLease

/--
schedule 後から matching sendStarted 前までの任意の有限 prefix で、lease attempt は
batch history・lastAttempt・completed と衝突しない。hold、discard、reconnect、
tick、shutdown を prefix から除外しない。
-/
theorem coreBatchAttemptInvariant_alongUnstartedPrefix
    (s t : State) (trace : List (Event × List CoreObservation))
    (attempt : AttemptId) (selection : Selection)
    (hrun : CoreRun transition s trace t)
    (hInvariant : CoreBatchAttemptInvariant s)
    (hLease : s.active = some (.send attempt selection false))
    (hNoStart : NoMatchingSendStarted trace attempt) :
    CoreBatchAttemptInvariant t ∧
      t.active = some (.send attempt selection false) := by
  induction hrun with
  | nil =>
      exact ⟨hInvariant, hLease⟩
  | @cons s middle t event obs rest hStep hRest ih =>
      have hNoHead : event ≠ .sendStarted attempt :=
        hNoStart (event, obs) (by simp)
      simp only [transition] at hStep
      rcases hStep with ⟨rfl, _⟩
      obtain ⟨hMiddleInvariant, hMiddleLease⟩ :=
        coreBatchAttemptInvariant_preservedBeforeSendStarted
          s event attempt selection hInvariant hLease hNoHead
      have hNoTail : NoMatchingSendStarted rest attempt := by
        intro entry entryInRest
        exact hNoStart entry (List.mem_cons_of_mem _ entryInRest)
      exact ih hMiddleInvariant hMiddleLease hNoTail

/-- 旧 reducer の有限 run では旧 send lease が残る。正規 result の性質ではない。 -/
theorem activeSendLeasePreservedAlongRun
    (s t : State) (trace : List (Event × List CoreObservation))
    (attempt : AttemptId) (selection : Selection)
    (hrun : CoreRun transition s trace t)
    (hLease : OwnsSendLease s attempt selection) :
    OwnsSendLease t attempt selection := by
  induction hrun generalizing attempt selection with
  | nil => exact hLease
  | @cons s middle t event obs rest hstep hrest ih =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, _⟩
      rcases hLease with ⟨started, hLease⟩
      exact ih attempt selection (activeSendLeasePreserved s event attempt selection started hLease)

/-- 初期 state から有限遷移で到達できる state。 -/
def CoreReachable (initial : State → Prop) (step : CoreTransition) (s : State) : Prop :=
  ∃ start trace, initial start ∧ CoreRun step start trace s

/-- reachable state からの有限 run の終端も reachable である。 -/
theorem coreReachable_alongRun
    (initial : State → Prop) (s t : State)
    (trace : List (Event × List CoreObservation))
    (hReachable : CoreReachable initial transition s)
    (hRun : CoreRun transition s trace t) :
    CoreReachable initial transition t := by
  rcases hReachable with ⟨start, previous, hInitial, hPrefix⟩
  exact ⟨start, previous ++ trace, hInitial,
    coreRun_append hPrefix hRun⟩

/-- 初期 core state から到達できる全 state で attempt allocator invariant が成り立つ。 -/
theorem coreBatchAttemptInvariant_reachable
    (s : State)
    (hReachable : CoreReachable (fun state => state = initialState) transition s) :
    CoreBatchAttemptInvariant s := by
  rcases hReachable with ⟨start, trace, rfl, hRun⟩
  exact coreBatchAttemptInvariant_alongRun initialState s trace hRun
    initialState_coreBatchAttemptInvariant

/-- 初期 core state から到達できる全 batch history で各 record の attempt ID が一意である。 -/
theorem coreBatchHistoryInvariant_reachable
    (s : State)
    (hReachable : CoreReachable (fun state => state = initialState) transition s) :
    CoreBatchHistoryInvariant s := by
  rcases hReachable with ⟨start, trace, rfl, hRun⟩
  exact coreBatchHistoryInvariant_alongRun initialState s trace hRun
    initialState_coreBatchAttemptInvariant initialState_coreBatchHistoryInvariant

/-- restart recovery の eligibility 条件は直近 unknown source を要求する。 -/
theorem batchSourceEligible_restartRecovery_unknown
    (record : Ensemble.Vocabulary.BatchRecord) (source : AttemptId)
    (hEligible : batchSourceEligible .restartRecovery record source = true) :
    Ensemble.Flow.LastUnknownBatchAttemptNotOperatorResend record source := by
  unfold batchSourceEligible Ensemble.Shared.BatchLedger.sourceEligible at hEligible
  cases hLast : record.attempts.getLast? with
  | none =>
      simp [hLast] at hEligible
  | some entry =>
      rcases List.getLast?_eq_some_iff.mp hLast with ⟨prior, hAttempts⟩
      rcases entry with ⟨entryAttempt, origin, result⟩
      cases origin with
      | initialSend =>
          cases result with
          | none => simp [hLast] at hEligible
          | some result =>
              cases result with
              | completed => simp [hLast] at hEligible
              | failed => simp [hLast] at hEligible
              | unknown =>
                  have hAttempt : entryAttempt = source := by
                    simpa [hLast] using hEligible
                  refine ⟨prior, .initialSend, by decide, ?_⟩
                  simpa [hAttempt] using hAttempts
      | processRestartRecovery =>
          cases result with
          | none => simp [hLast] at hEligible
          | some result =>
              cases result with
              | completed => simp [hLast] at hEligible
              | failed => simp [hLast] at hEligible
              | unknown =>
                  have hAttempt : entryAttempt = source := by
                    simpa [hLast] using hEligible
                  refine ⟨prior, .processRestartRecovery, by decide, ?_⟩
                  simpa [hAttempt] using hAttempts
      | operatorResend =>
          cases result with
          | none => simp [hLast] at hEligible
          | some result =>
              cases result with
              | completed => simp [hLast] at hEligible
              | failed => simp [hLast] at hEligible
              | unknown => simp [hLast] at hEligible

/-- 共有台帳の局所定理を旧名から参照する。 -/
theorem batchSourceEligible_operatorResend_sourceAllowed
    (record : Ensemble.Vocabulary.BatchRecord) (source : AttemptId)
    (hEligible : batchSourceEligible .operatorResend record source = true) :
    Ensemble.Shared.BatchLedger.LastUnknownBatchAttempt record source ∨
      Ensemble.Shared.BatchLedger.LastFailedOperatorResendBatchAttempt record source :=
  Ensemble.Shared.BatchLedger.batchSourceEligible_operatorResend_sourceAllowed record source hEligible

/-- core trace の観測列に指定 observation が含まれる。 -/
def CoreObserved (trace : List (Event × List CoreObservation))
    (observation : CoreObservation) : Prop :=
  ∃ entry, entry ∈ trace ∧ observation ∈ entry.2

/-- core trace に対象 ID の dispatch 観測がある。 -/
def CoreDispatched (trace : List (Event × List CoreObservation))
    (id : EventId) : Prop :=
  ∃ attempt, CoreObserved trace (.flow (.dispatched id attempt))

/-- 未開始 lease 中、matching sendStarted より前に選択 member の dispatch/discard 観測は出ない。 -/
theorem unstartedLeaseNoSelectedDispatchOrDiscard_observations
    (s : State) (event : Event) (attempt : AttemptId) (selection : Selection)
    (id : EventId)
    (hLease : s.active = some (.send attempt selection false))
    (hNoStart : event ≠ .sendStarted attempt)
    (hMember : id ∈ selection.ids) :
    (∀ sentAttempt,
      .flow (.dispatched id sentAttempt) ∉ observations (step s event).2) ∧
      .flow (.discarded id) ∉ observations (step s event).2 := by
  cases event with
  | operation op =>
      cases op with
      | reconnect => simp [step, observations, hLease]
      | recoveryContinue => simp [step, stepRecoveryConfirm, observations, hLease]
  | recoveryConfirm expectedAttemptId =>
      simp [step, stepRecoveryConfirm, observations, hLease]
  | sendStarted startedAttempt =>
      by_cases hMatch : startedAttempt = attempt
      · subst startedAttempt
        exact False.elim (hNoStart rfl)
      · have hNe : attempt ≠ startedAttempt := Ne.symm hMatch
        simp [step, observations, hLease, hNe]
  | reconnectResult reconnectAttempt success =>
      simp [step, observations, hLease]
  | automaticReconnectAvailability callbackAttempt success =>
      simp [step, observations]
  | discard discardedId =>
      by_cases hSame : discardedId = id
      · subst discardedId
        simp [step, observations, hLease, hMember]
      · by_cases hSelected : discardedId ∈ selection.ids
        · simp [step, observations, hLease, hSelected]
        · have hDifferent : id ≠ discardedId := Ne.symm hSame
          cases hItem : s.items discardedId with
          | none =>
              simp [step, observations, hLease, hSelected, hItem]
          | some item =>
              by_cases hPending : item.status == .pending <;>
                simp [step, observations, hLease, hSelected, hItem, hPending, hDifferent]
  | tick time =>
      simp [step, observations]
  | shutdown =>
      simp [step, observations]

/-- matching sendStarted 前の有限 prefix では selected ID の dispatch/discard 観測がない。 -/
theorem unstartedLeasePrefixHasNoSelectedDispatchOrDiscard
    (s t : State) (trace : List (Event × List CoreObservation))
    (attempt : AttemptId) (selection : Selection)
    (hRun : CoreRun transition s trace t)
    (hInvariant : CoreBatchAttemptInvariant s)
    (hLease : s.active = some (.send attempt selection false))
    (hNoStart : NoMatchingSendStarted trace attempt) :
    ∀ id, id ∈ selection.ids →
      ¬ CoreDispatched trace id ∧
        ¬ CoreObserved trace (.flow (.discarded id)) := by
  induction hRun generalizing attempt selection with
  | nil =>
      simp [CoreDispatched, CoreObserved]
  | @cons s middle t event obs rest hStep hRest ih =>
      simp only [transition] at hStep
      rcases hStep with ⟨rfl, hObs⟩
      have hNoHead : event ≠ .sendStarted attempt := by
        apply hNoStart (event, obs)
        simp
      have hNoTail : NoMatchingSendStarted rest attempt := by
        intro entry hEntry
        exact hNoStart entry (List.mem_cons_of_mem _ hEntry)
      obtain ⟨hMiddleInvariant, hMiddleLease⟩ :=
        coreBatchAttemptInvariant_preservedBeforeSendStarted
          s event attempt selection hInvariant hLease hNoHead
      have hTail :=
        ih attempt selection hMiddleInvariant hMiddleLease hNoTail
      intro id hMember
      have hHeadObservations :=
        unstartedLeaseNoSelectedDispatchOrDiscard_observations
          s event attempt selection id hLease hNoHead hMember
      constructor
      · intro hDispatched
        obtain ⟨sentAttempt, hObserved⟩ := hDispatched
        rcases hObserved with ⟨entry, hEntry, hObservation⟩
        simp only [List.mem_cons] at hEntry
        rcases hEntry with hHead | hRest
        · subst entry
          have hAtStep :
              .flow (.dispatched id sentAttempt) ∈
                observations (step s event).2 := by
            simpa [hObs] using hObservation
          exact hHeadObservations.1 sentAttempt hAtStep
        · exact (hTail id hMember).1
            ⟨sentAttempt, ⟨entry, hRest, hObservation⟩⟩
      · intro hDiscarded
        rcases hDiscarded with ⟨entry, hEntry, hObservation⟩
        simp only [List.mem_cons] at hEntry
        rcases hEntry with hHead | hRest
        · subst entry
          have hAtStep :
              .flow (.discarded id) ∈ observations (step s event).2 := by
            simpa [hObs] using hObservation
          exact hHeadObservations.2 hAtStep
        · exact (hTail id hMember).2
            ⟨entry, hRest, hObservation⟩

/-- projected state で、指定 kind の項目が pending である。 -/
def CorePending (s : State) (id : EventId) (kind : ItemKind) : Prop :=
  s.items id = some ⟨kind, .pending⟩

/-- ある ID を discard しても、別 ID の item lookup は変わらない。 -/
theorem discardPreservesOtherLookup
    (s : State) (id discardedId : EventId) (hDifferent : id ≠ discardedId) :
    (step s (.discard discardedId)).1.items id = s.items id := by
  cases hActive : s.active with
  | none =>
      cases hItem : s.items discardedId with
      | none =>
          simp [step, hActive, hItem]
      | some item =>
          by_cases hPending : item.status == .pending
          · simp [step, hActive, hItem, hPending, hDifferent]
          · simp [step, hActive, hItem, hPending]
  | some active =>
      cases active with
      | reconnect attempt =>
          cases hItem : s.items discardedId with
          | none =>
              simp [step, hActive, hItem]
          | some item =>
              by_cases hPending : item.status == .pending
              · simp [step, hActive, hItem, hPending, hDifferent]
              · simp [step, hActive, hItem, hPending]
      | send attempt selection started =>
          by_cases hSelected : discardedId ∈ selection.ids
          · simp [step, hActive, hSelected]
          · cases hItem : s.items discardedId with
              | none =>
                  simp [step, hActive, hSelected, hItem]
              | some item =>
                  by_cases hPending : item.status == .pending
                  · simp [step, hActive, hSelected, hItem, hPending, hDifferent]
                  · simp [step, hActive, hSelected, hItem, hPending]

/-- pending item の lookup が変わる一段遷移は、dispatch または discard を観測する。 -/
theorem pendingChangeHasObservation
    (s : State) (event : Event) (id : EventId) (kind : ItemKind)
    (hPending : CorePending s id kind)
    (hChanged : (step s event).1.items id ≠ s.items id) :
    (∃ attempt,
      .flow (.dispatched id attempt) ∈ observations (step s event).2) ∨
      .flow (.discarded id) ∈ observations (step s event).2 := by
  cases event with
  | operation op =>
      cases op with
      | reconnect =>
          by_cases hCanStart : !s.stopped && s.active.isNone
          · have hSame : (step s (.operation .reconnect)).1.items id = s.items id := by
              simp [step, hCanStart]
            exact (hChanged hSame).elim
          · have hSame : (step s (.operation .reconnect)).1.items id = s.items id := by
              simp [step, hCanStart]
            exact (hChanged hSame).elim
      | recoveryContinue =>
          have hSame :
              (step s (.operation .recoveryContinue)).1.items id = s.items id := by
            simpa [step] using
              congrFun
                (stepRecoveryConfirmPreservesItemsAndHasNoEffects s none).1 id
          exact (hChanged hSame).elim
  | recoveryConfirm expectedAttemptId =>
      have hSame :
          (step s (.recoveryConfirm expectedAttemptId)).1.items id = s.items id := by
        simpa [step] using
          congrFun
            (stepRecoveryConfirmPreservesItemsAndHasNoEffects s expectedAttemptId).1 id
      exact (hChanged hSame).elim
  | sendStarted attempt =>
      cases hActive : s.active with
      | none =>
          simp [step, hActive] at hChanged
      | some active =>
          cases active with
          | send activeAttempt selection started =>
              cases started with
              | true =>
                  simp [step, hActive] at hChanged
              | false =>
                  by_cases hMatch : activeAttempt = attempt
                  · subst attempt
                    cases hCause : selection.cause with
                    | scheduled =>
                        have hBatchChanged :
                            (markDispatched s selection.ids activeAttempt).items id ≠
                              s.items id := by
                          simpa [step, hActive, hCause, recordBatchStart,
                            recordDispatchCausePreservesItems] using hChanged
                        have hListed :
                            id ∈ selection.ids :=
                          markDispatchedChangedIsListed
                            s selection.ids activeAttempt id hBatchChanged
                        left
                        refine ⟨activeAttempt, ?_⟩
                        have hStepObs :
                            observations (step s (.sendStarted activeAttempt)).2 =
                              observations
                                (dispatchStartedEffects s selection activeAttempt) := by
                          simp [step, hActive]
                        rw [hStepObs]
                        change .flow (.dispatched id activeAttempt) ∈
                          observations
                            ((dispatchStartedObservations s selection activeAttempt).map
                              Effect.observation)
                        rw [observations_observationMap]
                        have hObservation :
                            .flow (.dispatched id activeAttempt) ∈
                              dispatchStartedObservations s selection activeAttempt := by
                          apply List.mem_cons_of_mem
                          exact List.mem_map.mpr ⟨id, hListed, rfl⟩
                        exact hObservation
                    | restartRecovery =>
                        have hSame :
                            (step s (.sendStarted activeAttempt)).1.items id = s.items id := by
                          cases hSource : selection.sourceAttempt <;>
                            cases hRecord : s.batchHistory selection.batch <;>
                            simp [step, hActive, hCause, recordBatchStart,
                                recordDispatchCausePreservesItems, hSource, hRecord]
                        exact (hChanged hSame).elim
                    | operatorResend =>
                        have hSame :
                            (step s (.sendStarted activeAttempt)).1.items id = s.items id := by
                          cases hSource : selection.sourceAttempt <;>
                            cases hRecord : s.batchHistory selection.batch <;>
                            simp [step, hActive, hCause, recordBatchStart,
                                recordDispatchCausePreservesItems, hSource, hRecord]
                        exact (hChanged hSame).elim
                  · simp [step, hActive, hMatch] at hChanged
          | reconnect activeAttempt =>
              simp [step, hActive] at hChanged
  | reconnectResult attempt success =>
      cases hActive : s.active with
      | none =>
          have hSame :
              (step s (.reconnectResult attempt success)).1.items id = s.items id := by
            simp [step, hActive]
          exact (hChanged hSame).elim
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              by_cases hMatch : activeAttempt = attempt
              · have hSame :
                    (step s (.reconnectResult attempt success)).1.items id = s.items id := by
                  simp [step, hActive, hMatch]
                exact (hChanged hSame).elim
              · have hSame :
                    (step s (.reconnectResult attempt success)).1.items id = s.items id := by
                  simp [step, hActive, hMatch]
                exact (hChanged hSame).elim
          | send activeAttempt selection started =>
              have hSame :
                  (step s (.reconnectResult attempt success)).1.items id = s.items id := by
                simp [step, hActive]
              exact (hChanged hSame).elim
  | automaticReconnectAvailability attempt success =>
      have hSame :
          (step s (.automaticReconnectAvailability attempt success)).1.items id =
            s.items id := by simp [step]
      exact (hChanged hSame).elim
  | discard discardedId =>
      by_cases hSame : discardedId = id
      · subst discardedId
        change s.items id = some ⟨kind, .pending⟩ at hPending
        cases hActive : s.active with
        | none =>
            right
            simp [step, hActive, hPending, observations]
        | some active =>
            cases active with
            | reconnect activeAttempt =>
                right
                simp [step, hActive, hPending, observations]
            | send activeAttempt selection started =>
                by_cases hSelected : id ∈ selection.ids
                · have hSameItems :
                      (step s (.discard id)).1.items id = s.items id := by
                    simp [step, hActive, hSelected]
                  exact (hChanged hSameItems).elim
                · right
                  simp [step, hActive, hSelected, hPending, observations]
      · exact False.elim
          (hChanged
            (discardPreservesOtherLookup s id discardedId (Ne.symm hSame)))
  | tick time =>
      simp [step] at hChanged
  | shutdown =>
      simp [step] at hChanged

/-- 一段遷移で pending が変わらなければ、その lookup は元の値を保つ。 -/
theorem pendingPreservedByTransition
    (s t : State) (event : Event) (obs : List CoreObservation)
    (id : EventId) (kind : ItemKind)
    (hstep : transition s event obs t)
    (hpending : CorePending s id kind)
    (hNoDispatch : ∀ attempt, .flow (.dispatched id attempt) ∉ obs)
    (hNoDiscard : .flow (.discarded id) ∉ obs) :
    CorePending t id kind := by
  rcases hstep with ⟨rfl, hobs⟩
  by_cases hAfter : CorePending (step s event).1 id kind
  · exact hAfter
  · have hChanged : (step s event).1.items id ≠ s.items id := by
      intro hSame
      apply hAfter
      simpa [CorePending, hSame] using hpending
    have hNoDispatchStep :
        ∀ attempt, .flow (.dispatched id attempt) ∉
          observations (step s event).2 := by
      intro attempt hObserved
      apply hNoDispatch attempt
      rw [hobs]
      exact hObserved
    have hNoDiscardStep :
        .flow (.discarded id) ∉ observations (step s event).2 := by
      intro hObserved
      apply hNoDiscard
      rw [hobs]
      exact hObserved
    rcases pendingChangeHasObservation s event id kind hpending hChanged with
      hDispatched | hDiscarded
    · obtain ⟨attempt, hObserved⟩ := hDispatched
      exact False.elim (hNoDispatchStep attempt hObserved)
    · exact False.elim (hNoDiscardStep hDiscarded)

/-- 有限 core trace の観測は、先頭遷移か残りの trace のどちらかに現れる。 -/
theorem coreObservedCons
    (event : Event) (obs : List CoreObservation)
    (trace : List (Event × List CoreObservation)) (target : CoreObservation) :
    CoreObserved ((event, obs) :: trace) target ↔
      target ∈ obs ∨ CoreObserved trace target := by
  simp [CoreObserved]

/--
dispatch / discard 観測のない有限 trace では pending item が保持される。
これは任意の開始 state に成り立ち、到達可能性の不変条件を前提にしない。
-/
theorem pendingPreservedAlongRun
    (s t : State) (trace : List (Event × List CoreObservation))
    (id : EventId) (kind : ItemKind)
    (hrun : CoreRun transition s trace t)
    (hpending : CorePending s id kind)
    (hNoDispatch : ¬ CoreDispatched trace id)
    (hNoDiscard : ¬ CoreObserved trace (.flow (.discarded id))) :
    CorePending t id kind := by
  induction hrun generalizing id kind with
  | nil =>
      exact hpending
  | @cons s mid t event obs trace hstep hrest ih =>
      have hNoHeadDispatch :
          ∀ attempt, .flow (.dispatched id attempt) ∉ obs := by
        intro attempt hObserved
        apply hNoDispatch
        exact ⟨attempt, (coreObservedCons event obs trace
          (.flow (.dispatched id attempt))).2 (Or.inl hObserved)⟩
      have hNoHeadDiscard : .flow (.discarded id) ∉ obs := by
        intro hObserved
        apply hNoDiscard
        exact (coreObservedCons event obs trace
          (.flow (.discarded id))).2 (Or.inl hObserved)
      have hNoTailDispatch : ¬ CoreDispatched trace id := by
        intro hTail
        apply hNoDispatch
        obtain ⟨attempt, hObserved⟩ := hTail
        exact ⟨attempt, (coreObservedCons event obs trace
          (.flow (.dispatched id attempt))).2 (Or.inr hObserved)⟩
      have hNoTailDiscard : ¬ CoreObserved trace (.flow (.discarded id)) := by
        intro hTail
        apply hNoDiscard
        exact (coreObservedCons event obs trace
          (.flow (.discarded id))).2 (Or.inr hTail)
      have hMid : CorePending mid id kind :=
        pendingPreservedByTransition s mid event obs id kind hstep hpending
          hNoHeadDispatch hNoHeadDiscard
      exact ih id kind hMid hNoTailDispatch hNoTailDiscard

/-- core state 上の pending は Flow state 射影の pending と同値である。 -/
theorem pending_iff_projected (s : State) (id : EventId) (kind : ItemKind) :
    CorePending s id kind ↔ Ensemble.Flow.Pending (projectState s) id kind := by
  rfl

/--
core の有限 trace で、受理済み pending 項目は dispatch または明示破棄まで pending に
残る。`CoreRun` の event domain と観測は core 固有であり、Flow の共通観測は
`projectObservations` で射影する。これは選択 / sendStarted の全 trace refinement を
主張せず、core 自身の transition に対する対応する性質を述べる。
-/
def CoreNoEventLoss (initial : State → Prop) : Prop :=
  ∀ s trace t id kind,
    CoreReachable initial transition s →
    CorePending s id kind →
    CoreRun transition s trace t →
    ¬ CoreDispatched trace id →
    ¬ CoreObserved trace (.flow (.discarded id)) →
    CorePending t id kind

/-- Flow の NoEventLoss を有限 core trace 上で証明する。 -/
theorem noEventLoss (initial : State → Prop) : CoreNoEventLoss initial := by
  intro s trace t id kind _ hPending hrun hNoDispatch hNoDiscard
  exact pendingPreservedAlongRun s t trace id kind hrun hPending hNoDispatch hNoDiscard

/--
残存旧 recovery / reconnect 操作の field 独立性を検査する。旧 hold 入口は退役したため、
Flow の hold 解除や operator 専用操作はこの述語に含めない。
-/
def CoreReleaseIndependent : Prop :=
  ∀ s t obs op,
    transition s (.operation op) obs t →
    (op = .recoveryContinue ∨ op = .reconnect) →
    let before := projectState s
    let after := projectState t
    after.retry = before.retry ∧
    after.frozen = before.frozen ∧
    after.held = before.held ∧
    (op ≠ .reconnect →
      after.lease = before.lease ∧
      after.pendingReconnects = before.pendingReconnects) ∧
    (op = .recoveryContinue →
      after.reportHold = before.reportHold ∧
      after.conversationHold = before.conversationHold ∧
      after.dispatchHold = before.dispatchHold ∧
      after.available = before.available) ∧
    (op = .reconnect →
      after.reportHold = before.reportHold ∧
      after.conversationHold = before.conversationHold ∧
      after.dispatchHold = before.dispatchHold ∧
      after.attention = before.attention)

/--
core が lease を持つ間、Flow projection 上の lifecycle は ready ではない。
従って Flow の `SchedulerFair` が前提にする継続 eligibility から、未完了 lease の
`sendStarted` 応答を導くことはできない。
-/
theorem activeCoreLeaseExcludesFlowEligibility
    (s : State) (active : Active) (id : EventId)
    (hActive : s.active = some active) :
    ¬ Ensemble.Flow.Eligible (projectState s) id := by
  intro hEligible
  rcases hEligible with ⟨_, _, hReady, _, _⟩
  have hNoLease : (projectState s).lease = none := hReady.1
  cases active with
  | send attempt selection started =>
      simp [projectState, hActive] at hNoLease
  | reconnect attempt =>
      simp [projectState, hActive] at hNoLease

/-- item が全て存在すると、filterMap 後の member ID 列も元 ID 列と一致する。 -/
theorem batchMembers_map_ids_of_present
    (s : State) (ids : List EventId)
    (hPresent : ∀ id, id ∈ ids → s.items id ≠ none) :
    (ids.filterMap fun id =>
      (s.items id).map fun item =>
        (⟨id, item.kind⟩ : Ensemble.Vocabulary.BatchMember)).map (·.id) = ids := by
  induction ids with
  | nil =>
      simp
  | cons id rest ih =>
      have hHead := hPresent id (by simp)
      have hTail : ∀ candidate, candidate ∈ rest → s.items candidate ≠ none := by
        intro candidate hMember
        exact hPresent candidate (by simp [hMember])
      cases hItem : s.items id with
      | none => exact False.elim (hHead hItem)
      | some item =>
          simpa [hItem] using congrArg (List.cons id) (ih hTail)

/-- 選択 ID が全て item として残ると、Flow membership の ID 列も元 selection と一致する。 -/
theorem selectionMembers_map_ids_of_present
    (s : State) (selection : Selection)
    (hPresent : ∀ id, id ∈ selection.ids → s.items id ≠ none) :
    (selectionMembers s selection).map (·.id) = selection.ids := by
  simpa [selectionMembers] using
    batchMembers_map_ids_of_present s selection.ids hPresent

/-- 残存旧 recovery / reconnect 操作は対象外 field を保つ。 -/
theorem releaseIndependent : CoreReleaseIndependent := by
  intro s t obs op hstep hop
  cases op with
  | reconnect =>
      simp [transition, step] at hstep
      rcases hstep with ⟨rfl, _⟩
      by_cases hCanStart : !s.stopped && s.active.isNone
      · have hCond : s.stopped = false ∧ s.active = none := by
          simpa using hCanStart
        simp [projectState, hCond, State.attention, State.attentionAttemptId]
      · have hCond : ¬ (s.stopped = false ∧ s.active = none) := by
          intro h
          apply hCanStart
          simp [h]
        simp [projectState, hCond]
  | recoveryContinue =>
      simp [transition, step] at hstep
      rcases hstep with ⟨rfl, _⟩
      cases hActive : s.active with
      | none =>
          cases hAttention : s.attentionAttemptId <;>
            simp [projectState, stepRecoveryConfirm, hActive, hAttention]
      | some active =>
          simp [projectState, stepRecoveryConfirm, hActive]
/-- RecoveryPossible の境界調査に使う通常 batch 選択。 -/
def recoveryPossibleProbeSelection : Selection :=
  ⟨[7], .scheduled, 7, none⟩

/-- 人工 seed。pending item を明示し、正規 accept / commit や到達性ではない。 -/
def recoveryPossibleProbeSeed : State := { initialState with
  items := fun id => if id = 7 then some ⟨.worker, .pending⟩ else none }

/-- 明示的な人工未開始 lease。正規または旧 selection からの到達は主張しない。 -/
def recoveryPossibleProbeAfterSelection : State :=
  { recoveryPossibleProbeSeed with
    activeMetadata := some (.send 0 recoveryPossibleProbeSelection)
    canonical := { recoveryPossibleProbeSeed.canonical with unrepresentedStarted := none }
    nextAttempt := 1 }

/-- shutdown 後も未開始 lease と pending 通知が残る probe state。 -/
def recoveryPossibleProbeStoppedState : State :=
  (step recoveryPossibleProbeAfterSelection .shutdown).1

/-- probe state では通知は pending、lease は未開始のままで Flow eligible ではない。 -/
theorem recoveryPossibleProbeStoppedStateFacts :
    recoveryPossibleProbeStoppedState.stopped = true ∧
      recoveryPossibleProbeStoppedState.active =
        some (.send 0 recoveryPossibleProbeSelection false) ∧
      recoveryPossibleProbeStoppedState.items 7 =
        some ⟨.worker, .pending⟩ ∧
      ¬ Ensemble.Flow.Eligible (projectState recoveryPossibleProbeStoppedState) 7 := by
  have hAfterSelection :
      recoveryPossibleProbeAfterSelection =
        { recoveryPossibleProbeSeed with
          activeMetadata := some (.send 0 recoveryPossibleProbeSelection)
          canonical := { recoveryPossibleProbeSeed.canonical with unrepresentedStarted := none }
          nextAttempt := 1 } := by rfl
  have hStopped :
      recoveryPossibleProbeStoppedState =
        { recoveryPossibleProbeSeed with
          activeMetadata := some (.send 0 recoveryPossibleProbeSelection)
          canonical := { recoveryPossibleProbeSeed.canonical with unrepresentedStarted := none }
          nextAttempt := 1
          stopped := true } := by
    unfold recoveryPossibleProbeStoppedState
    rw [hAfterSelection]
    simp [step]
  constructor
  · rw [hStopped]
  constructor
  · rw [hStopped]
    rfl
  constructor
  · simp [hStopped, recoveryPossibleProbeSeed, initialState]
  · intro hEligible
    rcases hEligible with ⟨kind, _hPending, hReady, _hAllowed, _hWatch⟩
    have hNoLease := hReady.1
    rw [hStopped] at hNoLease
    simp [projectState, recoveryPossibleProbeSeed, initialState] at hNoLease

/-- 人工 pending seed の停止状態。Flow 射影に停止欄はない。 -/
def recoveryPossibleProbeStoppedBeforeSelection : State :=
  (step recoveryPossibleProbeSeed .shutdown).1

/--
未選択 pending item の停止状態は、Flow 射影ではなお eligible に見える。
これは RecoveryPossible の反例ではなく、Flow に停止状態・停止 event がないため、
実行可能性を射影が保存していないことを示す局所事実である。
-/
theorem recoveryPossibleProbeStoppedBeforeSelectionFacts :
    recoveryPossibleProbeStoppedBeforeSelection.stopped = true ∧
      recoveryPossibleProbeStoppedBeforeSelection.active = none ∧
      recoveryPossibleProbeStoppedBeforeSelection.items 7 =
        some ⟨.worker, .pending⟩ ∧
      Ensemble.Flow.Eligible
        (projectState recoveryPossibleProbeStoppedBeforeSelection) 7 := by
  simp [Ensemble.Flow.Eligible, Ensemble.Flow.Pending,
    Ensemble.Flow.LifecycleReady, projectState,
    recoveryPossibleProbeStoppedBeforeSelection,
    recoveryPossibleProbeSeed, step, initialState, State.attention,
    State.attentionAttemptId]

/--
人工未開始 lease から reducer が無変化の tick を無限に受け取る実行。
旧 selection からの到達や正規実行の公平性は主張しない。
-/
def selectedThenInfiniteTickRun : CoreInfiniteExecution where
  state _ := recoveryPossibleProbeAfterSelection
  event _ := .tick recoveryPossibleProbeAfterSelection.now
  observations _ := []

/-- selection 後の無限 tick trace は reducer の一段遷移に従う。 -/
theorem selectedThenInfiniteTickRun_valid :
    CoreInfiniteExecutionValid selectedThenInfiniteTickRun := by
  intro n
  simp [selectedThenInfiniteTickRun, transition, step, observations]

/-- 明示した人工 lease の tick trace では dispatch されない。 -/
theorem selectedThenInfiniteTickRun_neverDispatches :
    ∀ n, ¬ CoreFlowDispatchAt selectedThenInfiniteTickRun n 7 := by
  intro n
  simp [CoreFlowDispatchAt, selectedThenInfiniteTickRun, projectObservations]

/--
selection 後の各 state で pending item と未開始 lease が残る。
この witness は runtime が停止した場合ではなく、core の合法な無限 stutter を示す。
-/
theorem selectedThenInfiniteTickRun_keepsPendingLease (n : Nat) :
    (selectedThenInfiniteTickRun.state (n + 2)).active =
        some (.send 0 recoveryPossibleProbeSelection false) ∧
      (selectedThenInfiniteTickRun.state (n + 2)).items 7 =
        some ⟨.worker, .pending⟩ ∧
      (selectedThenInfiniteTickRun.state (n + 2)).stopped = false := by
  have hArrivalState :
      recoveryPossibleProbeSeed =
        { initialState with
          items := fun id =>
            if id = 7 then some ⟨.worker, .pending⟩ else none } := by
    simp [recoveryPossibleProbeSeed, initialState]
  have hSelectionState :
      recoveryPossibleProbeAfterSelection =
        { recoveryPossibleProbeSeed with
          activeMetadata := some (.send 0 recoveryPossibleProbeSelection)
          canonical := { recoveryPossibleProbeSeed.canonical with unrepresentedStarted := none }
          nextAttempt := 1 } := by rfl
  have hRunIndex : n + 2 = Nat.succ (Nat.succ n) := by omega
  rw [hRunIndex]
  simp only [selectedThenInfiniteTickRun]
  rw [hSelectionState, hArrivalState]
  simp [initialState, recoveryPossibleProbeSelection]

/--
shutdown は未開始 send lease を保持し、matching `sendStarted` は stopped state でも
受理されて dispatch observation を出す。これは core の遷移規則だけの性質であり、
停止後に実行層が send を開始・応答する保証ではない。
-/
theorem matchingSendStartedAfterShutdown
    (s : State) (attempt : AttemptId) (selection : Selection)
    (hLease : s.active = some (.send attempt selection false)) :
    let stopped := (step s .shutdown).1
    stopped.stopped = true ∧
      stopped.active = some (.send attempt selection false) ∧
      (step stopped (.sendStarted attempt)).1.active =
        some (.send attempt selection true) ∧
      projectObservations
        (observations (step stopped (.sendStarted attempt)).2) =
          selection.ids.map fun id => .dispatched id attempt := by
  let stopped : State := (step s .shutdown).1
  have hStopped : stopped.stopped = true := by
    simp [stopped, step]
  have hStoppedLease :
      stopped.active = some (.send attempt selection false) := by
    simp [stopped, step, hLease]
  have hStarted := matchingSendStartedCarriesSelectionTags
    stopped attempt selection hStoppedLease
  refine ⟨hStopped, hStoppedLease, ?_, hStarted.2⟩
  change (step stopped (.sendStarted attempt)).1.active =
    some (.send attempt selection true)
  unfold step
  rw [hStoppedLease]
  simp only [ite_true]
  change some (Active.send attempt selection (some attempt == some attempt)) =
    some (Active.send attempt selection true)
  have hEq : (some attempt == some attempt) = true := by
    change (attempt == attempt) = true
    exact Nat.beq_refl attempt
  exact congrArg (fun started => some (Active.send attempt selection started)) hEq

/--
自動 callback は lease / attempt との相関なしで availability を更新する。
旧 `staleAutomaticReconnectAvailabilityIsStutter` は inq-2 により保持しない。
-/
theorem automaticReconnectAvailabilityUpdatesUncorrelated
    (s : State) (attempt : AttemptId) (success : Bool) :
    step s (.automaticReconnectAvailability attempt success) =
      ({ s with canonical :=
        ConductorTransitionContract.updateAgentAvailability s.canonical (some success) }, []) := by
  rfl

/-- 旧 core に残る recovery 入力。退役した result は含まず、Flow 全体との対応ではない。 -/
def CoreRecoveryEvent : Event → Prop
  | .operation .reconnect | .operation .recoveryContinue
  | .reconnectResult _ _ | .tick _ => True
  | _ => False

/--
未開始 send lease がある状態の pending item は、Flow の回復入力に対応する core event では
lease と pending 状態を保つ。ここでは `sendStarted` や `shutdown` を回復入力に
含めない。前者は pending を dispatched にし、後者は停止状態を作る。
-/
theorem pendingUnderUnstartedLeasePreservedByRecoveryEvent
    (s t : State) (event : Event) (obs : List CoreObservation)
    (id : EventId) (sendAttempt : AttemptId)
    (selection : Selection) (kind : ItemKind)
    (hStep : transition s event obs t)
    (hRecovery : CoreRecoveryEvent event)
    (hLease : s.active = some (.send sendAttempt selection false))
    (hPending : s.items id = some ⟨kind, .pending⟩) :
    t.active = some (.send sendAttempt selection false) ∧
      t.items id = some ⟨kind, .pending⟩ := by
  simp only [transition] at hStep
  rcases hStep with ⟨rfl, _⟩
  cases event with
  | operation operation =>
      cases operation with
      | reconnect =>
          simp [step, hLease, hPending]
      | recoveryContinue =>
          simp [step, stepRecoveryConfirm, hLease, hPending]
  | recoveryConfirm expectedAttemptId =>
      simp [CoreRecoveryEvent] at hRecovery
  | sendStarted startedAttempt =>
      simp [CoreRecoveryEvent] at hRecovery
  | reconnectResult reconnectAttempt success =>
      simp [step, hLease, hPending]
  | automaticReconnectAvailability callbackAttempt success =>
      simp [CoreRecoveryEvent] at hRecovery
  | discard discardedId =>
      simp [CoreRecoveryEvent] at hRecovery
  | tick time =>
      simp [step, hLease, hPending]
  | shutdown =>
      simp [CoreRecoveryEvent] at hRecovery

/-- 有限な core 回復入力列でも、未開始 lease と pending item は維持される。 -/
theorem pendingUnderUnstartedLeasePreservedAlongRecoveryRun
    (s t : State) (trace : List (Event × List CoreObservation))
    (sendAttempt : AttemptId) (selection : Selection)
    (id : EventId) (kind : ItemKind)
    (hRun : CoreRun transition s trace t)
    (hRecovery : ∀ entry, entry ∈ trace → CoreRecoveryEvent entry.1)
    (hLease : s.active = some (.send sendAttempt selection false))
    (hPending : s.items id = some ⟨kind, .pending⟩) :
    t.active = some (.send sendAttempt selection false) ∧
      t.items id = some ⟨kind, .pending⟩ := by
  induction hRun with
  | nil =>
      exact ⟨hLease, hPending⟩
  | @cons before middle after event obs rest hStep hTail inductionHypothesis =>
      have hHeadRecovery : CoreRecoveryEvent event :=
        hRecovery (event, obs) (by simp)
      have hMiddle :=
        pendingUnderUnstartedLeasePreservedByRecoveryEvent
          before middle event obs id sendAttempt selection kind
          hStep hHeadRecovery hLease hPending
      have hTailRecovery :
          ∀ entry, entry ∈ rest → CoreRecoveryEvent entry.1 := by
        intro entry hEntry
        exact hRecovery entry (by simp [hEntry])
      exact inductionHypothesis hTailRecovery hMiddle.1 hMiddle.2

/--
現行 core では、未開始 lease がある状態の pending item は Flow 回復入力だけの有限経路で
eligible にならない。これは Flow の `RecoveryPossible` 自体の反例ではなく、停止・
未開始 lease を含むこの core 射影では recovery path を与えられないことを表す。
-/
theorem pendingUnderUnstartedLeaseCannotBecomeFlowEligible
    (s : State) (sendAttempt : AttemptId) (selection : Selection)
    (id : EventId) (kind : ItemKind)
    (hLease : s.active = some (.send sendAttempt selection false))
    (hPending : s.items id = some ⟨kind, .pending⟩) :
    ¬ ∃ trace t,
      CoreRun transition s trace t ∧
      (∀ entry, entry ∈ trace → CoreRecoveryEvent entry.1) ∧
      Ensemble.Flow.Eligible (projectState t) id := by
  rintro ⟨trace, t, hRun, hRecovery, hEligible⟩
  obtain ⟨hFinalLease, _hFinalPending⟩ :=
    pendingUnderUnstartedLeasePreservedAlongRecoveryRun
      s t trace sendAttempt selection id kind hRun hRecovery
      hLease hPending
  rcases hEligible with ⟨_, _, hReady, _, _⟩
  have hLeaseNone : (projectState t).lease = none := hReady.1
  simp [projectState, hFinalLease] at hLeaseNone

/--
人工未開始 lease の probe では、Flow 回復入力だけの
どの有限 core trace も pending item を eligible にしない。Flow `RecoveryPossible`
そのものではなく、現行 core 対応案にある未開始 lease の経路障害を具体化する。
-/
theorem recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath :
    ¬ ∃ trace t,
      CoreRun transition recoveryPossibleProbeAfterSelection trace t ∧
      (∀ entry, entry ∈ trace → CoreRecoveryEvent entry.1) ∧
      Ensemble.Flow.Eligible (projectState t) 7 := by
  have hAfterSelection :
      recoveryPossibleProbeAfterSelection =
        { recoveryPossibleProbeSeed with
          activeMetadata := some (.send 0 recoveryPossibleProbeSelection)
          canonical := { recoveryPossibleProbeSeed.canonical with unrepresentedStarted := none }
          nextAttempt := 1 } := by rfl
  have hLease :
      recoveryPossibleProbeAfterSelection.active =
        some (.send 0 recoveryPossibleProbeSelection false) := by
    rw [hAfterSelection]
    rfl
  have hPending :
      recoveryPossibleProbeAfterSelection.items 7 =
        some ⟨.worker, .pending⟩ := by
    rw [hAfterSelection]
    simp [recoveryPossibleProbeSeed, initialState]
  exact pendingUnderUnstartedLeaseCannotBecomeFlowEligible
    recoveryPossibleProbeAfterSelection 0 recoveryPossibleProbeSelection
    7 .worker hLease hPending

end Ensemble.ToBe.ConductorCore
