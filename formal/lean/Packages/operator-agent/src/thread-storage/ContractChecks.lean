import «operator-agent».src.«thread-storage».RunningRead
import «operator-agent».src.«thread-storage».OrderedWrites

/-! # スレッド保存の局所性質と有限例

Lean の局所モデルの検査であり、実装・物理保存・媒体からの回収や上下の refinement の証明ではない。
-/
namespace ThreadStorageContractChecks

open ThreadStorageContract

/-- general の検索は任意の局所状態で常に非 archive の本体を返す。 -/
theorem generalPermanent (s : State) :
    findThread s general = some ⟨general, s.generalDefinition, false⟩ := by
  simp [findThread]

/-- general の archive は状態を変えず、禁止の理由を返す。 -/
theorem generalArchiveForbidden (s : State) (persisted : Bool) :
    archive s general persisted = (s, .generalForbidden) := by
  simp [archive]

/-- 一覧に含まれるスレッドは archive されていない。 -/
theorem listedNotArchived (s : State) (thread : Thread) (h : thread ∈ listed s) :
    thread.archived = false := by
  simp only [listed, List.mem_cons, List.mem_filter] at h
  rcases h with h | ⟨_, h⟩
  · subst thread; rfl
  · simpa using h

/-- 定義変更は既存の履歴に触れない。 -/
theorem redefineKeepsHistory (s : State) (id definition : Nat) :
    (redefine s id definition).entries = s.entries := by
  simp [redefine]; split <;> rfl

/-- 作成は既存の履歴を変えない。 -/
theorem createKeepsHistory (s : State) (id definition : Nat) :
    (create s id definition).entries = s.entries := by
  simp [create]; split <;> rfl

/-- archive は既存の履歴を変えない。 -/
theorem archiveKeepsHistory (s : State) (id : Nat) (persisted : Bool) :
    (archive s id persisted).1.entries = s.entries := by
  unfold archive
  split <;> try rfl
  split <;> try rfl
  split <;> rfl

/-- 既読位置の記録は既存の履歴を変えない。 -/
theorem positionKeepsHistory (s : State) (id position : Nat) :
    (recordPosition s id position).entries = s.entries := by
  simp [recordPosition]; split <;> rfl

/-- 手動・自動の追記は、既存の履歴を同じ順序の prefix として残す。 -/
theorem appendKeepsPrefix (s : State) (mode : WriteMode) (entry : Entry) (written : Bool) :
    ∃ suffix, (append s mode entry written).1.entries = s.entries ++ suffix := by
  unfold append
  split
  · exact ⟨[], by simp⟩
  · split
    · exact ⟨[], by simp⟩
    · split
      · exact ⟨[entry], rfl⟩
      · exact ⟨[], by simp⟩

/-- 追記時に archive 済みなら、手動・自動とも理由を返し状態を変えない。 -/
theorem archivedRejects (s : State) (mode : WriteMode) (entry : Entry) (written : Bool)
    (thread : Thread) (found : findThread s entry.thread = some thread)
    (archived : thread.archived = true) :
    append s mode entry written = (s, .archived) := by
  simp [append, found, archived]

/-- 保存完了根拠がなければ追記は success を返さない。 -/
theorem appendSuccessNeedsPersistence (s : State) (mode : WriteMode) (entry : Entry)
    (persisted : Bool) (success : (append s mode entry persisted).2 = .written) :
    persisted = true := by
  cases persisted
  · unfold append at success
    split at success <;> simp_all
    split at success <;> simp_all
  · rfl

/-- archive の success にも保存完了根拠が必要。 -/
theorem archiveSuccessNeedsPersistence (s : State) (id : Nat) (persisted : Bool)
    (success : (archive s id persisted).2 = .archived) : persisted = true := by
  cases persisted
  · unfold archive at success
    split at success <;> simp_all
    split at success <;> simp_all
  · rfl

/-- 既読を記録しない分岐は状態を変更しない。 -/
theorem skipKeepsPosition (s : State) : (skipPosition s).readPositions = s.readPositions := by
  rfl

/-- pull は保存確定済みの状態を変更しない。 -/
theorem pullKeepsDurable (s : Session) (id : Nat) :
    (pullSession s id).durable = s.durable := by
  simp [pullSession]; split <;> rfl

/-- 稼働中の停止は保存確定済み状態を保ち、一時状態を初期化する。 -/
theorem stopPreserves (s : Session) (running : s.running = true) :
    (stop s).durable = s.durable ∧ (stop s).volatile = emptyVolatile ∧
      (stop s).running = false := by
  simp [stop, running]

/-- 停止中の再開は保存確定済み状態を引き継ぎ、一時状態を初期化する。 -/
theorem restartPreserves (s : Session) (stopped : s.running = false) :
    (restart s).durable = s.durable ∧ (restart s).volatile = emptyVolatile ∧
      (restart s).running = true := by
  simp [restart, stopped]

