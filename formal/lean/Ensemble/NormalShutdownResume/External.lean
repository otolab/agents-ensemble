import Ensemble.NormalShutdownResume.Interface
import External.Runtime.AgentSession
import External.Storage
import Ensemble.Core.Wiring.InputDelivery
import Ensemble.NormalShutdownResume.Observations
import Ensemble.Shutdown.Interface
import Ensemble.SessionResume.Interface

/-! # 条件付き外部接点

conductor の一つの prompt と親の通常成功を結ぶ。これは採用 Agent 契約を仮定した
条件付きの接点であり、実 Pi の適合、worker ACP、保存・復元の実装を主張しない。
既存契約への接点は以下に示す条件・対象の範囲に限る。 -/
namespace Ensemble.NormalShutdownResume.External

open External.Runtime.AgentBoundary

/-- 発行時に固定された同じ入力・履歴と Agent の成功から、親の成功作用を得る。
使用条件や実際の適合はこの定理からは出てこない。 -/
theorem conductor_prompt_success (s : View) (pending : Pending) (after : History)
    (observed : ConductorObservation) (response : Nat)
    (found : s.conductorPending = some pending) (call : observed.call = pending.ref)
    (active : (s.data.locals .conductor).activeSend = some pending.ref)
    (live : (s.data.locals .conductor).live = some pending.before)
    (session : after.session = pending.before.session)
    (branch : after.branch = pending.before.branch)
    (before : observed.attempt.before = pending.before.messages)
    (input : observed.attempt.input = pending.input)
    (settlement : after.messages = observed.attempt.atSettlement)
    (spec : PromptSpec observed.attempt)
    (resolved : observed.attempt.promise = .resolved)
    (provided : observed.attempt.provided = some (response, .stop)) :
    Step s (.sendReturned pending.ref .succeeded)
      { s with
        conductorPending := none
        conductorPrevious := .succeeded
        data := { s.data with locals := update s.data.locals .conductor ({ s.data.locals .conductor with live := some after, activeSend := none }) } } := by
  have _sameCall := call
  obtain ⟨leading, middle, suffix, adds⟩ := spec.successAdds response resolved provided
  apply Step.returnedSuccess s pending after found active live session branch
  refine ⟨leading, middle, suffix, response, ?_⟩
  rw [settlement, adds, before, input]

/-- 同じ conductor 会話・branch・履歴に対応する理想 AgentSession の resume は、
message と summary を保持する。復元の実成功や旧 send の終結を主張しない。 -/
theorem conductor_ideal_resume (history : History) (ideal : External.Runtime.AgentSession.State)
    (_conductor : history.session.seat = .conductor)
    (session : ideal.selection.session = history.session.conversation)
    (branch : ideal.selection.branch = history.branch)
    (messages : ideal.messages = history.messages)
    (summaries : ideal.summaries = history.summaries) :
    (External.Runtime.AgentSession.resume ideal).selection.session = history.session.conversation ∧
    (External.Runtime.AgentSession.resume ideal).selection.branch = history.branch ∧
    (External.Runtime.AgentSession.resume ideal).messages = history.messages ∧
    (External.Runtime.AgentSession.resume ideal).summaries = history.summaries ∧
    (External.Runtime.AgentSession.resume ideal).phase = .idle := by
  exact ⟨session, branch, messages, summaries, rfl⟩

/-- 同じ個別 flush を理想保存 IO の成功書込みに対応づけた場合の条件付き読取。
実媒体や、この対応・読取の発生は保証しない。 -/
theorem storage_success_stop_read {World : Type}
    (io : External.Storage.IO (Option History) World) (laws : External.Storage.Laws io)
    {s t : View} {seat : Seat} {history : History} {before written stopped : World}
    {value : Option History}
    (flush : Step s (.flushSucceeded seat history) t)
    (write : io.write before (some history) .success written)
    (stop : io.stop written stopped) (read : io.read stopped value) :
    value = t.data.durable.transcripts history.session := by
  have stored := (flush_writes_live flush).2
  rw [stored]
  exact (laws.read read).trans ((laws.stop stop).trans (laws.success write))

/-- `resumeResolved` の既存履歴上の効果。対象位置が未終結ならそれだけを消し、
status は更新しない。単なる session resume や idle はこの event ではない。 -/
theorem delivery_target_resolution {MessageId Seat Request : Type}
    (events : List (Ensemble.Core.Wiring.InputDelivery.Event MessageId Seat Request))
    (ref : Nat) (recorded : Ensemble.Core.Wiring.InputDelivery.RecordedPresence)
    (member : (Ensemble.Core.Wiring.InputDelivery.traceState events).outstanding.contains ref = true) :
    let before := Ensemble.Core.Wiring.InputDelivery.traceState events
    let after := Ensemble.Core.Wiring.InputDelivery.traceState (events ++ [.resumeResolved ref recorded])
    after.outstanding = before.outstanding.erase ref ∧ after.status = before.status := by
  simp [Ensemble.Core.Wiring.InputDelivery.traceState, List.foldl_append] at member ⊢
  simp [member]

