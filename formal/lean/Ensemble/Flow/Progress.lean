import Ensemble.Flow.Properties

/-! # Flow の進行と公平性の性質

旧 Flow の理想状態・遷移に関する条件付きの進行性質を整理する受け皿。
当初 `Bridges/ConcreteTrace.lean` の `fair_eventually_dispatched`、
`scheduled_implies_hold_exempt`、`scheduled_implies_reconnect_resumes`、
`continuously_eligible_without_selection_not_fair` などが対応候補だった。
一般時相補題 `concrete_fair_eventually_dispatched` もここに保持するが、Flow 固有ではない。
具体モデルの射影、実 scheduler の公平性や runtime の進行保証はここに仮定しない。
公開名の互換性のため namespace は `Bridges.ConcreteTrace` を維持する。
具体射影の残作業と配置判断は `Bridges/PLACEMENT.md` に記す。
-/

namespace Bridges.ConcreteTrace

open Ensemble.Flow
open Ensemble.Vocabulary

/-- 具体実行上、選択と dispatch を別時点に置く場合の直接的な進行条件。
    選択の弱公平性に加え、対象が可能な時の選択が後の dispatch に至る
    という独立の仮定を要する。この定理は合成モデルが仮定を満たすとは主張しない。 -/
theorem concrete_fair_eventually_dispatched
    (eligible selected dispatched : Nat → Prop) (n : Nat)
    (untilDispatch : ∀ m, n ≤ m → (∀ k, n ≤ k → k < m → ¬ dispatched k) → eligible m)
    (fair : ∀ j, (∀ m, j ≤ m → eligible m) → ∃ m, j ≤ m ∧ selected m)
    (selectionProgress : ∀ m, n ≤ m → eligible m → selected m →
      ∃ k, m ≤ k ∧ dispatched k) :
    ∃ k, n ≤ k ∧ dispatched k := by
  classical
  apply Classical.byContradiction
  intro missing
  have noDispatch : ∀ k, n ≤ k → ¬ dispatched k := by
    intro k hk hd
    exact missing ⟨k, hk, hd⟩
  have always : ∀ m, n ≤ m → eligible m := by
    intro m hm
    exact untilDispatch m hm (fun k hk _ => noDispatch k hk)
  obtain ⟨m, hm, choice⟩ := fair n always
  obtain ⟨k, hmk, delivered⟩ := selectionProgress m hm (always m hm) choice
  exact noDispatch k (Nat.le_trans hm hmk) delivered

/-- lease の異なる二つの抽象状態を、状態不変の stutter としては扱えない。 -/
theorem different_lease_not_stutter (s t : State) (h : s.lease ≠ t.lease) : s ≠ t := by
  intro equal
  exact h (congrArg State.lease equal)

/-- 選択時の配信と弱公平性から、継続して可能な項目の最終配信が従う。 -/
theorem fair_eventually_dispatched (step : Transition) (scheduled : ScheduledDispatches step)
    (run : Ensemble.Flow.Execution) (n : Nat) (id : EventId)
    (valid : ValidExecution step run) (eligible : EligibleUntilDispatch run n id)
    (fair : SchedulerFair run id) : ∃ m, n ≤ m ∧ DispatchAt run m id := by
  classical
  apply Classical.byContradiction
  intro h
  have noDispatch : ∀ k, n ≤ k → ¬ DispatchAt run k id := by
    intro k hk hd
    exact h ⟨k, hk, hd⟩
  have alwaysEligible : ∀ m, n ≤ m → Eligible (run.state m) id := by
    intro m hm
    exact eligible m hm (fun k hk _ => noDispatch k hk)
  obtain ⟨m, hm, chosen⟩ := fair n alwaysEligible
  have hstep := valid m
  rw [chosen] at hstep
  obtain ⟨attempt, observed⟩ := scheduled (run.state m) (run.state (m + 1))
    id (run.observations m) (alwaysEligible m hm) hstep
  exact noDispatch m hm ⟨attempt, observed⟩

/--
抽象上ずっと選択可能な項目について、選択が現れない無限列は弱公平ではない。
具体側が無限に待機できること自体や、その列の到達可能性はこの定理に含まれない。
-/
theorem continuously_eligible_without_selection_not_fair
    (run : Ensemble.Flow.Execution) (n : Nat) (id : EventId)
    (eligible : ∀ m, n ≤ m → Eligible (run.state m) id)
    (notSelected : ∀ m, n ≤ m → run.event m ≠ .schedule id) :
    ¬ SchedulerFair run id := by
  intro fair
  obtain ⟨m, hm, selected⟩ := fair n eligible
  exact notSelected m hm selected

/-- 選択時に配信するモデルは、仕様の hold 対象外通知の配信性を満たす。 -/
theorem scheduled_implies_hold_exempt (step : Transition) (scheduled : ScheduledDispatches step) :
    HoldExemptDelivered step := by
  intro run n id valid _ _ eligible fair
  exact fair_eventually_dispatched step scheduled run n id valid eligible fair

/-- 選択時に配信するモデルは、仕様の reconnect 後の配信性を満たす。 -/
theorem scheduled_implies_reconnect_resumes (step : Transition) (scheduled : ScheduledDispatches step) :
    ReconnectResumes step := by
  intro run n id valid _ eligible fair
  exact fair_eventually_dispatched step scheduled run (n + 1) id valid eligible fair

end Bridges.ConcreteTrace
