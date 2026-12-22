/-!
# Notes の下部：単一 workspace の記録状態（#1350）

[境界の仮置き] 選択済みの一つの workspace にある note と memo を一つの状態とし、
fs・lock が成功した逐次操作を扱う。ID は外部から与えられ、初回例では互いに異なる。
空入力の拒否は業務上の入力検証であり、I/O 失敗時の原子性ではない。

[設計] ADR 0085「Notes」は summary 必須、memo の追記、既定の最新 read、履歴と
一覧のページング、note・memo の archive と読取を述べる。docs/cli/README.md は
CLI と conductor tool が workspace Notes を共有すると述べる。具体的な順序や
archive の効果は、出典を付けた以下の仮置きで比較する。

未記述：workspace の選択・分離、ID の生成と衝突、不正／欠落 ID、日時の値と
複数 note の一覧順、長文 preview の切り詰め、UTF-8 上限、Unicode 空白の全域、
一般的なページ上限、並行操作、I/O 失敗・復旧・耐久性。初回の一覧は高々 1 note、
本文は短い ASCII、履歴ページの offset は非負、limit は正の小さい整数に限る。
モデル中の `outsideScope` は製品のエラー規則ではない。
-/
namespace WorkspaceNotesContract

/-- [仮置き・状態表現] memo の同一性、本文、archive 状態。
元: `packages/core/src/notes/workspace-notes-store.ts` / `WorkspaceMemoRecord`。
時刻は比較しないため保持しない。 -/
structure Memo where
  id : String
  body : String
  archived : Bool := false
  deriving BEq, Repr

/-- [仮置き・状態表現] note の同一性と追記順の memo。
元: `workspace-notes-store.ts` / `WorkspaceNoteRecord`。時刻は保持しない。 -/
structure Note where
  id : String
  summary : String
  archived : Bool := false
  memos : List Memo := []
  deriving BEq, Repr

/-- [仮置き・境界] 選択済み workspace の全 note。初回例は高々 1 件。
元: `workspace-notes-store.ts` / `listWorkspaceNotes` と各 note 操作。 -/
structure State where
  notes : List Note := []
  deriving BEq, Repr

/-- [仮置き・結果表現] `outsideScope` は比較対象外であり、製品の拒否を表さない。 -/
inductive Outcome where
  | accepted | rejected | outsideScope
  deriving BEq, Repr

/-- [仮置き・結果表現] 逐次操作後の状態と入力検証の結果。 -/
structure Update where
  state : State
  outcome : Outcome
  deriving BEq, Repr

/-- [仮置き] ASCII 空白の trim のみ。元: `workspace-notes-store.ts` /
`createWorkspaceNote`, `pushWorkspaceMemo` の JavaScript `trim`。
初回例以外への同値性は主張しない。 -/
def normalize (text : String) : String := text.trimAscii.toString

/-- [設計と仮置き] summary 必須は ADR 0085。空白除去、初期 archive 状態、
空の履歴は `workspace-notes-store.ts` / `createWorkspaceNote` 由来の仮置き。
ID が既存と異なり保存に成功する場合だけを扱う。 -/
def create (state : State) (id summary : String) : Update :=
  let title := normalize summary
  if title.isEmpty then ⟨state, .rejected⟩
  else ⟨⟨state.notes ++ [⟨id, title, false, []⟩]⟩, .accepted⟩

/-- [仮置き] 指定 note があり更新関数が値を返す場合だけ状態を更新する。
元: `workspace-notes-store.ts` / `updateNote`。fs・lock は扱わず、存在しない場合は
製品の例外に対応づけない。初回の入力では note ID の一意性を仮定する。 -/
def updateNote (state : State) (id : String) (f : Note → Option Note) : Update :=
  match state.notes.find? (fun note => note.id == id) with
  | none => ⟨state, .outsideScope⟩
  | some note =>
    match f note with
    | none => ⟨state, .outsideScope⟩
    | some updated =>
      ⟨⟨state.notes.map (fun entry => if entry.id == id then updated else entry)⟩, .accepted⟩

