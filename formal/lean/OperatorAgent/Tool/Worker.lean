import OperatorAgent.Tool.UseCases
import OperatorAgent.AgentModule.PeerTools
import OperatorAgent.AgentModule.ToolConnection

/-! # 具体Workerと独立Toolの接続

私的状態はadapterそのものであり、別のadapter台帳を重ねない。
同じ実Workerの発行・登録・lookup・Receipt提示を固定射影で論理資源とTool実現へ結ぶ。
実provider適合や結果の必達・終結は対象外。
-/
namespace OperatorAgent.Tool.Worker

open OperatorAgent.AgentModule
open OperatorAgent.Harness
open External.Runtime
open OperatorAgent.Tool.UseCases

/-- 同じ選択keyのprovidedを保持する私的adapter。公開照会口ではない。 -/
structure Adapter where
  logical : View Worker.specification
  selected : Option (Nat × Nat × AgentBoundary.RunEnd) := none

/-- Agentの終了理由を論理資源の数値へ固定変換する。 -/
def reasonCode : AgentBoundary.RunEnd → Nat
  | .unknown => 0 | .pending => 1 | .stop => 2 | .length => 3
  | .toolUse => 4 | .error => 5 | .aborted => 6 | .deferred => 7

/-- 実Batchのmessage受付のみを、参照と本文を保って論理Batchへ写す。 -/
def messageView (request : Queue.Request) : Option Worker.Message :=
  match request.body with
  | .message message => some ⟨request.ref, message.content⟩
  | _ => none

/-- 固定kindの実行済callとReceiptを論理資源として読む。 -/
def runtimeView {policy : Queue.Policy} {rules : Interpretation}
    (kind : Nat) (runtime : Runtime.State policy rules) : Worker.resource.State := fun key =>
  if runtime.module.executions key then
    match runtime.module.core.calls key with
    | none => none
    | some call => some ⟨kind, call.batch.filterMap messageView,
        (runtime.receipts key).bind fun receipt =>
          receipt.prompt.provided.map fun (value, reason) => (value, reasonCode reason)⟩
  else none

/-- Moduleに入っている同じRuntimeだけを射影し、資源を複製しない。 -/
def resourceView {policy : Queue.Policy} {rules : Interpretation}
    (kind : Nat) (s : Tools.State policy rules) : Worker.resource.State :=
  runtimeView kind s.formation.module.runtime

/-- 実行済印でReceiptを整合させる不変条件。空の会話履歴は要求しない。 -/
def ReceiptsMarked {policy : Queue.Policy} {rules : Interpretation}
    (s : Runtime.State policy rules) : Prop :=
  ∀ key receipt, s.receipts key = some receipt → s.module.executions key = true

/-- 実invokeのfreshと既存Receipt不変条件から、同じkeyの旧Receiptがない。 -/
theorem fresh_receipt {policy : Queue.Policy} {rules : Interpretation}
    {s : Runtime.State policy rules} (marked : ReceiptsMarked s)
    (fresh : s.module.executions key = false) : s.receipts key = none := by
  cases known : s.receipts key with
  | none => rfl
  | some receipt => have contradiction := marked key receipt known; simp [fresh] at contradiction

/-- 実invokeは同じkey・実Batchの論理issueを一回だけ作る。 -/
theorem invoke_projection {policy : Queue.Policy} {rules : Interpretation}
    (s : Runtime.State policy rules) (kind key : Nat) (call : Queue.Call)
    (found : s.module.core.calls key = some call)
    (fresh : s.module.executions key = false) (active : Queue.Active s.module.core key)
    (encode : Queue.Batch → Nat) (use : AgentBoundary.AgentUse)
    (resources : Resources) (supply : CallSupply) (marked : ReceiptsMarked s) :
    Worker.Step (runtimeView kind s) (.issue key kind (call.batch.filterMap messageView))
      (runtimeView kind (Runtime.invoke s key call found fresh active encode use resources supply)) := by
  have absent : (runtimeView kind s) key = none := by simp [runtimeView, fresh]
  have oldReceipt := fresh_receipt marked fresh
  have projected : runtimeView kind (Runtime.invoke s key call found fresh active encode use resources supply) =
      Worker.put (runtimeView kind s) key ⟨kind, call.batch.filterMap messageView, none⟩ := by
    funext other
    by_cases same : other = key
    · subst other
      simp [runtimeView, Runtime.invoke, Flow.advance, Queue.updateCall, Queue.put, Worker.put, oldReceipt]
    · simp [runtimeView, Runtime.invoke, Flow.advance, Queue.updateCall, Queue.put, Worker.put, same]
  rw [projected]
  exact .issue _ _ _ _ absent

/-- 同じ実settleのprovided登録時点で、同じkeyへ論理supplyを写す。 -/
theorem settle_supply {policy : Queue.Policy} {rules : Interpretation}
    (s : Runtime.State policy rules) (kind : Nat) (invocation : Runtime.Invocation)
    (current : s.current = some invocation) (call : Queue.Call)
    (found : s.module.core.calls invocation.call = some call)
    (empty : s.receipts invocation.call = none)
    (next : AgentSession.State) (promise : AgentBoundary.PromiseState)
    (final : Option (Nat × AgentBoundary.RunEnd)) (value : Nat) (reason : AgentBoundary.RunEnd)
    (idle : next.phase = .idle)
    (spec : AgentBoundary.PromptSpec (Runtime.attempt s invocation next promise final (some (value, reason)))) :
    Worker.Step (runtimeView kind s) (.supply invocation.call value (reasonCode reason))
      (runtimeView kind (Runtime.settle s invocation next promise final (some (value, reason)) idle spec)) := by
  have marked := s.marked invocation current
  have known : (runtimeView kind s) invocation.call =
      some ⟨kind, call.batch.filterMap messageView, none⟩ := by
    simp [runtimeView, marked, found, empty]
  have projected : runtimeView kind (Runtime.settle s invocation next promise final (some (value, reason)) idle spec) =
      Worker.put (runtimeView kind s) invocation.call
        ⟨kind, call.batch.filterMap messageView, some (value, reasonCode reason)⟩ := by
    funext other
    by_cases same : other = invocation.call
    · subst other
      simp [runtimeView, Runtime.settle, Runtime.attempt, Queue.put, Worker.put, marked, found]
    · simp [runtimeView, Runtime.settle, Runtime.attempt, Queue.put, Worker.put, same]
  rw [projected]
  exact .supply _ _ _ _ _ known rfl

/-- 選択した具体Moduleの台帳を読み、providedがある場合だけ取得後のadapterを返す。 -/
def acquire {policy : Queue.Policy} {rules : Interpretation}
    (s : Tools.State policy rules) (q : Adapter) (key : Nat) : Option Adapter :=
  match s.formation.module.runtime.receipts key with
  | none => none
  | some receipt =>
    match receipt.prompt.provided with
    | none => none
    | some (value, reason) => some { q with selected := some (key, value, reason) }

/-- 取得が成功した場合は、実台帳から選択keyで読んだReceiptに同じ値がある。 -/
theorem acquire_source {policy : Queue.Policy} {rules : Interpretation}
    {s : Tools.State policy rules} {q next : Adapter} {key : Nat}
    (got : acquire s q key = some next) :
    ∃ receipt value reason,
      s.formation.module.runtime.receipts key = some receipt ∧
      receipt.prompt.provided = some (value, reason) ∧
      next = { q with selected := some (key, value, reason) } := by
  cases known : s.formation.module.runtime.receipts key with
  | none => simp [acquire, known] at got
  | some receipt =>
    cases provided : receipt.prompt.provided with
    | none => simp [acquire, known, provided] at got
    | some pair =>
      rcases pair with ⟨value, reason⟩
      have equal : next = { q with selected := some (key, value, reason) } := by
        simpa [acquire, known, provided] using got.symm
      exact ⟨receipt, value, reason, rfl, provided, equal⟩

/-- 実行印と実Batchがあるとき、取得された同じ値がその時点の論理記録に現れる。 -/
theorem acquired_record {policy : Queue.Policy} {rules : Interpretation}
    {s : Tools.State policy rules} {q next : Adapter} {kind key : Nat}
    (marked : s.formation.module.runtime.module.executions key = true)
    (found : s.formation.module.runtime.module.core.calls key = some call)
    (got : acquire s q key = some next) :
    ∃ receipt value reason,
      s.formation.module.runtime.receipts key = some receipt ∧
      receipt.prompt.provided = some (value, reason) ∧
      next.selected = some (key, value, reason) ∧
      resourceView kind s key = some ⟨kind, call.batch.filterMap messageView, some (value, reasonCode reason)⟩ := by
  obtain ⟨receipt, value, reason, known, provided, equal⟩ := acquire_source got
  subst next
  exact ⟨receipt, value, reason, known, provided, rfl, by simp [resourceView, runtimeView, marked, found, known, provided]⟩

