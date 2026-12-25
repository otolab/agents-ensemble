import OperatorAgent.AgentModule.ToolPort
import OperatorAgent.AgentModule.PeerToolsInterface
import OperatorAgent.AgentModule.Connections

/-! # 実Tool引渡しとWorker実応答から元Tool結果への接続

状態の実体はSide→Tools.Stateだけ。Runtime/Connectionは射影であり、
自由なResultInput/mock.produceは子の一般更新に含めない。実使用Receiptを提示へ接続する。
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
  | shown (destination : Destination) (acceptance : Nat) (invocation : Runtime.Invocation) (position value : Nat) (reason : AgentBoundary.RunEnd)
  | observed (destination : Destination) (acceptance : Nat) (invocation : Runtime.Invocation) (position value : Nat) (reason : AgentBoundary.RunEnd)
  | generated (destination : Destination) (acceptance : Nat) (invocation : Runtime.Invocation) (position value : Nat) (reason : AgentBoundary.RunEnd)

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
  | .shown d n invocation _ _ _ => some { b with phase := .issued d n invocation }
  | .observed d n invocation position value reason => some { b with phase := .shown d n invocation position value reason }
  | .generated d n invocation position value reason => some { b with phase := .observed d n invocation position value reason }

/-- そのbinding段を成立させる実親事象。 -/
def Binding.event (b : Binding) : Event :=
  match b.phase with
  | .captured => .capture b.source b.origin.request
  | .dispatched d => .dispatch (b.delivery d)
  | .presented d => .present (b.delivery d)
  | .accepted d _ => .accept (b.delivery d)
  | .issued d _ _ => .issue (b.delivery d)
  | .shown d _ _ position value reason => .showReply ⟨b.delivery d, position, value, reason⟩
  | .observed d _ _ position value reason => .observeReply ⟨b.delivery d, position, value, reason⟩
  | .generated d _ _ position value reason => .result ⟨b.delivery d, position, value, reason⟩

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
  replyCaptured r := ∃ (b : Binding) (n : Nat) (invocation : Runtime.Invocation), s.binding = some { b with phase := .shown r.delivery.destination n invocation r.position r.value r.reason } ∧ b.delivery r.delivery.destination = r.delivery
  replyObserved r := ∃ (b : Binding) (n : Nat) (invocation : Runtime.Invocation), s.binding = some { b with phase := .observed r.delivery.destination n invocation r.position r.value r.reason } ∧ b.delivery r.delivery.destination = r.delivery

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

/-- 実提示前位置と同じ出力を、同じWorkerの更新時に捕捉する。 -/
def shown (s : State policy rules) (b : Binding) (d : Destination) (n : Nat) (invocation : Runtime.Invocation)
    (value : Nat) (reason : AgentBoundary.RunEnd) : State policy rules :=
  { atModule s d.worker (ToolPort.shown (s.modules d.worker) value) with
    binding := some { b with phase := .shown d n invocation (s.modules d.worker).position value reason } }
/-- 捕捉済みoccurrenceを観測する。観測値の検索で対応を作らない。 -/
def observedReply (s : State policy rules) (b : Binding) (d : Destination) (n : Nat) (invocation : Runtime.Invocation)
    (position value : Nat) (reason : AgentBoundary.RunEnd) : State policy rules :=
  { s with
    observed := replace s.observed b.source (some (Reply.payload ⟨b.delivery d, position, value, reason⟩))
    binding := some { b with phase := .observed d n invocation position value reason } }
/-- 完全Originを保持した元slotだけへ結果を供給する。 -/
def generated (s : State policy rules) (b : Binding) (d : Destination) (n : Nat) (invocation : Runtime.Invocation)
    (position value : Nat) (reason : AgentBoundary.RunEnd) : State policy rules :=
  { atModule s b.source (Tools.advance (s.modules b.source) b.origin (.produced value)) with
    binding := some { b with phase := .generated d n invocation position value reason } }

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
  | showReply (s b d n invocation value) (known : s.binding = some { b with phase := .issued d n invocation })
      (showing : ToolPort.Showing (p d.worker) (s.modules d.worker) invocation value) :
      Step config p routing s (.showReply ⟨b.delivery d, (s.modules d.worker).position, value, showing.reason⟩)
        (shown s b d n invocation value showing.reason)
  | observeReply (s b d n invocation position value reason)
      (known : s.binding = some { b with phase := .shown d n invocation position value reason }) :
      Step config p routing s (.observeReply ⟨b.delivery d, position, value, reason⟩)
        (observedReply s b d n invocation position value reason)
  | result (s b d n invocation position value reason)
      (known : s.binding = some { b with phase := .observed d n invocation position value reason })
      (handed : (s.modules b.source).pending = some ⟨b.origin, .handed⟩) :
      Step config p routing s (.result ⟨b.delivery d, position, value, reason⟩)
        (generated s b d n invocation position value reason)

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
  | showReply b d n invocation value known showing => exact child _ _ _ _ showing.run
  | observeReply b d n invocation position value reason known => exact Or.inl (.observe _ _ _)
  | result b d n invocation position value reason known handed =>
    exact Or.inr ⟨b.source, rfl, by
      simp only [project, generated, atModule, Tools.advance]
      congr 1; funext side; by_cases same : side = b.source <;> simp [replace, same]⟩

/-- 個々の旧Connection保証を明示的に再利用する。 -/
theorem step_guarantees (step : Step config p routing s event t) : Guarantees routing (view s) event (view t) := by
  refine ⟨?_, ?_, ?_, ?_, ?_⟩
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
  · intro r equal
    cases step <;> cases equal
    case refine_3.observeReply.refl b d n invocation position value reason known =>
      exact ⟨⟨b, n, invocation, known, rfl⟩, b, n, invocation, rfl, rfl⟩
  · intro r equal
    cases step <;> cases equal
    case refine_4.result.refl b d n invocation position value reason known handed =>
      exact ⟨⟨b, n, invocation, known, rfl⟩, by simp [view, Tools.view, Binding.delivery, handed],
        by simp [view, generated, atModule, replace, Tools.view, Tools.advance, Binding.delivery]⟩
  · intro r equal
    cases step <;> cases equal
    case refine_5.showReply.refl b d n invocation value known showing =>
      exact ⟨⟨b, n, invocation, rfl, rfl⟩,
        by simp [view, shown, atModule, replace, Tools.view, ToolPort.shown, Tools.ordinary, Binding.delivery]⟩

