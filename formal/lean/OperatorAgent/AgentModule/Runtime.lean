import OperatorAgent.AgentModule.Refinement
import OperatorAgent.AgentModule.Resources
import External.Runtime.AgentSession

/-! # AgentModule 内部と External Agent の意味的な実行接続

同じ instance の AgentSession 操作から記録を作る、稼働中の対象部分。
生イベントの reducer ではなく、実 provider からこの意味的操作への対応は未接続。
開始／resume・公開結果提供・回復政策を決めない。既存 Flow の自由な returned/handoff
経路をここでは公開せず、この instance が作った完了記録だけを消費する。
-/
namespace OperatorAgent.AgentModule.Runtime

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime.AgentBoundary
open External.Runtime

/-- このsliceで協力に残す既存の四条件。serialは内部から導き、ここへ要求しない。
sameLogは同一managerで直列化された注入・extension追記を許す既存の意味のままである。
Module利用者へ新たなwriter禁止を課す公開条件ではなく、実環境適合は別である。 -/
def UseRemainder (u : AgentUse) : Prop :=
  u.managedExtensions = true ∧ u.sameLog = true ∧
    u.listenerSafe = true ∧ u.persistentSession = true

/-- 一回のモデル内 prompt 発行。Batch と入力、発行前の列と利用宣言を保持する。 -/
structure Invocation where
  call : Ref
  batch : Batch
  input : Nat
  before : List Nat
  use : AgentUse
  resources : Resources
  /-- 発行前の供給側宣言を、同じcallのuseと別に保持する。 -/
  supply : CallSupply

/-- 同じ発行から作る決着記録。call は provider が返す ID ではない。 -/
structure Receipt where
  invocation : Invocation
  prompt : PromptAttempt
  input : prompt.input = invocation.input
  before : prompt.before = invocation.before
  use : prompt.use = invocation.use
  spec : PromptSpec prompt

/-- 返却の根拠。正常 stop と、決着したが成功応答を確定しない場合だけを扱う。
他の返却分類を禁止する公開政策ではなく、この稼働中 slice の対象部分である。 -/
inductive ReturnEvidence (p : PromptAttempt) : SendResult → Prop where
  | success (success : PromptSucceeded p) : ReturnEvidence p .succeeded
  | unknown (settled : Settled p.promise) : ReturnEvidence p .unknown

/-- session の終端操作と、その操作が生成する最終応答・Promise の対応。
abort は AgentSession と同様に対象 prompt の終了で、取消要求ではない。 -/
inductive Terminal : AgentSession.Action → PromiseState → Option (Nat × RunEnd) → Prop where
  | finish (response : Nat) : Terminal (.finish response) .resolved (some (response, .stop))
  | reject : Terminal .reject .rejected none
  | abort : Terminal .abort .resolved none

/-- 終端操作のidleはAgentSession自身の遷移から導き、環境へ再要求しない。 -/
theorem terminal_idle (terminal : Terminal action promise final)
    (step : AgentSession.step session action = some next) : next.phase = .idle := by
  cases terminal <;> cases phase : session.phase <;> simp_all [AgentSession.step]
  all_goals cases step; rfl

/-- 内部接続状態。実行中の prompt は Queue の同じ未終結callに結び付く。
履歴は session.messages、提示待ちは親側で扱い、混ぜない。 -/
structure State (policy : Policy) (rules : Interpretation) where
  module : Flow.State policy rules
  session : AgentSession.State
  current : Option Invocation := none
  generated : List Nat := []
  receipts : Ref → Option Receipt := fun _ => none
  blocked : Bool := false
  active : ∀ invocation, current = some invocation → Active module.core invocation.call
  marked : ∀ invocation, current = some invocation → module.executions invocation.call = true
  idle : current = none → session.phase = .idle

/-- 公開開始要求ではなく、稼働中 slice の空の実行台帳を用意する。 -/
def initial (policy : Policy) (rules : Interpretation) (previous : Previous)
    (selection : AgentSession.Selection) (history : List Nat) : State policy rules where
  module := Flow.initial policy rules previous
  session := ⟨selection, history, [], .idle, []⟩
  active := by simp
  marked := by simp
  idle := by simp

/-- Queue が新たなsendを許すなら、この instance の実promptは残っていない。 -/
theorem send_has_no_prompt (s : State policy rules) (ready : CanSend policy s.module.core call batch) :
    s.current = none := by
  cases found : s.current with
  | none => rfl
  | some invocation => exact False.elim (ready.2.2.2.1 invocation.call (s.active invocation found))

/-- 同じcallの再実行禁止とQueue直列性から、実発行時の実prompt非重複を導く。 -/
theorem execute_has_no_prompt (s : State policy rules)
    (fresh : s.module.executions call = false) (pending : Active s.module.core call) :
    s.current = none := by
  cases found : s.current with
  | none => rfl
  | some invocation =>
    have same := Queue.reachable_serial s.module.reachable invocation.call call (s.active invocation found) pending
    have marked := s.marked invocation found
    rw [same, fresh] at marked
    contradiction

