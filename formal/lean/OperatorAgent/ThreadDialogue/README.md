# ThreadDialogue

[OperatorAgent の入口](../README.md) · [Lean の入口](../../README.md)

### 上部の具体設計モデル：スレッドを介した対話（#1188）

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/ThreadDialogue/Model.lean`](Model.lean) | 共有 view の具体 `Enabled` / `next` / `Step` / `Run` と性質。[三群の独立外形との対応](../Thread/README.md) |
| [`OperatorAgent/ThreadDialogue/Examples.lean`](Examples.lean) | モデル上の一般定理・有限 witness・`Decidable Enabled` instance の混在 |
| [`OperatorAgent/ThreadDialogue/Agents.lean`](Agents.lean) | 基底を再利用する二者の観測文脈の具体モデルと性質。外部 Agent 側との対応は未決 |
| [`OperatorAgent/ThreadDialogue/AgentsExamples.lean`](AgentsExamples.lean) | 観測モデル上の一般定理・有限 witness・判定 instance の混在 |
| [`OperatorAgent/ThreadDialogue/Read.lean`](Read.lean) / [`ReadChecks.lean`](ReadChecks.lean) | operator の投稿単位の既読、best effort の保存・再開と有限例・判定 instance |
| [`OperatorAgent/ThreadDialogue/Sync.lean`](Sync.lean) | 既存成功遷移を再利用する同期保存の上部 slice・有限例 |
| [`OperatorAgent/ThreadDialogue/Axioms.lean`](Axioms.lean) | 基底42定理・Agents 4定理の公理出力。通常入口・Lean CI では個別実行しない |

Agents・Read・Sync は基底モデルを再利用するが、基底の子による詳細化ではない。Agents の外部 Agent 側への所属は未決。AgentsExamples・ReadChecks・Sync は基底 Examples の fixture や判定 instance も利用する。Sync の Read import は明示的な Read 宣言の参照がないが、暗黙の効果は未検証で保持している。Read / Sync の合成、外部 Agent 適合・下部置換・runtime 適合は未証明。詳細は [上部スライス](README.md#スレッドを介した対話1188-草案) と [静的対応](../../Bridges/ThreadDialogue.md)。

## スレッドを介した対話（#1188 草案）

### 対象: operator-agent の構造と外部境界

[`ThreadDialogue/Model.lean`](Model.lean) は #1187 の共有スレッドを表す具体上部 view と性質を含む。共有 Thread の三群については[個別・全体の独立外形と基底モデルの時刻なし対象部分の具体充足](../Thread/README.md)を別に示す。[`Examples.lean`](Examples.lean) には一般定理・有限 witness・`Decidable Enabled` instance が混在する。[`ThreadDialogue/Agents.lean`](Agents.lean) はその上に、独立した会話履歴を持つ二つの LLM Agent(+harness) の入力・判断の観測文脈の具体モデルと性質を重ねる。[`AgentsExamples.lean`](AgentsExamples.lean) は一般定理・有限 witness・判定 instance を含む。[`ThreadDialogue/Read.lean`](Read.lean) は稼働中の operator の投稿単位の既読を重ねる。[`ThreadDialogue/Sync.lean`](Sync.lean) は四種の同期書込みについて基底の成功遷移を再利用し、保存失敗と停止を区別する。Read・Sync の合成は未証明。operator はユーザー対話・スレッド操作、assistant は外部イベントとスレッド内容の入力・整理・記録と外部 conductor への送信を担う。共有スレッドは両 Agent の外部媒体であって共通 LLM 履歴ではない。Agents / Read / Sync は基底を再利用するが、基底の子による詳細化ではない。AgentsExamples・ReadChecks・Sync は基底 Examples の fixture や判定 instance も利用する。Sync の Read import は本文に Read 宣言の明示参照がないが、暗黙の効果は未検証で保持する。Agents の外部 Agent 側への所属は未決。外部 Agent 適合・下部置換・runtime 適合も未証明。conductor 内部は対象外。

この観測層は session 全体の状態機械ではなく、停止・再開時の Agent 履歴の復元も対象外。別 OS process は要求しない。受信イベントと送信先は抽象値で、受信元を識別せず、型で外部性を保証しない。実装の構成・接続や通知・通信の必達も保証しない。inq-1〜4・6、inq-9〜13 と inq-13 による inq-5 の変更を反映し、#1188 の inq-14 で上部の日本語性質文面全体に合意を得た。assistant が内容・分割・統合・記録先を判断し、general は未分類にも複数イベントにまたがるまとめにも使う。意味の適切さはモデルでは判定しない。自動記録先の選択と追記試行を別の段にし、選択時のアーカイブ除外と追記時の拒否を分ける。実際の判断・実行との接続は [中間の対応表](../../Bridges/ThreadDialogue.md) に未接続として残す。

| 性質 | 条件と対応する例 |
|---|---|
| `Roles` | 作成・定義変更・アーカイブ・pull・ユーザー対話と依頼は operator、送信は assistant。`dialogueWitness` はこれらを含む一続きの履歴。`forbiddenRoles` は assistant の作成・対話を拒否。 |
| `Agents.ContextIsolation` | 一方への入力提示・判断は他方の観測文脈を変えず、共有媒体の操作はどちらの文脈も暗黙に変えない。`independentContextsWitness` は operator の入力・判断・追記、通知・内容観測、assistant への明示入力と通常文からの送信判断・送信試行をつなぐ。判断の発生・意味の正確さや配送は保証しない。 |
| `AppendOnly` | 書き込みは順序を保ち、訂正は後続の記録。`dialogueWitness` は同じイベントの記録後に訂正を追記する。 |
| `GeneralDecisionTargetsGeneral` | 未分類・一般話と判断した内容の選択と追記試行は general 宛て。`dialogueWitness` の `generalSingle` と `grouped`、および別宛先の選択を拒む `generalToOtherRejected`。判断の正確さ、判断自体の発生、追記完了は保証しない。 |
| `AutoSelectionExcludesArchived` / `AutoRouteRequiresSelection` | 自動記録先の選択時に存在し、アーカイブされていないことを要求し、自動追記試行はその選択と一致する。`selectionFacts` は選択可能例、アーカイブ済みの選択と選択の迂回の拒否例。`selectionArchiveRaceWitness` は選択後にアーカイブされてから追記を拒否する一続きの有限履歴。 |
| `PermanentGeneral` / `GeneralArchiveForbidden` | general は初期状態から存在し、アーカイブできない。`anyInitialGeneralAcrossRun` は初期条件を満たす任意の view からの有限履歴、`noGeneralArchive` は任意状態からの禁止、`generalArchiveRejected` は具体的な拒否例。`firstGeneralWitness` は他のスレッドを作る前に記録する一例。初期条件の general 先頭は view の表現であり、利用者向けの表示順ではない。`generalWriteFailureWitness` は常設でも書き込みが失敗する例。 |
| `ArchivedRejects` / `ArchiveHidden` | 追記時にアーカイブ済みなら手動・自動の追記を拒否し履歴を保つ。アーカイブを一覧から除く。`archiveFacts` と同じ履歴で確認する。自動追記の拒否例は、非アーカイブ時の選択後にアーカイブされた競合を示す。 |
| `NoticeNeedsPush` / `OperatorEntryNeedsNotice` | 通知生成、通知受領、同じ元スレッド付きの operator の書き込みの観測は別。`operatorMessageWitness` と `independentContextsWitness` は通常文の受領を示すが、通知・内容の本文配送方式や必達を保証しない。 |
| `Agents.SendConsumesDecision` / `SuccessNeedsAttempt` | Agent 観測経路では送信が一回の LLM 呼び出しの判断を消費する。`independentContextsWitness` は出所付き通常文と構成された宛先・内容の対応を示す。元スレッドは任意であり、受領・出所照合は harness 全送信の gate ではない。成功は UDS queue 受付までで、処理完了ではない。 |
| `UnknownIsReturned` / `UnknownDoesNotSettle` / `NoAutoReplayUnknown` | 不明観測は成功・失敗とせず異常な tool 結果を記録・返却し、不明試行の harness 自動再送を禁止する。`noAutoReplayInRun` はモデルの任意有限履歴を対象とする。`unknownThenNewCallWitness` は不明後の自動再送拒否と、新たな LLM 判断による同内容送信を対に示す。operator 相談は LLM の方針で、実行や必達を保証しない。 |
| `Sync.Step` | 有効な四種の書込みの success は保存完了の外部観測を要して基底の成功遷移を使い、失敗・停止は view を保つ。追記 success 直後の pull は更新を観測する。基底の route / recordUnknown、Read slice や下部との合成は未証明。 |
| `Read.ReadOnPull` | 稼働中の operator の pull は、その時点のスレッドの相手投稿を既読にする。自己投稿は未読対象外で、自己投稿は過去の相手未読を消さない。位置の保存は best effort で、記録されなければ再開後に未読が再出現しうる。`ReadChecks` は保存あり・なしの経路を示す。 |
| `RestartPreserves` | 基底 view は保存済み本体と位置を保持し、基底の一時状態を消す。`Read` slice は再開時に保存位置から稼働中の位置を復元する。`restartFacts` は一経路であり保存実装や媒体回収の保証ではない。`positionMayLag` は保存位置が遅れる基底の例。 |

[inq-13 の決定](https://github.com/otolab/agents-ensemble/issues/1188#issuecomment-7690860435) により、inq-5 の「operator の判断に戻す」は強制された許可 gate ではなく、保証しない LLM 方針に変更された。`autoReplayUnknown` は不明となった同じ試行を harness が新しい LLM 呼び出しなしに送り直す**試み**を表し、この事象は拒否する。実際の試行・結果・自動操作を正しくこの事象に対応付けることは外部責務であり、具体的な試行 ID と相関は [#1193](https://github.com/otolab/agents-ensemble/issues/1193) に未接続。`send` は新しい LLM 呼び出しからの送信として区別する。本文一致や元書き込み ID による拒否、重複排除、送信前の明確な失敗時の retry 方針は定めない。`lastUnknown` は一つの結果の観測であり、保存方式・複数試行の台帳ではない。

### 旧性質からの対応

| 旧定理・性質 | 変更理由と核の移行先 |
|---|---|
| `sendRequiresRequest` / `SendRequiresRequest`、`sendRequiresOrigin` / `SendRequiresOrigin` | 値の一致や元 thread の受領を harness の全送信条件にしないため削除。`independentContextsWitness` は出所付き受領から判断・送信までの観測経路として対応を残す。 |
| `differentRequestRejected` / `unreceivedOriginRejected` | 内容の違いや未受領の出所による送信拒否を全体規則にしないため削除。Agent 経路の一呼び出しと判断の対応は `SendConsumesDecision` に残す。 |
| `unknownBlocksSend` / `noSendWithoutDecision` / `FocusCoverage` | 新たな LLM 呼び出しまで止める条件を削除。核は不明試行の harness 自動再送に限定した `NoAutoReplayUnknown` / `noAutoReplayInRun` に移す。事象と実試行の相関は #1193 に未接続。 |
| `unknownUntilDecision` / `unknownAcrossRun` / `retryNeedsUnknownRecord` | operator 許可までの全送信停止・スレッド記録の必須化を削除。不明の観測と異常結果の記録・返却は `UnknownIsReturned`、成功・失敗との分離は `UnknownDoesNotSettle` に残す。 |
| `UnknownNeedsAttempt` / `UnknownRecordNeedsOrigin` / `SuccessNeedsAttempt` | 値の一致は個別試行の証拠ではないと限定し、元 thread を任意に変更。スレッドの不明記録は最新の異常結果に対応する任意操作。受付の意味は queue まで、試行相関は #1193 に未接続。 |
| `focusedClassificationWitness` / `staleUnknownRecordRejected` / `unknownRestartWitness` | 上記 gate と許可の例を削除。`unknownThenNewCallWitness` に自動再送拒否と新判断の可能経路を対で示す。結果の実保存・停止後の相関復元は未接続。 |

`distinctOriginsWitness` の二つ目の送信と不明観測は同一中間状態からの別分岐であり、出所や内容の値で個別試行の同一性を決めない。

`dialogueWitness` は同じ `Step` と初期状態の一続きの有限履歴で、一イベントを別の内容として二つのスレッドに分ける例（`splitFacts`）、複数イベントの接続エラーを general にまとめる例（`groupedFacts`）を含む。内容の意味は抽象値で、`RouteIntent` はイベント全体の固定分類ではなく一回の自動追記に向けた判断である。`selectRoute` は選択時の判断・参照元・宛先・内容を一つ保持し、`route` は一致する選択を使って消費する。別の選択で上書きでき、停止時には消える。この一枠はモデルの観測であり、実装のキューや同時処理数を定めない。選択後に試行へ至る進行は保証しない。書き込み成功か失敗かは `route` の外部入力であり、失敗時は履歴を変えない。例が実際に選ばれることや、全イベントの記録、exactly-once、最終配送を示さない。送信の成功・失敗の観測は外部から与えた根拠を前提とする。`lastUnknown` は異常結果の記録・返却の抽象観測で、`recordUnknown` によるスレッドへの追記は任意。返却後の LLM 入力提示は別段である。実際の結果・試行の相関、保存先・再開後の復元や遅延結果の処理は未接続。operator 相談や判断の意味的妥当性は保証しない。定義変更の競合、通知再送、ID・重複、実際の保存 commit 根拠等は未決・未接続。
