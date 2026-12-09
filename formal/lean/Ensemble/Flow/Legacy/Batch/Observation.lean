import Ensemble.Flow.Legacy.Batch.Step

/-! # 旧 batch recovery の Observation。unknown-only の旧 relation と旧射影の範囲に限り、新経路の保証ではない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- `List.Perm` coverage は各 member ID の dispatch をちょうど反映する。 -/
theorem batch_observation_mem_iff
    (members : List BatchMember) (attempt id : Nat) (obs : List Observation)
    (coverage : obs.Perm (BatchMemberObservations members attempt)) :
    .dispatched id attempt ∈ obs ↔ ∃ member, member ∈ members ∧ member.id = id := by
  rw [coverage.mem_iff]
  simp [BatchMemberObservations]

/-- 観測された dispatch は送信 attempt と batch member によるもの。 -/
theorem batch_observation_member_of_mem
    (members : List BatchMember) (attempt id observedAttempt : Nat)
    (obs : List Observation)
    (coverage : obs.Perm (BatchMemberObservations members attempt))
    (observed : .dispatched id observedAttempt ∈ obs) :
    observedAttempt = attempt ∧ ∃ member, member ∈ members ∧ member.id = id := by
  have expected := coverage.mem_iff.mp observed
  simp [BatchMemberObservations] at expected
  rcases expected with ⟨member, memberPresent, memberId, attemptEq⟩
  exact ⟨attemptEq.symm, member, memberPresent, memberId⟩

/-- member ID の存在と `any` による lookup は一致する。 -/
theorem batchMemberIdAny_iff (members : List BatchMember) (id : EventId) :
    members.any (fun member => member.id == id) = true ↔
      ∃ member, member ∈ members ∧ member.id = id := by
  simp [List.any_eq_true]

/-- この relation の recovery 観測は記録済み全 member の正確な coverage を持つ。 -/
theorem batch_recovery_observation_consistent :
    BatchRecoveryObservationConsistent BatchRecoveryStep := by
  intro s t batch source attempt envelope obs hstep
  cases hstep with
  | batchRecoverySendStarted _ recordPresent recordIdentity membersValid _ sourceUnknown
      membersLastAttempt membersDispatched _ _ coverage =>
      obtain ⟨priorAttempts, origin, _notOperatorResend, sourceHistory⟩ := sourceUnknown
      refine ⟨_, recordPresent, recordIdentity,
        ⟨priorAttempts, origin, sourceHistory⟩, coverage, ?_⟩
      intro member hmember
      have hdispatched := membersDispatched member hmember
      refine ⟨hdispatched, hdispatched, ?_⟩
      exact setBatchMemberAttempts_of_mem s.lastAttempt _ attempt member hmember

/-- process restart recovery event は通知付きであり、観測 coverage は batch member のみ。 -/
theorem batchRecoveryStep_processRestartNotice_separate_from_members
    {s t : State} {batch : BatchId} {source attempt : AttemptId}
    {envelope : BatchRecoveryEnvelope} {obs : List Observation}
    (step : BatchRecoveryStep s
      (.batchRecoverySendStarted batch source attempt envelope) obs t) :
    envelope = .processRestartNotice ∧
      ∃ record, s.batchHistory batch = some record ∧ record.id = batch ∧
        obs.Perm (BatchMemberObservations record.members attempt) := by
  refine ⟨?_, ?_⟩
  · cases step with
    | batchRecoverySendStarted _ _ _ _ _ _ _ _ _ _ _ noticeRequired =>
        exact noticeRequired
  · obtain ⟨record, recordPresent, recordIdentity, _, coverage, _⟩ :=
      batch_recovery_observation_consistent
        (s := s) (t := t) (batch := batch) (source := source)
        (attempt := attempt) (envelope := envelope) (obs := obs) step
    exact ⟨record, recordPresent, recordIdentity, coverage⟩

/-- operator resend も全 member を一段で更新・観測する。 -/
theorem batch_operator_resend_observation_consistent :
    ∀ s t batch source attempt obs,
      BatchRecoveryStep s (.batchOperatorResendStarted batch source attempt) obs t →
        ∃ record, s.batchHistory batch = some record ∧ record.id = batch ∧
          (LastUnknownBatchAttempt record source ∨
            LastFailedOperatorResendBatchAttempt record source) ∧
          obs.Perm (BatchMemberObservations record.members attempt) ∧
          ∀ member, member ∈ record.members →
            s.items member.id = some ⟨member.kind, .dispatched⟩ ∧
            t.items member.id = some ⟨member.kind, .dispatched⟩ ∧
            t.lastAttempt member.id = some attempt := by
  intro s t batch source attempt obs hstep
  cases hstep with
  | batchOperatorResendStarted _ recordPresent recordIdentity _ _ sourceAllowed
      _ membersDispatched _ _ coverage =>
      refine ⟨_, recordPresent, recordIdentity, sourceAllowed, coverage, ?_⟩
      intro member hmember
      have hdispatched := membersDispatched member hmember
      refine ⟨hdispatched, hdispatched, ?_⟩
      exact setBatchMemberAttempts_of_mem s.lastAttempt _ attempt member hmember

