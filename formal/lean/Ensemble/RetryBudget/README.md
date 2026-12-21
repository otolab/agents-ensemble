# RetryBudget

[Ensemble の入口](../README.md) · [Lean の入口](../../README.md)

### 理想スライス：retry budget（#1093）

| ファイル | 役割 |
|---|---|
| [`Ensemble/RetryBudget/Interface.lean`](Interface.lean) | 自動 send の計上と独立した停止理由の将来上部条件 |
| [`Ensemble/RetryBudget/Example.lean`](Example.lean) | 例示 relation・有限履歴・負例と、任意 relation への条件付き帰結 `safetyOfBoundary` |
| [`Bridges/RetryBudget/ComparisonChecks.lean`](../../Bridges/RetryBudget/ComparisonChecks.lean) | 上部条件と下部 `InboxBudgetChecks` fixture の部分射影・有限比較・差の定理 |

外形と例は子による詳細化を示さない。比較には event・attempt・通知等の対応仮定があり、下部による置き換えや runtime 適合の証明ではない。再分類関係、DispatchRecovery view や既存 Flow との接続も未証明。各条件と比較範囲は [以下の説明](#retrybudget1093) と [対応表](../../BRIDGE.md#retry-budget-と-inbox-gate1105) を参照する。

| 対象の直接 import | 区分 |
|---|---|
| `Interface` → 標準ライブラリ | 上部外形。下部を import しない |
| `Example` → `Interface` | 外形の例と条件付き帰結 |
| `ComparisonChecks` → `Interface` | 比較する上部の条件 |
| `ComparisonChecks` → [`Packages/core/formal/conductor/transition-core/InboxBudgetChecks.lean`](../../Packages/core/formal/conductor/transition-core/InboxBudgetChecks.lean) | 下部 fixture への層間接続 |

この表は RetryBudget の直接依存に限る。上部内部の木と層間接続は区別し、Packages への参照自体を上部内部の階層飛び越しとは数えない。全域の import・循環・複数親の検査結果ではない。

## RetryBudget（#1093）

#1093 の自動 send budget と inbox 停止に関する上部条件。ADR 0088 / 0091 の**将来契約**であり、durable inbox は現行 runtime に未実装。閾値は抽象化し、ADR の目安3単位は停止規則の docstring と有限例に記す。既計上 attempt に後から未呼び出しの根拠が得られる場合は、禁止せず未決の再分類関係に渡す。通常分類と境界の非干渉、未決関係への前提を分け、全履歴の `Safety` はこれらの前提の下でのみ述べる。再分類を安全な回復と証明したものではなく、その関係が未呼び出し除外を支えることも未証明。[理想外形](Interface.lean)を満たす[例](Example.lean)はモデル内の有限履歴・負例であり、任意 relation に対する前提付き帰結 `safetyOfBoundary` も含む。実装との対応、通知受領、選択後の必須実行、保存方式や crash をまたぐ保持を示さない。[比較・検査](../../Bridges/RetryBudget/ComparisonChecks.lean)は下部 fixture との部分射影と有限比較であり、下部による置き換えの証明ではない。子による詳細化、既存 Flow・#855・下部との一般的な接続も未検証。
