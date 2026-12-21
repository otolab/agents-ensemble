# 旧 Flow と batch recovery

[Ensemble の入口](../README.md) · [Lean の入口](../../README.md)

旧 dispatch view の性質・モデルとその利用範囲を記します。旧 Flow と、[新しい Ensemble Core](../README.md) や以下の設計を同一視しません。

- [External の Agent 境界と session](../../External/README.md)
- [OperatorAgent の対話・入出力・取込み](../../OperatorAgent/README.md)
- [DispatchRecovery](../DispatchRecovery/README.md)、[SessionResume](../SessionResume/README.md)、[Shutdown](../Shutdown/README.md)、[RetryBudget](../RetryBudget/README.md)

## 旧 Flow と batch recovery

旧 Flow view の名前空間は `Ensemble.Flow` のまま。reconnect / interrupt の照合入口は [`DispatchRecovery/Interface.lean`](../DispatchRecovery/Interface.lean) である。ADR 0098 / 0099 と衝突する旧規則（通常 failed 後の再 dispatch を禁じる `NoAutomaticInputReplay` とその証明、`ObservationConsistent`）は削除した。互換入口だった `Spec.lean` も無い。

| 読順・置き場 | 内容 |
|---|---|
| [`Core.lean`](Core.lean) | 旧 view の状態・event・observation と有限 / 無限実行の基盤。`Shared/BatchLedger` を使い、新 view の共通型ではない。 |
| [`RecoveryEligibility.lean`](RecoveryEligibility.lean) / [`Properties.lean`](Properties.lean) | 回復 event・選択可能性・弱公平性の前提と、任意の遷移 relation に課す条件付き性質の文面。定義だけでは具体モデルの成立証明ではない。 |
| [`Progress.lean`](Progress.lean) | 旧 Flow の条件付き進行定理と Nat 上の一般時相補題。公開 namespace は `Bridges.ConcreteTrace` を維持する。具体射影は [ConcreteProjection](../../Bridges/Flow/ConcreteProjection.lean) に置き、[旧入口](../../Bridges/ConcreteTrace.lean) は import shim として両群を提供する。[配置表](../../Bridges/PLACEMENT.md)で区別する。 |
| [`ItemObservations.lean`](ItemObservations.lean) / [`ItemObservationExamples.lean`](ItemObservationExamples.lean) / [`ItemObservationAxioms.lean`](ItemObservationAxioms.lean) | 旧 view 上の項目観測・完了記録の一段条件、例、20定理の公理出力。例は通常入口から読み、公理出力は個別実行する。 |
| [`BatchRecovery.lean`](BatchRecovery.lean) / [`BatchRecoveryExamples.lean`](BatchRecoveryExamples.lean) / [`BatchRecoveryAxioms.lean`](BatchRecoveryAxioms.lean) | 再起動後の unknown batch の具体 relation・coverage の証明、有限例、公理出力。[BatchRecovery.md](BatchRecovery.md) は同じ ID・member の再送と unknown-only source の範囲を説明する。 |

旧 `Flow/Core.lean` は旧 dispatch view の型と実行基盤であり、作業の場の外形の置き場である新 [`Ensemble/Core/Interface.lean`](../Core/Interface.lean) とは別。両者の親子詳細化は示していない。[Agent Boundary と Agent Session](../../External/README.md) は旧 Flow と別の関心事であり、Session は現在 `External/Runtime/` にある。

旧 view の `Transition` / `Run` は具体 relation を連結するが、旧状態・event に固定される。新 view との trace 接続、旧証明の新 view への適用や runtime 適合は未証明。`BatchRecoveryStep` の unknown-only source を reconnect / interrupt の経路へ重ねて課さない。

### 性質の文面と直接利用元

[`Properties.lean`](Properties.lean) の9性質は指定された初期条件や `step` に対する文面である。直接利用元の結果を、次の強さで読む。

