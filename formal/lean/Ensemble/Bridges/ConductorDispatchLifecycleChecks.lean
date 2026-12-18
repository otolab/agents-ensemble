import Ensemble.Bridges.ConductorDispatchLifecycle

/-! 部分比較の有限検査。batch gate や TS 全体の到達性・同値は示さない。 -/
namespace Ensemble.Bridges.ConductorDispatchLifecycle

/- matching send の結果は三状態に反映する。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let success := (s.settleSend lease.get! { result := .completed }).toOption.get!
  let failed := (s.settleSend lease.get! { result := .failed, failureClass := some .transport }).toOption.get!
  let unknown := (s.settleSend lease.get! { result := .unknown }).toOption.get!
  success.agentStatus = .succeeded ∧ success.canDispatch = true ∧
  failed.agentStatus = .failed ∧ failed.canDispatch = false ∧ failed.lastFailure = some .transport ∧
  unknown.agentStatus = .failed ∧ unknown.canDispatch = false
))

/- reconnect の成功は unknown であり、失敗のままでは send を始められない。 -/
#guard (decide (
  let (s, send) := ({} : Lifecycle).beginSend 1
  let failed := (s.settleSend send.get! { result := .failed }).toOption.get!
  let (busy, reconnect) := failed.beginReconnect 2
  let success := (busy.settleReconnect reconnect.get! true).toOption.get!
  let failure := (busy.settleReconnect reconnect.get! false).toOption.get!
  let (_, next) := success.beginSend 3
  (success.agentStatus, success.state, failure.agentStatus, failure.state, next.isSome) =
    (.unknown, .ready, .failed, .unavailable, true)
))

/- stale token は結果を記録せず、未送信 abort は結果を作らない。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let stale := { lease.get! with token := 2 }
  let aborted := (s.abortUnsent lease.get!).toOption.get!
  (s.settleSend stale { result := .completed }).toOption.isNone ∧
    (s.abortUnsent stale).toOption.isNone ∧ aborted.agentStatus = s.agentStatus ∧
    aborted.lastFailure = s.lastFailure ∧ aborted.activeLease = none
))

/- Issue の running は完了扱い、operator-agent は caller が指定した非完了分類になる。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let i : SettlementInput := { lease := lease.get!, workflow := .issue, status := .running, failureClass := .incompleteStatus }
  ((settleConductorDispatch s i).lifecycle.agentStatus,
   (settleConductorDispatch s { i with workflow := .operatorAgent }).lifecycle.agentStatus) =
    (.succeeded, .failed)
))

/- stale lease は inbox 操作より前に拒否される。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let i : SettlementInput := { lease := { lease.get! with token := 2 }, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true }
  let result := settleConductorDispatch s i
  (result.inboxEffect, result.lifecycle.state) = (.none, .inFlight)
))

/- snapshot は接続後の次 send 成功後も inbox に残る。これは batch の再送や配達ではない。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let failed := settleConductorDispatch s { lease := lease.get!, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true }
  let (busy, reconnect) := failed.lifecycle.beginReconnect 2
  let connected := (busy.settleReconnect reconnect.get! true).toOption.get!
  let (next, nextLease) := connected.beginSend 3
  let completed := settleConductorDispatch next { lease := nextLease.get!, workflow := .issue, status := .completed, failureClass := .transport, hasInbox := true, hasReservation := true } failed.inbox
  (completed.lifecycle.canDispatch, completed.inbox.snapshots) = (true, ["1"])
))

/- stale lease は snapshot を作らず、有効な lease はその後も settle できる。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let stale := { lease.get! with token := 2 }
  let failed := settleConductorDispatch s { lease := stale, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true }
  let completed := settleConductorDispatch failed.lifecycle { lease := lease.get!, workflow := .issue, status := .completed, failureClass := .transport } failed.inbox
  (failed.inbox.hasSnapshot, completed.inbox.snapshots, completed.lifecycle.canDispatch,
    match failed.result with | .error .inactiveLease => true | _ => false) = (false, [], true, true)
))

/- duplicate と commit 前の検証失敗を区別し、既存 snapshot を保持する。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let input : SettlementInput := { lease := lease.get!, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true, expired := ["old"] }
  let duplicate := settleConductorDispatch s input { snapshots := ["old", "1", "other"] }
  let rejected := settleConductorDispatch s { input with commitValid := false } { snapshots := ["old"] }
  duplicate.inbox.snapshots = ["1", "other"] ∧ duplicate.settlementIssue = some .duplicateSnapshot ∧
    rejected.inbox.snapshots = ["old"] ∧ rejected.settlementIssue = some .commitRejected
))
end Ensemble.Bridges.ConductorDispatchLifecycle
