import OperatorAgent.AgentModule.FormationInterface
import OperatorAgent.AgentModule.Presentation

/-! # Harnessが成立させ維持するModuleとExternal会話の対応

既存Externalの採用記録は選んだ資源に一度だけ結び付ける。実発行では確認済みの
資源を選び、Invocationへ実引数として保存する。通常遷移・終端・提示は同じ
Runtime/Presentationを用いる。別wrapper Agentやfactoryの実装ではない。

`Fresh`は理想状態についての意味的成立条件であって観測APIではない。
既存Externalにcreate契約がないため、実生成結果からFreshを得る証明はここにはない。
Harnessの知識は実際のreadMessages成功のsnapshotだけで、idleや全記録性は推論しない。
-/
namespace OperatorAgent.AgentModule.Formation

open OperatorAgent.Harness OperatorAgent.Harness.Queue External.Runtime External.Runtime.AgentBoundary

/-- 提供された一組の資源に属する既存の記録・既存採用契約。新External仮定ではない。
実handle/保存先とこの理想記録との適合は別途必要。 -/
structure Provision where
  resources : Resources
  initialAgent : AgentSession.State
  records : SessionRecords
  contract : AdoptedAgentContract records

/-- 新規の意味的条件。過去の列を持つ任意Stateの採用やresumeとは異なる。 -/
def Fresh (agent : AgentSession.State) : Prop :=
  agent.messages = [] ∧ agent.summaries = [] ∧ agent.phase = .idle ∧ agent.context = []

/-- 確認snapshotと選択資源はHarnessの状態。Agent理想状態全体を観測済みとしない。 -/
structure State (policy : Harness.Queue.Policy) (rules : Interpretation) where
  module : Presentation.State policy rules
  chosen : Resources
  inspected : Option (AgentSession.Selection × List Nat) := none

/-- 与えられた資源で内部状態を用意するだけ。これ単独は生成成功の主張ではない。 -/
def prepare (p : Provision) (previous : Previous) : State policy rules :=
  ⟨⟨Runtime.initial policy rules previous p.resources.selection [], []⟩, p.resources, none⟩

/-- 新規成立の意味的関係。実Agent理想状態も同じ初期会話でなければならない。 -/
def Start (p : Provision) (c : Conditions) (s : State policy rules) : Prop :=
  c.resources = p.resources ∧ c.admissible ∧ s = prepare p c.previous ∧
  Fresh p.initialAgent ∧ p.initialAgent.selection = c.resources.selection ∧
    s.module.runtime.session = p.initialAgent

/-- 用意した内部状態が空でも、与えられたAgentが新規条件を満たさなければ成立しない。 -/
theorem nonfresh_start_impossible (notFresh : ¬ Fresh p.initialAgent) : ¬ Start p c s := by
  intro start
  exact notFresh start.2.2.2.1

/-- 同じ選択に対するread成功を保持したという、Harnessが利用できる根拠。 -/
def Confirmed (s : State policy rules) : Prop := ∃ values, s.inspected = some (s.chosen.selection, values)

/-- 実選択・方式選択と、同じ資源/当該callの供給側条件を合わせる内部管理。
persistentSessionは供給宣言を残し、タグだけから充足へ昇格させない。 -/
def issueUse (s : State policy rules) (used : Resources) (call : Ref) (supply : CallSupply) : AgentUse :=
  { supply.use with
    persistentSession := supply.persistentFlag used call
    sameLog := decide (s.module.runtime.session.selection = used.selection) && supply.use.sameLog }

/-- 失敗readで過去の成功snapshotを捏造・上書きしない。snapshotは最新履歴とは限らない。 -/
def inspect (s : State policy rules) (requested : AgentSession.Selection) (readable : Bool) : State policy rules :=
  { s with inspected := if requested = s.chosen.selection then
      match AgentSession.readMessages s.module.runtime.session requested readable with
      | some values => some (requested, values)
      | none => s.inspected
    else s.inspected }

