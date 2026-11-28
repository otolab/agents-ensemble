import Ensemble.Flow.Spec

/-! # delivery-unknown batch の抽象 recovery

ここで定める transition は batch の論理記録と Flow observation の対応だけを表す。
provider 呼び出し・process restart・永続 restore の実行モデルではない。
-/

namespace Ensemble.Flow

/-- 履歴内のどこかに既に記録された send attempt。ID の再利用を防ぐ。 -/
def BatchAttemptRecorded (history : BatchId → Option BatchRecord) (attempt : AttemptId) : Prop :=
  ∃ batch record entry, history batch = some record ∧
    entry ∈ record.attempts ∧ entry.attempt = attempt

/-- 各 batch record 内の attempt ID は重複しない。 -/
def BatchAttemptIdsUnique (record : BatchRecord) : Prop :=
  (record.attempts.map (·.attempt)).Nodup

/-- batch ledger の全 record が attempt ID 一意性を保つ。 -/
def BatchAttemptHistoryIdsUnique (history : BatchId → Option BatchRecord) : Prop :=
  ∀ batch record, history batch = some record → BatchAttemptIdsUnique record

/-- 通常 send / restart recovery の failed result。operator resend は含めない。 -/
def LastFailedNonOperatorResendBatchAttempt
    (record : BatchRecord) (attempt : AttemptId) : Prop :=
  ∃ prior origin, origin ≠ .operatorResend ∧
    record.attempts = prior ++
      [{ attempt := attempt, origin := origin, result := some .failed }]

/-- 直近 attempt が completed result である。 -/
def LastCompletedBatchAttempt (record : BatchRecord) (attempt : AttemptId) : Prop :=
  ∃ prior origin, record.attempts = prior ++
    [{ attempt := attempt, origin := origin, result := some .completed }]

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

/-- 一回の batch transition を一つの operator input ID の既存 Flow event に射影する。 -/
def projectBatchInputEvent (id : EventId) (s : State) (event : Event)
    (obs : List Observation) : Event × List Observation :=
  match event with
  | .operation (.input inputId) =>
      if inputId = id then (event, obs) else (.tick 0, [])
  | .arrival kind inputId =>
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

/-- batch 履歴 map の一つの slot を更新する。 -/
def setBatchRecord (history : BatchId → Option BatchRecord)
    (batch : BatchId) (record : Option BatchRecord) : BatchId → Option BatchRecord :=
  fun id => if id == batch then record else history id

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

/-- batch の全 member に一つの attempt を記録する。 -/
def setBatchMemberAttempts (lastAttempt : EventId → Option AttemptId)
    (members : List BatchMember) (attempt : AttemptId) : EventId → Option AttemptId :=
  fun id =>
    if members.any (fun member => member.id == id) then some attempt else lastAttempt id

/-- 一つの通知を Flow state の pending item として受理する。 -/
def acceptBatchMemberState (s : State) (id : EventId) (kind : ItemKind) : State :=
  { s with items := fun current =>
      if current = id then some ⟨kind, .pending⟩ else s.items current }

/-- membership 中の項目には共通 attempt が記録される。 -/
theorem setBatchMemberAttempts_of_mem
    (lastAttempt : EventId → Option AttemptId) (members : List BatchMember)
    (attempt : AttemptId) (member : BatchMember) (memberPresent : member ∈ members) :
    setBatchMemberAttempts lastAttempt members attempt member.id = some attempt := by
  unfold setBatchMemberAttempts
  have hAny : members.any (fun candidate => candidate.id == member.id) = true :=
    List.any_eq_true.mpr ⟨member, memberPresent, by simp⟩
  simp [hAny]

/-- 記録済み batch の attempt に結果を追記する。過去の結果は書き換えない。 -/
def updateBatchAttemptResult (entry : BatchAttempt) (attempt : AttemptId)
    (result : SendResult) : BatchAttempt :=
  if entry.attempt == attempt then { entry with result := some result } else entry

