/-! # shutdown と dispatch の上部条件

一つの send attempt に注目する、通常の session shutdown の抽象 view。選択、実 send の開始、
shutdown 要求、判断の根拠、遅延結果の観測を区別する。実装の reducer や通信方式の写しではない。

要求後の新規 send 開始禁止の境界は未決であり、安全点や停止成立を定義しない。取消しの試行も
禁止しない。provider の停止、結果や副作用の確定、項目の永続保持・最終所在・再配送、時間内の
進行は保証しない。process 終了や owned resource teardown は対象外で、ADR 0030 の `/close` の
保証を否定しない。ADR 0013 の loop 停止と process 終了も別である。

既存 `Flow/Spec.lean` の定義を変更せず関心事を分けるため別スライスに置く。#855 の
`Observation.dispatched` は実 send 開始の意味のままであり、この view と既存 Flow の遷移、
`RecoveryPossible`、下部契約、runtime の接続は未検証である。
-/
namespace Ensemble.Flow.Shutdown

/--
一つの attempt に関する判断。`notInvoked` はこの attempt の実 send が始まっていないという
判断であり、provider 側の未実行とは異なる。`unknown` はどちらの未実行も意味しない。
-/
inductive Judgment where
  | unknown | notInvoked | completed | succeeded | failed
  deriving DecidableEq, Repr

/--
単一 attempt の意味上の view。`started` は実 send 開始を表し、選択、lease、開始要求や
provider の受理・完了を表さない。`judgment` はこの view の判断で、実際の証拠の保存先ではない。
-/
structure View where
  selected : Bool
  started : Bool
  shutdownRequested : Bool
  /-- この attempt の結果待ちが終端したこと。process の終了ではない。 -/
  waitEnded : Bool
  judgment : Judgment
  deriving DecidableEq, Repr

/--
外部事象の意味上の区別。`evidence` は対応する判断の根拠が得られたことを表す入力であり、
根拠の取得や正しさをこのモデルが検証するわけではない。`lateObservation` は既に終端した
待機の後の観測であり、新たな判断の根拠として採用する操作とは区別する。
-/
inductive Event where
  | select | sendStarted | shutdownRequest | waitInterrupted
  | evidence (judgment : Judgment)
  | lateObservation (judgment : Judgment)
  deriving DecidableEq, Repr

/-- 方式を指定しない一段の遷移関係。 -/
abbrev Transition := View → Event → View → Prop

/--
**選択と実開始の分離**: 未開始から実開始の view に変わるには、実 send 開始の event が必要。
選択・lease・開始要求だけでは開始の根拠にならない。開始の発生、provider の受理や完了、
開始観測の完全性は保証しない。初期 view の妥当性は別の前提である。
-/
def StartNeedsStartEvent (step : Transition) : Prop :=
  ∀ s e t, step s e t → s.started = false → t.started = true → e = .sendStarted

/--
**開始事実の保持**: 一度記録した同じ attempt の実開始は、後続の事象で未開始に戻さない。
取消しの試行やその成否、provider の動作は制約しない。開始の観測・保存の完全性は保証しない。
-/
def StartFactPreserved (step : Transition) : Prop :=
  ∀ s e t, step s e t → s.started = true → t.started = true

/--
**判断には根拠が必要**: 判断を unknown 以外の値に新たに変えるには、同じ判断の根拠を表す
入力が必要。shutdown 要求、選択、待機打切りや遅延観測だけから未実行・完了・成功・失敗を
断定しない。根拠の真実性・保存・到着、最終的な確定は保証しない。初期判断は対象外である。
-/
def JudgmentNeedsEvidence (step : Transition) : Prop :=
  ∀ s e t, step s e t → t.judgment ≠ .unknown → t.judgment ≠ s.judgment →
    e = .evidence t.judgment

/--
**実開始と未実行の矛盾を避ける**: 実開始を記録した view を、同時に未実行とは判断しない。
開始の事実から provider の受理や成功を導かず、結果不明を失敗・未実行に読み替えない。
各入力の根拠の妥当性や、開始事実を常に観測できることは保証しない。
-/
def StartExcludesNotInvoked (step : Transition) : Prop :=
  ∀ s e t, step s e t → t.started = true → t.judgment ≠ .notInvoked

/--
**shutdown 要求自体は実行事実や判断を変えない**: 要求の一段では開始と判断を保持する。
他の事象が要求と前後して生じること、取消しの試行や要求後の実開始を禁止しない。
shutdown の完了、provider 停止や結果の確定は保証しない。
-/
def RequestPreservesFacts (step : Transition) : Prop :=
  ∀ s t, step s .shutdownRequest t →
    t.shutdownRequested = true ∧ t.started = s.started ∧ t.judgment = s.judgment

/--
**遅延結果の観測と反映の分離**: `lateObservation` は結果待ちの終端後の観測であり、
その観測だけでは終端状態や既存の判断を書き換えない。別途の根拠に基づく判断を禁止せず、
結果の到着・観測・反映のいずれも保証しない。任意状態からの遅延観測の可能性も要求しない。
-/
def LateObservationPreservesJudgment (step : Transition) : Prop :=
  ∀ s t result, step s (.lateObservation result) t →
    s.waitEnded = true ∧ t.waitEnded = s.waitEnded ∧ t.judgment = s.judgment

/-- 上記の性質文面の組。これを満たす relation の存在や実装との対応は別問題。 -/
def ShutdownSafety (step : Transition) : Prop :=
  StartNeedsStartEvent step ∧ StartFactPreserved step ∧ JudgmentNeedsEvidence step ∧
  StartExcludesNotInvoked step ∧ RequestPreservesFacts step ∧ LateObservationPreservesJudgment step

/-- 同じ具体的な履歴を保持する有限実行。 -/
inductive Run (step : Transition) : View → List Event → View → Prop where
  | nil (s : View) : Run step s [] s
  | cons {s u t : View} {e : Event} {es : List Event} :
      step s e u → Run step u es t → Run step s (e :: es) t

end Ensemble.Flow.Shutdown
