/-! # Watch ack の境界語彙

識別子は抽象値であり、実 ID の供給・一意性を保証しない。 -/
namespace ContractTypes
/-- 一つの試行を区別する抽象値。 -/
abbrev AttemptId := Nat
/-- 一つの入力または応答を表す抽象値。 -/
abbrev Message := Nat
end ContractTypes
