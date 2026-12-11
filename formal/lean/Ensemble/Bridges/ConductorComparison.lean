import Ensemble.Flow.Properties
import Ensemble.Flow.BatchRecovery
import Ensemble.Shared.BatchLedger
import «core».src.conductor.«transition-core».formal.Send

/-! # conductor の純粋比較語彙と局所候補

旧独立 State / Event / step は退役。ここには明示比較入力、共有台帳の候補・局所対応だけを残す。
正規 state との整合、実行受理、runtime 到達性、一般 trace refinement は示さない。
旧定理名を追跡できるよう namespace は `Ensemble.ToBe.ConductorCore` のまま保つ。 -/
namespace Ensemble.ToBe.ConductorCore
open Ensemble.Flow
open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

abbrev EventId := Ensemble.Vocabulary.EventId
abbrev AttemptId := Ensemble.Vocabulary.AttemptId
abbrev Time := Ensemble.Flow.Time

/-- send の由来は下部の共有する分類を参照する。 -/
abbrev DispatchCause := ConductorTransitionContract.DispatchCause

/-- durable inbox 全体の dispatch を止める gate の理由。 -/
inductive StopGateKind where
  | ackPending
  | retryExhausted
  | recoveryExclusive
  | sizeBlocked
  deriving DecidableEq

/-- 比較語彙を正規 inbox の理由へ写す。recovery は旧 runtime の gate ではない。 -/
def StopGateKind.toReason : StopGateKind → ConductorTransitionContract.InboxBudget.Reason
  | .ackPending => .ack
  | .retryExhausted => .budget
  | .recoveryExclusive => .recovery
  | .sizeBlocked => .size

/-- 正規 inbox の理由を旧 gate 語彙として読む。 -/
def StopGateKind.ofReason : ConductorTransitionContract.InboxBudget.Reason → StopGateKind
  | .ack => .ackPending
  | .budget => .retryExhausted
  | .recovery => .recoveryExclusive
  | .size => .sizeBlocked

/-- 旧理由からの往復は全 constructor について同一。 -/
@[simp] theorem StopGateKind.ofReason_toReason (kind : StopGateKind) :
    StopGateKind.ofReason kind.toReason = kind := by cases kind <;> rfl

/-- 正規理由からの往復は全 constructor について同一。 -/
@[simp] theorem StopGateKind.toReason_ofReason
    (reason : ConductorTransitionContract.InboxBudget.Reason) :
    (StopGateKind.ofReason reason).toReason = reason := by cases reason <;> rfl

/-- inbox gate は全体に作用するが、発生理由と所有 batch を保持する。 -/
structure StopGate where
  batch : Ensemble.Vocabulary.BatchId
  kind : StopGateKind
  deriving DecidableEq

/-- batch と理由を正規 inbox gate へ写す。 -/
def StopGate.toGate (gate : StopGate) : ConductorTransitionContract.InboxBudget.Gate AttemptId :=
  ⟨gate.batch, gate.kind.toReason⟩

/-- durable gate の局所射影。旧語彙は normal と durable を区別できない。 -/
def StopGate.ofGate (gate : ConductorTransitionContract.InboxBudget.Gate AttemptId) : StopGate :=
  ⟨gate.batch.id, StopGateKind.ofReason gate.reason⟩

/-- 旧 gate の batch と理由を往復で保持する。 -/
@[simp] theorem StopGate.ofGate_toGate (gate : StopGate) :
    StopGate.ofGate gate.toGate = gate := by
  cases gate with | mk batch kind => cases kind <;> rfl

/-- 旧語彙への往復は durable gate に限る。normal scope は失われる。 -/
@[simp] theorem StopGate.toGate_ofGate
    (gate : ConductorTransitionContract.InboxBudget.Gate AttemptId)
    (h : gate.batch.scope = .durable) :
    (StopGate.ofGate gate).toGate = gate := by
  cases gate with
  | mk key reason =>
    cases key with
    | mk scope id => cases scope <;> cases reason <;> simp_all [StopGate.ofGate, StopGate.toGate]

