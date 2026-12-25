import Ensemble.SessionResume.Interface

/-! # 停止・復元の性質に対する一つの例示モデル

上層条件を満たす抽象 relation と有限実行を示す。実装、保存や環境の成功を証明しない。
観測しただけの旧 send result はこの例では state を変えない。同じ旧 attempt に関する根拠として
照合できる場合は別の `sendEvidence` で表し、その入手を保証しない。
-/
namespace Ensemble.ToBe.SessionResumeProof

open Ensemble.Flow.SessionResume

/-- 個別の outbox / inbox commit、根拠付き照合、権限判断を分ける例示 relation。 -/
inductive Step : Transition where
  | stop (s) : Step s .stop { s with running := false, authorized := false }
  | restore (s) (h : s.running = false) :
      Step s .restore { s with running := true, authorized := false }
  | missing (s) : Step s .observationMissing s
  | late (s key) : Step s (.lateSendResult key) s
  | evidence (s record knowledge) (h : s.send = some record) :
      Step s (.sendEvidence record.key knowledge)
        { s with send := some { record with knowledge := knowledge } }
  | commit (s outcome) (h : s.outbox = none) :
      Step s (.workerCommitted outcome) { s with outbox := some outcome }
  | handoff (s outcome) (hr : s.running = true) (h : s.outbox = some outcome) :
      Step s .handoffAccepted { s with outbox := none, inbox := some outcome }
  | reject (s) : Step s .handoffRejected s
  | authorize (s) (h : s.running = true) : Step s .authorize { s with authorized := true }
  | start (s) (hr : s.running = true) (ha : s.authorized = true) :
      Step s .start { s with authorized := false }

/-- 例示 relation の全一段について、上層の安全条件が成立する。 -/
theorem exampleSafety : ResumeSafety Step := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro s e t outcome h old notYet
    cases h <;> simp_all
  · constructor
    · intro s t h
      cases h with
      | handoff s outcome hr h => exact ⟨outcome, h, rfl⟩
    · intro s t outcome h old
      cases h
      exact old
  · intro s e t record h old unknown noEvidence
    cases h with
    | evidence s recorded knowledge h =>
      have same : recorded = record := Option.some.inj (h.symm.trans old)
      subst recorded
      exact False.elim (noEvidence knowledge rfl)
    | commit s outcome h => exact old
    | handoff s outcome h => exact old
    | stop s => exact old
    | restore s h => exact old
    | missing s => exact old
    | late s key => exact old
    | reject s => exact old
    | authorize s h => exact old
    | start s hr ha => exact old
  · intro s t old current h different prior
    cases h
    exact prior
  · constructor
    · intro s t h
      cases h
      exact ⟨rfl, rfl⟩
    · constructor
      · intro s t h
        cases h
        exact ⟨rfl, rfl⟩
      · intro s t h
        cases h with
        | start s hr ha => exact ⟨hr, ha⟩
  · intro s e t h
    cases h <;> rfl
  · intro s e t h unauthorized granted
    cases h <;> simp_all

/--
上層条件を満たす任意 relation では、未許可状態から `.authorize` を含まない有限実行を経ても
権限を得ない。観測欠落、遅延旧応答、再停止を任意回含んでも成立する。
-/
theorem unauthorizedAcrossRun {step : Transition} (safety : ResumeSafety step)
    {s t : View} {events : List Event} (run : Run step s events t)
    (unauthorized : s.authorized = false) (noDecision : Event.authorize ∉ events) :
    t.authorized = false := by
  induction run with
  | nil => exact unauthorized
  | @cons s u t e es one rest ih =>
    have noHead : e ≠ .authorize := by
      intro same
      apply noDecision
      simp [same]
    have noTail : Event.authorize ∉ es := by
      intro member
      apply noDecision
      simp [member]
    have next : u.authorized = false := by
      cases h : u.authorized with
      | false => rfl
      | true => exact False.elim (noHead (safety.2.2.2.2.2.2 s e u one unauthorized h))
    exact ih next noTail

