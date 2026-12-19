# Lean 形式モデル（索引）

> Lean 形式モデルの索引。既存の dispatch フローと operator-agent の新構造などを扱う。リンクと一行の説明だけを置き、説明は各文書に書く。

## 文書

| 文書 | 内容 |
|---|---|
| [CONVENTIONS.md](CONVENTIONS.md) | 作業規約。置き場、命名、記述と検証、ビルド、lean-lsp-mcp |
| [INVENTORY.md](INVENTORY.md) | 棚卸し。各ファイルを、いつ、どの方針で書いたか |
| [BRIDGE.md](BRIDGE.md) | 上部・下部・実装の対応表と未接続 |
| [Bridges/PLACEMENT.md](Bridges/PLACEMENT.md) | Bridges 全資産の責務・元定義・未充填受け皿と後続整理 |
| [TRACE-COMPARISON.md](TRACE-COMPARISON.md) | TS と下部契約の有限 trace 照合。手順、範囲、ズレ |
| [Packages/README.md](Packages/README.md) | 下部の索引。ソースモジュールとの対応 |
| [Ensemble/Core/PLACEMENT-CANDIDATES.md](Ensemble/Core/PLACEMENT-CANDIDATES.md) | 既存断片の席・記録・配線などへの行き先候補と未定 |
| [Ensemble/Core/Wiring/README.md](Ensemble/Core/Wiring/README.md) | 席への入力を属性とその合成から扱う外形の初稿・未決 |
| [Ensemble/Flow/README.md](Ensemble/Flow/README.md) | 上部スライスの読み方 |
| [Ensemble/Flow/BatchRecovery.md](Ensemble/Flow/BatchRecovery.md) | unknown-only の再起動後 batch recovery の抽象契約 |
| [Bridges/Composition.md](Bridges/Composition.md) | 合成モデルと TS 関数の対応、抽象化、未判定の性質 |
| [Bridges/OperatorDispatch.md](Bridges/OperatorDispatch.md) | operator-agent の限定実行モデル |
| [Bridges/ThreadDialogue.md](Bridges/ThreadDialogue.md) | operator-agent の二者とスレッドの上部草案・既存機能の対応と未接続 |
| [Bridges/DispatchMigration.md](Bridges/DispatchMigration.md) | dispatch モデルの移行記録と未接続 |
| [Bridges/ConductorCore.md](Bridges/ConductorCore.md) | conductor core の草案と Flow 性質の対応 |

リポジトリ側の文書：

| 文書 | 内容 |
|---|---|
| [docs/contract-layers.md](../../docs/contract-layers.md) | 三層の方法論 |
| [スキル contract-layers](../../.agents/skills/contract-layers/SKILL.md) | 三層の位置づけと、作業ごとの進め方 |
| [ADR 0086](../../docs/adr/0086-lean-formal-model-for-dispatch-flow.md) | 形式モデルの導入 |
| [ADR 0092](../../docs/adr/0092-contract-based-three-layer-formalization.md) | 三層の導入、下部の命名 |
| [ADR 0100](../../docs/adr/0100-lean-lower-contracts-under-formal-lean.md) | 下部の置き場 |
| [ADR 0102](../../docs/adr/0102-uppermost-contract-structure.md) | 上部の最上部と作業の場の構造案 |
| [ADR 0103](../../docs/adr/0103-core-seats-and-records.md) | コアの席・場の記録・配線の構造案 |
| [ADR 0104](../../docs/adr/0104-serial-conversation-turns.md) | 一会話一ターンの呼出し境界 |
| [ADR 0105](../../docs/adr/0105-operator-agent-uppermost-structure.md) | operator-agent の入口・二会話・共通ハーネスの構造案 |

## 構成と役割

上部・中間・下部の三層に分ける。下部は、モジュールごとに実態に合わせた記述の 1 本だけを置く。

時期は、三層の方式を決めた時点（ADR 0092）の前か後か。詳細は [INVENTORY.md](INVENTORY.md)。

### 上部の最上部：構造の骨組み（#1248）

