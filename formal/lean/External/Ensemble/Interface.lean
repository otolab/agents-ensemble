import Std

/-! # Operator-Agent から見た Ensemble の通信境界

稼働中 control API の七つの操作を、内部の queue、AgentModule、保存形式や wire に
依存せずに表す。入力は decode・正規化後の意味上の値であり、応答も wire の構造そのもの
ではない。一回の `Request`・`Facts`・`Observation` の組が同じ通信試行を表す。
同じ内容の別試行を公開 ID で識別したり、個別の追跡 API を要求したりしない。

`Facts` は、その試行の受付・記録や、各読取りが対象とした会話・質問・状況についての
意味上の事実であり、観測値から定義しない。各読取りの事実は別々に採取され、
`session.observe` の各項目も単一時点の原子的 snapshot を要求しない。

提供側の `Guarantees` と、利用側が通信の未送信根拠を解釈する `TransportAssumption` は
独立である。どちらも応答の必達・期限や、人／Agent の選択を仮定しない。適切な対象が
依然 open であることも利用者への条件にしない。#1339 の受付確認の意味を維持し、
エラーや無応答から通常投入の未受付を導く保証、再送・replay の政策を追加しない。
-/
namespace External.Ensemble

/-- 接続先の session を区別する抽象参照。具体的な発見方法や wire 表現は定めない。 -/
abbrev Session := Nat

/-- 質問の対象を区別する抽象参照。 -/
abbrev QuestionId := Nat

/-- 質問の回答形式。 -/
inductive QuestionKind where
  | yesNo | text | choice
  deriving DecidableEq, Repr

/-- 質問の発生源。 -/
inductive QuestionSource where
  | conductor | maxTurns
  deriving DecidableEq, Repr

/-- 選択式質問の一つの選択肢。 -/
structure Choice where
  /-- 選択肢の参照。 -/
  id : String
  /-- 表示名。 -/
  label : String
  deriving DecidableEq, Repr

/-- 質問一覧と状況取得の双方で使う質問の情報。 -/
structure QuestionInfo where
  /-- 質問の参照。 -/
  id : QuestionId
  /-- 質問文。 -/
  text : String
  /-- 回答形式。 -/
  kind : QuestionKind
  /-- 選択肢。対象でなければ空でもよい。 -/
  choices : List Choice := []
  /-- 任意の背景。 -/
  context : Option String := none
  /-- 質問の発生源。 -/
  source : QuestionSource := .conductor
  /-- 質問された時刻。snapshot の採取時刻とは別である。 -/
  askedAt : Nat := 0
  /-- 関連する permission がある場合の参照。 -/
  relatedPermissionId : Option String := none
  deriving DecidableEq, Repr

/-- 状況取得で区別する質問の状態。 -/
inductive QuestionStatus where
  | open | answered
  deriving DecidableEq, Repr

/-- yes/no の回答について記録された判定。 -/
inductive Assent where
  | yes | no | unclear
  deriving DecidableEq, Repr

/-- 記録上の回答者。operator は人と operator-agent を区別しない。 -/
inductive AnsweredBy where
  | operator | conductor
  deriving DecidableEq, Repr

/-- 質問と、質問について取得時に記録された状態。 -/
structure QuestionView where
  /-- 質問そのもの。 -/
  info : QuestionInfo
  /-- その質問の状態。 -/
  status : QuestionStatus
  /-- 記録された回答が示される場合の本文。 -/
  answer : Option String := none
  /-- permission の承認が判明する場合の値。 -/
  approved : Option Bool := none
  /-- yes/no の判定。 -/
  assent : Option Assent := none
  /-- 一意に判断できた選択肢。 -/
  selectedChoice : Option String := none
  /-- 記録上の回答者。 -/
  answeredBy : Option AnsweredBy := none
  /-- 回答が記録された時刻。 -/
  answeredAt : Option Nat := none
  deriving DecidableEq, Repr

/-- 通常投入に添える配送意図。interrupt は独立した cancel 操作ではない。 -/
inductive Delivery where
  | next | idle | interrupt
  deriving DecidableEq, Repr

/-- 通常投入を次に選ぶか、活動が落ち着くまで待つかという意図。 -/
inductive DeliveryTiming where
  | nextEligible | whenQuiet
  deriving DecidableEq, Repr

