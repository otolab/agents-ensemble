import «core».src.conductor.«transition-core».formal.Hold

/-!
# send の局所契約

matching lease の開始・結果・confirmation を扱う。開始通知は実 provider 受理ではなく、
result の受理に開始済みを要求しない。失敗と結果不明を区別するが、分類の根拠は
呼出元から与える。明示 reconnect の受理と相関情報のない availability 更新を区別する。
後者の正当性や callback の相関、待機中の reconnect queue、実行層、永続化、再送、
control transfer は扱わない。未送信 abort は通常 send lease に限る射影であり、durable inbox lease の区別は含まない。成功直後の状態は後続の維持を意味しない。
停止要求と実行層の停止観測を分け、現在の lease を保持する。観測後の send / reconnect 要求の
拒否と再観測時の action は現行の局所決定であり、上部に新規開始禁止を仮定しない。
mode 付き event の現行 session からの接続、開始履歴、判断の根拠、待機終端・遅延観測、
実行層と provider の振る舞いは未接続である。
reconnect が attention を維持し send を要求しないことは、ADR 0072 と上部
`ReleaseIndependent` に照らした現行の決定の記録である。将来の意図を固定しない。
独立性の見直しは Issue #1057 で議論中。
-/
namespace ConductorTransitionContract

/-- send を実行する workflow。 -/
inductive Workflow where
  | issue | operatorAgent
  deriving Repr, DecidableEq, BEq

/-- 完了判定に必要な send の status。その他は同じ不完全結果として扱う。 -/
inductive SendStatus where
  | finished | completed | running | other
  deriving Repr, DecidableEq, BEq

/-- workflow に応じて send status が完了を意味するか。 -/
def isDispatchCompleted (workflow : Workflow) (status : SendStatus) : Bool :=
  status == .finished || status == .completed || (workflow == .issue && status == .running)

/-- 結果の意味。非完了を失敗確定と結果不明に分ける。 -/
inductive SendOutcome where
  | completed | failed | unknown
  deriving DecidableEq, Repr

