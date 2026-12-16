import Ensemble.Shutdown.Interface

/-! # shutdown 条件の例示 relation と有限履歴

この relation は性質が空虚でないことを調べるための例であり、現行 runtime の遷移ではない。
一つの attempt に限り、実際の根拠の取得や provider の動作は表さない。
-/
namespace Ensemble.Flow.Shutdown.Examples

/-- 例示 view における実開始と未実行の整合条件。 -/
def Valid (s : View) : Prop := s.started = true → s.judgment ≠ .notInvoked

/-- 例示 relation の各事象による view の更新。 -/
def next (s : View) : Event → View
  | .select => { s with selected := true }
  | .sendStarted => { s with started := true }
  | .shutdownRequest => { s with shutdownRequested := true }
  | .waitInterrupted => { s with waitEnded := true, judgment := .unknown }
  | .evidence j => { s with judgment := j }
  | .lateObservation _ => s

/-- 更新後が整合する一段のみを許す例示 relation。根拠の真実性は検証しない。 -/
def ExampleStep (s : View) (e : Event) (t : View) : Prop :=
  t = next s e ∧ Valid t ∧
    (match e with | .lateObservation _ => s.waitEnded = true | _ => True)

/-- 具体的な一段を有限例で判定できる。 -/
instance (s : View) (e : Event) (t : View) : Decidable (ExampleStep s e t) := by
  unfold ExampleStep Valid
  cases e <;> infer_instance

/-- 例示 relation は shutdown の上部条件を満たす。runtime の適合は示さない。 -/
theorem exampleSafety : ShutdownSafety ExampleStep := by
  unfold ShutdownSafety StartNeedsStartEvent StartFactPreserved JudgmentNeedsEvidence
    StartExcludesNotInvoked RequestPreservesFacts LateObservationPreservesJudgment
  constructor
  · intro s e t h hs ht
    rcases h with ⟨rfl, _⟩
    cases e <;> simp_all [next]
  constructor
  · intro s e t h hs
    rcases h with ⟨rfl, _⟩
    cases e <;> simp_all [next]
  constructor
  · intro s e t h hu hc
    rcases h with ⟨rfl, _⟩
    cases e <;> simp_all [next]
  constructor
  · intro s e t h hs
    exact h.2.1 hs
  constructor
  · intro s t h
    rcases h with ⟨rfl, _⟩
    simp [next]
  · intro s t result h
    rcases h with ⟨rfl, _, ended⟩
    exact ⟨ended, rfl, rfl⟩

/-- 未選択・未開始・結果不明から始める。 -/
def initial : View := ⟨false, false, false, false, .unknown⟩
/-- 一項目を選択した view。 -/
def selected : View := next initial .select
/-- 選択後に実 send を開始した view。 -/
def started : View := next selected .sendStarted
/-- 開始後に shutdown が要求された view。 -/
def requestedAfterStart : View := next started .shutdownRequest
/-- 待機を打ち切り、結果不明で終端した view。 -/
def interrupted : View := next requestedAfterStart .waitInterrupted
/-- 開始前に shutdown が要求された view。 -/
def requestedBeforeStart : View := next selected .shutdownRequest
/-- 要求後に実 send が開始された view。 -/
def startedAfterRequest : View := next requestedBeforeStart .sendStarted
/-- 完了の根拠を受けた view。 -/
def completed : View := next started (.evidence .completed)

/-- 通常の選択・実開始・根拠に基づく完了の有限例。外部配送の成功は示さない。 -/
theorem normalWitness : Run ExampleStep initial [.select, .sendStarted, .evidence .completed] completed := by
  apply Run.cons (u := selected)
  · decide
  apply Run.cons (u := started)
  · decide
  apply Run.cons (u := completed)
  · decide
  exact Run.nil _

/-- 選択だけで止まる有限例。選択を実開始に読み替えない。 -/
theorem selectionOnlyWitness :
    Run ExampleStep initial [.select, .shutdownRequest] requestedBeforeStart ∧
      requestedBeforeStart.started = false := by
  constructor
  · apply Run.cons (u := selected)
    · decide
    apply Run.cons (u := requestedBeforeStart)
    · decide
    exact Run.nil _
  · decide