/-- 投入の配送意図。中断の試行は成功や配送を約束しない。 -/
structure DeliveryIntent where
  /-- 次の機会か、活動が落ち着いた後か。 -/
  timing : DeliveryTiming
  /-- 実行中の会話があれば中断を試みる意図。 -/
  tryInterrupt : Bool
  deriving DecidableEq, Repr

/-- 三つの配送指定の意味。中断できなければ通常の次の配送へ戻り得る。 -/
def Delivery.intent : Delivery → DeliveryIntent
  | .next => ⟨.nextEligible, false⟩
  | .idle => ⟨.whenQuiet, false⟩
  | .interrupt => ⟨.nextEligible, true⟩

/-- 再開を考慮した終了と、通常の終了・cleanup の要求を区別する。 -/
inductive Shutdown where
  | close | exit
  deriving DecidableEq, Repr

/-- 終了要求が worktree に対して持つ意図。完了したことを意味しない。 -/
inductive WorktreeIntent where
  | preserveForResume | cleanupWhenApplicable
  deriving DecidableEq, Repr

/-- close と exit が求める扱い。cleanup の成功や再開成功は保証しない。 -/
def Shutdown.worktreeIntent : Shutdown → WorktreeIntent
  | .close => .preserveForResume
  | .exit => .cleanupWhenApplicable

/--
活動の分類。working は把握できた worker の処理中 round、waiting は conductor send がなく
worker が idle／sleeping または識別済み permission 待ちで処理待ち queue もない状態、
unknown は分類できない状態である。進捗、健全性、CPU の実行状態を意味しない。
-/
inductive WorkStatus where
  | working | waiting | unknown
  deriving DecidableEq, Repr

/-- 会話側から報告された状態とその報告時刻。取得時刻ではない。 -/
structure StatusReport where
  /-- 報告された内容。 -/
  text : String
  /-- 内容が報告された時刻。 -/
  reportedAt : Nat
  deriving DecidableEq, Repr

/-- 最後の報告と、その前後の保存された報告履歴。 -/
structure StatusView where
  /-- 最後の報告。 -/
  current : StatusReport
  /-- 履歴。完全な運用履歴ではない。 -/
  history : List StatusReport := []
  deriving DecidableEq, Repr

/-- 一つの成功発言と、その send に含まれた inbound の記録。 -/
structure Message where
  /-- 発言に対応する send の順序を区別する値。個々の投入の ID ではない。 -/
  sendCount : Nat
  /-- 発言本文。 -/
  text : String
  /-- send の完了が処理された時刻。 -/
  completedAt : Nat
  /-- その send の inbound。必ずしも一つの投入ではない。 -/
  inbound : String
  /-- 判明している場合の dispatch の出典。 -/
  dispatchSource : Option String := none
  deriving DecidableEq, Repr

/-- 発言の意味上の事実。bootstrap は最後の発言に含めるが一覧には含めない。 -/
structure MessageFact where
  /-- 成功した発言。 -/
  message : Message
  /-- 初回 bootstrap の発言か。 -/
  bootstrap : Bool
  deriving DecidableEq, Repr

/-- 最後の発言の応答で得られる部分。inbound は含めない。 -/
structure LastMessage where
  /-- 発言本文。 -/
  text : String
  /-- send 完了の処理時刻。 -/
  completedAt : Nat
  /-- 対応する send の順序。 -/
  sendCount : Nat
  deriving DecidableEq, Repr

/-- 一つの成功発言から最後の発言の表示を取り出す。 -/
def Message.asLast (message : Message) : LastMessage :=
  ⟨message.text, message.completedAt, message.sendCount⟩

/-- 発言一覧の順序。 -/
inductive Order where
  | asc | desc
  deriving DecidableEq, Repr

/-- 発言一覧の取得範囲。境界はすべて排他的である。 -/
structure MessageQuery where
  /-- 要求する最大件数。 -/
  limit : Nat
  /-- 返却順。 -/
  order : Order
  /-- 返却順に沿う継続境界。 -/
  cursor : Option Nat := none
  /-- 上側の境界。 -/
  before : Option Nat := none
  /-- 下側の境界。 -/
  after : Option Nat := none
  deriving DecidableEq, Repr

