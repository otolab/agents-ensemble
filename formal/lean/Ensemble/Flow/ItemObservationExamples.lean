import Ensemble.Flow.ItemObservations

/-! # 項目観測の小さな正負例

人工的な一段 relation で文面の対象と欠落を確認する。runtime や上下の接続ではない。
-/

namespace Ensemble.Flow.ItemObservationExamples

open Ensemble.Flow Ensemble.Vocabulary

/-- 例で使う空の抽象状態。 -/
def empty : State where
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
  items := fun _ => none
  lastAttempt := fun _ => none
  completed := fun _ => False
  now := 0

/-- ID 7 の項目だけを置いた例示状態。 -/
def itemState (kind : ItemKind) (status : ItemStatus) : State :=
  { empty with items := fun id => if id = 7 then some ⟨kind, status⟩ else none }

/-- 指定した一段だけを含む例示 relation。 -/
def oneStep (before : State) (event : Event) (observations : List Observation)
    (after : State) : Transition :=
  fun s e obs t => s = before ∧ e = event ∧ obs = observations ∧ t = after

/-- 新規受理と状態の両方がある一段は受理条件を満たす。 -/
theorem acceptanceWitness :
    AcceptanceConsistent (oneStep empty (.arrival .worker 7) [.accepted 7 .worker]
      (itemState .worker .pending)) := by
  intro s e obs t edge id kind
  rcases edge with ⟨rfl, rfl, rfl, rfl⟩
  simp [itemState, empty, eq_comm]

/-- 受理観測だけでは受理条件を満たさない。 -/
theorem acceptanceWithoutStateRejected :
    ¬ AcceptanceConsistent (oneStep empty (.arrival .worker 7) [.accepted 7 .worker] empty) := by
  intro h
  have x := h empty (.arrival .worker 7) [.accepted 7 .worker] empty
    ⟨rfl, rfl, rfl, rfl⟩ 7 .worker
  simp [empty] at x

/-- 状態だけの新規受理も受理条件を満たさない。 -/
theorem acceptanceWithoutObservationRejected :
    ¬ AcceptanceConsistent (oneStep empty (.arrival .worker 7) [] (itemState .worker .pending)) := by
  intro h
  have x := h empty (.arrival .worker 7) [] (itemState .worker .pending)
    ⟨rfl, rfl, rfl, rfl⟩ 7 .worker
  simp [empty, itemState] at x

/-- pending からの破棄と観測を同時に記録する例。 -/
theorem discardWitness :
    PendingDiscardConsistent (oneStep (itemState .worker .pending) (.tick 0) [.discarded 7]
      (itemState .worker .discarded)) := by
  intro s e obs t edge id
  rcases edge with ⟨rfl, rfl, rfl, rfl⟩
  simp [itemState, empty, Pending]

/-- 破棄観測だけでは破棄条件を満たさない。 -/
theorem discardWithoutStateRejected :
    ¬ PendingDiscardConsistent (oneStep (itemState .worker .pending) (.tick 0) [.discarded 7]
      (itemState .worker .pending)) := by
  intro h
  have x := h _ _ _ _ ⟨rfl, rfl, rfl, rfl⟩ 7
  simp [itemState, empty, Pending] at x

/-- 状態だけの破棄も破棄条件を満たさない。 -/
theorem discardWithoutObservationRejected :
    ¬ PendingDiscardConsistent (oneStep (itemState .worker .pending) (.tick 0) []
      (itemState .worker .discarded)) := by
  intro h
  have x := h _ _ _ _ ⟨rfl, rfl, rfl, rfl⟩ 7
  simp [itemState, empty, Pending] at x

/-- 例示 classifier。ID 7 を retry 対象とし、観測や事後状態を見ない。 -/
def reportScope : WatchRetryScope := fun _ _ id => id = 7

/-- 旧 send result 条件を使わない、対象 report の再待機の例。 -/
theorem retryWitness :
    WatchRetryConsistent reportScope
      (oneStep (itemState .watchReport .dispatched) (.tick 0) [.requeued 7]
        (itemState .watchReport .pending)) := by
  intro s e obs t edge id scope
  rcases edge with ⟨rfl, rfl, rfl, rfl⟩
  simp [reportScope] at scope
  subst id
  simp [itemState, empty]

/-- 対象 report の再待機に観測がなければ条件に反する。 -/
theorem retryWithoutObservationRejected :
    ¬ WatchRetryConsistent reportScope
      (oneStep (itemState .watchReport .dispatched) (.tick 0) []
        (itemState .watchReport .pending)) := by
  intro h
  have x := h _ _ _ _ ⟨rfl, rfl, rfl, rfl⟩ 7 rfl
  simp [itemState, empty] at x

/-- 対象 report の観測だけで再待機しなければ条件に反する。 -/
theorem retryWithoutStateRejected :
    ¬ WatchRetryConsistent reportScope
      (oneStep (itemState .watchReport .dispatched) (.tick 0) [.requeued 7]
        (itemState .watchReport .dispatched)) := by
  intro h
  have x := h _ _ _ _ ⟨rfl, rfl, rfl, rfl⟩ 7 rfl
  simp [itemState, empty] at x

/-- 対象として分類した user input を report の再投入とは認めない。 -/
theorem retryWrongKindRejected :
    ¬ WatchRetryConsistent reportScope
      (oneStep (itemState .operatorInput .dispatched) (.tick 0) [.requeued 7]
        (itemState .operatorInput .pending)) := by
  intro h
  have x := h _ _ _ _ ⟨rfl, rfl, rfl, rfl⟩ 7 rfl
  simp [itemState, empty] at x

