import Ensemble.Bridges.ConcreteTrace
import Ensemble.Bridges.OperatorDispatch

/-! # reconnect 操作の射影と具体状態の区別

これは reconnect 要求の部分比較であり、全 dispatch フローのモデルではない。
runner の停止を抽象状態に写さない場合の限界を示す。上部の旧 attention 欄は false に射影し、
batch recovery gate はこの process-local 部分モデルに含めない。 -/
namespace Ensemble.Bridges.RecoveryProjection

open Ensemble.Flow
open Ensemble.Bridges.ConcreteTrace
open Ensemble.Bridges.OperatorDispatch

/-- lifecycle と operator の hold を部分的に射影する。 -/
def observe (r : Runner) : State where
  lease := none
  available := r.lifecycle.available
  attention := false
  dispatchHold := false
  conversationHold := r.queue.conversationHold
  reportHold := r.queue.reportHold
  held := fun _ => False
  pendingReconnects := r.pendingReconnects
  retry := .none
  frozen := fun _ => False
  items := fun _ => none
  lastAttempt := fun _ => none
  completed := fun _ => False
  now := 0

/-- reconnect 要求だけの具体遷移。実際の接続成功ではない。 -/
def reconnectStep (r : Runner) (e : Ensemble.Flow.Event) (obs : List Observation) (next : Runner) : Prop :=
  e = .operation .reconnect ∧ obs = [] ∧ next = r.requestReconnect

/-- reconnect 要求に限定した具体モデル。 -/
def model : Model Runner := ⟨observe, reconnectStep⟩

/-- 稼働中の runner。 -/
def live : Runner := {}

/-- 稼働中の例と停止以外の状態が一致する runner。 -/
def stopped : Runner := { live with stopped := true }

/-- 停止状態を射影しないため、二つの runner は同じ抽象状態に写る。 -/
theorem same_observation : observe live = observe stopped := rfl

/-- 射影遷移には稼働中 runner の reconnect 要求が含まれる。 -/
theorem abstract_reconnect :
    projectedStep model (observe stopped) (.operation .reconnect) []
      (observe live.requestReconnect) := by
  exact ⟨live, live.requestReconnect, same_observation, rfl, rfl, rfl, rfl⟩

/-- 停止済み runner の同じ操作は要求を積まない。 -/
theorem stopped_reconnect_preserves_pending :
    (observe stopped.requestReconnect).pendingReconnects = 0 := by decide

/-- 停止済み runner から上記の抽象遷移を具体遷移へ持ち上げることはできない。 -/
theorem no_lift :
    ¬ ∃ next, reconnectStep stopped (.operation .reconnect) [] next ∧
      observe next = observe live.requestReconnect := by
  rintro ⟨next, ⟨_, _, rfl⟩, h⟩
  have h' := congrArg State.pendingReconnects h
  change 0 = 1 at h'
  contradiction

end Ensemble.Bridges.RecoveryProjection