/-- 通常処理は既存Runtime。発行だけは任意の供給use・資源を通さず内部管理を通す。 -/
inductive Step (p : Provision) : State policy rules → Option Presentation.Output → State policy rules → Prop where
  | inspect (s) (requested) (readable) : Step p s none (inspect s requested readable)
  | ordinary {s : State policy rules} {event} {next}
      (run : Runtime.Step policy rules p.records p.contract s.module.runtime event next)
      (noIssue : event.executed = none) :
      Step p s none { s with module := { s.module with runtime := next } }
  | invoke (s : State policy rules) (used : Resources) (selected : used = s.chosen)
      (checked : Confirmed s) (call) (record) (found) (fresh) (pending)
      (encode) (supply) (running : s.module.runtime.blocked = false) :
      Step p s none { s with module := { s.module with runtime := Runtime.invoke s.module.runtime call record found fresh pending encode (issueUse s used call supply) used supply } }
  | present {s : State policy rules} {output next}
      (checked : Confirmed s)
      (showing : Presentation.Step policy rules p.records p.contract s.module (some output) next) :
      Step p s (some output) { s with module := next }

variable {policy : Harness.Queue.Policy} {rules : Interpretation} {p : Provision}
  {s t first : State policy rules} {event : Option Presentation.Output} {c : Conditions}

/-- persistentSession以外の三協力。既存四条件を三つへ減らすものではなく、
persistentSessionは同じ資源/当該callのCallSupply.PersistentAtとして別に要求する。 -/
def Cooperation (use : AgentUse) : Prop :=
  use.managedExtensions = true ∧ use.sameLog = true ∧ use.listenerSafe = true

/-- 実使用資源と、同じInvocationに保持した供給宣言から構成したflagの対応。
供給側の条件が欠けた場合もfalseを保存し、無条件な利用条件充足とはしない。 -/
def Bound (s : State policy rules) : Prop :=
  s.module.runtime.session.selection = s.chosen.selection ∧
  s.chosen.recording = .persistent ∧
  (∀ invocation, s.module.runtime.current = some invocation →
    invocation.resources = s.chosen ∧ invocation.use.persistentSession =
      invocation.supply.persistentFlag invocation.resources invocation.call) ∧
  (∀ call receipt, s.module.runtime.receipts call = some receipt →
    receipt.invocation.resources = s.chosen ∧ receipt.invocation.use.persistentSession =
      receipt.invocation.supply.persistentFlag receipt.invocation.resources receipt.invocation.call)

/-- 同じ実発行useのpersistentSession=trueには、保存した同じ資源/当該callの
供給条件が必要。内部の設定・保存だけではtrueを導けない。 -/
theorem issued_persistent_requires_supply (bound : Bound s) (known : s.module.runtime.current = some invocation)
    (persistent : invocation.use.persistentSession = true) :
    invocation.supply.PersistentAt s.chosen invocation.call := by
  have used := bound.2.2.1 invocation known
  have supplied := CallSupply.persistentFlag_requires_supply (used.2.symm.trans persistent)
  rw [used.1] at supplied
  exact supplied

/-- 供給側の既存条件が欠ければ、persistent設定を選択・保持していても当該use.validは得られない。
発行そのものの禁止や、新たな異常処理政策を意味しない。 -/
theorem missing_supply_not_valid (bound : Bound s) (known : s.module.runtime.current = some invocation)
    (missing : ¬ invocation.supply.PersistentAt s.chosen invocation.call) : ¬ invocation.use.valid := by
  intro valid
  exact missing (issued_persistent_requires_supply bound known valid.2.2.2.2)

/-- read成功の選択は実sessionの選択。空列からidleを知るという命題ではない。 -/
theorem read_selection (agent : AgentSession.State) (requested) (readable) (values)
    (read : AgentSession.readMessages agent requested readable = some values) : requested = agent.selection := by
  unfold AgentSession.readMessages at read
  split at read
  · contradiction
  · split at read
    · assumption
    · contradiction

