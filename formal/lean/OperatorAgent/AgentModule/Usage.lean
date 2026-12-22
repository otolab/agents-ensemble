import OperatorAgent.AgentModule.Reception

/-! # 同じ実発行の利用義務・応答帰属・提示前後の返却

既存経路の切り口だけを置く。新Program・台帳・listener/extension実行系ではない。
供給条件は同じcallの元宣言に残し、encoderや提示の純粋性で代用しない。
-/
namespace OperatorAgent.AgentModule.Usage

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary

section Connection
variable {policy : Policy} {rules : Interpretation} {p : Formation.Provision}
  {first s t : Formation.State policy rules} {c : Formation.Conditions}
  {invocation : Runtime.Invocation}

/-- 元currentなしから当該currentを作った既存Formation段。保存する新台帳ではない。 -/
def IssueAt (p : Formation.Provision) (s : Formation.State policy rules) (invocation : Runtime.Invocation) : Prop :=
  s.module.runtime.current = none ∧ ∃ t, Formation.Step p s none t ∧
    t.module.runtime.current = some invocation

/-- currentの新規由来は管理された実invoke。普通の内部段から新発行を作らない。 -/
theorem current_source (step : Formation.Step p s output t)
    (known : t.module.runtime.current = some invocation) :
    s.module.runtime.current = some invocation ∨ IssueAt p s invocation := by
  have original := step
  cases step with
  | inspect => exact Or.inl known
  | ordinary run noIssue => exact Or.inl (Formation.no_issue_current run noIssue known)
  | invoke used selected checked call record found fresh pending encode supply running =>
    exact Or.inr ⟨Runtime.execute_has_no_prompt _ fresh pending, _, original, known⟩
  | present checked showing =>
    cases showing <;> exact Or.inl known

/-- 同じcurrentを元Startのprefix中の実発行まで遡る。 -/
theorem issuing_origin (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first s)
    (known : s.module.runtime.current = some invocation) :
    ∃ issuing, Formation.Path (Formation.moduleInterface policy rules p) first issuing ∧ IssueAt p issuing invocation := by
  have find : first.module.runtime.current = some invocation ∨
      ∃ issuing, Formation.Path (Formation.moduleInterface policy rules p) first issuing ∧ IssueAt p issuing invocation := by
    refine Formation.Path.rec (i := Formation.moduleInterface policy rules p)
      (motive := fun a b _ => b.module.runtime.current = some invocation →
        a.module.runtime.current = some invocation ∨ ∃ issuing,
          Formation.Path (Formation.moduleInterface policy rules p) a issuing ∧ IssueAt p issuing invocation)
      (fun _ h => Or.inl h) ?_ path known
    intro a b last event step rest ih h
    rcases ih h with earlier | ⟨issuing, preceding, issued⟩
    · rcases current_source step earlier with old | issued
      · exact Or.inl old
      · exact Or.inr ⟨a, .nil _, issued⟩
    · exact Or.inr ⟨issuing, .cons step preceding, issued⟩
  rcases find with impossible | source
  · obtain ⟨_, _, initial, _⟩ := start
    rw [initial] at impossible
    cases impossible
  · exact source

