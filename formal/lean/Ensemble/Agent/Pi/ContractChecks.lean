import Ensemble.Bridges.PiAgent

/-! # AgentSession の有限観測例（#1210）

直接 probe に対応する観測を同じ下部 reducer に与え、部分射影を検査する。ID と帰属は
観測者が与える ghost。Lean は Pi がこれらの trace を実行できることや一般適合を証明しない。
-/
namespace Ensemble.Agent.Pi.Checks
open Ensemble.Agent.Pi
open Ensemble.Bridges.PiAgent
open External.Runtime.AgentBoundary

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
  .reopenObserved (.read [5, 10, 11]),
  .publicEvent (.agentSettled false) (some 1), .promptResolved 1, .idleObserved true]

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

/-- user の messageEnd 直後、対応する entryAdded より前の途中観測。 -/
def beforeUserAppend : State := observeTrace {} (normalTrace.take 5)
#guard beforeUserAppend.publicEvents.contains (.messageEnd ⟨10, .user⟩)
#guard !(beforeUserAppend.raw.map Entry.id).contains 10
#guard beforeUserAppend.live.contains ⟨10, .user⟩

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

/-- 各呼出し、決着、既知の run 開始は古い idle 観測を無効にする。 -/
def idleInvalidators : List Event := [
  .promptCall 2, .promptResolved 1, .promptRejected 1,
  .abortCall [1], .abortResolved [1], .abortRejected [1], .publicEvent .agentStart none]
#guard idleInvalidators.all (fun e => (observe normal e).idle == none)

/-- 通常例の settled 後・prompt 決着前にだけ idle を観測した有限列。 -/
def staleQ1 : State := observeTrace {} ((normalTrace.take (normalTrace.length - 2)) ++
  [.idleObserved true, .promptResolved 1])

/-- 決着前の idle を新たな決着の後に持ち越さない。 -/
def staleQ1View : View := (project staleQ1 1 controlled).getD
  ⟨0, .pending, none, none, false, .unknown, .unknown, none, [], [], {}⟩
#guard staleQ1View.idle == none

/-- 他の通常観測が揃っても、古い idle は Q1 を満たさない。 -/
theorem staleIdleDoesNotMeetQ1 : ¬ Q1ControlledResolve staleQ1View := by
  intro h
  have h' := (h rfl rfl).2.1
  change none = some true at h'
  contradiction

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
  .assess 1 true true, .promptResolved 1, .idleObserved true]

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
  .publicEvent (.agentSettled false) (some 1), .promptResolved 1, .idleObserved true]
#guard appendFailure.live.contains ⟨10, .user⟩
#guard !(appendFailure.raw.map Entry.id).contains 10
#guard (project appendFailure 1 controlled).map (·.currentInput) == some .absentOnChain
#guard (project appendFailure 1 controlled).map (·.currentAssistant) == some (.present 12)

/-- abort 中の assistant と、その外部帰属根拠。 -/
def abortedEntry : Entry := ⟨13, some 10, .assistant .aborted, .current 1⟩

/-- active stream の abort probe を要約した有限列。ID と対象は外部相関の ghost。
二つの決着の順序は一例であり probe の相互順序を主張しない。queue と再 open は両決着後。 -/
def abortTrace : List Event := [
  .promptCall 1, .entryAdded { input with parent := none }, .followUpCall 20,
  .abortCall [1], .liveAdded ⟨13, .assistant .aborted⟩, .entryAdded abortedEntry,
  .publicEvent (.agentSettled true) (some 1), .promptResolved 1, .abortResolved [1],
  .idleObserved true, .queuesObserved [] [20], .chainObserved [10, 13],
  .reopenObserved (.read [10, 13])]

/-- abort 例の射影。Promise の相互順序を一般化しない。 -/
def abortView : View := (project (observeTrace {} abortTrace) 1 controlled).getD
  ⟨0, .pending, none, none, false, .unknown, .unknown, none, [], [], {}⟩
#guard abortView.followUp == [20]
#guard abortView.currentInput == .present 10
#guard abortView.currentAssistant == .present 13
#guard abortView.idle == some true
#guard abortView.abort == some .resolved