/-- 発行を除いたRuntime遷移は新しいInvocationを紛れ込ませない。 -/
theorem no_issue_current (run : Runtime.Step policy rules records contract before observation after)
    (noIssue : observation.executed = none) (known : after.current = some invocation) : before.current = some invocation := by
  cases run with
  | internal | progress | suspend => exact known
  | invoke => cases noIssue
  | prepare | settle | returned | handoff => cases known

/-- 同じ資源/当該callの既存persistentSession供給条件と三協力、内部の非重複・
選択照合・方式選択を合わせ、同じ発行useのvalidを得る。valid全体は仮定しない。 -/
theorem controlled_use_valid (s : State policy rules) (bound : Bound s) (selected : used = s.chosen)
    (fresh : s.module.runtime.module.executions call = false)
    (pending : Active s.module.runtime.module.core call) (cooperation : Cooperation supply.use)
    (supplied : supply.PersistentAt used call) :
    (Runtime.callUse s.module.runtime { issueUse s used call supply with
      persistentSession := (issueUse s used call supply).persistentSession && supply.use.persistentSession }).valid := by
  apply Runtime.callUse_valid s.module.runtime fresh pending
  rcases cooperation with ⟨extensions, log, listener⟩
  rcases supplied with ⟨resource, sameCall, persistent⟩
  simp [Runtime.UseRemainder, issueUse, CallSupply.persistentFlag, resource, sameCall,
    selected, bound.1, bound.2.1, extensions, log, listener, persistent]

/-- 発行時に、選択資源・発行先selection・実保存useを結び付ける。 -/
theorem issued_bound (s : State policy rules) (bound : Bound s) (used : Resources) (selected : used = s.chosen)
    (call) (record) (found) (fresh) (pending) (encode) (supply) :
    let next := Runtime.invoke s.module.runtime call record found fresh pending encode (issueUse s used call supply) used supply
    ∀ invocation, next.current = some invocation →
      invocation.resources = s.chosen ∧ invocation.use.persistentSession =
        invocation.supply.persistentFlag invocation.resources invocation.call := by
  subst used
  dsimp only
  intro invocation known
  cases Option.some.inj known
  constructor
  · change { s.chosen with selection := s.module.runtime.session.selection } = s.chosen
    rw [bound.1]
  · change (supply.persistentFlag s.chosen call && supply.use.persistentSession) = supply.persistentFlag
      { s.chosen with selection := s.module.runtime.session.selection } call
    rw [bound.1]
    simp [CallSupply.persistentFlag, Bool.and_assoc]

/-- 成立後の各遷移が同じ資源・同じcallの実使用を保つ。 -/
theorem step_bound (step : Step p s event t) (bound : Bound s) : Bound t := by
  rcases bound with ⟨selection, persistent, current, receipts⟩
  cases step with
  | inspect => exact ⟨selection, persistent, current, receipts⟩
  | @ordinary event next run noIssue =>
    refine ⟨?_, persistent, ?_, ?_⟩
    · exact (Runtime.selection_preserved run).trans selection
    · intro invocation known
      exact current invocation (no_issue_current run noIssue known)
    · intro call receipt known
      rcases Runtime.receipt_source run known with old | terminal
      · exact receipts call receipt old
      · obtain ⟨invocation, _, _, _, _, _, known, _, _, _, same, _⟩ := terminal
        rw [same]
        exact current invocation known
  | invoke used selected checked call record found fresh pending encode cooperation running =>
    exact ⟨selection, persistent,
      issued_bound _ ⟨selection, persistent, current, receipts⟩ used selected call record found fresh pending encode cooperation,
      receipts⟩
  | present checked showing =>
    cases showing with
    | reply => exact ⟨selection, persistent, current, receipts⟩
    | processing => exact ⟨selection, persistent, current, receipts⟩
    | rejected => exact ⟨selection, persistent, current, receipts⟩
    | blocked => exact ⟨selection, persistent, current, receipts⟩