/-- 旧 gate 列の変換は順序と重複を保って往復する。 -/
theorem StopGate.list_roundtrip (gates : List StopGate) :
    (gates.map StopGate.toGate).map StopGate.ofGate = gates := by
  simp [List.map_map, Function.comp_def]

/-- 全要素が durable の場合だけ旧語彙との往復が成立する。 -/
theorem StopGate.canonicalList_roundtrip
    (gates : List (ConductorTransitionContract.InboxBudget.Gate AttemptId))
    (h : ∀ gate ∈ gates, gate.batch.scope = .durable) :
    (gates.map StopGate.ofGate).map StopGate.toGate = gates := by
  induction gates with
  | nil => rfl
  | cons gate rest ih =>
    have head : gate.batch.scope = .durable := h gate (by simp)
    have tail : ∀ g ∈ rest, g.batch.scope = .durable := by
      intro g hg; exact h g (by simp [hg])
    simp [StopGate.toGate_ofGate gate head, ih tail]

/-- scheduler が選んだ一 batch は下部の selection を参照する。 -/
abbrev Selection := ConductorTransitionContract.Selection

/-- caller の明示値による Flow 比較入力。正規 inbox との整合は仮定しない。 -/
structure FlowComparison where
  /-- 外部比較用の時刻と item kind / status。正規実行 state ではない。 -/
  now : Time
  items : EventId → Option Item
  lastAttempt : EventId → Option AttemptId
  completed : AttemptId → Bool
  batchHistory : Ensemble.Vocabulary.BatchId → Option Ensemble.Vocabulary.BatchRecord

/--
batch ledger の局所対応に使う射影。lease・hold・availability など lifecycle 側の欄は
中立化し、item・attempt・completed・batch history だけを比較する。
-/
def projectBatchLedgerState (comparison : FlowComparison) : Ensemble.Flow.State where
  lease := none
  available := true
  attention := false
  dispatchHold := false
  conversationHold := false
  reportHold := false
  held := fun _ => False
  pendingReconnects := 0
  retry := .none
  frozen := fun _ => False
  items := comparison.items
  lastAttempt := comparison.lastAttempt
  completed := fun attempt => comparison.completed attempt
  now := comparison.now
  batchHistory := comparison.batchHistory

/-- 明示 item の pending と比較用 Flow view の pending は一致する。実受理ではない。 -/
theorem comparisonPending_iff_projected (comparison : FlowComparison) (id : EventId)
    (kind : ItemKind) :
    comparison.items id = some ⟨kind, .pending⟩ ↔
      Ensemble.Flow.Pending (projectBatchLedgerState comparison) id kind := by
  rfl

/-- 明示 Flow state の lease が非空なら、その view は eligible ではない。
正規 lease との対応や実行の進行は仮定しない。 -/
theorem flowLeaseExcludesEligibility (s : Ensemble.Flow.State) (id : EventId)
    (hLease : s.lease.isSome = true) : ¬ Ensemble.Flow.Eligible s id := by
  intro hEligible
  rcases hEligible with ⟨_, _, hReady, _, _⟩
  have hNone : s.lease = none := hReady.1
  simp [hNone] at hLease

/-- batch source 判定の互換名。定義は上下に依存しない共有台帳が所有する。 -/
abbrev batchSourceEligible (cause : DispatchCause) (record : Ensemble.Vocabulary.BatchRecord)
    (source : AttemptId) : Bool := Ensemble.Shared.BatchLedger.sourceEligible cause record source

/-- 選択中の ID 列から、現在の項目 kind を含む Flow batch membership を組み立てる。 -/
def selectionMembers (items : EventId → Option Item) (selection : Selection) :
    List Ensemble.Vocabulary.BatchMember :=
  selection.ids.filterMap fun id =>
    (items id).map fun item => ⟨id, item.kind⟩

