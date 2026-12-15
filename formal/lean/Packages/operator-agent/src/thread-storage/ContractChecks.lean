import «operator-agent».src.«thread-storage».OrderedWrites

/-! # 同期保存・受付順・既読の性質と有限例

外部観測や実装との対応、物理保存、上下 refinement は証明しない。
-/
namespace ThreadStorageContractChecks

open ThreadStorageContract
open ThreadStorageContract.RunningRead
open ThreadStorageContract.OrderedWrites

/-- 任意の同期操作の成功は保存完了の外部観測を伴い、唯一の保存状態に更新を反映する。 -/
theorem successApplied (s : Session) (op : Operation) (persisted : Bool)
    (h : (step s op persisted).2 = .success) :
    persisted = true ∧ (step s op persisted).1.durable = applyChange s.durable op := by
  cases hr : s.running <;> cases he : rejection s.durable op <;> cases persisted <;>
    simp_all [step]

/-- 成功には対象の検証成功も必要。 -/
theorem successValid (s : Session) (op : Operation) (persisted : Bool)
    (h : (step s op persisted).2 = .success) : rejection s.durable op = none := by
  cases hr : s.running <;> cases he : rejection s.durable op <;> cases persisted <;>
    simp_all [step]

/-- 成功後も session は稼働中。 -/
theorem successRunning (s : Session) (op : Operation) (persisted : Bool)
    (h : (step s op persisted).2 = .success) : (step s op persisted).1.running = true := by
  cases hr : s.running <;> cases he : rejection s.durable op <;> cases persisted <;>
    simp_all [step]

/-- 成功以外の結果は保存状態と一時状態を含めて変更しない。 -/
theorem nonSuccessUnchanged (s : Session) (op : Operation) (persisted : Bool)
    (h : (step s op persisted).2 ≠ .success) : (step s op persisted).1 = s := by
  cases hr : s.running <;> cases he : rejection s.durable op <;> cases persisted <;>
    simp_all [step]

/-- 検証を通った稼働中の操作は、保存失敗を明示し全状態を維持する。 -/
theorem persistenceFailure (s : Session) (op : Operation)
    (running : s.running = true) (valid : rejection s.durable op = none) :
    step s op false = (s, .persistenceFailed) := by
  simp [step, running, valid]

/-- 停止中は保存観測の値に関係なく、状態を変えず停止中の結果を返す。 -/
theorem stoppedDistinct (s : Session) (op : Operation) (persisted : Bool)
    (stopped : s.running = false) : step s op persisted = (s, .stopped) := by
  simp [step, stopped]

/-- 稼働中でも検証で拒否された操作は、保存観測に関係なく理由を返し状態を変えない。 -/
theorem rejectedUnchanged (s : Session) (op : Operation) (persisted : Bool)
    (running : s.running = true) (reason : Rejection)
    (invalid : rejection s.durable op = some reason) :
    step s op persisted = (s, .rejected reason) := by
  simp [step, running, invalid]

/-- 稼働中の非 archive スレッドでは、同一 ID の投稿があれば理由付きで拒否する。 -/
theorem duplicateEntryRejected (s : Session) (mode : WriteMode) (entry : Entry)
    (persisted : Bool) (running : s.running = true) (thread : Thread)
    (found : findThread s.durable entry.thread = some thread) (active : thread.archived = false)
    (existing : (resolve s.durable ⟨entry.thread, entry.id⟩).isSome = true) :
    step s (.append mode entry) persisted = (s, .rejected .duplicateEntry) := by
  simp [step, rejection, running, found, active, existing]

/-- 成功した追記は同じ状態への直後の pull に現れる。 -/
theorem appendImmediatelyReadable (s : Session) (mode : WriteMode) (entry : Entry)
    (persisted : Bool) (h : (step s (.append mode entry) persisted).2 = .success) :
    pull (step s (.append mode entry) persisted).1.durable entry.thread =
      pull s.durable entry.thread ++ [entry] := by
  rw [(successApplied s _ persisted h).2]
  simp [applyChange, ThreadStorageContract.pull]

/-- 作成成功は直後の保存状態に新しい定義を含む。 -/
theorem createImmediatelyPresent (s : Session) (id definition : Nat) (persisted : Bool)
    (h : (step s (.create id definition) persisted).2 = .success) :
    ⟨id, definition, false⟩ ∈ (step s (.create id definition) persisted).1.durable.threads := by
  rw [(successApplied s _ persisted h).2]
  simp [applyChange]

