import Ensemble.ToBe.ConductorCore
import Ensemble.ToBe.ConductorRestoreCandidates

/-!
# 開始未観測 snapshot の局所候補

旧仮想 start / result / gate を生成する restore は inq14 で退役した。ここには純粋候補と
未開始の整合 snapshot から旧 state を更新する比較試作だけを残す。正規 restore の受理、
永続成功、実際の開始・結果、旧 provider の停止は保証しない。
-/

namespace Ensemble.ToBe.ConductorRestore

open Ensemble.Flow
open Ensemble.Vocabulary Ensemble.Shared.BatchLedger
open Ensemble.ToBe.ConductorCore

attribute [local simp] Ensemble.ToBe.ConductorCore.State.attention
  Ensemble.ToBe.ConductorCore.State.attentionAttemptId
  unknownStartIdentity unknownAttemptKey selectedUnknownBudgetInputFor recoverySelectionCandidate

/-- restore 関係で用いる conductor core state の略記。 -/
abbrev CoreState := Ensemble.ToBe.ConductorCore.State

/-- stop 時に保存された durable snapshot の抽象入力。 -/
structure DurableSnapshot where
  /-- snapshot を作った generation。 -/
  sourceGeneration : Nat
  core : CoreState
  selection : Ensemble.ToBe.ConductorCore.Selection
  members : List BatchMember
  attempt : Ensemble.ToBe.ConductorCore.AttemptId
  /-- `attempt` の起点 generation。再 restore 時に同じ論理 attempt なら caller が維持する。 -/
  attemptOriginGeneration : Nat
  classification : SnapshotClass
  /-- 選択中 logical batch の予算単位数。snapshot producer が core state と一致させる。 -/
  automaticBudgetUnits : Nat
  /-- 保守的に計上済みの attempt key。永続化の実装・保持はこのモデルの保証外。 -/
  chargedUnknownAttempts : List UnknownAttemptKey
  /-- 外部 provider 処理が残存しうることを明示する。restore relation は値を制約しない。 -/
  oldProviderMayContinue : Bool

/-- 旧 snapshot から identity 成分だけを読む。一時 view で state は更新しない。 -/
def selectedUnknownIdentity (snapshot : DurableSnapshot) : UnknownStartIdentity :=
  unknownStartIdentity snapshot.attemptOriginGeneration snapshot.selection.batch
    snapshot.members snapshot.attempt

attribute [local simp] selectedUnknownIdentity

/-- selected-unknown snapshot の logical batch と attempt から安定 key を作る。 -/
def selectedUnknownKey (snapshot : DurableSnapshot) : UnknownAttemptKey :=
  unknownAttemptKey snapshot.attemptOriginGeneration snapshot.selection.batch
    snapshot.members snapshot.attempt

/-- selected unknown snapshot が caller から受け取る batch 別の count / key ledger。 -/
def selectedUnknownBudgetInput (snapshot : DurableSnapshot) : RetryBudgetLedger :=
  selectedUnknownBudgetInputFor snapshot.selection.batch snapshot.automaticBudgetUnits
    snapshot.chargedUnknownAttempts

/-- 旧 key 補正の候補だけを返す。live ledger への適用ではない。 -/
def restoreRetryBudgetLedger (snapshot : DurableSnapshot) : RetryBudgetLedger :=
  chargeUnknownAttemptOnce (selectedUnknownBudgetInput snapshot) (selectedUnknownKey snapshot)

/-- snapshot 作成 generation が変わっても attempt 起点を保てば key は変わらない。 -/
theorem selectedUnknownKeyStableAcrossSnapshotGeneration
    (snapshot : DurableSnapshot) (nextGeneration : Nat) :
    selectedUnknownKey { snapshot with sourceGeneration := nextGeneration } =
      selectedUnknownKey snapshot := by
  rfl

