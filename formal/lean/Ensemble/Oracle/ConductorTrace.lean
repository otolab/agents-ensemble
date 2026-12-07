import Lean
import core.src.conductor.«transition-core».Contract

/-!
既存下部契約だけを呼ぶ、有限 fixture 用の局所射影。対象外イベント後は
連続性を仮定せず、残りを unmapped とする。payload の True は JSON 互換性の証明でない。
-/

open Lean ConductorTransitionContract

namespace ConductorTrace

/-- JSON 値に対して置く、検証されていない境界の仮定。 -/
def jsonAssumption (_ : Json) : Prop := True

/-- fixture の JSON を不透明な境界値として保持する。 -/
def payload (value : Json) : BoundaryPayload Json jsonAssumption :=
  ⟨value, True.intro⟩

/-- 必須 field を取り出す。 -/
def field (j : Json) (name : String) : Except String Json := j.getObjVal? name

/-- fixture 内だけで定義された ID 対応を参照する。 -/
def identifier (ids : Json) (id : String) : Except String Nat :=
  ids.getObjValAs? Nat id

/-- Option を JSON null または値にする。 -/
def optionalJson {α : Type} (f : α → Json) : Option α → Json
  | none => Json.null
  | some v => f v

/-- Conductor 状態の比較範囲だけを JSON にする。 -/
def conductorStateJson (s : ConductorState Json jsonAssumption) : Json :=
  Json.mkObj [
    ("lease", optionalJson (fun (a, p) => Json.mkObj [
      ("attempt", toJson a), ("payload", p.value)]) s.lease),
    ("agentAvailable", toJson s.agentAvailable),
    ("attention", toJson s.attention),
    ("shutdown", toJson s.shutdown),
    ("inboxBlocked", toJson s.inboxBlocked)]

/-- action の順序を保って JSON にする。 -/
def conductorActionsJson (actions : List (ConductorAction Json jsonAssumption)) : Json :=
  toJson (actions.map fun
    | .startSend attempt p => Json.mkObj [
      ("type", toJson "startSend"), ("attempt", toJson attempt), ("payload", p.value)])

/-- inbox item の識別子と payload の射影。 -/
def inboxItemJson (item : InboxItem Nat Json jsonAssumption) : Json :=
  Json.mkObj [("id", toJson item.id), ("payload", item.payload.value)]

/-- inbox の accept 射影を JSON にする。 -/
def inboxStateJson (s : InboxState Nat Nat Json jsonAssumption) : Json :=
  Json.mkObj [
    ("pendingAcceptances", toJson (s.pendingAcceptances.map inboxItemJson)),
    ("pendingItems", toJson (s.pendingItems.map inboxItemJson)),
    ("discardedItemIds", toJson s.discardedItemIds),
    ("batches", toJson (s.batches.map fun batch => toJson batch.itemIds))]

/-- 復元 batch の ID と通知だけを照合する。item・status・budget は射影外。 -/
def inboxRecoveryStateJson (s : InboxState Nat Nat Json jsonAssumption) : Json :=
  Json.mkObj [("deliveryUnknownBatch", optionalJson (fun (batch : InboxBatch Nat Json jsonAssumption) =>
    Json.mkObj [("id", toJson batch.id),
      ("notice", optionalJson (fun (p : BoundaryPayload Json jsonAssumption) => p.value)
        batch.processResumeNotice)]) s.deliveryUnknownBatch)]

/-- inbox action の順序を保つ。 -/
def inboxActionsJson (actions : List (InboxAction Nat Nat Json jsonAssumption)) : Json :=
  toJson (actions.map fun
    | .persistInboxItem item => Json.mkObj [
      ("type", toJson "persistInboxItem"), ("item", inboxItemJson item)]
    | .startInboxBatchSend batch attempt notice => Json.mkObj [
      ("type", toJson "startInboxBatchSend"), ("batch", toJson batch),
      ("attempt", toJson attempt), ("notice", optionalJson (fun (p : BoundaryPayload Json jsonAssumption) => p.value) notice)])

