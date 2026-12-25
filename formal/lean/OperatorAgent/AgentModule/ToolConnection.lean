import OperatorAgent.AgentModule.ToolPort
import OperatorAgent.Tool.UseCases

/-! # 固定された異種Tool族を一つのModuleへつなぐ共通四規則

Tool追加で規則を変更しない。資源Eは環境に一つ、私的状態はinstanceごと。
一般経路の由来・具体Module/Threadの充足はここで主張しない。
-/
namespace OperatorAgent.AgentModule.ToolConnection
open External.Runtime.ToolProtocol
namespace Independent
export OperatorAgent.Tool (Specification Implementation Resource Move Projection)
end Independent
open Independent

/-- 実行前固定の設定。別名/部分解釈を許し、異種の私的状態と資源を共有しない。 -/
structure Setting (I : Type) (spec : I → Specification) (environment : Resource) where
  config : Configuration
  resolve : Nat → Option I
  covered : ∀ id ∈ config.offered, ∃ i, resolve id = some i
  interpret : (i : I) → Request → Option (spec i).Operation
  Private : I → Type
  tool : (i : I) → Implementation (spec i) (Private i)
  projection : (i : I) → Projection environment (spec i).resource

/-- 一つの実Moduleと、独立した私的Q、単一保持の環境資源。 -/
structure State (b : Setting I spec environment) (policy : Harness.Queue.Policy)
    (rules : Interpretation) where
  module : Tools.State policy rules
  tools : (i : I) → b.Private i
  resource : environment.State

/-- 型の異なる私的状態でも、選ばれたinstanceだけを置換する。 -/
def replace [DecidableEq I] {Q : I → Type} (old : (i : I) → Q i)
    (chosen : I) (next : Q chosen) (i : I) : Q i :=
  if same : i = chosen then same.symm ▸ next else old i

/-- 選択したinstanceの更新。 -/
theorem replace_same [DecidableEq I] {Q : I → Type} (old : (i : I) → Q i)
    (chosen : I) (next : Q chosen) : replace old chosen next chosen = next := by simp [replace]

/-- 非選択の私的Qは必ず保持する。他資源まで不変にはしない。 -/
theorem replace_other [DecidableEq I] {Q : I → Type} (old : (i : I) → Q i)
    (chosen : I) (next : Q chosen) (different : other ≠ chosen) :
    replace old chosen next other = old other := by simp [replace, different]

/-- 接点の区別。Toolの結果生成をModuleの受領/Agent返却と混同しない。 -/
inductive Event (I : Type) where
  | module (event : Tool.Event)
  | receive (chosen : I) (request : Request)
  | progress (chosen : I)
  | resource
  | provide (chosen : I) (packet : Packet)

/-- 設定Tool族に対する同じ四規則。資源段の同じ証人をprogressへ渡す。 -/
inductive Step [DecidableEq I] (b : Setting I spec environment) (p : Formation.Provision) :
    State b policy rules → Event I → State b policy rules → Prop where
  | module (s label next) (run : ToolPort.Local b.config p s.module label next)
      (noHandoff : ∀ request, label ≠ .handoff request) :
      Step b p s (.module label) { s with module := next }
  | receive (s i origin operation nextModule nextPrivate)
      (resolved : b.resolve origin.request.call.tool = some i)
      (parsed : b.interpret i origin.request = some operation)
      (handed : ToolPort.Handoff b.config p s.module origin nextModule)
      (accepted : (b.tool i).receive (s.tools i) origin.request operation nextPrivate) :
      Step b p s (.receive i origin.request)
        { s with module := nextModule, tools := replace s.tools i nextPrivate }
  | progress (s i nextResource) (move : Move environment s.resource nextResource)
      (event : OperatorAgent.Tool.Event (spec i)) (nextPrivate)
      (run : (b.tool i).progress (s.tools i) ((b.projection i).move move) event nextPrivate) :
      Step b p s (.progress i)
        { s with resource := nextResource, tools := replace s.tools i nextPrivate }
  | resource (s nextResource) (move : Move environment s.resource nextResource) :
      Step b p s .resource { s with resource := nextResource }
  | provide (s i origin operation started evidence result nextPrivate)
      (resolved : b.resolve origin.request.call.tool = some i)
      (parsed : b.interpret i origin.request = some operation)
      (known : s.module.pending = some ⟨origin, .handed⟩)
      (offered : (b.tool i).offer (s.tools i) origin.request operation started evidence result nextPrivate) :
      Step b p s (.provide i ⟨origin.request, (spec i).encode result⟩)
        { s with module := Tools.advance s.module origin (.produced ((spec i).encode result)), tools := replace s.tools i nextPrivate }

