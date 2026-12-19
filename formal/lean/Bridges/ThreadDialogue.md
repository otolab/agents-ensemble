# スレッドを介した対話と下部の接点（#1188・#1205）

上部 [`ThreadDialogue/Model.lean`](../OperatorAgent/ThreadDialogue/Model.lean) は共有スレッドの具体 view と性質を含み、[`ThreadDialogue/Agents.lean`](../OperatorAgent/ThreadDialogue/Agents.lean) はその上に二つの Agent の観測文脈を重ねる slice である。共有 Thread の三群については[個別・全体の独立外形と基底モデルの時刻なし対象部分の具体充足](../OperatorAgent/Thread/README.md)を別に示す。operator と assistant は独立した会話履歴を持つ LLM Agent(+harness) で、共有スレッドは各 Agent の外部媒体であり、共通 LLM 履歴ではない。

```text
user ⇄ [operator: LLM + harness] ⇄ 共有スレッド ⇄ [assistant: LLM + harness]
                                                        ↑ 外部イベント
                                                        ↓ 外部 conductor
```

operator は user 対話とスレッド操作、assistant は外部イベントとスレッド内容の入力・整理・記録、および conductor への送信を担う。判断と harness の受理・実行、通知と内容観測、UDS 受付と処理完了を区別する。共通骨格を比較するが、別 OS process、具体的な session 復元方式や統一 harness の実装を決めない。

受信イベントと送信先は抽象値で、受信元を識別せず、型で外部性を保証しない。既存下部は現行 operator-agent の局所同期判断であり、そのまま新構成の担い手に割り当てたものではない。#1207 の新しい下部は対応 TS export がない暫定設計で、実装一致は未検証。ここでの対応は静的な照合候補で、実装の構成・接続、上部への refinement や runtime の配送・保存の証明ではない。

| 区分 | 現行の材料と限界 |
|---|---|
| **現行で再利用済み** | operator-agent と Issue conductor は `ConductorAgent` factory の create / resume / send と `ConductorDispatchLifecycle` を使う（`packages/operator-agent/src/run-operator-agent.ts`、`packages/core/src/conductor/conductor-agent.ts`）。lifecycle はそれぞれ別 instance。factory 共有は同一履歴や同一 dispatch policy の根拠ではない。 |
| **新規の共通骨格** | `AgentHarnessContract` は受理・選択・提示・model send と、別寿命の外部試行を `stepHarness` でつなぐ。対応 TS export はなく実装一致は未検証。共通 API や統一 harness が完成したという意味ではない。hold / selection / ack は政策側の材料である。 |
| **政策差分** | Issue conductor は worker / permission / GitHub 等を扱い、operator-agent は user と複数 session の watch report を扱う。queue、hold、batch と優先順位は別。watch report の model send retry と外部依頼の結果不明後の再送禁止を混同しない。 |
| **unmapped** | 新二者の独立履歴・入力提示・判断と実行、共有スレッドの実装・通知・保存回復、通常文と送信内容の対応、実装と上部の接続。スレッド保存には新規の局所下部契約があるが実装ではない。現行 `send_operator_message` → live UDS の成功は相手 queue への受付であり処理・回答の完了ではない。 |

