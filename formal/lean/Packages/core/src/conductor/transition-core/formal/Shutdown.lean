import «core».src.conductor.«transition-core».formal.Send

/-! # 正規停止入力の局所性質

要求 mode と実行層の停止観測は異なる入力。停止 action は要求であり完了ではない。
session caller との接続、外部 provider の停止、全 trace は扱わない。 -/
namespace ConductorTransitionContract.Shutdown

/-- どの mode の要求でも、既存 lease、開始 marker、結果と inbox gate は変わらない。 -/
theorem requested_preserves {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (mode : ShutdownMode) :
    let t := (stepConductor s (.shutdownRequested mode)).state
    t.lease = s.lease ∧ t.started = s.started ∧ t.lastResult = s.lastResult ∧
      t.inbox.gates = s.inbox.gates := by
  exact ⟨rfl, rfl, rfl, rfl⟩

/-- 要求後は新規 dispatch / reconnect の正規 gate が閉じる。 -/
theorem requested_gates {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (mode : ShutdownMode)
    (blocked : Bool) (attempt : Id) :
    let t := (stepConductor s (.shutdownRequested mode)).state
    isShutdown t = true ∧ canDispatchWithBlocked t blocked = false ∧
      (stepConductor t (.reconnectRequested attempt)).state = t ∧
      (stepConductor t (.reconnectRequested attempt)).actions = [] := by
  cases h : s.shutdownMode <;>
    simp [stepConductor, stepConductorWithBlocked, isShutdown, canDispatchWithBlocked, h]

/-- 停止観測は既存 lease / marker / result / gate を保ち、停止依頼を返す。 -/
theorem observed_preserves {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) :
    let out := stepConductor s .executionShutdownObserved
    out.state.lease = s.lease ∧ out.state.started = s.started ∧
      out.state.lastResult = s.lastResult ∧ out.state.inbox.gates = s.inbox.gates ∧
      out.state.shutdownMode = s.shutdownMode ∧ out.actions = [.stopExecution] := by
  exact ⟨rfl, rfl, rfl, rfl, rfl, rfl⟩

/-- 停止観測も新規 dispatch / reconnect の正規 gate を閉じる。 -/
theorem observed_gates {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id)
    (blocked : Bool) (attempt : Id) :
    let t := (stepConductor s .executionShutdownObserved).state
    isShutdown t = true ∧ canDispatchWithBlocked t blocked = false ∧
      (stepConductor t (.reconnectRequested attempt)).state = t ∧
      (stepConductor t (.reconnectRequested attempt)).actions = [] := by
  simp [stepConductor, stepConductorWithBlocked, isShutdown, canDispatchWithBlocked]

/-- 停止 gate が立つ任意の正規 state で、各新規要求は同じ state を返す。
既存 lease の後続 start / result や停止完了については述べない。 -/
theorem shutdown_blocks_new_requests {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id)
    (attempt batch : Id) (ids : List Id) (origin : InboxBudget.Origin)
    (payload : BoundaryPayload Payload serializable) (maxTurns : Nat) (operatorEligible : Bool)
    (hShutdown : isShutdown s = true) :
    (stepConductor s (.sendRequested attempt payload)).state = s ∧
    (stepConductor s (.reconnectRequested attempt)).state = s ∧
    (stepConductor s (.inboxEvent (.select batch ids) false none none)).state = s ∧
    (stepConductor s (.inboxEvent (.start batch attempt origin) false none none)).state = s ∧
    (stepConductor s (.holdSelect maxTurns operatorEligible)).actions = [.selectionBlocked] := by
  cases origin <;> simp [stepConductor, stepConductorWithBlocked, canDispatchWithBlocked, hShutdown]

end ConductorTransitionContract.Shutdown