/-- 同じReceiptが現に残っていれば、取得したその記録を既存の実reply段に使う。 -/
theorem acquired_reply {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : Tools.State policy rules} {q next : Adapter} {key : Nat}
    (got : acquire s q key = some next)
    (confirmed : Formation.Confirmed t.formation)
    (retained : ∀ receipt, s.formation.module.runtime.receipts key = some receipt →
      t.formation.module.runtime.receipts key = some receipt) :
    ∃ receipt value reason,
      s.formation.module.runtime.receipts key = some receipt ∧
      t.formation.module.runtime.receipts key = some receipt ∧
      receipt.prompt.provided = some (value, reason) ∧
      next.selected = some (key, value, reason) ∧
      ToolPort.Local config p t (.ordinary (some (.agent value))) (ToolPort.shown t value) := by
  obtain ⟨receipt, value, reason, known, provided, rfl⟩ := acquire_source got
  exact ⟨receipt, value, reason, known, retained receipt known, provided, rfl,
    (ToolPort.Showing.run (config := config)
      ⟨key, receipt, retained receipt known, rfl, reason, provided, confirmed⟩)⟩

/-- 既存Receiptの実行印整合はRuntimeのすべての実段で保たれる。 -/
theorem receipts_marked_step {policy : Queue.Policy} {rules : Interpretation}
    {p : Formation.Provision} {s t : Runtime.State policy rules} {event}
    (run : Runtime.Step policy rules p.records p.contract s event t)
    (marked : ReceiptsMarked s) : ReceiptsMarked t := by
  intro key receipt known
  rcases ToolPort.registration_step run known with old | ⟨same, registration⟩
  · exact ToolPort.execution_retained run (marked key receipt old)
  · cases registration with
    | settle invocation current action next promise final provided terminal valid member =>
      simpa [Runtime.settle, ← same] using s.marked invocation current

/-- 実行中のそのcallのReceiptが未登録である局所整合。 -/
def CurrentClean {policy : Queue.Policy} {rules : Interpretation} (s : Runtime.State policy rules) : Prop :=
  ∀ invocation, s.current = some invocation → s.receipts invocation.call = none

/-- 実発行のfreshと実段の保持から、登録前の空欄を維持する。 -/
theorem clean_step {policy : Queue.Policy} {rules : Interpretation}
    {p : Formation.Provision} {s t : Runtime.State policy rules} {event}
    (run : Runtime.Step policy rules p.records p.contract s event t)
    (marked : ReceiptsMarked s) (clean : CurrentClean s) : CurrentClean t := by
  cases run with
  | invoke s key call found fresh active encode use running resources supply =>
    intro invocation current
    simp only [Runtime.invoke, Option.some.injEq] at current
    subst invocation
    simpa [Runtime.invoke] using fresh_receipt marked fresh
  | internal | prepare | progress | settle | returned | handoff | suspend =>
    first
    | solve | simp [CurrentClean, Runtime.frame, Runtime.prepare, Runtime.progress, Runtime.settle,
        Runtime.returnToQueue]
    | simpa [CurrentClean, Runtime.frame, Runtime.prepare, Runtime.progress, Runtime.settle,
        Runtime.returnToQueue] using clean

/-- 実issueでないRuntime段は実行印を変えない。 -/
theorem exec_stable {policy : Queue.Policy} {rules : Interpretation}
    {p : Formation.Provision} {s t : Runtime.State policy rules} {event}
    (run : Runtime.Step policy rules p.records p.contract s event t)
    (noIssue : event.executed = none) : t.module.executions = s.module.executions := by
  cases run <;> simp_all [Runtime.frame, Runtime.prepare, Runtime.progress, Runtime.settle, Runtime.returnToQueue, Flow.advance]

/-- 実行印のあるkeyが同じQueueの実callを持つ局所整合。 -/
def ExecutedCalls {policy : Queue.Policy} {rules : Interpretation} (s : Runtime.State policy rules) : Prop :=
  ∀ key, s.module.executions key = true → ∃ call, s.module.core.calls key = some call

/-- 通常制御を含む全Runtime段で実行済callの存在が保たれる。 -/
theorem calls_step {policy : Queue.Policy} {rules : Interpretation}
    {p : Formation.Provision} {s t : Runtime.State policy rules} {event}
    (run : Runtime.Step policy rules p.records p.contract s event t)
    (calls : ExecutedCalls s) : ExecutedCalls t := by
  by_cases noIssue : event.executed = none
  · have executions := exec_stable run noIssue
    intro key mark
    obtain ⟨call, found⟩ := calls key (by simpa [executions] using mark)
    rcases ToolPort.queue_step run with ⟨input, effects, step⟩ | same
    · obtain ⟨later, found, _, _⟩ := Queue.call_origin_retained step found
      exact ⟨later, found⟩
    · exact ⟨call, by simpa [same] using found⟩
  · cases run with
    | invoke s key call found fresh active encode use running resources supply =>
      intro other mark
      by_cases same : other = key
      · subst other
        exact ⟨{ call with issued := true }, by simp [Runtime.invoke, Flow.advance, Queue.updateCall, Queue.put]⟩
      · have old : s.module.executions other = true := by
          simpa [Runtime.invoke, same] using mark
        obtain ⟨record, held⟩ := calls other old
        exact ⟨record, by simpa [Runtime.invoke, Flow.advance, Queue.updateCall, Queue.put, same] using held⟩
    | internal | prepare | progress | settle | returned | handoff | suspend => simp_all

/-- 登録済みReceiptは、実行中callの未登録整合を保つどの実段でも上書きされない。 -/
theorem receipt_retained {policy : Queue.Policy} {rules : Interpretation}
    {p : Formation.Provision} {s t : Runtime.State policy rules} {event}
    (run : Runtime.Step policy rules p.records p.contract s event t)
    (clean : CurrentClean s) (known : s.receipts key = some receipt) :
    t.receipts key = some receipt := by
  cases run with
  | settle s invocation current action next promise final provided terminal valid member =>
    by_cases same : key = invocation.call
    · have noOld := clean invocation current
      rw [← same, known] at noOld
      cases noOld
    · simpa [Runtime.settle, Queue.put, same] using known
  | internal | prepare | invoke | progress | returned | handoff | suspend => exact known

/-- 発行・Receipt変更のない通常実段は、資源全体を凍結せず論理射影だけを保つ。 -/
theorem ordinary_projection {policy : Queue.Policy} {rules : Interpretation}
    {p : Formation.Provision} {s t : Runtime.State policy rules} {event}
    (run : Runtime.Step policy rules p.records p.contract s event t)
    (noIssue : event.executed = none)
    (receipts : t.receipts = s.receipts)
    (calls : ExecutedCalls s) (kind : Nat) : runtimeView kind t = runtimeView kind s := by
  have executions := exec_stable run noIssue
  funext key
  have queues := ToolPort.queue_step run
  by_cases mark : s.module.executions key = true
  · obtain ⟨call, found⟩ := calls key mark
    rcases queues with ⟨input, effects, step⟩ | same
    · obtain ⟨later, laterFound, batch, _⟩ := Queue.call_origin_retained step found
      simp [runtimeView, executions, mark, found, laterFound, batch, receipts]
    · simp [runtimeView, executions, mark, found, same, receipts]
  · have markfalse : s.module.executions key = false := Bool.eq_false_iff.mpr mark
    simp [runtimeView, executions, markfalse]

/-- 論理投影に必要な内部整合。会話履歴や過去の整合した記録を空にはしない。 -/
def Consistent {policy : Queue.Policy} {rules : Interpretation} (s : Runtime.State policy rules) : Prop :=
  ReceiptsMarked s ∧ CurrentClean s ∧ ExecutedCalls s

/-- 任意の会話履歴を与えた既存Runtime初期状態は整合する。 -/
theorem initial_consistent (policy : Queue.Policy) (rules : Interpretation) (previous : Previous)
    (selection : AgentSession.Selection) (history : List Nat) :
    Consistent (Runtime.initial policy rules previous selection history) := by
  simp [Consistent, ReceiptsMarked, CurrentClean, ExecutedCalls, Runtime.initial, Flow.initial]

/-- 保存は実Runtime段から導き、整合自体に全経路由来を隠さない。 -/
theorem consistent_step {policy : Queue.Policy} {rules : Interpretation}
    {p : Formation.Provision} {s t : Runtime.State policy rules} {event}
    (run : Runtime.Step policy rules p.records p.contract s event t)
    (valid : Consistent s) : Consistent t :=
  ⟨receipts_marked_step run valid.1, clean_step run valid.1 valid.2.1, calls_step run valid.2.2⟩

/-- 通常ToolPort局所段の実Runtime射影を介して整合を保つ。 -/
theorem local_consistent {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : Tools.State policy rules} {event} (run : ToolPort.Local config p s event t)
    (valid : Consistent s.formation.module.runtime) : Consistent t.formation.module.runtime := by
  rcases ToolPort.runtime_projection run with ⟨_, actual⟩ | same
  · exact consistent_step actual valid
  · simpa [same] using valid

/-- 登録済Receiptは、同じ整合済Workerのどの局所段でも保持される。 -/
theorem local_receipt_retained {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : Tools.State policy rules} {event} (run : ToolPort.Local config p s event t)
    (valid : Consistent s.formation.module.runtime)
    (known : s.formation.module.runtime.receipts key = some receipt) :
    t.formation.module.runtime.receipts key = some receipt := by
  rcases ToolPort.runtime_projection run with ⟨_, actual⟩ | same
  · exact receipt_retained actual valid.2.1 known
  · simpa [same] using known

