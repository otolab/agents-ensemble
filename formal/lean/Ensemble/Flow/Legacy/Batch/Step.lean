import Ensemble.Flow.Legacy.Spec

/-! # 旧 batch recovery の Step。unknown-only の旧 relation と旧射影の範囲に限り、新経路の保証ではない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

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

/-- operator input member の batch history への所属を確認する。 -/
def BatchInputMemberInHistory (s : State) (batch : BatchId) (id : EventId) : Prop :=
  ∃ record, s.batchHistory batch = some record ∧ record.id = batch ∧
    ⟨id, .operatorInput⟩ ∈ record.members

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

/-- 一つの通知を Flow state の pending item として受理する。 -/
def acceptBatchMemberState (s : State) (id : EventId) (kind : ItemKind) : State :=
  { s with items := fun current =>
      if current = id then some ⟨kind, .pending⟩ else s.items current }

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
【旧 relation】ADR 0098 / 0099 の reconnect / interrupt は表現しない。#1117 の新規経路に
unknown-only source をそのまま適用しない。対象範囲と維持する性質は Flow/README.md を参照。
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

end Ensemble.Flow
