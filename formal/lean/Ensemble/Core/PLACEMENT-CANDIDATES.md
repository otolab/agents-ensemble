# 既存断片の行き先候補

この表は移動までの作業資料であり、既存の断片の移動が済んだら削除する。

[ADR 0103](../../../../docs/adr/0103-core-seats-and-records.md) の席・場の記録・親の配線を、既存断片の検討先として照らす。これは**関わりそうな場所の候補**であり、木の子への所属、置き換えの成立、移動先の決定ではない。複数の候補や未定を残す。操作欄は関係しそうなコアの6操作であり、外部側のものは利用する入口との関係を含む。`—` は対応操作を未決としたもので、無関係と決めた意味ではない。

パスは `formal/lean/Ensemble/` からの相対パス。各行の根拠は既存の[索引](../../README.md)と名前・役割から読める浅い手掛かりであり、個々の定義の所属分析ではない。例・検査・証明・記録文書は対象となるモデルに関わる候補を示すが、それ自体を子モジュールの外形とは扱わない。`Ensemble外` は operator-agent など木の外を指し、`External` は既存の外部仮定の相手を指す。

対象は8スライス32ファイル、`Flow/` 14ファイル（Lean 12、Markdown 2）、`Bridges/` 36ファイル（Lean 30、Markdown 5、TSV 1）の計82ファイル。既存断片は未接続であり、この表では移動・改名・内容の変更をしない。

## 関心事のスライス（32）

| ファイル | 種別 | 関わりそうな場所 | 6操作 | 根拠と留保 |
|---|---|---|---|---|
| `Shutdown/Example.lean` | 例 | 席・記録・親の配線 | 止める | 停止スライスの例。責務分割への接続は未定 |
| `Shutdown/Interface.lean` | 上部外形 | 席・記録・親の配線 | 止める | 停止の条件。特定の子だけに置くと決めない |
| `SessionResume/Example.lean` | 例 | 席・記録・親の配線 | 再開する、止める | 停止・再開の例。有効性の引継ぎは決めない |
| `SessionResume/Interface.lean` | 上部外形 | 席・記録・親の配線 | 再開する、止める | 停止・再開の条件。子の外形への接続は未定 |
| `WatchAck/Ack/Interface.lean` | 上部外形 | Ensemble外・未定 | 観測する | watch report の ack に関わる。コアへの所属は未定 |
| `WatchAck/Ack/Replacement.lean` | 置き換え | Ensemble外・未定 | 観測する | ack の置き換え。上部の子そのものではない |
| `WatchAck/Axioms.lean` | 公理確認 | Ensemble外・未定 | 観測する | watch ack の証明依存の確認。所属は未定 |
| `WatchAck/Checks.lean` | 検査 | Ensemble外・未定 | 観測する | watch ack の例・検査。境界は未決 |
| `WatchAck/Composition.lean` | 上部の合成 | Ensemble外・未定 | 観測する | send と ack の合成。外部監督との切り分けは未定 |
| `WatchAck/Concrete.lean` | 具体例・証明 | Ensemble外・未定 | 観測する | ack の具体的な合成。所属は未定 |
| `WatchAck/Interface.lean` | 上部外形 | 入口（観測）・Ensemble外・未定 | 観測する | watch report の send・ack。外部監督と観測入口を分けて検討 |
| `WatchAck/Send/Interface.lean` | 上部外形 | Ensemble外・External・未定 | 観測する | report の send と runtime に関わる候補。境界は未決 |
| `RetryBudget/ComparisonChecks.lean` | 中間・比較 | 席・親の配線・未定 | — | budget と下部の比較。特定の操作や置き換えは未定 |
| `RetryBudget/Example.lean` | 例 | 席・親の配線・未定 | — | 自動 send の budget の例。配線上の所属は未定 |
| `RetryBudget/Interface.lean` | 上部外形 | 席・親の配線・未定 | — | 自動 send の budget。席の下側か配線かは未定 |
| `DispatchRecovery/ComparisonChecks.lean` | 中間・比較 | 席・記録・親の配線・未定 | 再開する | recovery と下部の比較。対応は部分的 |
| `DispatchRecovery/Example.lean` | 例 | 席・記録・親の配線・未定 | 再開する | reconnect・中断の例。場の再開との対応は未確定 |
| `DispatchRecovery/Interface.lean` | 上部外形 | 席・記録・親の配線・未定 | 再開する | dispatch recovery の条件。場の再開と同一とは決めない |
| `ThreadDialogue/Agents.lean` | 具体モデル | Ensemble外・External・未定 | — | 対話の二者の観測。Agent 側の所属は未決 |
| `ThreadDialogue/AgentsExamples.lean` | 例・検査 | Ensemble外・External・未定 | — | 二者の観測モデルの例。所属は未決 |
| `ThreadDialogue/Axioms.lean` | 公理確認 | Ensemble外・未定 | — | 対話モデルの証明依存確認。子の外形ではない |
| `ThreadDialogue/Examples.lean` | 例・検査 | Ensemble外・未定 | — | スレッド対話の例。コアへの対応は未定 |
| `ThreadDialogue/Model.lean` | 具体モデル | Ensemble外・未定 | — | operator-agent のスレッド対話候補。境界は未定 |
| `ThreadDialogue/Read.lean` | 具体モデル | Ensemble外・未定 | — | operator の既読・保存。場の記録読取と同一視しない |
| `ThreadDialogue/ReadChecks.lean` | 検査 | Ensemble外・未定 | — | 既読モデルの検査。場の操作への対応は未定 |
| `ThreadDialogue/Sync.lean` | スライス・検査 | Ensemble外・未定 | — | スレッドの同期保存。場の記録との対応は未定 |
| `AssistantIO/Example.lean` | 例 | Ensemble外・未定 | — | assistant 入出力モデルの例。コアとの接続は未定 |
| `AssistantIO/Model.lean` | 具体モデル | Ensemble外・未定 | — | assistant の入出力。独立外形は未分離 |
| `AssistantIO/Proof.lean` | 証明 | Ensemble外・未定 | — | 具体モデルの性質。子による詳細化ではない |
| `AssistantIngest/Example.lean` | 例 | Ensemble外・未定 | — | assistant 取込みモデルの例。コアとの接続は未定 |
| `AssistantIngest/Model.lean` | 具体モデル | Ensemble外・未定 | — | assistant の取込み。独立外形は未分離 |
| `AssistantIngest/Proof.lean` | 証明 | Ensemble外・未定 | — | 具体モデルの性質。子による詳細化ではない |

