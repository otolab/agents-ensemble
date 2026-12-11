# 下部契約の対応表

上部 `Ensemble/Flow/`、下部 module、実装の対応を記録する。
本表は上下の同値や実行 trace の refinement を主張しない。

## #1172 の静的照合

> **ADR 0099 の書き直し（2026-12-11）:** interrupt は中断 batch を保留して戻す「順番入替」から、送信中 batch の LLM 処理の取り消し（中断 batch は送り直さない）に変わった。以下の照合は書き直し前の上部・下部に対するものである。中断の保留・元順序の台帳・trigger 先行の因果鎖・保留の restart 復元（`RestartRestoresSavedInterrupts`、`InterruptOrderPreserved`、`ReleaseHeldInOrder`、`InterruptedRedispatch` など）は、上部・下部とも縮める対象であり、ここでの「判定できない」「支えていない」はその前提で読む。interrupt の因果は、cancel を呼んだ対象 attempt と send の terminal 結果 `cancelled` の照合で取る（下の「cancel API の限界」と driver の6情報を参照）。

この節は #1172 の静的照合である。全規則を列挙しているが、未接続・未判定を含み、全体証明ではない。reviewer の独立検証を受け、静的に支える範囲・具体的不一致・未接続を分ける。inq-1 の有効消費と inq-2 の閾値条件を失った gate の限定解除を計上 owner の根拠付き event を前提として、inq-3 `finish_release` を normal 完了の独立根拠として上部に反映した。inq-4 `active_operation`、inq-5 `typed_restore`、inq-6 `conservative`、inq-7 `separate_recovery` を含む7問と B は裁定済み。閾値未満の durable 復旧停止を budget と分ける限定射影を追加したが、runtime への接続は未検証。

### 対象の棚卸し

`Flow/DispatchRecovery.lean` の `: Prop` を持つ `def` は75宣言。そのうち `Transition` に対する性質は39、別の view / relation に対する規則は10（deferred 3、restart 1、hold eligibility 1、batch なし bootstrap 2、one-shot 3）。残る26は個々の内容・相関・前提・観測根拠等を定義する補助述語で、対応する規則の検討時に読む。`Flow/ItemObservations.lean` は4規則と補助述語 `CorrelatedCompletedResult` の計5宣言。元の52規則と inq-3 で追加した１規則を、下記の4行と49行で個別に照合する。見出し分類は範囲付き支持18、不支持1、判定不能26、実行層責務8。混在する行は有限例の支持を見出しにしている。以前の兼用 gate の 1→0 不一致は inq-7 の理由分離後の限定射影と対比し、runtime 未接続を後述する。判定不能は未接続の明示であり、適合を意味しない。定理は上部モデル内の結果として根拠を確認し、規則の宣言数には重ねて数えない。`DeferredInterruptStep` は規則に数えた性質を支える関係の定義、`Run` は実行列の定義として別に読む。

漏れを確認するための規則一覧:

- 39の `Transition` 性質: `NormalFinishRelease`, `WellFormedPreserved`, `ResultCorrelation`, `HistoryPreserved`, `CancelDoesNotSettle`, `InterruptedHeld`, `ReleaseHeldInOrder`, `PendingInterruptRetained`, `InterruptOrderRecorded`, `InterruptOrderPreserved`, `InterruptPrecedesRedispatch`, `HoldPersists`, `HeldDoesNotBypass`, `StartCorrelation`, `BatchObservationCoverage`, `NoUnjustifiedReplay`, `ExplicitResendOnce`, `ReleasedHeldPriority`, `InterruptedRedispatch`, `ReconnectRedispatch`, `FailureWaitsForRecovery`, `FinishedAndAck`, `NewObservationsSupported`, `ObservationsPreserved`, `WorkerFailureNotification`, `FailureRemovalEvidence`, `NotificationCorrelation`, `ReconnectStarted`, `ReconnectOperationCorrelation`, `ReconnectCorrelation`, `LeaseChangesOnlyOnEvidence`, `UnmatchedReconnectStops`, `ReconnectOpportunity`, `ExplicitReconnectReset`, `GateRemovalEvidence`, `ReconnectIsolation`, `ExclusiveUntilAck`, `DiscardAfterCommit`, `BootstrapDecisionOnly`。
- 別の view / relation の10規則: `DeferredPresentationHonest`, `DeferredApplyOpportunity`, `DeferredAppliedAfterWindow`, `RestartRestoresSavedInterrupts`, `HoldExemptEligibility`, `NoBatchReconnect`, `NoBatchNextRequest`, `OneShotSafety`, `OneShotObservationsSupported`, `OneShotOpportunity`。
- #1163 の4規則: `AcceptanceConsistent`, `PendingDiscardConsistent`, `WatchRetryConsistent`, `CompletionRecordConsistent`。`WatchRetryConsistent` は Issue interrupt ではなく分類された watch report が対象。


### 具体化した対応と未接続

| 上部の規則 | 暫定判定 | 下部の対応と根拠 | 残る判断・未接続 |
|---|---|---|---|
| `InterruptedHeld` | 支えている（同一 durable key の有限 budget 訂正例） | 【有限検査】owner の受理情報から生成した局所根拠で3→2、未計上3→3。除外済み記録と再操作2→2を別途検査。 | 上部全 View・owner event 配線・因果確認・process 間の一回性は未接続。既存 hold・順序もこの部分検査では証明しない。 |
| `GateRemovalEvidence` | 支えている（中断訂正と normal 完了の有限例） | 【有限検査】3→2 は budget のみ除去・訂正要求、3→3 / 4→3 は保持。inq-7 の reset 後1→0 は recovery を保持。normal 完了は `b1Finished102` と上部 `normalFinishIsGateEvidence`。 | 対象・世代・閾値・通知の正本と上部への全配線は未接続。要求は受領でない。旧兼用 gate との不一致は後述の履歴。 |
| `NormalFinishRelease` | 支えている（matching normal batch の完了） | 【静的対応・有限検査】`Send.sendResult` は lease と attempt を照合、`InboxBudget.stepDetailed` の normal finished は batch と対象 budget gate を除き、budget・世代・charge は保持。`b1Finished102` は結果履歴を追加し、`b1FinishedWithOtherStops` は別 gate・stop・hold を維持。上部 `normalFinishReleaseRule` と否定例を検査。 | 上部の completed record は履歴 view、下部 active inbox は対象を除去する。workflow / scope と ID の射影・実行層の結果相関・他の全状態の一般 refinement は未接続。他 gate / stop の例は注入状態であり runtime 到達性を意味しない。 |
| `RestartRestoresSavedInterrupts` | 支えていない（現行 restore）；部分候補を追加 | 【静的対応】既存 `Restored` / `inboxRestore` は interrupted attempt・履歴・barrier を受け取らない。【有限検査】inq-5 の `TypedRestore.prepare` は確認済み中断 subset の型付き owner 部分入力、held / ready・barrier と freshness を組立てる。 | 実 owner への commit、barrier の消費・dispatch 抑止、保存確認・他の状態・上部 View 射影は未接続。候補組立は上部規則の充足や保存成功を意味しない。 |

### 残る49規則の静的対応

【分類方法】「支えている」は必ず各行に書いた条件・入力範囲に限る静的支持であり、行全体・runtime への適合を意味しない。「支えていない」は明記した直接対応の下の具体的不一致、「判定できない」は必要な状態・観測・入口の対応が欠ける場合。「下部の範囲外」は実行層の引受先と前提を記載する。一般証明がないことだけは判定不能の理由にしない。下部の `Send` / `InboxBudget` / `History` / `Hold` は `Packages/core/src/conductor/transition-core/formal/` 配下。共通の未接続は caller の入力妥当性、非同期順序、初期状態と実行層への配線であり、右欄に行固有の不足を記す。

| 上部規則 | 暫定分類 | 対象範囲・静的根拠 | 未接続・前提 |
|---|---|---|---|
| `WellFormedPreserved` | 判定できない | `dispatchCommit`、seen ID、順序台帳は局所材料。 | batch の元順や上部 ID / member 一意性を復元・維持する owner と初期条件が未接続。inq-5 型付き候補からの接続は未検証。 |
| `ResultCorrelation` | 支えている（matching batch send の結果受理） | 【静的対応】`Send.sendResult` は lease / attempt を照合し結果履歴を追加、未完了の自動操作があれば reconnect lease に引き継ぐ。 | 上部 `RecordsResult` / `SendSettledLease` の全射影・driver の結果分類と中断因果は未接続。 |
| `HistoryPreserved` | 支えている（受理後の result 履歴の追加） | 【静的対応】`History.normalResult` / `applyInbox` の result 受理は既存 results に追加する。attempt は invocation 等で既存 entry を更新する。 | 初期以前、全未解決 batch の `SameContents`・attempt 全履歴と restart の再構成は別途必要。 |
| `CancelDoesNotSettle` | 支えている（相関済み begin / conservative fallback の有限例） | 【静的対応・有限検査】`interruptBegin` は lease・budget を保ち、API failure / 因果不明は対象と世代を照合して異なる warning 要求を返す。解除済み hold、charge、順序と lease を維持する。上部 fallback は直前 hold を維持し、対象と理由付き warning を要求する。 | action は実 warning 受領でなく、cancel 因果と terminal 結果分類、pendingFailures / resetOperations の射影は未接続。hold=false の由来が先行明示解除であることは上部の `HoldPersists` と正しい初期状態・trace の前提。 |
| `ReleaseHeldInOrder` | 判定できない | `Hold` と `interruptOrder`、`early*` / `nested*` は局所材料。 | 上部 `RestoreReady` の ready 列と下部 interrupt order / held の対応、inq-5 型付き候補からの restart 復元が未接続。 |
| `PendingInterruptRetained` | 判定できない | `interruptOrder` と `nested*` は保持・後続を例示。 | 上部 ready / held の所在と discard・重複排除を表す対応が不足。inq-5 型付き候補の実 owner への接続は未検証。 |
| `InterruptOrderRecorded` | 支えている（対象 batch の開始記録） | 【静的対応】`interruptBegin` は matching lease・sending attempt・世代・到着 trigger を条件に対象の waiting entry と hold を同時登録する。 | 上部 `PendingAttempt`、既存 held / ready 全件の `orderBarriers` 射影と driver 相関は未接続。 |
| `InterruptOrderPreserved` | 判定できない | `interruptOrder` と `nested*` / `early*` は局所例。 | 上部 `BarrierConsumed` と複数 batch の barrier に対応する情報・消費の射影が不足。inq-5 の barrier 候補は消費へ未接続。 |
| `InterruptPrecedesRedispatch` | 支えている（先行 trigger が未開始の batch start 制限） | 【静的対応】`interruptAllowsBatch` は未開始 entry が waiting なら拒否、それ以外も当該 trigger を含む batch のみ許す。 | 上部 `orderBarriers` 全件との等価性、例外選択と実 start の対応は未接続。 |
| `HoldPersists` | 支えている（通常遷移での hold 維持） | 【静的対応】`Send` の通常入口は `interruptBegin` で true、`holdSet` で明示更新し、queue 操作等は enabled を保持する。`holdSet false` を上部 release に対応させる。 | `inboxRestore ... hold` は supplied hold に変更できるため通常遷移から除外し、restart 関係として扱う前提。caller が restore と明示解除を正しく区別する配線は未接続。 |
| `HeldDoesNotBypass` | 判定できない | batch 選択と hold の制約が局所材料。 | 上部 held batch と下部 queue / interrupted batch の射影がなく、同じ対象での排除を判定できない。 |
| `StartCorrelation` | 判定できない | `RecoveryTrigger` と下部 `confirmedTriggerChain` / `recoveryTriggerGates` は、各 recovery gate に直接または確認済み中間実開始を介して対応する未開始 trigger に限る例外を記述。単一・二重中断の有限列を検査。 | 上部 eligibility・`SameRequest`、因果・generation と実開始観測の全射影は未接続。上部に generation はなく、下部の有限台帳にも欠落し得る。有限例は全遷移の一致でない。 |
| `BatchObservationCoverage` | 判定できない | `dispatchCommit` は ordered member を固定する。 | member ごとの dispatch 観測履歴の一回性・同一 attempt への射影は未接続。 |
| `NoUnjustifiedReplay` | 支えている（interrupt / reconnect の notice 理由） | 【静的対応】`batchSendRequested` は interrupt 時に `interruptedAttempt`、reconnect 時に `reconnectNotice` の履歴上 failed / unknown を要求する。 | normal / explicit / restart を含む上部 `LastResult` と全 notice の射影、および状態初期値は未接続。 |
| `ExplicitResendOnce` | 判定できない | 明示 origin は自動計上しない局所材料。 | 上部 resend operation ID の一回性・履歴と有効消費への射影は未接続。 |
| `ReleasedHeldPriority` | 判定できない | `interruptOrder`、`nested*` / `early*` は先行と元順の有限例。 | 上部 ready の head と lower order / 例外 priority の対応が未接続。 |
| `InterruptedRedispatch` | 判定できない | `replayNotice`、`nestedAReplay` は保持・経緯の局所例。 | 元 request、head、履歴、再 dispatch 時の budget 不変と実再送の対応は未接続（inq-5 の実行時復元も未接続）。 |
| `ReconnectRedispatch` | 判定できない | `batchReconnectRequested` / `reconnectResult` と `normalCommitted`〜`autoRetry` が局所材料。 | 上部成功観測、直近結果、同一 request と runtime callback の相関は未接続。 |
| `FailureWaitsForRecovery` | 支えている（matching batch の failed / unknown 受理） | 【静的対応】`InboxBudget.stepDetailed` の result は先行 attempt を記録し phase を unknown / exhausted とし、`Send.sendResult` は対象 batch の recovery stop と history を記録する。 | 上部 `LastResult` / `recoveryWaiting` との対応と caller の結果分類は未接続。 |
| `FinishedAndAck` | 判定できない | durable Issue の finished は ack gate を要求し、`History.ackResults` が局所材料。normal の完了は別の `NormalFinishRelease`。 | durable の上部の全 send 停止、他 gate と completed record の対応が未接続。scope / workflow の射影も未接続。 |
| `NewObservationsSupported` | 判定できない | accepted receipt / history は局所事実を記録。 | 上部 observation 全種と発生 event の射影、caller の結果分類は未接続。 |
| `ObservationsPreserved` | 判定できない | `History` は結果等を追加するが上部 observation 列そのものではない。 | 上部観測列の owner と初期観測の対応がない。 |
| `WorkerFailureNotification` | 支えている（normal batch の matching completed と非完了） | 【静的対応】`Send.sendResult` は completed 時のみ対象 selectedMembers の workerFailed ID を `workerFailuresDelivered` に出し、それ以外は出さない。`nestedAConfirmed` / `nestedAReplayFinished` は有限例。 | これは整理要求であり pendingFailures の実整理・上部 running を含む全結果分類・通知受領ではない。 |
| `FailureRemovalEvidence` | 判定できない | 完了時 action と discard が局所材料。 | 未処理集合の正本・実整理・全除去経路の根拠は未接続。 |
| `NotificationCorrelation` | 判定できない | `workerFailuresDelivered` は batch に対応する要求。 | 上部 notificationCleared と attempt / result の同一性、実受領ではなく要求という差は未接続。 |
| `ReconnectStarted` | 支えている（独立と送信中 automatic の局所受理） | 【静的対応・有限検査】独立 `batchReconnectRequested` と、send lease を保つ `automaticReconnectStarted` は対象・世代・未使用 operation を照合し budget を変えない。後者は開始済みの登録で action を再発行しない。 | start の実行と登録の整合、ID の供給と上部 PendingAttempt の射影は未接続。 |
| `ReconnectOperationCorrelation` | 支えている（独立と送信中 automatic の局所相関） | 【静的対応】automatic は operation / batch / attempt / generation と結果状態を保持し、重複・異対象を拒否。 | 上部 activeReconnect へは `result = none` のみ射影する候補。結果先着後の下部記録は send 決着待ちであり、上部の active 操作ではない。全 view と driver ID は未接続。 |
| `ReconnectCorrelation` | 支えている（局所 automatic 結果・非 reset） | 【有限検査】両結果順、lease 引継ぎ、異 operation / batch / attempt / generation、重複と成功時 budget / generation 不変。独立経路も維持。 | 実際の開始・結果と観測の接続、completed history と除去済み active batch の射影は未接続。 |
| `LeaseChangesOnlyOnEvidence` | 支えている（有限の send / reconnect 引継ぎ例） | 【有限検査】send 結果または中断確認は未完了 operation に lease を渡し、その結果が解放。結果先着では send lease を保持する。 | legacy inbox の preTransient と上部 event の対応、restore / discard との競合、全状態射影は未接続。 |
| `UnmatchedReconnectStops` | 判定できない | stale / 異対象の拒否は有限例。 | 上部の unmatched による全 eligible 停止・warning と外側の誤帰属防止は未接続。 |
| `ReconnectOpportunity` | 判定できない | batch reconnect 後の再試行には有限例がある。 | 上部 eligible と下部 gate / phase の対応、fresh ID の供給前提が未接続。scheduler の公平性は上部も要求しない。 |
| `ExplicitReconnectReset` | 支えている（受理済み新規 operation の明示成功） | 【静的対応】`batchReconnectRequested` / `reconnectResult` は対象と世代を照合し、`InboxBudget.resetBatchBudget` は対象を0・世代更新、他 batch の読値を維持する。既出 operation は開始を拒否。 | 上部 `resetOperations` と有効消費 ledger の射影、実 ID 供給は未接続。 |
| `ReconnectIsolation` | 支えている（matching batch reconnect の局所性） | 【静的対応・有限検査】明示成功の対象 budget reset、durable 復旧停止と他 gate / hold 保持。上部で復旧停止の生成を durable に限定。 | 上部全 gate / exclusive の寿命と実行層状態は未接続。有限射影は全 trace を示さない。 |
| `ExclusiveUntilAck` | 判定できない | 同一 inbox owner の `.recovery` を上部 `.recoveryExclusive` に写す有限候補と対象 ack / discard の例がある。確認済み因果鎖の trigger 先行も停止を保持する。 | 全入口・restore / 保存・上部 View への接続は未検証。相関不足や無関係 gate の場合は拒否する。 |
| `DiscardAfterCommit` | 判定できない | 対象 discard action / gate の局所遷移がある。 | batch 全体の墓標と再取込抑止の保存確定は reducer 外で、結果の真正性と他 gate 保持の射影は未接続。 |
| `BootstrapDecisionOnly` | 下部の範囲外（実行層の責務） | 旧 Store の unknown 判断・保存は bootstrap / store owner。 | 下部は同じ判断保存関係を持たず、実行層の保存結果と射影は未接続。 |
| `DeferredPresentationHonest` | 下部の範囲外（実行層の責務） | UI / session 表示 owner が受理・保留・相関済み中断を区別する必要がある。 | 下部は表示 view を持たず、因果付き表示は未接続。 |
| `DeferredApplyOpportunity` | 下部の範囲外（実行層の責務） | 整合更新区間と deferred 適用は session / driver owner。 | 上部 `deferredApplicationAvailable` は前提付きのモデル内存在証明で、runtime 接続ではない。 |
| `DeferredAppliedAfterWindow` | 下部の範囲外（実行層の責務） | 同一 process で区間終了後に適用する進行は session / driver scheduler owner。 | 公平性・wake-up・終了しない区間は未検証。 |
| `HoldExemptEligibility` | 判定できない | `Hold` / `Selection` の例外選択が局所材料。 | 上部 singleton batch の otherwiseEligible と `eligible` の射影は未接続。 |
| `NoBatchReconnect` | 判定できない | 独立 reconnect の lease / 結果は局所材料。 | bootstrap、confirmation、送信数と no-batch 観測を合わせた view は未接続。 |
| `NoBatchNextRequest` | 下部の範囲外（実行層の責務） | 初回 prompt と eligible event の選択・request 構築は session / driver owner。 | bootstrap decision と同一 request の対応は未検証。 |
| `OneShotSafety` | 下部の範囲外（実行層の責務） | 非 TTY one-shot の admission、shutdown 前の復旧、error 表示は session / CLI owner。 | 下部の停止・budget は部分材料だが全 view は未接続。 |
| `OneShotObservationsSupported` | 下部の範囲外（実行層の責務） | session / CLI が reconnect・send・error 観測と実結果を区別する必要がある。 | 観測正本と初期履歴は未接続。 |
| `OneShotOpportunity` | 下部の範囲外（実行層の責務） | session / CLI が前提成立時の各操作経路を提供する必要がある。 | 存在性は未検証であり成功・時間・公平性を意味しない。 |
| `AcceptanceConsistent` | 判定できない | 下部 `queueArrival` は選択属性と内容を保存。 | 旧 Flow item 状態と accepted 観測の iff / 同一 kind は未接続。保存 commit の保証ではない。 |
| `PendingDiscardConsistent` | 判定できない | 下部は batch discard を持つが旧 Flow の pending item → discarded 観測とは異なる。 | 対象・同一 kind と iff の射影は未接続。 |
| `WatchRetryConsistent` | 判定できない | watch report の外部 scope と requeued 観測を要する。 | 下部と runtime に scope の独立した根拠と item 状態の iff は未接続。Issue interrupt と混同しない。 |
| `CompletionRecordConsistent` | 判定できない | matching lease / history は局所材料。 | 旧 Flow の completed 集合、外部 accepted 分類、相関済み結果との iff と既存記録保持は未接続。 |

