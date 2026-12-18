import External.Runtime.AgentSession

/-! # Agent session の理想的な流れの有限例（#1213）

人工的な一続きの操作と、その停止・context の例。実行時の到達性、Pi の一般適合や
物理的な保存は証明しない。 -/
namespace External.Runtime.AgentSessionChecks

open External.Runtime.AgentBoundary External.Runtime.AgentSession

/-- 既存履歴のある session。 -/
def initial : State := ⟨⟨1, 10⟩, [10], [], .idle, []⟩

/-- 入力、assistant の tool 呼出し、tool 結果、途中応答、最終応答を含む一続きの run。 -/
def normalActions : List Action :=
  [.send 20, .saveInput, .start [.message 10, .message 20],
    .callTool 21, .toolResult 22, .assistant 23, .finish 24]

/-- 正常 run 後の状態。 -/
def finished : State :=
  ⟨⟨1, 10⟩, [10, 20, 21, 22, 23, 24], [], .idle,
    [.message 10, .message 20, .message 21, .message 22, .message 23, .message 24]⟩

#guard run initial normalActions == some finished
#guard readMessages finished ⟨1, 10⟩ true == some [10, 20, 21, 22, 23, 24]
#guard readMessages finished ⟨1, 11⟩ true == none
#guard readMessages finished ⟨1, 10⟩ false == none
#guard readMessages (resume finished) ⟨1, 10⟩ true == some [10, 20, 21, 22, 23, 24]
#guard readMessages { initial with messages := [] } ⟨1, 10⟩ true == some []

/-- #1210 の prompt と、上記 run の呼出し前・決着時の列。 -/
def normalPrompt : PromptHistory :=
  { prompt := { use := ⟨true, true, true, true, true⟩, promise := .resolved, before := [10], atSettlement := [10, 20, 21, 22, 23, 24], input := 20, provided := some (24, .stop), actualFinal := some (24, .stop), generatedAfterInput := [21, 23, 24] }
    before := initial
    settlement := finished }

example : PromptHistorySpec normalPrompt := by
  refine ⟨?_, rfl, rfl, rfl⟩
  constructor
  · intro _ _
    exact ⟨[20, 21, 22, 23, 24], rfl⟩
  · rfl
  · intro response reason h
    simp only [normalPrompt, Option.some.injEq, Prod.mk.injEq] at h
    rcases h with ⟨rfl, rfl⟩
    simp [normalPrompt]
  · intro response _ h
    simp only [normalPrompt, Option.some.injEq, Prod.mk.injEq] at h
    rcases h with ⟨rfl, _⟩
    exact ⟨[], [21, 22, 23], [], rfl⟩

-- 確定前には LLM を開始できない。abort / reject は今回の入力を追加しない。
#guard run initial [.send 20, .start [.message 20]] == none
#guard run initial [.send 20, .saveInput, .start [.message 20, .message 999]] == none
#guard (run initial [.send 20, .abort]).map State.messages == some [10]
#guard (run initial [.send 20, .reject]).map State.messages == some [10]

/-- 確定後の停止は、入力と途中の tool 呼出し・結果を保持する。 -/
def partialActions : List Action :=
  [.send 20, .saveInput, .start [.message 10, .message 20], .callTool 21, .toolResult 22]

#guard (run initial (partialActions ++ [.abort])).map State.messages == some [10, 20, 21, 22]
#guard (run initial (partialActions ++ [.reject])).map State.messages == some [10, 20, 21, 22]
#guard (run initial (partialActions ++ [.assistant 31, .abort])).map State.messages == some [10, 20, 21, 22, 31]
#guard (run initial [.send 10, .saveInput, .abort]).map State.messages == some [10, 10]

/-- 理想モデルでは、どの段階で停止しても直前の確定 message は消えない。 -/
theorem abortKeepsMessages (s t : State) (h : step s .abort = some t) :
    t.messages = s.messages := by
  cases hp : s.phase <;> simp [step, hp] at h
  all_goals cases h; rfl

/-- reject も、それまでに確定した message を消さない。 -/
theorem rejectKeepsMessages (s t : State) (h : step s .reject = some t) :
    t.messages = s.messages := by
  cases hp : s.phase <;> simp [step, hp] at h
  all_goals cases h; rfl

/-- 介在変更のない理想的な再開では同じ選択の列を読める。 -/
theorem readAfterResume (s : State) :
    readMessages (resume s) s.selection true = some s.messages := by
  cases s with
  | mk selection messages summaries phase context =>
    cases selection
    simp [readMessages, resume]

/-- retry は失敗応答 30 を保存列に残しながら context から外せる。compaction は
要約を別記録として追加し、古い message を列から取り除かない。 -/
def retryActions : List Action :=
  [.send 20, .saveInput, .start [.message 10, .message 20], .assistant 30,
    .retry [.message 10, .edited 20 200], .compact 90 [.summary 90, .message 20]]

/-- retry と compaction の後。 -/
def compacted : State :=
  ⟨⟨1, 10⟩, [10, 20, 30], [90], .running 20, [.summary 90, .message 20]⟩

#guard run initial retryActions == some compacted
#guard readMessages compacted ⟨1, 10⟩ true == some [10, 20, 30]
#guard readMessages (resume compacted) ⟨1, 10⟩ true == some [10, 20, 30]
#guard !(compacted.context.contains (.message 30))

end External.Runtime.AgentSessionChecks
