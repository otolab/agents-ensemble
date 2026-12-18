import OperatorAgent.ThreadDialogue.Model

/-! # 対話の上部契約を確かめる有限履歴

例は上部の `Step` をそのまま使う。例示入力・状態は抽象的なものであり、runtime での
到達、分類の妥当性、保存の成功や最終配送を証明しない。
-/
namespace OperatorAgent.ThreadDialogue.Examples

/-- 具体的な有限入力における操作の前提を判定する。 -/
instance (s : View) (e : Event) : Decidable (Enabled s e) := by
  cases e <;> simp only [Enabled, existsThread] <;> infer_instance

/-- 定義された一段は役割条件を満たす。 -/
theorem roles (s : View) (e : Event) (t : View) (step : Step s e t) : Roles e := by
  cases e <;> simp_all [Step, Enabled, Roles, validContent]
  case append actor id content => cases content <;> cases actor <;> simp_all (config := { decide := true })

/-- どの actor も general をアーカイブできない。 -/
theorem generalArchiveForbidden (s : View) (e : Event) (t : View) (step : Step s e t) :
    GeneralArchiveForbidden e := by
  cases e <;> simp_all [Step, Enabled, GeneralArchiveForbidden]

/-- 自動記録先の選択はアーカイブ済みを除外する。 -/
theorem autoSelectionExcludesArchived (s : View) (e : Event) (t : View) (step : Step s e t) :
    AutoSelectionExcludesArchived s e := by
  cases e <;> simp_all [Step, Enabled, AutoSelectionExcludesArchived]

/-- 自動追記は先の選択と一致し、選択を迂回できない。 -/
theorem autoRouteRequiresSelection (s : View) (e : Event) (t : View) (step : Step s e t) :
    AutoRouteRequiresSelection s e := by
  cases e <;> simp_all [Step, Enabled, AutoRouteRequiresSelection]

/-- general と判断した選択と追記試行は general に向けられる。 -/
theorem generalDecisionTargetsGeneral (s : View) (e : Event) (t : View) (step : Step s e t) :
    GeneralDecisionTargetsGeneral e := by
  cases e <;> simp_all [Step, Enabled, GeneralDecisionTargetsGeneral]
  case selectRoute intent sources id body => cases intent <;> simp_all
  case route intent sources id body written => cases intent <;> simp_all

/-- 通知の受領には、先にその通知が生成されている必要がある。 -/
theorem noticeNeedsPush (s : View) (e : Event) (t : View) (step : Step s e t) :
    NoticeNeedsPush s e := by
  cases e <;> simp_all [Step, Enabled, NoticeNeedsPush]

/-- operator の内容は、同じスレッドの通知を受けたうえで履歴から観測する。 -/
theorem operatorEntryNeedsNotice (s : View) (e : Event) (t : View) (step : Step s e t) :
    OperatorEntryNeedsNotice s e := by
  cases e <;> simp_all [Step, Enabled, OperatorEntryNeedsNotice]

/-- queue 受付の観測には同値の送信試行が必要。個別試行の相関は別途必要。 -/
theorem successNeedsAttempt (s : View) (e : Event) (t : View) (step : Step s e t) :
    SuccessNeedsAttempt s e := by
  cases e <;> simp_all [Step, Enabled, SuccessNeedsAttempt]

