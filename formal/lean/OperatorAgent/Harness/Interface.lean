import OperatorAgent.Harness.Vocabulary

/-! # 共通 Harness：一会話の受付と送信（草案）

#1312 の受付合意・構造案と、R1/R2 の整理方針（issuecomment-7864890150）に基づく。
Agent は tool loop を持ち、tool 効果と外部試行の相関は役割別接続に残す。内部判断部や
他の具体モデルからこの外形を定義しない。

`Input`・`Send`・`Control` はそれぞれ一回の受付・send 発行・制御発行を表す論理的な
occurrence である。同じ内容の入力も別々に受け付けられる。具体 ID の発番主体、再利用、
寿命やこの論理値への対応は未接続であり、具体参照の一意性は仮定しない。

履歴は一会話の出来事の論理的な対応を表し、実装の journal・内部台帳・永続化・無期限の
公開を要求しない。発行・引渡し根拠・未終結・制御返却は履歴上の事実から射影する。
未引渡し・前回状態・状況と意図の保持は別の観測である。空の正当な新規開始点からの
性質を示す。空から始められない既存ケースを禁止せず、整合する過去を持つ復元について
履歴から導ける性質のみ条件付きで述べる。復元証拠の供給や実物適合は未接続である。

受付は引渡し・処理完了・永続化ではない。引渡しの観測は、先に受付された単位を含む
発行済み batch と対応する。観測と実際の外部事実の忠実性は別問題で、仮定の採否も未決。
対象 send の返却または対象ターンの終結と記録有無を伴う resume 判明だけが終結根拠。
unknown 返却で send は終結し Harness 自身の前回状態は failed になる。返却欠落や cancel
返却は別で、resume 判明だけでは前回状態を変えない。

対象意図の意味・評価時点と発行対象の適合、具体参照と occurrence の相関、属性・先行
記録等の投入条件、failed の回復、通常入力／Esc／押し出し、通知と人の始め直しは未完成
（R3〜R5）。未記述の更新を許可する完成済み遷移表ではない。送信側の意図を空集合に
読み替えるだけで機能を満たしたとはしない。実 runtime・保存・進行・期限は示さない。
-/
namespace OperatorAgent.Harness

/-- 対応済みの返却と、対象未判明・重複などの外部観測は別である。 -/
inductive Event (Input Send Batch Evidence Intent Control : Type) where
  | accepted (input : Input)
  | issued (send : Send) (batch : Batch)
  | observedHandoff (send : Send) (input : Input) (evidence : Evidence)
  | reportedHandoff (send : Send) (input : Input) (evidence : Evidence)
  | returned (send : Send) (result : SendResult)
  | resumed (send : Send) (recorded : Recorded)
  | resumeFailed (send : Send)
  | humanRestartChosen
  | cancelReturned (send : Send)
  | intentAccepted (intent : Intent)
  | intentWithdrawn (intent : Intent)
  | intentFinished (intent : Intent)
  | controlIssued (control : Control)
  | controlReturned (control : Control) (target : Send)
  | other

/-- 一会話の外形。history は論理的な過去であり、公開可能な記録とは限らない。 -/
structure Interface where
  State : Type
  Message : Type
  Input : Type
  content : Input → Message
  Send : Type
  Batch : Type
  Evidence : Type
  member : Batch → Input → Prop
  pending : State → Input → Prop
  previous : State → Previous
  Situation : Type
  TargetIntent : Type
  Intent : Type
  intentValue : Intent → TargetIntent
  intentPending : State → Intent → Prop
  situation : State → Situation
  /-- 時点付き状況で公開する、処理中の対象。未終結と同一とは限らない。 -/
  processing : State → Send → Prop
  visibleProcessing : Situation → Send → Prop
  visiblePending : Situation → Input → Prop
  visibleIntent : Situation → Intent → Prop
  /-- resume 失敗後、この会話の新規ターンを止めている。 -/
  resumeStopped : State → Prop
  /-- 失敗した Agent を呼び出す操作とは別に人へ通知する入口。配送は保証しない。 -/
  HumanNoticeRoute : Type
  humanNoticeRoute : HumanNoticeRoute
  noticeOffered : State → HumanNoticeRoute → Prop
  Control : Type
  /-- 制御 occurrence 自体の元意図・対象。評価時点や具体参照の寿命は定めない。 -/
  controlOrigin : Control → Intent × Send
  history : State → List (Event Input Send Batch Evidence Intent Control)
  initial : State → Prop
  step : State → Event Input Send Batch Evidence Intent Control → State → Prop
  /-- 外部条件の置き場。内容の採否と不成立時の全挙動は未決。 -/
  assumptions : Prop

namespace Interface

