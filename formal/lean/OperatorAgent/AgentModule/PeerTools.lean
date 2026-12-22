import OperatorAgent.AgentModule.ToolPort
import OperatorAgent.AgentModule.PeerToolsInterface
import OperatorAgent.AgentModule.Connections

/-! # 実Tool引渡しからWorker受付・実発行まで

4.2a。状態の実体はSide→Tools.Stateだけ。Runtime/Connectionは射影であり、
自由なResultInput/mock.produceは子の一般更新に含めない。結果提示/返却は4.2b。
bindingは実発生した段のデータだけを伸ばし、将来のReceiptを先取りしない。
-/
namespace OperatorAgent.AgentModule.PeerTools
open OperatorAgent.Harness
open OperatorAgent.Harness.Queue hiding Call Request
open Connection
open External.Runtime External.Runtime.ToolProtocol

/-- 将来のデータはその段に達するまで存在しない。 -/
inductive Phase where
  | captured
  | dispatched (destination : Destination)
  | presented (destination : Destination)
  | accepted (destination : Destination) (occurrence : Nat)
  | issued (destination : Destination) (occurrence : Nat) (invocation : Runtime.Invocation)

/-- 同じ元Invocation/Routeを持つ私的相関。対応する現在一件だけで台帳ではない。 -/
structure Binding where
  source : Side
  origin : Tools.Origin
  phase : Phase

/-- 元要求と、既に解決した宛先を境界材料にする。 -/
def Binding.delivery (b : Binding) (destination : Destination) : Delivery :=
  ⟨b.source, b.origin.request, destination⟩

/-- 直前段は同じorigin/配置/内容を保持する。 -/
def Binding.previous (b : Binding) : Option Binding :=
  match b.phase with
  | .captured => none
  | .dispatched _ => some { b with phase := .captured }
  | .presented d => some { b with phase := .dispatched d }
  | .accepted d _ => some { b with phase := .presented d }
  | .issued d n _ => some { b with phase := .accepted d n }

/-- そのbinding段を成立させる実親事象。 -/
def Binding.event (b : Binding) : Event :=
  match b.phase with
  | .captured => .capture b.source b.origin.request
  | .dispatched d => .dispatch (b.delivery d)
  | .presented d => .present (b.delivery d)
  | .accepted d _ => .accept (b.delivery d)
  | .issued d _ _ => .issue (b.delivery d)

section
variable {policy : Queue.Policy} {rules : Interpretation}

/-- Module以外には受渡し材料と一つの私的bindingだけを持つ。 -/
structure State (policy : Queue.Policy) (rules : Interpretation) where
  modules : Side → Tools.State policy rules
  observed : Side → Option Peer.Payload := fun _ => none
  presented : Side → List (Connection.Presentation Peer.Payload) := fun _ => []
  notices : Side → List Nat := fun _ => []
  binding : Option Binding := none

/-- 既存接続への読み取り専用射影。二重のRuntime状態は保持しない。 -/
def project (s : State policy rules) : Connection.State Peer.Payload policy rules :=
  ⟨fun side => (s.modules side).formation.module.runtime, s.observed, s.presented, s.notices⟩
/-- 一つの実Moduleだけを置き換え、他会話やbindingを変更しない。 -/
def atModule (s : State policy rules) (side : Side) (next : Tools.State policy rules) : State policy rules :=
  { s with modules := replace s.modules side next }
/-- 共通接続とTool外形を同じ実Module群から読む。 -/
def view (s : State policy rules) : View where
  conversations := Connection.view (project s)
  tools side := Tools.view (s.modules side)
  captured side request := ∃ origin, s.binding = some ⟨side, origin, .captured⟩ ∧ origin.request = request

/-- 捕捉はModuleの実request段の後状態からだけ行う。 -/
def capture (s : State policy rules) (side : Side) (next : Tools.State policy rules) : State policy rules :=
  { atModule s side next with binding := next.pending.map fun pending => ⟨side, pending.origin, .captured⟩ }
/-- 実handoff後に解決先の観測材料を置き、dispatch権を消費する。 -/
def dispatched (s : State policy rules) (b : Binding) (d : Destination) (next : Tools.State policy rules) : State policy rules :=
  { atModule s b.source next with
    observed := replace s.observed d.worker (some (b.delivery d).item.source)
    binding := some { b with phase := .dispatched d } }
