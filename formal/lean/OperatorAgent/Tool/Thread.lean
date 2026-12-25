import OperatorAgent.Thread.ThreadDialogue
import OperatorAgent.AgentModule.ToolConnection
import OperatorAgent.AgentModule.PeerTools

/-! # 共有Threadの具体段と独立Toolの接続

既存の時刻なしThreadDialogueを一度だけ保持し、固定射影と私的Tool状態を分ける。
実保存・通知配送・Assistantの入力、および結果の必達は対象外。
-/
namespace OperatorAgent.Tool.Thread
open OperatorAgent.AgentModule OperatorAgent.Harness External.Runtime
open OperatorAgent.Tool.UseCases
open OperatorAgent.ThreadDialogue

/-- 具体の二つの著者を固定して論理著者へ写す。 -/
def authorCode : Actor → Nat
  | .operator => 0
  | .assistant => 1

/-- note以外も一つの履歴項目として残し、本文を偽造しない。 -/
def entryView (entry : OperatorAgent.ThreadDialogue.Entry) : Thread.Entry :=
  ⟨authorCode entry.author, entry.thread, match entry.content with | .note body => some body | _ => none⟩

/-- 全Threadの単一共有履歴を順序を保って射影する。 -/
def resourceView (s : OperatorAgent.Thread.ThreadDialogue.State) : List Thread.Entry :=
  s.val.durable.entries.map entryView

/-- 各具体段は履歴を変えないか、一つの実Entryを末尾へ追加する。 -/
theorem entry_effect (s : OperatorAgent.ThreadDialogue.View) (event : OperatorAgent.ThreadDialogue.Event) :
    (next s event).durable.entries = s.durable.entries ∨
    ∃ entry, (next s event).durable.entries = s.durable.entries ++ [entry] := by
  cases event <;> simp [next, appendEntry, rejectArchived, changeThread]
  all_goals split <;> simp_all
  all_goals split <;> simp_all

/-- 基底の一意な単一Threadシステムを、そのまま環境状態に置く。 -/
abbrev World := OperatorAgent.Thread.ThreadDialogue.State

/-- 事象は実追加の完全Entry、または履歴上のstutter。 -/
inductive WorldEvent where
  | appended (entry : OperatorAgent.ThreadDialogue.Entry)
  | quiet

/-- 実段と同じ前後状態で、その実際の履歴効果を識別する。 -/
inductive WorldStep : World → WorldEvent → World → Prop where
  | appended (s t : World) (event : OperatorAgent.ThreadDialogue.Event) (entry)
      (run : OperatorAgent.ThreadDialogue.Step s.val event t.val)
      (effect : t.val.durable.entries = s.val.durable.entries ++ [entry]) :
      WorldStep s (.appended entry) t
  | quiet (s t : World) (event : OperatorAgent.ThreadDialogue.Event)
      (run : OperatorAgent.ThreadDialogue.Step s.val event t.val)
      (effect : t.val.durable.entries = s.val.durable.entries) : WorldStep s .quiet t

/-- 一意な初期状態は既存Threadの初期例に存在する。 -/
def initial : World := OperatorAgent.Thread.ThreadDialogue.initialState

/-- 既存の初期条件と一意性を同じ初期状態で満たす。 -/
theorem initial_valid : InitialView initial.val ∧ OperatorAgent.Thread.ThreadDialogue.Unique initial.val :=
  ⟨OperatorAgent.Thread.ThreadDialogue.initialStateValid, initial.property⟩

/-- 既存の全合法基底段は一意性を保持し、実効果を持つ環境段に含まれる。 -/
theorem local_complete (s : World) {event : OperatorAgent.ThreadDialogue.Event} {t : OperatorAgent.ThreadDialogue.View}
    (run : OperatorAgent.ThreadDialogue.Step s.val event t) :
    ∃ next : World, ∃ label, next.val = t ∧ WorldStep s label next := by
  let next : World := ⟨t, OperatorAgent.Thread.ThreadDialogue.uniquePreserved s.val event t run s.property⟩
  have effect := entry_effect s.val event
  have same : t = OperatorAgent.ThreadDialogue.next s.val event := run.2
  rcases effect with quiet | ⟨entry, appended⟩
  · exact ⟨next, .quiet, rfl, .quiet s next event run (by simpa [next, same] using quiet)⟩
  · exact ⟨next, .appended entry, rfl, .appended s next event entry run (by simpa [next, same] using appended)⟩

/-- 実Threadシステムを一つ保持する環境資源。 -/
def environment : Resource := ⟨World, WorldEvent, WorldStep⟩

