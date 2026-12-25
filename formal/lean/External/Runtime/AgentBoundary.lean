/-! # Pi AgentSession への prompt についての問い（#1210）

開始は prompt 呼出し、決着はその Promise の resolve / reject。agent_end、agent_settled、
idle、書込みと再読込は別の観測である。前半は旧候補と観測条件、後半は合意された採用契約。
採用契約は Agent の義務の宣言であり、Pi が一般に適合するという公理ではない。
-/
namespace External.Runtime.AgentBoundary

/-- 一つの prompt または abort の Promise。resolve は成功応答を意味しない。 -/
inductive PromiseState where
  | pending | resolved | rejected
  deriving DecidableEq, BEq, Repr

/-- 選択した branch 上での今回の entry の根拠。ID は抽象 entry ID である。
absentOnChain は完全性の外部根拠を伴う論理的不在で、物理的な不存在ではない。 -/
inductive Evidence where
  | unknown | absentOnChain | present (entryId : Nat)
  deriving DecidableEq, BEq, Repr

/-- 利用側で検討する条件。いずれも Pi や全 harness 経路の実際の保証ではない。 -/
structure UseConditions where
  serialCalls : Bool := false
  noPromptInListener : Bool := false
  noConcurrentInjection : Bool := false
  noBranchChange : Bool := false
  knownExtensions : Bool := false
  exclusiveWriter : Bool := false
  deriving DecidableEq, BEq, Repr

/-- 直列利用、listener、注入、branch、extension、writer の条件をすべて置く。 -/
def UseConditions.hold (u : UseConditions) : Bool :=
  u.serialCalls && u.noPromptInListener && u.noConcurrentInjection &&
    u.noBranchChange && u.knownExtensions && u.exclusiveWriter

/-- 一つの prompt の上層 view。ID は観測側の ghost で Pi が返す ID ではない。
abort はこの call への外部相関根拠がある abort の Promise 観測で、停止等を意味しない。
idle は最後の既知の prompt / abort 呼出し・決着・agentStart より後の観測値であり、
未観測の変化や現在時刻での状態を保証しない。settledForCall も別途相関した観測である。
reopened は実ファイルを読み直した観測で、raw から自動生成しない。 -/
structure View where
  callId : Nat
  prompt : PromiseState
  abort : Option PromiseState
  idle : Option Bool
  settledForCall : Bool
  currentInput : Evidence
  currentAssistant : Evidence
  reopened : Option (List Nat)
  steering : List Nat
  followUp : List Nat
  use : UseConditions
  deriving DecidableEq, BEq, Repr

/-- 今回の入力と assistant の論理追記の根拠。assistant は error 等も含み、成功本文ではない。 -/
def CurrentWrites (v : View) : Prop :=
  match v.currentInput, v.currentAssistant with
  | .present _, .present _ => True
  | _, _ => False

/-- 明示的な再 open 観測に、今回と相関した二つの entry ID が含まれる。 -/
def ReopenedCurrentWrites (v : View) : Prop :=
  match v.currentInput, v.currentAssistant, v.reopened with
  | .present input, .present response, some ids => input ∈ ids ∧ response ∈ ids
  | _, _, _ => False

/-- Q0: 無条件に prompt が resolve したなら今回の入力と assistant が論理追記済みか。
候補要求であり、handled や書込み失敗を排除する前提はない。 -/
def Q0ResolveHasCurrentWrites (v : View) : Prop :=
  v.prompt = .resolved → CurrentWrites v

/-- Q1: 利用条件下で resolve したなら、相関済み settled、idle と今回の書込みを
確認できるかという候補要求。利用条件だけからこれらを導く保証は置かない。 -/
def Q1ControlledResolve (v : View) : Prop :=
  v.use.hold = true → v.prompt = .resolved →
    v.settledForCall = true ∧ v.idle = some true ∧ CurrentWrites v

