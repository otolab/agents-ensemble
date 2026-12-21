import OperatorAgent.AgentModule.ResumptionExample

/-! # B1: 元の発行経路で相関した結果の局所遅延受領

current保持案を局所tupleへ隔離する。凍結Harness snapshotと終端後のExternalを分け、
旧Runtime.currentの一般意味やStep/Pathを変更しない。任意割込み・配送必達・実callback
適合・resume越しの経路存続は扱わない。終端証人はモデルの説明で観測APIではない。
-/
namespace OperatorAgent.AgentModule.Reception

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary

section Local
variable {policy : Policy} {rules : Interpretation} {issued : Runtime.State policy rules}
  {p : Formation.Provision} {before first : Formation.State policy rules} {c : Formation.Conditions}

/-- 発行時のcurrentから固定する私的な経路。未来の終端/Promise/提供値を持たない。 -/
structure Channel (issued : Runtime.State policy rules) where
  invocation : Runtime.Invocation
  known : issued.current = some invocation

/-- 未受領の局所tuple。beforeは凍結Harness、agent/finalは終端後の理想事実。
旧Runtime状態として再解釈せず、元Invocationを待受中のまま保持する。 -/
structure Middle (channel : Channel issued) (before : Formation.State policy rules) where
  agent : AgentSession.State
  final : Option (Nat × RunEnd)
  waiting : before.module.runtime.current = some channel.invocation

/-- 終端時に同じ実行の由来を説明する証人。受領値の検索/生成には使わない。 -/
structure Ended {channel : Channel issued} (m : Middle channel before) where
  promise : PromiseState
  provided : Option (Nat × RunEnd)
  action : AgentSession.Action
  terminal : Runtime.Terminal action promise m.final
  step : AgentSession.step before.module.runtime.session action = some m.agent
  member : p.records.prompts (Runtime.attempt before.module.runtime channel.invocation m.agent promise m.final provided)

/-- 受領時に初めて使える内容。call/Batch/resourcesの付替え引数はない。 -/
structure Payload where
  promise : PromiseState
  provided : Option (Nat × RunEnd)
  deriving DecidableEq, Repr

variable {channel : Channel issued} {m : Middle channel before} {data : Payload}

/-- 同じ実行から元の経路へこの内容を受け取った局所辺。発生/必達の仮定ではない。
無関係なpayloadの到来や実callbackからこの辺への適合は主張しない。 -/
inductive Delivered {channel : Channel issued} {m : Middle channel before} (w : Ended (p := p) m) :
    Runtime.Invocation → Payload → Prop where
  | arrives : Delivered w channel.invocation ⟨w.promise, w.provided⟩

/-- 中間でHarnessが持つのは元snapshotのまま。Externalのidleは別のm.agentにある。 -/
def Middle.harness (_m : Middle channel before) : Presentation.State policy rules := before.module

/-- 登録先は元Invocation、観測されたpromise/providedはpayloadから構成する。
agent.messages/finalは意味的記録部分で、Harnessの取得/終結検知値としない。 -/
def prompt (m : Middle channel before) (data : Payload) : PromptAttempt :=
  Runtime.attempt before.module.runtime channel.invocation m.agent data.promise m.final data.provided

/-- 同じ実行の受領辺だけを処理する。証人の値ではなくpayloadを登録し、証人は証明にだけ使う。 -/
def receive {channel : Channel issued} {m : Middle channel before} (w : Ended (p := p) m)
    (data : Payload) (delivery : Delivered w channel.invocation data) : Formation.State policy rules :=
  let spec : PromptSpec (prompt m data) := by cases delivery; exact p.contract.prompt _ w.member
  let runtime := Runtime.settle before.module.runtime channel.invocation m.agent data.promise m.final data.provided
    (Runtime.terminal_idle w.terminal w.step) spec
  { before with module := { before.module with runtime := runtime } }

/-- 合流先の旧settle証人。中間を旧Pathで到達済みとはしない。 -/
def Ended.atomic {channel : Channel issued} {m : Middle channel before} (w : Ended (p := p) m) :
    Resumption.Settlement p before :=
  ⟨channel.invocation, m.waiting, w.action, m.agent, w.promise, m.final, w.provided, w.terminal, w.step, w.member⟩

/-- 登録内容の由来は同じ終端のpromise/provided。経路固定だけでは済ませない。 -/
theorem payload_source (w : Ended (p := p) m) {origin : Runtime.Invocation}
    (delivery : Delivered w origin data) : origin = channel.invocation ∧ data = ⟨w.promise, w.provided⟩ := by
  cases delivery
  exact ⟨rfl, rfl⟩

/-- 同じ経路でも違う決着/提供値を当該実行の受領として処理できない。 -/
theorem wrong_payload (w : Ended (p := p) m) (wrong : data ≠ ⟨w.promise, w.provided⟩) :
    ¬ Delivered w channel.invocation data := fun delivery => wrong (payload_source w delivery).2