/-- 一覧が受け付ける範囲の条件。利用側の知り得ない session 状態は含まない。 -/
def MessageQuery.valid (query : MessageQuery) : Prop :=
  1 ≤ query.limit ∧ query.limit ≤ 100 ∧
    (query.cursor = none ∨ (query.before = none ∧ query.after = none))

/-- 発言一覧の一頁と、同じ範囲にさらに結果があるか。 -/
structure MessagePage where
  /-- 要求された順の発言。 -/
  messages : List Message
  /-- 保持範囲の中に続きがあること。 -/
  hasMore : Bool
  deriving DecidableEq, Repr

/-- session の観測。各項目の事実が同一時点に成立したとは仮定しない。 -/
structure SessionView where
  /-- 質問の enqueue に関する位置。 -/
  sequence : Nat
  /-- 質問の観測。未回答・回答済みを含む。 -/
  questions : List QuestionView
  /-- 提供される場合の活動分類。 -/
  workStatus : Option WorkStatus
  /-- 提供される場合の会話側の状態報告。 -/
  status : Option StatusView
  deriving DecidableEq, Repr

/-- 七つの公開操作。対象 session は接続先の意味であり、応答の wire field を要求しない。 -/
inductive Request where
  | listQuestions (session : Session)
  | answerQuestion (session : Session) (question : QuestionId) (answer : String)
  | sendMessage (session : Session) (text : String) (delivery : Delivery)
  | shutdown (session : Session) (mode : Shutdown)
  | observe (session : Session)
  | lastMessage (session : Session)
  | listMessages (session : Session) (query : MessageQuery)
  deriving DecidableEq, Repr

/-- 受付・記録・dispatch の事実を対象質問と内容に結びつける。公開受付票ではない。 -/
structure AnswerRecord where
  /-- 回答対象。 -/
  question : QuestionId
  /-- 記録された回答。 -/
  answer : String
  /-- 承認が判明する場合の値。 -/
  approved : Option Bool := none
  deriving DecidableEq, Repr

/-- 一試行に関する意味上の事実。読取りごとの sample は互いに別である。 -/
structure Facts where
  /-- 試行の対象 session。 -/
  session : Session
  /-- この試行の通常投入が受け付けられた。配送・処理とは別。 -/
  messageAccepted : Bool := false
  /-- この投入が配送されたという別の意味上の事実。 -/
  messageDelivered : Bool := false
  /-- 配送を選ぶ時点で、idle 指定が待つ活動・送信可能な仕事が落ち着いていた事実。 -/
  idleReadyAtSelection : Bool := false
  /-- 配送を選ぶ時点で、通常投入を優先する扱いが適用された事実。 -/
  operatorPriorityAtSelection : Bool := false
  /-- この投入の処理が完了したという別の意味上の事実。 -/
  messageProcessed : Bool := false
  /-- この投入が永続化されたという別の意味上の事実。 -/
  messagePersisted : Bool := false
  /-- この投入に対する会話の返答があるという別の意味上の事実。 -/
  messageReplied : Bool := false
  /-- この試行の終了要求が受け付けられた。終了完了とは別。 -/
  shutdownAccepted : Bool := false
  /-- この終了要求の teardown が完了したという別の意味上の事実。 -/
  shutdownCompleted : Bool := false
  /-- この試行の回答が記録された場合の事実。通常の再開に使う論理記録であり fsync を定めない。 -/
  answerRecorded : Option AnswerRecord := none
  /-- 同じ回答を含む conductor dispatch が実際に完了した場合の事実。 -/
  answerDispatched : Option AnswerRecord := none
  /-- 同じ回答を含む conductor dispatch の完了が receipt で確認された場合の事実。 -/
  answerDispatchConfirmed : Option AnswerRecord := none
  /-- 回答対象が存在しないか回答済みだと、処理時に確認された対象。 -/
  unavailableAtCheck : Option QuestionId := none
  /-- 質問一覧が対象にした、その読取り時の質問の事実。 -/
  questionsAtList : List QuestionView := []
  /-- 質問一覧の採取時刻が意味上分かる場合の値。応答 field を要求しない。 -/
  questionsListedAt : Option Nat := none
  /-- 状況取得の質問位置の事実。 -/
  sequenceAtObserve : Nat := 0
  /-- 状況取得が対象にした質問の事実。質問一覧とは別の読取り。 -/
  questionsAtObserve : List QuestionView := []
  /-- 状況取得での質問採取時刻が分かる場合の値。 -/
  questionsObservedAt : Option Nat := none
  /-- 活動分類の事実。独立した取得であり他の項目と同時とは限らない。 -/
  workAtObserve : Option WorkStatus := none
  /-- 活動分類の採取時刻が分かる場合の値。request 開始時刻ではない。 -/
  workSampledAt : Option Nat := none
  /-- 状態報告の事実。reportedAt はその報告自体の時刻である。 -/
  statusAtObserve : Option StatusView := none
  /-- 状態報告を読んだ時刻が分かる場合の値。報告自体の時刻とは別。 -/
  statusReadAt : Option Nat := none
  /-- 最後の発言を取得する機能が用意されているか。未提供でも現行応答は null になり得る。 -/
  lastAvailable : Bool := false
  /-- その読取り時の最後の成功発言。bootstrap を含む。 -/
  lastAtGet : Option MessageFact := none
  /-- 一覧の読取り時までの成功発言の事実。永続台帳や公開追跡 API を要求しない。 -/
  historyAtList : List MessageFact := []
  deriving Repr

