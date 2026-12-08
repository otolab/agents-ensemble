import Ensemble.Flow.BatchRecovery
import Ensemble.Shared.BatchLedger

/-!
# conductor の To-Be 遷移コア

selection を受け取る遷移と、実行層から `sendStarted` が返る遷移を分ける。
selection は lease と `startSend` effect を作るが、dispatch 観測はまだ出さない。
このモジュールの有限 trace の性質は core 自身の event 列について述べる。
Flow との対応は明示 reconnect の event 射影、単一 ID の完了 schedule / sendStarted
区間、および一 logical batch の開始・結果に対する局所対応として定義する。recovery
選択は ledger に記録された同じ batch ID、ordered membership、source attempt を要求し、
初回 send、process-restart recovery、operator resend の cause を batch event に付ける。
operator input と worker の混在 batch については、初回送信から結果不明、同一 batch の
recovery 開始までの具体的な有限 trace も示す。これらは process 再起動・durable restore、
外部 send の実行や副作用を検証しない。trace 全体の Flow refinement、無限実行での
公平性保存はここでは定義しない。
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
  | setDispatchHold (enabled : Bool)
  deriving DecidableEq

/-- send の由来。replay tag は呼び出し元が与える区分で、外部事実を検証しない。 -/
inductive DispatchCause where
  | scheduled
  | restartRecovery
  | operatorResend
  deriving DecidableEq

/-- durable inbox 全体の dispatch を止める gate の理由。 -/
inductive StopGateKind where
  | ackPending
  | retryExhausted
  | sizeBlocked
  deriving DecidableEq

/-- inbox gate は全体に作用するが、発生理由と所有 batch を保持する。 -/
structure StopGate where
  batch : Ensemble.Vocabulary.BatchId
  kind : StopGateKind
  deriving DecidableEq

/-- operator への通知理由。discard 失敗は gate そのものではない。 -/
inductive OperatorNotice where
  | ackPending
  | retryExhausted
  | sizeBlocked
  | discardFailed
  deriving DecidableEq

/--
inbox gate 専用の入力。結果 event は対応する外部 persistence 結果を受け取った後に限り
与えられる。ここで表すのは gate projection とその action / observation で、batch item
の durable 削除や保存成功自体は保証しない。
-/
inductive InboxGateEvent where
  | sizePreflightBlocked (batch : Ensemble.Vocabulary.BatchId)
  | deliveryAckResult (batch : Ensemble.Vocabulary.BatchId) (committed : Bool)
  | discardRequested (batch : Ensemble.Vocabulary.BatchId) (kind : StopGateKind)
      (ids : List EventId)
  | discardResult (batch : Ensemble.Vocabulary.BatchId) (kind : StopGateKind)
      (ids : List EventId) (committed : Bool)
  deriving DecidableEq

/-- scheduler が選んだ一 batch。ADR 0088 の logical batch 単位で cause を共有する。 -/
structure Selection where
  ids : List EventId
  cause : DispatchCause
  batch : Ensemble.Vocabulary.BatchId := 0
  sourceAttempt : Option AttemptId := none
  deriving DecidableEq

/-- 実行中 lease が所有する send または reconnect。 -/
inductive Active where
  | send (attempt : AttemptId) (selection : Selection) (started : Bool)
  | reconnect (attempt : AttemptId)

/-- core への一回の入力。選択、send 開始、結果はそれぞれ別の event とする。 -/
inductive Event where
  | arrival (kind : ItemKind) (id : EventId)
  | operation (op : Operation)
  /-- API の optional attempt ID。`none` は TS の引数省略 / `undefined` に対応する。 -/
  | recoveryConfirm (expectedAttemptId : Option AttemptId)
  /-- durable inbox gate 入力を主 reducer と trace に含める。 -/
  | inboxGate (event : InboxGateEvent)
  | schedule (selection : Selection)
  | sendStarted (attempt : AttemptId)
  | sendResult (attempt : AttemptId) (result : SendResult)
  /-- 明示 reconnect lease の settle。 -/
  | reconnectResult (attempt : AttemptId) (success : Bool)
  /-- 進行中 send の内部で完了した自動 reconnect callback。 -/
  | automaticReconnectAvailability (attempt : AttemptId) (success : Bool)
  | discard (id : EventId)
  | tick (time : Time)
  | shutdown
  deriving DecidableEq

/-- 実行層へ依頼する作用。作用の依頼自体は外部処理の開始・成功を意味しない。 -/
inductive Action where
  | startSend (attempt : AttemptId) (selection : Selection)
  | startReconnect (attempt : AttemptId)
  | persistDeliveryAck (batch : Ensemble.Vocabulary.BatchId) (ids : List EventId)
  | retryDeliveryAck (batch : Ensemble.Vocabulary.BatchId)
  | persistBatchDiscard (batch : Ensemble.Vocabulary.BatchId)
      (kind : StopGateKind) (ids : List EventId)
  | notifyOperator (notice : OperatorNotice) (batch : Ensemble.Vocabulary.BatchId)
  deriving DecidableEq

/-- core の状態遷移を記録する観測。schedule と Flow 共通観測を区別する。 -/
inductive CoreObservation where
  | scheduled (selection : Selection)
  | flow (observation : Ensemble.Flow.Observation)
  /-- batch の各 dispatch observation に対応する Flow event tag を記録する。 -/
  | taggedDispatches (entries : List (Ensemble.Flow.Event × Ensemble.Flow.Observation))
  /-- inbox discard の結果。Flow observation ではなく #906 inbox projection の観測。 -/
  | inboxDiscarded (batch : Ensemble.Vocabulary.BatchId) (ids : List EventId)
  deriving DecidableEq

/-- reducer が返す作用依頼または状態遷移の観測。 -/
inductive Effect where
  | action (action : Action)
  | observation (observation : CoreObservation)
  deriving DecidableEq

/-- lifecycle、受理項目、selector に渡される選択を支える conductor 側の状態。 -/
structure State where
  active : Option Active
  available : Bool
  attention : Bool
  /-- confirmation が解除できる attention の attempt。TS の optional ID に対応する。 -/
  attentionAttemptId : Option AttemptId := none
  dispatchHold : Bool
  held : List EventId
  items : EventId → Option Item
  lastAttempt : EventId → Option AttemptId
  lastDispatchCause : EventId → Option DispatchCause
  completed : AttemptId → Bool
  sendResults : AttemptId → Option SendResult
  /-- process 内で保持する logical batch 履歴。durable restore は表さない。 -/
  batchHistory : Ensemble.Vocabulary.BatchId → Option Ensemble.Vocabulary.BatchRecord
  nextAttempt : AttemptId
  /-- ADR 0091 の自動送信 budget。logical batch ごとに保持し、provider invocation 数とは同一視しない。 -/
  autoSendBudgetUnits : Ensemble.Vocabulary.BatchId → Nat
  /-- inbox 全体にかかる停止 gate。batch ごとの retry count とは別状態。 -/
  stopGates : List StopGate := []
  /-- discard の永続化結果を待つ pending gate projection。 -/
  pendingDiscard : Option (Ensemble.Vocabulary.BatchId × StopGateKind) := none
  now : Time
  stopped : Bool

/-- stop gate を重複なく加える。 -/
def addStopGate (gates : List StopGate) (gate : StopGate) : List StopGate :=
  if gate ∈ gates then gates else gates ++ [gate]

/-- batch と理由が一致する stop gate を除く。 -/
def removeStopGate (gates : List StopGate) (batch : Ensemble.Vocabulary.BatchId)
    (kind : StopGateKind) : List StopGate :=
  gates.filter fun gate => !(gate.batch == batch && gate.kind == kind)

/-- successful delivery acknowledgement は同じ batch の ack / retry gate を解放する。 -/
def removeAcknowledgedBatchGates (gates : List StopGate)
    (batch : Ensemble.Vocabulary.BatchId) : List StopGate :=
  gates.filter fun gate =>
    !(gate.batch == batch &&
      (gate.kind == .ackPending || gate.kind == .retryExhausted))

/-- retry gate 単独の batch に限り、明示 operator resend を許す。 -/
def stopGatesPermitSelection (s : State) (selection : Selection) : Bool :=
  match selection.cause with
  | .operatorResend =>
      !s.stopGates.isEmpty &&
        s.stopGates.all (fun gate =>
          gate.batch == selection.batch && gate.kind == .retryExhausted)
  | .scheduled | .restartRecovery => s.stopGates.isEmpty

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
  held := fun id => id ∈ s.held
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
  | arrival kind id =>
      simp [projectReconnectEvent] at hProjection
  | operation op =>
      simp [projectReconnectEvent] at hProjection
  | recoveryConfirm expectedAttemptId =>
      simp [projectReconnectEvent] at hProjection
  | inboxGate gateEvent =>
      simp [projectReconnectEvent] at hProjection
  | schedule selection =>
      simp [projectReconnectEvent] at hProjection
  | sendStarted attempt =>
      simp [projectReconnectEvent] at hProjection
  | sendResult attempt result =>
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
  active := none
  available := true
  attention := false
  dispatchHold := false
  held := []
  items := fun _ => none
  lastAttempt := fun _ => none
  lastDispatchCause := fun _ => none
  completed := fun _ => false
  sendResults := fun _ => none
  batchHistory := fun _ => none
  nextAttempt := 0
  autoSendBudgetUnits := fun _ => 0
  attentionAttemptId := none
  stopGates := []
  pendingDiscard := none
  now := 0
  stopped := false

/--
TS inbox reducer の gate 射影。gate の全追加・解除分岐を定義する。batch 自体の削除、
discard tombstone、provider / persistence の実行はこの射影の外に置く。
-/
def stepInboxGate (s : State) : InboxGateEvent → State × List Effect
  | .sizePreflightBlocked batch =>
      let gate : StopGate := ⟨batch, .sizeBlocked⟩
      ({ s with stopGates := addStopGate s.stopGates gate },
        [.action (.notifyOperator .sizeBlocked batch)])
  | .deliveryAckResult batch committed =>
      if ⟨batch, .ackPending⟩ ∈ s.stopGates then
        if committed then
          ({ s with stopGates := removeAcknowledgedBatchGates s.stopGates batch },
            [])
        else
          (s,
            [ .action (.retryDeliveryAck batch)
            , .action (.notifyOperator .ackPending batch)
            ])
      else
        (s, [])
  | .discardRequested batch kind ids =>
      if kind == .ackPending ||
          (⟨batch, kind⟩ ∉ s.stopGates) ||
          s.pendingDiscard.isSome then
        (s, [])
      else
        ({ s with pendingDiscard := some (batch, kind) },
          [.action (.persistBatchDiscard batch kind ids)])
  | .discardResult batch kind ids committed =>
      if s.pendingDiscard != some (batch, kind) ||
          ⟨batch, kind⟩ ∉ s.stopGates then
        (s, [])
      else if committed then
        ({ s with
          pendingDiscard := none
          stopGates := removeStopGate s.stopGates batch kind
        }, [.observation (.inboxDiscarded batch ids)])
      else
        ({ s with pendingDiscard := none },
          [.action (.notifyOperator .discardFailed batch)])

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
          ({ s with attention := false, attentionAttemptId := none }, [])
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
      ({ s with attention := false, attentionAttemptId := none }, []) := by
  simp [stepRecoveryConfirm, hNoActive, hAttention]

/-- 対象 attempt の明示 confirmation は attention のみを解除し、gate 等を保持する。 -/
theorem matchingRecoveryConfirmationClearsAttention
    (s : State) (attentionAttempt : AttemptId)
    (hNoActive : s.active = none)
    (hAttention : s.attentionAttemptId = some attentionAttempt) :
    stepRecoveryConfirm s (some attentionAttempt) =
      ({ s with attention := false, attentionAttemptId := none }, []) := by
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

/-- inbox gate projection は lifecycle・attempt・batch payload を変更しない。 -/
theorem stepInboxGatePreservesCoreAttemptView (s : State) (event : InboxGateEvent) :
    (stepInboxGate s event).1.active = s.active ∧
      (stepInboxGate s event).1.nextAttempt = s.nextAttempt ∧
      (stepInboxGate s event).1.batchHistory = s.batchHistory ∧
      (stepInboxGate s event).1.lastAttempt = s.lastAttempt ∧
      (stepInboxGate s event).1.completed = s.completed := by
  cases event with
  | sizePreflightBlocked batch =>
      simp [stepInboxGate]
  | deliveryAckResult batch committed =>
      by_cases hGate : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates
      · by_cases hCommitted : committed
        · simp [stepInboxGate, hGate, hCommitted]
        · simp [stepInboxGate, hGate, hCommitted]
      · simp [stepInboxGate, hGate]
  | discardRequested batch kind ids =>
      by_cases hAck : kind = .ackPending
      · simp [stepInboxGate, hAck]
      · by_cases hGate : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
        · by_cases hPending : s.pendingDiscard.isSome
          · simp [stepInboxGate, hGate, hPending]
          · simp [stepInboxGate, hAck, hGate, hPending]
        · simp [stepInboxGate, hGate]
  | discardResult batch kind ids committed =>
      by_cases hPending : s.pendingDiscard = some (batch, kind)
      · by_cases hGate : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
        · by_cases hCommitted : committed
          · simp [stepInboxGate, hPending, hGate, hCommitted]
          · simp [stepInboxGate, hPending, hGate, hCommitted]
        · simp [stepInboxGate, hPending, hGate]
      · simp [stepInboxGate, hPending]

/-- inbox gate transition は queue item を変更しない。 -/
theorem stepInboxGatePreservesItems (s : State) (event : InboxGateEvent) :
    (stepInboxGate s event).1.items = s.items := by
  cases event with
  | sizePreflightBlocked batch =>
      simp [stepInboxGate]
  | deliveryAckResult batch committed =>
      by_cases hGate : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates
      · by_cases hCommitted : committed
        · simp [stepInboxGate, hGate, hCommitted]
        · simp [stepInboxGate, hGate, hCommitted]
      · simp [stepInboxGate, hGate]
  | discardRequested batch kind ids =>
      by_cases hAck : kind = .ackPending
      · simp [stepInboxGate, hAck]
      · by_cases hGate : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
        · by_cases hPending : s.pendingDiscard.isSome
          · simp [stepInboxGate, hGate, hPending]
          · simp [stepInboxGate, hAck, hGate, hPending]
        · simp [stepInboxGate, hGate]
  | discardResult batch kind ids committed =>
      by_cases hPending : s.pendingDiscard = some (batch, kind)
      · by_cases hGate : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
        · by_cases hCommitted : committed
          · simp [stepInboxGate, hPending, hGate, hCommitted]
          · simp [stepInboxGate, hPending, hGate, hCommitted]
        · simp [stepInboxGate, hPending, hGate]
      · simp [stepInboxGate, hPending]

/-- 項目が dispatch hold の対象外かどうか。 -/
def holdExempt (kind : ItemKind) : Bool :=
  kind == .operatorInput || kind == .permissionStall

/-- 現在の state で ID を選択できるかを、conductor 側の lifecycle / hold で判定する。 -/
def itemEligible (s : State) (id : EventId) : Bool :=
  match s.items id with
  | none => false
  | some item =>
      item.status == .pending &&
        (holdExempt item.kind || (!s.dispatchHold && !(s.held.contains id)))

/--
単一 item の eligibility は通常の pending selection にだけ使う。
recovery / resend はこの helper を通さず、batch ledger 全体を検査する。
-/
def selectionItemEligible (s : State) (cause : DispatchCause) (id : EventId) : Bool :=
  match cause with
  | .scheduled => itemEligible s id
  | .restartRecovery | .operatorResend => false

/-- 記録済み batch の直近結果が cause に対応する recovery source かを判定する。 -/
def batchSourceEligible
    (cause : DispatchCause) (record : Ensemble.Vocabulary.BatchRecord)
    (source : AttemptId) : Bool :=
  match record.attempts.getLast? with
  | some last =>
      last.attempt == source &&
        match cause, last.origin, last.result with
        | .restartRecovery, .operatorResend, _ => false
        | .restartRecovery, _, some .unknown => true
        | .operatorResend, _, some .unknown => true
        | .operatorResend, .operatorResend, some .failed => true
        | _, _, _ => false
  | none => false

/-- recovery は ledger に記録した同じ ID / kind / source attempt の全 member を要する。 -/
def batchRecoverySelectionEligible
    (s : State) (selection : Selection) (cause : DispatchCause) : Bool :=
  match selection.sourceAttempt, s.batchHistory selection.batch with
  | some source, some record =>
      record.id == selection.batch &&
        record.members.map (·.id) == selection.ids &&
        batchSourceEligible cause record source &&
        record.members.all (fun member =>
          s.items member.id == some ⟨member.kind, .dispatched⟩ &&
            s.lastAttempt member.id == some source &&
            !s.completed source)
  | _, _ => false

/-- batch は空でなく、重複 ID を含まず、全項目が同時に選択可能でなければならない。 -/
def selectionEligible (s : State) (selection : Selection) : Bool :=
  s.active.isNone &&
    s.available &&
    !s.attention &&
    !s.stopped &&
    stopGatesPermitSelection s selection &&
    !s.completed s.nextAttempt &&
    (selection.cause == .operatorResend ||
      s.autoSendBudgetUnits selection.batch < 3) &&
    !selection.ids.isEmpty &&
    selection.ids.Nodup &&
    (match selection.cause with
    | .scheduled =>
        selection.sourceAttempt.isNone &&
          s.batchHistory selection.batch == none &&
          selection.ids.all (selectionItemEligible s .scheduled)
    | .restartRecovery | .operatorResend =>
        batchRecoverySelectionEligible s selection selection.cause)

/-- 自動 retry budget 閾値到達後、新しい自動 send selection は guard を通らない。 -/
theorem automaticSelectionRejectedAtBudgetThreshold
    (s : State) (selection : Selection)
    (hAutomatic : selection.cause ≠ .operatorResend)
    (hThreshold : 3 ≤ s.autoSendBudgetUnits selection.batch) :
    selectionEligible s selection = false := by
  cases hCause : selection.cause with
  | scheduled =>
      simp [selectionEligible, hCause, Nat.not_lt_of_ge hThreshold]
  | restartRecovery =>
      simp [selectionEligible, hCause, Nat.not_lt_of_ge hThreshold]
  | operatorResend =>
      exact False.elim (hAutomatic hCause)

/-- 自動 send-start だけを保守的 budget に一単位加算する。明示 resend は別扱い。 -/
def recordAutomaticBudgetUnit (s : State) (selection : Selection) : State :=
  match selection.cause with
  | .scheduled | .restartRecovery =>
      { s with autoSendBudgetUnits := fun batch =>
          if batch = selection.batch then
            s.autoSendBudgetUnits batch + 1
          else
            s.autoSendBudgetUnits batch }
  | .operatorResend => s

