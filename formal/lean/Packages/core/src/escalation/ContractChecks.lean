import «core».src.escalation.Contract

/-! 生入力によるモデル内の有限例。既存 TS テストと同じ入力の例と、モデルの
一般化・未モデル化を確かめる例を分ける。TS との全域一致は示さない。 -/
namespace EscalationAnswerContractChecks
open EscalationAnswerContract

/-- 既存 TS テストの 3 選択肢。 -/
def choices : List Choice :=
  [⟨"A", "Ship now"⟩, ⟨"B", "Wait for review"⟩, ⟨"C", "Cancel"⟩]

-- 既存 `yes-no-assent.test.ts` と同じ生入力・期待値。
#guard interpretAssent "OK." == .known .yes
#guard interpretAssent "okです。" == .known .yes
#guard interpretAssent "no thanks" == .known .no
#guard interpretAssent "どちらとも言えません" == .known .unclear
#guard interpretChoice "2" choices == .known (some "B")
#guard interpretChoice "Wait for review." choices == .known (some "B")
#guard interpretChoice "unknown" choices == .known none
#guard interpretChoice "Keep" [⟨"A", "Keep"⟩, ⟨"B", "Keep"⟩] == .known none
#guard interpretChoice "A" [⟨"A", "Ship now"⟩, ⟨"a.", "Ship later"⟩] == .known none

-- モデルの仮説・未モデル化を調べる例。対応する既存 TS テストはない。
#guard interpretAssent "YES。" == .known .yes
#guard interpretAssent "👍" == .unmodeled
#guard interpretChoice "0" choices == .unmodeled
#guard interpretChoice "2" [⟨"2", "first"⟩, ⟨"B", "second"⟩] == .unmodeled

end EscalationAnswerContractChecks
