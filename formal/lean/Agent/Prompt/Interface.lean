import ContractTypes

/-! # Agent に期待する prompt の外形

物理 fsync、再起動後の残存、Pi の適合、全履歴の観測供給は扱わない。 -/
namespace Agent.Prompt
open ContractTypes
/-- 一回の成功報告と、その決着時の論理列。ID は実 API の値とは限らない。 -/
structure Attempt where
  id : AttemptId
  input : Message
  provided : Message
  actual : Message
  before : List Message
  log : List Message
  deriving DecidableEq, Repr
/-- 今回入力と今回の最終応答が、この順で列に含まれる。 -/
def Recorded (a : Attempt) : Prop :=
  ∃ leading between after, a.log = a.before ++ leading ++ [a.input] ++ between ++ [a.actual] ++ after
/-- 正常成功に対する Agent の義務。報告と実応答は別に与える。 -/
structure Spec (a : Attempt) : Prop where
  honest : a.provided = a.actual
  recorded : Recorded a
end Agent.Prompt
