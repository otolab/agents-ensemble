import OperatorAgent.Harness.Interface

/-! # 一会話の外形を照らす有限例

同内容二受付の正常経路と unknown・cancel・resume の分岐、別例の遅い制御返却を置く。
有限例は全探索ではなく、実 runtime・実保存・進行・外部観測の真正性を示さない。 -/
namespace OperatorAgent.Harness.Example

attribute [local simp] List.mem_cons List.not_mem_nil List.mem_singleton List.mem_append
  List.cons_append List.nil_append

/-- 同じ内容を持っていても別々の二受付。 -/
inductive Input where
  | first | second
  deriving DecidableEq, Repr

/-- 正常経路と失敗・観測欠落の分岐を表す例の状態。 -/
inductive Phase where
  | start | waiting | waitingTwo | sent | observed | reported | done
  | unknownDone | failedStill | resumed | resumeFailed | cancelled | missing
  deriving DecidableEq, Repr

/-- 正常例で用いる論理イベント。 -/
abbrev E := Event Input Unit Unit Unit Unit Unit

/-- 一件目までの論理履歴。 -/
def firstAccepted : List E := [.accepted .first]
/-- 二件の受付までの論理履歴。 -/
def bothAccepted : List E := firstAccepted ++ [.accepted .second]
/-- 初回送信までの論理履歴。 -/
def sentHistory : List E := bothAccepted ++ [.issued () ()]
/-- 一件の引渡し根拠を観測した論理履歴。 -/
def observedHistory : List E := sentHistory ++ [.observedHandoff () .first ()]
/-- 根拠に基づく報告までの論理履歴。 -/
def reportedHistory : List E := observedHistory ++ [.reportedHandoff () .first ()]

/-- 例の各状態での論理履歴。 -/
def history : Phase → List E
  | .start => []
  | .waiting => firstAccepted
  | .waitingTwo => bothAccepted
  | .sent => sentHistory
  | .observed => observedHistory
  | .reported => reportedHistory
  | .done => reportedHistory ++ [.returned () .succeeded]
  | .unknownDone => sentHistory ++ [.returned () .unknown]
  | .failedStill => sentHistory ++ [.returned () .unknown, .other]
  | .resumed => sentHistory ++ [.resumed () .absent]
  | .resumeFailed => sentHistory ++ [.resumeFailed ()]
  | .cancelled => sentHistory ++ [.cancelReturned ()]
  | .missing => sentHistory ++ [.other]

/-- 正常道と返却欠落・取消・resume の有限分岐。 -/
inductive Step : Phase → E → Phase → Prop where
  | accept : Step .start (.accepted .first) .waiting
  | acceptSecond : Step .waiting (.accepted .second) .waitingTwo
  | issue : Step .waitingTwo (.issued () ()) .sent
  | observe : Step .sent (.observedHandoff () .first ()) .observed
  | report : Step .observed (.reportedHandoff () .first ()) .reported
  | returnSend : Step .reported (.returned () .succeeded) .done
  | cancelReturn : Step .sent (.cancelReturned ()) .cancelled
  | missingReturn : Step .sent .other .missing
  | unknownReturn : Step .sent (.returned () .unknown) .unknownDone
  | failedOther : Step .unknownDone .other .failedStill
  | resume : Step .sent (.resumed () .absent) .resumed
  | resumeFailure : Step .sent (.resumeFailed ()) .resumeFailed

