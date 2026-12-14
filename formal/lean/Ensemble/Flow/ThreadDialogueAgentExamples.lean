import Ensemble.Flow.ThreadDialogueAgents
import Ensemble.Flow.ThreadDialogueExamples

/-! # 二つの Agent の文脈と共有媒体の有限例

モデル内の一経路であり、実行層への接続、配送の必達や意味理解の正しさを示さない。
-/
namespace Ensemble.Flow.ThreadDialogue.Agents.Examples

/-- 具体的な有限入力について、この slice の操作の前提を判定する。 -/
instance (s : View) (e : Event) : Decidable (Enabled s e) := by
  cases e <;> simp only [Enabled] <;> infer_instance

/-- 定義された一段は、別 role の会話文脈を暗黙に更新しない。 -/
theorem contextIsolation (s : View) (e : Event) (t : View) (step : Step s e t) :
    ContextIsolation s e t := by
  rcases step with ⟨_, rfl⟩
  cases e with
  | present actor input => cases actor <;> simp [ContextIsolation, next, addContext]
  | decide actor input judgment => cases actor <;> simp [ContextIsolation, next, addContext]
  | perform event => simp [ContextIsolation, next]

/-- 基底の一スレッドを持つ状態を使う。二つの観測文脈は別々に空。 -/
def initial : View := ⟨ThreadDialogue.Examples.created1, [], []⟩
/-- ユーザー入力と、operator が書こうと判断する通常文。 -/
def userInput : Input := .user 42
/-- スレッドに記録される通常文。 -/
def message : Entry := ⟨1, .operator, .note 104⟩
/-- assistant が通常文から構成する送信内容。意味的な正しさは検査しない。 -/
def request : Request := ⟨9, 20, 30⟩
/-- operator にユーザー入力を提示した状態。 -/
def presentedUser := next initial (.present .operator userInput)
/-- operator が書き込みを判断した状態。 -/
def writeDecided := next presentedUser (.decide .operator userInput (.write 1 (.note 104)))
/-- harness が operator の書き込みを実行した状態。 -/
def written := next writeDecided (.perform (.append .operator 1 (.note 104)))
/-- assistant 用通知を受領した状態。まだ LLM の入力提示ではない。 -/
def notified := next written (.perform (.receiveNotice message))
/-- 対応する内容を元スレッド付きで観測した状態。 -/
def received := next notified (.perform (.receiveOperatorEntry message))
/-- assistant に観測した内容を明示的に提示した状態。 -/
def presentedMessage := next received (.present .assistant (.operatorEntry message))
/-- assistant が通常文から送信内容を構成した状態。まだ送信ではない。 -/
def sendDecided := next presentedMessage (.decide .assistant (.operatorEntry message) (.send message request))
/-- harness が判断した内容を送信試行した状態。注目中の依頼と分類した一例。 -/
def sent := next sendDecided (.perform (.send .assistant 1 request true))

/--
明示入力、判断、harness 追記、通知・内容観測、別 role への明示入力と判断・送信試行をつなぐ。
送信結果や判断の意味上の正しさ、注目依頼の分類を実行層が供給することは保証しない。
-/
theorem independentContextsWitness :
    Run initial [.present .operator userInput,
      .decide .operator userInput (.write 1 (.note 104)),
      .perform (.append .operator 1 (.note 104)),
      .perform (.receiveNotice message), .perform (.receiveOperatorEntry message),
      .present .assistant (.operatorEntry message),
      .decide .assistant (.operatorEntry message) (.send message request),
      .perform (.send .assistant 1 request true)] sent ∧
    ¬ Enabled presentedUser (.perform (.append .operator 1 (.note 104))) ∧
    written.assistantContext = [] ∧ received.assistantContext = [] ∧
    ¬ Enabled notified (.present .assistant (.operatorEntry message)) ∧
    presentedMessage.assistantContext = [.input (.operatorEntry message)] ∧
    sendDecided.operatorContext = writeDecided.operatorContext ∧
    sendDecided.assistantContext = [.input (.operatorEntry message),
      .judgment (.operatorEntry message) (.send message request)] ∧
    operationSupported sendDecided (.send .assistant 1 request true) = true ∧
    operationSupported sendDecided (.send .assistant 2 request true) = false ∧
    sent.shared.volatile.attempts = [(1, request)] := by
  constructor
  · apply Run.cons (u := presentedUser) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := writeDecided) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := written) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := notified) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := received) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := presentedMessage) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := sendDecided) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := sent) <;> first | (constructor <;> decide) | skip
  · decide

end Ensemble.Flow.ThreadDialogue.Agents.Examples
