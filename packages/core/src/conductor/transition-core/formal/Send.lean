import «core».src.conductor.«transition-core».formal.Base

/-!
# send の局所契約

matching lease の開始・結果・confirmation を扱う。開始通知は実 provider 受理ではなく、
result の受理に開始済みを要求しない。失敗と結果不明を区別するが、分類の根拠は
呼出元から与える。明示 reconnect の受理と相関情報のない availability 更新を区別する。
後者の正当性や callback の相関、待機中の reconnect queue、実行層、永続化、再送、
未送信 abort / control transfer は扱わない。成功直後の状態は後続の維持を意味しない。
reconnect が attention を維持し send を要求しないことは、ADR 0072 と上部
`ReleaseIndependent` に照らした現行の決定の記録である。将来の意図を固定しない。
独立性の見直しは Issue #1057 で議論中。
-/
namespace ConductorTransitionContract

/-- 結果の意味。非完了を失敗確定と結果不明に分ける。 -/
inductive SendOutcome where
  | completed | failed | unknown
  deriving DecidableEq, Repr

/-- send と明示 reconnect が排他的に所有する局所 lease。 -/
inductive ConductorLease (Payload : Type) (isJsonSerializable : Payload → Prop) (Id : Type) where
  | send (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | reconnect (attempt : Id)

/-- lease、開始、確認対象と直近結果を独立に保つ局所状態。 -/
structure ConductorState (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  /-- 進行中の send または reconnect lease。待機中要求は含まない。 -/
  lease : Option (ConductorLease Payload isJsonSerializable Id)
  /-- agent が send を受け付けられる状態か。 -/
  agentAvailable : Bool
  /-- 確認を待つ attempt。 -/
  attentionAttempt : Option Id
  /-- shutdown 後の新規 dispatch 禁止。 -/
  shutdown : Bool
  /-- durable inbox が dispatch を止めているか。 -/
  inboxBlocked : Bool
  /-- 現在の lease について通知された開始。 -/
  started : Option Id := none
  /-- 最後に受理した結果。分類は caller が与える。 -/
  lastResult : Option (Id × SendOutcome) := none

/-- send 局所契約への入力。ID の意味と一意性は呼び出し側の前提。 -/
inductive ConductorEvent (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | sendRequested (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | sendStarted (attempt : Id) (data : BoundaryPayload Payload isJsonSerializable)
  | sendResult (attempt : Id) (result : SendOutcome)
      (requiresConfirmation : Bool) (available : Option Bool)
      (failureClass : Option (BoundaryPayload Payload isJsonSerializable))
  | recoveryConfirm (attempt : Id)
  | reconnectRequested (attempt : Id)
  | reconnectResult (attempt : Id) (success : Bool)
  | availabilityUpdated (available : Bool)

/-- 実行層へ返す send または明示 reconnect の要求。 -/
inductive ConductorAction (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | startSend (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | startReconnect (attempt : Id)

/-- send 開始・結果と明示 reconnect 結果の局所観測。data は内容を調べず受け渡す。 -/
inductive ConductorObservation (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | dispatched (attempt : Id) (data : BoundaryPayload Payload isJsonSerializable)
  | result (attempt : Id) (outcome : SendOutcome)
      (failureClass : Option (BoundaryPayload Payload isJsonSerializable))
  | reconnectResult (attempt : Id) (success : Bool)

/-- 一段の状態、要求、観測。 -/
structure ConductorTransition (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  state : ConductorState Payload isJsonSerializable Id
  actions : List (ConductorAction Payload isJsonSerializable Id)
  observations : List (ConductorObservation Payload isJsonSerializable Id) := []

/-- send 要求を受け付ける局所 gate。 -/
def canDispatch {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) : Bool :=
  state.lease.isNone && state.agentAvailable && state.attentionAttempt.isNone &&
    !state.shutdown && !state.inboxBlocked

/--
matching send lease の start は観測を出す。matching send result は開始前でも lease を解放し、
開始観測を生成しない。confirmation は active lease がなく ID が一致するときだけ解除する。
明示 reconnect は matching result で lease を解放し、成否を availability に反映する。
現行の決定に従い、reconnect は attention を解除せず、send action を返さない。
外部 availability 更新は lease と attention を維持し、その入力の相関は仮定しない。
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
      if !state.shutdown && state.lease.isNone then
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

end ConductorTransitionContract
