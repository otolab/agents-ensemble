import OperatorAgent.AgentModule.Refinement
import OperatorAgent.Harness.MachineExample

/-! # 同じ内部 Flow 上の非空な局所経路

受付0、意図2、call0、試行0、内容7の指定例。例専用の正常更新関係を使い、
一般の評価時点・開始／resumeは採用せず、入力ごとの公開追跡も要請しない。
実runtimeの再現ではない。
-/
namespace OperatorAgent.AgentModule.Example

open OperatorAgent.Harness
open OperatorAgent.Harness.Queue


/-- 明示対象を値で表し、状況7でのみ適合する具体的な解釈。 -/
def rules : Interpretation where
  meaning value situation target := target = value ∧ situation = 7
  evaluation _ := 7

/-- 元意図はcall0を明示する。 -/
def intent : Intent := ⟨2, 0⟩

/-- 評価結果は同じ元意図・状況7・対象call0を保持する。 -/
def checked : Checked := ⟨intent, 7, 0⟩

/-- 新規の整合する内部開始点。公開の開始操作の採用ではない。 -/
def start : Flow.State Queue.Example.policy rules := Flow.initial Queue.Example.policy rules .succeeded

/-- 例の最初の要求受付。 -/
theorem accept_core : Queue.Step Queue.Example.policy start.core (.accept Queue.Example.m1) [.accepted 0] Queue.Example.accepted :=
  .accept _ _ (by simp [start, Flow.initial, Queue.initial, Queue.Example.m1]) trivial

/-- 受付後の内部状態。 -/
def accepted : Flow.State Queue.Example.policy rules := Flow.advance start accept_core

/-- 保持された要求だけから最初の呼出しを準備する。 -/
theorem prepare_core : Queue.Step Queue.Example.policy accepted.core (.send 0 [Queue.Example.m1]) [.send 0 [Queue.Example.m1]] Queue.Example.sent :=
  .send _ _ _ Queue.Example.first_ready

/-- 作用は出たが、まだ実行事象のない状態。 -/
def prepared : Flow.State Queue.Example.policy rules := Flow.advance accepted prepare_core

/-- call0の実発行知識を更新する既存Queue遷移。 -/
theorem execute_core : Queue.Step Queue.Example.policy prepared.core (.issued 0) []
    (Queue.updateCall prepared.core 0 { Queue.Example.firstCall with issued := true }) :=
  .issued _ _ Queue.Example.firstCall (by simp [prepared, Flow.advance, Queue.Example.sent, Queue.updateCall, Queue.put])

/-- 同じcall0のモデル内実行事象を記録した状態。 -/
def executed : Flow.State Queue.Example.policy rules :=
  { Flow.advance prepared execute_core with
    executions := fun ref => if ref = 0 then true else prepared.executions ref }

/-- 受付・準備・実行が同じ Flow で到達する。 -/
theorem execution_path : Flow.Path Queue.Example.policy rules start executed := by
  apply Flow.Path.cons (Flow.Step.queue start accept_core (by simp) (by simp))
  apply Flow.Path.cons (Flow.Step.queue accepted prepare_core (by simp) (by simp))
  apply Flow.Path.cons (Flow.Step.execute prepared 0 Queue.Example.firstCall
    (by simp [prepared, Flow.advance, Queue.Example.sent, Queue.updateCall, Queue.put]) rfl
    ⟨Queue.Example.firstCall, by
      simp [prepared, Flow.advance, Queue.Example.sent, Queue.updateCall, Queue.put], rfl⟩ execute_core)
  exact .nil _

/-- 元意図を受付した状態。会話のsend未終結を変えない。 -/
def intentHeld : Flow.State Queue.Example.policy rules := { executed with intents := [intent] }

/-- 確認した意図と具体対象からQueueの制御要求を作る。 -/
theorem check_core : Queue.Step Queue.Example.policy intentHeld.core (.accept Queue.Example.cancel) [.accepted 2]
    { intentHeld.core with requests := intentHeld.core.requests ++ [Queue.Example.cancel] } :=
  .accept _ _ (by simp [intentHeld, executed, Flow.advance, prepared, accepted,
    Queue.Example.sent, Queue.Example.accepted, Queue.updateCall, Queue.Example.cancel, Queue.Example.m1]) trivial

/-- 実際に適合確認を満たす証明付き内部記録。 -/
def certificate : Flow.Certificate rules := ⟨checked, rfl, ⟨rfl, rfl⟩⟩

/-- 適合確認を経て、具体要求と証拠が保持された状態。 -/
def verified : Flow.State Queue.Example.policy rules :=
  { Flow.advance intentHeld check_core with checks := Queue.put intentHeld.checks 2 certificate }

/-- 確認段階が到達する。証拠を最初から仮定した開始状態ではない。 -/
theorem verification_path : Flow.Path Queue.Example.policy rules executed verified := by
  apply Flow.Path.cons (Flow.Step.intent executed intent (by simp [executed, prepared,
    accepted, start, Flow.advance, Flow.initial]))
  apply Flow.Path.cons (Flow.Step.check intentHeld intent Queue.Example.cancel checked
    (by simp [intentHeld]) rfl rfl rfl ⟨rfl, rfl⟩ rfl rfl check_core)
  exact .nil _