/-- 作成成功直後の検索は新しい定義を返す。 -/
theorem createImmediatelyReadable (s : Session) (id definition : Nat) (persisted : Bool)
    (h : (step s (.create id definition) persisted).2 = .success) :
    findThread (step s (.create id definition) persisted).1.durable id =
      some ⟨id, definition, false⟩ := by
  have valid := successValid s (.create id definition) persisted h
  have missing : findThread s.durable id = none := by
    cases hf : findThread s.durable id <;> simp_all [rejection]
  have notGeneral : (id == general) = false := by
    cases hi : (id == general) <;> simp_all [findThread]
  simp only [findThread, notGeneral, Bool.false_eq_true, ite_false] at missing
  rw [(successApplied s _ persisted h).2]
  simp [applyChange, findThread, notGeneral, List.find?_append, missing]

/-- 定義変更成功は直後の状態に変更を適用する。 -/
theorem redefineImmediatelyApplied (s : Session) (id definition : Nat) (persisted : Bool)
    (h : (step s (.redefine id definition) persisted).2 = .success) :
    (step s (.redefine id definition) persisted).1.durable =
      applyChange s.durable (.redefine id definition) :=
  (successApplied s _ persisted h).2

/-- 対象が事前に見つかり定義変更が成功すれば、直後の検索は新しい定義を返す。 -/
theorem redefineImmediatelyReadable (s : Session) (id definition : Nat) (persisted : Bool)
    (thread : Thread) (found : findThread s.durable id = some thread)
    (h : (step s (.redefine id definition) persisted).2 = .success) :
    findThread (step s (.redefine id definition) persisted).1.durable id =
      some { thread with definition := definition } := by
  rw [(successApplied s _ persisted h).2]
  by_cases g : id = general
  · subst id
    simp [findThread] at found
    subst thread
    simp [findThread, applyChange]
  · simp [findThread, g] at found
    have eqid : thread.id = id := by simpa using List.find?_some found
    have pred : (fun x : Thread =>
        (if x.id = id then { x with definition := definition } else x).id == id) =
        (fun x : Thread => x.id == id) := by
      funext x
      split <;> rfl
    simp [findThread, applyChange, g, List.find?_map, Function.comp_def, pred, found, eqid]

/-- archive 成功後の保存状態には、対象に対する archive 更新が適用されている。 -/
theorem archiveImmediatelyApplied (s : Session) (id : Nat) (persisted : Bool)
    (h : (step s (.archive id) persisted).2 = .success) :
    (step s (.archive id) persisted).1.durable = applyChange s.durable (.archive id) :=
  (successApplied s _ persisted h).2

/-- 成功した定義変更は、存在する対象を必ず新しい定義で読める。 -/
theorem redefineSuccessReadback (s : Session) (id definition : Nat) (persisted : Bool)
    (h : (step s (.redefine id definition) persisted).2 = .success) :
    ∃ thread, findThread s.durable id = some thread ∧
      findThread (step s (.redefine id definition) persisted).1.durable id =
        some { thread with definition := definition } := by
  have valid := successValid s (.redefine id definition) persisted h
  cases found : findThread s.durable id with
  | none => simp [rejection, found] at valid
  | some thread => exact ⟨thread, rfl, redefineImmediatelyReadable s id definition persisted thread found h⟩

/-- 対象が事前に見つかり archive が成功すれば、直後の検索は archive 済みを返す。 -/
theorem archiveImmediatelyReadable (s : Session) (id : Nat) (persisted : Bool)
    (thread : Thread) (found : findThread s.durable id = some thread)
    (h : (step s (.archive id) persisted).2 = .success) :
    findThread (step s (.archive id) persisted).1.durable id =
      some { thread with archived := true } := by
  have valid := successValid s (.archive id) persisted h
  have g : id ≠ general := by
    intro equal
    subst id
    simp [rejection] at valid
  rw [(successApplied s _ persisted h).2]
  simp [findThread, g] at found
  have eqid : thread.id = id := by simpa using List.find?_some found
  have pred : (fun x : Thread =>
      (if x.id = id then { x with archived := true } else x).id == id) =
      (fun x : Thread => x.id == id) := by
    funext x
    split <;> rfl
  simp [findThread, applyChange, g, List.find?_map, Function.comp_def, pred, found, eqid]

