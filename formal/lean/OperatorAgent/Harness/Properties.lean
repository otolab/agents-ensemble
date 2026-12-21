import OperatorAgent.Harness.Interface
import OperatorAgent.Harness.Machine

/-! # 新状態機械の主要性質と初回の外形対応

旧 Interface の公理的保証からの帰結と、新 Step の保存証明を区別する。
ここでは実観測の相関・生通知数・実対象適合・配送や実保存を証明しない。
-/
namespace OperatorAgent.Harness.Queue

/-- 未終結 send は高々一つ。制御試行の数や未返却とは独立。 -/
def Serial (s : State) : Prop :=
  ∀ a b, Active s a → Active s b → a = b

/-- 到達性から得る補助不変条件。failed と未終結の組を新規開始からは作らない。 -/
def Safe (s : State) : Prop :=
  Serial s ∧ (s.previous = .failed → ∀ ref, ¬ Active s ref)

/-- 一参照の更新による未終結の変化。 -/
theorem active_update (s : State) (ref : Ref) (call : Call) (other : Ref) :
    Active (updateCall s ref call) other ↔
      (other = ref ∧ call.ending = none) ∨ (other ≠ ref ∧ Active s other) := by
  by_cases h : other = ref
  · subst other; simp [Active, updateCall, put]
  · simp [Active, updateCall, put, h]

/-- 発行・引渡し観測は対象の終結知識を変えない。 -/
theorem active_observation (s : State) (ref : Ref) (old new : Call)
    (found : s.calls ref = some old) (ending : new.ending = old.ending) (other : Ref) :
    Active (updateCall s ref new) other ↔ Active s other := by
  rw [active_update]
  by_cases h : other = ref
  · subst other; simp [Active, found, ending]
  · simp [h]

/-- 終結更新後は対象だけが未終結集合から除かれる。 -/
theorem active_finish (s : State) (ref : Ref) (call : Call) (ending : Ending)
    (previous : Previous) (other : Ref) :
    Active (finish s ref call ending previous) other ↔ other ≠ ref ∧ Active s other := by
  change Active (updateCall s ref { call with ending := some ending }) other ↔ _
  simp [active_update]

/-- 直列状態の未終結対象を閉じれば、他の未終結 send は残らない。 -/
theorem finish_no_active {s : State} (serial : Serial s) {ref call}
    (found : s.calls ref = some call) (unsettled : call.ending = none)
    (ending : Ending) (previous : Previous) :
    ∀ other, ¬ Active (finish s ref call ending previous) other := by
  intro other active
  obtain ⟨different, old⟩ := (active_finish s ref call ending previous other).mp active
  exact different (serial other ref old ⟨call, found, unsettled⟩)

/-- 終結時の局所更新関係を制約しなくても、対象一つを閉じる操作は Safe を保つ。 -/
theorem finish_safe {s : State} (safe : Safe s) {ref call}
    (found : s.calls ref = some call) (unsettled : call.ending = none)
    (ending : Ending) (previous : Previous) : Safe (finish s ref call ending previous) := by
  have empty := finish_no_active safe.1 found unsettled ending previous
  exact ⟨fun a _ ha _ => False.elim (empty a ha), fun _ => empty⟩

/-- same-ending の観測では Serial と failed 時の未終結不在が保存される。 -/
theorem observation_safe {s : State} (safe : Safe s) {ref old new}
    (found : s.calls ref = some old) (ending : new.ending = old.ending) :
    Safe (updateCall s ref new) := by
  have same := active_observation s ref old new found ending
  exact ⟨fun a b ha hb => safe.1 a b ((same a).mp ha) ((same b).mp hb),
    fun failed ref active => safe.2 failed ref ((same ref).mp active)⟩

/-- 各 Step は主要不変条件を保存する。非正常結果の局所更新に新しい政策を足さない。 -/
theorem step_safe {p s input effects t} (safe : Safe s) (step : Step p s input effects t) :
    Safe t := by
  cases step with
  | accept => exact safe
  | prioritize => exact safe
  | send ref batch ready =>
      constructor
      · intro a b ha hb
        have only : ∀ x, Active (updateCall s ref ⟨batch, false, false, none⟩) x → x = ref := by
          intro x hx
          rcases (active_update s ref _ x).mp hx with h | h
          · exact h.1
          · exact False.elim (ready.2.2.2.1 x h.2)
        exact (only a ha).trans (only b hb).symm
      · intro failed
        exact False.elim (ready.2.1 failed)
  | issued _ _ found => exact observation_safe safe found rfl
  | handoff _ _ found _ => exact observation_safe safe found rfl
  | unknown _ _ found unsettled => exact finish_safe safe found unsettled _ _
  | returned _ _ _ _ found unsettled _ _ => exact finish_safe safe found unsettled _ _
  | resumed _ _ _ found unsettled => exact finish_safe safe found unsettled _ _
  | control => exact safe
  | controlReturned => exact safe
  | resumeFailed => exact safe

