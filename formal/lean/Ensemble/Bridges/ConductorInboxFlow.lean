import Ensemble.Flow.Spec
import «core».src.conductor.«transition-core».formal.Send

/-! # 正規 inbox から Flow への局所観測

この中間層は正規 step の結果を読むだけで、状態や実行受理を更新しない。
Flow の項目種類は inbox 境界に存在しないため、外部から与える部分写像として扱う。
その正しさ、通常 send との対応、restore 前の未観測開始は仮定しない。
-/
namespace Ensemble.Bridges.ConductorInboxFlow

open Ensemble.Vocabulary
open ConductorTransitionContract

/-- 外部の種類対応が全 member に与えられた場合だけ、順序を保って Flow member に写す。 -/
def flowMembers (kindOf : EventId → Option ItemKind) :
    List (BatchMember Nat Unit) → Option (List BatchMember)
  | [] => some []
  | member :: rest => do
      let kind ← kindOf member.id
      let tail ← flowMembers kindOf rest
      pure (⟨member.id, kind⟩ :: tail)

/-- 種類対応が成功しても member ID の順序は変わらない。 -/
theorem flowMembers_preserves_ids (kindOf : EventId → Option ItemKind)
    (members : List (BatchMember Nat Unit)) (result : List BatchMember)
    (h : flowMembers kindOf members = some result) :
    result.map (·.id) = members.map (·.id) := by
  induction members generalizing result with
  | nil =>
      simp [flowMembers] at h
      subst result
      rfl
  | cons member rest ih =>
      cases hk : kindOf member.id with
      | none => simp [flowMembers, hk] at h
      | some kind =>
          cases hr : flowMembers kindOf rest with
          | none => simp [flowMembers, hk, hr] at h
          | some tail =>
              have htail := ih tail hr
              simp [flowMembers, hk, hr] at h
              subst result
              simp [htail]

/--
正規 step の、受理された初回 invocation に限る観測射影。
開始前 unknown、拒否された invocation、restore 後の根拠不明な履歴は射影しない。
-/
def projectInitialStarted {Payload : Type} {serializable : Payload → Prop}
    (kindOf : EventId → Option ItemKind)
    (transition : ConductorTransition Payload serializable Nat) :
    Option (Ensemble.Flow.Event × List Ensemble.Flow.Observation) := do
  let index ← transition.state.inboxStartedRecord
  let record ← transition.state.observedInboxHistory[index]?
  let entry ← record.attempts.head?
  if record.attempts.length != 1 || entry.origin != .initialSend || entry.result.isSome then none
  else
    let dispatched ← transition.inboxEffects.find? fun effect =>
      effect.kind == "dispatched" && effect.batch == record.id &&
        effect.items == record.members.map (·.id) && effect.attempt == some entry.attempt
    let _ := dispatched
    let members ← flowMembers kindOf record.members
    pure (.batchSendStarted record.id members entry.attempt,
      Ensemble.Flow.BatchMemberObservations members entry.attempt)

/--
結果の射影は直前の lease に対応する観測済み record と、正規 step が返した結果を使う。
先行 invocation がない結果や restore により相関を失った結果は射影しない。
-/
def projectInitialResult {Payload : Type} {serializable : Payload → Prop}
    (kindOf : EventId → Option ItemKind)
    (before : ConductorState Payload serializable Nat)
    (transition : ConductorTransition Payload serializable Nat) : Option Ensemble.Flow.Event := do
  let index ← before.inboxStartedRecord
  let previous ← before.observedInboxHistory[index]?
  let current ← transition.state.observedInboxHistory[index]?
  let prior ← previous.attempts.head?
  let entry ← current.attempts.head?
  let result ← entry.result
  if current.id != previous.id || current.members != previous.members ||
      previous.attempts.length != 1 || current.attempts.length != 1 ||
      prior.attempt != entry.attempt || prior.origin != .initialSend || prior.result.isSome ||
      entry.origin != .initialSend then none
  else
    let _ ← flowMembers kindOf previous.members
    let _ ← transition.observations.find? fun observation =>
      match observation with
      | .result attempt outcome _ => attempt == entry.attempt && outcome == result
      | _ => false
    pure (.batchSendResult current.id entry.attempt result)

/--
正規 state と入力を一度だけ正規 step に渡し、その結果の初回 inbox 観測を射影する。
それ以外の入力は通常の正規遷移のままで、Flow event は作らない。
-/
def stepWithFlowObservation {Payload : Type} {serializable : Payload → Prop}
    (kindOf : EventId → Option ItemKind)
    (state : ConductorState Payload serializable Nat)
    (event : ConductorEvent Payload serializable Nat) :
    ConductorTransition Payload serializable Nat ×
      Option (Ensemble.Flow.Event × List Ensemble.Flow.Observation) :=
  let transition := stepConductor state event
  let flow := match event with
    | .inboxEvent (.invoked _) _ _ _ => projectInitialStarted kindOf transition
    | .inboxEvent (.result _ _) _ _ _ =>
        (projectInitialResult kindOf state transition).map (fun result => (result, []))
    | _ => none
  (transition, flow)

/-- 中間の観測射影は正規遷移を置き換えず、その結果をそのまま返す。 -/
theorem stepWithFlowObservation_core {Payload : Type} {serializable : Payload → Prop}
    (kindOf : EventId → Option ItemKind)
    (state : ConductorState Payload serializable Nat)
    (event : ConductorEvent Payload serializable Nat) :
    (stepWithFlowObservation kindOf state event).1 = stepConductor state event := rfl

#print axioms flowMembers_preserves_ids
#print axioms stepWithFlowObservation_core

end Ensemble.Bridges.ConductorInboxFlow
