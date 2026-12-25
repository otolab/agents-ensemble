import Ensemble.NormalShutdownResume.Vocabulary

/-! # outcome、permission、tool の限定的な観測

一件の観測であり、新たな台帳・取得方法・通知配送を定めない。process crash での
commit 後保持は ADR 0088 の条件付き責務で、commit 前の保存必達や tool 副作用の復旧ではない。 -/
namespace Ensemble.NormalShutdownResume.Observations

/-- application commit 前、outbox commit 後、inbox commit 後を区別する。 -/
inductive OutcomeStage where
  | beforeCommit | lostBeforeCommit | outboxCommitted | inboxCommitted
  deriving DecidableEq, Repr
/-- 一 outcome の commit・handoff・停止・commit 前損失の観測。 -/

inductive OutcomeEvent where
  | applicationCommit | inboxCommit | stop | lostBeforeCommit
  deriving DecidableEq, Repr

/-- 単一 outcome の意味上の観測。outbox commit 前は喪失可能。 -/
inductive OutcomeStep : OutcomeStage → OutcomeEvent → OutcomeStage → Prop where
  | commit : OutcomeStep .beforeCommit .applicationCommit .outboxCommitted
  | handoff : OutcomeStep .outboxCommitted .inboxCommit .inboxCommitted
  | stop (s : OutcomeStage) : OutcomeStep s .stop s
  | lost : OutcomeStep .beforeCommit .lostBeforeCommit .lostBeforeCommit

/-- 記録があっても現 process の有効な resolver が存在するとは限らない。 -/
structure PermissionObservation where
  recorded : Bool
  liveResolver : Bool
  deriving DecidableEq, Repr

/-- 記録と process 内 resolver の生存を別々に観測する。 -/
inductive PermissionEvent where
  | record | resolverStarted | resolverEnded
  deriving DecidableEq, Repr

/-- 受理された個別観測であり、resolver の生成・終了の必達ではない。 -/
inductive PermissionStep : PermissionObservation → PermissionEvent → PermissionObservation → Prop where
  | record (s) : PermissionStep s .record { s with recorded := true }
  | start (s) : PermissionStep s .resolverStarted { s with liveResolver := true }
  | finish (s) : PermissionStep s .resolverEnded { s with liveResolver := false }

/-- tool 試行中と結果の相関観測は別。pending は副作用の未実施を主張しない。 -/
inductive ToolObservation where
  | pending | resultObserved (value : Nat)
  deriving DecidableEq, Repr
/-- tool の停止と相関済み結果の観測。 -/

inductive ToolEvent where
  | stop | result (value : Nat)
  deriving DecidableEq, Repr
/-- tool の一段の観測関係。 -/

inductive ToolStep : ToolObservation → ToolEvent → ToolObservation → Prop where
  | stop (s) : ToolStep s .stop s
  | result (v) : ToolStep .pending (.result v) (.resultObserved v)
/-- 停止だけでは未確定の tool を完了にしない。 -/

theorem stop_does_not_complete_tool {s : ToolObservation}
    (step : ToolStep .pending .stop s) : s = .pending := by
  cases step
  rfl
/-- 記録だけがあり live resolver がない状態も許される。 -/

theorem recorded_without_live_is_possible :
    ∃ p : PermissionObservation, p.recorded = true ∧ p.liveResolver = false :=
  ⟨⟨true, false⟩, rfl, rfl⟩

end Ensemble.NormalShutdownResume.Observations