## Flow（14）

| ファイル | 種別 | 関わりそうな場所 | 6操作 | 根拠と留保 |
|---|---|---|---|---|
| `Flow/AgentBoundary.lean` | 上部条件 | 席・External・未定 | — | prompt・応答観測と外部境界。所属は未決 |
| `Flow/AgentSession.lean` | 具体モデル | 席・External・未定 | 再開する | agent session と履歴。場の再開と同一ではない |
| `Flow/AgentSessionChecks.lean` | 検査 | 席・External・未定 | 再開する | agent session の検査。実物適合は未証明 |
| `Flow/BatchRecovery.lean` | 上部関係 | 席・記録・親の配線・未定 | 再開する | batch の recovery。場全体の再開との対応は未定 |
| `Flow/BatchRecovery.md` | 説明文書 | 席・記録・親の配線・未定 | 再開する | batch recovery の説明でありモデルではない |
| `Flow/BatchRecoveryAxioms.lean` | 公理確認 | 席・記録・親の配線・未定 | 再開する | batch recovery の証明依存確認。所属は未定 |
| `Flow/BatchRecoveryExamples.lean` | 例 | 席・記録・親の配線・未定 | 再開する | batch recovery の有限例。対応は未定 |
| `Flow/Core.lean` | 旧 view | 席・親の配線・未定 | — | 旧 Flow view の基盤。新コアと同一視しない |
| `Flow/ItemObservationAxioms.lean` | 公理確認 | 席・記録・親の配線・未定 | 観測する | 項目観測の証明依存確認。外からの観測とは未接続 |
| `Flow/ItemObservationExamples.lean` | 例 | 席・記録・親の配線・未定 | 観測する | 項目観測の例。操作との対応は未定 |
| `Flow/ItemObservations.lean` | 上部条件 | 席・記録・親の配線・未定 | 観測する | 項目観測・完了記録。外からの場の観測と同一視しない |
| `Flow/Properties.lean` | 性質 | 席・親の配線・未定 | — | 旧 Flow view の性質。対応する操作は未定 |
| `Flow/README.md` | 索引・説明 | 未定 | — | 各スライスの読み方を示す文書でありモデルではない |
| `Flow/RecoveryEligibility.lean` | 上部条件 | 席・記録・親の配線・未定 | 再開する | recovery の選択条件。場の再開への接続は未定 |

## Bridges（36）

中間の比較・射影・合成は、上部内部の子そのものとは限らない。候補欄は比較する関心事が関わりそうな場所を示す。

