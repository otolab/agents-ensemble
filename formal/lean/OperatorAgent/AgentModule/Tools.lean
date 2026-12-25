import OperatorAgent.AgentModule.ToolInterface
import OperatorAgent.AgentModule.Usage

/-! # 設定されたModuleのTool一往復と既存遷移への詳細化

同じFormationにTool対象部分を足す。第二Agent/物理wrapperではない。
外部Toolは単一slotの条件付きmockで、後段のWorker/Thread実操作は未接続。
旧Stepを変更せず、管理する呼出し/結果だけを専用段へ分離する。制御・終端を禁止せず、
終端後の旧slotは旧由来のまま残す。新callが現れれば局所slotを更新するが、旧操作の
取消/終了/回復を意味しない。一般の遅延callback/再開政策はここにはない。
-/
namespace OperatorAgent.AgentModule.Tools
open OperatorAgent.Harness
open OperatorAgent.Harness.Queue hiding Call Request
open External.Runtime External.Runtime.AgentBoundary External.Runtime.ToolProtocol

/-- 型付き要求の由来。値の一意性ではなく元Invocationと実ラベル/発行位置を保存する。 -/
structure Origin where
  invocation : Runtime.Invocation
  raw : Nat
  request : Request

/-- 一つの局所Tool対象部分。環境slotは段階から投影し、大きな履歴台帳を増やさない。 -/
structure Pending where
  origin : Origin
  stage : Tool.Stage

/-- 同じModuleの状態に、Agent側設定と私的受取経路を追加した対象部分。 -/
structure State (policy : Policy) (rules : Interpretation) where
  formation : Formation.State policy rules
  agentTools : Option (List Nat) := none
  agentAction : Option Call := none
  pending : Option Pending := none
  position : Nat := 0

section
variable {policy : Policy} {rules : Interpretation} {config : Configuration}
  {body : Call → Option Nat} {p : Formation.Provision} {first s t : State policy rules}
  {packet : Packet} {event : Tool.Event}

/-- 既存成立を変えず、まだToolを提供していない対象部分を用意する。 -/
def initial (s : Formation.State policy rules) : State policy rules := ⟨s, none, none, none, 0⟩

/-- 同じAgentSessionと、そのAgentに渡したTool設定のview。 -/
def agent (s : State policy rules) : AgentView := ⟨s.formation.module.runtime.session, s.agentTools⟩

/-- 現在のpromptが当該Toolを待っている場合。旧終端後のslotだけから推論しない。 -/
def Managed (s : State policy rules) : Prop :=
  ∃ pending, s.pending = some pending ∧ s.formation.module.runtime.current = some pending.origin.invocation

/-- 管理するcallToolとtoolResultを通常入口から迂回させない。
その他の段・対象付き制御・終端の元の前提はそのまま残す。 -/
def Safe (config : Configuration) (s : State policy rules) (next : Formation.State policy rules) : Prop :=
  (∀ raw, AgentSession.step s.formation.module.runtime.session (.callTool raw) = some next.module.runtime.session →
    interpret config s.agentTools raw = none) ∧
  (∀ value, AgentSession.step s.formation.module.runtime.session (.toolResult value) = some next.module.runtime.session →
    ¬ Managed s)

/-- 発生した一段の引数。可能な別経路ではなく、Step.callの実引数として使う。 -/
structure Calling (config : Configuration) (s : State policy rules) where
  invocation : Runtime.Invocation
  known : s.formation.module.runtime.current = some invocation
  raw : Nat
  call : Call
  meaning : interpret config s.agentTools raw = some call
  next : AgentSession.State
  valid : AgentSession.step s.formation.module.runtime.session (.callTool raw) = some next

/-- 実call指定のRuntime.Step.progress。単なるprogress関数の適用ではない。 -/
theorem Calling.run (w : Calling config s) : Runtime.Step policy rules p.records p.contract
    s.formation.module.runtime {} (Runtime.progress s.formation.module.runtime w.invocation w.known (.callTool w.raw) w.next) :=
  .progress _ _ w.known (.callTool w.raw) w.next w.valid
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)

/-- 元Invocation、同じ資源/会話と発行位置で私的経路を作る。 -/
def Calling.origin (w : Calling config s) : Origin :=
  ⟨w.invocation, w.raw, ⟨⟨s.formation.chosen.agent, s.formation.module.runtime.session.selection,
    w.invocation.call, s.position⟩, w.call⟩⟩

variable {origin : Origin}