/-- 同じ完全Entryを論理事象へ写す固定射影。 -/
def projection : Projection environment Thread.resource where
  state := resourceView
  event event := match event with | .quiet => none | .appended entry => some (.append (entryView entry))
  maps := by
    intro s t label run
    cases run with
    | quiet s event run effect => simp [resourceView, effect]; rfl
    | appended s event entry run effect => simp [resourceView, Thread.resource, effect]

/-- 受付は要求と固定解釈を同じ私的状態に置く。 -/
inductive Receive : Thread.Private → ToolProtocol.Request → UseCases.Thread.Operation → Thread.Private → Prop where
  | accept (q request operation) (empty : q.logical.current = none) :
      Receive q request operation ⟨⟨some (request, operation), none, none⟩⟩

/-- 実追加の同じMoveから、成立とAckの根拠を同時に得る。 -/
inductive Progress : {r t : Thread.resource.State} → Thread.Private → Move Thread.resource r t →
    Event Thread.specification → Thread.Private → Prop where
  | quiet (q : Thread.Private) {r t} (move : Move Thread.resource r t) : Progress q move .quiet q
  | append (q : Thread.Private) {r t} (move : Move Thread.resource r t)
      (request operation position) (current : q.logical.current = some (request, operation))
      (empty : q.logical.started = none) (actual : Thread.appended operation position move) :
      Progress q move (.establish request operation position (some position))
        ⟨⟨some (request, operation), some position, some position⟩⟩

/-- 同じ位置の根拠を持つAckだけを提供し、私的状態を空に戻す。 -/
inductive Offer : Thread.Private → ToolProtocol.Request → UseCases.Thread.Operation → Nat → Nat → Thread.Ack → Thread.Private → Prop where
  | provide (q request operation position ack) (current : q.logical.current = some (request, operation))
      (started : q.logical.started = some position) (evidence : q.logical.evidence = some position)
      (meaning : ack.position = position) :
      Offer q request operation position position ack ⟨⟨none, none, none⟩⟩

/-- 共通Tool外形を満たすThread私的実現。 -/
def implementation : Implementation Thread.specification Thread.Private where
  view := Thread.Private.logical
  receive := Receive
  progress := Progress
  offer := Offer
  receive_sound := by
    intro q request operation next run r
    cases run with
    | accept empty => exact ⟨empty, rfl, rfl, rfl⟩
  progress_interior := by intro r t q move event next run; cases run <;> simp [Event.Interior]
  progress_sound := by
    intro r t q move event next run
    cases run with
    | quiet => rfl
    | append q move request operation position current empty actual =>
      exact ⟨current, empty, current.symm, rfl, rfl, actual, by intro ground same; cases same; exact ⟨rfl, actual⟩⟩
  offer_sound := by
    intro q request operation started evidence result next run r
    cases run with
    | provide q current started evidence meaning => exact ⟨current, started, evidence, meaning, rfl, rfl, rfl⟩

/-- 著者と実引数の形を固定し、対象と本文はcallerの要求から読む。 -/
def interpret (author : Actor) (request : ToolProtocol.Request) : Option UseCases.Thread.Operation :=
  match request.call.arguments with
  | [target, body] => some ⟨authorCode author, target, body⟩
  | _ => none

/-- 一つの共有ThreadとTool instanceを共通接続へ固定する。 -/
def setting (author : Actor) (config : ToolProtocol.Configuration) :
    ToolConnection.Setting Unit (fun _ => Thread.specification) environment where
  config := config
  resolve := fun _ => some ()
  covered := by intro id member; exact ⟨(), rfl⟩
  interpret := fun _ => interpret author
  Private := fun _ => Thread.Private
  tool := fun _ => implementation
  projection := fun _ => projection

/-- 同じ環境実段を共通規則が受け取るMoveにする。 -/
def worldMove {s t : World} {event : WorldEvent} (run : WorldStep s event t) : Move environment s t :=
  ⟨some event, run⟩

/-- 既存の実note追記が非archiveなら、その指定Entryを一個新規追加する。 -/
theorem append_world {s t : World} {actor : Actor} {target body : Nat}
    (run : OperatorAgent.ThreadDialogue.Step s.val (.append actor target (.note body)) t.val)
    (available : isArchived s.val target = false) :
    WorldStep s (.appended ⟨target, actor, .note body⟩) t := by
  apply WorldStep.appended s t (.append actor target (.note body)) _ run
  rw [run.2]
  simp [next, available, appendEntry]

