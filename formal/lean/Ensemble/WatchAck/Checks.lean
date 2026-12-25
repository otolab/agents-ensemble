import Ensemble.WatchAck.Concrete
import External.Runtime.Prompt.Example

/-! # 具体例

初期状態からの限定されたモデル内履歴。実 runner の到達性や公平性を意味しない。 -/
namespace Ensemble.WatchAck.Checks
open AckReplacement

/-- 初期状態。 -/
def initial : Concrete.State :=
  ⟨⟨.fresh, 1, 2, [], .ready, .idle⟩, OperatorAckContract.initialState⟩

/-- 一回目の送信後。 -/
def sent : Concrete.State :=
  ⟨⟨.sent, 1, 2, [], .inFlight, .idle⟩, OperatorAckContract.initialState⟩

/-- 成功した send の入力・応答と最初の ack 要求。 -/
def startedAck : Concrete.State :=
  ⟨⟨.ack, 1, 2, [2, 3], .settled, .attempting⟩,
    (OperatorAckContract.step OperatorAckContract.initialState .start).state⟩

/-- 初期状態から send を出せる。 -/
theorem sendReachable : Concrete.Step initial .send sent := by
  apply Concrete.Step.send
  apply Composition.Step.send
  · rfl
  · exact Send.Step.begin

/-- 正常成功を相関すると ack が開始される。 -/
theorem successReachable : Concrete.Step sent (.success Agent.Prompt.exampleAttempt) startedAck := by
  apply Concrete.Step.success
  · apply Composition.Step.success
    · rfl
    · rfl
    · exact Send.Step.finish
    · rfl
    · rfl
    · rfl
    · exact Agent.Prompt.exampleSpec
  · rfl

/-- 初回失敗後。 -/
def failed := Concrete.afterAck startedAck .failed
/-- 待機が終わり再試行を要求した後。 -/
def retried := Concrete.afterAck failed .waited
/-- ack 成功後。 -/
def acknowledged := Concrete.afterAck retried .succeeded

/-- 初回失敗は ack ではなく待機を要求する。 -/
theorem failureReachable : Concrete.Step startedAck (.ack .failed .wait) failed := by
  apply Concrete.Step.ack
  · rfl
  · rfl
  · trivial

/-- 待機の完了は同じ ack の再試行を要求する。 -/
theorem retryReachable : Concrete.Step failed (.ack .waited .acknowledge) retried := by
  apply Concrete.Step.ack
  · rfl
  · rfl
  · trivial

/-- 再試行の成功で ack 処理を終える。 -/
theorem acknowledgementReachable : Concrete.Step retried (.ack .succeeded .none) acknowledged := by
  apply Concrete.Step.ack
  · rfl
  · rfl
  · trivial

/-- 失敗後の待機中に停止する例。 -/
def stopped := Concrete.afterAck failed .stop
/-- 停止は別の終端であり、再試行の要求を出さない。 -/
theorem stopReachable : Concrete.Step failed (.ack .stop .none) stopped := by
  apply Concrete.Step.ack
  · rfl
  · rfl
  · trivial

/-- 3 回目の再試行に入った状態。 -/
def retry2 := Concrete.afterAck (Concrete.afterAck retried .failed) .waited
/-- 最後の再試行に入った状態。 -/
def retry3 := Concrete.afterAck (Concrete.afterAck retry2 .failed) .waited
/-- 初回と 3 回の retry の失敗による枯渇。 -/
def exhausted := Concrete.afterAck retry3 .failed

/-- 2 回目の失敗も待機し、次の ack を要求する。 -/
theorem secondFailureReachable :
    Concrete.Step retried (.ack .failed .wait) (Concrete.afterAck retried .failed) := by
  apply Concrete.Step.ack <;> first | rfl | trivial

/-- 2 回目の待機から再試行できる。 -/
theorem secondRetryReachable :
    Concrete.Step (Concrete.afterAck retried .failed) (.ack .waited .acknowledge) retry2 := by
  apply Concrete.Step.ack <;> first | rfl | trivial

/-- 3 回目の失敗も待機する。 -/
theorem thirdFailureReachable :
    Concrete.Step retry2 (.ack .failed .wait) (Concrete.afterAck retry2 .failed) := by
  apply Concrete.Step.ack <;> first | rfl | trivial

/-- 3 回目の待機から最後の再試行を要求できる。 -/
theorem thirdRetryReachable :
    Concrete.Step (Concrete.afterAck retry2 .failed) (.ack .waited .acknowledge) retry3 := by
  apply Concrete.Step.ack <;> first | rfl | trivial

/-- 4 回目の失敗は待機ではなく枯渇になる。 -/
theorem exhaustionReachable : Concrete.Step retry3 (.ack .failed .none) exhausted := by
  apply Concrete.Step.ack
  · rfl
  · rfl
  · trivial

/-- 失敗後に送信口自体へ再送を求めても、親の配線が要求を拒否する。 -/
theorem blockedReachable : Concrete.Step failed .resendRequest failed := by
  apply Concrete.Step.blocked
  apply Composition.Step.rejectResend
  rfl

/-- 開始前に待機完了を渡すのは C の外で、R にも含まれない。 -/
theorem waitBeforeStartOutsideC : ¬ C OperatorAckContract.initialState .waited := by
  simp [C, OperatorAckContract.initialState]

-- 条件外の入力は下層では無視され、ack 再試行ではない。
#guard OperatorAckContract.step OperatorAckContract.initialState .waitFinished ==
  ⟨OperatorAckContract.initialState, []⟩

#guard (Concrete.ackTransition sent .start).effects == [.acknowledge]
#guard (Concrete.ackTransition startedAck .failed).effects == [.notifyAndWait 1 5000]
#guard (Concrete.ackTransition failed .waited).effects == [.acknowledge]
#guard (Concrete.ackTransition retried .succeeded).effects == []
#guard (Concrete.ackTransition failed .stop).effects == []
#guard (Concrete.ackTransition retry3 .failed).effects == []
#guard exhausted.ack.phase == .exhausted
#guard stopped.ack.phase == .stopped

end Ensemble.WatchAck.Checks