/-- 同じ一組の配置に沿う親の有限経路。 -/
inductive Path (config : Side → Configuration) (p : Side → Formation.Provision) (routing : Routing) :
    State policy rules → State policy rules → Prop where
  | nil (s : State policy rules) : Path config p routing s s
  | snoc {first s t : State policy rules} {event : Event} : Path config p routing first s → Step config p routing s event t → Path config p routing first t

/-- 同じ到達関係の連結。イベント列の一意復元は主張しない。 -/
theorem Path.append (left : Path config p routing first s) (right : Path config p routing s t) : Path config p routing first t := by
  induction right with
  | nil => exact left
  | snoc path step ih => exact .snoc ih step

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
  | showReply b d n invocation value old showing =>
    cases Option.some.inj known
    exact Or.inr ⟨.showReply _ _ _ _ _ _ old showing, Or.inr old⟩
  | observeReply b d n invocation position value reason old =>
    cases Option.some.inj known
    exact Or.inr ⟨.observeReply _ _ _ _ _ _ _ _ old, Or.inr old⟩
  | result b d n invocation position value reason old handed =>
    cases Option.some.inj known
    exact Or.inr ⟨.result _ _ _ _ _ _ _ _ old handed, Or.inr old⟩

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

/-- 各配置の局所段または実結果入力。新しい全経路Tools.Pathは作らない。 -/
theorem module_step (step : Step config p routing s event t) (side : Side) :
    (∃ label, ToolPort.Step (config side) (p side) (s.modules side) label (t.modules side)) ∨ t.modules side = s.modules side := by
  have placed (chosen : Side) (next : Tools.State policy rules) (label)
      (run : ToolPort.Step (config chosen) (p chosen) (s.modules chosen) label next) :
      (∃ label, ToolPort.Step (config side) (p side) (s.modules side) label (replace s.modules chosen next side)) ∨ replace s.modules chosen next side = s.modules side := by
    by_cases same : side = chosen
    · subst side; exact Or.inl ⟨label, by simpa [replace] using run⟩
    · exact Or.inr (by simp [replace, same])
  cases step with
  | child chosen event next run | capture chosen request next run role => exact placed _ _ _ (.common run)
  | dispatch b d next known run meaning resolve conductor worker => exact placed _ _ _ (.common run.1)
  | present | observeReply => exact Or.inr rfl
  | accept b d known shown ok => exact placed _ _ _ (.common (ToolPort.accept_step _ _ ok))
  | issue b d n invocation next known run included => exact placed _ _ _ (.common run.1)
  | showReply b d n invocation value known showing => exact placed _ _ _ (.common showing.run)
  | result b d n invocation position value reason known handed =>
    exact placed _ _ _ (.result (.supply _ b.origin ⟨b.origin.request, value⟩ handed rfl))

/-- 旧module_pathの全域empty-body Tools.Path結論を置換する主投影。 -/
theorem formation_path (path : Path config p routing first s) (side : Side) :
    Formation.Path (Formation.moduleInterface policy rules (p side)) (first.modules side).formation (s.modules side).formation := by
  induction path with
  | nil => exact .nil _
  | snoc path step ih =>
    rcases module_step step side with ⟨label, run⟩ | same
    · rcases ToolPort.formation_projection run with ⟨output, formed⟩ | same
      · exact ih.append (.cons formed (.nil _))
      · simpa only [same] using ih
    · simpa only [same] using ih

/-- 実配置のRuntime段またはstutter。結果入力は実際にstutterする。 -/
theorem runtime_step (step : Step config p routing s event t) (side : Side) :
    (∃ label, Runtime.Step policy rules (p side).records (p side).contract
      (s.modules side).formation.module.runtime label (t.modules side).formation.module.runtime) ∨
    (t.modules side).formation.module.runtime = (s.modules side).formation.module.runtime := by
  rcases module_step step side with ⟨label, run⟩ | same
  · cases run with
    | common run => exact ToolPort.runtime_projection run
    | result input => exact Or.inr (congrArg (fun m => m.module.runtime) (ToolPort.result_frame input))
  · exact Or.inr (congrArg (fun m => m.formation.module.runtime) same)

/-- 受付とcall記録の保持に使う既存Queueへの局所対応。 -/
theorem queue_step (step : Step config p routing s event t) (side : Side) :
    (∃ input effects, Queue.Step policy (s.modules side).formation.module.runtime.module.core input effects
      (t.modules side).formation.module.runtime.module.core) ∨
    (t.modules side).formation.module.runtime.module.core = (s.modules side).formation.module.runtime.module.core := by
  rcases runtime_step step side with ⟨label, run⟩ | same
  · exact ToolPort.queue_step run
  · exact Or.inr (congrArg (fun r => r.module.core) same)

/-- 完了/提示/結果返却後も同じ受付を保持する。一入力一callの政策ではない。 -/
theorem request_retained (path : Path config p routing first s)
    (known : request ∈ (first.modules side).formation.module.runtime.module.core.requests) :
    request ∈ (s.modules side).formation.module.runtime.module.core.requests := by
  induction path with
  | nil => exact known
  | snoc path step ih =>
    rcases queue_step step side with ⟨input, effects, run⟩ | same
    · exact Queue.request_retained run ih
    · simpa only [same] using ih

/-- 同callの記録/Batch/操作由来は全ての新返信段を通っても消えない。 -/
theorem call_retained (path : Path config p routing first s)
    (known : (first.modules side).formation.module.runtime.module.core.calls call = some record) :
    ∃ next, (s.modules side).formation.module.runtime.module.core.calls call = some next ∧
      next.batch = record.batch ∧ next.operationOrigins = record.operationOrigins := by
  induction path with
  | nil => exact ⟨record, known, rfl, rfl⟩
  | snoc path step ih =>
    obtain ⟨mid, found, batch, origins⟩ := ih
    rcases queue_step step side with ⟨input, effects, run⟩ | same
    · obtain ⟨last, found, batchEq, originEq⟩ := Queue.call_origin_retained run found
      exact ⟨last, found, batchEq.trans batch, originEq.trans origins⟩
    · exact ⟨mid, by simpa only [same] using found, batch, origins⟩

/-- 保持受付はfreshに反し、同参照で再受付できない。 -/
theorem no_reaccept (path : Path config p routing first s)
    (known : request ∈ (first.modules side).formation.module.runtime.module.core.requests)
    (acceptable : ToolPort.Acceptable (s.modules side) request) : False :=
  acceptable.1 request (request_retained path known) rfl

