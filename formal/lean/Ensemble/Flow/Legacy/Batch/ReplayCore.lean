import Ensemble.Flow.Legacy.Batch.Step

/-! # 旧 batch recovery の ReplayCore。unknown-only の旧 relation と旧射影の範囲に限り、新経路の保証ではない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- 一回の batch transition を一つの operator input ID の既存 Flow event に射影する。 -/
def projectBatchInputEvent (id : EventId) (s : State) (event : Event)
    (obs : List Observation) : Event × List Observation :=
  match event with
  | .operation (.input inputId) =>
      if inputId = id then (event, obs) else (.tick 0, [])
  | .arrival _kind inputId =>
      if inputId = id then (event, obs) else (.tick 0, [])
  | .batchSendStarted _ members _ =>
      if members.contains ⟨id, .operatorInput⟩ then
        (.schedule id, obs.filter fun observation =>
          match observation with
          | .dispatched observedId _ => observedId = id
          | _ => False)
      else (.tick 0, [])
  | .batchSendResult batch attempt result =>
      match s.batchHistory batch with
      | some record =>
          if record.id == batch && record.members.contains ⟨id, .operatorInput⟩ then
            (.sendResult attempt result, [])
          else (.tick 0, [])
      | none => (.tick 0, [])
  | .batchRecoverySendStarted batch _ attempt _ =>
      match s.batchHistory batch with
      | some record =>
          if record.id == batch && record.members.contains ⟨id, .operatorInput⟩ then
            (.restartRecoveryDispatch id attempt, [.dispatched id attempt])
          else (.tick 0, [])
      | none => (.tick 0, [])
  | .batchOperatorResendStarted batch _ attempt =>
      match s.batchHistory batch with
      | some record =>
          if record.id == batch && record.members.contains ⟨id, .operatorInput⟩ then
            (.operatorResend id attempt, [.dispatched id attempt])
          else (.tick 0, [])
      | none => (.tick 0, [])
  | _ => (.tick 0, [])

/-- trace 射影の起点。batch/input 履歴を持たない抽象初期状態。 -/
def BatchReplayInitial (id : EventId) (s : State) : Prop :=
  (∀ batch, s.batchHistory batch = none) ∧
  s.items id = none ∧
  (∀ id, s.lastAttempt id = none) ∧
  (∀ attempt, ¬ s.completed attempt)

/-- batch transition の全 observation を operator input 専用 Flow trace へ射影する。 -/
def BatchInputReplayStep (id : EventId) : Transition :=
  fun s event obs t =>
    (event = .operation (.input id) ∧
      obs = [.accepted id .operatorInput] ∧ s.items id = none ∧
      t = acceptBatchMemberState s id .operatorInput) ∨
    ∃ batchEvent batchObs, BatchRecoveryStep s batchEvent batchObs t ∧
      projectBatchInputEvent id s batchEvent batchObs = (event, obs)

/-- Input 射影上の dispatch event が表す attempt origin。 -/
def BatchInputTraceAttemptMatches (id : EventId) (entry : Event × List Observation)
    (attempt : AttemptId) (origin : BatchAttemptOrigin) : Prop :=
  .dispatched id attempt ∈ entry.2 ∧
    match origin with
    | .initialSend => entry.1 = .schedule id
    | .processRestartRecovery => entry.1 = .restartRecoveryDispatch id attempt
    | .operatorResend => entry.1 = .operatorResend id attempt

