import Ensemble.Flow.Spec

/-! # Issue session の停止から再開までの上部条件

対象は harness の process crash と再起動。通常 teardown、電源断、operator-agent または
worker 単独の再起動契約は別に扱う。旧 child / 外部 provider の生死は harness と独立であり、
停止・再開から推論しない。これは保存形式や保存順序の仕様ではない。

以下は性質のレビュー入口であり、実装がこれらを満たすという証明ではない。記録が利用可能である
という各前提は、記録が実際に保存されることや全 child が開始時から追跡されることを意味しない。
-/
namespace Ensemble.Flow.SessionResume

/-- 世代と試行を区別する抽象名。実 ID の生成・永続化・一意性は仮定しない。 -/
structure AttemptKey where
  generation : Nat
  attempt : Nat
  deriving DecidableEq, Repr

/-- outbox commit された一件の結果。origin は commit 時に識別できた元の作業の抽象名。 -/
structure Outcome where
  origin : Nat
  payload : Nat
  deriving DecidableEq, Repr

/-- 結果不明と、根拠により確認された状態を区別する。 -/
inductive Knowledge where
  | unknown | completed | failed | notInvoked
  deriving DecidableEq, Repr

/-- 同じ send attempt に関する、根拠のある復元可能な知識の view。 -/
structure SendRecord where
  key : AttemptKey
  knowledge : Knowledge
  deriving DecidableEq, Repr

/-- 一件に注目した意味上の view。保存 schema、全件追跡、provider の生死は表さない。 -/
structure View where
  /-- 対象の論理 Issue session を表す抽象名。ACP child session ID ではない。 -/
  logicalSession : Nat
  running : Bool
  authorized : Bool
  /-- inbox commit 前の追跡対象を表す意味上の view。物理 outbox の内容そのものではない。 -/
  outbox : Option Outcome
  /-- この view において inbox commit が確認された outcome。後続配送の履歴ではない。 -/
  inbox : Option Outcome
  send : Option SendRecord
  active : Option AttemptKey
  attributedResult : Option AttemptKey
  deriving DecidableEq, Repr

/-- `sendEvidence` は同じ attempt について根拠が得られたことを表し、根拠の入手方法は定めない。 -/
inductive Event where
  | stop | restore | observationMissing
  | lateSendResult (key : AttemptKey)
  | sendEvidence (key : AttemptKey) (knowledge : Knowledge)
  | workerCommitted (outcome : Outcome)
  | handoffAccepted | handoffRejected
  | authorize | start
  deriving DecidableEq, Repr

/-- 各 event の前後を関連づける、方式を定めない遷移関係。 -/
abbrev Transition := View → Event → View → Prop

/--
**commit 後の回収**: producer outbox に commit 済みで inbox commit 前の worker outcome は、
どの一段を経ても同じ outcome が outbox または inbox の view に残る。`outbox` は inbox commit 前の
未完了責務を表し、物理 outbox の削除や ack を意味しない。process crash や再停止も例外にしない。
これは ADR 0088 の process crash に対する回収責務を引き継ぐ条件で、最終配送・電源断後の保持・
commit 前の損失防止は含まない。inbox commit 後の配送・明示 discard は既存契約に委ねる。
-/
def CommittedOutcomeRetained (step : Transition) : Prop :=
  ∀ s e t outcome, step s e t → s.outbox = some outcome → s.inbox ≠ some outcome →
    t.outbox = some outcome ∨ t.inbox = some outcome

/--
**handoff の同一性**: inbox commit として受理した outcome は、直前の outbox にあった元の
outcome と同じである。新しい世代の作業へ付け替えない。拒否された handoff は commit とせず、
outbox に残す。旧 outcome を単に捨ててよいという意味ではない。
-/
def HandoffPreservesOrigin (step : Transition) : Prop :=
  (∀ s t, step s .handoffAccepted t →
    ∃ outcome, s.outbox = some outcome ∧ t.inbox = some outcome) ∧
  (∀ s t outcome, step s .handoffRejected t → s.outbox = some outcome →
    t.outbox = some outcome)

