import Ensemble.Shared.BatchLedger

/-! # 旧 Flow view の型と実行の基盤。新 DispatchRecovery view との接続は未証明。 -/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/-- 明示的な時刻。単位は具体的なモデルが定める。 -/
abbrev Time := Nat

/-- send または reconnect の排他的な所有権。 -/
inductive Lease where
  | send (attempt : AttemptId)
  | reconnect
  deriving DecidableEq

/-- watch report の再試行段階と期限。 -/
inductive Retry where
  | none
  | send (readyAt : Time)
  | ack (readyAt : Time)
  deriving DecidableEq

/-- 各項目の現在の状態。send 後も識別子と種類を保持する。 -/
inductive ItemStatus where
  | pending | dispatched | discarded
  deriving DecidableEq

/-- 受理された項目の種類と状態。 -/
structure Item where
  kind : ItemKind
  status : ItemStatus
  deriving DecidableEq

/-- recovery request の envelope。再開通知は member ではなく request の前置情報。 -/
inductive BatchRecoveryEnvelope where
  | none
  | processRestartNotice
  deriving DecidableEq

/-- 停止要因と項目の抽象的な観測。held と frozen は項目 ID の集合。 -/
structure State where
  lease : Option Lease
  available : Bool
  attention : Bool
  dispatchHold : Bool
  conversationHold : Bool
  reportHold : Bool
  held : EventId → Prop
  pendingReconnects : Nat
  retry : Retry
  frozen : EventId → Prop
  items : EventId → Option Item
  lastAttempt : EventId → Option AttemptId
  completed : AttemptId → Prop
  now : Time
  /-- 初回 send-start 時に記録し、結果と復旧試行を追記する抽象 batch 履歴。 -/
  batchHistory : BatchId → Option BatchRecord := fun _ => none

/-- 解除操作と通常入力。別の意図で再入力する場合は新しい ID を使う。 -/
inductive Operation where
  | input (id : EventId)
  | reconnect | recoveryContinue | resumeWatch
  | setDispatchHold (enabled : Bool)
  | setReportHold (enabled : Bool)
  deriving DecidableEq

/--
外部操作、処理結果、到着、時刻をモデルに与える入力。
`restartRecoveryDispatch` は結果不明の既存 item を、同じ ID のまま process 再開後に送信する
例外経路の抽象 event。`operatorResend` は3回上限到達後、TTY operator が明示選択した
一操作一送信を表す。明示 resend が失敗確定した後にも、環境を整えた operator が再送を
選んだ場合は同じ event を使う。これらの event tag は呼び出し元が与える前提であり、
property は実際の process 再開、3回上限到達、TTY operator の選択、環境準備を検証しない。
回数の実装や、実際に再送が起きること、他の dispatch gate を満たすことも保証しない。
-/
inductive Event where
  | operation (op : Operation)
  | sendResult (attempt : AttemptId) (result : SendResult)
  | reconnectResult (success : Bool)
  | arrival (kind : ItemKind) (id : EventId)
  | tick (time : Time)
  | schedule (id : EventId)
  | restartRecoveryDispatch (id : EventId) (attempt : AttemptId)
  | operatorResend (id : EventId) (attempt : AttemptId)
  | batchSendStarted (batch : BatchId) (members : List BatchMember) (attempt : AttemptId)
  | batchSendResult (batch : BatchId) (attempt : AttemptId) (result : SendResult)
  | batchRecoverySendStarted (batch : BatchId) (source : AttemptId) (attempt : AttemptId)
      (envelope : BatchRecoveryEnvelope)
  | batchOperatorResendStarted (batch : BatchId) (source : AttemptId) (attempt : AttemptId)
  deriving DecidableEq

/-- 観測される受理、send 開始時の dispatch、明示破棄。 -/
inductive Observation where
  | accepted (id : EventId) (kind : ItemKind)
  | dispatched (id : EventId) (attempt : AttemptId)
  | discarded (id : EventId)
  | requeued (id : EventId)
  deriving DecidableEq

/-- member の並びを保った dispatch 観測列。coverage の比較では順不同として扱う。 -/
def BatchMemberObservations (members : List BatchMember) (attempt : AttemptId) :
    List Observation :=
  members.map fun member => .dispatched member.id attempt

/-- 具体的モデルが与える遷移関係。1 遷移で複数の観測が生じてよい。 -/
abbrev Transition := State → Event → List Observation → State → Prop

/-- 有限の実行。初期状態と具体的遷移は呼び出し側が与える。 -/
inductive Run (step : Transition) : State → List (Event × List Observation) → State → Prop where
  | nil (s : State) : Run step s [] s
  | cons {s t u : State} {e : Event} {o : List Observation} {rest : List (Event × List Observation)} :
      step s e o t → Run step t rest u → Run step s ((e, o) :: rest) u

/-- 初期状態から有限回の遷移で到達できる状態。 -/
def Reachable (initial : State → Prop) (step : Transition) (s : State) : Prop :=
  ∃ start trace, initial start ∧ Run step start trace s

/-- その遷移の観測に指定した値が含まれる。 -/
def Observed (trace : List (Event × List Observation)) (o : Observation) : Prop :=
  ∃ entry ∈ trace, o ∈ entry.2

/-- 実行中に指定 ID の dispatch がある。 -/
def Dispatched (trace : List (Event × List Observation)) (id : EventId) : Prop :=
  ∃ attempt, Observed trace (.dispatched id attempt)

/-- 保留中であり、種類が一致する項目。 -/
def Pending (s : State) (id : EventId) (kind : ItemKind) : Prop :=
  s.items id = some ⟨kind, .pending⟩

/-- 無限実行の各時点の状態・入力・観測。各遷移の整合性は `ValidExecution` で確認する。 -/
structure Execution where
  state : Nat → State
  event : Nat → Event
  observations : Nat → List Observation

/-- 無限実行の各時点が具体的モデルの遷移に従う。 -/
def ValidExecution (step : Transition) (run : Execution) : Prop :=
  ∀ n, step (run.state n) (run.event n) (run.observations n) (run.state (n + 1))

/-- 指定時点に対象の dispatch が観測された。 -/
def DispatchAt (run : Execution) (n : Nat) (id : EventId) : Prop :=
  ∃ attempt, .dispatched id attempt ∈ run.observations n

end Ensemble.Flow
