import «core».src.conductor.«transition-core».formal.Send

/-! # 正規 confirmation / reconnect / availability の一段性質

全入力は caller の実 ID と外部成否を受け取る。実 provider の成功や session の連続実行、
省略された confirmation ID の推測は含まない。 -/
namespace ConductorTransitionContract.Recovery

/-- 明示 attempt が一致し、正規 lease が空なら attention を解除する。 -/
theorem matchingConfirmation {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (attempt : Id)
    (hLease : s.lease = none) (hAttention : s.attentionAttempt = some attempt) :
    (stepConductor s (.recoveryConfirm attempt)).state = { s with attentionAttempt := none } ∧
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
    t.state.lease = none ∧ t.state.agentAvailable = success ∧ t.actions = [] ∧
      t.observations = [.reconnectResult attempt success] := by
  simp [stepConductor, stepConductorWithBlocked, hLease]

/-- lease が一致しない reconnect 結果は state / effects を変更しない。 -/
theorem staleReconnectResult {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (attempt : Id) (success : Bool)
    (hStale : s.lease ≠ some (.reconnect attempt)) :
    stepConductor s (.reconnectResult attempt success) = { state := s, actions := [] } := by
  cases h : s.lease with
  | none => simp [stepConductor, stepConductorWithBlocked, h]
  | some lease => cases lease with
    | send id payload => simp [stepConductor, stepConductorWithBlocked, h]
    | inboxSend id => simp [stepConductor, stepConductorWithBlocked, h]
    | reconnect id =>
        have hNe : id ≠ attempt := by
          intro hEq; subst id; exact hStale h
        simp [stepConductor, stepConductorWithBlocked, h, hNe]

/-- 自動 availability は attempt に相関せず、既存 lease / attention を保持する。 -/
theorem availabilityUncorrelated {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (s : ConductorState Payload serializable Id) (available : Bool) :
    let t := (stepConductor s (.availabilityUpdated available)).state
    t.agentAvailable = available ∧ t.lease = s.lease ∧
      t.attentionAttempt = s.attentionAttempt := by
  exact ⟨rfl, rfl, rfl⟩

/-- 局所更新は availability 以外を変更せず、none は値を保持する。 -/
theorem updateOnlyAvailability {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    (s : ConductorState Payload serializable Id) (value : Option Bool) :
    updateAgentAvailability s value = { s with agentAvailable := value.getD s.agentAvailable } := rfl

/-- matching normal unknown は確認を要する場合に attention を設定し lease を解放する。 -/
theorem normalMatchingUnknownAttention
    (s : ConductorState Unit (fun _ => True) Ensemble.Vocabulary.AttemptId)
    (attempt : Ensemble.Vocabulary.AttemptId)
    (payload : BoundaryPayload Unit (fun _ => True))
    (hLease : s.lease = some (.send attempt payload)) :
    let next := (stepConductor s (.sendResult attempt .unknown true none none)).state
    next.attentionAttempt = some attempt ∧ next.lease = none := by
  simp [stepConductor, stepConductorWithBlocked, hLease]

end ConductorTransitionContract.Recovery
