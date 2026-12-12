# 上部スライスの読み方

> `Flow/` のスライスごとに、何を述べ、何を述べないかを置く。一覧は [formal/lean/README.md](../../README.md)。

## 旧 Flow と batch recovery

旧 Flow view の名前空間は `Ensemble.Flow` のまま。reconnect / interrupt の照合入口は `DispatchRecovery.lean` である。ADR 0098 / 0099 と衝突する旧規則（通常 failed 後の再 dispatch を禁じる `NoAutomaticInputReplay` とその証明、`ObservationConsistent`）は削除した。互換入口だった `Spec.lean` も無い。

| 置き場 | 内容 |
|---|---|
| [`Core.lean`](Core.lean) | 旧 view の状態・event・observation と有限 / 無限実行の基盤。新 view の共通型ではない。 |
| [`RecoveryEligibility.lean`](RecoveryEligibility.lean) | 旧 view の回復 event、選択可能性と公平性の前提。 |
| [`Properties.lean`](Properties.lean) | 旧 view における保持、解除の独立性、条件付き進行などの性質。 |
| [`ItemObservations.lean`](ItemObservations.lean) / [`ItemObservationExamples.lean`](ItemObservationExamples.lean) | 項目の受理・破棄・watch report 再投入と attempt 完了記録の一段条件と例。 |
| [`BatchRecovery.lean`](BatchRecovery.lean) / [`BatchRecoveryExamples.lean`](BatchRecoveryExamples.lean) | 再起動後の unknown batch を同じ ID・member で再送する relation、coverage の証明と例。[BatchRecovery.md](BatchRecovery.md) に範囲を記す。 |

旧 view の `Transition` / `Run` は具体 relation を連結するが、旧状態・event に固定される。新 view との trace 接続、旧証明の新 view への適用や runtime 適合は未証明。`BatchRecoveryStep` の unknown-only source を reconnect / interrupt の経路へ重ねて課さない。

### 項目の観測と完了記録（#1163）

`ItemObservations.lean` は削除した `ObservationConsistent` の dispatch 節や包括的な枠を戻さず、以下の一段の条件を独立して述べる。`Observation` は遷移の出力であり履歴ではない。完了観測は新設していない。

| 性質 | 対象と限界 |
|---|---|
| `AcceptanceConsistent` | 新規 ID の同じ kind の pending 化と accepted が双方向に対応する。process-local な抽象 view の条件であり、inbox の保存 commit・handoff は含まない。 |
| `PendingDiscardConsistent` | pending item の同じ kind の discarded 化と discarded が双方向に対応する。破棄の許可条件や選択済み batch 全体の破棄を規定しない。 |
| `WatchRetryConsistent` | `WatchRetryScope` が指定する watch report の再待機と requeued が双方向に対応する。scope は事前状態・event・ID から与え、観測や事後状態から作らない。対象外には何も課さず、常に偽なら空虚に成立する。分類の根拠・網羅性と retry の経路条件は別の未検証責務であり、旧来の「同じ遷移の非 completed result」を全 workflow に課さない。 |
| `CompletionRecordConsistent` | 既存の attempt 完了を保持し、新規記録と受理済み・相関済み completed result event を対応させる。`ResultAcceptance` は事前状態と event による外部の受理分類で、誤分類・常時偽を防ぐ実装との接続は未検証。`CorrelatedCompletedResult` は単独 send では同じ send lease、batch では同じ batch record と直近未確定 attempt を要求する。未受理や相関しない event の no-op は許す。delivery ack や provider の完了ではない。 |

`ItemObservationExamples.lean` は人工的な一段 relation について、両方向の欠落、scope 外、kind 違い、相関・受理・完了保持を確かめる。これは runtime の到達性や一般的な適合証明ではない。`ItemObservationAxioms.lean` は例の公理確認用。batch 全体の保存確定と破棄は `DispatchRecovery.DiscardAfterCommit`。interrupt の取消・非再送は同 view の `CancelTermination` / `StartCorrelation` が扱うが、新旧 view の射影は未接続。複数の具体段を一段に写す方法、ID、受理地点、保存・実行層も未接続である。

## DispatchRecovery（#1117・#1180）

