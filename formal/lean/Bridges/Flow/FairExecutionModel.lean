import Bridges.CompositionChecks
import Bridges.ConcreteTrace

/-! # 公平性の限定モデルと観測

具体合成状態を借りた固定例・観測・限定関係と、その射影関係の性質。
上層を下層で置換できる充足性や runtime 全体の進行性は示さない。 -/

namespace Bridges.FairExecution
open Bridges
open Bridges.Composition Bridges.ConcreteTrace Bridges.ConductorDispatchLifecycle Ensemble.Flow

structure ConcreteState where
  system : System
  stallDispatched : Bool := false
  stallCompleted : Bool := false

def before : System := run {} [
  .conductorHold true,
  .conductorEnqueue { id := 4, kind := .stall }
]

def initial : ConcreteState := ⟨before, false, false⟩
def started : ConcreteState := ⟨step before (.conductorBeginSend 1 0 none none true), true, false⟩

def completionInput : SettlementInput :=
  { lease := ⟨0, "", .send, 0⟩, workflow := .issue,
    status := .completed, failureClass := .transport }

def finished : ConcreteState :=
  ⟨step started.system (.conductorSendResult completionInput), true, true⟩

def observeConcrete (s : ConcreteState) : State := Id.run do
  let lifecycle := s.system.conductor.lifecycle
  let queued := s.system.conductor.queue.any (·.id == 4) || s.system.conductor.hold.held.any (·.id == 4)
  let item := if s.stallDispatched then some ⟨.permissionStall, .dispatched⟩
    else if queued then some ⟨.permissionStall, .pending⟩ else none
  return {
    lease := lifecycle.activeLease.map (fun lease => if lease.kind == .send then .send lease.id else .reconnect)
    available := lifecycle.available
    attention := false
    dispatchHold := s.system.conductor.hold.active
    conversationHold := false
    reportHold := false
    held := fun id => s.system.conductor.hold.held.any (·.id == id) = true
    pendingReconnects := 0
    retry := .none
    frozen := fun _ => False
    items := fun id => if id == 4 then item else none
    lastAttempt := fun id => if id == 4 && s.stallDispatched then some 1 else none
    completed := fun attempt => attempt == 1 && s.stallCompleted
    now := 0
  }

def model : Model ConcreteState where
  observe := observeConcrete
  step := fun s e obs t =>
    (s = initial ∧ e = .operation (.setDispatchHold true) ∧ obs = [] ∧ t = initial) ∨
    (s = initial ∧ e = .schedule 4 ∧ obs = [.dispatched 4 1] ∧ t = started) ∨
    (s = started ∧ e = .sendResult 1 .completed ∧ obs = [] ∧ t = finished) ∨
    (s.stallDispatched = true ∧ s.stallCompleted = true ∧
      e = .operation (.setDispatchHold true) ∧ obs = [] ∧
      t = { s with system := step s.system (.conductorHold true) })

theorem before_eligible : Eligible (observeConcrete initial) 4 := by
  refine ⟨.permissionStall, ?_, ?_, Or.inr (Or.inl rfl), ?_⟩
  · unfold Pending observeConcrete initial
    decide +kernel
  · unfold LifecycleReady observeConcrete initial
    decide +kernel
  · simp

theorem started_not_eligible : ¬ Eligible (observeConcrete started) 4 := by
  intro ⟨_, _, ready, _, _⟩
  have lease : (observeConcrete started).lease = some (.send 1) := by decide +kernel
  have empty := ready.1
  rw [lease] at empty
  cases empty

theorem dispatched_not_eligible (s : ConcreteState) (h : s.stallDispatched = true) :
    ¬ Eligible (observeConcrete s) 4 := by
  intro ⟨kind, pending, _, _, _⟩
  have item : (observeConcrete s).items 4 = some ⟨.permissionStall, .dispatched⟩ := by
    simp [observeConcrete, h]
  have kindEq : kind = .permissionStall := by
    unfold Pending at pending
    rw [item] at pending
    cases pending
  subst kind
  unfold Pending at pending
  rw [item] at pending
  cases pending

theorem scheduled_dispatches : ScheduledDispatches (projectedStep model) := by
  intro s t id obs eligible hstep
  obtain ⟨a, b, _, _, hconcrete⟩ := hstep
  rcases hconcrete with hwait | hscheduled | hsend | htail
  · rcases hwait with ⟨_, he, _, _⟩
    cases he
  · rcases hscheduled with ⟨_, he, hobs, _⟩
    have hid : id = 4 := by injection he
    subst id
    exact ⟨1, by simp [hobs]⟩
  · rcases hsend with ⟨_, he, _, _⟩
    cases he
  · rcases htail with ⟨_, _, he, _, _⟩
    cases he

theorem hold_exempt_delivered : HoldExemptDelivered (projectedStep model) :=
  ConcreteTrace.scheduled_implies_hold_exempt (projectedStep model) scheduled_dispatches

end Bridges.FairExecution