| ファイル | 役割 |
|---|---|
| [`Ensemble/Interface.lean`](Ensemble/Interface.lean) | 最上部の独立した外形と仮定・保証の置き場 |
| [`Ensemble/Wiring.lean`](Ensemble/Wiring.lean) | 入口とコアの組・配線・未接続の置き場。配線の詳細と証明はない |
| [`Ensemble/Commands/`](Ensemble/Commands/) | 4群に分けたサブコマンド外形の仮置き場。群の契約階層は未決 |
| [`Ensemble/Communication/`](Ensemble/Communication/) | 場の制御口と secret の受け渡し口の仮置き場。通信口の外形文面は未決 |
| [`Ensemble/Core/Interface.lean`](Ensemble/Core/Interface.lean) | 作業の場の独立した外形の置き場 |
| [`Ensemble/Core/Seat.lean`](Ensemble/Core/Seat.lean) | 席・ロール・つなぎの骨組み |
| [`Ensemble/Core/Record.lean`](Ensemble/Core/Record.lean) | 場の記録の骨組み |
| [`Ensemble/Core/Wiring.lean`](Ensemble/Core/Wiring.lean) | コアの子と配線、6操作の責務の骨組み |
| [`Ensemble/Core/Wiring/InputDelivery.lean`](Ensemble/Core/Wiring/InputDelivery.lean) / [`InputDeliveryChecks.lean`](Ensemble/Core/Wiring/InputDeliveryChecks.lean) | 属性に基づく入力配送の外形の初稿と有限例。詳細化・置き換え・実装適合は未接続 |
| [`External/`](External/) | 意思決定者・runtime・対象と環境・保存の外部モックの置き場 |
| [`External/Runtime/AgentBoundary.lean`](External/Runtime/AgentBoundary.lean) | 採用する外部 Agent の prompt 成功・応答観測・abort・論理永続列・注入契約と旧観測候補。Pi の一般適合は未証明（#1210） |

既存の `Ensemble/` 直下の断片は、この木の子と決定したものではない。既存 Agent の外形・モデルと新しい外部モックも未接続。旧 `Flow/Core.lean` は旧 dispatch view の型・実行基盤で、作業の場の外形の置き場 `Ensemble/Core/Interface.lean` とは別である。配置案と対象外は [ADR 0102](../../docs/adr/0102-uppermost-contract-structure.md) を参照。

### operator-agent の最上部：構造の骨組み（#1277）

