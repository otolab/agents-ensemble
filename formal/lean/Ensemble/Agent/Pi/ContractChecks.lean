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
theorem abortBothAwaited : BothAwaited abortView := ⟨rfl, Or.inl rfl⟩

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
  have h' := h ⟨rfl, Or.inl rfl⟩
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
  change (none : Option Ensemble.Flow.AgentBoundary.PromiseState) = some .resolved at h'
  contradiction

/-- 両 Promise を await した例でも queue が空とは限らない。 -/
theorem abortDoesNotImplyEmptyQueue : ¬ Q2AwaitedQueuesEmpty abortView := by
  intro h
  have h' := h ⟨rfl, Or.inl rfl⟩
  change ([] : List Nat) = [] ∧ [20] = [] at h'
  simp at h'

/-! ## 採用仕様と有限観測の接続

ここで渡す時点付き列、最終 assistant の相関と追記失敗の全履歴は fixture の外部根拠。
観測 reducer や Pi がこれらを一般に供給するという証明ではない。 -/

def adoptedUse : AgentUse := ⟨true, true, true, true, true⟩
def isolated : PromptIsolation := ⟨true, true, true, true⟩

/-- normalTrace の call を採用仕様へ射影する。列と isolated 条件は外部根拠として渡す。 -/
def adoptedNormal : PromptAttempt :=
  (projectAttempt normal 1 adoptedUse isolated true .stop .noErrors [5] [5, 10, 11] 10 11).getD
    ⟨adoptedUse, isolated, ⟨false, false, .pending, false, .unknown, .unknown⟩, [], [], 0, 0⟩

#guard classifySuccess normal 1 (some true) (some .stop) .unknown (some true) (some true) == .unknown
#guard classifySuccess normal 1 (some true) (some .stop) .noErrors none (some true) == .unknown
#guard classifySuccess normal 1 (some true) (some .stop) .noErrors (some true) none == .unknown
#guard classifySuccess normal 1 (some true) (some .stop) .noErrors (some true) (some true) == .success
#guard classifySuccess handled 1 none none .unknown (some true) (some true) == .notSuccess
#guard classifySuccess normal 1 (some true) (some .length) .noErrors (some true) (some true) == .notSuccess
#guard classifySuccess normal 1 (some true) (some .toolUse) .noErrors (some true) (some true) == .notSuccess
#guard classifySuccess normal 1 (some true) (some .deferred) .noErrors (some true) (some true) == .notSuccess
#guard classifySuccess normal 1 (some true) (some .stop) .failed (some true) (some true) == .notSuccess

/-- 正常有限 trace と外部根拠について、採用契約の両義務を個別に検査する。 -/
theorem adoptedNormalSpec : PromptSpec adoptedNormal := by
  constructor
  · intro _ _
    exact ⟨[10, 11], rfl⟩
  · intro _
    exact ⟨[], [], [], rfl⟩

theorem adoptedNormalSuccess : PromptSucceeded adoptedNormal := by
  exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, ⟨rfl, rfl, rfl, rfl⟩,
    ⟨rfl, rfl, rfl, rfl, rfl, rfl⟩⟩

/-- system / tool / toolResult / 後置 entry を含む人工 trace。固定 grammar は要求しない。 -/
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
  (projectAttempt mixedTrace 1 adoptedUse isolated true .stop .noErrors [5]
    [5, 9, 10, 12, 13, 11, 20] 10 11).getD adoptedNormal

theorem mixedAttemptSpec : PromptSpec mixedAttempt := by
  constructor
  · intro _ _; exact ⟨[9, 10, 12, 13, 11, 20], rfl⟩
  · intro _; exact ⟨[9], [12, 13], [20], rfl⟩

/-- 正常有限例で successAtResolve の前件と結論が実際に成り立つ。 -/
theorem normalSuccessAtResolve :
    adoptedNormal.facts.promise = .resolved ∧
      Preserves adoptedNormal.before adoptedNormal.atSettlement ∧ AddsPrompt adoptedNormal := by
  exact successAtResolve adoptedNormal adoptedNormalSpec adoptedNormalSuccess

