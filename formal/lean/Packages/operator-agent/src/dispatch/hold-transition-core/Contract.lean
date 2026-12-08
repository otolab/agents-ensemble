/-! # operator report hold の局所契約

二つの process-local gate と setter だけを扱う。queue、report の実参照・移動・
順序・件数、同期 listener と例外、clock、send、永続化、lock、reconnect は含まない。
Flow の抽象 held と operator の物理 held queue は同一視しない。
TypeScript の呼出し側が boolean と有効な event tag を渡す場合の静的対応であり、
任意の JavaScript 値の runtime 検証や TS と Lean の同値性を主張しない。
-/

namespace OperatorHoldContract

/-- 会話と手動 report の独立した二つの gate。 -/
structure State where
  conversationHold : Bool
  reportHold : Bool
  deriving DecidableEq, BEq, Repr

/-- どちらか一つの gate を設定する。 -/
inductive Event where
  | setConversationHold (hold : Bool)
  | setReportHold (hold : Bool)
  deriving DecidableEq, BEq, Repr

/-- gate の論理和に生じた変化。通知の有無を表さない。 -/
inductive Edge where
  | entered | released | unchanged
  deriving DecidableEq, BEq, Repr

/-- 次の gate と外側が解釈する OR の変化。 -/
structure Transition where
  state : State
  edge : Edge
  deriving DecidableEq, BEq, Repr

/-- 一つの gate を更新し、その前後の論理和の変化を返す。 -/
def step (state : State) (event : Event) : Transition :=
  let next := match event with
    | .setConversationHold hold => { state with conversationHold := hold }
    | .setReportHold hold => { state with reportHold := hold }
  let before := state.conversationHold || state.reportHold
  let after := next.conversationHold || next.reportHold
  let edge := if before == after then .unchanged else if after then .entered else .released
  ⟨next, edge⟩

end OperatorHoldContract
