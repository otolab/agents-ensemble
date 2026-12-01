import Ensemble.ToBe.ConductorCore

/-!
# 停止 snapshot と新 generation の抽象 restore

このモデルは durable store の実装・commit 成功を表さない。snapshot に保存された内容と
分類から restore 後の core state を構成し、その関係の帰結だけを証明する。
選択後に invocation の有無が分からない場合の `selectedUnknown` は明示的な分類条件であり、
旧 provider 処理が停止したとは仮定しない。
-/

namespace Ensemble.ToBe.ConductorRestore

open Ensemble.Flow
open Ensemble.ToBe.ConductorCore

abbrev CoreState := Ensemble.ToBe.ConductorCore.State

/-- snapshot 上で区別する送信・結果の分類。 -/
inductive SnapshotClass where
  | unselected
  | selectedUnknown
  | startedUnknown
  | knownNotInvoked
  | acknowledged
  | failed
  deriving DecidableEq

/-- stop 時に保存された durable snapshot の抽象入力。 -/
structure DurableSnapshot where
  sourceGeneration : Nat
  core : CoreState
  selection : Ensemble.ToBe.ConductorCore.Selection
  members : List BatchMember
  attempt : Ensemble.ToBe.ConductorCore.AttemptId
  classification : SnapshotClass
  automaticBudgetUnits : Nat
  /-- 外部 provider 処理が残存しうることを明示する。restore relation は値を制約しない。 -/
  oldProviderMayContinue : Bool

/-- 再起動後の generation と復元された core state。budget は Flow state と別に保持する。 -/
structure RestoredGeneration where
  generation : Nat
  core : CoreState
  automaticBudgetUnits : Nat

/--
一つの世代で選択した logical batch attempt の識別子。restore 後もこの key を保持すれば、
同じ不確定 attempt を再び読み込んだときに retry budget を重ねて加算しない。
これは保存形式や実装済み保証を表すものではない。
-/
structure UnknownAttemptKey where
  sourceGeneration : Nat
  batch : BatchId
  members : List BatchMember
  attempt : Ensemble.ToBe.ConductorCore.AttemptId
  deriving DecidableEq

/-- 不確定 attempt の計上済み key を併せて持つ、restore 候補の budget ledger。 -/
structure RetryBudgetLedger where
  units : Nat
  charged : List UnknownAttemptKey
  deriving DecidableEq

/--
invocation 有無が不明な同一 logical attempt は一度だけ計上する候補関数。
`charged` の永続保存はこの定義の前提であり、Lean model はそれを保証しない。
-/
def chargeUnknownAttemptOnce
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey) : RetryBudgetLedger :=
  if key ∈ ledger.charged then ledger
  else { units := ledger.units + 1, charged := key :: ledger.charged }

/-- 同じ snapshot / attempt を繰り返し restore しても、計上済み key なら加算しない。 -/
theorem chargeUnknownAttemptOnce_idempotent
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey) :
    chargeUnknownAttemptOnce (chargeUnknownAttemptOnce ledger key) key =
      chargeUnknownAttemptOnce ledger key := by
  by_cases hCharged : key ∈ ledger.charged <;>
    simp [chargeUnknownAttemptOnce, hCharged]

/-- 未計上の unknown attempt は、最初の分類でちょうど一単位を加える。 -/
theorem chargeUnknownAttemptOnce_addsOne
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey)
    (hUncharged : key ∉ ledger.charged) :
    (chargeUnknownAttemptOnce ledger key).units = ledger.units + 1 := by
  simp [chargeUnknownAttemptOnce, hUncharged]

/--
選択済みだが `sendStarted` を受け取る前に停止した batch を、保守的 unknown として復元する
抽象規則。履歴には同じ batch / member / attempt を残し、送信結果を unknown と記録する。
これは core の既存 reducer event ではなく、snapshot 解釈の候補である。特に
`recordBatchStart` による dispatched 化は、実際の `sendStarted` 観測を伴わないため、
Flow の観測・状態対応としては未承認・未証明の試作に留める。
-/
def restoreSelectedUnknown
    (snapshot : DurableSnapshot) : RestoredGeneration :=
  let started :=
    Ensemble.ToBe.ConductorCore.recordBatchStart
      snapshot.core snapshot.selection snapshot.attempt
  let unknown :=
    Ensemble.ToBe.ConductorCore.recordBatchResult
      started snapshot.selection.batch snapshot.attempt .unknown
  { generation := snapshot.sourceGeneration + 1
    core :=
      { unknown with
        active := none
        attention := true
        stopped := false
        autoSendBudgetUnits := snapshot.core.autoSendBudgetUnits + 1
        sendResults := fun query =>
          if query = snapshot.attempt then some .unknown
          else unknown.sendResults query }
    automaticBudgetUnits := snapshot.automaticBudgetUnits + 1 }

