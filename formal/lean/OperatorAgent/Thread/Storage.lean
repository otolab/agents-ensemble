import OperatorAgent.Core.Wiring
import OperatorAgent.Thread.ThreadDialogue
import OperatorAgent.ThreadDialogue.Sync

/-! # 共有 Thread の保存と読取り：外部条件との接点（初稿）

既存の親 `Components.thread` / `storage` を参照し、ThreadDialogue の確定状態と
外部保存、全体履歴の観測を結ぶ。時刻を忘れた履歴への限定対応であり、Thread 外形の
全保証や他 slice の合成、実装・媒体への適合ではない。
-/
namespace OperatorAgent.Thread.Storage

open OperatorAgent.ThreadDialogue

/--
親の保存スロットとの構造的接点、採用する外部振る舞いの条件充足、Thread 履歴の射影。
`threadState` は ThreadDialogue の view に対応する親の状態であり、時刻付き entry は
`forgetEntry` で時刻を忘れる。任意の view の観測に関する条件であり、各定理に前後の
対応を別々に仮定して対応保存と呼ぶものではない。`storage` は構造的なスロット一致、
`history` は観測射影であり、親操作の詳細化でも運用時の観測供給でもない。
-/
structure Connection (c : OperatorAgent.Core.Components) {World : Type} (io : External.Storage.IO Durable World) where
  /-- 親の保存相手は具体化された既存 Mock。 -/
  storage : c.storage = External.Storage.toMock Durable World
  /-- この条件付き接続で扱う振る舞いが、その Mock の条件を満たす。 -/
  valid : (External.Storage.toMock Durable World).assumptions io
  /-- 基底 view に対応する、親の共有 Thread の状態。 -/
  threadState : (s : View) → ThreadDialogue.Unique s → c.thread.State
  /-- 親の対象参照を基底の ID として観測する。 -/
  forgetId : c.thread.ThreadId → Nat
  /-- 親の書込みから時刻を含む追加観測を忘れる。 -/
  forgetEntry : c.thread.Entry → Entry
  /-- 親の全体履歴は、時刻を忘れると基底の確定済み履歴と一致する。 -/
  history : ∀ s unique, (c.thread.history (threadState s unique)).map
    (fun item => (forgetId item.1, forgetEntry item.2)) =
      s.durable.entries.map (fun entry => (entry.thread, entry))

/--
同期操作の一段を、同じ対象更新・同じ外部結果で結ぶ。開始時の確定状態の一致と
既存 Sync の有効条件を要求する。成功・失敗の結果から次の view を決めるので、
後状態の対応を別途仮定しない。停止・理由付き拒否は保存を試みるこの関係の外にある。
-/
def WriteStep {World : Type} (io : External.Storage.IO Durable World) (s : View) (action : Sync.Action)
    (before : World) (result : External.Storage.WriteResult) (after : World)
    (t : View) : Prop :=
  io.committed before = s.durable ∧ Sync.Eligible s action ∧
  io.write before (next s (Sync.event action)).durable result after ∧
  t = match result with
    | .success => next s (Sync.event action)
    | .failure => s

/-- 同じ結果を使う一段は、既存 Sync の成功遷移を与える。 -/
theorem writeSuccessSync {World : Type} (io : External.Storage.IO Durable World) (s t : View) (action : Sync.Action)
    (before after : World) (step : WriteStep io s action before .success after t) :
    Sync.Step s action true .success t := by
  rcases step with ⟨_, eligible, _, rfl⟩
  exact Sync.Step.success eligible

/-- 同じ結果を使う一段は、既存 Sync の既知失敗遷移を与える。 -/
theorem writeFailureSync {World : Type} (io : External.Storage.IO Durable World) (s t : View) (action : Sync.Action)
    (before after : World) (step : WriteStep io s action before .failure after t) :
    Sync.Step s action false .persistenceFailed t := by
  rcases step with ⟨_, eligible, _, rfl⟩
  exact Sync.Step.failure eligible