/-- 空からの到達状態は直列性と補助不変条件を満たす。復元状態の証明ではない。 -/
theorem reachable_safe {p s} (reachable : Reachable p s) : Safe s := by
  induction reachable with
  | initial previous => simp [Safe, Serial, Active, initial]
  | next _ step ih => exact step_safe ih step

/-- 新 Step の到達状態で send が重ならない。旧 serialAcrossRun の適用ではない。 -/
theorem reachable_serial {p s} (reachable : Reachable p s) : Serial s :=
  (reachable_safe reachable).1

/-- send 出力は反映前状態の未終結不在・failed 不在・停止不在を要求する。 -/
theorem send_guard {p s input effects t ref batch} (step : Step p s input effects t)
    (output : Effect.send ref batch ∈ effects) :
    s.previous ≠ .failed ∧ s.stopped = false ∧ ∀ old, ¬ Active s old := by
  cases step <;> simp_all
  rename_i ready
  exact ⟨ready.2.1, ready.2.2.1, ready.2.2.2.1⟩

/-- 直接 unknown は終結・結果記録・failed を同じ遷移で反映する。 -/
theorem unknown_atomic {p s effects t ref} (step : Step p s (.returned ref .unknown) effects t) :
    Active s ref ∧ ¬ Active t ref ∧
    (∃ call, t.calls ref = some call ∧ call.ending = some (.returned .unknown)) ∧
    t.previous = .failed := by
  cases step with
  | unknown ref call found unsettled =>
      refine ⟨⟨call, found, unsettled⟩, ?_, ?_, rfl⟩
      · simp [active_finish]
      · exact ⟨{ call with ending := some (.returned .unknown) },
          by simp [finish, updateCall, put], rfl⟩
  | returned _ _ _ _ _ _ known _ => exact False.elim (known rfl)

/-- unknown 直後の次 send は不可能。終結だけ先に反映する隙間はない。 -/
theorem unknown_forbids_send {p s effects t ref input outputs u next batch}
    (step : Step p s (.returned ref .unknown) effects t)
    (following : Step p t input outputs u) : Effect.send next batch ∉ outputs := by
  intro output
  exact (send_guard following output).1 (unknown_atomic step).2.2.2

/-- resume は対象終結と記録有無を同時反映し、三状態は不変。 -/
theorem resume_atomic {p s effects t ref recorded}
    (step : Step p s (.resumed ref recorded) effects t) :
    Active s ref ∧ ¬ Active t ref ∧
    (∃ call, t.calls ref = some call ∧ call.ending = some (.resumed recorded)) ∧
    t.previous = s.previous := by
  cases step with
  | resumed ref call recorded found unsettled =>
      refine ⟨⟨call, found, unsettled⟩, ?_, ?_, rfl⟩
      · simp [active_finish]
      · exact ⟨{ call with ending := some (.resumed recorded) },
          by simp [finish, updateCall, put], rfl⟩

/-- 対象結果の再反映の入力には未終結が必要。未知の「受理」で unknown を免除しない。 -/
theorem result_requires_active {p s input effects t ref} (step : Step p s input effects t)
    (result : (∃ value, input = .returned ref value) ∨
      (∃ recorded, input = .resumed ref recorded)) : Active s ref := by
  rcases result with ⟨value, rfl⟩ | ⟨recorded, rfl⟩
  · cases step <;> exact ⟨_, by assumption, by assumption⟩
  · exact (resume_atomic step).1