/-- 対象に相関した abort と prompt の両決着をこの有限例で確認できる。 -/
theorem abortBothAwaited : BothAwaited abortView := ⟨Or.inl rfl, Or.inl rfl⟩

/-- 相関済みの両決着と、その後の idle 観測をこの有限例で確認できる。 -/
theorem abortMeetsQ2Idle : Q2AwaitedIsIdle abortView := by
  intro _
  rfl

/-- 対象 prompt と abort の両決着前に読んだ idle は Q2 の材料に残らない。 -/
def staleQ2 : State := observeTrace {} [
  .promptCall 1, .abortCall [1], .idleObserved true, .promptResolved 1, .abortResolved [1]]
/-- 古い idle を含む例を上部に射影する。 -/
def staleQ2View : View := (project staleQ2 1 controlled).getD
  ⟨0, .pending, none, none, false, .unknown, .unknown, none, [], [], {}⟩
#guard staleQ2View.idle == none
-- いずれの決着順でも、最初の決着後・最後の決着前の idle は無効になる。
#guard (observeTrace {} [.promptCall 1, .abortCall [1], .promptResolved 1,
  .idleObserved true, .abortResolved [1]]).idle == none
#guard (observeTrace {} [.promptCall 1, .abortCall [1], .abortResolved [1],
  .idleObserved true, .promptResolved 1]).idle == none

/-- 両決着しても、決着前の idle 観測は Q2 を満たさない。 -/
theorem staleIdleDoesNotMeetQ2 : ¬ Q2AwaitedIsIdle staleQ2View := by
  intro h
  have h' := h ⟨Or.inl rfl, Or.inl rfl⟩
  change none = some true at h'
  contradiction

/-- abort の対象が別 call の場合、session の直近 abort は call 1 に射影されない。 -/
def unrelatedAbort : State := observeTrace {} [
  .promptCall 1, .promptCall 2, .abortCall [2], .abortResolved [2],
  .promptResolved 1, .promptResolved 2, .idleObserved true]
/-- 未相関 call 1 の view。 -/
def unrelatedView : View := (project unrelatedAbort 1 controlled).getD
  ⟨0, .pending, none, none, false, .unknown, .unknown, none, [], [], {}⟩
#guard unrelatedAbort.abort == some .resolved
#guard unrelatedView.abort == none
#guard (project unrelatedAbort 2 controlled).map (·.abort) == some (some .resolved)
#guard (project (observeTrace {} [.promptCall 1, .abortCall [], .abortResolved []]) 1 controlled).map (·.abort) == some none

/-- 未相関の session abort は対象 call の BothAwaited を満たさない。 -/
theorem unrelatedAbortNotBothAwaited : ¬ BothAwaited unrelatedView := by
  intro h
  have h' := h.1
  change (none : Option External.Runtime.AgentBoundary.PromiseState) = some .resolved ∨
    none = some External.Runtime.AgentBoundary.PromiseState.rejected at h'
  simp at h'

/-- 両 Promise を await した例でも queue が空とは限らない。 -/
theorem abortDoesNotImplyEmptyQueue : ¬ Q2AwaitedQueuesEmpty abortView := by
  intro h
  have h' := h ⟨Or.inl rfl, Or.inl rfl⟩
  change ([] : List Nat) = [] ∧ [20] = [] at h'
  simp at h'

/-! ## 採用仕様と有限観測の接続

列の時点、接続面への提供、実際の最終応答と生成・処理の対応は有限例に与える値であり、
Pi が一般にこれらを供給することや実際の対応を証明しない。 -/

def adoptedUse : AgentUse := ⟨true, true, true, true, true⟩

/-- 応答の提供と実際の最終応答を別々に与えた通常有限例。 -/
def adoptedNormal : PromptAttempt :=
  (projectAttempt normal 1 adoptedUse [5] [5, 10, 11] 10
    (some (11, .stop)) (some (11, .stop)) [11]).getD
    ⟨adoptedUse, .pending, [], [], 0, none, none, []⟩

theorem adoptedNormalSpec : PromptSpec adoptedNormal := by
  constructor
  · intro _ _; exact ⟨[10, 11], rfl⟩
  · rfl
  · intro response reason h
    change some (11, RunEnd.stop) = some (response, reason) at h
    cases h
    change 11 ∈ [11]
    simp
  · intro response _ h
    change some (11, RunEnd.stop) = some (response, .stop) at h
    cases h
    exact ⟨[], [], [], rfl⟩

