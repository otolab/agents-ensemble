/-! # 共通 Harness：一会話の受付と送信（草案）

この外形は #1312 の構造案（issuecomment-7864571136）と受付合意
（issuecomment-7863567822）に基づく。operator と assistant は同じ外形の別
instance を使うが、二会話の実際の独立性や役割別接続との詳細化は未接続である。
Agent は tool loop を持ち、tool の外部効果と試行相関はここで定めない。

受付成功は入力と属性を引渡し待ちとして保持したことであり、発行、引渡し、Agent の
処理完了、永続化ではない。同内容でも別の受付単位は別に追跡する。発行、引渡し根拠の
観測、報告、対象 send の返却は別の出来事である。未引渡しの受付単位は、その単位に
対応した引渡し根拠を得るまで追跡できる。これは具体 ID の生成、参照寿命、保持方式や
crash durability を決めない。

一会話では未終結 send がある間、また Harness の前回状態が failed の間は send を
発行しない。failed からの回復は未決であり、この発行条件は永久停止を意味しない。
対象の返却または resume
による対象ターンの終結と記録有無の判明を、終結の根拠とする。直前の操作について
Harness が持つ三状態と send の未終結は別であり、unknown として返却された send の
終結と Harness 状態の failed への更新も別の保証である。resume 判明それ自体は
三状態を変えず、成功を意味しない。これは #1312・ADR 0105 の記載を根拠とする。

制御は送信側の意図の受付・保持と、発行済みの一回の制御の元意図・対象を分ける。
返却はその元対象に関係づけ、制御返却だけで他の send を終結させない。未発行分の
取り下げと既発行の効果は別である（#1312 issuecomment-7864668901）。ただし意図の
意味に対象が適合することは未接続であり、意図と対象の単なる対応を適合の証明としない。
対象集合の評価時点や「いま処理しているすべて」の意味は決めず、空集合への一律の
取り下げだけで要求を満たすとしない。制御返却時の前回状態も一律には定めない。
`Control` は制御一回を表すつもりの抽象値だが、返却後に同じ値を再発行しないことや、
途中から観測し始めた制御が実際に発行済みであることはまだ形式化していない。具体参照の
寿命を決めずに発行ごとの区別をどう保証するかは未決である。

この草案は一会話の正常経路と一部の安全性に限る。発行後の payload の保存や
先行記録・属性・failed 以外の三状態に基づく送信可否、返却喪失、自然終了、意図と
対象の意味の適合、resume 失敗時の通知・人による始め直し、具体的な batch 選択、
通常入力・Esc・押し出しの全規則は未形式化であり、不要と決めたものではない。
selector の意味・評価時点・参照の寿命や、inq-6 の未承認の状態更新表をここで決めない。
`step` と `Guarantees` は関心のある部分だけを制約し、未記述の更新・回復を許可する
完成済みの遷移表ではない。`other` によって failed を離れる振舞いが書けても、回復の
正当性を示さない。`Input` は外から区別する受付単位、`Message` は属性を含む
内容である。待機中の単位と同じ単位を再び受付成功にできないことを要求するが、参照の
生成法、待機後の再利用、公開方法、retry との関係は決めない。

根拠は Agent／runtime から接続を経て得る観測を想定する。実際の引渡しを報告できる
ためには、外部が示す観測がその時点より前の同じ send・受付単位の実際の引渡しに
忠実である必要がある。`EvidenceSoundAt` はその条件を露出する候補であり、関係の真偽、
供給や実物適合、新しい外部仮定の採用を示さない。根拠欠落時の挙動も未完成である。
実 runtime の適合、保存、進行と期限は示さない。
-/
namespace OperatorAgent.Harness

/-- Harness 自身の「前回どうだったか」。個別 send の状態ではない。 -/
inductive Previous where
  | succeeded | failed | unknown
  deriving DecidableEq, Repr

/-- 対象 send の返却結果。unknown の返却と返却の観測欠落は別。 -/
inductive SendResult where
  | succeeded | failed | unknown | cancelled
  deriving DecidableEq, Repr

/-- resume により対象ターンの終結とともに判明した記録の有無。 -/
inductive Recorded where
  | present | absent
  deriving DecidableEq, Repr

