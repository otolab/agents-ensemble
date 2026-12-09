# conductor core の草案と Flow 性質の対応（#897）

> 三層の方式を決める前に書いた草案（`ConductorCore.lean`、`ConductorGateTrace.lean`、`ConductorRestore.lean`）の記録。位置づけは [Lean 資産の棚卸し](../../INVENTORY.md)、一覧は [formal/lean/README.md](../../README.md)。

## #1127 の移行状況

草案 reducer の正規 step への統合は**未完了**。下部の初回 inbox selection → preflight → lease → invocation → result は正規 state が受理するが、草案 `State` / `step` は依然として別の実行受理と state 更新を行う。正規 state は草案の logical batch 履歴を持たず、一本化とは呼べない。境界と有限検査は [BRIDGE.md](../../BRIDGE.md) を参照する。以下の旧証明は草案 reducer に対するものであり、現行下部に対する保証としては読まない。inq-2 の無相関 availability は旧入口にも適用済み。inq-9 により未分類の旧 result 入口を退役し、開始前 matching normal result は正規入口だけで受理する。旧 lease と正規 lease は接続していない。旧名・範囲と理由の追跡は [Issue #1127](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7535691040) を参照する。

| 旧名 | 移行先・状態 |
|---|---|
| `State.available` | 旧保存欄を削除。旧名は `State.canonical.agentAvailable` の読み取り accessor。明示 reconnect は旧条件、自動 callback は inq-2 の無相関入力で正規 `updateAgentAvailability` を呼ぶ。旧 state / step の他の欄と受理分岐は未移行。 |
| `State.dispatchHold` | 旧保存欄・直接 writer を削除。旧名は正規 `canonical.hold.enabled` の読み取り accessor。旧 hold 入口と正規入口は純粋 `setHold` を使うが、正規 action を旧 effect に変換せず、step を二重実行しない。旧 `held` は未移行（下記）。 |
| `State.attention` / `State.attentionAttemptId` | 両旧保存欄・writer を削除。正規 `canonical.attentionAttempt` が唯一の所在で、旧名は `isSome` と Option の読み取り accessor。旧 result 入口は inq-9 で退役済み（下記）。 |
| `State.pendingDiscard` | 旧保存欄・reader・writer を削除。正規 `canonical.inbox.discard` を使用（下記）。 |
| `State.stopGates` | 旧保存欄・gate event writer を削除。正規 `canonical.inbox.gates` が唯一の所在で、旧名は順序・重複を保持する selector 用 reader（下記）。 |
| `State.active` / `Active.send ... started` | 旧 Bool 保存・writer を削除。`activeMetadata` の attempt / selection と `canonical.unrepresentedStarted` から旧 view を構成。正規 `started` や inbox invoked への実行受理統合ではない（下記）。 |
| `State.autoSendBudgetUnits` / `recordAutomaticBudgetUnit` | 旧独立欄と旧 writer を除去し、正規 `canonical.inbox.budget` の有限 ledger を読む。旧 start と restore 試作は ledger を更新しない。正規 `Batch.units` の独立保存も除去（下記）。 |
| `DispatchCause` | `Ensemble.Vocabulary.DispatchCause`。旧名は alias、意味は同一。 |
| `Selection` / `BatchMember` / `BatchAttempt` / `BatchRecord` | ID を型引数化。既存の `Nat` は既定値のまま。`Selection.batch` は型一般化により明示指定が必要。草案の完全台帳と正規 step の統合は未着手。 |
| `batchSourceEligible` | `Ensemble.Shared.BatchLedger.sourceEligible`。旧名は alias、意味は同一。 |
| `batchSourceEligible_operatorResend_sourceAllowed` | `Ensemble.Shared.BatchLedger.batchSourceEligible_operatorResend_sourceAllowed` に証明を移動。旧名は同じ主張の wrapper。 |
| `batchSourceEligible_restartRecovery_unknown` | Flow の述語に依存し、草案に残存。中間へ移す。 |

### inq-2 / inq-3 で承認された差と定理の行先

旧定理のうち無相関 availability または退役した result 入口に依存するものは除去・限定した。存続する旧定理は残存する草案イベントに対するものである。下表の新主張は移行先の設計・未証明範囲であり、旧証明を新 step の証明と扱わない。

| 旧名 | 元の主張・失う範囲 | 移行先・現状 |
|---|---|---|
| `coreBatchAttemptInvariant_afterSchedule` / `activeSendLeaseAttemptFresh` | eligible な一段 schedule が単調 allocator の次番号を lease し、未使用を導く。現行 inbox は preflight 待ちを挟み、attempt は caller 入力。 | **inq-3 承認済み**: 一段開始を失う。**未裁定の不足**: caller 採番の鮮度は未証明。正規 accepted start 後の一般定理は未移行。 |
| `scheduledBatchSendStartedCorresponds` | 草案の未開始 lease と freshness 等の仮定から、開始と Flow batch ledger・各 item が対応する。 | 正規 step と Flow state の kind・freshness・item / ledger 対応は未証明。旧定理は草案に残存し、中間への移行は未着手。 |
| `batchSendResultCorresponds` | 草案の matching started lease と Flow ledger の仮定から、結果の上部遷移と ledger が対応する。 | 旧定理を除去。明示された record・member・attempt 条件の下で、`batchResultLedgerUpdateCorresponds` が既存 ledger helper と Flow 結果の局所対応を示す。正規 result event と Flow ledger の一致は未証明。 |
| `reachableScheduledBatchSendStartedCorresponds` | eligible な schedule 一段で lease を作り、任意の未開始 prefix 後に Flow start と対応。 | **inq-3 承認済み**: 外部 preflight 成功と accepted start を別に扱う。**inq-2 承認済み**: 開始前 result を含む prefix は保てない。一般対応定理は未移行。 |
| `coreAttemptView_preservedBeforeSendStarted` / `unstartedLeasePrefixPreservesSelectedItemAndAttemptView` | 未開始の matching result を含む任意 prefix で lease と選択 item / attempt view を保持。 | **inq-2 承認済みの喪失**: matching result による lease 解放を含む範囲。一般定理は未移行。 |
| `conditionalCoreEventualDispatch` | selection 弱公平性と lease 後の start 応答から有限 dispatch を得る。 | **inq-3 承認済みの限定**: preflight の成功・応答、および accepted start に至る環境条件を別途要求する。新しい進行性定理は未移行。 |
| `sendResultBeforeMatchingStartIsStutter` | 未開始の matching result は state / effect を変えない。 | **inq-2 承認済みの喪失**: 通常 send の matching result は開始前でも受理して lease を解放する。旧定理と旧入口は除去。 |
| `activeSendLeasePreservedOrReleased` | send lease を解放するのは started lease の matching result のみ。 | **inq-2 承認済みの喪失**: 未開始の matching result でも解放される。旧定理を除去し、残存旧イベントに限定した `activeSendLeasePreserved` を示す。これは正規 lease の解放性ではない。 |
| `staleAutomaticReconnectAvailabilityIsStutter` | started lease との相関がない callback は state / effect を変えない。 | **inq-2 承認済みの喪失を適用済み**。旧定理は除去し、`automaticReconnectAvailabilityUpdatesUncorrelated`・`automaticReconnectCallbackPreservesOtherCoreState` で値の更新と他欄の保持を示す。旧 event の attempt は互換入力で相関に使わない。 |
| `reachableRecoveryBatchSendStartedCorresponds` / `reachableOperatorResendBatchSendStartedCorresponds` | 既存 source と全 member・ledger の条件が未開始 prefix を通じて保たれ、Flow start に対応する。 | **inq-2 による波及**: matching result を含む旧任意 prefix は保てない。加えて source / kind の出所は下記の未解決事項。旧定理は草案に残存し、正規 step へ未移行。 |

availability は正規 `ConductorState.agentAvailable` が唯一の保存先。旧初期状態・fixture・restore を含め独立コピーはなく、正規結果処理と旧入口は同じ純粋 `updateAgentAvailability` を使う。`ConductorAvailabilityChecks.lean` は明示 reconnect の相関条件と自動 callback の無相関更新、他の全旧 event・record helper・restore 候補による保持を検査する。旧 `active` 等は残っており、内側の正規 lease / phase / gate はそれらと整合しているとは仮定しない。無相関 callback は旧入口でも反映済み。開始前 matching normal result は正規入口で受理するが、旧 schedule から正規 lease を作らない。残る旧証明は正規 step の受理一本化を示さない。

### inq-7: hold flag の所有移管と解除時の意味変更

所有移管と意味変更は別である。flag は `canonical.hold.enabled` に集約し、旧 `dispatchHold` 欄・直接 writer を削除した。**inq-7 承認済みの意味変更**として旧 `setDispatchHold false` でも旧 `held` を保持する。正規 `setHold` と同じ更新だが、旧入口では旧 effect のまま。`ConductorAvailabilityChecks.lean` は setter の state 等式、他の旧 event・restore による正規 hold の保持、availability への非干渉を証明する。旧 `otherEventsPreserveCanonical` は inq-7 で hold 入力を除外し、inq-8 により `otherEventsPreserveCanonicalExceptAttention` に変更した。その後 discard / gate 保存欄の移管により `otherEventsPreserveCanonicalExceptAttentionGatesAndDiscard`、started marker で `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に限定し、inq11 の budget 移管で一旦 budget も除外した。inq12 で旧 budget writer を退役し、budget を保持する `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に戻した。旧 confirmation は正規 attention を更新し、旧 schedule / matching start は marker を更新する。旧 gate 入口の退役後、この定理は正規 inbox event を含まない残存旧 event のみを扱う。正規全体の不変は主張しない。全非 availability 入力の availability 保持は `otherEventsPreserveAvailability` に残す。

| 旧名 | 旧範囲・変更／維持 |
|---|---|
| `step` の `setDispatchHold false` / `State.held` | 解除時 `held := []` を失う（inq-7）。代わりに両方の enabled 値で held を保持する。旧 `held` 自体と dispatch / discard の writer は未移行。arrival writer は後の inq13 で除去。 |
| `itemEligible` / `selectionEligible` / `selectionItemEligible` | 旧 selector の定義は不変。ただし人工的に held と pending を指定した worker 7 は解除後も held が残るため選択できない。inq13 前の arrival による到達は退役した。再 hold 後も選択できない。解除が selection eligibility を回復する一般保証はない。 |
| `singletonSelectionProjectsEligible` / `selectionMemberProjectsEligible` | 主張と証明は保持。ただし `selectionEligible` が前提なので、解除後に held が残る上記対象には適用できない。 |
| `CoreScheduledSelectionEnabled` / `conditionalCoreEventualDispatch` | 定義・定理は保持する条件付き進行性であり、保持された held 項目でその eligibility 前提が自動的に満たされる保証はない。 |
| `CoreReleaseIndependent` / `releaseIndependent` | 旧主張をそのまま保持。hold 解除時の held は不変を要求せず、消去も要求しない。他の対象外 field の独立性の結論は継続する。 |
| `CoreNoEventLoss` / `noEventLoss` | item の pending が dispatch / 明示 discard まで残る旧定理を保持。held が選択可能になる保証や、正規 inbox の外部 commit 成功ではない。 |

正規 `HoldState.held` は caller の `HoldItem`（kind / trigger / operator eligibility と順序）であり、旧 `held` は任意の ID 列と旧 `items` を別々に読む。任意旧 state に不足属性を捏造せず、残存旧 dispatch / discard を正規 hold event と二重実行せず、旧 ID 列と正規 held payload は未移行の別表現として扱い、同期しない。有限例では正規の実入力による held worker は解除後 `holdSelect` で選択され、再 hold 後は held 選択が抑止される一方、旧 selector は解除後もその held ID を除外する。これは同値や一般 refinement を示さない。別の `DispatchRecoveryExamples.lean` は提案 ADR 0098 / 0099 用の独立した上部有限例であり、この旧 `step` の writer ではない。

### inq13: 旧 arrival 退役と残る items / held

[inq13 承認](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7541925996) により旧 `Event.arrival` と同一分岐の items pending / kind、held 先頭追加、`.flow (.accepted ...)` 観測を削除した。stutter 入口や旧値から payload / exempt / commit 成功を補う adapter は置かない。新しい item の実行受入は caller の明示 `inboxAccept` と matching `inboxAcceptResult id true` という正規二段境界であり、persist 要求だけは成功ではない。

| 旧名・前提 | 消えた結論・現状 |
|---|---|
| `Event.arrival` / `step` の arrival 分岐 | 停止しておらず ID が未登録なら一段で旧 kind / pending、非免除 held の先頭追加と accepted 観測を作る入口と writer を退役。旧 accepted を durable commit の成功と読み替えない。正規 accept は明示 payload / exempt を要求し、明示結果の前には `inboxAccepted` / item を作らない。 |
| `acceptedObservationLeavesPending` / `CoreAcceptedEventRetained` / `acceptedEventRetained` | 旧一段で accepted が観測されると同じ kind の旧 pending が直後に存在し、旧 dispatch / discard まで保たれるという主張とその述語を削除。正規 commit は kind を持たず、旧 pending の一般復元も不可能なので無条件の代替はない。 |
| `CoreNoEventLoss` / `noEventLoss` / `pendingPreservedAlongRun` | 入力に既存の旧 pending を仮定し、残存旧 event 中に対象の dispatch / discard 観測がなければ同じ旧 kind を保つ条件付き定理は残る。新規の正規 acceptance や任意旧 arrival を含む run の保証ではない。 |
| `State.items` / `markDispatched` / 旧 `discard` | 保存欄、旧 status 更新、reader は未退役。旧 schedule / start、discard、restore と Flow 局所定理が必要とする kind、pending / dispatched / discarded、ordered member 等は正規 item / payload / batch / tombstone から一般に復元できない。正規 metadata への取り込みか別判断が必要で、同期コピーや不足情報の捏造をしない。 |
| `State.held` / `itemEligible` | arrival による先頭追加だけ退役。旧 held 自体と start / discard の除去、正規 `HoldItem` の末尾 buffer や解除後選択との違いは残る。順序・selection は inq15 未裁定であり、今回採用していない。 |
| `recoveryPossibleProbeStoppedStateReachable` / `recoveryPossibleProbeAfterSelectionReachable`、`selectedUnknownBeforeStartBridgeNonempty` / `selectedShutdownRestoreAndRecoveryTrace` | 空の `initialState` から旧 arrival で pending に至る到達保証は退役。明示的に旧 item を入れた人工 `recoveryPossibleProbeSeed` からの旧 schedule / shutdown / 仮想 restore に範囲を限定し、それぞれ `...ReachableFromSeed` / `...NonemptyFromSeed` / `...TraceFromSeed` と改名。accept / commit からの到達を示さない。同じ名前の `recoveryPossibleProbeStoppedStateFacts` 等の固定 state も seed に対する事実であり、初期到達の保証ではない。 |
| `mixedTraceAfterInput` / `mixedTraceAfterWorker` / `mixedTraceAfterInitialSchedule` / `mixedTraceAfterInitialStart` と selection fixture | 旧 arrival で作る未使用の mixed trace 定義を除去。旧 kind / status 一般観測、初期 state からの旧 mixed trace や Flow / runtime 対応は未代替。既存の別の明示 metadata に基づく recovery 局所定理は維持。 |

`ContractChecks.lean` の `payloadAccept` / `payloadCommit` は具体的な ID 11、payload 23、exempt false、外部からの true 結果による部分観測。要求時に persist action が生じ、item / accepted は空、matching true で item / payload / accepted が生じる。false・別 ID・重複結果では accepted が出ない。これは実際の永続成功や旧 kind への対応ではない。

正規 `inboxAcceptUnclassified` は別途残る **persist 要求のみ** の既存 API で、分類済み `inboxAcceptResult` はその reservation を commit せず item / `inboxAccepted` を生じない。同 ID の classified accept 要求も既知 ID として抑止される。未分類予約と正常完了の接続・後続処理は未確立で、この変更で分類や結果を補っていない。純粋な `knownInboxItemId` の重複判定や restore 情報候補は実行成功ではない。正規 hold は別の caller 実入力による有限例であり、人工の旧 `heldSeed` と対応させない。

公理監査（`7777039e` → 現行）は `sorryAx` なし、共通 197 件中 196 件不変、`recoveryPossibleProbeStoppedStateFacts` は `[propext]` から `[propext, Quot.sound]` に増加。旧名 6 件を監査から除き、人工 seed へ限定した改名 4 件を追加。公理集合比較は statement の同一性ではない。退役前の保証は `git archive 7777039e formal/lean | tar -x -C <temp>` で隔離し、`formal/lean` で `lake build --wfail` と `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean` を実行して再現できる。

### restore の純粋候補と退役準備（inq14 確認中）

`ConductorRestoreCandidates.lean` に旧 snapshot の分類・identity / key・一時計上候補・旧 recovery selection 候補とその純粋な既存定理を分離した。helper は旧 `State` を受け取らず、caller が与えた ID / members / attempt / count / key だけを使う。旧 snapshot からの reader はそれらの helper を呼ぶ。inq12 により旧 key 補正候補を live ledger に適用せず、正規 restore は実入力 count を用いる。構築は実行受理・外部成功・復元成功ではない。

notice は旧 `DurableSnapshot` の値ではなく生成しない。正規の明示 notice から action 候補を作る `InboxPayload.lean` の既存 `ConductorTransitionContract.recoveryStartCandidate` は `stepConductor` の受理された recovery start で使われ、候補構築自体は受理を意味しない。正規 `inboxRestore` は実入力 batch / notice / count を受けるが、旧 snapshot からその情報の変換は未確立。

開始未観測の `restoreSelectedUnknownBeforeStart` は仮想 start / result を作らない一方、旧 active / stopped を更新する未承認 state 候補であり、純粋 helper ではない。inq12 で live budget / key の補正を除去した。その item / history 保持、identity、`selectedUnknownBeforeStartCannotFlowRestartRecovery` はこの候補または入力条件に限る。`restoreSelectedUnknown` は仮想 start / result を作る別試作で、inq12 で旧補正 count の閾値による gate 更新を除去した。operator resend の仮想 gate は inq14 未承認のため残し、正規の実行受理には使わない。`RestoreRel` と recovery trace は実開始や正規復元の保証ではない。inq14 未承認の両入口は残る。

inq14 承認後の最小切断候補は、仮想 writer `restoreSelectedUnknown` と private gate helper、`RestoredGeneration` / `RestoreRel`、同 relation の局所定理・witness / recovery trace、および availability / attention / 公理監査のその依存部分。before-start 候補の state 更新とその局所定理は別に扱い、純粋 identity / count 定理を失わないよう整理する。旧 `sendResults` は仮想 restore に唯一の更新があるが、before-start の保持定理にも現れる。旧 `recordBatchResult` は仮想 restore 以外に旧 core の helper 定理（`batchResultLedgerUpdateCorresponds` 等）から参照され、削除時に局所対応を個別に保持・歴史化・限定する必要がある。`recordBatchStart` / `markDispatched` は残存旧 `sendStarted` も使うため restore と一緒に削除できない。旧 `items` / `held` の arrival writer は inq13 で除去済み、残存 discard / start writer と保存欄は別グループ。

歴史的保証の再現基点は、削除前の `2dad51f3` を隔離して `git archive 2dad51f3 formal/lean | tar -x -C <temp>`、その `formal/lean` で `lake build --wfail` と `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean` を実行する。これは旧全 `State` / `step` を現行の歴史モジュールとして残す計画ではない。selection の ordered membership / source、caller 採番の freshness、logical history の開始・結果・重複防止・Flow 接続は正規実行側にまだ別途必要で、実際の入力・所有者を決めるまで旧保証の代替や欠落情報の補完を主張しない。

### inq-8: attention 一欄化と旧保証の限定

`State.attention` / `attentionAttemptId` の旧保存欄を除去し、`canonical.attentionAttempt` のみを所有する。初期化、旧 confirmation、restore 試作はこの Option を更新し、record helper は正規欄を保持する。inq-8 移管時は旧 matching started result も更新したが、その後 [inq-9](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7538826109) で旧 result 入口ごと除去した。正規 result step を旧 step から重ねて実行しない。

| 旧名 | 消える範囲・根拠／限定後の主張 |
|---|---|
| `State.attention` / `State.attentionAttemptId` / `projectState` | 任意旧 state の `(true, none)` と `(false, some id)` は表現できなくなる。旧 initial と全 event からの有限到達では整合することを下記の旧 revision 証明で確認したが、任意旧 state や runtime 到達性は証明していない。新 state は `attention = attentionAttemptId.isSome` を型から導出する。 |
| `recoveryConfirmationWithoutAttentionIsNoop` | 旧 ID が none・Bool が true という不整合 state の範囲を失う。新 state では none のとき Bool も false、confirmation の no-op は保持。 |
| `omittedRecoveryConfirmationClearsAttention` / `matchingRecoveryConfirmationClearsAttention` | 旧 ID が some・Bool が false という不整合 state の範囲を失う。新 state で対象を `none` にする結論を `State.withAttentionAttempt` で記述し、他の欄と旧 guard を保持。 |
| `staleRecoveryConfirmationIsNoop` / `recoveryConfirmationDuringActiveLeaseIsNoop` | 不整合 state を除いた新 state に対して、旧 no-op の主張を保持。 |
| `selectionEligible` / `singletonSelectionProjectsEligible` / `selectionMemberProjectsEligible` | attention Bool の独立した旧不整合入力が消える。新 state に対する selector と条件付き射影の主張は保持し、その時点では gate / hold / arrival への新たな条件は追加しなかった。arrival は後に inq13 で退役。 |
| `CoreReleaseIndependent` / `releaseIndependent` | 不整合旧 state の観測範囲は消える。新 state について旧結論を保持し、全正規 lifecycle や Flow refinement を主張しない。 |
| `recoveryConfirmPreservesCanonical` / `otherEventsPreserveCanonical` | attention が正規欄に移ったため正規 state 全体の不変は失う。`recoveryConfirmPreservesCanonicalExceptAttention` は正規 attention を除く欄、後続の `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` は attention / gate / discard / marker を除く欄を保持し、availability・hold の個別保持は継続。 |

旧二欄の証明本体は [`historical/AttentionInvariant1127.lean`](../../historical/AttentionInvariant1127.lean) に保存した。このファイルは旧二欄の不整合例も含むため、現行 state でなく移管前 `c6ecfa0cbbb4b68d5553fe4484d2be61df416c9b` に対して実行する。`initialConsistent` / `stepConsistent` は旧 initial / 全 event、`runConsistent` / `reachableConsistent` は有限実行を証明する。before-start restore と再 restore は **入力 snapshot / bridge の整合性を前提**に保存し、`restoreCandidateConsistent` は別の restore 試作が両欄を設定する事実。任意の永続 snapshot の整合性や runtime における保存・復元の正しさは導かない。現行 `ConductorAttentionChecks.lean` の定理は一欄化後の型上の事実であり、歴史的な独立二欄の保存証明の代替ではない。

再現（作業 tree を変更しない）:

```sh
repo=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d)
git archive c6ecfa0cbbb4b68d5553fe4484d2be61df416c9b formal/lean | tar -x -C "$tmp"
(cd "$tmp/formal/lean" && lake build --wfail && \
  lake env lean "$repo/formal/lean/historical/AttentionInvariant1127.lean")
```

### inq-9: 旧未分類 result の退役と保証対応

旧 `Event.sendResult`、`step` の全分岐（lease 解放、attention、stop gate、`sendResults`、`recordBatchResult` 呼出しと通知・ack action）と未使用 `Action.persistDeliveryAck` を削除した。stutter 入口は残さず、正規 normal / inbox result は正規 `stepConductor` だけに入力する。旧 `schedule` / `active` と正規 lease は別であり、旧 active から lease、未観測 start、preflight、kind、source や採番を作らない。

| 旧保証・fixture | 分類と現状 |
|---|---|
| `matchingStartedResultAttention`、開始前・stale result guard | **局所**: `normalMatchingUnknownAttention` は matching 正規 lease と明示的な確認要否の下で attention 設定・解放を証明。`ContractChecks` の normal request → start → result / confirmation と early・stale 固定例は別の正規経路。旧未分類との同値ではない。 |
| `batchSendResultCorresponds` | **明示情報付き部分対応**: `batchResultLedgerUpdateCorresponds` は既存 record・member の kind / 状態・直近 started attempt・履歴一意性を前提に ledger helper の結果と Flow 一段を対応させる。正規 result と旧 ledger の接続、記録の実行、Flow 全体は未証明。 |
| `activeSendLeasePreservedOrReleased`、`activeSendLeasePreservedWhenNoResult`、`sendResultBeforeMatchingStartIsStutter`、`staleSendResultAfterRestoreIsStutter` | **移せない旧無条件保証**: 旧 result の解放・stutter は削除。`activeSendLeasePreserved` と `activeSendLeasePreservedAlongRun` は縮小された旧 event 列の保持のみを示す。正規 matching normal result は開始前でも受理する。 |
| `coreBatchAttemptInvariant` / `coreBatchHistoryInvariant`、prefix / reachable、`CoreNoEventLoss`、`conditionalCoreEventualDispatch` | **旧領域に限定して維持**: result / arrival がない残存旧 event 列に対して成立。旧 `CoreAcceptedEventRetained` は inq13 で退役。旧 result を含む任意 trace、正規 allocator freshness・result 後の進行や、Flow refinement の証明にはならない。`NoSendResultFor` は不要になり除去、`CoreRecoveryEvent` も result を含まない。 |
| `mixedBatchRecoveryTrace`、`thresholdUnknownTraceA2B0`、`thresholdConfirmationKeepsSharedGate`、`belowThresholdUnknownIsOnlyLifecycleAttention`、`afterRecoveryUnknownCarriesAttentionAttempt` | **除去・未代替**: 旧 unknown が作る mixed recovery / 閾値・attention 到達 trace。正規 vertical initial unknown、別途 restore を入力する recovery / resend の固定例はこれらの到達性を代替しない。 |
| `staleRecoveryConfirmationKeepsCurrentAttention`、`matchingRecoveryConfirmationKeepsSharedGate`、`recoveryConfirmationIsCorrelatedInCoreRun`、`reachableStaleConfirmationIsNoop`、`reachableMatchingConfirmationKeepsRetryGate`、`retryExhaustedConfirmationTraceIsReachable` | **除去・未代替**: 旧結果後の confirmation・gate trace。確認単体の旧局所定理は残るが、正規と旧 gate の全体対応はない。 |
| `reachableAckCommitReleasesOnlyOwnedGates`、`operatorResendThenAckPending`、`ackCommitReleasesSharedGateForB`、`ackCommitThenSchedulesB`、`ackRetryThenCommittedRelease`、`ackCommitThenSchedulesBIsMainCoreRun`、`anotherGateBlocksResendUntilCommittedDiscard`、`reachableDiscardCommitReleasesOnlyOwnedGate` | **旧到達 trace と旧 gate 局所等式は除去**。正規 accept → select → preflight → start → invoked → completed → 明示 ack 失敗 → 成功の有限例は、旧 trace の再現・到達可能性を示さない。 |

残る旧 `sendResults` / `batchHistory` / `completed` 等や `recordBatchResult` は restore 試作にも writer があり、欄・helper 自体は退役していない。budget は下記のとおり正規 ledger に集約済み。旧 `active`・items・held・gate・allocator と旧 schedule/start も残る。gate 受理は inq10 で正規入口に限定した。arrival は inq13 で退役し、shutdown 規則は未裁定。正規 inbox は完全な logical attempt 履歴、kind、source attempt を持たず、正規 state と旧欄の整合も仮定しない。有限検査は runtime 到達性、一般 TS / Lean 同値、Flow refinement ではない。

### inq10: gate / ack / discard の旧入口退役

inq10 の承認により旧 `InboxGateEvent`・`Event.inboxGate`・`stepInboxGate` と旧 `step` の分岐を削除した。旧 size / ack / discard の action と discard observation、旧 gate の add / remove helper、pending discard reader / setter も退役。stutter API や旧 metadata からの合成 adapter は残さず、正規 gate 入力は `stepConductor` の `inboxEvent` に直接与える。旧 `step` から正規 step を呼んで重ね合わせることはしない。

| 旧名・保証 | 行先・失う範囲 |
|---|---|
| `sizePreflightBlocked` | 無条件 gate 追加・通知は退役。正規 `sizeResult` は存在する batch の checking phase に外部 preflight 結果を与える。ready の batch や不在 batch は受理しない。 |
| `deliveryAckResult`、`committedAckRemovesOwnedGates`、`failedAckKeepsGates` | 旧 gate の存在だけを仮定した任意 state の等式は退役。正規 ack は実在する acknowledging batch を要求し、gate の有無は guard にしない。成功時は batch / items も更新する。旧 gate-only 更新を保持したとは主張しない。 |
| `discardRequested` / `discardResult`、`committedDiscardRemovesOwnedGate` | caller が独立に指定した IDs を受け取る旧入口とその任意 state の等式は退役。正規 discard 要求は実在 batch の phase / gate / pending を検査し、membership から IDs を得る。結果は実在 batch と matching pending を要求するが gate / phase を再検査しない。commit 成功は batch / items と tombstone も更新する。 |
| `inboxGateStepUsesMainReducer` | 旧 `Event.inboxGate` が旧 gate reducer を呼ぶ入口の等式は退役。正規 `inboxEvent` が唯一の gate 実行入口であり、旧 step との等式は主張しない。 |
| `stepInboxGatePreservesCoreAttemptView` / `stepInboxGatePreservesItems` / `inboxGateStepPreservesCorePayload` / `inboxGatePreservesCanonicalExceptGatesAndDiscard` | 旧 gate step に対する全域非変更性は退役。旧 queue items・logical history は正規 inbox と未接続で、正規 step についての非変更性や同期を主張しない。 |
| `State.pendingDiscard` / `withPendingDiscard` とその往復定理 | 旧 reader / setter を除去。正規 `inbox.discard` のみを使う。理由の純粋な語彙往復 `StopGateKind.ofReason_toReason` / `toReason_ofReason` は維持する。 |
| `State.withStopGates` とその往復定理 | 共通の旧 setter を除去。`StopGate.list_roundtrip` / `canonicalList_roundtrip` は任意列の順序・重複を含む可逆変換を維持。`State.stopGates` は未移行の旧 selector 用読取りとして残る。 |
| `otherEventsPreserveCanonicalExceptAttentionGatesAndDiscard` と旧 `CoreRun` 定理 | gate event を含まない残存旧 `Event` のみの定理。started 移管で前者は `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に限定。正規 `inboxEvent` が batch / item / gate を変える場合の非更新性ではない。 |
| `reachableAckCommitReleasesOnlyOwnedGates`、`ackCommitThenSchedulesBIsMainCoreRun`、`anotherGateBlocksResendUntilCommittedDiscard`、`reachableDiscardCommitReleasesOnlyOwnedGate` 等 | inq-9 で除去した旧 result → gate → schedule の到達 trace は引き続き未代替。今回の固定正規例は旧 schedule への接続や一般 refinement の証明ではない。 |

`ConductorGateTrace.lean` と `ContractChecks.lean` の固定例は、明示的な accept 結果 → select → 外部 preflight 結果から size gate、正規 membership を使う discard と結果、別経路の start → invoked → completed → 外部 ack 失敗 / 成功を検査する。欠けた batch・不適切 phase・不一致 discard 結果の拒否も検査する。これらは入力した外部結果を Lean が消費する有限例で、外部 I/O の実成功、runtime 到達性や一般 TS / Lean 同値ではない。

移行前の独立 gate / discard 欄と正規欄の異なる組、また移管後の正規 batch 不在でも旧 event だけで gate を作る実行は表せない。これは inq10 による旧保証の喪失であり、任意の既存 `ConductorState` が整合していることの証明ではない。旧 `selectionEligible` は正規 gate の reader を使うが、旧 schedule / items / active は正規 batch / lease / membership と接続されていない。未承認の `restoreSelectedUnknown` は仮想の開始・結果と operator resend の仮想 gate を含む独立試作で、inq12 により旧 budget 計上と旧補正 count の閾値による gate 更新を除去した。正規 event の実行入口・実開始の証拠として扱わない。正規 `inboxRestore` と候補との対応、shutdown は未裁定のまま。arrival / commit は inq13 で裁定済み。

### inq11 / inq12: finite ledger と計上・受理境界

[inq11](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7539879181) で `canonical.inbox.budget` を batch 独立の唯一の live count owner とし、[inq12](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7541859607) で正規の計上・受理を最終基準に採用した。ledger は有限 list で、`budgetLookup` は最初の一致、未登録は 0、`budgetSet` は対象 ID の重複を除いて設定する。旧 total function や正規 `Batch.units` の別保存はない。batch 不在 ID の値は明示 select / restore 等の対象にならない限り保持される。

| 旧名・保証 | inq12 の変更と残る範囲 |
|---|---|
| `recordAutomaticBudgetUnit`、`recordAutomaticBudgetUnit_incrementsSelectedBatch` / `preservesOtherBatch` / `recordAutomaticBudgetUnitPreservesNextAttempt` | 旧 matching start の writer と定理を削除。旧 start は実際には計上しない。旧 marker・logical record・ordered dispatch / tag は残り、正規 invoked も二重実行しない。 |
| `automaticSelectionRejectedAtBudgetThreshold` | 旧 `selectionEligible` の独立 `< 3` 判定と定理を削除。残存旧 schedule は旧 item・hold・gate・source 等を扱う互換試作で、count 3 でも受けうる。正規 phase / gate / batch に基づく実行受理と同一視しない。旧 Flow 局所定理・invariant は縮小された旧 event のみ。 |
| `restoreSelectedUnknownUsesBatchBudget`、`restoreRelUsesOncePerAttemptBudget`、`restoreSelectedUnknownDoesNotDoubleChargeMarkedAttempt`、`restoreSelectedUnknownChargesOnlyItsBatch` | key 補正 count の live set・key 更新と旧保証を削除。before-start / 仮想 restore はどちらも snapshot core の ledger と入力 keys をそのまま保つ。入力 snapshot count と core count が異なれば前者は live に適用されない。実入力の正規 restore に置換したとは主張しない。 |
| `restoreSelectedUnknownBeforeStartPreservesBudgetKeysConsistent` / `restoreSelectedUnknownBeforeStartMarksBudgetKey` | 入力 count / key の整合が live count に伝わる保証、当該 key の新規記録を削除。`chargeUnknownAttemptOnce` とその idempotent・key・整合定理は純粋な旧候補として保持し、正規 ledger 適用を意味しない。 |
| `restoreSelectedUnknownBeforeStartAgainPreservesBudget` | `restoreSelectedUnknownBeforeStartAgainPreservesLedgerView` は bridge が既に持つ core count / keys の保持と identity のみを述べる。元の snapshot count に対する保守的計上や実復元の保証ではない。 |
| `restoreSelectedUnknownOperatorResendKeepsRetryGate` | inq14 未承認のため、仮想 restore の operator resend に限る gate とこの保証は維持。旧補正 count の閾値を根拠とする gate の追加は削除。仮想 gate は正規 phase / gate の実行受理ではない。 |
| `RestoreRel` / `restoreRelRecoverySelectionEligible` / `restoreRelConditionalRecoveryPathExists` / `selectedShutdownRestoreAndRecoveryTraceFromSeed` | relation の旧補正保証を ledger / keys 保持に置換し、旧 recovery selector と path から閾値前提を除去。復元 witness の count と keys は入力のまま。仮想 start / result・ordered member の性質と旧 path は残るが、正規受理や到達性ではない。 |
| `restoreSelectedUnknownPreservesOtherBatchBudget`、`recordAutomaticBudgetUnitPreservesCanonicalExceptBudget`、`otherEventsPreserveCanonicalExceptAttentionGatesDiscardMarkerAndBudget` | 旧 budget writer の削除により、`legacyStepPreservesBudget` は全残存旧 event、`legacyRestoreCandidatesPreserveBudget` は両旧 restore 試作の ledger 全体保持を示す。旧 canonical 保持は `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に強化。いずれも正規 event の非変更性ではない。 |
| 正規 select / start / invoked / unknown / restore | 新規 select は同 ID の既存 count を 0 に初期化し、旧 reader にも見える。start は +0、matching 未 invoked の initial / recovery invoked は +1、explicit は +0。未 invoked unknown は非 explicit +1、invoked 後または explicit は +0。restore は caller 実入力 count を対象 ID に set し、対象外 ledger を保持。重複 batch ID は全 state / effects no-op（`restoreDuplicateIdsNoop` / `inboxRestoreDuplicateIdsNoop`）。 |
| 有限表現 | `budgetLookup_of_finite_support` は有限 support の旧関数の読値表現、`budgetLookup_unregistered` は全新 state の有限 support、`finiteUpdateCorrespondence` は一致する初期読値と同じ有限 set 列の読値対応を示す。無限非零の旧任意 function、旧・正規で異なる同 ID 値の独立保持、実行全体の refinement は含まれない。 |

固定例は旧 count 3 の schedule が旧意味では可能・matching start は 3 のまま、別の合成 ledger 1 は正規 select で 0、実入力 restore count 2 は recovery invoked で 3 となり重複 invoked は増加しないことを検査する。異なる snapshot count 8 / live count 2 の例は純粋補正候補 9 と、両旧 restore の live 2 / keys 不変、旧閾値 gate 非追加を分ける。operator resend の仮想 gate は別例で維持を検査する。正規側は別の実入力を明示し、旧 metadata から正規 attempt・source・開始や成功を生成しない。固定入力の局所観測であって runtime 到達性や一般同値ではない。

公理監査は `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean`、`sorryAx` なし。直前 `26940466` → 現行は共通 199 件中 195 件不変、4 件で `propext` が消えた（`beforeStartAgainPreservesAttention`、`beforeStartRestorePreservesAttention`、`restoreSelectedUnknownBeforeStartPreservesIdentity`、`selectedUnknownBeforeStartCannotFlowRestartRecovery`）。旧名 14 件が監査から外れ、新名 4 件を追加（うち保持性の旧名変更 2 件）。これは証明の公理集合の比較であり、statement の同一性を意味しない。過去の `d0bc7904` → `d4b6f72b` は共通 204 件中 202 件不変、reviewer の `2a72b1ad` → `d4b6f72b` 全区間は共通 195 件中 6 件差で、比較基点が異なる。旧保証の再現は上記の隔離した `2dad51f3` を使う。

### started marker の構造移管（実行受理は未統合）

旧 `State.active` の保存欄を `activeMetadata` に置換し、send の attempt / selection または reconnect attempt だけを残す。旧 `Active` は読み取り view であって保存欄ではない。send view の started Bool は `canonical.unrepresentedStarted == some attempt` で導出する。旧 reconnect は元から started Bool を持たない。正規 `ConductorState.started` は実在する inbox lease と invoked attempt を優先するため、旧 view はそれを直接読まない。

| 旧名・保証 | 移管・残る範囲 |
|---|---|
| `State.active` / 旧 `.send attempt selection started` | metadata と正規 marker から旧 view を構成。`State.active_fields` / `active_constructed` は局所的な reader の簡約を支える。selection の順序・batch・cause・source は未移行 metadata に保持し、正規 lease と同期しない。 |
| 旧 schedule / matching `sendStarted` | schedule は send metadata を保存し marker を `none` にする。matching 未開始 start は budget 以外の guard / logical record / ordered dispatch・tag を保ち、marker を `some attempt` にする。stale / 二重 start は変更しない。正規 inbox invoked を実行せず、lease・batch・phase・外部成功は生成しない。 |
| `matchingSendStartedCarriesSelectionTags`、関連 prefix / Flow 局所定理 | 前提と原草案側の結論を維持。ただし正規 inbox invoked との同値、一般 refinement、runtime 到達性は証明していない。旧 schedule の正規 lease は `none` のまま、正規 invoked は no-op になりうる。 |
| `otherEventsPreserveCanonicalExceptAttentionGatesAndDiscard` | 旧 schedule と matching start が正規 marker を更新するので、`otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に限定。availability / hold の個別保持は継続。移行容器で独立していた旧 Bool と marker の組は表せないが、これは原草案や runtime の反例ではない。 |
| `restoreSelectedUnknownBeforeStart` / `restoreSelectedUnknown` | 旧 active を消す操作は metadata を `none` にし、marker は保持。後者の仮想 `recordBatchStart` は実 start 観測や marker 設定ではない。共有 budget の保存移管後も restore の意味と正規 lease / phase の整合は未移行。 |

`ConductorAvailabilityChecks.lean` は人工 pending seed → 旧 schedule → matching start の marker・dispatch と stale / 重複 start、別に正規 accept → select → preflight → start → invoked した lease を検査する。後者の正規 state と前者の旧 metadata を組み合わせた移行容器では、正規 `started = some 99` が inbox invoked を優先しても、旧 marker が `none` なら旧 send 0 は未開始、旧 matching start 後の marker `some 0` なら開始済みとなり、正規 `started` は引き続き `some 99` で inbox 全体が変わらず、旧 start は budget を増やさない。この合成例は runtime trace ではなく、旧・正規の lease / phase 整合を示さない。

### 残る移行（#1127 は継続）

更新責務ごとに旧 writer・保存欄・reader・依存証明を一緒に退役し、別の未移行情報は必要な間だけ残す。同じ情報を二重保存・同期しない。以下は依存関係の一覧であり、三段階をそれぞれ一括で切り替える指示ではない。

| 順 | 対象宣言・ファイルと除去する重複 | 決まっていること・次に確認すること |
|---|---|---|
| 1 | `ToBe/ConductorCore.lean` の `activeMetadata` / held 等と、それらの旧 writer・reader を `formal/Send.lean` の正規 state / step へ統合する。availability / hold flag / attention / gate / pending discard の保存と旧 result / gate 入口は上記のとおり移行済み。 | inq-2 / inq-3 を適用し、select → **外部** preflight → start → invoked → result とする。各単位の不可分な writer を確認し、正規 state の gate・lease と旧 hold の射影、非 inbox / reconnect も含めて最終的に旧 state / reducer を削除する。 |
| 2 | 草案の `items` / `lastAttempt` / `completed` / `batchHistory` / `nextAttempt`、`selectionEligible`・`recordBatchStart`・`recordBatchResult` と allocator / ledger invariant を統合する。対象は `formal/InboxBudget.lean`・`formal/Send.lean`・`Ensemble/Shared/BatchLedger.lean`。 | 正規 state は完全台帳を持たない。後述の kind / source / 採番の根拠を評価し、正規 state を正本にして導出できる値・外部前提を分ける。旧定理の保証範囲が inq-2 / 3 を超えて失われる場合は黙って前提を追加せず判断を求める。 |
| 3 | Flow 射影と対応・prefix・reachable・progress 定理を `Ensemble/Bridges/` へ移し、`ConductorRestore.lean`・`ConductorGateTrace.lean` の参照と `ConductorCoreAxioms.lean` を更新する。 | 下部は Flow を import しない。未観測開始や #1128 を先取りしない。旧名・旧主張・限定理由・新定理の公理を照合し、trace / fixture / 文書・索引を再検査する。 |

**不足情報（上の承認済み保証喪失とは別）**:

1. `ItemKind` と通常 send の ordered membership / batch ID は現行境界で一律に与えられない。`InboxBudget.Item.exempt` は kind 全種ではなく、通常 `sendRequested` は opaque payload と attempt だけ。実行層からの対応根拠を確認し、与えられない情報は中間の明示的条件・未接続として扱う。
2. recovery の source attempt と先行履歴は `InboxBudget.Restored` にない。一方 `batchRecoverySelectionEligible` と reachable recovery / resend 定理は同一 source・全 member の旧状態を要求する。未観測の開始や source を捏造せず、既観測の情報と restore caller の証拠を分ける。
3. attempt ID は正規 step の caller 入力であり、旧 `nextAttempt` の単調採番・freshness は自動的には導けない。実行層 allocator の契約と ID 対応を確認し、仮定・証明・保証できない範囲を区別する。

[独立 review の R1](https://github.com/otolab/agents-ensemble/pull/1138#issuecomment-7537499082) と [採用判断](https://github.com/otolab/agents-ensemble/pull/1138#issuecomment-7537508808) に従い、旧 logical batch 履歴・対応定理の置換につながる見込みの薄い観測 episode と初回 Flow 射影は checkpoint から除去した。#1128 は #1127 の統合完了まで待機する。

## 草案が置くもの

再設計案と性質の証明。ADR 0092 の方針では移行期の資産であり、得られた定義・trace・論点は下部の契約と中間の対応表の材料として使う。`ConductorCore.lean` は #896 と ADR 0088 / 0091 の境界に沿う reducer 草案を置き、selection と `sendStarted` を別 event として扱う。batch ID・ordered membership・source attempt を ledger に保持し、通常送信、process-restart recovery、operator resend、結果記録を Flow の batch transition に局所対応させる。ADR 0091 の budget は logical batch ごとに分け、batch 間で計数を混ぜない。旧 result を通る混在 batch の有限 trace は入口の退役に伴って除去した。明示 reconnect、batch 開始時の観測・状態対応、開始前 prefix の item 保持、中間 event をまたぐ active send lease の有限保持も扱う。`ConductorGateTrace.lean` は正規 inbox の固定 gate 経路を検査し、残存旧 event の有限 run を証明する。旧 gate projection と旧結果から gate を作る有限 trace は除去済み。`ConductorRestore.lean` は選択後・開始前の停止 snapshot を `selectedUnknown` と分類した場合に限る抽象 `RestoreRel` と、復元後の条件付き有限 recovery path を置く。durable store の実装・marker 保存、旧 provider の停止、外部 send や副作用、世代をまたぐ全 trace refinement は主張しない。

## conductor core と Flow 性質の対応

`ConductorCore.State` は process 内の reducer state であり、ADR 0088 の durable inbox、process restart / restore、保存成功や fsync をモデル化しない。有限 `CoreRun` 上の保持性は process 再起動後の保持を意味しない。実行層が action を実行し、その結果 event を core に返すことも Lean core の保証範囲外である。

| `Flow.Spec` の性質 | conductor core との関係 | 現在の状態 |
|---|---|---|
| `ReleaseIndependent` | conductor の `recoveryContinue` / `reconnect` / `setDispatchHold(false)` に限定した射影を `CoreReleaseIndependent` として述べる。operator 専用操作は含めない。 | `releaseIndependent` で全域証明済み。 |
| `ScheduledDispatches` | Flow の通常 batch event は一度に ordered membership と attempt を記録し、core は一 batch の各 ID の dispatch 観測を `sendStarted` でまとめて出す。 | `CoreBatchAttemptInvariant` と `CoreBatchHistoryInvariant` は有限実行帰納で保存され、初期 state からの全 reachable state に成り立つ。これらから allocator freshness と各 record 内 attempt 一意性を導く。`reachableScheduledBatchSendStartedCorresponds` は eligible selection 後の任意の matching-start 前 prefix を経ても、全 member の valid membership・pending 状態・観測 coverage を Flow の batch step に対応させる。`scheduledBatchMembersRetainedAcrossPrefix` は一般の有限 prefix について dispatch / discard 前の pending 保持を示す。`activeSendLeasePreserved` / `activeSendLeasePreservedAlongRun` は result がない残存旧イベント列で lease を保持する。旧 lease は正規 result に接続されず解放を示さない。Flow batch transition と core trace 全体の refinement、sendStarted の最終到達は未証明。 |
| `NoEventLoss` / `AcceptedEventRetained` | 旧 core-local 有限 trace の既存 pending に限定。 | `noEventLoss` と `pendingPreservedByTransition` / `pendingPreservedAlongRun` は残存旧 event に限り成立。旧 arrival 後の `acceptedEventRetained` は inq13 で退役。正規 accept / commit や durable restore、最終配信は含めない。 |
| `ReconnectRestoresAvailability` | 明示 `/reconnect` は lease settle、自動 reconnect は進行中 send の callback として core の別 event にする。 | `projectedReconnectTransition` が定める Flow 関係上で性質を証明済み。射影を全 event について場合分けし、成功 Flow event の生成元を現行 lease に一致する明示 settle に限定した。stale 明示結果は reducer の state / effect を保つ `staleReconnectResultIsStutter` としてモデル化する。TS の `settleReconnect` は stale lease で例外を投げるため、その例外自体は core に含めない。自動 callback は Flow event に射影しない一方、availability を変える独立の局所遷移として別途証明した。したがって callback を state stutter や全 trace refinement とは扱わない。 |
| `ReconnectResumes` / `HoldExemptDelivered` | Flow は無限 execution、継続 eligibility、scheduler 弱公平性を前提にする。弱公平性は対象をいつか選ぶことだけを述べ、send の開始・完了や外部配信を含まない。 | `activeCoreLeaseExcludesFlowEligibility` は core が lease を持つ state では Flow projection の lifecycle が ready でなく、`Eligible` が偽になることを示す。`conditionalCoreEventualDispatch` は選択前の継続 eligibility・選択弱公平性と、選択後の matching `sendStarted` 応答を別前提に置き、reachable batch-start 対応から任意の対象 ID の一回の dispatch を導く。`selectedThenInfiniteTickRun` は人工 pending seed → selection 後に無限 `tick` が続く旧 suffix で、正規 accept / commit からの到達は示さず、選択弱公平性を満たす一方、dispatch を永久に観測しない。選択後は active lease により再選択 eligibility がなくなるので弱公平性は send-start を要求しない。selection 前の停止・無限 stutter、selection 後の停止または無限 stutterは進行性の結論に含めない。単回 dispatch に send result は要らないが、lease 解放後の後続進行には別の前提が要る。provider 受理・配送成功、Flow fairness の core への移送、全 trace refinement は未証明。 |
| `RecoveryPossible` | 到達可能な pending state ごとに、許可された recovery event の有限列で eligible state に至る経路の存在を述べる。実環境の成功保証ではない。 | #855 の定義は `initial` と `step` を引数に取り、選んだ relation の下で全 reachable pending state を量化する。`ConductorRestore.RestoreRel` は、停止中の scheduled・未開始 lease を snapshot 上で `selectedUnknown` と明示分類した部分領域を扱う。全 member の batch identity / attempt を保ち、availability が true で stop gate が空なら `recoveryContinue` 後の旧 eligibility と matching `sendStarted` までの有限 core path を導く。inq12 で旧 budget 閾値を取り除いたため、count 3 以上も旧判定では拒否しない。これは正規 phase / gate による受理、`Eligible` の実行層での成立や応答保証ではない。復元された元 member は dispatched なので Flow `Pending` の対象ではない。これらの結果は #855 の全 reachable pending を満たさない。未選択停止、別 batch の pending、acknowledged / failed / known-not-invoked / started-unknown snapshot の restore 規則、すべての RecoveryEvent に対する有限経路は未証明である。Flow に shutdown / restore transition がなく、concrete core-to-Flow step も全 event について定義していないため、#855 の全域 `RecoveryPossible` は blocker のまま。停止中の状態除外・lease解除・Flow 命題変更は選んでいない。 |
| `NoAutomaticInputReplay` / `ObservationConsistent` / `BatchRecoveryObservationConsistent` | 更新済み Flow は operator input の replay 例外と、全 member を扱う batch recovery / observation consistency を別々に定める。通常 batch・process-restart recovery・operator resend は異なる event として記録する。 | `selectionEligible_recoveryBatchFacts` は guard から record identity、ordered membership、全 member の kind・dispatched 状態・source attempt を抽出し、source result の分類も Flow の recovery / resend 定義へ対応させる。reachable state の ledger invariant と開始前 prefix の item / history 保持を加え、`reachableRecoveryBatchSendStartedCorresponds` と `reachableOperatorResendBatchSendStartedCorresponds` が、operator input と worker を含む任意の全 batch member の観測・状態を一段の `BatchRecoveryStep` に対応させる。観測 coverage は `List.Perm` であり、順序自体を Flow 契約として追加しない。`batchResultLedgerUpdateCorresponds` は明示された record 等の仮定の下で ledger helper のみを Flow 結果に対応させる。Flow relation 自体の `batch_observation_consistent` / `batch_recovery_observation_consistent` と、core trace 全体の refinement・全 `NoAutomaticInputReplay` / `ObservationConsistent` は区別する。cause tag は分類を記録するだけで、実際の process restart、永続化、再送上限、TTY 選択、環境準備、外部副作用を証明しない。 |
| `ResumeWatchPreservesReportHold`、report / conversation hold 専用の `ReleaseIndependent` | operator-agent / operator core の状態と操作を対象にする。 | #897 の conductor core の範囲外。 |

停止 trace は進行性の前提と混ぜない。`conditionalCoreEventualDispatch` の `CoreSendStartedEventuallyResponds` は、shutdown を挟まない区間内での実行層応答を仮定する。これは runtime が shutdown 後も応答する保証ではなく、停止 trace にはこの進行性の結論を当てない。`matchingSendStartedAfterShutdown` は core が shutdown 後も matching start を受理することを示す局所遷移事実で、send が実際に始まる保証を与えない。`scheduleRejectedWhileStopped` は停止時の局所挙動を示す。旧 result stutter 定理は入口の退役に伴い除去した。自動 callback は `automaticReconnectAvailabilityUpdatesUncorrelated` のとおり相関なしで値を更新する。これらの安全性・保持事実と、非停止 trace 上の条件付き進行性は別の主張である。 |

ADR 0091 は accepted であり、結果不明の自動 invocation を保守的に一単位として数え、同じ logical batch の3単位を hard cap ではなく自動 retry を抑える閾値とする。Lean の counter は有限な batch ID 別 ledger であり、別 batch の計数は共有しない。閾値の停止は counter とは別の共有 gate の判断である。Lean の `DispatchCause` / tag は呼び出し元が与える分類で、budget の到達が実際に確認されたこと、durable marker、provider invocation や外部副作用を証明しない。process 再起動後に旧 provider 処理が残っている可能性も、この core から排除しない。

停止前後は別の層として扱う。process-local core の shutdown は `stopped` を立て、新しい selection を止めるが、既存 active lease はそのまま残す。matching `sendStarted` は stopped state でも reducer に受理され dispatch observation を出す（`scheduleRejectedWhileStopped`、`matchingSendStartedAfterShutdown`）。旧 `sendResult` 入口は存在しない。これは core の event 規則であり、停止後に実行層が send を開始・応答する保証ではない。未開始 lease が残る state では、core が表す Flow 回復入力に対応する任意の有限 event 列の後も lease と pending item が維持され、`Eligible` に届かない（`pendingUnderUnstartedLeasePreservedAlongRecoveryRun`、`pendingUnderUnstartedLeaseCannotBecomeFlowEligible`）。`recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath` は人工 pending seed から schedule 後・sendStarted 前の state にこの結果を適用する。旧空 initial や正規 accept からの到達は示さない。これは Flow `RecoveryPossible` 自体の反例ではなく、現行 core 対応案に回復経路がないという結果である。

`ConductorRestore.RestoreRel` はこの隙間を埋める実装証明ではなく、停止 snapshot が保存した batch / member / attempt / batch budget を新 generation に写す候補関係である。扱うのは、selection 後・`sendStarted` 前の scheduled batch を `selectedUnknown` と分類し、全 member が pending、batch slot が未使用、attempt が fresh である場合に限る。**現試作は復元時に `recordBatchStart` と unknown result を記録して member を dispatched にするが、元 generation で `sendStarted` は観測されていない。これは実開始の観測ではなく、Flow の観測・状態対応も未証明のため、試作の意味を保留する。**この試作から lease 解放、unknown ledger、全 member の identity / attempt 維持を導く。旧 result 入口の退役前には古い attempt の stale result の stutter も導いていたが、その定理は除去した。復元後の有限旧 core path は、availability の回復と stop gate が空である条件の下で、`recoveryContinue`・同一 batch の restart recovery selection・matching `sendStarted` までを示す。これはモデル内の path existence であり、実行層が `sendStarted` を返す保証や provider の停止・受理・配送を含まない。選択後の invocation が不明だという分類自体、snapshot の永続性、restore 実装が relation を満たすことも証明していない。旧 provider は復元後も処理を続けうる。

この限定された post-restore theorem は #855 `RecoveryPossible` の代用ではない。#855 は指定された `initial` / `step` の下で、全 reachable pending state に有限回復経路を求める。restore relation が扱う selected member は既に dispatched となるため、その復元後 state では `Pending` ではない。未選択停止、他の pending item、acknowledged / failed / known-not-invoked / started-unknown snapshot の restore 規則は別途必要であり、Flow に shutdown / restore event もない。旧 generation の selection は dispatch observation を出さない一方、新 generation の restore は item を dispatched にするので、Flow state / observation をまたぐ意味保存関係も未証明である。停止時の安全性・保持性と、停止しない区間の fairness / 進行性は分離し、durable restore の保証や全域 `RecoveryPossible` は未達のまま扱う。

snapshot classification の範囲も限定する。

| classification | 現在の RestoreRel での扱い | 区別する理由 |
|---|---|---|
| `unselected` | 対象外。pending item を維持する restore 規則は証明していない。 | batch selection / send lease がない。通常の eligibility・hold を通る復元が必要。 |
| `selectedUnknown` | **現試作のみ**。scheduled・未開始 lease・未使用 batch slot を条件に、元 attempt を started / unknown として記録する仮想復元は保留中。旧 key 補正は純粋候補として残るが live ledger には適用しない。 | start 観測を作らず invocation 不明を保つには別の状態表現と Flow 対応が必要。計上 key の永続化も未実装・未証明。試作を契約・保証とみなさない。 |
| `knownNotInvoked` | 対象外。 | no-call を根拠付きで確認できる場合は ADR 0091 により予算計上が異なる。 |
| `startedUnknown` | 対象外。 | sendStarted の観測と既存 batch / attempt ledger がある状態で、未開始 lease 用の relation を流用できない。 |
| `acknowledged` | 対象外。 | 成功・ack の保存段階を unknown 扱いや recovery resend と同一視しない。 |
| `failed` | 対象外。 | 結果確定後の再送可否は attempt origin と operator の明示選択に依存する。 |

### `sendStarted` 未観測の unknown 候補と再計上

具体 witness は人工 pending seed `worker 7` → `schedule(batch 7, members [7], attempt 0) / startSend action → shutdown → selectedUnknown snapshot → restore` である。旧空 initial や正規 accept / commit からの到達ではない。停止時点で item 7 は `pending`、batch history は空、active lease は `.send 0` の未開始状態であり、Flow dispatch 観測はない。snapshot は invocation の可能性を排除できないが、元 generation に `sendStarted` 観測はない。

| 観点 | core 内部 `unknown-before-start` | event を発生させない世代間 bridge |
|---|---|---|
| 状態の置き場 | core reducer 自体に未知状態や遷移を追加する案は未実装。Lean には別 wrapper の `SelectedUnknownBeforeStartBridge` を試作し、元 generation・batch・ordered members・attempt identity と分類／観測／budget metadata を分けて置いた。 | `restoreSelectedUnknownBeforeStart` として試作した。core reducer event / Flow event を作らず、世代間 metadata に同じ identity と unknown 分類を保持する。runtime owner・保存方式は未決。 |
| item / batch ledger | `pending` を保つなら dispatched へは変えず、既存 batch ledger と `sendResults` に実開始・unknown result を追記できない。 | 試作は pending item、batch history、`sendResults`、`lastAttempt` を維持する。新 generation の active lease と stopped flag だけを外し、実際の開始・unknown result を記録しない。 |
| Flow state / observation | `projectState` では active send lease を解除すると lease が変わる。restore は Flow event ではないため、その変化を表す event / observation がなく、完全な state 対応にならない。 | bridge も完全な Flow state を一段で対応できない。item / attempt / batch-history の内容だけを射影すれば保てるが、その部分射影は lifecycle `Eligible` を含む state relation ではない。 |
| 次の retry tag | 既存 `.restartRecovery` eligibility は batch ledger の `LastUnknownBatchAttempt` と dispatched member を要求する。どちらもないので tag をそのまま使えない。`.scheduled` を使えば初回 send と区別できず、restart notice と元 batch recovery の Flow 契約を保てない。 | core 外に不確定情報を置いても同じ Flow blocker が残る。新しい recovery event / ledger 規則か、既存の意味を選び直す必要がある。 |
| budget / 再 restore | 純粋な `chargeUnknownAttemptOnce` は与えられた count / key に対して重複加算しない候補を計算する。 | 旧 bridge と再 snapshot は core の count / 入力 keys を変更しない。候補の計算は正規 restore の count や再計上防止の実行保証ではない。`RetryBudgetLedger.KeysConsistent` は一意性・batch 所属・count coverage の局所条件。永続化や TS caller の保証ではない。 |

この bridge は既存 `RestoreRel` 試作を置き換えず、意味の違う比較候補として並置した。任意 snapshot について item lookup、batch history、`sendResults`、`lastAttempt` が不変である補題を証明し、人工 pending seed → schedule → shutdown の旧 witness を、pending item・空 batch history・開始未観測・unknown 分類・budget 0・旧 provider 継続可能の非空 bridge に写した。`UnknownStartIdentity` と計上済み key は別 metadata で、count は core の共有 ledger から読む。ledger key は同じ `(originGeneration, batch, ordered members, attempt)` から導き、再 crash snapshot を介した key の安定性と、bridge 自身が保つ count / keys の不変性を示す。実行時の再計上防止ではない。

Flow 接続は成立していない。bridge の batch history は空、item は pending、`lastAttempt` は開始前の値のままなので、現行 `BatchRecoveryStep.batchRecoverySendStarted` の source unknown と全 member dispatched guard を満たさない。`selectedUnknownBeforeStartCannotFlowRestartRecovery` はこの no-history 条件から restart event が出せないことを示す。代わりに初回 `.batchSendStarted` / singleton `.schedule` を使えば初回 send として記録され、process restart notice と recovery origin を表せないため採用していない。旧 `restoreSelectedUnknown` は `recordBatchStart` / unknown result を追加する仮想 dispatched 試作のまま保留する。

旧純粋候補における budget の key/count 一貫性は snapshot producer / caller の仮定である。`RetryBudgetLedger.KeysConsistent` は計上 key の重複がなく、全 key が当該 batch に属し、key 数を counter が覆うという条件を表す。条件を満たす入力への一回の計上が条件を保つ補題はあるが、counter が特定 key の単位を実際に含むことや両方を原子的・耐久的に保存することは Lean からは分からない。旧純粋補正を解釈するには、key が入力にあるならその単位を count に含め、未計上 key を加算するなら入力 count から除外する必要がある。counter だけ先行すれば再計上、key だけ先行すれば過少計上になりうる。caller が attempt 起点世代、batch ID、ordered members、attempt ID と count / key ledger を同一 unknown attempt として引き継ぐ前提を置く。TS `inbox.restore` は batch 別 count を採用するだけで attempt key の照合・加算をしない。runtime 接続や保存は保証しない。

budget と stop gate は異なる単位・役割を持つ。budget は batch ごと、gate は batch を所有者として記録する一方で inbox 全体の selection を止める。次は #906 pinned head の対応候補の記録であり、旧 result 退役後の到達可能 trace の証明ではない。正規 result の confirmation 要否は caller の明示入力である。

| 状態・event | 所有者と理由 | 更新・解除 | 通常 dispatch / operator resend |
|---|---|---|---|
| 自動 send の `invoked` | 対象 `ConductorInboxBatch` が `automaticRetryBudgetUnits` を所有する。batch A の計数は B に波及しない。 | matching batch の自動 invocation だけ加算。operator resend は加算対象外。restore reducer は caller が渡した count を採用する。 | 閾値に達した batch は自動選択不可。別 batch の通常 dispatch も共有 gate がなければ可能。 |
| 閾値未満の unknown | lifecycle が `attentionAttemptId` で該当 attempt の確認待ちを持つ。まだ `retryExhausted` gate ではない。 | `/recovery continue` 相当の matching confirmation が lifecycle attention を解除する。 | confirmation までは選択を止める。解除後は他 gate がなければ B の通常 dispatch が可能。operator resend には retry gate が別途必要。 |
| `retryExhausted` | 元 batch が所有する retry 停止理由。inbox の共有 `stopGates` に登録される。budget 値とは独立して残る状態。 | 閾値到達時、または operator resend の unknown / failure 時に追加・維持。成功 ack の commit または同 batch の明示 discard commit で解除。 | いずれかの gate がある間は通常 dispatch を止める。operator resend は対象 batch が retry gate を持ち、存在する全 gate がその batch の retry gate である場合だけ可能。 |
| `ackPending` | 成功結果を得た元 batch が所有する ack 停止理由。 | ack persistence 失敗時は gate を保ち retry action と通知を返す。commit 成功時は同 batch の `ackPending` / `retryExhausted` をともに解除し、items を inbox から確定除去する。 | ack pending 中は通常 dispatch を止め、retry gate と同居している間は operator resend も不可。 |
| `sizeBlocked` | preflight に失敗した対象 batch が所有する size 停止理由。 | preflight 失敗で追加して通知。明示 discard の commit 成功でこの gate だけを解除。失敗時は gate を維持する。 | A の retry gate に加えて B の size gate があれば A の operator resend も不可。B の discard commit 後も A の retry gate は残り、A の resend 条件だけが再評価可能になる。 |

`attention` と `retryExhausted` は別段階の同一フラグではない。前者は lifecycle が結果確認を待つ attempt 単位の状態、後者は batch が所有し inbox 全体を止める永続 gate である。旧 trace では閾値到達後の unknown で両方が立ち、confirmation は attention のみを外すため B は引き続き止まった。retry gate だけが残れば operator resend が可能になる。これらの旧 result に依存する有限 gate trace は入口とともに除去した。旧 gate projection も inq10 で退役済み。正規 inbox 有限例はそれらの到達可能 trace の代替証明ではない。

旧 `stepInboxGate` は退役した。正規 inbox は batch membership に基づき item 削除・tombstone をモデル化するが、実 persistence commit、通知配送、operator 操作の発生を保証しない。#906 の復元 caller と per-attempt key の接続も未確認である。

この計数・gate 修正は Flow / dispatch 意味を直さない。既存仮想復元は依然として `recordBatchStart` を通し、実 `sendStarted` observation がない状態から item を dispatched にする試作である。これは実開始の観測とはみなさず、Flow 対応は未解決のまま保留する。`UnknownAttemptKey` が同じ論理 attempt の二重計上を防いでも、この state / observation の差は解消しない。`chargeUnknownAttemptOnce_idempotent` は key と counter が次の snapshot で一貫して保存される場合のモデル性質であり、snapshot producer、durable marker、restore caller の正しさは証明しない。

Flow の `.batchRecoverySendStarted` は直近 unknown batch attempt と、全 member が既に dispatched であることを要求する。`ObservationConsistent` / `BatchRecoveryObservationConsistent` も batch start / recovery の event、状態変更、member coverage を対応づける。従って、pending を保ったまま開始前 unknown を既存 recovery tag に接続する局所証明は現行 Flow から導けない。これを接続するには、unknown-before-start の意味を追加する Flow event / state rule、または selection を新規初回扱いする意味変更が要る。いずれもこの試作で選ばない。`NoAutomaticInputReplay` の operator-input ID 条件と mixed batch 全体の recovery 一貫性を同一視しない。

条件付きの post-restore path も、snapshot classification を `selectedUnknown` に固定した限定 domain に限られ、#855 の「全 reachable pending state」ではない。`RecoveryPossible` は指定 `initial` からの到達性を要するが、Flow に restore transition がなく、restore 後の projection を旧世代 state から到達させる関係は未定義である。inq12 後の残存旧 core guard は予算閾値を検査せず、restart recovery / operator resend には既存 unknown ledger と batch eligibility を別途要求する。正規の受理を旧 guard から推論しない。availability が false、attention が true、active lease が残る場合にも schedule は進まず、`recoveryContinue` は attention のみを解除する。通常 `.scheduled` は item / dispatch hold を検査し、restart recovery は ledger と member を検査する。停止・restore、これら他 gate、unknown-before-start の保持・解除を含む全域 RecoveryPossible は未証明である。

この表は証明済みの局所対応と未証明の全体性質を区別する。旧 core は batch membership と attempt/result ledger を保持し、開始と ledger helper に限る Flow 局所対応を示すが、別々の core event を Flow の一つの batch event へ写す trace-level state relation は定義していない。schedule 後の未完了区間では、選択した全 item と batch ledger / attempt view が任意の有限 prefix にわたり保たれ、eligible な初回 dispatch・restart recovery・operator resend のいずれも reachable ledger invariant から全 member を Flow 一段遷移へ対応させる。operator input / worker の混在も member kind による除外なくこの局所定理に含まれる。旧 `mixedBatchRecoveryTrace` は結果入口とともに除去済み。core は original request の member 順を保つが、Flow との observation coverage は `List.Perm` で示し、順序そのものを契約に加えない。`recoveryContinue` はモデル上の明示操作であり、process restart notice の実到着や durable restore を表さない。Flow relation 上の consistency theorem と core 全 trace に対する `NoAutomaticInputReplay` / `ObservationConsistent` の証明は別で、後者は未完了である。有限 lease theorem は残存旧イベントに限定され、旧 lease の結果による解放は表せない。今回の条件付き進行性では、selection 前の弱公平性と selection 後の実行層応答を独立した premise にし、完了済み batch 開始対応から一回の dispatch observation を導く。これは Flow fairness の移送でも、外部送信結果の保証でもない。selection 前に eligibility が途切れる実行、または lease 取得後に `sendStarted` を返さない実行は前提の外である。後続処理には lease 解放が必要だが、残存旧 step に結果による解放入口はない。永続化・process 再開・send invocation・外部副作用の重複は実行層の契約と検証に属する。stale 明示 reconnect の reducer stutter は全 state と effect の同一性を述べるが、TS が返す例外の観測は抽象化している。自動 callback の attempt 相関や runtime の再起動後挙動も証明しない。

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
