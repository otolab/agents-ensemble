# 歴史資料

[Lean の入口](../README.md) · [棚卸し](../INVENTORY.md)

### 歴史資料：`historical/`

移行過程の歴史資料。現行モデルへ import しない。表の時期「前」「後」は、三層の方式を決めた [ADR 0092](../../../docs/adr/0092-contract-based-three-layer-formalization.md) の前後を示す。形式モデルの導入経緯は [ADR 0086](../../../docs/adr/0086-lean-formal-model-for-dispatch-flow.md)、当時の棚卸しは [INVENTORY.md](../INVENTORY.md) を参照。

| 置き場 | 役割 | 時期 | Issue |
|---|---|---|---|
| [historical/ConductorCoreStages1127.md](ConductorCoreStages1127.md) | conductor core の旧段階の履歴 | 前 | #897 #1127 |
| [historical/ConductorCoreOriginal1127.md](ConductorCoreOriginal1127.md) | 元 6,119 行の132定理の旧名・行番号・現行／退役索引 | 後 | #1127 |
| [historical/ConductorRestoreGateTrace1128.md](ConductorRestoreGateTrace1128.md) | 旧 restore / gate trace の134宣言と、現行配置・変更・退役の対応 | 後 | #1128 |
| `historical/AttentionInvariant1127.lean` | 旧二欄の到達可能整合性。移管前 revision で検査（[再現方法](ConductorCoreStages1127.md#inq-8-attention-一欄化と旧保証の限定)） | 後 | #1127 |
| `historical/RestoreInvariant1127.md` | 退役した仮想 restore の保証・範囲と隔離再現。現行実行モデルではない | 後 | #1127 |
| `historical/SelectionInvariant1127.md` | 退役した旧 schedule / selector の保証・保持部分と隔離再現 | 後 | #1127 |
| `historical/HistoryInvariant1127.md` | 退役した旧 start / history 欄・writer・定理の一覧と隔離再現 | 後 | #1127 |
| `historical/ShutdownInvariant1127.md` | 退役した旧 shutdown / tick の保証・正規部分代替と隔離再現 | 後 | #1127 |
| `historical/DiscardInvariant1127.md` | 旧 item discard と items の退役・比較入力 | 後 | #1127 |
| `historical/LegacyReducerInvariant1127.md` | 最後の旧 reducer・入力・writer と依存定理の退役・正規部分代替 | 後 | #1127 |

### 別の現位置に保持する歴史資料

[Bridges/DispatchMigration.md](../Bridges/DispatchMigration.md) と [DeclarationLedger.tsv](../Bridges/DeclarationLedger.tsv) は #1130 時点の移行記録と517件の台帳。古い TSV への直接 path を保つため `Bridges/` に byte 同一で残す。当時の宣言・探索結果の追跡用で、現行の全宣言一覧や意味保存の一般証明ではない。現在の用途・文書判断は [配置表](../Bridges/PLACEMENT.md#文書-5-件と歴史台帳) を参照。