/-- 呼出しがAgent側の提供設定を使い、有効な旧callToolへ写る。 -/
theorem Calling.agent_step (w : Calling config s) :
    ToolProtocol.Calling config (agent s) ⟨w.next, s.agentTools⟩ w.raw w.call :=
  ⟨w.meaning, rfl, w.valid⟩

/-- 旧非終端段の後状態を同じFormationへ入れ、要求を境界に保存する。 -/
def called (s : State policy rules) (w : Calling config s) : State policy rules :=
  { s with
    formation := { s.formation with module := { s.formation.module with runtime := Runtime.progress s.formation.module.runtime w.invocation w.known (.callTool w.raw) w.next } }
    agentAction := some w.call
    pending := some ⟨w.origin, .requested⟩
    position := s.position + 1 }

/-- 旧段を進めるときも設定/Tool相関を変更しない。 -/
def ordinary (s : State policy rules) (next : Formation.State policy rules) : State policy rules :=
  { s with formation := next, position := s.position + 1 }

/-- 同じ要求の次段へ進める。Tool本体・元Invocationをこの更新で選び直さない。 -/
def advance (s : State policy rules) (origin : Origin) (stage : Tool.Stage) : State policy rules :=
  { s with pending := some ⟨origin, stage⟩, position := s.position + 1 }

/-- 現在の私的slotへ実際に返す値をAgentのtoolResultとして進める。 -/
def returned (s : State policy rules) (origin : Origin) (value : Nat)
    (known : s.formation.module.runtime.current = some origin.invocation) (next : AgentSession.State) : State policy rules :=
  { s with
    formation := { s.formation with module := { s.formation.module with runtime := Runtime.progress s.formation.module.runtime origin.invocation known (.toolResult value) next } }
    pending := none
    position := s.position + 1 }

/-- 段階に対応する外部Tool slot。receivedも既生成の同じ結果を参照する。 -/
def slot (origin : Origin) : Tool.Stage → Slot
  | .requested => .empty
  | .handed => .working origin.request
  | .produced value | .received value => .ready ⟨origin.request, value⟩

/-- 提供→実行中call→要求→環境引渡し→生成→受領→Agent返却。
bodyは開始前に固定した条件付きmock。produceとreceiveは別段である。 -/
inductive Step {policy : Policy} {rules : Interpretation} (config : Configuration) (body : Call → Option Nat) (p : Formation.Provision) :
    State policy rules → Tool.Event → State policy rules → Prop where
  | provide (s : State policy rules) (unprovided : s.agentTools = none) :
      Step config body p s (.provide config.offered)
        { s with agentTools := some config.offered, position := s.position + 1 }
  | ordinary {s : State policy rules} {next : Formation.State policy rules} {output} (run : Formation.Step p s.formation output next) (safe : Safe config s next) :
      Step config body p s (.ordinary output) (ordinary s next)
  | call (s : State policy rules) (w : Calling config s) : Step config body p s (.request w.origin.request) (called s w)
  | handoff (s : State policy rules) (origin : Origin) (known : s.pending = some ⟨origin, .requested⟩) :
      Step config body p s (.handoff origin.request) (advance s origin .handed)
  | produce (s : State policy rules) (origin : Origin) (value : Nat) (known : s.pending = some ⟨origin, .handed⟩)
      (computed : body origin.request.call = some value) :
      Step config body p s (.produce ⟨origin.request, value⟩) (advance s origin (.produced value))
  | receive (s : State policy rules) (origin : Origin) (packet : Packet) (known : s.pending = some ⟨origin, .produced packet.value⟩)
      (source : packet.source = origin.request) :
      Step config body p s (.receive packet) (advance s origin (.received packet.value))
  | returning (s : State policy rules) (origin : Origin) (value : Nat) (known : s.pending = some ⟨origin, .received value⟩)
      (current : s.formation.module.runtime.current = some origin.invocation) (next)
      (valid : AgentSession.step s.formation.module.runtime.session (.toolResult value) = some next) :
      Step config body p s (.returning ⟨origin.request, value⟩) (returned s origin value current next)

/-- 独立viewへの抽象化。具体Runtimeや遷移型を外形に持ち込まない。 -/
def view (s : State policy rules) : Tool.View where
  provided := s.agentTools
  agentAction := s.agentAction
  pending := s.pending.map fun pending => (pending.origin.request, pending.stage)
  position := s.position

/-- Tool対象部分を同じModuleの外形として提示する。 -/
def moduleInterface (config : Configuration) (body : Call → Option Nat) (p : Formation.Provision)
    (policy : Policy) (rules : Interpretation) : Tool.Interface where
  State := State policy rules
  tools := config.offered
  view := view
  step := Step config body p