def recordBatchResult (record : BatchRecord) (attempt : AttemptId)
    (result : SendResult) : BatchRecord :=
  { record with attempts := (record.attempts.map
      fun entry => updateBatchAttemptResult entry attempt result) }

/-- attempt ID 射影は結果更新で変化しない。 -/
theorem updateBatchAttemptResult_preserves_id
    (entry : BatchAttempt) (attempt : AttemptId) (result : SendResult) :
    (updateBatchAttemptResult entry attempt result).attempt = entry.attempt := by
  unfold updateBatchAttemptResult
  split <;> rfl

/-- result 更新は attempt origin を変更しない。 -/
theorem updateBatchAttemptResult_preserves_origin
    (entry : BatchAttempt) (attempt : AttemptId) (result : SendResult) :
    (updateBatchAttemptResult entry attempt result).origin = entry.origin := by
  unfold updateBatchAttemptResult
  split <;> rfl

/-- result map 内の entry は元 entry と同じ ID / origin を持つ。 -/
theorem recordBatchResult_attempt_preimage
    (record : BatchRecord) (attempt : AttemptId) (result : SendResult)
    (entry : BatchAttempt)
    (present : entry ∈ (recordBatchResult record attempt result).attempts) :
    ∃ previous, previous ∈ record.attempts ∧
      previous.attempt = entry.attempt ∧ previous.origin = entry.origin := by
  have mapped : entry ∈ record.attempts.map
      (fun previous => updateBatchAttemptResult previous attempt result) := by
    simpa [recordBatchResult] using present
  rcases List.mem_map.mp mapped with ⟨previous, previousPresent, entryEq⟩
  refine ⟨previous, previousPresent, ?_, ?_⟩
  · have ids := congrArg BatchAttempt.attempt entryEq
    simpa [updateBatchAttemptResult_preserves_id] using ids
  · have origins := congrArg BatchAttempt.origin entryEq
    simpa [updateBatchAttemptResult_preserves_origin] using origins

/-- 元 record の entry は result 更新後も ID / origin を保った entry として残る。 -/
theorem recordBatchResult_attempt_image
    (record : BatchRecord) (attempt : AttemptId) (result : SendResult)
    (entry : BatchAttempt) (present : entry ∈ record.attempts) :
    updateBatchAttemptResult entry attempt result ∈
      (recordBatchResult record attempt result).attempts := by
  apply List.mem_map.mpr
  exact ⟨entry, present, rfl⟩

/-- 対象 ID が存在しない list の result 更新は list を変えない。 -/
theorem updateBatchAttemptResult_map_of_fresh
    (entries : List BatchAttempt) (attempt : AttemptId) (result : SendResult)
    (fresh : attempt ∉ entries.map (·.attempt)) :
    entries.map (fun entry => updateBatchAttemptResult entry attempt result) = entries := by
  induction entries with
  | nil => rfl
  | cons entry rest inductionHypothesis =>
      have headFresh : entry.attempt ≠ attempt := by
        intro equal
        apply fresh
        simp [equal]
      have restFresh : attempt ∉ rest.map (·.attempt) := by
        intro inRest
        apply fresh
        simp [inRest]
      have updateHead :
          updateBatchAttemptResult entry attempt result = entry := by
        unfold updateBatchAttemptResult
        have unequal : (entry.attempt == attempt) = false := by
          simp [headFresh]
        simp [unequal]
      rw [List.map_cons, updateHead, inductionHypothesis restFresh]

/-- result 更新後も attempt ID 列は変わらず、一意性を保つ。 -/
theorem recordBatchResult_preserves_attempt_ids
    (record : BatchRecord) (attempt : AttemptId) (result : SendResult) :
    (recordBatchResult record attempt result).attempts.map (·.attempt) =
      record.attempts.map (·.attempt) := by
  simp [recordBatchResult, List.map_map, updateBatchAttemptResult_preserves_id]

/-- 重複 ID を含まない record の result 更新は ID 一意性を保つ。 -/
theorem recordBatchResult_preserves_unique_attempt_ids
    (record : BatchRecord) (attempt : AttemptId) (result : SendResult)
    (unique : BatchAttemptIdsUnique record) :
    BatchAttemptIdsUnique (recordBatchResult record attempt result) := by
  unfold BatchAttemptIdsUnique at unique ⊢
  rw [recordBatchResult_preserves_attempt_ids]
  exact unique

