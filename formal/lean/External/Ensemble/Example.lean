import External.Ensemble.Interface

/-! # 外部契約の非空例と境界

このファイルの `Outcome` は有限個の具体的な結果から作る独立した関係であり、
`ResponseSound` や `EvidenceSound` を結果の定義に埋め込まない。七つの操作で得られる
正常な観測と、部分失敗・競合・切断の結果を持つ。これらの可能性は実通信の進行や
必達ではない。複数の結果を並べる例も、実装の実行トレースや一般の因果関係ではない。
-/
namespace External.Ensemble.Example

/-- 対象 session。 -/
def session : Session := 1

/-- 回答先として観測する質問。 -/
def question : QuestionInfo :=
  { id := 7, text := "続けますか？", kind := .yesNo, askedAt := 10 }

/-- 一覧取得の時点では質問は open だった。 -/
def openQuestion : QuestionView := { info := question, status := .open }

/-- 回答の記録。 -/
def record : AnswerRecord := ⟨7, "はい", some true⟩

/-- 最初の通常投入。 -/
def firstRequest : Request := .sendMessage session "M1" .next

/-- 同じ session への二つ目の通常投入。 -/
def secondRequest : Request := .sendMessage session "M2" .idle

/-- 未送結の会話への中断を試みる配送意図。 -/
def interruptRequest : Request := .sendMessage session "M3" .interrupt

/-- 対象質問への回答。 -/
def answerRequest : Request := .answerQuestion session 7 "はい"

/-- 初回 bootstrap に属する成功発言。 -/
def bootstrap : MessageFact :=
  ⟨⟨1, "開始", 11, "初回入力", none⟩, true⟩

/-- 複数の入力を含む inbound に対する一つの成功発言。 -/
def combined : MessageFact :=
  ⟨⟨2, "進めます", 20, "M1\nM2", some "operator"⟩, false⟩

/-- その後の成功発言。 -/
def later : MessageFact :=
  ⟨⟨3, "報告", 30, "活動報告", none⟩, false⟩

/-- 状況として観測する報告。その報告時刻は snapshot の採取時刻ではない。 -/
def status : StatusView := ⟨⟨"作業中", 15⟩, []⟩

/-- 状況取得で得る具体値。各項目は別々の根拠による。 -/
def sessionView : SessionView := ⟨1, [openQuestion], some .working, some status⟩

/-- 非 bootstrap の発言を古い順に一件取得する要求。 -/
def query : MessageQuery := ⟨1, .asc, none, none, none⟩

/-- 一覧の具体的な結果。次の発言が保持範囲に残る。 -/
def page : MessagePage := ⟨[combined.message], true⟩

/-- 共通する対象だけを持つ事実。 -/
def base : Facts := { session := session }

/-- 通常投入は受け付けられたが、配送・処理・記録・返答はまだない事実。 -/
def accepted : Facts := { base with messageAccepted := true }

/-- idle 投入が選択時の待機条件を満たして実際に配送された事実。 -/
def deliveredIdle : Facts :=
  { accepted with messageDelivered := true, idleReadyAtSelection := true }

/-- 質問一覧の採取時に、この質問が open だった事実。 -/
def listed : Facts := { base with questionsAtList := [openQuestion] }

/-- 回答の記録と、同じ回答を含む dispatch の確認がある事実。 -/
def answered : Facts :=
  { base with answerRecorded := some record, answerDispatched := some record, answerDispatchConfirmed := some record }

/-- 回答は記録されたが、この事実では dispatch の確認がない。 -/
def recordedOnly : Facts := { base with answerRecorded := some record }

/-- 回答記録後に dispatch は実際には完了したが、その receipt は確認できない事実。 -/
def recordedAndDispatched : Facts :=
  { base with answerRecorded := some record, answerDispatched := some record }

/-- 別の回答が先に成立したなどにより、回答処理時に対象が利用できなかった事実。 -/
def raced : Facts := { base with unavailableAtCheck := some 7 }

/-- 各項目について独立に採取した、状況取得の事実。 -/
def observed : Facts :=
  { base with sequenceAtObserve := 1, questionsAtObserve := [openQuestion], questionsObservedAt := some 16, workAtObserve := some .working, workSampledAt := some 18, statusAtObserve := some status, statusReadAt := some 19 }

/-- 最後の成功発言を取得できるときの事実。 -/
def lastAvailable : Facts := { base with lastAvailable := true, lastAtGet := some combined }

