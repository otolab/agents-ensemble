import Ensemble.NormalShutdownResume.Wiring

/-! # 初期部品状態からの conductor 二巡 -/
namespace Ensemble.NormalShutdownResume.TwoRounds

open External.Runtime.AgentBoundary
/-- 子の状態型。 -/
abbrev CState := Ensemble.Core.NormalShutdownResume.State
/-- 子の一段の関係。 -/
abbrev CStep := Ensemble.Core.NormalShutdownResume.Step
/-- 子の有限経路。 -/
abbrev CRun := Ensemble.Core.NormalShutdownResume.Run
/-- conductor の論理 session。 -/

def key : Session := ⟨0, .conductor, 7⟩
/-- 一巡目の発行前履歴。 -/
def h0 : History := ⟨key, 0, [10], [99]⟩
/-- 一巡目の成功履歴。 -/
def h1 : History := ⟨key, 0, [10, 1, 42], [99]⟩
/-- 二巡目の成功履歴。 -/
def h2 : History := ⟨key, 0, [10, 1, 42, 2, 43], [99]⟩
/-- 指定した発行に対応する Agent の成功観測。 -/
def attempt (before : History) (input response : Nat) : PromptAttempt where
  use := ⟨true, true, true, true, true⟩
  promise := .resolved
  before := before.messages
  atSettlement := before.messages ++ [input, response]
  input := input
  provided := some (response, .stop)
  actualFinal := some (response, .stop)
  generatedAfterInput := [response]
/-- 指定された Agent 観測が既存 PromptSpec を満たす。 -/

theorem attempt_spec (before : History) (input response : Nat) : PromptSpec (attempt before input response) := by
  refine ⟨?_, rfl, ?_, ?_⟩
  · intro _ _; exact ⟨[input, response], rfl⟩
  · intro actual reason final
    simp [attempt] at final
    rcases final with ⟨rfl, rfl⟩
    simp [attempt]
  · intro actual resolved provided
    simp [attempt] at provided
    rcases provided with ⟨rfl, rfl⟩
    exact ⟨[], [], [], by simp [attempt]⟩
/-- conductor の資源が稼働している開始状態。 -/

def start : CState where
  place := 0
  phase := .running
  resources := ⟨fun r => if r = .conductor then .running else .absent⟩
  seats := fun seat => ⟨0, seat, if seat = .conductor then some key else none,
    if seat = .conductor then { live := some h0 } else {}, none, .unknown⟩
  records := ⟨fun _ => none⟩

/-- 同一席に対象 send の相関と active send を置く。 -/
def issue (s : CState) (ref input : Nat) (before : History) : CState :=
  { s with seats := update s.seats .conductor { s.seats .conductor with
    pending := some ⟨ref, before, input⟩
    localState := { (s.seats .conductor).localState with activeSend := some ref } } }

/-- 対象 send の成功を現 live に反映し相関を終結する。 -/
def success (s : CState) (after : History) : CState :=
  { s with seats := update s.seats .conductor { s.seats .conductor with
    pending := none, previous := .succeeded
    localState := { (s.seats .conductor).localState with live := some after, activeSend := none } } }

/-- 停止要求を受け付ける。 -/
def requested (s : CState) : CState := { s with phase := .stopping }

/-- conductor の live を個別記録へ保存する。 -/
def flush (s : CState) (h : History) : CState :=
  let next := { s.seats .conductor with
    localState := { (s.seats .conductor).localState with saveResult := .succeeded } }
  { s with
    seats := update s.seats .conductor next
    records := ⟨update s.records.transcripts h.session (some h)⟩ }

/-- conductor 資源を停止する。 -/
def close (s : CState) : CState :=
  { s with resources := ⟨update s.resources.status .conductor .stopped⟩ }

/-- 全資源停止を完了し全席の process 局所状態を忘れる。 -/
def complete (s : CState) : CState :=
  { s with phase := .stopped, seats := Ensemble.Core.NormalShutdownResume.forgetSeats s.seats }

/-- 次 process を開始し局所状態と直前状態を更新する。 -/
def restart (s : CState) : CState :=
  { s with phase := .starting, seats := Ensemble.Core.NormalShutdownResume.restartSeats s.seats }

/-- 実記録の読取結果を conductor 席へ渡す。 -/
def read (s : CState) (h : History) : CState :=
  { s with seats := update s.seats .conductor { s.seats .conductor with
    localState := { (s.seats .conductor).localState with loaded := some h.session, readHistory := some h } } }

/-- 読取済み履歴を conductor の live に復元する。 -/
def resume (s : CState) (h : History) : CState :=
  { s with seats := update s.seats .conductor { s.seats .conductor with
    localState := { (s.seats .conductor).localState with live := some h, activeSend := none } } }

