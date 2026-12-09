import «core».src.conductor.«transition-core».formal.Base

/-!
# inbox の gate と自動 retry budget の局所契約

復元、選択、呼出しと結果、size、ack、discard の間に必要な複数 batch と item の射影。
ID・初期値・入力の妥当性は caller の責務であり、保存や実呼出し、外側 conductor の
lease / lifecycle、完全な membership / tombstone 契約を意味しない。通知は action であり
受領ではない。閾値は正のパラメータで、設定可能性を表さない。
-/
namespace ConductorTransitionContract.InboxBudget

inductive Reason where
  | budget | size | ack
  deriving Repr, BEq, DecidableEq

structure Gate (Id : Type := Nat) where
  batch : Id
  reason : Reason
  deriving Repr, BEq, DecidableEq

structure Item (Id : Type := Nat) where
  id : Id
  exempt : Bool
  deriving Repr, BEq, DecidableEq

inductive Phase where
  | selected | checking | ready | sending | unknown | exhausted | oversized | acknowledging
  deriving Repr, BEq, DecidableEq

inductive Origin where
  | initial | recovery | explicit
  deriving Repr, BEq, DecidableEq

structure Attempt (Id : Type := Nat) where
  id : Id
  origin : Origin
  invoked : Bool
  deriving Repr, BEq, DecidableEq

structure Batch (Id : Type := Nat) where
  id : Id
  items : List Id
  exempt : Bool
  phase : Phase
  recovery : Bool := false
  attempt : Option (Attempt Id) := none
  deriving Repr, BEq, DecidableEq

/-- batch の有無に依存しない有限 budget 台帳。未登録 ID は 0。 -/
abbrev BudgetLedger (Id : Type) := List (Id × Nat)

/-- 台帳の先頭一致を読み、ID が未登録なら 0 を返す。 -/
def budgetLookup {Id : Type} [BEq Id] (ledger : BudgetLedger Id) (id : Id) : Nat :=
  match ledger.find? (fun entry => entry.1 == id) with
  | some entry => entry.2
  | none => 0

/-- 対象 ID の過去 entry を取り除き、明示された値を一度だけ格納する。 -/
def budgetSet {Id : Type} [BEq Id] (ledger : BudgetLedger Id) (id : Id) (units : Nat) : BudgetLedger Id :=
  (id, units) :: ledger.filter (fun entry => entry.1 != id)

/-- 現在の読値に一単位加え、同じ台帳へ設定する。 -/
def budgetIncrement {Id : Type} [BEq Id] (ledger : BudgetLedger Id) (id : Id) : BudgetLedger Id :=
  budgetSet ledger id (budgetLookup ledger id + 1)

/-- 対象 ID を設定すると、対象の読値は設定値になる。 -/
@[simp] theorem budgetLookup_set_self (ledger : BudgetLedger Nat) (id units : Nat) :
    budgetLookup (budgetSet ledger id units) id = units := by
  unfold budgetLookup budgetSet
  rw [List.find?_cons]
  have h : (id == id) = true := by
    change decide (id = id) = true
    exact decide_eq_true rfl
  rw [h]

/-- 対象と異なる ID の読値は設定で変化しない。 -/
@[simp] theorem budgetLookup_set_other (ledger : BudgetLedger Nat) (id other units : Nat) (h : other ≠ id) :
    budgetLookup (budgetSet ledger id units) other = budgetLookup ledger other := by
  have h' : id ≠ other := Ne.symm h
  have hb : (id == other) = false := by
    change decide (id = other) = false
    exact decide_eq_false h'
  have hf : ∀ l : BudgetLedger Nat,
      (l.filter (fun e => e.1 != id)).find? (fun e => e.1 == other) =
        l.find? (fun e => e.1 == other) := by
    intro l
    induction l with
    | nil => rfl
    | cons x xs ih =>
      rcases x with ⟨k, v⟩
      by_cases hk : k = id <;> by_cases ho : k = other
      · exact False.elim (h (ho.symm.trans hk))
      · subst k
        have hb : (id == other) = false := by
          change decide (id = other) = false
          exact decide_eq_false h'
        have he : (id != id) = false := by
          change (!(id == id)) = false
          rw [show (id == id) = true from decide_eq_true rfl]
          rfl
        simp only [List.filter_cons, List.find?_cons, he, hb]
        exact ih
      · subst k
        have he : (other != id) = true := by
          change (!(other == id)) = true
          rw [show (other == id) = false from decide_eq_false h]
          rfl
        have hb : (other == other) = true := by
          change decide (other = other) = true
          exact decide_eq_true rfl
        simp only [List.filter_cons, List.find?_cons, he, hb, ↓reduceIte]
      · have he : (k != id) = true := by
          change (!(k == id)) = true
          rw [show (k == id) = false from decide_eq_false hk]
          rfl
        have hb : (k == other) = false := by
          change decide (k = other) = false
          exact decide_eq_false ho
        simp only [List.filter_cons, List.find?_cons, he, hb, ↓reduceIte]
        exact ih
  unfold budgetLookup budgetSet
  rw [List.find?_cons, hb, hf]

