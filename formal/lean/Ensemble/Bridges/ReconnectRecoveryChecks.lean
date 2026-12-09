import Ensemble.Bridges.ReconnectExploration

/-! 同じ限定モデルの追加検査。 -/
namespace Ensemble.Bridges.ReconnectExploration
open Ensemble.Bridges.Composition
open Ensemble.Bridges.ConductorDispatchLifecycle
/-- cap 待ちから operator 入力を処理すると turn が戻り、worker を送れる。 -/
def operatorInputRecoveryTrace : List Event := [
  .operatorMessageDelivered 20 1,
  .conductorBeginSend 4 0 none none true,
  .conductorSendResult {
    lease := ⟨0, "", .send, 0⟩, workflow := .issue,
    status := .finished, failureClass := .transport
  },
  .conductorBeginSend 5 0 none none true
]

/-- 固定された上限待ち状態から、指定列後に対象 worker の send が始まる。 -/
def targetWorkerStarted (trace : List Event) : Bool := Id.run do
  let mut s := blocked
  for event in trace do
    let next := step s event
    let isTargetAttempt := match event with
      | .conductorBeginSend 5 0 none none true => true
      | _ => false
    if isTargetAttempt && next.conductorSend.isSome &&
        !(next.conductor.queue.any (fun item => item.id == 2)) then return true
    s := next
  return false

/- operator send は cap を解除するが、まだ worker send 自体は別の選択である。 -/
#guard (targetWorkerStarted operatorInputRecoveryTrace)
#guard ((tracesUpTo [
  .operatorMessageDelivered 20 1,
  .conductorBeginSend 4 0 none none true,
  .conductorSendResult {
    lease := ⟨0, "", .send, 0⟩, workflow := .issue,
    status := .finished, failureClass := .transport
  },
  .conductorBeginSend 5 0 none none true
] 3).length == 85)
#guard ((tracesUpTo [
  .operatorMessageDelivered 20 1,
  .conductorBeginSend 4 0 none none true,
  .conductorSendResult {
    lease := ⟨0, "", .send, 0⟩, workflow := .issue,
    status := .finished, failureClass := .transport
  },
  .conductorBeginSend 5 0 none none true
] 3).all (fun trace => !targetWorkerStarted trace))

/-- hold は reconnect 成功を妨げないが、解除されるまで worker は held に残る。 -/
def heldAfterSuccessfulReconnect : System :=
  run {} [
    .conductorHold true,
    .conductorEnqueue { id := 2, kind := .workerCompleted, name := "held" },
    .conductorEnqueue { id := 3, kind := .reconnect },
    .conductorBeginReconnect 2,
    .conductorReconnectResult true false
  ]

#guard (decide (
  heldAfterSuccessfulReconnect.conductor.lifecycle.available &&
    heldAfterSuccessfulReconnect.conductor.hold.active &&
    heldAfterSuccessfulReconnect.conductor.hold.held.any (fun item => item.id == 2) &&
    (step heldAfterSuccessfulReconnect (.conductorBeginSend 3 0 none none true)).conductorSend.isNone
))

/-- held worker は hold 解除の後に限り、このモデルで send 可能になる。 -/
def holdRecoveryTrace : List Event := [
  .conductorHold false,
  .conductorBeginSend 3 0 none none true
]

#guard (decide (
  let recovered := run heldAfterSuccessfulReconnect holdRecoveryTrace
  recovered.conductor.lifecycle.available &&
    !recovered.conductor.hold.active &&
    recovered.conductorSend.isSome &&
    !(recovered.conductor.hold.held.any (fun item => item.id == 2))
))


/-!
## reconnect 成功後も自律ターン上限で worker が待つ

利用者には reconnect が成功しても worker 通知が処理されないように見える。
`ReconnectExploration.start` は、最初の worker を送って上限 1 に達した状態。
ここから worker 到着、reconnect 要求、reconnect 開始、成功結果を与えると、
availability は戻るが、次の send 試行でも worker は保留される。上限なしと
上限 2 の対照では同じ列の後に send を開始でき、reconnect 自体は turn 数を
リセットしない。TS では
`packages/core/src/conductor/conductor-session-driver.ts` の
`runConductorSessionDriver`、`packages/core/src/conductor/session/select-dispatch-batch.ts`
の `selectDispatchBatch`、`packages/core/src/conductor/session-policy.ts` の
`canDispatchConductorSend` と `autonomousTurnsAfterConductorBatch` が対応する。

この開始状態と上記4種類・固定値の操作に限れば長さ3以下の85列に該当例はなく、
提示した4操作は最短である。初期状態からの全操作・全値域での最小性ではない。
operator input の到着・send・完了・後続 worker 選択という4操作で再開する。
同じ4記号の長さ3以下85列では対象 worker send は始まらない。別の固定列では
dispatch hold が reconnect 成功後にも残るため worker を held に保ち、hold 解除・
send 開始の後に再開する。これらの列は #855 `ReconnectResumes` の
`EligibleUntilDispatch` 前提を満たさず、弱公平性付き元命題の反例ではない。
TS runner 全体での無限待機の実行可能性、全操作・全値域に対する最小性は未検査。
-/
#guard (ReconnectExploration.blockedAfterSuccessfulReconnect ReconnectExploration.alphabet)
#guard ((Composition.tracesUpTo ReconnectExploration.alphabet 3).all
  (fun trace => !(ReconnectExploration.blockedAfterSuccessfulReconnect trace)))
#guard (ReconnectExploration.targetWorkerStarted ReconnectExploration.operatorInputRecoveryTrace)


end Ensemble.Bridges.ReconnectExploration