| 文面のまとまり | 利用元の範囲 |
|---|---|
| `RecoveryPossible` / `ReconnectRestoresAvailability` | 前者は到達可能な pending 項目ごとの有限回復経路の存在であり、実行や成功の保証ではない。後者は reconnect 成功後の availability を要求する。`CompositionChecks` の [具体定理](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/CompositionChecks.lean#L235-L253) は running・pending・matching lease 等を条件とし、抽象命題全体への接続ではない。 |
| `ScheduledDispatches` / `HoldExemptDelivered` / `ReconnectResumes` | [ConcreteTrace](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/ConcreteTrace.lean#L100-L143) は任意の `step` で同一遷移の選択後 dispatch を**仮定**し、継続 eligibility と弱公平性の下で後二者へ含意を移す。選択・send の実進行や時間上限は示さない。 |
| `NoEventLoss` / `AcceptedEventRetained` | [ConcreteTrace](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/ConcreteTrace.lean#L47-L90) は射影先の命題を**仮定**し、具体有限実行へ保持を移す。射影先で命題が成立することや永続化は証明しない。具体 run の射影は一方向で、射影遷移の連結を逆に具体 run とみなせない。 |
| `ResumeWatchPreservesReportHold` / `ReleaseIndependent` | [CompositionChecks](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/CompositionChecks.lean#L259-L278) は resume-watch のみの `resumeModel` の射影遷移で前者を証明。[ObservedHistoryReleaseChecks](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/ObservedHistoryReleaseChecks.lean#L39-L109) は限定履歴と候補観測の有限検査であり、後者の全遷移についての証明ではない。 |

[FairExecution](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/FairExecution.lean#L126-L142) は限定した `projectedStep model` で `ScheduledDispatches` と、それからの `HoldExemptDelivered` を証明する。成功 witness の対象は dispatch 後に pending でなくなり、[どの suffix でも](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/FairExecution.lean#L206-L217) `SchedulerFair` の常時 eligible 前提が偽なので、公平性は空虚に成立する。[対照モデル](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/FairExecutionChecks.lean#L7-L68) では常時 eligible で公平に選択しても dispatch は起きず、`HoldExemptDelivered` は不成立。対照は `ScheduledDispatches` を満たさず、Composition / TS の経路ではない。どちらも runtime の進行を証明しない。

### 項目の観測と完了記録（#1163）

`ItemObservations.lean` は旧 `Core` の `State`・`Event`・`Observation`・`Transition` を使う旧 view 上の一段条件であり、独立外形や親子の組み立てではない。`Core` は `Shared/BatchLedger` を import し、完了相関は同台帳の `LastStartedBatchAttempt` を使う。三ファイルは旧 Core の型を使い、今回は移動しない。削除した `ObservationConsistent` の dispatch 節や包括的な枠は戻さない。`Observation` は遷移の出力であり履歴ではなく、完了観測も新設していない。

| 性質 | 対象と限界 |
|---|---|
| `AcceptanceConsistent` | 新規 ID の同じ kind の pending 化と accepted が双方向に対応する。process-local な抽象 view の条件であり、inbox の保存 commit・handoff は含まない。 |
| `PendingDiscardConsistent` | pending item の同じ kind の discarded 化と discarded が双方向に対応する。破棄の許可条件や選択済み batch 全体の破棄を規定しない。 |
| `WatchRetryConsistent` | `WatchRetryScope` が指定する watch report の再待機と requeued が双方向に対応する。scope は事前状態・event・ID から与え、観測や事後状態から作らない。対象外には何も課さず、常に偽なら空虚に成立する。分類の根拠・網羅性と retry の経路条件は別の未検証責務であり、旧来の「同じ遷移の非 completed result」を全 workflow に課さない。 |
| `CompletionRecordConsistent` | 既存の attempt 完了を保持し、新規記録と受理済み・相関済み completed result event を対応させる。`ResultAcceptance` は事前状態と event による外部の受理分類で、誤分類・常時偽を防ぐ実装との接続は未検証。`CorrelatedCompletedResult` は単独 send では同じ send lease、batch では同じ batch record と直近未確定 attempt を要求する。未受理や相関しない event の no-op は許す。delivery ack や provider の完了ではない。 |

`ItemObservationExamples.lean` は人工的な一段 relation について、両方向の欠落、scope 外、kind 違い、相関・受理・完了保持を確かめる。これは runtime の到達性や一般的な適合証明ではない。`ItemObservationAxioms.lean` は20定理の `#print axioms` 出力であり、公理宣言や出力集合の機械的ゲートではない。通常の `Ensemble.lean` 入口と Lean CI の `lake build --wfail` では個別実行しない。batch 全体の保存確定と破棄は `DispatchRecovery.DiscardAfterCommit`。interrupt の取消・非再送は同 view の `CancelTermination` / `StartCorrelation` が扱うが、新旧 view の射影は未接続。複数の具体段を一段に写す方法、ID、受理地点、保存・実行層も未接続である。

旧 Flow の基盤と性質は #854・#855・#1126、batch recovery は #918・#1126、項目観測は #1163。項目観測の Core 段での配置は検討中。`BatchRecoveryAxioms.lean` は `Ensemble.lean` から読まない。
