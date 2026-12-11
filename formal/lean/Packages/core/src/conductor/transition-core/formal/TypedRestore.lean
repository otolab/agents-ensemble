import «core».src.conductor.«transition-core».formal.Send

/-! # 確認済み interrupted snapshot の型付き復元境界

保存 I/O、snapshot の真正性・一貫性・完全性確認、owner への commit と dispatch 抑止は
実行層の調整役。これは interrupted batch に限定した純粋な組立候補であり、既存の
`inboxRestore` や `stepConductor` に接続した runtime ではない。別の batch / stop / ack /
未完了 I/O を含む snapshot の完全復元は扱わない。`validated` は調整役の確認入力であり、
Lean が保存成功や内容の真正性を証明するものではない。 -/
namespace ConductorTransitionContract.TypedRestore
open ConductorTransitionContract

abbrev Key := InboxBudget.BatchKey Nat

/-- inbox owner が所有する中断 batch と、その対象世代の計上情報。 -/
structure InboxEntry where
  key : Key
  workflow : Workflow
  members : List Nat
  selectedMembers : Option (List (Selection.Event Nat))
  exempt : Bool
  /-- 外側 none は未知、some none は確認済みの先行結果なし。 -/
  lastAttempt : Option (Option Nat)
  recovery : Option Bool
  interrupted : InboxBudget.Attempt Nat
  generation : Nat
  units : Nat
  charges : List (InboxBudget.Charge Nat)
  deriving DecidableEq

/-- 履歴 owner の確認済み履歴。中断は結果不明に読み替えない。 -/
structure HistoryInput where
  attempts : List (History.AttemptFact Nat)
  results : List (History.ResultFact Nat)
  interruptions : List (Key × Nat × Nat)
  /-- 履歴 owner が確認した seen ID。attempt 列だけから完全性を推測しない。 -/
  seen : List Nat
  deriving DecidableEq

/-- hold owner の所在と選択状態。空の列は既知の空、入力全体の none は未知。 -/
structure HoldInput where
  enabled : Bool
  queue : List (HoldItem Nat)
  held : List (HoldItem Nat)
  autonomousTurns : Nat
  batchState : Selection.BatchState
  deriving DecidableEq

/-- 順序 owner に渡す先行責務。barrier は既存 interruptOrder と同一視しない。 -/
structure OrderInput where
  interruptOrder : List (InterruptOrder Nat)
  heldBatches : List Key
  readyBatches : List Key
  barriers : List (Key × Nat)
  deriving DecidableEq

/-- 本文の正本への参照。実体の検証や取得は content owner の責務。 -/
structure ContentRef where
  item : Nat
  reference : Nat
  deriving BEq, DecidableEq

/-- none は未知、some [] は確認済みの空。全欄と調整役の確認を要求する。 -/
structure Input where
  snapshot : Nat
  revision : Nat
  validated : Bool
  items : Option (List (InboxBudget.Item Nat))
  batches : Option (List InboxEntry)
  gates : Option (List (InboxBudget.Gate Nat))
  /-- inbox owner の過去の seenAttempt は batch 履歴だけから推測しない。 -/
  seenAttempts : Option (List Nat)
  history : Option HistoryInput
  hold : Option HoldInput
  order : Option OrderInput
  contents : Option (List ContentRef)
  deriving DecidableEq

/-- 確認済み durable 正本から調整役が得る freshness。空の台帳も既知の値。 -/
structure Freshness where
  appliedSnapshots : List Nat
  latestRevision : Nat
  generations : List (Key × Nat)
  deriving BEq, DecidableEq

/-- inbox owner の部分復元入力。未記述の discard 等を空と仮定しない。 -/
structure InboxFragment where
  items : List (InboxBudget.Item Nat)
  batches : List (InboxBudget.Batch Nat)
  budget : InboxBudget.BudgetLedger Key
  generations : InboxBudget.BudgetLedger Key
  charges : List (InboxBudget.Charge Nat)
  seenAttempts : List Nat
  gates : List (InboxBudget.Gate Nat)
  deriving DecidableEq

