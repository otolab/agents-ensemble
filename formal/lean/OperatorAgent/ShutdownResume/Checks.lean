import OperatorAgent.ShutdownResume.Example

/-! # 指定失敗・操作境界

有限例は全域探索や実物の実行 trace ではない。保存失敗と旧記録の有無、
停止後の未終結、片会話の復元失敗、明示切断と新規を別々に照らす。 -/
namespace OperatorAgent.ShutdownResume.Checks

open OperatorAgent.Harness
open OperatorAgent.ShutdownResume.Example
namespace C
export OperatorAgent.Core.ShutdownResume (State Step Run)
end C

/-- 受付済みでも未停止であり、三つの資源停止なしに完了を言えない。 -/
theorem accepted_not_stopped : requested.data.phase = .stopping ∧
    ¬ ∃ t, C.Step policy requested .activitiesStopped t := by
  refine ⟨rfl, ?_⟩
  rintro ⟨t, step⟩
  cases step with
  | stop _ op _ _ => cases op

/-- 失敗時に古い transcript が残る一例。失敗時は常に残るという意味ではない。 -/
def failedSave : C.State :=
  { requested with data := (requested.data.put .operator { requested.data.get .operator with saveResult := .failed }).modifyDurable (fun d => { d with transcripts := update d.transcripts 9 (some oldHistory) }) }

/-- 今回の失敗と、以前の有効な保存材料が同時に成立する。 -/
theorem failed_save_old_record :
    C.Step policy requested (.flushFailed .operator) failedSave ∧
    failedSave.data.operator.saveResult = .failed ∧
    failedSave.data.durable.transcripts 9 = some oldHistory := by
  exact ⟨Core.ShutdownResume.Step.flushFailure requested .operator (some oldHistory) 9 rfl
    ⟨opHistory, rfl, rfl⟩, rfl, rfl⟩

/-- 選択された record が欠損している次回の保存状態。 -/
def missing : C.State :=
  { restarted with data := restarted.data.modifyDurable (fun d => { d with records := update d.records 5 none }) }

/-- record がない場合は失敗を観測し、同じ ID を読めたとしない。 -/
theorem missing_record :
    C.Step policy missing (.selectFailed 5) missing ∧
    ¬ ∃ t key, C.Step policy missing (.recordRead .operator key) t := by
  refine ⟨Core.ShutdownResume.Step.selectFailure missing 5 rfl rfl, ?_⟩
  rintro ⟨t, key, step⟩
  cases step with
  | read _ _ _ stored =>
      have absent : missing.data.key .operator = none := rfl
      rw [absent] at stored
      cases stored

/-- operator は復元済み、assistant が失敗して通知作用を提供した状態。 -/
def assistantFailed : C.State :=
  (({ opResumed with data := opResumed.data.put .assistant { opResumed.data.get .assistant with live := none, notice := true } }).put .assistant { opResumed.get .assistant with stopped := true })

/-- 一方の失敗はその会話の停止と通知を示し、他方の復元を消さない。 -/
theorem one_conversation_fails :
    C.Step policy opResumed (.resumeFailed .assistant) assistantFailed ∧
    assistantFailed.data.assistant.notice = true ∧ assistantFailed.assistant.stopped = true ∧
    assistantFailed.data.operator.live = some opHistory :=
  ⟨Core.ShutdownResume.Step.resumeFailure opResumed .assistant rfl, rfl, rfl, rfl⟩

/-- 対象の未終結があると、その会話の新規発行は既存 Harness に禁止される。 -/
theorem active_blocks_issue {s : C.State} {r : Role} {old : Nat}
    (active : Queue.Active (s.get r) old) :
    ∀ {ref t}, ¬ C.Step policy s (.turnStarted r ref) t := by
  intro ref t step
  cases step with
  | send _ _ batch q before attempt running live sameBefore sameInput hs =>
      have guard := Queue.send_guard (ref := ref) (batch := batch) hs (by simp)
      exact guard.2.2 old active
  | sendFor _ op _ batch q before attempt running live sameBefore sameInput hs =>
      have guard := Queue.send_guard (ref := ref) (batch := batch) hs (by simp)
      exact guard.2.2 old active

