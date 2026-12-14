import «operator-agent».src.«thread-storage».Contract

/-! # 稼働中の operator の既読

保存済み位置は best effort。停止・再開後はその位置から復元するため、保存が遅れた
相手投稿は再び未読になりうる。この slice は実装や保存方式ではない。履歴中の順序による
occurrence を使い、個別 ID や処理完了を定めない。
-/
namespace ThreadStorageContract.RunningRead

/-- 既存の局所 session に、稼働中だけの読み出し位置を重ねる。 -/
structure View where
  session : Session
  positions : List (Nat × Nat)
  deriving DecidableEq, BEq, Repr

/-- スレッドの読み出し済み prefix の長さ。 -/
def position (s : View) (id : Nat) : Nat :=
  ((s.positions.find? (fun pair => pair.1 == id)).map Prod.snd).getD 0

/-- 自己投稿は未読対象外。assistant の投稿は pull まで未読。 -/
def unread (s : View) (id : Nat) : List Entry :=
  ((ThreadStorageContract.pull s.session.durable id).drop (position s id)).filter
    (fun entry => entry.author == .assistant)

/-- pull は稼働中の既読を必ず進める。`save` は位置保存が確定したかの外部観測であり、
保存を必須とせず、保存完了根拠の取得や物理 I/O は表さない。 -/
def pull (s : View) (id : Nat) (save : Bool) : View :=
  if s.session.running && (findThread s.session.durable id).isSome then
    let pulled := pullSession s.session id
    let count := (ThreadStorageContract.pull s.session.durable id).length
    { session := if save then { pulled with durable := recordPosition pulled.durable id count } else pulled
      positions := (s.positions.filter (fun pair => pair.1 != id)) ++ [(id, count)] }
  else s

/-- 保存位置は稼働中の位置を越えず、遅れは許す。失敗や保存頻度は定めない。 -/
def record (s : View) (id pos : Nat) : View :=
  if pos ≤ position s id then { s with session := recordSession s.session id pos } else s

/-- 停止時は確定済み状態を維持し、稼働中の読み出し位置を消す。 -/
def stop (s : View) : View :=
  if s.session.running then { session := ThreadStorageContract.stop s.session, positions := [] } else s

/-- 再開時は保存済み位置を稼働中の位置に復元する。 -/
def restart (s : View) : View :=
  if !s.session.running then
    { session := ThreadStorageContract.restart s.session, positions := s.session.durable.readPositions }
  else s

/-- 確定した追記の局所結果を反映しても、稼働中の既読位置は進めない。 -/
def append (s : View) (mode : WriteMode) (entry : Entry) (written : Bool) : View × AppendResult :=
  if s.session.running then
    let result := ThreadStorageContract.append s.session.durable mode entry written
    ({ s with session := { s.session with durable := result.1 } }, result.2)
  else (s, .notWritten)

/-- 保存の成否に関係なく、有効な pull は相手投稿を稼働中に既読にする。 -/
theorem pullClearsUnread (s : View) (id : Nat) (save : Bool)
    (running : s.session.running = true) (existsThread : (findThread s.session.durable id).isSome = true) :
    unread (pull s id save) id = [] := by
  have noneFound : (s.positions.filter (fun pair => pair.1 != id)).find?
      (fun pair => pair.1 == id) = none := by
    apply List.find?_eq_none.mpr
    intro pair member
    simp only [List.mem_filter] at member
    simp_all
  cases save <;> simp [unread, pull, pullSession, running, existsThread, position,
    ThreadStorageContract.pull, recordPosition, List.find?_append, noneFound]

/-- 未読に入る投稿は必ず assistant の投稿。 -/
theorem unreadIsOther (s : View) (id : Nat) (entry : Entry)
    (member : entry ∈ unread s id) : entry.author = .assistant := by
  simp only [unread, List.mem_filter] at member
  simpa using member.2

/-- 追記だけでは、自己投稿を含め稼働中の位置は進まない。 -/
theorem appendKeepsPosition (s : View) (mode : WriteMode) (entry : Entry) (written : Bool) :
    (append s mode entry written).1.positions = s.positions := by
  simp [append]; split <;> rfl

/-- 停止・再開は確定済み状態を維持し、保存位置から稼働中の位置を復元する。 -/
theorem stopRestartPreserves (s : View) (running : s.session.running = true) :
    (restart (stop s)).session.durable = s.session.durable ∧
    (restart (stop s)).positions = s.session.durable.readPositions := by
  simp [stop, restart, ThreadStorageContract.stop, ThreadStorageContract.restart, running]

#print axioms pullClearsUnread
#print axioms unreadIsOther
#print axioms appendKeepsPosition
#print axioms stopRestartPreserves

end ThreadStorageContract.RunningRead
