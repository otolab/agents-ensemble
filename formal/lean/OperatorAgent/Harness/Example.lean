import OperatorAgent.Harness.Interface

/-! # 最初の外形を照らす有限例

同内容の二つの受付単位と一つの send・根拠を持つ正常経路、および発行後の少数の分岐。
ここで選んだ前回状態や入力の具体型は例の選択であり、外形の初期値や更新規則を決めない。
この例は異常時の全振舞い、実 runtime 適合、観測の真正性、保存、進行保証を示さない。 -/
namespace OperatorAgent.Harness.Example

inductive Input where
  | first | second
  deriving DecidableEq, Repr

inductive Phase where
  | start | waiting | waitingTwo | sent | observed | reported | done | unknownDone | resumed
  deriving DecidableEq, Repr

inductive Step : Phase → Event Input Unit Unit Unit Unit Unit → Phase → Prop where
  | accept : Step .start (.accepted .first) .waiting
  | acceptSecond : Step .waiting (.accepted .second) .waitingTwo
  | issue : Step .waitingTwo (.issued () ()) .sent
  | observe : Step .sent (.observedHandoff () .first ()) .observed
  | report : Step .observed (.reportedHandoff () .first ()) .reported
  | returnSend : Step .reported (.returned () .succeeded) .done
  | cancelReturn : Step .sent (.cancelReturned ()) .sent
  | missingReturn : Step .sent .other .sent
  | unknownReturn : Step .sent (.returned () .unknown) .unknownDone
  | resume : Step .sent (.resumed () .absent) .resumed

/-- 例の具体的な観測。内部実装や要求すべき唯一の構造ではない。 -/
def sample : Interface where
  State := Phase
  Message := Unit
  Input := Input
  content := fun _ => ()
  Send := Unit
  Batch := Unit
  Evidence := Unit
  pending := fun s input =>
    (s = .waiting ∧ input = .first) ∨
    s = .waitingTwo ∨ s = .sent ∨ s = .unknownDone ∨ s = .resumed ∨
    ((s = .observed ∨ s = .reported ∨ s = .done) ∧ input = .second)
  unsettled := fun s _ => s = .sent ∨ s = .observed ∨ s = .reported
  issued := fun s _ _ => s = .sent ∨ s = .observed ∨ s = .reported ∨ s = .done ∨
    s = .unknownDone ∨ s = .resumed
  member := fun _ input => input = .first
  handoffEvidence := fun s _ input _ =>
    (s = .observed ∨ s = .reported ∨ s = .done) ∧ input = .first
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
  controlInFlight := fun _ _ => False
  controlReturnObserved := fun _ _ => False
  step := Step
  assumptions := True

/-- 受付からの少数の有限経路だけを持つ例も、草案の保証を満たせる。 -/
theorem exampleGuarantees : Guarantees sample := by
  constructor
  · intro s t message h
    cases h <;> simp [sample]
  · intro s t event input h pending
    cases input <;> cases h <;> simp_all [sample]
  · intro s t send batch h
    cases h <;> simp [sample]
  · intro s t send message evidence h
    cases h <;> simp [sample]
  · intro s t send message evidence h
    cases h <;> simp [sample]
  · intro s t send result h unsettled
    cases h <;> simp_all [sample]
  · intro s t send h unsettled
    cases h <;> simp_all [sample]
  · intro s t send recorded h unsettled
    cases h <;> simp_all [sample]
  · intro s t send recorded h
    cases h <;> simp_all [sample]
  · intro s t event send h unsettled settled
    cases send
    cases h <;> simp_all [sample]
  · intro s t intent h
    cases h
  · intro s t event intent h pending
    simp [sample] at pending
  · intro s t intent h
    cases h
  · intro s intent pending
    simp [sample] at pending
  · intro s t intent control target h
    cases h
  · intro s t event control h absent active
    simp [sample] at active
  · intro s t event control h pending
    simp [sample] at pending
  · intro s t control target h
    cases h

