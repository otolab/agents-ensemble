import OperatorAgent.AgentModule.Tools

/-! # 同じTools.Stateの局所段と開いた結果入力

固定bodyのmockは変更せず、空bodyの共通段を再利用する。結果入力は対応だけを
守る開いた辺であり、実操作由来は具体親が示す。Port版の経路/台帳は作らない。
-/
namespace OperatorAgent.AgentModule.ToolPort
open OperatorAgent.Harness
open OperatorAgent.Harness.Queue hiding Call Request
open External.Runtime External.Runtime.ToolProtocol
variable {policy : Queue.Policy} {rules : Interpretation}

/-- mock結果を自由生成できない既存局所段。 -/
abbrev Local (config : Configuration) (p : Formation.Provision) :=
  Tools.Step (policy := policy) (rules := rules) config (fun _ => none) p

/-- 元handed slotへ環境が結果を供給する入力辺。実操作成功の証拠ではない。 -/
inductive ResultInput : Tools.State policy rules → Packet → Tools.State policy rules → Prop where
  | supply (s origin packet) (known : s.pending = some ⟨origin, .handed⟩)
      (source : packet.source = origin.request) :
      ResultInput s packet (Tools.advance s origin (.produced packet.value))

/-- 結果源を具体親へ開いた同一状態上の接続。 -/
inductive Step (config : Configuration) (p : Formation.Provision) :
    Tools.State policy rules → Tool.Event → Tools.State policy rules → Prop where
  | common {s event t} : Local config p s event t → Step config p s event t
  | result {s packet t} : ResultInput s packet t → Step config p s (.produce packet) t

/-- 開いた結果入力はFormationを変更しない。 -/
theorem result_frame (run : ResultInput s packet t) : t.formation = s.formation := by
  cases run; rfl

/-- 独立Tool外形は変更しない。 -/
def interface (config : Configuration) (p : Formation.Provision)
    (policy : Queue.Policy) (rules : Interpretation) : Tool.Interface :=
  ⟨Tools.State policy rules, config.offered, Tools.view, Step config p⟩

/-- Portは提供/段階/元要求との対応を守る。実Worker由来はここで仮定しない。 -/
theorem satisfies : Tool.Satisfies (interface config p policy rules) := by
  intro s event t step
  cases step with
  | common run => exact Tools.satisfies run
  | result input =>
    cases input with
    | supply origin packet known source =>
      change Tool.Guarantees config.offered (Tools.view s) (.produce _) (Tools.view _)
      exact ⟨rfl, by simp [Tools.view, known, source], by simp [Tools.view, Tools.advance, source], rfl⟩

/-- 空body局所入口にはmock結果注入段がない。 -/
theorem no_produce (run : Local config p s (.produce packet) t) : False := by
  cases run with
  | produce origin value known computed => cases computed

/-- 局所段を既存Runtime段またはstutterへ写す。 -/
theorem runtime_projection (run : Local config p s event t) :
    (∃ observation, Runtime.Step policy rules p.records p.contract s.formation.module.runtime observation t.formation.module.runtime) ∨
      t.formation.module.runtime = s.formation.module.runtime := by
  rcases Tools.step_projection run with ⟨output, formed⟩ | same
  · rcases Formation.step_projection formed with presented | same
    · exact Presentation.step_refines presented
    · exact Or.inr (congrArg Presentation.State.runtime same)
  · exact Or.inr (congrArg (fun state => state.module.runtime) same)

/-- 実handoffは同じFormationを保つ。値が同じ別経路の証人は使わない。 -/
theorem handoff_frame (run : Local config p s event t) (same : event = .handoff request) : t.formation = s.formation := by
  cases run with
  | handoff => rfl
  | provide | ordinary | call | produce | receive | returning => cases same

/-- 既存fresh/WellFormedを保つModule受付条件。親にRuntime操作をさせない。 -/
def Acceptable (s : Tools.State policy rules) (request : Queue.Request) : Prop :=
  (∀ old ∈ s.formation.module.runtime.module.core.requests, old.ref ≠ request.ref) ∧
    WellFormed s.formation.module.runtime.module.core request

