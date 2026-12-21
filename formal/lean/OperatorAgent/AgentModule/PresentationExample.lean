import OperatorAgent.AgentModule.Presentation
import OperatorAgent.AgentModule.RuntimeExample

/-! # 複数入力・追加受付と一つの発言、発言なしの異常提示

二受付を一つのBatchへまとめ、その実行中に第三入力を受け付ける。
同じAgentから受け取った一応答を、Queue終結や入力別結果の公開なしで提示する。
別経路では通常発言なしでrejectの事実だけを示す。実providerや配送必達の証明ではない。
-/
namespace OperatorAgent.AgentModule.Presentation.Example

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary

/-- 既存の例の固定した内部政策。公開入力追跡政策ではない。 -/
abbrev policy := RuntimeExample.policy
/-- 既存の意図解釈。 -/
abbrev rules := RuntimeExample.rules

/-- この例で受付保持を同じRuntimeへ接続する操作。公開受付票を生成しない。 -/
def acceptRequest (s : Runtime.State policy rules) (request : Request)
    (fresh : ∀ old ∈ s.module.core.requests, old.ref ≠ request.ref)
    (valid : WellFormed s.module.core request) : Runtime.State policy rules :=
  Runtime.frame s (Flow.advance s.module (Queue.Step.accept s.module.core request fresh valid)) rfl rfl

/-- 受付保持操作が実際の内部遷移である。 -/
theorem accept_step (s : Runtime.State policy rules) (request : Request)
    (fresh : ∀ old ∈ s.module.core.requests, old.ref ≠ request.ref)
    (valid : WellFormed s.module.core request) :
    Runtime.Step policy rules records contract s { accepted := some request } (acceptRequest s request fresh valid) :=
  .internal s _ _ (.queue s.module (.accept _ _ fresh valid) (by simp) (by intro call; simp)) rfl rfl rfl rfl

/-- 二受付をまとめた一回の実入力17と、Agentの一応答19。 -/
def good : PromptAttempt := ⟨RuntimeExample.use, .resolved, [], [17, 19], 17,
  some (19, .stop), some (19, .stop), [19]⟩
/-- この非空な記録は既存PromptSpecを満たす。 -/
theorem good_spec : PromptSpec good := by
  constructor
  · intro _ _; exact ⟨[17, 19], rfl⟩
  · rfl
  · intro response reason actual
    obtain ⟨rfl, rfl⟩ := Prod.mk.inj (Option.some.inj actual)
    simp [good]
  · intro response _ provided
    obtain ⟨rfl, _⟩ := Prod.mk.inj (Option.some.inj provided)
    exact ⟨[], [], [], rfl⟩

/-- 例専用の非空記録集合。 -/
def records : SessionRecords where
  prompts p := p = good
  aborts _ := False
  injections _ := False
  queueSteps _ := False
  queueHistories _ := False
/-- 偽仮定ではなく、具体記録に対する既存外部契約の充足。 -/
theorem contract : AdoptedAgentContract records := by
  constructor
  · intro p member; cases member; exact good_spec
  all_goals simp [records]

/-- 先行入力0を受け付ける。 -/
def first : Runtime.State policy rules := acceptRequest RuntimeExample.start Queue.Example.m1
  (by simp [RuntimeExample.start, Runtime.initial, Flow.initial, Queue.initial]) trivial
/-- 同内容の入力1も論理occurrenceとして区別して受け付ける。 -/
def both : Runtime.State policy rules := acceptRequest first Queue.Example.m2
  (by simp [first, acceptRequest, Runtime.frame, Flow.advance, RuntimeExample.start,
    Runtime.initial, Flow.initial, Queue.initial, Queue.Example.m1, Queue.Example.m2]) trivial
/-- 二入力を同じBatchとして選択できる。全入力の必送信ではない。 -/
theorem ready : CanSend policy both.module.core 0 [Queue.Example.m1, Queue.Example.m2] := by
  simp [CanSend, Selection, Eligible, IsMessage, Ahead, acceptPriority, policy, RuntimeExample.policy, Queue.Example.policy,
    both, first, acceptRequest, Runtime.frame, Flow.advance, RuntimeExample.start,
    Runtime.initial, Flow.initial, Queue.initial, Queue.Example.m1, Queue.Example.m2, Active]
