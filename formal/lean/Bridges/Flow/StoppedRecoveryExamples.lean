import «operator-agent».formal.StoppedRecoveryActions
import Bridges.CompositionChecks

/-! # 停止と稼働の比較用具体例

固定状態・限定操作の帰結と retry の固定列を検査する fixture。全 runtime の
到達性や最短性を示さない。 -/

namespace Bridges.StoppedRecovery

open Bridges.Composition
open Bridges.ConductorDispatchLifecycle

/-- 初期状態から user 送信失敗後、failed のまま停止する具体状態に至る。 -/
def stoppedExample : System :=
  let config : Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let dummy : Lease := ⟨0, "", .send, 0⟩
  let failure : SettlementInput :=
    { lease := dummy, workflow := .operatorAgent, status := .other,
      failureClass := .transport, captureFailure := false }
  run {} [
    .operatorInput { id := 1, user := true } true 100,
    .operatorBeginCommit 1 config 0 true false,
    .operatorCommitApply "batch" "payload" 0,
    .operatorCommitSuccess "batch" "payload",
    .operatorSendResult failure 0,
    .operatorRetryResult true,
    .operatorInput { id := 2, user := true } true 100,
    .operatorRequestStop,
    .operatorWaitStopped
  ]

/-- この到達状態では停止、failed、後から受けた入力が残る。 -/
theorem example_stopped : stoppedExample.operator.stopped = true := by decide +kernel

/-- dispatch 不可時の requestStop を契機に停止し、TTY の EOF ではない。 -/
theorem example_request_stop :
    stoppedExample.operatorStopRequested = true ∧
    stoppedExample.operatorInputEnded = false := by decide +kernel

/-- 入力終了後は新たな通常入力を受理しない。 -/
theorem stopped_example_rejects_input (event : Bridges.OperatorDispatch.Event)
    (nonblank : Bool) (limit : Nat) :
    step stoppedExample (.operatorInput event nonblank limit) = stoppedExample := by
  simp [step, example_request_stop, example_stopped]

/-- 停止例では failed が残る。 -/
theorem example_failed : stoppedExample.operator.lifecycle.agentStatus = .failed := by
  decide +kernel

/-- 停止例では後から受理した入力が残る。 -/
theorem example_pending :
    stoppedExample.operator.queue.pending.any (fun e => e.user && e.id == 2) = true := by
  decide +kernel

/-- report send が未完了になり、retry 保存を待つ具体状態。 -/
def reportRetryWaitingStart : System :=
  let config : Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let failure : SettlementInput :=
    { lease := ⟨0, "", .send, 0⟩, workflow := .operatorAgent,
      status := .other, failureClass := .transport, captureFailure := false }
  run {} [
    .operatorReport
      { id := 1, user := false, session := "s", reportId := some "r" } 0 0 0,
    .operatorBeginCommit 1 config 0 true false,
    .operatorCommitApply "batch" "payload" 0,
    .operatorCommitSuccess "batch" "payload",
    .operatorSendResult failure 0
  ]

/-- retry 待機後の入力、入力終了、retry 停止の固定操作集合。 -/
def stopAlphabet : List Event := [
  .operatorInput { id := 2, user := true, bytes := 1 } true 100,
  .operatorInputEnd,
  .operatorRetryStopped
]

/-- 後続入力を保留したまま入力終了を経て retry が停止したか。 -/
def stoppedWithPendingInput (events : List Event) : Bool :=
  let s := run reportRetryWaitingStart events
  s.operatorInputEnded && s.operator.stopped &&
    s.operatorRetryExit == some .stopped &&
    s.operator.queue.pending.any (fun e => e.user && e.id == 2)

/- 初期状態から report retry 待機に到達し、固定3操作で停止条件に達する。
   retry lock 中に TTY input と EOF が介在するケースに対応する。 -/
#guard (reportRetryWaitingStart.operator.retryPending && !reportRetryWaitingStart.operator.stopped)
#guard (stoppedWithPendingInput stopAlphabet)

/- report retry 待機と固定3操作・固定値の範囲では、長さ2以下の13列に該当例はない。 -/
#guard ((tracesUpTo stopAlphabet 2).length == 13)
#guard ((tracesUpTo stopAlphabet 2).all fun trace => !stoppedWithPendingInput trace)

/-- 対象操作の任意長の列の後も、failed は変わらない。 -/
theorem failed_persists (events : List Action) :
    (runActions stoppedExample events).operator.lifecycle.agentStatus = .failed := by
  rw [actions_preserve_stopped_operator stoppedExample example_stopped events]
  exact example_failed

/-- 停止後、対象の回復操作列は保留中の入力も保持する。 -/
theorem pending_input_persists (events : List Action) :
    (runActions stoppedExample events).operator.queue.pending.any
      (fun e => e.user && e.id == 2) = true := by
  rw [actions_preserve_stopped_operator stoppedExample example_stopped events]
  exact example_pending

/-- 同じ具体状態を通る対象操作列では、送信可能な三状態へ到達できない。 -/
theorem no_available_recovery :
    ¬ ∃ events, (runActions stoppedExample events).operator.lifecycle.available = true := by
  rintro ⟨events, h⟩
  have remaining := failed_persists events
  simp [Lifecycle.available, ConductorTransitionContract.agentMaySend, remaining] at h
  contradiction

/-- 同じ観測を持つ稼働中状態。retry 保存が成功した具体列で得る。 -/
def liveExample : System :=
  let config : Bridges.OperatorDispatch.Scheduling :=
    { maxWait := 0, idleAging := 10, maxUserBytes := 100 }
  let dummy : Lease := ⟨0, "", .send, 0⟩
  let failure : SettlementInput :=
    { lease := dummy, workflow := .operatorAgent, status := .other,
      failureClass := .transport, captureFailure := false }
  run {} [
    .operatorInput { id := 1, user := true } true 100,
    .operatorBeginCommit 1 config 0 true false,
    .operatorCommitApply "batch" "payload" 0,
    .operatorCommitSuccess "batch" "payload",
    .operatorSendResult failure 0,
    .operatorRetryResult true,
    .operatorInput { id := 2, user := true } true 100
  ]

end Bridges.StoppedRecovery
