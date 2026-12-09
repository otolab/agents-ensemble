import Ensemble.Flow.Legacy.Batch.ReplayCore
import Ensemble.Flow.Legacy.Batch.Observation

/-! # 旧 batch recovery の Examples。unknown-only の旧 relation と旧射影の範囲に限り、新経路の保証ではない。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- 空でない operator input / worker 混在 batch の具体例。 -/
def mixedMembers : List BatchMember :=
  [{ id := 10, kind := .operatorInput }, { id := 20, kind := .worker }]

/-- witness の operator input member。 -/
def mixedInput : BatchMember := ⟨10, .operatorInput⟩

/-- witness の worker member。 -/
def mixedWorker : BatchMember := ⟨20, .worker⟩

/-- witness の初回 attempt が unknown になった直後の batch record。 -/
def mixedUnknownRecord : BatchRecord :=
  ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .unknown }]⟩

/-- input 射影は初回 send-start の観測から対象 operator input だけを残す。 -/
theorem mixed_input_projection_preserves_send_start :
    BatchInputReplayProjection mixedUnknownRecord mixedInput
      (.batchSendStarted 7 mixedMembers 1) (BatchMemberObservations mixedMembers 1) =
      some (.batchSendStarted 7 mixedMembers 1, [.dispatched 10 1]) := by
  simp [BatchInputReplayProjection, mixedUnknownRecord, mixedInput,
    mixedMembers, BatchMemberObservations]

/-- input 射影は元 attempt の unknown result を同じ attempt の既存 result event に写す。 -/
theorem mixed_input_projection_preserves_unknown_result :
    BatchInputReplayProjection mixedUnknownRecord mixedInput
      (.batchSendResult 7 1 .unknown) [] =
      some (.sendResult 1 .unknown, []) := by
  simp [BatchInputReplayProjection, mixedUnknownRecord, mixedInput,
    mixedMembers]

/-- input recovery は同じ batch の unknown source を参照し、既存の restart 例外に写る。 -/
theorem mixed_input_projection_uses_restart_exception :
    BatchInputReplayProjection mixedUnknownRecord mixedInput
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      (BatchMemberObservations mixedMembers 2) =
      some (.restartRecoveryDispatch 10 2, [.dispatched 10 2]) := by
  simp [BatchInputReplayProjection, mixedUnknownRecord, mixedInput,
    mixedMembers]

/-- worker member は input 専用の replay trace へ射影されない。 -/
theorem mixed_worker_has_no_input_replay_projection :
    BatchInputReplayProjection mixedUnknownRecord mixedWorker
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      (BatchMemberObservations mixedMembers 2) = none := by
  simp [BatchInputReplayProjection, mixedUnknownRecord, mixedWorker,
    mixedMembers]

/-- 混在 witness 用の初期状態。二つの異なる kind の item が pending である。 -/
def mixedInitial : State :=
  { lease := none
    available := true
    attention := false
    dispatchHold := false
    conversationHold := false
    reportHold := false
    held := fun _ => False
    pendingReconnects := 0
    retry := .none
    frozen := fun _ => False
    items := fun id =>
      if id = 10 then some ⟨.operatorInput, .pending⟩
      else if id = 20 then some ⟨.worker, .pending⟩
      else none
    lastAttempt := fun _ => none
    completed := fun _ => False
    now := 0
    batchHistory := fun _ => none }

/-- operator input をこれから受理する前の、worker item を含む初期状態。 -/
def mixedReplayInitialState : State :=
  { mixedInitial with
    items := fun id =>
      if id = 20 then some ⟨.worker, .pending⟩ else none }

/-- replay 射影の受理後は既存の混在 witness 初期状態になる。 -/
def mixedReplayAcceptedState : State :=
  acceptBatchMemberState mixedReplayInitialState 10 .operatorInput

/-- input ID をまだ含まない混在初期状態は trace 射影の初期条件を満たす。 -/
theorem mixedReplayInitial_valid : BatchReplayInitial 10 mixedReplayInitialState := by
  constructor
  · intro batch
    rfl
  · constructor
    · simp [mixedReplayInitialState, mixedInitial]
    · constructor
      · intro id
        rfl
      · intro attempt
        simp [mixedReplayInitialState, mixedInitial]

/-- 受理 trace の状態は既存の batch witness と一致する。 -/
theorem mixedReplayAccepted_eq_mixedInitial :
    mixedReplayAcceptedState = mixedInitial := by
  unfold mixedReplayAcceptedState acceptBatchMemberState
    mixedReplayInitialState mixedInitial
  simp only

/-- 混在 witness の初回抽象 send-start 後。 -/
def mixedAfterStart : State :=
  batchSendStartedState mixedInitial 7 mixedMembers 1

