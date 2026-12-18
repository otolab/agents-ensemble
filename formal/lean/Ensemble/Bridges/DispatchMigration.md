# dispatch モデルの移行記録（#1130）

**#1238:** この文書と台帳は移行時点の履歴。以後、部分 lifecycle の confirmation は除去され、三状態による判定に変更した。旧名称や statement の現存・意味保存、TS との同値を示さない。

基準は `f26304c6`。この記録と [宣言・匿名検査の対応台帳](DeclarationLedger.tsv) は移行対象を追跡するもので、TS と Lean の同値や全定義の意味保存の証明ではない。旧 `AsIs` 入口はなく、既定入口は移行した検査も含む。

**移行後の削除:** ADR 0098 / 0099 と衝突する旧規則 `NoAutomaticInputReplay` / `ObservationConsistent` を上部から削除したのに合わせ、それらを前提または結論に持つ 4 定理（`ConcreteTrace` の `noAutomaticInputReplay_concrete`・`requeueOnTick_inconsistent`・`requeue_requires_incomplete_result`、`DelayedRetry` の `fixture_observation_consistent`）を削除した。台帳の該当 4 行は移行時点の記録であり、移行先の宣言はいまは無い。以下の件数も移行時点のものである。

## 土台の対応

旧ファイルは `Ensemble/AsIs/`、移行先は `Ensemble/Bridges/`。各宣言の名前空間も `Ensemble.AsIs.<旧名>` から `Ensemble.Bridges.<旧名>` に変更し、末尾の宣言名は保つ。旧 module / 名前空間の互換入口は設けていない。

| 旧ファイル | 移行先と分割 | 基準棚卸しの対象 |
|---|---|---|
| `ConductorDispatchLifecycle.lean` | `ConductorDispatchLifecycle.lean` と `ConductorDispatchLifecycleChecks.lean` | def 16、inductive 6、structure 6、guard 10、eval 7 |
| `ConductorQueue.lean` | `ConductorQueue.lean` と `ConductorQueueChecks.lean` | def 16、structure 3、guard 6、eval 2 |
| `OperatorDispatch.lean` | `OperatorDispatch.lean` と `OperatorDispatchChecks.lean` | def 52、inductive 2、structure 7、guard 26、eval 5 |
| `Composition.lean` | 状態・遷移と `run` を `Composition.lean`、残りの局所定理・fixture・有限検査を `CompositionChecks.lean` | def 14、inductive 2、structure 2、theorem 15、guard 34 |
| `ConcreteTrace.lean` | `ConcreteTrace.lean` | def 3、inductive 1、structure 2、theorem 14 |
| `RecoveryProjection.lean` | `RecoveryProjection.lean` | def 5、theorem 4 |

対象6本に `example` はない。旧6本と新ファイルを、名前空間・import の変更、分割で加えた namespace と説明を除いてソースとして比較し、定義・定理・fixture・guard・eval の本文が一致することを確認した。上表の数はソース上の字句棚卸しであり、Lean が生成する補助宣言の数ではない。`#eval` は出力であり、assertion ではない。今回、宣言や検査の廃棄、前提・探索値域の変更、意図的な定義・命題の意味変更はしていない。この比較と build は一般的な TS 対応の証明ではない。

主体別の検査は実行モデル側の `Lifecycle`、`Driver`、`Queue`、`Runner` やその操作を使うため、既存の下部契約のみで閉じた検査として移していない。未使用候補を含む既存の独立した queue 操作等も廃棄せず残した。後段の履歴・観測・探索も実行モデルや上部との関係を使うため中間に置き、単一の既存下部契約に閉じた検査として移したものはない。新しい下部契約は追加していない。

`CompositionChecks` には他の中間モデルが使う fixture と補題もあるため、それらは同モジュールを import する。これは下部への接続の証明ではない。全検査は `Ensemble.lean` 入口から直接または推移的に import される。

## 責務と未接続