/-- 結果不明の観測には、追跡情報と内容が同値の送信試行が必要。試行 ID ではない。 -/
theorem unknownNeedsAttempt (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownNeedsAttempt s e := by
  cases e <;> simp_all [Step, Enabled, UnknownNeedsAttempt]

/-- 結果不明の記録にある出所は観測済みのものに限る。 -/
theorem unknownRecordNeedsOrigin (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownRecordNeedsOrigin s e := by
  cases e <;> simp_all [Step, Enabled, UnknownRecordNeedsOrigin]

/-- 不明観測は異常な tool 結果を記録し返す。 -/
theorem unknownIsReturned (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownIsReturned e t := by
  rcases step with ⟨_, rfl⟩
  cases e <;> simp [UnknownIsReturned, next]

/-- 結果不明の試行を harness は自動で送り直さない。 -/
theorem noAutoReplayUnknown (s : View) (e : Event) (t : View) (step : Step s e t) :
    NoAutoReplayUnknown e := by
  cases e <;> simp_all [Step, Enabled, NoAutoReplayUnknown]

/-- 有限履歴の各事象にも不明試行の自動再送は現れない。 -/
theorem noAutoReplayInRun {s t : View} {events : List Event} (run : Run s events t) :
    ∀ e ∈ events, NoAutoReplayUnknown e := by
  induction run with
  | nil => simp
  | @cons s u t e es one rest ih =>
    intro event member
    simp only [List.mem_cons] at member
    rcases member with rfl | member
    · exact noAutoReplayUnknown s event u one
    · exact ih event member

/-- 結果不明の観測だけでは成功とも失敗とも記録しない。 -/
theorem unknownDoesNotSettle (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownDoesNotSettle s e t := by
  rcases step with ⟨_, rfl⟩
  cases e <;> simp [UnknownDoesNotSettle, next]

/-- アーカイブへの追記試行は履歴を変えず、理由を返す。 -/
theorem archivedRejects (s : View) (e : Event) (t : View) (step : Step s e t) :
    ArchivedRejects s e t := by
  rcases step with ⟨_, rfl⟩
  cases e <;> simp_all [ArchivedRejects, next, rejectArchived]

/-- 停止と再開は保存済み view を保ち、一時状態を消す。 -/
theorem restartPreserves (s : View) (e : Event) (t : View) (step : Step s e t) :
    RestartPreserves s e t := by
  rcases step with ⟨_, rfl⟩
  cases e <;> simp [RestartPreserves, next]

/-- 一覧はアーカイブ済みスレッドを含まない。 -/
theorem archiveHidden (s : View) : ArchiveHidden s := by
  intro thread h
  simp only [listed, List.mem_filter] at h
  cases status : thread.archived <;> simp_all

/-- 履歴は追記のみで更新される。 -/
theorem appendOnly (s : View) (e : Event) (t : View) (step : Step s e t) :
    AppendOnly s t := by
  rcases step with ⟨_, rfl⟩
  cases e <;> simp [AppendOnly, next, changeThread, appendEntry, rejectArchived]
  case route =>
    rename_i intent sources id body written enabled
    cases written <;> simp_all <;> split <;> simp_all
  all_goals split <;> simp

/-- general だけがある開始状態。既読位置を証拠とみなさない。 -/
def initial : View := ⟨⟨[⟨general, 0, false⟩], [], []⟩, emptyVolatile, true⟩
/-- 初期状態から general が存在し、アーカイブされていない。 -/
theorem initialHasGeneral : PermanentGeneral initial := by
  refine ⟨⟨general, 0, false⟩, ?_, rfl⟩
  decide

/-- 先頭表現は一般的な常設の性質を含む。 -/
theorem generalHeadIsPermanent (s : View) (head : InitialView s) : PermanentGeneral s := by
  rcases head with ⟨definition, rest, threads⟩
  refine ⟨⟨general, definition, false⟩, ?_, rfl⟩
  simp [findThread, threads]

/-- 一段では general の先頭表現が保たれる。 -/
theorem generalHeadPreserved (s : View) (e : Event) (t : View) (step : Step s e t)
    (head : InitialView s) : InitialView t := by
  rcases head with ⟨definition, rest, threads⟩
  rcases step with ⟨enabled, rfl⟩
  cases e <;> simp_all [InitialView, next, Enabled, changeThread, appendEntry, rejectArchived]
  all_goals split <;> simp_all <;> try (split <;> simp_all)

/-- 有限履歴に沿って general が常設される。 -/
theorem generalAcrossRun {s t : View} {events : List Event} (run : Run s events t)
    (head : InitialView s) : PermanentGeneral t := by
  have preserved : InitialView t := by
    induction run with
    | nil => exact head
    | cons one _ ih => exact ih (generalHeadPreserved _ _ _ one head)
  exact generalHeadIsPermanent t preserved

/-- 任意の初期 view とその有限履歴について general が存在する。 -/
theorem anyInitialGeneralAcrossRun {s t : View} {events : List Event} (initialView : InitialView s)
    (run : Run s events t) : PermanentGeneral t := generalAcrossRun run initialView

/-- 例の初期状態からの任意の有限履歴で general が存在する。 -/
theorem initialGeneralAcrossRun {t : View} {events : List Event} (run : Run initial events t) :
    PermanentGeneral t := by
  apply generalAcrossRun run
  exact ⟨0, [], rfl⟩

/-- どの状態からも general のアーカイブ遷移は成立しない。 -/
theorem noGeneralArchive (s t : View) (actor : Actor) : ¬ Step s (.archive actor general) t := by
  intro step
  have forbidden := generalArchiveForbidden s _ t step
  exact forbidden rfl

/-- 初期状態から general のアーカイブ試行を拒む。 -/
theorem generalArchiveRejected : ¬ Enabled initial (.archive .operator general) := by decide

/-- 起動後に最初のイベントを受信した状態。 -/
def firstReceived := next initial (.receive 900)
/-- 最初の記録先に general を選択した状態。 -/
def firstSelected := next firstReceived (.selectRoute .general [900] general 901)
/-- 未分類の最初のイベントを general に記録した状態。 -/
def firstRecorded := next firstSelected (.route .general [900] general 901 true)

/-- 他のスレッドを作る前に general を使える有限例。必達の保証ではない。 -/
theorem firstGeneralWitness :
    Run initial [.receive 900, .selectRoute .general [900] general 901,
      .route .general [900] general 901 true] firstRecorded ∧
      firstRecorded.durable.entries = [⟨general, .assistant, .report [900] 901⟩] := by
  constructor
  · apply Run.cons (u := firstReceived)
    · constructor <;> decide
    apply Run.cons (u := firstSelected)
    · constructor <;> decide
    apply Run.cons (u := firstRecorded)
    · constructor <;> decide
    exact Run.nil _
  · decide

/-- general への書き込みが失敗した状態。 -/
def firstWriteFailed := next firstSelected (.route .general [900] general 901 false)

/-- general が常設でも、書き込み失敗を許す有限例。 -/
theorem generalWriteFailureWitness :
    Run initial [.receive 900, .selectRoute .general [900] general 901,
      .route .general [900] general 901 false] firstWriteFailed ∧
      firstWriteFailed.durable.entries = [] ∧ PermanentGeneral firstWriteFailed := by
  constructor
  · apply Run.cons (u := firstReceived)
    · constructor <;> decide
    apply Run.cons (u := firstSelected)
    · constructor <;> decide
    apply Run.cons (u := firstWriteFailed)
    · constructor <;> decide
    exact Run.nil _
  · refine ⟨by decide, ⟨⟨general, 0, false⟩, ?_, rfl⟩⟩
    decide

/-- 例の operator 依頼。 -/
def request : Request := ⟨9, 20, 30⟩
/-- スレッドを二つ作成した状態。 -/
def created1 := next initial (.create .operator 1 11)
/-- 二つ目のスレッドを作成した状態。 -/
def created2 := next created1 (.create .operator 2 22)
/-- operator が定義を変更した状態。 -/
def redefined := next created2 (.redefine .operator 1 12)
/-- operator がユーザーと対話した状態。 -/
def dialogued := next redefined (.dialogue .operator)
/-- 一つ目のイベントを受信した状態。 -/
def received1 := next dialogued (.receive 100)
/-- 一イベントの第一部分の記録先を選んだ状態。 -/
def selectedSplit1 := next received1 (.selectRoute .other [100] 1 101)
/-- 一イベントの第一部分を記録した状態。 -/
def split1 := next selectedSplit1 (.route .other [100] 1 101 true)
/-- 別の部分の記録先を選んだ状態。 -/
def selectedSplit2 := next split1 (.selectRoute .other [100] 2 102)
/-- 同じイベントの別の部分を別スレッドに記録した状態。 -/
def split2 := next selectedSplit2 (.route .other [100] 2 102 true)
/-- 過去の記録を編集せず、assistant が訂正を追記した状態。 -/
def corrected := next split2 (.append .assistant 1 (.note 103))
/-- 接続エラーに関する二つ目のイベントを受信した状態。 -/
def received2 := next corrected (.receive 200)
/-- 未分類と判断した一件の記録先に general を選んだ状態。 -/
def selectedGeneralSingle := next received2 (.selectRoute .general [200] general 201)
/-- 未分類と判断した一件を general に記録した状態。判断の正確さはモデル外。 -/
def generalSingle := next selectedGeneralSingle (.route .general [200] general 201 true)
/-- 複数イベントをまとめる先に general を選んだ状態。 -/
def selectedGrouped := next generalSingle (.selectRoute .general [100, 200] general 300)
/-- 複数イベントを general にまとめた状態。 -/
def grouped := next selectedGrouped (.route .general [100, 200] general 300 true)
/-- operator が一つ目のスレッドを pull した状態。 -/
def pulled := next grouped (.pull .operator 1)
/-- 既読位置を別途記録した状態。pull 直後の記録を保証する意味ではない。 -/
def positioned := next pulled (.recordPosition 1 1)
/-- operator が通常メッセージをスレッドに書いた状態。 -/
def messageWritten := next positioned (.append .operator 1 (.note 104))
/-- assistant が通常メッセージのスレッドの通知を受け取った状態。 -/
def messageNotified := next messageWritten (.receiveNotice ⟨1, .operator, .note 104⟩)
/-- assistant が通常メッセージを元スレッド付きで観測した状態。 -/
def messageReceived := next messageNotified (.receiveOperatorEntry ⟨1, .operator, .note 104⟩)
/-- operator が依頼を書いた状態。 -/
def requested := next messageReceived (.append .operator 1 (.request request))
/-- assistant が operator の書き込み通知を受け取った状態。 -/
def notified := next requested (.receiveNotice ⟨1, .operator, .request request⟩)
/-- assistant が依頼を元スレッド付きで観測した状態。 -/
def requestReceived := next notified (.receiveOperatorEntry ⟨1, .operator, .request request⟩)
/-- assistant が同じ依頼を送信試行した状態。 -/
def attempted := next requestReceived (.send .assistant (some 1) request)
/-- 送信結果が不明であると観測した状態。 -/
def unknown := next attempted (.observeUnknown (some 1) request)
/-- 結果不明をスレッドへ記録した状態。 -/
def unknownRecorded := next unknown (.recordUnknown 1 (some 1) request)
/-- operator が結果不明の記録を pull した状態。 -/
def unknownPulled := next unknownRecorded (.pull .operator 1)
/-- 基底 view で新たな送信を試みた状態。LLM 判断は Agent 観測層で表す。 -/
def retried := next unknownPulled (.send .assistant (some 1) request)
/-- 外部からの queue 受付の根拠を観測した状態。処理完了ではない。 -/
def observed := next retried (.observeSuccess (some 1) request)
/-- 有効な自動記録先を選んだ状態。まだ追記していない。 -/
def selectedBeforeArchive := next observed (.selectRoute .other [100] 1 401)
/-- 選択後、追記前にスレッドをアーカイブした状態。 -/
def archived := next selectedBeforeArchive (.archive .operator 1)
/-- アーカイブ済みへの手動追記を拒否した状態。 -/
def rejectedManual := next archived (.append .operator 1 (.note 400))
/-- アーカイブ済みへの自動追記を拒否した状態。 -/
def rejectedAuto := next rejectedManual (.route .other [100] 1 401 true)
/-- 停止した状態。 -/
def stopped := next rejectedAuto .stop
/-- 再開した状態。 -/
def restarted := next stopped .restart

/-- 同じ初期状態から分割・統合・pull・依頼・送信・拒否・再開まで続く有限履歴。 -/
theorem dialogueWitness :
    Run initial [.create .operator 1 11, .create .operator 2 22,
      .redefine .operator 1 12, .dialogue .operator,
      .receive 100, .selectRoute .other [100] 1 101, .route .other [100] 1 101 true,
      .selectRoute .other [100] 2 102, .route .other [100] 2 102 true,
      .append .assistant 1 (.note 103), .receive 200, .selectRoute .general [200] general 201,
      .route .general [200] general 201 true, .selectRoute .general [100, 200] general 300,
      .route .general [100, 200] general 300 true, .pull .operator 1, .recordPosition 1 1,
      .append .operator 1 (.note 104), .receiveNotice ⟨1, .operator, .note 104⟩,
      .receiveOperatorEntry ⟨1, .operator, .note 104⟩,
      .append .operator 1 (.request request), .receiveNotice ⟨1, .operator, .request request⟩,
      .receiveOperatorEntry ⟨1, .operator, .request request⟩, .send .assistant (some 1) request,
      .observeUnknown (some 1) request, .recordUnknown 1 (some 1) request, .pull .operator 1,
      .send .assistant (some 1) request,
      .observeSuccess (some 1) request, .selectRoute .other [100] 1 401, .archive .operator 1,
      .append .operator 1 (.note 400), .route .other [100] 1 401 true, .stop, .restart] restarted := by
  apply Run.cons (u := created1) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := created2) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := redefined) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := dialogued) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := received1) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := selectedSplit1) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := split1) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := selectedSplit2) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := split2) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := corrected) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := received2) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := selectedGeneralSingle) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := generalSingle) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := selectedGrouped) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := grouped) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := pulled) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := positioned) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := messageWritten) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := messageNotified) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := messageReceived) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := requested) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := notified) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := requestReceived) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := attempted) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := unknown) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := unknownRecorded) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := unknownPulled) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := retried) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := observed) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := selectedBeforeArchive) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := archived) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := rejectedManual) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := rejectedAuto) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := stopped) <;> first | (constructor <;> decide) | skip
  apply Run.cons (u := restarted) <;> first | (constructor <;> decide) | skip