/-- 保持callはCanSendの未登録条件に反し、同callで再sendできない。 -/
theorem no_resend (path : Path config p routing first s)
    (known : (first.modules side).formation.module.runtime.module.core.calls call = some record)
    (ready : CanSend policy (s.modules side).formation.module.runtime.module.core call batch) : False := by
  obtain ⟨next, found, _, _⟩ := call_retained path known
  rw [ready.1] at found; cases found

/-- 同じ配置の実行済印は新しい返信段を含めて保持される。 -/
theorem executions_preserved (path : Path config p routing first s)
    (known : (first.modules side).formation.module.runtime.module.executions call = true) :
    (s.modules side).formation.module.runtime.module.executions call = true := by
  induction path with
  | nil => exact known
  | snoc path step ih =>
    rcases runtime_step step side with ⟨label, run⟩ | same
    · exact ToolPort.execution_retained run ih
    · simpa only [same] using ih

/-- Startからの台帳にあるReceiptのcallは実行済である。空bindingとは別の開始条件。 -/
theorem receipts_marked (start : Formation.Start (p side) c (first.modules side).formation)
    (path : Path config p routing first s) :
    ∀ call receipt, (s.modules side).formation.module.runtime.receipts call = some receipt →
      receipt.invocation.call = call ∧ (s.modules side).formation.module.runtime.module.executions call = true := by
  induction path with
  | nil =>
    intro call receipt known
    rw [start.2.2.1] at known
    simp [Formation.prepare, Runtime.initial] at known
  | snoc path step ih =>
    intro call receipt known
    rcases runtime_step step side with ⟨label, run⟩ | same
    · exact ToolPort.receipt_mark_step run ih known
    · rw [same] at known ⊢; exact ih _ _ known

/-- 実使用Receiptを、同じ配置の親の実settle登録位置へ前後経路付きで遡る。 -/
theorem registration_source (path : Path config p routing first s)
    (empty : (first.modules side).formation.module.runtime.receipts call = none)
    (known : (s.modules side).formation.module.runtime.receipts call = some receipt) :
    ∃ before after event, Path config p routing first before ∧ Step config p routing before event after ∧
      receipt.invocation.call = call ∧ ToolPort.Registration (p side)
        (before.modules side).formation.module.runtime receipt (after.modules side).formation.module.runtime ∧
      Path config p routing after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases runtime_step step side with ⟨label, run⟩ | same
    · rcases ToolPort.registration_step run known with old | ⟨sameCall, actual⟩
      · obtain ⟨a, z, e, preceding, birth, source, registered, following⟩ := ih old
        exact ⟨a, z, e, preceding, birth, source, registered, .snoc following step⟩
      · exact ⟨_, _, _, path, step, sameCall, actual, .nil _⟩
    · obtain ⟨a, z, e, preceding, birth, source, registered, following⟩ := ih (same ▸ known)
      exact ⟨a, z, e, preceding, birth, source, registered, .snoc following step⟩

/-- 専用生成の完全Originと実後状態。公開外形や追加台帳ではない。 -/
def ResultAt (s : State policy rules) (side : Side) (origin : Tools.Origin) (value : Nat) (t : State policy rules) : Prop :=
  ∃ b : Binding, ∃ d n invocation position reason,
    b.source = side ∧ b.origin = origin ∧
    s.binding = some { b with phase := .observed d n invocation position value reason } ∧
    (s.modules side).pending = some ⟨origin, .handed⟩ ∧
    t = generated s b d n invocation position value reason

/-- producedは局所段から新設されず、唯一の専用生成辺を実際に通る。 -/
theorem produced_step (step : Step config p routing s event t)
    (known : (t.modules side).pending = some ⟨origin, .produced value⟩) :
    (s.modules side).pending = some ⟨origin, .produced value⟩ ∨ ResultAt s side origin value t := by
  have localCase (chosen : Side) (next : Tools.State policy rules) (label)
      (run : ToolPort.Local (config chosen) (p chosen) (s.modules chosen) label next)
      (known : (replace s.modules chosen next side).pending = some ⟨origin, .produced value⟩) :
      (s.modules side).pending = some ⟨origin, .produced value⟩ := by
    by_cases same : side = chosen
    · subst side; exact ToolPort.produced_old run (by simpa [replace] using known)
    · simpa [replace, same] using known
  cases step with
  | child chosen label next run | capture chosen request next run role => exact Or.inl (localCase _ _ _ run known)
  | dispatch b d next old run meaning resolve conductor worker => exact Or.inl (localCase _ _ _ run.1 known)
  | present | observeReply => exact Or.inl known
  | accept b d old shown ok => exact Or.inl (localCase _ _ _ (ToolPort.accept_step _ _ ok) known)
  | issue b d n invocation next old run included => exact Or.inl (localCase _ _ _ run.1 known)
  | showReply b d n invocation value old showing => exact Or.inl (localCase _ _ _ showing.run known)
  | result b d n invocation position actual reason old handed =>
    by_cases same : side = b.source
    · subst side
      have placed : (generated s b d n invocation position actual reason).modules b.source = Tools.advance (s.modules b.source) b.origin (.produced actual) := by simp [generated, atModule, replace]
      rw [placed] at known
      cases Option.some.inj known
      exact Or.inr ⟨b, d, n, invocation, position, reason, rfl, rfl, old, handed, rfl⟩
    · exact Or.inl (by simpa [generated, atModule, replace, same] using known)

/-- 初期空slotから任意のproducedを、現在bindingによらず過去の実生成まで遡る。 -/
theorem produced_source (path : Path config p routing first s)
    (empty : ∀ side, (first.modules side).pending = none)
    (known : (s.modules side).pending = some ⟨origin, .produced value⟩) :
    ∃ before after event, Path config p routing first before ∧ Step config p routing before event after ∧
      ResultAt before side origin value after ∧ Path config p routing after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases produced_step step known with old | actual
    · obtain ⟨a, z, event, preceding, born, source, following⟩ := ih old
      exact ⟨a, z, event, preceding, born, source, .snoc following step⟩
    · exact ⟨_, _, _, path, step, actual, .nil _⟩