`OperatorAgent` は Ensemble Core の席・配線を import しない独立 library。`OperatorAgent.lean` が入口と本体の骨組み、および既存モデルの例を集約 import する。集約は本体への接続ではない。既存 ThreadDialogue・AssistantIO・AssistantIngest は具体設計と性質を持つ。骨組みとの実配線・関係の証明、実 runtime 適合は示していない。

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/Interface.lean`](OperatorAgent/Interface.lean) | システムの独立した最上部外形の置き場 |
| [`OperatorAgent/Entry/Human.lean`](OperatorAgent/Entry/Human.lean) | 人の起動・対話・明示操作の入口の置き場 |
| [`OperatorAgent/Core/Interface.lean`](OperatorAgent/Core/Interface.lean) | 本体の独立した外形の置き場 |
| [`OperatorAgent/Core/Wiring.lean`](OperatorAgent/Core/Wiring.lean) | 二 instance・役割別接続・共有媒体・外部相手の置き場 |
| [`OperatorAgent/Harness/Interface.lean`](OperatorAgent/Harness/Interface.lean) | 共通ハーネスの入力・予定操作・観測・対象固定の型と仮定／保証の置き場 |
| [`OperatorAgent/Thread/Interface.lean`](OperatorAgent/Thread/Interface.lean) | 共有スレッドの外形の置き場 |
| [`OperatorAgent/Wiring.lean`](OperatorAgent/Wiring.lean) | 最上部の入口と本体の配線の置き場 |

既存 External の import は仮定の参照であり、既存 Agent 契約・実物との接続を意味しない。仮定の内容、参照の寿命、外部からの観測供給、実際の二会話の独立性はこの骨組みでは形式化していない。

### 三層の試行：1 report の send 後の ack（#1228）

| ファイル | 役割 |
|---|---|
| [`ContractTypes.lean`](ContractTypes.lean) | 外形で共有する値の型 |
| [`External/Runtime/Prompt/Interface.lean`](External/Runtime/Prompt/Interface.lean) / [`Example.lean`](External/Runtime/Prompt/Example.lean) | 外部 runtime の成功時の記録保証と充足例。namespace は `Agent.Prompt` のまま |
| [`Ensemble/WatchAck/Interface.lean`](Ensemble/WatchAck/Interface.lean) | 独立した親の理想外形 |
| [`Send/Interface.lean`](Ensemble/WatchAck/Send/Interface.lean) / [`Ack/Interface.lean`](Ensemble/WatchAck/Ack/Interface.lean) | 子の外形 |
| [`Composition.lean`](Ensemble/WatchAck/Composition.lean) | 親の配線と理想への詳細化 |
| [`Ack/Replacement.lean`](Ensemble/WatchAck/Ack/Replacement.lean) / [`Concrete.lean`](Ensemble/WatchAck/Concrete.lean) | 下部 ack による置き換えと具体的な親の証明 |
| [`Checks.lean`](Ensemble/WatchAck/Checks.lean) / [`Axioms.lean`](Ensemble/WatchAck/Axioms.lean) | 有限例と公理確認。後者は通常 import しない |

範囲・条件・実 runner との未接続は [BRIDGE](BRIDGE.md#1-report-の-send-後の-ack1228)。既存 `Flow/` 等の分け直しは #1230。

### 理想スライス：retry budget（#1093）

| ファイル | 役割 |
|---|---|
| [`Ensemble/RetryBudget/Interface.lean`](Ensemble/RetryBudget/Interface.lean) | 自動 send の計上と独立した停止理由の将来上部条件 |
| [`Ensemble/RetryBudget/Example.lean`](Ensemble/RetryBudget/Example.lean) | 例示 relation・有限履歴・負例と、任意 relation への条件付き帰結 `safetyOfBoundary` |
| [`Bridges/RetryBudget/ComparisonChecks.lean`](Bridges/RetryBudget/ComparisonChecks.lean) | 上部条件と下部 `InboxBudgetChecks` fixture の部分射影・有限比較・差の定理 |

外形と例は子による詳細化を示さない。比較には event・attempt・通知等の対応仮定があり、下部による置き換えや runtime 適合の証明ではない。再分類関係、DispatchRecovery view や既存 Flow との接続も未証明。各条件と比較範囲は [スライスの読み方](Ensemble/Flow/README.md#retrybudget1093) と [対応表](BRIDGE.md#retry-budget-と-inbox-gate1105) を参照する。

| 対象の直接 import | 区分 |
|---|---|
| `Interface` → 標準ライブラリ | 上部外形。下部を import しない |
| `Example` → `Interface` | 外形の例と条件付き帰結 |
| `ComparisonChecks` → `Interface` | 比較する上部の条件 |
| `ComparisonChecks` → [`Packages/core/formal/conductor/transition-core/InboxBudgetChecks.lean`](Packages/core/formal/conductor/transition-core/InboxBudgetChecks.lean) | 下部 fixture への層間接続 |

この表は RetryBudget の直接依存に限る。上部内部の木と層間接続は区別し、Packages への参照自体を上部内部の階層飛び越しとは数えない。全域の import・循環・複数親の検査結果ではない。

### 理想スライス：dispatch の reconnect と中断（#1117・#1180）

| ファイル | 役割 |
|---|---|
| [`Ensemble/DispatchRecovery/Interface.lean`](Ensemble/DispatchRecovery/Interface.lean) | reconnect・照合済み取消・budget 訂正等の条件と、外形から導く任意 relation の帰結 |
| [`Ensemble/DispatchRecovery/Example.lean`](Ensemble/DispatchRecovery/Example.lean) | 一段の例示 relation と有限例・負例、任意 relation に前提を置く例 |
| [`Bridges/DispatchRecovery/ComparisonChecks.lean`](Bridges/DispatchRecovery/ComparisonChecks.lean) | 下部局所検査、部分射影・owner 根拠の対応候補、上部条件との有限比較 |

比較は下部 fixture の有限入力・人工状態を含み、lease・trigger・因果の照合や全 View・全遷移の置き換え、runtime 到達を示さない。子による詳細化、RetryBudget や旧 Flow との view の接続は未証明。条件と範囲は [スライスの読み方](Ensemble/Flow/README.md) と [対応表](BRIDGE.md) を参照する。

| 対象の直接 import | 区分 |
|---|---|
| `Interface` → `Ensemble.Vocabulary` | 上部外形が使う共有型 |
| `Example` → `Interface` | 外形の例と条件付き帰結 |
| `ComparisonChecks` → `Interface` | 比較する上部条件 |
| `ComparisonChecks` → [`Packages/core/src/conductor/transition-core/ContractChecks.lean`](Packages/core/src/conductor/transition-core/ContractChecks.lean) | 下部 fixture への層間接続 |

この表は DispatchRecovery の直接依存に限り、全域の import・循環・複数親の検査結果ではない。Packages の辺は上部内部の木の辺と区別する。

### 理想スライス：shutdown と dispatch（#1073）

| ファイル | 役割 |
|---|---|
| [`Ensemble/Shutdown/Interface.lean`](Ensemble/Shutdown/Interface.lean) | 一 attempt に関する独立した理想の条件 |
| [`Ensemble/Shutdown/Example.lean`](Ensemble/Shutdown/Example.lean) | 条件を満たす例示 relation、有限履歴と帰結 |

外形と充足例はあるが、子モジュールによる詳細化と下部による置き換えは未接続。例示 relation は下部モデルではない。範囲と既存 Flow・runtime との未接続は [上部スライスの読み方](Ensemble/Flow/README.md) を参照する。

### 理想スライス：Issue session の停止と再開（#1031）

| ファイル | 役割 |
|---|---|
| [`Ensemble/SessionResume/Interface.lean`](Ensemble/SessionResume/Interface.lean) | 停止・再開に関する独立した理想の条件と条件付き回収可能性 |
| [`Ensemble/SessionResume/Example.lean`](Ensemble/SessionResume/Example.lean) | 充足例、有限 witness と任意 relation に関する条件付き帰結 |

外形と充足例はあるが、子モジュールによる詳細化と下部による置き換えは未接続。例示 relation は下部モデルではない。保存・runtime の適合は未検証。範囲と既存 Flow との未接続は [上部スライスの読み方](Ensemble/Flow/README.md) を参照する。

### 上部の具体設計モデル：assistant の入出力（#1220）

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/AssistantIO/Model.lean`](OperatorAgent/AssistantIO/Model.lean) | 具体 `advance` と、それに直接依存する性質 |
| [`OperatorAgent/AssistantIO/Proof.lean`](OperatorAgent/AssistantIO/Proof.lean) | 具体モデル上の性質の証明 |
| [`OperatorAgent/AssistantIO/Example.lean`](OperatorAgent/AssistantIO/Example.lean) | 同じモデルの有限履歴と公理出力 |