/-- 内部の入力/Batch/直列性と、元供給宣言の三条件の保存を同じ実invokeから得る。
trueを作るのはserialだけ。selection照合後のsameLogも元writer等条件を残す。 -/
theorem issue_facts (issued : IssueAt p s invocation) (bound : Formation.Bound s) :
    (∃ record, ∃ encode : Batch → Nat, s.module.runtime.module.core.calls invocation.call = some record ∧
      invocation.batch = record.batch ∧ invocation.input = encode invocation.batch ∧
      ∀ request, request ∈ invocation.batch → request ∈ s.module.runtime.module.core.requests) ∧
    invocation.use.serialPrompt = true ∧
    invocation.use.managedExtensions = invocation.supply.use.managedExtensions ∧
    invocation.use.sameLog = invocation.supply.use.sameLog ∧
    invocation.use.listenerSafe = invocation.supply.use.listenerSafe := by
  obtain ⟨quiet, target, step, known⟩ := issued
  cases step with
  | inspect =>
    change s.module.runtime.current = some invocation at known
    rw [quiet] at known
    cases known
  | ordinary run noIssue =>
    have old := Formation.no_issue_current run noIssue known
    rw [quiet] at old
    cases old
  | invoke used selected checked call record found fresh pending encode supply running =>
    cases Option.some.inj known
    have serial := Runtime.execute_has_no_prompt s.module.runtime fresh pending
    have selection : s.module.runtime.session.selection = used.selection := by rw [selected]; exact bound.1
    refine ⟨⟨record, encode, found, rfl, rfl, ?_⟩, ?_, rfl, ?_, rfl⟩
    · intro request member
      obtain ⟨previous, path⟩ := Queue.reachable_path s.module.runtime.module.reachable
      exact Queue.call_members_held path found member
    · simp [Runtime.callUse, serial]
    · simp [Runtime.callUse, Formation.issueUse, selection]

/-- 元の三供給条件のfalseは、内部の直列性/選択照合でtrueにならない。発行拒否とは別。 -/
theorem original_false (issued : IssueAt p s invocation) (bound : Formation.Bound s)
    (missing : invocation.supply.use.managedExtensions = false ∨
      invocation.supply.use.sameLog = false ∨ invocation.supply.use.listenerSafe = false) : ¬ invocation.use.valid := by
  intro valid
  have facts := (issue_facts issued bound).2
  rcases missing with extensions | log | listener
  · have impossible := (facts.2.1.symm.trans valid.2.1).symm.trans extensions
    cases impossible
  · have impossible := (facts.2.2.1.symm.trans valid.2.2.1).symm.trans log
    cases impossible
  · have impossible := (facts.2.2.2.symm.trans valid.2.2.2.1).symm.trans listener
    cases impossible

/-- 原Start→実発行→同じ終端member。応答由来にはvalidや成功を後付けしない。 -/
theorem origin (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first s)
    (w : Resumption.Settlement p s) (provided : w.receipt.prompt.provided = some (reply, reason)) :
    p.records.prompts w.receipt.prompt ∧ w.invocation.resources = p.resources ∧
    (∃ issuing, Formation.Path (Formation.moduleInterface policy rules p) first issuing ∧
      IssueAt p issuing w.invocation ∧
      ∃ record, ∃ encode : Batch → Nat, issuing.module.runtime.module.core.calls w.invocation.call = some record ∧
        w.invocation.batch = record.batch ∧ w.receipt.prompt.input = encode w.invocation.batch ∧
        ∀ request, request ∈ w.invocation.batch → request ∈ issuing.module.runtime.module.core.requests) ∧
    w.receipt.prompt.actualFinal = some (reply, reason) ∧ reply ∈ w.receipt.prompt.generatedAfterInput ∧
    w.commit.module.runtime.receipts w.invocation.call = some w.receipt := by
  have source := Resumption.settlement_origin start path w
  obtain ⟨issuing, preceding, issued⟩ := issuing_origin start path w.known
  have facts := issue_facts issued (Formation.path_bound preceding (Formation.start_bound start))
  have response := Runtime.receipt_response w.receipt provided
  refine ⟨source.1, source.2.1, ⟨issuing, preceding, issued, facts.1⟩, response.1, response.2, ?_⟩
  simp [Resumption.Settlement.commit, Runtime.settle, Queue.put, Resumption.Settlement.receipt]