/-- receivedの新設は一般childの同じ実receiveに限る。 -/
theorem received_step (step : Step config p routing s event t)
    (known : (t.modules side).pending = some ⟨origin, .received value⟩) :
    (s.modules side).pending = some ⟨origin, .received value⟩ ∨
      ((s.modules side).pending = some ⟨origin, .produced value⟩ ∧
        ∃ packet, event = .child side (.receive packet) ∧ packet.source = origin.request ∧ packet.value = value) := by
  have oldCase (chosen : Side) (next : Tools.State policy rules) (label)
      (run : ToolPort.Local (config chosen) (p chosen) (s.modules chosen) label next)
      (notReceive : ∀ packet, label ≠ .receive packet)
      (known : (replace s.modules chosen next side).pending = some ⟨origin, .received value⟩) :
      (s.modules side).pending = some ⟨origin, .received value⟩ := by
    by_cases same : side = chosen
    · subst side
      rcases ToolPort.received_source run (by simpa [replace] using known) with old | ⟨_, packet, equal, _⟩
      · exact old
      · exact False.elim (notReceive packet equal)
    · simpa [replace, same] using known
  cases step with
  | child chosen label next run =>
    by_cases same : side = chosen
    · subst side
      rcases ToolPort.received_source run (by simpa [atModule, replace] using known) with old | ⟨old, packet, equal, source, valueEq⟩
      · exact Or.inl old
      · exact Or.inr ⟨old, packet, congrArg (Event.child chosen) equal, source, valueEq⟩
    · exact Or.inl (by simpa [atModule, replace, same] using known)
  | capture chosen request next run role => exact Or.inl (oldCase _ _ _ run (by intros; simp) known)
  | dispatch b d next old run meaning resolve conductor worker => exact Or.inl (oldCase _ _ _ run.1 (by intros; simp) known)
  | present | observeReply => exact Or.inl known
  | accept b d old shown ok => exact Or.inl (oldCase _ _ _ (ToolPort.accept_step _ _ ok) (by intros; simp) known)
  | issue b d n invocation next old run included => exact Or.inl (oldCase _ _ _ run.1 (by intros; simp) known)
  | showReply b d n invocation value old showing => exact Or.inl (oldCase _ _ _ showing.run (by intros; simp) known)
  | result b d n invocation position actual reason old handed =>
    by_cases same : side = b.source
    · simp [generated, atModule, replace, same, Tools.advance] at known
    · exact Or.inl (by simpa [generated, atModule, replace, same] using known)

/-- 任意receivedから、元完全Originの過去の実生成と実受領へ遡る。 -/
theorem received_origin (path : Path config p routing first s)
    (empty : ∀ side, (first.modules side).pending = none)
    (known : (s.modules side).pending = some ⟨origin, .received value⟩) :
    ∃ before after event receiving received packet,
      Path config p routing first before ∧ Step config p routing before event after ∧ ResultAt before side origin value after ∧
      Path config p routing after receiving ∧ Step config p routing receiving (.child side (.receive packet)) received ∧
      packet.source = origin.request ∧ packet.value = value ∧ Path config p routing received s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases received_step step known with old | ⟨produced, packet, equal, source, valueEq⟩
    · obtain ⟨a, z, e, r, q, packet, preceding, born, actual, middle, receiving, source, val, following⟩ := ih old
      exact ⟨a, z, e, r, q, packet, preceding, born, actual, middle, receiving, source, val, .snoc following step⟩
    · obtain ⟨a, z, e, preceding, born, actual, following⟩ := produced_source path empty produced
      exact ⟨a, z, e, _, _, packet, preceding, born, actual, following, equal ▸ step, source, valueEq, .nil _⟩

/-- 一般childによる任意のAgent返却も現在bindingではなく過去の実生成・受領が根拠。 -/
theorem returning_origin (path : Path config p routing first s)
    (empty : ∀ side, (first.modules side).pending = none)
    (run : Step config p routing s (.child side (.returning packet)) t) :
    ToolProtocol.Returning (Tools.agent (s.modules side)) (Tools.agent (t.modules side)) packet.value ∧
    ∃ origin before after event receiving received actual,
      packet.source = origin.request ∧ (s.modules side).formation.module.runtime.current = some origin.invocation ∧
      Path config p routing first before ∧ Step config p routing before event after ∧ ResultAt before side origin packet.value after ∧
      Path config p routing after receiving ∧ Step config p routing receiving (.child side (.receive actual)) received ∧
      actual.source = packet.source ∧ actual.value = packet.value ∧ Path config p routing received s := by
  cases run with
  | child side label next localRun =>
    obtain ⟨agentReturn, origin, known, current, source⟩ := Tools.returning_agent localRun
    obtain ⟨a, z, e, r, q, actual, preceding, born, result, middle, receiving, original, val, following⟩ := received_origin path empty known
    exact ⟨by simpa [atModule, replace] using agentReturn, origin, a, z, e, r, q, actual, source, current, preceding, born, result, middle, receiving, original.trans source.symm, val, following⟩

/-- 一般childの任意receiveも元完全Originの過去の実生成を必要とする。 -/
theorem receive_origin (path : Path config p routing first s)
    (empty : ∀ side, (first.modules side).pending = none)
    (run : Step config p routing s (.child side (.receive packet)) t) :
    ∃ origin before after event, packet.source = origin.request ∧
      Path config p routing first before ∧ Step config p routing before event after ∧
      ResultAt before side origin packet.value after ∧ Path config p routing after s := by
  cases run with
  | child side label next localRun =>
    obtain ⟨origin, known, source⟩ := Tools.receive_requires localRun
    obtain ⟨a, z, e, pre, birth, actual, post⟩ := produced_source path empty known
    exact ⟨origin, a, z, e, source, pre, birth, actual, post⟩

/-- 実提示で使ったそのShowingと前後状態。別の存在Receiptを選び直さない。 -/
def ShowingAt (p : Side → Formation.Provision) (s : State policy rules) (b : Binding) (t : State policy rules) : Prop :=
  match b.phase with
  | .shown d n invocation position value reason =>
    ∃ w : ToolPort.Showing (p d.worker) (s.modules d.worker) invocation value,
      s.binding = some { b with phase := .issued d n invocation } ∧
      position = (s.modules d.worker).position ∧ reason = w.reason ∧ t = shown s b d n invocation value reason
  | _ => False

/-- 親showReplyの実引数を保持する。 -/
theorem showing_step (step : Step config p routing s (.showReply reply) t)
    (known : t.binding = some b) : ShowingAt p s b t := by
  cases step with
  | showReply b d n invocation value old showing =>
    cases Option.some.inj known
    exact ⟨showing, old, rfl, rfl, rfl⟩

