import OperatorAgent.ShutdownResume.Interface
import OperatorAgent.Core.ShutdownResume

/-! # 停止・再開 slice の配線と詳細化

既存 Queue の対象受付・send・返却と、所有資源／会話記録の子の組を独立した
利用側外形へ写す。論理的な Queue 状態は実際に残った材料ではない。
親の外形は子を参照せず、ここで射影と一段対応を示す。 -/
namespace OperatorAgent.ShutdownResume.Wiring

open OperatorAgent.Harness
open OperatorAgent.Core
namespace Q
export OperatorAgent.Harness.Queue (State Policy Step Active send_guard send_active active_finish)
end Q
namespace C
export OperatorAgent.Core.ShutdownResume (State Initial Step Run)
namespace State
export OperatorAgent.Core.ShutdownResume.State (get put setPending setSuccess)
end State
end C

/-- 既存 Harness の論理観測から、この slice の観測を得る。 -/
def observe (identity : Nat) (payload : Queue.Batch → Nat) (q : Q.State)
    (pending : Option Core.ShutdownResume.Pending) (success : Option (Nat × History)) : TurnObservation :=
  ⟨identity, q.previous, Q.Active q, q.stopped,
    (fun ref => (q.calls ref).map (fun call => payload call.batch)),
    pending.map (fun value => (value.ref, value.before)), success⟩

/-- 子のデータと各会話の論理観測を独立した親の view へ写す。 -/
def view (s : C.State) : View :=
  ⟨s.data, observe s.operatorIdentity (s.promptInput .operator) s.operator s.operatorPending s.operatorSuccess,
    observe s.assistantIdentity (s.promptInput .assistant) s.assistant s.assistantPending s.assistantSuccess⟩

/-- 子の初期状態は親の開始観測に写る。 -/
theorem initial (p : Role → Q.Policy) {s : C.State} (h : C.Initial p s) : Initial (view s) :=
  ⟨h.1, h.2.2.2.1, by simp [view, observe, h.2.2.2.2.1],
    by simp [view, observe, h.2.2.2.2.2.1], h.2.2.2.2.2.2.1, h.2.2.2.2.2.2.2⟩

/-- data の更新は Queue とその論理観測を直接変えない。 -/
@[simp] theorem view_data_turn (s : C.State) (d : Data) (r : Role) :
    (view { s with data := d }).turn r = (view s).turn r := by
  cases r <;> rfl

/-- 対象会話の観測は、その子の論理状態の射影である。 -/
theorem view_get (s : C.State) (r : Role) :
    (view s).turn r = observe (s.identity r) (s.promptInput r) (s.get r) (s.pending r) (s.success r) := by
  cases r <;> rfl

/-- 子に設定した会話の状態は、同じ会話から取り出せる。 -/
theorem get_put_same (s : C.State) (r : Role) (q : Q.State) : (s.put r q).get r = q := by
  cases r <;> rfl

/-- 一会話の更新はその会話の観測に写る。 -/
theorem view_put_same (s : C.State) (r : Role) (q : Q.State) :
    (view (s.put r q)).turn r = observe (s.identity r) (s.promptInput r) q (s.pending r) (s.success r) := by
  cases r <;> rfl

/-- 一会話の更新は他方の観測を変えない。 -/
theorem view_put_other (s : C.State) (r other : Role) (q : Q.State) (ne : other ≠ r) :
    (view (s.put r q)).turn other = (view s).turn other := by
  cases r <;> cases other <;> simp_all [Core.ShutdownResume.State.put, view, View.turn]

/-- Queue とその単一相関を同じ role に設定した観測。 -/
theorem view_update_same (s : C.State) (r : Role) (q : Q.State)
    (pending : Option Core.ShutdownResume.Pending) :
    (view ((s.put r q).setPending r pending)).turn r =
      observe (s.identity r) (s.promptInput r) q pending (s.success r) := by
  cases r <;> rfl

/-- 一会話の Queue と相関の更新は他方を変えない。 -/
theorem view_update_other (s : C.State) (r other : Role) (q : Q.State)
    (pending : Option Core.ShutdownResume.Pending) (ne : other ≠ r) :
    (view ((s.put r q).setPending r pending)).turn other = (view s).turn other := by
  cases r <;> cases other <;> simp_all [Core.ShutdownResume.State.put, Core.ShutdownResume.State.setPending, view, View.turn]