/-- 未許可から判断なしの有限実行の後には、上層の start 条件も満たせない。 -/
theorem noStartWithoutDecision {step : Transition} (safety : ResumeSafety step)
    {s t u : View} {events : List Event} (run : Run step s events t)
    (unauthorized : s.authorized = false) (noDecision : Event.authorize ∉ events)
    (start : step t .start u) : False := by
  have notGranted := unauthorizedAcrossRun safety run unauthorized noDecision
  have granted := (safety.2.2.2.2.1).2.2 t u start |>.2
  rw [notGranted] at granted
  cases granted

/-- 指摘された観測欠落による権限獲得を含む relation は、上層条件に適合しない。 -/
theorem observationGrantViolatesSafety {step : Transition} {s t : View}
    (missing : step s .observationMissing t) (before : s.authorized = false)
    (after : t.authorized = true) : ¬ ResumeSafety step := by
  intro safety
  have invalid := safety.2.2.2.2.2.2 s .observationMissing t missing before after
  cases invalid

/-- 同様に、遅延旧 send 応答だけによる権限獲得は上層条件に適合しない。 -/
theorem lateGrantViolatesSafety {step : Transition} {s t : View} {key : AttemptKey}
    (late : step s (.lateSendResult key) t) (before : s.authorized = false)
    (after : t.authorized = true) : ¬ ResumeSafety step := by
  intro safety
  have invalid := safety.2.2.2.2.2.2 s (.lateSendResult key) t late before after
  cases invalid

/-- 有限履歴の途中に同じ outcome の inbox commit が現れる。 -/
def InboxVisited (step : Transition) (s : View) (events : List Event) (outcome : Outcome) : Prop :=
  ∃ before after mid, events = before ++ after ∧ Run step s before mid ∧
    mid.inbox = some outcome

/-- 任意の有限実行で、commit 済み outcome は inbox に到達するまで outbox に残る。 -/
theorem retainedUntilInbox {step : Transition} (safe : CommittedOutcomeRetained step)
    {s t : View} {events : List Event} {outcome : Outcome}
    (run : Run step s events t) (committed : s.outbox = some outcome) :
    t.outbox = some outcome ∨ InboxVisited step s events outcome := by
  induction run with
  | nil => exact Or.inl committed
  | @cons s u t e es one rest ih =>
    by_cases already : s.inbox = some outcome
    · exact Or.inr ⟨[], e :: es, s, rfl, Run.nil s, already⟩
    · rcases safe s e u outcome one committed already with retained | delivered
      · rcases ih retained with final | ⟨before, after, mid, split, preRun, inbox⟩
        · exact Or.inl final
        · exact Or.inr ⟨e :: before, after, mid, by simp [split], Run.cons one preRun, inbox⟩
      · exact Or.inr ⟨[e], es, u, rfl, Run.cons one (Run.nil u), delivered⟩

/-- 同じ attempt の根拠がない任意の有限実行では、unknown が保たれる。 -/
theorem unknownAcrossRun {s t : View} {events : List Event} {record : SendRecord}
    (run : Run Step s events t) (old : s.send = some record)
    (unknown : record.knowledge = .unknown)
    (noEvidence : ∀ e ∈ events, ∀ k, e ≠ .sendEvidence record.key k) :
    t.send = some record := by
  induction run with
  | nil => exact old
  | @cons s u t e es one rest ih =>
    have next := exampleSafety.2.2.1 s e u record one old unknown (by
      intro k
      exact noEvidence e (by simp) k)
    exact ih next (by
      intro event member k
      exact noEvidence event (by simp [member]) k)

/-- 例示 relation では、必要なら restore してから handoff を受理する経路を選べる。 -/
theorem exampleOutcomeRecoveryPossible (initial : View) : OutcomeRecoveryPossible Step initial := by
  intro s outcome _ committed _
  cases hr : s.running with
  | true =>
    exact ⟨[.handoffAccepted], { s with outbox := none, inbox := some outcome },
      Run.cons (Step.handoff s outcome hr committed) (Run.nil _), rfl⟩
  | false =>
    let up : View := { s with running := true, authorized := false }
    let done : View := { up with outbox := none, inbox := some outcome }
    exact ⟨[.restore, .handoffAccepted], done,
      Run.cons (Step.restore s hr) (Run.cons (Step.handoff up outcome rfl committed) (Run.nil done)), rfl⟩