/-- 混在 witness で初回 attempt 1 が結果不明になった状態。 -/
def mixedAfterUnknown : State :=
  batchSendResultState mixedAfterStart 7
    ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := none }]⟩ 1 .unknown

/-- witness の batch 7 には初回 attempt 1 の unknown が記録されている。 -/
theorem mixedUnknownHistory :
    mixedAfterUnknown.batchHistory 7 =
      some ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .unknown }]⟩ := by
  simp [mixedAfterUnknown, batchSendResultState, recordBatchResult,
    updateBatchAttemptResult, mixedAfterStart, batchSendStartedState,
    setBatchRecord, mixedInitial]

/-- witness の各時点で batch record 内の attempt ID は一意である。 -/
theorem mixedBatchHistoryAttemptsUnique
    (s : State) (record : BatchRecord)
    (historyAtSeven : s.batchHistory 7 =
      some record)
    (otherBatchesAbsent : ∀ batch, batch ≠ 7 → s.batchHistory batch = none)
    (recordUnique : BatchAttemptIdsUnique record) :
    BatchAttemptHistoryIdsUnique s.batchHistory := by
  intro batch found foundPresent
  by_cases batchIsSeven : batch = 7
  · subst batch
    rw [historyAtSeven] at foundPresent
    cases foundPresent
    exact recordUnique
  · rw [otherBatchesAbsent batch batchIsSeven] at foundPresent
    cases foundPresent

/-- witness の初回 record は一意な一件の attempt を持つ。 -/
theorem mixedInitialRecordAttemptsUnique :
    BatchAttemptIdsUnique
      ⟨7, mixedMembers,
        [{ attempt := 1, origin := .initialSend, result := none }]⟩ := by
  simp [BatchAttemptIdsUnique]

/-- witness の unknown record は一意な一件の attempt を持つ。 -/
theorem mixedUnknownRecordAttemptsUnique :
    BatchAttemptIdsUnique mixedUnknownRecord := by
  simp [BatchAttemptIdsUnique, mixedUnknownRecord]

/-- witness の failed record は一意な一件の attempt を持つ。 -/
theorem mixedFailedRecordAttemptsUnique :
    BatchAttemptIdsUnique
      ⟨7, mixedMembers,
        [{ attempt := 1, origin := .initialSend, result := some .failed }]⟩ := by
  simp [BatchAttemptIdsUnique]

/-- witness の completed record は一意な一件の attempt を持つ。 -/
theorem mixedCompletedRecordAttemptsUnique :
    BatchAttemptIdsUnique
      ⟨7, mixedMembers,
        [{ attempt := 1, origin := .initialSend, result := some .completed }]⟩ := by
  simp [BatchAttemptIdsUnique]

/-- 初回 send-start 後の batch ledger は一意性を保つ。 -/
theorem mixedAfterStartAttemptHistoryUnique :
    BatchAttemptHistoryIdsUnique mixedAfterStart.batchHistory := by
  apply mixedBatchHistoryAttemptsUnique mixedAfterStart
    ⟨7, mixedMembers,
      [{ attempt := 1, origin := .initialSend, result := none }]⟩
  · rfl
  · intro batch batchNotSeven
    simp [mixedAfterStart, batchSendStartedState, setBatchRecord, mixedInitial,
      batchNotSeven]
  · exact mixedInitialRecordAttemptsUnique

/-- unknown result 後の batch ledger は一意性を保つ。 -/
theorem mixedAfterUnknownAttemptHistoryUnique :
    BatchAttemptHistoryIdsUnique mixedAfterUnknown.batchHistory := by
  apply mixedBatchHistoryAttemptsUnique mixedAfterUnknown mixedUnknownRecord
  · exact mixedUnknownHistory
  · intro batch batchNotSeven
    simp [mixedAfterUnknown, batchSendResultState, setBatchRecord,
      mixedAfterStart, batchSendStartedState, mixedInitial, batchNotSeven]
  · exact mixedUnknownRecordAttemptsUnique

/-- witness では attempt 2 をまだどの batch にも使っていない。 -/
theorem mixedAttempt2Fresh : ¬ BatchAttemptRecorded mixedAfterUnknown.batchHistory 2 := by
  intro h
  rcases h with ⟨batch, record, entry, recordLookup, entryPresent, attemptIsTwo⟩
  by_cases batchIsSeven : batch = 7
  · subst batch
    rw [mixedUnknownHistory] at recordLookup
    cases recordLookup
    simp at entryPresent
    subst entry
    simp at attemptIsTwo
  · have recordAbsent : mixedAfterUnknown.batchHistory batch = none := by
      simp [mixedAfterUnknown, batchSendResultState, setBatchRecord,
        mixedAfterStart, batchSendStartedState, mixedInitial, batchIsSeven]
    rw [recordAbsent] at recordLookup
    contradiction

