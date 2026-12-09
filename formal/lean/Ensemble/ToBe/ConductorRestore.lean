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
open Ensemble.Vocabulary Ensemble.Shared.BatchLedger
open Ensemble.ToBe.ConductorCore

attribute [local simp] Ensemble.ToBe.ConductorCore.State.attention
  Ensemble.ToBe.ConductorCore.State.attentionAttemptId

/-- restore 関係で用いる conductor core state の略記。 -/
abbrev CoreState := Ensemble.ToBe.ConductorCore.State

/- 以下の gate 更新は未承認の restore 候補の内部構成に限る。
   現行 gate / ack / discard の実行入口ではない。 -/
private def candidateAddStopGate (gates : List StopGate) (gate : StopGate) : List StopGate :=
  if gate ∈ gates then gates else gates ++ [gate]

@[simp] private def candidateWithStopGates (s : CoreState) (gates : List StopGate) : CoreState :=
  { s with canonical := { s.canonical with inbox := { s.canonical.inbox with
      gates := gates.map StopGate.toGate } } }

/-- snapshot 上で区別する送信・結果の分類。 -/
inductive SnapshotClass where
  | unselected
  | selectedUnknown
  | startedUnknown
  | knownNotInvoked
  | acknowledged
  | failed
  deriving DecidableEq

/--
logical batch を構成する同じ member と同じ attempt の予算計上 key。
core の attempt allocator が restore をまたいで identity を保つ抽象条件の下で使う。
-/
structure UnknownAttemptKey where
  /-- attempt が最初に選ばれた generation。restore 後も同じ attempt なら値を維持する。 -/
  originGeneration : Nat
  batch : BatchId
  members : List BatchMember
  attempt : Ensemble.ToBe.ConductorCore.AttemptId
  deriving DecidableEq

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

/-- 再起動後の generation と復元された core state。budget は Flow state と別に保持する。 -/
structure RestoredGeneration where
  generation : Nat
  core : CoreState
  /-- 同じ未確定 attempt を再 restore する間、caller が保持すべき起点 generation。 -/
  attemptOriginGeneration : Nat
  /-- budget reader が参照する選択中 logical batch。 -/
  selectedBatch : BatchId
  /-- restore 後にも引き継ぐ計上済み attempt key。永続保持を保証しない。 -/
  chargedUnknownAttempts : List UnknownAttemptKey

/-- live count は core の有限台帳にのみある。 -/
def RestoredGeneration.automaticBudgetUnits (restored : RestoredGeneration) : Nat :=
  restored.core.autoSendBudgetUnits restored.selectedBatch

/-- 不確定 attempt の計上済み key を併せて持つ、restore 候補の budget ledger。 -/
structure RetryBudgetLedger where
  /-- この ledger が数える logical batch。 -/
  batch : BatchId
  units : Nat
  charged : List UnknownAttemptKey
  deriving DecidableEq

/-- 計上 key は重複せず ledger の batch に属し、各 key 分の unit が count に含まれる。 -/
def RetryBudgetLedger.KeysConsistent (ledger : RetryBudgetLedger) : Prop :=
  ledger.charged.Nodup ∧
    (∀ key, key ∈ ledger.charged → key.batch = ledger.batch) ∧
    ledger.charged.length ≤ ledger.units

/--
invocation 有無が不明な同一 logical attempt は一度だけ計上する候補関数。
`charged` の永続保存はこの定義の前提であり、Lean model はそれを保証しない。
-/
def chargeUnknownAttemptOnce
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey) : RetryBudgetLedger :=
  if key.batch ≠ ledger.batch then ledger
  else if key ∈ ledger.charged then ledger
  else { ledger with units := ledger.units + 1, charged := key :: ledger.charged }

/-- selected-unknown snapshot の logical batch と attempt から安定 key を作る。 -/
def selectedUnknownKey (snapshot : DurableSnapshot) : UnknownAttemptKey :=
  ⟨snapshot.attemptOriginGeneration, snapshot.selection.batch,
    snapshot.members, snapshot.attempt⟩

/-- selected unknown snapshot が caller から受け取る batch 別の count / key ledger。 -/
def selectedUnknownBudgetInput (snapshot : DurableSnapshot) : RetryBudgetLedger :=
  { batch := snapshot.selection.batch
    units := snapshot.automaticBudgetUnits
    charged := snapshot.chargedUnknownAttempts }