/-- ledger に現れない ID の値は 0。任意状態とそこからの全有限 run で support は有限。 -/
theorem budgetLookup_unregistered (ledger : BudgetLedger Nat) (id : Nat)
    (h : id ∉ ledger.map Prod.fst) : budgetLookup ledger id = 0 := by
  induction ledger with
  | nil => rfl
  | cons x xs ih =>
    rcases x with ⟨k, v⟩
    simp only [List.map_cons, List.mem_cons, not_or] at h
    have hb : (k == id) = false := by simp [Ne.symm h.1]
    simpa only [budgetLookup, List.find?_cons, hb, Bool.false_eq_true, ↓reduceIte] using ih h.2

/-- 有限 support を与えた旧 total function は、batch を生成せず同じ読値に表現できる。 -/
theorem budgetLookup_of_finite_support (f : Nat → Nat) (support : List Nat)
    (h : ∀ id, id ∉ support → f id = 0) (id : Nat) :
    budgetLookup (support.map (fun k => (k, f k))) id = f id := by
  have present : ∀ (support : List Nat) (id : Nat), id ∈ support →
      budgetLookup (support.map (fun k => (k, f k))) id = f id := by
    intro support id member
    induction support with
    | nil => simp at member
    | cons k rest ih =>
      by_cases eq : k = id
      · subst k; simp [budgetLookup]
      · have tail : id ∈ rest := by simpa [Ne.symm eq] using member
        have hb : (k == id) = false := by simp [eq]
        simpa only [List.map_cons, budgetLookup, List.find?_cons, hb, Bool.false_eq_true, ↓reduceIte] using ih tail
  by_cases member : id ∈ support
  · exact present support id member
  · have z : f id = 0 := h id member
    have notIn : id ∉ (support.map (fun k => (k, f k))).map Prod.fst := by simpa using member
    rw [budgetLookup_unregistered _ _ notIn, z]

/-- inbox が所有する状態。hold は外側の conductor が所有する。 -/
structure Core (Id : Type := Nat) where
  items : List (Item Id) := []
  batches : List (Batch Id) := []
  budget : BudgetLedger Id := []
  gates : List (Gate Id) := []
  discard : Option (Gate Id) := none
  deriving Repr, BEq, DecidableEq

/-- 内側 reducer の呼出し時の局所 view。hold は外側から与える。 -/
structure State (Id : Type := Nat) where
  items : List (Item Id) := []
  batches : List (Batch Id) := []
  budget : BudgetLedger Id := []
  gates : List (Gate Id) := []
  hold : Bool := false
  discard : Option (Gate Id) := none
  deriving Repr, BEq, DecidableEq

/-- 各 batch の count は唯一の台帳から読む。 -/
def Core.batchUnits {Id : Type} [BEq Id] (core : Core Id) : List Nat :=
  core.batches.map fun batch => budgetLookup core.budget batch.id

/-- 一時 view でも batch の count は同じ台帳から読む。 -/
def State.batchUnits {Id : Type} [BEq Id] (state : State Id) : List Nat :=
  state.batches.map fun batch => budgetLookup state.budget batch.id

/-- 外側が所有する hold と inbox state から一時的な view を作る。 -/
def Core.view {Id : Type} (core : Core Id) (hold : Bool) : State Id :=
  { items := core.items, batches := core.batches, budget := core.budget, gates := core.gates,
    discard := core.discard, hold := hold }

