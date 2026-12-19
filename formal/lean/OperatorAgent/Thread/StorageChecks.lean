import OperatorAgent.Thread.Storage
import OperatorAgent.ThreadDialogue.ReadChecks

/-! # 外部保存・再開の有限経路

既存の基底・Read の具体例と単純な External の充足例をつなぐ。実行時や実媒体の
到達性ではない。時刻や下部置換、進行中更新の停止後の選択は証明しない。
-/
namespace OperatorAgent.Thread.Storage.Checks

open OperatorAgent.ThreadDialogue

/-- この検査に使う状態全体を保存する単純な外部振る舞い。 -/
def io := External.Storage.exampleIO Durable

/-- 四操作を同じ保存状態について順に実行する例。 -/
def start := Examples.initial
/-- 新しい Thread を作る。 -/
def create : Sync.Action := .create .operator 1 11
/-- 作成後の view。 -/
def created := next start (Sync.event create)
/-- general の定義を変える。 -/
def redefine : Sync.Action := .redefine .operator general 20
/-- 定義変更後の view。 -/
def redefined := next created (Sync.event redefine)
/-- assistant が general に投稿する。 -/
def append : Sync.Action := .append .assistant general (.note 10)
/-- 投稿後の view。 -/
def appended := next redefined (Sync.event append)
/-- 作成した個別 Thread を archive する。 -/
def archive : Sync.Action := .archive .operator 1
/-- archive 後の view。 -/
def archived := next appended (Sync.event archive)

/-- 保存成功の場合、例の外部関係と Sync は同じ一段として接続できる。 -/
theorem successAvailable (s : View) (action : Sync.Action) (eligible : Sync.Eligible s action) :
    WriteStep io s action s.durable .success (next s (Sync.event action)).durable
      (next s (Sync.event action)) := ⟨rfl, eligible, rfl, rfl⟩

/-- 同じ有効操作について、既知失敗の経路も空ではない。 -/
theorem failureAvailable (s : View) (action : Sync.Action) (eligible : Sync.Eligible s action) :
    WriteStep io s action s.durable .failure s.durable s := ⟨rfl, eligible, rfl, rfl⟩

example : WriteStep io start create start.durable .success created.durable created := by
  apply successAvailable
  change Enabled start (.create .operator 1 11) ∧ True
  constructor <;> decide
example : WriteStep io created redefine created.durable .success redefined.durable redefined := by
  apply successAvailable
  change Enabled created (.redefine .operator general 20) ∧ True
  constructor <;> decide
example : WriteStep io redefined append redefined.durable .success appended.durable appended := by
  apply successAvailable
  change Enabled redefined (.append .assistant general (.note 10)) ∧ isArchived redefined general = false
  constructor <;> decide
example : WriteStep io appended archive appended.durable .success archived.durable archived := by
  apply successAvailable
  change Enabled appended (.archive .operator 1) ∧ True
  constructor <;> decide

/-- 同じ初期状態で作成が既知失敗すると、更新前の状態を保つ。 -/
example : WriteStep io start create start.durable .failure start.durable start := by
  apply failureAvailable
  change Enabled start (.create .operator 1 11) ∧ True
  constructor <;> decide

/-- 投稿を含む四操作の後の稼働中 Read view。 -/
def running : Read.View := ⟨archived, []⟩
/-- 確定状態を保って停止する。 -/
def stopped := Read.next running .stop
/-- 外部が返した確定状態を導入して再開する。 -/
def resumed := Read.next (installLoaded stopped archived.durable) .restart

example : StopStep io running archived.durable archived.durable stopped := by
  refine ⟨rfl, rfl, ?_⟩
  exact ⟨by decide, rfl⟩
example : ResumeStep io stopped archived.durable archived.durable resumed := by
  refine ⟨rfl, rfl, ?_⟩
  exact ⟨by decide, rfl⟩
example : Read.Step resumed (.pull .operator general) (Read.next resumed (.pull .operator general)) ∧
    (Read.next resumed (.pull .operator general)).shared.volatile.lastPull =
      some (general, archived.durable.entries.filter (fun entry => entry.thread == general)) ∧
    Read.unread (Read.next resumed (.pull .operator general)) general = [] := by
  apply resumeThenPull io (External.Storage.exampleLaws Durable) stopped resumed archived.durable
    archived.durable
  · exact ⟨rfl, rfl, ⟨by decide, rfl⟩⟩
  · change (findThread resumed.shared general).isSome = true
    decide

/-- 相手・自己の両投稿を pull 済みだが、保存位置はまだ進んでいない例。 -/
def pulled := ReadChecks.pulled
/-- pull 後の位置を別の外部操作で保存する。 -/
def saved := Read.next pulled (.recordPosition general 2)
/-- 保存した位置を含む状態で停止する。 -/
def stoppedSaved := Read.next saved .stop
/-- 保存位置を外部から読み込んで再開する。 -/
def resumedSaved := Read.next (installLoaded stoppedSaved saved.shared.durable) .restart
/-- 位置を保存せず停止する。 -/
def stoppedUnsaved := Read.next pulled .stop
/-- 未更新の保存位置を外部から読み込んで再開する。 -/
def resumedUnsaved := Read.next (installLoaded stoppedUnsaved pulled.shared.durable) .restart

example : PositionWriteStep io pulled general 2 pulled.shared.durable .success
    saved.shared.durable saved := by
  refine ⟨rfl, ?_, rfl, rfl⟩
  decide
example : PositionWriteStep io pulled general 2 pulled.shared.durable .failure
    pulled.shared.durable pulled := by
  refine ⟨rfl, ?_, rfl, rfl⟩
  decide
example : StopStep io saved saved.shared.durable saved.shared.durable stoppedSaved := by
  exact ⟨rfl, rfl, ⟨by decide, rfl⟩⟩
example : ResumeStep io stoppedSaved saved.shared.durable saved.shared.durable resumedSaved := by
  exact ⟨rfl, rfl, ⟨by decide, rfl⟩⟩
example : StopStep io pulled pulled.shared.durable pulled.shared.durable stoppedUnsaved := by
  exact ⟨rfl, rfl, ⟨by decide, rfl⟩⟩
example : ResumeStep io stoppedUnsaved pulled.shared.durable pulled.shared.durable resumedUnsaved := by
  exact ⟨rfl, rfl, ⟨by decide, rfl⟩⟩

-- 自己投稿は未読にならず、保存が遅れると相手投稿だけが再出現する。
#guard Read.unread ReadChecks.own general == [⟨general, .assistant, .note 10⟩]
#guard Read.unread pulled general == []
#guard Read.unread resumedSaved general == []
#guard Read.unread resumedUnsaved general == [⟨general, .assistant, .note 10⟩]

#print axioms successAvailable
#print axioms failureAvailable

end OperatorAgent.Thread.Storage.Checks