/-- Q1 の強い読み: 論理追記だけでなく、実際の再 open にも今回の二 entry がある。 -/
def Q1Readback (v : View) : Prop :=
  v.use.hold = true → v.prompt = .resolved → ReopenedCurrentWrites v

/-- Q2 の入力条件: この prompt に外部相関した abort と対象 prompt が決着した。
両方とも resolve / reject を含む。
これ自体は stopReason / settled の aborted、停止完了、副作用の停止、履歴や queue の消去、
今後の再利用を意味しない。相関が得られない場合は条件を確認できない。 -/
def BothAwaited (v : View) : Prop :=
  (v.abort = some .resolved ∨ v.abort = some .rejected) ∧
    (v.prompt = .resolved ∨ v.prompt = .rejected)

/-- Q2 の候補要求: 両 Promise 決着後に session idle を観測できるか。 -/
def Q2AwaitedIsIdle (v : View) : Prop := BothAwaited v → v.idle = some true

/-- Q2 の別の候補: 両 Promise 決着後に二つの queue の値が空か。queue の値は
未観測時にも初期値 [] が入り、観測の有無・時点は別の外部根拠を要する。この view 自体は
決着後の観測と保証しない。履歴の消去とは別。 -/
def Q2AwaitedQueuesEmpty (v : View) : Prop :=
  BothAwaited v → v.steering = [] ∧ v.followUp = []

/-! ## ensemble が採用する Agent 契約

この節は上記の観測 view や Pi reducer と独立した仕様。記録の Nat は内容と今回の呼出しを
識別する抽象値であり、Pi が返す公開 ID ではない。論理列は永続化可能な session の同一列
に正常に確定した message の値の写し。`inMemory`、物理 fsync、crash 後の残存、再 open、
projection と context の関係は扱わない。取得や再開の詳細は #1213。
-/
/-- 呼出し側の義務。注入の禁止や queue 空は含まない。
`sameLog` は同一列、排他的な外部 writer、branch 変更・旧記録の破壊的変更なしを意味し、
同一 manager に直列化された注入・extension の追記は許す。`managedExtensions` は handled と
変換 / replacement の管理、入力・応答の帰属と役割を損なわない方針を含む。
listener は例外や再入で必要な処理を妨げない。`persistentSession` は inMemory を除く。 -/
structure AgentUse where
  serialPrompt : Bool
  managedExtensions : Bool
  sameLog : Bool
  listenerSafe : Bool
  persistentSession : Bool
  deriving DecidableEq, BEq, Repr

def AgentUse.valid (u : AgentUse) : Prop :=
  u.serialPrompt = true ∧ u.managedExtensions = true ∧ u.sameLog = true ∧
    u.listenerSafe = true ∧ u.persistentSession = true

/-- 応答の stop 分類。空本文は stop を妨げない。 -/
inductive RunEnd where
  | unknown | pending | stop | length | toolUse | error | aborted | deferred
  deriving DecidableEq, BEq, Repr

/-- 一つの prompt と接続面の観測。`provided` はこの call の最終応答として Agent が
提供した値で、永続列から作らない。`actualFinal` は当該処理の実際の最終応答、
`generatedAfterInput` は今回入力後に当該処理で生成された assistant の抽象 ID。
正確な対応と提供は Agent の義務であり成功の前提ではない。混合入力への応答を許し、
run 全体の最後の assistant とも限らない。実際の対応はこのモデルでは証明しない。 -/
structure PromptAttempt where
  use : AgentUse
  promise : PromiseState
  before : List Nat
  atSettlement : List Nat
  input : Nat
  provided : Option (Nat × RunEnd)
  actualFinal : Option (Nat × RunEnd)
  generatedAfterInput : List Nat
  deriving DecidableEq, BEq, Repr

/-- resolve とこの call の最終応答として提供された正常 stop のみ。保存や内部状態、
利用条件、観測の正確さは成功を定義しない。未観測から非成功を推論しない。 -/
def PromptSucceeded (p : PromptAttempt) : Prop :=
  p.promise = .resolved ∧ ∃ response, p.provided = some (response, .stop)

