import Ensemble.Bridges.CompositionChecks

/-! # 停止した operator の具体回復経路

同一の具体状態を維持する任意長の列を検査する。抽象遷移の逆方向の持ち上げは仮定しない。
-/
namespace Ensemble.Bridges.StoppedRecovery

open Ensemble.Bridges.Composition
open Ensemble.Bridges.ConductorDispatchLifecycle

/-- #855 の回復操作のうち operator に関わる操作、conductor hold 解除、内部待機。 -/
inductive Action where
  | recoveryContinue | resumeWatch | reportHoldOff | dispatchHoldOff
  | requestReconnect | beginReconnect (token : Nat) | reconnectResult (success : Bool) | wait
  | sendResult (input : SettlementInput) (now : Nat)
  | retryResult (success : Bool)

/-- 内部待機はこの限定モデルでは状態を変えない。 -/
def apply (s : System) : Action → System
  | .recoveryContinue => step s .operatorRecoveryContinue
  | .resumeWatch => step s .operatorResumeWatch
  | .reportHoldOff => step s (.operatorHold false)
  | .dispatchHoldOff => step s (.conductorHold false)
  | .requestReconnect => step s .operatorRequestReconnect
  | .beginReconnect token => step s (.operatorBeginReconnect token)
  | .reconnectResult success => step s (.operatorReconnectResult success)
  | .wait => s
  | .sendResult input now => step s (.operatorSendResult input now)
  | .retryResult success => step s (.operatorRetryResult success)

/-- 指定操作は停止した operator を変更しない。 -/
theorem action_preserves_stopped_operator (s : System) (h : s.operator.stopped = true)
    (event : Action) : (apply s event).operator = s.operator := by
  cases event <;> simp [apply, step, h,
    Ensemble.Bridges.OperatorDispatch.Runner.recoveryContinue,
    Ensemble.Bridges.OperatorDispatch.Runner.requestReconnect,
    Ensemble.Bridges.OperatorDispatch.Runner.beginReconnect,
    Ensemble.Bridges.OperatorDispatch.Runner.finishRetryRecord]
  case sendResult =>
    split <;> simp

/-- 操作列を同じ具体 System 上で逐次実行する。 -/
def runActions (s : System) (events : List Action) : System := events.foldl apply s

/-- 上記操作の任意の有限列は停止した operator の状態を変えられない。 -/
theorem actions_preserve_stopped_operator (s : System) (h : s.operator.stopped = true)
    (events : List Action) : (runActions s events).operator = s.operator := by
  induction events generalizing s with
  | nil => rfl
  | cons first rest ih =>
    have same := action_preserves_stopped_operator s h first
    have remains : (apply s first).operator.stopped = true := by rw [same]; exact h
    have tail := ih (apply s first) remains
    exact tail.trans same

/-- 初期状態から user 送信失敗後、確認待ちのまま停止する具体状態に至る。 -/
def stoppedExample : System :=
  let config : Ensemble.Bridges.OperatorDispatch.Scheduling :=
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

/-- この到達状態では停止と confirmation gate、後から受けた入力が残る。 -/
theorem example_stopped : stoppedExample.operator.stopped = true := by decide +kernel

/-- dispatch 不可時の requestStop を契機に停止し、TTY の EOF ではない。 -/
theorem example_request_stop :
    stoppedExample.operatorStopRequested = true ∧
    stoppedExample.operatorInputEnded = false := by decide +kernel

/-- 入力終了後は新たな通常入力を受理しない。 -/
theorem stopped_example_rejects_input (event : Ensemble.Bridges.OperatorDispatch.Event)
    (nonblank : Bool) (limit : Nat) :
    step stoppedExample (.operatorInput event nonblank limit) = stoppedExample := by
  simp [step, example_request_stop, example_stopped]

/-- 停止例では確認待ちが残る。 -/
theorem example_attention : stoppedExample.operator.lifecycle.pendingAttemptId.isSome = true := by
  decide +kernel

/-- 停止例では後から受理した入力が残る。 -/
theorem example_pending :
    stoppedExample.operator.queue.pending.any (fun e => e.user && e.id == 2) = true := by
  decide +kernel

