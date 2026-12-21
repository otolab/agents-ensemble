import Bridges.Flow.StoppedRecoveryExamples

/-! # 停止状態の限定観測と回復経路の比較

固定 stopped / live 状態を同じ候補観測に写し、live 側を用いる射影経路を示す。
停止側の実回復や上部の下部による置換充足性を証明しない。 -/

namespace Bridges.StoppedRecovery

open Bridges.Composition
open Bridges.ConductorDispatchLifecycle

/-- 限定例の送信資格と入力 2 を具体 operator から読む観測。
    他の項目や任意の send 履歴の一般的な観測ではない。 -/
def observeExample (s : System) : Ensemble.Flow.State :=
  { Bridges.RecoveryProjection.observe s.operator with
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
  have h := failed_persists events
  have available := ready.2.1
  change (runActions stoppedExample events).operator.lifecycle.available = true at available
  simp [Lifecycle.available, ConductorTransitionContract.agentMaySend, h] at available
  contradiction

/-- 限定観測では稼働中と停止後が同じ状態に写る。 -/
theorem same_example_observation : observeExample liveExample = observeExample stoppedExample := by
  unfold observeExample Bridges.RecoveryProjection.observe
  dsimp only
  congr 1
  all_goals
    try funext id
    try decide +kernel
  have livePending : liveExample.operator.queue.pending.any (fun e => e.user && e.id == 2) = true := by
    decide +kernel
  simp [livePending, example_pending]

/-- この固定列では reconnect の要求・開始・成功を一つの上部成功観測へ束ねる。
成功は caller の入力であり、provider の成功や別の全遷移との対応は示さない。 -/
def reconnectRun (s : System) : System :=
  run s [.operatorRequestReconnect, .operatorBeginReconnect 7, .operatorReconnectResult true]

/-- 存在による粗粒度射影。対象は上記の固定列だけ。 -/
def recoveryModel : Bridges.ConcreteTrace.Model System where
  observe := observeExample
  step := fun s e obs t =>
    e = .reconnectResult true ∧ obs = [] ∧ t = reconnectRun s

/-- 異なる具体状態を経由する射影遷移が存在する。 -/
theorem spliced_abstract_step :
    Bridges.ConcreteTrace.projectedStep recoveryModel (observeExample stoppedExample)
      (.reconnectResult true) [] (observeExample (reconnectRun liveExample)) := by
  exact ⟨liveExample, reconnectRun liveExample, same_example_observation, rfl,
    rfl, rfl, rfl⟩

/-- 継ぎ合わされた抽象経路の終点では入力が eligible になる。 -/
theorem spliced_target_eligible :
    Ensemble.Flow.Eligible (observeExample (reconnectRun liveExample)) 2 := by
  refine ⟨.operatorInput, ?_, ?_, Or.inl rfl, ?_⟩
  · unfold Ensemble.Flow.Pending
    decide +kernel
  · constructor <;> first | decide +kernel | constructor
    all_goals decide +kernel
  · exact Or.inl (by decide)

/-- 射影遷移には元の回復命題が求める形の抽象経路がある。 -/
theorem projected_recovery_exists :
    ∃ trace target,
      Ensemble.Flow.Run (Bridges.ConcreteTrace.projectedStep recoveryModel)
        (observeExample stoppedExample) trace target ∧
      (∀ entry ∈ trace, Ensemble.Flow.RecoveryEvent entry.1) ∧
      Ensemble.Flow.Eligible target 2 := by
  refine ⟨[(.reconnectResult true, [])],
    observeExample (reconnectRun liveExample), ?_, ?_, spliced_target_eligible⟩
  · exact .cons spliced_abstract_step (.nil _)
  · simp [Ensemble.Flow.RecoveryEvent]


/-!
## 停止済み operator は限定した回復操作では戻れない

input 1 の送信失敗後に failed となり、その間に受けた input 2 が保留されたまま
runner が終了する。終了した同じ runner では reconnect を処理できず、対象操作を
いくら続けても input 2 を eligible にできない。

`StoppedRecovery.stoppedExample` は、初期状態から input 1 を選択・送信し、
未完了結果を settle して failed を記録し、user-only retry 処理を通った後に
input 2 を受理する。
user-only batch の `recordRetry` は TS で report がない場合に即時 return するため、
この列では retry 保存待ちに EOF が割り込むとは仮定しない。その後 `canDispatch`
が false の待機に入り、SIGINT 等の `requestStop` が `stopping` を解決して
runner を return させる。Lean の `operatorWaitStopped` はこの wait 終了境界を表す。

対応する TS は `packages/operator-agent/src/run/run-operator-conversation.ts` の
`handleSubmittedInput`、send 結果後の `settleConductorDispatch`、`!canDispatch` の
`waitForChange` / `stopping` race と `requestStop`、および
`packages/operator-agent/src/watch/operator-watch-dispatch.ts` の `recordRetry`。
旧 TS とこの部分モデルの三状態の接続は未確認であり、停止までの runtime 到達性を示さない。

任意長の no-path 定理は `StoppedRecovery.Action` の9種類を対象とし、停止後の
resume-watch、hold 解除、reconnect とその結果、send / retry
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


end Bridges.StoppedRecovery
