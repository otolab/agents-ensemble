import OperatorAgent.ThreadDialogue.Read
import OperatorAgent.ThreadDialogue.Examples

/-! # 同期書込みの上層 slice（#1205）

既存の成功遷移を再利用し、四種の操作の保存成功／失敗／停止を区別する。保存完了の
観測は外部前提であり物理 I/O の証明ではない。選択・通知や既読の他 slice との合成、
route / recordUnknown の実行層対応、下層への refinement は未証明。
-/
namespace OperatorAgent.ThreadDialogue.Sync

/-- 同期保存の上層 slice が扱う四種のスレッド操作。 -/
inductive Action where
  | create (actor : Actor) (id definition : Nat)
  | redefine (actor : Actor) (id definition : Nat)
  | append (actor : Actor) (id : Nat) (content : Content)
  | archive (actor : Actor) (id : Nat)
  deriving DecidableEq, BEq, Repr

/-- 同期操作を、既存の成功遷移で使う基底イベントへ対応付ける。 -/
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

/-- 有効な保存の成功・失敗と停止中を区別する上層の結果。拒否は基底で扱う。 -/
inductive Result where
  | success | persistenceFailed | stopped
  deriving DecidableEq, BEq, Repr

/--
有効な操作では true を同期保存完了、false を保存失敗の外部観測とし、成功だけ基底遷移を
使う。失敗と停止は view を保つ。観測の真正性・物理 I/O・他 slice との合成は示さない。
-/
inductive Step : View → Action → Bool → Result → View → Prop where
  | success {s a} : Eligible s a → Step s a true .success (next s (event a))
  | failure {s a} : Eligible s a → Step s a false .persistenceFailed s
  | stopped {s a persisted} : s.running = false → Step s a persisted .stopped s

/-- 成功した上層遷移は保存完了観測を伴い、対応する基底の成功状態に等しい。 -/
theorem successUsesExisting (s t : View) (a : Action) (persisted : Bool)
    (h : Step s a persisted .success t) : persisted = true ∧ t = next s (event a) := by
  cases h
  exact ⟨rfl, rfl⟩

/-- 上層の保存失敗は false の観測に対応し、保存済み・一時 view を変えない。 -/
theorem failureKeepsView (s t : View) (a : Action) (persisted : Bool)
    (h : Step s a persisted .persistenceFailed t) : persisted = false ∧ t = s := by
  cases h
  exact ⟨rfl, rfl⟩

/-- 停止中の上層操作は view を変えず、保存失敗とは別の結果を返す。 -/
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

/-- 有限例は上層成功遷移の再利用と失敗不変を確認する。 -/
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

end OperatorAgent.ThreadDialogue.Sync