/-- 一会話の外から見える出来事。引渡しは内容ではなく受付単位に対応する。 -/
inductive Event (Input Send Batch Evidence Intent Control : Type) where
  | accepted (input : Input)
  | issued (send : Send) (batch : Batch)
  | observedHandoff (send : Send) (input : Input) (evidence : Evidence)
  | reportedHandoff (send : Send) (input : Input) (evidence : Evidence)
  | returned (send : Send) (result : SendResult)
  | resumed (send : Send) (recorded : Recorded)
  | cancelReturned (send : Send)
  | intentAccepted (intent : Intent)
  | intentWithdrawn (intent : Intent)
  | intentFinished (intent : Intent)
  | controlIssued (intent : Intent) (control : Control) (target : Send)
  | controlReturned (control : Control) (target : Send)
  | other

/-- 一会話の観測と許される一段。具体的な判断部や他モデルに依存しない。 -/
structure Interface where
  /-- 外部から区別できる観測状態。内部の queue や scheduler ではない。 -/
  State : Type
  /-- 属性を含む入力内容。同内容の別受付を同一視しない。 -/
  Message : Type
  /-- 一つの受付単位。具体的な参照や生成方式は定めない。 -/
  Input : Type
  /-- 受付単位の属性を含む内容。複数の単位が同じ内容を持てる。 -/
  content : Input → Message
  /-- 一回の send を参照する抽象的な値。表現や寿命は未決。 -/
  Send : Type
  /-- 一回の send に渡した payload。選択・構築方式は未決。 -/
  Batch : Type
  /-- 入力と send に対応する引渡し根拠。供給方法は未決。 -/
  Evidence : Type
  /-- 観測できる、引渡し待ちの受付単位。 -/
  pending : State → Input → Prop
  /-- 観測できる、返却等による終結がまだ分からない send。 -/
  unsettled : State → Send → Prop
  /-- 以前に発行した send と、そのときの batch の対応。 -/
  issued : State → Send → Batch → Prop
  /-- 発行した batch が含む入力。内容の選択方法は定めない。 -/
  member : Batch → Input → Prop
  /-- 対応する引渡し根拠が観測済みであること。外部事実との対応は未接続。 -/
  handoffEvidence : State → Send → Input → Evidence → Prop
  /-- Harness 自身の前回状態。send ごとに付く値ではない。 -/
  previous : State → Previous
  /-- ある時点の公開された状況の型。 -/
  Situation : Type
  /-- 送信側の対象指定の意味の置き場。具体 ID の列挙に限定しない。 -/
  TargetIntent : Type
  /-- 一回の操作意図を区別する抽象的な単位。 -/
  Intent : Type
  /-- 送信側の指定。対象集合への解釈・評価時点は未決。 -/
  intentValue : Intent → TargetIntent
  /-- 未処理の意図が保持されていること。 -/
  intentPending : State → Intent → Prop
  /-- ある時点の公開された状況。 -/
  situation : State → Situation
  /-- 公開状況で意図が保持中と分かること。 -/
  visibleIntent : Situation → Intent → Prop
  /-- 発行される一回の制御を区別する抽象的な単位。ID 発番や寿命は定めない。 -/
  Control : Type
  /-- 制御一回の元の意図と対象。発行後に別の send に付け替えられない。
  発行前に対象を評価・決定する方式や、具体参照の寿命を要求する関数ではない。 -/
  controlOrigin : Control → Intent × Send
  /-- 既に発行され、返却の観測を待つ制御。 -/
  controlInFlight : State → Control → Prop
  /-- 対象に対応する制御返却が観測されたこと。 -/
  controlReturnObserved : State → Control → Prop
  /-- 外から見える出来事と、その前後の観測に対する遷移関係。 -/
  step : State → Event Input Send Batch Evidence Intent Control → State → Prop
  /-- 外部の観測が対象と根拠に忠実である等、周囲に頼る条件の置き場。
  内容の採否と仮定が満たされない場合の対応は未決。 -/
  assumptions : Prop