/-- 初回 send-start は request の membership / attempt と全 member 観測を同時に記録する。 -/
theorem batch_send_started_records_exact_batch :
    ∀ s t batch members attempt obs,
      BatchRecoveryStep s (.batchSendStarted batch members attempt) obs t →
        s.batchHistory batch = none ∧
        t.batchHistory batch =
          some ⟨batch, members,
            [{ attempt := attempt, origin := .initialSend, result := none }]⟩ ∧
        obs.Perm (BatchMemberObservations members attempt) ∧
        ∀ member, member ∈ members → t.lastAttempt member.id = some attempt := by
  intro s t batch members attempt obs hstep
  cases hstep with
  | batchSendStarted _ batchUnused _ _ _ _ coverage =>
      exact ⟨batchUnused, by simp [batchSendStartedState, setBatchRecord],
        coverage, fun member memberPresent =>
        setBatchMemberAttempts_of_mem s.lastAttempt members attempt member memberPresent⟩

/-- batch companion は generic `ObservationConsistent` を含意する。 -/
theorem batch_observation_consistent :
    ObservationConsistent BatchRecoveryStep := by
  intro s e obs t hstep
  have hstepCopy := hstep
  cases hstep with
  | batchSendStarted historyUnique batchUnused membersValid attemptFresh
      attemptFreshInFlowState membersPending coverage =>
      rename_i batch members attempt
      have noAccepted : ∀ id kind, .accepted id kind ∉ obs := by
        intro id kind observed
        have expected := coverage.mem_iff.mp observed
        simp [BatchMemberObservations] at expected
      have noDiscarded : ∀ id, .discarded id ∉ obs := by
        intro id observed
        have expected := coverage.mem_iff.mp observed
        simp [BatchMemberObservations] at expected
      have noRequeued : ∀ id, .requeued id ∉ obs := by
        intro id observed
        have expected := coverage.mem_iff.mp observed
        simp [BatchMemberObservations] at expected
      have anyFalse (id : EventId)
          (notMember : ¬ ∃ member, member ∈ members ∧ member.id = id) :
          members.any (fun member => member.id == id) = false := by
        cases hAny : members.any (fun member => member.id == id) with
        | false => rfl
        | true =>
            exact False.elim (notMember ((batchMemberIdAny_iff members id).1 hAny))
      refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
      · intro id kind
        constructor
        · intro observed
          exact False.elim (noAccepted id kind observed)
        · rintro ⟨itemAbsent, pendingAfter⟩
          by_cases memberExists : ∃ member, member ∈ members ∧ member.id = id
          · rcases memberExists with ⟨member, memberPresent, memberId⟩
            subst id
            have startItem := dispatchBatchItems_of_member s.items members member
              memberPresent (membersPending member memberPresent)
            simp [batchSendStartedState, startItem] at pendingAfter
          · have hAny := anyFalse id memberExists
            simp [batchSendStartedState, dispatchBatchItems, hAny,
              itemAbsent] at pendingAfter
      · intro id observedAttempt observed
        obtain ⟨attemptEq, member, memberPresent, memberId⟩ :=
          batch_observation_member_of_mem members attempt id observedAttempt obs
            coverage observed
        subst observedAttempt
        subst id
        exact Or.inl ⟨member.kind, membersPending member memberPresent,
          dispatchBatchItems_of_member s.items members member memberPresent
            (membersPending member memberPresent),
          by
            change setBatchMemberAttempts s.lastAttempt members attempt member.id = some attempt
            exact setBatchMemberAttempts_of_mem s.lastAttempt members attempt
              member memberPresent,
          attemptFreshInFlowState.1⟩
      · intro id
        constructor
        · intro observed
          exact False.elim (noDiscarded id observed)
        · rintro ⟨kind, pendingBefore, discardedAfter⟩
          by_cases memberExists : ∃ member, member ∈ members ∧ member.id = id
          · rcases memberExists with ⟨member, memberPresent, memberId⟩
            subst id
            have startItem := dispatchBatchItems_of_member s.items members member
              memberPresent (membersPending member memberPresent)
            simp [batchSendStartedState, startItem] at discardedAfter
          · have hAny := anyFalse id memberExists
            simp [Pending, batchSendStartedState, dispatchBatchItems, hAny] at pendingBefore discardedAfter
            rw [pendingBefore] at discardedAfter
            simp at discardedAfter
      · intro id
        constructor
        · intro observed
          exact False.elim (noRequeued id observed)
        · rintro ⟨dispatchedBefore, pendingAfter⟩
          by_cases memberExists : ∃ member, member ∈ members ∧ member.id = id
          · rcases memberExists with ⟨member, memberPresent, memberId⟩
            subst id
            have pendingItem := membersPending member memberPresent
            simp [pendingItem] at dispatchedBefore
          · have hAny := anyFalse id memberExists
            simp [batchSendStartedState, dispatchBatchItems, hAny] at pendingAfter
            rw [pendingAfter] at dispatchedBefore
            simp at dispatchedBefore
      · intro id
        intro observed
        exact False.elim (noRequeued id observed)
      · intro completedAttempt
        simp [batchSendStartedState]
      · intro id
        by_cases memberExists : ∃ member, member ∈ members ∧ member.id = id
        · rcases memberExists with ⟨member, memberPresent, memberId⟩
          subst id
          right
          refine ⟨attempt, ?_, ?_⟩
          · apply coverage.mem_iff.mpr
            exact List.mem_map.mpr ⟨member, memberPresent, rfl⟩
          · change setBatchMemberAttempts s.lastAttempt members attempt member.id = some attempt
            exact setBatchMemberAttempts_of_mem s.lastAttempt members attempt member
              memberPresent
        · left
          simp [batchSendStartedState, setBatchMemberAttempts,
            anyFalse id memberExists]
      · intro id
        by_cases memberExists : ∃ member, member ∈ members ∧ member.id = id
        · rcases memberExists with ⟨member, memberPresent, memberId⟩
          subst id
          right
          right
          right
          left
          refine ⟨member.kind, attempt, membersPending member memberPresent,
            dispatchBatchItems_of_member s.items members member memberPresent
              (membersPending member memberPresent), ?_⟩
          apply coverage.mem_iff.mpr
          exact List.mem_map.mpr ⟨member, memberPresent, rfl⟩
        · have hAny := anyFalse id memberExists
          cases itemAtId : s.items id with
          | none =>
              left
              simp [batchSendStartedState, dispatchBatchItems, hAny, itemAtId]
          | some item =>
              right
              right
              left
              refine ⟨item, ?_, ?_⟩
              · rfl
              · simp [batchSendStartedState, dispatchBatchItems, hAny, itemAtId]
  | batchSendResult historyUnique recordPresent recordIdentity recordUnique
      latest membersLastAttempt membersDispatched notCompleted =>
      rename_i batch record attempt result
      refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
      · intro id kind
        constructor
        · simp
        · rintro ⟨itemAbsent, pendingAfter⟩
          simp [batchSendResultState] at pendingAfter
          rw [itemAbsent] at pendingAfter
          simp at pendingAfter
      · intro id attempt observed
        simp at observed
      · intro id
        constructor
        · simp
        · rintro ⟨kind, pendingBefore, discardedAfter⟩
          simp [batchSendResultState] at discardedAfter
          rw [pendingBefore] at discardedAfter
          simp at discardedAfter
      · intro id
        constructor
        · simp
        · rintro ⟨dispatchedBefore, pendingAfter⟩
          simp [batchSendResultState] at pendingAfter
          rw [pendingAfter] at dispatchedBefore
          simp at dispatchedBefore
      · intro id observed
        simp at observed
      · intro completedAttempt
        simp [batchSendResultState, eq_comm]
      · intro id
        left
        rfl
      · intro id
        cases hitem : s.items id with
        | none => left; simp [batchSendResultState, hitem]
        | some item =>
            right
            right
            left
            refine ⟨item, rfl, ?_⟩
            simp [batchSendResultState, hitem]
  | batchRecoverySendStarted historyUnique recordPresent recordIdentity
      membersValid recordUnique sourceUnknown membersLastAttempt membersDispatched
      attemptFresh attemptFreshInFlowState coverage _noticeRequired =>
      rename_i batch _record source attempt envelope
      have whole := batch_recovery_observation_consistent
        (s := s) (t := batchRecoverySendStartedState s batch _record attempt)
        (batch := batch) (source := source)
        (attempt := attempt) (envelope := envelope) (obs := obs) hstepCopy
      obtain ⟨recordWitness, historyAtBatch, identity, sourceUnknown, coverage, membersState⟩ :=
        whole
      have sameRecord : recordWitness = _record :=
        Option.some.inj (historyAtBatch.symm.trans recordPresent)
      subst recordWitness
      refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
      · intro id kind
        constructor
        · intro observed
          have expected := coverage.mem_iff.mp observed
          simp [BatchMemberObservations] at expected
        · rintro ⟨itemAbsent, pendingAfter⟩
          simp [batchRecoverySendStartedState] at pendingAfter
          rw [itemAbsent] at pendingAfter
          simp at pendingAfter
      · intro id observedAttempt observed
        obtain ⟨attemptEq, member, memberPresent, memberId⟩ :=
          batch_observation_member_of_mem _record.members attempt id observedAttempt obs
            coverage observed
        subst observedAttempt
        subst id
        rcases membersState member memberPresent with
          ⟨beforeDispatched, afterDispatched, afterAttempt⟩
        refine Or.inr (Or.inr (Or.inl ?_))
        refine ⟨member.kind, batch, source, envelope, _record, rfl,
          historyAtBatch, identity, sourceUnknown, memberPresent,
          beforeDispatched, afterDispatched, afterAttempt,
          attemptFreshInFlowState.1⟩
      · intro id
        constructor
        · intro observed
          have expected := coverage.mem_iff.mp observed
          simp [BatchMemberObservations] at expected
        · rintro ⟨kind, pendingBefore, discardedAfter⟩
          simp [batchRecoverySendStartedState] at discardedAfter
          rw [pendingBefore] at discardedAfter
          simp at discardedAfter
      · intro id
        constructor
        · intro observed
          have expected := coverage.mem_iff.mp observed
          simp [BatchMemberObservations] at expected
        · rintro ⟨dispatchedBefore, pendingAfter⟩
          simp [batchRecoverySendStartedState] at pendingAfter
          rw [pendingAfter] at dispatchedBefore
          simp at dispatchedBefore
      · intro id observed
        have expected := coverage.mem_iff.mp observed
        simp [BatchMemberObservations] at expected
      · intro completedAttempt
        simp [batchRecoverySendStartedState]
      · intro id
        by_cases memberExists : ∃ member, member ∈ _record.members ∧ member.id = id
        · rcases memberExists with ⟨member, memberPresent, memberId⟩
          subst id
          right
          refine ⟨attempt, ?_, (membersState member memberPresent).2.2⟩
          apply coverage.mem_iff.mpr
          exact List.mem_map.mpr ⟨member, memberPresent, rfl⟩
        · left
          have hAnyFalse :
              _record.members.any (fun member => member.id == id) = false := by
            cases hAny : _record.members.any (fun member => member.id == id) with
            | false => rfl
            | true =>
                exact False.elim
                  (memberExists ((batchMemberIdAny_iff _record.members id).1 hAny))
          simp [batchRecoverySendStartedState, setBatchMemberAttempts, hAnyFalse]
      · intro id
        cases hitem : s.items id with
        | none => left; simp [batchRecoverySendStartedState, hitem]
        | some item =>
            right
            right
            left
            exact ⟨item, rfl, by simp [batchRecoverySendStartedState, hitem]⟩
  | batchOperatorResendStarted historyUnique recordPresent recordIdentity
      membersValid recordUnique sourceAllowed membersLastAttempt membersDispatched
      attemptFresh attemptFreshInFlowState coverage =>
      rename_i batch _record source attempt
      have whole := batch_operator_resend_observation_consistent
        (s := s) (t := batchOperatorResendStartedState s batch _record attempt)
        (batch := batch) (source := source)
        (attempt := attempt) (obs := obs) hstepCopy
      obtain ⟨recordWitness, historyAtBatch, identity, sourceAllowed, coverage, membersState⟩ :=
        whole
      have sameRecord : recordWitness = _record :=
        Option.some.inj (historyAtBatch.symm.trans recordPresent)
      subst recordWitness
      refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
      · intro id kind
        constructor
        · intro observed
          have expected := coverage.mem_iff.mp observed
          simp [BatchMemberObservations] at expected
        · rintro ⟨itemAbsent, pendingAfter⟩
          simp [batchOperatorResendStartedState] at pendingAfter
          rw [itemAbsent] at pendingAfter
          simp at pendingAfter
      · intro id observedAttempt observed
        obtain ⟨attemptEq, member, memberPresent, memberId⟩ :=
          batch_observation_member_of_mem _record.members attempt id observedAttempt obs
            coverage observed
        subst observedAttempt
        subst id
        rcases membersState member memberPresent with
          ⟨beforeDispatched, afterDispatched, afterAttempt⟩
        refine Or.inr (Or.inr (Or.inr ?_))
        refine ⟨batch, source, _record, rfl, historyAtBatch, identity,
          sourceAllowed, member.kind, memberPresent, beforeDispatched,
          afterDispatched, afterAttempt, ?_⟩
        exact attemptFreshInFlowState.1
      · intro id
        constructor
        · intro observed
          have expected := coverage.mem_iff.mp observed
          simp [BatchMemberObservations] at expected
        · rintro ⟨kind, pendingBefore, discardedAfter⟩
          simp [batchOperatorResendStartedState] at discardedAfter
          rw [pendingBefore] at discardedAfter
          simp at discardedAfter
      · intro id
        constructor
        · intro observed
          have expected := coverage.mem_iff.mp observed
          simp [BatchMemberObservations] at expected
        · rintro ⟨dispatchedBefore, pendingAfter⟩
          simp [batchOperatorResendStartedState] at pendingAfter
          rw [pendingAfter] at dispatchedBefore
          simp at dispatchedBefore
      · intro id observed
        have expected := coverage.mem_iff.mp observed
        simp [BatchMemberObservations] at expected
      · intro completedAttempt
        simp [batchOperatorResendStartedState]
      · intro id
        by_cases memberExists : ∃ member, member ∈ _record.members ∧ member.id = id
        · rcases memberExists with ⟨member, memberPresent, memberId⟩
          subst id
          right
          refine ⟨attempt, ?_, (membersState member memberPresent).2.2⟩
          apply coverage.mem_iff.mpr
          exact List.mem_map.mpr ⟨member, memberPresent, rfl⟩
        · left
          have hAnyFalse :
              _record.members.any (fun member => member.id == id) = false := by
            cases hAny : _record.members.any (fun member => member.id == id) with
            | false => rfl
            | true =>
                exact False.elim
                  (memberExists ((batchMemberIdAny_iff _record.members id).1 hAny))
          simp [batchOperatorResendStartedState, setBatchMemberAttempts, hAnyFalse]
      · intro id
        cases hitem : s.items id with
        | none => left; simp [batchOperatorResendStartedState, hitem]
        | some item =>
            right
            right
            left
            exact ⟨item, rfl, by simp [batchOperatorResendStartedState, hitem]⟩

