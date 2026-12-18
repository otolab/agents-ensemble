# conductor core の統合と Flow 比較（#1127）

**#1238:** 以下は #1127 時点の移行記録。現行下部の attempt attention / confirmation は除去し、batch recovery stop と他の gate は維持する。旧名称や当時の定理の現存を示さない。TS は同時には変更していない。

## 現行構成

独立した旧 `State` / `Event` / `step`、全旧 writer と保存欄は退役した。正規 `ConductorState` / `stepConductor` が唯一の実行境界で、旧 step を並行実行しない。

| 役割 | 現行の置き場 |
|---|---|
| 正規遷移・hold・inbox gate / budget | `Packages/core/src/conductor/transition-core/formal/Send.lean`、`Hold.lean`、`InboxBudget.lean` |
| 正規受理後の部分 history / seen ID と局所 allocator 候補 | 同 `History.lean`、`AttemptAllocator.lean`。受理は外側 gate 成功後に同じ内側分岐の typed receipt から記録する。ID の再使用を新たに拒否しない |
| 停止・recovery の局所定理と正規 gate 固定例 | 同 `Shutdown.lean`、`Recovery.lean`、`GateTraceChecks.lean` と各 `Checks` |
| Flow 比較・古い snapshot の純粋候補 | `Bridges/ConductorComparison.lean`、`ConductorRestoreComparison.lean`、`ConductorRestoreCandidates.lean` と比較用 checks。caller が与える比較値であり正規 state の複製や復元ではない |
| 共有 batch 語彙・純粋 ledger | `Ensemble/Vocabulary.lean`、`Ensemble/Shared/BatchLedger.lean` |
| 公理監査 | `Bridges/ConductorComparisonAxioms.lean`。`formal/lean` から `lake env lean Bridges/ConductorComparisonAxioms.lean` |

比較モジュールの旧 `Ensemble.ToBe.ConductorCore` / `ConductorRestore` と各 Checks namespace は、`Bridges.ConductorCore` / `Bridges.ConductorRestore` / `Bridges.ConductorAvailabilityChecks` / `Bridges.ConductorStopChecks` に対応する。旧名の互換 shim はない。旧 key/count 補正候補は正規 restore の計数ではないため下部に入れず、明示入力を対象とする中間の比較として保持する。下部は `Ensemble.Flow` を import しない。歴史資料は現行 import の対象ではない。

正規だけで閉じる旧 `ConductorAvailabilityChecks.updateOnlyAvailability` と `ConductorAttentionChecks.normalMatchingUnknownAttention` は同じ内容の statement / 証明を `ConductorTransitionContract.Recovery` に移動した（型 alias と限定名の表記は変更）。`2bc00e92` → 配置整理後の公理監査は共通60宣言の公理集合が不変、改名2宣言も各々不変（前者は公理なし、後者は `propext`）。これは別区間の `2a72b1ad` → `d4b6f72b` の6差や `d4b6f72b` → `2c89716a` の9差（うち3件に `Quot.sound` 追加）を上書きしない。公理集合の一致は statement の同一性を意味しない。

## 承認済みの保証変更

| 対象 | 採用した境界と退役した保証 |
|---|---|
| availability / 開始前 result（inq-2） | 無相関 callback を正規 availability へ反映。matching normal result は開始前でも lease を解放し、旧 stutter / 未開始 prefix の保持は退役 |
| select / preflight / start（inq-3、inq15） | 正規 selection、外部 preflight、caller ID による start を分ける。旧 schedule 一段と旧 selector・公平性・一段 Flow 対応は退役 |
| hold / attention / result（inq-7〜9） | 正規 hold と attention を使用。hold 解除は held を消さず、旧未分類 result は成功・失敗を補わず退役 |
| gate / budget（inq10〜12） | 正規 inbox gate と batch 別有限 budget が唯一の owner。正規 select / invoked / unknown / restore の実入力を用い、旧独立 writer・閾値・key 補正は live 更新から退役 |
| arrival / restore（inq13〜14） | accept の persist 要求と明示結果を分け、旧一段 arrival と仮想 start / result / gate 復元を退役。純粋候補は受理や永続成功ではない |
| history / allocator（inq16） | 受理後の部分履歴だけを記録し、旧完全 history / allocator / start writer を退役。kind / source / 全履歴を推測しない。純粋 allocator は与えた bound に対する局所候補 |
| shutdown / clock（inq17） | mode 付き要求と停止観測を別入力とし、mode なし旧 shutdown / clock を退役。action は停止完了ではない |
| discard / 残存 recovery | 正規 discard 要求と matching 結果を分け、旧 item 直接変更・最後の旧 confirmation / reconnect / availability writer を退役。省略 ID から実 ID を作らない |

旧名・各保証の喪失、限定された代替と隔離再現は [旧宣言索引](../historical/ConductorCoreOriginal1127.md) と [歴史資料一覧](../README.md#歴史資料historical) を参照。詳細な進行順・当時の公理差・旧案は [段階別の歴史記録](../historical/ConductorCoreStages1127.md) に置く。そこにある過去時点の「保持」「現行」は今の保証ではない。

## 未代替と未接続

- **承認済みの限定**: 旧 no-loss・到達・進行性・Flow 一段対応・全旧 trace、旧停止との完全一致、旧 allocator の global freshness は代替したと主張しない。候補・固定例・人工 state は runtime 到達や一般 refinement ではない。
- **既存の未接続、今回変更なし**: `inboxAcceptUnclassified` は persist 要求のみで分類済み結果による reservation 完了はない。optional confirmation ID 省略時の caller 対応、mode 付き停止要求の session caller 接続、停止観測 caller の一時 state 利用は未検証。provider 停止、durable commit、完全 history / restart 越し freshness、TS / Lean 一般同値・一般 trace / Flow refinement は示していない。
- **新たな未承認緩和**: なし。上記の既承認の退役と部分代替を超える新しい保証変更は行わない。

旧 6,119 行版の 32 区画と132定理の追跡、元の証明と現 statement の区別は [旧宣言索引](../historical/ConductorCoreOriginal1127.md)。独立レビューは `2c89716a` 時点の次工程判断で、最終 head のレビューではない。