/-- resume 失敗で停止した会話には新規発行できない。 -/
theorem stopped_blocks_issue {s : C.State} {r : Role} (stopped : (s.get r).stopped = true) :
    ∀ {ref t}, ¬ C.Step policy s (.turnStarted r ref) t := by
  intro ref t step
  cases step with
  | send _ _ batch q before attempt running live sameBefore sameInput hs =>
      have guard := Queue.send_guard (ref := ref) (batch := batch) hs (by simp)
      simp [stopped] at guard
  | sendFor _ op _ batch q before attempt running live sameBefore sameInput hs =>
      have guard := Queue.send_guard (ref := ref) (batch := batch) hs (by simp)
      simp [stopped] at guard

/-- 読取エラーで operator 会話を停止し、通知作用を残した状態。 -/
def readFailed : C.State :=
  (({ restarted with data := restarted.data.put .operator { restarted.data.get .operator with notice := true } }).put
    .operator { restarted.get .operator with stopped := true })

/-- 読取失敗は記録削除ではなく、その会話は新たな send を発行しない。 -/
theorem read_failure :
    C.Step policy restarted (.readFailed .operator) readFailed ∧
    Step (Wiring.view restarted) (.readFailed .operator) (Wiring.view readFailed) ∧
    readFailed.data.operator.notice = true ∧ readFailed.data.durable.records 5 = some 9 ∧
    (readFailed.get .operator).stopped = true ∧
    ∀ {ref t}, ¬ C.Step policy readFailed (.turnStarted .operator ref) t := by
  have child : C.Step policy restarted (.readFailed .operator) readFailed :=
    Core.ShutdownResume.Step.readFailure restarted .operator rfl
  exact ⟨child, Wiring.step policy child, rfl, rfl, rfl, stopped_blocks_issue rfl⟩

/-- 実発行後、未終結のまま保存せずに停止する指定経路。 -/
def pendingRequested : C.State := { start with data := { start.data with phase := .stopping } }
/-- 未終結時の operator 資源停止。 -/
def pendingClosedOperator : C.State := pendingRequested.close .operator
/-- 未終結時の assistant 資源停止。 -/
def pendingClosedAssistant : C.State := pendingClosedOperator.close .assistant
/-- 未終結時の watch 資源停止。 -/
def pendingClosedWatch : C.State := { pendingClosedAssistant with watchClosed := true }
/-- 会話側の閉鎖後、まだ局所 live がある間の成功返却。 -/
def closedReturned : C.State :=
  { (((pendingClosedOperator.put .operator firstQueue).setPending .operator none).setSuccess .operator (some (0, opHistory))) with
    data := pendingClosedOperator.data.reflectSuccess .operator 0 beforeHistory opHistory }

/-- 会話側の閉鎖と live の消去は別で、同じ send の成立済み返却は取り込める。 -/
theorem closed_does_not_erase_live :
    pendingClosedOperator.operatorClosed = true ∧ pendingClosedOperator.data.operator.live = some beforeHistory ∧
    C.Step policy pendingClosedOperator (.turnReturned .operator 0 .succeeded) closedReturned ∧
    closedReturned.data.operator.live = some opHistory := by
  refine ⟨rfl, rfl, ?_, rfl⟩
  apply Core.ShutdownResume.Step.returnedSuccess pendingClosedOperator .operator 0 firstQueue E.firstCall
    beforeHistory opHistory (attempt beforeHistory 42) first_queue_return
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

/-- 未終結を解かずに揮発状態を破棄した停止。 -/
def pendingStopped : C.State := { pendingClosedWatch with data := { pendingClosedWatch.data.forget with phase := .stopped } }
/-- 未終結の旧過去を論理的に保持した次回起動。 -/
def pendingRestarted : C.State :=
  { pendingStopped with data := { pendingStopped.data.forget with phase := .starting }, operatorClosed := false, assistantClosed := false, watchClosed := false }
/-- 未終結時に残った record の読取。 -/
def pendingRead : C.State := { pendingRestarted with data := pendingRestarted.data.put .operator { pendingRestarted.data.get .operator with loadedKey := some 9 } }
/-- 未終結時に残った古い transcript の復元。 -/
def pendingResumed : C.State := { pendingRead with data := pendingRead.data.put .operator { pendingRead.data.get .operator with live := some oldHistory } }
/-- 古い transcript の復元後の稼働。 -/
def pendingRunning : C.State := { pendingResumed with data := { pendingResumed.data with phase := .running } }

