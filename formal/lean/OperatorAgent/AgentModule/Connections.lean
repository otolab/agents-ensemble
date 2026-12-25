import OperatorAgent.AgentModule.ConnectionInterface
import OperatorAgent.AgentModule.RuntimeProperties

/-! # 同じModuleモデルの二つの独立instanceと明示的受渡し

特定製品の席・配線を参照しない共通部分。Payloadの観測元はここでは未接続で、
Threadのlookupや相手callの応答へ制限するのは接続環境の親側である。
-/
namespace OperatorAgent.AgentModule.Connection

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime.AgentBoundary

/-- 一方だけを更新する純粋な配線操作。 -/
def replace (values : Side → α) (chosen : Side) (value : α) : Side → α :=
  fun side => if side = chosen then value else values side

/-- 同じModuleの別instance。提示待ち・内容観測・通知はAgent履歴と別である。 -/
structure State (Payload : Type) (policy : Policy) (rules : Interpretation) where
  agents : Side → Runtime.State policy rules
  observed : Side → Option Payload := fun _ => none
  presented : Side → List (Presentation Payload) := fun _ => []
  notices : Side → List Nat := fun _ => []

/-- 実行接続のsession列を、それぞれの会話履歴として射影する。 -/
def view (s : State Payload policy rules) : View Payload where
  history side := (s.agents side).session.messages
  module side := Flow.view (s.agents side).module
  observed := s.observed
  presented := s.presented
  notices := s.notices

/-- 一方のModule instanceだけを置き換える。 -/
def atAgent (s : State Payload policy rules) (side : Side) (agent : Runtime.State policy rules) :
    State Payload policy rules := { s with agents := replace s.agents side agent }

/-- 内容観測だけを記録する。提示・受付・LLM履歴への投入は行わない。 -/
def observe (s : State Payload policy rules) (side : Side) (payload : Payload) : State Payload policy rules :=
  { s with observed := replace s.observed side (some payload) }

/-- 提示を記録する。Module受付は別であり、Agentのprompt実行も行わない。 -/
def present (s : State Payload policy rules) (side : Side) (item : Presentation Payload) :
    State Payload policy rules :=
  { s with presented := replace s.presented side (s.presented side ++ [item]) }

/-- 通知参照だけを記録し、内容を暗黙に読むことはしない。 -/
def notice (s : State Payload policy rules) (side : Side) (reference : Nat) : State Payload policy rules :=
  { s with notices := replace s.notices side (s.notices side ++ [reference]) }

/-- 同じModuleの受付遷移へ、提示された要求を渡した後状態。 -/
def accept (s : State Payload policy rules) (side : Side) (item : Presentation Payload)
    (fresh : ∀ old ∈ (s.agents side).module.core.requests, old.ref ≠ item.request.ref)
    (valid : WellFormed (s.agents side).module.core item.request) : State Payload policy rules :=
  let agent := s.agents side
  let target := Flow.advance agent.module (Queue.Step.accept agent.module.core item.request fresh valid)
  atAgent s side (Runtime.frame agent target rfl rfl)

/-- 観測・提示・受付を一つの自動操作にしない接続遷移。通知の先行は要求しない。 -/
inductive Step (Payload : Type) (policy : Policy) (rules : Interpretation)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    State Payload policy rules → Event Payload → State Payload policy rules → Prop where
  | agent (s side event target)
      (step : Runtime.Step policy rules (records side) (contracts side) (s.agents side) event target) :
      Step Payload policy rules records contracts s (.module side) (atAgent s side target)
  | medium (s) : Step Payload policy rules records contracts s .medium s
  | observe (s side payload) : Step Payload policy rules records contracts s (.observe side payload) (observe s side payload)
  | notice (s side reference) : Step Payload policy rules records contracts s (.notice side reference) (notice s side reference)
  | present (s side item) (known : s.observed side = some item.source) :
      Step Payload policy rules records contracts s (.present side item) (present s side item)
  | accept (s side item) (shown : item ∈ s.presented side)
      (fresh : ∀ old ∈ (s.agents side).module.core.requests, old.ref ≠ item.request.ref)
      (valid : WellFormed (s.agents side).module.core item.request) :
      Step Payload policy rules records contracts s (.accept side item) (accept s side item fresh valid)

/-- 配線の各遷移が、独立した分離・明示受渡し保証を満たす。 -/
theorem step_guarantees (step : Step Payload policy rules records contracts s event t) :
    Guarantees (view s) event (view t) := by
  cases step <;> constructor <;> intros <;>
    simp_all [view, atAgent, observe, present, notice, accept, replace, Runtime.frame,
      Flow.view, Flow.advance]
  split <;> simp_all

