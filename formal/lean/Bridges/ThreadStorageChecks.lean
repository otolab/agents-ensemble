import Bridges.ThreadStorage

/-! # Thread・外部保存・下部の限定対応の連続例

一回の非空追記の同期成功、続く既知失敗、通常停止、外部読取りと再開を同じ状態で
つなぐ。例はモデル内の到達可能性であり実装・物理保存との適合ではない。
-/
namespace Bridges.ThreadStorage.Checks

open OperatorAgent.ThreadDialogue

/-- 上部の確定状態を対象とする、単純な外部振る舞い。 -/
def io := External.Storage.exampleIO Durable
/-- general のみを含む上部の初期 view。 -/
def upper0 := Examples.initial
/-- general のみを含む下部の稼働中 session。 -/
def lower0 : ThreadStorageContract.Session :=
  ⟨ThreadStorageContract.initial 0, ThreadStorageContract.emptyVolatile, true⟩
/-- assistant の投稿。ID・本文・ref は下部だけの表現。 -/
def first : ThreadStorageContract.Entry :=
  ⟨ThreadStorageContract.general, 7, .assistant, ⟨"first", 3⟩, none⟩
/-- 同期成功後の上部 view。 -/
def upper1 := next upper0 (.append .assistant general (.note 10))
/-- 同期成功後の下部 session。 -/
def lower1 := (ThreadStorageContract.step lower0 (.append .manual first) true).1
/-- 後続の異なる投稿は保存に失敗する。 -/
def second : ThreadStorageContract.Entry :=
  ⟨ThreadStorageContract.general, 8, .assistant, ⟨"second", 4⟩, none⟩
/-- 既知失敗後の下部 session。 -/
def lower2 := (ThreadStorageContract.step lower1 (.append .manual second) false).1
/-- 上部停止に使う Read view。 -/
def running : Read.View := ⟨upper1, []⟩
/-- 通常停止後の上部 Read view。 -/
def stopped := Read.next running .stop
/-- 同じ失敗後の下部 Read view。 -/
def lowerRunning : ThreadStorageContract.RunningRead.View := ⟨lower2, []⟩

/-- 開始時は両方の履歴が空で、外部と下部の観測が一致する。 -/
theorem initialRelated : Related io upper0.durable lower0 := by rfl

/-- 一回目の上部追記が同期成功する。 -/
theorem firstUpper : OperatorAgent.Thread.Storage.WriteStep io upper0
    (.append .assistant general (.note 10)) upper0.durable .success upper1.durable upper1 := by
  refine ⟨rfl, ?_, rfl, rfl⟩
  change Enabled upper0 (.append .assistant general (.note 10)) ∧ isArchived upper0 general = false
  constructor <;> decide

/-- 同じ対象・投稿者の一回目の下部追記が同期成功する。 -/
theorem firstLower : (ThreadStorageContract.step lower0 (.append .manual first) true).2 = .success := by
  decide

/-- 追記成功後も、外部確定状態と下部の投稿観測が一致する。 -/
theorem afterSuccess : Related io upper1.durable lower1 := by
  exact (appendSuccess io (External.Storage.exampleLaws Durable) upper0 upper1 upper0.durable
    upper1.durable .assistant general (.note 10) lower0 .manual first initialRelated rfl rfl
    firstUpper firstLower).1

/-- 同じ一回目を失敗後の基点とする、二回目の上部保存失敗。 -/
theorem secondUpper : OperatorAgent.Thread.Storage.WriteStep io upper1
    (.append .assistant general (.note 20)) upper1.durable .failure upper1.durable upper1 := by
  refine ⟨rfl, ?_, rfl, rfl⟩
  change Enabled upper1 (.append .assistant general (.note 20)) ∧ isArchived upper1 general = false
  constructor <;> decide

/-- 二回目の下部追記は検証を通り、既知の保存失敗を返す。 -/
theorem secondLower :
    (ThreadStorageContract.step lower1 (.append .manual second) false).2 = .persistenceFailed := by
  decide

