import Ensemble.Agent.Pi.Contract
import Ensemble.Flow.AgentBoundary

/-! # AgentSession 観測の上部への部分射影（#1210）

ID・選択 chain・帰属・完全性は観測側の外部根拠。Pi に相関 ID を仮定しない。
この関数は実装適合、chain の正しさ、観測の完全性を証明しない。
-/
namespace Ensemble.Bridges.PiAgent
open Ensemble.Agent.Pi

/-- 下部 Promise から上部 Promise への局所的な語彙の対応。 -/
def projectPromise : Ensemble.Agent.Pi.PromiseState → Ensemble.Flow.AgentBoundary.PromiseState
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
    Ensemble.Flow.AgentBoundary.Evidence :=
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
def project (s : State) (id : Nat) (use : Ensemble.Flow.AgentBoundary.UseConditions) :
    Option Ensemble.Flow.AgentBoundary.View := do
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
def projectEnd : StopReason → Ensemble.Flow.AgentBoundary.RunEnd
  | .pending => .pending | .stop => .stop | .length => .length | .toolUse => .toolUse
  | .error => .error | .aborted => .aborted | .deferred => .deferred

/-- 観測から供給できない意味条件を引数に取る。`normalRun`、最終 assistant、追記エラーの
全履歴は外部根拠であり、Pi の公開 event や reducer が自動的に提供するわけではない。 -/
def projectFacts (call : Call) (normalRun : Bool)
    (final : Ensemble.Flow.AgentBoundary.RunEnd)
    (appends : Ensemble.Flow.AgentBoundary.AppendOutcome) :
    Ensemble.Flow.AgentBoundary.PromptFacts := {
  started := call.disposition == .started
  settled := call.settledObserved
  promise := projectPromise call.promise
  normalRun := normalRun
  final := final
  appends := appends
}

/-- 成功の証拠の三値分類。noErrors は失敗観測がないことではなく、全追記呼出しについて
失敗がなかったという外部の完全な根拠。利用条件と isolated 条件も外部根拠であり、
観測できなければ unknown で success と報告しない。failed は契約上の非成功で、Pi が
error / reject を返すという意味ではない。 -/
inductive SuccessDecision where
  | success | notSuccess | unknown
  deriving DecidableEq, BEq, Repr

def classifySuccess (s : State) (id : Nat) (normalRun : Option Bool)
    (final : Option StopReason) (appends : Ensemble.Flow.AgentBoundary.AppendOutcome)
    (useValid isolated : Option Bool) : SuccessDecision :=
  match s.calls.find? (fun c => c.id == id) with
  | none => .unknown
  | some call =>
      if call.promise == .rejected || call.disposition == .handled ||
          call.disposition == .queued || call.disposition == .deferred ||
          normalRun == some false || appends == .failed || useValid == some false ||
          isolated == some false || (final.isSome && final != some .stop) then .notSuccess
      else if call.promise == .resolved && call.disposition == .started && call.settledObserved &&
          normalRun == some true && final == some .stop && appends == .noErrors &&
          useValid == some true && isolated == some true then .success
      else .unknown

/-- 採用仕様の有限照合用の射影。利用条件・isolated 条件、時点付きの列、入力・今回応答の
帰属、normalRun と追記全履歴は外部から渡す。selectedChain の直近 snapshot を resolve
時点と自動的にみなさない。 -/
def projectAttempt (s : State) (id : Nat) (use : Ensemble.Flow.AgentBoundary.AgentUse)
    (isolation : Ensemble.Flow.AgentBoundary.PromptIsolation) (normalRun : Bool) (final : Ensemble.Flow.AgentBoundary.RunEnd)
    (appends : Ensemble.Flow.AgentBoundary.AppendOutcome) (before atSettlement : List Nat)
    (input response : Nat) : Option Ensemble.Flow.AgentBoundary.PromptAttempt := do
  let call ← s.calls.find? fun c => c.id == id
  return {
    use := use
    isolation := isolation
    facts := projectFacts call normalRun final appends
    before := before
    atSettlement := atSettlement
    input := input
    response := response
  }

end Ensemble.Bridges.PiAgent