/-- 通信応答の意味上の種類。`error` は一般のエラーで、未受付の証拠ではない。 -/
inductive Reply where
  | questions (items : List QuestionInfo)
  | answered (question : QuestionId) (approved : Option Bool)
  | questionUnavailable
  | recordedDispatchUnknown
  | messageAccepted (delivery : Delivery)
  | shutdownAccepted (mode : Shutdown)
  | observed (view : SessionView)
  | last (message : Option LastMessage)
  | messages (page : MessagePage)
  | error
  deriving DecidableEq, Repr

/-- 一試行に対して利用者が得た通信上の観測。会話の発言とは区別する。 -/
structure Observation where
  /-- 今回の試行に対応する応答。none は応答欠落。 -/
  reply : Option Reply
  /-- 接続前に今回の試行を送っていない通信側の根拠。エラー名とは別。 -/
  notSentBeforeConnection : Bool := false
  /-- 後に再接続できたこと。過去の結果の根拠ではない。 -/
  reconnected : Bool := false
  deriving DecidableEq, Repr

/-- 質問一覧がその読取りで返す、open の質問。 -/
def openQuestions (questions : List QuestionView) : List QuestionInfo :=
  (questions.filter fun question => question.status == .open).map QuestionView.info

/-- 一覧の各質問は、同じ読取りで open だった質問から来る。 -/
theorem open_question_origin {questions : List QuestionView} {info : QuestionInfo}
    (member : info ∈ openQuestions questions) :
    ∃ question, question ∈ questions ∧ question.status = .open ∧ question.info = info := by
  simpa [openQuestions, and_assoc] using member

/-- 発言を send 順へ挿入する。これは結果の順序の定義で、実装の保存構造ではない。 -/
def insertMessage (message : Message) : List Message → List Message
  | [] => [message]
  | first :: rest =>
      if message.sendCount ≤ first.sendCount then message :: first :: rest
      else first :: insertMessage message rest

/-- 成功発言の意味上の事実から、一覧が保持する直近の非 bootstrap 発言を選ぶ。 -/
def retainedMessages (history : List MessageFact) : List Message :=
  let ordinary := (history.filter fun entry => !entry.bootstrap).map MessageFact.message
  let ordered := ordinary.foldl (fun result message => insertMessage message result) []
  (ordered.reverse.take 100).reverse

/-- 発言が指定された排他的境界に入るか。 -/
def matchesQuery (query : MessageQuery) (message : Message) : Bool :=
  match query.cursor with
  | some cursor =>
      match query.order with
      | .asc => decide (cursor < message.sendCount)
      | .desc => decide (message.sendCount < cursor)
  | none =>
      (query.before.map (fun before => decide (message.sendCount < before))).getD true &&
      (query.after.map (fun after => decide (after < message.sendCount))).getD true

/-- 保持範囲と要求に対する一頁の意味。ページ外や保持前の全発言は保証しない。 -/
def messagePage (history : List MessageFact) (query : MessageQuery) : MessagePage :=
  let matching := (retainedMessages history).filter (matchesQuery query)
  let ordered := match query.order with
    | .asc => matching
    | .desc => matching.reverse
  ⟨ordered.take query.limit, decide (query.limit < ordered.length)⟩

