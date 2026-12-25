import OperatorAgent.AgentModule.ToolConnection

/-! # 固定Tool接続の有限経路と過去由来

実際に返却された場合だけを扱い、必達・終結や具体Tool資源の充足は主張しない。
-/
namespace OperatorAgent.AgentModule.ToolConnection.Properties
open OperatorAgent.AgentModule OperatorAgent.Tool OperatorAgent.Harness
open External.Runtime External.Runtime.ToolProtocol

section
variable {I : Type} [DecidableEq I] {spec : I → Specification} {environment : Resource}
  {policy : Queue.Policy} {rules : Interpretation} {b : Setting I spec environment} {p : Formation.Provision}

/-- 共通四規則そのものをつなぐ有限経路。追加の状態や相関台帳ではない。 -/
inductive Path (b : Setting I spec environment) (p : Formation.Provision) :
    State b policy rules → State b policy rules → Prop where
  | nil (s) : Path b p s s
  | snoc {first s t event} : Path b p first s → Step b p s event t → Path b p first t

/-- 同じ経路に実際に含まれた一段を連結する。 -/
theorem Path.append {first s t : State b policy rules} (left : Path b p first s) (right : Path b p s t) :
    Path b p first t := by
  induction right with
  | nil => exact left
  | snoc _ step ih => exact .snoc ih step

/-- 同じ接続経路を既存Formationの実経路へ射影する。 -/
theorem formation_path {first s : State b policy rules} (path : Path b p first s) :
    Formation.Path (Formation.moduleInterface policy rules p) first.module.formation s.module.formation := by
  induction path with
  | nil => exact .nil _
  | snoc path step ih =>
    rcases formation_projection step with ⟨output, run⟩ | same
    · exact ih.append (.cons run (.nil _))
    · simpa only [same] using ih

/-- 開始条件はcallerの未処理slotと対象instanceの未処理viewだけ。 -/
def Initial (s : State b policy rules) (i : I) : Prop :=
  s.module.pending = none ∧ ((b.tool i).view (s.tools i)).current = none

/-- 一段で元Originが新設されるのは実callだけ。 -/
theorem origin_step {s t : State b policy rules} {event : Event I} {origin : Tools.Origin}
    (step : Step b p s event t) (known : t.module.pending.map Tools.Pending.origin = some origin) :
    s.module.pending.map Tools.Pending.origin = some origin ∨ Tools.CallAt b.config s.module origin t.module := by
  rcases module_projection step with ⟨label, run⟩ | same
  · exact ToolPort.origin_step run known
  · exact Or.inl (by simpa [same] using known)

/-- callerの発行位置は実callを含む全共通段で単調に進む。 -/
theorem position_step {s t : State b policy rules} {event : Event I} (step : Step b p s event t) :
    s.module.position ≤ t.module.position := by
  rcases module_projection step with ⟨label, run⟩ | same
  · have advance := (ToolPort.satisfies run).1
    change t.module.position = s.module.position + 1 at advance
    omega
  · simp [same]

/-- 現slotの要求位置が現在位置より前であることは全段で保たれる。 -/
theorem route_step {s t : State b policy rules} {event : Event I} (step : Step b p s event t)
    (valid : ∀ origin, s.module.pending.map Tools.Pending.origin = some origin → origin.request.route.position < s.module.position)
    {origin : Tools.Origin} (known : t.module.pending.map Tools.Pending.origin = some origin) :
    origin.request.route.position < t.module.position := by
  rcases module_projection step with ⟨label, run⟩ | same
  · exact ToolPort.route_step run valid known
  · simpa [same] using valid origin (by simpa [same] using known)

/-- 初期空slotから生じた任意の現slotは、同じ実callの位置を保つ。 -/
theorem route_path {first s : State b policy rules} (path : Path b p first s)
    (empty : first.module.pending = none) :
    ∀ origin, s.module.pending.map Tools.Pending.origin = some origin → origin.request.route.position < s.module.position := by
  induction path with
  | nil => intro origin known; simp [empty] at known
  | snoc path step ih => exact fun origin known => route_step step ih known

/-- 実要求は以前からあったか、同じ一段の実callで新設された。 -/
theorem requested_step {s t : State b policy rules} {event : Event I} {origin : Tools.Origin}
    (step : Step b p s event t) (known : t.module.pending = some ⟨origin, .requested⟩) :
    s.module.pending = some ⟨origin, .requested⟩ ∨ Tools.CallAt b.config s.module origin t.module := by
  rcases module_projection step with ⟨label, run⟩ | same
  · exact ToolPort.requested_step run known
  · exact Or.inl (by simpa [same] using known)

/-- 結果生成済みslotの新設は同じinstanceからの実提供に限る。 -/
theorem produced_step {s t : State b policy rules} {event : Event I} {origin : Tools.Origin} {value : Nat}
    (step : Step b p s event t) (known : t.module.pending = some ⟨origin, .produced value⟩) :
    s.module.pending = some ⟨origin, .produced value⟩ ∨
      ∃ i operation started evidence result nextPrivate,
        event = .provide i ⟨origin.request, value⟩ ∧ b.resolve origin.request.call.tool = some i ∧
        b.interpret i origin.request = some operation ∧ s.module.pending = some ⟨origin, .handed⟩ ∧
        (b.tool i).offer (s.tools i) origin.request operation started evidence result nextPrivate ∧
        (spec i).encode result = value := by
  cases step with
  | module label next run noHandoff => exact Or.inl (ToolPort.produced_old run known)
  | receive i actual operation nextModule nextPrivate resolved parsed handed accepted =>
    exact Or.inl (ToolPort.produced_old handed.1 known)
  | progress | resource => exact Or.inl known
  | provide i actual operation started evidence result nextPrivate resolved parsed old offered =>
    have same : actual = origin ∧ (spec i).encode result = value := by
      have eq := Option.some.inj known
      cases eq
      exact ⟨rfl, rfl⟩
    obtain ⟨rfl, rfl⟩ := same
    exact Or.inr ⟨i, operation, started, evidence, result, nextPrivate, rfl, resolved, parsed, old, offered, rfl⟩