/-- 一時 view から inbox が所有する欄だけを取り出す。 -/
def State.core {Id : Type} (state : State Id) : Core Id :=
  { items := state.items, batches := state.batches, budget := state.budget, gates := state.gates,
    discard := state.discard }

inductive RestoreKind where
  | unknown | size
  deriving Repr, BEq, DecidableEq

/-- restore 入力の値。gate や status は入力の count / kind から下部で決める。 -/
structure Restored (Id : Type := Nat) where
  id : Id
  items : List Id
  units : Nat
  kind : RestoreKind
  exempt : Bool
  deriving Repr, BEq, DecidableEq

inductive Outcome where
  | finished | unknown | explicitFailure
  deriving Repr, BEq, DecidableEq

inductive Event (Id : Type := Nat) where
  | restore (items : List (Item Id)) (batches : List (Restored Id)) (hold : Bool)
  | select (batch : Id) (items : List Id)
  | start (batch attempt : Id) (origin : Origin)
  | invoked (attempt : Id)
  | preTransient (attempt : Id)
  | result (attempt : Id) (outcome : Outcome)
  | sizeResult (batch : Id) (within : Bool)
  | ackResult (batch : Id) (committed : Bool)
  | discard (batch : Id) (reason : Reason)
  | discardResult (batch : Id) (reason : Reason) (committed : Bool)
  deriving Repr, BEq, DecidableEq

/-- 比較する action / observation の共通形。空欄は捏造しない。 -/
structure Effect (Id : Type := Nat) where
  kind : String
  batch : Id
  items : List Id := []
  attempt : Option Id := none
  reason : Option String := none
  deriving Repr, BEq, DecidableEq

abbrev Transition (Id : Type := Nat) := State Id × List (Effect Id)

/-- 内側一段の受理事実。batch は実際に内側 step が参照した受理前の値。
履歴ではなく、内側拒否には付かない。外側 conductor gate の受理は含まない。 -/
inductive Accepted (Id : Type := Nat) where
  | restore (items : List (Item Id)) (batches : List (Restored Id)) (hold : Bool)
  | select (batch : Id) (items : List Id)
  | start (batch : Batch Id) (attempt : Id) (origin : Origin)
  | invoked (batch : Batch Id) (attempt : Attempt Id)
  | preTransient (batch : Batch Id) (attempt : Attempt Id)
  | result (batch : Batch Id) (attempt : Attempt Id) (outcome : Outcome)
  | size (batch : Batch Id) (within : Bool)
  | ack (batch : Batch Id) (committed : Bool)
  | discardRequested (batch : Batch Id) (reason : Reason)
  | discard (batch : Batch Id) (reason : Reason) (committed : Bool)
  deriving Repr, BEq, DecidableEq

/-- 既存の state / effects と同一分岐で返す一時的な受理情報。 -/
structure StepResult (Id : Type := Nat) where
  state : State Id
  effects : List (Effect Id)
  accepted : Option (Accepted Id) := none
  deriving Repr, BEq, DecidableEq

def originName : Origin → String
  | .initial => "initial" | .recovery => "restartRecovery" | .explicit => "operatorResend"

def reasonName : Reason → String
  | .budget => "retryExhausted" | .size => "sizeBlocked" | .ack => "ackPending"

def findBatch {Id : Type} [BEq Id] (s : State Id) (id : Id) : Option (Batch Id) := s.batches.find? (·.id == id)

def findAttempt {Id : Type} [BEq Id] (s : State Id) (id : Id) : Option (Batch Id) :=
  s.batches.find? fun b => b.attempt.any (·.id == id)

def replaceBatch {Id : Type} [BEq Id] (s : State Id) (b : Batch Id) : State Id :=
  { s with batches := s.batches.map fun old => if old.id == b.id then b else old }

def addGate {Id : Type} [BEq Id] (gates : List (Gate Id)) (g : Gate Id) : List (Gate Id) :=
  if gates.contains g then gates else gates ++ [g]

def removeGate {Id : Type} [BEq Id] (gates : List (Gate Id)) (g : Gate Id) : List (Gate Id) := gates.filter (· != g)

def removeBatchAndItems {Id : Type} [BEq Id] (s : State Id) (b : Batch Id) : State Id :=
  { s with batches := s.batches.filter (·.id != b.id),
           items := s.items.filter (fun i => !b.items.contains i.id) }

def distinct {Id : Type} [BEq Id] (ids : List Id) : Bool := ids.eraseDups.length == ids.length

