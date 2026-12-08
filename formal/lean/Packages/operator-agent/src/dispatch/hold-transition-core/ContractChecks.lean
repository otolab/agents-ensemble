import «operator-agent».src.dispatch.«hold-transition-core».Contract

/-! 4 state × 2 setter × 2 値の全16単一遷移を具体表で検査する。
Lean の有限 domain 内の計算確認であり、TS 同値や queue・全 trace の証明ではない。
対応する TS のケースは `index.test.ts` に置く。 -/
namespace OperatorHoldContractChecks
open OperatorHoldContract

/-- 各状態から、会話 false / true、手動 false / true の順で適用する。 -/
def outcomes (state : State) : List Transition :=
  [.setConversationHold false, .setConversationHold true,
   .setReportHold false, .setReportHold true].map (step state)

#guard outcomes ⟨false, false⟩ ==
  [⟨⟨false, false⟩, .unchanged⟩, ⟨⟨true, false⟩, .entered⟩,
   ⟨⟨false, false⟩, .unchanged⟩, ⟨⟨false, true⟩, .entered⟩]
#guard outcomes ⟨false, true⟩ ==
  [⟨⟨false, true⟩, .unchanged⟩, ⟨⟨true, true⟩, .unchanged⟩,
   ⟨⟨false, false⟩, .released⟩, ⟨⟨false, true⟩, .unchanged⟩]
#guard outcomes ⟨true, false⟩ ==
  [⟨⟨false, false⟩, .released⟩, ⟨⟨true, false⟩, .unchanged⟩,
   ⟨⟨true, false⟩, .unchanged⟩, ⟨⟨true, true⟩, .unchanged⟩]
#guard outcomes ⟨true, true⟩ ==
  [⟨⟨false, true⟩, .unchanged⟩, ⟨⟨true, true⟩, .unchanged⟩,
   ⟨⟨true, false⟩, .unchanged⟩, ⟨⟨true, true⟩, .unchanged⟩]

end OperatorHoldContractChecks
