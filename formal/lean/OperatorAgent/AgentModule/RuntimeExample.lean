import OperatorAgent.AgentModule.RuntimeProperties
import OperatorAgent.AgentModule.Example

/-! # 意味的実行接続の非空な正常経路と停止境界

同じ発行から作る利用宣言を内部証明と四条件の協力から導き、reject時のpreservesにも使う。
例の入力構成はBatch内容から計算するが、一般の伝達政策や通信形式にはしない。
-/
namespace OperatorAgent.AgentModule.RuntimeExample

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary
open OperatorAgent.AgentModule.Runtime

/-- この例の内部投入・previous更新規則。 -/
abbrev policy := Queue.Example.policy
/-- この例の意図解釈。 -/
abbrev rules := AgentModule.Example.rules
/-- 正常な具体例の利用宣言。一般の内部確保はこのBoolの値からは導かない。 -/
def use : AgentUse := ⟨true, true, true, true, true⟩
/-- この例だけの入力構成。メッセージ内容を集計した値に3を添え、定数入力にはしない。 -/
def encode (batch : Batch) : Nat :=
  3 + (batch.map (fun request => match request.body with
    | .message message => message.content
    | _ => 0)).sum
/-- 同じ意味的操作が生成する正常prompt記録。 -/
def good : PromptAttempt := ⟨use, .resolved, [], [10, 11], 10,
  some (11, .stop), some (11, .stop), [11]⟩
/-- 具体例が既存PromptSpecを満たす。実providerについての仮定ではない。 -/
theorem good_spec : PromptSpec good := by
  constructor
  · intro _ _; exact ⟨[10, 11], rfl⟩
  · rfl
  · intro response reason actual
    obtain ⟨rfl, rfl⟩ := Prod.mk.inj (Option.some.inj actual)
    simp [good]
  · intro response _ provided
    obtain ⟨rfl, _⟩ := Prod.mk.inj (Option.some.inj provided)
    exact ⟨[], [], [], rfl⟩

/-- 入力確定後にrejectした同じpromptの別の具体的記録。 -/
def rejected : PromptAttempt := ⟨use, .rejected, [], [10], 10, none, none, []⟩
/-- rejectでも既存契約のprefixを守り、応答の生成を捏造しない具体例。 -/
theorem rejected_spec : PromptSpec rejected := by
  constructor
  · intro _ _; exact ⟨[10], rfl⟩
  · rfl
  · intro response reason impossible; cases impossible
  · intro response impossible; cases impossible

/-- 正常・reject両方の記録があり、他の操作集合は空である具体例。 -/
def records : SessionRecords where
  prompts p := p = good ∨ p = rejected
  aborts _ := False
  injections _ := False
  queueSteps _ := False
  queueHistories _ := False
/-- 非空prompt記録に対する既存採用契約の具体充足。 -/
theorem contract : AdoptedAgentContract records := by
  constructor
  · intro p member
    rcases member with rfl | rfl
    · exact good_spec
    · exact rejected_spec
  all_goals simp [records]

/-- 独立sessionと空の実行台帳。 -/
def start : Runtime.State policy rules := Runtime.initial policy rules .succeeded ⟨0, 0⟩ []
/-- 受付のみの局所後状態。 -/
def accepted : Runtime.State policy rules :=
  Runtime.frame start AgentModule.Example.accepted rfl rfl
/-- 準備の有効性。 -/
theorem ready : CanSend policy accepted.module.core 0 [Queue.Example.m1] := Queue.Example.first_ready
/-- 作用出力済みで実行前。 -/
def prepared : Runtime.State policy rules := Runtime.prepare accepted 0 [Queue.Example.m1] ready
/-- 呼出しレコードを同定する。 -/
theorem found : prepared.module.core.calls 0 = some Queue.Example.firstCall := rfl
/-- このcallはまだ実行されていない。 -/
theorem fresh : prepared.module.executions 0 = false := rfl
/-- 準備済みcallが未終結である。 -/
theorem pending : Active prepared.module.core 0 := ⟨_, found, rfl⟩
/-- 同じQueue発行とsession sendの後状態。 -/
def issued : Runtime.State policy rules :=
  Runtime.invoke prepared 0 Queue.Example.firstCall found fresh pending encode use
/-- 発行時に保存した同じcallと入力の結合。 -/
def invocation : Invocation :=
  ⟨0, [Queue.Example.m1], 10, [], use, Resources.example ⟨0, 0⟩, ⟨Resources.example ⟨0, 0⟩, 0, use⟩⟩
