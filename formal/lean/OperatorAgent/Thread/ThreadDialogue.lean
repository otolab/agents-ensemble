import OperatorAgent.Thread.Interface
import OperatorAgent.ThreadDialogue.Examples

/-! # 共有 Thread 外形と ThreadDialogue の対象部分

時刻のない基底 `View` / `Step` を、時刻を要求しない個別・全体外形に対応させる。
具体状態には Thread ID の一意性を要求する。既存 `InitialView` はこの条件を含まない。
このファイルは実保存、通知や他 slice の合成、時刻付き外形の充足を示さない。
-/
namespace OperatorAgent.Thread.ThreadDialogue

open OperatorAgent.ThreadDialogue

/-- 具体状態に含まれる Thread の識別子は重複しない。 -/
def Unique (s : View) : Prop := (s.durable.threads.map (·.id)).Nodup

/-- 具体モデルの初期例は識別子の一意性を満たす。 -/
theorem initialUnique : Unique Examples.initial := by
  simp [Unique, Examples.initial, general]

/-- ID を変更しない Thread 更新は、識別子の列を保つ。 -/
theorem changeKeepsIds (s : View) (id : Nat) (f : OperatorAgent.ThreadDialogue.Thread → OperatorAgent.ThreadDialogue.Thread)
    (same : ∀ thread, (f thread).id = thread.id) :
    ((changeThread s id f).durable.threads.map (·.id)) = s.durable.threads.map (·.id) := by
  simp only [changeThread, List.map_map, Function.comp_def]
  apply List.map_congr_left
  intro thread _
  by_cases h : thread.id == id <;> simp [h, same]

/-- 検索できない ID は Thread の識別子列に含まれない。 -/
theorem missingId (s : View) (id : Nat) (missing : ¬ existsThread s id) :
    id ∉ s.durable.threads.map (·.id) := by
  have none : findThread s id = none := by
    cases h : findThread s id <;> simp_all [existsThread]
  intro member
  obtain ⟨thread, member, equal⟩ := List.mem_map.mp member
  have notFound := (List.find?_eq_none.mp none) thread member
  simp_all

/-- 一意性は基底の任意の有効な一段で保たれる。 -/
theorem uniquePreserved (s : View) (e : Event) (t : View)
    (step : Step s e t) (unique : Unique s) : Unique t := by
  rcases step with ⟨enabled, rfl⟩
  cases e <;> simp_all [Unique, next, Enabled, changeThread, appendEntry, rejectArchived,
    List.map_map, Function.comp_def]
  case create actor id definition =>
    simp only [List.nodup_append, List.nodup_cons, List.nodup_nil, List.not_mem_nil, not_false_eq_true,
      and_self, List.mem_singleton, forall_eq]
    refine ⟨unique, trivial, ?_⟩
    intro a member equal
    subst a
    exact missingId s id enabled.2.2 member
  case redefine actor id definition =>
    have eq : (s.durable.threads.map (fun x => (if x.id = id then
        { x with id := id, definition := definition } else x).id)) = s.durable.threads.map (·.id) := by
      apply List.map_congr_left
      intro thread _
      by_cases h : thread.id = id <;> simp [h]
    rw [eq]
    exact unique
  case archive actor id =>
    have eq : (s.durable.threads.map (fun x => (if x.id = id then
        { x with id := id, archived := true } else x).id)) = s.durable.threads.map (·.id) := by
      apply List.map_congr_left
      intro thread _
      by_cases h : thread.id = id <;> simp [h]
    rw [eq]
    exact unique
  all_goals split <;> simp_all
  all_goals split <;> simp_all

/-- 一意性は基底 Step による有限履歴でも保たれる。 -/
theorem uniqueAcrossRun {s t : View} {events : List Event} (run : OperatorAgent.ThreadDialogue.Run s events t)
    (unique : Unique s) : Unique t := by
  induction run with
  | nil => exact unique
  | cons one _ ih => exact ih (uniquePreserved _ _ _ one unique)

/-- 有効な一段は既存の Thread ID を削除せず、新規作成だけが ID を追加する。 -/
theorem idsPrefix (s : View) (e : Event) (t : View) (step : Step s e t) :
    ∃ suffix, t.durable.threads.map (·.id) = s.durable.threads.map (·.id) ++ suffix := by
  rcases step with ⟨_, rfl⟩
  cases e <;> simp [next, changeThread, appendEntry, rejectArchived, List.map_map, Function.comp_def]
  case redefine =>
    refine ⟨[], ?_⟩
    simp
    intro thread _
    split <;> simp_all
  case archive =>
    refine ⟨[], ?_⟩
    simp
    intro thread _
    split <;> simp_all
  all_goals split <;> simp_all
  all_goals split <;> simp_all