/-- snapshot の batch 別予算と計上済み key から unknown attempt を一度だけ計上する。 -/
def restoreRetryBudgetLedger (snapshot : DurableSnapshot) : RetryBudgetLedger :=
  chargeUnknownAttemptOnce (selectedUnknownBudgetInput snapshot) (selectedUnknownKey snapshot)

/-- 同じ snapshot / attempt を繰り返し restore しても、計上済み key なら加算しない。 -/
theorem chargeUnknownAttemptOnce_idempotent
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey) :
    chargeUnknownAttemptOnce (chargeUnknownAttemptOnce ledger key) key =
      chargeUnknownAttemptOnce ledger key := by
  by_cases hBatch : key.batch = ledger.batch
  · by_cases hCharged : key ∈ ledger.charged
    · simp [chargeUnknownAttemptOnce, hBatch, hCharged]
    · simp [chargeUnknownAttemptOnce, hBatch, hCharged]
  · simp [chargeUnknownAttemptOnce, hBatch]

/-- 未計上の unknown attempt は、最初の分類でちょうど一単位を加える。 -/
theorem chargeUnknownAttemptOnce_addsOne
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey)
    (hBatch : key.batch = ledger.batch)
    (hUncharged : key ∉ ledger.charged) :
    (chargeUnknownAttemptOnce ledger key).units = ledger.units + 1 := by
  simp [chargeUnknownAttemptOnce, hBatch, hUncharged]

/-- 対応 batch の unknown attempt は restore ledger に計上済み key として残る。 -/
theorem chargeUnknownAttemptOnce_containsKey
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey)
    (hBatch : key.batch = ledger.batch) :
    key ∈ (chargeUnknownAttemptOnce ledger key).charged := by
  by_cases hCharged : key ∈ ledger.charged
  · simp [chargeUnknownAttemptOnce, hBatch, hCharged]
  · simp [chargeUnknownAttemptOnce, hBatch, hCharged]

/-- 別 batch の unknown key はこの batch の budget ledger を変更しない。 -/
theorem chargeUnknownAttemptOnce_preservesOtherBatch
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey)
    (hBatch : key.batch ≠ ledger.batch) :
    chargeUnknownAttemptOnce ledger key = ledger := by
  simp [chargeUnknownAttemptOnce, hBatch]

/-- ledger の key/count 整合条件は、対応 batch の unknown key を一度計上しても保たれる。 -/
theorem chargeUnknownAttemptOnce_preservesKeysConsistent
    (ledger : RetryBudgetLedger) (key : UnknownAttemptKey)
    (consistent : ledger.KeysConsistent)
    (sameBatch : key.batch = ledger.batch) :
    (chargeUnknownAttemptOnce ledger key).KeysConsistent := by
  rcases consistent with ⟨keysUnique, keysMatchBatch, countCoversKeys⟩
  by_cases alreadyCharged : key ∈ ledger.charged
  · simpa [RetryBudgetLedger.KeysConsistent, chargeUnknownAttemptOnce,
      sameBatch, alreadyCharged] using
      (show ledger.KeysConsistent from ⟨keysUnique, keysMatchBatch, countCoversKeys⟩)
  · have chargeEq :
        chargeUnknownAttemptOnce ledger key =
          { ledger with units := ledger.units + 1, charged := key :: ledger.charged } := by
      simp [chargeUnknownAttemptOnce, sameBatch, alreadyCharged]
    rw [chargeEq]
    refine ⟨List.nodup_cons.mpr ⟨alreadyCharged, keysUnique⟩, ?_, ?_⟩
    · intro candidate candidatePresent
      simp only [List.mem_cons] at candidatePresent
      rcases candidatePresent with rfl | candidatePresent
      · exact sameBatch
      · exact keysMatchBatch candidate candidatePresent
    · simp only [List.length_cons]
      omega

/-- snapshot 作成 generation が変わっても attempt 起点を保てば key は変わらない。 -/
theorem selectedUnknownKeyStableAcrossSnapshotGeneration
    (snapshot : DurableSnapshot) (nextGeneration : Nat) :
    selectedUnknownKey { snapshot with sourceGeneration := nextGeneration } =
      selectedUnknownKey snapshot := by
  rfl

/-- send-start を観測したかどうか。invocation の不確定分類とは別に保持する。 -/
inductive RestoreStartObservation where
  | unobserved
  | observed
  deriving DecidableEq