/-- 二本目のスレッドを作り、定義変更と二件の追記を行う。 -/
def created : State := create (initial 10) 1 20
/-- 手動の追記。 -/
def first : State := (append created .manual ⟨1, .operator, ⟨"30", 0⟩⟩ true).1
/-- 自動の追記。 -/
def second : State := (append first .automatic ⟨1, .assistant, ⟨"40", 0⟩⟩ true).1
/-- 定義の変更は履歴の訂正ではない。 -/
def redefined : State := redefine second 1 21
/-- archive 前に外部で保持された追記先。選択過程そのものはモデル化しない。 -/
def selectedId : Nat := 1
/-- 保持した追記先が、その後 archive された状態。 -/
def archivedState : State := (archive redefined selectedId true).1

#guard (findThread redefined 1).map Thread.definition == some 21
#guard redefined.entries == [⟨1, .operator, ⟨"30", 0⟩⟩, ⟨1, .assistant, ⟨"40", 0⟩⟩]
#guard (findThread redefined selectedId).map Thread.archived == some false
#guard (listed archivedState).map Thread.id == [general]
#guard append archivedState .manual ⟨selectedId, .operator, ⟨"50", 0⟩⟩ true == (archivedState, .archived)
#guard append archivedState .automatic ⟨selectedId, .assistant, ⟨"60", 0⟩⟩ false == (archivedState, .archived)
#guard append created .automatic ⟨1, .assistant, ⟨"70", 0⟩⟩ false == (created, .notWritten)
#guard pull second 1 == [⟨1, .operator, ⟨"30", 0⟩⟩, ⟨1, .assistant, ⟨"40", 0⟩⟩]
#guard (skipPosition second).readPositions == []
#guard (recordPosition second 1 99).readPositions == [(1, 99)]
#guard (recordPosition (recordPosition second 1 99) 1 2).readPositions == [(1, 2)]
#guard archive second general true == (second, .generalForbidden)
#guard archive second 1 false == (second, .pending)

/-- archive と general への追記を含む確定済み状態。 -/
def live : Session := ⟨(append archivedState .manual ⟨general, .operator, ⟨"80", 0⟩⟩ true).1,
  emptyVolatile, true⟩
/-- 基底 view の pull は保存済み位置を変えない。稼働中の既読は別 slice。 -/
def pulled : Session := pullSession live general
/-- pull とは別に既読位置の記録が確定した状態。 -/
def positioned : Session := recordSession pulled general 1
/-- 確定済みの位置を持って停止し、再開した状態。 -/
def resumed : Session := restart (stop positioned)
/-- 再開後、general に新しい書き込みが確定する。 -/
def withNewEntry : Session :=
  { resumed with durable := (append resumed.durable .automatic ⟨general, .assistant, ⟨"90", 0⟩⟩ true).1 }
/-- 基底 view の pull 後に保存位置を記録しない例。稼働中の既読は別 slice。 -/
def pulledAgain : Session := pullSession withNewEntry general
/-- 基底 view で記録しないまま停止・再開する例。未読の復元は別 slice で検査。 -/
def resumedWithoutUpdate : Session := restart (stop pulledAgain)

#guard pulled.volatile.lastPull == some (general, [⟨general, .operator, ⟨"80", 0⟩⟩])
#guard pulled.durable.readPositions == []
#guard positioned.durable.readPositions == [(general, 1)]
#guard resumed.durable == positioned.durable
#guard resumed.volatile == emptyVolatile && resumed.running
#guard resumed.durable.entries ==
  [⟨1, .operator, ⟨"30", 0⟩⟩, ⟨1, .assistant, ⟨"40", 0⟩⟩, ⟨general, .operator, ⟨"80", 0⟩⟩]
#guard (findThread resumed.durable 1).map Thread.definition == some 21
#guard (findThread resumed.durable 1).map Thread.archived == some true
#guard pulledAgain.volatile.lastPull == some (general,
  [⟨general, .operator, ⟨"80", 0⟩⟩, ⟨general, .assistant, ⟨"90", 0⟩⟩])
#guard resumedWithoutUpdate.durable.readPositions == [(general, 1)]
#guard resumedWithoutUpdate.volatile == emptyVolatile && resumedWithoutUpdate.running

/-- 稼働中の自己投稿・相手投稿の未読と pull。 -/
def readStart : RunningRead.View := ⟨⟨initial 10, emptyVolatile, true⟩, []⟩
def otherEntry : Entry := ⟨general, .assistant, ⟨"other", 7⟩⟩
def ownEntry : Entry := ⟨general, .operator, ⟨"own", 8⟩⟩
def readOther := (RunningRead.append readStart .automatic otherEntry true).1
def readOwn := (RunningRead.append readOther .manual ownEntry true).1
def readPulled := RunningRead.pull readOwn general false
def readPulledWithSaved := RunningRead.pull readOwn general true
def readNewOther := (RunningRead.append readPulled .automatic otherEntry true).1