- `ConductorDispatchLifecycle`: lease・availability・confirmation の判断は下部 `ConductorTransitionContract.stepConductor` に委譲。`coreState` は各操作で組み立て直し、`inboxBlocked=false` と停止関連の既定値を使い、`started` / `lastResult` などを連続保持しない。token・attempt・失敗分類、claim → inbox → settle は限定実行モデルが扱う。通知 listener の例外、durable inbox gate、再入や snapshot の所在不確定は未接続。
- `ConductorQueue`: 下部 `Selection` の event・batch 型を使い、hold の射影と選択を下部に委ねる。queue / held の移動、idle 判定と lease 取得後の除去はモデル側。waiter・通知・予約の内部は未接続。
- `OperatorDispatch`: hold、候補の優先選択、ack の局所遷移はそれぞれ既存下部へ委譲。候補生成・期限・queue 移動・commit・runner 状態はモデル側。ack の phase と回数を写すが、下部が返す effect は実行しない。clock・lock・永続化・再起動と全 callback 順序は未接続。
- `Composition`: 二つの独立した主体と外部結果を合成する。`operatorBeginCommit` は選択・予約可否・lease 取得を一遷移とし、user / frozen batch の commit もその中で行う。非 frozen report の `operatorCommitApply` は別遷移。これは TS の全 await・例外に対する原子性保証ではない。
- `ConcreteTrace`: 具体状態を保つ実行を射影する。`projectedStep` の各端点の存在だけから、抽象実行を同一の具体履歴に逆向きに持ち上げられるとは限らない。旧規則を仮定していた条件付き定理 `noAutomaticInputReplay_concrete` は、旧規則とともに削除した。
- `RecoveryProjection`: `observe` は lease を `none`、項目・held・履歴を空などに固定し、runner の停止を落とす。`same_observation` と `no_lift` はこの射影と recovery continue に限る。

## 代表経路と有限探索

`CompositionChecks` の commit 待機中停止の固定 guard は、初期 `operatorCanInspectRecovery=true` から user input → begin commit → stop request → committed stop を実行する。予約・lease の解放、停止、pending への user 復帰を検査する。user の復帰は `Composition.step` の `operatorCommitStopped` にあり、report 用 `Queue.rollbackBatchCommit` に置き換えていない。別の固定 guard は report commit 前の停止も検査する。これらは固定例であり、一般的な保持性や TS の全停止経路を証明しない。

| `CompositionChecks` の探索 | 開始状態 | 操作と深さ | 検査範囲 |
|---|---|---|---|
| resume | `{}` | `resumeAlphabet` の固定7操作、長さ3以下400列／4以下2801列 | 対象外状態の保持、物理 held と hold の関係 |
| turn limit | `turnLimitBlocked`（完了 send と成功 reconnect 後、上限1） | `limitedRecoveryAlphabet` の固定10操作、長さ4以下11111列 | turn 数と待機 worker が残るか |
| reconnect | `{}` | `reconnectAlphabet` の固定8操作、長さ4以下4681列 | 受理された成功結果後の availability |

これらの件数と入力は元の guard をそのまま移したものであり、TS runtime の到達性や無限実行の公平性を証明しない。

## 履歴・観測・探索の移行と台帳

`ObservedHistory` は状態・射影と release / 停止 / replay の3検査に分けた。`FairExecution` と `ReconnectExploration` はモデルと検査に分け、残りは同名の中間 module に移した。旧 `Counterexamples` の停止・履歴・reconnect の節は、それぞれ `StoppedRecovery`、`HistoryRecovery`、`ReconnectRecoveryChecks` に移した。旧 commit 停止節の説明は `ObservedLoss` に残す。専用の反例置き場は設けない。

[DeclarationLedger.tsv](DeclarationLedger.tsv) は基準の旧ファイル・行・種類・名前・元ファイル SHA-256 と移行先ファイル・行を記載する。匿名 `example`・`#guard`・`#eval` も旧行を鍵に含む。字句上の対象は def 221、structure 25、inductive 17、theorem 92、example 3、guard 145、eval 14 の計 517 件で、すべて移動し廃棄はない。Lean が自動生成する宣言を数えたものではない。名前空間・import・分割用 wrapper と追記コメントを除いた本文を基準と比較し、一致を確認した。字句台帳と比較は意味保存の形式証明ではない。探索の開始状態・alphabet・深さ、命題の前提、#eval の式も変えていない。