### inq-1 決定と B の上部表現

**決定**：上部 budget は対象 attempt の除外後の有効消費。因果対応を確認した対象 attempt について、現行世代で未訂正の１計上があれば１単位だけ訂正し、未計上なら減らさない。先行消費・他 batch / attempt、hold と順序責務を維持し、二重除外しない。これは gate 解除、再接続、restart、fallback の決定ではない。

【上部・条件付き限定訂正】architect の助言を受け conductor は B（計上 owner の根拠付き確認 event）を選択。A の完全な attempt 台帳と reset / restore 等の整合追加は今回不要な広がりとして採らない。政策の再裁定ではない。`ChargeEvidence` は batch / attempt / 世代に加え `charged`（未訂正１計上）/ `uncharged` / `corrected` と正の閾値・通知要求済み事実を表す。`InterruptedHeld` は同一対象・正の閾値を要求し、charged のみ対象の正の値を１減、それ以外は不変とする。別 batch、reset、hold、先行解除と順序を維持する。因果確認は計上分類と別の前提。型名は真正性を証明しない。

【owner 側の責務と仮定】`InboxBudget` の受理は同じ batch・attempt・開始時世代・現行世代を照合し、呼出し済み自動 attempt は正の count と一意な未除外 charge を要求して訂正、`excluded` を残す。明示または未呼出しは減額しない。`Send` はさらに lease と waiting trigger を照合し、caller は別途 interrupt 因果を確認する。訂正後は attempt が終了し再確認を受理せず、`excludeInterruptedCharge` も除外済みを再除外しない。`seenAttempts` は同一 owner state 内の再利用を拒否する。上部の `ResultCorrelation` も同じ結果の再確定を禁じるが、owner state の真正性・更新済み状態の使用・event の一回の送出は外側の責務。

【有限検査と未接続】`DispatchRecoveryBudgetChecks.ownerEvidence` は下部 `stepDetailed` の受理事実と事前 charge から durable key 限定の根拠を作る**検査用候補**。未計上から charged を生成せず、異 batch / attempt / 世代を拒否する。訂正後の `ownerCorrectedEvidence` は除外済み記録の読み取りであり二回目の確認受理ではない。3→2、3→3、再除外2→2 と上部局所条件の対応を検査したが一般証明・上部全 View 射影・実行配線ではない。事前状態から receipt と証拠を計算するだけでは外側 lease / trigger / 因果を保証しない。古い状態の再使用や証拠の再送を防ぐには、owner が訂正と送出を整合させ、driver が accepted receipt と同じ結果を一回だけ上部に反映する接続が必要。reset / restore は世代を進め古い charge を現行世代と区別するが、restore count の内訳は生成せず、ID・世代・訂正状態の process 越し保存や復元は未保証。restart 政策は広げない。

### inq-2 決定と限定的な gate 表現

**決定**：因果確認済み対象 attempt の未訂正１単位を除外し、その訂正によって閾値を下回った場合だけ対象 budget gate を解除し、必要な通知訂正を要求する。確認のみの解除は許さず、閾値以上なら保持する。他 batch の gate、size / ack などの別停止、hold と先行順序責務は保持する。通知の**要求**は実訂正完了ではない。通常 batch 完了は inq-3 の別根拠であり、reconnect、restart、cancel はそれぞれ inq-4〜6 の別の裁定に従う。

【下部有限検査】`DispatchRecoveryBudgetChecks` は（閾値3）3→2 で対象 gate 除去と `correctRetryExhausted` 要求、未計上3→3で対象 gate 維持・訂正要求なし、人工状態4→3で対象 gate 維持・訂正要求なし、size / ack / 他 batch 維持を検査する。要求 action は通知先の実訂正を意味しない。人工状態と下部遷移の有限例であり、runtime 到達性・一般証明ではない。

【上部・条件付き限定解除】`ChargeEvidence` の正の閾値・通知要求済み事実を owner から得る前提で、`InterruptBudgetCorrection` と `GateRemovalEvidence` は対象の有効な１訂正により閾値以上から未満になった場合だけ対象 budget gate を除き、他 gate を維持する。閾値を跨がない訂正だけでは gate を除かない。閾値跨ぎで通知要求済みなら `retryCorrectionRequested` を求める。`NewObservationsSupported` は新しい訂正要求を対象・世代・通知要否・閾値跨ぎに結び付ける。既存 `notificationCleared` は worker failure 用のまま。要求と実完了は別である。

【旧 1→0 不一致と inq-7】変更前は `retainedRestored` の durable count 3 → 明示 resend 失敗 → reconnect reset 0 の後も兼用 `.budget 8` が残り、再送 invocation 0→1・matching interrupt 1→0 で閾値を跨がずに除去された。これは gate 注入でなくモデル内の正規列だが runtime 到達性・因果供給は未検証だった。inq-7 `separate_recovery` は既存 inbox owner の gate 理由を分ける。現在の同じ列は reset で `.budget 8` を除き `.recovery 8` を置き、1→0 はそれを保持する。`projectGate` は前者を上部 `.budget 8`、後者を `.recoveryExclusive 8` と読む局所候補。`.ack` とは別であり、全 View や runtime の射影ではない。

【閾値と寿命】`excludeInterruptedCharge` は訂正前以上かつ訂正後未満の場合だけ budget gate を除き、通知済み charge の訂正を要求する。3→2・4→3・未計上と、人工的な閾値未満の stale budget 1→0 を検査。durable の matching ack 成功または対象 discard 保存成功は recovery を除き、失敗は保持する。別 gate / hold / 順序は維持。既存 restore は recovery の保存済み情報を受けないため、実行時の復元・dispatch 抑止は #1174 の責務で、保存成功を仮定しない。旧 `RetryBudget` 比較語彙には recovery がないため未射影とし、budget と誤認しない。現行 TS は未変更でこの理由分離を実装していない（承認済み方針に対する実装側の差、配線は #1173 / #1174）。

【合意済み trigger 先行と残る局所停止】[オペレータ意図・手段](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7611921635)に従い、上記の正規列で hold 明示解除後、対象 8 / attempt 46 / generation 2 に対応する trigger 90 の singleton normal batch の選択・要求・実開始を許し、recovery 8 を維持する。要求だけでは順序を消費せず、matching `sendStarted` が消費する。trigger 正常完了・他停止なしの場合のみ 8 の replay を受理する有限例である。budget / size / ack、別 recovery、hold、lease、別 stop、未完了 operation、世代不一致・相関不足は越えない。inq-2 の閾値跨ぎ解除は別であり、trigger は ack / discard / reset / 除外でない。

直接１段だけの旧案では、trigger 90 自身が trigger 91 に中断されると 91 を拒否し、8 の replay も順序に阻まれた。これは**旧案の歴史的材料**であり、直接１段限定はオペレータの政策ではない。[最新の整理](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7611945925)に従い、現行 Lean は既存台帳を逆向きに辿り、8/46/世代2 の確認済み中断→90 の matching 実開始→90 を含む batch 40/48/世代1 の確認済み中断→91 実開始を有限検査する。実行済み90は再開始権限でなく履歴根拠として扱う。各辺で order entry・対象 batch / attempt・現世代と `History.interruptions` を照合し、中間は一意な attempt の batch・singleton member・lease 受理・invocation 観測を要求する。循環、欠落、stale、異対象・重複は拒否。有限台帳長の探索 fuel は政策上の固定鎖長ではない。

`stepDetailedWithRecovery` の許可情報は外側 `Send` が各 gate・台帳・現世代・履歴を検査して供給する局所境界で、型だけで真正性を保証しない。上部 `ConfirmedTriggerChain` は中断要求・結果・開始観測から候補を記述するが、世代・時間順・下部の受理根拠との全射影は未接続。restore 後の過去鎖の供給、実開始の観測・因果・保存・配送は実行層責務。有限例は任意長や runtime 到達性・全経路の進行保証ではない。

### 裁定材料の補足

- **inq-3 `finish_release` と中断補正は別根拠**。【上部】`Batch.scope` は workflow や request の `.normal` notice と別。`NormalFinishEvidence` は normal、sending、held 外、対象 lease / pending attempt、同一履歴の finished と completed を要求し、`NormalFinishRelease` は対象 budget gate だけ除き budget・reset・hold・他 gate を保持する。上部 completed record は active inbox の物理残存ではなく結果履歴の view。従来の `FinishedAndAck` は全 Issue batch に ack を要求していたが、inq-3 の normal / durable 区別に合わせ durable Issue に限定した。ADR 0098 の Issue workflow 全般に関する ack 記述と、この scope の具体的な対応は未接続であり、normal Issue が実際に存在することや durable ack を省略できることを推定しない。【有限検査】normal `b1Invoked102` → `b1Finished102` では count 3 のまま対象 batch / gate を終了し、generation・charges・先行結果を維持して正常結果を追加する。`normalFinishLimitedExamples` は別 gate、異 attempt、failed / unknown、durable ack 待ち、中断保持を検査。durable 中断の3→2 訂正とは異なり、完了を reset / exclude と扱わない。上部・下部の個別有限例であり、一般 refinement・runtime 到達性ではない。
- **保存済み情報の owner 別不足と既存経路**。【上部前提】`RestartRestoresSavedInterrupts` は保存済みと確認できた held / 解除済み ready、hold、本文・ordered members・workflow・元順、attempt 全履歴と interrupted 結果、該当 barrier を要求し、保存成功は仮定しない。【静的対応】`History.RestoreFact` / `InboxBudget.Restored` は unknown / size の復元入力と hold で、これら interrupted 履歴・barrier を受けない。`ConductorRecoveryInbox` は process 内 Map / TTL で、driver は restart で復元しない旨を通知する。これを永続 snapshot と見なさない。必要な owner は (1) 保存 owner: 一貫した対象情報の保存成功を確認、(2) restore owner: 確認済み情報だけを検証・移譲し held / ready と barrier を再構成、(3) driver: ID / 世代と再開後の選択を接続。いずれも未接続。inq-5 は型付き owner 入力を選択したが、保存情報を現行 `inboxRestore` に渡すだけでは足りない。実行層への接続は未実装。
- **cancel API の限界**。【実装静的対応】Pi 1.6.1 の `AgentSession.abort()` は現在操作の abort を要求して idle を待つ `Promise<void>`、`Agent.abort()` は active run がなければ no-op。Pi wrapper は active send がない場合呼ばない。Cursor SDK 1.0.27 `Run` は `id`、`wait(): Promise<RunResult>`、`cancel(): Promise<void>`、`supports('cancel')` を持つが、型には cancel の受理・原因・競合時の勝者の保証がない。wrapper は pending を待って active を取り直し、なければ no-op、非対応は throw。どちらも成功 return だけでは当該 trigger が結果を生んだ証拠でない。通常完了と cancel、他の取消、非対応 / rejection、active 消失は競合し得る。session は失敗を warning にするが対象付き receipt を reducer に渡さない。ただし send の terminal 結果は終わり方を返す：Pi wrapper は `stopReason: aborted` を `cancelled` に（`pi-conductor-agent.ts` の `statusFromStopReason`）、Cursor wrapper は `RunResult.status` を返す。ADR 0099 の書き直し後は、cancel を呼んだ時点の対象 attempt とこの terminal 結果の照合を因果の根拠とし、cancel の戻り値には頼らない。cancel が no-op だった場合は send が正常完了で返るので区別できる。
- **inq-5 `typed_restore`**：調整役が保存 I/O・保存済み確認・一貫性検証・各 owner への組立順と commit・完了までの dispatch 抑止を担う。既存 owner には必要な型付き部分情報を渡す。未知と既知の空を区別し、不足を空・unknown 結果・過去 charge と推測しない。下記の限定境界を追加したが、実行層の確認・commit と復元失敗時の回復は未接続。保存成功を仮定しない。
- **inq-7 `separate_recovery`**：budget 停止と durable の ack / discard までの復旧停止を既存 inbox の別理由とし、閾値未満の復旧停止を budget と呼ばない。上記の限定射影・進行衝突・復元不足を併せて読む。
- **inq-6 `conservative`**：cancel 成功 return は因果証拠でない。因果不明なら確認済み中断・１単位除外を作らず、対象 batch / attempt / generation / trigger・charge・順序責務・send lease を保ち、対象付き warning を要求して terminal 結果を待つ。API 不在 / rejection と因果不明の警告理由は区別。正常完了は受理し、因果不明の cancelled は driver が `.unknown` に分類し対象 recovery / stop を維持する。先に受理した結果を遅い fallback で上書きせず、先行する明示 hold 解除を戻さない。結果が来ない場合や unknown は停止し得る。即時再送・除外を保証せず、新 timeout を定めない。SDK / provider が因果証拠を供給不能と断定しない。

