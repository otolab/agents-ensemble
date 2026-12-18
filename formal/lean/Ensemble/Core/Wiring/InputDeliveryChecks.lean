import Ensemble.Core.Wiring.InputDelivery

/-! # 一対象の履歴に関する有限例

例の由来は属性の入力ではない。履歴の出来事はモデル内の事実である。 -/
namespace Ensemble.Core.Wiring.InputDelivery.Checks

/-- 例にだけ由来を添える。 -/
structure Fixture where
  origin : String
  message : Message Nat Nat Nat
  deriving BEq, DecidableEq

/-- 保留中も候補になりうる入力。 -/
def immediate : Message Nat Nat Nat := ⟨1, 10, none, .eligibleDuringHold, .noPrecondition⟩

/-- 異なる ID で、同じ扱いの属性を持つ入力。 -/
def anotherImmediate : Message Nat Nat Nat := ⟨3, 10, none, .eligibleDuringHold, .noPrecondition⟩

/-- 保留に従い、引渡し前の記録を要する入力。 -/
def dependent : Message Nat Nat Nat := ⟨2, 10, some 20, .deferDuringHold, .beforeHandoff⟩

/-- 入口 A からの入力。 -/
def fromFirst : Fixture := ⟨"入口 A", immediate⟩
/-- 入口 B から、同じ扱いの属性を持つ入力。 -/
def fromSecond : Fixture := ⟨"入口 B", anotherImmediate⟩
/-- 入口 A から、異なる扱いの属性を持つ入力。 -/
def fromFirstDependent : Fixture := ⟨"入口 A", dependent⟩

/-- 一つの席への、保留されていない batch。 -/
def handoff : Handoff Nat Nat Nat := ⟨10, [immediate, dependent], false⟩
/-- 同じ batch を保留中に引き渡そうとする例。 -/
def handoffHeld : Handoff Nat Nat Nat := ⟨10, [immediate, dependent], true⟩
/-- モデル内での記録確定。 -/
def committed : Event Nat Nat Nat := .recordCommitted dependent
/-- 席 10 の配送履歴を組む。 -/
def history (events : List (Event Nat Nat Nat)) : History Nat Nat Nat := ⟨10, events⟩
/-- 例の引渡し報告。 -/
def handedOffReport : Report Nat Nat Nat := ⟨2, 10, some 20, .handedOff⟩
/-- 例の記録報告。 -/
def recordedReport : Report Nat Nat Nat := ⟨2, 10, some 20, .recorded⟩

/- 由来で分けず、属性から batch の要件を合成する。 -/
#guard fromFirst.origin != fromSecond.origin
#guard requirements [fromFirst.message] == requirements [fromSecond.message]
#guard fromFirst.origin == fromFirstDependent.origin
#guard requirements [fromFirst.message] != requirements [fromFirstDependent.message]
#guard !(requirements [immediate, dependent]).holdIndependent
#guard (requirements [immediate, dependent]).recordsBeforeHandoff == [dependent]

/- ADR 0099 の全更新を各状態から検査する。send 結果不明は状態 unknown と別。 -/
#guard ([OperationStatus.succeeded, .failed, .unknown].all fun s =>
  afterSendResult s .succeeded == .succeeded &&
  afterSendResult s .failed == .failed && afterSendResult s .unknown == .failed &&
  afterSendResult s .cancelled == s && afterOperation s .cancelReturned == s &&
  afterOperation s .reconnectSucceeded == .unknown && afterOperation s .reconnectFailed == .failed &&
  afterOperation s .resumeFailed == .failed &&
  afterOperation s (.availability true) == .unknown && afterOperation s (.availability false) == .failed &&
  afterOperation s .restart == .unknown)
#guard operationStatus ([] : List (Event Nat Nat Nat)) == .unknown
#guard maySend .succeeded && maySend .unknown && !(maySend .failed)

/- 返却と reconnect の両到着順。返却は引渡し（位置 1）を参照する。 -/
#guard operationStatus [committed, .handedOff handoff, .sendReturned 1 .failed,
  .operation .reconnectSucceeded] == .unknown