/-- 最初の草案で表す、一会話の条件付き保証。 -/
structure Guarantees (i : Interface) : Prop where
  /-- 受付成功は待機中の単位と区別でき、その単位を引渡し待ちとして観測できる。 -/
  acceptedPending : ∀ {s t input}, i.step s (.accepted input) t →
    ¬ i.pending s input ∧ i.pending t input
  /-- 待機単位は、同じ単位・発行済み batch に対応する引渡し根拠の観測まで追跡できる。 -/
  pendingUntilEvidence : ∀ {s t event input}, i.step s event t → i.pending s input →
    i.pending t input ∨ ∃ send batch evidence,
      event = .observedHandoff send input evidence ∧ i.issued s send batch ∧
        i.member batch input ∧ i.handoffEvidence t send input evidence
  /-- 未終結 send がある間、または Harness の前回状態が failed の間は発行しない。
  他の投入条件や failed からの回復規則はここでは定めない。 -/
  serialIssue : ∀ {s t send batch}, i.step s (.issued send batch) t →
    (∀ previousSend, ¬ i.unsettled s previousSend) ∧ i.previous s ≠ .failed ∧
      i.unsettled t send ∧ i.issued t send batch
  /-- 引渡し観測は、対象 send の発行済み batch に含まれる同じ受付単位の根拠である。 -/
  observedMatchesIssue : ∀ {s t send input evidence},
    i.step s (.observedHandoff send input evidence) t →
    ∃ batch, i.issued s send batch ∧ i.member batch input ∧
      i.handoffEvidence t send input evidence
  /-- 引渡し報告は、対象 send と受付単位に対応した観測済み根拠を持つ。 -/
  reportSupported : ∀ {s t send input evidence},
    i.step s (.reportedHandoff send input evidence) t →
    i.handoffEvidence s send input evidence
  /-- 対象 send の返却を受理すれば、その send は終結する。 -/
  returnedSettles : ∀ {s t send result}, i.step s (.returned send result) t →
    i.unsettled s send → ¬ i.unsettled t send
  /-- 結果 unknown の返却を受理すると Harness の前回状態は failed になる。 -/
  unknownUpdatesPrevious : ∀ {s t send}, i.step s (.returned send .unknown) t →
    i.unsettled s send → i.previous t = .failed
  /-- resume による対象ターンの終結と記録有無の判明は、その send を終結させる。 -/
  resumeSettles : ∀ {s t send recorded}, i.step s (.resumed send recorded) t →
    i.unsettled s send → ¬ i.unsettled t send
  /-- resume 判明そのものは Harness の前回状態を変えない。 -/
  resumeKeepsPrevious : ∀ {s t send recorded}, i.step s (.resumed send recorded) t →
    i.previous t = i.previous s
  /-- 未終結が消えるのは、その対象の返却か resume 判明を受理したときだけ。 -/
  settlementHasCause : ∀ {s t event send}, i.step s event t →
    i.unsettled s send → ¬ i.unsettled t send →
      (∃ result, event = .returned send result) ∨
        (∃ recorded, event = .resumed send recorded)
  /-- 意図の受付後は、その意図を保持する。 -/
  intentAccepted : ∀ {s t intent}, i.step s (.intentAccepted intent) t → i.intentPending t intent
  /-- 保持中の意図は、取り下げか処理終了まで保持される。発行だけでは消えない。 -/
  intentRetained : ∀ {s t event intent}, i.step s event t → i.intentPending s intent →
    i.intentPending t intent ∨ event = .intentWithdrawn intent ∨ event = .intentFinished intent
  /-- 未発行分の意図を取り下げたら、その意図は処理待ちではなくなる。 -/
  intentWithdrawn : ∀ {s t intent}, i.step s (.intentWithdrawn intent) t →
    i.intentPending s intent ∧ ¬ i.intentPending t intent
  /-- 保持中の意図は、その時点の公開状況から分かる。 -/
  intentVisible : ∀ s intent, i.intentPending s intent → i.visibleIntent (i.situation s) intent
  /-- 発行した制御を元意図・対象に結びつけ、返却待ちとして追跡する。
  対象が指定の意味に適合するかは別途未接続。 -/
  controlIssue : ∀ {s t intent control target}, i.step s (.controlIssued intent control target) t →
    i.intentPending s intent ∧ i.controlOrigin control = (intent, target) ∧
      ¬ i.controlInFlight s control ∧ i.controlInFlight t control
  /-- 新しく返却待ちになる制御には、その制御の発行が対応する。
  途中から観測し始める初期状態の正当性は、この一段の条件だけでは示さない。 -/
  controlFlightStartsWithIssue : ∀ {s t event control}, i.step s event t →
    ¬ i.controlInFlight s control → i.controlInFlight t control →
      ∃ intent target, event = .controlIssued intent control target
  /-- 発行済み制御は、同じ制御の返却を観測するまで追跡される。
  意図を取り下げても、発行済みの効果を取り消したことにはならない。 -/
  controlRetained : ∀ {s t event control}, i.step s event t → i.controlInFlight s control →
    i.controlInFlight t control ∨ ∃ target, event = .controlReturned control target ∧
      i.controlReturnObserved t control
  /-- 制御の返却は、発行済みの同じ制御とその元対象に記録される。 -/
  controlReturn : ∀ {s t control target}, i.step s (.controlReturned control target) t →
    i.controlInFlight s control ∧ (i.controlOrigin control).2 = target ∧
      i.controlReturnObserved t control