/-- 停止・復元のいずれも未終結を勝手に解かない。相関の実供給は示さない。 -/
theorem pending_stop_run : C.Run policy initialState
    [.turnStarted .operator 0, .stopAccepted, .silent, .silent, .silent,
     .activitiesStopped, .restart, .recordRead .operator 9,
     .conversationResumed .operator oldHistory, .running] pendingRunning := by
  apply Core.ShutdownResume.Run.cons first_issue
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.acceptStop start rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation pendingRequested .operator rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation pendingClosedOperator .assistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeWatch pendingClosedAssistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.stop pendingClosedWatch rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.restart pendingStopped rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.read pendingRestarted .operator 9 rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.resume pendingRead .operator oldHistory rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.run pendingResumed rfl)
  exact .nil _

/-- 旧 transcript の復元だけでは元 send の未終結が解けない。 -/
theorem pending_resume_no_issue :
    pendingRunning.data.operator.live = some oldHistory ∧
    Queue.Active (pendingRunning.get .operator) 0 ∧
    ∀ {ref t}, ¬ C.Step policy pendingRunning (.turnStarted .operator ref) t := by
  have active : Queue.Active (pendingRunning.get .operator) 0 := old_active
  exact ⟨rfl, active, active_blocks_issue active⟩

/-- 停止後は live も局所対応もなく、この slice の通常成功を受理できない。 -/
theorem offline_success_not_accepted :
    pendingStopped.data.operator.live = none ∧
    ∀ {t}, ¬ C.Step policy pendingStopped (.turnReturned .operator 0 .succeeded) t := by
  refine ⟨rfl, ?_⟩
  intro t step
  obtain ⟨before, after, attempt, call, origin, found, old, new, input, spec, success,
    marker, live, reflected, recorded⟩ := Core.ShutdownResume.success_live_inversion step
  change none = some before at live
  contradiction

/-- 同じ send の局所対応はあるが live が不在の状態。 -/
def missingLive : C.State :=
  { start with data := start.data.put .operator { start.data.operator with live := none } }

/-- 局所対応だけでも live 不在なら通常成功の反映は成立しない。 -/
theorem marker_without_live_not_accepted :
    missingLive.data.operator.activeSend = some 0 ∧ missingLive.data.operator.live = none ∧
    ∀ {t}, ¬ C.Step policy missingLive (.turnReturned .operator 0 .succeeded) t := by
  refine ⟨rfl, rfl, ?_⟩
  intro t step
  obtain ⟨before, after, attempt, call, origin, found, old, new, input, spec, success,
    marker, live, reflected, recorded⟩ := Core.ShutdownResume.success_live_inversion step
  change none = some before at live
  contradiction

/-- 局所 send の対応はあるが、発行時と異なる履歴を live に持つ状態。 -/
def differentLive : C.State :=
  { start with data := start.data.put .operator { start.data.operator with live := some oldHistory } }

/-- 対応だけあっても live が発行時履歴と違う成功は受理できない。 -/
theorem marker_with_different_live_not_accepted :
    differentLive.data.operator.activeSend = some 0 ∧ differentLive.data.operator.live = some oldHistory ∧
    ∀ {t}, ¬ C.Step policy differentLive (.turnReturned .operator 0 .succeeded) t := by
  refine ⟨rfl, rfl, ?_⟩
  intro t step
  obtain ⟨before, after, prompt, call, origin, found, old, new, input, spec, success,
    marker, live, reflected, recorded⟩ := Core.ShutdownResume.success_live_inversion step
  have expected : differentLive.pending .operator = some ⟨0, beforeHistory, attempt beforeHistory 42⟩ := rfl
  rw [expected] at origin
  cases origin
  change some oldHistory = some beforeHistory at live
  cases live

/-- reviewer の「通常成功しても元の message 列のまま」という反例は排除される。 -/
theorem successful_return_cannot_leave_history_unchanged {s t : C.State} {r ref before}
    (step : C.Step policy s (.turnReturned r ref .succeeded) t)
    (origin : ((Wiring.view s).turn r).origin = some (ref, before)) :
    ∃ after, t.success r = some (ref, after) ∧ before.messages.length < after.messages.length := by
  obtain ⟨old, after, initialOrigin, recorded, growth⟩ := success_grows (Wiring.step policy step)
  rw [origin] at initialOrigin
  cases initialOrigin
  have result : t.success r = some (ref, after) := by
    simpa [Wiring.view_get, Wiring.observe] using recorded
  exact ⟨after, result, growth⟩

