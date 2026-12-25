# AssistantIO

[OperatorAgent の入口](../README.md) · [Lean の入口](../../README.md)

### 上層の具体設計モデル：assistant の入出力（#1220）

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/AssistantIO/Model.lean`](Model.lean) | 具体 `advance` と、それに直接依存する性質 |
| [`OperatorAgent/AssistantIO/Proof.lean`](Proof.lean) | 具体モデル上の性質の証明 |
| [`OperatorAgent/AssistantIO/Example.lean`](Example.lean) | 同じモデルの有限履歴と公理出力 |

独立した外形は未分離で、Proof は子による詳細化ではない。実保存・通知・実行層との接続も未証明。範囲は [上層スライスの読み方](README.md#assistant-の入出力1220) と [対応表](../../Bridges/ThreadDialogue.md#assistant-の入出力1220) を参照する。

## assistant の入出力（#1220）

[`AssistantIO/Model.lean`](Model.lean)、[`Proof.lean`](Proof.lean)、[`Example.lean`](Example.lean) は、thread ID の通知・本文再読、operator 候補優先、Agent の直列送信、OQ の直接参照、conductor 送信の attempt と結果を表す。Model は具体 `advance` とそれに依存する性質を含み、独立外形は未分離。Proof はこのモデル上の性質で、子による詳細化ではない。結果未記録と unknown を分け、保存失敗と送信 retry を混同しない。有限例はモデル内の経路であり、実際の保存・通知・送信の保証ではない。
