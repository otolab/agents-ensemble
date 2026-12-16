import Ensemble.WatchAck.Composition
import Ensemble.WatchAck.Ack.Replacement

/-! # ack を下部に差し替えた親

送信口と Agent は外形のまま。実 runner やその effect 実行の適合は未接続。 -/
namespace Ensemble.WatchAck.Concrete
open AckReplacement

/-- 親の状態と、差し替えた ack 下部の状態。 -/
structure State where
  parent : Composition.State
  ack : OperatorAckContract.State

/-- 親の ack 外形と下部の段階が一致する。 -/
def Matches (s : State) : Prop := project s.ack.phase = s.parent.ack

/-- 下部の入力を実際に適用し、その効果を親に渡す。 -/
def ackTransition (s : State) (i : Ack.Input) : OperatorAckContract.Transition :=
  OperatorAckContract.step s.ack (lowerInput i)

/-- 一つの ack 遷移後の親の状態。終端かどうかで親の段階を進める。 -/
def afterAck (s : State) (i : Ack.Input) : State :=
  let t := ackTransition s i
  let p := project t.state.phase
  { parent := { s.parent with ack := p, phase := if Ack.Terminal p then .done else .ack }
    ack := t.state }

/-- 下部の ack を呼び出す具体的な親の遷移。 -/
inductive Step : State → Composition.Event → State → Prop where
  | send (s t) : Composition.Step s.parent .send t →
      Step s .send { parent := t, ack := s.ack }
  | success (s t a) : Composition.Step s.parent (.success a) t → s.ack.phase = .idle →
      Step s (.success a) { parent := t, ack := (ackTransition s .start).state }
  | blocked (s) : Composition.Step s.parent .resendRequest s.parent →
      Step s .resendRequest s
  | ack (s i) : s.parent.phase = .ack → Matches s → C s.ack i →
      Step s (.ack i (projectEffect (ackTransition s i).effects)) (afterAck s i)

/-- 初期状態で対応があれば、下部の段階と親の ack は各遷移で対応を保つ。 -/
theorem matches_preserved (s t : State) (e : Composition.Event) (h : Step s e t)
    (hm : Matches s) : Matches t := by
  cases h with
  | send t h =>
      cases h
      exact hm
  | success t a h idle =>
      cases h
      simp [Matches, ackTransition, OperatorAckContract.step, lowerInput, idle, project]
  | blocked h => exact hm
  | ack i phase consistent valid =>
      simp [Matches, afterAck]

/-- 対応を保った ack 中の親は、R が許す結果に対して実際の effect を伴う遷移を持つ。 -/
theorem ack_enabled (s : State) (i : Ack.Input) (phase : s.parent.phase = .ack)
    (hm : Matches s) (h : R s.parent.ack i) :
    Step s (.ack i (projectEffect (ackTransition s i).effects)) (afterAck s i) := by
  apply Step.ack s i phase hm
  apply r_implies_c
  simpa [Matches] using (hm ▸ h)

/-- 下部を差し替えても各遷移は親の外形に従う。 -/
theorem parent_step (s t : State) (e : Composition.Event) (h : Step s e t) :
    Composition.Step s.parent e t.parent := by
  cases h with
  | send t h => exact h
  | success t a h idle => exact h
  | blocked h => exact h
  | ack i phase hm valid =>
      have child := (input_step s.ack i valid).2
      have child' : Ack.Step s.parent.ack i
          (project (ackTransition s i).state.phase)
          (projectEffect (ackTransition s i).effects) := by
        simpa [ackTransition, Matches] using hm ▸ child
      by_cases terminal : Ack.Terminal (project (ackTransition s i).state.phase)
      · simpa [afterAck, terminal] using Composition.Step.ackEnd s.parent i _ _ phase child' terminal
      · simpa [afterAck, terminal, phase] using Composition.Step.ackProgress s.parent i _ _ phase child' terminal

/-- 差し替えた親から理想への前向きシミュレーション。 -/
theorem forward (s t : State) (e : Composition.Event) (h : Step s e t) :
    Composition.abstract s.parent = Composition.abstract t.parent ∨
      ∃ ie, Ideal.Step (Composition.abstract s.parent) ie (Composition.abstract t.parent) :=
  Composition.forward s.parent t.parent e (parent_step s t e h)

/-- 下部を差し替えても ack 中の send 開始は親の配線で禁止される。 -/
theorem noSendDuringAck (s t : State) (h : Step s .send t) : s.parent.phase ≠ .ack :=
  Composition.noSendDuringAck s.parent t.parent (parent_step s t .send h)
end Ensemble.WatchAck.Concrete
