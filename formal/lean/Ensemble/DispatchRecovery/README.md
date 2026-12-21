# DispatchRecovery

[Ensemble の入口](../README.md) · [Lean の入口](../../README.md)

### 理想スライス：dispatch の reconnect と中断（#1117・#1180）

| ファイル | 役割 |
|---|---|
| [`Ensemble/DispatchRecovery/Interface.lean`](Interface.lean) | reconnect・照合済み取消・budget 訂正等の条件と、外形から導く任意 relation の帰結 |
| [`Ensemble/DispatchRecovery/Example.lean`](Example.lean) | 一段の例示 relation と有限例・負例、任意 relation に前提を置く例 |
| [`Bridges/DispatchRecovery/ComparisonChecks.lean`](../../Bridges/DispatchRecovery/ComparisonChecks.lean) | 下部局所検査、部分射影・owner 根拠の対応候補、上部条件との有限比較 |

比較は下部 fixture の有限入力・人工状態を含み、lease・trigger・因果の照合や全 View・全遷移の置き換え、runtime 到達を示さない。子による詳細化、RetryBudget や旧 Flow との view の接続は未証明。条件と範囲は [以下の説明](#dispatchrecovery11171180) と [対応表](../../BRIDGE.md) を参照する。

| 対象の直接 import | 区分 |
|---|---|
| `Interface` → `Ensemble.Vocabulary` | 上部外形が使う共有型 |
| `Example` → `Interface` | 外形の例と条件付き帰結 |
| `ComparisonChecks` → `Interface` | 比較する上部条件 |
| `ComparisonChecks` → [`Packages/core/src/conductor/transition-core/ContractChecks.lean`](../../Packages/core/src/conductor/transition-core/ContractChecks.lean) | 下部 fixture への層間接続 |

この表は DispatchRecovery の直接依存に限り、全域の import・循環・複数親の検査結果ではない。Packages の辺は上部内部の木の辺と区別する。

## DispatchRecovery（#1117・#1180）

[`DispatchRecovery/Interface.lean`](Interface.lean) は ADR 0098 / 0099 の稼働中 view に対する条件付き性質を、旧 Flow や TS と独立に記す。batch 本文・ordered members、attempt の結果、single lease、通常 hold、独立 gate、budget と観測を区別する。各性質は任意の relation に課す条件であり、下部実装が全条件を満たす証明ではない。

| 条件 | 上部の入口と境界 |
|---|---|
| cancel の対象と終結 | `ResultCorrelation` / `CancelTermination` は対象 request・lease・未確定 attempt と terminal `cancelled` を照合し、budget 訂正と通常 hold の維持を要求する。durable は ack 待ちとなり、cancelled は finished と異なる。driver が照合済みの結果を供給することは前提。 |
| 同じ batch の非再送 | `StartCorrelation` は同じ batch の取消観測後の再送を禁じ、`cancelledObservationBlocksStart` が一段の条件付き帰結を示す。`ObservationsPreserved` は履歴保持を別に要求する。cancelled を成功や failed に読み替えない。 |
| 計上と停止 | `InterruptBudgetCorrection` / `GateRemovalEvidence` は根拠付き訂正の閾値跨ぎと、[#1180 セッション inq-2](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7684442582) の normal 照合済み取消による寿命終了を別の対象 budget gate 解除根拠として表す。通常成功の `NormalFinishRelease`、他 gate / hold の独立性と `ExclusiveUntilAck` は別。 |
| durable ack | `FinishedAndAck` は通常完了および取消の ack 待ちと保存確認を区別し、`ackBlocksAllStarts` / `ExclusiveUntilAck` は独立した停止を保つ。保存成功や通知受領は仮定しない。 |
| reconnect と lease | `ReconnectOperationCorrelation` / `ReconnectCorrelation`、`SendSettledLease`、`ExplicitReconnectReset` / `ReconnectIsolation` が相関・独立性を記す。send と reconnect の結果順を混同せず、未完了 operation へ lease を引き継ぐ。lower の `activeReconnectFirst` / `activeSendFirst` は両順序の有限例。 |
| agent の結果記録 | `AgentResultRecord` は三状態の条件付き性質で、reconnect と相関済み availability 報告は全起点で成功 / true → unknown、失敗 / false → failed。send の結果を後着順に記録し、取消自体は状態不変。正規下部にも接続するが、報告と正規結果の同一性・重複排除・実供給は未接続。 |
| 通常 hold・通知・破棄 | `HoldPersists` / `HoldRelease` / `HoldExemptEligibility`、`WorkerFailureNotification` / `NotificationCorrelation`、`DiscardAfterCommit` は別の条件。明示解除は lease を保ち、取消は worker failure 整理のための通常成功ではない。 |
| defer / fallback | `CancelDoesNotSettle` と `DeferredInterruptStep` は失敗時の warning 要求、短い更新区間中の到着と適用時点の current send を区別する。`DeferredAppliedAfterWindow` の進行は公平性等の別前提を要する。 |
| 起動と one-shot | `BootstrapDecisionOnly`、`NoBatchReconnect` / `NoBatchNextRequest`、`OneShotSafety` / `OneShotOpportunity` は別 view・条件付き機会であり、runtime 進行や成功を保証しない。 |

ADR 0099 の書き直しで interrupt 専用 held / ready、順序台帳、trigger 先行とその gate 迂回、中断 batch の replay・restart 復元は廃止した。通常 hold の queue / held、permission stall、failed / unknown の reconnect や通常 unknown restart は別に維持する。旧 `BatchRecoveryStep` の unknown-only source をこの view の全 trace に重ねない。両 view の射影・合成は未証明。

[`DispatchRecovery/Example.lean`](Example.lean) は非空の一段 relation と有限状態で、取消の相関・終結・計上訂正、異対象拒否、fallback、通常 hold、ack gate、明示 reconnect の対象限定 reset・他 gate 維持、未完了 reconnect への lease 引継ぎ、defer、batch 不在の bootstrap と one-shot を例示する。`cancellationCorrelated` 等は各明記した条件の証明であり、全上部条件の同時成立、下部との refinement、runtime 到達、永続化や配信の証明ではない。任意 relation に `StartCorrelation` や `ReconnectOpportunity` を仮定した例も含む。名前空間は `Ensemble.ToBe.DispatchRecoveryExamples` を維持する。

[`DispatchRecovery/ComparisonChecks.lean`](../../Bridges/DispatchRecovery/ComparisonChecks.lean) は下部 `ContractChecks` fixture の局所検査、durable gate と owner 根拠の部分射影・対応候補、上部の `InterruptBudgetCorrection` との有限比較を含む。全 View・全遷移の置き換えや runtime 到達の証明ではない。

backend の前提は、入力が LLM 処理前に conductor の session log に記録され、cancel が LLM 処理だけを止めること。ensemble は send ごとに検証せず、provider の副作用や送達も保証しない。

[#1210 の Pi 接続面](../../BRIDGE.md#pi-との接続面1210)は、この前提を裏付けていない。調査と未接続の詳細は同対応表を参照。
