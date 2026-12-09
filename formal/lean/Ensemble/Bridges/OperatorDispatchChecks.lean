import Ensemble.Bridges.OperatorDispatch

/-! 既存の限定モデルに対する検査。TS 全体の到達性や等価性は示さない。 -/
namespace Ensemble.Bridges.OperatorDispatch
open Ensemble.Bridges.ConductorDispatchLifecycle

/- request は held の report も登録し、ack 済みの key だけ解除する。 -/
#guard (decide (
  let q : Queue := { held := [{ id := 4, arrival := 9, user := false, session := "a", reportId := some "x" }, { id := 5, arrival := 10, user := false, session := "a", reportId := some "y" }], reportHold := true }
  let (q, ok) := q.requestReports "a"
  let q := q.completeReportRequest [q.held.head!]
  ok && q.requested == [("a", ["id:y"])]
))

/- 凍結済み batch は期限前に送られず、後着の非凍結 report を含まない。 -/
#guard (decide (
  let e : Event := { id := 8, arrival := 1, user := false, session := "a", reportId := some "x", frozenBatchId := some "batch", frozenPayload := some "payload", retryReadyAt := some 5000 }
  let later : Event := { id := 3, arrival := 2, user := false, session := "a" }
  let q : Queue := { pending := [e, later] }
  let cfg : Scheduling := { maxWait := 10, idleAging := 100, maxUserBytes := 100 }
  let (_, before) := q.selectBatch {} cfg 4999
  let (_, after) := q.selectBatch {} cfg 5000
  before.isNone && after.map (fun b => b.events.map (·.id)) == some [8]
))

/- commit は後着の同一 session report を含めて凍結し、rollback は戻す。 -/
#guard (decide (
  let e : Event := { id := 99, arrival := 1, user := false, session := "a", reportId := some "x" }
  let later : Event := { id := 1, arrival := 2, user := false, session := "a", reportId := some "y" }
  let q : Queue := { pending := [later, e] }
  let b : Batch := { session := some "a", events := [e] }
  let (q, b, ok) := q.commitBatch b "batch" "payload"
  let (q, b) := q.rollbackBatchCommit b
  ok && q.inFlight.isEmpty && q.pending.map (·.id) == [99, 1] && b.batchId.isNone && q.pending.all (fun e => e.frozenBatchId.isNone && e.frozenPayload.isNone) &&
    b.events.all (fun e => e.frozenBatchId.isNone && e.frozenPayload.isNone) && b.events == q.pending
))

/- 複数 report は共通 deadline まで frozen batch を選べない。 -/
#guard (decide (
  let first : Event := { id := 1, arrival := 1, user := false, session := "a", reportId := some "x", frozenBatchId := some "b", frozenPayload := some "p" }
  let second : Event := { id := 2, arrival := 2, user := false, session := "a", reportId := some "y", frozenBatchId := some "b", frozenPayload := some "p" }
  let user : Event := { id := 3, user := true }
  let r : Runner := { retryPending := true, retryStoredAt := some 5100, batch := [first, user, second] }
  let r := r.finishRetryRecord true
  let cfg : Scheduling := { maxWait := 10, idleAging := 100, maxUserBytes := 100 }
  let (_, early) := r.queue.selectBatch {} cfg 5099
  let (_, ready) := r.queue.selectBatch {} cfg 5100
  r.queue.pending.map (·.retryReadyAt) == [some 5100, some 5100] && early.isNone &&
    ready.map (fun b => b.events.length) == some 2
))

/- ack 成功だけが in-flight と request を解放する。 -/
#guard (decide (
  let e : Event := { id := 1, user := false, session := "a", reportId := some "x" }
  let q : Queue := { inFlight := ["x"], requested := [("a", ["id:x"])] }
  let r : Runner := { queue := q, batch := [e], ack := .attempting 1 0 }
  let failed := r.ackResult false 0
  let done := (r.ackResult true 0).finishAcknowledged
  failed.queue.inFlight == ["x"] && done.queue.inFlight.isEmpty && done.queue.requested.isEmpty
))

/- 未完了 send は report を5秒後に同じ凍結内容で戻す。 -/
#guard (decide (
  let e : Event := { id := 1, arrival := 1, user := false, session := "a", reportId := some "x", frozenBatchId := some "batch", frozenPayload := some "payload" }
  let (lifecycle, lease) := ({} : Lifecycle).beginSend 1
  let r : Runner := { lifecycle, queue := { inFlight := ["x"] }, batch := [e] }
  let (r, result) := r.settleSend { lease := lease.get!, workflow := .operatorAgent, status := .other, failureClass := .incompleteStatus } {} 100
  let r := r.finishRetryRecord true
  result.bind (fun x => x.result.toOption) == some false && r.queue.inFlight.isEmpty &&
    r.queue.pending.head!.retryReadyAt == some 5100 && r.queue.pending.head!.frozenPayload == some "payload" && r.ack == .idle
))

