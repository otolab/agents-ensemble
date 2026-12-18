import Bridges.ConductorAvailabilityComparisonChecks
import Bridges.ConductorStopComparisonChecks
import core.src.conductor.«transition-core».formal.InboxBudgetChecks
import core.src.conductor.«transition-core».formal.AttemptAllocator
import core.src.conductor.«transition-core».formal.History
import core.src.conductor.«transition-core».formal.Shutdown
import core.src.conductor.«transition-core».formal.Recovery

/-!
# conductor 比較と正規局所定理の公理監査

このファイルは移行後の比較と正規局所 theorem を監査する。
実行: `lake env lean Bridges/ConductorComparisonAxioms.lean`。
旧 `ConductorCore.State` / `Event` / `step` と CoreRun は退役済み。
ここでは明示比較・純粋候補と正規部分性質を監査する。旧名と未代替 trace は
`historical/LegacyReducerInvariant1127.md` と `ConductorCore.md` を参照する。
-/

/-! ConductorCore と共有台帳: 明示比較と純粋候補の局所定理. -/
#print axioms Bridges.ConductorCore.StopGate.ofGate_toGate
#print axioms Bridges.ConductorCore.StopGate.toGate_ofGate
#print axioms Bridges.ConductorCore.StopGate.list_roundtrip
#print axioms Bridges.ConductorCore.StopGate.canonicalList_roundtrip
#print axioms Bridges.ConductorCore.StopGateKind.ofReason_toReason
#print axioms Bridges.ConductorCore.StopGateKind.toReason_ofReason
#print axioms Bridges.ConductorCore.comparisonPending_iff_projected
#print axioms Bridges.ConductorCore.flowLeaseExcludesEligibility
#print axioms Bridges.ConductorCore.batchSourceEligible_restartRecovery_unknown
#print axioms Bridges.ConductorCore.batchSourceEligible_operatorResend_sourceAllowed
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
#print axioms ConductorTransitionContract.Shutdown.requested_preserves
#print axioms ConductorTransitionContract.Shutdown.requested_gates
#print axioms ConductorTransitionContract.Shutdown.observed_preserves
#print axioms ConductorTransitionContract.Shutdown.observed_gates
#print axioms ConductorTransitionContract.Shutdown.shutdown_blocks_new_requests
#print axioms ConductorTransitionContract.Recovery.matchingReconnectResult
#print axioms ConductorTransitionContract.Recovery.staleReconnectResult
#print axioms ConductorTransitionContract.Recovery.availabilityUncorrelated
#print axioms Bridges.ConductorCore.batchMembers_map_ids_of_present
#print axioms Bridges.ConductorCore.selectionMembers_map_ids_of_present

/-! ConductorRestore: 純粋候補・before-start 試作・record helper の監査. -/
#print axioms Bridges.ConductorRestore.chargeUnknownAttemptOnce_idempotent
#print axioms Bridges.ConductorRestore.chargeUnknownAttemptOnce_addsOne
#print axioms Bridges.ConductorRestore.chargeUnknownAttemptOnce_containsKey
#print axioms Bridges.ConductorRestore.chargeUnknownAttemptOnce_preservesOtherBatch
#print axioms Bridges.ConductorRestore.chargeUnknownAttemptOnce_preservesKeysConsistent
#print axioms Bridges.ConductorRestore.selectedUnknownKeyStableAcrossSnapshotGeneration
#print axioms Bridges.ConductorRestore.beforeStartPreservesCanonicalInput
#print axioms Bridges.ConductorRestore.restoreSelectedUnknownBeforeStartPreservesItem
#print axioms Bridges.ConductorRestore.restoreSelectedUnknownBeforeStartKeepsObservationAbsent
#print axioms Bridges.ConductorRestore.restoreSelectedUnknownBeforeStartPreservesIdentity
#print axioms Bridges.ConductorRestore.noBatchHistoryCannotFlowRestartRecovery
#print axioms Bridges.ConductorRestore.selectedUnknownBeforeStartKeyStableAcrossRecrash
#print axioms Bridges.ConductorRestore.restoreSelectedUnknownBeforeStartAgainPreservesLedgerView

/-! ConductorAvailabilityChecks: 正規入力を保持する純粋候補の監査. -/
#print axioms ConductorTransitionContract.Recovery.updateOnlyAvailability
#print axioms Bridges.ConductorAvailabilityChecks.beforeStartPreservesAvailability
#print axioms Bridges.ConductorAvailabilityChecks.beforeStartPreservesBudget
#print axioms Bridges.ConductorAvailabilityChecks.beforeStartPreservesHold
#print axioms Bridges.ConductorAvailabilityChecks.restoreBeforeStartAgainPreservesHold

/-! ConductorStopChecks: 正規 batch 復旧停止と純粋候補の局所確認. -/
#print axioms Bridges.ConductorStopChecks.beforeStartRestorePreservesStops
#print axioms Bridges.ConductorStopChecks.beforeStartAgainPreservesStops
#print axioms ConductorTransitionContract.Recovery.normalMatchingUnknown

/-! inq11: 単一 finite ledger と重複 restore の局所保証. -/
#print axioms ConductorTransitionContract.InboxBudget.budgetLookup_set_self
#print axioms ConductorTransitionContract.InboxBudget.budgetLookup_set_other
#print axioms ConductorTransitionContract.InboxBudget.budgetLookup_unregistered
#print axioms ConductorTransitionContract.InboxBudget.budgetLookup_of_finite_support
#print axioms ConductorTransitionContract.InboxBudgetChecks.finiteUpdateCorrespondence
#print axioms ConductorTransitionContract.InboxBudget.restoreDuplicateIdsNoop
#print axioms ConductorTransitionContract.inboxRestoreDuplicateIdsNoop