section
variable [DecidableEq I] {spec : I → Specification} {environment : Resource}
  {b : Setting I spec environment} {p : Formation.Provision}
  {s t : State b policy rules} {label : Tool.Event}

/-- 通常制御の入口は元Localの条件のまま。Tool.handoffだけを専用接点へ分ける。 -/
theorem local_available (run : ToolPort.Local b.config p s.module label next)
    (noHandoff : ∀ request, label ≠ .handoff request) :
    Step b p s (.module label) { s with module := next } := .module _ _ _ run noHandoff

/-- Tool引渡しは、同じ実受領段が与えられたときに実際に構成できる。 -/
theorem receive_available (resolved : b.resolve origin.request.call.tool = some i)
    (parsed : b.interpret i origin.request = some operation)
    (handed : ToolPort.Handoff b.config p s.module origin nextModule)
    (accepted : (b.tool i).receive (s.tools i) origin.request operation nextPrivate) :
    Step b p s (.receive i origin.request)
      { s with module := nextModule, tools := replace s.tools i nextPrivate } :=
  .receive _ _ _ _ _ _ resolved parsed handed accepted

/-- 実提供段と元handed slotから同じPacketの境界入力を構成する。 -/
theorem provide_available (resolved : b.resolve origin.request.call.tool = some i)
    (parsed : b.interpret i origin.request = some operation)
    (known : s.module.pending = some ⟨origin, .handed⟩)
    (offered : (b.tool i).offer (s.tools i) origin.request operation started evidence result nextPrivate) :
    Step b p s (.provide i ⟨origin.request, (spec i).encode result⟩)
      { s with module := Tools.advance s.module origin (.produced ((spec i).encode result)), tools := replace s.tools i nextPrivate } :=
  .provide _ _ _ _ _ _ _ _ resolved parsed known offered

omit [DecidableEq I] in
/-- 要求の値が同じでも、固定解決先でない別instanceへ付け替えられない。 -/
theorem wrong_instance {request : Request} (resolved : b.resolve request.call.tool = some i) (different : i ≠ j) :
    b.resolve request.call.tool ≠ some j := by
  intro other
  exact different (Option.some.inj (resolved.symm.trans other))

/-- 単独Tool.handoffには共通遷移の入口がない。 -/
theorem no_lone_handoff (run : Step b p s (.module (.handoff request)) t) : False := by
  cases run with
  | module label next native forbidden => exact forbidden request rfl

/-- 単独produce/自由ResultInputを局所入口へ開かない。 -/
theorem no_lone_produce (run : Step b p s (.module (.produce packet)) t) : False := by
  cases run with
  | module label next native forbidden => exact ToolPort.no_produce native

/-- 実提供は元要求と同じinstanceへ固定される。一般の過去由来ではない。 -/
theorem provided_instance (run : Step b p s (.provide i packet) t) :
    b.resolve packet.source.call.tool = some i := by
  cases run with
  | provide i origin operation started evidence result nextPrivate resolved parsed known offered => exact resolved

/-- 新段は旧Port段または同じModuleのstutter。具体親ごとに証明し直さない。 -/
theorem module_projection (run : Step b p s event t) :
    (∃ label, ToolPort.Step b.config p s.module label t.module) ∨ t.module = s.module := by
  cases run with
  | module label next native forbidden => exact Or.inl ⟨_, .common native⟩
  | receive i origin operation nextModule nextPrivate resolved parsed handed accepted =>
    exact Or.inl ⟨_, .common handed.1⟩
  | progress | resource => exact Or.inr rfl
  | provide i origin operation started evidence result nextPrivate resolved parsed known offered =>
    exact Or.inl ⟨_, .result (.supply _ origin ⟨origin.request, (spec i).encode result⟩ known rfl)⟩

