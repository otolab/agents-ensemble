import External.Runtime.ToolProtocol

/-! # 独立Toolの操作・根拠・提供と、実現の接点

Module側Tool.Interfaceとは別の利用契約。資源は私的状態に複製しない。
論理資源への射影は具体充足の義務であり、SDKへの新しいアクセス仮定ではない。
-/
namespace OperatorAgent.Tool
open External.Runtime.ToolProtocol

/-- 操作資源の論理外形。実物ではなく、具体実現から射影する対象。 -/
structure Resource where
  State : Type
  Event : Type
  step : State → Event → State → Prop

/-- 同じ資源段のラベルと証人。noneは資源stutterで、別の等値経路を検索しない。 -/
structure Move (r : Resource) (before after : r.State) where
  event : Option r.Event
  actual : match event with
    | none => after = before
    | some label => r.step before label after

/-- 資源を変更しない実接点。私的取得はこの接点でも進められる。 -/
def Move.stay (r : Resource) (s : r.State) : Move r s s := ⟨none, rfl⟩

/-- 固定された状態/事象の射影。自由なLift述語で実前後を隠さない。 -/
structure Projection (environment target : Resource) where
  state : environment.State → target.State
  event : environment.Event → Option target.Event
  maps : ∀ {s t label}, environment.step s label t →
    match event label with
    | none => state t = state s
    | some projected => target.step (state s) projected (state t)

/-- 入力されたその実段から、固定事象投影で選んだ証人だけを作る。 -/
def Projection.move (p : Projection environment target)
    {s t : environment.State} (move : Move environment s t) : Move target (p.state s) (p.state t) := by
  rcases move with ⟨label, actual⟩
  cases label with
  | none => exact ⟨none, congrArg p.state actual⟩
  | some label => exact ⟨p.event label, p.maps actual⟩

/-- 操作成立・根拠取得の意味を、その同じ資源段に結ぶ契約。
意味の具体化はUseCasesで閉じ、具体Module/Threadから導く義務は別に残す。 -/
structure Specification where
  Operation : Type
  Started : Type
  Evidence : Type
  Result : Type
  resource : Resource
  establishes : Request → Operation → Started →
    {s t : resource.State} → Move resource s t → Prop
  grounds : Request → Operation → Started → Evidence →
    {s t : resource.State} → Move resource s t → Prop
  means : Operation → Evidence → Result → Prop
  encode : Result → Nat

/-- 公開追跡APIではない論理view。成立だけではEvidence/Resultを要求しない。 -/
structure View (s : Specification) where
  current : Option (Request × s.Operation) := none
  started : Option s.Started := none
  evidence : Option s.Evidence := none

/-- 提供と根拠取得を区別する。成立と根拠取得を同段で行うことも許す。 -/
inductive Event (s : Specification) where
  | receive (request : Request) (operation : s.Operation)
  | establish (request : Request) (operation : s.Operation) (started : s.Started)
      (evidence : Option s.Evidence)
  | ground (request : Request) (operation : s.Operation) (started : s.Started) (evidence : s.Evidence)
  | provide (request : Request) (operation : s.Operation) (started : s.Started)
      (evidence : s.Evidence) (result : s.Result)
  | quiet

/-- 通常進行に混ぜられる事象。受領/提供は専用接点に限る。 -/
def Event.Interior : Event s → Prop
  | .receive _ _ | .provide _ _ _ _ _ => False
  | _ => True

/-- 資源実段・同じ要求・操作・根拠を保存するTool自身の理想責務。 -/
def Guarantees (s : Specification) (before : View s) (event : Event s) (after : View s)
    {r t : s.resource.State} (move : Move s.resource r t) : Prop :=
  match event with
  | .receive request operation =>
      before.current = none ∧ after.current = some (request, operation) ∧
      after.started = none ∧ after.evidence = none
  | .establish request operation started evidence =>
      before.current = some (request, operation) ∧ before.started = none ∧
      after.current = before.current ∧ after.started = some started ∧ after.evidence = evidence ∧
      s.establishes request operation started move ∧
      (∀ ground, evidence = some ground → s.grounds request operation started ground move)
  | .ground request operation started evidence =>
      before.current = some (request, operation) ∧ before.started = some started ∧
      after.current = before.current ∧ after.started = before.started ∧ after.evidence = some evidence ∧
      s.grounds request operation started evidence move
  | .provide request operation started evidence result =>
      before.current = some (request, operation) ∧ before.started = some started ∧
      before.evidence = some evidence ∧ s.means operation evidence result ∧
      after.current = none ∧ after.started = none ∧ after.evidence = none
  | .quiet => after = before

/-- 私的状態と資源を別引数に持つ実現。progressの実段証人は親から同じものを渡す。
この束の存在をB/Cの具体充足と読み替えない。 -/
structure Implementation (s : Specification) (Private : Type) where
  view : Private → View s
  receive : Private → Request → s.Operation → Private → Prop
  progress : {r t : s.resource.State} → Private → Move s.resource r t → Event s → Private → Prop
  offer : Private → Request → s.Operation → s.Started → s.Evidence → s.Result → Private → Prop
  receive_sound : ∀ {q request operation next}, receive q request operation next →
    ∀ r, Guarantees s (view q) (.receive request operation) (view next) (Move.stay s.resource r)
  progress_interior : ∀ {r t q move event next},
    @progress r t q move event next → event.Interior
  progress_sound : ∀ {r t q move event next},
    @progress r t q move event next → Guarantees s (view q) event (view next) move
  offer_sound : ∀ {q request operation started evidence result next},
    offer q request operation started evidence result next → ∀ r,
      Guarantees s (view q) (.provide request operation started evidence result)
        (view next) (Move.stay s.resource r)

/-- 成立だけでは将来結果を要求しない論理後状態。 -/
def begun (request : Request) (operation : s.Operation) (started : s.Started) : View s :=
  ⟨some (request, operation), some started, none⟩

/-- 成立後に根拠がまだない状態は、外形の型として許される。 -/
theorem begun_no_evidence : (begun (s := s) request operation started).evidence = none := rfl

/-- 資源stutter中の私的更新も、渡した同じ接点のprogressとして扱える。 -/
theorem private_progress (i : Implementation s Q) (q next : Q) (r : s.resource.State)
    (run : i.progress q (Move.stay s.resource r) .quiet next) :
    i.view next = i.view q := i.progress_sound run

/-- 通常進行はTool受領を捏造しない。 -/
theorem progress_not_receive (i : Implementation s Q) {q next : Q}
    {r t : s.resource.State} {move : Move s.resource r t}
    (run : i.progress q move (.receive request operation) next) : False :=
  i.progress_interior run

/-- 通常進行はTool提供を捏造しない。 -/
theorem progress_not_provide (i : Implementation s Q) {q next : Q}
    {r t : s.resource.State} {move : Move s.resource r t}
    (run : i.progress q move (.provide request operation started evidence result) next) : False :=
  i.progress_interior run
end OperatorAgent.Tool
