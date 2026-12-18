import Ensemble.Bridges.ObservedHistoryStoppedChecks

/-! 観測履歴の限定された検査。 -/
namespace Ensemble.Bridges.ObservedHistory
open Ensemble.Bridges.Composition
open Ensemble.Bridges.ConductorDispatchLifecycle
open Ensemble.Flow
open Ensemble.Vocabulary

/-- 通常入力を送信して、指定した未完了結果を受けた固定の具体履歴。 -/
def failedInputHistoryFor
    (id : Nat) (status : ConductorTransitionContract.SendStatus) (failureClass : FailureClass)
    (nonCompletion : NonCompletion) : History :=
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let failure : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status, failureClass, nonCompletion }
  let h := accept {} { id, user := true, bytes := 1 } .operatorInput
  let h := internal h (.operatorBeginCommit 10 cfg 0 true false)
  let h := dispatch h "" ""
  sendResult h failure

/-- 既存の代表的な transport 失敗履歴。 -/
def failedInputHistory : History := failedInputHistoryFor 7 .other .transport .unknown

/- 保存待ちの停止・例外でも、未完了結果の分類をそのまま観測する。 -/
#guard (decide (
  let failed := failedInputHistoryFor 7 .other .transport .failed
  let unknown := failedInputHistoryFor 7 .other .transport .unknown
  let stoppedFailed := retryStopped (internal failed .operatorInputEnd)
  let stoppedUnknown := retryStopped (internal unknown .operatorInputEnd)
  let exceptionFailed := retryException failed
  let exceptionUnknown := retryException unknown
  ⟨.operator, .sendResult 1 .failed, []⟩ ∈ stoppedFailed.entries ∧
    ⟨.operator, .sendResult 1 .unknown, []⟩ ∈ stoppedUnknown.entries ∧
    ⟨.operator, .sendResult 1 .failed, []⟩ ∈ exceptionFailed.entries ∧
    ⟨.operator, .sendResult 1 .unknown, []⟩ ∈ exceptionUnknown.entries
))

/-- 未完了 input の再送抑止を調べる有限探索用の具体操作。 -/
inductive InputReplayAction where
  | nextInput | saveRetry | reconnect | select | dispatch
  deriving BEq, DecidableEq

/-- 固定操作を同じ具体履歴へ適用する。新しい入力には異なる abstract ID を使う。 -/
def inputReplayStepFor (id : Nat) (h : History) : InputReplayAction → History
  | .nextInput => accept h { id := id + 1, user := true, bytes := 1 } .operatorInput
  | .saveRetry => retrySaved h
  | .reconnect => operatorReconnectResult (operatorBeginReconnect (operatorRequestReconnect h) 40) true
  | .select => internal h (.operatorBeginCommit 11
      { maxWait := 0, idleAging := 10, maxUserBytes := 100 } 0 true false)
  | .dispatch => dispatch h "" ""

/-- 固定5操作から指定長以下の列を列挙する。 -/
def inputReplayTraces : Nat → List (List InputReplayAction)
  | 0 => [[]]
  | n + 1 =>
    let shorter := inputReplayTraces n
    shorter ++ (shorter.filter (fun trace => trace.length == n)).flatMap
      (fun trace => [.nextInput, .saveRetry, .reconnect, .select, .dispatch].map
        (fun event => trace ++ [event]))

/- 固定探索する結果値。`.other` は operator runner で再送されない失敗結果をまとめた値、
   `.running` は未完了の status を表す。failure class と status の積はモデル上の入力域であり、
   すべての組合せが TS runtime で観測されたと主張しない。 -/
def inputReplayOutcomes : List (ConductorTransitionContract.SendStatus × FailureClass) :=
  [(.other, .auth), (.other, .transport),
    (.other, .providerError), (.other, .cancelled),
    (.other, .sendRejected), (.running, .incompleteStatus)]

/-- 固定失敗後の操作列で、最初の入力 ID の dispatch は一回だけか。 -/
def noRepeatedInputDispatchFor
    (id : Nat) (status : ConductorTransitionContract.SendStatus) (failureClass : FailureClass)
    (nonCompletion : NonCompletion)
    (events : List InputReplayAction) : Bool :=
  let initial := failedInputHistoryFor id status failureClass nonCompletion
  let h := events.foldl (inputReplayStepFor id) initial
  (h.concreteMarks.filter fun mark => match mark with
    | .dispatched .operator ids _ => ids.contains id
    | _ => false).length == 1

