import Ensemble.Core.Wiring.InputDelivery

/-! # 属性の合成を読むための有限例

由来は例の注釈であり、上部の入力型や合成には入れない。これらは具体値の検査であって、
実装・runtime の配送、上部の詳細化や置き換えの証明ではない。 -/

namespace Ensemble.Core.Wiring.InputDelivery.Checks

/-- 例にだけ由来を添える。由来から属性を導出しない。 -/
structure Fixture where
  origin : String
  message : Message Nat Nat Nat
  deriving BEq, DecidableEq

/-- 保留中も候補になりうる、記録を前提としない入力。 -/
def immediate : Message Nat Nat Nat :=
  ⟨1, 10, none, .eligibleDuringHold, .noPrecondition⟩

/-- 異なる入力 ID でも、同じ扱いの属性を持つ入力。 -/
def anotherImmediate : Message Nat Nat Nat :=
  ⟨3, 10, none, .eligibleDuringHold, .noPrecondition⟩

/-- 同じ経路であっても、記録と現在の要求に依存し、保留には従う入力。 -/
def dependent : Message Nat Nat Nat :=
  ⟨2, 10, some 20, .deferDuringHold, .beforeHandoff⟩

/-- 別の経路から同じ属性を持つ入力が来たという例。 -/
def fromFirst : Fixture := ⟨"入口 A", immediate⟩

/-- 属性と宛先は同じで、由来だけが違う例。 -/
def fromSecond : Fixture := ⟨"入口 B", anotherImmediate⟩

/-- 最初の入口から、異なる属性を持つ入力が来たという例。 -/
def fromFirstDependent : Fixture := ⟨"入口 A", dependent⟩

/-- この例では要求 20 の現在の有効性は分からない。 -/
def unknownRequest (_ : Nat) : Validity := .unknown

/-- 保留解除後、記録済みの入力を同じ席へ渡す例。 -/
def handoffUnknown : Handoff Nat Nat Nat := ⟨10, [immediate, dependent], false, unknownRequest⟩

/-- 同じ入力を保留中に渡そうとする例。 -/
def handoffHeld : Handoff Nat Nat Nat := ⟨10, [immediate, dependent], true, unknownRequest⟩

/-- 対応する入力の記録確定。これは具体モデル内の出来事であり、実保存ではない。 -/
def committed : Event Nat Nat Nat := .recordCommitted dependent

/-- 対応する入力・席・要求についての引渡し報告。 -/
def goodReport : Report Nat Nat Nat := ⟨2, 10, some 20, .handedOff⟩

#guard fromFirst.origin != fromSecond.origin
#guard requirements [fromFirst.message] == requirements [fromSecond.message]
#guard fromFirst.origin == fromFirstDependent.origin
#guard requirements [fromFirst.message] != requirements [fromFirstDependent.message]
#guard (requirements [immediate, dependent]).holdIndependent == false
#guard (requirements [immediate, dependent]).recordsBeforeHandoff == [dependent]
#guard (requirements [immediate, dependent]).currentRequests == [20]
#guard oneDestination 10 [immediate, dependent]
#guard !(oneDestination 11 [immediate, dependent])
#guard !(oneDestination 10 ([] : List (Message Nat Nat Nat)))

/- 同じ引渡しとその前の記録を照らす。モデル内の可能性であり実配送ではない。 -/
#guard handoffConditions [committed] handoffUnknown
#guard !(handoffConditions [committed] handoffHeld)
#guard handoffConditions [] { handoffHeld with messages := [immediate] }
#guard !(handoffConditions [] handoffUnknown)
#guard !(handoffConditions [.recordCommitted immediate] handoffUnknown)
#guard !(handoffConditions [committed] { handoffUnknown with destination := 11 })
#guard !(handoffConditions [committed] { handoffUnknown with messages := [] })
#guard handoffUnknown.validity 20 == .unknown
#guard handoffUnknown.validity 20 != .valid
#guard handoffConditions [committed] { handoffUnknown with validity := fun _ => .invalid }

/- 記録が引渡し後だけなら先行履歴には存在しない。 -/
#guard committedBefore ([.handedOff handoffUnknown] : List (Event Nat Nat Nat)) == []
#guard checkHandoffs [] [committed, .handedOff handoffUnknown]
#guard !(checkHandoffs [] [.handedOff handoffUnknown, committed])
#guard !(checkHandoffs [] [committed, .handedOff handoffHeld])

/- 報告は同じ出来事の入力・席・要求に対応しなければならない。 -/
#guard reportMatchesHandoff dependent handoffUnknown goodReport
#guard !(reportMatchesHandoff dependent handoffUnknown { goodReport with message := 3 })
#guard !(reportMatchesHandoff dependent handoffUnknown { goodReport with destination := 11 })
#guard !(reportMatchesHandoff dependent handoffUnknown { goodReport with request := some 21 })
#guard !(reportMatchesHandoff dependent { handoffUnknown with messages := [immediate] } goodReport)
#guard !(reportMatchesHandoff dependent handoffUnknown { goodReport with kind := .attempted })
#guard reportMatchesTrace [committed, .handedOff handoffUnknown] dependent goodReport
#guard !(reportMatchesTrace [committed] dependent goodReport)
#guard !(reportMatchesTrace [committed, .handedOff handoffUnknown] dependent
  { goodReport with request := some 21 })

/-- 記録が先行し、保留解除後に実際の引渡しを含む履歴は安全性条件を満たす有限例。 -/
theorem safeTrace : HandoffsRespectAttributes [committed, .handedOff handoffUnknown] := by
  unfold HandoffsRespectAttributes
  decide

/-- 例に与える他の観測。引渡しの根拠には使わない。 -/
def noOtherEvidence : Evidence := ⟨False, False, False, False, False, False, False⟩

/-- 同じ入力・席・要求の報告は、同じ履歴上の引渡しに対応する。 -/
theorem supportedReport :
    ReportSupported [committed, .handedOff handoffUnknown] dependent noOtherEvidence goodReport := by
  simp [ReportSupported, goodReport, dependent, reportMatchesTrace, reportMatchesHandoff,
    committed, handoffUnknown, immediate] <;> decide

end Ensemble.Core.Wiring.InputDelivery.Checks
