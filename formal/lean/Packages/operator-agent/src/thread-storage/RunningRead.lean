import «operator-agent».src.«thread-storage».Contract

/-! # 稼働中の operator の既読

保存位置は best effort。再開後は保存位置から復元し、遅れた相手投稿は再び未読になりうる。
投稿 occurrence の順序を用い、個別 ID、物理 I/O、処理完了は定めない。
-/
namespace ThreadStorageContract.RunningRead

structure View where
  session : Session
  positions : List (Nat × Nat)
  deriving DecidableEq, BEq, Repr

def position (s : View) (id : Nat) : Nat :=
  ((s.positions.find? (fun pair => pair.1 == id)).map Prod.snd).getD 0

def unread (s : View) (id : Nat) : List Entry :=
  ((ThreadStorageContract.pull s.session.durable id).drop (position s id)).filter
    (fun entry => entry.author == .assistant)

/-- 保存位置の更新は既読 slice の内部補助であり、独立した操作入口ではない。 -/
private def savePosition (s : State) (id pos : Nat) : State :=
  { s with readPositions := (s.readPositions.filter (fun item => item.1 != id)) ++ [(id, pos)] }

/-- 有効な pull は保存成否に関係なく稼働中の位置を進める。 -/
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

def stop (s : View) : View :=
  if s.session.running then { session := ThreadStorageContract.stop s.session, positions := [] } else s

def restart (s : View) : View :=
  if !s.session.running then
    { session := ThreadStorageContract.restart s.session, positions := s.session.durable.readPositions }
  else s

/-- 同期書込みの唯一の既読 slice 入口。書込みでは稼働中位置を進めない。 -/
def write (s : View) (op : Operation) (persisted : Bool) : View × Result :=
  let result := ThreadStorageContract.step s.session op persisted
  ({ s with session := result.1 }, result.2)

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

theorem unreadIsOther (s : View) (id : Nat) (entry : Entry)
    (member : entry ∈ unread s id) : entry.author = .assistant := by
  simp only [unread, List.mem_filter] at member
  simpa using member.2

theorem writeKeepsPosition (s : View) (op : Operation) (persisted : Bool) :
    (write s op persisted).1.positions = s.positions := by
  rfl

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