def selectEligible {Id : Type} [BEq Id] (s : State Id) (id : Id) (items : List Id) : Bool :=
  s.gates.isEmpty && (findBatch s id).isNone && !items.isEmpty && distinct items &&
  items.all (fun id => s.items.any (·.id == id)) &&
  items.all (fun id => !s.batches.any (fun b => b.items.contains id)) &&
  (!s.hold || items.all (fun id => (s.items.find? (·.id == id)).any (·.exempt)))

def startEligible {Id : Type} [BEq Id] (s : State Id) (b : Batch Id) (origin : Origin) : Bool :=
  let gate : Gate Id := ⟨b.id, .budget⟩
  let allowed := if origin == .explicit then
      b.phase == .exhausted && s.gates.contains gate && s.gates.all (· == gate)
    else s.gates.isEmpty &&
      (if origin == .initial then b.phase == .ready else b.phase == .unknown && b.recovery)
  allowed && b.attempt.isNone && (!s.hold || b.exempt)

def restoredBatch {Id : Type} (limit : Nat) (r : Restored Id) : Batch Id :=
  let exhausted := decide (limit ≤ r.units)
  { id := r.id, items := r.items, exempt := if r.kind == .unknown then true else r.exempt,
    phase := if r.kind == .size then .oversized else if exhausted then .exhausted else .unknown,
    recovery := r.kind == .unknown && !exhausted }

def restoredGates {Id : Type} (batches : List (Batch Id)) : List (Gate Id) :=
  batches.flatMap fun b => match b.phase with
    | .exhausted => [⟨b.id, .budget⟩]
    | .oversized => [⟨b.id, .size⟩]
    | _ => []