/-- send と明示 reconnect が排他的に所有する局所 lease。 -/
inductive ConductorLease (Payload : Type) (isJsonSerializable : Payload → Prop) (Id : Type) where
  | send (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | reconnect (attempt : Id)

/-- 要求で指定された停止理由。実行層が停止を観測した理由とは限らない。 -/
inductive ShutdownMode where
  | close | exit | signal
  deriving DecidableEq, Repr

/-- lease、開始、確認対象と直近結果を独立に保つ局所状態。 -/
structure ConductorState (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  /-- 進行中の send または reconnect lease。待機中要求は含まない。 -/
  lease : Option (ConductorLease Payload isJsonSerializable Id)
  /-- agent が send を受け付けられる状態か。 -/
  agentAvailable : Bool
  /-- 確認を待つ attempt。 -/
  attentionAttempt : Option Id
  /-- 明示された停止要求の最初の mode。現行 session からの入力接続はない。 -/
  shutdownMode : Option ShutdownMode := none
  /-- 実行層が停止 signal を観測したこと。要求の原因を意味しない。 -/
  executionShutdownObserved : Bool := false
  /-- durable inbox が dispatch を止めているか。 -/
  inboxBlocked : Bool
  /-- 現在の lease について通知された開始。 -/
  started : Option Id := none
  /-- 最後に受理した結果。分類は caller が与える。 -/
  lastResult : Option (Id × SendOutcome) := none
  /-- hold と項目の所在。send / reconnect と同じ状態で受け渡す。 -/
  hold : HoldState Id := {}

/-- send 局所契約への入力。ID の意味と一意性は呼び出し側の前提。 -/
inductive ConductorEvent (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | sendRequested (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | sendStarted (attempt : Id) (data : BoundaryPayload Payload isJsonSerializable)
  | abortUnsent (attempt : Id)
  | sendResult (attempt : Id) (result : SendOutcome)
      (requiresConfirmation : Bool) (available : Option Bool)
      (failureClass : Option (BoundaryPayload Payload isJsonSerializable))
  | recoveryConfirm (attempt : Id)
  | reconnectRequested (attempt : Id)
  | reconnectResult (attempt : Id) (success : Bool)
  | availabilityUpdated (available : Bool)
  | holdSet (enabled : Bool)
  | holdBuffer (queue : List (HoldItem Id))
  | holdRemove (ids : List Id)
  /-- `operatorEligible` は caller が選択前の event option が本契約の byte 上限の領域に入るか判定する。 -/
  | holdSelect (maxTurns : Nat) (operatorEligible : Bool)
  | shutdownRequested (mode : ShutdownMode)
  | executionShutdownObserved

/-- 実行層へ返す send または明示 reconnect の要求。 -/
inductive ConductorAction (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | startSend (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | startReconnect (attempt : Id)
  | holdChanged (status : String) (enabled : Bool) (heldCount : Nat) (flushed : Option Nat)
  | heldSelected (ids : List Id)
  | stallSelected (id : Id)
  | operatorSelected (id : Id)
  /-- 実行層に停止を依頼する。完了したことは意味しない。 -/
  | stopExecution
  /-- gate に阻止され、選択結果を持たない action。 -/
  | selectionBlocked
  /-- held は選ばないが通常 queue の選択結果は未記述。TS の action ではない。 -/
  | selectionWithHeldSuppressed
  /-- 領域外は未記述。TS の action や「選択なし」を意味しない。 -/
  | selectionUnmodelled

/-- send 開始・結果と明示 reconnect 結果の局所観測。data は内容を調べず受け渡す。 -/
inductive ConductorObservation (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | dispatched (attempt : Id) (data : BoundaryPayload Payload isJsonSerializable)
  | result (attempt : Id) (outcome : SendOutcome)
      (failureClass : Option (BoundaryPayload Payload isJsonSerializable))
  | reconnectResult (attempt : Id) (success : Bool)
  /-- 狭い operator 選択の観測。実開始ではない。 -/
  | operatorScheduled (id : Id)

/-- 一段の状態、要求、観測。 -/
structure ConductorTransition (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  state : ConductorState Payload isJsonSerializable Id
  actions : List (ConductorAction Payload isJsonSerializable Id)
  observations : List (ConductorObservation Payload isJsonSerializable Id) := []

/-- 二つの異なる入力が共有する、現行の局所的な停止 gate。 -/
def isShutdown {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) : Bool :=
  state.shutdownMode.isSome || state.executionShutdownObserved

/-- send 要求を受け付ける局所 gate。 -/
def canDispatch {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) : Bool :=
  state.lease.isNone && state.agentAvailable && state.attentionAttempt.isNone &&
    !isShutdown state && !state.inboxBlocked

/--
matching send lease の start は観測を出す。matching send result は開始前でも lease を解放し、
開始観測を生成しない。confirmation は active lease がなく ID が一致するときだけ解除する。
明示 reconnect は matching result で lease を解放し、成否を availability に反映する。
現行の決定に従い、reconnect は attention を解除せず、send action を返さない。
外部 availability 更新は lease と attention を維持し、その入力の相関は仮定しない。
停止要求は最初の mode を記録し、実行停止の観測は毎回 stopExecution action を返す。
これらのイベントは現在の lease・started・lastResult を維持する。
I/O の順序、三値の分類根拠、全入力に対する TS / Flow との対応は含まない。
-/
def stepConductor {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (state : ConductorState Payload isJsonSerializable Id)
    (event : ConductorEvent Payload isJsonSerializable Id) :
    ConductorTransition Payload isJsonSerializable Id :=
  match event with
  | .sendRequested attempt payload =>
      if canDispatch state then
        { state := { state with lease := some (.send attempt payload) }
          actions := [.startSend attempt payload] }
      else { state := state, actions := [] }
  | .sendStarted attempt data =>
      match state.lease with
      | some (.send active _) =>
          if active = attempt then
            { state := { state with started := some attempt }, actions := [],
              observations := [.dispatched attempt data] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .abortUnsent attempt =>
      match state.lease with
      | some (.send active _) =>
          if active = attempt then
            { state := { state with lease := none, started := none }, actions := [] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .sendResult attempt outcome requiresConfirmation available failureClass =>
      match state.lease with
      | some (.send active _) =>
          if active = attempt then
            let next := { state with
              lease := none
              started := none
              agentAvailable := available.getD state.agentAvailable
              attentionAttempt := if outcome == .completed then none
                else if requiresConfirmation then some attempt else state.attentionAttempt
              lastResult := some (attempt, outcome) }
            { state := next, actions := [], observations := [.result attempt outcome failureClass] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .recoveryConfirm attempt =>
      if state.lease.isNone && decide (state.attentionAttempt = some attempt) then
        { state := { state with attentionAttempt := none }, actions := [] }
      else { state := state, actions := [] }
  | .reconnectRequested attempt =>
      if !isShutdown state && state.lease.isNone then
        { state := { state with lease := some (.reconnect attempt) },
          actions := [.startReconnect attempt] }
      else { state := state, actions := [] }
  | .reconnectResult attempt success =>
      match state.lease with
      | some (.reconnect active) =>
          if active = attempt then
            { state := { state with lease := none, agentAvailable := success }, actions := [],
              observations := [.reconnectResult attempt success] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .availabilityUpdated available =>
      { state := { state with agentAvailable := available }, actions := [] }
  | .holdSet enabled =>
      let status := if enabled then (if state.hold.enabled then "updated" else "enabled") else "released"
      { state := { state with hold := setHold state.hold enabled },
        actions := [.holdChanged status enabled state.hold.held.length
          (if enabled then none else some state.hold.held.length)] }
  | .holdBuffer items =>
      let next := bufferHold state.hold items
      if state.hold.enabled && !(items.filter isHoldable).isEmpty then
        { state := { state with hold := next },
          actions := [.holdChanged "updated" true next.held.length none] }
      else { state := state, actions := [] }
  | .holdRemove ids =>
      let next := removeHeld state.hold ids
      if next.held.length == state.hold.held.length then { state := state, actions := [] }
      else
        { state := { state with hold := next },
          actions := [.holdChanged "updated" next.enabled next.held.length none] }
  | .holdSelect maxTurns operatorEligible =>
      if isShutdown state || state.inboxBlocked then { state := state, actions := [.selectionBlocked] }
      else if operatorEligible && singleOperatorDomain state.hold then
        match state.hold.queue with
        | [item] => { state := state, actions := [.operatorSelected item.id],
                      observations := [.operatorScheduled item.id] }
        | _ => { state := state, actions := [.selectionUnmodelled] }
      else if singleStallDomain state.hold then
        match state.hold.queue with
        | [item] => { state := state, actions := [.stallSelected item.id] }
        | _ => { state := state, actions := [.selectionUnmodelled] }
      else match selectAllHeld state.hold maxTurns with
        | some ids => { state := state, actions := [.heldSelected ids] }
        | none => { state := state, actions := [if state.hold.enabled then .selectionWithHeldSuppressed else .selectionUnmodelled] }
  | .shutdownRequested mode =>
      { state := { state with shutdownMode := state.shutdownMode.orElse (fun _ => some mode) }, actions := [] }
  | .executionShutdownObserved =>
      { state := { state with executionShutdownObserved := true }, actions := [.stopExecution] }

end ConductorTransitionContract