/-- 対象外の項目変化には、この retry 条件は何も課さない。 -/
theorem retryOutsideScope :
    WatchRetryConsistent (fun _ _ _ => False)
      (oneStep (itemState .operatorInput .dispatched) (.tick 0) []
        (itemState .operatorInput .pending)) := by
  intro _ _ _ _ _ _ impossible
  exact False.elim impossible

/-- attempt 42 の send lease がある状態。 -/
def sending : State := { empty with lease := some (.send 42) }

/-- attempt 42 を完了として保持する状態。 -/
def completed : State := { empty with completed := fun id => id = 42 }

/-- 例示受理分類。前後状態や観測から完了を作らない。 -/
def acceptCompleted : ResultAcceptance := fun _ e => e = .sendResult 42 .completed

/-- 相関し受理された完了結果で新規記録できる。 -/
theorem completionWitness :
    CompletionRecordConsistent acceptCompleted
      (oneStep sending (.sendResult 42 .completed) [] completed) := by
  intro s e obs t edge attempt
  rcases edge with ⟨rfl, rfl, rfl, rfl⟩
  simp [sending, completed, empty, acceptCompleted, CorrelatedCompletedResult, eq_comm]

/-- 受理済み・相関済みの結果なのに記録しない場合を拒む。 -/
theorem acceptedCompletionWithoutRecordRejected :
    ¬ CompletionRecordConsistent acceptCompleted
      (oneStep sending (.sendResult 42 .completed) [] sending) := by
  intro h
  have x := h _ _ _ _ ⟨rfl, rfl, rfl, rfl⟩ 42
  simp [sending, empty, acceptCompleted, CorrelatedCompletedResult] at x

/-- 例示 batch の直近 attempt は結果未確定である。 -/
def pendingBatch : BatchRecord :=
  ⟨5, [], [{ attempt := 42, origin := .initialSend, result := none }]⟩

/-- 例示 batch の履歴だけを持つ状態。 -/
def batchSending : State :=
  { empty with batchHistory := fun id => if id = 5 then some pendingBatch else none }

/-- batch の completed event と直近未確定 attempt を相関できる。 -/
theorem batchCompletionCorrelation :
    CorrelatedCompletedResult batchSending (.batchSendResult 5 42 .completed) 42 := by
  right
  exact ⟨5, pendingBatch, rfl, by simp [batchSending], rfl,
    ⟨[], .initialSend, rfl⟩⟩

/-- batch の受理済み完了結果でも同じ attempt の新規記録を要求する。 -/
theorem batchCompletionWitness :
    CompletionRecordConsistent (fun _ e => e = .batchSendResult 5 42 .completed)
      (oneStep batchSending (.batchSendResult 5 42 .completed) [] completed) := by
  intro s e obs t edge attempt
  rcases edge with ⟨rfl, rfl, rfl, rfl⟩
  constructor
  · simp [batchSending, empty]
  · intro _
    constructor
    · intro recorded
      have same : attempt = 42 := recorded
      subst attempt
      exact ⟨rfl, batchCompletionCorrelation⟩
    · rintro ⟨_, correlated⟩
      rcases correlated with ⟨impossible, _⟩ | ⟨batch, record, same, _⟩
      · cases impossible
      · cases same
        rfl

/-- 保存済みの完了は、別の event でも残る。 -/
theorem completionPreserved :
    CompletionRecordConsistent (fun _ _ => False)
      (oneStep completed (.tick 0) [] completed) := by
  intro s e obs t edge attempt
  rcases edge with ⟨rfl, rfl, rfl, rfl⟩
  simp [completed, empty]

/-- lease が一致していても、未受理と分類された結果は no-op でよい。 -/
theorem unacceptedMatchingCompletionMayStutter :
    CompletionRecordConsistent (fun _ _ => False)
      (oneStep sending (.sendResult 42 .completed) [] sending) := by
  intro s e obs t edge attempt
  rcases edge with ⟨rfl, rfl, rfl, rfl⟩
  simp [sending, empty]

/-- 未受理の stale な completed event は no-op でよい。 -/
theorem staleCompletionMayStutter :
    CompletionRecordConsistent (fun _ _ => False)
      (oneStep empty (.sendResult 42 .completed) [] empty) := by
  intro s e obs t edge attempt
  rcases edge with ⟨rfl, rfl, rfl, rfl⟩
  simp [empty]

/-- 対象 attempt と相関しない結果による新規記録を拒む。 -/
theorem uncorrelatedCompletionRejected :
    ¬ CompletionRecordConsistent acceptCompleted
      (oneStep empty (.sendResult 42 .completed) [] completed) := by
  intro h
  have x := h _ _ _ _ ⟨rfl, rfl, rfl, rfl⟩ 42
  simp [empty, completed, acceptCompleted, CorrelatedCompletedResult] at x

/-- 既存の完了記録が消えることを拒む。 -/
theorem completionLossRejected :
    ¬ CompletionRecordConsistent (fun _ _ => False)
      (oneStep completed (.tick 0) [] empty) := by
  intro h
  have x := h _ _ _ _ ⟨rfl, rfl, rfl, rfl⟩ 42
  simp [empty, completed] at x

end Ensemble.Flow.ItemObservationExamples