/-- 論理履歴上の発行事実。現在公開・検索できることを意味しない。 -/
def issued (i : Interface) (s : i.State) (send : i.Send) (batch : i.Batch) : Prop :=
  .issued send batch ∈ i.history s

/-- 論理履歴上の引渡し根拠の観測。物理的な真正性は別条件。 -/
def handoffEvidence (i : Interface) (s : i.State) (send : i.Send)
    (input : i.Input) (evidence : i.Evidence) : Prop :=
  .observedHandoff send input evidence ∈ i.history s

/-- 発行済みで、対象自身の返却も resume 判明もない send。 -/
def unsettled (i : Interface) (s : i.State) (send : i.Send) : Prop :=
  (∃ batch, i.issued s send batch) ∧
    (∀ result, .returned send result ∉ i.history s) ∧
    (∀ recorded, .resumed send recorded ∉ i.history s)

/-- 発行後にその制御の返却をまだ観測していない。 -/
def controlInFlight (i : Interface) (s : i.State) (control : i.Control) : Prop :=
  .controlIssued control ∈ i.history s ∧
    (∀ target, .controlReturned control target ∉ i.history s)

/-- 過去の返却観測。現在も公開／検索できるという意味ではない。 -/
def controlReturnObserved (i : Interface) (s : i.State) (control : i.Control) : Prop :=
  ∃ target, .controlReturned control target ∈ i.history s

end Interface

/-- 独立した観測に対する条件と、出来事が成立する条件。 -/
structure Guarantees (i : Interface) : Prop where
  initialEmpty : ∀ s, i.initial s → i.history s = []
  historyStep : ∀ {s t event}, i.step s event t → i.history t = i.history s ++ [event]
  /-- 根拠を表さない other だけでは failed を解除しない。回復条件は未決。 -/
  otherKeepsFailed : ∀ {s t}, i.step s .other t → i.previous s = .failed → i.previous t = .failed
  /-- その時点の状況は処理中と未引渡しの観測を伝える。 -/
  processingVisible : ∀ s send, i.visibleProcessing (i.situation s) send ↔ i.processing s send
  pendingVisible : ∀ s input, i.visiblePending (i.situation s) input ↔ i.pending s input
  /-- 通知の入口と停止を示す。通知の到達、復旧、人の選択を仮定しない。 -/
  resumeFailureStops : ∀ {s t send}, i.step s (.resumeFailed send) t →
    i.resumeStopped t ∧ i.noticeOffered t i.humanNoticeRoute
  stoppedForbidsIssue : ∀ {s t send batch}, i.step s (.issued send batch) t → ¬ i.resumeStopped s
  stoppedRetained : ∀ {s t event}, i.step s event t → i.resumeStopped s →
    i.resumeStopped t ∨ event = .humanRestartChosen
  inputFresh : ∀ {s t input}, i.step s (.accepted input) t → .accepted input ∉ i.history s
  sendFresh : ∀ {s t send batch}, i.step s (.issued send batch) t →
    ∀ previousBatch, .issued send previousBatch ∉ i.history s
  controlFresh : ∀ {s t control}, i.step s (.controlIssued control) t →
    .controlIssued control ∉ i.history s
  acceptedPending : ∀ {s t input}, i.step s (.accepted input) t →
    ¬ i.pending s input ∧ i.pending t input
  pendingHasAcceptance : ∀ s input, i.pending s input → .accepted input ∈ i.history s
  pendingStarts : ∀ {s t event input}, i.step s event t → ¬ i.pending s input → i.pending t input →
    event = .accepted input
  pendingUntilEvidence : ∀ {s t event input}, i.step s event t → i.pending s input →
    i.pending t input ∨ ∃ send evidence, event = .observedHandoff send input evidence
  /-- 未終結や failed は発行の禁止条件。その他の必要条件は未完成。 -/
  serialIssue : ∀ {s t send batch}, i.step s (.issued send batch) t →
    (∀ previousSend, ¬ i.unsettled s previousSend) ∧ i.previous s ≠ .failed
  issueIncludesAccepted : ∀ {s t send batch}, i.step s (.issued send batch) t →
    ∀ input, i.member batch input → .accepted input ∈ i.history s
  observedMatchesIssue : ∀ {s t send input evidence},
    i.step s (.observedHandoff send input evidence) t →
    ∃ batch, i.issued s send batch ∧ i.member batch input
  reportSupported : ∀ {s t send input evidence},
    i.step s (.reportedHandoff send input evidence) t → i.handoffEvidence s send input evidence
  returnedWasUnsettled : ∀ {s t send result}, i.step s (.returned send result) t → i.unsettled s send
  resumedWasUnsettled : ∀ {s t send recorded}, i.step s (.resumed send recorded) t → i.unsettled s send
  unknownUpdatesPrevious : ∀ {s t send}, i.step s (.returned send .unknown) t →
    i.unsettled s send → i.previous t = .failed
  resumeKeepsPrevious : ∀ {s t send recorded}, i.step s (.resumed send recorded) t →
    i.previous t = i.previous s
  intentAccepted : ∀ {s t intent}, i.step s (.intentAccepted intent) t → i.intentPending t intent
  intentRetained : ∀ {s t event intent}, i.step s event t → i.intentPending s intent →
    i.intentPending t intent ∨ event = .intentWithdrawn intent ∨ event = .intentFinished intent
  intentWithdrawn : ∀ {s t intent}, i.step s (.intentWithdrawn intent) t →
    i.intentPending s intent ∧ ¬ i.intentPending t intent
  intentVisible : ∀ s intent, i.intentPending s intent → i.visibleIntent (i.situation s) intent
  /-- 発行時は元意図を保持する。対象が意図の意味に適合するかは未接続。 -/
  controlIssue : ∀ {s t control}, i.step s (.controlIssued control) t →
    i.intentPending s (i.controlOrigin control).1
  /-- 返却は発行済みの同じ occurrence と元対象を伴う。 -/
  controlReturn : ∀ {s t control target}, i.step s (.controlReturned control target) t →
    i.controlInFlight s control ∧ (i.controlOrigin control).2 = target

