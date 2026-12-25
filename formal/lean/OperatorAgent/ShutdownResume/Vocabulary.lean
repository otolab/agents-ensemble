import OperatorAgent.Harness.Vocabulary

/-! # 停止・再開の境界語彙

親子の遷移を含まない。保存対象は別々に更新でき、一括保存や具体的な形式を表さない。
会話の履歴は論理的な列であり、Pi の ID・永続 schema を指定しない。 -/
namespace OperatorAgent.ShutdownResume

/-- 理想本体の二会話。現行 runner は一会話である。 -/
inductive Role where
  | operator | assistant
  deriving DecidableEq, Repr

/-- backend 会話とその履歴の抽象値。 -/
structure History where
  conversation : Nat
  branch : Nat
  messages : List Nat
  summaries : List Nat
  deriving DecidableEq, Repr

/-- 今回の保存結果。実際に残る古い記録の有無とは別。 -/
inductive SaveResult where
  | notAttempted | succeeded | failed
  deriving DecidableEq, Repr

/-- 正常停止の受付と活動停止、次回起動を分ける。 -/
inductive Phase where
  | running | stopping | stopped | starting
  deriving DecidableEq, Repr

/-- 会話ごとの process-local な観測。 -/
structure Local where
  loadedKey : Option Nat := none
  live : Option History := none
  saveResult : SaveResult := .notAttempted
  notice : Bool := false
  /-- この process の live に発行された既存 send の参照。保存材料ではない。 -/
  activeSend : Option Nat := none
  deriving DecidableEq, Repr

/-- 異なる保存対象。関数は論理的な内容であり、一括更新を意味しない。 -/
structure Durable where
  records : Nat → Option Nat
  transcripts : Nat → Option History
  assistantKey : Option Nat
  thread : Option Nat
  pendingReport : Option Nat

/-- 利用側の操作と記録の観測。Harness の論理履歴は含まない。 -/
structure Data where
  phase : Phase
  durable : Durable
  selected : Nat
  operator : Local
  assistant : Local
  threadRead : Option Nat
  replayed : Option Nat

/-- 会話ごとの一時状態を取り出す。 -/
def Data.get (s : Data) : Role → Local
  | .operator => s.operator
  | .assistant => s.assistant

/-- 一会話の一時状態を更新する。 -/
def Data.put (s : Data) (role : Role) (value : Local) : Data :=
  match role with
  | .operator => { s with operator := value }
  | .assistant => { s with assistant := value }

/-- 既存 send の発行と、その process の live との対応を一時的に観測する。 -/
def Data.startSend (s : Data) (role : Role) (ref : Nat) : Data :=
  s.put role { s.get role with activeSend := some ref }

/-- 返却対象と同じ局所 send の対応だけを消す。 -/
def Data.finishSend (s : Data) (role : Role) (ref : Nat) : Data :=
  if (s.get role).activeSend = some ref then s.put role { s.get role with activeSend := none } else s

/-- 同じ process の live に発行された send の成功だけを、その live に反映する。
停止後の復元や履歴値の一致から、旧 send と新 live の相関を作らない。 -/
def Data.reflectSuccess (s : Data) (role : Role) (ref : Nat) (before after : History) : Data :=
  if (s.get role).activeSend = some ref then
    let cur := s.get role
    let updated := if cur.live = some before then some after else cur.live
    s.put role { cur with activeSend := none, live := updated }
  else s

/-- 個別の保存対象の更新。これは一括保存操作ではない。 -/
def Data.modifyDurable (s : Data) (f : Durable → Durable) : Data :=
  { s with durable := f s.durable }

/-- 指定した会話 record の backend 参照。明示選択は record が存在する対象だけにする。 -/
def Data.key (s : Data) : Role → Option Nat
  | .operator => s.durable.records s.selected
  | .assistant => s.durable.assistantKey

/-- role に固定された、物理 ID ではない論理会話の同一性。 -/
def roleIdentity (operator assistant : Nat) : Role → Nat
  | .operator => operator
  | .assistant => assistant

/-- 参照があれば、その role の論理会話を指す。 -/
def keyMatches (key : Option Nat) (identity : Nat) : Prop :=
  key = none ∨ key = some identity

/-- live があれば、その role の論理会話である。 -/
def liveMatches (live : Option History) (identity : Nat) : Prop :=
  ∀ history, live = some history → history.conversation = identity

/-- 二つの論理会話は別で、存在する record・読取・live はその role に対応する。 -/
def Data.Aligned (s : Data) (operator assistant : Nat) : Prop :=
  operator ≠ assistant ∧
    keyMatches (s.key .operator) operator ∧ keyMatches (s.key .assistant) assistant ∧
    keyMatches s.operator.loadedKey operator ∧ keyMatches s.assistant.loadedKey assistant ∧
    liveMatches s.operator.live operator ∧ liveMatches s.assistant.live assistant

/-- 一時状態を捨て、別々の保存対象はそのまま残す。 -/
def Data.forget (s : Data) : Data :=
  { s with operator := {}, assistant := {}, threadRead := none, replayed := none }

/-- 一つの保存位置を更新する。 -/
def update (f : Nat → Option α) (key : Nat) (value : Option α) : Nat → Option α :=
  fun other => if other = key then value else f other

/-- この関心事の外向き出来事。内部の資源停止は silent としてのみ隠す。 -/
inductive Event where
  | inputAccepted (role : Role) (input : Nat)
  | turnStarted (role : Role) (send : Nat)
  | turnReturned (role : Role) (send : Nat) (result : OperatorAgent.Harness.SendResult)
  | stopAccepted | activitiesStopped | restart | running
  | recordRead (role : Role) (key : Nat)
  | readFailed (role : Role)
  | conversationResumed (role : Role) (history : History)
  | resumeFailed (role : Role)
  | flushSucceeded (role : Role) (history : History)
  | flushFailed (role : Role)
  | threadRead (state : Nat)
  | reportReplayed (report : Nat)
  | selectConversation (id : Nat)
  | selectFailed (id : Nat)
  | exitConversation
  | newConversation (id key : Nat) (history : History)
  | silent
  deriving DecidableEq, Repr

end OperatorAgent.ShutdownResume
