import Ensemble.ToBe.ConductorCore

/-!
# inbox gate と batch budget の対応

旧 gate 入口の任意 state 等式と合成 state の局所検査を残す。旧 result trace は
未分類 result 入口の退役とともに除去し、正規 inbox の別経路とは同一視しない。
TS の queue 全体、operator の実操作、永続化結果の正しさはこの射影の対象外。
-/
namespace Ensemble.ToBe.ConductorGateTrace

open Ensemble.ToBe.ConductorCore

attribute [local simp] State.attention State.attentionAttemptId

/-- inbox gate reducer は主 reducer の event domain から同じ state/effect を返す。 -/
theorem inboxGateStepUsesMainReducer (s : State) (event : InboxGateEvent) :
    step s (.inboxGate event) = stepInboxGate s event := rfl

/-- inbox gate 専用入力は batch ledger・budget・lifecycle 欄を変更しない。 -/
theorem inboxGateStepPreservesCorePayload (s : State) (event : InboxGateEvent) :
    (stepInboxGate s event).1.items = s.items ∧
      (stepInboxGate s event).1.batchHistory = s.batchHistory ∧
      (stepInboxGate s event).1.autoSendBudgetUnits = s.autoSendBudgetUnits ∧
      (stepInboxGate s event).1.attention = s.attention ∧
      (stepInboxGate s event).1.attentionAttemptId = s.attentionAttemptId ∧
      (stepInboxGate s event).1.active = s.active := by
  cases event with
  | sizePreflightBlocked batch =>
      simp [stepInboxGate, addStopGate]
  | deliveryAckResult batch committed =>
      by_cases h : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates
      · by_cases hc : committed = true
        · simp [stepInboxGate, h, hc]
        · simp [stepInboxGate, h, hc]
      · simp [stepInboxGate, h]
  | discardRequested batch kind ids =>
      by_cases hk : kind == .ackPending
      · simp [stepInboxGate, hk]
      · by_cases hg : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
        · by_cases hp : s.pendingDiscard.isSome
          · simp [stepInboxGate, hk, hg, hp]
          · simp [stepInboxGate, hk, hg, hp]
        · simp [stepInboxGate, hk, hg]
  | discardResult batch kind ids committed =>
      by_cases hp : s.pendingDiscard = some (batch, kind)
      · by_cases hg : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates
        · by_cases hc : committed = true
          · simp [stepInboxGate, hp, hg, hc, removeStopGate]
          · simp [stepInboxGate, hp, hg, hc]
        · simp [stepInboxGate, hp, hg]
      · simp [stepInboxGate, hp]

/-- 外部 ack 成功が明示入力されたときだけ対象 batch の gate を除く。 -/
theorem committedAckRemovesOwnedGates (s : State) (batch : Ensemble.Vocabulary.BatchId)
    (hGate : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates) :
    (stepInboxGate s (.deliveryAckResult batch true)).1.stopGates =
      removeAcknowledgedBatchGates s.stopGates batch := by
  simp [stepInboxGate, hGate]

/-- 外部 ack 失敗は gate を保持し、再試行と通知を出す。 -/
theorem failedAckKeepsGates (s : State) (batch : Ensemble.Vocabulary.BatchId)
    (hGate : (⟨batch, .ackPending⟩ : StopGate) ∈ s.stopGates) :
    stepInboxGate s (.deliveryAckResult batch false) =
      (s, [.action (.retryDeliveryAck batch), .action (.notifyOperator .ackPending batch)]) := by
  simp [stepInboxGate, hGate]

/-- 対応する discard の外部成功に限り対象 gate を除く。 -/
theorem committedDiscardRemovesOwnedGate (s : State) (batch : Ensemble.Vocabulary.BatchId)
    (kind : StopGateKind) (ids : List EventId)
    (hPending : s.pendingDiscard = some (batch, kind))
    (hGate : (⟨batch, kind⟩ : StopGate) ∈ s.stopGates) :
    (stepInboxGate s (.discardResult batch kind ids true)).1.stopGates =
      removeStopGate s.stopGates batch kind := by
  simp [stepInboxGate, hPending, hGate]

/- 結果 event のない任意の合成 state で旧 gate の局所条件を検査する。到達性は主張しない。 -/
private def gateFixture : State :=
  { initialState with stopGates := [⟨7, .ackPending⟩, ⟨7, .retryExhausted⟩, ⟨8, .sizeBlocked⟩] }
#guard (stepInboxGate gateFixture (.deliveryAckResult 7 false)).1.stopGates == gateFixture.stopGates
#guard (stepInboxGate gateFixture (.deliveryAckResult 7 false)).2 ==
  [.action (.retryDeliveryAck 7), .action (.notifyOperator .ackPending 7)]
#guard (stepInboxGate gateFixture (.deliveryAckResult 7 true)).1.stopGates == [⟨8, .sizeBlocked⟩]
private def discardPending := (stepInboxGate gateFixture (.discardRequested 8 .sizeBlocked [8])).1
#guard discardPending.pendingDiscard == some (8, .sizeBlocked)
#guard (stepInboxGate discardPending (.discardResult 8 .sizeBlocked [8] true)).1.stopGates ==
  [⟨7, .ackPending⟩, ⟨7, .retryExhausted⟩]

/-- main reducer の event と、同じ一段から得る observation 列。 -/
def reducerTraceEntry (s : State) (event : Event) :
    Event × List CoreObservation :=
  (event, observations (step s event).2)

/-- event 列を main reducer に順に与えた終端 state。 -/
def reducerRunState (s : State) : List Event → State
  | [] => s
  | event :: rest => reducerRunState (step s event).1 rest

/-- event 列と、各時点の main reducer observation を対にした trace。 -/
def reducerRunTrace (s : State) : List Event → List (Event × List CoreObservation)
  | [] => []
  | event :: rest =>
      reducerTraceEntry s event :: reducerRunTrace (step s event).1 rest

/-- 任意の有限 event 列は、主 reducer の一段遷移を連ねた `CoreRun` になる。 -/
theorem reducerRunTraceIsCoreRun (s : State) (events : List Event) :
    CoreRun transition s (reducerRunTrace s events) (reducerRunState s events) := by
  induction events generalizing s with
  | nil =>
      exact CoreRun.nil s
  | cons event rest ih =>
      simp only [reducerRunTrace, reducerRunState]
      exact CoreRun.cons (transitionOfReducerStep s event)
        (ih (step s event).1)

end Ensemble.ToBe.ConductorGateTrace
