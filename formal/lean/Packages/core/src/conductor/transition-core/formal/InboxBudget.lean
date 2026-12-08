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

structure Gate where
  batch : Nat
  reason : Reason
  deriving Repr, BEq, DecidableEq

structure Item where
  id : Nat
  exempt : Bool
  deriving Repr, BEq, DecidableEq

inductive Phase where
  | selected | checking | ready | sending | unknown | exhausted | oversized | acknowledging
  deriving Repr, BEq, DecidableEq

inductive Origin where
  | initial | recovery | explicit
  deriving Repr, BEq, DecidableEq

structure Attempt where
  id : Nat
  origin : Origin
  invoked : Bool
  deriving Repr, BEq, DecidableEq

structure Batch where
  id : Nat
  items : List Nat
  exempt : Bool
  phase : Phase
  units : Nat
  recovery : Bool := false
  attempt : Option Attempt := none
  deriving Repr, BEq, DecidableEq

structure State where
  items : List Item := []
  batches : List Batch := []
  gates : List Gate := []
  hold : Bool := false
  discard : Option Gate := none
  deriving Repr, BEq, DecidableEq

inductive RestoreKind where
  | unknown | size
  deriving Repr, BEq, DecidableEq

/-- restore 入力の値。gate や status は入力の count / kind から下部で決める。 -/
structure Restored where
  id : Nat
  items : List Nat
  units : Nat
  kind : RestoreKind
  exempt : Bool
  deriving Repr, BEq, DecidableEq

inductive Outcome where
  | finished | unknown | explicitFailure
  deriving Repr, BEq, DecidableEq

inductive Event where
  | restore (items : List Item) (batches : List Restored) (hold : Bool)
  | select (batch : Nat) (items : List Nat)
  | start (batch attempt : Nat) (origin : Origin)
  | invoked (attempt : Nat)
  | preTransient (attempt : Nat)
  | result (attempt : Nat) (outcome : Outcome)
  | sizeResult (batch : Nat) (within : Bool)
  | ackResult (batch : Nat) (committed : Bool)
  | discard (batch : Nat) (reason : Reason)
  | discardResult (batch : Nat) (reason : Reason) (committed : Bool)
  deriving Repr, BEq, DecidableEq

/-- 比較する action / observation の共通形。空欄は捏造しない。 -/
structure Effect where
  kind : String
  batch : Nat
  items : List Nat := []
  attempt : Option Nat := none
  reason : Option String := none
  deriving Repr, BEq, DecidableEq

abbrev Transition := State × List Effect

def originName : Origin → String
  | .initial => "initial" | .recovery => "restartRecovery" | .explicit => "operatorResend"

def reasonName : Reason → String
  | .budget => "retryExhausted" | .size => "sizeBlocked" | .ack => "ackPending"

def findBatch (s : State) (id : Nat) : Option Batch := s.batches.find? (·.id == id)

def findAttempt (s : State) (id : Nat) : Option Batch :=
  s.batches.find? fun b => b.attempt.any (·.id == id)

def replaceBatch (s : State) (b : Batch) : State :=
  { s with batches := s.batches.map fun old => if old.id == b.id then b else old }

def addGate (gates : List Gate) (g : Gate) : List Gate :=
  if gates.contains g then gates else gates ++ [g]

def removeGate (gates : List Gate) (g : Gate) : List Gate := gates.filter (· != g)

def removeBatchAndItems (s : State) (b : Batch) : State :=
  { s with batches := s.batches.filter (·.id != b.id),
           items := s.items.filter (fun i => !b.items.contains i.id) }

def distinct (ids : List Nat) : Bool := ids.eraseDups.length == ids.length

def selectEligible (s : State) (id : Nat) (items : List Nat) : Bool :=
  s.gates.isEmpty && (findBatch s id).isNone && !items.isEmpty && distinct items &&
  items.all (fun id => s.items.any (·.id == id)) &&
  items.all (fun id => !s.batches.any (fun b => b.items.contains id)) &&
  (!s.hold || items.all (fun id => (s.items.find? (·.id == id)).any (·.exempt)))

def startEligible (s : State) (b : Batch) (origin : Origin) : Bool :=
  let gate : Gate := ⟨b.id, .budget⟩
  let allowed := if origin == .explicit then
      b.phase == .exhausted && s.gates.contains gate && s.gates.all (· == gate)
    else s.gates.isEmpty &&
      (if origin == .initial then b.phase == .ready else b.phase == .unknown && b.recovery)
  allowed && b.attempt.isNone && (!s.hold || b.exempt)