/-- 具体的な観測と履歴は例の選択であり、唯一の内部構造ではない。 -/
abbrev sample : Interface where
  State := Phase
  Message := Unit
  Input := Input
  content := fun _ => ()
  Send := Unit
  Batch := Unit
  Evidence := Unit
  member := fun _ input => input = .first
  pending := fun s input =>
    (s = .waiting ∧ input = .first) ∨
    s = .waitingTwo ∨ s = .sent ∨ s = .unknownDone ∨ s = .failedStill ∨ s = .resumed ∨
    s = .resumeFailed ∨ s = .cancelled ∨ s = .missing ∨
    ((s = .observed ∨ s = .reported ∨ s = .done) ∧ input = .second)
  previous := fun s => if s = .unknownDone ∨ s = .failedStill then .failed else .succeeded
  Situation := Phase
  TargetIntent := Unit
  Intent := Unit
  intentValue := id
  intentPending := fun _ _ => False
  situation := id
  processing := fun s _ => s = .sent ∨ s = .observed ∨ s = .reported
  visibleProcessing := fun s _ => s = .sent ∨ s = .observed ∨ s = .reported
  visiblePending := fun s input =>
    (s = .waiting ∧ input = .first) ∨
    s = .waitingTwo ∨ s = .sent ∨ s = .unknownDone ∨ s = .failedStill ∨ s = .resumed ∨
    s = .resumeFailed ∨ s = .cancelled ∨ s = .missing ∨
    ((s = .observed ∨ s = .reported ∨ s = .done) ∧ input = .second)
  visibleIntent := fun _ _ => False
  resumeStopped := fun s => s = .resumeFailed
  HumanNoticeRoute := Unit
  humanNoticeRoute := ()
  noticeOffered := fun s _ => s = .resumeFailed
  Control := Unit
  controlOrigin := fun _ => ((), ())
  history := history
  initial := fun s => s = .start
  step := Step
  assumptions := True

/-- 偽仮定や全停止ではない有限例が、部分外形を満たす。 -/
theorem exampleGuarantees : Guarantees sample := by
  constructor
  · intro s h; cases s <;> simp_all [sample, history]
  · intro s t event h; cases h <;> simp [sample, history, firstAccepted, bothAccepted,
      sentHistory, observedHistory, reportedHistory] <;> rfl
  · intro s t h failed; cases h <;> simp_all
  · intro s send; rfl
  · intro s input; rfl
  · intro s t send h; cases h <;> simp
  · intro s t send batch h; cases h <;> simp
  · intro s t event h stopped; cases h <;> simp_all
  · intro s t input h; cases h <;> simp [sample, history, firstAccepted]
  · intro s t send batch h previous; cases h <;> simp [sample, history, bothAccepted, firstAccepted]
  · intro s t control h; cases h
  · intro s t input h; cases h <;> simp
  · intro s input pending; cases s <;> cases input <;> simp_all [sample, history, firstAccepted,
      bothAccepted, sentHistory, observedHistory, reportedHistory]
  · intro s t event input h absent pending
    cases input <;> cases h <;> simp_all [sample]
  · intro s t event input h pending
    cases input <;> cases h <;> simp_all [sample]
  · intro s t send batch h
    cases h <;> simp [sample, Interface.unsettled, Interface.issued, history, bothAccepted, firstAccepted]
  · intro s t send batch h input member
    cases h <;> cases input <;> simp_all [sample, history, bothAccepted, firstAccepted]
  · intro s t send input evidence h
    cases h <;> simp [sample, Interface.issued, history, sentHistory, bothAccepted, firstAccepted]
  · intro s t send input evidence h
    cases h <;> simp [sample, Interface.handoffEvidence, history, observedHistory, sentHistory,
      bothAccepted, firstAccepted]
  · intro s t send result h
    cases h <;> simp [sample, Interface.unsettled, Interface.issued, history, sentHistory,
      observedHistory, reportedHistory, bothAccepted, firstAccepted]
  · intro s t send recorded h
    cases h <;> simp [sample, Interface.unsettled, Interface.issued, history, sentHistory,
      bothAccepted, firstAccepted]
  · intro s t send h active; cases h <;> simp
  · intro s t send recorded h; cases h <;> simp
  · intro s t intent h; cases h
  · intro s t event intent h pending; simp at pending
  · intro s t intent h; cases h
  · intro s intent pending; simp at pending
  · intro s t control h; cases h
  · intro s t control target h; cases h

/-- 同内容二件の受付から一件の根拠観測・報告・返却に至る。 -/
theorem normalPath :
    sample.initial .start ∧
    sample.step .start (.accepted .first) .waiting ∧
    sample.step .waiting (.accepted .second) .waitingTwo ∧
    sample.step .waitingTwo (.issued () ()) .sent ∧
    sample.step .sent (.observedHandoff () .first ()) .observed ∧
    sample.step .observed (.reportedHandoff () .first ()) .reported ∧
    sample.step .reported (.returned () .succeeded) .done :=
  ⟨rfl, .accept, .acceptSecond, .issue, .observe, .report, .returnSend⟩

