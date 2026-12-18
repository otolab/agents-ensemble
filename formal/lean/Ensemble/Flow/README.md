# 上部スライスの読み方

> 既存の上部スライスごとに、何を述べ、何を述べないかを置く。Shutdown、SessionResume、RetryBudget、DispatchRecovery、AssistantIO、AssistantIngest と ThreadDialogue の8本は `Flow/` から切り離している。一覧は [formal/lean/README.md](../../README.md)。

## Pi への送信（#1210）

[`AgentBoundary.lean`](../../External/Runtime/AgentBoundary.lean) は ensemble が採用する `PromptSpec` / `AbortSpec`、論理永続列と注入の契約を、Pi の観測モデルと独立に宣言する。成功は prompt resolve と接続面に提供された今回最終応答の正常 stop であり、成功時の旧列保持・今回入力と応答の追記、応答提供の正確さは Agent の義務。注入でも免責せず、run 全体の最後の assistant を今回応答と無条件に同一視しない。abort の両決着後 idle と処理された注入の報告・保存を別に扱う。旧 Q0–Q2 の観測候補も残す。Pi の一般適合や観測供給は未接続。列の取得・再開・context は、下記の #1213 の理想モデルに重ねる。部分射影と限界は [BRIDGE](../../BRIDGE.md#pi-との接続面1210) を参照する。

## Agent session の履歴（#1213）

[`AgentSession.lean`](../../External/Runtime/AgentSession.lean) は、`ensemble session` 等で履歴を読める理由を Agent に求める理想の流れとして記述する。送信された入力を同じ session の選択 branch に確定し、その入力を含む context で LLM のターンを開始する。assistant の tool 呼出し、tool 結果と応答を順に確定列へ追加し、利用側がその列を取得できる。介在変更がなく、対象を完全に読める条件では、同じ選択を再開して同じ履歴を読める。選択違いや読取不能は空の履歴とは区別する。対象は確定 message で、管理 entry や compaction 要約は通常 message と混ぜない。

理想モデルでは、入力確定前の abort / reject は今回の入力を追加せず、確定後は入力と途中の確定済み message を保持する。`abort` は要求ではなく対象 prompt の終了時点であり、中断応答があれば終了前に追加する。#1210 の `AbortSpec` は対象の最終 aborted 応答の保存を別に要求する。注入・extension の独立操作はこの局所モデルに含めず、#1210 の注入契約を変更・禁止しない。既存の `PromptSpec` と同じ前後の列を `PromptHistorySpec` で参照するが、上下の一般的な一致や実記録の供給は証明しない。

retry と compaction は確定列を消さずに model context を変えられる。保存要約は message 列とは別に保持する。理想モデルでは、列からの項目・編集・要約はそれぞれ確定記録を参照し、system prompt 等の外部項目は区別する。context の各項目の取得 API や、全 message を model に必ず渡す規則は定めない。[有限例](../../External/Runtime/AgentSessionChecks.lean)は通常の送信から取得・再開までを一続きで示し、停止と context の差も検査する。`abortKeepsMessages` / `rejectKeepsMessages` は理想の一段での保持、`readAfterResume` は同じ選択を完全に読める場合の帰結である。

この具体モデルと Checks は外部 Agent/runtime の内部として `External/Runtime/` に置く。Checks には一般定理と有限例が混在する。

