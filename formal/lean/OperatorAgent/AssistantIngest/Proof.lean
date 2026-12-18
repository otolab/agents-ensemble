import OperatorAgent.AssistantIngest.Model

/-! # 取込みと ack の性質の証明 -/
namespace OperatorAgent.AssistantIngest

/-- ack の開始には対象投稿の保存確認が必要。 -/
theorem ackNeedsEvidence : AckNeedsEvidence := by
  intro s t report h
  simp [acknowledge] at h
  exact h.1

/-- ack を開始した報告には、非空の対象と各投稿の保存照合がある。 -/
theorem ackTargetsConfirmed : AckTargetsConfirmed := by
  intro s t report h
  have evidence := ackNeedsEvidence s t report h
  cases found : planFor s report with
  | none => simp [canAck, found] at evidence
  | some plan =>
    refine ⟨plan, rfl, ?_⟩
    simpa [canAck, found] using evidence

/-- 任意の照合は完了集合を削除しない。 -/
theorem confirmMonotone : ConfirmMonotone := by
  intro s planId key
  unfold confirm
  split <;> simp_all
  split <;> simp_all

/-- 計画に属さない報告は ack できない。 -/
theorem unplannedNoAck : UnplannedNoAck := by
  intro s report missing
  simp [canAck, missing]

end OperatorAgent.AssistantIngest