/-- 二入力を含む一callの準備。 -/
def prepared : Runtime.State policy rules := Runtime.prepare both 0 [Queue.Example.m1, Queue.Example.m2] ready
/-- 同じcallの不変Batch記録。 -/
def call : Call := ⟨[Queue.Example.m1, Queue.Example.m2], false, false, none, []⟩
/-- 同じcallが未終結である。 -/
theorem pending : Active prepared.module.core 0 := ⟨call, rfl, rfl⟩
/-- 内容から計算した入力で同じModuleが実発行する。 -/
def issued : Runtime.State policy rules :=
  Runtime.invoke prepared 0 call rfl rfl pending RuntimeExample.encode RuntimeExample.use
/-- 実際の一発行へ保存された結合。 -/
def invocation : Runtime.Invocation :=
  ⟨0, [Queue.Example.m1, Queue.Example.m2], 17, [], RuntimeExample.use, Resources.example ⟨0, 0⟩,
    ⟨Resources.example ⟨0, 0⟩, 0, RuntimeExample.use⟩⟩
/-- 同じ入力を確定したsession。 -/
def savedSession : AgentSession.State := ⟨⟨0, 0⟩, [17], [], .inputSaved 17, []⟩
/-- 入力確定後。 -/
def saved : Runtime.State policy rules := Runtime.progress issued invocation rfl .saveInput savedSession
/-- 同じ入力を含むcontextで進行中のsession。 -/
def runningSession : AgentSession.State := ⟨⟨0, 0⟩, [17], [], .running 17, [.message 17]⟩
/-- 同じ会話のLLMターンが進行中。 -/
def running : Runtime.State policy rules := Runtime.progress saved invocation rfl (.start [.message 17]) runningSession
/-- 進行中に投げ込む別の内容の後続入力。 -/
def third : Request := ⟨3, .message ⟨8, 0⟩, .unclassified⟩
/-- 未終結中にも第三入力の受付を拒まない。現在のBatchを遡及変更しない。 -/
def more : Runtime.State policy rules := acceptRequest running third
  (by simp [running, Runtime.progress, saved, issued, Runtime.invoke, prepared, Runtime.prepare,
    both, first, acceptRequest, Runtime.frame, Flow.advance, RuntimeExample.start, Runtime.initial,
    Flow.initial, Queue.initial, Queue.updateCall, Queue.Example.m1, Queue.Example.m2, third]) trivial
/-- 追加受付が可能な、まだ終端していない同じ会話までの非空内部経路。 -/
theorem to_more : Runtime.Path policy rules records contract RuntimeExample.start more := by
  apply Runtime.Path.cons (accept_step RuntimeExample.start Queue.Example.m1 _ trivial)
  apply Runtime.Path.cons (accept_step first Queue.Example.m2 _ trivial)
  apply Runtime.Path.cons (.prepare both 0 [Queue.Example.m1, Queue.Example.m2] ready rfl)
  apply Runtime.Path.cons (.invoke prepared 0 call rfl rfl pending RuntimeExample.encode RuntimeExample.use rfl)
  apply Runtime.Path.cons (.progress issued invocation rfl .saveInput savedSession rfl
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible))
  apply Runtime.Path.cons (.progress saved invocation rfl (.start [.message 17]) runningSession
    (by decide) (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible))
  exact .cons (accept_step running third _ trivial) (.nil _)

/-- 同じAgentのfinishによる、通常応答を持つ後状態。 -/
def endedSession : AgentSession.State := ⟨⟨0, 0⟩, [17, 19], [], .idle, [.message 17, .message 19]⟩
/-- 同じ終端操作から構成した記録が非空集合に属する。 -/
theorem member : records.prompts (Runtime.attempt more invocation endedSession
    .resolved (some (19, .stop)) (some (19, .stop))) := rfl
/-- 実応答受取後。Queueの返却・handoffより前でも外向き提示は可能。 -/
def completed : Runtime.State policy rules := Runtime.settle more invocation endedSession
  .resolved (some (19, .stop)) (some (19, .stop)) rfl (contract.prompt _ member)
/-- 提示に使う同じ受取記録。 -/
def receipt : Runtime.Receipt := ⟨invocation, good, rfl, rfl, rfl, good_spec⟩
/-- 応答を受け取る具体的遷移までの経路。 -/
theorem to_completed : Runtime.Path policy rules records contract RuntimeExample.start completed :=
  to_more.append (.cons (.settle more invocation rfl (.finish 19) endedSession .resolved
    (some (19, .stop)) (some (19, .stop)) (.finish 19) rfl member) (.nil _))

