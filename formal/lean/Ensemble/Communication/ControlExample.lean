import Ensemble.Communication.Control

/-! # 制御口の部分外形の充足例と観測の限界

`Compatible` は提供側保証と通信側根拠の解釈条件を同時に満たす、非空な関係である。
各入力について結果が存在することは、この例を選んだ結果であり、任意の実通信が
応答する保証ではない。例は一試行の有限な結果の組であり、通信の実行トレースや
網羅探索ではない。本文は例専用の値であり、公開の相関 ID ではない。

配送・処理・返答・永続化はモデル化しておらず、その保証を例から追加しない。
拒否・エラーでも受付の両値を許すことで、未採用の C に依存していないことを照らす。
-/
namespace Ensemble.Communication.Control.Example

/-- 指定例の通常メッセージ。内容を条件に受付保証を弱めない。 -/
def input : Input := ⟨"作業の状況を確認してください。"⟩

/-- 今回の投入に対する受付確認が得られた観測。 -/
def acknowledged : Observation := ⟨.acknowledged, false, false⟩

/-- 応答が欠落し、未送信とする根拠もない観測。 -/
def missing : Observation := ⟨.absent, false, false⟩

/-- 明示的拒否を含みうるエラー応答。未送信根拠とは別である。 -/
def error : Observation := ⟨.error, false, false⟩

/-- 接続前に送信していない根拠がある観測。この例では根拠は事実に整合する。 -/
def beforeConnection : Observation := ⟨.absent, true, false⟩

/-- この具体関係は、通信側根拠条件による免責なしに提供側保証を満たす。 -/
theorem compatible_guarantees : Guarantees Compatible := by
  intro _input _accepted _observation result
  exact result.1

/-- 任意の内容について、受付確認を含む結果がある非空な充足例。応答必達の定理ではない。 -/
theorem acknowledged_possible (request : Input) : Compatible request true acknowledged := by
  simp [Compatible, ResponseSound, EvidenceSound, acknowledged]

/-- この例で仮定・保証を同時に満たす結果が存在し、偽の条件だけには頼っていない。 -/
theorem nonempty (request : Input) :
    ∃ accepted observation, Compatible request accepted observation :=
  ⟨true, acknowledged, acknowledged_possible request⟩

/-- 受付確認を得ながら今回の投入が未受付である結果は許さない。 -/
theorem false_acknowledgment_impossible : ¬ Compatible input false acknowledged := by
  simp [Compatible, ResponseSound, acknowledged]

/-- 正常例で得た知識は、モデル内の受付事実に忠実である。 -/
theorem normal_knowledge : KnowledgeSound true (knowledge acknowledged) := by
  exact knowledge_sound (acknowledged_possible input).1 (acknowledged_possible input).2

/-- 同じ無応答観測は、受付済みと未受付の両方の結果と両立する。 -/
theorem missing_allows_both :
    Compatible input true missing ∧ Compatible input false missing := by
  simp [Compatible, ResponseSound, EvidenceSound, missing]

/-- 無応答を未受付と断定することも、受付済みと断定することもできない。 -/
theorem missing_does_not_decide :
    ¬ (∀ accepted, Compatible input accepted missing → accepted = false) ∧
    ¬ (∀ accepted, Compatible input accepted missing → accepted = true) := by
  constructor
  · intro h
    have impossible := h true missing_allows_both.1
    cases impossible
  · intro h
    have impossible := h false missing_allows_both.2
    cases impossible

/-- 再接続できた後も、過去の無応答試行は両方の受付結果と両立する。 -/
theorem reconnected_allows_both :
    Compatible input true { missing with reconnected := true } ∧
    Compatible input false { missing with reconnected := true } := by
  exact ⟨(reconnect_keeps_compatibility input true missing true).2 missing_allows_both.1,
    (reconnect_keeps_compatibility input false missing true).2 missing_allows_both.2⟩

/-- エラー／拒否応答から未受付を導く C は採用せず、受付の両値を許す。 -/
theorem error_allows_both :
    Compatible input true error ∧ Compatible input false error := by
  simp [Compatible, ResponseSound, EvidenceSound, error]

/-- 正しい未送信根拠を持つ例は非空で、今回の未受付という知識と整合する。 -/
theorem before_connection_possible : Compatible input false beforeConnection := by
  simp [Compatible, ResponseSound, EvidenceSound, beforeConnection]

/-- 未送信根拠が正しいとき、受付済みとする結果とは両立しない。 -/
theorem before_connection_excludes_acceptance : ¬ Compatible input true beforeConnection := by
  simp [Compatible, EvidenceSound, beforeConnection]

#guard knowledge acknowledged == .accepted
#guard knowledge missing == .unknown
#guard knowledge error == .unknown
#guard knowledge beforeConnection == .notAccepted
#guard knowledge { missing with reconnected := true } == .unknown
#guard knowledge { error with reconnected := true } == .unknown

end Ensemble.Communication.Control.Example
