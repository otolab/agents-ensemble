import Bridges.Flow.FairExecutionModel

/-! # 選択後進行を欠く抽象対照

共有具体表現を使う別の対照モデルとその定理。Composition や TS の到達経路、
有限列の全探索ではない。 -/
namespace Bridges.FairExecution
open Bridges
open Bridges.Composition Bridges.ConcreteTrace Bridges.ConductorDispatchLifecycle Ensemble.Flow
/--
公平な選択だけでは配信に至らない反例モデル。対象は全状態で eligible で、scheduler
は毎回選択するが、選択と dispatch を結ぶ遷移を置いていない。このモデルは
`Composition.step` や TS の runner の経路ではなく、`ScheduledDispatches` がない場合に
公平性だけから `HoldExemptDelivered` を導けないことを示すための抽象的な対照例。
-/
def unlinkedSchedulerModel : Model ConcreteState where
  observe := observeConcrete
  step := fun s e obs t =>
    s = initial ∧ e = .schedule 4 ∧ obs = [] ∧ t = initial

def unlinkedSchedulerExecution : Execution unlinkedSchedulerModel where
  state _ := initial
  event _ := .schedule 4
  observations _ := []
  valid := by
    intro n
    exact ⟨rfl, rfl, rfl, rfl⟩

theorem unlinked_scheduler_eligible (n : Nat) :
    Eligible (unlinkedSchedulerExecution.project.state n) 4 := by
  simpa [Execution.project, unlinkedSchedulerExecution, unlinkedSchedulerModel] using before_eligible

/-- この対照実行では scheduler fairness の前提が実際に常時成立する。 -/
theorem unlinked_scheduler_fair : SchedulerFair unlinkedSchedulerExecution.project 4 := by
  intro n _
  exact ⟨n, Nat.le_refl n, rfl⟩

theorem unlinked_scheduler_eligible_until :
    EligibleUntilDispatch unlinkedSchedulerExecution.project 0 4 := by
  intro n _ _
  exact unlinked_scheduler_eligible n

theorem unlinked_scheduler_never_dispatches (n : Nat) :
    ¬ DispatchAt unlinkedSchedulerExecution.project n 4 := by
  rintro ⟨attempt, observed⟩
  simp [Execution.project, unlinkedSchedulerExecution] at observed

/--
`SchedulerFair` が有効でも選択後進行がなければ hold 対象外通知は配信されない。
この対照モデルは `ScheduledDispatches` を満たさず、TS の到達可能性は主張しない。
-/
theorem fair_selection_without_progress_not_delivered :
    ¬ HoldExemptDelivered (projectedStep unlinkedSchedulerModel) := by
  intro delivered
  have pending : Pending (unlinkedSchedulerExecution.project.state 0) 4 .permissionStall := by
    change Pending (observeConcrete initial) 4 .permissionStall
    unfold Pending observeConcrete initial
    decide +kernel
  have hold : (unlinkedSchedulerExecution.project.state 0).dispatchHold = true := by
    decide +kernel
  obtain ⟨n, _, dispatch⟩ := delivered
    unlinkedSchedulerExecution.project
    0 4
    unlinkedSchedulerExecution.project_valid
    hold
    pending
    unlinked_scheduler_eligible_until
    unlinked_scheduler_fair
  exact unlinked_scheduler_never_dispatches n dispatch

end Bridges.FairExecution
