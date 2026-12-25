import Ensemble.Vocabulary

/-! # reconnect 復旧と照合済み取消の上層規則

ADR 0098 / 0099 の将来契約。View は保存形式ではなく結果・batch・lease の観測である。
取消対象と terminal cancelled の照合、budget の根拠、backend session log、保存の真正性は
外側の前提であり、このモデルは provider 内部の副作用、配信や有限時間内の進行を保証しない。
通常 hold、durable ack と自動 reconnect の両結果順は独立した規則として維持する。
-/
namespace Ensemble.Flow.DispatchRecovery

open Ensemble.Vocabulary

/-- 入力の抽象内容も含む ordered member。内容値は実際の serialization を指定しない。 -/
structure Member where
  id : EventId
  kind : ItemKind
  content : String
  deriving DecidableEq

/-- 照合済み cancelled は failed / unknown / finished とは独立である。 -/
inductive Result where
  | cancelled | failed | unknown | finished | running
  deriving DecidableEq, Repr

/-- 一回の試行。none は結果未確定であり cancelled ではない。 -/
structure Attempt where
  id : AttemptId
  result : Option Result
  deriving DecidableEq, Repr

/-- ack の境界は workflow ごとに異なる。 -/
inductive Workflow where
  | issue | operatorAgent
  deriving DecidableEq, Repr

/-- batch の寿命境界。workflow や request の normal notice とは別。 -/
inductive BatchScope where
  | normal | durable
  deriving DecidableEq, Repr

/-- batch の現在の処遇。結果履歴や lease と同一視しない。 -/
inductive Disposition where
  | sending | ready | recoveryWaiting | ackWaiting | completed | discarded
  deriving DecidableEq, Repr

/-- 不変の本文・member と、時間順の attempt 履歴。 -/
structure Batch where
  id : BatchId
  body : String
  members : List Member
  workflow : Workflow
  scope : BatchScope
  attempts : List Attempt
  disposition : Disposition
  deriving DecidableEq

/-- send と reconnect は同じ single lease を共有する。 -/
inductive Lease where
  | send (batch : BatchId) (attempt : AttemptId)
  | reconnect (operation : Nat) (batch : BatchId) (source : AttemptId)
  deriving DecidableEq, Repr

/-- batch ごとの独立した停止理由。 -/
inductive Gate where
  | budget (batch : BatchId) | recoveryExclusive (batch : BatchId)
  | ack (batch : BatchId) | other (key : Nat)
  deriving DecidableEq, Repr

/-- 明示または自動の reconnect。操作 ID は成功結果との相関に用いる抽象名。 -/
inductive ReconnectKind where
  | explicit | automatic
  deriving DecidableEq, Repr

/-- 復旧 request の前置情報。元 batch の member とは別である。 -/
inductive Notice where
  | normal
  | reconnect (source : AttemptId) (result : Result)
  | operatorResend (source : AttemptId) (operation : Nat)
  | restart
  deriving DecidableEq, Repr

/-- Cursor bootstrap の既知状態。unknown を incomplete と推測しない。 -/
inductive Bootstrap where
  | complete | incomplete | unknown
  deriving DecidableEq, Repr

/-- request における元 batch 全体と前置情報。 -/
structure Request where
  batch : BatchId
  body : String
  members : List Member
  notice : Notice
  bootstrap : Bool
  deriving DecidableEq

/-- 確認済み incomplete の request は compiled prompt を含み、unknown は判断待ち。 -/
def BootstrapRequest (state : Bootstrap) (request : Request) : Prop :=
  state ≠ .unknown ∧ (state = .incomplete → request.bootstrap = true) ∧
  (state = .complete → request.bootstrap = false)

/-- cancel API の不在 / rejection と、成功 return 後の因果不明は別。 -/
inductive CancelWarningReason where
  | apiFailure | causalUnknown
  deriving DecidableEq, Repr

/-- operator に見せる接続と送信の観測。接続成功は送信成功ではない。 -/
inductive Observation where
  | reconnectSucceeded (op : Nat) (batch : BatchId) (source : AttemptId)
  | reconnectFailed (op : Nat) (batch : BatchId) (source : AttemptId)
  | sendStarted (batch : BatchId) (attempt : AttemptId)
  | memberDispatched (batch : BatchId) (attempt : AttemptId) (member : EventId)
  | sendResult (batch : BatchId) (attempt : AttemptId) (result : Result)
  | notificationCleared (batch : BatchId) (attempt : AttemptId)
  /-- retry-exhausted の訂正要求。通知先での訂正完了ではない。 -/
  | retryCorrectionRequested (batch : BatchId) (attempt : AttemptId) (generation : Nat)
  | cancelWarning (batch : BatchId) (attempt : AttemptId) (generation : Nat)
      (interrupt : EventId) (reason : CancelWarningReason)
  | warning
  deriving DecidableEq, Repr

/-- 一つの関心事を評価する状態。budget と gate の保存方式は指定しない。 -/
structure View where
  batches : List Batch
  lease : Option Lease
  dispatchHold : Bool
  /-- Cursor の場合に bootstrap 状態を観測する。none はこの関心事の対象外。 -/
  bootstrap : Option Bootstrap
  /-- 他の gate・priority・eligibility の判定を満たす batch。正しさは入力側の責務。 -/
  eligible : List BatchId
  gates : List Gate
  budget : List (BatchId × Nat)
  /-- 稼働中 reconnect 操作の抽象的な相関。send lease を保つ自動操作も含む。 -/
  activeReconnect : Option (ReconnectKind × Nat × BatchId × AttemptId)
  /-- 同じ操作 ID を別の要求に再利用せず、遅延結果を新操作と混同しない。 -/
  reconnectOperations : List Nat
  resetOperations : List Nat
  resendOperations : List Nat
  /-- 破棄済み producer item の再取込抑止を表す抽象集合。 -/
  discardedMembers : List EventId
  /-- worker failure 通知の未処理 ID。batch の処遇や durable ack とは別。 -/
  pendingFailures : List EventId
  interruptRequests : List (BatchId × AttemptId × EventId)
  fallbackNext : List EventId
  observations : List Observation
  /-- agent の直前の操作結果。起動・restart 時は unknown。 -/
  agentStatus : AgentStatus := .unknown
  deriving DecidableEq

/-- 計上 owner による分類。因果確認とは別の事実であり、値だけでは真正性を保証しない。 -/
inductive ChargeStatus where
  | charged | uncharged | corrected
  deriving DecidableEq, BEq, Repr

/-- 同じ対象・世代の計上根拠。limit と notified も owner の正本から供給する。 -/
structure ChargeEvidence where
  batch : BatchId
  attempt : AttemptId
  generation : Nat
  status : ChargeStatus
  limit : Nat
  notified : Bool
  deriving DecidableEq, Repr

/-- 結果と操作の対象を明示した事象。入力の根拠の取得方法は指定しない。 -/
inductive Event where
  /-- `cancelRequested` / `cancelFallback` は ADR 0099 の Issue interrupt を表す。 -/
  | cancelRequested (batch : BatchId) (attempt : AttemptId) (interrupt : EventId)
  | cancelFallback (batch : BatchId) (attempt : AttemptId) (generation : Nat)
      (interrupt : EventId) (reason : CancelWarningReason)
  | result (batch : BatchId) (attempt : AttemptId) (result : Result)
  /-- 呼出し時の対象 attempt と terminal cancelled の照合済み入力。計上根拠は別の前提。 -/
  | interruptConfirmed (batch : BatchId) (attempt : AttemptId) (interrupt : EventId)
      (charge : ChargeEvidence)
  | releaseHold
  | start (request : Request) (source : AttemptId) (attempt : AttemptId)
  | reconnectStarted (kind : ReconnectKind) (op : Nat) (batch : BatchId) (source : AttemptId)
  | reconnectResult (kind : ReconnectKind) (op : Nat) (batch : BatchId)
      (source : AttemptId) (success : Bool)
  /-- 受理済みの相関付き報告。正規結果との同一性はこの event では判定しない。 -/
  | availabilityReported (batch : BatchId) (attempt : AttemptId) (generation : Nat) (available : Bool)
  /-- 対象を一意に相関できない結果。推測して batch を選ばない。 -/
  | unmatchedReconnect (op : Nat)
  /-- 明示判断とその保存結果。failed 保存は unknown を解消しない。 -/
  | bootstrapDecision (choice : Bootstrap) (saved : Bool)
  | ackRetry (batch : BatchId)
  | ackCommitted (batch : BatchId)
  /-- operator の明示 batch 破棄と再取込抑止の保存確定。 -/
  | discardCommitted (batch : BatchId)
  /-- 別の関心事の gate が、その管理側で正当に解除された証拠。 -/
  | externalGateCleared (key : Nat)
  | other
  deriving DecidableEq

