import «operator-agent».src.«thread-storage».Contract

/-! # 受付順の追記と同期保存の抽象境界

これは実装キューや journal を指定しない。受付された全投稿を列に入れ、先頭のみを
判定する。未確定の先頭があれば後続に進まない。archive は別操作として現在の論理状態に
作用し、投稿と archive の両順序を表せる。実際の受付とこの列の対応は実行層の責務。

保存完了の根拠は外部から与えられる抽象観測であり、その正しさ・I/O は未接続。確定済み
論理状態と可視 snapshot は別で、success は実体への適用完了・即時可視性を意味しない。
停止・障害・未確定要求の回復と journal の有無はこの slice の対象外。
-/
namespace ThreadStorageContract.OrderedWrites

/-- 一件の受付。識別・retry の規則は含めない。 -/
structure Write where
  mode : WriteMode
  entry : Entry
  deriving DecidableEq, BEq, Repr

/-- この根拠が本当に同期永続化完了を示すことは外部責務。 -/
inductive Persistence where
  | waiting | persisted
  deriving DecidableEq, BEq, Repr

/-- 受付順と解決済み結果、確定済み論理状態、独立した可視 snapshot。 -/
structure View where
  committed : State
  visible : State
  accepted : List Write
  pending : List Write
  completed : List (Write × AppendResult)
  deriving DecidableEq, BEq, Repr

/-- 空の操作列から開始する。 -/
def initial (s : State) : View := ⟨s, s, [], [], []⟩

/-- 成否を問わず受付順に追加する。 -/
def accept (s : View) (w : Write) : View :=
  { s with accepted := s.accepted ++ [w], pending := s.pending ++ [w] }

/-- 先頭のみ判定する。未確定は先頭を維持し、後続へ進めない。 -/
def resolve (s : View) (evidence : Persistence) : View :=
  match s.pending with
  | [] => s
  | w :: rest =>
      let persisted := match evidence with | .waiting => false | .persisted => true
      let result := ThreadStorageContract.append s.committed w.mode w.entry persisted
      match result.2 with
      | .notWritten => s
      | outcome => { s with
          committed := result.1
          pending := rest
          completed := s.completed ++ [(w, outcome)] }

/-- archive は投稿の共通実装キューを仮定しない。 -/
def archive (s : View) (id : Nat) (persisted : Bool) : View × ArchiveResult :=
  let result := ThreadStorageContract.archive s.committed id persisted
  ({ s with committed := result.1 }, result.2)

/-- 可視 snapshot の更新は別操作。いつ起きるかは保証しない。 -/
def publish (s : View) : View := { s with visible := s.committed }

/-- 未確定の先頭は飛ばされない（archive / missing の明示的拒否は除く）。 -/
theorem waitingKeepsPending (s : View) (w : Write) (rest : List Write)
    (pending : s.pending = w :: rest)
    (thread : Thread) (found : findThread s.committed w.entry.thread = some thread)
    (active : thread.archived = false) :
    resolve s .waiting = s := by
  simp [resolve, pending, ThreadStorageContract.append, found, active]

/-- 保存完了の根拠なしには先頭から written は返らない。 -/
theorem waitingNeverWrites (s : View) :
    ∀ w, (w, .written) ∈ (resolve s .waiting).completed → (w, .written) ∈ s.completed := by
  intro w h
  cases hp : s.pending with
  | nil => simpa [resolve, hp] using h
  | cons first rest =>
    simp only [resolve, hp] at h
    unfold ThreadStorageContract.append at h
    split at h
    · simp_all
    · split at h
      · simp_all
      · split at h <;> simp_all

/-- 解決は先頭だけを処理済みに移し、受付列上の順序を保つ。 -/
theorem resolvePreservesOrder (s : View) (evidence : Persistence) :
    (resolve s evidence).completed.map Prod.fst ++ (resolve s evidence).pending =
      s.completed.map Prod.fst ++ s.pending := by
  cases hp : s.pending with
  | nil => simp [resolve, hp]
  | cons w rest =>
    simp only [resolve, hp]
    cases h : ThreadStorageContract.append s.committed w.mode w.entry
        (match evidence with | .waiting => false | .persisted => true) with
    | mk state result =>
      cases result <;> simp [hp, List.map_append, List.append_assoc]

/-- 受付は解決待ちの末尾に追加する。 -/
theorem acceptPreservesOrder (s : View) (w : Write) :
    (accept s w).completed.map Prod.fst ++ (accept s w).pending =
      (s.completed.map Prod.fst ++ s.pending) ++ [w] := by
  simp [accept, List.append_assoc]

/-- 受付列は解決済み prefix と保留 suffix に分かれる。拒否分も列に含む。 -/
def OrderConsistent (s : View) : Prop :=
  s.accepted = s.completed.map Prod.fst ++ s.pending

/-- 最初は受付列と処理済み・保留列が一致する。 -/
theorem initialOrder (s : State) : OrderConsistent (initial s) := by
  rfl

/-- 受付を追加しても受付順の不変条件を保つ。 -/
theorem acceptOrder (s : View) (w : Write) (h : OrderConsistent s) :
    OrderConsistent (accept s w) := by
  simp only [OrderConsistent, accept] at h ⊢
  rw [h, List.append_assoc]

/-- 解決は受付列を変えない。 -/
theorem resolveAccepted (s : View) (evidence : Persistence) :
    (resolve s evidence).accepted = s.accepted := by
  cases hp : s.pending with
  | nil => simp [resolve, hp]
  | cons w rest =>
    simp only [resolve, hp]
    split <;> rfl

/-- 先頭のみの解決は受付順の不変条件を保つ。 -/
theorem resolveOrder (s : View) (evidence : Persistence) (h : OrderConsistent s) :
    OrderConsistent (resolve s evidence) := by
  unfold OrderConsistent at h ⊢
  rw [resolveAccepted, resolvePreservesOrder, h]

#print axioms initialOrder
#print axioms acceptOrder
#print axioms resolveAccepted
#print axioms resolveOrder
#print axioms waitingKeepsPending
#print axioms waitingNeverWrites
#print axioms resolvePreservesOrder
#print axioms acceptPreservesOrder

end ThreadStorageContract.OrderedWrites