/-- 混在 witness の member 列は有効である。 -/
theorem mixedMembersValid : ValidBatchMembers mixedMembers := by
  constructor
  · decide
  · simp [mixedMembers, List.Nodup]

/-- 混在 witness の recovery send-start 後。attempt 1 は保存し、attempt 2 を追記する。 -/
def mixedAfterRecovery : State :=
  batchRecoverySendStartedState mixedAfterUnknown 7
    ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .unknown }]⟩ 2

/-- 境界例用に初回 attempt 1 が失敗確定した状態。 -/
def mixedAfterFailed : State :=
  batchSendResultState mixedAfterStart 7
    ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := none }]⟩ 1 .failed

/-- failed は同一 batch record の attempt 1 に記録される。 -/
theorem mixedFailedHistory :
    mixedAfterFailed.batchHistory 7 =
      some ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .failed }]⟩ := by
  simp [mixedAfterFailed, batchSendResultState, recordBatchResult,
    updateBatchAttemptResult, mixedAfterStart, batchSendStartedState,
    setBatchRecord, mixedInitial]

/-- 混在 witness から初回 send-start へ進める。 -/
theorem mixed_batch_send_started :
    BatchRecoveryStep mixedInitial (.batchSendStarted 7 mixedMembers 1)
      (BatchMemberObservations mixedMembers 1) mixedAfterStart := by
  apply BatchRecoveryStep.batchSendStarted
  · intro batch record recordPresent
    simp [mixedInitial] at recordPresent
  · rfl
  · exact mixedMembersValid
  · simp [BatchAttemptRecorded, mixedInitial]
  · constructor <;> simp [mixedInitial]
  · intro member memberPresent
    simp [mixedMembers] at memberPresent
    rcases memberPresent with rfl | rfl <;> simp [mixedInitial]
  · simp [mixedMembers, BatchMemberObservations]

/-- 混在 witness の初回 attempt 1 は unknown として同じ batch record に残る。 -/
theorem mixed_batch_result_unknown :
    BatchRecoveryStep mixedAfterStart (.batchSendResult 7 1 .unknown) []
      mixedAfterUnknown := by
  apply BatchRecoveryStep.batchSendResult
    (record := ⟨7, mixedMembers,
      [{ attempt := 1, origin := .initialSend, result := none }]⟩)
  · exact mixedAfterStartAttemptHistoryUnique
  · rfl
  · rfl
  · exact mixedInitialRecordAttemptsUnique
  · exact ⟨[], .initialSend, rfl⟩
  · intro member memberPresent
    simpa [mixedAfterStart, batchSendStartedState, mixedInitial] using
      setBatchMemberAttempts_of_mem mixedInitial.lastAttempt mixedMembers 1
        member memberPresent
  · intro member memberPresent
    have memberInList : member ∈ mixedMembers := memberPresent
    simp [mixedMembers] at memberPresent
    have pending : mixedInitial.items member.id =
        some ⟨member.kind, .pending⟩ := by
      rcases memberPresent with rfl | rfl <;> simp [mixedInitial]
    simpa [mixedAfterStart, batchSendStartedState] using
      dispatchBatchItems_of_member mixedInitial.items mixedMembers member
        memberInList pending
  · simp [mixedAfterStart, batchSendStartedState, mixedInitial]

/-- 初回 unknown result の batch transition と input-only sendResult 射影は対応する。 -/
theorem mixed_input_result_is_existing_send_result :
    BatchRecoveryStep mixedAfterStart (.batchSendResult 7 1 .unknown) []
      mixedAfterUnknown ∧
    BatchInputReplayProjection mixedUnknownRecord mixedInput
      (.batchSendResult 7 1 .unknown) [] = some (.sendResult 1 .unknown, []) :=
  ⟨mixed_batch_result_unknown, mixed_input_projection_preserves_unknown_result⟩

