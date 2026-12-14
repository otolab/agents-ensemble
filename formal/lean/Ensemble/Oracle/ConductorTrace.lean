import Lean
import core.src.conductor.«transition-core».Contract
import Ensemble.Oracle.InboxBudgetTrace
import Ensemble.Oracle.TraceIdentity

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

/-- fixture 内の attempt を型付き境界からモデルへ写す。 -/
def attemptId (ids : Json) (name : String) : Except String Nat :=
  TraceIdentity.attempt ids ⟨name⟩

/-- fixture 内の item を型付き境界からモデルへ写す。 -/
def itemId (ids : Json) (name : String) : Except String Nat :=
  TraceIdentity.item ids ⟨name⟩

/-- fixture 内の batch を型付き境界からモデルへ写す。 -/
def batchId (ids : Json) (name : String) : Except String Nat :=
  TraceIdentity.batch ids ⟨name⟩

/-- Option を JSON null または値にする。 -/
def optionalJson {α : Type} (f : α → Json) : Option α → Json
  | none => Json.null
  | some v => f v

/-- 比較用 wrapper。failure class は意味論の state ではなく、観測だけを追う。 -/
structure Candidate where
  id : Nat
  state : ConductorState Json jsonAssumption
  lastFailureClass : Option Json

/-- mode は局所状態の値であり、実行停止の原因ではない。 -/
def shutdownModeJson : ShutdownMode → Json
  | .close => toJson "close"
  | .exit => toJson "exit"
  | .signal => toJson "signal"

/-- fixture の mode を検証する。 -/
def parseShutdownMode : String → Except String ShutdownMode
  | "close" => pure .close
  | "exit" => pure .exit
  | "signal" => pure .signal
  | _ => throw "invalid shutdown mode"

/-- 分類を除く conductor 状態の射影。 -/
def conductorStateJson (s : ConductorState Json jsonAssumption) (failureClass : Option Json)
    (includeHold blocked : Bool) : Json :=
  Json.mkObj ([
    ("lease", optionalJson (fun lease => match lease with
      | .send a p => Json.mkObj [("attempt", toJson a), ("payload", p.value)]
      | .inboxSend a => Json.mkObj [("kind", toJson "durableInbox"), ("attempt", toJson a)]
      | .batchSend _ a => Json.mkObj [("kind", toJson "unsupportedBatchSend"), ("attempt", toJson a)]
      | .batchReconnect a _ _ _ _ => Json.mkObj [("kind", toJson "unsupportedBatchReconnect"), ("attempt", toJson a)]
      | .reconnect a => Json.mkObj [("kind", toJson "reconnect"), ("attempt", toJson a)]) s.lease),
    ("agentAvailable", toJson s.agentAvailable),
    ("attentionAttempt", optionalJson toJson s.attentionAttempt),
    ("started", optionalJson toJson s.started),
    ("lastFailureClass", optionalJson id failureClass),
    ("shutdown", toJson (isShutdown s)),
    ("shutdownMode", optionalJson shutdownModeJson s.shutdownMode),
    ("executionShutdownObserved", toJson s.executionShutdownObserved),
    ("inboxBlocked", toJson blocked)] ++
    if includeHold then [("dispatchHold", toJson s.hold.enabled),
      ("queue", toJson (s.hold.queue.map (·.id))),
      ("held", toJson (s.hold.held.map (·.id))),
      ("autonomousTurns", toJson s.hold.autonomousTurns)] else [])

