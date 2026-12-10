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
別欄で返し、旧来の action / observation 列には重複して入れない。

matching lease の開始・結果・confirmation を扱う。開始通知は実 provider 受理ではなく、
result の受理に開始済みを要求しない。失敗と結果不明を区別するが、分類の根拠は
呼出元から与える。明示 reconnect の受理と相関情報のない availability 更新を区別する。
後者の正当性や callback の相関、待機中の reconnect queue、実行層、永続化、再送、
control transfer は扱わない。未送信 abort は通常 send lease に限る射影であり、inbox send lease には作用しない。成功直後の状態は後続の維持を意味しない。
停止要求と実行層の停止観測を分け、現在の lease を保持する。観測後の send / reconnect 要求の
拒否と再観測時の action は現行の局所決定であり、上部に新規開始禁止を仮定しない。
mode 付き event の現行 session からの接続、開始履歴、判断の根拠、待機終端・遅延観測、
実行層と provider の振る舞いは未接続である。
reconnect が attention を維持し send を要求しないことは、ADR 0072 と上部
`ReleaseIndependent` に照らした現行の決定の記録である。将来の意図を固定しない。
ADR 0098 / 0099 による変更は #1118 でこの記述を見直す。TS の `lastFailureClass` の state は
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
  | reconnect (attempt : Id)

/-- 要求で指定された停止理由。実行層が停止を観測した理由とは限らない。 -/
inductive ShutdownMode where
  | close | exit | signal
  deriving DecidableEq, Repr

/-- lease、開始、確認対象と直近結果を独立に保つ局所状態。 -/
structure ConductorState (Payload : Type) (isJsonSerializable : Payload → Prop)
    (Id : Type := Nat) where
  /-- 進行中の send または reconnect lease。待機中要求は含まない。 -/
  lease : Option (ConductorLease Payload isJsonSerializable Id)
  /-- agent が send を受け付けられる状態か。 -/
  agentAvailable : Bool
  /-- 確認を待つ attempt。 -/
  attentionAttempt : Option Id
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
  | reconnectResult (attempt : Id) (success : Bool)
  | availabilityUpdated (available : Bool)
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
  /-- waiter が受け取った場合、queue には格納しない。 -/
  | queueArrival (item : HoldItem Id) (waiterMatched : Bool)
  | queueRemove (ids : List Id)
  /-- 一般選択の入力。idle と byte 上限は caller が渡す。 -/
  | dispatchSchedule (maxTurns : Nat) (idleAllowed : Bool) (byteLimit : Option Nat)
  | continuationConsumed (batch : Selection.Batch Id)
  | batchSettled (source : Selection.Source)
  | turnsAfterBatch (events : List (Selection.Event Id))
  | turnsAfterSend (event : Selection.Event Id)
  | holdSet (enabled : Bool)
  | holdBuffer (queue : List (HoldItem Id))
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

/-- inbox gate の空 / 非空は独立した可変 flag にせず、所有状態から導く。 -/
def ConductorState.inboxBlocked {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) : Bool :=
  !state.inbox.gates.isEmpty

/-- inbox の開始はその attempt の invoked から導き、二重に書き込まない。 -/
def ConductorState.started {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type} [BEq Id]
    (state : ConductorState Payload isJsonSerializable Id) : Option Id :=
  match state.lease with
  | some (.inboxSend attempt) =>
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
  state.lease.isNone && state.agentAvailable && state.attentionAttempt.isNone &&
    !isShutdown state && !blocked

