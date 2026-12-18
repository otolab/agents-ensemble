import OperatorAgent.ThreadDialogue.Read
import OperatorAgent.ThreadDialogue.Examples

/-! # 稼働中既読の有限例

共有 view の実行可能な一段をつなぐ。停止・再開は確定済み抽象状態の範囲であり、
実装・物理保存や媒体回収との対応は示さない。
-/
namespace OperatorAgent.ThreadDialogue.ReadChecks

open OperatorAgent.ThreadDialogue

instance (s : Read.View) (e : Event) : Decidable (Read.Enabled s e) := by
  cases e <;> simp only [Read.Enabled] <;> infer_instance

/-- 相手の投稿、自己投稿、pull、同じ内容の新たな相手投稿。 -/
def start : Read.View := ⟨Examples.initial, []⟩
def firstEvent : Event := .append .assistant general (.note 10)
def ownEvent : Event := .append .operator general (.note 20)
def pullEvent : Event := .pull .operator general
def other := Read.next start firstEvent
def own := Read.next other ownEvent
def pulled := Read.next own pullEvent
def again := Read.next pulled firstEvent

example : Read.Step start firstEvent other := ⟨by decide, rfl⟩
example : Read.Step other ownEvent own := ⟨by decide, rfl⟩
example : Read.Step own pullEvent pulled := ⟨by decide, Or.inl rfl⟩
example : Read.Step pulled firstEvent again := ⟨by decide, rfl⟩

#guard Read.unread other general == [⟨general, .assistant, .note 10⟩]
#guard Read.unread own general == [⟨general, .assistant, .note 10⟩]
#guard Read.unread pulled general == []
#guard Read.unread again general == [⟨general, .assistant, .note 10⟩]
/-- 同じ pull で既読位置の保存が確定した場合。 -/
def pulledWithSaved : Read.View :=
  { pulled with shared := { pulled.shared with durable :=
    { pulled.shared.durable with readPositions := [(general, 2)] } } }
example : Read.Step own pullEvent pulledWithSaved := ⟨by decide, Or.inr rfl⟩

/-- 保存が追いつかなければ再開後に相手投稿が未読として再出現する。 -/
def stopped := Read.next pulled .stop
def resumed := Read.next stopped .restart
example : Read.Step pulled .stop stopped := ⟨by decide, rfl⟩
example : Read.Step stopped .restart resumed := ⟨by decide, rfl⟩
#guard Read.unread resumed general == [⟨general, .assistant, .note 10⟩]

/-- 保存された場合は再開後も既読。自己投稿はいずれも未読にならない。 -/
def stoppedSaved := Read.next pulledWithSaved .stop
def resumedSaved := Read.next stoppedSaved .restart
example : Read.Step pulledWithSaved .stop stoppedSaved := ⟨by decide, rfl⟩
example : Read.Step stoppedSaved .restart resumedSaved := ⟨by decide, rfl⟩
#guard Read.unread resumedSaved general == []

/-- pull と独立した保存操作は、稼働中の位置以下なら遅れも許す。 -/
def recorded := Read.next pulled (.recordPosition general 2)
example : Read.Step pulled (.recordPosition general 2) recorded := ⟨by decide, rfl⟩
example : Read.Enabled pulled (.recordPosition general 1) := by decide
example : ¬ Read.Enabled pulled (.recordPosition general 3) := by decide
#guard Read.unread (Read.next (Read.next recorded .stop) .restart) general == []

end OperatorAgent.ThreadDialogue.ReadChecks
