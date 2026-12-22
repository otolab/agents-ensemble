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

end OperatorAgent.AgentModule.ToolPort
