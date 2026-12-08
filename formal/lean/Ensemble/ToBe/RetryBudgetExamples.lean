import Ensemble.Flow.RetryBudget

/-! # budget と停止条件の有限例

`ExampleStep` は上部条件を満たす関係の例であり、runtime の実装ではない。連続する有限履歴と
負例はモデル内の確認で、実際の送信、保存、通知受領や選択後の必須実行を保証しない。
-/
namespace Ensemble.Flow.RetryBudget.Examples

/-- 上部条件に合う一段を許す例示 relation。 -/
def ExampleStep (s : View) (e : Event) (t : View) : Prop := Allowed 3 s e t = true

/-- 具体的な一段の判定。 -/
instance (s : View) (e : Event) (t : View) : Decidable (ExampleStep s e t) := by
  unfold ExampleStep
  infer_instance

/-- 例示 relation は閾値3の上部条件を満たす。 -/
theorem exampleSafety : Safety 3 ExampleStep := by
  constructor
  · decide
  · intro s e t h
    exact h

/-- 初回を含む同一 batch の自動 budget はまだ未使用。 -/
def initial : View := ⟨1, 0, [], [], false, true, [], false, true, [], false⟩
/-- 確実な未呼び出しは計上しない。 -/
def beforeCallFailure : View := initial
/-- 呼び出し済みで失敗確定した初回を1単位とする。 -/
def first : View := { initial with units := 1, charged := [10] }
/-- 呼び出しの可能性がある結果不明を1単位とする。 -/
def second : View := { first with units := 2, charged := [11, 10] }
/-- 3単位で対象 batch を保持し、停止と選択肢を通知する。 -/
def exhausted : View :=
  { second with units := 3, charged := [12, 11, 10], gates := [⟨1, .budget⟩], notices := [⟨1, .budget⟩], budgetOptions := true }
/-- 別 batch の size 停止と hold が重なった状態。 -/
def overlapping : View :=
  { exhausted with gates := [⟨1, .budget⟩, ⟨2, .size⟩], hold := true }
/-- 条件を満たす明示 resend 一回。別 gate と hold は消さない。 -/
def resent : View := { overlapping with selectionsUsed := [7] }
/-- 明示 resend 後の ack 保存失敗。 -/
def ackPending : View :=
  { resent with gates := [⟨1, .ack⟩, ⟨1, .budget⟩, ⟨2, .size⟩], notices := [⟨1, .ack⟩, ⟨1, .budget⟩], ackRetryRequested := true }
/-- ack の確定後も、別 batch の size 停止と hold は残る。 -/
def ackResolved : View := { ackPending with gates := [⟨2, .size⟩], retained := false }
/-- 別 batch の停止と hold が既にある状態。 -/
def otherBlocked : View := { initial with gates := [⟨2, .budget⟩], hold := true }
/-- 別 batch の停止を伴う、対象 batch の size 異常停止。 -/
def oversized : View :=
  { otherBlocked with gates := [⟨1, .size⟩, ⟨2, .budget⟩], notices := [⟨1, .size⟩] }
/-- discard 以外の未規定の解決を許し、別の停止理由は保つ。 -/
def sizeResolved : View := { oversized with gates := [⟨2, .budget⟩] }
/-- discard と再取込防止の保存上の確定後。 -/
def discarded : View := { oversized with gates := [⟨2, .budget⟩], retained := false }

/-- 未呼び出し除外、失敗確定の計上、不明分の計上、閾値停止までの一続きの履歴。 -/
theorem budgetWitness :
    Run ExampleStep initial
      [.preTransient 9, .invoked 10 .failed, .uncertain 11, .invoked 12 .failed] exhausted := by
  apply Run.cons (u := beforeCallFailure)
  · decide
  apply Run.cons (u := first)
  · decide
  apply Run.cons (u := second)
  · decide
  apply Run.cons (u := exhausted)
  · decide
  exact Run.nil _

