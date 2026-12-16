import Ensemble.Flow.Core

/-! # batch の再起動復旧（ADR 0088 §4）

結果不明のまま process が再起動した batch を、同じ batch ID・同じ member で再送する関係
`BatchRecoveryStep` と、その観測 coverage。source は直近の unknown attempt に限る。
ADR 0098 / 0099 の reconnect・interrupt による再 dispatch は表現しない。それらは
`DispatchRecovery/Interface.lean` が扱い、両者の trace 接続は未証明である。
-/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/--
operator input member 一つに対する event 単位の射影。batch result は既存の
`.sendResult`、restart recovery は `.restartRecoveryDispatch`、明示再送は
`.operatorResend` に写す。初回 send-start の観測は対象 ID のみに絞る。
worker member は input 射影に含めない。
-/
def BatchInputReplayProjection (record : BatchRecord) (member : BatchMember)
    (event : Event) (obs : List Observation) : Option (Event × List Observation) :=
  if member.kind = .operatorInput ∧ member ∈ record.members then
    match event with
    | .batchSendStarted batch members _ =>
        if batch = record.id ∧ members = record.members then
          some (event, obs.filter fun observation =>
            match observation with
            | .dispatched id _ => id = member.id
            | _ => False)
        else none
    | .batchSendResult batch attempt result =>
        if batch = record.id then some (.sendResult attempt result, [])
        else none
    | .batchRecoverySendStarted batch _ attempt _ =>
        if batch = record.id then
          some (.restartRecoveryDispatch member.id attempt,
            [.dispatched member.id attempt])
        else none
    | .batchOperatorResendStarted batch _ attempt =>
        if batch = record.id then
          some (.operatorResend member.id attempt,
            [.dispatched member.id attempt])
        else none
    | _ => none
  else none

/-- process restart recovery が source にできる unknown attempt。operator resend 後は除く。 -/
def LastUnknownBatchAttemptNotOperatorResend
    (record : BatchRecord) (attempt : AttemptId) : Prop :=
  ∃ priorAttempts origin, origin ≠ .operatorResend ∧
    record.attempts = priorAttempts ++
      [{ attempt := attempt, origin := origin, result := some .unknown }]

/--
recovery source は unknown に限定される。ADR 0098 / 0099 の reconnect・interrupt
経路にはそのまま適用しない。`DispatchRecovery/Interface.lean` との接続は未証明。

batch recovery event の観測と状態変更が、初回に記録した全 member に一対一で対応する。
observation list の順序は問わないが、`List.Perm` により欠落・追加・重複・ID 差し替えを許さない。
request envelope の process restart notice は member coverage の外に置く。有限 prefix は
この一段の recovery 遷移ではなく、完了扱いにしない。
-/
def BatchRecoveryObservationConsistent (step : Transition) : Prop :=
  ∀ s t batch source attempt envelope obs,
    step s (.batchRecoverySendStarted batch source attempt envelope) obs t →
      ∃ record, s.batchHistory batch = some record ∧ record.id = batch ∧
        LastUnknownBatchAttempt record source ∧
        obs.Perm (BatchMemberObservations record.members attempt) ∧
        (∀ member, member ∈ record.members →
          s.items member.id = some ⟨member.kind, .dispatched⟩ ∧
          t.items member.id = some ⟨member.kind, .dispatched⟩ ∧
          t.lastAttempt member.id = some attempt)

/-- failed operator resend を restart recovery の source として扱わない。 -/
theorem failedOperatorResend_not_restart_source
    (record : BatchRecord) (attempt : AttemptId)
    (failed : LastFailedOperatorResendBatchAttempt record attempt) :
    ¬ LastUnknownBatchAttemptNotOperatorResend record attempt := by
  rcases failed with ⟨priorFailed, failedHistory⟩
  intro unknown
  rcases unknown with ⟨priorUnknown, origin, originNotResend, unknownHistory⟩
  have sameHistory := failedHistory.symm.trans unknownHistory
  have sameLast := congrArg List.getLast? sameHistory
  simp at sameLast

