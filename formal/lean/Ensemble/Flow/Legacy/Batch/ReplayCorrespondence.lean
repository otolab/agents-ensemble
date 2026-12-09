import Ensemble.Flow.Legacy.Batch.ReplayCore

/-! # 旧 batch recovery の ReplayCorrespondence。unknown-only の旧 relation と旧射影の範囲に限り、新経路の保証ではない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- batch result は attempt の ID/origin 履歴を保ったまま input trace 対応を保存する。 -/
theorem batchInputAttemptTraceCorrespondence_result
    {id : EventId} {s : State} {trace : List (Event × List Observation)}
    (correspondence : BatchInputAttemptTraceCorrespondence id trace s)
    (batch : BatchId) (record : BatchRecord) (attempt : AttemptId)
    (result : SendResult) (recordPresent : s.batchHistory batch = some record)
    (recordIdentity : record.id = batch)
    {event : Event} {obs : List Observation}
    (projection :
      projectBatchInputEvent id s (.batchSendResult batch attempt result) [] =
        (event, obs)) :
    BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
      { s with batchHistory :=
        (setBatchRecord s.batchHistory batch
          (some (recordBatchResult record attempt result))) } := by
  rcases correspondence with ⟨forward, reverse⟩
  have obsEmpty : obs = [] := by
    by_cases memberPresent :
        (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members
    · have conditionTrue : record.id = batch ∧
          (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members :=
        ⟨recordIdentity, memberPresent⟩
      have projected :
          (Event.sendResult attempt result, []) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          ite_eq_left conditionTrue] using projection
      exact (congrArg Prod.snd projected).symm
    · have conditionFalse :
          ¬ (record.id = batch ∧
            (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members) :=
        fun condition => memberPresent condition.2
      have projected : (Event.tick 0, []) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          ite_eq_right conditionFalse] using projection
      exact (congrArg Prod.snd projected).symm
  constructor
  · intro other currentRecord currentPresent currentIdentity currentMember
      currentEntry currentEntryPresent
    by_cases sameBatch : other = batch
    · rw [sameBatch] at currentPresent currentIdentity
      simp [setBatchRecord] at currentPresent
      have currentRecordEq :
          currentRecord = recordBatchResult record attempt result :=
        currentPresent.symm
      rw [currentRecordEq] at currentMember currentEntryPresent
      have oldMember : (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members := by
        simpa [recordBatchResult] using currentMember
      obtain ⟨oldEntry, oldEntryPresent, sameAttempt, sameOrigin⟩ :=
        recordBatchResult_attempt_preimage record attempt result currentEntry
          currentEntryPresent
      obtain ⟨traceEntry, traceEntryPresent, oldMatch⟩ :=
        forward batch record recordPresent recordIdentity oldMember
          oldEntry oldEntryPresent
      refine ⟨traceEntry, List.mem_cons_of_mem _ traceEntryPresent, ?_⟩
      simpa [BatchInputTraceAttemptMatches, sameAttempt, sameOrigin] using oldMatch
    · have oldPresent : s.batchHistory other = some currentRecord := by
        simpa [setBatchRecord, sameBatch] using currentPresent
      obtain ⟨traceEntry, traceEntryPresent, oldMatch⟩ :=
        forward other currentRecord oldPresent currentIdentity currentMember
          currentEntry currentEntryPresent
      exact ⟨traceEntry, List.mem_cons_of_mem _ traceEntryPresent, oldMatch⟩
  · intro traceEntry traceEntryPresent observedAttempt observed
    rcases List.mem_cons.mp traceEntryPresent with head | tail
    · subst traceEntry
      rw [obsEmpty] at observed
      simp at observed
    · obtain ⟨oldBatch, oldRecord, oldEntry, oldPresent, oldIdentity,
        oldMember, oldEntryPresent, oldAttempt, oldMatch⟩ :=
        reverse traceEntry tail observedAttempt observed
      by_cases sameBatch : oldBatch = batch
      · rw [sameBatch] at oldPresent oldIdentity
        have oldRecordEq : oldRecord = record :=
          Option.some.inj (oldPresent.symm.trans recordPresent)
        subst oldRecord
        let newEntry : BatchAttempt :=
          updateBatchAttemptResult oldEntry attempt result
        have newEntryPresent :
            newEntry ∈ (recordBatchResult record attempt result).attempts :=
          recordBatchResult_attempt_image record attempt result oldEntry oldEntryPresent
        refine ⟨batch, recordBatchResult record attempt result, newEntry, ?_,
          ?_, ?_, newEntryPresent, ?_, ?_⟩
        · simp [setBatchRecord]
        · simpa [recordBatchResult] using recordIdentity
        · simpa [recordBatchResult] using oldMember
        · have newAttempt : newEntry.attempt = observedAttempt := by
            simpa [newEntry, updateBatchAttemptResult_preserves_id] using oldAttempt
          exact newAttempt
        · simpa [BatchInputTraceAttemptMatches, newEntry,
            updateBatchAttemptResult_preserves_origin] using oldMatch
      · have currentPresent : s.batchHistory oldBatch = some oldRecord := by
          simpa [setBatchRecord, sameBatch] using oldPresent
        refine ⟨oldBatch, oldRecord, oldEntry, ?_, oldIdentity, oldMember,
          oldEntryPresent, oldAttempt, oldMatch⟩
        simpa [setBatchRecord, sameBatch] using currentPresent

/-- recovery / resend attempt の追記は既存対応を保ち、新 entry を先頭 event に結ぶ。 -/
theorem batchInputAttemptTraceCorrespondence_append_record
    {id : EventId} {s : State} {trace : List (Event × List Observation)}
    (correspondence : BatchInputAttemptTraceCorrespondence id trace s)
    (batch : BatchId) (record newRecord : BatchRecord) (newEntry : BatchAttempt)
    (recordPresent : s.batchHistory batch = some record)
    (recordIdentity : record.id = batch) (newIdentity : newRecord.id = batch)
    (inputMember : Prop)
    (inputMemberExact : inputMember ↔
      (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members)
    (sameMembers : newRecord.members = record.members)
    (attemptsAppend : newRecord.attempts = record.attempts ++ [newEntry])
    {event : Event} {obs : List Observation}
    (headMatches : (inputMember) →
      BatchInputTraceAttemptMatches id (event, obs)
        newEntry.attempt newEntry.origin)
    (headSound : ∀ observedAttempt, .dispatched id observedAttempt ∈ obs →
      observedAttempt = newEntry.attempt ∧
        inputMember ∧
        BatchInputTraceAttemptMatches id (event, obs)
          newEntry.attempt newEntry.origin) :
    BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
      { s with batchHistory := setBatchRecord s.batchHistory batch (some newRecord) } := by
  rcases correspondence with ⟨forward, reverse⟩
  constructor
  · intro other currentRecord currentPresent currentIdentity currentMember
      currentEntry currentEntryPresent
    by_cases sameBatch : other = batch
    · rw [sameBatch] at currentPresent
      simp [setBatchRecord] at currentPresent
      have currentEq : currentRecord = newRecord := currentPresent.symm
      rw [currentEq] at currentMember
      rw [currentEq, attemptsAppend] at currentEntryPresent
      have oldMember : (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members := by
        rw [← sameMembers]
        exact currentMember
      rcases List.mem_append.mp currentEntryPresent with oldEntry | newAttempt
      · obtain ⟨traceEntry, traceEntryPresent, oldMatch⟩ :=
          forward batch record recordPresent recordIdentity oldMember
            currentEntry oldEntry
        exact ⟨traceEntry, List.mem_cons_of_mem _ traceEntryPresent, oldMatch⟩
      · have entryEq : currentEntry = newEntry :=
          List.mem_singleton.mp newAttempt
        rw [entryEq]
        exact ⟨(event, obs), List.mem_cons_self,
          headMatches (inputMemberExact.mpr oldMember)⟩
    · have oldPresent : s.batchHistory other = some currentRecord := by
        simpa [setBatchRecord, sameBatch] using currentPresent
      obtain ⟨traceEntry, traceEntryPresent, oldMatch⟩ :=
        forward other currentRecord oldPresent currentIdentity currentMember
          currentEntry currentEntryPresent
      exact ⟨traceEntry, List.mem_cons_of_mem _ traceEntryPresent, oldMatch⟩
  · intro traceEntry traceEntryPresent observedAttempt observed
    rcases List.mem_cons.mp traceEntryPresent with head | tail
    · subst traceEntry
      obtain ⟨attemptEq, inputMemberProof, observedMatch⟩ :=
        headSound observedAttempt observed
      have memberPresent := inputMemberExact.mp inputMemberProof
      have observedMatch' :
          BatchInputTraceAttemptMatches id (event, obs)
            observedAttempt newEntry.origin := by
        rw [attemptEq]
        exact observedMatch
      refine ⟨batch, newRecord, newEntry, ?_, newIdentity, ?_, ?_,
        attemptEq.symm, observedMatch'⟩
      · simp [setBatchRecord]
      · rw [sameMembers]
        exact memberPresent
      · rw [attemptsAppend]
        exact List.mem_append.mpr (Or.inr (by simp))
    · obtain ⟨oldBatch, oldRecord, oldEntry, oldPresent, oldIdentity,
        oldMember, oldEntryPresent, oldAttempt, oldMatch⟩ :=
        reverse traceEntry tail observedAttempt observed
      by_cases sameBatch : oldBatch = batch
      · rw [sameBatch] at oldPresent
        have oldRecordEq : oldRecord = record :=
          Option.some.inj (oldPresent.symm.trans recordPresent)
        subst oldRecord
        refine ⟨batch, newRecord, oldEntry, ?_, newIdentity, ?_, ?_,
          oldAttempt, oldMatch⟩
        · simp [setBatchRecord]
        · rw [sameMembers]
          exact oldMember
        · rw [attemptsAppend]
          exact List.mem_append.mpr (Or.inl oldEntryPresent)
      · have currentPresent : s.batchHistory oldBatch = some oldRecord := by
          exact oldPresent
        have newPresent :
            ({ s with batchHistory :=
              setBatchRecord s.batchHistory batch (some newRecord) }).batchHistory
              oldBatch = some oldRecord := by
          simpa [setBatchRecord, sameBatch] using currentPresent
        exact ⟨oldBatch, oldRecord, oldEntry, newPresent, oldIdentity,
          oldMember, oldEntryPresent, oldAttempt, oldMatch⟩

/-- restart recovery の dispatch は同じ input ID と新しい recovery origin に対応する。 -/
theorem batchInputAttemptTraceCorrespondence_recoveryStart
    {id : EventId} {s : State} {trace : List (Event × List Observation)}
    (correspondence : BatchInputAttemptTraceCorrespondence id trace s)
    (batch : BatchId) (record : BatchRecord) (source attempt : AttemptId)
    (envelope : BatchRecoveryEnvelope)
    (recordPresent : s.batchHistory batch = some record)
    (recordIdentity : record.id = batch)
    {event : Event} {obs batchObs : List Observation}
    (projection :
      projectBatchInputEvent id s
        (.batchRecoverySendStarted batch source attempt envelope) batchObs =
          (event, obs)) :
    BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
      (batchRecoverySendStartedState s batch record attempt) := by
  let newEntry : BatchAttempt :=
    ⟨attempt, .processRestartRecovery, none⟩
  let newRecord : BatchRecord :=
    { record with attempts := record.attempts ++ [newEntry] }
  have newIdentity : newRecord.id = batch := by
    simp [newRecord, recordIdentity]
  have sameMembers : newRecord.members = record.members := rfl
  have attemptsAppend :
      newRecord.attempts = record.attempts ++ [newEntry] := rfl
  apply batchInputAttemptTraceCorrespondence_append_record
    correspondence batch record newRecord newEntry recordPresent
      recordIdentity newIdentity (⟨id, .operatorInput⟩ ∈ record.members)
      Iff.rfl sameMembers attemptsAppend
  · intro memberPresent
    have conditionTrue : record.id = batch ∧
        (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members :=
      ⟨recordIdentity, memberPresent⟩
    have projected :
        (Event.restartRecoveryDispatch id attempt,
          [Observation.dispatched id attempt]) = (event, obs) := by
      simpa [projectBatchInputEvent, recordPresent,
        ite_eq_left conditionTrue] using projection
    refine ⟨?_, ?_⟩
    · have obsEq : obs = [Observation.dispatched id attempt] := by
        have h := congrArg Prod.snd projected
        change [Observation.dispatched id attempt] = obs at h
        exact h.symm
      simp [newEntry, obsEq]
    · have eventEq : event = .restartRecoveryDispatch id attempt := by
        have h := congrArg Prod.fst projected
        change .restartRecoveryDispatch id attempt = event at h
        exact h.symm
      simpa [newEntry] using eventEq
  · intro observedAttempt observed
    by_cases memberPresent :
        (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members
    · have conditionTrue : record.id = batch ∧
          (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members :=
        ⟨recordIdentity, memberPresent⟩
      have projected :
          (Event.restartRecoveryDispatch id attempt,
            [Observation.dispatched id attempt]) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          ite_eq_left conditionTrue] using projection
      have obsEq : obs = [Observation.dispatched id attempt] := by
        have h := congrArg Prod.snd projected
        change [Observation.dispatched id attempt] = obs at h
        exact h.symm
      rw [obsEq] at observed
      have attemptEq : observedAttempt = attempt := by
        have observationEq := List.mem_singleton.mp observed
        injection observationEq
      have eventEq : event = .restartRecoveryDispatch id attempt := by
        have h := congrArg Prod.fst projected
        change .restartRecoveryDispatch id attempt = event at h
        exact h.symm
      have matchProof :
          BatchInputTraceAttemptMatches id (event, obs) attempt
            .processRestartRecovery := by
        exact ⟨by simp [obsEq], eventEq⟩
      exact ⟨attemptEq, memberPresent, matchProof⟩
    · have conditionFalse :
          ¬ (record.id = batch ∧
            (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members) :=
        fun condition => memberPresent condition.2
      have projected : (Event.tick 0, []) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          ite_eq_right conditionFalse] using projection
      have obsEq : obs = [] := by
        have h := congrArg Prod.snd projected
        change [] = obs at h
        exact h.symm
      rw [obsEq] at observed
      simp at observed

/-- operator resend は同じ input ID と明示 resend origin に対応する。 -/
theorem batchInputAttemptTraceCorrespondence_operatorResendStart
    {id : EventId} {s : State} {trace : List (Event × List Observation)}
    (correspondence : BatchInputAttemptTraceCorrespondence id trace s)
    (batch : BatchId) (record : BatchRecord) (source attempt : AttemptId)
    (recordPresent : s.batchHistory batch = some record)
    (recordIdentity : record.id = batch)
    {event : Event} {obs batchObs : List Observation}
    (projection :
      projectBatchInputEvent id s
        (.batchOperatorResendStarted batch source attempt) batchObs =
          (event, obs)) :
    BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
      (batchOperatorResendStartedState s batch record attempt) := by
  let newEntry : BatchAttempt :=
    ⟨attempt, .operatorResend, none⟩
  let newRecord : BatchRecord :=
    { record with attempts := record.attempts ++ [newEntry] }
  have newIdentity : newRecord.id = batch := by
    simp [newRecord, recordIdentity]
  have sameMembers : newRecord.members = record.members := rfl
  have attemptsAppend :
      newRecord.attempts = record.attempts ++ [newEntry] := rfl
  apply batchInputAttemptTraceCorrespondence_append_record
    correspondence batch record newRecord newEntry recordPresent
      recordIdentity newIdentity (⟨id, .operatorInput⟩ ∈ record.members)
      Iff.rfl sameMembers attemptsAppend
  · intro memberPresent
    have conditionTrue : record.id = batch ∧
        (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members :=
      ⟨recordIdentity, memberPresent⟩
    have projected :
        (Event.operatorResend id attempt,
          [Observation.dispatched id attempt]) = (event, obs) := by
      simpa [projectBatchInputEvent, recordPresent,
        ite_eq_left conditionTrue] using projection
    refine ⟨?_, ?_⟩
    · have obsEq : obs = [Observation.dispatched id attempt] := by
        have h := congrArg Prod.snd projected
        change [Observation.dispatched id attempt] = obs at h
        exact h.symm
      simp [newEntry, obsEq]
    · have eventEq : event = .operatorResend id attempt := by
        have h := congrArg Prod.fst projected
        change .operatorResend id attempt = event at h
        exact h.symm
      simpa [newEntry] using eventEq
  · intro observedAttempt observed
    by_cases memberPresent :
        (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members
    · have conditionTrue : record.id = batch ∧
          (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members :=
        ⟨recordIdentity, memberPresent⟩
      have projected :
          (Event.operatorResend id attempt,
            [Observation.dispatched id attempt]) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          ite_eq_left conditionTrue] using projection
      have obsEq : obs = [Observation.dispatched id attempt] := by
        have h := congrArg Prod.snd projected
        change [Observation.dispatched id attempt] = obs at h
        exact h.symm
      rw [obsEq] at observed
      have attemptEq : observedAttempt = attempt := by
        have observationEq := List.mem_singleton.mp observed
        injection observationEq
      have eventEq : event = .operatorResend id attempt := by
        have h := congrArg Prod.fst projected
        change .operatorResend id attempt = event at h
        exact h.symm
      have matchProof :
          BatchInputTraceAttemptMatches id (event, obs) attempt
            .operatorResend := by
        exact ⟨by simp [obsEq], eventEq⟩
      exact ⟨attemptEq, memberPresent, matchProof⟩
    · have conditionFalse :
          ¬ (record.id = batch ∧
            (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members) :=
        fun condition => memberPresent condition.2
      have projected : (Event.tick 0, []) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          ite_eq_right conditionFalse] using projection
      have obsEq : obs = [] := by
        have h := congrArg Prod.snd projected
        change [] = obs at h
        exact h.symm
      rw [obsEq] at observed
      simp at observed

/-- 各 input replay 遷移が owner・attempt・trace の prefix invariant を保存する。 -/
theorem batchInputReplayPrefixInvariant_step
    {id : EventId} {s t : State} {trace : List (Event × List Observation)}
    {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (invariant : BatchInputReplayPrefixInvariant id trace s) :
    BatchInputReplayPrefixInvariant id ((event, obs) :: trace) t := by
  rcases invariant with ⟨owners, historyUnique, correspondence⟩
  rcases step with accepted | ⟨batchEvent, batchObs, batchStep, projection⟩
  · rcases accepted with ⟨eventEq, obsEq, itemAbsent, stateEq⟩
    subst event
    subst obs
    subst t
    have acceptedStep : BatchInputReplayStep id s
        (.operation (.input id)) [.accepted id .operatorInput]
        (acceptBatchMemberState s id .operatorInput) := by
      exact Or.inl ⟨rfl, rfl, itemAbsent, rfl⟩
    refine ⟨batchInputOwnerInvariant_step acceptedStep owners,
      historyUnique, ?_⟩
    rcases correspondence with ⟨forward, reverse⟩
    constructor
    · intro batch record present identity member entry entryPresent
      have oldPresent : s.batchHistory batch = some record := by
        simpa [acceptBatchMemberState] using present
      obtain ⟨traceEntry, tracePresent, matchProof⟩ :=
        forward batch record oldPresent identity member entry entryPresent
      exact ⟨traceEntry, List.mem_cons_of_mem _ tracePresent, matchProof⟩
    · intro traceEntry tracePresent attempt observed
      rcases List.mem_cons.mp tracePresent with head | tail
      · subst traceEntry
        simp at observed
      · obtain ⟨batch, record, entry, present, identity, member,
          entryPresent, attemptEq, matchProof⟩ :=
          reverse traceEntry tail attempt observed
        exact ⟨batch, record, entry, by simpa [acceptBatchMemberState] using present,
          identity, member, entryPresent, attemptEq, matchProof⟩
  · have replayStep : BatchInputReplayStep id s event obs t :=
      Or.inr ⟨batchEvent, batchObs, batchStep, projection⟩
    have owners' := batchInputOwnerInvariant_step replayStep owners
    have historyUnique' :=
      batch_recovery_preserves_attempt_history_unique batchStep historyUnique
    cases batchStep with
    | @batchSendStarted s batch members attempt batchObs
        historyUnique batchUnused membersValid attemptFresh
        attemptFreshInFlowState membersPending coverage =>
        have correspondence' :=
          batchInputAttemptTraceCorrespondence_initialSend correspondence owners
            batch members attempt batchObs batchUnused membersPending coverage
            projection
        refine ⟨owners', historyUnique', ?_⟩
        change BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
          (batchSendStartedState s batch members attempt)
        exact correspondence'
    | @batchSendResult s batch record attempt result
        historyUnique recordPresent recordIdentity recordUnique latest
        membersLastAttempt membersDispatched notCompleted =>
        have correspondence' :=
          batchInputAttemptTraceCorrespondence_result correspondence batch
            record attempt result recordPresent recordIdentity projection
        refine ⟨owners', historyUnique', ?_⟩
        change BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
          (batchSendResultState s batch record attempt result)
        exact correspondence'
    | @batchRecoverySendStarted s batch record source attempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        have correspondence' :=
          batchInputAttemptTraceCorrespondence_recoveryStart correspondence
            batch record source attempt envelope recordPresent recordIdentity
            projection
        refine ⟨owners', historyUnique', ?_⟩
        change BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
          (batchRecoverySendStartedState s batch record attempt)
        exact correspondence'
    | @batchOperatorResendStarted s batch record source attempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        have correspondence' :=
          batchInputAttemptTraceCorrespondence_operatorResendStart correspondence
            batch record source attempt recordPresent recordIdentity projection
        refine ⟨owners', historyUnique', ?_⟩
        change BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
          (batchOperatorResendStartedState s batch record attempt)
        exact correspondence'

/-- run に遷移を一段ずつ加えると、invariant trace は run trace の逆順で伸びる。 -/
theorem batchInputReplayRun_preserves_prefixInvariant
    {id : EventId} {s t : State}
    {trace priorTrace : List (Event × List Observation)}
    (run : Run (BatchInputReplayStep id) s trace t)
    (invariant : BatchInputReplayPrefixInvariant id priorTrace s) :
    BatchInputReplayPrefixInvariant id (trace.reverse ++ priorTrace) t := by
  induction run generalizing priorTrace with
  | nil s =>
      simpa using invariant
  | @cons s middle t event obs rest first restRun inductionHypothesis =>
      have afterFirst :=
        batchInputReplayPrefixInvariant_step first invariant
      simpa [List.reverse_cons, List.append_assoc] using
        (inductionHypothesis afterFirst)

/-- BatchReplayInitial からの run は各 prefix で双方向対応と owner 一意性を保つ。 -/
theorem batchInputReplayRun_prefixInvariant_initial
    {id : EventId} {s t : State} {trace : List (Event × List Observation)}
    (initial : BatchReplayInitial id s)
    (run : Run (BatchInputReplayStep id) s trace t) :
    BatchInputReplayPrefixInvariant id trace.reverse t := by
  simpa using batchInputReplayRun_preserves_prefixInvariant run
    (batchInputReplayPrefixInvariant_initial initial)

/-- unique な attempt ID は `LastStarted` が指す末尾 entry と同一である。 -/
theorem batchAttemptEntry_eq_lastStarted
    (record : BatchRecord) (attempt : AttemptId) (origin : BatchAttemptOrigin)
    (prior : List BatchAttempt)
    (unique : BatchAttemptIdsUnique record)
    (latestHistory : record.attempts = prior ++
      [{ attempt := attempt, origin := origin, result := none }])
    (entry : BatchAttempt) (entryPresent : entry ∈ record.attempts)
    (entryAttempt : entry.attempt = attempt) :
    entry = ⟨attempt, origin, none⟩ := by
  have idsUnique : (record.attempts.map (·.attempt)).Nodup := unique
  rw [latestHistory] at idsUnique
  simp only [List.map_append, List.map_cons, List.map_nil] at idsUnique
  have attemptNotInPrior : attempt ∉ prior.map (·.attempt) := by
    intro attemptInPrior
    have disjoint := (List.nodup_append.mp idsUnique).2.2
      attempt attemptInPrior attempt (by simp)
    exact disjoint rfl
  have entryNotInPrior : entry ∉ prior := by
    intro entryInPrior
    apply attemptNotInPrior
    exact List.mem_map.mpr ⟨entry, entryInPrior, entryAttempt⟩
  rw [latestHistory] at entryPresent
  rcases List.mem_append.mp entryPresent with entryInPrior | entryLast
  · exact False.elim (entryNotInPrior entryInPrior)
  · have entryEq := List.mem_singleton.mp entryLast
    simpa using entryEq

/-- operator resend の trace 記録は、その時点の最新 attempt origin と同値。 -/
theorem batchInputReplayPrefix_resendRecorded_iff_latestResend
    {id : EventId} {before : List (Event × List Observation)} {s : State}
    (invariant : BatchInputReplayPrefixInvariant id before.reverse s)
    (batch : BatchId) (record : BatchRecord) (attempt : AttemptId)
    (recordPresent : s.batchHistory batch = some record)
    (recordIdentity : record.id = batch)
    (memberPresent : (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members)
    (latest : LastStartedBatchAttempt record attempt) :
    OperatorResendDispatchRecorded before id attempt ↔
      ∃ prior, record.attempts = prior ++
        [{ attempt := attempt, origin := .operatorResend, result := none }] := by
  rcases invariant with ⟨owners, historyUnique, correspondence⟩
  rcases correspondence with ⟨forward, reverse⟩
  rcases latest with ⟨prior, latestOrigin, latestHistory⟩
  constructor
  · rintro ⟨traceEntry, tracePresent, eventEq, observed⟩
    have tracePresentReverse : traceEntry ∈ before.reverse := by
      simpa using tracePresent
    obtain ⟨otherBatch, otherRecord, entry, otherPresent, otherIdentity,
      otherMember, entryPresent, entryAttempt, matchProof⟩ :=
      reverse traceEntry tracePresentReverse attempt observed
    have sameBatch := owners.2 batch record otherBatch otherRecord
      recordPresent recordIdentity memberPresent otherPresent otherIdentity
      otherMember
    have batchEq : otherBatch = batch := sameBatch.symm
    have otherPresentAtBatch : s.batchHistory batch = some otherRecord := by
      simpa [batchEq] using otherPresent
    have recordEq : otherRecord = record :=
      Option.some.inj (otherPresentAtBatch.symm.trans recordPresent)
    subst otherRecord
    rcases matchProof with ⟨_, eventMatch⟩
    have entryOrigin : entry.origin = .operatorResend := by
      cases originCase : entry.origin with
      | initialSend =>
          simp [originCase, eventEq] at eventMatch
      | processRestartRecovery =>
          simp [originCase, eventEq] at eventMatch
      | operatorResend => rfl
    have entryEq := batchAttemptEntry_eq_lastStarted record attempt
      latestOrigin prior (historyUnique batch record recordPresent)
      latestHistory entry entryPresent entryAttempt
    have latestOriginEq : latestOrigin = .operatorResend := by
      have originEq := congrArg BatchAttempt.origin entryEq
      rw [entryOrigin] at originEq
      simpa using originEq.symm
    exact ⟨prior, by rw [latestHistory, latestOriginEq]⟩
  · rintro ⟨prior, history⟩
    have resendEntry :
        { attempt := attempt, origin := BatchAttemptOrigin.operatorResend,
          result := none } ∈ record.attempts := by
      rw [history]
      simp
    obtain ⟨traceEntry, tracePresent, matchProof⟩ :=
      forward batch record recordPresent recordIdentity memberPresent
        ⟨attempt, .operatorResend, none⟩ resendEntry
    have tracePresentBefore : traceEntry ∈ before := by
      simpa using tracePresent
    exact ⟨traceEntry, tracePresentBefore, matchProof.2, matchProof.1⟩

end Ensemble.Flow
