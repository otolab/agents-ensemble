import OperatorAgent.ShutdownResume.Vocabulary

/-! # OperatorAgent の停止・次回再開：独立した利用側外形

ADR 0031 の継続終了と現行 CLI の明示選択・切断・新規を起点とする。
ADR 0105 の二会話を個別に観測するが、現行 runner の二会話実装を主張しない。
保存対象の組を一括更新せず、記録・読取・復元・実行条件を分ける。

`unsettled` は現在プログラムが読める永続台帳ではなく、発行の安全性を記述する
論理観測である。停止後にも過去の状態を推測せず、新規発行には同じ会話の
未終結ゼロ・previous 非 failed・復元された会話を必要とする。
子やその組からこの外形を定義しない。期限内の成功や通知到達は保証しない。 -/
namespace OperatorAgent.ShutdownResume

open OperatorAgent.Harness

/-- 論理的な発行状況。次回 process に渡される材料ではない。 -/
structure TurnObservation where
  /-- 保存形式や具体 provider ID ではない、その Queue の論理会話。 -/
  identity : Nat
  previous : Previous
  unsettled : Nat → Prop
  stopped : Bool
  /-- 対象 send と論理 prompt 内容の対応。読み出せる永続台帳ではない。 -/
  inputs : Nat → Option Nat
  /-- 実発行に結ばれた単一未終結の論理的な起点。次回が読む保存材料ではない。 -/
  origin : Option (Nat × History)
  /-- 直近の通常成功の論理履歴。次回の process が読める保存材料ではない。 -/
  lastSuccess : Option (Nat × History)

/-- 親に見せる保存・状態と、各会話の発行状況。 -/
structure View where
  data : Data
  operator : TurnObservation
  assistant : TurnObservation

/-- 会話別の発行状況。 -/
def View.turn (s : View) : Role → TurnObservation
  | .operator => s.operator
  | .assistant => s.assistant

/-- 一会話の論理観測を更新する。 -/
def View.putTurn (s : View) (r : Role) (v : TurnObservation) : View :=
  match r with
  | .operator => { s with operator := v }
  | .assistant => { s with assistant := v }

/-- 新しい会話の空の発行状況。前の会話の対象を新しい対象へ移さない。 -/
def freshTurn (identity : Nat) : TurnObservation := ⟨identity, .unknown, fun _ => False, false, fun _ => none, none, none⟩

/-- 異なる会話は同じ一段で更新しない。 -/
def OtherTurnUnchanged (s t : View) (r : Role) : Prop :=
  ∀ other, other ≠ r → t.turn other = s.turn other

/-- 観測開始は稼働中の場を選ぶ。会話の過去は空と仮定しない。 -/
def Initial (s : View) : Prop :=
  s.data.phase = .running ∧ s.data.Aligned s.operator.identity s.assistant.identity ∧
    s.operator.origin = none ∧ s.assistant.origin = none ∧
    s.data.operator.activeSend = none ∧ s.data.assistant.activeSend = none