/-- 新しい一段も旧Formation段またはstutterへ写る。新規約への全External適合ではない。 -/
theorem step_projection (step : Step config body p s event t) :
    (∃ output, Formation.Step p s.formation output t.formation) ∨ t.formation = s.formation := by
  cases step with
  | provide | handoff | produce | receive => exact Or.inr rfl
  | ordinary run safe => exact Or.inl ⟨_, run⟩
  | call w => exact Or.inl ⟨none, .ordinary w.run rfl⟩
  | returning origin value known current next valid =>
    exact Or.inl ⟨none, .ordinary (.progress _ _ current (.toolResult value) next valid
      (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)) rfl⟩

/-- Agentに提供した一覧とHarness設定が一致し、独立外形の段階/相関を守る。 -/
theorem satisfies : Tool.Satisfies (moduleInterface config body p policy rules) := by
  intro s event t step
  change Tool.Guarantees config.offered (view s) event (view t)
  cases step with
  | provide unprovided => exact ⟨rfl, rfl, unprovided, rfl, rfl⟩
  | ordinary run safe => exact ⟨rfl, rfl, rfl, rfl⟩
  | call w =>
    have available := interpreted (agent := ⟨w.next, _⟩) w.meaning
    exact ⟨rfl, available.1, available.2.1, rfl, rfl, rfl, rfl⟩
  | handoff origin known => exact ⟨rfl, by simp [view, known], rfl, rfl⟩
  | produce origin value known computed => exact ⟨rfl, by simp [view, known], rfl, rfl⟩
  | receive origin packet known source =>
    exact ⟨rfl, by simp [view, known, source], by simp [view, advance, source], rfl⟩
  | returning origin value known current next valid => exact ⟨rfl, by simp [view, known], rfl, rfl⟩

/-- 同じ経路の有限段列。後付けの別経路を実発生と読み替えない。 -/
inductive Path {policy : Policy} {rules : Interpretation} (config : Configuration) (body : Call → Option Nat) (p : Formation.Provision) :
    State policy rules → State policy rules → Prop where
  | nil (s : State policy rules) : Path config body p s s
  | snoc {first s t : State policy rules} {event : Tool.Event} : Path config body p first s → Step config body p s event t → Path config body p first t

/-- Tool段を含む同じ経路の旧Formation投影。 -/
theorem path_projection (path : Path config body p first s) :
    Formation.Path (Formation.moduleInterface policy rules p) first.formation s.formation := by
  induction path with
  | nil => exact .nil _
  | snoc path step ih =>
    rcases step_projection step with ⟨output, projected⟩ | same
    · exact ih.append (.cons projected (.nil _))
    · simpa only [same] using ih

/-- 元成立/資源/受付・直列性等の旧保証へ、同じ投影経路で戻れる。 -/
theorem bound (start : Formation.Start p c first.formation) (path : Path config body p first s) :
    Formation.Bound s.formation := Formation.path_bound (path_projection path) (Formation.start_bound start)

/-- 実呼出し段そのものと前後を指す由来。単なる生成値所属ではない。 -/
def CallAt (config : Configuration) (s : State policy rules) (origin : Origin) (t : State policy rules) : Prop :=
  ∃ w : Calling config s, w.origin = origin ∧ t = called s w

/-- 一段後の由来は前から保持したか、その段の実callである。 -/
theorem step_origin (step : Step config body p s event t)
    (known : t.pending.map Pending.origin = some origin) :
    s.pending.map Pending.origin = some origin ∨ CallAt config s origin t := by
  cases step with
  | provide | ordinary => exact Or.inl known
  | call w =>
    have same : w.origin = origin := Option.some.inj known
    exact Or.inr ⟨w, same, rfl⟩
  | handoff actual old | produce actual value old computed | receive actual packet old source =>
    have same : actual = origin := Option.some.inj known
    exact Or.inl (by simp [old, same])
  | returning => simp [returned] at known

/-- 現在slotの要求を、同じ経路内の実callラベルまで前後経路付きで遡る。 -/
theorem call_origin (path : Path config body p first s) (empty : first.pending = none)
    (known : s.pending.map Pending.origin = some origin) :
    ∃ before after, Path config body p first before ∧ CallAt config before origin after ∧
      Path config body p after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases step_origin step known with old | actual
    · obtain ⟨before, after, preceding, calling, following⟩ := ih old
      exact ⟨before, after, preceding, calling, .snoc following step⟩
    · exact ⟨_, _, path, actual, .nil _⟩