/-- 旧 live の復元は旧 send の通常成功を受理する局所対応を復活させない。 -/
theorem stale_restore_not_accepted :
    pendingResumed.data.operator.live = some oldHistory ∧
    ∀ {t}, ¬ C.Step policy pendingResumed (.turnReturned .operator 0 .succeeded) t := by
  refine ⟨rfl, ?_⟩
  intro t step
  obtain ⟨before, after, attempt, call, origin, found, old, new, input, spec, success,
    marker, live, reflected, recorded⟩ := Core.ShutdownResume.success_live_inversion step
  change none = some 0 at marker
  contradiction

/-- 発行時対象と復元した旧 live の食い違いは同一性の比較だけでは埋まらない。 -/
theorem stale_target_is_not_origin :
    pendingResumed.data.operator.live = some oldHistory ∧
    pendingResumed.operatorPending = some ⟨0, beforeHistory, attempt beforeHistory 42⟩ ∧
    oldHistory.conversation = beforeHistory.conversation ∧ oldHistory.branch = beforeHistory.branch ∧
    oldHistory.messages ≠ beforeHistory.messages :=
  ⟨rfl, rfl, rfl, rfl, by decide⟩

/-- 発行時の同じ値を未終結中に保存した場合の停止・再開経路。 -/
def equalFlushed : C.State :=
  { pendingRequested with data := (pendingRequested.data.put .operator { pendingRequested.data.get .operator with saveResult := .succeeded }).modifyDurable (fun d => { d with transcripts := update d.transcripts 9 (some beforeHistory) }) }
/-- 同値を保存した後の operator 資源停止。 -/
def equalClosedOperator : C.State := equalFlushed.close .operator
/-- 同値を保存した後の assistant 資源停止。 -/
def equalClosedAssistant : C.State := equalClosedOperator.close .assistant
/-- 同値を保存した後の watch 資源停止。 -/
def equalClosedWatch : C.State := { equalClosedAssistant with watchClosed := true }
/-- 同値を保存した後の揮発状態の停止。 -/
def equalStopped : C.State := { equalClosedWatch with data := { equalClosedWatch.data.forget with phase := .stopped } }
/-- 同値が残る次回 process の起動。 -/
def equalRestarted : C.State :=
  { equalStopped with data := { equalStopped.data.forget with phase := .starting }, operatorClosed := false, assistantClosed := false, watchClosed := false }
/-- 同値が残る record の読取。 -/
def equalRead : C.State := { equalRestarted with data := equalRestarted.data.put .operator { equalRestarted.data.get .operator with loadedKey := some 9 } }
/-- 同値を持つ別 process の live の復元。 -/
def equalResumed : C.State := { equalRead with data := equalRead.data.put .operator { equalRead.data.get .operator with live := some beforeHistory } }

/-- 保存・停止・再起動を経て、同じ値を持つ別 process の live を復元できる。 -/
theorem equal_history_restart : C.Run policy initialState
    [.turnStarted .operator 0, .stopAccepted, .flushSucceeded .operator beforeHistory,
     .silent, .silent, .silent, .activitiesStopped, .restart, .recordRead .operator 9,
     .conversationResumed .operator beforeHistory] equalResumed := by
  apply Core.ShutdownResume.Run.cons first_issue
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.acceptStop start rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.flush pendingRequested .operator beforeHistory rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation equalFlushed .operator rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation equalClosedOperator .assistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeWatch equalClosedAssistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.stop equalClosedWatch rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.restart equalStopped rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.read equalRestarted .operator 9 rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.resume equalRead .operator beforeHistory rfl rfl rfl rfl)
  exact .nil _

/-- 同値の新 live でも旧 send の通常成功は受理されず、未終結の新規発行も禁止される。 -/
theorem equal_history_not_correlation :
    equalResumed.data.operator.live = some beforeHistory ∧ equalResumed.data.operator.activeSend = none ∧
    Queue.Active (equalResumed.get .operator) 0 ∧
    (∀ {t}, ¬ C.Step policy equalResumed (.turnReturned .operator 0 .succeeded) t) ∧
    (∀ {ref t}, ¬ C.Step policy equalResumed (.turnStarted .operator ref) t) := by
  have active : Queue.Active (equalResumed.get .operator) 0 := old_active
  refine ⟨rfl, rfl, active, ?_, active_blocks_issue active⟩
  intro t step
  obtain ⟨before, after, attempt, call, origin, found, old, new, input, spec, success,
    marker, live, reflected, recorded⟩ := Core.ShutdownResume.success_live_inversion step
  change none = some 0 at marker
  contradiction