/-- 同じ配送材料を明示提示し、受付とは区別する。 -/
def presented (s : State policy rules) (b : Binding) (d : Destination) : State policy rules :=
  { s with presented := replace s.presented d.worker (s.presented d.worker ++ [(b.delivery d).item])
           binding := some { b with phase := .presented d } }
/-- 同じ提示をfresh受付し、その実Module位置を記録する。 -/
def accepted (s : State policy rules) (b : Binding) (d : Destination) (ok : ToolPort.Acceptable (s.modules d.worker) (b.delivery d).message) : State policy rules :=
  { atModule s d.worker (ToolPort.accept (s.modules d.worker) (b.delivery d).message ok) with
    binding := some { b with phase := .accepted d (s.modules d.worker).position } }
/-- 受付を含む実Batchの実発行後にだけInvocationを追加する。 -/
def issued (s : State policy rules) (b : Binding) (d : Destination) (n : Nat) (invocation : Runtime.Invocation) (next : Tools.State policy rules) : State policy rules :=
  { atModule s d.worker next with binding := some { b with phase := .issued d n invocation } }

/-- 一回の引渡しに一回のdispatch。保持入力や再利用可能な出力値をdispatch根拠にしない。 -/
inductive Step (config : Side → Configuration) (p : Side → Formation.Provision) (routing : Routing) :
    State policy rules → Event → State policy rules → Prop where
  | child (s side event next) (run : ToolPort.Local (config side) (p side) (s.modules side) event next) :
      Step config p routing s (.child side event) (atModule s side next)
  | capture (s side request next) (run : ToolPort.Local (config side) (p side) (s.modules side) (.request request) next)
      (role : routing.roles side = .conductor) :
      Step config p routing s (.capture side request) (capture s side next)
  | dispatch (s b d next) (known : s.binding = some { b with phase := .captured })
      (run : ToolPort.Handoff (config b.source) (p b.source) (s.modules b.source) b.origin next)
      (meaning : routing.meaning b.origin.request.call = some (d.kind, d.body))
      (resolve : routing.resolve d.kind = some d.worker)
      (conductor : routing.roles b.source = .conductor) (worker : routing.roles d.worker = .worker d.kind) :
      Step config p routing s (.dispatch (b.delivery d)) (dispatched s b d next)
  | present (s b d) (known : s.binding = some { b with phase := .dispatched d })
      (observed : s.observed d.worker = some (b.delivery d).item.source) :
      Step config p routing s (.present (b.delivery d)) (presented s b d)
  | accept (s b d) (known : s.binding = some { b with phase := .presented d })
      (shown : (b.delivery d).item ∈ s.presented d.worker)
      (ok : ToolPort.Acceptable (s.modules d.worker) (b.delivery d).message) :
      Step config p routing s (.accept (b.delivery d)) (accepted s b d ok)
  | issue (s b d n invocation next) (known : s.binding = some { b with phase := .accepted d n })
      (run : ToolPort.Issued (config d.worker) (p d.worker) (s.modules d.worker) invocation next)
      (included : (b.delivery d).message ∈ invocation.batch) :
      Step config p routing s (.issue (b.delivery d)) (issued s b d n invocation next)

variable {config : Side → Configuration} {p : Side → Formation.Provision} {routing : Routing}
  {s t first : State policy rules} {event : Event} {b : Binding}

