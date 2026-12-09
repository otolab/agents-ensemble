import Ensemble.ToBe
import core.src.conductor.«transition-core».formal.InboxBudgetChecks
import core.src.conductor.«transition-core».formal.AttemptAllocator
import core.src.conductor.«transition-core».formal.History

/-!
# To-Be conductor 定理の公理監査

このファイルは README の規約に従い、To-Be conductor の証明済み theorem を
モジュール別にすべて `#print axioms` する。対象 declaration 数も section ごとに記す。
実行: `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean`。
inq10 で旧 gate step 自体とその局所等式・非変更定理を退役したため監査対象外。
残存 CoreRun / 非変更定理は正規 inbox event を含まない旧 Event に限る。
started 構造移管では旧 active view の局所簡約を監査し、正規 state の保持は
marker を除いて述べ、inq11 後は budget も除く。旧名と未代替 trace は ConductorCore.md の対応表を参照する。
-/

/-! ConductorCore と共有台帳: 残存 reducer・遷移・CoreRun と局所定理. -/
#print axioms Ensemble.ToBe.ConductorCore.State.active_fields
#print axioms Ensemble.ToBe.ConductorCore.State.active_constructed
#print axioms Ensemble.ToBe.ConductorCore.StopGate.ofGate_toGate
#print axioms Ensemble.ToBe.ConductorCore.StopGate.toGate_ofGate
#print axioms Ensemble.ToBe.ConductorCore.StopGate.list_roundtrip
#print axioms Ensemble.ToBe.ConductorCore.StopGate.canonicalList_roundtrip
#print axioms Ensemble.ToBe.ConductorCore.State.stopGates_withAttentionAttempt
#print axioms Ensemble.ToBe.ConductorCore.StopGateKind.ofReason_toReason
#print axioms Ensemble.ToBe.ConductorCore.StopGateKind.toReason_ofReason
#print axioms Ensemble.ToBe.ConductorCore.projectValidReconnectResult
#print axioms Ensemble.ToBe.ConductorCore.projectStaleReconnectResult
#print axioms Ensemble.ToBe.ConductorCore.projectedReconnectSuccessHasExplicitLease
#print axioms Ensemble.ToBe.ConductorCore.staleRecoveryConfirmationIsNoop
#print axioms Ensemble.ToBe.ConductorCore.omittedRecoveryConfirmationClearsAttention
#print axioms Ensemble.ToBe.ConductorCore.matchingRecoveryConfirmationClearsAttention
#print axioms Ensemble.ToBe.ConductorCore.recoveryConfirmationWithoutAttentionIsNoop
#print axioms Ensemble.ToBe.ConductorCore.recoveryConfirmationDuringActiveLeaseIsNoop
#print axioms Ensemble.ToBe.ConductorCore.stepRecoveryConfirmPreservesCoreAttemptView
#print axioms Ensemble.ToBe.ConductorCore.stepRecoveryConfirmPreservesItemsAndHasNoEffects
#print axioms Ensemble.ToBe.ConductorCore.observationConsistentForbidsLegacyWorkerRecoveryDispatch
#print axioms Ensemble.ToBe.ConductorCore.updateItemStatus_at
#print axioms Ensemble.ToBe.ConductorCore.updateItemStatus_away
#print axioms Ensemble.ToBe.ConductorCore.observations_observationMap
#print axioms Ensemble.ToBe.ConductorCore.projectObservations_append
#print axioms Ensemble.ToBe.ConductorCore.projectFlowObservationMap
#print axioms Ensemble.ToBe.ConductorCore.projectDispatchedObservationMap
#print axioms Ensemble.ToBe.ConductorCore.shutdownPreservesExistingLease
#print axioms Ensemble.ToBe.ConductorCore.selectedItemPreservedUnderLegacyLease
#print axioms Ensemble.ToBe.ConductorCore.staleReconnectResultIsStutter
#print axioms Ensemble.ToBe.ConductorCore.validReconnectSuccessSettles
#print axioms Ensemble.ToBe.ConductorCore.explicitReconnectSuccessCorresponds
#print axioms Ensemble.ToBe.ConductorCore.automaticReconnectCallbackPreservesOtherCoreState
#print axioms Ensemble.ToBe.ConductorCore.automaticReconnectCallbackIsLocal
#print axioms Ensemble.ToBe.ConductorCore.transitionOfReducerStep
#print axioms Ensemble.ToBe.ConductorCore.projectedReconnectSuccessRestoresAvailability
#print axioms Ensemble.ToBe.ConductorCore.projectedReconnectTransitionRestoresAvailability
#print axioms Ensemble.ToBe.ConductorCore.coreRun_append
#print axioms Ensemble.ToBe.ConductorCore.coreExecutionPrefixIsRun
#print axioms Ensemble.ToBe.ConductorCore.activeSendLeasePreserved
#print axioms Ensemble.ToBe.ConductorCore.activeSendLeasePreservedAlongRun
#print axioms Ensemble.ToBe.ConductorCore.coreReachable_alongRun
#print axioms Ensemble.ToBe.ConductorCore.batchSourceEligible_restartRecovery_unknown
#print axioms Ensemble.ToBe.ConductorCore.batchSourceEligible_operatorResend_sourceAllowed
#print axioms Ensemble.Shared.BatchLedger.membersFromKnownKinds_ids
#print axioms Ensemble.Shared.BatchLedger.recordBatchResult_preserves_attempt_ids
#print axioms Ensemble.Shared.BatchLedger.recordBatchResult_preserves_unique_attempt_ids
#print axioms Ensemble.Shared.BatchLedger.batchSourceEligible_operatorResend_sourceAllowed
#print axioms ConductorTransitionContract.InboxBudget.step_eq_projection
#print axioms ConductorTransitionContract.AttemptAllocator.allocate_next
#print axioms ConductorTransitionContract.AttemptAllocator.allocate_fresh_below
#print axioms ConductorTransitionContract.History.start_seen
#print axioms ConductorTransitionContract.History.rejected_preserves
#print axioms ConductorTransitionContract.History.start_records_request_only
#print axioms ConductorTransitionContract.History.result_preserves_ackResults
#print axioms Ensemble.ToBe.ConductorCore.discardPreservesOtherLookup
#print axioms Ensemble.ToBe.ConductorCore.pendingChangeHasObservation
#print axioms Ensemble.ToBe.ConductorCore.pendingPreservedByTransition
#print axioms Ensemble.ToBe.ConductorCore.coreObservedCons
#print axioms Ensemble.ToBe.ConductorCore.pendingPreservedAlongRun
#print axioms Ensemble.ToBe.ConductorCore.pending_iff_projected
#print axioms Ensemble.ToBe.ConductorCore.noEventLoss
#print axioms Ensemble.ToBe.ConductorCore.activeCoreLeaseExcludesFlowEligibility
#print axioms Ensemble.ToBe.ConductorCore.batchMembers_map_ids_of_present
#print axioms Ensemble.ToBe.ConductorCore.selectionMembers_map_ids_of_present
#print axioms Ensemble.ToBe.ConductorCore.releaseIndependent
#print axioms Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedStateFacts
#print axioms Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedBeforeSelectionFacts
#print axioms Ensemble.ToBe.ConductorCore.selectedThenInfiniteTickRun_valid
#print axioms Ensemble.ToBe.ConductorCore.selectedThenInfiniteTickRun_neverDispatches
#print axioms Ensemble.ToBe.ConductorCore.selectedThenInfiniteTickRun_keepsPendingLease
#print axioms Ensemble.ToBe.ConductorCore.automaticReconnectAvailabilityUpdatesUncorrelated
#print axioms Ensemble.ToBe.ConductorCore.pendingUnderUnstartedLeasePreservedByRecoveryEvent
#print axioms Ensemble.ToBe.ConductorCore.pendingUnderUnstartedLeasePreservedAlongRecoveryRun
#print axioms Ensemble.ToBe.ConductorCore.pendingUnderUnstartedLeaseCannotBecomeFlowEligible
#print axioms Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath

/-! ConductorGateTrace: 1 theorem — 残存旧 event の有限 run. -/
#print axioms Ensemble.ToBe.ConductorGateTrace.reducerRunTraceIsCoreRun

/-! ConductorRestore: 純粋候補・before-start 試作・record helper の監査. -/
#print axioms Ensemble.ToBe.ConductorRestore.chargeUnknownAttemptOnce_idempotent
#print axioms Ensemble.ToBe.ConductorRestore.chargeUnknownAttemptOnce_addsOne
#print axioms Ensemble.ToBe.ConductorRestore.chargeUnknownAttemptOnce_containsKey
#print axioms Ensemble.ToBe.ConductorRestore.chargeUnknownAttemptOnce_preservesOtherBatch
#print axioms Ensemble.ToBe.ConductorRestore.chargeUnknownAttemptOnce_preservesKeysConsistent
#print axioms Ensemble.ToBe.ConductorRestore.selectedUnknownKeyStableAcrossSnapshotGeneration
#print axioms Ensemble.ToBe.ConductorRestore.restoreSelectedUnknownBeforeStartPreservesItem
#print axioms Ensemble.ToBe.ConductorRestore.restoreSelectedUnknownBeforeStartKeepsObservationAbsent
#print axioms Ensemble.ToBe.ConductorRestore.restoreSelectedUnknownBeforeStartPreservesIdentity
#print axioms Ensemble.ToBe.ConductorRestore.selectedUnknownBeforeStartCannotFlowRestartRecovery
#print axioms Ensemble.ToBe.ConductorRestore.selectedUnknownBeforeStartKeyStableAcrossRecrash
#print axioms Ensemble.ToBe.ConductorRestore.restoreSelectedUnknownBeforeStartAgainPreservesLedgerView

