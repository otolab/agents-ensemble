# 旧 item discard の退役（#1127）

旧 `Event.discard id` は旧 `items` の pending status を直接 discarded に変え、`.flow (.discarded id)` を即時発行した。旧 item は inq13 以降は人工入力であり、ID だけでは正規 batch / reason / phase / pending discard を特定できない。正規 `inboxEvent (.discard batch reason)` は要求であり、matching `discardResult ... true` が確定する前に item を捨てたことにしない。正規入口を直接使用し、旧イベント・writer・旧観測を除去。要求を成功に変換する adapter はない。

| 旧名 | 前提・結論と喪失 / 部分代替 |
|---|---|
| `discardPreservesOtherLookup` | 旧 ID discard は別の旧 item lookup を維持。旧 writer の退役により削除。正規 request / failure / success と他 item の固定例は `ConductorGateTrace.lean`。一般的な旧 item lookup と正規 inbox の同値性ではない。 |
| `selectedItemPreservedUnderLegacyLease` | 人工旧 send lease と選択 ID の下で旧イベントが item を保持。discard が唯一の item writer だったため退役し、残存旧 4 event が旧 items を全て保持する限定定理 `remainingStepsPreserveItems` に変更。正規 lease との整合や正規イベントには拡張しない。 |
| `pendingChangeHasObservation`, `pendingPreservedByTransition`, `pendingPreservedAlongRun`, `noEventLoss`, `coreObservedCons` | 旧 pending item の変化は旧 dispatch / discard 観測を伴い、その観測がない旧有限 run では保持される。旧 arrival / start に続き唯一の item writer と観測源も消えたため、空虚な一般 no-loss 保証にせず退役。正規 accept / commit、ack / discard、外部配送を通じた一般 NoEventLoss の代替はない。 |
| `updateItemStatus`, `updateItemStatus_at`, `updateItemStatus_away` | 旧 item status を更新する独立 pure helper とその lookup 等式。旧 start / result / discard の writer が全退役し実行上の利用がなく除去。 |
| `CoreNoEventLoss` | 旧有限 run 専用仕様。正規 trace を含まず、上記 no-loss 定理とともに除去。 |

続く区切りで `State.items` も実除去。before-start の `DurableSnapshot.items` / bridge と `FlowComparison.items` は caller が明示する比較データで、旧実行 state ではない。`selectionMembers` と `batchMembers_map_ids_of_present` は明示 lookup に対する純粋候補・条件付き定理へ変更。正規 `inbox.items` と旧 item kind / status の同一性は仮定しない。`projectBatchLedgerState` は旧 `State` を受け取らない。

元 6,119 行版 `5abc693d` の `pendingUnderUnstartedLeasePreservedByRecoveryEvent` は、旧 recovery event の一段で人工未開始 send lease と pending item が保たれる主張、`pendingUnderUnstartedLeasePreservedAlongRecoveryRun` は同じ旧条件での有限列保持だった。inq-2 で開始前 matching result も lease を解放するため正規入力へそのまま移せず、後続で旧 item / lease / run 自体も退役。正規有限 trace の無条件保持は未代替。旧 statement は `git archive 5abc693d formal/lean` から確認できる。

`remainingStepsPreserveItems` と `stepRecoveryConfirmPreservesItemsAndHasNoEffects` の item 保持は item 欄除去とともに退役し、後者の effect 空だけを当時 `stepRecoveryConfirmHasNoEffects` に残したが、最後の旧 reducer 退役時にこれも除去。`pending_iff_projected` は明示比較値についての `comparisonPending_iff_projected` に変更。人工旧 lease と旧 item 両方の有限 run 保持 3 定理は当時 `legacySendLeaseCannotBecomeFlowEligible` に限定・置換したが、この人工旧 lease 定理も最後の旧 reducer とともに退役。正規 lease の progress は示さない。`selectedUnknownBeforeStartCannotFlowRestartRecovery` は旧 state 不要な明示 `FlowComparison` と batch history 不在だけの `noBatchHistoryCannotFlowRestartRecovery` に変更。

旧証明の再現は `git archive 2c89716a formal/lean | tar -x -C <temp>`、`formal/lean` で `lake build --wfail` と `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean`。runtime 到達性、一般 refinement や保存の成功ではない。