/-- 二つの記録は同じ受信イベントから異なる内容と宛先を選んだものである。 -/
theorem splitFacts :
    split2.durable.entries = [⟨1, .assistant, .report [100] 101⟩,
      ⟨2, .assistant, .report [100] 102⟩] := by decide

/-- 二つのイベントを general の一件の記録にまとめた。 -/
theorem groupedFacts :
    grouped.durable.entries.contains ⟨general, .assistant, .report [100, 200] 300⟩ = true := by decide

/-- pull は対象スレッドの記録を返し、依頼と送信試行は別の段で発生する。 -/
theorem pullAndSendFacts :
    pulled.volatile.lastPull = some (1, [⟨1, .assistant, .report [100] 101⟩,
      ⟨1, .assistant, .note 103⟩]) ∧
    messageReceived.volatile.receivedEntries.contains ⟨1, .operator, .note 104⟩ = true ∧
    notified.volatile.lastNotice = some 1 ∧
    requestReceived.volatile.receivedEntries.contains ⟨1, .operator, .request request⟩ = true ∧
    attempted.volatile.attempts = [(some 1, request)] ∧ attempted.volatile.successes = [] ∧
    observed.volatile.successes = [(some 1, request)] := by decide

/-- 通常メッセージの追記、対応する通知の受領と出所付き内容観測をつなぐ。 -/
theorem operatorMessageWitness :
    Run positioned [.append .operator 1 (.note 104),
      .receiveNotice ⟨1, .operator, .note 104⟩,
      .receiveOperatorEntry ⟨1, .operator, .note 104⟩] messageReceived ∧
    messageWritten.durable.entries.contains ⟨1, .operator, .note 104⟩ = true ∧
    messageWritten.volatile.notifications.contains ⟨1, .operator, .note 104⟩ = true ∧
    messageNotified.volatile.receivedNotices.contains ⟨1, .operator, .note 104⟩ = true ∧
    messageReceived.volatile.receivedEntries.contains ⟨1, .operator, .note 104⟩ = true := by
  constructor
  · apply Run.cons (u := messageWritten)
    · constructor <;> decide
    apply Run.cons (u := messageNotified)
    · constructor <;> decide
    apply Run.cons (u := messageReceived)
    · constructor <;> decide
    exact Run.nil _
  · decide

