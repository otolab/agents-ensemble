import ContractTypes

/-! # 1 report・1 send の理想外形

正常成功の時点で入力と応答が論理列にあり、ack 中に同じ turn を再送しない。
process 間の replay、物理 crash durability、Agent や実行層の適合は対象外。 -/
namespace Ensemble.WatchAck.Ideal
open ContractTypes
/-- 利用者に見える操作の段階。 -/
inductive Phase where
  | fresh | sent | ack | done
  deriving DecidableEq, Repr
/-- 理想の観測。messages は成功時点の記録で、現在の読取結果ではない。 -/
structure State where
  phase : Phase
  input : Message
  messages : List Message
  deriving DecidableEq, Repr
/-- 観測可能な動き。blocked は再送要求を拒否した観測である。 -/
inductive Event where
  | send | success (response : Message) (log : List Message)
  | ackProgress | ackEnd | blocked
  deriving DecidableEq, Repr
/-- 子と独立に記す許される理想遷移。 -/
inductive Step : State → Event → State → Prop where
  | send (s) : s.phase = .fresh → Step s .send { s with phase := .sent }
  | success (s response log) : s.phase = .sent →
      (∃ leading between after, log = s.messages ++ leading ++ [s.input] ++ between ++ [response] ++ after) →
      Step s (.success response log) { s with phase := .ack, messages := log }
  | progress (s) : s.phase = .ack → Step s .ackProgress s
  | finish (s) : s.phase = .ack → Step s .ackEnd { s with phase := .done }
  | blocked (s) : s.phase = .ack → Step s .blocked s
/-- ack 処理中の同じ turn の send は理想上許されない。 -/
theorem noSendDuringAck (s t : State) (h : Step s .send t) : s.phase ≠ .ack := by
  cases h with
  | send fresh => rw [fresh]; decide
end Ensemble.WatchAck.Ideal