/-- 同内容でも別送出元のpayloadを付け替えない。送出元はモデルの由来添字で、受領APIのIDではない。 -/
theorem foreign_source (w : Ended (p := p) m) (other : Runtime.Invocation) (foreign : other ≠ channel.invocation) :
    ¬ Delivered w other data := fun delivery => foreign (payload_source w delivery).1

/-- 中間では全受領台帳/Queue終結/提示/停止印を増減せず、待受Invocationも保存する。
他の既受領応答の提示可能性まで消す政策ではない。 -/
theorem middle_frame (m : Middle channel before) : m.harness = before.module ∧
    m.harness.runtime.current = some channel.invocation ∧
    Presentation.view m.harness = Presentation.view before.module := ⟨rfl, m.waiting, rfl⟩

/-- Externalがidleでも、凍結Harnessの未解決Invocationから新実行/再実行はできない。 -/
theorem middle_no_issue (m : Middle channel before)
    (step : Runtime.Step policy rules p.records p.contract m.harness.runtime event target) :
    event.executed ≠ some call := by
  intro executing
  have quiet := Runtime.issued_serial step executing
  have waiting : m.harness.runtime.current = some channel.invocation := m.waiting
  rw [waiting] at quiet
  cases quiet

/-- 元callがActiveのため新sendのガードも満たさない。blockedは操作しない。 -/
theorem middle_no_send (m : Middle channel before) : ¬ CanSend policy m.harness.runtime.module.core call batch := by
  intro ready
  exact ready.2.2.2.1 channel.invocation.call (before.module.runtime.active _ m.waiting)

/-- 凍結snapshotのガードでは返却/引渡し等によるcall台帳変更がない。
中間の受領台帳非増加はmiddle_frameで示し、任意旧Stepの混入は許可しない。 -/
theorem middle_no_return_handoff (m : Middle channel before)
    (step : Runtime.Step policy rules p.records p.contract m.harness.runtime event target) :
    event.returned = none ∧ target.module.core.calls = before.module.runtime.module.core.calls := by
  have waiting : m.harness.runtime.current = some channel.invocation := m.waiting
  cases step with
  | internal s target event run calls executions noReturn noExecute => exact ⟨noReturn, calls⟩
  | prepare s call batch ready running => exact False.elim (middle_no_send m ready)
  | invoke s call record found fresh pending encode use running resources supply =>
    have quiet := Runtime.execute_has_no_prompt m.harness.runtime fresh pending
    rw [waiting] at quiet
    cases quiet
  | returned s call receipt result known origin evidence queue quiet =>
    rw [waiting] at quiet
    cases quiet
  | handoff s call receipt record known origin success found batch quiet =>
    rw [waiting] at quiet
    cases quiet
  | progress | settle | suspend => exact ⟨rfl, rfl⟩

/-- 受領後だけが旧settle後と一致する。登録はpayload経由で、actualFinalとの一致は既存契約のまま。 -/
theorem joins (w : Ended (p := p) m) (delivery : Delivered w channel.invocation data) :
    receive w data delivery = w.atomic.commit := by cases delivery; rfl

/-- 元の成立prefixと旧settle後への合流が揃った後だけ、既存Boundを再利用する。 -/
theorem joined_bound (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first before)
    (w : Ended (p := p) m) (delivery : Delivered w channel.invocation data) : Formation.Bound (receive w data delivery) := by
  rw [joins w delivery]
  exact Formation.step_bound w.atomic.commit_step (Formation.path_bound path (Formation.start_bound start))

/-- 登録先とInvocationは固定され、登録したpromise/providedは受領payloadそのもの。 -/
theorem registered (w : Ended (p := p) m) (delivery : Delivered w channel.invocation data) :
    ∃ receipt, (receive w data delivery).module.runtime.receipts channel.invocation.call = some receipt ∧
      receipt.invocation = channel.invocation ∧ receipt.prompt.promise = data.promise ∧ receipt.prompt.provided = data.provided := by
  cases delivery
  exact ⟨w.atomic.receipt, by simp [receive, Runtime.settle, Queue.put, Resumption.Settlement.receipt, Ended.atomic], rfl, rfl, rfl⟩

/-- 合流して登録する同じpromptにR1の四条件を適用。valid自体は仮定しない。 -/
theorem joined_obligations (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first before)
    (w : Ended (p := p) m) (delivery : Delivered w channel.invocation data)
    (cooperation : Formation.Cooperation channel.invocation.use)
    (supplied : channel.invocation.supply.PersistentAt channel.invocation.resources channel.invocation.call)
    (settled : Settled data.promise) :
    (prompt m data).use.valid ∧ Preserves channel.invocation.before (prompt m data).atSettlement := by
  cases delivery
  have managed := Resumption.managed_preserves start path w.atomic cooperation supplied settled
  exact ⟨managed.1, managed.2.1⟩

end Local

namespace Example

