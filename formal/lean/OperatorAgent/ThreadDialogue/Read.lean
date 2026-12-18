import OperatorAgent.ThreadDialogue.Model

/-! # 稼働中の operator の既読（#1205）

共有 view に重ねる稼働中の slice。既読は投稿 occurrence 単位で、スレッド内の順序を
位置として使う。operator の投稿は未読にせず、assistant の投稿は pull で既読になる。
既読位置の保存は best effort。保存されなければ停止・再開後に未読が再出現しうる。
`Step` は pull と同時に位置を保存する場合も表す。物理 I/O や媒体回収を表さず、
この位置は投稿 ID、処理完了、配送や意味理解の証拠ではない。
-/
namespace OperatorAgent.ThreadDialogue.Read

/-- 稼働中の view と、スレッド別の読み出し済み prefix の長さ。 -/
structure View where
  shared : ThreadDialogue.View
  positions : List (Nat × Nat)
  deriving DecidableEq, BEq, Repr

/-- スレッド内履歴の順序は共有履歴の順序。 -/
def entries (s : View) (id : Nat) : List Entry :=
  s.shared.durable.entries.filter (fun entry => entry.thread == id)

/-- 稼働中に読み出した位置。未設定なら先頭から未読候補。 -/
def position (s : View) (id : Nat) : Nat :=
  ((s.positions.find? (fun pair => pair.1 == id)).map Prod.snd).getD 0

/-- 未読は未 pull の suffix にある assistant の投稿のみ。 -/
def unread (s : View) (id : Nat) : List Entry :=
  ((entries s id).drop (position s id)).filter (fun entry => entry.author == .assistant)

/-- スレッドの prefix を、今回の pull が返した履歴の末尾へ進める。 -/
def markPulled (s : View) (id : Nat) : List (Nat × Nat) :=
  (s.positions.filter (fun pair => pair.1 != id)) ++ [(id, (entries s id).length)]

/-- 基底の有効条件に加え、保存位置が稼働中の読み出し位置を越えない。 -/
def Enabled (s : View) (e : ThreadDialogue.Event) : Prop :=
  ThreadDialogue.Enabled s.shared e ∧ match e with
  | .recordPosition id pos => pos ≤ position s id
  | _ => True

/-- pull で稼働中の既読を進め、停止時に消し、再開時に保存位置から復元する。 -/
def next (s : View) (e : ThreadDialogue.Event) : View :=
  { shared := ThreadDialogue.next s.shared e
    positions := match e with
      | .pull .operator id => markPulled s id
      | .stop => []
      | .restart => s.shared.durable.readPositions
      | _ => s.positions }

/-- pull は位置の保存なしでも成功し、同時に保存が確定することもある。
後者は外部の保存完了観測を前提とし、その取得や物理 I/O は表さない。 -/
def Step (s : View) (e : ThreadDialogue.Event) (t : View) : Prop :=
  Enabled s e ∧ match e with
  | .pull .operator id => t = next s e ∨
      t = { next s e with shared := { (next s e).shared with
        durable := { (next s e).shared.durable with readPositions :=
          (s.shared.durable.readPositions.filter (fun pair => pair.1 != id)) ++
            [(id, (entries s id).length)] } } }
  | _ => t = next s e

/-- **稼働中の既読**: operator の pull は返されたスレッドの全投稿を既読にする。
自己投稿はそもそも未読ではない。停止・再開以外の他の操作は位置を進めない。
停止時は一時位置を消し、再開時は保存済み位置を引き継ぐ。保存の成功や処理完了は保証しない。 -/
def ReadOnPull (s : View) (e : ThreadDialogue.Event) (t : View) : Prop :=
  match e with
  | .pull .operator id => unread t id = []
  | .stop => t.positions = []
  | .restart => t.positions = s.shared.durable.readPositions
  | _ => t.positions = s.positions

/-- 任意の履歴に対し、pull したスレッドの稼働中の未読は空になる。 -/
theorem pullClearsUnread (s : View) (id : Nat) :
    unread (next s (.pull .operator id)) id = [] := by
  have noneFound : (s.positions.filter (fun pair => pair.1 != id)).find?
      (fun pair => pair.1 == id) = none := by
    apply List.find?_eq_none.mpr
    intro pair member
    simp only [List.mem_filter] at member
    simp_all
  simp [unread, entries, position, next, markPulled, ThreadDialogue.next,
    List.find?_append, noneFound]

/-- pull・停止・再開以外の操作は稼働中の位置を進めない。 -/
theorem nonPullKeepsPositions (s : View) (e : ThreadDialogue.Event)
    (notPull : ∀ id, e ≠ .pull .operator id) (notStop : e ≠ .stop)
    (notRestart : e ≠ .restart) : (next s e).positions = s.positions := by
  cases e <;> simp_all [next]

/-- 定義された稼働中の一段は既読の性質を満たす。 -/
theorem readOnPull (s : View) (e : ThreadDialogue.Event) (t : View)
    (step : Step s e t) : ReadOnPull s e t := by
  rcases step with ⟨_, result⟩
  cases e with
  | pull actor id =>
    cases actor with
    | operator =>
      rcases result with rfl | rfl
      · exact pullClearsUnread s id
      · simpa [ReadOnPull, unread, entries, position, next, ThreadDialogue.next] using pullClearsUnread s id
    | assistant =>
      subst t
      rfl
  | _ =>
    subst t
    simp [ReadOnPull, next]

#print axioms pullClearsUnread
#print axioms nonPullKeepsPositions
#print axioms readOnPull

end OperatorAgent.ThreadDialogue.Read