/-- 正規 state の gate 列から判定する。 -/
def canDispatch {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    (state : ConductorState Payload isJsonSerializable Id) : Bool :=
  canDispatchWithBlocked state state.inboxBlocked

/--
matching send lease の start は観測を出す。matching send result は開始前でも lease を解放し、
開始観測を生成しない。confirmation は active lease がなく ID が一致するときだけ解除する。
明示 reconnect は matching result で lease を解放し、成否を availability に反映する。
現行の決定に従い、reconnect は attention を解除せず、send action を返さない。
外部 availability 更新は lease と attention を維持し、その入力の相関は仮定しない。
停止要求は最初の mode を記録し、実行停止の観測は毎回 stopExecution action を返す。
これらのイベントは現在の lease・started・lastResult を維持する。
I/O の順序、三値の分類根拠、全入力に対する TS / Flow との対応は含まない。

外側 gate の空 / 非空射影を受ける実装部分。opaque 射影では inbox event を再生しない。
正規入口 `stepConductor` は必ず正規 state の gate を渡す。
-/
def stepConductorWithBlocked {Payload : Type} {isJsonSerializable : Payload → Prop} {Id : Type}
    [DecidableEq Id] (state : ConductorState Payload isJsonSerializable Id) (blocked : Bool)
    (event : ConductorEvent Payload isJsonSerializable Id) :
    ConductorTransition Payload isJsonSerializable Id :=
  match event with
  | .sendRequested attempt payload =>
      if canDispatchWithBlocked state blocked then
        { state := { state with
            lease := some (.send attempt payload)
            history := History.start state.history { id := attempt, leaseAccepted := true } }
          actions := [.startSend attempt payload] }
      else { state := state, actions := [] }
  | .sendStarted attempt data =>
      match state.lease with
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
      | some (.send active _) =>
          if active = attempt then
            let next := { updateAgentAvailability state available with
              lease := none
              unrepresentedStarted := none
              attentionAttempt := if outcome == .completed then none
                else if requiresConfirmation then some attempt else state.attentionAttempt
              history := History.normalResult state.history attempt outcome }
            { state := next, actions := [], observations := [.result attempt outcome failureClass] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .recoveryConfirm attempt =>
      if state.lease.isNone && decide (state.attentionAttempt = some attempt) then
        { state := { state with attentionAttempt := none }, actions := [] }
      else { state := state, actions := [] }
  | .recoveryConfirmUnspecified =>
      if state.lease.isNone && state.attentionAttempt.isSome then
        { state := { state with attentionAttempt := none }, actions := [] }
      else { state := state, actions := [] }
  | .reconnectRequested attempt =>
      if !isShutdown state && state.lease.isNone then
        { state := { state with
            lease := some (.reconnect attempt)
            history := History.reconnect state.history attempt },
          actions := [.startReconnect attempt] }
      else { state := state, actions := [] }
  | .reconnectResult attempt success =>
      match state.lease with
      | some (.reconnect active) =>
          if active = attempt then
            { state := { updateAgentAvailability state (some success) with
                lease := none
                history := History.reconnectResult state.history attempt success }, actions := [],
              observations := [.reconnectResult attempt success] }
          else { state := state, actions := [] }
      | _ => { state := state, actions := [] }
  | .availabilityUpdated available =>
      { state := { updateAgentAvailability state (some available) with
          history := { state.history with
            availabilityUpdates := state.history.availabilityUpdates ++ [available] } }, actions := [] }
  | .inboxAcceptUnclassified item =>
      let alreadyKnown := knownInboxItemId
        (state.inboxAcceptances.map (fun pending => pending.item.id) ++
          state.inboxUnclassifiedAcceptances.map (·.id))
        (state.inbox.items.map (·.id) ++ state.inboxUnclassified.map (·.id)) state.inboxDiscarded
        (state.inbox.batches.map (·.items) ++ state.inboxAnonymousMemberships) item.id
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
        (state.inbox.batches.map (·.items) ++ state.inboxAnonymousMemberships) id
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
      let afterInbox := { state with
        inbox := next.core
        history := History.applyInbox state.history receipt.accepted }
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
  | .inboxEvent input requiresConfirmation available failureClass =>
      let view := state.inbox.view state.hold.enabled
      let allowed := match input with
        | .select _ ids => canDispatchWithBlocked state blocked &&
            ids.all (fun id => !state.inboxAnonymousMemberships.any (fun members => members.contains id))
        | .start _ _ origin =>
            if origin == .explicit then
              !isShutdown state && state.lease.isNone && state.agentAvailable &&
                state.attentionAttempt.isNone
            else canDispatchWithBlocked state blocked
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
          inboxNotices := state.inboxNotices.filter (fun notice => next.batches.any (fun b => b.id == notice.id)) }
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
            let removed := state.inbox.batches.find? (fun batch => batch.id == id)
            let discarded := match removed with
              | some batch => if next.batches.any (fun b => b.id == id) then state.inboxDiscarded
                else (state.inboxDiscarded ++ batch.items).eraseDups
              | none => state.inboxDiscarded
            { state := { base with inboxDiscarded := discarded }, actions := [], inboxEffects := effects }
        | .invoked _ =>
            if receipt.accepted.isNone then { state := state, actions := [] }
            else { state := { base with unrepresentedStarted := none }, actions := [], inboxEffects := effects }
        | .preTransient _ =>
            if receipt.accepted.isNone then { state := state, actions := [] }
            else { state := { base with
              lease := none
              unrepresentedStarted := none }, actions := [], inboxEffects := effects }
        | .result attempt outcome =>
            if receipt.accepted.isNone then { state := state, actions := [] }
            else
              let result : SendOutcome := match outcome with
                | .finished => .completed
                | .unknown => .unknown
                | .explicitFailure => .failed
              let final := { updateAgentAvailability base available with
                lease := none
                unrepresentedStarted := none
                attentionAttempt := if result == .completed then none
                  else if requiresConfirmation then some attempt else state.attentionAttempt }
              { state := final, actions := [],
                observations := [.result attempt result failureClass], inboxEffects := effects }
        | _ => { state := base, actions := [], inboxEffects := effects }
  | .queueArrival item waiterMatched =>
      let hold := if waiterMatched then state.hold else
        { state.hold with queue := state.hold.queue ++ [item] }
      { state := { state with hold := hold }, actions := [], queueAccepted := some (item.id, !waiterMatched) }
  | .queueRemove ids =>
      let hold := { state.hold with queue := state.hold.queue.filter (fun item => !ids.contains item.id) }
      { state := { state with hold := hold }, actions := [] }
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
  | .holdBuffer items =>
      let next := bufferHold state.hold items
      if state.hold.enabled && !(items.filter isHoldable).isEmpty then
        { state := { state with hold := next },
          actions := [.holdChanged "updated" true next.held.length none] }
      else { state := state, actions := [] }
  | .holdRemove ids =>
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
  stepConductorWithBlocked state state.inboxBlocked event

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
