import OperatorAgent.ShutdownResume.External
import OperatorAgent.Harness.MachineExample
import OperatorAgent.Thread.StorageChecks

/-! # 停止・次回再開の指定有限例

二回の成功はそれぞれ実際の send から、同じ対象の論理履歴成長、成功 flush、
資源停止、残存 transcript と次回復元までつなぐ。論理的な相関は保存材料ではない。
有限例は任意の過去の供給や実 Pi の適合を示さない。 -/
namespace OperatorAgent.ShutdownResume.Example

open OperatorAgent.Harness
open External.Runtime.AgentBoundary
namespace Q
export OperatorAgent.Harness.Queue (State Step Active CanSend Selection Eligible IsMessage Ahead updateCall put initial Reachable)
end Q
namespace E
export OperatorAgent.Harness.Queue.Example (policy accepted sent firstCall first_ready m1 ordinary)
end E
namespace C
export OperatorAgent.Core.ShutdownResume (State Step Initial Run)
end C

/-- この有限例の両会話の固定 Harness 方針。 -/
def policy : Role → Queue.Policy := fun _ => E.policy
/-- 一巡目発行時。 -/
def beforeHistory : History := ⟨9, 0, [7, 8], [30]⟩
/-- 一巡目の成功が伸ばした同じ履歴。 -/
def opHistory : History := ⟨9, 0, [7, 8, 1, 42], [30]⟩
/-- 二巡目の成功が伸ばした同じ履歴。 -/
def secondHistory : History := ⟨9, 0, [7, 8, 1, 42, 1, 43], [30]⟩
/-- 以前の有効な保存履歴。 -/
def oldHistory : History := ⟨9, 0, [7], []⟩
/-- assistant の独立した履歴。 -/
def asHistory : History := ⟨10, 0, [20], []⟩

/-- 指定した通常成功の論理 prompt。実際の返却や保存を予言しない。 -/
def attempt (before : History) (response : Nat) : PromptAttempt where
  use := ⟨true, true, true, true, true⟩
  promise := .resolved
  before := before.messages
  atSettlement := before.messages ++ [1, response]
  input := 1
  provided := some (response, .stop)
  actualFinal := some (response, .stop)
  generatedAfterInput := [response]

/-- 指定 prompt は既存 Agent の義務と正常成功を満たす。 -/
theorem attempt_spec (before : History) (response : Nat) :
    PromptSpec (attempt before response) ∧ PromptSucceeded (attempt before response) := by
  constructor
  · refine ⟨?_, rfl, ?_, ?_⟩
    · intro _ _; exact ⟨[1, response], rfl⟩
    · intro actual reason final; simp [attempt] at final; rcases final with ⟨rfl, rfl⟩; simp [attempt]
    · intro actual resolved provided; simp [attempt] at provided; rcases provided with ⟨rfl, rfl⟩
      exact ⟨[], [], [], by simp [attempt]⟩
  · exact ⟨rfl, response, rfl⟩

/-- 会話 record、transcript、Thread、watch は別の保存対象。 -/
def durable : Durable where
  records := update (fun _ => none) 5 (some 9)
  transcripts := update (update (fun _ => none) 9 (some oldHistory)) 10 (some asHistory)
  assistantKey := some 10
  thread := some 1
  pendingReport := some 11

/-- 一巡目の send より前の開始観測。 -/
def initialState : C.State where
  data := ⟨.running, durable, 5, { live := some beforeHistory }, { live := some asHistory }, none, none⟩
  operator := E.accepted
  assistant := Q.initial .succeeded
  operatorClosed := false
  assistantClosed := false
  watchClosed := false
  operatorIdentity := 9
  assistantIdentity := 10
  promptInput := fun _ batch => batch.length

/-- 実発行済みだが未終結の一巡目。 -/
def start : C.State :=
  { (initialState.put .operator E.sent).setPending .operator (some ⟨0, beforeHistory, attempt beforeHistory 42⟩) with
    data := initialState.data.startSend .operator 0 }