/-- 通常 failed result は recovery / operator resend のいずれの source にもならない。 -/
theorem failedNonOperatorResend_no_replay_source
    (record : BatchRecord) (attempt : AttemptId)
    (failed : LastFailedNonOperatorResendBatchAttempt record attempt) :
    ¬ LastUnknownBatchAttempt record attempt ∧
      ¬ LastFailedOperatorResendBatchAttempt record attempt := by
  rcases failed with ⟨priorFailed, origin, originNotResend, failedHistory⟩
  constructor
  · intro unknown
    rcases unknown with ⟨priorUnknown, unknownOrigin, unknownHistory⟩
    have sameHistory := failedHistory.symm.trans unknownHistory
    have sameLast := congrArg List.getLast? sameHistory
    simp at sameLast
  · intro resendFailed
    rcases resendFailed with ⟨priorResend, resendHistory⟩
    have sameHistory := failedHistory.symm.trans resendHistory
    have sameLast := congrArg List.getLast? sameHistory
    simp at sameLast
    exact originNotResend (by simpa using sameLast)

/-- Flow state で現在参照できる共有 attempt ID と衝突しない。 -/
def BatchAttemptFreshInFlowState (s : State) (attempt : AttemptId) : Prop :=
  ¬ s.completed attempt ∧ ∀ id, s.lastAttempt id ≠ some attempt

/-- 初回 send-start で batch の各項目を dispatched にし、他の項目は保つ。 -/
def dispatchBatchItems (items : EventId → Option Item)
    (members : List BatchMember) : EventId → Option Item :=
  fun id =>
    if members.any (fun member => member.id == id) then
      match items id with
      | some item => some { item with status := .dispatched }
      | none => items id
    else items id

/-- membership 中の pending item は kind を保って dispatched になる。 -/
theorem dispatchBatchItems_of_member
    (items : EventId → Option Item) (members : List BatchMember)
    (member : BatchMember) (memberPresent : member ∈ members)
    (itemPending : items member.id = some ⟨member.kind, .pending⟩) :
    dispatchBatchItems items members member.id =
      some ⟨member.kind, .dispatched⟩ := by
  have hAny : members.any (fun candidate => candidate.id == member.id) = true :=
    List.any_eq_true.mpr ⟨member, memberPresent, by simp⟩
  simp [dispatchBatchItems, hAny, itemPending]

/-- Flow state に batch send-start 時の記録・dispatch を反映する。 -/
def batchSendStartedState (s : State) (batch : BatchId)
    (members : List BatchMember) (attempt : AttemptId) : State :=
  { s with
    items := dispatchBatchItems s.items members
    lastAttempt := setBatchMemberAttempts s.lastAttempt members attempt
    batchHistory := setBatchRecord s.batchHistory batch
      (some ⟨batch, members,
        [{ attempt := attempt, origin := .initialSend, result := none }]⟩) }

/-- batch attempt の結果を履歴に追記し、成功時だけ completed を立てる。 -/
def batchSendResultState (s : State) (batch : BatchId)
    (record : BatchRecord) (attempt : AttemptId) (result : SendResult) : State :=
  { s with
    batchHistory := setBatchRecord s.batchHistory batch
      (some (recordBatchResult record attempt result))
    completed := fun prior => s.completed prior ∨
      (prior = attempt ∧ result = .completed) }

/-- recovery send-start を同一 batch の新しい attempt として追記する。 -/
def batchRecoverySendStartedState (s : State) (batch : BatchId)
    (record : BatchRecord) (attempt : AttemptId) : State :=
  { s with
    lastAttempt := setBatchMemberAttempts s.lastAttempt record.members attempt
    batchHistory := setBatchRecord s.batchHistory batch
      (some { record with attempts :=
        record.attempts ++
          [{ attempt := attempt, origin := .processRestartRecovery, result := none }] }) }

/-- operator resend を同じ logical batch の新しい attempt として追記する。 -/
def batchOperatorResendStartedState (s : State) (batch : BatchId)
    (record : BatchRecord) (attempt : AttemptId) : State :=
  { s with
    lastAttempt := setBatchMemberAttempts s.lastAttempt record.members attempt
    batchHistory := setBatchRecord s.batchHistory batch
      (some { record with attempts :=
        record.attempts ++
          [{ attempt := attempt, origin := .operatorResend, result := none }] }) }