/-- 同一Toolの実受領一段。要求・解決先・操作・元handoffを同じ辺で保持する。 -/
def ReceivedAt (s t : State b policy rules) (i : I) (origin : Tools.Origin) (operation : (spec i).Operation) : Prop :=
  ∃ nextModule nextPrivate,
    b.resolve origin.request.call.tool = some i ∧ b.interpret i origin.request = some operation ∧
    ToolPort.Handoff b.config p s.module origin nextModule ∧
    (b.tool i).receive (s.tools i) origin.request operation nextPrivate ∧
    t.module = nextModule ∧ t.tools = replace s.tools i nextPrivate ∧ t.resource = s.resource

/-- 一段のTool現在要求は以前からあるか、その同instanceの実受領で生じる。 -/
theorem current_step {s t : State b policy rules} {event : Event I} {i : I}
    {request : Request} {operation : (spec i).Operation} (step : Step b p s event t)
    (known : ((b.tool i).view (t.tools i)).current = some (request, operation)) :
    ((b.tool i).view (s.tools i)).current = some (request, operation) ∨
    ∃ origin, origin.request = request ∧ ReceivedAt (p := p) s t i origin operation := by
  cases step with
  | module label next run noHandoff => exact Or.inl known
  | resource => exact Or.inl known
  | receive chosen origin op nextModule nextPrivate resolved parsed handed accepted =>
    by_cases same : i = chosen
    · subst i
      have facts := (b.tool chosen).receive_sound accepted ((b.projection chosen).state s.resource)
      have found : ((b.tool chosen).view nextPrivate).current = some (request, operation) := by
        simpa only [replace_same] using known
      have equal := Option.some.inj (facts.2.1.symm.trans found)
      cases equal
      exact Or.inr ⟨origin, rfl, nextModule, nextPrivate, resolved, parsed, handed, accepted, rfl, rfl, rfl⟩
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl (by simpa only [retained] using known)
  | progress chosen nextResource move label nextPrivate run =>
    by_cases same : i = chosen
    · subst i
      have found : ((b.tool chosen).view nextPrivate).current = some (request, operation) := by
        simpa only [replace_same] using known
      have facts := (b.tool chosen).progress_sound run
      have interior := (b.tool chosen).progress_interior run
      cases label with
      | receive | provide => cases interior
      | quiet => exact Or.inl (by rw [facts] at found; exact found)
      | establish | ground => exact Or.inl (by rw [facts.2.2.1] at found; exact found)
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl (by simpa only [retained] using known)
  | provide chosen origin op started evidence result nextPrivate resolved parsed pending offered =>
    by_cases same : i = chosen
    · subst i
      have found : ((b.tool chosen).view nextPrivate).current = some (request, operation) := by
        simpa only [replace_same] using known
      have facts := (b.tool chosen).offer_sound offered ((b.projection chosen).state s.resource)
      rw [facts.2.2.2.2.1] at found
      cases found
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl (by simpa only [retained] using known)

/-- 初期未処理から生じた現在要求は、同じ経路の実受領まで遡る。 -/
theorem current_source {first s : State b policy rules} {i : I}
    {request : Request} {operation : (spec i).Operation} (path : Path b p first s)
    (empty : ((b.tool i).view (first.tools i)).current = none)
    (known : ((b.tool i).view (s.tools i)).current = some (request, operation)) :
    ∃ before after origin, Path b p first before ∧ origin.request = request ∧
      ReceivedAt (p := p) before after i origin operation ∧ Path b p after s := by
  induction path with
  | nil => rw [empty] at known; cases known
  | snoc path step ih =>
    rcases current_step step known with old | ⟨origin, source, received⟩
    · obtain ⟨before, after, origin, preceding, source, received, following⟩ := ih old
      exact ⟨before, after, origin, preceding, source, received, .snoc following step⟩
    · exact ⟨_, _, origin, path, source, received, .nil _⟩

/-- 操作成立の実共通一段。同じ環境Moveとその固定射影を保持する。 -/
def EstablishedAt (s t : State b policy rules) (i : I) (request : Request)
    (operation : (spec i).Operation) (started : (spec i).Started) : Prop :=
  ∃ nextResource, ∃ move : Move environment s.resource nextResource, ∃ nextPrivate evidence,
    (b.tool i).progress (s.tools i) ((b.projection i).move move) (.establish request operation started evidence) nextPrivate ∧
    t.module = s.module ∧ t.resource = nextResource ∧ t.tools = replace s.tools i nextPrivate