/-- 実invokeが作ったcurrentから経路を固定。未来の結果や終端状態は参照しない。 -/
def channel : Channel RuntimeExample.issued := ⟨RuntimeExample.issued.current.get (by decide), rfl⟩
/-- 元の成立経路から実invokeへ。経路の登録先はこの時点で固定される。 -/
theorem issued_prefix : Formation.Path
    (Formation.moduleInterface Formation.Example.policy Formation.Example.rules Formation.Example.provision)
    Formation.Example.first (Formation.Example.wrap RuntimeExample.issued) :=
  Formation.Example.to_prepared.append (.cons (.invoke _ Formation.Example.provision.resources rfl ⟨[], rfl⟩
    0 Queue.Example.firstCall RuntimeExample.found RuntimeExample.fresh RuntimeExample.pending
    RuntimeExample.encode Formation.Example.supply rfl) (.nil _))
/-- 発行時の同じ経路を入力保存/開始にも引き継ぐ。 -/
theorem carried : Runtime.Path RuntimeExample.policy RuntimeExample.rules RuntimeExample.records RuntimeExample.contract
    RuntimeExample.issued RuntimeExample.running ∧ RuntimeExample.running.current = some channel.invocation :=
  ⟨.cons (.progress _ RuntimeExample.invocation rfl .saveInput RuntimeExample.savedSession rfl
      (by intro promise final h; cases h) (by intro input h; cases h))
    (.cons (.progress _ RuntimeExample.invocation rfl (.start [.message 10]) RuntimeExample.runningSession
      (by decide) (by intro promise final h; cases h) (by intro input h; cases h)) (.nil _)), rfl⟩
/-- 終端後・未受領の局所中間。Harnessは元current/台帳、Externalは終端後を持つ。 -/
def gap : Middle channel (Formation.Example.wrap RuntimeExample.running) :=
  ⟨RuntimeExample.endedSession, some (11, .stop), rfl⟩
/-- 同じ実行の終端証人。未受領側がこの証人を照会する操作はない。 -/
def ended : Ended (p := Formation.Example.provision) gap :=
  ⟨.resolved, some (11, .stop), .finish 11, .finish 11, rfl, RuntimeExample.member⟩
/-- 元経路へ受領したpayload。call/Batch/resourcesを含まない。 -/
def payload : Payload := ⟨.resolved, some (11, .stop)⟩
/-- この有限例で結果を受領する局所辺。全呼出しへの配送義務ではない。 -/
theorem delivered : Delivered ended channel.invocation payload := .arrives
/-- payload受領後。 -/
def received := receive ended payload delivered
/-- External終端とHarness未受領を分離し、当該記録/終結/提示はまだ増えない。 -/
theorem unreceived : AgentSession.step RuntimeExample.running.session (.finish 11) = some gap.agent ∧
    gap.agent.phase = .idle ∧ gap.harness.runtime.current = some channel.invocation ∧
    gap.harness.runtime.receipts 0 = none ∧ Active gap.harness.runtime.module.core 0 ∧ gap.harness.outputs = [] :=
  ⟨rfl, rfl, rfl, rfl, ⟨_, rfl, rfl⟩, rfl⟩
/-- 誤った提供値も決着値も、この同じ終端の受領にはならない。 -/
theorem reject_wrong : ¬ Delivered ended channel.invocation ⟨.resolved, some (99, .stop)⟩ ∧
    ¬ Delivered ended channel.invocation ⟨.rejected, some (11, .stop)⟩ :=
  ⟨wrong_payload ended (by decide), wrong_payload ended (by decide)⟩
/-- 同じpayload値でも別callを送出元とする受領ではない。 -/
theorem reject_foreign : ¬ Delivered ended { channel.invocation with call := 9 } payload := by
  apply foreign_source ended
  intro same
  have impossible := congrArg Runtime.Invocation.call same
  cases impossible
/-- 同じ受領内容・元Invocationで旧settle後に合流し、その後だけBoundを使う。 -/
theorem merged : received = Formation.Example.wrap RuntimeExample.completed ∧ Formation.Bound received :=
  ⟨joins ended delivered, joined_bound Formation.Example.start Formation.Example.to_running ended delivered⟩
/-- 受領後の同じReceiptで既存handoff/returnedに進む。 -/
theorem returned : Formation.Path
    (Formation.moduleInterface Formation.Example.policy Formation.Example.rules Formation.Example.provision)
    received (Formation.Example.wrap RuntimeExample.closed) := by
  apply Formation.Path.cons (Formation.Step.ordinary
    (.handoff RuntimeExample.completed 0 RuntimeExample.receipt _ rfl rfl ⟨rfl, 11, rfl⟩ rfl rfl rfl) rfl)
  exact .cons (.ordinary (.returned RuntimeExample.handed 0 RuntimeExample.receipt .succeeded rfl rfl
    (.success ⟨rfl, 11, rfl⟩) RuntimeExample.returned_step rfl) rfl) (.nil _)

end Example
end OperatorAgent.AgentModule.Reception