/-- 例で使う旧 send attempt。 -/
def oldKey : AttemptKey := ⟨1, 4⟩
/-- 例で使う新 send attempt。 -/
def newKey : AttemptKey := ⟨2, 5⟩
/-- 例で commit される旧 worker outcome。 -/
def outcome : Outcome := ⟨17, 42⟩
/-- 例の開始状態。 -/
def initial : View := ⟨7, true, true, none, none, some ⟨oldKey, .unknown⟩, some newKey, none⟩
/-- 最初の停止後。 -/
def stopped : View := { initial with running := false, authorized := false }
/-- 停止中の outbox commit 後。 -/
def committed : View := { stopped with outbox := some outcome }
/-- 一回目の復元後。 -/
def restored : View := { committed with running := true }
/-- 二回目の停止後。 -/
def stoppedAgain : View := { restored with running := false }
/-- 二回目の復元後。 -/
def restoredAgain : View := { stoppedAgain with running := true }
/-- inbox commit 後。 -/
def delivered : View := { restoredAgain with outbox := none, inbox := some outcome }
/-- 別の判断で実行権限を得た状態。 -/
def permitted : View := { delivered with authorized := true }
/-- 権限を使って開始した状態。 -/
def resumed : View := { permitted with authorized := false }

/-- 観測欠落と旧応答の後、別の判断を経た正常開始は例示 relation で可能である。 -/
theorem decisionEnablesResumeWitness :
    Run Step restored [.observationMissing, .lateSendResult oldKey, .authorize, .start] restored := by
  exact Run.cons (Step.missing restored)
    (Run.cons (Step.late restored oldKey)
      (Run.cons (Step.authorize restored rfl)
        (Run.cons (Step.start { restored with authorized := true } rfl rfl) (Run.nil restored))))

/--
停止中に旧 worker が outbox commit できる場合の一例。観測欠落、遅延旧 send、再停止、
再開、handoff、別の権限判断を通る。同じ履歴をつないだ有限 witness であり、
実環境が commit / handoff / 権限を与える保証でも #855 の全域 `RecoveryPossible` でもない。
-/
theorem conditionalResumeWitness :
    Run Step initial
      [.stop, .workerCommitted outcome, .restore, .observationMissing,
       .lateSendResult oldKey, .stop, .restore, .handoffRejected,
       .handoffAccepted, .authorize, .start] resumed := by
  apply Run.cons (Step.stop initial)
  apply Run.cons (Step.commit stopped outcome rfl)
  apply Run.cons (Step.restore committed rfl)
  apply Run.cons (Step.missing restored)
  apply Run.cons (Step.late restored oldKey)
  apply Run.cons (Step.stop restored)
  apply Run.cons (Step.restore stoppedAgain rfl)
  apply Run.cons (Step.reject restoredAgain)
  apply Run.cons (Step.handoff restoredAgain outcome rfl rfl)
  apply Run.cons (Step.authorize delivered rfl)
  apply Run.cons (Step.start permitted rfl rfl)
  exact Run.nil resumed

/-- commit 後の停止・再開と拒否を経て同じ outcome を handoff する別の有限例。 -/
theorem committedBeforeCrashWitness (s : View) (o : Outcome) (h : s.outbox = some o) :
    ∃ t, Run Step s [.stop, .restore, .handoffRejected, .handoffAccepted] t ∧
      t.inbox = some o := by
  let down : View := { s with running := false, authorized := false }
  let up : View := { down with running := true, authorized := false }
  let done : View := { up with outbox := none, inbox := some o }
  refine ⟨done, ?_, rfl⟩
  exact Run.cons (Step.stop s)
    (Run.cons (Step.restore down rfl)
      (Run.cons (Step.reject up)
        (Run.cons (Step.handoff up o rfl h) (Run.nil done))))

/-- witness の終点でも元 outcome は inbox にあり、旧 send は unknown のままである。 -/
theorem witnessFacts : resumed.inbox = some outcome ∧
    resumed.send = some ⟨oldKey, .unknown⟩ ∧ resumed.authorized = false := by
  exact ⟨rfl, rfl, rfl⟩

end Ensemble.ToBe.SessionResumeProof