/-- 混在 witness は同一 batch の unknown attempt 1 から全 member を attempt 2 へ復旧する。 -/
theorem mixed_batch_recovery_started :
    BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      (BatchMemberObservations mixedMembers 2) mixedAfterRecovery := by
  apply BatchRecoveryStep.batchRecoverySendStarted
  · exact mixedAfterUnknownAttemptHistoryUnique
  · rfl
  · rfl
  · exact mixedMembersValid
  · exact mixedUnknownRecordAttemptsUnique
  · exact ⟨[], .initialSend, by decide, rfl⟩
  · intro member memberPresent
    simp [mixedMembers] at memberPresent
    rcases memberPresent with rfl | rfl <;>
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, setBatchMemberAttempts,
        mixedMembers, mixedInitial]
  · intro member memberPresent
    simp [mixedMembers] at memberPresent
    rcases memberPresent with rfl | rfl <;>
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, dispatchBatchItems, mixedMembers, mixedInitial]
  · exact mixedAttempt2Fresh
  · constructor
    · simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, mixedInitial]
    · intro id
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, setBatchMemberAttempts, mixedMembers, mixedInitial]
  · simp [mixedMembers, BatchMemberObservations]
  · rfl

/-- attempt 3 は unknown batch ledger で未使用。 -/
theorem mixedAttempt3Fresh : ¬ BatchAttemptRecorded mixedAfterUnknown.batchHistory 3 := by
  intro recorded
  rcases recorded with ⟨batch, record, entry, historyAt, entryAt, attemptEq⟩
  by_cases batchIsSeven : batch = 7
  · subst batch
    rw [mixedUnknownHistory] at historyAt
    cases historyAt
    simp at entryAt
    subst entry
    simp at attemptEq
  · have absent : mixedAfterUnknown.batchHistory batch = none := by
      simp [mixedAfterUnknown, batchSendResultState, setBatchRecord,
        mixedAfterStart, batchSendStartedState, mixedInitial, batchIsSeven]
    rw [absent] at historyAt
    contradiction

/-- operator の明示 resend は input 射影で既存 `.operatorResend` event になる。 -/
def mixedAfterOperatorResend : State :=
  batchOperatorResendStartedState mixedAfterUnknown 7 mixedUnknownRecord 3

/-- unknown の batch に対する operator resend を実行できる。 -/
theorem mixed_batch_operator_resend_started :
    BatchRecoveryStep mixedAfterUnknown
      (.batchOperatorResendStarted 7 1 3)
      (BatchMemberObservations mixedMembers 3) mixedAfterOperatorResend := by
  apply BatchRecoveryStep.batchOperatorResendStarted (record := mixedUnknownRecord)
  · exact mixedAfterUnknownAttemptHistoryUnique
  · exact mixedUnknownHistory
  · rfl
  · exact mixedMembersValid
  · exact mixedUnknownRecordAttemptsUnique
  · exact Or.inl ⟨[], .initialSend, rfl⟩
  · intro member memberPresent
    change member ∈ mixedMembers at memberPresent
    simp [mixedMembers] at memberPresent
    rcases memberPresent with rfl | rfl <;>
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, setBatchMemberAttempts, mixedMembers, mixedInitial]
  · intro member memberPresent
    change member ∈ mixedMembers at memberPresent
    simp [mixedMembers] at memberPresent
    rcases memberPresent with rfl | rfl <;>
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, dispatchBatchItems, mixedMembers, mixedInitial]
  · exact mixedAttempt3Fresh
  · constructor
    · simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, mixedInitial]
    · intro id
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, setBatchMemberAttempts, mixedMembers, mixedInitial]
  · simp [mixedMembers, mixedUnknownRecord, BatchMemberObservations]

/-- operator resend も input ID・attempt・observation をそのまま専用 trace に射影する。 -/
theorem mixed_replay_operator_resend_started :
    BatchInputReplayStep 10 mixedAfterUnknown
      (.operatorResend 10 3) [.dispatched 10 3]
      mixedAfterOperatorResend := by
  right
  refine ⟨.batchOperatorResendStarted 7 1 3,
    BatchMemberObservations mixedMembers 3, mixed_batch_operator_resend_started, ?_⟩
  simp [projectBatchInputEvent, mixedUnknownHistory, mixedMembers]

/-- input 射影と batch transition は、同じ unknown source から既存 restart 例外へつながる。 -/
theorem mixed_input_recovery_is_valid_existing_exception :
    BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      (BatchMemberObservations mixedMembers 2) mixedAfterRecovery ∧
    BatchInputReplayProjection mixedUnknownRecord mixedInput
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      (BatchMemberObservations mixedMembers 2) =
      some (.restartRecoveryDispatch 10 2, [.dispatched 10 2]) :=
  ⟨mixed_batch_recovery_started, mixed_input_projection_uses_restart_exception⟩

/-- 初回 start → unknown → recovery の有限実行で混在 batch は到達可能である。 -/
theorem mixed_batch_recovery_reachable :
    Reachable (fun state => state = mixedInitial) BatchRecoveryStep mixedAfterRecovery := by
  refine ⟨mixedInitial, [
    (.batchSendStarted 7 mixedMembers 1, BatchMemberObservations mixedMembers 1),
    (.batchSendResult 7 1 .unknown, []),
    (.batchRecoverySendStarted 7 1 2 .processRestartNotice,
      BatchMemberObservations mixedMembers 2)], rfl, ?_⟩
  apply Run.cons mixed_batch_send_started
  apply Run.cons mixed_batch_result_unknown
  apply Run.cons mixed_batch_recovery_started
  exact Run.nil _

