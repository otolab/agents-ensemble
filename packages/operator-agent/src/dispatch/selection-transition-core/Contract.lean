/-! # operator の局所的な候補優先選択

呼出側が既存の分岐別 filter / sort と一致判定を行って渡す位置列を扱う。
同じ候補が複数の列にあってよい。共通の全順序や数値の正規化を仮定しない。
位置は呼出し一回の候補配列に対する `Nat` で、TS の `number` は不正値を
表現できる。対応は有効な位置・boolean・tag の型付き射影に限る。
queue、候補構築、実参照、時計、latch、frozen retry、byte 制限、commit、
send と外部操作の成功はモデル化せず、TS / Lean の機械的同値性も主張しない。
-/
namespace OperatorSelectionContract

/-- 順序づけられた候補の位置と fallback 理由の射影。 -/
structure RankedCandidate where
  position : Nat
  aged : Bool
  normal : Bool
  deriving DecidableEq, BEq, Repr

/-- 外部が用意する分岐ごとの位置列と user / continuation 状態。 -/
structure Projection where
  readyUser : Bool
  focus : List Nat
  questions : List Nat
  continuation : List Nat
  continuationConsumed : Bool
  normal : List RankedCandidate
  fallback : List RankedCandidate
  deriving DecidableEq, BEq, Repr

/-- session 候補が選ばれた理由。 -/
inductive Reason where
  | focus | oq | continuation | agedIdle | normalFifo | idleFifo
  deriving DecidableEq, BEq, Repr

/-- user、候補なし、または選択位置と理由。 -/
inductive Decision where
  | none | user
  | candidate (position : Nat) (reason : Reason) (usedContinuation : Bool)
  deriving DecidableEq, BEq, Repr

/-- FIFO 系の理由は aging を優先して選ぶ。 -/
def fifoReason (candidate : RankedCandidate) : Reason :=
  if candidate.aged then .agedIdle else if candidate.normal then .normalFifo else .idleFifo

/-- user、focus、OQ、continuation、normal、fallback の順に分岐する。 -/
def selectPriority (input : Projection) : Decision :=
  if input.readyUser then .user
  else match input.focus.head? with
    | some position => .candidate position .focus false
    | none => match input.questions.head? with
      | some position => .candidate position .oq false
      | none => match (if input.continuationConsumed then none else input.continuation.head?) with
        | some position => .candidate position .continuation true
        | none => match input.normal.head? <|> input.fallback.head? with
          | some candidate => .candidate candidate.position (fifoReason candidate) false
          | none => .none

end OperatorSelectionContract