/-- calls と実行印を変えない局所操作を接続する。等式は内部の書込み範囲の制限で、
External に求める保証ではない。返却・handoff・resumeによる台帳変更は通らない。 -/
def frame (s : State policy rules) (target : Flow.State policy rules)
    (calls : target.core.calls = s.module.core.calls) (executions : target.executions = s.module.executions) :
    State policy rules where
  module := target
  session := s.session
  current := s.current
  generated := s.generated
  receipts := s.receipts
  blocked := s.blocked
  active := by intro invocation known; simpa [Active, calls] using s.active invocation known
  marked := by intro invocation known; simpa [executions] using s.marked invocation known
  idle := s.idle

/-- send出力だけを作り、実promptや履歴はまだ変更しない。 -/
def prepare (s : State policy rules) (call : Ref) (batch : Batch)
    (ready : CanSend policy s.module.core call batch) : State policy rules where
  module := Flow.advance s.module (Queue.Step.send s.module.core call batch ready)
  session := s.session
  current := none
  generated := s.generated
  receipts := s.receipts
  blocked := s.blocked
  active := by simp
  marked := by simp
  idle := by intro _; exact s.idle (send_has_no_prompt s ready)

/-- 同じ発行へ供給する利用宣言。serialを受取宣言からコピーせず、発行前の実行状態から作る。
このBoolがtrueである根拠には、execute_has_no_promptで内部不変条件を使う。 -/
def callUse (s : State policy rules) (cooperation : AgentUse) : AgentUse :=
  { cooperation with serialPrompt := s.current.isNone }

/-- 当該発行の内部非重複と既存四条件の協力から、同じcallUseのvalidを導く。 -/
theorem callUse_valid (s : State policy rules) (fresh : s.module.executions call = false)
    (pending : Active s.module.core call) (cooperation : UseRemainder environment) :
    (callUse s environment).valid := by
  have quiet := execute_has_no_prompt s fresh pending
  simpa [AgentUse.valid, callUse, quiet, UseRemainder] using cooperation

/-- モデル内の同じ発行で、QueueのissuedとAgentSessionのsendを共に進める。 -/
def invoke (s : State policy rules) (call : Ref) (record : Call)
    (found : s.module.core.calls call = some record) (_fresh : s.module.executions call = false)
    (pending : Active s.module.core call) (encode : Batch → Nat) (use : AgentUse)
    (resources : Resources := Resources.example s.session.selection)
    (supply : CallSupply := ⟨resources, call, use⟩) : State policy rules where
  module := { Flow.advance s.module (Queue.Step.issued s.module.core call record found) with
    executions := fun other => if other = call then true else s.module.executions other }
  session := { s.session with phase := .awaitingInput (encode record.batch) }
  current := some ⟨call, record.batch, encode record.batch, s.session.messages,
    callUse s { use with persistentSession := use.persistentSession && supply.use.persistentSession },
    { resources with selection := s.session.selection }, supply⟩
  generated := []
  receipts := s.receipts
  blocked := s.blocked
  active := by
    intro invocation known
    cases Option.some.inj known
    exact (Queue.active_observation s.module.core call record { record with issued := true }
      found rfl call).mpr pending
  marked := by intro invocation known; cases Option.some.inj known; simp
  idle := by simp

/-- 発行のsession側操作が実際に有効である。idleは環境に再仮定しない。 -/
theorem invoke_session (s : State policy rules) (found : s.module.core.calls call = some record)
    (fresh : s.module.executions call = false) (pending : Active s.module.core call)
    (encode : Batch → Nat) (use : AgentUse) :
    AgentSession.step s.session (.send (encode record.batch)) =
      some (invoke s call record found fresh pending encode use).session := by
  simp [AgentSession.step, s.idle (execute_has_no_prompt s fresh pending), invoke]

/-- Agent内部の非終端操作。生成列は実際のassistant操作に従ってのみ増やす。 -/
def progress (s : State policy rules) (invocation : Invocation) (known : s.current = some invocation)
    (action : AgentSession.Action) (next : AgentSession.State) : State policy rules where
  module := s.module
  session := next
  current := s.current
  generated := match action with
    | .assistant value | .callTool value => s.generated ++ [value]
    | _ => s.generated
  receipts := s.receipts
  blocked := s.blocked
  active := s.active
  marked := s.marked
  idle := by intro absent; simp [known] at absent

/-- 同じ発行の前状態と、同じsession操作の後状態からPromptAttemptを組み立てる。
providedは独立の接続面の値で、actualFinalと等しいとはここで定義しない。 -/
def attempt (s : State policy rules) (invocation : Invocation) (next : AgentSession.State)
    (promise : PromiseState) (final provided : Option (Nat × RunEnd)) : PromptAttempt where
  use := invocation.use
  promise := promise
  before := invocation.before
  atSettlement := next.messages
  input := invocation.input
  provided := provided
  actualFinal := final
  generatedAfterInput := s.generated ++ final.toList.map Prod.fst