def Settled (p : PromiseState) : Prop := p = .resolved ∨ p = .rejected

def Preserves (before after : List Nat) : Prop := ∃ suffix, after = before ++ suffix

/-- 今回の入力と最終応答は順序付きで追加される。最上部中層・前置・後置は自由。 -/
def AddsPrompt (p : PromptAttempt) (response : Nat) : Prop :=
  ∃ leading middle suffix,
    p.atSettlement = p.before ++ leading ++ [p.input] ++ middle ++ [response] ++ suffix

/-- 採用された Agent の義務。失敗時にも同一列で確定した prefix は消さないが、
部分追記や extension の副作用を許し、reject / handled で不変とはしない。 -/
structure PromptSpec (p : PromptAttempt) : Prop where
  preserves : p.use.valid → Settled p.promise → Preserves p.before p.atSettlement
  observesFinal : p.provided = p.actualFinal
  finalGenerated : ∀ response reason, p.actualFinal = some (response, reason) →
    response ∈ p.generatedAfterInput
  successAdds : ∀ response, p.promise = .resolved → p.provided = some (response, .stop) →
    AddsPrompt p response

/-- 成功した場合、resolve 時点で旧列と順序付きの今回二件が存在する。
これは仕様からの帰結であり、Pi が仕様を満たす証明ではない。 -/
theorem successAtResolve (p : PromptAttempt) (spec : PromptSpec p)
    (success : PromptSucceeded p) :
    p.promise = .resolved ∧ Preserves p.before p.atSettlement ∧
      ∃ response, p.provided = some (response, .stop) ∧ AddsPrompt p response := by
  obtain ⟨resolved, response, provided⟩ := success
  obtain ⟨leading, middle, suffix, h⟩ := spec.successAdds response resolved provided
  refine ⟨resolved, ?_, response, provided, leading, middle, suffix, h⟩
  exact ⟨leading ++ [p.input] ++ middle ++ [response] ++ suffix, by simpa [List.append_assoc] using h⟩

/-- abort 対象の prompt を同じ記録として保持する。target の promise と最終応答は
元 prompt 決着時、idle と列は両決着後の別時点。`callerNoInterveningOps` は両決着と
idle 観測の間に caller が後続操作で状態を変えない義務で、内部 retry / compaction を
除外しない。 -/
structure AbortAttempt where
  target : PromptAttempt
  abort : PromiseState
  callerNoInterveningOps : Bool
  idleAtBoth : Bool
  before : List Nat
  atBoth : List Nat
  deriving DecidableEq, BEq, Repr

def AbortReady (a : AbortAttempt) : Prop := Settled a.abort ∧ Settled a.target.promise

/-- 両決着は reject を含む。対象 prompt の最終応答として提供された aborted 応答は
追記するが、途中応答を最終応答と仮定せず、未生成応答の生成や入力保存を要求しない。 -/
structure AbortSpec (a : AbortAttempt) : Prop where
  idle : a.target.use.valid → a.callerNoInterveningOps = true → AbortReady a → a.idleAtBoth = true
  preserves : a.target.use.valid → AbortReady a → Preserves a.before a.atBoth
  addsAborted : a.target.use.valid → AbortReady a → ∀ response,
    a.target.provided = some (response, .aborted) →
      ∃ suffix, a.atBoth = a.before ++ suffix ∧ response ∈ suffix

/-- 注入の種類、poll 時点、FIFO drain の設定。normalStop は tool と steering の処理が
残っていない通常停止の直前。poll は配送完了や永続化ではない。 -/
inductive Injection where
  | steering | followUp
  deriving DecidableEq, BEq, Repr
inductive PollPoint where
  | runStart | afterTurnTools | normalStop
  deriving DecidableEq, BEq, Repr
inductive QueueMode where
  | oneAtATime | all
  deriving DecidableEq, BEq, Repr

