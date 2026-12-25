import OperatorAgent.Core.Interface
import OperatorAgent.Core.ShutdownResume
import OperatorAgent.AgentModule.Connections
import OperatorAgent.Harness.Interface
import OperatorAgent.Thread.Interface
import External.DecisionMaker
import External.Runtime
import External.Storage

/-! # operator-agent 本体の下側

前半Componentsは従来の骨組みを保存する。後半Conversationは、独立した親の対象外形へ
同じModuleの二instanceと共有Threadを実際に配線する。詳細と未接続はCore/README.md参照。
Componentsの全フィールドの接続や、本体全体の詳細化を証明したものではない。

operator 側は人の対話とスレッド操作、assistant 側は基本的に外部入力と conductor
送信の手段を持つ。両者は一つの共有媒体を使うが LLM の会話履歴は共有しない。
意思決定者・runtime・保存は外部である。watch／Ensemble の接続先の外形と
仮定、役割別接続や観測の供給は未形式化。External の import は参考となる仮定の
置き場を示し、既存 mock・Agent 契約・実物が接続済みという意味ではない。
`Core.ShutdownResume` は停止・再開 slice に限る子の組であり、この Components
全体の詳細化や実物との対応を意味しない。 -/
namespace OperatorAgent.Core

/-- 子と外部相手の置き場。実配線や各参照の対応は未記述。 -/
structure Components where
  /-- operator のハーネス外形。 -/
  operatorHarness : OperatorAgent.Harness.Interface
  /-- assistant のハーネス外形。別 instance の置き場。 -/
  assistantHarness : OperatorAgent.Harness.Interface
  /-- 両者が協働に使う共有媒体。 -/
  thread : OperatorAgent.Thread.Interface
  /-- operator の入出力・手段をつなぐ接続の置き場。 -/
  operatorConnection : Type
  /-- assistant の入出力・手段をつなぐ接続の置き場。 -/
  assistantConnection : Type
  /-- 人・LLM の選択に仮定を置かない外部の置き場。 -/
  decisionMaker : External.DecisionMaker.Mock
  /-- Agent runtime の外部仮定の置き場。 -/
  runtime : External.Runtime.Mock
  /-- 保存の外部仮定の置き場。 -/
  storage : External.Storage.Mock
  /-- watch や Ensemble 等の外向き接続先の置き場。仮定は未決。 -/
  externalPeers : Type

namespace Conversation

open OperatorAgent.AgentModule
open OperatorAgent.AgentModule.Connection
open OperatorAgent.Harness.Queue
open External.Runtime.AgentBoundary

/-- 二つのModule instanceと一つのThread。上のComponentsの未接続スロットとは別の具体配線。 -/
structure State (thread : Thread.Untimed) (policy : Policy) (rules : Interpretation) where
  pair : Connection.State (thread.ThreadId × List thread.Entry) policy rules
  shared : thread.State

/-- 独立した親観測への射影。 -/
def view (s : State thread policy rules) : View thread.ThreadId thread.Entry :=
  ⟨Connection.view s.pair, thread.history s.shared⟩

/-- 会話側だけを変更する。 -/
def withPair (s : State thread policy rules)
    (pair : Connection.State (thread.ThreadId × List thread.Entry) policy rules) : State thread policy rules := { s with pair := pair }

/-- 共有媒体だけを変更する。 -/
def withShared (s : State thread policy rules) (shared : thread.State) : State thread policy rules := { s with shared := shared }

/-- 親の実際の配線。内容観測はThreadの同じlookupへ、受付は同じModuleへ渡す。
通知を経ずに内容を観測する経路もあり、通知の必達や唯一の順序を要求しない。 -/
inductive Step (thread : Thread.Untimed) (policy : Policy) (rules : Interpretation)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    State thread policy rules → Connection.Event (thread.ThreadId × List thread.Entry) → State thread policy rules → Prop where
  | agent (s side event target)
      (step : Runtime.Step policy rules (records side) (contracts side) (s.pair.agents side) event target) :
      Step thread policy rules records contracts s (.module side)
        (withPair s (Connection.atAgent s.pair side target))
  | medium (s operation result next) (step : thread.step s.shared operation result next) :
      Step thread policy rules records contracts s .medium (withShared s next)
  | observe (s side id observed) (found : thread.lookup s.shared id = some observed) :
      Step thread policy rules records contracts s (.observe side (id, observed.history))
        (withPair s (Connection.observe s.pair side (id, observed.history)))
  | notice (s side reference id observed) (found : thread.lookup s.shared id = some observed) :
      Step thread policy rules records contracts s (.notice side reference)
        (withPair s (Connection.notice s.pair side reference))
  | present (s side item) (known : s.pair.observed side = some item.source) :
      Step thread policy rules records contracts s (.present side item)
        (withPair s (Connection.present s.pair side item))
  | accept (s side item) (shown : item ∈ s.pair.presented side)
      (fresh : ∀ old ∈ (s.pair.agents side).module.core.requests, old.ref ≠ item.request.ref)
      (valid : WellFormed (s.pair.agents side).module.core item.request) :
      Step thread policy rules records contracts s (.accept side item)
        (withPair s (Connection.accept s.pair side item fresh valid))

