import Ensemble.NormalShutdownResume.Vocabulary

/-! # Ensemble の正常停止・再開：独立した親外形

作業の場に対する停止要求、個別の所有資源、保存材料と次回の再開は別の事実である。
この外形は子の組から定義しない。進行・停止必達や書込み成功は保証しない。

本 slice は資源・席・個別記録・conductor 発行の限定した観測であり、実 runner や
すべての入口・配送・回復の形式化を意味しない。 -/
namespace Ensemble.NormalShutdownResume

/-- 親の観測は資源・個別材料と局所状態を区別する。 -/
structure View where
  data : Data
  /-- ghost 相関であり、実際に読み出せる次 process の材料ではない。 -/
  conductorPending : Option Pending
  conductorPrevious : Previous

/-- 初期観測。席の数は限定せず、各会話と席・参照・live の対応を要求する。 -/
def Initial (s : View) : Prop :=
  s.data.phase = .running ∧ s.data.Aligned ∧ s.conductorPending = none ∧
    (s.data.locals .conductor).activeSend = none

/--
資源操作について許される一段。登録は停止受付の前後を区別せず、停止完了には
その時点で所有するすべての資源の停止を要する。未所有は停止済み資源ではない。
-/
inductive Step : View → Event → View → Prop where
  | acceptStop (s : View) (running : s.data.phase = .running) :
      Step s .stopAccepted { s with data := { s.data with phase := .stopping } }
  | register (s : View) (r : Resource) (absent : s.data.resources r = .absent) :
      Step s (.resourceRegistered r)
        { s with data := { s.data with resources := update s.data.resources r .running } }
  | startResource (s : View) (r : Resource) (stopped : s.data.resources r = .stopped) :
      Step s (.resourceStarted r)
        { s with data := { s.data with resources := update s.data.resources r .running } }
  | stopResource (s : View) (r : Resource) (running : s.data.resources r = .running) :
      Step s (.resourceStopped r)
        { s with data := { s.data with resources := update s.data.resources r .stopped } }
  | complete (s : View) (stopping : s.data.phase = .stopping)
      (stopped : s.data.allOwnedStopped) :
      Step s .activitiesStopped { s with data := { s.data.forget with phase := .stopped } }
  | restart (s : View) (stopped : s.data.phase = .stopped) :
      Step s .restart { s with data := { s.data.forget with phase := .starting }, conductorPrevious := .unknown }
  | reconnect (s : View) :
      Step s .reconnectSucceeded { s with conductorPrevious := .unknown }
  | targetResolved (s : View) (pending : Pending) (recorded : RecordedPresence)
      (found : s.conductorPending = some pending) :
      Step s (.targetResolved pending.ref recorded)
        { s with
          conductorPending := none
          data := { s.data with locals := update s.data.locals .conductor ({ s.data.locals .conductor with activeSend := none }) } }
  | run (s : View) (starting : s.data.phase = .starting) :
      Step s .running { s with data := { s.data with phase := .running } }
  | issue (s : View) (ref input : Nat) (history : History)
      (empty : s.conductorPending = none) (previous : s.conductorPrevious ≠ .failed)
      (live : (s.data.locals .conductor).live = some history) :
      Step s (.sendStarted ref)
        { s with
          conductorPending := some ⟨ref, history, input⟩
          data := { s.data with locals := update s.data.locals .conductor ({ s.data.locals .conductor with activeSend := some ref }) } }
  | returnedFailure (s : View) (pending : Pending) (result : SendResult)
      (found : s.conductorPending = some pending) (notSuccess : result ≠ .succeeded) :
      Step s (.sendReturned pending.ref result)
        { s with
          conductorPending := none
          conductorPrevious := .failed
          data := { s.data with locals := update s.data.locals .conductor ({ s.data.locals .conductor with activeSend := none }) } }
  | returnedSuccess (s : View) (pending : Pending) (after : History)
      (found : s.conductorPending = some pending)
      (active : (s.data.locals .conductor).activeSend = some pending.ref)
      (live : (s.data.locals .conductor).live = some pending.before)
      (session : after.session = pending.before.session)
      (branch : after.branch = pending.before.branch)
      (added : ∃ leading middle suffix response,
        after.messages = pending.before.messages ++ leading ++ [pending.input] ++
          middle ++ [response] ++ suffix) :
      Step s (.sendReturned pending.ref .succeeded)
        { s with
          conductorPending := none
          conductorPrevious := .succeeded
          data := { s.data with locals := update s.data.locals .conductor ({ s.data.locals .conductor with live := some after, activeSend := none }) } }
  | flushSuccess (s : View) (seat : Seat) (history : History)
      (live : (s.data.locals seat).live = some history) :
      Step s (.flushSucceeded seat history)
        { s with data := { s.data with
          locals := update s.data.locals seat { s.data.locals seat with saveResult := .succeeded }
          durable := { s.data.durable with
            transcripts := update s.data.durable.transcripts history.session (some history) } } }
  | flushFailure (s : View) (seat : Seat) (history : History) (remaining : Option History)
      (live : (s.data.locals seat).live = some history) :
      Step s (.flushFailed seat)
        { s with data := { s.data with
          locals := update s.data.locals seat { s.data.locals seat with saveResult := .failed }
          durable := { s.data.durable with
            transcripts := update s.data.durable.transcripts history.session remaining } } }
  | readRecord (s : View) (seat : Seat) (history : History)
      (selected : s.data.durable.selected seat = some history.session)
      (owned : history.session.seat = seat)
      (stored : s.data.durable.transcripts history.session = some history) :
      Step s (.recordRead seat history.session)
        { s with data := { s.data with
          locals := update s.data.locals seat
            { s.data.locals seat with loaded := some history.session, readHistory := some history } } }
  | resume (s : View) (seat : Seat) (history : History)
      (selected : s.data.durable.selected seat = some history.session)
      (owned : history.session.seat = seat)
      (read : (s.data.locals seat).readHistory = some history) :
      Step s (.conversationResumed seat history)
        { s with data := { s.data with
          locals := update s.data.locals seat
            { s.data.locals seat with live := some history, activeSend := none } } }
  | resumeFailure (s : View) (seat : Seat) (starting : s.data.phase = .starting) :
      Step s (.resumeFailed seat)
        { s with data := { s.data with locals := update s.data.locals seat (s.data.locals seat).failedRestore } }
  | workerNew (s : View) (name : Nat) (old : Session) (history : History)
      (starting : s.data.phase = .starting)
      (failed : (s.data.locals (.worker name)).resumeFailed = true)
      (selected : s.data.durable.selected (.worker name) = some old)
      (owned : history.session.seat = .worker name) (samePlace : history.session.place = s.data.place)
      (different : history.session ≠ old)
      (fresh : s.data.durable.transcripts history.session = none) :
      Step s (.newConversation (.worker name) history)
        { s with data := { s.data with
          locals := update s.data.locals (.worker name) { live := some history }
          durable := { s.data.durable with
            selected := update s.data.durable.selected (.worker name) (some history.session) } } }