theorem adoptedNormalSuccess : PromptSucceeded adoptedNormal := ⟨rfl, 11, rfl⟩

/-- 前置・tool・後置を含む人工例。固定 grammar は要求しない。 -/
def mixedTrace : State := observeTrace {} [
  .entryAdded prior, .promptCall 1, .disposition 1 .started,
  .entryAdded ⟨9, some 5, .system, .current 1⟩, .entryAdded { input with parent := some 9 },
  .entryAdded ⟨12, some 10, .assistant .toolUse, .current 1⟩,
  .entryAdded ⟨13, some 12, .toolResult, .current 1⟩,
  .entryAdded ⟨11, some 13, .assistant .stop, .current 1⟩,
  .entryAdded ⟨20, some 11, .other, .current 1⟩,
  .publicEvent (.agentSettled false) (some 1), .promptResolved 1,
  .chainObserved [5, 9, 10, 12, 13, 11, 20]]
def mixedAttempt : PromptAttempt :=
  (projectAttempt mixedTrace 1 adoptedUse [5] [5, 9, 10, 12, 13, 11, 20] 10
    (some (11, .stop)) (some (11, .stop)) [12, 11]).getD adoptedNormal

theorem mixedAttemptSpec : PromptSpec mixedAttempt := by
  constructor
  · intro _ _; exact ⟨[9, 10, 12, 13, 11, 20], rfl⟩
  · rfl
  · intro response reason h
    change some (11, RunEnd.stop) = some (response, reason) at h
    cases h
    change 11 ∈ [12, 11]
    simp
  · intro response _ h
    change some (11, RunEnd.stop) = some (response, .stop) at h
    cases h
    exact ⟨[9], [12, 13], [20], rfl⟩

theorem normalSuccessAtResolve :
    adoptedNormal.promise = .resolved ∧ Preserves adoptedNormal.before adoptedNormal.atSettlement ∧
      ∃ response, adoptedNormal.provided = some (response, .stop) ∧ AddsPrompt adoptedNormal response :=
  successAtResolve adoptedNormal adoptedNormalSpec adoptedNormalSuccess

/-- 提供を省いたり、古い応答を流用しても観測提供・生成の義務は満たさない。 -/
def omittedFinal : PromptAttempt := { adoptedNormal with provided := none }
theorem omittedFinalViolatesSpec : ¬ PromptSpec omittedFinal := by
  intro spec
  have h := spec.observesFinal
  change none = some (11, RunEnd.stop) at h
  contradiction

def oldFinal : PromptAttempt := { adoptedNormal with provided := some (5, .stop), actualFinal := some (5, .stop) }
theorem oldFinalViolatesSpec : ¬ PromptSpec oldFinal := by
  intro spec
  have h := spec.finalGenerated 5 .stop rfl
  change 5 ∈ [11] at h
  simp at h

/-- 成功条件と列所属は独立。書込み欠落は義務違反。 -/
def missingWrites : PromptAttempt := { adoptedNormal with atSettlement := [5] }

theorem successWithoutWritesViolatesSpec : ¬ PromptSpec missingWrites := by
  intro spec
  have added := spec.successAdds 11 rfl rfl
  change ∃ leading middle suffix, [5] = [5] ++ leading ++ [10] ++ middle ++ [11] ++ suffix at added
  rcases added with ⟨leading, middle, suffix, h⟩
  have lengths := congrArg List.length h
  simp at lengths

def normalRecords : SessionRecords :=
  ⟨fun p => p = adoptedNormal, fun _ => False, fun _ => False, fun _ => False, fun _ => False⟩

theorem normalRecordsAdopted : AdoptedAgentContract normalRecords := by
  constructor
  · intro p hp; cases hp; exact adoptedNormalSpec
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h
  · intro _ _ h; exact False.elim h
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h

theorem normalRecordsHaveSuccess : ∃ p, normalRecords.prompts p ∧ PromptSucceeded p :=
  ⟨adoptedNormal, rfl, adoptedNormalSuccess⟩