/-- owner ごとの部分入力。未記述の履歴、barriers、内容参照は既存 reducer への配線前。 -/
structure Owners where
  inbox : InboxFragment
  history : HistoryInput
  hold : HoldState Nat
  interruptOrder : List (InterruptOrder Nat)
  heldBatches : List Key
  readyBatches : List Key
  barriers : List (Key × Nat)
  /-- workflow は inbox の scope と別で、request owner が保持する。 -/
  workflows : List (Key × Workflow)
  contents : List ContentRef
  deriving DecidableEq

/-- 組立前は常に停止。installed は owner に渡す候補であり実 commit ではない。
    freshness は組立時の候補であり、永続的な適用済み記録とは限らない。 -/
structure Coordinator where
  freshness : Option Freshness
  installed : Option Owners := none
  deriving DecidableEq

def distinct {α : Type} [BEq α] (xs : List α) : Bool := InboxBudget.distinct xs

/-- confirmed input のうち局所的に照合できる最小条件。これだけで完全な検証ではない。 -/
def consistent (items : List (InboxBudget.Item Nat)) (entries : List InboxEntry)
    (gates : List (InboxBudget.Gate Nat)) (seenAttempts : List Nat) (hist : HistoryInput) (hold : HoldInput)
    (order : OrderInput) (contents : List ContentRef) (fresh : Freshness) : Bool :=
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
  distinct (fresh.generations.map (·.1)) &&
  distinct seenAttempts && distinct hist.seen &&
  (hist.attempts.map (·.id)).all (fun id => seenAttempts.contains id && hist.seen.contains id) &&
  distinct (hist.attempts.map (·.id)) && distinct (hist.results.map (·.id)) &&
  hist.attempts.all (fun fact => match fact.batch with
    | .known key => keys.contains key
    | .unknown => false) &&
  distinct (hist.interruptions.map (fun (_, attempt, _) => attempt)) &&
  hist.results.all (fun result => result.attemptIndex.any fun index =>
    (hist.attempts[index]?).any (fun fact => fact.id == result.id)) &&
  hist.interruptions.all (fun (key, attempt, _) =>
    hist.attempts.any (fun fact => fact.id == attempt && fact.batch == .known key) &&
      !hist.results.any (fun result => result.id == attempt)) &&
  gates.all (fun gate => keys.contains gate.batch) && distinct gates &&
  distinct (order.interruptOrder.map (·.batch)) &&
  distinct (order.interruptOrder.map (·.trigger)) && distinct order.barriers &&
  distinct (order.heldBatches ++ order.readyBatches) &&
  (order.heldBatches ++ order.readyBatches).all (fun key => keys.contains key) &&
  keys.all (fun key => (order.heldBatches ++ order.readyBatches).contains key) &&
  order.heldBatches == (order.interruptOrder.filter (fun e => order.heldBatches.contains e.batch)).map (·.batch) &&
  order.readyBatches == (order.interruptOrder.filter (fun e => order.readyBatches.contains e.batch)).map (·.batch) &&
  (hold.enabled || order.heldBatches.isEmpty) &&
  order.barriers.all (fun (key, _) => keys.contains key) &&
  entries.all (fun entry =>
    !entry.members.isEmpty &&
    entry.interrupted.generation == some entry.generation && entry.recovery.isSome &&
    entry.lastAttempt.any (fun last => match last with
      | none => true
      | some id => hist.attempts.any (fun fact => fact.id == id && fact.batch == .known entry.key) &&
          hist.results.any (fun result => result.id == id)) &&
    (fresh.generations.find? (fun pair => pair.1 == entry.key)).any (fun pair => pair.2 <= entry.generation) &&
    (entry.selectedMembers.map (fun events => events.map (·.id) == entry.members)).getD false &&
    (hist.attempts.filter (fun fact => fact.batch == .known entry.key)).getLast?.any
      (fun fact => fact.id == entry.interrupted.id && fact.members == .known entry.members &&
        fact.origin == .known entry.interrupted.origin) &&
    hist.interruptions.contains (entry.key, entry.interrupted.id, entry.generation) &&
    entry.charges.all (fun charge => charge.batch == entry.key && charge.generation <= entry.generation &&
      hist.attempts.any (fun fact => fact.id == charge.attempt && fact.batch == .known entry.key)) &&
    distinct (entry.charges.map (fun charge => (charge.attempt, charge.generation))) &&
    (entry.charges.filter (fun charge => charge.generation == entry.generation && !charge.excluded)).length <= entry.units &&
    (if entry.interrupted.invoked && entry.interrupted.origin != .explicit then
      entry.charges.any (fun charge => charge.attempt == entry.interrupted.id &&
        charge.generation == entry.generation && charge.excluded)
      else !entry.charges.any (fun charge => charge.attempt == entry.interrupted.id &&
        charge.generation == entry.generation)) &&
    order.interruptOrder.any (fun entryOrder => entryOrder.batch == entry.key &&
      entryOrder.attempt == entry.interrupted.id && entryOrder.generation == entry.generation &&
      entryOrder.disposition == .parked)) &&
  order.interruptOrder.all (fun entry => keys.contains entry.batch && entry.disposition == .parked)