/- 4回の ack 失敗は exhausted になり、hold と in-flight を保持する。 -/
#guard (decide (
  let r : Runner := { queue := { conversationHold := true, inFlight := ["x"] }, ack := .attempting 1 0 }
  let r := (r.ackResult false 0).advanceAck 5000 false
  let r := (r.ackResult false 5000).advanceAck 10000 false
  let r := (r.ackResult false 10000).advanceAck 15000 false
  let r := r.ackResult false 15000
  r.ack == .exhausted && r.finishAcknowledged.queue.conversationHold && r.queue.inFlight == ["x"]
))

/- user send と ack の完了で、待ち入力がなければ保留 report が解放される。 -/
#guard (decide (
  let q := ({} : Queue).submitUser { id := 0, user := true }
  let q := q.enqueueReport { id := 1, arrival := 1, user := false } 0 0 10
  let user := q.pending.head!
  let r : Runner := { queue := { q with pending := [] }, batch := [user], ack := .acknowledged }
  let r := r.finishAcknowledged
  !r.queue.conversationHold && r.queue.held.isEmpty && r.queue.pending.length == 1
))

/- 表示後に attempt が変化すると暗黙 continue は古い対象を照合する。 -/
#guard (decide (
  let r : Runner := { lifecycle := { pendingAttemptId := some "1" } }
  let r := r.recoveryList
  let r := { r with lifecycle := { r.lifecycle with pendingAttemptId := some "2" } }
  let (r, stale) := r.recoveryContinue none
  let (r, fresh) := r.recoveryContinue (some "2")
  !stale && fresh && r.lifecycle.pendingAttemptId.isNone
))

/- commit の不成立と例外はどちらも lease を解放するが、例外だけ停止する。 -/
#guard (decide (
  let (r, lease) := ({} : Runner).beginSend 1
  let rejected := (r.settleBeforeSend lease.get! .rejected).toOption.get!
  let failed := (r.settleBeforeSend lease.get! .error).toOption.get!
  rejected.lifecycle.canDispatch && !rejected.stopped && failed.lifecycle.confirmationRequired && failed.stopped
))

/- 空の report ID は arrival を request key とし、in-flight に記録しない。 -/
#guard (decide (
  let e : Event := { id := 2, arrival := 7, user := false, session := "a", reportId := some "" }
  let q : Queue := { pending := [e] }
  let (q, _) := q.requestReports "a"
  let b : Batch := { session := some "a", events := [e] }
  let (q, _, committed) := q.commitBatch b "batch" "payload"
  committed && q.requested == [("a", ["arrival:7"])] && q.inFlight.isEmpty
))

/- focus 中は request がない report を threshold から外す。request 後は deadline より先に選べる。 -/
#guard (decide (
  let e : Event := { id := 1, arrival := 1, user := false, session := "a", readyAt := 100, weight := 1 }
  let q : Queue := { pending := [e] }
  let cfg : Scheduling := { maxWait := 30, idleAging := 50, maxUserBytes := 100, threshold := some 1 }
  let state : SelectionState := { focus := some "a" }
  let (_, blocked) := q.selectBatch state cfg 0
  let (q, _) := q.requestReports "a"
  let (_, selected) := q.selectBatch state cfg 0
  blocked.isNone && selected.isSome
))

/- 未完了 user send は入力を再投入せず、hold と確認待ちを保持する。 -/
#guard (decide (
  let user : Event := { id := 1, user := true }
  let (r, lease) := ({} : Runner).beginSend 1
  let r := { r with queue := { conversationHold := true }, batch := [user] }
  let (r, _) := r.settleSend { lease := lease.get!, workflow := .operatorAgent, status := .other, failureClass := .incompleteStatus, captureFailure := false } {} 0
  r.queue.conversationHold && r.queue.pending.isEmpty && r.lifecycle.confirmationRequired && r.ack == .idle
))

/- 再選択で continuation の使用が変われば、元 batch の値も更新する。 -/
#guard (decide (
  let e : Event := { id := 1, user := false, session := "a" }
  let q : Queue := { pending := [e] }
  let cfg : Scheduling := { maxWait := 10, idleAging := 10, maxUserBytes := 100 }
  let b : Batch := { session := some "a", events := [e] }
  let (_, current, valid) := q.isBatchCurrent { lastSession := some "a" } cfg 0 b
  valid && current.usedContinuation
))