#guard operationStatus [committed, .handedOff handoff, .operation .reconnectSucceeded,
  .sendReturned 1 .failed] == .failed
#guard operationStatus [committed, .handedOff handoff, .sendReturned 1 .unknown,
  .operation .cancelReturned] == .failed
#guard operationStatus [committed, .handedOff handoff, .sendReturned 1 .succeeded,
  .operation .cancelReturned] == .succeeded
#guard operationStatus [committed, .handedOff handoff, .sendReturned 1 .failed,
  .operation (.availability true)] == .unknown
#guard operationStatus [committed, .handedOff handoff, .sendReturned 1 .succeeded,
  .operation (.availability false)] == .failed
#guard operationStatus [committed, .handedOff handoff, .sendReturned 1 .failed,
  .operation .restart] == .unknown

/- 保留・先行記録・一対象の宛先を各引渡しの直前に照らす。 -/
#guard handoffConditions 10 [committed] handoff
#guard !(handoffConditions 10 [committed] handoffHeld)
#guard handoffConditions 10 [] { handoffHeld with messages := [immediate] }
#guard !(handoffConditions 10 [] handoff)
#guard !(handoffConditions 10 [.recordCommitted immediate] handoff)
#guard !(handoffConditions 10 [committed] { handoff with destination := 11 })
#guard !(handoffConditions 11 [committed] handoff)
#guard !(handoffConditions 10 [committed] { handoff with messages := [] })
#guard !(handoffConditions 10 [committed]
  { handoff with messages := [immediate, { dependent with destination := 11 }] })
#guard checkHandoffs 10 [] [committed, .handedOff handoff]
#guard !(checkHandoffs 10 [] [.handedOff handoff, committed])
#guard !(checkHandoffs 10 [] [committed, .handedOff handoffHeld])

/- 返却までは重ねない。返却後も 3 状態の条件は独立に必要。 -/
#guard !(checkHandoffs 10 [] [committed, .handedOff handoff, .handedOff handoff])
#guard checkHandoffs 10 []
  [committed, .handedOff handoff, .sendReturned 1 .succeeded, .handedOff handoff]
#guard !(checkHandoffs 10 []
  [committed, .handedOff handoff, .sendReturned 1 .failed, .handedOff handoff])
#guard !(checkHandoffs 10 []
  [committed, .handedOff handoff, .sendReturned 1 .unknown, .handedOff handoff])
#guard checkHandoffs 10 [] [committed, .handedOff handoff, .sendReturned 1 .unknown,
  .operation .reconnectSucceeded, .handedOff handoff]

/- 取消操作だけでは解けない。照合済み対象 send の cancelled 返却は解き、状態を変えない。 -/
#guard !(checkHandoffs 10 []
  [committed, .handedOff handoff, .operation .cancelReturned, .handedOff handoff])
#guard checkHandoffs 10 []
  [committed, .handedOff handoff, .operation .cancelReturned,
   .sendReturned 1 .cancelled, .handedOff handoff]
#guard operationStatus [committed, .operation (.availability false), .handedOff handoff,
  .sendReturned 2 .cancelled] == .failed

/- 自動 reconnect は新ターンでも send の返却でもない。返却後の復旧 send は新引渡し。 -/
#guard !(checkHandoffs 10 []
  [committed, .handedOff handoff, .operation .reconnectSucceeded, .handedOff handoff])
#guard !(checkHandoffs 10 [] [committed, .handedOff handoff,
  .operation .reconnectSucceeded, .sendReturned 1 .failed, .handedOff handoff])
#guard checkHandoffs 10 [] [committed, .handedOff handoff, .sendReturned 1 .failed,
  .operation .reconnectSucceeded, .handedOff handoff]
#guard !(checkHandoffs 10 []
  [committed, .handedOff handoff, .operation .restart, .handedOff handoff])
#guard operationStatus [committed, .handedOff handoff, .operation .restart] == .unknown
#guard checkHandoffs 10 [] [committed, .handedOff handoff, .operation .restart,
  .sendReturned 1 .succeeded, .handedOff handoff]