/-- 一巡目の Queue 正常終結。 -/
def firstQueue : Q.State := Queue.finish E.sent 0 E.firstCall (.returned .succeeded) .succeeded
/-- 同じ成功が元の live にも反映された状態。 -/
def returned : C.State :=
  { (((start.put .operator firstQueue).setPending .operator none).setSuccess .operator (some (0, opHistory))) with
    data := start.data.reflectSuccess .operator 0 beforeHistory opHistory }
/-- 停止要求。 -/
def requested : C.State := { returned with data := { returned.data with phase := .stopping } }
/-- 一巡目の成功 flush。 -/
def flushed : C.State :=
  { requested with data := (requested.data.put .operator { requested.data.get .operator with saveResult := .succeeded }).modifyDurable (fun d => { d with transcripts := update d.transcripts 9 (some opHistory) }) }
/-- 一巡目の operator 資源停止。 -/
def closedOperator : C.State := flushed.close .operator
/-- 一巡目の assistant 資源停止。 -/
def closedAssistant : C.State := closedOperator.close .assistant
/-- 一巡目の watch 資源停止。 -/
def closedWatch : C.State := { closedAssistant with watchClosed := true }
/-- 一巡目の揮発状態を破棄した停止。 -/
def stopped : C.State := { closedWatch with data := { closedWatch.data.forget with phase := .stopped } }
/-- 一巡目の保存材料から次の process を開始。 -/
def restarted : C.State :=
  { stopped with data := { stopped.data.forget with phase := .starting }, operatorClosed := false, assistantClosed := false, watchClosed := false }
/-- operator record の読取。 -/
def opRead : C.State := { restarted with data := restarted.data.put .operator { restarted.data.get .operator with loadedKey := some 9 } }
/-- operator transcript の復元。 -/
def opResumed : C.State := { opRead with data := opRead.data.put .operator { opRead.data.get .operator with live := some opHistory } }
/-- assistant record の読取。 -/
def asRead : C.State := { opResumed with data := opResumed.data.put .assistant { opResumed.data.get .assistant with loadedKey := some 10 } }
/-- assistant transcript の復元。 -/
def asResumed : C.State := { asRead with data := asRead.data.put .assistant { asRead.data.get .assistant with live := some asHistory } }
/-- 別の共有 Thread の読取。 -/
def threadRead : C.State := { asResumed with data := { asResumed.data with threadRead := some 1 } }
/-- 一巡目の再開後の稼働。 -/
def running : C.State := { threadRead with data := { threadRead.data with phase := .running } }
/-- 一巡目の終結後、新しい入力を受け付ける。 -/
def acceptedQueue : Q.State :=
  { firstQueue with requests := firstQueue.requests ++ [E.ordinary], priority := Queue.acceptPriority firstQueue E.ordinary }
/-- 二巡目の新入力を受けた状態。 -/
def accepted : C.State := running.put .operator acceptedQueue
/-- 二巡目の送信を出力した Queue。 -/
def sentQueue : Q.State := Q.updateCall acceptedQueue 1 ⟨[E.ordinary], false, false, none, []⟩
/-- 二巡目の同じ live に対する発行。 -/
def sent : C.State :=
  { (accepted.put .operator sentQueue).setPending .operator (some ⟨1, opHistory, attempt opHistory 43⟩) with
    data := accepted.data.startSend .operator 1 }
/-- 二巡目の成功を反映した Queue。 -/
def secondQueue : Q.State := Queue.finish sentQueue 1 ⟨[E.ordinary], false, false, none, []⟩ (.returned .succeeded) .succeeded
/-- 二巡目の成功を同じ live に反映した状態。 -/
def secondReturned : C.State :=
  { (((sent.put .operator secondQueue).setPending .operator none).setSuccess .operator (some (1, secondHistory))) with
    data := sent.data.reflectSuccess .operator 1 opHistory secondHistory }
/-- 二巡目の停止要求。 -/
def secondRequested : C.State := { secondReturned with data := { secondReturned.data with phase := .stopping } }
/-- 二巡目の成功履歴を flush した状態。 -/
def secondFlushed : C.State :=
  { secondRequested with data := (secondRequested.data.put .operator { secondRequested.data.get .operator with saveResult := .succeeded }).modifyDurable (fun d => { d with transcripts := update d.transcripts 9 (some secondHistory) }) }