/-- 元成立→同じ実invoke→同じ有効callTool→現在slotを一緒に結ぶ。
callAtの後経路も保持し、独立な等値到達先の貼り合わせにしない。 -/
theorem issued_call (start : Formation.Start p c first.formation) (path : Path config body p first s)
    (empty : first.pending = none) (known : s.pending.map Pending.origin = some origin) :
    ∃ before after, Path config body p first before ∧ CallAt config before origin after ∧
      Path config body p after s ∧
      ∃ issuing, Formation.Path (Formation.moduleInterface policy rules p) first.formation issuing ∧
        Usage.IssueAt p issuing origin.invocation := by
  obtain ⟨before, after, preceding, ⟨w, same, endpoint⟩, following⟩ := call_origin path empty known
  obtain ⟨issuing, earlier, issued⟩ := Usage.issuing_origin start (path_projection preceding) w.known
  refine ⟨before, after, preceding, ⟨w, same, endpoint⟩, following, issuing, earlier, ?_⟩
  simpa only [← same, Calling.origin] using issued

/-- 引渡しは同じslotへの環境受領段であり、操作成功ではない。 -/
theorem handoff_environment (origin : Origin) :
    Environment body (slot origin .requested) (slot origin .handed) := .accept _

/-- 結果生成は固定Tool mockの実段。引数や宛先を後から選び直せない。 -/
theorem produce_environment (computed : body origin.request.call = some value) :
    Environment body (slot origin .handed) (slot origin (.produced value)) := .produce _ _ computed

/-- 受領可能な結果は元slot/値に一致する。Packetの型に由来を仮定しただけではない。 -/
theorem receive_requires (step : Step config body p s (.receive packet) t) :
    ∃ origin, s.pending = some ⟨origin, .produced packet.value⟩ ∧ packet.source = origin.request := by
  cases step with
  | receive origin packet known source => exact ⟨origin, known, source⟩

/-- Agent返却は実toolResult段であり、元Invocationを保持して既存列へ返す。 -/
theorem returning_agent (step : Step config body p s (.returning packet) t) :
    ToolProtocol.Returning (agent s) (agent t) packet.value ∧
    ∃ origin, s.pending = some ⟨origin, .received packet.value⟩ ∧
      s.formation.module.runtime.current = some origin.invocation ∧ packet.source = origin.request := by
  cases step with
  | returning origin value known current next valid => exact ⟨⟨rfl, valid⟩, origin, known, current, rfl⟩

/-- raw結果は管理中の元call対応を迂回できない。旧Runtimeの可能性自体は否定しない。 -/
theorem raw_result_not_safe (managed : Managed s)
    (valid : AgentSession.step s.formation.module.runtime.session (.toolResult value) = some next.module.runtime.session) :
    ¬ Safe config s next := fun safe => safe.2 value valid managed

/-- 提供済みの実callラベルも通常入口では消せない。 -/
theorem raw_call_not_safe (w : Calling config s) : ¬ Safe config s (called s w).formation := by
  intro safe
  have absent := safe.1 w.raw w.valid
  rw [w.meaning] at absent
  contradiction

/-- 外部結果の生成前後を含め、各段の実発生を同じ経路へ戻すための条件。
同じ要求/値の存在だけではなく、直前段と実後状態を固定する。 -/
def At (config : Configuration) (body : Call → Option Nat) (s : State policy rules)
    (origin : Origin) (stage : Tool.Stage) (t : State policy rules) : Prop :=
  match stage with
  | .requested => CallAt config s origin t
  | .handed => s.pending = some ⟨origin, .requested⟩ ∧ t = advance s origin .handed
  | .produced value => s.pending = some ⟨origin, .handed⟩ ∧
      body origin.request.call = some value ∧ t = advance s origin (.produced value)
  | .received value => s.pending = some ⟨origin, .produced value⟩ ∧ t = advance s origin (.received value)

/-- 一段のslotは以前から保持したものか、その段が実際に作ったものである。 -/
theorem step_stage (step : Step config body p s event t)
    (known : t.pending = some ⟨origin, stage⟩) :
    s.pending = some ⟨origin, stage⟩ ∨ At config body s origin stage t := by
  cases step with
  | provide | ordinary => exact Or.inl known
  | call w =>
    cases Option.some.inj known
    exact Or.inr ⟨w, rfl, rfl⟩
  | handoff actual old =>
    cases Option.some.inj known
    exact Or.inr ⟨old, rfl⟩
  | produce actual value old computed =>
    cases Option.some.inj known
    exact Or.inr ⟨old, computed, rfl⟩
  | receive actual packet old source =>
    cases Option.some.inj known
    exact Or.inr ⟨old, rfl⟩
  | returning => simp [returned] at known