/-- 同じ観測状態をつなぐ有限の論理履歴。 -/
inductive Run (i : Interface) : i.State → List (Event i.Input i.Send i.Batch i.Evidence i.Intent i.Control) →
    i.State → Prop where
  | nil (s : i.State) : Run i s [] s
  | snoc {s u t events event} : Run i s events u → i.step u event t →
      Run i s (events ++ [event]) t

/-- 正当な新規開始から有限遷移で到達できる状態。 -/
def Reachable (i : Interface) (s : i.State) : Prop :=
  ∃ start events, i.initial start ∧ Run i start events s

/-- 履歴に依存する性質に限った復元時の条件。観測全体の一致や証拠の供給は示さない。 -/
def ConsistentRestore (i : Interface) (s : i.State) : Prop :=
  ∃ prior, Reachable i prior ∧ i.history s = i.history prior

/-- 未決の外部条件が成立するときに部分保証を満たす。 -/
def Satisfies (i : Interface) : Prop := i.assumptions → Guarantees i

/-- 到達履歴では既存の出来事は残る。実保存の保証ではない。 -/
theorem runHistory (i : Interface) (g : Guarantees i) {s t events} (run : Run i s events t) :
    i.history t = i.history s ++ events := by
  induction run with
  | nil => simp
  | snoc run step ih => rw [g.historyStep step, ih, List.append_assoc]

/-- 新規開始の履歴にある出来事には、その出来事を生んだ遷移がある。 -/
theorem eventOrigin (i : Interface) (g : Guarantees i) {start t events event}
    (initial : i.initial start) (run : Run i start events t) (present : event ∈ i.history t) :
    ∃ u v before after, Run i start before u ∧ i.step u event v ∧ Run i v after t := by
  induction run with
  | nil =>
      rw [g.initialEmpty start initial] at present
      cases present
  | snoc run step ih =>
      rw [g.historyStep step] at present
      simp only [List.mem_append, List.mem_singleton] at present
      rcases present with old | new
      · obtain ⟨u, v, before, after, first, occurrence, rest⟩ := ih old
        exact ⟨u, v, before, after ++ [_], first, occurrence, .snoc rest step⟩
      · subst event
        exact ⟨_, _, _, [], run, step, .nil _⟩

/-- 引渡し根拠は先行発行から生じ、その batch の対象は発行前に受付されている。 -/
theorem evidenceHasEarlierIssue (i : Interface) (g : Guarantees i) {start t events send input evidence}
    (initial : i.initial start) (run : Run i start events t)
    (observed : i.handoffEvidence t send input evidence) :
    ∃ u v w x before middle after batch,
      Run i start before u ∧ i.step u (.issued send batch) v ∧
      Run i v middle w ∧ i.step w (.observedHandoff send input evidence) x ∧
      Run i x after t ∧ .accepted input ∈ i.history u ∧ i.member batch input := by
  obtain ⟨w, x, pre, after, toObserve, observe, rest⟩ :=
    eventOrigin i g initial run observed
  obtain ⟨batch, issued, member⟩ := g.observedMatchesIssue observe
  obtain ⟨u, v, before, middle, toIssue, issue, between⟩ :=
    eventOrigin i g initial toObserve issued
  exact ⟨u, v, w, x, before, middle, after, batch, toIssue, issue, between, observe,
    rest, g.issueIncludesAccepted issue input member, member⟩

