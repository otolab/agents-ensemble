import Ensemble.Flow.ThreadDialogue

/-! # 対話の上部契約を確かめる有限履歴

例は上部の `Step` をそのまま使う。例示入力・状態は抽象的なものであり、runtime での
到達、分類の妥当性、保存の成功や最終配送を証明しない。
-/
namespace Ensemble.Flow.ThreadDialogue.Examples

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

/-- 定義された一段は受領した書き込みの元スレッドから送信する。 -/
theorem sendRequiresOrigin (s : View) (e : Event) (t : View) (step : Step s e t) :
    SendRequiresOrigin s e := by
  cases e <;> simp_all [Step, Enabled, SendRequiresOrigin]

/-- 成功の観測には同じ依頼の送信試行が必要である。 -/
theorem successNeedsAttempt (s : View) (e : Event) (t : View) (step : Step s e t) :
    SuccessNeedsAttempt s e := by
  cases e <;> simp_all [Step, Enabled, SuccessNeedsAttempt]

/-- 結果不明の観測には、元スレッドと依頼が一致する送信試行が必要。 -/
theorem unknownNeedsAttempt (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownNeedsAttempt s e := by
  cases e <;> simp_all [Step, Enabled, UnknownNeedsAttempt]

/-- 結果不明の記録にある出所は観測済みのものに限る。 -/
theorem unknownRecordNeedsOrigin (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownRecordNeedsOrigin s e := by
  cases e <;> simp_all [Step, Enabled, UnknownRecordNeedsOrigin]

/-- 再試行許可は現在の結果不明が記録済みの場合に限る。 -/
theorem retryNeedsUnknownRecord (s : View) (e : Event) (t : View) (step : Step s e t) :
    RetryNeedsUnknownRecord s e := by
  cases e <;> simp_all [Step, Enabled, RetryNeedsUnknownRecord]

/-- 結果不明による再送停止の責務がある依頼は送信しない。 -/
theorem unknownBlocksSend (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownBlocksSend s e := by
  cases e <;> simp_all [Step, Enabled, UnknownBlocksSend]

/-- 結果不明の観測だけでは成功とも失敗とも記録しない。 -/
theorem unknownDoesNotSettle (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownDoesNotSettle s e t := by
  rcases step with ⟨_, rfl⟩
  cases e <;> simp [UnknownDoesNotSettle, next]

/-- 結果不明による再送停止は同じ依頼の明示的な再試行許可まで残る。 -/
theorem unknownUntilDecision (s : View) (e : Event) (t : View) (step : Step s e t) :
    UnknownUntilDecision s e t := by
  rcases step with ⟨enabled, rfl⟩
  intro request pending noDecision
  cases e <;> simp_all [next, Enabled, changeThread, appendEntry, rejectArchived]
  all_goals first | (split <;> simp_all <;> try (split <;> simp_all)) | exact Ne.symm noDecision

/-- 同じ依頼の再試行を許可しない有限履歴では、結果不明の責務が残る。 -/
theorem unknownAcrossRun {s t : View} {events : List Event} {request : Request}
    (run : Run s events t) (pending : s.pendingUnknown.contains request = true)
    (noDecision : ∀ e ∈ events, e ≠ .authorizeRetry .operator request) :
    t.pendingUnknown.contains request = true := by
  induction run with
  | nil => exact pending
  | @cons s u t e es one rest ih =>
    have nextPending := unknownUntilDecision s e u one request pending (noDecision e (by simp))
    apply ih nextPending
    intro event member
    exact noDecision event (by simp [member])

/--
同一依頼の分類が漏れないという外部責務の下で、判断なしの有限履歴の後に同じ依頼を送れない。
外部相関の正しさを証明するものではない。
-/
theorem noSendWithoutDecision {s t u : View} {events : List Event} {origin : Nat}
    {pendingRequest sentRequest : Request} {focused : Bool} {same : Actor → Nat → Request → Prop}
    (run : Run s events t) (pending : s.pendingUnknown.contains pendingRequest = true)
    (noDecision : ∀ e ∈ events, e ≠ .authorizeRetry .operator pendingRequest)
    (coverage : FocusCoverage same (.send .assistant origin sentRequest focused))
    (sameRequest : same .assistant origin sentRequest)
    (send : Step t (.send .assistant origin sentRequest focused) u) : False := by
  have remains := unknownAcrossRun run pending noDecision
  have focusedTrue : focused = true := coverage sameRequest
  have blocked := unknownBlocksSend t (.send .assistant origin sentRequest focused) u send
  have empty : t.pendingUnknown = [] := blocked focusedTrue
  simp [empty] at remains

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
def initial : View := ⟨⟨[⟨general, 0, false⟩], [], []⟩, emptyVolatile, [], [], [], true⟩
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
def attempted := next requestReceived (.send .assistant 1 request true)
/-- 送信結果が不明であると観測した状態。 -/
def unknown := next attempted (.observeUnknown 1 request)
/-- 結果不明をスレッドへ記録した状態。 -/
def unknownRecorded := next unknown (.recordUnknown 1 1 request)
/-- operator が結果不明の記録を pull した状態。 -/
def unknownPulled := next unknownRecorded (.pull .operator 1)
/-- operator が同じ依頼の再試行を明示的に許した状態。 -/
def authorized := next unknownPulled (.authorizeRetry .operator request)
/-- 明示的な判断の後に同じ依頼を再試行した状態。 -/
def retried := next authorized (.send .assistant 1 request true)
/-- 外部からの成功の根拠を観測した状態。 -/
def observed := next retried (.observeSuccess 1 request)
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
      .receiveOperatorEntry ⟨1, .operator, .request request⟩, .send .assistant 1 request true,
      .observeUnknown 1 request, .recordUnknown 1 1 request, .pull .operator 1,
      .authorizeRetry .operator request, .send .assistant 1 request true,
      .observeSuccess 1 request, .selectRoute .other [100] 1 401, .archive .operator 1,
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
  apply Run.cons (u := authorized) <;> first | (constructor <;> decide) | skip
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
    attempted.volatile.attempts = [(1, request)] ∧ attempted.volatile.successes = [] ∧
    observed.volatile.successes = [(1, request)] := by decide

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
def twinAttempt1 := next twinRequestReceived1 (.send .assistant 1 request true)
/-- 二つ目の依頼の通知を受け取る。 -/
def twinRequestNotice2 := next twinAttempt1 (.receiveNotice ⟨2, .operator, .request request⟩)
/-- 二つ目の依頼を元スレッド付きで観測する。 -/
def twinRequestReceived2 := next twinRequestNotice2 (.receiveOperatorEntry ⟨2, .operator, .request request⟩)
/-- 二つ目の依頼も、その出所で送信試行した状態。 -/
def twinAttempt2 := next twinRequestReceived2 (.send .assistant 2 request true)
/-- 一つ目の送信が結果不明となった状態。 -/
def twinUnknown := next twinRequestReceived2 (.observeUnknown 1 request)

/--
同値の内容でも出所を区別する有限例。不明後の二つの条件は別分岐であり、偽の分類が
正しいかは外部相関による。元スレッドや同値性で同一依頼を決める例ではない。
-/
theorem distinctOriginsWitness :
    Run created2 [.append .operator 1 (.note 500), .append .operator 2 (.note 500),
      .receiveNotice ⟨1, .operator, .note 500⟩, .receiveOperatorEntry ⟨1, .operator, .note 500⟩,
      .append .operator 1 (.request request), .append .operator 2 (.request request),
      .receiveNotice ⟨1, .operator, .request request⟩,
      .receiveOperatorEntry ⟨1, .operator, .request request⟩, .send .assistant 1 request true,
      .receiveNotice ⟨2, .operator, .request request⟩,
      .receiveOperatorEntry ⟨2, .operator, .request request⟩] twinRequestReceived2 ∧
    twinNote2.durable.entries.contains ⟨2, .operator, .note 500⟩ = true ∧
    ¬ Enabled twinNoteNotice (.receiveOperatorEntry ⟨2, .operator, .note 500⟩) ∧
    twinRequest2.durable.entries.contains ⟨2, .operator, .request request⟩ = true ∧
    Enabled twinRequestReceived1 (.send .assistant 1 request true) ∧
    ¬ Enabled twinRequestReceived1 (.send .assistant 2 request true) ∧
    Step twinRequestReceived2 (.send .assistant 2 request true) twinAttempt2 ∧
    twinAttempt2.volatile.attempts = [(1, request), (2, request)] ∧
    Step twinRequestReceived2 (.observeUnknown 1 request) twinUnknown ∧
    twinUnknown.unknownOrigins.contains (1, request) = true ∧
    ¬ Enabled twinUnknown (.send .assistant 2 request true) ∧
    Enabled twinUnknown (.send .assistant 2 request false) := by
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
  · refine ⟨by decide, by decide, by decide, by decide, by decide, ?_, by decide, ?_, by decide, by decide, by decide⟩
    · constructor <;> decide
    · constructor <;> decide

/-- 結果不明は成功・失敗ではなく、記録と pull により判断へ戻る。 -/
theorem unknownFacts :
    unknown.volatile.successes = [] ∧ unknown.volatile.failures = [] ∧
    ¬ Enabled unknown (.send .assistant 1 request true) ∧
    unknown.unknownOrigins.contains (1, request) = true ∧
    unknownRecorded.durable.entries.contains ⟨1, .assistant, .unknown 1 request⟩ = true ∧
    unknownPulled.volatile.lastPull = some (1, [⟨1, .assistant, .report [100] 101⟩,
      ⟨1, .assistant, .note 103⟩, ⟨1, .operator, .note 104⟩,
      ⟨1, .operator, .request request⟩, ⟨1, .assistant, .unknown 1 request⟩]) ∧
    unknownRecorded.unrecordedUnknown = [] ∧ authorized.pendingUnknown = [] := by decide

/-- 再試行後に再び結果不明を観測した状態。 -/
def unknownAgain := next retried (.observeUnknown 1 request)

/-- 古い不明記録だけでは、新たな結果不明後の再試行を許可できない。 -/
theorem staleUnknownRecordRejected :
    unknownAgain.unrecordedUnknown.contains request = true ∧
    ¬ Enabled unknownAgain (.authorizeRetry .operator request) := by decide

/-- 結果不明の後に停止した状態。 -/
def unknownStopped := next unknown .stop
/-- 結果不明の後に停止・再開した状態。 -/
def unknownRestarted := next unknownStopped .restart

/--
不明後は、送信内容の値が変わっても焦点内と分類された送信を止める。焦点外の分類の
正しさは外部相関に依存するため、この例だけでは実際の別依頼と証明しない。
-/
theorem focusedClassificationWitness :
    ¬ Enabled unknown (.send .assistant 1 ⟨9, 21, 30⟩ true) ∧
    Enabled unknown (.send .assistant 1 request false) := by decide

/-- 停止・再開だけでは再送を許さない例。論理的責務の実際の復元は未接続。 -/
theorem unknownRestartWitness :
    Run unknown [.stop, .restart] unknownRestarted ∧
    unknownRestarted.pendingUnknown.contains request = true ∧
    unknownRestarted.unknownOrigins.contains (1, request) = true ∧
    ¬ Enabled unknownRestarted (.send .assistant 1 request true) := by
  constructor
  · apply Run.cons (u := unknownStopped)
    · constructor <;> decide
    apply Run.cons (u := unknownRestarted)
    · constructor <;> decide
    exact Run.nil _
  · decide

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

/-- 受領していない元スレッドを出所とする送信は許可されない。 -/
theorem unreceivedOriginRejected :
    ¬ Enabled requestReceived (.send .assistant 2 request true) := by decide

/-- assistant による作成やユーザー対話は許可されない。 -/
theorem forbiddenRoles :
    ¬ Enabled initial (.create .assistant 3 33) ∧
    ¬ Enabled initial (.dialogue .assistant) := by decide

end Ensemble.Flow.ThreadDialogue.Examples