| 限定した検査・反例 | 保持する理由と範囲 | 現行の下部・TS との照合 |
|---|---|---|
| `RecoveryProjection.no_lift`、`StoppedRecovery.no_concrete_eligible_recovery` | 同一 concrete state の対象10操作の任意有限列、または指定射影での不接続を証明。再起動・teardown は対象外 | lifecycle 下部は停止した runner 全体を定義しない。`run-operator-conversation.ts` の待機・stop と `operator-watch-dispatch.ts` の user-only retry を静的照合。失敗・確認待ち後の入力は既存 recovery test で確認したが、同じ test で停止まで通す TS runtime 到達性は未確認 |
| `HistoryRecovery.no_fixed_transition_exact_correspondence` と2 example、`ObservationAudit` | stopped / live の到達モデル列が同じ限定観測に写り、限定操作での回復可能性が違う。抽象遷移の選び方や別観測全般の不可能性、#855 の反例ではない | 同じ stopped と live の例に依存。停止の実行到達性と射影の TS 全域対応は未確認。availability に停止を畳む候補は既存 lifecycle availability の値を変えることを guard で区別 |
| `ObservedLoss.selectedWithoutDispatch` と選択後停止 | input 受理・選択後に選択印はあるが送信開始印はない固定列。schedule を選択に対応させる場合の `ScheduledDispatches` への影響は、その対応自体が未確定 | operator selection 下部は候補選択までで commit・send を含まない。`run-operator-conversation.ts` では選択・commit・send は別処理であり、停止や commit 結果の test はあるが、このモデル列の一対一の TS runtime trace は未確認 |
| `ObservedHistory.frozen_blocks_other_report` | 抽象状態で項目 a が frozen、b が非 frozen の pending report なら b は eligible でないと証明。物理 frozen と項目別 eligibility をそのまま保つ候補射影の制約であり、すべての観測や `ObservationConsistent` の不可能性ではない | operator selection 下部と `operator-dispatch.ts` は session 別候補を選ぶ。抽象側の単一 frozen / retry との全域接続、別 session を含む当該列の TS runtime 到達性は未確認 |
| `FairExecution.fair_selection_without_progress_not_delivered` | `ScheduledDispatches` を欠く対照モデルで、公平な選択のみでは配信できないことを証明 | `Composition.step` や TS runner の経路ではない。runtime 到達性を主張しない |
| `DelayedRetry.fixture_tick_changes_lease` | 固定 fixture で tick に写した settle が lease を変えるため、tick 不変性という追加条件には使えないことを証明。元仕様にその追加条件があるとは主張しない | `Composition` の report failure / retry の限定状態を利用。下部 send との一般的な遷移対応や TS runtime trace は未検証 |
| `ReconnectExploration` と `ReconnectRecoveryChecks` | 成功 reconnect 後も cap / hold が残る固定例。`EligibleUntilDispatch` を満たさず、弱公平性付き #855 命題の反例ではない | 下部 selection・send と `session-policy.ts` / `select-dispatch-batch.ts` / `conductor-session-driver.ts` の分岐を照合し、policy・selection のテストを実行。runner 全体の無限待機の TS 到達性は未検証 |
| report retry 待機中の input・EOF・停止 | `StoppedRecovery.stopAlphabet` の固定3操作、長さ2以下の13列では対象例なし。全値域の最小性ではない | watch test は retry lock 待ち中の EOF と終了を実行確認するが input 2 を追加しない。追加入力の残存はモデルと静的経路であり同一 TS test の結果ではない |

#1129 ですでに除去された「commit 後・send 前停止で user input が失われる」旧反例3本は、今回の廃棄ではない。現行の `run-operator-conversation.ts` は commit が stopped / false なら `abortUnsent` を通して provisional user を rollback、予約を解放し lease を中止する。`ObservedLoss.after_pending` は固定入力の model guard、`run-operator-conversation.test.ts` は commit と stop の順序ごとの入力保持を確認する。これらは全例の保持定理ではない。以前の判断と理由は [#1129 の記録](https://github.com/otolab/agents-ensemble/issues/1129#issuecomment-7534196169) を参照。

reconnect の最短性は、`start`（turn 上限 1）と `alphabet` の固定4操作で長さ3以下85列、復帰例は `blocked` と別の固定4操作で長さ3以下85列に限る。上限 0 / 2 と hold 解除の対照も同じ固定条件である。全状態・全操作・全値域を探索していない。

## 検証と残る限界

- `lake clean` 後の `lake build` と `lake build --wfail` が成功した。
- 既定入口から全 Bridges module に到達し、`Packages/` の推移的 import に `Ensemble`、`Ensemble.Flow` の推移的 import に下部 module はない。旧 namespace / import は Lean source から除去し、`Composition.md` の TUI `.tsx` 2 パスの存在を確認した。
- 92 定理の `#print axioms` は公理なし、または `propext`・`Classical.choice`・`Quot.sound` のみ。`#eval` は出力であり assertion ではない。
- `pnpm build`、operator の conversation / dispatch test、指定の recovery・watch test、core policy / selection test と conductor の有限 trace 照合が成功した。個々のテスト範囲は上記のとおりで、TS 全経路との同値ではない。
- TS runtime 到達性、全遷移の refinement、無限実行の公平性は引き続き未検証。
