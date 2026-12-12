import «core».src.conductor.«transition-core».formal.Send

/-! # 型付き部分復元境界

確認済み unknown batch と各 owner の部分入力を組み立てる候補である。gate は入力を保持するが、
全 phase や ack / discard phase の復元、保存 I/O、入力の真正性、owner への commit や dispatch 抑止は扱わない。`validated` と freshness は
調整役の確認入力であり、保存成功や内容の完全性を Lean が証明するものではない。 -/
namespace ConductorTransitionContract.TypedRestore
open ConductorTransitionContract

abbrev Key := InboxBudget.BatchKey Nat

/-- unknown batch の部分入力。欠落した属性を既知の空や false と同一視しない。 -/
structure InboxEntry where
  key : Key
  workflow : Workflow
  members : List Nat
  selectedMembers : Option (List (Selection.Event Nat))
  exempt : Bool
  /-- 外側 none は未知、some none は確認済みの先行結果なし。 -/
  lastAttempt : Option (Option Nat)
  recovery : Option Bool
  generation : Nat
  units : Nat
  charges : List (InboxBudget.Charge Nat)
  deriving DecidableEq

/-- 履歴 owner が確認した部分履歴。未記述の過去履歴を空と推測しない。 -/
structure HistoryInput where
  attempts : List (History.AttemptFact Nat)
  results : List (History.ResultFact Nat)
  seen : List Nat
  deriving DecidableEq

/-- 通常 hold の所在と選択状態。入力全体の none は未知であり、空列とは異なる。 -/
structure HoldInput where
  enabled : Bool
  queue : List (HoldItem Nat)
  held : List (HoldItem Nat)
  autonomousTurns : Nat
  batchState : Selection.BatchState
  deriving DecidableEq

/-- 本文の正本への参照。実体の検証や取得は content owner の責務。 -/
structure ContentRef where
  item : Nat
  reference : Nat
  deriving BEq, DecidableEq

/-- すべての owner の入力と調整役の確認を要求する。none と some [] は異なる。 -/
structure Input where
  snapshot : Nat
  revision : Nat
  validated : Bool
  items : Option (List (InboxBudget.Item Nat))
  batches : Option (List InboxEntry)
  gates : Option (List (InboxBudget.Gate Nat))
  seenAttempts : Option (List Nat)
  history : Option HistoryInput
  hold : Option HoldInput
  contents : Option (List ContentRef)
  deriving DecidableEq

/-- 確認済み durable 正本から調整役が得る freshness。 -/
structure Freshness where
  appliedSnapshots : List Nat
  latestRevision : Nat
  generations : List (Key × Nat)
  deriving BEq, DecidableEq

/-- 未記述の discard 等を空と仮定しない inbox owner の部分入力。 -/
structure InboxFragment where
  items : List (InboxBudget.Item Nat)
  batches : List (InboxBudget.Batch Nat)
  budget : InboxBudget.BudgetLedger Key
  generations : InboxBudget.BudgetLedger Key
  charges : List (InboxBudget.Charge Nat)
  seenAttempts : List Nat
  gates : List (InboxBudget.Gate Nat)
  deriving DecidableEq

/-- 正本を重複させない owner ごとの部分入力。 -/
structure Owners where
  inbox : InboxFragment
  history : HistoryInput
  hold : HoldState Nat
  workflows : List (Key × Workflow)
  contents : List ContentRef
  deriving DecidableEq

/-- installed と freshness は組立候補であり、永続 commit を意味しない。 -/
structure Coordinator where
  freshness : Option Freshness
  installed : Option Owners := none
  deriving DecidableEq

def distinct {α : Type} [BEq α] (xs : List α) : Bool := InboxBudget.distinct xs

