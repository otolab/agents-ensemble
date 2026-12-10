import «core».src.conductor.«transition-core».formal.Selection

/-!
# dispatch hold の局所契約

項目の識別、保留と選択は process 内の局所状態である。ID は caller が与え、永続 ID を
意味しない。選択と除去は別操作とし、選択は send 開始・配送を意味しない。
単独 operator 選択は caller が確認した適格性と、競合のない事前状態に限る。
一般選択では `selection` の属性が必要で、欠落時は未記述とする。caller は同一 ID を同じ
TS object identity に対応づけ、`kind` / `trigger` / `operatorEligible` と選択属性を矛盾させない。
属性の真実性、選択前の stale permission の除去、実行層、永続化と復元は未接続である。
-/
namespace ConductorTransitionContract

/-- worker は全件選択領域で turn 上限を判定できる。その他の対象は種類を保留する。 -/
inductive HoldKind where
  | worker | holdable | operatorInput | reconnect | permissionStall
  deriving DecidableEq, Repr

/-- 明示された免除だけが hold を通過する。 -/
def holdExempt (kind : HoldKind) : Bool :=
  kind == .operatorInput || kind == .reconnect || kind == .permissionStall

/-- caller が識別する項目と、その hold 上の種類。 -/
structure HoldItem (Id : Type) where
  id : Id
  kind : HoldKind
  /-- trigger でない項目は通常 queue の stall 選択に使わない。 -/
  trigger : Bool := true
  /-- 非 idle かつ既定 byte 上限内であることを、caller が項目の入力から確認した値。 -/
  operatorEligible : Bool := false
  /-- 一般選択に必要な属性。none は旧来の狭い射影であり、その項目を調べる一般選択は未記述。 -/
  selection : Option Selection.EventData := none
  deriving DecidableEq, Repr

/-- 一般選択用の属性を、同じ項目 ID に結び付ける。 -/
def selectionEvent {Id : Type} (item : HoldItem Id) : Option (Selection.Event Id) :=
  item.selection.map fun data => { toEventData := data, id := item.id }

/-- connectivity は非 trigger でも保留する。属性がない旧射影は従来の判定を使う。 -/
def isHoldable {Id : Type} (item : HoldItem Id) : Bool :=
  match item.selection with
  | some data => data.kind == .connectivity ||
      (data.mode == .trigger && data.kind != .operator && data.kind != .reconnect && data.kind != .stall)
  | none => !holdExempt item.kind && item.trigger

/-- queue と held は異なる場所。解除後も held は消えない。 -/
structure HoldState (Id : Type) where
  enabled : Bool := false
  queue : List (HoldItem Id) := []
  held : List (HoldItem Id) := []
  autonomousTurns : Nat := 0
  /-- 選択の source と continuation。 -/
  batchState : Selection.BatchState := {}
  deriving DecidableEq, Repr

/-- 明示切替。項目の所在と turn 数は変更しない。 -/
def setHold {Id : Type} (state : HoldState Id) (enabled : Bool) : HoldState Id :=
  { state with enabled := enabled }

/--
hold 中は caller が渡した queue の対象を held の末尾に保留し、免除項目を queue に残す。
hold がないときは状態を変えない。入力 queue と現実の queue の同一性は caller の責務。
-/
def bufferHold {Id : Type} (state : HoldState Id) (items : List (HoldItem Id)) : HoldState Id :=
  let held := items.filter isHoldable
  if state.enabled && !held.isEmpty then
    { state with
      held := state.held ++ held
      queue := items.filter (fun item => !isHoldable item) }
  else state

/--
選択前の状態のみで決める全件選択の狭い領域。通常 queue が空で、解除済み held が非空の
worker のみからなり、全件が turn 上限内である。通常 queue の immediate 競合がないため、
continuation や source の優先順位に依存しない。全件 branch は operator byte 制限を通らない。
shutdown / inbox gate は呼出し側が別に判定する。領域外は対象外ではなく、まだ未接続。
-/
def allHeldDomain {Id : Type} (state : HoldState Id) (maxTurns : Nat) : Bool :=
  !state.enabled && state.queue.isEmpty && !state.held.isEmpty &&
    state.held.all (fun item => item.kind == .worker) &&
    (maxTurns == 0 || state.autonomousTurns < maxTurns)

/--
通常 queue に単独の trigger operator message があり、held に競合候補がない領域。
項目の `operatorEligible` は caller が本文と idle policy を事前に調べた入力であり、
event の byte 制限が検査済みであることは別の `holdSelect` 引数で表す。
-/
def singleOperatorDomain {Id : Type} (state : HoldState Id) : Bool :=
  !state.enabled && state.held.isEmpty && match state.queue with
    | [item] => item.kind == .operatorInput && item.trigger && item.operatorEligible
    | _ => false

/-- hold 中、単一の trigger stall が通常 queue にある場合の狭い選択領域。 -/
def singleStallDomain {Id : Type} (state : HoldState Id) : Bool :=
  state.enabled && match state.queue with
    | [item] => item.kind == .permissionStall && item.trigger
    | _ => false

/-- 領域内で held 全体をそのまま選択する。状態から除去はしない。 -/
def selectAllHeld {Id : Type} (state : HoldState Id) (maxTurns : Nat) : Option (List Id) :=
  if allHeldDomain state maxTurns then some (state.held.map (·.id)) else none

/-- 保留からの除去は選択と別。除去可能性の判定は caller の責務。 -/
def removeHeld {Id : Type} [DecidableEq Id] (state : HoldState Id) (ids : List Id) : HoldState Id :=
  { state with held := state.held.filter (fun item => !ids.contains item.id) }

/-- 選択結果と、その所在。選択だけでは queue も held も減らない。 -/
structure DispatchSelection (Id : Type) where
  result : Selection.Selection Id
  fromHeld : Bool
  deriving DecidableEq, Repr

/--
現行の通常 queue と held の選択。none は候補なし、外側の none は属性不足を表す。
held 全件が turn 条件を満たす場合は mode を見ずに全件を選ぶ。held の部分選択は
TS 同様、idle を許可し byte 上限には既定値を使う。
-/
def selectDispatch {Id : Type} [BEq Id] (state : HoldState Id) (maxTurns : Nat)
    (idleAllowed : Bool) (byteLimit : Option Nat) : Option (Option (DispatchSelection Id)) := do
  let queue ← state.queue.mapM selectionEvent
  let normal := Selection.selectBatch queue state.batchState state.autonomousTurns maxTurns idleAllowed byteLimit
  if let some selected := normal then
    if Selection.immediate selected.batch.source then
      return some ⟨selected, false⟩
  if !state.enabled && !state.held.isEmpty then
    let held ← state.held.mapM selectionEvent
    let all := held.all fun event => Selection.canSend event state.autonomousTurns maxTurns
    let selected := if all then
      some (Selection.Selection.mk ⟨held, .held⟩ [])
      else Selection.selectBatch held state.batchState state.autonomousTurns maxTurns
    if let some result := selected then
      return some ⟨result, true⟩
  return normal.map fun selected => ⟨selected, false⟩

end ConductorTransitionContract