/-- 両契約の記録有無は同じ観測に対応する。 -/
def deliveryPresence : RecordedPresence → Ensemble.Core.Wiring.InputDelivery.RecordedPresence
  | .present => .present
  | .absent => .absent

/-- 同じ対象位置に対応づける条件下で、既存配送履歴と親の対象付き終結は一致する。
実物からこの対応や終結の根拠が供給されること自体は証明しない。 -/
theorem targeted_resolution_connection {MessageId Seat Request : Type}
    (events : List (Ensemble.Core.Wiring.InputDelivery.Event MessageId Seat Request))
    (s : View) (pending : Pending) (recorded : RecordedPresence)
    (found : s.conductorPending = some pending)
    (member : (Ensemble.Core.Wiring.InputDelivery.traceState events).outstanding.contains pending.ref = true) :
    ∃ t, Step s (.targetResolved pending.ref recorded) t ∧
      t.conductorPending = none ∧ t.conductorPrevious = s.conductorPrevious ∧
      (Ensemble.Core.Wiring.InputDelivery.traceState (events ++ [.resumeResolved pending.ref (deliveryPresence recorded)])).outstanding =
        (Ensemble.Core.Wiring.InputDelivery.traceState events).outstanding.erase pending.ref ∧
      (Ensemble.Core.Wiring.InputDelivery.traceState (events ++ [.resumeResolved pending.ref (deliveryPresence recorded)])).status =
        (Ensemble.Core.Wiring.InputDelivery.traceState events).status := by
  refine ⟨_, Step.targetResolved s pending recorded found, rfl, rfl, ?_⟩
  exact delivery_target_resolution events pending.ref (deliveryPresence recorded) member

/-- 要求の一段についてだけ、既存 Shutdown の単一 attempt view に対応する。
`started` は一時的な未終結観測であり、返却後の開始事実の履歴ではない。 -/
def shutdownRequestView (s : View) : Ensemble.Flow.Shutdown.View where
  selected := true
  started := s.conductorPending.isSome
  shutdownRequested := decide (s.data.phase ≠ .running)
  waitEnded := false
  judgment := .unknown

/-- 要求自体は対象 attempt の開始観測と判断を変えない。 -/
theorem shutdown_request_projection {s t : View} (step : Step s .stopAccepted t) :
    (shutdownRequestView t).shutdownRequested = true ∧
    (shutdownRequestView t).started = (shutdownRequestView s).started ∧
    (shutdownRequestView t).judgment = (shutdownRequestView s).judgment := by
  cases step
  exact ⟨rfl, rfl, rfl⟩

/-- 一件の application commit 観測を crash 契約の outbox／inbox view に対応づける。
process の状態や未接続の回収供給をこの投影から導かない。 -/
def outcomeView (outcome : Ensemble.Flow.SessionResume.Outcome)
    (stage : Observations.OutcomeStage) : Ensemble.Flow.SessionResume.View where
  logicalSession := 0
  running := false
  authorized := false
  outbox := if stage = .outboxCommitted then some outcome else none
  inbox := if stage = .inboxCommitted then some outcome else none
  send := none
  active := none
  attributedResult := none

/-- 一 outcome の観測を既存 crash view の対応する event に写す。 -/
def outcomeEvent (outcome : Ensemble.Flow.SessionResume.Outcome) :
    Observations.OutcomeEvent → Ensemble.Flow.SessionResume.Event
  | .applicationCommit => .workerCommitted outcome
  | .inboxCommit => .handoffAccepted
  | .stop => .stop
  | .lostBeforeCommit => .observationMissing

/-- この単一 outcome の投影に限る crash-view 上の関係。 -/
inductive outcomeTransition (outcome : Ensemble.Flow.SessionResume.Outcome) :
    Ensemble.Flow.SessionResume.Transition where
  | projected {s t : Observations.OutcomeStage} {event : Observations.OutcomeEvent}
      (step : Observations.OutcomeStep s event t) :
      outcomeTransition outcome (outcomeView outcome s) (outcomeEvent outcome event) (outcomeView outcome t)

/-- ADR 0088 の commit 後保持条件と、この一件の観測との整合。 -/
theorem outcome_committed_retained (outcome : Ensemble.Flow.SessionResume.Outcome) :
    Ensemble.Flow.SessionResume.CommittedOutcomeRetained (outcomeTransition outcome) := by
  intro s event t value step outbox notInbox
  cases step with
  | projected step =>
    cases step <;> simp_all [outcomeView]

end Ensemble.NormalShutdownResume.External
