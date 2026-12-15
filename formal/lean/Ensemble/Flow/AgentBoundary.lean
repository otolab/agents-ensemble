/-! # Pi AgentSession への prompt についての問い（#1210）

開始は prompt 呼出し、決着はその Promise の resolve / reject。agent_end、agent_settled、
idle、書込みと再読込は別の観測である。前半は旧候補と観測条件、後半は合意された採用契約。
採用契約は Agent の義務の宣言であり、Pi が一般に適合するという公理ではない。
-/
namespace Ensemble.Flow.AgentBoundary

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

/-- 一つの prompt の上部 view。ID は観測側の ghost で Pi が返す ID ではない。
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

/-- Q2 の入力条件: この prompt に外部相関した abort が戻り、対象 prompt も決着した。
これ自体は stopReason / settled の aborted、停止完了、副作用の停止、履歴や queue の消去、
今後の再利用を意味しない。相関が得られない場合は条件を確認できない。 -/
def BothAwaited (v : View) : Prop :=
  v.abort = some .resolved ∧ (v.prompt = .resolved ∨ v.prompt = .rejected)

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

/-- 通常成功の今回応答保証に必要な呼出し側の意味条件。call 開始時に両 queue が空で、
決着まで新たな steer / followUp と、extension 等の独立した入力・session への書込みがない。
当該 run 自身の tool / provider retry / 記録は妨げない。queue の観測 API を仮定しない。
注入を伴う run は別の QueueSpec で扱い、一般に禁止しない。 -/
structure PromptIsolation where
  steeringInitiallyEmpty : Bool
  followUpInitiallyEmpty : Bool
  noInjection : Bool
  noIndependentInputOrWrite : Bool
  deriving DecidableEq, BEq, Repr

def PromptIsolation.valid (i : PromptIsolation) : Prop :=
  i.steeringInitiallyEmpty = true ∧ i.followUpInitiallyEmpty = true ∧
    i.noInjection = true ∧ i.noIndependentInputOrWrite = true

/-- run の最終 assistant の意味分類。空本文は stop を妨げない。 -/
inductive RunEnd where
  | unknown | pending | stop | length | toolUse | error | aborted | deferred
  deriving DecidableEq, BEq, Repr

/-- 追記呼出しに関する外部根拠。noErrors は対象範囲の全履歴について一度も
例外がないことを意味し、未観測や retry 後の回復と同義ではない。provider error は別。
PromptFacts では message 以外も含む当該 run の全追記、AbortAttempt では確定中断応答に
対する追記を対象とする。 -/
inductive AppendOutcome where
  | unknown | noErrors | failed
  deriving DecidableEq, BEq, Repr

/-- 保存列とは独立した run の意味条件。`normalRun` は通常 run としての終端の根拠で、
handled、queued、deferred、取消を含まない。いずれも Pi 公開面からの取得を仮定しない。 -/
structure PromptFacts where
  started : Bool
  settled : Bool
  promise : PromiseState
  normalRun : Bool
  final : RunEnd
  appends : AppendOutcome
  deriving DecidableEq, BEq, Repr

/-- 応答の列への所属を含まない、run 自体の独立した正常終了条件。 -/
def RunSucceeded (f : PromptFacts) : Prop :=
  f.started = true ∧ f.settled = true ∧ f.promise = .resolved ∧ f.normalRun = true ∧
    f.final = .stop ∧ f.appends = .noErrors

/-- before は呼出し前、atSettlement は Promise resolve / reject の時点の論理列。
input / response は管理下の変換・replacement 後の今回入力・今回応答の抽象値。isolated
条件の下では response は当該 run の最終 assistant と対応する。注入がある run の最終
assistant は元の prompt への応答とは限らない。時点・帰属・列の実供給は別途根拠を要する。 -/
structure PromptAttempt where
  use : AgentUse
  isolation : PromptIsolation
  facts : PromptFacts
  before : List Nat
  atSettlement : List Nat
  input : Nat
  response : Nat
  deriving DecidableEq, BEq, Repr

