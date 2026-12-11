import «core».src.conductor.«transition-core».formal.Hold
import «core».src.conductor.«transition-core».formal.InboxBudget
import «core».src.conductor.«transition-core».formal.History
import «core».src.conductor.«transition-core».formal.InboxPayload
import Ensemble.Vocabulary

/-!
# send と停止・解除の局所契約

一般選択の action と scheduled 観測は `ConductorTransition.dispatchSelection` にまとめた
射影であり、`none` は選択なしではなく未記述・他の入力、`some none` は選択なしを意味する。
選択があった場合は action と scheduled 観測が両方出る。queue 到着と turn 更新の観測・action も
別欄で返し、旧来の action / observation 列には重複して入れない。queue の新規到着は内容を
保持し、選択確定で workflow 付き batch へ membership を移す。

matching lease の開始・結果・confirmation を扱う。開始通知は実 provider 受理ではなく、
result の受理に開始済みを要求しない。失敗と結果不明を区別するが、分類の根拠は
呼出元から与える。明示 reconnect の受理と相関情報のない availability 更新を区別する。
旧無相関 callback は状態を変更しない。相関入力の根拠、待機中の reconnect queue、
実行層、永続化と control transfer は扱わない。未送信 abort は通常 send lease に限る射影であり、inbox send lease には作用しない。成功直後の状態は後続の維持を意味しない。
停止要求と実行層の停止観測を分け、現在の lease を保持する。観測後の send / reconnect 要求の
拒否と再観測時の action は現行の局所決定であり、上部に新規開始禁止を仮定しない。
mode 付き event の現行 session からの接続、開始履歴、判断の根拠、待機終端・遅延観測、
実行層と provider の振る舞いは未接続である。
旧 reconnect は attention を維持するが、batch 相関付き reconnect 成功は対象 attention を解除する。
再送は同一 batch を参照する別入力であり、実行層の自動再送は未接続。
TS の `lastFailureClass` の state は
未射影で、結果の failure class は observation にのみ残る。
-/
namespace ConductorTransitionContract

/-- send を実行する workflow。 -/
inductive Workflow where
  | issue | operatorAgent
  deriving Repr, DecidableEq, BEq

/-- 完了判定に必要な send の status。その他は同じ不完全結果として扱う。 -/
inductive SendStatus where
  | finished | completed | running | other
  deriving Repr, DecidableEq, BEq

/-- workflow に応じて send status が完了を意味するか。 -/
def isDispatchCompleted (workflow : Workflow) (status : SendStatus) : Bool :=
  status == .finished || status == .completed || (workflow == .issue && status == .running)

/-- batch の開始経路は上部・下部の中立 vocabulary を共有する。 -/
abbrev DispatchCause := Ensemble.Vocabulary.DispatchCause

/-- 同一 batch の ordered item ID と元 attempt を保つ selection。 -/
structure Selection (Id : Type := Nat) where
  ids : List Id
  cause : DispatchCause
  batch : Id
  sourceAttempt : Option Id := none
  deriving DecidableEq

/-- 結果の意味。非完了を失敗確定と結果不明に分ける共有語彙。 -/
abbrev SendOutcome := Ensemble.Vocabulary.SendResult