/-- 引渡し報告は同じ send・受付・根拠の先行観測に由来する。 -/
theorem reportHasEarlierObservation (i : Interface) (g : Guarantees i)
    {start t events send input evidence} (initial : i.initial start) (run : Run i start events t)
    (reported : .reportedHandoff send input evidence ∈ i.history t) :
    ∃ u v w x before middle after,
      Run i start before u ∧ i.step u (.observedHandoff send input evidence) v ∧
      Run i v middle w ∧ i.step w (.reportedHandoff send input evidence) x ∧ Run i x after t := by
  obtain ⟨w, x, pre, after, toReport, report, rest⟩ := eventOrigin i g initial run reported
  obtain ⟨u, v, before, middle, toObserve, observe, between⟩ :=
    eventOrigin i g initial toReport (g.reportSupported report)
  exact ⟨u, v, w, x, before, middle, after, toObserve, observe, between, report, rest⟩

/-- 対応済み send 返却には、同じ occurrence の先行発行がある。 -/
theorem sendReturnHasEarlierIssue (i : Interface) (g : Guarantees i)
    {start t events send result} (initial : i.initial start) (run : Run i start events t)
    (returned : .returned send result ∈ i.history t) :
    ∃ u v w x before middle after batch,
      Run i start before u ∧ i.step u (.issued send batch) v ∧
      Run i v middle w ∧ i.step w (.returned send result) x ∧ Run i x after t := by
  obtain ⟨w, x, pre, after, toReturn, ret, rest⟩ := eventOrigin i g initial run returned
  obtain ⟨batch, issued⟩ := (g.returnedWasUnsettled ret).1
  obtain ⟨u, v, before, middle, toIssue, issue, between⟩ :=
    eventOrigin i g initial toReturn issued
  exact ⟨u, v, w, x, before, middle, after, batch, toIssue, issue, between, ret, rest⟩

/-- 対応済み制御返却には同一 occurrence の先行発行があり、対象はその元対象。 -/
theorem controlReturnHasEarlierIssue (i : Interface) (g : Guarantees i)
    {start t events control target} (initial : i.initial start) (run : Run i start events t)
    (returned : .controlReturned control target ∈ i.history t) :
    (i.controlOrigin control).2 = target ∧
    ∃ u v w x before middle after,
      Run i start before u ∧ i.step u (.controlIssued control) v ∧
      Run i v middle w ∧ i.step w (.controlReturned control target) x ∧ Run i x after t := by
  obtain ⟨w, x, pre, after, toReturn, ret, rest⟩ := eventOrigin i g initial run returned
  obtain ⟨u, v, before, middle, toIssue, issue, between⟩ :=
    eventOrigin i g initial toReturn (g.controlReturn ret).1.1
  exact ⟨(g.controlReturn ret).2, u, v, w, x, before, middle, after,
    toIssue, issue, between, ret, rest⟩

/-- 同じ論理 occurrence を二度受付できない。 -/
theorem noRepeatedInput (i : Interface) (g : Guarantees i) {s t u v input events}
    (first : i.step s (.accepted input) t) (between : Run i t events u)
    (again : i.step u (.accepted input) v) : False := by
  have present : .accepted input ∈ i.history u := by
    rw [runHistory i g between, g.historyStep first]
    simp
  exact g.inputFresh again present

/-- 同じ論理 send occurrence を終結後も再発行できない。 -/
theorem noRepeatedSend (i : Interface) (g : Guarantees i) {s t u v send batch otherBatch events}
    (first : i.step s (.issued send batch) t) (between : Run i t events u)
    (again : i.step u (.issued send otherBatch) v) : False := by
  have present : .issued send batch ∈ i.history u := by
    rw [runHistory i g between, g.historyStep first]
    simp
  exact g.sendFresh again batch present

/-- 同じ論理制御 occurrence を返却後も再発行できない。 -/
theorem noRepeatedControl (i : Interface) (g : Guarantees i) {s t u v control events}
    (first : i.step s (.controlIssued control) t) (between : Run i t events u)
    (again : i.step u (.controlIssued control) v) : False := by
  have present : .controlIssued control ∈ i.history u := by
    rw [runHistory i g between, g.historyStep first]
    simp
  exact g.controlFresh again present

/-- 外部観測の忠実性は別の候補条件であり、ここでは採用しない。 -/
def EvidenceSoundAt (i : Interface) (actual : i.State → i.Send → i.Input → Prop)
    (s : i.State) : Prop :=
  ∀ send input evidence, i.handoffEvidence s send input evidence → actual s send input

/-- 外部観測が忠実だと仮定したときだけ、報告から実際の引渡しを言える。 -/
theorem reportActual (i : Interface) (g : Guarantees i)
    (actual : i.State → i.Send → i.Input → Prop) {s t send input evidence}
    (sound : EvidenceSoundAt i actual s) (step : i.step s (.reportedHandoff send input evidence) t) :
    actual s send input := sound send input evidence (g.reportSupported step)