/-- 実際に発生した違反記録を結果により除外しない集合の有限例。 -/
def missingRecords : SessionRecords :=
  { normalRecords with prompts := fun p => p = adoptedNormal ∨ p = missingWrites }

theorem missingRecordsNotAdopted : ¬ AdoptedAgentContract missingRecords := by
  intro h
  exact successWithoutWritesViolatesSpec (h.prompt missingWrites (Or.inr rfl))

/-- 429 直接 fixture の限定観測を要約。接続面への今回応答の相関は別途与える。 -/
def retryAfterFailedInput : State := observeTrace {} [
  .entryAdded ⟨5, none, .user, .other⟩, .promptCall 1, .disposition 1 .started,
  .liveAdded ⟨10, .user⟩, .appendFailed,
  .entryAdded ⟨12, some 5, .assistant .error, .current 1⟩,
  .publicEvent (.retry (.start 1)) none,
  .entryAdded ⟨11, some 12, .assistant .stop, .current 1⟩,
  .publicEvent (.agentSettled false) (some 1), .promptResolved 1,
  .chainObserved [5, 12, 11]]
#guard !(retryAfterFailedInput.raw.map Entry.id).contains 10

def failedRetryAttempt : PromptAttempt :=
  (projectAttempt retryAfterFailedInput 1 adoptedUse [5] [5, 12, 11] 10
    (some (11, .stop)) (some (11, .stop)) [11]).getD adoptedNormal

/-- 与えた応答相関の下で、成功と Agent 義務違反が同時に成立する。 -/
theorem retrySuccessViolatesSpec :
    PromptSucceeded failedRetryAttempt ∧ ¬ PromptSpec failedRetryAttempt := by
  refine ⟨⟨rfl, 11, rfl⟩, ?_⟩
  intro spec
  have added := spec.successAdds 11 rfl rfl
  change ∃ leading middle suffix,
    [5, 12, 11] = [5] ++ leading ++ [10] ++ middle ++ [11] ++ suffix at added
  rcases added with ⟨leading, middle, suffix, h⟩
  have member : 10 ∈ [5, 12, 11] := by rw [h]; simp
  simp at member

/-- queued followUp を含む直接 probe の順序を要約。応答 31 をこの call に提供した
という対応は有限例に与えるもので、Pi fixture がその提供を証明したという主張ではない。 -/
def injectedTrace : State := observeTrace {} [
  .entryAdded ⟨10, none, .user, .other⟩,
  .entryAdded ⟨13, some 10, .assistant .aborted, .other⟩,
  .followUpCall 20, .queuesObserved [] [20], .promptCall 2, .disposition 2 .started,
  .entryAdded ⟨30, some 13, .user, .current 2⟩,
  .entryAdded ⟨31, some 30, .assistant .stop, .current 2⟩,
  .publicEvent (.messageEnd ⟨20, .user⟩) none,
  .entryAdded ⟨20, some 31, .user, .other⟩,
  .entryAdded ⟨21, some 20, .assistant .stop, .current 2⟩,
  .publicEvent (.agentSettled false) (some 2), .promptResolved 2,
  .chainObserved [10, 13, 30, 31, 20, 21]]

def injectedPrompt : PromptAttempt :=
  (projectAttempt injectedTrace 2 adoptedUse [10, 13] [10, 13, 30, 31, 20, 21] 30
    (some (31, .stop)) (some (31, .stop)) [31, 21]).getD adoptedNormal

theorem injectedPromptSuccessAndSpec : PromptSucceeded injectedPrompt ∧ PromptSpec injectedPrompt := by
  constructor
  · exact ⟨rfl, 31, rfl⟩
  · constructor
    · intro _ _; exact ⟨[30, 31, 20, 21], rfl⟩
    · rfl
    · intro response reason h
      change some (31, RunEnd.stop) = some (response, reason) at h
      cases h
      change 31 ∈ [31, 21]
      simp
    · intro response _ h
      change some (31, RunEnd.stop) = some (response, .stop) at h
      cases h
      exact ⟨[], [], [20, 21], rfl⟩

