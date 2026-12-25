import OperatorAgent.AgentModule.ResumptionInterface
import OperatorAgent.AgentModule.Formation

/-! # 同じ実settleに由来する既知記録と理想resumeの接続

既存Runtimeの終端/受領は原子的なまま。保持したReceiptを再利用し、保存列から
作り直さない。元の成立経路を証人として残し、再開後に新initial/Startを置かない。
-/
namespace OperatorAgent.AgentModule.Resumption

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary

variable {policy : Policy} {rules : Interpretation} {p : Formation.Provision}
  {s first : Formation.State policy rules} {c : Formation.Conditions}

/-- 既存Step.settleの同じ引数。memberは意味的所属であり観測APIではない。 -/
structure Settlement (p : Formation.Provision) (s : Formation.State policy rules) where
  invocation : Runtime.Invocation
  known : s.module.runtime.current = some invocation
  action : AgentSession.Action
  next : AgentSession.State
  promise : PromiseState
  final : Option (Nat × RunEnd)
  provided : Option (Nat × RunEnd)
  terminal : Runtime.Terminal action promise final
  step : AgentSession.step s.module.runtime.session action = some next
  member : p.records.prompts (Runtime.attempt s.module.runtime invocation next promise final provided)

/-- 同じ終端操作・同じ供給契約から得る既存Receipt。 -/
def Settlement.receipt (w : Settlement p s) : Runtime.Receipt :=
  ⟨w.invocation, Runtime.attempt s.module.runtime w.invocation w.next w.promise w.final w.provided,
    rfl, rfl, rfl, p.contract.prompt _ w.member⟩

/-- 既存の原子的settle後をそのまま使う。遅延受領の新状態ではない。 -/
def Settlement.commit (w : Settlement p s) : Formation.State policy rules :=
  let runtime := Runtime.settle s.module.runtime w.invocation w.next w.promise w.final w.provided
    (Runtime.terminal_idle w.terminal w.step) w.receipt.spec
  { s with module := { s.module with runtime := runtime } }

/-- 所属を伴う実settleを、同じFormationの既存遷移へ接続する。 -/
theorem Settlement.commit_step (w : Settlement p s) : Formation.Step p s none w.commit :=
  .ordinary (.settle _ w.invocation w.known w.action w.next w.promise w.final w.provided
    w.terminal w.step w.member) rfl

/-- 同じ実終端から作った完了証人。 -/
theorem Settlement.completion (w : Settlement p s) :
    Runtime.CompletionAt s.module.runtime w.invocation.call w.receipt :=
  ⟨w.invocation, w.action, w.next, w.promise, w.final, w.provided,
    w.known, rfl, w.terminal, w.step, rfl, rfl⟩

/-- 元の成立prefixを旧Runtime経路へ投影する。resume段はこの経路へ偽装しない。 -/
theorem original_path (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first s) :
    Runtime.Path policy rules p.records p.contract
      (Runtime.initial policy rules c.previous p.resources.selection []) s.module.runtime := by
  have projected := Presentation.runtime_path (Formation.presentation_path path)
  obtain ⟨_, _, initial, _⟩ := start
  have same : first.module.runtime = Runtime.initial policy rules c.previous p.resources.selection [] := by
    rw [initial]; rfl
  simpa only [same] using projected

/-- 実settleの所属と、同じ経路内の実発行・資源・履歴由来を一緒に保つ。
任意のPromptSpecと任意の保存列の一致で所属を代用しない。 -/
theorem settlement_origin (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first s) (w : Settlement p s) :
    p.records.prompts w.receipt.prompt ∧ w.receipt.invocation.resources = p.resources ∧
    (∃ issuing event executed, Runtime.Step policy rules p.records p.contract issuing event executed ∧
      Runtime.InvocationAt issuing executed w.receipt.invocation) ∧
    (∃ issuing terminal action, Runtime.Path policy rules p.records p.contract
        (Runtime.initial policy rules c.previous p.resources.selection []) issuing ∧
      AgentSession.step s.module.runtime.session action = some terminal ∧
      AgentSession.PromptHistorySpec ⟨w.receipt.prompt, issuing.session, terminal⟩) := by
  have actualPath := original_path start path
  have bound := Formation.path_bound path (Formation.start_bound start)
  have chosen := Formation.path_chosen path
  obtain ⟨_, _, initial, _⟩ := start
  have initialChosen : first.chosen = p.resources := by rw [initial]; rfl
  exact ⟨w.member, (bound.2.2.1 w.invocation w.known).1.trans (chosen.trans initialChosen),
    Runtime.completion_has_invocation actualPath w.completion,
    Runtime.completion_history actualPath w.completion⟩

/-- 同じ状態のsessionだけを理想resumeする。台帳・元宣言・実行印・snapshotを消さない。 -/
def reopen (s : Formation.State policy rules) : Formation.State policy rules :=
  { s with module := { s.module with runtime := { s.module.runtime with
      session := AgentSession.resume s.module.runtime.session
      idle := by intro _; rfl } } }

/-- 初版は受領後のquiet境界だけを接続する。実settle後にはquietを導ける。
実際の再開成功や進行中callの終結を追加条件/保証にしたものではない。 -/
def Reopened (s t : Formation.State policy rules) : Prop :=
  s.module.runtime.current = none ∧ t = reopen s