/-- 引渡し/生成/受領を同じ元slotの経路上の発生へ遡る一般形。
received→produced→handed→requestedへ繰り返せば、実送出と実callまで順に戻る。 -/
theorem stage_source (path : Path config body p first s) (empty : first.pending = none)
    (known : s.pending = some ⟨origin, stage⟩) :
    ∃ before after, Path config body p first before ∧ At config body before origin stage after ∧
      Path config body p after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases step_stage step known with old | actual
    · obtain ⟨before, after, preceding, actual, following⟩ := ih old
      exact ⟨before, after, preceding, actual, .snoc following step⟩
    · exact ⟨_, _, path, actual, .nil _⟩

/-- 返却する結果を、同じ経路中の実call→引渡し→環境生成→受領へ順に戻す。
固定mockから得た値までであり、Worker/Thread実操作成功との対応は後段の責任。 -/
theorem returning_source (path : Path config body p first s) (empty : first.pending = none)
    (step : Step config body p s (.returning packet) t) :
    ∃ origin a b c d e f g h, packet.source = origin.request ∧
      s.formation.module.runtime.current = some origin.invocation ∧
      Path config body p first a ∧ CallAt config a origin b ∧ Path config body p b c ∧
      At config body c origin .handed d ∧ Path config body p d e ∧
      At config body e origin (.produced packet.value) f ∧ Path config body p f g ∧
      At config body g origin (.received packet.value) h ∧ Path config body p h s := by
  obtain ⟨_, origin, received, current, source⟩ := returning_agent step
  obtain ⟨g, h, toG, reception, fromH⟩ := stage_source path empty received
  obtain ⟨e, f, toE, production, fromF⟩ := stage_source toG empty reception.1
  obtain ⟨c, d, toC, sending, fromD⟩ := stage_source toE empty production.1
  obtain ⟨a, b, toA, calling, fromB⟩ := stage_source toC empty sending.1
  exact ⟨origin, a, b, c, d, e, f, g, h, source, current, toA, calling, fromB,
    sending, fromD, production, fromF, reception, fromH⟩

/-- 旧slotの要求と違う環境結果を、同値payloadでも受領段にできない。 -/
theorem wrong_source (known : s.pending = some ⟨origin, .produced value⟩)
    (different : packet.source ≠ origin.request) : ¬ Step config body p s (.receive packet) t := by
  intro step
  obtain ⟨actual, old, source⟩ := receive_requires step
  have same : actual = origin := congrArg Pending.origin (Option.some.inj (old.symm.trans known))
  exact different (source.trans (congrArg Origin.request same))

/-- 同じ要求でも、環境が生成したslotの値を別の値へ変えて受領できない。 -/
theorem wrong_value (known : s.pending = some ⟨origin, .produced value⟩)
    (different : packet.value ≠ value) : ¬ Step config body p s (.receive packet) t := by
  intro step
  obtain ⟨actual, old, _⟩ := receive_requires step
  have stages := congrArg Pending.stage (Option.some.inj (old.symm.trans known))
  exact different (Tool.Stage.produced.inj stages)

/-- 元終端後はTool値が受領済みでも旧Agentへ返せない。終了/取消/配送政策は導かない。 -/
theorem ended_not_returning (quiet : s.formation.module.runtime.current = none) :
    ¬ Step config body p s (.returning packet) t := by
  intro step
  obtain ⟨_, origin, _, current, _⟩ := returning_agent step
  rw [quiet] at current
  contradiction

/-- 旧終端へ進める通常入口は残す。idle後状態をTool返却と取り違えない。 -/
theorem safe_idle (idle : next.module.runtime.session.phase = .idle) : Safe config s next := by
  constructor <;> intro value valid
  all_goals
    cases phase : s.formation.module.runtime.session.phase <;> simp [AgentSession.step, phase] at valid
    have same := congrArg AgentSession.State.phase valid
    simp [idle] at same

/-- 制御/提示等のphase非変更段は管理中も禁止しない。元の段の前提は別途必要。 -/
theorem safe_same_phase (same : next.module.runtime.session.phase = s.formation.module.runtime.session.phase) :
    Safe config s next := by
  constructor <;> intro value valid
  all_goals
    cases phase : s.formation.module.runtime.session.phase <;> simp [AgentSession.step, phase] at valid
    have stages := congrArg AgentSession.State.phase valid
    rw [same, phase] at stages
    cases stages

