# #1127 旧 schedule / selector の退役記録

退役直前は `156277f7`。旧 `Event.schedule` は一般 `Selection` 一つから独立 guard `selectionEligible` を通し、`nextAttempt` を採番、旧 send metadata / marker を更新して `scheduled` 観測と `startSend` action を一段で返した。inq3 / 15 で採用した正規 held selection・inbox select → 外部 preflight → start はこの旧一段ではなく、旧入力から phase・member の属性・source・attempt・成功を補う変換は定義できない。旧入口と `itemEligible` / `selectionItemEligible` / `batchRecoverySelectionEligible` / `selectionEligible` / `stopGatesPermitSelection` を現行から除去し、stutter adapter も第二 selector も置かない。

## 退役した定理と保持する範囲

正確な前提・結論・証明は下記 revision の `formal/lean/Ensemble/ToBe/ConductorCore.lean` と公理監査を正とする。履歴の旧 `State` / `step` は現在の import や第二の実行モデルにしていない。

| 旧定義・定理 | 元の主張／退役後 |
|---|---|
| `selectionEligible_scheduled_batchUnused`, `selectionEligible_scheduled_shape`, `singletonSelectionProjectsEligible`, `selectionMemberProjectsEligible` | 旧 guard が true なら slot 未使用、非空・重複なし、旧 pending と hold 条件、Flow 側 eligible を導いた。旧 guard が存在しないため退役。正規 `InboxBudget.selectEligible` と `Hold.selectAllHeld` はそれぞれ異なる入力・領域の正規判定であり、Flow 射影定理の代替ではない。`batchMembers_map_ids_of_present` / `selectionMembers_map_ids_of_present` は明示 item lookup から順序付き ID を保つ局所性質として保持。旧 state 非依存の `membersFromKnownKinds` / `membersFromKnownKinds_ids` は明示 kind の純粋候補・順序保持であり、未知属性や実行受理を補わない。 |
| `selectionEligible_recoveryBatchFacts`, `mixedBatchRecoverySelectionIsEligible`, `mixedBatchRecoveryScheduleStoresLease` | 旧 guard が存在する source / record / ordered members / member status を要求し、人工 mixed state で受理・lease を得た。独立受理を伴うため退役。`Ensemble.Shared.BatchLedger.sourceEligible` と source 分類の局所定理、`recoveryBatchSendStartedCorresponds` / `operatorResendBatchSendStartedCorresponds` は実在 source・record・membership・kind/status・freshness・未開始 lease を明示的に仮定して保持する。これらは正規受理やこれらの入力の実在性を導かない。 |
| `coreBatchAttemptInvariant_afterSchedule`, `reachableActiveSendLeaseAttemptFresh` | 旧 schedule による allocator 次番号の予約後の invariant と、初期到達可能な旧 lease の freshness。schedule を除くと初期 state から旧 send lease を生成できないので後者も空虚な現行保証として残さない。`CoreBatchAttemptInvariant`、任意の明示 invariant と lease からの `activeSendLeaseAttemptFresh`、`attemptLedgerBelow_recordBatchStart` / `recordBatchStart_preserves_historyUnique` と有限 run の invariant 保存は保持。正規 caller ID の freshness は未保証。 |
| `scheduledBatchMembersRetainedAcrossPrefix`, `scheduledBatchPremisesAtUnstartedLeaseEnd`, `reachableScheduledBatchSendStartedCorresponds`, `reachableRecoveryBatchSendStartedCorresponds`, `reachableOperatorResendBatchSendStartedCorresponds` | 旧 schedule を起点に未開始 prefix で member / ledger を保ち、初回・recovery・resend の開始を対応付けた。旧入口・source を guard から得る証拠が消えるため退役。任意の明示 lease の `unstartedLeasePrefixPreservesSelectedItemAndAttemptView` と上記の各 `...BatchSendStartedCorresponds` は条件付き局所証明として残す。正規 phase / source / freshness からそれらの前提を一般に導けない。 |
| `CompletedSingletonDispatchInterval`, `CompletedBatchDispatchInterval`, `completedSingletonDispatchCorresponds`, `completedBatchDispatchCorresponds`, `projectedCompletedSingletonDispatch`, `projectedCompletedSingletonDispatchSatisfiesFlowProperty`, `scheduleDoesNotDispatch`, `scheduleRejectedWhileStopped` | 旧二段 interval、対応と旧停止拒否。入口自体の退役により現行型では述べられず退役。正規 preflight・start の実入力／明示外部結果による個別チェックはそれらの一般 Flow 対応ではない。shutdown mode の意味を変更していない。 |
| `CoreSelectsScheduledMember`, `CoreScheduledSelectionEnabled`, `CoreSelectionEnabledUntilSelected`, `CoreSelectionWeaklyFair`, `conditionalCoreEventualDispatch`, `noScheduledSelectionAfterProbeSelection`, `selectedThenInfiniteTickRun_selectionWeaklyFair` | 旧 selection 弱公平性と開始応答を仮定した単回 dispatch。旧選択 event がなくなり定義・結論を正規側へ移せないので退役。`CoreSendStartedEventuallyResponds` と人工 lease からの tick 無限 suffix は残るが、正規公平性・runtime 到達は示さない。 |
| `recoveryPossibleProbeAfterSelectionReachableFromSeed`, `recoveryPossibleProbeStoppedStateReachableFromSeed` | 人工 pending seed から旧 schedule / shutdown で probe 到達。旧 schedule の消滅で退役。`recoveryPossibleProbeAfterSelection` は人工 lease を直接指定し、固定 state の事実・回復不能の局所性質だけ残す。正規 accept / select / start から到達すると主張しない。 |

`activeSendLeasePreserved`、ledger invariant、pending の有限保持等の残存 event を量化する定理は、旧 schedule constructor の case を除去して証明を修正した。旧 event の削除は、それらを正規全 trace に一般化したことではない。旧 item・lease・batch history はまだ mutable owner として残る。

## 旧証明の隔離再現

```sh
tmp=$(mktemp -d)
git archive 156277f7 formal/lean | tar -x -C "$tmp"
(cd "$tmp/formal/lean" && lake build --wfail && \
  lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean)
```