/-- 確認入力の局所整合のみ。完全な snapshot の検証ではない。 -/
def consistent (items : List (InboxBudget.Item Nat)) (entries : List InboxEntry)
    (gates : List (InboxBudget.Gate Nat)) (seenAttempts : List Nat) (hist : HistoryInput)
    (hold : HoldInput) (contents : List ContentRef) (fresh : Freshness) : Bool :=
  let keys := entries.map (·.key)
  let members := entries.flatMap (·.members)
  let normalMembers := (entries.filter (fun entry => entry.key.scope == .normal)).flatMap (·.members)
  let heldItems := hold.queue.map (·.id) ++ hold.held.map (·.id)
  let needed := items.map (·.id) ++ normalMembers ++ heldItems
  distinct keys && distinct (items.map (·.id)) && distinct members && distinct heldItems &&
  distinct needed && distinct (contents.map (·.item)) &&
  (contents.map (·.item)).all (fun id => needed.contains id) &&
  needed.all (fun id => (contents.map (·.item)).contains id) &&
  entries.all (fun entry => entry.members.all (fun id =>
    if entry.key.scope == .durable then (items.map (·.id)).contains id
    else !(items.map (·.id)).contains id)) &&
  distinct (fresh.generations.map (·.1)) && distinct seenAttempts && distinct hist.seen &&
  (hist.attempts.map (·.id)).all (fun id => seenAttempts.contains id && hist.seen.contains id) &&
  distinct (hist.attempts.map (·.id)) && distinct (hist.results.map (·.id)) &&
  hist.attempts.all (fun fact => match fact.batch with
    | .known key => keys.contains key
    | .unknown => false) &&
  hist.results.all (fun result => result.attemptIndex.any fun index =>
    (hist.attempts[index]?).any (fun fact => fact.id == result.id)) &&
  distinct gates && gates.all (fun gate => keys.contains gate.batch) &&
  entries.all (fun entry =>
    !entry.members.isEmpty && entry.recovery.isSome &&
    entry.lastAttempt.any (fun last => match last with
      | none => true
      | some id => hist.attempts.any (fun fact => fact.id == id && fact.batch == .known entry.key &&
          fact.members == .known entry.members) &&
          hist.results.any (fun result => result.id == id)) &&
    (fresh.generations.find? (fun pair => pair.1 == entry.key)).any (fun pair => pair.2 <= entry.generation) &&
    (entry.selectedMembers.map (fun events => events.map (·.id) == entry.members)).getD false &&
    entry.charges.all (fun charge => charge.batch == entry.key && charge.generation <= entry.generation &&
      hist.attempts.any (fun fact => fact.id == charge.attempt && fact.batch == .known entry.key)) &&
    distinct (entry.charges.map (fun charge => (charge.attempt, charge.generation))) &&
    (entry.charges.filter (fun charge => charge.generation == entry.generation && !charge.excluded)).length <= entry.units)

/-- 組立は owner candidate であり、保存や適用を行わない。 -/
private def assemble (items : List (InboxBudget.Item Nat)) (entries : List InboxEntry)
    (gates : List (InboxBudget.Gate Nat)) (seenAttempts : List Nat) (hist : HistoryInput)
    (hold : HoldInput) (contents : List ContentRef) : Owners :=
  let batches : List (InboxBudget.Batch Nat) := entries.map fun e =>
    { id := e.key, items := e.members, selectedMembers := e.selectedMembers,
      exempt := e.exempt, phase := .unknown, recovery := e.recovery.getD false,
      lastAttempt := e.lastAttempt.getD none }
  let inbox : InboxFragment :=
    { items := items, batches := batches, budget := entries.map (fun e => (e.key, e.units)),
      generations := entries.map (fun e => (e.key, e.generation)), charges := entries.flatMap (·.charges),
      seenAttempts := seenAttempts, gates := gates }
  let held : HoldState Nat :=
    { enabled := hold.enabled, queue := hold.queue, held := hold.held,
      autonomousTurns := hold.autonomousTurns, batchState := hold.batchState }
  { inbox := inbox, history := hist, hold := held,
    workflows := entries.map (fun e => (e.key, e.workflow)), contents := contents }

/-- 正本への適用・freshness の確定と部分失敗後の回復は調整役の未接続責務。 -/
def prepare (state : Coordinator) (input : Input) : Coordinator := Id.run do
  if state.installed.isSome || !input.validated then return state
  let some fresh := state.freshness | return state
  if fresh.appliedSnapshots.contains input.snapshot || input.revision <= fresh.latestRevision then return state
  let some items := input.items | return state
  let some entries := input.batches | return state
  let some gates := input.gates | return state
  let some seenAttempts := input.seenAttempts | return state
  let some history := input.history | return state
  let some hold := input.hold | return state
  let some contents := input.contents | return state
  if !consistent items entries gates seenAttempts history hold contents fresh then return state
  let generations := entries.foldl (fun ledger entry =>
    InboxBudget.budgetSet ledger entry.key entry.generation) fresh.generations
  let nextFresh : Freshness := ⟨input.snapshot :: fresh.appliedSnapshots, input.revision, generations⟩
  return { freshness := some nextFresh, installed := some (assemble items entries gates seenAttempts history hold contents) }

/-- 再開には別途、全 owner の外部 commit 確認と他の未モデル化責務の確認が必要。 -/
def mayResume (state : Coordinator) (allOwnersCommitted : Bool) : Bool :=
  state.installed.isSome && allOwnersCommitted

end ConductorTransitionContract.TypedRestore