def queuedRecord : InjectionAttempt := {
  use := adoptedUse, kind := .followUp, promise := .resolved
  processed := some .normalStop, observed := some (20, .normalStop)
  before := [10, 13], atSettlement := [10, 13, 30, 31, 20, 21], occurrence := 20, message := 20
}
theorem queuedInjectionRecorded : InjectionSpec queuedRecord := by
  constructor
  · rfl
  · intro point h; cases h; rfl
  · intro _ _ _ _
    exact ⟨[30, 31, 20, 21], rfl, by change 20 ∈ [30, 31, 20, 21]; simp⟩

/-- 処理報告の欠落と保存欠落はそれぞれ違反。報告しなくても追記義務は消えない。 -/
def unreportedInjection : InjectionAttempt := { queuedRecord with observed := none, atSettlement := [10, 13] }
theorem unreportedInjectionViolatesSpec : ¬ InjectionSpec unreportedInjection := by
  intro spec
  have h := spec.observesProcessing
  change none = some (20, PollPoint.normalStop) at h
  contradiction

theorem unreportedInjectionStillOwed : ¬ InjectionSpec unreportedInjection := by
  intro spec
  have h := spec.addsProcessed ⟨rfl, rfl, rfl, rfl, rfl⟩ (Or.inl rfl) .normalStop rfl
  rcases h with ⟨suffix, eq, member⟩
  change [10, 13] = [10, 13] ++ suffix at eq
  have : suffix = [] := by simpa using eq.symm
  subst suffix
  simp at member

/-- 受付だけなら保存を要求しない。 -/
def acceptedOnly : InjectionAttempt :=
  { queuedRecord with processed := none, observed := none, atSettlement := [10, 13] }
theorem acceptedOnlySpec : InjectionSpec acceptedOnly := by
  constructor
  · rfl
  · intro point h; contradiction
  · intro _ _ point h; contradiction

/-- reject は部分追記を許し、全体 rollback を要求しない。 -/
def partialReject : PromptAttempt :=
  ⟨adoptedUse, .rejected, [5], [5, 10], 10, none, none, []⟩
theorem partialRejectSpec : PromptSpec partialReject := by
  constructor
  · intro _ _; exact ⟨[10], rfl⟩
  · rfl
  · intro _ _ h; contradiction
  · intro _ h _; contradiction
#guard partialReject.atSettlement != partialReject.before

/-- handled の resolve だけでは応答の正常 stop でない。独立副作用は許す。 -/
def handledWithEffect : PromptAttempt :=
  ⟨adoptedUse, .resolved, [5], [5, 20], 10, none, none, []⟩
theorem handledWithEffectSpec : PromptSpec handledWithEffect := by
  constructor
  · intro _ _; exact ⟨[20], rfl⟩
  · rfl
  · intro _ _ h; contradiction
  · intro _ _ h; contradiction
#guard handledWithEffect.atSettlement != handledWithEffect.before

/-- 対象の最終応答と両決着後の列は別の時点の有限観測。応答の相関はここで与える。 -/
def abortedTarget : PromptAttempt :=
  ⟨adoptedUse, abortView.prompt, [], [10, 13], 10, some (13, .aborted), some (13, .aborted), [13]⟩

theorem abortedTargetSpec : PromptSpec abortedTarget := by
  constructor
  · intro _ _; exact ⟨[10, 13], rfl⟩
  · rfl
  · intro response reason h
    change some (13, RunEnd.aborted) = some (response, reason) at h
    cases h
    simp [abortedTarget]
  · intro response _ h
    change some (13, RunEnd.aborted) = some (response, .stop) at h
    have reason := congrArg Prod.snd (Option.some.inj h)
    contradiction

def adoptedAbort : AbortAttempt := {
  target := abortedTarget, abort := abortView.abort.getD .pending
  callerNoInterveningOps := true, idleAtBoth := abortView.idle.getD false
  before := [], atBoth := [10, 13, 20]
}
theorem adoptedAbortReady : AbortReady adoptedAbort := ⟨Or.inl rfl, Or.inl rfl⟩
theorem adoptedAbortSpec : AbortSpec adoptedAbort := by
  constructor
  · intro _ _ _; rfl
  · intro _ _; exact ⟨[10, 13, 20], rfl⟩
  · intro _ _ response provided
    change some (13, RunEnd.aborted) = some (response, .aborted) at provided
    cases provided
    exact ⟨[10, 13, 20], rfl, by simp⟩