/-- ledger の記録・unknown 化は新 generation の attempt allocator を進めない。 -/
theorem recordBatchStartPreservesNextAttempt
    (s : CoreState) (selection : Selection)
    (attempt : Ensemble.ToBe.ConductorCore.AttemptId) :
    (Ensemble.ToBe.ConductorCore.recordBatchStart s selection attempt).nextAttempt =
      s.nextAttempt := by
  cases hCause : selection.cause with
  | scheduled =>
      simp [Ensemble.ToBe.ConductorCore.recordBatchStart, hCause,
        Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesNextAttempt,
        Ensemble.ToBe.ConductorCore.markDispatched_preserves_nextAttempt]
  | restartRecovery =>
      cases hSource : selection.sourceAttempt with
      | none =>
          simp [Ensemble.ToBe.ConductorCore.recordBatchStart, hCause, hSource]
      | some source =>
          cases hRecord : s.batchHistory selection.batch with
          | none =>
              simp [Ensemble.ToBe.ConductorCore.recordBatchStart,
                hCause, hSource, hRecord]
          | some record =>
              simp [Ensemble.ToBe.ConductorCore.recordBatchStart,
                hCause, hSource, hRecord,
                Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesNextAttempt]
  | operatorResend =>
      cases hSource : selection.sourceAttempt with
      | none =>
          simp [Ensemble.ToBe.ConductorCore.recordBatchStart, hCause, hSource]
      | some source =>
          cases hRecord : s.batchHistory selection.batch with
          | none =>
              simp [Ensemble.ToBe.ConductorCore.recordBatchStart,
                hCause, hSource, hRecord]
          | some record =>
              simp [Ensemble.ToBe.ConductorCore.recordBatchStart,
                hCause, hSource, hRecord,
                Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesNextAttempt]

theorem recordBatchResultPreservesNextAttempt
    (s : CoreState) (batch : BatchId)
    (attempt : Ensemble.ToBe.ConductorCore.AttemptId) (result : SendResult) :
    (Ensemble.ToBe.ConductorCore.recordBatchResult s batch attempt result).nextAttempt =
      s.nextAttempt := by
  cases hRecord : s.batchHistory batch <;>
    simp [Ensemble.ToBe.ConductorCore.recordBatchResult, hRecord]

/-- unknown 結果の記録は completed attempt 集合を変えない。 -/
theorem recordBatchResultUnknownPreservesCompleted
    (s : CoreState) (batch : BatchId)
    (attempt : Ensemble.ToBe.ConductorCore.AttemptId) :
    (Ensemble.ToBe.ConductorCore.recordBatchResult s batch attempt .unknown).completed =
      s.completed := by
  cases hRecord : s.batchHistory batch <;>
    simp [Ensemble.ToBe.ConductorCore.recordBatchResult, hRecord]

/-- batch start の ledger 更新は completed attempt 集合を変えない。 -/
theorem recordBatchStartPreservesCompleted
    (s : CoreState) (selection : Selection)
    (attempt : Ensemble.ToBe.ConductorCore.AttemptId) :
    (Ensemble.ToBe.ConductorCore.recordBatchStart s selection attempt).completed =
      s.completed := by
  cases hCause : selection.cause with
  | scheduled =>
      simp [Ensemble.ToBe.ConductorCore.recordBatchStart, hCause,
        Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesCompleted,
        Ensemble.ToBe.ConductorCore.markDispatched_preserves_completed]
  | restartRecovery =>
      cases hSource : selection.sourceAttempt with
      | none =>
          simp [Ensemble.ToBe.ConductorCore.recordBatchStart, hCause, hSource]
      | some source =>
          cases hRecord : s.batchHistory selection.batch with
          | none =>
              simp [Ensemble.ToBe.ConductorCore.recordBatchStart,
                hCause, hSource, hRecord]
          | some record =>
              simp [Ensemble.ToBe.ConductorCore.recordBatchStart,
                hCause, hSource, hRecord,
                Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesCompleted]
  | operatorResend =>
      cases hSource : selection.sourceAttempt with
      | none =>
          simp [Ensemble.ToBe.ConductorCore.recordBatchStart, hCause, hSource]
      | some source =>
          cases hRecord : s.batchHistory selection.batch with
          | none =>
              simp [Ensemble.ToBe.ConductorCore.recordBatchStart,
                hCause, hSource, hRecord]
          | some record =>
              simp [Ensemble.ToBe.ConductorCore.recordBatchStart,
                hCause, hSource, hRecord,
                Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesCompleted]

