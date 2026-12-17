# Flow / Bridges の扱い候補

[`InputDelivery.lean`](InputDelivery.lean) に照らした、各ファイルの**次の検討候補**。所属・吸収・置換・削除の決定ではない。既存ファイルは変更・移動しない。パスは `formal/lean/Ensemble/` からの相対、[既存の行き先候補表](../PLACEMENT-CANDIDATES.md)と併読する。上部条件との比較、有限検査や記録文書は、子モジュールの詳細化や下部による置き換えそのものではない。

- **比較**：新外形に関係する部分を、対応・不足を確認する材料として残す候補。必要な射影や前提は未検証。
- **分けて保持**：本外形が扱わない保証、前提、機能や記録を持ち、現時点で置換とみなせない候補。
- **対象外として保持**：Ensemble 外の部分。外部の hold / selection を本外形の材料・共有対象にしない。

混在するファイルは conductor 側だけが比較候補で、全体を配線に吸収する案ではない。検査・説明・監査も対象モデルの扱いと一緒に再検討するが、現時点で不要としない。

## Flow（14）

| ファイル | 今回の契約との関係・扱い候補 |
|---|---|
| `Flow/AgentBoundary.lean` | **分けて保持**。prompt 決着・記録・abort は席と runtime の境界。引渡しとの時点対応は未接続。 |
| `Flow/AgentSession.lean` | **分けて保持**。入力確定・会話履歴・resume は記録との関係を照らすが、`recordCommitted` と同一ではない。 |
| `Flow/AgentSessionChecks.lean` | **分けて保持**。AgentSession の有限例。新外形の例では履歴・context の検査を代替できない。 |
| `Flow/BatchRecovery.lean` | **比較**。unknown 後の batch 再起動復旧を、属性・記録・引渡し時の状態と照らす。再送・同一 batch の規則は新外形にない。 |
| `Flow/BatchRecovery.md` | **比較**。上記の再送と観測の説明を残し、違いを確認する材料にする。 |
| `Flow/BatchRecoveryAxioms.lean` | **分けて保持**。BatchRecovery の既存定理の監査であり、新外形の監査ではない。 |
| `Flow/BatchRecoveryExamples.lean` | **比較**。復旧と member の正負例は参考になるが、新外形は再送の正当性を判定しない。 |
| `Flow/Core.lean` | **分けて保持**。旧 view と共有実行基盤。新しい入力外形と同一ではなく、依存先の切替も未決。 |
| `Flow/ItemObservationAxioms.lean` | **分けて保持**。項目観測例の公理監査。報告条件だけで代替しない。 |
| `Flow/ItemObservationExamples.lean` | **比較**。受付・破棄・完了の正負例と報告の根拠を比べる。state / observation 射影は未接続。 |
| `Flow/ItemObservations.lean` | **比較**。`AcceptanceConsistent` 等と `ReportsSupported` の根拠を照らす。保存確定・完全性や破棄条件は別。 |
| `Flow/Properties.lean` | **比較**。旧 view の条件付き回復・進行と新外形の安全性を分ける。公平性や回復可能性を新外形から導かない。 |
| `Flow/README.md` | **分けて保持**。旧スライス全体の説明・限界を維持し、将来の整理材料とする。 |
| `Flow/RecoveryEligibility.lean` | **比較**。旧 eligibility と入力属性・保留条件を照らす。失効・retry・公平性を含む旧条件と同一視しない。 |

## Bridges（36）

