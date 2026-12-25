import OperatorAgent.AgentModule.PresentationInterface
import OperatorAgent.AgentModule.RuntimeProperties

/-! # Module内部の受取記録から会話の外向き提示への接続

同じModuleのRuntimeと提示列であり、別のAgentや利用者向けcall追跡器ではない。
PromptSpecの応答帰属を使い、空台帳からの経路では同じ会話の終端操作まで遡る。
-/
namespace OperatorAgent.AgentModule.Presentation

open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime External.Runtime.AgentBoundary

/-- 同じModuleの内部実行状態と、実際に行った提示の論理列。 -/
structure State (policy : Policy) (rules : Interpretation) where
  runtime : Runtime.State policy rules
  outputs : List Output := []

/-- このinstanceの受取・生成根拠と状況を提示外形へ射影する。 -/
def view (s : State policy rules) : View where
  received reply := ∃ call receipt reason, s.runtime.receipts call = some receipt ∧
    receipt.prompt.provided = some (reply, reason)
  agentOrigin reply := ∃ call receipt reason, s.runtime.receipts call = some receipt ∧
    receipt.prompt.provided = some (reply, reason) ∧ receipt.prompt.actualFinal = some (reply, reason) ∧
    reply ∈ receipt.prompt.generatedAfterInput
  activity status := match status with
    | .processing => s.runtime.current.isSome = true
    | .promptRejected => ∃ call receipt, s.runtime.receipts call = some receipt ∧
        receipt.prompt.promise = .rejected
    | .issuanceBlocked => s.runtime.blocked = true

/-- 示した内容を論理列へ加える。Threadへの投稿や他会話の更新はしない。 -/
def emit (s : State policy rules) (output : Output) : State policy rules :=
  { s with outputs := s.outputs ++ [output] }

/-- 入力受付を含む内部操作と、根拠付きの会話提示を区別する。入力IDは提示しない。 -/
inductive Step (policy : Policy) (rules : Interpretation) (records : SessionRecords)
    (contract : AdoptedAgentContract records) : State policy rules → Option Output → State policy rules → Prop where
  | internal (s target event) (step : Runtime.Step policy rules records contract s.runtime event target) :
      Step policy rules records contract s none { s with runtime := target }
  | reply (s call receipt reply reason) (known : s.runtime.receipts call = some receipt)
      (provided : receipt.prompt.provided = some (reply, reason)) :
      Step policy rules records contract s (some (.agent reply)) (emit s (.agent reply))
  | processing (s invocation) (known : s.runtime.current = some invocation) :
      Step policy rules records contract s (some (.harness .processing)) (emit s (.harness .processing))
  | rejected (s call receipt) (known : s.runtime.receipts call = some receipt)
      (rejected : receipt.prompt.promise = .rejected) :
      Step policy rules records contract s (some (.harness .promptRejected)) (emit s (.harness .promptRejected))
  | blocked (s) (blocked : s.runtime.blocked = true) :
      Step policy rules records contract s (some (.harness .issuanceBlocked)) (emit s (.harness .issuanceBlocked))

/-- 同じModule内の内部実行・外向き提示の有限経路。 -/
inductive Path (policy : Policy) (rules : Interpretation) (records : SessionRecords)
    (contract : AdoptedAgentContract records) : State policy rules → State policy rules → Prop where
  | nil (s) : Path policy rules records contract s s
  | cons {s u t event} : Step policy rules records contract s event u →
      Path policy rules records contract u t → Path policy rules records contract s t

/-- 提示遷移のAgent発言は、同じModuleの実受取記録を使う。 -/
theorem reply_source (step : Step policy rules records contract s (some (.agent reply)) t) :
    ∃ call receipt reason, s.runtime.receipts call = some receipt ∧ receipt.prompt.provided = some (reply, reason) := by
  cases step with
  | reply call receipt reply reason known provided => exact ⟨call, receipt, reason, known, provided⟩