/- retry 保存待ちの停止は再投入を行わず、成功時は共通 deadline を使う。 -/
#guard (decide (
  let e : Event := { id := 1, user := false, reportId := some "x", frozenBatchId := some "b" }
  let (r, lease) := ({} : Runner).beginSend 1
  let r := { r with queue := { inFlight := ["x"] }, batch := [e] }
  let (r, _) := r.settleSend { lease := lease.get!, workflow := .operatorAgent, status := .other, failureClass := .transport } {} 100
  let stopped := r.finishRetryRecord false
  let resumed := r.finishRetryRecord true
  stopped.stopped && stopped.queue.pending.isEmpty && stopped.queue.inFlight == ["x"] &&
    resumed.retryStoredAt == some 5100 && resumed.queue.pending.head!.retryReadyAt == some 5100
))

/- 凍結が永続化済みなら lock 解放エラーでも rollback しない。 -/
#guard (decide (
  let e : Event := { id := 1, user := false, session := "a", reportId := some "x" }
  let b : Batch := { session := some "a", events := [e] }
  let (q, b, ok) := ({ pending := [e] } : Queue).commitBatch b "b" "p"
  let (rolled, _) := q.afterCommitError b ok false
  let (durable, _) := q.afterCommitError b ok true
  rolled.pending.length == 1 && durable.pending.isEmpty && durable.inFlight == ["x"]
))

/- 同じ user send の完了と未完了は、例外とは異なり ack または retry に進む。 -/
#guard (decide (
  let user : Event := { id := 1, user := true }
  let (r, lease) := ({} : Runner).beginSend 1
  let r := { r with queue := { conversationHold := true }, batch := [user] }
  let input : SettlementInput := { lease := lease.get!, workflow := .operatorAgent, status := .finished, failureClass := .transport, hasInbox := true, hasReservation := true }
  let (completed, success) := r.settleSend input {} 100
  let (incomplete, failure) := r.settleSend { input with status := .other } {} 100
  success.bind (fun x => x.result.toOption) == some true && !completed.stopped && completed.ack == .attempting 1 0 &&
    failure.bind (fun x => x.result.toOption) == some false && !incomplete.stopped && incomplete.retryPending && incomplete.queue.conversationHold
))

/- send の待機中断では確認待ちとして lease を確定し、次の処理を開始しない。 -/
#guard (decide (
  let (r, lease) := ({} : Runner).beginSend 1
  let r := r.interruptSend
  let (_, next) := r.beginSend 2
  lease.isSome && r.stopped && r.lifecycle.activeLease.isNone && r.lifecycle.confirmationRequired && next.isNone
))

/- inbox commit 失敗後も lease を確定・確認待ちにし、retry せず停止する。 -/
#guard (decide (
  let user : Event := { id := 1, user := true }
  let q := ({} : Queue).submitUser user
  let cfg : Scheduling := { maxWait := 10, idleAging := 10, maxUserBytes := 100 }
  let (r, lease) := ({ queue := q } : Runner).beginSend 1
  let (queue, batch) := r.queue.takeBatch {} cfg 0 "unused" "unused"
  let r := { r with queue, batch := batch.get!.events }
  let (r, result) := r.settleSend { lease := lease.get!, workflow := .operatorAgent, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, commitValid := false } {} 100
  let (_, nextSend) := r.beginSend 2
  let (continued, confirmed) := r.recoveryContinue none
  result.any (fun x => x.settlementIssue == some .commitRejected && x.result.toOption == some false) &&
    r.stopped && r.lifecycle.activeLease.isNone && r.lifecycle.confirmationRequired &&
    r.queue.conversationHold && r.queue.pending.isEmpty && r.ack == .idle &&
    !r.retryPending && r.retryStoredAt.isNone && nextSend.isNone &&
    r.finishRetryRecord true == r && r.finishRetryRecord false == r && continued == r && !confirmed
))

/- 停止後に report を含む retry 待ちを仮に与えても保存結果で再投入しない。
   これは停止 gate の合成検査であり、この batch が TS で到達可能とは主張しない。 -/
#guard (decide (
  let r : Runner := { stopped := true, retryPending := true, retryStoredAt := some 5100, batch := [{ id := 2, user := false, reportId := some "report" }] }
  r.finishRetryRecord true == r && r.queue.pending.isEmpty && r.queue.held.isEmpty
))

/- 停止済みでは reconnect lease を持っていても settle は lifecycle を変更しない。 -/
#guard (decide (
  let (busy, lease) := ({} : Runner).requestReconnect.beginReconnect 1
  let stopped := { busy with stopped := true }
  let after := (stopped.settleReconnect lease.get! true).toOption
  lease.isSome && after == some stopped && stopped.lifecycle.activeLease == lease
))

