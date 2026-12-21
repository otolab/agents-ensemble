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

/-- fresh な send 記録の作成は、操作由来の有無によらず Safe を保存する。 -/
theorem new_call_safe {p s ref batch} (ready : CanSend p s ref batch) (origins : List Ref) :
    Safe (updateCall s ref ⟨batch, false, false, none, origins⟩) := by
  refine ⟨?_, fun failed => False.elim (ready.2.1 failed)⟩
  have only : ∀ x, Active (updateCall s ref ⟨batch, false, false, none, origins⟩) x → x = ref := by
    intro x hx
    rcases (active_update s ref _ x).mp hx with h | h
    · exact h.1
    · exact False.elim (ready.2.2.2.1 x h.2)
  exact fun a b ha hb => (only a ha).trans (only b hb).symm

/-- 各 Step は主要不変条件を保存する。非正常結果の局所更新に新しい政策を足さない。 -/
theorem step_safe {p s input effects t} (safe : Safe s) (step : Step p s input effects t) :
    Safe t := by
  cases step with
  | send _ _ ready => exact new_call_safe ready []
  | sendFor _ _ _ ready _ => exact new_call_safe ready _
  | issued _ _ found => exact observation_safe safe found rfl
  | handoff _ _ found => exact observation_safe safe found rfl
  | unknown _ _ found unsettled => exact finish_safe safe found unsettled _ _
  | returned _ _ _ _ found unsettled _ _ => exact finish_safe safe found unsettled _ _
  | resumed _ _ _ found unsettled => exact finish_safe safe found unsettled _ _
  | _ => exact safe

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
  all_goals exact ⟨(by assumption : CanSend p s _ _).2.1,
    (by assumption : CanSend p s _ _).2.2.1, (by assumption : CanSend p s _ _).2.2.2.1⟩

/-- どちらの send 入口でも保持/優先/局所投入条件を通る。 -/
theorem send_selection {p s input effects t ref batch} (step : Step p s input effects t)
    (output : Effect.send ref batch ∈ effects) : Selection p s batch := by
  cases step <;> simp_all
  all_goals exact (by assumption : CanSend p s _ _).2.2.2.2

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
  | report => exact ⟨call, found, rfl⟩
  | sendFor _ target batch ready _ =>
      have ne : ref ≠ target := by intro h; subst target; simp_all [CanSend]
      exact ⟨call, by simpa [updateCall, put, ne] using found, rfl⟩
  | planControl => exact ⟨call, found, rfl⟩
  | withdraw => exact ⟨call, found, rfl⟩
  | send target batch ready =>
      have ne : ref ≠ target := by intro h; subst target; simp_all [CanSend]
      exact ⟨call, by simpa [updateCall, put, ne] using found, rfl⟩
  | issued target old oldFound =>
      by_cases h : ref = target
      · subst target; have eq := Option.some.inj (found.symm.trans oldFound); subst old
        exact ⟨{ call with issued := true }, by simp [updateCall, put], rfl⟩
      · exact ⟨call, by simpa [updateCall, put, h] using found, rfl⟩
  | handoff target old oldFound =>
      by_cases h : ref = target
      · subst target; have eq := Option.some.inj (found.symm.trans oldFound); subst old
        exact ⟨{ call with issued := true, handed := true }, by simp [updateCall, put], rfl⟩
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
  | sendFor => exact held
  | planControl => exact held
  | withdraw => exact held
  | send => exact held
  | issued => exact held
  | handoff => exact held
  | report => exact held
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
  | accept r fresh _ =>
      simp only [DistinctRequests, List.map_append, List.map_cons, List.map_nil,
        List.nodup_append, List.nodup_cons, List.not_mem_nil, not_false_eq_true, List.nodup_nil,
        and_self]
      refine ⟨distinct, trivial, ?_⟩
      intro ref member other singleton same
      obtain ⟨request, held, eq⟩ := List.mem_map.mp member
      have target : other = r.ref := by simpa using singleton
      exact fresh request held (eq.trans (same.trans target))
  | prioritize => exact distinct
  | sendFor => exact distinct
  | planControl => exact distinct
  | withdraw => exact distinct
  | send => exact distinct
  | issued => exact distinct
  | handoff => exact distinct
  | report => exact distinct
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

/-- 選択受付を含む現在の遷移は停止を解除しない。回復未記述は永久停止の外形契約ではない。 -/
theorem stopped_retained {p s input effects t} (step : Step p s input effects t)
    (stopped : s.stopped = true) : t.stopped = true := by
  cases step <;> first | exact stopped | rfl

