import Ensemble.Bridges.ConductorQueue

/-! 既存の限定モデルに対する検査。TS 全体の到達性や等価性は示さない。 -/
namespace Ensemble.Bridges.ConductorQueue
open Ensemble.Bridges.ConductorDispatchLifecycle
open ConductorTransitionContract.Selection

/- hold 中の pending は保留され、stall は選択される。解除後は全件を一束にする。 -/
#guard (decide (
  let p : Event := { id := 1, kind := .permission, name := "p" }
  let w : Event := { id := 2, kind := .workerCompleted, name := "w" }
  let stall : Event := { id := 3, kind := .stall }
  let d : Driver := { hold := { active := true }, queue := [p, w, stall] }
  let (d, chosen) := chooseDispatch d 0 5 0 none (some 1048576) true
  let (released, q) := setHold d.hold d.queue false
  let (_, next) := chooseDispatch { d with hold := released, queue := q.filter (fun e => e.id != 3) } 0 5 0 none (some 1048576) true
  (d.hold.held.map _root_.ConductorTransitionContract.Selection.Event.id, chosen.map (fun x => x.batch.source), next.map (fun x => x.batch.events.map _root_.ConductorTransitionContract.Selection.Event.id)) =
    ([1, 2], some .stall, some [1, 2])
))
/- 上限到達後は保留された permission だけを選び worker は残る。 -/
#guard (decide (
  let p : Event := { id := 1, kind := .permission, name := "p" }
  let w : Event := { id := 2, kind := .workerCompleted, name := "w" }
  let d : Driver := { hold := { held := [w, p] } }
  let (_, result) := chooseDispatch d 2 2 0 none (some 1048576) true
  result.map (fun x => (x.batch.source, x.batch.events.map _root_.ConductorTransitionContract.Selection.Event.id)) = some (.permission, [1])
))
/- reconnect 成功は後着 reconnect を除去し、失敗は保持する。 -/
#guard (decide (
  let r : Event := { id := 1, kind := .reconnect }
  let r2 : Event := { id := 2, kind := .reconnect }
  let d : Driver := { lifecycle := { agentStatus := .failed }, queue := [r] }
  let (_, picked) := chooseDispatch d 0 0 0 none (some 1048576) true
  let (busy, lease) := beginDispatch d (picked.getD ⟨⟨[], .reconnect⟩, false, false⟩) 1
  let busy := { busy with queue := [r2] }
  let ok := (settleReconnect busy lease.get! true false).toOption.getD busy
  let bad := (settleReconnect busy lease.get! false false).toOption.getD busy
  (ok.queue.length, ok.lifecycle.available, bad.queue.length, bad.lifecycle.available) = (0, true, 1, false)
))

/- 解除直前の queue を回収し、後着 inform と stale permission も処理する。 -/
#guard (decide (
  let pending : Event := { id := 1, kind := .permission, name := "old" }
  let inform : Event := { id := 2, kind := .connectivity, mode := .inform }
  let (h, q) := setHold { active := true } [pending, inform] false
  let (h, q) := prunePermissions h q []
  (h.active, h.held.map _root_.ConductorTransitionContract.Selection.Event.id, q.length) = (false, [2], 0)
))
/- 即時 source は解除済み held に優先し、通常 event は後回しになる。 -/
#guard (decide (
  let w : Event := { id := 1, kind := .workerCompleted, name := "w" }
  let p : Event := { id := 2, kind := .permission }
  let g : Event := { id := 3, kind := .github }
  let d : Driver := { hold := { held := [w] }, queue := [g, p] }
  let (_, selected) := chooseDispatch d 0 0 0 none (some 1048576) true
  let (_, held) := chooseDispatch { d with queue := [g] } 0 0 0 none (some 1048576) true
  (selected.map (fun x => x.batch.source), held.map (fun x => x.batch.source)) = (some .permission, some .held)
))
/- 取得できない lease は選択された reconnect を消費しない。 -/
#guard (decide (
  let r : Event := { id := 1, kind := .reconnect }
  let (l, _) := ({} : Lifecycle).beginSend 1
  let d : Driver := { lifecycle := l, queue := [r] }
  let (_, selected) := chooseDispatch d 0 0 0 none (some 1048576) true
  let (d, lease) := beginDispatch d (selected.getD ⟨⟨[], .reconnect⟩, false, false⟩) 2
  (d.queue.map _root_.ConductorTransitionContract.Selection.Event.id, lease.isNone) = ([1], true)
))
/- 代表操作列の結果を出力する。 -/
#eval (Id.run do
  let p : Event := { id := 1, kind := .permission, name := "p" }
  let stall : Event := { id := 2, kind := .stall }
  let d : Driver := { hold := { active := true }, queue := [p, stall] }
  let (d, chosen) := chooseDispatch d 0 5 0 none (some 1048576) true
  let (h, q) := setHold d.hold [] false
  let (_, released) := chooseDispatch { d with hold := h, queue := q } 0 5 0 none (some 1048576) true
  return (chosen.map (fun x => x.batch.source), released.map (fun x => x.batch.source)))

/- reconnect 成功後の状態と、上限到達後の保留選択を評価する。 -/
#eval (Id.run do
  let r : Event := { id := 1, kind := .reconnect }
  let w : Event := { id := 2, kind := .workerCompleted, name := "w" }
  let p : Event := { id := 3, kind := .permission }
  let d : Driver := { lifecycle := { agentStatus := .failed }, queue := [r], hold := { held := [w, p] } }
  let (_, selected) := chooseDispatch d 2 2 0 none (some 1048576) true
  let (busy, lease) := beginDispatch d (selected.getD ⟨⟨[], .reconnect⟩, false, false⟩) 1
  let ready := (settleReconnect busy lease.get! true false).toOption.getD busy
  let (_, held) := chooseDispatch ready 2 2 0 none (some 1048576) true
  return (ready.lifecycle.state, held.map (fun x => x.batch.source)))

end Ensemble.Bridges.ConductorQueue