/-- 一意な最新 attempt の結果更新は、末尾のその一件だけを書き換える。 -/
theorem recordBatchResult_updates_exact_latest
    (record : BatchRecord) (attempt : AttemptId) (result : SendResult)
    (unique : BatchAttemptIdsUnique record)
    (latest : LastStartedBatchAttempt record attempt) :
    ∃ prior origin,
      record.attempts = prior ++
        [{ attempt := attempt, origin := origin, result := none }] ∧
      (recordBatchResult record attempt result).attempts =
        prior ++
          [{ attempt := attempt, origin := origin, result := some result }] := by
  rcases latest with ⟨prior, origin, history⟩
  have idsUnique : (record.attempts.map (·.attempt)).Nodup := unique
  rw [history] at idsUnique
  simp only [List.map_append, List.map_cons, List.map_nil] at idsUnique
  have attemptNotInPrior : attempt ∉ prior.map (·.attempt) := by
    intro attemptInPrior
    have disjoint := (List.nodup_append.mp idsUnique).2.2
      attempt attemptInPrior attempt (by simp)
    exact disjoint rfl
  refine ⟨prior, origin, history, ?_⟩
  rw [recordBatchResult, history, List.map_append,
    updateBatchAttemptResult_map_of_fresh prior attempt result attemptNotInPrior]
  simp [updateBatchAttemptResult]

/-- fresh な attempt を末尾に足しても batch record 内の ID は一意。 -/
theorem appendBatchAttempt_preserves_unique
    (record : BatchRecord) (attempt : AttemptId) (origin : BatchAttemptOrigin)
    (unique : BatchAttemptIdsUnique record)
    (fresh : attempt ∉ record.attempts.map (·.attempt)) :
    BatchAttemptIdsUnique
      { record with attempts :=
        record.attempts ++ [{ attempt := attempt, origin := origin, result := none }] } := by
  unfold BatchAttemptIdsUnique at unique ⊢
  simp only [List.map_append, List.map_cons, List.map_nil]
  apply List.nodup_append.mpr
  refine ⟨unique, by simp, ?_⟩
  intro id idInPrior other otherInSingleton
  have otherIsAttempt : other = attempt := by
    simpa using otherInSingleton
  subst other
  intro equal
  apply fresh
  simpa [equal] using idInPrior