/-- 同値復元後の旧 send は独立親の通常成功としても受理できない。 -/
theorem equal_history_parent_no_success :
    ∀ {t : View}, ¬ Step (Wiring.view equalResumed) (.turnReturned .operator 0 .succeeded) t := by
  intro t step
  obtain ⟨before, after, origin, recorded, marker, live, reflected⟩ := success_live step
  change none = some 0 at marker
  contradiction

/-- 明示切断の状態。record だけ消し transcript は残す。 -/
def exited : C.State :=
  { start with data := ({ start.data with phase := .stopping }).modifyDurable (fun d => { d with records := update d.records 5 none }) }

/-- `/exit` は選択中 record を消し、transcript は消さない。 -/
theorem exit_record_only :
    C.Step policy start .exitConversation exited ∧
    exited.data.durable.records 5 = none ∧
    exited.data.durable.transcripts 9 = some oldHistory :=
  ⟨Core.ShutdownResume.Step.exit start rfl, rfl, rfl⟩

/-- 人が明示的に始める別会話。 -/
def newHistory : History := ⟨12, 0, [], []⟩
/-- 新規 record と会話の開始状態。 -/
def newlyStarted : C.State :=
  { (({ restarted with data := (({ restarted.data with selected := 6 }).put .operator { live := some newHistory }).modifyDurable (fun d => { d with records := update d.records 6 (some 12) }) }).put .operator (Queue.initial .unknown)) with operatorIdentity := 12, operatorPending := none, operatorSuccess := none }

/-- `--new` は旧 record・旧 transcript を残し、新規 record を加える。 -/
theorem new_keeps_old :
    C.Step policy restarted (.newConversation 6 12 newHistory) newlyStarted ∧
    newlyStarted.data.durable.records 5 = some 9 ∧
    newlyStarted.data.durable.transcripts 9 = some opHistory ∧
    newlyStarted.data.durable.records 6 = some 12 :=
  ⟨Core.ShutdownResume.Step.new restarted 6 12 newHistory rfl rfl
    (by intro old; simp [restarted, stopped, closedWatch, closedAssistant, closedOperator, flushed,
      requested, returned, start, initialState, Core.ShutdownResume.State.setSuccess,
      Core.ShutdownResume.State.setPending, Core.ShutdownResume.State.put, Core.ShutdownResume.State.close,
      Data.reflectSuccess, Data.startSend, Data.get, Data.forget, Data.put, Data.modifyDurable, durable, update]) (by decide) (by decide) rfl rfl, rfl, rfl, rfl⟩

/-- 選択 record は成功時に同じ選択として観測できる。 -/
theorem selected_existing :
    C.Step policy restarted (.selectConversation 5) restarted ∧
    Step (Wiring.view restarted) (.selectConversation 5) (Wiring.view restarted) := by
  have child : C.Step policy restarted (.selectConversation 5) restarted :=
    Core.ShutdownResume.Step.select restarted 5 9 rfl rfl rfl
  exact ⟨child, Wiring.step policy child⟩

/-- 同じ live を両 role に割り当てる reviewer の alias 反例は整合条件を満たさない。 -/
theorem aligned_excludes_alias {s : C.State}
    (aligned : s.data.Aligned s.operatorIdentity s.assistantIdentity)
    {history : History} (op : s.data.operator.live = some history)
    (asst : s.data.assistant.live = some history) : False := by
  have left := aligned.2.2.2.2.2.1 history op
  have right := aligned.2.2.2.2.2.2 history asst
  exact aligned.1 (left.symm.trans right)

/-- 二会話の区別は初期状態から任意の子の有限経路で保たれる。 -/
theorem reachable_distinct {s t : C.State} {events}
    (initial : Core.ShutdownResume.Initial policy s) (run : C.Run policy s events t) :
    t.operatorIdentity ≠ t.assistantIdentity :=
  (Core.ShutdownResume.aligned_run policy initial run).1