/-- steer は開始・turn/tool 境界、followUp は通常停止直前に処理する。
実際に poll が起きることや配送されることは要求しない。 -/
def canPoll : Injection → PollPoint → Bool
  | .steering, .runStart | .steering, .afterTurnTools | .followUp, .normalStop => true
  | _, _ => false

def drain (mode : QueueMode) (queue : List Nat) : List Nat × List Nat :=
  match mode, queue with
  | .oneAtATime, [] => ([], [])
  | .oneAtATime, x :: xs => ([x], xs)
  | .all, xs => (xs, [])

/-- 一 queue の受付・poll・abort・明示 clear の局所契約。handled はこの操作による
enqueue をしないが、extension の独立副作用は扱わない。abort 自体は clear しない。
別の drain / clear / enqueue と競合した後の全残存・最終配送は保証しない。poll 後の
実処理とその観測・保存は InjectionSpec で別に扱う。注入のある run の最終 assistant を
元 prompt の応答と無条件に同一視しない。 -/
inductive QueueAction where
  | handled | enqueue (message : Nat)
  | poll (point : PollPoint) (mode : QueueMode)
  | abort | clear
  deriving DecidableEq, BEq, Repr

def QueueSpec (kind : Injection) (before : List Nat) (action : QueueAction)
    (taken after : List Nat) : Prop :=
  match action with
  | .handled | .abort => taken = [] ∧ after = before
  | .enqueue message => taken = [] ∧ after = before ++ [message]
  | .clear => taken = [] ∧ after = []
  | .poll point mode =>
      if canPoll kind point then (taken, after) = drain mode before
      else taken = [] ∧ after = before

/-- 一つの注入の実際の処理と接続面の報告。`processed` / `observed` は当該入力の
処理時点であり、受付や drain と同義ではない。対応の正確さと漏れのなさは Agent の
義務。具体的な観測 API は定めない。 -/
structure InjectionAttempt where
  use : AgentUse
  kind : Injection
  promise : PromiseState
  processed : Option PollPoint
  observed : Option (Nat × PollPoint)
  before : List Nat
  atSettlement : List Nat
  occurrence : Nat
  message : Nat
  deriving DecidableEq, BEq, Repr

/-- 実処理を正確・漏れなく提供し、安全時点で処理する。実処理された入力は報告の
有無や追記エラーに関係なく決着までに追記する。受付のみから保存を導かない。 -/
structure InjectionSpec (i : InjectionAttempt) : Prop where
  observesProcessing : i.observed = i.processed.map (fun point => (i.message, point))
  safePoint : ∀ point, i.processed = some point → canPoll i.kind point = true
  addsProcessed : i.use.valid → Settled i.promise → ∀ point, i.processed = some point →
    ∃ suffix, i.atSettlement = i.before ++ suffix ∧ i.message ∈ suffix

/-- `QueueSpec` の五つの引数を一つの操作記録としてまとめる。 -/
structure QueueStep where
  kind : Injection
  before : List Nat
  action : QueueAction
  taken : List Nat
  after : List Nat

/-- queue の値は本文ではなく受付ごとの抽象 occurrence ID。重複本文も異なる ID を持つ。
Pi がこの ID を提供するという仮定ではない。初期値は対象区間の queue の意味状態。 -/
structure QueueHistory where
  kind : Injection
  initial : List Nat
  steps : List QueueStep
  processed : List InjectionAttempt

/-- 各段の before を前段の after に接続する。 -/
def QueueChain (kind : Injection) : List Nat → List QueueStep → Prop
  | _, [] => True
  | before, step :: rest =>
      step.kind = kind ∧ step.before = before ∧
      QueueSpec kind step.before step.action step.taken step.after ∧
      QueueChain kind step.after rest