/-- 四種の同期操作の成功・既知失敗は、開始時の一致から終了時の確定状態の一致を保つ。 -/
theorem writePreserves {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : View) (action : Sync.Action)
    (before after : World) (result : External.Storage.WriteResult)
    (step : WriteStep io s action before result after t) : io.committed after = t.durable := by
  rcases step with ⟨aligned, _, write, post⟩
  cases result with
  | success =>
    subst t
    exact laws.success write
  | failure =>
    subst t
    exact (laws.failure write).trans aligned

/--
同じ追記の同期成功は指定した確定状態を与え、既存の次の pull と親の履歴観測が
その状態に一致する。pull は上層 view の抽象操作であり、外部からの回収の必達ではない。
-/
theorem appendCommitted (c : OperatorAgent.Core.Components) {World : Type}
    (io : External.Storage.IO Durable World) (connection : Connection c io)
    (s t : View) (actor : Actor) (id : Nat) (content : Content) (before after : World)
    (step : WriteStep io s (.append actor id content) before .success after t)
    (unique : ThreadDialogue.Unique s) :
    ∃ uniqueAfter : ThreadDialogue.Unique t,
    io.committed after = t.durable ∧
    (next t (.pull .operator id)).volatile.lastPull =
      some (id, (s.durable.entries ++ [(⟨id, actor, content⟩ : Entry)]).filter
        (fun e => e.thread == id)) ∧
    (c.thread.history (connection.threadState t uniqueAfter)).map
      (fun item => (connection.forgetId item.1, connection.forgetEntry item.2)) =
      (io.committed after).entries.map (fun entry => (entry.thread, entry)) := by
  have sync := writeSuccessSync io s t (.append actor id content) before after step
  have post := (Sync.successUsesExisting s t (.append actor id content) true sync).2
  have same : io.committed after = t.durable := by
    simpa [Sync.event, post] using connection.valid.success step.2.2.1
  have base : OperatorAgent.ThreadDialogue.Step s (.append actor id content) t :=
    ⟨step.2.1.1, by simpa [Sync.event] using post⟩
  have uniqueAfter := ThreadDialogue.uniquePreserved s _ t base unique
  refine ⟨uniqueAfter, same, Sync.appendImmediatelyReadable s t actor id content true sync, ?_⟩
  simpa [same] using connection.history t uniqueAfter

/--
外部への指定は既存 Sync の追記後状態。同じ更新が成功し次の読取りが完了すれば、
読取値はその更新後状態。既存の pull と親の履歴射影も同じ結果に結びつく。
読取りの完了自体は保証しない。
-/
theorem appendSuccess (c : OperatorAgent.Core.Components) {World : Type} (io : External.Storage.IO Durable World)
    (connection : Connection c io) (s t : View) (actor : Actor) (id : Nat) (content : Content)
    (before after : World) (loaded : Durable)
    (step : WriteStep io s (.append actor id content) before .success after t)
    (unique : ThreadDialogue.Unique s)
    (read : io.read after loaded) :
    ∃ uniqueAfter : ThreadDialogue.Unique t, loaded = t.durable ∧
    (next t (.pull .operator id)).volatile.lastPull =
      some (id, (s.durable.entries ++ [(⟨id, actor, content⟩ : Entry)]).filter
        (fun e => e.thread == id)) ∧
    (c.thread.history (connection.threadState t uniqueAfter)).map
      (fun item => (connection.forgetId item.1, connection.forgetEntry item.2)) =
      loaded.entries.map (fun entry => (entry.thread, entry)) := by
  have sync := writeSuccessSync io s t (.append actor id content) before after step
  have applied := connection.valid.success step.2.2.1
  have result := connection.valid.read read
  have post := (Sync.successUsesExisting s t (.append actor id content) true sync).2
  have same : loaded = t.durable := by simpa [Sync.event, post] using result.trans applied
  have base : OperatorAgent.ThreadDialogue.Step s (.append actor id content) t :=
    ⟨step.2.1.1, by simpa [Sync.event] using post⟩
  have uniqueAfter := ThreadDialogue.uniquePreserved s _ t base unique
  refine ⟨uniqueAfter, same, Sync.appendImmediatelyReadable s t actor id content true sync, ?_⟩
  simpa [same] using connection.history t uniqueAfter