/-- 一巡目の成功と復元、新規切替はいずれも他方の会話・保存内容を変更しない。 -/
theorem other_conversation_unchanged :
    returned.data.assistant = start.data.assistant ∧ returned.assistant = start.assistant ∧
    opResumed.data.assistant = opRead.data.assistant ∧ opResumed.assistant = opRead.assistant ∧
    newlyStarted.data.assistant = restarted.data.assistant ∧ newlyStarted.assistant = restarted.assistant ∧
    newlyStarted.assistantIdentity = restarted.assistantIdentity ∧
    newlyStarted.data.durable.transcripts 10 = restarted.data.durable.transcripts 10 :=
  ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩

/-- failed の会話は未終結がなくても新規発行できない。 -/
theorem failed_blocks_issue {s : C.State} {r : Role} (failed : (s.get r).previous = .failed) :
    ∀ {ref t}, ¬ C.Step policy s (.turnStarted r ref) t := by
  intro ref t step
  cases step with
  | send _ _ batch q before attempt running live sameBefore sameInput hs =>
      have guard := Queue.send_guard (ref := ref) (batch := batch) hs (by simp)
      exact guard.1 failed
  | sendFor _ op _ batch q before attempt running live sameBefore sameInput hs =>
      have guard := Queue.send_guard (ref := ref) (batch := batch) hs (by simp)
      exact guard.1 failed

/-- 実発行した send が unknown 返却された Queue。 -/
def actualUnknownQueue : Queue.State := Queue.finish E.sent 0 E.firstCall (.returned .unknown) .failed
/-- 実発行した send の unknown 返却を取り込んだ状態。 -/
def actualUnknownReturned : C.State :=
  { ((start.put .operator actualUnknownQueue).setPending .operator none) with data := start.data.finishSend .operator 0 }
/-- unknown の後に受け付けた停止。 -/
def actualUnknownRequested : C.State := { actualUnknownReturned with data := { actualUnknownReturned.data with phase := .stopping } }
/-- unknown 後の operator 資源停止。 -/
def actualUnknownClosedOperator : C.State := actualUnknownRequested.close .operator
/-- unknown 後の assistant 資源停止。 -/
def actualUnknownClosedAssistant : C.State := actualUnknownClosedOperator.close .assistant
/-- unknown 後の watch 資源停止。 -/
def actualUnknownClosedWatch : C.State := { actualUnknownClosedAssistant with watchClosed := true }
/-- unknown を理由に停止を待たず、揮発状態を消した停止。 -/
def actualUnknownStopped : C.State := { actualUnknownClosedWatch with data := { actualUnknownClosedWatch.data.forget with phase := .stopped } }

/-- 実発行から対象の unknown 返却を経て資源を停止できる。 -/
theorem actual_unknown_stop :
    C.Run policy initialState [.turnStarted .operator 0, .turnReturned .operator 0 .unknown,
      .stopAccepted, .silent, .silent, .silent, .activitiesStopped] actualUnknownStopped ∧
    actualUnknownStopped.operator.previous = .failed := by
  have returned : C.Step policy start (.turnReturned .operator 0 .unknown) actualUnknownReturned := by
    apply Core.ShutdownResume.Step.returned start .operator 0 .unknown actualUnknownQueue (by decide)
    apply Queue.Step.unknown E.sent 0 E.firstCall
    · simp [E.sent, Queue.Example.sent, Queue.updateCall, Queue.put]
    · rfl
  refine ⟨?_, rfl⟩
  apply Core.ShutdownResume.Run.cons first_issue
  apply Core.ShutdownResume.Run.cons returned
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.acceptStop actualUnknownReturned rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation actualUnknownRequested .operator rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation actualUnknownClosedOperator .assistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeWatch actualUnknownClosedAssistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.stop actualUnknownClosedWatch rfl rfl rfl rfl)
  exact .nil _

/-- unknown 返却後の論理過去を観測する。 -/
def unknown (s : C.State) : C.State := { s with operator := Queue.Example.failed }
/-- unknown 後の次回会話復元。 -/
def unknownRunning : C.State :=
  { unknown opResumed with data := { opResumed.data with phase := .running } }