/-- 同じ可視出来事列を保持した有限経路。 -/
inductive Run : View → List Event → View → Prop where
  | nil (s : View) : Run s [] s
  | cons {s t u : View} {event : Event} {events : List Event} :
      Step s event t → Run t events u → Run s (event :: events) u

/-- 本部分外形の全一段は、席と会話・保存参照の対応を保つ。 -/
theorem aligned_step {s t : View} {e : Event} (step : Step s e t)
    (aligned : s.data.Aligned) : t.data.Aligned := by
  cases step <;> intro seat <;> specialize aligned seat <;>
    simp_all [Data.alignedSeat, Data.forget, Local.failedRestore, update] <;>
    split <;> simp_all

/-- 任意有限経路でも席と会話・保存参照の対応が保たれる。 -/
theorem aligned_run {s t : View} {events : List Event} (initial : Initial s)
    (run : Run s events t) : t.data.Aligned := by
  have go {s t : View} {events : List Event} (run : Run s events t)
      (aligned : s.data.Aligned) : t.data.Aligned := by
    induction run with
    | nil => exact aligned
    | cons step rest ih => exact ih (aligned_step step aligned)
  exact go run initial.2.1

/-- 通常成功は、同じ発行の起点と現 live の双方を必要とし、live に反映する。 -/
theorem success_live {s t : View} {ref : Nat}
    (step : Step s (.sendReturned ref .succeeded) t) :
    ∃ pending after, s.conductorPending = some pending ∧ pending.ref = ref ∧
      (s.data.locals .conductor).activeSend = some ref ∧
      (s.data.locals .conductor).live = some pending.before ∧
      (t.data.locals .conductor).live = some after ∧
      after.session = pending.before.session ∧ after.branch = pending.before.branch ∧
      ∃ leading middle suffix response,
        after.messages = pending.before.messages ++ leading ++ [pending.input] ++
          middle ++ [response] ++ suffix := by
  cases step with
  | returnedFailure _ _ _ notSuccess => exact False.elim (notSuccess rfl)
  | returnedSuccess pending after found active live session branch added =>
      refine ⟨pending, after, found, rfl, active, live, ?_, session, branch, added⟩
      simp [update]