/-- 同じ親の観測bindingから実提示/captureと実観測を順に遡る。 -/
theorem reply_source (path : Path config p routing first s) (empty : first.binding = none)
    (known : s.binding = some { b with phase := .observed d n invocation position value reason }) :
    ∃ a z observing observed,
      Path config p routing first a ∧
      Step config p routing a (.showReply ⟨b.delivery d, position, value, reason⟩) z ∧
      ShowingAt p a { b with phase := .shown d n invocation position value reason } z ∧
      Path config p routing z observing ∧
      Step config p routing observing (.observeReply ⟨b.delivery d, position, value, reason⟩) observed ∧
      Path config p routing observed s := by
  obtain ⟨observing, observed, beforeObserve, observe, _, previous, afterObserve⟩ := binding_source path empty known
  simp only [Binding.previous, reduceCtorEq, false_or] at previous
  obtain ⟨a, z, beforeShow, showingEdge, same, _, afterShow⟩ := binding_source beforeObserve empty previous
  exact ⟨a, z, observing, observed, beforeShow, showingEdge, showing_step showingEdge same, afterShow, observe, afterObserve⟩

/-- 専用結果生成は、その完全Originの実提示/捕捉と実観測に限られる。 -/
theorem result_reply (path : Path config p routing first s) (empty : first.binding = none)
    (actual : ResultAt s side origin value t) :
    ∃ b : Binding, ∃ d n invocation position reason a z observing observed,
      b.source = side ∧ b.origin = origin ∧ Path config p routing first a ∧
      Step config p routing a (.showReply ⟨b.delivery d, position, value, reason⟩) z ∧
      ShowingAt p a { b with phase := .shown d n invocation position value reason } z ∧
      Path config p routing z observing ∧
      Step config p routing observing (.observeReply ⟨b.delivery d, position, value, reason⟩) observed ∧
      Path config p routing observed s := by
  obtain ⟨b, d, n, invocation, position, reason, source, originEq, known, _, _⟩ := actual
  obtain ⟨a, z, observing, observed, beforeShow, showingEdge, showing, middle, observe, following⟩ := reply_source path empty known
  exact ⟨b, d, n, invocation, position, reason, a, z, observing, observed, source, originEq, beforeShow, showingEdge, showing, middle, observe, following⟩

/-- 実発行段の同じModule境界を、実後状態と結び付ける。 -/
def IssuingAt (config : Side → Configuration) (p : Side → Formation.Provision)
    (s : State policy rules) (b : Binding) (t : State policy rules) : Prop :=
  match b.phase with
  | .issued d _ invocation => ToolPort.Issued (config d.worker) (p d.worker) (s.modules d.worker) invocation (t.modules d.worker)
  | _ => False

/-- issueの実引数だけから実発行根拠を取り出す。 -/
theorem issuing_step (step : Step config p routing s (.issue delivery) t)
    (known : t.binding = some b) : IssuingAt config p s b t := by
  cases step with
  | issue b d n invocation next old run included =>
    cases Option.some.inj known
    simpa [IssuingAt, issued, atModule, replace] using run

/-- Startから実発行したcallの台帳は発行直後には空であり、その後の実使用Receiptは
その同Workerの実settle登録段から生じる。実使用Receiptそのものを引数に保つ。 -/
theorem issued_registration (start : Formation.Start (p side) c (first.modules side).formation)
    (preceding : Path config p routing first issuing)
    (issuedEdge : Step config p routing issuing issuedEvent issuedState)
    (actual : ToolPort.Issued (config side) (p side) (issuing.modules side) invocation (issuedState.modules side))
    (following : Path config p routing issuedState s)
    (w : ToolPort.Showing (p side) (s.modules side) invocation value) :
    ∃ before after event, Path config p routing issuedState before ∧ Step config p routing before event after ∧
      ToolPort.Registration (p side) (before.modules side).formation.module.runtime w.receipt
        (after.modules side).formation.module.runtime ∧ Path config p routing after s := by
  have fresh := ToolPort.issued_fresh actual
  have noReceipt : (issuing.modules side).formation.module.runtime.receipts invocation.call = none := by
    cases found : (issuing.modules side).formation.module.runtime.receipts invocation.call with
    | none => rfl
    | some receipt =>
      have marked := (receipts_marked start preceding _ _ found).2
      rw [fresh.1] at marked; cases marked
  have empty : (issuedState.modules side).formation.module.runtime.receipts invocation.call = none := by rw [fresh.2]; exact noReceipt
  have sameCall : w.call = invocation.call := by
    have same := (receipts_marked start ((Path.snoc preceding issuedEdge).append following) _ _ w.known).1
    simpa only [w.same] using same.symm
  have known : (s.modules side).formation.module.runtime.receipts invocation.call = some w.receipt := by rw [← sameCall]; exact w.known
  obtain ⟨a, z, e, pre, birth, _, registered, post⟩ := registration_source following empty known
  exact ⟨a, z, e, pre, birth, registered, post⟩

/-- 実捕捉のそのShowingを、同Workerの実issue→実settle登録へ接続する。
完全由来にはStart、段階由来には別途空bindingを要求し、混同しない。 -/
theorem showing_registration (start : Formation.Start (p d.worker) c (first.modules d.worker).formation)
    (path : Path config p routing first s) (empty : first.binding = none)
    (actual : ShowingAt p s { b with phase := .shown d n invocation position value reason } t) :
    ∃ w : ToolPort.Showing (p d.worker) (s.modules d.worker) invocation value,
      reason = w.reason ∧ t = shown s b d n invocation value reason ∧
      ∃ issuing issuedState before after event,
        Path config p routing first issuing ∧ Step config p routing issuing (.issue (b.delivery d)) issuedState ∧
        issuedState.binding = some { b with phase := .issued d n invocation } ∧
        ToolPort.Issued (config d.worker) (p d.worker) (issuing.modules d.worker) invocation (issuedState.modules d.worker) ∧
        Path config p routing issuedState before ∧ Step config p routing before event after ∧
        ToolPort.Registration (p d.worker) (before.modules d.worker).formation.module.runtime w.receipt
          (after.modules d.worker).formation.module.runtime ∧ Path config p routing after s := by
  obtain ⟨w, known, _, reasonEq, endpoint⟩ := actual
  obtain ⟨issuing, issuedState, preceding, birth, same, _, following⟩ := binding_source path empty known
  have issued : ToolPort.Issued (config d.worker) (p d.worker) (issuing.modules d.worker) invocation (issuedState.modules d.worker) := issuing_step birth same
  obtain ⟨a, z, e, pre, registered, registration, post⟩ := issued_registration start preceding birth issued following w
  exact ⟨w, reasonEq, endpoint, issuing, issuedState, a, z, e, preceding, birth, same, issued, pre, registered, registration, post⟩