### inq-6: conservative cancel の境界

【上部】`CancelDoesNotSettle` の fallback は matching send lease / interrupt request と未処理を要求し、lease・budget・hold・barrier・interrupt request を保ち、batch / attempt / generation / trigger / 理由付き `cancelWarning` を要求する。hold は直前値を保つため、解除済みなら false のまま。先行解除の由来は `HoldPersists` と正しい trace の前提であり、false 自体を解除の証明とはしない。`BarrierConsumed` は当該 pending cancel の terminal 結果や fallback を trigger の開始根拠としない。結果先行でも trigger の責務は保持し、対応する start または discard 等で消費する。

【下部・有限検査】`interruptCancelFailed` は `.apiFailure`、`interruptCausalityUnknown` は `.causalUnknown` として `interruptWarningNext` に対象と世代を渡す。matching waiting / lease 以外や重複・遅い fallback は no-op。`cancelUncertain` は既存 charge・budget・lease を保ち、後続 `interruptConfirmed` を拒否。`uncertainUnknown` は既存 charge を除外せず対象の unknown / recovery stop と先行責務を維持し、即時再送を拒否する。`uncertainFinished` は正常結果を記録し、遅い fallback は結果を変えない。明示 hold 解除後も false を維持。上部 `conservativeFallbackRule` と `cancelFinishedAckTrace`、下部 `ContractChecks` の有限例であり、全 trace / 実因果の証明ではない。

【実行層】session / backend adapter が API failure と因果不明を分類し、driver が対象・世代・trigger と別々の terminal 結果を相関する。cancelled が因果不明なら unknown として渡す。対象付き warning action は通知要求であり、観測正本・実受領は未接続。終端が届かない場合の進行、backend の証拠能力、既受理結果の runtime 排他は保証しない。新 timeout は設けない。

### inq-5: 確認済み中断の型付き復元境界

【範囲】`Packages/core/src/conductor/transition-core/formal/TypedRestore.lean` は、**確認済み interrupted batch subset** の純粋な組立候補であり、`stepConductor` / `inboxRestore` の実復元入口ではない。`InboxFragment` は batch key・ordered members / 選択属性・中断 attempt・直近結果参照・budget / generation / excluded / notified・seen ID・gate を inbox owner に渡す。履歴 owner は attempt / 結果 / interruption と別途確認した seen を受け、内容 owner は item ごとの参照を受ける。workflow は scope と別の request owner 情報。hold owner は queue / held・enabled・選択状態を、順序 owner は interrupt order・held / ready の順序・barrier を受け取る。normal member は durable inbox item に二重登録しない。入力と結果は部分情報であり、未記述の discard、残りの history 等を空にして既存 owner 全体を置き換えない。

【条件と有限検査】`Input` の各 owner 欄と freshness は `Option` で、`none` は未知、`some []` は確認済みの空。外側 `validated` は**調整役が保存済み・同一 snapshot・完全性と意味を確認したという入力**で、これ自体は保存の証拠ではない。`prepare` は加えて重複・内容参照・結果 index・対象 / 世代・中断訂正と seen、held / ready の分割を局所照合し、入力不足・不一致・再適用・revision / generation の stale を拒否する。`TypedRestoreChecks` は二つの batch の順序・hold / 解除済み ready・barrier・旧失敗と中断・excluded charge・内容参照の保持、未知と空、未確認・不足・不一致・再適用・stale の有限例。組立前と commit 未確認では `mayResume` は false。`allOwnersCommitted = true` は他の必要 owner を含む実 commit を調整役が確認したという外側前提であり、Lean は真実性を検証しない。

【実行層と残る不足】`Coordinator.installed` と更新済み freshness は組立**候補**であり、owner の実 commit や永続済み journal ではない。調整役は確認済み保存から snapshot ID / revision・各 batch の最新確認済み generation floor・適用済み ID を供給し、commit と freshness 確定の整合、部分失敗後の回復を管理する。これを行わなければ process を跨ぐ再適用 / stale 拒否は保証できない。revision 比較は確認済み単調順序を caller が供給する限定モデル。`ConductorRecoveryInbox` の process 内 Map / TTL はその正本ではない。

既存 `ConductorState` には upper の任意 barrier / held-ready 列の正本や消費入口がなく、ここでは owner 別の型付き候補を保持するだけで dispatch 制約に接続していない。さらに別 phase の batch、ack / size / discard、他の停止・未完了 I/O、reconnect 履歴、content 実体の検証、全体の保存順・原子性は未モデル化。これらを未知から空にせず、必要な全 owner の確認・反映ができるまで通常再開を認めないことが調整役の責務。上部 `RestartRestoresSavedInterrupts` の全射影・一般証明や runtime 到達性は未検証である。

【inq-9 `scope_restore`】[承認された引渡し範囲](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7612548107)により、「後続が設計を探らず TS を書き換えられる」という #1172 の目標は復元の接続設計・保存元確認に限って調整する。#1174 は既存保存元の完全性・revision / generation・適用済み確認、owner の実 commit と freshness 確定順、部分失敗からの再試行・回復、barrier / held-ready の正本・消費と dispatch 制約の**設計・確認**を引き受ける。配線だけで済むことや保存・復元成功の保証を意味しない。inq-5 の型付き入力、未知と既知の空の区別、不足 / stale / 再適用の拒否と反映確認までの dispatch 抑止は維持する。

### inq-4: automatic reconnect の `active_operation`

【実装の静的対応】`sendConductorWithReconnect` は backend send の結果を得てから reconnect するが、driver に send 結果を返す前であり lifecycle の send lease は active。`Send.batchReconnectRequested` は空 lease・対象の lastAttempt / unknown または exhausted / generation を要求する。上部 `ReconnectStarted` / `ReconnectCorrelation` は独立操作と send lease 中 automatic の両方を許し、`SendSettledLease` は後者の決着前に send が終わった場合の lease 引継ぎを表す。

【選択】以下の比較の B を `active_operation` として採用。A は不採用で、send 結果を先に返す順序へ runtime を変更する決定ではない。

| 案 | lease・結果と観測の順序 | gate・cancel 競合と上部への影響 |
|---|---|---|
| A: send 結果を先に reducer へ | backend send terminal → matching sendResult を受理・send lease 解放 → batch / prior / 世代等の適格性を判定 → reconnect lease / action → reconnectResult。接続成功を send 成功としない。 | 現行 helper の実行順変更が必要。下部が要求する phase・fresh ID、shutdown や他 gate、次の send を確認し、cancel は先に受理した terminal result を上書きしない。上部は独立 reconnect を許すので、選択した経路について**上部規則の変更なしで表現する候補**だが、全規則の適合は未証明。送信中 automatic の経路は提供しない。 |
| B: active send 中の automatic を下部へ追加 | send lease 中に operation / 対象を登録し実 reconnect 開始 → 結果が先なら send lease を保持して結果記録、send 結果が先なら reconnect lease へ引継ぎ → 残る結果を受理・解除。 | 下部の状態・入力・lease 遷移の契約変更が必要。他 gate と hold を勝手に解除せず、cancel / send result 競合でも operation と attempt を取り違えない調停が必要。上部には両順序の規則があるため**上部規則の変更なしで表現する候補**だが、下部と実行層の接続は未証明。 |

【下部の境界】`automaticReconnectStarted` は send lease 上の同一 batch / attempt / generation と未使用 operation を照合し、開始済み操作を記録する。**action は出さない**。send 結果と reconnect 結果は別入力で、先に reconnect 結果を受理したら send lease を維持し結果を記録、後に send が決着した時に対象 recovery を必要な場合だけ更新する。send が先なら未完了操作に lease を引き継ぎ、matching reconnect 結果で解放する。自動成功は budget / generation を reset せず、他 gate / hold を保持する。中断確認も同じ引継ぎを行い、parked を成功で上書きしない。既存の独立・明示 reconnect 経路は維持する。

【検査と境界】`ContractChecks` の `active*` は両順序、異 operation / batch / attempt / generation、重複、旧 result 入口の混入、正常完了、別 gate、中断確認・失敗、durable `inboxSend` を有限検査。実行時 trace・一般証明ではない。上部は reconnect 結果で active を消すため、結果先着後の下部 `result = some _` を完了済みの内部記録に射影する候補が必要である。normal 完了後の history view、legacy `preTransient`、restore / discard が介在した stale 世代の扱いは未接続。stale 結果を拒否しても operation の後始末や進行を保証しない。unmatched の全 eligible 停止・warning も別途必要。

【実行層責務】session / driver と backend adapter は単一 owner として実開始に対応する一意 operation と batch / send attempt / generation を固定し、実際の開始と登録を競合なく整合させ、２結果をそれぞれ同じ組で一回ずつ reducer に届ける。結果先着・中断・停止・他 gate との競合を直列化し、開始登録の拒否を実操作の未開始と推測しない。開始 callback を後付け buffer して新規 start action として再実行しない。供給・callback の真正性、process 越し ID と配送の一回性は未実装・未証明。inq-5 の実行時復元と inq-6 の実行層配線は未接続。

### driver の6情報：供給と候補 owner

【実装の静的対応】現行の供給可能範囲と、採用前の候補を区別する。下部の受理と実行層の供給保証は別。

| 情報 | 現行の供給可否 | 候補 owner・必要な入力 / 未接続 |
|---|---|---|
| batch | 部分可：`waitForDispatchBatch` は選択 event・reservation と内容を得るが、復旧まで持つ正規 batch ID はない。 | reducer の `dispatchCommit` / inbox batch を唯一の membership owner とし、driver が workflow 付き key を選択確定から結果・再送へ渡す候補。restart 越しの ID と内容保存は別途必要。 |
| 先行 attempt | 部分可：`ConductorDispatchLifecycle.beginSend` は lease の attemptId を発行し、settlement は同じ token を照合する。 | driver が batch key と attempt を紐づけ、受理した結果を `sendResult` / `History` に渡し、reconnect に prior を渡す候補。結果の保持・restart 時の回収と世代間 freshness は未接続。 |
| budget 世代 | 現行 driver には供給を確認できない。下部は既に batch ごとの世代・charge と照合を持つ。 | **候補**：inbox を budget / generation / charge の唯一 owner とし、select・reset・restore で世代を更新、開始時に generation を attempt context に固定。driver が batch / attempt / generation を interrupt・reconnect 入力に返す。復元 count の charge 内訳や process 跨ぎの一意性を推測しない。inq-5 は確認済み freshness の受渡しを要求するが、process を跨ぐ保存と正本は未接続。 |
| reconnect operation ID | 明示 lifecycle lease はあるが、自動 callback は agent ID / source で operation ID・batch / prior を渡さない。 | lifecycle / driver が fresh operation ID を発行し、開始から結果まで batch / prior / generation と共に保持・入力する候補。send 中は上の `active_operation` に従う。実行時配線は未接続。 |
| interrupt の因果 | 部分可：`cancel(): Promise<void>` の戻り値は根拠にならないが、send の terminal 結果は `cancelled` / 正常完了 / error を区別して返す（Pi・Cursor とも adapter 変更不要）。cancel を呼んだ対象 attempt の記録と、結果との照合は driver に未実装。 | driver が cancel 呼び出し時に対象 attempt を固定し、その send の terminal 結果 `cancelled` と一致した場合のみ `interruptConfirmed`。副作用の有無は確かめない（ADR 0099 のとおり許容）。close による abort と取り違えないよう attempt で照合する。 |
| cancel 失敗・因果不明 | API 不在 / rejection は session が warning（Cursor 非対応は throw）、対象付き結果は reducer に未伝搬。成功 return の no-op は send の正常完了、取り消しは `cancelled` として terminal 結果で区別できる。 | session / backend adapter・driver は対象と因果根拠を固定し、`interruptCancelFailed` と `interruptCausalityUnknown` を区別して供給する。因果不明 cancelled は unknown に分類し terminal 結果を相関して渡す。warning は要求であり実受領ではない。結果未着・unknown で停止し得て、timeout や即時再送は保証しない。 |

## #1118 の下部形状と未接続

下の #1119 の記述は変更前の静的対応であり、ここに記す新しい下部形状と一部異なる。inbox の自動 attempt は閾値への計上時に budget gate と通知要求を出す。旧 Bridge の「invoked 直後に gate が欠ける」という定理は成り立たない。送信 attempt と reconnect operation は、それぞれ同種の受理済み ID の再利用を拒否する。実行層が新しい ID を供給できることや process を跨ぐ一意性は未確認。

`interruptBegin` は共通 batch / attempt / generation と到着済み trigger を照合し、hold と順序責務を一段で登録する。`interruptConfirmed` は同じ相関・lease と caller の因果確認を受け、batch を保持し、該当する invocation の一計上だけを除外する。通知要求済みの場合は必要なら訂正要求を出す。明示 resend や未計上の場合は既存消費を減らさない。旧 trigger なし `inboxEvent (.interruptConfirmed …)` は拒否する。因果確認の根拠や driver の相関供給は未検証。

queue 到着は選択属性と opaque 内容を保存する。`dispatchCommit` は選択結果の ordered member を共通 batch に登録し、queue / held から同一遷移で除去する。内容 table はコピーせず保持し、所在・membership の正本は queue / held または batch である。workflow を含む `BatchKey` で normal / durable の同じ外部 batch ID を区別し、durable restore / ack は normal batch を置換しない。既存の payload を持たない初期射影から内容を推測しない。所有の一般不変条件は未証明。

