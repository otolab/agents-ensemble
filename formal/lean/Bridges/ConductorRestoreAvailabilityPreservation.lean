import Bridges.ConductorRestoreComparison

/-! # before-start 候補の正規入力保持

明示された snapshot の局所性質であり、実 restore や永続成功を示さない。
-/
namespace Bridges.ConductorAvailabilityChecks
open Bridges.ConductorCore
open Bridges.ConductorRestore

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

end Bridges.ConductorAvailabilityChecks