/-- 新機械から独立した外形の観測への射影。 -/
def view (s : State) : View where
  previous := s.previous
  unsettled := Active s
  ending := fun ref => (s.calls ref).bind Call.ending
  stopped := s.stopped = true
  held := fun request => request ∈ s.requests
  included := fun ref request => ∃ call, s.calls ref = some call ∧ request ∈ call.batch
  handoffKnown := fun ref => ∃ call, s.calls ref = some call ∧ call.issued = true ∧ call.handed = true
  controlOrigin := fun ref => (s.controls ref).map (fun c => (c.request, c.target, c.kind))
  operationOrigins := fun ref => (s.calls ref).map Call.operationOrigins
  planned := fun ref => ref ∈ s.planned
  firstPriority := fun ref => s.priority.head? = some ref

/-- send 作用出力で同じ call が直ちに未終結になる。実発行通知の先着は要らない。 -/
theorem send_active {p s input effects t ref batch} (step : Step p s input effects t)
    (output : Effect.send ref batch ∈ effects) : Active t ref := by
  cases step <;> simp_all [Active, updateCall, put]

/-- 旧未終結を解くのは同じ call の返却/resume だけで、終結内容もその入力と一致する。
任意の Step に成り立ち、Safe/到達性を新前提にしない。全記録の frame ではない。 -/
theorem settlement_has_cause {p s input effects t ref} (step : Step p s input effects t)
    (active : Active s ref) (closed : ¬ Active t ref) :
    (∃ result, input = .returned ref result ∧ (view t).ending ref = some (.returned result)) ∨
    ∃ recorded, input = .resumed ref recorded ∧ (view t).ending ref = some (.resumed recorded) := by
  have target {target : Ref} {call : Call} {ending : Ending} {previous : Previous}
      (closed : ¬ Active (finish s target call ending previous) ref) : ref = target := by
    by_cases same : ref = target
    · exact same
    · exact False.elim (closed ((active_finish s target call ending previous ref).mpr ⟨same, active⟩))
  cases step with
  | send _ _ ready => exact False.elim (ready.2.2.2.1 ref active)
  | sendFor _ _ _ ready _ => exact False.elim (ready.2.2.2.1 ref active)
  | issued callRef call found =>
      exact False.elim (closed ((active_observation s callRef call
        { call with issued := true } found rfl ref).mpr active))
  | handoff callRef call found =>
      exact False.elim (closed ((active_observation s callRef call
        { call with issued := true, handed := true } found rfl ref).mpr active))
  | unknown callRef call found _ =>
      have same := target closed
      subst callRef
      exact Or.inl ⟨.unknown, rfl, by simp [view, finish, updateCall, put]⟩
  | returned callRef call result previous found _ _ _ =>
      have same := target closed
      subst callRef
      exact Or.inl ⟨result, rfl, by simp [view, finish, updateCall, put]⟩
  | resumed callRef call recorded found _ =>
      have same := target closed
      subst callRef
      exact Or.inr ⟨recorded, rfl, by simp [view, finish, updateCall, put]⟩
  | accept => exact False.elim (closed active)
  | prioritize => exact False.elim (closed active)
  | planControl => exact False.elim (closed active)
  | withdraw => exact False.elim (closed active)
  | report => exact False.elim (closed active)
  | control => exact False.elim (closed active)
  | controlReturned => exact False.elim (closed active)
  | resumeFailed => exact False.elim (closed active)

/-- 各 Step の singleton/非 send 出力から、同値な重複も数えて send は高々一件。 -/
theorem send_count {p s input effects t} (step : Step p s input effects t) :
    effects.countP (fun effect => match effect with | .send _ _ => true | _ => false) ≤ 1 := by
  cases step <;> simp

/-- 既存四条件と、未終結/消去原因・列内 send 件数の具体充足。全外形の詳細化ではない。 -/
theorem boundary_step {p s input effects t} (step : Step p s input effects t) :
    BoundaryStep (view s) input effects (view t) := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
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
  · intro ref batch output; exact send_active step output
  · intro ref active closed; exact settlement_has_cause step active closed
  · exact send_count step

/-- 共通 Path は各 Step の入力/作用を含む。状態内の journal は増やさない。 -/
theorem path_origin {p s t} (path : Path p s t) (P : State → Prop)
    (absent : ¬ P s) (present : P t) :
    ∃ u v input effects, Path p s u ∧ Step p u input effects v ∧
      ¬ P u ∧ P v ∧ Path p v t := by
  classical
  induction path with
  | nil => exact False.elim (absent present)
  | @next u v input effects path step ih =>
      by_cases before : P u
      · obtain ⟨a, b, i, e, pre, birth, no, yes, post⟩ := ih before
        exact ⟨a, b, i, e, pre, birth, no, yes, .next post step⟩
      · exact ⟨u, v, input, effects, path, step, before, present, .nil _⟩

