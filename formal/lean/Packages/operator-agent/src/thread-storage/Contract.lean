/-! # スレッド保存の局所契約（#1205）

実装前の新規設計。パスは仮の責務の置き場であり、対応する TypeScript モジュールや
保存先の存在、将来の配置を意味しない。値は意味上の抽象値であり、ID の生成・重複、
保存形式、I/O、競合の直列化、通知、watch、実行層の接続は対象外。
`State` は保存が確定した抽象状態であり、状態を変える操作は確定した結果を表す。
要求受付から確定までの進行、確定前の操作の反映、物理 I/O・障害時の耐久性・媒体からの
回収は保証しない。停止・再開は確定済み状態を引き継ぎ、モデル化した一時状態を初期化する。
通知など、この契約にない一時状態の実装や上下の接続は対象外。既読の記録は pull と別で、
記録しないことも可能。記録されない理由やあらゆる I/O 失敗の結果を定めず、既読値は
読了・処理・配送の証拠ではない。
-/
namespace ThreadStorageContract

/-- 書き込みの主体。 -/
inductive Author where
  | operator | assistant
  deriving DecidableEq, BEq, Repr

/-- 追記が手動か自動か。どちらも同じ archive 判定を通る。 -/
inductive WriteMode where
  | manual | automatic
  deriving DecidableEq, BEq, Repr

/-- 書き込みの内容は抽象値。意味の解釈や個々の書き込みの識別は扱わない。 -/
structure Entry where
  thread : Nat
  author : Author
  body : Nat
  deriving DecidableEq, BEq, Repr

/-- general 以外のスレッドの定義と archive 状態。ID 発行の規則は対象外。 -/
structure Thread where
  id : Nat
  definition : Nat
  archived : Bool
  deriving DecidableEq, BEq, Repr

/--
保存確定済みの抽象状態。general は常設で archive 不可能な別成分として持つ。
履歴と定義は別成分。既読値の範囲・単調性は定めない。
-/
structure State where
  generalDefinition : Nat
  threads : List Thread
  entries : List Entry
  readPositions : List (Nat × Nat)
  deriving DecidableEq, BEq, Repr

/-- general の抽象名。実際の ID の表現を決めない。 -/
def general : Nat := 0

/-- general だけを持ち、履歴と既読位置が空の初期状態。 -/
def initial (definition : Nat) : State := ⟨definition, [], [], []⟩

/-- general は常に存在し、archive されていない。 -/
def findThread (s : State) (id : Nat) : Option Thread :=
  if id == general then some ⟨general, s.generalDefinition, false⟩
  else s.threads.find? (fun thread => thread.id == id)

/-- archive されていないスレッドの一覧。順序は表示順の要求ではない。 -/
def listed (s : State) : List Thread :=
  ⟨general, s.generalDefinition, false⟩ :: s.threads.filter (fun thread => !thread.archived)

/-- 追記の結果。archive の拒否は不存在と区別し、理由を返す。 -/
inductive AppendResult where
  | written | archived | missing | notWritten
  deriving DecidableEq, BEq, Repr

/-- archive の結果。general の禁止は不存在と区別する。 -/
inductive ArchiveResult where
  | archived | generalForbidden | missing
  deriving DecidableEq, BEq, Repr

/-- 存在しない名前についてのみ新しいスレッドを作る。ID 発行や衝突回避は扱わない。 -/
def create (s : State) (id definition : Nat) : State :=
  if (findThread s id).isSome then s
  else { s with threads := s.threads ++ [⟨id, definition, false⟩] }

/-- 定義を変更する。存在しない場合は変更せず、履歴には触れない。 -/
def redefine (s : State) (id definition : Nat) : State :=
  if id == general then { s with generalDefinition := definition }
  else { s with threads := s.threads.map (fun thread =>
    if thread.id == id then { thread with definition := definition } else thread) }

/-- general は拒否し、その他は現在の状態に応じて archive する。 -/
def archive (s : State) (id : Nat) : State × ArchiveResult :=
  if id == general then (s, .generalForbidden)
  else if (findThread s id).isSome then
    ({ s with threads := s.threads.map (fun thread =>
      if thread.id == id then { thread with archived := true } else thread) }, .archived)
  else (s, .missing)

/--
追記時の状態を検査する。手動・自動とも archive 済みには理由を返し履歴を変えない。
`written` は外部から与える局所結果で、false の理由は定めない。成功はこの局所モデル内の
確定済みの抽象状態への更新であり、物理 I/O の耐久性や最終配送を意味しない。
-/
def append (s : State) (_mode : WriteMode) (entry : Entry) (written : Bool) : State × AppendResult :=
  match findThread s entry.thread with
  | none => (s, .missing)
  | some thread =>
    if thread.archived then (s, .archived)
    else if written then ({ s with entries := s.entries ++ [entry] }, .written)
    else (s, .notWritten)

/-- スレッドの履歴を読む。読んだだけでは既読位置を更新しない。 -/
def pull (s : State) (id : Nat) : List Entry :=
  s.entries.filter (fun entry => entry.thread == id)

/-- 既読位置を記録する。位置の妥当性や前後関係を検査しない。 -/
def recordPosition (s : State) (id position : Nat) : State :=
  if (findThread s id).isSome then
    { s with readPositions := (s.readPositions.filter (fun item => item.1 != id)) ++ [(id, position)] }
  else s

/-- 既読位置を記録しない場合は、明示的な操作を行わず状態を保つ。 -/
def skipPosition (s : State) : State := s

/-- この局所モデルが観測する一時状態。通知等の一時状態はモデル化しない。 -/
structure Volatile where
  lastPull : Option (Nat × List Entry)
  deriving DecidableEq, BEq, Repr

/-- 一時状態の初期値。 -/
def emptyVolatile : Volatile := ⟨none⟩

/-- 保存確定済み状態と、この局所モデル内の一時状態。 -/
structure Session where
  durable : State
  volatile : Volatile
  running : Bool
  deriving DecidableEq, BEq, Repr

/-- 稼働中かつ対象が存在する場合の pull。既読位置は変えない。 -/
def pullSession (s : Session) (id : Nat) : Session :=
  if s.running && (findThread s.durable id).isSome then
    { s with volatile := ⟨some (id, pull s.durable id)⟩ }
  else s

/-- 稼働中に既読の記録が確定した場合。pull と独立し、記録を必須としない。 -/
def recordSession (s : Session) (id position : Nat) : Session :=
  if s.running then { s with durable := recordPosition s.durable id position } else s

/-- 停止時には確定済み状態を保ち、このモデルの一時状態を初期化する。 -/
def stop (s : Session) : Session :=
  if s.running then { s with running := false, volatile := emptyVolatile } else s

/-- 再開時には確定済み状態を引き継ぎ、このモデルの一時状態を初期化する。 -/
def restart (s : Session) : Session :=
  if !s.running then { s with running := true, volatile := emptyVolatile } else s

end ThreadStorageContract
