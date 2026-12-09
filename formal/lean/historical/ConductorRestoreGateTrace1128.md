# #1128: 旧 restore / gate trace の宣言対応

## 対象と読み方

基準は `31dfadc8` の `formal/lean/Ensemble/ToBe/ConductorRestore.lean`（R）と `ConductorGateTrace.lean`（G）。HEAD は #1127 merge `8617d17e`。行番号は基準 revision のもの。各表はソースに明示された最上位の `abbrev` / `inductive` / `structure` / `def` / `theorem` を列挙する。構造体 field や deriving による自動生成宣言は数えない。定理のうち任意入力を対象とするものを「一般」、固定 seed / trace のものを「例」と表す。定義も固定例を組み立てるものは「例の定義」とした。

分類は **保持**（同じ対象・性質の純粋候補）、**限定・変更**（同名・類似名でも入力や対象が変わったもの）、**退役**（旧対象自体がなく、元の主張は現行にない）。「限定・変更」は旧 statement の同値や代替を意味しない。定義の補助的な再構成も対象変更として数える。

旧 source の確認：

```sh
git show 31dfadc8:formal/lean/Ensemble/ToBe/ConductorRestore.lean
git show 31dfadc8:formal/lean/Ensemble/ToBe/ConductorGateTrace.lean
```

## 共通根拠と現行の対象

