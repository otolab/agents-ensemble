import OperatorAgent.AgentModule.Interface
import OperatorAgent.Harness.Properties

/-! # 既存 Queue を使う Module 内部 Flow の局所部分

Queue の作用出力と、モデル内でその作用を実行した事象を分ける。
External内部対応はRuntime、会話提示はPresentationで別に接続する。
生通知からの観測生成・実providerへの対応は未接続。
意図を受け、固定した解釈で確認し、確認した具体対象でのみ制御を出力する。
-/
namespace OperatorAgent.AgentModule.Flow

open OperatorAgent.Harness
open OperatorAgent.Harness.Queue

/-- 確認段階で得た根拠。発行段階で適合保証そのものを再仮定しない。 -/
structure Certificate (rules : Interpretation) where
  value : Checked
  situation : value.situation = rules.evaluation value.intent
  fits : rules.meaning value.intent.value value.situation value.target

/-- Queue と内部の受付意図・確認済み対象・実行知識。Queue の到達性を保持する。 -/
structure State (p : Policy) (rules : Interpretation) where
  core : Queue.State
  reachable : Queue.Reachable p core
  intents : List Intent := []
  checks : Ref → Option (Certificate rules) := fun _ => none
  executions : Ref → Bool := fun _ => false
  controls : Ref → Option Checked := fun _ => none

/-- Queue の初期点から、追加の内部記録が空の状態を作る。 -/
def initial (p : Policy) (rules : Interpretation) (previous : Previous) : State p rules :=
  { core := Queue.initial previous, reachable := .initial previous }

/-- 契約用の論理射影。受付・包含・callの全件公開追跡APIを要求するものではない。 -/
def view (s : State p rules) : AgentModule.View where
  held r := r ∈ s.core.requests
  prepared call := (s.core.calls call).isSome = true
  included call r := ∃ record, s.core.calls call = some record ∧ r ∈ record.batch
  handed call := ∃ record, s.core.calls call = some record ∧ record.handed = true
  pending := Queue.Active s.core
  previous := s.core.previous
  stopped := s.core.stopped = true
  executed call := s.executions call = true
  controls := s.controls

/-- 既存 Queue の入力・作用を、外形の観測へ分けて写す。全 Input を公開しない。 -/
def observe (input : Input) (effects : List Effect) : Observation where
  accepted := match input with | .accept r => some r | _ => none
  prepared := effects.filterMap fun effect =>
    match effect with | .send call batch => some (call, batch) | _ => none
  returned := match input with | .returned call result => some (call, result) | _ => none

/-- Queue が一段進んだ状態。追加記録を暗黙に変更しない。 -/
def advance (s : State p rules) (step : Queue.Step p s.core input effects next) : State p rules :=
  { s with core := next, reachable := .next s.reachable step }

/-- 元意図を保持し、確認と制御の発行を別段にする局所遷移。
通常 Queue 経路からの制御出力・実発行通知は禁止し、専用の相関経路を通す。
評価状況の対応は固定パラメータであり、一般の評価時点政策ではない。 -/
inductive Step (p : Policy) (rules : Interpretation) : State p rules → Observation → State p rules → Prop where
  | queue (s : State p rules) (step : Queue.Step p s.core input effects next)
      (noControl : ∀ attempt request target kind,
        Effect.control attempt request target kind ∉ effects)
      (noIssue : ∀ call, input ≠ .issued call) :
      Step p rules s (observe input effects) (advance s step)
  | intent (s : State p rules) (intent : Intent)
      (fresh : ∀ old ∈ s.intents, old.ref ≠ intent.ref) :
      Step p rules s {} { s with intents := s.intents ++ [intent] }
  | check (s : State p rules) (intent : Intent) (request : Request) (checked : Checked)
      (held : intent ∈ s.intents) (origin : checked.intent = intent)
      (sameRef : request.ref = intent.ref)
      (situation : checked.situation = rules.evaluation intent)
      (fits : rules.meaning intent.value checked.situation checked.target)
      (body : request.body = .control checked.target kind)
      (fresh : s.checks request.ref = none)
      (step : Queue.Step p s.core (.accept request) [.accepted request.ref] next) :
      Step p rules s (observe (.accept request) [.accepted request.ref])
        { advance s step with checks := Queue.put s.checks request.ref (⟨checked,
            by simpa only [origin] using situation, by simpa only [origin] using fits⟩) }
  | control (s : State p rules) (attempt : Ref) (request : Request) (certificate : Certificate rules)
      (known : s.checks request.ref = some certificate)
      (body : request.body = .control certificate.value.target kind)
      (fresh : s.controls attempt = none)
      (step : Queue.Step p s.core (.control attempt request.ref)
        [.control attempt request.ref certificate.value.target kind] next) :
      Step p rules s { controlled := some (attempt, certificate.value) }
        { advance s step with controls := Queue.put s.controls attempt certificate.value }
  | execute (s : State p rules) (call : Ref) (record : Call)
      (found : s.core.calls call = some record) (fresh : s.executions call = false)
      (pending : Queue.Active s.core call)
      (step : Queue.Step p s.core (.issued call) [] next) :
      Step p rules s { executed := some call }
        { advance s step with executions := fun other => if other = call then true else s.executions other }

/-- 同じ内部 Flow 上の有限経路。新たな進行保証・配送必達を要求しない。 -/
inductive Path (p : Policy) (rules : Interpretation) : State p rules → State p rules → Prop where
  | nil (s) : Path p rules s s
  | cons {s u t event} : Step p rules s event u → Path p rules u t → Path p rules s t

end OperatorAgent.AgentModule.Flow
