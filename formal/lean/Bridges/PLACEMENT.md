# Bridges 資産の責務と整理先（#1277）

これは既存資産の整理計画であり、移動・置換・実装適合の完了を示さない。調査は旧 HEAD `31c69197bb8a9bbcd24bc82d9e569d29425574ac` に基づく。当初の基点 `d7d29d4e7d3be69e068fd09dc67fd9ddeb101f91` までは Lean・配置規約に変更がない一方、conductor session / driver の resume notice 処理は変更されている。その後 [#1297](https://github.com/otolab/agents-ensemble/pull/1297) で補助 Lean の移設・import と配置規約が変わった。以前の TS 対応表の全行を最新コードとの同値として検証したものではない。下表では整理済み・部分実施のものを明記し、それ以外は候補として扱う。ObservedHistory と付随検査、conductor lifecycle・queue、operator dispatch と付随検査、Composition 本体および ObservedLoss は移設済みである。CompositionChecks と ConductorComparison は現位置での一体保持を整理判断とした。ConcreteTrace は一般定理の分離と汎用射影の移設を実施し、RecoveryProjection と reconnect の限定探索・付随検査も移設済みである。FairExecution は具体 step 補題、共有限定モデル、witness と対照を責務別に分離した。StoppedRecovery は限定操作と保存、比較用具体例、限定観測と射影を分離した。HistoryRecovery は限定比較を一体で Flow に移設した。ObservationAudit は観測候補と固定2状態の監査を分離した。restore・budget の比較では4つの独立入口を分け、候補・Stop・公理監査は保持した。それ以外の候補は後続の確認を要する。

上部は独立完結する理想設計とその内部の設計・合成・証明、下部はコードに対応する意図された設計、中間は上部を下部の実体で置換・接続するもの。形式や import 数だけで層を決めない。`External` は外部の観測・仮定・採用要求を扱い、自前の上下置換と区別する。受け皿は責務別の行き先を示すが、混在物を機械的に分割する指示ではない。後続の整理では依存と一体保持を確認する。

## Lean 38 本

表中の元は `formal/lean/Bridges/` からの相対パス。整理先は `formal/lean/` 相対で、実施済みのものを除き既存先またはコメントだけの受け皿を示す。後続で各宣言の依存と利用先を確認する。未決は候補と判断点を示す。

| 元 | 責務・整理先／判断点 |
|---|---|
| `Composition.lean` | **移設済み・一体保持**: `Packages/operator-agent/formal/RuntimeComposition.lean`。二主体の `System` / `Event` / `step` / `run`。配送・watch 到着は外部入力。全 TS 適合は未証明。旧 module は import shim。 |
| `CompositionChecks.lean` | **整理判断済み・現位置で一体保持**。合成モデルの任意状態定理・有限探索・fixture と Flow 観測の比較が混在し、具体履歴や停止・reconnect 検査も利用する。実依存と判断の経緯は下記。 |
| `ConcreteTrace.lean` | **整理済み**: 一般定理6件は `Ensemble/Flow/Progress.lean`、汎用射影は `Bridges/Flow/ConcreteProjection.lean`。旧入口は import shim として両群を提供する。詳細・限界は下記。 |
| `ConductorAvailabilityComparisonChecks.lean` | **責務別に分離**: 任意 snapshot の保存4定理は [`ConductorRestoreAvailabilityPreservation.lean`](ConductorRestoreAvailabilityPreservation.lean)、正規状態の16 guards は旧 Checks に保持。旧入口は新入口を import。 |
| `ConductorComparison.lean` | **整理判断済み・現位置で一体保持**。旧 Flow・共有台帳・下部 gate の限定比較。durable scope の前提・利用先と共有補題との関係は下記。 |
| `ConductorComparisonAxioms.lean` | **現位置で独立保持**: 複数対象の59件の公理監査。設計本体ではない。 |
| `ConductorDispatchLifecycle.lean` | **移設済み・一体保持**: `Packages/core/formal/ConductorExecution.lean`。lease と send / reconnect 決済の限定モデル。durable inbox や全 listener 順序は対象外。旧 module は import shim。 |
| `ConductorDispatchLifecycleChecks.lean` | **移設済み・一体保持**: `Packages/core/formal/ConductorExecutionChecks.lean`。lifecycle に付随する有限例。全到達性ではない。旧 module は import shim。 |
| `ConductorQueue.lean` | **移設済み・一体保持**: `Packages/core/formal/ConductorQueue.lean`。ConductorExecution に依存する queue、hold、選択・lease の限定モデル。旧 module は import shim。 |
| `ConductorQueueChecks.lean` | **移設済み・一体保持**: `Packages/core/formal/ConductorQueueChecks.lean`。queue に付随する有限例。旧 module は import shim。 |
| `ConductorRestoreCandidates.lean` | **現位置で独立保持**: 旧 snapshot 由来 key/count の純粋候補。#1127 inq-12 で正規計数は決定済み、旧 writer は退役。 |
| `ConductorRestoreComparison.lean` | **限定履歴定理を分離**: [`ConductorHistoryComparison.lean`](ConductorHistoryComparison.lean) は ConductorCore 射影の条件付き比較。snapshot / before-start 比較は旧入口に残り、新入口を import。runtime 復元失敗の証明ではない。 |
| `ConductorStopComparisonChecks.lean` | **現位置で独立保持**: restore 純粋候補に付随する2保存定理。固定 guards は元々含まない。 |
| `DelayedRetry.lean` | **整理判断済み・現位置で一体保持**: `Bridges/DelayedRetry.lean`。固定具体例から観測・限定 relation・witness までを一つの比較として読む。詳細・限界は下記。 |
| `DispatchRecovery/ComparisonChecks.lean` | **下部人工例を分離**: [`InterruptBudgetChecks.lean`](../Packages/core/formal/conductor/transition-core/InterruptBudgetChecks.lean) に `chargedUnits` と14 guards、旧比較に103 guards と上部比較を保持。下部 receipt と上部条件の部分照合で、外側 lease・trigger・因果と全 gate は未接続。関連する no-batch 比較は [`NoBatchReconnectComparison.lean`](NoBatchReconnectComparison.lean)。 |
| `FairExecution.lean` | **責務別に分離**: 具体 step 補題は `Packages/operator-agent/formal/RuntimeCompositionChecks.lean`、共有限定モデルと性質は `Bridges/Flow/FairExecutionModel.lean`、成功 witness は `Bridges/Flow/FairExecution.lean`。旧入口は witness と補題を集約する shim。下記参照。 |
| `FairExecutionChecks.lean` | **付随対照を分離**: `Bridges/Flow/FairExecutionChecks.lean` は共有モデルを使う抽象対照とその定理。旧入口は旧本体と新対照の shim。固定列の全探索や TS 到達反例ではない。 |
| `HistoryRecovery.lean` | **移設済み・一体保持**: `Bridges/Flow/HistoryRecovery.lean`。限定履歴、観測、抽象側の項と回復の比較。旧 module は import shim。固定観測・限定 Action 下の全履歴同値の否定であり全 runtime の不可能性ではない。 |
| `NoBatchReconnectComparison.lean` | **整理判断済み・現位置で一体保持**: `Bridges/NoBatchReconnectComparison.lean`。旧固定観測と現行の限定列を同じ上部条件で対照する。詳細・限界は下記。 |
| `ObservationAudit.lean` | **責務別に分離**: 任意 System の観測候補は `Bridges/Flow/ObservationReadiness.lean`、停止・稼働の固定2状態の監査は `Bridges/Flow/ObservationAudit.lean`。旧 module は import shim。 |
| `ObservedHistory.lean` | **移設済み・一体保持**: `Bridges/Flow/ObservedHistory.lean`。具体履歴と Flow 観測の限定対応。`Entry` が Flow 語彙を持つため、具体側を独立抽出していない。旧 module は import shim。 |
| `ObservedHistoryReleaseChecks.lean` | **移設済み・一体保持**: `Bridges/Flow/ObservedHistoryReleaseChecks.lean`。一般局所定理・有限探索を履歴に付随させた。旧 module は import shim。 |
| `ObservedHistoryReplayChecks.lean` | **移設済み・一体保持**: `Bridges/Flow/ObservedHistoryReplayChecks.lean`。任意 Flow 状態の `frozen_blocks_other_report` と具体 replay の 18,744 例を保持。一般定理の上部への切り出しは未実施。旧 module は import shim。 |
| `ObservedHistoryStoppedChecks.lean` | **移設済み・一体保持**: `Bridges/Flow/ObservedHistoryStoppedChecks.lean`。特定 stopped 履歴と限定 Action の列についての定理・有限例を保持。旧 module は import shim。 |
| `ObservedLoss.lean` | **移設済み・一体保持**: `Bridges/Flow/ObservedLoss.lean`。ObservedHistory の具体履歴と ConcreteTrace・Flow 観測を使う固定例・有限探索。公開 namespace は `Bridges.ObservedLoss`、旧 module は import shim。旧喪失反例は退役済み。 |
| `OperatorDispatch.lean` | **移設済み・一体保持**: `Packages/operator-agent/formal/OperatorDispatch.lean`。queue・候補・commit・runner の限定コード対応モデル。旧 module は import shim。 |
| `OperatorDispatchChecks.lean` | **移設済み・一体保持**: `Packages/operator-agent/formal/OperatorDispatchChecks.lean`。モデル局所の固定 guards。旧 module は import shim。 |
| `Oracle/ComposedInboxExample.lean` | **移設**: `Packages/core/formal/ConductorTrace/ComposedInboxExample.lean` の有限 trace / JSON 定義。旧 source 入口は import と元の `#eval` を保持する。 |
| `Oracle/ConductorTrace.lean` | **移設**: `Packages/core/formal/ConductorTrace.lean` の JSON runner と下部・TS 有限照合。旧入口は import shim、旧 executable target は維持。 |
| `Oracle/InboxBudgetTrace.lean` | **移設**: `Packages/core/formal/ConductorTrace/InboxBudgetTrace.lean` の inbox budget 有限照合道具。旧入口は import shim。 |
| `Oracle/TraceIdentity.lean` | **移設**: `Packages/core/formal/ConductorTrace/TraceIdentity.lean` の fixture ID 道具。旧入口は import shim。injective 前件の一般補題は実テーブルの単射性を示さない。 |
| `PiAgent.lean` | `External/Runtime/Pi/Projection.lean`。`project` は旧 Q0–Q2 `View` への部分射影で `PromptSpec` そのものではない。`projectAttempt` は Pi の promise と外部入力から試行を構築し、一般適合を証明しない。 |
| `PiAgentChecks.lean` | 外部 Pi の例は同 Projection / `External/Runtime/Pi/Observation.lean` に付随。採用仕様単独の人工例は既存 `External/Runtime/AgentBoundary.lean` に付随する案。依存を確認し分割を先取りしない。 |
| `ReconnectExploration.lean` | **移設済み・一体保持**: `Bridges/Flow/ReconnectExploration.lean`。具体合成の固定探索と Flow 射影の witness。非公平な witness は TS 到達性を示さない。旧 module は import shim。 |
| `ReconnectRecoveryChecks.lean` | **移設済み・一体保持**: `Bridges/Flow/ReconnectRecoveryChecks.lean`。探索に付随する固定列と、別の hold 例。旧 module は import shim。 |
| `RecoveryProjection.lean` | **移設済み・一体保持**: `Bridges/Flow/RecoveryProjection.lean`。限定観測と非持上げ。停止を落とす射影の結果で、実 reconnect 成功は扱わない。公開 namespace は `Bridges.RecoveryProjection`、旧 module は import shim。 |
| `RetryBudget/ComparisonChecks.lean` | **部分射影を分離**: [`RetryBudget/Projection.lean`](RetryBudget/Projection.lean) は固定 fixture なしの独立入口。旧比較は fixture・8 guards と定理を保持し新入口を import。外部入力つき、recovery gate は未射影。 |
| `StoppedRecovery.lean` | **責務別に分離**: 限定操作と operator 部分の保存は `Packages/operator-agent/formal/StoppedRecoveryActions.lean`、比較用固定状態と検査は `Bridges/Flow/StoppedRecoveryExamples.lean`、限定観測と射影は `Bridges/Flow/StoppedRecovery.lean`。旧 module は shim。限定 Action は再起動を含まない。 |

**Oracle 4本の配置:** [限定調査](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7935979494)と [conductor の B 案判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7935987050)に基づき、runner と3補助を `core/formal/ConductorTrace` に別 module として置く。公開 `Bridges.Oracle` namespace と旧4入口を維持し、旧 Composed source には実行時出力のため元の `#eval` を残す。新 module は旧 shim を経由しない。TS との限定 fixture 照合は runtime 全域の同値ではなく、`different`・`unsupported`・`unmapped` の可能性を残す。

**restore・budget 7本の配置判断:** [計画](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7934435959)・[限定補足](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7934546760)・[conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7934558312)に基づく。履歴定理は `ConductorCore` の `FlowComparison` / `projectBatchLedgerState` に限定された比較であり、上部 Flow 一般定理ではない。Availability の4保存定理は有限例なしで使え、Stop の2定理は元から有限例を含まない独立入口なので分割しない。純粋候補と横断公理監査も独立保持する。

Dispatch の下部人工例は共有 `interruptHeld` から注入した値の有限検査で、runtime 到達性や下部契約の一般保証ではない。旧比較は新下部 module を import し、同じ source・索引から辿れるが、上部 view は別に手で構成され、同じ private 値の直接共有や上下対応証明はない。下部の `Bridges.DispatchRecoveryBudgetChecks` namespace は `chargedUnits` の旧公開名の個別互換措置であり、一般規約ではない。RetryBudget の部分射影は batch 1 を固定し、明示入力と `noRecovery` 条件を持つ。runtime 全域や上下置換の充足性を示さない。各旧入口は新入口を import し公開名を維持する。

**ConcreteTrace の配置整理:** 当初は一体保持を検討したが、[architect 相談と限定調査を受けた判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7863818091)により、一般定理6件を既存 `Ensemble/Flow/Progress.lean` に分離した。`fair_eventually_dispatched` は `ScheduledDispatches`・有効な実行・継続 eligibility・弱公平性を前提とする。`scheduled_implies_hold_exempt` / `scheduled_implies_reconnect_resumes` は `ScheduledDispatches` から Flow の各全称性質への条件付き含意である。`concrete_fair_eventually_dispatched` は Nat 上の命題について dispatch までの eligibility 継続・弱公平な選択・独立の選択後進行を仮定する一般時相補題であり、Flow 固有でも runtime 保証でもない。一般群は具体 `Model` / `Run` / `Execution` に依存せず、旧公開名を保つため namespace `Bridges.ConcreteTrace` を意図的に維持する。#1316 時点では旧 `Bridges.ConcreteTrace` module が Progress を import し、射影本体を残した入口から両群を提供していた。

#1316 時点で汎用射影 `Model` / `Run` / `run_projects` 等は旧 module に残り、当初からの受け皿 `Bridges/Flow/ConcreteProjection.lean` への移設は後続判断だった。[依存調査と計画](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7864592002)と [conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7864595588)を受け、汎用射影を受け皿に一体移設した。新 module は Progress を import し、旧 `Bridges.ConcreteTrace` module は新 module の宣言なし import shim として両群を提供する。公開 namespace は引き続き `Bridges.ConcreteTrace`。逆の連続実行持上げや特定下部の置換証明ではない。`RecoveryProjection`・`FairExecution`・`ReconnectExploration`・`Flow.ObservedLoss` が射影群を利用し、`FairExecution` と `ReconnectExploration` は一般群も直接利用する。`RecoveryProjection` と `Flow.ObservedLoss` には指定した一般定理名の直接利用はない。一般群と射影群を合わせて ConcreteTrace の配置整理は完了したが、他の候補や runtime 適合は未完である。

**NoBatchReconnectComparison の配置判断:** [conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7907669690)に基づき、[`NoBatchReconnectComparison.lean`](NoBatchReconnectComparison.lean) を現位置で一体保持する。旧固定観測の不一致、confirmation だけを false にした場合の成立、現行下部の固定列の成立を同じ上部条件で対照できるためである。旧値は commit `690754bb` で検査した有限観測を記録したもので、旧状態機械を今回再実行したものではない。現行例の射影は bootstrap を incomplete、confirmation を false、上部 budget・gates を空に固定し、`fixtureAssumption` は `True` で JSON 互換性を示さない。11 guards と3定理は固定比較に限り、runtime 全域・実 provider の効果・上下置換充足性を示さない。独立入口・物理配置の統一は今回行わず、関連する既存比較は [`DispatchRecovery/ComparisonChecks.lean`](DispatchRecovery/ComparisonChecks.lean)。

**DelayedRetry の配置判断:** [conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7907101353)に基づき、[`Bridges/DelayedRetry.lean`](DelayedRetry.lean) を現位置で一体保持する。具体10例と有限 guard、任意 `System` と引数から Flow `State` を作る `view`、9枝の限定 `relation`、その第一枝を使う `fixture_tick_changes_lease` の witness を一つの比較として辿るためである。witness は `.tick 0`・空出力で lease が変わる固定例。`view` の docstring にある異なる ID の前提は型にはない。この定理は runtime 全域や上部の全 relation を否定せず、元仕様が tick の追加条件を課すとも主張しない。具体例や観測候補を独立して読む利点はあるが、独立 import 入口は今回設けない。private raw 名の参照や移設互換の未確認事項は判断記録を参照。

**FairExecution の配置判断:** [計画](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7903729104)と [conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7903735829)に基づき、任意の具体 `System` の hold step 補題、具体表現に依存する限定モデル・観測・関係とその条件付き性質、成功 witness、抽象対照を分けた。公開 namespace `Bridges.FairExecution` は互換のため維持し、旧本体入口は新 witness と補題、旧 Checks 入口は旧本体と新対照を import する。新 witness と新 Checks は共有 Model のみを import する。`scheduled_dispatches` は限定射影関係全体の性質、`hold_exempt_delivered` は有効な無限実行を対象とする条件付き性質。成功 witness の `fair` は常時 eligible の前件が偽で成立し、対照は常時 eligible で公平な選択があっても dispatch しない別関係である。対照は共有具体表現に依存し、Composition / TS の到達経路ではない。これらは上部の下部による置換充足性や runtime の進行性を証明しない。`hold_true_noop` は同じ名前空間に残す具体 step の定理であり、witness が直接利用するとは扱わない。

**StoppedRecovery の配置判断:** [計画](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7904814381)・[補足](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7904849828)・[conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7904856069)に基づき、9種類の限定操作と停止した System の operator 部分の保存、比較用の固定具体状態・検査、Flow の限定観測と射影経路を分けた。具体例は下部そのものではなく、retry 例の13列は固定3操作・長さ2以下に限る。`liveExample` は観測より前の具体例群に移した。固定観測は stopped / live を区別せず、射影経路は live 状態を witness に使う。停止側の実回復、一般の置換不可能性、上部を下部で置換できる充足性は示さない。公開 namespace `Bridges.StoppedRecovery` と旧入口の推移公開を維持し、旧 module は新観測 module の import shim とする。当時、HistoryRecovery / ObservationAudit / ObservedHistory の既存入口は変更せず、HistoryRecovery の独立した抽象回復命題の整理は後続とした。

**HistoryRecovery の配置判断:** [計画](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7905752278)・[理由修正](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7905791249)・[conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7905798307)に基づき、具体履歴・具体回復・抽象側の項・同一観測と固定 Transition の対応否定を、一つの限定比較として `Bridges/Flow/HistoryRecovery.lean` に一体移設した。`AbstractRecovery` は具体宣言に依存しない上部 Flow 語彙の述語で、この比較の抽象側の項として保持する。外形そのものでないことを上部でない根拠とはしない。固定観測と対象操作下で、任意の固定 Transition による全 History の同値を2履歴で否定する。特定の射影で存在する経路は live を witness とし、停止側の実回復ではない。別観測・履歴添字付き関係の一般的不可能性、runtime 適合や #855 自体の不成立は示さない。旧 namespace `Bridges.HistoryRecovery`、旧入口の import shim、新本体の旧 StoppedRecovery import を維持する。

**ObservationAudit の配置判断:** [計画](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7906414018)・[対象の補足](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7906460903)・[conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7906470864)に基づき、任意 System に対し lifecycle availability と停止を畳む候補を `Bridges/Flow/ObservationReadiness.lean`、固定 stopped / live 状態の5 guards を `Bridges/Flow/ObservationAudit.lean` に分けた。候補は旧 Flow の availability 欄の別候補であり、既存射影に組み込まれていない。有限監査では両固定例の元 availability と候補値はいずれも false。歴史文書 `DispatchMigration.md` の「値を変えることを guard で区別」という記述と異なり、guard は値が異なる例を検査していない。全状態の観測完全性・runtime / TS 適合は未確認。旧 namespace `Bridges.ObservationAudit` と推移公開を保ち、旧入口は新監査入口の import shim。新監査は旧 StoppedRecovery と候補を import し、候補定義は旧 source の4 guards より前に読み込まれる。

**RecoveryProjection の配置判断:** `Runner` の reconnect 要求と旧 Flow の観測・汎用射影をつなぐ限定比較として、[計画](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7878545810)と [conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7878548660)に基づき `Bridges/Flow/RecoveryProjection.lean` に一体移設した。公開 namespace は `Bridges.RecoveryProjection`、旧 module は宣言なし import shim。`CompositionChecks` が直接 import して `observe` を拡張し、`StoppedRecovery` もその推移 import を通じて利用する。`no_lift` は停止を落とす特定観測・要求操作・状態についての非持上げで、実 reconnect 成功や runtime 全域の保証ではない。

**Reconnect 探索と付随検査の配置判断:** 具体合成状態での cap と reconnect の固定探索、およびその `blocked` 状態を用いた限定 Flow 射影・非公平 witness は `Bridges/Flow/ReconnectExploration.lean` に一体移設した。付随検査は同じ `blocked` からの operator input 再開と、blocked から作らない別の hold 固定例を対照するため `Bridges/Flow/ReconnectRecoveryChecks.lean` に一体保持した。いずれも一般 Flow 定理や runtime 全域の保証ではない。両 module の公開 namespace `Bridges.ReconnectExploration` は旧公開名との互換性のため配置と異なるまま維持し、旧 module は宣言なし import shim とする。新 Checks は旧 model shim を import する。詳細は [計画](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7898641251)と [conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7898647263)を参照。

**ConductorComparison の配置判断:** 旧 Flow・共有台帳・下部 `Send` / `InboxBudget` の比較が本業であり、`Bridges/ConductorComparison.lean` に一体保持する。公開 namespace は `Bridges.ConductorCore`。caller の `FlowComparison` は明示された item 等を部分射影し、正規 inbox との一致や実受理を主張しない。旧 `StopGate` から正規 gate を経由する往復は成立するが、正規 gate からの逆往復は durable scope に限られる。`batchMembers_map_ids_of_present` は共有 `BatchLedger.membersFromKnownKinds_ids` に類似するが Flow `Item` を使う別公開定理であり、`batchSourceEligible_operatorResend_sourceAllowed` は共有定理への旧名での参照。今回置換・再証明しない。`ConductorRestoreComparison`、Availability / Stop Checks と公理監査が利用する。元の候補は Flow 一般性質・共有 filterMap 事実の比較と StopGate の実依存確認であり、上記の調査を経て今回の保持を決めた。

移設済みの ObservedHistory 4本は、公開宣言名を保つため `Bridges/Flow/` の配置と異なる従来の namespace `Bridges.ObservedHistory` を意図的に維持する。旧 `Bridges.ObservedHistory*` module は新 module を import するだけで、定義を二重に持たない。lifecycle とその Checks も、公開名を保つため配置と異なる namespace `Bridges.ConductorDispatchLifecycle` を維持し、旧 module は import shim とする。queue とその Checks も、公開名を保つため配置と異なる namespace `Bridges.ConductorQueue` を維持し、旧 module は import shim とする。queue は ConductorExecution に依存する別 module として付随し、lifecycle に合流していない。operator dispatch と局所 Checks も公開 namespace `Bridges.OperatorDispatch` と旧 module の import shim を維持する。Composition 本体も公開 namespace `Bridges.Composition` を維持し、旧 module は新本体と従来の Flow Properties を import する shim とする。ObservedLoss も公開 namespace `Bridges.ObservedLoss` と旧 module の import shim を維持する。CompositionChecks と ConductorComparison は現位置での一体保持を整理判断とした。ConcreteTrace は一般群と射影群の配置を整理済みで、残る候補の整理は未実施である。`DispatchRecovery/ComparisonChecks.lean` と `RetryBudget/ComparisonChecks.lean` は依存と責務を確認して上記の通り分離した。

**#1310 時点の未決記録（当時）:** CompositionChecks は具体モデル局所の定理・有限例と `resumeModel` などの Flow 観測・比較が混在するため、今回分割せず `Bridges/CompositionChecks.lean` に残した。候補は現位置での一体保持、Flow 接続側への一体移設、根拠を得たうえでの局所検査と比較の分割であり、未決。後続で公開宣言・利用先と依存、意味保持・旧 import 互換性を調べ、conductor が判断する。規約・公開境界・意味の変更や例外が必要ならオペレータに返す。[判断記録](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7862921682)を参照。

**operator dispatch 移設時の未決記録（当時）:** ObservedLoss は Flow の語彙と具体履歴・射影を一体で使うため、今回下部へ移さず現在の `Bridges/ObservedLoss.lean` に残した。候補は現位置の維持、`Bridges/Flow/` への一体移設、根拠を得たうえでの分割であり、いずれも未決。後続で各宣言の責務・依存・利用先、意味保持と公開 import の互換性を調べ、conductor が判断する。規約・公開境界・意味の変更や例外が必要ならオペレータに返す。[判断記録](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7862585429)を参照。これは #1299 全体の整理完了を意味しない。

**今回の配置判断:** [計画と依存調査](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7863423054)・[conductor 判断](https://github.com/otolab/agents-ensemble/issues/1299#issuecomment-7863426196)に基づき、ObservedLoss は具体履歴と Flow 観測を一体で扱う固定例として ObservedHistory と同じ `Bridges/Flow/` へ移設した。CompositionChecks は `Bridges.Composition` と `Bridges.RecoveryProjection` に依存し、合成モデルの任意状態定理・有限探索・fixture と Flow 観測・比較を併せ持つ。`Bridges.Flow.ObservedHistory`、`StoppedRecovery`、`DelayedRetry`、`FairExecution`、`ReconnectExploration` が利用する。全体を Flow のみに分類する根拠は弱く、上部依存を package の下部へ移すことも避け、`Bridges/CompositionChecks.lean` に一体保持する。これは未決の先送りではなく今回の整理判断である。将来の分割は新たな必要性と宣言依存・公開 import の根拠が得られた場合の再判断であり、今回の必須未完作業ではない。いずれも一般保持性や runtime 全域への適合を示さない。

Pi 観測本体は現在 `Ensemble/Agent/Pi/Contract.lean` にあり、`External/Runtime/Pi/Observation.lean` が受け皿。採用要求は既存 `External/Runtime/AgentBoundary.lean`。Pi 1.6.1 の直接 probe は限定例で、観測の相関・完全性供給や全 trace の適合を示さない。

## 文書 5 件と歴史台帳

| 元（`Bridges/` 相対） | 整理方針 |
|---|---|
| `Composition.md` | RuntimeComposition のモデル付随説明候補。TS 対応の時点と未検証を分ける。最新 TS の全行再検証はしていない。 |
| `ConductorCore.md` | #1127 の移行と純粋候補の履歴を保持。現行説明に必要な部分を確認し、歴史として `historical/` に置く案。 |
| `DispatchMigration.md` | #1130 時点の移行・検査の歴史を `historical/` に保持する案。当時の探索件数は現行結果ではない。 |
| `OperatorDispatch.md` | OperatorDispatch のモデル付随説明候補。コード対応・外部条件を時点付きで扱う。 |
| `ThreadDialogue.md` | OperatorAgent 上部・局所下部・未接続を説明する横断文書。`OperatorAgent/ThreadDialogue/` への付随か横断文書か、利用先を確認。中間証明を意味しない。 |
| `DeclarationLedger.tsv` | #1130 移行時の 517 件の歴史台帳。`historical/` への保持を候補とし、現宣言の完全一覧として更新しない。 |

## 後続作業の境界

[#1297](https://github.com/otolab/agents-ensemble/pull/1297) が package 単位の補助 Lean 配置規約を反映し、[#1295](https://github.com/otolab/agents-ensemble/issues/1295) の18本を旧 `Packages/core/src/conductor/transition-core/formal/` から `Packages/core/formal/conductor/transition-core/` に移設した。移設後の import・roots に追従するが、Bridges の整理で18本を重複移設しない。別途開いていた [#1296](https://github.com/otolab/agents-ensemble/pull/1296) 自体のマージは、この配置規約の前提条件ではない。

受け皿 PR が main に反映された後、別 Issue 一件で責務別 PR に分けて既存定義・証明・付随資料を整理する。公開名、import、Lake roots / executable、利用先、意味と既存の条件・有限 fixture を維持・検証し、必要な独立レビューを受ける。上の未決は依存と用途を示して決める。新しい上部設計や runtime 適合の証明を移設の前提にせず、#1277 自体の設計合意・未達条件も移さない。