/--
対象となる一段。成功や失敗の作用はそれぞれ明示し、silent へ消さない。
発行・返却は独立した観測条件を要求する。その他の Harness 操作の詳細や外部
通知の到達、任意過去の復元はこの slice の対象外である。
-/
inductive Step : View → Event → View → Prop where
  | accept (s : View) (r : Role) (input : Nat)
      (running : s.data.phase = .running) (live : (s.data.get r).live.isSome = true) :
      Step s (.inputAccepted r input) s
  | issue (s t : View) (r : Role) (send : Nat) (before : History)
      (running : s.data.phase = .running) (live : (s.data.get r).live = some before)
      (notStopped : (s.turn r).stopped = false) (previous : (s.turn r).previous ≠ .failed)
      (empty : ∀ old, ¬ (s.turn r).unsettled old)
      (sameData : t.data = s.data.startSend r send) (other : OtherTurnUnchanged s t r)
      (sameIdentity : (t.turn r).identity = (s.turn r).identity)
      (samePrevious : (t.turn r).previous = (s.turn r).previous)
      (sameStopped : (t.turn r).stopped = (s.turn r).stopped)
      (freshInput : (s.turn r).inputs send = none)
      (issuedInput : ∃ input, (t.turn r).inputs send = some input)
      (otherInputs : ∀ old, old ≠ send → (t.turn r).inputs old = (s.turn r).inputs old)
      (origin : (t.turn r).origin = some (send, before))
      (sameSuccess : (t.turn r).lastSuccess = (s.turn r).lastSuccess)
      (active : (t.turn r).unsettled send) :
      Step s (.turnStarted r send) t
  | returned (s t : View) (r : Role) (send : Nat) (result : SendResult)
      (before : (s.turn r).unsettled send) (after : ¬ (t.turn r).unsettled send)
      (others : ∀ old, old ≠ send → ((t.turn r).unsettled old ↔ (s.turn r).unsettled old))
      (unknown : result = .unknown → (t.turn r).previous = .failed)
      (sameStopped : (t.turn r).stopped = (s.turn r).stopped)
      (notSuccess : result ≠ .succeeded)
      (sameData : t.data = s.data.finishSend r send) (other : OtherTurnUnchanged s t r)
      (sameIdentity : (t.turn r).identity = (s.turn r).identity)
      (sameInputs : (t.turn r).inputs = (s.turn r).inputs)
      (cleared : (t.turn r).origin = none)
      (sameSuccess : (t.turn r).lastSuccess = (s.turn r).lastSuccess) :
      Step s (.turnReturned r send result) t
  | returnedSuccess (s t : View) (r : Role) (send input response : Nat)
      (before after : History) (leading middle suffix : List Nat)
      (origin : (s.turn r).origin = some (send, before))
      (target : (s.turn r).inputs send = some input)
      (sameConversation : after.conversation = before.conversation)
      (sameBranch : after.branch = before.branch)
      (added : after.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix)
      (beforeActive : (s.turn r).unsettled send) (afterInactive : ¬ (t.turn r).unsettled send)
      (others : ∀ old, old ≠ send → ((t.turn r).unsettled old ↔ (s.turn r).unsettled old))
      (sameStopped : (t.turn r).stopped = (s.turn r).stopped)
      (sameData : t.data = s.data.reflectSuccess r send before after)
      (other : OtherTurnUnchanged s t r) (sameIdentity : (t.turn r).identity = (s.turn r).identity)
      (sameInputs : (t.turn r).inputs = (s.turn r).inputs)
      (cleared : (t.turn r).origin = none)
      (recorded : (t.turn r).lastSuccess = some (send, after))
      (activeLive : (s.data.get r).activeSend = some send)
      (currentLive : (s.data.get r).live = some before) :
      Step s (.turnReturned r send .succeeded) t
  | acceptStop (s : View) (h : s.data.phase = .running) :
      Step s .stopAccepted { s with data := { s.data with phase := .stopping } }
  | flush (s : View) (r : Role) (v : History) (h : s.data.phase = .stopping)
      (live : (s.data.get r).live = some v) :
      Step s (.flushSucceeded r v)
        { s with data := (s.data.put r { s.data.get r with saveResult := .succeeded }).modifyDurable (fun d => { d with transcripts := update d.transcripts v.conversation (some v) }) }
  | flushFailure (s : View) (r : Role) (remaining : Option History)
      (key : Nat) (h : s.data.phase = .stopping)
      (target : ∃ v, (s.data.get r).live = some v ∧ v.conversation = key) :
      Step s (.flushFailed r)
        { s with data := (s.data.put r { s.data.get r with saveResult := .failed }).modifyDurable (fun d => { d with transcripts := update d.transcripts key remaining }) }
  | stop (s : View) (h : s.data.phase = .stopping) :
      Step s .activitiesStopped { s with data := { s.data.forget with phase := .stopped } }
  | restart (s : View) (h : s.data.phase = .stopped) :
      Step s .restart { s with data := { s.data.forget with phase := .starting } }
  | read (s : View) (r : Role) (key : Nat) (h : s.data.phase = .starting)
      (stored : s.data.key r = some key) :
      Step s (.recordRead r key)
        { s with data := s.data.put r { s.data.get r with loadedKey := some key } }
  | readFailure (s : View) (r : Role) (h : s.data.phase = .starting) :
      Step s (.readFailed r)
        (({ s with data := s.data.put r { s.data.get r with notice := true } }).putTurn r
          { s.turn r with stopped := true })
  | resume (s : View) (r : Role) (v : History) (h : s.data.phase = .starting)
      (key : (s.data.get r).loadedKey = some v.conversation)
      (stored : s.data.durable.transcripts v.conversation = some v)
      (notStopped : (s.turn r).stopped = false) :
      Step s (.conversationResumed r v)
        { s with data := s.data.put r { s.data.get r with live := some v } }
  | resumeFailure (s : View) (r : Role) (h : s.data.phase = .starting) :
      Step s (.resumeFailed r)
        (({ s with data := s.data.put r { s.data.get r with live := none, notice := true } }).putTurn r
          { s.turn r with stopped := true })
  | run (s : View) (h : s.data.phase = .starting) :
      Step s .running { s with data := { s.data with phase := .running } }
  | threadRead (s : View) (value : Nat) (h : s.data.phase = .starting)
      (stored : s.data.durable.thread = some value) :
      Step s (.threadRead value) { s with data := { s.data with threadRead := some value } }
  | replay (s : View) (report : Nat) (h : s.data.phase = .running)
      (pending : s.data.durable.pendingReport = some report) :
      Step s (.reportReplayed report) { s with data := { s.data with replayed := some report } }
  | select (s : View) (id key : Nat) (h : s.data.phase = .starting)
      (selected : s.data.selected = id) (existsRecord : s.data.durable.records id = some key) :
      Step s (.selectConversation id) s
  | selectFailure (s : View) (id : Nat) (h : s.data.phase = .starting)
      (missing : s.data.durable.records id = none) : Step s (.selectFailed id) s
  | exit (s : View) (h : s.data.phase = .running) :
      Step s .exitConversation
        { s with data := ({ s.data with phase := .stopping }).modifyDurable (fun d => { d with records := update d.records s.data.selected none }) }
  | new (s : View) (id key : Nat) (v : History) (h : s.data.phase = .starting)
      (fresh : s.data.durable.records id = none)
      (freshKey : ∀ old, s.data.durable.records old ≠ some key)
      (freshAssistant : s.data.durable.assistantKey ≠ some key)
      (separate : key ≠ s.assistant.identity)
      (freshTranscript : s.data.durable.transcripts key = none) (same : v.conversation = key) :
      Step s (.newConversation id key v)
        (({ s with data := (({ s.data with selected := id }).put .operator { live := some v }).modifyDurable (fun d => { d with records := update d.records id (some key) }) }).putTurn .operator (freshTurn key))
  | silent (s : View) : Step s .silent s

