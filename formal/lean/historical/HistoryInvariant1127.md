# inq16 の旧 history / start 依存宣言の退役

正規受理から部分 history を記録し、旧 `sendStarted`、`recordBatchStart` / `recordDispatchCause` / `markDispatched` と旧 State の `batchHistory` / `lastAttempt` / `lastDispatchCause` / `completed` を削除した。旧 status / kind、source、global freshness は正規情報から作れない。旧独立 writer の結果を新 owner と二重更新しない。この段階では旧 item discard と reconnect allocator は別責務として残ったが、後続でそれらと人工 metadata の reconnect result も退役した。最終的な旧 event / mutable owner は 0（[最終旧名表](LegacyReducerInvariant1127.md)）。

以下は `24c3fbed` の監査対象から history 段階で退役した 47 宣言。旧 statement と仮定は当該 revision の `formal/lean/Ensemble/ToBe/ConductorCore.lean`、`ConductorRestore.lean`、`ConductorAvailabilityChecks.lean` を正とし、追記列は当時の喪失・未代替範囲を簡約する。当時の旧一段保存も後続で退役しており、これを現行定理とは読まない。定理名の公理集合不変と文面不変は別。

| 旧宣言 | 退役理由・未代替 |
|---|---|
| `Ensemble.ToBe.ConductorCore.dispatchTagsContainSelectedMember` | 人工旧 lease / member / source / freshness の下で旧 start を Flow transition / observation に対応。旧実行入口を退役し一般対応は未代替。 |
| `Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesItems` | 旧 cause writer に対する field 保存。writer は削除し、正規 origin は入力済み値だけを記録する。 |
| `Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesLastAttempt` | 旧 cause writer に対する field 保存。writer は削除し、正規 origin は入力済み値だけを記録する。 |
| `Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesCompleted` | 旧 cause writer に対する field 保存。writer は削除し、正規 origin は入力済み値だけを記録する。 |
| `Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesNextAttempt` | 旧 cause writer に対する field 保存。writer は削除し、正規 origin は入力済み値だけを記録する。 |
| `Ensemble.ToBe.ConductorCore.markDispatchedPreservesUnlisted` | 旧 item status / lastAttempt writer の局所性。writer は削除し、正規 item kind / status は推測しない。 |
| `Ensemble.ToBe.ConductorCore.markDispatchedChangedIsListed` | 旧 item status / lastAttempt writer の局所性。writer は削除し、正規 item kind / status は推測しない。 |
| `Ensemble.ToBe.ConductorCore.markDispatchedPreservesUnlistedLastAttempt` | 旧 item status / lastAttempt writer の局所性。writer は削除し、正規 item kind / status は推測しない。 |
| `Ensemble.ToBe.ConductorCore.markDispatched_lastAttempt_eq` | 旧 item status / lastAttempt writer の局所性。writer は削除し、正規 item kind / status は推測しない。 |
| `Ensemble.ToBe.ConductorCore.markDispatched_preserves_completed` | 旧 item status / lastAttempt writer の局所性。writer は削除し、正規 item kind / status は推測しない。 |
| `Ensemble.ToBe.ConductorCore.markDispatched_preserves_nextAttempt` | 旧 item status / lastAttempt writer の局所性。writer は削除し、正規 item kind / status は推測しない。 |
| `Ensemble.ToBe.ConductorCore.markDispatchedMarksListed` | 旧 item status / lastAttempt writer の局所性。writer は削除し、正規 item kind / status は推測しない。 |
| `Ensemble.ToBe.ConductorCore.projectSendStartedBatchObservations` | 人工旧 lease / member / source / freshness の下で旧 start を Flow transition / observation に対応。旧実行入口を退役し一般対応は未代替。 |
| `Ensemble.ToBe.ConductorCore.matchingSendStartedCarriesSelectionTags` | 人工旧 lease / member / source / freshness の下で旧 start を Flow transition / observation に対応。旧実行入口を退役し一般対応は未代替。 |
| `Ensemble.ToBe.ConductorCore.scheduledBatchSendStartedCorresponds` | 人工旧 lease / member / source / freshness の下で旧 start を Flow transition / observation に対応。旧実行入口を退役し一般対応は未代替。 |
| `Ensemble.ToBe.ConductorCore.recoveryBatchSendStartedCorresponds` | 人工旧 lease / member / source / freshness の下で旧 start を Flow transition / observation に対応。旧実行入口を退役し一般対応は未代替。 |
| `Ensemble.ToBe.ConductorCore.operatorResendBatchSendStartedCorresponds` | 人工旧 lease / member / source / freshness の下で旧 start を Flow transition / observation に対応。旧実行入口を退役し一般対応は未代替。 |
| `Ensemble.ToBe.ConductorCore.mixedBatchRecoveryCarriesFlowTransition` | 人工旧 lease / member / source / freshness の下で旧 start を Flow transition / observation に対応。旧実行入口を退役し一般対応は未代替。 |
| `Ensemble.ToBe.ConductorCore.coreExecutionPrefixHasNoEarlierMatchingStart` | 旧 matching start が存在する前提の有限区間性質。新しい selected item の旧一段保存は別途証明、正規 trace 対応ではない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchAttemptInvariant_ofAttemptViewEq` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.attemptLedgerBelow_mono` | 旧未開始 lease と旧 history / writer に依存。正規受理からの移行は未証明。 |
| `Ensemble.ToBe.ConductorCore.attemptLedgerBelow_recordBatchStart` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.recordBatchStart_preserves_historyUnique` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchHistoryInvariant_ofHistoryEq` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchHistoryInvariant_preserved` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchAttemptInvariant_preserved` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchAttemptInvariant_alongRun` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchHistoryInvariant_alongRun` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.initialState_coreBatchAttemptInvariant` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.initialState_coreBatchHistoryInvariant` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.activeSendLeaseAttemptFresh` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.coreAttemptView_preservedBeforeSendStarted` | 旧 matching start が存在する前提の有限区間性質。新しい selected item の旧一段保存は別途証明、正規 trace 対応ではない。 |
| `Ensemble.ToBe.ConductorCore.selectedItemPreservedBeforeSendStarted` | 旧 matching start が存在する前提の有限区間性質。新しい selected item の旧一段保存は別途証明、正規 trace 対応ではない。 |
| `Ensemble.ToBe.ConductorCore.unstartedLeasePrefixPreservesSelectedItemAndAttemptView` | 旧 matching start が存在する前提の有限区間性質。新しい selected item の旧一段保存は別途証明、正規 trace 対応ではない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchAttemptInvariant_preservedBeforeSendStarted` | 旧 matching start が存在する前提の有限区間性質。新しい selected item の旧一段保存は別途証明、正規 trace 対応ではない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchAttemptInvariant_alongUnstartedPrefix` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchAttemptInvariant_reachable` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.coreBatchHistoryInvariant_reachable` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorCore.unstartedLeaseNoSelectedDispatchOrDiscard_observations` | 旧 matching start が存在する前提の有限区間性質。新しい selected item の旧一段保存は別途証明、正規 trace 対応ではない。 |
| `Ensemble.ToBe.ConductorCore.unstartedLeasePrefixHasNoSelectedDispatchOrDiscard` | 旧 matching start が存在する前提の有限区間性質。新しい selected item の旧一段保存は別途証明、正規 trace 対応ではない。 |
| `Ensemble.ToBe.ConductorCore.matchingSendStartedAfterShutdown` | 旧 shutdown 後の人工 lease に対する旧 matching start。start 入口と退役し、当時の旧 lease 保存定理も後続 inq17 で退役した。 |
| `Ensemble.ToBe.ConductorRestore.restoreSelectedUnknownBeforeStartPreservesBatchLedger` | before-start の旧 snapshot 欄保持。旧欄を削除、Flow 比較値は別途明示する。 |
| `Ensemble.ToBe.ConductorRestore.recordBatchStartPreservesNextAttempt` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorRestore.recordBatchStartPreservesCompleted` | 旧 state 履歴・nextAttempt に関する bound / uniqueness / reachability。履歴欄と旧 start writer を削除し、正規 caller ID の freshness は主張しない。 |
| `Ensemble.ToBe.ConductorAvailabilityChecks.markDispatchedPreservesCanonical` | 旧 item status / lastAttempt writer の局所性。writer は削除し、正規 item kind / status は推測しない。 |
| `Ensemble.ToBe.ConductorAvailabilityChecks.recordDispatchCausePreservesCanonical` | 旧 cause writer に対する field 保存。writer は削除し、正規 origin は入力済み値だけを記録する。 |
| `Ensemble.ToBe.ConductorAvailabilityChecks.recordBatchStartPreservesCanonical` | 削除した旧 writer が正規 state を保つ性質。旧 writer 自体がない。 |