/-- 各実段の共通Connection対応。引渡しだけはRuntimeがstutterする実observe段。 -/
theorem connection_step (step : Step config p routing s event t) :
    Connection.Step Peer.Payload policy rules (fun side => (p side).records) (fun side => (p side).contract)
      (project s) event.connection (project t) ∨
    (∃ side, event.connection = .module side ∧ project t = project s) := by
  have child (s : State policy rules) (side : Side) (next : Tools.State policy rules) (e)
      (run : ToolPort.Local (config side) (p side) (s.modules side) e next) :
      Connection.Step Peer.Payload policy rules (fun side => (p side).records) (fun side => (p side).contract)
        (project s) (.module side) (project (atModule s side next)) ∨
        (∃ chosen, (Connection.Event.module side : Connection.Event Peer.Payload) = .module chosen ∧ project (atModule s side next) = project s) := by
    have placed : project (atModule s side next) = Connection.atAgent (project s) side next.formation.module.runtime := by
      simp only [project, atModule, Connection.atAgent]; congr 1; funext chosen
      by_cases same : chosen = side <;> simp [replace, same]
    rw [placed]
    rcases ToolPort.runtime_projection run with ⟨observation, old⟩ | same
    · exact Or.inl (.agent _ _ _ _ old)
    · exact Or.inr ⟨side, rfl, by rw [same]; exact Connection.atAgent_current _ _⟩
  cases step with
  | child side e next run => exact child _ _ _ _ run
  | capture side request next run role => exact child _ _ _ _ run
  | dispatch b d next known run meaning resolve conductor worker =>
    have frame := ToolPort.handoff_frame run.1 rfl
    have equal : project (dispatched s b d next) = Connection.observe (project s) d.worker (b.delivery d).item.source := by
      simp only [dispatched, project, atModule, Connection.observe]; congr 1; funext chosen
      by_cases same : chosen = b.source <;> simp [replace, same, frame]
    rw [equal]
    exact Or.inl (.observe _ _ _)
  | present b d known observed => exact Or.inl (.present _ _ _ observed)
  | accept b d known shown ok =>
    have equal : project (accepted s b d ok) = Connection.accept (project s) d.worker (b.delivery d).item ok.1 ok.2 := by
      simp only [accepted, project, atModule, Connection.accept, Connection.atAgent]; congr 1; funext chosen
      by_cases same : chosen = d.worker <;> simp [replace, same, ToolPort.accept, Tools.ordinary]
      rfl
    rw [equal]
    exact Or.inl (.accept _ _ _ shown ok.1 ok.2)
  | issue b d n invocation next known run included => exact child _ _ _ _ run.1

/-- 個々の旧Connection保証を明示的に再利用する。 -/
theorem step_guarantees (step : Step config p routing s event t) : Guarantees routing (view s) event (view t) := by
  refine ⟨?_, ?_⟩
  · rcases connection_step step with old | ⟨side, label, same⟩
    · exact Connection.step_guarantees old
    · change Connection.Guarantees (Connection.view (project s)) event.connection (Connection.view (project t))
      rw [label, same]
      constructor <;> intros <;> simp_all
  · intro d equal
    cases step <;> cases equal
    case refine_2.dispatch.refl b destination next known run meaning resolve conductor worker =>
      have guarded := Tools.satisfies run.1
      exact ⟨⟨b.origin, known, rfl⟩, guarded.2.1, by simpa [view, dispatched, atModule, replace, Binding.delivery, Tools.moduleInterface] using guarded.2.2.1,
        meaning, resolve, conductor, worker⟩

/-- 同じ一組の配置に沿う親の有限経路。 -/
inductive Path (config : Side → Configuration) (p : Side → Formation.Provision) (routing : Routing) :
    State policy rules → State policy rules → Prop where
  | nil (s : State policy rules) : Path config p routing s s
  | snoc {first s t : State policy rules} {event : Event} : Path config p routing first s → Step config p routing s event t → Path config p routing first t

/-- bindingの新段は、その実事象と直前段に限られる。 -/
theorem step_binding (step : Step config p routing s event t) (known : t.binding = some b) :
    s.binding = some b ∨ (Step config p routing s b.event t ∧
      (b.phase = .captured ∨ s.binding = b.previous)) := by
  cases step with
  | child => exact Or.inl known
  | capture side request next run role =>
    cases run with
    | call w =>
      cases Option.some.inj known
      exact Or.inr ⟨.capture _ _ _ _ (.call _ w) role, Or.inl rfl⟩
  | dispatch b d next old run meaning resolve conductor worker =>
    cases Option.some.inj known
    exact Or.inr ⟨.dispatch _ _ _ _ old run meaning resolve conductor worker, Or.inr old⟩
  | present b d old observed =>
    cases Option.some.inj known
    exact Or.inr ⟨.present _ _ _ old observed, Or.inr old⟩
  | accept b d old shown ok =>
    cases Option.some.inj known
    exact Or.inr ⟨.accept _ _ _ old shown ok, Or.inr old⟩
  | issue b d n invocation next old run included =>
    cases Option.some.inj known
    exact Or.inr ⟨.issue _ _ _ _ _ _ old run included, Or.inr old⟩

/-- 任意の親経路のbindingを同じprefix内の実段まで遡る。成功例だけの保証ではない。 -/
theorem binding_source (path : Path config p routing first s) (empty : first.binding = none)
    (known : s.binding = some b) :
    ∃ before after, Path config p routing first before ∧ Step config p routing before b.event after ∧
      after.binding = some b ∧ (b.phase = .captured ∨ before.binding = b.previous) ∧ Path config p routing after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases step_binding step known with old | ⟨actual, previous⟩
    · obtain ⟨before, after, preceding, action, same, previous, following⟩ := ih old
      exact ⟨before, after, preceding, action, same, previous, .snoc following step⟩
    · exact ⟨_, _, path, actual, known, previous, .nil _⟩

