import Ensemble.Flow.BatchRecovery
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

/--
正規 step の初回開始射影に対する局所 Flow 対応。Flow 側の鮮度・pending 等は
明示的な前提であり、下部入力や runtime から導いたものではない。
-/
theorem projectedInitialStartCorresponds {Payload : Type} {serializable : Payload → Prop}
    (kindOf : EventId → Option ItemKind)
    (state : ConductorState Payload serializable Nat) (attempt batch : Nat)
    (members : List BatchMember) (flowState : Ensemble.Flow.State)
    (hProjection : (stepWithFlowObservation kindOf state
      (.inboxEvent (.invoked attempt) false none none)).2 =
        some (.batchSendStarted batch members attempt,
          Ensemble.Flow.BatchMemberObservations members attempt))
    (hHistoryUnique : Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique flowState.batchHistory)
    (hBatchUnused : flowState.batchHistory batch = none)
    (hMembersValid : Ensemble.Shared.BatchLedger.ValidBatchMembers members)
    (hAttemptFresh : ¬ Ensemble.Shared.BatchLedger.BatchAttemptRecorded flowState.batchHistory attempt)
    (hFreshInState : Ensemble.Flow.BatchAttemptFreshInFlowState flowState attempt)
    (hPending : ∀ member, member ∈ members →
      flowState.items member.id = some ⟨member.kind, .pending⟩) :
    ∃ event observations,
      (stepWithFlowObservation kindOf state
        (.inboxEvent (.invoked attempt) false none none)).2 = some (event, observations) ∧
      Ensemble.Flow.BatchRecoveryStep flowState event observations
        (Ensemble.Flow.batchSendStartedState flowState batch members attempt) := by
  refine ⟨.batchSendStarted batch members attempt,
    Ensemble.Flow.BatchMemberObservations members attempt, hProjection, ?_⟩
  exact Ensemble.Flow.BatchRecoveryStep.batchSendStarted hHistoryUnique hBatchUnused
    hMembersValid hAttemptFresh hFreshInState hPending (List.Perm.refl _)

/-- 初回結果についても、上部状態の整合性を独立の前提として明示する。 -/
theorem projectedInitialResultCorresponds {Payload : Type} {serializable : Payload → Prop}
    (kindOf : EventId → Option ItemKind)
    (state : ConductorState Payload serializable Nat) (attempt batch : Nat)
    (outcome : InboxBudget.Outcome) (result : SendResult)
    (flowState : Ensemble.Flow.State) (record : BatchRecord)
    (hProjection : (stepWithFlowObservation kindOf state
      (.inboxEvent (.result attempt outcome) false none none)).2 =
        some (.batchSendResult batch attempt result, []))
    (hHistoryUnique : Ensemble.Shared.BatchLedger.BatchAttemptHistoryIdsUnique flowState.batchHistory)
    (hRecordPresent : flowState.batchHistory batch = some record)
    (hRecordIdentity : record.id = batch)
    (hRecordUnique : Ensemble.Shared.BatchLedger.BatchAttemptIdsUnique record)
    (hLatest : Ensemble.Shared.BatchLedger.LastStartedBatchAttempt record attempt)
    (hMemberAttempts : ∀ member, member ∈ record.members →
      flowState.lastAttempt member.id = some attempt)
    (hDispatched : ∀ member, member ∈ record.members →
      flowState.items member.id = some ⟨member.kind, .dispatched⟩)
    (hIncomplete : ¬ flowState.completed attempt) :
    ∃ event observations,
      (stepWithFlowObservation kindOf state
        (.inboxEvent (.result attempt outcome) false none none)).2 = some (event, observations) ∧
      Ensemble.Flow.BatchRecoveryStep flowState event observations
        (Ensemble.Flow.batchSendResultState flowState batch record attempt result) := by
  refine ⟨.batchSendResult batch attempt result, [], hProjection, ?_⟩
  exact Ensemble.Flow.BatchRecoveryStep.batchSendResult hHistoryUnique hRecordPresent
    hRecordIdentity hRecordUnique hLatest hMemberAttempts hDispatched hIncomplete

#print axioms flowMembers_preserves_ids
#print axioms stepWithFlowObservation_core
#print axioms projectedInitialStartCorresponds
#print axioms projectedInitialResultCorresponds

end Ensemble.Bridges.ConductorInboxFlow