theorem restoreSelectedUnknownPreservesNextAttempt
    (snapshot : DurableSnapshot) :
    (restoreSelectedUnknown snapshot).core.nextAttempt =
      snapshot.core.nextAttempt := by
  change
    (Ensemble.ToBe.ConductorCore.recordBatchResult
      (Ensemble.ToBe.ConductorCore.recordBatchStart
        snapshot.core snapshot.selection snapshot.attempt)
      snapshot.selection.batch snapshot.attempt .unknown).nextAttempt =
        snapshot.core.nextAttempt
  calc
    _ = (Ensemble.ToBe.ConductorCore.recordBatchStart
        snapshot.core snapshot.selection snapshot.attempt).nextAttempt :=
      recordBatchResultPreservesNextAttempt _ _ _ _
    _ = snapshot.core.nextAttempt :=
      recordBatchStartPreservesNextAttempt _ _ _

/-- unknown 復元は completed attempt 集合をそのまま新 generation へ写す。 -/
theorem restoreSelectedUnknownPreservesCompleted
    (snapshot : DurableSnapshot) :
    (restoreSelectedUnknown snapshot).core.completed = snapshot.core.completed := by
  change
    (Ensemble.ToBe.ConductorCore.recordBatchResult
      (Ensemble.ToBe.ConductorCore.recordBatchStart
        snapshot.core snapshot.selection snapshot.attempt)
      snapshot.selection.batch snapshot.attempt .unknown).completed =
        snapshot.core.completed
  rw [recordBatchResultUnknownPreservesCompleted]
  exact recordBatchStartPreservesCompleted _ _ _

/--
`RestoreRel`: stopped core の selection が snapshot に分類され、新 generation には lease を
持ち越さず、batch identity・members・attempt を unknown として再構成し、ADR 0091 の
保守的な budget unit を一つ加える関係。`Eligible` や復旧 dispatch は前提にしない。
-/
structure RestoreRel (snapshot : DurableSnapshot) (restored : RestoredGeneration) : Prop where
  classification : snapshot.classification = .selectedUnknown
  stopped : snapshot.core.stopped = true
  oldLease :
    snapshot.core.active =
      some (.send snapshot.attempt snapshot.selection false)
  scheduled : snapshot.selection.cause = .scheduled
  noSourceAttempt : snapshot.selection.sourceAttempt = none
  noPriorBatch : snapshot.core.batchHistory snapshot.selection.batch = none
  idsNonempty : snapshot.selection.ids ≠ []
  membersValid : ValidBatchMembers snapshot.members
  idsMatch : snapshot.selection.ids = snapshot.members.map (·.id)
  selectionMembersMatch :
    Ensemble.ToBe.ConductorCore.selectionMembers snapshot.core snapshot.selection =
      snapshot.members
  membersPending : ∀ member, member ∈ snapshot.members →
    snapshot.core.items member.id = some ⟨member.kind, .pending⟩
  selectedAttemptFresh : ¬ snapshot.core.completed snapshot.attempt
  nextAttemptFresh : ¬ snapshot.core.completed (snapshot.attempt + 1)
  nextAttemptAfterSelection : snapshot.core.nextAttempt = snapshot.attempt + 1
  newGeneration : restored.generation = snapshot.sourceGeneration + 1
  conservativeBudget : restored.automaticBudgetUnits =
    snapshot.automaticBudgetUnits + 1
  coreBudgetMatches : restored.core.autoSendBudgetUnits =
    restored.automaticBudgetUnits
  restoredState : restored = restoreSelectedUnknown snapshot

/-- restore relation は旧 provider が停止したという前提を含まない。 -/
theorem restoreRelDoesNotAssumeOldProviderStopped
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (_hRestore : RestoreRel snapshot restored) :
    snapshot.oldProviderMayContinue = true ∨
      snapshot.oldProviderMayContinue = false := by
  cases snapshot.oldProviderMayContinue <;> simp

/-- restore は新 generation の lease を解放し、停止 gate を新 process state へ持ち越さない。 -/
theorem restoreRelResetsGenerationLease
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    restored.generation = snapshot.sourceGeneration + 1 ∧
      restored.core.active = none ∧ restored.core.stopped = false := by
  rw [hRestore.restoredState]
  simp [restoreSelectedUnknown]