/-- report send が未完了になり、retry 保存を待つ具体状態。 -/
def reportRetryWaitingStart : System :=
  let config : Ensemble.Bridges.OperatorDispatch.Scheduling :=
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

/-- 対象操作の任意長の列の後も、確認待ちは解消しない。 -/
theorem attention_persists (events : List Action) :
    (runActions stoppedExample events).operator.lifecycle.pendingAttemptId.isSome = true := by
  rw [actions_preserve_stopped_operator stoppedExample example_stopped events]
  exact example_attention

/-- 停止後、対象の回復操作列は保留中の入力も保持する。 -/
theorem pending_input_persists (events : List Action) :
    (runActions stoppedExample events).operator.queue.pending.any
      (fun e => e.user && e.id == 2) = true := by
  rw [actions_preserve_stopped_operator stoppedExample example_stopped events]
  exact example_pending

/-- 同じ具体状態を通る対象操作列では、確認待ちのない状態へ到達できない。 -/
theorem no_attention_free_recovery :
    ¬ ∃ events, (runActions stoppedExample events).operator.lifecycle.pendingAttemptId.isSome = false := by
  rintro ⟨events, h⟩
  have remaining := attention_persists events
  rw [h] at remaining
  contradiction

/-- 限定例の attention と入力 2 を具体 operator から読む観測。
    他の項目や任意の send 履歴の一般的な観測ではない。 -/
def observeExample (s : System) : Ensemble.Flow.State :=
  { Ensemble.Bridges.RecoveryProjection.observe s.operator with
    items := fun id => if id = 2 &&
      s.operator.queue.pending.any (fun e => e.user && e.id == 2)
      then some ⟨.operatorInput, .pending⟩ else none }

/-- 保留入力 2 が初期到達状態の観測に含まれる。 -/
theorem example_observed_pending :
    Ensemble.Flow.Pending (observeExample stoppedExample) 2 .operatorInput := by
  simp [Ensemble.Flow.Pending, observeExample, example_pending]

/-- この具体操作集合では保留入力 2 が抽象上 eligible な状態にも到達しない。 -/
theorem no_concrete_eligible_recovery :
    ¬ ∃ events, Ensemble.Flow.Eligible (observeExample (runActions stoppedExample events)) 2 := by
  rintro ⟨events, _, _, ready, _⟩
  have h := attention_persists events
  have notAttention := ready.2.2.1
  change (runActions stoppedExample events).operator.lifecycle.pendingAttemptId.isSome = false at notAttention
  rw [notAttention] at h
  contradiction

/-- 同じ観測を持つ稼働中状態。retry 保存が成功した具体列で得る。 -/
def liveExample : System :=
  let config : Ensemble.Bridges.OperatorDispatch.Scheduling :=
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

/-- 限定観測では稼働中と停止後が同じ状態に写る。 -/
theorem same_example_observation : observeExample liveExample = observeExample stoppedExample := by
  unfold observeExample Ensemble.Bridges.RecoveryProjection.observe
  dsimp only
  congr 1
  all_goals
    try funext id
    try decide +kernel
  have livePending : liveExample.operator.queue.pending.any (fun e => e.user && e.id == 2) = true := by
    decide +kernel
  simp [livePending, example_pending]

/-- 存在による単一遷移射影に、稼働中状態の解除を含める。 -/
def recoveryModel : Ensemble.Bridges.ConcreteTrace.Model System where
  observe := observeExample
  step := fun s e obs t =>
    e = .operation .recoveryContinue ∧ obs = [] ∧ t = step s .operatorRecoveryContinue

/-- 異なる具体状態を経由する射影遷移が存在する。 -/
theorem spliced_abstract_step :
    Ensemble.Bridges.ConcreteTrace.projectedStep recoveryModel (observeExample stoppedExample)
      (.operation .recoveryContinue) [] (observeExample (step liveExample .operatorRecoveryContinue)) := by
  exact ⟨liveExample, step liveExample .operatorRecoveryContinue, same_example_observation, rfl,
    rfl, rfl, rfl⟩