/-- 三協力は元CallSupplyの既存条件。内部発行事実から同じReceipt.useへ移して適用する。 -/
theorem obligations (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first s)
    (w : Resumption.Settlement p s) (cooperation : Formation.Cooperation w.invocation.supply.use)
    (supplied : w.invocation.supply.PersistentAt w.invocation.resources w.invocation.call)
    (settled : Settled w.receipt.prompt.promise) :
    w.receipt.prompt.use.valid ∧ Preserves w.invocation.before w.receipt.prompt.atSettlement := by
  obtain ⟨issuing, preceding, issued⟩ := issuing_origin start path w.known
  have facts := (issue_facts issued (Formation.path_bound preceding (Formation.start_bound start))).2
  have same : Formation.Cooperation w.invocation.use := by
    rcases cooperation with ⟨extensions, log, listener⟩
    exact ⟨facts.2.1.trans extensions, facts.2.2.1.trans log, facts.2.2.2.trans listener⟩
  exact Formation.completion_preserves_managed start path w.completion same supplied settled

/-- Agent応答とHarness状況のいずれの付随提示も、対象/資源/実行印/Receiptを全て保つ。 -/
theorem presentation_frame (shown : Formation.Step p s (some output) t) :
    t.module.runtime = s.module.runtime ∧ t.chosen = s.chosen ∧ t.inspected = s.inspected := by
  cases shown with
  | present checked showing => cases showing <;> exact ⟨rfl, rfl, rfl⟩

/-- 原状態で可能な非発行段（返却/必要なhandoff等）は同じ前提のまま提示後も可能。
返却可能性自体や対象付き制御の前提を無条件に作らない。 -/
theorem after_presentation (shown : Formation.Step p s (some output) t)
    (run : Runtime.Step policy rules p.records p.contract s.module.runtime event next)
    (noIssue : event.executed = none) :
    ∃ u, Formation.Step p t none u ∧ u.module.runtime = next ∧ u.module.outputs = t.module.outputs := by
  have preserved := (presentation_frame shown).1
  refine ⟨{ t with module := { t.module with runtime := next } }, .ordinary ?_ noIssue, rfl, rfl⟩
  simpa only [preserved] using run

/-- 同じ実発行・供給・応答から提示まで接続し、その前後で必要な非発行段を保持する。 -/
theorem connected (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first s)
    (w : Resumption.Settlement p s) (checked : Formation.Confirmed s)
    (cooperation : Formation.Cooperation w.invocation.supply.use)
    (supplied : w.invocation.supply.PersistentAt w.invocation.resources w.invocation.call)
    (settled : Settled w.receipt.prompt.promise)
    (provided : w.receipt.prompt.provided = some (reply, reason)) :
    (∃ issuing, Formation.Path (Formation.moduleInterface policy rules p) first issuing ∧
      IssueAt p issuing w.invocation ∧
      ∃ record, ∃ encode : Batch → Nat, issuing.module.runtime.module.core.calls w.invocation.call = some record ∧
        w.invocation.batch = record.batch ∧ w.receipt.prompt.input = encode w.invocation.batch ∧
        ∀ request, request ∈ w.invocation.batch → request ∈ issuing.module.runtime.module.core.requests) ∧
    w.receipt.prompt.use.valid ∧ Preserves w.invocation.before w.receipt.prompt.atSettlement ∧
    p.records.prompts w.receipt.prompt ∧ w.invocation.resources = p.resources ∧
    w.receipt.prompt.actualFinal = some (reply, reason) ∧ reply ∈ w.receipt.prompt.generatedAfterInput ∧
    ∃ shown, Formation.Step p w.commit (some (.agent reply)) shown ∧
      shown.module.runtime.receipts w.invocation.call = some w.receipt ∧
      shown.module.runtime = w.commit.module.runtime ∧
      ∀ event next, Runtime.Step policy rules p.records p.contract w.commit.module.runtime event next →
        event.executed = none → ∃ u, Formation.Step p shown none u ∧ u.module.runtime = next := by
  have source := origin start path w provided
  have use := obligations start path w cooperation supplied settled
  obtain ⟨shown, showing⟩ := Formation.presentation_available
    (Formation.step_confirmed w.commit_step checked) source.2.2.2.2.2
    provided
  have frame := (presentation_frame showing).1
  refine ⟨source.2.2.1, use.1, use.2, source.1, source.2.1, source.2.2.2.1, source.2.2.2.2.1,
    shown, showing, ?_, frame, ?_⟩
  · rw [frame]; exact source.2.2.2.2.2
  · intro event next run noIssue
    obtain ⟨u, step, same, _⟩ := after_presentation showing run noIssue
    exact ⟨u, step, same⟩

