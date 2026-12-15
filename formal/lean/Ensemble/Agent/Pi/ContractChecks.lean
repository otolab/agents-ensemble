import Ensemble.Bridges.PiAgent

/-! # AgentSession の有限観測例（#1210）

直接 probe に対応する観測を同じ下部 reducer に与え、部分射影を検査する。ID と帰属は
観測者が与える ghost。Lean は Pi がこれらの trace を実行できることや一般適合を証明しない。
-/
namespace Ensemble.Agent.Pi.Checks
open Ensemble.Agent.Pi
open Ensemble.Bridges.PiAgent
open Ensemble.Flow.AgentBoundary

/-- 明示した利用条件。これだけで settled・書込み・再 open は導かれない。 -/
def controlled : UseConditions := ⟨true, true, true, true, true, true⟩

/-- 通常例の旧 entry。前回の履歴と今回の書込みを区別するための ghost。 -/
def prior : Entry := ⟨5, none, .assistant .stop, .other⟩

/-- 今回の入力の観測と、その entry に対する外部帰属根拠。 -/
def input : Entry := ⟨10, some 5, .user, .current 1⟩

/-- 今回の assistant の観測と、その entry に対する外部帰属根拠。 -/
def answer : Entry := ⟨11, some 10, .assistant .stop, .current 1⟩

/-- 通常 probe を要約した有限列。live、raw、chain、再 open、決着を別々に与える。 -/
def normalTrace : List Event := [
  .entryAdded prior, .promptCall 1, .disposition 1 .started,
  .liveAdded ⟨10, .user⟩, .publicEvent (.messageEnd ⟨10, .user⟩) none,
  .entryAdded input, .liveAdded ⟨11, .assistant .stop⟩,
  .publicEvent (.messageEnd ⟨11, .assistant .stop⟩) none, .entryAdded answer,
  .publicEvent (.agentEnd false) none, .chainObserved [5, 10, 11],
  .reopenObserved (.read [5, 10, 11]), .idleObserved true,
  .publicEvent (.agentSettled false) (some 1), .promptResolved 1]

/-- 通常例の下部状態。 -/
def normal : State := observeTrace {} normalTrace

/-- 通常例の部分射影。 -/
def normalView := project normal 1 controlled

#guard normalView.map (·.currentInput) == some (.present 10)
#guard normalView.map (·.currentAssistant) == some (.present 11)
#guard normalView.map (·.reopened) == some (some [5, 10, 11])
#guard normalView.map (·.idle) == some (some true)
#guard normal.raw.map Entry.id == [5, 10, 11]
#guard normal.leaf == some 11
#guard normal.live.length == 2
#guard normal.projection == []

/-- 通常例を上部条件に渡す view。 -/
def normalUpper : View := normalView.getD
  ⟨0, .pending, none, none, false, .unknown, .unknown, none, [], [], {}⟩

/-- 指定した通常 trace と外部帰属の下で Q1 の観測条件が揃う。一般保証ではない。 -/
theorem normalMeetsQ1 : Q1ControlledResolve normalUpper := by
  intro _ _
  exact ⟨rfl, rfl, trivial⟩

/-- 同じ trace の実再 open 観測は、両 ID を含む。 -/
theorem normalMeetsReadback : Q1Readback normalUpper := by
  intro _ _
  change 10 ∈ [5, 10, 11] ∧ 11 ∈ [5, 10, 11]
  decide

/-- raw が同じでも、再 open を観測しなければ readback にはならない。 -/
def noReadback : State := { normal with reopen := .unobserved }
#guard (project noReadback 1 controlled).map (·.reopened) == some none

/-- 再 open の観測を欠く同じ raw から readback を導けない。 -/
def noReadbackView : View := (project noReadback 1 controlled).getD
  ⟨0, .pending, none, none, false, .unknown, .unknown, none, [], [], {}⟩

/-- 生の entry が同じでも、別の再 open 観測なしでは Q1Readback は成立しない。 -/
theorem noReadbackDoesNotMeetQ1 : ¬ Q1Readback noReadbackView := by
  intro h
  have h' := h rfl rfl
  change False at h'
  exact h'

/-- 差分に user があっても、帰属が unknown なら今回分として確認しない。 -/
def unknownInput : Entry := { input with origin := .unknown }
/-- 未相関の entry を持つ観測列。 -/
def unknownState : State := observeTrace {} [
  .entryAdded prior, .promptCall 1, .entryAdded unknownInput,
  .chainObserved [5, 10], .assess 1 true false, .promptResolved 1]
