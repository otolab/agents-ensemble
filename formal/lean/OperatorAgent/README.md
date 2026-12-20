# OperatorAgent の設計

[Lean の入口](../README.md) · [方法論](../../../docs/contract-layers.md) · [ADR 0105](../../../docs/adr/0105-operator-agent-uppermost-structure.md)

人の入口と、二つの独立会話・共有スレッドを持つ本体を扱います。共有 Thread の個別・全体の外形と具体対応は [Thread](Thread/README.md)、既存の具体設計は [ThreadDialogue](ThreadDialogue/README.md)、[AssistantIO](AssistantIO/README.md)、[AssistantIngest](AssistantIngest/README.md) にあります。

### operator-agent の最上部：構造の骨組み（#1277）

`OperatorAgent` は Ensemble Core の席・配線を import しない独立 library。`OperatorAgent.lean` が入口と本体の骨組み、および既存モデルの例を集約 import する。集約は本体への接続ではない。既存 ThreadDialogue・AssistantIO・AssistantIngest は具体設計と性質を持つ。骨組みとの実配線・関係の証明、実 runtime 適合は示していない。

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/Interface.lean`](Interface.lean) | システムの独立した最上部外形の置き場 |
| [`OperatorAgent/Entry/Human.lean`](Entry/Human.lean) | 人の起動・対話・明示操作の入口の置き場 |
| [`OperatorAgent/Core/Interface.lean`](Core/Interface.lean) | 本体の独立した外形の置き場 |
| [`OperatorAgent/Core/Wiring.lean`](Core/Wiring.lean) | 二 instance・役割別接続・共有媒体・外部相手の置き場 |
| [`OperatorAgent/Harness/Interface.lean`](Harness/Interface.lean) | 共通ハーネスの入力・予定操作・観測・対象固定の型と仮定／保証の置き場 |
| [`OperatorAgent/Thread/Interface.lean`](Thread/Interface.lean) | 個別 Thread と全体の独立外形。三群の時刻なし対象部分と時刻付き理想 |
| [`OperatorAgent/Thread/ThreadDialogue.lean`](Thread/ThreadDialogue.lean) | 基底モデルの時刻なし対象部分の条件付き具体充足・有限例。[対応と未接続](Thread/README.md) |
| [`OperatorAgent/Thread/Storage.lean`](Thread/Storage.lean) / [`StorageChecks.lean`](Thread/StorageChecks.lean) | 保存の外部要求候補と、同期・停止・読取り・再開・既読位置の限定接点・有限例。[仮定と未接続](Thread/README.md#保存既読と-external-の接点1314) |
| [`OperatorAgent/Wiring.lean`](Wiring.lean) | 最上部の入口と本体の配線の置き場 |

既存 External の import は仮定の参照であり、既存 Agent 契約・実物との接続を意味しない。仮定の内容、参照の寿命、外部からの観測供給、実際の二会話の独立性はこの骨組みでは形式化していない。
