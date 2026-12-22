import Ensemble.Agent.Pi.Contract
import External.Runtime.AgentBoundary

/-! # Pi 観測の対応

`Bridges/PiAgent.lean` の `project` は旧 Q0–Q2 観測条件用の View への
部分射影、`projectAttempt` は Pi の promise と外部入力から採用仕様用の
PromptAttempt を構築する。View は PromptSpec そのものではない。
観測・相関の供給や Pi の一般適合、自前上部を下部で置換する証明ではない。
後続で `PiAgentChecks` の観測例と採用仕様単独例の依存を確認して整理する。
-/

/-! # AgentSession 観測の上部への部分射影（#1210）

ID・選択 chain・帰属・完全性は観測側の外部根拠。Pi に相関 ID を仮定しない。
この関数は実装適合、chain の正しさ、観測の完全性を証明しない。
-/
namespace Bridges.PiAgent
open Ensemble.Agent.Pi

/-- 下部 Promise から上部 Promise への局所的な語彙の対応。 -/
def projectPromise : Ensemble.Agent.Pi.PromiseState → External.Runtime.AgentBoundary.PromiseState
  | .pending => .pending
  | .resolved => .resolved
  | .rejected => .rejected

/-- 今回の user と assistant のどちらを調べるか。 -/
inductive Wanted where
  | input | assistant
  deriving DecidableEq, BEq, Repr

/-- kind が調べる側に属するか。assistant の stopReason は保存と成功の区別のため保持する。 -/
def matchesKind (wanted : Wanted) (kind : MessageKind) : Bool :=
  match wanted, kind with
  | .input, .user => true
  | .assistant, .assistant _ => true
  | _, _ => false

/-- baseline に含まれず、指定された選択 chain にある entry。chain の妥当性は外部前提。 -/
def eligible (call : Call) (chain : List Nat) (wanted : Wanted) (entry : Entry) : Bool :=
  !call.baseline.contains entry.id && chain.contains entry.id && matchesKind wanted entry.kind

/-- 選択 chain と明示された帰属根拠から今回の entry を射影する。
存在は current の外部根拠を要する。不在は完全性の外部根拠と unknown 帰属の不在を要し、
それ以外は unknown。ID 差分や本文・役割だけで今回の帰属を決めない。assistant は raw 中の
最初の相関済み entry を選び、最終応答や成功応答を選択するものではない。 -/
def evidence (s : State) (call : Call) (wanted : Wanted) (complete : Bool) :
    External.Runtime.AgentBoundary.Evidence :=
  match s.selectedChain with
  | none => .unknown
  | some chain =>
      match s.raw.find? (fun e => eligible call chain wanted e && e.origin == .current call.id) with
      | some e => .present e.id
      | none =>
          if complete && !(s.raw.any fun e => eligible call chain wanted e && e.origin == .unknown)
          then .absentOnChain else .unknown

/-- Pi の観測状態から指定 call の上部 view を作る。call がなければ none。
abort は当該 call への外部相関根拠のみを移す。reopen は実観測のみを移し、未観測と失敗は
上部で none にまとめる。利用条件は外から渡す。 -/
def project (s : State) (id : Nat) (use : External.Runtime.AgentBoundary.UseConditions) :
    Option External.Runtime.AgentBoundary.View := do
  let call ← s.calls.find? fun c => c.id == id
  let reopened := match s.reopen with
    | .read ids => some ids
    | .unobserved | .failed => none
  return {
    callId := id
    prompt := projectPromise call.promise
    abort := call.abortForCall.map projectPromise
    idle := s.idle
    settledForCall := call.settledObserved
    currentInput := evidence s call .input call.inputComplete
    currentAssistant := evidence s call .assistant call.assistantComplete
    reopened := reopened
    steering := s.steering
    followUp := s.followUp
    use := use
  }

/-- 最終 assistant との相関は外部根拠。単に最初に見た assistant を選ばない。 -/
def projectEnd : StopReason → External.Runtime.AgentBoundary.RunEnd
  | .pending => .pending | .stop => .stop | .length => .length | .toolUse => .toolUse
  | .error => .error | .aborted => .aborted | .deferred => .deferred

/-- 有限照合用の部分射影。接続面に提供された応答と実際の最終応答・生成時点、
時点付きの列はそれぞれ別に与える。列から応答観測を作らず、Pi がその相関を提供する
ことや各フィールドの忠実性を証明しない。selectedChain の直近 snapshot を決着時と
自動的に同一視しない。 -/
def projectAttempt (s : State) (id : Nat) (use : External.Runtime.AgentBoundary.AgentUse)
    (before atSettlement : List Nat) (input : Nat)
    (provided actualFinal : Option (Nat × External.Runtime.AgentBoundary.RunEnd))
    (generatedAfterInput : List Nat) : Option External.Runtime.AgentBoundary.PromptAttempt := do
  let call ← s.calls.find? fun c => c.id == id
  return {
    use := use
    promise := projectPromise call.promise
    before := before
    atSettlement := atSettlement
    input := input
    provided := provided
    actualFinal := actualFinal
    generatedAfterInput := generatedAfterInput
  }

end Bridges.PiAgent