/-- 捕捉した元Invocationは、その同じModuleの実有効callTool段のもの。 -/
theorem captured_call (step : Step config p routing s (.capture side request) t)
    (known : t.binding = some b) :
    ∃ w : Tools.Calling (config side) (s.modules side), b.origin = w.origin ∧ b.source = side := by
  cases step with
  | capture side request next run role =>
    cases run with
    | call w => cases Option.some.inj known; exact ⟨w, rfl, rfl⟩

/-- 全ての追跡された実発行から、同じ親Path内の捕捉→handoff→提示→受付を順に遡る。
同じorigin/配置/本文/受付occurrenceを保ち、別の等値経路を貼り合わせない。 -/
theorem issued_source (path : Path config p routing first s) (empty : first.binding = none)
    (known : s.binding = some { b with phase := .issued d n invocation }) :
    ∃ a₀ a₁ h₀ h₁ p₀ p₁ r₀ r₁ i₀ i₁,
      Path config p routing first a₀ ∧ Step config p routing a₀ (.capture b.source b.origin.request) a₁ ∧
      a₁.binding = some { b with phase := .captured } ∧
      Path config p routing a₁ h₀ ∧ Step config p routing h₀ (.dispatch (b.delivery d)) h₁ ∧
      Path config p routing h₁ p₀ ∧ Step config p routing p₀ (.present (b.delivery d)) p₁ ∧
      Path config p routing p₁ r₀ ∧ Step config p routing r₀ (.accept (b.delivery d)) r₁ ∧
      Path config p routing r₁ i₀ ∧ Step config p routing i₀ (.issue (b.delivery d)) i₁ ∧
      i₁.binding = some { b with phase := .issued d n invocation } ∧ Path config p routing i₁ s := by
  obtain ⟨i₀, i₁, pi, si, ki, previous, fi⟩ := binding_source path empty known
  simp only [Binding.previous, reduceCtorEq, false_or] at previous
  obtain ⟨r₀, r₁, pr, sr, kr, previous, fr⟩ := binding_source pi empty previous
  simp only [Binding.previous, reduceCtorEq, false_or] at previous
  obtain ⟨p₀, p₁, pp, sp, kp, previous, fp⟩ := binding_source pr empty previous
  simp only [Binding.previous, reduceCtorEq, false_or] at previous
  obtain ⟨h₀, h₁, ph, sh, kh, previous, fh⟩ := binding_source pp empty previous
  simp only [Binding.previous, reduceCtorEq, false_or] at previous
  obtain ⟨a₀, a₁, pa, sa, ka, _, fa⟩ := binding_source ph empty previous
  exact ⟨a₀, a₁, h₀, h₁, p₀, p₁, r₀, r₁, i₀, i₁, pa, sa, ka, fa, sh, fh, sp, fp, sr, fr, si, ki, fi⟩

/-- 同じ親経路から既存Tools.Pathへ射影する。受付も元の局所段を使う。 -/
theorem module_path (path : Path config p routing first s) (side : Side) :
    Tools.Path (config side) (fun _ => none) (p side) (first.modules side) (s.modules side) := by
  have append {s : State policy rules} (path : Tools.Path (config side) (fun _ => none) (p side) (first.modules side) (s.modules side))
      (chosen : Side) (next : Tools.State policy rules) (event)
      (run : ToolPort.Local (config chosen) (p chosen) (s.modules chosen) event next) :
      Tools.Path (config side) (fun _ => none) (p side) (first.modules side) (replace s.modules chosen next side) := by
    by_cases same : side = chosen
    · subst side; simpa [replace] using Tools.Path.snoc path run
    · simpa [replace, same] using path
  induction path with
  | nil => exact .nil _
  | snoc path step ih =>
    cases step with
    | child chosen event next run | capture chosen request next run role => exact append ih _ _ _ run
    | dispatch b d next known run meaning resolve conductor worker => exact append ih _ _ _ run.1
    | present => exact ih
    | accept b d known shown ok => exact append ih _ _ _ (ToolPort.accept_step _ _ ok)
    | issue b d n invocation next known run included => exact append ih _ _ _ run.1