/-- 取得後の任意の合法局所経路でも、同じReceiptそのものを保持する。 -/
theorem path_receipt_retained {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : Tools.State policy rules} (path : Tools.Path config (fun _ => none) p s t)
    (valid : Consistent s.formation.module.runtime)
    (known : s.formation.module.runtime.receipts key = some receipt) :
    Consistent t.formation.module.runtime ∧ t.formation.module.runtime.receipts key = some receipt := by
  induction path with
  | nil => exact ⟨valid, known⟩
  | snoc path step ih =>
    obtain ⟨prior, stored⟩ := ih
    exact ⟨local_consistent step prior, local_receipt_retained step prior stored⟩

/-- 受領は前の操作を消し、同じ要求と固定解釈を私的状態に入れる。 -/
inductive Receive : Adapter → ToolProtocol.Request → Worker.Operation → Adapter → Prop where
  | accept (q request operation) (empty : q.logical.current = none) :
      Receive q request operation ⟨⟨some (request, operation), none, none⟩, none⟩

/-- 私的取得は論理記録を読み、成立と実提示はその資源段そのものを使う。 -/
inductive Progress : {r t : Worker.resource.State} → Adapter → Move Worker.resource r t →
    Event Worker.specification → Adapter → Prop where
  | quiet (q : Adapter) {r t} (move : Move Worker.resource r t) : Progress q move .quiet q
  | acquire (q : Adapter) (r : Worker.resource.State) (request operation started value reason record)
      (current : q.logical.current = some (request, operation))
      (begun : q.logical.started = some started)
      (found : r started.key = some record)
      (provided : record.provided = some (value, reasonCode reason)) :
      Progress q (Move.stay Worker.resource r) .quiet
        { q with selected := some (started.key, value, reason) }
  | establish (q : Adapter) {r t} (move : Move Worker.resource r t) (request operation started)
      (current : q.logical.current = some (request, operation))
      (empty : q.logical.started = none) (issued : Worker.issued operation started move) :
      Progress q move (.establish request operation started none)
        { q with logical := ⟨some (request, operation), some started, none⟩ }
  | ground (q : Adapter) {r t} (move : Move Worker.resource r t)
      (request operation started evidence reason)
      (current : q.logical.current = some (request, operation))
      (begun : q.logical.started = some started)
      (selected : q.selected = some (started.key, evidence.value, reason))
      (reasonSame : evidence.reason = reasonCode reason)
      (shown : Worker.shown operation started evidence move) :
      Progress q move (.ground request operation started evidence)
        { q with logical := ⟨some (request, operation), some started, some evidence⟩ }

/-- 只把同一Evidenceの応答本文を提供し、提供後の私的状態を空に戻す。 -/
inductive Offer : Adapter → ToolProtocol.Request → Worker.Operation → Worker.Started →
    Worker.Evidence → Worker.Reply → Adapter → Prop where
  | provide (q request operation started evidence result)
      (current : q.logical.current = some (request, operation))
      (begun : q.logical.started = some started) (grounded : q.logical.evidence = some evidence)
      (meaning : Worker.specification.means operation evidence result) :
      Offer q request operation started evidence result ⟨⟨none, none, none⟩, none⟩

/-- 独立Toolの同じ外形を実現する私的状態機械。具体資源との接続は別に示す。 -/
def implementation : Implementation Worker.specification Adapter where
  view := Adapter.logical
  receive := Receive
  progress := Progress
  offer := Offer
  receive_sound := by
    intro q request operation next run r
    cases run with
    | accept empty => exact ⟨empty, rfl, rfl, rfl⟩
  progress_interior := by
    intro r t q move event next run
    cases run <;> simp [Event.Interior]
  progress_sound := by
    intro r t q move event next run
    cases run with
    | quiet => rfl
    | acquire => rfl
    | establish q move request operation started current empty issued =>
      exact ⟨current, empty, current.symm, rfl, rfl, issued, by simp⟩
    | ground q move request operation started evidence reason current begun selected reasonSame shown =>
      exact ⟨current, begun, current.symm, begun.symm, rfl, shown⟩
  offer_sound := by
    intro q request operation started evidence result next run r
    cases run with
    | provide current begun grounded meaning =>
      exact ⟨current, begun, grounded, meaning, rfl, rfl, rfl⟩

/-- providedがない実settleは、登録時点にも論理providedを作らない。 -/
theorem settle_none_projection {policy : Queue.Policy} {rules : Interpretation}
    (s : Runtime.State policy rules) (kind : Nat) (invocation : Runtime.Invocation)
    (current : s.current = some invocation) (clean : CurrentClean s)
    (next : AgentSession.State) (promise : AgentBoundary.PromiseState)
    (final : Option (Nat × AgentBoundary.RunEnd)) (idle : next.phase = .idle)
    (spec : AgentBoundary.PromptSpec (Runtime.attempt s invocation next promise final none)) :
    runtimeView kind (Runtime.settle s invocation next promise final none idle spec) = runtimeView kind s := by
  have empty := clean invocation current
  funext key
  by_cases same : key = invocation.call
  · subst key
    simp [runtimeView, Runtime.settle, Runtime.attempt, Queue.put, empty]
  · simp [runtimeView, Runtime.settle, Runtime.attempt, Queue.put, same]

/-- 同じ具体台帳lookupが更新したadapterを、その時点の論理資源stutterへ写す。 -/
theorem acquire_progress {policy : Queue.Policy} {rules : Interpretation}
    {s : Tools.State policy rules} {q next : Adapter} {kind : Nat}
    {request : ToolProtocol.Request} {operation : Worker.Operation} {started : Worker.Started}
    (current : q.logical.current = some (request, operation))
    (begun : q.logical.started = some started)
    (marked : s.formation.module.runtime.module.executions started.key = true)
    (found : s.formation.module.runtime.module.core.calls started.key = some call)
    (got : acquire s q started.key = some next) :
    implementation.progress q (Move.stay Worker.resource (resourceView kind s)) .quiet next := by
  obtain ⟨receipt, value, reason, known, provided, equal⟩ := acquire_source got
  subst next
  have record : resourceView kind s started.key =
      some ⟨kind, call.batch.filterMap messageView, some (value, reasonCode reason)⟩ := by
    simp [resourceView, runtimeView, marked, found, known, provided]
  exact .acquire q _ request operation started value reason _ current begun record rfl

/-- 具体Workerは一度だけ環境に置き、Toolのadapterとは別に保持する。 -/
structure World (policy : Queue.Policy) (rules : Interpretation) where
  worker : Tools.State policy rules
  consistent : Consistent worker.formation.module.runtime

/-- 同じ実段を識別する環境事象。取得は実台帳の読取りであり資源変更ではない。 -/
inductive WorldEvent where
  | issue (key : Nat) (batch : List Worker.Message)
  | supply (key value : Nat) (reason : AgentBoundary.RunEnd)
  | present (key value : Nat) (reason : AgentBoundary.RunEnd) (position : Nat)
  | lookup (key value : Nat) (reason : AgentBoundary.RunEnd)
  | quiet

/-- 実局所段が作る次World。整合の保持を新たな仮定にしない。 -/
def afterLocal {policy : Queue.Policy} {rules : Interpretation}
    (config : ToolProtocol.Configuration) (p : Formation.Provision) (s : World policy rules)
    (next : Tools.State policy rules) {event} (run : ToolPort.Local config p s.worker event next) :
    World policy rules := ⟨next, local_consistent run s.consistent⟩

/-- 元の局所段が実行印もReceiptも変えない、またはRuntime自体を保つ場合。 -/
def QuietLocal {policy : Queue.Policy} {rules : Interpretation}
    (p : Formation.Provision) (s t : Tools.State policy rules) : Prop :=
  t.formation.module.runtime = s.formation.module.runtime ∨
  ∃ event, Runtime.Step policy rules p.records p.contract s.formation.module.runtime event t.formation.module.runtime ∧
    event.executed = none ∧ t.formation.module.runtime.receipts = s.formation.module.runtime.receipts