[`DispatchRecovery.lean`](DispatchRecovery.lean) は ADR 0098 / 0099 の稼働中 view に対する条件付き性質を、旧 Flow や TS と独立に記す。batch 本文・ordered members、attempt の結果、single lease、通常 hold、独立 gate、budget と観測を区別する。各性質は任意の relation に課す条件であり、下部実装が全条件を満たす証明ではない。

| 条件 | 上部の入口と境界 |
|---|---|
| cancel の対象と終結 | `ResultCorrelation` / `CancelTermination` は対象 request・lease・未確定 attempt と terminal `cancelled` を照合し、budget 訂正と通常 hold の維持を要求する。durable は ack 待ちとなり、cancelled は finished と異なる。driver が照合済みの結果を供給することは前提。 |
| 同じ batch の非再送 | `StartCorrelation` は同じ batch の取消観測後の再送を禁じ、`cancelledObservationBlocksStart` が一段の条件付き帰結を示す。`ObservationsPreserved` は履歴保持を別に要求する。cancelled を成功や failed に読み替えない。 |
| 計上と停止 | `InterruptBudgetCorrection` / `GateRemovalEvidence` は当該 attempt の根拠付き訂正と閾値跨ぎの対象 gate 解除を表す。通常成功の `NormalFinishRelease`、他 gate / hold の独立性と `ExclusiveUntilAck` は別。残存 normal gate の寿命は [#1180 の確認待ち](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7646792002)で、新たな取消解除根拠を仮定しない。 |
| durable ack | `FinishedAndAck` は通常完了および取消の ack 待ちと保存確認を区別し、`ackBlocksAllStarts` / `ExclusiveUntilAck` は独立した停止を保つ。保存成功や通知受領は仮定しない。 |
| reconnect と lease | `ReconnectOperationCorrelation` / `ReconnectCorrelation`、`SendSettledLease`、`ExplicitReconnectReset` / `ReconnectIsolation` が相関・独立性を記す。send と reconnect の結果順を混同せず、未完了 operation へ lease を引き継ぐ。lower の `activeReconnectFirst` / `activeSendFirst` は両順序の有限例。 |
| agent の直前結果 | `AgentResultRecord` は `succeeded` / `failed` / `unknown` の条件付き性質で、取消は状態を変えない。failed 以外からの reconnect 完了時は [#1180 の状態表補完確認待ち](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7646969153)。正規下部 state の三状態接続は未完了。 |
| 通常 hold・通知・破棄 | `HoldPersists` / `HoldRelease` / `HoldExemptEligibility`、`WorkerFailureNotification` / `NotificationCorrelation`、`DiscardAfterCommit` は別の条件。明示解除は lease を保ち、取消は worker failure 整理のための通常成功ではない。 |
| defer / fallback | `CancelDoesNotSettle` と `DeferredInterruptStep` は失敗時の warning 要求、短い更新区間中の到着と適用時点の current send を区別する。`DeferredAppliedAfterWindow` の進行は公平性等の別前提を要する。 |
| 起動と one-shot | `BootstrapDecisionOnly`、`NoBatchReconnect` / `NoBatchNextRequest`、`OneShotSafety` / `OneShotOpportunity` は別 view・条件付き機会であり、runtime 進行や成功を保証しない。 |

ADR 0099 の書き直しで interrupt 専用 held / ready、順序台帳、trigger 先行とその gate 迂回、中断 batch の replay・restart 復元は廃止した。通常 hold の queue / held、permission stall、failed / unknown の reconnect や通常 unknown restart は別に維持する。旧 `BatchRecoveryStep` の unknown-only source をこの view の全 trace に重ねない。両 view の射影・合成は未証明。

[`DispatchRecoveryExamples.lean`](DispatchRecoveryExamples.lean) は非空の一段 relation と有限状態で、取消の相関・終結・計上訂正、異対象拒否、fallback、通常 hold、ack gate、明示 reconnect の対象限定 reset・他 gate 維持、未完了 reconnect への lease 引継ぎ、defer、batch 不在の bootstrap と one-shot を例示する。`cancellationCorrelated` 等は各明記した条件の証明であり、全上部条件の同時成立、下部との refinement、runtime 到達、永続化や配信の証明ではない。名前空間は `Ensemble.ToBe.DispatchRecoveryExamples` を維持する。

backend の前提は、入力が LLM 処理前に conductor の session log に記録され、cancel が LLM 処理だけを止めること。ensemble は send ごとに検証せず、provider の副作用や送達も保証しない。

## SessionResume（#1031）

#1031 の harness 停止・再起動から Issue session 復元までの性質文面。**オペレータによる文面レビューの入口**。一件に注目した抽象 view であり、全 child の開始時追跡や保存形式を定めない。対応する例示 relation と証明は [`SessionResumeProof.lean`](SessionResumeProof.lean)、既存モデル・実装との未接続は [BRIDGE.md](../../BRIDGE.md#issue-session-の停止と再開-1031) に記す。

`SessionResumeProof.lean` は定理の完全修飾名との互換性を保つため、移動前の `Ensemble.ToBe.SessionResumeProof` 名前空間を維持している。

### 停止から再開までの読み方

`SessionResume.lean` は論理 Issue session の同一性、worker outbox commit 後の保持と同一性、send unknown の保全、遅延旧 send result の誤帰属防止、復元と実行権限の分離を、それぞれ別の上部条件として記す。`AuthorityRequiresDecision` は権限なしからの獲得を独立の `authorize` 判断に限定し、判断主体や保存方式は選ばない。`OutcomeRecoveryPossible` は到達状態ごとに環境が受理する経路を選べるという可能性で、最終配送・時間内成功を約束しない。process crash と電源断、通常 teardown と crash を区別する。

`SessionResumeProof.lean` の `exampleSafety` は追加した権限条件を含め例示 relation の全一段を対象とする。`unauthorizedAcrossRun` / `noStartWithoutDecision` は上部条件を満たす任意 relation で、判断なしの有限実行とその後の開始を扱う。観測欠落・旧応答による権限獲得はそれぞれ上部条件に反すると示し、`decisionEnablesResumeWitness` は別の判断後に開始できる例を示す。`retainedUntilInbox` は上部保持条件を仮定した任意の有限実行、`unknownAcrossRun` は例示 relation の根拠なし有限実行を対象とする。`exampleOutcomeRecoveryPossible` は例示 relation でのみ、環境が handoff を受理する経路を示す。`conditionalResumeWitness` と `committedBeforeCrashWitness` は同じ履歴をつないだ有限例である。例示 relation が稼働中に handoff 受理や authorize を選べることは、現実の実行条件の証明ではない。

これらは #855 の `RecoveryPossible`（指定 relation の**全 reachable pending**に対する経路）の代用ではない。Flow の batch / pending・`ConductorRestore`・runtime への trace 接続、保存成功、outbox と inbox の protocol、旧 outcome の相関は未証明。send の結果確定と delivery ack の間に crash した場合などもこの一件 view だけではモデル化しない。実行中 counter の文書・call site の差異は [既報](https://github.com/otolab/agents-ensemble/issues/1031#issuecomment-7407640364)の別問題であり、この条件の前提にしない。

## Shutdown（#1073）

#1073 の shutdown と dispatch に関する性質文面。既存の旧 Flow の性質を変更せず関心事を分けたスライスで、選択と実開始、要求と判断の根拠、遅延結果の観測と反映を区別する。新規開始禁止の境界は未決。例示 relation・有限履歴・負例は [`ShutdownExamples.lean`](ShutdownExamples.lean) に置き、実装の適合や `RecoveryPossible` の成立を示さない。既存 Flow、下部、runtime との接続も未検証。process 終了・owned resource teardown は既存 ADR に従う。

## RetryBudget（#1093）

#1093 の自動 send budget と inbox 停止に関する上部条件。ADR 0088 / 0091 の**将来契約**であり、durable inbox は現行 runtime に未実装。閾値は抽象化し、ADR の目安3単位は停止規則の docstring と有限例に記す。既計上 attempt に後から未呼び出しの根拠が得られる場合は、禁止せず未決の再分類関係に渡す。通常分類と境界の非干渉、未決関係への前提を分け、全履歴の `Safety` はこれらの前提の下でのみ述べる。再分類を安全な回復と証明したものではなく、その関係が未呼び出し除外を支えることも未証明。[`RetryBudgetExamples.lean`](RetryBudgetExamples.lean) の例はモデル内の有限履歴・負例であり、実装との対応、通知受領、選択後の必須実行、保存方式や crash をまたぐ保持を示さない。既存 Flow・#855・下部との接続も未検証。