/-- failed の時点では新しい send を発行しない。 -/
theorem failedForbidsIssue (i : Interface) (g : Guarantees i) {s t send batch}
    (failed : i.previous s = .failed) : ¬ i.step s (.issued send batch) t := by
  intro issue
  exact (g.serialIssue issue).2 failed

/-- failed の後に other を一度受けても、次の send を発行できない。 -/
theorem otherAfterFailedForbidsIssue (i : Interface) (g : Guarantees i)
    {s t u send batch} (failed : i.previous s = .failed) (other : i.step s .other t) :
    ¬ i.step t (.issued send batch) u :=
  failedForbidsIssue i g (g.otherKeepsFailed other failed)

/-- resume 失敗の時点で停止し、失敗 Agent とは別の通知入口が示される。 -/
theorem resumeFailureBoundary (i : Interface) (g : Guarantees i)
    {s t u send next batch} (failed : i.step s (.resumeFailed send) t) :
    i.resumeStopped t ∧ i.noticeOffered t i.humanNoticeRoute ∧
      ¬ i.step t (.issued next batch) u := by
  obtain ⟨stopped, notice⟩ := g.resumeFailureStops failed
  exact ⟨stopped, notice, fun issue => g.stoppedForbidsIssue issue stopped⟩

/-- 人が始め直しを選ぶ出来事のない有限経路では、停止が保たれる。 -/
theorem stoppedUntilHumanChoice (i : Interface) (g : Guarantees i) {s t events}
    (run : Run i s events t) (stopped : i.resumeStopped s)
    (noChoice : .humanRestartChosen ∉ events) : i.resumeStopped t := by
  induction run with
  | nil => exact stopped
  | snoc run step ih =>
      have prior := ih (by
        intro member
        apply noChoice
        exact List.mem_append_left _ member)
      rcases g.stoppedRetained step prior with still | choice
      · exact still
      · apply False.elim
        apply noChoice
        rw [choice]
        simp

/-- 意図の解釈と評価時点を受け取った場合の対象適合。時点や解釈は採用しない。 -/
def ControlMatchesAt (i : Interface)
    (meaning : i.TargetIntent → i.Situation → i.Send → Prop)
    (situation : i.Situation) (control : i.Control) : Prop :=
  meaning (i.intentValue (i.controlOrigin control).1) situation (i.controlOrigin control).2

/-- 意図適合まで含む独立上部の保証。旧保証は強化前の材料として包含する。
meaning/evaluation は充足判定前に固定し、適合する状況の事後存在量化をしない。
評価状況は元意図と解釈規則に従って対応づけ、発行対象の正当化のため選び直さない。
固定関数であることだけでこの忠実対応を証明したとはしない。 -/
structure IntentGuarantees (i : Interface)
    (meaning : i.TargetIntent → i.Situation → i.Send → Prop)
    (evaluation : i.State → i.Intent → i.Situation) : Prop where
  legacy : Guarantees i
  /-- 実際の発行が、その元意図に対応する評価状況で対象適合を満たす。 -/
  controlMatches : ∀ {s t control}, i.step s (.controlIssued control) t →
    ControlMatchesAt i meaning (evaluation s (i.controlOrigin control).1) control

/-- 意図適合を含む上部の充足入口。旧 Satisfies からの逆向きや Queue の充足は与えない。
meaning/evaluation の忠実対応・非空の機能例は、任意述語の名付けだけで代替しない。 -/
def IntentSatisfies (i : Interface)
    (meaning : i.TargetIntent → i.Situation → i.Send → Prop)
    (evaluation : i.State → i.Intent → i.Situation) : Prop :=
  i.assumptions → IntentGuarantees i meaning evaluation

/-- 強化版の充足から旧部分保証へは包含する。旧充足だけから意図適合は導かない。 -/
theorem intentSatisfies_legacy {i meaning evaluation}
    (satisfied : IntentSatisfies i meaning evaluation) : Satisfies i :=
  fun assumptions => (satisfied assumptions).legacy

/-- 新たな未終結 send は同じ occurrence の発行によってのみ生じる。 -/
theorem unsettledStarts (i : Interface) (g : Guarantees i) {s t event send}
    (step : i.step s event t) (absent : ¬ i.unsettled s send) (active : i.unsettled t send) :
    ∃ batch, event = .issued send batch := by
  classical
  rcases active with ⟨⟨batch, issued⟩, noReturn, noResume⟩
  unfold Interface.issued at issued
  rw [g.historyStep step] at issued
  simp only [List.mem_append, List.mem_singleton] at issued
  rcases issued with oldIssue | newIssue
  · have old : i.unsettled s send := by
      refine ⟨⟨batch, oldIssue⟩, ?_, ?_⟩
      · intro result member
        apply noReturn result
        rw [g.historyStep step]
        exact List.mem_append_left _ member
      · intro recorded member
        apply noResume recorded
        rw [g.historyStep step]
        exact List.mem_append_left _ member
    exact False.elim (absent old)
  · exact ⟨batch, newIssue.symm⟩

