import External.Runtime.AgentBoundary

/-! # Agent session の理想的な流れ（#1213）

ensemble が Agent に求める、送信から履歴取得・再開までの理想モデル。入力を確定列に
追加してから LLM のターンを始め、assistant・tool の message を同じ列に蓄積する。
この列を読むことが `ensemble session` 等の履歴表示の基礎になる。Pi の内部構造や
API を規定せず、実装がこのモデルに適合することも証明しない。

失敗時は、理想モデル内で入力の確定前なら今回の入力は追加されず、確定後なら abort /
reject でも確定済み prefix を保持する。現実にその段階を常に識別できること、保存障害時に
未保存なら未処理であること、物理的な crash durability や再送・重複排除は要求しない。
-/
namespace External.Runtime.AgentSession

open External.Runtime.AgentBoundary

/-- 取得する session と、その中で選択された branch の抽象識別。Pi の公開 ID ではない。 -/
structure Selection where
  session : Nat
  branch : Nat
  deriving DecidableEq, BEq, Repr

/-- model context の項目。summary は要約記録から作られた context であり、
永続 message 列の要素や通常の assistant message と混同しない。external は system
prompt 等の列外の入力。内容や生成元の API は定めない。 -/
inductive ContextItem where
  | message (value : Nat) | edited (source value : Nat)
  | summary (value : Nat) | external (value : Nat)
  deriving DecidableEq, BEq, Repr

/-- 一つの prompt の理想的な段階。toolPending は tool 呼出し後・結果前。
注入や extension の独立操作はこの局所的な流れに含めない。 -/
inductive Phase where
  | idle | awaitingInput (input : Nat) | inputSaved (input : Nat)
  | running (input : Nat) | toolPending (input : Nat)
  deriving DecidableEq, BEq, Repr

/-- 選択された branch の session。messages は #1210 と同じ論理永続 message 列であり、
値の重複を許す。summaries は確定した compaction 要約の記録で、message 列とは別。
context は現在のターンで model に渡す・渡した内容であり、生成済みの途中 message も
含む。永続列とは別である。管理 entry は扱わない。 -/
structure State where
  selection : Selection
  messages : List Nat
  summaries : List Nat
  phase : Phase
  context : List ContextItem
  deriving DecidableEq, BEq, Repr

/-- 列からの項目は確定 message、編集はその元の message、要約は保存済みの要約を
参照する。実行時の外部項目は列から導かない。これは理想モデルの内容の関係であり、
接続面が各項目の出所を報告する API や、一意な call 相関を要求するものではない。 -/
def contextFrom (messages summaries : List Nat) (context : List ContextItem) : Bool :=
  context.all fun item => match item with
    | .message value => messages.contains value
    | .edited source _ => messages.contains source
    | .summary value => summaries.contains value
    | .external _ => true

/-- 通常の送信、保存、ターン、tool、応答と、停止・context 変更の抽象操作。
message の Nat は #1210 と同じ抽象値で、本文や call ID の一意性は要求しない。
abort は取消要求ではなく対象 prompt が終了する時点を表し、中断応答があれば先に
assistant として追加する。reject も当該 prompt の決着を表す。 -/
inductive Action where
  | send (input : Nat) | saveInput | start (context : List ContextItem)
  | assistant (message : Nat) | callTool (message : Nat) | toolResult (message : Nat)
  | finish (message : Nat) | abort | reject
  | retry (context : List ContextItem) | compact (summary : Nat) (context : List ContextItem)
  deriving DecidableEq, BEq, Repr

/-- 理想的な一操作。入力確定前はターンを始めず、入力を含む context で開始する。
tool 呼出しと結果も message として記録する。retry と compaction は確定 message を
消さず context を変える。abort / reject はその時点の確定済み列を保つ。
これは現実のすべての例外経路や、tool の外部副作用を表す状態機械ではない。 -/
def step (s : State) (action : Action) : Option State :=
  match s.phase, action with
  | .idle, .send input => some { s with phase := .awaitingInput input }
  | .awaitingInput input, .saveInput =>
      some { s with messages := s.messages ++ [input], phase := .inputSaved input }
  | .inputSaved input, .start context =>
      if context.contains (.message input) && contextFrom s.messages s.summaries context then
        some { s with phase := .running input, context := context }
      else none
  | .running input, .assistant message =>
      some { s with messages := s.messages ++ [message],
                    context := s.context ++ [.message message], phase := .running input }
  | .running input, .callTool message =>
      some { s with messages := s.messages ++ [message],
                    context := s.context ++ [.message message], phase := .toolPending input }
  | .toolPending input, .toolResult message =>
      some { s with messages := s.messages ++ [message],
                    context := s.context ++ [.message message], phase := .running input }
  | .running _, .finish message =>
      some { s with messages := s.messages ++ [message],
                    context := s.context ++ [.message message], phase := .idle }
  | .running input, .retry context =>
      if contextFrom s.messages s.summaries context then
        some { s with phase := .running input, context := context }
      else none
  | .running input, .compact summary context =>
      if contextFrom s.messages (s.summaries ++ [summary]) context then
        some { s with summaries := s.summaries ++ [summary], phase := .running input, context := context }
      else none
  | .awaitingInput _, .abort | .awaitingInput _, .reject
  | .inputSaved _, .abort | .inputSaved _, .reject
  | .running _, .abort | .running _, .reject
  | .toolPending _, .abort | .toolPending _, .reject => some { s with phase := .idle }
  | _, _ => none

/-- 一続きの有限操作。無効な段階では停止し、成功を捏造しない。 -/
def run (s : State) : List Action → Option State
  | [] => some s
  | action :: rest => do
      let next ← step s action
      run next rest

/-- 対象の選択が一致し、完全に読み取れるなら全 message を返す理想の取得。
不一致や読取不能は none で、実在する空列 some [] と異なる。readable は対象の存在と
完全な読取可能性を表す環境の条件であり、実際の障害判定や取得の成功を証明しない。 -/
def readMessages (s : State) (requested : Selection) (readable : Bool) : Option (List Nat) :=
  if !readable then none else if requested = s.selection then some s.messages else none

/-- 停止前と同じ session・選択 branch を介在変更なく開き直す理想的な再開。
確定 message と要約は保持し、進行中の段階と一時 context は持ち越さない。
存在・完全読取・再開に障害がない条件下の操作であり、現実の I/O 成功は保証しない。 -/
def resume (s : State) : State :=
  { s with phase := .idle, context := [] }

/-- #1210 の prompt と同じ session・branch の呼出し前・決着時の列を接続する。
追加の相関 API は要求せず、注入等が同じ列に追記される可能性を排除しない。 -/
structure PromptHistory where
  prompt : PromptAttempt
  before : State
  settlement : State

/-- 元の契約と理想モデルの列を同一のものとして扱う。新規の保存条件で成功を定義しない。 -/
def PromptHistorySpec (h : PromptHistory) : Prop :=
  PromptSpec h.prompt ∧ h.before.selection = h.settlement.selection ∧
    h.prompt.before = h.before.messages ∧ h.prompt.atSettlement = h.settlement.messages

end External.Runtime.AgentSession
