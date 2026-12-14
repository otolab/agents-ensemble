import «core».src.conductor.«transition-core».formal.Send

/-!
# 共有 dispatch lifecycle の現行モデル

対応元はいずれも `packages/core/src/conductor/conductor-dispatch-lifecycle.ts`。

| TypeScript | Lean |
|---|---|
| `ConductorDispatchState` | `DispatchState` |
| `ConductorDispatchLease`, `ConductorReconnectLease` | `Lease` |
| `state`, `available`, `confirmationRequired`, `pendingAttemptId`, `lastFailure`, `canDispatch` | `Lifecycle.state`, `Lifecycle.available`, `Lifecycle.confirmationRequired`, `Lifecycle.pendingAttemptId`, `Lifecycle.lastFailure`, `Lifecycle.canDispatch` |
| `beginSend`, `beginReconnect` | `Lifecycle.beginSend`, `Lifecycle.beginReconnect` |
| `settleSend`, `settleReconnect`, `setAgentAvailable`, `confirmRecovery`, `wake` | `Lifecycle.settleSend`, `Lifecycle.settleReconnect`, `Lifecycle.setAgentAvailable`, `Lifecycle.confirmRecovery`, `Lifecycle.wake` |
| `settleConductorDispatch` | `settleConductorDispatch` |

lease・attention の同期判断は下部 `ConductorTransitionContract.stepConductor` に委譲する。旧 Boolean availability は互換比較用に別途保持し、三状態の正規契約との同値を意味しない。token、sequence、失敗分類、inbox の副作用は実行層に残す。下部 state は各呼び出しで field から組み立て、停止・durable inbox gate はこの process-local モデルでは対象外とする。

本文と metadata は lifecycle の分岐に影響しないため保持しない。inbox は snapshot の recovery ID を attempt ID で表した一覧として保持する。固定 prefix の付加は単射なので重複判定に必要な区別は失われない。複数件の存在を保持し、期限切れ・明示削除は外部から指定した ID を取り除く。commit は予約の検証成功後に期限切れを削除し、重複を検査する。時刻・容量・本文・予約の詳細は inbox の責務として抽象化する。inbox 失敗は issue として保持し、lease を確定する。通知 listener の例外や snapshot の場所が不確定になる場合はモデル化しない。`wake` は状態を変えない。token は一意な自然数として表し、呼び出し側が新しい token を供給する。TS の symbol の同一性は id と attemptId とは別に照合する。
-/

/-! 各操作は coreState を再構成し、inboxBlocked は false、停止関連は既定値とする。
下部 state の started / lastResult 等は連続保持しない。listener 例外・durable gate・再入は未接続。 -/

namespace Ensemble.Bridges.ConductorDispatchLifecycle

/-- 操作の種類。 -/
inductive Kind where
  | send | reconnect
  deriving Repr, DecidableEq, BEq, Inhabited

/-- 公開される lifecycle 状態。 -/
inductive DispatchState where
  | ready | inFlight | reconnecting | unavailable | attention
  deriving Repr, DecidableEq, BEq

/-- recovery の失敗分類。 -/
inductive FailureClass where
  | auth | transport | providerError | cancelled | sendRejected | incompleteStatus
  deriving Repr, DecidableEq, BEq

/-- 発行された lease。payload は lifecycle の判定に使われない。 -/
structure Lease where
  id : Nat
  attemptId : String
  kind : Kind
  token : Nat
  deriving Repr, DecidableEq, BEq, Inhabited

/-- lease と独立した availability、確認対象、直近失敗を持つ状態。 -/
structure Lifecycle where
  sequence : Nat := 0
  activeLease : Option Lease := none
  available : Bool := true
  pendingAttemptId : Option String := none
  lastFailure : Option FailureClass := none
  deriving Repr, DecidableEq, BEq, Inhabited

/-- 実行層が保持する token 等を除いた下部の局所状態。
停止・durable inbox gate はこの旧 process-local モデルの対象外。 -/
def Lifecycle.coreState (s : Lifecycle) : ConductorTransitionContract.ConductorState Unit (fun _ => True) String :=
  { lease := s.activeLease.map fun l =>
      match l.kind with
      | .send => .send l.attemptId ⟨(), trivial⟩
      | .reconnect => .reconnect l.attemptId
    agentStatus := if s.available then .unknown else .failed
    stops := s.pendingAttemptId.toList.map ConductorTransitionContract.ConductorStop.attention }

/-- 公開 state の優先順位を適用する。 -/
def Lifecycle.state (s : Lifecycle) : DispatchState :=
  match s.activeLease with
  | some l => if l.kind == .send then .inFlight else .reconnecting
  | none => if !s.available then .unavailable else if s.pendingAttemptId.isSome then .attention else .ready

