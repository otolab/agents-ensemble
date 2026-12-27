import Ensemble.NormalShutdownResume.Vocabulary

/-! # 所有資源の外形

一資源の登録・開始・停止と、現在所有する資源の停止判定を局所的に扱う。
停止要求と登録の順序を制限せず、資源の生成や停止の必達は述べない。 -/
namespace Ensemble.Core.NormalShutdownResume.Resources

open Ensemble.NormalShutdownResume

/-- 各資源の所有と状態。未所有を停止済み process と混同しない。 -/
structure State where
  status : Resource → ResourceState

/-- 新鮮な process の資源は未所有または稼働中で、旧 process の停止済み資源ではない。 -/
def Initial (s : State) : Prop := ∀ r, s.status r = .absent ∨ s.status r = .running

/-- conductor が未所有の資源状態も初期観測として許される。 -/
theorem initial_can_be_absent :
    ∃ s, Initial s ∧ s.status .conductor = .absent :=
  ⟨⟨fun _ => .absent⟩, fun _ => Or.inl rfl, rfl⟩

/-- 登録・再始動・停止は対象の前状態に基づく別操作である。 -/
inductive Event where
  | register (resource : Resource) | start (resource : Resource) | stop (resource : Resource)
  deriving DecidableEq, Repr

/-- 対象以外を変えずに行う一資源操作。 -/
inductive Step : State → Event → State → Prop where
  | register (s : State) (r : Resource) (absent : s.status r = .absent) :
      Step s (.register r) ⟨update s.status r .running⟩
  | start (s : State) (r : Resource) (stopped : s.status r = .stopped) :
      Step s (.start r) ⟨update s.status r .running⟩
  | stop (s : State) (r : Resource) (running : s.status r = .running) :
      Step s (.stop r) ⟨update s.status r .stopped⟩

/-- 現時点の各資源は未所有か停止済み。停止要求時の snapshot ではない。 -/
def Quiescent (s : State) : Prop :=
  ∀ r, s.status r = .absent ∨ s.status r = .stopped

/-- 異なる資源の状態は一資源操作で不変。 -/
theorem other_unchanged {s t : State} {r other : Resource} {e : Event}
    (different : other ≠ r)
    (step : Step s e t)
    (target : e = .register r ∨ e = .start r ∨ e = .stop r) :
    t.status other = s.status other := by
  cases step <;> simp_all [update]

/-- 登録は未所有資源を稼働状態にする。 -/
theorem registered {s t : State} {r : Resource} (step : Step s (.register r) t) :
    s.status r = .absent ∧ t.status r = .running := by
  cases step
  simp_all [update]

/-- 再始動は停止済み資源を稼働状態にする。 -/
theorem started {s t : State} {r : Resource} (step : Step s (.start r) t) :
    s.status r = .stopped ∧ t.status r = .running := by
  cases step
  simp_all [update]

/-- 停止は稼働中の所有資源を停止済みにする。 -/
theorem stopped {s t : State} {r : Resource} (step : Step s (.stop r) t) :
    s.status r = .running ∧ t.status r = .stopped := by
  cases step
  simp_all [update]

/-- 静止した状態には稼働中の資源がない。 -/
theorem quiescent_no_running {s : State} (ready : Quiescent s) :
    ∀ r, s.status r = .running → False := by
  intro r running
  rcases ready r with absent | stopped <;> simp_all

/-- 現在の状態を列挙するため、新規登録後は静止状態ではない。 -/
theorem registration_breaks_quiescence {s t : State} {r : Resource}
    (step : Step s (.register r) t) : ¬ Quiescent t := by
  intro ready
  exact quiescent_no_running ready r (registered step).2

/-- 未所有の lazy 資源は停止済み資源でない。 -/
theorem absent_not_stopped {s : State} {r : Resource} (absent : s.status r = .absent) :
    s.status r ≠ .stopped := by
  rw [absent]
  decide

end Ensemble.Core.NormalShutdownResume.Resources