/-- 再起動後に running 段階へ移る。 -/
def beginRunning (s : CState) : CState := { s with phase := .running }

/-- 停止済み conductor 資源を開始する。 -/
def startResource (s : CState) : CState :=
  { s with resources := ⟨update s.resources.status .conductor .running⟩ }
/-- 一巡目の発行直後。 -/

def a1 := issue start 0 1 h0
/-- 一巡目の成功直後。 -/
def a2 := success a1 h1
/-- 一巡目の停止要求直後。 -/
def a3 := requested a2
/-- 一巡目の flush 成功直後。 -/
def a4 := flush a3 h1
/-- 一巡目の資源停止直後。 -/
def a5 := close a4
/-- 一巡目の全資源停止完了直後。 -/
def a6 := complete a5
/-- 一巡目の再起動直後。 -/
def a7 := restart a6
/-- 一巡目の記録読取直後。 -/
def a8 := read a7 h1
/-- 一巡目の履歴復元直後。 -/
def a9 := resume a8 h1
/-- 一巡目の再開後稼働状態。 -/
def a10 := beginRunning a9
/-- 二巡目の資源再始動直後。 -/
def a11 := startResource a10
/-- 二巡目の発行直後。 -/
def b1 := issue a11 1 2 h1
/-- 二巡目の成功直後。 -/
def b2 := success b1 h2
/-- 二巡目の停止要求直後。 -/
def b3 := requested b2
/-- 二巡目の flush 成功直後。 -/
def b4 := flush b3 h2
/-- 二巡目の資源停止直後。 -/
def b5 := close b4
/-- 二巡目の全資源停止完了直後。 -/
def b6 := complete b5
/-- 二巡目の再起動直後。 -/
def b7 := restart b6
/-- 二巡目の記録読取直後。 -/
def b8 := read b7 h2
/-- 二巡目の履歴復元直後。 -/
def b9 := resume b8 h2
/-- 開始状態が子の初期条件を満たす。 -/

theorem initial : Ensemble.Core.NormalShutdownResume.Initial start := by
  simp [Ensemble.Core.NormalShutdownResume.Initial, Ensemble.Core.NormalShutdownResume.Resources.Initial,
    Ensemble.Core.NormalShutdownResume.Records.Initial, Ensemble.Core.NormalShutdownResume.Seats.Initial,
    Ensemble.Core.NormalShutdownResume.Seats.Valid, Ensemble.Core.NormalShutdownResume.Coherent, start, key, h0]
  constructor
  · intro r
    by_cases h : r = .conductor <;> simp [h]
  · intro seat
    split <;> simp_all
/-- 一巡目に send を発行できる。 -/

theorem first_issue : CStep start (.sendStarted 0) a1 := by
  apply Ensemble.Core.NormalShutdownResume.Step.issue start 0 1 h0
  exact .issue _ _ _ _ rfl (by decide) rfl
/-- 一巡目の同じ send の成功を live に反映する。 -/

theorem first_success : CStep a1 (.sendReturned 0 .succeeded) a2 := by
  apply Ensemble.Core.NormalShutdownResume.Step.returnedSuccess a1 0 h1
  apply Ensemble.Core.NormalShutdownResume.Seats.Step.succeeded _ ⟨0, h0, 1⟩ h1 ⟨0, attempt h0 1 42⟩ 42
  all_goals first | rfl | exact attempt_spec _ _ _
/-- 一巡目の停止要求を受け付ける。 -/

theorem first_request : CStep a2 .stopAccepted a3 := by
  apply Ensemble.Core.NormalShutdownResume.Step.acceptStop <;> rfl
/-- 一巡目の live を保存する。 -/

theorem first_flush : CStep a3 (.flushSucceeded .conductor h1) a4 := by
  apply Ensemble.Core.NormalShutdownResume.Step.flushSuccess a3 .conductor h1
    _ ⟨update a3.records.transcripts h1.session (some h1)⟩
  · rfl
  · exact .flushSucceeded _
  · exact .writeOk _ _ _
/-- 一巡目の資源を停止する。 -/

theorem first_close : CStep a4 (.resourceStopped .conductor) a5 := by
  apply Ensemble.Core.NormalShutdownResume.Step.stopResource
  exact .stop _ _ rfl
/-- 一巡目の所有資源が全て停止した。 -/

theorem first_complete : CStep a5 .activitiesStopped a6 := by
  apply Ensemble.Core.NormalShutdownResume.Step.complete
  · rfl
  · intro r
    simp [a5, a4, a3, a2, a1, close, flush, requested, success, issue, start, update]
    split <;> simp_all
/-- 一巡目の停止から起動する。 -/

theorem first_restart : CStep a6 .restart a7 := by
  apply Ensemble.Core.NormalShutdownResume.Step.restart <;> rfl
/-- 一巡目の保存材料を読む。 -/

