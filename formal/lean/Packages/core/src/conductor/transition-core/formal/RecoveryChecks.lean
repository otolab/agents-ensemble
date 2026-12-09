import «core».src.conductor.«transition-core».formal.Recovery

/-! 固定例は caller が与えた ID / 結果を検査し、外部成功を示さない。 -/
namespace ConductorTransitionContract.RecoveryChecks
open ConductorTransitionContract
abbrev S := ConductorState Unit (fun _ => True) Nat
private def seed : S := { lease := none, agentAvailable := false, attentionAttempt := some 3 }
private def stale := stepConductor seed (.recoveryConfirm 4)
private def matched := stepConductor seed (.recoveryConfirm 3)
#guard stale.state.attentionAttempt == some 3 && matched.state.attentionAttempt.isNone
private def reconnect := stepConductor seed (.reconnectRequested 9)
#guard match reconnect.state.lease with | some (.reconnect 9) => true | _ => false
#guard (stepConductor reconnect.state (.recoveryConfirm 3)).state.attentionAttempt == some 3
private def wrong := stepConductor reconnect.state (.reconnectResult 10 true)
private def failure := stepConductor reconnect.state (.reconnectResult 9 false)
private def success := stepConductor reconnect.state (.reconnectResult 9 true)
#guard match wrong.state.lease with | some (.reconnect 9) => true | _ => false
#guard !wrong.state.agentAvailable && failure.state.lease.isNone && !failure.state.agentAvailable
#guard success.state.lease.isNone && success.state.agentAvailable
#guard success.state.attentionAttempt == some 3 && failure.state.attentionAttempt == some 3
private def automatic := stepConductor reconnect.state (.availabilityUpdated true)
#guard automatic.state.agentAvailable && automatic.state.attentionAttempt == some 3
#guard match automatic.state.lease with | some (.reconnect 9) => true | _ => false
#guard automatic.state.history.availabilityUpdates == [true]
end ConductorTransitionContract.RecoveryChecks