end Connection

namespace Example
abbrev source := Formation.Example.provision
abbrev policy := Formation.Example.policy
abbrev rules := Formation.Example.rules
abbrev finish := Resumption.Example.finish

/-- 元受付message7→Batch→input10→同じ実行の提供応答11。供給条件と別の帰属接続。 -/
theorem attribution : source.records.prompts finish.receipt.prompt ∧
    finish.invocation.batch = [Queue.Example.m1] ∧ finish.receipt.prompt.input = 10 ∧
    finish.receipt.prompt.actualFinal = some (11, .stop) ∧ 11 ∈ finish.receipt.prompt.generatedAfterInput := by
  have linked := origin Formation.Example.start Formation.Example.to_running finish (reply := 11) (reason := .stop) rfl
  exact ⟨linked.1, rfl, rfl, linked.2.2.2.1, linked.2.2.2.2.1⟩

/-- 受領登録後、提示せず直接既存returnedを反映できる。handoffの省略政策を新設しない。 -/
theorem return_core : Queue.Step policy RuntimeExample.completed.module.core (.returned 0 .succeeded) []
    (Queue.finish RuntimeExample.completed.module.core 0 { Queue.Example.firstCall with issued := true }
      (.returned .succeeded) .succeeded) :=
  .returned _ _ _ _ _ rfl rfl (by decide) ⟨rfl, rfl⟩

def returned := Runtime.returnToQueue RuntimeExample.completed return_core rfl

/-- Presentation未実行は例外発生とは別。元の成立prefixから提示なしで返却まで到達する。 -/
theorem without_presentation : Formation.Path (Formation.moduleInterface policy rules source)
    Formation.Example.first (Formation.Example.wrap returned) ∧
    (Formation.Example.wrap returned).module.outputs = [] :=
  ⟨Formation.Example.to_received.append (.cons (.ordinary
    (.returned RuntimeExample.completed 0 RuntimeExample.receipt .succeeded rfl rfl
      (.success ⟨rfl, 11, rfl⟩) return_core rfl) rfl) (.nil _)), rfl⟩

/-- 同じ提示段の前後で全runtimeが等しく、実行印/対象/制御/Receiptも変わらない。 -/
theorem shown_frame : Formation.Example.shown.module.runtime = RuntimeExample.completed ∧
    Formation.Example.shown.module.runtime.receipts 0 = some RuntimeExample.receipt ∧
    Formation.Example.shown.module.runtime.module.executions 0 = true ∧
    Formation.Example.shown.module.outputs = [.agent 11] := ⟨rfl, rfl, rfl, rfl⟩

/-- 元の同じ返却段が、同じAgent応答の提示後も可能。 -/
theorem with_presentation : ∃ t, Formation.Step source Formation.Example.shown none t ∧
    t.module.runtime = returned ∧ t.module.outputs = [.agent 11] :=
  after_presentation Formation.Example.show_step
    (.returned RuntimeExample.completed 0 RuntimeExample.receipt .succeeded rfl rfl
      (.success ⟨rfl, 11, rfl⟩) return_core rfl) rfl

/-- 成立・元供給条件→同じ応答提示→同じ必要返却までの非空な条件付き接続。 -/
theorem complete : finish.receipt.prompt.use.valid ∧
    Preserves finish.invocation.before finish.receipt.prompt.atSettlement ∧
    ∃ shown, Formation.Step source finish.commit (some (.agent 11)) shown ∧
      ∃ t, Formation.Step source shown none t ∧ t.module.runtime = returned := by
  have linked := connected Formation.Example.start Formation.Example.to_running finish ⟨[], rfl⟩
    ⟨rfl, rfl, rfl⟩ ⟨rfl, rfl, rfl⟩ (Or.inl rfl) (reply := 11) (reason := .stop) rfl
  obtain ⟨shown, showing, _, _, continuation⟩ := linked.2.2.2.2.2.2.2
  exact ⟨linked.2.1, linked.2.2.1, shown, showing, continuation _ _
    (.returned RuntimeExample.completed 0 RuntimeExample.receipt .succeeded rfl rfl
      (.success ⟨rfl, 11, rfl⟩) return_core rfl) rfl⟩

