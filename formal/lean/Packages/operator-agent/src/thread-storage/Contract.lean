/-! # スレッド保存の局所契約（#1205）

実装前の仮の責務パス。同期操作が返す単一の保存済み抽象状態を扱う。
成功は外部から与えられる保存完了観測を前提とし、次の読取りはその状態を参照する。
実受付、観測の真正性、物理 I/O・回収・実キュー・journal は未接続。
既読の操作入口は RunningRead であり、その保存は best effort で別に扱う。
-/
namespace ThreadStorageContract

inductive Author where
  | operator | assistant
  deriving DecidableEq, BEq, ReflBEq, LawfulBEq, Repr

inductive WriteMode where
  | manual | automatic
  deriving DecidableEq, BEq, Repr

structure Body where
  text : String
  metadata : Nat
  deriving DecidableEq, BEq, Repr

structure Entry where
  thread : Nat
  author : Author
  body : Body
  deriving DecidableEq, BEq, Repr

structure Thread where
  id : Nat
  definition : Nat
  archived : Bool
  deriving DecidableEq, BEq, Repr

/-- 唯一の保存済み抽象状態。general は別成分として常設する。 -/
structure State where
  generalDefinition : Nat
  threads : List Thread
  entries : List Entry
  readPositions : List (Nat × Nat)
  deriving DecidableEq, BEq, Repr

def general : Nat := 0
def initial (definition : Nat) : State := ⟨definition, [], [], []⟩

def findThread (s : State) (id : Nat) : Option Thread :=
  if id == general then some ⟨general, s.generalDefinition, false⟩
  else s.threads.find? (fun thread => thread.id == id)

def listed (s : State) : List Thread :=
  ⟨general, s.generalDefinition, false⟩ :: s.threads.filter (fun thread => !thread.archived)

def pull (s : State) (id : Nat) : List Entry :=
  s.entries.filter (fun entry => entry.thread == id)

/-- 四種の受付を同じ順序で処理する。mode によらず archive を拒否する。 -/
inductive Operation where
  | create (id definition : Nat)
  | redefine (id definition : Nat)
  | append (mode : WriteMode) (entry : Entry)
  | archive (id : Nat)
  deriving DecidableEq, BEq, Repr

inductive Rejection where
  | exists | missing | archived | generalForbidden
  deriving DecidableEq, BEq, Repr

inductive Result where
  | success | persistenceFailed | stopped | rejected (reason : Rejection)
  deriving DecidableEq, BEq, Repr

/-- 検証は保存の成否に先行する。理由付き拒否に保存成功は必要ない。 -/
def rejection (s : State) : Operation → Option Rejection
  | .create id _ => if (findThread s id).isSome then some .exists else none
  | .redefine id _ => if (findThread s id).isSome then none else some .missing
  | .archive id => if id == general then some .generalForbidden
      else if (findThread s id).isSome then none else some .missing
  | .append _ entry => match findThread s entry.thread with
      | none => some .missing
      | some thread => if thread.archived then some .archived else none

/-- 検証・保存成功後に反映する純粋な更新。単独の操作入口ではない。 -/
def applyChange (s : State) : Operation → State
  | .create id definition => { s with threads := s.threads ++ [⟨id, definition, false⟩] }
  | .redefine id definition =>
      if id == general then { s with generalDefinition := definition }
      else { s with threads := s.threads.map (fun thread =>
        if thread.id == id then { thread with definition := definition } else thread) }
  | .archive id => { s with threads := s.threads.map (fun thread =>
      if thread.id == id then { thread with archived := true } else thread) }
  | .append _ entry => { s with entries := s.entries ++ [entry] }

structure Volatile where
  lastPull : Option (Nat × List Entry)
  deriving DecidableEq, BEq, Repr

def emptyVolatile : Volatile := ⟨none⟩

structure Session where
  durable : State
  volatile : Volatile
  running : Bool
  deriving DecidableEq, BEq, Repr

/-- 一回の同期操作。persisted は完了した保存の外部観測であり、false は失敗を表す。 -/
def step (s : Session) (op : Operation) (persisted : Bool) : Session × Result :=
  if !s.running then (s, .stopped)
  else match rejection s.durable op with
    | some reason => (s, .rejected reason)
    | none => if persisted then ({ s with durable := applyChange s.durable op }, .success)
              else (s, .persistenceFailed)

def stop (s : Session) : Session :=
  if s.running then { s with running := false, volatile := emptyVolatile } else s

def restart (s : Session) : Session :=
  if !s.running then { s with running := true, volatile := emptyVolatile } else s

end ThreadStorageContract
