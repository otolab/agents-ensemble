/-! # Pi AgentSession への prompt についての問い（#1210）

開始は prompt 呼出し、決着はその Promise の resolve / reject。agent_end、agent_settled、
idle、書込みと再読込は別の観測である。以下は候補要求と確認条件であり Pi の公理ではない。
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

end Ensemble.Flow.AgentBoundary
