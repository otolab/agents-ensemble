import Bridges.ConductorComparison

/-! # Conductor 比較射影の履歴条件

任意の Flow 一般定理ではなく、明示された ConductorCore の比較射影に関する性質。
実 restore の受理や runtime 到達性を示さない。
-/
namespace Bridges.ConductorRestore

open Ensemble.Flow
open Bridges.ConductorCore

/--
batch history がない selected-unknown bridge からは、現行 Flow の restart recovery event を
開始できない。Flow は直近 unknown attempt の履歴と dispatched member を要求する。
-/
theorem noBatchHistoryCannotFlowRestartRecovery
    (selection : Bridges.ConductorCore.Selection)
    (attempt : Bridges.ConductorCore.AttemptId)
    (comparison : FlowComparison)
    (noBatchHistory : comparison.batchHistory selection.batch = none) :
    ¬ ∃ obs t,
      Ensemble.Flow.BatchRecoveryStep
        (projectBatchLedgerState comparison)
        (.batchRecoverySendStarted selection.batch attempt
          (attempt + 1) .processRestartNotice) obs t := by
  rintro ⟨obs, t, hStep⟩
  cases hStep with
  | @batchRecoverySendStarted s batch record source recoveryAttempt envelope
      obs historyUnique recordPresent recordIdentity membersValid recordUnique
      sourceUnknown membersLastAttempt membersDispatched attemptFresh
      attemptFreshInFlowState coverage noticeRequired =>
      have recordExists :
          comparison.batchHistory selection.batch = some record := by
        simpa [projectBatchLedgerState] using
          recordPresent
      rw [noBatchHistory] at recordExists
      cases recordExists

end Bridges.ConductorRestore
