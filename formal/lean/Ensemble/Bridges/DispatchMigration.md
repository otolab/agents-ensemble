# dispatch モデルの移行記録（#1130）

基準は `f26304c6`。この記録は移行対象を追跡するもので、TS と Lean の同値や全定義の意味保存の証明ではない。残りの履歴・観測・反例は移行途中で、`Ensemble/AsIs/` にある。

## 土台の対応

旧ファイルは `Ensemble/AsIs/`、移行先は `Ensemble/Bridges/`。各宣言の名前空間も `Ensemble.AsIs.<旧名>` から `Ensemble.Bridges.<旧名>` に変更し、末尾の宣言名は保つ。旧 module / 名前空間の互換入口は設けていない。残りの `AsIs` 側は新しい名前を参照する。

| 旧ファイル | 移行先と分割 | 基準棚卸しの対象 |
|---|---|---|
| `ConductorDispatchLifecycle.lean` | `ConductorDispatchLifecycle.lean` と `ConductorDispatchLifecycleChecks.lean` | def 16、inductive 6、structure 6、guard 10、eval 7 |
| `ConductorQueue.lean` | `ConductorQueue.lean` と `ConductorQueueChecks.lean` | def 16、structure 3、guard 6、eval 2 |
| `OperatorDispatch.lean` | `OperatorDispatch.lean` と `OperatorDispatchChecks.lean` | def 52、inductive 2、structure 7、guard 26、eval 5 |
| `Composition.lean` | 状態・遷移と `run` を `Composition.lean`、残りの局所定理・fixture・有限検査を `CompositionChecks.lean` | def 14、inductive 2、structure 2、theorem 15、guard 34 |
| `ConcreteTrace.lean` | `ConcreteTrace.lean` | def 3、inductive 1、structure 2、theorem 14 |
| `RecoveryProjection.lean` | `RecoveryProjection.lean` | def 5、theorem 4 |

対象6本に `example` はない。旧6本と新ファイルを、名前空間・import の変更、分割で加えた namespace と説明を除いてソースとして比較し、定義・定理・fixture・guard・eval の本文が一致することを確認した。上表の数はソース上の字句棚卸しであり、Lean が生成する補助宣言の数ではない。`#eval` は出力であり、assertion ではない。今回、宣言や検査の廃棄、前提・探索値域の変更、意図的な定義・命題の意味変更はしていない。この比較と build は一般的な TS 対応の証明ではない。

主体別の検査は実行モデル側の `Lifecycle`、`Driver`、`Queue`、`Runner` やその操作を使うため、既存の下部契約のみで閉じた検査として移していない。未使用候補を含む既存の独立した queue 操作等も廃棄せず残した。各宣言の最終的な責務・廃棄の要否は、TS と下部の対応を個別に確認する。新しい下部契約は追加していない。

`CompositionChecks` には後続ファイルが使う fixture と補題もあるため、移行途中のそれらのファイルは `CompositionChecks` を import する。後続の検査配置時に依存を整理する。全検査は現在 `Ensemble.AsIs` 入口から import される。

## 責務と未接続

- `ConductorDispatchLifecycle`: lease・availability・confirmation の判断は下部 `ConductorTransitionContract.stepConductor` に委譲。`coreState` は各操作で組み立て直し、`inboxBlocked=false` と停止関連の既定値を使い、`started` / `lastResult` などを連続保持しない。token・attempt・失敗分類、claim → inbox → settle は限定実行モデルが扱う。通知 listener の例外、durable inbox gate、再入や snapshot の所在不確定は未接続。
- `ConductorQueue`: 下部 `Selection` の event・batch 型を使い、hold の射影と選択を下部に委ねる。queue / held の移動、idle 判定と lease 取得後の除去はモデル側。waiter・通知・予約の内部は未接続。
- `OperatorDispatch`: hold、候補の優先選択、ack の局所遷移はそれぞれ既存下部へ委譲。候補生成・期限・queue 移動・commit・runner 状態はモデル側。ack の phase と回数を写すが、下部が返す effect は実行しない。clock・lock・永続化・再起動と全 callback 順序は未接続。
- `Composition`: 二つの独立した主体と外部結果を合成する。`operatorBeginCommit` は選択・予約可否・lease 取得を一遷移とし、user / frozen batch の commit もその中で行う。非 frozen report の `operatorCommitApply` は別遷移。これは TS の全 await・例外に対する原子性保証ではない。
- `ConcreteTrace`: 具体状態を保つ実行を射影する。`projectedStep` の各端点の存在だけから、抽象実行を同一の具体履歴に逆向きに持ち上げられるとは限らない。`noAutomaticInputReplay_concrete` は `NoAutomaticInputReplay` を明示的に仮定する条件付き定理で、具体モデルでの仮定成立は未証明。
- `RecoveryProjection`: `observe` は lease を `none`、項目・held・履歴を空などに固定し、runner の停止を落とす。`same_observation` と `no_lift` はこの射影と recovery continue に限る。

## 代表経路と有限探索

`CompositionChecks` の commit 待機中停止の固定 guard は、初期 `operatorCanInspectRecovery=true` から user input → begin commit → stop request → committed stop を実行する。予約・lease の解放、停止、pending への user 復帰を検査する。user の復帰は `Composition.step` の `operatorCommitStopped` にあり、report 用 `Queue.rollbackBatchCommit` に置き換えていない。別の固定 guard は report commit 前の停止も検査する。これらは固定例であり、一般的な保持性や TS の全停止経路を証明しない。

| `CompositionChecks` の探索 | 開始状態 | 操作と深さ | 検査範囲 |
|---|---|---|---|
| resume | `{}` | `resumeAlphabet` の固定7操作、長さ3以下400列／4以下2801列 | 対象外状態の保持、物理 held と hold の関係 |
| turn limit | `turnLimitBlocked`（完了 send と成功 reconnect 後、上限1） | `limitedRecoveryAlphabet` の固定10操作、長さ4以下11111列 | turn 数と待機 worker が残るか |
| reconnect | `{}` | `reconnectAlphabet` の固定8操作、長さ4以下4681列 | 受理された成功結果後の availability |

これらの件数と入力は元の guard をそのまま移したものであり、TS runtime の到達性や無限実行の公平性を証明しない。

## 今回の確認

- クリーン後の `lake build` と `lake build --wfail` は成功した。既定入口が上記の check module と残る `AsIs` をビルドする。
- 移行した theorem 33 件の `#print axioms` は、公理なし、または `propext`・`Classical.choice`・`Quot.sound` のみだった。
- `Packages/` に `Ensemble` の import、移行先 `Bridges/` に `AsIs` の import は検索上ない。`Composition.md` の TUI `.tsx` 2 パスも実在を確認した。
- TS の全経路との同値、探索ケースの TS runtime 到達性、具体モデルが上部の条件付き定理の仮定を満たすことは検証していない。

## 次段階

`ObservedHistory`、`ObservedLoss`、`StoppedRecovery`、`HistoryRecovery`、`ObservationAudit`、`FairExecution`、`DelayedRetry`、`ReconnectExploration`、`Counterexamples` を内容ごとに整理し、宣言・例・有限探索と廃棄理由を追う。単一モジュールに閉じる検査は対応する既存下部へ、合成・観測・不接続は中間へ置く。後続が完了してから `AsIs` と暫定的な import 構成を除去し、索引・対応表を最終整合させる。
