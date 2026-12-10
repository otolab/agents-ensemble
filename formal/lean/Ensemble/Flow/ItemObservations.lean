import Ensemble.Flow.Core

/-! # 項目の観測と状態の対応

旧 Flow view の一段についての小さな上部条件。観測はその一段の出力であり、
物理的な I/O や複数段を一段に写す方法は定めない。新 DispatchRecovery view、
下部、runtime との接続は未証明。dispatch の経路と包括的な変更枠は扱わない。
-/

namespace Ensemble.Flow

open Ensemble.Vocabulary Ensemble.Shared.BatchLedger

/--
新規 ID の同じ kind の pending 化と受理観測の対応。process-local な項目 view であり、
inbox の保存 commit、producer handoff、拒否や電源断後の保持を表さない。
-/
def AcceptanceConsistent (step : Transition) : Prop :=
  ∀ s e obs t, step s e obs t → ∀ id kind,
    .accepted id kind ∈ obs ↔ s.items id = none ∧ t.items id = some ⟨kind, .pending⟩

/--
pending 項目の同じ kind の discarded 化と破棄観測の対応。破棄を許す操作や根拠は
定めず、選択済み batch 全体の破棄、保存確定、再取込抑止を代替しない。
-/
def PendingDiscardConsistent (step : Transition) : Prop :=
  ∀ s e obs t, step s e obs t → ∀ id,
    .discarded id ∈ obs ↔ ∃ kind,
      Pending s id kind ∧ t.items id = some ⟨kind, .discarded⟩

/--
再投入の対象として呼び出し側が事前状態・入力・ID から与える分類。観測や事後状態を
引数にせず、観測の有無によって対象を定義しない。分類の正しさ・網羅性は別の責務。
-/
abbrev WatchRetryScope := State → Event → EventId → Prop

/--
分類済み watch report retry について、同じ report の再待機と観測を対応させる。
対象外の遷移や観測には何も課さず、scope が常に偽なら空虚に成立する。
Core には変化の理由がないため、scope は観測と独立した根拠から与える必要がある。
元の send result と再投入が同じ遷移で起きること、非 completed result、attempt、
retry の実行や順序は要求しない。Issue の interrupted batch は対象ではない。
-/
def WatchRetryConsistent (scope : WatchRetryScope) (step : Transition) : Prop :=
  ∀ s e obs t, step s e obs t → ∀ id, scope s e id →
    (.requeued id ∈ obs ↔
      s.items id = some ⟨.watchReport, .dispatched⟩ ∧
      t.items id = some ⟨.watchReport, .pending⟩)

/--
結果の受理を外部から分類する前提。事前状態と event だけを使い、事後の completed 欄や
観測から受理を作らない。未受理・stale の event は偽とすることを呼び出し側に委ねる。
この分類自体は runtime の受理や正当性の証明ではない。
-/
abbrev ResultAcceptance := State → Event → Prop

/--
完了結果と対象 attempt の相関。単独 send は同じ send lease、batch は同じ batch の
record と直近の未確定 attempt を要求する。event が実際に受理されたかは別の前提。
-/
def CorrelatedCompletedResult (s : State) (e : Event) (attempt : AttemptId) : Prop :=
  (e = .sendResult attempt .completed ∧ s.lease = some (.send attempt)) ∨
  (∃ batch record, e = .batchSendResult batch attempt .completed ∧
    s.batchHistory batch = some record ∧ record.id = batch ∧
    LastStartedBatchAttempt record attempt)

/--
既存の完了記録を保持し、新規記録と、未完了 attempt に対する受理済み・相関済みの
completed result event を対応させる。未受理や相関しない event は新規記録を要求せず、
no-op を許す。accepted と相関の前提自体は外部の正しさを保証しない。
完了 observation、delivery ack、batch 完了、provider の処理は扱わない。
-/
def CompletionRecordConsistent (accepted : ResultAcceptance) (step : Transition) : Prop :=
  ∀ s e obs t, step s e obs t → ∀ attempt,
    (s.completed attempt → t.completed attempt) ∧
    (¬ s.completed attempt →
      (t.completed attempt ↔ accepted s e ∧ CorrelatedCompletedResult s e attempt))

end Ensemble.Flow
