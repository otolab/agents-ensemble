# Lean 形式モデルの作業規約

dispatch フローの形式モデルを置く。Lean はすべて `formal/lean/` にまとめて置き、Lake project の root も `formal/lean/` である。上部モデルは `formal/lean/Ensemble/`、下部の契約は `formal/lean/Packages/` に、TypeScript のソースと同じディレクトリ構造で置く（`packages/xxx/src/yyy/index.ts` に対する下部は `formal/lean/Packages/xxx/src/yyy/` の下）。Lake の library 名は上部が `Ensemble`、下部が `Packages`。Lean の project 設定は pnpm workspace には参加せず、`packages/*` の既存 workspace 構成にも影響しない。設計判断と段階は [ADR 0086](../../docs/adr/0086-lean-formal-model-for-dispatch-flow.md) を参照する。契約ベースの三層（上部・下部・中間）の導入と、下部の命名・ビルドは [ADR 0092](../../docs/adr/0092-contract-based-three-layer-formalization.md)（置き場は 2026-12-09 に変更した。ADR 0092 §5 の「ソースの隣・root はリポジトリルート」は現状と合わない。経緯は [revision-notes の N-14](../../docs/contract-layers/revision-notes.md)）、方法論は [契約ベースの三層ガイド](../../docs/contract-layers.md)、作業の観点はスキル [`.agents/skills/contract-layers/`](../../.agents/skills/contract-layers/SKILL.md) を参照する。

## 構成と役割

