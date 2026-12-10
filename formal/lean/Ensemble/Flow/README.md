# 上部スライスの読み方

> `Flow/` のスライスごとに、何を述べ、何を述べないかを置く。一覧は [formal/lean/README.md](../../README.md)。

## 旧 Flow と batch recovery

旧 Flow view の名前空間は `Ensemble.Flow` のまま。reconnect / interrupt の照合入口は `DispatchRecovery.lean` である。ADR 0098 / 0099 と衝突する旧規則（通常 failed 後の再 dispatch を禁じる `NoAutomaticInputReplay` とその証明、`ObservationConsistent`）は削除した。互換入口だった `Spec.lean` も無い。

| 置き場 | 内容 |
|---|---|
| [`Core.lean`](Core.lean) | 旧 view の状態・event・observation と有限 / 無限実行の基盤。新 view の共通型ではない。 |
| [`RecoveryEligibility.lean`](RecoveryEligibility.lean) | 旧 view の回復 event、選択可能性と公平性の前提。 |
| [`Properties.lean`](Properties.lean) | 旧 view における保持、解除の独立性、条件付き進行などの性質。 |
| [`ItemObservations.lean`](ItemObservations.lean) / [`ItemObservationExamples.lean`](ItemObservationExamples.lean) | 項目の受理・破棄・watch report 再投入と attempt 完了記録の一段条件と例。 |
| [`BatchRecovery.lean`](BatchRecovery.lean) / [`BatchRecoveryExamples.lean`](BatchRecoveryExamples.lean) | 再起動後の unknown batch を同じ ID・member で再送する relation、coverage の証明と例。[BatchRecovery.md](BatchRecovery.md) に範囲を記す。 |

旧 view の `Transition` / `Run` は具体 relation を連結するが、旧状態・event に固定される。新 view との trace 接続、旧証明の新 view への適用や runtime 適合は未証明。`BatchRecoveryStep` の unknown-only source を reconnect / interrupt の経路へ重ねて課さない。

### 項目の観測と完了記録（#1163）

`ItemObservations.lean` は削除した `ObservationConsistent` の dispatch 節や包括的な枠を戻さず、以下の一段の条件を独立して述べる。`Observation` は遷移の出力であり履歴ではない。完了観測は新設していない。

| 性質 | 対象と限界 |
|---|---|
| `AcceptanceConsistent` | 新規 ID の同じ kind の pending 化と accepted が双方向に対応する。process-local な抽象 view の条件であり、inbox の保存 commit・handoff は含まない。 |
| `PendingDiscardConsistent` | pending item の同じ kind の discarded 化と discarded が双方向に対応する。破棄の許可条件や選択済み batch 全体の破棄を規定しない。 |
| `WatchRetryConsistent` | `WatchRetryScope` が指定する watch report の再待機と requeued が双方向に対応する。scope は事前状態・event・ID から与え、観測や事後状態から作らない。対象外には何も課さず、常に偽なら空虚に成立する。分類の根拠・網羅性と retry の経路条件は別の未検証責務であり、旧来の「同じ遷移の非 completed result」を全 workflow に課さない。 |
| `CompletionRecordConsistent` | 既存の attempt 完了を保持し、新規記録と受理済み・相関済み completed result event を対応させる。`ResultAcceptance` は事前状態と event による外部の受理分類で、誤分類・常時偽を防ぐ実装との接続は未検証。`CorrelatedCompletedResult` は単独 send では同じ send lease、batch では同じ batch record と直近未確定 attempt を要求する。未受理や相関しない event の no-op は許す。delivery ack や provider の完了ではない。 |

`ItemObservationExamples.lean` は人工的な一段 relation について、両方向の欠落、scope 外、kind 違い、相関・受理・完了保持を確かめる。これは runtime の到達性や一般的な適合証明ではない。`ItemObservationAxioms.lean` は例の公理確認用。batch 全体の保存確定と破棄は `DispatchRecovery.DiscardAfterCommit`、interrupted batch の保持・元順は同 view の `InterruptedHeld` / `ReleaseHeldInOrder` 等が扱うが、新旧 view の射影は未接続。複数の具体段を一段に写す方法、ID、受理地点、保存・実行層も未接続である。