`ContractChecks.lean` の `normalCommitted`〜`normalDuplicateSuccess` は、選択確定時には計上せず、invocation → failed → 相関付き明示 reconnect → 対象だけ reset → 同じ batch の新 attempt を有限入力で検査する。同じ外部 ID の durable budget と failed 履歴も保持する。`autoReconnect` 以下の有限例は自動成功の非 reset、明示失敗・別 batch / prior / 世代・重複 / 遅延結果、他の size gate の保持を検査する。結果完了時に別 attempt の attention を解除しない有限例もある。これは全 stale 状態の証明ではない。reset は成功結果一回に限り、通知受領や実送信を意味しない。driver が operation / batch / prior attempt / generation を供給できることは未検証。

`interruptOrder` は順序付きの batch 参照・先行 trigger・相関・処遇を一箇所に持ち、payload / budget を重複所有しない。`nestedAQueued`〜`nestedLaterCommit` は A→B→C 中断、C 完了、明示解除、元 batch A→B→通常後続を正規遷移で検査する。再中断や再送失敗後も A の順序を保持する。`earlyReleased`〜`earlyAReplay` は cancel 待ち中の解除を後着確認が覆さず先行責務を維持する例。`cancelFailed` 以下は warning 付き next、対象を保留しないこと、unknown を中断としないことを検査する。`durableReplay` は durable batch を同じ owner で再送する。`replayNotice` は中断 / reconnect と prior result を member 外の前置情報として返す。worker failure member の整理要求は対象 send の完了時のみ返し、実整理を意味しない。有限例は一般 trace の順序証明や provider の副作用の一回性ではない。

停止は `stops` の attempt 別 attention / batch 別 recovery、inbox の batch 別 budget・size・ack gate、hold と shutdown を独立に保持する。相関付き batch reconnect が対象 recovery のみを解除し、他の停止を消さない。durable budget gate は ack まで残し、対象再送のみ通す。`attentionAttempt` は旧比較用の最初の attention の導出射影であり正本ではない。`batchAvailabilityUpdated` は active batch lease・attempt・世代を照合する。旧無相関 `availabilityUpdated` は no-op で、旧 oracle は unsupported → 後続 unmapped とする。旧 gate 語彙は scope を持たないため `StopGate.toGate_ofGate` の往復は durable に限定する。

旧 oracle の active attempt snapshot に世代は存在しないため、その attempt の invoked / result は unsupported → 後続 unmapped とし、世代を推測しない。旧 hold buffer の queue 写しも正規の内容所有を表さないため unsupported とする。TS 実装・fixture の変更や trace 比較は行っていない。

### 条件別の材料と境界

| 条件 | 正規定義 / 有限例 | 未接続・仮定 |
|---|---|---|
| 同一 batch の復旧、明示 reset / 自動非 reset | `dispatchCommit`、`batchReconnectRequested` / `reconnectResult`、`normalCommitted`〜`autoRetry` | 外側が operation / batch / prior / generation を供給する保証 |
| stale、他の停止と durable ack | `batchAvailabilityUpdated`、`multipleStops`、`durableRecoveryStart`〜`durableRecoveryAck` | 全状態の証明、driver callback の相関供給 |
| B1: 3 単位目の通常成功と停止の局所解除 | `InboxBudget.stepDetailed` の normal finished、`b1Start100`〜`b1NextInvoked`、`b1FinishedWithOtherStops` | 後者の他 gate / stop は注入状態での有限例。全 trace や runtime 到達性は未証明。履歴・計上は維持 |
| 入れ子順序、解除先行、cancel fallback | `interruptBegin` / `interruptConfirmed` / `interruptCancelFailed`、`nested*` / `early*` / `cancelFailed` | 真の因果確認、保存 / restart と deferred application、一般 trace の証明 |
| member / 内容の保持 | `InboxBudget.Batch` と `queuedContents` / `inboxPayloads`、`collidingDurableAck` | opaque payload と正規化 table の一般不変条件 |
| worker failure 通知 | `workerFailuresDelivered`、`nestedAConfirmed` / `nestedAReplayFinished` | 完了分類の caller、実際の通知整理、durable restore の種別情報は未接続 |
| 起動 prompt、非 TTY、永続 commit | 下部に投影しない | 各実行層で別途接続・確認が必要 |

### 追加の責務割当（未接続）

reviewer の補足に従い、`UnmatchedReconnectStops` の全 eligible 停止・warning、`ExplicitResendOnce` の operation ID 一回性、観測・通知の正本と実受領は既存契約を実装するための引受先が未接続として保持する。inq-1 により裁定済み・支持済みにはならず、引受先を割り当てられなければ別途諮る。

### #1119 からの変更と TS 書き換え箇所

- `packages/core/src/conductor/transition-core/conductor-transition-core.ts` の `stepConductorCore` と `selectConductorDispatchBatchCore`: 選択確定の batch 所有、対象別停止、相関付き availability / reconnect、interrupt の順序責務と一段確定。旧単一 attention と無相関 `agent.availability` はそのまま対応しない。
- `packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts` の inbox 遷移: workflow 付き key、共通 budget 世代、invocation 時の閾値 gate / 通知、対象計上の除外、durable-only ack / restore。
- `packages/core/src/conductor/conductor-session-driver.ts` の `waitForDispatchBatch` / `runEventConductorSend` と interrupt / reconnect 分岐: 原因確認と ID の供給、cancel warning fallback、同じ batch の新 attempt、経緯を同一 request に含める実配線。実配線できることは未確認。
- `packages/core/src/conductor/conductor-send-reconnect.ts` と lifecycle caller: 自動・明示 operation の相関、接続結果と send 結果の別表示、他 gate の尊重。bootstrap / 非 TTY / 保存と worker failure 通知の後処理は別途確認する。

## 現行の停止と解除 (#1119)

【静的対応】下部の入口は [`Contract.lean`](Packages/core/src/conductor/transition-core/Contract.lean)。`ConductorState` の lease、availability、attention、shutdown、hold と inbox を `stepConductor` で更新する。これは ADR 0098 / 0099 に変える**前**の記述であり、将来の上部 [`Flow/DispatchRecovery.lean`](Ensemble/Flow/DispatchRecovery.lean) に適合するという意味ではない。

| 現行の停止要因 | 止める判断 | 更新・解除と残るもの |
|---|---|---|
| shutdown 要求または実行停止の観測 | send・reconnect 要求と schedule | それぞれ別の入力で設定する。発行済み lease は取り消さない。この下部に解除入力はない。 |
| inbox の任意の stop gate | 通常 send と schedule | ack 成功は対象 batch の ack / budget、discard 成功は対象の一理由を解除する。失敗時は残る。明示 resend には別の受理条件がある。詳細は下の #1105。 |
| lease | send・reconnect 要求、confirmation | matching result や未送信 abort 等で解放する。古い result は無操作。 |
| availability / attention | send 要求 | availability 更新または reconnect 結果と confirmation は別の入力。成功した reconnect は attention、hold、inbox gate を解除せず、再送 action を出さない。 |
| dispatch hold | 保留対象の移動と held からの選択 | 明示解除後も held 自体は残る。通常 queue の immediate source が先、次に eligible な held、最後に通常 queue。hold は `canDispatch` の条件ではない。 |
| turn・idle・source・byte 制限 | 選択する batch | `dispatchSchedule` は caller の option と state の turn / continuation から決める。選択、queue / held からの除去、開始は別入力。 |

schedule は send 要求と違い、lease・availability・attention を直接見ない。`dispatchSelection` は action と、選択時の scheduled 観測をまとめた射影であり、外側の `none` は未記述または別入力、`some none` は選択なし。`queueAccepted` と `turnsUpdated` も観測・action の別欄である。選択は配送や開始を意味しない。

### TS と下部の対応

| TypeScript のファイル | 関数・入力 | Lean の定義 |
|---|---|---|
| `packages/core/src/conductor/transition-core/conductor-transition-core.ts` | `stepConductorCore`：`send.requested` / `send.started` / `send.result`、`applySendResultLifecycle` | `stepConductor` の `sendRequested` / `sendStarted` / `sendResult`、`canDispatch` |
| 同上 | `reconnect.requested` / `reconnect.result` / `agent.availability` / `recovery.confirm` | `reconnectRequested` / `reconnectResult` / `availabilityUpdated` / `recoveryConfirm` / `recoveryConfirmUnspecified` |
| 同上 | `queue.arrival` / `queue.remove` / `dispatchHold.set` / `dispatchHold.buffer` / `dispatchHold.remove`、`isHoldableDispatchEvent` | `queueArrival` / `queueRemove` / `holdSet` / `holdBuffer` / `holdRemove`、`isHoldable` |
| 同上 | `dispatch.schedule`、`selectConductorDispatchBatchCore`、`selectDispatchBatchCore` | `dispatchSchedule`、`selectDispatch`、`Selection.selectBatch` |
| 同上 | `dispatch.continuationConsumed` / `dispatch.batchSettled` / `dispatch.turnsAfterBatch` / `dispatch.turnsAfterSend` | `continuationConsumed` / `batchSettled` / `turnsAfterBatch` / `turnsAfterSend` |
| 同上と `packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts` | inbox restore / select / start / invoked / result / size / ack / discard | `stepConductor` の `inboxRestore` / `inboxEvent` と `InboxBudget.stepDetailed`。詳細は #1105 の表 |
| `packages/core/src/conductor/conductor-session-driver.ts` | cancelled と queue 上の interrupt による confirmation 要否・次の dispatch の判断 | reducer 外。入力に現れる結果と queue のみを扱い、cancel の因果や中断 batch の保持は未接続 |

【現行の非対称】`isHoldableDispatchEvent` は `harness.connectivity.recovered` を非 trigger でも保留する。`selectDispatchBatchCore` は通常 queue の選択主体を trigger に限る一方、`selectConductorDispatchBatchCore` は解除済み held の**全件**が `canDispatchConductorSendCore` を満たせば mode を確認せず全件を選ぶ。そのため inform の connectivity だけでも、held と turn 条件が揃えば選ばれる。部分選択では通常 selector を使い、idle は許可、byte 上限は既定値になる。これは静的読解であり、runtime 到達性や不具合の判定ではない。

【指定範囲のモデル内例】`ContractChecks.lean` の `stopSend`〜`stopDiscarded` は、失敗・reconnect・confirmation と inbox gate・hold を別々に追う人工入力列。既存 TS test `applies send results only to the active attempt and preserves confirmation rules`、`models reconnect as a start effect and result event only`、`keeps a retry-exhausted stop until discard commits, then resumes other batches` に部分対応するが、同一 trace の実行はしていない。`informOrdinary` / `informSelected` は上記非対称のモデル内例で、単独 inform の runtime 到達性は未確認。`choiceOperator` / `choiceContinuation` は byte 制限と continuation を検査し、既存 TS test `arbitrates a released hold in the existing immediate/held/queue order` は選択順に部分対応する。これらは全域同値ではない。

【抽象化・未接続】caller が event の ID を TS object identity に対応づけ、kind / mode・source 名・idle・UTF-8 byte 数と、旧 hold 射影の kind / trigger を矛盾なく渡す。一般選択に必要な属性がない場合は未記述とし、選択なしと区別する。負の max turns は 0、負の byte 上限は `none`、未指定の上限は 1048576 に対応づける。異常な JS number、本文、stale permission の prune、idle option の決定、外側の waiter・予約・非同期順序、provider、永続化と再送は扱わない。TS の `lastFailureClass` の state は射影せず、failure class を結果観測に保持する。TS は completed の bool と任意の failure class を受け、下部の failed / unknown の区別は caller が与える。confirmation の attempt 省略は別 constructor で表し、いずれも lease 中は解除しない。bootstrap・issue loop 全体・reminder の時刻と通知はこの Issue の範囲外であり、#1030 の対象外決定や #1094 の bootstrap 保留解除ではない。旧 narrow `holdSelect` は限定射影として残し、一般選択を別の理想契約にしない。

## Issue session の停止と再開 (#1031)

上部の文面は [`Flow/SessionResume.lean`](Ensemble/Flow/SessionResume.lean)、証明と有限例は [`Flow/SessionResumeProof.lean`](Ensemble/Flow/SessionResumeProof.lean)。一件に注目する view と例示 relation は、方式や実際の保存を表すものではない。

| 対応先 | 対応と未接続 |
|---|---|
| ADR 0088 §§2–3 | `CommittedOutcomeRetained` は outbox commit 後から inbox commit まで同じ結果を保持する**必要条件**、`HandoffPreservesOrigin` は受理時の同一性と拒否時の outbox 保持。`OutcomeRecoveryPossible` は環境の受理を含む経路の存在。実 outbox の durable commit、再提示元へのアクセス、handoff ack、inbox commit の protocol・実装対応は **unmapped**。最終配送、電源断、outbox commit 前の損失は保証しない。 |
| ADR 0091 / `Bridges/ConductorRestoreComparison.lean` | `UnknownNeedsEvidence` は同一 attempt について根拠なしに unknown を確定へ変えない条件。`NoLateSendMisattribution` は旧 send 応答を別 attempt に付けない条件。根拠の実取得・永続化、budget / marker、`selectedUnknown` の具体 relation からこの view への射影は **unmapped**。結果 unknown の一律再送禁止ではなく、既承認の条件付き recovery を変更しない。 |
| `Flow/Properties.lean` / `Flow/BatchRecovery.lean` | 一件 view は batch・全 member・pending・ack / discard を表さず、restore を跨ぐ trace relation と `BatchRecoveryStep` の接続は **unmapped**。`OutcomeRecoveryPossible` と例示有限経路は #855 の全 reachable pending `RecoveryPossible` を代替しない。 |
| 現行 runtime | `WorkerSession` / `openWorkerAcpSession` の保存 ID と `session/load`、`WorkerRuntime` → `ConductorInbox` → `SessionEventQueue`、conductor factory の resume は静的な関連箇所。現行の completed stale filter、保存結果不明、旧 producer からの再提示と相関、permissions / authority の判断に関する上部 trace refinement は **unmapped**。現行 runtime に commit 後回収を実装済みとは主張しない。 |

`AuthorityRequiresDecision` は未許可から許可への変化に独立の判断を求める上部条件である。`exampleSafety` はこれを含む上部条件を例示 `Step` の更新から示す。任意 relation では `unauthorizedAcrossRun` / `noStartWithoutDecision` が上部条件を前提に判断なしの開始を排除し、`observationGrantViolatesSafety` / `lateGrantViolatesSafety` が指摘された権限獲得を含む relation の不適合を示す。`decisionEnablesResumeWitness` は別の判断を含む開始経路を示す。判断の実行主体・妥当性と runtime への接続は **unmapped**。`retainedUntilInbox` は任意 relation が保持条件を満たすという前提の下で有限実行を扱う。`unknownAcrossRun` は例示 relation の根拠なし有限実行に限る。`exampleOutcomeRecoveryPossible` は受理 event を選べる例示 relation の可能性であり、環境の進行保証ではない。有限 witness は commit 前後の停止、観測欠落、旧 send 応答、再停止、handoff 拒否後の受理、別途与えた権限を示すが、特定の ID の生成・保存、provider の生死、live authority の妥当性を証明しない。

`Bridges/ConductorRestoreComparison.lean` の before-start 候補は、caller が渡した identity と ledger の view を再 snapshot する局所性質を示す。実際に世代をまたいで unknown attempt の同一性と budget を保存・復元する仕組み、正規 restore と Flow への接続は **unmapped**。候補の値の保持を、永続保存や実復元の成功とは読まない。