/-- 共通一段の既存Formation保存。経路全般はA2へ残す。 -/
theorem formation_projection (run : Step b p s event t) :
    (∃ output, Formation.Step p s.module.formation output t.module.formation) ∨
      t.module.formation = s.module.formation := by
  rcases module_projection run with ⟨_, native⟩ | same
  · exact ToolPort.formation_projection native
  · exact Or.inr (congrArg Tools.State.formation same)

/-- 資源だけの進行はModule/私的Qを一切更新しない。 -/
theorem resource_available (move : Move environment s.resource nextResource) :
    Step b p s .resource { s with resource := nextResource } ∧
      ({ s with resource := nextResource } : State b policy rules).tools = s.tools :=
  ⟨.resource _ _ move, rfl⟩

/-- 私的取得/実提示捕捉は、射影したその同じ証人を渡して構成する。 -/
theorem progress_available (move : Move environment s.resource nextResource)
    (run : (b.tool i).progress (s.tools i) ((b.projection i).move move) event nextPrivate) :
    Step b p s (.progress i)
      { s with resource := nextResource, tools := replace s.tools i nextPrivate } :=
  .progress _ _ _ move _ _ run
end

namespace Both
open OperatorAgent.Tool.UseCases
/-- 同時提供する異種二Toolの実instance。識別子とは別の型。 -/
inductive Instance where
  | thread | worker
  deriving DecidableEq
/-- 二つの操作/結果/資源の型を同じ族にする。 -/
def spec : Instance → Specification
  | .thread => Thread.specification
  | .worker => Worker.specification
/-- 私的状態の型も別々。具体getter等をここで実装しない。 -/
def Private : Instance → Type
  | .thread => Thread.Private
  | .worker => Worker.Private
/-- 二資源を一度だけ保持する、この型適用例専用の組。汎用世界状態ではない。 -/
def environment : Resource where
  State := Thread.resource.State × Worker.resource.State
  Event := Sum Thread.resource.Event Worker.resource.Event
  step s event t := match event with
    | .inl action => Thread.resource.step s.1 action t.1 ∧ t.2 = s.2
    | .inr action => Worker.resource.step s.2 action t.2 ∧ t.1 = s.1
/-- 固定されたThread側の状態/事象射影。 -/
def threadProjection : Projection environment Thread.resource where
  state := Prod.fst
  event label := match label with | .inl action => some action | .inr _ => none
  maps := by intro s t label actual; cases label with
             | inl => exact actual.1
             | inr => exact actual.2
/-- 固定されたWorker側の状態/事象射影。他側の資源不変を共通規則にしない。 -/
def workerProjection : Projection environment Worker.resource where
  state := Prod.snd
  event label := match label with | .inl _ => none | .inr action => some action
  maps := by intro s t label actual; cases label with
             | inl => exact actual.2
             | inr => exact actual.1
/-- 識別子17と19は同じToolの別名。29は別の実instance。 -/
def resolve : Nat → Option Instance
  | 17 | 19 => some .thread
  | 29 => some .worker
  | _ => none
/-- 実引数だけから意味上の対象/本文を読み、著者/私的受付参照は固定接続で供給する。 -/
def interpret (author : Nat) : (i : Instance) → Request → Option (spec i).Operation
  | .thread, request => match request.call.arguments with
      | [target, body] => some ⟨author, target, body⟩
      | _ => none
  | .worker, request => match request.call.arguments with
      | [kind, body] => some ⟨kind, body, request.route.position⟩
      | _ => none