/-- 未終結が消えるのは、その対象の返却か resume 判明の受理だけ。 -/
theorem settlementHasCause (i : Interface) (g : Guarantees i) {s t event send}
    (step : i.step s event t) (active : i.unsettled s send) (settled : ¬ i.unsettled t send) :
    (∃ result, event = .returned send result) ∨ ∃ recorded, event = .resumed send recorded := by
  classical
  by_cases returned : ∃ result, event = .returned send result
  · exact Or.inl returned
  by_cases resumed : ∃ recorded, event = .resumed send recorded
  · exact Or.inr resumed
  exfalso
  apply settled
  rcases active with ⟨⟨batch, issued⟩, noReturn, noResume⟩
  refine ⟨⟨batch, ?_⟩, ?_, ?_⟩
  · unfold Interface.issued at *
    rw [g.historyStep step]
    exact List.mem_append_left _ issued
  · intro result member
    rw [g.historyStep step] at member
    simp only [List.mem_append, List.mem_singleton] at member
    rcases member with old | new
    · exact noReturn result old
    · exact returned ⟨result, new.symm⟩
  · intro recorded member
    rw [g.historyStep step] at member
    simp only [List.mem_append, List.mem_singleton] at member
    rcases member with old | new
    · exact noResume recorded old
    · exact resumed ⟨recorded, new.symm⟩

/-- 対応済みの返却・resume 判明により、対象 occurrence は終結する。 -/
theorem returnedSettles (i : Interface) (g : Guarantees i) {s t send result}
    (step : i.step s (.returned send result) t) : ¬ i.unsettled t send := by
  intro active
  apply active.2.1 result
  rw [g.historyStep step]
  simp

/-- 対象ターンの終結と記録有無を伴う resume 判明は対象 send を終結させる。 -/
theorem resumeSettles (i : Interface) (g : Guarantees i) {s t send recorded}
    (step : i.step s (.resumed send recorded) t) : ¬ i.unsettled t send := by
  intro active
  apply active.2.2 recorded
  rw [g.historyStep step]
  simp

/-- 一会話の未終結 send は高々一つ。 -/
def Serial (i : Interface) (s : i.State) : Prop :=
  ∀ a b, i.unsettled s a → i.unsettled s b → a = b

/-- 空の開始履歴では未終結の send が重複しない。 -/
theorem initialSerial (i : Interface) (g : Guarantees i) {s} (initial : i.initial s) : Serial i s := by
  intro a b active _
  obtain ⟨batch, issued⟩ := active.1
  unfold Interface.issued at issued
  rw [g.initialEmpty s initial] at issued
  cases issued

/-- 一遷移で send の非重複が保たれる。 -/
theorem serialStep (i : Interface) (g : Guarantees i) {s t event}
    (step : i.step s event t) (serial : Serial i s) : Serial i t := by
  classical
  intro a b activeA activeB
  by_cases oldA : i.unsettled s a
  · by_cases oldB : i.unsettled s b
    · exact serial a b oldA oldB
    · obtain ⟨batch, eventEq⟩ := unsettledStarts i g step oldB activeB
      subst event
      exact False.elim ((g.serialIssue step).1 a oldA)
  · by_cases oldB : i.unsettled s b
    · obtain ⟨batch, eventEq⟩ := unsettledStarts i g step oldA activeA
      subst event
      exact False.elim ((g.serialIssue step).1 b oldB)
    · obtain ⟨batchA, eqA⟩ := unsettledStarts i g step oldA activeA
      obtain ⟨batchB, eqB⟩ := unsettledStarts i g step oldB activeB
      have equal := eqA.symm.trans eqB
      cases equal
      rfl

/-- 新規開始から有限の経路を通じて send の非重複が保たれる。 -/
theorem serialAcrossRun (i : Interface) (g : Guarantees i) {s t events}
    (initial : i.initial s) (run : Run i s events t) : Serial i t := by
  induction run with
  | nil => exact initialSerial i g initial
  | snoc run step ih => exact serialStep i g step ih

/-- 履歴が正当な過去に一致する復元状態について、非重複だけを引き継ぐ。 -/
theorem serialAfterRestore (i : Interface) (g : Guarantees i) {s}
    (restored : ConsistentRestore i s) : Serial i s := by
  obtain ⟨prior, ⟨start, events, initial, run⟩, same⟩ := restored
  have priorSerial := serialAcrossRun i g initial run
  intro a b activeA activeB
  apply priorSerial a b
  · simpa [Interface.unsettled, Interface.issued, same] using activeA
  · simpa [Interface.unsettled, Interface.issued, same] using activeB