/--
`selectedUnknown` の候補 bridge。Flow event を生成せず、未開始 lease を新 generation から
外しつつ、pending item と batch ledger をそのまま保つ。`classification` は呼び出し側が
unknown と判断した分類、`startObservation` は core が実際に観測した事実を表す。
-/
structure SelectedUnknownBeforeStartBridge where
  generation : Nat
  core : CoreState
  selection : Ensemble.ToBe.ConductorCore.Selection
  identity : UnknownStartIdentity
  selectionBatchMatchesIdentity : selection.batch = identity.batch
  selectionMembersMatchIdentity : selection.ids = identity.members.map (·.id)
  classification : SnapshotClass
  classificationIsSelectedUnknown : classification = .selectedUnknown
  startObservation : RestoreStartObservation
  startWasUnobserved : startObservation = .unobserved
  chargedUnknownAttempts : List UnknownAttemptKey
  oldProviderMayContinue : Bool

/-- count は core から、key は外側 metadata から作る一時的な view。 -/
def SelectedUnknownBeforeStartBridge.budget (bridge : SelectedUnknownBeforeStartBridge) : RetryBudgetLedger :=
  { batch := bridge.selection.batch
    units := bridge.core.autoSendBudgetUnits bridge.selection.batch
    charged := bridge.chargedUnknownAttempts }

/--
開始未観測 unknown を別 metadata として保持する旧候補 restore。
`recordBatchStart` / `recordBatchResult` を呼ばず、Flow observation を捏造しないが、
旧 core の active / stopped を更新する試作であり、純粋情報 helper ではない。
正規 live budget と計上 key は変更しない。snapshot の永続保存や caller による分類・budget の
正しさは前提であり、保証しない。
-/
def restoreSelectedUnknownBeforeStart
    (snapshot : DurableSnapshot)
    (_classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id)) :
    SelectedUnknownBeforeStartBridge :=
  { generation := snapshot.sourceGeneration + 1
    core := { snapshot.core with activeMetadata := none, stopped := false }
    selection := snapshot.selection
    identity := selectedUnknownIdentity snapshot
    selectionBatchMatchesIdentity := rfl
    selectionMembersMatchIdentity := membersMatch
    classification := .selectedUnknown
    classificationIsSelectedUnknown := rfl
    startObservation := .unobserved
    startWasUnobserved := rfl
    chargedUnknownAttempts := snapshot.chargedUnknownAttempts
    oldProviderMayContinue := snapshot.oldProviderMayContinue }

/--
復元後に同じ unknown が再 crash した場合の snapshot 候補。
attempt identity と計上済み key / units は caller が一緒に保存・復元する。
-/
def snapshotSelectedUnknownBeforeStartBridge
    (bridge : SelectedUnknownBeforeStartBridge) : DurableSnapshot :=
  { sourceGeneration := bridge.generation
    core := { bridge.core with stopped := true }
    selection := bridge.selection
    members := bridge.identity.members
    attempt := bridge.identity.attempt
    attemptOriginGeneration := bridge.identity.originGeneration
    classification := bridge.classification
    automaticBudgetUnits := bridge.budget.units
    chargedUnknownAttempts := bridge.budget.charged
    oldProviderMayContinue := bridge.oldProviderMayContinue }

/-- caller が同じ identity と ledger を復元したときの次世代 bridge。 -/
def restoreSelectedUnknownBeforeStartAgain
    (bridge : SelectedUnknownBeforeStartBridge) : SelectedUnknownBeforeStartBridge :=
  restoreSelectedUnknownBeforeStart
    (snapshotSelectedUnknownBeforeStartBridge bridge)
    bridge.classificationIsSelectedUnknown
    bridge.selectionMembersMatchIdentity

/-- pending item は開始未観測 bridge の作成で dispatched に変わらない。 -/
theorem restoreSelectedUnknownBeforeStartPreservesItem
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id))
    (id : Ensemble.ToBe.ConductorCore.EventId) :
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).core.items id =
      snapshot.core.items id := by
  simp [restoreSelectedUnknownBeforeStart]

/-- 開始未観測 bridge は既存 batch history と send result を書き換えない。 -/
theorem restoreSelectedUnknownBeforeStartPreservesBatchLedger
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).core.batchHistory =
        snapshot.core.batchHistory ∧
      (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).core.sendResults =
        snapshot.core.sendResults ∧
      (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).core.lastAttempt =
        snapshot.core.lastAttempt := by
  simp [restoreSelectedUnknownBeforeStart]