/-- 一方の既存局所経路を同じ親に持ち上げる。他方を同期更新しない。 -/
theorem lift_module (path : Tools.Path (config side) (fun _ => none) (p side) a z)
    (s : State policy rules) (known : s.modules side = a) : Path config p routing s (atModule s side z) := by
  have twice (s : State policy rules) (side : Side) (x y : Tools.State policy rules) : atModule (atModule s side x) side y = atModule s side y := by
    unfold atModule; congr 1; funext chosen; simp [replace]; split <;> simp_all
  induction path with
  | nil =>
    have equal : atModule s side a = s := by
      unfold atModule; have same : replace s.modules side a = s.modules := by
        funext chosen; by_cases equal : chosen = side <;> simp_all [replace]
      simp [same]
    rw [equal]; exact .nil _
  | snoc path step ih =>
    simpa only [twice] using Path.snoc ih (.child _ side _ _ (by simpa [atModule, replace] using step))

/-- 元の成立、資源、実発行時の直列性・供給・対象制御条件を捨てない。 -/
theorem bound (start : Formation.Start (p side) c (first.modules side).formation)
    (path : Path config p routing first s) : Formation.Bound (s.modules side).formation :=
  Tools.bound start (module_path path side)

/-- 明示した独立外形のinstance。 -/
def interface (config : Side → Configuration) (p : Side → Formation.Provision) (routing : Routing)
    (policy : Queue.Policy) (rules : Interpretation) : Interface :=
  ⟨State policy rules, view, Step config p routing⟩
/-- 具体親が独立外形の分離と生成要求の受渡し責務を満たす。 -/
theorem satisfies : Satisfies (interface config p routing policy rules) routing := fun step => step_guarantees step

/-- binding未作成時、通常出力だけからdispatchは生じない。 -/
theorem no_uncaptured_dispatch (empty : s.binding = none) (run : Step config p routing s (.dispatch d) t) : False := by
  cases run with
  | dispatch b destination next known => rw [empty] at known; cases known

/-- 消費済みの同じbindingは再dispatchできない。再捕捉には新たな実request段が要る。 -/
theorem no_redispatch (known : s.binding = some b) (spent : b.phase ≠ .captured)
    (run : Step config p routing s (.dispatch d) t) : False := by
  cases run with
  | dispatch original destination next found =>
    rw [known] at found
    have same := congrArg Binding.phase (Option.some.inj found)
    exact spent same

/-- 各段が両会話のsession/branch識別を保つ。Runtime射影stutterも別に扱う。 -/
theorem selection_preserved (step : Step config p routing s event t) (side : Side) :
    (t.modules side).formation.module.runtime.session.selection = (s.modules side).formation.module.runtime.session.selection := by
  rcases connection_step step with old | ⟨_, _, same⟩
  · exact Connection.selection_preserved old side
  · exact congrArg (fun state => (state.agents side).session.selection) same

/-- 同じ親Pathを通っても、初期に別の二会話を同一視しない。 -/
theorem distinct_selections (path : Path config p routing first s)
    (different : (first.modules .left).formation.module.runtime.session.selection ≠ (first.modules .right).formation.module.runtime.session.selection) :
    (s.modules .left).formation.module.runtime.session.selection ≠ (s.modules .right).formation.module.runtime.session.selection := by
  have preserved (side) : (s.modules side).formation.module.runtime.session.selection = (first.modules side).formation.module.runtime.session.selection := by
    induction path with
    | nil => rfl
    | snoc path step ih => exact (selection_preserved step side).trans ih
  simpa only [preserved .left, preserved .right] using different

end

namespace Example
open OperatorAgent.Harness
open OperatorAgent.Harness.Queue hiding Call Request
open Connection External.Runtime External.Runtime.ToolProtocol

/-- この例だけは本文20/7を選択可能にする政策の一充足例。親の一般政策は変えない。 -/
def policy : Queue.Policy := { RuntimeExample.policy with eligible := fun _ _ => True }
/-- 既存の意図/対象解釈を再利用する。 -/
abbrev rules := RuntimeExample.rules
/-- 別selectionの二会話。同じ既存理想契約を使い、実SDKの忠実性は仮定しない。 -/
def provision (side : Side) : Formation.Provision :=
  let selection : AgentSession.Selection := ⟨if side = .left then 0 else 1, 0⟩
  ⟨Resources.example selection, ⟨selection, [], [], .idle, []⟩, RuntimeExample.records, RuntimeExample.contract⟩