/-- Aの実Receipt登録後の有効prefixでBを実発行すれば、同値応答でもAのReceiptはBのものではない。
値やInvocationの不一致を仮定せず、同call実行済印とBのfreshから導く。 -/
theorem delayed_receipt (start : Formation.Start (p side) c (first.modules side).formation)
    (earlier : Path config p routing first oldState)
    (known : (oldState.modules side).formation.module.runtime.receipts call = some receipt)
    (between : Path config p routing oldState s)
    (issued : ToolPort.Issued (config side) (p side) (s.modules side) invocation next) :
    receipt.invocation ≠ invocation := by
  intro same
  obtain ⟨sameCall, marked⟩ := receipts_marked start earlier _ _ known
  have retained := executions_preserved between marked
  have callEq : call = invocation.call := sameCall.symm.trans (congrArg Runtime.Invocation.call same)
  rw [callEq, (ToolPort.issued_fresh issued).1] at retained
  cases retained

/-- 全親段で各局所位置は後退しない。 -/
theorem positions_monotone (path : Path config p routing first s) (side : Side) :
    (first.modules side).position ≤ (s.modules side).position := by
  induction path with
  | nil => exact Nat.le_refl _
  | snoc path step ih =>
    rcases module_step step side with ⟨label, run⟩ | same
    · have advance := (ToolPort.satisfies run).1
      dsimp only [ToolPort.interface, Tools.view] at advance
      exact Nat.le_trans ih (by rw [advance]; exact Nat.le_succ _)
    · simpa only [same] using ih

/-- 初期空slotからの元Route位置は、途中child/結果生成を含め常に過去位置である。 -/
theorem route_position (path : Path config p routing first s)
    (empty : ∀ side, (first.modules side).pending = none) :
    ∀ origin, (s.modules side).pending.map Tools.Pending.origin = some origin →
      origin.request.route.position < (s.modules side).position := by
  induction path with
  | nil => intro origin known; simp [empty] at known
  | snoc path step ih =>
    intro origin known
    rcases module_step step side with ⟨label, run⟩ | same
    · exact ToolPort.route_step run ih known
    · rw [same] at known ⊢; exact ih _ known

/-- requestedを同じ親の実callへ遡る。開始時のrequestedは別枝として残す。 -/
theorem requested_source (path : Path config p routing first s)
    (known : (s.modules side).pending = some ⟨origin, .requested⟩) :
    (first.modules side).pending = some ⟨origin, .requested⟩ ∨
      ∃ before after event, Path config p routing first before ∧ Step config p routing before event after ∧
        Tools.CallAt (config side) (before.modules side) origin (after.modules side) ∧ Path config p routing after s := by
  induction path with
  | nil => exact Or.inl known
  | @snoc mid last label path step ih =>
    have source : (mid.modules side).pending = some ⟨origin, .requested⟩ ∨
        Tools.CallAt (config side) (mid.modules side) origin (last.modules side) := by
      rcases module_step step side with ⟨label, run⟩ | same
      · exact ToolPort.requested_step run known
      · exact Or.inl (same ▸ known)
    rcases source with old | actual
    · rcases ih old with initial | ⟨a, z, e, pre, birth, call, post⟩
      · exact Or.inl initial
      · exact Or.inr ⟨a, z, e, pre, birth, call, .snoc post step⟩
    · exact Or.inr ⟨_, _, _, path, step, actual, .nil _⟩

/-- dispatchは同じ完全Originのrequestedをhandedにする。 -/
theorem dispatch_slot (run : Step config p routing s (.dispatch delivery) t) :
    ∃ origin, origin.request = delivery.request ∧
      (s.modules delivery.source).pending = some ⟨origin, .requested⟩ ∧
      (t.modules delivery.source).pending = some ⟨origin, .handed⟩ := by
  cases run with
  | dispatch b d next known run meaning resolve conductor worker =>
    exact ⟨b.origin, rfl, run.2, by simpa [dispatched, atModule, replace, Binding.delivery] using ToolPort.handoff_after run⟩

/-- 実dispatchの送り手と実Workerの固定役割。 -/
theorem dispatch_roles (run : Step config p routing s (.dispatch delivery) t) :
    routing.roles delivery.source = .conductor ∧ routing.roles delivery.destination.worker = .worker delivery.destination.kind := by
  cases run with
  | dispatch b d next known run meaning resolve conductor worker => exact ⟨conductor, worker⟩

/-- 任意の途中更新/新capture後のdispatchは新しいRoute位置を使う。
宛先参照・本文・結果値の不一致を仮定せず、固定二Sideの役割と実call位置から導く。 -/
theorem dispatch_route_grows (path : Path config p routing first s)
    (empty : ∀ side, (first.modules side).pending = none)
    (dispatch : Step config p routing s (.dispatch delivery) dispatchedState)
    (following : Path config p routing dispatchedState later)
    (again : Step config p routing later (.dispatch nextDelivery) last) :
    delivery.request.route.position < nextDelivery.request.route.position := by
  have unique (a b worker : Side) (kind : Nat)
      (firstRole : routing.roles a = .conductor) (secondRole : routing.roles b = .conductor)
      (workerRole : routing.roles worker = .worker kind) : a = b := by
    cases a <;> cases b <;> cases worker <;> simp_all
  have sourceEq : nextDelivery.source = delivery.source := unique _ _ _ _
    (dispatch_roles again).1 (dispatch_roles dispatch).1 (dispatch_roles dispatch).2
  obtain ⟨old, oldRequest, _, handed⟩ := dispatch_slot dispatch
  obtain ⟨current, currentRequest, requested, _⟩ := dispatch_slot again
  rw [sourceEq] at requested
  rcases requested_source following requested with initial | ⟨a, z, e, pre, _, w, _⟩
  · rw [handed] at initial; cases initial
  · obtain ⟨calling, same, _⟩ := w
    have past : delivery.request.route.position < (dispatchedState.modules delivery.source).position := by
      rw [← oldRequest]
      exact route_position (.snoc path dispatch) empty old (by simp [handed])
    have position : nextDelivery.request.route.position = (a.modules delivery.source).position := by
      rw [← currentRequest, ← same]; rfl
    rw [position]
    exact Nat.lt_of_lt_of_le past (positions_monotone pre delivery.source)