/-- 同じ成立点から、提示なし/ありの双方が同じ返却後runtimeへ至る。違いは提示列だけ。 -/
theorem both_paths : ∃ unshown shown,
    Formation.Path (Formation.moduleInterface policy rules source) Formation.Example.first unshown ∧
    Formation.Path (Formation.moduleInterface policy rules source) Formation.Example.first shown ∧
    unshown.module.runtime = returned ∧ shown.module.runtime = returned ∧
    unshown.module.outputs = [] ∧ shown.module.outputs = [.agent 11] ∧
    shown.module.runtime.receipts 0 = some RuntimeExample.receipt ∧
    shown.module.runtime.module.executions 0 = true ∧ ¬ Active shown.module.runtime.module.core 0 := by
  obtain ⟨shown, step, runtime, outputs⟩ := with_presentation
  refine ⟨Formation.Example.wrap returned, shown, without_presentation.1,
    Formation.Example.response_path.append (.cons step (.nil _)), rfl, runtime, rfl, outputs, ?_, ?_, ?_⟩
  · rw [runtime]; rfl
  · rw [runtime]; rfl
  · rw [runtime]
    simp [returned, Runtime.returnToQueue, Flow.advance, Queue.finish, Queue.updateCall, Queue.put, Active]

/-- handoffを使う場合も元Receipt/成功/Batch一致/quiet等を消さず、提示後へ運べる。 -/
theorem handoff_after_presentation : ∃ t, Formation.Step source Formation.Example.shown none t ∧
    t.module.runtime = RuntimeExample.handed ∧ t.module.outputs = [.agent 11] :=
  after_presentation Formation.Example.show_step
    (.handoff RuntimeExample.completed 0 RuntimeExample.receipt _ rfl rfl ⟨rfl, 11, rfl⟩ rfl rfl rfl) rfl

/-- 提示から別slot/別資源の受領を作らず、同じcallの実行回数も増やせない。 -/
theorem presentation_boundary : Formation.Example.shown.module.runtime.receipts 1 = none ∧
    Formation.Example.shown.module.runtime.receipts 0 ≠ some Formation.Example.foreignReceipt ∧
    ∀ event target, Runtime.Step policy rules source.records source.contract
      Formation.Example.shown.module.runtime event target → event.executed ≠ some 0 := by
  refine ⟨rfl, Formation.Example.foreign_rejected.2, ?_⟩
  intro event target step repeated
  exact ((Runtime.step_guarantees step).executionKnown 0 repeated).2.1 rfl

/-- 別call/資源の供給は元callの利用条件へ流用できない。 -/
theorem foreign_supply (other : CallSupply) (wrong : other.resources ≠ source.resources ∨ other.call ≠ 0) :
    ¬ (Runtime.callUse RuntimeExample.prepared
      (Formation.issueUse (Formation.Example.wrap RuntimeExample.prepared) source.resources 0 other)).valid :=
  Formation.Example.other_supply_not_valid other wrong

/-- 元falseをpersistent設定で上書きしないが、発行拒否の新政策にはしない。 -/
theorem false_still_issued : Formation.Path (Formation.moduleInterface policy rules source)
    Formation.Example.first Formation.Example.missingIssued ∧
    ∃ invocation, Formation.Example.missingIssued.module.runtime.current = some invocation ∧
      invocation.use.persistentSession = false ∧ ¬ invocation.use.valid := by
  have boundary := Formation.Example.setting_not_supply
  refine ⟨boundary.1, _, rfl, ?_⟩
  exact (boundary.2.2.2 _ rfl).2

end Example
end OperatorAgent.AgentModule.Usage
