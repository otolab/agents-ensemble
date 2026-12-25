import OperatorAgent.Thread.Storage
import OperatorAgent.Thread.StorageChecks
import «operator-agent».src.«thread-storage».ContractChecks

/-! # Thread の同期追記と保存下層の限定対応（#1314）

外部の確定状態と下層の唯一の保存状態を、投稿の順序付き (Thread ID, 相手か自己か)
だけで比較する。内容、下層の投稿 ID・ref・metadata、時刻、Thread 定義・archive、
既読位置は射影から落とす。上層／下層の追記が同じ対象・投稿者と同じ結果に対応する
ことは接続条件で、実行層の操作相関や全状態の置換ではない。
-/
namespace Bridges.ThreadStorage

open OperatorAgent.ThreadDialogue

/-- 上層投稿の観測可能な対象と投稿者。 -/
def upperEntry (entry : Entry) : Nat × Bool :=
  (entry.thread, entry.author == .assistant)

/-- 下層投稿から同じ対象と投稿者だけを観測する。 -/
def lowerEntry (entry : ThreadStorageContract.Entry) : Nat × Bool :=
  (entry.thread, entry.author == .assistant)

/-- 上層の確定履歴から内容を忘れた順序付き観測を得る。 -/
def upperHistory (state : Durable) : List (Nat × Bool) := state.entries.map upperEntry

/-- 下層の確定履歴から ID・本文・ref 等を忘れた順序付き観測を得る。 -/
def lowerHistory (state : ThreadStorageContract.State) : List (Nat × Bool) :=
  state.entries.map lowerEntry

/-- 外部の現在の確定状態と下層の単一保存状態が、指定の履歴観測で一致する。 -/
def Related {World : Type} (io : External.Storage.IO Durable World) (world : World)
    (session : ThreadStorageContract.Session) : Prop :=
  upperHistory (io.committed world) = lowerHistory session.durable

/--
有効な上層追記と検証を通った下層追記が、同じ対象・投稿者と成功を表すとき、
開始時の関係から更新後の関係を導く。下層の `successApplied` と上層の
`writePreserves` を使う。両者の実行順・同一性や保存結果の供給は仮定である。
-/
theorem appendSuccess {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : View) (before after : World)
    (actor : Actor) (id : Nat) (content : Content)
    (lower : ThreadStorageContract.Session) (mode : ThreadStorageContract.WriteMode)
    (entry : ThreadStorageContract.Entry)
    (initial : Related io before lower)
    (target : entry.thread = id) (author : (entry.author == .assistant) = (actor == .assistant))
    (upper : OperatorAgent.Thread.Storage.WriteStep io s (.append actor id content)
      before .success after t)
    (lowerSuccess : (ThreadStorageContract.step lower (.append mode entry) true).2 = .success) :
    Related io after (ThreadStorageContract.step lower (.append mode entry) true).1 ∧
    ThreadStorageContract.pull (ThreadStorageContract.step lower (.append mode entry) true).1.durable
        entry.thread = ThreadStorageContract.pull lower.durable entry.thread ++ [entry] ∧
    (next t (.pull .operator id)).volatile.lastPull =
      some (id, (s.durable.entries ++ [(⟨id, actor, content⟩ : Entry)]).filter
        (fun e => e.thread == id)) := by
  have committed := OperatorAgent.Thread.Storage.writePreserves io laws s t
    (.append actor id content) before after .success upper
  have sync := OperatorAgent.Thread.Storage.writeSuccessSync io s t (.append actor id content)
    before after upper
  have post := (Sync.successUsesExisting s t (.append actor id content) true sync).2
  have upperEntries : t.durable.entries = s.durable.entries ++ [⟨id, actor, content⟩] := by
    have active : isArchived s id = false := upper.2.1.2
    rw [post]
    simp [Sync.event, next, active, appendEntry]
  have lowerApplied := (ThreadStorageContractChecks.successApplied lower (.append mode entry)
    true lowerSuccess).2
  have beforeEntries : upperHistory s.durable = lowerHistory lower.durable := by
    simpa [Related, upper.1] using initial
  refine ⟨?_, ThreadStorageContractChecks.appendImmediatelyReadable lower mode entry true lowerSuccess,
    Sync.appendImmediatelyReadable s t actor id content true sync⟩
  simp only [Related, committed, upperHistory, lowerHistory, upperEntries, lowerApplied,
    ThreadStorageContract.applyChange, List.map_append, List.map_cons, List.map_nil, upperEntry,
    lowerEntry, target, author]
  exact congrArg (fun history => history ++ [(id, actor == .assistant)]) beforeEntries

