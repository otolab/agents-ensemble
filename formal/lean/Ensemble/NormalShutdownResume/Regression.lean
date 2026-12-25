import Ensemble.NormalShutdownResume.TwoRounds
import Ensemble.NormalShutdownResume.Workers

/-! # 未終結・停止越しの有限回帰 -/
namespace Ensemble.NormalShutdownResume.Regression
open TwoRounds

/-- 返却観測のない send を停止し、同じ値の履歴を保存し再開する。 -/
def u1 := requested a1
/-- 未終結の発行時履歴を保存した状態。 -/
def u2 := flush u1 h0
/-- 未終結のまま資源を停止した状態。 -/
def u3 := close u2
/-- 未終結のまま全所有資源の停止を完了した状態。 -/
def u4 := complete u3
/-- 未終結のまま次 process を起動した状態。 -/
def u5 := restart u4
/-- 旧履歴を実記録から読んだ状態。 -/
def u6 := read u5 h0
/-- 同値履歴を復元した状態。 -/
def u7 := resume u6 h0
/-- 返却を観測せずに停止要求を受け付ける。 -/

theorem request : CStep a1 .stopAccepted u1 := by
  apply Ensemble.Core.NormalShutdownResume.Step.acceptStop <;> rfl
/-- 未終結のまま旧履歴を保存できる。 -/

theorem save_old : CStep u1 (.flushSucceeded .conductor h0) u2 := by
  apply Ensemble.Core.NormalShutdownResume.Step.flushSuccess u1 .conductor h0
    _ ⟨update u1.records.transcripts h0.session (some h0)⟩
  · rfl
  · exact .flushSucceeded _
  · exact .writeOk _ _ _
/-- 未終結のまま資源を停止できる。 -/

theorem close_old : CStep u2 (.resourceStopped .conductor) u3 := by
  apply Ensemble.Core.NormalShutdownResume.Step.stopResource
  exact .stop _ _ rfl
/-- 未終結のまま全所有資源の停止を完了できる。 -/

theorem complete_old : CStep u3 .activitiesStopped u4 := by
  apply Ensemble.Core.NormalShutdownResume.Step.complete
  · rfl
  · intro r
    simp [u3, u2, u1, a1, close, flush, requested, issue, start, update]
    split <;> simp_all
/-- 未終結のまま次 process を開始できる。 -/

theorem restart_old : CStep u4 .restart u5 := by
  apply Ensemble.Core.NormalShutdownResume.Step.restart <;> rfl
/-- 旧履歴を実記録から読める。 -/

theorem read_old : CStep u5 (.recordRead .conductor key) u6 := by
  apply Ensemble.Core.NormalShutdownResume.Step.readRecord u5 .conductor h0 _ ⟨u5.records.transcripts⟩
  · exact .read _ _ rfl rfl
  · exact .read _ _
/-- 旧履歴と同じ値を復元できる。 -/

theorem resume_old : CStep u6 (.conversationResumed .conductor h0) u7 := by
  apply Ensemble.Core.NormalShutdownResume.Step.resume
  exact .resume _ _ rfl rfl rfl
/-- 未終結のまま停止から同値履歴の復元へ到達する。 -/

theorem unresolved_path : CRun a1 [.stopAccepted, .flushSucceeded .conductor h0,
    .resourceStopped .conductor, .activitiesStopped, .restart, .recordRead .conductor key,
    .conversationResumed .conductor h0] u7 :=
  .cons request (.cons save_old (.cons close_old (.cons complete_old
    (.cons restart_old (.cons read_old (.cons resume_old (.nil _)))))))
/-- 同値履歴だけでは旧 send の通常成功を受理できない。 -/

theorem equal_history_not_old_success (t : View) :
    ¬ Step (Wiring.view u7) (.sendReturned 0 .succeeded) t := by
  intro step
  obtain ⟨pending, after, found, ref, active, live, rest⟩ := success_live step
  have noActive : ((Wiring.view u7).data.locals .conductor).activeSend = none := by rfl
  rw [noActive] at active
  contradiction
/-- 未終結の send が新しい発行を妨げる。 -/

theorem unresolved_blocks_new_send (t : View) (ref : Nat) :
    ¬ Step (Wiring.view u7) (.sendStarted ref) t := by
  apply pending_blocks_issue (pending := ⟨0, h0, 1⟩)
  rfl

/-- 通常成功には現 live と発行時履歴の一致が必要である。 -/
theorem no_live_no_success {s t : View} {ref : Nat}
    (offline : (s.data.locals .conductor).live = none) :
    ¬ Step s (.sendReturned ref .succeeded) t := by
  intro step
  obtain ⟨pending, after, found, same, active, live, rest⟩ := success_live step
  rw [offline] at live
  contradiction
