import Ensemble.Flow.Legacy.Batch.ReplayCorrespondence

/-! # 旧 batch recovery の ReplayResults。unknown-only の旧 relation と旧射影の範囲に限り、新経路の保証ではない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- input に射影された sendResult は、保存 batch の同じ input member に対応する。 -/
theorem batchInputReplayStep_send_result_target_dispatched
    {id : EventId} {s t : State} {attempt : AttemptId} {result : SendResult}
    {obs : List Observation}
    (step : BatchInputReplayStep id s (.sendResult attempt result) obs t) :
    s.items id = some ⟨.operatorInput, .dispatched⟩ ∧ obs = [] ∧
      t.items id = some ⟨.operatorInput, .dispatched⟩ := by
  rcases step with ⟨eventEq, _, _, _⟩ |
    ⟨batchEvent, batchObs, batchStep, projectionEq⟩
  · simp at eventEq
  · cases batchStep with
    | @batchSendStarted s batch members nextAttempt batchObs historyUnique batchUnused
        membersValid attemptFresh attemptFreshInFlowState membersPending coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ members
        · simp [projectBatchInputEvent, memberPresent] at projectionEq
        · simp [projectBatchInputEvent, ite_eq_right memberPresent] at projectionEq
    | @batchSendResult s batch record nextAttempt batchResult historyUnique
        recordPresent recordIdentity recordUnique latest membersLastAttempt
        membersDispatched notCompleted =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          have projectedEq :
              (Event.sendResult nextAttempt batchResult, []) =
                (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_left conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          have sameAttempt : nextAttempt = attempt := by
            injection eventEq
          subst attempt
          have beforeDispatched :=
            membersDispatched ⟨id, .operatorInput⟩ memberPresent
          have observationEq := congrArg Prod.snd projectedEq
          change [] = obs at observationEq
          exact ⟨beforeDispatched, observationEq.symm,
            by simpa [batchSendResultState] using beforeDispatched⟩
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_right conditionFalse] at projectionEq
    | @batchRecoverySendStarted s batch record source nextAttempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_left conditionTrue] at projectionEq
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_right conditionFalse] at projectionEq
    | @batchOperatorResendStarted s batch record source nextAttempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_left conditionTrue] at projectionEq
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_right conditionFalse] at projectionEq

/-- input replay result event は、その input を含む batch の最新 attempt result である。 -/
theorem batchInputReplayStep_send_result_owner
    {id : EventId} {s t : State} {attempt : AttemptId} {result : SendResult}
    {obs : List Observation}
    (step : BatchInputReplayStep id s (.sendResult attempt result) obs t) :
    ∃ batch record, s.batchHistory batch = some record ∧ record.id = batch ∧
      (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members ∧
      BatchAttemptIdsUnique record ∧ LastStartedBatchAttempt record attempt ∧
      t.batchHistory batch = some (recordBatchResult record attempt result) := by
  rcases step with accepted | ⟨batchEvent, batchObs, batchStep, projectionEq⟩
  · rcases accepted with ⟨eventEq, _, _, _⟩
    cases eventEq
  · cases batchStep with
    | @batchSendStarted s batch members nextAttempt batchObs historyUnique
        batchUnused membersValid attemptFresh attemptFreshInFlowState
        membersPending coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ members
        · simp [projectBatchInputEvent, memberPresent] at projectionEq
        · simp [projectBatchInputEvent, ite_eq_right memberPresent] at projectionEq
    | @batchSendResult s batch record nextAttempt batchResult historyUnique
        recordPresent recordIdentity recordUnique latest membersLastAttempt
        membersDispatched notCompleted =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          have projectedEq :
              (Event.sendResult nextAttempt batchResult, []) =
                (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_left conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          injection eventEq with sameAttempt sameResult
          refine ⟨batch, record, recordPresent, recordIdentity, memberPresent,
            recordUnique, ?_, ?_⟩
          · simpa [sameAttempt] using latest
          · simp [batchSendResultState, setBatchRecord, sameAttempt, sameResult]
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_right conditionFalse] at projectionEq
    | @batchRecoverySendStarted s batch record source nextAttempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_left conditionTrue] at projectionEq
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_right conditionFalse] at projectionEq
    | @batchOperatorResendStarted s batch record source nextAttempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_left conditionTrue] at projectionEq
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          simp [projectBatchInputEvent, recordPresent,
            ite_eq_right conditionFalse] at projectionEq