/-- 確認は内部遷移で失われない。失敗readを成功扱いしない。 -/
theorem step_confirmed (step : Step p s event t) (checked : Confirmed s) : Confirmed t := by
  cases step with
  | inspect requested readable =>
    unfold Confirmed inspect
    split
    · rename_i selected
      split
      · rename_i values read
        exact ⟨values, by rw [selected]⟩
      · exact checked
    · exact checked
  | ordinary => exact checked
  | invoke => exact checked
  | present => exact checked

/-- 同じ選択を実際に読めれば確認根拠を得る。idle/旧callの終結は結論に含めない。 -/
theorem successful_check (s : State policy rules) (bound : Bound s) :
    Confirmed (inspect s s.chosen.selection true) := by
  exact ⟨s.module.runtime.session.messages, by simp [inspect, AgentSession.readMessages, bound.1]⟩

/-- 確認snapshotは本当にread成功で作られる。任意の利用可能性Boolの反映ではない。 -/
theorem step_inspection_source (step : Step p s event t) (known : t.inspected = some (selection, values)) :
    s.inspected = some (selection, values) ∨
      ∃ readable, AgentSession.readMessages s.module.runtime.session selection readable = some values := by
  cases step with
  | inspect requested readable =>
    unfold inspect at known
    split at known
    · split at known
      · rename_i actual read
        obtain ⟨rfl, rfl⟩ := Prod.mk.inj (Option.some.inj known)
        exact Or.inr ⟨readable, read⟩
      · exact Or.inl known
    · exact Or.inl known
  | ordinary | invoke | present => exact Or.inl known

/-- 確認済みの同じ会話の受取には、実際に示す遷移がある。配送必達ではない。 -/
theorem presentation_available (checked : Confirmed s) (known : s.module.runtime.receipts call = some receipt)
    (provided : receipt.prompt.provided = some (reply, reason)) :
    ∃ t, Step p s (some (.agent reply)) t :=
  ⟨{ s with module := Presentation.emit s.module (.agent reply) },
    .present checked (.reply s.module call receipt reply reason known provided)⟩

/-- 成立後の外形へ、実Invocation/Receiptと提示由来を射影する。 -/
def view (s : State policy rules) : View where
  resources := s.chosen
  newConversation := Fresh s.module.runtime.session
  confirmed := Confirmed s
  invocation used := ∃ invocation, s.module.runtime.current = some invocation ∧ invocation.resources = used
  receipt used := ∃ call receipt, s.module.runtime.receipts call = some receipt ∧ receipt.invocation.resources = used
  offered reply used := ∃ call receipt reason, s.module.runtime.receipts call = some receipt ∧
    receipt.prompt.provided = some (reply, reason) ∧ receipt.invocation.resources = used
  presentation := Presentation.view s.module

/-- 参照先の選択はHarness自身の遷移で保持する。 -/
theorem step_chosen (step : Step p s event t) : t.chosen = s.chosen := by
  cases step <;> rfl

/-- 既存Runtime/Presentationへ投影できるため、元の受付・包含・直列性等を失わない。 -/
theorem step_projection (step : Step p s event t) :
    Presentation.Step policy rules p.records p.contract s.module event t.module ∨ t.module = s.module := by
  cases step with
  | inspect => exact Or.inr rfl
  | ordinary run => exact Or.inl (.internal _ _ _ run)
  | invoke used selected checked call record found fresh pending encode cooperation running =>
    exact Or.inl (.internal _ _ _ (.invoke _ call record found fresh pending encode _ running used cooperation))
  | present checked showing => exact Or.inl showing