/-- 確認対象があるかを返す。 -/
def Lifecycle.confirmationRequired (s : Lifecycle) : Bool := s.pendingAttemptId.isSome

/-- lease がなく、利用可能で、確認待ちでない場合に送信できる。 -/
def Lifecycle.canDispatch (s : Lifecycle) : Bool :=
  ConductorTransitionContract.canDispatch s.coreState

/-- 新しい send lease を発行する。失敗時は状態を変えない。 -/
def Lifecycle.beginSend (s : Lifecycle) (token : Nat) : Lifecycle × Option Lease :=
  let id := s.sequence + 1
  let lease : Lease := ⟨id, toString id, .send, token⟩
  let transition := ConductorTransitionContract.stepConductor s.coreState
    (.sendRequested lease.attemptId ⟨(), trivial⟩)
  if transition.actions.isEmpty then (s, none)
  else ({ s with sequence := id, activeLease := some lease }, some lease)

/-- lease が空なら availability や確認待ちに関係なく reconnect を開始する。 -/
def Lifecycle.beginReconnect (s : Lifecycle) (token : Nat) : Lifecycle × Option Lease :=
  let id := s.sequence + 1
  let lease : Lease := ⟨id, toString id, .reconnect, token⟩
  let transition := ConductorTransitionContract.stepConductor s.coreState (.reconnectRequested lease.attemptId)
  if transition.actions.isEmpty then (s, none)
  else ({ s with sequence := id, activeLease := some lease }, some lease)

/-- settle が送出する inactive lease エラー。 -/
inductive LeaseError where
  | inactiveSend | inactiveReconnect
  deriving Repr, DecidableEq, BEq

/-- 外側の lease は token、id、attemptId と両方の kind を照合する。 -/
def Lifecycle.matches (s : Lifecycle) (lease : Lease) (kind : Kind) : Bool :=
  match s.activeLease with
  | none => false
  | some active => active.token == lease.token && active.id == lease.id &&
      active.attemptId == lease.attemptId && active.kind == kind && lease.kind == kind

/-- send の最終結果。省略された availability と確認指定を区別する。 -/
structure SendOutcome where
  completed : Bool
  failureClass : Option FailureClass := none
  agentAvailable : Option Bool := none
  requiresConfirmation : Option Bool := none
  deriving Repr, DecidableEq, BEq

/-- send lease を解放し、結果と確認 gate を反映する。 -/
def Lifecycle.settleSend (s : Lifecycle) (lease : Lease) (outcome : SendOutcome) : Except LeaseError Lifecycle :=
  if !s.matches lease .send then .error .inactiveSend else
    let result : ConductorTransitionContract.SendOutcome :=
      if outcome.completed then .completed else .failed
    let next := (ConductorTransitionContract.stepConductor s.coreState
      (.sendResult lease.attemptId result (outcome.requiresConfirmation != some false)
        outcome.agentAvailable none)).state
    .ok { s with activeLease := none, available := outcome.agentAvailable.getD s.available, pendingAttemptId := next.attentionAttempt, lastFailure := if outcome.completed then none else outcome.failureClass }

/-- 未送信の matching lease を解放し、結果・確認・直近失敗は変更しない。 -/
def Lifecycle.abortUnsent (s : Lifecycle) (lease : Lease) : Except LeaseError Lifecycle :=
  if !s.matches lease .send then .error .inactiveSend else
    let next := (ConductorTransitionContract.stepConductor s.coreState (.abortUnsent lease.attemptId)).state
    if next.lease.isNone then .ok { s with activeLease := none } else .error .inactiveSend

/-- reconnect の成否を availability に反映し、確認 gate は維持する。 -/
def Lifecycle.settleReconnect (s : Lifecycle) (lease : Lease) (succeeded : Bool) : Except LeaseError Lifecycle :=
  if !s.matches lease .reconnect then .error .inactiveReconnect else
    let next := (ConductorTransitionContract.stepConductor s.coreState
      (.reconnectResult lease.attemptId succeeded)).state
    .ok { s with activeLease := none, available := next.agentAvailable }

/-- availability の外部報告を反映する。 -/
def Lifecycle.setAgentAvailable (s : Lifecycle) (available : Bool) : Lifecycle :=
  let next := (ConductorTransitionContract.stepConductor s.coreState (.availabilityUpdated available)).state
  { s with available := next.agentAvailable }