/-- archiveされた対象の実追記試行は履歴を変えず、理由を観測する。 -/
theorem append_rejected {s t : World} {actor : Actor} {target body : Nat}
    (run : OperatorAgent.ThreadDialogue.Step s.val (.append actor target (.note body)) t.val)
    (archived : isArchived s.val target = true) :
    t.val.durable.entries = s.val.durable.entries ∧ t.val.volatile.rejectedArchive = some target := by
  rw [run.2]
  simp [next, archived, rejectArchived]

/-- archive拒否は、古い同値Entryを今回の新規追加に見せかけられない。 -/
theorem rejected_no_new_entry {s t : World} {actor : Actor} {target body : Nat}
    (run : OperatorAgent.ThreadDialogue.Step s.val (.append actor target (.note body)) t.val)
    (archived : isArchived s.val target = true) :
    ¬ ∃ entry, t.val.durable.entries = s.val.durable.entries ++ [entry] := by
  intro ⟨entry, changed⟩
  have unchanged := (append_rejected run archived).1
  have lengths := congrArg List.length (unchanged.symm.trans changed)
  simp at lengths

/-- 同じ実appendと同じ前後状態により共通Toolの成立とAck根拠を得る。 -/
theorem append_common {policy : Queue.Policy} {rules : Interpretation}
    {author : Actor} {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s : ToolConnection.State (setting author config) policy rules} {target : World}
    {request : ToolProtocol.Request} {thread body : Nat}
    (run : OperatorAgent.ThreadDialogue.Step s.resource.val (.append author thread (.note body)) target.val)
    (available : isArchived s.resource.val thread = false)
    (current : (s.tools ()).logical.current = some (request, ⟨authorCode author, thread, body⟩))
    (empty : (s.tools ()).logical.started = none) :
    let position := (resourceView s.resource).length
    ToolConnection.Step (setting author config) p s (.progress ())
      { s with resource := target, tools := ToolConnection.replace s.tools () (⟨⟨some (request, ⟨authorCode author, thread, body⟩), some position, some position⟩⟩) } := by
  let move := worldMove (append_world run available)
  have actual : Thread.appended ⟨authorCode author, thread, body⟩ (resourceView s.resource).length
      (projection.move move) := by
    constructor <;> rfl
  exact ToolConnection.progress_available move (.append _ _ request _ _ current empty actual)

/-- 取得した同じ位置に対する論理投稿成功Ackを提供できる。 -/
theorem offer_ack {q : Thread.Private} {request : ToolProtocol.Request} {operation : UseCases.Thread.Operation}
    {position : Nat} (current : q.logical.current = some (request, operation))
    (started : q.logical.started = some position) (evidence : q.logical.evidence = some position) :
    implementation.offer q request operation position position ⟨position⟩ ⟨⟨none, none, none⟩⟩ :=
  .provide _ _ _ _ _ current started evidence rfl

/-- 実根拠の同じAckを、元のhanded slotへ共通規則で提供できる。 -/
theorem provide_common {policy : Queue.Policy} {rules : Interpretation}
    {author : Actor} {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s : ToolConnection.State (setting author config) policy rules}
    {origin : Tools.Origin} {operation : UseCases.Thread.Operation} {position : Nat}
    (parsed : interpret author origin.request = some operation)
    (pending : s.module.pending = some ⟨origin, .handed⟩)
    (current : (s.tools ()).logical.current = some (origin.request, operation))
    (started : (s.tools ()).logical.started = some position)
    (evidence : (s.tools ()).logical.evidence = some position) :
    ToolConnection.Step (setting author config) p s (.provide () ⟨origin.request, 1⟩)
      { s with module := Tools.advance s.module origin (.produced 1), tools := ToolConnection.replace s.tools () (⟨⟨none, none, none⟩⟩) } := by
  exact ToolConnection.provide_available (by rfl) parsed pending (offer_ack current started evidence)

namespace Example
open OperatorAgent.AgentModule.PeerTools.Example

/-- この有限例の既存非空履歴。 -/
def beforeView : OperatorAgent.ThreadDialogue.View :=
  { OperatorAgent.ThreadDialogue.Examples.initial with durable :=
    { OperatorAgent.ThreadDialogue.Examples.initial.durable with entries := [⟨0, .assistant, .note 99⟩] } }

/-- 非空履歴を持つ一意な共有Thread状態。 -/
def before : World := ⟨beforeView, by
  simpa [beforeView, OperatorAgent.Thread.ThreadDialogue.Unique] using OperatorAgent.Thread.ThreadDialogue.initialUnique⟩

/-- 指定Thread・本文・固定著者に対する実追記段。 -/
theorem native : OperatorAgent.ThreadDialogue.Step before.val (.append .operator 0 (.note 77))
    (OperatorAgent.ThreadDialogue.next before.val (.append .operator 0 (.note 77))) := by
  constructor
  · simp [Enabled, before, beforeView, OperatorAgent.ThreadDialogue.Examples.initial, existsThread, findThread, general, validContent]
  · rfl