/-- ID が一意なら、存在する Thread をその ID で検索すると同じ要素が返る。 -/
theorem findOfMember (threads : List OperatorAgent.ThreadDialogue.Thread)
    (unique : (threads.map (·.id)).Nodup) (thread : OperatorAgent.ThreadDialogue.Thread)
    (member : thread ∈ threads) :
    threads.find? (fun item => item.id == thread.id) = some thread := by
  induction threads with
  | nil => simp at member
  | cons head tail ih =>
    simp only [List.map_cons, List.nodup_cons] at unique
    simp only [List.mem_cons] at member
    rcases member with rfl | member
    · simp
    · have different : head.id ≠ thread.id := by
        intro equal
        apply unique.1
        exact List.mem_map.mpr ⟨thread, member, equal.symm⟩
      simp [different, ih unique.2 member]

/-- 対象 ID の有無と基底の検索結果は一致する。 -/
theorem existsIffId (s : View) (id : Nat) :
    existsThread s id ↔ id ∈ s.durable.threads.map (·.id) := by
  constructor
  · intro present
    cases h : findThread s id with
    | none => simp [existsThread, h] at present
    | some thread =>
      have mem := List.mem_of_find?_eq_some h
      have equal := List.find?_some h
      simp only [beq_iff_eq] at equal
      exact List.mem_map.mpr ⟨thread, mem, equal⟩
  · intro member
    cases h : findThread s id with
    | none =>
      have missing : ¬ existsThread s id := by simp [existsThread, h]
      exact False.elim (missingId s id missing member)
    | some thread => simp [existsThread, h]

/-- 一段の後も、それ以前に存在した Thread は検索できる。 -/
theorem existsPreserved (s : View) (e : Event) (t : View) (id : Nat)
    (step : Step s e t) (present : existsThread s id) : existsThread t id := by
  apply (existsIffId t id).2
  obtain ⟨suffix, ids⟩ := idsPrefix s e t step
  rw [ids]
  exact List.mem_append_left suffix ((existsIffId s id).1 present)