/-- 同じ確認済み対象call0が未終結なので制御を発行できる。 -/
theorem control_core : Queue.Step Queue.Example.policy verified.core (.control 0 2) [.control 0 2 0 .cancel]
    { verified.core with controls := Queue.put verified.core.controls 0 ⟨2, 0, .cancel, false⟩ } := by
  apply Queue.Step.control verified.core 0 Queue.Example.cancel 0 .cancel
  · simp [verified, Flow.advance]
  · rfl
  · simp [verified, intentHeld, executed, prepared, accepted, start, Flow.advance, Flow.initial,
      Queue.Example.sent, Queue.Example.accepted, Queue.Example.start, Queue.initial, Queue.updateCall]
  · exact ⟨{ Queue.Example.firstCall with issued := true }, by
      simp [verified, intentHeld, executed, prepared, Flow.advance, Queue.updateCall, Queue.put], rfl⟩
  · trivial
  · exact Or.inl rfl

/-- 制御発行後は元意図・対象を別の試行へすり替えず保持する。 -/
def controlled : Flow.State Queue.Example.policy rules :=
  { Flow.advance verified control_core with controls := Queue.put verified.controls 0 checked }

/-- 実行、意図受付、具体化・確認、制御発行の非空な一続きの到達例。 -/
theorem control_path : Flow.Path Queue.Example.policy rules start controlled := by
  have last : Flow.Path Queue.Example.policy rules verified controlled :=
    .cons (Flow.Step.control verified 0 Queue.Example.cancel certificate rfl rfl rfl control_core) (.nil _)
  have append {a b c : Flow.State Queue.Example.policy rules} (left : Flow.Path Queue.Example.policy rules a b)
      (right : Flow.Path Queue.Example.policy rules b c) : Flow.Path Queue.Example.policy rules a c := by
    induction left with
    | nil => exact right
    | cons step _ ih => exact .cons step (ih right)
  exact append execution_path (append verification_path last)

/-- 制御後も同じcall0の正常返却を受け取るQueue遷移。 -/
theorem finish_core : Queue.Step Queue.Example.policy controlled.core (.returned 0 .succeeded) []
    (Queue.finish controlled.core 0 { Queue.Example.firstCall with issued := true }
      (.returned .succeeded) .succeeded) := by
  apply Queue.Step.returned controlled.core 0 { Queue.Example.firstCall with issued := true }
    .succeeded .succeeded
  · simp [controlled, verified, intentHeld, executed, prepared, Flow.advance, Queue.updateCall, Queue.put]
  · rfl
  · decide
  · exact ⟨rfl, rfl⟩

/-- 正常に終結した同じ内部会話。結果本文の公開粒度はまだ採用しない。 -/
def finished : Flow.State Queue.Example.policy rules := Flow.advance controlled finish_core

/-- 元対象を保った制御の後、正常終結へ到達できる。 -/
theorem normal_ending : Flow.Path Queue.Example.policy rules controlled finished ∧
    ¬ Queue.Active finished.core 0 ∧ finished.controls 0 = some checked := by
  refine ⟨.cons (Flow.Step.queue controlled finish_core (by simp) (by simp)) (.nil _), ?_, rfl⟩
  simp [finished, Flow.advance, Queue.finish, Queue.updateCall, Queue.Active, Queue.put]

/-- call0を明示した同じ元意図を、現在の別call1で代用する制御は成立しない。 -/
theorem wrong_target_forbidden {s t : Flow.State Queue.Example.policy rules} {event attempt}
    (step : Flow.Step Queue.Example.policy rules s event t) :
    event.controlled ≠ some (attempt, { checked with target := 1 }) := by
  intro wrong
  have fits := (Flow.control_matches step wrong).2
  simp [rules, checked, intent] at fits

/-- 対象終結が既知なら、その古い対象への制御発行は成立しない。 -/
theorem ended_target_forbidden {s t : Flow.State Queue.Example.policy rules} {event attempt}
    (ended : ¬ Queue.Active s.core checked.target) (step : Flow.Step Queue.Example.policy rules s event t) :
    event.controlled ≠ some (attempt, checked) := by
  intro old
  exact ended ((Flow.step_guarantees step).controlMatches attempt checked old).2.2.1

/-- 正常経路で実際に終結した古い対象には、新たな制御を発行できない。 -/
theorem stale_after_normal {event t attempt} (step : Flow.Step Queue.Example.policy rules finished event t) :
    event.controlled ≠ some (attempt, checked) :=
  ended_target_forbidden normal_ending.2.1 step

/-- 先行send中は、他の要求を選んでも次sendのガードを満たせない。 -/
theorem busy_forbids_send {ref batch} : ¬ CanSend Queue.Example.policy prepared.core ref batch := by
  intro ready
  exact ready.2.2.2.1 0 ⟨Queue.Example.firstCall, by
    simp [prepared, Flow.advance, Queue.Example.sent, Queue.updateCall, Queue.put], rfl⟩

end OperatorAgent.AgentModule.Example