/-- failed result の直前 trace と ledger が、通常 failed / resend failed を区別する。 -/
theorem batchInputReplayStep_failedResult_owner
    {id : EventId} {before : List (Event × List Observation)}
    {s t : State} {attempt : AttemptId} {obs : List Observation}
    (prefixInvariant : BatchInputReplayPrefixInvariant id before.reverse s)
    (step : BatchInputReplayStep id s (.sendResult attempt .failed) obs t) :
    (¬ OperatorResendDispatchRecorded before id attempt ∧
        BatchInputFailedNonOperatorOwner id t) ∨
      (OperatorResendDispatchRecorded before id attempt ∧
        BatchInputLatestOperatorResendOwner id t) := by
  have prefixKeep := prefixInvariant
  rcases prefixInvariant with ⟨_, historyUnique, _⟩
  obtain ⟨batch, record, recordPresent, recordIdentity, memberPresent,
    recordUnique, latest, updatedPresent⟩ :=
    batchInputReplayStep_send_result_owner step
  obtain ⟨prior, origin, latestHistory, updatedHistory⟩ :=
    recordBatchResult_updates_exact_latest record attempt .failed
      (historyUnique batch record recordPresent) latest
  have resendRecordedIff :=
    batchInputReplayPrefix_resendRecorded_iff_latestResend prefixKeep batch record
      attempt recordPresent recordIdentity memberPresent latest
  by_cases resendRecorded : OperatorResendDispatchRecorded before id attempt
  · obtain ⟨resendPrior, resendHistory⟩ :=
      resendRecordedIff.mp resendRecorded
    have resendEntry :
        ({ attempt := attempt, origin := .operatorResend, result := none } :
          BatchAttempt) ∈ record.attempts := by
      rw [resendHistory]
      simp
    have resendEntryEq := batchAttemptEntry_eq_lastStarted record attempt origin
      prior (historyUnique batch record recordPresent) latestHistory
      ⟨attempt, .operatorResend, none⟩ resendEntry rfl
    have originEq : origin = .operatorResend := by
      have h := congrArg BatchAttempt.origin resendEntryEq
      simpa using h.symm
    have updatedResendHistory :
        (recordBatchResult record attempt .failed).attempts =
          prior ++
            [{ attempt := attempt, origin := .operatorResend,
                result := some .failed }] := by
      simpa [originEq] using updatedHistory
    exact Or.inr ⟨resendRecorded,
      batch, recordBatchResult record attempt .failed,
      prior, attempt, some .failed, updatedPresent, recordIdentity,
      memberPresent, updatedResendHistory⟩
  · have originNotResend : origin ≠ .operatorResend := by
      intro originIsResend
      apply resendRecorded
      apply resendRecordedIff.mpr
      exact ⟨prior, by simpa [originIsResend] using latestHistory⟩
    have updatedFailedHistory :
        (recordBatchResult record attempt .failed).attempts =
          prior ++
            [{ attempt := attempt, origin := origin,
                result := some .failed }] := by
      exact updatedHistory
    exact Or.inl ⟨resendRecorded,
      batch, recordBatchResult record attempt .failed, attempt,
      updatedPresent, recordIdentity, memberPresent,
      ⟨prior, origin, originNotResend, updatedFailedHistory⟩⟩

/-- completed result は対象 input の batch record にも最終結果として残る。 -/
theorem batchInputReplayStep_completedResult_owner
    {id : EventId} {s t : State} {attempt : AttemptId} {obs : List Observation}
    (step : BatchInputReplayStep id s (.sendResult attempt .completed) obs t) :
    BatchInputCompletedOwner id t := by
  obtain ⟨batch, record, recordPresent, recordIdentity, memberPresent,
    recordUnique, latest, updatedPresent⟩ :=
    batchInputReplayStep_send_result_owner step
  obtain ⟨prior, origin, _, updatedHistory⟩ :=
    recordBatchResult_updates_exact_latest record attempt .completed
      recordUnique latest
  exact ⟨batch, recordBatchResult record attempt .completed, attempt,
    updatedPresent, recordIdentity, memberPresent,
    ⟨prior, origin, updatedHistory⟩⟩