/--
**不確実性の保全**: 確認できた attempt が結果不明なら、同じ attempt に関する根拠なしに、
停止・再停止・観測欠落などを経ても成功、失敗、未実行と確定しない。結果不明は再実行の許可でもない。
この条件は既存 ADR の条件付き recovery を禁止するものではなく、その権限判断は別に残す。
-/
def UnknownNeedsEvidence (step : Transition) : Prop :=
  ∀ s e t record, step s e t → s.send = some record → record.knowledge = .unknown →
    (∀ k, e ≠ .sendEvidence record.key k) → t.send = some record

/--
**旧 conductor send result の誤帰属防止**: 遅れて観測した旧 attempt の応答を、別の現在 attempt の
結果として新たに記録しない。これは旧 worker outcome の回収とは別の条件である。
旧 send result の取得・同じ旧 attempt への根拠ある照合は、この条件だけでは保証しない。
-/
def NoLateSendMisattribution (step : Transition) : Prop :=
  ∀ s t old current, step s (.lateSendResult old) t → old ≠ current →
    s.attributedResult ≠ some current → t.attributedResult ≠ some current

/--
**復元と実行権限の分離**: process の停止と再開はそれ自体では新しい実行権限を与えない。
実行開始には別の判断が必要であり、復元できたことや情報が欠けていることを実行許可としない。
どの主体がどの条件で許可するかは既存契約と今後の接続に委ねる。
-/
def RestoreDoesNotAuthorize (step : Transition) : Prop :=
  (∀ s t, step s .stop t → t.running = false ∧ t.authorized = false) ∧
  (∀ s t, step s .restore t → t.running = true ∧ t.authorized = false) ∧
  (∀ s t, step s .start t → s.running = true ∧ s.authorized = true)

/--
**同じ Issue session**: この関心事の遷移では、対象として与えられた論理 session を別のものに
すり替えない。名付けと復元時の照合は前提であり、全 child の識別や実 ID の保存を保証しない。
-/
def SameLogicalSession (step : Transition) : Prop :=
  ∀ s e t, step s e t → t.logicalSession = s.logicalSession

/--
**実行権限の獲得**: 権限のない状態から権限を得る遷移には、独立の `authorize` 判断が必要。
観測欠落や遅延した旧応答などは、それだけで権限を生み出さない。判断の主体・実施条件・保存方式は
定めず、この判断の発生や妥当性を保証するものでもない。
-/
def AuthorityRequiresDecision (step : Transition) : Prop :=
  ∀ s e t, step s e t → s.authorized = false → t.authorized = true → e = .authorize

/-- 性質をまとめたもの。これを満たす relation の存在と、実装との対応は別問題。 -/
def ResumeSafety (step : Transition) : Prop :=
  CommittedOutcomeRetained step ∧ HandoffPreservesOrigin step ∧
  UnknownNeedsEvidence step ∧ NoLateSendMisattribution step ∧ RestoreDoesNotAuthorize step ∧
  SameLogicalSession step ∧ AuthorityRequiresDecision step

/-- 同じ履歴を保持する有限実行。 -/
inductive Run (step : Transition) : View → List Event → View → Prop where
  | nil (s) : Run step s [] s
  | cons {s u t e es} : step s e u → Run step u es t → Run step s (e :: es) t

/--
**条件付き回収経路**: outbox commit 済みの outcome が残る到達可能状態から、環境が受理する
有限経路を選べる。拒否の継続や停止を排除せず、経路が実際に選ばれることや時間内の成功は保証しない。
一件に注目した条件であり、Flow `RecoveryPossible` の全 reachable pending に対する条件とは別物。
-/
def OutcomeRecoveryPossible (step : Transition) (initial : View) : Prop :=
  ∀ s outcome, (∃ events, Run step initial events s) → s.outbox = some outcome →
    s.inbox ≠ some outcome → ∃ events t, Run step s events t ∧ t.inbox = some outcome

end Ensemble.Flow.SessionResume