/-- 成功した archive は、存在する対象を必ず archive 済みとして読める。 -/
theorem archiveSuccessReadback (s : Session) (id : Nat) (persisted : Bool)
    (h : (step s (.archive id) persisted).2 = .success) :
    ∃ thread, findThread s.durable id = some thread ∧
      findThread (step s (.archive id) persisted).1.durable id =
        some { thread with archived := true } := by
  have valid := successValid s (.archive id) persisted h
  cases found : findThread s.durable id with
  | none =>
    simp [rejection, found] at valid
    split at valid <;> contradiction
  | some thread => exact ⟨thread, rfl, archiveImmediatelyReadable s id persisted thread found h⟩

/-- 投稿が先に成功すれば、同じスレッドの後続 archive の成否にかかわらず投稿は履歴に残る。 -/
theorem postBeforeArchive (s : Session) (mode : WriteMode) (entry : Entry)
    (p q : Bool) (h : (step s (.append mode entry) p).2 = .success) :
    pull (step (step s (.append mode entry) p).1 (.archive entry.thread) q).1.durable entry.thread =
      pull s.durable entry.thread ++ [entry] := by
  have history : (step (step s (.append mode entry) p).1 (.archive entry.thread) q).1.durable.entries =
      (step s (.append mode entry) p).1.durable.entries := by
    by_cases ok : (step (step s (.append mode entry) p).1 (.archive entry.thread) q).2 = .success
    · rw [(successApplied _ _ q ok).2]
      rfl
    · rw [nonSuccessUnchanged _ _ q ok]
  simp only [ThreadStorageContract.pull] at ⊢
  rw [history]
  exact appendImmediatelyReadable s mode entry p h

/-- 任意の保存状態で general は存在し、archive されていない。 -/
theorem generalPermanent (s : State) :
    findThread s general = some ⟨general, s.generalDefinition, false⟩ := by
  simp [findThread]

/-- 稼働中の general への archive は、保存観測に関係なく禁止理由を返し状態を保つ。 -/
theorem generalArchiveForbidden (s : Session) (persisted : Bool) (running : s.running = true) :
    step s (.archive general) persisted = (s, .rejected .generalForbidden) := by
  simp [step, running, rejection]

/-- 任意の保存状態で、一覧に含まれるスレッドは archive されていない。 -/
theorem listedNotArchived (s : State) (thread : Thread) (h : thread ∈ listed s) :
    thread.archived = false := by
  simp only [listed, List.mem_cons, List.mem_filter] at h
  rcases h with h | ⟨_, h⟩
  · subst thread; rfl
  · simpa using h

/-- 任意の同期操作は履歴を prefix として維持する。 -/
theorem stepKeepsPrefix (s : Session) (op : Operation) (persisted : Bool) :
    ∃ suffix, (step s op persisted).1.durable.entries = s.durable.entries ++ suffix := by
  by_cases h : (step s op persisted).2 = .success
  · rw [(successApplied s op persisted h).2]
    cases op <;> simp [applyChange]
    split <;> exact ⟨[], by simp⟩
  · rw [nonSuccessUnchanged s op persisted h]
    exact ⟨[], by simp⟩

/-- 追記以外の操作は成功・失敗にかかわらず投稿履歴を変えない。 -/
theorem metadataKeepsHistory (s : Session) (op : Operation) (persisted : Bool)
    (notAppend : ∀ mode entry, op ≠ .append mode entry) :
    (step s op persisted).1.durable.entries = s.durable.entries := by
  by_cases h : (step s op persisted).2 = .success
  · rw [(successApplied s op persisted h).2]
    cases op with
    | create => rfl
    | redefine => simp [applyChange]; split <;> rfl
    | archive => rfl
    | reopen => rfl
    | append mode entry => exact False.elim (notAppend mode entry rfl)
  · rw [nonSuccessUnchanged s op persisted h]

