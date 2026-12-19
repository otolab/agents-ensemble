# Flow / Bridges の扱い候補

[`InputDelivery.lean`](InputDelivery.lean) は、引渡しの宛先・保留・先行記録・操作状態・直列性と、引渡し／記録報告の対応を扱う。以下はこれに照らした各ファイルの候補と理由であり、所属・吸収・削除の決定ではない。共通の限界は [README](README.md#限界と未決) にまとめる。旧棚卸し時のパスは `formal/lean/Ensemble/` からの相対。現在 `Bridges/` は独立した中間層、Session は `External/Runtime/` にある。[既存の行き先候補表](../PLACEMENT-CANDIDATES.md)と併読する。

**比較**は conductor 側の対応を調べる候補、**分けて保持**は本外形が扱わない対象を持つ候補、**対象外として保持**は Ensemble 外を表す。混在ファイルの外側と operator-agent 側の hold / selection は材料・共有対象にしない。

旧 `Flow/AgentBoundary.lean` は `External/Runtime/AgentBoundary.lean` へ移動済み。prompt 決着・記録・abort は引き続き本外形と分ける。

## Flow（13）

| ファイル | 扱い候補と理由 |
|---|---|
| `External/Runtime/AgentSession.lean` | **External 内部**：入力確定・会話履歴・resume を扱う。 |
| `External/Runtime/AgentSessionChecks.lean` | **External 内部**：AgentSession の履歴・context の有限例。 |
| `Flow/BatchRecovery.lean` | **比較**：batch 再起動復旧の属性・記録との関係を照らす。 |
| `Flow/BatchRecovery.md` | **比較**：上記の再送と観測の説明。 |
| `Flow/BatchRecoveryAxioms.lean` | **分けて保持**：BatchRecovery の定理の公理監査。 |
| `Flow/BatchRecoveryExamples.lean` | **比較**：復旧と member の正負例。 |
| `Flow/Core.lean` | **分けて保持**：旧 view と共有実行基盤。 |
| `Flow/ItemObservationAxioms.lean` | **分けて保持**：項目観測定理の公理監査。 |
| `Flow/ItemObservationExamples.lean` | **比較**：項目の受付・破棄・完了の正負例。 |
| `Flow/ItemObservations.lean` | **比較**：項目観測と報告の根拠を照らす。 |
| `Flow/Properties.lean` | **比較**：旧 view の条件付き回復・進行と引渡しの安全性を区別する。 |
| `Flow/README.md` | **分けて保持**：旧 Flow の説明と他のスライスへの案内。 |
| `Flow/RecoveryEligibility.lean` | **比較**：旧 eligibility と入力属性・保留条件を照らす。 |

## Bridges（旧棚卸し時の候補）

| ファイル | 扱い候補と理由 |
|---|---|
| `Bridges/Composition.lean` | **比較**：合成の conductor 引渡し部分を照らす。 |
| `Bridges/Composition.md` | **比較**：conductor 側の TS 対応の説明。 |
| `Bridges/CompositionChecks.lean` | **比較**：conductor 側の限定検査。 |
| `Bridges/ConcreteTrace.lean` | **比較**：選択・dispatch の時点と抽象射影。 |
| `Bridges/ConductorAttentionComparisonChecks.lean` | **比較**：確認停止と部分復元の検査。 |
| `Bridges/ConductorAvailabilityComparisonChecks.lean` | **比較**：availability / hold の局所検査。 |
| `Bridges/ConductorComparison.lean` | **比較**：旧 Flow と下部の局所対応。 |
| `Bridges/ConductorComparisonAxioms.lean` | **分けて保持**：既存比較定理の公理監査。 |
| `Bridges/ConductorCore.md` | **比較**：現行下部と旧 Flow 比較の構成。 |
| `Bridges/ConductorDispatchLifecycle.lean` | **比較**：開始・結果・確認と引渡しを照らす。 |
| `Bridges/ConductorDispatchLifecycleChecks.lean` | **比較**：上記の有限例。 |
| `Bridges/ConductorQueue.lean` | **比較**：conductor の hold / queue と属性の対応。 |
| `Bridges/ConductorQueueChecks.lean` | **比較**：conductor の保留・選択の有限例。 |
| `Bridges/ConductorRestoreCandidates.lean` | **比較**：snapshot からの復元候補と記録を照らす。 |
| `Bridges/ConductorRestoreComparison.lean` | **比較**：開始未観測の復元候補。 |
| `Bridges/DeclarationLedger.tsv` | **分けて保持**：旧移行時の宣言台帳。 |
| `Bridges/DelayedRetry.lean` | **分けて保持**：遅延 retry の限定例。 |
| `Bridges/DispatchMigration.md` | **分けて保持**：過去の移行経緯。 |
| `Bridges/FairExecution.lean` | **比較**：公平性を前提とする限定実行。 |
| `Bridges/FairExecutionChecks.lean` | **分けて保持**：公平な選択だけでは配送しない対照例。 |
| `Bridges/HistoryRecovery.lean` | **分けて保持**：既存具体履歴での回復可能性。 |
| `Bridges/ObservationAudit.lean` | **分けて保持**：既存の停止観測の監査。 |
| `Bridges/ObservedHistory.lean` | **比較**：混在する履歴の conductor 側の観測。 |
| `Bridges/ObservedHistoryReleaseChecks.lean` | **分けて保持**：既存履歴の解除検査。 |
| `Bridges/ObservedHistoryReplayChecks.lean` | **分けて保持**：既存履歴の replay 検査。 |
| `Bridges/ObservedHistoryStoppedChecks.lean` | **分けて保持**：既存履歴の停止検査。 |
| `Bridges/ObservedLoss.lean` | **分けて保持**：既存履歴の停止・喪失の検査。 |
| `Bridges/OperatorDispatch.lean` | **対象外として保持**：Ensemble 外の配送 policy。 |
| `Bridges/OperatorDispatch.md` | **対象外として保持**：Ensemble 外の配送の説明。 |
| `Bridges/OperatorDispatchChecks.lean` | **対象外として保持**：Ensemble 外の配送検査。 |
| `Bridges/PiAgent.lean` | **分けて保持**：外部 Agent の観測から既存上部への部分射影。 |
| `Bridges/ReconnectExploration.lean` | **比較**：conductor の reconnect と上限の有限探索。 |
| `Bridges/ReconnectRecoveryChecks.lean` | **比較**：上記の限定入力列。 |
| `Bridges/RecoveryProjection.lean` | **分けて保持**：旧回復操作の部分射影。 |
| `Bridges/StoppedRecovery.lean` | **分けて保持**：既存の停止・回復経路。 |
| `Bridges/ThreadDialogue.md` | **対象外として保持**：Ensemble 外の対話・配送の説明。 |