/-- bootstrap を含め、三つの成功発言があった一覧読取り時の事実。 -/
def history : Facts := { base with historyAtList := [bootstrap, combined, later] }

/-- 終了要求は受け付けられたが、teardown の完了はまだない事実。 -/
def shutdownAccepted : Facts := { base with shutdownAccepted := true }

/-- 最後の発言 getter が未提供でも成功発言自体は存在する事実。 -/
def lastUnavailable : Facts := { base with lastAtGet := some bootstrap }

/-- 通常投入についての受付確認。 -/
def ackNext : Observation := ⟨some (.messageAccepted .next), false, false⟩

/-- idle 指定の受付確認。 -/
def ackIdle : Observation := ⟨some (.messageAccepted .idle), false, false⟩

/-- interrupt 指定の受付確認。中断の成功ではない。 -/
def ackInterrupt : Observation := ⟨some (.messageAccepted .interrupt), false, false⟩

/-- 応答が得られず、未送信を示す根拠もない観測。 -/
def missing : Observation := ⟨none, false, false⟩

/-- 接続前に送信しなかった根拠を持つ観測。 -/
def notSent : Observation := ⟨none, true, false⟩

/-- エラーだけを得た観測。未受付を示す根拠ではない。 -/
def error : Observation := ⟨some .error, false, false⟩

/-- 欠落後に接続できた観測。過去の試行の結果ではない。 -/
def reconnected : Observation := ⟨none, false, true⟩

/--
具体的な mock が許す有限の結果。構成子は事実と観測をそれぞれ具体的に与える。
同内容の試行を公開 ID で追跡せず、各構成子の引数位置が一試行を表す。
-/
inductive Outcome : Request → Facts → Observation → Prop where
  | first : Outcome firstRequest accepted ackNext
  | second : Outcome secondRequest accepted ackIdle
  | idleDelivered : Outcome secondRequest deliveredIdle ackIdle
  | interrupt : Outcome interruptRequest accepted ackInterrupt
  | listQuestions : Outcome (.listQuestions session) listed { reply := some (.questions [question]) }
  | answer : Outcome answerRequest answered { reply := some (.answered 7 (some true)) }
  | partialAnswer : Outcome answerRequest recordedOnly { reply := some .recordedDispatchUnknown }
  | partialActuallyDispatched : Outcome answerRequest recordedAndDispatched { reply := some .recordedDispatchUnknown }
  | race : Outcome answerRequest raced { reply := some .questionUnavailable }
  | observe : Outcome (.observe session) observed { reply := some (.observed sessionView) }
  | last : Outcome (.lastMessage session) lastAvailable
      { reply := some (.last (some ⟨"進めます", 20, 2⟩)) }
  | lastUnsupported : Outcome (.lastMessage session) lastUnavailable { reply := some (.last none) }
  | messages : Outcome (.listMessages session query) history { reply := some (.messages page) }
  | close : Outcome (.shutdown session .close) shutdownAccepted { reply := some (.shutdownAccepted .close) }
  | exit : Outcome (.shutdown session .exit) shutdownAccepted { reply := some (.shutdownAccepted .exit) }
  | beforeConnection : Outcome firstRequest base notSent
  | missingAccepted : Outcome firstRequest accepted missing
  | missingNotAccepted : Outcome firstRequest base missing
  | errorAccepted : Outcome firstRequest accepted error
  | errorNotAccepted : Outcome firstRequest base error
  | reconnectedAccepted : Outcome firstRequest accepted reconnected
  | reconnectedNotAccepted : Outcome firstRequest base reconnected

/-- 有限の結果を持つ外部の例。 -/
def mock : Interface := ⟨Outcome⟩

/-- 具体的な結果は、七操作の提供側保証を満たす。 -/
theorem mock_guarantees : Guarantees mock := by
  intro request facts observation result
  cases result <;>
    simp [ResponseSound, DeliveryEffectSound, firstRequest, secondRequest, interruptRequest, answerRequest,
      accepted, deliveredIdle, answered, recordedOnly, recordedAndDispatched, raced, observed, listed, lastAvailable,
      lastUnavailable, history, shutdownAccepted, base, session, question, openQuestion,
      record, sessionView, status, bootstrap, combined, later, query, page, Message.asLast,
      messagePage, retainedMessages, insertMessage, matchesQuery, MessageQuery.valid,
      openQuestions, ackNext, ackIdle, ackInterrupt, notSent, missing, error, reconnected]

