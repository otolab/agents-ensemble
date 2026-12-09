import Ensemble.Bridges.ConductorComparison
import Ensemble.Bridges.ConductorRestoreCandidates

/-!
# 開始未観測 snapshot の局所候補

旧仮想 start / result / gate を生成する restore は inq14 で退役した。ここには caller の
明示 snapshot と比較値から作る純粋候補だけを残す。正規 state は変更しない。正規 restore の
受理、永続成功、実際の開始・結果、旧 provider の停止は保証しない。
旧名追跡のため namespace は `Ensemble.ToBe.ConductorRestore` のまま保つ。
-/

namespace Ensemble.ToBe.ConductorRestore

open Ensemble.Flow
open Ensemble.Vocabulary Ensemble.Shared.BatchLedger
open Ensemble.ToBe.ConductorCore

attribute [local simp] unknownStartIdentity unknownAttemptKey selectedUnknownBudgetInputFor recoverySelectionCandidate

/-- 比較 caller が明示する正規 state の値。実行状態を更新する owner ではない。 -/
abbrev CanonicalInput := ConductorTransitionContract.ConductorState Unit (fun _ => True) Ensemble.Vocabulary.AttemptId

/-- stop 時に保存された durable snapshot の抽象入力。 -/
structure DurableSnapshot where
  /-- snapshot を作った generation。 -/
  sourceGeneration : Nat
  canonical : CanonicalInput
  /-- caller の比較 item view。正規 inbox からの復元や保存成功を示さない。 -/
  items : Ensemble.Vocabulary.EventId → Option Item
  selection : Ensemble.ToBe.ConductorCore.Selection
  members : List BatchMember
  attempt : Ensemble.ToBe.ConductorCore.AttemptId
  /-- `attempt` の起点 generation。再 restore 時に同じ論理 attempt なら caller が維持する。 -/
  attemptOriginGeneration : Nat
  classification : SnapshotClass
  /-- 選択中 logical batch の予算単位数。caller の snapshot 入力であり整合は仮定しない。 -/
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
`selectedUnknown` の純粋候補。Flow event を生成せず、明示比較 item と正規 state 値を
そのまま保持する。`classification` は呼び出し側が与えた分類、`startObservation` の
unobserved はこの候補で開始観測を追加しないことを表す。実状態の lease は更新しない。
-/
structure SelectedUnknownBeforeStartBridge where
  generation : Nat
  canonical : CanonicalInput
  items : Ensemble.Vocabulary.EventId → Option Item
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

/-- count は明示正規入力から、key は外側 metadata から作る一時的な view。 -/
def SelectedUnknownBeforeStartBridge.budget (bridge : SelectedUnknownBeforeStartBridge) : RetryBudgetLedger :=
  { batch := bridge.selection.batch
    units := ConductorTransitionContract.InboxBudget.budgetLookup
      bridge.canonical.inbox.budget bridge.selection.batch
    charged := bridge.chargedUnknownAttempts }

/--
開始未観測 unknown を別 metadata として保持する旧候補 restore。
旧 `recordBatchStart` を呼ばず、Flow observation を捏造しないが、
旧 active metadata を更新せず、caller の正規 state 値をそのまま渡す純粋候補。
正規実行や live budget / 計上 key を変更しない。snapshot の永続保存や caller による
分類・budget の正しさは保証しない。
-/
def restoreSelectedUnknownBeforeStart
    (snapshot : DurableSnapshot)
    (_classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id)) :
    SelectedUnknownBeforeStartBridge :=
  { generation := snapshot.sourceGeneration + 1
    canonical := snapshot.canonical
    items := snapshot.items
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
    canonical := bridge.canonical
    items := bridge.items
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

/-- caller の正規値は丸ごと保持する。これは実行状態の更新や restore ではない。 -/
theorem beforeStartPreservesCanonicalInput
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).canonical =
      snapshot.canonical := rfl

/-- 明示された比較 item は開始未観測候補の作成で変更しない。 -/
theorem restoreSelectedUnknownBeforeStartPreservesItem
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id))
    (id : Ensemble.ToBe.ConductorCore.EventId) :
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).items id =
      snapshot.items id := by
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
theorem noBatchHistoryCannotFlowRestartRecovery
    (selection : Ensemble.ToBe.ConductorCore.Selection)
    (attempt : Ensemble.ToBe.ConductorCore.AttemptId)
    (comparison : FlowComparison)
    (noBatchHistory : comparison.batchHistory selection.batch = none) :
    ¬ ∃ obs t,
      Ensemble.Flow.BatchRecoveryStep
        (projectBatchLedgerState comparison)
        (.batchRecoverySendStarted selection.batch attempt
          (attempt + 1) .processRestartNotice) obs t := by
  rintro ⟨obs, t, hStep⟩
  cases hStep with
  | @batchRecoverySendStarted s batch record source recoveryAttempt envelope
      obs historyUnique recordPresent recordIdentity membersValid recordUnique
      sourceUnknown membersLastAttempt membersDispatched attemptFresh
      attemptFreshInFlowState coverage noticeRequired =>
      have recordExists :
          comparison.batchHistory selection.batch = some record := by
        simpa [projectBatchLedgerState] using
          recordPresent
      rw [noBatchHistory] at recordExists
      cases recordExists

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