/-- 既知の保存失敗後、完了した読取りは開始時の共有状態を返し、Sync の view は不変。 -/
theorem knownFailure (c : OperatorAgent.Core.Components) {World : Type} (io : External.Storage.IO Durable World)
    (connection : Connection c io) (s t : View) (action : Sync.Action)
    (before after : World) (loaded : Durable)
    (step : WriteStep io s action before .failure after t)
    (read : io.read after loaded) :
    loaded = s.durable ∧ t = s := by
  exact ⟨(connection.valid.read read).trans ((connection.valid.failure step.2.2.1).trans step.1),
    (Sync.failureKeepsView s t action false (writeFailureSync io s t action before after step)).2⟩

/-- 他の更新を含まない停止の後、読取りが完了すれば、停止前の確定状態を返す。 -/
theorem stoppedRead (c : OperatorAgent.Core.Components) {World : Type} (io : External.Storage.IO Durable World)
    (connection : Connection c io) (s : View) (before after : World) (loaded : Durable)
    (aligned : io.committed before = s.durable) (stop : io.stop before after)
    (read : io.read after loaded) : loaded = s.durable :=
  (connection.valid.read read).trans ((connection.valid.stop stop).trans aligned)

/-- 位置の保存を、既存 Read の有効条件と同じ対象状態への外部書込みで結ぶ。
失敗では稼働中の位置も保存位置も変えない。位置が進むことや成功を要求しない。 -/
def PositionWriteStep {World : Type} (io : External.Storage.IO Durable World)
    (s : Read.View) (id position : Nat) (before : World) (result : External.Storage.WriteResult)
    (after : World) (t : Read.View) : Prop :=
  io.committed before = s.shared.durable ∧ Read.Enabled s (.recordPosition id position) ∧
  io.write before (Read.next s (.recordPosition id position)).shared.durable result after ∧
  t = match result with
    | .success => Read.next s (.recordPosition id position)
    | .failure => s

/-- 位置保存の成功・既知失敗も開始時の一致から確定状態の一致を保つ。 -/
theorem positionWritePreserves {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : Read.View) (id position : Nat)
    (before after : World) (result : External.Storage.WriteResult)
    (step : PositionWriteStep io s id position before result after t) :
    io.committed after = t.shared.durable := by
  rcases step with ⟨aligned, _, write, post⟩
  cases result with
  | success =>
    subst t
    exact laws.success write
  | failure =>
    subst t
    exact (laws.failure write).trans aligned

/-- 外部の通常停止と既存 Read の停止を同じ一段として結ぶ。進行中更新は含めない。 -/
def StopStep {World : Type} (io : External.Storage.IO Durable World)
    (s : Read.View) (before after : World) (t : Read.View) : Prop :=
  io.committed before = s.shared.durable ∧ io.stop before after ∧ Read.Step s .stop t

/-- 通常停止は保存状態の一致を保ち、稼働中の一時位置を消す。 -/
theorem stopPreserves {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : Read.View) (before after : World)
    (step : StopStep io s before after t) :
    io.committed after = t.shared.durable ∧ t.positions = [] := by
  rcases step with ⟨aligned, stopped, ⟨_, rfl⟩⟩
  exact ⟨(laws.stop stopped).trans aligned, rfl⟩

/-- 読んだ保存状態を、停止中 view に明示的に導入する。再開操作そのものではない。 -/
def installLoaded (s : Read.View) (loaded : Durable) : Read.View :=
  { s with shared := { s.shared with durable := loaded } }

/-- 外部で得た値を導入し、既存 Read の再開操作を行う限定経路。 -/
def ResumeStep {World : Type} (io : External.Storage.IO Durable World)
    (s : Read.View) (world : World) (loaded : Durable) (t : Read.View) : Prop :=
  io.read world loaded ∧ s.shared.running = false ∧
    Read.Step (installLoaded s loaded) .restart t

