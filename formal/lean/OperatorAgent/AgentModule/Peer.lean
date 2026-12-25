import OperatorAgent.AgentModule.Connections

/-! # Conductor とkind付きWorkerの親配線の稼働中対象部分

製品のEnsemble Coreや席を流用せず、同じModuleの二配置へ依頼・内部応答を渡す。
生成済み応答を相手が観測することと、Moduleが公開結果を提供することは別である。
-/
namespace OperatorAgent.AgentModule.Connection.Peer

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime.AgentBoundary

/-- 独立したPeer観測への射影。応答は同じcallの完了台帳からのみ読む。 -/
def view (s : Connection.State Payload policy rules) : View where
  conversations := Connection.view s
  responses side call := (s.agents side).receipts call |>.bind (fun receipt => receipt.prompt.provided)

/-- 二つの役割の具体配線。依頼・応答の受領だけでは提示・受付・sendしない。 -/
inductive Step (policy : Policy) (rules : Interpretation) (roles : Side → Role)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    Connection.State Payload policy rules → Connection.Event Payload → Connection.State Payload policy rules → Prop where
  | agent (s side event target)
      (step : Runtime.Step policy rules (records side) (contracts side) (s.agents side) event target) :
      Step policy rules roles records contracts s (.module side) (Connection.atAgent s side target)
  | dispatch (s destination request kind)
      (held : request ∈ (s.agents destination.other).module.core.requests)
      (conductor : roles destination.other = .conductor) (worker : roles destination = .worker kind) :
      Step policy rules roles records contracts s (.observe destination (.request request))
        (Connection.observe s destination (.request request))
  | reply (s destination call receipt response reason kind)
      (known : (s.agents destination.other).receipts call = some receipt)
      (origin : receipt.invocation.call = call) (provided : receipt.prompt.provided = some (response, reason))
      (conductor : roles destination = .conductor) (worker : roles destination.other = .worker kind) :
      Step policy rules roles records contracts s (.observe destination (.response call response reason))
        (Connection.observe s destination (.response call response reason))
  | present (s side item) (known : s.observed side = some item.source) :
      Step policy rules roles records contracts s (.present side item) (Connection.present s side item)
  | accept (s side item) (shown : item ∈ s.presented side)
      (fresh : ∀ old ∈ (s.agents side).module.core.requests, old.ref ≠ item.request.ref)
      (valid : WellFormed (s.agents side).module.core item.request) :
      Step policy rules roles records contracts s (.accept side item) (Connection.accept s side item fresh valid)

/-- 役割付き受渡しの各段を共通の二配置接続へ写す。 -/
theorem connection_step (step : Step policy rules roles records contracts s event t) :
    Connection.Step Payload policy rules records contracts s event t := by
  cases step with
  | agent side event target childStep => exact .agent _ _ _ _ childStep
  | dispatch | reply => exact .observe _ _ _
  | present side item known => exact .present _ _ _ known
  | accept side item shown fresh valid => exact .accept _ _ _ shown fresh valid

/-- 子の配線から、独立した分離・依頼元・応答元の保証を導く。 -/
theorem step_guarantees (step : Step policy rules roles records contracts s event t) :
    Guarantees roles (view s) event (view t) := by
  refine ⟨Connection.step_guarantees (connection_step step), ?_, ?_⟩
  · intro side request observed
    cases step <;> simp_all [view, Connection.view, Flow.view]
  · intro side call response reason observed
    cases step <;> simp_all [view]

/-- 役割付きの独立親外形へ与える具体instance。 -/
def interface (policy : Policy) (rules : Interpretation) (roles : Side → Role)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) : Interface where
  State := Connection.State Payload policy rules
  view := view
  step := Step policy rules roles records contracts

/-- 具体配線が依頼元・応答元を含む独立親の対象保証を満たす。 -/
theorem satisfies (policy : Policy) (rules : Interpretation) (roles : Side → Role)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    Satisfies (interface policy rules roles records contracts) roles := fun step => step_guarantees step

/-- 非空Runtime経路を通すための役割付き有限経路。 -/
inductive Path (policy : Policy) (rules : Interpretation) (roles : Side → Role)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    Connection.State Payload policy rules → Connection.State Payload policy rules → Prop where
  | nil (s) : Path policy rules roles records contracts s s
  | cons {s u t event} : Step policy rules roles records contracts s event u →
      Path policy rules roles records contracts u t → Path policy rules roles records contracts s t

/-- 役割付きの有限経路を共通接続へ写す。 -/
theorem connection_path (path : Path policy rules roles records contracts s t) :
    Connection.Path Payload policy rules records contracts s t := by
  induction path with
  | nil => exact .nil _
  | cons first rest ih => exact .cons (connection_step first) ih

/-- 同じ役割配置の連続した経路をつなぐ。 -/
theorem Path.append (first : Path policy rules roles records contracts s middle)
    (second : Path policy rules roles records contracts middle last) :
    Path policy rules roles records contracts s last := by
  induction first with
  | nil => exact second
  | cons step rest ih => exact .cons step (ih second)

/-- 共通Moduleの一方の経路を、役割によって別モデルへ変えず通す。 -/
theorem lift_runtime (side : Side) (path : Runtime.Path policy rules (records side) (contracts side) first last)
    (s : Connection.State Payload policy rules) (known : s.agents side = first) :
    Path policy rules roles records contracts s (Connection.atAgent s side last) := by
  induction path generalizing s with
  | nil => rw [← known, Connection.atAgent_current]; exact .nil _
  | @cons first middle last event step rest ih =>
    have firstStep := Step.agent (roles := roles) s side event middle (known ▸ step)
    have tail := ih (Connection.atAgent s side middle) (by simp [Connection.atAgent, Connection.replace])
    simpa only [Connection.atAgent_twice] using Path.cons firstStep tail

end OperatorAgent.AgentModule.Connection.Peer
