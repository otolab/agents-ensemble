import OperatorAgent.AgentModule.Runtime

/-! # 意味的実行接続の対応・生成元・利用条件の対象部分 -/
namespace OperatorAgent.AgentModule.Runtime

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary

/-- 内部接続の一段は局所Moduleの一段またはstutterへ写る。 -/
theorem step_refines (step : Step policy rules records contract s event t) :
    Flow.Step policy rules s.module event t.module ∨ (event = {} ∧ t.module = s.module) := by
  cases step with
  | internal s target event step => exact Or.inl step
  | prepare s call batch ready running =>
    exact Or.inl (.queue s.module (.send _ _ _ ready) (by simp) (by intro c; simp))
  | invoke s call record found fresh pending encode use running resources supply =>
    exact Or.inl (.execute s.module call record found fresh pending (.issued _ _ _ found))
  | progress => exact Or.inr ⟨rfl, rfl⟩
  | settle => exact Or.inr ⟨rfl, rfl⟩
  | returned s call receipt result known origin evidence step quiet =>
    exact Or.inl (.queue s.module step (by cases step <;> simp) (by intro c; simp))
  | handoff s call receipt record known origin success found batch quiet =>
    exact Or.inl (.queue s.module (.handoff _ _ _ found) (by simp) (by intro c; simp))
  | suspend => exact Or.inr ⟨rfl, rfl⟩

/-- 受付・保持・意図適合等の局所保証を実行接続へ持ち上げる。 -/
theorem step_guarantees (step : Step policy rules records contract s event t) :
    LocalGuarantees rules (Flow.view s.module) event (Flow.view t.module) := by
  rcases step_refines step with refined | ⟨rfl, same⟩
  · exact Flow.step_guarantees refined
  · rw [same]
    constructor <;> try simp
    · exact fun r held => Or.inl held

/-- 既存AgentSessionの稼働中操作はsession・branchの選択を変えない。 -/
theorem session_step_selection (step : AgentSession.step before action = some after) :
    after.selection = before.selection := by
  cases phase : before.phase <;> cases action <;> simp_all [AgentSession.step]
  all_goals first | (cases step; rfl) | (rcases step with ⟨_, rfl⟩; rfl)

/-- 内部接続の稼働中一段でも、会話のsession・branch識別を保持する。 -/
theorem selection_preserved (step : Step policy rules records contract s event t) :
    t.session.selection = s.session.selection := by
  cases step with
  | progress s invocation known action next sessionStep => exact session_step_selection sessionStep
  | settle s invocation known action next promise final provided terminal sessionStep => exact session_step_selection sessionStep
  | internal | prepare | invoke | returned | handoff | suspend => rfl

/-- 稼働中の有限経路でも会話の識別を保持する。開始／resumeには拡張しない。 -/
theorem path_selection_preserved (path : Path policy rules records contract s t) :
    t.session.selection = s.session.selection := by
  induction path with
  | nil => rfl
  | cons first rest ih => exact ih.trans (selection_preserved first)

/-- 同じ内部接続上の連続した経路をつなぐ。 -/
theorem Path.append (first : Path policy rules records contract s middle)
    (second : Path policy rules records contract middle last) : Path policy rules records contract s last := by
  induction first with
  | nil => exact second
  | cons step rest ih => exact .cons step (ih second)

/-- 新たな実prompt発行の直前には、このinstanceの他の実promptはない。
AgentUseの5つのBoolをtrueとする仮定は使わない。 -/
theorem issued_serial (step : Step policy rules records contract s event t)
    (issued : event.executed = some call) : s.current = none := by
  cases step <;> simp_all
  case invoke => apply execute_has_no_prompt <;> assumption

/-- 内部停止中に新たなpromptを発行する遷移はない。決着の回収は別に許す。 -/
theorem blocked_no_issue (step : Step policy rules records contract s event t)
    (blocked : s.blocked = true) : event.executed ≠ some call := by
  intro issued
  cases step <;> simp_all

/-- prompt決着に対応する最終応答の帰属。列の最後の値から応答を推測しない。 -/
theorem receipt_response (receipt : Receipt) (provided : receipt.prompt.provided = some (response, reason)) :
    receipt.prompt.actualFinal = some (response, reason) ∧
      response ∈ receipt.prompt.generatedAfterInput := by
  have actual := receipt.spec.observesFinal.symm.trans provided
  exact ⟨actual, receipt.spec.finalGenerated response reason actual⟩

/-- 成功した同じpromptの前後の列と、今回入力・応答の順序付き追加。 -/
theorem receipt_success (receipt : Receipt) (success : PromptSucceeded receipt.prompt) :
    Preserves receipt.invocation.before receipt.prompt.atSettlement ∧
      ∃ response, receipt.prompt.provided = some (response, .stop) ∧ AddsPrompt receipt.prompt response := by
  have result := successAtResolve receipt.prompt receipt.spec success
  exact ⟨by simpa only [receipt.before] using result.2.1, result.2.2⟩

