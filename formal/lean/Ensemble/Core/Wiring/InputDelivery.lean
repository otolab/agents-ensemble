/-! # conductor の席への入力：属性と履歴に基づく安全性

一つの conductor 配送対象について、入力の記録確定・引渡しと操作結果を一つの履歴に置く。
各引渡しは履歴の届け先と入力の属性に合い、直前の操作状態が送信可能で、
先行する引渡しの終結を要する（ADR 0104）。完全なモデル履歴を対象とする。
返却や resume による終結判明の実物との相関供給、履歴の完全性や実物への適合は証明しない。 -/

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

/-- 対象 send 自体の返却。unknown は返却済みだが結果が不明な場合である。
cancelled は interrupt の対象と照合済みの send の終わりであり、取消操作の返却ではない。
その因果の実物側の照合は、この値の供給境界であって証明しない。 -/
inductive SendResult where
  | succeeded | failed | unknown | cancelled
  deriving DecidableEq, BEq, Repr

/-- 制御操作の受理済み結果・相関済み報告と restart。取消操作の返却は send の終わりではない。
resume の失敗は reconnect の失敗とは別の観測である。 -/
inductive Operation where
  | cancelReturned | reconnectSucceeded | reconnectFailed | resumeFailed
  | availability (available : Bool) | restart
  deriving DecidableEq, BEq, Repr

/-- ADR 0099 の send 結果による更新。 -/
def afterSendResult (status : OperationStatus) : SendResult → OperationStatus
  | .succeeded => .succeeded
  | .failed | .unknown => .failed
  | .cancelled => status

/-- ADR 0099 の制御操作・報告と、受理済み resume 失敗による更新。 -/
def afterOperation (status : OperationStatus) : Operation → OperationStatus
  | .cancelReturned => status
  | .reconnectSucceeded | .availability true | .restart => .unknown
  | .reconnectFailed | .resumeFailed | .availability false => .failed

/-- succeeded / unknown は送信しうるが、成功を意味しない。 -/
def maySend (status : OperationStatus) : Bool := status != .failed

/-- 一回の引渡し。保留状態はその引渡し時点の観測である。 -/
structure Handoff (MessageId Seat Request : Type) where
  destination : Seat
  messages : List (Message MessageId Seat Request)
  holding : Bool
  deriving DecidableEq, BEq, Repr

/-- resume により対象ターンの終結とともに判明した記録の有無。 -/
inductive RecordedPresence where
  | present | absent
  deriving DecidableEq, BEq, Repr

/-- 対象引渡しは履歴中の位置（0 始まり）で参照する。
resumeResolved は resume による対象ターンの終結と記録有無の判明であり、
単なる記録の有無や汎用 resume 成功ではない。実物側での判明・相関供給は未証明。
制御操作の結果は受理済みであり、send の返却とは別に記録する。 -/
inductive Event (MessageId Seat Request : Type) where
  | recordCommitted (message : Message MessageId Seat Request)
  | handedOff (handoff : Handoff MessageId Seat Request)
  | sendReturned (handoffIndex : Nat) (result : SendResult)
  | resumeResolved (handoffIndex : Nat) (recorded : RecordedPresence)
  | operation (operation : Operation)
  deriving DecidableEq, BEq, Repr

/-- 一つの conductor 配送対象と、その対象に属する出来事の列。 -/
structure History (MessageId Seat Request : Type) where
  destination : Seat
  events : List (Event MessageId Seat Request)
  deriving DecidableEq, BEq, Repr

/-- 履歴から計算する状態。未終結は自由な入力ではなく引渡しの位置である。 -/
structure TraceState where
  nextIndex : Nat := 0
  outstanding : List Nat := []
  status : OperationStatus := .unknown
  deriving DecidableEq, BEq, Repr

/-- 先行する未終結の引渡しに一致する返却または resume 判明だけを受理する。
先着が終結させ、同じ対象への後着は状態を変えない。未来、引渡しでない位置、
既に終結した引渡しの参照も無視する。独立した操作結果は受理順に反映する。
複数の未終結も保持するので、不正な引渡しが先行する未終結を消さない。 -/
def traceState {MessageId Seat Request : Type}
    (events : List (Event MessageId Seat Request)) : TraceState :=
  events.foldl (fun state event =>
    let next := { state with nextIndex := state.nextIndex + 1 }
    match event with
    | .handedOff _ => { next with outstanding := state.nextIndex :: state.outstanding }
    | .sendReturned index result =>
        if state.outstanding.contains index then
          { next with outstanding := state.outstanding.erase index
                      status := afterSendResult state.status result }
        else next
    | .resumeResolved index _ =>
        if state.outstanding.contains index then
          { next with outstanding := state.outstanding.erase index }
        else next
    | .operation operation => { next with status := afterOperation state.status operation }
    | .recordCommitted _ => next) {}

/-- 操作結果を受理順に反映し、起動時には unknown とする。 -/
def operationStatus {MessageId Seat Request : Type}
    (events : List (Event MessageId Seat Request)) : OperationStatus :=
  (traceState events).status

/-- 指定した先行履歴に含まれる記録確定。 -/
def committedBefore {MessageId Seat Request : Type} :
    List (Event MessageId Seat Request) → List (Message MessageId Seat Request)
  | [] => []
  | .recordCommitted message :: rest => message :: committedBefore rest
  | _ :: rest => committedBefore rest

/-- 各引渡しの必要条件。直前の3状態と未終結の有無は独立に調べる。 -/
def handoffConditions {MessageId Seat Request : Type}
    [DecidableEq MessageId] [DecidableEq Seat] [DecidableEq Request]
    (destination : Seat) (before : List (Event MessageId Seat Request))
    (handoff : Handoff MessageId Seat Request) : Bool :=
  let r := requirements handoff.messages
  decide (handoff.destination = destination) && oneDestination destination handoff.messages &&
    (!handoff.holding || r.holdIndependent) && maySend (operationStatus before) &&
    (traceState before).outstanding.isEmpty &&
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

/-- 履歴の各引渡しが、席・属性・直前の操作状態と直列性の必要条件を満たす。 -/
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