/-- 両配置で共用する一つの例fixtureのModule型。 -/
abbrev Unit := Tools.State policy rules
/-- それぞれの新規成立用の空Module。 -/
def first (side : Side) : Unit := Tools.initial (Formation.prepare (provision side) .succeeded)
/-- 同じ資源を実readした後。 -/
def checked (side : Side) : Unit := Tools.ordinary (first side) (Formation.inspect (first side).formation (provision side).resources.selection true)
/-- 本文を引数に取る例の受付単位。数値一致で由来を代用しない。 -/
def message (content : Nat) : Queue.Request := ⟨0, .message ⟨content, 0⟩, .unclassified⟩
/-- 空会話でのfresh/WellFormed条件を満たす。 -/
theorem acceptable (side : Side) (content : Nat) : ToolPort.Acceptable (checked side) (message content) :=
  ⟨by simp [checked, first, Tools.ordinary, Tools.initial, Formation.prepare, Formation.inspect, Runtime.initial, Flow.initial, Queue.initial], trivial⟩
/-- 同じModuleの実受付後。 -/
def queued (side : Side) (content : Nat) : Unit := ToolPort.accept (checked side) (message content) (acceptable side content)
/-- この例のsingleton Batchを既存CanSendで選択できる。 -/
theorem ready (side : Side) (content : Nat) : CanSend policy (queued side content).formation.module.runtime.module.core 0 [message content] := by
  simp [CanSend, Selection, Eligible, IsMessage, Ahead, policy, queued, ToolPort.accept, checked, first,
    Tools.ordinary, Tools.initial, Formation.prepare, Formation.inspect, Runtime.initial, Runtime.frame, Flow.advance, Flow.initial, Queue.initial, message, Active]
/-- 既存Queueのsend作用を選択した後。 -/
def prepared (side : Side) (content : Nat) : Unit :=
  let s := queued side content
  Tools.ordinary s { s.formation with module := { s.formation.module with runtime := Runtime.prepare s.formation.module.runtime 0 [message content] (ready side content) } }
/-- その選択と同じBatchを持つ未実行call。 -/
def record (content : Nat) : Queue.Call := ⟨[message content], false, false, none, []⟩
/-- 同じ資源/callへの供給宣言。設定だけでtrueへ変換しない。 -/
def supply (side : Side) : CallSupply := ⟨(provision side).resources, 0, RuntimeExample.use⟩
/-- 実Formation.invokeで独立promptを発行した後。 -/
def invoked (side : Side) (content : Nat) : Unit :=
  let s := prepared side content
  Tools.ordinary s { s.formation with module := { s.formation.module with runtime := Runtime.invoke s.formation.module.runtime 0 (record content) rfl rfl ⟨_, rfl, rfl⟩ RuntimeExample.encode (Formation.issueUse s.formation (provision side).resources 0 (supply side)) (provision side).resources (supply side) } }
/-- この例の実currentを指す証人。親の相関照会APIではない。 -/
def invocation (side : Side) (content : Nat) : Runtime.Invocation :=
  (invoked side content).formation.module.runtime.current.getD RuntimeExample.invocation
/-- 同じ実inputをsaveInputする後状態。 -/
def saved (side : Side) (content : Nat) : Unit :=
  let s := invoked side content
  let next := (AgentSession.step s.formation.module.runtime.session .saveInput).getD s.formation.module.runtime.session
  Tools.ordinary s { s.formation with module := { s.formation.module with runtime := Runtime.progress s.formation.module.runtime (invocation side content) rfl .saveInput next } }
/-- 同じ実inputを含むcontextでstartする後状態。 -/
def running (side : Side) (content : Nat) : Unit :=
  let s := saved side content
  let action := AgentSession.Action.start [.message (RuntimeExample.encode [message content])]
  let next := (AgentSession.step s.formation.module.runtime.session action).getD s.formation.module.runtime.session
  Tools.ordinary s { s.formation with module := { s.formation.module with runtime := Runtime.progress s.formation.module.runtime (invocation side content) rfl action next } }
/-- 4.1と同じ提供Tool/部分decoderを利用する。 -/
def config (_ : Side) := Tools.Example.config

/-- 例のcontext検査の自己一致。 -/
theorem message_beq (n : Nat) : (AgentSession.ContextItem.message n == .message n) = true := by
  change (n == n) = true
  simp

/-- 実saveInputが同じ入力を同じ履歴へ追加する。 -/
theorem saved_session (side : Side) (content : Nat) : (saved side content).formation.module.runtime.session =
    ⟨(provision side).resources.selection, [RuntimeExample.encode [message content]], [], .inputSaved (RuntimeExample.encode [message content]), []⟩ := rfl