/-- 解釈不能な有効raw呼出しは旧段のまま残せる。応答/成功/架空エラーへ変換しない。 -/
theorem safe_unhandled (valid : AgentSession.step s.formation.module.runtime.session (.callTool raw) =
    some next.module.runtime.session) (unsupported : interpret config s.agentTools raw = none) : Safe config s next := by
  cases phase : s.formation.module.runtime.session.phase <;> simp [AgentSession.step, phase] at valid
  constructor
  · intro other actual
    simp [AgentSession.step, phase] at actual
    have same : raw = other := by
      simpa using congrArg AgentSession.State.messages (valid.trans actual.symm)
    simpa only [← same] using unsupported
  · intro value impossible
    simp [AgentSession.step, phase] at impossible

/-- 提供段はHarnessのdecoderだけでなく、同じAgentのTool設定を実際に更新する。 -/
theorem provide_agent (step : Step config body p s (.provide tools) t) :
    agent t = ToolProtocol.provide (agent s) tools := by
  cases step
  rfl

/-- Toolのない旧prefixを進める条件。新しい提供設定だけから旧利用条件は導かない。 -/
theorem safe_no_pending (empty : s.pending = none)
    (notTool : ∀ input, next.module.runtime.session.phase ≠ .toolPending input) : Safe config s next := by
  constructor
  · intro raw valid
    cases phase : s.formation.module.runtime.session.phase <;> simp [AgentSession.step, phase] at valid
    exact False.elim (notTool _ (congrArg AgentSession.State.phase valid).symm)
  · intro value valid managed
    obtain ⟨pending, known, _⟩ := managed
    rw [empty] at known
    contradiction

end

namespace Example
/-- 例専用の固定Tool構成。40のみ提供済みtool 3、43は未提供tool 9、他は未対応。 -/
def config : Configuration := ⟨[3], fun raw =>
  if raw = 40 then some ⟨3, [7]⟩ else if raw = 43 then some ⟨9, [7]⟩ else none⟩
/-- 引数を使う部分Tool mock。実Worker/Threadの成功を意味する値ではない。 -/
def body (call : Call) : Option Nat := if call.tool = 3 then some (call.arguments.sum + 4) else none
/-- 元成立と同じ資源/既存契約。 -/
abbrev provision := Formation.Example.provision
/-- 例の同じModule状態。 -/
abbrev Local := State RuntimeExample.policy RuntimeExample.rules
/-- 提供前の成立点。 -/
def first : Local := initial Formation.Example.first
/-- 固定一覧をAgentへ提供済み、まだTool呼出しなしのprefix。 -/
def configured (base : Formation.State RuntimeExample.policy RuntimeExample.rules) (position : Nat) : Local :=
  ⟨base, some config.offered, none, none, position⟩
/-- 同じ実Invocationが実行中で、Tool提供済みの点。 -/
def running : Local := configured (Formation.Example.wrap RuntimeExample.running) 7

/-- 元成立→提供→確認→受付→実発行→保存→開始を一続きにする。 -/
theorem to_running : Path config body provision first running := by
  have given : Path config body provision first (configured Formation.Example.first 1) :=
    .snoc (.nil _) (.provide first rfl)
  have checked : Path config body provision first (configured Formation.Example.checked 2) :=
    .snoc given (.ordinary (.inspect _ provision.resources.selection true)
      (safe_no_pending rfl (by intro input impossible; cases impossible)))
  have accepted : Path config body provision first (configured (Formation.Example.wrap RuntimeExample.accepted) 3) :=
    .snoc checked (.ordinary (.ordinary
      (.internal RuntimeExample.start AgentModule.Example.accepted { accepted := some Queue.Example.m1 }
        (.queue _ AgentModule.Example.accept_core (by simp) (by intro call; simp)) rfl rfl rfl rfl) rfl)
      (safe_no_pending rfl (by intro input impossible; cases impossible)))
  have prepared : Path config body provision first (configured (Formation.Example.wrap RuntimeExample.prepared) 4) :=
    .snoc accepted (.ordinary (.ordinary (.prepare RuntimeExample.accepted 0 [Queue.Example.m1] RuntimeExample.ready rfl) rfl)
      (safe_no_pending rfl (by intro input impossible; cases impossible)))
  have issued : Path config body provision first (configured (Formation.Example.wrap RuntimeExample.issued) 5) :=
    .snoc prepared (.ordinary (.invoke _ provision.resources rfl ⟨[], rfl⟩
      0 Queue.Example.firstCall RuntimeExample.found RuntimeExample.fresh RuntimeExample.pending
      RuntimeExample.encode Formation.Example.supply rfl)
      (safe_no_pending rfl (by intro input impossible; cases impossible)))
  have saved : Path config body provision first (configured (Formation.Example.wrap RuntimeExample.saved) 6) :=
    .snoc issued (.ordinary (.ordinary (.progress RuntimeExample.issued RuntimeExample.invocation rfl
      .saveInput RuntimeExample.savedSession rfl (by intro promise final impossible; cases impossible)
      (by intro input impossible; cases impossible)) rfl)
      (safe_no_pending rfl (by intro input impossible; cases impossible)))
  exact .snoc saved (.ordinary (.ordinary (.progress RuntimeExample.saved RuntimeExample.invocation rfl
    (.start [.message 10]) RuntimeExample.runningSession (by decide)
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)) rfl)
    (safe_no_pending rfl (by intro input impossible; cases impossible)))

