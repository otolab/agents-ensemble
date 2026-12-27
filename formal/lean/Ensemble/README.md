# Ensemble の設計

[Lean の入口](../README.md) · [三層の方法論](../../../docs/contract-layers.md)

Ensemble は作業の場と席の理想設計を扱います。最上部の [Interface.lean](Interface.lean) は独立した外形と仮定・保証の置き場、[Wiring.lean](Wiring.lean) は入口とコアの組・配線・未接続の置き場です。配線の詳細と証明はまだありません。[Commands](Commands/) は4群に分けたサブコマンド外形の仮置き場で群の契約階層は未決、[Communication](Communication/) は場の制御口と secret の受け渡し口の置き場です。通常メッセージ受付の部分外形があり、ほかの口の文面と親への接続は未記述です。

## 読み進める

- [Control.lean](Communication/Control.lean)：通常メッセージ受付の部分外形、通信側根拠の解釈条件と条件付き性質。
- [ControlExample.lean](Communication/ControlExample.lean)：非空な充足関係と無応答・エラー・再接続の有限例。
- [Core](Core/README.md)：作業の場、席・記録と配線の骨組み、席への入力配送。
- [NormalShutdownResume](NormalShutdownResume/README.md)：正常停止・次回再開の独立外形、限定した子と配線、具体経路・未接続。
- [Shared](Shared/README.md)：上下で使う語彙と batch 台帳の helper。
- [旧 Flow と batch recovery](Flow/README.md)：旧 dispatch view、その性質と利用範囲。
- [WatchAck](WatchAck/README.md)：一 report の send と ack の組み立て。
- [RetryBudget](RetryBudget/README.md)、[DispatchRecovery](DispatchRecovery/README.md)、[Shutdown](Shutdown/README.md)、[SessionResume](SessionResume/README.md)：それぞれ独立した条件・例と未接続。
- [External](../External/README.md)：意思決定者・runtime・対象と環境・保存の外部仮定と観測。

既存の Ensemble 直下の断片は、この骨組みの子と決定したものではありません。既存 Agent の外形・モデルと外部 mock も未接続です。旧 Flow と新しい Core は別で、現在の配置や集約 import は親子の詳細化を証明しません。[ADR 0102](../../../docs/adr/0102-uppermost-contract-structure.md)、[ADR 0103](../../../docs/adr/0103-core-seats-and-records.md)、[ADR 0104](../../../docs/adr/0104-serial-conversation-turns.md) は骨組みの判断履歴です。