/--
既知失敗時には上層・外部・下層が元の履歴観測を保つ。下層の検証拒否や停止は
保存失敗に混ぜず、下層結果が `persistenceFailed` であることを要求する。
-/
theorem appendFailure {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : View) (before after : World)
    (actor : Actor) (id : Nat) (content : Content)
    (lower : ThreadStorageContract.Session) (mode : ThreadStorageContract.WriteMode)
    (entry : ThreadStorageContract.Entry)
    (initial : Related io before lower)
    (paired : entry.thread = id ∧ (entry.author == .assistant) = (actor == .assistant) ∧
      OperatorAgent.Thread.Storage.WriteStep io s (.append actor id content) before .failure after t ∧
      (ThreadStorageContract.step lower (.append mode entry) false).2 = .persistenceFailed) :
    Related io after (ThreadStorageContract.step lower (.append mode entry) false).1 ∧ t = s := by
  rcases paired with ⟨_, _, upper, lowerFailure⟩
  have lowerUnchanged := ThreadStorageContractChecks.nonSuccessUnchanged lower (.append mode entry)
    false (by rw [lowerFailure]; decide)
  have sync := OperatorAgent.Thread.Storage.writeFailureSync io s t (.append actor id content)
    before after upper
  have unchanged := (Sync.failureKeepsView s t (.append actor id content) false sync).2
  have same := OperatorAgent.Thread.Storage.writePreserves io laws s t (.append actor id content)
    before after .failure upper
  constructor
  · simpa [Related, same, unchanged, lowerUnchanged, upper.1] using initial
  · exact unchanged

/--
通常停止後に外部から読んで上層へ導入した履歴は、下層の停止・再開後の履歴と
同じ観測を保つ。保存済み位置の全体対応や未確定操作の復旧を示さない。
-/
theorem stopReadRestart {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : Read.View) (before after : World)
    (lower : ThreadStorageContract.RunningRead.View)
    (initial : Related io before lower.session)
    (stop : OperatorAgent.Thread.Storage.StopStep io s before after t)
    (lowerRunning : lower.session.running = true) :
    ∃ loaded resumed,
      OperatorAgent.Thread.Storage.ResumeStep io t after loaded resumed ∧
      upperHistory resumed.shared.durable =
        lowerHistory (ThreadStorageContract.RunningRead.restart
          (ThreadStorageContract.RunningRead.stop lower)).session.durable := by
  have lowerRestored := (ThreadStorageContract.RunningRead.stopRestartPreserves lower lowerRunning).1
  have stopped : t.shared.running = false := by
    rcases stop.2.2 with ⟨_, rfl⟩
    rfl
  obtain ⟨loaded, resumed, resume⟩ := OperatorAgent.Thread.Storage.resumeAvailable io laws t after stopped
  have resumedValue := (OperatorAgent.Thread.Storage.resumeUsesLoaded io laws t resumed after loaded resume)
  have extStop := laws.stop stop.2.1
  refine ⟨loaded, resumed, resume, ?_⟩
  simpa [resumedValue.2.1, resumedValue.1, extStop, lowerRestored, Related] using initial

#print axioms appendSuccess
#print axioms appendFailure
#print axioms stopReadRestart

end Bridges.ThreadStorage