/--
ADR 0098 / 0099 の reconnect / interrupt は表現しない。それらの経路に
unknown-only source をそのまま適用しない。対象範囲は Flow/README.md を参照。
抽象 batch 遷移。初回記録は batch send-start と同時であり、member の dispatch 観測を一段で出す。
結果は batch / attempt の組に記録する。recovery は直近の unknown attempt のみを参照し、
同じ batch・kind・ID の全 member を新しい共通 attempt で一段に dispatch する。
process restart recovery では `.processRestartNotice` envelope を必須とし、notice は
member list と dispatch observation の対象から分けて表す。
`schedule` の一般的意味は変更せず、この relation で concrete refinement も主張しない。
-/
inductive BatchRecoveryStep : Transition where
  | batchSendStarted {s : State} {batch : BatchId} {members : List BatchMember}
      {attempt : AttemptId} {obs : List Observation}
      (historyAttemptsUnique : BatchAttemptHistoryIdsUnique s.batchHistory)
      (batchUnused : s.batchHistory batch = none)
      (membersValid : ValidBatchMembers members)
      (attemptFresh : ¬ BatchAttemptRecorded s.batchHistory attempt)
      (attemptFreshInFlowState : BatchAttemptFreshInFlowState s attempt)
      (membersPending : ∀ member, member ∈ members →
        s.items member.id = some ⟨member.kind, .pending⟩)
      (coverage : obs.Perm (BatchMemberObservations members attempt)) :
      BatchRecoveryStep s (.batchSendStarted batch members attempt) obs
        (batchSendStartedState s batch members attempt)
  | batchSendResult {s : State} {batch : BatchId} {record : BatchRecord}
      {attempt : AttemptId} {result : SendResult}
      (historyAttemptsUnique : BatchAttemptHistoryIdsUnique s.batchHistory)
      (recordPresent : s.batchHistory batch = some record)
      (recordIdentity : record.id = batch)
      (recordAttemptsUnique : BatchAttemptIdsUnique record)
      (attemptIsLatest : LastStartedBatchAttempt record attempt)
      (membersLastAttempt : ∀ member, member ∈ record.members →
        s.lastAttempt member.id = some attempt)
      (membersDispatched : ∀ member, member ∈ record.members →
        s.items member.id = some ⟨member.kind, .dispatched⟩)
      (attemptNotCompleted : ¬ s.completed attempt) :
      BatchRecoveryStep s (.batchSendResult batch attempt result) []
        (batchSendResultState s batch record attempt result)
  | batchRecoverySendStarted {s : State} {batch : BatchId} {record : BatchRecord}
      {source attempt : AttemptId} {envelope : BatchRecoveryEnvelope}
      {obs : List Observation}
      (historyAttemptsUnique : BatchAttemptHistoryIdsUnique s.batchHistory)
      (recordPresent : s.batchHistory batch = some record)
      (recordIdentity : record.id = batch)
      (membersValid : ValidBatchMembers record.members)
      (recordAttemptsUnique : BatchAttemptIdsUnique record)
      (sourceUnknown : LastUnknownBatchAttemptNotOperatorResend record source)
      (membersLastAttempt : ∀ member, member ∈ record.members →
        s.lastAttempt member.id = some source)
      (membersDispatched : ∀ member, member ∈ record.members →
        s.items member.id = some ⟨member.kind, .dispatched⟩)
      (attemptFresh : ¬ BatchAttemptRecorded s.batchHistory attempt)
      (attemptFreshInFlowState : BatchAttemptFreshInFlowState s attempt)
      (coverage : obs.Perm (BatchMemberObservations record.members attempt))
      (noticeRequired : envelope = .processRestartNotice) :
      BatchRecoveryStep s (.batchRecoverySendStarted batch source attempt envelope) obs
        (batchRecoverySendStartedState s batch record attempt)
  | batchOperatorResendStarted {s : State} {batch : BatchId} {record : BatchRecord}
      {source attempt : AttemptId} {obs : List Observation}
      (historyAttemptsUnique : BatchAttemptHistoryIdsUnique s.batchHistory)
      (recordPresent : s.batchHistory batch = some record)
      (recordIdentity : record.id = batch)
      (membersValid : ValidBatchMembers record.members)
      (recordAttemptsUnique : BatchAttemptIdsUnique record)
      (sourceAllowed :
        LastUnknownBatchAttempt record source ∨
          LastFailedOperatorResendBatchAttempt record source)
      (membersLastAttempt : ∀ member, member ∈ record.members →
        s.lastAttempt member.id = some source)
      (membersDispatched : ∀ member, member ∈ record.members →
        s.items member.id = some ⟨member.kind, .dispatched⟩)
      (attemptFresh : ¬ BatchAttemptRecorded s.batchHistory attempt)
      (attemptFreshInFlowState : BatchAttemptFreshInFlowState s attempt)
      (coverage : obs.Perm (BatchMemberObservations record.members attempt)) :
      BatchRecoveryStep s (.batchOperatorResendStarted batch source attempt) obs
        (batchOperatorResendStartedState s batch record attempt)