/-- 既存Queue受付を同じModuleへ接続する。 -/
def accept (s : Tools.State policy rules) (request : Queue.Request) (ok : Acceptable s request) : Tools.State policy rules :=
  let runtime := s.formation.module.runtime
  let next := Runtime.frame runtime (Flow.advance runtime.module (Queue.Step.accept _ request ok.1 ok.2)) rfl rfl
  Tools.ordinary s { s.formation with module := { s.formation.module with runtime := next } }

/-- 受付は共通局所段で、promptを始めない。 -/
theorem accept_step (s : Tools.State policy rules) (request : Queue.Request) (ok : Acceptable s request) :
    Local config p s (.ordinary none) (accept s request ok) :=
  .ordinary (.ordinary (.internal _ _ { accepted := some request }
    (.queue _ (.accept _ request ok.1 ok.2) (by simp) (by intro call impossible; cases impossible))
    rfl rfl rfl rfl) rfl) (Tools.safe_same_phase rfl)

/-- 元Invocationを含めて同じslotを実際に引き渡す。 -/
def Handoff (config : Configuration) (p : Formation.Provision) (s : Tools.State policy rules)
    (origin : Tools.Origin) (t : Tools.State policy rules) : Prop :=
  Local config p s (.handoff origin.request) t ∧ s.pending = some ⟨origin, .requested⟩

/-- 同じ実局所段でcurrentを新設したというModule内部の発行根拠。未来の証人ではない。 -/
def Issued (config : Configuration) (p : Formation.Provision) (s : Tools.State policy rules)
    (invocation : Runtime.Invocation) (t : Tools.State policy rules) : Prop :=
  Local config p s (.ordinary none) t ∧ s.formation.module.runtime.current = none ∧
    t.formation.module.runtime.current = some invocation

/-- 実handoffの前後で完全Originを保持する。 -/
theorem handoff_pending (run : Local config p s event t) (label : event = .handoff request)
    (known : s.pending = some ⟨origin, .requested⟩) : t.pending = some ⟨origin, .handed⟩ := by
  cases run with
  | handoff actual old =>
    have same : origin = actual := congrArg Tools.Pending.origin (Option.some.inj (known.symm.trans old))
    rw [same]; rfl
  | provide | ordinary | call | produce | receive | returning => cases label

/-- 同じ元slotの実引渡しから同じ完全Originのhandedを得る。 -/
theorem handoff_after (run : Handoff config p s origin t) : t.pending = some ⟨origin, .handed⟩ :=
  handoff_pending run.1 rfl run.2

/-- 実使用Receiptを選び直さず、その引数で既存reply段を構成する材料。 -/
structure Showing (p : Formation.Provision) (s : Tools.State policy rules)
    (invocation : Runtime.Invocation) (value : Nat) where
  call : Ref
  receipt : Runtime.Receipt
  known : s.formation.module.runtime.receipts call = some receipt
  same : receipt.invocation = invocation
  reason : AgentBoundary.RunEnd
  provided : receipt.prompt.provided = some (value, reason)
  checked : Formation.Confirmed s.formation

/-- 同じ実提示の後状態。Receiptを別途検索する更新ではない。 -/
def shown (s : Tools.State policy rules) (value : Nat) : Tools.State policy rules :=
  Tools.ordinary s { s.formation with module := Presentation.emit s.formation.module (.agent value) }

/-- 実使用Receiptから構成したreplyは同じModuleの局所段である。 -/
theorem Showing.run (w : Showing p s invocation value) :
    Local config p s (.ordinary (some (.agent value))) (shown s value) :=
  .ordinary (.present w.checked (.reply _ w.call w.receipt value w.reason w.known w.provided))
    (Tools.safe_same_phase rfl)

/-- 実提示も専用結果入力も含む一段の主投影。 -/
theorem formation_projection (run : Step config p s event t) :
    (∃ output, Formation.Step p s.formation output t.formation) ∨ t.formation = s.formation := by
  cases run with
  | common run => exact Tools.step_projection run
  | result run => cases run; exact Or.inr rfl