/-- 比較可能な一段の計算結果。 -/
def calculated (state effects : Json) : Json :=
  Json.mkObj [("status", toJson "calculated"), ("state", state), ("effects", effects)]

/-- 未対応と、以後連続性がない段を分ける。 -/
def unavailable (status reason : String) : Json :=
  Json.mkObj [("status", toJson status), ("reason", toJson reason)]

/-- 初期状態のない option 値を判定する。 -/
def present (j : Json) (name : String) : Bool :=
  match j.getObjVal? name with
  | .ok .null => false
  | .ok _ => true
  | .error _ => false

/-- fixture の部分初期状態を conductor 契約の初期射影に変換する。 -/
def initialConductor (initial : Json) : Except String (ConductorState Json jsonAssumption) := do
  let available ← match initial.getObjVal? "agentAvailable" with
    | .ok v => fromJson? v
    | .error _ => pure true
  if present initial "lease" then throw "initial lease is not supported"
  let inboxBlocked ← match initial.getObjVal? "durableInbox" with
    | .error _ => pure false
    | .ok inbox => match inbox.getObjVal? "stopGates" with
      | .error _ => pure false
      | .ok gates => do
        let values ← gates.getArr?
        pure (!values.isEmpty)
  return { lease := none
           agentAvailable := available
           attention := present initial "attentionAttemptId"
           shutdown := present initial "shutdownMode"
           inboxBlocked := inboxBlocked }

/-- sendRequested に対応する段を実際に計算する。 -/
def conductorStep (ids event : Json) (state : ConductorState Json jsonAssumption) :
    Except String (Option (ConductorState Json jsonAssumption × Json)) := do
  let kind ← event.getObjValAs? String "type"
  if kind != "send.requested" then return none
  let id ← event.getObjValAs? String "attemptId"
  let attempt ← identifier ids id
  let value ← field event "payload"
  let result := stepConductor state (.sendRequested attempt (payload value))
  return some (result.state, calculated (conductorStateJson result.state)
    (conductorActionsJson result.actions))

/-- fixture 中の item を ID 対応表を使って inbox 契約に写す。 -/
def initialInboxItem (ids item : Json) : Except String (InboxItem Nat Json jsonAssumption) := do
  let id ← identifier ids (← item.getObjValAs? String "id")
  return { id := id, payload := payload (← field item "payload") }

/-- 文字列 ID の配列を fixture 固有の一対一表で変換する。 -/
def initialItemIds (ids values : Json) : Except String (List Nat) := do
  (← values.getArr?).toList.mapM fun value => do
    identifier ids (← fromJson? value)

/-- fixture が与えた inbox の初期射影。実際の復元経路や保存を主張しない。 -/
def initialInbox (ids initial : Json) : Except String (InboxState Nat Nat Json jsonAssumption) := do
  match initial.getObjVal? "durableInbox" with
  | .error _ =>
      return { pendingAcceptances := []
               pendingItems := []
               discardedItemIds := []
               batches := []
               deliveryUnknownBatch := none }
  | .ok inbox =>
      let acceptances ← (← (← field inbox "pendingAcceptances").getArr?).toList.mapM (initialInboxItem ids)
      let pending ← (← (← field inbox "pendingItems").getArr?).toList.mapM (initialInboxItem ids)
      let discarded ← initialItemIds ids (← field inbox "discardedItemIds")
      let batches ← (← (← field inbox "batches").getArr?).toList.mapM fun batch => do
        let itemIds ← initialItemIds ids (← field batch "itemIds")
        pure ({ itemIds := itemIds } : InboxBatchMembership Nat)
      return { pendingAcceptances := acceptances
               pendingItems := pending
               discardedItemIds := discarded
               batches := batches
               deliveryUnknownBatch := none }