/-- batch と ordered members、attempt 起点を保つ世代間の attempt identity。 -/
structure UnknownStartIdentity where
  originGeneration : Nat
  batch : BatchId
  members : List BatchMember
  attempt : Ensemble.ToBe.ConductorCore.AttemptId
  deriving DecidableEq

/-- attempt identity から retry budget の計上 key を作る。両者の格納先は別に保つ。 -/
def UnknownStartIdentity.budgetKey (identity : UnknownStartIdentity) : UnknownAttemptKey :=
  ⟨identity.originGeneration, identity.batch, identity.members, identity.attempt⟩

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
開始未観測 unknown を別 metadata として保持する候補 restore。
`recordBatchStart` / `recordBatchResult` を呼ばず、Flow observation を捏造しない。
snapshot の永続保存や caller による分類・budget の正しさは前提であり、保証しない。
-/
def restoreSelectedUnknownBeforeStart
    (snapshot : DurableSnapshot)
    (_classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id)) :
    SelectedUnknownBeforeStartBridge :=
  let budget := restoreRetryBudgetLedger snapshot
  { generation := snapshot.sourceGeneration + 1
    core :=
      { snapshot.core with
        activeMetadata := none
        stopped := false
        canonical := { snapshot.core.canonical with inbox := { snapshot.core.canonical.inbox with
          budget := ConductorTransitionContract.InboxBudget.budgetSet
            snapshot.core.canonical.inbox.budget snapshot.selection.batch budget.units } } }
    selection := snapshot.selection
    identity :=
      { originGeneration := snapshot.attemptOriginGeneration
        batch := snapshot.selection.batch
        members := snapshot.members
        attempt := snapshot.attempt }
    selectionBatchMatchesIdentity := rfl
    selectionMembersMatchIdentity := membersMatch
    classification := .selectedUnknown
    classificationIsSelectedUnknown := rfl
    startObservation := .unobserved
    startWasUnobserved := rfl
    chargedUnknownAttempts := budget.charged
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

/-- caller が整合した input ledger を渡せば、bridge でも count/key 整合を保つ。 -/
theorem restoreSelectedUnknownBeforeStartPreservesBudgetKeysConsistent
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id))
    (budgetInputConsistent : (selectedUnknownBudgetInput snapshot).KeysConsistent) :
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).budget.KeysConsistent := by
  have hBatch : (restoreRetryBudgetLedger snapshot).batch = snapshot.selection.batch := by
    by_cases h : selectedUnknownKey snapshot ∈ snapshot.chargedUnknownAttempts <;>
      simp [restoreRetryBudgetLedger, chargeUnknownAttemptOnce, selectedUnknownBudgetInput,
        selectedUnknownKey] at h ⊢ <;> simp [h]
  have h := chargeUnknownAttemptOnce_preservesKeysConsistent
      (selectedUnknownBudgetInput snapshot) (selectedUnknownKey snapshot)
      budgetInputConsistent (by rfl)
  change (restoreRetryBudgetLedger snapshot).KeysConsistent at h
  simpa [restoreSelectedUnknownBeforeStart, SelectedUnknownBeforeStartBridge.budget,
    Ensemble.ToBe.ConductorCore.State.autoSendBudgetUnits, RetryBudgetLedger.KeysConsistent,
    hBatch] using h

/-- bridge の unknown attempt key は batch count とともに保持する候補 ledger に入る。 -/
theorem restoreSelectedUnknownBeforeStartMarksBudgetKey
    (snapshot : DurableSnapshot)
    (classification : snapshot.classification = .selectedUnknown)
    (membersMatch : snapshot.selection.ids = snapshot.members.map (·.id)) :
    (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).identity.budgetKey ∈
      (restoreSelectedUnknownBeforeStart snapshot classification membersMatch).budget.charged := by
  exact chargeUnknownAttemptOnce_containsKey
    (selectedUnknownBudgetInput snapshot) (selectedUnknownKey snapshot) (by rfl)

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