/-- restore relation の unknown classification で ADR 0091 の core budget が一単位進む。 -/
theorem restoreRelConservativelyIncrementsCoreBudget
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    restored.core.autoSendBudgetUnits =
      snapshot.core.autoSendBudgetUnits + 1 := by
  rw [hRestore.restoredState]
  simp [restoreSelectedUnknown]

/--
restore は元の batch ID / ordered member list / attempt を保持し、明示された
`selectedUnknown` 分類を Flow batch ledger の unknown attempt として表す。
-/
theorem restoreRelPreservesBatchAndUnknownAttempt
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    ∃ record,
      restored.core.batchHistory snapshot.selection.batch = some record ∧
      record.id = snapshot.selection.batch ∧
      record.members = snapshot.members ∧
      record.attempts =
        [{ attempt := snapshot.attempt, origin := .initialSend,
            result := some .unknown }] := by
  rw [hRestore.restoredState]
  refine ⟨
    { id := snapshot.selection.batch
      members := snapshot.members
      attempts :=
        [{ attempt := snapshot.attempt, origin := .initialSend,
            result := some .unknown }] },
    ?_, rfl, rfl, rfl⟩
  simp [restoreSelectedUnknown, Ensemble.ToBe.ConductorCore.recordBatchResult,
    Ensemble.ToBe.ConductorCore.recordBatchStart, hRestore.scheduled,
    hRestore.selectionMembersMatch,
    Ensemble.Flow.setBatchRecord, Ensemble.Flow.recordBatchResult,
    Ensemble.Flow.updateBatchAttemptResult]

/-- recovery request は同じ batch と同じ ordered item ID を使う。 -/
def recoverySelection (snapshot : DurableSnapshot) :
    Ensemble.ToBe.ConductorCore.Selection :=
  ⟨snapshot.selection.ids, .restartRecovery, snapshot.selection.batch,
    some snapshot.attempt⟩

/-- attention は復元時に残し、明示的な既存操作 `recoveryContinue` が解除する。 -/
theorem restoredUnknownRecoveryContinueClearsAttention
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    (step restored.core (.operation .recoveryContinue)).1.attention = false := by
  rw [hRestore.restoredState]
  simp [restoreSelectedUnknown, step]

/--
任意の `RestoreRel` snapshot の全 member は、同じ ID / kind の dispatched item として
復元され、全員に同じ元 attempt が残る。provider の停止や実送信はこの state fact に含まれない。
-/
theorem restoreRelPreservesEveryBatchMember
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    ∀ member, member ∈ snapshot.members →
      restored.core.items member.id = some ⟨member.kind, .dispatched⟩ ∧
        restored.core.lastAttempt member.id = some snapshot.attempt := by
  intro member hMember
  have hInIds : member.id ∈ snapshot.selection.ids := by
    rw [hRestore.idsMatch]
    exact List.mem_map.mpr ⟨member, hMember, rfl⟩
  have hPending := hRestore.membersPending member hMember
  have hIdsNodup : snapshot.selection.ids.Nodup := by
    rw [hRestore.idsMatch]
    exact hRestore.membersValid.2
  have hMarked :=
    Ensemble.ToBe.ConductorCore.markDispatchedMarksListed
      snapshot.core snapshot.selection.ids snapshot.attempt member.id member.kind
      hIdsNodup hInIds hPending
  rw [hRestore.restoredState]
  constructor
  · simpa [restoreSelectedUnknown, Ensemble.ToBe.ConductorCore.recordBatchResult,
      Ensemble.ToBe.ConductorCore.recordBatchStart, hRestore.scheduled,
      hRestore.noPriorBatch, Ensemble.Flow.setBatchRecord,
      Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesItems] using hMarked.1
  · simpa [restoreSelectedUnknown, Ensemble.ToBe.ConductorCore.recordBatchResult,
      Ensemble.ToBe.ConductorCore.recordBatchStart, hRestore.scheduled,
      hRestore.noPriorBatch, Ensemble.Flow.setBatchRecord,
      Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesLastAttempt] using hMarked.2