theorem first_read : CStep a7 (.recordRead .conductor key) a8 := by
  apply Ensemble.Core.NormalShutdownResume.Step.readRecord a7 .conductor h1 _ ⟨a7.records.transcripts⟩
  · exact .read _ _ rfl rfl
  · exact .read _ _
/-- 一巡目の読取済み履歴を復元する。 -/

theorem first_resume : CStep a8 (.conversationResumed .conductor h1) a9 := by
  apply Ensemble.Core.NormalShutdownResume.Step.resume
  exact .resume _ _ rfl rfl rfl
/-- 再起動後に稼働状態へ移る。 -/

theorem run_again : CStep a9 .running a10 := by
  apply Ensemble.Core.NormalShutdownResume.Step.run <;> rfl
/-- 二巡目に向け資源を再始動する。 -/

theorem start_again : CStep a10 (.resourceStarted .conductor) a11 := by
  apply Ensemble.Core.NormalShutdownResume.Step.startResource
  exact .start _ _ rfl
/-- 二巡目に send を発行できる。 -/

theorem second_issue : CStep a11 (.sendStarted 1) b1 := by
  apply Ensemble.Core.NormalShutdownResume.Step.issue a11 1 2 h1
  exact .issue _ _ _ _ rfl (by decide) rfl
/-- 二巡目の同じ send の成功を live に反映する。 -/

theorem second_success : CStep b1 (.sendReturned 1 .succeeded) b2 := by
  apply Ensemble.Core.NormalShutdownResume.Step.returnedSuccess b1 1 h2
  apply Ensemble.Core.NormalShutdownResume.Seats.Step.succeeded _ ⟨1, h1, 2⟩ h2 ⟨1, attempt h1 2 43⟩ 43
  all_goals first | rfl | exact attempt_spec _ _ _
/-- 二巡目の停止要求を受け付ける。 -/

theorem second_request : CStep b2 .stopAccepted b3 := by
  apply Ensemble.Core.NormalShutdownResume.Step.acceptStop <;> rfl
/-- 二巡目の live を保存する。 -/

theorem second_flush : CStep b3 (.flushSucceeded .conductor h2) b4 := by
  apply Ensemble.Core.NormalShutdownResume.Step.flushSuccess b3 .conductor h2
    _ ⟨update b3.records.transcripts h2.session (some h2)⟩
  · rfl
  · exact .flushSucceeded _
  · exact .writeOk _ _ _
/-- 二巡目の資源を停止する。 -/

theorem second_close : CStep b4 (.resourceStopped .conductor) b5 := by
  apply Ensemble.Core.NormalShutdownResume.Step.stopResource
  exact .stop _ _ rfl
/-- 二巡目の所有資源が全て停止した。 -/

theorem second_complete : CStep b5 .activitiesStopped b6 := by
  apply Ensemble.Core.NormalShutdownResume.Step.complete
  · rfl
  · intro r
    simp [b5, b4, b3, b2, b1, a11, a10, a9, a8, a7, a6, a5, a4, a3, a2, a1,
      close, flush, requested, success, issue, start, update, startResource, beginRunning,
      resume, read, restart, complete]
    split <;> simp_all
/-- 二巡目の停止から起動する。 -/

theorem second_restart : CStep b6 .restart b7 := by
  apply Ensemble.Core.NormalShutdownResume.Step.restart <;> rfl
/-- 二巡目の保存材料を読む。 -/

theorem second_read : CStep b7 (.recordRead .conductor key) b8 := by
  apply Ensemble.Core.NormalShutdownResume.Step.readRecord b7 .conductor h2 _ ⟨b7.records.transcripts⟩
  · exact .read _ _ rfl rfl
  · exact .read _ _
/-- 二巡目の読取済み履歴を復元する。 -/

theorem second_resume : CStep b8 (.conversationResumed .conductor h2) b9 := by
  apply Ensemble.Core.NormalShutdownResume.Step.resume
  exact .resume _ _ rfl rfl rfl

/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_start : Wiring.Coherent start := Wiring.initial_coherent initial
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a1 : Wiring.Coherent a1 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_start first_issue
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a2 : Wiring.Coherent a2 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a1 first_success
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a3 : Wiring.Coherent a3 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a2 first_request
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a4 : Wiring.Coherent a4 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a3 first_flush
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a5 : Wiring.Coherent a5 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a4 first_close
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a6 : Wiring.Coherent a6 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a5 first_complete
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a7 : Wiring.Coherent a7 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a6 first_restart
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a8 : Wiring.Coherent a8 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a7 first_read
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a9 : Wiring.Coherent a9 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a8 first_resume
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a10 : Wiring.Coherent a10 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a9 run_again
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_a11 : Wiring.Coherent a11 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a10 start_again
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b1 : Wiring.Coherent b1 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_a11 second_issue
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b2 : Wiring.Coherent b2 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_b1 second_success
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b3 : Wiring.Coherent b3 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_b2 second_request
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b4 : Wiring.Coherent b4 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_b3 second_flush
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b5 : Wiring.Coherent b5 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_b4 second_close
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b6 : Wiring.Coherent b6 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_b5 second_complete
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b7 : Wiring.Coherent b7 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_b6 second_restart
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b8 : Wiring.Coherent b8 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_b7 second_read
/-- この状態までの部品一段で席族の整合性が保たれる。 -/
theorem coherent_b9 : Wiring.Coherent b9 := Ensemble.Core.NormalShutdownResume.coherent_step coherent_b8 second_resume