/-- 二巡目の operator 資源停止。 -/
def secondClosedOperator : C.State := secondFlushed.close .operator
/-- 二巡目の assistant 資源停止。 -/
def secondClosedAssistant : C.State := secondClosedOperator.close .assistant
/-- 二巡目の watch 資源停止。 -/
def secondClosedWatch : C.State := { secondClosedAssistant with watchClosed := true }
/-- 二巡目の揮発状態を破棄した停止。 -/
def secondStopped : C.State := { secondClosedWatch with data := { secondClosedWatch.data.forget with phase := .stopped } }
/-- 二巡目の保存材料からの次回起動。 -/
def secondRestarted : C.State :=
  { secondStopped with data := { secondStopped.data.forget with phase := .starting }, operatorClosed := false, assistantClosed := false, watchClosed := false }
/-- 二巡目の停止後の record 読取。 -/
def secondRead : C.State := { secondRestarted with data := secondRestarted.data.put .operator { secondRestarted.data.get .operator with loadedKey := some 9 } }
/-- 二巡目の成功履歴を残存 transcript から復元。 -/
def secondResumed : C.State := { secondRead with data := secondRead.data.put .operator { secondRead.data.get .operator with live := some secondHistory } }

/-- 開始時の Queue は既存の空状態から受付により到達する。 -/
theorem initial : C.Initial policy initialState := by
  have accepted : Queue.Reachable E.policy E.accepted := by
    have step : Queue.Step E.policy Queue.Example.start (.accept E.m1) [.accepted 0] E.accepted :=
      .accept Queue.Example.start E.m1 (by simp [Queue.Example.start, Queue.initial]) trivial
    exact .next (.initial .succeeded) step
  refine ⟨rfl, accepted, .initial .succeeded, ?_, rfl, rfl, rfl, rfl⟩
  simp [initialState, Data.Aligned, Data.key, keyMatches, liveMatches, durable, update, beforeHistory, asHistory]

/-- 一巡目の発行は Queue と同じ対象を用いる。 -/
theorem first_issue : C.Step policy initialState (.turnStarted .operator 0) start :=
  Core.ShutdownResume.Step.send initialState .operator 0 [E.m1] E.sent beforeHistory (attempt beforeHistory 42)
    rfl rfl rfl rfl (.send E.accepted 0 [E.m1] E.first_ready)

/-- 一巡目の発行は返却前に未終結である。 -/
theorem old_active : Q.Active start.operator 0 := by
  exact ⟨E.firstCall, by simp [start, initialState, Core.ShutdownResume.State.setPending,
    Core.ShutdownResume.State.put, E.sent, Queue.Example.sent, Queue.updateCall, Queue.put], rfl⟩

/-- 一巡目の Queue は同じ対象の成功返却を受けられる。 -/
theorem first_queue_return : Q.Step E.policy E.sent (.returned 0 .succeeded) [] firstQueue := by
  apply Queue.Step.returned E.sent 0 E.firstCall .succeeded .succeeded
  · simp [E.sent, Queue.Example.sent, Queue.updateCall, Queue.put]
  · rfl
  · decide
  · exact ⟨rfl, rfl⟩

/-- 一巡目の成功は同じ prompt と履歴を伴う。 -/
theorem first_success : C.Step policy start (.turnReturned .operator 0 .succeeded) returned := by
  apply Core.ShutdownResume.Step.returnedSuccess start .operator 0 firstQueue E.firstCall beforeHistory opHistory
    (attempt beforeHistory 42) first_queue_return
  · change E.sent.calls 0 = some E.firstCall
    simp [E.sent, Queue.Example.sent, Queue.updateCall, Queue.put]
  · rfl
  · rfl
  · rfl
  · rfl
  · rfl
  · rfl
  · exact (attempt_spec _ _).1
  · exact (attempt_spec _ _).2
  · rfl
  · rfl