/-- 一件の slot を更新し、その slot の一意性を使って ledger 全体の一意性を保つ。 -/
theorem setBatchRecord_preserves_unique
    (history : BatchId → Option BatchRecord) (batch : BatchId)
    (record : BatchRecord)
    (historyUnique : BatchAttemptHistoryIdsUnique history)
    (recordUnique : BatchAttemptIdsUnique record) :
    BatchAttemptHistoryIdsUnique (setBatchRecord history batch (some record)) := by
  intro other found lookup
  by_cases same : other = batch
  · subst other
    simp [setBatchRecord] at lookup
    cases lookup
    exact recordUnique
  · have oldLookup : history other = some found := by
      simpa [setBatchRecord, same] using lookup
    exact historyUnique other found oldLookup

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
            simpa [projectBatchInputEvent, if_neg memberPresent] using projectionEq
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
              if_pos conditionTrue] using projectionEq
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
              if_neg conditionFalse] using projectionEq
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
              if_pos conditionTrue] using projectionEq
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
              if_neg conditionFalse] using projectionEq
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
              if_pos conditionTrue] using projectionEq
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
              if_neg conditionFalse] using projectionEq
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
            simpa [projectBatchInputEvent, if_neg memberPresent] using projectionEq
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
              if_pos conditionTrue] using projectionEq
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
              if_neg conditionFalse] using projectionEq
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
              if_pos conditionTrue] using projectionEq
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
              if_neg conditionFalse] using projectionEq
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
              if_pos conditionTrue] using projectionEq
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
              if_neg conditionFalse] using projectionEq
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
        · simp [batchSendStartedState, dispatchBatchItems, memberPresent,
            itemDispatched]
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
            simp [batchSendStartedState, setBatchRecord, newRecord] at recordPresent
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
              simp [batchSendStartedState, setBatchRecord, newRecord] at firstPresent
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
              simp [batchSendStartedState, setBatchRecord, newRecord] at secondPresent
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
          if_pos conditionTrue] using projection
      exact (congrArg Prod.snd projected).symm
    · have conditionFalse :
          ¬ (record.id = batch ∧
            (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members) :=
        fun condition => memberPresent condition.2
      have projected : (Event.tick 0, []) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          if_neg conditionFalse] using projection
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
        if_pos conditionTrue] using projection
    refine ⟨?_, ?_⟩
    · have obsEq : obs = [Observation.dispatched id attempt] := by
        have h := congrArg Prod.snd projected
        change [Observation.dispatched id attempt] = obs at h
        exact h.symm
      simpa [newEntry, obsEq]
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
          if_pos conditionTrue] using projection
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
        exact ⟨by simpa [obsEq], eventEq⟩
      exact ⟨attemptEq, memberPresent, matchProof⟩
    · have conditionFalse :
          ¬ (record.id = batch ∧
            (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members) :=
        fun condition => memberPresent condition.2
      have projected : (Event.tick 0, []) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          if_neg conditionFalse] using projection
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
        if_pos conditionTrue] using projection
    refine ⟨?_, ?_⟩
    · have obsEq : obs = [Observation.dispatched id attempt] := by
        have h := congrArg Prod.snd projected
        change [Observation.dispatched id attempt] = obs at h
        exact h.symm
      simpa [newEntry, obsEq]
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
          if_pos conditionTrue] using projection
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
        exact ⟨by simpa [obsEq], eventEq⟩
      exact ⟨attemptEq, memberPresent, matchProof⟩
    · have conditionFalse :
          ¬ (record.id = batch ∧
            (⟨id, .operatorInput⟩ : BatchMember) ∈ record.members) :=
        fun condition => memberPresent condition.2
      have projected : (Event.tick 0, []) = (event, obs) := by
        simpa [projectBatchInputEvent, recordPresent,
          if_neg conditionFalse] using projection
      have obsEq : obs = [] := by
        have h := congrArg Prod.snd projected
        change [] = obs at h
        exact h.symm
      rw [obsEq] at observed
      simp at observed