/-- 実装方式を指定しない一段の関係。 -/
abbrev Transition := View → Event → View → Prop

/--
agent の結果記録と send 開始の条件。取消の相関と個々の結果の受理は別の規則で定める。
相関済み availability 報告も独立した受理入力として記録する。正規結果との同一性や
重複排除は仮定しない。起動・restart の初期値は呼出し側が unknown とする。
これは個々の Transition に課す性質であり、
この定義自体が既存の具体遷移を変更したり runtime 接続を示したりはしない。
-/
def AgentResultRecord (step : Transition) : Prop :=
  (∀ s t request source attempt, step s (.start request source attempt) t →
    s.agentStatus ≠ .failed) ∧
  (∀ s t batch attempt result, step s (.result batch attempt result) t →
    (result = .finished → t.agentStatus = .succeeded) ∧
    ((result = .failed ∨ result = .unknown) → t.agentStatus = .failed)) ∧
  (∀ s t batch attempt interrupt charge,
    step s (.interruptConfirmed batch attempt interrupt charge) t →
    t.agentStatus = s.agentStatus) ∧
  (∀ s t kind op batch source success,
    step s (.reconnectResult kind op batch source success) t →
    t.agentStatus = if success then .unknown else .failed) ∧
  (∀ s t batch attempt generation available,
    step s (.availabilityReported batch attempt generation available) t →
    t.agentStatus = if available then .unknown else .failed)

/-- 三状態の結果記録規則を満たす relation では failed のまま送信を開始できない。 -/
theorem failedAgentCannotStart {step : Transition} (h : AgentResultRecord step)
    {s t : View} {request : Request} {source attempt : AttemptId}
    (failed : s.agentStatus = .failed) : ¬ step s (.start request source attempt) t := by
  intro transition
  exact h.1 s t request source attempt transition failed

/-- 成功した reconnect は起点に関係なく送信成功の記録にはならない。 -/
theorem reconnectSuccessIsUnknown {step : Transition} (h : AgentResultRecord step)
    {s t : View} {kind : ReconnectKind} {op : Nat} {batch : BatchId} {source : AttemptId}
    (transition : step s (.reconnectResult kind op batch source true) t) : t.agentStatus = .unknown := by
  exact h.2.2.2.1 s t kind op batch source true transition

/-- batch ID に対応する record。record の一意性は別に要求する。 -/
def findBatch (s : View) (id : BatchId) : Option Batch :=
  s.batches.find? (fun b => b.id == id)

/-- batch の本文と ordered membership の一致。 -/
def SameContents (a b : Batch) : Prop :=
  a.id = b.id ∧ a.body = b.body ∧ a.members = b.members ∧
    a.workflow = b.workflow ∧ a.scope = b.scope

/-- 最新 attempt が指定した未確定 attempt である。 -/
def PendingAttempt (b : Batch) (id : AttemptId) : Prop :=
  ∃ prior, b.attempts = prior ++ [⟨id, none⟩]

/-- 最新 attempt に指定した確定結果がある。 -/
def LastResult (b : Batch) (id : AttemptId) (result : Result) : Prop :=
  ∃ prior, b.attempts = prior ++ [⟨id, some result⟩]

/-- 結果確定は未確定の同じ attempt に限り、先行結果を保持する。 -/
def RecordsResult (before after : Batch) (id : AttemptId) (result : Result) : Prop :=
  SameContents before after ∧ ∃ prior,
    before.attempts = prior ++ [⟨id, none⟩] ∧
    after.attempts = prior ++ [⟨id, some result⟩]

/-- 新 attempt は履歴を上書きせず、同じ batch の末尾に追加される。 -/
def RecordsStart (before after : Batch) (id : AttemptId) : Prop :=
  SameContents before after ∧ (∀ previous ∈ before.attempts, previous.id ≠ id) ∧
    after.attempts = before.attempts ++ [⟨id, none⟩]

/-- request は元の本文・ordered member と一致し、経緯は member の外にある。 -/
def SameRequest (b : Batch) (request : Request) : Prop :=
  request.batch = b.id ∧ request.body = b.body ∧ request.members = b.members

/-- これは member ID の coverage だけを示し、内容や順序の一致ではない。 -/
def MemberCoverage (b : Batch) (request : Request) : Prop :=
  (request.members.map (·.id)).Perm (b.members.map (·.id))

/-- batch ID と内部 member / attempt ID の一意性は view の前提。 -/
def UniqueBatches (s : View) : Prop := (s.batches.map (·.id)).Nodup

def ViewWellFormed (s : View) : Prop :=
  UniqueBatches s ∧ (s.budget.map (·.1)).Nodup ∧ s.reconnectOperations.Nodup ∧
  s.resetOperations.Nodup ∧ s.resendOperations.Nodup ∧
  (∀ b, b ∈ s.batches → b.members ≠ [] ∧ (b.members.map (·.id)).Nodup ∧
    (b.attempts.map (·.id)).Nodup)

/-- well-formed 初期 view と保存を前提とし、重複 ID で相関を迂回しない。 -/
def WellFormedPreserved (step : Transition) : Prop :=
  ∀ s e t, step s e t → ViewWellFormed s → ViewWellFormed t

/-- send 結果確定時、同じ attempt の自動 reconnect がまだ進行中なら lease を引き継ぐ。
どちらの場合も終わった send の lease は解放し、別 send と重複させない。 -/
def SendSettledLease (s t : View) (batch : BatchId) (attempt : AttemptId) : Prop :=
  (t.lease = none ∧ ∀ op, s.activeReconnect ≠ some (.automatic, op, batch, attempt)) ∨
  ∃ op, s.activeReconnect = some (.automatic, op, batch, attempt) ∧
    t.lease = some (.reconnect op batch attempt)

/-- 結果確定には対象 lease と未確定 attempt が必要であり、結果を二度確定しない。 -/
def ResultCorrelation (step : Transition) : Prop :=
  (∀ s t batch attempt result, step s (.result batch attempt result) t →
    result ≠ .cancelled ∧ s.lease = some (.send batch attempt) ∧
    SendSettledLease s t batch attempt ∧ ∃ before after, findBatch s batch = some before ∧ findBatch t batch = some after ∧
      RecordsResult before after attempt result ∧
      .sendResult batch attempt result ∈ t.observations) ∧
  (∀ s t batch attempt interrupt ev, step s (.interruptConfirmed batch attempt interrupt ev) t →
    (batch, attempt, interrupt) ∈ s.interruptRequests ∧ interrupt ∉ s.fallbackNext ∧
    s.lease = some (.send batch attempt) ∧ SendSettledLease s t batch attempt ∧
    ∃ before after, findBatch s batch = some before ∧ findBatch t batch = some after ∧
      before.workflow = .issue ∧ RecordsResult before after attempt .cancelled ∧
      .sendResult batch attempt .cancelled ∈ t.observations)

/-- 未解決 batch の本文・履歴を保持する。完了・破棄後の record 寿命は定めない。 -/
def HistoryPreserved (step : Transition) : Prop :=
  ∀ s e t before, step s e t → before ∈ s.batches →
    before.disposition ≠ .completed → before.disposition ≠ .discarded →
    ∃ after, findBatch t before.id = some after ∧ SameContents before after ∧
      (match e with
       | .result batch _ _ => batch ≠ before.id → after.attempts = before.attempts
       | .interruptConfirmed batch _ _ _ => batch ≠ before.id → after.attempts = before.attempts
       | .start request _ _ => request.batch ≠ before.id → after.attempts = before.attempts
       | _ => after.attempts = before.attempts)