/-- 一覧の返却件数は要求された件数を超えない。 -/
theorem message_page_limit (history : List MessageFact) (query : MessageQuery) :
    (messagePage history query).messages.length ≤ query.limit := by
  simp [messagePage]
  omega

/-- 有効な範囲の一覧では一頁も 100 件を超えない。 -/
theorem message_page_maximum (history : List MessageFact) (query : MessageQuery)
    (valid : query.valid) : (messagePage history query).messages.length ≤ 100 :=
  Nat.le_trans (message_page_limit history query) valid.2.1

/--
提供側の応答の正確さ。事実と応答を別々に受け取り、今回の対象・内容・意味を照合する。
汎用 error と応答欠落には結果を決める条件を置かない。無効な要求でも、得られた成功の
正確さは免責しない。質問の open は利用条件ではなく、質問が存在しない／回答済みという
応答の根拠を処理時の事実として扱う。
-/
def ResponseSound (request : Request) (facts : Facts) (observation : Observation) : Prop :=
  match request, observation.reply with
  | _, none => True
  | _, some .error => True
  | .listQuestions session, some (.questions items) =>
      facts.session = session ∧ items = openQuestions facts.questionsAtList
  | .answerQuestion session question answer, some (.answered returned approved) =>
      facts.session = session ∧ returned = question ∧
        facts.answerRecorded = some ⟨question, answer, approved⟩ ∧
        facts.answerDispatched = some ⟨question, answer, approved⟩ ∧
        facts.answerDispatchConfirmed = some ⟨question, answer, approved⟩
  | .answerQuestion session question answer, some .recordedDispatchUnknown =>
      facts.session = session ∧ ∃ approved,
        facts.answerRecorded = some ⟨question, answer, approved⟩
  | .answerQuestion session question _, some .questionUnavailable =>
      facts.session = session ∧ facts.unavailableAtCheck = some question
  | .sendMessage session _ delivery, some (.messageAccepted returned) =>
      facts.session = session ∧ returned = delivery ∧ facts.messageAccepted = true
  | .shutdown session mode, some (.shutdownAccepted returned) =>
      facts.session = session ∧ returned = mode ∧ facts.shutdownAccepted = true
  | .observe session, some (.observed view) =>
      facts.session = session ∧ view.sequence = facts.sequenceAtObserve ∧
        view.questions = facts.questionsAtObserve ∧ view.workStatus = facts.workAtObserve ∧
        view.status = facts.statusAtObserve
  | .lastMessage session, some (.last message) =>
      facts.session = session ∧
        message = (if facts.lastAvailable then facts.lastAtGet.map (fun entry => entry.message.asLast)
          else none)
  | .listMessages session query, some (.messages page) =>
      facts.session = session ∧ query.valid ∧ page = messagePage facts.historyAtList query
  | _, _ => False

/--
実際に配送された場合の配送指定の意味。idle は選択時に活動・送信可能な仕事が
落ち着いていること、next と interrupt は通常投入を優先する扱いを示す。
配送が起きること、quiet が持続すること、中断の成功は要求しない。interrupt が
使えない場合の通常の次回配送も優先扱いに含まれる。
-/
def DeliveryEffectSound (request : Request) (facts : Facts) : Prop :=
  match request with
  | .sendMessage _ _ .idle =>
      facts.messageDelivered = true → facts.idleReadyAtSelection = true
  | .sendMessage _ _ .next | .sendMessage _ _ .interrupt =>
      facts.messageDelivered = true → facts.operatorPriorityAtSelection = true
  | _ => True

/--
通信側の未送信根拠の解釈条件。根拠のある試行の応答はなく、その試行による投入・
回答記録・終了要求もない。他者による回答や session の停止は制約しない。
提供側がこの根拠を供給する保証ではない。
-/
def EvidenceSound (request : Request) (facts : Facts) (observation : Observation) : Prop :=
  observation.notSentBeforeConnection = true → observation.reply = none ∧
    match request with
    | .sendMessage .. => facts.messageAccepted = false
    | .answerQuestion .. =>
        facts.answerRecorded = none ∧ facts.answerDispatched = none ∧
          facts.answerDispatchConfirmed = none
    | .shutdown .. => facts.shutdownAccepted = false
    | _ => True