/-- 論理列が空の、同じModuleの提示前状態。 -/
def beforeReply : Presentation.State policy rules := ⟨completed, []⟩
/-- Agent発言を一つだけ外向きに示した後状態。 -/
def shown : Presentation.State policy rules := emit beforeReply (.agent 19)
/-- 常時沈黙ではなく、同じ実応答の受取から提示へ進む非空経路。 -/
theorem response_path : Path policy rules records contract ⟨RuntimeExample.start, []⟩ shown :=
  (lift_runtime to_completed []).append
    (.cons (.reply beforeReply 0 receipt 19 .stop rfl rfl) (.nil _))
/-- 受取事実が空でないことと、提示真正性の導出を同じ記録で確認する。 -/
theorem received_and_grounded : (view beforeReply).received 19 ∧ (view beforeReply).agentOrigin 19 := by
  have step : Step policy rules records contract beforeReply (some (.agent 19)) shown :=
    .reply beforeReply 0 receipt 19 .stop rfl rfl
  exact ⟨⟨0, receipt, .stop, rfl, rfl⟩, (step_guarantees step).agent 19 rfl⟩

/-- 二入力を含む一発行、一応答、未終結中に受け付けた追加入力の保持を区別する。 -/
theorem many_inputs_one_reply :
    invocation.batch = [Queue.Example.m1, Queue.Example.m2] ∧
    more.current = some invocation ∧ more.module.core.requests = [Queue.Example.m1, Queue.Example.m2, third] ∧
    shown.outputs = [.agent 19] ∧ Active shown.runtime.module.core 0 ∧
    third ∈ shown.runtime.module.core.requests := by
  exact ⟨rfl, rfl, rfl, rfl, ⟨_, rfl, rfl⟩, by decide⟩
/-- 同じ進行中状態からHarness状況も別の由来として示せる。 -/
theorem processing_offered : Step policy rules records contract ⟨more, []⟩
    (some (.harness .processing)) (emit ⟨more, []⟩ (.harness .processing)) :=
  .processing _ invocation rfl

/-- 通常発言なしのrejectを受け取った別経路の提示前状態。 -/
def rejected : Presentation.State policy rules := ⟨RuntimeExample.rejectedCompleted, []⟩
/-- rejectの事実を示す。Agentの発言を捏造しない。 -/
def failureShown : Presentation.State policy rules := emit rejected (.harness .promptRejected)
/-- 発言を受け取らなくても、既存契約によるrejectから異常提示へ進める。 -/
theorem failure_path : Path policy rules RuntimeExample.records RuntimeExample.contract
    ⟨RuntimeExample.start, []⟩ failureShown := by
  apply Path.append (lift_runtime RuntimeExample.to_saved [])
  apply Path.cons (.internal _ _ _ (.settle RuntimeExample.saved RuntimeExample.invocation rfl
    .reject RuntimeExample.rejectedSession .rejected none none .reject rfl RuntimeExample.rejected_member))
  exact .cons (.rejected rejected 0 RuntimeExample.rejectedReceipt rfl rfl) (.nil _)
/-- Harness異常の提示は通常発言ではなく、Agent応答がない場合にも成り立つ。 -/
theorem failure_without_reply : failureShown.outputs = [.harness .promptRejected] ∧
    ∀ reply, ¬ (view rejected).received reply := by
  refine ⟨rfl, ?_⟩
  intro reply ⟨ref, receipt, reason, known, provided⟩
  by_cases same : ref = 0
  · subst ref
    cases Option.some.inj known
    cases provided
  · simp [rejected, RuntimeExample.rejectedCompleted, Runtime.settle, Queue.put, RuntimeExample.invocation, same,
      RuntimeExample.saved, Runtime.progress, RuntimeExample.issued, Runtime.invoke,
      RuntimeExample.prepared, Runtime.prepare, RuntimeExample.accepted, Runtime.frame,
      RuntimeExample.start, Runtime.initial] at known

/-- 非空例にも真正性と提示可能性の共通外形が適用される。 -/
theorem example_satisfies : Satisfies (moduleInterface policy rules records contract) := satisfies

end OperatorAgent.AgentModule.Presentation.Example