/-- input 受理は operator input の既存 accepted observation に射影される。 -/
theorem mixed_replay_accept :
    BatchInputReplayStep 10 mixedReplayInitialState
      (.operation (.input 10)) [.accepted 10 .operatorInput]
      mixedReplayAcceptedState := by
  left
  simp [mixedReplayAcceptedState, acceptBatchMemberState,
    mixedReplayInitialState, mixedInitial]

/-- accepted 後の混在 batch send-start は schedule / input dispatch に射影される。 -/
theorem mixed_replay_send_started :
    BatchInputReplayStep 10 mixedReplayAcceptedState (.schedule 10)
      [.dispatched 10 1] mixedAfterStart := by
  rw [mixedReplayAccepted_eq_mixedInitial]
  right
  refine ⟨.batchSendStarted 7 mixedMembers 1,
    BatchMemberObservations mixedMembers 1, mixed_batch_send_started, ?_⟩
  simp [projectBatchInputEvent, mixedMembers, BatchMemberObservations]

/-- batch result は同じ attempt / result の既存 Flow event に射影される。 -/
theorem mixed_replay_unknown_result :
    BatchInputReplayStep 10 mixedAfterStart
      (.sendResult 1 .unknown) [] mixedAfterUnknown := by
  right
  refine ⟨.batchSendResult 7 1 .unknown, [],
    mixed_batch_result_unknown, ?_⟩
  simp [projectBatchInputEvent, mixedAfterStart, batchSendStartedState,
    setBatchRecord, mixedInitial, mixedMembers]

/-- recovery の input 射影は既存 restart recovery 例外の event / observation になる。 -/
theorem mixed_replay_recovery_started :
    BatchInputReplayStep 10 mixedAfterUnknown
      (.restartRecoveryDispatch 10 2) [.dispatched 10 2]
      mixedAfterRecovery := by
  right
  refine ⟨.batchRecoverySendStarted 7 1 2 .processRestartNotice,
    BatchMemberObservations mixedMembers 2, mixed_batch_recovery_started, ?_⟩
  simp [projectBatchInputEvent, mixedAfterUnknown, mixedAfterStart,
    batchSendResultState, batchSendStartedState, setBatchRecord,
    recordBatchResult, updateBatchAttemptResult, mixedInitial, mixedMembers]

/-- accepted → initial send-start → unknown result → recovery が一つの input trace として到達可能。 -/
theorem mixed_input_replay_trace_reachable :
    Run (BatchInputReplayStep 10) mixedReplayInitialState
      [((.operation (.input 10)), [.accepted 10 .operatorInput]),
       (.schedule 10, [.dispatched 10 1]),
       (.sendResult 1 .unknown, []),
       (.restartRecoveryDispatch 10 2, [.dispatched 10 2])]
      mixedAfterRecovery := by
  apply Run.cons mixed_replay_accept
  apply Run.cons mixed_replay_send_started
  apply Run.cons mixed_replay_unknown_result
  apply Run.cons mixed_replay_recovery_started
  exact Run.nil _

/-- accepted batch から restart 例外と operator 選択を含む input trace を構成する。 -/
theorem mixed_input_restart_and_operator_resend_trace_reachable :
    Run (BatchInputReplayStep 10) mixedReplayInitialState
      [((.operation (.input 10)), [.accepted 10 .operatorInput]),
       (.schedule 10, [.dispatched 10 1]),
       (.sendResult 1 .unknown, []),
       (.operatorResend 10 3, [.dispatched 10 3])]
      mixedAfterOperatorResend := by
  apply Run.cons mixed_replay_accept
  apply Run.cons mixed_replay_send_started
  apply Run.cons mixed_replay_unknown_result
  apply Run.cons mixed_replay_operator_resend_started
  exact Run.nil _

/-- positive witness は非空で、operator input と worker の両方を含む。 -/
theorem mixed_batch_is_nonempty_and_mixed :
    ValidBatchMembers mixedMembers ∧
      { id := 10, kind := ItemKind.operatorInput } ∈ mixedMembers ∧
      { id := 20, kind := ItemKind.worker } ∈ mixedMembers := by
  refine ⟨mixedMembersValid, ?_, ?_⟩ <;> simp [mixedMembers]