/-- 意味的終端操作の決着だけを台帳へ入れる。既存PromptSpecは別途要求する。 -/
def settle (s : State policy rules) (invocation : Invocation) (next : AgentSession.State)
    (promise : PromiseState) (final provided : Option (Nat × RunEnd))
    (idle : next.phase = .idle) (spec : PromptSpec (attempt s invocation next promise final provided)) :
    State policy rules where
  module := s.module
  session := next
  current := none
  generated := s.generated
  receipts := Queue.put s.receipts invocation.call
    ⟨invocation, attempt s invocation next promise final provided, rfl, rfl, rfl, spec⟩
  blocked := s.blocked
  active := by simp
  marked := by simp
  idle := by intro _; exact idle

/-- 決着記録による返却をQueueへ反映する。実行中の別promptは作らない。 -/
def returnToQueue (s : State policy rules) (step : Queue.Step policy s.module.core input [] next)
    (quiet : s.current = none) : State policy rules where
  module := Flow.advance s.module step
  session := s.session
  current := none
  generated := s.generated
  receipts := s.receipts
  blocked := s.blocked
  active := by simp
  marked := by simp
  idle := by intro _; exact s.idle quiet

/-- 相関済みの内部接続遷移。Rの所属は、この意味的記録についてのみ要求する。
実providerの記録供給とRへの所属の忠実性を新たに公理化するものではない。 -/
inductive Step (policy : Policy) (rules : Interpretation) (records : SessionRecords)
    (contract : AdoptedAgentContract records) : State policy rules → Observation → State policy rules → Prop where
  | internal (s target event) (step : Flow.Step policy rules s.module event target)
      (calls : target.core.calls = s.module.core.calls) (executions : target.executions = s.module.executions)
      (noReturn : event.returned = none) (noExecute : event.executed = none) :
      Step policy rules records contract s event (frame s target calls executions)
  | prepare (s call batch) (ready : CanSend policy s.module.core call batch) (running : s.blocked = false) :
      Step policy rules records contract s { prepared := [(call, batch)] } (prepare s call batch ready)
  | invoke (s call record) (found : s.module.core.calls call = some record)
      (fresh : s.module.executions call = false) (pending : Active s.module.core call)
      (encode : Batch → Nat) (use : AgentUse) (running : s.blocked = false)
      (resources : Resources := Resources.example s.session.selection)
      (supply : CallSupply := ⟨resources, call, use⟩) :
      Step policy rules records contract s { executed := some call }
        (invoke s call record found fresh pending encode use resources supply)
  | progress (s invocation) (known : s.current = some invocation) (action next)
      (step : AgentSession.step s.session action = some next)
      (nonterminal : ∀ promise final, ¬ Terminal action promise final)
      (notSend : ∀ input, action ≠ .send input) :
      Step policy rules records contract s {} (progress s invocation known action next)
  | settle (s invocation) (known : s.current = some invocation) (action next promise final provided)
      (terminal : Terminal action promise final) (step : AgentSession.step s.session action = some next)
      (member : records.prompts (attempt s invocation next promise final provided)) :
      Step policy rules records contract s {}
        (settle s invocation next promise final provided (terminal_idle terminal step) (contract.prompt _ member))
  | returned (s call receipt result) (known : s.receipts call = some receipt)
      (origin : receipt.invocation.call = call) (evidence : ReturnEvidence receipt.prompt result)
      (step : Queue.Step policy s.module.core (.returned call result) [] next)
      (quiet : s.current = none) :
      Step policy rules records contract s { returned := some (call, result) } (returnToQueue s step quiet)
  | handoff (s call receipt record) (known : s.receipts call = some receipt)
      (origin : receipt.invocation.call = call) (success : PromptSucceeded receipt.prompt)
      (found : s.module.core.calls call = some record) (batch : record.batch = receipt.invocation.batch)
      (quiet : s.current = none) :
      Step policy rules records contract s {}
        (returnToQueue s (Queue.Step.handoff s.module.core call record found) quiet)
  | suspend (s) (failure : ∃ invocation, s.current = some invocation ∧ ¬ UseRemainder invocation.use) :
      Step policy rules records contract s {} { s with blocked := true }

/-- 内部接続の有限経路。停止は未終結promptや履歴を消さない。 -/
inductive Path (policy : Policy) (rules : Interpretation) (records : SessionRecords)
    (contract : AdoptedAgentContract records) : State policy rules → State policy rules → Prop where
  | nil (s) : Path policy rules records contract s s
  | cons {s u t event} : Step policy rules records contract s event u →
      Path policy rules records contract u t → Path policy rules records contract s t

end OperatorAgent.AgentModule.Runtime