/-- 初回 send-start は新しい initial attempt を trace に一度だけ対応付ける。 -/
theorem batchInputAttemptTraceCorrespondence_initialSend
    {id : EventId} {s : State} {trace : List (Event × List Observation)}
    (correspondence : BatchInputAttemptTraceCorrespondence id trace s)
    (owners : BatchInputOwnerInvariant id s)
    (batch : BatchId) (members : List BatchMember) (attempt : AttemptId)
    (batchObs : List Observation)
    (batchUnused : s.batchHistory batch = none)
    (membersPending : ∀ member, member ∈ members →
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
      simp [batchSendStartedState, setBatchRecord, newRecord] at currentPresent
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
          simp [BatchInputTraceAttemptMatches, originCase, eventEq] at eventMatch
      | processRestartRecovery =>
          simp [BatchInputTraceAttemptMatches, originCase, eventEq] at eventMatch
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
        · have projectedEq :
              (Event.schedule id,
                batchObs.filter fun observation =>
                  match observation with
                  | .dispatched observedId _ => observedId = id
                  | _ => False) =
                (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, memberPresent] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
        · have projectedEq : (Event.tick 0, []) =
              (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, if_neg memberPresent] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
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
              if_pos conditionTrue] using projectionEq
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
          have projectedEq : (Event.tick 0, []) =
              (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_neg conditionFalse] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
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
                [Observation.dispatched id nextAttempt]) =
                (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_pos conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          have projectedEq : (Event.tick 0, []) =
              (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_neg conditionFalse] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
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
                [Observation.dispatched id nextAttempt]) =
                (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_pos conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          have projectedEq : (Event.tick 0, []) =
              (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_neg conditionFalse] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq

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
        · have projectedEq :
              (Event.schedule id,
                batchObs.filter fun observation =>
                  match observation with
                  | .dispatched observedId _ => observedId = id
                  | _ => False) =
                (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, memberPresent] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
        · have projectedEq : (Event.tick 0, []) =
              (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, if_neg memberPresent] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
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
              if_pos conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          injection eventEq with sameAttempt sameResult
          refine ⟨batch, record, recordPresent, recordIdentity, memberPresent,
            recordUnique, ?_, ?_⟩
          · simpa [sameAttempt] using latest
          · simpa [batchSendResultState, setBatchRecord, sameAttempt, sameResult]
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          have projectedEq : (Event.tick 0, []) =
              (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_neg conditionFalse] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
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
                [Observation.dispatched id nextAttempt]) =
                (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_pos conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          have projectedEq : (Event.tick 0, []) =
              (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_neg conditionFalse] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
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
                [Observation.dispatched id nextAttempt]) =
                (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_pos conditionTrue] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq
        · have conditionFalse :
              ¬ (record.id = batch ∧
                (⟨id, ItemKind.operatorInput⟩ : BatchMember) ∈ record.members) :=
            fun condition => memberPresent condition.2
          have projectedEq : (Event.tick 0, []) =
              (.sendResult attempt result, obs) := by
            simpa [projectBatchInputEvent, recordPresent,
              if_neg conditionFalse] using projectionEq
          have eventEq := congrArg Prod.fst projectedEq
          cases eventEq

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
            simp [Pending, batchSendStartedState, startItem] at discardedAfter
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
            simp [batchSendStartedState, dispatchBatchItems_of_member,
              Pending, pendingItem] at dispatchedBefore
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
          simp [batchRecoverySendStartedState, setBatchRecord] at discardedAfter
          rw [pendingBefore] at discardedAfter
          simp at discardedAfter
      · intro id
        constructor
        · intro observed
          have expected := coverage.mem_iff.mp observed
          simp [BatchMemberObservations] at expected
        · rintro ⟨dispatchedBefore, pendingAfter⟩
          simp [batchRecoverySendStartedState, setBatchRecord] at pendingAfter
          rw [pendingAfter] at dispatchedBefore
          simp at dispatchedBefore
      · intro id observed
        have expected := coverage.mem_iff.mp observed
        simp [BatchMemberObservations] at expected
      · intro completedAttempt
        simp [batchRecoverySendStartedState, setBatchRecord]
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
        | none => left; simp [batchRecoverySendStartedState, setBatchRecord, hitem]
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
          simp [batchOperatorResendStartedState, setBatchRecord] at discardedAfter
          rw [pendingBefore] at discardedAfter
          simp at discardedAfter
      · intro id
        constructor
        · intro observed
          have expected := coverage.mem_iff.mp observed
          simp [BatchMemberObservations] at expected
        · rintro ⟨dispatchedBefore, pendingAfter⟩
          simp [batchOperatorResendStartedState, setBatchRecord] at pendingAfter
          rw [pendingAfter] at dispatchedBefore
          simp at dispatchedBefore
      · intro id observed
        have expected := coverage.mem_iff.mp observed
        simp [BatchMemberObservations] at expected
      · intro completedAttempt
        simp [batchOperatorResendStartedState, setBatchRecord]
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
        | none => left; simp [batchOperatorResendStartedState, setBatchRecord, hitem]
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
  simp only [State.mk.injEq]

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
  · constructor <;> simp [BatchAttemptFreshInFlowState, mixedInitial]
  · intro member memberPresent
    simp [mixedMembers] at memberPresent
    rcases memberPresent with rfl | rfl <;> simp [mixedInitial]
  · simp [mixedMembers, mixedUnknownRecord, BatchMemberObservations]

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
  · simp [mixedMembers, mixedUnknownRecord, BatchMemberObservations]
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
    setBatchRecord, recordBatchResult, mixedInitial, mixedMembers]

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