/-- 三値を完了 / 非完了へ射影し、failure class は不透明に保持する。 -/
def conductorEffectsJson (t : ConductorTransition Json jsonAssumption) : Json :=
  toJson ((t.actions.flatMap fun
    | .startSend attempt p => [Json.mkObj [
      ("type", toJson "startSend"), ("attempt", toJson attempt), ("payload", p.value)]]
    | .startBatchSend _ attempt _ => [Json.mkObj [
      ("type", toJson "unsupportedBatchSend"), ("attempt", toJson attempt)]]
    | .cancelForInterrupt _ attempt _ | .interruptWarningNext _ attempt _ _ _ => [Json.mkObj [
      ("type", toJson "unsupportedInterrupt"), ("attempt", toJson attempt)]]
    | .startReconnect attempt => [Json.mkObj [
      ("type", toJson "startReconnect"), ("attempt", toJson attempt)]]
    | .holdChanged status enabled count flushed => [Json.mkObj [
      ("type", toJson "holdChanged"), ("status", toJson status), ("enabled", toJson enabled),
      ("heldCount", toJson count), ("flushed", optionalJson toJson flushed)]]
    | .heldSelected ids => [Json.mkObj [("type", toJson "heldSelected"), ("ids", toJson ids),
        ("source", toJson "dispatch-hold"), ("remaining", toJson ([] : List Nat)), ("fromHeld", toJson true)],
      Json.mkObj [("type", toJson "scheduled"), ("ids", toJson ids), ("source", toJson "dispatch-hold")]]
    | .stallSelected id => [Json.mkObj [("type", toJson "heldSelected"), ("ids", toJson [id]),
        ("source", toJson "permission.stall"), ("remaining", toJson ([] : List Nat)), ("fromHeld", toJson false)],
      Json.mkObj [("type", toJson "scheduled"), ("ids", toJson [id]), ("source", toJson "permission.stall")]]
    | .operatorSelected id => [Json.mkObj [("type", toJson "heldSelected"), ("ids", toJson [id]),
        ("source", toJson "operator"), ("remaining", toJson ([] : List Nat)), ("fromHeld", toJson false)]]
    | .stopExecution => [Json.mkObj [("type", toJson "stopExecution")]]
    | .selectionBlocked => [Json.mkObj [("type", toJson "selectionBlocked")]]
    | .selectionWithHeldSuppressed | .selectionUnmodelled => []) ++
    (t.observations.map fun
    | .dispatched attempt data => Json.mkObj [
      ("type", toJson "dispatched"), ("attempt", toJson attempt), ("data", data.value)]
    | .result attempt outcome failureClass => Json.mkObj [
      ("type", toJson "send.result"), ("attempt", toJson attempt),
      ("completed", toJson (outcome == .completed)),
      ("failureClass", optionalJson (·.value) failureClass)]
    | .reconnectResult attempt success => Json.mkObj [
      ("type", toJson "reconnect.result"), ("attempt", toJson attempt),
      ("succeeded", toJson success)]
    | .operatorScheduled id => Json.mkObj [("type", toJson "scheduled"),
      ("ids", toJson [id]), ("source", toJson "operator")]))

/-- 直近結果の attempt と三値を候補ごとに公開する。 -/
def lastResultJson (s : ConductorState Json jsonAssumption) : Json :=
  optionalJson (fun (attempt, outcome) => Json.mkObj [
    ("attempt", toJson attempt),
    ("outcome", toJson (match outcome with
      | .completed => "completed" | .failed => "failed" | .unknown => "unknown"))]) s.lastResult

/-- 受理された result observation からだけ比較用の情報を更新する。 -/
def nextFailureClass (previous : Option Json)
    (t : ConductorTransition Json jsonAssumption) : Option Json :=
  t.observations.foldl (fun current observation =>
    match observation with
    | .result _ .completed _ => none
    | .result _ _ failureClass => failureClass.map (·.value)
    | .dispatched _ _ | .reconnectResult _ _ | .operatorScheduled _ => current) previous

/-- inbox item の識別子と payload の射影。 -/
def inboxItemJson (item : InboxItem Nat Json jsonAssumption) : Json :=
  Json.mkObj [("id", toJson item.id), ("payload", item.payload.value)]

/-- inbox accept は正規 state、notice は局所構築の入力射影を保持する。 -/
structure InboxCandidate where
  core : ConductorState Json jsonAssumption
  notice : Option (InboxBatch Nat Json jsonAssumption) := none

/-- inbox の accept 射影を JSON にする。 -/
def inboxStateJson (s : ConductorState Json jsonAssumption) : Json :=
  Json.mkObj [
    ("pendingAcceptances", toJson ((s.inboxUnclassifiedAcceptances ++ s.inboxAcceptances.map (·.item)).map inboxItemJson)),
    ("pendingItems", toJson ((s.inboxUnclassified ++ s.inboxPayloads).map inboxItemJson)),
    ("discardedItemIds", toJson s.inboxDiscarded),
    ("batches", toJson ((s.inbox.batches.map (·.items) ++ s.inboxAnonymousMemberships).map toJson))]

/-- 復元 batch の ID と通知だけを照合する。item・status・budget は射影外。 -/
def inboxRecoveryStateJson (notice : Option (InboxBatch Nat Json jsonAssumption)) : Json :=
  Json.mkObj [("deliveryUnknownBatch", optionalJson (fun (batch : InboxBatch Nat Json jsonAssumption) =>
    Json.mkObj [("id", toJson batch.id),
      ("notice", optionalJson (fun (p : BoundaryPayload Json jsonAssumption) => p.value)
        batch.processResumeNotice)]) notice)]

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

