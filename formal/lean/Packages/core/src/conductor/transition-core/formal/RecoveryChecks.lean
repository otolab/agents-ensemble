import «core».src.conductor.«transition-core».formal.Recovery

/-! 固定例は caller が与えた ID / 結果を検査し、外部成功を示さない。 -/
namespace ConductorTransitionContract.RecoveryChecks
open ConductorTransitionContract
abbrev S := ConductorState Unit (fun _ => True) Nat
private def seed : S := { lease := none, agentStatus := .failed, stops := [] }
private def reconnect := stepConductor seed (.reconnectRequested 9)
#guard match reconnect.state.lease with | some (.reconnect 9) => true | _ => false
private def wrong := stepConductor reconnect.state (.reconnectResult 10 true)
private def failure := stepConductor reconnect.state (.reconnectResult 9 false)
private def success := stepConductor reconnect.state (.reconnectResult 9 true)
#guard match wrong.state.lease with | some (.reconnect 9) => true | _ => false
#guard !wrong.state.agentAvailable && failure.state.lease.isNone && failure.state.agentStatus == .failed
#guard success.state.lease.isNone && success.state.agentStatus == .unknown
#guard success.state.stops == seed.stops && failure.state.stops == seed.stops
private def automatic := stepConductor reconnect.state (.availabilityUpdated true)
#guard !automatic.state.agentAvailable && automatic.state.stops == seed.stops
#guard match automatic.state.lease with | some (.reconnect 9) => true | _ => false
#guard automatic.state.history.availabilityUpdates.isEmpty
end ConductorTransitionContract.RecoveryChecks