独立した外形は未分離で、Proof は子による詳細化ではない。実保存・通知・実行層との接続も未証明。範囲は [上部スライスの読み方](Ensemble/Flow/README.md#assistant-の入出力1220) と [対応表](Bridges/ThreadDialogue.md#assistant-の入出力1220) を参照する。

### 上部の具体設計モデル：assistant の取込み（#1220）

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/AssistantIngest/Model.lean`](OperatorAgent/AssistantIngest/Model.lean) | 具体操作と性質が混在するモデル。独立外形は未分離 |
| [`OperatorAgent/AssistantIngest/Proof.lean`](OperatorAgent/AssistantIngest/Proof.lean) | モデル上の4定理の証明であり、子による詳細化ではない |
| [`OperatorAgent/AssistantIngest/Example.lean`](OperatorAgent/AssistantIngest/Example.lean) | 51 guard の有限例と、4定理の公理依存の出力。公理集合の機械的ゲートではない |

AssistantIO の子ではなく兄弟位置。Model は IO の投稿表現、`resolve` と derive された `BEq Post` を再利用するが、型だけの共有でも遷移の組み立てでもない。両モデルの `posts` は別 view であり同一スレッドの接続は未証明。実保存・実行層への適合も未証明。詳細は [上部スライス](Ensemble/Flow/README.md#assistant-の入出力1220) と [対応表](Bridges/ThreadDialogue.md#assistant-の入出力1220)。

### 上部の具体設計モデル：スレッドを介した対話（#1188）

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/ThreadDialogue/Model.lean`](OperatorAgent/ThreadDialogue/Model.lean) | 共有 view の具体 `Enabled` / `next` / `Step` / `Run` と性質。独立外形は未分離 |
| [`OperatorAgent/ThreadDialogue/Examples.lean`](OperatorAgent/ThreadDialogue/Examples.lean) | モデル上の一般定理・有限 witness・`Decidable Enabled` instance の混在 |
| [`OperatorAgent/ThreadDialogue/Agents.lean`](OperatorAgent/ThreadDialogue/Agents.lean) | 基底を再利用する二者の観測文脈の具体モデルと性質。外部 Agent 側との対応は未決 |
| [`OperatorAgent/ThreadDialogue/AgentsExamples.lean`](OperatorAgent/ThreadDialogue/AgentsExamples.lean) | 観測モデル上の一般定理・有限 witness・判定 instance の混在 |
| [`OperatorAgent/ThreadDialogue/Read.lean`](OperatorAgent/ThreadDialogue/Read.lean) / [`ReadChecks.lean`](OperatorAgent/ThreadDialogue/ReadChecks.lean) | operator の投稿単位の既読、best effort の保存・再開と有限例・判定 instance |
| [`OperatorAgent/ThreadDialogue/Sync.lean`](OperatorAgent/ThreadDialogue/Sync.lean) | 既存成功遷移を再利用する同期保存の上部 slice・有限例 |
| [`OperatorAgent/ThreadDialogue/Axioms.lean`](OperatorAgent/ThreadDialogue/Axioms.lean) | 基底42定理・Agents 4定理の公理出力。通常入口・Lean CI では個別実行しない |