def restoredBatch (limit : Nat) (r : Restored) : Batch :=
  let exhausted := decide (limit ≤ r.units)
  { id := r.id, items := r.items, exempt := if r.kind == .unknown then true else r.exempt,
    phase := if r.kind == .size then .oversized else if exhausted then .exhausted else .unknown,
    units := r.units, recovery := r.kind == .unknown && !exhausted }

def restoredGates (batches : List Batch) : List Gate :=
  batches.flatMap fun b => match b.phase with
    | .exhausted => [⟨b.id, .budget⟩]
    | .oversized => [⟨b.id, .size⟩]
    | _ => []

/-- 局所遷移。未対応の event はこの型に入れず、adapter が連続性を打ち切る。 -/
def step (limit : { n : Nat // 0 < n }) (s : State) (e : Event) : Transition :=
  let unchanged : Transition := (s, [])
  match e with
  | .restore items restored hold =>
      let batches := restored.map (restoredBatch limit.val)
      ({ items := items, batches := batches, gates := restoredGates batches,
         hold := hold, discard := none }, [])
  | .select id items =>
      if !selectEligible s id items then unchanged else
      let exempt := items.all fun id => (s.items.find? (·.id == id)).any (·.exempt)
      let b : Batch := { id := id, items := items, exempt := exempt, phase := .checking, units := 0 }
      ({ s with batches := s.batches ++ [b] },
        [{ kind := "preflight", batch := id, items := items },
         { kind := "scheduled", batch := id, items := items }])
  | .start id attempt origin =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        if !startEligible s b origin then unchanged else
        let next := { b with phase := .sending, attempt := some ⟨attempt, origin, false⟩,
                             recovery := if origin == .recovery then false else b.recovery }
        (replaceBatch s next, [{ kind := "start", batch := id, items := b.items,
                                 attempt := some attempt, reason := some (originName origin) }])
  | .invoked id =>
      match findAttempt s id with
      | none => unchanged
      | some b => match b.attempt with
        | none => unchanged
        | some a =>
          if a.invoked then unchanged else
          let next := { b with units := if a.origin == .explicit then b.units else b.units + 1,
                               attempt := some { a with invoked := true } }
          (replaceBatch s next, [{ kind := "dispatched", batch := b.id, items := b.items,
                                   attempt := some id }])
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
          (replaceBatch s next, [{ kind := "retryPreCall", batch := b.id, items := b.items,
                                   reason := some (originName a.origin) }])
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
            ({ next with gates := addGate next.gates ⟨b.id, .ack⟩ },
              [{ kind := "persistAck", batch := b.id, items := b.items }])
          else
            let units := if a.origin != .explicit && !a.invoked then b.units + 1 else b.units
            let exhausted := a.origin == .explicit || decide (limit.val ≤ units)
            let next := replaceBatch s { b with units := units, attempt := none, phase := if exhausted then .exhausted else .unknown }
            ({ next with gates := if exhausted then addGate next.gates ⟨b.id, .budget⟩ else next.gates },
              if exhausted then [{ kind := "notify", batch := b.id, reason := some "retryExhausted" }] else [])
  | .sizeResult id within =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        if b.phase != .checking then unchanged
        else if within then (replaceBatch s { b with phase := .ready }, [])
        else
          let next := replaceBatch s { b with phase := .oversized }
          ({ next with gates := addGate next.gates ⟨id, .size⟩ },
            [{ kind := "notify", batch := id, reason := some "sizeBlocked" }])
  | .ackResult id committed =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        if b.phase != .acknowledging then unchanged
        else if !committed then (s, [{ kind := "retryAck", batch := id },
                                      { kind := "notify", batch := id, reason := some "ackPending" }])
        else
          let next := removeBatchAndItems s b
          ({ next with gates := next.gates.filter (fun g => g.batch != id ||
              (g.reason != .ack && g.reason != .budget)) }, [])
  | .discard id reason =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        let g : Gate := ⟨id, reason⟩
        if (reason != .budget && reason != .size) || !s.gates.contains g ||
            (b.phase != .exhausted && b.phase != .oversized) || s.discard.isSome then unchanged
        else ({ s with discard := some g }, [{ kind := "persistDiscard", batch := id,
                                                 items := b.items, reason := some (reasonName reason) }])
  | .discardResult id reason committed =>
      match findBatch s id with
      | none => unchanged
      | some b =>
        let g : Gate := ⟨id, reason⟩
        if s.discard != some g then unchanged
        else if !committed then ({ s with discard := none },
          [{ kind := "notify", batch := id, reason := some "discardFailed" }])
        else
          let next := removeBatchAndItems s b
          ({ next with discard := none, gates := removeGate next.gates g },
            [{ kind := "discarded", batch := id, items := b.items }])

end ConductorTransitionContract.InboxBudget
