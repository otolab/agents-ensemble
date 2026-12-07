import «core».src.conductor.«transition-core».formal.Base

/-!
# send の局所契約

matching lease の開始・結果・confirmation を扱う。開始通知は実 provider 受理ではなく、
result の受理に開始済みを要求しない。失敗と結果不明を区別するが、分類の根拠は
呼出元から与える。未送信 abort / control transfer、実行層、永続化と再送は扱わない。
-/
namespace ConductorTransitionContract

/-- 結果の意味。非完了を失敗確定と結果不明に分ける。 -/
inductive SendOutcome where
  | completed | failed | unknown
  deriving DecidableEq, Repr

/-- lease、開始、確認対象と直近結果を独立に保つ局所状態。 -/
structure ConductorState (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  /-- 進行中 send lease。 -/
  lease : Option (Id × BoundaryPayload Payload isJsonSerializable)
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

/-- 実行層へ返す send 要求。 -/
inductive ConductorAction (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | startSend (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)

/-- 開始と結果の局所観測。data は内容を調べず受け渡す。 -/
inductive ConductorObservation (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | dispatched (attempt : Id) (data : BoundaryPayload Payload isJsonSerializable)
  | result (attempt : Id) (outcome : SendOutcome)
      (failureClass : Option (BoundaryPayload Payload isJsonSerializable))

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
matching lease の start は観測を出す。matching result は開始前でも lease を解放し、
開始観測を生成しない。confirmation は active lease がなく ID が一致するときだけ解除する。
I/O の順序、三値の分類根拠、全入力に対する TS / Flow との対応は含まない。
-/
def stepConductor {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (state : ConductorState Payload isJsonSerializable Id)
    (event : ConductorEvent Payload isJsonSerializable Id) :
    ConductorTransition Payload isJsonSerializable Id :=
  match event with
  | .sendRequested attempt payload =>
      if canDispatch state then
        { state := { state with lease := some (attempt, payload) }
          actions := [.startSend attempt payload] }
      else { state := state, actions := [] }
  | .sendStarted attempt data =>
      match state.lease with
      | some (active, _) =>
          if active = attempt then
            { state := { state with started := some attempt }, actions := [],
              observations := [.dispatched attempt data] }
          else { state := state, actions := [] }
      | none => { state := state, actions := [] }
  | .sendResult attempt outcome requiresConfirmation available failureClass =>
      match state.lease with
      | some (active, _) =>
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
      | none => { state := state, actions := [] }
  | .recoveryConfirm attempt =>
      if state.lease.isNone && decide (state.attentionAttempt = some attempt) then
        { state := { state with attentionAttempt := none }, actions := [] }
      else { state := state, actions := [] }

end ConductorTransitionContract
