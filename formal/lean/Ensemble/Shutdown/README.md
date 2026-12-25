# Shutdown

[Ensemble の入口](../README.md) · [Lean の入口](../../README.md)

### 理想スライス：shutdown と dispatch（#1073）

| ファイル | 役割 |
|---|---|
| [`Ensemble/Shutdown/Interface.lean`](Interface.lean) | 一 attempt に関する独立した理想の条件 |
| [`Ensemble/Shutdown/Example.lean`](Example.lean) | 条件を満たす例示 relation、有限履歴と帰結 |

外形と充足例はあるが、子モジュールによる詳細化と下層による置き換えは未接続。例示 relation は下層モデルではない。範囲と既存 Flow・runtime との未接続は [以下の説明](#shutdown1073) を参照する。

## Shutdown（#1073）

#1073 の shutdown と dispatch に関する[理想外形](Interface.lean)。既存の旧 Flow の性質を変更せず関心事を分けたスライスで、選択と実開始、要求と判断の根拠、遅延結果の観測と反映を区別する。新規開始禁止の境界は未決。[例示 relation・有限履歴・負例](Example.lean)は外形を満たす例であり、下層モデルではない。子モジュールによる詳細化と下層による置き換えは未接続で、実装の適合や `RecoveryPossible` の成立も示さない。既存 Flow、下層、runtime との接続も未検証。process 終了・owned resource teardown は既存 ADR に従う。
