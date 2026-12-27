import OperatorAgent.ShutdownResume.Vocabulary
import OperatorAgent.Harness.Properties
import External.Runtime.AgentBoundary

/-! # 本体の停止・再開に必要な子の組

各会話の Harness は既存 Queue の Step を使う。ここでの Queue.State は対象と結果の
論理的な過去を表す証明上の観測であり、停止後のプロセスが読み取る保存材料ではない。
再起動後にその過去を実物から供給する接続は未証明。保存と runtime の成功・失敗は
各々の結果を入力として扱い、操作の必達や一括保存を仮定しない。

この slice は受付・send・直接返却・resume 失敗だけを Harness に接続する。
その他の制御・handoff・対象 send の resume 判明、Thread 内部と watch 全体は未接続。
所有する二つの会話側と watch 側の停止は別に進み、未終結でも資源停止を許す。 -/
namespace OperatorAgent.Core.ShutdownResume

open OperatorAgent.ShutdownResume
open OperatorAgent.Harness
namespace Q
export OperatorAgent.Harness.Queue (State Policy Reachable Step initial)
end Q
open OperatorAgent.Harness.Queue (Request Ref Batch)

/-- 発行時に固定する一 send の論理的な起点と対応する prompt。実 process の記録ではない。
`attempt` は経路全体で同じ将来観測を指す ghost であり、発行時に結果が既知・決着済み
という意味ではなく、結果の発生や次 process による読取も保証しない。 -/
structure Pending where
  ref : Nat
  before : History
  attempt : External.Runtime.AgentBoundary.PromptAttempt

/-- 本体の所有資源と保存状態。Harness 状態は証明上の論理状態である。 -/
structure State where
  data : Data
  operator : Q.State
  assistant : Q.State
  operatorClosed : Bool
  assistantClosed : Bool
  watchClosed : Bool
  /-- Queue と会話の論理的な対応。停止後に読む保存材料ではない。 -/
  operatorIdentity : Nat := 0
  assistantIdentity : Nat := 1
  /-- Batch 全体の論理 prompt 内容の抽象化。実際の構成方式・ID は決めない。 -/
  promptInput : Role → Queue.Batch → Nat := fun _ _ => 0
  /-- 発行から得た証明上の相関。保存・再起動時に読める台帳ではない。 -/
  operatorPending : Option Pending := none
  assistantPending : Option Pending := none
  /-- 直近の成功で生じた論理履歴。durable や新 process の入力ではない。 -/
  operatorSuccess : Option (Nat × History) := none
  assistantSuccess : Option (Nat × History) := none

/-- 対象会話の論理 Harness 状態。 -/
def State.get (s : State) : Role → Q.State
  | .operator => s.operator
  | .assistant => s.assistant

/-- Queue に付いた論理会話の同一性。 -/
def State.identity (s : State) : Role → Nat :=
  roleIdentity s.operatorIdentity s.assistantIdentity

/-- 対象会話の論理 Harness 状態を更新する。 -/
def State.put (s : State) (r : Role) (q : Q.State) : State :=
  match r with
  | .operator => { s with operator := q }
  | .assistant => { s with assistant := q }

/-- 対象会話の、発行時に固定した論理相関。 -/
def State.pending (s : State) : Role → Option Pending
  | .operator => s.operatorPending
  | .assistant => s.assistantPending

/-- 一会話の論理相関だけを更新する。 -/
def State.setPending (s : State) (r : Role) (v : Option Pending) : State :=
  match r with
  | .operator => { s with operatorPending := v }
  | .assistant => { s with assistantPending := v }

/-- 一会話の直近の論理成功。 -/
def State.success (s : State) : Role → Option (Nat × History)
  | .operator => s.operatorSuccess
  | .assistant => s.assistantSuccess

/-- 一会話の論理成功だけを更新する。 -/
def State.setSuccess (s : State) (r : Role) (v : Option (Nat × History)) : State :=
  match r with
  | .operator => { s with operatorSuccess := v }
  | .assistant => { s with assistantSuccess := v }

/-- 会話側の資源停止の観測。 -/
def State.close (s : State) : Role → State
  | .operator => { s with operatorClosed := true }
  | .assistant => { s with assistantClosed := true }

/-- この slice の観測開始。既に到達した会話の過去を許す。 -/
def Initial (p : Role → Q.Policy) (s : State) : Prop :=
  s.data.phase = .running ∧ Q.Reachable (p .operator) s.operator ∧
    Q.Reachable (p .assistant) s.assistant ∧
    s.data.Aligned s.operatorIdentity s.assistantIdentity ∧
    s.operatorPending = none ∧ s.assistantPending = none ∧
    s.data.operator.activeSend = none ∧ s.data.assistant.activeSend = none