/-- cancel 要求は結果や lease の終了ではない。fallback は警告し、batch を中断扱いにしない。 -/
def CancelDoesNotSettle (step : Transition) : Prop :=
  (∀ s t batch attempt interrupt, step s (.cancelRequested batch attempt interrupt) t →
    s.lease = some (.send batch attempt) → t.lease = s.lease ∧
      (batch, attempt, interrupt) ∈ t.interruptRequests ∧
      t.dispatchHold = s.dispatchHold ∧ t.pendingFailures = s.pendingFailures ∧
      t.budget = s.budget ∧ t.resetOperations = s.resetOperations) ∧
  (∀ s t batch attempt generation interrupt reason,
    step s (.cancelFallback batch attempt generation interrupt reason) t →
    s.lease = some (.send batch attempt) ∧ (batch, attempt, interrupt) ∈ s.interruptRequests ∧
      interrupt ∉ s.fallbackNext ∧ t.lease = s.lease ∧
      interrupt ∈ t.fallbackNext ∧ t.dispatchHold = s.dispatchHold ∧
      t.interruptRequests = s.interruptRequests ∧
      t.pendingFailures = s.pendingFailures ∧ t.budget = s.budget ∧
      t.resetOperations = s.resetOperations ∧
      .cancelWarning batch attempt generation interrupt reason ∈ t.observations)

/-- 未登録 batch の消費は 0。台帳の一意性は ViewWellFormed の前提。 -/
def budgetUnits (s : View) (batch : BatchId) : Nat :=
  ((s.budget.find? (fun entry => entry.1 == batch)).map Prod.snd).getD 0

/-- １単位の訂正が成立し、訂正後の有効消費が閾値未満である。 -/
def CorrectedBelow (s : View) (batch : BatchId) (ev : ChargeEvidence) : Prop :=
  ev.status = .charged ∧ 0 < budgetUnits s batch ∧ budgetUnits s batch - 1 < ev.limit

instance (s : View) (batch : BatchId) (ev : ChargeEvidence) : Decidable (CorrectedBelow s batch ev) := by
  unfold CorrectedBelow
  infer_instance

/-- 訂正前は閾値以上で、訂正後に閾値を下回る。 -/
def CrossedThreshold (s : View) (batch : BatchId) (ev : ChargeEvidence) : Prop :=
  CorrectedBelow s batch ev ∧ ev.limit ≤ budgetUnits s batch

instance (s : View) (batch : BatchId) (ev : ChargeEvidence) : Decidable (CrossedThreshold s batch ev) := by
  unfold CrossedThreshold
  infer_instance

/-- 計上 owner の根拠を前提とする局所更新。根拠の生成・一回性はここでは証明しない。
閾値を跨がない訂正だけでは gate を解除しない。normal の寿命終了は別の根拠。
別の停止理由の射影は別途必要。 -/
def InterruptBudgetCorrection (s t : View) (batch : BatchId) (attempt : AttemptId)
    (ev : ChargeEvidence) (normalEnds : Bool := false) : Prop :=
  ev.batch = batch ∧ ev.attempt = attempt ∧ 0 < ev.limit ∧
  (if ev.status = .charged then
    0 < budgetUnits s batch ∧
      t.budget = s.budget.map (fun entry =>
        if entry.1 = batch then (batch, entry.2 - 1) else entry)
   else t.budget = s.budget) ∧
  (let withoutAck := fun gates => gates.filter (fun gate => decide (gate ≠ .ack batch))
   if CrossedThreshold s batch ev ∨ normalEnds = true then
    withoutAck t.gates = withoutAck (s.gates.filter (fun gate => decide (gate ≠ .budget batch)))
   else withoutAck t.gates = withoutAck s.gates) ∧
  (CrossedThreshold s batch ev → ev.notified = true →
    .retryCorrectionRequested batch attempt ev.generation ∉ s.observations ∧
    .retryCorrectionRequested batch attempt ev.generation ∈ t.observations)

instance (s t : View) (batch : BatchId) (attempt : AttemptId) (ev : ChargeEvidence)
    (normalEnds : Bool) : Decidable (InterruptBudgetCorrection s t batch attempt ev normalEnds) := by
  unfold InterruptBudgetCorrection
  infer_instance

/-- 照合済み cancelled は独立した終結であり、成功ではない。durable は ack 保存を待つ。
計上訂正は対象 attempt と世代の owner 根拠を前提とし、通常 hold を変更しない。 -/
def CancelTermination (step : Transition) : Prop :=
  ∀ s t batch attempt interrupt ev, step s (.interruptConfirmed batch attempt interrupt ev) t →
    t.resetOperations = s.resetOperations ∧ t.dispatchHold = s.dispatchHold ∧
    ∃ before after, findBatch s batch = some before ∧ findBatch t batch = some after ∧
      RecordsResult before after attempt .cancelled ∧
      InterruptBudgetCorrection s t batch attempt ev (before.scope == .normal) ∧
      (if before.scope = .durable then after.disposition = .ackWaiting ∧ .ack batch ∈ t.gates
       else after.disposition = .completed ∧
         t.gates = s.gates.filter (fun gate => decide (gate ≠ .budget batch)))

/-!
### 短い整合更新中に受理した interrupt

到着記録は更新時点の attempt 相関や cancel ではない。以下はこの境界だけを見る抽象 view であり、
汎用入力 queue、保存形式、lock 方式、区間長を指定しない。`applied` は既存選択への引渡しの記録で、
選択・送信・最終配信を意味しない。
-/

inductive InterruptUpdate where
  | starting
  | settling
  deriving DecidableEq

structure DeferredInterruptView where
  dispatch : View
  updating : Option InterruptUpdate
  arrivals : List EventId
  pending : List EventId
  /-- 適用時の send。none は進行中 send がなく、古い attempt を cancel しない。 -/
  applied : List (EventId × Option (BatchId × AttemptId))
  deriving DecidableEq

inductive DeferredInterruptEvent where
  | begin (kind : InterruptUpdate)
  | arrive (input : EventId)
  | commit (event : Event)
  | apply (input : EventId) (target : Option (BatchId × AttemptId))
  | advance (event : Event)
  deriving DecidableEq

abbrev DeferredInterruptTransition := DeferredInterruptView → DeferredInterruptEvent →
  DeferredInterruptView → Prop

/-- 適用時点の send だけを対象にする。reconnect lease は古い send ではない。 -/
def CurrentSend (s : View) : Option (BatchId × AttemptId) :=
  match s.lease with
  | some (.send batch attempt) => some (batch, attempt)
  | _ => none

/--
受理時には保留を追加するだけで dispatch を変えず、即時中断を観測しない。適用は区間外に限り、
その時点の send と相関して既存の cancel 開始規則に渡す。send がなければ cancel せず既存選択へ渡す。
commit で underlying の一段を反映するまで到着以外を挟まない。`advance` は区間外の通常事象である。
-/
def DeferredInterruptStep (dispatchStep : Transition) : DeferredInterruptTransition := fun s e t =>
  match e with
  | .begin kind => s.updating = none ∧ t = { s with updating := some kind }
  | .arrive input => s.updating ≠ none ∧ input ∉ s.arrivals ∧
      t = { s with arrivals := s.arrivals ++ [input], pending := s.pending ++ [input] }
  | .commit event =>
      (match s.updating, event with
       | some .starting, .cancelRequested _ _ _ => True
       | some .settling, .interruptConfirmed _ _ _ _ => True
       | _, _ => False) ∧
      dispatchStep s.dispatch event t.dispatch ∧
      t = { s with dispatch := t.dispatch, updating := none }
  | .apply input target =>
      s.updating = none ∧ input ∈ s.pending ∧ target = CurrentSend s.dispatch ∧
      (match target with
       | some (batch, attempt) => dispatchStep s.dispatch (.cancelRequested batch attempt input) t.dispatch
       | none => t.dispatch = s.dispatch) ∧
      t = { s with
        dispatch := t.dispatch, pending := s.pending.erase input,
        applied := s.applied ++ [(input, target)] }
  | .advance event => s.updating = none ∧ dispatchStep s.dispatch event t.dispatch ∧
      t = { s with dispatch := t.dispatch }

