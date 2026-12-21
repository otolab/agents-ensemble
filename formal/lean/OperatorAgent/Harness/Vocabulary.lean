/-! # Harness の共有境界語彙

#1312。内部状態・発行政策・外部 Agent の実装には依存しない。
Nat の参照は論理 occurrence のラベルであり、実 ID の生成・寿命・相関の仕様ではない。
-/
namespace OperatorAgent.Harness

/-- Harness 自身の前回状態。send の未終結とは別。 -/
inductive Previous where
  | succeeded | failed | unknown
  deriving DecidableEq, Repr

/-- 対象 send の直接返却。unknown も返却済みの結果。 -/
inductive SendResult where
  | succeeded | failed | unknown | cancelled
  deriving DecidableEq, Repr

/-- resume で対象終結とともに判明した記録有無。 -/
inductive Recorded where
  | present | absent
  deriving DecidableEq, Repr

namespace Queue

/-- 一受付・呼出し・試行の論理参照。種類間の数値一致に意味はない。 -/
abbrev Ref := Nat

/-- 初回モデルで解釈しない内容・属性。意味判断を Harness に移さない。 -/
structure Message where
  content : Nat
  attributes : Nat
  deriving DecidableEq, Repr

/-- 対象固定制御の最小語彙。Esc と押し出し全体の selector 政策ではない。 -/
inductive ControlKind where
  | cancel | interrupt
  deriving DecidableEq, Repr

/-- 受付する要求。メッセージの同内容性と受付単位は別。 -/
inductive RequestBody where
  | message (value : Message)
  | control (target : Ref) (kind : ControlKind)
  | restartChoice
  deriving DecidableEq, Repr

/-- 代表操作だけの不変な印。対象 send は既存 control body に置く。 -/
inductive OperationMark where
  | unclassified | ordinary | escape
  | push (input : Ref)
  deriving DecidableEq, Repr

/-- 内容とは独立した受付単位。操作印は Agent コンテンツ/属性ではない。 -/
structure Request where
  ref : Ref
  body : RequestBody
  operation : OperationMark := .unclassified
  deriving DecidableEq, Repr

/-- 元受付単位を伴う、一つの Agent 側 Message の構成材料。個別 ack ではない。 -/
abbrev Batch := List Request

/-- Harness が出力する作用。出力は実 I/O・実発行・引渡しと異なる。 -/
inductive Effect where
  | accepted (request : Ref)
  | send (call : Ref) (batch : Batch)
  | control (attempt request target : Ref) (kind : ControlKind)
  | report (call request : Ref)
  | notifyHuman
  deriving DecidableEq, Repr

/-- 要求・内部決定・相関済み観測の論理入力。send 選択は機械内で扱い、
外部ポートに委ねない。生通知を選別するポートの政策でもない。 -/
inductive Input where
  | accept (request : Request)
  | prioritize (request : Ref)
  | send (call : Ref) (batch : Batch)
  | sendFor (operation call : Ref) (batch : Batch)
  | planControl (request : Ref)
  | withdraw (request : Ref)
  | issued (call : Ref)
  | handoff (call : Ref)
  | report (call request : Ref)
  | returned (call : Ref) (result : SendResult)
  | resumed (call : Ref) (recorded : Recorded)
  | control (attempt request : Ref)
  | controlReturned (attempt : Ref)
  | resumeFailed
  deriving DecidableEq, Repr

/-- 独立判断と操作指定判断を区別したまま send 入力を共用する。 -/
def IsSendInput (input : Input) (call : Ref) (batch : Batch) : Prop :=
  input = .send call batch ∨ ∃ operation, input = .sendFor operation call batch

/-- 境界から区別する対象終結の原因。resume は直接返却結果を捏造しない。 -/
inductive Ending where
  | returned (result : SendResult)
  | resumed (recorded : Recorded)
  deriving DecidableEq, Repr

end Queue
end OperatorAgent.Harness
