import OperatorAgent.Harness.Interface

/-! # 一会話の外形を照らす有限例

同内容二受付の正常経路と unknown・cancel・resume の分岐、別例の遅い制御返却を置く。
有限例は全探索ではなく、実 runtime・実保存・進行・外部観測の真正性を示さない。 -/
namespace OperatorAgent.Harness.Example

attribute [local simp] List.mem_cons List.not_mem_nil List.mem_singleton List.mem_append
  List.cons_append List.nil_append

inductive Input where
  | first | second
  deriving DecidableEq, Repr

inductive Phase where
  | start | waiting | waitingTwo | sent | observed | reported | done
  | unknownDone | resumed | cancelled | missing
  deriving DecidableEq, Repr

abbrev E := Event Input Unit Unit Unit Unit Unit

def firstAccepted : List E := [.accepted .first]
def bothAccepted : List E := firstAccepted ++ [.accepted .second]
def sentHistory : List E := bothAccepted ++ [.issued () ()]
def observedHistory : List E := sentHistory ++ [.observedHandoff () .first ()]
def reportedHistory : List E := observedHistory ++ [.reportedHandoff () .first ()]

def history : Phase → List E
  | .start => []
  | .waiting => firstAccepted
  | .waitingTwo => bothAccepted
  | .sent => sentHistory
  | .observed => observedHistory
  | .reported => reportedHistory
  | .done => reportedHistory ++ [.returned () .succeeded]
  | .unknownDone => sentHistory ++ [.returned () .unknown]
  | .resumed => sentHistory ++ [.resumed () .absent]
  | .cancelled => sentHistory ++ [.cancelReturned ()]
  | .missing => sentHistory ++ [.other]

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
  | resume : Step .sent (.resumed () .absent) .resumed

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
    s = .waitingTwo ∨ s = .sent ∨ s = .unknownDone ∨ s = .resumed ∨
    s = .cancelled ∨ s = .missing ∨
    ((s = .observed ∨ s = .reported ∨ s = .done) ∧ input = .second)
  previous := fun s => if s = .unknownDone then .failed else .succeeded
  Situation := Phase
  TargetIntent := Unit
  Intent := Unit
  intentValue := id
  intentPending := fun _ _ => False
  situation := id
  visibleIntent := fun _ _ => False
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

/-! ## S1 宛ての遅い制御返却

明示的に S1 を指定する一例。一般 selector の意味や評価時点、押し出しの全条件は未決。 -/
namespace LateControl

inductive Send where
  | first | second
  deriving DecidableEq, Repr

inductive Phase where
  | start | accepted | firstSent | intentReady | controlSent | firstDone
  | secondSent | lateReturn | naturalEnded | withdrawn
  deriving DecidableEq, Repr

abbrev E := Event Unit Send Unit Unit Unit Unit

def acceptedHistory : List E := [.accepted ()]
def firstHistory : List E := acceptedHistory ++ [.issued .first ()]
def intentHistory : List E := firstHistory ++ [.intentAccepted ()]
def controlHistory : List E := intentHistory ++ [.controlIssued ()]
def firstDoneHistory : List E := controlHistory ++ [.returned .first .succeeded]
def secondHistory : List E := firstDoneHistory ++ [.issued .second ()]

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

def pendingIntent (s : Phase) : Prop :=
  s = .intentReady ∨ s = .controlSent ∨ s = .firstDone ∨ s = .secondSent ∨
    s = .lateReturn ∨ s = .naturalEnded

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
  visibleIntent := fun s _ => pendingIntent s
  Control := Unit
  controlOrigin := fun _ => ((), .first)
  history := history
  initial := fun s => s = .start
  step := Step
  assumptions := True

theorem guarantees : Guarantees sample := by
  constructor
  · intro s h; cases s <;> simp_all [sample, history]
  · intro s t event h; cases h <;> simp [sample, history, acceptedHistory, firstHistory,
      intentHistory, controlHistory, firstDoneHistory, secondHistory]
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

end LateControl
end OperatorAgent.Harness.Example
