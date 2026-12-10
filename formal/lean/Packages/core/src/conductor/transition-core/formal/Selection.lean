import «core».src.conductor.«transition-core».formal.Base

/-!
# conductor dispatch batch 選択の局所契約

`conductor-transition-core.ts` の `selectDispatchBatchCore` と batch state を、
process-local ID・文字列 source・自然数 byte 数の射影で記述する。caller は object identity
に対応する一意な ID と、実際の mode・source・UTF-8 byte 数を与える。`none` byte 上限は
TS の負数による制限無効、既定値は 1048576。`Source.held` は driver の合成に使う印であり
通常 selector が生成する source key ではない。event の本文、異常な JS number、予約、queue
waiter、provider 送信や runtime 同値性は対象外。
-/

namespace ConductorTransitionContract.Selection

/-- 振る舞いに関係する event 種別。 -/
inductive EventKind where
  | operator | reconnect | permission | stall | workerCompleted | workerFailed
  | workerRecovered | github | connectivity | recoveryReport
  deriving Repr, BEq, DecidableEq
/-- dispatch mode。 -/
inductive Mode where
  | trigger | inform | telemetry
  deriving Repr, BEq, DecidableEq
/-- ID を除く、選択に必要な event の属性。 -/
structure EventData where
  kind : EventKind
  name : String := ""
  mode : Mode := .trigger
  idle : Bool := false
  bytes : Nat := 0
  deriving Repr, BEq, DecidableEq

/-- event の同一性と選択属性。ID は caller が object identity に対応づける。 -/
structure Event (Id : Type := Nat) extends EventData where
  id : Id
  deriving Repr, BEq, DecidableEq
/-- dispatch の source。 -/
inductive Source where
  | operator | reconnect | permission | stall | worker (name : String) | github | recoveryReport | held
  deriving Repr, BEq, DecidableEq
/-- event の source key。 -/
def source {Id : Type} (e : Event Id) : Source :=
  match e.kind with
  | .operator => .operator | .reconnect => .reconnect | .permission => .permission
  | .stall => .stall | .workerCompleted | .workerFailed | .workerRecovered => .worker e.name
  | .github | .connectivity => .github | .recoveryReport => .recoveryReport
/-- held より先に選択する immediate source。 -/
def immediate (s : Source) : Bool := s == .operator || s == .reconnect || s == .permission

/-- 単独で dispatch を起こせるか。 -/
def isTrigger {Id : Type} (e : Event Id) : Bool := e.mode == .trigger
/-- 自律ターン上限下でも送信可能か。0 は無制限。 -/
def canSend {Id : Type} (e : Event Id) (turns maxTurns : Nat) : Bool :=
  e.kind == .operator || e.kind == .reconnect || e.kind == .permission ||
  e.kind == .stall || e.kind == .recoveryReport || maxTurns == 0 || turns < maxTurns

/-- object identity が一致する event をすべて除去する。 -/
def removeEvents {Id : Type} [BEq Id] (q selected : List (Event Id)) : List (Event Id) :=
  q.filter fun e => !(selected.any fun s => s.id == e.id)

/-- 前回 source と continuation の消費状態。 -/
structure BatchState where
  last : Option Source := none
  consumed : Bool := false
  deriving Repr, BEq, DecidableEq
/-- 一度の dispatch に選ばれた event と source。 -/
structure Batch (Id : Type := Nat) where
  events : List (Event Id)
  source : Source
  deriving Repr, BEq, DecidableEq
/-- 送信後、次の worker continuation を有効にする。 -/
def afterSend (s : Source) : BatchState := ⟨some s, false⟩
/-- 選択した worker continuation の消費を記録する。 -/
def consumeContinuation {Id : Type} (s : BatchState) (b : Batch Id) : BatchState :=
  match s.last with
  | some (.worker n) => if !s.consumed && b.source == .worker n then { s with consumed := true } else s
  | _ => s
/-- 静的優先度。source 内では最小値を使う。 -/
def priority {Id : Type} (e : Event Id) : Nat :=
  match e.kind with
  | .operator => 0 | .permission | .reconnect | .recoveryReport => 1
  | .workerFailed | .workerRecovered => 2 | .workerCompleted => 3
  | .github => 4 | .stall => 5 | .connectivity => 6
/-- 指定条件で batch の主体になれるか。 -/
def eligible {Id : Type} (e : Event Id) (turns maxTurns : Nat) (idleAllowed : Bool) : Bool :=
  (e.kind != .operator || !e.idle || idleAllowed) && isTrigger e && canSend e turns maxTurns
/-- operator batch を先頭から byte 上限まで取る。 -/
def boundOperator {Id : Type} (events : List (Event Id)) (limit : Nat) (used : Nat := 0) : List (Event Id) :=
  match events with
  | [] => []
  | e :: rest => if e.kind != .operator || e.bytes > limit || used + e.bytes > limit then []
      else e :: boundOperator rest limit (used + e.bytes)
/-- source ごとの最小優先度と最初の位置で静的 source を選ぶ。 -/
def staticSource {Id : Type} (es : List (Event Id)) : Option Source := _root_.Id.run do
  let mut best : Option (Source × Nat) := none
  for e in es do
    let key := source e
    let p := (es.filter (fun x => source x == key)).foldl (fun n x => min n (priority x)) (priority e)
    match best with
    | none => best := some (key, p)
    | some (_, old) => if p < old then best := some (key, p)
  return best.map Prod.fst
/-- 選択結果と残りの queue。 -/
structure Selection (Id : Type := Nat) where
  batch : Batch Id
  remaining : List (Event Id)
  deriving Repr, BEq, DecidableEq
/-- 現行の優先順位、同梱、operator byte 上限に従って選択する。 -/
def selectBatch {Id : Type} [BEq Id] (q : List (Event Id)) (s : BatchState) (turns maxTurns : Nat)
    (idleAllowed : Bool := true) (byteLimit : Option Nat := some 1048576) : Option (Selection Id) := do
  let es := q.filter fun e => eligible e turns maxTurns idleAllowed
  if es.isEmpty then none else
    let keys := es.map source
    let chosen ← if keys.contains .operator then some .operator
      else if keys.contains .permission then some .permission
      else match s.last with
        | some (.worker n) => if !s.consumed && keys.contains (.worker n) then some (.worker n) else staticSource es
        | _ => staticSource es
    let batch := q.filter fun e => source e == chosen &&
      (eligible e turns maxTurns idleAllowed || (e.mode == .inform && canSend e turns maxTurns))
    let batch := if chosen == .operator then match byteLimit with
      | some n => boundOperator batch n
      | none => batch
      else batch
    if batch.isEmpty then none else some ⟨⟨batch, chosen⟩, removeEvents q batch⟩

end ConductorTransitionContract.Selection
