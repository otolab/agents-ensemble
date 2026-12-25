import OperatorAgent.AgentModule.Flow

/-! # 内部 Flow と独立外形の局所対応

既存 Queue の証明と、実行・確認済み対象の内部記録から対象部分を導く。
External Agent 適合、開始／resume、応答提供、二環境の合成はこの定理の対象外。
-/
namespace OperatorAgent.AgentModule.Flow

open OperatorAgent.Harness
open OperatorAgent.Harness.Queue

/-- send 作用の射影に現れる組は元の作用列に存在する。 -/
theorem prepared_member {input effects call batch}
    (member : (call, batch) ∈ (observe input effects).prepared) :
    Effect.send call batch ∈ effects := by
  obtain ⟨effect, present, eq⟩ := List.mem_filterMap.mp member
  cases effect <;> simp_all [observe]

/-- Queue 経路の独立外形への対応。内部の全入力を外形には公開しない。 -/
theorem queue_guarantees (s : State p rules)
    (step : Queue.Step p s.core input effects next) :
    LocalGuarantees rules (view s) (observe input effects) (view (advance s step)) := by
  have boundary := Queue.boundary_step step
  have provenance := Queue.boundary_provenance s.reachable step
  constructor
  · intro r accepted
    cases input <;> simp_all [observe]
    exact provenance.accepted r rfl
  · intro r held
    exact Or.inl (Queue.request_retained step held)
  · intro call batch member
    exact boundary.1 call batch (prepared_member member)
  · intro call batch member r included
    exact provenance.sendIncludesHeld call batch (prepared_member member) r included
  · intro call batch member
    exact boundary.2.2.2.2.1 call batch (prepared_member member)
  · cases step <;> simp [observe]
  · intro call impossible; simp [observe] at impossible
  · intro call impossible; simp [observe] at impossible
  · intro call returned
    have eq : input = .returned call .unknown := by
      cases input <;> simp_all [observe]
    obtain ⟨pending, closed, ending, failed⟩ := boundary.2.1 call eq
    exact ⟨pending, closed, failed⟩
  · intro attempt checked impossible; simp [observe] at impossible
  · exact fun _ _ known => known

/-- Flow の各遷移は独立した局所保証を満たす。制御の適合は確認済み証拠から導く。 -/
theorem step_guarantees {s : State p rules} {event t}
    (step : Step p rules s event t) : LocalGuarantees rules (view s) event (view t) := by
  cases step with
  | queue s step _ _ => exact queue_guarantees s step
  | intent s intent fresh =>
    constructor <;> simp_all [view]
  | check s intent request checked held origin sameRef situation fits body fresh step =>
    exact queue_guarantees s step
  | control s attempt request certificate known body fresh step =>
    rename_i kind next
    have operation := Queue.boundary_operations step
    have active := (operation.control attempt request.ref certificate.value.target kind (by simp)).1
    constructor
    · simp
    · intro r held; exact Or.inl (Queue.request_retained step held)
    · simp
    · simp
    · simp
    · simp
    · simp
    · simp
    · simp
    · intro a c eq
      obtain ⟨rfl, rfl⟩ := Option.some.inj eq
      exact ⟨certificate.situation, certificate.fits,
        active,
        by simp [view, advance, Queue.put]⟩
    · intro a c old
      have different : a ≠ attempt := by intro eq; subst a; simp_all [view]
      simpa [view, advance, Queue.put, different] using old
  | execute s call record found fresh pending step =>
    constructor
    · simp
    · intro r held; exact Or.inl (Queue.request_retained step held)
    · simp
    · simp
    · simp
    · simp
    · intro target eq
      have same := Option.some.inj eq
      subst target
      exact ⟨by simp [view, found], by simp [view, fresh], by simp [view]⟩
    · intro target eq
      have same := Option.some.inj eq
      subst target
      exact pending
    · simp
    · simp
    · exact fun _ _ known => known

/-- 内部状態の射影を持つ外形。外形の定義側はこの内部モデルを import しない。 -/
def moduleInterface (p : Policy) (rules : Interpretation) : AgentModule.Interface where
  State := State p rules
  view := view
  initial s := ∃ previous, s = initial p rules previous
  step := Step p rules

/-- 具体 Flow による局所外形の充足。外形全体・実物適合の証明ではない。 -/
theorem satisfies (p : Policy) (rules : Interpretation) :
    AgentModule.Satisfies (moduleInterface p rules) rules :=
  ⟨fun s => Queue.reachable_safe s.reachable, fun step => step_guarantees step⟩

/-- モデル内の実発行は、出力で作った呼出しに相関し、同じ事象を二度実行しない。 -/
theorem execution_correlated {s : State p rules} {event t call}
    (step : Step p rules s event t) (executed : event.executed = some call) :
    (s.core.calls call).isSome = true ∧ s.executions call ≠ true ∧ t.executions call = true :=
  (step_guarantees step).executionKnown call executed

/-- モデル内実行の既知事実は、後続の局所遷移で消えない。 -/
theorem execution_retained {s : State p rules} {event t call}
    (step : Step p rules s event t) (known : s.executions call = true) :
    t.executions call = true := by
  cases step <;> try exact known
  case execute other record found fresh pending step =>
    simp only
    split <;> simp_all

/-- モデル内実行の知識は有限経路全体で保存される。 -/
theorem path_execution_retained {s t : State p rules} {call}
    (path : Path p rules s t) (known : s.executions call = true) : t.executions call = true := by
  induction path with
  | nil => exact known
  | cons first _ ih => exact ih (execution_retained first known)

/-- 実行後の任意の有限経路を挟んでも同じcallを再実行しない。 -/
theorem no_reexecution {s t : State p rules} {event u call}
    (path : Path p rules s t) (known : s.executions call = true)
    (step : Step p rules t event u) : event.executed ≠ some call := by
  intro repeated
  exact ((step_guarantees step).executionKnown call repeated).2.1
    (path_execution_retained path known)

/-- 具体化済み制御は固定した元意図・評価状況へ適合する。 -/
theorem control_matches {s : State p rules} {event t attempt checked}
    (step : Step p rules s event t) (controlled : event.controlled = some (attempt, checked)) :
    checked.situation = rules.evaluation checked.intent ∧
    rules.meaning checked.intent.value checked.situation checked.target := by
  have guarantee := (step_guarantees step).controlMatches attempt checked controlled
  exact ⟨guarantee.1, guarantee.2.1⟩

end OperatorAgent.AgentModule.Flow
