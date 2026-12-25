/-! # Pi 1.6.1 AgentSession の外部観測モデル（#1210）

下層の役割を担うが TS 同期コアではない。AgentSession と SessionManager に限り、adapter、
実 provider、物理 I/O、非同期競合と実装適合を証明しない。イベントは外から与える観測で、
順序や到着を保証しない。Pi が invocation ID や帰属を返すとは仮定しない。
-/
namespace Ensemble.Agent.Pi

/-- 個々の非同期呼出しの Promise。resolve は処理成功を意味しない。 -/
inductive PromiseState where
  | pending | resolved | rejected
  deriving DecidableEq, BEq, Repr

/-- assistant の stopReason 型。すべてが最終応答として到達可能とは限らない。 -/
inductive StopReason where
  | pending | stop | length | toolUse | error | aborted | deferred
  deriving DecidableEq, BEq, Repr

/-- message の種別。assistant の error / aborted と Promise reject は別である。 -/
inductive MessageKind where
  | user | assistant (reason : StopReason) | system | toolResult | other
  deriving DecidableEq, BEq, Repr

/-- live message の抽象値。key は観測の識別子であり Pi の公開 message ID ではない。 -/
structure Message where
  key : Nat
  kind : MessageKind
  deriving DecidableEq, BEq, Repr

/-- entry の帰属に関する外部の根拠。current の ID は観測側の ghost である。
unknown は別 writer や注入などで確定できない場合。 -/
inductive Origin where
  | current (callId : Nat) | other | unknown
  deriving DecidableEq, BEq, Repr

/-- SessionManager entry。parent と kind は保存 entry、origin は別の外部根拠。 -/
structure Entry where
  id : Nat
  parent : Option Nat
  kind : MessageKind
  origin : Origin
  deriving DecidableEq, BEq, Repr

/-- public event と内部 disposition の区別。handled 等は説明用 ghost で、
Pi の public event でも harness が取得必須の値でもない。 -/
inductive Disposition where
  | unknown | handled | queued | started | deferred
  deriving DecidableEq, BEq, Repr

/-- public retry 観測。終了は prompt の決着ではない。 -/
inductive RetryEvent where
  | start (attempt : Nat) | finish (success : Bool)
  | summaryScheduled | summaryAttempt | summaryFinished
  deriving DecidableEq, BEq, Repr

/-- compaction の理由。手動、閾値、overflow はそれぞれ区別する。 -/
inductive CompactionReason where
  | manual | threshold | overflow
  deriving DecidableEq, BEq, Repr

/-- compaction の公開観測の抽象化。success は result 等からの外部分類で public field
そのものではない。結果や retry の有無は prompt の Promise とは別。 -/
inductive CompactionEvent where
  | start (reason : CompactionReason)
  | finish (reason : CompactionReason) (success aborted willRetry : Bool)
  deriving DecidableEq, BEq, Repr

/-- session が出す観測の必要な部分。実際の public event の全内容を表さない。 -/
inductive PublicEvent where
  | agentStart | agentEnd (willRetry : Bool) | agentSettled (aborted : Bool)
  | messageStart (message : Message) | messageEnd (message : Message)
  | toolStart | toolEnd (isError : Bool)
  | retry (event : RetryEvent) | compaction (event : CompactionEvent)
  deriving DecidableEq, BEq, Repr

/-- 実際の session file の再 open 観測。失敗と未実施を区別する。 -/
inductive Reopen where
  | unobserved | failed | read (entryIds : List Nat)
  deriving DecidableEq, BEq, Repr

/-- 一つの prompt 呼出し。baseline は呼出し時の raw entry ID の写し。
abortForCall は外部でこの call に相関した abort の観測であり、停止完了を意味しない。
complete は選択 chain 上の帰属を判定できるという外部根拠で、自動的に true にならない。 -/
structure Call where
  id : Nat
  promise : PromiseState := .pending
  abortForCall : Option PromiseState := none
  baseline : List Nat := []
  disposition : Disposition := .unknown
  settledObserved : Bool := false
  inputComplete : Bool := false
  assistantComplete : Bool := false
  deriving DecidableEq, BEq, Repr

/-- 一 session の観測。raw、leaf、選択 chain、projection、再 open は各々別入力。
queue の値は抽象メッセージ key であり entry ID とは限らない。abort は session 単位の
直近観測で、個々の call への相関は Call.abortForCall に分ける。idle は最後の既知の
prompt / abort 呼出し・決着・agentStart より後の観測値であり、未観測の変化は扱わない。 -/
structure State where
  calls : List Call := []
  abort : Option PromiseState := none
  idle : Option Bool := none
  publicEvents : List PublicEvent := []
  live : List Message := []
  raw : List Entry := []
  leaf : Option Nat := none
  selectedChain : Option (List Nat) := none
  projection : List Nat := []
  reopen : Reopen := .unobserved
  steering : List Nat := []
  followUp : List Nat := []
  deriving DecidableEq, BEq, Repr

