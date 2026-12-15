import «operator-agent».src.«thread-storage».Contract

/-! # 稼働中の operator の既読

保存位置は best effort。再開後は保存位置から復元し、遅れた相手投稿は再び未読になりうる。
投稿 occurrence の順序を用い、個別 ID、物理 I/O、処理完了は定めない。
-/
namespace ThreadStorageContract.RunningRead

/-- 保存済み位置を含む session と、稼働中だけのスレッド別読み出し位置を重ねる。 -/
structure View where
  session : Session
  positions : List (Nat × Nat)
  deriving DecidableEq, BEq, Repr

/-- 稼働中に読み出したスレッド内 prefix の長さ。未設定なら 0。保存位置とは別。 -/
def position (s : View) (id : Nat) : Nat :=
  ((s.positions.find? (fun pair => pair.1 == id)).map Prod.snd).getD 0

/-- 稼働中位置より後の相手投稿だけを返す。operator の自己投稿は未読に含めない。 -/
def unread (s : View) (id : Nat) : List Entry :=
  ((ThreadStorageContract.pull s.session.durable id).drop (position s id)).filter
    (fun entry => entry.author == .assistant)

/-- 保存位置の更新は既読 slice の内部補助であり、独立した操作入口ではない。 -/
private def savePosition (s : State) (id pos : Nat) : State :=
  { s with readPositions := (s.readPositions.filter (fun item => item.1 != id)) ++ [(id, pos)] }

/--
稼働中かつ対象が存在する pull は、保存成否に関係なく稼働中の位置を履歴末尾へ進める。
`save` は位置保存の外部観測であり best effort。保存されなければ再開後に未読が再出現しうる。
-/
def pull (s : View) (id : Nat) (save : Bool) : View :=
  if s.session.running && (findThread s.session.durable id).isSome then
    let entries := ThreadStorageContract.pull s.session.durable id
    let durable := if save then savePosition s.session.durable id entries.length else s.session.durable
    { session := { s.session with durable := durable, volatile := ⟨some (id, entries)⟩ }
      positions := (s.positions.filter (fun pair => pair.1 != id)) ++ [(id, entries.length)] }
  else s

/-- 稼働中の位置以下の保存成功だけを反映し、遅れを許す。 -/
def record (s : View) (id pos : Nat) : View :=
  if s.session.running && (findThread s.session.durable id).isSome && pos ≤ position s id then
    { s with session := { s.session with durable := savePosition s.session.durable id pos } }
  else s

/-- 稼働中なら保存済み状態を保持して停止し、一時状態と稼働中位置を消す。 -/
def stop (s : View) : View :=
  if s.session.running then { session := ThreadStorageContract.stop s.session, positions := [] } else s

/-- 停止中なら再開し、保存済み位置から稼働中位置を復元する。 -/
def restart (s : View) : View :=
  if !s.session.running then
    { session := ThreadStorageContract.restart s.session, positions := s.session.durable.readPositions }
  else s

/-- 同期書込みの唯一の既読 slice 入口。書込みでは稼働中位置を進めない。 -/
def write (s : View) (op : Operation) (persisted : Bool) : View × Result :=
  let result := ThreadStorageContract.step s.session op persisted
  ({ s with session := result.1 }, result.2)

/-- 稼働中で対象が存在すれば、位置保存の成否を問わず pull 後のそのスレッドは未読なし。 -/
theorem pullClearsUnread (s : View) (id : Nat) (save : Bool)
    (running : s.session.running = true) (existsThread : (findThread s.session.durable id).isSome = true) :
    unread (pull s id save) id = [] := by
  have noneFound : (s.positions.filter (fun pair => pair.1 != id)).find?
      (fun pair => pair.1 == id) = none := by
    apply List.find?_eq_none.mpr
    intro pair member
    simp only [List.mem_filter] at member
    simp_all
  cases save <;> simp [unread, pull, running, existsThread, position,
    ThreadStorageContract.pull, savePosition, List.find?_append, noneFound]

/-- 既読位置の保存は投稿履歴を変更しない。 -/
theorem recordKeepsHistory (s : View) (id pos : Nat) :
    (record s id pos).session.durable.entries = s.session.durable.entries := by
  simp [record]
  split <;> rfl

/-- pull 時の保存有無は投稿履歴を変更しない。 -/
theorem pullKeepsHistory (s : View) (id : Nat) (save : Bool) :
    (pull s id save).session.durable.entries = s.session.durable.entries := by
  cases save <;> simp [pull, savePosition] <;> split <;> rfl

/-- 未読一覧に含まれる投稿は必ず assistant の投稿である。 -/
theorem unreadIsOther (s : View) (id : Nat) (entry : Entry)
    (member : entry ∈ unread s id) : entry.author = .assistant := by
  simp only [unread, List.mem_filter] at member
  simpa using member.2

/-- 四種の同期書込みは、成否を問わず稼働中位置を変えず、過去の未読を位置更新で消さない。 -/
theorem writeKeepsPosition (s : View) (op : Operation) (persisted : Bool) :
    (write s op persisted).1.positions = s.positions := by
  rfl

/-- 稼働中からの停止・再開は保存状態を保ち、保存位置を稼働中位置として復元する。 -/
theorem stopRestartPreserves (s : View) (running : s.session.running = true) :
    (restart (stop s)).session.durable = s.session.durable ∧
    (restart (stop s)).positions = s.session.durable.readPositions := by
  simp [stop, restart, ThreadStorageContract.stop, ThreadStorageContract.restart, running]

#print axioms pullClearsUnread
#print axioms unreadIsOther
#print axioms recordKeepsHistory
#print axioms pullKeepsHistory
#print axioms writeKeepsPosition
#print axioms stopRestartPreserves

end ThreadStorageContract.RunningRead