/-- 実行中Agentがraw40でtool3/引数7を要求する実段の引数。 -/
def calling : Calling config running where
  invocation := RuntimeExample.invocation
  known := rfl
  raw := 40
  call := ⟨3, [7]⟩
  meaning := by decide
  next := ⟨⟨0, 0⟩, [10, 40], [], .toolPending 10, [.message 10, .message 40]⟩
  valid := rfl
/-- 境界要求を出した後。 -/
def requested := called running calling
/-- 同じ要求を環境へ引き渡した後。 -/
def handed := advance requested calling.origin .handed
/-- 同じslotで環境結果を生成した後。 -/
def ready := advance handed calling.origin (.produced 11)
/-- 実生成された同じslotを源とする環境payload。 -/
def packet : Packet := ⟨calling.origin.request, 11⟩
/-- 受領後。まだAgentへ返していない。 -/
def received := advance ready calling.origin (.received 11)
/-- 同AgentへTool結果を返す後状態。最終応答の状態ではない。 -/
def afterResult := returned received calling.origin 11 rfl
  ⟨⟨0, 0⟩, [10, 40, 11], [], .running 10, [.message 10, .message 40, .message 11]⟩
/-- 元成立から実call・境界・環境の同じ結果の受領までの経路。 -/
theorem to_received : Path config body provision first received :=
  .snoc (.snoc (.snoc (.snoc to_running (.call running calling))
    (.handoff requested calling.origin rfl)) (.produce handed calling.origin 11 rfl rfl))
    (.receive ready calling.origin packet rfl rfl)
/-- 元の同じAgentへの実toolResult段。 -/
theorem return_step : Step config body provision received (.returning packet) afterResult :=
  .returning received calling.origin 11 rfl rfl _ rfl
/-- 提供から一往復まで一つの経路で、元成立/資源対応も保持する非空例。 -/
theorem round_trip : Path config body provision first afterResult ∧ Formation.Bound afterResult.formation ∧
    afterResult.formation.module.runtime.session.messages = [10, 40, 11] ∧
    afterResult.formation.module.runtime.current = some RuntimeExample.invocation :=
  ⟨.snoc to_received return_step, bound Formation.Example.start (.snoc to_received return_step), rfl, rfl⟩
/-- 結果源は同じ経路上のcall/引渡し/環境生成/受領まで遡れる。 -/
theorem causal_source : ∃ origin a b, packet.source = origin.request ∧
    Path config body provision first a ∧ CallAt config a origin b := by
  obtain ⟨origin, a, b, _, _, _, _, _, _, source, _, preceding, calling, _⟩ :=
    returning_source to_received (by rfl) return_step
  exact ⟨origin, a, b, source, preceding, calling⟩
/-- Tool結果返却はprompt終端・最終応答・会話提示ではない。値11の一致でも混同しない。 -/
theorem not_final : afterResult.formation.module.runtime.session.phase = .running 10 ∧
    afterResult.formation.module.runtime.receipts 0 = none ∧ afterResult.formation.module.outputs = [] := ⟨rfl, rfl, rfl⟩
/-- 通常出力は要求でなく、未提供/未対応/まだ提供前のrawも要求へ解釈しない。 -/
theorem unsupported : Tool.Event.ordinary (some (.agent 40)) ≠ .request calling.origin.request ∧
    interpret config (some config.offered) 43 = none ∧ interpret config (some config.offered) 42 = none ∧
    interpret config none 40 = none := ⟨by decide, by decide, by decide, by decide⟩
