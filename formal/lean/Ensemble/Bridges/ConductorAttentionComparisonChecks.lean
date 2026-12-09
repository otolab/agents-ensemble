import Ensemble.Bridges.ConductorRestoreComparison
import «core».src.conductor.«transition-core».formal.Recovery

/-! # 正規 attention と純粋候補の局所性質
実 session の到達性や optional ID 省略時の対応ではない。 -/
namespace Ensemble.ToBe.ConductorAttentionChecks
open Ensemble.ToBe.ConductorCore
open Ensemble.ToBe.ConductorRestore

/-- before-start は snapshot の正規 attention をそのまま使う。 -/
theorem beforeStartRestorePreservesAttention (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).canonical.attentionAttempt =
      snapshot.canonical.attentionAttempt := by
  rfl

/-- 再 restore も入力 bridge の正規 attention を保持する。 -/
theorem beforeStartAgainPreservesAttention (bridge : SelectedUnknownBeforeStartBridge) :
    (restoreSelectedUnknownBeforeStartAgain bridge).canonical.attentionAttempt =
      bridge.canonical.attentionAttempt := by
  rfl

end Ensemble.ToBe.ConductorAttentionChecks