/-- 同内容二件の一方に根拠を得ても他方の入力は残る。 -/
theorem sameContentTwoPending :
    sample.content .first = sample.content .second ∧ Input.first ≠ Input.second ∧
    sample.pending .waitingTwo .first ∧ sample.pending .waitingTwo .second ∧
    sample.step .sent (.observedHandoff () .first ()) .observed ∧
    sample.handoffEvidence .observed () .first () ∧
    ¬ sample.pending .observed .first ∧ sample.pending .observed .second := by
  exact ⟨rfl, by decide, by simp, by simp, .observe,
    by simp [sample, Interface.handoffEvidence, history, observedHistory], by simp, by simp⟩

/-- 返却欠落・cancel・unknown 返却・resume は別々の有限経路。 -/
theorem boundaryPaths :
    sample.step .sent .other .missing ∧ sample.unsettled .missing () ∧
    sample.step .sent (.cancelReturned ()) .cancelled ∧ sample.unsettled .cancelled () ∧
    sample.step .sent (.returned () .unknown) .unknownDone ∧
    ¬ sample.unsettled .unknownDone () ∧ sample.previous .unknownDone = .failed ∧
    sample.step .sent (.resumed () .absent) .resumed ∧
    ¬ sample.unsettled .resumed () ∧ sample.previous .resumed = sample.previous .sent := by
  exact ⟨.missingReturn, by simp [sample, Interface.unsettled, Interface.issued, history,
    sentHistory, bothAccepted, firstAccepted], .cancelReturn,
    by simp [sample, Interface.unsettled, Interface.issued, history, sentHistory, bothAccepted, firstAccepted],
    .unknownReturn, by intro h; exact h.2.1 .unknown (by simp [history]), rfl, .resume,
    by intro h; exact h.2.2 .absent (by simp [history]), rfl⟩

/-- unknown 返却後の other は failed を解除せず、新 send を許さない。 -/
theorem failedOtherPath :
    sample.step .sent (.returned () .unknown) .unknownDone ∧
    sample.step .unknownDone .other .failedStill ∧ sample.previous .failedStill = .failed ∧
    ¬ sample.step .failedStill (.issued () ()) .sent := by
  exact ⟨.unknownReturn, .failedOther, rfl,
    otherAfterFailedForbidsIssue sample exampleGuarantees rfl .failedOther⟩

/-- resume 失敗は終結根拠ではなく、停止と人への別入口が示される有限例。 -/
theorem resumeFailurePath :
    sample.step .sent (.resumeFailed ()) .resumeFailed ∧
    sample.unsettled .resumeFailed () ∧ sample.resumeStopped .resumeFailed ∧
    sample.noticeOffered .resumeFailed sample.humanNoticeRoute ∧
    ¬ sample.step .resumeFailed (.issued () ()) .sent := by
  have boundary := resumeFailureBoundary sample exampleGuarantees
    (u := Phase.sent) (next := ()) (batch := ()) Step.resumeFailure
  refine ⟨.resumeFailure, ?_, boundary.1, boundary.2.1, boundary.2.2⟩
  simp [sample, Interface.unsettled, Interface.issued, history, sentHistory, bothAccepted, firstAccepted]

/-! ## S1 宛ての遅い制御返却

明示的に S1 を指定する一例。一般 selector の意味や評価時点、押し出しの全条件は未決。 -/
namespace LateControl

/-- 発行の異なる二つの論理 send。 -/
inductive Send where
  | first | second
  deriving DecidableEq, Repr

/-- 遅い制御返却と自然終了後の状態を区別する。 -/
inductive Phase where
  | start | accepted | firstSent | intentReady | controlSent | firstDone
  | secondSent | lateReturn | naturalEnded | withdrawn
  deriving DecidableEq, Repr

/-- 対象制御例で用いる論理イベント。 -/
abbrev E := Event Unit Send Unit Unit Unit Unit

/-- 入力の受付までの履歴。 -/
def acceptedHistory : List E := [.accepted ()]
/-- S1 の発行までの履歴。 -/
def firstHistory : List E := acceptedHistory ++ [.issued .first ()]
/-- 対象意図の受付までの履歴。 -/
def intentHistory : List E := firstHistory ++ [.intentAccepted ()]
/-- S1 宛て制御の発行までの履歴。 -/
def controlHistory : List E := intentHistory ++ [.controlIssued ()]
/-- S1 が終結した履歴。 -/
def firstDoneHistory : List E := controlHistory ++ [.returned .first .succeeded]
/-- S2 の発行までの履歴。 -/
def secondHistory : List E := firstDoneHistory ++ [.issued .second ()]