/-- 同じ通常メッセージを一つ目のスレッドに書く。 -/
def twinNote1 := next created2 (.append .operator 1 (.note 500))
/-- 同じ通常メッセージを二つ目のスレッドにも書く。 -/
def twinNote2 := next twinNote1 (.append .operator 2 (.note 500))
/-- 一つ目の書き込みの通知を受け取る。 -/
def twinNoteNotice := next twinNote2 (.receiveNotice ⟨1, .operator, .note 500⟩)
/-- 一つ目の書き込みの内容を観測する。 -/
def twinNoteReceived := next twinNoteNotice (.receiveOperatorEntry ⟨1, .operator, .note 500⟩)
/-- 同値の構造化 Request を一つ目のスレッドに書く。同一依頼かは決めない。 -/
def twinRequest1 := next twinNoteReceived (.append .operator 1 (.request request))
/-- 同値の Request を二つ目のスレッドにも書く。同一依頼かは決めない。 -/
def twinRequest2 := next twinRequest1 (.append .operator 2 (.request request))
/-- 一つ目の依頼の通知を受け取る。 -/
def twinRequestNotice1 := next twinRequest2 (.receiveNotice ⟨1, .operator, .request request⟩)
/-- 一つ目の依頼を元スレッド付きで観測する。 -/
def twinRequestReceived1 := next twinRequestNotice1 (.receiveOperatorEntry ⟨1, .operator, .request request⟩)
/-- 一つ目の依頼を送信試行する。 -/
def twinAttempt1 := next twinRequestReceived1 (.send .assistant (some 1) request)
/-- 二つ目の依頼の通知を受け取る。 -/
def twinRequestNotice2 := next twinAttempt1 (.receiveNotice ⟨2, .operator, .request request⟩)
/-- 二つ目の依頼を元スレッド付きで観測する。 -/
def twinRequestReceived2 := next twinRequestNotice2 (.receiveOperatorEntry ⟨2, .operator, .request request⟩)
/-- 二つ目の依頼も、その出所で送信試行した状態。 -/
def twinAttempt2 := next twinRequestReceived2 (.send .assistant (some 2) request)
/-- 一つ目の送信が結果不明となった状態。 -/
def twinUnknown := next twinRequestReceived2 (.observeUnknown (some 1) request)

