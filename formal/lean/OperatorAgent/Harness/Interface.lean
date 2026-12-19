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

inductive Previous where
  | succeeded | failed | unknown
  deriving DecidableEq, Repr

inductive SendResult where
  | succeeded | failed | unknown | cancelled
  deriving DecidableEq, Repr

inductive Recorded where
  | present | absent
  deriving DecidableEq, Repr

/-- 対応済みの返却と、対象未判明・重複などの外部観測は別である。 -/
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
  visibleIntent : Situation → Intent → Prop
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

def Reachable (i : Interface) (s : i.State) : Prop :=
  ∃ start events, i.initial start ∧ Run i start events s

/-- 履歴に依存する性質に限った復元時の条件。観測全体の一致や証拠の供給は示さない。 -/
def ConsistentRestore (i : Interface) (s : i.State) : Prop :=
  ∃ prior, Reachable i prior ∧ i.history s = i.history prior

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

theorem reportActual (i : Interface) (g : Guarantees i)
    (actual : i.State → i.Send → i.Input → Prop) {s t send input evidence}
    (sound : EvidenceSoundAt i actual s) (step : i.step s (.reportedHandoff send input evidence) t) :
    actual s send input := sound send input evidence (g.reportSupported step)

theorem failedForbidsIssue (i : Interface) (g : Guarantees i) {s t send batch}
    (failed : i.previous s = .failed) : ¬ i.step s (.issued send batch) t := by
  intro issue
  exact (g.serialIssue issue).2 failed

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

theorem resumeSettles (i : Interface) (g : Guarantees i) {s t send recorded}
    (step : i.step s (.resumed send recorded) t) : ¬ i.unsettled t send := by
  intro active
  apply active.2.2 recorded
  rw [g.historyStep step]
  simp

/-- 一会話の未終結 send は高々一つ。 -/
def Serial (i : Interface) (s : i.State) : Prop :=
  ∀ a b, i.unsettled s a → i.unsettled s b → a = b

theorem initialSerial (i : Interface) (g : Guarantees i) {s} (initial : i.initial s) : Serial i s := by
  intro a b active _
  obtain ⟨batch, issued⟩ := active.1
  unfold Interface.issued at issued
  rw [g.initialEmpty s initial] at issued
  cases issued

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

end OperatorAgent.Harness
