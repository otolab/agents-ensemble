import OperatorAgent.Core.Wiring
import OperatorAgent.Thread.ThreadDialogue
import OperatorAgent.AgentModule.RuntimeExample

/-! # Operator→Thread→Assistant の具体的な正常到達と分離境界

左をOperator、右をAssistantに配置。同じModuleを使い、通知なしの内容観測も示す。
保存・時刻・providerの実履歴・公開結果提供や開始政策の証明ではない。
-/
namespace OperatorAgent.Core.Conversation.Example

open OperatorAgent.AgentModule OperatorAgent.AgentModule.Connection
open OperatorAgent.Harness OperatorAgent.Harness.Queue
open External.Runtime.AgentBoundary

/-- この例で使う既存Threadの対象外形。 -/
abbrev thread := OperatorAgent.Thread.ThreadDialogue.system
/-- 共通Moduleの固定した投入規則。 -/
abbrev policy := RuntimeExample.policy
/-- 共通Moduleの意図解釈。 -/
abbrev rules := RuntimeExample.rules
/-- 両instanceで用いる具体的な外部記録。所属の実runtime供給は別である。 -/
def records (_ : Side) : SessionRecords := RuntimeExample.records
/-- 各instanceの既存外部契約の具体充足。 -/
theorem contracts (_ : Side) : AdoptedAgentContract RuntimeExample.records := RuntimeExample.contract

/-- 同じモデルだが、OperatorとAssistantのsession・履歴は別である。 -/
def pair : Connection.State (Nat × List OperatorAgent.ThreadDialogue.Entry) policy rules where
  agents side := match side with
    | .left => Runtime.initial policy rules .succeeded ⟨100, (0 : Nat)⟩ [100]
    | .right => RuntimeExample.start
/-- generalが存在する共有Threadから始める。 -/
def start : State thread policy rules := ⟨pair, OperatorAgent.Thread.ThreadDialogue.initialState⟩
/-- Operatorが共有媒体へ書く具体的な内容。 -/
def entry : OperatorAgent.ThreadDialogue.Entry := ⟨(0 : Nat), .operator, .note 7⟩
/-- 基底Threadの有効な書込み。 -/
theorem write_base : OperatorAgent.ThreadDialogue.Step start.shared.val
    (.append .operator (0 : Nat) (.note 7))
    (OperatorAgent.ThreadDialogue.next start.shared.val (.append .operator (0 : Nat) (.note 7))) := ⟨by decide, rfl⟩
/-- 基底Threadの一意性を保った書込み後状態。 -/
def writtenThread : OperatorAgent.Thread.ThreadDialogue.State :=
  ⟨OperatorAgent.ThreadDialogue.next start.shared.val (.append .operator (0 : Nat) (.note 7)),
    OperatorAgent.Thread.ThreadDialogue.uniquePreserved _ _ _ write_base start.shared.property⟩
/-- Threadだけを書き換え、二会話に暗黙提示しない。 -/
def written : State thread policy rules := withShared start writtenThread
/-- 実際に基底Threadの書込みを通す親遷移。 -/
theorem write_step : Step thread policy rules records contracts start .medium written :=
  .medium start (.append (0 : Nat)) .other writtenThread
    ⟨.append .operator (0 : Nat) (.note 7), write_base, rfl, rfl⟩
/-- このThreadの同じlookupから読める定義・履歴。 -/
def threadView : OperatorAgent.Thread.ThreadView OperatorAgent.ThreadDialogue.Entry Nat :=
  ⟨(0 : Nat), false = true, [entry]⟩
/-- 内容観測の生成元を具体的なlookupへ結ぶ。 -/
theorem found : thread.lookup written.shared (0 : Nat) = some threadView := rfl
/-- 通知を経ずにAssistantが内容を観測した状態。 -/
def observed : State thread policy rules := withPair written (Connection.observe written.pair .right ((0 : Nat), [entry]))
/-- note本文を同じ要求本文へ構成する、この例の提示方法。唯一の伝達政策ではない。 -/
def notePresentation (id body occurrence : Nat) : Presentation (Nat × List OperatorAgent.ThreadDialogue.Entry) :=
  ⟨(id, [⟨id, .operator, .note body⟩]), ⟨occurrence, .message ⟨body, 0⟩, .unclassified⟩⟩