/-- 発行や根拠の観測をしていない `other` は、その論理事実を作らない。 -/
theorem otherNoFabrication (i : Interface) (g : Guarantees i) {s t}
    (step : i.step s .other t) :
    (∀ send batch, i.issued t send batch ↔ i.issued s send batch) ∧
    (∀ send input evidence, i.handoffEvidence t send input evidence ↔
      i.handoffEvidence s send input evidence) ∧
    (∀ control, i.controlReturnObserved t control ↔ i.controlReturnObserved s control) := by
  simp [Interface.issued, Interface.handoffEvidence, Interface.controlReturnObserved, g.historyStep step]

/-- 制御返却は元対象の観測として履歴に残り、別 send の終結根拠にならない。 -/
theorem controlReturnRecorded (i : Interface) (g : Guarantees i) {s t control target}
    (step : i.step s (.controlReturned control target) t) :
    (i.controlOrigin control).2 = target ∧ i.controlReturnObserved t control := by
  refine ⟨(g.controlReturn step).2, ⟨target, ?_⟩⟩
  rw [g.historyStep step]
  simp

/-- 制御の返却は send 自体の終結ではない。 -/
theorem controlReturnKeepsUnsettled (i : Interface) (g : Guarantees i) {s t control target send}
    (step : i.step s (.controlReturned control target) t) (active : i.unsettled s send) :
    i.unsettled t send := by
  classical
  by_cases present : i.unsettled t send
  · exact present
  · rcases settlementHasCause i g step active present with ⟨result, impossible⟩ | ⟨recorded, impossible⟩
    · cases impossible
    · cases impossible

/-- 意図の取り下げは既発行制御の返却待ちを消さない。 -/
theorem withdrawalKeepsControl (i : Interface) (g : Guarantees i) {s t intent control}
    (step : i.step s (.intentWithdrawn intent) t) (active : i.controlInFlight s control) :
    i.controlInFlight t control := by
  rcases active with ⟨issued, noReturn⟩
  refine ⟨?_, ?_⟩
  · rw [g.historyStep step]
    exact List.mem_append_left _ issued
  · intro target member
    rw [g.historyStep step] at member
    simp only [List.mem_append, List.mem_singleton] at member
    rcases member with old | impossible
    · exact noReturn target old
    · cases impossible

namespace Queue

/-- 新機械と独立した境界の観測。全内部記録や実装台帳の公開を要求しない。 -/
structure View where
  previous : Previous
  unsettled : Ref → Prop
  ending : Ref → Option Ending
  stopped : Prop
  held : Request → Prop
  included : Ref → Request → Prop
  handoffKnown : Ref → Prop
  controlOrigin : Ref → Option (Ref × Ref × ControlKind)
  operationOrigins : Ref → Option (List Ref)
  planned : Ref → Prop
  firstPriority : Ref → Prop

/-- 相関済み論理入力に対する局所安全性。send 出力後の未終結と消去原因も制約する。
同じ作用列の send 出現回数は高々一件とし、同値な作用の重複も数える。
生通知の個数・真正性・供給は仮定しない。新 Active の生成原因限定、
全記録の frame、全経路の詳細化はこの条件に含めない。 -/
def BoundaryStep (before : View) (input : Input) (effects : List Effect) (after : View) : Prop :=
  (∀ call batch, Effect.send call batch ∈ effects →
    before.previous ≠ .failed ∧ ¬ before.stopped ∧ ∀ old, ¬ before.unsettled old) ∧
  (∀ call, input = .returned call .unknown →
    before.unsettled call ∧ ¬ after.unsettled call ∧
    after.ending call = some (.returned .unknown) ∧ after.previous = .failed) ∧
  (∀ call recorded, input = .resumed call recorded →
    before.unsettled call ∧ ¬ after.unsettled call ∧
    after.ending call = some (.resumed recorded) ∧ after.previous = before.previous) ∧
  (input = .resumeFailed → after.stopped ∧ Effect.notifyHuman ∈ effects) ∧
  (∀ call batch, Effect.send call batch ∈ effects → after.unsettled call) ∧
  (∀ call, before.unsettled call → ¬ after.unsettled call →
    (∃ result, input = .returned call result ∧ after.ending call = some (.returned result)) ∨
    ∃ recorded, input = .resumed call recorded ∧ after.ending call = some (.resumed recorded)) ∧
  effects.countP (fun effect => match effect with | .send _ _ => true | _ => false) ≤ 1