/-- 一段内で同じsessionの終端操作から、このcallの完了記録を作ったという事実。 -/
def CompletionAt (s : State policy rules) (call : Ref) (receipt : Receipt) : Prop :=
  ∃ invocation action next promise final provided,
    s.current = some invocation ∧ invocation.call = call ∧
    Terminal action promise final ∧ AgentSession.step s.session action = some next ∧
    receipt.invocation = invocation ∧ receipt.prompt = attempt s invocation next promise final provided

/-- 既存台帳か、このinstanceの終端操作か。自由なraw通知から記録は生まれない。 -/
theorem receipt_source (step : Step policy rules records contract s event t)
    (known : t.receipts call = some receipt) :
    s.receipts call = some receipt ∨ CompletionAt s call receipt := by
  cases step with
  | settle s invocation present action next promise final provided terminal sessionStep member =>
    by_cases same : call = invocation.call
    · subst call
      simp only [settle, Queue.put] at known
      cases Option.some.inj known
      exact Or.inr ⟨invocation, action, next, promise, final, provided,
        present, rfl, terminal, sessionStep, rfl, rfl⟩
    · exact Or.inl (by simpa [settle, Queue.put, same] using known)
  | internal | prepare | invoke | progress | returned | handoff | suspend => exact Or.inl known

/-- 有限経路を遡る生成元。元台帳か、経路中の同じsessionの終端操作である。 -/
theorem path_receipt_source (path : Path policy rules records contract s t)
    (known : t.receipts call = some receipt) :
    s.receipts call = some receipt ∨
      ∃ before event after, Path policy rules records contract s before ∧
        Step policy rules records contract before event after ∧ CompletionAt before call receipt := by
  induction path with
  | nil => exact Or.inl known
  | cons first rest ih =>
    rcases ih known with previous | ⟨before, event, after, earlier, completing, source⟩
    · rcases receipt_source first previous with original | source
      · exact Or.inl original
      · exact Or.inr ⟨_, _, _, .nil _, first, source⟩
    · exact Or.inr ⟨before, event, after, .cons first earlier, completing, source⟩

/-- 空台帳からの返却は、経路中で同じcallへ結び付けた完了記録を必ず使う。 -/
theorem returned_from_completion
    (path : Path policy rules records contract (initial policy rules previous selection history) s)
    (step : Step policy rules records contract s event t) (returned : event.returned = some (call, result)) :
    ∃ receipt before observation after,
      s.receipts call = some receipt ∧ receipt.invocation.call = call ∧ ReturnEvidence receipt.prompt result ∧
      Path policy rules records contract (initial policy rules previous selection history) before ∧
      Step policy rules records contract before observation after ∧ CompletionAt before call receipt := by
  cases step with
  | returned s ref receipt actual known origin evidence step quiet =>
    obtain ⟨rfl, rfl⟩ := Prod.mk.inj (Option.some.inj returned)
    rcases path_receipt_source path known with impossible | ⟨before, event, after, earlier, completing, source⟩
    · simp [initial] at impossible
    · exact ⟨receipt, before, event, after, known, origin, evidence, earlier, completing, source⟩
  | internal => simp_all
  | prepare | invoke | progress | settle | handoff | suspend => simp_all

/-- 決着を受け取っていないcallは、無関係な返却入力だけでは終結できない。 -/
theorem no_unrecorded_return (absent : s.receipts call = none)
    (step : Step policy rules records contract s event t) :
    event.returned ≠ some (call, result) := by
  intro returned
  cases step <;> simp_all

/-- Queueと同じcall・Batch・前列を用いたsession sendの発生。 -/
def InvocationAt (s t : State policy rules) (invocation : Invocation) : Prop :=
  s.module.executions invocation.call = false ∧ Active s.module.core invocation.call ∧
    ∃ record, s.module.core.calls invocation.call = some record ∧ invocation.batch = record.batch ∧
      invocation.before = s.session.messages ∧
      AgentSession.step s.session (.send invocation.input) = some t.session ∧
      invocation.use.serialPrompt = s.current.isNone ∧
      invocation.resources.selection = s.session.selection

/-- 実行中の結合は既存のものか、同じcallのsession sendからのみ生まれる。 -/
theorem current_source (step : Step policy rules records contract s event t)
    (known : t.current = some invocation) :
    s.current = some invocation ∨ InvocationAt s t invocation := by
  cases step with
  | internal | progress | suspend => exact Or.inl known
  | prepare | settle | returned | handoff => simp_all [prepare, settle, returnToQueue]
  | invoke s call record found fresh pending encode use running resources supply =>
    cases Option.some.inj known
    exact Or.inr ⟨fresh, pending, record, found, rfl, rfl,
      invoke_session s found fresh pending encode use, rfl, rfl⟩