/-- [設計と仮置き] 追記のみは ADR 0085、本文の非空は `docs/cli/README.md`。
空白除去と末尾への追加は `workspace-notes-store.ts` / `pushWorkspaceMemo` 由来。
ID が新鮮で、サイズ上限以下の短い本文だけを扱う。 -/
def push (state : State) (noteId memoId body : String) : Update :=
  let text := normalize body
  if text.isEmpty then ⟨state, .rejected⟩
  else updateNote state noteId (fun note =>
    some { note with memos := note.memos ++ [⟨memoId, text, false⟩] })

/-- [設計と仮置き] note 単位の archive は ADR 0085。Bool による復元と状態更新は
`workspace-notes-store.ts` / `archiveWorkspaceNote` 由来。日時は記述しない。 -/
def archiveNote (state : State) (noteId : String) (archived : Bool) : Update :=
  updateNote state noteId (fun note => some { note with archived := archived })

/-- [設計と仮置き] memo 単位の archive は ADR 0085。Bool による復元と対象 ID の
更新は `workspace-notes-store.ts` / `archiveWorkspaceMemo` 由来。日時は記述しない。 -/
def archiveMemo (state : State) (noteId memoId : String) (archived : Bool) : Update :=
  updateNote state noteId (fun note =>
    if note.memos.any (fun memo => memo.id == memoId) then
      some { note with memos := note.memos.map (fun memo =>
        if memo.id == memoId then { memo with archived := archived } else memo) }
    else none)

/-- [仮置き・観測表現] read の note metadata。元: `workspace-notes-store.ts` /
`readWorkspaceNote`。時刻は射影から除く。 -/
structure NoteView where
  id : String
  summary : String
  archived : Bool
  deriving BEq, Repr

/-- [仮置き・観測表現] read が返す metadata と memo の列。 -/
structure ReadView where
  note : NoteView
  memos : List Memo
  deriving BEq, Repr

/-- [仮置き・入力表現] 既定の最新、または履歴のページ。履歴の offset と limit は
初回に指定する非負 offset と正の limit に限る。元: `workspace-notes-store.ts` /
`readWorkspaceNote`。 -/
inductive ReadMode where
  | latest
  | history (offset limit : Nat)
  deriving BEq, Repr

/-- [設計と仮置き] 既定の最新と履歴は ADR 0085、既定で非 archive memo を読むことは
`workspace-notes-tools.ts` / `read_note` の description。先に archive を除き、
末尾を最新、履歴を追記順に切ることは `workspace-notes-store.ts` /
`readWorkspaceNote` 由来の仮置き。archive 済み note も直接読める。 -/
def read (state : State) (id : String) (includeArchived : Bool) (mode : ReadMode) : Option ReadView :=
  (state.notes.find? (fun note => note.id == id)).map fun note =>
    let visible := note.memos.filter (fun memo => includeArchived || !memo.archived)
    let selected := match mode with
      | .latest => visible.reverse.take 1
      | .history offset limit => (visible.drop offset).take limit
    ⟨⟨note.id, note.summary, note.archived⟩, selected⟩

/-- [仮置き・観測表現] 一覧の一行。元: `workspace-notes-store.ts` /
`listWorkspaceNotes`。時刻を除き、短い本文だけを preview として扱う。 -/
structure ListItem where
  id : String
  summary : String
  archived : Bool
  latestMemoPreview : String
  deriving BEq, Repr

/-- [仮置き・観測表現] フィルタ後の一覧件数と、初回の一行以内の結果。 -/
structure Page where
  total : Nat
  items : List ListItem
  deriving BEq, Repr

/-- [設計と仮置き] summary と最新 memo preview、既定で archive note を除くことは
ADR 0085。`includeArchived` は note にのみ効き、preview は非 archive memo の末尾
から選ぶという仮置きの元は `workspace-notes-store.ts` / `listWorkspaceNotes`。
高々 1 note・短文に限り、時刻順・長文の切り詰め・一覧ページは記述しない。 -/
def list (state : State) (includeArchived : Bool) : Page :=
  let visible := state.notes.filter (fun note => includeArchived || !note.archived)
  let items := visible.map fun note =>
    let latest := (note.memos.filter (fun memo => !memo.archived)).reverse.head?
    ⟨note.id, note.summary, note.archived, latest.map (·.body) |>.getD ""⟩
  ⟨visible.length, items⟩

end WorkspaceNotesContract