/-- flush が書いた値は、停止・再起動で当該鍵を変更しないため読取に到達する。 -/
theorem first_connected : ((Wiring.view a9).data.locals .conductor).live = some h1 := by
  have path : Run (Wiring.view a4) [.resourceStopped .conductor, .activitiesStopped, .restart]
      (Wiring.view a7) :=
    .cons (Wiring.step coherent_a4 first_close) (.cons (Wiring.step coherent_a5 first_complete)
      (.cons (Wiring.step coherent_a6 first_restart) (.nil _)))
  have beforePath : Run (Wiring.view a2) [.stopAccepted] (Wiring.view a3) :=
    .cons (Wiring.step coherent_a2 first_request) (.nil _)
  have result := success_flush_resume (after := h1) (Wiring.step coherent_a1 first_success) beforePath rfl
    (Wiring.step coherent_a3 first_flush) path rfl (Wiring.step coherent_a7 first_read) (Wiring.step coherent_a8 first_resume)
  obtain ⟨_, _, _, _, _, _, _, live, _⟩ := result
  exact live
/-- 二巡目の flush と読取から復元の連続性を導く。 -/

theorem second_connected : ((Wiring.view b9).data.locals .conductor).live = some h2 := by
  have path : Run (Wiring.view b4) [.resourceStopped .conductor, .activitiesStopped, .restart]
      (Wiring.view b7) :=
    .cons (Wiring.step coherent_b4 second_close) (.cons (Wiring.step coherent_b5 second_complete)
      (.cons (Wiring.step coherent_b6 second_restart) (.nil _)))
  have beforePath : Run (Wiring.view b2) [.stopAccepted] (Wiring.view b3) :=
    .cons (Wiring.step coherent_b2 second_request) (.nil _)
  have result := success_flush_resume (after := h2) (Wiring.step coherent_b1 second_success) beforePath rfl
    (Wiring.step coherent_b3 second_flush) path rfl (Wiring.step coherent_b7 second_read) (Wiring.step coherent_b8 second_resume)
  obtain ⟨_, _, _, _, _, _, _, live, _⟩ := result
  exact live

/-- 二回とも実発行・Agent の正常成功・個別保存・全資源停止・残存記録読取を通る。 -/
theorem two_rounds : CRun start
    [.sendStarted 0, .sendReturned 0 .succeeded, .stopAccepted, .flushSucceeded .conductor h1,
     .resourceStopped .conductor, .activitiesStopped, .restart, .recordRead .conductor key,
     .conversationResumed .conductor h1, .running, .resourceStarted .conductor,
     .sendStarted 1, .sendReturned 1 .succeeded, .stopAccepted, .flushSucceeded .conductor h2,
     .resourceStopped .conductor, .activitiesStopped, .restart, .recordRead .conductor key,
     .conversationResumed .conductor h2] b9 :=
  .cons first_issue (.cons first_success (.cons first_request (.cons first_flush
  (.cons first_close (.cons first_complete (.cons first_restart (.cons first_read
  (.cons first_resume (.cons run_again (.cons start_again (.cons second_issue
  (.cons second_success (.cons second_request (.cons second_flush (.cons second_close
  (.cons second_complete (.cons second_restart (.cons second_read (.cons second_resume (.nil _))))))))))))))))))))

/-- 親の有限経路も子と同じ可視列を持つ。 -/
theorem parent_two_rounds : Run (Wiring.view start)
    [.sendStarted 0, .sendReturned 0 .succeeded, .stopAccepted, .flushSucceeded .conductor h1,
     .resourceStopped .conductor, .activitiesStopped, .restart, .recordRead .conductor key,
     .conversationResumed .conductor h1, .running, .resourceStarted .conductor,
     .sendStarted 1, .sendReturned 1 .succeeded, .stopAccepted, .flushSucceeded .conductor h2,
     .resourceStopped .conductor, .activitiesStopped, .restart, .recordRead .conductor key,
     .conversationResumed .conductor h2] (Wiring.view b9) := Wiring.run coherent_start two_rounds

end Ensemble.NormalShutdownResume.TwoRounds
