import Ensemble.Flow.BatchRecovery
import Ensemble.Shared.BatchLedger
import «core».src.conductor.«transition-core».formal.Send

/-!
# conductor の To-Be 遷移コア

旧 selection / schedule / sendStarted / result と旧 history writer・保存欄は退役済み。
有限 trace の性質は残存旧 event に限る。Flow 射影に必要な履歴は明示的な比較入力であり、
正規 history と比較入力の整合、初期 state からの send lease 到達は示さない。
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
    (nextAttempt : AttemptId)
    (now : Time) (stopped : Bool)
    (hMarker : canonical.unrepresentedStarted = s.canonical.unrepresentedStarted) :
    ({ activeMetadata := s.activeMetadata, canonical := canonical, items := items,
       nextAttempt := nextAttempt, now := now, stopped := stopped } : State).active = s.active := by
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
    (nextAttempt : AttemptId)
    (now : Time) (stopped : Bool) :
    ({ activeMetadata := metadata, canonical := canonical, items := items,
       nextAttempt := nextAttempt, now := now, stopped := stopped } : State).active =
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

/-- Flow 比較に必要な履歴は caller が明示する。正規履歴から未知属性を埋めない。 -/
structure FlowComparison where
  lastAttempt : EventId → Option AttemptId
  completed : AttemptId → Bool
  batchHistory : Ensemble.Vocabulary.BatchId → Option Ensemble.Vocabulary.BatchRecord

/-- 外部処理・operator core の状態を neutral 値に置く条件付き Flow state projection。 -/
def projectState (s : State) (comparison : FlowComparison) : Ensemble.Flow.State where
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
  lastAttempt := comparison.lastAttempt
  completed := fun attempt => comparison.completed attempt
  now := s.now
  batchHistory := comparison.batchHistory

/--
batch ledger の局所対応に使う射影。lease・hold・availability など lifecycle 側の欄は
中立化し、item・attempt・completed・batch history だけを比較する。
-/
def projectBatchLedgerState (s : State) (comparison : FlowComparison) : Ensemble.Flow.State where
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
  lastAttempt := comparison.lastAttempt
  completed := fun attempt => comparison.completed attempt
  now := 0
  batchHistory := comparison.batchHistory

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

/-- confirmation は active view と旧 attempt allocator を変更しない。 -/
theorem stepRecoveryConfirmPreservesCoreAttemptView
    (s : State) (expectedAttempt : Option AttemptId) :
    (stepRecoveryConfirm s expectedAttempt).1.active = s.active ∧
      (stepRecoveryConfirm s expectedAttempt).1.nextAttempt = s.nextAttempt := by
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

/-- 旧 shutdown は既存 lease を保持する。退役した旧開始入力や正規 mode への対応は主張しない。 -/
theorem shutdownPreservesExistingLease (s : State) :
    (step s .shutdown).1.stopped = true ∧ (step s .shutdown).1.active = s.active := by
  simp [step]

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
    (s : State) (attempt : AttemptId) (comparison : FlowComparison)
    (hLease : s.active = some (.reconnect attempt)) :
    projectReconnectEvent s (.reconnectResult attempt true) =
        some (.reconnectResult true) ∧
      (projectState (step s (.reconnectResult attempt true)).1 comparison).available = true := by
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
    ∃ coreBefore coreEvent coreObs coreAfter comparison,
      projectState coreBefore comparison = before ∧
      projectReconnectEvent coreBefore coreEvent = some event ∧
      transition coreBefore coreEvent coreObs coreAfter ∧
      obs = projectObservations coreObs ∧
      projectState coreAfter comparison = after

/--
成功した Flow reconnect event に対応する core 遷移は、明示 settle の有効 lease に限られ、
その後の Flow state では availability が true になる。event 射影の全分岐を場合分けする
ため、自動 callback や他の core event を同じ Flow event と取り違えない。
-/
theorem projectedReconnectSuccessRestoresAvailability
    (s t : State) (event : Event) (obs : List CoreObservation) (comparison : FlowComparison)
    (hStep : transition s event obs t)
    (hProjection :
      projectReconnectEvent s event =
        some (.reconnectResult true)) :
    (projectState t comparison).available = true := by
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
    ⟨coreBefore, coreEvent, coreObs, coreAfter, comparison, _hBefore, hProjection, hCoreStep,
      _hObs, hAfter⟩
  have hCoreAvailable :=
    projectedReconnectSuccessRestoresAvailability
      coreBefore coreAfter coreEvent coreObs comparison hCoreStep hProjection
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

/-- 指定時点の core observations を Flow observation へ射影した列に dispatch がある。 -/
def CoreFlowDispatchAt
    (run : CoreInfiniteExecution) (n : Nat) (id : EventId) : Prop :=
  ∃ attempt,
    .dispatched id attempt ∈ projectObservations (run.observations n)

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