/-- 未終結の conductor send がある間は、別の send を発行できない。 -/
theorem pending_blocks_issue {s t : View} {pending : Pending} {ref : Nat}
    (unsettled : s.conductorPending = some pending) : ¬ Step s (.sendStarted ref) t := by
  intro step
  cases step
  simp_all

/-- 明示 unknown の返却は終結し previous を failed にする。 -/
theorem unknown_returned {s t : View} {ref : Nat}
    (step : Step s (.sendReturned ref .unknown) t) :
    t.conductorPending = none ∧ t.conductorPrevious = .failed := by
  cases step
  exact ⟨rfl, rfl⟩

/-- 再開した履歴は対象の read 観測から取得され、旧 process の相関は移らない。 -/
theorem resume_read {s t : View} {seat : Seat} {history : History}
    (step : Step s (.conversationResumed seat history) t) :
    (s.data.locals seat).readHistory = some history ∧
      s.data.durable.selected seat = some history.session ∧
      (t.data.locals seat).live = some history ∧ (t.data.locals seat).activeSend = none := by
  cases step
  simp_all [update]

/-- 実記録に残った値を同じ session で読むと、その値が読取観測になる。 -/
theorem read_retained {s t : View} {seat : Seat} {session : Session} {history : History}
    (stored : s.data.durable.transcripts session = some history)
    (step : Step s (.recordRead seat session) t) :
    (t.data.locals seat).readHistory = some history := by
  cases step
  simp_all [update]

/-- 成功 flush は、その時の live を対象 session の実材料に書き込む。 -/
theorem flush_writes_live {s t : View} {seat : Seat} {history : History}
    (step : Step s (.flushSucceeded seat history) t) :
    (s.data.locals seat).live = some history ∧
      t.data.durable.transcripts history.session = some history := by
  cases step
  simp_all [update]

/-- 個別 flush の成功・失敗は、異なる席に属する transcript を変えない。 -/
theorem flush_other_transcript {s t : View} {seat : Seat} {other : Session}
    (aligned : s.data.Aligned) (different : other.seat ≠ seat)
    (step : Step s (.flushFailed seat) t) :
    t.data.durable.transcripts other = s.data.durable.transcripts other := by
  cases step
  simp_all [Data.Aligned, Data.alignedSeat, update]
  intro equal
  subst other
  exact False.elim (different ((aligned seat).2.2.2.2.1 _ (by assumption)))

/-- 成功 flush は別の席に属する transcript を変えない。 -/
theorem flush_success_other_transcript {s t : View} {seat : Seat} {other : Session} {history : History}
    (aligned : s.data.Aligned) (different : other.seat ≠ seat)
    (step : Step s (.flushSucceeded seat history) t) :
    t.data.durable.transcripts other = s.data.durable.transcripts other := by
  cases step
  simp_all [Data.Aligned, Data.alignedSeat, update]
  intro equal
  subst other
  exact False.elim (different ((aligned seat).2.2.2.2.1 _ (by assumption)))

/-- 一席の復元失敗は他席の局所状態・保存材料を変えない。 -/
theorem failure_other_unchanged {s t : View} {seat other : Seat}
    (different : other ≠ seat) (step : Step s (.resumeFailed seat) t) :
    t.data.locals other = s.data.locals other ∧ t.data.durable = s.data.durable := by
  cases step
  simp [update, different]

/-- 新 session fallback は旧 session の復元成功ではなく、旧 transcript を書き換えない。 -/
theorem worker_new_separate {s t : View} {name : Nat} {history : History}
    (step : Step s (.newConversation (.worker name) history) t) :
    ∃ old, s.data.durable.selected (.worker name) = some old ∧ history.session ≠ old ∧
      t.data.durable.selected (.worker name) = some history.session ∧
      t.data.durable.transcripts = s.data.durable.transcripts := by
  cases step
  simp_all [update]

