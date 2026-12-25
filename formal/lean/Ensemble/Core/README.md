# Ensemble Core の骨組み

[Ensemble の入口](../README.md) · [Lean の入口](../../README.md)

作業の場の独立した外形と、その内側の席・記録・配線の置き場です。配線の詳細や親への証明はまだありません。

| ファイル | 役割 |
|---|---|
| [Interface.lean](Interface.lean) | 作業の場の独立した外形の置き場 |
| [Seat.lean](Seat.lean) | 席・ロール・つなぎの骨組み |
| [Record.lean](Record.lean) | 場の記録の骨組み |
| [Wiring.lean](Wiring.lean) | コアの子と配線、6操作の責務の骨組み |
| [Wiring/InputDelivery.lean](Wiring/InputDelivery.lean) / [InputDeliveryChecks.lean](Wiring/InputDeliveryChecks.lean) | 属性に基づく入力配送の外形の初稿と有限例。詳細化・置き換え・実装適合は未接続 |
| [NormalShutdownResume.lean](NormalShutdownResume.lean) | 正常停止・次回再開の所有資源・席・記録の限定した組。独立親への配線と未接続は[説明](../NormalShutdownResume/README.md) |

[入力配送の説明](Wiring/README.md)と[配置候補](PLACEMENT-CANDIDATES.md)を参照。旧 [Flow/Core.lean](../Flow/Core.lean) は旧 dispatch view の型・実行基盤であり、この外形の置き場とは別です。
