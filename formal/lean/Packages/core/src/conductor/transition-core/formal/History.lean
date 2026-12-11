import «core».src.conductor.«transition-core».formal.InboxBudget
import Ensemble.Vocabulary

/-! # 正規受理から得た部分的な履歴

未知の属性は空や「なし」と区別する。初期化以前の履歴、durability、restart 越しの
freshness、ID 再使用の拒否は含まない。`current` はこの owner が受理した局所 lease の
位置であり generation ではない。 -/
namespace ConductorTransitionContract.History
open ConductorTransitionContract.InboxBudget

/-- 未知と、既知の値（空や `none` を含む）を区別する。 -/
inductive Knowledge (α : Type) where
  | unknown | known (value : α)
  deriving BEq, DecidableEq

/-- 通常 send と inbox で受け取った結果を区別する。 -/
inductive Result where
  | normal (value : Ensemble.Vocabulary.SendResult)
  | inbox (value : Outcome)
  deriving BEq, DecidableEq

/-- 一つの attempt について正規受理から分かる部分事実。未知の属性を補わない。 -/
structure AttemptFact (Id : Type) where
  id : Id
  batch : Knowledge (BatchKey Id) := .unknown
  members : Knowledge (List Id) := .unknown
  kinds : Knowledge (List Ensemble.Vocabulary.ItemKind) := .unknown
  origin : Knowledge Origin := .unknown
  source : Knowledge (Option Id) := .unknown
  leaseAccepted : Bool := false
  invocationObserved : Bool := false
  preTransientObserved : Bool := false
  deriving BEq, DecidableEq

/-- 受理された結果と、対応する部分 attempt entry の任意 index。 -/
structure ResultFact (Id : Type) where
  id : Id
  attemptIndex : Option Nat
  result : Result
  deriving BEq, DecidableEq

/-- 受理された restore 入力の射影。永続保存や過去の開始を意味しない。 -/
structure RestoreFact (Id : Type) where
  items : List (Item Id)
  batches : List (Restored Id)
  hold : Bool
  deriving BEq, DecidableEq

/-- 明示 reconnect の要求受理と、その後に分かった結果。 -/
structure ReconnectFact (Id : Type) where
  id : Id
  requestAccepted : Bool := false
  result : Knowledge Bool := .unknown
  deriving BEq, DecidableEq

/-- 正規受理後の部分履歴と局所 seen ID。初期化以前の全履歴ではない。 -/
structure State (Id : Type) where
  attempts : List (AttemptFact Id) := []
  results : List (ResultFact Id) := []
  /-- 因果確認済みの中断は failed / unknown の結果に読み替えない。 -/
  interruptions : List (BatchKey Id × Id × Nat) := []
  current : Option Nat := none
  reconnects : List (ReconnectFact Id) := []
  currentReconnect : Option Nat := none
  seen : List Id := []
  selected : List (BatchKey Id × List Id) := []
  restored : Option (RestoreFact Id) := none
  ackResults : List (BatchKey Id × List Id × Bool) := []
  discardRequests : List (BatchKey Id × List Id × Reason) := []
  discardResults : List (BatchKey Id × List Id × Reason × Bool) := []
  availabilityUpdates : List Bool := []
  deriving BEq, DecidableEq

/-- 同じ ID があれば列を保ち、なければ末尾に追加する。再使用は拒否しない。 -/
def remember {Id : Type} [BEq Id] (xs : List Id) (id : Id) : List Id :=
  if xs.contains id then xs else xs ++ [id]

/-- caller が与えた部分 attempt を追加し、局所 current と seen を更新する。 -/
def start {Id : Type} [BEq Id] (s : State Id) (fact : AttemptFact Id) : State Id :=
  { s with
    attempts := s.attempts ++ [fact]
    current := some s.attempts.length
    seen := remember s.seen fact.id }

/-- 指定位置の要素だけを変換し、範囲外なら列をそのまま返す。 -/
def modifyAt {α : Type} (xs : List α) (n : Nat) (f : α → α) : List α :=
  match xs, n with
  | [], _ => []
  | x :: xs, 0 => f x :: xs
  | x :: xs, n + 1 => x :: modifyAt xs n f

/-- current が指す entry の ID と batch 知識が指定値に一致するかを調べる。 -/
def matchesCurrent {Id : Type} [BEq Id] (s : State Id) (id : Id) (batch : Knowledge (BatchKey Id)) : Bool :=
  s.current.any fun n => (s.attempts[n]?).any fun fact => fact.id == id && fact.batch == batch

/-- current の attempt entry があれば更新し、なければ state を保つ。 -/
def updateCurrent {Id : Type} (s : State Id) (f : AttemptFact Id → AttemptFact Id) : State Id :=
  match s.current with
  | none => s
  | some n => { s with attempts := modifyAt s.attempts n f }

/-- 与えられた旧 state 等に履歴の対応がない場合、受理前 view の事実だけ記録する。 -/
def ensureInbox {Id : Type} [BEq Id] (s : State Id) (b : Batch Id) (a : Attempt Id) : State Id :=
  let isMatch := s.current.any fun n => (s.attempts[n]?).any fun fact =>
    fact.id == a.id && fact.batch == .known b.id && fact.members == .known b.items &&
      fact.origin == .known a.origin
  if isMatch then s else
    start s { id := a.id, batch := .known b.id, members := .known b.items, origin := .known a.origin }