/-- 到着時は dispatch・適用履歴を変えず、入力を保留に記録する。 -/
theorem deferredArrivalRetained {dispatchStep : Transition} {s t : DeferredInterruptView}
    {input : EventId} (h : DeferredInterruptStep dispatchStep s (.arrive input) t) :
    t.dispatch = s.dispatch ∧ t.updating = s.updating ∧
      t.pending = s.pending ++ [input] ∧ t.applied = s.applied ∧ input ∈ t.arrivals := by
  rcases h with ⟨_, _, rfl⟩
  simp

/-- 適用は整合更新の終了後で、対象は適用時点の send に限る。 -/
theorem deferredApplicationCorrelated {dispatchStep : Transition} {s t : DeferredInterruptView}
    {input : EventId} {target : Option (BatchId × AttemptId)}
    (h : DeferredInterruptStep dispatchStep s (.apply input target) t) :
    s.updating = none ∧ input ∈ s.pending ∧ target = CurrentSend s.dispatch :=
  ⟨h.1, h.2.1, h.2.2.1⟩

/-- 表示の意味だけを分類し、具体的な文言や UI 実装は定めない。 -/
inductive InterruptPresentation where
  | notShown | received | deferred | interrupted
  deriving DecidableEq

/-- 保留中の受理を中断済みと表示せず、中断表示には相関済みの結果観測を要求する。 -/
def DeferredPresentationHonest (s : DeferredInterruptView)
    (shown : EventId → InterruptPresentation) : Prop :=
  (∀ input, input ∈ s.pending → shown input ≠ .interrupted) ∧
  (∀ input, input ∈ s.arrivals → shown input = .interrupted → ∃ batch attempt,
    (batch, attempt, input) ∈ s.dispatch.interruptRequests ∧
      .sendResult batch attempt .cancelled ∈ s.dispatch.observations)

theorem deferredReceiptIsNotInterrupted {dispatchStep : Transition} {s t : DeferredInterruptView}
    {input : EventId} {shown : EventId → InterruptPresentation}
    (arrival : DeferredInterruptStep dispatchStep s (.arrive input) t)
    (honest : DeferredPresentationHonest t shown) : shown input ≠ .interrupted := by
  have retained := deferredArrivalRetained arrival
  apply honest.1 input
  rw [retained.2.2.1]
  simp

/-- 他の契約が対象 attempt への cancel 開始を許すなら、区間終了後の適用経路がある。
これは scheduler の公平性や進行時間の保証ではない。 -/
def DeferredApplyOpportunity (dispatchStep : Transition) (step : DeferredInterruptTransition) : Prop :=
  ∀ s input, s.updating = none → input ∈ s.pending →
    (match CurrentSend s.dispatch with
     | some (batch, attempt) => ∃ t, dispatchStep s.dispatch (.cancelRequested batch attempt input) t
     | none => True) →
    ∃ t, step s (.apply input (CurrentSend s.dispatch)) t

theorem deferredApplicationAvailable (dispatchStep : Transition) :
    DeferredApplyOpportunity dispatchStep (DeferredInterruptStep dispatchStep) := by
  intro s input idle pending possible
  cases current : CurrentSend s.dispatch with
  | none =>
      refine ⟨{ s with
        pending := s.pending.erase input, applied := s.applied ++ [(input, none)] }, ?_⟩
      simp [DeferredInterruptStep, idle, pending, current]
  | some pair =>
      obtain ⟨batch, attempt⟩ := pair
      simp [current] at possible
      rcases possible with ⟨dispatchAfter, step⟩
      refine ⟨{ s with
        dispatch := dispatchAfter, pending := s.pending.erase input,
        applied := s.applied ++ [(input, some (batch, attempt))] }, ?_⟩
      simp [DeferredInterruptStep, idle, pending, current, step]

/--
同一 process 内の実行に対する進行の約束。区間中に保持した入力は、その区間が終了した後に
いつか適用される。区間が終了しない実行や process 停止・再起動はこの条件の対象外。
`DeferredInterruptStep` 単独から公平性や本条件の成立を証明したものではない。
-/
def DeferredAppliedAfterWindow (states : Nat → DeferredInterruptView) : Prop :=
  ∀ n k input, n ≤ k → (states n).updating ≠ none → input ∈ (states n).pending →
    (states k).updating = none → ∃ m target, k ≤ m ∧ (input, target) ∈ (states m).applied

/-- 明示解除以外では hold を自動解除しない。 -/
def HoldPersists (step : Transition) : Prop :=
  ∀ s e t, step s e t → s.dispatchHold = true → e ≠ .releaseHold →
    t.dispatchHold = true

/-- 有効な通常 hold の明示解除は、send / cancel 待ちを含め lease を変えない。 -/
def HoldRelease (step : Transition) : Prop :=
  ∀ s t, step s .releaseHold t → s.dispatchHold = true →
    t.dispatchHold = false ∧ t.lease = s.lease

/--
他 gate・priority 等が許すという入力の下、新着 operator input と permission stall の単独 batch は
hold だけを理由に不適格にしない。既保留 batch への例外ではなく、選択・配信も保証しない。
複数項目の batch 編成はこの述語から決めない。
-/
def HoldExemptEligibility (s : View) (otherwiseEligible : BatchId → Prop) : Prop :=
  ∀ b member, findBatch s b.id = some b → b.disposition = .ready →
    b.members = [member] →
    (member.kind = .operatorInput ∨ member.kind = .permissionStall) →
    otherwiseEligible b.id → b.id ∈ s.eligible

/-- 開始には空き lease と gate 等を満たす資格が必要で、新 attempt を末尾に追加する。 -/
def StartCorrelation (step : Transition) : Prop :=
  ∀ s t request source attempt, step s (.start request source attempt) t →
    s.lease = none ∧ request.batch ∈ s.eligible ∧
    (∀ state, s.bootstrap = some state → BootstrapRequest state request) ∧
    (∀ batch, .ack batch ∉ s.gates) ∧
    (∀ batch, .budget batch ∈ s.gates →
      ∃ op, request.batch = batch ∧ request.notice = .operatorResend source op) ∧
    (∀ batch, .recoveryExclusive batch ∈ s.gates →
      request.batch = batch) ∧
    (∀ previous, .sendResult request.batch previous .cancelled ∉ s.observations) ∧
    s.agentStatus ≠ .failed ∧
    ∃ before after, findBatch s request.batch = some before ∧
      findBatch t request.batch = some after ∧ SameRequest before request ∧
      before.disposition ≠ .completed ∧ before.disposition ≠ .discarded ∧
      (∀ previous, ¬ LastResult before previous .finished ∧ ¬ LastResult before previous .cancelled) ∧
      RecordsStart before after attempt ∧ after.disposition = .sending ∧
      t.lease = some (.send request.batch attempt) ∧
      .sendStarted request.batch attempt ∈ t.observations

/-- 同じ logical batch の照合済み取消観測が残る間、その batch は再送できない。 -/
theorem cancelledObservationBlocksStart {step : Transition} (h : StartCorrelation step)
    {s t : View} {request : Request} {source attempt previous : AttemptId}
    (observed : .sendResult request.batch previous .cancelled ∈ s.observations)
    (start : step s (.start request source attempt) t) : False := by
  rcases h s t request source attempt start with ⟨_, _, _, _, _, _, notCancelled, _⟩
  exact notCancelled previous observed

/-- 同一 batch / attempt の member dispatch 観測だけを取り出す。 -/
def DispatchedMembers (s : View) (batch : BatchId) (attempt : AttemptId) : List EventId :=
  s.observations.filterMap fun observation => match observation with
    | .memberDispatched b a member => if b = batch ∧ a = attempt then some member else none
    | _ => none