/--
同値の内容でも受領の出所を区別する有限例。後続の別出所での送信と結果不明は別分岐。
送信の出所は追跡情報であり harness の送信停止条件ではない。
-/
theorem distinctOriginsWitness :
    Run created2 [.append .operator 1 (.note 500), .append .operator 2 (.note 500),
      .receiveNotice ⟨1, .operator, .note 500⟩, .receiveOperatorEntry ⟨1, .operator, .note 500⟩,
      .append .operator 1 (.request request), .append .operator 2 (.request request),
      .receiveNotice ⟨1, .operator, .request request⟩,
      .receiveOperatorEntry ⟨1, .operator, .request request⟩, .send .assistant (some 1) request,
      .receiveNotice ⟨2, .operator, .request request⟩,
      .receiveOperatorEntry ⟨2, .operator, .request request⟩] twinRequestReceived2 ∧
    twinNote2.durable.entries.contains ⟨2, .operator, .note 500⟩ = true ∧
    ¬ Enabled twinNoteNotice (.receiveOperatorEntry ⟨2, .operator, .note 500⟩) ∧
    twinRequest2.durable.entries.contains ⟨2, .operator, .request request⟩ = true ∧
    Enabled twinRequestReceived1 (.send .assistant (some 2) request) ∧
    Step twinRequestReceived2 (.send .assistant (some 2) request) twinAttempt2 ∧
    twinAttempt2.volatile.attempts = [(some 1, request), (some 2, request)] ∧
    Step twinRequestReceived2 (.observeUnknown (some 1) request) twinUnknown ∧
    twinUnknown.volatile.lastUnknown = some (some 1, request) ∧
    ¬ Enabled twinUnknown (.autoReplayUnknown (some 1) request) ∧
    Enabled twinUnknown (.send .assistant (some 2) request) := by
  constructor
  · apply Run.cons (u := twinNote1) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinNote2) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinNoteNotice) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinNoteReceived) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinRequest1) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinRequest2) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinRequestNotice1) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinRequestReceived1) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinAttempt1) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinRequestNotice2) <;> first | (constructor <;> decide) | skip
    apply Run.cons (u := twinRequestReceived2) <;> first | (constructor <;> decide) | skip
  · refine ⟨by decide, by decide, by decide, by decide, ?_, by decide, ?_, by decide, by decide, by decide⟩
    · constructor <;> decide
    · constructor <;> decide