/-- 外部から読んだ値を使う再開は、その記録と保存済み位置を復元する。 -/
theorem resumeUsesLoaded {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : Read.View) (world : World) (loaded : Durable)
    (step : ResumeStep io s world loaded t) :
    loaded = io.committed world ∧ t.shared.durable = loaded ∧
    t.positions = loaded.readPositions ∧ t.shared.running = true := by
  rcases step with ⟨read, _, ⟨_, rfl⟩⟩
  exact ⟨laws.read read, rfl, rfl, rfl⟩

/-- 停止中なら、外部条件は確定状態を読んで再開する関係を提供する。
時間的完了や実媒体からの回収を保証するものではない。 -/
theorem resumeAvailable {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s : Read.View) (world : World)
    (stopped : s.shared.running = false) :
    ∃ loaded t, ResumeStep io s world loaded t := by
  let loaded := io.committed world
  let installed := installLoaded s loaded
  refine ⟨loaded, Read.next installed .restart, laws.readable world, stopped, ?_⟩
  exact ⟨by simpa [Read.Enabled, Enabled, installed, installLoaded] using stopped, rfl⟩

/--
同期書込みの成功・既知失敗の後、他の更新を含まない停止を経て、外部で提供される
読取りを使って再開する経路。開始の一致だけから、読んだ値と保存済み位置を導く。
関係の存在であり、時間的な再開完了や実媒体の回収を保証しない。
-/
theorem writeStopResume {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : View) (action : Sync.Action)
    (before after stoppedWorld : World) (result : External.Storage.WriteResult)
    (positions : List (Nat × Nat)) (write : WriteStep io s action before result after t)
    (running : t.running = true) (stop : io.stop after stoppedWorld) :
    ∃ loaded resumed,
      ResumeStep io (Read.next ⟨t, positions⟩ .stop) stoppedWorld loaded resumed ∧
      loaded = t.durable ∧ resumed.shared.durable = t.durable ∧
      resumed.positions = t.durable.readPositions := by
  let runningView : Read.View := ⟨t, positions⟩
  let stoppedView := Read.next runningView .stop
  have stopStep : StopStep io runningView after stoppedWorld stoppedView :=
    ⟨writePreserves io laws s t action before after result write, stop,
      ⟨by simpa [Read.Enabled, Enabled, runningView] using running, rfl⟩⟩
  have preserved := (stopPreserves io laws runningView stoppedView after stoppedWorld stopStep).1
  have stopped : stoppedView.shared.running = false := rfl
  obtain ⟨loaded, resumed, resume⟩ := resumeAvailable io laws stoppedView stoppedWorld stopped
  have info := resumeUsesLoaded io laws stoppedView resumed stoppedWorld loaded resume
  have same : loaded = t.durable := info.1.trans preserved
  refine ⟨loaded, resumed, resume, same, ?_, ?_⟩
  · exact info.2.1.trans same
  · simpa [same] using info.2.2.1

/-- 外部値を使って再開した後、対象が存在すれば既存 pull が成立し、読み込んだ投稿を返す。
稼働中は相手投稿を既読にするが、既読位置の保存成功は要求しない。 -/
theorem resumeThenPull {World : Type} (io : External.Storage.IO Durable World)
    (laws : External.Storage.Laws io) (s t : Read.View) (world : World) (loaded : Durable)
    (resume : ResumeStep io s world loaded t) (id : Nat) (present : existsThread t.shared id) :
    Read.Step t (.pull .operator id) (Read.next t (.pull .operator id)) ∧
    (Read.next t (.pull .operator id)).shared.volatile.lastPull =
      some (id, loaded.entries.filter (fun entry => entry.thread == id)) ∧
    Read.unread (Read.next t (.pull .operator id)) id = [] := by
  have state := resumeUsesLoaded io laws s t world loaded resume
  refine ⟨⟨?_, Or.inl rfl⟩, ?_, Read.pullClearsUnread t id⟩
  · simpa [Read.Enabled, Enabled, state.2.2.2] using present
  · simp [Read.next, next, state.2.1]

