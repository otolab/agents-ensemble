/-! # 場の制御口：通常メッセージ一回の投入に対する部分外形

場の制御口はサブコマンドと並ぶ Ensemble の入口である。ここでは、今回の投入に
対応する受付確認の意味だけを記述する。コア、内部 queue、wire、公開 ID、追跡機構を
定義しない。ほかの操作、親への詳細化、下部との接続、実装適合は扱わない。

根拠は [#1339 の計画合意](https://github.com/otolab/agents-ensemble/issues/1339#issuecomment-7905341150)
と [#1338 への共有](https://github.com/otolab/agents-ensemble/issues/1338#issuecomment-7905341588)。
[現行 API 文書](../../../../docs/live-open-question-control-api.md)の operator.message.send と
Retry 節は意図を読む材料であり、実装がこの外形を満たす根拠ではない。

受付確認は受付だけを示す。配送、処理完了、会話の返答、永続化、期限内の応答、必達を
約束しない。利用者・意思決定者の選択には仮定を置かず、入力の妥当性条件で保証を
免責しない。拒否・エラーから未受付を導く契約 C は未採用である。

`accepted` は今回の投入が受け付けられたという意味上の事実であり、公開状態や
内部台帳ではない。`Observation` は利用側に得られた情報であり、この事実とは別である。
同じ一試行を引数の組で扱い、異なる投入の応答を対応付ける実通信の仕組みは定めない。

通信側の未送信根拠は提供側の応答保証と分離する。単なる接続エラー名からその根拠を
作ってはならない。接続前に送信していない根拠が正しいという `EvidenceSound` は、
その分類を使う場合の解釈条件であって、Ensemble が根拠を供給する保証ではない。
無応答や再接続から場全体の停止も推測しない。場の状態はこの外形の観測対象に含めない。
-/
namespace Ensemble.Communication.Control

/-- 今回投入する通常メッセージ。配送政策・wire の入力検査はこの部分外形に含めない。 -/
structure Input where
  /-- 投入する内容。本文の意味や、それに対する意思決定者の行動は制約しない。 -/
  message : String
  deriving DecidableEq, Repr

/-- 今回の投入に対応して観測した通信上の応答。会話上の返答ではない。 -/
inductive Reply where
  /-- 受付を確認する応答。後続処理の完了ではない。 -/
  | acknowledged
  /-- 拒否を含むエラー応答。今回の契約では未受付の証拠にしない。 -/
  | error
  /-- 応答が得られていない。要求の到達・受付の有無はこの値からは分からない。 -/
  | absent
  deriving DecidableEq, Repr

/-- 一試行について利用側が得た観測。再接続は過去の結果の照合とは別の観測である。 -/
structure Observation where
  /-- 今回の投入に対応する通信上の応答、又はその欠落。 -/
  reply : Reply
  /-- 接続前に今回の試行を送信していない根拠があること。エラー名とは区別する。 -/
  notSentBeforeConnection : Bool
  /-- その後の再接続成功の観測。今回の受付の証拠にはしない。 -/
  reconnected : Bool
  deriving DecidableEq, Repr

/-- 提供側の約束 A。受付確認を返したなら、今回の投入は受け付けられている。 -/
def ResponseSound (accepted : Bool) (observation : Observation) : Prop :=
  observation.reply = .acknowledged → accepted = true

/--
通信側の根拠を解釈する条件 B。未送信根拠があるなら今回の投入は未受付であり、
その試行への応答もない。根拠の常時取得や正確な分類を提供側に要求する法則ではない。
根拠がない場合は何も仮定しない。
-/
def EvidenceSound (accepted : Bool) (observation : Observation) : Prop :=
  observation.notSentBeforeConnection = true →
    accepted = false ∧ observation.reply = .absent

/--
一試行の許される結果関係に求める提供側保証。通信側の根拠条件を前提にせず、
受付確認の正確さを要求する。関係の全域性・進行・期限は要求しない。
-/
def Guarantees (outcomes : Input → Bool → Observation → Prop) : Prop :=
  ∀ input accepted observation, outcomes input accepted observation →
    ResponseSound accepted observation

/--
提供側保証と正しい通信側根拠の両方に整合する一試行の関係。
内部の状態遷移ではない。未送信根拠のない error / absent は受付の両値を許し、
再接続成功にも制約を加えない。非空な充足例と知識の限界を検査する基準に使う。
-/
def Compatible (_input : Input) (accepted : Bool) (observation : Observation) : Prop :=
  ResponseSound accepted observation ∧ EvidenceSound accepted observation

/-- 観測から確認できる今回の受付結果。不明は未受付とは異なる。 -/
inductive Knowledge where
  /-- 今回の投入の受付を確認できた。 -/
  | accepted
  /-- 通信側の正しい未送信根拠により、今回の投入の未受付を確認できた。 -/
  | notAccepted
  /-- 受付の有無は分からない。 -/
  | unknown
  deriving DecidableEq, Repr

/--
受付確認又は未送信根拠だけを使う知識の読み取り。拒否・エラー、無応答、
再接続成功だけでは過去の受付結果を確定しない。
-/
def knowledge (observation : Observation) : Knowledge :=
  match observation.reply with
  | .acknowledged => .accepted
  | .error | .absent =>
    if observation.notSentBeforeConnection then .notAccepted else .unknown

/-- 確認できたと述べる受付結果が意味上の事実に忠実であること。不明は断定しない。 -/
def KnowledgeSound (accepted : Bool) : Knowledge → Prop
  | .accepted => accepted = true
  | .notAccepted => accepted = false
  | .unknown => True

/-- 提供側の保証を満たす任意の結果関係で、受付確認は今回の受付を示す。 -/
theorem acknowledgment_confirms
    {outcomes : Input → Bool → Observation → Prop} (laws : Guarantees outcomes)
    {input : Input} {accepted : Bool} {observation : Observation}
    (result : outcomes input accepted observation)
    (ack : observation.reply = .acknowledged) : accepted = true :=
  laws input accepted observation result ack

/-- 正しい通信側根拠による未受付の確認。提供側保証から導く性質ではない。 -/
theorem not_sent_confirms {accepted : Bool} {observation : Observation}
    (evidence : EvidenceSound accepted observation)
    (notSent : observation.notSentBeforeConnection = true) : accepted = false :=
  (evidence notSent).1

/-- 提供側保証と通信側根拠の解釈条件の下で、知識の読み取りは受付事実を誤断定しない。 -/
theorem knowledge_sound {accepted : Bool} {observation : Observation}
    (response : ResponseSound accepted observation)
    (evidence : EvidenceSound accepted observation) :
    KnowledgeSound accepted (knowledge observation) := by
  cases observation with
  | mk reply notSent reconnected =>
    cases reply <;> cases notSent <;>
      simp_all [knowledge, KnowledgeSound, ResponseSound, EvidenceSound]

/-- 再接続の成否を書き換えても、この観測から確認できる過去の受付結果は変わらない。 -/
theorem reconnect_keeps_knowledge (observation : Observation) (reconnected : Bool) :
    knowledge { observation with reconnected := reconnected } = knowledge observation := by
  rfl

/-- 再接続の成否は、この部分外形で許される過去の受付結果を狭めない。 -/
theorem reconnect_keeps_compatibility (input : Input) (accepted : Bool)
    (observation : Observation) (reconnected : Bool) :
    Compatible input accepted { observation with reconnected := reconnected } ↔
      Compatible input accepted observation := by
  rfl

end Ensemble.Communication.Control
