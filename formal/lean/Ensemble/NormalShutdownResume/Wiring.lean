import Ensemble.Core.NormalShutdownResume
import Ensemble.NormalShutdownResume.External

/-! # 席族・資源・記録の合成から独立親への配線 -/
namespace Ensemble.NormalShutdownResume.Wiring

/-- 合成した子の状態型。 -/
abbrev ChildState := Ensemble.Core.NormalShutdownResume.State
/-- 部品の受渡しによる子の一段。 -/
abbrev ChildStep := Ensemble.Core.NormalShutdownResume.Step
/-- 部品初期条件と合成整合性。 -/
abbrev ChildInitial := Ensemble.Core.NormalShutdownResume.Initial
/-- 席族の合成整合性。 -/
abbrev Coherent := Ensemble.Core.NormalShutdownResume.Coherent
/-- 一席の部品状態。 -/
abbrev SeatState := Ensemble.Core.NormalShutdownResume.Seats.State

/-- 当該席の局所状態と選択は部品の一つの射影である。 -/
def view (s : ChildState) : View :=
  { data := ⟨s.place, s.phase, s.resources.status,
      fun seat => (s.seats seat).localState,
      ⟨fun seat => (s.seats seat).selected, s.records.transcripts⟩⟩
    conductorPending := (s.seats .conductor).pending
    conductorPrevious := (s.seats .conductor).previous }

/-- 子初期条件から席族の整合性を得る。 -/
theorem initial_coherent {s : ChildState} (initial : ChildInitial s) : Coherent s :=
  initial.2.2.2.2

/-- 席族の整合性から親の場・席・会話の整合を得る。 -/
theorem view_aligned {s : ChildState} (coherent : Coherent s) : (view s).data.Aligned := by
  intro seat
  have ⟨identity, place, valid⟩ := coherent seat
  rcases valid with ⟨selected, loaded, read, live⟩
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro key chosen
    have h := selected key chosen
    exact ⟨h.1.trans place, h.2.trans identity⟩
  · intro key present
    exact (loaded key present).1.trans identity
  · intro key present
    exact (loaded key present).2
  · exact read
  · intro history present
    exact (live history present).1.trans identity
  · intro history present
    exact (live history present).2

/-- 部品初期条件から独立親の初期条件を得る。 -/
theorem initial {s : ChildState} (h : ChildInitial s) : Initial (view s) := by
  rcases h with ⟨phase, resource, records, conductor, coherent⟩
  exact ⟨phase, view_aligned coherent, conductor.2.1, conductor.2.2⟩

/-- 一席更新の射影は射影後の同席更新に等しい。 -/
theorem projection_update {α : Type} (project : SeatState → α)
    (seats : Seat → SeatState) (seat : Seat) (next : SeatState) :
    (fun other => project (update seats seat next other)) =
      update (fun other => project (seats other)) seat (project next) := by
  funext other
  simp only [update]
  split <;> rfl

/-- 同じ値への更新は関数を変えない。 -/
theorem update_self {α β : Type} [DecidableEq α] (f : α → β) (key : α) :
    update f key (f key) = f := by
  funext other
  by_cases h : other = key <;> simp [update, h]

/-- 一席の更新は対象外の席を変えない。 -/
theorem update_other {α β : Type} [DecidableEq α] (f : α → β) (key other : α) (next : β)
    (different : other ≠ key) : update f key next other = f other := by
  simp [update, different]

/-- 全席忘却後の局所状態は空。 -/
theorem forget_locals (seats : Seat → SeatState) :
    (fun seat => (Ensemble.Core.NormalShutdownResume.forgetSeats seats seat).localState) = fun _ => {} := rfl

/-- 全席忘却は選択参照を変えない。 -/
theorem forget_selected (seats : Seat → SeatState) :
    (fun seat => (Ensemble.Core.NormalShutdownResume.forgetSeats seats seat).selected) =
      (fun seat => (seats seat).selected) := rfl

/-- 局所状態の射影は一席更新と交換する。 -/
theorem locals_update (seats : Seat → SeatState) (seat : Seat) (next : SeatState) :
    (fun i => (update seats seat next i).localState) =
      update (fun i => (seats i).localState) seat next.localState :=
  projection_update Ensemble.Core.NormalShutdownResume.Seats.State.localState seats seat next