/-- lease がなく、確認対象と任意の期待 ID が一致すれば gate を解除する。 -/
def Lifecycle.confirmRecovery (s : Lifecycle) (expected : Option String := none) : Lifecycle × Bool :=
  let attempt := expected.orElse (fun _ => s.pendingAttemptId)
  match attempt with
  | none => (s, false)
  | some id =>
    let next := (ConductorTransitionContract.stepConductor s.coreState (.recoveryConfirm id)).state
    ({ s with pendingAttemptId := next.attentionAttempt },
      s.pendingAttemptId.isSome && next.attentionAttempt.isNone)

/-- listener 通知のみの wake は、抽象状態を変更しない。 -/
def Lifecycle.wake (s : Lifecycle) : Lifecycle := s

/-- snapshot の attempt ID を保持する inbox の抽象状態。 -/
structure Inbox where
  snapshots : List String := []
  deriving Repr, DecidableEq, BEq, Inhabited

/-- 期限切れまたは明示削除された ID を外部から反映する。 -/
def Inbox.remove (inbox : Inbox) (ids : List String) : Inbox :=
  { snapshots := inbox.snapshots.filter (fun id => !ids.contains id) }

/-- snapshot が一件以上残っているかを返す。 -/
def Inbox.hasSnapshot (inbox : Inbox) : Bool := !inbox.snapshots.isEmpty

/-- 共通 settle が inbox に対して行った操作。 -/
inductive InboxEffect where
  | none | releaseAttempted | committed
  deriving Repr, DecidableEq, BEq

/-- 共通 settle の失敗理由。 -/
inductive SettlementError where
  | missingReservation | inputTooLarge | commitRejected | duplicateSnapshot | inactiveLease
  deriving Repr, DecidableEq, BEq

/-- 外部 inbox の結果を含む共通 settle への入力。 -/
structure SettlementInput where
  lease : Lease
  workflow : ConductorTransitionContract.Workflow
  status : ConductorTransitionContract.SendStatus
  failureClass : FailureClass
  hasInbox : Bool := false
  hasReservation : Bool := false
  hasOperatorInput : Bool := false
  inputTooLarge : Bool := false
  captureFailure : Bool := true
  commitValid : Bool := true
  expired : List String := []
  agentAvailable : Option Bool := none
  requiresConfirmation : Option Bool := none
  deriving Repr, DecidableEq, BEq

/-- inbox の結果と捕捉された issue、および lifecycle の確定結果。 -/
structure SettlementResult where
  lifecycle : Lifecycle
  inboxEffect : InboxEffect
  inbox : Inbox
  result : Except SettlementError Bool
  failureClass : Option FailureClass := none
  /-- 正常 return に snapshot summary が含まれるか。保持状態は inbox にある。 -/
  snapshot : Bool := false
  /-- inbox の失敗は catch され、lifecycle を確定した後に報告される。 -/
  settlementIssue : Option SettlementError := none
  deriving Repr

/-- claim、inbox 操作、lifecycle 確定の順序を表す。通知例外は対象外。 -/
def settleConductorDispatch (s : Lifecycle) (i : SettlementInput) (initialInbox : Inbox := {}) : SettlementResult := Id.run do
  -- TS claims the matching lease before any reservation or inbox operation.
  if !s.matches i.lease .send then
    return ⟨s, .none, initialInbox, .error .inactiveLease, none, false, none⟩
  let completed := ConductorTransitionContract.isDispatchCompleted i.workflow i.status
  let mut effect := InboxEffect.none
  let mut inbox := initialInbox
  let mut issue : Option SettlementError := none
  if !completed && i.captureFailure && i.hasOperatorInput then
    if !i.hasInbox || !i.hasReservation then
      issue := some .missingReservation
    else if i.inputTooLarge then issue := some .inputTooLarge
    else if !i.commitValid then issue := some .commitRejected
    else
      inbox := inbox.remove i.expired
      if inbox.snapshots.contains i.lease.attemptId then
        issue := some .duplicateSnapshot
      else
        inbox := { snapshots := inbox.snapshots ++ [i.lease.attemptId] }
        effect := .committed
  if effect != .committed && i.hasInbox && i.hasReservation then effect := .releaseAttempted
  let outcome : SendOutcome := if completed then ⟨true, none, none, none⟩ else
    ⟨false, some i.failureClass, i.agentAvailable, if issue.isSome then some true else i.requiresConfirmation⟩
  match s.settleSend i.lease outcome with
  | .error _ => return ⟨s, effect, inbox, .error .inactiveLease, none, false, issue⟩
  | .ok next => return ⟨next, effect, inbox, .ok completed,
      if completed then none else some i.failureClass, effect == .committed, issue⟩

end Ensemble.Bridges.ConductorDispatchLifecycle
