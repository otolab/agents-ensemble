import Lean
import core.formal.conductor.«transition-core».InboxBudget
import core.formal.ConductorTrace.TraceIdentity

/-! 共有 fixture から inbox gate の入力と局所射影を独立に変換する。TS の状態は受け取らない。 -/
open Lean Bridges.Oracle
open ConductorTransitionContract.InboxBudget

namespace Bridges.Oracle.InboxBudgetTrace

def field (j : Json) (name : String) : Except String Json := j.getObjVal? name

def arrayField (j : Json) (name : String) : Except String (List Json) := do
  match j.getObjVal? name with
  | .error _ => pure []
  | .ok v => pure (← v.getArr?).toList

/-- attempt は通常 send と同じ対応を使う。 -/
def attemptField (ids j : Json) (name : String) : Except String Nat := do
  TraceIdentity.attempt ids ⟨← j.getObjValAs? String name⟩

/-- inbox item の文字列を型付き境界に通す。 -/
def itemField (ids j : Json) (name : String) : Except String Nat := do
  TraceIdentity.item ids ⟨← j.getObjValAs? String name⟩

/-- inbox batch の文字列を型付き境界に通す。 -/
def batchField (ids j : Json) (name : String) : Except String Nat := do
  TraceIdentity.batch ids ⟨← j.getObjValAs? String name⟩

/-- member の列は item の名前空間で変換し、順序を保つ。 -/
def itemsField (ids j : Json) (name : String) : Except String (List Nat) := do
  (← arrayField j name).mapM fun value => do
    TraceIdentity.item ids ⟨← fromJson? value⟩

def natField (j : Json) (name : String) : Except String Nat := do
  let n ← j.getObjValAs? Nat name
  if n > 9007199254740991 then throw "budget exceeds safe integer" else pure n

def boolDefault (j : Json) (name : String) (fallback : Bool := false) : Except String Bool :=
  match j.getObjVal? name with
  | .error _ => pure fallback
  | .ok v => fromJson? v

def exempt (j : Json) : Except String Bool := do
  let k ← j.getObjValAs? String "holdClass"
  if ["ordinary", "permissionStall", "githubConnectivity", "deliveryUnknown", "processResume"].contains k
  then pure (k != "ordinary") else throw "unknown inbox hold class"

def item (ids j : Json) : Except String Item := do
  return { id := ← itemField ids j "id", exempt := ← exempt j }

def reason : String → Except String Reason
  | "retryExhausted" => pure .budget
  | "sizeBlocked" => pure .size
  | "ackPending" => pure .ack
  | _ => throw "unknown stop reason"

def origin : String → Except String Origin
  | "initial" => pure .initial
  | "restartRecovery" => pure .recovery
  | "operatorResend" => pure .explicit
  | _ => throw "unknown send reason"

def phase : String → Except String Phase
  | "selected" => pure .selected | "sizeChecking" => pure .checking
  | "ready" => pure .ready | "sending" => pure .sending
  | "deliveryUnknown" => pure .unknown | "retryExhausted" => pure .exhausted
  | "sizeBlocked" => pure .oversized | "ackPending" => pure .acknowledging
  | _ => throw "unknown batch phase"

def gate (ids j : Json) : Except String Gate := do
  return { batch := ← batchField ids j "batchId", reason := ← reason (← j.getObjValAs? String "kind") }

def attempt (ids j : Json) : Except String Attempt := do
  return { id := ← attemptField ids j "attemptId", origin := ← origin (← j.getObjValAs? String "reason"),
           invoked := ← j.getObjValAs? Bool "invoked" }

def batch (ids j : Json) : Except String (Batch × Nat) := do
  let a ← match j.getObjVal? "sendAttempt" with
    | .error _ | .ok .null => pure none
    | .ok value => some <$> attempt ids value
  return ({ id := ← batchField ids j "id", items := ← itemsField ids j "itemIds",
            exempt := ← exempt j, phase := ← phase (← j.getObjValAs? String "status"),
            recovery := ← boolDefault j "restartRecoveryAvailable", attempt := a },
          ← natField j "automaticRetryBudgetUnits")

def initial (ids j : Json) : Except String State := do
  let hold ← boolDefault j "dispatchHold"
  match j.getObjVal? "durableInbox" with
  | .error _ => pure { hold := hold }
  | .ok inbox =>
    let items ← (← arrayField inbox "pendingItems").mapM (item ids)
    let entries ← (← arrayField inbox "batches").mapM (batch ids)
    if !distinct (entries.map (fun entry => entry.1.id)) then throw "duplicate batch id"
    let batches := entries.map Prod.fst
    let budget := entries.map (fun entry => (entry.1.id, entry.2))
    let gates ← (← arrayField inbox "stopGates").mapM (gate ids)
    let discard ← match inbox.getObjVal? "pendingDiscard" with
      | .error _ | .ok .null => pure none
      | .ok v => some <$> (do
          return { batch := ← batchField ids v "batchId", reason := ← reason (← v.getObjValAs? String "gateKind") })
    pure { items := items, batches := batches, budget := budget, gates := gates, hold := hold, discard := discard }