/-- 最新 operator-resend origin は result 更新後も末尾に残る。 -/
theorem recordBatchResult_preserves_latest_resend_origin
    (record : BatchRecord) (attempt : AttemptId) (result : SendResult)
    (unique : BatchAttemptIdsUnique record)
    (latest : LastStartedBatchAttempt record attempt)
    (lastResend : ∃ prior oldAttempt oldResult,
      record.attempts = prior ++
        [{ attempt := oldAttempt, origin := .operatorResend, result := oldResult }]) :
    ∃ prior, (recordBatchResult record attempt result).attempts =
      prior ++
        [{ attempt := attempt, origin := .operatorResend,
            result := some result }] := by
  obtain ⟨_, oldAttempt, oldResult, oldHistory⟩ := lastResend
  obtain ⟨latestPrior, latestOrigin, latestHistory⟩ := latest
  have sameHistory := oldHistory.symm.trans latestHistory
  have sameLast := congrArg List.getLast? sameHistory
  have lastEntryEq : (⟨oldAttempt, .operatorResend, oldResult⟩ : BatchAttempt) =
      ⟨attempt, latestOrigin, none⟩ := by
    have someEq :
        some (⟨oldAttempt, .operatorResend, oldResult⟩ : BatchAttempt) =
          some (⟨attempt, latestOrigin, none⟩ : BatchAttempt) := by
      simpa using sameLast
    exact Option.some.inj someEq
  have latestOriginEq : latestOrigin = .operatorResend := by
    have originEq := congrArg BatchAttempt.origin lastEntryEq
    simpa using originEq.symm
  have idsUnique : (record.attempts.map (·.attempt)).Nodup := unique
  rw [latestHistory] at idsUnique
  simp only [List.map_append, List.map_cons, List.map_nil] at idsUnique
  have attemptNotInPrior : attempt ∉ latestPrior.map (·.attempt) := by
    intro attemptInPrior
    have disjoint := (List.nodup_append.mp idsUnique).2.2
      attempt attemptInPrior attempt (by simp)
    exact disjoint rfl
  refine ⟨latestPrior, ?_⟩
  rw [recordBatchResult, latestHistory, List.map_append,
    updateBatchAttemptResult_map_of_fresh latestPrior attempt result
      attemptNotInPrior]
  simp [updateBatchAttemptResult, latestOriginEq]

/-- 最新 resend origin は process restart recovery の source にならない。 -/
theorem latestOperatorResend_not_restartSource
    (record : BatchRecord) (source : AttemptId)
    (lastResend : ∃ prior attempt result,
      record.attempts = prior ++
        [{ attempt := attempt, origin := .operatorResend, result := result }])
    (sourceUnknown : LastUnknownBatchAttemptNotOperatorResend record source) :
    False := by
  obtain ⟨_, attempt, result, resendHistory⟩ := lastResend
  obtain ⟨unknownPrior, unknownOrigin, originNotResend, unknownHistory⟩ :=
    sourceUnknown
  have sameHistory := resendHistory.symm.trans unknownHistory
  have sameLast := congrArg List.getLast? sameHistory
  simp at sameLast
  rcases sameLast with ⟨_, originEq, _⟩
  exact originNotResend originEq.symm

/-- failed result は同じ attempt の再度の send-start 結果を受け付けない。 -/
theorem failedNonOperatorResend_not_lastStarted
    (record : BatchRecord) (failedAttempt latestAttempt : AttemptId)
    (failed : LastFailedNonOperatorResendBatchAttempt record failedAttempt)
    (latest : LastStartedBatchAttempt record latestAttempt) :
    False := by
  rcases failed with ⟨failedPrior, origin, _, failedHistory⟩
  rcases latest with ⟨latestPrior, latestOrigin, latestHistory⟩
  have sameHistory := failedHistory.symm.trans latestHistory
  have sameLast := congrArg List.getLast? sameHistory
  simp at sameLast

/-- 二種類の結果分類は同じ record の最新結果として同時には成立しない。 -/
theorem failedNonOperatorResend_not_anyUnknown
    (record : BatchRecord) (failedAttempt source : AttemptId)
    (failed : LastFailedNonOperatorResendBatchAttempt record failedAttempt)
    (unknown : LastUnknownBatchAttempt record source) :
    False := by
  rcases failed with ⟨failedPrior, failedOrigin, _, failedHistory⟩
  rcases unknown with ⟨unknownPrior, unknownOrigin, unknownHistory⟩
  have sameHistory := failedHistory.symm.trans unknownHistory
  have sameLast := congrArg List.getLast? sameHistory
  simp at sameLast

/-- 通常 failed と failed operator resend は同じ record の最新結果にはなれない。 -/
theorem failedNonOperatorResend_not_anyFailedOperatorResend
    (record : BatchRecord) (failedAttempt source : AttemptId)
    (failed : LastFailedNonOperatorResendBatchAttempt record failedAttempt)
    (resendFailed : LastFailedOperatorResendBatchAttempt record source) :
    False := by
  rcases failed with ⟨failedPrior, failedOrigin, originNotResend, failedHistory⟩
  rcases resendFailed with ⟨resendPrior, resendHistory⟩
  have sameHistory := failedHistory.symm.trans resendHistory
  have sameLast := congrArg List.getLast? sameHistory
  have sameEntry :
      (⟨failedAttempt, failedOrigin, some SendResult.failed⟩ : BatchAttempt) =
        ⟨source, .operatorResend, some SendResult.failed⟩ := by
    have someEq :
        some (⟨failedAttempt, failedOrigin, some SendResult.failed⟩ : BatchAttempt) =
          some (⟨source, .operatorResend, some SendResult.failed⟩ : BatchAttempt) := by
      simpa using sameLast
    exact Option.some.inj someEq
  have originEq := congrArg BatchAttempt.origin sameEntry
  exact originNotResend originEq