/-- 現在の oracle が項目種類を写せる範囲。 -/
def holdKindSupported (event : Json) : Bool :=
  match event.getObjValAs? String "type" with
  | .ok kind => ["worker.completed", "worker.failed", "worker.session.recovered",
      "operator.message", "operator.reconnect", "permission.stall"].contains kind
  | .error _ => false

/-- fixture で指定された参照 ID と項目の種類を写す。 -/
def holdItem (id : TraceIdentity.HoldRef) (event : Json) : Except String (HoldItem Nat) := do
  let kind ← event.getObjValAs? String "type"
  let kind ← match kind with
    | "worker.completed" | "worker.failed" | "worker.session.recovered" => pure HoldKind.worker
    | "operator.message" => pure HoldKind.operatorInput
    | "operator.reconnect" => pure HoldKind.reconnect
    | "permission.stall" => pure HoldKind.permissionStall
    | _ => throw "unsupported hold item kind"
  let trigger := match event.getObjVal? "dispatchMode" with
    | .ok (.str mode) => mode == "" || mode == "trigger"
    | _ => true
  let operatorEligible := if kind == .operatorInput then
    let text := match event.getObjValAs? String "operatorInput" with
      | .ok text => some text
      | .error _ => (event.getObjValAs? String "text").toOption
    let nonIdle := (event.getObjValAs? String "delivery").toOption != some "idle"
    match text with
    | some text => nonIdle && text.toList.all (fun c => c.toNat < 128) && text.length ≤ 1048576
    | none => false
    else false
  return { id := TraceIdentity.hold id, kind := kind, trigger := trigger, operatorEligible := operatorEligible }

/-- 入力位置ごとに与えた参照 ID を使う。内容の等しさから同一性を推測しない。 -/
def holdItems (refs values : Json) : Except String (List (HoldItem Nat)) := do
  let ids ← (← refs.getArr?).toList.mapM (fromJson? · : Json → Except String Nat)
  let items := (← values.getArr?).toList
  if ids.length != items.length then throw "hold reference count mismatch"
  (ids.zip items).mapM fun (id, item) => holdItem ⟨id⟩ item

/-- fixture の部分初期状態を conductor 契約の初期射影に変換する。 -/
def initialConductor (ids initial : Json) (mapping : Option Json) :
    Except String (ConductorState Json jsonAssumption × Bool) := do
  let available ← match initial.getObjVal? "agentAvailable" with
    | .ok v => fromJson? v
    | .error _ => pure true
  if present initial "lease" then throw "initial lease is not supported"
  let attention ← match initial.getObjVal? "attentionAttemptId" with
    | .ok (.str id) => some <$> attemptId ids id
    | .ok .null | .error _ => pure none
    | .ok _ => throw "invalid initial attention"
  let inboxBlocked ← match initial.getObjVal? "durableInbox" with
    | .error _ => pure false
    | .ok inbox => match inbox.getObjVal? "stopGates" with
      | .error _ => pure false
      | .ok gates => do
        let values ← gates.getArr?
        pure (!values.isEmpty)
  let shutdownMode ← match initial.getObjVal? "shutdownMode" with
    | .ok (.str mode) => some <$> parseShutdownMode mode
    | .error _ | .ok .null => pure none
    | _ => throw "invalid initial shutdown mode"
  let executionStopped ← match initial.getObjVal? "executionShutdownObserved" with
    | .ok value => fromJson? value
    | .error _ => pure false
  let hold ← match mapping with
    | none => pure ({} : HoldState Nat)
    | some mapping => do
      let queue ← holdItems (← field mapping "initialQueue")
        ((initial.getObjVal? "queue").toOption.getD (toJson ([] : List Nat)))
      let held ← holdItems (← field mapping "initialHeld")
        ((initial.getObjVal? "heldEvents").toOption.getD (toJson ([] : List Nat)))
      let enabled ← match initial.getObjVal? "dispatchHold" with
        | .ok value => fromJson? value
        | .error _ => pure false
      let turns ← match initial.getObjVal? "autonomousTurns" with
        | .ok value => fromJson? value
        | .error _ => pure 0
      pure { queue := queue, held := held, enabled := enabled, autonomousTurns := turns }
  return ({ lease := none, agentStatus := if available then .unknown else .failed, stops := attention.toList.map ConductorStop.attention,
            shutdownMode := shutdownMode, executionShutdownObserved := executionStopped,
            hold := hold }, inboxBlocked)