/-- 継ぎ合わされた抽象経路の終点では入力が eligible になる。 -/
theorem spliced_target_eligible :
    Ensemble.Flow.Eligible (observeExample (step liveExample .operatorRecoveryContinue)) 2 := by
  refine ⟨.operatorInput, ?_, ?_, Or.inl rfl, ?_⟩
  · unfold Ensemble.Flow.Pending
    decide +kernel
  · constructor <;> first | decide +kernel | constructor
    all_goals decide +kernel
  · exact Or.inl (by decide)

/-- 射影遷移には元の回復命題が求める形の抽象経路がある。 -/
theorem projected_recovery_exists :
    ∃ trace target,
      Ensemble.Flow.Run (Ensemble.Bridges.ConcreteTrace.projectedStep recoveryModel)
        (observeExample stoppedExample) trace target ∧
      (∀ entry ∈ trace, Ensemble.Flow.RecoveryEvent entry.1) ∧
      Ensemble.Flow.Eligible target 2 := by
  refine ⟨[(.operation .recoveryContinue, [])],
    observeExample (step liveExample .operatorRecoveryContinue), ?_, ?_, spliced_target_eligible⟩
  · exact .cons spliced_abstract_step (.nil _)
  · simp [Ensemble.Flow.RecoveryEvent]


/-!
## 停止済み operator は限定した回復操作では戻れない

利用者から見ると、input 1 の送信失敗後に confirmation が必要となり、
その間に受けた input 2 が保留されたまま runner が終了する。終了した同じ
runner では confirmation を解除できず、対象操作をいくら続けても input 2 を
eligible にできない。

`StoppedRecovery.stoppedExample` は、初期状態から input 1 を選択・送信し、
未完了結果を settle して confirmation を残し、user-only retry 処理を通った後に
input 2 を受理する。
user-only batch の `recordRetry` は TS で report がない場合に即時 return するため、
この列では retry 保存待ちに EOF が割り込むとは仮定しない。その後 `canDispatch`
が false の待機に入り、SIGINT 等の `requestStop` が `stopping` を解決して
runner を return させる。Lean の `operatorWaitStopped` はこの wait 終了境界を表す。

対応する TS は `packages/operator-agent/src/run/run-operator-conversation.ts` の
`handleSubmittedInput`、send 結果後の `settleConductorDispatch`、`!canDispatch` の
`waitForChange` / `stopping` race と `requestStop`、および
`packages/operator-agent/src/watch/operator-watch-dispatch.ts` の `recordRetry`。
既存 test `packages/operator-agent/src/run/run-operator-agent-recovery.test.ts` の
`keeps only authored input after a failed first Cursor send and waits for confirmation`
は失敗後の confirmation と後続入力を個別に確認する。停止までを同じ test で
通す実行確認はなく、ここは静的な呼び出し経路を Lean に接続した結果と区別する。

任意長の no-path 定理は `StoppedRecovery.Action` の10種類を対象とし、停止後の
recovery continue、resume-watch、hold 解除、reconnect とその結果、send / retry
結果および内部待機を同じ concrete state に適用する。再起動・process teardown・
プロセス間競合は含まない。停止へ至る trace の全値域に対する最小性も未検査。

別の有限列 `reportRetryWaitingStart` は report send の未完了後、retry lock 待機中に
input 2、EOF、retry 停止を続ける。既存 test
`packages/operator-agent/src/run/run-operator-agent-watch.test.ts` の
`stops after retry lock acquisition races with eof` は report retry lock 中の EOF と
runner 終了を実行確認するが、input 2 を追加してはいない。追加 input が retry
wait 中に受理されて queue に残る点は実装経路に基づくモデル結果である。この固定
待機状態・操作集合・値では長さ2以下の13列を探索し、提示した3操作が最短。
どちらの concrete no-path も、#855 `RecoveryPossible` 自体の反例とは呼ばない。
-/
example : ¬ ∃ events,
    Ensemble.Flow.Eligible
      (StoppedRecovery.observeExample
        (StoppedRecovery.runActions StoppedRecovery.stoppedExample events)) 2 :=
  StoppedRecovery.no_concrete_eligible_recovery


end Ensemble.Bridges.StoppedRecovery