/-- 通常assistant生成は実段を進めてもTool要求にならない。 -/
theorem ordinary_output : ∃ target, Step config body provision running (.ordinary none) target ∧
    target.pending = none ∧ target.agentAction = none ∧ target.formation.module.runtime.generated = [40] := by
  let session : AgentSession.State := ⟨⟨0, 0⟩, [10, 40], [], .running 10, [.message 10, .message 40]⟩
  let runtime := Runtime.progress running.formation.module.runtime RuntimeExample.invocation rfl (.assistant 40) session
  let next := { running.formation with module := { running.formation.module with runtime := runtime } }
  exact ⟨ordinary running next, .ordinary (.ordinary (.progress _ _ rfl (.assistant 40) session rfl
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)) rfl)
    (safe_same_phase rfl), rfl, rfl, rfl⟩
/-- 未提供toolの実raw呼出しはtoolPendingのまま。普通応答や成功へ捏造しない。 -/
theorem unprovided_raw : ∃ target, Step config body provision running (.ordinary none) target ∧
    target.pending = none ∧ target.formation.module.runtime.session.phase = .toolPending 10 ∧
    target.formation.module.outputs = [] := by
  let session : AgentSession.State := ⟨⟨0, 0⟩, [10, 43], [], .toolPending 10, [.message 10, .message 43]⟩
  let runtime := Runtime.progress running.formation.module.runtime RuntimeExample.invocation rfl (.callTool 43) session
  let next := { running.formation with module := { running.formation.module with runtime := runtime } }
  exact ⟨ordinary running next, .ordinary (.ordinary (.progress _ _ rfl (.callTool 43) session rfl
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible)) rfl)
    (safe_unhandled (raw := 43) rfl (by decide)), rfl, rfl, rfl⟩
/-- 同値反復も別呼出しとして実行できる。 -/
def again : Calling config afterResult where
  invocation := RuntimeExample.invocation
  known := rfl
  raw := 40
  call := ⟨3, [7]⟩
  meaning := by decide
  next := ⟨⟨0, 0⟩, [10, 40, 11, 40], [], .toolPending 10,
    [.message 10, .message 40, .message 11, .message 40]⟩
  valid := rfl
/-- 第二呼出しの同値結果が環境で生成済みの状態。 -/
def readyAgain := advance (advance (called afterResult again) again.origin .handed) again.origin (.produced 11)
/-- 同raw/同要求/同payloadでも発行位置が違い、古い結果を流用できない。 -/
theorem repeated : again.raw = calling.raw ∧ again.call = calling.call ∧
    again.origin.request.route.position ≠ calling.origin.request.route.position ∧
    Path config body provision first readyAgain ∧
    ∀ target, ¬ Step config body provision readyAgain (.receive packet) target := by
  refine ⟨rfl, rfl, by decide, ?_, ?_⟩
  · exact .snoc (.snoc (.snoc round_trip.1 (.call afterResult again))
      (.handoff _ again.origin rfl)) (.produce _ again.origin 11 rfl rfl)
  · intro target
    exact wrong_source rfl (by decide)
/-- 第二呼出しも、その新しい受取経路なら同値結果を受領して同Agentへ返せる。 -/
theorem repeated_return : ∃ target, Path config body provision first target ∧
    target.formation.module.runtime.session.messages = [10, 40, 11, 40, 11] ∧ target.pending = none := by
  let packet : Packet := ⟨again.origin.request, 11⟩
  let received := advance readyAgain again.origin (.received 11)
  let session : AgentSession.State := ⟨⟨0, 0⟩, [10, 40, 11, 40, 11], [], .running 10,
    [.message 10, .message 40, .message 11, .message 40, .message 11]⟩
  exact ⟨returned received again.origin 11 rfl session,
    .snoc (.snoc repeated.2.2.2.1 (.receive readyAgain again.origin packet rfl rfl))
      (.returning received again.origin 11 rfl rfl session rfl), rfl, rfl⟩
/-- 別Invocationの同値結果も元呼出しの結果へ流用しない。 -/
theorem foreign_prompt (target : Local) :
    ¬ Step config body provision ready (.receive { packet with source :=
      { packet.source with route := { packet.source.route with prompt := 1 } } }) target :=
  wrong_source rfl (by decide)
/-- 管理中はraw toolResultの旧可能性を通常入口へ渡せない。 -/
theorem guarded : ¬ Safe config received afterResult.formation :=
  raw_result_not_safe ⟨_, rfl, rfl⟩ (by rfl)

end Example
end OperatorAgent.AgentModule.Tools