/-- 空bodyの局所段はproduced slotを新設できない。 -/
theorem produced_old (run : Local config p s event t)
    (known : t.pending = some ⟨origin, .produced value⟩) :
    s.pending = some ⟨origin, .produced value⟩ := by
  cases run with
  | provide | ordinary => exact known
  | call | handoff | receive | returning => simp_all [Tools.called, Tools.advance, Tools.returned]
  | produce origin value old impossible => cases impossible

/-- 受領段階は以前から保持したものか、その同じ局所receiveで生じる。 -/
theorem received_source (run : Local config p s event t)
    (known : t.pending = some ⟨origin, .received value⟩) :
    s.pending = some ⟨origin, .received value⟩ ∨
      (s.pending = some ⟨origin, .produced value⟩ ∧
        ∃ packet, event = .receive packet ∧ packet.source = origin.request ∧ packet.value = value) := by
  cases run with
  | provide | ordinary => exact Or.inl known
  | call | handoff | returning => simp_all [Tools.called, Tools.advance, Tools.returned]
  | produce origin value old impossible => cases impossible
  | receive actual packet old source =>
    cases Option.some.inj known
    exact Or.inr ⟨old, packet, rfl, source, rfl⟩

/-- 開いた結果入力もOriginを新造せず、局所callだけが新しいOriginを作る。 -/
theorem origin_step (run : Step config p s event t)
    (known : t.pending.map Tools.Pending.origin = some origin) :
    s.pending.map Tools.Pending.origin = some origin ∨ Tools.CallAt config s origin t := by
  cases run with
  | common run => exact Tools.step_origin run known
  | result input =>
    cases input with
    | supply actual packet old source =>
      cases Option.some.inj known
      exact Or.inl (by simp [old])

/-- requestedは以前から存在したか、その同じ実callから作られる。 -/
theorem requested_step (run : Step config p s event t)
    (known : t.pending = some ⟨origin, .requested⟩) :
    s.pending = some ⟨origin, .requested⟩ ∨ Tools.CallAt config s origin t := by
  cases run with
  | common run => exact Tools.step_stage run known
  | result input => cases input; simp [Tools.advance] at known

/-- 現slotのRoute位置は現在位置より前にある。実入力もこの不変条件を保つ。 -/
theorem route_step (run : Step config p s event t)
    (invariant : ∀ origin, s.pending.map Tools.Pending.origin = some origin → origin.request.route.position < s.position)
    (known : t.pending.map Tools.Pending.origin = some origin) : origin.request.route.position < t.position := by
  have advanced : t.position = s.position + 1 := (satisfies run).1
  rw [advanced]
  rcases origin_step run known with old | ⟨w, same, _⟩
  · exact Nat.lt_trans (invariant origin old) (Nat.lt_succ_self _)
  · have position : origin.request.route.position = s.position := by rw [← same]; rfl
    rw [position]; exact Nat.lt_succ_self _

/-- 実settle段の引数・同じReceipt・実後状態を同時に固定する登録根拠。 -/
inductive Registration (p : Formation.Provision) : Runtime.State policy rules → Runtime.Receipt → Runtime.State policy rules → Prop where
  | settle (s invocation) (known : s.current = some invocation) (action next promise final provided)
      (terminal : Runtime.Terminal action promise final)
      (valid : AgentSession.step s.session action = some next)
      (member : p.records.prompts (Runtime.attempt s invocation next promise final provided)) :
      Registration p s
        ⟨invocation, Runtime.attempt s invocation next promise final provided, rfl, rfl, rfl, p.contract.prompt _ member⟩
        (Runtime.settle s invocation next promise final provided (Runtime.terminal_idle terminal valid) (p.contract.prompt _ member))