/-- 選択参照の射影は一席更新と交換する。 -/
theorem selected_update (seats : Seat → SeatState) (seat : Seat) (next : SeatState) :
    (fun i => (update seats seat next i).selected) =
      update (fun i => (seats i).selected) seat next.selected :=
  projection_update Ensemble.Core.NormalShutdownResume.Seats.State.selected seats seat next

/-- conductor の更新はその pending と previous を射影する。 -/
theorem conductor_update (seats : Seat → SeatState) (next : SeatState) :
    (update seats .conductor next .conductor).pending = next.pending ∧
    (update seats .conductor next .conductor).previous = next.previous := by
  simp [update]

/-- conductor 以外の更新は conductor の pending と previous を変えない。 -/
theorem other_update_conductor (seats : Seat → SeatState) (seat : Seat) (next : SeatState)
    (other : Seat.conductor ≠ seat) :
    (update seats seat next .conductor).pending = (seats .conductor).pending ∧
    (update seats seat next .conductor).previous = (seats .conductor).previous := by
  simp [update, other]

/-- 一席の部品状態と記録部品の同時更新を親に射影する。 -/
theorem view_update (s : ChildState) (seat : Seat) (next : SeatState)
    (records : Ensemble.Core.NormalShutdownResume.Records.State) :
    view { s with seats := update s.seats seat next, records := records } =
      { view s with
        data := { (view s).data with
          locals := update (view s).data.locals seat next.localState
          durable := { (view s).data.durable with
            selected := update (view s).data.durable.selected seat next.selected
            transcripts := records.transcripts } }
        conductorPending := if .conductor = seat then next.pending else (view s).conductorPending
        conductorPrevious := if .conductor = seat then next.previous else (view s).conductorPrevious } := by
  change (⟨⟨s.place, s.phase, s.resources.status,
    (fun i => (update s.seats seat next i).localState),
    ⟨(fun i => (update s.seats seat next i).selected), records.transcripts⟩⟩,
    (update s.seats seat next .conductor).pending,
    (update s.seats seat next .conductor).previous⟩ : View) = _
  rw [locals_update, selected_update]
  by_cases h : Seat.conductor = seat <;> simp [view, update, h]

/-- 局所状態のみを一席で置換したときの親 view。 -/
theorem view_local_update (s : ChildState) (seat : Seat) (value : Local) :
    view { s with seats := update s.seats seat { s.seats seat with localState := value } } =
      { view s with data := { (view s).data with locals := update (view s).data.locals seat value } } := by
  simp only [view, projection_update, update_self]
  by_cases h : Seat.conductor = seat
  · subst seat
    simp [update]
  · simp [update, h]

/-- 二つの部品の read を同じ会話で結び、親の一段を得る。 -/
theorem readRecord {s : ChildState} {seat : Seat} {history : History}
    {next : SeatState} {recordState : Ensemble.Core.NormalShutdownResume.Records.State}
    (coherent : Coherent s)
    (seatStep : Ensemble.Core.NormalShutdownResume.Seats.Step (s.seats seat) (.read history) next)
    (recordRead : Ensemble.Core.NormalShutdownResume.Records.Step s.records
      (.read history.session (some history)) recordState) :
    Step (view s) (.recordRead seat history.session)
      (view {s with seats := update s.seats seat next, records := recordState}) := by
  have stored := (Ensemble.Core.NormalShutdownResume.Records.read_value recordRead).1.symm
  have sameRecord := (Ensemble.Core.NormalShutdownResume.Records.read_value recordRead).2
  have owner := (coherent seat).1
  cases seatStep with
  | read _ selected sameSeat =>
      subst recordState
      rw [view_local_update]
      exact Step.readRecord (view s) seat history selected (sameSeat.trans owner) stored