/-- 成功に続く既知失敗も、外部と下部の履歴観測を一致させる。 -/
theorem afterFailure : Related io upper1.durable lower2 := by
  exact (appendFailure io (External.Storage.exampleLaws Durable) upper1 upper1 upper1.durable
    upper1.durable .assistant general (.note 20) lower1 .manual second afterSuccess
    ⟨rfl, rfl, secondUpper, secondLower⟩).1

/-- 失敗後に通常停止し、外部で読んだ値を使って上部を再開した履歴は下部と対応する。 -/
theorem afterStopAndRead : ∃ loaded resumed,
    OperatorAgent.Thread.Storage.ResumeStep io stopped upper1.durable loaded resumed ∧
    upperHistory resumed.shared.durable =
      lowerHistory (ThreadStorageContract.RunningRead.restart
        (ThreadStorageContract.RunningRead.stop lowerRunning)).session.durable := by
  apply stopReadRestart io (External.Storage.exampleLaws Durable) running stopped
    upper1.durable upper1.durable lowerRunning afterFailure
  · exact ⟨rfl, rfl, ⟨by decide, rfl⟩⟩
  · decide

/-- 外部の確定状態を読んで導入し、上部で再開した具体 view。 -/
def resumed := Read.next (OperatorAgent.Thread.Storage.installLoaded stopped upper1.durable) .restart
/-- 同じ履歴の下部を停止・再開した具体 view。 -/
def lowerResumed := ThreadStorageContract.RunningRead.restart
  (ThreadStorageContract.RunningRead.stop lowerRunning)
/-- 再開した上部で general を pull した具体 view。 -/
def upperPulled := Read.next resumed (.pull .operator general)
/-- 再開した下部で general を pull した具体 view。 -/
def lowerPulled := ThreadStorageContract.RunningRead.pull lowerResumed general false

example : OperatorAgent.Thread.Storage.ResumeStep io stopped upper1.durable upper1.durable resumed :=
  ⟨rfl, rfl, ⟨by decide, rfl⟩⟩
example : Read.Step resumed (.pull .operator general) upperPulled := ⟨by decide, Or.inl rfl⟩
example : ThreadStorageContract.RunningRead.unread lowerPulled general = [] := by
  apply ThreadStorageContract.RunningRead.pullClearsUnread
  all_goals decide

-- 内容を忘れても非空の投稿と作者は残る。既知失敗は二つ目の投稿を追加しない。
#guard upperHistory upper1.durable == [(general, true)]
#guard lowerHistory lower2.durable == [(general, true)]
#guard (upperPulled.shared.volatile.lastPull.map (fun p => p.2.map upperEntry)) ==
  some [(general, true)]
#guard (lowerPulled.session.volatile.lastPull.map (fun p => p.2.map lowerEntry)) ==
  some [(general, true)]
#guard Read.unread upperPulled general == []

/-- 作者を変えた下部の投稿とは一致せず、比較は投稿者の食い違いを検出する。 -/
def differentAuthor : ThreadStorageContract.Entry := { first with author := .operator }
/-- 作者が違う下部追記の結果。 -/
def lowerDifferent := (ThreadStorageContract.step lower0 (.append .manual differentAuthor) true).1
example : ¬ Related io upper1.durable lowerDifferent := by
  change upperHistory upper1.durable ≠ lowerHistory lowerDifferent.durable
  decide

/-- 本文と metadata は観測から落とすので、この例では異なっても一致する。 -/
def differentBody : ThreadStorageContract.Entry := { first with body := ⟨"other", 99⟩ }
/-- 本文と metadata が違う下部追記の結果。 -/
def lowerDifferentBody := (ThreadStorageContract.step lower0 (.append .manual differentBody) true).1
example : Related io upper1.durable lowerDifferentBody := by rfl

#print axioms initialRelated
#print axioms firstUpper
#print axioms firstLower
#print axioms afterSuccess
#print axioms secondUpper
#print axioms secondLower
#print axioms afterFailure
#print axioms afterStopAndRead

end Bridges.ThreadStorage.Checks