/-- 応答帰属にvalidを要求せず、既存PromptSpecを使って提示の真正性を導く。 -/
theorem step_guarantees (step : Step policy rules records contract s event t) :
    Guarantees (view s) event := by
  constructor
  · intro reply shown
    subst event
    obtain ⟨call, receipt, reason, known, provided⟩ := reply_source step
    have actual := Runtime.receipt_response receipt provided
    exact ⟨call, receipt, reason, known, provided, actual⟩
  · intro activity shown
    subst event
    cases step with
    | processing invocation known => simp [view, known]
    | rejected call receipt known rejected => exact ⟨call, receipt, known, rejected⟩
    | blocked blocked => exact blocked

/-- 内部呼出しを公開せず、同じModuleの提示責務の外形を与える。 -/
def moduleInterface (policy : Policy) (rules : Interpretation) (records : SessionRecords)
    (contract : AdoptedAgentContract records) : Interface where
  State := State policy rules
  view := view
  step := Step policy rules records contract

/-- 真正性だけで常時沈黙する関係ではなく、受け取った応答を示す遷移を持つ。 -/
theorem satisfies : Satisfies (moduleInterface policy rules records contract) := by
  refine ⟨fun step => step_guarantees step, ?_⟩
  intro s reply received
  obtain ⟨call, receipt, reason, known, provided⟩ := received
  exact ⟨emit s (.agent reply), Step.reply s call receipt reply reason known provided⟩

/-- 提示は内部実行を進めず、元の局所受付・包含・直列性・制御保証を変えない。 -/
theorem step_refines (step : Step policy rules records contract s event t) :
    (∃ observation, Runtime.Step policy rules records contract s.runtime observation t.runtime) ∨
      t.runtime = s.runtime := by
  cases step with
  | internal target observation step => exact Or.inl ⟨observation, step⟩
  | reply | processing | rejected | blocked => exact Or.inr rfl

/-- 提示を除いた全経路は既存の内部実行経路になる。 -/
theorem runtime_path (path : Path policy rules records contract s t) :
    Runtime.Path policy rules records contract s.runtime t.runtime := by
  induction path with
  | nil => exact .nil _
  | cons first rest ih =>
    rcases step_refines first with ⟨observation, step⟩ | same
    · exact .cons step ih
    · exact same ▸ ih

/-- 既存の内部経路を、提示を勝手に増やさず同じModuleへ持ち上げる。 -/
theorem lift_runtime (path : Runtime.Path policy rules records contract s t) (outputs : List Output) :
    Path policy rules records contract ⟨s, outputs⟩ ⟨t, outputs⟩ := by
  induction path with
  | nil => exact .nil _
  | cons first rest ih => exact .cons (.internal _ _ _ first) ih

/-- 同じModuleの連続した提示経路をつなぐ。 -/
theorem Path.append (first : Path policy rules records contract s middle)
    (second : Path policy rules records contract middle last) : Path policy rules records contract s last := by
  induction first with
  | nil => exact second
  | cons step rest ih => exact .cons step (ih second)

/-- 外向き発言を、空台帳から同じ会話の実終端操作まで遡る。
callは証明の内部証人であって、公開入力追跡機能ではない。 -/
theorem shown_from_completion
    (path : Path policy rules records contract
      ⟨Runtime.initial policy rules previous selection history, []⟩ s)
    (step : Step policy rules records contract s (some (.agent reply)) t) :
    ∃ call receipt reason before observation after,
      s.runtime.receipts call = some receipt ∧ receipt.prompt.provided = some (reply, reason) ∧
      receipt.prompt.actualFinal = some (reply, reason) ∧ reply ∈ receipt.prompt.generatedAfterInput ∧
      Runtime.Path policy rules records contract (Runtime.initial policy rules previous selection history) before ∧
      Runtime.Step policy rules records contract before observation after ∧
      Runtime.CompletionAt before call receipt ∧ before.session.selection = selection := by
  obtain ⟨call, receipt, reason, known, provided⟩ := reply_source step
  have actual := Runtime.receipt_response receipt provided
  rcases Runtime.path_receipt_source (runtime_path path) known with impossible |
      ⟨before, observation, after, earlier, completing, source⟩
  · simp [Runtime.initial] at impossible
  · exact ⟨call, receipt, reason, before, observation, after, known, provided, actual.1, actual.2,
      earlier, completing, source, Runtime.path_selection_preserved earlier⟩

end OperatorAgent.AgentModule.Presentation