/--
client が記録した request 開始時刻を下限として解釈するための別条件。各時刻が同じ時計で
比較でき、分かっている sample が要求開始より前でない場合に使う。開始時刻自体を sample
時刻と同一視しない。各 sample の同時性、上限、現在時点での鮮度は仮定しない。
-/
def RequestStartBound (startedAt : Nat) (facts : Facts) : Prop :=
  (∀ sampledAt, facts.questionsObservedAt = some sampledAt → startedAt ≤ sampledAt) ∧
  (∀ sampledAt, facts.workSampledAt = some sampledAt → startedAt ≤ sampledAt) ∧
  (∀ sampledAt, facts.statusReadAt = some sampledAt → startedAt ≤ sampledAt)

/-- 外部の相手の結果関係。内部実装、全域性、応答期限は要求しない。 -/
structure Interface where
  /-- 一試行で起きてよい、独立した事実と観測の関係。 -/
  outcome : Request → Facts → Observation → Prop

/-- 提供側が応答の正確さと、実際に配送された場合の指定の意味を守る。 -/
def Guarantees (interface : Interface) : Prop :=
  ∀ request facts observation, interface.outcome request facts observation →
    ResponseSound request facts observation ∧ DeliveryEffectSound request facts

/-- 利用側が未送信根拠を用いるときの通信側の条件。提供側保証には含めない。 -/
def TransportAssumption (interface : Interface) : Prop :=
  ∀ request facts observation, interface.outcome request facts observation →
    EvidenceSound request facts observation

/-- 通常投入の観測から確認できる受付結果。 -/
inductive AcceptanceKnowledge where
  | accepted | notAccepted | unknown
  deriving DecidableEq, Repr

/-- 受付確認と未送信根拠のみを読む。エラーや再接続からは受付結果を推測しない。 -/
def acceptanceKnowledge (observation : Observation) : AcceptanceKnowledge :=
  match observation.reply with
  | some (.messageAccepted _) => .accepted
  | _ => if observation.notSentBeforeConnection then .notAccepted else .unknown

/-- この知識が、今回の通常投入についての事実を誤って断定しないこと。 -/
def AcceptanceKnowledgeSound (facts : Facts) : AcceptanceKnowledge → Prop
  | .accepted => facts.messageAccepted = true
  | .notAccepted => facts.messageAccepted = false
  | .unknown => True

/-- 再接続だけでは、この読取りによる過去の受付知識は変わらない。 -/
theorem reconnect_keeps_acceptance_knowledge (observation : Observation) (reconnected : Bool) :
    acceptanceKnowledge { observation with reconnected := reconnected } =
      acceptanceKnowledge observation := by
  rfl

/-- 再接続の成否は、応答と未送信根拠の双方の整合条件を変えない。 -/
theorem reconnect_keeps_soundness (request : Request) (facts : Facts)
    (observation : Observation) (reconnected : Bool) :
    (ResponseSound request facts { observation with reconnected := reconnected } ∧
        EvidenceSound request facts { observation with reconnected := reconnected }) ↔
      (ResponseSound request facts observation ∧ EvidenceSound request facts observation) := by
  rfl

/-- 提供側保証と通信側の根拠条件の下では、受付知識は事実を誤断定しない。 -/
theorem acceptance_knowledge_sound {session : Session} {text : String} {delivery : Delivery}
    {facts : Facts} {observation : Observation}
    (response : ResponseSound (.sendMessage session text delivery) facts observation)
    (evidence : EvidenceSound (.sendMessage session text delivery) facts observation) :
    AcceptanceKnowledgeSound facts (acceptanceKnowledge observation) := by
  cases observation with
  | mk reply notSent reconnected =>
    cases reply with
    | none =>
      cases notSent <;> simp_all [acceptanceKnowledge, AcceptanceKnowledgeSound, EvidenceSound]
    | some reply =>
      cases reply <;> cases notSent <;>
        simp_all [acceptanceKnowledge, AcceptanceKnowledgeSound, ResponseSound, EvidenceSound]

