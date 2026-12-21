import Bridges.Flow.FairExecutionModel

/-! # 限定モデルの成功 witness

hold 操作後に選択・dispatch する固定無限実行。対象の公平性は、どの suffix でも
常時 eligible の前件が偽であるため成立する。runtime 到達性は示さない。 -/

namespace Bridges.FairExecution
open Bridges
open Bridges.Composition Bridges.ConcreteTrace Bridges.ConductorDispatchLifecycle Ensemble.Flow

def holdIter : Nat → ConcreteState
  | 0 => finished
  | n + 1 =>
    let previous := holdIter n
    { previous with system := step previous.system (.conductorHold true) }

theorem holdIter_flags : ∀ n, (holdIter n).stallDispatched = true ∧ (holdIter n).stallCompleted = true := by
  intro n
  induction n with
  | zero => constructor <;> rfl
  | succ n ih =>
    change (holdIter n).stallDispatched = true ∧ (holdIter n).stallCompleted = true
    exact ih

def execution : Execution model where
  state
    | 0 => initial
    | 1 => initial
    | 2 => initial
    | 3 => started
    | n + 4 => holdIter n
  event
    | 0 => .operation (.setDispatchHold true)
    | 1 => .operation (.setDispatchHold true)
    | 2 => .schedule 4
    | 3 => .sendResult 1 .completed
    | _ + 4 => .operation (.setDispatchHold true)
  observations
    | 2 => [.dispatched 4 1]
    | _ => []
  valid := by
    intro n
    cases n with
    | zero =>
      left
      exact ⟨rfl, rfl, rfl, rfl⟩
    | succ n =>
      cases n with
      | zero =>
        left
        exact ⟨rfl, rfl, rfl, rfl⟩
      | succ n =>
        cases n with
        | zero =>
          right
          left
          exact ⟨rfl, rfl, rfl, rfl⟩
        | succ n =>
          cases n with
          | zero =>
            right
            right
            left
            exact ⟨rfl, rfl, rfl, rfl⟩
          | succ n =>
            right
            right
            right
            refine ⟨(holdIter_flags n).1, (holdIter_flags n).2, rfl, rfl, ?_⟩
            rfl

theorem execution_dispatched_flag (n : Nat) (h : 3 ≤ n) :
    (execution.state n).stallDispatched = true := by
  cases n with
  | zero => omega
  | succ n =>
    cases n with
    | zero => omega
    | succ n =>
      cases n with
      | zero => omega
      | succ n =>
        cases n with
        | zero => rfl
        | succ n => simp [execution, holdIter_flags]

theorem not_continuously_eligible_from (n : Nat) :
    ¬ (∀ m, n ≤ m → Eligible (execution.project.state m) 4) := by
  intro always
  have eligible := always (max n 3) (Nat.le_max_left n 3)
  have dispatched := execution_dispatched_flag (max n 3) (Nat.le_max_right n 3)
  change Eligible (observeConcrete (execution.state (max n 3))) 4 at eligible
  exact dispatched_not_eligible _ dispatched eligible

/-- この実行は `SchedulerFair` を満たすが、その対象について公平性の前提はどの suffix でも偽。 -/
theorem fair : SchedulerFair execution.project 4 := by
  intro n always
  exact False.elim (not_continuously_eligible_from n always)

theorem eligible_until : EligibleUntilDispatch execution.project 0 4 := by
  intro m _ notYet
  by_cases beforeSelection : m ≤ 2
  · have mCases : m = 0 ∨ m = 1 ∨ m = 2 := by omega
    rcases mCases with rfl | rfl | rfl
    · simpa [Execution.project, model, execution] using before_eligible
    · simpa [Execution.project, model, execution] using before_eligible
    · simpa [Execution.project, model, execution] using before_eligible
  · have dispatched : DispatchAt execution.project 2 4 := by
      exact ⟨1, by simp [Execution.project, execution, model]⟩
    exact False.elim (notYet 2 (by omega) (by omega) dispatched)

theorem delayed_while_eligible :
    Eligible (execution.project.state 0) 4 ∧
    Eligible (execution.project.state 1) 4 ∧
    Eligible (execution.project.state 2) 4 ∧
    execution.project.event 0 ≠ .schedule 4 ∧
    execution.project.event 1 ≠ .schedule 4 ∧
    execution.project.event 2 = .schedule 4 ∧
    DispatchAt execution.project 2 4 := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · simpa [Execution.project, model, execution] using before_eligible
  · simpa [Execution.project, model, execution] using before_eligible
  · simpa [Execution.project, model, execution] using before_eligible
  · decide
  · decide
  · rfl
  · exact ⟨1, by simp [Execution.project, execution, model]⟩

theorem delivered : DispatchAt execution.project 2 4 := by
  exact ⟨1, by simp [Execution.project, execution, model]⟩

end Bridges.FairExecution