/-- 異なる席の session は、履歴値に関係なく異なる。 -/
theorem distinct_seat_sessions (a b : Session) (different : a.seat ≠ b.seat) : a ≠ b := by
  intro same
  exact different (congrArg Session.seat same)

/--
通常成功から、成立した個別 flush、保持された実記録の読取、および同じ会話の復元をつなぐ。
中間経路中の実記録の保持は仮定であり、保存・再開の必達を主張しない。
-/
theorem success_flush_resume {s t beforeFlush u v w x : View} {ref : Nat} {after restored : History}
    {beforeEvents events : List Event}
    (success : Step s (.sendReturned ref .succeeded) t)
    (_beforePath : Run t beforeEvents beforeFlush)
    (liveUnchanged : (beforeFlush.data.locals .conductor).live = (t.data.locals .conductor).live)
    (flush : Step beforeFlush (.flushSucceeded .conductor after) u)
    (_path : Run u events v)
    (unchanged : v.data.durable.transcripts after.session = u.data.durable.transcripts after.session)
    (read : Step v (.recordRead .conductor after.session) w)
    (resume : Step w (.conversationResumed .conductor restored) x) :
    ∃ pending, s.conductorPending = some pending ∧ pending.ref = ref ∧
      restored = after ∧ after.session = pending.before.session ∧ after.branch = pending.before.branch ∧
      (w.data.locals .conductor).readHistory = some after ∧
      (x.data.locals .conductor).live = some after ∧
      ∃ leading middle suffix response,
        after.messages = pending.before.messages ++ leading ++ [pending.input] ++
          middle ++ [response] ++ suffix := by
  obtain ⟨pending, produced, found, refEq, active, beforeLive, afterLive, session, branch, added⟩ :=
    success_live success
  have same : produced = after := Option.some.inj (afterLive.symm.trans (liveUnchanged.symm.trans (flush_writes_live flush).1))
  subst produced
  have retained : v.data.durable.transcripts after.session = some after :=
    unchanged.trans (flush_writes_live flush).2
  have readAfter := read_retained retained read
  obtain ⟨readValue, selected, finalLive, activeCleared⟩ := resume_read resume
  have sameRestored : restored = after := Option.some.inj (readValue.symm.trans readAfter)
  subst restored
  exact ⟨pending, found, refEq, rfl, session, branch, readAfter, finalLive, added⟩

/-- restart／reconnect 自体は未終結対象を解かない。 -/
theorem restart_preserves_pending {s t : View} (step : Step s .restart t) :
    t.conductorPending = s.conductorPending ∧ t.conductorPrevious = .unknown := by
  cases step
  exact ⟨rfl, rfl⟩

/-- reconnect 成功も未終結を解かず status を unknown にする。 -/
theorem reconnect_preserves_pending {s t : View} (step : Step s .reconnectSucceeded t) :
    t.conductorPending = s.conductorPending ∧ t.conductorPrevious = .unknown := by
  cases step
  exact ⟨rfl, rfl⟩

/-- 停止受付自体は所有資源の状態を変えない。 -/
theorem accept_preserves_resources {s t : View} (step : Step s .stopAccepted t) :
    t.data.resources = s.data.resources := by
  cases step
  rfl

/-- 完了は、直前に所有していたすべての資源が停止している根拠を要する。 -/
theorem complete_requires_all_stopped {s t : View} (step : Step s .activitiesStopped t) :
    s.data.phase = .stopping ∧ s.data.allOwnedStopped := by
  cases step
  exact ⟨by assumption, by assumption⟩

/-- 所有されていない資源は停止済みとはされない。 -/
theorem absent_cannot_stop {s t : View} {r : Resource}
    (absent : s.data.resources r = .absent) : ¬ Step s (.resourceStopped r) t := by
  intro step
  cases step
  simp_all

/-- 停止後に登録された新資源は、登録直後には稼働中である。 -/
theorem registered_is_running {s t : View} {r : Resource}
    (step : Step s (.resourceRegistered r) t) : t.data.resources r = .running := by
  cases step
  simp [update]

/-- 稼働中の所有資源が一つでもあれば、停止完了は成立しない。 -/
theorem running_prevents_completion {s t : View} {r : Resource}
    (running : s.data.resources r = .running) : ¬ Step s .activitiesStopped t := by
  intro step
  exact (complete_requires_all_stopped step).2 r running

end Ensemble.NormalShutdownResume