/-- 制御返却では旧未終結を解けない。消去原因限定から導き、全 View の等値は主張しない。 -/
theorem boundary_control_keeps_unsettled {before after : View} {attempt effects call}
    (boundary : BoundaryStep before (.controlReturned attempt) effects after)
    (active : before.unsettled call) : after.unsettled call := by
  classical
  by_cases present : after.unsettled call
  · exact present
  · rcases boundary.2.2.2.2.2.1 call active present with
      ⟨result, impossible, _⟩ | ⟨recorded, impossible, _⟩
    · cases impossible
    · cases impossible

/-- 受付・包含・根拠に基づく報告と制御の境界保証。内部の状態/経路を複製しない。
生成元の時間順は具体充足側の共通経路で証明する。観測の真正性は別の接続条件。 -/
structure ProvenanceGuarantees (before after : View) (input : Input) (effects : List Effect) : Prop where
  accepted : ∀ request, input = .accept request → after.held request
  retained : ∀ request, before.held request → after.held request ∨
    ∃ ref, after.included ref request ∧ after.handoffKnown ref
  sendIncludesHeld : ∀ ref batch, Effect.send ref batch ∈ effects →
    ∀ request ∈ batch, before.held request ∧ after.included ref request
  reportSupported : ∀ ref requestRef, Effect.report ref requestRef ∈ effects →
    ∃ request, request.ref = requestRef ∧ before.held request ∧
      before.included ref request ∧ before.handoffKnown ref
  controlSupported : ∀ ref requestRef target kind, Effect.control ref requestRef target kind ∈ effects →
    ∃ request, before.held request ∧ request.ref = requestRef ∧ request.body = .control target kind ∧
      before.controlOrigin ref = none ∧ after.controlOrigin ref = some (requestRef, target, kind)
  controlRetained : ∀ ref origin, before.controlOrigin ref = some origin →
    after.controlOrigin ref = some origin
  controlReturnSupported : ∀ ref, input = .controlReturned ref → before.controlOrigin ref ≠ none ∧
    after.controlOrigin ref = before.controlOrigin ref

/-- Batch 包含とは別の、判断に選んだ代表操作の必要条件。全原因は列挙しない。 -/
def OperationPermits (before : View) (r : Request) (batch : Batch) : Prop :=
  before.held r ∧ match r.operation with
  | .ordinary => r ∈ batch
  | .push input => ∃ target ending message,
      r.body = .control target .interrupt ∧ before.ending target = some ending ∧
      before.held message ∧ message.ref = input ∧ (∃ value, message.body = .message value) ∧ message ∈ batch
  | _ => False

/-- 成功受付に求める操作印と body/保持入力の整合。内部状態や到達性を使わない。
対象 call の存在/未終結、意図の意味解釈、参照の寿命は受付の新条件にしない。 -/
def ReceptionConsistent (before : View) (r : Request) : Prop :=
  match r.operation with
  | .unclassified => True
  | .ordinary => ∃ value, r.body = .message value
  | .escape => ∃ target, r.body = .control target .cancel
  | .push input => (∃ target, r.body = .control target .interrupt) ∧
      ∃ message, before.held message ∧ message.ref = input ∧ ∃ value, message.body = .message value

/-- 代表操作の判断と作用の接続。外部の実判断/実対象/配送の適合は別。 -/
structure OperationGuarantees (before after : View) (input : Input) (effects : List Effect) : Prop where
  ordinaryAccepted : ∀ r, input = .accept r → r.operation = .ordinary → after.firstPriority r.ref
  chosen : ∀ op ref batch, input = .sendFor op ref batch →
    (∃ r, r.ref = op ∧ OperationPermits before r batch) ∧
    after.operationOrigins ref = some [op] ∧ Effect.send ref batch ∈ effects
  independent : ∀ ref batch, input = .send ref batch → after.operationOrigins ref = some []
  scheduled : ∀ op, input = .planControl op → after.planned op ∧
    ∃ r target kind, before.held r ∧ r.ref = op ∧ r.body = .control target kind ∧ before.unsettled target
  control : ∀ attempt op target kind, Effect.control attempt op target kind ∈ effects →
    before.unsettled target ∧ ¬ after.planned op ∧
    ∃ r, before.held r ∧ r.ref = op ∧ (r.operation = .unclassified ∨ before.planned op)
  withdrawn : ∀ op, input = .withdraw op → before.planned op ∧ ¬ after.planned op ∧
    ∃ r target kind ending, before.held r ∧ r.ref = op ∧ r.body = .control target kind ∧
      before.ending target = some ending
  choice : ∀ r, input = .accept r → r.body = .restartChoice →
    after.previous = before.previous ∧ after.stopped = before.stopped ∧
    after.unsettled = before.unsettled ∧ after.ending = before.ending
  /-- 成功した accept の保証。不正入力の不存在を周囲に仮定するものではない。 -/
  acceptedConsistent : ∀ r, input = .accept r → ReceptionConsistent before r

end Queue
end OperatorAgent.Harness