/-- 対象制御例の各状態での論理履歴。 -/
def history : Phase → List E
  | .start => []
  | .accepted => acceptedHistory
  | .firstSent => firstHistory
  | .intentReady => intentHistory
  | .controlSent => controlHistory
  | .firstDone => firstDoneHistory
  | .secondSent => secondHistory
  | .lateReturn => secondHistory ++ [.controlReturned () .first]
  | .naturalEnded => intentHistory ++ [.returned .first .succeeded]
  | .withdrawn => intentHistory ++ [.returned .first .succeeded, .intentWithdrawn ()]

/-- 発行済み制御の遅延返却と未発行意図の取り下げを分ける。 -/
inductive Step : Phase → E → Phase → Prop where
  | accept : Step .start (.accepted ()) .accepted
  | firstIssue : Step .accepted (.issued .first ()) .firstSent
  | intentAccept : Step .firstSent (.intentAccepted ()) .intentReady
  | controlIssue : Step .intentReady (.controlIssued ()) .controlSent
  | firstReturn : Step .controlSent (.returned .first .succeeded) .firstDone
  | secondIssue : Step .firstDone (.issued .second ()) .secondSent
  | lateReturn : Step .secondSent (.controlReturned () .first) .lateReturn
  | naturalReturn : Step .intentReady (.returned .first .succeeded) .naturalEnded
  | withdraw : Step .naturalEnded (.intentWithdrawn ()) .withdrawn

/-- 例の各状態での意図の保持。 -/
def pendingIntent (s : Phase) : Prop :=
  s = .intentReady ∨ s = .controlSent ∨ s = .firstDone ∨ s = .secondSent ∨
    s = .lateReturn ∨ s = .naturalEnded

/-- S1 と S2 を持つ有限の一会話例。 -/
abbrev sample : Interface where
  State := Phase
  Message := Unit
  Input := Unit
  content := id
  Send := Send
  Batch := Unit
  Evidence := Unit
  member := fun _ _ => False
  pending := fun s _ => s ≠ .start
  previous := fun _ => .succeeded
  Situation := Phase
  TargetIntent := Send
  Intent := Unit
  intentValue := fun _ => .first
  intentPending := fun s _ => pendingIntent s
  situation := id
  processing := fun s send =>
    (s = .firstSent ∨ s = .intentReady ∨ s = .controlSent) ∧ send = .first ∨
    (s = .secondSent ∨ s = .lateReturn) ∧ send = .second
  visibleProcessing := fun s send =>
    (s = .firstSent ∨ s = .intentReady ∨ s = .controlSent) ∧ send = .first ∨
    (s = .secondSent ∨ s = .lateReturn) ∧ send = .second
  visiblePending := fun s _ => s ≠ .start
  visibleIntent := fun s _ => pendingIntent s
  resumeStopped := fun _ => False
  HumanNoticeRoute := Unit
  humanNoticeRoute := ()
  noticeOffered := fun _ _ => False
  Control := Unit
  controlOrigin := fun _ => ((), .first)
  history := history
  initial := fun s => s = .start
  step := Step
  assumptions := True