/-! ConductorAvailabilityChecks: availability / hold / budget と旧 reader の監査. -/
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.updateOnlyAvailability
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.beforeStartPreservesAvailability
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.reconnectAvailability
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.automaticAvailability
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.recoveryConfirmPreservesCanonicalExceptAttention
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.legacyStepPreservesBudget
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.beforeStartPreservesBudget
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.otherEventsPreserveAvailability
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.otherEventsPreserveHold
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.beforeStartPreservesHold
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.restoreBeforeStartAgainPreservesHold
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.reconnectUsesCanonicalUpdate
#print axioms Ensemble.ToBe.ConductorAvailabilityChecks.automaticUsesCanonicalUpdate

/-! ConductorAttentionChecks: 10 theorem — 一欄化後の型上の整合性と局所確認. -/
#print axioms Ensemble.ToBe.ConductorAttentionChecks.attentionConsistent
#print axioms Ensemble.ToBe.ConductorAttentionChecks.initialConsistent
#print axioms Ensemble.ToBe.ConductorAttentionChecks.stepConsistent
#print axioms Ensemble.ToBe.ConductorAttentionChecks.runConsistent
#print axioms Ensemble.ToBe.ConductorAttentionChecks.reachableConsistent
#print axioms Ensemble.ToBe.ConductorAttentionChecks.beforeStartRestorePreservesAttention
#print axioms Ensemble.ToBe.ConductorAttentionChecks.beforeStartAgainPreservesAttention
#print axioms Ensemble.ToBe.ConductorAttentionChecks.normalMatchingUnknownAttention
#print axioms Ensemble.ToBe.ConductorAttentionChecks.matchingConfirmationAttention

/-! inq11: 単一 finite ledger と重複 restore の局所保証. -/
#print axioms ConductorTransitionContract.InboxBudget.budgetLookup_set_self
#print axioms ConductorTransitionContract.InboxBudget.budgetLookup_set_other
#print axioms ConductorTransitionContract.InboxBudget.budgetLookup_unregistered
#print axioms ConductorTransitionContract.InboxBudget.budgetLookup_of_finite_support
#print axioms ConductorTransitionContract.InboxBudgetChecks.finiteUpdateCorrespondence
#print axioms ConductorTransitionContract.InboxBudget.restoreDuplicateIdsNoop
#print axioms ConductorTransitionContract.inboxRestoreDuplicateIdsNoop