/-- send の出力は前回状態と停止状態を変更しない。 -/
theorem send_frame {p s input effects t ref batch}
    (step : Q.Step p s input effects t) (output : Queue.Effect.send ref batch ∈ effects) :
    t.previous = s.previous ∧ t.stopped = s.stopped := by
  cases step <;> simp_all [Queue.updateCall]

/-- send は選んだ Batch の prompt 内容を同じ対象に結び、他対象を変えない。 -/
theorem send_input_facts {p s input effects t ref batch}
    (step : Q.Step p s input effects t) (output : Queue.Effect.send ref batch ∈ effects)
    (payload : Queue.Batch → Nat) :
    (s.calls ref).map (fun c => payload c.batch) = none ∧
    (t.calls ref).map (fun c => payload c.batch) = some (payload batch) ∧
    ∀ old, old ≠ ref → (t.calls old).map (fun c => payload c.batch) =
      (s.calls old).map (fun c => payload c.batch) := by
  cases step <;> simp_all [Queue.updateCall, Queue.put, Queue.CanSend]

/-- 直接返却は Batch との対応を変更しない。 -/
theorem return_input_facts {p s t ref result}
    (step : Q.Step p s (.returned ref result) [] t) (payload : Queue.Batch → Nat) :
    (fun old => (t.calls old).map (fun c => payload c.batch)) =
      (fun old => (s.calls old).map (fun c => payload c.batch)) := by
  cases step with
  | unknown ref call found unsettled =>
      funext old
      by_cases same : old = ref <;> simp [Queue.finish, Queue.updateCall, Queue.put, same, found]
  | returned ref call result previous found unsettled known update =>
      funext old
      by_cases same : old = ref <;> simp [Queue.finish, Queue.updateCall, Queue.put, same, found]

/-- 直接返却の対象と、それ以外の未終結・unknown の反映。 -/
theorem return_facts {p s t ref result} (step : Q.Step p s (.returned ref result) [] t) :
    Q.Active s ref ∧ ¬ Q.Active t ref ∧
    (∀ old, old ≠ ref → (Q.Active t old ↔ Q.Active s old)) ∧
    (result = .unknown → t.previous = .failed) ∧ t.stopped = s.stopped := by
  cases step with
  | unknown ref call found unsettled =>
      refine ⟨⟨call, found, unsettled⟩, ?_, ?_, ?_, rfl⟩
      · simp [Q.active_finish]
      · intro old ne; simp [Q.active_finish, ne]
      · intro _; rfl
  | returned ref call result previous found unsettled known update =>
      refine ⟨⟨call, found, unsettled⟩, ?_, ?_, ?_, rfl⟩
      · simp [Q.active_finish]
      · intro old ne; simp [Q.active_finish, ne]
      · intro h; exact False.elim (known h)

