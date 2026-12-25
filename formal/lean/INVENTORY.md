# Lean 資産の棚卸し

`formal/lean/` にある Lean を、いつ、どの方針で、何のために書いたかで分類する。2026-12-09 時点の調査の記録であり、各ファイルの位置づけを決める文書ではない。位置づけの整理は [#1032](https://github.com/otolab/agents-ensemble/issues/1032) で行う。

現在の構成と各ディレクトリの索引は [README.md](README.md)、作業規約は [CONVENTIONS.md](CONVENTIONS.md)、方法論は [方法論の入口](../../docs/contract-layers/README.md) を参照する。

以下は調査時点の行数と依存関係を残した記録である。#1127 後の配置・履歴は [ConductorCore.md](Bridges/ConductorCore.md) と [旧 core 宣言索引](historical/ConductorCoreOriginal1127.md) を正とし、旧 restore / gate trace の宣言は [対応表](historical/ConductorRestoreGateTrace1128.md) を参照する。以下の過去時点の import や行数は現状ではない。その後 #1125 で batch の型と台帳操作は `Ensemble/Vocabulary.lean`・`Ensemble/Shared/BatchLedger.lean` に分離し、`RetryBudgetBridgeChecks.lean` は `Ensemble/Bridges/` に移した。その後 #1131 で `SessionResumeProof.lean`、`ShutdownExamples.lean`、`RetryBudgetExamples.lean` は `Ensemble/Flow/` に移した。現在の配置は README を参照する。

### #1180 における範囲（当時）

`Ensemble/DispatchRecovery/Interface.lean` は書き直し後の ADR 0099 の条件付き上層性質、`Ensemble/DispatchRecovery/Example.lean` はその有限例。interrupt 固有の保留・順序・replay・restart 復元は廃止したが、通常 hold、停止と reconnect は維持する。`Packages/core/formal/conductor/transition-core/TypedRestore.lean` と同じ位置の `TypedRestoreChecks.lean` は unknown batch と owner 別部分入力の組立候補と下層局所有限検査であり、全 phase の復元・保存成功・実行層への接続ではない。対応 TS export と実装との一致、上層比較・置換・runtime 適合は未確認。Checks の namespace は現在 `ConductorTransitionContract.TypedRestoreChecks`。`Bridges/DispatchRecovery/ComparisonChecks.lean` は下層局所検査と有限 budget 比較で、上下全体の refinement ではない。最新の対応と未決点は [BRIDGE.md](BRIDGE.md) と [DispatchRecovery の説明](Ensemble/DispatchRecovery/README.md) を参照する。以下の #1116 当時の「順番入替」は歴史であって現在の仕様ではない。

## 要点

- Lean は約 2.1 万行ある。そのうち約 1.8 万行は、三層の方式を決める前に書いたものである。
- 三層を決めた時点は、[ADR 0092](../../docs/adr/0092-contract-based-three-layer-formalization.md) と方法論の本文が入った 2026-12-01 15:53（`a5420ccf`）とする。
- `Ensemble/Flow/` は、いま上層の置き場と呼んでいる。ただし `Spec.lean` と `BatchRecovery.lean` は、三層の上層として書いたものではない。
- 下層（`Packages/`）は、三層を決めた後に書いた。中身は現行 TypeScript の書き起こしであり、意図の水準まで引き上げたものではない。
- 下層は `Ensemble/` を import しない。`Ensemble/ToBe/` の草案から下層へ移した定義はない。

## 分類の軸

| 軸 | 区分 |
|---|---|
| 時期 | 三層より前（〜2026-12-01 午後）／三層より後 |
| 方針 | AsIs／ToBe（[#894](https://github.com/otolab/agents-ensemble/issues/894) まで）／契約ベースの三層（ADR 0092 から） |
| 種類 | 性質の文面／証明つきのモデル／現行実装の書き起こし／例と有限検査／道具 |

初出の日時は `git log --follow --diff-filter=A` による。Issue の番号は、merge の branch 名（`ensemble/issue-NNN`）から取った。コミットメッセージには番号がない。

## 三層より前に書いたもの

当時の方針は、現行の写し（AsIs）と再設計案（ToBe）を書き、両方が共通の仕様（`Flow/Spec.lean`）を満たすことを示す、というものだった。

| 置き場 | 行数 | 初出 | 種類 | 書いた目的 |
|---|---|---|---|---|
| `Ensemble/Flow/Spec.lean` | 453 | 11-24 | 性質の文面 | dispatch 全体で満たすべき性質を書く。「As-Is と To-Be が共通に満たすべき基準」（[#855](https://github.com/otolab/agents-ensemble/issues/855)） |
| `Ensemble/AsIs/`（15 本） | 約 5,400 | 11-24〜11-27 | 現行実装の書き起こし、反例、有限探索 | 現行 TypeScript の状態と遷移を写し、仕様に反する経路を反例として記録する |
| `Ensemble/Flow/BatchRecovery.lean` | 3,990 | 11-29 | 証明つきのモデル | ADR 0088 の batch 復旧の契約を Flow に書き戻す。全域証明が受け入れ条件（[#918](https://github.com/otolab/agents-ensemble/issues/918)）。ToBe の証明の土台 |
| `Ensemble/Flow/BatchRecoveryAxioms.lean` | 90 | 11-29 | 道具 | `#print axioms` による公理の監査 |
| `Ensemble/Bridges/ConductorComparison.lean` / `ConductorRestoreComparison.lean` / `ConductorRestoreCandidates.lean` | — | #1127 | 純粋比較・局所定理 | 旧 State / reducer・仮想 restore は退役。正規 state との一般整合は未証明 |
| `Packages/core/formal/conductor/transition-core/GateTraceChecks.lean` | — | #1127 | 有限検査 | 正規 inbox gate の固定例 |
| `Ensemble/Bridges/ConductorComparisonAxioms.lean` | 62 | #1127 | 道具 | 比較・正規局所定理の公理監査 |

### `Ensemble/AsIs/` の内訳

冒頭のコメントと import から読み取った。本文は読んでいない。

| ファイル | 行数 | 中身 |
|---|---|---|
| `ConductorDispatchLifecycle.lean` | — | 下層 send/reconnect の判断と token・inbox 等の実行層を接続。冒頭に対応表を持つ |
| `ConductorQueue.lean` | — | 下層 hold・batch 選択と driver・queue を接続。冒頭に対応表を持つ |
| `OperatorDispatch.lean` | — | 下層 hold・selection・ack と operator の queue・runner を接続。対応表は `OperatorDispatch.md` |
| `Composition.lean` | 988 | conductor と operator を合わせた具体状態。対応と検査範囲は `Composition.md` |
| `ConcreteTrace.lean` | 206 | 具体状態を保つ実行と、抽象仕様への射影 |
| `RecoveryProjection.lean` | 67 | 回復操作の射影の限界 |
| `StoppedRecovery.lean` | 248 | 停止した operator の具体的な回復経路 |
| `HistoryRecovery.lean` | 80 | 具体履歴を保った回復可能性 |
| `ObservationAudit.lean` | 27 | 停止状態の観測候補の照合 |
| `ObservedHistory.lean` | 1,319 | 具体操作と観測履歴の接続（operator の初期部分） |
| `ObservedLoss.lean` | 154 | commit 後に停止したときの観測履歴 |
| `ReconnectExploration.lean` | 203 | reconnect 後の自律ターン上限の有限探索 |
| `FairExecution.lean` | 311 | 限定した実行での公平性条件の点検 |
| `DelayedRetry.lean` | 99 | 限定した到達例に対する遅延の写像 |
| `Counterexamples.lean` | 156 | 上の各モデルから集めた反例 |

## 三層より後に書いたもの

### 上層のスライス

「実装を見ずに言える、利用者にとっての意味」を薄く書く、という方針で書いた。既存の `Spec.lean` は変えず、追加だけにしている。`Shutdown.lean` と `RetryBudget.lean` が `Spec.lean` を import しないのは、この方針による。

| 置き場 | 行数 | 初出 | 種類 | 書いた目的 |
|---|---|---|---|---|
| `Ensemble/Flow/SessionResume.lean` | 150 | 12-04 | 性質の文面 | 上層の最初の関心事スライス。プロセス停止からのセッション再開（[#1031](https://github.com/otolab/agents-ensemble/issues/1031)） |
| `Ensemble/Flow/Shutdown.lean` | 113 | 12-08 | 性質の文面 | shutdown の規則。下層の shutdown を照らす先（[#1073](https://github.com/otolab/agents-ensemble/issues/1073)） |
| `Ensemble/Flow/RetryBudget.lean` | 261 | 12-08 | 性質の文面 | retry budget と自動 send を止める gate の規則。ADR 0088 / 0091 の将来契約（[#1093](https://github.com/otolab/agents-ensemble/issues/1093)） |
| `Ensemble/ToBe/SessionResumeProof.lean` | 253 | 12-04 | 例と有限検査 | `SessionResume.lean` の条件を満たす例示モデル |
| `Ensemble/ToBe/ShutdownExamples.lean` | 178 | 12-08 | 例と有限検査 | `Shutdown.lean` の条件が空虚でないことを示す例 |
| `Ensemble/ToBe/RetryBudgetExamples.lean` | 208 | 12-08 | 例と有限検査 | `RetryBudget.lean` の有限例と負例 |

`ToBe/` には、三層より前の草案（上の節）と、上層のスライスの例（この節）が混ざっている。後者は、性質の文面と証明を別のファイルに分ける方針（ADR 0086 §5）で `ToBe/` に置かれたもので、再設計の草案ではない。

### 下層

現行 TypeScript の同期コアを書き起こしたものである。conductor の分は [#1030](https://github.com/otolab/agents-ensemble/issues/1030) の各周で境界ごとに足した。#1030 は 2026-12-08 に「入力ごとの転写に寄り、設計は動いていない」として進め方を改めている。

| 置き場（`Packages/` 以下） | 行数 | 初出 | 中身 | 書いた Issue |
|---|---|---|---|---|
| `core/src/conductor/transition-core/Contract.lean` | 169 | 12-01 17:21 | inbox の受理（`stepInbox`）と operator の開始 marker。入口でもある | パイロット [#955](https://github.com/otolab/agents-ensemble/issues/955)。tombstone と batch membership は [#1046](https://github.com/otolab/agents-ensemble/issues/1046) |
| `core/formal/conductor/transition-core/Wire.lean` | 148 | 12-02 | 境界値の JSON の codec | [#956](https://github.com/otolab/agents-ensemble/issues/956)。reducer の契約とは別の目的 |
| `core/formal/conductor/transition-core/Base.lean` | 28 | 12-07 | 境界値の型と attempt ID | [#1047](https://github.com/otolab/agents-ensemble/issues/1047) で `Contract.lean` から分離 |
| `core/formal/conductor/transition-core/Selection.lean` | — | #1129 | conductor batch 選択・continuation の値域を絞った射影 | AsIs `ConductorQueue.lean` から移動。queue waiter や driver は対象外 |
| `core/formal/conductor/transition-core/Send.lean` | 221 | 12-07 | `stepConductor`。send、reconnect、availability、hold、shutdown | #1047、[#1055](https://github.com/otolab/agents-ensemble/issues/1055)、[#1071](https://github.com/otolab/agents-ensemble/issues/1071)、[#1079](https://github.com/otolab/agents-ensemble/issues/1079) |
| `core/formal/conductor/transition-core/Hold.lean` | 95 | 12-08 | hold の対象の判定と、保留の移動 | #1071 |
| `core/formal/conductor/transition-core/InboxBudget.lean` | 260 | 12-08 | inbox の gate と自動 retry budget の局所契約 | [#1105](https://github.com/otolab/agents-ensemble/issues/1105) |
| `core/formal/conductor/transition-core/InboxBudgetChecks.lean` | 89 | 12-08 | 上の有限 guard | #1105 |
| `core/formal/conductor/transition-core/History.lean` / `HistoryChecks.lean` | 移行中 | #1127 | 正規受理後の部分履歴 owner と有限 guard。外部永続や全履歴ではない | #1127 |
| `core/formal/conductor/transition-core/AttemptAllocator.lean` | 移行中 | #1127 | 渡された bound に対する純粋採番候補。runtime の allocator ではない | #1127 |
| `core/formal/conductor/transition-core/Shutdown.lean` / `ShutdownChecks.lean` | 移行中 | #1127 | 正規停止要求 / 観測の gate・既存 lease 等の局所性質と固定検査。実停止ではない | #1127 |
| `core/formal/conductor/transition-core/Recovery.lean` / `RecoveryChecks.lean` | 移行中 | #1127 | 正規明示 confirmation / reconnect 結果 / 無相関 availability の一段性質と固定検査 | #1127 |
| `core/src/conductor/transition-core/ContractChecks.lean` | 352 | 12-01 17:21 | `#guard` 101 個と、`rfl` の定理 1 本 | 上の各 Issue で追記 |
| `operator-agent/src/watch/ack-transition-core/` | 160 | 12-03 | 1 回の ack 処理の状態機械と、`#guard` 10 個 | [#901](https://github.com/otolab/agents-ensemble/issues/901) の子。PR #1015 |
| `operator-agent/src/dispatch/hold-transition-core/` | 72 | 12-03 | 2 つの hold gate の OR と、16 通りの遷移表 | 同。PR #1016 |
| `operator-agent/src/dispatch/selection-transition-core/` | 92 | 12-03 | 候補の優先選択と、`#guard` 12 個 | 同。PR #1018 |

`#guard` の中身は次のとおりである。

- operator 側の 3 本は、入力ごとの出力を並べた表である。同じ表が TypeScript のテストに並記してある。
- conductor 側の 101 個は、2 種類が混ざっている。性質に近いもの（古い attempt の結果は無視する、shutdown 中は send しない、など）と、シナリオごとの期待値の列挙である。

### 道具

| 置き場 | 行数 | 初出 | 中身 |
|---|---|---|---|
| `Ensemble/Oracle/ConductorTrace.lean` | 516 | 12-02 | fixture の JSON を読み、下層の `Contract` を動かして結果を出す実行ファイル。TypeScript との trace 照合に使う（[#899](https://github.com/otolab/agents-ensemble/issues/899)）。上層も ToBe も import しない |
| `Ensemble/Oracle/InboxBudgetTrace.lean` | 155 | 12-08 | fixture から inbox gate の入力と局所射影を変換する。`ConductorTrace.lean` が読む（[#1105](https://github.com/otolab/agents-ensemble/issues/1105)） |
| `Ensemble/Flow/RetryBudgetBridgeChecks.lean` | 89 | 12-08 | 上層 `RetryBudget` と下層 `InboxBudget` の有限比較（#1105）。置き場は `Flow/` だが、上層と下層の両方を import する。中層に当たる |
| `BoundaryWireRoundTrip.lean` | 16 | 12-02 | 境界値の JSON を `Wire` に通して返すテスト補助 |

## 依存の向き

import で確かめた。

```
Packages（下層）   ← Oracle/ConductorTrace、Oracle/InboxBudgetTrace、BoundaryWireRoundTrip
                   ← Flow/RetryBudgetBridgeChecks
Flow/Spec          ← Flow/BatchRecovery ← ToBe/ConductorCore ← ToBe/ConductorRestore、ConductorGateTrace
                   ← Flow/SessionResume ← ToBe/SessionResumeProof
                   ← AsIs/ConcreteTrace、AsIs/Composition
Flow/Shutdown      ← ToBe/ShutdownExamples
Flow/RetryBudget   ← ToBe/RetryBudgetExamples、Flow/RetryBudgetBridgeChecks
```

- 下層は `Ensemble/` を import しない。
- `Flow/` は、`RetryBudgetBridgeChecks.lean` を除き、下層にも `AsIs/`・`ToBe/` にも依存しない。
- `Oracle/` と `BatchRecoveryAxioms.lean` は、`Ensemble.lean` から import されていない。`Oracle/` は実行ファイル `conductorTrace` の root としてビルドされる。

## 下層と ToBe の関係

#1030 / #1032 の旧草案との差分調査を経て、#1127 で旧独立 reducer は退役した。下層は上層を import せず共有 Vocabulary / BatchLedger を利用する。純粋比較は中層にあり下層の型を参照する。旧 ID 省略 confirmation や hold 解除時の消去等を正規保証に読み替えない。未代替と旧名は `historical/LegacyReducerInvariant1127.md` と `Bridges/ConductorCore.md` を参照。

## いま進めている作業との関係

[#1116](https://github.com/otolab/agents-ensemble/issues/1116)（`/reconnect` の一操作での復旧と、interrupt の順番入替）が、3 つの子 Issue を出している。2026-12-09 時点で、どれも着手していない。

| Issue | 書くもの | 関わる既存の資産 |
|---|---|---|
| [#1117](https://github.com/otolab/agents-ensemble/issues/1117) | ADR 0098 / 0099 の約束を上層の規則にする | `Spec.lean` の `NoAutomaticInputReplay` は、failed のあとの再送を禁じている。新しい約束と衝突する。`BatchRecovery.lean` はこの規則の証明を持つ |
| [#1118](https://github.com/otolab/agents-ensemble/issues/1118) | 下層の conductor の記述を、新しい reducer の形へ直す | 下層の conductor の記述。別のファイルは立てず、#1119 で広げた同じ 1 本を直す |
| [#1119](https://github.com/otolab/agents-ensemble/issues/1119) | 現行の reducer の構造を、同じ 1 本に書き起こす | 同上。いまの記述は 44 入力のうち 17 を、入力ごとに持つ |

## 文書との食い違い

- **`ToBe/` の中身が 2 種類ある。** 置き場の名前からは、草案と、上層のスライスの例を区別できない。

## 確かめていないこと

- `AsIs/` と `ToBe/` の本文。冒頭のコメントと import までを読んだ。
- `BatchRecovery.lean` の証明の本文。冒頭と宣言の一覧までを読んだ。
- [BRIDGE.md](BRIDGE.md) と [TRACE-COMPARISON.md](TRACE-COMPARISON.md) の本文。
- conductor の `#guard` 101 個と、TypeScript のテストとの個別の対応。
- `lake build --wfail` が通るか。この調査では実行していない。
