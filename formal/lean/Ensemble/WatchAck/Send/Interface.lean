import ContractTypes

/-! # 送信口の外形

送信要求と結果は別。再送自体は許すので、親の配線で ack 中の要求を抑止する。 -/
namespace Ensemble.WatchAck.Send
/-- 一回の送信口の局所段階。 -/
inductive Phase where
  | ready | inFlight | settled
  deriving DecidableEq, Repr
/-- 送信開始、同じ turn の再送、決着。 -/
inductive Input where
  | begin | retry | finish
  deriving DecidableEq, Repr
/-- 送信口単体では、決着後の再送も可能である。 -/
inductive Step : Phase → Input → Phase → Prop where
  | begin : Step .ready .begin .inFlight
  | finish : Step .inFlight .finish .settled
  | retry : Step .settled .retry .inFlight
end Ensemble.WatchAck.Send