/-- member ごとに一回、同じ batch / 新 attempt の dispatch 観測を出す。
観測の列挙順ではなく coverage を要求する。request の内容と順序は `SameRequest` で別に保つ。 -/
def BatchObservationCoverage (step : Transition) : Prop :=
  ∀ s t request source attempt, step s (.start request source attempt) t →
    ∃ b, findBatch s request.batch = some b ∧
      DispatchedMembers s request.batch attempt = [] ∧
      (DispatchedMembers t request.batch attempt).Perm (b.members.map (·.id))

/-- 再 dispatch は最新結果に対応した明示的な経路に限る。通常新規送信で replay しない。
restart の operator resend 起点等の詳細は旧 restart 契約の範囲に残す。 -/
def NoUnjustifiedReplay (step : Transition) : Prop :=
  ∀ s t request source attempt, step s (.start request source attempt) t →
    ∃ before, findBatch s request.batch = some before ∧
      (match request.notice with
       | .normal => before.attempts = []
       | .reconnect prior result => prior = source ∧ (result = .failed ∨ result = .unknown) ∧
           LastResult before source result
       | .operatorResend prior _ => prior = source ∧
           (LastResult before source .failed ∨ LastResult before source .unknown)
       | .restart => LastResult before source .unknown)

/-- 明示 resend は一操作一開始で、自動 budget を reset / replenish しない。 -/
def ExplicitResendOnce (step : Transition) : Prop :=
  (∀ s t request source attempt op, step s (.start request source attempt) t →
    request.notice = .operatorResend source op →
    op ∉ s.resendOperations ∧ t.resendOperations = op :: s.resendOperations ∧
      t.budget = s.budget ∧ t.resetOperations = s.resetOperations) ∧
  (∀ s e t, step s e t →
    (match e with
     | .start request source _ => ∀ op, request.notice ≠ .operatorResend source op →
         op ∈ s.resendOperations → op ∈ t.resendOperations
     | _ => ∀ op, op ∈ s.resendOperations → op ∈ t.resendOperations))

/-- reconnect 後の開始は、直近 failed / unknown と対象成功通知に相関し、元 request を保つ。 -/
def ReconnectRedispatch (step : Transition) : Prop :=
  ∀ s t request source attempt result, step s (.start request source attempt) t →
    request.notice = .reconnect source result → ∃ before after op,
      findBatch s request.batch = some before ∧ findBatch t request.batch = some after ∧
      (result = .failed ∨ result = .unknown) ∧ LastResult before source result ∧
      before.disposition = .recoveryWaiting ∧
      .reconnectSucceeded op request.batch source ∈ s.observations ∧
      SameRequest before request ∧ RecordsStart before after attempt ∧
      t.lease = some (.send request.batch attempt)

/-- 相関済み normal 完了。completed record は履歴 view であり、active inbox の残存を意味しない。 -/
def NormalFinishEvidence (s t : View) (batch : BatchId) (attempt : AttemptId) : Prop :=
  s.lease = some (.send batch attempt) ∧
  ∃ before after, findBatch s batch = some before ∧ before.scope = .normal ∧
    before.disposition = .sending ∧
    findBatch t batch = some after ∧ after.disposition = .completed ∧
    RecordsResult before after attempt .finished

/-- normal 完了で対象 budget gate を除く。count の訂正や reset ではない。 -/
def NormalFinishRelease (step : Transition) : Prop :=
  ∀ s t batch attempt, step s (.result batch attempt .finished) t →
    ∀ before, findBatch s batch = some before → before.scope = .normal →
      NormalFinishEvidence s t batch attempt ∧
      t.gates = s.gates.filter (fun gate => decide (gate ≠ .budget batch)) ∧
      t.budget = s.budget ∧ t.resetOperations = s.resetOperations ∧
      t.dispatchHold = s.dispatchHold

/-- failed / unknown は最新 attempt の結果を保持し、通常の reconnect 対象となる。 -/
def FailureWaitsForRecovery (step : Transition) : Prop :=
  ∀ s t batch attempt result, step s (.result batch attempt result) t →
    (result = .failed ∨ result = .unknown) →
    ∃ b, findBatch t batch = some b ∧ LastResult b attempt result ∧
      b.disposition = .recoveryWaiting

/-- durable Issue batch の finished は ack を待ち、未確定では ack のみを retry する。 -/
def FinishedAndAck (step : Transition) : Prop :=
  (∀ s t batch attempt, step s (.result batch attempt .finished) t →
    ∀ before, findBatch s batch = some before → before.workflow = .issue → before.scope = .durable →
      ∃ b, findBatch t batch = some b ∧ b.disposition = .ackWaiting ∧
        .ack batch ∈ t.gates) ∧
  (∀ s e t batch, step s e t → .ack batch ∈ s.gates →
    (match e with
     | .start _ _ _ => False
     | .ackCommitted target => target = batch ∨ .ack batch ∈ t.gates
     | .discardCommitted target => target ≠ batch ∧ .ack batch ∈ t.gates
     | _ => .ack batch ∈ t.gates) ∧
    (∃ before after, findBatch s batch = some before ∧ findBatch t batch = some after ∧
      SameContents before after)) ∧
  (∀ s t batch, step s (.ackCommitted batch) t →
    .ack batch ∈ s.gates ∧ ∃ before after attempt,
      findBatch s batch = some before ∧ before.workflow = .issue ∧
      before.disposition = .ackWaiting ∧
      (LastResult before attempt .finished ∨ LastResult before attempt .cancelled) ∧
      findBatch t batch = some after ∧ after.disposition = .completed ∧
      .ack batch ∉ t.gates ∧ .budget batch ∉ t.gates ∧ t.dispatchHold = s.dispatchHold ∧
      (∀ gate, gate ∈ s.gates → gate ≠ .ack batch → gate ≠ .budget batch →
        gate ≠ .recoveryExclusive batch → gate ∈ t.gates)) ∧
  (∀ s t batch, step s (.ackRetry batch) t → .ack batch ∈ s.gates →
    t.budget = s.budget ∧ t.resetOperations = s.resetOperations ∧
    .ack batch ∈ t.gates)

/-- 新しい接続・送信観測に必要な事象と batch 履歴。過去に正しかった観測の保持は別条件。 -/
def ObservationEvidence (s : View) (e : Event) (t : View) (observation : Observation) : Prop :=
  match observation, e with
  | .reconnectSucceeded op batch source, .reconnectResult kind op' batch' source' true =>
      op = op' ∧ batch = batch' ∧ source = source' ∧
        s.activeReconnect = some (kind, op, batch, source)
  | .reconnectFailed op batch source, .reconnectResult kind op' batch' source' false =>
      op = op' ∧ batch = batch' ∧ source = source' ∧
        s.activeReconnect = some (kind, op, batch, source)
  | .sendStarted batch attempt, .start request _ attempt' =>
      batch = request.batch ∧ attempt = attempt' ∧
        ∃ b, findBatch t batch = some b ∧ PendingAttempt b attempt
  | .memberDispatched batch attempt member, .start request _ attempt' =>
      batch = request.batch ∧ attempt = attempt' ∧
        ∃ b m, findBatch t batch = some b ∧ PendingAttempt b attempt ∧
          m ∈ b.members ∧ m.id = member
  | .sendResult batch attempt result, .result batch' attempt' result' =>
      batch = batch' ∧ attempt = attempt' ∧ result = result' ∧
        ∃ b, findBatch t batch = some b ∧ LastResult b attempt result
  | .sendResult batch attempt result, .interruptConfirmed batch' attempt' _ _ =>
      batch = batch' ∧ attempt = attempt' ∧ result = .cancelled ∧
        ∃ b, findBatch t batch = some b ∧ LastResult b attempt result
  | .retryCorrectionRequested batch attempt generation,
      .interruptConfirmed batch' attempt' _ ev =>
      batch = batch' ∧ attempt = attempt' ∧ generation = ev.generation ∧
        ev.batch = batch ∧ ev.attempt = attempt ∧ ev.notified = true ∧ CrossedThreshold s batch ev
  | .cancelWarning batch attempt generation interrupt reason,
      .cancelFallback batch' attempt' generation' interrupt' reason' =>
      batch = batch' ∧ attempt = attempt' ∧ generation = generation' ∧ interrupt = interrupt' ∧
        reason = reason' ∧ s.lease = some (.send batch attempt) ∧
        (batch, attempt, interrupt) ∈ s.interruptRequests
  | .notificationCleared _ _, _ | .warning, _ => True
  | _, _ => False

