import «operator-agent».src.dispatch.«selection-transition-core».Contract

/-! 具体の分岐入力を有限個検査する。全 trace や TS 同値は証明しない。
同じ入力と出力を `index.test.ts` に並記する。 -/
namespace OperatorSelectionContractChecks
open OperatorSelectionContract

/-- 空の射影。 -/
def empty : Projection := ⟨false, [], [], [], false, [], []⟩
/-- 両 FIFO 列で共有できる normal 候補。 -/
def normal : RankedCandidate := ⟨4, false, true⟩
/-- aging 済みの idle 候補。 -/
def aged : RankedCandidate := ⟨5, true, false⟩
/-- aging していない候補。 -/
def idle : RankedCandidate := ⟨6, false, false⟩

#guard selectPriority empty == .none
#guard selectPriority { empty with readyUser := true, focus := [1], questions := [2], continuation := [3], normal := [normal], fallback := [idle] } == .user
#guard selectPriority { empty with focus := [1], questions := [2], continuation := [3], normal := [normal] } == .candidate 1 .focus false
#guard selectPriority { empty with questions := [2], continuation := [3], normal := [normal] } == .candidate 2 .oq false
#guard selectPriority { empty with continuation := [3], normal := [normal] } ==
  .candidate 3 .continuation true
#guard selectPriority { empty with continuation := [3], continuationConsumed := true, normal := [normal], fallback := [idle] } == .candidate 4 .normalFifo false
#guard selectPriority { empty with normal := [aged, normal], fallback := [idle] } ==
  .candidate 5 .agedIdle false
#guard selectPriority { empty with normal := [normal, aged], fallback := [idle] } ==
  .candidate 4 .normalFifo false
#guard selectPriority { empty with fallback := [idle] } == .candidate 6 .idleFifo false
#guard selectPriority { empty with focus := [2, 2], questions := [2, 2], continuation := [2] } == .candidate 2 .focus false
#guard selectPriority { empty with questions := [7, 2, 7] } == .candidate 7 .oq false
#guard selectPriority { empty with fallback := [⟨9, true, true⟩] } ==
  .candidate 9 .agedIdle false

end OperatorSelectionContractChecks
