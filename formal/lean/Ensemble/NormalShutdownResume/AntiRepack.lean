import Ensemble.NormalShutdownResume.Regression

/-! # 合成と親の射影に関する反再梱包の具体例 -/
namespace Ensemble.NormalShutdownResume.AntiRepack
open TwoRounds Workers

/-- 親の初期観測を満たすが停止済み資源を持つ子状態。 -/
def stoppedInitial : Ensemble.Core.NormalShutdownResume.State :=
  { TwoRounds.start with resources := ⟨fun _ => .stopped⟩ }

/-- 親初期条件と部品初期条件が同値でない具体例。 -/
theorem parent_initial_but_not_child : Initial (Wiring.view stoppedInitial) ∧
    ¬ Ensemble.Core.NormalShutdownResume.Initial stoppedInitial := by
  constructor
  · have h := Wiring.initial TwoRounds.initial
    simpa [Initial, Wiring.view, stoppedInitial, Data.Aligned, Data.alignedSeat] using h
  · intro h
    have status := h.2.1 .conductor
    simp [stoppedInitial] at status

/-- worker の親に見えない previous だけを変えた子状態。 -/
def differentHidden : Ensemble.Core.NormalShutdownResume.State :=
  let next := { TwoRounds.start.seats (.worker 1) with previous := .failed }
  { TwoRounds.start with seats := update TwoRounds.start.seats (.worker 1) next }

/-- 隠れた previous の変更は親 view に現れない。 -/
theorem hidden_same_view : Wiring.view differentHidden = Wiring.view TwoRounds.start := by
  unfold differentHidden
  rw [Wiring.view_update]
  simp [Wiring.view, Wiring.update_self]

/-- 隠れた previous の異なる子状態は同一でない。 -/
theorem hidden_distinct : differentHidden ≠ TwoRounds.start := by
  intro equal
  have h := congrArg (fun s : Ensemble.Core.NormalShutdownResume.State => (s.seats (.worker 1)).previous) equal
  simp [differentHidden, TwoRounds.start, update] at h

/-- 親への射影には全子状態に対する左逆がない。 -/
theorem no_left_inverse : ¬ ∃ pack : View → Ensemble.Core.NormalShutdownResume.State,
    ∀ s, pack (Wiring.view s) = s := by
  rintro ⟨pack, inverse⟩
  have same := congrArg pack hidden_same_view
  rw [inverse, inverse] at same
  exact hidden_distinct same

/-- 親の各観測を席に配置する代表元は選べる。整合や逆一段を仮定しない。 -/
def repack (v : View) : Ensemble.Core.NormalShutdownResume.State where
  place := v.data.place
  phase := v.data.phase
  resources := ⟨v.data.resources⟩
  seats := fun seat => ⟨v.data.place, seat, v.data.durable.selected seat, v.data.locals seat,
    if seat = .conductor then v.conductorPending else none,
    if seat = .conductor then v.conductorPrevious else .unknown⟩
  records := ⟨v.data.durable.transcripts⟩

/-- 親への射影は全射だが、前述の通り一対一ではない。 -/
theorem repack_parent (v : View) : Wiring.view (repack v) = v := by
  cases v with
  | mk data pending previous =>
      cases data with
      | mk place phase resources locals durable =>
          cases durable
          rfl

/-- 親には見えない worker の自己識別だけを壊した状態。 -/
def badOwner : Ensemble.Core.NormalShutdownResume.State :=
  let next := { Workers.childStart.seats (.worker 2) with seat := .conductor }
  { Workers.childStart with seats := update Workers.childStart.seats (.worker 2) next }

/-- 親は選択と実記録があるので読取を許す。 -/
theorem parent_read_bad_owner : ∃ t, Step (Wiring.view badOwner) (.recordRead (.worker 2) session2) t := by
  exact ⟨_, .readRecord _ (.worker 2) history2 rfl rfl rfl⟩

/-- 対応する席の読取は自己識別が違うため成立しない。 -/
theorem child_read_bad_owner : ¬ ∃ t, Ensemble.Core.NormalShutdownResume.Step badOwner
    (.recordRead (.worker 2) session2) t := by
  have impossible {event : Event} {t : Ensemble.Core.NormalShutdownResume.State}
      (step : Ensemble.Core.NormalShutdownResume.Step badOwner event t)
      (same : event = .recordRead (.worker 2) session2) : False := by
    cases step <;> try cases same
    case readRecord seat history next readState seatStep recordRead =>
      have ⟨seatEq, keyEq⟩ := Event.recordRead.inj same
      subst seat
      cases seatStep with
      | read history selected owner =>
          rw [keyEq] at owner
          simp [badOwner, Workers.childStart, update, session2] at owner
  rintro ⟨t, step⟩
  exact impossible step rfl

end Ensemble.NormalShutdownResume.AntiRepack