/-- 自動 send の計上は対象 logical batch の単位だけを一つ進める。 -/
theorem recordAutomaticBudgetUnit_incrementsSelectedBatch
    (s : State) (selection : Selection)
    (hAutomatic : selection.cause ≠ .operatorResend) :
    (recordAutomaticBudgetUnit s selection).autoSendBudgetUnits selection.batch =
      s.autoSendBudgetUnits selection.batch + 1 := by
  cases hCause : selection.cause with
  | scheduled =>
      simp [recordAutomaticBudgetUnit, hCause]
  | restartRecovery =>
      simp [recordAutomaticBudgetUnit, hCause]
  | operatorResend =>
      exact False.elim (hAutomatic hCause)

/-- 別 logical batch の budget は対象 attempt の計上で変化しない。 -/
theorem recordAutomaticBudgetUnit_preservesOtherBatch
    (s : State) (selection : Selection) (batch : Ensemble.Vocabulary.BatchId)
    (hAutomatic : selection.cause ≠ .operatorResend)
    (hOther : batch ≠ selection.batch) :
    (recordAutomaticBudgetUnit s selection).autoSendBudgetUnits batch =
      s.autoSendBudgetUnits batch := by
  cases hCause : selection.cause with
  | scheduled =>
      simp [recordAutomaticBudgetUnit, hCause, hOther]
  | restartRecovery =>
      simp [recordAutomaticBudgetUnit, hCause, hOther]
  | operatorResend =>
      exact False.elim (hAutomatic hCause)

/-- budget 記録は attempt allocator を変えない。 -/
theorem recordAutomaticBudgetUnitPreservesNextAttempt
    (s : State) (selection : Selection) :
    (recordAutomaticBudgetUnit s selection).nextAttempt = s.nextAttempt := by
  cases hCause : selection.cause <;>
    simp [recordAutomaticBudgetUnit, hCause]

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
        held := s.held.filter fun heldId => heldId != id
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
        ⟨selection.batch, selectionMembers s selection,
          [{ attempt := attempt, origin := .initialSend, result := none }]⟩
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
                  if query = head then some attempt else s.lastAttempt query
                held := s.held.filter fun heldId => heldId != head }
              rest attempt).items head =
              (updateItemStatus s.items head .dispatched) head :=
          markDispatchedPreservesUnlisted
            { s with
              items := updateItemStatus s.items head .dispatched
              lastAttempt := fun query =>
                if query = head then some attempt else s.lastAttempt query
              held := s.held.filter fun heldId => heldId != head }
            rest attempt head hHeadNotTail
        have hAttemptAway :
            (markDispatched
              { s with
                items := updateItemStatus s.items head .dispatched
                lastAttempt := fun query =>
                  if query = head then some attempt else s.lastAttempt query
                held := s.held.filter fun heldId => heldId != head }
              rest attempt).lastAttempt head =
              (if head = head then some attempt else s.lastAttempt head) :=
          markDispatchedPreservesUnlistedLastAttempt
            { s with
              items := updateItemStatus s.items head .dispatched
              lastAttempt := fun query =>
                if query = head then some attempt else s.lastAttempt query
              held := s.held.filter fun heldId => heldId != head }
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
                  if query = head then some attempt else s.lastAttempt query
                held := s.held.filter fun heldId => heldId != head }).items id =
              some ⟨kind, .pending⟩ := by
          simp [updateItemStatus, hIdNotHead, hPending]
        have hTailResult :=
          ih
            { s with
              items := updateItemStatus s.items head .dispatched
              lastAttempt := fun query =>
                if query = head then some attempt else s.lastAttempt query
              held := s.held.filter fun heldId => heldId != head }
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
    | .scheduled _ => none
    | .flow observation => some observation
    | .taggedDispatches _ => none
    | .inboxDiscarded _ _ => none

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
  | .arrival kind id =>
      if !s.stopped && s.items id == none then
        let held :=
          if s.dispatchHold && !holdExempt kind then id :: s.held else s.held
        ({ s with
          held := held
          items := fun query =>
            if query = id then some ⟨kind, .pending⟩ else s.items query
        }, [.observation (.flow (.accepted id kind))])
      else
        (s, [])
  | .operation .reconnect =>
      if !s.stopped && s.active.isNone then
        let attempt := s.nextAttempt
        ({ s with active := some (.reconnect attempt), nextAttempt := attempt + 1 },
          [.action (.startReconnect attempt)])
      else
        (s, [])
  | .operation .recoveryContinue =>
      stepRecoveryConfirm s none
  | .recoveryConfirm expectedAttemptId =>
      stepRecoveryConfirm s expectedAttemptId
  | .inboxGate event =>
      stepInboxGate s event
  | .operation (.setDispatchHold enabled) =>
      ({ s with
        dispatchHold := enabled
        held := if enabled then s.held else []
      }, [])
  | .schedule selection =>
      if selectionEligible s selection then
        let attempt := s.nextAttempt
        ({ s with
          active := some (.send attempt selection false)
          nextAttempt := attempt + 1
        }, [.observation (.scheduled selection), .action (.startSend attempt selection)])
      else
        (s, [])
  | .sendStarted attempt =>
      match s.active with
      | some (.send activeAttempt selection false) =>
          if activeAttempt = attempt then
            let next :=
              recordAutomaticBudgetUnit
                (recordBatchStart s selection attempt) selection
            ({ next with active := some (.send attempt selection true) },
              dispatchStartedEffects s selection attempt)
          else
            (s, [])
      | _ => (s, [])
  | .sendResult attempt result =>
      match s.active with
      | some (.send activeAttempt selection true) =>
          if activeAttempt = attempt then
            let completed := result == .completed
            let recorded := recordBatchResult s selection.batch attempt result
            if completed then
              ({ recorded with
                active := none
                attention := false
                attentionAttemptId := none
                stopGates := addStopGate recorded.stopGates
                  ⟨selection.batch, .ackPending⟩
                sendResults := fun query =>
                  if query = attempt then some result else s.sendResults query
              }, [.action (.persistDeliveryAck selection.batch selection.ids)])
            else
              let retryExhausted :=
                selection.cause == .operatorResend ||
                  3 ≤ s.autoSendBudgetUnits selection.batch
              ({ recorded with
                active := none
                attention := true
                attentionAttemptId := some attempt
                stopGates :=
                  if retryExhausted then
                    addStopGate recorded.stopGates
                      ⟨selection.batch, .retryExhausted⟩
                  else recorded.stopGates
                sendResults := fun query =>
                  if query = attempt then some result else s.sendResults query
              },
                if retryExhausted then
                  [.action (.notifyOperator .retryExhausted selection.batch)]
                else [])
          else
            (s, [])
      | _ => (s, [])
  | .reconnectResult attempt success =>
      match s.active with
      | some (.reconnect activeAttempt) =>
          if activeAttempt = attempt then
            ({ s with active := none, available := success }, [])
          else
            (s, [])
      | _ => (s, [])
  | .automaticReconnectAvailability attempt success =>
      match s.active with
      | some (.send activeAttempt _ true) =>
          if activeAttempt = attempt then ({ s with available := success }, [])
          else (s, [])
      | _ => (s, [])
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
                held := s.held.filter fun heldId => heldId != id
              }, [.observation (.flow (.discarded id))])
            else
              (s, [])
        | none => (s, [])
      else
        (s, [])
  | .tick time => ({ s with now := time }, [])
  | .shutdown => ({ s with stopped := true }, [])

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
      simpa [step, hLease, hCause, recordBatchStart, recordAutomaticBudgetUnit,
        recordDispatchCausePreservesItems] using hMarked.1
    have hCoreAttempt :
        (step s (.sendStarted attempt)).1.lastAttempt member.id = some attempt := by
      simpa [step, hLease, hCause, recordBatchStart, recordAutomaticBudgetUnit,
        recordDispatchCausePreservesLastAttempt] using hMarked.2
    exact ⟨hFlowItem.trans hCoreItem.symm, hFlowAttempt.trans hCoreAttempt.symm⟩
  · simp [step, hLease, hCause, recordBatchStart, recordAutomaticBudgetUnit,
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
        recordAutomaticBudgetUnit,
        recordDispatchCausePreservesItems]
      exact membersDispatched member memberPresent
    have hCoreAttempt :
        (step s (.sendStarted attempt)).1.lastAttempt member.id = some attempt := by
      simp [step, hLease, hCause, recordBatchStart, hSource, hRecord,
        recordAutomaticBudgetUnit]
      exact Ensemble.Shared.BatchLedger.setBatchMemberAttempts_of_mem s.lastAttempt record.members
        attempt member memberPresent
    exact ⟨hFlowItem.trans hCoreItem.symm, hFlowAttempt.trans hCoreAttempt.symm⟩
  · simp [step, hLease, hCause, recordBatchStart, hSource, hRecord,
      recordAutomaticBudgetUnit,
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
        recordAutomaticBudgetUnit,
        recordDispatchCausePreservesItems]
      exact membersDispatched member memberPresent
    have hCoreAttempt :
        (step s (.sendStarted attempt)).1.lastAttempt member.id = some attempt := by
      simp [step, hLease, hCause, recordBatchStart, hSource, hRecord,
        recordAutomaticBudgetUnit]
      exact Ensemble.Shared.BatchLedger.setBatchMemberAttempts_of_mem s.lastAttempt record.members
        attempt member memberPresent
    exact ⟨hFlowItem.trans hCoreItem.symm, hFlowAttempt.trans hCoreAttempt.symm⟩
  · simp [step, hLease, hCause, recordBatchStart, hSource, hRecord,
      recordAutomaticBudgetUnit,
      Ensemble.Flow.batchOperatorResendStartedState, projectBatchLedgerState]