/-- 成立・対応維持の外形実装。 -/
def moduleInterface (policy : Harness.Queue.Policy) (rules : Interpretation) (p : Provision) : Interface where
  State := State policy rules
  view := view
  start := Start p
  step := Step p

/-- 新規理想状態と資源選択が与えられた場合だけ、用意したModuleと同じ会話になる。 -/
theorem prepare_matches (p : Provision) (previous : Previous) (agent : AgentSession.State)
    (fresh : Fresh agent) (selected : agent.selection = p.resources.selection) :
    (prepare p previous : State policy rules).module.runtime.session = agent := by
  cases agent with
  | mk selection messages summaries phase context =>
    rcases fresh with ⟨rfl, rfl, rfl, rfl⟩
    change selection = p.resources.selection at selected
    subst selection
    rfl

/-- 同じModule外形の連続した経路をつなぐ。 -/
theorem Path.append {i : Interface} {a b c : i.State} (first : Path i a b) (second : Path i b c) : Path i a c := by
  induction first with
  | nil => exact second
  | cons step rest ih => exact .cons step (ih second)

/-- 新規成立時の空台帳・空の進行中呼出しから資源対応を開始する。 -/
theorem start_bound (start : Start p c s) : Bound s := by
  obtain ⟨same, admissible, rfl, _⟩ := start
  refine ⟨rfl, ?_, ?_, ?_⟩
  · change p.resources.recording = .persistent
    rw [← same]
    exact admissible
  · intro invocation known
    cases known
  · intro call receipt known
    cases known

/-- 到達可能状態のInvocation/Receiptに、同じ実使用資源を保持する。 -/
theorem path_bound (path : Path (moduleInterface policy rules p) first s) (bound : Bound first) : Bound s := by
  refine Path.rec (i := moduleInterface policy rules p) (motive := fun first last _ => Bound first → Bound last)
    (fun _ h => h) ?_ path bound
  intro before middle last event step rest ih h
  exact ih (step_bound step h)

/-- 経路全体でも選択された資源を保持する。 -/
theorem path_chosen (path : Path (moduleInterface policy rules p) first s) : s.chosen = first.chosen := by
  refine Path.rec (i := moduleInterface policy rules p) (motive := fun first last _ => last.chosen = first.chosen)
    (fun _ => rfl) ?_ path
  intro before middle last event step rest ih
  exact ih.trans (step_chosen step)

/-- 到達した確認snapshotにも、同じ会話で行った実readの先行段がある。 -/
theorem inspection_source (path : Path (moduleInterface policy rules p) first s)
    (known : s.inspected = some (selection, values)) :
    first.inspected = some (selection, values) ∨
      ∃ before readable, Path (moduleInterface policy rules p) first before ∧
        AgentSession.readMessages before.module.runtime.session selection readable = some values := by
  refine Path.rec (i := moduleInterface policy rules p) (motive := fun first last _ =>
    last.inspected = some (selection, values) → first.inspected = some (selection, values) ∨
      ∃ before readable, Path (moduleInterface policy rules p) first before ∧
        AgentSession.readMessages before.module.runtime.session selection readable = some values)
    (fun _ h => Or.inl h) ?_ path known
  intro before middle last event step rest ih known
  rcases ih known with earlier | ⟨source, readable, sourcePath, read⟩
  · rcases step_inspection_source step earlier with original | ⟨readable, read⟩
    · exact Or.inl original
    · exact Or.inr ⟨before, readable, .nil _, read⟩
  · exact Or.inr ⟨source, readable, .cons step sourcePath, read⟩

/-- 同じModuleの具体的提示経路へ接続する。 -/
theorem presentation_path (path : Path (moduleInterface policy rules p) first s) :
    Presentation.Path policy rules p.records p.contract first.module s.module := by
  apply Path.rec (i := moduleInterface policy rules p) (motive := fun first last _ =>
    Presentation.Path policy rules p.records p.contract first.module last.module) ?_ ?_ path
  · intro first
    exact .nil _
  · intro before middle last event step rest ih
    rcases step_projection step with showing | same
    · exact .cons showing ih
    · exact same ▸ ih

