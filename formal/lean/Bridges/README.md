# Bridges：上部と下部の置換・接続

[Lean の入口](../README.md) · [三層の方法論](../../../docs/contract-layers.md)

中間では、上部のモジュールを下部の実体で置換・接続できる範囲を扱います。[上下・実装の対応表](../BRIDGE.md) は未接続も記録します。ここには歴史的に異なる責務の資産も残り、すべてが中間という意味ではありません。

[#1298 の配置表](PLACEMENT.md) は既存資産と責務別の候補を示します。受け皿はコメントのみで、定義・証明の整理は [#1299](https://github.com/otolab/agents-ensemble/issues/1299) に残っています。配置表は移動・置換・runtime 適合の完了を示しません。

## 関連文書

[Composition](Composition.md) · [OperatorDispatch](OperatorDispatch.md) · [ThreadDialogue](ThreadDialogue.md) · [DispatchMigration](DispatchMigration.md) · [ConductorCore](ConductorCore.md) · [有限 trace 照合](../TRACE-COMPARISON.md)

### Bridges の現行資産（中間と混在物）

以下は現在のファイル配置であり、全てが中間という分類ではない。役割別の所属と未充填受け皿は [配置表](PLACEMENT.md) を参照。`Bridges.lean` は比較・合成・射影と検査を集約する。Oracle は下部と TS の有限照合であり、実行ファイルは別 target。旧 `Ensemble.Bridges.*` は移動対象に限り `Bridges.*`、旧 `Ensemble.ToBe.ConductorCore` / `ConductorRestore` と比較 Checks は `Bridges` 下へ改名した。Session は旧 `Ensemble.Flow.AgentSession[Checks]` から `External.Runtime.AgentSession[Checks]`、Pi 比較 Checks は旧 `Ensemble.Agent.Pi.Checks` から `Bridges.PiAgentChecks` に移した。Oracle の旧 namespace `ConductorTrace` / `InboxBudgetTrace` / `TraceIdentity` / `ComposedInboxExample` はそれぞれ `Bridges.Oracle` 下に移した。局所検査の旧 `Ensemble.Bridges.TypedRestoreChecks` は `ConductorTransitionContract.TypedRestoreChecks` とした。旧名・module の互換 shim はない。

各資産の責務・利用範囲は上記の配置表を参照。`Oracle/ConductorTrace.lean` は有限 trace 照合の executable（`conductorTrace`）で、`Oracle/InboxBudgetTrace.lean` が inbox gate・budget の fixture を変換する。`ConductorComparisonAxioms.lean` は公理監査で、通常 import はしない。Pi の観測・時点付き記録の実供給は未接続。

[BoundaryWireRoundTrip.lean](../BoundaryWireRoundTrip.lean) は wire 往復の fixture test、[fixtures/](../fixtures/) は照合の共有 fixture。