/-- 入力確定後のsession。 -/
def savedSession : AgentSession.State := ⟨⟨0, 0⟩, [10], [], .inputSaved 10, []⟩
/-- 入力確定後も同じ実行中callを保持する。 -/
def saved : Runtime.State policy rules := Runtime.progress issued invocation rfl .saveInput savedSession
/-- 同じ入力を含むcontextで実行するsession。 -/
def runningSession : AgentSession.State := ⟨⟨0, 0⟩, [10], [], .running 10, [.message 10]⟩
/-- LLMターン開始後。 -/
def running : Runtime.State policy rules :=
  Runtime.progress saved invocation rfl (.start [.message 10]) runningSession
/-- 同じsessionの正常finish後。 -/
def endedSession : AgentSession.State := ⟨⟨0, 0⟩, [10, 11], [], .idle, [.message 10, .message 11]⟩
/-- finishから作った記録はこの例のprompt記録そのものである。 -/
theorem member : records.prompts (Runtime.attempt running invocation endedSession
    .resolved (some (11, .stop)) (some (11, .stop))) := Or.inl rfl
/-- 決着記録を登録した状態。まだQueueの返却・handoffとは別。 -/
def completed : Runtime.State policy rules := Runtime.settle running invocation endedSession
  .resolved (some (11, .stop)) (some (11, .stop)) rfl (contract.prompt _ member)
/-- 登録された同じ決着記録。 -/
def receipt : Receipt := ⟨invocation, good, rfl, rfl, rfl, good_spec⟩
/-- 同じcallの引渡しを反映する。 -/
def handed : Runtime.State policy rules := Runtime.returnToQueue completed
  (Queue.Step.handoff _ 0 { Queue.Example.firstCall with issued := true } rfl) rfl
/-- 同じcallの正常返却を反映するQueue遷移。 -/
theorem returned_step : Queue.Step policy handed.module.core (.returned 0 .succeeded) []
    (Queue.finish handed.module.core 0 { Queue.Example.firstCall with issued := true, handed := true }
      (.returned .succeeded) .succeeded) :=
  .returned _ _ _ _ _ rfl rfl (by decide) ⟨rfl, rfl⟩
/-- 正常返却後。 -/
def closed : Runtime.State policy rules := Runtime.returnToQueue handed returned_step rfl

/-- 受付済み状態から実prompt、観測帰属、引渡し、Queue終結までの非空経路。 -/
theorem execution_path : Runtime.Path policy rules records contract accepted closed := by
  apply Runtime.Path.cons (Runtime.Step.prepare accepted 0 [Queue.Example.m1] ready rfl)
  apply Runtime.Path.cons (Runtime.Step.invoke prepared 0 Queue.Example.firstCall found fresh pending
    encode use rfl)
  apply Runtime.Path.cons (Runtime.Step.progress issued invocation rfl .saveInput savedSession rfl
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible))
  apply Runtime.Path.cons (Runtime.Step.progress saved invocation rfl (.start [.message 10]) runningSession
    (by decide) (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible))
  apply Runtime.Path.cons (Runtime.Step.settle running invocation rfl (.finish 11) endedSession
    .resolved (some (11, .stop)) (some (11, .stop)) (.finish 11) rfl member)
  apply Runtime.Path.cons (Runtime.Step.handoff completed 0 receipt _ rfl rfl ⟨rfl, 11, rfl⟩ rfl rfl rfl)
  apply Runtime.Path.cons (Runtime.Step.returned handed 0 receipt .succeeded rfl rfl
    (.success ⟨rfl, 11, rfl⟩) returned_step rfl)
  exact .nil _

/-- 受付から終結までを同じ内部接続でつなぐ。 -/
theorem normal_path : Runtime.Path policy rules records contract start closed :=
  .cons (.internal start AgentModule.Example.accepted _
    (.queue _ AgentModule.Example.accept_core (by simp) (by intro c; simp)) rfl rfl rfl rfl) execution_path

/-- 受付済みの同じ要求から入力確定まで。 -/
theorem accepted_to_saved : Runtime.Path policy rules records contract accepted saved := by
  apply Runtime.Path.cons (Runtime.Step.prepare accepted 0 [Queue.Example.m1] ready rfl)
  apply Runtime.Path.cons (Runtime.Step.invoke prepared 0 Queue.Example.firstCall found fresh pending encode use rfl)
  apply Runtime.Path.cons (Runtime.Step.progress issued invocation rfl .saveInput savedSession rfl
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible))
  exact .nil _

