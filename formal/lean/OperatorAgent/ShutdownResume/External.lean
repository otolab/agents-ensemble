import OperatorAgent.ShutdownResume.Wiring
import External.Runtime.AgentSession
import OperatorAgent.Thread.Storage

/-! # 既存 runtime／Thread 保存との限定接点

既存 AgentSession の理想操作と、既存 Thread の External.Storage.IO を使う。
仮定を新たに採用せず、与えられた読取結果と個別の保存状態との一致を明示する。
実媒体・Pi 適合、論理 Harness 過去の供給、Thread 全体の詳細化は示さない。 -/
namespace OperatorAgent.ShutdownResume.External

open OperatorAgent.Harness
namespace Agent
export External.Runtime.AgentSession (State resume)
end Agent

/-- 保存された履歴のみから作る理想 Agent 状態。停止前の phase や context は使わない。 -/
def fromRecord (h : History) : Agent.State where
  selection := ⟨h.conversation, h.branch⟩
  messages := h.messages
  summaries := h.summaries
  phase := .idle
  context := []

/-- 既存の AgentSession が持つ会話・branch・確定 message・要約だけを観測する。 -/
def history (s : Agent.State) : History :=
  ⟨s.selection.session, s.selection.branch, s.messages, s.summaries⟩

/-- 既存の理想 resume は、実際に与えた記録の確定部分を保つ。 -/
theorem ideal_resume_from_record (h : History) :
    history (Agent.resume (fromRecord h)) = h := by
  cases h
  rfl

/--
個別の record 読取と transcript が一致し、その会話の停止が解除されている場合、
既存 AgentSession の理想 resume と子・親の同じ可視 resume 一段が同時に成立する。
read・runtime の成功を進行として保証せず、send の過去や完了を推論しない。
-/
theorem ideal_resume_step (p : Role → OperatorAgent.Harness.Queue.Policy)
    (s : Core.ShutdownResume.State) (r : Role) (h : History)
    (starting : s.data.phase = .starting)
    (key : (s.data.get r).loadedKey = some h.conversation)
    (stored : s.data.durable.transcripts h.conversation = some h)
    (available : (s.get r).stopped = false) :
    history (Agent.resume (fromRecord h)) = h ∧
    Core.ShutdownResume.Step p s (.conversationResumed r h)
      { s with data := s.data.put r { s.data.get r with live := some h } } ∧
    Step (Wiring.view s) (.conversationResumed r h)
      (Wiring.view { s with data := s.data.put r { s.data.get r with live := some h } }) := by
  have child := Core.ShutdownResume.Step.resume (p := p) s r h starting key stored available
  exact ⟨ideal_resume_from_record h, child, Wiring.step p child⟩

/--
Thread の実際の理想 durable 型に対する既存 IO 読取を、この slice の一つの
抽象観測へ写す。token の忠実性や Thread の全内容は主張しない。異なる
保存対象を同時更新せず、読取が時間内に終わることも求めない。
-/
theorem thread_read_step {World : Type}
    (io : External.Storage.IO OperatorAgent.ThreadDialogue.Durable World)
    (laws : External.Storage.Laws io) (token : OperatorAgent.ThreadDialogue.Durable → Nat)
    (p : Role → OperatorAgent.Harness.Queue.Policy) (s : Core.ShutdownResume.State)
    (world : World) (loaded : OperatorAgent.ThreadDialogue.Durable)
    (starting : s.data.phase = .starting)
    (aligned : s.data.durable.thread = some (token (io.committed world)))
    (read : io.read world loaded) :
    Core.ShutdownResume.Step p s (.threadRead (token loaded))
      { s with data := { s.data with threadRead := some (token loaded) } } ∧
    Step (Wiring.view s) (.threadRead (token loaded))
      (Wiring.view { s with data := { s.data with threadRead := some (token loaded) } }) := by
  have stored : s.data.durable.thread = some (token loaded) := by
    rw [laws.read read]
    exact aligned
  have child := Core.ShutdownResume.Step.threadRead (p := p) s (token loaded) starting stored
  exact ⟨child, Wiring.step p child⟩

end OperatorAgent.ShutdownResume.External