/-- 通常 send に対応する current がなければ、ID だけ既知の部分 entry を作る。 -/
def ensureNormal {Id : Type} [BEq Id] (s : State Id) (id : Id) : State Id :=
  if matchesCurrent s id .unknown then s else start s { id := id }

/-- 正規 matching 通常 send の開始観測を対応 entry に記録する。 -/
def normalInvoked {Id : Type} [BEq Id] (s : State Id) (id : Id) : State Id :=
  updateCurrent (ensureNormal s id) fun a => { a with invocationObserved := true }

/-- 正規 matching 通常 send の結果を追加し、局所 current を解除する。 -/
def normalResult {Id : Type} [BEq Id] (s : State Id) (id : Id)
    (result : Ensemble.Vocabulary.SendResult) : State Id :=
  let next := ensureNormal s id
  { next with results := next.results ++ [⟨id, next.current, .normal result⟩], current := none }

/-- 直近結果は唯一の result 列から導出する。 -/
def lastResult {Id : Type} (s : State Id) : Option (Id × Ensemble.Vocabulary.SendResult) :=
  s.results.getLast?.map fun fact =>
    (fact.id, match fact.result with
      | .normal result => result
      | .inbox .finished => .completed
      | .inbox .failed => .failed
      | .inbox .unknown => .unknown
      | .inbox .explicitFailure => .failed)

/-- 正規 reconnect 要求受理の caller ID を記録し、局所 current と seen に反映する。 -/
def reconnect {Id : Type} [BEq Id] (s : State Id) (id : Id) : State Id :=
  { s with
    seen := remember s.seen id
    reconnects := s.reconnects ++ [{ id := id, requestAccepted := true }]
    currentReconnect := some s.reconnects.length }

/-- 受理済み reconnect 結果を記録し、対応履歴がなければ部分 entry を追加する。 -/
def reconnectResult {Id : Type} [BEq Id] (s : State Id) (id : Id) (success : Bool) : State Id :=
  let isMatch := s.currentReconnect.any fun n => (s.reconnects[n]?).any fun fact => fact.id == id
  let entries := if isMatch then
      match s.currentReconnect with
      | some n => modifyAt s.reconnects n fun fact => { fact with result := .known success }
      | none => s.reconnects
    else s.reconnects ++ [{ id := id, result := .known success }]
  { s with seen := remember s.seen id, reconnects := entries, currentReconnect := none }

/-- 外側 gate 後の内側 receipt だけを渡す。request や candidate から外部成功を作らない。 -/
def applyInbox {Id : Type} [BEq Id] (s : State Id) (receipt : Option (Accepted Id)) : State Id :=
  match receipt with
  | none | some (.size _ _) => s
  | some (.select id ids) => { s with selected := s.selected ++ [(id, ids)] }
  | some (.restore items batches hold) =>
      { s with restored := some ⟨items, batches, hold⟩, current := none }
  | some (.start b id origin) =>
      start s { id := id, batch := .known b.id, members := .known b.items,
                origin := .known origin, leaseAccepted := true }
  | some (.invoked b a) =>
      updateCurrent (ensureInbox s b a) fun entry => { entry with invocationObserved := true }
  | some (.preTransient b a) =>
      let next := updateCurrent (ensureInbox s b a) fun entry => { entry with preTransientObserved := true }
      { next with current := none }
  | some (.result b a result) =>
      let next := ensureInbox s b a
      let fact := if b.id.scope == .normal then Result.normal (match result with
        | .finished => .completed | .failed | .explicitFailure => .failed | .unknown => .unknown)
        else Result.inbox result
      { next with results := next.results ++ [⟨a.id, next.current, fact⟩], current := none }
  | some (.interruptConfirmed b a generation) =>
      let next := ensureInbox s b a
      { next with interruptions := next.interruptions ++ [(b.id, a.id, generation)], current := none }
  | some (.ack b committed) =>
      { s with ackResults := s.ackResults ++ [(b.id, b.items, committed)] }
  | some (.discardRequested b reason) =>
      { s with discardRequests := s.discardRequests ++ [(b.id, b.items, reason)] }
  | some (.discard b reason committed) =>
      { s with discardResults := s.discardResults ++ [(b.id, b.items, reason, committed)] }

/-- 受理された lease の caller ID は局所 seen に入る。全履歴 freshness ではない。 -/
theorem start_seen {Id : Type} [BEq Id] [LawfulBEq Id] (s : State Id) (fact : AttemptFact Id) :
    fact.id ∈ (start s fact).seen := by
  simp only [start, remember]
  split
  · rename_i h
    exact List.contains_iff_mem.mp h
  · simp

/-- 一時 receipt の拒否は履歴を変えない。 -/
theorem rejected_preserves {Id : Type} [BEq Id] (s : State Id) :
    applyInbox s none = s := rfl

/-- 要求受理だけでは invocation も result も生じない。 -/
theorem start_records_request_only {Id : Type} [BEq Id] (s : State Id)
    (id : Id) (b : Batch Id) (origin : Origin) :
    applyInbox s (some (.start b id origin)) =
      start s { id := id, batch := .known b.id, members := .known b.items,
                origin := .known origin, leaseAccepted := true } := rfl

/-- accepted result は ack commit ではない。 -/
theorem result_preserves_ackResults {Id : Type} [BEq Id] (s : State Id)
    (b : Batch Id) (a : Attempt Id) (outcome : Outcome) :
    (applyInbox s (some (.result b a outcome))).ackResults = s.ackResults := by
  simp only [applyInbox]
  unfold ensureInbox
  dsimp only
  split <;> rfl

end ConductorTransitionContract.History
