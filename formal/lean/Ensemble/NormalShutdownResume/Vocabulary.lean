import External.Runtime.AgentBoundary

/-! # Ensemble の正常停止・再開の境界語彙

この語彙は親子の遷移を含まない。場、席、個別の所有資源、会話と実際に残った
記録を区別する。抽象識別子は実 provider の公開 ID や大域発番を指定しない。 -/
namespace Ensemble.NormalShutdownResume

/-- conductor と名前で区別される worker の席。 -/
inductive Seat where
  | conductor | worker (name : Nat)
  deriving DecidableEq, Repr

/-- 席に属する論理会話。provider の ID や保存形式ではない。 -/
structure Session where
  place : Nat
  seat : Seat
  conversation : Nat
  deriving DecidableEq, Repr

/-- 会話履歴。本文の値が同じことから会話や process の対応を推論しない。 -/
structure History where
  session : Session
  branch : Nat
  messages : List Nat
  summaries : List Nat
  deriving DecidableEq, Repr

/-- harness が所有しうる資源。worker の登録と ACP process の存在は異なる。 -/
inductive Resource where
  | conductor | worker (name : Nat) | monitor | child (id : Nat)
  deriving DecidableEq, Repr

/-- 未所有、稼働中、停止済みの所有資源を区別する。 -/
inductive ResourceState where
  | absent | running | stopped
  deriving DecidableEq, Repr

/-- 要求受付と資源停止完了、次の起動を区別する。 -/
inductive Phase where
  | running | stopping | stopped | starting
  deriving DecidableEq, Repr

/-- 個別の書込み結果。未実施と失敗、実際に残った記録は異なる。 -/
inductive SaveResult where
  | notAttempted | succeeded | failed
  deriving DecidableEq, Repr

/-- 対象 send の返却後に得た操作状態。 -/
inductive Previous where
  | unknown | succeeded | failed
  deriving DecidableEq, Repr

/-- 対象ターンの終結と同時に判明した記録の有無。 -/
inductive RecordedPresence where
  | present | absent
  deriving DecidableEq, Repr

/-- 対象 send 自体の返却。unknown は返却済みであり未観測とは異なる。 -/
inductive SendResult where
  | succeeded | failed | unknown
  deriving DecidableEq, Repr

/-- 実行中の process で同じ send と live を結ぶ局所観測。保存材料ではない。 -/
structure Local where
  live : Option History := none
  loaded : Option Session := none
  readHistory : Option History := none
  activeSend : Option Nat := none
  /-- 現 process の席ごとの局所 queue 観測。次 process の保存材料ではない。 -/
  queue : List Nat := []
  resumeFailed : Bool := false
  saveResult : SaveResult := .notAttempted
  deriving DecidableEq, Repr

/-- 復元失敗は live を作らず、失敗を局所的に可視化する。 -/
def Local.failedRestore (old : Local) : Local :=
  { resumeFailed := true, saveResult := old.saveResult }

/-- 発行時に固定される論理相関。次 process が読める保存材料ではない。 -/
structure Pending where
  ref : Nat
  before : History
  input : Nat

/-- Queue call に相関した prompt 観測。`call` は公開 provider ID ではない。 -/
structure ConductorObservation where
  call : Nat
  attempt : External.Runtime.AgentBoundary.PromptAttempt

/-- 保存対象は個別に更新され、同時書込みや一括原子性を意味しない。 -/
structure Durable where
  selected : Seat → Option Session
  transcripts : Session → Option History

/-- 資源と、席・保存対象の独立した観測。 -/
structure Data where
  place : Nat
  phase : Phase
  resources : Resource → ResourceState
  locals : Seat → Local
  durable : Durable

/-- 一つのキーだけを更新する。 -/
def update [DecidableEq α] (f : α → β) (key : α) (value : β) : α → β :=
  fun other => if other = key then value else f other

/-- 次 process の局所状態を捨てる。保存済み材料には触れない。 -/
def Data.forget (s : Data) : Data := { s with locals := fun _ => {} }

/-- 一席の参照と live が、席に属する同じ論理会話に対応する。 -/
def Data.alignedSeat (s : Data) (seat : Seat) : Prop :=
  (∀ session, s.durable.selected seat = some session → session.place = s.place ∧ session.seat = seat) ∧
  (∀ session, (s.locals seat).loaded = some session → session.seat = seat) ∧
  (∀ session, (s.locals seat).loaded = some session → s.durable.selected seat = some session) ∧
  (∀ history, (s.locals seat).readHistory = some history →
    (s.locals seat).loaded = some history.session) ∧
  (∀ history, (s.locals seat).live = some history → history.session.seat = seat) ∧
  (∀ history, (s.locals seat).live = some history →
    s.durable.selected seat = some history.session)

/-- 対象全席の record・読取・live と席の対応。 -/
def Data.Aligned (s : Data) : Prop := ∀ seat, s.alignedSeat seat

/-- 完了時点で所有している資源はすべて停止している。未所有は停止済みではない。 -/
def Data.allOwnedStopped (s : Data) : Prop :=
  ∀ r, s.resources r = .running → False

/-- 利用側に見える出来事。内部の個別資源停止も対象を明示する。 -/
inductive Event where
  | stopAccepted | resourceRegistered (resource : Resource) | resourceStarted (resource : Resource)
  | resourceStopped (resource : Resource) | activitiesStopped | restart | reconnectSucceeded
  | sendStarted (ref : Nat) | sendReturned (ref : Nat) (result : SendResult)
  | targetResolved (ref : Nat) (recorded : RecordedPresence)
  | flushSucceeded (seat : Seat) (history : History) | flushFailed (seat : Seat)
  | recordRead (seat : Seat) (session : Session)
  | conversationResumed (seat : Seat) (history : History)
  | resumeFailed (seat : Seat) | newConversation (seat : Seat) (history : History)
  | running
  deriving DecidableEq, Repr

end Ensemble.NormalShutdownResume