/-- 同じ実段の直後。 -/
def after : World := ⟨_, OperatorAgent.Thread.ThreadDialogue.uniquePreserved _ _ _ native before.property⟩

/-- この例では対象はarchiveされていない。 -/
theorem available : isArchived before.val 0 = false := by
  simp [isArchived, before, beforeView, OperatorAgent.ThreadDialogue.Examples.initial, findThread, general]

/-- 固定decode例はcallerが選んだ二引数を使う。 -/
def config : ToolProtocol.Configuration := ⟨[3], fun _ => some ⟨3, [0, 77]⟩⟩
/-- Tool局所例の要求。callerの実call到達は別責務である。 -/
def request : ToolProtocol.Request := { calling.origin.request with call := ⟨3, [0, 77]⟩ }
/-- 固定された具体Tool接続。 -/
def cfg := setting .operator config
/-- 受領後の同一私的状態。 -/
def q0 : Thread.Private := ⟨⟨some (request, ⟨0, 0, 77⟩), none, none⟩⟩
/-- 実追加後、同じ位置を成立と根拠に使った私的状態。 -/
def q1 : Thread.Private := ⟨⟨some (request, ⟨0, 0, 77⟩), some (1 : Nat), some (1 : Nat)⟩⟩
/-- 接続に置く前状態。 -/
def jointBefore : ToolConnection.State cfg policy rules := ⟨first .left, fun _ => q0, before⟩
/-- 同じ資源と私的状態を更新した後状態。 -/
def jointAfter : ToolConnection.State cfg policy rules := ⟨first .left, fun _ => q1, after⟩

/-- 単一instanceの置換は、その唯一の私的状態への更新になる。 -/
@[simp] theorem replace_unit (old : _root_.Unit → Thread.Private) (next : Thread.Private) :
    ToolConnection.replace old () next = fun _ => next := by
  funext x
  cases x
  exact ToolConnection.replace_same old () next

/-- 空の私的状態から同じ要求と操作を実際に受領できる。 -/
theorem received : implementation.receive ⟨⟨none, none, none⟩⟩ request ⟨0, 0, 77⟩ q0 :=
  .accept _ _ _ rfl

/-- 実引数は固定された対象・本文へ解釈される。 -/
theorem interpreted : interpret .operator request = some ⟨0, 0, 77⟩ := rfl

/-- 実追記を、同じ資源段を使う共通Tool進行に渡す。 -/
theorem progressed : ToolConnection.Step cfg (provision .left) jointBefore (.progress ()) jointAfter := by
  simpa [jointBefore, jointAfter, cfg, setting, q0, q1, before, beforeView, resourceView,
    OperatorAgent.ThreadDialogue.Examples.initial, authorCode, replace_unit] using
    (append_common (s := jointBefore) (target := after) (request := request) (thread := 0) (body := 77)
      native available rfl rfl)

/-- 新Entryの位置は、空ではない旧履歴の末尾である。 -/
theorem actual_entry : after.val.durable.entries = before.val.durable.entries ++ [⟨0, .operator, .note 77⟩] := by
  simp [after, next, available, appendEntry]

/-- 同じ実追加位置から成功Ackを提供できる。 -/
theorem ack : implementation.offer q1 request ⟨0, 0, 77⟩ (1 : Nat) (1 : Nat) ⟨1⟩ ⟨⟨none, none, none⟩⟩ :=
  offer_ack rfl rfl rfl

/-- 実追加・同じ共通進行・新Entry・同じ位置のAckを一続きに確認する。 -/
theorem connected :
    interpret .operator request = some ⟨0, 0, 77⟩ ∧
    implementation.receive ⟨⟨none, none, none⟩⟩ request ⟨0, 0, 77⟩ q0 ∧
    OperatorAgent.ThreadDialogue.Step before.val (.append .operator 0 (.note 77)) after.val ∧
    WorldStep before (.appended ⟨0, .operator, .note 77⟩) after ∧
    ToolConnection.Step cfg (provision .left) jointBefore (.progress ()) jointAfter ∧
    after.val.durable.entries = before.val.durable.entries ++ [⟨0, .operator, .note 77⟩] ∧
    implementation.offer q1 request ⟨0, 0, 77⟩ (1 : Nat) (1 : Nat) ⟨1⟩ ⟨⟨none, none, none⟩⟩ :=
  ⟨interpreted, received, native, append_world native available, progressed, actual_entry, ack⟩
end Example

end OperatorAgent.Tool.Thread
