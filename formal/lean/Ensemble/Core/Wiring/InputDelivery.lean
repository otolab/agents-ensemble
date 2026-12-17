/-! # conductor の席への入力：属性を中心にした外形の初稿

経路名や現在の reducer の状態ではなく、入力ごとに必要な扱いを属性として表す。
同じ属性を持つ入力は由来を問わず同じ要件を batch に持ち込み、異なる属性は同じ
由来でも異なる要件を持ち込める。ここで扱う batch は一つの席へ引き渡す入力の集まりであり、
実装の batch との同一性は未接続である。

属性を個々の入力にどう割り当てるか、結果不明の再送、停止を越える権限や回答先の
有効性、受付・保留後の進行は未決。起きた引渡しについて、同じ出来事の保留状態と、
それ以前の記録確定を属性に照らす。要求の現在有効性については通過・拒否を決めない。

runtime のターンと保存については ADR 0102 と `External/` の既存の文章上の仮定に頼る。
そこに具体的な命題はまだなく、このファイルは新しい外部仮定や実物適合の証明を置かない。
意思決定者の選択・応答、配送の成功、期限や公平性は仮定しない。 -/

namespace Ensemble.Core.Wiring.InputDelivery

/-- 保留に従うか、保留中でも候補となりうるか。後者は選択や配送の保証ではない。 -/
inductive HoldTreatment where
  | deferDuringHold | eligibleDuringHold
  deriving DecidableEq, BEq, Repr

/-- 引渡し前に記録の確定を求めるか。求めない場合も記録を禁止する意味ではない。 -/
inductive RecordRequirement where
  | beforeHandoff | noPrecondition
  deriving DecidableEq, BEq, Repr

/--
一つの入力が必要とする扱い。`request` があれば対応要求の現在の有効性を扱う必要がある。
経路、送信元の種類、queue や lease は属性としない。
-/
structure Message (MessageId Seat Request : Type) where
  id : MessageId
  destination : Seat
  request : Option Request
  hold : HoldTreatment
  record : RecordRequirement
  deriving DecidableEq, BEq, Repr

/-- 記録に残っていることとは別の、現在の要求・権限・回答先の有効性。 -/
inductive Validity where
  | valid | invalid | unknown
  deriving DecidableEq, BEq, Repr

/--
各入力の要件を、一席への batch の要件として集めたもの。
`holdIndependent` は全件が保留中も候補になりうるときだけ真であり、
記録・現在の有効性は必要な入力それぞれを保持する。空 batch の可否は別に扱う。
-/
structure Requirements (MessageId Seat Request : Type) where
  holdIndependent : Bool
  recordsBeforeHandoff : List (Message MessageId Seat Request)
  currentRequests : List Request
  deriving DecidableEq, BEq, Repr

/-- 属性の合成。記録は ID だけでなく入力全体に結び付ける。分割や重複は定めない。 -/
def requirements {MessageId Seat Request : Type}
    (messages : List (Message MessageId Seat Request)) : Requirements MessageId Seat Request :=
  { holdIndependent := messages.all (fun m => m.hold == .eligibleDuringHold)
    recordsBeforeHandoff := messages.filter (fun m => m.record == .beforeHandoff)
    currentRequests := messages.filterMap (fun m => m.request) }

/-- この外形で扱う batch は空でなく、指定した同一の席に向かう。分割するかは決めない。 -/
def oneDestination {MessageId Seat Request : Type} [DecidableEq Seat]
    (destination : Seat) (messages : List (Message MessageId Seat Request)) : Bool :=
  !messages.isEmpty && messages.all (fun m => decide (m.destination = destination))

/--
一回の引渡しに対応する席・入力と、その時点の保留・有効性の view。
validity は記録から計算しない。値を持つことは現実の有効性の確認や権限行使の許可ではない。
-/
structure Handoff (MessageId Seat Request : Type) where
  destination : Seat
  messages : List (Message MessageId Seat Request)
  holding : Bool
  validity : Request → Validity

/-- 観測上の記録確定と引渡し。trace の順序が前後を表すが、実物との対応は未接続。 -/
inductive Event (MessageId Seat Request : Type) where
  | recordCommitted (message : Message MessageId Seat Request)
  | handedOff (handoff : Handoff MessageId Seat Request)

/-- 指定した先行履歴に含まれる記録確定。後続の記録は含めない。 -/
def committedBefore {MessageId Seat Request : Type} :
    List (Event MessageId Seat Request) → List (Message MessageId Seat Request)
  | [] => []
  | .recordCommitted message :: rest => message :: committedBefore rest
  | .handedOff _ :: rest => committedBefore rest