/-- 正例の最終 ledger は元 attempt の unknown と新 attempt の開始を両方保持する。 -/
theorem mixed_batch_keeps_attempt_and_result_history :
    mixedAfterRecovery.batchHistory 7 =
      some ⟨7, mixedMembers,
        [{ attempt := 1, origin := .initialSend, result := some .unknown }, { attempt := 2, origin := .processRestartRecovery, result := none }]⟩ := by
  simp [mixedAfterRecovery, mixedAfterUnknown, batchRecoverySendStartedState,
    batchSendResultState, setBatchRecord, mixedAfterStart, batchSendStartedState,
    mixedInitial, recordBatchResult]

/-- member coverage の長さが違う欠落観測は recovery transition にならない。 -/
theorem recovery_rejects_missing_member :
    ¬ ∃ t, BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      [.dispatched 10 2] t := by
  intro h
  obtain ⟨t, hstep⟩ := h
  have hcoverage := batch_recovery_observation_consistent
    (s := mixedAfterUnknown) (t := t) (batch := 7) (source := 1)
    (attempt := 2) (envelope := .processRestartNotice)
    (obs := [.dispatched 10 2]) hstep
  obtain ⟨record, recordPresent, _, _, coverage, _⟩ := hcoverage
  have recordEq : record =
      ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .unknown }]⟩ := by
    rw [mixedUnknownHistory] at recordPresent
    cases recordPresent
    rfl
  subst record
  have hlen := coverage.length_eq
  simp [BatchMemberObservations, mixedMembers] at hlen

/-- member coverage の長さが違う余分な観測は recovery transition にならない。 -/
theorem recovery_rejects_extra_member :
    ¬ ∃ t, BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      [.dispatched 10 2, .dispatched 20 2, .dispatched 99 2] t := by
  intro h
  obtain ⟨t, hstep⟩ := h
  have hcoverage := batch_recovery_observation_consistent
    (s := mixedAfterUnknown) (t := t) (batch := 7) (source := 1)
    (attempt := 2) (envelope := .processRestartNotice)
    (obs := [.dispatched 10 2, .dispatched 20 2, .dispatched 99 2]) hstep
  obtain ⟨record, recordPresent, _, _, coverage, _⟩ := hcoverage
  have recordEq : record =
      ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .unknown }]⟩ := by
    rw [mixedUnknownHistory] at recordPresent
    cases recordPresent
    rfl
  subst record
  have hlen := coverage.length_eq
  simp [BatchMemberObservations, mixedMembers] at hlen

/-- observation list の順を変えても recovery coverage は成立する。 -/
theorem recovery_accepts_reordered_members :
    ∃ t, BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      [.dispatched 20 2, .dispatched 10 2] t := by
  refine ⟨mixedAfterRecovery,
    BatchRecoveryStep.batchRecoverySendStarted ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_ ?_⟩
  · exact mixedAfterUnknownAttemptHistoryUnique
  · rfl
  · rfl
  · exact mixedMembersValid
  · exact mixedUnknownRecordAttemptsUnique
  · exact ⟨[], .initialSend, by decide, rfl⟩
  · intro member memberPresent
    simp [mixedMembers] at memberPresent
    rcases memberPresent with rfl | rfl <;>
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, setBatchMemberAttempts,
        mixedMembers, mixedInitial]
  · intro member memberPresent
    simp [mixedMembers] at memberPresent
    rcases memberPresent with rfl | rfl <;>
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, dispatchBatchItems, mixedMembers, mixedInitial]
  · exact mixedAttempt2Fresh
  · constructor
    · simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, mixedInitial]
    · intro id
      simp [mixedAfterUnknown, mixedAfterStart, batchSendResultState,
        batchSendStartedState, setBatchMemberAttempts, mixedMembers, mixedInitial]
  · simp [BatchMemberObservations, mixedMembers, List.Perm.swap]
  · rfl