/-- 発行時と異なる現 live には旧成功を反映できない。 -/

theorem different_live_no_success {s t : View} {ref : Nat} {pending : Pending} {history : History}
    (found : s.conductorPending = some pending)
    (live : (s.data.locals .conductor).live = some history)
    (different : history ≠ pending.before) :
    ¬ Step s (.sendReturned ref .succeeded) t := by
  intro step
  obtain ⟨other, after, samePending, sameRef, active, sameLive, rest⟩ := success_live step
  have equalPending : other = pending := Option.some.inj (samePending.symm.trans found)
  subst other
  exact different (Option.some.inj (live.symm.trans sameLive))
/-- 別の send の遅い成功を現在対象として受理できない。 -/

theorem wrong_target_no_success {s t : View} {ref : Nat} {pending : Pending}
    (found : s.conductorPending = some pending) (different : pending.ref ≠ ref) :
    ¬ Step s (.sendReturned ref .succeeded) t := by
  intro step
  obtain ⟨other, after, samePending, sameRef, rest⟩ := success_live step
  have equalPending : other = pending := Option.some.inj (samePending.symm.trans found)
  subst other
  exact different sameRef

/-- 汎用 resume は対象 send の終結根拠にならない。 -/
theorem generic_resume_keeps_unsettled {s t : View} {seat : Seat} {history : History}
    (step : Step s (.conversationResumed seat history) t) :
    t.conductorPending = s.conductorPending := by
  cases step
  rfl

/-- 対象付き判明は同じ未終結を要し、その状態だけ終結させる。 -/
theorem target_resolution {s t : View} {ref : Nat} {recorded : RecordedPresence}
    (step : Step s (.targetResolved ref recorded) t) :
    ∃ pending, s.conductorPending = some pending ∧ pending.ref = ref ∧
      t.conductorPending = none ∧ t.conductorPrevious = s.conductorPrevious := by
  cases step
  exact ⟨_, by assumption, rfl, rfl, rfl⟩
/-- 別の対象の resume 判明で現在の send は終結しない。 -/

theorem wrong_target_not_resolved {s t : View} {ref : Nat} {recorded : RecordedPresence}
    {pending : Pending} (found : s.conductorPending = some pending) (different : pending.ref ≠ ref) :
    ¬ Step s (.targetResolved ref recorded) t := by
  intro step
  obtain ⟨other, same, refEq, rest⟩ := target_resolution step
  have equal : other = pending := Option.some.inj (same.symm.trans found)
  subst other
  exact different refEq

/-- 書込み失敗時は旧材料が残ることも、消失することもある。 -/
def failedWithOld : View := { (Wiring.view a3) with data := { (Wiring.view a3).data with
  locals := update (Wiring.view a3).data.locals .conductor
    { (Wiring.view a3).data.locals .conductor with saveResult := .failed }
  durable := { (Wiring.view a3).data.durable with
    transcripts := update (Wiring.view a3).data.durable.transcripts h1.session (some h0) } } }
/-- 失敗した書込みで当該記録が失われた例。 -/
def failedWithoutRecord : View := { (Wiring.view a3) with data := { (Wiring.view a3).data with
  locals := update (Wiring.view a3).data.locals .conductor
    { (Wiring.view a3).data.locals .conductor with saveResult := .failed }
  durable := { (Wiring.view a3).data.durable with
    transcripts := update (Wiring.view a3).data.durable.transcripts h1.session none } } }
/-- 失敗した書込みで旧履歴が残る場合もある。 -/

theorem failure_can_retain_old : Step (Wiring.view a3) (.flushFailed .conductor) failedWithOld := by
  apply Step.flushFailure (Wiring.view a3) .conductor h1 (some h0) <;> rfl
/-- 失敗した書込みで記録が残らない場合もある。 -/

theorem failure_can_lose_record : Step (Wiring.view a3) (.flushFailed .conductor) failedWithoutRecord := by
  apply Step.flushFailure (Wiring.view a3) .conductor h1 none <;> rfl
/-- 失敗時の旧値・欠落と成功保存した新値を区別する。 -/

theorem failed_record_differs_from_success :
    failedWithOld.data.durable.transcripts key = some h0 ∧
    failedWithoutRecord.data.durable.transcripts key = none ∧
    (Wiring.view a4).data.durable.transcripts key = some h1 ∧ h0 ≠ h1 := by
  decide

end Ensemble.NormalShutdownResume.Regression
