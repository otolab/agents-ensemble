import ContractTypes

/-! # ack 制御の外形

retry の回数・時間を規定しない。各入力は要求された操作の結果として返る。 -/
namespace Ensemble.WatchAck.Ack
/-- ack 操作の外部から見える段階。 -/
inductive Phase where
  | idle | attempting | waiting | acknowledged | stopped | exhausted
  deriving DecidableEq, BEq, Repr
/-- 対応する操作の開始・結果。 -/
inductive Input where
  | start | succeeded | failed | waited | stop
  deriving DecidableEq, BEq, Repr
/-- 呼出し側が実行する要求。 -/
inductive Effect where
  | none | acknowledge | wait
  deriving DecidableEq, BEq, Repr
/-- 上部が受け付ける入力。 -/
def Accepts : Phase → Input → Prop
  | .idle, .start | .attempting, .succeeded | .attempting, .failed
  | .waiting, .waited | .waiting, .stop => True
  | _, _ => False
/-- ack の許される遷移。失敗後は待機か枯渇を選べる。 -/
inductive Step : Phase → Input → Phase → Effect → Prop where
  | start : Step .idle .start .attempting .acknowledge
  | success : Step .attempting .succeeded .acknowledged .none
  | retry : Step .attempting .failed .waiting .wait
  | exhausted : Step .attempting .failed .exhausted .none
  | waited : Step .waiting .waited .attempting .acknowledge
  | stopped : Step .waiting .stop .stopped .none
/-- ack 操作が終わった段階。 -/
def Terminal (p : Phase) : Prop := p = .acknowledged ∨ p = .stopped ∨ p = .exhausted
/-- ack の終端判定は段階から決定できる。 -/
instance (p : Phase) : Decidable (Terminal p) := by
  unfold Terminal
  infer_instance
end Ensemble.WatchAck.Ack
