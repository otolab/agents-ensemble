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

-- 版1bの仮説・未モデル化を調べる例。対応する既存 TS テストはない。
#guard interpretAssent "YES。" == .known .yes
#guard interpretAssent "👍" == .unmodeled

-- 差の記録は 58db1af5 と Issue #1311 に残す。現行挙動であり理想の裁定ではない。
#guard interpretAssent "了解待ち" == .known .unclear
#guard interpretAssent "了解ですが拒否します" == .known .no
#guard interpretAssent "no more" == .known .unclear
#guard interpretAssent "okay" == .known .yes
#guard interpretAssent "は。い" == .known .yes
#guard interpretAssent "は・い" == .known .yes
#guard interpretAssent "ＹＥＳ" == .known .yes
#guard interpretChoice "AB" [⟨"A-B", "x"⟩] == .known (some "A-B")
#guard interpretChoice "" [⟨"", "x"⟩] == .known none
#guard interpretChoice "A-B" [⟨"AB", "x"⟩] == .known (some "AB")
#guard interpretChoice "A B" [⟨"AB", "x"⟩] == .known (some "AB")
#guard interpretChoice "が" [⟨"が", "x"⟩] == .known (some "が")
#guard interpretChoice "-2" [⟨"A", "x"⟩, ⟨"B", "y"⟩] == .known (some "B")
#guard interpretChoice "ｶﾞ" [⟨"ガ", "x"⟩] == .known (some "ガ")
#guard interpretChoice "①" [⟨"1", "x"⟩] == .known (some "1")
-- その他の半角かな・未対応の結合は非選択や不明ではなく未モデル化。
#guard interpretChoice "ｻﾞ" [⟨"ザ", "x"⟩] == .unmodeled
#guard interpretAssent "か゚" == .unmodeled

-- コード読解で広げた優先順位・無効番号。TS 側は
-- `yes-no-assent-contract-alignment.test.ts / choice priority and number` と並記。
#guard interpretChoice "2" [⟨"2", "first"⟩, ⟨"B", "second"⟩] == .known (some "2")
#guard interpretChoice "2" [⟨"2", "first"⟩, ⟨"B", "second"⟩] != .known (some "B")
#guard interpretChoice "2" [⟨"A", "2"⟩, ⟨"B", "second"⟩] == .known (some "A")
#guard interpretChoice "a" [⟨"A", "a"⟩, ⟨"a.", "other"⟩] == .known none
#guard interpretChoice "2" [⟨"A", "2"⟩, ⟨"B", "2"⟩] == .known none
#guard interpretChoice "0" choices == .known none
#guard interpretChoice "01" choices == .known none
#guard interpretChoice "4" choices == .known none

end EscalationAnswerContractChecks