/-- completed result は同じ record の最新 attempt として再開できない。 -/
theorem completedBatchAttempt_not_anyLastStarted
    (record : BatchRecord) (completedAttempt latestAttempt : AttemptId)
    (completed : LastCompletedBatchAttempt record completedAttempt)
    (latest : LastStartedBatchAttempt record latestAttempt) :
    False := by
  rcases completed with ⟨completedPrior, completedOrigin, completedHistory⟩
  rcases latest with ⟨latestPrior, latestOrigin, latestHistory⟩
  have sameHistory := completedHistory.symm.trans latestHistory
  have sameLast := congrArg List.getLast? sameHistory
  simp at sameLast

/-- completed result は recovery / operator resend の source にならない。 -/
theorem completedBatchAttempt_no_replay_source
    (record : BatchRecord) (completedAttempt source : AttemptId)
    (completed : LastCompletedBatchAttempt record completedAttempt) :
    ¬ LastUnknownBatchAttempt record source ∧
      ¬ LastFailedOperatorResendBatchAttempt record source := by
  constructor
  · intro unknown
    rcases completed with ⟨completedPrior, completedOrigin, completedHistory⟩
    rcases unknown with ⟨unknownPrior, unknownOrigin, unknownHistory⟩
    have sameHistory := completedHistory.symm.trans unknownHistory
    have sameLast := congrArg List.getLast? sameHistory
    simp at sameLast
  · intro failedResend
    rcases completed with ⟨completedPrior, completedOrigin, completedHistory⟩
    rcases failedResend with ⟨resendPrior, resendHistory⟩
    have sameHistory := completedHistory.symm.trans resendHistory
    have sameLast := congrArg List.getLast? sameHistory
    simp at sameLast