/-- 固定Workerの実局所段と内部lookup。Toolの私的Qはこの資源型に複製しない。 -/
inductive WorldStep {policy : Queue.Policy} {rules : Interpretation}
    (config : ToolProtocol.Configuration) (p : Formation.Provision) :
    World policy rules → WorldEvent → World policy rules → Prop where
  | quiet (s : World policy rules) (next) (event)
      (run : ToolPort.Local config p s.worker event next) (quiet : QuietLocal p s.worker next) :
      WorldStep config p s .quiet (afterLocal config p s next run)
  | invoke (s : World policy rules) (next) (used : Resources) (selected : used = s.worker.formation.chosen)
      (checked : Formation.Confirmed s.worker.formation) (key) (call : Queue.Call)
      (found : s.worker.formation.module.runtime.module.core.calls key = some call)
      (fresh : s.worker.formation.module.runtime.module.executions key = false)
      (active : Queue.Active s.worker.formation.module.runtime.module.core key)
      (encode : Queue.Batch → Nat) (supply : CallSupply)
      (running : s.worker.formation.module.runtime.blocked = false)
      (same : next = Tools.ordinary s.worker { s.worker.formation with module :=
        { s.worker.formation.module with runtime := (Runtime.invoke s.worker.formation.module.runtime key call found fresh active encode
          (Formation.issueUse s.worker.formation used key supply) used supply) } })
      (safe : Tools.Safe config s.worker { s.worker.formation with module :=
        { s.worker.formation.module with runtime := (Runtime.invoke s.worker.formation.module.runtime key call found fresh active encode
          (Formation.issueUse s.worker.formation used key supply) used supply) } })
      (run : ToolPort.Local config p s.worker (.ordinary none) next) :
      WorldStep config p s (.issue key (call.batch.filterMap messageView)) (afterLocal config p s next run)
  | settled (s : World policy rules) (next) (invocation : Runtime.Invocation)
      (current : s.worker.formation.module.runtime.current = some invocation)
      (action : AgentSession.Action) (session : AgentSession.State) (promise : AgentBoundary.PromiseState)
      (final : Option (Nat × AgentBoundary.RunEnd)) (provided : Option (Nat × AgentBoundary.RunEnd))
      (terminal : Runtime.Terminal action promise final)
      (step : AgentSession.step s.worker.formation.module.runtime.session action = some session)
      (member : p.records.prompts (Runtime.attempt s.worker.formation.module.runtime invocation session promise final provided))
      (same : next = Tools.ordinary s.worker { s.worker.formation with module := { s.worker.formation.module with
        runtime := Runtime.settle s.worker.formation.module.runtime invocation session promise final provided
          (Runtime.terminal_idle terminal step) (p.contract.prompt _ member) } })
      (run : ToolPort.Local config p s.worker (.ordinary none) next) :
      WorldStep config p s (match provided with
        | some (value, reason) => .supply invocation.call value reason
        | none => .quiet) (afterLocal config p s next run)
  | shown (s : World policy rules) (invocation : Runtime.Invocation) (value : Nat)
      (showing : ToolPort.Showing p s.worker invocation value) :
      WorldStep config p s (.present showing.call value showing.reason s.worker.position)
        (afterLocal config p s (ToolPort.shown s.worker value) (showing.run (config := config)))
  | lookup (s : World policy rules) (key value : Nat) (reason : AgentBoundary.RunEnd)
      (receipt : Runtime.Receipt) (known : s.worker.formation.module.runtime.receipts key = some receipt)
      (provided : receipt.prompt.provided = some (value, reason)) :
      WorldStep config p s (.lookup key value reason) s