/-- 同じ可視出来事列を保つ有限経路。 -/
inductive Run : View → List Event → View → Prop where
  | nil (s : View) : Run s [] s
  | cons {s t u event events} : Step s event t → Run t events u → Run s (event :: events) u

/-- 親外形の発行は未終結ゼロ・非 failed を要し、同じ対象を未終結にする。 -/
theorem issue_safety {s t : View} {r send} (step : Step s (.turnStarted r send) t) :
    (∀ old, ¬ (s.turn r).unsettled old) ∧ (s.turn r).previous ≠ .failed ∧
      (t.turn r).unsettled send := by
  cases step
  exact ⟨by assumption, by assumption, by assumption⟩

/-- 親の通常成功返却は、同一対象の未終結・入力・順序付き入出力と終結を伴う。 -/
theorem success_inversion {s t : View} {r send}
    (step : Step s (.turnReturned r send .succeeded) t) :
    ∃ input response before after leading middle suffix,
      (s.turn r).unsettled send ∧ ¬ (t.turn r).unsettled send ∧
      (s.turn r).inputs send = some input ∧
      (s.turn r).origin = some (send, before) ∧ (t.turn r).origin = none ∧
      (t.turn r).lastSuccess = some (send, after) ∧
      after.conversation = before.conversation ∧ after.branch = before.branch ∧
      after.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix ∧
      t.data = s.data.reflectSuccess r send before after := by
  cases step
  · contradiction
  · exact ⟨_, _, _, _, _, _, _, by assumption, by assumption, by assumption, by assumption,
      by assumption, by assumption, by assumption, by assumption, by assumption, by assumption⟩

/-- 全通常成功は元 send と現 live の対応を持ち、その live を成功履歴に更新する。 -/
theorem success_live {s t : View} {r ref}
    (step : Step s (.turnReturned r ref .succeeded) t) :
    ∃ before after, (s.turn r).origin = some (ref, before) ∧
      (t.turn r).lastSuccess = some (ref, after) ∧
      (s.data.get r).activeSend = some ref ∧ (s.data.get r).live = some before ∧
      (t.data.get r).live = some after := by
  cases step with
  | returned _ _ _ _ _ _ _ _ _ _ _ _ notSuccess => contradiction
  | returnedSuccess =>
      cases r <;> simp_all [Data.reflectSuccess, Data.get, Data.put]