/--
各子の一段は、同じ可視 event を持つ親の一段へ写る。silent は所有資源の
内部停止であり、受付・返却・失敗・通知・選択を silent として扱わない。
任意の到達性や新しい外部仮定ではなく、この子 relation の全一段に適用する。
-/
theorem step (p : Role → Q.Policy) {s t : C.State} {event : Event}
    (h : C.Step p s event t) : Step (view s) event (view t) := by
  cases h with
  | accept r request q running live hs =>
      cases hs
      cases r <;> exact Step.accept _ _ _ running live
  | send r ref batch q before attempt running live old input hs =>
      have guard := Q.send_guard (ref := ref) (batch := batch) hs (by simp)
      have active := Q.send_active (ref := ref) (batch := batch) hs (by simp)
      have frame := send_frame (ref := ref) (batch := batch) hs (by simp)
      have inputs := send_input_facts (ref := ref) (batch := batch) hs (by simp) (s.promptInput r)
      apply Step.issue (view s) (view { ((s.put r q).setPending r (some ⟨ref, before, attempt⟩)) with data := s.data.startSend r ref }) r ref before running live
      · simpa [view_get, observe] using guard.2.1
      · simpa [view_get, observe] using guard.1
      · simpa [view_get, observe] using guard.2.2
      · cases r <;> rfl
      · intro other ne; exact view_update_other s r other q _ ne
      · cases r <;> rfl
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using frame.1
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using frame.2
      · simpa [view_get, observe] using inputs.1
      · exact ⟨s.promptInput r batch, by simpa [view_update_same, observe] using inputs.2.1⟩
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using inputs.2.2
      · simp [view_update_same, observe]
      · cases r <;> rfl
      · simpa [view_update_same, observe] using active
  | sendFor r op ref batch q before attempt running live old input hs =>
      have guard := Q.send_guard (ref := ref) (batch := batch) hs (by simp)
      have active := Q.send_active (ref := ref) (batch := batch) hs (by simp)
      have frame := send_frame (ref := ref) (batch := batch) hs (by simp)
      have inputs := send_input_facts (ref := ref) (batch := batch) hs (by simp) (s.promptInput r)
      apply Step.issue (view s) (view { ((s.put r q).setPending r (some ⟨ref, before, attempt⟩)) with data := s.data.startSend r ref }) r ref before running live
      · simpa [view_get, observe] using guard.2.1
      · simpa [view_get, observe] using guard.1
      · simpa [view_get, observe] using guard.2.2
      · cases r <;> rfl
      · intro other ne; exact view_update_other s r other q _ ne
      · cases r <;> rfl
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using frame.1
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using frame.2
      · simpa [view_get, observe] using inputs.1
      · exact ⟨s.promptInput r batch, by simpa [view_update_same, observe] using inputs.2.1⟩
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using inputs.2.2
      · simp [view_update_same, observe]
      · cases r <;> rfl
      · simpa [view_update_same, observe] using active
  | returned r ref result q notSuccess hs =>
      have facts := return_facts hs
      have inputs := return_input_facts hs (s.promptInput r)
      apply Step.returned (view s) (view { ((s.put r q).setPending r none) with data := s.data.finishSend r ref }) r ref result
      · simpa [view_get, observe] using facts.1
      · simpa [view_update_same, observe] using facts.2.1
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using facts.2.2.1
      · simpa [view_update_same, observe] using facts.2.2.2.1
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using facts.2.2.2.2
      · exact notSuccess
      · cases r <;> rfl
      · intro other ne; exact view_update_other s r other q _ ne
      · cases r <;> rfl
      · cases r <;> simpa [view, View.turn, observe, C.State.setPending, C.State.put, C.State.get] using inputs
      · simp [view_update_same, observe]
      · cases r <;> rfl
  | returnedSuccess r ref q call before after attempt hs found origin input old new conversation branch spec success activeLive currentLive =>
      have facts := return_facts hs
      have inputs := return_input_facts hs (s.promptInput r)
      obtain ⟨resolved, response, provided⟩ := success
      obtain ⟨leading, middle, suffix, adds⟩ := spec.successAdds response resolved provided
      apply Step.returnedSuccess (view s) (view { (((s.put r q).setPending r none).setSuccess r (some (ref, after))) with data := s.data.reflectSuccess r ref before after })
        r ref attempt.input response before after leading middle suffix
      · simp [view_get, observe, origin]
      · simpa [view_get, observe, found] using input.symm
      · exact conversation
      · exact branch
      · simpa [old, new] using adds
      · simpa [view_get, observe] using facts.1
      · cases r <;> simpa [view, View.turn, observe, Core.ShutdownResume.State.setSuccess, Core.ShutdownResume.State.setPending, Core.ShutdownResume.State.put] using facts.2.1
      · cases r <;> simpa [view, View.turn, observe, Core.ShutdownResume.State.setSuccess, Core.ShutdownResume.State.setPending, Core.ShutdownResume.State.put, Core.ShutdownResume.State.get] using facts.2.2.1
      · cases r <;> simpa [view, View.turn, observe, Core.ShutdownResume.State.setSuccess, Core.ShutdownResume.State.setPending, Core.ShutdownResume.State.put, Core.ShutdownResume.State.get] using facts.2.2.2.2
      · cases r <;> rfl
      · intro other ne; cases r <;> cases other <;> simp_all [view, View.turn, Core.ShutdownResume.State.setSuccess, Core.ShutdownResume.State.setPending, Core.ShutdownResume.State.put]
      · cases r <;> rfl
      · cases r <;> simpa [view, View.turn, observe, Core.ShutdownResume.State.setSuccess, Core.ShutdownResume.State.setPending, Core.ShutdownResume.State.put, Core.ShutdownResume.State.get] using inputs
      · cases r <;> rfl
      · cases r <;> rfl
      · exact activeLive
      · exact currentLive
  | acceptStop h => exact Step.acceptStop _ h
  | flush r v h live => exact Step.flush _ r v h live
  | flushFailure r remaining key h target => exact Step.flushFailure _ r remaining key h target
  | closeConversation r h => cases r <;> exact Step.silent _
  | closeWatch h => exact Step.silent _
  | stop h op asst watch => exact Step.stop _ h
  | restart h => exact Step.restart _ h
  | read r key h stored => exact Step.read _ r key h stored
  | readFailure r h => cases r <;> exact Step.readFailure _ _ h
  | resume r v h key stored notStopped =>
      exact Step.resume _ r v h key stored (by simpa [view_get, observe] using notStopped)
  | resumeFailure r h => cases r <;> exact Step.resumeFailure _ _ h
  | run h => exact Step.run _ h
  | threadRead value h stored => exact Step.threadRead _ value h stored
  | replay report h pending => exact Step.replay _ report h pending
  | select id key h selected record => exact Step.select _ id key h selected record
  | selectFailure id h missing => exact Step.selectFailure _ id h missing
  | exit h => exact Step.exit _ h
  | new id key v h fresh freshKey freshAssistant separate freshTranscript same =>
      have empty : observe key (s.promptInput .operator) (Queue.initial .unknown) none none = freshTurn key := by
        simp [observe, Queue.initial, freshTurn]
        funext ref
        apply propext
        simp [Queue.Active]
      simpa [view, View.putTurn, Core.ShutdownResume.State.put, empty] using
        (Step.new (view s) id key v h fresh freshKey freshAssistant separate freshTranscript same)