/-- ID 差し替えまたは member ごとの attempt 不一致は完全 coverage にならない。 -/
theorem recovery_rejects_replaced_or_mismatched_attempt :
    (¬ ∃ t, BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      [.dispatched 10 2, .dispatched 30 2] t) ∧
    (¬ ∃ t, BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice)
      [.dispatched 10 2, .dispatched 20 3] t) := by
  constructor <;> intro h
  · obtain ⟨t, hstep⟩ := h
    have hcoverage := batch_recovery_observation_consistent
      (s := mixedAfterUnknown) (t := t) (batch := 7) (source := 1)
      (attempt := 2) (envelope := .processRestartNotice)
      (obs := [.dispatched 10 2, .dispatched 30 2]) hstep
    obtain ⟨record, recordPresent, _, _, coverage, _⟩ := hcoverage
    have recordEq : record =
        ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .unknown }]⟩ := by
      rw [mixedUnknownHistory] at recordPresent
      cases recordPresent
      rfl
    subst record
    have expected : Observation.dispatched 20 2 ∈
        BatchMemberObservations mixedMembers 2 := by
      simp [BatchMemberObservations, mixedMembers]
    have actual := coverage.mem_iff.mpr expected
    simp at actual
  · obtain ⟨t, hstep⟩ := h
    have hcoverage := batch_recovery_observation_consistent
      (s := mixedAfterUnknown) (t := t) (batch := 7) (source := 1)
      (attempt := 2) (envelope := .processRestartNotice)
      (obs := [.dispatched 10 2, .dispatched 20 3]) hstep
    obtain ⟨record, recordPresent, _, _, coverage, _⟩ := hcoverage
    have recordEq : record =
        ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .unknown }]⟩ := by
      rw [mixedUnknownHistory] at recordPresent
      cases recordPresent
      rfl
    subst record
    have expected : Observation.dispatched 20 2 ∈
        BatchMemberObservations mixedMembers 2 := by
      simp [BatchMemberObservations, mixedMembers]
    have actual := coverage.mem_iff.mpr expected
    simp at actual

/-- failed は unknown と異なり、この process-restart recovery の source にならない。 -/
theorem failed_attempt_cannot_start_recovery :
    ¬ ∃ obs t, BatchRecoveryStep mixedAfterFailed
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice) obs t := by
  intro h
  obtain ⟨obs, t, h⟩ := h
  cases h with
  | batchRecoverySendStarted _ recordPresent _ _ _ sourceUnknown _ _ _ _ _ =>
      rw [mixedFailedHistory] at recordPresent
      cases recordPresent
      rcases sourceUnknown with ⟨priorAttempts, origin, _, sourceHistory⟩
      cases priorAttempts with
      | nil => simp at sourceHistory
      | cons first rest => simp at sourceHistory

/-- 通常 send の failed attempt は明示 operator resend の source にもならない。 -/
theorem failed_attempt_cannot_start_operator_resend :
    ¬ ∃ obs t, BatchRecoveryStep mixedAfterFailed
      (.batchOperatorResendStarted 7 1 2) obs t := by
  intro h
  obtain ⟨obs, t, hstep⟩ := h
  cases hstep with
  | batchOperatorResendStarted _ recordPresent _ _ _ sourceAllowed _ _ _ _ _ =>
      rw [mixedFailedHistory] at recordPresent
      cases recordPresent
      rcases sourceAllowed with ⟨prior, origin, history⟩ | ⟨prior, history⟩
      · cases prior with
        | nil => simp at history
        | cons first rest => simp at history
      · cases prior with
        | nil => simp at history
        | cons first rest => simp at history

/-- 完了済み attempt は再送元にならず、ack-only の既存境界を保つ。 -/
def mixedAfterCompleted : State :=
  batchSendResultState mixedAfterStart 7
    ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := none }]⟩ 1 .completed

/-- witness の completed result も同じ attempt の記録に残る。 -/
theorem mixedCompletedHistory :
    mixedAfterCompleted.batchHistory 7 =
      some ⟨7, mixedMembers, [{ attempt := 1, origin := .initialSend, result := some .completed }]⟩ := by
  simp [mixedAfterCompleted, batchSendResultState, recordBatchResult,
    updateBatchAttemptResult, mixedAfterStart, batchSendStartedState,
    setBatchRecord, mixedInitial]

/-- completed attempt から recovery dispatch は開始できない。 -/
theorem completed_attempt_cannot_start_recovery :
    ¬ ∃ obs t, BatchRecoveryStep mixedAfterCompleted
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice) obs t := by
  intro h
  obtain ⟨obs, t, hstep⟩ := h
  have hcoverage := batch_recovery_observation_consistent
    (s := mixedAfterCompleted) (t := t) (batch := 7) (source := 1)
    (attempt := 2) (envelope := .processRestartNotice) (obs := obs) hstep
  obtain ⟨record, recordPresent, _, sourceUnknown, _, _⟩ := hcoverage
  rw [mixedCompletedHistory] at recordPresent
  cases recordPresent
  rcases sourceUnknown with ⟨priorAttempts, history⟩
  cases priorAttempts with
  | nil => simp at history
  | cons first rest => simp at history

