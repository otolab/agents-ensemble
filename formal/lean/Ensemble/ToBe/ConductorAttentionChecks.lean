import Ensemble.ToBe.ConductorRestore

/-!
# 正規 attention owner の局所検査

二欄の旧到達可能 invariant は `historical/AttentionInvariant1127.lean` を旧 revision で
検査する。ここでは旧 reader を正規 Option から導出した後の型上の性質だけを述べる。
旧任意 snapshot の整合性や runtime の到達性は主張しない。
-/
namespace Ensemble.ToBe.ConductorAttentionChecks

open Ensemble.ToBe.ConductorCore
open Ensemble.ToBe.ConductorRestore

/-- 新 state は不整合な Bool / Option の組を表現しない。 -/
def AttentionConsistent (s : State) : Prop := s.attention = s.attentionAttemptId.isSome

theorem attentionConsistent (s : State) : AttentionConsistent s := rfl

theorem initialConsistent : AttentionConsistent initialState := attentionConsistent _

theorem stepConsistent (s : State) (event : Event) :
    AttentionConsistent (step s event).1 := attentionConsistent _

theorem runConsistent (s t : State) (trace : List (Event × List CoreObservation))
    (_run : CoreRun transition s trace t) : AttentionConsistent t := attentionConsistent _

theorem reachableConsistent (s : State)
    (_reachable : CoreReachable (fun state => state = initialState) transition s) :
    AttentionConsistent s := attentionConsistent _

/-- before-start は snapshot の正規 attention をそのまま使う。 -/
theorem beforeStartRestorePreservesAttention (snapshot : DurableSnapshot)
    (hClass : snapshot.classification = .selectedUnknown)
    (hMembers : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot hClass hMembers).core.attentionAttemptId =
      snapshot.core.attentionAttemptId := by
  rfl

/-- 再 restore も入力 bridge の正規 attention を保持する。 -/
theorem beforeStartAgainPreservesAttention (bridge : SelectedUnknownBeforeStartBridge) :
    (restoreSelectedUnknownBeforeStartAgain bridge).core.attentionAttemptId =
      bridge.core.attentionAttemptId := by
  rfl

/-- 試作 restore は snapshot に実在する attempt を指定する。start 観測ではない。 -/
theorem restoreCandidateAttention (snapshot : DurableSnapshot) :
    (restoreSelectedUnknown snapshot).core.attentionAttemptId = some snapshot.attempt := by
  rfl

/-- 正規 normal の matching unknown は確認が必要な場合に attention を設定し lease を解放する。 -/
theorem normalMatchingUnknownAttention
    (s : ConductorTransitionContract.ConductorState Unit (fun _ => True) AttemptId)
    (attempt : AttemptId)
    (payload : ConductorTransitionContract.BoundaryPayload Unit (fun _ => True))
    (hLease : s.lease = some (.send attempt payload)) :
    let next := (ConductorTransitionContract.stepConductor s
      (.sendResult attempt .unknown true none none)).state
    next.attentionAttempt = some attempt ∧ next.lease = none := by
  simp [ConductorTransitionContract.stepConductor,
    ConductorTransitionContract.stepConductorWithBlocked, hLease]

/-- matching confirmation は対象だけを解除し、旧 event の guard を維持する。 -/
theorem matchingConfirmationAttention (s : State) (attempt : AttemptId)
    (hNoActive : s.active = none) (hAttention : s.attentionAttemptId = some attempt) :
    (stepRecoveryConfirm s (some attempt)).1.attentionAttemptId = none := by
  simp [matchingRecoveryConfirmationClearsAttention s attempt hNoActive hAttention,
    State.withAttentionAttempt, State.attentionAttemptId]

end Ensemble.ToBe.ConductorAttentionChecks