/-- 既存Workerのすべての合法局所段は、対応する具体環境段として表せる。 -/
theorem local_complete {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    (s : World policy rules) {next : Tools.State policy rules} {event}
    (run : ToolPort.Local config p s.worker event next) :
    ∃ label, WorldStep config p s label (afterLocal config p s next run) := by
  cases run with
  | provide empty => exact ⟨.quiet, .quiet s _ _ (.provide _ empty) (.inl rfl)⟩
  | handoff origin known => exact ⟨.quiet, .quiet s _ _ (.handoff _ origin known) (.inl rfl)⟩
  | produce origin value known impossible => cases impossible
  | receive origin packet known source => exact ⟨.quiet, .quiet s _ _ (.receive _ origin packet known source) (.inl rfl)⟩
  | call w =>
    exact ⟨.quiet, .quiet s _ _ (.call _ w) (.inr ⟨_, w.run, rfl, rfl⟩)⟩
  | returning origin value known current next valid =>
    exact ⟨.quiet, .quiet s _ _ (.returning _ origin value known current next valid)
      (.inr ⟨_, .progress _ _ current (.toolResult value) next valid
        (by intro promise final impossible; cases impossible) (by intro input impossible; cases impossible), rfl, rfl⟩)⟩
  | ordinary formed safe =>
    cases formed with
    | inspect requested readable => exact ⟨.quiet, .quiet s _ _ (.ordinary (.inspect s.worker.formation requested readable) safe) (.inl rfl)⟩
    | invoke used selected checked key record found fresh active encode supply running =>
      exact ⟨_, .invoke s _ used selected checked key record found fresh active encode supply running rfl safe
        (.ordinary (.invoke s.worker.formation used selected checked key record found fresh active encode supply running) safe)⟩
    | present checked showing =>
      refine ⟨.quiet, .quiet s _ _ (.ordinary (.present checked showing) safe) (.inl ?_)⟩
      cases showing <;> rfl
    | ordinary actual noIssue =>
      rename_i observation target
      by_cases same : target.receipts = s.worker.formation.module.runtime.receipts
      · exact ⟨.quiet, .quiet s _ _ (.ordinary (.ordinary actual noIssue) safe)
          (.inr ⟨_, actual, noIssue, same⟩)⟩
      · cases actual with
        | settle =>
          rename_i invocation action session promise final provided terminal current valid member
          exact ⟨_, .settled s _ invocation current action session promise final provided terminal valid member rfl
            (.ordinary (.ordinary (.settle s.worker.formation.module.runtime invocation current action session promise final provided terminal valid member) rfl) safe)⟩
        | internal | prepare | invoke | progress | returned | handoff | suspend => exact False.elim (same rfl)

/-- 固定事象射影は実lookupをstutterへ、実登録をその時点のsupplyへ写す。 -/
def worldEvent (kind : Nat) : WorldEvent → Option Worker.Action
  | .issue key batch => some (.issue key kind batch)
  | .supply key value reason => some (.supply key value (reasonCode reason))
  | .present key value reason position => some (.present key value (reasonCode reason) position)
  | .lookup _ _ _ | .quiet => none

/-- 実Workerと通常段を資源として持つ具体環境。 -/
def environment (policy : Queue.Policy) (rules : Interpretation)
    (config : ToolProtocol.Configuration) (p : Formation.Provision) : Resource :=
  ⟨World policy rules, WorldEvent, WorldStep config p⟩

/-- 固定kind・同じ実前後状態の射影。操作以外の合法通常段は射影上stutter。 -/
def projection (policy : Queue.Policy) (rules : Interpretation)
    (config : ToolProtocol.Configuration) (p : Formation.Provision) (kind : Nat) :
    Projection (environment policy rules config p) Worker.resource where
  state s := resourceView kind s.worker
  event := worldEvent kind
  maps := by
    intro s t label step
    cases step with
    | quiet next event run quiet =>
      change resourceView kind next = resourceView kind s.worker
      rcases quiet with same | ⟨observation, actual, noIssue, receipts⟩
      · simp [resourceView, same]
      · exact ordinary_projection actual noIssue receipts s.consistent.2.2 kind
    | invoke next used selected checked key call found fresh active encode supply running same safe run =>
      change Worker.Step (resourceView kind s.worker) (.issue key kind (call.batch.filterMap messageView)) (resourceView kind next)
      subst next
      exact invoke_projection s.worker.formation.module.runtime kind key call found fresh active encode
        (Formation.issueUse s.worker.formation used key supply) used supply s.consistent.1
    | settled next invocation current action session promise final provided terminal valid member same run =>
      subst next
      cases provided with
      | none =>
        change runtimeView kind (Runtime.settle s.worker.formation.module.runtime invocation session promise final none
          (Runtime.terminal_idle terminal valid) (p.contract.prompt _ member)) = runtimeView kind s.worker.formation.module.runtime
        exact settle_none_projection _ kind invocation current s.consistent.2.1 session promise final _ _
      | some pair =>
        rcases pair with ⟨value, reason⟩
        change Worker.Step (runtimeView kind s.worker.formation.module.runtime) (.supply invocation.call value (reasonCode reason))
          (runtimeView kind (Runtime.settle s.worker.formation.module.runtime invocation session promise final (some (value, reason))
            (Runtime.terminal_idle terminal valid) (p.contract.prompt _ member)))
        obtain ⟨call, found, active⟩ := s.worker.formation.module.runtime.active invocation current
        exact settle_supply _ kind invocation current call found (s.consistent.2.1 invocation current)
          session promise final value reason _ _
    | shown invocation value showing =>
      change Worker.Step (resourceView kind s.worker) (.present showing.call value (reasonCode showing.reason) s.worker.position)
        (resourceView kind (ToolPort.shown s.worker value))
      have marked := s.consistent.1 showing.call showing.receipt showing.known
      obtain ⟨call, found⟩ := s.consistent.2.2 showing.call marked
      have known : resourceView kind s.worker showing.call =
          some ⟨kind, call.batch.filterMap messageView, some (value, reasonCode showing.reason)⟩ := by
        simp [resourceView, runtimeView, marked, found, showing.known, showing.provided]
      have unchanged : resourceView kind (ToolPort.shown s.worker value) = resourceView kind s.worker := rfl
      rw [unchanged]
      exact .present _ _ _ _ _ _ known rfl
    | lookup => rfl

/-- 単一Worker instanceを共通境界へ固定する。caller側のpolicy等は独立に量化する。 -/
def setting {policy : Queue.Policy} {rules : Interpretation}
    (workerConfig : ToolProtocol.Configuration) (workerProvision : Formation.Provision)
    (kind : Nat) (callerConfig : ToolProtocol.Configuration)
    (interpret : ToolProtocol.Request → Option Worker.Operation) :
    ToolConnection.Setting Unit (fun _ => Worker.specification)
      (environment policy rules workerConfig workerProvision) where
  config := callerConfig
  resolve := fun _ => some ()
  covered := by intro id member; exact ⟨(), rfl⟩
  interpret := fun _ => interpret
  Private := fun _ => Adapter
  tool := fun _ => implementation
  projection := fun _ => projection policy rules workerConfig workerProvision kind

/-- lookup事象が本当に実台帳を読み、同じ環境状態への実Moveを持つ。 -/
def lookupMove {policy : Queue.Policy} {rules : Interpretation}
    (config : ToolProtocol.Configuration) (p : Formation.Provision) (s : World policy rules)
    (key value : Nat) (reason : AgentBoundary.RunEnd) (receipt : Runtime.Receipt)
    (known : s.worker.formation.module.runtime.receipts key = some receipt)
    (provided : receipt.prompt.provided = some (value, reason)) :
    Move (environment policy rules config p) s s :=
  ⟨some (.lookup key value reason), .lookup s key value reason receipt known provided⟩

/-- 実lookupからの同じMoveと同じQ更新で共通progressを構成する。逆向きは主張しない。 -/
theorem lookup_common {workerPolicy callerPolicy : Queue.Policy} {workerRules callerRules : Interpretation}
    {workerConfig callerConfig : ToolProtocol.Configuration} {workerProvision callerProvision : Formation.Provision}
    {kind : Nat} {interpret : ToolProtocol.Request → Option Worker.Operation}
    {s : ToolConnection.State (setting (policy := workerPolicy) (rules := workerRules)
      workerConfig workerProvision kind callerConfig interpret) callerPolicy callerRules}
    {qnext : Adapter} {request : ToolProtocol.Request} {operation : Worker.Operation} {started : Worker.Started}
    (current : (s.tools ()).logical.current = some (request, operation))
    (begun : (s.tools ()).logical.started = some started)
    (got : acquire s.resource.worker (s.tools ()) started.key = some qnext) :
    ∃ (value : Nat) (reason : AgentBoundary.RunEnd) (receipt : Runtime.Receipt)
      (known : s.resource.worker.formation.module.runtime.receipts started.key = some receipt)
      (provided : receipt.prompt.provided = some (value, reason)),
      qnext.selected = some (started.key, value, reason) ∧
      let move := lookupMove workerConfig workerProvision s.resource started.key value reason receipt known provided
      move.event = some (.lookup started.key value reason) ∧
      ToolConnection.Step (setting workerConfig workerProvision kind callerConfig interpret) callerProvision s (.progress ())
        { s with resource := s.resource, tools := ToolConnection.replace s.tools () qnext } := by
  obtain ⟨receipt, value, reason, known, provided, equal⟩ := acquire_source got
  have selected : qnext.selected = some (started.key, value, reason) := by rw [equal]
  have marked := s.resource.consistent.1 started.key receipt known
  obtain ⟨call, found⟩ := s.resource.consistent.2.2 started.key marked
  let move := lookupMove workerConfig workerProvision s.resource started.key value reason receipt known provided
  have progress : implementation.progress (s.tools ())
      ((projection workerPolicy workerRules workerConfig workerProvision kind).move move) .quiet qnext := by
    have projected : (projection workerPolicy workerRules workerConfig workerProvision kind).move move =
        Move.stay Worker.resource (resourceView kind s.resource.worker) := rfl
    rw [projected]
    exact acquire_progress current begun marked found got
  refine ⟨value, reason, receipt, known, provided, selected, rfl, ?_⟩
  exact ToolConnection.progress_available move progress

/-- 実環境段の同じ事象・同じ前後状態を共通境界へ渡す。 -/
def worldMove {policy : Queue.Policy} {rules : Interpretation}
    (config : ToolProtocol.Configuration) (p : Formation.Provision)
    {s t : World policy rules} {event : WorldEvent} (run : WorldStep config p s event t) :
    Move (environment policy rules config p) s t := ⟨some event, run⟩

/-- 依頼を含む同じ実issueで、同じToolの操作成立を共通progressへ渡す。 -/
theorem issue_common {workerPolicy callerPolicy : Queue.Policy} {workerRules callerRules : Interpretation}
    {workerConfig callerConfig : ToolProtocol.Configuration} {workerProvision callerProvision : Formation.Provision}
    {kind : Nat} {interpret : ToolProtocol.Request → Option Worker.Operation}
    {s : ToolConnection.State (setting (policy := workerPolicy) (rules := workerRules)
      workerConfig workerProvision kind callerConfig interpret) callerPolicy callerRules}
    {target : World workerPolicy workerRules} {request : ToolProtocol.Request}
    {operation : Worker.Operation} {started : Worker.Started}
    (run : WorldStep workerConfig workerProvision s.resource (.issue started.key started.batch) target)
    (current : (s.tools ()).logical.current = some (request, operation))
    (empty : (s.tools ()).logical.started = none) (sameKind : operation.kind = kind)
    (member : operation.message ∈ started.batch) :
    ToolConnection.Step (setting workerConfig workerProvision kind callerConfig interpret) callerProvision s (.progress ())
      { s with resource := target, tools := (ToolConnection.replace s.tools ()
          { (s.tools ()) with logical := ⟨some (request, operation), some started, none⟩ }) } := by
  let move := worldMove workerConfig workerProvision run
  have issued : Worker.issued operation started
      ((projection workerPolicy workerRules workerConfig workerProvision kind).move move) := by
    exact ⟨by simp [Projection.move, projection, move, worldMove, worldEvent, sameKind]; rfl, member⟩
  exact ToolConnection.progress_available move (.establish _ _ request operation started current empty issued)

/-- 登録時の実supplyは、Tool私的状態を変えない共通資源段として渡せる。 -/
theorem supply_common {workerPolicy callerPolicy : Queue.Policy} {workerRules callerRules : Interpretation}
    {workerConfig callerConfig : ToolProtocol.Configuration} {workerProvision callerProvision : Formation.Provision}
    {kind : Nat} {interpret : ToolProtocol.Request → Option Worker.Operation}
    {s : ToolConnection.State (setting (policy := workerPolicy) (rules := workerRules)
      workerConfig workerProvision kind callerConfig interpret) callerPolicy callerRules}
    {target : World workerPolicy workerRules} {key value : Nat} {reason : AgentBoundary.RunEnd}
    (run : WorldStep workerConfig workerProvision s.resource (.supply key value reason) target) :
    ToolConnection.Step (setting workerConfig workerProvision kind callerConfig interpret) callerProvision s .resource
      { s with resource := target } :=
  (ToolConnection.resource_available (worldMove workerConfig workerProvision run)).1

/-- 同じ記録による実提示と同じ環境Moveで、Toolの根拠を共通progressへ渡す。 -/
theorem show_common {workerPolicy callerPolicy : Queue.Policy} {workerRules callerRules : Interpretation}
    {workerConfig callerConfig : ToolProtocol.Configuration} {workerProvision callerProvision : Formation.Provision}
    {kind : Nat} {interpret : ToolProtocol.Request → Option Worker.Operation}
    {s : ToolConnection.State (setting (policy := workerPolicy) (rules := workerRules)
      workerConfig workerProvision kind callerConfig interpret) callerPolicy callerRules}
    {request : ToolProtocol.Request} {operation : Worker.Operation} {started : Worker.Started}
    {invocation : Runtime.Invocation} {value : Nat}
    (showing : ToolPort.Showing workerProvision s.resource.worker invocation value)
    (sameKey : showing.call = started.key) (sameKind : operation.kind = kind)
    (current : (s.tools ()).logical.current = some (request, operation))
    (begun : (s.tools ()).logical.started = some started)
    (selected : (s.tools ()).selected = some (started.key, value, showing.reason))
    (call : Queue.Call) (found : s.resource.worker.formation.module.runtime.module.core.calls started.key = some call)
    (sameBatch : call.batch.filterMap messageView = started.batch) :
    let evidence : Worker.Evidence := ⟨started.key, value, reasonCode showing.reason, s.resource.worker.position⟩
    let target := afterLocal workerConfig workerProvision s.resource (ToolPort.shown s.resource.worker value)
      (showing.run (config := workerConfig))
    ToolConnection.Step (setting workerConfig workerProvision kind callerConfig interpret) callerProvision s (.progress ())
      { s with resource := target, tools := (ToolConnection.replace s.tools ()
          { (s.tools ()) with logical := ⟨some (request, operation), some started, some evidence⟩ }) } := by
  let evidence : Worker.Evidence := ⟨started.key, value, reasonCode showing.reason, s.resource.worker.position⟩
  let target := afterLocal workerConfig workerProvision s.resource (ToolPort.shown s.resource.worker value)
    (showing.run (config := workerConfig))
  let run := WorldStep.shown (config := workerConfig) s.resource invocation value showing
  let move := worldMove workerConfig workerProvision run
  have marked : s.resource.worker.formation.module.runtime.module.executions started.key = true := by
    rw [← sameKey]
    exact s.resource.consistent.1 showing.call showing.receipt showing.known
  have receipt : s.resource.worker.formation.module.runtime.receipts started.key = some showing.receipt := by
    simpa [sameKey] using showing.known
  have known : resourceView kind s.resource.worker started.key =
      some ⟨kind, started.batch, some (value, reasonCode showing.reason)⟩ := by
    simp [resourceView, runtimeView, marked, found, receipt, showing.provided, sameBatch]
  have shown : Worker.shown operation started evidence
      ((projection workerPolicy workerRules workerConfig workerProvision kind).move move) := by
    refine ⟨rfl, ?_, ⟨⟨kind, started.batch, some (value, reasonCode showing.reason)⟩, known, ?_, rfl, rfl⟩⟩
    · simp [Projection.move, projection, move, worldMove, worldEvent, evidence, sameKey]; rfl
    · exact sameKind.symm
  exact ToolConnection.progress_available move
    (.ground _ _ request operation started evidence showing.reason current begun selected rfl shown)

/-- 同じ具体環境の有限実経路。個別結果の必達や一意なログは意味しない。 -/
inductive WorldPath {policy : Queue.Policy} {rules : Interpretation}
    (config : ToolProtocol.Configuration) (p : Formation.Provision) :
    World policy rules → World policy rules → Prop where
  | nil (s) : WorldPath config p s s
  | snoc {s u t event} : WorldPath config p s u → WorldStep config p u event t → WorldPath config p s t

/-- 環境のどの許可段も、取得元の既登録Receiptを置き換えない。 -/
theorem world_receipt_retained {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} {event : WorldEvent}
    (run : WorldStep config p s event t)
    (known : s.worker.formation.module.runtime.receipts key = some receipt) :
    t.worker.formation.module.runtime.receipts key = some receipt := by
  cases run with
  | quiet next event run quiet => exact local_receipt_retained run s.consistent known
  | invoke next used selected checked key call found fresh active encode supply running same safe run =>
    exact local_receipt_retained run s.consistent known
  | settled next invocation current action session promise final provided terminal valid member same run =>
    exact local_receipt_retained run s.consistent known
  | shown invocation value showing => exact local_receipt_retained (showing.run (config := config)) s.consistent known
  | lookup => exact known

/-- 他の許可された実進行の有限列を挟んでも、同じReceiptを保持する。 -/
theorem world_path_receipt_retained {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} (path : WorldPath config p s t)
    (known : s.worker.formation.module.runtime.receipts key = some receipt) :
    t.worker.formation.module.runtime.receipts key = some receipt := by
  induction path with
  | nil => exact known
  | snoc path step ih => exact world_receipt_retained step ih

/-- 実lookup後の実経路から同じReceiptを保ち、既存条件下で実reply段を構成する。 -/
theorem acquired_path_reply {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} {q next : Adapter} {key : Nat}
    (got : acquire s.worker q key = some next) (path : WorldPath config p s t)
    (confirmed : Formation.Confirmed t.worker.formation) :
    ∃ receipt value reason,
      s.worker.formation.module.runtime.receipts key = some receipt ∧
      t.worker.formation.module.runtime.receipts key = some receipt ∧
      receipt.prompt.provided = some (value, reason) ∧
      next.selected = some (key, value, reason) ∧
      ToolPort.Local config p t.worker (.ordinary (some (.agent value))) (ToolPort.shown t.worker value) := by
  obtain ⟨receipt, value, reason, known, provided, equal⟩ := acquire_source got
  have retained := world_path_receipt_retained path known
  subst next
  exact ⟨receipt, value, reason, known, retained, provided, rfl,
    (ToolPort.Showing.run (config := config) ⟨key, receipt, retained, rfl, reason, provided, confirmed⟩)⟩

/-- 論理資源のすべての実段は、既存callのkindとBatchを保持する。 -/
theorem logical_record_retained {s t : Worker.resource.State} {action : Worker.Action}
    (step : Worker.Step s action t) (known : s key = some record) :
    ∃ next, t key = some next ∧ next.kind = record.kind ∧ next.batch = record.batch := by
  cases step with
  | issue issued kind batch fresh =>
    by_cases same : key = issued
    · subst key; rw [known] at fresh; cases fresh
    · exact ⟨record, by simp [Worker.put, same, known], rfl, rfl⟩
  | supply issued prior value reason found empty =>
    by_cases same : key = issued
    · subst key
      have eq : prior = record := Option.some.inj (found.symm.trans known)
      subst prior
      exact ⟨{ record with provided := some (value, reason) }, by simp [Worker.put], rfl, rfl⟩
    · exact ⟨record, by simp [Worker.put, same, known], rfl, rfl⟩
  | present => exact ⟨record, known, rfl, rfl⟩

/-- 固定射影を通し、実環境一段で既存callのkindとBatchが保持される。 -/
theorem world_record_retained {policy : OperatorAgent.Harness.Queue.Policy} {rules : Interpretation}
    {config : External.Runtime.ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} {event : WorldEvent}
    (step : WorldStep config p s event t) (kind : Nat)
    (known : resourceView kind s.worker key = some record) :
    ∃ next, resourceView kind t.worker key = some next ∧ next.kind = record.kind ∧ next.batch = record.batch := by
  let move := (projection policy rules config p kind).move (worldMove config p step)
  cases eventEq : move.event with
  | none =>
    have same : resourceView kind t.worker = resourceView kind s.worker := by
      have actual := move.actual
      rw [eventEq] at actual
      exact actual
    exact ⟨record, by rw [same]; exact known, rfl, rfl⟩
  | some label =>
    have actual := move.actual
    rw [eventEq] at actual
    exact logical_record_retained actual known

/-- 同じ実環境の任意有限経路で既存callのkindとBatchが保持される。 -/
theorem world_path_record_retained {policy : OperatorAgent.Harness.Queue.Policy} {rules : Interpretation}
    {config : External.Runtime.ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} (path : WorldPath config p s t) (kind : Nat)
    (known : resourceView kind s.worker key = some record) :
    ∃ next, resourceView kind t.worker key = some next ∧ next.kind = record.kind ∧ next.batch = record.batch := by
  induction path with
  | nil => exact ⟨record, known, rfl, rfl⟩
  | snoc path step ih =>
    obtain ⟨prior, present, k, batch⟩ := ih
    obtain ⟨next, found, k', batch'⟩ := world_record_retained step kind present
    exact ⟨next, found, k'.trans k, batch'.trans batch⟩

/-- 同じ実issueが、そのkeyに指定したkindとBatchを新設する。 -/
theorem logical_issue_record {s t : Worker.resource.State} {key kind : Nat} {batch : List Worker.Message}
    (actual : Worker.Step s (.issue key kind batch) t) : t key = some ⟨kind, batch, none⟩ := by
  cases actual with
  | issue => simp [Worker.put]

/-- 具体issueの直後に同じkeyと実Batchが論理射影にある。 -/
theorem issue_record {policy : OperatorAgent.Harness.Queue.Policy} {rules : Interpretation}
    {config : External.Runtime.ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} {key : Nat} {batch : List Worker.Message}
    (step : WorldStep config p s (.issue key batch) t) (kind : Nat) :
    resourceView kind t.worker key = some ⟨kind, batch, none⟩ := by
  have actual := (projection policy rules config p kind).maps step
  change Worker.Step (resourceView kind s.worker) (.issue key kind batch) (resourceView kind t.worker) at actual
  exact logical_issue_record actual

/-- 実issue後の任意合法経路から、同じcallと実Batchの保持を導く。 -/
theorem issue_path_batch {policy : OperatorAgent.Harness.Queue.Policy} {rules : Interpretation}
    {config : External.Runtime.ToolProtocol.Configuration} {p : Formation.Provision}
    {s u t : World policy rules} {key : Nat} {batch : List Worker.Message}
    (issue : WorldStep config p s (.issue key batch) u) (path : WorldPath config p u t) (kind : Nat) :
    ∃ call, t.worker.formation.module.runtime.module.core.calls key = some call ∧
      call.batch.filterMap messageView = batch := by
  obtain ⟨record, known, sameKind, sameBatch⟩ := world_path_record_retained path kind (issue_record issue kind)
  cases marked : t.worker.formation.module.runtime.module.executions key with
  | false => simp [resourceView, runtimeView, marked] at known
  | true =>
    obtain ⟨call, found⟩ := t.consistent.2.2 key marked
    have eq : (⟨kind, call.batch.filterMap messageView,
        (t.worker.formation.module.runtime.receipts key).bind fun receipt =>
          receipt.prompt.provided.map fun (value, reason) => (value, reasonCode reason)⟩ : Worker.Record) = record := by
      apply Option.some.inj
      simpa [resourceView, runtimeView, marked, found] using known
    exact ⟨call, found, (congrArg Worker.Record.batch eq).trans sameBatch⟩

/-- 実局所段で得たReceiptは以前から存在するか同じkeyへの実登録に由来する。 -/
theorem local_receipt_origin {policy : OperatorAgent.Harness.Queue.Policy} {rules : Interpretation}
    {config : External.Runtime.ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : Tools.State policy rules} {event} (step : ToolPort.Local config p s event t)
    (known : t.formation.module.runtime.receipts key = some receipt) :
    s.formation.module.runtime.receipts key = some receipt ∨ receipt.invocation.call = key := by
  rcases ToolPort.runtime_projection step with ⟨_, run⟩ | same
  · rcases ToolPort.registration_step run known with old | ⟨sameCall, registered⟩
    · exact Or.inl old
    · exact Or.inr sameCall
  · exact Or.inl (by simpa [same] using known)

/-- 具体環境のどの実段でもReceiptは以前から存在するか同じkeyに登録される。 -/
theorem world_receipt_origin {policy : OperatorAgent.Harness.Queue.Policy} {rules : Interpretation}
    {config : External.Runtime.ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} {event} (step : WorldStep config p s event t)
    (known : t.worker.formation.module.runtime.receipts key = some receipt) :
    s.worker.formation.module.runtime.receipts key = some receipt ∨ receipt.invocation.call = key := by
  cases step with
  | quiet next event run quiet => exact local_receipt_origin run known
  | invoke next used selected checked key call found fresh active encode supply running same safe run => exact local_receipt_origin run known
  | settled next invocation current action session promise final provided terminal valid member same run => exact local_receipt_origin run known
  | shown invocation value showing => exact local_receipt_origin (showing.run (config := config)) known
  | lookup => exact Or.inl known

/-- 開始時にそのkeyのReceiptがなければ、後に得たReceiptは同じkeyの実callを指す。 -/
theorem world_path_receipt_origin {policy : OperatorAgent.Harness.Queue.Policy} {rules : Interpretation}
    {config : External.Runtime.ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} (path : WorldPath config p s t)
    (empty : s.worker.formation.module.runtime.receipts key = none)
    (known : t.worker.formation.module.runtime.receipts key = some receipt) : receipt.invocation.call = key := by
  induction path with
  | nil => rw [empty] at known; cases known
  | snoc path step ih =>
    rcases world_receipt_origin step known with old | origin
    · exact ih old
    · exact origin

/-- 実issue直後の選択keyには既存Receiptがない。 -/
theorem issue_receipt_empty {policy : OperatorAgent.Harness.Queue.Policy} {rules : Interpretation}
    {config : External.Runtime.ToolProtocol.Configuration} {p : Formation.Provision}
    {s t : World policy rules} {key : Nat} {batch : List Worker.Message}
    (step : WorldStep config p s (.issue key batch) t) :
    t.worker.formation.module.runtime.receipts key = none := by
  generalize eq : WorldEvent.issue key batch = label at step
  cases step with
  | quiet => cases eq
  | invoke next used selected checked actualKey call found fresh active encode supply running same safe run =>
    cases eq
    have empty := fresh_receipt s.consistent.1 fresh
    subst next
    simpa [afterLocal, Tools.ordinary, Runtime.invoke] using empty
  | settled next invocation current action session promise final provided terminal valid member same run =>
    cases provided <;> cases eq
  | shown => cases eq
  | lookup => cases eq


/-- 同じ実issue後に登録されたReceiptは、その実callのkeyを指す。 -/
theorem issue_path_receipt {policy : Queue.Policy} {rules : Interpretation}
    {config : ToolProtocol.Configuration} {p : Formation.Provision}
    {s u t : World policy rules} {key : Nat} {batch : List Worker.Message}
    (issue : WorldStep config p s (.issue key batch) u) (path : WorldPath config p u t)
    (known : t.worker.formation.module.runtime.receipts key = some receipt) : receipt.invocation.call = key :=
  world_path_receipt_origin path (issue_receipt_empty issue) known

namespace Example
open OperatorAgent.AgentModule.PeerTools.Example
open OperatorAgent.AgentModule.Connection

/-- Workerとして既存二会話例の右側を使う。 -/
def side : Side := .right

/-- 例のRuntime開始点の局所整合。 -/
theorem first_valid : Consistent (first side).formation.module.runtime := by
  simpa [first, Tools.initial, Formation.prepare] using
    initial_consistent policy rules .succeeded (provision side).resources.selection []

/-- 実受付とsend選択後の整合したWorker。 -/
def preparedWorld : World policy rules := ⟨prepared side 7, by
  have checked := local_consistent (checked_step side) first_valid
  have queued := local_consistent (ToolPort.accept_step (config := config side) (p := provision side) _ _ (acceptable side 7)) checked
  exact local_consistent (prepare_step side 7) queued⟩

/-- 同じ実invokeの直後。 -/
def invokedWorld : World policy rules :=
  afterLocal (config side) (provision side) preparedWorld (invoked side 7) (invoke_step side 7).1

/-- 発行した入力の保存後。 -/
def savedWorld : World policy rules :=
  afterLocal (config side) (provision side) invokedWorld (saved side 7) (save_step side 7)

/-- 同じ入力のstart後。 -/
def runningWorld : World policy rules :=
  afterLocal (config side) (provision side) savedWorld (running side 7) (start_step side 7)

/-- 同じ実Invocationのprovided登録後。 -/
def completedWorld : World policy rules :=
  afterLocal (config side) (provision side) runningWorld completedWorker worker_finish

/-- 同じkeyと実Batchによる具体環境issue。 -/
theorem issue_step : WorldStep (config side) (provision side) preparedWorld (.issue 0 [⟨0,7⟩]) invokedWorld := by
  have safe : Tools.Safe (config side) (prepared side 7) (invoked side 7).formation := by
    cases (invoke_step side 7).1 with
    | ordinary formed safe => exact safe
  exact .invoke preparedWorld _ (provision side).resources rfl ⟨[], rfl⟩ 0 (record 7) rfl rfl
    ⟨_, rfl, rfl⟩ RuntimeExample.encode (supply side) rfl rfl safe (invoke_step side 7).1

/-- 実finishと同時のprovided登録をsupplyへ写す。 -/
theorem finish_step : WorldStep (config side) (provision side) runningWorld (.supply 0 11 .stop) completedWorld := by
  have valid : AgentSession.step (running side 7).formation.module.runtime.session (.finish 11) = some workerEnd := by
    rw [running_session]; rfl
  exact .settled runningWorld _ (invocation side 7) rfl (.finish 11) workerEnd .resolved
    (some (11,.stop)) (some (11,.stop)) (.finish 11) valid worker_member rfl worker_finish


open OperatorAgent.Tool.UseCases
open OperatorAgent.Tool

/-- 既存例でAgentが実際に発した要求。 -/
def request : ToolProtocol.Request := calling.origin.request
/-- その実引数と私的受付参照を表すWorker操作。 -/
def operation : Worker.Operation := ⟨3, 7, 0⟩
/-- 今回の実keyと依頼を含むBatch。 -/
def started : Worker.Started := ⟨0, [⟨0, 7⟩]⟩
/-- 要求の実Tool番号と本文を固定の方法で解釈する。 -/
def interpret (request : ToolProtocol.Request) : Option Worker.Operation :=
  match request.call.arguments with
  | [body] => some ⟨request.call.tool, body, 0⟩
  | _ => none

/-- 例の実要求を操作へ解釈できる。 -/
theorem interpret_actual : interpret request = some operation := rfl
/-- 要求受領後、まだ発行していない私的状態。 -/
def q0 : Adapter := ⟨⟨some (request, operation), none, none⟩, none⟩
/-- 同じ実呼出しの成立後。 -/
def q1 : Adapter := ⟨⟨some (request, operation), some started, none⟩, none⟩
/-- 同じkeyを実lookupした後。 -/
def q2 : Adapter := ⟨⟨some (request, operation), some started, none⟩, some (0, 11, .stop)⟩

/-- Workerとcallerを事前に固定した共通接続。 -/
def cfg := setting (policy := policy) (rules := rules) (config side) (provision side) 3 (config .left) interpret

/-- 単一instanceの更新はそのinstanceだけを置換する。 -/
@[simp] theorem replace_unit (old : _root_.Unit → Adapter) (next : Adapter) :
    ToolConnection.replace old () next = fun _ => next := by
  funext x
  cases x
  exact ToolConnection.replace_same old () next

/-- 実call後で、要求をまだ引き渡していないcaller。 -/
def callerRequested := Tools.called configured calling
/-- 同じ要求を引き渡したcaller。 -/
def callerHanded := Tools.advance callerRequested calling.origin .handed
/-- 未処理の私的Tool状態。 -/
def qEmpty : Adapter := ⟨⟨none, none, none⟩, none⟩
/-- 同じcallerの実handoff直前の接続状態。 -/
def jointStart : ToolConnection.State cfg policy rules := ⟨callerRequested, fun _ => qEmpty, preparedWorld⟩
/-- Worker発行前の同じ接続状態。 -/
def joint0 : ToolConnection.State cfg policy rules := ⟨callerHanded, fun _ => q0, preparedWorld⟩
/-- 実issueを共通progressへ渡した後。 -/
def joint1 : ToolConnection.State cfg policy rules := ⟨callerHanded, fun _ => q1, invokedWorld⟩
/-- Workerが入力を保存した後。 -/
def jointSaved : ToolConnection.State cfg policy rules := ⟨callerHanded, fun _ => q1, savedWorld⟩
/-- Workerが入力を開始した後。 -/
def jointRunning : ToolConnection.State cfg policy rules := ⟨callerHanded, fun _ => q1, runningWorld⟩
/-- Workerがprovidedを登録した後。 -/
def jointCompleted : ToolConnection.State cfg policy rules := ⟨callerHanded, fun _ => q1, completedWorld⟩
/-- 同じ記録を私的取得した後。 -/
def jointAcquired : ToolConnection.State cfg policy rules := ⟨callerHanded, fun _ => q2, completedWorld⟩

/-- Toolが同じ要求と解釈を受領できる。 -/
theorem received : implementation.receive ⟨⟨none, none, none⟩, none⟩ request operation q0 := .accept _ _ _ rfl

/-- 実handoffと同じ要求の受領を一つの共通段にする。 -/
theorem handoffCommon : ToolConnection.Step cfg (provision .left) jointStart (.receive () request) joint0 := by
  have step := ToolConnection.receive_available (p := provision .left) (s := jointStart) (i := ()) (origin := calling.origin)
    (operation := operation) (nextModule := callerHanded) (nextPrivate := q0)
    (by rfl) (by rfl) (show ToolPort.Handoff _ _ callerRequested calling.origin callerHanded from ⟨.handoff _ _ rfl, rfl⟩) received
  simpa [jointStart, joint0, cfg, setting, request, replace_unit] using step

/-- 実issueと同じ操作成立を共通規則へ渡す。 -/
theorem issuedCommon : ToolConnection.Step cfg (provision .left) joint0 (.progress ()) joint1 := by
  simpa [joint0, joint1, cfg, setting, q0, q1, started, operation, replace_unit] using
    (issue_common (s := joint0) (target := invokedWorld) (request := request)
      (operation := operation) (started := started) issue_step rfl rfl rfl (by decide))

/-- Workerの入力保存は同じ共通資源の実進行である。 -/
theorem savedCommon : ToolConnection.Step cfg (provision .left) joint1 .resource jointSaved := by
  obtain ⟨label, actual⟩ := local_complete invokedWorld (save_step side 7)
  simpa [joint1, jointSaved, cfg, savedWorld] using
    (ToolConnection.resource_available (s := joint1) (worldMove (config side) (provision side) actual)).1

/-- Workerの入力開始も同じ共通資源の実進行である。 -/
theorem runningCommon : ToolConnection.Step cfg (provision .left) jointSaved .resource jointRunning := by
  obtain ⟨label, actual⟩ := local_complete savedWorld (start_step side 7)
  simpa [jointSaved, jointRunning, cfg, runningWorld] using
    (ToolConnection.resource_available (s := jointSaved) (worldMove (config side) (provision side) actual)).1

/-- 実provided登録を登録時に同じ共通資源へ渡す。 -/
theorem supplyCommon : ToolConnection.Step cfg (provision .left) jointRunning .resource jointCompleted := by
  simpa [jointRunning, jointCompleted, cfg] using (supply_common (s := jointRunning) finish_step)

/-- 選択keyの実台帳を読み、同じ応答を私的状態へ取得する。 -/
theorem got : acquire completedWorld.worker q1 0 = some q2 := rfl

/-- その実lookupと同じQ更新を共通progressへ渡す。 -/
theorem acquiredCommon : ToolConnection.Step cfg (provision .left) jointCompleted (.progress ()) jointAcquired := by
  obtain ⟨value, reason, receipt, known, provided, selected, event, result⟩ :=
    lookup_common (s := jointCompleted) (request := request) (operation := operation) (started := started) rfl rfl got
  simpa [jointCompleted, jointAcquired, cfg, setting, q2, replace_unit] using result

/-- 選択keyに実登録されたReceipt。 -/
theorem actualReceipt : completedWorld.worker.formation.module.runtime.receipts 0 = some workerReceipt := rfl

/-- 実lookup対象の同じReceiptを使う既存提示段。 -/
def showing : ToolPort.Showing (provision side) completedWorld.worker (invocation side 7) 11 :=
  ⟨0, workerReceipt, actualReceipt, rfl, .stop, rfl, ⟨[], rfl⟩⟩

/-- 同じ実提示のkey・値・理由・位置。 -/
def evidence : Worker.Evidence := ⟨0, 11, reasonCode .stop, completedWorld.worker.position⟩
/-- 同じ実提示を行った後のWorker。 -/
def shownWorld := afterLocal (config side) (provision side) completedWorld
  (ToolPort.shown completedWorld.worker 11) (showing.run (config := config side))
/-- 同じ実提示を根拠として記録したTool状態。 -/
def q3 : Adapter := ⟨⟨some (request, operation), some started, some evidence⟩, some (0, 11, .stop)⟩
/-- 同じ実提示と根拠取得を進めた共通状態。 -/
def jointShown : ToolConnection.State cfg policy rules := ⟨callerHanded, fun _ => q3, shownWorld⟩

/-- 同じ実提示と同じ根拠取得を共通progressへ渡す。 -/
theorem shownCommon : ToolConnection.Step cfg (provision .left) jointAcquired (.progress ()) jointShown := by
  simpa [jointAcquired, jointShown, shownWorld, evidence, cfg, setting, q2, q3, started, operation, showing, replace_unit] using
    (show_common (s := jointAcquired) (request := request) (operation := operation) (started := started)
      showing rfl rfl rfl rfl rfl { record 7 with issued := true } rfl rfl)


/-- 提示に先立つ実台帳lookup事象。 -/
theorem getterActual : WorldStep (config side) (provision side) completedWorld (.lookup 0 11 .stop) completedWorld :=
  .lookup _ 0 11 .stop workerReceipt actualReceipt rfl

/-- 取得した同じReceiptからの実提示事象。 -/
theorem presentationActual : WorldStep (config side) (provision side) completedWorld
    (.present 0 11 .stop completedWorld.worker.position) shownWorld :=
  .shown _ (invocation side 7) 11 showing

/-- 実取得のReceiptが提示で実使用されるReceiptと同じである。 -/
theorem sameReceipt : ∃ receipt value reason,
    completedWorld.worker.formation.module.runtime.receipts 0 = some receipt ∧
    receipt.prompt.provided = some (value, reason) ∧
    receipt = showing.receipt ∧ value = 11 ∧ reason = .stop := by
  obtain ⟨receipt, value, reason, found, provided, equal⟩ := acquire_source got
  have eq : receipt = workerReceipt := Option.some.inj (found.symm.trans actualReceipt)
  subst receipt
  simp only [showing]
  have pair := Option.some.inj (provided.symm.trans rfl)
  cases pair
  exact ⟨workerReceipt, 11, .stop, actualReceipt, rfl, rfl, rfl, rfl⟩

/-- 同じ根拠の応答本文をToolが提供できる。 -/
theorem offer : implementation.offer q3 request operation started evidence ⟨11⟩ ⟨⟨none, none, none⟩, none⟩ :=
  .provide _ _ _ _ _ _ rfl rfl rfl rfl

/-- 同じcallerの元slotへ結果を提供した接続状態。 -/
def jointProvided : ToolConnection.State cfg policy rules :=
  ⟨Tools.advance callerHanded calling.origin (.produced 11), fun _ => qEmpty, shownWorld⟩

/-- 同じinstanceのofferを元slotへの共通提供へ渡す。 -/
theorem providedCommon : ToolConnection.Step cfg (provision .left) jointShown
    (.provide () ⟨request, 11⟩) jointProvided := by
  have step := ToolConnection.provide_available (p := provision .left) (s := jointShown) (i := ()) (origin := calling.origin)
    (operation := operation) (started := started) (evidence := evidence) (result := ⟨11⟩) (nextPrivate := qEmpty)
    (by rfl) (by rfl) (show callerHanded.pending = some ⟨calling.origin, .handed⟩ from rfl) offer
  simpa [jointShown, jointProvided, cfg, setting, Worker.specification, request, replace_unit] using step

/-- 実handoffからissue、登録、実取得、同Receipt提示と結果提供までの連続例。 -/
theorem connected :
    interpret request = some operation ∧
    ToolConnection.Step cfg (provision .left) jointStart (.receive () request) joint0 ∧
    implementation.receive ⟨⟨none, none, none⟩, none⟩ request operation q0 ∧
    WorldStep (config side) (provision side) preparedWorld (.issue 0 [⟨0,7⟩]) invokedWorld ∧
    ToolConnection.Step cfg (provision .left) joint0 (.progress ()) joint1 ∧
    ToolConnection.Step cfg (provision .left) joint1 .resource jointSaved ∧
    ToolConnection.Step cfg (provision .left) jointSaved .resource jointRunning ∧
    WorldStep (config side) (provision side) runningWorld (.supply 0 11 .stop) completedWorld ∧
    ToolConnection.Step cfg (provision .left) jointRunning .resource jointCompleted ∧
    acquire completedWorld.worker q1 0 = some q2 ∧
    WorldStep (config side) (provision side) completedWorld (.lookup 0 11 .stop) completedWorld ∧
    ToolConnection.Step cfg (provision .left) jointCompleted (.progress ()) jointAcquired ∧
    (∃ receipt value reason, completedWorld.worker.formation.module.runtime.receipts 0 = some receipt ∧
      receipt.prompt.provided = some (value, reason) ∧ receipt = showing.receipt ∧ value = 11 ∧ reason = .stop) ∧
    showing.receipt.invocation = invocation side 7 ∧
    WorldStep (config side) (provision side) completedWorld (.present 0 11 .stop completedWorld.worker.position) shownWorld ∧
    ToolConnection.Step cfg (provision .left) jointAcquired (.progress ()) jointShown ∧
    implementation.offer q3 request operation started evidence ⟨11⟩ ⟨⟨none, none, none⟩, none⟩ ∧
    ToolConnection.Step cfg (provision .left) jointShown (.provide () ⟨request, 11⟩) jointProvided :=
  ⟨interpret_actual, handoffCommon, received, issue_step, issuedCommon, savedCommon, runningCommon, finish_step, supplyCommon,
    got, getterActual, acquiredCommon, sameReceipt, rfl, presentationActual, shownCommon, offer, providedCommon⟩

end Example


end OperatorAgent.Tool.Worker