/-- completed owner は全 batch transition 後も履歴に残る。 -/
theorem batchInputCompletedOwner_step
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (owner : BatchInputCompletedOwner id s) :
    BatchInputCompletedOwner id t := by
  rcases owner with ⟨ownerBatch, ownerRecord, completedAttempt, ownerPresent,
    ownerIdentity, ownerMember, completed⟩
  rcases step with accepted | ⟨batchEvent, batchObs, batchStep, projection⟩
  · rcases accepted with ⟨_, _, _, stateEq⟩
    subst t
    exact ⟨ownerBatch, ownerRecord, completedAttempt,
      by simpa [acceptBatchMemberState] using ownerPresent,
      ownerIdentity, ownerMember, completed⟩
  · cases batchStep with
    | @batchSendStarted s batch members attempt batchObs
        historyUnique batchUnused membersValid attemptFresh
        attemptFreshInFlowState membersPending coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          rw [batchUnused] at ownerPresent
          cases ownerPresent
        · refine ⟨ownerBatch, ownerRecord, completedAttempt, ?_,
            ownerIdentity, ownerMember, completed⟩
          simpa [batchSendStartedState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchSendResult s batch record attempt result historyUnique
        recordPresent recordIdentity recordUnique latest membersLastAttempt
        membersDispatched notCompleted =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          exact False.elim
            (completedBatchAttempt_not_anyLastStarted record completedAttempt
              attempt completed latest)
        · refine ⟨ownerBatch, ownerRecord, completedAttempt, ?_,
            ownerIdentity, ownerMember, completed⟩
          simpa [batchSendResultState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchRecoverySendStarted s batch record source attempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          have sourceUnknown' : LastUnknownBatchAttempt record source := by
            rcases sourceUnknown with ⟨prior, origin, _, history⟩
            exact ⟨prior, origin, history⟩
          exact False.elim
            ((completedBatchAttempt_no_replay_source record completedAttempt source
              completed).1 sourceUnknown')
        · refine ⟨ownerBatch, ownerRecord, completedAttempt, ?_,
            ownerIdentity, ownerMember, completed⟩
          simpa [batchRecoverySendStartedState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchOperatorResendStarted s batch record source attempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          have noReplaySource :=
            completedBatchAttempt_no_replay_source record completedAttempt source
              completed
          rcases sourceAllowed with unknown | failedResend
          · exact False.elim (noReplaySource.1 unknown)
          · exact False.elim (noReplaySource.2 failedResend)
        · refine ⟨ownerBatch, ownerRecord, completedAttempt, ?_,
            ownerIdentity, ownerMember, completed⟩
          simpa [batchOperatorResendStartedState, setBatchRecord, sameBatch] using
            ownerPresent

/-- completed owner の後は recovery/resend source がなく、新しい dispatch は出ない。 -/
theorem batchInputReplayStep_completed_no_dispatch
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (owners : BatchInputOwnerInvariant id s)
    (completedOwner : BatchInputCompletedOwner id s) :
    ∀ attempt, .dispatched id attempt ∉ obs := by
  rcases completedOwner with ⟨ownerBatch, ownerRecord, completedAttempt,
    ownerPresent, ownerIdentity, ownerMember, completed⟩
  have itemDispatched :=
    owners.1 ownerBatch ownerRecord ownerPresent ownerIdentity ownerMember
  intro attempt observed
  obtain ⟨batch, record, source, recordPresent, recordIdentity,
    memberPresent, sourceCase⟩ :=
    batchInputReplayStep_dispatch_source step itemDispatched observed
  have sameBatch := owners.2 ownerBatch ownerRecord batch record
    ownerPresent ownerIdentity ownerMember recordPresent recordIdentity
    memberPresent
  have recordPresentAtOwner : s.batchHistory ownerBatch = some record := by
    simpa [sameBatch] using recordPresent
  have recordEq : record = ownerRecord :=
    Option.some.inj (recordPresentAtOwner.symm.trans ownerPresent)
  subst record
  have noReplaySource :=
    completedBatchAttempt_no_replay_source ownerRecord completedAttempt source
      completed
  rcases sourceCase with ⟨_, sourceUnknown⟩ | ⟨_, sourceAllowed⟩
  · have sourceUnknown' : LastUnknownBatchAttempt ownerRecord source := by
      rcases sourceUnknown with ⟨prior, origin, _, history⟩
      exact ⟨prior, origin, history⟩
    exact False.elim (noReplaySource.1 sourceUnknown')
  · rcases sourceAllowed with unknown | failedResend
    · exact False.elim (noReplaySource.1 unknown)
    · exact False.elim (noReplaySource.2 failedResend)

/-- 通常 failed owner はどの batch transition でも同じ record のまま保たれる。 -/
theorem batchInputFailedNonOperatorOwner_step
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (owner : BatchInputFailedNonOperatorOwner id s) :
    BatchInputFailedNonOperatorOwner id t := by
  rcases owner with ⟨ownerBatch, ownerRecord, failedAttempt, ownerPresent,
    ownerIdentity, ownerMember, failed⟩
  rcases step with accepted | ⟨batchEvent, batchObs, batchStep, projection⟩
  · rcases accepted with ⟨_, _, _, stateEq⟩
    subst t
    exact ⟨ownerBatch, ownerRecord, failedAttempt,
      by simpa [acceptBatchMemberState] using ownerPresent,
      ownerIdentity, ownerMember, failed⟩
  · cases batchStep with
    | @batchSendStarted s batch members attempt batchObs
        historyUnique batchUnused membersValid attemptFresh
        attemptFreshInFlowState membersPending coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          rw [batchUnused] at ownerPresent
          cases ownerPresent
        · refine ⟨ownerBatch, ownerRecord, failedAttempt, ?_,
            ownerIdentity, ownerMember, failed⟩
          simpa [batchSendStartedState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchSendResult s batch record attempt result historyUnique
        recordPresent recordIdentity recordUnique latest membersLastAttempt
        membersDispatched notCompleted =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          exact False.elim
            (failedNonOperatorResend_not_lastStarted record failedAttempt attempt
              failed latest)
        · refine ⟨ownerBatch, ownerRecord, failedAttempt, ?_,
            ownerIdentity, ownerMember, failed⟩
          simpa [batchSendResultState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchRecoverySendStarted s batch record source attempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          have sourceUnknown' : LastUnknownBatchAttempt record source := by
            rcases sourceUnknown with ⟨prior, origin, _, history⟩
            exact ⟨prior, origin, history⟩
          exact False.elim
            (failedNonOperatorResend_not_anyUnknown record failedAttempt source
              failed sourceUnknown')
        · refine ⟨ownerBatch, ownerRecord, failedAttempt, ?_,
            ownerIdentity, ownerMember, failed⟩
          simpa [batchRecoverySendStartedState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchOperatorResendStarted s batch record source attempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          rcases sourceAllowed with unknown | resendFailed
          · exact False.elim
              (failedNonOperatorResend_not_anyUnknown record failedAttempt source
                failed unknown)
          · exact False.elim
              (failedNonOperatorResend_not_anyFailedOperatorResend record
                failedAttempt source failed resendFailed)
        · refine ⟨ownerBatch, ownerRecord, failedAttempt, ?_,
            ownerIdentity, ownerMember, failed⟩
          simpa [batchOperatorResendStartedState, setBatchRecord, sameBatch] using
            ownerPresent

/-- result 以外の input replay 遷移は、operator-resend の最新 origin を保つ。 -/
theorem batchInputLatestOperatorResendOwner_step
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (owner : BatchInputLatestOperatorResendOwner id s) :
    BatchInputLatestOperatorResendOwner id t := by
  rcases owner with ⟨ownerBatch, ownerRecord, prior, oldAttempt, oldResult,
    ownerPresent, ownerIdentity, ownerMember, ownerHistory⟩
  rcases step with accepted | ⟨batchEvent, batchObs, batchStep, projection⟩
  · rcases accepted with ⟨_, _, _, stateEq⟩
    subst t
    exact ⟨ownerBatch, ownerRecord, prior, oldAttempt, oldResult,
      by simpa [acceptBatchMemberState] using ownerPresent,
      ownerIdentity, ownerMember, ownerHistory⟩
  · cases batchStep with
    | @batchSendStarted s batch members attempt batchObs
        historyUnique batchUnused membersValid attemptFresh
        attemptFreshInFlowState membersPending coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          rw [batchUnused] at ownerPresent
          cases ownerPresent
        · refine ⟨ownerBatch, ownerRecord, prior, oldAttempt, oldResult,
            ?_, ownerIdentity, ownerMember, ownerHistory⟩
          simpa [batchSendStartedState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchSendResult s batch record attempt result historyUnique
        recordPresent recordIdentity recordUnique latest membersLastAttempt
        membersDispatched notCompleted =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          obtain ⟨newPrior, resultHistory⟩ :=
            recordBatchResult_preserves_latest_resend_origin record attempt result
              recordUnique latest ⟨prior, oldAttempt, oldResult, ownerHistory⟩
          refine ⟨batch, recordBatchResult record attempt result, newPrior,
            attempt, some result, ?_, recordIdentity, ?_, resultHistory⟩
          · simp [batchSendResultState, setBatchRecord]
          · simpa [recordBatchResult] using ownerMember
        · refine ⟨ownerBatch, ownerRecord, prior, oldAttempt, oldResult,
            ?_, ownerIdentity, ownerMember, ownerHistory⟩
          simpa [batchSendResultState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchRecoverySendStarted s batch record source attempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          exact False.elim
            (latestOperatorResend_not_restartSource record source
              ⟨prior, oldAttempt, oldResult, ownerHistory⟩ sourceUnknown)
        · refine ⟨ownerBatch, ownerRecord, prior, oldAttempt, oldResult,
            ?_, ownerIdentity, ownerMember, ownerHistory⟩
          simpa [batchRecoverySendStartedState, setBatchRecord, sameBatch] using
            ownerPresent
    | @batchOperatorResendStarted s batch record source attempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases sameBatch : ownerBatch = batch
        · rw [sameBatch] at ownerPresent
          have recordEq : ownerRecord = record :=
            Option.some.inj (ownerPresent.symm.trans recordPresent)
          subst ownerRecord
          let newRecord : BatchRecord :=
            { record with attempts := record.attempts ++
              [{ attempt := attempt, origin := .operatorResend, result := none }] }
          refine ⟨batch, newRecord,
            (prior ++ [⟨oldAttempt, .operatorResend, oldResult⟩]),
            attempt, none, ?_, ?_, ?_, ?_⟩
          · simp [batchOperatorResendStartedState, setBatchRecord, newRecord]
          · simp [newRecord, recordIdentity]
          · simpa [newRecord, ownerHistory] using ownerMember
          · simp [newRecord, ownerHistory, List.append_assoc]
        · refine ⟨ownerBatch, ownerRecord, prior, oldAttempt, oldResult,
            ?_, ownerIdentity, ownerMember, ownerHistory⟩
          simpa [batchOperatorResendStartedState, setBatchRecord, sameBatch] using
            ownerPresent

/-- 通常 failed owner の後には、その input を含む resend/recovery source がない。 -/
theorem batchInputReplayStep_failedNonOperator_no_dispatch
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (owners : BatchInputOwnerInvariant id s)
    (failedOwner : BatchInputFailedNonOperatorOwner id s) :
    ∀ attempt, .dispatched id attempt ∉ obs := by
  rcases failedOwner with ⟨ownerBatch, ownerRecord, failedAttempt, ownerPresent,
    ownerIdentity, ownerMember, failed⟩
  have itemDispatched :=
    owners.1 ownerBatch ownerRecord ownerPresent ownerIdentity ownerMember
  intro attempt observed
  obtain ⟨batch, record, source, recordPresent, recordIdentity,
    memberPresent, sourceCase⟩ :=
    batchInputReplayStep_dispatch_source step itemDispatched observed
  have sameBatch := owners.2 ownerBatch ownerRecord batch record
    ownerPresent ownerIdentity ownerMember recordPresent recordIdentity
    memberPresent
  have recordPresentAtOwner : s.batchHistory ownerBatch = some record := by
    simpa [sameBatch] using recordPresent
  have recordEq : record = ownerRecord :=
    Option.some.inj (recordPresentAtOwner.symm.trans ownerPresent)
  subst record
  rcases sourceCase with ⟨_, sourceUnknown⟩ | ⟨_, sourceAllowed⟩
  · have sourceUnknown' : LastUnknownBatchAttempt ownerRecord source := by
      rcases sourceUnknown with ⟨prior, origin, _, history⟩
      exact ⟨prior, origin, history⟩
    exact False.elim
      (failedNonOperatorResend_not_anyUnknown ownerRecord failedAttempt source
        failed sourceUnknown')
  · rcases sourceAllowed with sourceUnknown | resendFailed
    · exact False.elim
        (failedNonOperatorResend_not_anyUnknown ownerRecord failedAttempt source
          failed sourceUnknown)
    · exact False.elim
        (failedNonOperatorResend_not_anyFailedOperatorResend ownerRecord
          failedAttempt source failed resendFailed)

/-- operator resend が最新 origin の間、dispatch は operator resend event に限る。 -/
theorem batchInputReplayStep_latestResend_dispatch_only
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (owners : BatchInputOwnerInvariant id s)
    (resendOwner : BatchInputLatestOperatorResendOwner id s) :
    ∀ attempt, .dispatched id attempt ∈ obs →
      event = .operatorResend id attempt := by
  rcases resendOwner with ⟨ownerBatch, ownerRecord, prior, oldAttempt, result,
    ownerPresent, ownerIdentity, ownerMember, ownerHistory⟩
  have itemDispatched :=
    owners.1 ownerBatch ownerRecord ownerPresent ownerIdentity ownerMember
  intro attempt observed
  obtain ⟨batch, record, source, recordPresent, recordIdentity,
    memberPresent, sourceCase⟩ :=
    batchInputReplayStep_dispatch_source step itemDispatched observed
  have sameBatch := owners.2 ownerBatch ownerRecord batch record
    ownerPresent ownerIdentity ownerMember recordPresent recordIdentity
    memberPresent
  have recordPresentAtOwner : s.batchHistory ownerBatch = some record := by
    simpa [sameBatch] using recordPresent
  have recordEq : record = ownerRecord :=
    Option.some.inj (recordPresentAtOwner.symm.trans ownerPresent)
  subst record
  rcases sourceCase with ⟨_, sourceUnknown⟩ | ⟨eventEq, _⟩
  · exact False.elim
      (latestOperatorResend_not_restartSource ownerRecord source
        ⟨prior, oldAttempt, result, ownerHistory⟩ sourceUnknown)
  · exact eventEq

/-- 通常 failed result 後の任意の有限 suffix に対象 input の dispatch はない。 -/
theorem batchInputReplayRun_failedNonOperator_no_dispatch
    {id : EventId} {s t : State} {trace : List (Event × List Observation)}
    {priorTrace : List (Event × List Observation)}
    (run : Run (BatchInputReplayStep id) s trace t)
    (prefixInvariant : BatchInputReplayPrefixInvariant id priorTrace s)
    (failedOwner : BatchInputFailedNonOperatorOwner id s) :
    ¬ Dispatched trace id := by
  induction run generalizing priorTrace with
  | nil _ =>
      simp [Dispatched, Observed]
  | @cons s middle t event obs rest first restRun inductionHypothesis =>
      intro dispatched
      rcases dispatched with ⟨attempt, entry, entryPresent, observed⟩
      rcases List.mem_cons.mp entryPresent with head | tail
      · subst entry
        exact batchInputReplayStep_failedNonOperator_no_dispatch first
          prefixInvariant.1 failedOwner attempt observed
      · have nextPrefix :=
          batchInputReplayPrefixInvariant_step first prefixInvariant
        have nextFailed := batchInputFailedNonOperatorOwner_step first failedOwner
        exact inductionHypothesis nextPrefix nextFailed
          ⟨attempt, entry, tail, observed⟩

/-- completed result 後の任意の有限 suffix に対象 input の dispatch はない。 -/
theorem batchInputReplayRun_completed_no_dispatch
    {id : EventId} {s t : State} {trace : List (Event × List Observation)}
    {priorTrace : List (Event × List Observation)}
    (run : Run (BatchInputReplayStep id) s trace t)
    (prefixInvariant : BatchInputReplayPrefixInvariant id priorTrace s)
    (completedOwner : BatchInputCompletedOwner id s) :
    ¬ Dispatched trace id := by
  induction run generalizing priorTrace with
  | nil _ =>
      simp [Dispatched, Observed]
  | @cons s middle t event obs rest first restRun inductionHypothesis =>
      intro dispatched
      rcases dispatched with ⟨attempt, entry, entryPresent, observed⟩
      rcases List.mem_cons.mp entryPresent with head | tail
      · subst entry
        exact batchInputReplayStep_completed_no_dispatch first
          prefixInvariant.1 completedOwner attempt observed
      · have nextPrefix :=
          batchInputReplayPrefixInvariant_step first prefixInvariant
        have nextCompleted := batchInputCompletedOwner_step first completedOwner
        exact inductionHypothesis nextPrefix nextCompleted
          ⟨attempt, entry, tail, observed⟩

/-- failed operator resend 後の任意 suffix では dispatch event がすべて operator resend。 -/
theorem batchInputReplayRun_failedOperatorResend_dispatch_only
    {id : EventId} {s t : State} {trace : List (Event × List Observation)}
    {priorTrace : List (Event × List Observation)}
    (run : Run (BatchInputReplayStep id) s trace t)
    (prefixInvariant : BatchInputReplayPrefixInvariant id priorTrace s)
    (resendOwner : BatchInputLatestOperatorResendOwner id s) :
    ExplicitOperatorResendDispatchOnly trace id := by
  induction run generalizing priorTrace with
  | nil _ =>
      intro entry entryPresent attempt observed
      simp at entryPresent
  | @cons s middle t event obs rest first restRun inductionHypothesis =>
      intro entry entryPresent attempt observed
      rcases List.mem_cons.mp entryPresent with head | tail
      · subst entry
        exact batchInputReplayStep_latestResend_dispatch_only first
          prefixInvariant.1 resendOwner attempt observed
      · have nextPrefix :=
          batchInputReplayPrefixInvariant_step first prefixInvariant
        have nextResend := batchInputLatestOperatorResendOwner_step first resendOwner
        exact inductionHypothesis nextPrefix nextResend entry tail attempt observed

/-- unknown result 後の有限 suffix では dispatch は既存の二つの例外だけ。 -/
theorem batchInputReplayRun_unknown_dispatch_only
    {id : EventId} {s t : State} {trace : List (Event × List Observation)}
    (run : Run (BatchInputReplayStep id) s trace t)
    (itemDispatched : s.items id = some ⟨.operatorInput, .dispatched⟩) :
    ExplicitUnknownReplayDispatchOnly trace id := by
  induction run with
  | nil _ =>
      intro entry entryPresent attempt observed
      simp at entryPresent
  | @cons s middle t event obs rest first restRun inductionHypothesis =>
      have middleDispatched :=
        batchInputReplayStep_preserves_dispatched first itemDispatched
      intro entry entryPresent attempt observed
      have inTrace := List.mem_cons.mp entryPresent
      rcases inTrace with same | inRest
      · subst entry
        exact batchInputReplayStep_dispatched_event first itemDispatched observed
      · exact inductionHypothesis middleDispatched entry inRest attempt observed

/-- unknown result から後の有限 input trace は既存 replay 例外だけを使う。 -/
theorem batchInputReplay_unknown_NoAutomaticInputReplay_clause
    {id : EventId} {s t u : State} {obs : List Observation}
    {suffix : List (Event × List Observation)} {attempt : AttemptId}
    (resultStep : BatchInputReplayStep id s (.sendResult attempt .unknown) obs t)
    (run : Run (BatchInputReplayStep id) t suffix u) :
    (∀ next, .dispatched id next ∉ obs) ∧
      ExplicitUnknownReplayDispatchOnly suffix id := by
  obtain ⟨_, obsEmpty, targetDispatched⟩ :=
    batchInputReplayStep_send_result_target_dispatched resultStep
  constructor
  · intro next observed
    rw [obsEmpty] at observed
    simp at observed
  · exact batchInputReplayRun_unknown_dispatch_only run targetDispatched

end Ensemble.Flow