/-- 1 候補の次状態。未受理の結果は分岐せず、受理した非完了だけ二分する。 -/
def conductorStep (ids event : Json) (mapping : Option Json) (_index : Nat)
    (state : ConductorState Json jsonAssumption) (blocked : Bool) :
    Except String (Option (List (ConductorTransition Json jsonAssumption))) := do
  -- This mode never maps inbox events; the initial opaque gate projection remains unchanged.
  let stepConductor := fun s e => ConductorTransitionContract.stepConductorWithBlocked s blocked e
  let kind ← event.getObjValAs? String "type"
  if kind == "dispatchHold.set" && mapping.isSome then
    return some [stepConductor state (.holdSet (← event.getObjValAs? Bool "enabled"))]
  else if kind == "dispatchHold.buffer" && mapping.isSome then
    -- 旧入力は外部の queue 写しであり、正規 queue の内容所有を確立しない。
    return none
  else if kind == "dispatch.schedule" && mapping.isSome then
    let input ← field event "input"
    let maxTurns ← match input.getObjValAs? Nat "maxTurns" with
      | .ok value => pure value
      | .error _ => return none
    if maxTurns > 9007199254740991 then return none
    let defaultByteLimit := match input.getObjVal? "maxOperatorInputBytes" with
      | .error _ => true
      | .ok _ => false
    let operatorDomain := defaultByteLimit && singleOperatorDomain state.hold
    if !isShutdown state && !blocked &&
        (allHeldDomain state.hold maxTurns || singleStallDomain state.hold || operatorDomain) then
      return some [stepConductor state (.holdSelect maxTurns defaultByteLimit)]
    else return none
  else if kind == "session.shutdown" then
    let mode ← parseShutdownMode (← event.getObjValAs? String "mode")
    return some [stepConductor state (.shutdownRequested mode)]
  else if kind == "session.executionShutdownObserved" then
    return some [stepConductor state .executionShutdownObserved]
  else if kind == "send.requested" then
    let attempt ← attemptId ids (← event.getObjValAs? String "attemptId")
    let value ← field event "payload"
    return some [stepConductor state (.sendRequested attempt (payload value))]
  else if kind == "send.started" then
    let attempt ← attemptId ids (← event.getObjValAs? String "attemptId")
    let data := Json.mkObj [("sourceKey", ← field event "sourceKey"), ("events", ← field event "events")]
    return some [stepConductor state (.sendStarted attempt (payload data))]
  else if kind == "send.result" then
    let attempt ← attemptId ids (← event.getObjValAs? String "attemptId")
    let completed ← event.getObjValAs? Bool "completed"
    let confirm ← match event.getObjVal? "requiresConfirmation" with
      | .ok value => fromJson? value
      | .error _ => pure true
    let available ← match event.getObjVal? "agentAvailable" with
      | .ok value => some <$> fromJson? value
      | .error _ => pure none
    let failureClass := match event.getObjVal? "failureClass" with
      | .ok .null | .error _ => none
      | .ok value => some (payload value)
    if completed then
      return some [stepConductor state (.sendResult attempt .completed confirm available failureClass)]
    let failed := stepConductor state (.sendResult attempt .failed confirm available failureClass)
    if failed.observations.isEmpty then return some [failed]
    let unknown := stepConductor state (.sendResult attempt .unknown confirm available failureClass)
    return some [failed, unknown]
  else if kind == "reconnect.requested" then
    let attempt ← attemptId ids (← event.getObjValAs? String "attemptId")
    return some [stepConductor state (.reconnectRequested attempt)]
  else if kind == "reconnect.result" then
    let attempt ← attemptId ids (← event.getObjValAs? String "attemptId")
    let success ← event.getObjValAs? Bool "succeeded"
    return some [stepConductor state (.reconnectResult attempt success)]
  else if kind == "agent.availability" then
    -- 旧 fixture に batch / attempt / generation がなく、相関を捏造しない。
    return none
  else if kind == "recovery.confirm" then
    match event.getObjVal? "expectedAttemptId" with
    | .ok (.str id) =>
        let attempt ← attemptId ids id
        return some [stepConductor state (.recoveryConfirm attempt)]
    | _ => return none
  else return none