/- 停止済みの公開 runner 操作は queue・inbox を含む状態を進めない。 -/
#guard (decide (
  let r : Runner := { stopped := true, ack := .attempting 1 0, retryPending := true, pendingReconnects := 1 }
  let inbox : Inbox := { snapshots := ["1"] }
  let (send, sendLease) := r.beginSend 1
  let (reconnect, reconnectLease) := r.beginReconnect 2
  let (continued, ok) := r.recoveryContinue none
  send == r && sendLease.isNone && reconnect == r && reconnectLease.isNone &&
    r.requestReconnect == r && r.recoveryList == r && continued == r && !ok &&
    r.recoveryClear inbox "1" == inbox && r.finishRetryRecord true == r &&
    r.ackResult true 0 == r && r.advanceAck 0 false == r && r.finishAcknowledged == r && r.interruptSend == r
))

/- 手動 hold を残したまま `/resume-watch` しても report は解放されない。 -/
#guard (decide (
  let q := ({} : Queue).submitUser { id := 0, user := true }
  let q := q.enqueueRaw { id := 1, user := false }
  let q := (q.setHold true).1
  let (q, released) := q.resumeWatch
  (q.conversationHold, q.reportHold, q.held.length, released) = (false, true, 1, 0)
))

/- ack の停止は会話 hold 解除に至らない。 -/
#guard (decide (
  let q := ({} : Queue).submitUser { id := 0, user := true }
  let r : Runner := { queue := q, ack := .attempting 1 0 }
  let r := (r.ackResult false 0).advanceAck 5000 true
  r.ack == .stopped && r.finishAcknowledged.queue.conversationHold
))

/- send 失敗後の reconnect は確認待ちを解除しない。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let failed := (s.settleSend lease.get! { completed := false, agentAvailable := some false }).toOption.get!
  let r : Runner := { lifecycle := failed }
  let (r, reconnect) := r.requestReconnect.beginReconnect 2
  let r := (r.settleReconnect reconnect.get! true).toOption.get!
  r.lifecycle.available && r.lifecycle.confirmationRequired && r.pendingReconnects == 0
))

/- 永続 refresh はローカル期限を保持し、別 session を先に選ぶ。 -/
#guard (decide (
  let a : Event := {
    id := 1, arrival := 1, user := false, session := "a", reportId := some "a",
    readyAt := 100, priority := 0, question := true,
    frozenBatchId := some "batch-a", frozenPayload := some "payload-a",
    retryReadyAt := some 5900
  }
  let q : Queue := { pending := [a], retryById := [("a", 5900)] }
  let persisted := { a with retryReadyAt := some 5100 }
  let refreshed := q.reconcileQueuedReport persisted 100
  let b : Event := {
    id := 2, arrival := 2, user := false, session := "b", reportId := some "b",
    readyAt := 5200, firstQueuedAt := some 5200, priority := 1
  }
  let q := refreshed.enqueueReport b 5200 0 10
  let cfg : Scheduling := { maxWait := 10, idleAging := 100, maxUserBytes := 100 }
  let (_, selected) := q.selectBatch {} cfg 5200
  refreshed.retryById == [("a", 5900)] &&
    refreshed.pending.head!.readyAt == 5900 &&
    refreshed.pending.head!.retryReadyAt == some 5900 &&
    selected.map (fun batch => batch.events.map (·.reportId)) == some [some "b"]
))

/- 明示時刻を使った代表操作列を実行可能な値として表示する。 -/
#eval (({} : Queue).handleUser { id := 1, user := true } true 100).1.isHeld
#eval (let q := ({} : Queue).submitUser { id := 1, user := true }; (q.resumeWatch).1.isHeld)
#eval (let q := (({} : Queue).setHold true).1; let q := q.submitUser { id := 1, user := true }; (q.resumeWatch).1.isHeld)
#eval (let q := ({} : Queue).submitUser { id := 1, user := true }; let r : Runner := { queue := { q with pending := [] }, batch := q.pending, ack := .acknowledged }; r.finishAcknowledged.queue.isHeld)
#eval (let (s, lease) := ({} : Lifecycle).beginSend 1; let s := (s.settleSend lease.get! { completed := false, agentAvailable := some false }).toOption.get!; let r : Runner := { lifecycle := s }; let (r, l) := r.requestReconnect.beginReconnect 2; ((r.settleReconnect l.get! true).toOption.get!).lifecycle.state)

end Ensemble.Bridges.OperatorDispatch