/--
個々の子の入力と結果を結ぶ一段。send 出力は必ず既存 Queue.Step を持ち、
そのガードを迂回しない。結果の論理相関は与えられた入力の意味であり、
実 runtime の相関や停止後の過去供給を証明しない。
-/
inductive Step (p : Role → Q.Policy) : State → Event → State → Prop where
  | accept (s : State) (r : Role) (request : Request) (q : Q.State)
      (running : s.data.phase = .running) (live : (s.data.get r).live.isSome = true)
      (step : Q.Step (p r) (s.get r) (.accept request) [.accepted request.ref] q) :
      Step p s (.inputAccepted r request.ref) (s.put r q)
  | send (s : State) (r : Role) (ref : Ref) (batch : Batch) (q : Q.State)
      (before : History) (attempt : External.Runtime.AgentBoundary.PromptAttempt)
      (running : s.data.phase = .running) (live : (s.data.get r).live = some before)
      (sameBefore : attempt.before = before.messages) (sameInput : attempt.input = s.promptInput r batch)
      (step : Q.Step (p r) (s.get r) (.send ref batch) [.send ref batch] q) :
      Step p s (.turnStarted r ref)
        { ((s.put r q).setPending r (some ⟨ref, before, attempt⟩)) with data := s.data.startSend r ref }
  | sendFor (s : State) (r : Role) (op ref : Ref) (batch : Batch) (q : Q.State)
      (before : History) (attempt : External.Runtime.AgentBoundary.PromptAttempt)
      (running : s.data.phase = .running) (live : (s.data.get r).live = some before)
      (sameBefore : attempt.before = before.messages) (sameInput : attempt.input = s.promptInput r batch)
      (step : Q.Step (p r) (s.get r) (.sendFor op ref batch) [.send ref batch] q) :
      Step p s (.turnStarted r ref)
        { ((s.put r q).setPending r (some ⟨ref, before, attempt⟩)) with data := s.data.startSend r ref }
  | returned (s : State) (r : Role) (ref : Ref) (result : SendResult) (q : Q.State)
      (notSuccess : result ≠ .succeeded)
      (step : Q.Step (p r) (s.get r) (.returned ref result) [] q) :
      Step p s (.turnReturned r ref result)
        { ((s.put r q).setPending r none) with data := s.data.finishSend r ref }
  | returnedSuccess (s : State) (r : Role) (ref : Ref) (q : Q.State)
      (call : Queue.Call) (before after : History)
      (attempt : External.Runtime.AgentBoundary.PromptAttempt)
      (step : Q.Step (p r) (s.get r) (.returned ref .succeeded) [] q)
      (found : (s.get r).calls ref = some call)
      (origin : s.pending r = some ⟨ref, before, attempt⟩)
      (sameInput : attempt.input = s.promptInput r call.batch)
      (sameBefore : attempt.before = before.messages)
      (sameAfter : attempt.atSettlement = after.messages)
      (sameConversation : after.conversation = before.conversation)
      (sameBranch : after.branch = before.branch)
      (spec : External.Runtime.AgentBoundary.PromptSpec attempt)
      (success : External.Runtime.AgentBoundary.PromptSucceeded attempt)
      (activeLive : (s.data.get r).activeSend = some ref)
      (currentLive : (s.data.get r).live = some before) :
      Step p s (.turnReturned r ref .succeeded)
        { (((s.put r q).setPending r none).setSuccess r (some (ref, after))) with data := s.data.reflectSuccess r ref before after }
  | acceptStop (s : State) (h : s.data.phase = .running) :
      Step p s .stopAccepted { s with data := { s.data with phase := .stopping } }
  | flush (s : State) (r : Role) (v : History) (h : s.data.phase = .stopping)
      (live : (s.data.get r).live = some v) :
      Step p s (.flushSucceeded r v)
        { s with data := (s.data.put r { s.data.get r with saveResult := .succeeded }).modifyDurable (fun d => { d with transcripts := update d.transcripts v.conversation (some v) }) }
  | flushFailure (s : State) (r : Role) (remaining : Option History)
      (key : Nat) (h : s.data.phase = .stopping)
      (target : ∃ v, (s.data.get r).live = some v ∧ v.conversation = key) :
      Step p s (.flushFailed r)
        { s with data := (s.data.put r { s.data.get r with saveResult := .failed }).modifyDurable (fun d => { d with transcripts := update d.transcripts key remaining }) }
  | closeConversation (s : State) (r : Role) (h : s.data.phase = .stopping) :
      Step p s .silent (s.close r)
  | closeWatch (s : State) (h : s.data.phase = .stopping) :
      Step p s .silent { s with watchClosed := true }
  | stop (s : State) (h : s.data.phase = .stopping)
      (operator : s.operatorClosed = true) (assistant : s.assistantClosed = true)
      (watch : s.watchClosed = true) :
      Step p s .activitiesStopped { s with data := { s.data.forget with phase := .stopped } }
  | restart (s : State) (h : s.data.phase = .stopped) :
      Step p s .restart { s with data := { s.data.forget with phase := .starting }, operatorClosed := false, assistantClosed := false, watchClosed := false }
  | read (s : State) (r : Role) (key : Nat) (h : s.data.phase = .starting)
      (stored : s.data.key r = some key) :
      Step p s (.recordRead r key)
        { s with data := s.data.put r { s.data.get r with loadedKey := some key } }
  | readFailure (s : State) (r : Role) (h : s.data.phase = .starting) :
      Step p s (.readFailed r)
        (({ s with data := s.data.put r { s.data.get r with notice := true } }).put r
          { s.get r with stopped := true })
  | resume (s : State) (r : Role) (v : History) (h : s.data.phase = .starting)
      (key : (s.data.get r).loadedKey = some v.conversation)
      (stored : s.data.durable.transcripts v.conversation = some v)
      (notStopped : (s.get r).stopped = false) :
      Step p s (.conversationResumed r v)
        { s with data := s.data.put r { s.data.get r with live := some v } }
  | resumeFailure (s : State) (r : Role) (h : s.data.phase = .starting) :
      Step p s (.resumeFailed r)
        (({ s with data := s.data.put r { s.data.get r with live := none, notice := true } }).put r
          { s.get r with stopped := true })
  | run (s : State) (h : s.data.phase = .starting) :
      Step p s .running { s with data := { s.data with phase := .running } }
  | threadRead (s : State) (value : Nat) (h : s.data.phase = .starting)
      (stored : s.data.durable.thread = some value) :
      Step p s (.threadRead value) { s with data := { s.data with threadRead := some value } }
  | replay (s : State) (report : Nat) (h : s.data.phase = .running)
      (pending : s.data.durable.pendingReport = some report) :
      Step p s (.reportReplayed report) { s with data := { s.data with replayed := some report } }
  | select (s : State) (id key : Nat) (h : s.data.phase = .starting)
      (selected : s.data.selected = id) (existsRecord : s.data.durable.records id = some key) :
      Step p s (.selectConversation id) s
  | selectFailure (s : State) (id : Nat) (h : s.data.phase = .starting)
      (missing : s.data.durable.records id = none) : Step p s (.selectFailed id) s
  | exit (s : State) (h : s.data.phase = .running) :
      Step p s .exitConversation
        { s with data := ({ s.data with phase := .stopping }).modifyDurable (fun d => { d with records := update d.records s.data.selected none }) }
  | new (s : State) (id key : Nat) (v : History) (h : s.data.phase = .starting)
      (fresh : s.data.durable.records id = none)
      (freshKey : ∀ old, s.data.durable.records old ≠ some key)
      (freshAssistant : s.data.durable.assistantKey ≠ some key)
      (separate : key ≠ s.assistantIdentity)
      (freshTranscript : s.data.durable.transcripts key = none) (same : v.conversation = key) :
      Step p s (.newConversation id key v)
        { (({ s with data := (({ s.data with selected := id }).put .operator { live := some v }).modifyDurable (fun d => { d with records := update d.records id (some key) }) }).put .operator (Q.initial .unknown)) with operatorIdentity := key, operatorPending := none, operatorSuccess := none }