/-- 一意性を満たす基底 view に限定した状態。 -/
abbrev State := {s : View // Unique s}

/-- 個々のスレッドの履歴を、基底の共通履歴から順序を保って得る。 -/
def localHistory (s : View) (id : Nat) : List Entry :=
  s.durable.entries.filter (fun entry => entry.thread == id)

/-- 基底の三種の追記試行と archive を外形の操作へ射影する。 -/
def operation : Event → OperatorAgent.Thread.Operation Nat
  | .append _ id _ | .route _ _ id _ _ | .recordUnknown id _ _ => .append id
  | .archive _ id => .archive id
  | _ => .other

/-- 追記の拒否観測だけを結果として射影する。 -/
def result (e : Event) (t : View) : Result :=
  match operation e with
  | .append id => if t.volatile.rejectedArchive = some id then .archived else .other
  | _ => .other

/-- 保存先や時刻を加えず、基底 view の対象部分を全体外形へ写す。 -/
def system : Untimed where
  State := State
  ThreadId := Nat
  idEq := inferInstance
  Entry := Entry
  Definition := Nat
  lookup := fun s id => (findThread s.val id).map fun thread =>
    ⟨thread.definition, thread.archived = true, localHistory s.val id⟩
  listed := fun s => (listed s.val).map (·.id)
  history := fun s => s.val.durable.entries.map (fun entry => (entry.thread, entry))
  general := OperatorAgent.ThreadDialogue.general
  initial := fun s => InitialView s.val
  step := fun s op r t => ∃ e, Step s.val e t.val ∧ op = operation e ∧ r = result e t.val
  assumptions := True

/-- 基底の一般初期例は限定された外形の初期状態に含まれる。 -/
def initialState : State := ⟨Examples.initial, initialUnique⟩

/-- 非空の具体初期状態が、外形の初期条件を満たす。 -/
theorem initialStateValid : system.initial initialState := by
  exact ⟨0, [], rfl⟩

/-- 有効な基底 Step は、一意性の保存を伴って全体外形へ射影される。 -/
theorem projectStep (s : State) (e : Event) (t : View) (step : Step s.val e t) :
    ∃ next : State, next.val = t ∧ system.step s (operation e) (result e t) next := by
  let next : State := ⟨t, uniquePreserved s.val e t step s.property⟩
  exact ⟨next, rfl, e, step, rfl, rfl⟩

/-- 全体履歴の射影は基底のスレッド別履歴に等しい。 -/
theorem projectionAgrees (s : State) (id : Nat) :
    threadHistory system s id = localHistory s.val id := by
  simp only [threadHistory, system, localHistory]
  induction s.val.durable.entries with
  | nil => rfl
  | cons entry rest ih =>
    simp only [List.map_cons, List.filterMap_cons, List.filter_cons]
    by_cases h : entry.thread = id <;> simp [h, ih]

/-- 基底の一覧と検索が、一意性の下で存在する非 archive の同一対象を示す。 -/
theorem listedMatchesLookup (s : State) (id : Nat) :
    id ∈ system.listed s ↔ ∃ view, system.lookup s id = some view ∧ ¬ view.archived := by
  constructor
  · intro member
    obtain ⟨thread, member, same⟩ := List.mem_map.mp member
    have details := List.mem_filter.mp member
    have found := findOfMember s.val.durable.threads s.property thread details.1
    have foundId : findThread s.val id = some thread := by
      simp only [findThread, ← same]
      exact found
    refine ⟨⟨thread.definition, thread.archived = true, localHistory s.val id⟩, ?_, ?_⟩
    · simp [system, foundId]
    · cases h : thread.archived <;> simp_all
  · rintro ⟨view, found, active⟩
    cases h : findThread s.val id with
    | none => simp [system, h] at found
    | some thread =>
      have member : thread ∈ s.val.durable.threads := List.mem_of_find?_eq_some h
      have equal : thread.id = id := by
        have prop := List.find?_some h
        simpa using prop
      have inactive : thread.archived = false := by
        simp only [system, h, Option.map_some] at found
        have equalView := Option.some.inj found
        rw [← equalView] at active
        cases a : thread.archived <;> simp_all
      apply List.mem_map.mpr
      refine ⟨thread, ?_, equal⟩
      exact List.mem_filter.mpr ⟨member, by simp [inactive]⟩

/-- 三種の追記試行はいずれも基底の archive 拒否と同じ観測へ写る。 -/
theorem archivedTrial (s t : View) (e : Event) (id : Nat) (step : Step s e t)
    (target : operation e = .append id) (archived : isArchived s id = true) :
    t.durable.entries = s.durable.entries ∧ result e t = .archived := by
  have reject := Examples.archivedRejects s e t step
  cases e <;> simp_all [operation, result, ArchivedRejects]

/-- 時刻を要求しない全体外形の三群を、一意な具体状態で満たす。 -/
theorem systemGuarantees : Guarantees system := by
  constructor
  · intro s op r t projected
    obtain ⟨e, step, _, _⟩ := projected
    obtain ⟨suffix, entries⟩ := Examples.appendOnly s.val e t.val step
    refine ⟨suffix.map (fun entry => (entry.thread, entry)), ?_⟩
    simp only [system, entries, List.map_append]
    rfl
  · intro s id view found
    cases h : findThread s.val id with
    | none => simp [system, h] at found
    | some thread =>
      simp only [system, h, Option.map_some] at found
      have equalView := Option.some.inj found
      rw [← equalView]
      exact (projectionAgrees s id).symm
  · exact listedMatchesLookup
  · intro s t id r view projected found archived
    obtain ⟨e, step, op, rfl⟩ := projected
    cases h : findThread s.val id with
    | none => simp [system, h] at found
    | some thread =>
      simp only [system, h, Option.map_some] at found
      have equalView := Option.some.inj found
      rw [← equalView] at archived
      have isArchived : isArchived s.val id = true := by
        simpa [isArchived, h] using archived
      obtain ⟨unchanged, rejected⟩ := archivedTrial s.val t.val e id step op.symm isArchived
      exact ⟨by simp [system, unchanged], rejected⟩
  · intro s t r projected
    obtain ⟨e, step, op, _⟩ := projected
    have forbidden := Examples.generalArchiveForbidden s.val e t.val step
    cases e <;> simp_all [operation, GeneralArchiveForbidden, system]
  · intro s t ops initial run
    have head : InitialView t.val := by
      induction run with
      | nil => exact initial
      | @cons s u t op r ops one rest ih =>
        obtain ⟨e, step, _, _⟩ := one
        exact ih (Examples.generalHeadPreserved s.val e u.val step initial)
    obtain ⟨thread, found, active⟩ := Examples.generalHeadIsPermanent t.val head
    refine ⟨⟨thread.definition, thread.archived = true, localHistory t.val general⟩, ?_, ?_⟩
    · simp [system, found]
    · simp [active]

/-- 指定した ID の存在する一意状態で、個別 Thread を観測する。 -/
abbrev IndividualState (id : Nat) := {s : State // existsThread s.val id}

/-- 全体の対象付き操作を一つの Thread の操作として見る。 -/
def localOperation (id : Nat) : OperatorAgent.Thread.Operation Nat → Individual.Operation
  | .append target => if target = id then .append else .other
  | .archive target => if target = id then .archive else .other
  | .other => .other

/-- 基底モデルの一つの Thread が満たす、時刻を要求しない外形。 -/
def individual (id : Nat) : Individual.Untimed where
  State := IndividualState id
  Entry := Entry
  Definition := Nat
  definition := fun s => ((findThread s.val.val id).get s.property).definition
  archived := fun s => isArchived s.val.val id = true
  history := fun s => localHistory s.val.val id
  step := fun s op r t => ∃ wholeOp, system.step s.val wholeOp r t.val ∧ op = localOperation id wholeOp
  assumptions := True

/-- 一段の対象存在保持により、個別 view の操作も欠落なく射影できる。 -/
theorem projectIndividualStep (id : Nat) (s : IndividualState id) (e : Event) (t : View)
    (step : Step s.val.val e t) :
    ∃ next : IndividualState id, next.val.val = t ∧
      (individual id).step s (localOperation id (operation e)) (result e t) next := by
  have unique := uniquePreserved s.val.val e t step s.val.property
  have present := existsPreserved s.val.val e t id step s.property
  let next : IndividualState id := ⟨⟨t, unique⟩, present⟩
  exact ⟨next, rfl, operation e, ⟨e, step, rfl, rfl⟩, rfl⟩

/-- 対象を持つ個別外形も、履歴保持と archive 時の拒否を満たす。 -/
theorem individualGuarantees (id : Nat) : Individual.Guarantees (individual id) := by
  constructor
  · intro s op r t projected
    obtain ⟨wholeOp, wholeStep, _⟩ := projected
    have stepPrefix := systemGuarantees.appendOnly wholeStep
    change ∃ suffix : List Entry, localHistory t.val.val id = localHistory s.val.val id ++ suffix
    rw [← projectionAgrees t.val id, ← projectionAgrees s.val id]
    exact threadHistoryPrefix system s.val t.val id stepPrefix
  · intro s r t projected archived
    obtain ⟨wholeOp, wholeStep, localEq⟩ := projected
    have target : wholeOp = .append id := by
      cases wholeOp with
      | append other =>
        by_cases h : other = id
        · simp [h]
        · simp [localOperation] at localEq
          exact False.elim (h localEq)
      | archive other =>
        change Nat at other
        change Individual.Operation.append = (if other = id then Individual.Operation.archive else Individual.Operation.other) at localEq
        split at localEq <;> cases localEq
      | other => simp [localOperation] at localEq
    subst wholeOp
    obtain ⟨e, step, op, rfl⟩ := wholeStep
    obtain ⟨unchanged, rejected⟩ := archivedTrial s.val.val t.val.val e id step op.symm archived
    exact ⟨by simp [individual, localHistory, unchanged], rejected⟩

/-- 一意な開始状態からの基底有限履歴は、同じ遷移を全体外形へ射影できる。 -/
theorem projectRun {s t : View} {events : List Event}
    (run : OperatorAgent.ThreadDialogue.Run s events t) :
    ∀ start : State, start.val = s → ∃ finish : State, ∃ ops,
      finish.val = t ∧ OperatorAgent.Thread.Run system start ops finish := by
  induction run with
  | nil s =>
    intro start equal
    subst s
    exact ⟨start, [], rfl, OperatorAgent.Thread.Run.nil _⟩
  | @cons s u t e events one rest ih =>
    intro start equal
    subst s
    obtain ⟨middle, same, projected⟩ := projectStep start e u one
    obtain ⟨finish, ops, final, tail⟩ := ih middle same
    exact ⟨finish, (operation e, result e u) :: ops, final,
      OperatorAgent.Thread.Run.cons projected tail⟩

/-- 個別対象の存在は任意の基底有限履歴でも保たれる。 -/
theorem existsAcrossRun {s t : View} {events : List Event}
    (run : OperatorAgent.ThreadDialogue.Run s events t) (id : Nat)
    (present : existsThread s id) : existsThread t id := by
  induction run with
  | nil => exact present
  | cons one _ ih => exact ih (existsPreserved _ _ _ id one present)

/-- 三種の基底追記試行は、どれも同じ対象の追記操作に写る。 -/
theorem appendOperations (actor : Actor) (id : Nat) (content : Content)
    (intent : RouteIntent) (sources : List Nat) (body : Nat) (written : Bool)
    (origin : Option Nat) (request : Request) :
    operation (.append actor id content) = .append id ∧
    operation (.route intent sources id body written) = .append id ∧
    operation (.recordUnknown id origin request) = .append id := by
  exact ⟨rfl, rfl, rfl⟩

/-- 非 general の Thread を一つ設けた有限例。 -/
def exampleCreated : View := next Examples.initial (.create .operator 1 11)
/-- operator がその Thread に書き込んだ状態。 -/
def exampleWritten : View := next exampleCreated (.append .operator 1 (.note 42))
/-- 書込み済みの Thread を archive した状態。 -/
def exampleArchived : View := next exampleWritten (.archive .operator 1)
/-- archive 中の同じ Thread への追記を拒否した状態。 -/
def exampleRejected : View := next exampleArchived (.append .operator 1 (.note 43))

/-- 作成、実際の追記、archive、理由付き拒否を同じ基底 Step でつなぐ。 -/
theorem exampleRun :
    OperatorAgent.ThreadDialogue.Run Examples.initial
      [.create .operator 1 11, .append .operator 1 (.note 42),
       .archive .operator 1, .append .operator 1 (.note 43)] exampleRejected ∧
    exampleWritten.durable.entries = [⟨1, .operator, .note 42⟩] ∧
    exampleRejected.durable.entries = exampleArchived.durable.entries ∧
    exampleRejected.volatile.rejectedArchive = some 1 := by
  constructor
  · apply OperatorAgent.ThreadDialogue.Run.cons (u := exampleCreated)
    · constructor <;> decide
    apply OperatorAgent.ThreadDialogue.Run.cons (u := exampleWritten)
    · constructor <;> decide
    apply OperatorAgent.ThreadDialogue.Run.cons (u := exampleArchived)
    · constructor <;> decide
    apply OperatorAgent.ThreadDialogue.Run.cons (u := exampleRejected)
    · constructor <;> decide
    exact OperatorAgent.ThreadDialogue.Run.nil _
  · decide

/-- 上記の非空例は一意状態を保ち、同じ全体外形の有限履歴にも写る。 -/
theorem exampleProjected : ∃ finish : State, ∃ ops,
    finish.val = exampleRejected ∧ OperatorAgent.Thread.Run system initialState ops finish := by
  exact projectRun exampleRun.1 initialState rfl

/-- 個別の general に対する非空追記も、個別外形の一段に写る。 -/
theorem individualAppendExample :
    ∃ start finish : IndividualState general,
      (individual general).step start .append .other finish ∧
      (individual general).history finish = [⟨general, .operator, .note 7⟩] := by
  have present : existsThread Examples.initial general := by
    simp [existsThread, findThread, Examples.initial, general]
  let start : IndividualState general := ⟨initialState, present⟩
  let event : Event := .append .operator general (.note 7)
  let nextView := next Examples.initial event
  have one : Step Examples.initial event nextView := by constructor <;> decide
  obtain ⟨finish, equal, step⟩ := projectIndividualStep general start event nextView one
  refine ⟨start, finish, ?_, ?_⟩
  · simpa [event, operation, localOperation, result, nextView, next, isArchived, findThread,
      Examples.initial, general, appendEntry] using step
  · change localHistory finish.val.val general = _
    rw [equal]
    simp [nextView, event, localHistory, next, isArchived, findThread, Examples.initial,
      general, appendEntry]
    rfl

/-- 全体外形でも general の archive 遷移は成立しない。 -/
theorem generalArchiveExample (t : State) (r : Result) :
    ¬ system.step initialState (.archive general) r t :=
  systemGuarantees.noGeneralArchive

/-- 理想側では同じ内容を異なる時刻の完全な書込み値として表せる。 -/
example : let first : Nat × Nat := (7, 10); let second : Nat × Nat := (7, 11)
    first.1 = second.1 ∧ first.2 ≠ second.2 := by decide

/-- 完全に同値の書込みであっても二つの履歴位置を占める。 -/
example : ([(7, 10), (7, 10)] : List (Nat × Nat)).length = 2 := by decide

/-- 対象部分の仮定は真であり、全体外形の条件付き保証が成立する。 -/
theorem systemSatisfies : Satisfies system := fun _ => systemGuarantees

/-- 指定対象の存在を状態に含めた個別外形の条件付き保証。 -/
theorem individualSatisfies (id : Nat) : Individual.Satisfies (individual id) :=
  fun _ => individualGuarantees id

/-- 作成から archive まで、一意性を各基底 Step で保つ。 -/
theorem exampleArchivedUnique : Unique exampleArchived := by
  have created : Unique exampleCreated := by
    apply uniquePreserved Examples.initial (.create .operator 1 11) exampleCreated
    · constructor <;> decide
    · exact initialUnique
  have written : Unique exampleWritten := by
    apply uniquePreserved exampleCreated (.append .operator 1 (.note 42)) exampleWritten
    · constructor <;> decide
    · exact created
  apply uniquePreserved exampleWritten (.archive .operator 1) exampleArchived
  · constructor <;> decide
  · exact written

/-- archive 済み追記は全体外形でも理由付き拒否となる非空の一段。 -/
theorem systemRejectExample : ∃ s t : State,
    system.step s (.append (1 : Nat)) .archived t ∧
    system.history s = system.history t ∧ system.history s ≠ [] := by
  let start : State := ⟨exampleArchived, exampleArchivedUnique⟩
  have one : Step exampleArchived (.append .operator 1 (.note 43)) exampleRejected := by
    constructor <;> decide
  obtain ⟨finish, same, projected⟩ := projectStep start (.append .operator 1 (.note 43)) exampleRejected one
  refine ⟨start, finish, ?_, ?_, ?_⟩
  · have r : result (.append .operator 1 (.note 43)) exampleRejected = .archived := by decide
    rw [r] at projected
    exact projected
  · change exampleArchived.durable.entries.map (fun e => (e.thread, e)) =
      finish.val.durable.entries.map (fun e => (e.thread, e))
    rw [same, exampleRun.2.2.1]
  · change exampleArchived.durable.entries.map (fun e => (e.thread, e)) ≠ []
    decide

/-- 履歴のある archive 対象への拒否も個別外形の一段に写る。 -/
theorem individualRejectExample : ∃ s t : IndividualState 1,
    (individual 1).step s .append .archived t ∧
    (individual 1).history s = (individual 1).history t ∧
    (individual 1).history s ≠ [] := by
  have present : existsThread exampleArchived 1 := by
    simp [existsThread, findThread, exampleArchived, exampleWritten, exampleCreated,
      Examples.initial, next, changeThread, isArchived, appendEntry, general]
  let start : IndividualState 1 := ⟨⟨exampleArchived, exampleArchivedUnique⟩, present⟩
  have one : Step exampleArchived (.append .operator 1 (.note 43)) exampleRejected := by
    constructor <;> decide
  obtain ⟨finish, same, projected⟩ := projectIndividualStep 1 start (.append .operator 1 (.note 43)) exampleRejected one
  refine ⟨start, finish, ?_, ?_, ?_⟩
  · have r : result (.append .operator 1 (.note 43)) exampleRejected = .archived := by decide
    rw [r] at projected
    exact projected
  · change localHistory exampleArchived 1 = localHistory finish.val.val 1
    rw [same]
    simp [localHistory, exampleRun.2.2.1]
  · change localHistory exampleArchived 1 ≠ []
    decide

/-- 旧初期条件だけでは排除されない、同じ ID の archive 状態が異なる二つの Thread。 -/
def duplicateInitial : View :=
  ⟨⟨[⟨general, 0, false⟩, ⟨1, 10, true⟩, ⟨1, 20, false⟩], [], []⟩, emptyVolatile, true⟩

/-- 重複状態では一覧の ID と先頭一致の検索が食い違う。 -/
theorem duplicateInitialMismatch : InitialView duplicateInitial ∧ ¬ Unique duplicateInitial ∧
    1 ∈ (listed duplicateInitial).map (·.id) ∧ isArchived duplicateInitial 1 = true := by
  constructor
  · exact ⟨0, [⟨1, 10, true⟩, ⟨1, 20, false⟩], rfl⟩
  · simp [Unique, duplicateInitial, listed, isArchived, findThread, general]

end OperatorAgent.Thread.ThreadDialogue