/-- 実Runtime段の登録差分。CompletionAtだけで実後状態を代用しない。 -/
theorem registration_step {p : Formation.Provision} (run : Runtime.Step policy rules p.records p.contract s event t)
    (known : t.receipts call = some receipt) :
    s.receipts call = some receipt ∨ (receipt.invocation.call = call ∧ Registration p s receipt t) := by
  cases run with
  | settle s invocation current action next promise final provided terminal valid member =>
    by_cases same : call = invocation.call
    · subst call
      simp only [Runtime.settle, Queue.put] at known
      cases Option.some.inj known
      exact Or.inr ⟨rfl, .settle _ _ current _ _ _ _ _ terminal valid member⟩
    · exact Or.inl (by simpa [Runtime.settle, Queue.put, same] using known)
  | internal | prepare | invoke | progress | returned | handoff | suspend => exact Or.inl known

/-- 実行済印は同じRuntimeの全段で消えない。 -/
theorem execution_retained (run : Runtime.Step policy rules records contract s event t)
    (known : s.module.executions call = true) : t.module.executions call = true := by
  cases run with
  | internal s target event step calls executions noReturn noExecute => simpa only [Runtime.frame, executions] using known
  | invoke => simp only [Runtime.invoke]; split <;> simp_all
  | prepare | progress | settle | returned | handoff | suspend => exact known

/-- 既存Flowの各段を同じQueueへ射影する。 -/
theorem flow_queue_step (run : Flow.Step policy rules s event t) :
    (∃ input effects, Queue.Step policy s.core input effects t.core) ∨ t.core = s.core := by
  cases run with
  | queue before step noControl noIssue => exact Or.inl ⟨_, _, step⟩
  | check before intent request checked held origin sameRef situation fits body fresh step => exact Or.inl ⟨_, _, step⟩
  | control before attempt request certificate known body fresh step => exact Or.inl ⟨_, _, step⟩
  | execute before call record found fresh pending step => exact Or.inl ⟨_, _, step⟩
  | intent => exact Or.inr rfl

/-- 同じRuntimeの実内部段を既存Queue段またはstutterへ写す。 -/
theorem queue_step (run : Runtime.Step policy rules records contract s event t) :
    (∃ input effects, Queue.Step policy s.module.core input effects t.module.core) ∨ t.module.core = s.module.core := by
  rcases Runtime.step_refines run with flow | ⟨_, same⟩
  · exact flow_queue_step flow
  · exact Or.inr (congrArg Flow.State.core same)

/-- 既存Receiptも新登録も実行済callへ結び付く。 -/
theorem receipt_mark_step {p : Formation.Provision} (run : Runtime.Step policy rules p.records p.contract s event t)
    (marked : ∀ call receipt, s.receipts call = some receipt → receipt.invocation.call = call ∧ s.module.executions call = true)
    (known : t.receipts call = some receipt) : receipt.invocation.call = call ∧ t.module.executions call = true := by
  rcases registration_step run known with old | ⟨same, registered⟩
  · exact ⟨(marked _ _ old).1, execution_retained run (marked _ _ old).2⟩
  · cases registered with
    | settle invocation current action next promise final provided terminal valid member =>
      exact ⟨same, by simpa only [← same, Runtime.settle] using s.marked invocation current⟩

/-- 実current新設段は再実行ガードを通り、Receipt台帳は変更しない。 -/
theorem issued_fresh (run : Issued config p s invocation t) :
    s.formation.module.runtime.module.executions invocation.call = false ∧
    t.formation.module.runtime.receipts = s.formation.module.runtime.receipts := by
  rcases run with ⟨run, quiet, current⟩
  cases run with
  | ordinary formed safe =>
    cases formed with
    | inspect => simp only [Tools.ordinary, Formation.inspect] at current; rw [quiet] at current; cases current
    | ordinary old noIssue =>
      have prior := Formation.no_issue_current old noIssue current
      rw [quiet] at prior; cases prior
    | invoke used selected checked call record found fresh pending encode supply running =>
      cases Option.some.inj current
      exact ⟨fresh, rfl⟩

end OperatorAgent.AgentModule.ToolPort
