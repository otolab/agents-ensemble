# AssistantIngest

[OperatorAgent の入口](../README.md) · [Lean の入口](../../README.md)

### 上層の具体設計モデル：assistant の取込み（#1220）

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/AssistantIngest/Model.lean`](Model.lean) | 具体操作と性質が混在するモデル。独立外形は未分離 |
| [`OperatorAgent/AssistantIngest/Proof.lean`](Proof.lean) | モデル上の4定理の証明であり、子による詳細化ではない |
| [`OperatorAgent/AssistantIngest/Example.lean`](Example.lean) | 51 guard の有限例と、4定理の公理依存の出力。公理集合の機械的ゲートではない |

AssistantIO の子ではなく兄弟位置。Model は IO の投稿表現、`resolve` と derive された `BEq Post` を再利用するが、型だけの共有でも遷移の組み立てでもない。両モデルの `posts` は別 view であり同一スレッドの接続は未証明。実保存・実行層への適合も未証明。詳細は [以下の説明](#assistant-の取込み1220) と [対応表](../../Bridges/ThreadDialogue.md#assistant-の入出力1220)。

## assistant の取込み（#1220）

[`AssistantIngest/Model.lean`](Model.lean) は上層の具体操作と性質を含み、独立外形は未分離。[`Proof.lean`](Proof.lean) はモデル上の性質で子による詳細化ではなく、[`Example.lean`](Example.lean) は有限例と4定理の公理依存の出力（公理集合の機械的ゲートではない）を含む。AssistantIO の子ではなく兄弟位置に置き、投稿表現と `resolve`、derive された `BEq Post` を再利用する。型だけの共有ではなく、両モデルの遷移の組み立てを証明するものでもない。両 view の `posts` が同一スレッドを表す接続も未証明。3ファイルは、単一取込み制御の下で、保存された計画に対する部分保存・再開・全 payload 照合・ack 条件を表す。全報告の記録・最終配送は保証せず、計画と完了根拠は回収しない。書込みエラーから assistant の判断、未保存部分の計画更新と保存へ進む有限例を置く。既保存投稿と報告を保ち、移動した投稿への ref が残る更新は拒否する。結果の archive 競合は元スレッドの reopen と保存を別段で表す。いずれも実操作の成功や判断の発生を保証しない。下層・実行層の接点は [ThreadDialogue.md](../../Bridges/ThreadDialogue.md#assistant-の入出力1220) を参照。