/--
選択済みだが `sendStarted` を受け取る前に停止した batch を、保守的 unknown として復元する
抽象規則。履歴には同じ batch / member / attempt を残し、送信結果を unknown と記録する。
これは core の既存 reducer event ではなく、snapshot 解釈の候補である。特に
`recordBatchStart` による dispatched 化は、実際の `sendStarted` 観測を伴わないため、
Flow の観測・状態対応としては未承認・未証明の試作に留める。
-/
def restoreSelectedUnknown
    (snapshot : DurableSnapshot) : RestoredGeneration :=
  let budget := restoreRetryBudgetLedger snapshot
  let started :=
    Ensemble.ToBe.ConductorCore.recordBatchStart
      snapshot.core snapshot.selection snapshot.attempt
  let unknown :=
    Ensemble.ToBe.ConductorCore.recordBatchResult
      started snapshot.selection.batch snapshot.attempt .unknown
  let gated := candidateWithStopGates unknown
    (if snapshot.selection.cause == .operatorResend || 3 ≤ budget.units then
      candidateAddStopGate unknown.stopGates
        ⟨snapshot.selection.batch, .retryExhausted⟩
    else unknown.stopGates)
  { generation := snapshot.sourceGeneration + 1
    core :=
      { gated with
        activeMetadata := none
        canonical := { gated.canonical with
          attentionAttempt := some snapshot.attempt
          inbox := { gated.canonical.inbox with
            budget := ConductorTransitionContract.InboxBudget.budgetSet
              snapshot.core.canonical.inbox.budget snapshot.selection.batch budget.units } }
        stopped := false
        sendResults := fun query =>
          if query = snapshot.attempt then some .unknown
          else unknown.sendResults query }
    attemptOriginGeneration := snapshot.attemptOriginGeneration
    selectedBatch := snapshot.selection.batch
    chargedUnknownAttempts := budget.charged }

/-- restore の budget counter は選択中 logical batch に対する ledger 値を使う。 -/
theorem restoreSelectedUnknownUsesBatchBudget
    (snapshot : DurableSnapshot) :
    (restoreSelectedUnknown snapshot).core.autoSendBudgetUnits
        snapshot.selection.batch =
      (restoreRetryBudgetLedger snapshot).units := by
  simp [restoreSelectedUnknown, Ensemble.ToBe.ConductorCore.State.autoSendBudgetUnits]

/-- 明示 operator resend の結果不明は budget 閾値未満でも retry gate を残す。 -/
theorem restoreSelectedUnknownOperatorResendKeepsRetryGate
    (snapshot : DurableSnapshot)
    (hCause : snapshot.selection.cause = .operatorResend) :
    (⟨snapshot.selection.batch, .retryExhausted⟩ :
      Ensemble.ToBe.ConductorCore.StopGate) ∈
      (restoreSelectedUnknown snapshot).core.stopGates := by
  let started :=
    Ensemble.ToBe.ConductorCore.recordBatchStart
      snapshot.core snapshot.selection snapshot.attempt
  let unknown :=
    Ensemble.ToBe.ConductorCore.recordBatchResult
      started snapshot.selection.batch snapshot.attempt .unknown
  let gate : Ensemble.ToBe.ConductorCore.StopGate :=
    ⟨snapshot.selection.batch, .retryExhausted⟩
  have hGate :
      gate ∈ candidateAddStopGate unknown.stopGates gate := by
    unfold candidateAddStopGate
    by_cases h : gate ∈ unknown.stopGates <;> simp [h]
  simpa [restoreSelectedUnknown, hCause, Ensemble.ToBe.ConductorCore.State.stopGates,
    List.map_map, Function.comp_def] using hGate

/-- restore は選択されていない別 batch の counter を変更しない。 -/
theorem restoreSelectedUnknownPreservesOtherBatchBudget
    (snapshot : DurableSnapshot) (batch : BatchId)
    (hOther : batch ≠ snapshot.selection.batch) :
    (restoreSelectedUnknown snapshot).core.autoSendBudgetUnits batch =
      snapshot.core.autoSendBudgetUnits batch := by
  simp [restoreSelectedUnknown, Ensemble.ToBe.ConductorCore.State.autoSendBudgetUnits, hOther]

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

/-- 仮想 unknown restore の ledger 更新は次の attempt ID を保つ。 -/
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
  attemptOriginNotFuture :
    snapshot.attemptOriginGeneration ≤ snapshot.sourceGeneration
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
  snapshotCoreBudgetMatches :
    snapshot.core.autoSendBudgetUnits snapshot.selection.batch =
      snapshot.automaticBudgetUnits
  newGeneration : restored.generation = snapshot.sourceGeneration + 1
  attemptOriginPreserved :
    restored.attemptOriginGeneration = snapshot.attemptOriginGeneration
  conservativeBudget : restored.automaticBudgetUnits =
    (restoreRetryBudgetLedger snapshot).units
  coreBudgetMatches :
    restored.core.autoSendBudgetUnits snapshot.selection.batch =
      restored.automaticBudgetUnits
  chargedKeysMatch :
    restored.chargedUnknownAttempts = (restoreRetryBudgetLedger snapshot).charged
  restoredState : restored = restoreSelectedUnknown snapshot

