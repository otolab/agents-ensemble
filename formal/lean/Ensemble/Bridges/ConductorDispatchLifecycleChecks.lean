import Ensemble.Bridges.ConductorDispatchLifecycle

/-! 既存の限定モデルに対する検査。TS 全体の到達性や等価性は示さない。 -/
namespace Ensemble.Bridges.ConductorDispatchLifecycle

/-! 代表的な操作列。`decide` は実行可能な定義の結果をカーネルで確認する。 -/

/- 正常な send は lease を解放して再び送信可能になる。 -/
#guard (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    ((s.settleSend lease.get! { completed := true }).toOption.map Lifecycle.canDispatch) = some true
))
#eval (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    ((s.settleSend lease.get! { completed := true }).toOption.map Lifecycle.canDispatch) = some true
))

/- 失敗後は availability と確認待ちが独立し、確認しても直近失敗は残る。 -/
#guard (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    let failed := (s.settleSend lease.get! { completed := false, failureClass := some .transport, agentAvailable := some false }).toOption.get!
    let confirmed := failed.confirmRecovery (some "1")
    (failed.state, failed.confirmationRequired, confirmed.2, confirmed.1.state,
      confirmed.1.lastFailure) = (.unavailable, true, true, .unavailable, some .transport)
))
#eval (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    let failed := (s.settleSend lease.get! { completed := false, failureClass := some .transport, agentAvailable := some false }).toOption.get!
    let confirmed := failed.confirmRecovery (some "1")
    (failed.state, failed.confirmationRequired, confirmed.2, confirmed.1.state,
      confirmed.1.lastFailure) = (.unavailable, true, true, .unavailable, some .transport)
))

/- reconnect の成功は確認 gate を残し、失敗は unavailable にする。 -/
#guard (decide (

    let (s, send) := ({} : Lifecycle).beginSend 1
    let failed := (s.settleSend send.get! { completed := false }).toOption.get!
    let (busy, reconnect) := failed.beginReconnect 2
    let success := (busy.settleReconnect reconnect.get! true).toOption.get!
    let failure := (busy.settleReconnect reconnect.get! false).toOption.get!
    (busy.confirmRecovery none |>.2, success.state, failure.state,
      failure.confirmationRequired) = (false, .attention, .unavailable, true)
))
#eval (decide (

    let (s, send) := ({} : Lifecycle).beginSend 1
    let failed := (s.settleSend send.get! { completed := false }).toOption.get!
    let (busy, reconnect) := failed.beginReconnect 2
    let success := (busy.settleReconnect reconnect.get! true).toOption.get!
    let failure := (busy.settleReconnect reconnect.get! false).toOption.get!
    (busy.confirmRecovery none |>.2, success.state, failure.state,
      failure.confirmationRequired) = (false, .attention, .unavailable, true)
))

/- 不一致の確認と期限切れ lease は状態を変更しない。 -/
#guard (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    let stale := { lease.get! with token := 2 }
    ((s.settleSend stale { completed := true }).toOption.isNone, s.confirmRecovery (some "other") |>.2) =
      (true, false)
))
#eval (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    let stale := { lease.get! with token := 2 }
    ((s.settleSend stale { completed := true }).toOption.isNone, s.confirmRecovery (some "other") |>.2) =
      (true, false)
))

/- Issue の running は完了扱いで、operator-agent では失敗になる。 -/
#guard (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    let i : SettlementInput := { lease := lease.get!, workflow := .issue, status := .running, failureClass := .incompleteStatus }
    ((settleConductorDispatch s i).lifecycle.state,
      (settleConductorDispatch s { i with workflow := .operatorAgent }).lifecycle.state) =
        (.ready, .attention)
))
#eval (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    let i : SettlementInput := { lease := lease.get!, workflow := .issue, status := .running, failureClass := .incompleteStatus }
    ((settleConductorDispatch s i).lifecycle.state,
      (settleConductorDispatch s { i with workflow := .operatorAgent }).lifecycle.state) =
        (.ready, .attention)
))

/- stale lease は inbox 操作より前に拒否される。 -/
#guard (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    let i : SettlementInput := { lease := { lease.get! with token := 2 }, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true }
    let result := settleConductorDispatch s i
    (result.inboxEffect, result.lifecycle.state) = (.none, .inFlight)
))
#eval (decide (

    let (s, lease) := ({} : Lifecycle).beginSend 1
    let i : SettlementInput := { lease := { lease.get! with token := 2 }, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true }
    let result := settleConductorDispatch s i
    (result.inboxEffect, result.lifecycle.state) = (.none, .inFlight)
))

/- 失敗時の snapshot は確認後も、次の send 成功後も inbox に残る。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let failed := settleConductorDispatch s { lease := lease.get!, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true }
  let (confirmed, ok) := failed.lifecycle.confirmRecovery (some "1")
  let (next, nextLease) := confirmed.beginSend 2
  let completed := settleConductorDispatch next { lease := nextLease.get!, workflow := .issue, status := .completed, failureClass := .transport, hasInbox := true, hasReservation := true } failed.inbox
  (ok, completed.lifecycle.canDispatch, completed.inbox.snapshots) = (true, true, ["1"])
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

/- 複数件のうち期限切れだけを prune し、duplicate 例外後も結果を保持する。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let input : SettlementInput := { lease := lease.get!, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true, expired := ["old"] }
  let failed := settleConductorDispatch s input { snapshots := ["old", "1", "other"] }
  let remaining := failed.inbox.remove ["1"]
  (failed.inbox.snapshots, remaining.hasSnapshot, (remaining.remove ["other"]).hasSnapshot,
    failed.settlementIssue == some .duplicateSnapshot) = (["1", "other"], true, false, true)
))

/- commit の予約検証失敗は prune より前なので既存 snapshot を変えない。 -/
#guard (decide (
  let (s, lease) := ({} : Lifecycle).beginSend 1
  let failed := settleConductorDispatch s { lease := lease.get!, workflow := .issue, status := .other, failureClass := .transport, hasInbox := true, hasReservation := true, hasOperatorInput := true, commitValid := false, expired := ["old"] } { snapshots := ["old"] }
  failed.inbox.snapshots = ["old"]
))

/- 初期状態を評価できることを確認する。 -/
#eval ({} : Lifecycle).state

end Ensemble.Bridges.ConductorDispatchLifecycle