/-- 全親Stepを含む任意suffix後も、消費した同じ配送を再dispatchできない。 -/
theorem no_redispatch_path (path : Path config p routing first s)
    (empty : ∀ side, (first.modules side).pending = none)
    (dispatch : Step config p routing s (.dispatch delivery) dispatchedState)
    (following : Path config p routing dispatchedState later)
    (again : Step config p routing later (.dispatch delivery) last) : False :=
  (Nat.lt_irrefl _) (dispatch_route_grows path empty dispatch following again)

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
  Formation.path_bound (formation_path path side) (Formation.start_bound start)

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
/-- 同じ往路で開始済みWorkerがfinishする実session。 -/
def workerEnd : AgentSession.State := ⟨(provision .right).resources.selection, [10, 11], [], .idle, [.message 10, .message 11]⟩
/-- 同じ実Invocationのfinish記録は既存goodに属する。別mockを導入しない。 -/
theorem worker_member : (provision .right).records.prompts
    (Runtime.attempt (running .right 7).formation.module.runtime (invocation .right 7) workerEnd
      .resolved (some (11, .stop)) (some (11, .stop))) := Or.inl rfl
/-- Workerの実settleによる局所後状態。 -/
def completedWorker : Unit :=
  let s := running .right 7
  Tools.ordinary s { s.formation with module := { s.formation.module with
    runtime := Runtime.settle s.formation.module.runtime (invocation .right 7) workerEnd
      .resolved (some (11, .stop)) (some (11, .stop)) rfl ((provision .right).contract.prompt _ worker_member) } }
/-- そこで登録されるそのReceipt。 -/
def workerReceipt : Runtime.Receipt := ⟨invocation .right 7, RuntimeExample.good, rfl, rfl, rfl, RuntimeExample.good_spec⟩
/-- 既存collaborationの終点へWorkerの実登録だけを続ける。 -/
def completedPeer := atModule started .right completedWorker
/-- 実使用Receipt・実prestateから既存replyを構成する。 -/
def workerShowing : ToolPort.Showing (provision .right) (completedPeer.modules .right) (invocation .right 7) 11 :=
  ⟨0, workerReceipt, rfl, rfl, .stop, rfl, ⟨[], rfl⟩⟩
/-- 同じ実提示/captureの直後。提示前の局所位置は7。 -/
def replyCaptured := PeerTools.shown completedPeer binding destination 1 (invocation .right 7) 11 .stop
/-- 捕捉した同じoccurrenceの親観測後。 -/
def replyObserved := observedReply replyCaptured binding destination 1 (invocation .right 7) 7 11 .stop
/-- 完全Originと元handed slotを照合した専用結果生成後。 -/
def resultProduced := generated replyObserved binding destination 1 (invocation .right 7) 7 11 .stop
/-- 元Conductorへの同じ相関Packet。 -/
def resultPacket : Packet := ⟨calling.origin.request, 11⟩
/-- 同じPacketを一般childで受領した後。 -/
def resultReceived := atModule resultProduced .left (Tools.advance (resultProduced.modules .left) calling.origin (.received 11))
/-- ConductorへのtoolResultであり最終応答ではない実session。 -/
def conductorReturn : AgentSession.State := ⟨⟨0, 0⟩, [23, 40, 11], [], .running 23, [.message 23, .message 40, .message 11]⟩
/-- 元Agentの実toolResultを一般childで進めた後。 -/
def resultReturned := atModule resultReceived .left (Tools.returned (resultReceived.modules .left) calling.origin 11 rfl conductorReturn)

/-- Workerの11はfinishの実段で追加され、同Receiptが登録される。 -/
theorem worker_finish : ToolPort.Local (config .right) (provision .right) (running .right 7) (.ordinary none) completedWorker := by
  refine .ordinary (.ordinary (.settle _ _ rfl (.finish 11) workerEnd .resolved
    (some (11, .stop)) (some (11, .stop)) (.finish 11) ?_ worker_member) rfl) (Tools.safe_idle rfl)
  rw [running_session]; rfl
/-- 既存往路を置き換えず、実登録・実提示・親観測・専用生成・同Packet受領まで続ける。 -/
theorem to_result_received : Path config provision routing root resultReceived := by
  have completed : Path config provision routing root completedPeer := .snoc collaboration (.child _ .right _ _ worker_finish)
  have captured : Path config provision routing root replyCaptured := .snoc completed (.showReply _ binding destination 1 (invocation .right 7) 11 rfl workerShowing)
  have observed : Path config provision routing root replyObserved := .snoc captured (.observeReply _ binding destination 1 (invocation .right 7) 7 11 .stop rfl)
  have produced : Path config provision routing root resultProduced := .snoc observed (.result _ binding destination 1 (invocation .right 7) 7 11 .stop rfl rfl)
  exact .snoc produced (.child _ .left _ _ (.receive _ calling.origin resultPacket rfl rfl))
/-- Conductorの11は同PacketのtoolResultの実段で追加される。 -/
theorem result_returning : Step config provision routing resultReceived (.child .left (.returning resultPacket)) resultReturned :=
  .child _ .left _ _ (.returning _ calling.origin 11 rfl rfl conductorReturn rfl)
/-- 元の同じ往路から、元Conductorへの実Tool結果11までの一往復。 -/
theorem round_trip : Path config provision routing root resultReturned := .snoc to_result_received result_returning
/-- 両11の実追加段と独立履歴を区別し、最終応答へ昇格しない。 -/
theorem round_trip_histories :
    AgentSession.step (running .right 7).formation.module.runtime.session (.finish 11) = some workerEnd ∧
    AgentSession.step (resultReceived.modules .left).formation.module.runtime.session (.toolResult 11) = some conductorReturn ∧
    (completedPeer.modules .right).formation.module.runtime.receipts 0 = some workerReceipt ∧
    (replyCaptured.modules .right).formation.module.outputs = [.agent 11] ∧
    (resultReturned.modules .right).formation.module.runtime.session.messages = [10, 11] ∧
    (resultReturned.modules .left).formation.module.runtime.session.messages = [23, 40, 11] ∧
    (resultReturned.modules .left).formation.module.runtime.session.phase = .running 23 ∧
    (resultReturned.modules .left).formation.module.outputs = [] ∧
    (resultReturned.modules .left).formation.module.runtime.receipts 0 = none := by
  refine ⟨?_, rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩
  rw [running_session]; rfl