#guard RunningRead.unread readOther general == [otherEntry]
#guard RunningRead.unread readOwn general == [otherEntry]
#guard RunningRead.unread readPulled general == []
#guard RunningRead.unread readNewOther general == [otherEntry]
#guard readPulledWithSaved.session.durable.readPositions == [(general, 2)]
#guard RunningRead.unread readPulledWithSaved general == []
#guard RunningRead.unread (RunningRead.restart (RunningRead.stop readPulled)) general == [otherEntry]
#guard RunningRead.unread (RunningRead.restart (RunningRead.stop readPulledWithSaved)) general == []
#guard RunningRead.unread
  (RunningRead.restart (RunningRead.stop (RunningRead.record readPulled general 2))) general == []
#guard (RunningRead.record readPulled general 3) == readPulled

/-- 他スレッドの未読・保存位置には触れない。 -/
def multiStart : RunningRead.View := ⟨⟨create (initial 10) 1 20, emptyVolatile, true⟩, []⟩
def multiOther : Entry := ⟨1, .assistant, ⟨"other thread", 9⟩⟩
def multiOne := (RunningRead.append multiStart .automatic multiOther true).1
def multiTwo := (RunningRead.append multiOne .automatic otherEntry true).1
def multiPulled := RunningRead.pull multiTwo general true
#guard RunningRead.unread multiPulled general == []
#guard RunningRead.unread multiPulled 1 == [multiOther]
#guard RunningRead.unread (RunningRead.restart (RunningRead.stop multiPulled)) 1 == [multiOther]

/-- 受付済み投稿の全列、保存根拠、別の可視 snapshot。 -/
def firstWrite : OrderedWrites.Write := ⟨.automatic, otherEntry⟩
def secondWrite : OrderedWrites.Write := ⟨.manual, ownEntry⟩
def queueStart := OrderedWrites.initial (initial 10)
def queued := OrderedWrites.accept (OrderedWrites.accept queueStart firstWrite) secondWrite
def waiting := OrderedWrites.resolve queued .waiting
def oneCommitted := OrderedWrites.resolve waiting .persisted
def bothCommitted := OrderedWrites.resolve oneCommitted .persisted

#guard queued.accepted == [firstWrite, secondWrite]
#guard waiting == queued
#guard oneCommitted.pending == [secondWrite]
#guard oneCommitted.completed == [(firstWrite, .written)]
#guard oneCommitted.committed.entries == [otherEntry]
#guard oneCommitted.visible.entries == []
#guard bothCommitted.committed.entries == [otherEntry, ownEntry]
#guard (OrderedWrites.publish bothCommitted).visible.entries == [otherEntry, ownEntry]

/-- archive 前の投稿は残り、archive 後の投稿は理由付きで拒否される。 -/
def threadStart := OrderedWrites.initial (create (initial 10) 1 20)
def threadWrite : OrderedWrites.Write := ⟨.manual, ⟨1, .operator, ⟨"thread", 0⟩⟩⟩
def beforeArchive := OrderedWrites.resolve (OrderedWrites.accept threadStart threadWrite) .persisted
def afterArchive := (OrderedWrites.archive beforeArchive 1 true).1
def rejectedAfter := OrderedWrites.resolve (OrderedWrites.accept afterArchive threadWrite) .waiting
def archivedFirst := (OrderedWrites.archive threadStart 1 true).1
def rejectedFirst := OrderedWrites.resolve (OrderedWrites.accept archivedFirst threadWrite) .persisted
/-- 受付後、確定前に archive された場合も、適用時の状態で拒否する。 -/
def acceptedBeforeArchive := OrderedWrites.accept threadStart threadWrite
def archivedWhilePending := (OrderedWrites.archive acceptedBeforeArchive 1 true).1
def rejectedPending := OrderedWrites.resolve archivedWhilePending .persisted

#guard beforeArchive.committed.entries == [threadWrite.entry]
#guard rejectedAfter.committed.entries == [threadWrite.entry]
#guard rejectedAfter.completed == [(threadWrite, .written), (threadWrite, .archived)]
#guard rejectedFirst.committed.entries == []
#guard rejectedFirst.completed == [(threadWrite, .archived)]
#guard rejectedPending.committed.entries == []
#guard rejectedPending.completed == [(threadWrite, .archived)]

#print axioms generalPermanent
#print axioms generalArchiveForbidden
#print axioms listedNotArchived
#print axioms redefineKeepsHistory
#print axioms createKeepsHistory
#print axioms archiveKeepsHistory
#print axioms positionKeepsHistory
#print axioms appendKeepsPrefix
#print axioms archivedRejects
#print axioms appendSuccessNeedsPersistence
#print axioms archiveSuccessNeedsPersistence
#print axioms skipKeepsPosition
#print axioms pullKeepsDurable
#print axioms stopPreserves
#print axioms restartPreserves

end ThreadStorageContractChecks