/-- 各 owner の型へ組み立てる。正本の重複を避け membership と charge は inbox に置く。 -/
private def assemble (items : List (InboxBudget.Item Nat)) (entries : List InboxEntry)
    (gates : List (InboxBudget.Gate Nat)) (seenAttempts : List Nat) (hist : HistoryInput) (hold : HoldInput)
    (order : OrderInput) (contents : List ContentRef) : Owners :=
  let batches : List (InboxBudget.Batch Nat) := entries.map fun e =>
    { id := e.key, items := e.members, selectedMembers := e.selectedMembers,
      exempt := e.exempt, phase := .interrupted, recovery := e.recovery.getD false,
      interruptedAttempt := some e.interrupted, lastAttempt := e.lastAttempt.getD none }
  let inbox : InboxFragment :=
    { items := items, batches := batches, budget := entries.map (fun e => (e.key, e.units)),
      generations := entries.map (fun e => (e.key, e.generation)), charges := entries.flatMap (·.charges),
      seenAttempts := seenAttempts, gates := gates }
  let held : HoldState Nat :=
    { enabled := hold.enabled, queue := hold.queue, held := hold.held,
      autonomousTurns := hold.autonomousTurns, batchState := hold.batchState }
  { inbox := inbox, history := hist, hold := held, interruptOrder := order.interruptOrder,
    heldBatches := order.heldBatches, readyBatches := order.readyBatches, barriers := order.barriers,
    workflows := entries.map (fun e => (e.key, e.workflow)), contents := contents }

/-- 成功は各 owner と freshness の組立候補であり、実際の commit や dispatch 再開を意味しない。
    複数 owner への適用と freshness の確定・失敗時の回復は調整役の未接続責務。 -/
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
  let some order := input.order | return state
  let some contents := input.contents | return state
  if !consistent items entries gates seenAttempts history hold order contents fresh then return state
  let generations := entries.foldl (fun ledger entry =>
    InboxBudget.budgetSet ledger entry.key entry.generation) fresh.generations
  let nextFresh : Freshness := ⟨input.snapshot :: fresh.appliedSnapshots, input.revision, generations⟩
  return { freshness := some nextFresh, installed := some (assemble items entries gates seenAttempts history hold order contents) }

/-- 調整役の停止状態。実際の再開には別途 owner への commit と他の未モデル化責務の確認が必要。 -/
def mayResume (state : Coordinator) (allOwnersCommitted : Bool) : Bool :=
  state.installed.isSome && allOwnersCommitted

end ConductorTransitionContract.TypedRestore
