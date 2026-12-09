import Ensemble.ToBe.ConductorRestore
import «core».src.conductor.«transition-core».formal.Recovery

/-! # 正規 availability / hold と純粋 before-start 候補の局所検査
実際の外部結果・到達性・永続成功は含まない。 -/
namespace Ensemble.ToBe.ConductorAvailabilityChecks
open Ensemble.ToBe.ConductorCore
open Ensemble.ToBe.ConductorRestore

/-- 局所更新は availability 以外を変更せず、none は値を保持する。 -/
theorem updateOnlyAvailability {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    (s : ConductorTransitionContract.ConductorState Payload serializable Id) (value : Option Bool) :
    ConductorTransitionContract.updateAgentAvailability s value =
      { s with agentAvailable := value.getD s.agentAvailable } := rfl

/-- before-start 試作は snapshot の availability を保つ。 -/
theorem beforeStartPreservesAvailability (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).canonical.agentAvailable =
      snapshot.canonical.agentAvailable := by
  rfl

/-- before-start 試作は live budget を更新せず、正規 restore とは別。 -/
theorem beforeStartPreservesBudget (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).canonical.inbox.budget =
      snapshot.canonical.inbox.budget := by
  rfl

/-- before-start 試作は正規 hold を保持する。 -/
theorem beforeStartPreservesHold (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).canonical.hold =
      snapshot.canonical.hold := by
  rfl

/-- 開始未観測の再 restore でも、同じ正規 hold を保持する。 -/
theorem restoreBeforeStartAgainPreservesHold (bridge : SelectedUnknownBeforeStartBridge) :
    (restoreSelectedUnknownBeforeStartAgain bridge).canonical.hold =
      bridge.canonical.hold := by
  simp [restoreSelectedUnknownBeforeStartAgain, snapshotSelectedUnknownBeforeStartBridge,
    restoreSelectedUnknownBeforeStart]

private def seed : ConductorTransitionContract.ConductorState Unit (fun _ => True) Nat :=
  { lease := none, agentAvailable := true, attentionAttempt := none }
private def probeSelection : Selection := ⟨[7], .scheduled, 7, none⟩

/- 正規入力だけの固定例。復元結果は実永続保存や runtime 到達を示さない。 -/
private def markerPending : ConductorTransitionContract.InboxPending Nat Unit (fun _ => True) :=
  ⟨⟨41, ⟨(), True.intro⟩⟩, true⟩
private def budgetSeed := { seed with inbox := { seed.inbox with
  budget := ConductorTransitionContract.InboxBudget.budgetSet seed.inbox.budget 7 1 } }
private def budgetAccepted := (ConductorTransitionContract.stepConductor budgetSeed (.inboxAccept markerPending)).state
private def budgetCommitted := (ConductorTransitionContract.stepConductor budgetAccepted (.inboxAcceptResult 41 true)).state
private def budgetSelected := (ConductorTransitionContract.stepConductor budgetCommitted
  (.inboxEvent (.select 7 [41]) false none none)).state
#guard ConductorTransitionContract.InboxBudget.budgetLookup budgetSeed.inbox.budget 7 == 1
#guard ConductorTransitionContract.InboxBudget.budgetLookup budgetSelected.inbox.budget 7 == 0
private def budgetRestored := (ConductorTransitionContract.stepConductor seed
  (.inboxRestore [markerPending] [(⟨7, [41], 2, .unknown, true⟩, none)] [] false)).state
private def budgetStarted := (ConductorTransitionContract.stepConductor budgetRestored
  (.inboxEvent (.start 7 99 .recovery) false none none)).state
private def budgetInvoked := (ConductorTransitionContract.stepConductor budgetStarted
  (.inboxEvent (.invoked 99) false none none)).state
#guard budgetStarted.inbox.batchUnits == [2] && budgetInvoked.inbox.batchUnits == [3]
#guard (ConductorTransitionContract.stepConductor budgetInvoked
  (.inboxEvent (.invoked 99) false none none)).state.inbox.batchUnits == [3]

/- snapshot count と live count が異なる人工入力でも before-start は key 補正を適用しない。
   純粋候補の 9 は正規 restore 入力ではなく、正規受理を意味しない。 -/
private def legacyBudgetSnapshot : DurableSnapshot :=
  let canonical := { seed with lease := some (.reconnect 55) }
  { sourceGeneration := 0
    canonical := { canonical with inbox := { canonical.inbox with
      budget := ConductorTransitionContract.InboxBudget.budgetSet canonical.inbox.budget 7 2 } }
    items := fun id => if id = 7 then some ⟨.worker, .pending⟩ else none
    selection := probeSelection
    members := [⟨7, .worker⟩]
    attempt := 0
    attemptOriginGeneration := 0
    classification := .selectedUnknown
    automaticBudgetUnits := 8
    chargedUnknownAttempts := []
    oldProviderMayContinue := true }
private def legacyBudgetBefore := restoreSelectedUnknownBeforeStart legacyBudgetSnapshot rfl (by decide)
#guard (restoreRetryBudgetLedger legacyBudgetSnapshot).units == 9
#guard ConductorTransitionContract.InboxBudget.budgetLookup legacyBudgetBefore.canonical.inbox.budget 7 == 2
#guard legacyBudgetBefore.chargedUnknownAttempts == []
#guard match legacyBudgetBefore.canonical.lease with | some (.reconnect 55) => true | _ => false
#guard match legacyBudgetBefore.items 7 with | some ⟨.worker, .pending⟩ => true | _ => false
#guard (selectionMembers legacyBudgetSnapshot.items ⟨[7, 99], .scheduled, 7, none⟩).map (·.id) == [7]
private def itemComparison : FlowComparison := {
  now := 42, items := legacyBudgetSnapshot.items, lastAttempt := fun _ => none,
  completed := fun _ => false, batchHistory := fun _ => none }
#guard match (projectBatchLedgerState itemComparison).items 7 with
  | some ⟨.worker, .pending⟩ => true | _ => false
#guard (projectBatchLedgerState itemComparison).now == 42

/- 正規 hold は明示 HoldItem 入力から開始する。旧 ID から属性を補わない。 -/
private def holdWorker : ConductorTransitionContract.HoldItem Nat := { id := 7, kind := .worker }
private def canonicalEnabled :=
  (ConductorTransitionContract.stepConductor seed (.holdSet true)).state
private def canonicalBuffered :=
  (ConductorTransitionContract.stepConductor canonicalEnabled (.holdBuffer [holdWorker])).state
private def canonicalReleased :=
  (ConductorTransitionContract.stepConductor canonicalBuffered (.holdSet false)).state
private def canonicalReenabled :=
  (ConductorTransitionContract.stepConductor canonicalReleased (.holdSet true)).state
#guard canonicalReleased.hold.held == [holdWorker]
#guard match (ConductorTransitionContract.stepConductor canonicalReleased (.holdSelect 0 false)).actions with
  | [.heldSelected [7]] => true | _ => false
#guard canonicalReenabled.hold.held == [holdWorker]
#guard match (ConductorTransitionContract.stepConductor canonicalReenabled (.holdSelect 0 false)).actions with
  | [.selectionWithHeldSuppressed] => true | _ => false



end Ensemble.ToBe.ConductorAvailabilityChecks