/-- 採用契約上の通常成功。利用条件と isolated 条件が不明なら成功とみなさない。
列への所属は含まず、実行時に条件を確認できることも仮定しない。 -/
def PromptSucceeded (p : PromptAttempt) : Prop :=
  p.use.valid ∧ p.isolation.valid ∧ RunSucceeded p.facts

def Settled (p : PromiseState) : Prop := p = .resolved ∨ p = .rejected

def Preserves (before after : List Nat) : Prop := ∃ suffix, after = before ++ suffix

/-- 今回の入力と最終応答は順序付きで追加される。中間・前置・後置は自由。 -/
def AddsPrompt (p : PromptAttempt) : Prop :=
  ∃ leading middle suffix,
    p.atSettlement = p.before ++ leading ++ [p.input] ++ middle ++ [p.response] ++ suffix

/-- 採用された Agent の義務。失敗時にも同一列で確定した prefix は消さないが、
部分追記や extension の副作用を許し、reject / handled で不変とはしない。 -/
structure PromptSpec (p : PromptAttempt) : Prop where
  preserves : p.use.valid → Settled p.facts.promise → Preserves p.before p.atSettlement
  successAdds : PromptSucceeded p → AddsPrompt p

/-- 成功した場合、resolve 時点で旧列と順序付きの今回二件が存在する。
これは仕様からの帰結であり、Pi が仕様を満たす証明ではない。 -/
theorem successAtResolve (p : PromptAttempt) (spec : PromptSpec p)
    (success : PromptSucceeded p) :
    p.facts.promise = .resolved ∧ Preserves p.before p.atSettlement ∧ AddsPrompt p := by
  have resolved := success.2.2.2.2.1
  exact ⟨resolved, spec.preserves success.1 (Or.inl resolved), spec.successAdds success⟩

/-- 相関した abort と元 prompt の両決着時点。新活動なしは両決着後までに別 run や
独立 compaction 等が idle を変えないことを意味し、既存の queue 注入を禁じない。
finalized は確定した aborted assistant の抽象値で、要求だけでは生成されない。
appends はその応答に対する追記エラーを表し、それ以前の他の追記エラーとは分ける。 -/
structure AbortAttempt where
  use : AgentUse
  abort : PromiseState
  prompt : PromiseState
  correlated : Bool
  noNewActivity : Bool
  idleAtBoth : Bool
  before : List Nat
  atBoth : List Nat
  finalized : Option Nat
  appends : AppendOutcome
  deriving DecidableEq, BEq, Repr

def AbortReady (a : AbortAttempt) : Prop :=
  a.correlated = true ∧ a.abort = .resolved ∧ Settled a.prompt ∧ a.noNewActivity = true

/-- 確定した中断応答は、追記エラーがなければ保存を要求する。応答が既に列にあることを
前提にはしない。失敗時や応答未生成時はその存在を要求しない。 -/
structure AbortSpec (a : AbortAttempt) : Prop where
  idle : a.use.valid → AbortReady a → a.idleAtBoth = true
  preserves : a.use.valid → AbortReady a → Preserves a.before a.atBoth
  addsAborted : a.use.valid → AbortReady a → ∀ response,
    a.finalized = some response → a.appends = .noErrors →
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

/-- followUp の poll は残る tool / steering がない場合だけ。steering の poll にはこの
条件を要求しない。実際に poll が起きることや配送されることは別。 -/
def canPoll : Injection → PollPoint → Bool → Bool
  | .steering, .runStart, _ | .steering, .afterTurnTools, _ => true
  | .followUp, .normalStop, noToolOrSteering => noToolOrSteering
  | _, _, _ => false

def drain (mode : QueueMode) (queue : List Nat) : List Nat × List Nat :=
  match mode, queue with
  | .oneAtATime, [] => ([], [])
  | .oneAtATime, x :: xs => ([x], xs)
  | .all, xs => (xs, [])

