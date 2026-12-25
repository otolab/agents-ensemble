import Bridges.Flow.ObservationReadiness
import Bridges.StoppedRecovery

/-! # 停止状態の観測候補の照合

対象は停止・保存成功で分岐する2つの到達例であり、全状態の観測の完全性は示さない。
-/
namespace Bridges.ObservationAudit

open Bridges.StoppedRecovery

/- operator のすべてのフィールドは stopped を除き一致する。
   System 側の retry 出口理由は意図的に一致しない。 -/
#guard ({ liveExample.operator with stopped := true } == stoppedExample.operator)
#guard (liveExample.operator.queue == stoppedExample.operator.queue)
#guard (liveExample.operator.lifecycle == stoppedExample.operator.lifecycle)
#guard (liveExample.operator.stopped == false && stoppedExample.operator.stopped)

/- 両例が failed のため、この候補では停止の有無を区別できない。 -/
#guard (!stoppedExample.operator.lifecycle.available && !liveExample.operator.lifecycle.available &&
  !(readinessEncodedAvailability stoppedExample) && !(readinessEncodedAvailability liveExample))

end Bridges.ObservationAudit