/--
候補の各段に一意の ID と前段の親を付け、候補別射影と結果を出力する。
比較の可否は adapter が候補から決める。未対応後は連続性を仮定しない。
-/
def replayConductor (ids : Json) (events : List Json) (mapping : Option Json)
    (initial : ConductorState Json jsonAssumption) (initialBlocked : Bool)
    (initialFailureClass : Option Json) : Except String (List Json) := do
  let mut candidates : List Candidate := [{ id := 0, state := initial, lastFailureClass := initialFailureClass }]
  let mut nextId := 1
  let mut connected := true
  let mut output := []
  for index in [:events.length] do
    let event := events[index]!
    if !connected then
      output := output ++ [unavailable "unmapped" "先行段の未対応により連続性を失った"]
    else
      let mut next : List Candidate := []
      let mut projections : List Json := []
      let mut supported := true
      for candidate in candidates do
        match ← conductorStep ids event mapping (index + 1) candidate.state initialBlocked with
        | none => supported := false
        | some transitions =>
          for transition in transitions do
            let failureClass := nextFailureClass candidate.lastFailureClass transition
            let child : Candidate := {
              id := nextId
              state := transition.state
              lastFailureClass := failureClass }
            projections := projections ++ [Json.mkObj [
              ("id", toJson child.id), ("parent", toJson candidate.id),
              ("lastResult", lastResultJson child.state),
              ("state", conductorStateJson child.state child.lastFailureClass mapping.isSome initialBlocked),
              ("effects", conductorEffectsJson transition)]]
            next := next ++ [child]
            nextId := nextId + 1
      if !supported then
        connected := false
        let reason := if mapping.isSome && (event.getObjVal? "type").toOption == some (toJson "dispatch.schedule") then
          match (event.getObjVal? "input").bind (fun input => input.getObjValAs? Nat "maxTurns") with
          | .error _ => "maxTurns を非負整数に写せない"
          | .ok maxTurns => if maxTurns > 9007199254740991 then "maxTurns は安全な整数として写せない"
            else "選択前状態が D または単独 stall 領域の外（部分選択や停止 gate はまだ）"
        else if mapping.isSome && (event.getObjVal? "type").toOption == some (toJson "dispatchHold.buffer") then
          "buffer 項目の種類を写せない"
        else "対象の下部契約に遷移がない"
        output := output ++ [unavailable "unsupported" reason]
      else if next.isEmpty then
        throw "conductor candidate set is empty"
      else
        candidates := next
        output := output ++ [Json.mkObj [("status", toJson "calculated"),
          ("candidates", toJson projections)]]
  return output

/-- fixture 中の item を ID 対応表を使って inbox 契約に写す。 -/
def initialInboxItem (ids item : Json) : Except String (InboxItem Nat Json jsonAssumption) := do
  let id ← itemId ids (← item.getObjValAs? String "id")
  return { id := id, payload := payload (← field item "payload") }

/-- 文字列 ID の配列を fixture 固有の一対一表で変換する。 -/
def initialItemIds (ids values : Json) : Except String (List Nat) := do
  (← values.getArr?).toList.mapM fun value => do
    itemId ids (← fromJson? value)

/-- fixture が与えた inbox の初期射影。実際の復元経路や保存を主張しない。 -/
def initialInbox (ids initial : Json) : Except String InboxCandidate := do
  let core : ConductorState Json jsonAssumption :=
    { lease := none, agentStatus := .unknown, stops := [] }
  match initial.getObjVal? "durableInbox" with
  | .error _ => return { core := core }
  | .ok inbox =>
      let acceptances ← (← (← field inbox "pendingAcceptances").getArr?).toList.mapM (initialInboxItem ids)
      let pending ← (← (← field inbox "pendingItems").getArr?).toList.mapM (initialInboxItem ids)
      let discarded ← initialItemIds ids (← field inbox "discardedItemIds")
      let batches ← (← (← field inbox "batches").getArr?).toList.mapM fun batch => do
        initialItemIds ids (← field batch "itemIds")
      let updated := { core with
        inboxUnclassifiedAcceptances := acceptances
        inboxUnclassified := pending
        inboxDiscarded := discarded
        inboxAnonymousMemberships := batches }
      return { core := updated }

