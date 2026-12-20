import Ensemble.Flow.Progress

/-! # 具体実行から Flow への汎用射影

任意の具体状態・遷移と Flow 観測を用いた枠組み。コード対応下部を Model の値として
与えて利用できるが、特定下部の置換証明ではない。逆向きに連続した具体実行を
持ち上げる保証もない。一般 Flow 進行性質は別。公開名と旧 module の互換性、
移設の経緯は [配置表](../PLACEMENT.md) に記す。
-/

/-! # 具体状態を保持する実行と抽象仕様への射影

抽象状態が同じでも具体状態が異なる場合がある。有限実行は具体的な中間状態を
保持し、射影した遷移を逆向きにつないで具体実行とみなさない。
-/
namespace Bridges.ConcreteTrace

open Ensemble.Flow
open Ensemble.Vocabulary

/-- 具体状態と、抽象仕様で観測できる状態への写像。 -/
structure Model (σ : Type) where
  observe : σ → State
  step : σ → Event → List Observation → σ → Prop

/-- 中間状態を具体状態のままつないだ有限実行。 -/
inductive Run {σ : Type} (model : Model σ) : σ → List (Event × List Observation) → σ → Prop where
  | nil (s : σ) : Run model s [] s
  | cons {s t u : σ} {e : Event} {o : List Observation} {rest : List (Event × List Observation)} :
      model.step s e o t → Run model t rest u → Run model s ((e, o) :: rest) u

/-- 具体遷移の両端を射影した抽象遷移。連続実行の逆向きの対応は保証しない。 -/
def projectedStep {σ : Type} (model : Model σ) : Transition :=
  fun s e obs t => ∃ a b, model.observe a = s ∧ model.observe b = t ∧ model.step a e obs b

/-- 具体的な初期状態の射影。 -/
def projectedInitial {σ : Type} (model : Model σ) (initial : σ → Prop) : State → Prop :=
  fun s => ∃ a, initial a ∧ model.observe a = s

/-- 具体実行は同じ観測列の抽象実行に射影できる。逆は一般に成り立たない。 -/
theorem run_projects {σ : Type} (model : Model σ) {a b : σ} {trace : List (Event × List Observation)}
    (h : Run model a trace b) : Ensemble.Flow.Run (projectedStep model) (model.observe a) trace (model.observe b) := by
  induction h with
  | nil s => exact .nil (model.observe s)
  | @cons s t u e o rest hstep hrun ih =>
    exact .cons ⟨s, t, rfl, rfl, hstep⟩ ih

/-- 初期状態からの具体実行も、射影先では到達可能である。 -/
theorem reachable_projects {σ : Type} (model : Model σ) (initial : σ → Prop)
    {a b : σ} {trace : List (Event × List Observation)} (ha : initial a) (h : Run model a trace b) :
    Reachable (projectedInitial model initial) (projectedStep model) (model.observe b) := by
  exact ⟨model.observe a, trace, ⟨a, ha, rfl⟩, run_projects model h⟩

/-- 射影先の消失防止が成り立てば、具体実行上でも保留項目は消失しない。 -/
theorem noEventLoss_concrete {σ : Type} (model : Model σ) (initial : σ → Prop)
    (property : NoEventLoss (projectedInitial model initial) (projectedStep model))
    {start s t : σ} {past trace : List (Event × List Observation)} {id : EventId} {kind : ItemKind}
    (hstart : initial start) (hprefix : Run model start past s)
    (hpending : Pending (model.observe s) id kind) (hrun : Run model s trace t)
    (hdispatch : ¬ Dispatched trace id) (hdiscard : ¬ Observed trace (.discarded id)) :
    Pending (model.observe t) id kind := by
  exact property (model.observe s) trace (model.observe t) id kind
    (reachable_projects model initial hstart hprefix) hpending (run_projects model hrun) hdispatch hdiscard

/-- 受理後の保持は、具体履歴とその観測列に対して抽象命題から従う。 -/
theorem acceptedEventRetained_concrete {σ : Type} (model : Model σ) (initial : σ → Prop)
    (property : AcceptedEventRetained (projectedInitial model initial) (projectedStep model))
    {start s t u : σ} {past trace : List (Event × List Observation)}
    {event : Event} {obs : List Observation} {id : EventId} {kind : ItemKind}
    (hstart : initial start) (hpast : Run model start past s)
    (hstep : model.step s event obs t) (haccepted : .accepted id kind ∈ obs)
    (hrun : Run model t trace u) (hdispatch : ¬ Dispatched trace id)
    (hdiscard : ¬ Observed trace (.discarded id)) :
    Pending (model.observe u) id kind := by
  exact property (model.observe s) (model.observe t) (model.observe u) event obs trace id kind
    (reachable_projects model initial hstart hpast)
    ⟨s, t, rfl, rfl, hstep⟩ haccepted (run_projects model hrun) hdispatch hdiscard

/-- 無限実行も具体状態の列を保持する。 -/
structure Execution {σ : Type} (model : Model σ) where
  state : Nat → σ
  event : Nat → Event
  observations : Nat → List Observation
  valid : ∀ n, model.step (state n) (event n) (observations n) (state (n + 1))

/-- 具体的な無限実行を抽象状態と同じ観測の無限実行へ射影する。 -/
def Execution.project {σ : Type} {model : Model σ} (run : Execution model) : Ensemble.Flow.Execution where
  state := fun n => model.observe (run.state n)
  event := run.event
  observations := run.observations

/-- 射影された無限実行は射影遷移に従う。 -/
theorem Execution.project_valid {σ : Type} {model : Model σ} (run : Execution model) :
    ValidExecution (projectedStep model) run.project := by
  intro n
  exact ⟨run.state n, run.state (n + 1), rfl, rfl, run.valid n⟩

end Bridges.ConcreteTrace