/-- 新しい観測だけを対応事実に結ぶ。初期 view の過去観測の正しさは別の前提。 -/
def NewObservationsSupported (step : Transition) : Prop :=
  ∀ s e t observation, step s e t → observation ∈ t.observations →
    observation ∉ s.observations → ObservationEvidence s e t observation

/-- 観測履歴は残し、異なる結果を過去の観測に上書きしない。 -/
def ObservationsPreserved (step : Transition) : Prop :=
  ∀ s e t observation, step s e t → observation ∈ s.observations →
    observation ∈ t.observations

/--
対象 batch の worker failure は、同じ attempt の finished / running で未処理状態を整理する。
中断・失敗・unknown、保留や送信開始だけでは整理しない。durable ack とは別である。
-/
def WorkerFailureNotification (step : Transition) : Prop :=
  (∀ s t batch attempt result, step s (.result batch attempt result) t →
    ∀ b, findBatch s batch = some b →
      (result = .finished ∨ result = .running →
        (∀ member, member ∈ b.members → member.id ∈ s.pendingFailures →
          member.id ∉ t.pendingFailures) ∧
        ((∃ member, member ∈ b.members ∧ member.id ∈ s.pendingFailures) →
          .notificationCleared batch attempt ∈ t.observations)) ∧
      (result = .failed ∨ result = .unknown →
        ∀ member, member ∈ b.members → member.id ∈ s.pendingFailures →
          member.id ∈ t.pendingFailures)) ∧
  (∀ s t batch attempt interrupt ev, step s (.interruptConfirmed batch attempt interrupt ev) t →
    ∀ b member, findBatch s batch = some b → member ∈ b.members →
      member.id ∈ s.pendingFailures → member.id ∈ t.pendingFailures) ∧
  (∀ s t request source attempt, step s (.start request source attempt) t →
    ∀ b member, findBatch s request.batch = some b → member ∈ b.members →
      member.id ∈ s.pendingFailures → member.id ∈ t.pendingFailures)

/-- 未処理からの除去は対応結果か、batch 全体の明示破棄確定に限る。
破棄は通知の送達・確認済みを意味しない。 -/
def FailureRemovalEvidence (step : Transition) : Prop :=
  ∀ s e t id, step s e t → id ∈ s.pendingFailures → id ∉ t.pendingFailures →
    ∃ batch b member, findBatch s batch = some b ∧ member ∈ b.members ∧ member.id = id ∧
      ((∃ attempt result, e = .result batch attempt result ∧
          (result = .finished ∨ result = .running)) ∨ e = .discardCommitted batch)

/-- 通知整理は同じ attempt の finished または running の結果に結び付き、ack とは別である。 -/
def NotificationCorrelation (step : Transition) : Prop :=
  ∀ s e t batch attempt, step s e t →
    .notificationCleared batch attempt ∈ t.observations →
    .notificationCleared batch attempt ∉ s.observations →
    ∃ b result, findBatch t batch = some b ∧ LastResult b attempt result ∧
      (result = .finished ∨ result = .running)

/--
独立 reconnect は空き lease を取得する。send の処理中に自動 reconnect を試す場合は、
当該 send の lease を保持したまま行い、別 send を開始しない。要求時点では reset しない。
-/
def ReconnectStarted (step : Transition) : Prop :=
  ∀ s t kind op batch source, step s (.reconnectStarted kind op batch source) t →
    ((s.lease = none ∧ t.lease = some (.reconnect op batch source)) ∨
      (kind = .automatic ∧ s.lease = some (.send batch source) ∧ t.lease = s.lease ∧
        ∃ b, findBatch s batch = some b ∧ PendingAttempt b source)) ∧
    t.budget = s.budget ∧ t.resetOperations = s.resetOperations ∧
    op ∉ s.resetOperations ∧
    (∀ b a, .reconnectSucceeded op b a ∉ s.observations ∧
      .reconnectFailed op b a ∉ s.observations)

/-- 開始した操作の kind / ID / 対象を結果まで引き継ぐ。送信中の自動操作も同じ相関を使う。 -/
def ReconnectOperationCorrelation (step : Transition) : Prop :=
  ∀ s e t, step s e t → match e with
    | .reconnectStarted kind op batch source =>
        s.activeReconnect = none ∧ op ∉ s.reconnectOperations ∧
          t.activeReconnect = some (kind, op, batch, source) ∧
          t.reconnectOperations = op :: s.reconnectOperations
    | .reconnectResult kind op batch source _ =>
        s.activeReconnect = some (kind, op, batch, source) ∧ op ∈ s.reconnectOperations ∧
          t.activeReconnect = none ∧ t.reconnectOperations = s.reconnectOperations
    | .unmatchedReconnect op =>
        t.reconnectOperations = s.reconnectOperations ∧
          (t.activeReconnect = s.activeReconnect ∨
            ∃ kind batch source, s.activeReconnect = some (kind, op, batch, source) ∧
              t.activeReconnect = none)
    | _ => t.activeReconnect = s.activeReconnect ∧
        t.reconnectOperations = s.reconnectOperations

/--
reconnect 結果は操作と対象 lease に相関し、自動経路は予算を reset しない。
進行中の自動操作は元 send の結果確定後も決着できる。これはその結果を replay 起点にしない。
操作の開始根拠と結果までの相関は `ReconnectStarted` / `ReconnectOperationCorrelation` に分ける。
-/
def ReconnectCorrelation (step : Transition) : Prop :=
  ∀ s t kind op batch source success, step s (.reconnectResult kind op batch source success) t →
    ((s.lease = some (.reconnect op batch source) ∧ t.lease = none) ∨
      (kind = .automatic ∧ s.lease = some (.send batch source) ∧ t.lease = s.lease ∧
        ∃ b, findBatch s batch = some b ∧ PendingAttempt b source)) ∧
    (kind = .automatic ∨ ∃ b, findBatch s batch = some b ∧
      (PendingAttempt b source ∨ LastResult b source .failed ∨ LastResult b source .unknown)) ∧
    (success = true → .reconnectSucceeded op batch source ∈ t.observations) ∧
    (success = false → t.budget = s.budget ∧ t.resetOperations = s.resetOperations ∧
      .reconnectFailed op batch source ∈ t.observations ∧
      ∃ before after, findBatch s batch = some before ∧ findBatch t batch = some after ∧
        after.disposition = before.disposition) ∧
    (kind = .automatic → t.budget = s.budget ∧ t.resetOperations = s.resetOperations)

/-- lease の取得・終了には、それぞれ対応した事象が必要である。
未確定 send の lease は cancel 要求や自動 reconnect 成功だけでは終了しない。 -/
def LeaseChangesOnlyOnEvidence (step : Transition) : Prop :=
  (∀ s e t batch attempt, step s e t → s.lease = some (.send batch attempt) →
    t.lease ≠ s.lease →
    (∃ result, e = .result batch attempt result) ∨
      (∃ interrupt ev, e = .interruptConfirmed batch attempt interrupt ev)) ∧
  (∀ s e t op batch source, step s e t → s.lease = some (.reconnect op batch source) →
    t.lease ≠ s.lease →
    (∃ kind success, e = .reconnectResult kind op batch source success) ∨
      e = .unmatchedReconnect op) ∧
  (∀ s e t batch attempt, step s e t → s.lease = none →
    t.lease = some (.send batch attempt) →
      ∃ request source, e = .start request source attempt ∧ request.batch = batch) ∧
  (∀ s e t op batch source, step s e t → s.lease = none →
    t.lease = some (.reconnect op batch source) →
      ∃ kind, e = .reconnectStarted kind op batch source)

