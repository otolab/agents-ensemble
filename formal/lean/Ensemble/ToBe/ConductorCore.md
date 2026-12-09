# conductor core の草案と Flow 性質の対応（#897）

> 三層の方式を決める前に書いた草案（`ConductorCore.lean`、`ConductorGateTrace.lean`、`ConductorRestore.lean`）の記録。位置づけは [Lean 資産の棚卸し](../../INVENTORY.md)、一覧は [formal/lean/README.md](../../README.md)。

## #1127 の移行状況

草案 reducer の正規 step への統合は**未完了**。下部の初回 inbox selection → preflight → lease → invocation → result は正規 state が受理し、草案の独立 selection / schedule は退役した。草案 `State` / `step` は他の実行受理と state 更新をなお行う。正規 state は草案の logical batch 履歴を持たず、一本化とは呼べない。境界と有限検査は [BRIDGE.md](../../BRIDGE.md) を参照する。以下の旧証明は草案 reducer に対するものであり、現行下部に対する保証としては読まない。inq-2 の無相関 availability は旧入口にも適用済み。inq-9 により未分類の旧 result 入口を退役し、開始前 matching normal result は正規入口だけで受理する。旧 lease と正規 lease は接続していない。旧名・範囲と理由の追跡は [Issue #1127](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7535691040) を参照する。

| 旧名 | 移行先・状態 |
|---|---|
| `State.available` | 旧保存欄を削除。旧名は `State.canonical.agentAvailable` の読み取り accessor。明示 reconnect は旧条件、自動 callback は inq-2 の無相関入力で正規 `updateAgentAvailability` を呼ぶ。旧 state / step の他の欄と受理分岐は未移行。 |
| `State.dispatchHold` | 旧保存欄・直接 writer を削除。旧名は正規 `canonical.hold.enabled` の読み取り accessor。旧 hold operation 入口も inq15 で除去し、正規 `holdSet` を使う。正規 action を旧 effect に変換せず、step を二重実行しない。旧 held 欄・writer と旧 selector / schedule は除去済み（下記）。 |
| `State.attention` / `State.attentionAttemptId` | 両旧保存欄・writer を削除。正規 `canonical.attentionAttempt` が唯一の所在で、旧名は `isSome` と Option の読み取り accessor。旧 result 入口は inq-9 で退役済み（下記）。 |
| `State.pendingDiscard` | 旧保存欄・reader・writer を削除。正規 `canonical.inbox.discard` を使用（下記）。 |
| `State.stopGates` | 旧保存欄・gate event writer を削除。正規 `canonical.inbox.gates` が唯一の所在で、旧名は順序・重複を保持する純粋 reader であり、旧 selector は退役済み（下記）。 |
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
| `coreBatchAttemptInvariant_afterSchedule` / `activeSendLeaseAttemptFresh` | eligible な一段 schedule が単調 allocator の次番号を lease し、未使用を導く。現行 inbox は preflight 待ちを挟み、attempt は caller 入力。 | **inq-3 承認済み**: 一段開始を失う。`coreBatchAttemptInvariant_afterSchedule` は旧入口と退役し、`activeSendLeaseAttemptFresh` は明示 invariant と lease を前提に保持。**未裁定の不足**: caller 採番の鮮度は未証明。正規 accepted start 後の一般定理は未移行。 |
| `scheduledBatchSendStartedCorresponds` | 草案の未開始 lease と freshness 等の仮定から、開始と Flow batch ledger・各 item が対応する。 | 正規 step と Flow state の kind・freshness・item / ledger 対応は未証明。旧定理は草案に残存し、中間への移行は未着手。 |
| `batchSendResultCorresponds` | 草案の matching started lease と Flow ledger の仮定から、結果の上部遷移と ledger が対応する。 | 旧定理を除去。明示された record・member・attempt 条件の下で、`batchResultLedgerUpdateCorresponds` が既存 ledger helper と Flow 結果の局所対応を示す。正規 result event と Flow ledger の一致は未証明。 |
| `reachableScheduledBatchSendStartedCorresponds` | eligible な schedule 一段で lease を作り、任意の未開始 prefix 後に Flow start と対応。 | **inq-3 承認済み**: 外部 preflight 成功と accepted start を別に扱う。**inq-2 承認済み**: 開始前 result を含む prefix は保てない。一般対応定理は未移行。 |
| `coreAttemptView_preservedBeforeSendStarted` / `unstartedLeasePrefixPreservesSelectedItemAndAttemptView` | 未開始の matching result を含む任意 prefix で lease と選択 item / attempt view を保持。 | **inq-2 承認済みの喪失**: matching result による lease 解放を含む範囲。一般定理は未移行。 |
| `conditionalCoreEventualDispatch` | selection 弱公平性と lease 後の start 応答から有限 dispatch を得る。 | **inq-3 承認済みの限定**: preflight の成功・応答、および accepted start に至る環境条件を別途要求する。新しい進行性定理は未移行。 |
| `sendResultBeforeMatchingStartIsStutter` | 未開始の matching result は state / effect を変えない。 | **inq-2 承認済みの喪失**: 通常 send の matching result は開始前でも受理して lease を解放する。旧定理と旧入口は除去。 |
| `activeSendLeasePreservedOrReleased` | send lease を解放するのは started lease の matching result のみ。 | **inq-2 承認済みの喪失**: 未開始の matching result でも解放される。旧定理を除去し、残存旧イベントに限定した `activeSendLeasePreserved` を示す。これは正規 lease の解放性ではない。 |
| `staleAutomaticReconnectAvailabilityIsStutter` | started lease との相関がない callback は state / effect を変えない。 | **inq-2 承認済みの喪失を適用済み**。旧定理は除去し、`automaticReconnectAvailabilityUpdatesUncorrelated`・`automaticReconnectCallbackPreservesOtherCoreState` で値の更新と他欄の保持を示す。旧 event の attempt は互換入力で相関に使わない。 |
| `reachableRecoveryBatchSendStartedCorresponds` / `reachableOperatorResendBatchSendStartedCorresponds` | 既存 source と全 member・ledger の条件が未開始 prefix を通じて保たれ、Flow start に対応する。 | **inq-2 による波及**: matching result を含む旧任意 prefix は保てない。旧 schedule 起点の両定理は入口と退役し、明示 record / source / members / freshness を前提とする `recoveryBatchSendStartedCorresponds` / `operatorResendBatchSendStartedCorresponds` を保持。source / kind の出所は未接続で、正規 step へ未移行。 |

availability は正規 `ConductorState.agentAvailable` が唯一の保存先。旧初期状態・fixture・restore を含め独立コピーはなく、正規結果処理と旧入口は同じ純粋 `updateAgentAvailability` を使う。`ConductorAvailabilityChecks.lean` は明示 reconnect の相関条件と自動 callback の無相関更新、他の全旧 event・record helper・restore 候補による保持を検査する。旧 `active` 等は残っており、内側の正規 lease / phase / gate はそれらと整合しているとは仮定しない。無相関 callback は旧入口でも反映済み。開始前 matching normal result は正規入口で受理するが、旧 schedule から正規 lease を作らない。残る旧証明は正規 step の受理一本化を示さない。

### inq-7: hold flag の所有移管と解除時の意味変更

所有移管と意味変更は別である。flag は `canonical.hold.enabled` に集約し、旧 `dispatchHold` 欄・直接 writer を削除した。inq-7 では旧 `setDispatchHold false` による held の消去を廃止し、inq15 で旧 `held` 自体も除去した。inq15 では旧 hold operation 入口も除き、`ConductorAvailabilityChecks.lean` は残存旧 event・before-start による正規 hold の保持を証明する。正規 `holdSet` は caller の明示入力を用いる。旧 `otherEventsPreserveCanonical` は inq-7 で hold 入力を除外し、inq-8 により `otherEventsPreserveCanonicalExceptAttention` に変更した。その後 discard / gate 保存欄の移管により `otherEventsPreserveCanonicalExceptAttentionGatesAndDiscard`、started marker で `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に限定し、inq11 の budget 移管で一旦 budget も除外した。inq12 で旧 budget writer を退役し、budget を保持する `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に戻した。旧 confirmation は正規 attention を更新し、残存旧 matching start は marker を更新する。旧 gate 入口の退役後、この定理は正規 inbox event を含まない残存旧 event のみを扱う。正規全体の不変は主張しない。全非 availability 入力の availability 保持は `otherEventsPreserveAvailability` に残す。

| 旧名 | 旧範囲・変更／維持 |
|---|---|
| `step` の `setDispatchHold false` / `State.held` | 解除時 `held := []` を失った（inq-7）。inq13 で arrival writer、inq15 で旧 held 欄・dispatch / discard writer と旧 hold operation を除去し、正規 held は両 enabled 値で保持する。 |
| `itemEligible` / `selectionEligible` / `selectionItemEligible` | 正規 held の ID を読んでも解除後に除外する旧判定と旧 schedule 入口は退役。正規 `holdSelect` が実入力と条件に基づいて選ぶ。 |
| `singletonSelectionProjectsEligible` / `selectionMemberProjectsEligible` | 退役した旧 guard から Flow eligibility を導く旧定理は退役。正規 held 選択と Flow の対応は未証明。 |
| `CoreScheduledSelectionEnabled` / `conditionalCoreEventualDispatch` | 旧 schedule と弱公平性に依存する定義・定理は退役。正規 preflight / start を含む進行性は未代替。 |
| `CoreReleaseIndependent` / `releaseIndependent` | 旧 hold 入口の退役に伴い recovery / reconnect 操作に限定。hold 解除の独立性はこの旧定理の対象から外れ、正規 holdSet による動作は別の局所検査で扱う。 |
| `CoreNoEventLoss` / `noEventLoss` | item の pending が dispatch / 明示 discard まで残る旧定理を保持。held が選択可能になる保証や、正規 inbox の外部 commit 成功ではない。 |

正規 `HoldState.held` は caller の実在 `HoldItem`（kind / trigger / operator eligibility と順序）のみを保持する。inq15 第一段階で旧 ID-only 欄と start / discard による独立 writer を除去し、旧値に不足属性を捏造しない。旧 start / discard は正規 held を削除せず、正規 hold event を二重実行しない。旧 item と正規 held の整合は仮定しない。正規の入力順末尾追加、免除・trigger、解除後の条件付き選択、再 hold 時の選択抑止を固定検査する。正規 held の ID を読んで解除後も除外する旧 selector と旧入口は退役した。正規 `holdSelect` を旧 Flow eligibility と同一視しない。有限例は同値や一般 refinement ではない。別の `DispatchRecoveryExamples.lean` は proposed ADR 0098 / 0099 用の独立した上部有限例で、この旧 `step` の writer ではない。

### inq15 第一段階: 旧 held 欄・writer の除去

[inq15 承認](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7541937456) に基づき `State.held : List EventId`、`markDispatched` と旧 discard の ID filter を削除した。旧値を正規 `HoldItem` に変換せず、正規 `canonical.hold.held` と実入力 `holdBuffer` / `holdSelect` / `holdRemove` が唯一の held 所在・操作である。旧 start / discard は正規 held を変更しないため、合成入力で旧 item だけが変更され正規 held が残りうる。正規 `holdRemove` の実行や両 owner の整合を捏造しない。

| 失った旧保証・定義 | 限定と代替 |
|---|---|
| 任意の ID-only held state、旧 `markDispatched` と pending discard の ID filter | 保存欄・writer 自体を削除。旧 item の status / lastAttempt 更新は残すが、実在 `HoldItem` や hold removal の証拠は生まない。任意旧 state は正規 payload を再構成できない。 |
| `automaticReconnectCallbackPreservesOtherCoreState`、`holdUsesCanonicalSetter` の旧 held 保持 | 前者は正規 `hold.held` の保持に変更。後者は旧 hold 入口とともに退役。全入力で hold と旧 items が整合する保証ではない。 |
| `projectState` と `singletonSelectionProjectsEligible` の旧 held 射影 | 正規 `HoldItem` の ID 射影に限定し、旧 Flow 対応は正規 hold selection の対応や refinement ではない。 |
| 旧 arrival の先頭追加・旧 selector の解除後除外 | 前者は inq13、旧欄は本段階で退役。旧欄・hold operation に続き、旧 `schedule` と selector も退役。正規 `holdSelect` の条件付き選択は旧 Flow eligibility の証明ではない。 |

固定検査は実 `HoldItem` の複数回 buffer による末尾順、trigger・免除、解除後の queue / worker / turn 条件、再 hold 時の抑止と選択後の保持を確認する。holdBuffer 入力と現実 queue の一致、同じ ID の重複防止、外部配送・runtime 到達は caller / 別契約である。旧規則と証明は直前 `8989593a` の `formal/lean` を `git archive 8989593a formal/lean | tar -x -C <一時 dir>` で隔離し、その `formal/lean` で `lake build --wfail`・`lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean` を実行すれば再現できる。

公理監査は `8989593a` → held 欄除去 `55f7c724` で共通 185 件中 182 件不変、3 件に `Quot.sound` が追加（`activeCoreLeaseExcludesFlowEligibility`、`pendingUnderUnstartedLeaseCannotBecomeFlowEligible`、`recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath`）。続く旧 hold 入口退役では共通 183 件すべて不変、旧 setter 比較 2 件を除去。`sorryAx` なし。statement の保持や一般同値ではない。

旧 `Operation.setDispatchHold` とその `step` 分岐を追加で実除去し、`CoreRecoveryEvent` と `CoreReleaseIndependent` を残存旧 recovery / reconnect 入力に限定した。`holdUsesCanonicalSetter` / `holdSetterStateAgrees` は入口と共に退役、`otherEventsPreserveHold` は全残存旧 event に強化。旧入口・旧保証は `55f7c724` を同様に隔離して再現できる。正規 `holdSet` の action・held 保持は正規 entry の局所検査であり、Flow 解除の全保証ではない。

### inq15: 旧独立 selector / schedule の退役

旧 `Event.schedule` と旧 `selectionEligible` / `itemEligible` / `selectionItemEligible` / `batchRecoverySelectionEligible`、gate 専用判定、旧 `.startSend` action / `.scheduled` observation を削除した。旧 ID や held を入力として旧規則で実行許可を再評価する入口も、旧 selection から正規 phase・source・attempt・結果を補う adapter も残さない。正規 `holdSelect` は実 `HoldItem` の狭い条件付き選択、正規 `inboxEvent (.select batch ids)` は明示 batch / IDs と membership / gate 等の受理、`sizeResult` は明示 preflight 結果、`inboxEvent (.start batch attempt origin)` は実入力 attempt / origin と正規 phase / gate の受理である。それぞれ異なり、選択は開始・配送・永続成功ではない。旧と正規 step は二重実行しない。

旧入口の消滅により開始可能な selection・その単調採番・source 適合を旧 guard から導く定理、旧 schedule 起点の到達・二段 interval・selection 弱公平性／進行定理は退役した。残存 event を量化する諸定理は、証明から旧 schedule の case を除いて維持。正規到達や一般 Flow refinement は得ていない。前提・結論・消える範囲・残る局所定理・`156277f7` の隔離再現は [historical/SelectionInvariant1127.md](../../historical/SelectionInvariant1127.md) に記録する。

純粋・局所の機能は残す。`Selection`、`BatchMember` / `BatchRecord`、`Ensemble.Shared.BatchLedger.sourceEligible`、`selectionMembers_map_ids_of_present` は入力した順序・source の局所語彙と性質であり、実行を許可しない。旧 state 非依存の `Ensemble.Shared.BatchLedger.membersFromKnownKinds` は実入力の ID 列と明示 kind lookup から候補を作り、未知 kind を補わない。全 kind 既知の場合の `membersFromKnownKinds_ids` と、未知・順序・重複の固定例を追加した。item の実在・受理や正規 state との整合は示さない。`scheduledBatchSendStartedCorresponds`、`recoveryBatchSendStartedCorresponds`、`operatorResendBatchSendStartedCorresponds` は旧未開始 lease と明示 record / source / ordered member・kind / status・freshness を前提に保持。`activeSendLeaseAttemptFresh`、`attemptLedgerBelow_recordBatchStart`、`recordBatchStart_preserves_historyUnique` は明示 invariant 等を前提に保持し、正規状態の freshness は示さない。人工の旧未開始 lease fixture は存在仮定の局所例で、旧 initial や正規 accept / select / start からの到達ではない。

#### 未代替の最小情報と判断材料

正規 `InboxBudget.Batch` は `id : Id`、ordered `items : List Id`、`phase`、`recovery : Bool`、`attempt : Option { id, origin, invoked }` を持つが、全過去 attempt / result、各 member の旧 `ItemKind`・status と source attempt、generation、caller が割り当てた ID の全球的な freshness を持たない。正規 `HoldItem` の kind / trigger / operatorEligible は実 hold 入力に属し、旧 inbox item の kind を一般復元する情報ではない。例: recovery start の入力 `(batch = 7, attempt = 4, origin = recovery)` と unknown phase だけでは、元 record `members = [⟨101, operatorInput⟩, ⟨202, worker⟩]` の source が `3` か、attempt `4` が過去全 record で未使用かを導けない。再送の場合も明示 origin / exhausted gate だけでは旧 `LastUnknownBatchAttempt` または `LastFailedOperatorResendBatchAttempt` の根拠は得られない。

* **案 A（caller 証拠）**: caller が実在の `BatchRecord`、ordered member kind/status、source attempt、選択された新 attempt と履歴 freshness の根拠を明示入力／前提として渡す。現在の局所対応定理を正規 start に結ぶには、入力の provenance・正規 membership / phase・永続化と整合することを別途契約化する。caller 前提だけでは runtime での成立や原子性は保証されない。
* **案 B（正規 owner 拡張）**: 正規側に ordered `BatchMember` と attempt の origin/result/source を保持する logical history、かつ caller ID の再使用検出または単調 allocator を追加する。accepted start / result / restore のどの実入力で履歴を更新し、ack / discard / restart を越えて何を保持するか、ID スコープと永続性を決める必要がある。正規 budget / gate / phase の既承認規則は再定義しない。具体型候補は `BatchRecord { id, members, attempts : List { attempt, origin, result } }`（既存 `Ensemble.Vocabulary`）と source への実在参照だが、現行正規 event は source を受け取らず、自動で補ってよいという判断ではない。

旧 recovery/resend の source 保証を正規側へどう取り込むか、caller ID freshness を前提とするか owner が保持するか、kind / logical history の記録・保存境界は未判断。旧保証を黙って正規が満たすとせず、旧 selector を戻すことも選択肢にしない。正規 guard / 挙動自体の再裁定は求めない。

残存旧 `Event` は８ constructor（`operation` の reconnect / recoveryContinue を分けると９入力）。独立 writer 群は reconnect の active metadata / allocator、confirmation の attention、matching start の item status / lastAttempt / lastDispatchCause / batchHistory / marker、reconnect settle / callback の availability、旧 discard の item status、tick / shutdown の now / stopped。別に before-start 比較試作は旧 active / stopped を更新する。旧 `recordBatchResult` writer と未使用 `sendResults` 欄は inq16 の一部で退役。最終除去には他の旧 writer と欄、`items`・attempt 履歴・allocator・lease と正規の実入力／所有者の接続、shutdown の別判断が残る。

検証: `formal/lean` の `lake build --wfail` 139 jobs、固定 TS/Lean trace 17 tests、公理監査 `sorryAx` なし。`156277f7` → 本段階は共通159件中158件不変、`coreAttemptView_preservedBeforeSendStarted` から `Quot.sound` が減少、旧名24件除去・純粋定理1件追加。公理集合は statement の同一性を意味しない。旧 revision の隔離 build / 公理監査も実行済み。

### inq16: 部分着手（未完了）

承認済みの正規 history / seen-ID 唯一 owner への移行は**未完了**。`InboxBudget.stepDetailed` は既存内側 step の同じ受理分岐から、受理前 batch / attempt と受理種別を一時的に返し、従来 `step` はその state / effects の射影（`step_eq_projection`）。外側 gate の受理判定は含まない。空 effect の unknown result / ack と、同一 state の restore、拒否は固定検査で区別する。まだ `stepConductor` の history 更新には接続していない。`AttemptAllocator.allocate` と局所 freshness は純粋候補であり、正規 caller が使う保証も restart 越しの freshness もない。旧 `nextAttempt` 欄と reconnect の内部採番 writer は**残っている**。

実退役したのは旧 `ConductorCore.recordBatchResult` の state writer と、仮想 writer 消滅後に snapshot 保持だけで読まれていた旧 `State.sendResults` 欄。before-start の item / batchHistory / lastAttempt 保持は残し、存在しない欄の保持だけ削った。旧 `recordBatchResult` の `batchResultLedgerUpdateCorresponds`、`attemptLedgerBelow_recordBatchResult`、`recordBatchResult_preserves_historyUnique`、`ConductorRestore.recordBatchResultPreservesNextAttempt` / `recordBatchResultUnknownPreservesCompleted`、`ConductorAvailabilityChecks.recordBatchResultPreservesCanonical` は旧 state 更新を前提にしていたため退役。特に Flow result 一段との旧等式・allocator bound・completed 保持は正規側へ一般移行されていない。`Ensemble.Shared.BatchLedger.recordBatchResult` は明示 `BatchRecord` の純粋関数として保持し、`recordBatchResult_preserves_attempt_ids` / `recordBatchResult_preserves_unique_attempt_ids` 等も残る。実結果の受理・source・kind・正規 history からそれらの前提を得る証明ではない。

残存旧 `recordBatchStart` / `recordDispatchCause` / `markDispatched` の history writer、`batchHistory` / `lastAttempt` / `lastDispatchCause` / `completed`、旧 reconnect の allocator writer を退役しなければ inq16 は完了しない。正規の履歴 owner はまだ新設しておらず、旧 writer に人工 lease の実開始や未知 source を代入しない。inq17 shutdown と未分類 accept reservation の完了は未解決のまま。

検証は `formal/lean` で build 141 jobs、trace 17 tests、公理監査 `sorryAx` なし。`f20c31ea` 比の共通154件の公理は不変、6件退役・局所定理5件追加。旧結果 writer の再現は `f20c31ea` を `git archive` で隔離し `lake build --wfail` / `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean` を実行する。公理集合の一致は statement の同一性ではない。

### inq13: 旧 arrival 退役と残る items

[inq13 承認](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7541925996) により旧 `Event.arrival` と同一分岐の items pending / kind、held 先頭追加、`.flow (.accepted ...)` 観測を削除した。stutter 入口や旧値から payload / exempt / commit 成功を補う adapter は置かない。新しい item の実行受入は caller の明示 `inboxAccept` と matching `inboxAcceptResult id true` という正規二段境界であり、persist 要求だけは成功ではない。

| 旧名・前提 | 消えた結論・現状 |
|---|---|
| `Event.arrival` / `step` の arrival 分岐 | 停止しておらず ID が未登録なら一段で旧 kind / pending、非免除 held の先頭追加と accepted 観測を作る入口と writer を退役。旧 accepted を durable commit の成功と読み替えない。正規 accept は明示 payload / exempt を要求し、明示結果の前には `inboxAccepted` / item を作らない。 |
| `acceptedObservationLeavesPending` / `CoreAcceptedEventRetained` / `acceptedEventRetained` | 旧一段で accepted が観測されると同じ kind の旧 pending が直後に存在し、旧 dispatch / discard まで保たれるという主張とその述語を削除。正規 commit は kind を持たず、旧 pending の一般復元も不可能なので無条件の代替はない。 |
| `CoreNoEventLoss` / `noEventLoss` / `pendingPreservedAlongRun` | 入力に既存の旧 pending を仮定し、残存旧 event 中に対象の dispatch / discard 観測がなければ同じ旧 kind を保つ条件付き定理は残る。新規の正規 acceptance や任意旧 arrival を含む run の保証ではない。 |
| `State.items` / `markDispatched` / 旧 `discard` | 保存欄、旧 status 更新、reader は未退役。残存旧 start、discard、before-start 試作と Flow 局所定理が必要とする kind、pending / dispatched / discarded、ordered member 等は正規 item / payload / batch / tombstone から一般に復元できない。正規 metadata への取り込みか別判断が必要で、同期コピーや不足情報の捏造をしない。 |
| `State.held` / `itemEligible` | arrival 先頭追加は inq13、旧 held 欄と start / discard writer は inq15 第一段階で退役。正規 `HoldItem` 末尾 buffer と解除後選択を採用し、旧 selector / schedule 入口も退役した。 |
| `recoveryPossibleProbeStoppedStateReachable` / `recoveryPossibleProbeAfterSelectionReachable`、`selectedUnknownBeforeStartBridgeNonempty` / `selectedShutdownRestoreAndRecoveryTrace` | 空の `initialState` から旧 arrival で pending に至る到達保証は退役。明示的に旧 item を入れた人工 `recoveryPossibleProbeSeed` からの旧 schedule / shutdown に範囲を限定し `...ReachableFromSeed` と改名した後、旧 schedule の退役とともに到達定理も除去。仮想 restore 依存の `...NonemptyFromSeed` / `...TraceFromSeed` は inq14 で退役。accept / commit からの到達を示さない。同じ名前の `recoveryPossibleProbeStoppedStateFacts` 等は人工 lease に対する事実であり、初期到達の保証ではない。 |
| `mixedTraceAfterInput` / `mixedTraceAfterWorker` / `mixedTraceAfterInitialSchedule` / `mixedTraceAfterInitialStart` と selection fixture | 旧 arrival で作る未使用の mixed trace 定義を除去。旧 kind / status 一般観測、初期 state からの旧 mixed trace や Flow / runtime 対応は未代替。既存の別の明示 metadata に基づく recovery 局所定理は維持。 |

`ContractChecks.lean` の `payloadAccept` / `payloadCommit` は具体的な ID 11、payload 23、exempt false、外部からの true 結果による部分観測。要求時に persist action が生じ、item / accepted は空、matching true で item / payload / accepted が生じる。false・別 ID・重複結果では accepted が出ない。これは実際の永続成功や旧 kind への対応ではない。

正規 `inboxAcceptUnclassified` は別途残る **persist 要求のみ** の既存 API で、分類済み `inboxAcceptResult` はその reservation を commit せず item / `inboxAccepted` を生じない。同 ID の classified accept 要求も既知 ID として抑止される。未分類予約と正常完了の接続・後続処理は未確立で、この変更で分類や結果を補っていない。純粋な `knownInboxItemId` の重複判定や restore 情報候補は実行成功ではない。正規 hold は caller 実入力による有限例であり、旧 ID-only state からの移行を主張しない。

公理監査（`7777039e` → 現行）は `sorryAx` なし、共通 197 件中 196 件不変、`recoveryPossibleProbeStoppedStateFacts` は `[propext]` から `[propext, Quot.sound]` に増加。旧名 6 件を監査から除き、人工 seed へ限定した改名 4 件を追加。公理集合比較は statement の同一性ではない。退役前の保証は `git archive 7777039e formal/lean | tar -x -C <temp>` で隔離し、`formal/lean` で `lake build --wfail` と `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean` を実行して再現できる。

### inq14: 仮想 restore の退役と before-start の分離

[inq14 承認](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7541937456) により、未観測開始・unknown result・operator resend gate を作る `restoreSelectedUnknown`、private gate helper、`RestoredGeneration` / `RestoreRel` と依存定理・witness を現行から除去した。旧保証の前提・結論・保持部分と退役前 commit `e89b5640` による再現手順は [historical/RestoreInvariant1127.md](../../historical/RestoreInvariant1127.md) に記録する。旧全 `State` / `step` は歴史モジュールへ移さない。

`ConductorRestoreCandidates.lean` の分類・identity / key・一時計上候補・selection 候補と純粋定理は維持し、旧 `State` 全体を必要としない。正規 `InboxPayload.lean` の `recoveryStartCandidate` は実入力 notice を保持し、候補構築は正規 step の受理を意味しない。正規 `inboxRestore` は実入力 batch / notice / count を使い、旧 snapshot からの変換は未確立。key 補正候補を live ledger に適用しない。

`restoreSelectedUnknownBeforeStart` と再 snapshot 試作は仮想 start / result / gate を作らず、旧 active / stopped を更新する比較 state であり純粋 helper や実復元の成功ではない。item / history / identity、開始未観測、before-start の正規 availability / budget / hold 保持、整合 snapshot の局所性質は別に追跡する。旧 `sendResults` の保存欄と before-start の当該保持部分、旧 `recordBatchResult` は inq16 の一部で退役した。`recordBatchStart` / `markDispatched` は旧 `sendStarted` に残る。owner / 接続を決めず結果・source・開始を生成しない。

公理監査は `e89b5640` → 現行で共通 182 件すべて不変、旧名 19 件を除き before-start に限定した 3 件を追加（追加 3 件は公理なし）。`sorryAx` なし。これは statement の同一性や正規実行との同値ではない。

### inq-8: attention 一欄化と旧保証の限定

`State.attention` / `attentionAttemptId` の旧保存欄を除去し、`canonical.attentionAttempt` のみを所有する。初期化、旧 confirmation、restore 試作はこの Option を更新し、record helper は正規欄を保持する。inq-8 移管時は旧 matching started result も更新したが、その後 [inq-9](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7538826109) で旧 result 入口ごと除去した。正規 result step を旧 step から重ねて実行しない。

| 旧名 | 消える範囲・根拠／限定後の主張 |
|---|---|
| `State.attention` / `State.attentionAttemptId` / `projectState` | 任意旧 state の `(true, none)` と `(false, some id)` は表現できなくなる。旧 initial と全 event からの有限到達では整合することを下記の旧 revision 証明で確認したが、任意旧 state や runtime 到達性は証明していない。新 state は `attention = attentionAttemptId.isSome` を型から導出する。 |
| `recoveryConfirmationWithoutAttentionIsNoop` | 旧 ID が none・Bool が true という不整合 state の範囲を失う。新 state では none のとき Bool も false、confirmation の no-op は保持。 |
| `omittedRecoveryConfirmationClearsAttention` / `matchingRecoveryConfirmationClearsAttention` | 旧 ID が some・Bool が false という不整合 state の範囲を失う。新 state で対象を `none` にする結論を `State.withAttentionAttempt` で記述し、他の欄と旧 guard を保持。 |
| `staleRecoveryConfirmationIsNoop` / `recoveryConfirmationDuringActiveLeaseIsNoop` | 不整合 state を除いた新 state に対して、旧 no-op の主張を保持。 |
| `selectionEligible` / `singletonSelectionProjectsEligible` / `selectionMemberProjectsEligible` | inq-8 では旧不整合 state を除いた条件付き保証として保持したが、後に旧 selector / schedule の退役とともにこれらの定理も退役。 |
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

旧 `Event.sendResult`、`step` の全分岐（lease 解放、attention、stop gate、`sendResults`、`recordBatchResult` 呼出しと通知・ack action）と未使用 `Action.persistDeliveryAck` を削除した。stutter 入口は残さず、正規 normal / inbox result は正規 `stepConductor` だけに入力する。旧 active と正規 lease は別であり、旧 active から lease、未観測 start、preflight、kind、source や採番を作らない。

| 旧保証・fixture | 分類と現状 |
|---|---|
| `matchingStartedResultAttention`、開始前・stale result guard | **局所**: `normalMatchingUnknownAttention` は matching 正規 lease と明示的な確認要否の下で attention 設定・解放を証明。`ContractChecks` の normal request → start → result / confirmation と early・stale 固定例は別の正規経路。旧未分類との同値ではない。 |
| `batchSendResultCorresponds` | **明示情報付き部分対応**: `batchResultLedgerUpdateCorresponds` は既存 record・member の kind / 状態・直近 started attempt・履歴一意性を前提に ledger helper の結果と Flow 一段を対応させる。正規 result と旧 ledger の接続、記録の実行、Flow 全体は未証明。 |
| `activeSendLeasePreservedOrReleased`、`activeSendLeasePreservedWhenNoResult`、`sendResultBeforeMatchingStartIsStutter`、`staleSendResultAfterRestoreIsStutter` | **移せない旧無条件保証**: 旧 result の解放・stutter は削除。`activeSendLeasePreserved` と `activeSendLeasePreservedAlongRun` は縮小された旧 event 列の保持のみを示す。正規 matching normal result は開始前でも受理する。 |
| `coreBatchAttemptInvariant` / `coreBatchHistoryInvariant`、prefix / reachable、`CoreNoEventLoss`、`conditionalCoreEventualDispatch` | invariant・旧 pending の有限保持は schedule を除いた残存 event で保持。初期到達から旧 send lease は生成されない。旧 schedule 公平性を要する `conditionalCoreEventualDispatch` は退役し、正規進行性は未代替。 |
| `mixedBatchRecoveryTrace`、`thresholdUnknownTraceA2B0`、`thresholdConfirmationKeepsSharedGate`、`belowThresholdUnknownIsOnlyLifecycleAttention`、`afterRecoveryUnknownCarriesAttentionAttempt` | **除去・未代替**: 旧 unknown が作る mixed recovery / 閾値・attention 到達 trace。正規 vertical initial unknown、別途 restore を入力する recovery / resend の固定例はこれらの到達性を代替しない。 |
| `staleRecoveryConfirmationKeepsCurrentAttention`、`matchingRecoveryConfirmationKeepsSharedGate`、`recoveryConfirmationIsCorrelatedInCoreRun`、`reachableStaleConfirmationIsNoop`、`reachableMatchingConfirmationKeepsRetryGate`、`retryExhaustedConfirmationTraceIsReachable` | **除去・未代替**: 旧結果後の confirmation・gate trace。確認単体の旧局所定理は残るが、正規と旧 gate の全体対応はない。 |
| `reachableAckCommitReleasesOnlyOwnedGates`、`operatorResendThenAckPending`、`ackCommitReleasesSharedGateForB`、`ackCommitThenSchedulesB`、`ackRetryThenCommittedRelease`、`ackCommitThenSchedulesBIsMainCoreRun`、`anotherGateBlocksResendUntilCommittedDiscard`、`reachableDiscardCommitReleasesOnlyOwnedGate` | **旧到達 trace と旧 gate 局所等式は除去**。正規 accept → select → preflight → start → invoked → completed → 明示 ack 失敗 → 成功の有限例は、旧 trace の再現・到達可能性を示さない。 |

旧 `sendResults` 欄と `recordBatchResult` helper はその後退役したが、`batchHistory` / `completed` 等と `recordBatchStart` は残る。budget は下記のとおり正規 ledger に集約済み。旧 active metadata・items・allocator と旧 start、正規 gate の旧 reader が残る。gate 受理は inq10 で正規入口に限定した。arrival は inq13 で退役し、shutdown 規則は未裁定。正規 inbox は完全な logical attempt 履歴、kind、source attempt を持たず、正規 state と旧欄の整合も仮定しない。有限検査は runtime 到達性、一般 TS / Lean 同値、Flow refinement ではない。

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
| `State.withStopGates` とその往復定理 | 共通の旧 setter を除去。`StopGate.list_roundtrip` / `canonicalList_roundtrip` は任意列の順序・重複を含む可逆変換を維持。`State.stopGates` は純粋読取りとして残り、旧 selector は退役した。 |
| `otherEventsPreserveCanonicalExceptAttentionGatesAndDiscard` と旧 `CoreRun` 定理 | gate event を含まない残存旧 `Event` のみの定理。started 移管で前者は `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に限定。正規 `inboxEvent` が batch / item / gate を変える場合の非更新性ではない。 |
| `reachableAckCommitReleasesOnlyOwnedGates`、`ackCommitThenSchedulesBIsMainCoreRun`、`anotherGateBlocksResendUntilCommittedDiscard`、`reachableDiscardCommitReleasesOnlyOwnedGate` 等 | inq-9 で除去した旧 result → gate → schedule の到達 trace は引き続き未代替。今回の固定正規例は旧 schedule への接続や一般 refinement の証明ではない。 |

`ConductorGateTrace.lean` と `ContractChecks.lean` の固定例は、明示的な accept 結果 → select → 外部 preflight 結果から size gate、正規 membership を使う discard と結果、別経路の start → invoked → completed → 外部 ack 失敗 / 成功を検査する。欠けた batch・不適切 phase・不一致 discard 結果の拒否も検査する。これらは入力した外部結果を Lean が消費する有限例で、外部 I/O の実成功、runtime 到達性や一般 TS / Lean 同値ではない。

移行前の独立 gate / discard 欄と正規欄の異なる組、また移管後の正規 batch 不在でも旧 event だけで gate を作る実行は表せない。これは inq10 による旧保証の喪失であり、任意の既存 `ConductorState` が整合していることの証明ではない。旧 `selectionEligible` と schedule は退役し、旧 items / active は正規 batch / lease / membership と接続されていない。`restoreSelectedUnknown` の仮想開始・結果・gate は inq14 で退役し、正規 event の実行入口や実開始の証拠にしない。正規 `inboxRestore` と候補との対応、shutdown は未裁定のまま。arrival / commit は inq13 で裁定済み。

### inq11 / inq12: finite ledger と計上・受理境界

[inq11](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7539879181) で `canonical.inbox.budget` を batch 独立の唯一の live count owner とし、[inq12](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7541859607) で正規の計上・受理を最終基準に採用した。ledger は有限 list で、`budgetLookup` は最初の一致、未登録は 0、`budgetSet` は対象 ID の重複を除いて設定する。旧 total function や正規 `Batch.units` の別保存はない。batch 不在 ID の値は明示 select / restore 等の対象にならない限り保持される。

| 旧名・保証 | inq12 の変更と残る範囲 |
|---|---|
| `recordAutomaticBudgetUnit`、`recordAutomaticBudgetUnit_incrementsSelectedBatch` / `preservesOtherBatch` / `recordAutomaticBudgetUnitPreservesNextAttempt` | 旧 matching start の writer と定理を削除。旧 start は実際には計上しない。旧 marker・logical record・ordered dispatch / tag は残り、正規 invoked も二重実行しない。 |
| `automaticSelectionRejectedAtBudgetThreshold` | 旧 `selectionEligible` の独立 `< 3` 判定と定理を削除。旧 schedule 自体も後に退役し、count 3 の旧受理は現行に残らない。正規 phase / gate / batch に基づく実行受理と同一視しない。旧 Flow 局所定理・invariant は縮小された旧 event のみ。 |
| `restoreSelectedUnknownUsesBatchBudget`、`restoreRelUsesOncePerAttemptBudget`、`restoreSelectedUnknownDoesNotDoubleChargeMarkedAttempt`、`restoreSelectedUnknownChargesOnlyItsBatch` | key 補正 count の live set・key 更新と旧保証を削除。before-start は snapshot core の ledger と入力 keys をそのまま保ち、仮想 restore は inq14 で退役。入力 snapshot count と core count が異なれば前者は live に適用されない。実入力の正規 restore に置換したとは主張しない。 |
| `restoreSelectedUnknownBeforeStartPreservesBudgetKeysConsistent` / `restoreSelectedUnknownBeforeStartMarksBudgetKey` | 入力 count / key の整合が live count に伝わる保証、当該 key の新規記録を削除。`chargeUnknownAttemptOnce` とその idempotent・key・整合定理は純粋な旧候補として保持し、正規 ledger 適用を意味しない。 |
| `restoreSelectedUnknownBeforeStartAgainPreservesBudget` | `restoreSelectedUnknownBeforeStartAgainPreservesLedgerView` は bridge が既に持つ core count / keys の保持と identity のみを述べる。元の snapshot count に対する保守的計上や実復元の保証ではない。 |
| `restoreSelectedUnknownOperatorResendKeepsRetryGate` | inq14 により仮想 gate writer と保証を退役。正規 phase / gate の実行受理として扱わない。 |
| `RestoreRel` / `restoreRelRecoverySelectionEligible` / `restoreRelConditionalRecoveryPathExists` / `selectedShutdownRestoreAndRecoveryTraceFromSeed` | inq12 による旧補正削除後、inq14 で仮想 relation と path / witness を退役。正規受理や到達性の代替ではない。 |
| `restoreSelectedUnknownPreservesOtherBatchBudget`、`recordAutomaticBudgetUnitPreservesCanonicalExceptBudget`、`otherEventsPreserveCanonicalExceptAttentionGatesDiscardMarkerAndBudget` | 旧 budget writer の削除により、`legacyStepPreservesBudget` は全残存旧 event、`beforeStartPreservesBudget` は before-start 試作の ledger 全体保持を示す。旧 canonical 保持は `otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に強化。いずれも正規 event の非変更性ではない。 |
| 正規 select / start / invoked / unknown / restore | 新規 select は同 ID の既存 count を 0 に初期化し、旧 reader にも見える。start は +0、matching 未 invoked の initial / recovery invoked は +1、explicit は +0。未 invoked unknown は非 explicit +1、invoked 後または explicit は +0。restore は caller 実入力 count を対象 ID に set し、対象外 ledger を保持。重複 batch ID は全 state / effects no-op（`restoreDuplicateIdsNoop` / `inboxRestoreDuplicateIdsNoop`）。 |
| 有限表現 | `budgetLookup_of_finite_support` は有限 support の旧関数の読値表現、`budgetLookup_unregistered` は全新 state の有限 support、`finiteUpdateCorrespondence` は一致する初期読値と同じ有限 set 列の読値対応を示す。無限非零の旧任意 function、旧・正規で異なる同 ID 値の独立保持、実行全体の refinement は含まれない。 |

固定例は人工 lease に対する旧 matching start で count 3 を保持し、別の合成 ledger 1 は正規 select で 0、実入力 restore count 2 は recovery invoked で 3 となり重複 invoked は増加しないことを検査する。異なる snapshot count 8 / live count 2 の例は純粋補正候補 9 と、before-start の live 2 / keys 不変を分ける。仮想 gate 固定例は inq14 で退役。正規側は別の実入力を明示し、旧 metadata から正規 attempt・source・開始や成功を生成しない。固定入力の局所観測であって runtime 到達性や一般同値ではない。

公理監査は `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean`、`sorryAx` なし。`26940466` → `7777039e` は共通 199 件中 195 件不変、4 件で `propext` が消えた（`beforeStartAgainPreservesAttention`、`beforeStartRestorePreservesAttention`、`restoreSelectedUnknownBeforeStartPreservesIdentity`、`selectedUnknownBeforeStartCannotFlowRestartRecovery`）。旧名 14 件が監査から外れ、新名 4 件を追加（うち保持性の旧名変更 2 件）。これは証明の公理集合の比較であり、statement の同一性を意味しない。過去の `d0bc7904` → `d4b6f72b` は共通 204 件中 202 件不変、reviewer の `2a72b1ad` → `d4b6f72b` 全区間は共通 195 件中 6 件差で、比較基点が異なる。旧保証の再現は上記の隔離した `2dad51f3` を使う。

### started marker の構造移管（実行受理は未統合）

旧 `State.active` の保存欄を `activeMetadata` に置換し、send の attempt / selection または reconnect attempt だけを残す。旧 `Active` は読み取り view であって保存欄ではない。send view の started Bool は `canonical.unrepresentedStarted == some attempt` で導出する。旧 reconnect は元から started Bool を持たない。正規 `ConductorState.started` は実在する inbox lease と invoked attempt を優先するため、旧 view はそれを直接読まない。

| 旧名・保証 | 移管・残る範囲 |
|---|---|
| `State.active` / 旧 `.send attempt selection started` | metadata と正規 marker から旧 view を構成。`State.active_fields` / `active_constructed` は局所的な reader の簡約を支える。selection の順序・batch・cause・source は未移行 metadata に保持し、正規 lease と同期しない。 |
| 旧 schedule / matching `sendStarted` | schedule は退役。明示済み旧 lease に対する matching 未開始 start は logical record / ordered dispatch・tag を保ち、marker を `some attempt` にする。stale / 二重 start は変更しない。正規 inbox invoked を実行せず、lease・batch・phase・外部成功は生成しない。 |
| `matchingSendStartedCarriesSelectionTags`、関連 prefix / Flow 局所定理 | 明示された旧 lease 等を前提とする局所定理は維持。旧 schedule 起点の reachable 対応と macro interval は退役し、正規 lease / invoked や runtime 到達性との同値は未証明。 |
| `otherEventsPreserveCanonicalExceptAttentionGatesAndDiscard` | 旧 matching start が正規 marker を更新するので、`otherEventsPreserveCanonicalExceptAttentionGatesDiscardAndMarker` に限定。availability / hold の個別保持は継続。移行容器で独立していた旧 Bool と marker の組は表せないが、これは原草案や runtime の反例ではない。 |
| `restoreSelectedUnknownBeforeStart` / `restoreSelectedUnknown` | before-start は旧 metadata を `none` にし marker を保持。仮想 `recordBatchStart` を呼ぶ後者は inq14 で退役し、正規 lease / phase と未接続。 |

`ConductorAvailabilityChecks.lean` は人工の未開始 lease seed からの matching start の marker・dispatch と stale / 重複 start、別に正規 accept → select → preflight → start → invoked した lease を検査する。後者の正規 state と前者の旧 metadata を組み合わせた移行容器では、正規 `started = some 99` が inbox invoked を優先しても、旧 marker が `none` なら旧 send 0 は未開始、旧 matching start 後の marker `some 0` なら開始済みとなり、正規 `started` は引き続き `some 99` で inbox 全体が変わらず、旧 start は budget を増やさない。この合成例は runtime trace ではなく、旧・正規の lease / phase 整合を示さない。

### 残る移行（#1127 は継続）

更新責務ごとに旧 writer・保存欄・reader・依存証明を一緒に退役し、別の未移行情報は必要な間だけ残す。同じ情報を二重保存・同期しない。以下は依存関係の一覧であり、三段階をそれぞれ一括で切り替える指示ではない。

| 順 | 対象宣言・ファイルと除去する重複 | 決まっていること・次に確認すること |
|---|---|---|
| 1 | `ToBe/ConductorCore.lean` の `activeMetadata` / items 等と、それらの旧 writer・reader を `formal/Send.lean` の正規 state / step へ統合する。availability / hold flag / attention / gate / pending discard の保存と旧 result / gate 入口は上記のとおり移行済み。 | inq-2 / inq-3 を適用し、select → **外部** preflight → start → invoked → result とする。各単位の不可分な writer を確認し、正規 state の gate・lease と旧 hold の射影、非 inbox / reconnect も含めて最終的に旧 state / reducer を削除する。 |
| 2 | 草案の `items` / `lastAttempt` / `completed` / `batchHistory` / `nextAttempt`、`recordBatchStart` と allocator / ledger invariant を統合する。対象は `formal/InboxBudget.lean`・`formal/Send.lean`・`Ensemble/Shared/BatchLedger.lean`。 | 正規 state は完全台帳を持たない。後述の kind / source / 採番の根拠を評価し、正規 state を正本にして導出できる値・外部前提を分ける。旧定理の保証範囲が inq-2 / 3 を超えて失われる場合は黙って前提を追加せず判断を求める。 |
| 3 | Flow 射影と対応・prefix・reachable・progress 定理を `Ensemble/Bridges/` へ移し、`ConductorRestore.lean`・`ConductorGateTrace.lean` の参照と `ConductorCoreAxioms.lean` を更新する。 | 下部は Flow を import しない。未観測開始や #1128 を先取りしない。旧名・旧主張・限定理由・新定理の公理を照合し、trace / fixture / 文書・索引を再検査する。 |

**不足情報（上の承認済み保証喪失とは別）**:

1. `ItemKind` と通常 send の ordered membership / batch ID は現行境界で一律に与えられない。`InboxBudget.Item.exempt` は kind 全種ではなく、通常 `sendRequested` は opaque payload と attempt だけ。実行層からの対応根拠を確認し、与えられない情報は中間の明示的条件・未接続として扱う。
2. recovery の source attempt と先行履歴は `InboxBudget.Restored` にない。一方 `batchRecoverySelectionEligible` と reachable recovery / resend 定理は同一 source・全 member の旧状態を要求する。未観測の開始や source を捏造せず、既観測の情報と restore caller の証拠を分ける。
3. attempt ID は正規 step の caller 入力であり、旧 `nextAttempt` の単調採番・freshness は自動的には導けない。実行層 allocator の契約と ID 対応を確認し、仮定・証明・保証できない範囲を区別する。

[独立 review の R1](https://github.com/otolab/agents-ensemble/pull/1138#issuecomment-7537499082) と [採用判断](https://github.com/otolab/agents-ensemble/pull/1138#issuecomment-7537508808) に従い、旧 logical batch 履歴・対応定理の置換につながる見込みの薄い観測 episode と初回 Flow 射影は checkpoint から除去した。#1128 は #1127 の統合完了まで待機する。

## 草案が置くもの

再設計案と性質の証明。ADR 0092 の方針では移行期の資産であり、得られた定義・trace・論点は下部の契約と中間の対応表の材料として使う。`ConductorCore.lean` は #896 と ADR 0088 / 0091 の境界に沿う reducer 草案を置き、旧 selection event は退役、人工または入力済み lease に対する `sendStarted` は残る。batch ID・ordered membership・source attempt を ledger に保持し、通常送信、process-restart recovery、operator resend、結果記録を Flow の batch transition に局所対応させる。ADR 0091 の budget は logical batch ごとに分け、batch 間で計数を混ぜない。旧 result を通る混在 batch の有限 trace は入口の退役に伴って除去した。明示 reconnect、batch 開始時の観測・状態対応、開始前 prefix の item 保持、中間 event をまたぐ active send lease の有限保持も扱う。`ConductorGateTrace.lean` は正規 inbox の固定 gate 経路を検査し、残存旧 event の有限 run を証明する。旧 gate projection と旧結果から gate を作る有限 trace は除去済み。`ConductorRestore.lean` は開始未観測 snapshot の局所試作だけを置き、仮想 `RestoreRel` と recovery path は inq14 で退役した。durable store の実装・marker 保存、旧 provider の停止、外部 send や副作用、世代をまたぐ全 trace refinement は主張しない。

## conductor core と Flow 性質の対応

`ConductorCore.State` は process 内の reducer state であり、ADR 0088 の durable inbox、process restart / restore、保存成功や fsync をモデル化しない。有限 `CoreRun` 上の保持性は process 再起動後の保持を意味しない。実行層が action を実行し、その結果 event を core に返すことも Lean core の保証範囲外である。

| `Flow.Spec` の性質 | conductor core との関係 | 現在の状態 |
|---|---|---|
| `ReleaseIndependent` | 残存旧 `recoveryContinue` / `reconnect` に限定した射影を `CoreReleaseIndependent` として述べる。旧 hold 入口は退役し、operator 専用操作も含めない。 | `releaseIndependent` はこの限定 domain を証明。Flow の全解除操作ではない。 |
| `ScheduledDispatches` | 正規 held selection、inbox select、preflight、start と外部 invocation は別段階。 | 旧 schedule 起点の到達・完了 interval 定理は退役。明示済み旧 lease・ordered member・freshness 等を前提とする `scheduledBatchSendStartedCorresponds` と有限 prefix の局所保持は残るが、正規 state から前提は導いておらず、全 trace 対応は未証明。 |
| `NoEventLoss` / `AcceptedEventRetained` | 旧 core-local 有限 trace の既存 pending に限定。 | `noEventLoss` と `pendingPreservedByTransition` / `pendingPreservedAlongRun` は残存旧 event に限り成立。旧 arrival 後の `acceptedEventRetained` は inq13 で退役。正規 accept / commit や durable restore、最終配信は含めない。 |
| `ReconnectRestoresAvailability` | 明示 `/reconnect` は lease settle、自動 reconnect は進行中 send の callback として core の別 event にする。 | `projectedReconnectTransition` が定める Flow 関係上で性質を証明済み。射影を全 event について場合分けし、成功 Flow event の生成元を現行 lease に一致する明示 settle に限定した。stale 明示結果は reducer の state / effect を保つ `staleReconnectResultIsStutter` としてモデル化する。TS の `settleReconnect` は stale lease で例外を投げるため、その例外自体は core に含めない。自動 callback は Flow event に射影しない一方、availability を変える独立の局所遷移として別途証明した。したがって callback を state stutter や全 trace refinement とは扱わない。 |
| `ReconnectResumes` / `HoldExemptDelivered` | Flow は無限 execution、継続 eligibility、scheduler 弱公平性を前提とする。 | 旧 selection 弱公平性と `conditionalCoreEventualDispatch` は入口と退役。人工未開始 lease からの tick suffix は局所例として残るが、到達性・正規 fairness・外部配送を示さない。 |
| `RecoveryPossible` | 全 reachable pending state に許可された recovery event の有限経路を求める。 | 旧仮想 `RestoreRel` と条件付き path は inq14 で退役。before-start は Flow の restart recovery 要件を満たさない局所性質を示すが、正規 restore・全域 `RecoveryPossible` の証明ではない。shutdown / restore の Flow event、外部応答、未選択や他 batch の条件は未接続。 |
| `NoAutomaticInputReplay` / `ObservationConsistent` / `BatchRecoveryObservationConsistent` | process-restart recovery と operator resend の全 member・source に関する性質。 | 旧 selector guard とその reachable 定理は退役。`recoveryBatchSendStartedCorresponds` / `operatorResendBatchSendStartedCorresponds` は明示された source、record、ordered members、kind / status、freshness と旧 lease の条件付き局所対応として保持。これらを正規 state から導く接続、一般 trace refinement は未証明。 |
| `ResumeWatchPreservesReportHold`、report / conversation hold 専用の `ReleaseIndependent` | operator-agent / operator core の状態と操作を対象にする。 | #897 の conductor core の範囲外。 |

停止 trace と進行性の前提は別である。`matchingSendStartedAfterShutdown` は人工または入力済み未開始 lease について、旧 shutdown 後も matching start を受理する局所事実であり、実開始・正規 shutdown mode を保証しない。旧 `scheduleRejectedWhileStopped` と旧 selection 公平性定理は入口の退役に伴って除去した。

ADR 0091 は accepted であり、結果不明の自動 invocation を保守的に一単位として数え、同じ logical batch の3単位を hard cap ではなく自動 retry を抑える閾値とする。Lean の counter は有限な batch ID 別 ledger であり、別 batch の計数は共有しない。閾値の停止は counter とは別の共有 gate の判断である。Lean の `DispatchCause` / tag は呼び出し元が与える分類で、budget の到達が実際に確認されたこと、durable marker、provider invocation や外部副作用を証明しない。process 再起動後に旧 provider 処理が残っている可能性も、この core から排除しない。

旧 shutdown は `stopped` を立て既存 active lease を残す。旧 schedule は退役し、正規 shutdown の判断をこの変更で変えない。未開始 lease の明示入力について、残存旧回復 event の有限列では lease / pending が維持され Flow `Eligible` に届かない（`pendingUnderUnstartedLeasePreservedAlongRecoveryRun`、`pendingUnderUnstartedLeaseCannotBecomeFlowEligible`）。`recoveryPossibleProbeAfterSelectionHasNoCoreRecoveryPath` は人工 lease seed の局所例であり、初期状態・正規 accept / select / start からの到達を示さない。Flow `RecoveryPossible` 自体の反例ではない。

旧 `RestoreRel` が扱っていた selected-unknown の仮想復元と条件付き recovery path は inq14 で退役した。前提・結論・未代替範囲は [歴史資料](../../historical/RestoreInvariant1127.md) を参照。before-start の実在情報だけからは現行 Flow の restart recovery に必要な dispatched 状態と unknown history が得られず、正規 restore / 全域 `RecoveryPossible` は未接続である。

### `sendStarted` 未観測の unknown 候補と再計上

退役した具体 witness は人工 pending seed `worker 7` → `schedule(batch 7, members [7], attempt 0) / startSend action → shutdown → selectedUnknown snapshot → 仮想 restore` である。旧空 initial や正規 accept / commit からの到達ではない。停止時点で item 7 は `pending`、batch history は空、active lease は `.send 0` の未開始状態であり、Flow dispatch 観測はない。snapshot は invocation の可能性を排除できないが、元 generation に `sendStarted` 観測はない。

| 観点 | core 内部 `unknown-before-start` | event を発生させない世代間 bridge |
|---|---|---|
| 状態の置き場 | core reducer 自体に未知状態や遷移を追加する案は未実装。Lean には別 wrapper の `SelectedUnknownBeforeStartBridge` を試作し、元 generation・batch・ordered members・attempt identity と分類／観測／budget metadata を分けて置いた。 | `restoreSelectedUnknownBeforeStart` として試作した。core reducer event / Flow event を作らず、世代間 metadata に同じ identity と unknown 分類を保持する。runtime owner・保存方式は未決。 |
| item / batch ledger | `pending` を保つなら dispatched へは変えず、既存 batch ledger に実開始・unknown result を追記できない。 | 試作は pending item、batch history、`lastAttempt` を維持する。旧 `sendResults` 欄は退役済み。新 generation の active lease と stopped flag だけを外し、実際の開始・unknown result を記録しない。 |
| Flow state / observation | `projectState` では active send lease を解除すると lease が変わる。restore は Flow event ではないため、その変化を表す event / observation がなく、完全な state 対応にならない。 | bridge も完全な Flow state を一段で対応できない。item / attempt / batch-history の内容だけを射影すれば保てるが、その部分射影は lifecycle `Eligible` を含む state relation ではない。 |
| 次の retry tag | 既存 `.restartRecovery` eligibility は batch ledger の `LastUnknownBatchAttempt` と dispatched member を要求する。どちらもないので tag をそのまま使えない。`.scheduled` を使えば初回 send と区別できず、restart notice と元 batch recovery の Flow 契約を保てない。 | core 外に不確定情報を置いても同じ Flow blocker が残る。新しい recovery event / ledger 規則か、既存の意味を選び直す必要がある。 |
| budget / 再 restore | 純粋な `chargeUnknownAttemptOnce` は与えられた count / key に対して重複加算しない候補を計算する。 | 旧 bridge と再 snapshot は core の count / 入力 keys を変更しない。候補の計算は正規 restore の count や再計上防止の実行保証ではない。`RetryBudgetLedger.KeysConsistent` は一意性・batch 所属・count coverage の局所条件。永続化や TS caller の保証ではない。 |

before-start bridge は任意 snapshot の item lookup・batch history・`lastAttempt` の保持、identity と key、再 snapshot の key / count 不変を局所的に示す。以前の仮想 `RestoreRel` を使う人工 seed witness は inq14 で退役した。永続化や再計上防止の実行保証ではない。

Flow 接続は成立していない。bridge の batch history は空、item は pending、`lastAttempt` は開始前の値のままなので、現行 `BatchRecoveryStep.batchRecoverySendStarted` の source unknown と全 member dispatched guard を満たさない。`selectedUnknownBeforeStartCannotFlowRestartRecovery` はこの no-history 条件から restart event が出せないことを示す。代わりに初回 `.batchSendStarted` / singleton `.schedule` を使えば初回 send として記録され、process restart notice と recovery origin を表せないため採用していない。旧 `restoreSelectedUnknown` の仮想 dispatched 試作は inq14 で退役した。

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

この計数・gate 修正は Flow / dispatch 意味を直さない。実 `sendStarted` observation がない状態から `recordBatchStart` で item を dispatched にした仮想復元は inq14 で退役し、Flow 対応は未解決のままである。`UnknownAttemptKey` が同じ論理 attempt の二重計上を防いでも、この state / observation の差は解消しない。`chargeUnknownAttemptOnce_idempotent` は key と counter が次の snapshot で一貫して保存される場合のモデル性質であり、snapshot producer、durable marker、restore caller の正しさは証明しない。

Flow の `.batchRecoverySendStarted` は直近 unknown batch attempt と、全 member が既に dispatched であることを要求する。`ObservationConsistent` / `BatchRecoveryObservationConsistent` も batch start / recovery の event、状態変更、member coverage を対応づける。従って、pending を保ったまま開始前 unknown を既存 recovery tag に接続する局所証明は現行 Flow から導けない。これを接続するには、unknown-before-start の意味を追加する Flow event / state rule、または selection を新規初回扱いする意味変更が要る。いずれもこの試作で選ばない。`NoAutomaticInputReplay` の operator-input ID 条件と mixed batch 全体の recovery 一貫性を同一視しない。

旧条件付き post-restore path と旧 selection guard は退役した。正規 recovery / resend は正規 batch / phase / gate と実入力を使い、旧 source / kind / ordered history の一般対応は未接続。Flow に restore transition がなく、全域 `RecoveryPossible` は未証明である。

旧 core の batch 開始対応は、人工または明示された旧 lease・member・source・freshness を前提とする局所定理であり、正規受理からの到達性ではない。旧 schedule 起点の reachable 対応と条件付き進行性は退役した。旧 state を更新する result helper とその Flow 対応も inq16 の一部で退役し、`Ensemble.Shared.BatchLedger.recordBatchResult` の入力付き純粋定理は残す。旧 `mixedBatchRecoveryTrace` と旧 result event は退役済み。全 trace の Flow refinement、外部送信結果、永続化・process 再開や副作用の重複は検証していない。

旧 batch schedule と singleton Flow `.schedule id` の関係には concrete prefix と atomic 観測の差があった。旧 schedule は退役しており、以下は旧案の履歴分析であり現行 transition の証明ではない。

一方、この障害だけから弱シミュレーション全般が不可能とは言えない。通常の初回 batch の2 member を仮に `a` / `b` とすると、Flow helper state を `f0=(a,b pending, lease none)`、`f1=(a dispatched, b pending, lease none)`、`f2=(a,b dispatched, lastAttempt は共に q, lease send q)` と置ける。`f0 → f1` と `f1 → f2` をそれぞれ `.schedule a` / `.schedule b` とし、各段で対象を pending から dispatched にして同じ q の観測を出せば、generic `ObservationConsistent` は各段で成立し、各 schedule 前の対象も `Eligible` にできる。ただし `f1` は対応する concrete core prefix のない仮想 state であり、core の active lease は helper 内に別途保持しなければならない。Flow lease を最初の singleton 後に `.send q` とすると、`b` は `LifecycleReady` でなくなり次の `.schedule b` は `Eligible` でない。従ってこの案には、完全な membership・cursor・共通 attempt・隠れた core lease を持つ有限 macro、macro 内の外部干渉禁止またはその個別モデル化、macro 完了時の endpoint state と連結 observation の原子的な照合が要る。helper prefix を concrete prefix と一対一対応させるものではなく、独立した macro relation と非空の `.schedule` witness を示す必要がある。

この初回送信案を mixed recovery にそのまま広げることはできない。recovery 前の `a` / `b` は共に `.dispatched` である。`.schedule id` の dispatch observation は `ObservationConsistent` の通常枝（pre-state が pending）に入らず、例外枝も `.restartRecoveryDispatch` / `.operatorResend` を event とし、さらに operator input に限定される。特に worker `b` はこの単一 ID 例外を使えない。recovery の正本 `BatchRecoveryObservationConsistent` は `.batchRecoverySendStarted` 一遷移について記録済み member 全件の coverage と state を要求するため、singleton schedule の列そのものでは満たさない。helper の途中に状態を pending へ戻す案も、現行の `ObservationConsistent` が許す遷移ではない。別の補助 relation から既存の atomic recovery step への macro 定理が成立するかは未証明で、現行 Flow contract を満たしたことにはまだできない。

`BatchRecoveryStep` は `Transition` の parameterized relation であり、通常 / recovery batch event の一段遷移を持つ一方、`.schedule id` の constructor はない。その relation を直接渡した `ScheduledDispatches` は schedule step が存在しないため空虚になり得る。これは実際の conductor batch が同性質を満たす証明ではない。`projectBatchInputEvent` も operator input 一 ID ごとの局所射影で、worker を含む batch 全体の trace relation ではない。

明示された旧未開始 lease からの有限 prefix については `unstartedLeasePrefixPreservesSelectedItemAndAttemptView` が条件付き保持を示す。旧 schedule 起点の `scheduledBatchMembersRetainedAcrossPrefix`、`scheduleDoesNotDispatch`、`completedBatchDispatchCorresponds` は入口と退役した。正規 preflight / lease への対応や macro expansion の存在は未証明。

人工未開始 lease の suffix について `selectedThenInfiniteTickRun_valid` と `selectedThenInfiniteTickRun_neverDispatches` は残る。旧 selection 起点の到達・弱公平性定理と `conditionalCoreEventualDispatch` は退役し、正規 fairness や runtime 到達を示さない。

### #897 での #855 性質の選定状況

| 扱い | 性質 | 理由・到達点 |
|---|---|---|
| conductor 対象として証明済み | `NoEventLoss` / `AcceptedEventRetained`、conductor 操作に限る `ReleaseIndependent`、`ReconnectRestoresAvailability` | それぞれ有限 trace の全域 theorem、対象操作の全遷移 theorem、有効な明示 reconnect event の全遷移 theorem がある。 |
| conductor 対象として未完了 | `ScheduledDispatches` | 旧 schedule interval / reachable 対応は退役。明示 lease・member・freshness を仮定した batch start の局所定理は保持し、正規入力からの導出・全体対応は未証明。 |
| conductor 対象として未完了 | `ReconnectResumes` / `HoldExemptDelivered` | 旧選択公平性に依存した条件付き進行定理は退役。正規 selection / preflight / start と Flow fairness の対応・環境応答・後続進行は未証明。 |
| 今回の conductor 対象外 | operator core 固有の `ResumeWatchPreservesReportHold` と report / conversation hold 専用 `ReleaseIndependent` | #897 は conductor 側を先行し、operator core は Issue 本文の合意どおり次段に分けている。 |
| #855 の候補外だが更新済み batch 契約に関係 | `NoAutomaticInputReplay` / batch `ObservationConsistent` | Flow 側の operator-input projection theorem と batch consistency theorem は維持されている。core は recovery / resend の reachable 一段対応まで証明したが、全 core trace の input projection は未定義なので全体適合とは記さない。 |
| blocker・選択待ち | `RecoveryPossible` | 自然な full-lifecycle 射影では、selection 後・`sendStarted` 前の到達可能 pending lease が、RecoveryEvent に対応する操作だけでは eligible に戻らない。Flow の定義は transition 引数に依存し、#897 には全 event の射影がまだないため、反例はこの core 対応案に限って報告する。到達可能状態の除外、lease 解除 event の追加、Flow 命題または射影の見直しは意味と保証を変えるので conductor / operator 判断を待つ。 |
