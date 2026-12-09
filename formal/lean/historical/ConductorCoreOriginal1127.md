# 旧 ConductorCore 6,119 行版の定理索引 (#1127)

対象は 5abc693d の formal/lean/Ensemble/ToBe/ConductorCore.lean、元の 132 個の theorem 宣言。行番号はその revision の位置。旧 statement / 前提は git archive 5abc693d formal/lean を隔離展開して確認する。旧証明を現行へ import しない。

[#1124 の 32 区画調査](https://github.com/otolab/agents-ensemble/issues/1124#issuecomment-7524473757) は、下部候補10区画・述語置換6区画・ledger更新・中間9区画・反例と無限実行に区分した。下部の実行は正規 Send / InboxBudget / History、Flow 比較は Bridges/ConductorComparison と ConductorRestoreComparison、旧遷移依存の反例 / 無限 run は旧入力とともに退役し、Flow state の純粋局所性質のみ中間に残る。32 区画の独立した詳細区切り一覧は元調査にはなく、下表では元の全 theorem を行番号つきで追う。

「同名現行」は移動先と同名の存在を示すだけで statement の同一性ではない。旧 state などが消えて限定されたものもある。「退役等の記録」は旧名を含む段階記録または旧名表への索引で、限定・退役理由と部分代替をリンク先で確認する。段階別記録には後続の退役前の表現がある。下表には候補生成や structure / def は数えない。

| 元行 | 旧 theorem | 同名現行 / 退役等の記録 |
|---:|---|---|
| 260 | `projectValidReconnectResult` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 268 | `projectStaleReconnectResult` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 286 | `projectedReconnectSuccessHasExplicitLease` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 429 | `staleRecoveryConfirmationIsNoop` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 438 | `omittedRecoveryConfirmationClearsAttention` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 447 | `matchingRecoveryConfirmationClearsAttention` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 456 | `recoveryConfirmationWithoutAttentionIsNoop` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 463 | `recoveryConfirmationDuringActiveLeaseIsNoop` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 470 | `stepRecoveryConfirmPreservesCoreAttemptView` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 490 | `stepRecoveryConfirmPreservesItemsAndHasNoEffects` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 507 | `stepInboxGatePreservesCoreAttemptView` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 540 | `stepInboxGatePreservesItems` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 639 | `automaticSelectionRejectedAtBudgetThreshold` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 664 | `recordAutomaticBudgetUnit_incrementsSelectedBatch` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 678 | `recordAutomaticBudgetUnit_preservesOtherBatch` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 693 | `recordAutomaticBudgetUnitPreservesNextAttempt` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 723 | `dispatchTagsContainSelectedMember` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 735 | `observationConsistentForbidsLegacyWorkerRecoveryDispatch` | 同名現行: [ConductorComparison.lean](../Ensemble/Bridges/ConductorComparison.lean) |
| 783 | `updateItemStatus_at` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 790 | `updateItemStatus_away` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 834 | `recordDispatchCausePreservesItems` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 844 | `recordDispatchCausePreservesLastAttempt` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 854 | `recordDispatchCausePreservesCompleted` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 864 | `recordDispatchCausePreservesNextAttempt` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 915 | `markDispatchedPreservesUnlisted` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 929 | `markDispatchedChangedIsListed` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 939 | `markDispatchedPreservesUnlistedLastAttempt` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 953 | `markDispatched_lastAttempt_eq` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 972 | `markDispatched_preserves_completed` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 982 | `markDispatched_preserves_nextAttempt` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 992 | `markDispatchedMarksListed` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 1070 | `observations_observationMap` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 1088 | `projectObservations_append` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 1094 | `projectFlowObservationMap` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 1104 | `projectDispatchedObservationMap` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 1116 | `projectSendStartedBatchObservations` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 1271 | `matchingSendStartedCarriesSelectionTags` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 1293 | `scheduledBatchSendStartedCorresponds` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 1388 | `recoveryBatchSendStartedCorresponds` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 1489 | `operatorResendBatchSendStartedCorresponds` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 1593 | `batchSendResultCorresponds` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 1673 | `mixedBatchRecoverySelectionIsEligible` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 1678 | `mixedBatchRecoveryScheduleStoresLease` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 1698 | `mixedBatchRecoveryCarriesFlowTransition` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 1834 | `activeSendLeasePreservedOrReleased` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 1924 | `activeSendLeasePreservedWhenNoResult` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 1936 | `staleReconnectResultIsStutter` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 1954 | `validReconnectSuccessSettles` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 1963 | `explicitReconnectSuccessCorresponds` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 1976 | `automaticReconnectCallbackPreservesOtherCoreState` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 1994 | `automaticReconnectCallbackIsLocal` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 2014 | `transitionOfReducerStep` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 2066 | `projectedReconnectSuccessRestoresAvailability` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 2080 | `projectedReconnectTransitionRestoresAvailability` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 2100 | `coreRun_append` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 2141 | `coreExecutionPrefixIsRun` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 2158 | `coreExecutionPrefixHasNoEarlierMatchingStart` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 2273 | `selectionEligible_scheduled_batchUnused` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 2286 | `selectionEligible_scheduled_shape` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 2314 | `coreBatchAttemptInvariant_ofAttemptViewEq` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 2326 | `attemptLedgerBelow_mono` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 2341 | `attemptLedgerBelow_recordBatchStart` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 2524 | `attemptLedgerBelow_recordBatchResult` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 2581 | `recordBatchStart_preserves_historyUnique` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 2636 | `recordBatchResult_preserves_historyUnique` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 2653 | `coreBatchHistoryInvariant_ofHistoryEq` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 2662 | `coreBatchHistoryInvariant_preserved` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 2882 | `coreBatchAttemptInvariant_preserved` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3154 | `coreBatchAttemptInvariant_alongRun` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3167 | `coreBatchHistoryInvariant_alongRun` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3183 | `initialState_coreBatchAttemptInvariant` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3188 | `initialState_coreBatchHistoryInvariant` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3198 | `coreBatchAttemptInvariant_afterSchedule` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 3227 | `activeSendLeaseAttemptFresh` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 3262 | `coreAttemptView_preservedBeforeSendStarted` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 3319 | `selectedItemPreservedBeforeSendStarted` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3378 | `unstartedLeasePrefixPreservesSelectedItemAndAttemptView` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 3418 | `coreBatchAttemptInvariant_preservedBeforeSendStarted` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3438 | `coreBatchAttemptInvariant_alongUnstartedPrefix` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3464 | `mixedBatchRecoveryTrace` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 3595 | `activeSendLeasePreservedAlongRun` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 3625 | `coreReachable_alongRun` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md) |
| 3636 | `coreBatchAttemptInvariant_reachable` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3645 | `coreBatchHistoryInvariant_reachable` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3654 | `reachableActiveSendLeaseAttemptFresh` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 3665 | `batchSourceEligible_restartRecovery_unknown` | 同名現行: [ConductorComparison.lean](../Ensemble/Bridges/ConductorComparison.lean) / 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 3711 | `batchSourceEligible_operatorResend_sourceAllowed` | 同名現行: [ConductorComparison.lean](../Ensemble/Bridges/ConductorComparison.lean), [BatchLedger.lean](../Ensemble/Shared/BatchLedger.lean) / 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 3773 | `selectionEligible_recoveryBatchFacts` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 3896 | `unstartedLeaseNoSelectedDispatchOrDiscard_observations` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 3975 | `unstartedLeasePrefixHasNoSelectedDispatchOrDiscard` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md) |
| 4037 | `discardPreservesOtherLookup` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 4071 | `pendingChangeHasObservation` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 4310 | `pendingPreservedByTransition` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 4345 | `coreObservedCons` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 4356 | `pendingPreservedAlongRun` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4396 | `acceptedObservationLeavesPending` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4607 | `pending_iff_projected` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 4642 | `acceptedEventRetained` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4650 | `noEventLoss` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4688 | `scheduleDoesNotDispatch` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4698 | `singletonSelectionProjectsEligible` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4748 | `selectionMemberProjectsEligible` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4791 | `activeCoreLeaseExcludesFlowEligibility` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4808 | `scheduledBatchMembersRetainedAcrossPrefix` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4839 | `batchMembers_map_ids_of_present` | 同名現行: [ConductorComparison.lean](../Ensemble/Bridges/ConductorComparison.lean) / 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md), [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 4859 | `selectionMembers_map_ids_of_present` | 同名現行: [ConductorComparison.lean](../Ensemble/Bridges/ConductorComparison.lean) / 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 4870 | `scheduledBatchPremisesAtUnstartedLeaseEnd` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 4959 | `reachableScheduledBatchSendStartedCorresponds` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5051 | `conditionalCoreEventualDispatch` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5191 | `reachableRecoveryBatchSendStartedCorresponds` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5340 | `reachableOperatorResendBatchSendStartedCorresponds` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5489 | `completedBatchDispatchCorresponds` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5570 | `completedSingletonDispatchCorresponds` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 5612 | `projectedCompletedSingletonDispatchSatisfiesFlowProperty` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 5631 | `releaseIndependent` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5681 | `recoveryPossibleProbeStoppedStateReachable` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5720 | `recoveryPossibleProbeStoppedStateFacts` | 旧名記録: [ShutdownInvariant1127.md](ShutdownInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5770 | `recoveryPossibleProbeStoppedBeforeSelectionFacts` | 旧名記録: [ShutdownInvariant1127.md](ShutdownInvariant1127.md) |
| 5792 | `recoveryPossibleProbeAfterSelectionReachable` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5818 | `selectedThenInfiniteTickRun_valid` | 旧名記録: [ShutdownInvariant1127.md](ShutdownInvariant1127.md) |
| 5824 | `noScheduledSelectionAfterProbeSelection` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 5855 | `selectedThenInfiniteTickRun_selectionWeaklyFair` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 5865 | `selectedThenInfiniteTickRun_neverDispatches` | 旧名記録: [ShutdownInvariant1127.md](ShutdownInvariant1127.md) |
| 5874 | `selectedThenInfiniteTickRun_keepsPendingLease` | 旧名記録: [ShutdownInvariant1127.md](ShutdownInvariant1127.md) |
| 5909 | `matchingSendStartedAfterShutdown` | 旧名記録: [HistoryInvariant1127.md](HistoryInvariant1127.md), [ShutdownInvariant1127.md](ShutdownInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5934 | `scheduleRejectedWhileStopped` | 旧名記録: [SelectionInvariant1127.md](SelectionInvariant1127.md) |
| 5940 | `sendResultBeforeMatchingStartIsStutter` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5951 | `staleAutomaticReconnectAvailabilityIsStutter` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 5985 | `pendingUnderUnstartedLeasePreservedByRecoveryEvent` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 6034 | `pendingUnderUnstartedLeasePreservedAlongRecoveryRun` | 旧名記録: [DiscardInvariant1127.md](DiscardInvariant1127.md) |
| 6065 | `pendingUnderUnstartedLeaseCannotBecomeFlowEligible` | 旧名記録: [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
| 6088 | `recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath` | 旧名記録: [LegacyReducerInvariant1127.md](LegacyReducerInvariant1127.md), [ConductorCoreStages1127.md](../Ensemble/ToBe/ConductorCoreStages1127.md) |