/-- abort と対象 prompt がどちらも reject しても両決着と idle 義務の対象。 -/
def rejectedAbort : AbortAttempt :=
  { adoptedAbort with abort := .rejected, target := { abortedTarget with promise := .rejected } }
theorem rejectedAbortReady : AbortReady rejectedAbort := ⟨Or.inr rfl, Or.inr rfl⟩
theorem rejectedAbortSpec : AbortSpec rejectedAbort := by
  constructor
  · intro _ _ _; rfl
  · intro _ _; exact ⟨[10, 13, 20], rfl⟩
  · intro _ _ response h
    change some (13, RunEnd.aborted) = some (response, .aborted) at h
    cases h
    exact ⟨[10, 13, 20], rfl, by simp⟩

def rejectedAbortBusy : AbortAttempt := { rejectedAbort with idleAtBoth := false }
theorem rejectedAbortBusyViolatesSpec : ¬ AbortSpec rejectedAbortBusy := by
  intro spec
  have h := spec.idle ⟨rfl, rfl, rfl, rfl, rfl⟩ rfl rejectedAbortReady
  change false = true at h
  contradiction

/-- 実際に生成された aborted 最終応答の報告欠落・誤報は対象 prompt の義務に違反。 -/
def omittedAborted : PromptAttempt := { abortedTarget with provided := none }
theorem omittedAbortedViolatesSpec : ¬ PromptSpec omittedAborted := by
  intro spec
  have h := spec.observesFinal
  change none = some (13, RunEnd.aborted) at h
  contradiction

def mismatchedAborted : PromptAttempt := { abortedTarget with provided := some (14, .aborted) }
theorem mismatchedAbortedViolatesSpec : ¬ PromptSpec mismatchedAborted := by
  intro spec
  have h := spec.observesFinal
  change some (14, RunEnd.aborted) = some (13, .aborted) at h
  contradiction

/-- 対象が報告した aborted 応答を両決着後の列から欠かせない。 -/
def missingAborted : AbortAttempt := { adoptedAbort with atBoth := [10] }
theorem missingAbortedViolatesSpec : ¬ AbortSpec missingAborted := by
  intro spec
  have h := spec.addsAborted ⟨rfl, rfl, rfl, rfl, rfl⟩ ⟨Or.inl rfl, Or.inl rfl⟩ 13 rfl
  rcases h with ⟨suffix, eq, member⟩
  change [10] = suffix at eq
  subst suffix
  simp at member

def missingAbortedRecords : SessionRecords :=
  ⟨fun p => p = abortedTarget, fun a => a = missingAborted,
    fun _ => False, fun _ => False, fun _ => False⟩
theorem missingAbortedRecordsRejected : ¬ AdoptedAgentContract missingAbortedRecords := by
  intro spec
  exact missingAbortedViolatesSpec (spec.abort missingAborted rfl)

/-- 所属 abort の target を session の prompt 記録から除外できない。 -/
def outsideAbortRecords : SessionRecords :=
  { normalRecords with aborts := fun a => a = adoptedAbort }
theorem outsideAbortTargetRejected : ¬ AdoptedAgentContract outsideAbortRecords := by
  intro spec
  have target := spec.abortTarget adoptedAbort rfl
  change abortedTarget = adoptedNormal at target
  have h := congrArg PromptAttempt.provided target
  change some (13, RunEnd.aborted) = some (11, .stop) at h
  contradiction

/-- target の生成済み aborted 応答を none にして、集合契約上の義務を逃がせない。 -/
def omittedAbortedAbort : AbortAttempt := { adoptedAbort with target := omittedAborted }
def omittedAbortedRecords : SessionRecords :=
  ⟨fun p => p = omittedAborted, fun a => a = omittedAbortedAbort,
    fun _ => False, fun _ => False, fun _ => False⟩
theorem omittedAbortedRecordsRejected : ¬ AdoptedAgentContract omittedAbortedRecords := by
  intro spec
  have member := spec.abortTarget omittedAbortedAbort rfl
  exact omittedAbortedViolatesSpec (spec.prompt omittedAborted member)