/-- 二巡目の入力は再開後に新規受付される。 -/
theorem accept_step : Q.Step E.policy firstQueue (.accept E.ordinary) [.accepted 3] acceptedQueue := by
  apply Queue.Step.accept
  · simp [firstQueue, Queue.finish, Queue.updateCall, E.sent, Queue.Example.sent,
      E.accepted, Queue.Example.accepted, Queue.Example.start, Queue.initial, E.m1, E.ordinary]
  · simp [Queue.WellFormed, Queue.IsMessage, E.ordinary]

/-- 一巡目の終結後、二巡目の選択・発行条件を満たす。 -/
theorem next_ready : Q.CanSend E.policy acceptedQueue 1 [E.ordinary] := by
  simp [Q.CanSend, Q.Selection, Q.Eligible, Q.IsMessage, Q.Ahead, Queue.Active,
    acceptedQueue, Queue.acceptPriority, firstQueue, Queue.finish, Queue.updateCall, Queue.put,
    E.sent, Queue.Example.sent, E.accepted, Queue.Example.accepted, Queue.Example.start,
    Queue.initial, E.policy, Queue.Example.policy, E.firstCall, Queue.Example.firstCall,
    E.m1, E.ordinary]
  intro old call found
  by_cases h : old = 0 <;> simp [h] at found
  subst call
  decide

/-- 二巡目も同じ会話の live に発行する。 -/
theorem second_issue : C.Step policy accepted (.turnStarted .operator 1) sent :=
  Core.ShutdownResume.Step.send accepted .operator 1 [E.ordinary] sentQueue opHistory (attempt opHistory 43)
    rfl rfl rfl rfl (.send acceptedQueue 1 [E.ordinary] next_ready)

/-- 二巡目の Queue は同じ対象の成功返却を受けられる。 -/
theorem second_queue_return : Q.Step E.policy sentQueue (.returned 1 .succeeded) [] secondQueue := by
  apply Queue.Step.returned sentQueue 1 ⟨[E.ordinary], false, false, none, []⟩ .succeeded .succeeded
  · simp [sentQueue, Queue.updateCall, Queue.put]
  · rfl
  · decide
  · exact ⟨rfl, rfl⟩

/-- 二巡目の成功は一巡目を含む履歴を伸ばす。 -/
theorem second_success : C.Step policy sent (.turnReturned .operator 1 .succeeded) secondReturned := by
  apply Core.ShutdownResume.Step.returnedSuccess sent .operator 1 secondQueue
    ⟨[E.ordinary], false, false, none, []⟩ opHistory secondHistory (attempt opHistory 43) second_queue_return
  · change sentQueue.calls 1 = some ⟨[E.ordinary], false, false, none, []⟩
    simp [sentQueue, Queue.updateCall, Queue.put]
  · rfl
  · rfl
  · rfl
  · rfl
  · rfl
  · rfl
  · exact (attempt_spec _ _).1
  · exact (attempt_spec _ _).2
  · rfl
  · rfl

/-- 二巡の send・成功・保存・停止・再復元の同一有限経路。 -/
theorem normal_run : C.Run policy initialState
    [.turnStarted .operator 0, .turnReturned .operator 0 .succeeded,
     .stopAccepted, .flushSucceeded .operator opHistory, .silent, .silent, .silent,
     .activitiesStopped, .restart, .recordRead .operator 9, .conversationResumed .operator opHistory,
     .recordRead .assistant 10, .conversationResumed .assistant asHistory, .threadRead 1, .running,
     .inputAccepted .operator 3, .turnStarted .operator 1, .turnReturned .operator 1 .succeeded,
     .stopAccepted, .flushSucceeded .operator secondHistory, .silent, .silent, .silent,
     .activitiesStopped, .restart, .recordRead .operator 9, .conversationResumed .operator secondHistory] secondResumed := by
  apply Core.ShutdownResume.Run.cons first_issue
  apply Core.ShutdownResume.Run.cons first_success
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.acceptStop returned rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.flush requested .operator opHistory rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation flushed .operator rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation closedOperator .assistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeWatch closedAssistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.stop closedWatch rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.restart stopped rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.read restarted .operator 9 rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.resume opRead .operator opHistory rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.read opResumed .assistant 10 rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.resume asRead .assistant asHistory rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.threadRead asResumed 1 rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.run threadRead rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.accept running .operator E.ordinary acceptedQueue rfl rfl accept_step)
  apply Core.ShutdownResume.Run.cons second_issue
  apply Core.ShutdownResume.Run.cons second_success
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.acceptStop secondReturned rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.flush secondRequested .operator secondHistory rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation secondFlushed .operator rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation secondClosedOperator .assistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeWatch secondClosedAssistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.stop secondClosedWatch rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.restart secondStopped rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.read secondRestarted .operator 9 rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.resume secondRead .operator secondHistory rfl rfl rfl rfl)
  exact .nil _