/-- 全 batch recovery transition の operator input member は既存 restart 例外へ射影される。 -/
theorem batch_recovery_input_projection_preserves_existing_exception :
    ∀ s t batch source attempt envelope obs,
      BatchRecoveryStep s (.batchRecoverySendStarted batch source attempt envelope) obs t →
        ∃ record, s.batchHistory batch = some record ∧ record.id = batch ∧
          LastUnknownBatchAttempt record source ∧
          ∀ member, member.kind = .operatorInput → member ∈ record.members →
            .dispatched member.id attempt ∈ obs ∧
              BatchInputReplayProjection record member
                (.batchRecoverySendStarted batch source attempt envelope) obs =
                some (.restartRecoveryDispatch member.id attempt,
                  [.dispatched member.id attempt]) := by
  intro s t batch source attempt envelope obs hstep
  obtain ⟨record, recordPresent, recordIdentity, sourceUnknown, coverage, _⟩ :=
    batch_recovery_observation_consistent (s := s) (t := t) (batch := batch)
      (source := source) (attempt := attempt) (envelope := envelope)
      (obs := obs) hstep
  refine ⟨record, recordPresent, recordIdentity, sourceUnknown, ?_⟩
  intro member inputKind memberPresent
  have expected : .dispatched member.id attempt ∈
      BatchMemberObservations record.members attempt :=
    List.mem_map.mpr ⟨member, memberPresent, rfl⟩
  have observed := coverage.mem_iff.mpr expected
  exact ⟨observed, by
    simp [BatchInputReplayProjection, inputKind, memberPresent, recordIdentity]⟩

/-- batch result projection preserves its batch attempt and result in the existing input trace. -/
theorem batch_result_projection_preserves_attempt_and_result
    (record : BatchRecord) (member : BatchMember) (batch attempt : Nat)
    (result : SendResult) (obs : List Observation)
    (recordIdentity : record.id = batch)
    (inputKind : member.kind = .operatorInput)
    (memberPresent : member ∈ record.members) :
    BatchInputReplayProjection record member
      (.batchSendResult batch attempt result) obs =
      some (.sendResult attempt result, []) := by
  simp [BatchInputReplayProjection, recordIdentity, inputKind, memberPresent]

end Ensemble.Flow