/- 入力 ID 7 / 8、6種類の status / failureClass と failed / unknown、
   固定5操作の長さ4以下781列を検査する。新規 ID id+1 の入力・retry 保存・
   reconnect の要求/開始/成功の固定列・選択・send 開始を含む。
   分類は caller の入力であり、failureClass や旧 availability からは推測しない。
   これは #855 の広い履歴量化や TS の runtime 到達性を証明するものではない。 -/
#guard (failedInputHistory.delayedFailure.isSome)
#guard ((inputReplayTraces 4).length == 781)
#guard ([7, 8].all fun id =>
  inputReplayOutcomes.all fun (status, failureClass) =>
    [NonCompletion.failed, .unknown].all fun result =>
      (inputReplayTraces 4).all fun events =>
        noRepeatedInputDispatchFor id status failureClass result events)

/- retry 保存後、期限前の frozen batch と別 session の ready report を
   同じ具体履歴に保持し、選択を検査する。 -/
def retrySessionHistoryAfterSave
    (nonCompletion : NonCompletion) (sendNow : Nat) : History := Id.run do
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let input : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .other, failureClass := .transport, nonCompletion }
  let mut h := accept {} { id := 7, user := false, session := "a", reportId := some "r" } .watchReport
  h := internal h (.operatorBeginCommit 10 cfg 0 true false)
  h := internal h (.operatorCommitApply "batch" "payload" 0)
  h := dispatch h "batch" "payload"
  h := { h with operatorNow := sendNow }
  h := sendResult h input
  return retrySaved h

def retrySessionHistoryAt
    (nonCompletion : NonCompletion) (sendNow : Nat) : History :=
  accept
    (retrySessionHistoryAfterSave nonCompletion sendNow)
    { id := 22, user := false, session := "b", reportId := some "s" } .watchReport

def retrySessionHistoryFor (nonCompletion : NonCompletion) : History :=
  retrySessionHistoryAt nonCompletion 0

/- 両方の未完了結果は agentStatus を failed にするが、遅延結果の観測は混同しない。
   transport だけから failed を決めるのではなく、各例で分類を指定する。 -/
#guard (decide (
  let failed := retrySessionHistoryFor .failed
  let unknown := retrySessionHistoryFor .unknown
  failed.concrete.operator.lifecycle.agentStatus = .failed ∧
    unknown.concrete.operator.lifecycle.agentStatus = .failed ∧
    ⟨.operator, .sendResult 1 .failed, [.requeued 7]⟩ ∈ failed.entries ∧
    ⟨.operator, .sendResult 1 .unknown, [.requeued 7]⟩ ∈ unknown.entries
))

/-- 再送選択の前に、失敗した agent を reconnect する固定列。 -/
def retrySessionHistory : History :=
  let h := retrySessionHistoryFor .unknown
  operatorReconnectResult (operatorBeginReconnect (operatorRequestReconnect h) 40) true

/- 時刻 100 に未完了結果を受けた retry。 -/
def retrySessionHistoryAt100 : History :=
  retrySessionHistoryAt .unknown 100

/- retry deadline の再照合を、実際の履歴の内部 transition として保持する。 -/
def retrySessionReconnectedNoRefreshAt900 : History := Id.run do
  let mut h := retrySessionHistoryAfterSave .unknown 100
  h := operatorRequestReconnect h
  h := operatorBeginReconnect h 40
  return operatorReconnectResult h true

/- retry deadline の再照合を、実際の履歴の内部 transition として保持する。 -/
def retrySessionAfterRefreshAt900 : History := Id.run do
  let mut h := retrySessionReconnectedNoRefreshAt900
  let persisted := ((h.concrete.operator.queue.pending ++ h.concrete.operator.queue.held).find?
    (fun event => event.reportId == some "r")).get!
  h := { h with operatorNow := 900 }
  h := internal h (.operatorRefreshReport { persisted with retryReadyAt := some 5100 } persisted.readyAt)
  return h

/- 同じ reconnect 状態で refresh を挟まず、時刻 5200 に session b を受理する。 -/
def retrySessionNoRefreshBeforeSelectionAt5200 : History := Id.run do
  let mut h := retrySessionReconnectedNoRefreshAt900
  h := { h with operatorNow := 5200 }
  return accept h { id := 22, user := false, session := "b", reportId := some "s" } .watchReport

/- refresh 後、同じ時刻 5200 に session b を受理した選択直前の具体状態。 -/
def retrySessionAfterRefreshBeforeSelectionAt5200 : History := Id.run do
  let mut h := retrySessionAfterRefreshAt900
  h := { h with operatorNow := 5200 }
  return accept h { id := 22, user := false, session := "b", reportId := some "s" } .watchReport