/-- 任意の Path に沿う保存をまとめる。用途別の重複履歴は作らない。 -/
theorem path_preserves {p s t} (path : Path p s t) (P : State → Prop)
    (keep : ∀ {u v input effects}, Step p u input effects v → P u → P v) (held : P s) : P t := by
  induction path with
  | nil => exact held
  | next _ step ih => exact keep step ih

/-- 新規到達性を、同じ Step と入力/作用を伴う共通 Path へ移す。 -/
theorem reachable_path {p s} (reachable : Reachable p s) :
    ∃ previous, Path p (initial previous) s := by
  induction reachable with
  | initial previous => exact ⟨previous, .nil _⟩
  | next _ step ih => obtain ⟨previous, path⟩ := ih; exact ⟨previous, .next path step⟩

/-- 記録更新が既知の事実を引き継ぐなら、その事実を更新前へ辿れる。 -/
theorem put_fact_back {f : Ref → Option α} {target ref : Ref} {old new : α} {P : α → Prop}
    (found : f target = some old)
    (present : ∃ value, put f target new ref = some value ∧ P value) (keep : P new → P old) :
    ∃ value, f ref = some value ∧ P value := by
  by_cases same : ref = target
  · subst ref
    obtain ⟨value, eq, fact⟩ := present
    have eq' : new = value := by simpa [put] using eq
    subst value
    exact ⟨old, found, keep fact⟩
  · simpa [put, same] using present

/-- 新たな Batch 対応を作れるのは、その call の send 作用出力だけ。 -/
theorem batch_birth {p s input effects t ref batch} (step : Step p s input effects t)
    (absent : ¬ ∃ c, s.calls ref = some c ∧ c.batch = batch)
    (present : ∃ c, t.calls ref = some c ∧ c.batch = batch) :
    IsSendInput input ref batch ∧ Effect.send ref batch ∈ effects := by
  cases step with
  | send target chosen ready =>
      by_cases same : ref = target
      · subst target
        have eq : chosen = batch := by simpa [updateCall, put] using present
        subst chosen; exact ⟨Or.inl rfl, by simp⟩
      · exact False.elim (absent (by simpa [updateCall, put, same] using present))
  | sendFor operation target chosen ready _ =>
      by_cases same : ref = target
      · subst target
        have eq : chosen = batch := by simpa [updateCall, put] using present
        subst chosen; exact ⟨Or.inr ⟨operation.ref, rfl⟩, by simp⟩
      · exact False.elim (absent (by simpa [updateCall, put, same] using present))
  | planControl => exact False.elim (absent present)
  | withdraw => exact False.elim (absent present)
  | issued _ _ found => exact False.elim (absent (put_fact_back found present id))
  | handoff _ _ found => exact False.elim (absent (put_fact_back found present id))
  | unknown _ _ found _ => exact False.elim (absent (put_fact_back found present id))
  | returned _ _ _ _ found _ _ _ => exact False.elim (absent (put_fact_back found present id))
  | resumed _ _ _ found _ => exact False.elim (absent (put_fact_back found present id))
  | accept => exact False.elim (absent present)
  | prioritize => exact False.elim (absent present)
  | report => exact False.elim (absent present)
  | control => exact False.elim (absent present)
  | controlReturned => exact False.elim (absent present)
  | resumeFailed => exact False.elim (absent present)

/-- Batch 全体の根拠知識が初めて生じるのは同じ call の handoff 観測。
独立した issued 通知の先着は必要条件でない。 -/
theorem handoff_birth {p s input effects t ref batch} (step : Step p s input effects t)
    (absent : ¬ ∃ c, s.calls ref = some c ∧ c.batch = batch ∧ c.handed = true)
    (present : ∃ c, t.calls ref = some c ∧ c.batch = batch ∧ c.handed = true) :
    input = .handoff ref ∧ ∃ c, s.calls ref = some c ∧ c.batch = batch := by
  cases step with
  | handoff target call found =>
      by_cases same : ref = target
      · subst target
        have eq : call.batch = batch := by simpa [updateCall, put] using present
        exact ⟨rfl, call, found, eq⟩
      · exact False.elim (absent (by simpa [updateCall, put, same] using present))
  | send target chosen _ =>
      by_cases same : ref = target
      · subst target; simp [updateCall, put] at present
      · exact False.elim (absent (by simpa [updateCall, put, same] using present))
  | sendFor _ target chosen _ _ =>
      by_cases same : ref = target
      · subst target; simp [updateCall, put] at present
      · exact False.elim (absent (by simpa [updateCall, put, same] using present))
  | planControl => exact False.elim (absent present)
  | withdraw => exact False.elim (absent present)
  | issued _ _ found => exact False.elim (absent (put_fact_back found present id))
  | unknown _ _ found _ => exact False.elim (absent (put_fact_back found present id))
  | returned _ _ _ _ found _ _ _ => exact False.elim (absent (put_fact_back found present id))
  | resumed _ _ _ found _ => exact False.elim (absent (put_fact_back found present id))
  | accept => exact False.elim (absent present)
  | prioritize => exact False.elim (absent present)
  | report => exact False.elim (absent present)
  | control => exact False.elim (absent present)
  | controlReturned => exact False.elim (absent present)
  | resumeFailed => exact False.elim (absent present)

