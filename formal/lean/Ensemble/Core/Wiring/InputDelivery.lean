/-! # conductor の席への入力：属性と履歴に基づく安全性

一つの conductor 配送対象について、入力の記録確定・引渡しと操作結果を一つの履歴に置く。
各引渡しは履歴の届け先と入力の属性に合い、直前の状態が送信可能であることを要する。
履歴には、その届け先・試行に相関して受理済みの操作結果だけが入る境界とする。
この境界は相関処理や実物への適合を証明しない。 -/

namespace Ensemble.Core.Wiring.InputDelivery

/-- 保留に従うか、保留中も候補になりうるか。 -/
inductive HoldTreatment where
  | deferDuringHold | eligibleDuringHold
  deriving DecidableEq, BEq, Repr

/-- 引渡し前に記録確定を求めるか。求めない場合も記録を禁止しない。 -/
inductive RecordRequirement where
  | beforeHandoff | noPrecondition
  deriving DecidableEq, BEq, Repr

/-- 入力の意味上の属性。経路、queue、lease や操作結果は含めない。 -/
structure Message (MessageId Seat Request : Type) where
  id : MessageId
  destination : Seat
  request : Option Request
  hold : HoldTreatment
  record : RecordRequirement
  deriving DecidableEq, BEq, Repr

/-- 入力の属性を一席への batch の要件に集める。 -/
structure Requirements (MessageId Seat Request : Type) where
  holdIndependent : Bool
  recordsBeforeHandoff : List (Message MessageId Seat Request)
  deriving DecidableEq, BEq, Repr

/-- 保留中の候補性と、引渡し前に記録を要する入力を合成する。 -/
def requirements {MessageId Seat Request : Type}
    (messages : List (Message MessageId Seat Request)) : Requirements MessageId Seat Request :=
  { holdIndependent := messages.all (fun m => m.hold == .eligibleDuringHold)
    recordsBeforeHandoff := messages.filter (fun m => m.record == .beforeHandoff) }

/-- batch は非空で、全入力が指定した席に向かう。 -/
def oneDestination {MessageId Seat Request : Type} [DecidableEq Seat]
    (destination : Seat) (messages : List (Message MessageId Seat Request)) : Bool :=
  !messages.isEmpty && messages.all (fun m => decide (m.destination = destination))

/-- 直前に受理した操作結果などの記録。backend の正常性ではない。 -/
inductive OperationStatus where
  | succeeded | failed | unknown
  deriving DecidableEq, BEq, Repr

/-- 受理された操作結果・相関済み報告と restart。 -/
inductive Operation where
  | sendSucceeded | sendFailed | sendUnknown | interruptCancelled
  | reconnectSucceeded | reconnectFailed | availability (available : Bool) | restart
  deriving DecidableEq, BEq, Repr

/-- ADR 0099 の更新。send の結果不明は状態の `failed` に記録する。 -/
def afterOperation (status : OperationStatus) : Operation → OperationStatus
  | .sendSucceeded => .succeeded
  | .sendFailed | .sendUnknown => .failed
  | .interruptCancelled => status
  | .reconnectSucceeded | .availability true | .restart => .unknown
  | .reconnectFailed | .availability false => .failed

/-- succeeded / unknown は送信しうるが、成功を意味しない。 -/
def maySend (status : OperationStatus) : Bool := status != .failed

/-- 一回の引渡し。保留状態はその引渡し時点の観測である。 -/
structure Handoff (MessageId Seat Request : Type) where
  destination : Seat
  messages : List (Message MessageId Seat Request)
  holding : Bool
  deriving DecidableEq, BEq, Repr

/-- 記録確定、引渡し、受理された操作結果を受理順に並べる。 -/
inductive Event (MessageId Seat Request : Type) where
  | recordCommitted (message : Message MessageId Seat Request)
  | handedOff (handoff : Handoff MessageId Seat Request)
  | operation (operation : Operation)
  deriving DecidableEq, BEq, Repr

