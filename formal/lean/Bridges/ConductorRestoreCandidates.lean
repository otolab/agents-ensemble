import «core».src.conductor.«transition-core».formal.Send

/-! # 旧 restore の純粋な候補情報

入力として与えられた snapshot の成分だけを読む。ここに live state、lease、gate、
開始・結果の writer はない。候補は実行受理・永続化・復元成功を意味しない。
count は旧 key 補正の候補であり、正規 live ledger への適用や inq12 の判断ではない。
caller が提供する旧比較情報であり下部の現在の実行契約ではない。旧 `Ensemble.ToBe.ConductorRestore` は `Bridges.ConductorRestore` に移した。
-/
namespace Bridges.ConductorRestore

open Ensemble.Vocabulary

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
caller が restore をまたいで identity を保つ明示条件の下で使う。正規 allocator の保証ではない。
-/
structure UnknownAttemptKey where
  /-- attempt が最初に選ばれた generation。restore 後も同じ attempt なら値を維持する。 -/
  originGeneration : Nat
  batch : BatchId
  members : List BatchMember
  attempt : AttemptId
  deriving DecidableEq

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

/-- 同じ計上 key に候補関数を繰り返し適用しても、二度加算しない。 -/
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
  attempt : AttemptId
  deriving DecidableEq

/-- attempt identity から retry budget の計上 key を作る。両者の格納先は別に保つ。 -/
def UnknownStartIdentity.budgetKey (identity : UnknownStartIdentity) : UnknownAttemptKey :=
  ⟨identity.originGeneration, identity.batch, identity.members, identity.attempt⟩

/-- caller が与えた identity 成分だけを組み立てる。開始や結果は生成しない。 -/
def unknownStartIdentity (originGeneration : Nat) (batch : BatchId)
    (members : List BatchMember) (attempt : AttemptId) : UnknownStartIdentity :=
  ⟨originGeneration, batch, members, attempt⟩

/-- caller が与えた key 成分だけを組み立てる。 -/
def unknownAttemptKey (originGeneration : Nat) (batch : BatchId)
    (members : List BatchMember) (attempt : AttemptId) : UnknownAttemptKey :=
  ⟨originGeneration, batch, members, attempt⟩

/-- snapshot の明示 count と key から一時 ledger を作る。live ledger は変更しない。 -/
def selectedUnknownBudgetInputFor (batch : BatchId) (units : Nat)
    (charged : List UnknownAttemptKey) : RetryBudgetLedger :=
  ⟨batch, units, charged⟩

/-- caller が与えた ordered IDs・batch・source attempt から旧 recovery selection 候補を作る。
これらの実在性や選択の受理は検査しない。 -/
def recoverySelectionCandidate (ids : List EventId) (batch : BatchId) (attempt : AttemptId) :
    ConductorTransitionContract.Selection :=
  ⟨ids, .restartRecovery, batch, some attempt⟩

end Bridges.ConductorRestore