/-- 終結は同じ occurrence で以後消えない。生通知が届かないという主張ではない。 -/
theorem ending_retained {p s input effects t ref call}
    (step : Step p s input effects t) (found : s.calls ref = some call)
    (ended : call.ending ≠ none) :
    ∃ next, t.calls ref = some next ∧ next.ending = call.ending := by
  cases step with
  | accept => exact ⟨call, found, rfl⟩
  | prioritize => exact ⟨call, found, rfl⟩
  | send target batch ready =>
      have ne : ref ≠ target := by intro h; subst target; simp_all [CanSend]
      exact ⟨call, by simpa [updateCall, put, ne] using found, rfl⟩
  | issued target old oldFound =>
      by_cases h : ref = target
      · subst target; have eq := Option.some.inj (found.symm.trans oldFound); subst old
        exact ⟨{ call with issued := true }, by simp [updateCall, put], rfl⟩
      · exact ⟨call, by simpa [updateCall, put, h] using found, rfl⟩
  | handoff target old oldFound _ =>
      by_cases h : ref = target
      · subst target; have eq := Option.some.inj (found.symm.trans oldFound); subst old
        exact ⟨{ call with handed := true }, by simp [updateCall, put], rfl⟩
      · exact ⟨call, by simpa [updateCall, put, h] using found, rfl⟩
  | unknown target old oldFound unsettled =>
      have ne : ref ≠ target := by
        intro h; subst target; have eq := Option.some.inj (found.symm.trans oldFound)
        subst old; exact ended unsettled
      exact ⟨call, by simpa [finish, updateCall, put, ne] using found, rfl⟩
  | returned target old _ _ oldFound unsettled _ _ =>
      have ne : ref ≠ target := by
        intro h; subst target; have eq := Option.some.inj (found.symm.trans oldFound)
        subst old; exact ended unsettled
      exact ⟨call, by simpa [finish, updateCall, put, ne] using found, rfl⟩
  | resumed target old _ oldFound unsettled =>
      have ne : ref ≠ target := by
        intro h; subst target; have eq := Option.some.inj (found.symm.trans oldFound)
        subst old; exact ended unsettled
      exact ⟨call, by simpa [finish, updateCall, put, ne] using found, rfl⟩
  | control => exact ⟨call, found, rfl⟩
  | controlReturned => exact ⟨call, found, rfl⟩
  | resumeFailed => exact ⟨call, found, rfl⟩

/-- 同じ固定 Policy の有限列。内部論理列であり、通知や履歴保存の必達ではない。 -/
inductive Path (p : Policy) : State → State → Prop where
  | nil (s : State) : Path p s s
  | next {s u t input effects} : Path p s u → Step p u input effects t → Path p s t

/-- 一度終結した occurrence の終結知識は、この初回の任意の後続列でも消えない。 -/
theorem ending_across_path {p s t ref call} (path : Path p s t)
    (found : s.calls ref = some call) (ended : call.ending ≠ none) :
    ∃ next, t.calls ref = some next ∧ next.ending = call.ending := by
  induction path with
  | nil => exact ⟨call, found, rfl⟩
  | next _ step ih =>
      obtain ⟨mid, midFound, same⟩ := ih
      obtain ⟨last, lastFound, lastSame⟩ := ending_retained step midFound (by simpa [same] using ended)
      exact ⟨last, lastFound, lastSame.trans same⟩

/-- 終結後の任意列を経ても、同じ send の新規結果を二度反映する Step はない。 -/
theorem no_second_result {p s t ref call input effects u} (path : Path p s t)
    (found : s.calls ref = some call) (ended : call.ending ≠ none)
    (result : (∃ value, input = .returned ref value) ∨
      (∃ recorded, input = .resumed ref recorded)) : ¬ Step p t input effects u := by
  intro step
  obtain ⟨last, lastFound, same⟩ := ending_across_path path found ended
  obtain ⟨active, activeFound, notEnded⟩ := result_requires_active step result
  have eq := Option.some.inj (lastFound.symm.trans activeFound)
  subst active
  exact ended (same.symm.trans notEnded)

/-- 根拠付き報告の候補は同じ呼出し・Batch 包含に限定する。Batch 内個別 ack ではない。 -/
def HandoffSupported (s : State) (ref : Ref) (request : Request) : Prop :=
  ∃ call, s.calls ref = some call ∧ call.issued = true ∧ call.handed = true ∧ request ∈ call.batch

/-- 任意状態でも、返却以外の各遷移は previous を保存する。 -/
theorem previous_preserved {p s input effects t} (step : Step p s input effects t)
    (notReturn : ∀ ref result, input ≠ .returned ref result) : t.previous = s.previous := by
  cases step <;> try rfl
  all_goals exact False.elim (notReturn _ _ rfl)

/-- 到達状態で failed なら、未終結返却による無根拠解除も起こらない。
任意初期／復元状態には Safe の条件が別途必要で、局所更新関係を制限しない。 -/
theorem failed_retained {p s input effects t} (safe : Safe s)
    (step : Step p s input effects t) (failed : s.previous = .failed) : t.previous = .failed := by
  cases step <;> try exact failed
  all_goals exact False.elim (safe.2 failed _ ⟨_, by assumption, by assumption⟩)