/-- 対象を特定できない場合は推測せず停止し、operator に警告する。 -/
def UnmatchedReconnectStops (step : Transition) : Prop :=
  ∀ s t op, step s (.unmatchedReconnect op) t →
    t.budget = s.budget ∧ t.resetOperations = s.resetOperations ∧
    t.dispatchHold = s.dispatchHold ∧ t.eligible = [] ∧ .warning ∈ t.observations

/-- 条件が満たされた reconnect 後には、別の operator 操作なしの復旧開始経路がある。
通常 hold とその例外は eligibility に反映される。環境の応答・scheduler の公平性・時間内実行は仮定しない。 -/
def ReconnectOpportunity (step : Transition) : Prop :=
  ∀ s batch source result op, ViewWellFormed s → s.lease = none → batch ∈ s.eligible →
    (∀ state, s.bootstrap = some state → state ≠ .unknown) →
    (∀ other, .ack other ∉ s.gates) →
    (∀ other, .budget other ∉ s.gates) →
    (∀ other, .recoveryExclusive other ∈ s.gates → batch = other) →
    s.agentStatus ≠ .failed →
    .reconnectSucceeded op batch source ∈ s.observations →
    (result = .failed ∨ result = .unknown) →
    (∃ b, findBatch s batch = some b ∧ b.disposition = .recoveryWaiting ∧
      LastResult b source result) →
    ∃ t request attempt, request.batch = batch ∧
      request.notice = .reconnect source result ∧ step s (.start request source attempt) t

/-- 成功した新しい明示操作だけが対象 batch の budget を一度 reset する。 -/
def ExplicitReconnectReset (step : Transition) : Prop :=
  ∀ s t op batch source, step s (.reconnectResult .explicit op batch source true) t →
    op ∉ s.resetOperations →
      t.resetOperations = op :: s.resetOperations ∧
      t.budget = s.budget.map (fun entry => if entry.1 = batch then (batch, 0) else entry)

/-- normal 取消による寿命終了の根拠。request と terminal 結果を対象に照合する。 -/
def NormalCancelEvidence (s t : View) (batch : BatchId) (attempt : AttemptId)
    (interrupt : EventId) : Prop :=
  (batch, attempt, interrupt) ∈ s.interruptRequests ∧ interrupt ∉ s.fallbackNext ∧
  s.lease = some (.send batch attempt) ∧
  ∃ before after, findBatch s batch = some before ∧ before.scope = .normal ∧
    before.disposition = .sending ∧ findBatch t batch = some after ∧
    after.disposition = .completed ∧ RecordsResult before after attempt .cancelled

/-- 明示的に表現する各 gate は、対応する事象に限って解除できる。
別の関心事の `.other` gate はその管理側の解除確定を独立した証拠として受け入れる。 -/
def GateRemovalEvidence (step : Transition) : Prop :=
  ∀ s e t gate, step s e t → gate ∈ s.gates → gate ∉ t.gates →
    match gate with
    | .budget batch => (∃ op source, e = .reconnectResult .explicit op batch source true) ∨
        e = .ackCommitted batch ∨ e = .discardCommitted batch ∨
        (∃ attempt interrupt ev, e = .interruptConfirmed batch attempt interrupt ev ∧
          ev.batch = batch ∧ ev.attempt = attempt ∧ CrossedThreshold s batch ev) ∨
        (∃ attempt, e = .result batch attempt .finished ∧ NormalFinishEvidence s t batch attempt) ∨
        (∃ attempt interrupt ev, e = .interruptConfirmed batch attempt interrupt ev ∧
          ev.batch = batch ∧ ev.attempt = attempt ∧ NormalCancelEvidence s t batch attempt interrupt)
    | .recoveryExclusive batch => e = .ackCommitted batch ∨ e = .discardCommitted batch
    | .ack batch => e = .ackCommitted batch
    | .other key => e = .externalGateCleared key

/-- 重複成功通知は reset を繰り返さず、無関係な停止理由と hold を解除しない。 -/
def ReconnectIsolation (step : Transition) : Prop :=
  ∀ s t kind op batch source success, step s (.reconnectResult kind op batch source success) t →
    (op ∈ s.resetOperations → t.budget = s.budget ∧ t.resetOperations = s.resetOperations) ∧
    t.dispatchHold = s.dispatchHold ∧
    (∀ gate, gate ∈ s.gates →
      (kind = .explicit ∧ success = true ∧ gate = .budget batch) ∨ gate ∈ t.gates) ∧
    (kind = .explicit → success = true → .budget batch ∈ s.gates →
      (∃ b, findBatch s batch = some b ∧ b.scope = .durable) →
      .recoveryExclusive batch ∈ t.gates)

/-- 対象限定復旧停止は ack / discard の確定まで保持する。 -/
def ExclusiveUntilAck (step : Transition) : Prop :=
  ∀ s e t batch, step s e t → .recoveryExclusive batch ∈ s.gates →
    (match e with
     | .ackCommitted target | .discardCommitted target =>
         target = batch ∨ .recoveryExclusive batch ∈ t.gates
     | _ => .recoveryExclusive batch ∈ t.gates)

/-- 明示 discard は batch 全体と再取込抑止の保存確定を根拠とし、他の gate / hold は維持する。 -/
def DiscardAfterCommit (step : Transition) : Prop :=
  ∀ s t batch, step s (.discardCommitted batch) t →
    s.lease = none ∧ .ack batch ∉ s.gates ∧
    ∃ before after, findBatch s batch = some before ∧ findBatch t batch = some after ∧
      SameContents before after ∧ after.disposition = .discarded ∧
      (∀ member, member ∈ before.members → member.id ∈ t.discardedMembers) ∧
      .budget batch ∉ t.gates ∧ .recoveryExclusive batch ∉ t.gates ∧
      t.dispatchHold = s.dispatchHold ∧
      (∀ gate, gate ∈ s.gates → gate ≠ .budget batch →
        gate ≠ .recoveryExclusive batch → gate ∈ t.gates)

/-- 旧 Store の unknown は、明示判断が保存されるまで勝手に解消しない。 -/
def BootstrapDecisionOnly (step : Transition) : Prop :=
  ∀ s e t, step s e t → s.bootstrap = some .unknown →
    t.bootstrap = some .unknown ∨ ∃ choice,
      e = .bootstrapDecision choice true ∧ choice ≠ .unknown ∧ t.bootstrap = some choice

/-- batch のない初回失敗からの接続結果。batch send の観測とは区別する。 -/
inductive NoBatchObservation where
  | reconnectSucceededNoBatch (operation : Nat)
  | reconnectFailedNoBatch (operation : Nat)
  deriving DecidableEq, Repr

/-- 初回 send 失敗に対象 batch がないときは、接続結果と batch 再送を混同しない。 -/
structure NoBatchBootstrapView where
  bootstrap : Bootstrap
  confirmationPending : Bool
  budget : List (BatchId × Nat)
  hold : Bool
  gates : List Gate
  sendCount : Nat
  observations : List NoBatchObservation
  deriving DecidableEq, Repr

/-- 今回の接続結果が根拠となる no-batch 観測。過去の観測の正しさは別の前提。 -/
def NoBatchObservationEvidence (op : Nat) (success : Bool) (observation : NoBatchObservation) : Prop :=
  match observation with
  | .reconnectSucceededNoBatch observedOp => observedOp = op ∧ success = true
  | .reconnectFailedNoBatch observedOp => observedOp = op ∧ success = false