/-- 全通常成功の同じ入力・応答を含む履歴が、保存対象の live に反映される。 -/
theorem success_live_inversion {s t : View} {r ref}
    (step : Step s (.turnReturned r ref .succeeded) t) :
    ∃ input response before after leading middle suffix,
      (s.turn r).inputs ref = some input ∧ (s.turn r).origin = some (ref, before) ∧
      (t.turn r).lastSuccess = some (ref, after) ∧
      after.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix ∧
      (s.data.get r).activeSend = some ref ∧ (s.data.get r).live = some before ∧
      (t.data.get r).live = some after := by
  obtain ⟨input, response, before, after, leading, middle, suffix, active, inactive,
    target, origin, cleared, recorded, conversation, branch, added, data⟩ := success_inversion step
  obtain ⟨before', after', origin', recorded', marker, live, afterLive⟩ := success_live step
  rw [origin] at origin'
  cases origin'
  rw [recorded] at recorded'
  cases recorded'
  exact ⟨input, response, before, after, leading, middle, suffix, target, origin, recorded, added, marker, live, afterLive⟩

/-- 通常成功は発行時から同じ履歴を必ず伸ばし、旧列のままの成功を許さない。 -/
theorem success_grows {s t : View} {r send}
    (step : Step s (.turnReturned r send .succeeded) t) :
    ∃ before after, (s.turn r).origin = some (send, before) ∧
      (t.turn r).lastSuccess = some (send, after) ∧ before.messages.length < after.messages.length := by
  obtain ⟨input, response, before, after, leading, middle, suffix, active, inactive,
    target, origin, cleared, recorded, conversation, branch, added, data⟩ := success_inversion step
  refine ⟨before, after, origin, recorded, ?_⟩
  rw [added]
  simp only [List.length_append, List.length_cons, List.length_nil]
  omega

/-- 通常成功から直後の停止受付と成功 flush へ、反映された同じ live が渡る。 -/
theorem success_flush {s t u v : View} {r ref h}
    (success : Step s (.turnReturned r ref .succeeded) t)
    (stop : Step t .stopAccepted u)
    (flush : Step u (.flushSucceeded r h) v) :
    ∃ input response before leading middle suffix,
      (s.turn r).inputs ref = some input ∧ (s.turn r).origin = some (ref, before) ∧
      h.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix ∧
      (t.data.get r).live = some h ∧ v.data.durable.transcripts h.conversation = some h := by
  obtain ⟨input, response, before, after, leading, middle, suffix, target, origin, recorded,
    adds, marker, live, reflected⟩ := success_live_inversion success
  cases stop
  cases flush
  have same : after = h := by
    cases r <;> simp_all [Data.get]
  subst h
  refine ⟨input, response, before, leading, middle, suffix, target, origin, adds, reflected, ?_⟩
  cases r <;> simp [Data.modifyDurable, Data.put, Data.get, update]

/-- 同じ保存位置の記録が残っている場合、復元はその実際の履歴を使う。 -/
theorem saved_resume {s t : View} {r saved restored}
    (step : Step s (.conversationResumed r restored) t)
    (sameKey : restored.conversation = saved.conversation)
    (stored : s.data.durable.transcripts saved.conversation = some saved) :
    restored = saved ∧ (t.data.get r).live = some saved := by
  cases step
  have same : restored = saved := by
    cases r <;> simp_all [Data.get]
  subst restored
  refine ⟨rfl, ?_⟩
  cases r <;> simp [Data.get, Data.put]

/-- 受理成功、停止受付、成功 flush と記録を保持した復元を同じ履歴で結ぶ。 -/
theorem success_flush_resume {s t u v read resumed : View} {r ref h restored}
    (success : Step s (.turnReturned r ref .succeeded) t)
    (stop : Step t .stopAccepted u)
    (flush : Step u (.flushSucceeded r h) v)
    (retained : read.data.durable.transcripts h.conversation = v.data.durable.transcripts h.conversation)
    (resume : Step read (.conversationResumed r restored) resumed)
    (sameKey : restored.conversation = h.conversation) :
    ∃ input response before leading middle suffix,
      (s.turn r).inputs ref = some input ∧ (s.turn r).origin = some (ref, before) ∧
      h.messages = before.messages ++ leading ++ [input] ++ middle ++ [response] ++ suffix ∧
      (t.data.get r).live = some h ∧ v.data.durable.transcripts h.conversation = some h ∧
      restored = h ∧ (resumed.data.get r).live = some h := by
  obtain ⟨input, response, before, leading, middle, suffix, target, origin, adds, live, stored⟩ :=
    success_flush success stop flush
  have retainedStored : read.data.durable.transcripts h.conversation = some h := retained.trans stored
  obtain ⟨same, resumedLive⟩ := saved_resume resume sameKey retainedStored
  exact ⟨input, response, before, leading, middle, suffix, target, origin, adds, live, stored, same, resumedLive⟩

end OperatorAgent.ShutdownResume
