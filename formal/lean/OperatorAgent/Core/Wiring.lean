import OperatorAgent.Core.Interface
import OperatorAgent.Core.ShutdownResume
import OperatorAgent.Harness.Interface
import OperatorAgent.Thread.Interface
import External.DecisionMaker
import External.Runtime
import External.Storage

/-! # operator-agent 本体の下側（骨組み）

本体の外形は独立に置き、その下側に共通ハーネスの二 instance、役割別接続、
共有スレッドと外部の相手を並べる。構造の置き場であり、各フィールド間の配線、
二会話の独立性、親への詳細化を証明するものではない。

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

end OperatorAgent.Core