/-- 全ての合成操作を、部品の一段を反転して親へ写す。 -/
theorem step {s t : ChildState} {event : Event} (coherent : Coherent s) (operation : ChildStep s event t) :
    Step (view s) event (view t) := by
  cases operation with
  | acceptStop running => exact Step.acceptStop (view s) running
  | register r next resource =>
      cases resource with
      | register _ absent => exact Step.register (view s) r absent
  | startResource r next resource =>
      cases resource with
      | start _ stopped => exact Step.startResource (view s) r stopped
  | stopResource r next resource =>
      cases resource with
      | stop _ running => exact Step.stopResource (view s) r running
  | complete stopping ready =>
      exact Step.complete (view s) stopping (Ensemble.Core.NormalShutdownResume.Resources.quiescent_no_running ready)
  | restart stopped =>
      simpa [view, Ensemble.Core.NormalShutdownResume.restartSeats, Data.forget] using Step.restart (view s) stopped
  | reconnect next seatStep =>
      cases seatStep
      rw [view_update]
      simpa [view, update_self] using Step.reconnect (view s)
  | targetResolved ref recorded next seatStep =>
      cases seatStep with
      | targetResolved pending found =>
          rw [view_update]
          simpa [view, update_self] using Step.targetResolved (view s) pending recorded found
  | run starting => exact Step.run (view s) starting
  | issue ref input history next seatStep =>
      cases seatStep with
      | issue _ _ _ empty previous live =>
          rw [view_update]
          simpa [view, update_self] using Step.issue (view s) ref input history empty previous live
  | returnedFailure ref result next seatStep =>
      cases seatStep with
      | failed pending result found notSuccess =>
          rw [view_update]
          simpa [view, update_self] using Step.returnedFailure (view s) pending result found notSuccess
  | returnedSuccess ref after next seatStep =>
      have observed := Ensemble.Core.NormalShutdownResume.Seats.success_live seatStep
      cases seatStep with
      | succeeded pending _ obs response conductor found call active live session branch before input settlement spec resolved provided =>
          obtain ⟨pending', response', leading, middle, suffix, found', sameRef, active', live', resultLive, session', branch', added⟩ := observed
          have same : pending' = pending := by rw [found] at found'; cases found'; rfl
          subst pending'
          rw [view_update]
          simpa [view, update_self] using Step.returnedSuccess (view s) pending after found active live session branch ⟨leading, middle, suffix, response', added⟩
  | flushSuccess seat history next written live seatStep write =>
      have effect := Ensemble.Core.NormalShutdownResume.Records.write_ok_effect write
      cases seatStep
      rw [view_update]
      have hw : written.transcripts = update s.records.transcripts history.session (some history) := by rw [effect]
      rw [hw]
      by_cases eq : Seat.conductor = seat
      · subst seat
        simpa [view, update_self] using Step.flushSuccess (view s) .conductor history live
      · simpa [view, update_self, eq] using Step.flushSuccess (view s) seat history live
  | flushFailure seat history remaining next written live seatStep write =>
      have effect := Ensemble.Core.NormalShutdownResume.Records.write_fail_effect write
      cases seatStep
      rw [view_update]
      have hw : written.transcripts = update s.records.transcripts history.session remaining := by rw [effect]
      rw [hw]
      by_cases eq : Seat.conductor = seat
      · subst seat
        simpa [view, update_self] using Step.flushFailure (view s) .conductor history remaining live
      · simpa [view, update_self, eq] using Step.flushFailure (view s) seat history remaining live
  | readRecord seat history next readState seatStep recordRead =>
      exact readRecord coherent seatStep recordRead
  | resume seat history next seatStep =>
      have owner := (coherent seat).1
      cases seatStep with
      | resume _ selected sameSeat read =>
          rw [view_local_update]
          exact Step.resume (view s) seat history selected (sameSeat.trans owner) read
  | resumeFailure seat next starting seatStep =>
      cases seatStep
      rw [view_local_update]
      exact Step.resumeFailure (view s) seat starting
  | workerNew name history next starting seatStep fresh =>
      have identity := (coherent (.worker name)).1
      have place := (coherent (.worker name)).2.1
      cases seatStep with
      | newConversation old _ failed selected owner samePlace different =>
          rw [view_update]
          simpa [view, update_self] using
            Step.workerNew (view s) name old history starting failed selected (owner.trans identity) (samePlace.trans place) different fresh

/-- 整合性を各一段で伝播し、子の有限経路を親へ写す。 -/
theorem run {s t : ChildState} {events : List Event} (coherent : Coherent s)
    (path : Ensemble.Core.NormalShutdownResume.Run s events t) : Run (view s) events (view t) := by
  induction path with
  | nil => exact Run.nil _
  | cons one rest ih =>
      exact Run.cons (step coherent one) (ih (Ensemble.Core.NormalShutdownResume.coherent_step coherent one))

end Ensemble.NormalShutdownResume.Wiring
