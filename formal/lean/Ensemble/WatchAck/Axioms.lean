import Ensemble.WatchAck.Checks

/-! # Watch ack の定理の公理確認 -/
#print axioms Agent.Prompt.exampleSpec
#print axioms Ensemble.WatchAck.Ideal.noSendDuringAck
#print axioms Ensemble.WatchAck.Composition.forward
#print axioms Ensemble.WatchAck.Composition.resendBlocked
#print axioms Ensemble.WatchAck.Composition.noSendDuringAck
#print axioms Ensemble.WatchAck.AckReplacement.r_implies_c
#print axioms Ensemble.WatchAck.AckReplacement.input_step
#print axioms Ensemble.WatchAck.AckReplacement.reachable_input
#print axioms Ensemble.WatchAck.Concrete.matches_preserved
#print axioms Ensemble.WatchAck.Concrete.ack_enabled
#print axioms Ensemble.WatchAck.Concrete.parent_step
#print axioms Ensemble.WatchAck.Concrete.forward
#print axioms Ensemble.WatchAck.Concrete.noSendDuringAck
#print axioms Ensemble.WatchAck.Checks.sendReachable
#print axioms Ensemble.WatchAck.Checks.successReachable
#print axioms Ensemble.WatchAck.Checks.failureReachable
#print axioms Ensemble.WatchAck.Checks.retryReachable
#print axioms Ensemble.WatchAck.Checks.acknowledgementReachable
#print axioms Ensemble.WatchAck.Checks.stopReachable
#print axioms Ensemble.WatchAck.Checks.secondFailureReachable
#print axioms Ensemble.WatchAck.Checks.secondRetryReachable
#print axioms Ensemble.WatchAck.Checks.thirdFailureReachable
#print axioms Ensemble.WatchAck.Checks.thirdRetryReachable
#print axioms Ensemble.WatchAck.Checks.exhaustionReachable
#print axioms Ensemble.WatchAck.Checks.blockedReachable
#print axioms Ensemble.WatchAck.Checks.waitBeforeStartOutsideC