def restored (ids j : Json) (kind : RestoreKind) : Except String Restored := do
  let isExempt ← if kind == .unknown then pure true else exempt j
  return { id := ← batchField ids j "id", items := ← itemsField ids j "itemIds",
           units := ← natField j "automaticRetryBudgetUnits", kind := kind, exempt := isExempt }

def event (ids j : Json) : Except String (Option Event) := do
  let kind ← j.getObjValAs? String "type"
  match kind with
  | "inbox.restore" =>
    let items ← (← arrayField j "pendingItems").mapM (item ids)
    let unknown ← (← arrayField j "deliveryUnknownBatches").mapM fun v => restored ids v .unknown
    let size ← (← arrayField j "sizeBlockedBatches").mapM fun v => restored ids v .size
    return some (.restore items (unknown ++ size) (← j.getObjValAs? Bool "dispatchHold"))
  | "inbox.batch.select" => return some (.select (← batchField ids j "batchId") (← itemsField ids j "itemIds"))
  | "inbox.batch.start" => return some (.start (← batchField ids j "batchId") (← attemptField ids j "attemptId")
      (← origin (← j.getObjValAs? String "reason")))
  | "inbox.send.invoked" => return some (.invoked (← attemptField ids j "attemptId"))
  | "inbox.send.preInvocationTransientFailure" => return some (.preTransient (← attemptField ids j "attemptId"))
  | "inbox.send.result" =>
    let outcome ← match (← j.getObjValAs? String "outcome") with
      | "finished" => pure Outcome.finished
      | "deliveryUnknown" => pure Outcome.unknown
      | "operatorResendFailureConfirmed" => pure Outcome.explicitFailure
      | _ => throw "unknown send outcome"
    return some (.result (← attemptField ids j "attemptId") outcome)
  | "inbox.sizePreflight.result" => return some (.sizeResult (← batchField ids j "batchId") (← j.getObjValAs? Bool "withinLimit"))
  | "inbox.deliveryAck.result" => return some (.ackResult (← batchField ids j "batchId") (← j.getObjValAs? Bool "committed"))
  | "inbox.batch.discard" => return some (.discard (← batchField ids j "batchId") (← reason (← j.getObjValAs? String "gateKind")))
  | "inbox.batch.discard.result" => return some (.discardResult (← batchField ids j "batchId")
      (← reason (← j.getObjValAs? String "gateKind")) (← j.getObjValAs? Bool "committed"))
  | _ => return none

def opt {α : Type} (f : α → Json) : Option α → Json
  | none => .null | some v => f v

def phaseName : Phase → String
  | .selected => "selected" | .checking => "sizeChecking" | .ready => "ready"
  | .sending => "sending"
  | .unknown => "deliveryUnknown" | .exhausted => "retryExhausted"
  | .oversized => "sizeBlocked" | .acknowledging => "ackPending"

def gateJson (g : Gate) : Json := Json.mkObj [("batch", toJson g.batch.id), ("reason", toJson (reasonName g.reason))]

def attemptJson (a : Attempt) : Json := Json.mkObj [("id", toJson a.id), ("origin", toJson (originName a.origin)),
  ("invoked", toJson a.invoked)]

def batchJson (budget : BudgetLedger (BatchKey Nat)) (b : Batch) : Json := Json.mkObj [
  ("id", toJson b.id.id), ("items", toJson b.items), ("exempt", toJson b.exempt),
  ("phase", toJson (phaseName b.phase)), ("units", toJson (budgetLookup budget b.id)), ("recovery", toJson b.recovery),
  ("attempt", opt attemptJson b.attempt)]

def stateJson (s : State) : Json := Json.mkObj [
  ("items", toJson (s.items.map fun i => Json.mkObj [("id", toJson i.id), ("exempt", toJson i.exempt)])),
  ("batches", toJson ((s.batches.filter (fun b => b.id.scope == .durable)).map (batchJson s.budget))),
  ("gates", toJson ((s.gates.filter (fun g => g.batch.scope == .durable)).map gateJson)),
  ("hold", toJson s.hold), ("discard", opt gateJson s.discard)]

def effectJson (e : Effect) : Json := Json.mkObj [
  ("kind", toJson e.kind), ("batch", toJson e.batch.id), ("items", toJson e.items),
  ("attempt", opt toJson e.attempt), ("reason", opt toJson e.reason)]

def effectsJson (es : List Effect) : Json := toJson (es.map effectJson)

end Bridges.Oracle.InboxBudgetTrace
