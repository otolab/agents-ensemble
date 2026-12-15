/-! # Agent への送信についての上部要求（#1210）

この slice は harness と Agent の接続面に対して問う性質を述べる。Pi や adapter に
これらの性質を仮定させるものではなく、下部の実装適合・実行の進行も証明しない。
成功と今回の入力・応答の保存の対応は候補となる要求であり、現行の `finished` に対する
普遍的保証ではない。保存は観測された論理的な追記で、crash durability は含まない。
-/
namespace Ensemble.Flow.AgentBoundary

/-- 単一 session の観測。項目 ID はこの view 内の相関用であり実 session ID ではない。 -/
structure View where
  active : Option Nat
  currentInputWritten : Bool
  currentResponseWritten : Bool
  deriving DecidableEq, Repr

/-- 外部から見た事象。入力・応答の保存は別の観測である。 -/
inductive Event where
  | start (id : Nat)
  | finish (id : Nat)
  | cancelRequest (id : Nat)
  | cancelResult (id : Nat)
  | inputWritten (id : Nat)
  | responseWritten (id : Nat)
  deriving DecidableEq, Repr

/-- view と事象の関係。具体的な実装や公平性は含まない。 -/
abbrev Transition := View → Event → View → Prop

/-- **send は一度に一本**: 実行中の別 send 開始を relation が受理しない。 -/
def SerialSend (step : Transition) : Prop :=
  ∀ s id t, s.active.isSome → ¬ step s (.start id) t

/-- **保存済み応答を伴う完了という候補要求**: 同じ進行中 send の finish に先立ち、
入力と応答の書込みが観測されている。finished の実装意味から導いた性質ではない。 -/
def FinishHasCurrentWrites (step : Transition) : Prop :=
  ∀ s id t, step s (.finish id) t →
    s.active = some id ∧ s.currentInputWritten = true ∧ s.currentResponseWritten = true

/-- **cancel の要求と結果の分離**: 要求だけでは終了したとは記録しない。
結果が cancelled になること、あるいは要求後の処理停止を保証しない。 -/
def CancelRequestKeepsActive (step : Transition) : Prop :=
  ∀ s id t, step s (.cancelRequest id) t → t.active = s.active

end Ensemble.Flow.AgentBoundary
