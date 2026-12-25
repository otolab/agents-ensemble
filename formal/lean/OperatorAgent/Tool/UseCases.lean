import OperatorAgent.Tool.Interface

/-! # 同じTool形式へ最初から当てる二つの意味

論理資源の操作と結果の条件を閉じて定義する。具体Thread/Workerからの射影・
充足は未接続。ここで論理資源を定義したことは実Module往復の証拠ではない。
-/
namespace OperatorAgent.Tool.UseCases
open External.Runtime.ToolProtocol

namespace Thread
/-- 非noteも落とさない論理Entry。著者は設定、対象/本文はAgentの実引数。 -/
structure Entry where
  author : Nat
  target : Nat
  note : Option Nat
  deriving DecidableEq
/-- 投稿の意味。著者を結果から選ばない。 -/
structure Operation where
  author : Nat
  target : Nat
  body : Nat
/-- 投稿したその完全Entry。 -/
def Operation.entry (op : Operation) : Entry := ⟨op.author, op.target, some op.body⟩
/-- 論理的な投稿資源の事象。元AgentのRuntimeを含まない。 -/
inductive Action where
  | append (entry : Entry)
/-- この論理操作はそのEntry一個を新規追加する。拒否等を成功に分類しない。 -/
def resource : Resource := ⟨List Entry, Action, fun before action after =>
  match action with | .append entry => after = before ++ [entry]⟩
/-- 成功Ackの対応位置。符号化の単射は要求しない。 -/
structure Ack where
  position : Nat
/-- その実appendと追加位置を操作成立/根拠の両方に使う。 -/
def appended (op : Operation) (position : Nat) {before after : resource.State}
    (move : Move resource before after) : Prop :=
  move.event = some (.append op.entry) ∧ position = before.length
/-- 投稿成功のみを意味するTool。成立時に同じ段でAck根拠を得られる。 -/
def specification : Specification where
  Operation := Operation
  Started := Nat
  Evidence := Nat
  Result := Ack
  resource := resource
  establishes _ op position {_ _} move := appended op position move
  grounds _ op position evidence {_ _} move := evidence = position ∧ appended op position move
  means _ evidence result := result.position = evidence
  encode _ := 1
/-- 論理viewとは別型の私的carrier。具体実現の内容を約束しない。 -/
structure Private where
  logical : View specification
/-- 新規追加の条件は旧同値Entryの所属だけでは満たせない。 -/
theorem actual_append {before after : List Entry} {move : Move resource before after}
    (run : appended op position move) :
    after = before ++ [op.entry] ∧ position = before.length := by
  have actual := move.actual
  rw [run.1] at actual
  exact ⟨actual, run.2⟩
/-- 成功Ackは固定の意味を持ち、Assistant進行を条件にしない。 -/
theorem ack_meaning (meaning : specification.means op evidence result) :
    result.position = evidence ∧ specification.encode result = 1 := ⟨meaning, rfl⟩
end Thread

namespace Worker
/-- 明示依頼の受付参照と本文。参照を実呼出しキーと混同しない。 -/
structure Message where
  reference : Nat
  body : Nat
  deriving DecidableEq
/-- kind/bodyは実引数、referenceは固定接続の私的受付相関。 -/
structure Operation where
  kind : Nat
  body : Nat
  reference : Nat
/-- 実Batchが含まなければならないその依頼。 -/
def Operation.message (op : Operation) : Message := ⟨op.reference, op.body⟩
/-- 選択した実呼出しのキーとBatch。未来の応答を含まない。 -/
structure Started where
  key : Nat
  batch : List Message
/-- 論理的な呼出し記録。具体Receiptではなくprovidedの意味を残す。 -/
structure Record where
  kind : Nat
  batch : List Message
  provided : Option (Nat × Nat) := none
/-- 提示occurrenceと実provided値/理由。理由を正常stopへ制限しない。 -/
structure Evidence where
  key : Nat
  value : Nat
  reason : Nat
  position : Nat
/-- Worker結果は応答本文であって受付ackではない。 -/
structure Reply where
  value : Nat
/-- 論理資源の実issue/提供記録/提示を区別する。 -/
inductive Action where
  | issue (key kind : Nat) (batch : List Message)
  | supply (key value reason : Nat)
  | present (key value reason position : Nat)
/-- 一つのキーだけ更新する論理記録。別のModule状態は保持しない。 -/
def put (s : Nat → Option Record) (key : Nat) (record : Record) : Nat → Option Record :=
  fun other => if other = key then some record else s other
/-- 提供前の実issue、後の記録、同じ記録を使う実提示の合法関係。 -/
inductive Step : (Nat → Option Record) → Action → (Nat → Option Record) → Prop where
  | issue (s key kind batch) (fresh : s key = none) :
      Step s (.issue key kind batch) (put s key ⟨kind, batch, none⟩)
  | supply (s key record value reason) (known : s key = some record) (empty : record.provided = none) :
      Step s (.supply key value reason) (put s key { record with provided := some (value, reason) })
  | present (s key record value reason position) (known : s key = some record)
      (provided : record.provided = some (value, reason)) : Step s (.present key value reason position) s
/-- 相手のpolicy/rules/Provisionやcallerの型を前提にしない論理資源。 -/
def resource : Resource := ⟨Nat → Option Record, Action, Step⟩
/-- 依頼を含むその実issue。成立から将来providedを要求しない。 -/
def issued (op : Operation) (started : Started) {before after : resource.State}
    (move : Move resource before after) : Prop :=
  move.event = some (.issue started.key op.kind started.batch) ∧ op.message ∈ started.batch
/-- 選択したキー/Batchのprovided記録による、その実提示だけを根拠にする。 -/
def shown (op : Operation) (started : Started) (evidence : Evidence)
    {before after : resource.State} (move : Move resource before after) : Prop :=
  evidence.key = started.key ∧
  move.event = some (.present started.key evidence.value evidence.reason evidence.position) ∧
  ∃ record, before started.key = some record ∧ record.kind = op.kind ∧
    record.batch = started.batch ∧ record.provided = some (evidence.value, evidence.reason)
/-- Workerの意味を同じSpecificationへ当てる。選別getterは具体実現の義務。 -/
def specification : Specification where
  Operation := Operation
  Started := Started
  Evidence := Evidence
  Result := Reply
  resource := resource
  establishes _ op started {_ _} move := issued op started move
  grounds _ op started evidence {_ _} move := shown op started evidence move
  means _ evidence result := result.value = evidence.value
  encode result := result.value
/-- Threadとは異なる私的carrier。候補値を取得しても論理根拠はまだなくてよい。 -/
structure Private where
  logical : View specification
  candidate : Option (Nat × Nat) := none
/-- 根拠は当該キー/Batchの提供応答であり、単なる同Workerの値ではない。 -/
theorem shown_provided {before after : resource.State} {move : Move resource before after}
    (source : shown op started evidence move) :
    evidence.key = started.key ∧ ∃ record, before started.key = some record ∧
      record.batch = started.batch ∧ record.provided = some (evidence.value, evidence.reason) := by
  obtain ⟨key, _, record, known, _, batch, provided⟩ := source
  exact ⟨key, record, known, batch, provided⟩
/-- 結果変換はその応答本文を保ち、入力別の意味的達成を追加しない。 -/
theorem reply_meaning (meaning : specification.means op evidence result) :
    specification.encode result = evidence.value := meaning
end Worker
end OperatorAgent.Tool.UseCases