/-- 具体例では未送信根拠も正しい。これは提供側保証と別に示す。 -/
theorem mock_transport : TransportAssumption mock := by
  intro request facts observation result
  cases result <;>
    simp [EvidenceSound, firstRequest, secondRequest, interruptRequest, answerRequest,
      accepted, deliveredIdle, answered, recordedOnly, recordedAndDispatched, raced, shutdownAccepted, base, session, ackNext,
      ackIdle, ackInterrupt, notSent, missing, error, reconnected]

/-- 提供側保証と通信側条件の両方を満たし、実際の受付確認もある非空例。 -/
theorem nonempty : Guarantees mock ∧ TransportAssumption mock ∧
    mock.outcome firstRequest accepted ackNext :=
  ⟨mock_guarantees, mock_transport, Outcome.first⟩

/-- 受付確認は配送・処理・永続化・会話の返答を伴わなくても成立する。 -/
theorem acknowledgment_is_only_acceptance :
    mock.outcome firstRequest accepted ackNext ∧ accepted.messageDelivered = false ∧
      accepted.messageProcessed = false ∧ accepted.messagePersisted = false ∧
      accepted.messageReplied = false := by
  exact ⟨Outcome.first, rfl, rfl, rfl, rfl⟩

/-- 実際に idle 投入が配送される非空例も、選択時の待機条件を満たす。 -/
theorem idle_delivery_example :
    mock.outcome secondRequest deliveredIdle ackIdle ∧
      deliveredIdle.messageDelivered = true ∧ deliveredIdle.idleReadyAtSelection = true :=
  ⟨Outcome.idleDelivered, rfl, rfl⟩

/-- 二投入の受付と一つの会話発言を、同じ具体例の結果として並べられる。
発言をそれぞれの投入への個別の回答や意味上の達成とはしない。 -/
theorem two_inputs_one_utterance :
    mock.outcome firstRequest accepted ackNext ∧
    mock.outcome secondRequest accepted ackIdle ∧
    mock.outcome (.lastMessage session) lastAvailable
      { reply := some (.last (some ⟨"進めます", 20, 2⟩)) } :=
  ⟨Outcome.first, Outcome.second, Outcome.last⟩

/-- 質問・活動・報告読取りは異なる時刻で、報告時刻はさらに別の具体例。 -/
theorem separate_observation_times :
    observed.questionsObservedAt = some 16 ∧ observed.workSampledAt = some 18 ∧
    observed.statusReadAt = some 19 ∧ status.current.reportedAt = 15 ∧
    RequestStartBound 12 observed := by
  simp [observed, status, RequestStartBound]

/-- 質問一覧の後で対象が利用不能になっても、回答の成功を装わない具体例。 -/
theorem question_race :
    mock.outcome (.listQuestions session) listed { reply := some (.questions [question]) } ∧
    mock.outcome answerRequest raced { reply := some .questionUnavailable } ∧
    raced.answerRecorded = none :=
  ⟨Outcome.listQuestions, Outcome.race, rfl⟩

/-- 保存済み／dispatch 不明は記録の事実を持つが、dispatch 確認を伴わなくてよい。 -/
theorem recorded_but_unconfirmed :
    mock.outcome answerRequest recordedOnly { reply := some .recordedDispatchUnknown } ∧
    recordedOnly.answerRecorded = some record ∧ recordedOnly.answerDispatchConfirmed = none :=
  ⟨Outcome.partialAnswer, rfl, rfl⟩

/-- 同じ dispatch 不明の応答は、実際の dispatch 完了・未完了の両方と両立する。 -/
theorem unknown_dispatch_allows_both :
    mock.outcome answerRequest recordedOnly { reply := some .recordedDispatchUnknown } ∧
    mock.outcome answerRequest recordedAndDispatched { reply := some .recordedDispatchUnknown } ∧
    recordedOnly.answerDispatched = none ∧
    recordedAndDispatched.answerDispatched = some record ∧
    recordedAndDispatched.answerDispatchConfirmed = none :=
  ⟨Outcome.partialAnswer, Outcome.partialActuallyDispatched, rfl, rfl, rfl⟩

/-- 終了要求の受付は teardown の完了を意味しない。 -/
theorem shutdown_not_completion :
    mock.outcome (.shutdown session .close) shutdownAccepted { reply := some (.shutdownAccepted .close) } ∧
    shutdownAccepted.shutdownCompleted = false :=
  ⟨Outcome.close, rfl⟩