/-- batch recovery relation の observation に acceptance は含まれない。 -/
theorem batchRecoveryStep_no_accepted
    {s t : State} {event : Event} {obs : List Observation}
    (step : BatchRecoveryStep s event obs t) :
    ∀ id kind, .accepted id kind ∉ obs := by
  cases step with
  | @batchSendStarted s batch members attempt obs historyUnique batchUnused
      membersValid attemptFresh attemptFreshInFlowState membersPending coverage =>
      intro id kind accepted
      have expected := coverage.mem_iff.mp accepted
      simp [BatchMemberObservations] at expected
  | @batchSendResult s batch record attempt result historyUnique recordPresent
      recordIdentity recordUnique latest membersLastAttempt membersDispatched
      attemptNotCompleted =>
      simp
  | @batchRecoverySendStarted s batch record source attempt envelope obs
      historyUnique recordPresent recordIdentity membersValid recordUnique
      sourceUnknown membersLastAttempt membersDispatched attemptFresh
      attemptFreshInFlowState coverage =>
      intro id kind accepted
      have expected := coverage.mem_iff.mp accepted
      simp [BatchMemberObservations] at expected
  | @batchOperatorResendStarted s batch record source attempt obs
      historyUnique recordPresent recordIdentity membersValid recordUnique
      sourceAllowed membersLastAttempt membersDispatched attemptFresh
      attemptFreshInFlowState coverage =>
      intro id kind accepted
      have expected := coverage.mem_iff.mp accepted
      simp [BatchMemberObservations] at expected

/-- batch transition 全体が ledger の attempt ID 一意性を保存する。 -/
theorem batch_recovery_preserves_attempt_history_unique
    {s t : State} {event : Event} {obs : List Observation}
    (step : BatchRecoveryStep s event obs t)
    (historyUnique : BatchAttemptHistoryIdsUnique s.batchHistory) :
    BatchAttemptHistoryIdsUnique t.batchHistory := by
  cases step with
  | batchSendStarted _ batchUnused _ _ _ _ _ =>
      apply setBatchRecord_preserves_unique
      · exact historyUnique
      · simp [BatchAttemptIdsUnique]
  | batchSendResult _ recordPresent _ recordUnique latest _ _ _ =>
      apply setBatchRecord_preserves_unique
      · exact historyUnique
      · exact recordBatchResult_preserves_unique_attempt_ids _ _ _ recordUnique
  | @batchRecoverySendStarted s batch record source attempt envelope obs _
      recordPresent _ _ recordUnique _ _ _ attemptFresh _ _ =>
      apply setBatchRecord_preserves_unique
      · exact historyUnique
      · have freshInRecord :
            attempt ∉ record.attempts.map (·.attempt) := by
          intro recorded
          apply attemptFresh
          obtain ⟨entry, entryPresent, attemptEq⟩ := List.mem_map.mp recorded
          exact ⟨batch, record, entry, recordPresent, entryPresent, attemptEq⟩
        exact appendBatchAttempt_preserves_unique record attempt
          .processRestartRecovery recordUnique freshInRecord
  | @batchOperatorResendStarted s batch record source attempt obs _
      recordPresent _ _ recordUnique _ _ _ attemptFresh _ _ =>
      apply setBatchRecord_preserves_unique
      · exact historyUnique
      · have freshInRecord :
            attempt ∉ record.attempts.map (·.attempt) := by
          intro recorded
          apply attemptFresh
          obtain ⟨entry, entryPresent, attemptEq⟩ := List.mem_map.mp recorded
          exact ⟨batch, record, entry, recordPresent, entryPresent, attemptEq⟩
        exact appendBatchAttempt_preserves_unique record attempt
          .operatorResend recordUnique freshInRecord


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
