import «core».src.conductor.«transition-core».formal.Send

/-! # 正規 confirmation / reconnect / availability の一段性質

全入力は caller の実 ID と外部成否を受け取る。実 provider の成功や session の連続実行、
省略された confirmation ID の推測は含まない。 -/
namespace ConductorTransitionContract.Recovery

/-- 明示 attempt が一致し、正規 lease が空なら attention を解除する。 -/
theorem matchingConfirmation {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (attempt : Id)
    (hLease : s.lease = none) (hAttention : .attention attempt ∈ s.stops) :
    (stepConductor s (.recoveryConfirm attempt)).state = { s with stops := clearAttention s.stops attempt } ∧
    (stepConductor s (.recoveryConfirm attempt)).actions = [] := by
  simp [stepConductor, stepConductorWithBlocked, hLease, hAttention]

/-- 正規 active lease 中、confirmation は一致しても変更されない。 -/
theorem confirmationBlockedByLease {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (attempt : Id)
    (hLease : s.lease.isSome = true) :
    stepConductor s (.recoveryConfirm attempt) = { state := s, actions := [] } := by
  cases h : s.lease with
  | none => simp [h] at hLease
  | some lease => simp [stepConductor, stepConductorWithBlocked, h]

/-- 正規 reconnect lease と一致する外部結果は lease と availability に反映する。 -/
theorem matchingReconnectResult {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (attempt : Id) (success : Bool)
    (hLease : s.lease = some (.reconnect attempt)) :
    let t := stepConductor s (.reconnectResult attempt success)
    t.state.lease = none ∧ t.state.agentStatus = agentAfterReconnect s.agentStatus success ∧ t.actions = [] ∧
      t.observations = [.reconnectResult attempt success] := by
  simp [stepConductor, stepConductorWithBlocked, hLease]

/-- 旧 lease と batch reconnect lease のいずれにも一致しない結果は変更しない。 -/
theorem staleReconnectResult {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (attempt : Id) (success : Bool)
    (hStale : s.lease ≠ some (.reconnect attempt))
    (hBatchStale : ∀ batch prior generation explicit,
      s.lease ≠ some (.batchReconnect attempt batch prior generation explicit)) :
    stepConductor s (.reconnectResult attempt success) = { state := s, actions := [] } := by
  cases h : s.lease with
  | none => simp [stepConductor, stepConductorWithBlocked, h]
  | some lease => cases lease with
    | send id payload => simp [stepConductor, stepConductorWithBlocked, h]
    | inboxSend id => simp [stepConductor, stepConductorWithBlocked, h]
    | batchSend batch id => simp [stepConductor, stepConductorWithBlocked, h]
    | batchReconnect op batch prior generation explicit =>
        have hNe : op ≠ attempt := by
          intro hEq; subst op; exact hBatchStale batch prior generation explicit h
        cases hb : InboxBudget.findBatch (s.inbox.view s.hold.enabled) batch <;>
          simp [stepConductor, stepConductorWithBlocked, h, hNe, hb]
    | reconnect id =>
        have hNe : id ≠ attempt := by
          intro hEq; subst id; exact hStale h
        simp [stepConductor, stepConductorWithBlocked, h, hNe]

/-- 相関のない旧 availability 入力は状態を変更しない。 -/
theorem availabilityUncorrelated {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (available : Bool) :
    (stepConductor s (.availabilityUpdated available)).state = s := rfl

/-- 局所更新は agent の状態記録以外を変更しない。 -/
theorem updateOnlyAvailability {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    (s : ConductorState Payload serializable Id) (value : Bool) :
    updateAgentAvailability s value = { s with agentStatus := agentAfterReconnect s.agentStatus value } := rfl

/-- matching normal unknown は確認を要する場合に attention を設定し lease を解放する。 -/
theorem normalMatchingUnknownAttention
    (s : ConductorState Unit (fun _ => True) Ensemble.Vocabulary.AttemptId)
    (attempt : Ensemble.Vocabulary.AttemptId)
    (payload : BoundaryPayload Unit (fun _ => True))
    (hLease : s.lease = some (.send attempt payload)) :
    let next := (stepConductor s (.sendResult attempt .unknown true none none)).state
    next.stops.contains (.attention attempt) = true ∧ next.lease = none := by
  by_cases h : .attention attempt ∈ s.stops <;>
    simp [stepConductor, stepConductorWithBlocked, hLease, addAttention, h]

end ConductorTransitionContract.Recovery