/-- 未送信根拠がある試行と、結果不明の試行を区別する。 -/
theorem before_connection_not_accepted :
    mock.outcome firstRequest base notSent ∧ base.messageAccepted = false ∧
    acceptanceKnowledge notSent = .notAccepted :=
  ⟨Outcome.beforeConnection, rfl, rfl⟩

/-- 同じ応答欠落は、受付済みと未受付の両方と両立する。 -/
theorem missing_allows_both :
    mock.outcome firstRequest accepted missing ∧ mock.outcome firstRequest base missing ∧
    accepted.messageAccepted = true ∧ base.messageAccepted = false ∧
    acceptanceKnowledge missing = .unknown :=
  ⟨Outcome.missingAccepted, Outcome.missingNotAccepted, rfl, rfl, rfl⟩

/-- 同じエラーも、受付済みと未受付の両方と両立する。 -/
theorem error_allows_both :
    mock.outcome firstRequest accepted error ∧ mock.outcome firstRequest base error ∧
    acceptanceKnowledge error = .unknown :=
  ⟨Outcome.errorAccepted, Outcome.errorNotAccepted, rfl⟩

/-- 再接続後も過去の受付は両方と両立する。 -/
theorem reconnect_allows_both :
    mock.outcome firstRequest accepted reconnected ∧
    mock.outcome firstRequest base reconnected ∧ acceptanceKnowledge reconnected = .unknown :=
  ⟨Outcome.reconnectedAccepted, Outcome.reconnectedNotAccepted, rfl⟩

/-- getter がなければ、bootstrap の成功発言が存在しても null が返り得る。 -/
theorem null_does_not_prove_no_success :
    mock.outcome (.lastMessage session) lastUnavailable { reply := some (.last none) } ∧
    lastUnavailable.lastAtGet = some bootstrap :=
  ⟨Outcome.lastUnsupported, rfl⟩

/-- bootstrap は最後の発言の候補だが、発言一覧には含まれない。 -/
theorem bootstrap_not_in_list :
    bootstrap.message ∉ retainedMessages history.historyAtList := by
  decide

/-- 異なる session の受付を、要求対象の受付確認として提示できない。 -/
theorem wrong_session_is_not_sound :
    ¬ ResponseSound firstRequest { accepted with session := 2 } ackNext := by
  simp [ResponseSound, firstRequest, accepted, base, session, ackNext]

/-- 未受付の通常投入に対して受付確認を返すことは許されない。 -/
theorem false_ack_is_not_sound : ¬ ResponseSound firstRequest base ackNext := by
  simp [ResponseSound, firstRequest, base, session, ackNext]

/-- 異なる質問の記録を今回の回答成功として示せない。 -/
theorem wrong_answer_is_not_sound :
    ¬ ResponseSound answerRequest
      { answered with answerRecorded := some ⟨8, "はい", some true⟩ }
      { reply := some (.answered 7 (some true)) } := by
  simp [ResponseSound, answerRequest, answered, base, session, record]

/-- 活動の事実と違う分類を返すことは許されない。 -/
theorem false_activity_is_not_sound :
    ¬ ResponseSound (.observe session) observed
      { reply := some (.observed { sessionView with workStatus := some .waiting }) } := by
  simp [ResponseSound, observed, base, session, sessionView, status]

/-- 一覧の実際の inbound と違う内容を示すことは許されない。 -/
theorem false_inbound_is_not_sound :
    ¬ ResponseSound (.listMessages session query) history
      { reply := some (.messages ⟨[{ combined.message with inbound := "別の入力" }], true⟩) } := by
  simp [ResponseSound, history, base, session, query, MessageQuery.valid, messagePage,
    retainedMessages, insertMessage, matchesQuery, bootstrap, combined, later]

#guard Delivery.next.intent == ⟨.nextEligible, false⟩
#guard Delivery.idle.intent == ⟨.whenQuiet, false⟩
#guard Delivery.interrupt.intent == ⟨.nextEligible, true⟩
#guard Shutdown.close.worktreeIntent == .preserveForResume
#guard Shutdown.exit.worktreeIntent == .cleanupWhenApplicable
#guard acceptanceKnowledge missing == .unknown
#guard acceptanceKnowledge reconnected == .unknown
#guard messagePage history.historyAtList query == page

end External.Ensemble.Example