/--
保存状態の読取りが完了し、既存 Read の operator pull が成立すれば、その時点の
相手投稿は既読になる。親の全体履歴も同じ読取値の投稿を射影する。pull 自体の
位置保存分岐を外部保存に接続したことや、その後の再開で既読が残ることは示さない。
-/
theorem pullReads (c : OperatorAgent.Core.Components) {World : Type}
    (io : External.Storage.IO Durable World) (connection : Connection c io)
    (s t : Read.View) (id : Nat) (world : World) (loaded : Durable)
    (aligned : io.committed world = s.shared.durable) (read : io.read world loaded)
    (unique : ThreadDialogue.Unique s.shared)
    (step : Read.Step s (.pull .operator id) t) :
    ∃ uniqueAfter : ThreadDialogue.Unique t.shared,
    loaded = s.shared.durable ∧ Read.unread t id = [] ∧
    (c.thread.history (connection.threadState t.shared uniqueAfter)).map
      (fun item => (connection.forgetId item.1, connection.forgetEntry item.2)) =
      loaded.entries.map (fun entry => (entry.thread, entry)) := by
  have loadedEq : loaded = s.shared.durable := (connection.valid.read read).trans aligned
  have entries : t.shared.durable.entries = s.shared.durable.entries := by
    rcases step.2 with h | h <;> subst t <;> rfl
  have threads : t.shared.durable.threads = s.shared.durable.threads := by
    rcases step.2 with h | h <;> subst t <;> rfl
  have uniqueAfter : ThreadDialogue.Unique t.shared := by
    simpa [ThreadDialogue.Unique, threads] using unique
  have unread := Read.readOnPull s (.pull .operator id) t step
  refine ⟨uniqueAfter, loadedEq, unread, ?_⟩
  simpa [entries, loadedEq] using connection.history t.shared uniqueAfter

/-- 既存の時刻なし全体外形に人工的な単位時刻を付けた、接続の充足例。 -/
def exampleThread : OperatorAgent.Thread.Interface where
  toUntimed := ThreadDialogue.system
  Time := Unit
  writtenAt := fun _ => ()

/-- 既存の一意性付き基底外形と単純な外部例が、接続条件を同時に満たす。
人工時刻は実時計を表さず、親全体の配線や実行の証明ではない。 -/
def exampleConnection (c : OperatorAgent.Core.Components) :
    Connection { c with thread := exampleThread, storage := External.Storage.toMock Durable Durable }
      (External.Storage.exampleIO Durable) where
  storage := rfl
  valid := External.Storage.exampleLaws Durable
  threadState := fun s unique => ⟨s, unique⟩
  forgetId := id
  forgetEntry := id
  history := by
    intro s unique
    simp [exampleThread, ThreadDialogue.system, List.map_map, Function.comp_def]

/-- 単純な外部例で、既存の有効な追記が成功する一段は空ではない。 -/
example : WriteStep (External.Storage.exampleIO Durable) Examples.initial
    (.append .assistant general (.note 10)) Examples.initial.durable .success
    (next Examples.initial (.append .assistant general (.note 10))).durable
    (next Examples.initial (.append .assistant general (.note 10))) := by
  refine ⟨rfl, ?_, rfl, rfl⟩
  change Enabled Examples.initial (.append .assistant general (.note 10)) ∧
    isArchived Examples.initial general = false
  constructor <;> decide

/-- 同じ有効操作は既知の保存失敗としても完了でき、view を変えない。 -/
example : WriteStep (External.Storage.exampleIO Durable) Examples.initial
    (.append .assistant general (.note 10)) Examples.initial.durable .failure
    Examples.initial.durable Examples.initial := by
  refine ⟨rfl, ?_, rfl, rfl⟩
  change Enabled Examples.initial (.append .assistant general (.note 10)) ∧
    isArchived Examples.initial general = false
  constructor <;> decide

#print axioms External.Storage.completedWriteBeforeOrAfter
#print axioms External.Storage.exampleLaws
#print axioms writeSuccessSync
#print axioms writeFailureSync
#print axioms writePreserves
#print axioms positionWritePreserves
#print axioms stopPreserves
#print axioms resumeUsesLoaded
#print axioms resumeAvailable
#print axioms resumeThenPull
#print axioms writeStopResume
#print axioms appendCommitted
#print axioms appendSuccess
#print axioms knownFailure
#print axioms stoppedRead
#print axioms pullReads

end OperatorAgent.Thread.Storage
