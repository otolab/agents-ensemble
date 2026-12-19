# WatchAck

[Ensemble の入口](../README.md) · [Lean の入口](../../README.md)

### 三層の試行：1 report の send 後の ack（#1228）

| ファイル | 役割 |
|---|---|
| [`ContractTypes.lean`](../../ContractTypes.lean) | 外形で共有する値の型 |
| [`External/Runtime/Prompt/Interface.lean`](../../External/Runtime/Prompt/Interface.lean) / [`Example.lean`](../../External/Runtime/Prompt/Example.lean) | 外部 runtime の成功時の記録保証と充足例。namespace は `Agent.Prompt` のまま |
| [`Ensemble/WatchAck/Interface.lean`](Interface.lean) | 独立した親の理想外形 |
| [`Send/Interface.lean`](Send/Interface.lean) / [`Ack/Interface.lean`](Ack/Interface.lean) | 子の外形 |
| [`Composition.lean`](Composition.lean) | 親の配線と理想への詳細化 |
| [`Ack/Replacement.lean`](Ack/Replacement.lean) / [`Concrete.lean`](Concrete.lean) | 下部 ack による置き換えと具体的な親の証明 |
| [`Checks.lean`](Checks.lean) / [`Axioms.lean`](Axioms.lean) | 有限例と公理確認。後者は通常 import しない |

範囲・条件・実 runner との未接続は [BRIDGE](../../BRIDGE.md#1-report-の-send-後の-ack1228)。既存 `Flow/` 等の分け直しは #1230。