#guard (project unknownState 1 controlled).map (·.currentInput) == some .unknown
#guard (project unknownState 1 controlled).map (·.currentAssistant) == some .unknown

/-- fresh session の副作用のない handled probe に対応する観測列。
完全な選択 chain と不在の根拠はこの限定 fixture に関する ghost 仮定である。 -/
def handled : State := observeTrace {} [
  .promptCall 1, .disposition 1 .handled, .chainObserved [],
  .assess 1 true true, .idleObserved true, .promptResolved 1]

/-- handled の下部観測を射影した上部 view。 -/
def handledView : View := (project handled 1 controlled).getD
  ⟨0, .pending, none, none, false, .unknown, .unknown, none, [], [], {}⟩
#guard handledView.currentInput == .absentOnChain
#guard handledView.currentAssistant == .absentOnChain
#guard handledView.prompt == .resolved
#guard handledView.use.hold

/-- Q0 は直接 handled probe を写した有限観測とその不在根拠の下では成立しない。
これは全 Pi trace の実装適合・到達性の証明ではない。 -/
theorem handledDoesNotMeetQ0 : ¬ Q0ResolveHasCurrentWrites handledView := by
  intro h
  have h' := h rfl
  change False at h'
  exact h'

/-- 利用条件だけで Q1 の settled・idle・書込みを導けない有限例。 -/
theorem controlledHandledDoesNotMeetQ1 : ¬ Q1ControlledResolve handledView := by
  intro h
  have h' := (h rfl rfl).2.2
  change False at h'
  exact h'

/-- user append 失敗を受けた後の error assistant。成功応答とは限らない。 -/
def errorEntry : Entry := ⟨12, some 5, .assistant .error, .current 1⟩

/-- user が live に残り raw にない append-failure probe の観測。 -/
def appendFailure : State := observeTrace {} [
  .entryAdded prior, .promptCall 1, .liveAdded ⟨10, .user⟩,
  .publicEvent (.messageEnd ⟨10, .user⟩) none, .appendFailed,
  .liveAdded ⟨12, .assistant .error⟩, .entryAdded errorEntry,
  .chainObserved [5, 12], .assess 1 true true, .reopenObserved (.read [5, 12]),
  .idleObserved true, .publicEvent (.agentSettled false) (some 1), .promptResolved 1]
#guard appendFailure.live.contains ⟨10, .user⟩
#guard !(appendFailure.raw.map Entry.id).contains 10
#guard (project appendFailure 1 controlled).map (·.currentInput) == some .absentOnChain
#guard (project appendFailure 1 controlled).map (·.currentAssistant) == some (.present 12)

/-- abort 中の assistant と、その外部帰属根拠。 -/
def abortedEntry : Entry := ⟨13, some 10, .assistant .aborted, .current 1⟩

/-- active stream の abort probe に対応する観測列。queue は明示観測まで変えない。 -/
def abortTrace : List Event := [
  .entryAdded prior, .promptCall 1, .entryAdded input, .followUpCall 20,
  .queuesObserved [] [20], .abortCall, .liveAdded ⟨13, .assistant .aborted⟩,
  .entryAdded abortedEntry, .chainObserved [5, 10, 13],
  .reopenObserved (.read [5, 10, 13]), .publicEvent (.agentEnd false) none,
  .idleObserved true, .publicEvent (.agentSettled true) (some 1),
  .promptResolved 1, .abortResolved]

/-- abort 例の射影。Promise の相互順序を一般化しない。 -/
def abortView : View := (project (observeTrace {} abortTrace) 1 controlled).getD
  ⟨0, .pending, none, none, false, .unknown, .unknown, none, [], [], {}⟩
#guard abortView.followUp == [20]
#guard abortView.currentInput == .present 10
#guard abortView.currentAssistant == .present 13

/-- 両 Promise を await した例でも queue が空とは限らない。 -/
theorem abortDoesNotImplyEmptyQueue : ¬ Q2AwaitedQueuesEmpty abortView := by
  intro h
  have h' := h ⟨rfl, Or.inl rfl⟩
  change ([] : List Nat) = [] ∧ [20] = [] at h'
  simp at h'

end Ensemble.Agent.Pi.Checks
