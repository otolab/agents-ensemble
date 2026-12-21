import «operator-agent».formal.RuntimeComposition

namespace Bridges.ObservationAudit

/-- 停止状態を availability に畳み込む候補。実際の lifecycle availability とは異なる。 -/
def readinessEncodedAvailability (s : Bridges.Composition.System) : Bool :=
  s.operator.lifecycle.available && !s.operator.stopped

end Bridges.ObservationAudit
