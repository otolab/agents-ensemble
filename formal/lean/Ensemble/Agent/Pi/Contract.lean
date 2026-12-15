/-! # Pi 1.6.1 と conductor adapter の外部接続モデル（#1210）

下部の役割として実物の接続面を記述するが、TS の同期コア下部ではない。Pi の内部設計、
provider、extension、非同期実行、物理 I/O、全 trace と TS の一致はモデル化・証明しない。
このモデルへのイベント入力は外部から与え、対応する観測が現実に発生する保証は置かない。
raw transcript と model projection、custom history と書込み後の crash durability は別物。
-/
namespace Ensemble.Agent.Pi

/-- adapter が返す status のうち Pi からの写像で用いるもの。例外による reject は別。 -/
inductive Status where
  | finished | error | cancelled
  deriving DecidableEq, BEq, Repr

/-- Pi assistant の stop reason。other は stop / length / toolUse 等の区別を落とす。 -/
inductive StopReason where
  | error | aborted | other
  deriving DecidableEq, BEq, Repr

/-- `statusFromStopReason` の抽象写像。結果本文や保存の成立は意味しない。 -/
def statusFromStopReason : StopReason → Status
  | .error => .error
  | .aborted => .cancelled
  | .other => .finished

/-- どの assistant を adapter が使用するか。current はこの send の agent_end に由来する。
sessionFallback は session の最後の assistant であり、今回と以前のどちらかは区別しない。 -/
inductive ResponseSource where
  | current | sessionFallback | none
  deriving DecidableEq, BEq, Repr

/-- send の final message がなければ session の最後の assistant に遡る。 -/
def responseSource (current hasSessionAssistant : Bool) : ResponseSource :=
  if current then .current else if hasSessionAssistant then .sessionFallback else .none

/-- send が返す結果の抽象 view。本文・error・usage の内容と model ID は不透明に扱う。 -/
structure Result where
  runId : Nat
  status : Status
  source : ResponseSource
  hasText : Bool
  hasError : Bool
  hasUsage : Bool
  deriving DecidableEq, BEq, Repr

/-- 結果値の返却と Promise の reject。後者は prompt 後の history 書込みでも生じ得る。 -/
inductive Outcome where
  | returned (result : Result)
  | rejected
  deriving DecidableEq, BEq, Repr

/-- Pi の入力注入の二つの方法。現行 conductor adapter はどちらも呼ばない。 -/
inductive Injection where
  | steer | followUp
  deriving DecidableEq, BEq, Repr

/-- 注入の機会。実際に到達・配信されることや、複数メッセージの順序は保証しない。 -/
inductive InjectionPoint where
  | afterTurnAndTools | whenAgentWouldStop
  deriving DecidableEq, BEq, Repr

/-- Pi の queue が入力を処理する機会を区別する。 -/
def injectionPoint : Injection → InjectionPoint
  | .steer => .afterTurnAndTools
  | .followUp => .whenAgentWouldStop

/-- compaction の開始理由。手動・閾値・overflow を区別する。 -/
inductive CompactionReason where
  | manual | threshold | overflow
  deriving DecidableEq, BEq, Repr

/-- adapter が通知する compaction の結果。success でも生成 stage が不完全な場合がある。 -/
inductive CompactionOutcome where
  | success | failed | aborted
  deriving DecidableEq, BEq, Repr

/-- provider retry と summarization retry の観測。summarization の終了には成否がない。 -/
inductive RetryEvent where
  | autoStart (attempt maxAttempts delayMs : Nat)
  | autoEnd (success : Bool) (attempt : Nat)
  | summaryScheduled (attempt maxAttempts delayMs : Nat)
  | summaryAttemptStart (isCompaction : Bool) (reason : Option CompactionReason)
  | summaryFinished
  deriving DecidableEq, BEq, Repr

/-- compaction の開始・途中診断・結果。計測値・詳細内容は抽象化する。 -/
inductive CompactionEvent where
  | start (reason : CompactionReason)
  | diagnostic (reason : CompactionReason)
  | finish (reason : CompactionReason) (outcome : CompactionOutcome) (incomplete : Bool)
  deriving DecidableEq, BEq, Repr

/-- callback の種類。tool / output / context compaction の例外は adapter では隔離しない。 -/
inductive CallbackKind where
  | retry | compactionEvent | contextCompaction | tool | output
  deriving DecidableEq, BEq, Repr

/-- 対象 session の抽象的な観測状態。raw と projection の内容はそれぞれ抽象 ID の列。 -/
structure State where
  active : Option Nat := none
  closed : Bool := false
  cancelRequested : Bool := false
  raw : List Nat := []
  projection : List Nat := []
  customHistory : List Nat := []
  lastResult : Option Result := none
  deriving DecidableEq, BEq, Repr

/-- adapter の送信受付判定。busy と closed はエラーであり queue しない。 -/
inductive Admission where
  | accepted | busy | closed
  deriving DecidableEq, BEq, Repr

/-- `send` の受付 guard に相当する純粋な判定。 -/
def admit (s : State) : Admission :=
  if s.closed then .closed else if s.active.isSome then .busy else .accepted

/-- 外部から観測する段階。書込み、agent の開始・終了、結果は同じイベントにまとめない。
`toolStart` / `toolEnd` は Pi が所有する tool 実行の観測であり harness の実行命令ではない。
`inject` は Pi の steer / followUp 能力の観測であり、現行 adapter の操作ではない。 -/
inductive Event where
  | sendStart (id : Nat)
  | cancelRequest | abortReturned
  | inputHandled | agentStart | agentEnd
  | rawWritten (id : Nat) | rawWriteFailed
  | projectionChanged (ids : List Nat)
  | historyWritten (id : Nat)
  | sendResult (result : Result)
  | admissionRejected | sendRejected
  | toolStart (id : Nat)
  | toolEnd (id : Nat)
  | inject (kind : Injection)
  | retry (event : RetryEvent)
  | compaction (event : CompactionEvent)
  | callbackFailed (kind : CallbackKind)
  | close
  deriving DecidableEq, BEq, Repr

/-- 観測を view に反映する純粋な一段。実 I/O の成功や、観測の正しさは外部前提。
受付できない start は状態を変えない。cancel 自体は send の結果を決めない。 -/
def observe (s : State) : Event → State
  | .sendStart id => if admit s == .accepted then
      { s with active := some id, cancelRequested := false, lastResult := none } else s
  | .cancelRequest => if s.active.isSome then { s with cancelRequested := true } else s
  | .rawWritten id => { s with raw := s.raw ++ [id] }
  | .projectionChanged ids => { s with projection := ids }
  | .historyWritten id => { s with customHistory := s.customHistory ++ [id] }
  | .sendResult result => { s with active := none, lastResult := some result }
  | .sendRejected => { s with active := none }
  | .close => { s with closed := true }
  | _ => s

/-- 実装が custom history を試みる条件。位置探索と書込みの成功までは意味しない。 -/
def shouldAppendHistory (status : Status) (nonempty hasHistory initial : Bool) : Bool :=
  status == .finished && nonempty && hasHistory && !initial

/-- adapter が callback の例外を局所的に握りつぶす種類。 -/
def isolatesCallback : CallbackKind → Bool
  | .retry | .compactionEvent => true
  | _ => false

end Ensemble.Agent.Pi