/- resume により終結と記録有無が判明したら、いずれの場合も次の引渡しが成立しうる。 -/
#guard checkHandoffs 10 [] [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .present, .handedOff handoff]
#guard checkHandoffs 10 [] [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .absent, .handedOff handoff]
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .present] == .unknown
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .absent] == .unknown

/- 失敗した resume は終結しない。未判明は判明イベントを発生させない。 -/
#guard !(checkHandoffs 10 [] [committed, .handedOff handoff, .operation .restart,
  .operation .resumeFailed, .handedOff handoff])
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .operation .resumeFailed] == .failed
#guard (traceState [committed, .handedOff handoff, .operation .restart,
  .operation .resumeFailed]).outstanding == [1]
#guard !(checkHandoffs 10 [] [committed, .handedOff handoff, .operation .restart,
  .handedOff handoff])
#guard !(checkHandoffs 10 [] [committed, .handedOff handoff, .operation .restart,
  .operation .reconnectSucceeded, .handedOff handoff])

/- 判明自体は状態を変えず、独立した失敗後は未終結が解けても送れない。 -/
#guard !(checkHandoffs 10 [] [committed, .handedOff handoff, .operation .restart,
  .operation .reconnectFailed, .resumeResolved 1 .present, .handedOff handoff])
#guard (traceState [committed, .handedOff handoff, .operation .restart,
  .operation .reconnectFailed, .resumeResolved 1 .present]).outstanding.isEmpty
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .operation .reconnectFailed, .resumeResolved 1 .present] == .failed
#guard !(checkHandoffs 10 [] [committed, .handedOff handoff, .operation .restart,
  .operation .resumeFailed, .resumeResolved 1 .absent, .handedOff handoff])
#guard (traceState [committed, .handedOff handoff, .operation .restart,
  .operation .resumeFailed, .resumeResolved 1 .absent]).outstanding.isEmpty
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .operation .resumeFailed, .resumeResolved 1 .absent] == .failed
#guard operationStatus [committed, .handedOff handoff, .sendReturned 1 .succeeded,
  .handedOff handoff, .resumeResolved 3 .absent] == .succeeded

/- 判明の記録有無は recordCommitted や記録報告の根拠ではない。 -/
#guard !(handoffConditions 10 [.handedOff { handoff with messages := [immediate] },
  .resumeResolved 0 .present] handoff)
#guard !(reportMatchesHistory (history [.handedOff handoff, .resumeResolved 0 .present])
  dependent recordedReport)

/- 判明の参照も、記録位置・未来・別／古い引渡し・重複では現在の未終結を解かない。 -/
#guard !(handoffConditions 10 [committed, .handedOff handoff, .resumeResolved 0 .present] handoff)
#guard !(handoffConditions 10 [committed, .handedOff handoff, .resumeResolved 3 .absent] handoff)
#guard !(handoffConditions 10 [committed, .resumeResolved 2 .present, .handedOff handoff] handoff)
#guard (traceState [committed, .handedOff handoff, .handedOff handoff,
  .resumeResolved 1 .present]).outstanding == [2]
#guard !(handoffConditions 10 [committed, .handedOff handoff, .resumeResolved 1 .present,
  .handedOff handoff, .resumeResolved 1 .absent] handoff)
#guard operationStatus [committed, .handedOff handoff, .operation (.availability false),
  .resumeResolved 0 .present] == .failed

/- 先着する終結を受理し、後着は状態も次の未終結も変えない。 -/
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .present, .sendReturned 1 .failed] == .unknown
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .sendReturned 1 .succeeded, .resumeResolved 1 .absent] == .succeeded
#guard (traceState [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .present, .handedOff handoff, .sendReturned 1 .failed]).outstanding == [4]
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .present, .handedOff handoff, .sendReturned 1 .failed] == .unknown
#guard (traceState [committed, .handedOff handoff, .operation .restart,
  .sendReturned 1 .succeeded, .handedOff handoff, .resumeResolved 1 .absent]).outstanding == [4]
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .sendReturned 1 .succeeded, .handedOff handoff, .resumeResolved 1 .absent] == .succeeded