/-- 両配置のStartは、段階由来の空pending/bindingとは独立に示す。 -/
def conditions (side : Side) : Formation.Conditions := ⟨(provision side).resources, .succeeded⟩
/-- 同じfixtureの両実Agentが新規成立条件を満たす。 -/
theorem root_start (side : Side) : Formation.Start (provision side) (conditions side) (root.modules side).formation :=
  ⟨rfl, rfl, rfl, ⟨rfl, rfl, rfl, rfl⟩, rfl, rfl⟩
/-- 具体的最終returningから得た同じ証人を逆向きに合成する。
Propの到達関係の順序付き分解であり、ログ/occurrenceの一意復元ではない。 -/
theorem causal_round_trip :
    ∃ (origin : Tools.Origin) (b : Binding) (d : Destination) (n : Nat)
      (workerInvocation : Runtime.Invocation) (position : Nat) (reason : AgentBoundary.RunEnd)
      (callBefore callAfter issueBefore issueAfter registerBefore registerAfter : State policy rules) (registerEvent : Event)
      (showBefore showAfter observeBefore observeAfter produceBefore produceAfter : State policy rules) (produceEvent : Event)
      (receiveBefore receiveAfter : State policy rules) (packet : Packet),
      ∃ w : ToolPort.Showing (provision d.worker) (showBefore.modules d.worker) workerInvocation 11,
      ∃ caller : Tools.Calling (config b.source) (callBefore.modules b.source),
        b.source = .left ∧ b.origin = origin ∧ b.origin = caller.origin ∧ resultPacket.source = origin.request ∧
        (resultReceived.modules .left).formation.module.runtime.current = some origin.invocation ∧
        ToolProtocol.Returning (Tools.agent (resultReceived.modules .left)) (Tools.agent (resultReturned.modules .left)) 11 ∧
        Path config provision routing root callBefore ∧
        Step config provision routing callBefore (.capture b.source b.origin.request) callAfter ∧
        Path config provision routing callAfter issueBefore ∧
        Step config provision routing issueBefore (.issue (b.delivery d)) issueAfter ∧
        issueAfter.binding = some { b with phase := .issued d n workerInvocation } ∧
        Path config provision routing issueAfter registerBefore ∧
        Step config provision routing registerBefore registerEvent registerAfter ∧
        ToolPort.Registration (provision d.worker) (registerBefore.modules d.worker).formation.module.runtime w.receipt
          (registerAfter.modules d.worker).formation.module.runtime ∧
        Path config provision routing registerAfter showBefore ∧
        Step config provision routing showBefore (.showReply ⟨b.delivery d, position, 11, reason⟩) showAfter ∧
        reason = w.reason ∧ w.receipt.invocation = workerInvocation ∧
        Path config provision routing showAfter observeBefore ∧
        Step config provision routing observeBefore (.observeReply ⟨b.delivery d, position, 11, reason⟩) observeAfter ∧
        Path config provision routing observeAfter produceBefore ∧
        Step config provision routing produceBefore produceEvent produceAfter ∧ ResultAt produceBefore .left origin 11 produceAfter ∧
        Path config provision routing produceAfter receiveBefore ∧
        Step config provision routing receiveBefore (.child .left (.receive packet)) receiveAfter ∧
        packet.source = resultPacket.source ∧ packet.value = 11 ∧ Path config provision routing receiveAfter resultReceived := by
  obtain ⟨agentReturn, origin, produceBefore, produceAfter, produceEvent, receiveBefore, receiveAfter, packet,
      packetSource, current, beforeProduce, production, result, betweenProduceReceive, reception, receivedSource, receivedValue, afterReceive⟩ :=
    returning_origin to_result_received (fun _ => rfl) result_returning
  obtain ⟨b, d, n, workerInvocation, position, reason, showBefore, showAfter, observeBefore, observeAfter,
      sourceSide, sameOrigin, beforeShow, showingEdge, showing, beforeObserve, observeEdge, afterObserve⟩ :=
    result_reply beforeProduce rfl result
  obtain ⟨w, reasonEq, shownEq, issuing, issuedState, registerBefore, registerAfter, registerEvent,
      beforeIssue, issueEdge, issuedBinding, issued, beforeRegister, registrationEdge, registered, afterRegister⟩ :=
    showing_registration (root_start d.worker) beforeShow rfl showing
  obtain ⟨a₀, a₁, h₀, h₁, p₀, p₁, r₀, r₁, i₀, i₁,
      beforeCall, captureEdge, capturedBinding, beforeHandoff, handoffEdge, beforePresentation, presentationEdge,
      beforeAcceptance, acceptanceEdge, beforeIssuing, issuingEdge, invocationBinding, afterIssuing⟩ :=
    issued_source (Path.snoc beforeIssue issueEdge) rfl issuedBinding
  obtain ⟨caller, callerOrigin, _⟩ := captured_call captureEdge capturedBinding
  have afterHandoff := (Path.snoc beforeHandoff handoffEdge).append beforePresentation
  have afterPresentation := (Path.snoc afterHandoff presentationEdge).append beforeAcceptance
  have toIssue := (Path.snoc afterPresentation acceptanceEdge).append beforeIssuing
  exact ⟨origin, b, d, n, workerInvocation, position, reason,
    a₀, a₁, i₀, i₁, registerBefore, registerAfter, registerEvent,
    showBefore, showAfter, observeBefore, observeAfter, produceBefore, produceAfter, produceEvent,
    receiveBefore, receiveAfter, packet, w, caller,
    sourceSide, sameOrigin, callerOrigin, packetSource, current, agentReturn,
    beforeCall, captureEdge, toIssue, issuingEdge, invocationBinding, afterIssuing.append beforeRegister,
    registrationEdge, registered, afterRegister, showingEdge, reasonEq, w.same,
    beforeObserve, observeEdge, afterObserve, production, result, betweenProduceReceive, reception,
    receivedSource, receivedValue, afterReceive⟩
end Example

end OperatorAgent.AgentModule.PeerTools
