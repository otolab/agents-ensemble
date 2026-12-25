import Ensemble.NormalShutdownResume.Vocabulary

/-! # 会話記録の外形

読み書きは鍵を指定した個別操作であり、どの席が選択中かや live の存在を要求しない。
書込み失敗時の実残存値は結果として観測し、成功・失敗必達は述べない。 -/
namespace Ensemble.Core.NormalShutdownResume.Records

open Ensemble.NormalShutdownResume

/-- session を鍵とする実際に残った会話記録。 -/
structure State where
  transcripts : Session → Option History

/-- 各 record は空でも過去を含んでもよい。 -/
def Initial (_s : State) : Prop := True

/-- 一鍵の成功・失敗書込みまたは read の結果。 -/
inductive Event where
  | writeOk (key : Session) (history : History)
  | writeFail (key : Session) (remaining : Option History)
  | read (key : Session) (result : Option History)
  deriving DecidableEq, Repr

/-- record 部品だけの一段。read は格納済みの値を返し、書込みは対象鍵だけ更新する。 -/
inductive Step : State → Event → State → Prop where
  | writeOk (s : State) (key : Session) (history : History) :
      Step s (.writeOk key history) ⟨update s.transcripts key (some history)⟩
  | writeFail (s : State) (key : Session) (remaining : Option History) :
      Step s (.writeFail key remaining) ⟨update s.transcripts key remaining⟩
  | read (s : State) (key : Session) : Step s (.read key (s.transcripts key)) s

/-- 成功書込みは対象鍵に指定値を残す。 -/
theorem write_ok_value {s t : State} {key : Session} {history : History}
    (step : Step s (.writeOk key history) t) : t.transcripts key = some history := by
  cases step
  simp [update]

/-- 成功書込み後の写像は指定鍵だけを更新した結果である。 -/
theorem write_ok_effect {s t : State} {key : Session} {history : History}
    (step : Step s (.writeOk key history) t) :
    t.transcripts = update s.transcripts key (some history) := by
  cases step
  rfl

/-- 失敗書込みは実際に観測された残存値だけを対象鍵へ反映する。 -/
theorem write_fail_effect {s t : State} {key : Session} {remaining : Option History}
    (step : Step s (.writeFail key remaining) t) :
    t.transcripts = update s.transcripts key remaining := by
  cases step
  rfl

/-- 成功書込みは別鍵を変えない。 -/
theorem write_ok_other {s t : State} {key other : Session} {history : History}
    (step : Step s (.writeOk key history) t) (different : other ≠ key) :
    t.transcripts other = s.transcripts other := by
  cases step
  simp [update, different]

/-- read の値はその時点で残っている記録に一致する。 -/
theorem read_value {s t : State} {key : Session} {result : Option History}
    (step : Step s (.read key result) t) : result = s.transcripts key ∧ t = s := by
  cases step
  exact ⟨rfl, rfl⟩

/-- 書込み失敗で旧値が残る可能性と、消失する可能性の両方がある。 -/
theorem failure_old_or_absent (s : State) (key : Session) :
    (∃ t, Step s (.writeFail key (s.transcripts key)) t ∧ t.transcripts key = s.transcripts key) ∧
    (∃ t, Step s (.writeFail key none) t ∧ t.transcripts key = none) := by
  constructor
  · refine ⟨_, .writeFail s key (s.transcripts key), ?_⟩
    simp [update]
  · refine ⟨_, .writeFail s key none, ?_⟩
    simp [update]

end Ensemble.Core.NormalShutdownResume.Records
