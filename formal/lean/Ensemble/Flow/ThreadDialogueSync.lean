import Ensemble.Flow.ThreadDialogueRead
import Ensemble.Flow.ThreadDialogueExamples

/-! # 同期書込みの上部 slice（#1205）

既存の成功遷移を再利用し、四種の操作の保存成功／失敗／停止を区別する。保存完了の
観測は外部前提であり物理 I/O の証明ではない。選択・通知や既読の他 slice との合成、
route / recordUnknown の実行層対応、下部への refinement は未証明。
-/
namespace Ensemble.Flow.ThreadDialogue.Sync

inductive Action where
  | create (actor : Actor) (id definition : Nat)
  | redefine (actor : Actor) (id definition : Nat)
  | append (actor : Actor) (id : Nat) (content : Content)
  | archive (actor : Actor) (id : Nat)
  deriving DecidableEq, BEq, Repr

def event : Action → Event
  | .create a id d => .create a id d
  | .redefine a id d => .redefine a id d
  | .append a id c => .append a id c
  | .archive a id => .archive a id

/-- archive 済みへの拒否は基底の ArchivedRejects で扱い、保存試行とは区別する。 -/
def Eligible (s : View) (a : Action) : Prop :=
  Enabled s (event a) ∧ match a with
  | .append _ id _ => isArchived s id = false
  | _ => True

inductive Result where
  | success | persistenceFailed | stopped
  deriving DecidableEq, BEq, Repr

/-- true は外部による同期保存完了の観測、false は保存失敗の観測。 -/
inductive Step : View → Action → Bool → Result → View → Prop where
  | success {s a} : Eligible s a → Step s a true .success (next s (event a))
  | failure {s a} : Eligible s a → Step s a false .persistenceFailed s
  | stopped {s a persisted} : s.running = false → Step s a persisted .stopped s

theorem successUsesExisting (s t : View) (a : Action) (persisted : Bool)
    (h : Step s a persisted .success t) : persisted = true ∧ t = next s (event a) := by
  cases h
  exact ⟨rfl, rfl⟩

theorem failureKeepsView (s t : View) (a : Action) (persisted : Bool)
    (h : Step s a persisted .persistenceFailed t) : persisted = false ∧ t = s := by
  cases h
  exact ⟨rfl, rfl⟩

theorem stoppedKeepsView (s t : View) (a : Action) (persisted : Bool)
    (h : Step s a persisted .stopped t) : s.running = false ∧ t = s := by
  cases h with
  | stopped stopped => exact ⟨stopped, rfl⟩

/-- 成功した追記の次の pull は更新済み履歴を観測する。 -/
theorem appendImmediatelyReadable (s t : View) (actor : Actor) (id : Nat) (content : Content)
    (persisted : Bool) (h : Step s (.append actor id content) persisted .success t) :
    (next t (.pull .operator id)).volatile.lastPull =
      some (id, (s.durable.entries ++ [(⟨id, actor, content⟩ : Entry)]).filter (fun e => e.thread == id)) := by
  cases h with
  | success eligible =>
    have active : isArchived s id = false := eligible.2
    simp [event, next, active, appendEntry]

/-- 有限例は上部成功遷移の再利用と失敗不変を確認する。 -/
def appendAction : Action := .append .assistant general (.note 10)
example : Step Examples.initial appendAction true .success
    (next Examples.initial (.append .assistant general (.note 10))) := by
  apply Step.success
  change Enabled Examples.initial (.append .assistant general (.note 10)) ∧
    isArchived Examples.initial general = false
  constructor <;> decide
example : Step Examples.initial appendAction false .persistenceFailed Examples.initial := by
  apply Step.failure
  change Enabled Examples.initial (.append .assistant general (.note 10)) ∧
    isArchived Examples.initial general = false
  constructor <;> decide

#print axioms successUsesExisting
#print axioms failureKeepsView
#print axioms stoppedKeepsView
#print axioms appendImmediatelyReadable

end Ensemble.Flow.ThreadDialogue.Sync
