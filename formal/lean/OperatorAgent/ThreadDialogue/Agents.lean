import OperatorAgent.ThreadDialogue.Model

/-! # 独立した二つの Agent と外部の共有スレッド（#1188 草案）

operator と assistant は各々独立した会話履歴を持つ LLM Agent(+harness) で、共通の
骨格を持ちうる。operator はユーザー対話とスレッド操作、assistant は外部イベントと
スレッド内容の整理・記録および conductor への送信を担う。共有スレッドはどちらの
LLM 履歴でもなく、両 Agent の外部の媒体である。別 OS process は要求しない。

この小さな view は実際の履歴全体や session の状態機械ではない。role ごとの入力提示と
判断出力の観測を別々に保持し、共有媒体の操作を `ThreadDialogue.Step` に渡す。harness が
受ける operator 追記と、この観測経路の assistant 送信は、それぞれ同じ role の判断出力を要する。
送信判断は一回消費する。これは一呼び出しを観測する slice で、出所の照合を全 harness 送信の
強制条件にしない。他の操作や基底 view 単独にはこの追加条件はない。通知の
受領と内容の観測は基底 view の別の操作であり、LLM への提示も別操作。実際の入力提示、
判断、操作、通知や配送の必達、意味理解の正しさを保証しない。

この観測層は稼働中の操作のみを扱い、停止・再開時の Agent 履歴の保存・復元は未接続。
結果不明試行の自動再送と、新たな LLM 呼び出しからの送信は別。試行の具体的な識別・相関は
#1193 に未接続。通常文からの判断と送信を結ぶが、意味の正しさや配送は保証しない。
-/
namespace OperatorAgent.ThreadDialogue.Agents

/-- role に明示的に提示される入力。値は抽象的で、通信形式ではない。 -/
inductive Input where
  | user (body : Nat)
  | external (event : Nat)
  | threadRead (id : Nat) (entries : List Entry)
  | operatorEntry (entry : Entry)
  | unknownResult (origin : Option Nat) (request : Request)
  deriving DecidableEq, BEq, Repr

/-- この slice で必要な LLM 判断。依頼の意味上の妥当性は判定しない。 -/
inductive Judgment where
  | write (id : Nat) (content : Content)
  | send (source : Option Entry) (request : Request)
  deriving DecidableEq, BEq, Repr

/-- 各会話文脈の入力提示と判断出力。完全な provider 履歴ではない。 -/
inductive ContextItem where
  | input (input : Input)
  | judgment (input : Input) (judgment : Judgment)
  deriving DecidableEq, BEq, Repr

/-- 一つの共有媒体と、二つの独立した Agent の観測文脈。 -/
structure View where
  shared : ThreadDialogue.View
  operatorContext : List ContextItem
  assistantContext : List ContextItem
  /-- 一呼び出しを観測する枠。実装の同時呼び出し数は定めない。 -/
  pendingSend : Option (Option Nat × Request)
  deriving DecidableEq, BEq, Repr

/-- 指定された role の文脈だけを読む。 -/
def context (s : View) : Actor → List ContextItem
  | .operator => s.operatorContext
  | .assistant => s.assistantContext

/-- 指定された role の文脈だけに観測を追加する。 -/
def addContext (s : View) (actor : Actor) (item : ContextItem) : View :=
  match actor with
  | .operator => { s with operatorContext := s.operatorContext ++ [item] }
  | .assistant => { s with assistantContext := s.assistantContext ++ [item] }

/-- 入力提示の根拠。通知や観測が実際に届くことは要求しない。 -/
def inputAvailable (s : View) (actor : Actor) (input : Input) : Bool :=
  match actor, input with
  | .operator, .user _ => true
  | .operator, .threadRead id entries => s.shared.volatile.lastPull == some (id, entries)
  | .assistant, .external event => s.shared.volatile.received.contains event
  | .assistant, .operatorEntry entry => s.shared.volatile.receivedEntries.contains entry
  | .assistant, .unknownResult origin request => s.shared.volatile.lastUnknown == some (origin, request)
  | _, _ => false