/-- 一巡目の実際の通常成功から、追加の経路仮定なしで live 更新を導く。 -/
theorem first_issue_live_success : returned.data.operator.live = some opHistory := by
  obtain ⟨before, after, prompt, call, origin, found, old, new, input, spec, success,
    marker, live, afterLive, recorded⟩ := Core.ShutdownResume.success_live_inversion first_success
  change returned.operatorSuccess = some (0, after) at recorded
  have expected : returned.operatorSuccess = some (0, opHistory) := rfl
  rw [expected] at recorded
  cases recorded
  exact afterLive

/-- 二巡目の通常成功からも、追加の経路仮定なしで live 更新を導く。 -/
theorem second_issue_live_success : secondReturned.data.operator.live = some secondHistory := by
  obtain ⟨before, after, prompt, call, origin, found, old, new, input, spec, success,
    marker, live, afterLive, recorded⟩ := Core.ShutdownResume.success_live_inversion second_success
  change secondReturned.operatorSuccess = some (1, after) at recorded
  have expected : secondReturned.operatorSuccess = some (1, secondHistory) := rfl
  rw [expected] at recorded
  cases recorded
  exact afterLive

/-- 同じ成功の反転と、実経路上の live・残存材料・復元を結ぶ。 -/
theorem success_save_resume :
    (∃ (input response : Nat) (leading middle suffix : List Nat),
      (Wiring.view start).operator.inputs 0 = some input ∧
      opHistory.messages = beforeHistory.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix) ∧
    returned.data.operator.live = some opHistory ∧ stopped.data.durable.transcripts 9 = some opHistory ∧
    opResumed.data.operator.live = some opHistory ∧
    (∃ (input response : Nat) (leading middle suffix : List Nat),
      (Wiring.view sent).operator.inputs 1 = some input ∧
      secondHistory.messages = opHistory.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix) ∧
    secondReturned.data.operator.live = some secondHistory ∧
    secondStopped.data.durable.transcripts 9 = some secondHistory ∧
    secondResumed.data.operator.live = some secondHistory := by
  obtain ⟨input, response, before, after, leading, middle, suffix, active, inactive,
    inputEq, origin, cleared, recorded, conversation, branch, adds, data⟩ :=
    success_inversion (Wiring.step policy first_success)
  change (Wiring.view start).operator.origin = some (0, before) at origin
  have firstOrigin : (Wiring.view start).operator.origin = some (0, beforeHistory) := rfl
  rw [firstOrigin] at origin
  cases origin
  change returned.operatorSuccess = some (0, after) at recorded
  have firstResult : returned.operatorSuccess = some (0, opHistory) := rfl
  rw [firstResult] at recorded
  cases recorded
  obtain ⟨input2, response2, before2, after2, leading2, middle2, suffix2, active2, inactive2,
    inputEq2, origin2, cleared2, recorded2, conversation2, branch2, adds2, data2⟩ :=
    success_inversion (Wiring.step policy second_success)
  change (Wiring.view sent).operator.origin = some (1, before2) at origin2
  have secondOrigin : (Wiring.view sent).operator.origin = some (1, opHistory) := rfl
  rw [secondOrigin] at origin2
  cases origin2
  change secondReturned.operatorSuccess = some (1, after2) at recorded2
  have secondResult : secondReturned.operatorSuccess = some (1, secondHistory) := rfl
  rw [secondResult] at recorded2
  cases recorded2
  exact ⟨⟨input, response, leading, middle, suffix, inputEq, adds⟩, first_issue_live_success, rfl, rfl,
    ⟨input2, response2, leading2, middle2, suffix2, inputEq2, adds2⟩, second_issue_live_success, rfl, rfl⟩