/-- いずれの子の一段も、会話同一性と record・live の対応を保つ。 -/
theorem aligned_step (p : Role → Q.Policy) {s t : State} {e}
    (step : Step p s e t) (aligned : s.data.Aligned s.operatorIdentity s.assistantIdentity) :
    t.data.Aligned t.operatorIdentity t.assistantIdentity := by
  cases step with
  | accept r request q running live hs => cases r <;> exact aligned
  | send r ref batch q before attempt running live old input hs =>
      cases r <;> simpa [State.setPending, State.put, Data.startSend, Data.put, Data.get, Data.Aligned, Data.key, liveMatches] using aligned
  | sendFor r op ref batch q before attempt running live old input hs =>
      cases r <;> simpa [State.setPending, State.put, Data.startSend, Data.put, Data.get, Data.Aligned, Data.key, liveMatches] using aligned
  | returned r ref result q notSuccess hs =>
      by_cases active : (s.data.get r).activeSend = some ref
      · cases r <;> simp_all [State.setPending, State.put, Data.finishSend, Data.put, Data.get, Data.Aligned, Data.key, liveMatches]
      · cases r <;> simp_all [State.setPending, State.put, Data.finishSend, Data.get]
  | returnedSuccess r ref q call before after attempt hs found origin input old new conversation branch spec success activeLive currentLive =>
      cases r <;> simp_all [State.setSuccess, State.setPending, State.put, Data.reflectSuccess,
        Data.put, Data.get, Data.Aligned, Data.key, liveMatches]
  | acceptStop h => exact aligned
  | flush r v h live =>
      cases r <;> simpa [Data.Aligned, Data.put, Data.get, Data.modifyDurable, Data.key] using aligned
  | flushFailure r remaining key h target =>
      cases r <;> simpa [Data.Aligned, Data.put, Data.get, Data.modifyDurable, Data.key] using aligned
  | closeConversation r h => cases r <;> exact aligned
  | closeWatch h => exact aligned
  | stop h op asst watch => simp_all [Data.Aligned, Data.forget, Data.key, keyMatches, liveMatches]
  | restart h => simp_all [Data.Aligned, Data.forget, Data.key, keyMatches, liveMatches]
  | read r key h stored =>
      cases r <;> simp_all [Data.Aligned, Data.put, Data.get, Data.key, keyMatches, liveMatches]
  | readFailure r h =>
      cases r <;> simpa [State.put, Data.put, Data.get, Data.Aligned, Data.key] using aligned
  | resume r v h key stored notStopped =>
      cases r <;> simp_all [Data.Aligned, Data.put, Data.get, Data.key, keyMatches, liveMatches]
  | resumeFailure r h =>
      cases r <;> simp_all [State.put, Data.put, Data.get, Data.Aligned, Data.key, keyMatches, liveMatches]
  | run h => exact aligned
  | threadRead value h stored => exact aligned
  | replay report h pending => exact aligned
  | select id key h selected record => exact aligned
  | selectFailure id h missing => exact aligned
  | exit h => simp_all [Data.Aligned, Data.modifyDurable, Data.key, update, keyMatches]
  | new id key v h fresh freshKey freshAssistant separate freshTranscript same =>
      simp_all [State.put, Data.Aligned, Data.modifyDurable, Data.put, Data.key, update, keyMatches, liveMatches]