/- 独立 reconnect / availability は、判明・返却とは別に受理順に更新する。 -/
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .absent, .operation .reconnectFailed, .operation .reconnectSucceeded] == .unknown
#guard operationStatus [committed, .handedOff handoff, .operation .restart,
  .resumeResolved 1 .absent, .operation (.availability true), .operation (.availability false)] == .failed

/- 記録位置、未来、別の引渡しや既に返却した古い引渡しへの参照では解けない。 -/
#guard !(handoffConditions 10 [committed, .handedOff handoff, .sendReturned 0 .succeeded] handoff)
#guard !(handoffConditions 10 [committed, .handedOff handoff, .sendReturned 3 .succeeded] handoff)
#guard !(handoffConditions 10 [committed, .sendReturned 2 .succeeded, .handedOff handoff] handoff)
#guard !(handoffConditions 10 [committed, .handedOff handoff, .sendReturned 1 .succeeded,
  .handedOff handoff, .sendReturned 1 .succeeded] handoff)
#guard (traceState [committed, .handedOff handoff, .handedOff handoff,
  .sendReturned 1 .succeeded]).outstanding == [2]
#guard operationStatus [committed, .handedOff handoff, .operation (.availability false),
  .sendReturned 0 .succeeded] == .failed
/- 未返却の不明は返却済み unknown とは違い、reconnect 成功でも解けない。 -/
#guard !(handoffConditions 10 [committed, .handedOff handoff,
  .operation .reconnectSucceeded] handoff)

/- 報告を同じ入力・履歴・席・要求・種類の出来事に結び付ける。 -/
#guard reportMatchesHistory (history [committed, .handedOff handoff]) dependent handedOffReport
#guard reportMatchesHistory (history [committed, .handedOff handoff]) dependent recordedReport
#guard !(reportMatchesHistory (history [committed]) dependent handedOffReport)
#guard !(reportMatchesHistory (history [.handedOff handoff]) dependent recordedReport)
#guard !(reportMatchesHistory (history [committed, .handedOff handoff]) dependent
  { handedOffReport with message := 3 })
#guard !(reportMatchesHistory (history [committed, .handedOff handoff]) dependent
  { handedOffReport with destination := 11 })
#guard !(reportMatchesHistory (history [committed, .handedOff handoff]) dependent
  { handedOffReport with request := some 21 })
#guard !(reportMatchesHistory (history [.recordCommitted immediate]) dependent recordedReport)
#guard !(reportMatchesHistory (history [committed]) dependent { recordedReport with request := none })
#guard !(reportMatchesHistory (⟨11, [committed, .handedOff handoff]⟩ : History Nat Nat Nat)
  dependent handedOffReport)
#guard !(reportMatchesHistory (history [.handedOff { handoff with destination := 11 }])
  dependent handedOffReport)
#guard !(reportMatchesHistory (history [.handedOff { handoff with messages := [immediate] }])
  dependent handedOffReport)

/-- 記録、引渡し、失敗返却、reconnect 成功、復旧引渡しを受理順に持つ履歴。 -/
def safeHistory : History Nat Nat Nat := history
  [committed, .handedOff handoff, .sendReturned 1 .failed,
   .operation .reconnectSucceeded, .handedOff handoff]

/-- 先行記録と reconnect 成功を含む、安全な引渡しの有限例。 -/
theorem safeTrace : HandoffsSafe safeHistory := by
  unfold HandoffsSafe
  decide

/-- 同じ履歴の引渡し・記録確定を根拠とする二つの報告の有限例。 -/
theorem supportedReports :
    reportMatchesHistory safeHistory dependent handedOffReport = true ∧
    reportMatchesHistory safeHistory dependent recordedReport = true := by
  decide

/-- 二つの報告を出す有限例は、引渡しと報告の安全性を共に満たす。 -/
theorem safeDelivery : DeliverySafety safeHistory
    (fun message report => message = dependent ∧
      (report = handedOffReport ∨ report = recordedReport)) := by
  constructor
  · exact safeTrace
  · intro message report h
    rcases h with ⟨rfl, h⟩
    rcases h with rfl | rfl
    · exact supportedReports.1
    · exact supportedReports.2

end Ensemble.Core.Wiring.InputDelivery.Checks
