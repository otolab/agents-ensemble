import Ensemble.Core.NormalShutdownResume.Resources
import Ensemble.Core.NormalShutdownResume.Records
import Ensemble.Core.NormalShutdownResume.Seats

/-! # 正常停止・再開の部品合成

所有資源、席族と実記録を組み、個別の操作を明示的な受渡しで結ぶ。
選択参照・未終結観測は席が持ち、記録部品には履歴写像だけを置く。 -/
namespace Ensemble.Core.NormalShutdownResume

open Ensemble.NormalShutdownResume

/-- 論理場と、資源・席族・記録の部品状態。 -/
structure State where
  place : Nat
  phase : Phase
  resources : Resources.State
  seats : Seat → Seats.State
  records : Records.State

/-- 席族の添字と各席の自己識別・場が一致し、各席の局所整合が成立する。 -/
def Coherent (s : State) : Prop := ∀ seat,
  (s.seats seat).seat = seat ∧ (s.seats seat).place = s.place ∧ Seats.Valid (s.seats seat)

/-- 部品それぞれの初期条件と、席族の組み合わせ条件。 -/
def Initial (s : State) : Prop :=
  s.phase = .running ∧ Resources.Initial s.resources ∧ Records.Initial s.records ∧
    Seats.Initial (s.seats .conductor) ∧ Coherent s

/-- 部品初期条件から、席族の組み合わせ条件を取り出す。 -/
theorem initial_coherent {s : State} (initial : Initial s) : Coherent s :=
  initial.2.2.2.2

/-- すべての席で process 局所観測を消し、論理相関と選択は残す。 -/
def forgetSeats (seats : Seat → Seats.State) : Seat → Seats.State :=
  fun seat => { seats seat with localState := {} }

/-- restart は局所観測を消し、conductor の直前操作状態を unknown にする。 -/
def restartSeats (seats : Seat → Seats.State) : Seat → Seats.State :=
  fun seat => { seats seat with localState := {}, previous :=
    if seat = .conductor then .unknown else (seats seat).previous }