-- 対象 prompt の決着値を abort 側で独立に pending にする欄はない。
#guard adoptedAbort.target.promise == .resolved
#guard adoptedAbort.target.provided == some (13, .aborted)

example : QueueSpec .followUp [20] .abort [] [20] := by simp [QueueSpec]
example : QueueSpec .steering [20, 21] (.poll .afterTurnTools .oneAtATime) [20] [21] := by
  simp [QueueSpec, canPoll, drain]
example : QueueSpec .followUp [20, 21] (.poll .normalStop .all) [20, 21] [] := by
  simp [QueueSpec, canPoll, drain]
example : QueueSpec .followUp [20] (.poll .runStart .all) [] [20] := by simp [QueueSpec, canPoll]
example : QueueSpec .steering [20] (.enqueue 21) [] [20, 21] := by simp [QueueSpec]
example : QueueSpec .steering [20] .handled [] [20] := by simp [QueueSpec]

/-- 同一本文でも occurrence は受付ごとに異なる抽象識別子。 -/
def queueItem (id : Nat) : InjectionAttempt := {
  use := adoptedUse, kind := .steering, promise := .resolved
  processed := some .runStart, observed := some (7, .runStart)
  before := [], atSettlement := [7], occurrence := id, message := 7
}

theorem queueItemSpec (id : Nat) : InjectionSpec (queueItem id) := by
  constructor
  · rfl
  · intro point h; cases h; rfl
  · intro _ _ _ _; exact ⟨[7], rfl, by simp [queueItem]⟩

def orderedQueue : QueueHistory := ⟨.steering, [], [
  ⟨.steering, [], .enqueue 20, [], [20]⟩,
  ⟨.steering, [20], .enqueue 21, [], [20, 21]⟩,
  ⟨.steering, [20, 21], .poll .runStart .oneAtATime, [20], [21]⟩,
  ⟨.steering, [21], .poll .runStart .oneAtATime, [21], []⟩
], [queueItem 20, queueItem 21]⟩

theorem orderedQueueSpec : QueueHistorySpec orderedQueue := by
  constructor
  · simp [orderedQueue, QueueChain, QueueSpec, canPoll, drain]
  · simp [orderedQueue]
  · intro i hi
    simp [orderedQueue] at hi
    rcases hi with rfl | rfl <;> exact ⟨rfl, rfl, queueItemSpec _⟩
  · change [20, 21].Sublist [20, 21]
    exact List.Sublist.refl _

/-- 履歴中の同じ処理記録について、実処理 FIFO だけでなく保存も要求される。 -/
def missingQueuedItem : InjectionAttempt := { queueItem 20 with atSettlement := [] }
theorem missingQueuedItemRejected :
    ¬ QueueHistorySpec { orderedQueue with processed := [missingQueuedItem, queueItem 21] } := by
  intro h
  have spec := (h.processing missingQueuedItem (by simp)).2.2
  have added := spec.addsProcessed ⟨rfl, rfl, rfl, rfl, rfl⟩ (Or.inl rfl) .runStart rfl
  rcases added with ⟨suffix, eq, member⟩
  change [] = suffix at eq
  subst suffix
  simp at member

/-- 同じ全操作を二つの一件履歴へ分けても、単段の履歴仕様だけなら成立する。 -/
def split20 : QueueHistory := { orderedQueue with processed := [queueItem 20] }
def split21 : QueueHistory := { orderedQueue with processed := [queueItem 21] }

theorem split20Spec : QueueHistorySpec split20 := by
  constructor
  · exact orderedQueueSpec.chain
  · exact orderedQueueSpec.uniqueOccurrences
  · intro i hi
    simp [split20] at hi
    subst i
    exact ⟨rfl, rfl, queueItemSpec _⟩
  · change [20].Sublist [20, 21]
    decide

theorem split21Spec : QueueHistorySpec split21 := by
  constructor
  · exact orderedQueueSpec.chain
  · exact orderedQueueSpec.uniqueOccurrences
  · intro i hi
    simp [split21] at hi
    subst i
    exact ⟨rfl, rfl, queueItemSpec _⟩
  · change [21].Sublist [20, 21]
    decide