/-- 提供側保証を満たす任意の関係で、通常投入の受付確認は同じ試行の受付を示す。 -/
theorem message_confirmation {interface : Interface} (guarantees : Guarantees interface)
    {session : Session} {text : String} {delivery : Delivery} {facts : Facts}
    {observation : Observation}
    (result : interface.outcome (.sendMessage session text delivery) facts observation)
    (confirmation : observation.reply = some (.messageAccepted delivery)) :
    facts.session = session ∧ facts.messageAccepted = true := by
  have sound := (guarantees _ _ _ result).1
  simp [ResponseSound, confirmation] at sound
  exact sound

/-- 成功した質問回答は、同じ session・質問・本文の記録と dispatch 確認を示す。 -/
theorem answer_confirmation {interface : Interface} (guarantees : Guarantees interface)
    {session : Session} {question : QuestionId} {answer : String} {approved : Option Bool}
    {facts : Facts} {observation : Observation}
    (result : interface.outcome (.answerQuestion session question answer) facts observation)
    (confirmation : observation.reply = some (.answered question approved)) :
    facts.session = session ∧
      facts.answerRecorded = some ⟨question, answer, approved⟩ ∧
      facts.answerDispatched = some ⟨question, answer, approved⟩ ∧
      facts.answerDispatchConfirmed = some ⟨question, answer, approved⟩ := by
  have sound := (guarantees _ _ _ result).1
  simpa [ResponseSound, confirmation] using sound

/-- 活動の観測は活動 sample の値を示す。時刻の下限は独立した利用側条件を要する。 -/
theorem observed_work_freshness {session : Session} {facts : Facts} {observation : Observation}
    {view : SessionView} {startedAt sampledAt : Nat}
    (response : ResponseSound (.observe session) facts observation)
    (received : observation.reply = some (.observed view))
    (clock : RequestStartBound startedAt facts)
    (sample : facts.workSampledAt = some sampledAt) :
    view.workStatus = facts.workAtObserve ∧ startedAt ≤ sampledAt := by
  have sound := response
  simp [ResponseSound, received] at sound
  exact ⟨sound.2.2.2.1, clock.2.1 sampledAt sample⟩

/-- 部分失敗は同じ対象の回答の記録を示し、dispatch の真偽は確定しない。 -/
theorem answer_recorded_unknown {interface : Interface} (guarantees : Guarantees interface)
    {session : Session} {question : QuestionId} {answer : String} {facts : Facts}
    {observation : Observation}
    (result : interface.outcome (.answerQuestion session question answer) facts observation)
    (partialResult : observation.reply = some .recordedDispatchUnknown) :
    facts.session = session ∧ ∃ approved,
      facts.answerRecorded = some ⟨question, answer, approved⟩ := by
  have sound := (guarantees _ _ _ result).1
  simpa [ResponseSound, partialResult] using sound

/-- 終了要求の受付確認は、同じ対象と mode の受付を示す。完了は導かない。 -/
theorem shutdown_confirmation {interface : Interface} (guarantees : Guarantees interface)
    {session : Session} {mode : Shutdown} {facts : Facts} {observation : Observation}
    (result : interface.outcome (.shutdown session mode) facts observation)
    (confirmation : observation.reply = some (.shutdownAccepted mode)) :
    facts.session = session ∧ facts.shutdownAccepted = true := by
  have sound := (guarantees _ _ _ result).1
  simpa [ResponseSound, confirmation] using sound

/-- 実際に idle 投入が配送されたなら、選択時には idle の待機条件が解消していた。 -/
theorem delivered_idle_was_ready {interface : Interface} (guarantees : Guarantees interface)
    {session : Session} {text : String} {facts : Facts} {observation : Observation}
    (result : interface.outcome (.sendMessage session text .idle) facts observation)
    (delivered : facts.messageDelivered = true) : facts.idleReadyAtSelection = true := by
  exact (guarantees _ _ _ result).2 delivered

/-- 正しい未送信根拠は、その通常投入の未受付を示す。提供側保証だけからは導かない。 -/
theorem not_sent_message {interface : Interface} (transport : TransportAssumption interface)
    {session : Session} {text : String} {delivery : Delivery} {facts : Facts}
    {observation : Observation}
    (result : interface.outcome (.sendMessage session text delivery) facts observation)
    (evidence : observation.notSentBeforeConnection = true) :
    observation.reply = none ∧ facts.messageAccepted = false := by
  exact transport _ _ _ result evidence

end External.Ensemble