/-- 開始・要求・待機打切りの後、遅延結果を観測しても判断は unknown のままの有限例。 -/
theorem lateObservationWitness :
    Run ExampleStep initial
      [.select, .sendStarted, .shutdownRequest, .waitInterrupted, .lateObservation .completed]
      interrupted ∧ interrupted.waitEnded = true ∧ interrupted.judgment = .unknown := by
  constructor
  · apply Run.cons (u := selected)
    · decide
    apply Run.cons (u := started)
    · decide
    apply Run.cons (u := requestedAfterStart)
    · decide
    apply Run.cons (u := interrupted)
    · decide
    apply Run.cons (u := interrupted)
    · decide
    exact Run.nil _
  · decide

/-- 要求後に実開始が起きる競合の有限例。新規開始禁止の境界は決めない。 -/
theorem startAfterRequestWitness :
    Run ExampleStep initial [.select, .shutdownRequest, .sendStarted] startedAfterRequest ∧
      startedAfterRequest.started = true := by
  constructor
  · apply Run.cons (u := selected)
    · decide
    apply Run.cons (u := requestedBeforeStart)
    · decide
    apply Run.cons (u := startedAfterRequest)
    · decide
    exact Run.nil _
  · decide

/-- 開始を記録した attempt は任意の有限履歴の後も開始済みのまま。取消しの成否は扱わない。 -/
theorem startedAcrossRun (step : Transition) (safe : ShutdownSafety step)
    {s t : View} {events : List Event} (run : Run step s events t)
    (started : s.started = true) : t.started = true := by
  induction run with
  | nil _ => exact started
  | cons first _ ih => exact ih (safe.2.1 _ _ _ first started)

/-- 根拠なしの未実行判断を導く遷移は、上部条件に反する。 -/
theorem unsupportedNotInvokedRejected (step : Transition) (safe : ShutdownSafety step) :
    ¬ step initial .shutdownRequest { initial with judgment := .notInvoked } := by
  intro h
  have evidence := safe.2.2.1 initial .shutdownRequest _ h (by decide) (by decide)
  cases evidence

/-- 根拠を表さない事象だけで unknown から確定判断に変える遷移は、上部条件に反する。 -/
theorem unsupportedJudgmentRejected (step : Transition) (safe : ShutdownSafety step)
    (s t : View) (e : Event) (j : Judgment)
    (unknown : s.judgment = .unknown) (confirmed : j ≠ .unknown)
    (changed : t.judgment = j) (noEvidence : e ≠ .evidence j) : ¬ step s e t := by
  intro h
  apply noEvidence
  have different : t.judgment ≠ s.judgment := by rw [changed, unknown]; exact confirmed
  have nonunknown : t.judgment ≠ .unknown := by rw [changed]; exact confirmed
  simpa [changed] using safe.2.2.1 s e t h nonunknown different

/-- 実開始の記録を残したまま、未実行と判断する遷移は上部条件に反する。 -/
theorem startedNotInvokedRejected (step : Transition) (safe : ShutdownSafety step)
    (s t : View) (e : Event) (started : t.started = true)
    (notInvoked : t.judgment = .notInvoked) : ¬ step s e t := by
  intro h
  exact (safe.2.2.2.1 s e t h started) notInvoked

/-- 終端後の観測だけで判断を変える遷移は、上部条件に反する。 -/
theorem lateOverwriteRejected (step : Transition) (safe : ShutdownSafety step)
    (s t : View) (result : Judgment) (changed : t.judgment ≠ s.judgment) :
    ¬ step s (.lateObservation result) t := by
  intro h
  exact changed (safe.2.2.2.2.2 s t result h).2.2

/-- 選択だけで実開始に変える遷移は、上部条件に反する。 -/
theorem selectionAsStartRejected (step : Transition) (safe : ShutdownSafety step) :
    ¬ step initial .select { initial with selected := true, started := true } := by
  intro h
  have start := safe.1 initial .select _ h (by decide) (by decide)
  cases start

end Ensemble.Flow.Shutdown.Examples