/-- 異種二Toolの局所実現を引数にした同時設定。実充足の存在は仮定しない。 -/
def setting (author : Nat) (decode : Nat → Option Call)
    (thread : Implementation Thread.specification Thread.Private)
    (worker : Implementation Worker.specification Worker.Private) : Setting Instance spec environment where
  config := ⟨[17, 19, 29], decode⟩
  resolve := resolve
  covered := by intro id member; simp only [List.mem_cons, List.not_mem_nil, or_false] at member
                rcases member with rfl | rfl | rfl
                · exact ⟨.thread, rfl⟩
                · exact ⟨.thread, rfl⟩
                · exact ⟨.worker, rfl⟩
  interpret := interpret author
  Private := Private
  tool i := match i with | .thread => thread | .worker => worker
  projection i := match i with | .thread => threadProjection | .worker => workerProjection
/-- 別名は許すが、別のinstanceへの付替えは許さない固定対応。 -/
theorem aliases : resolve 17 = resolve 19 ∧ resolve 17 ≠ resolve 29 := ⟨rfl, by decide⟩

section
variable {author : Nat} {decode : Nat → Option Call}
  {thread : Implementation Thread.specification Thread.Private}
  {worker : Implementation Worker.specification Worker.Private}
  {p : Formation.Provision} {s : State (setting author decode thread worker) policy rules}
  {origin : Tools.Origin} {target body kind : Nat}

/-- 同時設定の同じcallerで、実Thread受領段を共通規則へ構成する条件付き能力。 -/
theorem thread_receive (id : origin.request.call.tool = 17)
    (args : origin.request.call.arguments = [target, body])
    (handed : ToolPort.Handoff (setting author decode thread worker).config p s.module origin nextModule)
    (accepted : thread.receive (s.tools .thread) origin.request ⟨author, target, body⟩ nextPrivate) :
    Step (setting author decode thread worker) p s (.receive .thread origin.request)
      { s with module := nextModule, tools := replace s.tools .thread nextPrivate } := by
  exact receive_available (by simp [setting, id, resolve])
    (by simp [setting, interpret, args]) handed accepted

/-- Workerは同じ設定/規則を使い、別のOp/私的状態を許す。参照は私的で本文ではない。 -/
theorem worker_receive (id : origin.request.call.tool = 29)
    (args : origin.request.call.arguments = [kind, body])
    (handed : ToolPort.Handoff (setting author decode thread worker).config p s.module origin nextModule)
    (accepted : worker.receive (s.tools .worker) origin.request
      ⟨kind, body, origin.request.route.position⟩ nextPrivate) :
    Step (setting author decode thread worker) p s (.receive .worker origin.request)
      { s with module := nextModule, tools := replace s.tools .worker nextPrivate } := by
  exact receive_available (by simp [setting, id, resolve])
    (by simp [setting, interpret, args]) handed accepted

/-- Threadの実提供段から同じ共通規則で論理成功Ackを渡す。具体成功は仮定しない。 -/
theorem thread_provide (id : origin.request.call.tool = 17)
    (args : origin.request.call.arguments = [target, body])
    (known : s.module.pending = some ⟨origin, .handed⟩)
    (offered : thread.offer (s.tools .thread) origin.request ⟨author, target, body⟩
      started evidence result nextPrivate) :
    Step (setting author decode thread worker) p s (.provide .thread ⟨origin.request, 1⟩)
      { s with module := Tools.advance s.module origin (.produced 1), tools := replace s.tools .thread nextPrivate } := by
  exact provide_available (by simp [setting, id, resolve])
    (by simp [setting, interpret, args]) known offered

/-- Workerの実提供値を同じ共通規則で渡す。受付ackやThread専用result段へ変えない。 -/
theorem worker_provide (id : origin.request.call.tool = 29)
    (args : origin.request.call.arguments = [kind, body])
    (known : s.module.pending = some ⟨origin, .handed⟩)
    (offered : worker.offer (s.tools .worker) origin.request
      ⟨kind, body, origin.request.route.position⟩ started evidence result nextPrivate) :
    Step (setting author decode thread worker) p s (.provide .worker ⟨origin.request, result.value⟩)
      { s with module := Tools.advance s.module origin (.produced result.value), tools := replace s.tools .worker nextPrivate } := by
  exact provide_available (by simp [setting, id, resolve])
    (by simp [setting, interpret, args]) known offered
end
end Both
end OperatorAgent.AgentModule.ToolConnection