/-- 呼び出し側の selected-unknown 分類は start observation を生成しない。 -/
theorem restoreSelectedUnknownBeforeStartKeepsObservationAbsent
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).classification =
        .selectedUnknown ∧
      (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).startObservation =
        .unobserved := by
  simp [restoreSelectedUnknownBeforeStart]

/-- bridge の attempt identity と budget key は別 field だが、元 tuple を保つ。 -/
theorem restoreSelectedUnknownBeforeStartPreservesIdentity
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).identity =
      { originGeneration := snapshot.attemptOriginGeneration
        batch := snapshot.selection.batch
        members := snapshot.members
        attempt := snapshot.attempt } ∧
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).identity.budgetKey =
      selectedUnknownKey snapshot := by
  constructor <;> rfl

/--
batch history がない selected-unknown bridge からは、現行 Flow の restart recovery event を
開始できない。Flow は直近 unknown attempt の履歴と dispatched member を要求する。
-/
theorem selectedUnknownBeforeStartCannotFlowRestartRecovery
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id))
    (noBatchHistory :
      snapshot.core.batchHistory snapshot.selection.batch = none) :
    ¬ ∃ obs t,
      Ensemble.Flow.BatchRecoveryStep
        (projectBatchLedgerState
          (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).core)
        (.batchRecoverySendStarted snapshot.selection.batch snapshot.attempt
          (snapshot.attempt + 1) .processRestartNotice) obs t := by
  rintro ⟨obs, t, hStep⟩
  cases hStep with
  | @batchRecoverySendStarted s batch record source recoveryAttempt envelope
      obs historyUnique recordPresent recordIdentity membersValid recordUnique
      sourceUnknown membersLastAttempt membersDispatched attemptFresh
      attemptFreshInFlowState coverage noticeRequired =>
      have recordExists :
          snapshot.core.batchHistory snapshot.selection.batch = some record := by
        simpa [restoreSelectedUnknownBeforeStart, projectBatchLedgerState] using
          recordPresent
      rw [noBatchHistory] at recordExists
      cases recordExists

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

/-- batch result の ledger 更新は次の attempt ID を進めない。 -/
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

/--
bridge を次の crash snapshot に写しても origin generation 由来の計上 key は変わらない。
これは caller が identity と ledger を同じ tuple で引き継いだ場合のモデル内性質。
-/
theorem selectedUnknownBeforeStartKeyStableAcrossRecrash
    (bridge : SelectedUnknownBeforeStartBridge) :
    selectedUnknownKey (snapshotSelectedUnknownBeforeStartBridge bridge) =
      bridge.identity.budgetKey := by
  simp [snapshotSelectedUnknownBeforeStartBridge, selectedUnknownKey,
    UnknownStartIdentity.budgetKey, bridge.selectionBatchMatchesIdentity]

/-- 再 snapshot と before-start 候補は count / keys を変更しない。 -/
theorem restoreSelectedUnknownBeforeStartAgainPreservesLedgerView
    (bridge : SelectedUnknownBeforeStartBridge) :
    (restoreSelectedUnknownBeforeStartAgain bridge).identity.budgetKey =
        bridge.identity.budgetKey ∧
      (restoreSelectedUnknownBeforeStartAgain bridge).budget.units = bridge.budget.units ∧
      (restoreSelectedUnknownBeforeStartAgain bridge).budget.charged =
        bridge.budget.charged ∧
      (restoreSelectedUnknownBeforeStartAgain bridge).startObservation = .unobserved := by
  refine ⟨?_, rfl, rfl, rfl⟩
  simp [restoreSelectedUnknownBeforeStartAgain, restoreSelectedUnknownBeforeStart,
    snapshotSelectedUnknownBeforeStartBridge, UnknownStartIdentity.budgetKey,
    bridge.selectionBatchMatchesIdentity]

end Ensemble.ToBe.ConductorRestore