/-- 二巡の実経路は一般の成功・保存・復元定理の条件を満たす。 -/
theorem two_success_flush_resume :
    (∃ input response before leading middle suffix,
      (Wiring.view start).operator.inputs 0 = some input ∧
      (Wiring.view start).operator.origin = some (0, before) ∧
      opHistory.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix ∧
      returned.data.operator.live = some opHistory ∧
      flushed.data.durable.transcripts opHistory.conversation = some opHistory ∧
      opResumed.data.operator.live = some opHistory) ∧
    (∃ input response before leading middle suffix,
      (Wiring.view sent).operator.inputs 1 = some input ∧
      (Wiring.view sent).operator.origin = some (1, before) ∧
      secondHistory.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix ∧
      secondReturned.data.operator.live = some secondHistory ∧
      secondFlushed.data.durable.transcripts secondHistory.conversation = some secondHistory ∧
      secondResumed.data.operator.live = some secondHistory) := by
  have first := success_flush_resume (Wiring.step policy first_success)
    (Wiring.step policy (Core.ShutdownResume.Step.acceptStop returned rfl))
    (Wiring.step policy (Core.ShutdownResume.Step.flush requested .operator opHistory rfl rfl))
    (by rfl) (Wiring.step policy (Core.ShutdownResume.Step.resume opRead .operator opHistory rfl rfl rfl rfl)) rfl
  have second := success_flush_resume (Wiring.step policy second_success)
    (Wiring.step policy (Core.ShutdownResume.Step.acceptStop secondReturned rfl))
    (Wiring.step policy (Core.ShutdownResume.Step.flush secondRequested .operator secondHistory rfl rfl))
    (by rfl) (Wiring.step policy (Core.ShutdownResume.Step.resume secondRead .operator secondHistory rfl rfl rfl rfl)) rfl
  obtain ⟨i, a, b, l, m, x, target, origin, adds, live, stored, same, restored⟩ := first
  obtain ⟨i', a', b', l', m', x', target', origin', adds', live', stored', same', restored'⟩ := second
  exact ⟨⟨i, a, b, l, m, x, target, origin, adds, live, stored, restored⟩,
    ⟨i', a', b', l', m', x', target', origin', adds', live', stored', restored'⟩⟩

/-- 同じ event 列は親にも写る。 -/
theorem normal_parent : ∃ events, Run (Wiring.view initialState) events (Wiring.view secondResumed) :=
  ⟨_, Wiring.run policy normal_run⟩

/-- 保存済み未 ack report は再投入だけで ack されない。 -/
theorem watch_replay : C.Step policy running (.reportReplayed 11)
    { running with data := { running.data with replayed := some 11 } } ∧
    running.data.durable.pendingReport = some 11 :=
  ⟨Core.ShutdownResume.Step.replay running 11 rfl rfl, rfl⟩

/-- 実際に残った履歴から既存 AgentSession の理想 resume に接続する。 -/
theorem actual_runtime_example :
    External.history (External.Agent.resume (External.fromRecord opHistory)) = opHistory ∧
    C.Step policy opRead (.conversationResumed .operator opHistory) opResumed ∧
    Step (Wiring.view opRead) (.conversationResumed .operator opHistory) (Wiring.view opResumed) :=
  External.ideal_resume_step policy opRead .operator opHistory rfl rfl rfl rfl

/-- Thread の非空 durable 例と個別読取を結ぶ。 -/
theorem thread_storage_example :
    C.Step policy asResumed (.threadRead 1) threadRead ∧
    Step (Wiring.view asResumed) (.threadRead 1) (Wiring.view threadRead) := by
  let io := External.Storage.exampleIO OperatorAgent.ThreadDialogue.Durable
  let stored := OperatorAgent.Thread.Storage.Checks.archived.durable
  exact External.thread_read_step io (External.Storage.exampleLaws _) (fun d => d.entries.length)
    policy asResumed stored stored rfl rfl rfl

end OperatorAgent.ShutdownResume.Example
