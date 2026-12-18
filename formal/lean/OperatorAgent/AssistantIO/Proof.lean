import OperatorAgent.AssistantIO.Model

/-! # assistant 入出力の性質の証明 -/
namespace OperatorAgent.AssistantIO

/-- operator 候補が待機中なら、候補選択はその先頭を返す。 -/
theorem operatorFirst : OperatorFirst := by
  intro s post rest pending
  simp [choose, pending]

/-- 実行中は新しい Agent 送信を開始できない。 -/
theorem noConcurrentAgent : NoConcurrentAgent := by
  intro s busy
  simp [advance, busy]

/-- archive 済みスレッドへの投稿保存は、保存観測の値にかかわらず拒否する。 -/
theorem archiveBlocksSave : ArchiveBlocksSave := by
  intro s post persisted archived
  have member : post.key.thread ∈ s.archived := by simpa using archived
  simp [save, member]

/-- OQ として直接解決できない回答からは試行を保存できない。 -/
theorem noGuessedAnswer : NoGuessedAnswer := by
  intro s answer attempt persisted missing
  simp [advance, missing]

/-- 参照先が OQ でなければ試行を保存できない。 -/
theorem noNonQuestionAnswer : NoNonQuestionAnswer := by
  intro s answer attempt persisted notQuestion
  simp [advance, notQuestion]

/-- 停止後は保存投稿を保ち、一時的な試行送信権を消す。 -/
theorem stopKeepsPosts : StopKeepsPosts := by
  intro s t h
  simp [Step, advance] at h
  rcases h with ⟨_, rfl⟩
  exact ⟨rfl, rfl⟩

end OperatorAgent.AssistantIO