/--
引渡し時の必要条件。全件が同じ席に向かう非空 batch であり、保留中は各入力が
保留中も候補となりうる属性を持つ。記録を前提とする各入力には先行履歴の確定を要する。
引渡しの成否や有効性が unknown / invalid の場合の通過・拒否は決めない。
-/
def handoffConditions {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (before : List (Event MessageId Seat Request)) (handoff : Handoff MessageId Seat Request) : Bool :=
  let r := requirements handoff.messages
  oneDestination handoff.destination handoff.messages &&
    (!handoff.holding || r.holdIndependent) &&
    r.recordsBeforeHandoff.all (fun message =>
      (committedBefore before).any (fun recorded => decide (recorded = message)))

/-- 履歴を前から読み、各引渡しをその手前までの出来事に照らす。 -/
def checkHandoffs {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (before : List (Event MessageId Seat Request)) : List (Event MessageId Seat Request) → Bool
  | [] => true
  | event :: rest =>
      (match event with
       | .recordCommitted _ => true
       | .handedOff handoff => handoffConditions before handoff) &&
        checkHandoffs (before ++ [event]) rest

/--
履歴に実際に記述された各引渡しが、同じ出来事とその先行履歴から得た条件を満たす。
この命題は安全性であり、引渡しの存在、trace や記録確認の実物への対応を保証しない。
-/
def HandoffsRespectAttributes {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (trace : List (Event MessageId Seat Request)) : Prop :=
  checkHandoffs [] trace = true

/-- 外へ伝える局所的な事実。未確定を失敗や成功と同一視しない。 -/
inductive ReportKind where
  | accepted | rejected | selected | attempted | handedOff | failed | unknown | recorded
  deriving DecidableEq, BEq, Repr

/-- 報告は対象の入力、席、対応要求を明示する。 -/
structure Report (MessageId Seat Request : Type) where
  message : MessageId
  destination : Seat
  request : Option Request
  kind : ReportKind
  deriving DecidableEq, BEq, Repr

/--
報告を支える事実の view。各欄は独立した根拠を表し、受付や選択から引渡し、
引渡し試行から成功、記録から現在の有効性を導かない。供給・真正性・保存は未接続。
-/
structure Evidence where
  accepted : Prop
  rejected : Prop
  selected : Prop
  attempted : Prop
  failed : Prop
  unknown : Prop
  recorded : Prop

/-- 報告の種類に対応する事実だけを参照する。 -/
def supports (e : Evidence) : ReportKind → Prop
  | .accepted => e.accepted
  | .rejected => e.rejected
  | .selected => e.selected
  | .attempted => e.attempted
  | .handedOff => False
  | .failed => e.failed
  | .unknown => e.unknown
  | .recorded => e.recorded

/--
引渡し報告が、同じ入力を含む出来事の席・要求と一致するか。
これ自体は出来事が履歴に存在することや、その出来事の安全性を意味しない。
-/
def reportMatchesHandoff {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (message : Message MessageId Seat Request) (handoff : Handoff MessageId Seat Request)
    (report : Report MessageId Seat Request) : Bool :=
  handoff.messages.any (fun member => decide (member = message)) && decide (report.message = message.id) &&
    decide (report.destination = handoff.destination) &&
    decide (report.destination = message.destination) &&
    decide (report.request = message.request) && (report.kind == .handedOff)

/-- 履歴に、報告と一致する引渡しがあるか。記録確定や他の引渡しは根拠にならない。 -/
def reportMatchesTrace {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (trace : List (Event MessageId Seat Request)) (message : Message MessageId Seat Request)
    (report : Report MessageId Seat Request) : Bool :=
  trace.any fun event => match event with
    | .recordCommitted _ => false
    | .handedOff handoff => reportMatchesHandoff message handoff report

/--
引渡し報告には、同じ入力・席・要求を持つ履歴上の引渡しを要する。
他の報告は対応する独立した事実に支えられる。報告の発生・完全性は保証しない。
-/
def ReportSupported {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (trace : List (Event MessageId Seat Request))
    (message : Message MessageId Seat Request) (evidence : Evidence)
    (report : Report MessageId Seat Request) : Prop :=
  report.message = message.id ∧ report.destination = message.destination ∧
    report.request = message.request ∧
    if report.kind = .handedOff then reportMatchesTrace trace message report = true
    else supports evidence report.kind

/-- 実際に出した報告は同じ入力・出来事または対応する事実に支えられる。 -/
def ReportsSupported {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (trace : List (Event MessageId Seat Request))
    (reported : Message MessageId Seat Request → Report MessageId Seat Request → Prop)
    (evidence : Message MessageId Seat Request → Evidence) : Prop :=
  ∀ message report, reported message report → ReportSupported trace message (evidence message) report

/--
入力配送の安全性。起きた引渡しの属性条件と、出した報告の根拠の両方を求める。
この条件だけでは引渡し・報告が生じること、実物の事実との一致を示さない。
-/
def DeliverySafety {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (trace : List (Event MessageId Seat Request))
    (reported : Message MessageId Seat Request → Report MessageId Seat Request → Prop)
    (evidence : Message MessageId Seat Request → Evidence) : Prop :=
  HandoffsRespectAttributes trace ∧ ReportsSupported trace reported evidence

end Ensemble.Core.Wiring.InputDelivery