/-- restore relation は旧 provider が停止したという前提を含まない。 -/
theorem restoreRelDoesNotAssumeOldProviderStopped
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (_hRestore : RestoreRel snapshot restored) :
    snapshot.oldProviderMayContinue = true ∨
      snapshot.oldProviderMayContinue = false := by
  cases snapshot.oldProviderMayContinue <;> simp

/-- restore は新 generation の lease を解放し、停止状態を解除する。 -/
theorem restoreRelResetsGenerationLease
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    restored.generation = snapshot.sourceGeneration + 1 ∧
      restored.core.active = none ∧ restored.core.stopped = false := by
  rw [hRestore.restoredState]
  simp [restoreSelectedUnknown]

/-- restore 中は未確定 attempt の起点 generation を変えず、同じ key を再利用できる。 -/
theorem restoreRelPreservesAttemptOrigin
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    restored.attemptOriginGeneration = snapshot.attemptOriginGeneration := by
  exact hRestore.attemptOriginPreserved

/-- restore relation は同じ batch の予算を attempt key で一度だけ計上する。 -/
theorem restoreRelUsesOncePerAttemptBudget
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored) :
    restored.core.autoSendBudgetUnits snapshot.selection.batch =
      (restoreRetryBudgetLedger snapshot).units ∧
      restored.chargedUnknownAttempts =
        (restoreRetryBudgetLedger snapshot).charged := by
  rw [hRestore.restoredState]
  exact ⟨restoreSelectedUnknownUsesBatchBudget snapshot, rfl⟩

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
    Ensemble.Shared.BatchLedger.setBatchRecord, Ensemble.Shared.BatchLedger.recordBatchResult,
    Ensemble.Shared.BatchLedger.updateBatchAttemptResult]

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
  simp [restoreSelectedUnknown, step, stepRecoveryConfirm]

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
      hRestore.noPriorBatch, Ensemble.Shared.BatchLedger.setBatchRecord,
      Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesItems] using hMarked.1
  · simpa [restoreSelectedUnknown, Ensemble.ToBe.ConductorCore.recordBatchResult,
      Ensemble.ToBe.ConductorCore.recordBatchStart, hRestore.scheduled,
      hRestore.noPriorBatch, Ensemble.Shared.BatchLedger.setBatchRecord,
      Ensemble.ToBe.ConductorCore.recordDispatchCausePreservesLastAttempt] using hMarked.2