/-- 同じcallの入力確定までの接続経路。伝達元の内容と実入力を照合する際にも使う。 -/
theorem to_saved : Runtime.Path policy rules records contract start saved :=
  .cons (.internal start AgentModule.Example.accepted _
    (.queue _ AgentModule.Example.accept_core (by simp) (by intro c; simp)) rfl rfl rfl rfl) accepted_to_saved

/-- 受付済みの同じ入力を含むcontextでLLMターンを開始するまで。 -/
theorem accepted_to_running : Runtime.Path policy rules records contract accepted running :=
  accepted_to_saved.append (.cons (.progress saved invocation rfl (.start [.message 10]) runningSession
    (by decide) (by intro promise final impossible; cases impossible)
    (by intro input impossible; cases impossible)) (.nil _))

/-- 正常例の到達点。この例のvalidは、実providerや一般の利用宣言供給の証明ではない。 -/
theorem normal_endpoint : closed.session.messages = [10, 11] ∧
    ¬ Active closed.module.core 0 ∧ use.valid := by
  refine ⟨rfl, ?_, by simp [AgentUse.valid, use]⟩
  simp [closed, Runtime.returnToQueue, Flow.advance, Queue.finish,
    Queue.updateCall, Queue.put, Active]

/-- 意味的finish前に、無関係な返却観測でcallを閉じることはできない。 -/
theorem premature_return (step : Runtime.Step policy rules records contract issued event target) :
    event.returned ≠ some (0, .succeeded) := Runtime.no_unrecorded_return rfl step

/-- 行動上の直列性と違う宣言値を与える例。 -/
def misannotatedUse : AgentUse := ⟨false, true, true, true, true⟩
/-- 受取宣言のserial値はコピーせず、同じ発行前状態から供給し直す。 -/
def misannotated : Runtime.State policy rules :=
  Runtime.invoke prepared 0 Queue.Example.firstCall found fresh pending encode misannotatedUse
/-- 別のvalid useを作るのでなく、実際に同じ発行へ入れたuseがvalidになる。 -/
theorem annotation_supplied : ¬ misannotatedUse.valid ∧
    ∀ current, misannotated.current = some current → current.use.valid := by
  refine ⟨by simp [AgentUse.valid, misannotatedUse], ?_⟩
  intro current known
  cases Option.some.inj known
  exact Runtime.callUse_valid prepared fresh pending (by simp [UseRemainder, misannotatedUse])

/-- 入力確定後に同じsessionがrejectした後状態。 -/
def rejectedSession : AgentSession.State := ⟨⟨0, 0⟩, [10], [], .idle, []⟩
/-- 同じ発行前・決着後の列から作ったreject記録の所属。 -/
theorem rejected_member : records.prompts (Runtime.attempt saved invocation rejectedSession .rejected none none) := Or.inr rfl
/-- rejectの完了を知ってもQueueの返却反映はまだ別である。 -/
def rejectedCompleted : Runtime.State policy rules := Runtime.settle saved invocation rejectedSession
  .rejected none none rfl (contract.prompt _ rejected_member)
/-- 同じcallのreject記録。 -/
def rejectedReceipt : Receipt := ⟨invocation, rejected, rfl, rfl, rfl, rejected_spec⟩
/-- 同じ発行から作ったreject記録の生成元。 -/
theorem rejected_completion : Runtime.CompletionAt saved 0 rejectedReceipt :=
  ⟨invocation, .reject, rejectedSession, .rejected, none, none, rfl, rfl, .reject, rfl, rfl, rfl⟩

/-- 応答も正常成功もない同じPromptAttemptに、内部導出したvalidをpreservesへ適用する。 -/
theorem rejected_use_and_preserves : rejectedReceipt.prompt.use.valid ∧
    Preserves rejectedReceipt.invocation.before rejectedReceipt.prompt.atSettlement ∧
    rejectedReceipt.prompt.provided = none := by
  have cooperation : UseRemainder rejectedReceipt.invocation.use := by
    simp [UseRemainder, rejectedReceipt, invocation, use]
  exact ⟨Runtime.completion_use_valid to_saved rejected_completion cooperation,
    Runtime.completion_preserves to_saved rejected_completion cooperation (Or.inr rfl), rfl⟩