/-- 外部条件が満たされる限りで、上記の保証を求める。仮定の内容は未決。 -/
def Satisfies (i : Interface) : Prop := i.assumptions → Guarantees i

/-- 外部の引渡し観測の意味について、その時点に必要な条件の候補。
`actual s send input` はその時点までに実際にその send に引き渡された外部事実であり、
Harness の任意のフラグではない。外部 Agent／runtime と接続の観測がその事実に忠実で
あることを要求する。この条件の採用や実物との対応は未決。 -/
def EvidenceSoundAt (i : Interface) (actual : i.State → i.Send → i.Input → Prop)
    (s : i.State) : Prop :=
  ∀ send input evidence, i.handoffEvidence s send input evidence → actual s send input

/-- 根拠が実際の引渡しに忠実な場合に限り、報告から実際の引渡しを言える。 -/
theorem reportActual (i : Interface) (g : Guarantees i)
    (actual : i.State → i.Send → i.Input → Prop) {s t send input evidence}
    (sound : EvidenceSoundAt i actual s) (step : i.step s (.reportedHandoff send input evidence) t) :
    actual s send input :=
  sound send input evidence (g.reportSupported step)

/-- failed の時点では、未終結 send がなくても新たな send は発行できない。 -/
theorem failedForbidsIssue (i : Interface) (g : Guarantees i) {s t send batch}
    (failed : i.previous s = .failed) : ¬ i.step s (.issued send batch) t := by
  intro issue
  exact (g.serialIssue issue).2.1 failed

/-- unknown という返却の受理は、対象 send の終結と Harness 状態更新の両方を伴う。 -/
theorem unknownReturn (i : Interface) (g : Guarantees i) {s t send}
    (step : i.step s (.returned send .unknown) t) (active : i.unsettled s send) :
    ¬ i.unsettled t send ∧ i.previous t = .failed :=
  ⟨g.returnedSettles step active, g.unknownUpdatesPrevious step active⟩

/-- cancel の返却だけでは、対象 send を終結させたことにはできない。 -/
theorem cancelReturnKeepsUnsettled (i : Interface) (g : Guarantees i) {s t send}
    (step : i.step s (.cancelReturned send) t) (active : i.unsettled s send) :
    i.unsettled t send := by
  classical
  by_cases present : i.unsettled t send
  · exact present
  · rcases g.settlementHasCause step active present with ⟨result, impossible⟩ | ⟨recorded, impossible⟩
    · cases impossible
    · cases impossible

/-- 発行時の対象と、同じ制御の返却に記録される対象は一致する。 -/
theorem controlReturnKeepsTarget (i : Interface) (g : Guarantees i)
    {s t u v intent control target returnedTarget}
    (issued : i.step s (.controlIssued intent control target) t)
    (returned : i.step u (.controlReturned control returnedTarget) v) :
    target = returnedTarget := by
  have origin := (g.controlIssue issued).2.1
  have result := (g.controlReturn returned).2.1
  rw [origin] at result
  exact result

/-- 未発行分の意図を取り下げても、発行済み制御は返却待ちのまま。 -/
theorem withdrawalKeepsControl (i : Interface) (g : Guarantees i)
    {s t intent control} (step : i.step s (.intentWithdrawn intent) t)
    (active : i.controlInFlight s control) : i.controlInFlight t control := by
  rcases g.controlRetained step active with kept | ⟨target, impossible, _⟩
  · exact kept
  · cases impossible

/-- 遅い制御返却それ自体は、どの send にとっても終結根拠にならない。 -/
theorem controlReturnKeepsUnsettled (i : Interface) (g : Guarantees i) {s t control target send}
    (step : i.step s (.controlReturned control target) t) (active : i.unsettled s send) :
    i.unsettled t send := by
  classical
  by_cases present : i.unsettled t send
  · exact present
  · rcases g.settlementHasCause step active present with ⟨result, impossible⟩ | ⟨recorded, impossible⟩
    · cases impossible
    · cases impossible

/-- 対象ターンの resume 判明は終結根拠になるが、前回状態はそのまま。 -/
theorem resumeResolution (i : Interface) (g : Guarantees i) {s t send recorded}
    (step : i.step s (.resumed send recorded) t) (active : i.unsettled s send) :
    ¬ i.unsettled t send ∧ i.previous t = i.previous s :=
  ⟨g.resumeSettles step active, g.resumeKeepsPrevious step⟩

end OperatorAgent.Harness