| ファイル | 今回の契約との関係・扱い候補 |
|---|---|
| `Bridges/Composition.lean` | **比較**。複数主体の合成のうち conductor の引渡し部分だけ新外形と照らす候補。全体の合成や Ensemble 外の policy は吸収しない。 |
| `Bridges/Composition.md` | **比較**。既存の conductor 側 TS 対応・未接続の説明を残し、新外形との射影を別途検討。混在する外側の説明は材料にしない。 |
| `Bridges/CompositionChecks.lean` | **比較**。conductor 側の限定検査のみ候補。全合成の実装適合や新外形の証明とはしない。 |
| `Bridges/ConcreteTrace.lean` | **比較**。選択・dispatch の時点と抽象射影を照らす。条件付き進行は新外形に含まれない。 |
| `Bridges/ConductorAttentionComparisonChecks.lean` | **比較**。確認停止と部分復元の検査。要求の有効性や回答先の確定とは別である。 |
| `Bridges/ConductorAvailabilityComparisonChecks.lean` | **比較**。availability / hold の局所検査を引渡し時の保留状態に照らす。実際の席の利用可能性は未接続。 |
| `Bridges/ConductorComparison.lean` | **比較**。明示入力による旧 Flow と下部の局所対応。新外形への射影・置換条件はない。 |
| `Bridges/ConductorComparisonAxioms.lean` | **分けて保持**。既存比較定理の監査。新しい性質の監査とは別。 |
| `Bridges/ConductorCore.md` | **比較**。現行下部と旧 Flow 比較の構成・限界を、差分の根拠として残す。 |
| `Bridges/ConductorDispatchLifecycle.lean` | **比較**。開始・結果・確認を引渡し／報告と照らす候補。lease・結果と引渡しの一致は未証明。 |
| `Bridges/ConductorDispatchLifecycleChecks.lean` | **比較**。上記の有限例。新外形や実 runtime の成立を示さない。 |
| `Bridges/ConductorQueue.lean` | **比較**。conductor の hold / queue と属性の対応を検討。stale permission の除去や waiter 直渡しは本外形では未接続。 |
| `Bridges/ConductorQueueChecks.lean` | **比較**。conductor 側の保留・選択の有限例を属性との対応候補として残す。選択から引渡しは導かない。 |
| `Bridges/ConductorRestoreCandidates.lean` | **比較**。snapshot からの候補と記録／現在有効を照らす。候補を復元成功としない。 |
| `Bridges/ConductorRestoreComparison.lean` | **比較**。開始未観測の候補と報告根拠を照らす。正規復元・保存の成功は示さない。 |
| `Bridges/DeclarationLedger.tsv` | **分けて保持**。旧移行時の宣言台帳であり、契約や現在の置換結果ではない。 |
| `Bridges/DelayedRetry.lean` | **分けて保持**。既存の遅延 retry 例。新外形は retry 方針や期限を定めない。 |
| `Bridges/DispatchMigration.md` | **分けて保持**。過去の移行経緯・限界の記録。新外形で書き換えるものではない。 |
| `Bridges/FairExecution.lean` | **比較**。旧公平性を前提とする限定実行と、進行を約束しない新安全性を区別。 |
| `Bridges/FairExecutionChecks.lean` | **分けて保持**。選択の公平性だけでは配送しない対照例。新外形の安全性だけでは代替できない。 |
| `Bridges/HistoryRecovery.lean` | **分けて保持**。既存具体履歴での回復可能性。新外形は回復経路の存在を扱わない。 |
| `Bridges/ObservationAudit.lean` | **分けて保持**。既存の停止観測の限定監査。場の観測と新報告条件への接続は未決。 |
| `Bridges/ObservedHistory.lean` | **比較**。混在する履歴の conductor 側で受付・引渡しの観測を照らす候補。全履歴や外側の policy は共有しない。 |
| `Bridges/ObservedHistoryReleaseChecks.lean` | **分けて保持**。既存履歴の解除検査。新外形は解除操作や進行を定めない。 |
| `Bridges/ObservedHistoryReplayChecks.lean` | **分けて保持**。既存履歴の replay 検査。新外形は再送の可否を定めない。 |
| `Bridges/ObservedHistoryStoppedChecks.lean` | **分けて保持**。既存履歴の停止検査。新外形は停止完了を定めない。 |
| `Bridges/ObservedLoss.lean` | **分けて保持**。既存履歴における停止・喪失の限定検査。新外形は全入力保持や消費の完了を保証しない。 |
| `Bridges/OperatorDispatch.lean` | **対象外として保持**。Ensemble 外の配送 policy は材料・共有対象にしない。 |
| `Bridges/OperatorDispatch.md` | **対象外として保持**。Ensemble 外の配送の説明であり、本外形の材料にしない。 |
| `Bridges/OperatorDispatchChecks.lean` | **対象外として保持**。Ensemble 外の配送検査であり、本外形の例にしない。 |
| `Bridges/PiAgent.lean` | **分けて保持**。外部 Agent の観測から既存上部への部分射影。引渡し事実や実物適合の証明ではない。 |
| `Bridges/ReconnectExploration.lean` | **比較**。conductor 側の reconnect と上限の有限探索を、結果不明・進行を決めない新外形と照らす。 |
| `Bridges/ReconnectRecoveryChecks.lean` | **比較**。上記の限定入力列を保持。回復可能性や配送の一般保証とはしない。 |
| `Bridges/RecoveryProjection.lean` | **分けて保持**。旧回復操作の部分射影であり、席への引渡しの射影ではない。 |
| `Bridges/StoppedRecovery.lean` | **分けて保持**。既存の停止・回復経路。新外形は停止完了・復旧可能性を定めない。 |
| `Bridges/ThreadDialogue.md` | **対象外として保持**。Ensemble 外の対話・配送に関する説明であり、本外形の材料・共有対象にしない。 |