/-- fixture の制約内で accept、単一 batch 復元、再開通知を計算する。 -/
def inboxStep (ids event : Json) (state : InboxCandidate) :
    Except String (Option (InboxCandidate × Json)) := do
  let kind ← event.getObjValAs? String "type"
  if kind == "inbox.accept" then
    let item ← field event "item"
    let id ← item.getObjValAs? String "id"
    let mapped ← itemId ids id
    let value ← field item "payload"
    let result := stepConductor state.core (.inboxAcceptUnclassified { id := mapped, payload := payload value })
    return some ({ state with core := result.state }, calculated (inboxStateJson result.state)
      (inboxActionsJson result.inboxPayloadActions))
  else if kind == "inbox.restore" then
    let batches ← (← field event "deliveryUnknownBatches").getArr?
    if batches.size != 1 then throw "recovery projection requires exactly one batch"
    let batch := batches[0]!
    let mappedBatch ← batchId ids (← batch.getObjValAs? String "id")
    let notice ← field batch "processResumeNotice"
    let restored : InboxBatch Nat Json jsonAssumption := ⟨mappedBatch, some (payload notice)⟩
    return some ({ state with notice := some restored }, calculated (inboxRecoveryStateJson (some restored))
      (inboxActionsJson []))
  else if kind == "inbox.batch.start" then
    let reason ← event.getObjValAs? String "reason"
    if reason != "restartRecovery" then return none
    let batch ← batchId ids (← event.getObjValAs? String "batchId")
    let attempt ← attemptId ids (← event.getObjValAs? String "attemptId")
    let actions : List (InboxAction Nat Nat Json jsonAssumption) := match state.notice with
      | some notice => if notice.id == batch then [recoveryStartCandidate notice attempt] else []
      | none => []
    return some (state, calculated (inboxRecoveryStateJson state.notice) (inboxActionsJson actions))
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

/-- gate 射影は fixture の初期値・入力だけを読み、凍結 TS の状態は読まない。 -/
def inboxBudgetStep (ids event : Json) (state : ConductorTransitionContract.InboxBudget.State) :
    Except String (Option (ConductorTransitionContract.InboxBudget.State × Json)) := do
  match ← InboxBudgetTrace.event ids event with
  | none => pure none
  | some input =>
    -- 旧 snapshot の active attempt には start 時の世代がない。推測せず未対応にする。
    let missingGeneration : Bool := match input with
      | .invoked id | .result id _ =>
          (ConductorTransitionContract.InboxBudget.findAttempt state id).any fun batch =>
            batch.attempt.any fun attempt => attempt.generation.isNone
      | _ => false
    if missingGeneration then pure none else
      let (next, effects) := ConductorTransitionContract.InboxBudget.step ⟨3, by decide⟩ state input
      pure (some (next, calculated (InboxBudgetTrace.stateJson next) (InboxBudgetTrace.effectsJson effects)))

/-- 共有 fixture の一つの trace を下部契約に限定して再生する。 -/
def runCase (c : Json) : Except String Json := do
  let id ← c.getObjValAs? String "id"
  let mode ← c.getObjValAs? String "projection"
  let initial ← field c "initial"
  let ids ← field c "ids"
  let steps ← (← field c "steps").getArr?
  let events ← steps.toList.mapM (fun s => field s "event")
  let results ← if mode == "conductor" then do
      let failureClass := match initial.getObjVal? "lastFailureClass" with
        | .ok .null | .error _ => none
        | .ok value => some value
      let mapping := (c.getObjVal? "holdRefs").toOption
      let initialHoldMappable ← if mapping.isNone then pure true else do
        let turns := match initial.getObjVal? "autonomousTurns" with
          | .error _ => true
          | .ok value => match (fromJson? value : Except String Nat) with
            | .ok n => n ≤ 9007199254740991
            | .error _ => false
        let values ← ["queue", "heldEvents"].mapM fun name => do
          match initial.getObjVal? name with
          | .error _ => pure true
          | .ok values => pure ((← values.getArr?).toList.all holdKindSupported)
        pure (turns && values.all (fun value => value))
      if initialHoldMappable then
        let (state, blocked) ← initialConductor ids initial mapping
        replayConductor ids events mapping state blocked failureClass
      else pure (events.map fun _ => unavailable "unmapped" "初期 hold 項目または turn 数を写せない")
    else if mode == "inbox" then do
      if present initial "durableInbox" then
        for event in events do
          if (← event.getObjValAs? String "type") != "inbox.accept" then
            throw "inbox initial projection only supports accept events"
      replay (inboxStep ids) events (← initialInbox ids initial)
    else if mode == "inboxBudget" then do
      replay (inboxBudgetStep ids) events (← InboxBudgetTrace.initial ids initial)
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