/-- 親の一段を、二会話の接続側の一段へ写す。媒体操作は接続側のstutter。 -/
theorem connection_step (step : Step thread policy rules records contracts s event t) :
    Connection.Step _ policy rules records contracts s.pair event t.pair := by
  cases step with
  | agent => exact .agent _ _ _ _ (by assumption)
  | medium => exact .medium _
  | observe => exact .observe _ _ _
  | notice => exact .notice _ _ _
  | present => exact .present _ _ _ (by assumption)
  | accept => exact .accept _ _ _ (by assumption) (by assumption) (by assumption)

/-- Threadの既存対象契約から内容観測の出所と追記専用性を、Module配線から分離を導く。 -/
theorem step_guarantees (thread : Thread.Untimed) (threadContract : Thread.Satisfies thread)
    (conditions : thread.assumptions) {s t : State thread policy rules}
    {event : Connection.Event (thread.ThreadId × List thread.Entry)}
    (step : Step thread policy rules records contracts s event t) :
    letI := thread.idEq
    Guarantees (view s) event (view t) := by
  letI := thread.idEq
  have guarantees := threadContract conditions
  refine ⟨Connection.step_guarantees (connection_step step), ?_, ?_⟩
  · cases step with
    | medium operation result next threadStep => exact guarantees.appendOnly threadStep
    | agent | observe | notice | present | accept => exact ⟨[], by simp [view, withPair]⟩
  · intro side payload observed
    cases step with
    | observe chosen id current found =>
      obtain ⟨rfl, rfl⟩ := Connection.Event.observe.inj observed
      exact guarantees.historyAgrees s.shared id current found
    | agent | medium | notice | present | accept => simp at observed

/-- 子の配線から独立外形へ与える具体instance。 -/
def interface (thread : Thread.Untimed) (policy : Policy) (rules : Interpretation)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    Interface thread.ThreadId thread.Entry where
  State := State thread policy rules
  view := view
  step := Step thread policy rules records contracts

/-- 二会話とThreadによる親の対象外形の充足。Thread条件以外に親保証全体は仮定しない。 -/
theorem satisfies (thread : Thread.Untimed) (threadContract : Thread.Satisfies thread)
    (conditions : thread.assumptions) (policy : Policy) (rules : Interpretation)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    letI := thread.idEq
    Satisfies (interface thread policy rules records contracts) :=
  fun step => step_guarantees thread threadContract conditions step

/-- 同じ二会話と共有媒体における有限経路。 -/
inductive Path (thread : Thread.Untimed) (policy : Policy) (rules : Interpretation)
    (records : Side → SessionRecords) (contracts : ∀ side, AdoptedAgentContract (records side)) :
    State thread policy rules → State thread policy rules → Prop where
  | nil (s) : Path thread policy rules records contracts s s
  | cons {s u t event} : Step thread policy rules records contracts s event u →
      Path thread policy rules records contracts u t → Path thread policy rules records contracts s t

/-- 親の有限経路も、共通の二会話接続の有限経路へ写る。 -/
theorem connection_path (path : Path thread policy rules records contracts s t) :
    Connection.Path _ policy rules records contracts s.pair t.pair := by
  induction path with
  | nil => exact .nil _
  | cons first rest ih => exact .cons (connection_step first) ih

/-- 共有媒体を変更せず、一方の共通Moduleの実行経路を親へ持ち上げる。 -/
theorem lift_runtime (side : Side) (path : Runtime.Path policy rules (records side) (contracts side) first last)
    (s : State thread policy rules) (known : s.pair.agents side = first) :
    Path thread policy rules records contracts s (withPair s (Connection.atAgent s.pair side last)) := by
  induction path generalizing s with
  | nil =>
    rw [← known, Connection.atAgent_current]
    exact .nil _
  | @cons first middle last event step rest ih =>
    have firstStep := Step.agent (thread := thread) s side event middle (known ▸ step)
    have tail := ih (withPair s (Connection.atAgent s.pair side middle))
      (by simp [withPair, Connection.atAgent, Connection.replace])
    simpa only [withPair, Connection.atAgent_twice] using Path.cons firstStep tail

end Conversation

end OperatorAgent.Core