/--
RestoreRel の任意の対象 state で availability が戻り、保守的 budget が閾値未満なら、
明示的な recoveryContinue 後に同一 batch を自動 recovery に選べる。Eligibility は結論として導く。
-/
theorem restoreRelRecoverySelectionEligible
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored)
    (hAvailable : restored.core.available = true)
    (hBelowThreshold : restored.core.autoSendBudgetUnits < 3) :
    selectionEligible
      (step restored.core (.operation .recoveryContinue)).1
      (recoverySelection snapshot) = true := by
  have hRestoreFixed : RestoreRel snapshot (restoreSelectedUnknown snapshot) := by
    rw [← hRestore.restoredState]
    exact hRestore
  rw [hRestore.restoredState] at hAvailable hBelowThreshold ⊢
  have hAttemptFresh :
      ¬ (restoreSelectedUnknown snapshot).core.completed
        (restoreSelectedUnknown snapshot).core.nextAttempt := by
    rw [restoreSelectedUnknownPreservesCompleted,
      restoreSelectedUnknownPreservesNextAttempt,
      hRestoreFixed.nextAttemptAfterSelection]
    exact hRestoreFixed.nextAttemptFresh
  have hSourceFresh :
      ¬ (restoreSelectedUnknown snapshot).core.completed snapshot.attempt := by
    rw [restoreSelectedUnknownPreservesCompleted]
    exact hRestoreFixed.selectedAttemptFresh
  have hActiveNone :
      (restoreSelectedUnknown snapshot).core.active = none := by
    simp [restoreSelectedUnknown]
  have hStoppedFalse :
      (restoreSelectedUnknown snapshot).core.stopped = false := by
    simp [restoreSelectedUnknown]
  obtain ⟨record, hRecordPresent, hRecordId, hRecordMembers, hRecordAttempts⟩ :=
    restoreRelPreservesBatchAndUnknownAttempt snapshot
      (restoreSelectedUnknown snapshot) hRestoreFixed
  have hMemberFacts :
      ∀ member, member ∈ snapshot.members →
        (restoreSelectedUnknown snapshot).core.items member.id =
            some ⟨member.kind, .dispatched⟩ ∧
          (restoreSelectedUnknown snapshot).core.lastAttempt member.id =
            some snapshot.attempt := by
    intro member hMember
    exact restoreRelPreservesEveryBatchMember snapshot
      (restoreSelectedUnknown snapshot) hRestoreFixed member hMember
  have hRecoveryContinue :
      (step (restoreSelectedUnknown snapshot).core
        (.operation .recoveryContinue)).1 =
        { (restoreSelectedUnknown snapshot).core with attention := false } := by
    simp [step, restoreSelectedUnknown]
  rw [hRecoveryContinue]
  simp [
    recoverySelection,
    selectionEligible,
    batchRecoverySelectionEligible,
    batchSourceEligible,
    hAvailable,
    hBelowThreshold,
    hAttemptFresh,
    hSourceFresh,
    hRestoreFixed.idsMatch,
    hRestoreFixed.membersValid.2,
    hRestoreFixed.membersValid.1,
    hRecordPresent,
    hRecordId,
    hRecordMembers,
    hRecordAttempts,
    hActiveNone,
    hStoppedFalse
  ]
  intro member hMember
  exact hMemberFacts member hMember