/-- この有限例が部分外形の保証を満たす。 -/
theorem guarantees : Guarantees sample := by
  constructor
  · intro s h; cases s <;> simp_all [sample, history]
  · intro s t event h; cases h <;> simp [sample, history, acceptedHistory, firstHistory,
      intentHistory, controlHistory, firstDoneHistory, secondHistory]
  · intro s t h failed; cases h
  · intro s send; rfl
  · intro s input; rfl
  · intro s t send h; cases h
  · intro s t send batch h; simp
  · intro s t event h stopped; simp at stopped
  · intro s t input h; cases h <;> simp [sample, history]
  · intro s t send batch h previous
    cases h <;> simp [sample, history, acceptedHistory, firstHistory, intentHistory,
      controlHistory, firstDoneHistory]
  · intro s t control h
    cases h <;> simp [sample, history, intentHistory, firstHistory, acceptedHistory]
  · intro s t input h; cases h <;> simp
  · intro s input pending; cases s <;> simp_all [sample, history, acceptedHistory, firstHistory,
      intentHistory, controlHistory, firstDoneHistory, secondHistory]
  · intro s t event input h absent pending; cases h <;> simp_all [sample]
  · intro s t event input h pending; cases h <;> simp_all [sample]
  · intro s t send batch h
    cases h <;> simp [sample, Interface.unsettled, Interface.issued, history, acceptedHistory,
      firstHistory, intentHistory, controlHistory, firstDoneHistory]
  · intro s t send batch h input member; simp at member
  · intro s t send input evidence h; cases h
  · intro s t send input evidence h; cases h
  · intro s t send result h
    cases h <;> simp [sample, Interface.unsettled, Interface.issued, history, acceptedHistory,
      firstHistory, intentHistory, controlHistory]
  · intro s t send recorded h; cases h
  · intro s t send h active; cases h
  · intro s t send recorded h; cases h
  · intro s t intent h; cases h <;> simp [pendingIntent]
  · intro s t event intent h pending; cases intent; cases h <;> simp_all [sample, pendingIntent]
  · intro s t intent h; cases h <;> simp [pendingIntent]
  · intro s intent pending; exact pending
  · intro s t control h; cases h <;> simp [pendingIntent]
  · intro s t control target h
    cases h <;> simp [sample, Interface.controlInFlight, history, secondHistory, firstDoneHistory,
      controlHistory, intentHistory, firstHistory, acceptedHistory]

/-- S1 の制御を発行し、S2 発行後にその元対象へ返却を観測する。 -/
theorem lateReturnPath :
    sample.initial .start ∧ sample.step .start (.accepted ()) .accepted ∧
    sample.step .accepted (.issued .first ()) .firstSent ∧
    sample.step .firstSent (.intentAccepted ()) .intentReady ∧
    sample.step .intentReady (.controlIssued ()) .controlSent ∧
    sample.step .controlSent (.returned .first .succeeded) .firstDone ∧
    sample.step .firstDone (.issued .second ()) .secondSent ∧
    sample.step .secondSent (.controlReturned () .first) .lateReturn ∧
    sample.controlOrigin () = ((), .first) ∧ sample.controlReturnObserved .lateReturn () ∧
    sample.unsettled .lateReturn .second := by
  exact ⟨rfl, .accept, .firstIssue, .intentAccept, .controlIssue, .firstReturn, .secondIssue,
    .lateReturn, rfl, by simp [sample, Interface.controlReturnObserved, history],
    by simp [sample, Interface.unsettled, Interface.issued, history, secondHistory, firstDoneHistory,
      controlHistory, intentHistory, firstHistory, acceptedHistory]⟩

/-- S1 自然終了後の未発行意図の取り下げでも入力は待機する。再評価は未形式化。 -/
theorem withdrawPath :
    sample.step .start (.accepted ()) .accepted ∧
    sample.step .accepted (.issued .first ()) .firstSent ∧
    sample.step .firstSent (.intentAccepted ()) .intentReady ∧ sample.intentValue () = .first ∧
    sample.step .intentReady (.returned .first .succeeded) .naturalEnded ∧
    sample.step .naturalEnded (.intentWithdrawn ()) .withdrawn ∧
    ¬ sample.intentPending .withdrawn () ∧ sample.pending .withdrawn () ∧
    ¬ sample.controlInFlight .withdrawn () := by
  exact ⟨.accept, .firstIssue, .intentAccept, rfl, .naturalReturn, .withdraw,
    by simp [pendingIntent], by simp,
    by simp [sample, Interface.controlInFlight, history, intentHistory, firstHistory, acceptedHistory]⟩

/-- 検討用の対象指定。一般の selector 設計や評価時点は採用しない。 -/
inductive Target where
  | one (send : Send)
  | allProcessing

/-- 明示対象と、指定された状況で処理中の全対象という解釈例。 -/
def targetAt (situation : Phase) (intent : Target) (send : Send) : Prop :=
  match intent with
  | .one target => send = target
  | .allProcessing => sample.visibleProcessing situation send

/-- 表示時と発行判断時で解釈例が異なる。どちらの時点を採るかは未決。 -/
theorem targetRace :
    targetAt .firstSent (.one .first) .first ∧ targetAt .secondSent (.one .first) .first ∧
    targetAt .firstSent .allProcessing .first ∧ ¬ targetAt .firstSent .allProcessing .second ∧
    targetAt .secondSent .allProcessing .second ∧ ¬ targetAt .secondSent .allProcessing .first := by
  simp [targetAt]

