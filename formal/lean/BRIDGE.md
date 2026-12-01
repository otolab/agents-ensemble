# 下部契約パイロットの対応表

Issue [#955](https://github.com/otolab/agents-ensemble/issues/955) の conductor
transition core パイロットにおける、上部 `Ensemble.Flow.Spec`、下部 module、実装の対応を記録する。
本表は #955 時点の静的な対応と未接続を示し、上下の同値や実行 trace の refinement を主張しない。
`packages/core/src/conductor/transition-core/index.ts` は今回の内部 import 入口として追加し、
既存の本番 call site をこの barrel 経由に切り替えた。npm package exports や外部利用者向け API は追加していない。

## 対応

| 上部 `Flow/Spec.lean` | 下部 `transition-core` | 対応状況 |
|---|---|---|
| `ObservationConsistent` の受理・dispatch 観測 | `conductor-transition-core.ts` の `stepConductorCore`、Lean `ConductorTransitionContract.stepConductor` | 下部 Lean は send lease と `startSend` action の局所射影のみ。Flow の item 状態、観測との双方向整合、全 event の trace は対応していない。 |
| `BatchRecoveryObservationConsistent` の batch recovery と全 member coverage | `conductor-inbox-transition-core.ts` の `stepConductorInboxCore`、Lean `ConductorTransitionContract.stepInbox` | Lean は inbox item の受理要求と resume notice の受け渡しだけを射影する。重複判定も pending acceptance / pending item の二集合に限り、discard tombstone と `batches[].itemIds` は `unmapped`。batch ledger、全 member coverage、retry budget、永続化、実行層との接続も未対応。 |
| `NoAutomaticInputReplay` / `RecoveryPossible` | conductor / inbox の複数 event と外側の lifecycle | 個別 reducer の局所遷移を越える条件・到達性は `unmapped`。このパイロットでは上部の定義・性質を変更しない。 |
| **unmapped: 境界値の JSON シリアライズ可能性** | ADR 0092 §3 の module boundary 条件。TS の `unknown` 群と Lean `BoundaryPayload` | `Flow/Spec.lean` に JSON 表現やシリアライズ性の述語はない。下部 Lean は呼び出し側が `serializabilityAssumption` を与える前提を置くのみで、性質を定義・証明・検証しない。ADR の条件は維持され、#955 時点で未達。 |

## `unknown` 境界の棚卸し

| TypeScript の型・フィールド | 生成元・利用 | reducer での扱い |
|---|---|---|
| `ConductorCoreEvent` の `send.requested.payload` | `ConductorSessionDriver` が `ConductorDispatchPayload`（`events`、`sourceKey`、`operatorInputTexts`）を `beginSend` に渡す経路を確認した。`SessionEvent` 内には `PermissionPending` の `request.raw: unknown` もある。 | `canDispatchConductorCore` の gate だけで受理を決める。値の内容は検査せず、lease と `startSend` action に同じ参照のまま渡す。 |
| `ConductorCoreLease` の `payload` | 上記 `send.requested` から lease に保持される。 | matching result まで保持する。内容の判定・変換はしない。 |
| `ConductorCoreAction` の `startSend.payload` | 上記 lease acquisition と同時に出す action。 | 実行層へ opaque 値として渡す。reducer 自体は JSON 検査をしない。 |
| `ConductorInboxItem.payload` | reducer の API とテストで値を確認した。production producer / 呼び出し元がこの reducer に接続しているかは確認できていない。 | 重複判定は item ID、dispatch hold 判定は hold class を使う。payload は item として保存 action・state に渡し、判定材料にはしない。 |
| `ConductorInboxBatch.processResumeNotice?` | `inbox.restore.deliveryUnknownBatches[].processResumeNotice` から batch に保持する。production での生成・復元経路は確認できていない。 | 遷移の適格性は `reason === 'restartRecovery'` と batch / gate の状態で決まる。notice の内容は判定に使わず、`undefined` でない場合だけ action field に含める。 |
| `ConductorInboxCoreAction.startInboxBatchSend.processResumeNotice?` | `inbox.batch.start` の restart recovery 経路。 | 上記 batch 値をそのまま action に含める。シリアライズ性は検証しない。 |
| `ConductorInboxCoreEvent` の `inbox.restore.deliveryUnknownBatches[].processResumeNotice` | restore 入力の nested field。production での値の実流通は未確認。 | reducer は batch にコピーする。batch start 時に restart recovery action へ転送する。 |

`CursorBootstrapProjection.status` に含まれる文字列リテラル `'unknown'` は通常の状態値であり、上表の `unknown` 型とは別物である。

## ズレの分類

### C — 境界の型

ADR 0092 は、境界型を class instance や function を含まない plain object / tagged union に揃え、JSON で Lean と値を受け渡せることを要求する。一方、上表の TS payload / notice は `unknown` のままで、reducer の型から JSON 互換性を保証できない。Lean はそれらを型変数 `Payload` として不透明に扱い、内容を調べず lease / action / inbox の state と action へ保持・転送する。この抽象化が表すのは値の受け渡しまでで、JSON への変換可能性は導かれない。

実装には非シリアライズ値が実際に流れると確認したわけではない。synthetic な TS test では function payload が reducer を通過することを示すが、これは境界に型・実行時の制約がないことの例であり、本番 producer がその値を渡す証拠ではない。通常 send の producer 経路は確認したが、実際の値の JSON 互換性は未確認である。inbox 側の production producer / 呼び出し元も未確認である。

Contract.lean は serializability を呼び出し側の**仮定**として明記する。Checks の fixture もその仮定を形式的に満たすだけで、JSON 検証ではない。この C の解消は [#956](https://github.com/otolab/agents-ensemble/issues/956) で境界型の整理と、必要な場合の実行時検証として追う。

ID 表現にも C の未接続がある。TypeScript の conductor attempt ID、inbox item ID、batch ID は `string` だが、Lean の `AttemptId`、`InboxItem.id`、`InboxBatch.id` は `Nat` である。両者を結ぶ変換・同一性保存・一意性の条件は定義していない。Lean の guard が確かめるのは `Nat` 上の等値に限られ、境界の string ID に対する同一性や一意性を示さない。該当定義の docstring にもこの適用範囲を記した。

### Inbox の重複 ID 判定 — B（Lean 契約側の見落とし）

TypeScript の `hasItemId` は `pendingItems`、`pendingAcceptances`、`discardedItemIds`、`batches[].itemIds` の四箇所を照合する。commit 済み discard の ID は tombstone に残り、同じ ID の再取り込みを拒否する。`conductor-inbox-transition-core.test.ts` の discard test（1136–1144 行）はこの拒否を確認している。

一方、Lean の `InboxState` は pending acceptance と pending item しか持たず、`inboxHasItemId` もその二集合だけを見る。discard tombstone を表せないため、TS の discard test と同じ状況を表現できず、対応する state を tombstone 抜きで比べれば Lean 側は受理する。batch membership も state / 判定に含まれない。TS helper がそこを照合することは確認できたが、それが到達可能な state で独立した判定差になるかは未確認である。

この射影の判定を TS と照合できるのは、対象 ID が `discardedItemIds` と `batches[].itemIds` のどちらにもない場合に限る。さらに string ID と `Nat` の対応自体が未定義である。`ContractChecks.lean` の `#guard` は空 state への fresh `Nat` ID 11 の受理だけを確かめ、discard 後の再取り込み拒否や batch membership による重複拒否は確認しない。TS の discard test が示す拒否を Lean が検証したかのようには扱わない。

この差はオペレータにより **B（Lean 契約側の見落とし）** と裁定された。判断の経緯は [Issue #955 のコメント](https://github.com/otolab/agents-ensemble/issues/955#issuecomment-7306330534) に記録されている。したがって tombstone による再取り込み拒否を下部契約が扱うべき性質として記録する。ただし今回のパイロットでは Lean の state / predicate を拡張しておらず、この性質を Lean で表現・検証したとは主張しない。`batches[].itemIds` も Lean では未モデル化のままであり、そこだけで独立した判定差となる到達可能状態は未確認である。

上記の比較条件と未検証範囲を保ち、A/B の裁定は完了済みとして扱う。string ID と `Nat` の対応未定義は別の C として残す。

## 下部 Lean が扱わないもの

- `ConductorTransitionContract.stepConductor` は send 要求、dispatch gate、lease と action の payload 受け渡しを射影する。queue selection、send result、reconnect、全状態・全 event はモデル化しない。
- `ConductorTransitionContract.stepInbox` は item の accept と restart recovery notice の受け渡しを射影する。重複判定は pending の二集合だけで、discard tombstone と batch membership はモデル化しない。hold、retry budget、size preflight、discard、durable persistence の意味もモデル化しない。
- TS reducer と Lean 定義の同値、production producer から reducer までの接続、外部 action の実行、上部 Flow の trace property は証明していない。
- JSON 互換性の実装・確認は #956 に残し、#955 の未達記録を適合済みへ読み替えない。