/-- 対応と内部資源管理を使い、独立外形の一段の保証を導く。 -/
theorem step_guarantees (step : Step p s event t) (bound : Bound s) : Guarantees (view s) event (view t) := by
  have after := step_bound step bound
  refine ⟨step_chosen step, step_confirmed step, ?_, ?_, ?_⟩
  · rintro used ⟨invocation, known, same⟩
    exact same.symm.trans (after.2.2.1 invocation known).1
  · rintro used ⟨call, receipt, known, same⟩
    exact same.symm.trans (after.2.2.2 call receipt known).1
  · intro reply shown
    subst event
    cases step with
    | present checked showing =>
      obtain ⟨call, receipt, reason, known, provided⟩ := Presentation.reply_source showing
      exact ⟨checked, ⟨call, receipt, reason, known, provided, (bound.2.2.2 call receipt known).1⟩,
        (Presentation.step_guarantees showing).agent reply rfl⟩

/-- 新規の意味的成立条件と、その後の発行・受取・提示の対応維持を一緒に証明する。 -/
theorem satisfies : Satisfies (moduleInterface policy rules p) := by
  constructor
  · intro c s start
    obtain ⟨same, admissible, rfl, fresh, selected, actual⟩ := start
    refine ⟨admissible, same.symm, ?_⟩
    change Fresh (prepare p c.previous).module.runtime.session
    rw [actual]
    exact fresh
  · intro c first s event t start path step
    exact step_guarantees step (path_bound path (start_bound start))

/-- 違う資源で発生したReceiptは、同じ内容でもこの会話の受領記録と交換できない。 -/
theorem foreign_receipt_impossible (start : Start p c first)
    (path : Path (moduleInterface policy rules p) first s)
    (foreign : receipt.invocation.resources ≠ p.resources) :
    s.module.runtime.receipts call ≠ some receipt := by
  intro known
  have bound := path_bound path (start_bound start)
  have chosen := path_chosen path
  obtain ⟨_, _, initial, _⟩ := start
  have initialChosen : first.chosen = p.resources := by rw [initial]; rfl
  exact foreign ((bound.2.2.2 call receipt known).1.trans (chosen.trans initialChosen))

/-- 内部保存の対応と、同じInvocationの資源/当該callの供給側条件を合わせて、
同じ受領PromptAttemptの既存persistentSession条件を得る。設定だけからは導かない。 -/
theorem received_persistent (bound : Bound s) (known : s.module.runtime.receipts call = some receipt)
    (supplied : receipt.invocation.supply.PersistentAt s.chosen receipt.invocation.call) :
    receipt.prompt.use.persistentSession = true := by
  have used := bound.2.2.2 call receipt known
  rw [receipt.use, used.2]
  rcases supplied with ⟨resource, sameCall, persistent⟩
  simp [CallSupply.persistentFlag, used.1, resource, sameCall, bound.2.1, persistent]