/-- 実処理順の同じ InjectionAttempt を FIFO と保存・観測義務に使う。取得順の部分列
なので未処理は許すが、順序逆転や取得していない occurrence の処理は許さない。
実処理記録・queue 操作の全件性は対象履歴の意味であり、取得 API を要求しない。 -/
structure QueueHistorySpec (h : QueueHistory) : Prop where
  chain : QueueChain h.kind h.initial h.steps
  uniqueOccurrences : (h.initial ++ h.steps.filterMap (fun step =>
    match step.action with | .enqueue id => some id | _ => none)).Nodup
  processing : ∀ i, i ∈ h.processed → i.kind = h.kind ∧ i.processed.isSome = true ∧ InjectionSpec i
  fifo : (h.processed.map InjectionAttempt.occurrence).Sublist (h.steps.flatMap QueueStep.taken)

/-- 対象 session の呼出し・操作の記録集合。所属は実際の発生で決まり、結果や保存成功で
選別しない。不明だから除外してよいわけではない。各フィールドが実値に忠実であることと
所属の供給は外部根拠であり、ここでは未接続である。 -/
structure SessionRecords where
  prompts : PromptAttempt → Prop
  aborts : AbortAttempt → Prop
  injections : InjectionAttempt → Prop
  queueSteps : QueueStep → Prop
  queueHistories : QueueHistory → Prop

/-- ensemble が対象 session に依存する量化された義務。これは与えられた記録集合に対する
命題であり、記録の忠実性の公理、全ての自由な記録についての保証、Pi 適合の証明ではない。 -/
structure AdoptedAgentContract (R : SessionRecords) : Prop where
  prompt : ∀ p, R.prompts p → PromptSpec p
  abort : ∀ a, R.aborts a → AbortSpec a
  abortTarget : ∀ a, R.aborts a → R.prompts a.target
  injection : ∀ i, R.injections i → InjectionSpec i
  queue : ∀ q, R.queueSteps q → QueueSpec q.kind q.before q.action q.taken q.after
  history : ∀ h, R.queueHistories h → QueueHistorySpec h
  historyUnique : ∀ h h', R.queueHistories h → R.queueHistories h' → h.kind = h'.kind → h = h'
  historySteps : ∀ h, R.queueHistories h → ∀ q, q ∈ h.steps → R.queueSteps q
  stepInHistory : ∀ q, R.queueSteps q → ∃ h, R.queueHistories h ∧ q ∈ h.steps
  historyRecords : ∀ h, R.queueHistories h → ∀ i, i ∈ h.processed → R.injections i
  processedInHistory : ∀ i, R.injections i → i.processed.isSome = true →
    ∃ h, R.queueHistories h ∧ i ∈ h.processed

/-- 対象記録が成功した場合の利用側の帰結。所属と success は別の根拠として要求する。 -/
theorem adoptedSuccess (R : SessionRecords) (h : AdoptedAgentContract R)
    (p : PromptAttempt) (hp : R.prompts p) (s : PromptSucceeded p) :
    p.promise = .resolved ∧ Preserves p.before p.atSettlement ∧
      ∃ response, p.provided = some (response, .stop) ∧ AddsPrompt p response :=
  successAtResolve p (h.prompt p hp) s

/-- 実際の対象最終応答が aborted なら、対象の観測提供義務と abort の追記義務を接続する。
これは契約からの帰結であり、Pi の観測供給や適合の証明ではない。 -/
theorem adoptedAbortedSaved (R : SessionRecords) (h : AdoptedAgentContract R)
    (a : AbortAttempt) (ha : R.aborts a) (use : a.target.use.valid) (ready : AbortReady a)
    (response : Nat) (actual : a.target.actualFinal = some (response, .aborted)) :
    ∃ suffix, a.atBoth = a.before ++ suffix ∧ response ∈ suffix := by
  have observed := (h.prompt a.target (h.abortTarget a ha)).observesFinal
  apply (h.abort a ha).addsAborted use ready response
  exact observed.trans actual

/-- poll された項目は queue の先頭から取り出される。 -/
theorem drainFifo (mode : QueueMode) (queue : List Nat) :
    (drain mode queue).1 ++ (drain mode queue).2 = queue := by
  cases mode <;> cases queue <;> simp [drain]

end External.Runtime.AgentBoundary