/-- completed attempt は operator resend の source にもならない。 -/
theorem completed_attempt_cannot_start_operator_resend :
    ¬ ∃ obs t, BatchRecoveryStep mixedAfterCompleted
      (.batchOperatorResendStarted 7 1 2) obs t := by
  intro h
  obtain ⟨obs, t, hstep⟩ := h
  cases hstep with
  | batchOperatorResendStarted _ recordPresent _ _ _ sourceAllowed _ _ _ _ _ =>
      rw [mixedCompletedHistory] at recordPresent
      cases recordPresent
      rcases sourceAllowed with ⟨prior, origin, history⟩ | ⟨prior, history⟩
      · cases prior with
        | nil => simp at history
        | cons first rest => simp at history
      · cases prior with
        | nil => simp at history
        | cons first rest => simp at history

/-- recovery event の source は保存済み unknown attempt に一致しなければならない。 -/
theorem recovery_rejects_wrong_source_attempt :
    ¬ ∃ obs t, BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 2 3 .processRestartNotice) obs t := by
  intro h
  obtain ⟨obs, t, hstep⟩ := h
  have hcoverage := batch_recovery_observation_consistent
    (s := mixedAfterUnknown) (t := t) (batch := 7) (source := 2)
    (attempt := 3) (envelope := .processRestartNotice) (obs := obs) hstep
  obtain ⟨record, recordPresent, _, sourceUnknown, _, _⟩ := hcoverage
  rw [mixedUnknownHistory] at recordPresent
  cases recordPresent
  rcases sourceUnknown with ⟨priorAttempts, history⟩
  cases priorAttempts with
  | nil => simp at history
  | cons first rest => simp at history

/-- process restart notice を欠く `.none` envelope の recovery は遷移できない。 -/
theorem recovery_rejects_missing_process_restart_notice :
    ¬ ∃ obs t, BatchRecoveryStep mixedAfterUnknown
      (.batchRecoverySendStarted 7 1 2 .none) obs t := by
  intro h
  obtain ⟨obs, t, step⟩ := h
  have notice := batchRecoveryStep_processRestartNotice_separate_from_members step
  exact (by decide : (BatchRecoveryEnvelope.none : BatchRecoveryEnvelope) ≠
    .processRestartNotice) notice.1

/-- record と state の kind が食い違うと、batch recovery を適用できない。 -/
def mixedWrongKindState : State :=
  { mixedAfterUnknown with
    items := fun id =>
      if id == 20 then some ⟨.operatorInput, .dispatched⟩
      else mixedAfterUnknown.items id }

/-- worker を operator input と読み替えた状態は recovery transition の前提を満たさない。 -/
theorem recovery_rejects_wrong_member_kind :
    ¬ ∃ obs t, BatchRecoveryStep mixedWrongKindState
      (.batchRecoverySendStarted 7 1 2 .processRestartNotice) obs t := by
  intro h
  obtain ⟨obs, t, hstep⟩ := h
  have hcoverage := batch_recovery_observation_consistent
    (s := mixedWrongKindState) (t := t) (batch := 7) (source := 1)
    (attempt := 2) (envelope := .processRestartNotice) (obs := obs) hstep
  obtain ⟨record, recordPresent, _, _, _, memberStates⟩ := hcoverage
  change mixedAfterUnknown.batchHistory 7 = some record at recordPresent
  rw [mixedUnknownHistory] at recordPresent
  cases recordPresent
  have workerPresent : mixedWorker ∈ mixedMembers := by
    simp [mixedWorker, mixedMembers]
  have workerState := (memberStates mixedWorker workerPresent).1
  simp [mixedWrongKindState, mixedWorker] at workerState

/-- recovery event 前で終わる有限 prefix は、batch recovery 完了を含まない。 -/
def mixedPrefix : List (Event × List Observation) :=
  [(.batchSendStarted 7 mixedMembers 1, BatchMemberObservations mixedMembers 1),
   (.batchSendResult 7 1 .unknown, [])]

/-- trace 内に全 member coverage を持つ recovery event がある。 -/
def HasBatchRecoveryCompletion
    (trace : List (Event × List Observation)) (batch : BatchId)
    (attempt : AttemptId) (members : List BatchMember) : Prop :=
  ∃ entry, entry ∈ trace ∧
    entry.1 = .batchRecoverySendStarted batch 1 attempt .processRestartNotice ∧
    entry.2.Perm (BatchMemberObservations members attempt)

/-- recovery event より前の prefix は completed recovery とみなされない。 -/
theorem prefix_before_recovery_is_incomplete :
    ¬ HasBatchRecoveryCompletion mixedPrefix 7 2 mixedMembers := by
  intro h
  obtain ⟨entry, entryInPrefix, eventIsRecovery, _⟩ := h
  simp [mixedPrefix] at entryInPrefix
  rcases entryInPrefix with entryIsStart | entryIsResult
  · simp [entryIsStart] at eventIsRecovery
  · simp [entryIsResult] at eventIsRecovery

end Ensemble.Flow