/-- 列の有無を成功の定義に埋め込まない。正常条件でも保存が欠けた人工状態は仕様違反。 -/
def missingWrites : PromptAttempt := { adoptedNormal with atSettlement := [5] }

theorem successWithoutWritesViolatesSpec : ¬ PromptSpec missingWrites := by
  intro spec
  have added := spec.successAdds adoptedNormalSuccess
  change ∃ leading middle suffix, [5] = [5] ++ leading ++ [10] ++ middle ++ [11] ++ suffix at added
  rcases added with ⟨leading, middle, suffix, h⟩
  have lengths := congrArg List.length h
  simp at lengths

/-- 正常有限例だけを含む人工集合。実 session の記録供給ではない。 -/
def normalRecords : SessionRecords :=
  ⟨fun p => p = adoptedNormal, fun _ => False, fun _ => False, fun _ => False⟩

theorem normalRecordsAdopted : AdoptedAgentContract normalRecords := by
  constructor
  · intro p hp; cases hp; exact adoptedNormalSpec
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h
  · intro _ h; exact False.elim h

theorem normalRecordsHaveSuccess : ∃ p, normalRecords.prompts p ∧ PromptSucceeded p :=
  ⟨adoptedNormal, rfl, adoptedNormalSuccess⟩

/-- 成功条件を満たすが追記を欠く記録を含めると、集合全体の義務は成立しない。 -/
def missingRecords : SessionRecords :=
  { normalRecords with prompts := fun p => p = adoptedNormal ∨ p = missingWrites }

theorem missingRecordsNotAdopted : ¬ AdoptedAgentContract missingRecords := by
  intro h
  exact successWithoutWritesViolatesSpec (h.prompt missingWrites (Or.inr rfl))

/-- 追記失敗後の retry が stop / resolve し、今回 user を欠く限定例の抽象観測。 -/
def retryAfterFailedInput : State := observeTrace {} [
  .entryAdded ⟨5, none, .user, .other⟩, .promptCall 1, .disposition 1 .started,
  .liveAdded ⟨10, .user⟩, .appendFailed,
  .entryAdded ⟨12, some 5, .assistant .error, .current 1⟩,
  .publicEvent (.retry (.start 1)) none,
  .entryAdded ⟨11, some 12, .assistant .stop, .current 1⟩,
  .publicEvent (.agentSettled false) (some 1), .promptResolved 1,
  .chainObserved [5, 12, 11]]
#guard classifySuccess retryAfterFailedInput 1 (some true) (some .stop) .unknown (some true) (some true) == .unknown
#guard classifySuccess retryAfterFailedInput 1 (some true) (some .stop) .failed (some true) (some true) == .notSuccess
#guard !(retryAfterFailedInput.raw.map Entry.id).contains 10

/-- 429 の直接 fixture に対応。settled / resolve / 最終 stop と追記失敗・user 欠損を
同じ有限例に与え、独立した成功条件を満たさないことを確認する。 -/
def failedRetryAttempt : PromptAttempt :=
  (projectAttempt retryAfterFailedInput 1 adoptedUse isolated true .stop .failed
    [5] [5, 12, 11] 10 11).getD adoptedNormal

theorem retryStoppedButNotSuccess :
    failedRetryAttempt.facts.settled = true ∧ failedRetryAttempt.facts.promise = .resolved ∧
    failedRetryAttempt.facts.final = .stop ∧ failedRetryAttempt.facts.appends = .failed ∧
    10 ∉ failedRetryAttempt.atSettlement ∧ ¬ PromptSucceeded failedRetryAttempt := by
  refine ⟨rfl, rfl, rfl, rfl, by decide, ?_⟩
  intro success
  have h := success.2.2.2.2.2.2.2
  contradiction

/-- abort 後の残 followUp と次 prompt の直接 probe を要約した有限列。次 prompt の
応答 31 の後に queued user 20 とその応答 21 があり、最終 assistant は元 prompt 単独の
応答ではない。ID と時点は fixture の外部根拠。 -/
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

def pendingFollowUp : PromptIsolation := ⟨true, false, true, true⟩
def injectedPrompt : PromptAttempt :=
  (projectAttempt injectedTrace 2 adoptedUse pendingFollowUp true .stop .noErrors
    [10, 13] [10, 13, 30, 31, 20, 21] 30 31).getD adoptedNormal