/- unavailable なまま session b が到着しても lifecycle gate は選択を開始させない。 -/
def retrySessionWhileUnavailable : History := Id.run do
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let mut h := retrySessionHistoryAfterSave .unknown 100
  h := { h with operatorNow := 5200 }
  h := accept h { id := 22, user := false, session := "b", reportId := some "s" } .watchReport
  return internal h (.operatorBeginCommit 41 cfg 5200 true false)

#guard (decide (
  let h := retrySessionAfterRefreshAt900
  h.supported &&
    h.concrete.operator.lifecycle.available &&
    h.concrete.operator.lifecycle.canDispatch &&
    h.concrete.operator.retryStoredAt == some 5100 &&
    h.concrete.operator.queue.retryById == [("r", 5100)] &&
    h.concrete.operator.queue.pending.any (fun event =>
      event.reportId == some "r" && event.readyAt == 5100 &&
        event.retryReadyAt == some 5100 && event.frozenBatchId == some "batch") &&
    h.items == retrySessionReconnectedNoRefreshAt900.items &&
    h.entries.any (fun entry => entry.event == .tick 900)
))

#guard (decide (
  let h := retrySessionWhileUnavailable
  let before := retrySessionHistoryAfterSave .unknown 100
  h.supported &&
    !h.concrete.operator.lifecycle.canDispatch &&
    h.concrete.operator.queue.pending.any (fun event => event.reportId == some "r") &&
    h.concrete.operator.queue.pending.any (fun event => event.reportId == some "s") &&
    h.concrete.operatorPreparing.isNone &&
    h.concrete.operatorSend.isNone &&
    h.concreteMarks == before.concreteMarks
))

/- refresh は追跡項目とローカル期限を保ち、選択結果を変えない。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let before := retrySessionNoRefreshBeforeSelectionAt5200
  let after := retrySessionAfterRefreshBeforeSelectionAt5200
  let beforeObserved := observeDispatchHeld before .operator
  let afterObserved := observeDispatchHeld after .operator
  let beforeSelected := (before.concrete.operator.queue.selectBatch
    before.concrete.operator.selection cfg 5200).2
  let afterSelected := (after.concrete.operator.queue.selectBatch
    after.concrete.operator.selection cfg 5200).2
  beforeObserved.retry == afterObserved.retry &&
    beforeObserved.now == afterObserved.now &&
    beforeObserved.items 7 == afterObserved.items 7 &&
    beforeObserved.items 22 == afterObserved.items 22 &&
    before.concrete.operator.queue.pending.any
      (fun event => event.id == 8 && event.reportId == some "r" &&
        event.retryReadyAt == some 5100 && event.readyAt == 0) &&
    after.concrete.operator.queue.pending.any
      (fun event => event.id == 8 && event.reportId == some "r" &&
        event.retryReadyAt == some 5100 && event.readyAt == 5100) &&
    (beforeSelected.any (fun batch =>
      batch.session == some "a" && batch.events.any (fun event => event.id == 8))) &&
    (afterSelected.any (fun batch =>
      batch.session == some "a" && batch.events.any (fun event => event.id == 8))) &&
    beforeObserved.now == afterObserved.now
))

/- 抽象の retry / item / time フィールドでは refresh 前後を区別できない。
   この射影だけで Eligible 全体や abstract transition equivalence は主張しない。 -/
#guard (decide (
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let h := retrySessionAfterRefreshAt900
  let observed := observeDispatchHeld h .operator
  let selected := (h.concrete.operator.queue.selectBatch
    h.concrete.operator.selection cfg 900).2
  observed.retry == .none && observed.now == 900 &&
    observed.available && !observed.attention && observed.lease.isNone &&
    observed.items 7 == some ⟨.watchReport, .pending⟩ &&
    selected.isNone &&
    h.concrete.operator.queue.pending.any
      (fun event => event.reportId == some "r" &&
        event.retryReadyAt == some 5100 && event.readyAt == 5100)
))

#guard (decide (
  let h := retrySessionHistoryAt100
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let beforeQueueDeadline :=
    (h.concrete.operator.queue.selectBatch h.concrete.operator.selection cfg 5099).2
  let atQueueDeadline :=
    (h.concrete.operator.queue.selectBatch h.concrete.operator.selection cfg 5100).2
  h.concrete.operator.retryStoredAt == some 5100 &&
    h.concrete.operator.queue.pending.any
      (fun e => e.id == 8 && e.retryReadyAt == some 5100 && e.frozenBatchId == some "batch") &&
    beforeQueueDeadline.any (fun b => b.session == some "b" && b.events.any (fun e => e.id == 22)) &&
    atQueueDeadline.any (fun b => b.session == some "a" && b.events.any (fun e => e.id == 8))
))

