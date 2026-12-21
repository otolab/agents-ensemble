import «operator-agent».formal.RuntimeComposition

/-! # 停止 operator に対する限定操作

9種類の対象操作と、停止した合成状態の operator 部分の保存。conductor 全体の
不変や実装の全操作・到達性は示さない。 -/

namespace Bridges.StoppedRecovery

open Bridges.Composition
open Bridges.ConductorDispatchLifecycle

/-- #855 の回復操作のうち operator に関わる操作、conductor hold 解除、内部待機。 -/
inductive Action where
  | resumeWatch | reportHoldOff | dispatchHoldOff
  | requestReconnect | beginReconnect (token : Nat) | reconnectResult (success : Bool) | wait
  | sendResult (input : SettlementInput) (now : Nat)
  | retryResult (success : Bool)

/-- 内部待機はこの限定モデルでは状態を変えない。 -/
def apply (s : System) : Action → System
  | .resumeWatch => step s .operatorResumeWatch
  | .reportHoldOff => step s (.operatorHold false)
  | .dispatchHoldOff => step s (.conductorHold false)
  | .requestReconnect => step s .operatorRequestReconnect
  | .beginReconnect token => step s (.operatorBeginReconnect token)
  | .reconnectResult success => step s (.operatorReconnectResult success)
  | .wait => s
  | .sendResult input now => step s (.operatorSendResult input now)
  | .retryResult success => step s (.operatorRetryResult success)

/-- 指定操作は停止した operator を変更しない。 -/
theorem action_preserves_stopped_operator (s : System) (h : s.operator.stopped = true)
    (event : Action) : (apply s event).operator = s.operator := by
  cases event <;> simp [apply, step, h,
    Bridges.OperatorDispatch.Runner.requestReconnect,
    Bridges.OperatorDispatch.Runner.beginReconnect,
    Bridges.OperatorDispatch.Runner.finishRetryRecord]
  case sendResult =>
    split <;> simp

/-- 操作列を同じ具体 System 上で逐次実行する。 -/
def runActions (s : System) (events : List Action) : System := events.foldl apply s

/-- 上記操作の任意の有限列は停止した operator の状態を変えられない。 -/
theorem actions_preserve_stopped_operator (s : System) (h : s.operator.stopped = true)
    (events : List Action) : (runActions s events).operator = s.operator := by
  induction events generalizing s with
  | nil => rfl
  | cons first rest ih =>
    have same := action_preserves_stopped_operator s h first
    have remains : (apply s first).operator.stopped = true := by rw [same]; exact h
    have tail := ih (apply s first) remains
    exact tail.trans same

end Bridges.StoppedRecovery