/-- 局所実行・内容観測・提示・受付のいずれも、会話の選択を取り替えない。 -/
theorem selection_preserved (step : Step Payload policy rules records contracts s event t) (side : Side) :
    (t.agents side).session.selection = (s.agents side).session.selection := by
  cases step with
  | agent chosen event target runtimeStep =>
    by_cases same : side = chosen
    · subst side
      simpa [atAgent, replace] using Runtime.selection_preserved runtimeStep
    · simp [atAgent, replace, same]
  | accept =>
    simp [accept, atAgent, replace, Runtime.frame]
    split <;> simp_all
  | medium | observe | notice | present => rfl

/-- 具体配線の外形への射影。 -/
def interface (Payload : Type) (policy : Policy) (rules : Interpretation)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    Interface Payload where
  State := State Payload policy rules
  view := view
  step := Step Payload policy rules records contracts

/-- 同じモデルの二配置による接続外形の対象部分の充足。 -/
theorem satisfies (Payload : Type) (policy : Policy) (rules : Interpretation)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    Satisfies (interface Payload policy rules records contracts) := fun step => step_guarantees step

/-- 一方の局所実行は、他方のsession・履歴・Module状態のいずれも変えない。 -/
theorem other_agent_unchanged (s : State Payload policy rules) (side : Side) (target) :
    (atAgent s side target).agents side.other = s.agents side.other := by
  cases side <;> rfl

/-- 提示から受付へは同じ要求を渡し、履歴投入やsendを暗黙には行わない。 -/
theorem acceptance_is_not_prompt (s : State Payload policy rules) (side : Side)
    (item : Presentation Payload) (fresh valid) :
    (view (accept s side item fresh valid)).history = (view s).history ∧
      ((view (accept s side item fresh valid)).module side).held item.request := by
  constructor
  · funext chosen; simp [view, accept, atAgent, replace, Runtime.frame]; split <;> simp_all
  · simp [view, accept, atAgent, replace, Runtime.frame, Flow.view, Flow.advance]

/-- 同じ二配置で連続する有限経路。 -/
inductive Path (Payload : Type) (policy : Policy) (rules : Interpretation)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    State Payload policy rules → State Payload policy rules → Prop where
  | nil (s) : Path Payload policy rules records contracts s s
  | cons {s u t event} : Step Payload policy rules records contracts s event u →
      Path Payload policy rules records contracts u t → Path Payload policy rules records contracts s t

/-- 二配置の稼働中の有限経路でも、それぞれの会話識別を保持する。 -/
theorem path_selection_preserved (path : Path Payload policy rules records contracts s t) (side : Side) :
    (t.agents side).session.selection = (s.agents side).session.selection := by
  induction path with
  | nil => rfl
  | cons first rest ih => exact ih.trans (selection_preserved first side)

/-- 初期の別session・branchは有限経路を通して別のままである。物理的分離の主張ではない。 -/
theorem distinct_selections (path : Path Payload policy rules records contracts s t)
    (different : (s.agents .left).session.selection ≠ (s.agents .right).session.selection) :
    (t.agents .left).session.selection ≠ (t.agents .right).session.selection := by
  simpa only [path_selection_preserved path .left, path_selection_preserved path .right] using different

/-- 同じinstanceを現在値で置き換えても状態は変わらない。 -/
theorem atAgent_current (s : State Payload policy rules) (side : Side) : atAgent s side (s.agents side) = s := by
  have same : replace s.agents side (s.agents side) = s.agents := by
    funext chosen; by_cases equal : chosen = side <;> simp_all [replace]
  simp [atAgent, same]

/-- 同じ配置への二回の更新は後の値を残す。 -/
theorem atAgent_twice (s : State Payload policy rules) (side : Side) (first second) :
    atAgent (atAgent s side first) side second = atAgent s side second := by
  have same : replace (replace s.agents side first) side second = replace s.agents side second := by
    funext chosen; simp [replace]; split <;> simp_all
  simp [atAgent, same]

/-- 一方の非空Runtime経路を、他方を変えず二配置の経路へ持ち上げる。 -/
theorem lift_runtime (side : Side) (path : Runtime.Path policy rules (records side) (contracts side) first last)
    (s : State Payload policy rules) (known : s.agents side = first) :
    Path Payload policy rules records contracts s (atAgent s side last) := by
  induction path generalizing s with
  | nil => rw [← known, atAgent_current]; exact .nil _
  | @cons first middle last event step rest ih =>
    have firstStep := Step.agent s side event middle (known ▸ step)
    have tail := ih (atAgent s side middle) (by simp [atAgent, replace])
    simpa only [atAgent_twice] using Path.cons firstStep tail

end OperatorAgent.AgentModule.Connection