/-- Batch の構成元には同一受付の先行 accept がある。内容一致だけでは足りない。 -/
theorem acceptance_origin {p previous s request} (path : Path p (initial previous) s)
    (held : request ∈ s.requests) :
    ∃ u v effects, Path p (initial previous) u ∧ Step p u (.accept request) effects v ∧ Path p v s := by
  obtain ⟨u, v, input, effects, pre, step, absent, present, post⟩ :=
    path_origin path (fun s => request ∈ s.requests) (by simp [initial]) held
  have inputEq : input = .accept request := by
    cases step <;> simp_all [updateCall, finish]
  subst input; exact ⟨u, v, effects, pre, step, post⟩

/-- 最終 call の同じ Batch は、先行する実際の send Step から生じた。 -/
theorem batch_origin {p previous s ref call} (path : Path p (initial previous) s)
    (found : s.calls ref = some call) :
    ∃ u v input, Path p (initial previous) u ∧
      Step p u input [.send ref call.batch] v ∧ IsSendInput input ref call.batch ∧ Path p v s := by
  obtain ⟨u, v, input, effects, pre, step, absent, present, post⟩ :=
    path_origin path (fun s => ∃ c, s.calls ref = some c ∧ c.batch = call.batch)
      (by simp [initial]) ⟨call, found, rfl⟩
  obtain ⟨eq, output⟩ := batch_birth step absent present
  have outputs : effects = [.send ref call.batch] := by cases step <;> simp_all
  exact ⟨u, v, input, pre, outputs ▸ step, eq, post⟩

/-- 報告作用が出るなら、同じ call の Batch 包含と根拠が既にある。 -/
theorem report_supported {p s input effects t ref requestRef}
    (step : Step p s input effects t) (output : Effect.report ref requestRef ∈ effects) :
    ∃ request, request.ref = requestRef ∧ HandoffSupported s ref request := by
  cases step <;> simp_all
  exact ⟨_, rfl, _, by assumption, by assumption, by assumption, by assumption⟩

/-- 別受付/別call/根拠欠落で対応がないとき、報告作用は出せない。 -/
theorem report_forbidden {p s input effects t ref requestRef}
    (step : Step p s input effects t)
    (unsupported : ¬ ∃ request, request.ref = requestRef ∧ HandoffSupported s ref request) :
    Effect.report ref requestRef ∉ effects := fun output => unsupported (report_supported step output)

/-- 受付→Batch 包含と send 出力→対応根拠→報告の厳密な順序。
同じ Path の分解であり、全履歴の実保存や公開は要求しない。 -/
theorem report_lineage {p previous s ref requestRef input effects t}
    (path : Path p (initial previous) s) (step : Step p s input effects t)
    (output : Effect.report ref requestRef ∈ effects) :
    ∃ request batch a b c d e f acceptEffects sendInput,
      request.ref = requestRef ∧ request ∈ batch ∧
      Path p (initial previous) a ∧ Step p a (.accept request) acceptEffects b ∧
      Path p b c ∧ Step p c sendInput [.send ref batch] d ∧ IsSendInput sendInput ref batch ∧
      Path p d e ∧ Step p e (.handoff ref) [] f ∧ Path p f s := by
  obtain ⟨request, requestEq, call, found, _, handed, member⟩ := report_supported step output
  obtain ⟨e, f, i, outputs, preHandoff, birth, absent, present, post⟩ :=
    path_origin path (fun s => ∃ c, s.calls ref = some c ∧ c.batch = call.batch ∧ c.handed = true)
      (by simp [initial]) ⟨call, found, rfl, handed⟩
  obtain ⟨eq, old, oldFound, sameBatch⟩ := handoff_birth birth absent present
  obtain ⟨c, d, sendInput, preSend, sendStep, sendKind, between⟩ := batch_origin preHandoff oldFound
  have held : request ∈ c.requests := by
    exact ((send_selection (ref := ref) sendStep (by simp)).2.2.1 request (sameBatch.symm ▸ member)).1
  obtain ⟨a, b, acceptEffects, preAccept, acceptStep, acceptedBeforeSend⟩ :=
    acceptance_origin preSend held
  have handoffStep : Step p e (.handoff ref) [] f := by
    subst i; cases birth; exact .handoff _ _ _ (by assumption)
  exact ⟨request, old.batch, a, b, c, d, e, f, acceptEffects, sendInput, requestEq,
    sameBatch.symm ▸ member, preAccept, acceptStep, acceptedBeforeSend, sendStep, sendKind,
    between, handoffStep, post⟩