/-- 全ての通常成功返却は、同じ send の固定された prompt と発行時履歴を使う。 -/
theorem success_captured {p s t r ref} (step : Step p s (.turnReturned r ref .succeeded) t) :
    ∃ (before after : History) (attempt : External.Runtime.AgentBoundary.PromptAttempt) (call : Queue.Call),
      s.pending r = some ⟨ref, before, attempt⟩ ∧ (s.get r).calls ref = some call ∧
      attempt.before = before.messages ∧ attempt.atSettlement = after.messages ∧
      attempt.input = s.promptInput r call.batch ∧
      External.Runtime.AgentBoundary.PromptSpec attempt ∧
      External.Runtime.AgentBoundary.PromptSucceeded attempt ∧ t.pending r = none ∧
      t.success r = some (ref, after) ∧ t.data = s.data.reflectSuccess r ref before after := by
  cases step
  · contradiction
  · refine ⟨_, _, _, _, by assumption, by assumption, by assumption, by assumption, by assumption,
      by assumption, by assumption, ?_, ?_, rfl⟩
    all_goals cases r <;> rfl

/-- 全通常成功は発行時の同じ prompt に由来し、対応する現 live をその結果に更新する。 -/
theorem success_live_inversion {p s t r ref} (step : Step p s (.turnReturned r ref .succeeded) t) :
    ∃ (before after : History) (attempt : External.Runtime.AgentBoundary.PromptAttempt) (call : Queue.Call),
      s.pending r = some ⟨ref, before, attempt⟩ ∧ (s.get r).calls ref = some call ∧
      attempt.before = before.messages ∧ attempt.atSettlement = after.messages ∧
      attempt.input = s.promptInput r call.batch ∧
      External.Runtime.AgentBoundary.PromptSpec attempt ∧
      External.Runtime.AgentBoundary.PromptSucceeded attempt ∧
      (s.data.get r).activeSend = some ref ∧ (s.data.get r).live = some before ∧
      (t.data.get r).live = some after ∧ t.success r = some (ref, after) := by
  cases step with
  | returned _ _ _ _ _ notSuccess => contradiction
  | returnedSuccess =>
      refine ⟨_, _, _, _, by assumption, by assumption, by assumption, by assumption, by assumption,
        by assumption, by assumption, by assumption, by assumption, ?_, ?_⟩
      all_goals cases r <;> simp_all [Data.reflectSuccess, Data.get, Data.put,
        State.setSuccess, State.setPending, State.put, State.success]

