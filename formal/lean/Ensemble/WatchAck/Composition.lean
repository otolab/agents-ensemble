import Ensemble.WatchAck.Interface
import Ensemble.WatchAck.Send.Interface
import Ensemble.WatchAck.Ack.Interface
import External.Runtime.Prompt.Interface

/-! # 親の配線と安全性

Agent の記録保証と、harness による attempt 相関・ack 中の再送拒否を分ける。
実 runner、status と正常最終応答の接続、物理保存は表さない。 -/
namespace Ensemble.WatchAck.Composition
open ContractTypes
/-- 親が管理する一回の send と ack。 -/
structure State where
  phase : Ideal.Phase
  attempt : AttemptId
  input : Message
  messages : List Message
  send : Send.Phase
  ack : Ack.Phase
  deriving DecidableEq, Repr
/-- 実際の入力、内部 ack 操作、再送要求。 -/
inductive Event where
  | send | success (a : Agent.Prompt.Attempt)
  | ack (input : Ack.Input) (effect : Ack.Effect)
  | resendRequest
  deriving DecidableEq, Repr
/-- 親の配線。成功を相関した後、ack を開始し、同じ turn の再送を拒否する。 -/
inductive Step : State → Event → State → Prop where
  | send (s) : s.phase = .fresh → Send.Step s.send .begin .inFlight →
      Step s .send { s with phase := .sent, send := .inFlight }
  | success (s a) : s.phase = .sent → s.ack = .idle →
      Send.Step s.send .finish .settled → a.id = s.attempt → a.input = s.input →
      a.before = s.messages → Agent.Prompt.Spec a →
      Step s (.success a) { s with phase := .ack, send := .settled, ack := .attempting, messages := a.log }
  | ackProgress (s i p effect) : s.phase = .ack → Ack.Step s.ack i p effect → ¬ Ack.Terminal p →
      Step s (.ack i effect) { s with ack := p }
  | ackEnd (s i p effect) : s.phase = .ack → Ack.Step s.ack i p effect → Ack.Terminal p →
      Step s (.ack i effect) { s with ack := p, phase := .done }
  | rejectResend (s) : s.phase = .ack → Step s .resendRequest s
/-- 組の状態を独立した理想状態へ写す。 -/
def abstract (s : State) : Ideal.State := ⟨s.phase, s.input, s.messages⟩
/-- 一歩の具体遷移は理想の一歩または stutter に写る。 -/
theorem forward (s t : State) (e : Event) (h : Step s e t) :
    abstract s = abstract t ∨ ∃ ie, Ideal.Step (abstract s) ie (abstract t) := by
  cases h with
  | send phase child =>
      right
      exact ⟨.send, Ideal.Step.send (abstract s) phase⟩
  | success a phase idle child id input beforeEq spec =>
      right
      refine ⟨.success a.provided a.log, Ideal.Step.success (abstract s) a.provided a.log phase ?_⟩
      obtain ⟨leading, between, after, recorded⟩ := spec.recorded
      exact ⟨leading, between, after, by simpa [abstract, input, beforeEq, spec.honest] using recorded⟩
  | ackProgress i p effect phase child nonterminal =>
      left; rfl
  | ackEnd i p effect phase child terminal =>
      right
      exact ⟨.ackEnd, Ideal.Step.finish (abstract s) phase⟩
  | rejectResend phase =>
      right
      exact ⟨.blocked, Ideal.Step.blocked (abstract s) phase⟩
/-- ack 中に外部が再送を要求しても、唯一の対応遷移は状態不変の拒否である。 -/
theorem resendBlocked (s t : State) (h : Step s .resendRequest t) :
    s.phase = .ack ∧ t = s := by
  cases h with
  | rejectResend phase => exact ⟨phase, rfl⟩
/-- ack 中の送信開始は、送信口自体が再送を許しても親の配線では起きない。 -/
theorem noSendDuringAck (s t : State) (h : Step s .send t) : s.phase ≠ .ack := by
  cases h with
  | send phase _ => rw [phase]; decide
end Ensemble.WatchAck.Composition