/--
RestoreRel の任意 state について、availability と閾値未満を条件に、同じ batch / source attempt の
recovery selection から matching sendStarted までの有限 core path が存在する。
実行層がその event を返す保証や provider の結果は含まない。
-/
theorem restoreRelConditionalRecoveryPathExists
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored)
    (hAvailable : restored.core.available = true)
    (hBelowThreshold : restored.core.autoSendBudgetUnits < 3) :
    ∃ final,
      CoreRun transition restored.core
        [ (.operation .recoveryContinue,
            observations (step restored.core (.operation .recoveryContinue)).2)
        , (.schedule (recoverySelection snapshot),
            observations
              (step
                (step restored.core (.operation .recoveryContinue)).1
                (.schedule (recoverySelection snapshot))).2)
        , (.sendStarted restored.core.nextAttempt,
            observations
              (step
                (step
                  (step restored.core (.operation .recoveryContinue)).1
                  (.schedule (recoverySelection snapshot))).1
                (.sendStarted restored.core.nextAttempt)).2)
        ] final ∧
      projectObservations
        (observations
          (step
            (step
              (step restored.core (.operation .recoveryContinue)).1
              (.schedule (recoverySelection snapshot))).1
            (.sendStarted restored.core.nextAttempt)).2) =
        snapshot.selection.ids.map fun id =>
          .dispatched id restored.core.nextAttempt := by
  let selection := recoverySelection snapshot
  let afterContinue := (step restored.core (.operation .recoveryContinue)).1
  let afterSchedule := (step afterContinue (.schedule selection)).1
  let attempt := restored.core.nextAttempt
  have hEligible := restoreRelRecoverySelectionEligible
    snapshot restored hRestore hAvailable hBelowThreshold
  have hEligible' : selectionEligible afterContinue selection = true := by
    simpa [afterContinue, selection] using hEligible
  have hRestoredLeaseNone :
      restored.core.active = none :=
    (restoreRelResetsGenerationLease snapshot restored hRestore).2.1
  have hContinueNextAttempt : afterContinue.nextAttempt = restored.core.nextAttempt := by
    simp [afterContinue, step, hRestoredLeaseNone]
  have hLease :
      afterSchedule.active = some (.send attempt selection false) := by
    change (step afterContinue (.schedule selection)).1.active =
      some (.send attempt selection false)
    simp [step, hEligible', hContinueNextAttempt, attempt]
  have hContinueStep :
      transition restored.core (.operation .recoveryContinue)
        (observations (step restored.core (.operation .recoveryContinue)).2)
        afterContinue := by
    simp [transition, afterContinue]
  have hScheduleStep :
      transition afterContinue (.schedule selection)
        (observations (step afterContinue (.schedule selection)).2)
        afterSchedule := by
    change transition afterContinue (.schedule selection)
      (observations (step afterContinue (.schedule selection)).2)
      (step afterContinue (.schedule selection)).1
    simp [transition, step, hEligible']
  have hStartedStep :
      transition afterSchedule (.sendStarted attempt)
        (observations (step afterSchedule (.sendStarted attempt)).2)
        (step afterSchedule (.sendStarted attempt)).1 := by
    simp [transition, step, hLease]
  refine ⟨(step afterSchedule (.sendStarted attempt)).1, ?_, ?_⟩
  · refine CoreRun.cons hContinueStep ?_
    refine CoreRun.cons hScheduleStep ?_
    exact CoreRun.cons hStartedStep (CoreRun.nil _)
  · change projectObservations
      (observations (step afterSchedule (.sendStarted attempt)).2) =
        selection.ids.map fun id => .dispatched id attempt
    have hStartedEffects :
        (step afterSchedule (.sendStarted attempt)).2 =
          Ensemble.ToBe.ConductorCore.dispatchStartedEffects
            afterSchedule selection attempt := by
      simp [step, hLease]
    rw [hStartedEffects]
    exact Ensemble.ToBe.ConductorCore.projectSendStartedBatchObservations
      afterSchedule selection attempt

/--
`selectedUnknown` に分類して復元した元 batch member は dispatched 状態であるため、
#855 `Pending` の対象とは異なる。この事実を #855 の全域 `RecoveryPossible` と混同しない。
-/
theorem restoreRelMembersAreNotPending
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    ∀ member, member ∈ snapshot.members →
      ¬ Ensemble.Flow.Pending (projectState restored.core) member.id member.kind := by
  intro member hMember hPending
  have hRestored := restoreRelPreservesEveryBatchMember snapshot restored hRestore
  obtain ⟨hDispatched, _hAttempt⟩ := hRestored member hMember
  have hFlowItem :
      (projectState restored.core).items member.id =
        some ⟨member.kind, .dispatched⟩ := by
    simpa [projectState] using hDispatched
  rw [Ensemble.Flow.Pending, hFlowItem] at hPending
  cases hPending

/-- 新 generation で元 attempt から遅れて届いた結果は、lease がない限り state stutter。 -/
theorem staleSendResultAfterRestoreIsStutter
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) (result : SendResult) :
    step restored.core (.sendResult snapshot.attempt result) = (restored.core, []) := by
  have hLeaseNone : restored.core.active = none :=
    (restoreRelResetsGenerationLease snapshot restored hRestore).2.1
  simp [step, hLeaseNone]


/-- arrival → schedule → shutdown の concrete reducer state。 -/
def stoppedSelectionWitness : CoreState :=
  Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState

/-- witness の停止 state を invocation 不明と明示分類した抽象 snapshot。 -/
def selectedUnknownWitness : DurableSnapshot where
  sourceGeneration := 0
  core := stoppedSelectionWitness
  selection := Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection
  members := [⟨7, .worker⟩]
  attempt := 0
  classification := .selectedUnknown
  automaticBudgetUnits := 0
  oldProviderMayContinue := true

/-- snapshot の集計値が既に1であっても、現試作は restore ごとにさらに1を加える。 -/
def selectedUnknownWitnessWithBudgetOne : DurableSnapshot :=
  { selectedUnknownWitness with
    core := { selectedUnknownWitness.core with autoSendBudgetUnits := 1 }
    automaticBudgetUnits := 1 }

/--
同一 logical attempt が既に計上済みかを snapshot は保持しないため、現試作の一律加算は
集計値1を2にする。1が当該 attempt の計上分なら二重計上になる。これは snapshot の
保存内容に関する実装事実ではなく、現関数の算術的な性質である。
-/
theorem restoreSelectedUnknownAddsEvenWhenSnapshotBudgetIsOne :
    (restoreSelectedUnknown selectedUnknownWitnessWithBudgetOne).automaticBudgetUnits = 2 ∧
      (restoreSelectedUnknown selectedUnknownWitnessWithBudgetOne).core.autoSendBudgetUnits = 2 := by
  simp [restoreSelectedUnknown, selectedUnknownWitnessWithBudgetOne,
    selectedUnknownWitness]

/-- witness snapshot を新 generation に写した abstract state。 -/
def restoredWitness : RestoredGeneration :=
  restoreSelectedUnknown selectedUnknownWitness

/-- 既存 core から到達する停止 prefix に対し、unknown 分類を明示すれば RestoreRel は非空。 -/
theorem selectedShutdownHasNonemptyRestoreRel :
    RestoreRel selectedUnknownWitness restoredWitness ∧
      selectedUnknownWitness.oldProviderMayContinue = true := by
  have hSelectionEligible :
      Ensemble.ToBe.ConductorCore.selectionEligible
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection = true := by
    decide
  have hAfterSelection :
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterSelection =
        { Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival with
          active := some (.send 0
            Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection false)
          nextAttempt := 1 } := by
    simp only [Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterSelection,
      Ensemble.ToBe.ConductorCore.step]
    split
    · rfl
    · simp_all
  have hStoppedShape :
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState =
        { Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival with
          active := some (.send 0
            Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection false)
          nextAttempt := 1
          stopped := true } := by
    unfold Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState
    rw [hAfterSelection]
    simp [Ensemble.ToBe.ConductorCore.step]
  have hStoppedFacts :=
    Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedStateFacts
  constructor
  · constructor
    · rfl
    · change
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState.stopped = true
      exact hStoppedFacts.1
    · change
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState.active =
          some (.send 0
            Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection false)
      exact hStoppedFacts.2.1
    · rfl
    · rfl
    · change
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState.batchHistory 7 = none
      rw [hStoppedShape]
      simp [
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival,
        Ensemble.ToBe.ConductorCore.initialState,
        Ensemble.ToBe.ConductorCore.step]
    · decide
    · constructor
      · decide
      · decide
    · rfl
    · change
        Ensemble.ToBe.ConductorCore.selectionMembers
          Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState
          Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection =
          [⟨7, .worker⟩]
      rw [hStoppedShape]
      simp [
        Ensemble.ToBe.ConductorCore.selectionMembers,
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection,
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival,
        Ensemble.ToBe.ConductorCore.initialState,
        Ensemble.ToBe.ConductorCore.step]
    · intro member hMember
      simp only [selectedUnknownWitness, List.mem_singleton] at hMember
      subst member
      change
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState.items 7 =
          some ⟨.worker, .pending⟩
      exact hStoppedFacts.2.2.1
    · change
        ¬ Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState.completed 0
      rw [hStoppedShape]
      simp [Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival,
        Ensemble.ToBe.ConductorCore.initialState,
        Ensemble.ToBe.ConductorCore.step]
    · change
        ¬ Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState.completed 1
      rw [hStoppedShape]
      simp [
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival,
        Ensemble.ToBe.ConductorCore.initialState,
        Ensemble.ToBe.ConductorCore.step]
    · change
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState.nextAttempt = 1
      rw [hStoppedShape]
    · rfl
    · rfl
    · rfl
    · rfl
  · rfl

/-- restore 後に既存の recoveryContinue を受け、同一 batch の restart recovery を選ぶ state。 -/
def witnessAfterRecoveryContinue : CoreState :=
  (step restoredWitness.core (.operation .recoveryContinue)).1

/-- restore 後に選ぶ batch は元の ID / source attempt を使う。 -/
def witnessRecoverySelection : Ensemble.ToBe.ConductorCore.Selection :=
  recoverySelection selectedUnknownWitness

/-- witness の recovery selection 後に sendStarted まで進めた state。 -/
def witnessAfterRecoverySchedule : CoreState :=
  (step witnessAfterRecoveryContinue
    (.schedule witnessRecoverySelection)).1

/-- arrival → schedule → crash → snapshot → restore → batch recovery start の非空 witness。 -/
theorem selectedShutdownRestoreAndRecoveryTrace :
    CoreReachable (fun state => state = initialState) transition
        stoppedSelectionWitness ∧
      RestoreRel selectedUnknownWitness restoredWitness ∧
      CoreRun transition restoredWitness.core
        [ (.operation .recoveryContinue,
            observations (step restoredWitness.core
              (.operation .recoveryContinue)).2)
        , (.schedule witnessRecoverySelection,
            observations (step witnessAfterRecoveryContinue
              (.schedule witnessRecoverySelection)).2)
        , (.sendStarted 1,
            observations (step witnessAfterRecoverySchedule
              (.sendStarted 1)).2)
        ]
        (step witnessAfterRecoverySchedule (.sendStarted 1)).1 ∧
      flowBatchEvent witnessAfterRecoverySchedule witnessRecoverySelection 1 =
        .batchRecoverySendStarted 7 0 1 .processRestartNotice ∧
      projectObservations
        (observations (step witnessAfterRecoverySchedule (.sendStarted 1)).2) =
        [.dispatched 7 1] := by
  have hRestore := selectedShutdownHasNonemptyRestoreRel.1
  have hEligible :
      selectionEligible witnessAfterRecoveryContinue witnessRecoverySelection = true := by
    decide
  have hRestoredNextAttempt : restoredWitness.core.nextAttempt = 1 := by
    have hSourceNext : selectedUnknownWitness.core.nextAttempt = 1 := by
      simpa [selectedUnknownWitness] using hRestore.nextAttemptAfterSelection
    simpa [restoredWitness] using
      (restoreSelectedUnknownPreservesNextAttempt selectedUnknownWitness).trans
        hSourceNext
  have hRestoredLeaseNone :
      restoredWitness.core.active = none :=
    (restoreRelResetsGenerationLease selectedUnknownWitness restoredWitness hRestore).2.1
  have hAfterContinueNextAttempt : witnessAfterRecoveryContinue.nextAttempt = 1 := by
    simp [witnessAfterRecoveryContinue, step, hRestoredLeaseNone,
      hRestoredNextAttempt]
  have hStartLease :
      witnessAfterRecoverySchedule.active =
        some (.send 1 witnessRecoverySelection false) := by
    change
      (step witnessAfterRecoveryContinue
        (.schedule witnessRecoverySelection)).1.active =
          some (.send 1 witnessRecoverySelection false)
    simp [step, hEligible, hAfterContinueNextAttempt]
  have hRun :
      CoreRun transition restoredWitness.core
        [ (.operation .recoveryContinue,
            observations (step restoredWitness.core
              (.operation .recoveryContinue)).2)
        , (.schedule witnessRecoverySelection,
            observations (step witnessAfterRecoveryContinue
              (.schedule witnessRecoverySelection)).2)
        , (.sendStarted 1,
            observations (step witnessAfterRecoverySchedule
              (.sendStarted 1)).2)
        ]
        (step witnessAfterRecoverySchedule (.sendStarted 1)).1 := by
    refine CoreRun.cons (t := witnessAfterRecoveryContinue) ?_ ?_
    · simp [transition, witnessAfterRecoveryContinue]
    · refine CoreRun.cons (t := witnessAfterRecoverySchedule) ?_ ?_
      · simp [transition, witnessAfterRecoverySchedule]
      · refine CoreRun.cons ?_ (CoreRun.nil _)
        simp [transition]
  have hStoppedReachable :
      CoreReachable (fun state => state = initialState) transition
        stoppedSelectionWitness := by
    simpa [stoppedSelectionWitness] using
      recoveryPossibleProbeStoppedStateReachable
  refine ⟨hStoppedReachable, hRestore, hRun, ?_, ?_⟩
  · simp [flowBatchEvent, witnessRecoverySelection, recoverySelection,
      selectedUnknownWitness,
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection]
  · have hStarted :=
      matchingSendStartedCarriesSelectionTags
        witnessAfterRecoverySchedule 1 witnessRecoverySelection hStartLease
    simpa [witnessRecoverySelection, recoverySelection, selectedUnknownWitness,
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection] using
      hStarted.2

end Ensemble.ToBe.ConductorRestore