/-- 任意の通常成功で、同じ call の入力・応答を含む履歴が現 live に反映される。 -/
theorem success_live_adds {p s t r ref} (step : Step p s (.turnReturned r ref .succeeded) t) :
    ∃ (before after : History) (call : Queue.Call) (input response : Nat) (leading middle suffix : List Nat),
      (s.get r).calls ref = some call ∧ input = s.promptInput r call.batch ∧
      (s.data.get r).activeSend = some ref ∧ (s.data.get r).live = some before ∧
      (t.data.get r).live = some after ∧ t.success r = some (ref, after) ∧
      after.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix := by
  obtain ⟨before, after, attempt, call, origin, found, old, new, input, spec, success,
    marker, live, reflected, recorded⟩ := success_live_inversion step
  obtain ⟨resolved, response, provided⟩ := success
  obtain ⟨leading, middle, suffix, adds⟩ := spec.successAdds response resolved provided
  refine ⟨before, after, call, attempt.input, response, leading, middle, suffix,
    found, input, marker, live, reflected, recorded, ?_⟩
  simpa [old, new] using adds

/-- 子の同じ可視出来事列に沿った有限経路。 -/
inductive Run (p : Role → Q.Policy) : State → List Event → State → Prop where
  | nil (s : State) : Run p s [] s
  | cons {s t u event events} : Step p s event t → Run p t events u → Run p s (event :: events) u

/-- 一会話の発行・返却・新規切替以外は、その会話の論理起点を変えない。 -/
def preservesOrigin (e : Event) (r : Role) : Prop :=
  (∀ ref, e ≠ .turnStarted r ref) ∧
  (∀ ref result, e ≠ .turnReturned r ref result) ∧
  (r = .assistant ∨ ∀ id key h, e ≠ .newConversation id key h)

/-- 停止・再起動・読取・復元を含む対応保持の一段。 -/
theorem pending_stays {p s t e r} (h : Step p s e t) (allowed : preservesOrigin e r) :
    t.pending r = s.pending r := by
  cases h <;> cases r <;> (try cases ‹Role›) <;>
    simp_all [preservesOrigin, State.pending, State.setSuccess, State.setPending, State.put, State.close]

/-- 許される有限経路では、発行時に固定した同一の prompt が差し替わらない。 -/
theorem pending_run {p s t events r} (run : Run p s events t)
    (allowed : ∀ e ∈ events, preservesOrigin e r) : t.pending r = s.pending r := by
  induction run with
  | nil => rfl
  | cons step run ih =>
      have first := pending_stays step (allowed _ (by simp))
      have rest := ih (by intro e mem; exact allowed e (by simp [mem]))
      exact rest.trans first

/-- 実際の発行から、停止・復元等の経路を越えて発行時の対象をたどる。 -/
theorem issued_origin {p s mid t r ref events}
    (issue : Step p s (.turnStarted r ref) mid)
    (run : Run p mid events t) (allowed : ∀ e ∈ events, preservesOrigin e r) :
    ∃ before attempt batch,
      (s.data.get r).live = some before ∧
      t.pending r = some ⟨ref, before, attempt⟩ ∧
      attempt.before = before.messages ∧ attempt.input = s.promptInput r batch := by
  have stable := pending_run run allowed
  cases issue <;>
    refine ⟨_, _, _, by assumption, ?_, by assumption, by assumption⟩
  all_goals cases r <;> simpa [State.pending, State.setPending, State.put] using stable

/-- 経路後に通常成功が取り込まれた場合、それは発行時から同じ起点と prompt である。 -/
theorem success_origin_after_issue {p s mid beforeReturn afterReturn r ref events}
    (issue : Step p s (.turnStarted r ref) mid)
    (run : Run p mid events beforeReturn)
    (allowed : ∀ e ∈ events, preservesOrigin e r)
    (returned : Step p beforeReturn (.turnReturned r ref .succeeded) afterReturn) :
    ∃ before after attempt batch,
      (s.data.get r).live = some before ∧
      beforeReturn.pending r = some ⟨ref, before, attempt⟩ ∧
      afterReturn.success r = some (ref, after) ∧
      attempt.before = before.messages ∧ attempt.atSettlement = after.messages ∧
      attempt.input = s.promptInput r batch ∧
      External.Runtime.AgentBoundary.PromptSpec attempt ∧
      External.Runtime.AgentBoundary.PromptSucceeded attempt := by
  obtain ⟨before, attempt, batch, startLive, origin, old, input⟩ := issued_origin issue run allowed
  obtain ⟨before', after, attempt', call, captured, found, old', new, input', spec, success, cleared, recorded, data⟩ :=
    success_captured returned
  rw [origin] at captured
  cases captured
  exact ⟨before, after, attempt, batch, startLive, origin, recorded, old, new, input, spec, success⟩