## DispatchRecovery（#1117）

[`DispatchRecovery.lean`](DispatchRecovery.lean) は ADR 0098 / 0099 の将来契約を、旧 Flow や TS と独立した稼働中 view の性質と、保存済み状態を前提とする restart 関係で記す。batch 本文・ordered members・元順序、attempt の確定結果、現在処遇、single lease、hold / gate / budget、観測を区別する。`running` は結果に基づく通知整理の根拠としてのみ扱い、その durable な処遇は定めない。保存成功、電源断耐久性、根拠の取得方法、provider 内の進行、副作用の一回性、最終配信を保証しない。

[`DispatchRecoveryExamples.lean`](DispatchRecoveryExamples.lean) の `orderedInterruptTrace`、`reconnectRecoveryTrace`、`cancelFinishedAckTrace` は同じ `View` / `Event` の中間状態をつないだ有限例である。`edgeOK` は各辺の相関・本文・履歴・順序・lease・gate・観測などの主要条件を計算して検査する例示 checker であり、上部の全述語と同値と証明したものではない。`earlyReleaseReinterruptTrace` は先行解除・再中断・元順の統合、`queuedInterruptCanPrecedeA` は interrupt 入力も ready 列にある場合の優先、`bothArriveWhileCancelWaiting` は待機中に B/C が到着し同一 operator batch にまとめられる一例。`earlyBarrierBlocksA`、`earlyBarrierCannotVanish`、`earlyConfirmationCannotResetHold` 等は上部述語の負例である。非空 relation の性質は各定理に明記した部分だけを証明する。Cursor の batch 不在 reconnect / bootstrap と one-shot の例示 relation も含む。いずれも runtime の到達性を示さない。

`DispatchRecoveryExamples.lean` は定理の完全修飾名との互換性を保つため、移動前の `Ensemble.ToBe.DispatchRecoveryExamples` 名前空間を維持している。

レビュー R1〜R4 への対応は以下の上部条件と局所例で確認する。例が上部全条件を同時に満たす一般証明ではない。

| 指摘 | 上部条件 | 例 |
|---|---|---|
| R1: 保留消失・解除後の順序入替 | `PendingInterruptRetained`、`RestoreReady`、`ReleaseHeldInOrder`、`InterruptOrderRecorded` / `InterruptOrderPreserved` / `InterruptPrecedesRedispatch`、`HistoryPreserved`、`ReleasedHeldPriority`。hold と割込み入力の先行責務は別。解除済み・後から確認された保留を元順で統合する。列の通常後続より保留を優先しつつ、先行責務の対象となる入力の開始は妨げない。 | `heldCannotVanish`、`releasedOrderCannotSwap`、`earlyConfirmationRetainsBatch`、`earlyBarrierCannotVanish`、`earlyBarrierBlocksA`、`earlyReleasedOrderCannotSwap`、3連続経路・再中断 |
| R2: reconnect 要求と結果の kind 相関 | `ReconnectOperationCorrelation`、`ReconnectCorrelation`、`SendSettledLease`、`ExplicitReconnectReset`、`ReconnectIsolation`。抽象操作 ID はこの process view 内で再利用しない。send 結果や interrupt 確認が先でも進行中の自動 reconnect に single lease を引き継ぐ。操作の決着は interrupted / finished / running の再送根拠ではない。 | `reconnectKindMatched`、`reconnectKindMismatchViolatesRule`、`automaticReconnectDoesNotReset`、`automaticResultAfterSendFailure`、`automaticResultAfterInterrupt`、`reconnectStepResetsOnlyTarget` |
| R3: gate の解除根拠と非干渉 | `GateRemovalEvidence`、`FinishedAndAck`、`ReconnectIsolation`、`DiscardAfterCommit`。別関心事の gate はその管理側の解除確定を独立事象で表す。明示 resend 成功後の ack は対象 budget gate を解除できるが budget の値を reset しない。 | `holdReleasePreservesOtherGate`、`externalGateMayClear`、`manualResendAckClearsOnlyOwnGate`、`manualAckGateRemovalHasEvidence` |
| R4: 新しい接続・送信観測の根拠 | `NewObservationsSupported` / `ObservationEvidence`、`OneShotObservationsSupported` / `OneShotObservationEvidence`。Cursor の batch 不在では別型の `NoBatchReconnect` が旧観測を保持し、新観測を `NoBatchObservationEvidence` で今回の操作と成否に相関する。初期 view の過去観測が正しいことは別の前提。 | `contradictoryResultRejected`、`fabricatedReconnectRejected`、`connectionIsNotSendSuccess`、`oneShotExampleObservations`、`noBatchFailureKeepsHistory` / `noBatchSuccessKeepsHistory`、`noBatchFailureCannotInventSuccess` / `noBatchSuccessCannotInventFailure` / `noBatchCannotInventOtherOperation` / `noBatchCannotLoseHistory` |

