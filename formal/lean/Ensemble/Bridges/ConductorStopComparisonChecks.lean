import Ensemble.Bridges.ConductorRestoreComparison
import «core».src.conductor.«transition-core».formal.Recovery

/-! # 正規 batch 復旧停止と純粋候補の局所性質
実 session の到達性や保存の真正性は示さない。 -/
namespace Ensemble.ToBe.ConductorStopChecks
open Ensemble.ToBe.ConductorCore
open Ensemble.ToBe.ConductorRestore

/-- before-start は snapshot の正規 batch stop をそのまま使う。 -/
theorem beforeStartRestorePreservesStops (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).canonical.stops =
      snapshot.canonical.stops := by
  rfl

/-- 再 restore も入力 bridge の正規 batch stop を保持する。 -/
theorem beforeStartAgainPreservesStops (bridge : SelectedUnknownBeforeStartBridge) :
    (restoreSelectedUnknownBeforeStartAgain bridge).canonical.stops =
      bridge.canonical.stops := by
  rfl

end Ensemble.ToBe.ConductorStopChecks