def NoBatchReconnect (before after : NoBatchBootstrapView) (op : Nat) (success : Bool) : Prop :=
  after.bootstrap = before.bootstrap ∧ after.budget = before.budget ∧
  after.hold = before.hold ∧ after.gates = before.gates ∧ after.sendCount = before.sendCount ∧
  (∀ observation, observation ∈ before.observations → observation ∈ after.observations) ∧
  (∀ observation, observation ∈ after.observations → observation ∉ before.observations →
    NoBatchObservationEvidence op success observation) ∧
  (success = true → after.confirmationPending = false ∧
    .reconnectSucceededNoBatch op ∈ after.observations) ∧
  (success = false → after.confirmationPending = before.confirmationPending ∧
    .reconnectFailedNoBatch op ∈ after.observations)

/-- 次の eligible event がなければ bootstrap を送ったことにならない。 -/
def NoBatchNextRequest (state : Bootstrap) (eligibleEvent : Bool) (request : Option Request) : Prop :=
  (eligibleEvent = false → request = none) ∧
  (∀ r, request = some r → eligibleEvent = true ∧ BootstrapRequest state r)

/-- 非 TTY Issue one-shot の復旧は shutdown 前・残 budget・他 gate を条件とする。
試行の終了時刻や成功、operator-agent EOF は規定しない。 -/
def OneShotReconnectAllowed (shutdown : Bool) (remaining : Nat) : Prop :=
  shutdown = false ∧ 0 < remaining

def OneShotRecoveryAllowed (shutdown : Bool) (remaining : Nat) (otherGatesClear : Bool) : Prop :=
  shutdown = false ∧ 0 < remaining ∧ otherGatesClear = true

inductive OneShotStopReason where
  | budgetExhausted | automaticUnavailable
  deriving DecidableEq, Repr

/-- one-shot で観測する報告。本文そのものは含めない。 -/
inductive OneShotObservation where
  | reconnectStarted | reconnectSucceeded | reconnectFailed
  | recoveryStarted | recoveryFinished | recoveryFailed | recoveryUnknown
  | errorStopped (reason : OneShotStopReason)
  deriving DecidableEq, Repr

/-- 一回の Issue one-shot の条件 view。実際の admission、終了と通知受領は仮定しない。 -/
structure OneShotView where
  shutdown : Bool
  remaining : Nat
  otherGatesClear : Bool
  reconnectEligible : Bool
  sendEligible : Bool
  reconnectSucceeded : Bool
  recoveryImpossible : Bool
  stopped : Bool
  /-- error 終了時の通知に対象 batch の本文を出すか。 -/
  bodyShown : Bool
  observations : List OneShotObservation
  deriving DecidableEq, Repr

inductive OneShotEvent where
  | automaticReconnect | automaticSend | errorExit
  /-- 接続と送信は別の結果事象であり、片方をもう片方の receipt にしない。 -/
  | reconnectResult (success : Bool)
  | sendResult (result : Result)
  | other
  deriving DecidableEq, Repr

abbrev OneShotTransition := OneShotView → OneShotEvent → OneShotView → Prop

/--
自動接続と復旧 send の開始はそれぞれ条件を満たし、接続成功を send 成功と混同しない。
接続・送信の実行主体や失敗分類の根拠は別途必要である。
-/
def OneShotSafety (step : OneShotTransition) : Prop :=
  (∀ s t, step s .automaticReconnect t →
    OneShotReconnectAllowed s.shutdown s.remaining ∧
      s.reconnectEligible = true ∧ s.recoveryImpossible = false ∧ s.stopped = false ∧
      .reconnectStarted ∈ t.observations) ∧
  (∀ s t, step s .automaticSend t →
    OneShotRecoveryAllowed s.shutdown s.remaining s.otherGatesClear ∧
      s.sendEligible = true ∧ s.reconnectSucceeded = true ∧ s.recoveryImpossible = false ∧
      s.stopped = false ∧ .reconnectSucceeded ∈ s.observations ∧
      .recoveryStarted ∈ t.observations) ∧
  (∀ s t, step s .errorExit t → t.stopped = true ∧ t.bodyShown = false ∧
    (∀ observation, observation ∈ s.observations → observation ∈ t.observations) ∧
    ((s.remaining = 0 ∧ .errorStopped .budgetExhausted ∈ t.observations) ∨
     (s.recoveryImpossible = true ∧ .errorStopped .automaticUnavailable ∈ t.observations)))

/-- one-shot の新観測を対応する接続・送信事象に結ぶ。履歴初期値の正しさは前提。 -/
def OneShotObservationEvidence (s : OneShotView) (e : OneShotEvent)
    (observation : OneShotObservation) : Prop :=
  match observation, e with
  | .reconnectStarted, .automaticReconnect => True
  | .reconnectSucceeded, .reconnectResult true => .reconnectStarted ∈ s.observations
  | .reconnectFailed, .reconnectResult false => .reconnectStarted ∈ s.observations
  | .recoveryStarted, .automaticSend => s.reconnectSucceeded = true ∧
      .reconnectSucceeded ∈ s.observations
  | .recoveryFinished, .sendResult .finished => .recoveryStarted ∈ s.observations
  | .recoveryFailed, .sendResult .failed => .recoveryStarted ∈ s.observations
  | .recoveryUnknown, .sendResult .unknown => .recoveryStarted ∈ s.observations
  | .errorStopped _, .errorExit => True
  | _, _ => False

def OneShotObservationsSupported (step : OneShotTransition) : Prop :=
  ∀ s e t observation, step s e t → observation ∈ t.observations →
    observation ∉ s.observations → OneShotObservationEvidence s e observation

/-- 条件が満たされた場合の自動操作の選択可能性。時間・成功・公平性は保証しない。 -/
def OneShotOpportunity (step : OneShotTransition) : Prop :=
  (∀ s, OneShotReconnectAllowed s.shutdown s.remaining →
    s.reconnectEligible = true → s.recoveryImpossible = false → s.stopped = false →
      ∃ t, step s .automaticReconnect t) ∧
  (∀ s, OneShotRecoveryAllowed s.shutdown s.remaining s.otherGatesClear →
    s.sendEligible = true → s.reconnectSucceeded = true → s.recoveryImpossible = false →
    s.stopped = false → .reconnectSucceeded ∈ s.observations →
      ∃ t, step s .automaticSend t) ∧
  (∀ s, s.stopped = false → (s.remaining = 0 ∨ s.recoveryImpossible = true) →
      ∃ t, step s .errorExit t)

/-- shutdown 後に復旧 send を新たに開始できない。 -/
theorem oneShotNoStartAfterShutdown {step : OneShotTransition} (h : OneShotSafety step)
    {s t : OneShotView} (stopped : s.shutdown = true) (start : step s .automaticSend t) : False := by
  have allowed := (h.2.1 s t start).1.1
  rw [stopped] at allowed
  contradiction

/-- 有限履歴。各一段は同じ中層状態を共有し、異なる履歴を継ぎ合わせない。 -/
inductive Run (step : Transition) : View → List Event → View → Prop where
  | nil (s : View) : Run step s [] s
  | cons {s u t e es} : step s e u → Run step u es t → Run step s (e :: es) t

/-- 一度結果を確定した直後、その同じ lease に相反する中断結果を確定できない。 -/
theorem resultThenInterruptRequiresNewLease {step : Transition}
    (h : ResultCorrelation step) {s t u : View} {batch : BatchId}
    {attempt : AttemptId} {result : Result} {interrupt : EventId} {ev : ChargeEvidence}
    (first : step s (.result batch attempt result) t)
    (second : step t (.interruptConfirmed batch attempt interrupt ev) u) : False := by
  have settled := (h.1 s t batch attempt result first).2.2.1
  have owned := (h.2 t u batch attempt interrupt ev second).2.2.1
  rcases settled with ⟨ended, _⟩ | ⟨_, _, ended⟩ <;>
    rw [ended] at owned <;> cases owned

/-- ack 保存が未確定なら、対象以外も含め send を開始しない。 -/
theorem ackBlocksAllStarts {step : Transition} (h : StartCorrelation step)
    {s t : View} {request : Request} {source attempt : AttemptId} {batch : BatchId}
    (gate : .ack batch ∈ s.gates) (start : step s (.start request source attempt) t) : False := by
  exact (h s t request source attempt start).2.2.2.1 batch gate

end Ensemble.Flow.DispatchRecovery