/-- Threadの同じnote本文7から作った提示要求。 -/
def item : Presentation (Nat × List OperatorAgent.ThreadDialogue.Entry) := notePresentation 0 7 0
/-- 提示のみで受付はまだ行わない。 -/
def presented : State thread policy rules := withPair observed (Connection.present observed.pair .right item)
/-- Assistant側の初回受付の参照はfreshである。 -/
theorem fresh : ∀ old ∈ (presented.pair.agents .right).module.core.requests, old.ref ≠ item.request.ref := by simp [presented, observed, written, start, pair, withPair, withShared, Connection.present, Connection.observe, RuntimeExample.start, Runtime.initial, Flow.initial, Queue.initial]
/-- 同じ提示要求を同じAssistant Moduleへ受付する。 -/
def accepted : State thread policy rules := withPair presented (Connection.accept presented.pair .right item fresh trivial)
/-- 提示からの受付後は、既に検証した同じModuleの受付状態になる。 -/
theorem accepted_agent : accepted.pair.agents .right = RuntimeExample.accepted := rfl
/-- 同じAssistant Moduleが正常promptを完了した後状態。 -/
def closed : State thread policy rules := withPair accepted (Connection.atAgent accepted.pair .right RuntimeExample.closed)

/-- 書込み→内容観測→提示→受付→実prompt→引渡し→終結の非空な親経路。
通知を必須の唯一の順序にはしない。 -/
theorem normal_path : Path thread policy rules records contracts start closed := by
  apply Path.cons write_step
  apply Path.cons (Step.observe written .right (0 : Nat) threadView found)
  apply Path.cons (Step.present observed .right item rfl)
  apply Path.cons (Step.accept presented .right item (List.mem_append_right _ (List.Mem.head _)) fresh trivial)
  exact lift_runtime .right RuntimeExample.execution_path accepted accepted_agent

/-- 同じ要求から構成した入力を含むcontextでAssistantが実行中となった状態。 -/
def running : State thread policy rules :=
  withPair accepted (Connection.atAgent accepted.pair .right RuntimeExample.running)

/-- 特定のThread情報の観測・提示・受付から、同じ情報に由来する入力・contextまで。
例専用の構成関数を使い、一般の全件配送や唯一のpipelineは要求しない。 -/
theorem thread_to_input : Path thread policy rules records contracts start running ∧
    observed.pair.observed .right = some item.source ∧
    item.source.2 = [entry] ∧ item.request.body = .message ⟨7, 0⟩ ∧
    (accepted.pair.agents .right).module.core.requests = [item.request] ∧
    RuntimeExample.invocation.batch = [item.request] ∧
    (running.pair.agents .right).session.messages = [RuntimeExample.encode [item.request]] ∧
    (running.pair.agents .right).session.context = [.message (RuntimeExample.encode [item.request])] := by
  refine ⟨?_, rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩
  apply Path.cons write_step
  apply Path.cons (Step.observe written .right (0 : Nat) threadView found)
  apply Path.cons (Step.present observed .right item rfl)
  apply Path.cons (Step.accept presented .right item (List.mem_append_right _ (List.Mem.head _)) fresh trivial)
  exact lift_runtime .right RuntimeExample.accepted_to_running accepted accepted_agent

/-- 書込み直後は相手の履歴・提示・受付をどれも変えていない。 -/
theorem write_is_not_delivery : written.pair = start.pair ∧
    (written.pair.agents .right).session.messages = [] ∧
    written.pair.presented .right = [] ∧
    (written.pair.agents .right).module.core.requests = [] := ⟨rfl, rfl, rfl, rfl⟩

/-- 内容観測や提示だけでは、Module受付や実promptに進まない。 -/
theorem presentation_is_not_acceptance : (presented.pair.agents .right).module.core.requests = [] ∧
    (presented.pair.agents .right).session.messages = [] := ⟨rfl, rfl⟩

/-- 明示的に伝達した後でも、Operator側の別履歴は変えない。 -/
theorem normal_endpoint : (closed.pair.agents .left).session.messages = [100] ∧
    (closed.pair.agents .right).session.messages = [10, 11] ∧ closed.pair.notices .right = [] := ⟨rfl, rfl, rfl⟩

/-- 通知は別に受け取れるが、それだけでは内容観測・提示・受付にはならない。 -/
theorem notice_is_not_content : ∃ target,
    Step thread policy rules records contracts written (.notice .right 9) target ∧
      target.pair.observed .right = none ∧ target.pair.presented .right = [] ∧
      (target.pair.agents .right).module.core.requests = [] :=
  ⟨_, .notice written .right 9 (0 : Nat) threadView found, rfl, rfl, rfl⟩

/-- 初期の別会話識別は、具体的な親経路を通して保持される。 -/
theorem sessions_distinct : (closed.pair.agents .left).session.selection ≠
    (closed.pair.agents .right).session.selection :=
  Connection.distinct_selections (connection_path normal_path) (by decide)

/-- 同じ具体配線が独立した親の対象外形を満たす。 -/
theorem satisfies :
    letI := thread.idEq
    Conversation.Satisfies (Conversation.interface thread policy rules records contracts) :=
  Conversation.satisfies thread OperatorAgent.Thread.ThreadDialogue.systemSatisfies trivial policy rules records contracts

end OperatorAgent.Core.Conversation.Example