/-- より優先の適格入力を落とした選択は send ガードを満たさない。 -/
theorem priority_selection {p s ref batch high low}
    (ready : CanSend p s ref batch) (held : high ∈ s.requests) (selected : low ∈ batch)
    (priority : Ahead s high.ref low.ref)
    (eligible : Eligible p s high) : high ∈ batch :=
  ready.2.2.2.2.2.2.2 high low held selected priority eligible

/-- 受付済み要求の内容・属性・単位は、今回の全遷移で保持される。 -/
theorem request_retained {p s input effects t request}
    (step : Step p s input effects t) (held : request ∈ s.requests) : request ∈ t.requests := by
  cases step with
  | accept => exact List.mem_append_left _ held
  | prioritize => exact held
  | send => exact held
  | issued => exact held
  | handoff => exact held
  | unknown => exact held
  | returned => exact held
  | resumed => exact held
  | control => exact held
  | controlReturned => exact held
  | resumeFailed => exact held

/-- 受付単位の参照が重複しないこと。内容の一致は排除しない。 -/
def DistinctRequests (s : State) : Prop := (s.requests.map Request.ref).Nodup

/-- fresh ガードと保持だけから受付単位の一回性を保存する。 -/
theorem distinct_requests_step {p s input effects t} (distinct : DistinctRequests s)
    (step : Step p s input effects t) : DistinctRequests t := by
  cases step with
  | accept r fresh =>
      simp only [DistinctRequests, List.map_append, List.map_cons, List.map_nil,
        List.nodup_append, List.nodup_cons, List.not_mem_nil, not_false_eq_true, List.nodup_nil,
        and_self]
      refine ⟨distinct, trivial, ?_⟩
      intro ref member other singleton same
      obtain ⟨request, held, eq⟩ := List.mem_map.mp member
      have target : other = r.ref := by simpa using singleton
      exact fresh request held (eq.trans (same.trans target))
  | prioritize => exact distinct
  | send => exact distinct
  | issued => exact distinct
  | handoff => exact distinct
  | unknown => exact distinct
  | returned => exact distinct
  | resumed => exact distinct
  | control => exact distinct
  | controlReturned => exact distinct
  | resumeFailed => exact distinct

/-- 新規開始からは同内容でも受付単位を取り違えない。復元の整合は別条件。 -/
theorem reachable_distinct_requests {p s} (reachable : Reachable p s) : DistinctRequests s := by
  induction reachable with
  | initial => simp [DistinctRequests, initial]
  | next _ step ih => exact distinct_requests_step ih step

/-- 古い制御の返却は元対象のまま記録し、send 記録と previous を変更しない。 -/
theorem control_return_frame {p s effects t ref}
    (step : Step p s (.controlReturned ref) effects t) :
    t.calls = s.calls ∧ t.previous = s.previous ∧
    ∃ before after, s.controls ref = some before ∧ t.controls ref = some after ∧
      after.request = before.request ∧ after.target = before.target ∧
      after.kind = before.kind ∧ after.returned = true := by
  cases step with
  | controlReturned ref c found _ =>
      exact ⟨rfl, rfl, c, { c with returned := true }, found, by simp [put], rfl, rfl, rfl, rfl⟩

/-- 停止理由は初回のどの遷移でも勝手に解除しない。人の回復操作は次の区切り。 -/
theorem stopped_retained {p s input effects t} (step : Step p s input effects t)
    (stopped : s.stopped = true) : t.stopped = true := by
  cases step <;> first | exact stopped | rfl

/-- 新機械から独立した外形の観測への射影。 -/
def view (s : State) : View where
  previous := s.previous
  unsettled := Active s
  ending := fun ref => (s.calls ref).bind Call.ending
  stopped := s.stopped = true

/-- 初回の四つの境界条件の具体充足。全外形への詳細化ではない。 -/
theorem boundary_step {p s input effects t} (step : Step p s input effects t) :
    BoundaryStep (view s) input effects (view t) := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro ref batch output
    obtain ⟨failed, stopped, serial⟩ := send_guard step output
    exact ⟨failed, by simp [view, stopped], serial⟩
  · intro ref eq; subst input
    obtain ⟨active, closed, ⟨call, found, ending⟩, previous⟩ := unknown_atomic step
    exact ⟨active, closed, by simp [view, found, ending], previous⟩
  · intro ref recorded eq; subst input
    obtain ⟨active, closed, ⟨call, found, ending⟩, previous⟩ := resume_atomic step
    exact ⟨active, closed, by simp [view, found, ending], previous⟩
  · intro eq; subst input; cases step; exact ⟨rfl, by simp⟩

end OperatorAgent.Harness.Queue