/-- 不明は成功・失敗ではなく、異常結果を返す。スレッド記録は任意。 -/
theorem unknownFacts :
    unknown.volatile.successes = [] ∧ unknown.volatile.failures = [] ∧
    unknown.volatile.lastUnknown = some (some 1, request) ∧
    ¬ Enabled unknown (.autoReplayUnknown (some 1) request) ∧
    Enabled unknown (.send .assistant (some 1) request) ∧
    unknownRecorded.durable.entries.contains ⟨1, .assistant, .unknown (some 1) request⟩ = true ∧
    unknownPulled.volatile.lastPull = some (1, [⟨1, .assistant, .report [100] 101⟩,
      ⟨1, .assistant, .note 103⟩, ⟨1, .operator, .note 104⟩,
      ⟨1, .operator, .request request⟩, ⟨1, .assistant, .unknown (some 1) request⟩]) := by decide

/-- pull 自体は既読位置の記録を伴わず、記録が遅れてもよい。 -/
theorem positionMayLag : pulled.durable.readPositions = [] := by decide

/-- 有効な選択は可能だが、アーカイブ後の選択や選択の迂回はできない。 -/
theorem selectionFacts :
    Enabled received1 (.selectRoute .other [100] 1 101) ∧
    ¬ Enabled archived (.selectRoute .other [100] 1 401) ∧
    ¬ Enabled received1 (.route .other [100] 1 101 true) ∧
    ¬ Enabled selectedSplit1 (.route .other [100] 2 101 true) := by decide