Agents・Read・Sync は基底モデルを再利用するが、基底の子による詳細化ではない。Agents の外部 Agent 側への所属は未決。AgentsExamples・ReadChecks・Sync は基底 Examples の fixture や判定 instance も利用する。Sync の Read import は明示的な Read 宣言の参照がないが、暗黙の効果は未検証で保持している。Read / Sync の合成、外部 Agent 適合・下部置換・runtime 適合は未証明。詳細は [上部スライス](Ensemble/Flow/README.md#スレッドを介した対話1188-草案) と [静的対応](Bridges/ThreadDialogue.md)。

### 共有：`Ensemble/Vocabulary.lean`、`Ensemble/Shared/`

| ファイル | 役割 | Issue |
|---|---|---|
| `Ensemble/Vocabulary.lean` | 上下で使う ID・項目・結果・batch の型 | #1125 |
| `Ensemble/Shared/BatchLedger.lean` | batch 台帳の述語・純粋な更新・局所補題 | #1125 |

上部と草案から共有 vocabulary / 台帳 helper を利用する。

### 上部・外部：`Ensemble/Flow/` と Agent session

Agent Boundary / Session は旧 dispatch Flow とは別の関心事。旧 Flow の条件・具体 relation・直接利用元の証明と仮定、未接続の読み方は [上部スライスの索引](Ensemble/Flow/README.md#旧-flow-と-batch-recovery) を参照。

| ファイル | 役割 | 時期 | Issue |
|---|---|---|---|
| `External/Runtime/AgentSession.lean` / `AgentSessionChecks.lean` | 外部 Agent の履歴・再開の内部モデルと有限例・定理。`PromptHistorySpec` は `AgentBoundary.PromptSpec` を使う | 後 | #1213 |
| `Core.lean` / `RecoveryEligibility.lean` / `Properties.lean` | 旧 Flow view の型・実行基盤、選択と公平性の前提、任意 relation に課す性質の文面 | 前 | #854 #855 #1126 |
| `ItemObservations.lean` / `ItemObservationExamples.lean` | 旧 Core view 上の項目観測と attempt 完了記録の一段条件・例。Core 段で配置を検討 | 後 | #1163 |
| `ItemObservationAxioms.lean` | 上の20定理の公理出力。通常入口・Lean CI では個別実行しない | 後 | #1163 |
| `BatchRecovery.lean` | batch recovery（ADR 0088 §4）の relation と coverage。再起動 recovery の source は unknown のみで、reconnect / interrupt の経路は対象外。説明は [BatchRecovery.md](Ensemble/Flow/BatchRecovery.md) | 前 | #918 #1126 |
| `BatchRecoveryExamples.lean` | `BatchRecovery` の有限例・負例 | 前 | #918 #1126 |
| `BatchRecoveryAxioms.lean` | 上の公理確認。`Ensemble.lean` から読まない | 前 | #918 |

### 外部接続モデル：`Ensemble/Agent/`

| ファイル | 役割 | Issue |
|---|---|---|
| `Ensemble/Agent/Pi/Contract.lean` / `Bridges/PiAgentChecks.lean` | Pi 1.6.1 AgentSession の外部観測モデルと比較・有限例。観測モデル本体の最終所属は未決。adapter は対象外。TS 同期コアの下部ではなく、実装適合を証明しない。根拠と未接続は [BRIDGE](BRIDGE.md#pi-との接続面1210) | #1210 |

### Bridges の現行資産（中間と混在物）

以下は現在のファイル配置であり、全てが中間という分類ではない。役割別の所属と未充填受け皿は [配置表](Bridges/PLACEMENT.md) を参照。`Bridges.lean` は比較・合成・射影と検査を集約する。Oracle は下部と TS の有限照合であり、実行ファイルは別 target。旧 `Ensemble.Bridges.*` は移動対象に限り `Bridges.*`、旧 `Ensemble.ToBe.ConductorCore` / `ConductorRestore` と比較 Checks は `Bridges` 下へ改名した。Session は旧 `Ensemble.Flow.AgentSession[Checks]` から `External.Runtime.AgentSession[Checks]`、Pi 比較 Checks は旧 `Ensemble.Agent.Pi.Checks` から `Bridges.PiAgentChecks` に移した。Oracle の旧 namespace `ConductorTrace` / `InboxBudgetTrace` / `TraceIdentity` / `ComposedInboxExample` はそれぞれ `Bridges.Oracle` 下に移した。局所検査の旧 `Ensemble.Bridges.TypedRestoreChecks` は `ConductorTransitionContract.TypedRestoreChecks` とした。これらの旧名・module の互換 shim はない。一方、#1299 の ObservedHistory 4本、ConductorDispatchLifecycle 2本、ConductorQueue 2本は旧 `Bridges.*` module を import shim として残している。

| ファイル | 役割 | Issue |
|---|---|---|
| [BRIDGE.md](BRIDGE.md) | 上部・下部・実装の対応表と未接続 | #955 |
| `Bridges/PiAgent.lean` | Pi 外部観測から旧 Q0–Q2 view への部分射影と採用仕様用の試行構築。観測・時点付き記録の実供給は未接続 | #1210 |
| [TRACE-COMPARISON.md](TRACE-COMPARISON.md) | TS と下部の有限 trace 照合の記録 | #899 #1030 |
| [Bridges/ConductorCore.md](Bridges/ConductorCore.md) | conductor core の現行構成・承認済み変更 | #897 #1127 |
| `Bridges/Oracle/ConductorTrace.lean` | trace 照合の executable（`conductorTrace`） | #899 |
| `Bridges/Oracle/InboxBudgetTrace.lean` | inbox gate と budget の fixture 変換。上の executable が読む | #1105 |
| `Bridges/ConductorComparison.lean` / `ConductorRestoreComparison.lean` / `ConductorRestoreCandidates.lean` | 明示入力による Flow 比較と旧 snapshot 純粋候補。正規実行や外部成功ではない | #1127 |
| `Bridges/Conductor{Availability,Stop}ComparisonChecks.lean` | 正規値を渡す比較候補の保持と固定例 | #1127 |
| `Bridges/ConductorComparisonAxioms.lean` | 比較・正規局所定理の公理監査。通常 import はしない | #1127 |
| `Packages/core/formal/ConductorExecution.lean` / `ConductorExecutionChecks.lean` | lifecycle・決済の限定モデルと有限検査。公開 namespace は `Bridges.ConductorDispatchLifecycle`、旧2 module は import shim | #1130 #1299 |
| `Packages/core/formal/ConductorQueue.lean` / `ConductorQueueChecks.lean` | lifecycle に依存する queue・選択の限定モデルと有限検査。公開 namespace は `Bridges.ConductorQueue`、旧2 module は import shim | #1130 #1299 |
| `Bridges/OperatorDispatch.lean` と `OperatorDispatchChecks.lean` | 下部の局所判断を使う限定実行モデルと検査 | #1130 |
| `Bridges/{Composition,CompositionChecks,ConcreteTrace,RecoveryProjection}.lean` | 主体の合成・具体実行と射影・限定検査 | #1130 |
| `Bridges/Flow/ObservedHistory.lean` と `ObservedHistory{Release,Stopped,Replay}Checks.lean` | 具体履歴・Flow 観測と保持・retry の限定検査を一体保持。公開名を守るため namespace は `Bridges.ObservedHistory` のまま。旧 `Bridges/ObservedHistory*.lean` は import shim | #1130 #1299 |
| `Bridges/ObservedLoss.lean` | 履歴に付随する停止の固定例・有限探索 | #1130 |
| `Bridges/{StoppedRecovery,HistoryRecovery,ObservationAudit}.lean` | 停止と履歴を含む回復の観測 | #1130 |
| `Bridges/{FairExecution*,DelayedRetry,Reconnect*}.lean` | 公平性・遅延・reconnect の限定例と探索 | #1130 |
| `BoundaryWireRoundTrip.lean` | wire 往復の fixture test 用 | #956 |
| `fixtures/` | 照合の共有 fixture | #899 |

### 下部：`Packages/`

| モジュール | 役割 | Issue |
|---|---|---|
| `core/src/conductor/transition-core/` | conductor の遷移コア。補助の `core/formal/conductor/transition-core/TypedRestore.lean` は部分復元の組立候補、`TypedRestoreChecks.lean` は下部局所有限検査。対応 TS export・実装との一致、上部比較・置換・runtime 適合は未確認。Checks の namespace は `ConductorTransitionContract.TypedRestoreChecks` | #955 #956 #1030 |
| `operator-agent/src/thread-storage/` | 実装前のスレッド保存と投稿 ID・ref の仮の責務パス。TS の配置は未決 | #1205 #1220 |
| `operator-agent/src/watch/ack-transition-core/` | watch ack 1 回分 | #901 |
| `operator-agent/src/dispatch/hold-transition-core/` | 会話と手動 report の hold gate | #901 |
| `operator-agent/src/dispatch/selection-transition-core/` | 候補からの優先選択 | #901 |

ファイルの内訳は [Packages/README.md](Packages/README.md)、保証の範囲は [BRIDGE.md](BRIDGE.md)。

### 歴史資料：`historical/`

移行過程の歴史資料。現行モデルへ import しない。

| 置き場 | 役割 | 時期 | Issue |
|---|---|---|---|
| [historical/ConductorCoreStages1127.md](historical/ConductorCoreStages1127.md) | conductor core の旧段階の履歴 | 前 | #897 #1127 |
| [historical/ConductorCoreOriginal1127.md](historical/ConductorCoreOriginal1127.md) | 元 6,119 行の132定理の旧名・行番号・現行／退役索引 | 後 | #1127 |
| [historical/ConductorRestoreGateTrace1128.md](historical/ConductorRestoreGateTrace1128.md) | 旧 restore / gate trace の134宣言と、現行配置・変更・退役の対応 | 後 | #1128 |
| `historical/AttentionInvariant1127.lean` | 旧二欄の到達可能整合性。移管前 revision で検査（[再現方法](historical/ConductorCoreStages1127.md#inq-8-attention-一欄化と旧保証の限定)） | 後 | #1127 |
| `historical/RestoreInvariant1127.md` | 退役した仮想 restore の保証・範囲と隔離再現。現行実行モデルではない | 後 | #1127 |
| `historical/SelectionInvariant1127.md` | 退役した旧 schedule / selector の保証・保持部分と隔離再現 | 後 | #1127 |
| `historical/HistoryInvariant1127.md` | 退役した旧 start / history 欄・writer・定理の一覧と隔離再現 | 後 | #1127 |
| `historical/ShutdownInvariant1127.md` | 退役した旧 shutdown / tick の保証・正規部分代替と隔離再現 | 後 | #1127 |
| `historical/DiscardInvariant1127.md` | 旧 item discard と items の退役・比較入力 | 後 | #1127 |
| `historical/LegacyReducerInvariant1127.md` | 最後の旧 reducer・入力・writer と依存定理の退役・正規部分代替 | 後 | #1127 |

### 入口と設定

| ファイル | 役割 |
|---|---|
| `Ensemble.lean` | 入口 |
| `lakefile.toml`、`lean-toolchain` | Lake 設定と版の固定 |

## よく使うもの

| したいこと | 見る先 |
|---|---|
| ビルドする | [CONVENTIONS.md の「記述と検証」](CONVENTIONS.md#記述と検証) |
| 下部を足す | [Packages/README.md の「足すとき」](Packages/README.md#足すとき) |
| lean-lsp-mcp を使う | [CONVENTIONS.md の「lean-lsp-mcp」](CONVENTIONS.md#lean-lsp-mcp) |
| 上部と下部の対応を確かめる | [BRIDGE.md](BRIDGE.md) |