/-- unknown を受けた後も資源停止・記録読取・会話復元を禁止しない。 -/
theorem unknown_stop_run : C.Run policy (unknown returned)
    [.stopAccepted, .flushSucceeded .operator opHistory, .silent, .silent, .silent,
     .activitiesStopped, .restart, .recordRead .operator 9,
     .conversationResumed .operator opHistory, .running] unknownRunning := by
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.acceptStop (unknown returned) rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.flush (unknown requested) .operator opHistory rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation (unknown flushed) .operator rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation (unknown closedOperator) .assistant rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeWatch (unknown closedAssistant) rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.stop (unknown closedWatch) rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.restart (unknown stopped) rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.read (unknown restarted) .operator 9 rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.resume (unknown opRead) .operator opHistory rfl rfl rfl rfl)
  apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.run (unknown opResumed) rfl)
  exact Core.ShutdownResume.Run.nil _

/-- unknown 後の会話復元は failed を解消せず、次の発行を許可しない。 -/
theorem unknown_resume_no_issue :
    unknownRunning.data.operator.live = some opHistory ∧
    (unknownRunning.get .operator).previous = .failed ∧
    ∀ {ref t}, ¬ C.Step policy unknownRunning (.turnStarted .operator ref) t := by
  exact ⟨rfl, rfl, failed_blocks_issue rfl⟩

/-- 明示切断後、順に会話・watch の資源を止めた状態。 -/
def exitClosedOperator : C.State := exited.close .operator
/-- assistant 側も止めた状態。 -/
def exitClosedAssistant : C.State := exitClosedOperator.close .assistant
/-- watch も止めた状態。 -/
def exitClosedWatch : C.State := { exitClosedAssistant with watchClosed := true }
/-- 切断後の停止。 -/
def exitStopped : C.State := { exitClosedWatch with data := { exitClosedWatch.data.forget with phase := .stopped } }
/-- 切断後の次回起動。 -/
def exitRestarted : C.State :=
  { exitStopped with data := { exitStopped.data.forget with phase := .starting }, operatorClosed := false, assistantClosed := false, watchClosed := false }

/-- 実際の切断・資源停止・次回起動の後、削除した ID の選択は失敗する。 -/
theorem exit_then_resume_missing :
    C.Run policy start [.exitConversation, .silent, .silent, .silent, .activitiesStopped,
      .restart, .selectFailed 5] exitRestarted ∧
    exitRestarted.data.durable.records 5 = none ∧
    exitRestarted.data.durable.transcripts 9 = some oldHistory ∧
    ¬ ∃ t key, C.Step policy exitRestarted (.recordRead .operator key) t := by
  have run : C.Run policy start [.exitConversation, .silent, .silent, .silent, .activitiesStopped,
      .restart, .selectFailed 5] exitRestarted := by
    apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.exit start rfl)
    apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation exited .operator rfl)
    apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeConversation exitClosedOperator .assistant rfl)
    apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.closeWatch exitClosedAssistant rfl)
    apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.stop exitClosedWatch rfl rfl rfl rfl)
    apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.restart exitStopped rfl)
    apply Core.ShutdownResume.Run.cons (Core.ShutdownResume.Step.selectFailure exitRestarted 5 rfl rfl)
    exact Core.ShutdownResume.Run.nil _
  refine ⟨run, rfl, rfl, ?_⟩
  rintro ⟨t, key, step⟩
  cases step with
  | read _ _ _ stored =>
      have absent : exitRestarted.data.key .operator = none := rfl
      rw [absent] at stored
      cases stored

namespace PriorEvidence

open External.Runtime.AgentSession

/-- 同じ session・branch に確定 message が一件ある状態。 -/
def before : State :=
  { selection := ⟨1, 2⟩, messages := [7], summaries := [], phase := .idle, context := [] }

/-- 次の send を開始したが、まだ入力の保存前の状態。 -/
def pending : State := { before with phase := .awaitingInput 42 }

/--
既存 runtime の二状態は異なる進行中 phase を持っていても、確定履歴と resume 後が
同じであり、保存 IO の既存 Laws も同時に成立する。正常停止の子・配線を通った
二経路が同条件で発行可能だとは示さない。
-/
theorem idle_is_not_settlement :
    External.Storage.Laws (External.Storage.exampleIO (List Nat)) ∧
    step before (.send 42) = some pending ∧
    before.selection = pending.selection ∧ before.messages = pending.messages ∧
    before.summaries = pending.summaries ∧ before.phase ≠ pending.phase ∧
    resume before = resume pending := by
  exact ⟨External.Storage.exampleLaws _, rfl, rfl, rfl, rfl, by decide, rfl⟩

end PriorEvidence

end OperatorAgent.ShutdownResume.Checks