/-- 他の停止理由と hold を維持したまま一度の明示試行ができる例。通過条件の一般化ではない。 -/
theorem resendWitness : Run ExampleStep overlapping [.resend 1 7] resent := by
  apply Run.cons (u := resent)
  · decide
  exact Run.nil _

/-- 結果不明の後、同じ選択では再送せず、新しい選択で再度一回試せる例。 -/
theorem resendAgainWitness :
    Run ExampleStep resent [.resendUnknown, .resend 1 8] { resent with selectionsUsed := [8, 7] } := by
  apply Run.cons (u := resent)
  · decide
  apply Run.cons (u := { resent with selectionsUsed := [8, 7] })
  · decide
  exact Run.nil _

/-- ack 失敗から保存確定まで。別の停止理由と hold は確定後も残る。 -/
theorem ackWitness :
    Run ExampleStep resent [.ackFailed, .ackCommitted 1] ackResolved ∧
      ackResolved.gates = [⟨2, .size⟩] ∧ ackResolved.hold = true := by
  constructor
  · apply Run.cons (u := ackPending)
    · decide
    apply Run.cons (u := ackResolved)
    · decide
    exact Run.nil _
  · decide

/-- size 異常の後、discard 以外の未規定の出口をモデルが禁止しない例。 -/
theorem sizeAlternativeWitness :
    Run ExampleStep otherBlocked [.sizeExceeded, .sizeResolved 1] sizeResolved := by
  apply Run.cons (u := oversized)
  · decide
  apply Run.cons (u := sizeResolved)
  · decide
  exact Run.nil _

/-- size 異常後、破棄と再取込防止が確定してから対象の停止を外す例。 -/
theorem discardWitness :
    Run ExampleStep oversized [.discardRequested 1, .discardCommitted 1] discarded := by
  apply Run.cons (u := oversized)
  · decide
  apply Run.cons (u := discarded)
  · decide
  exact Run.nil _

/-- 同一 attempt の不明観測を繰り返しても二重計上しない有限例。 -/
theorem noDoubleChargeWitness : Run ExampleStep second [.uncertain 11] second := by
  apply Run.cons (u := second)
  · decide
  exact Run.nil _

-- 以下は対象の一段を実際に排除する有限の負例。一般の runtime 到達性を主張しない。
#guard !Allowed 3 initial (.invoked 10 .failed) initial
#guard !Allowed 3 first (.preTransient 10) first
#guard !Allowed 3 second (.uncertain 12) { second with units := 3, charged := [12, 11, 10] }
#guard !Allowed 3 exhausted (.invoked 13 .failed) exhausted
#guard !Allowed 3 { exhausted with gates := [] } (.invoked 13 .failed) exhausted
#guard !Allowed 3 overlapping (.resend 2 7) resent
#guard !Allowed 3 { overlapping with resendPermitted := false } (.resend 1 7) resent
#guard !Allowed 3 resent (.resend 1 7) resent
#guard !Allowed 3 overlapping (.resend 1 7) { resent with hold := false }
#guard !Allowed 3 overlapping (.resend 1 7) { resent with units := 0 }
#guard !Allowed 3 resent .ackFailed { ackPending with ackRetryRequested := false }
#guard !Allowed 3 ackPending (.resend 1 8) { ackPending with selectionsUsed := [8, 7] }
#guard !Allowed 3 ackPending (.discardRequested 1) ackPending
#guard !Allowed 3 ackPending (.discardCommitted 1) { ackPending with gates := [⟨2, .size⟩] }
#guard !Allowed 3 ackPending (.ackCommitted 1) { ackResolved with gates := [] }
#guard !Allowed 3 oversized (.discardRequested 1) discarded
#guard !Allowed 3 oversized (.discardCommitted 1) { discarded with gates := [] }
#guard !Allowed 3 otherBlocked .sizeExceeded { oversized with units := 1 }
#guard !Allowed 3 first (.invoked 10 .failed) first
#guard !Allowed 3 ackPending .other { ackPending with ackRetryRequested := false }

end Ensemble.Flow.RetryBudget.Examples
