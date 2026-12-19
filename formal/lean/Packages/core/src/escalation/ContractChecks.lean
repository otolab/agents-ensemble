import «core».src.escalation.Contract

/-! 分類を仮に与え、部分モデルの分岐を局所的に確かめる。
分類と生の文字列との対応や TS 実装との一致を検査するものではない。 -/
namespace EscalationAnswerContractChecks
open EscalationAnswerContract

#guard interpretAssent (fun _ => ⟨true, false, false⟩) "" == .known .yes
#guard interpretAssent (fun _ => ⟨false, true, false⟩) "" == .known .no
#guard interpretAssent (fun _ => ⟨false, false, true⟩) "" == .known .unclear
#guard interpretAssent (fun _ => ⟨true, true, false⟩) "" == .unmodeled

/-- モデルの位置から ID を取り出せることを検査するための例。 -/
def choices : List Choice := [⟨"first", "one"⟩, ⟨"second", "two"⟩]

#guard interpretChoice (fun _ _ => .label 1) "" choices == .known (some "second")
#guard interpretChoice (fun _ _ => .ambiguousId) "" choices == .known none
#guard interpretChoice (fun _ _ => .unknown) "" choices == .unmodeled
#guard interpretChoice (fun _ _ => .position 2) "" choices == .unmodeled

end EscalationAnswerContractChecks