| ファイル | 種別 | 関わりそうな場所 | 6操作 | 根拠と留保 |
|---|---|---|---|---|
| `Bridges/Composition.lean` | 中間・合成 | 席・親の配線・未定 | — | 主体の合成。新しい親の配線との対応は未定 |
| `Bridges/Composition.md` | 説明文書 | 席・親の配線・未定 | — | 合成モデルと実装の対応の説明でありモデルではない |
| `Bridges/CompositionChecks.lean` | 検査 | 席・親の配線・未定 | — | 合成モデルの限定検査。詳細化とは限らない |
| `Bridges/ConcreteTrace.lean` | 具体実行 | 席・親の配線・未定 | — | 合成の具体 trace。操作対応は未定 |
| `Bridges/ConductorAttentionComparisonChecks.lean` | 中間・比較 | 席・親の配線・未定 | — | conductor の attention 比較。子の所属は未定 |
| `Bridges/ConductorAvailabilityComparisonChecks.lean` | 中間・比較 | 席・親の配線・未定 | — | conductor の availability 比較。子の所属は未定 |
| `Bridges/ConductorComparison.lean` | 中間・比較 | 席・親の配線・未定 | — | conductor と旧 Flow の比較。配線そのものではない |
| `Bridges/ConductorComparisonAxioms.lean` | 公理確認 | 席・親の配線・未定 | — | conductor 比較の証明依存確認 |
| `Bridges/ConductorCore.md` | 説明文書 | 席・親の配線・未定 | — | conductor core と Flow の対応文書。モデルではない |
| `Bridges/ConductorDispatchLifecycle.lean` | 限定実行モデル | 席・親の配線・未定 | — | conductor 向け配送の lifecycle。席間依頼と一括しない |
| `Bridges/ConductorDispatchLifecycleChecks.lean` | 検査 | 席・親の配線・未定 | — | conductor 配送 lifecycle の限定検査 |
| `Bridges/ConductorQueue.lean` | 限定実行モデル | 席・親の配線・未定 | — | conductor queue。配線の子と決めない |
| `Bridges/ConductorQueueChecks.lean` | 検査 | 席・親の配線・未定 | — | conductor queue の限定検査 |
| `Bridges/ConductorRestoreCandidates.lean` | 中間・復元候補 | 席・記録・未定 | 再開する | conductor の復元候補。場の再開と同一ではない |
| `Bridges/ConductorRestoreComparison.lean` | 中間・比較 | 席・記録・未定 | 再開する | conductor 復元の比較。引継ぎの保証ではない |
| `Bridges/DeclarationLedger.tsv` | 宣言台帳 | 未定 | — | 既存宣言の台帳でありモデルではない |
| `Bridges/DelayedRetry.lean` | 限定例 | 席・親の配線・未定 | — | 遅延 retry の例。操作・所属は未定 |
| `Bridges/DispatchMigration.md` | 移行記録 | 未定 | — | dispatch モデルの移行記録でありモデルではない |
| `Bridges/FairExecution.lean` | 限定実行 | 席・親の配線・未定 | — | 公平性を含む実行。新しい保証とはしない |
| `Bridges/FairExecutionChecks.lean` | 検査 | 席・親の配線・未定 | — | 公平性の限定検査。所属は未定 |
| `Bridges/HistoryRecovery.lean` | 限定観測 | 席・記録・親の配線・未定 | 再開する | 履歴を含む回復。停止越しの有効性は未定 |
| `Bridges/ObservationAudit.lean` | 限定観測 | 席・記録・親の配線・未定 | 観測する | 観測の監査。外からの観測との対応は未定 |
| `Bridges/ObservedHistory.lean` | 限定観測 | 席・記録・親の配線・未定 | 観測する、記録を読む | 観測履歴。場の記録への対応は未定 |
| `Bridges/ObservedHistoryReleaseChecks.lean` | 検査 | 席・記録・親の配線・未定 | 観測する | 観測履歴の release 検査。対応は未定 |
| `Bridges/ObservedHistoryReplayChecks.lean` | 検査 | 席・記録・親の配線・未定 | 再開する、観測する | 観測履歴の replay 検査。場の再開と同一視しない |
| `Bridges/ObservedHistoryStoppedChecks.lean` | 検査 | 席・記録・親の配線・未定 | 止める、観測する | 停止時の観測履歴の検査。責務分割は未定 |
| `Bridges/ObservedLoss.lean` | 限定観測 | 席・記録・親の配線・未定 | 観測する | 観測と欠落の限定検査。所属は未定 |
| `Bridges/OperatorDispatch.lean` | 限定実行モデル | 入口・Ensemble外・未定 | 観測する、介入する | operator-agent 側の配送。コア内の依頼と分け、入口との対応は未定 |
| `Bridges/OperatorDispatch.md` | 説明文書 | Ensemble外・未定 | 観測する、介入する | operator-agent 限定実行の説明。モデルではない |
| `Bridges/OperatorDispatchChecks.lean` | 検査 | Ensemble外・未定 | 観測する、介入する | operator-agent 側の配送検査。所属は未定 |
| `Bridges/PiAgent.lean` | 中間・射影 | 席・External・未定 | 再開する | Pi の外部観測から上部 view への部分射影。適合は未証明 |
| `Bridges/ReconnectExploration.lean` | 限定探索 | 席・記録・親の配線・未定 | 再開する | reconnect と回復の探索。接続の復元仕様は未決 |
| `Bridges/ReconnectRecoveryChecks.lean` | 検査 | 席・記録・親の配線・未定 | 再開する | reconnect recovery の限定検査。場の再開との対応は未定 |
| `Bridges/RecoveryProjection.lean` | 中間・射影 | 席・記録・親の配線・未定 | 再開する | recovery の射影。置き換えの成立ではない |
| `Bridges/StoppedRecovery.lean` | 限定観測 | 席・記録・親の配線・未定 | 止める、再開する | 停止を含む回復の観測。有効性は未決 |
| `Bridges/ThreadDialogue.md` | 説明文書 | Ensemble外・未定 | — | operator-agent の対話草案と対応の文書。モデルではない |