- `Ensemble.lean`: 各モジュールを読み込む入口。
- `Ensemble/Flow/Spec.lean`: As-Is と To-Be に共通する抽象仕様と性質の文面。人がレビューする中心。
- [`Ensemble/Flow/SessionResume.lean`](Ensemble/Flow/SessionResume.lean): #1031 の harness 停止・再起動から Issue session 復元までの性質文面。**オペレータによる文面レビューの入口**。一件に注目した抽象 view であり、全 child の開始時追跡や保存形式を定めない。対応する例示 relation と証明は `Ensemble/ToBe/SessionResumeProof.lean`、既存モデル・実装との未接続は [BRIDGE.md](BRIDGE.md#issue-session-の停止と再開-1031) に記す。
- [`Ensemble/Flow/Shutdown.lean`](Ensemble/Flow/Shutdown.lean): #1073 の shutdown と dispatch に関する性質文面。既存 `Spec.lean` を変更せず関心事を分けたスライスで、選択と実開始、要求と判断の根拠、遅延結果の観測と反映を区別する。新規開始禁止の境界は未決。例示 relation・有限履歴・負例は `Ensemble/ToBe/ShutdownExamples.lean` に置き、実装の適合や `RecoveryPossible` の成立を示さない。既存 Flow、下部、runtime との接続も未検証。process 終了・owned resource teardown は既存 ADR に従う。
- [`Ensemble/Flow/RetryBudget.lean`](Ensemble/Flow/RetryBudget.lean): #1093 の自動 send budget と inbox 停止に関する上部条件。ADR 0088 / 0091 の**将来契約**であり、durable inbox は現行 runtime に未実装。閾値は抽象化し、ADR の目安3単位は停止規則の docstring と有限例に記す。既計上 attempt に後から未呼び出しの根拠が得られる場合は、禁止せず未決の再分類関係に渡す。通常分類と境界の非干渉、未決関係への前提を分け、全履歴の `Safety` はこれらの前提の下でのみ述べる。再分類を安全な回復と証明したものではなく、その関係が未呼び出し除外を支えることも未証明。`Ensemble/ToBe/RetryBudgetExamples.lean` の例はモデル内の有限履歴・負例であり、実装との対応、通知受領、選択後の必須実行、保存方式や crash をまたぐ保持を示さない。既存 Flow・#855・下部との接続も未検証。
- `Ensemble/AsIs/`: 現行 TypeScript の状態と遷移を忠実に写すモデル。ADR 0092 の方針では移行期の資産であり、下部の正本は `packages/*/src/` に置く契約（`Contract.lean` / `ContractChecks.lean`）に移していく。仕様に反する場合もモデルを直さず、具体的なイベント列と日本語の説明を `Counterexamples.lean` に記録する。TS 関数との対応・抽象化・未判定の性質は [`Composition.md`](Ensemble/AsIs/Composition.md) に整理する。
- `Ensemble/ToBe/`: 再設計案と性質の証明。ADR 0092 の方針では移行期の資産であり、得られた定義・trace・論点は下部の契約と中間の対応表の材料として使う。`ConductorCore.lean` は #896 と ADR 0088 / 0091 の境界に沿う reducer 草案を置き、selection と `sendStarted` を別 event として扱う。batch ID・ordered membership・source attempt を ledger に保持し、通常送信、process-restart recovery、operator resend、結果記録を Flow の batch transition に局所対応させる。ADR 0091 の budget は logical batch ごとに分け、batch 間で計数を混ぜない。operator input と worker の混在 batch について、初回送信から結果不明、同一 batch の recovery 開始までの有限 trace も示す。明示 reconnect、batch 開始時の観測・状態対応、開始前 prefix の item 保持、中間 event をまたぐ active send lease の有限保持も扱う。`ConductorGateTrace.lean` は lifecycle confirmation attention と inbox 全体に作用する batch-owned stop gate を分け、閾値到達・閾値未満・operator resend・ack・別 gate の有限 trace と gate 専用 state/effect projection を証明する。`ConductorRestore.lean` は選択後・開始前の停止 snapshot を `selectedUnknown` と分類した場合に限る抽象 `RestoreRel` と、復元後の条件付き有限 recovery path を置く。durable store の実装・marker 保存、旧 provider の停止、外部 send や副作用、世代をまたぐ全 trace refinement は主張しない。
- `Ensemble/Oracle/`: 差分テスト用の executable。`ConductorTrace.lean` は共有 JSON fixture を読み、既存の下部契約を有限 trace で再生する。手順・比較範囲とズレは [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照。
- `packages/operator-agent/src/watch/ack-transition-core/`: 1 回の watch ack 処理に限る同期コアと下部契約。有限 guard、対応する TS テスト、上部との未接続・保証外は [BRIDGE.md](BRIDGE.md#operator-watch-ack-の局所契約) を参照。
- `packages/operator-agent/src/dispatch/hold-transition-core/`: 会話 / 手動 report の二つの hold gate と OR edge に限る同期コアと下部契約。実際の queue 移動と通知は外側に残す。対応と保証外は [BRIDGE.md](BRIDGE.md#operator-hold-の局所契約) を参照。
- `packages/operator-agent/src/dispatch/selection-transition-core/`: 分岐別に順序づけた既存候補からの優先選択に限る同期コアと下部契約。候補構築・順序・clock・参照の責務と上部への未接続は [BRIDGE.md](BRIDGE.md#operator-selector-の局所契約) を参照。

`AsIs.lean` と `ToBe.lean` は各ディレクトリの入口として使う。

## #1031: 停止から再開までの読み方

`SessionResume.lean` は論理 Issue session の同一性、worker outbox commit 後の保持と同一性、send unknown の保全、遅延旧 send result の誤帰属防止、復元と実行権限の分離を、それぞれ別の上部条件として記す。`AuthorityRequiresDecision` は権限なしからの獲得を独立の `authorize` 判断に限定し、判断主体や保存方式は選ばない。`OutcomeRecoveryPossible` は到達状態ごとに環境が受理する経路を選べるという可能性で、最終配送・時間内成功を約束しない。process crash と電源断、通常 teardown と crash を区別する。

`SessionResumeProof.lean` の `exampleSafety` は追加した権限条件を含め例示 relation の全一段を対象とする。`unauthorizedAcrossRun` / `noStartWithoutDecision` は上部条件を満たす任意 relation で、判断なしの有限実行とその後の開始を扱う。観測欠落・旧応答による権限獲得はそれぞれ上部条件に反すると示し、`decisionEnablesResumeWitness` は別の判断後に開始できる例を示す。`retainedUntilInbox` は上部保持条件を仮定した任意の有限実行、`unknownAcrossRun` は例示 relation の根拠なし有限実行を対象とする。`exampleOutcomeRecoveryPossible` は例示 relation でのみ、環境が handoff を受理する経路を示す。`conditionalResumeWitness` と `committedBeforeCrashWitness` は同じ履歴をつないだ有限例である。例示 relation が稼働中に handoff 受理や authorize を選べることは、現実の実行条件の証明ではない。

これらは #855 の `RecoveryPossible`（指定 relation の**全 reachable pending**に対する経路）の代用ではない。Flow の batch / pending・`ConductorRestore`・runtime への trace 接続、保存成功、outbox と inbox の protocol、旧 outcome の相関は未証明。send の結果確定と delivery ack の間に crash した場合などもこの一件 view だけではモデル化しない。実行中 counter の文書・call site の差異は [既報](https://github.com/otolab/agents-ensemble/issues/1031#issuecomment-7407640364)の別問題であり、この条件の前提にしない。

## #897: conductor core と Flow 性質の対応

`ConductorCore.State` は process 内の reducer state であり、ADR 0088 の durable inbox、process restart / restore、保存成功や fsync をモデル化しない。有限 `CoreRun` 上の保持性は process 再起動後の保持を意味しない。実行層が action を実行し、その結果 event を core に返すことも Lean core の保証範囲外である。

| `Flow.Spec` の性質 | conductor core との関係 | 現在の状態 |
|---|---|---|
| `ReleaseIndependent` | conductor の `recoveryContinue` / `reconnect` / `setDispatchHold(false)` に限定した射影を `CoreReleaseIndependent` として述べる。operator 専用操作は含めない。 | `releaseIndependent` で全域証明済み。 |
| `ScheduledDispatches` | Flow の通常 batch event は一度に ordered membership と attempt を記録し、core は一 batch の各 ID の dispatch 観測を `sendStarted` でまとめて出す。 | `CoreBatchAttemptInvariant` と `CoreBatchHistoryInvariant` は有限実行帰納で保存され、初期 state からの全 reachable state に成り立つ。これらから allocator freshness と各 record 内 attempt 一意性を導く。`reachableScheduledBatchSendStartedCorresponds` は eligible selection 後の任意の matching-start 前 prefix を経ても、全 member の valid membership・pending 状態・観測 coverage を Flow の batch step に対応させる。`scheduledBatchMembersRetainedAcrossPrefix` は一般の有限 prefix について dispatch / discard 前の pending 保持を示す。`activeSendLeasePreservedOrReleased` / `activeSendLeasePreservedAlongRun` は matching sendResult まで lease を保持する。Flow batch transition と core trace 全体の refinement、sendStarted の最終到達は未証明。 |
| `NoEventLoss` / `AcceptedEventRetained` | core-local な有限 trace 上の候補を `CoreNoEventLoss` / `CoreAcceptedEventRetained` として定義する。 | `noEventLoss` / `acceptedEventRetained` を証明済み。支援補題 `pendingPreservedByTransition` / `pendingPreservedAlongRun` は任意の開始 state で成り立ち、Flow 形の述語にある到達可能性前提を証明には使わない。dispatch / discard 前の process-local な保持に限り、durable restore や最終配信は含めない。 |
| `ReconnectRestoresAvailability` | 明示 `/reconnect` は lease settle、自動 reconnect は進行中 send の callback として core の別 event にする。 | `projectedReconnectTransition` が定める Flow 関係上で性質を証明済み。射影を全 event について場合分けし、成功 Flow event の生成元を現行 lease に一致する明示 settle に限定した。stale 明示結果は reducer の state / effect を保つ `staleReconnectResultIsStutter` としてモデル化する。TS の `settleReconnect` は stale lease で例外を投げるため、その例外自体は core に含めない。自動 callback は Flow event に射影しない一方、availability を変える独立の局所遷移として別途証明した。したがって callback を state stutter や全 trace refinement とは扱わない。 |
| `ReconnectResumes` / `HoldExemptDelivered` | Flow は無限 execution、継続 eligibility、scheduler 弱公平性を前提にする。弱公平性は対象をいつか選ぶことだけを述べ、send の開始・完了や外部配信を含まない。 | `activeCoreLeaseExcludesFlowEligibility` は core が lease を持つ state では Flow projection の lifecycle が ready でなく、`Eligible` が偽になることを示す。`conditionalCoreEventualDispatch` は選択前の継続 eligibility・選択弱公平性と、選択後の matching `sendStarted` 応答を別前提に置き、reachable batch-start 対応から任意の対象 ID の一回の dispatch を導く。新しい `selectedThenInfiniteTickRun` は arrival → selection 後に無限 `tick` が続く合法な suffix で、選択弱公平性を満たす一方、dispatch を永久に観測しない。選択後は active lease により再選択 eligibility がなくなるので弱公平性は send-start を要求しない。selection 前の停止・無限 stutter、selection 後の停止または無限 stutterは進行性の結論に含めない。単回 dispatch に send result は要らないが、lease 解放後の後続進行には別の前提が要る。provider 受理・配送成功、Flow fairness の core への移送、全 trace refinement は未証明。 |
| `RecoveryPossible` | 到達可能な pending state ごとに、許可された recovery event の有限列で eligible state に至る経路の存在を述べる。実環境の成功保証ではない。 | #855 の定義は `initial` と `step` を引数に取り、選んだ relation の下で全 reachable pending state を量化する。`ConductorRestore.RestoreRel` は、停止中の scheduled・未開始 lease を snapshot 上で `selectedUnknown` と明示分類した部分領域を扱う。全 member の batch identity / attempt を保ち、availability が true で対象 batch の復元 budget が3未満なら `recoveryContinue` 後の eligibility と matching `sendStarted` までの有限 core path を導く。これは `Eligible` を前提にせず導くが、実行層の応答保証ではない。budget 閾値以上の自動 selection は当該 batch について guard で拒否される。復元された元 member は dispatched なので Flow `Pending` の対象ではない。これらの結果は #855 の全 reachable pending を満たさない。未選択停止、別 batch の pending、acknowledged / failed / known-not-invoked / started-unknown snapshot の restore 規則、すべての RecoveryEvent に対する有限経路は未証明である。Flow に shutdown / restore transition がなく、concrete core-to-Flow step も全 event について定義していないため、#855 の全域 `RecoveryPossible` は blocker のまま。停止中の状態除外・lease解除・Flow 命題変更は選んでいない。 |
| `NoAutomaticInputReplay` / `ObservationConsistent` / `BatchRecoveryObservationConsistent` | 更新済み Flow は operator input の replay 例外と、全 member を扱う batch recovery / observation consistency を別々に定める。通常 batch・process-restart recovery・operator resend は異なる event として記録する。 | `selectionEligible_recoveryBatchFacts` は guard から record identity、ordered membership、全 member の kind・dispatched 状態・source attempt を抽出し、source result の分類も Flow の recovery / resend 定義へ対応させる。reachable state の ledger invariant と開始前 prefix の item / history 保持を加え、`reachableRecoveryBatchSendStartedCorresponds` と `reachableOperatorResendBatchSendStartedCorresponds` が、operator input と worker を含む任意の全 batch member の観測・状態を一段の `BatchRecoveryStep` に対応させる。観測 coverage は `List.Perm` であり、順序自体を Flow 契約として追加しない。`batchSendResultCorresponds` は結果後 ledger の局所対応を示す。Flow relation 自体の `batch_observation_consistent` / `batch_recovery_observation_consistent` と、core trace 全体の refinement・全 `NoAutomaticInputReplay` / `ObservationConsistent` は区別する。cause tag は分類を記録するだけで、実際の process restart、永続化、再送上限、TTY 選択、環境準備、外部副作用を証明しない。 |
| `ResumeWatchPreservesReportHold`、report / conversation hold 専用の `ReleaseIndependent` | operator-agent / operator core の状態と操作を対象にする。 | #897 の conductor core の範囲外。 |

停止 trace は進行性の前提と混ぜない。`conditionalCoreEventualDispatch` の `CoreSendStartedEventuallyResponds` は、shutdown を挟まない区間内での実行層応答を仮定する。これは runtime が shutdown 後も応答する保証ではなく、停止 trace にはこの進行性の結論を当てない。`matchingSendStartedAfterShutdown` は core が shutdown 後も matching start を受理することを示す局所遷移事実で、send が実際に始まる保証を与えない。`scheduleRejectedWhileStopped`、`sendResultBeforeMatchingStartIsStutter`、`staleAutomaticReconnectAvailabilityIsStutter` は停止・未開始 lease 時の局所挙動を示す。これらの安全性・保持事実と、非停止 trace 上の条件付き進行性は別の主張である。 |

ADR 0091 は accepted であり、結果不明の自動 invocation を保守的に一単位として数え、同じ logical batch の3単位を hard cap ではなく自動 retry を抑える閾値とする。Lean の counter は `BatchId → Nat` であり、別 batch の計数は共有しない。閾値の停止は counter とは別の共有 gate の判断である。Lean の `DispatchCause` / tag は呼び出し元が与える分類で、budget の到達が実際に確認されたこと、durable marker、provider invocation や外部副作用を証明しない。process 再起動後に旧 provider 処理が残っている可能性も、この core から排除しない。

停止前後は別の層として扱う。process-local core の shutdown は `stopped` を立て、新しい selection を止めるが、既存 active lease はそのまま残す。matching `sendStarted` は stopped state でも reducer に受理され dispatch observation を出す一方、matching start より前の `sendResult` は stutter する（`scheduleRejectedWhileStopped`、`matchingSendStartedAfterShutdown`、`sendResultBeforeMatchingStartIsStutter`）。これは core の event 規則であり、停止後に実行層が send を開始・応答する保証ではない。未開始 lease が残る state では、core が表す Flow 回復入力に対応する任意の有限 event 列の後も lease と pending item が維持され、`Eligible` に届かない（`pendingUnderUnstartedLeasePreservedAlongRecoveryRun`、`pendingUnderUnstartedLeaseCannotBecomeFlowEligible`）。`recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath` は到達可能な schedule 後・sendStarted 前の state にこの結果を適用する。これは Flow `RecoveryPossible` 自体の反例ではなく、現行 core 対応案に回復経路がないという結果である。

`ConductorRestore.RestoreRel` はこの隙間を埋める実装証明ではなく、停止 snapshot が保存した batch / member / attempt / batch budget を新 generation に写す候補関係である。扱うのは、selection 後・`sendStarted` 前の scheduled batch を `selectedUnknown` と分類し、全 member が pending、batch slot が未使用、attempt が fresh である場合に限る。**現試作は復元時に `recordBatchStart` と unknown result を記録して member を dispatched にするが、元 generation で `sendStarted` は観測されていない。これは実開始の観測ではなく、Flow の観測・状態対応も未証明のため、試作の意味を保留する。**この試作から lease 解放、unknown ledger、全 member の identity / attempt 維持、古い attempt の stale result が新 core state で stutter することを導く。復元後の有限 core path は、availability の回復と、対象 batch の restored budget が3未満である条件の下で、`recoveryContinue`・同一 batch の restart recovery selection・matching `sendStarted` までを示す。これはモデル内の path existence であり、実行層が `sendStarted` を返す保証や provider の停止・受理・配送を含まない。選択後の invocation が不明だという分類自体、snapshot の永続性、restore 実装が relation を満たすことも証明していない。旧 provider は復元後も処理を続けうる。

この限定された post-restore theorem は #855 `RecoveryPossible` の代用ではない。#855 は指定された `initial` / `step` の下で、全 reachable pending state に有限回復経路を求める。restore relation が扱う selected member は既に dispatched となるため、その復元後 state では `Pending` ではない。未選択停止、他の pending item、acknowledged / failed / known-not-invoked / started-unknown snapshot の restore 規則は別途必要であり、Flow に shutdown / restore event もない。旧 generation の selection は dispatch observation を出さない一方、新 generation の restore は item を dispatched にするので、Flow state / observation をまたぐ意味保存関係も未証明である。停止時の安全性・保持性と、停止しない区間の fairness / 進行性は分離し、durable restore の保証や全域 `RecoveryPossible` は未達のまま扱う。

snapshot classification の範囲も限定する。

| classification | 現在の RestoreRel での扱い | 区別する理由 |
|---|---|---|
| `unselected` | 対象外。pending item を維持する restore 規則は証明していない。 | batch selection / send lease がない。通常の eligibility・hold を通る復元が必要。 |
| `selectedUnknown` | **現試作のみ**。scheduled・未開始 lease・未使用 batch slot を条件に、同じ `(batch, members, attempt)` key が計上済みなら再加算せず、未計上なら対象 batch の budget に1 unitを加える。snapshot に key を含めるモデル上の条件であり、実装の保存保証ではない。加えて元 attempt を started / unknown として記録する仮想復元は保留中。 | start 観測を作らず invocation 不明を保つには別の状態表現と Flow 対応が必要。計上 key の永続化も未実装・未証明。試作を契約・保証とみなさない。 |
| `knownNotInvoked` | 対象外。 | no-call を根拠付きで確認できる場合は ADR 0091 により予算計上が異なる。 |
| `startedUnknown` | 対象外。 | sendStarted の観測と既存 batch / attempt ledger がある状態で、未開始 lease 用の relation を流用できない。 |
| `acknowledged` | 対象外。 | 成功・ack の保存段階を unknown 扱いや recovery resend と同一視しない。 |
| `failed` | 対象外。 | 結果確定後の再送可否は attempt origin と operator の明示選択に依存する。 |

### `sendStarted` 未観測の unknown 候補と再計上

具体 witness は `arrival(worker, 7) → schedule(batch 7, members [7], attempt 0) / startSend action → shutdown → selectedUnknown snapshot → restore` である。停止時点で item 7 は `pending`、batch history は空、active lease は `.send 0` の未開始状態であり、Flow dispatch 観測はない。snapshot は invocation の可能性を排除できないが、元 generation に `sendStarted` 観測はない。

| 観点 | core 内部 `unknown-before-start` | event を発生させない世代間 bridge |
|---|---|---|
| 状態の置き場 | core reducer 自体に未知状態や遷移を追加する案は未実装。Lean には別 wrapper の `SelectedUnknownBeforeStartBridge` を試作し、元 generation・batch・ordered members・attempt identity と分類／観測／budget metadata を分けて置いた。 | `restoreSelectedUnknownBeforeStart` として試作した。core reducer event / Flow event を作らず、世代間 metadata に同じ identity と unknown 分類を保持する。runtime owner・保存方式は未決。 |
| item / batch ledger | `pending` を保つなら dispatched へは変えず、既存 batch ledger と `sendResults` に実開始・unknown result を追記できない。 | 試作は pending item、batch history、`sendResults`、`lastAttempt` を維持する。新 generation の active lease と stopped flag だけを外し、実際の開始・unknown result を記録しない。 |
| Flow state / observation | `projectState` では active send lease を解除すると lease が変わる。restore は Flow event ではないため、その変化を表す event / observation がなく、完全な state 対応にならない。 | bridge も完全な Flow state を一段で対応できない。item / attempt / batch-history の内容だけを射影すれば保てるが、その部分射影は lifecycle `Eligible` を含む state relation ではない。 |
| 次の retry tag | 既存 `.restartRecovery` eligibility は batch ledger の `LastUnknownBatchAttempt` と dispatched member を要求する。どちらもないので tag をそのまま使えない。`.scheduled` を使えば初回 send と区別できず、restart notice と元 batch recovery の Flow 契約を保てない。 | core 外に不確定情報を置いても同じ Flow blocker が残る。新しい recovery event / ledger 規則か、既存の意味を選び直す必要がある。 |
| budget / 再 restore | `UnknownAttemptKey(originGeneration, batch, ordered members, attempt)` と batch counter を分けて保持し、`chargeUnknownAttemptOnce` で同一 key を再加算しない。 | key が counter に含まれるという caller 条件の下で、再 crash snapshot に同じ origin / batch / ordered members / attempt と ledger を引き継げば count は据え置かれる。`RetryBudgetLedger.KeysConsistent` は key の一意性・batch 所属・count coverage を条件化する。永続化や TS caller の保証ではない。 |

この bridge は既存 `RestoreRel` 試作を置き換えず、意味の違う比較候補として並置した。任意 snapshot について item lookup、batch history、`sendResults`、`lastAttempt` が不変である補題を証明し、既存の arrival → schedule → shutdown 到達 witness を、pending item・空 batch history・開始未観測・unknown 分類・budget 1・旧 provider 継続可能の非空 bridge に写した。`UnknownStartIdentity` と budget ledger は別 field だが、ledger key は同じ `(originGeneration, batch, ordered members, attempt)` から導き、再 crash snapshot を介した key の安定性と、key / count を同じ値で戻す条件付き再計上防止を示す。

Flow 接続は成立していない。bridge の batch history は空、item は pending、`lastAttempt` は開始前の値のままなので、現行 `BatchRecoveryStep.batchRecoverySendStarted` の source unknown と全 member dispatched guard を満たさない。`selectedUnknownBeforeStartCannotFlowRestartRecovery` はこの no-history 条件から restart event が出せないことを示す。代わりに初回 `.batchSendStarted` / singleton `.schedule` を使えば初回 send として記録され、process restart notice と recovery origin を表せないため採用していない。旧 `restoreSelectedUnknown` は `recordBatchStart` / unknown result を追加する仮想 dispatched 試作のまま保留する。

budget の key/count 一貫性は snapshot producer / restore caller の責務である。`RetryBudgetLedger.KeysConsistent` は計上 key の重複がなく、全 key が当該 batch に属し、key 数を counter が覆うという条件を表す。条件を満たす入力への一回の計上が条件を保つ補題はあるが、counter が特定 key の単位を実際に含むことや両方を原子的・耐久的に保存することは Lean からは分からない。key が snapshot にあるならその単位を count に含め、未計上 key を加算するなら入力 count から除外する必要がある。counter だけ先行すれば再計上、key だけ先行すれば過少計上になりうる。caller が attempt 起点世代、batch ID、ordered members、attempt ID と count / key ledger を同一 unknown attempt として引き継ぐ前提を置く。TS `inbox.restore` は batch 別 count を採用するだけで attempt key の照合・加算をしない。runtime 接続や保存は保証しない。

budget と stop gate は異なる単位・役割を持つ。budget は batch ごと、gate は batch を所有者として記録する一方で inbox 全体の selection を止める。#906 pinned head に沿う現行対応候補は次のとおり。

| 状態・event | 所有者と理由 | 更新・解除 | 通常 dispatch / operator resend |
|---|---|---|---|
| 自動 send の `invoked` | 対象 `ConductorInboxBatch` が `automaticRetryBudgetUnits` を所有する。batch A の計数は B に波及しない。 | matching batch の自動 invocation だけ加算。operator resend は加算対象外。restore reducer は caller が渡した count を採用する。 | 閾値に達した batch は自動選択不可。別 batch の通常 dispatch も共有 gate がなければ可能。 |
| 閾値未満の unknown | lifecycle が `attentionAttemptId` で該当 attempt の確認待ちを持つ。まだ `retryExhausted` gate ではない。 | `/recovery continue` 相当の matching confirmation が lifecycle attention を解除する。 | confirmation までは選択を止める。解除後は他 gate がなければ B の通常 dispatch が可能。operator resend には retry gate が別途必要。 |
| `retryExhausted` | 元 batch が所有する retry 停止理由。inbox の共有 `stopGates` に登録される。budget 値とは独立して残る状態。 | 閾値到達時、または operator resend の unknown / failure 時に追加・維持。成功 ack の commit または同 batch の明示 discard commit で解除。 | いずれかの gate がある間は通常 dispatch を止める。operator resend は対象 batch が retry gate を持ち、存在する全 gate がその batch の retry gate である場合だけ可能。 |
| `ackPending` | 成功結果を得た元 batch が所有する ack 停止理由。 | ack persistence 失敗時は gate を保ち retry action と通知を返す。commit 成功時は同 batch の `ackPending` / `retryExhausted` をともに解除し、items を inbox から確定除去する。 | ack pending 中は通常 dispatch を止め、retry gate と同居している間は operator resend も不可。 |
| `sizeBlocked` | preflight に失敗した対象 batch が所有する size 停止理由。 | preflight 失敗で追加して通知。明示 discard の commit 成功でこの gate だけを解除。失敗時は gate を維持する。 | A の retry gate に加えて B の size gate があれば A の operator resend も不可。B の discard commit 後も A の retry gate は残り、A の resend 条件だけが再評価可能になる。 |

`attention` と `retryExhausted` は別段階の同一フラグではない。前者は lifecycle が結果確認を待つ attempt 単位の状態、後者は batch が所有し inbox 全体を止める永続 gate である。閾値到達後の unknown では両方が立ち、confirmation は attention のみを外すため B は引き続き止まる。retry gate だけが残れば operator resend が可能になる。Lean の gate trace はこの両状態を分離し、A=2/B=0 から A の unknown で A のみ3へ進み、A gate が B を止める列、閾値未満で confirmation 後に B を通せる列、resend success で retry + ack gate が同居し ack commit まで dispatch を止める列、さらに B の size gate が A resend を止める列を形式化する。

形式側の `stepInboxGate` は #906 の stop-gate 専用 projection であり、TS 全 reducer の同値証明ではない。batch item の削除・tombstone、discard ID と batch membership の一致、実 persistence commit、通知配送、operator 操作の発生はこの Lean component が保証しない。#906 の復元 caller と per-attempt key の接続も未確認である。

この計数・gate 修正は Flow / dispatch 意味を直さない。既存仮想復元は依然として `recordBatchStart` を通し、実 `sendStarted` observation がない状態から item を dispatched にする試作である。これは実開始の観測とはみなさず、Flow 対応は未解決のまま保留する。`UnknownAttemptKey` が同じ論理 attempt の二重計上を防いでも、この state / observation の差は解消しない。`chargeUnknownAttemptOnce_idempotent` は key と counter が次の snapshot で一貫して保存される場合のモデル性質であり、snapshot producer、durable marker、restore caller の正しさは証明しない。

Flow の `.batchRecoverySendStarted` は直近 unknown batch attempt と、全 member が既に dispatched であることを要求する。`ObservationConsistent` / `BatchRecoveryObservationConsistent` も batch start / recovery の event、状態変更、member coverage を対応づける。従って、pending を保ったまま開始前 unknown を既存 recovery tag に接続する局所証明は現行 Flow から導けない。これを接続するには、unknown-before-start の意味を追加する Flow event / state rule、または selection を新規初回扱いする意味変更が要る。いずれもこの試作で選ばない。`NoAutomaticInputReplay` の operator-input ID 条件と mixed batch 全体の recovery 一貫性を同一視しない。

条件付きの post-restore path も、snapshot classification を `selectedUnknown` に固定した限定 domain に限られ、#855 の「全 reachable pending state」ではない。`RecoveryPossible` は指定 `initial` からの到達性を要するが、Flow に restore transition がなく、restore 後の projection を旧世代 state から到達させる関係は未定義である。予算閾値以上では現 core guard が automatic schedule / restart recovery を拒否し、operator resend は threshold を通る一方、既存 unknown ledger と batch eligibility を別途要求する。availability が false、attention が true、active lease が残る場合にも schedule は進まず、`recoveryContinue` は attention のみを解除する。通常 `.scheduled` は item / dispatch hold を検査し、restart recovery は ledger と member を検査する。停止・restore、これら他 gate、unknown-before-start の保持・解除を含む全域 RecoveryPossible は未証明である。

この表は証明済みの局所対応と未証明の全体性質を区別する。core は batch membership と attempt/result ledger を保持し、Flow の各 batch event に対する一段遷移を示すが、別々の core event を Flow の一つの batch event へ写す trace-level state relation は定義していない。schedule 後の未完了区間では、選択した全 item と batch ledger / attempt view が任意の有限 prefix にわたり保たれ、eligible な初回 dispatch・restart recovery・operator resend のいずれも reachable ledger invariant から全 member を Flow 一段遷移へ対応させる。operator input / worker の混在も member kind による除外なくこの局所定理に含まれる。既存 `mixedBatchRecoveryTrace` は具体値による有限例であり、全域証明の代用ではない。core は original request の member 順を保つが、Flow との observation coverage は `List.Perm` で示し、順序そのものを契約に加えない。`recoveryContinue` はモデル上の明示操作であり、process restart notice の実到着や durable restore を表さない。Flow relation 上の consistency theorem と core 全 trace に対する `NoAutomaticInputReplay` / `ObservationConsistent` の証明は別で、後者は未完了である。有限 lease theorem は matching `sendResult` を含まない区間に限り、単段 theorem は `sendStarted` による phase 変更と開始済み lease の結果による解放を区別する。今回の条件付き進行性では、selection 前の弱公平性と selection 後の実行層応答を独立した premise にし、完了済み batch 開始対応から一回の dispatch observation を導く。これは Flow fairness の移送でも、外部送信結果の保証でもない。selection 前に eligibility が途切れる実行、または lease 取得後に `sendStarted` を返さない実行は前提の外である。後続処理には matching `sendResult` による lease 解放が別途要る。永続化・process 再開・send invocation・外部副作用の重複は実行層の契約と検証に属する。stale 明示 reconnect の reducer stutter は全 state と effect の同一性を述べるが、TS が返す例外の観測は抽象化している。自動 callback の attempt 相関や runtime の再起動後挙動も証明しない。

batch と singleton Flow `.schedule id` の関係では、全 concrete prefix の一対一対応と、helper prefix を隠す macro 対応を分ける。前者には具体的な障害がある。core の `.schedule [a,b]` は両 item を pending のまま active lease を作り、dispatch 観測を出さない。次の matching `.sendStarted` が初めて両 item を同じ attempt で atomically dispatched にする。このため、各 core prefix をそのまま Flow の singleton schedule prefix に対応させられない。

一方、この障害だけから弱シミュレーション全般が不可能とは言えない。通常の初回 batch の2 member を仮に `a` / `b` とすると、Flow helper state を `f0=(a,b pending, lease none)`、`f1=(a dispatched, b pending, lease none)`、`f2=(a,b dispatched, lastAttempt は共に q, lease send q)` と置ける。`f0 → f1` と `f1 → f2` をそれぞれ `.schedule a` / `.schedule b` とし、各段で対象を pending から dispatched にして同じ q の観測を出せば、generic `ObservationConsistent` は各段で成立し、各 schedule 前の対象も `Eligible` にできる。ただし `f1` は対応する concrete core prefix のない仮想 state であり、core の active lease は helper 内に別途保持しなければならない。Flow lease を最初の singleton 後に `.send q` とすると、`b` は `LifecycleReady` でなくなり次の `.schedule b` は `Eligible` でない。従ってこの案には、完全な membership・cursor・共通 attempt・隠れた core lease を持つ有限 macro、macro 内の外部干渉禁止またはその個別モデル化、macro 完了時の endpoint state と連結 observation の原子的な照合が要る。helper prefix を concrete prefix と一対一対応させるものではなく、独立した macro relation と非空の `.schedule` witness を示す必要がある。

この初回送信案を mixed recovery にそのまま広げることはできない。recovery 前の `a` / `b` は共に `.dispatched` である。`.schedule id` の dispatch observation は `ObservationConsistent` の通常枝（pre-state が pending）に入らず、例外枝も `.restartRecoveryDispatch` / `.operatorResend` を event とし、さらに operator input に限定される。特に worker `b` はこの単一 ID 例外を使えない。recovery の正本 `BatchRecoveryObservationConsistent` は `.batchRecoverySendStarted` 一遷移について記録済み member 全件の coverage と state を要求するため、singleton schedule の列そのものでは満たさない。helper の途中に状態を pending へ戻す案も、現行の `ObservationConsistent` が許す遷移ではない。別の補助 relation から既存の atomic recovery step への macro 定理が成立するかは未証明で、現行 Flow contract を満たしたことにはまだできない。

`BatchRecoveryStep` は `Transition` の parameterized relation であり、通常 / recovery batch event の一段遷移を持つ一方、`.schedule id` の constructor はない。その relation を直接渡した `ScheduledDispatches` は schedule step が存在しないため空虚になり得る。これは実際の conductor batch が同性質を満たす証明ではない。`projectBatchInputEvent` も operator input 一 ID ごとの局所射影で、worker を含む batch 全体の trace relation ではない。

有限 concrete prefix については、選択後から matching `sendStarted` がない間、discard / dispatch 観測のない各 batch member の pending state と attempt view が保たれる（`scheduledBatchMembersRetainedAcrossPrefix` / `unstartedLeasePrefixPreservesSelectedItemAndAttemptView`）。その core `.schedule` を Flow dispatch とみなす対応はできず、実 reducer も `scheduleDoesNotDispatch` で dispatch を出さない。完了した区間は全 member の observation と state を一括対応できる（`completedBatchDispatchCorresponds`）。macro expansion を採るなら、helper の有限 prefix は abstract-only とし、その間の外部 event を許さず、macro boundary だけを concrete prefix と照合する必要がある。有限 member list 上で cursor が必ず進むことも必要条件になる。任意 event を macro 内で挟む場合の保存定理はなく、helper が stutter できる定義なら無限 divergence も排除できない。

無限 trace では、`selectedThenInfiniteTickRun_valid`、`selectedThenInfiniteTickRun_selectionWeaklyFair`、`selectedThenInfiniteTickRun_neverDispatches` が、reachable selection state からの無限 stutter counterexample を与える。停止は含まない。この suffix により選択公平性だけから send-start や dispatch を導けないことを示し、`conditionalCoreEventualDispatch` の `CoreSendStartedEventuallyResponds` を独立前提として残す。Flow `SchedulerFair` の継続 eligibility は core lease 取得後に成立しなくなり、selection fairness を lease 後の応答へ移送する根拠にはならない。仮に有限 macro helper を定義しても、helper が有限段で必ず閉じ、途中の scheduler interference を許さないことと、macro boundary trace から fairness premise を保存することは別々に証明する必要がある。現行の無限実行 theorem はその macro relation / fairness preservation を示さない。Flow/Spec と #918 の意味は変更していない。

### #897 での #855 性質の選定状況

| 扱い | 性質 | 理由・到達点 |
|---|---|---|
| conductor 対象として証明済み | `NoEventLoss` / `AcceptedEventRetained`、conductor 操作に限る `ReleaseIndependent`、`ReconnectRestoresAvailability` | それぞれ有限 trace の全域 theorem、対象操作の全遷移 theorem、有効な明示 reconnect event の全遷移 theorem がある。 |
| conductor 対象として局所証明、全体対応は未完了 | `ScheduledDispatches` | 完了した singleton macro interval の Flow 射影では同一遷移の dispatch を証明した。reachable scheduled / recovery / resend batch の開始も全 member 単位で対応する。一方、core の `schedule` は action と lease を作るだけで、Flow の単一 `.schedule id` と同一遷移の観測を出さない。任意 core trace・mixed batch を含む全体対応は未定義であり、完了扱いしない。 |
| conductor 対象として必要。条件付き core 定理あり、Flow bridge は未証明 | `ReconnectResumes` / `HoldExemptDelivered` | `conditionalCoreEventualDispatch` は core 上で選択前の継続 eligibility・選択弱公平性と、選択後の matching `sendStarted` 応答を分けて仮定し、一回の dispatch observation を導く。Flow の `EligibleUntilDispatch` / `SchedulerFair` からこれらの core 前提を移送する定理、reconnect / hold 操作との全域接続、後続 result による再進行は未証明。対象から除外せず未達を明示する。 |
| 今回の conductor 対象外 | operator core 固有の `ResumeWatchPreservesReportHold` と report / conversation hold 専用 `ReleaseIndependent` | #897 は conductor 側を先行し、operator core は Issue 本文の合意どおり次段に分けている。 |
| #855 の候補外だが更新済み batch 契約に関係 | `NoAutomaticInputReplay` / batch `ObservationConsistent` | Flow 側の operator-input projection theorem と batch consistency theorem は維持されている。core は recovery / resend の reachable 一段対応まで証明したが、全 core trace の input projection は未定義なので全体適合とは記さない。 |
| blocker・選択待ち | `RecoveryPossible` | 自然な full-lifecycle 射影では、selection 後・`sendStarted` 前の到達可能 pending lease が、RecoveryEvent に対応する操作だけでは eligible に戻らない。Flow の定義は transition 引数に依存し、#897 には全 event の射影がまだないため、反例はこの core 対応案に限って報告する。到達可能状態の除外、lease 解除 event の追加、Flow 命題または射影の見直しは意味と保証を変えるので conductor / operator 判断を待つ。 |

## 下部モジュール

Lake 設定は `formal/lean/lakefile.toml` にある。`Packages` library の `srcDir` は `Packages` で、`roots` に下部の module を列挙する。下部に Lean file を追加したら、拡張子を除いた `formal/lean/Packages/` からの相対 path（＝リポジトリの `packages/` からの相対 path と同じ）を Lean module 名にし、`Packages.roots` に明示して列挙する。たとえば `formal/lean/Packages/operator-agent/src/Contract.lean` は `«operator-agent».src.Contract` となる。

下部のファイルは、モジュールの `index.ts` があるディレクトリに対応する `formal/lean/Packages/` 配下のディレクトリに `Contract.lean`（外部契約）と `ContractChecks.lean`（局所の検証）の 2 本を置く。3 本目以降は必要に応じてそのディレクトリの直下に `formal/` を設けられる。たとえば conductor transition core の wire は `transition-core/formal/Wire.lean` にある。名前は PascalCase の単一識別子で、検証ファイルに `Spec` の語は使わない（詳細は ADR 0092 §4）。

ディレクトリ名にハイフンがある場合、その module name の component は `«operator-agent»` のように guillemets で囲む。`roots` に guillemets を含む module 名を指定できる一方、`globs` ではこの表記を扱えない。また、広い glob は `dist/` や `node_modules/` の Lean file まで拾うおそれがあるため、`globs` による自動探索は使わず `roots` を更新する。空の `roots` でも `Packages` target は build できる。`Packages` は `defaultTargets` に含まれており、今後列挙した module はルートの通常 build で検査される。

## 記述と検証

- mathlib に依存しない。標準ライブラリのほかに依存を追加する場合は Batteries / Plausible までとし、バージョンを固定して manifest を更新する。
- すべての定義・定理に、意図を説明する日本語の docstring を付ける。
- 性質の文面は `Flow/Spec.lean` に置き、証明は別ファイルに置く。Lean で文面を独立させる際は命題を定義し、別ファイルの定理でその命題を証明する。文面の変更は人のレビューを受ける。
- `sorry`、`native_decide`、標準外の公理を使わない。

[elan の公式手順](https://lean-lang.org/install/)で elan を導入し、`formal/lean/` で次を実行する。`formal/lean/lean-toolchain` に固定した版が使われる。

```sh
lake build
lake build --wfail
```

PR と main push の CI は独立した Lean job で `lake build --wfail` を実行し、既定 target の `Ensemble`・`Packages`・`conductorTrace` を検査する。コンパイル、`#guard`、警告を検出するものであり、TS 実装と Lean 契約の一般的な一致は保証しない。`BRIDGE.md` の `unmapped` や上下のズレは失敗条件にしない。現在の tree で TS と下部契約を照合する有限 trace suite は通常 CI の対象外である。実行方法と比較範囲は [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照する。

transition core の JSON wire を TypeScript と Lean の間で往復する fixture test は、CI の Lean job でも実行する。ローカルでは上記 build 後に次のように明示して実行する（通常の Vitest 実行では Lean が必須にならないよう skip される）。これは有限例の照合であり、全域証明ではない。値域・保証範囲と未証明事項は [BRIDGE.md](BRIDGE.md) を参照する。

```sh
ENSEMBLE_LEAN_WIRE_LAKE="$(command -v lake)" \
  pnpm --filter @agents-ensemble/core exec vitest run src/conductor/transition-core/boundary-wire-lean.test.ts
```

証明した各定理について、対象モジュールを import する Lean file に `#print axioms 定理名` を書いて、`formal/lean/` から `lake env lean 確認用ファイル.lean` を実行する。出力に含まれる公理が `propext`、`Classical.choice`、`Quot.sound` のみであることを確認する。公理への依存がない場合も許される。`sorryAx` を含むその他の公理は許されない。警告なしのビルドだけでは `native_decide` や標準外の公理を十分に検出できないため、ソースと公理の両方を確認する。

## TypeScript との対応

As-Is の変更には、対象モデルの文書または Issue に次の形式で対応表を残す。パスはリポジトリルートから記し、関数と定義を個別に対応させる。対応しない部分や抽象化も表の近くに説明する。

| TypeScript のファイル | 関数 | Lean の定義 |
|---|---|---|
| `packages/.../example.ts` | `example` | `Ensemble.AsIs.example` |

## lean-lsp-mcp

エージェントは [lean-lsp-mcp](https://github.com/project-numina/lean-lsp-mcp) を使う。プロジェクト単位の MCP サーバー `lean-lsp` として、次の 2 か所に登録してある（どちらも `uvx lean-lsp-mcp==0.33.0`。版は固定する）。

- Claude Code: リポジトリルートの `.mcp.json`。初回起動時にこのサーバーの利用を承認する。
- Codex: リポジトリルートの `.codex/config.toml`。Codex はプロジェクトが trusted のときにだけこのファイルを読む（`~/.codex/config.toml` の `[projects."<リポジトリのパス>"]` に `trust_level = "trusted"`）。`codex mcp list` に `lean-lsp` が出ることで確認できる。

使い方の前提は次のとおり。

- 事前に elan と [uv](https://docs.astral.sh/uv/) を導入し、`formal/lean/` で `lake build` を実行しておく。未ビルドだと初回の診断が遅く、タイムアウトしやすい。
- `LEAN_PROJECT_PATH` は設定しない。lean-lsp-mcp は対象ファイルの祖先にある `lean-toolchain`（`formal/lean/`）からプロジェクトを見つける。上部（`Ensemble/`）・下部（`Packages/`）とも同じ project root になる。
- 版を上げるときは `.mcp.json` と `.codex/config.toml` の両方を書き換える。ほかのクライアントでは、同じコマンドと引数をクライアントの設定に書く（[上流の設定例](https://github.com/project-numina/lean-lsp-mcp#setup)）。

編集後は `lean_diagnostic_messages` に対象ファイルを指定してエラー・警告を確認する。証明中は `lean_goal` にファイルと行・列を指定してその位置の証明状態を確認し、必要に応じて `lean_hover_info` で定義や型を調べる。MCP の診断に加え、上記のビルドと公理の確認を行う。

### 大きいファイルを読むとき

数千行のファイル（`Ensemble/ToBe/ConductorCore.lean` など）をまるごと読むと、エージェントのコンテキストがあふれる。次のように使い分ける（2026-12-08、版 0.33.0 で確かめた範囲）。

| したいこと | 使うもの | 注意 |
|---|---|---|
| ファイルが通っているかを見る | `lean_diagnostic_messages`（`severity: "error"`、`timeout_s` を指定） | 応答は短い。`partial: false` なら最後まで elaboration 済み。warning と `sorry` は、絞り込みを外さないと見えない |
| 何が定義されているかを見る | `lean_file_outline`（`max_declarations` で絞る） | |
| 定義の行番号を引く | `lean_declaration_file`（`context_lines` を小さく） | `def` の本体は返らない。返る宣言の範囲は先頭の 1 行だった。本体は、引いた行番号から通常のファイル読みで行範囲を指定して読む |
| ある語彙を探す | `lean_local_search`（`project_root` に `formal/lean` の絶対パスを渡す） | root が `formal/lean/` なので、リポジトリ直下の作業用 worktree（`.ensemble/worktrees/`、`.claude/worktrees/`）の複製は混ざらない（2026-12-09 に確認）。`index` が `consulted` でない空の結果は、不在の証明にならない。無いことを確かめるときは、該当する `inductive`／`structure` の定義を直接読む |

`lean_references`（変更の及ぶ範囲を見る）は、まだ試していない。