/-- unknown返却をQueueへ反映する同じcallの遷移。 -/
theorem unknown_step : Queue.Step policy rejectedCompleted.module.core (.returned 0 .unknown) []
    (Queue.finish rejectedCompleted.module.core 0 { Queue.Example.firstCall with issued := true }
      (.returned .unknown) .failed) := .unknown _ _ _ rfl rfl
/-- unknown返却の反映後。 -/
def unknownClosed : Runtime.State policy rules := Runtime.returnToQueue rejectedCompleted unknown_step rfl
/-- rejectを根拠にunknownを返す非空な対象経路。全rejectの内部返却分類は決めない。 -/
theorem unknown_path : Runtime.Path policy rules records contract start unknownClosed := by
  apply Runtime.Path.cons (Runtime.Step.internal start AgentModule.Example.accepted _
    (.queue _ AgentModule.Example.accept_core (by simp) (by intro c; simp)) rfl rfl rfl rfl)
  apply Runtime.Path.cons (Runtime.Step.prepare accepted 0 [Queue.Example.m1] ready rfl)
  apply Runtime.Path.cons (Runtime.Step.invoke prepared 0 Queue.Example.firstCall found fresh pending
    encode use rfl)
  apply Runtime.Path.cons (Runtime.Step.progress issued invocation rfl .saveInput savedSession rfl
    (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible))
  apply Runtime.Path.cons (Runtime.Step.settle saved invocation rfl .reject rejectedSession .rejected none none
    .reject rfl rejected_member)
  apply Runtime.Path.cons (Runtime.Step.returned rejectedCompleted 0 rejectedReceipt .unknown rfl rfl
    (.unknown (Or.inr rfl)) unknown_step rfl)
  exact .nil _
/-- 実prompt決着、Queue未終結、unknown返却済みを区別する。 -/
theorem unknown_is_not_pending : Active rejectedCompleted.module.core 0 ∧
    rejectedCompleted.current = none ∧ ¬ Active unknownClosed.module.core 0 ∧
    unknownClosed.module.core.previous = .failed := by
  refine ⟨⟨_, rfl, rfl⟩, rfl, ?_, rfl⟩
  simp [unknownClosed, Runtime.returnToQueue, Flow.advance, Queue.finish, Queue.updateCall, Queue.put, Active]

/-- 環境条件を満たさない別の発行宣言。 -/
def badUse : AgentUse := ⟨false, false, false, false, false⟩
/-- 同じ非空な準備から、条件違反の発行を記録した場合。 -/
def badIssued : Runtime.State policy rules :=
  Runtime.invoke prepared 0 Queue.Example.firstCall found fresh pending encode badUse
/-- 環境条件の破れを検出して停止する経路。未終結callは残る。 -/
theorem failure_stop : Runtime.Step policy rules records contract badIssued {}
    { badIssued with blocked := true } ∧ Active badIssued.module.core 0 := by
  refine ⟨.suspend badIssued ?_, ?_⟩
  · exact ⟨⟨0, [Queue.Example.m1], 10, [], Runtime.callUse prepared badUse, Resources.example ⟨0, 0⟩,
    ⟨Resources.example ⟨0, 0⟩, 0, badUse⟩⟩, rfl,
      by simp [UseRemainder, Runtime.callUse, badUse]⟩
  · exact ⟨_, rfl, rfl⟩

/-- 条件違反と停止も、空初期点から同じ内部接続上で到達する。 -/
theorem failure_path : Runtime.Path policy rules records contract start { badIssued with blocked := true } := by
  apply Runtime.Path.cons (Runtime.Step.internal start AgentModule.Example.accepted _
    (.queue _ AgentModule.Example.accept_core (by simp) (by intro c; simp)) rfl rfl rfl rfl)
  apply Runtime.Path.cons (Runtime.Step.prepare accepted 0 [Queue.Example.m1] ready rfl)
  apply Runtime.Path.cons (Runtime.Step.invoke prepared 0 Queue.Example.firstCall found fresh pending
    encode badUse rfl)
  exact .cons failure_stop.1 (.nil _)

/-- 停止後に新たなpromptを発行する経路を正常例と区別する。 -/
theorem stopped_no_issue (step : Runtime.Step policy rules records contract
    { badIssued with blocked := true } event target) : event.executed ≠ some call :=
  Runtime.blocked_no_issue step rfl

end OperatorAgent.AgentModule.RuntimeExample
