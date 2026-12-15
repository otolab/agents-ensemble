/-! # スレッド保存の局所契約（#1205）

実装前の仮の責務パス。同期操作が返す単一の保存済み抽象状態を扱う。
成功は外部から与えられる保存完了観測を前提とし、次の読取りはその状態を参照する。
実受付、観測の真正性、物理 I/O・回収・実キュー・journal、ID の生成は未接続。
参照先の存在は保存時に検査せず、解決時に不存在を返す。既読の操作入口は RunningRead
であり、その保存は best effort で別に扱う。
-/
namespace ThreadStorageContract

/-- 投稿の主体。operator と assistant を区別する。 -/
inductive Author where
  | operator | assistant
  deriving DecidableEq, BEq, ReflBEq, LawfulBEq, Repr

/-- 手動・自動の追記経路。どちらも同じ archive 判定を受ける。 -/
inductive WriteMode where
  | manual | automatic
  deriving DecidableEq, BEq, Repr

/-- 本文と不透明な metadata。metadata の形式・意味は定めない。 -/
structure Body where
  text : String
  metadata : Nat
  deriving DecidableEq, BEq, Repr

/-- 投稿の抽象参照。ID の生成や実 ID との対応は扱わない。 -/
structure PostRef where
  thread : Nat
  entry : Nat
  deriving DecidableEq, BEq, Repr

/-- 呼出側指定のスレッド内 ID と任意の参照を持つ投稿。内容の解釈は扱わない。 -/
structure Entry where
  thread : Nat
  id : Nat
  author : Author
  body : Body
  ref : Option PostRef
  deriving DecidableEq, BEq, Repr

/-- general 以外のスレッドの抽象名・定義・archive 状態。 -/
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

/-- 常設スレッド general の抽象名。実際の ID 形式は定めない。 -/
def general : Nat := 0

/-- general のみが存在し、投稿と保存済み既読位置が空の初期状態。 -/
def initial (definition : Nat) : State := ⟨definition, [], [], []⟩

/-- 保存状態の純粋な検索。general は常に非 archive として返す。 -/
def findThread (s : State) (id : Nat) : Option Thread :=
  if id == general then some ⟨general, s.generalDefinition, false⟩
  else s.threads.find? (fun thread => thread.id == id)

/-- 保存状態の純粋な一覧。general と非 archive のスレッドを返す。 -/
def listed (s : State) : List Thread :=
  ⟨general, s.generalDefinition, false⟩ :: s.threads.filter (fun thread => !thread.archived)

/-- 指定スレッドの履歴を順に返す純粋な問い合わせ。存在確認や既読更新は行わない。 -/
def pull (s : State) (id : Nat) : List Entry :=
  s.entries.filter (fun entry => entry.thread == id)

/-- 保存済み履歴から投稿を解決する。archive 後も読め、不存在は none。 -/
def resolve (s : State) (ref : PostRef) : Option Entry :=
  s.entries.find? (fun entry => entry.thread == ref.thread && entry.id == ref.entry)

/-- 五種の受付を同じ順序で処理する。追記は mode によらず archive を拒否する。 -/
inductive Operation where
  | create (id definition : Nat)
  | redefine (id definition : Nat)
  | append (mode : WriteMode) (entry : Entry)
  | archive (id : Nat)
  | reopen (id : Nat)
  deriving DecidableEq, BEq, Repr

/-- 保存前の検証による理由付き拒否。重複・不存在・archive 済み・general 禁止を区別する。 -/
inductive Rejection where
  | exists | missing | archived | generalForbidden | duplicateEntry
  deriving DecidableEq, BEq, Repr

/-- 同期操作の結果。成功、保存失敗、停止中、検証による理由付き拒否を区別する。 -/
inductive Result where
  | success | persistenceFailed | stopped | rejected (reason : Rejection)
  deriving DecidableEq, BEq, Repr

/-- 検証は保存の成否に先行する。理由付き拒否に保存成功は必要ない。 -/
def rejection (s : State) : Operation → Option Rejection
  | .create id _ => if (findThread s id).isSome then some .exists else none
  | .redefine id _ => if (findThread s id).isSome then none else some .missing
  | .archive id => if id == general then some .generalForbidden
      else if (findThread s id).isSome then none else some .missing
  | .reopen id => if (findThread s id).isSome then none else some .missing
  | .append _ entry => match findThread s entry.thread with
      | none => some .missing
      | some thread => if thread.archived then some .archived
          else if (resolve s ⟨entry.thread, entry.id⟩).isSome then some .duplicateEntry else none

/-- 検証・保存成功後に反映する純粋な更新。単独の操作入口ではない。 -/
def applyChange (s : State) : Operation → State
  | .create id definition => { s with threads := s.threads ++ [⟨id, definition, false⟩] }
  | .redefine id definition =>
      if id == general then { s with generalDefinition := definition }
      else { s with threads := s.threads.map (fun thread =>
        if thread.id == id then { thread with definition := definition } else thread) }
  | .archive id => { s with threads := s.threads.map (fun thread =>
      if thread.id == id then { thread with archived := true } else thread) }
  | .reopen id => { s with threads := s.threads.map (fun thread =>
      if thread.id == id then { thread with archived := false } else thread) }
  | .append _ entry => { s with entries := s.entries ++ [entry] }

/-- このモデルが観測する一時状態。直近の pull のみを持ち、通知などは含まない。 -/
structure Volatile where
  lastPull : Option (Nat × List Entry)
  deriving DecidableEq, BEq, Repr

/-- このモデルの一時状態の初期値。 -/
def emptyVolatile : Volatile := ⟨none⟩

/-- 保存済み状態、一時状態、稼働状態をまとめた局所 session。 -/
structure Session where
  durable : State
  volatile : Volatile
  running : Bool
  deriving DecidableEq, BEq, Repr

/--
一回の同期操作。停止と検証拒否を先に判定し、有効な操作では `persisted` を保存完了の
外部観測とする。成功なら更新済みの唯一の保存状態を返し、直後の検索・pull はその状態を
参照する。保存失敗・停止・拒否は状態を変えない。物理 I/O や観測の真正性は示さない。
-/
def step (s : Session) (op : Operation) (persisted : Bool) : Session × Result :=
  if !s.running then (s, .stopped)
  else match rejection s.durable op with
    | some reason => (s, .rejected reason)
    | none => if persisted then ({ s with durable := applyChange s.durable op }, .success)
              else (s, .persistenceFailed)

/-- 稼働中なら保存状態を保って停止し、このモデルの一時状態を初期化する。 -/
def stop (s : Session) : Session :=
  if s.running then { s with running := false, volatile := emptyVolatile } else s

/-- 停止中なら保存状態を引き継いで再開し、このモデルの一時状態を初期化する。 -/
def restart (s : Session) : Session :=
  if !s.running then { s with running := true, volatile := emptyVolatile } else s

end ThreadStorageContract
