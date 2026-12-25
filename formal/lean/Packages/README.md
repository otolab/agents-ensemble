# 下部の契約（索引）

> 契約ベースの三層の**下部**を置く。考え方は [方法論の入口](../../../docs/contract-layers/README.md)、置き場の判断は [ADR 0100](../../../docs/adr/0100-lean-lower-contracts-under-formal-lean.md)、命名とビルドは [作業規約](../CONVENTIONS.md) を正とする。

通常、下部の主モデルはソースモジュールごとに 1 つあり、本体のディレクトリ構造はリポジトリの `packages/` に対応する。補助ファイルは各パッケージの `formal/` に置く（[作業規約](../CONVENTIONS.md)）。#1207 は人の了承を得た新規設計の例外であり、対応するソース export はまだない。`packages/xxx/src/yyy/index.ts` に対する主モデルは、`xxx/src/yyy/` の下に置く。

ソースの側には、下部があることを示す印はない。**下の表にあるソースを変えるときは、対応する下部を確かめる。** 新規設計の仮の責務パスは、対応するソースがまだないことを別途明記する。

## 一覧

| ソースモジュール | 下部 | Lean のファイル |
|---|---|---|
| 対応 export なし（#1207 の新規設計。TS 配置は未決） | [`core/src/agent-harness/`](core/src/agent-harness/) | `Contract.lean`、`ContractChecks.lean`。`stepHarness` は Agent 進行と別寿命の試行・初回結果をつなぐ。仮の責務 path であり、実装との一致は未検証 |
| [`packages/operator-agent/src/index.ts`](../../../packages/operator-agent/src/index.ts) の send tool export（listen なし） | [`operator-agent/src/`](operator-agent/src/) | `Contract.lean`、`ContractChecks.lean`。一回送信と core 側の client transport の部分モデル。session/socket 解決規則・提供側処理・src 全体は含めない。有限比較・未裁定の問いは [Issue #1345](https://github.com/otolab/agents-ensemble/issues/1345)を参照。同期純粋コアの切出し済みではない |
| 実装前の仮の責務パス（ソースなし、将来の TS 配置は未決） | [`operator-agent/src/thread-storage/`](operator-agent/src/thread-storage/) | `Contract.lean`、`RunningRead.lean`、`OrderedWrites.lean`、`ContractChecks.lean` |
| [`packages/core/src/escalation/`](../../../packages/core/src/escalation/) の回答解釈 2 export | [`core/src/escalation/`](core/src/escalation/) | `Contract.lean`、`ContractChecks.lean`。入力・結果の直接制約と条件付きの約束を記述。直接制約の有限照合と、未記述の意味関係・旧観測・設計上の問いは[対応と検討事項](../Bridges/EscalationAnswer.md)を参照 |
| [`packages/core/src/session/`](../../../packages/core/src/session/) の公開 UDS server の通常メッセージ部分 | [`core/src/session/`](core/src/session/) | `Contract.lean`、`ContractChecks.lean`。#1344 の同期モデルと公開 UDS/callback 境界の限定比較。対応する同期 TS export はなく、コア切出し・直接照合は未完。実 queue・配送は未検証。入力・差・問いは [初回4例](https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906702491)・[結果待ちと切断](https://github.com/otolab/agents-ensemble/issues/1344#issuecomment-7906772929) |
| [`packages/core/src/permission/`](../../../packages/core/src/permission/) の policy 判定 export | [`core/src/permission/`](core/src/permission/) | `Contract.lean`、`ContractChecks.lean`。#1333 の印つき仮置きと13入力の有限検査。parse・pipeline・実操作は対象外。経過と問いは [Issue #1333](https://github.com/otolab/agents-ensemble/issues/1333)を参照 |
| [`packages/core/src/notes/`](../../../packages/core/src/notes/) | [`core/src/notes/`](core/src/notes/) | `Contract.lean`、`ContractChecks.lean`。単一 workspace・逐次操作の限定モデル。比較範囲と問いは [Issue #1350](https://github.com/otolab/agents-ensemble/issues/1350)を参照 |
| [`packages/core/src/profile/`](../../../packages/core/src/profile/) の静的読み込み | [`core/src/profile/`](core/src/profile/) | `Contract.lean`、`ContractChecks.lean`。名前選択から限定した定義検証・参照展開までの仮置き。同期 TS コアは未切出し、比較・未記述範囲は [Issue #1351](https://github.com/otolab/agents-ensemble/issues/1351)を参照 |
| [`packages/core/src/representation/`](../../../packages/core/src/representation/) の renderer 登録・解決 | [`core/src/representation/`](core/src/representation/) | `Contract.lean`、`ContractChecks.lean`。独立・既定 registry と代表イベントの有限比較。formatter・CLI・terminal escape の内部は未記述。経過と問いは [Issue #1349](https://github.com/otolab/agents-ensemble/issues/1349)を参照 |
| [`packages/core/src/conductor/transition-core/`](../../../packages/core/src/conductor/transition-core/) | [`core/src/conductor/transition-core/`](core/src/conductor/transition-core/) | `Contract.lean`、`ContractChecks.lean`。補助ファイルは [`core/formal/conductor/transition-core/`](core/formal/conductor/transition-core/)。TypedRestore は部分復元の組立候補、Checks は下部局所有限検査で、対応 TS export・実装との一致、上部比較・置換・runtime 適合は未確認。Checks の namespace は `ConductorTransitionContract.TypedRestoreChecks` |
| [`packages/operator-agent/src/dispatch/hold-transition-core/`](../../../packages/operator-agent/src/dispatch/hold-transition-core/) | [`operator-agent/src/dispatch/hold-transition-core/`](operator-agent/src/dispatch/hold-transition-core/) | `Contract.lean`、`ContractChecks.lean` |
| [`packages/operator-agent/src/dispatch/selection-transition-core/`](../../../packages/operator-agent/src/dispatch/selection-transition-core/) | [`operator-agent/src/dispatch/selection-transition-core/`](operator-agent/src/dispatch/selection-transition-core/) | `Contract.lean`、`ContractChecks.lean` |
| [`packages/operator-agent/src/watch/ack-transition-core/`](../../../packages/operator-agent/src/watch/ack-transition-core/) | [`operator-agent/src/watch/ack-transition-core/`](operator-agent/src/watch/ack-transition-core/) | `Contract.lean`、`ContractChecks.lean` |

## package 単位のモデルと受け皿

[core/formal/ConductorExecution.lean](core/formal/ConductorExecution.lean) と [ConductorExecutionChecks.lean](core/formal/ConductorExecutionChecks.lean) は lifecycle・決済の限定モデルと有限検査を保持する。旧 `Bridges.ConductorDispatchLifecycle` namespace と旧 module import は互換性のため維持している。queue とその有限検査は、これに依存する別 module [ConductorQueue.lean](core/formal/ConductorQueue.lean) / [ConductorQueueChecks.lean](core/formal/ConductorQueueChecks.lean) にある。公開 namespace `Bridges.ConductorQueue` と旧 module import は維持している。これら4 module は Lake roots に追加済み。

[operator-agent/formal/OperatorDispatch.lean](operator-agent/formal/OperatorDispatch.lean) と [OperatorDispatchChecks.lean](operator-agent/formal/OperatorDispatchChecks.lean) は operator-agent の queue・runner の限定モデルと局所有限検査を保持する。公開 namespace `Bridges.OperatorDispatch` と旧 module import shim を維持し、新2 module を Lake roots に追加した。[対応表](../Bridges/OperatorDispatch.md)は時点付きであり、runtime 全域の適合を示さない。Flow・具体履歴・具体射影に依存する固定例と有限探索 [ObservedLoss](../Bridges/Flow/ObservedLoss.lean) は、ObservedHistory と同じ Bridges/Flow に一体移設し、公開 namespace と旧 module import shim を維持する。

[operator-agent/formal/RuntimeComposition.lean](operator-agent/formal/RuntimeComposition.lean) は二主体の限定合成モデルを一体保持し、公開 namespace `Bridges.Composition` と旧 module import shim を維持する。[RuntimeCompositionChecks.lean](operator-agent/formal/RuntimeCompositionChecks.lean) は任意の合成状態における hold step の局所定理を置き、公開 namespace `Bridges.FairExecution` を維持する。両 module は Lake roots にあり、実装全域の適合や Flow 置換の充足性は示さない。[CompositionChecks](../Bridges/CompositionChecks.lean) は `Bridges.Composition` と `Bridges.RecoveryProjection` に依存し、モデルの任意状態定理・有限探索・fixture と Flow 観測の比較が混在する。ObservedHistory・StoppedRecovery・DelayedRetry・FairExecution・ReconnectExploration が利用するため、Flow のみや package 下部ではなく Bridges の現位置で一体保持する整理判断とした。[判断の経緯](../Bridges/PLACEMENT.md)を参照。将来の分割は新たな必要性と根拠を得た際の再判断である。

[operator-agent/formal/StoppedRecoveryActions.lean](operator-agent/formal/StoppedRecoveryActions.lean) は合成状態に適用する9種類の限定操作と、停止した operator 部分の保存を持つ。公開 namespace `Bridges.StoppedRecovery` を維持し、Lake roots に追加した。conductor 全体の不変や実装全操作への保証ではない。比較用の固定状態と限定観測は [Bridges の配置表](../Bridges/PLACEMENT.md) を参照。

[core/formal/conductor/transition-core/InterruptBudgetChecks.lean](core/formal/conductor/transition-core/InterruptBudgetChecks.lean) は既存 `interruptHeld` に人工入力を注入した14 guards と計上値 `chargedUnits` を保持し、Lake roots にある。これは下部モデルの有限検査であり、runtime 到達性や下部契約の一般保証ではない。旧公開名を保つため namespace `Bridges.DispatchRecoveryBudgetChecks` を維持する個別互換措置であり、新しい一般規約ではない。[旧比較](../Bridges/DispatchRecovery/ComparisonChecks.lean)から import して辿れるが、上部 view は別構成で、private 値の直接共有や上下対応証明はない。

[core/formal/ConductorTrace.lean](core/formal/ConductorTrace.lean) は下部と TS の有限 fixture を照合する JSON runner。[TraceIdentity](core/formal/ConductorTrace/TraceIdentity.lean)、[InboxBudgetTrace](core/formal/ConductorTrace/InboxBudgetTrace.lean)、[ComposedInboxExample](core/formal/ConductorTrace/ComposedInboxExample.lean) は別の補助 module で、4本とも Lake roots にある。旧 `Bridges.Oracle` namespace、旧4入口、`conductorTrace` executable を維持し、旧 Composed source の `#eval` も残す。照合は全 runtime 同値ではない。[配置判断](../Bridges/PLACEMENT.md)を参照。

## 足すとき

1. ソースと同じ path のディレクトリを、ここに作る。
2. `Contract.lean` と `ContractChecks.lean` を置く。
3. [`../lakefile.toml`](../lakefile.toml) の `Packages` library の `roots` に、module 名を足す。
4. 上の表に 1 行足す。