/-- 稼働中、対象が archive 済みなら手動・自動どちらの追記も理由付きで拒否し状態を保つ。 -/
theorem archivedRejects (s : Session) (mode : WriteMode) (entry : Entry) (persisted : Bool)
    (running : s.running = true) (thread : Thread)
    (found : findThread s.durable entry.thread = some thread) (archived : thread.archived = true) :
    step s (.append mode entry) persisted = (s, .rejected .archived) := by
  simp [step, running, rejection, found, archived]

/-- 存在する対象への archive が先に成功すれば、同じスレッドへの後続投稿は理由付きで拒否される。 -/
theorem archiveBeforePost (s : Session) (id : Nat) (thread : Thread) (entry : Entry)
    (mode : WriteMode) (p q : Bool) (same : entry.thread = id)
    (found : findThread s.durable id = some thread)
    (h : (step s (.archive id) p).2 = .success) :
    step (step s (.archive id) p).1 (.append mode entry) q =
      ((step s (.archive id) p).1, .rejected .archived) := by
  apply archivedRejects _ _ _ _ (successRunning s _ p h) { thread with archived := true }
  · simpa [same] using archiveImmediatelyReadable s id p thread found h
  · rfl

/-- 先頭が保存失敗を返せば、残りの有限列は失敗前と同じ状態から処理される。runtime の進行は示さない。 -/
theorem failureThenContinues (s : View) (op : Operation) (rest : List Request)
    (failed : step s.session op false = (s.session, .persistenceFailed)) :
    run s ((op, false) :: rest) = ((run s rest).1, .persistenceFailed :: (run s rest).2) := by
  simp [run, write, failed]

/-- 有限例: 同じ受付列で全操作を処理する。 -/
def start : View := ⟨⟨initial 10, emptyVolatile, true⟩, []⟩
/-- スレッド 1 の assistant 投稿例。 -/
def target : Entry := ⟨1, 1, .assistant, ⟨"first", 7⟩, none⟩
/-- スレッド 1 の operator 自己投稿例。 -/
def own : Entry := ⟨1, 2, .operator, ⟨"own", 8⟩, none⟩
/-- スレッド作成・定義変更を成功させた例の状態。 -/
def setup := (run start [(.create 1 20, true), (.redefine 1 21, true)]).1
#guard (run start [(.create 1 20, true), (.redefine 1 21, true)]).2 == [.success, .success]
#guard (findThread setup.session.durable 1).map Thread.definition == some 21
#guard (run start [(.create 1 20, false), (.create 1 20, true)]).2 == [.persistenceFailed, .success]
#guard (run setup [(.redefine 1 30, false), (.redefine 1 31, true)]).2 == [.persistenceFailed, .success]
#guard (findThread (run setup [(.redefine 1 30, false), (.redefine 1 31, true)]).1.session.durable 1).map Thread.definition == some 31

/-- 投稿を先に受け付け、その後 archive する有限列。 -/
def postThenArchive := run setup [(.append .automatic target, true), (.archive 1, true)]
/-- archive を先に受け付け、その後の投稿を拒否する有限列。 -/
def archiveThenPost := run setup [(.archive 1, true), (.append .manual target, true)]
#guard postThenArchive.2 == [.success, .success]
#guard pull postThenArchive.1.session.durable 1 == [target]
#guard resolve postThenArchive.1.session.durable ⟨1, 1⟩ == some target
#guard (write (write setup (.append .automatic target) true).1 (.append .automatic target) true).2 == .rejected .duplicateEntry
#guard archiveThenPost.2 == [.success, .rejected .archived]
#guard (write postThenArchive.1 (.reopen 1) false).2 == .persistenceFailed
#guard (write postThenArchive.1 (.reopen 99) true).2 == .rejected .missing
#guard (write postThenArchive.1 (.append .manual own) true).2 == .rejected .archived
#guard (run postThenArchive.1 [(.reopen 1, true), (.append .manual own, true)]).2 == [.success, .success]
#guard pull (run postThenArchive.1 [(.reopen 1, true), (.append .manual own, true)]).1.session.durable 1 == [target, own]
/-- reopen と追記の間の再 archive は、追記拒否として観測される。 -/
def reopenedThenArchived := run postThenArchive.1 [
  (.reopen 1, true), (.archive 1, true), (.append .manual own, true)]