/-- 部品の一段と、その間の対象・結果の受渡しで組み立てた可視一段。 -/
inductive Step : State → Event → State → Prop where
  | acceptStop (s : State) (running : s.phase = .running) :
      Step s .stopAccepted { s with phase := .stopping }
  | register (s : State) (r : Resource) (next : Resources.State)
      (resource : Resources.Step s.resources (.register r) next) :
      Step s (.resourceRegistered r) { s with resources := next }
  | startResource (s : State) (r : Resource) (next : Resources.State)
      (resource : Resources.Step s.resources (.start r) next) :
      Step s (.resourceStarted r) { s with resources := next }
  | stopResource (s : State) (r : Resource) (next : Resources.State)
      (resource : Resources.Step s.resources (.stop r) next) :
      Step s (.resourceStopped r) { s with resources := next }
  | complete (s : State) (stopping : s.phase = .stopping) (ready : Resources.Quiescent s.resources) :
      Step s .activitiesStopped { s with phase := .stopped, seats := forgetSeats s.seats }
  | restart (s : State) (stopped : s.phase = .stopped) :
      Step s .restart { s with phase := .starting, seats := restartSeats s.seats }
  | reconnect (s : State) (next : Seats.State)
      (seatStep : Seats.Step (s.seats .conductor) .reconnect next) :
      Step s .reconnectSucceeded { s with seats := update s.seats .conductor next }
  | targetResolved (s : State) (ref : Nat) (recorded : RecordedPresence) (next : Seats.State)
      (seatStep : Seats.Step (s.seats .conductor) (.targetResolved ref) next) :
      Step s (.targetResolved ref recorded) { s with seats := update s.seats .conductor next }
  | run (s : State) (starting : s.phase = .starting) :
      Step s .running { s with phase := .running }
  | issue (s : State) (ref input : Nat) (history : History) (next : Seats.State)
      (seatStep : Seats.Step (s.seats .conductor) (.issue ref input history) next) :
      Step s (.sendStarted ref) { s with seats := update s.seats .conductor next }
  | returnedFailure (s : State) (ref : Nat) (result : SendResult) (next : Seats.State)
      (seatStep : Seats.Step (s.seats .conductor) (.failed ref result) next) :
      Step s (.sendReturned ref result) { s with seats := update s.seats .conductor next }
  | returnedSuccess (s : State) (ref : Nat) (after : History) (next : Seats.State)
      (seatStep : Seats.Step (s.seats .conductor) (.succeeded ref after) next) :
      Step s (.sendReturned ref .succeeded) { s with seats := update s.seats .conductor next }
  | flushSuccess (s : State) (seat : Seat) (history : History)
      (next : Seats.State) (written : Records.State)
      (live : (s.seats seat).localState.live = some history)
      (seatStep : Seats.Step (s.seats seat) .flushSucceeded next)
      (write : Records.Step s.records (.writeOk history.session history) written) :
      Step s (.flushSucceeded seat history) { s with seats := update s.seats seat next, records := written }
  | flushFailure (s : State) (seat : Seat) (history : History) (remaining : Option History)
      (next : Seats.State) (written : Records.State)
      (live : (s.seats seat).localState.live = some history)
      (seatStep : Seats.Step (s.seats seat) .flushFailed next)
      (write : Records.Step s.records (.writeFail history.session remaining) written) :
      Step s (.flushFailed seat) { s with seats := update s.seats seat next, records := written }
  | readRecord (s : State) (seat : Seat) (history : History)
      (next : Seats.State) (readState : Records.State)
      (seatStep : Seats.Step (s.seats seat) (.read history) next)
      (recordRead : Records.Step s.records (.read history.session (some history)) readState) :
      Step s (.recordRead seat history.session) { s with seats := update s.seats seat next, records := readState }
  | resume (s : State) (seat : Seat) (history : History) (next : Seats.State)
      (seatStep : Seats.Step (s.seats seat) (.resume history) next) :
      Step s (.conversationResumed seat history) { s with seats := update s.seats seat next }
  | resumeFailure (s : State) (seat : Seat) (next : Seats.State)
      (starting : s.phase = .starting) (seatStep : Seats.Step (s.seats seat) .resumeFailed next) :
      Step s (.resumeFailed seat) { s with seats := update s.seats seat next }
  | workerNew (s : State) (name : Nat) (history : History) (next : Seats.State)
      (starting : s.phase = .starting)
      (seatStep : Seats.Step (s.seats (.worker name)) (.newConversation history) next)
      (fresh : s.records.transcripts history.session = none) :
      Step s (.newConversation (.worker name) history) { s with seats := update s.seats (.worker name) next }

/-- 同じ可視 event を保持する子の有限経路。 -/
inductive Run : State → List Event → State → Prop where
  | nil (s : State) : Run s [] s
  | cons {s t u : State} {event : Event} {events : List Event} :
      Step s event t → Run t events u → Run s (event :: events) u

/-- 局所席の一段で席族を更新すると、組み合わせ条件が保たれる。 -/
theorem coherent_seat_update {s : State} {seat : Seat} {next : Seats.State} {event : Seats.Event}
    (coherent : Coherent s) (step : Seats.Step (s.seats seat) event next) :
    Coherent { s with seats := update s.seats seat next } := by
  intro other
  by_cases equal : other = seat
  · subst other
    have old := coherent seat
    have ident := Seats.identity_step step
    have valid := Seats.valid_step old.2.2 step
    simp [update, ident.1, ident.2, old.1, old.2.1, valid]
  · simpa [update, equal] using coherent other

/-- すべての子操作は席族の組み合わせ条件を保つ。 -/
theorem coherent_step {s t : State} {event : Event} (coherent : Coherent s)
    (step : Step s event t) : Coherent t := by
  cases step <;> try exact coherent
  all_goals try (apply coherent_seat_update coherent; assumption)
  all_goals
    intro seat
    have old := coherent seat
    simp_all [Coherent, forgetSeats, restartSeats, Seats.Valid]

end Ensemble.Core.NormalShutdownResume