#guard classifySuccess injectedTrace 2 (some true) (some .stop) .noErrors (some true) none == .unknown
#guard classifySuccess injectedTrace 2 (some true) (some .stop) .noErrors (some true) (some false) == .notSuccess

theorem queuedRunNotIsolated : RunSucceeded injectedPrompt.facts ∧ ¬ PromptSucceeded injectedPrompt := by
  refine ⟨⟨rfl, rfl, rfl, rfl, rfl, rfl⟩, ?_⟩
  intro success
  have h := success.2.1.2.1
  contradiction

def injectedCall : Call := (injectedTrace.calls.find? fun c => c.id == 2).getD { id := 0 }
def queuedRecord : InjectionAttempt := {
  use := adoptedUse, settled := injectedCall.promise == .resolved
  finalized := injectedTrace.publicEvents.contains (.messageEnd ⟨20, .user⟩)
  appends := .noErrors, before := [10, 13]
  atSettlement := injectedTrace.selectedChain.getD [], message := 20
}
theorem queuedInjectionRecorded : InjectionSpec queuedRecord := by
  constructor
  intro _ _ _ _
  exact ⟨[30, 31, 20, 21], rfl, by change 20 ∈ [30, 31, 20, 21]; simp⟩

/-- reject 時の user だけの部分追記を許し、全体 rollback は要求しない。 -/
def partialReject : PromptAttempt :=
  ⟨adoptedUse, isolated, ⟨true, true, .rejected, true, .stop, .failed⟩, [5], [5, 10], 10, 11⟩
theorem partialRejectSpec : PromptSpec partialReject := by
  constructor
  · intro _ _
    exact ⟨[10], rfl⟩
  · intro success
    have h := success.2.2.2.2.1
    contradiction
#guard partialReject.atSettlement != partialReject.before

/-- managed extension が独立に追記する handled の人工例。handled を列不変としない。 -/
def handledWithEffect : PromptAttempt :=
  ⟨adoptedUse, isolated, ⟨false, false, .resolved, false, .unknown, .unknown⟩, [5], [5, 20], 10, 11⟩
theorem handledWithEffectSpec : PromptSpec handledWithEffect := by
  constructor
  · intro _ _; exact ⟨[20], rfl⟩
  · intro success
    have h := success.2.2.1
    contradiction
#guard handledWithEffect.atSettlement != handledWithEffect.before

/-- abort 観測から、時点と中断応答の相関を別に与えた有限仕様例。 -/
def adoptedAbort : AbortAttempt := {
  use := adoptedUse, abort := abortView.abort.getD .pending, prompt := abortView.prompt
  correlated := abortView.abort.isSome, noNewActivity := true
  idleAtBoth := abortView.idle.getD false
  before := [], atBoth := (observeTrace {} abortTrace).selectedChain.getD []
  finalized := match abortView.currentAssistant with | .present id => some id | _ => none
  appends := .noErrors
}
theorem adoptedAbortSpec : AbortSpec adoptedAbort := by
  constructor
  · intro _ _; rfl
  · intro _ _; exact ⟨[10, 13], rfl⟩
  · intro _ _ response finalized _
    change some 13 = some response at finalized
    cases finalized
    exact ⟨[10, 13], rfl, by simp⟩

example : QueueSpec .followUp [20] .abort [] [20] := by simp [QueueSpec]
example : QueueSpec .steering [20, 21] (.poll .afterTurnTools .oneAtATime false) [20] [21] := by
  simp [QueueSpec, canPoll, drain]
example : QueueSpec .followUp [20, 21] (.poll .normalStop .all true) [20, 21] [] := by
  simp [QueueSpec, canPoll, drain]
example : QueueSpec .followUp [20] (.poll .normalStop .all false) [] [20] := by simp [QueueSpec, canPoll]
example : QueueSpec .followUp [20] (.poll .runStart .all true) [] [20] := by simp [QueueSpec, canPoll]
example : QueueSpec .steering [20] (.enqueue 21) [] [20, 21] := by simp [QueueSpec]
example : QueueSpec .steering [20] .handled [] [20] := by simp [QueueSpec]

end Ensemble.Agent.Pi.Checks