/-- 判断は role と入力に対応する。送信内容と自然文の意味上の対応は判定しない。 -/
def judgmentFits (actor : Actor) (input : Input) (judgment : Judgment) : Bool :=
  match actor, input, judgment with
  | .operator, _, .write _ _ => true
  | .assistant, .operatorEntry entry, .send source _ => source == none || source == some entry
  | .assistant, .unknownResult _ _, .send _ _ => true
  | _, _, _ => false

/-- harness が受ける追記または送信が、その role の判断に対応するか。 -/
def operationSupported (s : View) (event : Event) : Bool :=
  match event with
  | .append .operator id content => s.operatorContext.any fun item =>
      match item with
      | .judgment _ (.write chosenId chosenContent) => chosenId == id && chosenContent == content
      | _ => false
  | .send .assistant origin request => s.pendingSend == some (origin, request)
  | _ => true

/-- 入力提示、LLM 判断、または harness が行う共有媒体の操作。 -/
inductive Event where
  | present (actor : Actor) (input : Input)
  | decide (actor : Actor) (input : Input) (judgment : Judgment)
  | perform (event : ThreadDialogue.Event)
  deriving DecidableEq, BEq, Repr

/-- 稼働中の各境界。停止・再開と会話履歴復元はこの slice の対象外。 -/
def Enabled (s : View) (e : Event) : Prop :=
  match e with
  | .present actor input => s.shared.running = true ∧ inputAvailable s actor input = true
  | .decide actor input judgment => s.shared.running = true ∧
      (context s actor).contains (.input input) = true ∧ judgmentFits actor input judgment = true
  | .perform event => event ≠ .stop ∧ event ≠ .restart ∧
      operationSupported s event = true ∧ ThreadDialogue.Enabled s.shared event

/-- 観測された入力・判断はその role の文脈だけに入り、操作は共有媒体へ渡る。 -/
def next (s : View) : Event → View
  | .present actor input => addContext s actor (.input input)
  | .decide actor input judgment =>
      let recorded := addContext s actor (.judgment input judgment)
      match actor, judgment with
      | .assistant, .send source request =>
          { recorded with pendingSend := some (source.map Entry.thread, request) }
      | _, _ => recorded
  | .perform event =>
      let performed := { s with shared := ThreadDialogue.next s.shared event }
      match event with
      | .send .assistant _ _ => { performed with pendingSend := none }
      | _ => performed

/-- この slice の一段。 -/
def Step (s : View) (e : Event) (t : View) : Prop := Enabled s e ∧ t = next s e

/-- この slice の連続した有限履歴。 -/
inductive Run : View → List Event → View → Prop where
  | nil (s : View) : Run s [] s
  | cons {s u t : View} {e : Event} {es : List Event} :
      Step s e u → Run u es t → Run s (e :: es) t

/--
**独立した会話文脈**: 一方への入力提示・その判断は他方の文脈を変えず、共有媒体の
操作はどちらの文脈も暗黙に変えない。他方が内容を得るには別の明示的な入力提示を要する。
停止・再開、provider 履歴全体と実装との対応は対象外。
-/
def ContextIsolation (s : View) (e : Event) (t : View) : Prop :=
  match e with
  | .present .operator _ | .decide .operator _ _ => t.assistantContext = s.assistantContext
  | .present .assistant _ | .decide .assistant _ _ => t.operatorContext = s.operatorContext
  | .perform _ => t.operatorContext = s.operatorContext ∧ t.assistantContext = s.assistantContext

/-- この観測経路の LLM 呼び出しに基づく送信は、一回の判断出力を消費する。 -/
def SendConsumesDecision (s : View) (e : Event) (t : View) : Prop :=
  match e with
  | .perform (.send .assistant origin request) =>
      s.pendingSend = some (origin, request) ∧ t.pendingSend = none
  | _ => True

end OperatorAgent.ThreadDialogue.Agents
