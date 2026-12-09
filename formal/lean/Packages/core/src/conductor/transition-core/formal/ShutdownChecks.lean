import «core».src.conductor.«transition-core».formal.Shutdown

/-! 固定入力の停止境界検査。実 session や provider 停止ではない。 -/
namespace ConductorTransitionContract.ShutdownChecks
open ConductorTransitionContract
abbrev S := ConductorState Unit (fun _ => True) Nat
private def seed : S := { lease := none, agentAvailable := true, attentionAttempt := none }
private def leased := (stepConductor seed (.sendRequested 7 ⟨(), True.intro⟩)).state
private def started := (stepConductor leased (.sendStarted 7 ⟨(), True.intro⟩)).state
private def requested (mode : ShutdownMode) := stepConductor started (.shutdownRequested mode)
private def modes : List ShutdownMode := [.close, .exit, .signal]
#guard modes.all fun mode =>
  let out := requested mode
  out.actions.isEmpty && isShutdown out.state && out.state.started == some 7 &&
    out.state.lastResult.isNone
#guard modes.all fun mode =>
  (stepConductor (requested mode).state (.shutdownRequested .exit)).state.shutdownMode == some mode
private def observed := stepConductor started .executionShutdownObserved
private def observedAgain := stepConductor observed.state .executionShutdownObserved
#guard observed.state.shutdownMode.isNone && observed.state.executionShutdownObserved
#guard observed.actions.length == 1 && observedAgain.actions.length == 1
#guard observed.state.started == some 7
#guard (stepConductor observed.state (.reconnectRequested 8)).actions.isEmpty
private def completed := (stepConductor started (.sendResult 7 .completed false none none)).state
#guard modes.all fun mode => (stepConductor completed (.shutdownRequested mode)).state.lastResult == some (7, .completed)
#guard (stepConductor completed .executionShutdownObserved).state.lastResult == some (7, .completed)

end ConductorTransitionContract.ShutdownChecks