/-- 試行の元意図・対象・種類。内部の returned フラグは外形の起源に含めない。 -/
def controlOrigin (c : ControlAttempt) : Ref × Ref × ControlKind := (c.request, c.target, c.kind)

/-- 新しい試行対応を作るのは、保持された制御要求からの fresh な出力だけ。 -/
theorem control_birth {p s input effects t ref origin} (step : Step p s input effects t)
    (absent : ¬ ∃ c, s.controls ref = some c ∧ controlOrigin c = origin)
    (present : ∃ c, t.controls ref = some c ∧ controlOrigin c = origin) :
    ∃ request, request ∈ s.requests ∧ request.ref = origin.1 ∧
      request.body = .control origin.2.1 origin.2.2 ∧ s.controls ref = none ∧
      input = .control ref request.ref ∧ Effect.control ref request.ref origin.2.1 origin.2.2 ∈ effects := by
  cases step with
  | control attempt request target kind held body fresh _ _ _ =>
      by_cases same : ref = attempt
      · subst attempt
        have eq : (request.ref, target, kind) = origin := by simpa [put, controlOrigin] using present
        subst origin; exact ⟨request, held, rfl, body, fresh, rfl, by simp⟩
      · exact False.elim (absent (by simpa [put, same] using present))
  | controlReturned _ _ found _ => exact False.elim (absent (put_fact_back found present id))
  | sendFor => exact False.elim (absent present)
  | planControl => exact False.elim (absent present)
  | withdraw => exact False.elim (absent present)
  | accept => exact False.elim (absent present)
  | prioritize => exact False.elim (absent present)
  | send => exact False.elim (absent present)
  | issued => exact False.elim (absent present)
  | handoff => exact False.elim (absent present)
  | report => exact False.elim (absent present)
  | unknown => exact False.elim (absent present)
  | returned => exact False.elim (absent present)
  | resumed => exact False.elim (absent present)
  | resumeFailed => exact False.elim (absent present)

/-- 試行記録は任意の Step で元意図/対象を失わず、再利用のため消えることもない。 -/
theorem control_origin_retained {p s input effects t ref c} (step : Step p s input effects t)
    (found : s.controls ref = some c) :
    ∃ next, t.controls ref = some next ∧ controlOrigin next = controlOrigin c := by
  cases step <;> try exact ⟨c, found, rfl⟩
  case control attempt request target kind held body fresh active _ _ =>
    have ne : ref ≠ attempt := by intro eq; subst attempt; simp_all
    exact ⟨c, by simpa [put, ne] using found, rfl⟩
  case controlReturned attempt old oldFound waiting =>
    by_cases same : ref = attempt
    · subst attempt
      have eq := Option.some.inj (found.symm.trans oldFound); subst old
      exact ⟨{ c with returned := true }, by simp [put], rfl⟩
    · exact ⟨c, by simpa [put, same] using found, rfl⟩

/-- 一度出力された同じ論理試行 occurrence は、任意の後続列でも再発行されない。
同じ要求からの別 occurrence の政策を禁止するものではない。 -/
theorem no_repeated_control {p s t ref c input effects u request target kind}
    (path : Path p s t) (found : s.controls ref = some c) (step : Step p t input effects u) :
    Effect.control ref request target kind ∉ effects := by
  have present : ∃ next, t.controls ref = some next ∧ controlOrigin next = controlOrigin c :=
    path_preserves path (fun s => ∃ next, s.controls ref = some next ∧ controlOrigin next = controlOrigin c)
      (fun step held => by
      obtain ⟨mid, midFound, same⟩ := held
      obtain ⟨next, nextFound, nextSame⟩ := control_origin_retained step midFound
      exact ⟨next, nextFound, nextSame.trans same⟩) ⟨c, found, rfl⟩
  intro output
  cases step <;> simp_all

/-- 遅い制御返却にも、同じ試行と元対象を作った先行要求受付/出力がある。 -/
theorem control_lineage {p previous s ref c} (path : Path p (initial previous) s)
    (found : s.controls ref = some c) :
    ∃ request a b u v effects,
      request.ref = c.request ∧ request.body = .control c.target c.kind ∧
      Path p (initial previous) a ∧ Step p a (.accept request) effects b ∧ Path p b u ∧
      s.controls ref = some c ∧
      Step p u (.control ref request.ref) [.control ref request.ref c.target c.kind] v ∧ Path p v s := by
  obtain ⟨u, v, input, outputs, pre, birth, absent, present, post⟩ :=
    path_origin path (fun s => ∃ next, s.controls ref = some next ∧ controlOrigin next = controlOrigin c)
      (by simp [initial]) ⟨c, found, rfl⟩
  obtain ⟨request, held, requestEq, body, _, inputEq, output⟩ := control_birth birth absent present
  obtain ⟨a, b, effects, preAccept, acceptStep, between⟩ := acceptance_origin pre held
  have issuedStep : Step p u (.control ref request.ref) [.control ref request.ref c.target c.kind] v := by
    have effectsEq : outputs = [.control ref request.ref c.target c.kind] := by
      cases birth <;> simp_all [controlOrigin]
    simpa only [inputEq, effectsEq] using birth
  exact ⟨request, a, b, u, v, effects, requestEq, body, preAccept, acceptStep, between,
    found, issuedStep, post⟩