保持した別性質: `Ensemble.Shared.BatchLedger.recordBatchResult_preserves_attempt_ids` / `recordBatchResult_preserves_unique_attempt_ids`、`membersFromKnownKinds_ids`、明示 record に対する source eligibility と item kind を入力する純粋性質。当時の `selectedItemPreservedUnderLegacyLease` と `shutdownPreservesExistingLease` は後続の旧 discard / shutdown 入口退役時にそれぞれ除去した。正規 trace や停止後の実開始の保証ではない。

## 旧 result writer 退役時の追加宣言

以下の 3 名は上記 47 宣言より前の `f20c31ea` → `24c3fbed` の区間で旧 `recordBatchResult` state writer とともに退役したため、上記 47 件には含めない。旧 statement は `f20c31ea` を正とする。

| 旧宣言 | 前提・結論と退役理由 |
|---|---|
| `Ensemble.ToBe.ConductorAvailabilityChecks.recordBatchResultPreservesCanonical` | 旧 state の任意 batch / attempt / result に対し旧 writer が `canonical` 全体を保持する等式。旧 writer の削除とともに退役。正規 result が正規 state を保持する一般保証ではない。 |
| `Ensemble.ToBe.ConductorCore.attemptLedgerBelow_recordBatchResult` | 旧 `AttemptLedgerBelow s bound` と `attempt < bound` を前提に旧 result writer 後も bound を保持。旧 state 欄と writer を除去したため退役し、正規 caller ID の global freshness は導かない。 |
| `Ensemble.ToBe.ConductorCore.recordBatchResult_preserves_historyUnique` | 旧 `batchHistory` の attempt ID 一意性を前提に旧 writer 後も同じ一意性を保持。旧 writer の退役により削除。明示 `BatchRecord` に対する Shared の `recordBatchResult_preserves_unique_attempt_ids` は局所純粋定理として残るが、正規全履歴の uniqueness ではない。 |

これらの旧証明は `git archive f20c31ea formal/lean | tar -x -C <temp>`、`<temp>/formal/lean` で `lake build --wfail` と `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean` を実行して再現できる。

隔離再現: repository root から `git archive 24c3fbed formal/lean | tar -x -C <temp>`、`<temp>/formal/lean` で `lake build --wfail` と `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean`。これは旧 Lean 定理の再現であり runtime 到達性や一般 TS / Lean 同値ではない。