/--
send result は batch / attempt を含む Flow ledger に記録される。ここでは ledger 用の射影を
比較するため、lease 解放や attention 更新の lifecycle 意味は Flow batch relation に混ぜない。
-/
theorem batchSendResultCorresponds
    (s : State) (attempt : AttemptId) (result : SendResult)
    (selection : Selection) (record : Ensemble.Vocabulary.BatchRecord)
    (hLease : s.active = some (.send attempt selection true))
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
    projectBatchLedgerState (step s (.sendResult attempt result)).1 =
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
      simp [projectBatchLedgerState, step, hLease, recordBatchResult, hRecord,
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
  active := none
  available := true
  attention := false
  dispatchHold := false
  held := []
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
  autoSendBudgetUnits := fun batch => if batch = 7 then 1 else 0
  now := 0
  stopped := false

/-- 元 record と同じ ordered membership を持つ mixed batch recovery selection。 -/
def mixedRecoverySelection : Selection where
  ids := [101, 202]
  cause := .restartRecovery
  batch := 7
  sourceAttempt := some 3

/-- operator input と worker の mixed batch は ledger に記録した順序で再選択できる。 -/
theorem mixedBatchRecoverySelectionIsEligible :
    selectionEligible mixedRecoveryReadyState mixedRecoverySelection = true := by
  decide

/-- 選択後の lease は同一 batch・source attempt を保持して send-start へ渡す。 -/
theorem mixedBatchRecoveryScheduleStoresLease :
    (step mixedRecoveryReadyState (.schedule mixedRecoverySelection)).1.active =
        some (.send 4 mixedRecoverySelection false) ∧
      (step mixedRecoveryReadyState (.schedule mixedRecoverySelection)).1.nextAttempt = 5 := by
  simp only [step]
  rw [mixedBatchRecoverySelectionIsEligible]
  simp [mixedRecoveryReadyState]

/-- 混在 batch の schedule 後に reducer が保持する active lease。 -/
def mixedRecoveryLeasedState : State :=
  { mixedRecoveryReadyState with
    active := some (.send 4 mixedRecoverySelection false)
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

/-- mixed batch の初回 dispatch に使う selection。 -/
def mixedInitialSelection : Selection where
  ids := [101, 202]
  cause := .scheduled
  batch := 7
  sourceAttempt := none

/-- mixed batch の再開通知後に同じ membership を使う recovery selection。 -/
def mixedTraceRecoverySelection : Selection where
  ids := [101, 202]
  cause := .restartRecovery
  batch := 7
  sourceAttempt := some 0

/-- operator input の到着後の core state。 -/
def mixedTraceAfterInput : State :=
  (step initialState (.arrival .operatorInput 101)).1

/-- worker 通知の到着後の core state。 -/
def mixedTraceAfterWorker : State :=
  (step mixedTraceAfterInput (.arrival .worker 202)).1

/-- 初回 batch を選択し、lease を持つ core state。 -/
def mixedTraceAfterInitialSchedule : State :=
  (step mixedTraceAfterWorker (.schedule mixedInitialSelection)).1

/-- 初回 batch send が開始した core state。 -/
def mixedTraceAfterInitialStart : State :=
  (step mixedTraceAfterInitialSchedule (.sendStarted 0)).1

/-- 初回 send の結果が不明となった core state。 -/
def mixedTraceAfterUnknown : State :=
  (step mixedTraceAfterInitialStart (.sendResult 0 .unknown)).1

/-- operator が recovery 継続を選んだ後の core state。 -/
def mixedTraceAfterContinue : State :=
  (step mixedTraceAfterUnknown (.operation .recoveryContinue)).1

/-- 同一 batch の recovery selection 後の core state。 -/
def mixedTraceAfterRecoverySchedule : State :=
  (step mixedTraceAfterContinue (.schedule mixedTraceRecoverySelection)).1

/-- mixed batch recovery の send start 後の core state。 -/
def mixedTraceAfterRecoveryStart : State :=
  (step mixedTraceAfterRecoverySchedule (.sendStarted 1)).1

/-- active send lease の attempt と batch payload が一致していること。 -/
def OwnsSendLease (s : State) (attempt : AttemptId) (selection : Selection) : Prop :=
  ∃ started, s.active = some (.send attempt selection started)

/--
一段遷移では send lease の attempt / batch は保たれる。解放するのは、開始済み lease に
一致する `sendResult` だけである。`sendStarted` は started bit だけを進める。
-/
theorem activeSendLeasePreservedOrReleased
    (s : State) (event : Event) (attempt : AttemptId) (selection : Selection)
    (started : Bool)
    (hLease : s.active = some (.send attempt selection started)) :
    OwnsSendLease (step s event).1 attempt selection ∨
      (started = true ∧ ∃ result,
        event = .sendResult attempt result ∧ (step s event).1.active = none) := by
  cases event with
  | arrival kind id =>
      left
      refine ⟨started, ?_⟩
      simp only [step]
      split <;> simp [hLease]
  | operation op =>
      cases op with
      | reconnect =>
          left
          exact ⟨started, by simp [step, hLease]⟩
      | recoveryContinue =>
          left
          exact ⟨started, by simp [step, stepRecoveryConfirm, hLease]⟩
      | setDispatchHold enabled =>
          left
          exact ⟨started, by simp [step, hLease]⟩
  | recoveryConfirm expectedAttemptId =>
      left
      exact ⟨started, by simp [step, stepRecoveryConfirm, hLease]⟩
  | inboxGate gateEvent =>
      left
      have hActive := (stepInboxGatePreservesCoreAttemptView s gateEvent).1
      exact ⟨started, by simpa [step] using hActive.trans hLease⟩
  | schedule nextSelection =>
      left
      exact ⟨started, by simp [step, selectionEligible, hLease]⟩
  | sendStarted sentAttempt =>
      cases started with
      | false =>
          by_cases hMatch : attempt = sentAttempt
          · subst sentAttempt
            left
            exact ⟨true, by simp [step, hLease]⟩
          · left
            exact ⟨false, by simp [step, hLease, hMatch]⟩
      | true =>
          left
          exact ⟨true, by simp [step, hLease]⟩
  | sendResult sentAttempt result =>
      cases started with
      | false =>
          left
          exact ⟨false, by simp [step, hLease]⟩
      | true =>
          by_cases hMatch : attempt = sentAttempt
          · subst sentAttempt
            right
            refine ⟨rfl, result, rfl, ?_⟩
            cases result <;> simp [step, hLease]
          · left
            exact ⟨true, by simp [step, hLease, hMatch]⟩
  | reconnectResult reconnectAttempt success =>
      left
      exact ⟨started, by simp [step, hLease]⟩
  | automaticReconnectAvailability callbackAttempt success =>
      cases started with
      | false =>
          left
          exact ⟨false, by simp [step, hLease]⟩
      | true =>
          left
          refine ⟨true, ?_⟩
          by_cases hMatch : attempt = callbackAttempt <;>
            simp [step, hLease, hMatch]
  | discard id =>
      left
      by_cases hSelected : id ∈ selection.ids
      · exact ⟨started, by simp [step, hLease, hSelected]⟩
      · refine ⟨started, ?_⟩
        cases hItem : s.items id with
        | none => simp [step, hLease, hSelected, hItem]
        | some item =>
            by_cases hPending : item.status == .pending <;>
              simp [step, hLease, hSelected, hItem, hPending]
  | tick time =>
      left
      exact ⟨started, by simp [step, hLease]⟩
  | shutdown =>
      left
      exact ⟨started, by simp [step, hLease]⟩

/-- sendResult 前の不一致を含む event は、send lease の attempt / batch を保持する。 -/
theorem activeSendLeasePreservedWhenNoResult
    (s : State) (event : Event) (attempt : AttemptId) (selection : Selection)
    (started : Bool)
    (hLease : s.active = some (.send attempt selection started))
    (hNoResult : ∀ result, event ≠ .sendResult attempt result) :
    OwnsSendLease (step s event).1 attempt selection := by
  rcases activeSendLeasePreservedOrReleased s event attempt selection started hLease with
    hPreserved | ⟨hStarted, result, hEvent, _hReleased⟩
  · exact hPreserved
  · exact False.elim (hNoResult result hEvent)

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
自動 callback は active send 内で availability を更新しうる。次の補題は実際の reducer
state の局所性を述べる。event 射影が none であることから state stutter や trace refinement
を導くものではない。
-/
theorem automaticReconnectCallbackPreservesOtherCoreState
    (s : State) (attempt : AttemptId) (selection : Selection) (success : Bool)
    (hSend : s.active = some (.send attempt selection true)) :
    let next := (step s (.automaticReconnectAvailability attempt success)).1
    next.available = success ∧
      next.active = s.active ∧
      next.attention = s.attention ∧
      next.dispatchHold = s.dispatchHold ∧
      next.held = s.held ∧
      next.items = s.items ∧
      next.lastAttempt = s.lastAttempt ∧
      next.completed = s.completed ∧
      next.nextAttempt = s.nextAttempt ∧
      next.now = s.now ∧
      next.stopped = s.stopped := by
  simp [step, hSend]

/-- callback は Flow event を生まない一方、availability は成功値へ変わる。 -/
theorem automaticReconnectCallbackIsLocal
    (s : State) (attempt : AttemptId) (selection : Selection) (success : Bool)
    (hSend : s.active = some (.send attempt selection true)) :
    projectAutomaticReconnectAvailability s attempt success = none ∧
      (step s (.automaticReconnectAvailability attempt success)).1.available = success ∧
      (step s (.automaticReconnectAvailability attempt success)).1.active = s.active ∧
      (step s (.automaticReconnectAvailability attempt success)).2 = [] := by
  simp [projectAutomaticReconnectAvailability, step, hSend]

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
対応する attempt で単一 ID の batch を選び、その間に他 event が挟まらず sendStarted まで
進んだ区間。これは完了した二遷移だけを切り出す局所関係で、未完了 prefix や scheduler
の公平性を含まない。
-/
def CompletedSingletonDispatchInterval
    (s : State) (id : EventId) (attempt : AttemptId) (t : State)
    (projectedObs : List Ensemble.Flow.Observation) : Prop :=
  attempt = s.nextAttempt ∧
    selectionEligible s ⟨[id], .scheduled, 0, none⟩ = true ∧
    ∃ middle scheduleObs startObs,
      transition s (.schedule ⟨[id], .scheduled, 0, none⟩) scheduleObs middle ∧
      transition middle (.sendStarted attempt) startObs t ∧
      projectedObs = projectObservations (scheduleObs ++ startObs)

/--
選択可能な一 batch を対応 attempt で選び、間を挟まず sendStarted まで進んだ区間。
batch は Flow の複数 schedule event には分解せず、開始時に出る一括 observation と比較する。
-/
def CompletedBatchDispatchInterval
    (s : State) (selection : Selection) (attempt : AttemptId) (t : State)
    (projectedObs : List Ensemble.Flow.Observation) : Prop :=
  attempt = s.nextAttempt ∧
    selection.cause = .scheduled ∧
    selectionEligible s selection = true ∧
    ∃ middle scheduleObs startObs,
      transition s (.schedule selection) scheduleObs middle ∧
      transition middle (.sendStarted attempt) startObs t ∧
      projectedObs = projectObservations (scheduleObs ++ startObs)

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

/-- 実行 stream 上で指定 ID を含み、guard を通った通常 selection が起きる時点。 -/
def CoreSelectsScheduledMember
    (run : CoreInfiniteExecution) (n : Nat) (id : EventId) : Prop :=
  ∃ selection,
    run.event n = .schedule selection ∧
    selection.cause = .scheduled ∧
    id ∈ selection.ids ∧
    selectionEligible (run.state n) selection = true

/-- 指定 ID を含み、現在の state で受理可能な通常 batch selection がある。 -/
def CoreScheduledSelectionEnabled (s : State) (id : EventId) : Prop :=
  ∃ selection,
    selection.cause = .scheduled ∧
    id ∈ selection.ids ∧
    selectionEligible s selection = true

/--
対象を含む通常 selection がまだ起きておらず、その間ずっと選択可能 batch が残ること。
eligibility は selection の前だけを扱う。selection 後は active lease のため Flow projection
上の `Eligible` が偽になるので、ここでは要件に含めない。
-/
def CoreSelectionEnabledUntilSelected
    (run : CoreInfiniteExecution) (n : Nat) (id : EventId) : Prop :=
  ∀ m, n ≤ m →
    (∀ k, n ≤ k → k < m → ¬ CoreSelectsScheduledMember run k id) →
    CoreScheduledSelectionEnabled (run.state m) id

/--
selection action に対する弱公平性。対象を含む通常 batch が選択可能なまま、
対象を含む selection がまだ起きていなければ、いつかそのような selection が起きる。
send 開始 event や dispatch 観測はこの前提に含めない。
-/
def CoreSelectionWeaklyFair
    (run : CoreInfiniteExecution) (id : EventId) : Prop :=
  ∀ n, CoreSelectionEnabledUntilSelected run n id →
    ∃ m, n ≤ m ∧ CoreSelectsScheduledMember run m id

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

/-- eligible な通常 selection は未使用 batch slot を選んでいる。 -/
theorem selectionEligible_scheduled_batchUnused
    (s : State) (selection : Selection)
    (hEligible : selectionEligible s selection = true)
    (hScheduled : selection.cause = .scheduled) :
    s.batchHistory selection.batch = none := by
  have hParts := hEligible
  simp only [selectionEligible, Bool.and_eq_true] at hParts
  rcases hParts with ⟨_, hCauseParts⟩
  rw [hScheduled] at hCauseParts
  simp only [Bool.and_eq_true] at hCauseParts
  simpa using hCauseParts.1.2

/-- eligible な通常 selection は非空・重複なしで、全 ID の item が存在する。 -/
theorem selectionEligible_scheduled_shape
    (s : State) (selection : Selection)
    (hEligible : selectionEligible s selection = true)
    (hScheduled : selection.cause = .scheduled) :
    selection.ids ≠ [] ∧ selection.ids.Nodup ∧
      ∀ id, id ∈ selection.ids → s.items id ≠ none := by
  have hParts := hEligible
  simp only [selectionEligible, Bool.and_eq_true] at hParts
  rcases hParts with ⟨hPrefix, hCauseParts⟩
  rcases hPrefix with ⟨hPrefix, hNodup⟩
  rcases hPrefix with ⟨hPrefix, hNonempty⟩
  have hCauseParts' := hCauseParts
  rw [hScheduled] at hCauseParts'
  simp only [Bool.and_eq_true] at hCauseParts'
  refine ⟨?_, ?_, ?_⟩
  · simpa using hNonempty
  · simpa using hNodup
  · intro id hMember
    have hItemEligible :
        selectionItemEligible s .scheduled id = true :=
      (List.all_eq_true.mp hCauseParts'.2) id hMember
    cases hItem : s.items id with
    | none =>
        simp [selectionItemEligible, itemEligible, hItem] at hItemEligible
    | some item =>
        simp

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
  | arrival kind id =>
      have hNext : (step s (.arrival kind id)).1.batchHistory = s.batchHistory := by
        simp only [step]
        split <;> rfl
      exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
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
      | setDispatchHold enabled =>
          have hNext : (step s (.operation (.setDispatchHold enabled))).1.batchHistory =
              s.batchHistory := by simp [step]
          exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | schedule selection =>
      by_cases hEligible : selectionEligible s selection
      · have hNext : (step s (.schedule selection)).1.batchHistory =
            s.batchHistory := by simp [step, hEligible]
        exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
      · have hNext : (step s (.schedule selection)).1.batchHistory =
            s.batchHistory := by simp [step, hEligible]
        exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | recoveryConfirm expectedAttemptId =>
      have hNext : (step s (.recoveryConfirm expectedAttemptId)).1.batchHistory =
          s.batchHistory :=
        (stepRecoveryConfirmPreservesCoreAttemptView s expectedAttemptId).2.2.1
      exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | inboxGate gateEvent =>
      have hNext : (step s (.inboxGate gateEvent)).1.batchHistory =
          s.batchHistory := (stepInboxGatePreservesCoreAttemptView s gateEvent).2.2.1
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
                      cases hCause : selection.cause <;>
                        simp [step, hActive, recordAutomaticBudgetUnit, hCause]
                    simp only [CoreBatchHistoryInvariant]
                    rw [hNext]
                    exact recordBatchStart_preserves_historyUnique
                      s selection activeAttempt hHistory hFresh
                  · have hNext : (step s (.sendStarted attempt)).1.batchHistory =
                        s.batchHistory := by simp [step, hActive, hMatch]
                    exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
  | sendResult attempt result =>
      cases hActive : s.active with
      | none =>
          have hNext : (step s (.sendResult attempt result)).1.batchHistory =
              s.batchHistory := by simp [step, hActive]
          exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              have hNext : (step s (.sendResult attempt result)).1.batchHistory =
                  s.batchHistory := by simp [step, hActive]
              exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
          | send activeAttempt selection started =>
              cases started with
              | false =>
                  have hNext : (step s (.sendResult attempt result)).1.batchHistory =
                      s.batchHistory := by simp [step, hActive]
                  exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
              | true =>
                  by_cases hMatch : activeAttempt = attempt
                  · subst attempt
                    have hNext :
                        (step s (.sendResult activeAttempt result)).1.batchHistory =
                          (recordBatchResult s selection.batch activeAttempt result).batchHistory := by
                      cases result <;> simp [step, hActive]
                    simp only [CoreBatchHistoryInvariant]
                    rw [hNext]
                    exact recordBatchResult_preserves_historyUnique
                      s selection.batch activeAttempt result hHistory
                  · have hNext : (step s (.sendResult attempt result)).1.batchHistory =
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
      cases hActive : s.active with
      | none =>
          have hNext : (step s (.automaticReconnectAvailability attempt success)).1.batchHistory =
              s.batchHistory := by simp [step, hActive]
          exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              have hNext : (step s (.automaticReconnectAvailability attempt success)).1.batchHistory =
                  s.batchHistory := by simp [step, hActive]
              exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
          | send activeAttempt selection started =>
              cases started with
              | false =>
                  have hNext : (step s (.automaticReconnectAvailability attempt success)).1.batchHistory =
                      s.batchHistory := by simp [step, hActive]
                  exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
              | true =>
                  by_cases hMatch : activeAttempt = attempt
                  · have hNext : (step s (.automaticReconnectAvailability attempt success)).1.batchHistory =
                        s.batchHistory := by simp [step, hActive, hMatch]
                    exact coreBatchHistoryInvariant_ofHistoryEq s _ hHistory hNext
                  · have hNext : (step s (.automaticReconnectAvailability attempt success)).1.batchHistory =
                        s.batchHistory := by simp [step, hActive, hMatch]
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
  | arrival kind id =>
      simp only [step]
      split <;> simpa [CoreBatchAttemptInvariant, AttemptLedgerBelow] using hInvariant
  | operation op =>
      cases op with
      | reconnect =>
          by_cases hCanStart : !s.stopped && s.active.isNone
          · rcases hInvariant with ⟨hBelow, _hActive⟩
            have hNext :
                (step s (.operation .reconnect)).1 =
                  { s with
                    active := some (.reconnect s.nextAttempt)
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
      | setDispatchHold enabled =>
          simpa [step, CoreBatchAttemptInvariant, AttemptLedgerBelow] using hInvariant
  | recoveryConfirm expectedAttemptId =>
      rcases stepRecoveryConfirmPreservesCoreAttemptView s expectedAttemptId with
        ⟨hActive, hNext, hHistory, hLast, hCompleted⟩
      exact coreBatchAttemptInvariant_ofAttemptViewEq s
        (step s (.recoveryConfirm expectedAttemptId)).1 hInvariant
        (by simpa [step] using hHistory)
        hLast hCompleted hNext hActive
  | inboxGate gateEvent =>
      rcases stepInboxGatePreservesCoreAttemptView s gateEvent with
        ⟨hActive, hNext, hHistory, hLast, hCompleted⟩
      exact coreBatchAttemptInvariant_ofAttemptViewEq s
        (step s (.inboxGate gateEvent)).1 hInvariant
        (by simpa [step] using hHistory)
        hLast hCompleted hNext hActive
  | schedule selection =>
      by_cases hEligible : selectionEligible s selection = true
      · rcases hInvariant with ⟨hBelow, _hActive⟩
        have hNext :
            (step s (.schedule selection)).1 =
              { s with
                active := some (.send s.nextAttempt selection false)
                nextAttempt := s.nextAttempt + 1 } := by
          simp [step, hEligible]
        rw [hNext]
        simp only [CoreBatchAttemptInvariant]
        refine ⟨?_, ?_⟩
        · exact attemptLedgerBelow_mono s s.nextAttempt (s.nextAttempt + 1)
            hBelow (Nat.le_succ _)
        · refine ⟨?_, ?_⟩
          · trivial
          · refine ⟨hBelow, ?_⟩
            intro hScheduled
            exact selectionEligible_scheduled_batchUnused s selection hEligible hScheduled
      · simpa [step, hEligible] using hInvariant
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
                          { recordAutomaticBudgetUnit
                              (recordBatchStart s selection activeAttempt) selection with
                            active := some (.send activeAttempt selection true) } := by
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
                    rw [recordAutomaticBudgetUnitPreservesNextAttempt]
                    rw [hBatchCounter]
                    have hBelowAfterStart :=
                      attemptLedgerBelow_recordBatchStart s selection activeAttempt
                        s.nextAttempt hBelow hAttemptLt
                    have hBelowAfterBudget :
                        AttemptLedgerBelow
                          (recordAutomaticBudgetUnit
                            (recordBatchStart s selection activeAttempt) selection)
                          s.nextAttempt := by
                      cases hCause : selection.cause <;>
                        simpa [AttemptLedgerBelow, recordAutomaticBudgetUnit, hCause] using
                          hBelowAfterStart
                    exact ⟨hBelowAfterBudget, hAttemptLt⟩
                  · simpa [step, hActive, hMatch] using hInvariant
  | sendResult attempt result =>
      cases hActive : s.active with
      | none =>
          simpa [step, hActive] using hInvariant
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              simpa [step, hActive] using hInvariant
          | send activeAttempt selection started =>
              cases started with
              | false =>
                  simpa [step, hActive] using hInvariant
              | true =>
                  by_cases hMatch : activeAttempt = attempt
                  · subst attempt
                    rcases hInvariant with ⟨hBelow, hActiveInvariant⟩
                    have hAttemptLt : activeAttempt < s.nextAttempt := by
                      simpa [hActive] using hActiveInvariant
                    have hBelow' :=
                      attemptLedgerBelow_recordBatchResult s selection.batch
                        activeAttempt s.nextAttempt result hBelow hAttemptLt
                    have hNext :
                        (step s (.sendResult activeAttempt result)).1 =
                          { recordBatchResult s selection.batch activeAttempt result with
                            active := none
                            attention := !(result == .completed)
                            attentionAttemptId :=
                              if result == .completed then none else some activeAttempt
                            stopGates :=
                              if result == .completed then
                                addStopGate
                                  (recordBatchResult s selection.batch activeAttempt result).stopGates
                                  ⟨selection.batch, .ackPending⟩
                              else if selection.cause == .operatorResend ||
                                  3 ≤ s.autoSendBudgetUnits selection.batch then
                                addStopGate
                                  (recordBatchResult s selection.batch activeAttempt result).stopGates
                                  ⟨selection.batch, .retryExhausted⟩
                              else
                                (recordBatchResult s selection.batch activeAttempt result).stopGates
                            sendResults := fun query =>
                              if query = activeAttempt then some result else s.sendResults query } := by
                      cases result <;> simp [step, hActive]
                    have hResultCounter :
                        (recordBatchResult s selection.batch activeAttempt result).nextAttempt =
                          s.nextAttempt := by
                      cases hRecord : s.batchHistory selection.batch <;>
                        simp [recordBatchResult, hRecord]
                    rw [hNext]
                    simp only [CoreBatchAttemptInvariant]
                    rw [hResultCounter]
                    exact ⟨hBelow', trivial⟩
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
                      { s with active := none, available := success } := by
                  simp [step, hActive, hMatch]
                rw [hNext]
                simp only [CoreBatchAttemptInvariant]
                exact ⟨by simpa [AttemptLedgerBelow] using hBelow, trivial⟩
              · simpa [step, hActive, hMatch] using hInvariant
  | automaticReconnectAvailability attempt success =>
      cases hActive : s.active with
      | none =>
          simpa [step, hActive] using hInvariant
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              simpa [step, hActive] using hInvariant
          | send activeAttempt selection started =>
              cases started with
              | false =>
                  simpa [step, hActive] using hInvariant
              | true =>
                  by_cases hMatch : activeAttempt = attempt
                  · refine coreBatchAttemptInvariant_ofAttemptViewEq
                      s (step s (.automaticReconnectAvailability attempt success)).1
                      hInvariant ?_ ?_ ?_ ?_ ?_
                    all_goals simp [step, hActive, hMatch]
                  · simpa [step, hActive, hMatch] using hInvariant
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
有効な schedule は allocator から未使用 attempt を lease し、その counter 以前の
batch/item attempt を保つ。scheduled batch の未使用 slot と recovery 元 record も、
lease が作られた時点で確認される。
-/
theorem coreBatchAttemptInvariant_afterSchedule
    (s : State) (selection : Selection)
    (hInvariant : CoreBatchAttemptInvariant s) :
    CoreBatchAttemptInvariant (step s (.schedule selection)).1 := by
  by_cases hEligible : selectionEligible s selection = true
  · rcases hInvariant with ⟨counterBelow, _⟩
    have hNext :
        (step s (.schedule selection)).1 =
          { s with
            active := some (.send s.nextAttempt selection false)
            nextAttempt := s.nextAttempt + 1 } := by
      simp [step, hEligible]
    rw [hNext]
    simp only [CoreBatchAttemptInvariant]
    refine ⟨?_, ?_⟩
    · exact attemptLedgerBelow_mono s s.nextAttempt (s.nextAttempt + 1)
        counterBelow (Nat.le_succ _)
    · refine ⟨?_, ?_⟩
      · trivial
      · refine ⟨counterBelow, ?_⟩
        intro hScheduled
        exact selectionEligible_scheduled_batchUnused s selection hEligible hScheduled
  · simpa [step, hEligible] using hInvariant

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
  | arrival kind id =>
      simp only [step]
      split <;> simp
  | operation op =>
      cases op with
      | reconnect =>
          simp [step, hLease]
      | recoveryContinue =>
          simp [step, stepRecoveryConfirm, hLease]
      | setDispatchHold enabled =>
          simp [step]
  | recoveryConfirm expectedAttemptId =>
      simp [step, stepRecoveryConfirm, hLease]
  | inboxGate gateEvent =>
      rcases stepInboxGatePreservesCoreAttemptView s gateEvent with
        ⟨hActive, hNext, hHistory, hLast, hCompleted⟩
      exact ⟨hHistory, hLast, hCompleted, hNext, hActive⟩
  | schedule nextSelection =>
      simp [step, selectionEligible, hLease]
  | sendStarted startedAttempt =>
      by_cases hMatch : startedAttempt = attempt
      · subst startedAttempt
        exact False.elim (hNoStart rfl)
      · have hNe : attempt ≠ startedAttempt := Ne.symm hMatch
        simp [step, hLease, hNe]
  | sendResult resultAttempt result =>
      simp [step, hLease]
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
            · simp [hPending]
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
    (hPresent : s.items id ≠ none) :
    (step s event).1.items id = s.items id := by
  cases event with
  | arrival kind arrivedId =>
      by_cases hSame : arrivedId = id
      · subst arrivedId
        simp [step, hPresent]
      · have hDifferent : id ≠ arrivedId := Ne.symm hSame
        simp only [step]
        split <;> simp [hDifferent]
  | operation op =>
      cases op <;> simp [step, stepRecoveryConfirm, hLease]
  | recoveryConfirm expectedAttemptId =>
      simp [step, stepRecoveryConfirm, hLease]
  | inboxGate gateEvent =>
      have hItems := stepInboxGatePreservesItems s gateEvent
      simpa [step] using congrFun hItems id
  | schedule nextSelection =>
      simp [step, selectionEligible, hLease]
  | sendStarted startedAttempt =>
      by_cases hMatch : startedAttempt = attempt
      · subst startedAttempt
        exact False.elim (hNoStart rfl)
      · have hNe : attempt ≠ startedAttempt := Ne.symm hMatch
        simp [step, hLease, hNe]
  | sendResult resultAttempt result =>
      simp [step, hLease]
  | reconnectResult reconnectAttempt success =>
      simp [step, hLease]
  | automaticReconnectAvailability callbackAttempt success =>
      simp [step, hLease]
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
batch history・lastAttempt・completed と衝突しない。arrival、hold、discard、reconnect、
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

/-- 混在 batch の初回 dispatch と recovery の具体的な有限 trace。 -/
theorem mixedBatchRecoveryTrace :
    CoreRun transition initialState
      [ (.arrival .operatorInput 101,
          observations (step initialState (.arrival .operatorInput 101)).2)
      , (.arrival .worker 202,
          observations (step mixedTraceAfterInput (.arrival .worker 202)).2)
      , (.schedule mixedInitialSelection,
          observations (step mixedTraceAfterWorker
            (.schedule mixedInitialSelection)).2)
      , (.sendStarted 0,
          observations (step mixedTraceAfterInitialSchedule (.sendStarted 0)).2)
      , (.sendResult 0 .unknown,
          observations (step mixedTraceAfterInitialStart (.sendResult 0 .unknown)).2)
      , (.operation .recoveryContinue,
          observations (step mixedTraceAfterUnknown
            (.operation .recoveryContinue)).2)
      , (.schedule mixedTraceRecoverySelection,
          observations (step mixedTraceAfterContinue
            (.schedule mixedTraceRecoverySelection)).2)
      , (.sendStarted 1,
          observations (step mixedTraceAfterRecoverySchedule (.sendStarted 1)).2)
      ]
      mixedTraceAfterRecoveryStart ∧
    List.Perm
      (projectObservations
        (observations (step mixedTraceAfterRecoverySchedule (.sendStarted 1)).2))
      (Ensemble.Flow.BatchMemberObservations mixedRecoveryMembers 1) ∧
    mixedTraceAfterRecoveryStart.items 101 = some ⟨.operatorInput, .dispatched⟩ ∧
    mixedTraceAfterRecoveryStart.items 202 = some ⟨.worker, .dispatched⟩ ∧
    mixedTraceAfterRecoveryStart.lastAttempt 101 = some 1 ∧
    mixedTraceAfterRecoveryStart.lastAttempt 202 = some 1 ∧
    mixedTraceAfterRecoveryStart.batchHistory 7 =
      some ⟨7, mixedRecoveryMembers,
        [ { attempt := 0, origin := .initialSend, result := some .unknown }
        , { attempt := 1, origin := .processRestartRecovery, result := none }
        ]⟩ := by
  have hInitialEligible :
      selectionEligible mixedTraceAfterWorker mixedInitialSelection = true := by
    decide
  have hRecoveryEligible :
      selectionEligible mixedTraceAfterContinue mixedTraceRecoverySelection = true := by
    decide
  have hRun :
      CoreRun transition initialState
        [ (.arrival .operatorInput 101,
            observations (step initialState (.arrival .operatorInput 101)).2)
        , (.arrival .worker 202,
            observations (step mixedTraceAfterInput (.arrival .worker 202)).2)
        , (.schedule mixedInitialSelection,
            observations (step mixedTraceAfterWorker
              (.schedule mixedInitialSelection)).2)
        , (.sendStarted 0,
            observations (step mixedTraceAfterInitialSchedule (.sendStarted 0)).2)
        , (.sendResult 0 .unknown,
            observations (step mixedTraceAfterInitialStart (.sendResult 0 .unknown)).2)
        , (.operation .recoveryContinue,
            observations (step mixedTraceAfterUnknown
              (.operation .recoveryContinue)).2)
        , (.schedule mixedTraceRecoverySelection,
            observations (step mixedTraceAfterContinue
              (.schedule mixedTraceRecoverySelection)).2)
        , (.sendStarted 1,
            observations (step mixedTraceAfterRecoverySchedule (.sendStarted 1)).2)
        ]
        mixedTraceAfterRecoveryStart := by
    have h1 :
        transition initialState (.arrival .operatorInput 101)
          (observations (step initialState (.arrival .operatorInput 101)).2)
          mixedTraceAfterInput := by
      simp [transition, mixedTraceAfterInput]
    have h2 :
        transition mixedTraceAfterInput (.arrival .worker 202)
          (observations (step mixedTraceAfterInput (.arrival .worker 202)).2)
          mixedTraceAfterWorker := by
      simp [transition, mixedTraceAfterWorker]
    have h3 :
        transition mixedTraceAfterWorker (.schedule mixedInitialSelection)
          (observations (step mixedTraceAfterWorker
            (.schedule mixedInitialSelection)).2)
          mixedTraceAfterInitialSchedule := by
      simp [transition, mixedTraceAfterInitialSchedule]
    have h4 :
        transition mixedTraceAfterInitialSchedule (.sendStarted 0)
          (observations (step mixedTraceAfterInitialSchedule (.sendStarted 0)).2)
          mixedTraceAfterInitialStart := by
      simp [transition, mixedTraceAfterInitialStart]
    have h5 :
        transition mixedTraceAfterInitialStart (.sendResult 0 .unknown)
          (observations (step mixedTraceAfterInitialStart
            (.sendResult 0 .unknown)).2)
          mixedTraceAfterUnknown := by
      simp [transition, mixedTraceAfterUnknown]
    have h6 :
        transition mixedTraceAfterUnknown (.operation .recoveryContinue)
          (observations (step mixedTraceAfterUnknown
            (.operation .recoveryContinue)).2)
          mixedTraceAfterContinue := by
      simp [transition, mixedTraceAfterContinue]
    have h7 :
        transition mixedTraceAfterContinue
          (.schedule mixedTraceRecoverySelection)
          (observations (step mixedTraceAfterContinue
            (.schedule mixedTraceRecoverySelection)).2)
          mixedTraceAfterRecoverySchedule := by
      simp [transition, mixedTraceAfterRecoverySchedule]
    have h8 :
        transition mixedTraceAfterRecoverySchedule (.sendStarted 1)
          (observations (step mixedTraceAfterRecoverySchedule (.sendStarted 1)).2)
          mixedTraceAfterRecoveryStart := by
      simp [transition, mixedTraceAfterRecoveryStart]
    exact CoreRun.cons h1 (CoreRun.cons h2 (CoreRun.cons h3
      (CoreRun.cons h4 (CoreRun.cons h5 (CoreRun.cons h6
        (CoreRun.cons h7 (CoreRun.cons h8 (CoreRun.nil _))))))))
  refine ⟨hRun, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · decide
  · decide
  · decide
  · decide
  · decide
  · decide

/-- 有限 trace に対象 attempt の sendResult が現れないこと。 -/
def NoSendResultFor
    (trace : List (Event × List CoreObservation)) (attempt : AttemptId) : Prop :=
  ∀ entry, entry ∈ trace → ∀ result, entry.1 ≠ .sendResult attempt result

/--
対応 attempt の sendResult を含まない有限 prefix では、active send の lease 所有権が
attempt / batch とともに残る。途中の arrival、hold、discard、reconnect、tick、shutdown
を除外しない。sendStarted の前後は問わず、sendResult による終了だけを区間境界とする。
-/
theorem activeSendLeasePreservedAlongRun
    (s t : State) (trace : List (Event × List CoreObservation))
    (attempt : AttemptId) (selection : Selection)
    (hrun : CoreRun transition s trace t)
    (hLease : OwnsSendLease s attempt selection)
    (hNoResult : NoSendResultFor trace attempt) :
    OwnsSendLease t attempt selection := by
  induction hrun generalizing attempt selection with
  | nil =>
      exact hLease
  | @cons s middle t event obs rest hstep hrest ih =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, _⟩
      rcases hLease with ⟨started, hLease⟩
      have hNoHeadResult : ∀ result, event ≠ .sendResult attempt result := by
        intro result
        exact hNoResult (event, obs) (by simp) result
      have hMiddleLease :=
        activeSendLeasePreservedWhenNoResult
          s event attempt selection started hLease hNoHeadResult
      have hNoTailResult : NoSendResultFor rest attempt := by
        intro entry hEntry result
        exact hNoResult entry (List.mem_cons_of_mem _ hEntry) result
      exact ih attempt selection hMiddleLease hNoTailResult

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

/-- reachable な未開始 send lease の attempt は Flow ledger と未完了 ID に対して fresh である。 -/
theorem reachableActiveSendLeaseAttemptFresh
    (s : State) (attempt : AttemptId) (selection : Selection)
    (hReachable : CoreReachable (fun state => state = initialState) transition s)
    (hLease : s.active = some (.send attempt selection false)) :
    Ensemble.Flow.BatchAttemptFreshInFlowState
        (projectBatchLedgerState s) attempt ∧
      ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded s.batchHistory attempt :=
  activeSendLeaseAttemptFresh s attempt selection
    (coreBatchAttemptInvariant_reachable s hReachable) hLease

/-- restart recovery の eligibility 条件は直近 unknown source を要求する。 -/
theorem batchSourceEligible_restartRecovery_unknown
    (record : Ensemble.Vocabulary.BatchRecord) (source : AttemptId)
    (hEligible : batchSourceEligible .restartRecovery record source = true) :
    Ensemble.Flow.LastUnknownBatchAttemptNotOperatorResend record source := by
  unfold batchSourceEligible at hEligible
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

/-- operator resend eligibility は unknown または失敗した operator resend を source にする。 -/
theorem batchSourceEligible_operatorResend_sourceAllowed
    (record : Ensemble.Vocabulary.BatchRecord) (source : AttemptId)
    (hEligible : batchSourceEligible .operatorResend record source = true) :
    Ensemble.Shared.BatchLedger.LastUnknownBatchAttempt record source ∨
      Ensemble.Shared.BatchLedger.LastFailedOperatorResendBatchAttempt record source := by
  unfold batchSourceEligible at hEligible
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
                  left
                  refine ⟨prior, .initialSend, ?_⟩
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
                  left
                  refine ⟨prior, .processRestartRecovery, ?_⟩
                  simpa [hAttempt] using hAttempts
      | operatorResend =>
          cases result with
          | none => simp [hLast] at hEligible
          | some result =>
              cases result with
              | completed => simp [hLast] at hEligible
              | failed =>
                  have hAttempt : entryAttempt = source := by
                    simpa [hLast] using hEligible
                  right
                  refine ⟨prior, ?_⟩
                  simpa [hAttempt] using hAttempts
              | unknown =>
                  have hAttempt : entryAttempt = source := by
                    simpa [hLast] using hEligible
                  left
                  refine ⟨prior, .operatorResend, ?_⟩
                  simpa [hAttempt] using hAttempts

/--
recovery / resend selection の eligible 条件から元 record の identity、全 membership、
source attempt と全 member の現在状態を取り出す。耐久復元の正しさは述べない。
-/
theorem selectionEligible_recoveryBatchFacts
    (s : State) (selection : Selection)
    (hEligible : selectionEligible s selection = true)
    (hRecovery :
      selection.cause = .restartRecovery ∨ selection.cause = .operatorResend) :
    ∃ source record,
      selection.sourceAttempt = some source ∧
      s.batchHistory selection.batch = some record ∧
      record.id = selection.batch ∧
      selection.ids = record.members.map (·.id) ∧
      Ensemble.Shared.BatchLedger.ValidBatchMembers record.members ∧
      batchSourceEligible selection.cause record source = true ∧
      ∀ member, member ∈ record.members →
        s.items member.id = some ⟨member.kind, .dispatched⟩ ∧
        s.lastAttempt member.id = some source := by
  have hParts := hEligible
  simp only [selectionEligible, Bool.and_eq_true] at hParts
  rcases hParts with ⟨hPrefix, hCausePart⟩
  have hIdsShape : selection.ids ≠ [] ∧ selection.ids.Nodup := by
    rcases hPrefix with ⟨hPrefix, hNodup⟩
    rcases hPrefix with ⟨_, hNonempty⟩
    exact ⟨by simpa using hNonempty, by simpa using hNodup⟩
  cases hCause : selection.cause with
  | scheduled =>
      have hFalse : False := by
        rcases hRecovery with hRestart | hResend
        · simp [hCause] at hRestart
        · simp [hCause] at hResend
      exact False.elim hFalse
  | restartRecovery =>
      have hBranch :
          batchRecoverySelectionEligible s selection .restartRecovery = true := by
        simpa [hCause] using hCausePart
      unfold batchRecoverySelectionEligible at hBranch
      cases hSource : selection.sourceAttempt with
      | none =>
          simp [hSource] at hBranch
      | some source =>
          cases hRecord : s.batchHistory selection.batch with
          | none =>
              simp [hSource, hRecord] at hBranch
          | some record =>
              simp only [hSource, hRecord, Bool.and_eq_true] at hBranch
              rcases hBranch with ⟨hBase, hMembersBool⟩
              rcases hBase with ⟨hIdentityAndIds, hSourceEligible⟩
              rcases hIdentityAndIds with ⟨hIdentityBool, hIdsBool⟩
              have hIdentity : record.id = selection.batch := by
                simpa using hIdentityBool
              have hIds : record.members.map (·.id) = selection.ids := by
                simpa using hIdsBool
              have hMembersValid : Ensemble.Shared.BatchLedger.ValidBatchMembers record.members := by
                constructor
                · intro hEmpty
                  apply hIdsShape.1
                  have hSelectionEmpty : selection.ids = [] :=
                    hIds.symm.trans (by simp [hEmpty])
                  exact hSelectionEmpty
                · change (record.members.map (·.id)).Nodup
                  rw [hIds]
                  exact hIdsShape.2
              have hMemberFacts :
                  ∀ member, member ∈ record.members →
                    s.items member.id = some ⟨member.kind, .dispatched⟩ ∧
                    s.lastAttempt member.id = some source := by
                intro member hMember
                have hFacts := (List.all_eq_true.mp hMembersBool) member hMember
                simp only [Bool.and_eq_true] at hFacts
                exact ⟨by simpa using hFacts.1.1, by simpa using hFacts.1.2⟩
              refine ⟨source, record, rfl, rfl, hIdentity,
                hIds.symm, hMembersValid, hSourceEligible, hMemberFacts⟩
  | operatorResend =>
      have hBranch :
          batchRecoverySelectionEligible s selection .operatorResend = true := by
        simpa [hCause] using hCausePart
      unfold batchRecoverySelectionEligible at hBranch
      cases hSource : selection.sourceAttempt with
      | none =>
          simp [hSource] at hBranch
      | some source =>
          cases hRecord : s.batchHistory selection.batch with
          | none =>
              simp [hSource, hRecord] at hBranch
          | some record =>
              simp only [hSource, hRecord, Bool.and_eq_true] at hBranch
              rcases hBranch with ⟨hBase, hMembersBool⟩
              rcases hBase with ⟨hIdentityAndIds, hSourceEligible⟩
              rcases hIdentityAndIds with ⟨hIdentityBool, hIdsBool⟩
              have hIdentity : record.id = selection.batch := by
                simpa using hIdentityBool
              have hIds : record.members.map (·.id) = selection.ids := by
                simpa using hIdsBool
              have hMembersValid : Ensemble.Shared.BatchLedger.ValidBatchMembers record.members := by
                constructor
                · intro hEmpty
                  apply hIdsShape.1
                  have hSelectionEmpty : selection.ids = [] :=
                    hIds.symm.trans (by simp [hEmpty])
                  exact hSelectionEmpty
                · change (record.members.map (·.id)).Nodup
                  rw [hIds]
                  exact hIdsShape.2
              have hMemberFacts :
                  ∀ member, member ∈ record.members →
                    s.items member.id = some ⟨member.kind, .dispatched⟩ ∧
                    s.lastAttempt member.id = some source := by
                intro member hMember
                have hFacts := (List.all_eq_true.mp hMembersBool) member hMember
                simp only [Bool.and_eq_true] at hFacts
                exact ⟨by simpa using hFacts.1.1, by simpa using hFacts.1.2⟩
              refine ⟨source, record, rfl, rfl, hIdentity,
                hIds.symm, hMembersValid, hSourceEligible, hMemberFacts⟩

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
  | arrival kind arrivedId =>
      simp only [step]
      split <;> simp [observations]
  | operation op =>
      cases op with
      | reconnect => simp [step, observations, hLease]
      | recoveryContinue => simp [step, stepRecoveryConfirm, observations, hLease]
      | setDispatchHold enabled => simp [step, observations]
  | recoveryConfirm expectedAttemptId =>
      simp [step, stepRecoveryConfirm, observations, hLease]
  | inboxGate gateEvent =>
      cases gateEvent with
      | sizePreflightBlocked batch =>
          simp [step, stepInboxGate, observations, hLease]
      | deliveryAckResult batch committed =>
          by_cases hGate : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates
          · cases committed with
            | false => simp [step, stepInboxGate, observations, hGate]
            | true => simp [step, stepInboxGate, observations, hGate]
          · simp [step, stepInboxGate, observations, hGate]
      | discardRequested batch kind ids =>
          by_cases hAck : kind == .ackPending
          · simp [step, stepInboxGate, observations, hAck]
          · by_cases hGate : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
            · by_cases hPending : s.pendingDiscard.isSome
              · simp [step, stepInboxGate, observations, hAck, hGate, hPending]
              · simp [step, stepInboxGate, observations, hAck, hGate, hPending]
            · simp [step, stepInboxGate, observations, hAck, hGate]
      | discardResult batch kind ids committed =>
          by_cases hPending : s.pendingDiscard = some (batch, kind)
          · by_cases hGate : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
            · by_cases hCommitted : committed
              · simp [step, stepInboxGate, observations, hPending, hGate, hCommitted]
              · simp [step, stepInboxGate, observations, hPending, hGate, hCommitted]
            · simp [step, stepInboxGate, observations, hPending, hGate]
          · simp [step, stepInboxGate, observations, hPending]
  | schedule nextSelection =>
      simp [step, observations, selectionEligible, hLease]
  | sendStarted startedAttempt =>
      by_cases hMatch : startedAttempt = attempt
      · subst startedAttempt
        exact False.elim (hNoStart rfl)
      · have hNe : attempt ≠ startedAttempt := Ne.symm hMatch
        simp [step, observations, hLease, hNe]
  | sendResult resultAttempt result =>
      simp [step, observations, hLease]
  | reconnectResult reconnectAttempt success =>
      simp [step, observations, hLease]
  | automaticReconnectAvailability callbackAttempt success =>
      simp [step, observations, hLease]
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
  | arrival arrivedKind arrivedId =>
      by_cases hSame : arrivedId = id
      · subst arrivedId
        change s.items id = some ⟨kind, .pending⟩ at hPending
        have hNotNone : (s.items id == none) = false := by
          rw [hPending]
          rfl
        have hFalse : False := by
          simp [step, hNotNone] at hChanged
        exact hFalse.elim
      · have hSameItems : (step s (.arrival arrivedKind arrivedId)).1.items id =
            s.items id := by
          by_cases hStopped : s.stopped
          · simp [step, hStopped]
          · by_cases hEmpty : s.items arrivedId == none
            · simp [step, hStopped, hEmpty, Ne.symm hSame]
            · simp [step, hStopped, hEmpty]
        exact False.elim (hChanged hSameItems)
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
      | setDispatchHold enabled =>
          have hSame :
              (step s (.operation (.setDispatchHold enabled))).1.items id =
                s.items id := by
            simp [step]
          exact (hChanged hSame).elim
  | recoveryConfirm expectedAttemptId =>
      have hSame :
          (step s (.recoveryConfirm expectedAttemptId)).1.items id = s.items id := by
        simpa [step] using
          congrFun
            (stepRecoveryConfirmPreservesItemsAndHasNoEffects s expectedAttemptId).1 id
      exact (hChanged hSame).elim
  | inboxGate gateEvent =>
      have hItems := stepInboxGatePreservesItems s gateEvent
      have hSame : (step s (.inboxGate gateEvent)).1.items id = s.items id := by
        simpa [step] using congrFun hItems id
      exact (hChanged hSame).elim
  | schedule selection =>
      by_cases hEligible : selectionEligible s selection
      · have hSame : (step s (.schedule selection)).1.items id = s.items id := by
          simp [step, hEligible]
        exact (hChanged hSame).elim
      · have hSame : (step s (.schedule selection)).1.items id = s.items id := by
          simp [step, hEligible]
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
                            recordAutomaticBudgetUnit,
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
                              recordAutomaticBudgetUnit,
                              recordDispatchCausePreservesItems, hSource, hRecord]
                        exact (hChanged hSame).elim
                    | operatorResend =>
                        have hSame :
                            (step s (.sendStarted activeAttempt)).1.items id = s.items id := by
                          cases hSource : selection.sourceAttempt <;>
                            cases hRecord : s.batchHistory selection.batch <;>
                            simp [step, hActive, hCause, recordBatchStart,
                              recordAutomaticBudgetUnit,
                              recordDispatchCausePreservesItems, hSource, hRecord]
                        exact (hChanged hSame).elim
                  · simp [step, hActive, hMatch] at hChanged
          | reconnect activeAttempt =>
              simp [step, hActive] at hChanged
  | sendResult attempt result =>
      cases hActive : s.active with
      | none =>
          have hSame : (step s (.sendResult attempt result)).1.items id = s.items id := by
            simp [step, hActive]
          exact (hChanged hSame).elim
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              have hSame :
                  (step s (.sendResult attempt result)).1.items id = s.items id := by
                simp [step, hActive]
              exact (hChanged hSame).elim
          | send activeAttempt selection started =>
              cases started with
              | false =>
                  have hSame :
                      (step s (.sendResult attempt result)).1.items id = s.items id := by
                    simp [step, hActive]
                  exact (hChanged hSame).elim
              | true =>
                  by_cases hMatch : activeAttempt = attempt
                  · have hSame :
                        (step s (.sendResult attempt result)).1.items id = s.items id := by
                      cases result <;>
                        cases hRecord : s.batchHistory selection.batch <;>
                        simp [step, hActive, hMatch, recordBatchResult, hRecord]
                    exact (hChanged hSame).elim
                  · have hSame :
                        (step s (.sendResult attempt result)).1.items id = s.items id := by
                      simp [step, hActive, hMatch]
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
            s.items id := by
        cases hActive : s.active with
        | none =>
            simp [step, hActive]
        | some active =>
            cases active with
            | reconnect activeAttempt =>
                simp [step, hActive]
            | send activeAttempt selection started =>
                cases started with
                | false =>
                    simp [step, hActive]
                | true =>
                    by_cases hMatch : activeAttempt = attempt <;>
                      simp [step, hActive, hMatch]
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

/-- accepted 観測を出す一段遷移の直後には、同じ kind の item が pending である。 -/
theorem acceptedObservationLeavesPending
    (s t : State) (event : Event) (obs : List CoreObservation)
    (id : EventId) (kind : ItemKind)
    (hstep : transition s event obs t)
    (hAccepted : .flow (.accepted id kind) ∈ obs) :
    CorePending t id kind := by
  cases event with
  | arrival arrivedKind arrivedId =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      by_cases hAccept : !s.stopped && s.items arrivedId == none
      · have hAcceptCondition : s.stopped = false ∧ s.items arrivedId = none := by
          simpa using hAccept
        have hIdentity : id = arrivedId ∧ kind = arrivedKind := by
          simpa [step, hAcceptCondition, observations] using hAccepted
        rcases hIdentity with ⟨hKind, hId⟩
        subst arrivedId
        subst arrivedKind
        simp [CorePending, step, hAcceptCondition]
      · have hNotAccept : ¬ (s.stopped = false ∧ s.items arrivedId = none) := by
          simpa using hAccept
        simp [step, hNotAccept, observations] at hAccepted
  | operation op =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      cases op with
      | reconnect =>
          by_cases hCanStart : !s.stopped && s.active.isNone <;>
            simp [step, observations, hCanStart] at hAccepted
      | recoveryContinue =>
          have hEffects :
              (step s (.operation .recoveryContinue)).2 = [] := by
            simpa [step] using
              (stepRecoveryConfirmPreservesItemsAndHasNoEffects s none).2
          rw [hEffects] at hAccepted
          simp [observations] at hAccepted
      | setDispatchHold enabled =>
          simp [step, observations] at hAccepted
  | recoveryConfirm expectedAttemptId =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      have hEffects :
          (step s (.recoveryConfirm expectedAttemptId)).2 = [] := by
        simpa [step] using
          (stepRecoveryConfirmPreservesItemsAndHasNoEffects
            s expectedAttemptId).2
      rw [hEffects] at hAccepted
      simp [observations] at hAccepted
  | inboxGate gateEvent =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      cases gateEvent with
      | sizePreflightBlocked batch =>
          simp [step, stepInboxGate, observations] at hAccepted
      | deliveryAckResult batch committed =>
          by_cases hGate : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates
          · by_cases hCommitted : committed <;>
              simp [step, stepInboxGate, observations, hGate, hCommitted] at hAccepted
          · simp [step, stepInboxGate, observations, hGate] at hAccepted
      | discardRequested batch discardKind ids =>
          by_cases hAck : discardKind == .ackPending
          · simp [step, stepInboxGate, observations, hAck] at hAccepted
          · by_cases hGate : (⟨batch, discardKind⟩ : StopGate) ∈ s.stopGates
            · by_cases hPending : s.pendingDiscard.isSome <;>
                simp [step, stepInboxGate, observations, hAck, hGate, hPending] at hAccepted
            · simp [step, stepInboxGate, observations, hAck, hGate] at hAccepted
      | discardResult batch discardKind ids committed =>
          by_cases hPending : s.pendingDiscard = some (batch, discardKind)
          · by_cases hGate : (⟨batch, discardKind⟩ : StopGate) ∈ s.stopGates
            · by_cases hCommitted : committed <;>
                simp [step, stepInboxGate, observations, hPending, hGate, hCommitted] at hAccepted
            · simp [step, stepInboxGate, observations, hPending, hGate] at hAccepted
          · simp [step, stepInboxGate, observations, hPending] at hAccepted
  | schedule selection =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      by_cases hEligible : selectionEligible s selection <;>
        simp [step, observations, hEligible] at hAccepted
  | sendStarted attempt =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      cases hActive : s.active with
      | none =>
          simp [step, observations, hActive] at hAccepted
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              simp [step, observations, hActive] at hAccepted
          | send activeAttempt selection started =>
              cases started with
              | true =>
                  simp [step, observations, hActive] at hAccepted
              | false =>
                  by_cases hMatch : activeAttempt = attempt
                  · subst attempt
                    have hNoAccepted :
                        .flow (.accepted id kind) ∉
                          observations (dispatchStartedEffects s selection activeAttempt) := by
                      change .flow (.accepted id kind) ∉
                        observations
                          ((dispatchStartedObservations s selection activeAttempt).map
                            Effect.observation)
                      rw [observations_observationMap]
                      simp [dispatchStartedObservations]
                    have hAccepted' := by
                      simpa [step, hActive] using hAccepted
                    exact False.elim (hNoAccepted hAccepted')
                  · simp [step, observations, hActive, hMatch] at hAccepted
  | sendResult attempt result =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      cases hActive : s.active with
      | none =>
          simp [step, observations, hActive] at hAccepted
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              simp [step, observations, hActive] at hAccepted
          | send activeAttempt selection started =>
              cases started with
              | false =>
                  simp [step, observations, hActive] at hAccepted
              | true =>
                  by_cases hMatch : activeAttempt = attempt <;>
                    cases result <;>
                      by_cases hRetry :
                        selection.cause == .operatorResend ||
                          3 ≤ s.autoSendBudgetUnits selection.batch <;>
                      simp [step, observations, hActive, hMatch, hRetry] at hAccepted
  | reconnectResult attempt success =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      cases hActive : s.active with
      | none =>
          simp [step, observations, hActive] at hAccepted
      | some active =>
          cases active with
          | send activeAttempt selection started =>
              simp [step, observations, hActive] at hAccepted
          | reconnect activeAttempt =>
              by_cases hMatch : activeAttempt = attempt <;>
                simp [step, observations, hActive, hMatch] at hAccepted
  | automaticReconnectAvailability attempt success =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      cases hActive : s.active with
      | none =>
          simp [step, observations, hActive] at hAccepted
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              simp [step, observations, hActive] at hAccepted
          | send activeAttempt selection started =>
              cases started with
              | false =>
                  simp [step, observations, hActive] at hAccepted
              | true =>
                  by_cases hMatch : activeAttempt = attempt <;>
                    simp [step, observations, hActive, hMatch] at hAccepted
  | discard discardedId =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      cases hActive : s.active with
      | none =>
          cases hItem : s.items discardedId with
          | none =>
              simp [step, observations, hActive, hItem] at hAccepted
          | some item =>
              by_cases hPending : item.status == .pending <;>
                simp [step, observations, hActive, hItem, hPending] at hAccepted
      | some active =>
          cases active with
          | reconnect activeAttempt =>
              cases hItem : s.items discardedId with
              | none =>
                  simp [step, observations, hActive, hItem] at hAccepted
              | some item =>
                  by_cases hPending : item.status == .pending <;>
                    simp [step, observations, hActive, hItem, hPending] at hAccepted
          | send activeAttempt selection started =>
              by_cases hSelected : discardedId ∈ selection.ids
              · simp [step, observations, hActive, hSelected] at hAccepted
              · cases hItem : s.items discardedId with
                | none =>
                    simp [step, observations, hActive, hSelected, hItem] at hAccepted
                | some item =>
                    by_cases hPending : item.status == .pending <;>
                      simp [step, observations, hActive, hSelected, hItem, hPending]
                        at hAccepted
  | tick time =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      simp [step, observations] at hAccepted
  | shutdown =>
      simp only [transition] at hstep
      rcases hstep with ⟨rfl, hobs⟩
      subst obs
      simp [step, observations] at hAccepted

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

/--
受理観測後から dispatch または明示破棄まで、同じ kind の項目が core state に残る。
item status と観測の対応は `Flow.Spec.AcceptedEventRetained` と同じだが、抽象 Flow event
trace への完全な射影は別途の論点として残す。
-/
def CoreAcceptedEventRetained (initial : State → Prop) : Prop :=
  ∀ s t u event obs trace id kind,
    CoreReachable initial transition s →
    transition s event obs t →
    .flow (.accepted id kind) ∈ obs →
    CoreRun transition t trace u →
    ¬ CoreDispatched trace id →
    ¬ CoreObserved trace (.flow (.discarded id)) →
    CorePending u id kind

/-- Flow の AcceptedEventRetained を core trace 上の状態保持として証明する。 -/
theorem acceptedEventRetained (initial : State → Prop) :
    CoreAcceptedEventRetained initial := by
  intro s t u event obs trace id kind _ hstep hAccepted hrun hNoDispatch hNoDiscard
  have hPending : CorePending t id kind :=
    acceptedObservationLeavesPending s t event obs id kind hstep hAccepted
  exact pendingPreservedAlongRun t u trace id kind hrun hPending hNoDispatch hNoDiscard

/-- Flow の NoEventLoss を有限 core trace 上で証明する。 -/
theorem noEventLoss (initial : State → Prop) : CoreNoEventLoss initial := by
  intro s trace t id kind _ hPending hrun hNoDispatch hNoDiscard
  exact pendingPreservedAlongRun s t trace id kind hrun hPending hNoDispatch hNoDiscard

/--
conductor の recovery / dispatch-hold / reconnect 操作について、Flow の
`CoreReleaseIndependent` が要求する該当 field の独立性を検査する。operator 専用操作は
別 core の対象なので、この述語には含めない。
-/
def CoreReleaseIndependent : Prop :=
  ∀ s t obs op,
    transition s (.operation op) obs t →
    (op = .recoveryContinue ∨ op = .reconnect ∨ op = .setDispatchHold false) →
    let before := projectState s
    let after := projectState t
    after.retry = before.retry ∧
    after.frozen = before.frozen ∧
    (op ≠ .setDispatchHold false → after.held = before.held) ∧
    (op ≠ .reconnect →
      after.lease = before.lease ∧
      after.pendingReconnects = before.pendingReconnects) ∧
    (op = .recoveryContinue →
      after.reportHold = before.reportHold ∧
      after.conversationHold = before.conversationHold ∧
      after.dispatchHold = before.dispatchHold ∧
      after.available = before.available) ∧
    (op = .setDispatchHold false →
      after.reportHold = before.reportHold ∧
      after.conversationHold = before.conversationHold ∧
      after.available = before.available ∧
      after.attention = before.attention) ∧
    (op = .reconnect →
      after.reportHold = before.reportHold ∧
      after.conversationHold = before.conversationHold ∧
      after.dispatchHold = before.dispatchHold ∧
      after.attention = before.attention)

/-- schedule は action を返すだけで、dispatch 観測を出さない。 -/
theorem scheduleDoesNotDispatch (s : State) (selection : Selection) :
    ∀ id attempt,
      .flow (.dispatched id attempt) ∉
        observations (step s (.schedule selection)).2 := by
  intro id attempt
  by_cases hEligible : selectionEligible s selection
  · simp [step, observations, hEligible]
  · simp [step, observations, hEligible]

/-- 単一 ID の選択可能 batch は Flow state 上でも dispatch 可能である。 -/
theorem singletonSelectionProjectsEligible
    (s : State) (batch : Ensemble.Vocabulary.BatchId) (id : EventId)
    (hEligible : selectionEligible s ⟨[id], .scheduled, batch, none⟩ = true) :
    Ensemble.Flow.Eligible (projectState s) id := by
  have hParts :
      (((((((s.active = none ∧ s.available = true) ∧ s.attention = false) ∧
        s.stopped = false) ∧
        stopGatesPermitSelection s ⟨[id], .scheduled, batch, none⟩ = true) ∧
        s.completed s.nextAttempt = false) ∧
        s.autoSendBudgetUnits batch < 3) ∧
        (s.batchHistory batch = none ∧
          selectionItemEligible s .scheduled id = true)) := by
    simpa [selectionEligible] using hEligible
  rcases hParts with ⟨hLifecycleBudget, hItemEligible⟩
  rcases hLifecycleBudget with ⟨hLifecycleCompleted, hBudget⟩
  rcases hLifecycleCompleted with ⟨hLifecycleGate, hCompleted⟩
  rcases hLifecycleGate with ⟨hLifecycle, _hGatePermission⟩
  rcases hLifecycle with ⟨hBeforeStopped, hStopped⟩
  rcases hBeforeStopped with ⟨hBeforeAttention, hAttention⟩
  rcases hBeforeAttention with ⟨hActive, hAgentAvailable⟩
  rcases hItemEligible with ⟨_hBatchUnused, hItemEligible⟩
  cases hLookup : s.items id with
  | none =>
      simp [selectionItemEligible, itemEligible, hLookup] at hItemEligible
  | some item =>
      have hItemFacts :
          item.status = .pending ∧
            ((item.kind = .operatorInput ∨ item.kind = .permissionStall) ∨
              (s.dispatchHold = false ∧ id ∉ s.held)) := by
        simpa [selectionItemEligible, itemEligible, holdExempt, hLookup] using hItemEligible
      rcases hItemFacts with ⟨hPending, hAllowed⟩
      have hAllowedFlow :
          item.kind = .operatorInput ∨ item.kind = .permissionStall ∨
            (s.dispatchHold = false ∧ id ∉ s.held) := by
        rcases hAllowed with hCommon | hHeld
        · rcases hCommon with hOperator | hPermission
          · exact Or.inl hOperator
          · exact Or.inr (Or.inl hPermission)
        · exact Or.inr (Or.inr hHeld)
      refine ⟨item.kind, ?_, ?_, ?_, ?_⟩
      · cases item with
        | mk kind status =>
            change status = .pending at hPending
            simp [Ensemble.Flow.Pending, projectState, hLookup, hPending]
      · simp [Ensemble.Flow.LifecycleReady, projectState,
          hActive, hAgentAvailable, hAttention]
      · simpa [projectState] using hAllowedFlow
      · simp [projectState]

/-- 選択可能な batch に含まれる各 ID は、Flow 射影でも個別に eligible である。 -/
theorem selectionMemberProjectsEligible
    (s : State) (selection : Selection) (id : EventId)
    (hEligible : selectionEligible s selection = true)
    (hScheduled : selection.cause = .scheduled)
    (hMember : id ∈ selection.ids) :
    Ensemble.Flow.Eligible (projectState s) id := by
  have hParts := hEligible
  simp only [selectionEligible, Bool.and_eq_true] at hParts
  rcases hParts with ⟨hPrefix, hCauseParts⟩
  rcases hPrefix with ⟨hPrefix, _hNodup⟩
  rcases hPrefix with ⟨hPrefix, _hNonempty⟩
  rcases hPrefix with ⟨hPrefix, hNotStopped⟩
  rcases hPrefix with ⟨hPrefix, hNotAttention⟩
  rcases hPrefix with ⟨hLifecycle, hGatePermission⟩
  rw [hScheduled] at hCauseParts
  simp only [Bool.and_eq_true] at hCauseParts
  have hAll : selection.ids.all (selectionItemEligible s .scheduled) = true :=
    hCauseParts.2
  have hBatchUnused : s.batchHistory selection.batch = none := by
    simpa using hCauseParts.1.2
  have hItem : selectionItemEligible s .scheduled id = true :=
    (List.all_eq_true.mp hAll) id hMember
  have hBudget : s.autoSendBudgetUnits selection.batch < 3 := by
    simpa [hScheduled] using hNotStopped
  have hGateEmpty : s.stopGates.isEmpty = true := by
    simpa [stopGatesPermitSelection, hScheduled] using hGatePermission
  have hNotCompleted : s.completed s.nextAttempt = false := by
    simpa using hNotAttention
  rcases hLifecycle with ⟨hBeforeStopped, hStopped⟩
  rcases hBeforeStopped with ⟨hBeforeAttention, hAttention⟩
  rcases hBeforeAttention with ⟨hActive, hAgentAvailable⟩
  have hSingleton :
      selectionEligible s ⟨[id], .scheduled, selection.batch, none⟩ = true := by
    unfold selectionEligible
    simp [stopGatesPermitSelection, hActive, hAgentAvailable, hAttention, hStopped,
      hGateEmpty, hNotCompleted, hBudget, hBatchUnused, hItem]
  exact singletonSelectionProjectsEligible s selection.batch id hSingleton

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

/--
選択後の有限 prefix でまだ dispatch / discard されていない限り、batch の各 item は
最後の core state に pending として残る。prefix 内の event 種や到達可能不変条件は限定しない。
-/
theorem scheduledBatchMembersRetainedAcrossPrefix
    (s t : State) (selection : Selection)
    (trace : List (Event × List CoreObservation))
    (hEligible : selectionEligible s selection = true)
    (hScheduled : selection.cause = .scheduled)
    (hPrefix : CoreRun transition (step s (.schedule selection)).1 trace t)
    (hNoDispatch :
      ∀ id, id ∈ selection.ids → ¬ CoreDispatched trace id)
    (hNoDiscard :
      ∀ id, id ∈ selection.ids →
        ¬ CoreObserved trace (.flow (.discarded id))) :
    ∀ id, id ∈ selection.ids →
      ∃ kind, Ensemble.Flow.Pending (projectState t) id kind := by
  intro id hMember
  have hEligibleMember :=
    selectionMemberProjectsEligible s selection id hEligible hScheduled hMember
  rcases hEligibleMember with ⟨kind, hPending, _hReady, _hAllowed, _hWatch⟩
  have hPendingCore : CorePending s id kind := by
    simpa [CorePending, Ensemble.Flow.Pending, projectState] using hPending
  have hPendingLookup : s.items id = some ⟨kind, .pending⟩ := hPendingCore
  have hPendingScheduled :
      CorePending (step s (.schedule selection)).1 id kind := by
    change (step s (.schedule selection)).1.items id = some ⟨kind, .pending⟩
    simp [step, hEligible, hPendingLookup]
  have hPendingEnd :=
    pendingPreservedAlongRun
      (step s (.schedule selection)).1 t trace id kind hPrefix
      hPendingScheduled (hNoDispatch id hMember) (hNoDiscard id hMember)
  exact ⟨kind, (pending_iff_projected t id kind).mp hPendingEnd⟩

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

/--
eligible な schedule から matching start までの未完了 prefix で、Flow batch membership が
selection の全 ID を一度ずつ含み、各 member は pending のまま残る。
-/
theorem scheduledBatchPremisesAtUnstartedLeaseEnd
    (s t : State) (selection : Selection)
    (trace : List (Event × List CoreObservation))
    (hEligible : selectionEligible s selection = true)
    (hScheduled : selection.cause = .scheduled)
    (hInvariant : CoreBatchAttemptInvariant s)
    (hPrefix : CoreRun transition (step s (.schedule selection)).1 trace t)
    (hNoStart : NoMatchingSendStarted trace s.nextAttempt) :
    ∃ members,
      selectionMembers t selection = members ∧
      selection.ids = members.map (·.id) ∧
      Ensemble.Shared.BatchLedger.ValidBatchMembers members ∧
      ∀ member, member ∈ members →
        t.items member.id = some ⟨member.kind, .pending⟩ := by
  have hInvariantStart :
      CoreBatchAttemptInvariant (step s (.schedule selection)).1 :=
    coreBatchAttemptInvariant_afterSchedule s selection hInvariant
  have hLease :
      (step s (.schedule selection)).1.active =
        some (.send s.nextAttempt selection false) := by
    simp [step, hEligible]
  have hNoObservations :=
    unstartedLeasePrefixHasNoSelectedDispatchOrDiscard
      (step s (.schedule selection)).1 t trace s.nextAttempt selection
      hPrefix hInvariantStart hLease hNoStart
  have hRetained :=
    scheduledBatchMembersRetainedAcrossPrefix
      s t selection trace hEligible hScheduled hPrefix
      (by
        intro id hMember
        exact (hNoObservations id hMember).1)
      (by
        intro id hMember
        exact (hNoObservations id hMember).2)
  have hShape :=
    selectionEligible_scheduled_shape s selection hEligible hScheduled
  rcases hShape with ⟨hNonempty, hNodup, _hPresentAtSelection⟩
  have hPresentAtEnd :
      ∀ id, id ∈ selection.ids → t.items id ≠ none := by
    intro id hMember
    obtain ⟨kind, hPending⟩ := hRetained id hMember
    have hCorePending :
        CorePending t id kind :=
      (pending_iff_projected t id kind).mpr hPending
    change t.items id = some ⟨kind, .pending⟩ at hCorePending
    rw [hCorePending]
    simp
  let members := selectionMembers t selection
  have hMembersIds :
      members.map (·.id) = selection.ids :=
    selectionMembers_map_ids_of_present t selection hPresentAtEnd
  have hMembersValid : Ensemble.Shared.BatchLedger.ValidBatchMembers members := by
    constructor
    · intro hEmpty
      apply hNonempty
      have hEq := hMembersIds
      rw [hEmpty] at hEq
      simpa using hEq.symm
    · change (members.map (·.id)).Nodup
      rw [hMembersIds]
      exact hNodup
  have hMembersPending :
      ∀ member, member ∈ members →
        t.items member.id = some ⟨member.kind, .pending⟩ := by
    intro member hMember
    unfold members selectionMembers at hMember
    rcases List.mem_filterMap.mp hMember with ⟨id, hId, hMapped⟩
    cases hItem : t.items id with
    | none =>
        simp [hItem] at hMapped
    | some item =>
        have hPending := hRetained id hId
        rcases hPending with ⟨kind, hFlowPending⟩
        have hCorePending :
            t.items id = some ⟨kind, .pending⟩ :=
          (pending_iff_projected t id kind).mp hFlowPending
        rw [hItem] at hCorePending
        injection hCorePending with hItemEq
        subst item
        simp [hItem] at hMapped
        cases hMapped
        simpa using hItem
  refine ⟨members, rfl, ?_, hMembersValid, hMembersPending⟩
  exact hMembersIds.symm

/--
reachable state で eligible な通常 batch を schedule した後、matching sendStarted 前の任意 prefix
を通った局所区間は、reachable ledger invariant から Flow batch transition へ対応する。
-/
theorem reachableScheduledBatchSendStartedCorresponds
    (s t : State) (selection : Selection)
    (trace : List (Event × List CoreObservation))
    (hReachable : CoreReachable (fun state => state = initialState) transition s)
    (hEligible : selectionEligible s selection = true)
    (hScheduled : selection.cause = .scheduled)
    (hPrefix : CoreRun transition (step s (.schedule selection)).1 trace t)
    (hNoStart : NoMatchingSendStarted trace s.nextAttempt) :
    ∃ members,
      flowBatchEvent t selection s.nextAttempt =
        .batchSendStarted selection.batch members s.nextAttempt ∧
      projectObservations (observations (step t (.sendStarted s.nextAttempt)).2) =
        Ensemble.Flow.BatchMemberObservations members s.nextAttempt ∧
      Ensemble.Flow.BatchRecoveryStep (projectBatchLedgerState t)
        (.batchSendStarted selection.batch members s.nextAttempt)
        (Ensemble.Flow.BatchMemberObservations members s.nextAttempt)
        (Ensemble.Flow.batchSendStartedState
          (projectBatchLedgerState t) selection.batch members s.nextAttempt) ∧
      (∀ member, member ∈ members →
        (Ensemble.Flow.batchSendStartedState
            (projectBatchLedgerState t) selection.batch members s.nextAttempt).items
            member.id = (step t (.sendStarted s.nextAttempt)).1.items member.id ∧
          (Ensemble.Flow.batchSendStartedState
              (projectBatchLedgerState t) selection.batch members s.nextAttempt).lastAttempt
            member.id = (step t (.sendStarted s.nextAttempt)).1.lastAttempt member.id) ∧
      (Ensemble.Flow.batchSendStartedState
          (projectBatchLedgerState t) selection.batch members s.nextAttempt).batchHistory =
        (step t (.sendStarted s.nextAttempt)).1.batchHistory := by
  have hInvariant := coreBatchAttemptInvariant_reachable s hReachable
  have hInvariantStart :=
    coreBatchAttemptInvariant_afterSchedule s selection hInvariant
  have hLeaseStart :
      (step s (.schedule selection)).1.active =
        some (.send s.nextAttempt selection false) := by
    simp [step, hEligible]
  have hEnd :=
    coreBatchAttemptInvariant_alongUnstartedPrefix
      (step s (.schedule selection)).1 t trace s.nextAttempt selection
      hPrefix hInvariantStart hLeaseStart hNoStart
  rcases hEnd with ⟨hInvariantEnd, hLeaseEnd⟩
  have hReachableEnd : CoreReachable
      (fun state => state = initialState) transition t := by
    have hScheduleRun :
        CoreRun transition s
          [(.schedule selection,
            observations (step s (.schedule selection)).2)]
          (step s (.schedule selection)).1 := by
      have hSchedule :
          transition s (.schedule selection)
            (observations (step s (.schedule selection)).2)
            (step s (.schedule selection)).1 := by
        simp [transition]
      exact CoreRun.cons hSchedule (CoreRun.nil _)
    have hWholeRun :=
      coreRun_append hScheduleRun hPrefix
    exact coreReachable_alongRun
      (fun state => state = initialState) s t
      ([ (.schedule selection,
          observations (step s (.schedule selection)).2) ] ++ trace)
      hReachable hWholeRun
  have hHistoryUnique := coreBatchHistoryInvariant_reachable t hReachableEnd
  have hFresh :=
    reachableActiveSendLeaseAttemptFresh t s.nextAttempt selection
      hReachableEnd hLeaseEnd
  have hMembersPremises :=
    scheduledBatchPremisesAtUnstartedLeaseEnd
      s t selection trace hEligible hScheduled hInvariant hPrefix hNoStart
  obtain ⟨members, hMembers, hIds, hMembersValid, hMembersPending⟩ :=
    hMembersPremises
  rcases hInvariantEnd with ⟨_counter, hActiveInvariant⟩
  rw [hLeaseEnd] at hActiveInvariant
  rcases hActiveInvariant with
    ⟨_allocated, _priorLedger, hBatchUnused⟩
  have hBatchUnused := hBatchUnused hScheduled
  have hCorrespondence :=
    scheduledBatchSendStartedCorresponds t s.nextAttempt selection members
      hLeaseEnd hScheduled hMembers hIds hHistoryUnique hBatchUnused
      hMembersValid hFresh.2 hFresh.1 hMembersPending
  exact ⟨members, hCorrespondence.1, hCorrespondence.2.1,
    hCorrespondence.2.2.1, hCorrespondence.2.2.2.1,
    hCorrespondence.2.2.2.2⟩

/--
選択前の継続 eligibility に対する selection 弱公平性と、選択後の active lease に対する
実行層の matching `sendStarted` 応答を分けて仮定すると、対象 ID の dispatch observation
が有限時点で得られる。実行層応答は shutdown が入る前の非停止区間に限る前提とし、
shutdown trace には進行性の結論を当てない。reachable な一段 batch 対応から observation
を導き、dispatch 自体は前提にしない。停止時の lease・item 保持と、停止後 event の受理可否
は別の局所安全性として示す。無限 stutter は各進行前提に反する。sendResult は一回の dispatch
には不要だが、lease 解放後の後続 dispatch の進行には別の前提が要る。provider の受理・
配送成功や全 trace refinement は主張しない。
-/
theorem conditionalCoreEventualDispatch
    (run : CoreInfiniteExecution)
    (hValid : CoreInfiniteExecutionValid run)
    (hInitial : run.state 0 = initialState)
    (id : EventId) (n : Nat)
    (hFair : CoreSelectionWeaklyFair run id)
    (hStartResponse : CoreSendStartedEventuallyResponds run)
    (hEligibleUntilSelection : CoreSelectionEnabledUntilSelected run n id) :
    ∃ m, n ≤ m ∧ CoreFlowDispatchAt run m id := by
  obtain ⟨selectedAt, hSelectedAt, selection, hEvent, hCause, hMember,
    hSelectionEligible⟩ :=
    hFair n hEligibleUntilSelection
  have hReachSelected : CoreReachable
      (fun state => state = initialState) transition (run.state selectedAt) := by
    have hInitialReach : CoreReachable
        (fun state => state = initialState) transition (run.state 0) := by
      rw [hInitial]
      exact ⟨initialState, [], rfl, CoreRun.nil _⟩
    have hPrefix :=
      coreExecutionPrefixIsRun run hValid 0 selectedAt
    have hReach :=
      coreReachable_alongRun
        (fun state => state = initialState)
        (run.state 0) (run.state selectedAt)
        (coreExecutionPrefix run 0 selectedAt)
        hInitialReach (by simpa using hPrefix)
    simpa using hReach
  have hScheduleStep :
      transition (run.state selectedAt) (.schedule selection)
        (run.observations selectedAt) (run.state (selectedAt + 1)) := by
    simpa [hEvent] using hValid selectedAt
  have hScheduleState :
      run.state (selectedAt + 1) =
        (step (run.state selectedAt) (.schedule selection)).1 :=
    (show
      (run.state (selectedAt + 1) =
          (step (run.state selectedAt) (.schedule selection)).1) ∧
        run.observations selectedAt =
          observations (step (run.state selectedAt) (.schedule selection)).2
      from by simpa [transition] using hScheduleStep).1
  have hStartLease :
      (run.state (selectedAt + 1)).active =
        some (.send (run.state selectedAt).nextAttempt selection false) := by
    rw [hScheduleState]
    simp [step, hSelectionEligible]
  have hSelectionRunning :
      (run.state selectedAt).stopped = false := by
    cases hStopped : (run.state selectedAt).stopped with
    | false => rfl
    | true => simp [selectionEligible, hStopped] at hSelectionEligible
  have hLeaseRunning :
      (run.state (selectedAt + 1)).stopped = false := by
    rw [hScheduleState]
    simp [step, hSelectionEligible, hSelectionRunning]
  have _hStartAction :
      Effect.action (.startSend (run.state selectedAt).nextAttempt selection) ∈
        (step (run.state selectedAt) (.schedule selection)).2 := by
    simp [step, hSelectionEligible]
  obtain ⟨delay, hStartedAt, hNoEarlier, _hRunningUntilStart⟩ :=
    hStartResponse (selectedAt + 1) (run.state selectedAt).nextAttempt
      selection hStartLease hLeaseRunning
  let attempt := (run.state selectedAt).nextAttempt
  let sendStartAt := selectedAt + 1 + delay
  have hPrefix :=
    coreExecutionPrefixIsRun run hValid (selectedAt + 1) delay
  have hPrefixNoStart :
      NoMatchingSendStarted
        (coreExecutionPrefix run (selectedAt + 1) delay) attempt := by
    intro entry hEntry
    exact coreExecutionPrefixHasNoEarlierMatchingStart
      run (selectedAt + 1) delay attempt hNoEarlier entry hEntry
  have hFinalEvent : run.event sendStartAt = .sendStarted attempt := by
    simpa [sendStartAt, attempt, Nat.add_assoc] using hStartedAt
  have hFinalStep :
      transition (run.state sendStartAt) (.sendStarted attempt)
        (run.observations sendStartAt) (run.state (sendStartAt + 1)) := by
    simpa [hFinalEvent] using hValid sendStartAt
  have hPrefixFromScheduled :
      CoreRun transition (step (run.state selectedAt) (.schedule selection)).1
        (coreExecutionPrefix run (selectedAt + 1) delay)
        (run.state sendStartAt) := by
    rw [← hScheduleState]
    simpa [sendStartAt] using hPrefix
  obtain ⟨members, hBatchEvent, hBatchObservations, _hBatchStep,
    _hMemberState, _hHistory⟩ :=
    reachableScheduledBatchSendStartedCorresponds
      (run.state selectedAt) (run.state sendStartAt) selection
      (coreExecutionPrefix run (selectedAt + 1) delay)
      hReachSelected hSelectionEligible hCause hPrefixFromScheduled hPrefixNoStart
  have hShape :=
    scheduledBatchPremisesAtUnstartedLeaseEnd
      (run.state selectedAt) (run.state sendStartAt) selection
      (coreExecutionPrefix run (selectedAt + 1) delay)
      hSelectionEligible hCause
      (coreBatchAttemptInvariant_reachable
        (run.state selectedAt) hReachSelected)
      hPrefixFromScheduled hPrefixNoStart
  obtain ⟨shapeMembers, hShapeMembers, hShapeIds, _hValidMembers, _hPending⟩ :=
    hShape
  have hBatchMembers : shapeMembers = members := by
    have hEventShape := hBatchEvent
    simp [flowBatchEvent, hCause] at hEventShape
    exact hShapeMembers.symm.trans hEventShape
  have hBatchIds : selection.ids = members.map (·.id) := by
    calc
      selection.ids = shapeMembers.map (·.id) := hShapeIds
      _ = members.map (·.id) := by rw [hBatchMembers]
  have hMemberInBatch : id ∈ members.map (·.id) := by
    rw [← hBatchIds]
    exact hMember
  obtain ⟨member, hMemberPresent, hMemberId⟩ :=
    List.mem_map.mp hMemberInBatch
  have hBatchObservation :
      .dispatched id attempt ∈
        Ensemble.Flow.BatchMemberObservations members attempt := by
    unfold Ensemble.Flow.BatchMemberObservations
    exact List.mem_map.mpr ⟨member, hMemberPresent, by simp [hMemberId]⟩
  have hFinalObservations :
      run.observations sendStartAt =
        observations (step (run.state sendStartAt) (.sendStarted attempt)).2 :=
    (show
      (run.state (sendStartAt + 1) =
          (step (run.state sendStartAt) (.sendStarted attempt)).1) ∧
        run.observations sendStartAt =
          observations (step (run.state sendStartAt) (.sendStarted attempt)).2
      from by simpa [transition] using hFinalStep).2
  have hDispatchAt :
      .dispatched id attempt ∈
        projectObservations (run.observations sendStartAt) := by
    rw [hFinalObservations, hBatchObservations]
    exact hBatchObservation
  refine ⟨sendStartAt, ?_, attempt, hDispatchAt⟩
  dsimp [sendStartAt]
  omega

/--
到達可能 state で eligible な recovery selection を行い、matching sendStarted 前に任意の有限
prefix を通った区間は、同一 record の全 member を Flow recovery batch event に対応させる。
source attempt・membership・member 状態は selection guard と prefix preservation から導く。
-/
theorem reachableRecoveryBatchSendStartedCorresponds
    (s t : State) (selection : Selection)
    (trace : List (Event × List CoreObservation))
    (hReachable : CoreReachable (fun state => state = initialState) transition s)
    (hEligible : selectionEligible s selection = true)
    (hRestart : selection.cause = .restartRecovery)
    (hPrefix : CoreRun transition (step s (.schedule selection)).1 trace t)
    (hNoStart : NoMatchingSendStarted trace s.nextAttempt) :
    ∃ source record,
      flowBatchEvent t selection s.nextAttempt =
        .batchRecoverySendStarted selection.batch source s.nextAttempt
          .processRestartNotice ∧
      List.Perm
        (projectObservations (observations (step t (.sendStarted s.nextAttempt)).2))
        (Ensemble.Flow.BatchMemberObservations record.members s.nextAttempt) ∧
      Ensemble.Flow.BatchRecoveryStep (projectBatchLedgerState t)
        (.batchRecoverySendStarted selection.batch source s.nextAttempt
          .processRestartNotice)
        (projectObservations (observations (step t (.sendStarted s.nextAttempt)).2))
        (Ensemble.Flow.batchRecoverySendStartedState
          (projectBatchLedgerState t) selection.batch record s.nextAttempt) ∧
      (∀ member, member ∈ record.members →
        (Ensemble.Flow.batchRecoverySendStartedState
            (projectBatchLedgerState t) selection.batch record s.nextAttempt).items
            member.id = (step t (.sendStarted s.nextAttempt)).1.items member.id ∧
          (Ensemble.Flow.batchRecoverySendStartedState
              (projectBatchLedgerState t) selection.batch record s.nextAttempt).lastAttempt
            member.id = (step t (.sendStarted s.nextAttempt)).1.lastAttempt member.id) ∧
      (Ensemble.Flow.batchRecoverySendStartedState
          (projectBatchLedgerState t) selection.batch record s.nextAttempt).batchHistory =
        (step t (.sendStarted s.nextAttempt)).1.batchHistory := by
  obtain ⟨source, record, hSourceSelection, hRecord, hIdentity, hIds,
    hMembersValid, hSourceEligible, hMemberFacts⟩ :=
    selectionEligible_recoveryBatchFacts s selection hEligible
      (Or.inl hRestart)
  have hSourceEligibleRestart :
      batchSourceEligible .restartRecovery record source = true := by
    simpa [hRestart] using hSourceEligible
  have hSourceUnknown :
      Ensemble.Flow.LastUnknownBatchAttemptNotOperatorResend record source :=
    batchSourceEligible_restartRecovery_unknown record source hSourceEligibleRestart
  let leased := (step s (.schedule selection)).1
  have hLeaseStart :
      leased.active = some (.send s.nextAttempt selection false) := by
    simp [leased, step, hEligible]
  have hReachableStart : CoreReachable
      (fun state => state = initialState) transition leased := by
    have hSchedule :
        transition s (.schedule selection)
          (observations (step s (.schedule selection)).2) leased := by
      simp [transition, leased]
    have hScheduleRun :
        CoreRun transition s
          [(.schedule selection, observations (step s (.schedule selection)).2)] leased :=
      CoreRun.cons hSchedule (CoreRun.nil _)
    exact coreReachable_alongRun
      (fun state => state = initialState) s leased
      [(.schedule selection, observations (step s (.schedule selection)).2)]
      hReachable hScheduleRun
  have hInvariantStart :=
    coreBatchAttemptInvariant_reachable leased hReachableStart
  have hPrefixInvariant :=
    coreBatchAttemptInvariant_alongUnstartedPrefix
      leased t trace s.nextAttempt selection hPrefix hInvariantStart
      hLeaseStart hNoStart
  have hLeaseEnd :
      t.active = some (.send s.nextAttempt selection false) :=
    hPrefixInvariant.2
  have hReachableEnd : CoreReachable
      (fun state => state = initialState) transition t := by
    have hSchedule :
        transition s (.schedule selection)
          (observations (step s (.schedule selection)).2) leased := by
      simp [transition, leased]
    have hScheduleRun :
        CoreRun transition s
          [(.schedule selection, observations (step s (.schedule selection)).2)] leased :=
      CoreRun.cons hSchedule (CoreRun.nil _)
    exact coreReachable_alongRun
      (fun state => state = initialState) s t
      ([ (.schedule selection, observations (step s (.schedule selection)).2) ] ++ trace)
      hReachable (coreRun_append hScheduleRun hPrefix)
  have hHistoryUnique := coreBatchHistoryInvariant_reachable t hReachableEnd
  have hFresh :=
    reachableActiveSendLeaseAttemptFresh t s.nextAttempt selection hReachableEnd hLeaseEnd
  have hRecordEnd : t.batchHistory selection.batch = some record := by
    have hFirstMemberExists : ∃ member, member ∈ record.members := by
      cases hMembers : record.members with
      | nil => exact False.elim (hMembersValid.1 hMembers)
      | cons first rest => exact ⟨first, by simp⟩
    obtain ⟨first, hFirst⟩ := hFirstMemberExists
    have hFirstSelected : first.id ∈ selection.ids := by
      rw [hIds]
      exact List.mem_map.mpr ⟨first, hFirst, rfl⟩
    have hFirstPresent : leased.items first.id ≠ none := by
      have hItem := (hMemberFacts first hFirst).1
      simp [leased, step, hEligible, hItem]
    have hPreserved :=
      unstartedLeasePrefixPreservesSelectedItemAndAttemptView
        leased t trace s.nextAttempt selection first.id hPrefix hLeaseStart
        hNoStart hFirstSelected hFirstPresent
    have hScheduleHistory : leased.batchHistory = s.batchHistory := by
      simp [leased, step, hEligible]
    rw [hPreserved.2.1, hScheduleHistory]
    exact hRecord
  have hMemberFactsEnd :
      ∀ member, member ∈ record.members →
        t.items member.id = some ⟨member.kind, .dispatched⟩ ∧
        t.lastAttempt member.id = some source := by
    intro member hMember
    have hSelected : member.id ∈ selection.ids := by
      rw [hIds]
      exact List.mem_map.mpr ⟨member, hMember, rfl⟩
    have hItemAtSchedule : leased.items member.id ≠ none := by
      have hItem := (hMemberFacts member hMember).1
      simp [leased, step, hEligible, hItem]
    have hPreserved :=
      unstartedLeasePrefixPreservesSelectedItemAndAttemptView
        leased t trace s.nextAttempt selection member.id hPrefix hLeaseStart
        hNoStart hSelected hItemAtSchedule
    have hItemAtEnd :
        t.items member.id = s.items member.id := by
      rw [hPreserved.1]
      simp [leased, step, hEligible]
    have hLastAtEnd : t.lastAttempt = s.lastAttempt := by
      rw [hPreserved.2.2.1]
      simp [leased, step, hEligible]
    rw [hItemAtEnd]
    exact ⟨(hMemberFacts member hMember).1,
      by rw [hLastAtEnd]; exact (hMemberFacts member hMember).2⟩
  have hRecordUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique record :=
    hHistoryUnique selection.batch record hRecordEnd
  have hCorrespondence :=
    recoveryBatchSendStartedCorresponds
      t s.nextAttempt source selection record hLeaseEnd hRestart
      (by simpa using hSourceSelection) hRecordEnd hIdentity hIds
      hMembersValid hRecordUnique hSourceUnknown
      (fun member hMember => (hMemberFactsEnd member hMember).2)
      (fun member hMember => (hMemberFactsEnd member hMember).1)
      hHistoryUnique hFresh.2 hFresh.1
  exact ⟨source, record, hCorrespondence.1, hCorrespondence.2.1,
    hCorrespondence.2.2.1, hCorrespondence.2.2.2.1,
    hCorrespondence.2.2.2.2⟩

/--
到達可能 state で eligible な明示 operator resend も、matching sendStarted 前の任意の有限
prefix を通して、同じ logical batch 全体の Flow operator-resend event に対応する。
-/
theorem reachableOperatorResendBatchSendStartedCorresponds
    (s t : State) (selection : Selection)
    (trace : List (Event × List CoreObservation))
    (hReachable : CoreReachable (fun state => state = initialState) transition s)
    (hEligible : selectionEligible s selection = true)
    (hResend : selection.cause = .operatorResend)
    (hPrefix : CoreRun transition (step s (.schedule selection)).1 trace t)
    (hNoStart : NoMatchingSendStarted trace s.nextAttempt) :
    ∃ source record,
      flowBatchEvent t selection s.nextAttempt =
        .batchOperatorResendStarted selection.batch source s.nextAttempt ∧
      List.Perm
        (projectObservations (observations (step t (.sendStarted s.nextAttempt)).2))
        (Ensemble.Flow.BatchMemberObservations record.members s.nextAttempt) ∧
      Ensemble.Flow.BatchRecoveryStep (projectBatchLedgerState t)
        (.batchOperatorResendStarted selection.batch source s.nextAttempt)
        (projectObservations (observations (step t (.sendStarted s.nextAttempt)).2))
        (Ensemble.Flow.batchOperatorResendStartedState
          (projectBatchLedgerState t) selection.batch record s.nextAttempt) ∧
      (∀ member, member ∈ record.members →
        (Ensemble.Flow.batchOperatorResendStartedState
            (projectBatchLedgerState t) selection.batch record s.nextAttempt).items
            member.id = (step t (.sendStarted s.nextAttempt)).1.items member.id ∧
          (Ensemble.Flow.batchOperatorResendStartedState
              (projectBatchLedgerState t) selection.batch record s.nextAttempt).lastAttempt
            member.id = (step t (.sendStarted s.nextAttempt)).1.lastAttempt member.id) ∧
      (Ensemble.Flow.batchOperatorResendStartedState
          (projectBatchLedgerState t) selection.batch record s.nextAttempt).batchHistory =
        (step t (.sendStarted s.nextAttempt)).1.batchHistory := by
  obtain ⟨source, record, hSourceSelection, hRecord, hIdentity, hIds,
    hMembersValid, hSourceEligible, hMemberFacts⟩ :=
    selectionEligible_recoveryBatchFacts s selection hEligible
      (Or.inr hResend)
  have hSourceEligibleResend :
      batchSourceEligible .operatorResend record source = true := by
    simpa [hResend] using hSourceEligible
  have hSourceAllowed :
      Ensemble.Shared.BatchLedger.LastUnknownBatchAttempt record source ∨
        Ensemble.Shared.BatchLedger.LastFailedOperatorResendBatchAttempt record source :=
    batchSourceEligible_operatorResend_sourceAllowed record source hSourceEligibleResend
  let leased := (step s (.schedule selection)).1
  have hLeaseStart :
      leased.active = some (.send s.nextAttempt selection false) := by
    simp [leased, step, hEligible]
  have hReachableStart : CoreReachable
      (fun state => state = initialState) transition leased := by
    have hSchedule :
        transition s (.schedule selection)
          (observations (step s (.schedule selection)).2) leased := by
      simp [transition, leased]
    have hScheduleRun :
        CoreRun transition s
          [(.schedule selection, observations (step s (.schedule selection)).2)] leased :=
      CoreRun.cons hSchedule (CoreRun.nil _)
    exact coreReachable_alongRun
      (fun state => state = initialState) s leased
      [(.schedule selection, observations (step s (.schedule selection)).2)]
      hReachable hScheduleRun
  have hInvariantStart :=
    coreBatchAttemptInvariant_reachable leased hReachableStart
  have hPrefixInvariant :=
    coreBatchAttemptInvariant_alongUnstartedPrefix
      leased t trace s.nextAttempt selection hPrefix hInvariantStart
      hLeaseStart hNoStart
  have hLeaseEnd :
      t.active = some (.send s.nextAttempt selection false) :=
    hPrefixInvariant.2
  have hReachableEnd : CoreReachable
      (fun state => state = initialState) transition t := by
    have hSchedule :
        transition s (.schedule selection)
          (observations (step s (.schedule selection)).2) leased := by
      simp [transition, leased]
    have hScheduleRun :
        CoreRun transition s
          [(.schedule selection, observations (step s (.schedule selection)).2)] leased :=
      CoreRun.cons hSchedule (CoreRun.nil _)
    exact coreReachable_alongRun
      (fun state => state = initialState) s t
      ([ (.schedule selection, observations (step s (.schedule selection)).2) ] ++ trace)
      hReachable (coreRun_append hScheduleRun hPrefix)
  have hHistoryUnique := coreBatchHistoryInvariant_reachable t hReachableEnd
  have hFresh :=
    reachableActiveSendLeaseAttemptFresh t s.nextAttempt selection hReachableEnd hLeaseEnd
  have hRecordEnd : t.batchHistory selection.batch = some record := by
    have hFirstMemberExists : ∃ member, member ∈ record.members := by
      cases hMembers : record.members with
      | nil => exact False.elim (hMembersValid.1 hMembers)
      | cons first rest => exact ⟨first, by simp⟩
    obtain ⟨first, hFirst⟩ := hFirstMemberExists
    have hFirstSelected : first.id ∈ selection.ids := by
      rw [hIds]
      exact List.mem_map.mpr ⟨first, hFirst, rfl⟩
    have hFirstPresent : leased.items first.id ≠ none := by
      have hItem := (hMemberFacts first hFirst).1
      simp [leased, step, hEligible, hItem]
    have hPreserved :=
      unstartedLeasePrefixPreservesSelectedItemAndAttemptView
        leased t trace s.nextAttempt selection first.id hPrefix hLeaseStart
        hNoStart hFirstSelected hFirstPresent
    have hScheduleHistory : leased.batchHistory = s.batchHistory := by
      simp [leased, step, hEligible]
    rw [hPreserved.2.1, hScheduleHistory]
    exact hRecord
  have hMemberFactsEnd :
      ∀ member, member ∈ record.members →
        t.items member.id = some ⟨member.kind, .dispatched⟩ ∧
        t.lastAttempt member.id = some source := by
    intro member hMember
    have hSelected : member.id ∈ selection.ids := by
      rw [hIds]
      exact List.mem_map.mpr ⟨member, hMember, rfl⟩
    have hItemAtSchedule : leased.items member.id ≠ none := by
      have hItem := (hMemberFacts member hMember).1
      simp [leased, step, hEligible, hItem]
    have hPreserved :=
      unstartedLeasePrefixPreservesSelectedItemAndAttemptView
        leased t trace s.nextAttempt selection member.id hPrefix hLeaseStart
        hNoStart hSelected hItemAtSchedule
    have hItemAtEnd :
        t.items member.id = s.items member.id := by
      rw [hPreserved.1]
      simp [leased, step, hEligible]
    have hLastAtEnd : t.lastAttempt = s.lastAttempt := by
      rw [hPreserved.2.2.1]
      simp [leased, step, hEligible]
    rw [hItemAtEnd]
    exact ⟨(hMemberFacts member hMember).1,
      by rw [hLastAtEnd]; exact (hMemberFacts member hMember).2⟩
  have hRecordUnique :
      Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique record :=
    hHistoryUnique selection.batch record hRecordEnd
  have hCorrespondence :=
    operatorResendBatchSendStartedCorresponds
      t s.nextAttempt source selection record hLeaseEnd hResend
      (by simpa using hSourceSelection) hRecordEnd hIdentity hIds
      hMembersValid hRecordUnique hSourceAllowed
      (fun member hMember => (hMemberFactsEnd member hMember).2)
      (fun member hMember => (hMemberFactsEnd member hMember).1)
      hHistoryUnique hFresh.2 hFresh.1
  exact ⟨source, record, hCorrespondence.1, hCorrespondence.2.1,
    hCorrespondence.2.2.1, hCorrespondence.2.2.2.1,
    hCorrespondence.2.2.2.2⟩

/--
完了した batch 区間では、各構成 ID が開始前に Flow eligible であり、同じ attempt の
dispatch 観測を受け、終了 state で dispatched と記録される。これは batch 一括の観測・
状態対応であり、Flow `ScheduledDispatches` の複数遷移分解や trace refinement ではない。
-/
theorem completedBatchDispatchCorresponds
    (s t : State) (selection : Selection) (attempt : AttemptId)
    (projectedObs : List Ensemble.Flow.Observation)
    (hInterval :
      CompletedBatchDispatchInterval s selection attempt t projectedObs) :
    (projectState t).lease = some (.send attempt) ∧
      projectedObs = (selection.ids.map fun id => .dispatched id attempt) ∧
      ∀ id, id ∈ selection.ids →
        ∃ kind,
          Ensemble.Flow.Eligible (projectState s) id ∧
          .dispatched id attempt ∈ projectedObs ∧
          (projectState s).items id = some ⟨kind, .pending⟩ ∧
          (projectState t).items id = some ⟨kind, .dispatched⟩ ∧
          (projectState t).lastAttempt id = some attempt := by
  rcases hInterval with
    ⟨hAttempt, hScheduled, hSelection, middle, scheduleObs, startObs,
      hSchedule, hStarted, hProjection⟩
  have hNodup : selection.ids.Nodup := by
    have hParts := hSelection
    simp only [selectionEligible, Bool.and_eq_true] at hParts
    simpa using hParts.1.2
  subst attempt
  simp [transition, step, hSelection] at hSchedule
  rcases hSchedule with ⟨rfl, hScheduleObs⟩
  simp [transition, step] at hStarted
  rcases hStarted with ⟨rfl, hStartedObs⟩
  have hScheduleProjection :
      projectObservations scheduleObs = [] := by
    rw [hScheduleObs]
    simp [observations, projectObservations]
  have hStartedProjection :
      projectObservations startObs =
        selection.ids.map fun id => .dispatched id s.nextAttempt := by
    rw [hStartedObs]
    exact projectSendStartedBatchObservations s selection s.nextAttempt
  have hProjectedObs :
      projectedObs =
        selection.ids.map fun id => .dispatched id s.nextAttempt := by
    calc
      projectedObs = projectObservations (scheduleObs ++ startObs) := hProjection
      _ = projectObservations scheduleObs ++ projectObservations startObs :=
        projectObservations_append scheduleObs startObs
      _ = selection.ids.map fun id => .dispatched id s.nextAttempt := by
        rw [hScheduleProjection, hStartedProjection]
        rfl
  refine ⟨?_, hProjectedObs, ?_⟩
  · simp [projectState]
  · intro id hMember
    have hEligibleMember :=
      selectionMemberProjectsEligible s selection id hSelection hScheduled hMember
    rcases hEligibleMember with
      ⟨kind, hPending, hReady, hAllowed, hWatch⟩
    have hPendingCore : s.items id = some ⟨kind, .pending⟩ := by
      simpa [Ensemble.Flow.Pending, projectState] using hPending
    let scheduledState : State :=
      { s with
        active := some (.send s.nextAttempt selection false)
        nextAttempt := s.nextAttempt + 1 }
    have hPendingScheduled : scheduledState.items id = some ⟨kind, .pending⟩ := by
      simp [scheduledState, hPendingCore]
    have hMarked :=
      markDispatchedMarksListed
        scheduledState selection.ids s.nextAttempt id kind hNodup hMember
        hPendingScheduled
    refine ⟨kind, ?_, ?_, hPending, ?_, ?_⟩
    · exact ⟨kind, hPending, hReady, hAllowed, hWatch⟩
    · rw [hProjectedObs]
      exact List.mem_map.mpr ⟨id, hMember, rfl⟩
    · simpa [projectState, step, hSelection, hScheduled, scheduledState,
        recordAutomaticBudgetUnit,
        recordBatchStart, recordDispatchCausePreservesItems] using hMarked.1
    · simpa [projectState, step, hSelection, hScheduled, scheduledState,
        recordAutomaticBudgetUnit,
        recordBatchStart, recordDispatchCausePreservesLastAttempt] using hMarked.2

/--
単一 ID の選択から対応 attempt の sendStarted まで完了した隣接区間は、Flow の
`.schedule id` による dispatch 観測と、lease・item・lastAttempt の対応を持つ。
前提は選択可能性と attempt の一致だけであり、dispatch 観測や結論の state 値は仮定しない。
この結果は完了区間に限られ、batch 分解・未完了区間・無限待機・公平性の移送は含まない。
-/
theorem completedSingletonDispatchCorresponds
    (s t : State) (id : EventId) (attempt : AttemptId)
    (projectedObs : List Ensemble.Flow.Observation)
    (hInterval :
      CompletedSingletonDispatchInterval s id attempt t projectedObs) :
    Ensemble.Flow.Eligible (projectState s) id ∧
      projectedObs = [.dispatched id attempt] ∧
      (projectState t).lease = some (.send attempt) ∧
      ∃ kind,
        (projectState s).items id = some ⟨kind, .pending⟩ ∧
        (projectState t).items id = some ⟨kind, .dispatched⟩ ∧
        (projectState t).lastAttempt id = some attempt := by
  rcases hInterval with
    ⟨hAttempt, hSelection, middle, scheduleObs, startObs, hSchedule, hStarted,
      hProjection⟩
  have hBatch : CompletedBatchDispatchInterval s ⟨[id], .scheduled, 0, none⟩ attempt t projectedObs :=
    ⟨hAttempt, rfl, hSelection, middle, scheduleObs, startObs, hSchedule, hStarted, hProjection⟩
  have hCorrespondence :=
    completedBatchDispatchCorresponds s t ⟨[id], .scheduled, 0, none⟩ attempt projectedObs hBatch
  rcases hCorrespondence with ⟨hLease, hBatchObs, hMembers⟩
  have hMember := hMembers id (by simp)
  rcases hMember with
    ⟨kind, hEligible, _hObserved, hPending, hDispatched, hLastAttempt⟩
  refine ⟨hEligible, ?_, hLease, ⟨kind, hPending, hDispatched, hLastAttempt⟩⟩
  simpa using hBatchObs

/--
完了した単一 ID 区間だけを Flow 遷移として読む関係。これは core の各 event を個別に
射影する trace relation ではなく、隣接する schedule / sendStarted の組を一遷移とみなす。
-/
def projectedCompletedSingletonDispatch : Ensemble.Flow.Transition :=
  fun before event obs after =>
    match event with
    | .schedule id =>
        ∃ attempt coreBefore coreAfter coreObs,
          projectState coreBefore = before ∧
          CompletedSingletonDispatchInterval coreBefore id attempt coreAfter coreObs ∧
          obs = coreObs ∧
          projectState coreAfter = after
    | _ => False

/-- 上記の完了区間射影では Flow `ScheduledDispatches` が成立する。 -/
theorem projectedCompletedSingletonDispatchSatisfiesFlowProperty :
    Ensemble.Flow.ScheduledDispatches projectedCompletedSingletonDispatch := by
  intro before after id obs _hEligible hStep
  change (∃ attempt coreBefore coreAfter coreObs,
    projectState coreBefore = before ∧
    CompletedSingletonDispatchInterval coreBefore id attempt coreAfter coreObs ∧
    obs = coreObs ∧ projectState coreAfter = after) at hStep
  obtain ⟨attempt, hStep⟩ := hStep
  obtain ⟨coreBefore, hStep⟩ := hStep
  obtain ⟨coreAfter, hStep⟩ := hStep
  obtain ⟨coreObs, hData⟩ := hStep
  rcases hData with ⟨_hBefore, hInterval, hObs, _hAfter⟩
  have hCorrespondence :=
    completedSingletonDispatchCorresponds coreBefore coreAfter id attempt coreObs hInterval
  rcases hCorrespondence with ⟨_hCoreEligible, hCoreObs, _hLease, _hItems⟩
  refine ⟨attempt, ?_⟩
  simp [hObs, hCoreObs]

/-- conductor の recovery / dispatch-hold / reconnect 操作は対象外 field を保つ。 -/
theorem releaseIndependent : CoreReleaseIndependent := by
  intro s t obs op hstep hop
  cases op with
  | reconnect =>
      simp [transition, step] at hstep
      rcases hstep with ⟨rfl, _⟩
      by_cases hCanStart : !s.stopped && s.active.isNone
      · have hCond : s.stopped = false ∧ s.active = none := by
          simpa using hCanStart
        simp [projectState, hCond]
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
  | setDispatchHold enabled =>
      have hfalse : enabled = false := by
        simpa using hop
      subst enabled
      simp [transition, step] at hstep
      rcases hstep with ⟨rfl, _⟩
      simp [projectState]

/-- RecoveryPossible の境界調査に使う通常 batch 選択。 -/
def recoveryPossibleProbeSelection : Selection :=
  ⟨[7], .scheduled, 7, none⟩

/-- arrival 後、選択前に通知 7 が pending の probe state。 -/
def recoveryPossibleProbeAfterArrival : State :=
  (step initialState (.arrival .worker 7)).1

/-- schedule 後、sendStarted 前に通知 7 が pending lease に載った probe state。 -/
def recoveryPossibleProbeAfterSelection : State :=
  (step recoveryPossibleProbeAfterArrival
    (.schedule recoveryPossibleProbeSelection)).1

/-- shutdown 後も未開始 lease と pending 通知が残る probe state。 -/
def recoveryPossibleProbeStoppedState : State :=
  (step recoveryPossibleProbeAfterSelection .shutdown).1

/-- shutdown 後の pending lease probe は初期 state から到達可能である。 -/
theorem recoveryPossibleProbeStoppedStateReachable :
    CoreReachable (fun state => state = initialState) transition
      recoveryPossibleProbeStoppedState := by
  have hSelectionEligible :
      selectionEligible recoveryPossibleProbeAfterArrival
        recoveryPossibleProbeSelection = true := by
    decide
  have hArrival :
      transition initialState (.arrival .worker 7)
        (observations (step initialState (.arrival .worker 7)).2)
        recoveryPossibleProbeAfterArrival := by
    simp [transition, recoveryPossibleProbeAfterArrival]
  have hSchedule :
      transition recoveryPossibleProbeAfterArrival
        (.schedule recoveryPossibleProbeSelection)
        (observations
          (step recoveryPossibleProbeAfterArrival
            (.schedule recoveryPossibleProbeSelection)).2)
        recoveryPossibleProbeAfterSelection := by
    simp [transition, recoveryPossibleProbeAfterSelection]
  have hShutdown :
      transition recoveryPossibleProbeAfterSelection .shutdown
        (observations (step recoveryPossibleProbeAfterSelection .shutdown).2)
        recoveryPossibleProbeStoppedState := by
    simp [transition, recoveryPossibleProbeStoppedState]
  exact ⟨initialState,
    [(.arrival .worker 7,
        observations (step initialState (.arrival .worker 7)).2),
      (.schedule recoveryPossibleProbeSelection,
        observations
          (step recoveryPossibleProbeAfterArrival
            (.schedule recoveryPossibleProbeSelection)).2),
      (.shutdown,
        observations (step recoveryPossibleProbeAfterSelection .shutdown).2)],
    rfl,
    CoreRun.cons hArrival (CoreRun.cons hSchedule
      (CoreRun.cons hShutdown (CoreRun.nil _)))⟩

/-- probe state では通知は pending、lease は未開始のままで Flow eligible ではない。 -/
theorem recoveryPossibleProbeStoppedStateFacts :
    recoveryPossibleProbeStoppedState.stopped = true ∧
      recoveryPossibleProbeStoppedState.active =
        some (.send 0 recoveryPossibleProbeSelection false) ∧
      recoveryPossibleProbeStoppedState.items 7 =
        some ⟨.worker, .pending⟩ ∧
      ¬ Ensemble.Flow.Eligible (projectState recoveryPossibleProbeStoppedState) 7 := by
  have hSelectionEligible :
      selectionEligible recoveryPossibleProbeAfterArrival
        recoveryPossibleProbeSelection = true := by
    decide
  have hAfterSelection :
      recoveryPossibleProbeAfterSelection =
        { recoveryPossibleProbeAfterArrival with
          active := some (.send 0 recoveryPossibleProbeSelection false)
          nextAttempt := 1 } := by
    simp only [recoveryPossibleProbeAfterSelection, step]
    split
    · rfl
    · simp_all
  have hStopped :
      recoveryPossibleProbeStoppedState =
        { recoveryPossibleProbeAfterArrival with
          active := some (.send 0 recoveryPossibleProbeSelection false)
          nextAttempt := 1
          stopped := true } := by
    unfold recoveryPossibleProbeStoppedState
    rw [hAfterSelection]
    simp [step]
  constructor
  · rw [hStopped]
  constructor
  · rw [hStopped]
  constructor
  · simp [hStopped, recoveryPossibleProbeAfterArrival, initialState, step]
  · intro hEligible
    rcases hEligible with ⟨kind, _hPending, hReady, _hAllowed, _hWatch⟩
    have hNoLease := hReady.1
    rw [hStopped] at hNoLease
    simp [projectState, recoveryPossibleProbeAfterArrival, initialState] at hNoLease

/-- 選択前に停止した状態。core は停止中の選択を拒むが Flow 射影に停止欄はない。 -/
def recoveryPossibleProbeStoppedBeforeSelection : State :=
  (step recoveryPossibleProbeAfterArrival .shutdown).1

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
    recoveryPossibleProbeAfterArrival, step, initialState]

/--
arrival と selection の後に reducer が無変化の tick を無限に受け取る実行。
send-start 応答を仮定しないとき、選択弱公平性だけでは進行を導けないことを示す。
-/
def selectedThenInfiniteTickRun : CoreInfiniteExecution where
  state _ := recoveryPossibleProbeAfterSelection
  event _ := .tick recoveryPossibleProbeAfterSelection.now
  observations _ := []

/-- arrival → selection までの concrete core prefix は初期 state から到達可能。 -/
theorem recoveryPossibleProbeAfterSelectionReachable :
    CoreReachable (fun state => state = initialState) transition
      recoveryPossibleProbeAfterSelection := by
  have hArrival :
      transition initialState (.arrival .worker 7)
        (observations (step initialState (.arrival .worker 7)).2)
        recoveryPossibleProbeAfterArrival := by
    simp [transition, recoveryPossibleProbeAfterArrival]
  have hSchedule :
      transition recoveryPossibleProbeAfterArrival
        (.schedule recoveryPossibleProbeSelection)
        (observations
          (step recoveryPossibleProbeAfterArrival
            (.schedule recoveryPossibleProbeSelection)).2)
        recoveryPossibleProbeAfterSelection := by
    simp [transition, recoveryPossibleProbeAfterSelection]
  exact ⟨initialState,
    [(.arrival .worker 7,
        observations (step initialState (.arrival .worker 7)).2),
      (.schedule recoveryPossibleProbeSelection,
        observations
          (step recoveryPossibleProbeAfterArrival
            (.schedule recoveryPossibleProbeSelection)).2)],
    rfl, CoreRun.cons hArrival (CoreRun.cons hSchedule (CoreRun.nil _))⟩

/-- selection 後の無限 tick trace は reducer の一段遷移に従う。 -/
theorem selectedThenInfiniteTickRun_valid :
    CoreInfiniteExecutionValid selectedThenInfiniteTickRun := by
  intro n
  simp [selectedThenInfiniteTickRun, transition, step, observations]

/-- active lease があるので、selection 後には同じ対象の scheduled selection は有効でない。 -/
theorem noScheduledSelectionAfterProbeSelection :
    ¬ CoreScheduledSelectionEnabled recoveryPossibleProbeAfterSelection 7 := by
  intro hEnabled
  rcases hEnabled with ⟨selection, _hScheduled, _hMember, hEligible⟩
  have hEligibleParts := hEligible
  simp only [selectionEligible, Bool.and_eq_true] at hEligibleParts
  rcases hEligibleParts with ⟨hPrefix, _hCause⟩
  rcases hPrefix with ⟨hPrefix, _hNodup⟩
  rcases hPrefix with ⟨hPrefix, _hNonempty⟩
  rcases hPrefix with ⟨hPrefix, _hNotStopped⟩
  rcases hPrefix with ⟨hPrefix, _hNotAttention⟩
  rcases hPrefix with ⟨hActiveAvailable, _hAvailable⟩
  rcases hActiveAvailable with ⟨hActiveNone, _hAvailable⟩
  have hSelectionEligible :
      selectionEligible recoveryPossibleProbeAfterArrival
        recoveryPossibleProbeSelection = true := by
    decide
  have hNextAttempt :
      recoveryPossibleProbeAfterArrival.nextAttempt = 0 := by
    simp [recoveryPossibleProbeAfterArrival, initialState, step]
  have hActive :
      recoveryPossibleProbeAfterSelection.active =
        some (.send 0 recoveryPossibleProbeSelection false) := by
    simp [recoveryPossibleProbeAfterSelection, step, hSelectionEligible,
      hNextAttempt]
  simp [hActive] at hActiveNone

/--
この無限実行は通常 selection の弱公平性を満たす。selection 後は active lease により
次の selection が eligibility を失うため、弱公平性は send-start 応答を要求しない。
-/
theorem selectedThenInfiniteTickRun_selectionWeaklyFair :
    CoreSelectionWeaklyFair selectedThenInfiniteTickRun 7 := by
  intro n hEnabledUntilSelected
  have hEnabledAtN :=
    hEnabledUntilSelected n (Nat.le_refl n) (by
      intro k _hAfterStart hBeforeEnd
      omega)
  exact False.elim (noScheduledSelectionAfterProbeSelection hEnabledAtN)

/-- fair selection があっても、send-start 応答を置かない無限 trace では dispatch されない。 -/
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
  have hEligible :
      selectionEligible recoveryPossibleProbeAfterArrival
        recoveryPossibleProbeSelection = true := by
    decide
  have hArrivalState :
      recoveryPossibleProbeAfterArrival =
        { initialState with
          items := fun id =>
            if id = 7 then some ⟨.worker, .pending⟩ else none } := by
    simp [recoveryPossibleProbeAfterArrival, initialState, step]
  have hNextAttempt : recoveryPossibleProbeAfterArrival.nextAttempt = 0 := by
    simp [hArrivalState, initialState]
  have hSelectionState :
      recoveryPossibleProbeAfterSelection =
        { recoveryPossibleProbeAfterArrival with
          active := some (.send 0 recoveryPossibleProbeSelection false)
          nextAttempt := 1 } := by
    simp [recoveryPossibleProbeAfterSelection, step, hEligible, hNextAttempt]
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
  simp [step, hStoppedLease]

/-- stopped gate は、停止後の新しい schedule action を必ず拒む。 -/
theorem scheduleRejectedWhileStopped
    (s : State) (selection : Selection) (hStopped : s.stopped = true) :
    step s (.schedule selection) = (s, []) := by
  simp [step, selectionEligible, hStopped]

/-- 未開始 lease に対する同じ attempt の sendResult は lease を解放しない。 -/
theorem sendResultBeforeMatchingStartIsStutter
    (s : State) (attempt : AttemptId) (selection : Selection)
    (result : SendResult)
    (hLease : s.active = some (.send attempt selection false)) :
    step s (.sendResult attempt result) = (s, []) := by
  simp [step, hLease]

/--
対応する started lease がない自動 reconnect callback は core state / effect を変えない。
sendResult 後や未開始 lease 中の古い callback はこの場合に含まれる。
-/
theorem staleAutomaticReconnectAvailabilityIsStutter
    (s : State) (attempt : AttemptId) (success : Bool)
    (hStale : ∀ selection,
      s.active ≠ some (.send attempt selection true)) :
    step s (.automaticReconnectAvailability attempt success) = (s, []) := by
  cases hActive : s.active with
  | none =>
      simp [step, hActive]
  | some active =>
      cases active with
      | send activeAttempt selection started =>
          cases started with
          | false =>
              simp [step, hActive]
          | true =>
              by_cases hMatch : activeAttempt = attempt
              · subst activeAttempt
                exact False.elim (hStale selection hActive)
              · simp [step, hActive, hMatch]
      | reconnect activeAttempt =>
          simp [step, hActive]

/-- Flow の `RecoveryEvent` に対応する、現在の conductor core 側の入力。 -/
def CoreRecoveryEvent : Event → Prop
  | .operation .reconnect | .operation .recoveryContinue
  | .operation (.setDispatchHold false)
  | .sendResult _ _ | .reconnectResult _ _ | .tick _ => True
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
  | arrival arrivedKind arrivedId =>
      simp [CoreRecoveryEvent] at hRecovery
  | operation operation =>
      cases operation with
      | reconnect =>
          simp [step, hLease, hPending]
      | recoveryContinue =>
          simp [step, stepRecoveryConfirm, hLease, hPending]
      | setDispatchHold enabled =>
          cases enabled with
          | false =>
              simp [step, hLease, hPending]
          | true =>
              simp [CoreRecoveryEvent] at hRecovery
  | recoveryConfirm expectedAttemptId =>
      simp [CoreRecoveryEvent] at hRecovery
  | inboxGate gateEvent =>
      simp [CoreRecoveryEvent] at hRecovery
  | schedule scheduled =>
      simp [CoreRecoveryEvent] at hRecovery
  | sendStarted startedAttempt =>
      simp [CoreRecoveryEvent] at hRecovery
  | sendResult resultAttempt result =>
      simp [step, hLease, hPending]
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
初期 state から到達できる schedule 後・sendStarted 前の probe では、Flow 回復入力だけの
どの有限 core trace も pending item を eligible にしない。Flow `RecoveryPossible`
そのものではなく、現行 core 対応案にある未開始 lease の経路障害を具体化する。
-/
theorem recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath :
    ¬ ∃ trace t,
      CoreRun transition recoveryPossibleProbeAfterSelection trace t ∧
      (∀ entry, entry ∈ trace → CoreRecoveryEvent entry.1) ∧
      Ensemble.Flow.Eligible (projectState t) 7 := by
  have hSelectionEligible :
      selectionEligible recoveryPossibleProbeAfterArrival
        recoveryPossibleProbeSelection = true := by
    decide
  have hAfterSelection :
      recoveryPossibleProbeAfterSelection =
        { recoveryPossibleProbeAfterArrival with
          active := some (.send 0 recoveryPossibleProbeSelection false)
          nextAttempt := 1 } := by
    simp only [recoveryPossibleProbeAfterSelection, step]
    split
    · rfl
    · simp_all
  have hLease :
      recoveryPossibleProbeAfterSelection.active =
        some (.send 0 recoveryPossibleProbeSelection false) := by
    rw [hAfterSelection]
  have hPending :
      recoveryPossibleProbeAfterSelection.items 7 =
        some ⟨.worker, .pending⟩ := by
    rw [hAfterSelection]
    simp [recoveryPossibleProbeAfterArrival, initialState, step]
  exact pendingUnderUnstartedLeaseCannotBecomeFlowEligible
    recoveryPossibleProbeAfterSelection 0 recoveryPossibleProbeSelection
    7 .worker hLease hPending

end Ensemble.ToBe.ConductorCore