/-- 成立の新設は同instanceの実progressだけが行う。 -/
theorem started_step {s t : State b policy rules} {event : Event I} {i : I}
    {request : Request} {operation : (spec i).Operation} {started : (spec i).Started}
    (step : Step b p s event t)
    (current : ((b.tool i).view (t.tools i)).current = some (request, operation))
    (known : ((b.tool i).view (t.tools i)).started = some started) :
    (((b.tool i).view (s.tools i)).current = some (request, operation) ∧
      ((b.tool i).view (s.tools i)).started = some started) ∨ EstablishedAt s t i request operation started := by
  cases step with
  | module | resource => exact Or.inl ⟨current, known⟩
  | receive chosen origin op nextModule nextPrivate resolved parsed handed accepted =>
    by_cases same : i = chosen
    · subst i
      have facts := (b.tool chosen).receive_sound accepted ((b.projection chosen).state s.resource)
      have found : ((b.tool chosen).view nextPrivate).started = some started := by simpa only [replace_same] using known
      rw [facts.2.2.1] at found; cases found
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl ⟨by simpa only [retained] using current, by simpa only [retained] using known⟩
  | progress chosen nextResource move label nextPrivate run =>
    by_cases same : i = chosen
    · subst i
      have current' : ((b.tool chosen).view nextPrivate).current = some (request, operation) := by simpa only [replace_same] using current
      have known' : ((b.tool chosen).view nextPrivate).started = some started := by simpa only [replace_same] using known
      have facts := (b.tool chosen).progress_sound run
      have interior := (b.tool chosen).progress_interior run
      cases label with
      | receive | provide => cases interior
      | quiet => rw [facts] at current' known'; exact Or.inl ⟨current', known'⟩
      | ground =>
        rw [facts.2.2.1] at current'
        rw [facts.2.2.2.1] at known'
        exact Or.inl ⟨current', known'⟩
      | establish req op actual evidence =>
        have cur : ((b.tool chosen).view (s.tools chosen)).current = some (request, operation) := by
          rw [facts.2.2.1] at current'; exact current'
        have sameReq : (req, op) = (request, operation) := Option.some.inj (facts.1.symm.trans cur)
        have sameStart : actual = started := Option.some.inj (facts.2.2.2.1.symm.trans known')
        cases sameReq; subst actual
        exact Or.inr ⟨nextResource, move, nextPrivate, evidence, run, rfl, rfl, rfl⟩
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl ⟨by simpa only [retained] using current, by simpa only [retained] using known⟩
  | provide chosen origin op a e result nextPrivate resolved parsed pending offered =>
    by_cases same : i = chosen
    · subst i
      have facts := (b.tool chosen).offer_sound offered ((b.projection chosen).state s.resource)
      have found : ((b.tool chosen).view nextPrivate).started = some started := by simpa only [replace_same] using known
      rw [facts.2.2.2.2.2.1] at found; cases found
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl ⟨by simpa only [retained] using current, by simpa only [retained] using known⟩

/-- 受付後に未成立なら、現在の成立は同じ経路の実成立段に由来する。 -/
theorem started_source {first s : State b policy rules} {i : I} {request : Request}
    {operation : (spec i).Operation} {started : (spec i).Started} (path : Path b p first s)
    (empty : ((b.tool i).view (first.tools i)).started = none)
    (current : ((b.tool i).view (s.tools i)).current = some (request, operation))
    (known : ((b.tool i).view (s.tools i)).started = some started) :
    ∃ before after, Path b p first before ∧ EstablishedAt before after i request operation started ∧ Path b p after s := by
  induction path with
  | nil => rw [empty] at known; cases known
  | snoc path step ih =>
    rcases started_step step current known with ⟨oldCurrent, oldStarted⟩ | established
    · obtain ⟨before, after, preceding, actual, following⟩ := ih oldCurrent oldStarted
      exact ⟨before, after, preceding, actual, .snoc following step⟩
    · exact ⟨_, _, path, established, .nil _⟩

/-- 根拠を生じさせた同じ資源Moveと共通一段。成立と同時の場合も許す。 -/
def GroundedAt (s t : State b policy rules) (i : I) (request : Request)
    (operation : (spec i).Operation) (started : (spec i).Started) (evidence : (spec i).Evidence) : Prop :=
  ∃ nextResource, ∃ move : Move environment s.resource nextResource, ∃ nextPrivate,
    ((b.tool i).progress (s.tools i) ((b.projection i).move move) (.ground request operation started evidence) nextPrivate ∨
      (b.tool i).progress (s.tools i) ((b.projection i).move move) (.establish request operation started (some evidence)) nextPrivate) ∧
    t.module = s.module ∧ t.resource = nextResource ∧ t.tools = replace s.tools i nextPrivate

/-- 根拠の新設は同instanceの成立または根拠取得の実progressに限る。 -/
theorem evidence_step {s t : State b policy rules} {event : Event I} {i : I}
    {request : Request} {operation : (spec i).Operation} {started : (spec i).Started} {evidence : (spec i).Evidence}
    (step : Step b p s event t)
    (current : ((b.tool i).view (t.tools i)).current = some (request, operation))
    (begun : ((b.tool i).view (t.tools i)).started = some started)
    (known : ((b.tool i).view (t.tools i)).evidence = some evidence) :
    (((b.tool i).view (s.tools i)).current = some (request, operation) ∧
      ((b.tool i).view (s.tools i)).started = some started ∧ ((b.tool i).view (s.tools i)).evidence = some evidence) ∨
      GroundedAt s t i request operation started evidence := by
  cases step with
  | module | resource => exact Or.inl ⟨current, begun, known⟩
  | receive chosen origin op nextModule nextPrivate resolved parsed handed accepted =>
    by_cases same : i = chosen
    · subst i
      have facts := (b.tool chosen).receive_sound accepted ((b.projection chosen).state s.resource)
      have found : ((b.tool chosen).view nextPrivate).evidence = some evidence := by simpa only [replace_same] using known
      rw [facts.2.2.2] at found; cases found
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl ⟨by simpa only [retained] using current, by simpa only [retained] using begun, by simpa only [retained] using known⟩
  | progress chosen nextResource move label nextPrivate run =>
    by_cases same : i = chosen
    · subst i
      have cur : ((b.tool chosen).view nextPrivate).current = some (request, operation) := by simpa only [replace_same] using current
      have start : ((b.tool chosen).view nextPrivate).started = some started := by simpa only [replace_same] using begun
      have ev : ((b.tool chosen).view nextPrivate).evidence = some evidence := by simpa only [replace_same] using known
      have facts := (b.tool chosen).progress_sound run
      have interior := (b.tool chosen).progress_interior run
      cases label with
      | receive | provide => cases interior
      | quiet => rw [facts] at cur start ev; exact Or.inl ⟨cur, start, ev⟩
      | establish req op actual maybe =>
        have oldCur : ((b.tool chosen).view (s.tools chosen)).current = some (request, operation) := by
          rw [facts.2.2.1] at cur; exact cur
        have sameReq : (req, op) = (request, operation) := Option.some.inj (facts.1.symm.trans oldCur)
        have sameStart : actual = started := Option.some.inj (facts.2.2.2.1.symm.trans start)
        have sameEv : maybe = some evidence := facts.2.2.2.2.1.symm.trans ev
        cases sameReq; subst actual; subst maybe
        exact Or.inr ⟨nextResource, move, nextPrivate, Or.inr run, rfl, rfl, rfl⟩
      | ground req op actual ground =>
        have oldCur : ((b.tool chosen).view (s.tools chosen)).current = some (request, operation) := by
          rw [facts.2.2.1] at cur; exact cur
        have sameReq : (req, op) = (request, operation) := Option.some.inj (facts.1.symm.trans oldCur)
        have oldStart : ((b.tool chosen).view (s.tools chosen)).started = some started := by
          rw [facts.2.2.2.1] at start; exact start
        have sameStart : actual = started := Option.some.inj (facts.2.1.symm.trans oldStart)
        have sameEv : ground = evidence := Option.some.inj (facts.2.2.2.2.1.symm.trans ev)
        cases sameReq; subst actual; subst ground
        exact Or.inr ⟨nextResource, move, nextPrivate, Or.inl run, rfl, rfl, rfl⟩
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl ⟨by simpa only [retained] using current, by simpa only [retained] using begun, by simpa only [retained] using known⟩
  | provide chosen origin op a e result nextPrivate resolved parsed pending offered =>
    by_cases same : i = chosen
    · subst i
      have facts := (b.tool chosen).offer_sound offered ((b.projection chosen).state s.resource)
      have found : ((b.tool chosen).view nextPrivate).evidence = some evidence := by simpa only [replace_same] using known
      rw [facts.2.2.2.2.2.2] at found; cases found
    · have retained := replace_other s.tools chosen nextPrivate same
      exact Or.inl ⟨by simpa only [retained] using current, by simpa only [retained] using begun, by simpa only [retained] using known⟩

/-- 受付で根拠が空になった後、存在する根拠は実経路の根拠取得に由来する。 -/
theorem evidence_source {first s : State b policy rules} {i : I} {request : Request}
    {operation : (spec i).Operation} {started : (spec i).Started} {evidence : (spec i).Evidence}
    (path : Path b p first s) (empty : ((b.tool i).view (first.tools i)).evidence = none)
    (current : ((b.tool i).view (s.tools i)).current = some (request, operation))
    (begun : ((b.tool i).view (s.tools i)).started = some started)
    (known : ((b.tool i).view (s.tools i)).evidence = some evidence) :
    ∃ before after, Path b p first before ∧ GroundedAt before after i request operation started evidence ∧ Path b p after s := by
  induction path with
  | nil => rw [empty] at known; cases known
  | snoc path step ih =>
    rcases evidence_step step current begun known with ⟨oldCurrent, oldStarted, oldEvidence⟩ | grounded
    · obtain ⟨before, after, preceding, actual, following⟩ := ih oldCurrent oldStarted oldEvidence
      exact ⟨before, after, preceding, actual, .snoc following step⟩
    · exact ⟨_, _, path, grounded, .nil _⟩

/-- 受領済みslotの新設は、元要求と値を持つ実receiveだけである。 -/
theorem received_step {s t : State b policy rules} {event : Event I} {origin : Tools.Origin} {value : Nat}
    (step : Step b p s event t) (known : t.module.pending = some ⟨origin, .received value⟩) :
    s.module.pending = some ⟨origin, .received value⟩ ∨
      (s.module.pending = some ⟨origin, .produced value⟩ ∧ event = .module (.receive ⟨origin.request, value⟩)) := by
  cases step with
  | module label next run noHandoff =>
    rcases ToolPort.received_source run known with old | ⟨produced, packet, equal, source, sameValue⟩
    · exact Or.inl old
    · cases packet with
      | mk actualSource actualValue =>
        dsimp at source sameValue
        subst actualSource; subst actualValue
        exact Or.inr ⟨produced, by rw [equal]⟩
  | receive chosen actual op nextModule nextPrivate resolved parsed handed accepted =>
    rcases ToolPort.received_source handed.1 known with old | ⟨produced, packet, equal, source, sameValue⟩
    · exact Or.inl old
    · cases equal
  | progress | resource => exact Or.inl known
  | provide => simp [Tools.advance] at known

/-- handed slotの新設は同instanceの実handoffと受領を伴う。 -/
theorem handed_step {s t : State b policy rules} {event : Event I} {origin : Tools.Origin}
    (step : Step b p s event t) (known : t.module.pending = some ⟨origin, .handed⟩) :
    s.module.pending = some ⟨origin, .handed⟩ ∨
      ∃ i operation, event = .receive i origin.request ∧ ReceivedAt (p := p) s t i origin operation := by
  cases step with
  | module label next run noHandoff =>
    cases run with
    | handoff actualOrigin old => exact False.elim (noHandoff actualOrigin.request rfl)
    | produce actualOrigin value old impossible => cases impossible
    | provide | ordinary => exact Or.inl known
    | call | receive | returning => simp_all [Tools.called, Tools.advance, Tools.returned]
  | receive chosen actual op nextModule nextPrivate resolved parsed handed accepted =>
    have same : actual = origin := by
      have out := ToolPort.handoff_after handed
      exact congrArg Tools.Pending.origin (Option.some.inj (out.symm.trans known))
    subst actual
    exact Or.inr ⟨chosen, op, rfl, nextModule, nextPrivate, resolved, parsed, handed, accepted, rfl, rfl, rfl⟩
  | progress | resource => exact Or.inl known
  | provide => simp [Tools.advance] at known

/-- 実提供とResultInputを同じ共通段で固定する。 -/
def OfferedAt (s t : State b policy rules) (i : I) (origin : Tools.Origin)
    (operation : (spec i).Operation) (started : (spec i).Started)
    (evidence : (spec i).Evidence) (result : (spec i).Result) : Prop :=
  Step b p s (.provide i ⟨origin.request, (spec i).encode result⟩) t ∧
  b.resolve origin.request.call.tool = some i ∧ b.interpret i origin.request = some operation ∧
  s.module.pending = some ⟨origin, .handed⟩ ∧
  ∃ nextPrivate, (b.tool i).offer (s.tools i) origin.request operation started evidence result nextPrivate

/-- 初期空slotから、実生成済みslotの提供元を同じ経路に遡る。 -/
theorem produced_source {first s : State b policy rules} {origin : Tools.Origin} {value : Nat}
    (path : Path b p first s) (empty : first.module.pending = none)
    (known : s.module.pending = some ⟨origin, .produced value⟩) :
    ∃ before after i operation started evidence result,
      Path b p first before ∧ OfferedAt (p := p) before after i origin operation started evidence result ∧
      (spec i).encode result = value ∧ Path b p after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases produced_step step known with old | ⟨i, op, started, evidence, result, nextPrivate, label, resolved, parsed, pending, offer, valueEq⟩
    · obtain ⟨a, z, i, op, started, evidence, result, preceding, offered, encoded, following⟩ := ih old
      exact ⟨a, z, i, op, started, evidence, result, preceding, offered, encoded, .snoc following step⟩
    · subst value
      exact ⟨_, _, i, op, started, evidence, result, path, ⟨label ▸ step, resolved, parsed, pending, nextPrivate, offer⟩, rfl, .nil _⟩

/-- 初期空slotから、実receiveとそれ以前の同じproduced slotを取り出す。 -/
theorem received_source {first s : State b policy rules} {origin : Tools.Origin} {value : Nat}
    (path : Path b p first s) (empty : first.module.pending = none)
    (known : s.module.pending = some ⟨origin, .received value⟩) :
    ∃ before after, Path b p first before ∧ before.module.pending = some ⟨origin, .produced value⟩ ∧
      Step b p before (.module (.receive ⟨origin.request, value⟩)) after ∧ Path b p after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases received_step step known with old | ⟨produced, label⟩
    · obtain ⟨a, z, preceding, old, actual, following⟩ := ih old
      exact ⟨a, z, preceding, old, actual, .snoc following step⟩
    · exact ⟨_, _, path, produced, label ▸ step, .nil _⟩

/-- 初期空slotから、同じ元slotの実handoffとTool受領を取り出す。 -/
theorem handed_source {first s : State b policy rules} {origin : Tools.Origin}
    (path : Path b p first s) (empty : first.module.pending = none)
    (known : s.module.pending = some ⟨origin, .handed⟩) :
    ∃ before after i operation, Path b p first before ∧
      Step b p before (.receive i origin.request) after ∧ ReceivedAt (p := p) before after i origin operation ∧
      Path b p after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases handed_step step known with old | ⟨i, op, label, received⟩
    · obtain ⟨a, z, i, op, preceding, actual, received, following⟩ := ih old
      exact ⟨a, z, i, op, preceding, actual, received, .snoc following step⟩
    · exact ⟨_, _, i, op, path, label ▸ step, received, .nil _⟩

/-- 新たなrequested slotは同じ実callラベルの一段に限る。 -/
theorem requested_edge {s t : State b policy rules} {event : Event I} {origin : Tools.Origin}
    (step : Step b p s event t) (known : t.module.pending = some ⟨origin, .requested⟩) :
    s.module.pending = some ⟨origin, .requested⟩ ∨
      (event = .module (.request origin.request) ∧ Tools.CallAt b.config s.module origin t.module) := by
  cases step with
  | module label next run noHandoff =>
    cases run with
    | provide | ordinary => exact Or.inl known
    | call w =>
      have same : w.origin = origin := congrArg Tools.Pending.origin (Option.some.inj known)
      subst origin
      exact Or.inr ⟨rfl, w, rfl, rfl⟩
    | handoff | receive | returning => simp_all [Tools.advance, Tools.returned]
    | produce actual value old impossible => cases impossible
  | receive i actual op nextModule nextPrivate resolved parsed handed accepted =>
    have after := ToolPort.handoff_after handed
    rw [after] at known
    cases known
  | progress | resource => exact Or.inl known
  | provide => simp [Tools.advance] at known

/-- 初期空slotから、要求slotの実callを同じ経路に遡る。 -/
theorem requested_source {first s : State b policy rules} {origin : Tools.Origin}
    (path : Path b p first s) (empty : first.module.pending = none)
    (known : s.module.pending = some ⟨origin, .requested⟩) :
    ∃ before after, Path b p first before ∧ Step b p before (.module (.request origin.request)) after ∧
      Tools.CallAt b.config before.module origin after.module ∧ Path b p after s := by
  induction path with
  | nil => simp [empty] at known
  | snoc path step ih =>
    rcases requested_edge step known with old | ⟨label, actual⟩
    · obtain ⟨a, z, preceding, edge, actual, following⟩ := ih old
      exact ⟨a, z, preceding, edge, actual, .snoc following step⟩
    · exact ⟨_, _, path, label ▸ step, actual, .nil _⟩

/-- 実返却から同じ経路のcall・handoff・offer・実receiveまで戻す。 -/
theorem caller_return_source {first s t : State b policy rules} {packet : Packet}
    (path : Path b p first s) (empty : first.module.pending = none)
    (returned : Step b p s (.module (.returning packet)) t) :
    ∃ origin : Tools.Origin, ∃ i : I, ∃ operation : (spec i).Operation,
    ∃ started : (spec i).Started, ∃ evidence : (spec i).Evidence, ∃ result : (spec i).Result,
    ∃ ca cb ha hb oa ob ra rb,
      packet.source = origin.request ∧ packet.value = (spec i).encode result ∧
      s.module.formation.module.runtime.current = some origin.invocation ∧
      ToolProtocol.Returning (Tools.agent s.module) (Tools.agent t.module) packet.value ∧
      Path b p first ca ∧ Step b p ca (.module (.request origin.request)) cb ∧
      Tools.CallAt b.config ca.module origin cb.module ∧ Path b p cb ha ∧
      Step b p ha (.receive i origin.request) hb ∧ ReceivedAt (p := p) ha hb i origin operation ∧
      Path b p hb oa ∧ OfferedAt (p := p) oa ob i origin operation started evidence result ∧
      Path b p ob ra ∧ Step b p ra (.module (.receive packet)) rb ∧ Path b p rb s := by
  cases returned with
  | module label next run noHandoff =>
    obtain ⟨agent, origin, known, current, source⟩ := Tools.returning_agent run
    obtain ⟨ra, rb, toRa, produced, recv, fromRb⟩ := received_source path empty known
    obtain ⟨oa, ob, i, op, started, evidence, result, toOa, offer, encoded, fromOb⟩ := produced_source toRa empty produced
    obtain ⟨ha, hb, j, op', toHa, hand, accepted, fromHb⟩ := handed_source toOa empty offer.2.2.2.1
    obtain ⟨nextModule, nextPrivate, resolved, parsed, handed, received, sameModule, sameTools, sameResource⟩ := accepted
    have equalI : j = i := Option.some.inj (resolved.symm.trans offer.2.1)
    subst j
    have equalOp : op' = op := Option.some.inj (parsed.symm.trans offer.2.2.1)
    subst op'
    obtain ⟨ca, cb, toCa, callEdge, calling, fromCb⟩ := requested_source toHa empty handed.2
    refine ⟨origin, i, op, started, evidence, result, ca, cb, ha, hb, oa, ob, ra, rb,
      source, encoded.symm, current, agent, toCa, callEdge, calling, fromCb, hand,
      ⟨nextModule, nextPrivate, resolved, parsed, handed, received, sameModule, sameTools, sameResource⟩,
      fromHb, offer, fromOb, ?_, fromRb⟩
    cases packet with
    | mk packetSource packetValue =>
      dsimp at source
      subst packetSource
      exact recv

/-- 成立と根拠を同時に得る場合、その両方を一つの同じMoveに結ぶ。 -/
def CombinedAt (s t : State b policy rules) (i : I) (request : Request)
    (operation : (spec i).Operation) (started : (spec i).Started) (evidence : (spec i).Evidence) : Prop :=
  ∃ nextResource, ∃ move : Move environment s.resource nextResource, ∃ nextPrivate,
    (b.tool i).progress (s.tools i) ((b.projection i).move move) (.establish request operation started (some evidence)) nextPrivate ∧
    t.module = s.module ∧ t.resource = nextResource ∧ t.tools = replace s.tools i nextPrivate

/-- 同時成立・根拠の意味は、同じ実環境Moveの固定射影で成立する。 -/
theorem combined_sound {s t : State b policy rules} {i : I} {request : Request}
    {operation : (spec i).Operation} {started : (spec i).Started} {evidence : (spec i).Evidence}
    (actual : CombinedAt s t i request operation started evidence) :
    ∃ nextResource, ∃ move : Move environment s.resource nextResource,
      (spec i).establishes request operation started ((b.projection i).move move) ∧
      (spec i).grounds request operation started evidence ((b.projection i).move move) ∧ t.resource = nextResource := by
  obtain ⟨nextResource, move, nextPrivate, run, sameModule, sameResource, sameTools⟩ := actual
  have facts := (b.tool i).progress_sound run
  exact ⟨nextResource, move, facts.2.2.2.2.2.1, facts.2.2.2.2.2.2 evidence rfl, sameResource⟩

/-- 同じ実受領からofferまで、成立と根拠の実progressを順序付きで導く。 -/
theorem tool_offer_origin {ha hb oa ob : State b policy rules} {i : I} {origin : Tools.Origin}
    {operation : (spec i).Operation} {started : (spec i).Started} {evidence : (spec i).Evidence} {result : (spec i).Result}
    (received : ReceivedAt (p := p) ha hb i origin operation) (path : Path b p hb oa)
    (offered : OfferedAt (p := p) oa ob i origin operation started evidence result) :
    ∃ ea eb ga gb, Path b p hb ea ∧ EstablishedAt ea eb i origin.request operation started ∧
      (Path b p eb ga ∨ (ea = ga ∧ eb = gb ∧ CombinedAt ga gb i origin.request operation started evidence)) ∧
      GroundedAt ga gb i origin.request operation started evidence ∧ Path b p gb oa := by
  obtain ⟨nextModule, nextPrivate, resolved, parsed, handed, accepted, sameModule, sameTools, sameResource⟩ := received
  obtain ⟨offerStep, offerResolved, offerParsed, pending, resultPrivate, offer⟩ := offered
  have acceptedFacts := (b.tool i).receive_sound accepted ((b.projection i).state ha.resource)
  have initialStarted : ((b.tool i).view (hb.tools i)).started = none := by
    rw [sameTools, replace_same]; exact acceptedFacts.2.2.1
  have initialEvidence : ((b.tool i).view (hb.tools i)).evidence = none := by
    rw [sameTools, replace_same]; exact acceptedFacts.2.2.2
  have offeredFacts := (b.tool i).offer_sound offer ((b.projection i).state oa.resource)
  obtain ⟨ga, gb, toGa, grounded, fromGb⟩ := evidence_source path initialEvidence offeredFacts.1 offeredFacts.2.1 offeredFacts.2.2.1
  obtain ⟨nextResource, move, nextQ, groundRun, sameM, sameR, sameQ⟩ := grounded
  rcases groundRun with groundRun | combined
  · have facts := (b.tool i).progress_sound groundRun
    obtain ⟨ea, eb, toEa, established, fromEb⟩ := started_source toGa initialStarted facts.1 facts.2.1
    exact ⟨ea, eb, ga, gb, toEa, established, Or.inl fromEb,
      ⟨nextResource, move, nextQ, Or.inl groundRun, sameM, sameR, sameQ⟩, fromGb⟩
  · have established : EstablishedAt ga gb i origin.request operation started :=
      ⟨nextResource, move, nextQ, some evidence, combined, sameM, sameR, sameQ⟩
    exact ⟨ga, gb, ga, gb, toGa, established,
      Or.inr ⟨rfl, rfl, nextResource, move, nextQ, combined, sameM, sameR, sameQ⟩,
      ⟨nextResource, move, nextQ, Or.inr combined, sameM, sameR, sameQ⟩, fromGb⟩

/-- 成立来自同じ実環境Moveを射影した、その操作の意味である。 -/
theorem established_sound {s t : State b policy rules} {i : I} {request : Request}
    {operation : (spec i).Operation} {started : (spec i).Started}
    (actual : EstablishedAt s t i request operation started) :
    ∃ nextResource, ∃ move : Move environment s.resource nextResource,
      (spec i).establishes request operation started ((b.projection i).move move) ∧ t.resource = nextResource := by
  obtain ⟨nextResource, move, nextPrivate, evidence, run, sameModule, sameResource, sameTools⟩ := actual
  exact ⟨nextResource, move, ((b.tool i).progress_sound run).2.2.2.2.2.1, sameResource⟩

/-- 根拠は同じ実環境Moveの固定射影におけるTool固有の意味を満たす。 -/
theorem grounded_sound {s t : State b policy rules} {i : I} {request : Request}
    {operation : (spec i).Operation} {started : (spec i).Started} {evidence : (spec i).Evidence}
    (actual : GroundedAt s t i request operation started evidence) :
    ∃ nextResource, ∃ move : Move environment s.resource nextResource,
      (spec i).grounds request operation started evidence ((b.projection i).move move) ∧ t.resource = nextResource := by
  obtain ⟨nextResource, move, nextPrivate, run, sameModule, sameResource, sameTools⟩ := actual
  rcases run with run | run
  · exact ⟨nextResource, move, ((b.tool i).progress_sound run).2.2.2.2.2, sameResource⟩
  · exact ⟨nextResource, move, ((b.tool i).progress_sound run).2.2.2.2.2.2 evidence rfl, sameResource⟩

/-- その実offerは、同じ根拠に対するTool固有の結果意味を満たす。 -/
theorem offered_sound {s t : State b policy rules} {i : I} {origin : Tools.Origin}
    {operation : (spec i).Operation} {started : (spec i).Started}
    {evidence : (spec i).Evidence} {result : (spec i).Result}
    (actual : OfferedAt (p := p) s t i origin operation started evidence result) :
    (spec i).means operation evidence result := by
  obtain ⟨_, _, _, _, next, run⟩ := actual
  exact ((b.tool i).offer_sound run ((b.projection i).state s.resource)).2.2.2.1

/-- caller位置は有限経路全体で単調である。 -/
theorem position_path {first s : State b policy rules} (path : Path b p first s) :
    first.module.position ≤ s.module.position := by
  induction path with
  | nil => exact Nat.le_refl _
  | snoc path step ih => exact Nat.le_trans ih (position_step step)

/-- 一度handedになった要求の発行位置より後では、同一要求を新しいcallとして再使用できない。 -/
theorem no_requested_reentry {first s : State b policy rules} {request : Request}
    (path : Path b p first s) (position : request.route.position < first.module.position)
    (absent : ∀ origin, origin.request = request → first.module.pending ≠ some ⟨origin, .requested⟩) :
    ∀ origin, origin.request = request → s.module.pending ≠ some ⟨origin, .requested⟩ := by
  induction path with
  | nil => exact absent
  | snoc path step ih =>
    have positionPrior := Nat.lt_of_lt_of_le position (position_path path)
    intro origin same known
    rcases requested_step step known with old | ⟨w, originEq, targetEq⟩
    · exact ih origin same old
    · have atPosition : origin.request.route.position = w.origin.request.route.position := by rw [originEq]
      dsimp [Tools.Calling.origin] at atPosition
      rw [same] at atPosition
      omega

/-- 元handoff後の経路では、別の実handoffを同じ完全Requestに付け替えられない。 -/
theorem no_repeat_receive {first ha hb s t : State b policy rules} {origin other : Tools.Origin}
    {i j : I} {operation : (spec i).Operation} {otherOperation : (spec j).Operation}
    (preceding : Path b p first ha) (empty : first.module.pending = none)
    (hand : Step b p ha (.receive i origin.request) hb)
    (received : ReceivedAt (p := p) ha hb i origin operation)
    (path : Path b p hb s) (later : ReceivedAt (p := p) s t j other otherOperation)
    (same : other.request = origin.request) : False := by
  obtain ⟨nextModule, nextPrivate, resolved, parsed, handed, accepted, sameModule, sameTools, sameResource⟩ := received
  have active : hb.module.pending = some ⟨origin, .handed⟩ := by
    rw [sameModule]; exact ToolPort.handoff_after handed
  have position : origin.request.route.position < hb.module.position :=
    route_path (.snoc preceding hand) empty origin (by simp [active])
  have absent : ∀ x : Tools.Origin, x.request = origin.request → hb.module.pending ≠ some ⟨x, .requested⟩ := by
    intro x eq contradiction
    rw [active] at contradiction
    cases contradiction
  obtain ⟨_, _, _, _, laterHanded, _, _, _, _⟩ := later
  exact no_requested_reentry path position absent other same laterHanded.2

/-- 成立の証人は、実際の同instanceの共通progress一段を構成する。 -/
theorem established_step {s t : State b policy rules} {i : I} {request : Request}
    {operation : (spec i).Operation} {started : (spec i).Started}
    (actual : EstablishedAt s t i request operation started) : Step b p s (.progress i) t := by
  obtain ⟨nextResource, move, nextPrivate, evidence, run, sameModule, sameResource, sameTools⟩ := actual
  have same : t = { s with resource := nextResource, tools := replace s.tools i nextPrivate } := by
    cases s; cases t; simp_all
  rw [same]
  exact progress_available move run

/-- 根拠の証人も、その同じ実環境Moveを使う共通progress一段である。 -/
theorem grounded_step {s t : State b policy rules} {i : I} {request : Request}
    {operation : (spec i).Operation} {started : (spec i).Started} {evidence : (spec i).Evidence}
    (actual : GroundedAt s t i request operation started evidence) : Step b p s (.progress i) t := by
  obtain ⟨nextResource, move, nextPrivate, run, sameModule, sameResource, sameTools⟩ := actual
  have same : t = { s with resource := nextResource, tools := replace s.tools i nextPrivate } := by
    cases s; cases t; simp_all
  rw [same]
  rcases run with run | run
  · exact progress_available move run
  · exact progress_available move run

/-- 共通offerは元slotへの同じ実ResultInputでもある。 -/
theorem offer_result_input {s t : State b policy rules} {i : I} {origin : Tools.Origin}
    {operation : (spec i).Operation} {started : (spec i).Started}
    {evidence : (spec i).Evidence} {result : (spec i).Result}
    (actual : OfferedAt (p := p) s t i origin operation started evidence result) :
    ToolPort.ResultInput s.module ⟨origin.request, (spec i).encode result⟩ t.module := by
  obtain ⟨step, resolved, parsed, pending, nextPrivate, offered⟩ := actual
  generalize equal : Event.provide i ⟨origin.request, (spec i).encode result⟩ = label at step
  cases step with
  | module | receive | progress | resource => cases equal
  | provide chosen actualOrigin op begun ground reply nextQ resolved parsed known offer =>
    have sameOrigin : actualOrigin = origin := congrArg Tools.Pending.origin (Option.some.inj (known.symm.trans pending))
    subst actualOrigin
    have sameValue := congrArg Packet.value (Event.provide.inj equal).2
    dsimp at sameValue
    rw [sameValue]
    exact .supply _ origin _ known rfl

/-- 実返却の同一経路を、実callから同instanceの成立・根拠・offer・実receiveまで分解する。
返却が実際に起きた場合の安全性であり、必返却や終結ではない。 -/
theorem returning_source {first s t : State b policy rules} {packet : Packet}
    (path : Path b p first s) (empty : first.module.pending = none)
    (returned : Step b p s (.module (.returning packet)) t) :
    ∃ origin : Tools.Origin, ∃ i : I, ∃ operation : (spec i).Operation,
    ∃ started : (spec i).Started, ∃ evidence : (spec i).Evidence, ∃ result : (spec i).Result,
    ∃ ca cb ha hb ea eb ga gb oa ob ra rb,
      packet.source = origin.request ∧ packet.value = (spec i).encode result ∧
      s.module.formation.module.runtime.current = some origin.invocation ∧
      ToolProtocol.Returning (Tools.agent s.module) (Tools.agent t.module) packet.value ∧
      Path b p first ca ∧ Step b p ca (.module (.request origin.request)) cb ∧
      Tools.CallAt b.config ca.module origin cb.module ∧ Path b p cb ha ∧
      Step b p ha (.receive i origin.request) hb ∧ ReceivedAt (p := p) ha hb i origin operation ∧
      Path b p hb ea ∧ EstablishedAt ea eb i origin.request operation started ∧
      (Path b p eb ga ∨ (ea = ga ∧ eb = gb ∧ CombinedAt ga gb i origin.request operation started evidence)) ∧
      GroundedAt ga gb i origin.request operation started evidence ∧ Path b p gb oa ∧
      OfferedAt (p := p) oa ob i origin operation started evidence result ∧
      ToolPort.ResultInput oa.module ⟨origin.request, (spec i).encode result⟩ ob.module ∧
      (spec i).means operation evidence result ∧
      Path b p ob ra ∧ Step b p ra (.module (.receive packet)) rb ∧ Path b p rb s := by
  obtain ⟨origin, i, operation, started, evidence, result, ca, cb, ha, hb, oa, ob, ra, rb,
    source, value, current, agent, toCa, callEdge, call, toHa, hand, received, toOa, offered, toRa, reception, toS⟩ :=
    caller_return_source path empty returned
  obtain ⟨ea, eb, ga, gb, toEa, established, between, grounded, toOffer⟩ :=
    tool_offer_origin received toOa offered
  exact ⟨origin, i, operation, started, evidence, result, ca, cb, ha, hb, ea, eb, ga, gb, oa, ob, ra, rb,
    source, value, current, agent, toCa, callEdge, call, toHa, hand, received, toEa, established, between, grounded,
    toOffer, offered, offer_result_input offered, offered_sound offered, toRa, reception, toS⟩

/-- 資源stutterだけでも、ModuleとQを保つ実共通一段は経路に含められる。 -/
theorem resource_stutter_example (s : State b policy rules) :
    Step b p s .resource s ∧ Path b p s s := by
  have step : Step b p s .resource s := by
    simpa using (resource_available (s := s) (Move.stay environment s.resource)).1
  exact ⟨step, .snoc (.nil s) step⟩

/-- 発行位置が異なる要求は、同値本文であっても同じ完全Requestではない。 -/
theorem different_route {a b : Request} (different : a.route.position ≠ b.route.position) : a ≠ b := by
  intro same
  exact different (congrArg (fun request : Request => request.route.position) same)

end
end OperatorAgent.AgentModule.ToolConnection.Properties