/-- 局所遷移と同じ分岐から一時的な受理事実を返す。 -/
def stepDetailed {Id : Type} [BEq Id] (limit : { n : Nat // 0 < n }) (s : State Id) (e : Event Id) : StepResult Id :=
  let unchanged : StepResult Id := ⟨s, [], none⟩
  match e with
  | .restore items restored hold =>
      if !distinct (restored.map (·.id)) then unchanged else
      let batches := restored.map (restoredBatch limit.val)
      let budget := restored.foldl (fun ledger r => budgetSet ledger r.id r.units) s.budget
      ⟨{ items := items, batches := batches, budget := budget, gates := restoredGates batches,
         hold := hold, discard := none }, [], some (.restore items restored hold)⟩
  | .select id items =>
      if !selectEligible s id items then unchanged else
      let exempt := items.all fun id => (s.items.find? (·.id == id)).any (·.exempt)
      let b : Batch Id := { id := id, items := items, exempt := exempt, phase := .checking }
      ⟨{ s with batches := s.batches ++ [b], budget := budgetSet s.budget id 0 },
        [{ kind := "preflight", batch := id, items := items },
         { kind := "scheduled", batch := id, items := items }], some (.select id items)⟩
  | .start id attempt origin =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        if !startEligible s b origin then unchanged else
        let next := { b with phase := .sending, attempt := some ⟨attempt, origin, false⟩,
                             recovery := if origin == .recovery then false else b.recovery }
        ⟨replaceBatch s next, [{ kind := "start", batch := id, items := b.items,
                                 attempt := some attempt, reason := some (originName origin) }],
          some (.start b attempt origin)⟩
  | .invoked id =>
      match findAttempt s id with
      | none => unchanged
      | some b => match b.attempt with
        | none => unchanged
        | some a =>
          if a.invoked then unchanged else
          let next := { b with attempt := some { a with invoked := true } }
          let budget := if a.origin == .explicit then s.budget else budgetIncrement s.budget b.id
          ⟨{ replaceBatch s next with budget := budget },
            [{ kind := "dispatched", batch := b.id, items := b.items, attempt := some id }],
            some (.invoked b a)⟩
  | .preTransient id =>
      match findAttempt s id with
      | none => unchanged
      | some b => match b.attempt with
        | none => unchanged
        | some a =>
          if a.invoked then unchanged else
          let phase := match a.origin with
            | .initial => Phase.ready | .recovery => Phase.unknown | .explicit => Phase.exhausted
          let next := { b with phase := phase, attempt := none,
                               recovery := if a.origin == .recovery then true else b.recovery }
          ⟨replaceBatch s next, [{ kind := "retryPreCall", batch := b.id, items := b.items,
                                   reason := some (originName a.origin) }], some (.preTransient b a)⟩
  | .result id outcome =>
      match findAttempt s id with
      | none => unchanged
      | some b => match b.attempt with
        | none => unchanged
        | some a =>
          if (!a.invoked && outcome != .unknown) ||
              (outcome == .explicitFailure && a.origin != .explicit) then unchanged
          else if outcome == .finished then
            let next := replaceBatch s { b with phase := .acknowledging, attempt := none }
            ⟨{ next with gates := addGate next.gates ⟨b.id, .ack⟩ },
              [{ kind := "persistAck", batch := b.id, items := b.items }], some (.result b a outcome)⟩
          else
            let budget := if a.origin != .explicit && !a.invoked then budgetIncrement s.budget b.id else s.budget
            let units := budgetLookup budget b.id
            let exhausted := a.origin == .explicit || decide (limit.val ≤ units)
            let next := replaceBatch s { b with attempt := none, phase := if exhausted then .exhausted else .unknown }
            ⟨{ next with budget := budget, gates := if exhausted then addGate next.gates ⟨b.id, .budget⟩ else next.gates },
              if exhausted then [{ kind := "notify", batch := b.id, reason := some "retryExhausted" }] else [],
              some (.result b a outcome)⟩
  | .sizeResult id within =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        if b.phase != .checking then unchanged
        else if within then ⟨replaceBatch s { b with phase := .ready }, [], some (.size b true)⟩
        else
          let next := replaceBatch s { b with phase := .oversized }
          ⟨{ next with gates := addGate next.gates ⟨id, .size⟩ },
            [{ kind := "notify", batch := id, reason := some "sizeBlocked" }], some (.size b false)⟩
  | .ackResult id committed =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        if b.phase != .acknowledging then unchanged
        else if !committed then ⟨s, [{ kind := "retryAck", batch := id },
                                      { kind := "notify", batch := id, reason := some "ackPending" }],
                                      some (.ack b false)⟩
        else
          let next := removeBatchAndItems s b
          ⟨{ next with gates := next.gates.filter (fun g => g.batch != id ||
              (g.reason != .ack && g.reason != .budget)) }, [], some (.ack b true)⟩
  | .discard id reason =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        let g : Gate Id := ⟨id, reason⟩
        if (reason != .budget && reason != .size) || !s.gates.contains g ||
            (b.phase != .exhausted && b.phase != .oversized) || s.discard.isSome then unchanged
        else ⟨{ s with discard := some g }, [{ kind := "persistDiscard", batch := id,
                                                 items := b.items, reason := some (reasonName reason) }],
                                                 some (.discardRequested b reason)⟩
  | .discardResult id reason committed =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        let g : Gate Id := ⟨id, reason⟩
        if s.discard != some g then unchanged
        else if !committed then ⟨{ s with discard := none },
          [{ kind := "notify", batch := id, reason := some "discardFailed" }], some (.discard b reason false)⟩
        else
          let next := removeBatchAndItems s b
          ⟨{ next with discard := none, gates := removeGate next.gates g },
            [{ kind := "discarded", batch := id, items := b.items }], some (.discard b reason true)⟩

/-- 従来の state / effects は同じ一段結果から射影する。 -/
def step {Id : Type} [BEq Id] (limit : { n : Nat // 0 < n }) (s : State Id) (e : Event Id) : Transition Id :=
  let result := stepDetailed limit s e
  (result.state, result.effects)

/-- 従来の結果は一段結果の射影であり、二回目の step は呼ばない。 -/
theorem step_eq_projection {Id : Type} [BEq Id] (limit : { n : Nat // 0 < n })
    (s : State Id) (e : Event Id) :
    step limit s e = ((stepDetailed limit s e).state, (stepDetailed limit s e).effects) := rfl

/-- 重複 batch ID の restore は effect を含めて no-op。 -/
theorem restoreDuplicateIdsNoop (limit : { n : Nat // 0 < n }) (s : State)
    (items : List Item) (restored : List Restored) (hold : Bool)
    (h : distinct (restored.map (·.id)) = false) :
    step limit s (.restore items restored hold) = (s, []) := by
  simp [step, stepDetailed, h]

end ConductorTransitionContract.InboxBudget