/-- 呼出し ID に合う call だけを更新する。ID の一意性は観測側の前提。 -/
def updateCall (calls : List Call) (id : Nat) (f : Call → Call) : List Call :=
  calls.map fun c => if c.id == id then f c else c

/-- 下層の操作・観測。`assess`、public event の call ID と abort の targets は外部の
対応根拠を表す ghost で、Pi の公開 ID ではない。abort の呼出しと決着の targets の整合や
重複 abort の識別は検証しない。空の targets は未相関を表す。raw / live / queue /
reopen は独立に観測する。 -/
inductive Event where
  | promptCall (id : Nat)
  | promptResolved (id : Nat) | promptRejected (id : Nat)
  | disposition (id : Nat) (value : Disposition)
  | abortCall (targets : List Nat) | abortResolved (targets : List Nat) | abortRejected (targets : List Nat)
  | idleObserved (value : Bool)
  | publicEvent (event : PublicEvent) (settledCall : Option Nat)
  | liveAdded (message : Message)
  | entryAdded (entry : Entry)
  | appendFailed
  | chainObserved (ids : List Nat)
  | projectionObserved (ids : List Nat)
  | reopenObserved (value : Reopen)
  | steerCall (key : Nat) | followUpCall (key : Nat) | clearQueueCall
  | queuesObserved (steering followUp : List Nat)
  | assess (id : Nat) (inputComplete assistantComplete : Bool)
  deriving DecidableEq, BEq, Repr

/-- 相関根拠が与えられた call だけに abort の Promise 観測を反映する。 -/
def updateAbortTargets (calls : List Call) (targets : List Nat) (promise : PromiseState) : List Call :=
  calls.map fun c => if targets.contains c.id then { c with abortForCall := some promise } else c

/-- 一観測を反映する部分 reducer。許される全 trace の仕様ではない。
特に settle、abort return、raw append、reopen の各事象は互いを暗黙に発生させない。 -/
def observe (s : State) : Event → State
  | .promptCall id =>
      { s with idle := none, calls := s.calls ++ [{ id := id, baseline := s.raw.map Entry.id }] }
  | .promptResolved id =>
      { s with idle := none, calls := updateCall s.calls id fun c => { c with promise := .resolved } }
  | .promptRejected id =>
      { s with idle := none, calls := updateCall s.calls id fun c => { c with promise := .rejected } }
  | .disposition id value =>
      { s with calls := updateCall s.calls id fun c => { c with disposition := value } }
  | .abortCall targets =>
      { s with idle := none, abort := some .pending, calls := updateAbortTargets s.calls targets .pending }
  | .abortResolved targets =>
      { s with idle := none, abort := some .resolved, calls := updateAbortTargets s.calls targets .resolved }
  | .abortRejected targets =>
      { s with idle := none, abort := some .rejected, calls := updateAbortTargets s.calls targets .rejected }
  | .idleObserved value => { s with idle := some value }
  | .publicEvent event settledCall =>
      let calls := match event, settledCall with
        | .agentSettled _, some id => updateCall s.calls id fun c => { c with settledObserved := true }
        | _, _ => s.calls
      let idle := match event with
        | .agentStart => none
        | _ => s.idle
      { s with calls := calls, idle := idle, publicEvents := s.publicEvents ++ [event] }
  | .liveAdded message => { s with live := s.live ++ [message] }
  | .entryAdded entry => { s with raw := s.raw ++ [entry], leaf := some entry.id }
  | .appendFailed => s
  | .chainObserved ids => { s with selectedChain := some ids }
  | .projectionObserved ids => { s with projection := ids }
  | .reopenObserved value => { s with reopen := value }
  | .steerCall _ | .followUpCall _ | .clearQueueCall => s
  | .queuesObserved steering followUp => { s with steering := steering, followUp := followUp }
  | .assess id inputComplete assistantComplete =>
      { s with calls := updateCall s.calls id fun c =>
          { c with inputComplete := inputComplete, assistantComplete := assistantComplete } }

/-- 指定の有限観測列を順に反映する。Pi での到達性を導かない。 -/
def observeTrace (s : State) (events : List Event) : State := events.foldl observe s

end Ensemble.Agent.Pi