/-- 当該資源/実callに対する供給側の既存persistentSession条件を前提に残し、
内部の選択/保存/直列性と三協力を合わせて同じuse.validをpreservesへ渡す。 -/
theorem completion_preserves_managed (start : Start p c first)
    (path : Path (moduleInterface policy rules p) first s)
    (completion : Runtime.CompletionAt s.module.runtime call receipt)
    (cooperation : Cooperation receipt.invocation.use)
    (supplied : receipt.invocation.supply.PersistentAt receipt.invocation.resources receipt.invocation.call)
    (settled : Settled receipt.prompt.promise) :
    receipt.prompt.use.valid ∧ Preserves receipt.invocation.before receipt.prompt.atSettlement := by
  have bound := path_bound path (start_bound start)
  have source := completion
  obtain ⟨invocation, _, _, _, _, _, known, _, _, _, same, _⟩ := completion
  have used := bound.2.2.1 invocation known
  have flag : receipt.invocation.use.persistentSession =
      receipt.invocation.supply.persistentFlag receipt.invocation.resources receipt.invocation.call := by
    rw [same]
    exact used.2
  have mode : receipt.invocation.resources.recording = .persistent := by
    rw [same, used.1]
    exact bound.2.1
  have persistent : receipt.invocation.use.persistentSession = true := by
    rw [flag]
    rcases supplied with ⟨resource, sameCall, condition⟩
    simp [CallSupply.persistentFlag, resource, sameCall, mode, condition]
  have remainder : Runtime.UseRemainder receipt.invocation.use :=
    ⟨cooperation.1, cooperation.2.1, cooperation.2.2, persistent⟩
  have projected := Presentation.runtime_path (presentation_path path)
  obtain ⟨_, _, initial, _⟩ := start
  have firstRuntime : first.module.runtime = Runtime.initial policy rules c.previous p.resources.selection [] := by
    rw [initial]; rfl
  rw [firstRuntime] at projected
  exact ⟨Runtime.completion_use_valid projected source remainder,
    Runtime.completion_preserves projected source remainder settled⟩

/-- 同じcallのInvocation、終端、記録、提示を選択資源と同じ会話列へ接続する。 -/
theorem shown_correspondence (start : Start p c first)
    (path : Path (moduleInterface policy rules p) first s)
    (shown : Step p s (some (.agent reply)) t) :
    ∃ call receipt reason before event after,
      s.module.runtime.receipts call = some receipt ∧
      receipt.invocation.resources = p.resources ∧ receipt.invocation.use.persistentSession =
        receipt.invocation.supply.persistentFlag receipt.invocation.resources receipt.invocation.call ∧
      receipt.prompt.provided = some (reply, reason) ∧
      receipt.prompt.actualFinal = some (reply, reason) ∧ reply ∈ receipt.prompt.generatedAfterInput ∧
      Runtime.Path policy rules p.records p.contract
        (Runtime.initial policy rules c.previous p.resources.selection []) before ∧
      Runtime.Step policy rules p.records p.contract before event after ∧ Runtime.CompletionAt before call receipt ∧
      before.session.selection = p.resources.selection ∧
      (∃ issuing event executed, Runtime.Step policy rules p.records p.contract issuing event executed ∧
        Runtime.InvocationAt issuing executed receipt.invocation) ∧
      (∃ issuing terminal action, Runtime.Path policy rules p.records p.contract
          (Runtime.initial policy rules c.previous p.resources.selection []) issuing ∧
        AgentSession.step before.session action = some terminal ∧
        AgentSession.PromptHistorySpec ⟨receipt.prompt, issuing.session, terminal⟩) := by
  have bound := path_bound path (start_bound start)
  have chosen := path_chosen path
  obtain ⟨_, _, initial, _⟩ := start
  have initialModule : first.module = ⟨Runtime.initial policy rules c.previous p.resources.selection [], []⟩ := by
    rw [initial]; rfl
  have initialChosen : first.chosen = p.resources := by rw [initial]; rfl
  have projected := presentation_path path
  rw [initialModule] at projected
  have showing : Presentation.Step policy rules p.records p.contract s.module (some (.agent reply)) t.module := by
    cases shown with
    | present checked showing => exact showing
  obtain ⟨call, receipt, reason, before, event, after, known, provided, actual, generated,
      earlier, completing, source, selection⟩ := Presentation.shown_from_completion projected showing
  have used := bound.2.2.2 call receipt known
  exact ⟨call, receipt, reason, before, event, after, known,
    used.1.trans (chosen.trans initialChosen), used.2, provided, actual, generated,
    earlier, completing, source, selection, Runtime.completion_has_invocation earlier source,
    Runtime.completion_history earlier source⟩

end OperatorAgent.AgentModule.Formation