#guard (decide (
  let h := retrySessionHistory
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let s := observeDispatchHeld h .operator
  let selected := (h.concrete.operator.queue.selectBatch h.concrete.operator.selection cfg 0).2
  let beforeDeadline := (h.concrete.operator.queue.selectBatch h.concrete.operator.selection cfg 4999).2
  let atDeadline := (h.concrete.operator.queue.selectBatch h.concrete.operator.selection cfg 5000).2
  h.concrete.operator.queue.pending.any (fun e => e.session == "a" && e.frozenBatchId == some "batch" && e.retryReadyAt == some 5000) &&
  selected.any (fun b => b.session == some "b" && b.events.any (fun e => e.id == 22)) &&
  beforeDeadline.any (fun b => b.session == some "b" && b.events.any (fun e => e.id == 22)) &&
  atDeadline.any (fun b => b.session == some "a" && b.events.any (fun e => e.id == 8)) &&
  s.retry == .none && s.available && !s.attention && s.lease == none &&
  s.items 7 == some ⟨.watchReport, .pending⟩ && s.items 22 == some ⟨.watchReport, .pending⟩ &&
  s.conversationHold == false && s.reportHold == false
))

/- ready な別 session を dispatch して ack を終えた後も、retry report は期限まで残る。 -/
def retrySessionAfterOtherDispatch : History := Id.run do
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let success : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .completed, failureClass := .transport }
  let mut h := retrySessionHistory
  h := internal h (.operatorBeginCommit 20 cfg 0 true false)
  h := internal h (.operatorCommitApply "batch-b" "payload-b" 0)
  h := dispatch h "batch-b" "payload-b"
  h := sendResult h success
  h := operatorAckStep h (.operatorAckResult true 0)
  return operatorAckStep h .operatorFinishAcknowledged

/- 期限到来後に frozen retry を dispatch する同一 concrete history。 -/
def retrySessionAfterRetryDispatch : History := Id.run do
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let mut h := retrySessionAfterOtherDispatch
  h := internal h (.operatorBeginCommit 21 cfg 5000 true false)
  h := internal h (.operatorCommitApply "batch-a" "payload-a" 5000)
  return dispatch h "batch-a" "payload-a"

/- 別 session を先に送っても retry report は保留に残り、期限後の dispatch で追跡を閉じる。 -/
#guard (decide (
  let afterOther := retrySessionAfterOtherDispatch
  let afterRetry := retrySessionAfterRetryDispatch
  afterOther.supported &&
    afterOther.concrete.operator.queue.pending.any
      (fun e => e.id == 8 && e.retryReadyAt == some 5000 && e.frozenBatchId == some "batch") &&
    afterOther.items.any (fun i => i.logicalId == 7 && i.concreteId == 8 && i.pending && i.lastAttempt == some 1) &&
    afterOther.items.any (fun i => i.logicalId == 22 && !i.pending && i.lastAttempt == some 3) &&
    afterRetry.supported && !(afterRetry.concrete.operator.queue.pending.any (fun e => e.id == 8)) &&
    afterRetry.items.any (fun i => i.logicalId == 7 && !i.pending && i.lastAttempt == some 4) &&
    afterRetry.items.any (fun i => i.logicalId == 22 && !i.pending && i.lastAttempt == some 3)
))

/- unavailable になった session a の report retry を保持した具体履歴で reconnect
   成功後、ready な session b と期限待ちの a を別々に選択できるかを調べる。 -/
def retrySessionAfterReconnect : History := Id.run do
  let mut h := retrySessionHistoryFor .unknown
  h := operatorRequestReconnect h
  h := operatorBeginReconnect h 30
  return operatorReconnectResult h true

def retryReconnectAfterOtherDispatch : History := Id.run do
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let success : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .completed, failureClass := .transport }
  let mut h := retrySessionAfterReconnect
  h := internal h (.operatorBeginCommit 31 cfg 0 true false)
  h := internal h (.operatorCommitApply "batch-b" "payload-b" 0)
  h := dispatch h "batch-b" "payload-b"
  h := sendResult h success
  h := operatorAckStep h (.operatorAckResult true 0)
  return operatorAckStep h .operatorFinishAcknowledged

def retryReconnectAfterRetryDispatch : History := Id.run do
  let cfg : Ensemble.Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let mut h := retryReconnectAfterOtherDispatch
  h := internal h (.operatorBeginCommit 32 cfg 5000 true false)
  h := internal h (.operatorCommitApply "batch-a" "payload-a" 5000)
  return dispatch h "batch-a" "payload-a"