/-- 実行中の結合の生成元を、有限経路内の同じsession sendまで遡る。 -/
theorem path_current_source (path : Path policy rules records contract s t)
    (known : t.current = some invocation) :
    s.current = some invocation ∨
      ∃ before event after, Path policy rules records contract s before ∧
        Step policy rules records contract before event after ∧ InvocationAt before after invocation := by
  induction path with
  | nil => exact Or.inl known
  | cons first rest ih =>
    rcases ih known with previous | ⟨before, event, after, earlier, issuing, source⟩
    · rcases current_source first previous with original | source
      · exact Or.inl original
      · exact Or.inr ⟨_, _, _, .nil _, first, source⟩
    · exact Or.inr ⟨before, event, after, .cons first earlier, issuing, source⟩

/-- 空台帳からの同じcallの完了は、経路中の相関済み実発行を伴う。 -/
theorem completion_has_invocation
    (path : Path policy rules records contract (initial policy rules previous selection history) s)
    (completion : CompletionAt s call receipt) :
    ∃ before event after,
      Step policy rules records contract before event after ∧ InvocationAt before after receipt.invocation := by
  obtain ⟨invocation, action, next, promise, final, provided, current, _, _, _, same, _⟩ := completion
  rcases path_current_source path current with impossible | ⟨before, event, after, _, issuing, source⟩
  · simp [initial] at impossible
  · exact ⟨before, event, after, issuing, same ▸ source⟩

/-- 同じ発行前状態と同じ終端後状態を、既存PromptHistorySpecにも接続する。
選択一致は稼働中経路の保存から、列の一致は内部記録の構成から導く。 -/
theorem completion_history
    (path : Path policy rules records contract (initial policy rules previous selection history) s)
    (completion : CompletionAt s call receipt) :
    ∃ issuing terminalSession action,
      Path policy rules records contract (initial policy rules previous selection history) issuing ∧
      AgentSession.step s.session action = some terminalSession ∧
      AgentSession.PromptHistorySpec ⟨receipt.prompt, issuing.session, terminalSession⟩ := by
  obtain ⟨invocation, action, next, promise, final, provided, current, _, _, terminalStep, same, promptEq⟩ := completion
  rcases path_current_source path current with impossible | ⟨issuing, event, after, earlier, _, source⟩
  · simp [initial] at impossible
  · obtain ⟨record, _, _, before, _⟩ := source.2.2
    refine ⟨issuing, next, action, earlier, terminalStep, receipt.spec, ?_, ?_, ?_⟩
    · exact (path_selection_preserved earlier).trans
        ((session_step_selection terminalStep).trans (path_selection_preserved path)).symm
    · exact receipt.before.trans ((congrArg Invocation.before same).trans before)
    · rw [promptEq]; rfl

/-- 完了記録と同じ発行を遡り、そのPromptAttempt.useのvalidを内部根拠と四条件から導く。
応答の有無・成功・observesFinalは根拠に使わない。 -/
theorem completion_use_valid
    (path : Path policy rules records contract (initial policy rules previous selection history) s)
    (completion : CompletionAt s call receipt) (cooperation : UseRemainder receipt.invocation.use) :
    receipt.prompt.use.valid := by
  obtain ⟨invocation, action, next, promise, final, provided, current, _, _, _, same, _⟩ := completion
  rcases path_current_source path current with impossible | ⟨issuing, event, after, _, _, source⟩
  · simp [initial] at impossible
  · obtain ⟨record, _, _, _, _, serialAt, _⟩ := source.2.2
    have quiet := execute_has_no_prompt issuing source.1 source.2.1
    have serial : receipt.invocation.use.serialPrompt = true := by
      rw [same, serialAt, quiet]; rfl
    rw [receipt.use]
    exact ⟨serial, cooperation⟩

/-- 導いた同じPromptAttempt.use.validをpreservesへ実際に渡す。rejectも対象であり、
successAddsや応答帰属から利用条件を逆算しない。 -/
theorem completion_preserves
    (path : Path policy rules records contract (initial policy rules previous selection history) s)
    (completion : CompletionAt s call receipt) (cooperation : UseRemainder receipt.invocation.use)
    (settled : Settled receipt.prompt.promise) :
    Preserves receipt.invocation.before receipt.prompt.atSettlement := by
  have valid := completion_use_valid path completion cooperation
  simpa only [receipt.before] using receipt.spec.preserves valid settled

/-- 利用条件の破れによる内部停止は、実promptを消したりAgent終結を捏造したりしない。 -/
theorem suspend_keeps_prompt (s : State policy rules) :
    ({ s with blocked := true } : State policy rules).current = s.current ∧
      ({ s with blocked := true } : State policy rules).session = s.session := ⟨rfl, rfl⟩

/-- 既存AgentUseの残る四条件と直列性宣言は別である。
本定理はBoolの意味を実行履歴へ結ぶ証明ではなく、validの境界を明記する。 -/
theorem valid_requires_annotation (use : AgentUse) :
    use.valid ↔ use.serialPrompt = true ∧ UseRemainder use := by
  simp [AgentUse.valid, UseRemainder]

end OperatorAgent.AgentModule.Runtime
