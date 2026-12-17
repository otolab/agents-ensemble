import External.Runtime.Prompt.Interface

/-! # Agent 外形を満たす例 -/
namespace Agent.Prompt
/-- 一つの正常成功の具体例。 -/
def exampleAttempt : Attempt := ⟨1, 2, 3, 3, [], [2, 3]⟩
/-- 外形の仮定は充足可能である。 -/
theorem exampleSpec : Spec exampleAttempt := by
  constructor
  · rfl
  · exact ⟨[], [], [], rfl⟩
end Agent.Prompt