/-- 最終 Batch に含まれる受付は先行 send のガード由来で、現在も保持される。 -/
theorem call_members_held {p previous s ref call request}
    (path : Path p (initial previous) s) (found : s.calls ref = some call)
    (member : request ∈ call.batch) : request ∈ s.requests := by
  obtain ⟨u, v, _, _, birth, _, post⟩ := batch_origin path found
  have held : request ∈ u.requests := by
    exact ((send_selection (ref := ref) birth (by simp)).2.2.1 request member).1
  exact path_preserves post (fun s => request ∈ s.requests)
    (fun step held => request_retained step held) (request_retained birth held)

/-- 既存四条件に加え、受付・報告・制御の独立した境界保証を新 Step が満たす。
報告の受付保持には到達性を明示し、任意の不整合な復元状態へ一般化しない。 -/
theorem boundary_provenance {p s input effects t} (reachable : Reachable p s)
    (step : Step p s input effects t) : ProvenanceGuarantees (view s) (view t) input effects := by
  constructor
  · intro request eq; subst input; cases step; simp [view]
  · exact fun request held => Or.inl (request_retained step held)
  · intro ref batch output request member
    cases step <;> simp_all
    all_goals
      rcases output with ⟨rfl, rfl⟩
      exact ⟨((by assumption : CanSend p s _ _).2.2.2.2.2.2.1 request member).1,
        by simpa [view, updateCall, put] using member⟩
  · intro ref requestRef output
    obtain ⟨request, eq, call, found, issued, handed, member⟩ := report_supported step output
    obtain ⟨previous, path⟩ := reachable_path reachable
    exact ⟨request, eq, call_members_held path found member,
      ⟨call, found, member⟩, ⟨call, found, issued, handed⟩⟩
  · intro ref requestRef target kind output
    cases step <;> simp_all
    rename_i attempt original target' kind' held body fresh active valid planned
    rcases output with ⟨rfl, rfl, rfl, rfl⟩
    exact ⟨original, held, rfl, body, by simp [view, fresh], by simp [view, put]⟩
  · intro ref origin known
    obtain ⟨c, found, same⟩ := Option.map_eq_some_iff.mp known
    obtain ⟨next, nextFound, originEq⟩ := control_origin_retained step found
    simpa [view, nextFound, controlOrigin, same] using congrArg some (originEq.trans same)
  · intro ref eq; subst input
    cases step with
    | controlReturned ref c found _ => simp [view, found, put]

/-- 操作指定入口は判断に用いた操作と全ガードを同じ call/作用へ固定する。 -/
theorem sendFor_atomic {p s effects t op ref batch}
    (step : Step p s (.sendFor op ref batch) effects t) :
    ∃ r, r.ref = op ∧ OperationReady s r batch ∧ CanSend p s ref batch ∧
      t = updateCall s ref ⟨batch, false, false, none, [op]⟩ ∧ effects = [.send ref batch] := by
  cases step; exact ⟨_, rfl, by assumption, by assumption, rfl, rfl⟩

/-- push の対象終結と元入力包含は、局所投入政策と独立な明示必要条件。 -/
theorem push_guard {s r batch input} (ready : OperationReady s r batch)
    (push : r.operation = .push input) :
    ∃ target call message, r.body = .control target .interrupt ∧
      s.calls target = some call ∧ call.ending ≠ none ∧ message ∈ s.requests ∧
      message.ref = input ∧ IsMessage message ∧ message ∈ batch := by
  simpa [OperationReady, push] using ready.2.2

/-- Esc は操作指定 send の選択原因にならない。別要求の独立 send は禁止しない。 -/
theorem escape_not_send {s r batch} (escape : r.operation = .escape) : ¬ OperationReady s r batch := by
  simp [OperationReady, escape]

/-- 制御出力の生成元は通常入力ではない。保持された元要求の型付き印から示す。 -/
theorem control_not_ordinary {p s input effects t attempt op target kind}
    (step : Step p s input effects t) (output : Effect.control attempt op target kind ∈ effects) :
    ∃ r, r ∈ s.requests ∧ r.ref = op ∧ r.operation ≠ .ordinary := by
  cases step <;> simp_all
  rename_i attempt r target kind held body fresh active valid planned
  rcases output with ⟨rfl, rfl, rfl, rfl⟩
  refine ⟨r, held, rfl, ?_⟩
  intro ordinary
  simp [WellFormed, ordinary, IsMessage, body] at valid

