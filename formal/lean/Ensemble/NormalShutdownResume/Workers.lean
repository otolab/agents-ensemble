import Ensemble.NormalShutdownResume.Wiring

/-! # worker の復元と別会話 fallback -/
namespace Ensemble.NormalShutdownResume.Workers
/-- 一人目の旧論理 session。 -/

def old1 : Session := ⟨0, .worker 1, 10⟩
/-- 一人目の fallback 後の別 session。 -/
def new1 : Session := ⟨0, .worker 1, 11⟩
/-- 二人目の論理 session。 -/
def session2 : Session := ⟨0, .worker 2, 20⟩
/-- 一人目の旧履歴。 -/
def history1 : History := ⟨old1, 0, [1, 2], [3]⟩
/-- 二人目の履歴。 -/
def history2 : History := ⟨session2, 0, [4, 5], [6]⟩
/-- context を持ち越さない新会話。 -/
def fresh1 : History := ⟨new1, 0, [], []⟩
/-- 二会話それぞれの参照と実記録。 -/

def records : Durable where
  selected := fun seat => if seat = .worker 1 then some old1 else
    if seat = .worker 2 then some session2 else none
  transcripts := fun session => if session = old1 then some history1 else
    if session = session2 then some history2 else none
/-- 二 worker の復元時の観測。 -/

def before : View where
  data := ⟨0, .starting, fun _ => .absent,
    fun seat => if seat = .worker 1 then { live := some history1, queue := [21] } else
      if seat = .worker 2 then { live := some history2, queue := [22, 23] } else {}, records⟩
  conductorPending := none
  conductorPrevious := .unknown
/-- 一人目の復元が失敗した状態。 -/

def failed : View := { before with data := { before.data with
  locals := update before.data.locals (.worker 1) (before.data.locals (.worker 1)).failedRestore } }
/-- 一人目が新会話へ切り替わった状態。 -/
def fallback : View := { failed with data := { failed.data with
  locals := update failed.data.locals (.worker 1) { live := some fresh1 }
  durable := { failed.data.durable with selected := update failed.data.durable.selected (.worker 1) (some new1) } } }
/-- 一人目の失敗が可視 event として発生する。 -/

theorem fail_step : Step before (.resumeFailed (.worker 1)) failed := by
  apply Step.resumeFailure <;> rfl
/-- 失敗後に別 session の fallback が発生する。 -/

theorem fallback_step : Step failed (.newConversation (.worker 1) fresh1) fallback := by
  apply Step.workerNew failed 1 old1 fresh1 <;> first | rfl | decide
/-- 失敗と fallback を同じ有限経路でつなぐ。 -/

theorem finite_path : Run before [.resumeFailed (.worker 1), .newConversation (.worker 1) fresh1] fallback :=
  .cons fail_step (.cons fallback_step (.nil _))

/-- worker 1 の失敗・新会話は worker 2 の live、局所 queue、実記録を変えない。 -/
theorem other_worker_unchanged :
    (fallback.data.locals (.worker 2)).live = some history2 ∧
    (fallback.data.locals (.worker 2)).queue = [22, 23] ∧
    fallback.data.durable.transcripts session2 = some history2 := by
  decide

/-- fallback は旧会話と異なり、旧 transcript を残し、新会話の context は空。 -/
theorem fallback_is_new :
    new1 ≠ old1 ∧ fresh1.messages = [] ∧ fresh1.summaries = [] ∧
    fallback.data.durable.transcripts old1 = some history1 ∧
    fallback.data.durable.selected (.worker 1) = some new1 := by
  decide

/-- 未attach worker に process は存在せず、停止済みでも稼働中でもない。 -/
theorem lazy_unattached :
    fallback.data.resources (.worker 3) = .absent ∧
    fallback.data.resources (.worker 3) ≠ .stopped ∧
    fallback.data.resources (.worker 3) ≠ .running := by
  decide


/-- 既存記録を保持した running の部品初期状態から worker の経路を始める。 -/
def childStart : Ensemble.Core.NormalShutdownResume.State where
  place := 0
  phase := .running
  resources := ⟨fun _ => .absent⟩
  seats := fun seat => ⟨0, seat, records.selected seat, {}, none, .unknown⟩
  records := ⟨records.transcripts⟩

/-- 停止要求を受け付けた子状態。 -/
def childStop := { childStart with phase := .stopping }
/-- 所有資源停止と局所状態の忘却後。 -/
def childStopped := { childStop with
  phase := .stopped
  seats := Ensemble.Core.NormalShutdownResume.forgetSeats childStop.seats }
/-- 次 process を開始した子状態。 -/
def childRestart := { childStopped with
  phase := .starting
  seats := Ensemble.Core.NormalShutdownResume.restartSeats childStopped.seats }
/-- worker 2 の実記録読取後。 -/
def childRead :=
  let next := { childRestart.seats (.worker 2) with localState := { loaded := some session2, readHistory := some history2 } }
  { childRestart with seats := update childRestart.seats (.worker 2) next }