/-- 対象 input の attempt ledger と、その attempt を導入した trace entry の対応。 -/
def BatchInputAttemptTraceCorrespondence
    (id : EventId) (trace : List (Event × List Observation))
    (s : State) : Prop :=
  (∀ batch record, s.batchHistory batch = some record →
      record.id = batch → (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members →
      ∀ entry, entry ∈ record.attempts →
        ∃ traceEntry, traceEntry ∈ trace ∧
          BatchInputTraceAttemptMatches id traceEntry entry.attempt entry.origin) ∧
  (∀ traceEntry, traceEntry ∈ trace → ∀ attempt,
      .dispatched id attempt ∈ traceEntry.2 →
        ∃ batch record entry, s.batchHistory batch = some record ∧
          record.id = batch ∧
          (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members ∧
          entry ∈ record.attempts ∧ entry.attempt = attempt ∧
          BatchInputTraceAttemptMatches id traceEntry attempt entry.origin)

/-- 到達可能な input replay prefix では対象 input の batch owner は一つで、
owner が存在すれば input は dispatch 済みである。 -/
def BatchInputOwnerInvariant (id : EventId) (s : State) : Prop :=
  (∀ batch record, s.batchHistory batch = some record →
      record.id = batch → (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members →
      s.items id = some ⟨.operatorInput, .dispatched⟩) ∧
  (∀ batch₁ record₁ batch₂ record₂,
      s.batchHistory batch₁ = some record₁ → record₁.id = batch₁ →
      (⟨id, .operatorInput⟩ : BatchMember) ∈ record₁.members →
      s.batchHistory batch₂ = some record₂ → record₂.id = batch₂ →
      (⟨id, .operatorInput⟩ : BatchMember) ∈ record₂.members →
      batch₁ = batch₂)

/-- 通常 failed 直後の対象 input owner record。 -/
def BatchInputFailedNonOperatorOwner (id : EventId) (s : State) : Prop :=
  ∃ batch record attempt, s.batchHistory batch = some record ∧
    record.id = batch ∧
    (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members ∧
    LastFailedNonOperatorResendBatchAttempt record attempt

/-- completed result 直後の対象 input owner record。 -/
def BatchInputCompletedOwner (id : EventId) (s : State) : Prop :=
  ∃ batch record attempt, s.batchHistory batch = some record ∧
    record.id = batch ∧
    (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members ∧
    LastCompletedBatchAttempt record attempt

/-- 最新 attempt が operator resend として記録された対象 input owner。 -/
def BatchInputLatestOperatorResendOwner (id : EventId) (s : State) : Prop :=
  ∃ batch record prior attempt result, s.batchHistory batch = some record ∧
    record.id = batch ∧
    (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members ∧
    record.attempts = prior ++
      [{ attempt := attempt, origin := .operatorResend, result := result }]

/-- prefix invariant: owner, attempt ID 一意性、ledger と input trace の対応をまとめる。 -/
def BatchInputReplayPrefixInvariant
    (id : EventId) (trace : List (Event × List Observation)) (s : State) : Prop :=
  BatchInputOwnerInvariant id s ∧
    BatchAttemptHistoryIdsUnique s.batchHistory ∧
    BatchInputAttemptTraceCorrespondence id trace s

/-- owner invariant は既存 record の membership を保つ履歴更新で保存される。 -/
theorem batchInputOwnerInvariant_replace_record
    (id batch : EventId) (s : State) (oldRecord newRecord : BatchRecord)
    (oldPresent : s.batchHistory batch = some oldRecord)
    (oldIdentity : oldRecord.id = batch)
    (sameMembers : newRecord.members = oldRecord.members)
    (invariant : BatchInputOwnerInvariant id s) :
    BatchInputOwnerInvariant id
      { s with batchHistory := setBatchRecord s.batchHistory batch (some newRecord) } := by
  rcases invariant with ⟨ownerDispatched, ownerUnique⟩
  constructor
  · intro other record recordPresent recordIdentity memberPresent
    by_cases sameBatch : other = batch
    · rw [sameBatch] at recordPresent recordIdentity
      simp [setBatchRecord] at recordPresent
      have recordEq : record = newRecord := recordPresent.symm
      rw [recordEq] at memberPresent
      rw [sameMembers] at memberPresent
      exact ownerDispatched batch oldRecord oldPresent oldIdentity memberPresent
    · have oldLookup : s.batchHistory other = some record := by
        simpa [setBatchRecord, sameBatch] using recordPresent
      exact ownerDispatched other record oldLookup recordIdentity memberPresent
  · intro batch₁ record₁ batch₂ record₂ firstPresent firstIdentity firstMember
      secondPresent secondIdentity secondMember
    by_cases firstSame : batch₁ = batch
    · rw [firstSame] at firstPresent firstIdentity
      simp [setBatchRecord] at firstPresent
      have firstEq : record₁ = newRecord := firstPresent.symm
      rw [firstEq] at firstMember
      by_cases secondSame : batch₂ = batch
      · exact firstSame.trans secondSame.symm
      · have secondOld : s.batchHistory batch₂ = some record₂ := by
          simpa [setBatchRecord, secondSame] using secondPresent
        have firstMemberOnOld : (⟨id, .operatorInput⟩ : BatchMember) ∈ oldRecord.members := by
          rw [sameMembers] at firstMember
          exact firstMember
        have same := ownerUnique batch oldRecord batch₂ record₂ oldPresent
          oldIdentity firstMemberOnOld secondOld secondIdentity secondMember
        exact firstSame.trans same
    · have firstOld : s.batchHistory batch₁ = some record₁ := by
        simpa [setBatchRecord, firstSame] using firstPresent
      by_cases secondSame : batch₂ = batch
      · rw [secondSame] at secondPresent secondIdentity
        simp [setBatchRecord] at secondPresent
        have secondEq : record₂ = newRecord := secondPresent.symm
        rw [secondEq] at secondMember
        have oldMember : (⟨id, .operatorInput⟩ : BatchMember) ∈ oldRecord.members := by
          rw [sameMembers] at secondMember
          exact secondMember
        have same := ownerUnique batch₁ record₁ batch oldRecord firstOld
          firstIdentity firstMember oldPresent oldIdentity oldMember
        exact same.trans secondSame.symm
      · have secondOld : s.batchHistory batch₂ = some record₂ := by
          simpa [setBatchRecord, secondSame] using secondPresent
        exact ownerUnique batch₁ record₁ batch₂ record₂ firstOld firstIdentity
          firstMember secondOld secondIdentity secondMember

/-- dispatched 済み operator input の再 dispatch は recovery / operator resend に限る。 -/
theorem batchInputReplayStep_dispatched_event
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (itemDispatched : s.items id = some ⟨.operatorInput, .dispatched⟩)
    {attempt : AttemptId} (observed : .dispatched id attempt ∈ obs) :
    event = .restartRecoveryDispatch id attempt ∨
      event = .operatorResend id attempt := by
  rcases step with ⟨eventEq, obsEq, itemAbsent, _⟩ |
    ⟨batchEvent, batchObs, batchStep, projectionEq⟩
  · simp [obsEq] at observed
  · cases batchStep with
    | @batchSendStarted s batch members nextAttempt batchObs historyUnique batchUnused
        membersValid attemptFresh attemptFreshInFlowState membersPending coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ members
        · have memberInList := memberPresent
          have pending := membersPending ⟨id, .operatorInput⟩ memberInList
          rw [itemDispatched] at pending
          simp at pending
        · have projectedEq :
              (Event.tick 0, []) = (event, obs) := by
            simpa [projectBatchInputEvent, ite_eq_right memberPresent] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed
    | @batchSendResult s batch record nextAttempt result historyUnique
        recordPresent recordIdentity recordUnique latest notCompleted =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have projectedEq :
              (Event.sendResult nextAttempt result, []) = (event, obs) := by
            have conditionTrue : record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
              ⟨recordIdentity, memberPresent⟩
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_left conditionTrue] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed
        · have projectedEq : (Event.tick 0, []) = (event, obs) := by
            have conditionFalse :
                ¬ (record.id = batch ∧
                  (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
              fun condition => memberPresent condition.2
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_right conditionFalse] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed
    | @batchRecoverySendStarted s batch record source nextAttempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have projectedEq :
              (Event.restartRecoveryDispatch id nextAttempt,
                [Observation.dispatched id nextAttempt]) = (event, obs) := by
            have conditionTrue : record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
              ⟨recordIdentity, memberPresent⟩
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_left conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          change Event.restartRecoveryDispatch id nextAttempt = event at eventEq
          have obsEq := congrArg Prod.snd projectedEq
          change [Observation.dispatched id nextAttempt] = obs at obsEq
          have projectedObservation :
              Observation.dispatched id attempt ∈
                [Observation.dispatched id nextAttempt] := by
            rw [obsEq]
            exact observed
          have attemptEq : attempt = nextAttempt := by
            simpa using (List.mem_singleton.mp projectedObservation)
          subst attempt
          exact Or.inl eventEq.symm
        · have projectedEq : (Event.tick 0, []) = (event, obs) := by
            have conditionFalse :
                ¬ (record.id = batch ∧
                  (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
              fun condition => memberPresent condition.2
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_right conditionFalse] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed
    | @batchOperatorResendStarted s batch record source nextAttempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have projectedEq :
              (Event.operatorResend id nextAttempt,
                [Observation.dispatched id nextAttempt]) = (event, obs) := by
            have conditionTrue : record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
              ⟨recordIdentity, memberPresent⟩
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_left conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          change Event.operatorResend id nextAttempt = event at eventEq
          have obsEq := congrArg Prod.snd projectedEq
          change [Observation.dispatched id nextAttempt] = obs at obsEq
          have projectedObservation :
              Observation.dispatched id attempt ∈
                [Observation.dispatched id nextAttempt] := by
            rw [obsEq]
            exact observed
          have attemptEq : attempt = nextAttempt := by
            simpa using (List.mem_singleton.mp projectedObservation)
          subst attempt
          exact Or.inr eventEq.symm
        · have projectedEq : (Event.tick 0, []) = (event, obs) := by
            have conditionFalse :
                ¬ (record.id = batch ∧
                  (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
              fun condition => memberPresent condition.2
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_right conditionFalse] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed

/-- replay dispatch observation は同じ owner の recovery / operator-resend source を持つ。 -/
theorem batchInputReplayStep_dispatch_source
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (itemDispatched : s.items id = some ⟨.operatorInput, .dispatched⟩)
    {attempt : AttemptId} (observed : .dispatched id attempt ∈ obs) :
    ∃ batch record source, s.batchHistory batch = some record ∧
      record.id = batch ∧
      (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members ∧
      (event = .restartRecoveryDispatch id attempt ∧
          LastUnknownBatchAttemptNotOperatorResend record source ∨
        event = .operatorResend id attempt ∧
          (LastUnknownBatchAttempt record source ∨
            LastFailedOperatorResendBatchAttempt record source)) := by
  rcases step with accepted | ⟨batchEvent, batchObs, batchStep, projectionEq⟩
  · rcases accepted with ⟨_, obsEq, _, _⟩
    rw [obsEq] at observed
    simp at observed
  · cases batchStep with
    | @batchSendStarted s batch members nextAttempt batchObs historyUnique
        batchUnused membersValid attemptFresh attemptFreshInFlowState
        membersPending coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ members
        · have pending := membersPending ⟨id, .operatorInput⟩ memberPresent
          rw [itemDispatched] at pending
          simp at pending
        · have projectedEq : (Event.tick 0, []) = (event, obs) := by
            simpa [projectBatchInputEvent, ite_eq_right memberPresent] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed
    | @batchSendResult s batch record nextAttempt result historyUnique
        recordPresent recordIdentity recordUnique latest membersLastAttempt
        membersDispatched notCompleted =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          have projectedEq :
              (Event.sendResult nextAttempt result, []) = (event, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_left conditionTrue] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          have projectedEq : (Event.tick 0, []) = (event, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_right conditionFalse] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed
    | @batchRecoverySendStarted s batch record source nextAttempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          have projectedEq :
              (Event.restartRecoveryDispatch id nextAttempt,
                [Observation.dispatched id nextAttempt]) = (event, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_left conditionTrue] using projectionEq
          have obsEq : obs = [Observation.dispatched id nextAttempt] := by
            have h := congrArg Prod.snd projectedEq
            change [Observation.dispatched id nextAttempt] = obs at h
            exact h.symm
          rw [obsEq] at observed
          have attemptEq : attempt = nextAttempt := by
            simpa using List.mem_singleton.mp observed
          have eventEq : event = .restartRecoveryDispatch id nextAttempt := by
            have h := congrArg Prod.fst projectedEq
            change .restartRecoveryDispatch id nextAttempt = event at h
            exact h.symm
          subst attempt
          exact ⟨batch, record, source, recordPresent, recordIdentity,
            memberPresent, Or.inl ⟨eventEq, sourceUnknown⟩⟩
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          have projectedEq : (Event.tick 0, []) = (event, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_right conditionFalse] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed
    | @batchOperatorResendStarted s batch record source nextAttempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members
        · have conditionTrue : record.id = batch ∧
              (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members :=
            ⟨recordIdentity, memberPresent⟩
          have projectedEq :
              (Event.operatorResend id nextAttempt,
                [Observation.dispatched id nextAttempt]) = (event, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_left conditionTrue] using projectionEq
          have obsEq : obs = [Observation.dispatched id nextAttempt] := by
            have h := congrArg Prod.snd projectedEq
            change [Observation.dispatched id nextAttempt] = obs at h
            exact h.symm
          rw [obsEq] at observed
          have attemptEq : attempt = nextAttempt := by
            simpa using List.mem_singleton.mp observed
          have eventEq : event = .operatorResend id nextAttempt := by
            have h := congrArg Prod.fst projectedEq
            change .operatorResend id nextAttempt = event at h
            exact h.symm
          subst attempt
          exact ⟨batch, record, source, recordPresent, recordIdentity,
            memberPresent, Or.inr ⟨eventEq, sourceAllowed⟩⟩
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          have projectedEq : (Event.tick 0, []) = (event, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              ite_eq_right conditionFalse] using projectionEq
          have obsEq := congrArg Prod.snd projectedEq
          change [] = obs at obsEq
          rw [← obsEq] at observed
          simp at observed

/-- batch input 射影で dispatched の状態は後続 event でも保たれる。 -/
theorem batchInputReplayStep_preserves_dispatched
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (itemDispatched : s.items id = some ⟨.operatorInput, .dispatched⟩) :
    t.items id = some ⟨.operatorInput, .dispatched⟩ := by
  rcases step with ⟨_, _, itemAbsent, _⟩ |
    ⟨batchEvent, batchObs, batchStep, _⟩
  · rw [itemDispatched] at itemAbsent
    simp at itemAbsent
  · cases batchStep with
    | @batchSendStarted s batch members nextAttempt batchObs historyUnique batchUnused
        membersValid attemptFresh attemptFreshInFlowState membersPending coverage =>
        by_cases memberPresent :
            (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ members
        · have pending := membersPending ⟨id, .operatorInput⟩ memberPresent
          rw [itemDispatched] at pending
          simp at pending
        · simp [batchSendStartedState, dispatchBatchItems, itemDispatched]
    | @batchSendResult s batch record attempt result historyUnique
        recordPresent recordIdentity recordUnique latest notCompleted =>
        simpa [batchSendResultState] using itemDispatched
    | @batchRecoverySendStarted s batch record source attempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        simpa [batchRecoverySendStartedState] using itemDispatched
    | @batchOperatorResendStarted s batch record source attempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        simpa [batchOperatorResendStartedState] using itemDispatched

/-- replay 初期状態では input を含む batch record がまだ存在しない。 -/
theorem batchInputOwnerInvariant_initial
    {id : EventId} {s : State} (initial : BatchReplayInitial id s) :
    BatchInputOwnerInvariant id s := by
  rcases initial with ⟨emptyHistory, _, _, _⟩
  constructor
  · intro batch record present _ _
    rw [emptyHistory batch] at present
    cases present
  · intro batch₁ record₁ batch₂ record₂ firstPresent _ _ secondPresent _ _
    rw [emptyHistory batch₁] at firstPresent
    cases firstPresent

/-- 初回 batch 作成と既存 owner が競合しないため、owner と dispatch 状態は保存される。 -/
theorem batchInputOwnerInvariant_step
    {id : EventId} {s t : State} {event : Event} {obs : List Observation}
    (step : BatchInputReplayStep id s event obs t)
    (invariant : BatchInputOwnerInvariant id s) :
    BatchInputOwnerInvariant id t := by
  rcases step with ⟨_, _, itemAbsent, stateEq⟩ |
    ⟨batchEvent, batchObs, batchStep, _⟩
  · rcases invariant with ⟨ownerDispatched, ownerUnique⟩
    subst t
    constructor
    · intro batch record present identity member
      have oldPresent : s.batchHistory batch = some record := by
        simpa [acceptBatchMemberState] using present
      have dispatched := ownerDispatched batch record oldPresent identity member
      rw [itemAbsent] at dispatched
      simp at dispatched
    · intro batch₁ record₁ batch₂ record₂ firstPresent firstIdentity firstMember
        secondPresent secondIdentity secondMember
      have oldFirst : s.batchHistory batch₁ = some record₁ := by
        simpa [acceptBatchMemberState] using firstPresent
      have oldSecond : s.batchHistory batch₂ = some record₂ := by
        simpa [acceptBatchMemberState] using secondPresent
      exact ownerUnique batch₁ record₁ batch₂ record₂ oldFirst firstIdentity
        firstMember oldSecond secondIdentity secondMember
  · cases batchStep with
    | @batchSendStarted s batch members attempt batchObs historyUnique batchUnused
        membersValid attemptFresh attemptFreshInFlowState membersPending coverage =>
        rcases invariant with ⟨ownerDispatched, ownerUnique⟩
        let newRecord : BatchRecord :=
          ⟨batch, members, [{ attempt := attempt, origin := .initialSend, result := none }]⟩
        constructor
        · intro other record recordPresent recordIdentity memberPresent
          by_cases isNew : other = batch
          · rw [isNew] at recordPresent
            simp [batchSendStartedState, setBatchRecord] at recordPresent
            have recordEq : record = newRecord := recordPresent.symm
            rw [recordEq] at memberPresent
            have pending := membersPending ⟨id, .operatorInput⟩ memberPresent
            change dispatchBatchItems s.items members id =
              some ⟨.operatorInput, .dispatched⟩
            exact dispatchBatchItems_of_member s.items members
              ⟨id, .operatorInput⟩ memberPresent pending
          · have oldPresent : s.batchHistory other = some record := by
              simpa [batchSendStartedState, setBatchRecord, isNew] using recordPresent
            have oldDispatched :=
              ownerDispatched other record oldPresent recordIdentity memberPresent
            have noMemberId : ∀ member, member ∈ members → member.id = id → False := by
              intro member memberInList memberId
              have pending := membersPending member memberInList
              rw [memberId, oldDispatched] at pending
              simp at pending
            have noAny : members.any (fun member => member.id == id) = false := by
              cases any : members.any (fun member => member.id == id) with
              | false => rfl
              | true =>
                  have existsMember := List.any_eq_true.mp any
                  rcases existsMember with ⟨member, memberInList, memberId⟩
                  have memberIdEq : member.id = id := by simpa using memberId
                  exact False.elim (noMemberId member memberInList memberIdEq)
            have noMember : ¬ (⟨id, .operatorInput⟩ : BatchMember) ∈ members := by
              intro memberInList
              exact noMemberId ⟨id, .operatorInput⟩ memberInList rfl
            change dispatchBatchItems s.items members id =
              some ⟨.operatorInput, .dispatched⟩
            simp [dispatchBatchItems, noAny, oldDispatched]
        · intro batch₁ record₁ batch₂ record₂ firstPresent firstIdentity firstMember
            secondPresent secondIdentity secondMember
          by_cases firstNew : batch₁ = batch
          · by_cases secondNew : batch₂ = batch
            · exact firstNew.trans secondNew.symm
            · rw [firstNew] at firstPresent
              simp [batchSendStartedState, setBatchRecord] at firstPresent
              have firstEq : record₁ = newRecord := firstPresent.symm
              rw [firstEq] at firstMember
              have secondOld : s.batchHistory batch₂ = some record₂ := by
                simpa [batchSendStartedState, setBatchRecord, secondNew] using secondPresent
              have oldDispatched :=
                ownerDispatched batch₂ record₂ secondOld secondIdentity secondMember
              have pending := membersPending ⟨id, .operatorInput⟩ firstMember
              rw [oldDispatched] at pending
              simp at pending
          · by_cases secondNew : batch₂ = batch
            · rw [secondNew] at secondPresent
              simp [batchSendStartedState, setBatchRecord] at secondPresent
              have secondEq : record₂ = newRecord := secondPresent.symm
              rw [secondEq] at secondMember
              have firstOld : s.batchHistory batch₁ = some record₁ := by
                simpa [batchSendStartedState, setBatchRecord, firstNew] using firstPresent
              have oldDispatched :=
                ownerDispatched batch₁ record₁ firstOld firstIdentity firstMember
              have pending := membersPending ⟨id, .operatorInput⟩ secondMember
              rw [oldDispatched] at pending
              simp at pending
            · have firstOld : s.batchHistory batch₁ = some record₁ := by
                simpa [batchSendStartedState, setBatchRecord, firstNew] using firstPresent
              have secondOld : s.batchHistory batch₂ = some record₂ := by
                simpa [batchSendStartedState, setBatchRecord, secondNew] using secondPresent
              exact ownerUnique batch₁ record₁ batch₂ record₂ firstOld firstIdentity
                firstMember secondOld secondIdentity secondMember
    | @batchSendResult s batch record attempt result historyUnique recordPresent
        recordIdentity recordUnique latest membersLastAttempt membersDispatched notCompleted =>
        have preserved := batchInputOwnerInvariant_replace_record id batch s record
          (recordBatchResult record attempt result) recordPresent recordIdentity
          (by rfl) invariant
        change BatchInputOwnerInvariant id
          (batchSendResultState s batch record attempt result)
        exact preserved
    | @batchRecoverySendStarted s batch record source attempt envelope batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceUnknown membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        let newRecord : BatchRecord :=
          { record with attempts := record.attempts ++
            [{ attempt := attempt, origin := .processRestartRecovery, result := none }] }
        have sameMembers : newRecord.members = record.members := by
          rfl
        have preserved := batchInputOwnerInvariant_replace_record id batch s record
          newRecord recordPresent recordIdentity sameMembers invariant
        change BatchInputOwnerInvariant id
          (batchRecoverySendStartedState s batch record attempt)
        exact preserved
    | @batchOperatorResendStarted s batch record source attempt batchObs
        historyUnique recordPresent recordIdentity membersValid recordUnique
        sourceAllowed membersLastAttempt membersDispatched attemptFresh
        attemptFreshInFlowState coverage =>
        let newRecord : BatchRecord :=
          { record with attempts := record.attempts ++
            [{ attempt := attempt, origin := .operatorResend, result := none }] }
        have sameMembers : newRecord.members = record.members := by
          rfl
        have preserved := batchInputOwnerInvariant_replace_record id batch s record
          newRecord recordPresent recordIdentity sameMembers invariant
        change BatchInputOwnerInvariant id
          (batchOperatorResendStartedState s batch record attempt)
        exact preserved

/-- BatchReplayInitial からの空 prefix は owner / attempt / trace invariant を満たす。 -/
theorem batchInputReplayPrefixInvariant_initial
    {id : EventId} {s : State} (initial : BatchReplayInitial id s) :
    BatchInputReplayPrefixInvariant id [] s := by
  rcases initial with ⟨emptyHistory, itemEmpty, lastAttemptEmpty, completedEmpty⟩
  have initialAgain : BatchReplayInitial id s :=
    ⟨emptyHistory, itemEmpty, lastAttemptEmpty, completedEmpty⟩
  refine ⟨batchInputOwnerInvariant_initial initialAgain, ?_, ?_⟩
  · intro batch record present
    rw [emptyHistory batch] at present
    cases present
  · constructor
    · intro batch record present identity member attemptEntry attemptPresent
      rw [emptyHistory batch] at present
      cases present
    · intro traceEntry tracePresent attempt observed
      simp at tracePresent

/-- 初回 send-start は新しい initial attempt を trace に一度だけ対応付ける。 -/
theorem batchInputAttemptTraceCorrespondence_initialSend
    {id : EventId} {s : State} {trace : List (Event × List Observation)}
    (correspondence : BatchInputAttemptTraceCorrespondence id trace s)
    (owners : BatchInputOwnerInvariant id s)
    (batch : BatchId) (members : List BatchMember) (attempt : AttemptId)
    (batchObs : List Observation)
    (batchUnused : s.batchHistory batch = none)
    (_membersPending : ∀ member, member ∈ members →
      s.items member.id = some ⟨member.kind, .pending⟩)
    (coverage : batchObs.Perm (BatchMemberObservations members attempt))
    {event : Event} {obs : List Observation}
    (projection :
      projectBatchInputEvent id s (.batchSendStarted batch members attempt)
        batchObs = (event, obs)) :
    BatchInputAttemptTraceCorrespondence id ((event, obs) :: trace)
      (batchSendStartedState s batch members attempt) := by
  rcases correspondence with ⟨forward, reverse⟩
  rcases owners with ⟨ownerDispatched, ownerUnique⟩
  let initialEntry : BatchAttempt :=
    ⟨attempt, .initialSend, none⟩
  let newRecord : BatchRecord := ⟨batch, members, [initialEntry]⟩
  constructor
  · intro other currentRecord currentPresent currentIdentity currentMember
      currentEntry currentEntryPresent
    by_cases sameBatch : other = batch
    · rw [sameBatch] at currentPresent
      simp [batchSendStartedState, setBatchRecord] at currentPresent
      have currentEq : currentRecord = newRecord := currentPresent.symm
      rw [currentEq] at currentMember currentEntryPresent
      have memberPresent :
          (⟨id, .operatorInput⟩ : BatchMember) ∈ members := by
        simpa [newRecord] using currentMember
      have entryEq : currentEntry = initialEntry := by
        simpa [newRecord] using currentEntryPresent
      subst currentEntry
      have projected :
          (Event.schedule id,
            batchObs.filter fun observation =>
              match observation with
              | .dispatched observedId _ => observedId = id
              | _ => False) = (event, obs) := by
        simpa [projectBatchInputEvent, memberPresent] using projection
      have eventEq : event = .schedule id := (congrArg Prod.fst projected).symm
      have obsEq : obs = batchObs.filter (fun observation =>
          match observation with
          | .dispatched observedId _ => observedId = id
          | _ => False) := (congrArg Prod.snd projected).symm
      have inputObs : .dispatched id attempt ∈ batchObs := by
        apply coverage.mem_iff.mpr
        unfold BatchMemberObservations
        apply List.mem_map.mpr
        exact ⟨⟨id, .operatorInput⟩, memberPresent, by simp⟩
      have filteredObs :
          .dispatched id attempt ∈ batchObs.filter fun observation =>
            match observation with
            | .dispatched observedId _ => observedId = id
            | _ => False := by
        exact List.mem_filter.mpr ⟨inputObs, by simp⟩
      refine ⟨(event, obs), List.mem_cons_self, ?_⟩
      exact ⟨by simpa [obsEq] using filteredObs, eventEq⟩
    · have oldPresent : s.batchHistory other = some currentRecord := by
        simpa [batchSendStartedState, setBatchRecord, sameBatch] using currentPresent
      obtain ⟨traceEntry, traceEntryPresent, oldMatch⟩ :=
        forward other currentRecord oldPresent currentIdentity currentMember
          currentEntry currentEntryPresent
      exact ⟨traceEntry, List.mem_cons_of_mem _ traceEntryPresent, oldMatch⟩
  · intro traceEntry traceEntryPresent observedAttempt observed
    rcases List.mem_cons.mp traceEntryPresent with head | tail
    · subst traceEntry
      by_cases memberPresent :
          (⟨id, .operatorInput⟩ : BatchMember) ∈ members
      · have projected :
            (Event.schedule id,
              batchObs.filter fun observation =>
                match observation with
                | .dispatched observedId _ => observedId = id
                | _ => False) = (event, obs) := by
          simpa [projectBatchInputEvent, memberPresent] using projection
        have eventEq : event = .schedule id := (congrArg Prod.fst projected).symm
        have obsEq : obs = batchObs.filter (fun observation =>
            match observation with
            | .dispatched observedId _ => observedId = id
            | _ => False) := (congrArg Prod.snd projected).symm
        have observedFilter :
            .dispatched id observedAttempt ∈ batchObs.filter (fun observation =>
              match observation with
              | .dispatched observedId _ => observedId = id
              | _ => False) := by
          rw [← obsEq]
          exact observed
        have inFiltered := List.mem_filter.mp observedFilter
        have inExpected := coverage.mem_iff.mp inFiltered.1
        have attemptEq : attempt = observedAttempt := by
          simp [BatchMemberObservations] at inExpected
          rcases inExpected with ⟨member, memberInList, memberId, attemptSame⟩
          exact attemptSame
        refine ⟨batch, newRecord, initialEntry, ?_, ?_, memberPresent, ?_,
          ?_, ?_⟩
        · simp [batchSendStartedState, setBatchRecord, newRecord, initialEntry]
        · rfl
        · simp [newRecord]
        · simp [initialEntry, attemptEq.symm]
        · exact ⟨by simpa [obsEq] using observed, eventEq⟩
      · have projected : (Event.tick 0, []) = (event, obs) := by
          simpa [projectBatchInputEvent, memberPresent] using projection
        have obsEmpty : obs = [] := (congrArg Prod.snd projected).symm
        rw [obsEmpty] at observed
        simp at observed
    · obtain ⟨oldBatch, oldRecord, oldEntry, oldPresent, oldIdentity,
        oldMember, oldEntryPresent, oldAttempt, oldMatch⟩ :=
        reverse traceEntry tail observedAttempt observed
      have oldBatchNe : oldBatch ≠ batch := by
        intro equal
        rw [equal] at oldPresent
        rw [batchUnused] at oldPresent
        cases oldPresent
      have oldStillPresent :
          (batchSendStartedState s batch members attempt).batchHistory oldBatch =
            some oldRecord := by
        simpa [batchSendStartedState, setBatchRecord, oldBatchNe] using oldPresent
      exact ⟨oldBatch, oldRecord, oldEntry, oldStillPresent, oldIdentity,
        oldMember, oldEntryPresent, oldAttempt, oldMatch⟩

end Ensemble.Flow
