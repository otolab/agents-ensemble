# Bridges：上部と下部の置換・接続

[Lean の入口](../README.md) · [三層の方法論](../../../docs/contract-layers/README.md)

中間では、上部のモジュールを下部の実体で置換・接続できる範囲を扱います。[上下・実装の対応表](../BRIDGE.md) は未接続も記録します。ここには歴史的に異なる責務の資産も残り、すべてが中間という意味ではありません。

[#1298 の配置表](PLACEMENT.md) は元 Lean 38本・文書5件・歴史台帳の責務別の対応と判断を示します。[#1299](https://github.com/otolab/agents-ensemble/issues/1299) の各群の整理・判断履歴、未決と独立レビューの状況を併せて参照してください。配置表は上下の置換や runtime 適合の完了を示しません。

## 関連文書

- [Composition](Composition.md)：conductor・operator・Flow 横断のモデル比較。#881 基点と後年追補が混在し、最新 TS 全行の確認ではない。
- [ConductorCore](ConductorCore.md)：構成入口と #1127 時点の移行記録、#1238 追補。旧下部との新接続や一般同値ではない。
- [OperatorDispatch](OperatorDispatch.md)：operator の限定モデルと時点付き TS 対応。全経路の一致・到達性ではない。
- [ThreadDialogue](ThreadDialogue.md)：上部・局所下部・未接続を横断する、slice ごとに時点の異なる説明。全 refinement・配送/保存保証ではない。
- [DispatchMigration](DispatchMigration.md) と [DeclarationLedger.tsv](DeclarationLedger.tsv)：#1130 時点の歴史資料と517件の移管台帳。旧 path を保持し、現行の全宣言一覧や現行の探索結果としない。
- [回答解釈の検討事項](EscalationAnswer.md) · [有限 trace 照合](../TRACE-COMPARISON.md)

5文書と台帳を現位置に保つ理由・利用先は [配置表](PLACEMENT.md#文書-5-件と歴史台帳) を参照。索引を通らず本文へ直接入る場合の時点誤読防止や、本文の最新性を保証するものではない。

### Thread 保存の限定接続（#1314）

[`ThreadStorage.lean`](ThreadStorage.lean) / [`ThreadStorageChecks.lean`](ThreadStorageChecks.lean) は、上部・External と保存下部の同期追記の限定観測と連続例を結ぶ。対象・条件、落とす情報、未接続は [ThreadDialogue.md](ThreadDialogue.md#スレッド保存の局所対応1205) を参照。一般置換や実装適合ではない。

### Bridges の現行資産（中間と混在物）

以下は現在のファイル配置であり、全てが中間という分類ではない。役割別の所属と未充填受け皿は [配置表](PLACEMENT.md) を参照。`Bridges.lean` は比較・合成・射影と検査を集約する。Oracle は下部と TS の有限照合であり、実行ファイルは別 target。旧 `Ensemble.Bridges.*` は移動対象に限り `Bridges.*`、旧 `Ensemble.ToBe.ConductorCore` / `ConductorRestore` と比較 Checks は `Bridges` 下へ改名した。Session は旧 `Ensemble.Flow.AgentSession[Checks]` から `External.Runtime.AgentSession[Checks]`、Pi 比較 Checks は旧 `Ensemble.Agent.Pi.Checks` から `Bridges.PiAgentChecks` に移した。Oracle の旧 namespace `ConductorTrace` / `InboxBudgetTrace` / `TraceIdentity` / `ComposedInboxExample` はそれぞれ `Bridges.Oracle` 下に移した。局所検査の旧 `Ensemble.Bridges.TypedRestoreChecks` は `ConductorTransitionContract.TypedRestoreChecks` とした。これらの過去の改名対象には旧名・module の互換 shim はない。

[#1301](https://github.com/otolab/agents-ensemble/pull/1301) で、具体履歴と Flow 観測、Release・Stopped・Replay の限定検査を [`Flow/ObservedHistory.lean`](Flow/ObservedHistory.lean) と同じディレクトリの3本の Checks に一体移設した。公開宣言名を保つため namespace は `Bridges.ObservedHistory` のまま、旧 `Bridges.ObservedHistory*` の4 module は新 module を import する shim として残している。任意 Flow 状態の `frozen_blocks_other_report` と replay の有限検査も一体保持し、一般定理の上部への切り出しは未実施。

[#1304](https://github.com/otolab/agents-ensemble/pull/1304) で lifecycle・決済の限定モデルと有限検査を [`Packages/core/formal/ConductorExecution.lean`](../Packages/core/formal/ConductorExecution.lean) と `ConductorExecutionChecks.lean` に一体移設した。公開 namespace `Bridges.ConductorDispatchLifecycle` と、旧2 module の import shim を維持する。新2 module は Lake roots に追加済み。

[#1305](https://github.com/otolab/agents-ensemble/pull/1305) では queue・選択の限定モデルと有限検査を、lifecycle に依存する別 module [`Packages/core/formal/ConductorQueue.lean`](../Packages/core/formal/ConductorQueue.lean) と [`ConductorQueueChecks.lean`](../Packages/core/formal/ConductorQueueChecks.lean) に一体移設した。公開 namespace `Bridges.ConductorQueue` と旧2 module の import shim を維持し、新2 module を Lake roots に追加した。

operator dispatch の限定モデルと局所 Checks は [`Packages/operator-agent/formal/OperatorDispatch.lean`](../Packages/operator-agent/formal/OperatorDispatch.lean) と [`OperatorDispatchChecks.lean`](../Packages/operator-agent/formal/OperatorDispatchChecks.lean) に一体移設し、公開 namespace `Bridges.OperatorDispatch` と旧 module の import shim を維持している。Flow・具体履歴と ConcreteTrace の射影を使う固定例・有限探索 [`ObservedLoss.lean`](Flow/ObservedLoss.lean) は ObservedHistory と同じ Flow 側に一体移設した。公開 namespace `Bridges.ObservedLoss` と旧 module の import shim を維持し、一般保持性や runtime 全域を証明しない。

二主体の限定合成モデル本体は [`Packages/operator-agent/formal/RuntimeComposition.lean`](../Packages/operator-agent/formal/RuntimeComposition.lean) に一体移設し、公開 namespace `Bridges.Composition` と旧 module の import shim を維持している。[`CompositionChecks.lean`](CompositionChecks.lean) は合成モデルの任意状態定理・有限探索・fixture と Flow 観測の比較が混在するため、現位置で一体保持する整理判断とした。`Bridges.Composition` と `Bridges.RecoveryProjection` に依存し、ObservedHistory・StoppedRecovery・DelayedRetry・FairExecution・ReconnectExploration が利用する。Flow のみへの分類や package 下部への移設を避ける理由と過去の未決記録は [配置表](PLACEMENT.md) に残す。将来の分割は根拠を得た際の再判断であり、今回の必須未完作業ではない。

`ConcreteTrace` の一般定理6件は [`Ensemble/Flow/Progress.lean`](../Ensemble/Flow/Progress.lean)、汎用射影は [`Flow/ConcreteProjection.lean`](Flow/ConcreteProjection.lean) に置く。公開 namespace `Bridges.ConcreteTrace` を維持し、[旧入口](ConcreteTrace.lean)は新射影 module の import shim として一般群と射影群を提供する。[`ConductorComparison.lean`](ConductorComparison.lean) は限定比較として現位置で一体保持する。条件・利用先・判断の経緯は[配置表](PLACEMENT.md)を参照。

restore の限定履歴定理は [`ConductorHistoryComparison.lean`](ConductorHistoryComparison.lean)、任意 snapshot の availability / budget / hold 保存4定理は [`ConductorRestoreAvailabilityPreservation.lean`](ConductorRestoreAvailabilityPreservation.lean) から、有限 guards なしで利用できる。前者は ConductorCore の比較射影に限定され、上部 Flow 一般定理ではない。旧 RestoreComparison / Availability Checks は新入口を import する。純粋候補 [`ConductorRestoreCandidates.lean`](ConductorRestoreCandidates.lean)、元から固定 guards を含まない2定理の [`ConductorStopComparisonChecks.lean`](ConductorStopComparisonChecks.lean)、横断59件の [`ConductorComparisonAxioms.lean`](ConductorComparisonAxioms.lean) は独立保持する。

[`DispatchRecovery/ComparisonChecks.lean`](DispatchRecovery/ComparisonChecks.lean) は [下部 `InterruptBudgetChecks`](../Packages/core/formal/conductor/transition-core/InterruptBudgetChecks.lean) を import する。下部の人工入力14 guards と旧比較に残る検査の一部は共通の `interruptHeld` を使うが、上部 view は別途構成しており、private 値の直接共有や上下対応証明を意味しない。人工例は runtime 到達性や一般保証ではない。旧公開名のため下部に残す `Bridges.DispatchRecoveryBudgetChecks` は個別の互換措置である。RetryBudget の [`Projection.lean`](RetryBudget/Projection.lean) は fixture なしの限定射影で、[旧比較](RetryBudget/ComparisonChecks.lean) はこれを import し固定 fixture・8 guards と定理を保持する。batch 1 固定、明示入力、noRecovery 前提を持ち、runtime 適合や置換充足性は示さない。詳細は[配置表](PLACEMENT.md)を参照。

Runner の reconnect 要求と Flow 観測を比べる限定射影は [`Flow/RecoveryProjection.lean`](Flow/RecoveryProjection.lean) に一体移設した。公開 namespace `Bridges.RecoveryProjection` と [旧 module](RecoveryProjection.lean) の import shim を維持する。停止を落とす指定観測の非持上げであり、実 reconnect の成功や runtime 全域を示さない。

reconnect 後の cap と限定 Flow witness は [`Flow/ReconnectExploration.lean`](Flow/ReconnectExploration.lean)、operator input の再開と別の hold 固定例は [`Flow/ReconnectRecoveryChecks.lean`](Flow/ReconnectRecoveryChecks.lean) に置く。公開 namespace `Bridges.ReconnectExploration` と旧2 module の import shim を維持する。固定列と非公平な witness は一般進行性や runtime 到達性を示さない。

公平性の共有限定モデルと性質は [`Flow/FairExecutionModel.lean`](Flow/FairExecutionModel.lean)、成功 witness は [`Flow/FairExecution.lean`](Flow/FairExecution.lean)、抽象対照と定理は [`Flow/FairExecutionChecks.lean`](Flow/FairExecutionChecks.lean) に分ける。具体合成 step の hold 定理は [`RuntimeCompositionChecks.lean`](../Packages/operator-agent/formal/RuntimeCompositionChecks.lean) に付随する。旧 namespace と旧2入口を維持し、新 witness と対照は Model のみを import する。成功 witness の公平性は前件が偽で成立し、対照は TS 到達性を示さない。置換充足性は未確認。

停止状態の限定操作と operator 部分の保存は [`StoppedRecoveryActions.lean`](../Packages/operator-agent/formal/StoppedRecoveryActions.lean)、比較用の固定具体例と検査は [`Flow/StoppedRecoveryExamples.lean`](Flow/StoppedRecoveryExamples.lean)、観測と限定射影は [`Flow/StoppedRecovery.lean`](Flow/StoppedRecovery.lean) に分ける。公開 namespace と旧入口を維持し、固定観測による live 側からの射影経路を停止側の実回復や置換充足性とは扱わない。

限定履歴と回復の比較は [`Flow/HistoryRecovery.lean`](Flow/HistoryRecovery.lean) に一体移設し、公開 namespace と[旧入口](HistoryRecovery.lean)を維持する。具体履歴・上部 Flow 語彙による抽象側の項・同一観測と対応否定は一つの比較として読む。固定 Transition での全履歴同値の否定は、別観測や runtime 全域の不可能性ではない。

[`Flow/ObservationReadiness.lean`](Flow/ObservationReadiness.lean) は任意 System の lifecycle availability に停止を畳む、旧 Flow 観測の availability 欄の別候補を定義する。既存射影には組み込んでおらず、完全性・TS 適合は未確認。固定 stopped / live 状態の5 guards は [`Flow/ObservationAudit.lean`](Flow/ObservationAudit.lean) に置き、[旧入口](ObservationAudit.lean)と公開 namespace・推移公開を維持する。両固定例では元 availability と候補値はいずれも false で、歴史文書 [DispatchMigration](DispatchMigration.md) の「値を変えることを guard で区別」という記述とは異なり、guard は値が異なる例を検査しない。

[`DispatchRecovery/ComparisonChecks.lean`](DispatchRecovery/ComparisonChecks.lean) に関連する [`NoBatchReconnectComparison.lean`](NoBatchReconnectComparison.lean) は、旧固定観測と現行の下部固定列を同じ上部 no-batch reconnect 条件で対照し、現位置に一体保持する。旧値は commit `690754bb` で検査した有限観測の記録で、今回の旧状態機械の再実行ではない。旧値は条件に反し、confirmation だけを false にすると成立する一方、現行固定例も成立する。現行射影は bootstrap を incomplete、confirmation を false、上部 budget・gates を空に固定し、`fixtureAssumption` の `True` は JSON 互換性を示さない。11 guards と3定理は runtime 全域・実 provider の効果・上下置換充足性を示さない。独立入口や物理配置の統一は行わず、未確認事項は [conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7907669690)を参照。

[`DelayedRetry.lean`](DelayedRetry.lean) は、具体10例と有限 guard、任意 `System` と引数からの Flow `State` 観測 `view`、9枝の限定 `relation` とその定理を、一つの比較として現位置に保持する。`fixture_tick_changes_lease` は第一枝の `.tick 0`・空出力で lease が変わる固定 witness を使う。`view` の型に異なる ID の前提はない。runtime 全域や上部の全 relation の否定でも、元仕様が tick の追加条件を課すという主張でもない。独立 import 入口は新設せず、未確認事項は [conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7907101353)を参照。

Pi の部分射影と付随検査は [External の Projection](../External/Runtime/Pi/Projection.lean) / [ProjectionChecks](../External/Runtime/Pi/ProjectionChecks.lean) に一体ずつ置く。旧 [PiAgent](PiAgent.lean) / [PiAgentChecks](PiAgentChecks.lean) は import shim、旧公開 namespace を維持する。旧 View と採用仕様用の試行は異なり、有限観測・人工例は Pi 全般の適合や観測根拠の供給を示さない。観測本体の既存未決は [配置表](PLACEMENT.md) を参照。

Oracle の有限 trace 照合は [package 側](../Packages/core/formal/ConductorTrace.lean)に runner、[補助 directory](../Packages/core/formal/ConductorTrace/) に3 module を置く。旧 `Bridges.Oracle` namespace・4入口・`conductorTrace` executable を維持し、旧 Composed source は元の `#eval` も保持する。照合は全 runtime 同値ではない。各資産の責務・利用範囲は配置表を参照。`ConductorComparisonAxioms.lean` は公理監査で、通常 import はしない。Pi の観測・時点付き記録の実供給は未接続。

[BoundaryWireRoundTrip.lean](../BoundaryWireRoundTrip.lean) は wire 往復の fixture test、[fixtures/](../fixtures/) は照合の共有 fixture。