/-- worker 2 の履歴復元後。 -/
def childResume :=
  let next := { childRead.seats (.worker 2) with localState := { (childRead.seats (.worker 2)).localState with live := some history2, activeSend := none } }
  { childRead with seats := update childRead.seats (.worker 2) next }
/-- worker 1 の復元失敗後。 -/
def childFail :=
  let next := { childResume.seats (.worker 1) with localState := (childResume.seats (.worker 1)).localState.failedRestore }
  { childResume with seats := update childResume.seats (.worker 1) next }
/-- worker 1 の別会話 fallback 後。 -/
def childFallback :=
  let next := { childFail.seats (.worker 1) with selected := some new1, localState := { live := some fresh1 } }
  { childFail with seats := update childFail.seats (.worker 1) next }

/-- 既存記録を持つ子の開始状態は部品初期条件を満たす。 -/
theorem child_initial : Ensemble.Core.NormalShutdownResume.Initial childStart := by
  simp [Ensemble.Core.NormalShutdownResume.Initial, Ensemble.Core.NormalShutdownResume.Resources.Initial,
    Ensemble.Core.NormalShutdownResume.Records.Initial, Ensemble.Core.NormalShutdownResume.Seats.Initial,
    Ensemble.Core.NormalShutdownResume.Seats.Valid, Ensemble.Core.NormalShutdownResume.Coherent,
    childStart, records, old1, session2]
  intro seat
  split <;> simp_all

/-- 子の停止要求を受け付ける。 -/
theorem child_stop : Ensemble.Core.NormalShutdownResume.Step childStart .stopAccepted childStop := .acceptStop _ rfl

/-- 未所有資源を停止済みとせずに停止を完了する。 -/
theorem child_stopped : Ensemble.Core.NormalShutdownResume.Step childStop .activitiesStopped childStopped := by
  apply Ensemble.Core.NormalShutdownResume.Step.complete
  · rfl
  · intro resource
    exact Or.inl rfl

/-- 子の次 process を開始する。 -/
theorem child_restart : Ensemble.Core.NormalShutdownResume.Step childStopped .restart childRestart := .restart _ rfl

/-- worker 2 の選択と実記録を結び読取を行う。 -/
theorem child_read : Ensemble.Core.NormalShutdownResume.Step childRestart (.recordRead (.worker 2) session2) childRead := by
  apply Ensemble.Core.NormalShutdownResume.Step.readRecord childRestart (.worker 2) history2 _ childRestart.records
  · exact .read _ _ rfl rfl
  · exact .read _ _

/-- worker 2 が読取済み履歴を復元する。 -/
theorem child_resume : Ensemble.Core.NormalShutdownResume.Step childRead (.conversationResumed (.worker 2) history2) childResume := by
  apply Ensemble.Core.NormalShutdownResume.Step.resume
  exact .resume _ _ rfl rfl rfl

/-- worker 1 の復元失敗を観測する。 -/
theorem child_fail : Ensemble.Core.NormalShutdownResume.Step childResume (.resumeFailed (.worker 1)) childFail := by
  apply Ensemble.Core.NormalShutdownResume.Step.resumeFailure
  · rfl
  · exact .resumeFailed _

/-- worker 1 は旧会話と異なる新会話へ移る。 -/
theorem child_fallback : Ensemble.Core.NormalShutdownResume.Step childFail (.newConversation (.worker 1) fresh1) childFallback := by
  apply Ensemble.Core.NormalShutdownResume.Step.workerNew childFail 1 fresh1
  · rfl
  · exact .newConversation _ old1 fresh1 rfl rfl rfl rfl (by decide)
  · rfl

/-- 部品初期状態から停止・復元・fallback へ実際に到達する。 -/
theorem child_path : Ensemble.Core.NormalShutdownResume.Run childStart
    [.stopAccepted, .activitiesStopped, .restart, .recordRead (.worker 2) session2,
      .conversationResumed (.worker 2) history2, .resumeFailed (.worker 1), .newConversation (.worker 1) fresh1]
    childFallback :=
  .cons child_stop (.cons child_stopped (.cons child_restart (.cons child_read
    (.cons child_resume (.cons child_fail (.cons child_fallback (.nil _)))))))

/-- 子の到達経路を同じ event 列で親へ射影する。 -/
theorem child_parent_path : Run (Wiring.view childStart)
    [.stopAccepted, .activitiesStopped, .restart, .recordRead (.worker 2) session2,
      .conversationResumed (.worker 2) history2, .resumeFailed (.worker 1), .newConversation (.worker 1) fresh1]
    (Wiring.view childFallback) := Wiring.run (Wiring.initial_coherent child_initial) child_path

/-- worker 1 の fallback 後も worker 2 の live と実記録が残る。 -/
theorem child_other_worker : ((Wiring.view childFallback).data.locals (.worker 2)).live = some history2 ∧
    (Wiring.view childFallback).data.durable.transcripts session2 = some history2 := by decide

end Ensemble.NormalShutdownResume.Workers