`outbox` は inbox commit 前の回収責務を表す一件の意味上の view であり、物理 outbox の削除・ack は意味しない。`inbox` も commit の view である。これらの実状態からの射影は未定義。`logicalSession` / `AttemptKey` / `Outcome.origin` は対象を区別する抽象名で、実 ID の一意性や開始時から全 child を識別できる前提ではない。論理 Issue session の名前を復元時に得て照合できること自体は **unmapped**。旧 worker outcome と旧 conductor send result は別で、例示 relation の旧 send 観測 stutter は committed outcome の破棄を許すものではない。inbox commit 後の ack / 明示 discard、観測した send success の未 ack crash、複数 outcome の同時進行、provider 停止 / 継続自体はこの view では扱わない。保存順序や不明時の全体停止も選んでいない。counter の不一致は[既報](https://github.com/otolab/agents-ensemble/issues/1031#issuecomment-7407640364)の別問題として残す。

## shutdown と conductor 下部（#1079）

【上部仕様・静的対応】照らす先は `Flow/Shutdown.lean` の一 attempt view。下表は局所的に支える部分と未接続を分けたもので、上部 relation の合成証明ではない。

| 上部規則 | 下部が支える局所部分 | 不足・意味の違い・対象外 |
|---|---|---|
| `StartNeedsStartEvent` | 選択、lease 要求、matching `sendStarted` を別にし、開始観測は matching start に限る。 | `started` は lease 単位、上部は実 send 開始。実行層の入力順・実呼出しと上部 view の射影は未接続。選択が最終的な開始に至る保証はない。 |
| `StartFactPreserved` | 停止要求・実行停止観測は現在の lease と `started` を変えない。 | result は現在 lease の `started` を消す。これは attempt 開始履歴の保存を証明せず、履歴を持たないことだけで上部違反とも断定しない。履歴と射影は未接続。 |
| `JudgmentNeedsEvidence` | 停止入力は `lastResult` を変えない。結果分類は caller 入力である。 | 上部 judgment と根拠 event・根拠の妥当性は表さない。未開始でも matching result を受ける局所条件だけから根拠の十分性は言えない。 |
| `StartExcludesNotInvoked` | 選択や停止だけから開始や確定結果を作らない。 | 下部は `notInvoked` judgment を持たず、矛盾排除の全体条件は未接続。 |
| `RequestPreservesFacts` | `shutdownRequested` は mode のみを記録し、現在の lease・started・結果を維持する。 | mode 付き TS event は現行 session から未接続。上部の要求とこの event の対応、開始履歴・judgment の対応は未証明。実行停止観測を要求と同一視しない。 |
| `LateObservationPreservesJudgment` | 現在の matching result を入力として扱う。 | 待機終端、遅延観測と判断の反映を区別する状態や event は下部にない。実行層の遅延結果の扱いは未接続。 |

【現行の局所決定】最初の `shutdownRequested` mode を保持し、異なる再要求でも上書きしない。`executionShutdownObserved` は別の flag を立て、毎回 `stopExecution` action を返す。後者の再観測時も action を返すことは TS reducer の現行決定であり、上部規則の帰結ではない。二つの状態を OR にした gate は send / reconnect の新規要求を拒否するが、これは上部に照らす先がない局所決定であり、shutdown 要求後の実 send 開始の一律禁止ではない。発行済み lease は停止で取り消さず、matching start / result は別入力として受ける。実行層が action を実行する保証はない。

【指定範囲の有限検査】追加 guard と既存 `conductor-transition-core.test.ts` のケースの対応は次のとおり。同一 trace や全入力の同値は意味しない。

| 下部 guard / 対象 | 既存 TS ケースと限界 |
|---|---|
| `requestedClose`・`requestedAgain` の mode と空 action | `keeps queue and held items when shutdown precedes lease acquisition` は単一要求に部分対応。異 mode 再要求の既存ケースは未確認。 |
| `observedOnly`・`requestThenObserved`・`observedThenRequest` の mode / flag / gate | `observes execution shutdown without inventing a mode or revoking an issued lease` は観測のみの例。両順序の既存ケースは未確認。 |
| `observedAgain` を含む `stopExecution` action | 同ケースは初回観測に部分対応。再観測の既存ケースは未確認。 |
| 両停止入力による lease / started 保持、`startedAfterStop`・`resultAfterStop` | `keeps queue payload ownership and accepts started/result after reentrant shutdown`、`observes execution shutdown without inventing a mode or revoking an issued lease` に部分対応。TS の payload-free transfer は下部にない。 |
| 停止後の send / reconnect 要求拒否 | `keeps queue and held items when shutdown precedes lease acquisition` と実行停止観測ケースは send に部分対応。停止後 reconnect 拒否の直接対応ケースは未確認。 |
| `operatorSelected` と queue 保持・複数候補 / held / hold / 適格性の領域外 guard | `keeps selection, send lease acquisition, and actual send start distinct`、停止前の queue 保持ケースに部分対応。領域外を同じ形で検証する既存ケースは未確認。 |

異 mode 再要求、両順序、再観測と選択領域境界は、照合テストの人工入力列で TS と Lean をそれぞれ検査する。有限例は runtime 到達性を示さない。

【未接続】provider 停止・結果確定、取消し、永続化、再配送、Open Question drain、process 終了、session resume、#855 の `RecoveryPossible` と実行層の配線は対象外。結果が失敗か unknown かの TS 上の区別も従来どおり未接続。詳細な射影と差分は [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照。

## retry budget と inbox gate（#1105）

【上部仕様と局所契約】対象は accepted ADR 0088 / 0091 に基づく [`Flow/RetryBudget.lean`](Ensemble/Flow/RetryBudget.lean) と、凍結 `conductor-inbox-transition-core.ts`。下部 [`formal/InboxBudget.lean`](Packages/core/src/conductor/transition-core/formal/InboxBudget.lean) は10入力の gate / budget に必要な射影であり、TS の全機能や上部 relation の全履歴を保証しない。`step` の閾値は正の引数、TS との有限照合は3を使う。runtime での設定可能性を意味しない。`stepConductor` はこの helper を呼び、inbox の gate・batch と外側 lease / hold / lifecycle を一つの state で受け渡す。旧 `stepInbox` の独立状態は除き、受理・完全 restore を `stepConductor` に統合した。notice の純粋構築は `recoveryStartCandidate` として残し、正規 step が受理後に同じ helper を呼ぶ。TS / Lean の全入力についての同値性は示さない。

`ContractChecks.lean` は正規の accept → commit → select → 外部 preflight → start → invoked → result と、復元 recovery / resend の有限経路を検査する。正規 state は完全な logical batch の attempt 履歴を持たず、Flow state との対応や旧草案の定理は未移行。検査は runtime 到達性や全域的な同値を意味しない。

#1127 では旧草案の独立 `State` / `Event` / `step` と全 writer / 保存欄を実除去し、`ConductorState` / `stepConductor` を正規実行境界とした。旧 item kind / status・lease metadata・history / source を正規入力から捏造せず、旧 state / event の adapter や二重実行はない。正規 inbox の accept と明示 commit、select / preflight / start / invocation、result / ack / discard を区別する。旧比較は明示入力と純粋候補に限定し、実行受理や Flow 全体対応とはしない。既存 `inboxAcceptUnclassified` は persist 要求のみで、classified commit 結果から item や accepted を生成しない未接続の予約として残る。詳細・旧名は [ConductorCore.md](Ensemble/Bridges/ConductorCore.md#現行構成) と [最終旧名表](historical/LegacyReducerInvariant1127.md)。

### 状態・入力・観測の責務

inq16 では正規 `ConductorState.history` に、外側 gate 成功後の一回の typed inbox receipt と通常 send / reconnect の既存 guard から部分履歴・seen attempt ID を記録し、`lastResult` は同じ履歴から導出する。旧履歴・allocator・reconnect・confirmation・item status writer は全て退役。caller ID を維持し、省略 ID や source / kind / global freshness を補わない。restore / ack / discard 成功は明示入力・受理に限り、runtime 到達や Flow 全体対応は主張しない。旧 shutdown / stopped と tick / now も inq17 で退役し、明示 mode の正規要求と別の停止観測を境界とする。停止 action は完了ではなく、session mode caller の接続と停止観測の一時 state 利用は未検証範囲。旧名と未代替は [history](historical/HistoryInvariant1127.md)、[shutdown](historical/ShutdownInvariant1127.md)、[最終旧 reducer](historical/LegacyReducerInvariant1127.md) を参照。

inq11 により旧 total budget 欄と正規 batch 内 count を除去し、正規 inbox の有限 ledger を唯一の live owner とした。inq12 により旧 start と旧 restore 試作の budget writer・旧単独閾値を除去し、正規 select / invoked / unknown / 実入力 count を使う restore と phase / gate 受理を最終基準に採用した。正規 select が batch 不在の既存 ID を選ぶと count は 0 に初期化される。旧 reader は後続区切りで退役した。旧 schedule / selector は退役し、仮想 restore も inq14 で退役した。これらは runtime 到達性や旧・正規の一般同値の証明ではない。詳細と旧保証の対応は [ConductorCore.md](historical/ConductorCoreStages1127.md#inq11--inq12-finite-ledger-と計上受理境界)。

次の表は `InboxBudget` helper の局所 view を説明する。正規 `stepConductor` は別途、同じ state で accept / payload / tombstone と外側 lease / attention を扱うが、その runtime 接続や永続性は保証しない。

| 下部の情報 | 判断・観測に必要な理由、初期根拠、更新 | 落とす区別 |
|---|---|---|
| 全 pending item の ID / hold 免除 | 初期 fixture または restore 入力から受け、選択は指定 ID の存在・非空・重複なしを自ら判定。ack / discard 成功で対象 member を除く。 | helper の view は item 本文・producer・pending acceptance・tombstone を持たない。正規 step は payload / accept / tombstone を別欄で保持するが、永続性は含まない。 |
| batch の ID / ordered member / phase と batch 独立の有限 budget ledger | restore 入力は一意 ID を検証し count を ledger に設定。batch の count は ledger から読む。未登録は 0、batch 不在 ID も保持する。 | 物理保存、ID の生成・履歴、一意性の runtime 保証。任意の初期 Core 自体の batch ID 一意性は型で強制しない。fixture の ID 表は string → Nat の一対一対応という仮定。 |
| batch の hold 免除・recovery 可否・active attempt の ID / origin / invoked | restore / selection 入力からの分類、start・invoked・pre-call・result で更新。matching と同一 active attempt の再加算を区別する。 | holdClass の免除種別間の差、既終了 attempt の ledger、実 invocation の証拠。restore の units から過去の attempt を導かない。 |
| 全 gate の `(batch, reason)` 順序付き list | restore 入力と size / result / ack / discard から更新。全 gate が通常 selection を止め、明示 resend は対象 budget gate 以外の gate があれば止まる。 | gate の永続保存、外側の attention / lease。順序・重複は射影で落とさない。 |
| 局所 hold と pending discard | hold は初期 fixture または restore 入力、pending は discard 要求 / result。discard の相関は `(batch, reason)`。 | holdClass の分類の真実性、外側 hold・実 send の停止、要求固有 ID と保存成功の真実性。 |
| ordered action / observation | preflight・start・dispatched・pre-call retry・ack / discard persist・retry・notify・scheduled / discarded を種類・対象・関連 ID で比較。 | `processResumeNotice`、通知の本文・選択肢・受領。notice の受渡しは従来の別 projection のみで比較する。 |

`select` は caller が batch / member ID 列を与える要求であり、操作者指定と自動候補を区別しない。下部は結果を注入されず、独立再生した事前 state と入力から判定する。入力列の順序は受理後も保持する。hold 免除は入力属性から分類し、局所 hold とその通過判断を別々に扱う。上部 hold と同一であり、外側の実行可否も同じという対応は別の未検証仮定である。`stepConductor` の `send.requested` / 狭い hold selection は同じ inbox state の gate から停止を判定する。ただし任意 trace についての停止保証や、全体 refinement は未証明。

### 10入力の局所担当

| TS 入力 | 下部が扱う部分 | 残る部分 |
|---|---|---|
| `inbox.restore` | 一意 ID の複数 batch・入力 count・recovery 可否・全 gate と局所 hold の再構築。重複 ID は全 state no-op | 過去 attempt の ledger、永続 snapshot の妥当性・tombstone。入力外 ID の budget は保持 |
| `inbox.batch.select` | gate・局所 hold・member 所在と競合に基づく要求の受理 | 候補生成・一般 scheduler・全 membership 契約 |
| `inbox.batch.start` | helper は reason 別の gate / hold・active attempt。正規 step は lease / availability / attention も確認する。 | 明示 selection ID の実行層との対応 |
| `inbox.send.invoked` | matching active attempt の一回の計上・observation | 実呼出し根拠、全履歴の attempt identity |
| `inbox.send.preInvocationTransientFailure` | 未 invoked の非計上、retry 要求 | 根拠の真実性、既計上後の再分類 |
| `inbox.send.result` | 未確認 unknown / finished / 明示失敗の局所 count・gate・action。正規 step は外側 lifecycle も更新する。 | TS unknown と上部の結果区分の対応、実行層との接続 |
| `inbox.sizePreflight.result` | size gate・非計上・通知 action | サイズ計測・再検査 |
| `inbox.deliveryAck.result` | 失敗時 retry / 通知、成功時対象解除 | 保存確定・耐久性・retry の実行 |
| `inbox.batch.discard` | 対象と gate の確認、pending と persist 要求 | 操作者選択・保存実行 |
| `inbox.batch.discard.result` | matching 成否・対象 item / gate の局所削除 | 要求固有の相関、再取込防止・耐久性 |

TS が実際に解除する gate と上部 `mayClear` の**許可集合**は別であり、「同じ batch の他理由を常に保持」という追加条件は置かない。

| 事象 | 上部が解除を許す対象 batch の理由 | 凍結 TS が実際に解除する理由 |
|---|---|---|
| ack committed | ack / budget | ack / budget（同じ batch の size と他 batch は保持） |
| discard committed | budget / size | 要求の `gateKind` に一致する理由のみ（同じ batch の別理由と他 batch は保持） |
| size resolved | size | この10入力には discard 以外の size 解除 event がない |

これらは局所状態を直接与えた有限例も含む。`restore` の gate 再構築は通常解除の非干渉として扱わない。上部 `discardCommitted` が要求する保存上の確定・再取込防止は TS の result flag だけからは得られない。要求と結果に固有 ID はなく、同じ `(batch, gateKind)` の再要求中に来た古い result を区別できない。有限実行の入力は同組の result の受理を示すが、その結果が本当に旧要求由来だったか、runtime で到達可能かは未観測。相関を下部や adapter が補わず、分類保留の接続上の差候補とする。

### 上部6規則への支援と差

【対応仮定つき有限検査】[`RetryBudgetBridgeChecks.lean`](Ensemble/Bridges/RetryBudgetBridgeChecks.lean) は `Flow/RetryBudget` の述語を実際に評価する。規則が event に適用されないため自明に true になる場合は、検査を通過した保証として数えない。未観測の値は埋めない。

| 上部規則 | 検査した局所部分 / 状態 | 未接続・適用外 |
|---|---|---|
| `ConservativeCharge` | fresh invoked の units と仮定した ledger の一段を検査。下部は同一 active invoked を二重計上しない。 | ledger は fixture の比較仮定であり restore の count から得られない。他 event では述語は自明 true。 |
| `ExcludeKnownPreCall` | 未 invoked の pre-call と仮定した非計上 ledger を検査。 | 根拠の取得・真実性、既計上 attempt の未決再分類。他 event は自明 true。 |
| `ExhaustionStops` | 下記の invoked 直後は、対応仮定の下で **false**。 | result は同一 attempt の二度目の invoked に写さない。通知の本文・選択肢・受領は観測不足。他 event は自明 true。 |
| `IndependentStops` | fresh invocation の事前条件と、size 超過の非計上・gate・通知 action を仮定つき有限 guard で検査。 | 外側の実 dispatch・全通常 send の保証ではない。他 event は自明 true。 |
| `ExplicitResend` | 他 gate の阻止と明示 invocation の自動 units 非加算は下部 guard。上部述語は架空の selection ledger を仮定した一例のみ。 | TS に selection ID がなく、1選択高々1回を接続できない。明示 invocation の表示合算も未決。 |
| `ResolutionIsolation` | ack 失敗・commit の有限例を、action を retry 要求・通知発出とみなす仮定で検査。複数 batch の gate 非干渉は別途有限照合。 | 全 event / 履歴での保証、通知受領、継続 retry、実保存確定、discard 上部 event の根拠は未接続。 |

【A 候補・人の裁定前】restore count 2 → recovery start → invoked で、TS と下部は count 3、batch / item 保持、budget gate なし。重複 invoked は再加算せず、同じ attempt の unknown result で初めて gate と通知 action が現れる。2単位が別の既計上 attempt に由来し今回が fresh、TS invoked が上部の実呼出しに対応するという仮定の下、`exhaustedInvocationWithoutGate` は**任意の上部 result・通知一覧・選択肢の値**で `ExhaustionStops` が false と示す。gate 欠落と通知・選択肢の観測不足は別であり、後者が存在しないとは判定しない。result をまとめれば中間段を隠すため、各段を保持する。lease は budget gate ではない。runtime 到達性、上部への実際の対応と A/B は未裁定。

【A 候補・人の裁定前】discard pending 中に同じ batch の明示 resend を開始し、finished result が ack gate を追加した後、元の discard committed result を渡すと、TS と下部は batch / item と budget gate を除去し、ack gate を残す。後続 ack result は batch 不在のため無操作。上部の `ResolutionIsolation` は ack gate がある batch の `discardCommitted` を禁止する。`discardCommittedWhileAckPending` はこの局所段が通知一覧・retry flag に依存せず false になることを検査する。ただし TS の result が保存上の確定と再取込防止を含む上部 event に対応すること、実行層でこの順序が到達することは未接続で、runtime 欠陥と断定しない。

【指定範囲の有限 guard と既存 TS test】[`InboxBudgetChecks.lean`](Packages/core/src/conductor/transition-core/formal/InboxBudgetChecks.lean) の restore / budget / ack は `restores the same unknown batch, tracks retry budget units, and keeps ack retry separate`、複数 batch と gate は `keeps retry budgets batch-local while retry exhaustion stops shared dispatch`、pre-call と未確認 unknown は `retries only a confirmed pre-invocation transient without counting a send` / `charges an uncertain automatic send even when invocation was not confirmed`、hold と混合 batch は `does not let an exempt item make a mixed batch bypass a later hold`、discard は `keeps a retry-exhausted stop until discard commits, then resumes other batches` / `blocks hold bypass under a size stop and clears only the committed discard gate` にそれぞれ部分対応する。既存テストは意図の証拠であって上部仕様の正本ではない。同一 trace や一般同値を示さない。

TS↔下部の段ごとの観測、元33段と追加分の別集計、単一値変異、射影外の詳細は [TRACE-COMPARISON.md](TRACE-COMPARISON.md#1105inbox-gate--budget-の独立再生) を参照。

## conductor transition core

Issue [#955](https://github.com/otolab/agents-ensemble/issues/955) のパイロットと #956 の境界整備を扱う。
`packages/core/src/conductor/transition-core/index.ts` は今回の内部 import 入口として追加し、
既存の本番 call site をこの barrel 経由に切り替えた。npm package exports や外部利用者向け API は追加していないが、既存の `@agents-ensemble/core/operator-runtime` が公開する `ConductorDispatchLifecycle` は payload の型制約と実行時拒否が変わる。

### 対応

| 上部 `Ensemble/Flow/` | 下部 `transition-core` | 対応状況 |
|---|---|---|
| `AcceptanceConsistent`（process-local な新規 item と受理観測） | `stepConductor` の inbox accept / accept result | 【照合候補】accept は保存前の要求、accept result は commit 後の局所観測。四箇所の既知 ID を拒否する条件はあるが、上部への ID・状態・観測の射影、実 commit / producer handoff、全 event の trace は **unmapped**。 |
| `PendingDiscardConsistent`（pending item と破棄観測） | `stepConductor` の inbox discard result | 【照合候補】下部は選択済み batch の保存確定後に batch / item を除去し tombstone と観測を出す。上部の pending item 破棄と同一視できず、ID・状態・観測の射影は **unmapped**。batch 全体と再取込抑止は `DispatchRecovery.DiscardAfterCommit` の別規則で、view 間も未接続。 |
| `WatchRetryConsistent`（対象を外部分類した watch report） | operator-agent の report retry | 【照合候補】`ObservedHistory.retrySaved` は限定例で保存後の再投入と遅延した結果を一段に写す。scope の正しさ・網羅性、ID、一般 trace と runtime は **unmapped**。interrupted batch の元順は別規則。 |
| `CompletionRecordConsistent`（相関済みの完了結果と attempt 記録） | `stepConductor` の send / inbox result | 【照合候補】結果受理と attempt の相関に関わる局所 guard はあるが、`ResultAcceptance` の実際の根拠、履歴・completed への射影と view 間の対応は **unmapped**。send 完了と delivery ack は別。 |
| dispatch 観測・結果と状態の対応（旧 `ObservationConsistent` は削除。reconnect / interrupt は `DispatchRecovery.lean` の `StartCorrelation` / `ResultCorrelation` が候補） | `stepConductorCore`、Lean `stepConductor` | 【静的対応】lease を取る要求と開始を分け、matching start で渡された data を observation に返す。結果は completed / failed / unknown を区別する。上部の view との射影、実 send 開始との厳密な対応、全 trace は `unmapped`。 |
| `BatchRecoveryObservationConsistent` の batch recovery と全 member coverage | `conductor-inbox-transition-core.ts` の `stepConductorInboxCore`、Lean `ConductorTransitionContract.stepConductor` | `batches` の member ID は accept 時の重複拒否に使えるが、完全な recovery ledger・全 member の Flow observation coverage・状態と attempt の対応はない。通知・membership・budget は同じ state で扱うが、上部との整合、永続化、実行層との接続は **unmapped**。 |
| `RecoveryPossible`、再送の根拠（`DispatchRecovery.lean` の `NoUnjustifiedReplay`。旧 `NoAutomaticInputReplay` は削除） | conductor / inbox の複数 event と外側の lifecycle | 【静的対応】下部は失敗確定と結果不明を分け、confirmation は再送 action を返さず attention のみを解除する。ただし完全な attempt 履歴を持たず、再送の根拠の全 trace は `unmapped`。確認と matching result の lease 解放は回復の局所材料だが、全 reachable pending の有限回復経路、他 gate・外部結果は `unmapped`。環境成功・配信を約束しない。上部の定義・性質は変更しない。 |
| 境界値と JSON wire | `boundary-value.ts`、`formal/Wire.lean`、`WirePayload` | TS の公開入出力を runtime 検証し、専用 codec と Lean wire parser を例で往復検証する。上部には wire の性質がなく、TS/Lean の全入力同値や JS 値から Lean 値への証明はない。一般化された `BoundaryPayload` の述語は依然として呼び出し側が与える。 |

### 公開境界の棚卸し（#956）

`transition-core/index.ts` の定数以外の conductor / inbox 公開関数は共通 wrapper で**全引数と正常戻り値**を検証する。`create*State` の初期値、各 `step` の state / event / state・effect、選択・判定・射影 helper の引数と戻り値も対象。出力検証には、有限値の加算が overflow する場合も含む。値を変更せず再投入時に再検証する。内部 reducer を直接 import するコードは公開境界外であり、この wrapper の保証は及ばない。

| 入出力・生成元 | 取り扱い |
|---|---|
| `send.requested.payload` → lease / `startSend.payload` | driver の `ConductorDispatchPayload` と operator-agent の `{ batch }` が `beginSend` に渡る。型制約と runtime 検証の後、元の参照を受け渡す。例外時は予約を解放し、選択イベントを消費しない。 |
| `SessionEvent` / permission `request.raw` | ACP / broker の `raw: unknown` は維持。conductor permission は policy 評価と pending 登録前に検証し、queue の取り込みでも検証する。conductor 専用の絞り込み型を使用する。登録後の失敗では新規 pending を除去し、inbox processor は待機側を reject する。 |
| `ConductorInboxItem.payload` | durable inbox 側の入力から受理・永続化 action / state に移る opaque 値。`BoundaryValue` と wrapper で制約する。値の内容は重複判定に使わない。 |
| `deliveryUnknownBatches[].processResumeNotice` → batch / restart action | 復元時の optional 値を保持し、restart recovery 時に `undefined` でなければ action に渡す。正常戻り値も検証する。実環境でどの値が生成されるかは未確認。 |
| codec / assertion | `assertBoundaryValue` は値そのものを検証し、`encodeBoundaryValue` は毎回再検証して新しい wire を作り、`decodeBoundaryValue` は wire と graph を検証する。通常の reducer 実行で codec を通さない。 |

`CursorBootstrapProjection.status` の `'unknown'` は文字列リテラルであり、未検証 `unknown` 型ではない。

#### 値域と wire

値域は `undefined`、`null`、boolean、string、有限 number、穴のない通常配列、通常または null prototype の plain object。共有は許可し、循環、Proxy、accessor、symbol / 非列挙 key、配列の追加 property、非有限数と特殊 prototype は拒否する。optional property の不在と存在する `undefined`、`null`、`-0`、object prototype を区別する。property の writable / configurable 等と参照同一性は wire の保証外（通常経路の参照は維持）。

wire は `version`、`root` と平坦な node table からなる tagged JSON。文字列と object key は UTF-16 code unit の整数列で、Lean JSON parser が孤立 surrogate を U+FFFD に置換する問題を避ける。Lean の `Wire.fromJson` / `toJson` は node / graph の検証と表現を持ち、`WireValid` はその Lean 側往復を条件とする。`ContractChecks.lean` は wire fixture の実行確認と、有効な wire payload の保持定理を置き、TS ↔ Lean の fixture は `boundary-wire-lean.test.ts` を使う。これは有限個のテストであり、TS validator と Lean parser が任意の malformed JSON や任意の値で一致するという証明ではない。特に Lean の JSON 数値表現は JavaScript の `-0` や丸めをそのままモデル化しないため、生成された正規 wire を用いる。既存の ACP、送信本文、watch state の serialization は変更しない。

### ズレの分類

#### C — 境界の型

#955 時点では payload / notice が `unknown` で、JSON への変換可能性も実行時に検証されなかった。#956 では上記の型・runtime・codec を追加したが、TypeScript と Lean の対応はテストとレビューによるもので、機械的な全入力同値性は未証明。一般化 Lean 契約の任意 predicate は concrete wire の保証ではない。実際に production producer が非許容値を出したと確認したわけではない。

ID 表現の C は下記の **fixture 境界に限定して**明示する。一般の runtime 接続は未接続のまま。TS の conductor attempt・inbox item・batch ID は `string`。下部は複数種別に一つの `Id` 型引数を使い、oracle は `Nat` を選ぶ。共有 Vocabulary の `EventId` / `AttemptId` / `BatchId` も `Nat` の abbrev で、モデル内の種別分離ではない。型一般化や Lean の等値だけでは TS の同一性・一意性を証明しない。

#### fixture ID の対応と条件（#1152）

【静的対応】[`TraceIdentity.lean`](Ensemble/Oracle/TraceIdentity.lean) と [`trace-identities.ts`](../../packages/core/test/conductor-trace/trace-identities.ts) は異なる境界型を用い、実際の oracle 入力と TS 観測射影の各 lookup を通す。TS reducer への入力文字列そのものは変えず、Lean 側で初期状態と入力 event を写す。TS の state / action / observation は比較射影で写す。fixture と expected wire の形式は不変。

| 種別 / scope | 対象 field（現在の対応射影に限る） | 対応 |
|---|---|---|
| attempt / 同一 lifecycle owner | send・inbox send・reconnect の要求、started / invoked / result / confirm、初期 attention、状態・action・observation の lease / attempt（初期 lease は未対応） | 同じ `ids` 表。send・inbox send・reconnect は別表にしない。 |
| inbox item / 同一 inbox | pending acceptance / item、discarded IDs、batch members、accept / restore / select、関連 state / action / observation | 同じ表の item lookup。Flow `EventId` への射影ではない。 |
| batch / 同一 inbox | 初期・restore batch、members の所属、gate / pending discard、select・start・size・ack・discard と状態・action・observation | 同じ表の batch lookup。conductor mode が空 / 非空だけを見る gate は ID を写さない。 |
| hold 参照 / fixture 内の object | 初期 queue / held、buffer queue、選択と state / effect の参照 | `holdRefs` の別対応。object 参照同一性を番号に写し、文字列 ID 表とは独立。番号は下部への境界で Nat に消去する。 |

【仮定と有限検査】各 fixture の `ids` は比較に使う定義域の全 ID を含む固定写像で、異なる文字列に異なる非負 safe integer を割り当てる。TS `readFixture` は表全体の値・単射性と key、および対応する初期状態・入力 event の ID field の well-formed UTF-16 を検査し、使用時 lookup は欠落を拒否する。比較途中の ID も well-formed UTF-16 を要求する。通常 JSON を経由するため、入力 ID と表 key が TS / Lean 間で同一文字列に復元されることが前提（孤立 surrogate は許さない）。これは #956 の payload 用 tagged wire の保証とは別であり、任意 JSON や文字列の往復定理ではない。直接 Lean executable を呼ぶ場合は TS 検査が走らないため、呼出側が表全体の単射性・定義域・well-formed な文字列と JSON 復元の一致を保証する。Lean lookup は使用時の欠落・Nat・safe integer 上限を検査するが、表全体を検証しない。hold も TS 側の参照と番号の一対一検査が必要。

固定写像は同種内で等値・非等値を保存する。Lean `equality_iff_of_injective` は**単射を仮定した一般関数**のこの事実の証明であり、実 JSON 表が前提を満たす証明ではない。共通表は同じ文字列を異種で使うと同じ Nat にする。型は Nat に消去されるので異種間の不等性を保証しない。現行対象の ID 比較は各種内だが、異種を直接比較する処理の追加時は再検討が必要。hold の Nat も他種と衝突し得る。型付き lookup のコンパイル検査と trace 実行は、field の意味付け・全 runtime 入力を証明しない。

写像の単射は ID の**生成時 freshness**、全履歴の一意性、`AttemptAllocator` の算術、上部の coverage 等の他の前提を導かない。restore 前後に同じ論理 item / batch を扱うなら両側で同じ固定写像と同一性根拠が必要。別 owner は独立した scope であり、同一文字列から同一 attempt と判断しない。process restart 後には同じ文字列の別 attempt があり得るため、generation 等の外部根拠なしに接続しない。operator-agent の selection 位置・ack 回数・hold gate はこの ID 対応の対象ではない。operator marker や Flow `EventId` への具体的射影、restart を跨ぐ identity / freshness、任意 runtime trace の refinement は未接続。有限比較の結果は [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照。

#### Inbox の重複 ID 判定 — B（Lean 契約側の見落とし）

TypeScript の `hasItemId` は `pendingItems`、`pendingAcceptances`、`discardedItemIds`、`batches[].itemIds` の四箇所を照合する。commit 済み discard の ID は tombstone に残り、同じ ID の再取り込みを拒否する。`conductor-inbox-transition-core.test.ts` の discard test（1136–1144 行）はこの拒否を確認している。

#955 の [B 裁定](https://github.com/otolab/agents-ensemble/issues/955#issuecomment-7306330534)を受け、旧 `InboxState` / `inboxHasItemId` に tombstone と batch membership を追加した。その後 #1127 で旧独立 state を除き、`ConductorState` と `knownInboxItemId` / `stepConductor` に統合した。`ContractChecks.lean` は各集合にある ID の拒否と fresh ID の受理を検査する。これは有限 guard であり、TS との全域一致、永続性や実行層での到達性を意味しない。

**実装の静的対応（到達性の候補）:** `stepConductorInboxCore` の `inbox.restore` は入力の `pendingItems` と batch の `itemIds` を別々に写し、その包含関係を検査しない。空の pending / tombstone と、`itemIds = [x]` の delivery-unknown batch を持つ restore 入力を与えると、続く `inbox.accept x` は `hasItemId` の batch 条件で拒否されるとソースから読める。旧 Lean 判定ではこの membership を表せなかった。select は全 member を pending から選び、ack / discard commit は batch と item を同時に除去するため、この restore 入力を使わない通常経路の独立差は別途確認が必要である。

**reducer の有限実行:** 空 state に `inbox.restore`（`pendingItems = []`、batch `id = "batch"` / `itemIds = ["member"]` / budget 1 / notice `{message: "resume"}`、hold false）を渡し、次に `inbox.accept` で `"member"` を渡す2回の呼出しを実行した。restore 後は pending / tombstone が空、membership に `"member"` があり、accept は effect を返さず受理待ちも空だった。有効な永続 snapshot や本番 producer からこの入力に到達するか、通常経路で独立差が生じるかは未確認。restore の入力整合性について仕様判断や A/B 裁定を行っていない。詳細は [#1030](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7471959047)。

**指定初期状態の有限照合:** tombstone の拒否・fresh 受理と、batch membership の拒否・fresh 受理をそれぞれ2段ずつ、TS snapshot と Lean の accept 射影で照合した。4段すべて equal。初期 state を直接与えた例であり、上記 restore → accept を Lean が再生した結果ではない。手順と比較範囲は [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照。

### send 開始・結果・確認（#1047）

照らす規則は、【上部仕様】選択と開始は別で、dispatch 観測は開始に対応すること、失敗確定後の通常 input 自動再送を禁じ unknown には承認済みの例外を区別すること、到達可能な pending ごとに回復可能な有限経路が存在すること、状態と観測を整合させること。下部は send 要求と開始の別、matching result・確認と lease の局所状態を表す。#1071 の後は hold 関連の狭い選択も表すが、上部命題の合成証明ではない。再送、終了後の再選択、provider、永続化や停止からの復元はこの局所状態の外にある。

【静的対応】matching lease の result は started 前でも受理・解放し、開始観測を補わない。旧 ToBe `step` の開始済み guard と `sendResultBeforeMatchingStartIsStutter` は旧入口とともに除去した。正規入口の結果を旧 schedule から導けるという意味ではない。ID を指定した confirmation は matching かつ lease なしの場合だけ解除する。TS の `recovery.confirm` は ID 省略でも解除するため、A/B 未裁定の差として残す。非完了で `requiresConfirmation = false` の場合は既存 attention を維持する。三値分類と availability は caller の入力であり、その正しさは保証しない。result に付随する failureClass は内容を判定しない opaque な observation として渡し、三値の根拠にはしない。

【上部仕様と静的対応】再送の根拠を述べるのに必要な同一 item・attempt と結果履歴、通常送信／operator resend／restart recovery の origin は局所契約にない。確認は再送ではないが、それだけで根拠のない再送がないことは示せない。item 状態と dispatch 観測の対応も未接続（旧 `NoAutomaticInputReplay` / `ObservationConsistent` は削除済み）。`RecoveryPossible` の lease・availability・attention は局所状態で別々に表すが、pending item、他 gate と環境を含む有限回復経路は未接続。これらは上部性質の証明ではない。

【照合用観測】oracle wrapper の `lastFailureClass` は受理された result observation からのみ更新し、TS の同名状態と比較する補助情報である。failureClass の解釈、結果分類の正当性、上部保証の根拠にはしない。result observation 自体の failureClass も別に比較する。通常 JSON 射影では不在と `undefined` を null にまとめるが、固定 TS snapshot は両者を wire で区別する。

#### 有限 guard と既存 TS reducer test の対応

【指定範囲の有限検査】下部の `ContractChecks.lean` は `Nat` の attempt 7 / 8、固定 payload、個別の一段または request → start → result → confirmation の有限例を使う。既存 `conductor-transition-core.test.ts` との対応は下表の静的な対応であり、同じ trace や同値を証明しない。

| guard / 対象 | 対応する既存 TS test | 限界 |
|---|---|---|
| `sendRequestResult` の lease / action / payload | `keeps selection, send lease acquisition, and actual send start distinct` | TS は参照保持も確認。Lean の payload は不透明値 |
| `sendStarted` の started / observation 数 | 同上 | TS は observation の内容も確認。Lean guard は個数のみ |
| `success` の lease 解放・attention・completed | `observes execution shutdown without inventing a mode or revoking an issued lease` | TS は shutdown を挟む別経路。結果分類の保持は TS に対応欄なし |
| `failed` の lease 解放・attention・failed | `applies send results only to the active attempt and preserves confirmation rules` | TS test は開始前 result。TS の transport class から failed 確定とは言えない |
| `unknown` の lease 解放・attention・unknown | 同 test の非完了 result と部分対応 | reducer の入力だけでは unknown を識別できず、三値の直接対応ケースなし |
| `earlyResult` の開始前解放・started なし・result observation のみ | 同 test の matching result | 固定 attempt 7 の unknown result を直接検査し、架空の dispatched を許さない。実 provider の開始や全入力への主張ではない |
| `staleResult` の lease 維持・observation なし | 同 test の stale result | TS 例は開始前、Lean 例は開始後 |
| `staleConfirm` / `matchingConfirm` | 同 test の不一致 / 一致 confirmation | TS の省略 ID 解除は下部の入力にない |
| `activeConfirm` の lease 中の確認抑止 | 同ファイル内に直接対応する確認ケースは未確認 | Lean は attention と active lease を手で組み合わせた初期 state。到達性は未検証 |

【未検証】未送信時の隔離・予約解放・lease 終端・attention は実行層と組み合わせる別の経路。`send.abortUnsent` / `send.transferControl` は契約に「まだ」書いておらず、対象外として決めたものではない。matching result による lease 解放から、全 lease 解放や crash 下の無条件解放を導かない。

### reconnect（#1055）

【現行の決定と見直し】reconnect と attention（confirmation gate）の独立、失敗 prompt の非再送は、ADR 0072 と上部 `ReleaseIndependent` に照らした**現行の決定の記録**であり、将来の意図を固定するものではない。独立性は [#1057](https://github.com/otolab/agents-ensemble/issues/1057) で見直しを議論中である。オペレータの方向は、`/reconnect` 成功時に失敗 batch を再送し、`/recovery continue` との二重操作をなくすこと。今回の局所契約・guard はその新しい方向を実装・決定したものではなく、見直し中の現行決定に対応する。

【上部仕様】先に照らしたのは `ReconnectRestoresAvailability`（成功した結果の**直後**に available）、`ReconnectResumes`（成功後、dispatch まで継続 eligibility と scheduler 弱公平性を仮定した無限実行の進行性）、`ReleaseIndependent` の reconnect 要求による hold・attention 保持と他の解除操作による lease・pending reconnect 保持である。成功自体、成功後の availability の永続、他 gate の解除、send 完了や配送は含まない。

| 入力・状況 | 下部の局所保証と上部への接続・限界 |
|---|---|
| 明示要求、lease なし・shutdown なし | 排他的 reconnect lease と `startReconnect` action を返し、availability・attention を維持。action は実行完了ではない。Flow の pending reconnect / queue、retry・frozen と、下部 hold・held から上部への射影を表さず、`ReleaseIndependent` 全体は **unmapped**。 |
| 要求拒否（lease 中または shutdown） | 状態・effect を維持する。send と reconnect は同じ lease を使い、双方の要求は排他的。これは待機要求の保存や処理順を保証しない。 |
| matching 明示結果 | lease を解放し、成否を availability に設定し、結果を観測する。attention を維持し send action を返さない。成功直後の一段は `ReconnectRestoresAvailability` を支えるが、Flow の全成功 event との対応や後続入力による維持は **unmapped**。 |
| stale／別種 lease の結果 | 状態・effect を維持し、成功した Flow event に射影しない候補として記録する。lifecycle の `settleReconnect` は token・数値 ID・attempt ID・kind の不一致で例外を投げるが、この例外は reducer 契約にはない。射影は全 trace の証明ではない。 |
| 自動経路などの外部 availability 更新 | 結果値だけを反映し lease・attention・send 開始や直近結果を維持、send action も返さない。TS は attempt 相関なしで更新する。callback の相関や正当性の**引き受け手は未確認**であり caller が保証済みとはしない。Flow の明示 reconnect event との対応は **unmapped**。後続の明示結果と外部更新の順序で最後の値は変わりうる。 |
| confirmation | 既存契約は matching ID かつ全 lease なしで attention のみ解除。reconnect 自体は attention を解除しない。TS の ID 省略時受理は #1047 の A/B 未裁定を維持する。confirmation の成立から availability・hold・送信成功を導かない。 |

【静的対応】`beginReconnect` / `settleReconnect` と `agent.availability` の reducer を対応箇所として読む。`setAgentAvailable` は availability 以外の state（lease、attention、queue 等）を維持するが、Lean は後述する hold 用の queue 射影を持つが、Flow の queue や `pendingReconnects` との対応は表さない。実際の通知・call の順序、transport、認証、process crash、callback の寿命・相関、TS / Lean の全入力同値は未検証。ToBe の明示 matching 射影は局所材料であり、自動 callback は #1127 inq-2 に従い started-send / attempt に相関せず更新する。

【進行性】下部は availability、lease と attention の一部を表すだけで、対象 item の継続 eligibility、scheduler の公平性、selection 後の実開始応答を引き受けない。有限例は `ReconnectResumes` の証明ではない。履歴・再送 origin がないため、reconnect の局所 action に send がないことも、根拠のない再送がないこと（`NoUnjustifiedReplay`）の証明ではない。

#### 有限 guard と既存 TS test の対応

| 追加した `#guard` | 既存 TS test・限界 |
|---|---|
| `reconnectStart` / `reconnectSuccess` / `reconnectFailure` の action・結果・availability・attention | `conductor-transition-core.test.ts` の `models reconnect as a start effect and result event only`。固定 ID の局所例。 |
| `confirmDuringReconnect`・成功後の attention 維持 | `conductor-dispatch-lifecycle.test.ts` の `requires explicit confirmation after an incomplete send`、`keeps availability and confirmation as independent state`。lifecycle と reducer は別層。 |
| `reconnectStale` / `oldResult`、`reconnectRejected` / `blockedReconnect` / `blockedSend` | reducer 意図テストの直接対応は未確認。初期状態や入力列は有限例で、runtime 到達性は未検証。 |
| `autoDuringSend` / `autoDuringReconnect`、`failureAfterAuto` / `autoAfterFailure` / `autoAfterSuccess` | reducer 意図テストに直接対応は未確認。driver の reconnect test は別層の材料であり、callback 相関の証明ではない。 |

### dispatch hold と狭い選択領域（#1071）

この節の D と `holdSelect` は #1071 の狭い射影・既存 trace 照合の記録である。#1119 の一般選択は[現行の停止と解除](#現行の停止と解除-1119)を参照。trace adapter の比較領域は広げていない。

【上部仕様】`Eligible` は各 item ID に pending と lifecycle ready を要求し、operator input / permission stall を hold の対象外とする。それ以外は hold OFF かつ当該 ID が held 外である必要がある。`HoldExemptDelivered` は、任意の有効な**無限実行**・時点・pending stall ID について、dispatch まで eligibility が継続し scheduler が弱公平なら、いつか dispatch されるという条件付き性質である。有限の選択例は公平性、進行性、send 完了や配送を示さない。`ReleaseIndependent` は各解除操作について対象外の停止要因を保持する。dispatch hold 解除時には held の変更を許すが、変更を要求しない。

【現行コアと caller の境界】`dispatch.schedule` 自体は通常 queue の hold 対象を hold だけで除外しない。driver の `waitForDispatchBatch` が hold 中の選択に先立ち `bufferDispatchHoldEvents` を呼ぶ。下部契約はその順序を自動化せず、buffer 入力が来た場合の局所遷移を記述する。したがって同期 core 単独で通常 queue の対象を必ず阻害するとは主張しない。これと別に、現行 selector は hold 中の **held 再選択**を抑止する。driver の呼出し順序の合成は中間の未接続であり、上部との合成・全到達状態も未検証。公開入出力型の不足は具体化していないため C とせず、driver が存在するため D とも断定しない。A / B の裁定や runtime 不具合とも判定しない（[#1030 の元の分類案](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7507083184)、[訂正](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7507524849)）。

`HoldState Id` は hold flag、通常 queue、held の ID・種類・trigger、autonomous turn を表し、`ConductorState` の同じ状態に組み込む。hold の設定、外部から渡された queue の buffer、held の明示除去、および狭い選択は `stepConductor` の event。buffer は現行 TS と同様、holdable がなければ state を変更せず、あれば渡された queue を対象に held に追加する。解除も選択も held を消さず、明示除去は選択とは別。send、reconnect、availability は同じ hold 状態を引き継ぐが、送信の完了、消費、保存・復元と driver は接続していない。

**全 held 領域 D:** 選択前に hold OFF、通常 queue 空、held 非空・全件 worker、turn 上限未達（`maxTurns = 0` は無制限）、shutdown / inbox gate が開いている場合。D は事前状態だけから判定し、選択の結果を入力に与えない。領域内では held 全件を順序どおり選択し、選択と scheduled observation を比較する。TS の通常 queue と held 間の競合は queue 空の条件により発生しない。#1071 の `holdSelect` 射影では、held が部分的に送信可能な場合、他種 held、競合や continuation を含む一般選択は領域外であり、`selectionUnmodelled` 印で表す。#1119 の一般選択は別の入力 `dispatchSchedule` として同じ状態へ接続した。hold 中は held を選ばない局所条件を `selectionWithHeldSuppressed` 印に残し、通常 queue の結果は未記述とする。これらは TS の action や選択なしとは解釈しない。shutdown / inbox gate では結果のない選択 action を表すが、今回の trace adapter はその gate を比較領域に含めない。別に hold ON・通常 queue が単独の trigger permission stall・shutdown / inbox gate が開いている狭い領域を扱う。stall の選択は held を解除・消費しない。`maxTurns` は非負整数として写せる場合に限る。

【上部との未接続】TS の解除は held を残し、選択後も保持する。上部 held にそのまま写すと解除後の `Eligible` と held 選択の対応がつかない。これは保持と阻害の意味上の射影未接続であり、C と分類しない。一般の ID・参照同一性の境界論点とは別に扱う（[#1030 訂正](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7507524849)）。旧 ToBe 草案は解除時に held を空にしていたが、[#1127 inq-7](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7538795083) の承認により保持へ変更した。inq15 で旧 held 欄・writer と、解除後も held ID を除外する旧 selector / schedule を退役した。正規の条件付き held 選択と Flow `Eligible` の接続は未証明。`ReleaseIndependent` は解除時の held 消去を要求しない。詳細と旧保証の範囲は [ConductorCore.md](Ensemble/Bridges/ConductorCore.md) を参照。retry・frozen・report / conversation hold・pending reconnect、項目の受理・永続化、Flow item / ID・dispatch 観測や scheduler との対応がないため、`Eligible` の全項目・`ReleaseIndependent` の全解除操作・`HoldExemptDelivered` の全実行は **unmapped**。

#### 有限 guard と既存 TS test の対応

| `ContractChecks.lean` の例 | 既存 TS reducer test・限界 |
|---|---|
| `holdBuffered` の holdable を held に移し、operator / reconnect / stall を通常 queue に残す | `holds eligible events in arrival order and leaves bypass events queued`。固定種類・固定 ID に限り、buffer caller の順序は検証しない。 |
| `holdReleased` の OFF と held 保持、`removeHeld` の明示除去 | `arbitrates a released hold in the existing immediate/held/queue order`、`removes held payload only after lease and retains it through shutdown result`。後者は lease / 実行層を含み同一 trace ではない。 |
| `allHeldDomain`、turn / queue / hold による領域外、`selectAllHeld`、`singleStallDomain` と非 trigger | 上記 arbitration test と `holds eligible events ...` に部分対応。単一 stall の実際の選択は別 fixture で有限照合し、一般選択や配送は未検証。 |
| `coreHoldBuffered` → `coreHoldReleased` → `holdSelect` の held 維持、availability 更新時の hold 保持、shutdown 時の結果なし選択 action・領域外の未記述印 | `keeps selection, send lease acquisition, and actual send start distinct` 等に部分対応。固定 initial state のみで、全操作・全停止要因の独立性は未証明。 |

### 下部 Lean が扱わないもの

- `ConductorTransitionContract.stepConductor` は send、reconnect、hold、inbox budget に加え、必要属性が揃った queue / held の一般選択を同じ state で扱う。詳細と未接続は [#1119 の表](#現行の停止と解除-1119)。未送信 abort は通常 send lease に限り、transfer、待機 reconnect、全状態・全 event はまだモデル化しない。
- 旧 `stepInbox` の item 重複検査は `knownInboxItemId`、notice 構築は `recoveryStartCandidate` に残し、正規 `stepConductor` が呼ぶ。完全 restore は item / batch / notice / tombstone を入力から置換する。匿名 membership は ID を捏造しない局所重複検査に限る。durable persistence と実行層はモデル化しない。
- TS reducer と Lean 定義の同値、production producer から reducer までの接続、外部 action の実行、上部 Flow の trace property は証明していない。
- codec の全入力往復定理、TS runtime 検証と Lean parser の同値、production 値の実流通は証明・確認していない。

## operator の局所コア・実行層・主体間の対応

operator の局所コアは同期判断の三スライスであり、runner 全体の一つの reducer ではない。下表は呼出し側の静的対応と有限テストの根拠であって、全 trace の refinement や新しい合成性質を証明しない。現行 owner と停止・失敗時の意味は [lifecycle 正本](../../docs/conductor-dispatch-lifecycle.md#operator-agent-の局所判断と実行層) に記す。

| 下部の出力 / 外部結果 | 引き受ける実行層 / 次の端点 | 有限例・残る未接続 |
|---|---|---|
| `stepHold`: 2 gate と OR edge | operator queue の `setConversationHold` / `setHold` が gate を保存し、実 report の移動・通知を行う | [hold の Checks](Packages/operator-agent/src/dispatch/hold-transition-core/ContractChecks.lean) / [TS 例](../../packages/operator-agent/src/dispatch/hold-transition-core/index.test.ts) は16単一遷移。[queue](../../packages/operator-agent/src/dispatch/operator-dispatch.test.ts) と [runner watch](../../packages/operator-agent/src/run/run-operator-agent-watch.test.ts) は有限 runtime 例。上部の全操作・観測は `unmapped` |
| `selectPriority`: 分岐別位置 → user / candidate / none | selector / queue が候補と実参照を準備し結果を batch に戻す。runner が予約・lease・watch commit・最終検証を実行 | [selector Checks](Packages/operator-agent/src/dispatch/selection-transition-core/ContractChecks.lean) / [TS 例](../../packages/operator-agent/src/dispatch/selection-transition-core/index.test.ts) は12固定例。選択は保存・send 開始と別。上部 `ScheduledDispatches` は `unmapped` |
| 全 committed member → `operator.send.started` → `operator.send.startMarker` | runner が同一 batch の全 occurrence を DTO にし、operator helper が lifecycle を mark。返る effect の source は runner の結果処理へ戻る | [core Checks](Packages/core/src/conductor/transition-core/ContractChecks.lean) / [TS 例](../../packages/core/src/conductor/transition-core/conductor-transition-core.test.ts)、[実 runner 例](../../packages/operator-agent/src/run/run-operator-conversation.test.ts)、[複数 report / retry](../../packages/operator-agent/src/run/run-operator-agent-watch.test.ts)。外部通知はない。実本体到達・Flow `dispatched` は `unmapped` |
| send completion → `stepAck` effect | runner の ack adapter が watch pool に commit 時の report IDs を渡し lock・保存を行う。失敗時は ack のみ再試行 | [ack Checks](Packages/operator-agent/src/watch/ack-transition-core/ContractChecks.lean) / [TS 例](../../packages/operator-agent/src/watch/ack-transition-core/index.test.ts) は固定有限列、[ack adapter](../../packages/operator-agent/src/run/run-operator-agent-ack.test.ts) と watch runner は有限 runtime 例。相手 conductor の回答 receipt ではない |
| 別 Issue session への operator message | `send_operator_message` → UDS `operator.message.send` → session `SessionEventQueue`。要求に対する `queued` はその queue への受理 | [UDS test](../../packages/core/src/session/open-question-control.test.ts) / [session test](../../packages/core/src/conductor/conductor-session.test.ts) は受理 / dispatch と Open Question 回答を区別。provider 完了・cross-process ID 対応は `unmapped` |
| Issue session の snapshot → operator watch | `session.observe` 等 / 保存 fallback → watch cursor / pending 保存 → operator queue → commit / send / ID ack | [watch runner](../../packages/operator-agent/src/run/run-operator-agent-watch.test.ts) は local UDS / fake model・保存・retry / ack の有限例。全 cross-process history・外部副作用・`NoEventLoss` は `unmapped`。at-least-once の report replay / peer 重複を exactly-once に読み替えない |
| stop / EOF / signal、reconnect、retry の外部結果 | runner / waiters、watch pool、lifecycle がそれぞれ取得・処理。reconnect 内部は model 外 | [runner watch](../../packages/operator-agent/src/run/run-operator-agent-watch.test.ts) の commit / retry × exit / EOF / SIGINT barrier、独立時計 retry、[recovery](../../packages/operator-agent/src/run/run-operator-agent-recovery.test.ts) の reconnect 成否と late SIGTERM、[conversation](../../packages/operator-agent/src/run/run-operator-conversation.test.ts) の late send result は有限例。`process.emit` は実 OS signal の証明ではない |

member の position は invocation 内、attempt ID は local lifecycle 内、watch report ID・conductorAgentId・UDS request ID・Flow EventId はそれぞれ別の名前であり、共通の永続 ID と仮定しない。`Nat` と TS の `number` / string ID の変換・同一性は未定義の **C（境界型）**。Flow や主体間の未対応は `unmapped` / D 候補だが、局所契約に event がないことだけから引き受け手不在を断定しない。duplicate start の effect 再生成と `abortUnsent` の guard 不在を含め、A / B の裁定や defect はこの対応表から導かない。物理 held queue や session 単位 frozen retry と上部の粒度差も、その事実だけでは反例ではない。

## operator の send 開始 marker

`runTtyConversation` は commit 後の実 batch を検証し、全 user / report occurrence を順序付き DTO に射影する。`sendOperatorWithReconnect` は既存の callbacks と method / receiver を準備してから `ConductorDispatchLifecycle.markOperatorSendStarted` を呼び、捕捉した `agent.send` を呼ぶ。`stepConductorCore` の `operator.send.started` は matching non-inbox lease の `sendStartedAttemptId` と `operator.send.startMarker` observation を返す。lifecycle は effect を返し runner が局所保持・結果処理の source として消費する。外部 event stream、相手への receipt、永続 ledger は作らない。既存 conductor の `send.started` / `dispatched`、最終検証前のログ `conductor.send.started`、結果後の report `batch.sent` は別である。

DTO の position はその attempt 内の occurrence、attempt ID は lifecycle instance 内、任意 reportId と conductorAgentId は現存値であり、いずれも Flow `EventId` と無条件に同一視しない。reportId の空文字と不在を保持する。commit 時の参照・frozen ID / payload は watch owner が持ち、user / report 内容を DTO に複製しない。`Contract.lean` の `stepOperatorMarker` は lease guard と marker list の局所射影だけ。`ContractChecks.lean` と TS test の有限例は一致の根拠であって、TS / Lean 全入力同値ではない。Lean の `Nat` と TS の `number` / string ID の変換・同一性は未定義。

| 関心 | 対応 / 未接続 |
|---|---|
| selector → 開始 | selection core の位置を queue が実参照へ戻し、commit / 再検証後に runner が DTO を作る。DTO 全 occurrence の有限 runtime 例を検査するが、Flow 全 member coverage の証明ではない。 |
| hold → 開始 | hold core は queue gate を決め、runner は既存 queue を選択する。gate から send / 外部配送は導けない。 |
| send 結果 → ack | 既存結果処理が report ID を ack core / watch 保存に渡す。ack は相手 conductor の回答 receipt ではない。未完了 report retry は新 attempt、reconnect / ack retry は開始ではない。 |
| `Flow.Observation.dispatched` | **unmapped**。marker 後に call の throw / callable proxy / process crash が起き、本体未到達でも marker が残り得る。#855 / ADR の実開始の意味を論理 marker に読み替えず、marker の存在から実開始、provider 受理・完了、各 SDK 試行を証明しない。 |
| 主体間 handoff | UDS の queue 受理、watch の poll / persist / operator queue、operator 自身の model send は別端点。ID の cross-process correlation、全 trace refinement・公平性・exactly-once は未証明。 |

marker 失敗は checked transition の state 代入前で、runner は agent を呼ばず、finish 済み user を rollback せず未送信参照を隔離し reservation release / lease settle / confirmation を各1回試みる。report の durable freeze は巻き戻さない。`holdUnsent` は best effort であり、cleanup failure や process crash を含む無条件の保持・解放保証ではない。重複 marker の effect 再生成と `abortUnsent` の guard は既存挙動を変更していない。

## operator watch ack の局所契約

`packages/operator-agent/src/watch/ack-transition-core/index.ts` の `createAckState` / `stepAck` と、同じディレクトリの `OperatorAckContract.initialState` / `step` は、1 回の ack 処理の状態・試行数・次操作を対応させる。`operator-watch-ack.ts` の `retryOperatorWatchAcknowledgement` が effect を実行する。これは内部モジュールの export であり npm package の公開 API は追加しない。

| 上部・実行層の関心 | 対応と限界 |
|---|---|
| 再送の根拠（`NoUnjustifiedReplay`。旧 `NoAutomaticInputReplay` は削除） | `unmapped`。ack core は user input や送信を扱わず、上部の再送条件を証明しない。実行層は ack のみ再試行するが、この局所契約だけでは runner 全体の挙動を導けない。 |
| `ResumeWatchPreservesReportHold` / operator の `ReleaseIndependent` | `unmapped`。hold・解除操作をこの core は持たない。 |
| `NoEventLoss` など合成性質 | `unmapped`。保存、配信、プロセス間 handoff を含む上部性質は局所 ack の結果から導けない。 |
| ack の成功 / 失敗・待機結果 | `stepAck` / `OperatorAckContract.step` の局所対応。実 Error、callback の例外、時間、EOF / signal、保存と lock は async adapter と呼出側に残る。effect 実行や永続化の成功を Lean は保証しない。 |

`ContractChecks.lean` の `#guard` は初期 state と具体的な列（初回成功、失敗後の待機と停止、2 回失敗後の成功、4 回失敗と terminal 再開始）に限る。探索ではなく、列の長さは最大 9 event、試行数 0〜4、retry 数 0〜3、待機は 5,000 ms の例である。`index.test.ts` に同じ列を並記する。`initialStart` は開始の 1 遷移だけの定理で、`#print axioms` は `propext` のみ。これは全 trace の性質や TS との同値性ではない。`operator-watch-ack.test.ts` は実 adapter と既存 waiter の個別ケースを検査し、runtime 全体の網羅を主張しない。

**境界型の C**: Lean の計数は `Nat`、TS の `AckState` は `number` であり、不正な値を実行時に拒否しない。対応を主張するのは初期状態から adapter が effect に応じて結果を返す列であり、任意の外部生成 state についての同値性は未検証。未接続とズレは失敗条件にしない。

## operator hold の局所契約

`packages/operator-agent/src/dispatch/hold-transition-core/index.ts` の `stepHold` と同居する `OperatorHoldContract.step` は conversation / report の2 gate と setter に対して次 state と OR の edge を返す。`createOperatorDispatchQueue` が二つの値の唯一の process-local owner であり、`setConversationHold` / `setHold` は core の結果を適用して `updateHold` で report の実移動と通知を行う。同期 listener の再入・例外、held / pending の実参照・順序・件数、clock、送信・保存・lock は core の外。edge が `unchanged` でも通知する。npm の公開 export は追加していない。

| 関心 | 対応と未接続 |
|---|---|
| `ResumeWatchPreservesReportHold` | `/resume-watch` は実行層から `setConversationHold(false)` を呼ぶ。下部の gate 更新は手動 gate を保持するが、上部の操作全体・観測・trace への接続は `unmapped`。 |
| operator の `ReleaseIndependent` | 二つの gate は局所的に独立だが、retry、frozen、他主体の lease 等は下部に含まれず、上部の性質全体は `unmapped`。 |
| `held` の粒度 | operator は最後の gate 解除で物理 held report を pending に戻す。Flow の抽象 `held` と物理 queue を直接同一視しない。既存の [`Composition.md`](Ensemble/Bridges/Composition.md) は operator 物理 held を隠す候補観測を記録しているが、全操作の観測忠実性は未証明。 |
| selection・送信・ack・保存 | `unmapped`。gate 操作から配信の成功・停止後の回復を導かない。#855 の命題も変更しない。 |

`ContractChecks.lean` の4行の表は4 state × 2 setter × 2 boolean 値の16単一遷移を固定値で計算する。`index.test.ts` は同じ表を TS で検査する。Boolean の組合せには網羅的だが、任意 trace・queue・TS/Lean の機械的同値性の証明ではない。型付き TS 呼出しの値と tag を前提とし、不正な JavaScript 値の実行時拒否は追加していない。queue と縦経路のテストは有限の runtime 観測であり、実 provider・process 間の保証ではない。

## operator selector の局所契約

`packages/operator-agent/src/dispatch/selection-transition-core/index.ts` の `selectPriority` と同居する `OperatorSelectionContract.selectPriority` は、呼出側が用意する分岐別の位置列から user / focus / OQ / continuation / normal・aged / fallback の優先順位を選ぶ。結果は `none` / `user` / 候補位置・理由・continuation 使用であり、送信を意味しない。内部 module の export であり、npm の新しい export はない。

| 関心 | 対応と限界 |
|---|---|
| 候補の順序 | 外側の `selectOperatorDispatchBatch` は現行どおり分岐ごとに filter / stable sort し、元候補の位置を射影する。同一候補が複数の列に現れてよく、dedup しない。focus / continuation の一致は元候補順。`reportType === 'open_question'` と `priority === 'open_question'` は別条件。 |
| 候補構築・実参照 | queue / selector が session grouping、時刻、ready latch と deadline metadata、frozen retry、実参照、UTF-8 byte 制限、選択後の current 判定を持つ。ready user があっても候補構築の latch は従来どおり行い、byte 超過時に report へ fallback しない。counterfactual の latch は別の WeakSet を使う。 |
| `ScheduledDispatches` 等の上部性質 | 局所 core は選択後の commit・send 開始・結果・観測・公平性を扱わず `unmapped`。#855 の全体性質、主体間 event contract、保存や停止の保証は導かない。 |
| frozen / retry | session ごとの候補と ready 期限は外部で準備する。上部 `frozen` / 単一 `retry` と operator の session ごとの意味・期限は粒度が異なり、全体の観測対応は未接続。既存 [`Composition.md`](Ensemble/Bridges/Composition.md) も参照。 |

`ContractChecks.lean` の12個の `#guard` と `index.test.ts` の対応表は、分岐優先と重複位置等の固定有限例であり、全入力・全 trace の TS/Lean 同値性ではない。TypeScript の位置は `number`、Lean は `Nat` で、不正な外部生成値を拒否する validator はない。実行層が同じ候補配列から生成した有効な位置の射影を前提とする。候補順の正本は外側であり、Lean は時計や sort の数値意味をモデル化しない。

公開 `selectOperatorDispatchBatch` の `number` には `NaN` や ±`Infinity` も入る。有限値に限定・正規化せず、元の分岐別 comparator を保つ。`operator-dispatch.test.ts` は NaN で共通 sort と分岐別 sort が異なる具体例、±Infinity と tie、複数件 batch の実参照を runtime で確認する。通常 runner での非有限値への到達性や外部 consumer の存在は未確認で、これらを defect と断定しない。