### 旧規則との入口・維持する条件

**#1117 の reconnect / interrupt を照合する入口は `DispatchRecovery.lean`**。`BatchRecoveryStep` の unknown-only source / origin 制約を、reconnect / interrupt の同じ trace に同時に課さない。通常 failed 後の再 dispatch を禁じていた旧 `NoAutomaticInputReplay` は削除済みである。新規則が扱わない再起動後の unknown recovery は `BatchRecovery.lean` に残る。各 view の対応・合成は未証明であり、下表は証明済み refinement ではなく規則の参照先である。

| 既存の条件・判断 | #1117 での入口と範囲 |
|---|---|
| failed / unknown 後の同一 input replay 制限 | `NoUnjustifiedReplay` は新規送信と interrupted / reconnect / 明示 resend / restart の根拠を区別する。`ReconnectRedispatch` は最新 failed / unknown と成功した reconnect を相関する。旧 no-replay は削除済みで、reconnect を禁止する規則は無い。 |
| batch / item identity、result / attempt と member coverage | `SameContents`、`SameRequest`、`HistoryPreserved`、`ResultCorrelation`、`StartCorrelation`、`BatchObservationCoverage`。coverage の `List.Perm` と本文・ordered member の完全一致は別条件。旧 ledger との射影や ID 永続性は未証明。 |
| 明示 resend 一操作一送信・budget 非 reset、batch discard | `ExplicitResendOnce`、`DiscardAfterCommit`。discard は batch 全体と再取込抑止の確定が根拠で、他 gate / hold を維持する。先行明示 resend の failed / unknown を reconnect 復旧から一律除外しない。操作認証や実呼出しは対象外。 |
| worker failure 通知の整理 | `WorkerFailureNotification`、`NotificationCorrelation`。同じ attempt の finished / running を根拠に整理し、要求・中断・送信開始では整理しない。通知整理を durable ack と同一視しない。 |
| completed 後の再送禁止・Issue delivery ack | `StartCorrelation`、`FinishedAndAck`、`ackBlocksAllStarts`、`ExclusiveUntilAck`。稼働中の finished と ack を区別し ack-only retry を保つ。ack 前 crash 後の unknown recovery は別境界で、この同一 process view は扱わない。operator-agent に Issue の ack を追加しない。 |
| single lease、hold・停止要因の独立、hold 例外 | `LeaseChangesOnlyOnEvidence`、`HoldPersists`、`ReleaseHeldInOrder`、`PendingInterruptRetained`、`GateRemovalEvidence`、`HeldDoesNotBypass`、`HoldExemptEligibility`、`ReconnectIsolation`。結果前の自動 reconnect は send lease を保持し、別送信を重ねない。新着の単独 operator / stall batch と既保留 batch を分ける。旧 `HoldExemptDelivered` の弱公平性を伴う無限実行の性質自体は新 view に射影していない。 |
| 保守的 budget 計上・3単位停止 | 通常 send の基準は引き続き `RetryBudget.lean`。新 view は `InterruptedHeld` の非消費、`ExplicitReconnectReset` の対象限定 reset、`ReconnectIsolation` / `ExclusiveUntilAck` の非干渉を記す。両 view の対応や全履歴の合成は未証明。 |
| Cursor bootstrap / one-shot | `BootstrapDecisionOnly`、`BootstrapRequest`、`NoBatchReconnect`、`NoBatchNextRequest`、`OneShotSafety` / `OneShotOpportunity`。条件付きの機会は時間内進行や成功を保証せず、one-shot view と batch view の接続は未証明。 |
| 未選択 item と restart | 未選択 item の保持は旧 `NoEventLoss` / `AcceptedEventRetained` の範囲に残る。保存上確認できる interrupt 保留は `RestartRestoresSavedInterrupts` が入口であり、未 ack のみを根拠に旧 unknown-only recovery / hold bypass を適用しない。中断が保存されず unknown としてしか復元できない場合は、ADR 0088 / `BatchRecovery.lean` の通常 unknown recovery の対象。両 view の trace 接続、受理・crash 後の保存・射影は未証明。 |

