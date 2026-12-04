import «operator-agent».src.watch.«ack-transition-core».Contract

/-!
初期状態からの指定された有限列のみを検査する。全実行・実行層・TS との
同値性を証明しない。各例に対応する TS テストは `index.test.ts` にある。
-/

namespace OperatorAckContractChecks

open OperatorAckContract

/-- イベント列を局所 state に順に適用する。 -/
def run (events : List Event) : State :=
  events.foldl (fun state event => (step state event).state) initialState

/-- 初回要求は ack 1 回を開始する。 -/
def started := step initialState .start
#guard started == ⟨⟨.attempting, 1, 0⟩, [.acknowledge]⟩

/- 初回成功は retry なしに終了する。 -/
#guard run [.start, .ackSucceeded] == ⟨.acknowledged, 1, 0⟩

/-- 失敗直後は通知 1 と 5 秒待機を要求する。 -/
def firstFailure := step started.state .ackFailed
#guard firstFailure == ⟨⟨.waiting, 1, 1⟩, [.notifyAndWait 1 5000]⟩
#guard step firstFailure.state .waitFinished == ⟨⟨.attempting, 2, 1⟩, [.acknowledge]⟩

/- 2 回目・3 回目の失敗もそれぞれの retry 番号を通知する。 -/
#guard step (run [.start, .ackFailed, .waitFinished]) .ackFailed ==
  ⟨⟨.waiting, 2, 2⟩, [.notifyAndWait 2 5000]⟩
#guard step (run [.start, .ackFailed, .waitFinished, .ackFailed, .waitFinished]) .ackFailed ==
  ⟨⟨.waiting, 3, 3⟩, [.notifyAndWait 3 5000]⟩

/- 停止を返した待機の後は再試行しない。 -/
#guard run [.start, .ackFailed, .waitStopped] == ⟨.stopped, 1, 1⟩

/- 2 回失敗して待機した後の成功。 -/
#guard run [.start, .ackFailed, .waitFinished, .ackFailed, .waitFinished,
  .ackSucceeded] == ⟨.acknowledged, 3, 2⟩

/-- 初回と 3 回の retry が失敗すると、それ以上の要求を返さない。 -/
def exhausted :=
  let beforeLast := run [.start, .ackFailed, .waitFinished, .ackFailed,
    .waitFinished, .ackFailed, .waitFinished]
  step beforeLast .ackFailed
#guard exhausted == ⟨⟨.exhausted, 4, 3⟩, []⟩

/- 終了した操作への開始イベントは新しい試行を生まない。 -/
#guard step exhausted.state .start == ⟨exhausted.state, []⟩

/-- 初期状態の開始要求は必ず最初の ack 操作を 1 回要求する。 -/
theorem initialStart :
    step initialState .start = ⟨⟨.attempting, 1, 0⟩, [.acknowledge]⟩ := by
  rfl

#print axioms initialStart

end OperatorAckContractChecks

def temporaryWarning (unused : Nat) : Nat := 0