/-- 一 queue の受付・poll・abort・明示 clear の局所契約。handled はこの操作による
enqueue をしないが、extension の独立副作用は扱わない。abort 自体は clear しない。
別の drain / clear / enqueue と競合した後の全残存・最終配送は保証しない。poll 後に
実際に処理された入力は同じ run に混在し、message の確定と追記エラーの有無に応じて
論理列に残り得る。注入のある run の最終 assistant を元 prompt の応答とみなさない。 -/
inductive QueueAction where
  | handled | enqueue (message : Nat)
  | poll (point : PollPoint) (mode : QueueMode) (noToolOrSteering : Bool)
  | abort | clear
  deriving DecidableEq, BEq, Repr

def QueueSpec (kind : Injection) (before : List Nat) (action : QueueAction)
    (taken after : List Nat) : Prop :=
  match action with
  | .handled | .abort => taken = [] ∧ after = before
  | .enqueue message => taken = [] ∧ after = before ++ [message]
  | .clear => taken = [] ∧ after = []
  | .poll point mode noToolOrSteering =>
      if canPoll kind point noToolOrSteering then (taken, after) = drain mode before
      else taken = [] ∧ after = before

/-- 当該 run 中に処理が進み message が確定した注入の記録。`finalized` は queue からの
取り出しそのものではなく、管理下の変換・replacement 後の message 確定の根拠である。
appends はこの注入 message の追記エラーを表す。取得・再 open は別 Issue。 -/
structure InjectionAttempt where
  use : AgentUse
  settled : Bool
  finalized : Bool
  appends : AppendOutcome
  before : List Nat
  atSettlement : List Nat
  message : Nat
  deriving DecidableEq, BEq, Repr

/-- 確定した注入 message は、追記エラーがなければ同じ run の論理列に追記する義務を負う。
enqueue / drain 自体から確定や保存を導かず、未配送や追記失敗は別に扱う。 -/
structure InjectionSpec (i : InjectionAttempt) : Prop where
  addsFinalized : i.use.valid → i.settled = true → i.finalized = true →
    i.appends = .noErrors → ∃ suffix, i.atSettlement = i.before ++ suffix ∧ i.message ∈ suffix

/-- `QueueSpec` の五つの引数を一つの操作記録としてまとめる。 -/
structure QueueStep where
  kind : Injection
  before : List Nat
  action : QueueAction
  taken : List Nat
  after : List Nat

/-- 対象 session の呼出し・操作の記録集合。所属は実際の発生で決まり、結果や保存成功で
選別しない。不明だから除外してよいわけではない。各フィールドが実値に忠実であることと
所属の供給は外部根拠であり、ここでは未接続である。 -/
structure SessionRecords where
  prompts : PromptAttempt → Prop
  aborts : AbortAttempt → Prop
  injections : InjectionAttempt → Prop
  queueSteps : QueueStep → Prop

/-- ensemble が対象 session に依存する量化された義務。これは与えられた記録集合に対する
命題であり、記録の忠実性の公理、全ての自由な記録についての保証、Pi 適合の証明ではない。 -/
structure AdoptedAgentContract (R : SessionRecords) : Prop where
  prompt : ∀ p, R.prompts p → PromptSpec p
  abort : ∀ a, R.aborts a → AbortSpec a
  injection : ∀ i, R.injections i → InjectionSpec i
  queue : ∀ q, R.queueSteps q → QueueSpec q.kind q.before q.action q.taken q.after

/-- 対象記録が成功した場合の利用側の帰結。所属と success は別の根拠として要求する。 -/
theorem adoptedSuccess (R : SessionRecords) (h : AdoptedAgentContract R)
    (p : PromptAttempt) (hp : R.prompts p) (s : PromptSucceeded p) :
    p.facts.promise = .resolved ∧ Preserves p.before p.atSettlement ∧ AddsPrompt p :=
  successAtResolve p (h.prompt p hp) s

/-- poll された項目は queue の先頭から取り出される。 -/
theorem drainFifo (mode : QueueMode) (queue : List Nat) :
    (drain mode queue).1 ++ (drain mode queue).2 = queue := by
  cases mode <;> cases queue <;> simp [drain]

end Ensemble.Flow.AgentBoundary