/-- 通常受付直後には優先化の空隙がない。 -/
theorem ordinary_accept {p s effects t r} (step : Step p s (.accept r) effects t)
    (ordinary : r.operation = .ordinary) : t.priority = r.ref :: s.priority := by
  cases step; simp [acceptPriority, ordinary]

/-- send は優先印を消費しない。次 Batch だけの印にはしない。 -/
theorem send_keeps_priority {p s input effects t ref batch} (step : Step p s input effects t)
    (output : Effect.send ref batch ∈ effects) : t.priority = s.priority := by
  cases step <;> simp_all <;> rfl

/-- 予定化は対象の存在/未終結を確認する。取下げ後も終結対象には再予定化できない。 -/
theorem plan_requires_active {p s effects t op} (step : Step p s (.planControl op) effects t) :
    ∃ r target kind, r ∈ s.requests ∧ r.ref = op ∧ r.body = .control target kind ∧ Active s target := by
  cases step; exact ⟨_, _, _, by assumption, rfl, by assumption, by assumption⟩

/-- 終結対象の要求を残しても、その要求の予定化は成立しない。 -/
theorem ended_no_replan {p s effects t op call target}
    (ended : s.calls target = some call) (closed : call.ending ≠ none)
    (sameTarget : ∀ r ∈ s.requests, r.ref = op → ∀ other kind, r.body = .control other kind → other = target) :
    ¬ Step p s (.planControl op) effects t := by
  intro step
  obtain ⟨r, other, kind, held, eq, body, c, found, active⟩ := plan_requires_active step
  have eqTarget := sameTarget r held eq other kind body
  subst other
  have eqCall := Option.some.inj (found.symm.trans ended)
  subst c; exact closed active

/-- 取下げるのは未出力予定だけ。要求/入力/由来/call/試行を一切消さない。 -/
theorem withdraw_frame {p s effects t op} (step : Step p s (.withdraw op) effects t) :
    op ∈ s.planned ∧ op ∉ t.planned ∧ t.requests = s.requests ∧ t.calls = s.calls ∧
      t.controls = s.controls ∧ t.priority = s.priority ∧ t.previous = s.previous ∧
      t.stopped = s.stopped ∧ effects = [] := by
  cases step; exact ⟨by assumption, by simp, rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩

/-- call に一度記録した Batch と操作由来は以後同じ。全原因の網羅ではない。 -/
theorem call_origin_retained {p s input effects t ref call}
    (step : Step p s input effects t) (found : s.calls ref = some call) :
    ∃ next, t.calls ref = some next ∧ next.batch = call.batch ∧ next.operationOrigins = call.operationOrigins := by
  have update {target old new} (oldFound : s.calls target = some old)
      (batch : new.batch = old.batch) (origins : new.operationOrigins = old.operationOrigins) :
      ∃ next, (updateCall s target new).calls ref = some next ∧
        next.batch = call.batch ∧ next.operationOrigins = call.operationOrigins := by
    by_cases same : ref = target
    · subst target
      have eq := Option.some.inj (found.symm.trans oldFound); subst old
      exact ⟨new, by simp [updateCall, put], batch, origins⟩
    · exact ⟨call, by simpa [updateCall, put, same] using found, rfl, rfl⟩
  cases step <;> try exact ⟨call, found, rfl, rfl⟩
  case send target batch ready =>
    have ne : ref ≠ target := by intro h; subst target; simp_all [CanSend]
    exact ⟨call, by simpa [updateCall, put, ne] using found, rfl, rfl⟩
  case sendFor r target batch ready operation =>
    have ne : ref ≠ target := by intro h; subst target; simp_all [CanSend]
    exact ⟨call, by simpa [updateCall, put, ne] using found, rfl, rfl⟩
  case issued target old oldFound => exact update (old := old) oldFound rfl rfl
  case handoff target old oldFound => exact update (old := old) oldFound rfl rfl
  case unknown target old oldFound unsettled => exact update (old := old) oldFound rfl rfl
  case returned target old result previous oldFound unsettled known localUpdate =>
    exact update (old := old) oldFound rfl rfl
  case resumed target old recorded oldFound unsettled => exact update (old := old) oldFound rfl rfl

/-- 任意の共通 Path でも Batch/操作由来の相関は保存される。 -/
theorem call_origin_across_path {p s t ref call} (path : Path p s t)
    (found : s.calls ref = some call) :
    ∃ next, t.calls ref = some next ∧ next.batch = call.batch ∧ next.operationOrigins = call.operationOrigins := by
  induction path with
  | nil => exact ⟨call, found, rfl, rfl⟩
  | next _ step ih =>
      obtain ⟨mid, midFound, batch, origin⟩ := ih
      obtain ⟨last, lastFound, lastBatch, lastOrigin⟩ := call_origin_retained step midFound
      exact ⟨last, lastFound, lastBatch.trans batch, lastOrigin.trans origin⟩