/--
RestoreRel の任意の対象 state で availability が戻り、保守的 budget が閾値未満で、
他の inbox stop gate が残っていなければ、明示的な recoveryContinue 後に同一 batch を
自動 recovery に選べる。Eligibility は結論として導く。
-/
theorem restoreRelRecoverySelectionEligible
    (snapshot : DurableSnapshot) (restored : RestoredGeneration)
    (hRestore : RestoreRel snapshot restored)
    (hAvailable : restored.core.available = true)
    (hBelowThreshold :
      restored.core.autoSendBudgetUnits snapshot.selection.batch < 3)
    (hNoStopGates : restored.core.stopGates = []) :
    selectionEligible
      (step restored.core (.operation .recoveryContinue)).1
      (recoverySelection snapshot) = true := by
  have hRestoreFixed : RestoreRel snapshot (restoreSelectedUnknown snapshot) := by
    rw [← hRestore.restoredState]
    exact hRestore
  rw [hRestore.restoredState] at hAvailable hBelowThreshold hNoStopGates ⊢
  change (restoreSelectedUnknown snapshot).core.canonical.agentAvailable = true at hAvailable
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
        (restoreSelectedUnknown snapshot).core.withAttentionAttempt none := by
    simp [step, stepRecoveryConfirm, restoreSelectedUnknown]
  rw [hRecoveryContinue]
  have hGateMap :
      (restoreSelectedUnknown snapshot).core.canonical.inbox.gates.map
        Ensemble.ToBe.ConductorCore.StopGate.ofGate = [] := hNoStopGates
  simp only [Ensemble.ToBe.ConductorCore.State.autoSendBudgetUnits] at hBelowThreshold
  simp [
    recoverySelection,
    Ensemble.ToBe.ConductorCore.State.autoSendBudgetUnits,
    selectionEligible,
    Ensemble.ToBe.ConductorCore.stopGatesPermitSelection,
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
    hStoppedFalse,
    Ensemble.ToBe.ConductorCore.State.stopGates,
    hGateMap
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
    (hBelowThreshold :
      restored.core.autoSendBudgetUnits snapshot.selection.batch < 3)
    (hNoStopGates : restored.core.stopGates = []) :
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
    snapshot restored hRestore hAvailable hBelowThreshold hNoStopGates
  have hEligible' : selectionEligible afterContinue selection = true := by
    simpa [afterContinue, selection] using hEligible
  have hContinueNextAttempt : afterContinue.nextAttempt = restored.core.nextAttempt := by
    simpa [afterContinue, step] using
      (stepRecoveryConfirmPreservesCoreAttemptView restored.core none).2.1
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
  attemptOriginGeneration := 0
  classification := .selectedUnknown
  automaticBudgetUnits := 0
  chargedUnknownAttempts := []
  oldProviderMayContinue := true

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

/-- 同じ key と count を caller が戻した再 crash では、unknown attempt を再加算しない。 -/
theorem restoreSelectedUnknownBeforeStartAgainPreservesBudget
    (bridge : SelectedUnknownBeforeStartBridge)
    (batchMatches : bridge.budget.batch = bridge.identity.batch)
    (keyCharged : bridge.identity.budgetKey ∈ bridge.budget.charged) :
    (restoreSelectedUnknownBeforeStartAgain bridge).identity.budgetKey =
        bridge.identity.budgetKey ∧
      (restoreSelectedUnknownBeforeStartAgain bridge).budget.units = bridge.budget.units ∧
      (restoreSelectedUnknownBeforeStartAgain bridge).budget.charged =
        bridge.budget.charged ∧
      (restoreSelectedUnknownBeforeStartAgain bridge).startObservation = .unobserved := by
  have inputMatches :
      selectedUnknownBudgetInput (snapshotSelectedUnknownBeforeStartBridge bridge) =
        bridge.budget := by
    cases hBudget : bridge.budget with
    | mk batch units charged =>
        have batchEq : batch = bridge.identity.batch := by
          simpa [hBudget] using batchMatches
        simp [selectedUnknownBudgetInput, snapshotSelectedUnknownBeforeStartBridge,
          bridge.selectionBatchMatchesIdentity, hBudget, batchEq]
  have keyBatchMatches :
      bridge.identity.budgetKey.batch = bridge.budget.batch := by
    change bridge.identity.batch = bridge.budget.batch
    exact batchMatches.symm
  have ledgerRestored :
      restoreRetryBudgetLedger (snapshotSelectedUnknownBeforeStartBridge bridge) =
        bridge.budget := by
    unfold restoreRetryBudgetLedger
    rw [inputMatches, selectedUnknownBeforeStartKeyStableAcrossRecrash]
    simp [chargeUnknownAttemptOnce, keyBatchMatches, keyCharged]
  constructor
  · simp [restoreSelectedUnknownBeforeStartAgain, restoreSelectedUnknownBeforeStart,
      snapshotSelectedUnknownBeforeStartBridge, UnknownStartIdentity.budgetKey,
      bridge.selectionBatchMatchesIdentity]
  constructor
  · simp [restoreSelectedUnknownBeforeStartAgain, restoreSelectedUnknownBeforeStart,
      SelectedUnknownBeforeStartBridge.budget, Ensemble.ToBe.ConductorCore.State.autoSendBudgetUnits,
      ledgerRestored]
  constructor
  · change
      (restoreRetryBudgetLedger (snapshotSelectedUnknownBeforeStartBridge bridge)).charged =
        bridge.budget.charged
    rw [ledgerRestored]
  · simp [restoreSelectedUnknownBeforeStartAgain, restoreSelectedUnknownBeforeStart,
      snapshotSelectedUnknownBeforeStartBridge]

/-- snapshot の selected-unknown attempt に対応する重複防止 key。 -/
def selectedUnknownWitnessKey : UnknownAttemptKey :=
  selectedUnknownKey selectedUnknownWitness

/-- 同じ logical batch の別 item 予算を持つ snapshot。 -/
def selectedUnknownWitnessWithBudgetOne : DurableSnapshot :=
  { selectedUnknownWitness with
    core := { selectedUnknownWitness.core with canonical :=
      { selectedUnknownWitness.core.canonical with inbox :=
        { selectedUnknownWitness.core.canonical.inbox with budget := [(7, 1), (8, 2)] } } }
    automaticBudgetUnits := 1
    chargedUnknownAttempts := [selectedUnknownWitnessKey] }

/-- 同一 attempt の計上済み key を含む snapshot の restore 結果。 -/
def restoredSelectedUnknownWitnessWithBudgetOne : RestoredGeneration :=
  restoreSelectedUnknown selectedUnknownWitnessWithBudgetOne

/--
snapshot が同じ batch / member / attempt の計上済み key を含むときは二重加算せず、
別 batch の予算も変えない。key が永続保存される保証ではなく、restore 関数の性質である。
-/
theorem restoreSelectedUnknownDoesNotDoubleChargeMarkedAttempt :
    restoredSelectedUnknownWitnessWithBudgetOne.automaticBudgetUnits = 1 ∧
      restoredSelectedUnknownWitnessWithBudgetOne.core.autoSendBudgetUnits 7 = 1 ∧
      restoredSelectedUnknownWitnessWithBudgetOne.core.autoSendBudgetUnits 8 = 2 ∧
      selectedUnknownWitnessKey ∈
        restoredSelectedUnknownWitnessWithBudgetOne.chargedUnknownAttempts := by
  decide

/-- 未計上の unknown attempt は対象 batch に一単位だけ加え、別 batch を保持する。 -/
theorem restoreSelectedUnknownChargesOnlyItsBatch :
    (restoreSelectedUnknown selectedUnknownWitness).automaticBudgetUnits = 1 ∧
      (restoreSelectedUnknown selectedUnknownWitness).core.autoSendBudgetUnits 7 = 1 ∧
      (restoreSelectedUnknown selectedUnknownWitness).core.autoSendBudgetUnits 8 = 0 ∧
      selectedUnknownWitnessKey ∈
        (restoreSelectedUnknown selectedUnknownWitness).chargedUnknownAttempts := by
  have hTarget := restoreSelectedUnknownUsesBatchBudget selectedUnknownWitness
  have hOther := restoreSelectedUnknownPreservesOtherBatchBudget
    selectedUnknownWitness 8 (by decide)
  have hLedger : (restoreRetryBudgetLedger selectedUnknownWitness).units = 1 := by
    simp [restoreRetryBudgetLedger, selectedUnknownKey, selectedUnknownWitness,
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection,
      selectedUnknownBudgetInput, chargeUnknownAttemptOnce]
  constructor
  · exact hLedger
  constructor
  · simpa [selectedUnknownWitness,
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection] using hTarget.trans hLedger
  constructor
  · rw [hOther]
    change stoppedSelectionWitness.autoSendBudgetUnits 8 = 0
    rfl
  · change selectedUnknownWitnessKey ∈
      (restoreRetryBudgetLedger selectedUnknownWitness).charged
    simp [restoreRetryBudgetLedger, selectedUnknownKey, selectedUnknownWitnessKey,
      selectedUnknownWitness,
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection,
      selectedUnknownBudgetInput, chargeUnknownAttemptOnce]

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
          activeMetadata := some (.send 0
            Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection)
          canonical := { Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival.canonical with
            unrepresentedStarted := none }
          nextAttempt := 1 } := by
    simp only [Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterSelection,
      Ensemble.ToBe.ConductorCore.step]
    split
    · rfl
    · simp_all
  have hStoppedShape :
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeStoppedState =
        { Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival with
          activeMetadata := some (.send 0
            Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection)
          canonical := { Ensemble.ToBe.ConductorCore.recoveryPossibleProbeAfterArrival.canonical with
            unrepresentedStarted := none }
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
    · decide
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
    · simp [restoredWitness, restoreSelectedUnknown, restoreRetryBudgetLedger,
        RestoredGeneration.automaticBudgetUnits, Ensemble.ToBe.ConductorCore.State.autoSendBudgetUnits,
        selectedUnknownKey, chargeUnknownAttemptOnce, selectedUnknownWitness,
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection]
    · simp [restoredWitness, restoreSelectedUnknown, restoreRetryBudgetLedger,
        selectedUnknownKey, chargeUnknownAttemptOnce, selectedUnknownWitness,
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection]
    · simp [restoredWitness, restoreSelectedUnknown, restoreRetryBudgetLedger,
        selectedUnknownKey, chargeUnknownAttemptOnce, selectedUnknownWitness,
        Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection]
  · rfl

/-- Flow start observation を作らず pending のまま新 generation に写す比較用 bridge。 -/
def selectedUnknownBeforeStartBridgeWitness : SelectedUnknownBeforeStartBridge :=
  restoreSelectedUnknownBeforeStart selectedUnknownWitness rfl (by decide)

/--
既存 reducer の arrival → schedule → shutdown 到達 witness は、同じ batch/member の
開始未観測 bridge に写せる。budget は一単位計上するが、dispatched / unknown ledger は作らない。
-/
theorem selectedUnknownBeforeStartBridgeNonempty :
    CoreReachable (fun state => state = initialState) transition stoppedSelectionWitness ∧
      selectedUnknownBeforeStartBridgeWitness.core.items 7 =
        some ⟨.worker, .pending⟩ ∧
      selectedUnknownBeforeStartBridgeWitness.core.batchHistory 7 = none ∧
      selectedUnknownBeforeStartBridgeWitness.classification = .selectedUnknown ∧
      selectedUnknownBeforeStartBridgeWitness.startObservation = .unobserved ∧
      selectedUnknownBeforeStartBridgeWitness.budget.units = 1 ∧
      selectedUnknownBeforeStartBridgeWitness.identity.budgetKey ∈
        selectedUnknownBeforeStartBridgeWitness.budget.charged ∧
      selectedUnknownBeforeStartBridgeWitness.budget.KeysConsistent ∧
      selectedUnknownBeforeStartBridgeWitness.oldProviderMayContinue = true := by
  have reachable :
      CoreReachable (fun state => state = initialState) transition stoppedSelectionWitness := by
    simpa [stoppedSelectionWitness] using recoveryPossibleProbeStoppedStateReachable
  have restoreFacts := selectedShutdownHasNonemptyRestoreRel.1
  have memberPending :
      selectedUnknownWitness.core.items 7 = some ⟨.worker, .pending⟩ := by
    have h := restoreFacts.membersPending ⟨7, .worker⟩ (by simp [selectedUnknownWitness])
    simpa [selectedUnknownWitness] using h
  have noHistory :
      selectedUnknownWitness.core.batchHistory 7 = none := by
    simpa [selectedUnknownWitness,
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection] using
      restoreFacts.noPriorBatch
  have inputBudgetConsistent :
      (selectedUnknownBudgetInput selectedUnknownWitness).KeysConsistent := by
    simp [RetryBudgetLedger.KeysConsistent, selectedUnknownBudgetInput,
      selectedUnknownWitness, Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection]
  have bridgeBudgetConsistent :=
    restoreSelectedUnknownBeforeStartPreservesBudgetKeysConsistent
      selectedUnknownWitness rfl (by decide) inputBudgetConsistent
  have bridgeKeyCharged :=
    restoreSelectedUnknownBeforeStartMarksBudgetKey
      selectedUnknownWitness rfl (by decide)
  refine ⟨reachable, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · simpa [selectedUnknownBeforeStartBridgeWitness,
      restoreSelectedUnknownBeforeStart] using memberPending
  · simpa [selectedUnknownBeforeStartBridgeWitness,
      restoreSelectedUnknownBeforeStart] using noHistory
  · rfl
  · rfl
  · simp [selectedUnknownBeforeStartBridgeWitness, restoreSelectedUnknownBeforeStart,
      SelectedUnknownBeforeStartBridge.budget, Ensemble.ToBe.ConductorCore.State.autoSendBudgetUnits,
      restoreRetryBudgetLedger, selectedUnknownKey, selectedUnknownWitness,
      Ensemble.ToBe.ConductorCore.recoveryPossibleProbeSelection,
      selectedUnknownBudgetInput, chargeUnknownAttemptOnce]
  · simpa [selectedUnknownBeforeStartBridgeWitness] using bridgeKeyCharged
  · simpa [selectedUnknownBeforeStartBridgeWitness] using bridgeBudgetConsistent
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
  have hAfterContinueNextAttempt : witnessAfterRecoveryContinue.nextAttempt = 1 := by
    have hContinueNext :
        (step restoredWitness.core (.operation .recoveryContinue)).1.nextAttempt =
          restoredWitness.core.nextAttempt := by
      simpa [step] using
        (stepRecoveryConfirmPreservesCoreAttemptView restoredWitness.core none).2.1
    simpa [witnessAfterRecoveryContinue] using
      hContinueNext.trans hRestoredNextAttempt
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
