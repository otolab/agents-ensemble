import Ensemble.NormalShutdownResume.AntiRepack

/-! # 正常停止の有限回帰例

停止要求後の資源登録を示す。二巡は `TwoRounds`、複数 worker は `Workers`、
未終結・保存の回帰は `Regression` に置く。実 runtime への適合は未接続。 -/
namespace Ensemble.NormalShutdownResume.Example

/-- 任意の席に属する異なる論理会話を初期の参照に置く。 -/
def initialDurable : Durable where
  selected := fun seat => some ⟨0, seat, 0⟩
  transcripts := fun _ => none
/-- 場と席の参照を持つ開始観測。 -/

def initialView : View where
  data := ⟨0, .running, fun _ => .absent, fun _ => {}, initialDurable⟩
  conductorPending := none
  conductorPrevious := .unknown
/-- 停止要求受付後の観測。 -/

def accepted : View := { initialView with data := { initialView.data with phase := .stopping } }
/-- 受付後に新規資源を所有した観測。 -/
def registered : View :=
  { accepted with data := { accepted.data with resources := update accepted.data.resources (.worker 1) .running } }
/-- 所有資源の停止後の観測。 -/
def closed : View :=
  { registered with data := { registered.data with resources := update registered.data.resources (.worker 1) .stopped } }
/-- 停止が完了した観測。 -/
def completed : View := { closed with data := { closed.data.forget with phase := .stopped } }
/-- 例の開始観測は初期条件を満たす。 -/

theorem initial : Initial initialView := by
  simp [Initial, initialView, Data.Aligned, Data.alignedSeat, initialDurable]
/-- 停止要求を受け付ける。 -/

theorem accepted_step : Step initialView .stopAccepted accepted := .acceptStop initialView rfl
/-- 受付後でも資源を登録できる。 -/

theorem register_after_request : Step accepted (.resourceRegistered (.worker 1)) registered :=
  .register accepted (.worker 1) rfl
/-- 稼働中の子があれば完了できない。 -/

theorem live_child_prevents_completion : ¬ ∃ t, Step registered .activitiesStopped t := by
  intro ⟨t, step⟩
  have running : registered.data.resources (.worker 1) = .running := by simp [registered, update]
  exact running_prevents_completion running step
/-- 登録済み worker の資源を停止できる。 -/

theorem close_worker : Step registered (.resourceStopped (.worker 1)) closed := by
  apply Step.stopResource
  simp [registered, update]
/-- 全所有資源停止後に完了できる。 -/

theorem complete_after_close : Step closed .activitiesStopped completed := by
  apply Step.complete
  · rfl
  · intro r running
    simp [closed, registered, accepted, initialView, update] at running
    split at running <;> simp_all

/-- 未attach worker は未所有のままであり、停止済み process とはされない。 -/
theorem lazy_worker_absent : completed.data.resources (.worker 2) = .absent := by
  simp [completed, closed, registered, accepted, initialView, Data.forget, update]

/-- 上記の出来事すべてを同じ可視列に残す有限経路。 -/
theorem finite_path :
    Run initialView [.stopAccepted, .resourceRegistered (.worker 1),
      .resourceStopped (.worker 1), .activitiesStopped] completed :=
  .cons accepted_step (.cons register_after_request (.cons close_worker (.cons complete_after_close (.nil _))))

end Ensemble.NormalShutdownResume.Example