/-- 実startが保存済み入力をcontextへ渡す。 -/
theorem running_session (side : Side) (content : Nat) : (running side content).formation.module.runtime.session =
    ⟨(provision side).resources.selection, [RuntimeExample.encode [message content]], [], .running (RuntimeExample.encode [message content]), [.message (RuntimeExample.encode [message content])]⟩ := by
  change (AgentSession.step (saved side content).formation.module.runtime.session (.start [.message (RuntimeExample.encode [message content])])).getD _ = _
  rw [saved_session]
  simp [AgentSession.step, AgentSession.contextFrom, message_beq]


/-- readはprompt実行やTool操作ではない。 -/
theorem checked_step (side : Side) : ToolPort.Local (config side) (provision side) (first side) (.ordinary none) (checked side) :=
  .ordinary (.inspect _ _ true) (Tools.safe_same_phase rfl)
/-- その会話の既存send選択へ対応する。 -/
theorem prepare_step (side : Side) (content : Nat) : ToolPort.Local (config side) (provision side) (queued side content) (.ordinary none) (prepared side content) :=
  .ordinary (.ordinary (.prepare _ 0 [message content] (ready side content) rfl) rfl) (Tools.safe_same_phase rfl)
/-- 同じ実局所段の実Invocationを同定する。 -/
theorem invoke_step (side : Side) (content : Nat) : ToolPort.Issued (config side) (provision side) (prepared side content) (invocation side content) (invoked side content) :=
  ⟨.ordinary (.invoke _ (provision side).resources rfl ⟨[], by cases side <;> rfl⟩ 0 (record content) rfl rfl ⟨_, rfl, rfl⟩ RuntimeExample.encode (supply side) rfl)
      (Tools.safe_no_pending rfl (by intro input impossible; cases impossible)), rfl, rfl⟩
/-- 実saveInputの有効な既存段。 -/
theorem save_step (side : Side) (content : Nat) : ToolPort.Local (config side) (provision side) (invoked side content) (.ordinary none) (saved side content) :=
  .ordinary (.ordinary (.progress _ _ rfl .saveInput _ rfl
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)) rfl)
    (Tools.safe_no_pending rfl (by intro input impossible; cases impossible))
/-- 同じ入力を持つ実startの有効な既存段。 -/
theorem start_step (side : Side) (content : Nat) : ToolPort.Local (config side) (provision side) (saved side content) (.ordinary none) (running side content) := by
  refine .ordinary (.ordinary (.progress _ _ rfl (.start [.message (RuntimeExample.encode [message content])]) _ ?_
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)) rfl) ?_
  · change AgentSession.step (saved side content).formation.module.runtime.session (.start _) = some (running side content).formation.module.runtime.session
    rw [saved_session, running_session]
    simp [AgentSession.step, AgentSession.contextFrom, message_beq]
  · apply Tools.safe_no_pending rfl
    intro input impossible
    change (running side content).formation.module.runtime.session.phase = .toolPending input at impossible
    rw [running_session] at impossible
    cases impossible

/-- 単一fixtureを二会話/二本文へ用い、成立後の実受付/発行/保存/開始を通す。 -/
theorem to_running (side : Side) (content : Nat) : Tools.Path (config side) (fun _ => none) (provision side) (first side) (running side content) :=
  .snoc (.snoc (.snoc (.snoc (.snoc (.snoc (.nil _) (checked_step side))
    (ToolPort.accept_step _ _ (acceptable side content))) (prepare_step side content)) (invoke_step side content).1)
    (save_step side content)) (start_step side content)

/-- この依頼Toolではtool番号がkind、単一引数が本文。解決先/役割を先に固定する。 -/
def routing : Routing :=
  ⟨(fun side => if side = .left then .conductor else .worker 3),
    (fun call => match call.arguments with | [body] => some (call.tool, body) | _ => none),
    (fun kind => if kind = 3 then some .right else none)⟩
/-- 二つの空Moduleを置く親の開始点。 -/
def root : State policy rules := { modules := first }
/-- Conductorだけが本文20の入力から実行中になった点。 -/
def underway := atModule root .left (running .left 20)
/-- 同じAgentへTool一覧を提供した後。 -/
def configured : Unit := { running .left 20 with agentTools := some (config .left).offered, position := 7 }
/-- 提供後もWorkerを変更しない。 -/
def provided := atModule underway .left configured
/-- Conductorが保持した本文20とは異なる本文7の実callTool。 -/
def calling : Tools.Calling (config .left) configured where
  invocation := invocation .left 20
  known := rfl
  raw := 40
  call := ⟨3, [7]⟩
  meaning := by decide
  next := ⟨⟨0, 0⟩, [23, 40], [], .toolPending 23, [.message 23, .message 40]⟩
  valid := rfl