/-- operator の live への条件付き反映は assistant の live を変えない。 -/
theorem reflect_operator_assistant (s : Data) (ref : Nat) (before after : History) :
    (s.reflectSuccess .operator ref before after).assistant = s.assistant := by
  by_cases h : (s.get .operator).activeSend = some ref <;>
    simp [Data.reflectSuccess, h, Data.put]

/-- operator の返却は assistant の局所状態を変えない。 -/
theorem finish_operator_assistant (s : Data) (ref : Nat) :
    (s.finishSend .operator ref).assistant = s.assistant := by
  by_cases h : (s.get .operator).activeSend = some ref <;> simp [Data.finishSend, h, Data.put]

/-- operator を対象とする会話操作と明示的な選択・切断・新規。 -/
def operatorLocalEvent : Event → Prop
  | .inputAccepted .operator _ | .turnStarted .operator _ | .turnReturned .operator _ _
  | .recordRead .operator _ | .readFailed .operator | .conversationResumed .operator _
  | .resumeFailed .operator | .flushSucceeded .operator _ | .flushFailed .operator
  | .selectConversation _ | .selectFailed _ | .exitConversation | .newConversation _ _ _ => True
  | _ => False

/-- operator 操作は assistant の局所状態・Queue・論理対応を変更しない。 -/
theorem operator_event_preserves_assistant {p s t e} (step : Step p s e t) (focused : operatorLocalEvent e) :
    t.data.assistant = s.data.assistant ∧ t.assistant = s.assistant ∧
    t.assistantIdentity = s.assistantIdentity ∧ t.assistantPending = s.assistantPending ∧
    t.assistantSuccess = s.assistantSuccess := by
  cases step <;> (try cases ‹Role›) <;>
    simp_all [operatorLocalEvent, State.setSuccess, State.setPending, State.put,
      reflect_operator_assistant, finish_operator_assistant, Data.startSend, Data.put, Data.get, Data.modifyDurable]

/-- assistant の live への条件付き反映は operator の live を変えない。 -/
theorem reflect_assistant_operator (s : Data) (ref : Nat) (before after : History) :
    (s.reflectSuccess .assistant ref before after).operator = s.operator := by
  by_cases h : (s.get .assistant).activeSend = some ref <;>
    simp [Data.reflectSuccess, h, Data.put]

/-- assistant の返却は operator の局所状態を変えない。 -/
theorem finish_assistant_operator (s : Data) (ref : Nat) :
    (s.finishSend .assistant ref).operator = s.operator := by
  by_cases h : (s.get .assistant).activeSend = some ref <;> simp [Data.finishSend, h, Data.put]

/-- assistant を対象とする会話操作。 -/
def assistantLocalEvent : Event → Prop
  | .inputAccepted .assistant _ | .turnStarted .assistant _ | .turnReturned .assistant _ _
  | .recordRead .assistant _ | .readFailed .assistant | .conversationResumed .assistant _
  | .resumeFailed .assistant | .flushSucceeded .assistant _ | .flushFailed .assistant => True
  | _ => False

/-- assistant 操作は operator の局所状態・Queue・論理対応を変更しない。 -/
theorem assistant_event_preserves_operator {p s t e} (step : Step p s e t) (focused : assistantLocalEvent e) :
    t.data.operator = s.data.operator ∧ t.operator = s.operator ∧
    t.operatorIdentity = s.operatorIdentity ∧ t.operatorPending = s.operatorPending ∧
    t.operatorSuccess = s.operatorSuccess := by
  cases step <;> (try cases ‹Role›) <;>
    simp_all [assistantLocalEvent, State.setSuccess, State.setPending, State.put,
      reflect_assistant_operator, finish_assistant_operator, Data.startSend, Data.put, Data.get, Data.modifyDurable]

/-- operator の成功 flush は独立した assistant の transcript を変えない。 -/
theorem operator_flush_preserves_assistant {p s t h}
    (aligned : s.data.Aligned s.operatorIdentity s.assistantIdentity)
    (step : Step p s (.flushSucceeded .operator h) t) :
    t.data.durable.transcripts s.assistantIdentity = s.data.durable.transcripts s.assistantIdentity := by
  cases step with
  | flush r v phase live =>
      have same : h.conversation = s.operatorIdentity := aligned.2.2.2.2.2.1 h live
      have ne : s.assistantIdentity ≠ h.conversation := by rw [same]; exact Ne.symm aligned.1
      simp [Data.modifyDurable, Data.put, update, ne]