inq-11/12 を踏まえ、元書き込み単位を含む同一依頼の規則は確定せず、各境界の from / to / 内容の識別・重複・attempt / retry / 結果相関は [#1193](https://github.com/otolab/agents-ensemble/issues/1193) に分離する。上部は元スレッドとその書き込み、書き込みの author、送信する Agent、送信先 conductor と構成された内容を区別する。スレッド、Agent と conductor 宛先を同一視せず、出所と構成内容の対応を記すことと、意味理解の正しさ・同一依頼の判定を保証することを分ける。

`Agents.ContextIsolation` は観測層の各段で他 role の文脈を暗黙に変えない性質。この slice は operator 追記と assistant の LLM 呼び出しに基づく送信を判断と照合し、送信判断は一回消費する。出所・判断の照合を harness 全送信の gate にする意味ではなく、元書き込み ID は任意の追跡・表示用である。例は通常文から送信内容を構成する判断と送信試行、および不明後の新たな LLM 呼び出しをモデル内で示す。実行層との接続、意味の正確さや配送方式は保証しない。

| 上部の関心 | 既存の下部・実装との接点 | 未接続と区別 |
|---|---|---|
| 受信・内容整理・記録 | 現行 watch は snapshot 等を受けて report を作り、queue を通して一つの operator-agent の model に送る。`OperatorSelectionContract.selectPriority` は外部が準備した候補位置を選ぶ | **unmapped**: 二者への分離、スレッドの意味の判断、分割・統合、記録先、履歴の追記・保存。selection の局所優先順位はスレッドへの分類や書込成功ではない。候補の生成、非同期の受信・順序・欠落は下部の外。 |
| 未分類と general | 上部 `GeneralDecisionTargetsGeneral` は、assistant が一般話・未分類と判断した一回の選択とその追記試行を general 宛てに限定する。例は一件の記録と複数イベントの統合を示す | **unmapped**: 上部の判断入力と実際の意味判断・実行層の接続。Lean は判断の正確さ、選択後に試行まで進むこと、追記成功や一般的な最終配送を証明しない。general の常設とアーカイブ禁止を支える実装・保存も **unmapped**。 |
| 保留と通知 | `OperatorHoldContract.step` は会話と手動 report の二つの process-local gate および OR edge を返す。現行 queue が report の移動・通知を担う | **unmapped**: assistant harness への hold の実接続、operator の書き込みから assistant への通知・回復の実装。下部は履歴や通知の配送を保証しない。 |
| watch report の ack | `OperatorAckContract.step` は一回の ack の段階・retry と実行層への effect を返す。現行 runner / watch pool が effect と保存を扱う | **unmapped**: 新しいスレッドへの記録と ack の順序・同一性、失敗・再開時の責務。ack はスレッド記録の証拠でも、conductor への依頼の receipt でもない。 |
| 依頼と conductor 送信 | 既存 `send_operator_message` → UDS `operator.message.send` は相手 queue への受理を返す。`answer_live_open_question` は回答 API を使い、回答保存と dispatch receipt の条件は ADR 0036 にある | 新規下部の `stepHarness` は抽象的な試行と初回結果の取込みをつなぐが、UDS 実行を記述しない。実 ID・結果・自動操作の対応、新しい assistant による実行、不明の記録・異常結果返却と再送禁止の実行層接続は **unmapped**。一般 message の queue 受理と回答 API の success は同じではない。 |
| スレッド・既読の保存と停止 | `ThreadStorageContract` は保存確定済み抽象状態を、`RunningRead` は稼働中の既読と best effort の保存・復元を扱う。既存 watch state は別機能 | 追記履歴と通常停止・再開の限定射影は下記に示す。**unmapped**: 実保存・回収、実行層、既読位置等の上下の接続。inq-1 の確定済み状態引継ぎを維持し、inq-4 により保存の遅れた相手投稿は再開後に未読が再出現しうる。 |
| アーカイブと追記拒否 | `ThreadStorageContract` は general を常設し、archive 禁止、一覧除外と追記時の状態に基づく手動・自動の理由付き拒否を記述する | **unmapped（対応不明）**: 選択時の除外と、選択・archive・追記の実行層の接続。元の #1205 slice は拒否後の再処理を扱わない。#1220 の取込み再計画は下記の別 slice であり、配送を保証しない。 |

## assistant の入出力（#1220）

上部 `AssistantIO` の `Model` は具体 `advance` と性質を含み、独立外形は未分離。`Proof` はこのモデル上の性質であり、子による詳細化ではない。通知に thread ID だけを持たせ、保存済みスレッドの再読と内容取得を分ける。通知喪失後も再読できる例、operator 待機候補優先と Agent send 一本、OQ の直接 ref、送信前 attempt と三種類の結果を別段で示す。自然文からの送信先・内容の選択は assistant の判断として外から与え、意味判断の正しさや判断の発生を保証しない。通常文に依頼メタデータは要求しない。成功・失敗・unknown は外部観測であり、一般 message の受付と OQ 回答 API の結果は同義ではない。結果投稿がないことは unknown の観測ではなく、停止後に旧 attempt を再送せず、新しい判断を妨げない。

兄弟位置の `AssistantIngest.Model` は上部の具体モデルで、独立外形は未分離。`AssistantIO.Model` の投稿表現・`resolve`・derive された `BEq Post` を再利用する。型だけの共有ではなく、この import は両モデルの遷移の組み立てを示さない。両 view の `posts` が同一スレッドを表す接続も未証明。単一制御を前提に、報告と本文を含む計画を保存し、投稿ごとに全 payload の一致を確認して完了を積む。再配送は既存計画に合流し、各報告の非空の対象がすべて保存済みの場合だけ ack を開始する。計画に入らない報告の必達や記録は保証しない。`sources` が一件保存されたことは全投稿完了の証拠ではない。計画・完了を回収しないモデルであり、保持期限や実保存・安定 ID・ID 衝突回避は **unmapped**。保存済み状態を直接扱うこの slice と下部保存契約の合成や runtime 適合は証明していない。

hold・選択・focus・queue/batch・ack は assistant harness の責務。`AssistantIO` は待機候補の選択と単一 Agent 送信を表すが、hold・focus・batch 政策そのものはモデル化していない。下部の `OperatorHoldContract.step` は二つの gate と OR edge、`OperatorSelectionContract.selectPriority` は外部候補の局所選択、`OperatorAckContract.step` は一回の ack と retry 要求であり、通知・投稿・保存前後の順序・全体の直列化を保証しない。`AgentBoundary.AgentUse.serialPrompt` は呼出側の義務、`AgentHarnessContract` は一呼出の slice であり、assistant 全体の直列化の実接続は **unmapped**。

下部 `PostRef` は `(thread, entry)`、`resolve` は archive 履歴も読む。不存在 ref の保存を拒否しない。同一 thread の重複 entry ID は拒否し、ID の実割当と上下の識別の対応は **unmapped**。上部 `AnswerTarget` は missing / 非 OQ を区別し、直接参照から外部 conductor / question を解決できない場合は送信しない。下部の不透明 metadata と上部の意味内容・外部相関の変換は未接続。

送信結果の archive 競合は `AssistantIO` の `archive` → `reopenResult` → `saveResult` で表す。reopen や保存の失敗は成功ではなく、reopen は元スレッドだけに作用する。下部も同期 `reopen` を受付順へ加えるが、上部と下部の操作の合成や実行層の権限・保存は未接続。停止時に失われる未保存の結果観測の回収も未接続であり、結果記録の必達は示さない。

取込みの書込みエラーは `AssistantIngest.reportFailure` で表し、`decideUpdate` に渡された assistant の判断を `commitUpdate` で永続化するまで計画中の投稿を進めない。保存済みの投稿とその sources、report の同一性と、ack 済み報告の対象を保持し、別計画と投稿 ID を共有しない。移動した予定投稿を指す ref が保存済み投稿・更新案・他計画に残る更新は `referenceConflict` として拒否する。保存済み投稿自体の ref は書き換えられず、別計画の依存もこの一計画の更新だけでは直せない。判断待ちのままや再び失敗する経路もあり、その解消は保証しない。これは自動退避・自動 reopen や配送の必達ではない。判断の実際の発生・意味の妥当性、外部エラーの真正性と実保存は未接続。

## 共通骨格と各 Agent の政策（#1207）

[`AgentHarnessContract`](../Packages/core/src/agent-harness/Contract.lean) は #1207 限定で了承された仮の責務 path にある新規設計。対応する TS export はなく、将来の TS 配置・public API は決めない。`stepHarness` は Agent の受理 → 政策が指定する候補の選択 → 提示 → model send 要求 → 受付 → 結果を別段にし、外部 tool 試行の登録・相関・初回結果取込みをつなぐ。policy の候補生成・順序・batch・hold・ack は内蔵しない。context は provider 全履歴ではない。

| 主体 | 骨格で表す接点 | 政策・未接続 |
|---|---|---|
| operator | user と明示的なスレッド入力、model と tool の進行 | ユーザー対話、pull、スレッド操作。既読・保存・通知、実履歴への接続は未接続。 |
| assistant | 外部イベントと明示的なスレッド入力、model の tool 要求 | 意味判断・整理・宛先と内容。watch の取込み、記録・ack の順序、通知経路、実 tool 呼出と相関は未接続。 |
| Issue conductor | 外部入力の選択・提示、model と tool の進行 | worker・permission・GitHub 等、優先順位・batch・hold。現行 lifecycle / 実行層への接続は未接続。 |

各 Agent の文脈を独立に保持するのは外側の責務である。`AgentState` は一つの model 呼出を観測する slice であり、Agent 全体の同時呼出数を定めない。複数の進行と文脈を実際に管理する接続は未モデル化。上部 `ContextIsolation` と似た意図だが全履歴や接続の証明ではない。`OperatorHoldContract` / `OperatorSelectionContract` / `OperatorAckContract` は局所政策の材料であり、スレッド・新骨格へ接続済みではない。#1205 / PR #1206 の保存と既読の下部は別の設計であり、新骨格との接続や実装を保証しない。

### model send と外部試行

`requestModel` の effect と `modelAccepted` / `modelRejected`、`modelFinished` は model 側の段階。`CallId` は一 model 内の tool 呼出識別子である。`stepHarness` の新規要求は phase と現 model の使用済み call を検査し、抽象 ID 割当、waiting 記録、`(call, attempt)` 対応、使用済み call の登録、ID 付き送信要求を一同期遷移で返す。拒否は新状態も送信 effect も返さない。実 I/O と保存の atomicity は含まない。`stepAgent` / `beginAttempt` は補助であり、通常入口を外側で連結する前提ではない。model send lease と外部試行 ID は別である。

初回結果は ID と観測だけを受け、記録から owner・call を取り出す。元の未返却 `(call, attempt)` が現 model にあれば実行中 context に、model 終了後なら同 Agent の後続入力に取り込む。結果返却は未返却対応だけを消し、使用済み call は model 終了まで残す。同 model で同じ call の再要求は返却後も拒否する。model 終了は両者を消すが試行記録・allocator は保持し、次の model では同番号を fresh attempt で使える。新 model の同じ call 番号へ古い attempt の結果は混ぜない。実 ID・結果の対応と根拠の真正性、実送信や結果の到着・処理完了は外側に残る。

再送判定は waiting（結果待ち）・unknown（自動再送禁止）・failed（retry の政策判断）・accepted（受付済み）・missing（未知 ID）を区別し、送信 effect は出さない。missing を未送信の証拠にしない。外側が実操作を新規要求か既存試行の再送か正しく分類する必要があり、内容一致で新判断の別試行を拒否しない。確実な送信前失敗の retry 実行は未モデル化であり、禁止や全 tool API の完成を意味しない。

不明を既に返した後の遅延確定は元記録だけを更新し、Agent へ再提示しない意識的な判断で、model 終了後の初回結果とは別。未知 ID の結果、既知結果への重複・矛盾は拒否する（診断・保管は未決）。抽象 ID は owner と単調連番の組で、一 owner あたり一つの初期 harness と allocator を使う範囲を表す。複数 harness の所有・名前空間の実管理、実 ID への対応、再起動後の衝突回避、記録上限・失敗・欠落、結果の到着・回収は未接続。#1193 の旧 client、非同期取消し、記録の詳細、実装着手範囲はここで決定しない。

## スレッド保存の局所対応（#1205）

[`thread-storage/Contract.lean`](../Packages/operator-agent/src/thread-storage/Contract.lean) は実装前の仮の責務パスであり、対応する TS は存在せず、将来の TS 配置も決めない。下部は上部を import しない。下表は性質の局所対応で、上下の refinement、実保存や runtime の保証ではない。上部の `Content` は request 等の種別を維持し、下部の `Body` は text と不透明な metadata を持つ。下部は投稿 ID と ref を持つが、上部の識別子・各種別・属性をどう対応させるか、情報を失わない変換は未接続。

#1314 の [Thread/Storage.lean](../OperatorAgent/Thread/Storage.lean) は上部の四種の同期操作・停止・Read と外部条件を限定的に結ぶ。さらに [ThreadStorage.lean](ThreadStorage.lean) は、**外部の確定状態と下部の単一保存状態**の投稿を、順序付き `(Thread ID, assistant か否か)` に射影する `Related` を置く。同じ対象・投稿者・成功を指す上部・下部の追記と開始時の対応から、`appendSuccess` が終了時の対応と双方の直後の pull を導く。上部の `WriteStep` は実行・対象存在・非 archive 等の有効条件、下部の成功は稼働・対象存在・非 archive・投稿 ID 重複なし等の検証成功を含む。`appendFailure` は同じ対象・投稿者の対応と双方の既知失敗を条件に終了時の対応と上部不変を示す。拒否・停止を保存失敗と混ぜない。外部の観測と下部結果が同じ操作を表すこと自体は接続条件である。

`stopReadRestart` は、開始時の `Related` と上部の通常停止、下部の稼働条件から、提供される外部読取りの値を実際に導入した上部再開と、下部 `RunningRead.stopRestartPreserves` の再開後について同じ履歴観測を導く。[ThreadStorageChecks.lean](ThreadStorageChecks.lean) は非空追記成功→別の追記の既知失敗→停止→外部読取り・再開→双方の pull を一つの値列で示す。投稿者を変えた下部は関係を満たさない反例も置く。これはモデル内の証明・有限例であり実行層の相関や到達性の証明ではない。

この射影は本文・内容種別・下部の投稿 ID・ref・metadata・時刻、Thread の定義・archive と既読位置を落とす。本文が異なっても対応すると判定される例もある。従って、これらの一致、位置や未読の上下対応、一般的な置換、五操作／reopen の全域対応は示さない。`Laws` は親の `Connection.valid` から与えられるが、この中間関係そのものは親操作の詳細化ではなく、親の観測には引き続き ID 一意性の条件が必要である。下部の純粋 `pull` は対象存在を検査しないが、上部 `WriteStep` と稼働中の `RunningRead.pull` は存在を要求する。更新途中停止・読取り提供などの理想 IO 要求候補と採否未了の境界は [Thread の説明](../OperatorAgent/Thread/README.md#保存既読と-external-の接点1314) を参照する。

| 上部の性質・操作 | 下部の局所対応 | 残る境界 |
|---|---|---|
| `AppendOnly` | `stepKeepsPrefix` は五種の同期操作すべての一段で履歴 prefix を維持する | 局所の一段の性質。実行層が適用し、保存することは未接続。 |
| `ArchiveHidden` / `ArchivedRejects` | `listedNotArchived` / `archivedRejects` と `archiveBeforePost`。手動・自動を区別せず理由を返す | 選択と archive の実行層での競合、拒否後の処理は扱わない。 |
| `PermanentGeneral` / `GeneralArchiveForbidden` | `generalPermanent` / `generalArchiveForbidden` | 常設から追記成功や配送を導かない。 |
| `Read.ReadOnPull` | `RunningRead` は operator の自己投稿を未読から除外し、pull で相手の投稿を既読にする。保存あり・なしと自己投稿後の過去の相手未読を有限例で示す | 上下の既読 slice の射影・合成、初期位置の妥当性、実際の pull と occurrence の対応は未証明。上部 `Read.Step` は基底の pull に位置保存成功の観測を重ねられ、基底の一段そのものではない。物理保存は未接続。 |
| 同期保存 success / 受付順 | `step` は五種の操作・共通結果を扱い、`successApplied` と各 `*ImmediatelyReadable` は成功後の単一状態の読取りを示す。`OrderedWrites.run` は `RunningRead.write` を受付順に fold し、`runAppend` / `failureThenContinues` は失敗も消費し後続を処理する。`postBeforeArchive` / `archiveBeforePost` は両順序を示す | 上部 `Sync.Step` は基底の成功遷移を再利用し、保存失敗・停止を別に表す。上部の拒否は基底で扱う。上記の追記履歴射影を除き、上部 Sync・Read と下部の合成、route / recordUnknown、実受付順・保存完了観測は **unmapped**。モデルは物理 I/O や journal を定めない。 |
| `RestartPreserves` | `RunningRead.stopRestartPreserves` は保存済み抽象状態の引継ぎと保存位置からの復元を示す。保存が遅れれば未読が再出現する例を含む | 上記の通常停止後の履歴射影を除く上下・実行層への接続、既読位置の上下対応、物理 I/O・媒体回収は未証明。 |

同期 success は保存完了の外部観測を要し、更新済みの唯一の抽象状態を次の読取りが参照する。保存失敗・停止・理由付き拒否では状態を変更しない。これは物理 I/O、回収、観測の真正性や実際の進行の証明ではない。全五種を同じ抽象受付順に適用するが、実装キューを仮定しない。下部の純粋な `pull` は存在確認を要求せず、上部の pull と `RunningRead.pull` は存在を要求するため無条件の操作対応ではない。

watch 取り込み・通知経路・識別／重複／retry／相関の実行層への接続は、下部と新しい上部 slice を加えても **unmapped** のまま。保存や実行層の接続は対象外と決定したものではなく、対応不明として残す。

上部 view の `Nat` は抽象名であり、watch report ID、UDS request ID、試行 ID 等との同一性や重複排除を仮定しない。[inq-13](https://github.com/otolab/agents-ensemble/issues/1188#issuecomment-7690860435) は inq-5 を変更し、harness は結果不明を記録して異常結果として assistant に返し、当該試行を自動再送しない。operator への相談は LLM の方針であり強制しない。新しい LLM 呼び出しを不明・内容一致・元書き込み ID のために一律拒否しない。`autoReplayUnknown` と実試行・自動操作の対応、試行 ID 発行・ack / 不明 / 遅延結果の相関、実際の記録・返却・復元は #1193 に未接続。受付成功は UDS queue への受付までで処理完了ではない。watch report の at-least-once と ack retry は別境界であり exactly-once を意味しない。既存実行モデルについては [OperatorDispatch.md](OperatorDispatch.md)、局所対応の根拠と境界は [BRIDGE.md](../BRIDGE.md#operator-の局所コア実行層主体間の対応) を参照。