#guard reopenedThenArchived.2 == [.success, .success, .rejected .archived]
#guard pull reopenedThenArchived.1.session.durable 1 == [target]
#guard pull archiveThenPost.1.session.durable 1 == []
#guard (run setup [(.append .automatic target, false), (.append .automatic target, true)]).2 == [.persistenceFailed, .success]
#guard pull (run setup [(.append .automatic target, false), (.append .automatic target, true)]).1.session.durable 1 == [target]
#guard (write (stop setup) (.append .manual target) false).2 == .stopped
#guard (write setup (.create 1 20) true).2 == .rejected .exists
#guard (write setup (.redefine 99 20) true).2 == .rejected .missing
#guard (write setup (.archive general) true).2 == .rejected .generalForbidden

/-- 相手投稿を成功させた既読例の状態。 -/
def withOther := (write setup (.append .automatic target) true).1
/-- 相手投稿の後に自己投稿した状態。過去の相手未読は残る。 -/
def withOwn := (write withOther (.append .manual own) true).1
/-- 位置を保存せず pull した状態。稼働中の未読は解消する。 -/
def pulled := RunningRead.pull withOwn 1 false
/-- pull と同時に位置が保存された例の状態。 -/
def saved := RunningRead.pull withOwn 1 true
#guard unread withOther 1 == [target]
#guard unread withOwn 1 == [target]
#guard unread pulled 1 == []
#guard unread (restart (stop pulled)) 1 == [target]
#guard unread (restart (stop saved)) 1 == []
#guard unread (restart (stop (record pulled 1 2))) 1 == []
#guard record pulled 1 3 == pulled

/-- 二つ目のスレッドも作成した状態。 -/
def multiSetup := (write setup (.create 2 22) true).1
/-- 二つ目のスレッドの相手投稿例。 -/
def otherThread : Entry := ⟨2, 1, .assistant, ⟨"other thread", 9⟩, none⟩

/-- 別スレッドの投稿と不存在の投稿を参照する例。 -/
def crossRef : Entry := ⟨2, 2, .operator, ⟨"reply", 10⟩, some ⟨1, 1⟩⟩
/-- 不存在の参照も保存でき、読取り時に解決できない。 -/
def missingRef : Entry := ⟨2, 3, .operator, ⟨"missing", 11⟩, some ⟨9, 9⟩⟩
/-- archive された参照先と、参照元の保存成功を含む履歴。 -/
def referencedArchive :=
  (write (write postThenArchive.1 (.create 2 22) true).1 (.append .manual crossRef) true).1
#guard resolve referencedArchive.session.durable ⟨1, 1⟩ == some target
#guard resolve referencedArchive.session.durable ⟨2, 2⟩ == some crossRef
#guard (write referencedArchive (.append .manual missingRef) true).2 == .success
#guard resolve (write referencedArchive (.append .manual missingRef) true).1.session.durable ⟨9, 9⟩ == none
/-- 両スレッドに相手投稿を追加した状態。 -/
def multiOther := (write (write multiSetup (.append .automatic target) true).1
  (.append .automatic otherThread) true).1
/-- 一方だけを pull し、もう一方の未読を維持する例。 -/
def multiPulled := RunningRead.pull multiOther 1 true
#guard unread multiPulled 1 == []
#guard unread multiPulled 2 == [otherThread]
#guard unread (restart (stop multiPulled)) 2 == [otherThread]

#print axioms successApplied
#print axioms successValid
#print axioms successRunning
#print axioms archiveBeforePost
#print axioms createImmediatelyReadable
#print axioms nonSuccessUnchanged
#print axioms persistenceFailure
#print axioms stoppedDistinct
#print axioms rejectedUnchanged
#print axioms duplicateEntryRejected
#print axioms appendImmediatelyReadable
#print axioms createImmediatelyPresent
#print axioms redefineImmediatelyApplied
#print axioms redefineImmediatelyReadable
#print axioms redefineSuccessReadback
#print axioms archiveSuccessReadback
#print axioms archiveImmediatelyApplied
#print axioms archiveImmediatelyReadable
#print axioms postBeforeArchive
#print axioms generalPermanent
#print axioms generalArchiveForbidden
#print axioms listedNotArchived
#print axioms stepKeepsPrefix
#print axioms metadataKeepsHistory
#print axioms archivedRejects
#print axioms failureThenContinues

end ThreadStorageContractChecks
