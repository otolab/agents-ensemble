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
  have hStep : stepInboxGate s (.deliveryAckResult batch true) =
      (s.withStopGates (removeAcknowledgedBatchGates s.stopGates batch), []) := by
    simp [stepInboxGate, hGate]
  rw [hStep]
  exact State.stopGates_withStopGates _ _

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
  have hStep : stepInboxGate s (.discardResult batch kind ids true) =
      ((s.withPendingDiscard none).withStopGates (removeStopGate s.stopGates batch kind),
        [.observation (.inboxDiscarded batch ids)]) := by
    simp [stepInboxGate, hPending, hGate]
  rw [hStep]
  exact State.stopGates_withStopGates _ _

/- 結果 event のない任意の合成 state で旧 gate の局所条件を検査する。到達性は主張しない。 -/
/-- 旧 gate の局所条件を確認する、到達性を仮定しない入力。 -/
private def gateFixture : State :=
  initialState.withStopGates [⟨7, .ackPending⟩, ⟨7, .retryExhausted⟩, ⟨8, .sizeBlocked⟩]
#guard (stepInboxGate gateFixture (.deliveryAckResult 7 false)).1.stopGates == gateFixture.stopGates
#guard (stepInboxGate gateFixture (.deliveryAckResult 7 false)).2 ==
  [.action (.retryDeliveryAck 7), .action (.notifyOperator .ackPending 7)]
#guard (stepInboxGate gateFixture (.deliveryAckResult 7 true)).1.stopGates == [⟨8, .sizeBlocked⟩]
/-- 重複と順序を含む旧入力を正規 gate 欄に保持する合成例。 -/
private def duplicateGateFixture : State := initialState.withStopGates
  [⟨7, .ackPending⟩, ⟨8, .sizeBlocked⟩, ⟨7, .retryExhausted⟩, ⟨7, .ackPending⟩]
#guard duplicateGateFixture.canonical.inbox.gates ==
  [⟨7, .ack⟩, ⟨8, .size⟩, ⟨7, .budget⟩, ⟨7, .ack⟩]
#guard (stepInboxGate duplicateGateFixture (.sizePreflightBlocked 9)).1.canonical.inbox.gates ==
  ConductorTransitionContract.InboxBudget.addGate duplicateGateFixture.canonical.inbox.gates ⟨9, .size⟩
#guard (stepInboxGate duplicateGateFixture (.sizePreflightBlocked 8)).1.canonical.inbox.gates ==
  ConductorTransitionContract.InboxBudget.addGate duplicateGateFixture.canonical.inbox.gates ⟨8, .size⟩
#guard (stepInboxGate duplicateGateFixture (.deliveryAckResult 7 true)).1.canonical.inbox.gates ==
  [⟨8, .size⟩]
/-- 重複 gate のある合成 state で discard の外部結果を待つ。 -/
private def duplicatePending :=
  (stepInboxGate duplicateGateFixture (.discardRequested 8 .sizeBlocked [8])).1
#guard (stepInboxGate duplicatePending (.discardResult 8 .sizeBlocked [8] true)).1.canonical.inbox.gates ==
  ConductorTransitionContract.InboxBudget.removeGate duplicateGateFixture.canonical.inbox.gates ⟨8, .size⟩
/-- 合成 state 上で discard の外部結果を待つ例。 -/
private def discardPending := (stepInboxGate gateFixture (.discardRequested 8 .sizeBlocked [8])).1
#guard discardPending.pendingDiscard == some (8, .sizeBlocked)
#guard discardPending.canonical.inbox.discard == some ⟨8, .size⟩
#guard (stepInboxGate discardPending (.discardResult 8 .sizeBlocked [8] true)).1.stopGates ==
  [⟨7, .ackPending⟩, ⟨7, .retryExhausted⟩]
#guard (stepInboxGate discardPending (.discardResult 8 .sizeBlocked [8] false)).1.canonical.inbox.discard.isNone
#guard (stepInboxGate discardPending (.discardResult 8 .sizeBlocked [8] false)).2 ==
  [.action (.notifyOperator .discardFailed 8)]
#guard (stepInboxGate discardPending (.discardResult 7 .retryExhausted [7] true)).1.canonical.inbox.discard ==
  some ⟨8, .size⟩
#guard (stepInboxGate discardPending (.discardRequested 7 .retryExhausted [7])).2.isEmpty
/- 旧 gate のみを持つこの合成 state は正規 batch を持たない。両入口の受理は異なる。 -/
#guard (ConductorTransitionContract.stepConductor gateFixture.canonical
  (.inboxEvent (.discard 8 .size) false none none)).state.inbox.discard.isNone
/-- 正規欄の任意の ack 理由も旧 reader では情報を失わない。 -/
private def arbitraryCanonicalDiscard := gateFixture.withPendingDiscard (some (12, .ackPending))
#guard arbitraryCanonicalDiscard.canonical.inbox.discard == some ⟨12, .ack⟩
#guard arbitraryCanonicalDiscard.pendingDiscard == some (12, .ackPending)

/-- 旧 initial から gate 入力を二回与え、唯一の正規 discard 欄へ設定する例。 -/
private def reachableGate := (step initialState (.inboxGate (.sizePreflightBlocked 8))).1
#guard reachableGate.stopGates == [⟨8, .sizeBlocked⟩]
#guard reachableGate.canonical.inbox.gates == [⟨8, .size⟩]
/-- 上の旧 gate に対応する discard を要求した状態。 -/
private def reachablePending :=
  (step reachableGate (.inboxGate (.discardRequested 8 .sizeBlocked []))).1
#guard reachablePending.pendingDiscard == some (8, .sizeBlocked)
#guard reachablePending.canonical.inbox.discard == some ⟨8, .size⟩

/-- 実到達性を仮定しない ready batch。旧 gate の入力と正規 phase guard を比較する。 -/
private def readyBatchFixture : State :=
  { initialState with canonical := { initialState.canonical with
      inbox := { initialState.canonical.inbox with batches := [
        { id := 8, items := [], exempt := false, phase := .ready, units := 0 }] } } }
#guard (stepInboxGate readyBatchFixture (.sizePreflightBlocked 8)).1.stopGates == [⟨8, .sizeBlocked⟩]
#guard (ConductorTransitionContract.stepConductor readyBatchFixture.canonical
  (.inboxEvent (.sizeResult 8 false) false none none)).state.inbox.gates.isEmpty
/-- 旧・正規の理由と batch を揃えても ready phase は正規 discard を拒否する。 -/
private def readyDiscardFixture : State :=
  readyBatchFixture.withStopGates [⟨8, .sizeBlocked⟩]
#guard (stepInboxGate readyDiscardFixture (.discardRequested 8 .sizeBlocked [8])).1.pendingDiscard ==
  some (8, .sizeBlocked)
#guard (ConductorTransitionContract.stepConductor readyDiscardFixture.canonical
  (.inboxEvent (.discard 8 .size) false none none)).state.inbox.discard.isNone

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
