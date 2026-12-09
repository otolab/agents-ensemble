import Ensemble.Vocabulary

/-! # batch 台帳の操作と局所的な事実

上部の状態や復旧方針には依存しない。
-/
namespace Ensemble.Shared.BatchLedger

open Ensemble.Vocabulary

/-- member の ID が重複せず、空でもない batch membership。 -/
def ValidBatchMembers (members : List BatchMember) : Prop :=
  members ≠ [] ∧ (members.map (·.id)).Nodup
/-- 直近 attempt が未確定である。 -/
def LastStartedBatchAttempt (record : BatchRecord) (attempt : AttemptId) : Prop :=
  ∃ priorAttempts origin, record.attempts = priorAttempts ++
    [{ attempt := attempt, origin := origin, result := none }]
/-- 直近 attempt が結果不明である。origin は復旧経路の判定に使う。 -/
def LastUnknownBatchAttempt (record : BatchRecord) (attempt : AttemptId) : Prop :=
  ∃ priorAttempts origin, record.attempts = priorAttempts ++
    [{ attempt := attempt, origin := origin, result := some .unknown }]
/-- 直近 attempt が明示 operator resend であり、失敗確定している。 -/
def LastFailedOperatorResendBatchAttempt
    (record : BatchRecord) (attempt : AttemptId) : Prop :=
  ∃ priorAttempts, record.attempts = priorAttempts ++
    [{ attempt := attempt, origin := .operatorResend, result := some .failed }]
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

/-- batch 履歴 map の一つの slot を更新する。 -/
def setBatchRecord (history : BatchId → Option BatchRecord)
    (batch : BatchId) (record : Option BatchRecord) : BatchId → Option BatchRecord :=
  fun id => if id == batch then record else history id

/-- batch の全 member に一つの attempt を記録する。 -/
def setBatchMemberAttempts (lastAttempt : EventId → Option AttemptId)
    (members : List BatchMember) (attempt : AttemptId) : EventId → Option AttemptId :=
  fun id =>
    if members.any (fun member => member.id == id) then some attempt else lastAttempt id

/-- membership 中の項目には共通 attempt が記録される。 -/
theorem setBatchMemberAttempts_of_mem
    (lastAttempt : EventId → Option AttemptId) (members : List BatchMember)
    (attempt : AttemptId) (member : BatchMember) (memberPresent : member ∈ members) :
    setBatchMemberAttempts lastAttempt members attempt member.id = some attempt := by
  unfold setBatchMemberAttempts
  have hAny : members.any (fun candidate => candidate.id == member.id) = true :=
    List.any_eq_true.mpr ⟨member, memberPresent, by simp⟩
  simp [hAny]

/-- ID が一致する attempt の結果を設定する。既存の結果も上書きする。 -/
def updateBatchAttemptResult (entry : BatchAttempt) (attempt : AttemptId)
    (result : SendResult) : BatchAttempt :=
  if entry.attempt == attempt then { entry with result := some result } else entry

/-- ID が一致する全 attempt の結果を設定し、それ以外の entry は保つ。 -/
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

end Ensemble.Shared.BatchLedger