/-- restart recovery の eligibility 条件は直近 unknown source を要求する。 -/
theorem batchSourceEligible_restartRecovery_unknown
    (record : Ensemble.Vocabulary.BatchRecord) (source : AttemptId)
    (hEligible : batchSourceEligible .restartRecovery record source = true) :
    Ensemble.Flow.LastUnknownBatchAttemptNotOperatorResend record source := by
  unfold batchSourceEligible Ensemble.Shared.BatchLedger.sourceEligible at hEligible
  cases hLast : record.attempts.getLast? with
  | none =>
      simp [hLast] at hEligible
  | some entry =>
      rcases List.getLast?_eq_some_iff.mp hLast with ⟨prior, hAttempts⟩
      rcases entry with ⟨entryAttempt, origin, result⟩
      cases origin with
      | initialSend =>
          cases result with
          | none => simp [hLast] at hEligible
          | some result =>
              cases result with
              | completed => simp [hLast] at hEligible
              | failed => simp [hLast] at hEligible
              | unknown =>
                  have hAttempt : entryAttempt = source := by
                    simpa [hLast] using hEligible
                  refine ⟨prior, .initialSend, by decide, ?_⟩
                  simpa [hAttempt] using hAttempts
      | processRestartRecovery =>
          cases result with
          | none => simp [hLast] at hEligible
          | some result =>
              cases result with
              | completed => simp [hLast] at hEligible
              | failed => simp [hLast] at hEligible
              | unknown =>
                  have hAttempt : entryAttempt = source := by
                    simpa [hLast] using hEligible
                  refine ⟨prior, .processRestartRecovery, by decide, ?_⟩
                  simpa [hAttempt] using hAttempts
      | operatorResend =>
          cases result with
          | none => simp [hLast] at hEligible
          | some result =>
              cases result with
              | completed => simp [hLast] at hEligible
              | failed => simp [hLast] at hEligible
              | unknown => simp [hLast] at hEligible

/-- 共有台帳の局所定理を旧名から参照する。 -/
theorem batchSourceEligible_operatorResend_sourceAllowed
    (record : Ensemble.Vocabulary.BatchRecord) (source : AttemptId)
    (hEligible : batchSourceEligible .operatorResend record source = true) :
    Ensemble.Shared.BatchLedger.LastUnknownBatchAttempt record source ∨
      Ensemble.Shared.BatchLedger.LastFailedOperatorResendBatchAttempt record source :=
  Ensemble.Shared.BatchLedger.batchSourceEligible_operatorResend_sourceAllowed record source hEligible

/-- item が全て存在すると、filterMap 後の member ID 列も元 ID 列と一致する。 -/
theorem batchMembers_map_ids_of_present
    (items : EventId → Option Item) (ids : List EventId)
    (hPresent : ∀ id, id ∈ ids → items id ≠ none) :
    (ids.filterMap fun id =>
      (items id).map fun item =>
        (⟨id, item.kind⟩ : Ensemble.Vocabulary.BatchMember)).map (·.id) = ids := by
  induction ids with
  | nil =>
      simp
  | cons id rest ih =>
      have hHead := hPresent id (by simp)
      have hTail : ∀ candidate, candidate ∈ rest → items candidate ≠ none := by
        intro candidate hMember
        exact hPresent candidate (by simp [hMember])
      cases hItem : items id with
      | none => exact False.elim (hHead hItem)
      | some item =>
          simpa [hItem] using congrArg (List.cons id) (ih hTail)

/-- 選択 ID が全て item として残ると、Flow membership の ID 列も元 selection と一致する。 -/
theorem selectionMembers_map_ids_of_present
    (items : EventId → Option Item) (selection : Selection)
    (hPresent : ∀ id, id ∈ selection.ids → items id ≠ none) :
    (selectionMembers items selection).map (·.id) = selection.ids := by
  simpa [selectionMembers] using
    batchMembers_map_ids_of_present items selection.ids hPresent

end Ensemble.ToBe.ConductorCore