先行 hold 解除は [Issue #1117 の conductor 判断](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7535436109)に従い、結果確認時に再設定せず、別の順序責務を保つ。開始時の相関・hold・順序登録と、確認時の結果・処遇・lease はそれぞれ一つの論理更新であり、その間の cancel 待ちは短い更新区間に含めない。具体的な lock・時間値は指定せず、具体 trace の operator 承認も主張しない。

cancel 待ち中の複数 input は新しい LIFO / FIFO 規則を定めず、従来の選択に委ねる。現行 TS の `selectDispatchBatchCore` は operator source を優先し、選択された同 source の queue 順を保って byte 上限までまとめるが、これは将来契約との適合証明ではない。`bothArriveWhileCancelWaiting` は同一 batch になった一例であり、すべての到着順・サイズ・選択の証明ではない。

[inq-6 の `defer_application` 判断](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7535446173)は `DeferredInterruptStep` に反映した。短い更新区間中の到着は受理・保持し dispatch を変えず、区間終了後に `CurrentSend` を評価して適用する。現在 send がなければ古い attempt を cancel せず既存選択への引渡しを記録する。`DeferredPresentationHonest` は受理中を中断済みと表示せず、中断表示に相関した結果観測を要求する。`DeferredAppliedAfterWindow` は同一 process 内で区間が終了した後の適用を要求する進行の文面であり、`DeferredInterruptStep` 単独からの公平性・進行証明ではない。`deferredApplicationAvailable` は対応する cancel 開始が可能な場合の条件付き機会を示す。これらは汎用 queue・runtime lock・具体的な時間を規定せず、選択や送信の完了を保証しない。

`deferDuringStartingUpdate` と `deferAfterSettlingWithoutSend` / `deferTargetsCurrentSend` は開始・結果確定の各更新中に届く例。`deferredRejectsOldAttempt`、`deferredCannotApplyInsideUpdate`、`arrivalIsNotImmediateInterrupt`、`receiptCannotBeDisplayedAsInterrupted` は古い対象・早すぎる適用・誤表示の負例である。有限例は全上部述語の同時成立や実装到達性を意味しない。

[inq-7](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7535501981) は `SavedInterruptWellFormed` と `RestartRestoresSavedInterrupts` の snapshot 間関係に反映した。保存済み保留の hold・元順・本文・attempt 結果と保存済み先行責務を保持し、`restoredHoldBlocksStart` と `restoredInterruptIsNotUnknown` は未解除の保留と保存済み結果の不変性を示す。保存済みの明示解除を再 hold せず、既に解除された中断と先行責務も保持する。`savedInterruptRestartThenRelease` は復元→解除→A→B の有限例、`savedHoldCannotBeDropped` / `savedInterruptOrderCannotSwap` / `savedInterruptCannotBecomeUnknown` / `releasedInterruptCannotBecomeUnknown` / `savedInterruptBarrierCannotVanish` は負例、`unknownOnlyIsNotSavedInterrupted` は結果不明のみの場合との区別を示す。

この関係は保存上確認できた snapshot を前提とし、実際に保存されたこと・電源断耐久性を証明しない。`SavedInterruptWellFormed` を満たさない snapshot や不完全保存を、中断と推定しない。現行 runtime / 下部との適合、旧 unknown-only slice と新 view の trace 接続は未証明。

## SessionResume（#1031）

#1031 の harness 停止・再起動から Issue session 復元までの性質文面。**オペレータによる文面レビューの入口**。一件に注目した抽象 view であり、全 child の開始時追跡や保存形式を定めない。対応する例示 relation と証明は [`SessionResumeProof.lean`](SessionResumeProof.lean)、既存モデル・実装との未接続は [BRIDGE.md](../../BRIDGE.md#issue-session-の停止と再開-1031) に記す。

`SessionResumeProof.lean` は定理の完全修飾名との互換性を保つため、移動前の `Ensemble.ToBe.SessionResumeProof` 名前空間を維持している。

### 停止から再開までの読み方

`SessionResume.lean` は論理 Issue session の同一性、worker outbox commit 後の保持と同一性、send unknown の保全、遅延旧 send result の誤帰属防止、復元と実行権限の分離を、それぞれ別の上部条件として記す。`AuthorityRequiresDecision` は権限なしからの獲得を独立の `authorize` 判断に限定し、判断主体や保存方式は選ばない。`OutcomeRecoveryPossible` は到達状態ごとに環境が受理する経路を選べるという可能性で、最終配送・時間内成功を約束しない。process crash と電源断、通常 teardown と crash を区別する。

`SessionResumeProof.lean` の `exampleSafety` は追加した権限条件を含め例示 relation の全一段を対象とする。`unauthorizedAcrossRun` / `noStartWithoutDecision` は上部条件を満たす任意 relation で、判断なしの有限実行とその後の開始を扱う。観測欠落・旧応答による権限獲得はそれぞれ上部条件に反すると示し、`decisionEnablesResumeWitness` は別の判断後に開始できる例を示す。`retainedUntilInbox` は上部保持条件を仮定した任意の有限実行、`unknownAcrossRun` は例示 relation の根拠なし有限実行を対象とする。`exampleOutcomeRecoveryPossible` は例示 relation でのみ、環境が handoff を受理する経路を示す。`conditionalResumeWitness` と `committedBeforeCrashWitness` は同じ履歴をつないだ有限例である。例示 relation が稼働中に handoff 受理や authorize を選べることは、現実の実行条件の証明ではない。

これらは #855 の `RecoveryPossible`（指定 relation の**全 reachable pending**に対する経路）の代用ではない。Flow の batch / pending・`ConductorRestore`・runtime への trace 接続、保存成功、outbox と inbox の protocol、旧 outcome の相関は未証明。send の結果確定と delivery ack の間に crash した場合などもこの一件 view だけではモデル化しない。実行中 counter の文書・call site の差異は [既報](https://github.com/otolab/agents-ensemble/issues/1031#issuecomment-7407640364)の別問題であり、この条件の前提にしない。

## Shutdown（#1073）

#1073 の shutdown と dispatch に関する性質文面。既存の旧 Flow の性質を変更せず関心事を分けたスライスで、選択と実開始、要求と判断の根拠、遅延結果の観測と反映を区別する。新規開始禁止の境界は未決。例示 relation・有限履歴・負例は [`ShutdownExamples.lean`](ShutdownExamples.lean) に置き、実装の適合や `RecoveryPossible` の成立を示さない。既存 Flow、下部、runtime との接続も未検証。process 終了・owned resource teardown は既存 ADR に従う。

## RetryBudget（#1093）

#1093 の自動 send budget と inbox 停止に関する上部条件。ADR 0088 / 0091 の**将来契約**であり、durable inbox は現行 runtime に未実装。閾値は抽象化し、ADR の目安3単位は停止規則の docstring と有限例に記す。既計上 attempt に後から未呼び出しの根拠が得られる場合は、禁止せず未決の再分類関係に渡す。通常分類と境界の非干渉、未決関係への前提を分け、全履歴の `Safety` はこれらの前提の下でのみ述べる。再分類を安全な回復と証明したものではなく、その関係が未呼び出し除外を支えることも未証明。[`RetryBudgetExamples.lean`](RetryBudgetExamples.lean) の例はモデル内の有限履歴・負例であり、実装との対応、通知受領、選択後の必須実行、保存方式や crash をまたぐ保持を示さない。既存 Flow・#855・下部との接続も未検証。