/-- send と明示 reconnect が排他的に所有する局所 lease。 -/
inductive ConductorLease (Payload : Type) (isJsonSerializable : Payload → Prop) (Id : Type) where
  | send (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | inboxSend (attempt : Id)
  | batchSend (batch : InboxBudget.BatchKey Id) (attempt : Id)
  | batchReconnect (operation : Id) (batch : InboxBudget.BatchKey Id)
      (previous : Id) (generation : Nat) (explicit : Bool)
  | reconnect (attempt : Id)

/-- send lease 内で既に開始された自動 reconnect。結果は send と独立に受理する。 -/
structure ActiveReconnect (Id : Type) where
  operation : Id
  batch : InboxBudget.BatchKey Id
  attempt : Id
  generation : Nat
  result : Option Bool := none
  deriving BEq, DecidableEq

/-- 要求で指定された停止理由。実行層が停止を観測した理由とは限らない。 -/
inductive ShutdownMode where
  | close | exit | signal
  deriving DecidableEq, Repr

/-- queue / held の item に属する opaque 内容。所在の正本は hold.queue / held。 -/
structure QueuedContent (Id Payload : Type) (isJsonSerializable : Payload → Prop) where
  id : Id
  payload : BoundaryPayload Payload isJsonSerializable

/-- 順序責務の対象は共通 batch の参照であり、member の複製ではない。 -/
inductive InterruptDisposition where
  | waiting | parked | replaying | fallback
  deriving BEq, DecidableEq, Repr

/-- API 不在 / rejection と、成功 return 後の因果不明を区別する。 -/
inductive CancelWarningReason where
  | apiFailure | causalUnknown
  deriving BEq, DecidableEq, Repr

structure InterruptOrder (Id : Type) where
  batch : InboxBudget.BatchKey Id
  attempt : Id
  generation : Nat
  trigger : Id
  disposition : InterruptDisposition := .waiting
  triggerStarted : Bool := false
  deriving BEq, DecidableEq, Repr

/-- 確認停止は attempt、復旧停止は batch を対象とする。budget 等は inbox gate、hold は別所有。 -/
inductive ConductorStop (Id : Type) where
  | attention (attempt : Id)
  | batchRecovery (batch : InboxBudget.BatchKey Id)
  deriving BEq, ReflBEq, LawfulBEq, DecidableEq, Repr

/-- lease、開始、確認対象と直近結果を独立に保つ局所状態。 -/
structure ConductorState (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  /-- 進行中の send または reconnect lease。待機中要求は含まない。 -/
  lease : Option (ConductorLease Payload isJsonSerializable Id)
  /-- 自動 reconnect は send 中にも存在し、未完了なら send 終了後 lease を継ぐ。 -/
  activeReconnect : Option (ActiveReconnect Id) := none
  /-- agent が send を受け付けられる状態か。 -/
  agentAvailable : Bool
  /-- 対象ごとの確認・batch 復旧停止。複数原因を上書きしない。 -/
  stops : List (ConductorStop Id) := []
  /-- 明示された停止要求の最初の mode。現行 session からの入力接続はない。 -/
  shutdownMode : Option ShutdownMode := none
  /-- 実行層が停止 signal を観測したこと。要求の原因を意味しない。 -/
  executionShutdownObserved : Bool := false
  /-- durable inbox が所有する item、batch と gate。 -/
  inbox : InboxBudget.Core Id := {}
  /-- 永続化前の item。commit 後は inbox.items と payload table に移す。 -/
  inboxAcceptances : List (InboxPending Id Payload isJsonSerializable) := []
  /-- hold 属性が与えられない局所射影の受理待ち。commit は未対応。 -/
  inboxUnclassifiedAcceptances : List (InboxItem Id Payload isJsonSerializable) := []
  /-- hold 属性が与えられない局所射影の pending item。select には使わない。 -/
  inboxUnclassified : List (InboxItem Id Payload isJsonSerializable) := []
  /-- item の payload。存在・membership の正本は inbox.items / batches である。 -/
  inboxPayloads : List (InboxItem Id Payload isJsonSerializable) := []
  /-- batch の notice。存在・membership の正本は inbox.batches である。 -/
  inboxNotices : List (InboxBatch Id Payload isJsonSerializable) := []
  /-- discard が commit した item ID。 -/
  inboxDiscarded : List Id := []
  /-- batch ID を知らない局所入力に含まれる membership。ID を捏造しない。 -/
  inboxAnonymousMemberships : List (List Id) := []
  /-- 局所検査の閾値。TS 比較では3であり、runtime の設定可能性を意味しない。 -/
  inboxLimit : { n : Nat // 0 < n } := ⟨3, by decide⟩
  /-- inbox attempt に表現されていない開始 marker（通常 send や restore 後）。 -/
  unrepresentedStarted : Option Id := none
  /-- 正規受理以後の部分履歴と観測した ID。 -/
  history : History.State Id := {}
  /-- hold と項目の所在。send / reconnect と同じ状態で受け渡す。 -/
  hold : HoldState Id := {}
  /-- 通常 member の唯一の内容 table。所在は queue / held または共通 batch が所有する。 -/
  queuedContents : List (QueuedContent Id Payload isJsonSerializable) := []
  /-- 登録順に維持する対象相関・先行責務。hold の真偽とは独立する。 -/
  interruptOrder : List (InterruptOrder Id) := []

/-- 旧比較用の一件射影。停止判定は全 stops を参照する。 -/
def ConductorState.attentionAttempt {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    (s : ConductorState Payload serializable Id) : Option Id :=
  (s.stops.filterMap fun
    | .attention attempt => some attempt
    | .batchRecovery _ => none).head?

def addAttention {Id : Type} [BEq Id] (stops : List (ConductorStop Id)) (attempt : Id) : List (ConductorStop Id) :=
  if stops.contains (.attention attempt) then stops else stops ++ [.attention attempt]

def clearAttention {Id : Type} [BEq Id] (stops : List (ConductorStop Id)) (attempt : Id) : List (ConductorStop Id) :=
  stops.filter (· != .attention attempt)

def addBatchStop {Id : Type} [BEq Id] (stops : List (ConductorStop Id))
    (batch : InboxBudget.BatchKey Id) : List (ConductorStop Id) :=
  if stops.contains (.batchRecovery batch) then stops else stops ++ [.batchRecovery batch]

def clearBatchStop {Id : Type} [BEq Id] (stops : List (ConductorStop Id))
    (batch : InboxBudget.BatchKey Id) : List (ConductorStop Id) :=
  stops.filter (· != .batchRecovery batch)

/-- 最後の結果は正規履歴の result 列から導出する。 -/
def ConductorState.lastResult {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    (s : ConductorState Payload serializable Id) : Option (Id × SendOutcome) :=
  History.lastResult s.history

/-- availability だけを更新する。`none` は既存値の保持を意味する。受理判定は行わない。 -/
@[simp] def updateAgentAvailability {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) (available : Option Bool) :
    ConductorState Payload isJsonSerializable Id :=
  { state with agentAvailable := available.getD state.agentAvailable }

/-- 完全 restore 以外の inbox 入力。restore は `inboxRestore` を使う。 -/
inductive InboxCoreInput (Id : Type) where
  | select (batch : Id) (items : List Id)
  | start (batch attempt : Id) (origin : InboxBudget.Origin)
  | invoked (attempt : Id)
  | preTransient (attempt : Id)
  | result (attempt : Id) (outcome : InboxBudget.Outcome)
  /-- 因果を確認済みの interrupt 結果。世代は start 時の値と照合する。 -/
  | interruptConfirmed (batch attempt : Id) (generation : Nat)
  | sizeResult (batch : Id) (within : Bool)
  | ackResult (batch : Id) (committed : Bool)
  | discard (batch : Id) (reason : InboxBudget.Reason)
  | discardResult (batch : Id) (reason : InboxBudget.Reason) (committed : Bool)

def InboxCoreInput.toBudget {Id : Type} : InboxCoreInput Id → InboxBudget.Event Id
  | .select batch items => .select batch items
  | .start batch attempt origin => .start batch attempt origin
  | .invoked attempt => .invoked attempt
  | .preTransient attempt => .preTransient attempt
  | .result attempt outcome => .result attempt outcome
  | .interruptConfirmed batch attempt generation => .interruptConfirmed batch attempt generation
  | .sizeResult batch within => .sizeResult batch within
  | .ackResult batch committed => .ackResult batch committed
  | .discard batch reason => .discard batch reason
  | .discardResult batch reason committed => .discardResult batch reason committed

/-- send 局所契約への入力。ID の意味と一意性は呼び出し側の前提。 -/
inductive ConductorEvent (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | sendRequested (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | sendStarted (attempt : Id) (data : BoundaryPayload Payload isJsonSerializable)
  | abortUnsent (attempt : Id)
  | sendResult (attempt : Id) (result : SendOutcome)
      (requiresConfirmation : Bool) (available : Option Bool)
      (failureClass : Option (BoundaryPayload Payload isJsonSerializable))
  | recoveryConfirm (attempt : Id)
  /-- attempt の指定を省略した confirmation。 -/
  | recoveryConfirmUnspecified
  | reconnectRequested (attempt : Id)
  /-- 対象と先行 attempt が確認された reconnect の要求。 -/
  | batchReconnectRequested (operation : Id) (batch : InboxBudget.BatchKey Id)
      (previous : Id) (generation : Nat) (explicit : Bool)
  | batchSendRequested (batch : InboxBudget.BatchKey Id) (attempt : Id)
  /-- 実行層が既に開始した自動操作の登録。start action を再発行しない。 -/
  | automaticReconnectStarted (operation : Id) (batch : InboxBudget.BatchKey Id)
      (attempt : Id) (generation : Nat)
  | automaticReconnectResult (operation : Id) (batch : InboxBudget.BatchKey Id)
      (attempt : Id) (generation : Nat) (success : Bool)
  /-- 進行中 attempt に対する interrupt 適用。trigger は到着済み queue item。 -/
  | interruptBegin (batch : InboxBudget.BatchKey Id) (attempt : Id) (generation : Nat) (trigger : Id)
  | interruptConfirmed (batch : InboxBudget.BatchKey Id) (attempt : Id) (generation : Nat) (trigger : Id)
  | interruptCancelFailed (batch : InboxBudget.BatchKey Id) (attempt : Id) (generation : Nat) (trigger : Id)
  | interruptCausalityUnknown (batch : InboxBudget.BatchKey Id) (attempt : Id) (generation : Nat) (trigger : Id)
  | reconnectResult (attempt : Id) (success : Bool)
  /-- 旧入力は相関不足のため正規 state を更新しない。 -/
  | availabilityUpdated (available : Bool)
  | batchAvailabilityUpdated (batch : InboxBudget.BatchKey Id) (attempt : Id) (generation : Nat) (available : Bool)
  | inboxAccept (pending : InboxPending Id Payload isJsonSerializable)
  /-- 属性を知らない局所射影。存在は追うが commit / 選択を捏造しない。 -/
  | inboxAcceptUnclassified (item : InboxItem Id Payload isJsonSerializable)
  | inboxAcceptResult (item : Id) (committed : Bool)
  /-- 完全 restore 入力。notice は batch と紐付くが、membership を置き換えない。 -/
  | inboxRestore (items : List (InboxPending Id Payload isJsonSerializable))
      (batches : List (InboxBudget.Restored Id × Option (BoundaryPayload Payload isJsonSerializable)))
      (discarded : List Id) (hold : Bool)
  /-- inbox の入力と、result 時に lifecycle が受け取る分類。 -/
  | inboxEvent (event : InboxCoreInput Id) (requiresConfirmation : Bool)
      (available : Option Bool)
      (failureClass : Option (BoundaryPayload Payload isJsonSerializable))
  /-- waiter が受け取った場合、queue には格納しない。内容は caller が渡す。 -/
  | queueArrival (item : HoldItem Id) (payload : BoundaryPayload Payload isJsonSerializable)
      (waiterMatched : Bool)
  | queueRemove (ids : List Id)
  /-- 一般選択の入力。idle と byte 上限は caller が渡す。 -/
  | dispatchSchedule (maxTurns : Nat) (idleAllowed : Bool) (byteLimit : Option Nat)
  /-- 選択と queue/held から batch への移管を一段で確定する。 -/
  | dispatchCommit (batch : Id) (maxTurns : Nat) (idleAllowed : Bool) (byteLimit : Option Nat)
  | continuationConsumed (batch : Selection.Batch Id)
  | batchSettled (source : Selection.Source)
  | turnsAfterBatch (events : List (Selection.Event Id))
  | turnsAfterSend (event : Selection.Event Id)
  | holdSet (enabled : Bool)
  /-- 保留対象は caller の写しではなく正規 queue から決める。 -/
  | holdBuffer
  | holdRemove (ids : List Id)
  /-- `operatorEligible` は caller が選択前の event option が本契約の byte 上限の領域に入るか判定する。 -/
  | holdSelect (maxTurns : Nat) (operatorEligible : Bool)
  | shutdownRequested (mode : ShutdownMode)
  | executionShutdownObserved

/-- 実行層へ返す send または明示 reconnect の要求。 -/
inductive ConductorAction (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | startSend (attempt : Id) (payload : BoundaryPayload Payload isJsonSerializable)
  | startReconnect (attempt : Id)
  /-- 実行側はこの batch key に紐づく順序付き member を参照する。 -/
  | startBatchSend (batch : InboxBudget.BatchKey Id) (attempt : Id) (previous : Option Id)
  | cancelForInterrupt (batch : InboxBudget.BatchKey Id) (attempt : Id) (trigger : Id)
  | interruptWarningNext (batch : InboxBudget.BatchKey Id) (attempt : Id) (generation : Nat)
      (trigger : Id) (reason : CancelWarningReason)
  | holdChanged (status : String) (enabled : Bool) (heldCount : Nat) (flushed : Option Nat)
  | heldSelected (ids : List Id)
  | stallSelected (id : Id)
  | operatorSelected (id : Id)
  /-- 実行層に停止を依頼する。完了したことは意味しない。 -/
  | stopExecution
  /-- gate に阻止され、選択結果を持たない action。 -/
  | selectionBlocked
  /-- held は選ばないが通常 queue の選択結果は未記述。TS の action ではない。 -/
  | selectionWithHeldSuppressed
  /-- 領域外は未記述。TS の action や「選択なし」を意味しない。 -/
  | selectionUnmodelled

/-- send 開始・結果と明示 reconnect 結果の局所観測。data は内容を調べず受け渡す。 -/
inductive ConductorObservation (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  | dispatched (attempt : Id) (data : BoundaryPayload Payload isJsonSerializable)
  | result (attempt : Id) (outcome : SendOutcome)
      (failureClass : Option (BoundaryPayload Payload isJsonSerializable))
  | reconnectResult (attempt : Id) (success : Bool)
  /-- 狭い operator 選択の観測。実開始ではない。 -/
  | operatorScheduled (id : Id)

/-- 再送 request の前置情報。member ではなく、過去の結果を上書きしない。 -/
inductive ReplayReason where
  | reconnectFailed | reconnectUnknown | interrupted
  deriving BEq, DecidableEq, Repr

structure ReplayNotice (Id : Type) where
  previous : Id
  reason : ReplayReason
  deriving BEq, DecidableEq, Repr

/-- 一段の状態、要求、観測。 -/
structure ConductorTransition (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  state : ConductorState Payload isJsonSerializable Id
  actions : List (ConductorAction Payload isJsonSerializable Id)
  observations : List (ConductorObservation Payload isJsonSerializable Id) := []
  /-- inbox helper が返す順序付きの局所作用・観測。 -/
  inboxEffects : List (InboxBudget.Effect Id) := []
  /-- 受理された payload action と commit 観測。 -/
  inboxPayloadActions : List (InboxAction Id Id Payload isJsonSerializable Id) := []
  inboxAccepted : List (InboxItem Id Payload isJsonSerializable) := []
  /-- 一般選択の action と scheduled 観測。外側の none は未記述・他の入力。 -/
  dispatchSelection : Option (Option (DispatchSelection Id)) := none
  /-- queue 到着の accepted 観測と格納の有無。 -/
  queueAccepted : Option (Id × Bool) := none
  /-- turn 更新 action。 -/
  turnsUpdated : Option Nat := none
  /-- 復旧 / 中断再送時、同じ batch とともに送るべき経緯。 -/
  replayNotice : Option (ReplayNotice Id) := none
  /-- Issue 完了判定後に整理可能な worker failure member。外側の整理完了ではない。 -/
  workerFailuresDelivered : List Id := []

/-- inbox gate の空 / 非空は独立した可変 flag にせず、所有状態から導く。 -/
def ConductorState.inboxBlocked {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) : Bool :=
  !state.inbox.gates.isEmpty

/-- inbox の開始はその attempt の invoked から導き、二重に書き込まない。 -/
def ConductorState.started {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type} [BEq Id]
    (state : ConductorState Payload isJsonSerializable Id) : Option Id :=
  match state.lease with
  | some (.inboxSend attempt) | some (.batchSend _ attempt) =>
      match InboxBudget.findAttempt (state.inbox.view state.hold.enabled) attempt with
      | some batch => if batch.attempt.any (·.invoked) then some attempt else state.unrepresentedStarted
      | none => state.unrepresentedStarted
  | _ => state.unrepresentedStarted

/-- 二つの異なる入力が共有する、現行の局所的な停止 gate。 -/
def isShutdown {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) : Bool :=
  state.shutdownMode.isSome || state.executionShutdownObserved

/-- send 要求の gate。空 / 非空だけが与えられる射影でも同じ判定を利用する。 -/
def canDispatchWithBlocked {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) (blocked : Bool) : Bool :=
  state.lease.isNone && state.agentAvailable && state.stops.isEmpty &&
    !isShutdown state && !blocked

/-- 対応対象の lease を workflow に関係なく照合する。 -/
def matchesBatchLease {Payload : Type} {serializable : Payload → Prop} {Id : Type} [BEq Id]
    (state : ConductorState Payload serializable Id) (batch : InboxBudget.BatchKey Id) (attempt : Id) : Bool :=
  match state.lease with
  | some (.batchSend key active) => key == batch && active == attempt
  | some (.inboxSend active) => batch.scope == .durable && active == attempt
  | _ => false

/-- 先行 trigger が未開始ならそれのみ、解除済みなら保留 batch の先頭を優先する。 -/
def interruptAllowsBatch {Id : Type} [BEq Id] (order : List (InterruptOrder Id))
    (hold : Bool) (batch : InboxBudget.Batch Id) : Bool :=
  match order.find? (fun entry => !entry.triggerStarted) with
  | some due => due.disposition != .waiting && batch.items.contains due.trigger
  | none =>
    if hold then batch.phase != .interrupted
    else match order.find? (fun entry => entry.disposition == .parked) with
      | some first => first.batch == batch.id ||
          batch.selectedMembers.any (fun members => !members.isEmpty && members.all (fun e => e.kind == .stall))
      | none => true

/-- 確認済み中断と実開始済みの中間 trigger を逆向きに辿る。各辺は現世代、
    interrupted attempt、履歴の確認と一意な entry を要求する。fuel は有限台帳の長さで、
    policy の鎖長上限ではない。循環・不明・曖昧な参照は拒否する。 -/
def confirmedTriggerChain {Payload : Type} {serializable : Payload → Prop} {Id : Type} [BEq Id]
    (state : ConductorState Payload serializable Id) : Nat → List Id → InboxBudget.BatchKey Id → Id → Bool → Bool
  | 0, _, _, _, _ => false
  | fuel + 1, visited, target, trigger, started =>
    if visited.contains trigger then false else
    match state.interruptOrder.filter (fun e => e.trigger == trigger) with
    | [entry] =>
      if entry.triggerStarted != started || entry.disposition != .parked ||
          InboxBudget.budgetLookup state.inbox.generations entry.batch != entry.generation ||
          !state.history.interruptions.contains (entry.batch, entry.attempt, entry.generation) then false else
      match state.inbox.batches.filter (fun b => b.id == entry.batch) with
      | [b] =>
        if b.phase != .interrupted || !(b.interruptedAttempt.any (fun a =>
            a.id == entry.attempt && a.generation == some entry.generation)) then false
        else if entry.batch == target then true
        else match b.items with
          | [previous] =>
            let facts := state.history.attempts.filter (fun a => a.id == entry.attempt)
            let invoked := match facts with
              | [a] => a.batch == .known entry.batch && a.members == .known [previous] &&
                  a.leaseAccepted && a.invocationObserved
              | _ => false
            b.id.scope == .normal && invoked &&
              confirmedTriggerChain state fuel (trigger :: visited) target previous true
          | _ => false
      | _ => false
    | _ => false

/-- 各 recovery gate を独立照合する。台帳の生成・保存・caller の真正性は別の責務。 -/
def recoveryTriggerGates {Payload : Type} {serializable : Payload → Prop} {Id : Type} [BEq Id]
    (state : ConductorState Payload serializable Id) (trigger : Id) : Bool :=
  !state.hold.enabled && state.activeReconnect.isNone && !state.inbox.gates.isEmpty &&
  state.inbox.gates.all (fun gate => gate.reason == .recovery &&
    confirmedTriggerChain state state.interruptOrder.length [] gate.batch trigger false)

/-- trigger の実開始で先行責務だけを解消する。parked の所在は維持する。 -/
def interruptStarted {Id : Type} [BEq Id] (order : List (InterruptOrder Id))
    (members : List Id) : List (InterruptOrder Id) :=
  (order.map fun entry => if !entry.triggerStarted && entry.disposition != .waiting &&
      members.contains entry.trigger then { entry with triggerStarted := true } else entry).filter
    (fun entry => !(entry.triggerStarted && entry.disposition == .fallback))

/-- cancel 確認に先立つ通常結果は中断とせず、先行 trigger を next として待つ。 -/
def interruptResultFallback {Id : Type} [BEq Id] (order : List (InterruptOrder Id))
    (attempt : Id) (completed : Bool) : List (InterruptOrder Id) :=
  (order.filter (fun entry => !(entry.attempt == attempt && entry.disposition == .replaying && completed))).map
    fun entry => if entry.attempt == attempt && entry.disposition == .waiting then
      { entry with disposition := .fallback }
    else if entry.attempt == attempt && entry.disposition == .replaying then
      { entry with disposition := .parked }
    else entry

/-- 履歴が証明する直近結果だけを再送理由に使い、欠落を unknown と推測しない。 -/
def reconnectNotice {Id : Type} [BEq Id] (history : History.State Id) (previous : Id) : Option (ReplayNotice Id) := do
  let fact ← history.results.find? (fun fact => fact.id == previous)
  let reason ← match fact.result with
    | .normal .failed | .inbox .failed | .inbox .explicitFailure => some ReplayReason.reconnectFailed
    | .normal .unknown | .inbox .unknown => some ReplayReason.reconnectUnknown
    | _ => none
  return ⟨previous, reason⟩

/-- 正規 state の gate 列から判定する。 -/
def canDispatch {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) : Bool :=
  canDispatchWithBlocked state state.inboxBlocked

/-- send 完了時、未完了の自動操作に排他 lease を渡す。 -/
def automaticHandoff {Payload : Type} {serializable : Payload → Prop} {Id : Type} [BEq Id]
    (state : ConductorState Payload serializable Id) (batch : InboxBudget.BatchKey Id) (attempt : Id) :
    Option (ConductorLease Payload serializable Id) :=
  state.activeReconnect.bind fun op =>
    if op.batch == batch && op.attempt == attempt && op.result.isNone then
      some (.batchReconnect op.operation batch attempt op.generation false) else none

/-- 自動成功は reset せず、結果受理後の対象 recovery だけを更新する。 -/
def applyAutomaticSuccess {Payload : Type} {serializable : Payload → Prop} {Id : Type} [DecidableEq Id]
    (state : ConductorState Payload serializable Id) (op : ActiveReconnect Id) :
    ConductorState Payload serializable Id :=
  let view := state.inbox.view state.hold.enabled
  match InboxBudget.findBatch view op.batch with
  | none => state
  | some b =>
    if b.lastAttempt != some op.attempt ||
        InboxBudget.budgetLookup view.generations op.batch != op.generation ||
        (b.phase != .unknown && b.phase != .exhausted) ||
        InboxBudget.budgetLookup view.budget op.batch >= state.inboxLimit.val then state
    else
      let next := InboxBudget.replaceBatch view { b with phase := .unknown, recovery := true }
      { state with inbox := next.core, stops := clearBatchStop state.stops op.batch }

/-- send 終了と reconnect 結果がどちらも済んだ場合だけ操作を閉じる。 -/
def finishAutomaticSend {Payload : Type} {serializable : Payload → Prop} {Id : Type} [DecidableEq Id]
    (before after : ConductorState Payload serializable Id) (batch : InboxBudget.BatchKey Id) (attempt : Id) :
    ConductorState Payload serializable Id :=
  match before.activeReconnect with
  | some op =>
    if op.batch == batch && op.attempt == attempt then
      match op.result with
      | none => { after with lease := automaticHandoff before batch attempt }
      | some success =>
        let done := { after with activeReconnect := none }
        if success then applyAutomaticSuccess done op else done
    else after
  | none => after

/-- 因果不明 / API failure は対象と lease を照合して warning を要求し、結果を待つ。 -/
def cancelUnresolved {Payload : Type} {serializable : Payload → Prop} {Id : Type} [DecidableEq Id]
    (state : ConductorState Payload serializable Id) (batch : InboxBudget.BatchKey Id)
    (attempt : Id) (generation : Nat) (trigger : Id) (reason : CancelWarningReason) :
    ConductorTransition Payload serializable Id :=
  let matching := state.interruptOrder.any fun entry =>
    entry.batch == batch && entry.attempt == attempt && entry.generation == generation &&
      entry.trigger == trigger && entry.disposition == .waiting
  let view := state.inbox.view state.hold.enabled
  let target := (InboxBudget.findBatch view batch).any fun b =>
    b.phase == .sending && b.attempt.any (fun a => a.id == attempt && a.generation == some generation) &&
      InboxBudget.budgetLookup view.generations batch == generation
  if !matching || !matchesBatchLease state batch attempt || !target then { state := state, actions := [] }
  else
    let order := state.interruptOrder.map fun entry =>
      if entry.batch == batch && entry.attempt == attempt && entry.generation == generation &&
          entry.trigger == trigger && entry.disposition == .waiting then
        { entry with disposition := .fallback } else entry
    { state := { state with interruptOrder := order },
      actions := [.interruptWarningNext batch attempt generation trigger reason] }

/--
matching send lease の start は観測を出す。matching send result は開始前でも send を決着し、
未完了の自動 reconnect があれば lease を引き継ぎ、開始観測を生成しない。
confirmation は active lease がなく ID が一致するときだけ解除する。
batch reconnect は対象と世代を照合し、成功時は対象 recovery を更新する。再送は別入力である。
旧無相関 availability は無操作、batch availability は active lease と世代に相関する。
停止要求は最初の mode を記録し、実行停止の観測は毎回 stopExecution action を返す。
これらのイベントは現在の lease・started・lastResult を維持する。
I/O の順序、三値の分類根拠、全入力に対する TS / Flow との対応は含まない。

外側 gate の空 / 非空射影を受ける実装部分。opaque 射影では inbox event を再生しない。
`recoveryGatesComplete` は gate 列が停止の正本である場合だけ caller が指定する。
正規入口 `stepConductor` は正規 state の gate を渡す。opaque 射影の既定値は false。
-/
def stepConductorWithBlocked {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (state : ConductorState Payload isJsonSerializable Id) (blocked : Bool)
    (event : ConductorEvent Payload isJsonSerializable Id) (recoveryGatesComplete : Bool := false) :
    ConductorTransition Payload isJsonSerializable Id :=
  match event with
  | .sendRequested attempt payload =>
      if canDispatchWithBlocked state blocked && state.interruptOrder.isEmpty &&
          !state.history.attempts.any (fun fact => fact.id == attempt) then
        { state := { state with
            lease := some (.send attempt payload)
            history := History.start state.history { id := attempt, leaseAccepted := true } }
          actions := [.startSend attempt payload] }
      else { state := state, actions := [] }
  | .sendStarted attempt data =>
      match state.lease with
      | some (.batchSend batch active) =>
          let view := state.inbox.view state.hold.enabled
          if active != attempt || !(InboxBudget.findBatch view batch).any (fun b => b.attempt.any (·.id == attempt)) then
            { state := state, actions := [] }
          else
            let receipt := InboxBudget.stepDetailed state.inboxLimit view (.invoked attempt)
            if receipt.accepted.isNone then { state := state, actions := [] }
            else
              let members := (InboxBudget.findBatch view batch).map (·.items) |>.getD []
              let next := { state with
                inbox := receipt.state.core
                history := History.applyInbox state.history receipt.accepted
                interruptOrder := interruptStarted state.interruptOrder members }
              { state := next, actions := [], observations := [.dispatched attempt data], inboxEffects := receipt.effects }
      | some (.send active _) =>
          if active = attempt then
            { state := { state with
                unrepresentedStarted := some attempt
                history := History.normalInvoked state.history attempt }, actions := [],
              observations := [.dispatched attempt data] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .abortUnsent attempt =>
      match state.lease with
      | some (.send active _) =>
          if active = attempt then
            { state := { state with
                lease := none
                unrepresentedStarted := none
                history := { state.history with current := none } }, actions := [] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .sendResult attempt outcome requiresConfirmation available failureClass =>
      match state.lease with
      | some (.batchSend batch active) =>
          let view := state.inbox.view state.hold.enabled
          match InboxBudget.findBatch view batch with
          | none => { state := state, actions := [] }
          | some b =>
            if active != attempt || !b.attempt.any (·.id == attempt) then { state := state, actions := [] } else
            let result : InboxBudget.Outcome := match outcome with
              | .completed => .finished | .failed => .failed | .unknown => .unknown
            let receipt := InboxBudget.stepDetailed state.inboxLimit view (.result attempt result)
            if receipt.accepted.isNone then { state := state, actions := [] }
            else
              let contents := if outcome == .completed && batch.scope == .normal then
                state.queuedContents.filter (fun item => !b.items.contains item.id) else state.queuedContents
              let final := { updateAgentAvailability state available with
                inbox := receipt.state.core, queuedContents := contents, lease := none,
                interruptOrder := interruptResultFallback state.interruptOrder attempt (outcome == .completed),
                unrepresentedStarted := none,
                stops := if outcome == .completed then clearBatchStop state.stops batch
                  else addBatchStop state.stops batch,
                history := History.applyInbox state.history receipt.accepted }
              let delivered := if outcome == .completed then
                (b.selectedMembers.getD []).filterMap fun event =>
                  if event.kind == .workerFailed then some event.id else none
                else []
              { state := finishAutomaticSend state final batch attempt, actions := [],
                observations := [.result attempt outcome failureClass],
                inboxEffects := receipt.effects, workerFailuresDelivered := delivered }
      | some (.send active _) =>
          if active = attempt then
            let next := { updateAgentAvailability state available with
              lease := none
              unrepresentedStarted := none
              stops := if outcome == .completed then clearAttention state.stops attempt
                else if requiresConfirmation then addAttention state.stops attempt else state.stops
              history := History.normalResult state.history attempt outcome }
            { state := next, actions := [], observations := [.result attempt outcome failureClass] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .recoveryConfirm attempt =>
      if state.lease.isNone && state.stops.contains (.attention attempt) then
        { state := { state with stops := clearAttention state.stops attempt }, actions := [] }
      else { state := state, actions := [] }
  | .recoveryConfirmUnspecified =>
      if state.lease.isNone then match state.stops with
        | [.attention attempt] => { state := { state with stops := clearAttention state.stops attempt }, actions := [] }
        | _ => { state := state, actions := [] }
      else { state := state, actions := [] }
  | .batchSendRequested batch attempt =>
      if state.history.attempts.any (fun fact => fact.id == attempt) then { state := state, actions := [] }
      else
        let view := state.inbox.view state.hold.enabled
        match InboxBudget.findBatch view batch with
        | none => { state := state, actions := [] }
        | some b =>
          let ownBudgetGate := !state.inbox.gates.isEmpty && b.phase == .unknown && b.recovery &&
            state.inbox.gates.all (fun gate => gate.batch == batch && gate.reason == .budget)
          let ownRecoveryGate := !state.inbox.gates.isEmpty &&
            (b.phase == .interrupted || (b.phase == .unknown && b.recovery)) &&
            state.inbox.gates.all (fun gate => gate.batch == batch && gate.reason == .recovery)
          let triggerRecovery := match state.interruptOrder.find? (fun entry => !entry.triggerStarted) with
            | some due => recoveryGatesComplete && b.id.scope == .normal && b.phase == .ready &&
                b.items == [due.trigger] && recoveryTriggerGates state due.trigger
            | none => false
          let allowed := state.lease.isNone && state.agentAvailable && state.stops.isEmpty &&
            !isShutdown state && (!blocked || ownBudgetGate || ownRecoveryGate || triggerRecovery)
          if !allowed || !interruptAllowsBatch state.interruptOrder state.hold.enabled b then { state := state, actions := [] }
          else
            let origin := if b.phase == .ready then InboxBudget.Origin.initial
              else if b.phase == .interrupted then .interrupt else .reconnect
            let notice := if origin == .interrupt then
                b.interruptedAttempt.map (fun previous => ReplayNotice.mk previous.id .interrupted)
              else if origin == .reconnect then b.lastAttempt.bind (reconnectNotice state.history)
              else none
            let allowedRecovery := if triggerRecovery then state.inbox.gates.map (·.batch) else []
            let receipt := InboxBudget.stepDetailedWithRecovery state.inboxLimit view
              (.start batch attempt origin) allowedRecovery
            if receipt.accepted.isNone || ((origin == .interrupt || origin == .reconnect) && notice.isNone)
            then { state := state, actions := [] }
            else
              let history := History.applyInbox state.history receipt.accepted
              let order := state.interruptOrder.map fun entry =>
                if entry.batch == batch && entry.disposition == .parked then
                  { entry with disposition := .replaying, attempt := attempt } else entry
              let next := { state with
                inbox := receipt.state.core
                history := history
                interruptOrder := order
                lease := some (.batchSend batch attempt) }
              let previous := if origin == .interrupt then b.interruptedAttempt.map (·.id) else b.lastAttempt
              { state := next, actions := [.startBatchSend batch attempt previous],
                inboxEffects := receipt.effects, replayNotice := notice }
  | .batchReconnectRequested operation batch previous generation explicit =>
      let view := state.inbox.view state.hold.enabled
      let eligible := (InboxBudget.findBatch view batch).any fun b =>
        b.lastAttempt == some previous && (b.phase == .unknown || b.phase == .exhausted) &&
          InboxBudget.budgetLookup view.generations batch == generation
      if isShutdown state || state.lease.isSome || !eligible ||
          state.history.reconnects.any (fun fact => fact.id == operation) then
        { state := state, actions := [] }
      else
        { state := { state with lease := some (.batchReconnect operation batch previous generation explicit),
                                history := History.reconnect state.history operation },
          actions := [.startReconnect operation] }
  | .automaticReconnectStarted operation batch attempt generation =>
      let view := state.inbox.view state.hold.enabled
      let target := (InboxBudget.findBatch view batch).any fun b =>
        b.phase == .sending && b.attempt.any (fun a => a.id == attempt && a.generation == some generation) &&
          InboxBudget.budgetLookup view.generations batch == generation
      if isShutdown state || state.activeReconnect.isSome || !matchesBatchLease state batch attempt ||
          !target || state.history.reconnects.any (fun fact => fact.id == operation) then
        { state := state, actions := [] }
      else
        { state := { state with activeReconnect := some ⟨operation, batch, attempt, generation, none⟩,
                                history := History.reconnect state.history operation }, actions := [] }
  | .automaticReconnectResult operation batch attempt generation success =>
      match state.activeReconnect with
      | none => { state := state, actions := [] }
      | some op =>
        let view := state.inbox.view state.hold.enabled
        let sendTarget := (InboxBudget.findBatch view batch).any fun b =>
          b.phase == .sending && b.attempt.any (fun a => a.id == attempt && a.generation == some generation)
        let ownsSend := matchesBatchLease state batch attempt && sendTarget
        let ownsHandoff := match state.lease with
          | some (.batchReconnect id key previous gen false) =>
              id == operation && key == batch && previous == attempt && gen == generation
          | _ => false
        if op.operation != operation || op.batch != batch || op.attempt != attempt ||
            op.generation != generation || op.result.isSome || !(ownsSend || ownsHandoff) ||
            InboxBudget.budgetLookup state.inbox.generations batch != generation then
          { state := state, actions := [] }
        else
          let next := { updateAgentAvailability state (some success) with
            history := History.reconnectResult state.history operation success }
          let final := if ownsSend then { next with activeReconnect := some { op with result := some success } }
            else
              let done := { next with activeReconnect := none, lease := none }
              if success then applyAutomaticSuccess done op else done
          { state := final, actions := [], observations := [.reconnectResult operation success] }
  | .interruptBegin batch attempt generation trigger =>
      let view := state.inbox.view state.hold.enabled
      let target := (InboxBudget.findBatch view batch).any fun b =>
        b.phase == .sending && b.attempt.any (fun a => a.id == attempt && a.generation == some generation) &&
          InboxBudget.budgetLookup view.generations batch == generation
      let triggerPresent := state.hold.queue.any (fun item => item.id == trigger && item.kind == .operatorInput) &&
        state.queuedContents.any (fun item => item.id == trigger)
      if isShutdown state || !matchesBatchLease state batch attempt || !target || !triggerPresent ||
          state.interruptOrder.any (fun entry => entry.trigger == trigger ||
            (entry.batch == batch && entry.disposition != .replaying)) then
        { state := state, actions := [] }
      else
        let entry : InterruptOrder Id := ⟨batch, attempt, generation, trigger, .waiting, false⟩
        let order := if state.interruptOrder.any (fun old => old.batch == batch && old.disposition == .replaying) then
          state.interruptOrder.map (fun old => if old.batch == batch then entry else old)
          else state.interruptOrder ++ [entry]
        let next := { state with
          hold := setHold state.hold true
          interruptOrder := order }
        { state := next, actions := [.cancelForInterrupt batch attempt trigger] }
  | .interruptConfirmed batch attempt generation trigger =>
      let matching := state.interruptOrder.any fun entry =>
        entry.batch == batch && entry.attempt == attempt && entry.generation == generation &&
          entry.trigger == trigger && entry.disposition == .waiting
      if !matching || !matchesBatchLease state batch attempt then { state := state, actions := [] }
      else
        let receipt := InboxBudget.stepDetailed state.inboxLimit (state.inbox.view state.hold.enabled)
          (.interruptConfirmed batch attempt generation)
        if receipt.accepted.isNone then { state := state, actions := [] }
        else
          let order := state.interruptOrder.map fun entry =>
            if entry.batch == batch && entry.attempt == attempt && entry.generation == generation &&
                entry.trigger == trigger && entry.disposition == .waiting then
              { entry with disposition := .parked } else entry
          let next := { state with
            inbox := receipt.state.core
            lease := none
            unrepresentedStarted := none
            interruptOrder := order
            history := History.applyInbox state.history receipt.accepted }
          { state := finishAutomaticSend state next batch attempt, actions := [], inboxEffects := receipt.effects }
  | .interruptCancelFailed batch attempt generation trigger =>
      cancelUnresolved state batch attempt generation trigger .apiFailure
  | .interruptCausalityUnknown batch attempt generation trigger =>
      cancelUnresolved state batch attempt generation trigger .causalUnknown
  | .reconnectRequested attempt =>
      if !isShutdown state && state.lease.isNone && !state.history.reconnects.any (fun fact => fact.id == attempt) then
        { state := { state with
            lease := some (.reconnect attempt)
            history := History.reconnect state.history attempt },
          actions := [.startReconnect attempt] }
      else { state := state, actions := [] }
  | .reconnectResult attempt success =>
      match state.lease with
      | some (.batchReconnect active key previous generation explicit) =>
          let view := state.inbox.view state.hold.enabled
          match InboxBudget.findBatch view key with
          | none => { state := state, actions := [] }
          | some b =>
            if state.activeReconnect.isSome || active != attempt || b.lastAttempt != some previous ||
                InboxBudget.budgetLookup view.generations key != generation ||
                (b.phase != .unknown && b.phase != .exhausted) then { state := state, actions := [] }
            else
              let afterReset := if success && explicit then InboxBudget.resetBatchBudget view key else view
              let below := InboxBudget.budgetLookup afterReset.budget key < state.inboxLimit.val
              let cleared := if success && explicit && below then
                let hadBudget := view.gates.contains ⟨key, .budget⟩
                let gates := InboxBudget.removeGate afterReset.gates ⟨key, .budget⟩
                let gates := if key.scope == .durable && hadBudget then
                  InboxBudget.addGate gates ⟨key, .recovery⟩ else gates
                { afterReset with gates := gates }
                else afterReset
              let nextBatch := if success && below then { b with phase := .unknown, recovery := true } else b
              let next := InboxBudget.replaceBatch cleared nextBatch
              let final := { updateAgentAvailability state (some success) with
                inbox := next.core, lease := none,
                stops := if success && below then clearBatchStop state.stops key else state.stops,
                history := History.reconnectResult state.history attempt success }
              { state := final, actions := [], observations := [.reconnectResult attempt success] }
      | some (.reconnect active) =>
          if active = attempt then
            { state := { updateAgentAvailability state (some success) with
                lease := none
                history := History.reconnectResult state.history attempt success }, actions := [],
              observations := [.reconnectResult attempt success] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .availabilityUpdated _ => { state := state, actions := [] }
  | .batchAvailabilityUpdated batch attempt generation available =>
      let view := state.inbox.view state.hold.enabled
      let target := (InboxBudget.findBatch view batch).any fun b =>
        b.attempt.any (fun a => a.id == attempt && a.generation == some generation) &&
          InboxBudget.budgetLookup view.generations batch == generation
      if !matchesBatchLease state batch attempt || !target then { state := state, actions := [] }
      else { state := { updateAgentAvailability state (some available) with
          history := { state.history with
            availabilityUpdates := state.history.availabilityUpdates ++ [available] } }, actions := [] }
  | .inboxAcceptUnclassified item =>
      let alreadyKnown := knownInboxItemId
        (state.inboxAcceptances.map (fun pending => pending.item.id) ++
          state.inboxUnclassifiedAcceptances.map (·.id))
        (state.inbox.items.map (·.id) ++ state.inboxUnclassified.map (·.id)) state.inboxDiscarded
        ((state.inbox.batches.filter (fun b => b.id.scope == .durable)).map (·.items) ++ state.inboxAnonymousMemberships) item.id
      if alreadyKnown then { state := state, actions := [] }
      else
        { state := { state with inboxUnclassifiedAcceptances := state.inboxUnclassifiedAcceptances ++ [item] }
          actions := []
          inboxPayloadActions := [.persistInboxItem item] }
  | .inboxAccept pending =>
      let id := pending.item.id
      let alreadyKnown := knownInboxItemId
        (state.inboxAcceptances.map (fun pending => pending.item.id) ++
          state.inboxUnclassifiedAcceptances.map (·.id))
        (state.inbox.items.map (·.id) ++ state.inboxUnclassified.map (·.id)) state.inboxDiscarded
        ((state.inbox.batches.filter (fun b => b.id.scope == .durable)).map (·.items) ++ state.inboxAnonymousMemberships) id
      if alreadyKnown then { state := state, actions := [] }
      else
        { state := { state with inboxAcceptances := state.inboxAcceptances ++ [pending] }
          actions := []
          inboxPayloadActions := [.persistInboxItem pending.item] }
  | .inboxAcceptResult id committed =>
      match state.inboxAcceptances.find? (fun pending => pending.item.id == id) with
      | none => { state := state, actions := [] }
      | some pending =>
        let remaining := state.inboxAcceptances.filter (fun item => item.item.id != id)
        if !committed then { state := { state with inboxAcceptances := remaining }, actions := [] }
        else
          let inbox := { state.inbox with items := state.inbox.items ++ [⟨id, pending.exempt⟩] }
          let updated := { state with
            inboxAcceptances := remaining
            inbox := inbox
            inboxPayloads := state.inboxPayloads ++ [pending.item] }
          { state := updated, actions := [], inboxAccepted := [pending.item] }
  | .inboxRestore items batches discarded hold =>
      if !InboxBudget.distinct (batches.map (fun entry => entry.1.id)) then
        { state := state, actions := [] }
      else
      let view := state.inbox.view state.hold.enabled
      let input : InboxBudget.Event Id := .restore
        (items.map fun pending => ⟨pending.item.id, pending.exempt⟩) (batches.map Prod.fst) hold
      let receipt := InboxBudget.stepDetailed state.inboxLimit view input
      let next := receipt.state
      let effects := receipt.effects
      let restoredHistory := History.applyInbox state.history receipt.accepted
      let history := match state.lease with
        | some (.send _ _) => { restoredHistory with current := state.history.current }
        | some (.batchSend key _) =>
          if key.scope == .normal then { restoredHistory with current := state.history.current } else restoredHistory
        | _ => restoredHistory
      let afterInbox := { state with inbox := next.core, history := history }
      let base := if afterInbox.started == state.started then afterInbox
        else { afterInbox with unrepresentedStarted := state.started }
      let updated := { base with
        hold := setHold base.hold hold
        inboxAcceptances := []
        inboxUnclassifiedAcceptances := []
        inboxUnclassified := []
        inboxPayloads := items.map (·.item)
        inboxNotices := batches.map fun (batch, notice) => ⟨batch.id, notice⟩
        inboxDiscarded := discarded
        inboxAnonymousMemberships := [] }
      { state := updated, actions := [], inboxEffects := effects }
  | .inboxEvent input _requiresConfirmation available failureClass =>
      let view := state.inbox.view state.hold.enabled
      let allowed := match input with
        | .select _ ids => canDispatchWithBlocked state blocked &&
            ids.all (fun id => !state.inboxAnonymousMemberships.any (fun members => members.contains id))
        | .start batch attempt origin =>
            state.interruptOrder.isEmpty && !state.history.attempts.any (fun fact => fact.id == attempt) &&
              (if origin == .explicit then
                !isShutdown state && state.lease.isNone && state.agentAvailable &&
                  state.stops.all (fun stop => stop == .batchRecovery (batch : InboxBudget.BatchKey Id))
              else canDispatchWithBlocked state blocked)
        | .interruptConfirmed _ _ _ => false
        | .invoked attempt | .preTransient attempt | .result attempt _ =>
            match state.lease with
            | some (.inboxSend active) => active == attempt
            | _ => false
        | _ => true
      if !allowed then { state := state, actions := [] }
      else
        let receipt := InboxBudget.stepDetailed state.inboxLimit view input.toBudget
        let next := receipt.state
        let effects := receipt.effects
        let afterInbox := { state with
          inbox := next.core
          history := History.applyInbox state.history receipt.accepted
          inboxPayloads := state.inboxPayloads.filter (fun item => next.items.any (fun i => i.id == item.id))
          inboxNotices := state.inboxNotices.filter (fun notice => next.batches.any (fun b => b.id == (notice.id : InboxBudget.BatchKey Id))) }
        -- restore / ack / discard may remove the batch while the outer start marker remains.
        let base := if afterInbox.started == state.started then afterInbox
          else { afterInbox with unrepresentedStarted := state.started }
        match input with
        | .start batch attempt origin =>
            if receipt.accepted.isSome then
              let notice := if origin == .recovery then
                (state.inboxNotices.find? (fun item => item.id == batch)).bind (·.processResumeNotice)
                else none
              let candidate : InboxBatch Id Payload isJsonSerializable := ⟨batch, notice⟩
              { state := { base with lease := some (.inboxSend attempt) }, actions := [],
                inboxEffects := effects, inboxPayloadActions := [recoveryStartCandidate candidate attempt] }
            else { state := state, actions := [], inboxEffects := effects }
        | .discardResult id _ true =>
            let removed := state.inbox.batches.find? (fun batch => batch.id == (id : InboxBudget.BatchKey Id))
            let discarded := match removed with
              | some batch => if next.batches.any (fun b => b.id == (id : InboxBudget.BatchKey Id)) then state.inboxDiscarded
                else (state.inboxDiscarded ++ batch.items).eraseDups
              | none => state.inboxDiscarded
            { state := { base with inboxDiscarded := discarded }, actions := [], inboxEffects := effects }
        | .invoked _ =>
            if receipt.accepted.isNone then { state := state, actions := [] }
            else { state := { base with unrepresentedStarted := none }, actions := [], inboxEffects := effects }
        | .preTransient _ =>
            if receipt.accepted.isNone then { state := state, actions := [] }
            else
              let final := { base with lease := none, unrepresentedStarted := none }
              let final := match receipt.accepted with
                | some (.preTransient b a) => finishAutomaticSend state final b.id a.id
                | _ => final
              { state := final, actions := [], inboxEffects := effects }
        | .interruptConfirmed _ _ _ =>
            if receipt.accepted.isNone then { state := state, actions := [] }
            else { state := { base with lease := none, unrepresentedStarted := none },
                   actions := [], inboxEffects := effects }
        | .result attempt outcome =>
            if receipt.accepted.isNone then { state := state, actions := [] }
            else
              let result : SendOutcome := match outcome with
                | .finished => .completed
                | .unknown => .unknown
                | .failed | .explicitFailure => .failed
              let stops := match receipt.accepted with
                | some (.result batch _ _) =>
                  if result == .completed then clearBatchStop state.stops batch.id
                  else addBatchStop state.stops batch.id
                | _ => state.stops
              let final := { updateAgentAvailability base available with
                lease := none
                interruptOrder := interruptResultFallback state.interruptOrder attempt (result == .completed)
                unrepresentedStarted := none
                stops := stops }
              let final := match receipt.accepted with
                | some (.result b a _) => finishAutomaticSend state final b.id a.id
                | _ => final
              { state := final, actions := [],
                observations := [.result attempt result failureClass], inboxEffects := effects }
        | _ => { state := base, actions := [], inboxEffects := effects }
  | .queueArrival item payload waiterMatched =>
      let alreadyOwned := state.hold.queue.any (fun entry => entry.id == item.id) ||
        state.hold.held.any (fun entry => entry.id == item.id) ||
        state.queuedContents.any (fun entry => entry.id == item.id)
      if alreadyOwned then { state := state, actions := [] }
      else if waiterMatched then
        { state := state, actions := [], queueAccepted := some (item.id, false) }
      else
        let hold := { state.hold with queue := state.hold.queue ++ [item] }
        let next := { state with hold := hold,
                                 queuedContents := state.queuedContents ++ [⟨item.id, payload⟩] }
        { state := next, actions := [], queueAccepted := some (item.id, true) }
  | .queueRemove ids =>
      -- 内容のある item は batch への移管なしに削除しない。
      if state.queuedContents.any (fun entry => ids.contains entry.id) then
        { state := state, actions := [] }
      else
        let hold := { state.hold with queue := state.hold.queue.filter (fun item => !ids.contains item.id) }
        { state := { state with hold := hold }, actions := [] }
  | .dispatchCommit id maxTurns idleAllowed byteLimit =>
      let key : InboxBudget.BatchKey Id := ⟨.normal, id⟩
      let due : Option (InterruptOrder Id) := state.interruptOrder.find? (fun entry => !entry.triggerStarted)
      let triggerRecovery := recoveryGatesComplete && due.any (fun entry => recoveryTriggerGates state entry.trigger)
      let eligible := state.lease.isNone && state.agentAvailable && state.stops.isEmpty &&
        !isShutdown state && (!blocked || triggerRecovery)
      if !eligible || state.inbox.batches.any (fun batch => batch.id == key) then
        { state := state, actions := [] }
      else
        let selection : Option (Option (DispatchSelection Id)) := match due with
          | some entry =>
            if entry.disposition == InterruptDisposition.waiting then none else
            (state.hold.queue.find? (fun item => item.id == entry.trigger)).bind fun item => do
              let event ← selectionEvent item
              if event.kind != .operator then none else
                (Selection.selectBatch [event] state.hold.batchState state.hold.autonomousTurns maxTurns
                  idleAllowed byteLimit).map fun result => some (DispatchSelection.mk result false)
          | none =>
            let candidate := selectDispatch state.hold maxTurns idleAllowed byteLimit
            if !state.hold.enabled && state.interruptOrder.any (fun entry => entry.disposition == InterruptDisposition.parked)
            then (state.hold.queue.find? (fun item => item.kind == .permissionStall)).bind fun item => do
              let event ← selectionEvent item
              if event.kind != .stall then none else
                (Selection.selectBatch [event] state.hold.batchState state.hold.autonomousTurns maxTurns
                  idleAllowed byteLimit).map fun result => some (DispatchSelection.mk result false)
            else candidate
        match selection with
        | some (some selected) =>
          let events := selected.result.batch.events
          let ids := events.map (·.id)
          let source := if selected.fromHeld then state.hold.held else state.hold.queue
          let valid := !ids.isEmpty && InboxBudget.distinct ids &&
            ids.all (fun item => (source.filter (fun entry => entry.id == item)).length == 1 &&
              (state.queuedContents.filter (fun entry => entry.id == item)).length == 1 &&
              !state.inbox.batches.any (fun batch => batch.id.scope == .normal && batch.items.contains item))
          if !valid then { state := state, actions := [] } else
          let exempt := ids.all fun item => (source.find? (fun entry => entry.id == item)).any (fun entry => holdExempt entry.kind)
          let batch : InboxBudget.Batch Id := {
            id := key, items := ids, selectedMembers := some events, exempt := exempt, phase := .ready }
          let inbox := { state.inbox with
            batches := state.inbox.batches ++ [batch]
            budget := InboxBudget.budgetSet state.inbox.budget key 0
            generations := InboxBudget.budgetIncrement state.inbox.generations key }
          let hold := if selected.fromHeld then { state.hold with
              held := state.hold.held.filter (fun item => !ids.contains item.id) }
            else { state.hold with queue := state.hold.queue.filter (fun item => !ids.contains item.id) }
          { state := { state with inbox := inbox, hold := hold }, actions := [],
            dispatchSelection := some (some selected) }
        | _ => { state := state, actions := [] }
  | .dispatchSchedule maxTurns idleAllowed byteLimit =>
      if isShutdown state || blocked then { state := state, actions := [], dispatchSelection := some none }
      else match selectDispatch state.hold maxTurns idleAllowed byteLimit with
        | none => { state := state, actions := [.selectionUnmodelled] }
        | some result => { state := state, actions := [], dispatchSelection := some result }
  | .continuationConsumed batch =>
      { state := { state with hold := { state.hold with
          batchState := Selection.consumeContinuation state.hold.batchState batch } }, actions := [] }
  | .batchSettled source =>
      { state := { state with hold := { state.hold with batchState := Selection.afterSend source } }, actions := [] }
  | .turnsAfterBatch events =>
      let turns := if events.all (fun event => event.kind == .reconnect || event.kind == .recoveryReport) then
          state.hold.autonomousTurns
        else if events.any (fun event => event.kind == .operator) then 0
        else state.hold.autonomousTurns + 1
      { state := { state with hold := { state.hold with autonomousTurns := turns } }, actions := [], turnsUpdated := some turns }
  | .turnsAfterSend event =>
      let turns := if event.kind == .operator then 0 else state.hold.autonomousTurns + 1
      { state := { state with hold := { state.hold with autonomousTurns := turns } }, actions := [], turnsUpdated := some turns }
  | .holdSet enabled =>
      let status := if enabled then (if state.hold.enabled then "updated" else "enabled") else "released"
      { state := { state with hold := setHold state.hold enabled },
        actions := [.holdChanged status enabled state.hold.held.length
          (if enabled then none else some state.hold.held.length)] }
  | .holdBuffer =>
      let next := bufferHold state.hold state.hold.queue
      if state.hold.enabled && !(state.hold.queue.filter isHoldable).isEmpty then
        { state := { state with hold := next },
          actions := [.holdChanged "updated" true next.held.length none] }
      else { state := state, actions := [] }
  | .holdRemove ids =>
      if state.queuedContents.any (fun entry => ids.contains entry.id) then
        { state := state, actions := [] }
      else
        let next := removeHeld state.hold ids
        if next.held.length == state.hold.held.length then { state := state, actions := [] }
        else
          { state := { state with hold := next },
            actions := [.holdChanged "updated" next.enabled next.held.length none] }
  | .holdSelect maxTurns operatorEligible =>
      if isShutdown state || blocked then { state := state, actions := [.selectionBlocked] }
      else if operatorEligible && singleOperatorDomain state.hold then
        match state.hold.queue with
        | [item] => { state := state, actions := [.operatorSelected item.id],
                      observations := [.operatorScheduled item.id] }
        | _ => { state := state, actions := [.selectionUnmodelled] }
      else if singleStallDomain state.hold then
        match state.hold.queue with
        | [item] => { state := state, actions := [.stallSelected item.id] }
        | _ => { state := state, actions := [.selectionUnmodelled] }
      else match selectAllHeld state.hold maxTurns with
        | some ids => { state := state, actions := [.heldSelected ids] }
        | none => { state := state, actions := [if state.hold.enabled then .selectionWithHeldSuppressed else .selectionUnmodelled] }
  | .shutdownRequested mode =>
      { state := { state with shutdownMode := state.shutdownMode.orElse (fun _ => some mode) }, actions := [] }
  | .executionShutdownObserved =>
      { state := { state with executionShutdownObserved := true }, actions := [.stopExecution] }

/-- 正規の一段遷移。gate 判定は必ず正規 inbox state から取る。 -/
def stepConductor {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (state : ConductorState Payload isJsonSerializable Id)
    (event : ConductorEvent Payload isJsonSerializable Id) :
    ConductorTransition Payload isJsonSerializable Id :=
  stepConductorWithBlocked state state.inboxBlocked event true

/-- 不適合 restore は payload / notice / hold 等も含めた外側 state と effect を変更しない。 -/
theorem inboxRestoreDuplicateIdsNoop {Payload : Type} {serializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (state : ConductorState Payload serializable Id)
    (items : List (InboxPending Id Payload serializable))
    (batches : List (InboxBudget.Restored Id × Option (BoundaryPayload Payload serializable)))
    (discarded : List Id) (hold : Bool)
    (h : InboxBudget.distinct (batches.map (fun entry => entry.1.id)) = false) :
    stepConductor state (.inboxRestore items batches discarded hold) =
      { state := state, actions := [] } := by
  simp [stepConductor, stepConductorWithBlocked, h]

end ConductorTransitionContract