/-- assistant の成功 flush は独立した operator の transcript を変えない。 -/
theorem assistant_flush_preserves_operator {p s t h}
    (aligned : s.data.Aligned s.operatorIdentity s.assistantIdentity)
    (step : Step p s (.flushSucceeded .assistant h) t) :
    t.data.durable.transcripts s.operatorIdentity = s.data.durable.transcripts s.operatorIdentity := by
  cases step with
  | flush r v phase live =>
      have same : h.conversation = s.assistantIdentity := aligned.2.2.2.2.2.2 h live
      have ne : s.operatorIdentity ≠ h.conversation := by rw [same]; exact aligned.1
      simp [Data.modifyDurable, Data.put, update, ne]

/-- operator の失敗 flush も assistant の transcript を変更しない。 -/
theorem operator_failed_flush_preserves_assistant {p s t}
    (aligned : s.data.Aligned s.operatorIdentity s.assistantIdentity)
    (step : Step p s (.flushFailed .operator) t) :
    t.data.durable.transcripts s.assistantIdentity = s.data.durable.transcripts s.assistantIdentity := by
  cases step with
  | flushFailure r remaining key phase target =>
      obtain ⟨v, live, conv⟩ := target
      have same : v.conversation = s.operatorIdentity := aligned.2.2.2.2.2.1 v live
      have ne : s.assistantIdentity ≠ key := by rw [← conv, same]; exact Ne.symm aligned.1
      simp [Data.modifyDurable, Data.put, update, ne]

/-- assistant の失敗 flush も operator の transcript を変更しない。 -/
theorem assistant_failed_flush_preserves_operator {p s t}
    (aligned : s.data.Aligned s.operatorIdentity s.assistantIdentity)
    (step : Step p s (.flushFailed .assistant) t) :
    t.data.durable.transcripts s.operatorIdentity = s.data.durable.transcripts s.operatorIdentity := by
  cases step with
  | flushFailure r remaining key phase target =>
      obtain ⟨v, live, conv⟩ := target
      have same : v.conversation = s.assistantIdentity := aligned.2.2.2.2.2.2 v live
      have ne : s.operatorIdentity ≠ key := by rw [← conv, same]; exact aligned.1
      simp [Data.modifyDurable, Data.put, update, ne]

/-- 同じ live の発行から、返却・資源停止・復元を挟まず対応を保つ出来事。 -/
def keepsLiveOrigin (e : Event) (r : Role) : Prop :=
  preservesOrigin e r ∧ e ≠ .activitiesStopped ∧ e ≠ .restart ∧
    (∀ h, e ≠ .conversationResumed r h) ∧ e ≠ .resumeFailed r

/-- 上記の一段は、この process の局所 send と live を変えない。 -/
theorem live_marker_step {p s t e r} (step : Step p s e t) (allowed : keepsLiveOrigin e r) :
    (t.data.get r).activeSend = (s.data.get r).activeSend ∧
    (t.data.get r).live = (s.data.get r).live := by
  cases step <;> cases r <;> (try cases ‹Role›) <;>
    simp_all [keepsLiveOrigin, preservesOrigin, State.put, State.close, Data.startSend,
      reflect_operator_assistant, reflect_assistant_operator, finish_operator_assistant,
      finish_assistant_operator, Data.get, Data.put, Data.modifyDurable]

/-- 同じ live の対応を有限経路で保つ。 -/
theorem live_marker_run {p s t events r} (run : Run p s events t)
    (allowed : ∀ e ∈ events, keepsLiveOrigin e r) :
    (t.data.get r).activeSend = (s.data.get r).activeSend ∧
    (t.data.get r).live = (s.data.get r).live := by
  induction run with
  | nil => exact ⟨rfl, rfl⟩
  | cons step run ih =>
      have first := live_marker_step step (allowed _ (by simp))
      have rest := ih (by intro e mem; exact allowed e (by simp [mem]))
      exact ⟨rest.1.trans first.1, rest.2.trans first.2⟩

/-- 実発行から、同じ process の live と同じ prompt の対応をたどる。 -/
theorem issued_live_marker {p s mid t r ref events}
    (issue : Step p s (.turnStarted r ref) mid) (run : Run p mid events t)
    (allowed : ∀ e ∈ events, keepsLiveOrigin e r) :
    ∃ before attempt batch,
      (s.data.get r).live = some before ∧ (t.data.get r).activeSend = some ref ∧
      (t.data.get r).live = some before ∧ t.pending r = some ⟨ref, before, attempt⟩ ∧
      attempt.before = before.messages ∧ attempt.input = s.promptInput r batch := by
  have stable := live_marker_run run allowed
  have logical := pending_run run (by intro e mem; exact (allowed e mem).1)
  cases issue <;>
    refine ⟨_, _, _, by assumption, ?_, ?_, ?_, by assumption, by assumption⟩
  all_goals cases r <;> simp_all [State.pending, State.setPending, State.put, Data.startSend, Data.get, Data.put]