これは実装全経路や物理的な durability の証明ではない。理想モデルの段階を現実に常に識別できること、未保存なら未処理であること、厳密な重複排除や再送方法は要求しない。現実の障害と Pi の限定的な根拠は [対応表](../../BRIDGE.md#agent-session-の履歴1213) に分ける。

## assistant の入出力（#1220）

[`AssistantIO/Model.lean`](../../OperatorAgent/AssistantIO/Model.lean)、[`Proof.lean`](../../OperatorAgent/AssistantIO/Proof.lean)、[`Example.lean`](../../OperatorAgent/AssistantIO/Example.lean) は、thread ID の通知・本文再読、operator 候補優先、Agent の直列送信、OQ の直接参照、conductor 送信の attempt と結果を表す。Model は具体 `advance` とそれに依存する性質を含み、独立外形は未分離。Proof はこのモデル上の性質で、子による詳細化ではない。結果未記録と unknown を分け、保存失敗と送信 retry を混同しない。有限例はモデル内の経路であり、実際の保存・通知・送信の保証ではない。

[`AssistantIngest/Model.lean`](../../OperatorAgent/AssistantIngest/Model.lean) は上部の具体操作と性質を含み、独立外形は未分離。[`Proof.lean`](../../OperatorAgent/AssistantIngest/Proof.lean) はモデル上の性質で子による詳細化ではなく、[`Example.lean`](../../OperatorAgent/AssistantIngest/Example.lean) は有限例と4定理の公理依存の出力（公理集合の機械的ゲートではない）を含む。AssistantIO の子ではなく兄弟位置に置き、投稿表現と `resolve`、derive された `BEq Post` を再利用する。型だけの共有ではなく、両モデルの遷移の組み立てを証明するものでもない。両 view の `posts` が同一スレッドを表す接続も未証明。3ファイルは、単一取込み制御の下で、保存された計画に対する部分保存・再開・全 payload 照合・ack 条件を表す。全報告の記録・最終配送は保証せず、計画と完了根拠は回収しない。書込みエラーから assistant の判断、未保存部分の計画更新と保存へ進む有限例を置く。既保存投稿と報告を保ち、移動した投稿への ref が残る更新は拒否する。結果の archive 競合は元スレッドの reopen と保存を別段で表す。いずれも実操作の成功や判断の発生を保証しない。下部・実行層の接点は [ThreadDialogue.md](../../Bridges/ThreadDialogue.md#assistant-の入出力1220) を参照。

## スレッドを介した対話（#1188 草案）

### 対象: operator-agent の構造と外部境界

[`ThreadDialogue/Model.lean`](../../OperatorAgent/ThreadDialogue/Model.lean) は #1187 の共有スレッドを表す具体上部 view と性質を含み、独立外形は未分離。[`Examples.lean`](../../OperatorAgent/ThreadDialogue/Examples.lean) には一般定理・有限 witness・`Decidable Enabled` instance が混在する。[`ThreadDialogue/Agents.lean`](../../OperatorAgent/ThreadDialogue/Agents.lean) はその上に、独立した会話履歴を持つ二つの LLM Agent(+harness) の入力・判断の観測文脈の具体モデルと性質を重ねる。[`AgentsExamples.lean`](../../OperatorAgent/ThreadDialogue/AgentsExamples.lean) は一般定理・有限 witness・判定 instance を含む。[`ThreadDialogue/Read.lean`](../../OperatorAgent/ThreadDialogue/Read.lean) は稼働中の operator の投稿単位の既読を重ねる。[`ThreadDialogue/Sync.lean`](../../OperatorAgent/ThreadDialogue/Sync.lean) は四種の同期書込みについて基底の成功遷移を再利用し、保存失敗と停止を区別する。Read・Sync の合成は未証明。operator はユーザー対話・スレッド操作、assistant は外部イベントとスレッド内容の入力・整理・記録と外部 conductor への送信を担う。共有スレッドは両 Agent の外部媒体であって共通 LLM 履歴ではない。Agents / Read / Sync は基底を再利用するが、基底の子による詳細化ではない。AgentsExamples・ReadChecks・Sync は基底 Examples の fixture や判定 instance も利用する。Sync の Read import は本文に Read 宣言の明示参照がないが、暗黙の効果は未検証で保持する。Agents の外部 Agent 側への所属は未決。外部 Agent 適合・下部置換・runtime 適合も未証明。conductor 内部は対象外。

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

## 旧 Flow と batch recovery

旧 Flow view の名前空間は `Ensemble.Flow` のまま。reconnect / interrupt の照合入口は [`DispatchRecovery/Interface.lean`](../DispatchRecovery/Interface.lean) である。ADR 0098 / 0099 と衝突する旧規則（通常 failed 後の再 dispatch を禁じる `NoAutomaticInputReplay` とその証明、`ObservationConsistent`）は削除した。互換入口だった `Spec.lean` も無い。

| 読順・置き場 | 内容 |
|---|---|
| [`Core.lean`](Core.lean) | 旧 view の状態・event・observation と有限 / 無限実行の基盤。`Shared/BatchLedger` を使い、新 view の共通型ではない。 |
| [`RecoveryEligibility.lean`](RecoveryEligibility.lean) / [`Properties.lean`](Properties.lean) | 回復 event・選択可能性・弱公平性の前提と、任意の遷移 relation に課す条件付き性質の文面。定義だけでは具体モデルの成立証明ではない。 |
| [`ItemObservations.lean`](ItemObservations.lean) / [`ItemObservationExamples.lean`](ItemObservationExamples.lean) / [`ItemObservationAxioms.lean`](ItemObservationAxioms.lean) | 旧 view 上の項目観測・完了記録の一段条件、例、20定理の公理出力。例は通常入口から読み、公理出力は個別実行する。 |
| [`BatchRecovery.lean`](BatchRecovery.lean) / [`BatchRecoveryExamples.lean`](BatchRecoveryExamples.lean) / [`BatchRecoveryAxioms.lean`](BatchRecoveryAxioms.lean) | 再起動後の unknown batch の具体 relation・coverage の証明、有限例、公理出力。[BatchRecovery.md](BatchRecovery.md) は同じ ID・member の再送と unknown-only source の範囲を説明する。 |

旧 `Flow/Core.lean` は旧 dispatch view の型と実行基盤であり、作業の場の外形の置き場である新 [`Ensemble/Core/Interface.lean`](../Core/Interface.lean) とは別。両者の親子詳細化は示していない。同じ `Flow/` にある [Agent Boundary](#pi-への送信1210) と [Agent Session](#agent-session-の履歴1213) も別の関心事であり、Session の所属は未決。

旧 view の `Transition` / `Run` は具体 relation を連結するが、旧状態・event に固定される。新 view との trace 接続、旧証明の新 view への適用や runtime 適合は未証明。`BatchRecoveryStep` の unknown-only source を reconnect / interrupt の経路へ重ねて課さない。

### 性質の文面と直接利用元

[`Properties.lean`](Properties.lean) の9性質は指定された初期条件や `step` に対する文面である。直接利用元の結果を、次の強さで読む。

| 文面のまとまり | 利用元の範囲 |
|---|---|
| `RecoveryPossible` / `ReconnectRestoresAvailability` | 前者は到達可能な pending 項目ごとの有限回復経路の存在であり、実行や成功の保証ではない。後者は reconnect 成功後の availability を要求する。`CompositionChecks` の [具体定理](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/CompositionChecks.lean#L235-L253) は running・pending・matching lease 等を条件とし、抽象命題全体への接続ではない。 |
| `ScheduledDispatches` / `HoldExemptDelivered` / `ReconnectResumes` | [ConcreteTrace](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/ConcreteTrace.lean#L100-L143) は任意の `step` で同一遷移の選択後 dispatch を**仮定**し、継続 eligibility と弱公平性の下で後二者へ含意を移す。選択・send の実進行や時間上限は示さない。 |
| `NoEventLoss` / `AcceptedEventRetained` | [ConcreteTrace](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/ConcreteTrace.lean#L47-L90) は射影先の命題を**仮定**し、具体有限実行へ保持を移す。射影先で命題が成立することや永続化は証明しない。具体 run の射影は一方向で、射影遷移の連結を逆に具体 run とみなせない。 |
| `ResumeWatchPreservesReportHold` / `ReleaseIndependent` | [CompositionChecks](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/CompositionChecks.lean#L259-L278) は resume-watch のみの `resumeModel` の射影遷移で前者を証明。[ObservedHistoryReleaseChecks](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/ObservedHistoryReleaseChecks.lean#L39-L109) は限定履歴と候補観測の有限検査であり、後者の全遷移についての証明ではない。 |

[FairExecution](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/FairExecution.lean#L126-L142) は限定した `projectedStep model` で `ScheduledDispatches` と、それからの `HoldExemptDelivered` を証明する。成功 witness の対象は dispatch 後に pending でなくなり、[どの suffix でも](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/FairExecution.lean#L206-L217) `SchedulerFair` の常時 eligible 前提が偽なので、公平性は空虚に成立する。[対照モデル](https://github.com/otolab/agents-ensemble/blob/bf7400a0215621a2eb80f702c1d8523688a46fe5/formal/lean/Ensemble/Bridges/FairExecutionChecks.lean#L7-L68) では常時 eligible で公平に選択しても dispatch は起きず、`HoldExemptDelivered` は不成立。対照は `ScheduledDispatches` を満たさず、Composition / TS の経路ではない。どちらも runtime の進行を証明しない。

### 項目の観測と完了記録（#1163）

`ItemObservations.lean` は旧 `Core` の `State`・`Event`・`Observation`・`Transition` を使う旧 view 上の一段条件であり、独立外形や親子の組み立てではない。`Core` は `Shared/BatchLedger` を import し、完了相関は同台帳の `LastStartedBatchAttempt` を使う。三ファイルは旧 Core の型を使い、今回は移動しない。削除した `ObservationConsistent` の dispatch 節や包括的な枠は戻さない。`Observation` は遷移の出力であり履歴ではなく、完了観測も新設していない。

| 性質 | 対象と限界 |
|---|---|
| `AcceptanceConsistent` | 新規 ID の同じ kind の pending 化と accepted が双方向に対応する。process-local な抽象 view の条件であり、inbox の保存 commit・handoff は含まない。 |
| `PendingDiscardConsistent` | pending item の同じ kind の discarded 化と discarded が双方向に対応する。破棄の許可条件や選択済み batch 全体の破棄を規定しない。 |
| `WatchRetryConsistent` | `WatchRetryScope` が指定する watch report の再待機と requeued が双方向に対応する。scope は事前状態・event・ID から与え、観測や事後状態から作らない。対象外には何も課さず、常に偽なら空虚に成立する。分類の根拠・網羅性と retry の経路条件は別の未検証責務であり、旧来の「同じ遷移の非 completed result」を全 workflow に課さない。 |
| `CompletionRecordConsistent` | 既存の attempt 完了を保持し、新規記録と受理済み・相関済み completed result event を対応させる。`ResultAcceptance` は事前状態と event による外部の受理分類で、誤分類・常時偽を防ぐ実装との接続は未検証。`CorrelatedCompletedResult` は単独 send では同じ send lease、batch では同じ batch record と直近未確定 attempt を要求する。未受理や相関しない event の no-op は許す。delivery ack や provider の完了ではない。 |

`ItemObservationExamples.lean` は人工的な一段 relation について、両方向の欠落、scope 外、kind 違い、相関・受理・完了保持を確かめる。これは runtime の到達性や一般的な適合証明ではない。`ItemObservationAxioms.lean` は20定理の `#print axioms` 出力であり、公理宣言や出力集合の機械的ゲートではない。通常の `Ensemble.lean` 入口と Lean CI の `lake build --wfail` では個別実行しない。batch 全体の保存確定と破棄は `DispatchRecovery.DiscardAfterCommit`。interrupt の取消・非再送は同 view の `CancelTermination` / `StartCorrelation` が扱うが、新旧 view の射影は未接続。複数の具体段を一段に写す方法、ID、受理地点、保存・実行層も未接続である。

## DispatchRecovery（#1117・#1180）

[`DispatchRecovery/Interface.lean`](../DispatchRecovery/Interface.lean) は ADR 0098 / 0099 の稼働中 view に対する条件付き性質を、旧 Flow や TS と独立に記す。batch 本文・ordered members、attempt の結果、single lease、通常 hold、独立 gate、budget と観測を区別する。各性質は任意の relation に課す条件であり、下部実装が全条件を満たす証明ではない。

| 条件 | 上部の入口と境界 |
|---|---|
| cancel の対象と終結 | `ResultCorrelation` / `CancelTermination` は対象 request・lease・未確定 attempt と terminal `cancelled` を照合し、budget 訂正と通常 hold の維持を要求する。durable は ack 待ちとなり、cancelled は finished と異なる。driver が照合済みの結果を供給することは前提。 |
| 同じ batch の非再送 | `StartCorrelation` は同じ batch の取消観測後の再送を禁じ、`cancelledObservationBlocksStart` が一段の条件付き帰結を示す。`ObservationsPreserved` は履歴保持を別に要求する。cancelled を成功や failed に読み替えない。 |
| 計上と停止 | `InterruptBudgetCorrection` / `GateRemovalEvidence` は根拠付き訂正の閾値跨ぎと、[#1180 セッション inq-2](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7684442582) の normal 照合済み取消による寿命終了を別の対象 budget gate 解除根拠として表す。通常成功の `NormalFinishRelease`、他 gate / hold の独立性と `ExclusiveUntilAck` は別。 |
| durable ack | `FinishedAndAck` は通常完了および取消の ack 待ちと保存確認を区別し、`ackBlocksAllStarts` / `ExclusiveUntilAck` は独立した停止を保つ。保存成功や通知受領は仮定しない。 |
| reconnect と lease | `ReconnectOperationCorrelation` / `ReconnectCorrelation`、`SendSettledLease`、`ExplicitReconnectReset` / `ReconnectIsolation` が相関・独立性を記す。send と reconnect の結果順を混同せず、未完了 operation へ lease を引き継ぐ。lower の `activeReconnectFirst` / `activeSendFirst` は両順序の有限例。 |
| agent の結果記録 | `AgentResultRecord` は三状態の条件付き性質で、reconnect と相関済み availability 報告は全起点で成功 / true → unknown、失敗 / false → failed。send の結果を後着順に記録し、取消自体は状態不変。正規下部にも接続するが、報告と正規結果の同一性・重複排除・実供給は未接続。 |
| 通常 hold・通知・破棄 | `HoldPersists` / `HoldRelease` / `HoldExemptEligibility`、`WorkerFailureNotification` / `NotificationCorrelation`、`DiscardAfterCommit` は別の条件。明示解除は lease を保ち、取消は worker failure 整理のための通常成功ではない。 |
| defer / fallback | `CancelDoesNotSettle` と `DeferredInterruptStep` は失敗時の warning 要求、短い更新区間中の到着と適用時点の current send を区別する。`DeferredAppliedAfterWindow` の進行は公平性等の別前提を要する。 |
| 起動と one-shot | `BootstrapDecisionOnly`、`NoBatchReconnect` / `NoBatchNextRequest`、`OneShotSafety` / `OneShotOpportunity` は別 view・条件付き機会であり、runtime 進行や成功を保証しない。 |

ADR 0099 の書き直しで interrupt 専用 held / ready、順序台帳、trigger 先行とその gate 迂回、中断 batch の replay・restart 復元は廃止した。通常 hold の queue / held、permission stall、failed / unknown の reconnect や通常 unknown restart は別に維持する。旧 `BatchRecoveryStep` の unknown-only source をこの view の全 trace に重ねない。両 view の射影・合成は未証明。

[`DispatchRecovery/Example.lean`](../DispatchRecovery/Example.lean) は非空の一段 relation と有限状態で、取消の相関・終結・計上訂正、異対象拒否、fallback、通常 hold、ack gate、明示 reconnect の対象限定 reset・他 gate 維持、未完了 reconnect への lease 引継ぎ、defer、batch 不在の bootstrap と one-shot を例示する。`cancellationCorrelated` 等は各明記した条件の証明であり、全上部条件の同時成立、下部との refinement、runtime 到達、永続化や配信の証明ではない。任意 relation に `StartCorrelation` や `ReconnectOpportunity` を仮定した例も含む。名前空間は `Ensemble.ToBe.DispatchRecoveryExamples` を維持する。

[`DispatchRecovery/ComparisonChecks.lean`](../../Bridges/DispatchRecovery/ComparisonChecks.lean) は下部 `ContractChecks` fixture の局所検査、durable gate と owner 根拠の部分射影・対応候補、上部の `InterruptBudgetCorrection` との有限比較を含む。全 View・全遷移の置き換えや runtime 到達の証明ではない。

backend の前提は、入力が LLM 処理前に conductor の session log に記録され、cancel が LLM 処理だけを止めること。ensemble は send ごとに検証せず、provider の副作用や送達も保証しない。

[#1210 の Pi 接続面](../../BRIDGE.md#pi-との接続面1210)は、この前提を裏付けていない。調査と未接続の詳細は同対応表を参照。

## SessionResume（#1031）

#1031 の harness 停止・再起動から Issue session 復元までの[理想外形](../SessionResume/Interface.lean)。**オペレータによる文面レビューの入口**。一件に注目した抽象 view であり、全 child の開始時追跡や保存形式を定めない。[例示 relation・有限 witness と任意 relation の条件付き帰結](../SessionResume/Example.lean)は下部モデルや子の配線ではない。子モジュールによる詳細化と下部による置き換えは未接続で、保存・runtime の適合は未検証。既存モデル・実装との未接続は [BRIDGE.md](../../BRIDGE.md#issue-session-の停止と再開-1031) に記す。

`Example.lean` は定理の完全修飾名との互換性を保つため、移動前の `Ensemble.ToBe.SessionResumeProof` 名前空間を維持している。

### 停止から再開までの読み方

`Interface.lean` は論理 Issue session の同一性、worker outbox commit 後の保持と同一性、send unknown の保全、遅延旧 send result の誤帰属防止、復元と実行権限の分離を、それぞれ別の上部条件として記す。`AuthorityRequiresDecision` は権限なしからの獲得を独立の `authorize` 判断に限定し、判断主体や保存方式は選ばない。`OutcomeRecoveryPossible` は到達状態ごとに環境が受理する経路を選べるという可能性で、最終配送・時間内成功を約束しない。process crash と電源断、通常 teardown と crash を区別する。

`Example.lean` の `exampleSafety` は追加した権限条件を含め例示 relation の全一段を対象とする。`unauthorizedAcrossRun` / `noStartWithoutDecision` は上部条件を満たす任意 relation で、判断なしの有限実行とその後の開始を扱う。観測欠落・旧応答による権限獲得はそれぞれ上部条件に反すると示し、`decisionEnablesResumeWitness` は別の判断後に開始できる例を示す。`retainedUntilInbox` は上部保持条件を仮定した任意の有限実行、`unknownAcrossRun` は例示 relation の根拠なし有限実行を対象とする。`exampleOutcomeRecoveryPossible` は例示 relation でのみ、環境が handoff を受理する経路を示す。`conditionalResumeWitness` と `committedBeforeCrashWitness` は同じ履歴をつないだ有限例である。例示 relation が稼働中に handoff 受理や authorize を選べることは、現実の実行条件の証明ではない。

これらは #855 の `RecoveryPossible`（指定 relation の**全 reachable pending**に対する経路）の代用ではない。Flow の batch / pending・`ConductorRestore`・runtime への trace 接続、保存成功、outbox と inbox の protocol、旧 outcome の相関は未証明。send の結果確定と delivery ack の間に crash した場合などもこの一件 view だけではモデル化しない。実行中 counter の文書・call site の差異は [既報](https://github.com/otolab/agents-ensemble/issues/1031#issuecomment-7407640364)の別問題であり、この条件の前提にしない。

## Shutdown（#1073）

#1073 の shutdown と dispatch に関する[理想外形](../Shutdown/Interface.lean)。既存の旧 Flow の性質を変更せず関心事を分けたスライスで、選択と実開始、要求と判断の根拠、遅延結果の観測と反映を区別する。新規開始禁止の境界は未決。[例示 relation・有限履歴・負例](../Shutdown/Example.lean)は外形を満たす例であり、下部モデルではない。子モジュールによる詳細化と下部による置き換えは未接続で、実装の適合や `RecoveryPossible` の成立も示さない。既存 Flow、下部、runtime との接続も未検証。process 終了・owned resource teardown は既存 ADR に従う。

## RetryBudget（#1093）

#1093 の自動 send budget と inbox 停止に関する上部条件。ADR 0088 / 0091 の**将来契約**であり、durable inbox は現行 runtime に未実装。閾値は抽象化し、ADR の目安3単位は停止規則の docstring と有限例に記す。既計上 attempt に後から未呼び出しの根拠が得られる場合は、禁止せず未決の再分類関係に渡す。通常分類と境界の非干渉、未決関係への前提を分け、全履歴の `Safety` はこれらの前提の下でのみ述べる。再分類を安全な回復と証明したものではなく、その関係が未呼び出し除外を支えることも未証明。[理想外形](../RetryBudget/Interface.lean)を満たす[例](../RetryBudget/Example.lean)はモデル内の有限履歴・負例であり、任意 relation に対する前提付き帰結 `safetyOfBoundary` も含む。実装との対応、通知受領、選択後の必須実行、保存方式や crash をまたぐ保持を示さない。[比較・検査](../../Bridges/RetryBudget/ComparisonChecks.lean)は下部 fixture との部分射影と有限比較であり、下部による置き換えの証明ではない。子による詳細化、既存 Flow・#855・下部との一般的な接続も未検証。
