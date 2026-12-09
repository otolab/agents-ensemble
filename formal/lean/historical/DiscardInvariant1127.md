# 旧 item discard の退役（#1127）

旧 `Event.discard id` は旧 `items` の pending status を直接 discarded に変え、`.flow (.discarded id)` を即時発行した。旧 item は inq13 以降は人工入力であり、ID だけでは正規 batch / reason / phase / pending discard を特定できない。正規 `inboxEvent (.discard batch reason)` は要求であり、matching `discardResult ... true` が確定する前に item を捨てたことにしない。正規入口を直接使用し、旧イベント・writer・旧観測を除去。要求を成功に変換する adapter はない。

| 旧名 | 前提・結論と喪失 / 部分代替 |
|---|---|
| `discardPreservesOtherLookup` | 旧 ID discard は別の旧 item lookup を維持。旧 writer の退役により削除。正規 request / failure / success と他 item の固定例は `ConductorGateTrace.lean`。一般的な旧 item lookup と正規 inbox の同値性ではない。 |
| `selectedItemPreservedUnderLegacyLease` | 人工旧 send lease と選択 ID の下で旧イベントが item を保持。discard が唯一の item writer だったため退役し、残存旧 4 event が旧 items を全て保持する限定定理 `remainingStepsPreserveItems` に変更。正規 lease との整合や正規イベントには拡張しない。 |
| `pendingChangeHasObservation`, `pendingPreservedByTransition`, `pendingPreservedAlongRun`, `noEventLoss`, `coreObservedCons` | 旧 pending item の変化は旧 dispatch / discard 観測を伴い、その観測がない旧有限 run では保持される。旧 arrival / start に続き唯一の item writer と観測源も消えたため、空虚な一般 no-loss 保証にせず退役。正規 accept / commit、ack / discard、外部配送を通じた一般 NoEventLoss の代替はない。 |
| `updateItemStatus`, `updateItemStatus_at`, `updateItemStatus_away` | 旧 item status を更新する独立 pure helper とその lookup 等式。旧 start / result / discard の writer が全退役し実行上の利用がなく除去。 |
| `CoreNoEventLoss` | 旧有限 run 専用仕様。正規 trace を含まず、上記 no-loss 定理とともに除去。 |

`State.items` はこの時点では before-start 候補と Flow 射影等の比較データとして残るが、旧 reducer の全 4 event は読まず書かない。独立 mutable item owner ではなくするため、次の区切りで明示比較入力へ切り離す必要がある。正規 `inbox.items` と旧 item kind / status の同一性は仮定しない。

旧証明の再現は `git archive 2c89716a formal/lean | tar -x -C <temp>`、`formal/lean` で `lake build --wfail` と `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean`。runtime 到達性、一般 refinement や保存の成功ではない。