/-- 残存する操作由来は実際の先行 sendFor 判断から生じ、その時のガードを満たす。 -/
theorem operation_lineage {p previous s ref call op}
    (path : Path p (initial previous) s) (found : s.calls ref = some call)
    (origin : call.operationOrigins = [op]) :
    ∃ r u v, Path p (initial previous) u ∧ r.ref = op ∧ OperationReady u r call.batch ∧
      Step p u (.sendFor op ref call.batch) [.send ref call.batch] v ∧ Path p v s := by
  obtain ⟨u, v, input, pre, step, kind, post⟩ := batch_origin path found
  cases step with
  | send _ _ ready =>
      obtain ⟨last, lastFound, _, lastOrigin⟩ := call_origin_across_path post
        (show (updateCall u ref ⟨call.batch, false, false, none, []⟩).calls ref =
          some ⟨call.batch, false, false, none, []⟩ by simp [updateCall, put])
      have eq := Option.some.inj (found.symm.trans lastFound)
      simp [← eq, origin] at lastOrigin
  | sendFor r _ _ ready operation =>
      obtain ⟨last, lastFound, _, lastOrigin⟩ := call_origin_across_path post
        (show (updateCall u ref ⟨call.batch, false, false, none, [r.ref]⟩).calls ref =
          some ⟨call.batch, false, false, none, [r.ref]⟩ by simp [updateCall, put])
      have eq := Option.some.inj (found.symm.trans lastFound)
      have refEq : r.ref = op := by simpa [← eq, origin] using lastOrigin.symm
      exact ⟨r, u, _, pre, refEq, operation, refEq ▸ Step.sendFor u r ref call.batch ready operation, post⟩

/-- 内部条件を外形の選択操作の必要条件へ移す。実観測/実対象の忠実性は別。 -/
theorem operation_ready_view {s r batch} (ready : OperationReady s r batch) :
    OperationPermits (view s) r batch := by
  refine ⟨ready.1, ?_⟩
  cases mark : r.operation with
  | ordinary => simpa [mark] using ready.2.2
  | unclassified => simp [OperationReady, mark] at ready
  | escape => simp [OperationReady, mark] at ready
  | push input =>
      obtain ⟨target, call, message, body, found, ended, held, eq, msg, member⟩ := push_guard ready mark
      cases ending : call.ending with
      | none => exact False.elim (ended ending)
      | some value => exact ⟨target, value, message, body, by simp [view, found, ending], held, eq, msg, member⟩

/-- 内部の受付ガードの全分岐が、独立した公開整合条件に一致する。 -/
theorem well_formed_view (s : State) (r : Request) :
    WellFormed s r ↔ ReceptionConsistent (view s) r := by
  cases mark : r.operation <;> simp [WellFormed, ReceptionConsistent, mark, IsMessage, view]

/-- 操作判断/予定/取下げ/人選択と成功受付の整合を、独立外形に接続する。 -/
theorem boundary_operations {p s input effects t} (step : Step p s input effects t) :
    OperationGuarantees (view s) (view t) input effects := by
  constructor
  · intro r eq ordinary; subst input
    simp [view, ordinary_accept step ordinary]
  · intro op ref batch eq; subst input
    obtain ⟨r, req, ready, _, state, outputs⟩ := sendFor_atomic step
    subst t; subst effects
    exact ⟨⟨r, req, operation_ready_view ready⟩, by simp [view, updateCall, put], by simp⟩
  · intro ref batch eq; subst input; cases step; simp [view, updateCall, put]
  · intro op eq; subst input
    cases step with
    | planControl r target kind held valid body classified absent active =>
        exact ⟨by simp [view], r, target, kind, held, rfl, body, active⟩
  · intro attempt op target kind output
    cases step <;> simp_all
    rename_i attempt r target kind held body fresh active valid planned
    rcases output with ⟨rfl, rfl, rfl, rfl⟩
    exact ⟨active, by simp [view], r, held, rfl, planned⟩
  · intro op eq; subst input
    cases step with
    | withdraw r target kind call held body planned found ended =>
        refine ⟨planned, by simp [view], ?_⟩
        cases ending : call.ending with
        | none => exact False.elim (ended ending)
        | some value => exact ⟨r, target, kind, value, held, rfl, body, by simp [view, found, ending]⟩
  · intro r eq choice; subst input; cases step; exact ⟨rfl, rfl, rfl, rfl⟩
  · intro r eq; subst input
    cases step with
    | accept r fresh valid => exact (well_formed_view s r).mp valid

end OperatorAgent.Harness.Queue