/-- 有限経路では、可視 event の列を変更せず親へ写す。 -/
theorem run (p : Role → Q.Policy) {s t : C.State} {events}
    (h : Core.ShutdownResume.Run p s events t) : Run (view s) events (view t) := by
  induction h with
  | nil _ => exact .nil _
  | cons first _ ih => exact .cons (step p first) ih

/-- 受理成功の後、対象 live を変えない任意有限経路を経た成功 flush はその履歴を保存する。 -/
theorem path_success_flush {p s t u v r ref h events}
    (success : C.Step p s (.turnReturned r ref .succeeded) t)
    (run : C.Run p t events u)
    (allowed : ∀ e ∈ events, Core.ShutdownResume.keepsLiveOrigin e r)
    (flush : C.Step p u (.flushSucceeded r h) v) :
    ∃ input response before leading middle suffix,
      ((view s).turn r).inputs ref = some input ∧ ((view s).turn r).origin = some (ref, before) ∧
      h.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix ∧
      (t.data.get r).live = some h ∧ v.data.durable.transcripts h.conversation = some h := by
  obtain ⟨input, response, before, after, leading, middle, suffix, target, origin, recorded,
    adds, marker, live, reflected⟩ := success_live_inversion (step p success)
  change (t.data.get r).live = some after at reflected
  have stable := (Core.ShutdownResume.live_marker_run run allowed).2
  cases flush
  have same : after = h := by
    cases r <;> simp_all [Data.get]
  subst h
  refine ⟨input, response, before, leading, middle, suffix, target, origin, adds, reflected, ?_⟩
  cases r <;> simp [Data.modifyDurable, Data.put, Data.get, update]

/-- 対象 live を保つ経路後の成功保存から、実記録を保持した同会話の復元までつなぐ。 -/
theorem path_success_flush_resume {p s t u v read resumed r ref h restored events}
    (success : C.Step p s (.turnReturned r ref .succeeded) t)
    (run : C.Run p t events u)
    (allowed : ∀ e ∈ events, Core.ShutdownResume.keepsLiveOrigin e r)
    (flush : C.Step p u (.flushSucceeded r h) v)
    (retained : read.data.durable.transcripts h.conversation = v.data.durable.transcripts h.conversation)
    (resume : C.Step p read (.conversationResumed r restored) resumed)
    (sameKey : restored.conversation = h.conversation) :
    ∃ input response before leading middle suffix,
      ((view s).turn r).inputs ref = some input ∧ ((view s).turn r).origin = some (ref, before) ∧
      h.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix ∧
      (t.data.get r).live = some h ∧ v.data.durable.transcripts h.conversation = some h ∧
      restored = h ∧ (resumed.data.get r).live = some h := by
  obtain ⟨input, response, before, leading, middle, suffix, target, origin, adds, live, stored⟩ :=
    path_success_flush success run allowed flush
  have retainedStored : read.data.durable.transcripts h.conversation = some h := retained.trans stored
  obtain ⟨same, resumedLive⟩ := saved_resume (step p resume) sameKey retainedStored
  exact ⟨input, response, before, leading, middle, suffix, target, origin, adds, live, stored, same, resumedLive⟩

end OperatorAgent.ShutdownResume.Wiring