/-- 保持済みReceiptを独立外形へ写す。履歴を検索してreceivedを作らない。 -/
def view (s : Formation.State policy rules) : View where
  resources := s.chosen
  selection := s.module.runtime.session.selection
  messages := s.module.runtime.session.messages
  summaries := s.module.runtime.session.summaries
  received prompt := ∃ call receipt, s.module.runtime.receipts call = some receipt ∧ receipt.prompt = prompt
  outputs := s.module.outputs

/-- 同じFormation状態に対する限定再開。第二wrapperや公開RPCではない。 -/
def moduleInterface (policy : Policy) (rules : Interpretation) : Interface where
  State := Formation.State policy rules
  view := view
  resume := Reopened
  read s := AgentSession.readMessages s.module.runtime.session

/-- 理想resumeと完全読取りの既存定義から、独立した保持外形を満たす。 -/
theorem satisfies : Satisfies (moduleInterface policy rules) := by
  constructor
  · rintro s t ⟨_, rfl⟩
    exact ⟨rfl, rfl, rfl, rfl, fun _ => Iff.rfl, rfl⟩
  · rintro s t ⟨_, rfl⟩
    simp [moduleInterface, view, reopen, AgentSession.readMessages, AgentSession.resume]

/-- 元call/Batch/use/supply/Receipt、未反映Queueと提示を全てそのまま保つ。 -/
theorem reopen_frame (s : Formation.State policy rules) :
    (reopen s).module.runtime.module = s.module.runtime.module ∧
    (reopen s).module.runtime.current = s.module.runtime.current ∧
    (reopen s).module.runtime.receipts = s.module.runtime.receipts ∧
    (reopen s).module.runtime.generated = s.module.runtime.generated ∧
    (reopen s).module.runtime.blocked = s.module.runtime.blocked ∧
    (reopen s).module.outputs = s.module.outputs ∧ (reopen s).inspected = s.inspected :=
  ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩

/-- resumeはFlowへのstutterであり、受付・包含・直列性・対象保持の局所保証を保つ。 -/
theorem reopen_local (s : Formation.State policy rules) :
    LocalGuarantees rules (Flow.view s.module.runtime.module) {} (Flow.view (reopen s).module.runtime.module) := by
  constructor <;> try simp
  · exact fun _ held => Or.inl held
  · exact fun _ _ known => known

/-- 同じ資源/供給宣言と過去の確認根拠は保存するが、新read成功とは主張しない。 -/
theorem reopen_bound (bound : Formation.Bound s) : Formation.Bound (reopen s) := bound

/-- 実settle後の受領台帳を保ち、quietを新たに仮定せず限定再開へ至る。 -/
theorem committed_reopens (w : Settlement p s) : Reopened w.commit (reopen w.commit) := ⟨rfl, rfl⟩

/-- 既知成功記録の由来を持つ同じ会話で理想resumeし、新readの列へ順序付き追加を渡す。
成功へのvalid後付け、履歴からReceipt再構築、I/O成功の一般保証はしない。 -/
theorem known_success_read (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first s) (w : Settlement p s)
    (success : PromptSucceeded w.receipt.prompt) :
    p.records.prompts w.receipt.prompt ∧ w.receipt.invocation.resources = p.resources ∧
    (reopen w.commit).module.runtime.receipts w.invocation.call = some w.receipt ∧
    AgentSession.readMessages (reopen w.commit).module.runtime.session p.resources.selection true =
      some w.receipt.prompt.atSettlement ∧
    ∃ response, w.receipt.prompt.provided = some (response, .stop) ∧ AddsPrompt w.receipt.prompt response := by
  have source := settlement_origin start path w
  have reached := path.append (.cons w.commit_step (.nil _))
  have bound := Formation.path_bound reached (Formation.start_bound start)
  have chosen := Formation.path_chosen reached
  obtain ⟨_, _, initial, _⟩ := start
  have same : first.chosen = p.resources := by rw [initial]; rfl
  have selected := bound.1.trans (congrArg Resources.selection (chosen.trans same))
  refine ⟨source.1, source.2.1, ?_, ?_, (Runtime.receipt_success w.receipt success).2⟩
  · simp [reopen, Settlement.commit, Runtime.settle, Queue.put, Settlement.receipt]
  · change AgentSession.readMessages (AgentSession.resume w.next) p.resources.selection true = some w.next.messages
    change w.next.selection = p.resources.selection at selected
    simp [AgentSession.readMessages, AgentSession.resume, selected]

/-- 同じ受領PromptAttemptの四条件をR1のまま使い、resume後も同じuse.validと保存義務を保つ。 -/
theorem managed_preserves (start : Formation.Start p c first)
    (path : Formation.Path (Formation.moduleInterface policy rules p) first s) (w : Settlement p s)
    (cooperation : Formation.Cooperation w.receipt.invocation.use)
    (supplied : w.receipt.invocation.supply.PersistentAt w.receipt.invocation.resources w.receipt.invocation.call)
    (settled : Settled w.receipt.prompt.promise) :
    w.receipt.prompt.use.valid ∧ Preserves w.receipt.invocation.before w.receipt.prompt.atSettlement ∧
      (reopen w.commit).module.runtime.receipts w.invocation.call = some w.receipt := by
  have valid := Formation.completion_preserves_managed start path w.completion cooperation supplied settled
  exact ⟨valid.1, valid.2, by simp [reopen, Settlement.commit, Runtime.settle, Queue.put, Settlement.receipt]⟩

end OperatorAgent.AgentModule.Resumption