- **P（純粋候補）**: `Ensemble/Bridges/ConductorRestoreCandidates.lean`。旧 key / count は明示入力の計算であり、正規 live ledger への適用ではない。純粋な count/key の式・定理は保持される。旧 `AttemptId` は共有 alias を参照する。
- **B（比較）**: `Ensemble/Bridges/ConductorRestoreComparison.lean`。旧 `State` ではなく caller の明示 canonical state と item view を受ける。before-start は正規入力を変更せず、観測・実行・保存成功を作らない。`noBatchHistoryCannotFlowRestartRecovery` は明示 `FlowComparison` の no-history 仮定からの Flow 局所否定であり、正規履歴の不在は導かない。
- **V（旧 result / trace）**: [inq-9 承認](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7538826109) と `Ensemble/ToBe/ConductorCoreStages1127.md` の「inq-9」。旧未分類 result / writer および依存する旧 trace は除去。正規 normal / inbox 入力は別境界。stutter、旧到達性、旧 gate / schedule の一般保証を正規の固定例で代替したとは扱わない。
- **G（旧 gate）**: 同段階記録の「inq10」。旧 gate event / reducer と任意 state の gate-only 等式は退役し、正規 `stepConductor` の inbox event を用いる。`Packages/core/src/conductor/transition-core/formal/GateTraceChecks.lean` は明示 accept / commit / select / preflight と入力された結果を使う有限例で、旧 trace の同値ではない。
- **K（旧 budget）**: 同段階記録の「inq11 / inq12」。正規 finite ledger を唯一の live owner とし、旧 key 補正の live 更新を退役。`restoreSelectedUnknownBeforeStartAgainPreservesLedgerView` は caller が与える正規 count と key の view の保持であり、旧 snapshot count に対する保守計上や再計上防止ではない。
- **R（仮想 restore）**: [inq14 承認](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7541937456) と `historical/RestoreInvariant1127.md`。未観測 start / unknown result / gate を作る旧 `restoreSelectedUnknown`、`RestoreRel` とその依存証明・witness は退役。正規 restore 成功や実開始を導かない。
- **H（旧 history / start）**: `historical/HistoryInvariant1127.md` と `Ensemble/ToBe/ConductorCore.md` の inq16。旧 `recordBatchStart` / `recordBatchResult`、旧 `nextAttempt` / `completed` / batch history 等と独立 writer を退役。正規 History は受理後の部分情報で、旧全履歴・freshness の保証ではない。
- **S（旧 arrival / selection）**: `Ensemble/ToBe/ConductorCoreStages1127.md` の inq13 と `historical/SelectionInvariant1127.md`。旧 arrival / 一段 schedule / selector、そこからの旧到達性を退役。人工 seed への限定も正規 accept / commit からの到達ではない。
- **L（最後の旧 reducer）**: `historical/LegacyReducerInvariant1127.md` と [#1127 引き渡し](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7545039835)。旧 `State` / `Event` / `step`、旧 run・旧 metadata はなく、正規 `ConductorState` / `stepConductor` が唯一の実行境界。全旧 trace、一般 Flow refinement は未代替。

同名の宣言であっても、対象の型や前提が変更された場合は保持に数えていない。restore の identity / count を実際に世代間で保存・復元すること、正規 restore と Flow の対応は **未接続**。上部の新しい約束はここでは作らない。

## R: 保持 — P（13件）

純粋な ledger / identity の構造・計算と5つの一般定理。下記は現行も同名で P にある。`chargeUnknownAttemptOnce` の証明対象は明示 ledger と key の計算であり、永続性や live の計上ではない。

| 行 | 種別 | 旧名 |
|---:|---|---|
| 22 | 型 | `SnapshotClass` |
| 35 | 型 | `UnknownAttemptKey` |
| 73 | 型 | `RetryBudgetLedger` |
| 81 | 定義 | `RetryBudgetLedger.KeysConsistent` |
| 90 | 定義 | `chargeUnknownAttemptOnce` |
| 112 | 一般 | `chargeUnknownAttemptOnce_idempotent` |
| 123 | 一般 | `chargeUnknownAttemptOnce_addsOne` |
| 131 | 一般 | `chargeUnknownAttemptOnce_containsKey` |
| 140 | 一般 | `chargeUnknownAttemptOnce_preservesOtherBatch` |
| 147 | 一般 | `chargeUnknownAttemptOnce_preservesKeysConsistent` |
| 179 | 型 | `RestoreStartObservation` |
| 185 | 型 | `UnknownStartIdentity` |
| 193 | 定義 | `UnknownStartIdentity.budgetKey` |

## R: 限定・変更 — B / K / L（16件）

下表は現行配置が明記されていない限り B の同名宣言。旧 snapshot の `core` と現行の明示入力は別物。旧 before-start は旧 lease / stopped を変更し key 補正を live count に適用したが、現行は正規入力をそのまま返す。したがって名前が同じ定理も、現行の入力と出力を対象に読む。

| 行 | 種別 | 旧名 | 相違・現行先 |
|---:|---|---|---|
| 44 | 型 | `DurableSnapshot` | `core` を canonical / items の明示入力へ変更 |
| 97 | 定義 | `selectedUnknownKey` | B の明示 snapshot の成分から作る |
| 102 | 定義 | `selectedUnknownBudgetInput` | B の明示 snapshot count / key から作る |
| 108 | 定義 | `restoreRetryBudgetLedger` | B の純粋候補。live ledger に適用しない（K） |
| 172 | 一般 | `selectedUnknownKeyStableAcrossSnapshotGeneration` | 同じ式の局所性質だが snapshot 型は変更 |
| 201 | 型 | `SelectedUnknownBeforeStartBridge` | 旧 core / 更新 budget ではなく明示 canonical / items と key view |
| 220 | 定義 | `restoreSelectedUnknownBeforeStart` | 旧 lease / stopped 更新と live 計上を行わない（K / L） |
| 253 | 定義 | `snapshotSelectedUnknownBeforeStartBridge` | 旧 stopped 更新なし。明示値を組み立てる |
| 267 | 定義 | `restoreSelectedUnknownBeforeStartAgain` | 変更された候補・snapshot の合成 |
| 275 | 一般 | `restoreSelectedUnknownBeforeStartPreservesItem` | 旧 core items でなく明示比較 items の保持 |
| 298 | 一般 | `restoreSelectedUnknownBeforeStartKeepsObservationAbsent` | 同じ分類・観測欄の式だが候補の対象は変更 |
| 309 | 一般 | `restoreSelectedUnknownBeforeStartPreservesIdentity` | 明示 snapshot からの tuple 構成のみ |
| 347 | 一般 | `selectedUnknownBeforeStartCannotFlowRestartRecovery` | B の `noBatchHistoryCannotFlowRestartRecovery` は別の明示 comparison と no-history 仮定を受ける |
| 686 | 定義 | `recoverySelection` | P の `recoverySelectionCandidate` は caller の明示 IDs / batch / attempt から作る候補。受理ではない |
| 950 | 一般 | `selectedUnknownBeforeStartKeyStableAcrossRecrash` | B の明示 candidate を再 snapshot する計算。永続化は前提外 |
| 958 | 一般 | `restoreSelectedUnknownBeforeStartAgainPreservesBudget` | B の `restoreSelectedUnknownBeforeStartAgainPreservesLedgerView` は補正・再計上防止を示さず、既存 view の保持のみ（K） |

## R: 退役 — V / K / R / H / S / L（42件）

| 行 | 種別 | 旧名 | 共通根拠 |
|---:|---|---|---|
| 19 | 型 | `CoreState` | L |
| 62 | 型 | `RestoredGeneration` | R |
| 285 | 一般 | `restoreSelectedUnknownBeforeStartPreservesBatchLedger` | H: 旧 batchHistory / sendResults / lastAttempt の保持 |
| 323 | 一般 | `restoreSelectedUnknownBeforeStartPreservesBudgetKeysConsistent` | K: 旧 live count / key 整合 |
| 334 | 一般 | `restoreSelectedUnknownBeforeStartMarksBudgetKey` | K: 旧 key の追加 |
| 379 | 定義 | `restoreSelectedUnknown` | R |
| 412 | 一般 | `restoreSelectedUnknownUsesBatchBudget` | K / R |
| 420 | 一般 | `restoreSelectedUnknownOperatorResendKeepsRetryGate` | R |
| 448 | 一般 | `restoreSelectedUnknownPreservesOtherBatchBudget` | K / R |
| 456 | 一般 | `recordBatchStartPreservesNextAttempt` | H |
| 494 | 一般 | `recordBatchResultPreservesNextAttempt` | H |
| 503 | 一般 | `recordBatchResultUnknownPreservesCompleted` | H |
| 512 | 一般 | `recordBatchStartPreservesCompleted` | H |
| 550 | 一般 | `restoreSelectedUnknownPreservesNextAttempt` | R / H |
| 568 | 一般 | `restoreSelectedUnknownPreservesCompleted` | R / H |
| 585 | 型 | `RestoreRel` | R |
| 623 | 一般 | `restoreRelDoesNotAssumeOldProviderStopped` | R |
| 631 | 一般 | `restoreRelResetsGenerationLease` | R |
| 640 | 一般 | `restoreRelPreservesAttemptOrigin` | R |
| 647 | 一般 | `restoreRelUsesOncePerAttemptBudget` | K / R |
| 661 | 一般 | `restoreRelPreservesBatchAndUnknownAttempt` | R: 仮想開始と unknown record |
| 692 | 一般 | `restoredUnknownRecoveryContinueClearsAttention` | R / L |
| 703 | 一般 | `restoreRelPreservesEveryBatchMember` | R: 旧 item を仮想 dispatched にする |
| 737 | 一般 | `restoreRelRecoverySelectionEligible` | R / S |
| 817 | 一般 | `restoreRelConditionalRecoveryPathExists` | R / S |
| 904 | 一般 | `restoreRelMembersAreNotPending` | R: 旧仮想 dispatched の Flow 射影 |
| 920 | 一般 | `staleSendResultAfterRestoreIsStutter` | V / R |
| 930 | 例の定義 | `stoppedSelectionWitness` | S / R |
| 934 | 例の定義 | `selectedUnknownWitness` | S / R |
| 1005 | 例の定義 | `selectedUnknownWitnessKey` | S / R |
| 1009 | 例の定義 | `selectedUnknownWitnessWithBudgetOne` | K / R |
| 1018 | 例の定義 | `restoredSelectedUnknownWitnessWithBudgetOne` | K / R |
| 1025 | 例 | `restoreSelectedUnknownDoesNotDoubleChargeMarkedAttempt` | K / R |
| 1038 | 例 | `restoreSelectedUnknownChargesOnlyItsBatch` | K / R |
| 1068 | 例の定義 | `restoredWitness` | R |
| 1072 | 例 | `selectedShutdownHasNonemptyRestoreRel` | S / R |
| 1180 | 例の定義 | `selectedUnknownBeforeStartBridgeWitness` | S / R |
| 1187 | 例 | `selectedUnknownBeforeStartBridgeNonempty` | S / R: 人工 seed に限定して改名後、依存 witness と退役 |
| 1238 | 例の定義 | `witnessAfterRecoveryContinue` | S / R |
| 1242 | 例の定義 | `witnessRecoverySelection` | S / R |
| 1246 | 例の定義 | `witnessAfterRecoverySchedule` | S / R |
| 1251 | 例 | `selectedShutdownRestoreAndRecoveryTrace` | S / R: 人工 seed に限定して改名後、旧 path と退役 |

### 歴史記録の「現行」4定理

`RestoreInvariant1127.md` の表にある「現行」の4定理は、inq14 当時の旧 helper に関する記述であり、HEAD の現行ではない。4件とも旧 state / writer を対象とする。result の2件は `24c3fbed` で旧 result writer とともに削除され、start の2件は `d40ecf1a` で旧 start writer とともに削除された。start の2件は H の個別表にあり、result の2件も同じ H の旧 result writer 退役に含まれる。正規 result が `nextAttempt` / `completed` を保つという別の性質に読み替えない。基準 source の statement と proof は R 456–549 行で確認できる。最終状態と整合するよう、同文書の表現を修正する必要がある。

## G: 退役 — V / G / S / L（63件）

旧 GateTrace の固定例は旧 result / schedule / gate / CoreRun の実行を前提とする。現行の G の固定例は別の入力・受理条件を使う。個々の旧名に正規の同等な定理があるとは数えない。一般定理は最初の2件と `reducerRunTraceIsCoreRun`、`reducerRunState` / `reducerRunTrace` / `reducerTraceEntry` は任意入力を受ける run の補助定義。それ以外は特定 state / trace に関する例またはその構築である。

| 行 | 種別 | 旧名 | 共通根拠 |
|---:|---|---|---|
| 15 | 一般 | `inboxGateStepUsesMainReducer` | G |
| 19 | 例の定義 | `budgetTraceInitial` | V |
| 37 | 例の定義 | `recoverySelectionA` | V / S |
| 41 | 例の定義 | `normalSelectionB` | V / S |
| 45 | 例の定義 | `afterRecoveryUnknown` | V |
| 52 | 例の定義 | `afterRecoveryConfirmation` | V |
| 56 | 例の定義 | `operatorResendSelectionA` | V / S |
| 60 | 例の定義 | `afterOperatorResendCompleted` | V |
| 67 | 一般 | `inboxGateStepPreservesCorePayload` | G |
| 101 | 例 | `thresholdUnknownTraceA2B0` | V |
| 120 | 例 | `thresholdConfirmationKeepsSharedGate` | V |
| 134 | 例 | `belowThresholdUnknownIsOnlyLifecycleAttention` | V |
| 153 | 例 | `afterRecoveryUnknownCarriesAttentionAttempt` | V |
| 164 | 例 | `staleRecoveryConfirmationKeepsCurrentAttention` | V |
| 173 | 例 | `matchingRecoveryConfirmationKeepsSharedGate` | V |
| 189 | 例 | `recoveryConfirmationIsCorrelatedInCoreRun` | V / L |
| 226 | 例の定義 | `reachableInitialSelection` | V / S |
| 230 | 例の定義 | `reachableRecoverySelection0` | V / S |
| 234 | 例の定義 | `reachableRecoverySelection1` | V / S |
| 238 | 例の定義 | `reachableOperatorResendSelection` | V / S |
| 242 | 例の定義 | `reachableAfterArrival` | V / S |
| 246 | 例の定義 | `reachableAfterInitialSchedule` | V / S |
| 250 | 例の定義 | `reachableAfterInitialStart` | V / H |
| 254 | 例の定義 | `reachableAfterUnknown0` | V |
| 258 | 例の定義 | `reachableAfterConfirm0` | V / L |
| 262 | 例の定義 | `reachableAfterRecoverySchedule0` | V / S |
| 266 | 例の定義 | `reachableAfterRecoveryStart1` | V / H |
| 270 | 例の定義 | `reachableAfterUnknown1` | V |
| 274 | 例の定義 | `reachableAfterConfirm1` | V / L |
| 278 | 例の定義 | `reachableAfterRecoverySchedule1` | V / S |
| 282 | 例の定義 | `reachableAfterRecoveryStart2` | V / H |
| 286 | 例の定義 | `reachableAfterThirdUnknown` | V |
| 290 | 定義 | `reducerTraceEntry` | L |
| 295 | 定義 | `reducerRunState` | L |
| 300 | 定義 | `reducerRunTrace` | L |
| 306 | 一般 | `reducerRunTraceIsCoreRun` | L |
| 317 | 例の定義 | `reachableRetryExhaustedTrace` | V / S |
| 334 | 例の定義 | `reachableAfterStaleConfirmation` | V / L |
| 338 | 例の定義 | `reachableAfterMatchingConfirmation` | V / L |
| 342 | 例の定義 | `reachableAfterResendSchedule` | V / S |
| 347 | 例の定義 | `reachableAfterResendStart` | V / H |
| 351 | 例の定義 | `reachableAfterResendCompleted` | V |
| 355 | 例の定義 | `reachableAfterOtherSizeGate` | V / G |
| 360 | 例の定義 | `reachableAfterOtherArrival` | V / S |
| 364 | 例の定義 | `reachableAfterAckCommit` | V / G |
| 369 | 例の定義 | `reachableAfterBlockedB` | V / S |
| 373 | 例 | `reachableStaleConfirmationIsNoop` | V |
| 384 | 例 | `reachableMatchingConfirmationKeepsRetryGate` | V |
| 399 | 例 | `retryExhaustedConfirmationTraceIsReachable` | V |
| 478 | 例の定義 | `reachableConfirmationGateTrace` | V / G |
| 492 | 例 | `reachableAckCommitReleasesOnlyOwnedGates` | V / G |
| 569 | 例 | `operatorResendThenAckPending` | V / G |
| 591 | 例 | `ackCommitReleasesSharedGateForB` | V / G |
| 608 | 例 | `ackCommitThenSchedulesB` | V / S |
| 628 | 例 | `ackRetryThenCommittedRelease` | V / G |
| 651 | 例 | `ackCommitThenSchedulesBIsMainCoreRun` | V / L |
| 677 | 例の定義 | `afterSizeGateCommittedDiscard` | V / G |
| 690 | 例 | `anotherGateBlocksResendUntilCommittedDiscard` | V / G |
| 723 | 例の定義 | `reachableBeforeDiscardGateResolution` | V / G |
| 732 | 例の定義 | `reachableAfterDiscardRequested` | V / G |
| 737 | 例の定義 | `reachableAfterDiscardCommitted` | V / G |
| 742 | 例の定義 | `reachableDiscardCommitTrace` | V / G |
| 758 | 例 | `reachableDiscardCommitReleasesOnlyOwnedGate` | V / G / L |

## 調査の限界

この表は旧 Lean の宣言・statement と #1127 の承認済み退役方針・現行ソースの静的照合であり、旧と正規の一般同値、runtime 到達、実 durable 保存や provider 停止を証明しない。実際の世代間復元は未接続。`RestoreInvariant1127.md` の「現行」表現は別途追随が必要で、この表はそれ自体を修正しない。