/-- 一つの conductor 配送対象と、その対象に属する出来事の列。 -/
structure History (MessageId Seat Request : Type) where
  destination : Seat
  events : List (Event MessageId Seat Request)
  deriving DecidableEq, BEq, Repr

/-- 操作結果を受理順に反映し、起動時には unknown とする。 -/
def operationStatus {MessageId Seat Request : Type}
    (events : List (Event MessageId Seat Request)) : OperationStatus :=
  events.foldl (fun status event => match event with
    | .operation operation => afterOperation status operation
    | _ => status) .unknown

/-- 指定した先行履歴に含まれる記録確定。 -/
def committedBefore {MessageId Seat Request : Type} :
    List (Event MessageId Seat Request) → List (Message MessageId Seat Request)
  | [] => []
  | .recordCommitted message :: rest => message :: committedBefore rest
  | _ :: rest => committedBefore rest

/-- 各引渡しの必要条件。停止理由は保留と操作状態、先行記録は別の安全条件。 -/
def handoffConditions {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (destination : Seat) (before : List (Event MessageId Seat Request))
    (handoff : Handoff MessageId Seat Request) : Bool :=
  let r := requirements handoff.messages
  decide (handoff.destination = destination) && oneDestination destination handoff.messages &&
    (!handoff.holding || r.holdIndependent) && maySend (operationStatus before) &&
    r.recordsBeforeHandoff.all (fun message =>
      (committedBefore before).any (fun recorded => decide (recorded = message)))

/-- 各引渡しを、その履歴の届け先と引渡し直前の出来事に照らす。 -/
def checkHandoffs {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (destination : Seat) (before : List (Event MessageId Seat Request)) :
    List (Event MessageId Seat Request) → Bool
  | [] => true
  | event :: rest =>
      (match event with
       | .handedOff handoff => handoffConditions destination before handoff
       | _ => true) && checkHandoffs destination (before ++ [event]) rest

/-- 履歴の各引渡しが、席・属性・直前の操作状態に関する必要条件を満たす。 -/
def HandoffsSafe {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (history : History MessageId Seat Request) : Prop :=
  checkHandoffs history.destination [] history.events = true

/-- 同じ履歴の出来事に結び付けられる報告。 -/
inductive ReportKind where
  | handedOff | recorded
  deriving DecidableEq, BEq, Repr

/-- 報告は対象の入力、席、対応要求を明示する。 -/
structure Report (MessageId Seat Request : Type) where
  message : MessageId
  destination : Seat
  request : Option Request
  kind : ReportKind
  deriving DecidableEq, BEq, Repr

/-- 報告が同じ入力・席・要求の履歴上の引渡しまたは記録確定に対応する。 -/
def reportMatchesHistory {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (history : History MessageId Seat Request) (message : Message MessageId Seat Request)
    (report : Report MessageId Seat Request) : Bool :=
  decide (message.destination = history.destination) && decide (report.message = message.id) &&
    decide (report.destination = history.destination) && decide (report.request = message.request) &&
    history.events.any (fun event => match event, report.kind with
      | .recordCommitted recorded, .recorded => decide (recorded = message)
      | .handedOff handoff, .handedOff =>
          decide (handoff.destination = history.destination) &&
            handoff.messages.any (fun member => decide (member = message))
      | _, _ => false)

/-- 出した報告のそれぞれに、対応する履歴の出来事を求める。 -/
def ReportsSupported {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (history : History MessageId Seat Request)
    (reported : Message MessageId Seat Request → Report MessageId Seat Request → Prop) : Prop :=
  ∀ message report, reported message report → reportMatchesHistory history message report = true

/-- 引渡しの必要条件と、出した報告の根拠を併せた安全性。 -/
def DeliverySafety {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (history : History MessageId Seat Request)
    (reported : Message MessageId Seat Request → Report MessageId Seat Request → Prop) : Prop :=
  HandoffsSafe history ∧ ReportsSupported history reported

end Ensemble.Core.Wiring.InputDelivery