/-- 停止だけではなく、受付から発行・根拠観測・報告・返却へ到達できる。 -/
theorem normalPath :
    sample.step .start (.accepted .first) .waiting ∧
    sample.step .waiting (.accepted .second) .waitingTwo ∧
    sample.step .waitingTwo (.issued () ()) .sent ∧
    sample.step .sent (.observedHandoff () .first ()) .observed ∧
    sample.step .observed (.reportedHandoff () .first ()) .reported ∧
    sample.step .reported (.returned () .succeeded) .done :=
  ⟨.accept, .acceptSecond, .issue, .observe, .report, .returnSend⟩

/-- 内容が等しい二受付を区別し、一件の根拠を得た後も他方を追跡できる。 -/
theorem sameContentTwoPending :
    sample.content .first = sample.content .second ∧ Input.first ≠ Input.second ∧
    sample.pending .waitingTwo .first ∧ sample.pending .waitingTwo .second ∧
    sample.step .sent (.observedHandoff () .first ()) .observed ∧
    sample.handoffEvidence .observed () .first () ∧
    ¬ sample.pending .observed .first ∧ sample.pending .observed .second := by
  exact ⟨rfl, by decide, by simp [sample], by simp [sample], .observe,
    by simp [sample], by simp [sample], by simp [sample]⟩

/-- 同じ発行後の状態から、返却欠落・cancel 返却・unknown 返却・resume を区別できる。
これらは別々の有限経路であり、回復の全方式や進行を定めない。 -/
theorem boundaryPaths :
    sample.step .sent .other .sent ∧ sample.unsettled .sent () ∧
    sample.step .sent (.cancelReturned ()) .sent ∧
    sample.step .sent (.returned () .unknown) .unknownDone ∧
    ¬ sample.unsettled .unknownDone () ∧ sample.previous .unknownDone = .failed ∧
    sample.step .sent (.resumed () .absent) .resumed ∧
    ¬ sample.unsettled .resumed () ∧ sample.previous .resumed = sample.previous .sent := by
  exact ⟨.missingReturn, by simp [sample], .cancelReturn, .unknownReturn,
    by simp [sample], by simp [sample], .resume, by simp [sample], by simp [sample]⟩

/-! ## 遅い制御返却と、未発行意図の取り下げ

制御の対象が明示された一例であり、一般的な selector の評価時点を決めない。
同じ Unit の入力は押し出し message に見立てるが、意図と message の対応や押し出しの
全条件はこの例で保証しない。 -/
namespace LateControl

inductive Send where
  | first | second
  deriving DecidableEq, Repr

inductive Phase where
  | start | accepted | firstSent | intentReady | controlSent | firstDone
  | secondSent | lateReturn | naturalEnded | withdrawn
  deriving DecidableEq, Repr

inductive Step : Phase → Event Unit Send Unit Unit Unit Unit → Phase → Prop where
  | accept : Step .start (.accepted ()) .accepted
  | firstIssue : Step .accepted (.issued .first ()) .firstSent
  | intentAccept : Step .firstSent (.intentAccepted ()) .intentReady
  | controlIssue : Step .intentReady (.controlIssued () () .first) .controlSent
  | firstReturn : Step .controlSent (.returned .first .succeeded) .firstDone
  | secondIssue : Step .firstDone (.issued .second ()) .secondSent
  | lateReturn : Step .secondSent (.controlReturned () .first) .lateReturn
  | naturalReturn : Step .intentReady (.returned .first .succeeded) .naturalEnded
  | withdraw : Step .naturalEnded (.intentWithdrawn ()) .withdrawn

def pendingIntent (s : Phase) : Prop :=
  s = .intentReady ∨ s = .controlSent ∨ s = .firstDone ∨ s = .secondSent ∨
    s = .lateReturn ∨ s = .naturalEnded