/-- 実発行から同一 live に続く成功では、同じ prompt の結果が live に反映される。 -/
theorem same_process_success_after_issue {p s mid beforeReturn afterReturn r ref events}
    (issue : Step p s (.turnStarted r ref) mid) (run : Run p mid events beforeReturn)
    (allowed : ∀ e ∈ events, keepsLiveOrigin e r)
    (returned : Step p beforeReturn (.turnReturned r ref .succeeded) afterReturn) :
    ∃ before after attempt batch,
      (s.data.get r).live = some before ∧
      (beforeReturn.data.get r).live = some before ∧
      (beforeReturn.data.get r).activeSend = some ref ∧
      (afterReturn.data.get r).live = some after ∧ afterReturn.success r = some (ref, after) ∧
      beforeReturn.pending r = some ⟨ref, before, attempt⟩ ∧
      attempt.before = before.messages ∧ attempt.atSettlement = after.messages ∧
      attempt.input = s.promptInput r batch ∧
      External.Runtime.AgentBoundary.PromptSpec attempt ∧
      External.Runtime.AgentBoundary.PromptSucceeded attempt := by
  obtain ⟨before, attempt, batch, startLive, localRef, localLive, origin, old, input⟩ :=
    issued_live_marker issue run allowed
  obtain ⟨before', after, attempt', call, captured, found, old', new, input', spec, success, cleared, recorded, data⟩ :=
    success_captured returned
  rw [origin] at captured
  cases captured
  have afterLive : (afterReturn.data.get r).live = some after := by
    rw [data]
    cases r <;> simp_all [Data.reflectSuccess, Data.get, Data.put]
  exact ⟨before, after, attempt, batch, startLive, localLive, localRef, afterLive, recorded, origin, old, new, input, spec, success⟩

/-- 局所 send のない状態は、同じ role の新規発行なしには局所 send を得ない。 -/
theorem marker_absent_step {p s t e r} (step : Step p s e t)
    (absent : (s.data.get r).activeSend = none)
    (noIssue : ∀ ref, e ≠ .turnStarted r ref) : (t.data.get r).activeSend = none := by
  cases step <;> cases r <;> (try cases ‹Role›) <;>
    simp_all [State.put, State.close, Data.startSend, reflect_operator_assistant,
      reflect_assistant_operator, finish_operator_assistant, finish_assistant_operator,
      Data.get, Data.put, Data.modifyDurable, Data.forget]
  all_goals simp_all [Data.finishSend, Data.get]

/-- 停止後からの有限経路でも、新規発行なしに旧 send が新 live に結び付かない。 -/
theorem marker_absent_run {p s t events r} (run : Run p s events t)
    (absent : (s.data.get r).activeSend = none)
    (noIssue : ∀ e ∈ events, ∀ ref, e ≠ .turnStarted r ref) :
    (t.data.get r).activeSend = none := by
  induction run with
  | nil => exact absent
  | cons step run ih =>
      have first := marker_absent_step step absent (noIssue _ (by simp))
      exact ih first (by intro e mem ref; exact noIssue e (by simp [mem]) ref)

/-- 資源停止は process-local な対応を消すが、論理的な旧 send の終結を意味しない。 -/
theorem stop_clears_marker {p s t} (step : Step p s .activitiesStopped t) :
    t.data.operator.activeSend = none ∧ t.data.assistant.activeSend = none := by
  cases step
  exact ⟨rfl, rfl⟩

/-- 開始からの有限経路を通じ、二会話の論理同一性と各参照の対応は保たれる。 -/
theorem aligned_run (p : Role → Q.Policy) {s t : State} {events}
    (initial : Initial p s) (run : Run p s events t) :
    t.data.Aligned t.operatorIdentity t.assistantIdentity := by
  have preserve {s t : State} {events} (run : Run p s events t)
      (aligned : s.data.Aligned s.operatorIdentity s.assistantIdentity) :
      t.data.Aligned t.operatorIdentity t.assistantIdentity := by
    induction run with
    | nil => exact aligned
    | cons step _ ih => exact ih (aligned_step p step aligned)
  exact preserve run initial.2.2.2.1

end OperatorAgent.Core.ShutdownResume
