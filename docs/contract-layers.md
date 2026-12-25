# 契約を軸にした三層の形式化とリファクタリング（方法論ガイド）

> この文書は案内スタブです。方法論の正本は、[契約ベースの三層：方法論の入口](contract-layers/README.md) へ移りました。

旧リンクからこのパスに来た場合は、下の対応表を見て新しい置き場へ進んでください。作業ごとの進め方は、スキル [`.agents/skills/contract-layers/`](../.agents/skills/contract-layers/SKILL.md) にあります。

## 旧章から新しい置き場への対応

| 旧章 | 新しい置き場 |
|---|---|
| 1章 全体像 | [考え方と三層の定義](contract-layers/concepts.md#1-全体像) |
| 2章 考え方 | [考え方と三層の定義](contract-layers/concepts.md#2-考え方) |
| 3章 上部（契約の組み立て） | [考え方と三層の定義](contract-layers/concepts.md#3-上部契約の組み立て) |
| 4章 下部（実装のモデル） | [考え方と三層の定義](contract-layers/concepts.md#4-下部実装のモデル) |
| 5章 中間（置き換えの範囲） | [考え方と三層の定義](contract-layers/concepts.md#5-中間置き換えの範囲) |
| 6章 循環で現実を寄せる | [循環と結果の読み方](contract-layers/cycle.md#6-循環で現実を寄せる) |
| 7章 結果の読み方 | [循環と結果の読み方](contract-layers/cycle.md#7-結果の読み方) |
| 8章 これまでの部分モデルから得た事例 | [事例・変更履歴・未決事項](contract-layers/appendix.md#8-これまでの部分モデルから得た事例) |
| 9章 以前の方針から変えた点 | [事例・変更履歴・未決事項](contract-layers/appendix.md#9-以前の方針から変えた点) |
| 10章 未決事項と次の調査 | [事例・変更履歴・未決事項](contract-layers/appendix.md#10-未決事項と次の調査) |

## ADR 0092 の旧章番号の読み替え

[ADR 0092](adr/0092-contract-based-three-layer-formalization.md) は本文を書き換えないため、旧番号（ガイド 3章・5章・6章）のまま参照しています。それぞれ、旧本体の 4章・6章・7章（現在の `concepts.md` 4章、`cycle.md` 6章・7章）に当たります。

| 旧（さらに以前） | 旧本体の章番号 | 新しい置き場 |
|---|---|---|
| 1章 全体像 | 1章 | `concepts.md` 1章 |
| — | 2章 考え方（新設） | `concepts.md` 2章 |
| 2章 上部 | 3章 | `concepts.md` 3章 |
| 3章 下部 | 4章 | `concepts.md` 4章 |
| 4章 中間 | 5章 | `concepts.md` 5章 |
| 5章 循環 | 6章 | `cycle.md` 6章 |
| 6章 結果の読み方 | 7章 | `cycle.md` 7章 |
| 7章 事例 | 8章 | `appendix.md` 8章 |
| 8章 以前の方針から変えた点 | 9章 | `appendix.md` 9章 |
| 9章 未決事項 | 10章 | `appendix.md` 10章 |
| 付録 導入手順 | — | [手順書：既存のシステムへ導入する](contract-layers/adoption.md) |