/-- fixture の制約内で accept、単一 batch 復元、再開通知を計算する。 -/
def inboxStep (ids event : Json) (state : InboxState Nat Nat Json jsonAssumption) :
    Except String (Option (InboxState Nat Nat Json jsonAssumption × Json)) := do
  let kind ← event.getObjValAs? String "type"
  if kind == "inbox.accept" then
    let item ← field event "item"
    let id ← item.getObjValAs? String "id"
    let mapped ← identifier ids id
    let value ← field item "payload"
    let result := stepInbox state (.accept { id := mapped, payload := payload value })
    return some (result.state, calculated (inboxStateJson result.state)
      (inboxActionsJson result.actions))
  else if kind == "inbox.restore" then
    let batches ← (← field event "deliveryUnknownBatches").getArr?
    if batches.size != 1 then throw "recovery projection requires exactly one batch"
    let batch := batches[0]!
    let batchId ← identifier ids (← batch.getObjValAs? String "id")
    let notice ← field batch "processResumeNotice"
    let result := stepInbox state (.restoreDeliveryUnknown batchId (some (payload notice)))
    return some (result.state, calculated (inboxRecoveryStateJson result.state)
      (inboxActionsJson result.actions))
  else if kind == "inbox.batch.start" then
    let reason ← event.getObjValAs? String "reason"
    if reason != "restartRecovery" then return none
    let batch ← identifier ids (← event.getObjValAs? String "batchId")
    let attempt ← identifier ids (← event.getObjValAs? String "attemptId")
    let result := stepInbox state (.startRestartRecovery batch attempt)
    return some (result.state, calculated (inboxRecoveryStateJson result.state)
      (inboxActionsJson result.actions))
  else return none

/-- 一度未対応が現れた後は、残りの段を比較不能とする。 -/
def replay {α : Type} (step : Json → α → Except String (Option (α × Json)))
    (events : List Json) (initial : α) : Except String (List Json) := do
  let mut state := initial
  let mut connected := true
  let mut output := []
  for event in events do
    if !connected then
      output := output ++ [unavailable "unmapped" "先行段の未対応により連続性を失った"]
    else
      match ← step event state with
      | none =>
        connected := false
        output := output ++ [unavailable "unsupported" "対象の下部契約に遷移がない"]
      | some (next, result) =>
        state := next
        output := output ++ [result]
  return output

/-- 共有 fixture の一つの trace を下部契約に限定して再生する。 -/
def runCase (c : Json) : Except String Json := do
  let id ← c.getObjValAs? String "id"
  let mode ← c.getObjValAs? String "projection"
  let initial ← field c "initial"
  let ids ← field c "ids"
  let steps ← (← field c "steps").getArr?
  let events ← steps.toList.mapM (fun s => field s "event")
  let results ← if mode == "conductor" then do
      replay (conductorStep ids) events (← initialConductor initial)
    else if mode == "inbox" then do
      if present initial "durableInbox" then
        for event in events do
          if (← event.getObjValAs? String "type") != "inbox.accept" then
            throw "inbox initial projection only supports accept events"
      replay (inboxStep ids) events (← initialInbox ids initial)
    else throw s!"unknown projection: {mode}"
  return Json.mkObj [("id", toJson id), ("steps", toJson results)]

/-- fixture 全体を JSON として検証し、全 trace を計算する。 -/
def runFixture (j : Json) : Except String Json := do
  let version ← j.getObjValAs? Nat "version"
  if version != 1 then throw "unsupported fixture version"
  let cases ← (← field j "cases").getArr?
  let results ← cases.toList.mapM runCase
  return Json.mkObj [("version", toJson (1 : Nat)), ("cases", toJson results)]

end ConductorTrace

/-- 一つの共有 fixture を読み、計算結果を標準出力に JSON で返す。 -/
def main (args : List String) : IO UInt32 := do
  match args with
  | [path] =>
    let input ← IO.FS.readFile path
    match Json.parse input >>= ConductorTrace.runFixture with
    | .ok result =>
      IO.println result.compress
      return 0
    | .error err =>
      IO.eprintln s!"fixture error: {err}"
      return 1
  | _ =>
    IO.eprintln "usage: conductorTrace <fixture.json>"
    return 1