/-- reviewer の splitR と同じ全操作・全処理を含む集合。二つの同 kind 履歴で逃がせない。 -/
def splitRecords : SessionRecords := {
  prompts := fun _ => False, aborts := fun _ => False
  injections := fun i => i ∈ [queueItem 21, queueItem 20]
  queueSteps := fun q => q ∈ orderedQueue.steps
  queueHistories := fun h => h = split20 ∨ h = split21
}
theorem splitRecordsNotAdopted : ¬ AdoptedAgentContract splitRecords := by
  intro contract
  have same := contract.historyUnique split20 split21 (Or.inl rfl) (Or.inr rfl) rfl
  have ids := congrArg (fun h => h.processed.map InjectionAttempt.occurrence) same
  change [20] = [21] at ids
  contradiction

/-- 異なる queue kind はそれぞれの履歴を持てる。 -/
def emptyFollowUp : QueueHistory := ⟨.followUp, [], [], []⟩
theorem emptyFollowUpSpec : QueueHistorySpec emptyFollowUp := by
  constructor
  · trivial
  · simp [emptyFollowUp]
  · intro _ h; cases h
  · change ([] : List Nat).Sublist []
    exact List.Sublist.refl []
theorem distinctKindsAllowed :
    ∀ h h', (h = orderedQueue ∨ h = emptyFollowUp) →
      (h' = orderedQueue ∨ h' = emptyFollowUp) → h.kind = h'.kind → h = h' := by
  intro h h' a b kinds
  rcases a with rfl | rfl <;> rcases b with rfl | rfl
  · rfl
  · contradiction
  · contradiction
  · rfl

theorem reversedProcessingRejected :
    ¬ QueueHistorySpec { orderedQueue with processed := [queueItem 21, queueItem 20] } := by
  intro h
  have fifo := h.fifo
  change [21, 20].Sublist [20, 21] at fifo
  exact (by decide : ¬ [21, 20].Sublist [20, 21]) fifo

def skippedHead : QueueHistory := ⟨.steering, [20, 21], [
  ⟨.steering, [20, 21], .poll .runStart .oneAtATime, [21], [20]⟩
], [queueItem 21]⟩
theorem skippedHeadRejected : ¬ QueueHistorySpec skippedHead := by
  intro h
  have chain := h.chain
  simp [skippedHead, QueueChain, QueueSpec, canPoll, drain] at chain

def unprocessedQueue : QueueHistory := { orderedQueue with processed := [] }
theorem unprocessedAllowed : QueueHistorySpec unprocessedQueue := by
  constructor
  · exact orderedQueueSpec.chain
  · exact orderedQueueSpec.uniqueOccurrences
  · intro _ h; cases h
  · change ([] : List Nat).Sublist [20, 21]
    decide

def clearedQueue : QueueHistory := ⟨.steering, [20], [
  ⟨.steering, [20], .clear, [], []⟩,
  ⟨.steering, [], .enqueue 21, [], [21]⟩,
  ⟨.steering, [21], .poll .runStart .oneAtATime, [21], []⟩
], [queueItem 21]⟩
theorem clearedQueueSpec : QueueHistorySpec clearedQueue := by
  constructor
  · simp [clearedQueue, QueueChain, QueueSpec, canPoll, drain]
  · simp [clearedQueue]
  · intro i hi
    simp [clearedQueue] at hi
    subst i
    exact ⟨rfl, rfl, queueItemSpec _⟩
  · change [21].Sublist [21]
    exact List.Sublist.refl _

def allQueue : QueueHistory := ⟨.steering, [20, 21], [
  ⟨.steering, [20, 21], .poll .runStart .all, [20, 21], []⟩
], [queueItem 20, queueItem 21]⟩
theorem allQueueSpec : QueueHistorySpec allQueue := by
  constructor
  · simp [allQueue, QueueChain, QueueSpec, canPoll, drain]
  · simp [allQueue]
  · intro i hi
    simp [allQueue] at hi
    rcases hi with rfl | rfl <;> exact ⟨rfl, rfl, queueItemSpec _⟩
  · change [20, 21].Sublist [20, 21]
    exact List.Sublist.refl _

end Ensemble.Agent.Pi.Checks