/- reconnect は availability だけを戻し、retry deadline は維持する。
   期限前は session b、期限到来後は session a が同じ履歴から選択される。 -/
#guard (decide (
  let reconnected := retrySessionAfterReconnect
  ! (retrySessionHistoryFor .unknown).concrete.operator.lifecycle.available &&
    reconnected.concrete.operator.lifecycle.available &&
    reconnected.concrete.operator.lifecycle.agentStatus == .unknown &&
    reconnected.concrete.operator.pendingReconnects == 0 &&
    reconnected.concrete.operator.queue.pending.any
      (fun e => e.id == 8 && e.retryReadyAt == some 5000 && e.frozenBatchId == some "batch") &&
    reconnected.entries.any (fun e => e.event == .reconnectResult true)
))

#guard (decide (
  let beforeRetry := retryReconnectAfterOtherDispatch
  beforeRetry.supported &&
    beforeRetry.concreteMarks.any (fun mark => mark == .selected .operator [22]) &&
    beforeRetry.concrete.operator.queue.pending.any
      (fun e => e.id == 8 && e.retryReadyAt == some 5000 && e.frozenBatchId == some "batch") &&
    beforeRetry.items.any
      (fun i => i.logicalId == 7 && i.concreteId == 8 && i.pending && i.lastAttempt == some 1) &&
    beforeRetry.items.any
      (fun i => i.logicalId == 22 && !i.pending && i.lastAttempt == some 3)
))

#guard (decide (
  let afterRetry := retryReconnectAfterRetryDispatch
  afterRetry.supported &&
    !(afterRetry.concrete.operator.queue.pending.any (fun e => e.id == 8)) &&
    afterRetry.items.any (fun i => i.logicalId == 7 && !i.pending && i.lastAttempt == some 4) &&
    afterRetry.items.any (fun i => i.logicalId == 22 && !i.pending && i.lastAttempt == some 3)
))

/- reconnect 要求と成功結果は具体 report の retry・frozen・hold・attention を変えない。
   availability と reconnect lease / 要求数は reconnect の対象なので比較から除く。 -/
#guard (decide (
  let before := retrySessionHistoryFor .unknown
  let requested := operatorRequestReconnect before
  let begun := operatorBeginReconnect requested 30
  let after := operatorReconnectResult begun true
  let s := observeDispatchHeld before .operator
  let t := observeDispatchHeld after .operator
  let frozenA (h : History) :=
    h.concrete.operator.queue.pending.any
      (fun event => event.id == 8 && event.frozenBatchId == some "batch")
  let frozenB (h : History) :=
    h.concrete.operator.queue.pending.any
      (fun event => event.id == 22 && event.frozenBatchId.isSome)
  s.retry == t.retry &&
    frozenA before == frozenA after && frozenB before == frozenB after &&
    s.reportHold == t.reportHold &&
    s.conversationHold == t.conversationHold &&
    s.dispatchHold == t.dispatchHold &&
    s.attention == t.attention &&
    s.items 7 == t.items 7 && s.items 22 == t.items 22 &&
    !s.available && t.available
))

/- #855 の operation.reconnect に対応させた要求遷移では、保護対象を保持する。 -/
#guard (decide (
  let before := retrySessionHistoryFor .unknown
  let requested := operatorRequestReconnect before
  let s := observeDispatchHeld before .operator
  let t := observeDispatchHeld requested .operator
  s.retry == t.retry &&
    s.reportHold == t.reportHold &&
    s.conversationHold == t.conversationHold &&
    s.dispatchHold == t.dispatchHold &&
    s.attention == t.attention &&
    s.available == t.available &&
    s.items 7 == t.items 7 && s.items 22 == t.items 22 &&
    before.concrete.operator.queue.pending.any
      (fun event => event.id == 8 && event.frozenBatchId == some "batch") ==
    requested.concrete.operator.queue.pending.any
      (fun event => event.id == 8 && event.frozenBatchId == some "batch")
))

/-- #855 では frozen を忠実に写す限り、別 session でも非 frozen report は eligible でない。 -/
theorem frozen_blocks_other_report (s : State) (a b : EventId)
    (f : s.frozen a) (nf : ¬ s.frozen b)
    (item : s.items b = some ⟨.watchReport, .pending⟩) : ¬ Eligible s b := by
  intro ⟨kind, pending, _, _, tail⟩
  have eq : kind = .watchReport := by
    unfold Pending at pending
    rw [item] at pending
    cases pending
    rfl
  subst kind
  rcases tail with ne | ⟨_, _, _, all | frozen⟩
  · exact ne rfl
  · exact all a f
  · exact nf frozen

end Ensemble.Bridges.ObservedHistory