/-- 一つの属性が先行記録を要すると仮定した説明用の観測。実記録との対応は未接続。 -/
def examplePriorRecord (s : Phase) : Prop := s = .withdrawn

/-- 一例の条件候補。対象返却、保持入力、先行記録に加え他の発行条件も要る。 -/
def examplePushReady (s : Phase) : Prop :=
  sample.pending s () ∧ (∃ result, .returned .first result ∈ sample.history s) ∧
    examplePriorRecord s ∧ sample.previous s ≠ .failed ∧
    (∀ send, ¬ sample.unsettled s send)

/-- 自然終了と取り下げの後に、この説明用条件を再評価できる。発行義務ではない。 -/
theorem recheckAfterWithdrawal :
    ¬ examplePushReady .intentReady ∧ sample.step .intentReady (.returned .first .succeeded) .naturalEnded ∧
    sample.step .naturalEnded (.intentWithdrawn ()) .withdrawn ∧ examplePushReady .withdrawn := by
  refine ⟨?_, .naturalReturn, .withdraw, ?_⟩
  · simp [examplePushReady, examplePriorRecord]
  · simp [examplePushReady, examplePriorRecord, sample, Interface.unsettled, Interface.issued,
      history, intentHistory, firstHistory, acceptedHistory]

/-- 既存例の状態/履歴/Step はそのまま、説明用の意図値だけを具体化する。 -/
abbrev intentSample (intent : Target) : Interface :=
  { sample with TargetIntent := Target, intentValue := fun _ => intent }

/-- 既存 targetAt の引数順を上層の meaning に合わせた解釈例。一般 selector ではない。 -/
def intentMeaning (intent : Target) (situation : Phase) (send : Send) : Prop :=
  targetAt situation intent send

/-- この有限例での対応状況。全意図の評価時点政策として採用しない。 -/
def intentEvaluation (s : Phase) (_ : Unit) : Phase := s

/-- 明示 S1/処理中指定の二代表は旧保証と発行時適合を共に満たす。 -/
theorem intent_guarantees (intent : Target)
    (representative : intent = .one .first ∨ intent = .allProcessing) :
    IntentGuarantees (intentSample intent) intentMeaning intentEvaluation := by
  have legacy : Guarantees (intentSample intent) := by
    cases guarantees
    constructor <;> assumption
  refine ⟨legacy, ?_⟩
  intro s t control step
  change Step s (.controlIssued control) t at step
  cases step
  rcases representative with rfl | rfl <;>
    simp [ControlMatchesAt, intentMeaning, intentEvaluation, targetAt]

/-- 強化保証そのものと実際の制御発行を持つ非空例。未充足の外部前提には依存しない。 -/
theorem intent_nonempty :
    IntentGuarantees (intentSample (.one .first)) intentMeaning intentEvaluation ∧
    IntentGuarantees (intentSample .allProcessing) intentMeaning intentEvaluation ∧
    IntentSatisfies (intentSample (.one .first)) intentMeaning intentEvaluation ∧
    (intentSample (.one .first)).step .intentReady (.controlIssued ()) .controlSent := by
  exact ⟨intent_guarantees _ (Or.inl rfl), intent_guarantees _ (Or.inr rfl),
    fun _ => intent_guarantees _ (Or.inl rfl), Step.controlIssue⟩

/-- 同じ意図/意味/対応状況で S1 は適合し、現状処理中の S2 でも代用は不適合。 -/
theorem intent_fixed_pair :
    intentMeaning (.one .first) (intentEvaluation .secondSent ()) .first ∧
    ¬ intentMeaning (.one .first) (intentEvaluation .secondSent ()) .second ∧
    sample.visibleProcessing .secondSent .second := by
  simp [intentMeaning, targetAt]

/-- 汎用指定は対応状況で対象が異なる。どの状況を採るべきかの一般政策ではない。 -/
theorem intent_generic_pair :
    intentMeaning .allProcessing (intentEvaluation .firstSent ()) .first ∧
    ¬ intentMeaning .allProcessing (intentEvaluation .firstSent ()) .second ∧
    intentMeaning .allProcessing (intentEvaluation .secondSent ()) .second ∧
    ¬ intentMeaning .allProcessing (intentEvaluation .secondSent ()) .first := by
  exact targetRace.2.2

end LateControl
end OperatorAgent.Harness.Example