/-- 実request出力を捕捉しただけで、まだ引き渡していない。 -/
def captured := PeerTools.capture provided .left (Tools.called configured calling)
/-- 同じ元Invocation/Routeを保持する私的binding。 -/
def binding : Binding := ⟨.left, calling.origin, .captured⟩
/-- 実kind 3のWorkerへ本文7を提示する今回の宛先。 -/
def destination : Destination := ⟨.right, 3, 7, 0⟩
/-- 同じslotを実handoffし、その一回だけdispatchした後。 -/
def handed := dispatched captured binding destination (Tools.advance (Tools.called configured calling) calling.origin .handed)
/-- 配送材料をWorkerへ明示提示した後。 -/
def shown := presented handed binding destination
/-- Worker側の同じ資源をreadし、Conductor履歴は変えない。 -/
def inspected := atModule shown .right (checked .right)
/-- 同じ本文7をWorkerがfresh受付した後。 -/
def received := accepted inspected binding destination (acceptable .right 7)
/-- Workerがその受付を含む実Batchを選択した後。 -/
def preparedPeer := atModule received .right (prepared .right 7)
/-- そのWorkerの実Invocationを同じbindingへ追加した後。 -/
def executing := issued preparedPeer binding destination 1 (invocation .right 7) (invoked .right 7)
/-- Workerが入力10を保存/開始した後。結果生成/返却ではない。 -/
def started := atModule executing .right (running .right 7)

/-- 同じ親Pathで、元入力20→生成本文7→実handoff→提示→受付を結ぶ。 -/
theorem through_acceptance : Path config provision routing root received := by
  have a : Path config provision routing root underway := lift_module (to_running .left 20) root rfl
  have b : Path config provision routing root provided := .snoc a (.child _ .left _ _ (.provide _ rfl))
  have c : Path config provision routing root captured := .snoc b (.capture _ .left _ _ (.call _ calling) rfl)
  have d : Path config provision routing root handed := .snoc c (.dispatch _ binding destination _ rfl ⟨.handoff _ _ rfl, rfl⟩ rfl rfl rfl rfl)
  have e : Path config provision routing root shown := .snoc d (.present _ binding destination rfl rfl)
  have f : Path config provision routing root inspected := .snoc e (.child _ .right _ _ (checked_step .right))
  exact .snoc f (.accept _ binding destination rfl (by simp [inspected, shown, presented, atModule, destination, replace]) (acceptable .right 7))

/-- 同じ受付を含むBatchから、実Worker発行まで続ける。 -/
theorem to_issued : Path config provision routing root executing :=
  .snoc (.snoc through_acceptance (.child _ .right _ _ (prepare_step .right 7)))
    (.issue _ binding destination 1 (invocation .right 7) _ rfl (invoke_step .right 7) (by decide))
/-- 同じ親Pathの後端に実saveInput/startを続ける。 -/
theorem collaboration : Path config provision routing root started := by
  -- 親Pathの同じ後端へ局所段を続ける。
  have savedPeer : Path config provision routing root (atModule executing .right (saved .right 7)) :=
    .snoc to_issued (.child _ .right _ _ (save_step .right 7))
  have result := Path.snoc savedPeer (.child _ .right _ _ (by simpa [atModule, replace] using start_step .right 7))
  have equal : atModule (atModule executing .right (saved .right 7)) .right (running .right 7) = started := by
    unfold started atModule
    congr 1
    funext side
    cases side <;> rfl
  exact equal ▸ result

/-- 例固有のsingletonで7→encode10→実input/履歴/contextを確認し、他会話の履歴を保つ。 -/
theorem actual_content : (invocation .left 20).batch = [message 20] ∧
    calling.origin.request.call.arguments = [7] ∧ (binding.delivery destination).message = message 7 ∧
    (invocation .right 7).batch = [message 7] ∧ (invocation .right 7).input = 10 ∧
    (started.modules .right).formation.module.runtime.session.messages = [10] ∧
    (started.modules .right).formation.module.runtime.session.context = [.message 10] ∧
    (started.modules .left).formation.module.runtime.session.messages = [23, 40] := by decide
end Example

end OperatorAgent.AgentModule.PeerTools