/-- 有効な選択の後にアーカイブされ、手動・選択済み自動追記が拒否される有限履歴。 -/
theorem selectionArchiveRaceWitness :
    Run observed [.selectRoute .other [100] 1 401, .archive .operator 1,
      .append .operator 1 (.note 400), .route .other [100] 1 401 true] rejectedAuto ∧
    isArchived observed 1 = false ∧ isArchived archived 1 = true ∧
    ¬ Enabled archived (.selectRoute .other [100] 1 401) ∧
    rejectedManual.durable.entries = archived.durable.entries ∧
    rejectedAuto.durable.entries = archived.durable.entries ∧
    rejectedManual.volatile.rejectedArchive = some 1 ∧
    rejectedAuto.volatile.rejectedArchive = some 1 ∧
    rejectedAuto.volatile.selectedRoute = none := by
  constructor
  · apply Run.cons (u := selectedBeforeArchive)
    · constructor <;> decide
    apply Run.cons (u := archived)
    · constructor <;> decide
    apply Run.cons (u := rejectedManual)
    · constructor <;> decide
    apply Run.cons (u := rejectedAuto)
    · constructor <;> decide
    exact Run.nil _
  · decide

/-- 手動・自動の拒否は履歴を変えず、一覧にもアーカイブ済みを載せない。 -/
theorem archiveFacts :
    rejectedManual.durable.entries = archived.durable.entries ∧
    rejectedAuto.durable.entries = archived.durable.entries ∧
    rejectedManual.volatile.rejectedArchive = some 1 ∧
    rejectedAuto.volatile.rejectedArchive = some 1 ∧
    (listed archived).map Thread.id = [0, 2] := by decide

/-- 再開後も保存済み view は残り、一時的な受信や送信観測は消える。 -/
theorem restartFacts :
    restarted.durable = archived.durable ∧ restarted.volatile = emptyVolatile ∧
    restarted.durable.readPositions = [(1, 1)] := by decide

/-- general と判断した内容の記録先に別のスレッドを選べない。 -/
theorem generalToOtherRejected :
    ¬ Enabled received2 (.selectRoute .general [200] 2 201) := by decide

/-- assistant による作成やユーザー対話は許可されない。 -/
theorem forbiddenRoles :
    ¬ Enabled initial (.create .assistant 3 33) ∧
    ¬ Enabled initial (.dialogue .assistant) := by decide

end OperatorAgent.ThreadDialogue.Examples