/-- 明示的に S1 を指定する意図と、発行済み制御の元対象を持つ有限例。 -/
def sample : Interface where
  State := Phase
  Message := Unit
  Input := Unit
  content := id
  Send := Send
  Batch := Unit
  Evidence := Unit
  pending := fun s _ => s ≠ .start
  unsettled := fun s send =>
    ((s = .firstSent ∨ s = .intentReady ∨ s = .controlSent) ∧ send = .first) ∨
      ((s = .secondSent ∨ s = .lateReturn) ∧ send = .second)
  issued := fun s send _ =>
    (s ≠ .start ∧ s ≠ .accepted ∧ send = .first) ∨
      ((s = .secondSent ∨ s = .lateReturn) ∧ send = .second)
  member := fun _ _ => False
  handoffEvidence := fun _ _ _ _ => False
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
  controlInFlight := fun s _ => s = .controlSent ∨ s = .firstDone ∨ s = .secondSent
  controlReturnObserved := fun s _ => s = .lateReturn
  step := Step
  assumptions := True

/-- 制御を含む有限例は、今回の部分外形を満たす。 -/
theorem guarantees : Guarantees sample := by
  constructor
  · intro s t input h
    cases h <;> simp [sample]
  · intro s t event input h pending
    cases input
    cases h <;> simp_all [sample]
  · intro s t send batch h
    cases h <;> simp [sample]
  · intro s t send input evidence h
    cases h
  · intro s t send input evidence h
    cases h
  · intro s t send result h unsettled
    cases h <;> simp_all [sample]
  · intro s t send h unsettled
    cases h
  · intro s t send recorded h unsettled
    cases h
  · intro s t send recorded h
    cases h
  · intro s t event send h unsettled settled
    cases send <;> cases h <;> simp_all [sample]
  · intro s t intent h
    cases h <;> simp [sample, pendingIntent]
  · intro s t event intent h pending
    cases intent
    cases h <;> simp_all [sample, pendingIntent]
  · intro s t intent h
    cases h <;> simp [sample, pendingIntent]
  · intro s intent pending
    exact pending
  · intro s t intent control target h
    cases h <;> simp [sample, pendingIntent]
  · intro s t event control h absent active
    cases control
    cases h <;> simp_all [sample]
  · intro s t event control h pending
    cases control
    cases h <;> simp_all [sample]
  · intro s t control target h
    cases h <;> simp [sample]

/-- S1 を終結して S2 を発行した後の制御返却も S1 に対応し、S2 は未終結のまま。 -/
theorem lateReturnPath :
    sample.step .start (.accepted ()) .accepted ∧
    sample.step .accepted (.issued .first ()) .firstSent ∧
    sample.step .firstSent (.intentAccepted ()) .intentReady ∧
    sample.step .intentReady (.controlIssued () () .first) .controlSent ∧
    sample.step .controlSent (.returned .first .succeeded) .firstDone ∧
    sample.step .firstDone (.issued .second ()) .secondSent ∧
    sample.step .secondSent (.controlReturned () .first) .lateReturn ∧
    sample.controlOrigin () = ((), .first) ∧ sample.controlReturnObserved .lateReturn () ∧
    sample.unsettled .lateReturn .second := by
  exact ⟨.accept, .firstIssue, .intentAccept, .controlIssue, .firstReturn, .secondIssue,
    .lateReturn, rfl, by simp [sample], by simp [sample]⟩

/-- S1 自然終了後、未発行の意図を取り下げても入力は待機する。
再評価と押し出し message の発行条件は、この例では形式化しない。 -/
theorem withdrawPath :
    sample.step .start (.accepted ()) .accepted ∧
    sample.step .accepted (.issued .first ()) .firstSent ∧
    sample.step .firstSent (.intentAccepted ()) .intentReady ∧
    sample.intentValue () = .first ∧
    sample.step .intentReady (.returned .first .succeeded) .naturalEnded ∧
    sample.step .naturalEnded (.intentWithdrawn ()) .withdrawn ∧
    ¬ sample.intentPending .withdrawn () ∧ sample.pending .withdrawn () ∧
    ¬ sample.controlInFlight .withdrawn () := by
  exact ⟨.accept, .firstIssue, .intentAccept, rfl, .naturalReturn, .withdraw,
    by simp [sample, pendingIntent], by simp [sample], by simp [sample]⟩

end LateControl

end OperatorAgent.Harness.Example
