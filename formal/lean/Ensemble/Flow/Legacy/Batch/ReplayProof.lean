import Ensemble.Flow.Legacy.Batch.ReplayResults

/-! # 旧 batch recovery の ReplayProof。unknown-only の旧 relation と旧射影の範囲に限り、新経路の保証ではない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- input 射影で acceptance として出る operator input は対象 ID だけである。 -/
theorem projectBatchInputEvent_no_accepted
    {projectedId : EventId} {s t : State} {batchEvent : Event}
    {batchObs : List Observation}
    (step : BatchRecoveryStep s batchEvent batchObs t) :
    ∀ observedId kind,
      .accepted observedId kind ∉
        (projectBatchInputEvent projectedId s batchEvent batchObs).2 := by
  cases step with
  | @batchSendStarted s batch members attempt batchObs
      historyUnique batchUnused membersValid attemptFresh
      attemptFreshInFlowState membersPending coverage =>
      intro observedId kind accepted
      simp only [projectBatchInputEvent] at accepted
      split at accepted <;> simp at accepted
  | @batchSendResult s batch record attempt result historyUnique recordPresent
      recordIdentity recordUnique latest membersLastAttempt membersDispatched
      attemptNotCompleted =>
      intro observedId kind accepted
      simp only [projectBatchInputEvent, recordPresent] at accepted
      split at accepted <;> simp at accepted
  | @batchRecoverySendStarted s batch record source attempt envelope batchObs
      historyUnique recordPresent recordIdentity membersValid recordUnique
      sourceUnknown membersLastAttempt membersDispatched attemptFresh
      attemptFreshInFlowState coverage =>
      intro observedId kind accepted
      simp only [projectBatchInputEvent, recordPresent] at accepted
      split at accepted <;> simp at accepted
  | @batchOperatorResendStarted s batch record source attempt batchObs
      historyUnique recordPresent recordIdentity membersValid recordUnique
      sourceAllowed membersLastAttempt membersDispatched attemptFresh
      attemptFreshInFlowState coverage =>
      intro observedId kind accepted
      simp only [projectBatchInputEvent, recordPresent] at accepted
      split at accepted <;> simp at accepted

theorem batchInputReplayStep_acceptOperatorInput_id
    {id observedId : EventId} {s t : State} {event : Event}
    {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (accepted : .accepted observedId .operatorInput ∈ obs) :
    observedId = id := by
  rcases step with ⟨_, obsEq, _, _⟩ |
    ⟨batchEvent, batchObs, batchStep, projection⟩
  · have acceptedSingleton :
        Observation.accepted observedId .operatorInput ∈
          [Observation.accepted id .operatorInput] := by
      simpa [obsEq] using accepted
    simpa using List.mem_singleton.mp acceptedSingleton
  · have noAccepted :=
      projectBatchInputEvent_no_accepted (projectedId := id) batchStep
        observedId .operatorInput
    have projectedObs := congrArg Prod.snd projection
    change (projectBatchInputEvent id s batchEvent batchObs).2 = obs at projectedObs
    rw [← projectedObs] at accepted
    exact (noAccepted accepted).elim

/-- 実行 trace の acceptance observation も対象 operator input ID に限られる。 -/
theorem batchInputReplayRun_acceptOperatorInput_id
    {id observedId : EventId} {s t : State}
    {trace : List (Event × List Observation)}
    (run : Run (BatchInputReplayStep id) s trace t)
    (accepted : Observed trace (.accepted observedId .operatorInput)) :
    observedId = id := by
  induction run with
  | nil _ =>
      simp [Observed] at accepted
  | @cons s middle t event obs rest first restRun inductionHypothesis =>
      rcases accepted with ⟨entry, entryPresent, observed⟩
      rcases List.mem_cons.mp entryPresent with head | tail
      · subst entry
        exact batchInputReplayStep_acceptOperatorInput_id first observed
      · exact inductionHypothesis ⟨entry, tail, observed⟩

/-- operator input 射影は既存の `NoAutomaticInputReplay` 契約を満たす。 -/
theorem batchInputReplay_noAutomaticInputReplay (id : EventId) :
    NoAutomaticInputReplay (BatchReplayInitial id) (BatchInputReplayStep id) := by
  intro start before s t u attempt result observedId obs after
  intro initial runBefore accepted dispatched resultNotCompleted resultStep runAfter
  have observedIdEq :=
    batchInputReplayRun_acceptOperatorInput_id runBefore accepted
  subst observedId
  have prefixBefore :=
    batchInputReplayRun_prefixInvariant_initial initial runBefore
  obtain ⟨_, obsEmpty, _⟩ :=
    batchInputReplayStep_send_result_target_dispatched resultStep
  refine ⟨?_, ?_⟩
  · intro next observed
    rw [obsEmpty] at observed
    simp at observed
  · constructor
    · intro failedCondition
      cases result with
      | completed => simp at failedCondition
      | unknown => simp at failedCondition
      | failed =>
          have failedStep : BatchInputReplayStep id s
              (.sendResult attempt .failed) obs t := by
            simpa using resultStep
          have failedClass :=
            batchInputReplayStep_failedResult_owner prefixBefore failedStep
          have prefixAfter :=
            batchInputReplayPrefixInvariant_step resultStep prefixBefore
          rcases failedClass with normal | resend
          · rcases normal with ⟨notRecorded, failedOwner⟩
            refine ⟨?_, ?_⟩
            · intro recorded
              exact False.elim (notRecorded recorded)
            · intro _
              exact batchInputReplayRun_failedNonOperator_no_dispatch runAfter
                prefixAfter failedOwner
          · rcases resend with ⟨recorded, resendOwner⟩
            refine ⟨?_, ?_⟩
            · intro _
              exact batchInputReplayRun_failedOperatorResend_dispatch_only runAfter
                prefixAfter resendOwner
            · intro notRecorded
              exact False.elim (notRecorded recorded)
    · intro unknownCondition
      cases result with
      | completed => simp at unknownCondition
      | failed => simp at unknownCondition
      | unknown =>
          have unknownStep : BatchInputReplayStep id s
              (.sendResult attempt .unknown) obs t := by
            simpa using resultStep
          exact (batchInputReplay_unknown_NoAutomaticInputReplay_clause
            unknownStep runAfter).2

end Ensemble.Flow