/-- 人工 lease の selected item は残存旧 event の一段では変更されない。
正規 event、実行層の進行や lease への到達を意味しない。 -/
theorem selectedItemPreservedUnderLegacyLease
    (s : State) (event : Event) (attempt : AttemptId) (selection : Selection)
    (started : Bool) (id : EventId)
    (hLease : s.active = some (.send attempt selection started))
    (hSelected : id ∈ selection.ids) :
    (step s event).1.items id = s.items id := by
  cases event with
  | operation op =>
      cases op with
      | reconnect => simp [step, hLease]
      | recoveryContinue =>
          simpa [step] using congrFun (stepRecoveryConfirmPreservesItemsAndHasNoEffects s none).1 id
  | recoveryConfirm expected =>
      simpa [step] using congrFun (stepRecoveryConfirmPreservesItemsAndHasNoEffects s expected).1 id
  | reconnectResult _ _ => simp [step, hLease]
  | automaticReconnectAvailability _ _ => simp [step]
  | discard discarded =>
      by_cases hSame : discarded = id
      · subst discarded
        simp [step, hLease, hSelected]
      · exact discardPreservesOtherLookup s id discarded (Ne.symm hSame)
  | tick _ => simp [step]
  | shutdown => simp [step]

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
theorem pending_iff_projected (s : State) (id : EventId) (kind : ItemKind)
    (comparison : FlowComparison) :
    CorePending s id kind ↔ Ensemble.Flow.Pending (projectState s comparison) id kind := by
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
  ∀ s t obs op (comparison : FlowComparison),
    transition s (.operation op) obs t →
    (op = .recoveryContinue ∨ op = .reconnect) →
    let before := projectState s comparison
    let after := projectState t comparison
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
    (s : State) (active : Active) (id : EventId) (comparison : FlowComparison)
    (hActive : s.active = some active) :
    ¬ Ensemble.Flow.Eligible (projectState s comparison) id := by
  intro hEligible
  rcases hEligible with ⟨_, _, hReady, _, _⟩
  have hNoLease : (projectState s comparison).lease = none := hReady.1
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
  intro s t obs op comparison hstep hop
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
theorem recoveryPossibleProbeStoppedStateFacts (comparison : FlowComparison) :
    recoveryPossibleProbeStoppedState.stopped = true ∧
      recoveryPossibleProbeStoppedState.active =
        some (.send 0 recoveryPossibleProbeSelection false) ∧
      recoveryPossibleProbeStoppedState.items 7 =
        some ⟨.worker, .pending⟩ ∧
      ¬ Ensemble.Flow.Eligible (projectState recoveryPossibleProbeStoppedState comparison) 7 := by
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
theorem recoveryPossibleProbeStoppedBeforeSelectionFacts (comparison : FlowComparison) :
    recoveryPossibleProbeStoppedBeforeSelection.stopped = true ∧
      recoveryPossibleProbeStoppedBeforeSelection.active = none ∧
      recoveryPossibleProbeStoppedBeforeSelection.items 7 =
        some ⟨.worker, .pending⟩ ∧
      Ensemble.Flow.Eligible
        (projectState recoveryPossibleProbeStoppedBeforeSelection comparison) 7 := by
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
lease と pending 状態を保つ。旧 `sendStarted` は退役済みであり、shutdown は回復入力に含まない。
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
    (id : EventId) (kind : ItemKind) (comparison : FlowComparison)
    (hLease : s.active = some (.send sendAttempt selection false))
    (hPending : s.items id = some ⟨kind, .pending⟩) :
    ¬ ∃ trace t,
      CoreRun transition s trace t ∧
      (∀ entry, entry ∈ trace → CoreRecoveryEvent entry.1) ∧
      Ensemble.Flow.Eligible (projectState t comparison) id := by
  rintro ⟨trace, t, hRun, hRecovery, hEligible⟩
  obtain ⟨hFinalLease, _hFinalPending⟩ :=
    pendingUnderUnstartedLeasePreservedAlongRecoveryRun
      s t trace sendAttempt selection id kind hRun hRecovery
      hLease hPending
  rcases hEligible with ⟨_, _, hReady, _, _⟩
  have hLeaseNone : (projectState t comparison).lease = none := hReady.1
  simp [projectState, hFinalLease] at hLeaseNone

/--
人工未開始 lease の probe では、Flow 回復入力だけの
どの有限 core trace も pending item を eligible にしない。Flow `RecoveryPossible`
そのものではなく、現行 core 対応案にある未開始 lease の経路障害を具体化する。
-/
theorem recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath (comparison : FlowComparison) :
    ¬ ∃ trace t,
      CoreRun transition recoveryPossibleProbeAfterSelection trace t ∧
      (∀ entry, entry ∈ trace → CoreRecoveryEvent entry.1) ∧
      Ensemble.Flow.Eligible (projectState t comparison) 7 := by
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
    7 .worker comparison hLease hPending

end Ensemble.ToBe.ConductorCore
