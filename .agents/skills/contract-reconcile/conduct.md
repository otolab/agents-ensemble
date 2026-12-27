# conduct（循環を組み立てて見届ける）

Issue を受けて作業単位の組み合わせと順番を決め、作業者へ意図と基準を渡し、要求の相談・変更波及・凍結調整を捌き、レビューを経て人へ引き渡す統括作業です。

* **共通ルール**：[contract-reconcile/SKILL.md](SKILL.md)
* **理論の正本**：[ideal-and-real-models.md](../../../docs/new-contract-system/ideal-and-real-models.md) 6 章・8 章

---

## 1. 動かすもの・止めるもの

* **動かすもの**：なし（状況診断、作業単位の割り振り、要求の振り分け、親 Issue 整理、レビュー後の引き渡しのみ）
* **止めるもの**：すべてのモデルファイル・実装コード・比較道具

---

## 2. Issue と現状を読む

### 現状を読む 5 つの材料

判断に入る前に、親 Issue 冒頭の **「この周は何を直すための材料を得るか」** を確認し、次の 5 点から「何が見えるようになり、何が見えないままか」を読み取ります。

1. **書きにくさ（Modeling Friction）の記録**と集中箇所
2. **対応表（`BRIDGE.md`）の未接続（`unmapped`）**と置き換え範囲 $C$
3. **照合記録（`TRACE-COMPARISON.md`）の 4 区分内訳**と前回からの変化
4. **ズレ（A〜E）の一覧**と人の裁定状態
5. **イベント仕分け**（モデルに入れる／対象外と決めた／まだ）と凍結状態

### Issue の読み取りと典型的な組み合わせ

Issue は「何を作るか」を書きますが、成果の価値は「それが何を意味するか」で決まります。動かす対象を 1 変更 1 つに絞り、必要な作業単位を組み合わせて順番を決めます。

| Issue の求めること | 作業単位の組み合わせ例 |
|---|---|
| 既存モジュールの設計を起こし、ズレを見る | [`describe-real.md`](../contract-reconcile-real/describe-real.md) → 必要なら [`extract-boundary.md`](../contract-reconcile-real/extract-boundary.md) → [`compare.md`](../contract-reconcile-real/compare.md) → [`classify.md`](classify.md) |
| 理想と現実をつなぎ、置き換え範囲 $C$ を見る | [`outline-ideal.md`](../contract-reconcile-ideal/outline-ideal.md)（なければ） → [`contract-reconcile-bridge`](../contract-reconcile-bridge/SKILL.md) → [`classify.md`](classify.md) |
| 照合が「比較できない」ばかりで進まない | [`describe-real.md`](../contract-reconcile-real/describe-real.md)（範囲拡大） → [`compare.md`](../contract-reconcile-real/compare.md) → [`classify.md`](classify.md) |
| 裁定を受けて Lean 上で設計を組み替える | [`recompose.md`](../contract-reconcile-real/recompose.md)（中で照合と橋渡し確認を回す） |
| 見えている差を足場に既存コードを直す | [`fix-code.md`](../contract-reconcile-real/fix-code.md) ⇄ 見えた要求を上げる（別変更） ⇄ [`compare.md`](../contract-reconcile-real/compare.md) |
| 現実モデルだけがある新規設計を実装する | [`implement.md`](../contract-reconcile-real/implement.md) ⇄ 見えた要求を上げる（別変更） ⇄ [`compare.md`](../contract-reconcile-real/compare.md) |
| 理想モデルの木の根（システム外形）がない | [`decide-root.md`](../contract-reconcile-ideal/decide-root.md)（マージしてから内側へ入る） |

**組み合わせ時の原則**：
* 同じ作業者が交互に別作業を行うのは構わないが、**変更（コミット）を分けて**どの作業の変更か読めるようにする。
* 理想・橋渡しが未整備でも現実モデルや直す周を止めない。人への判断待ちの間も、被らない作業は進める。
* 直す作業を依頼する Issue 自体が人の判断（および凍結の解凍判断）として読める。

---

## 3. 次の手を決める判断表

| 見えている状態 | 読み方 | 次に起動する作業・行動 |
|---|---|---|
| 理想の外形は置けたが、実装や詳細化証明はまだない | 正常（ないまま進めてよい） | 未証明のまま [`describe-real.md`](../contract-reconcile-real/describe-real.md)／[`contract-reconcile-bridge`](../contract-reconcile-bridge/SKILL.md)／[`fix-code.md`](../contract-reconcile-real/fix-code.md) へ進む |
| 理想の仮定 $R$ が膨らむ、または兄弟の結合が親に収まらない | 境界の切り方のズレ、または本質的な複雑さ | 証明へ入らず、書きにくさを添えて境界の見直しを人へ諮る |
| 理想の外形・配線が安定し、橋渡しを通じて全体の保証へつなぎたい | 詳細化証明の費用対効果が立つ段 | [`prove-refinement.md`](../contract-reconcile-ideal/prove-refinement.md) へ進む（通らなければズレ E として 3 択を人へ返す） |
| 照合が「比較できない」ばかりで分類まで進まない | 現実モデルに比べる相手がない／境界未切出 | [`extract-boundary.md`](../contract-reconcile-real/extract-boundary.md) または [`recompose.md`](../contract-reconcile-real/recompose.md) へ進む |
| 現実モデルと実装コードの差が見えている（理想・橋渡し未整備） | 直す周に入れる | モデル側を固定し、1 箇所選んで [`fix-code.md`](../contract-reconcile-real/fix-code.md) へ進む |
| 現実モデルがあり、対応する実装コードがまだない | 実装する周に入れる | モデル側を固定し [`implement.md`](../contract-reconcile-real/implement.md) へ進む |
| 直す周で記録と区切りばかり提案しコードが動いていない | 直す周を回せていない | 1 箇所を選び直し、挙動不変の構造整理から [`fix-code.md`](../contract-reconcile-real/fix-code.md) を回す |
| 照合で「不一致」が出た | 一次成果が得られた | 裁定前に直さず [`classify.md`](classify.md) で分類案を作り、人の裁定を待つ |
| 現実モデル上で期待性質が証明できない／書きにくさが集まっている | 設計の矛盾や歪みの所在が特定できた | [`recompose.md`](../contract-reconcile-real/recompose.md) でモデルを組み替え、実装との差を出す |
| 照合は一致し続けるのに設計が動かない | 現実モデルが実装の写しになっている | 転写をやめ [`describe-real.md`](../contract-reconcile-real/describe-real.md) でドキュメント・テスト記述へ立ち返る |
| 次に書く現実モデルの境界に照らす理想の規則がまだない | 現実だけ書くと転写になりやすい | 現実側を止めず、並行して [`outline-ideal.md`](../contract-reconcile-ideal/outline-ideal.md) を薄く置く |
| ズレ D（引き受け手不在）が出た | モジュール内側ではなく実行層の問題 | 実行層（非同期制御）のリファクタリングを別作業として切る |
| ズレ E（詳細化不能）が出た | 今の組でシステム契約を約束できていない | [`classify.md`](classify.md) で 3 択と根拠を揃え、人へ諮る |
| 橋渡しの $R \not\subseteq C$ が出た | 想定文脈の一部を覆えていない | はみ出しを [`classify.md`](classify.md) で分類（または既知制約として対応表へ記録） |
| 同じ境界でズレ C（型不整合）が繰り返し出る | 境界の型が比較の前提を崩している | [`fix-code.md`](../contract-reconcile-real/fix-code.md) と端点の型共有（[`contract-reconcile-bridge`](../contract-reconcile-bridge/SKILL.md)）を優先する |
| 凍結中に被らない A が出た／被る A や実害 A が溜まった | 凍結の維持可否の判断点 | 被らない A は裁定後に修正可。被る A・実害 A は解凍または例外修正を人へ諮る |
| 組み替えた現実モデルが直す足場として使える形になった | 引き上げの一区切り | 解凍を人へ諮り、解凍後に [`fix-code.md`](../contract-reconcile-real/fix-code.md) へ移る |
| 比べ方を変えたら一致が増えた | 差が見えなくなった恐れがある | [`review.md`](review.md) で一致報告の 3 鉄則を点検する |
| 並行・順序のズレが主戦場になった | 有限例では押さえきれない | 橋渡しの手段を一段上げる判断（モデル検査等）を人へ諮る |
| 現実モデルと裁定が固まり、テスト・ドキュメントの健全性を見たい | 点検のタイミング | [`contract-reconcile-audit`](../contract-reconcile-audit/SKILL.md) を起動する（要検証） |
| 得たものが直す判断に使われていない／目的を言えない | 手段と目的が入れ替わっている | 親 Issue 冒頭へ戻り、切り口変更または中止を人へ諮る |

---

## 4. 作業者への渡し方・要求相談・引き渡し

### 作業者に渡す 4 点

作業者が Issue を日常語感で解釈してズレないよう、次を明示して渡します（元の文書より厳しい禁止を足していないかも確認する）。

1. **どの作業か**：動かすもの・止めるもの、組み合わせの中での位置（前工程からの入力と次工程への出力）。
2. **何を成果とするか**：記述・照合なら一致は成果に数えないこと、直す周なら 1 箇所解ければ成果であること。
3. **読むファイル**：[`SKILL.md`](SKILL.md)、該当領域の `SKILL.md`、担当作業ファイル 1 本。
4. **作業者が決めず人へ返す判断**：[`SKILL.md`](SKILL.md) 3 章。

### 作業者から要求が上がってきたとき（`fix-code` / `implement`）

見えた要求と行き先の案を受けたら、実装の都合ではなく**根拠**から来ているかを確かめたうえで、次の 3 択から作業者と決めます。

| 選択 | 向いている場合 |
|---|---|
| **その場で別変更として上げ、実装へ戻る** | ドキュメント・テスト記述・Issue・ADR・人の回答から根拠を示せ、記述の漏れを足すだけの場合（上げる変更と実装変更は分ける） |
| **別の作業として切り出す** | 上げる範囲が広い、設計の組み替えが要る、別の観点が必要な場合（元の実装作業は被らない箇所で続ける） |
| **人へエスカレーションする** | 根拠から埋められない（何が正か未決）、理想外形を変える、A/B 裁定や凍結範囲変更が要る場合（案と求める判断を添える） |

### 成果の確認・レビュー・引き渡し

1. **人の判断を埋めさせない**：止めるはずの領域に根拠のない変更が混ざっていたら、受け取る前に返す。
2. **詰まりを早く引き出す**：記述・設計の作業では、書き切れたかではなく「切りにくかった境界・膨らんだ仮定 $R$・噛み合わない語彙や粒度」を作業者に尋ねて報告に残す。
3. **確かめ方の重さを合わせる**：意味が変わりうる道に見合う重さで確認し（移動 vs 組み替えは [`relocate-models.md`](relocate-models.md) を参照）、確かめる仕組みづくり自体が目的化したら未解決の懸念へ戻る。
4. **レビューへ回す**：文面の合格条件だけでなく、方法論の目的に沿った観点を [`review.md`](review.md) から渡す。
5. **引き渡し（別工程）**：レビュー合格後、いまの対象・採った判断・残る限定性・人へ返す判断を読み手が判断できる状態に整えて人へ渡す。

---

## 5. 変更波及の追跡と優先順位

| 動かしたもの | 波及の向き | 次に確かめ直す関係と作業 |
|---|---|---|
| **理想モデル** | トップダウン（理想 $\rightarrow$ 現実 $\rightarrow$ コード） | 証明済みなら [`prove-refinement.md`](../contract-reconcile-ideal/prove-refinement.md) $\rightarrow$ 橋渡し $\rightarrow$ 現実モデル更新 $\rightarrow$ [`fix-code.md`](../contract-reconcile-real/fix-code.md) / [`implement.md`](../contract-reconcile-real/implement.md) |
| **現実モデル** | 双方向（現実 $\rightarrow$ コード／理想） | [`compare.md`](../contract-reconcile-real/compare.md)（実装とのズレ）および橋渡し（$C$ が仮定 $R$ を覆い続けているか） |
| **実装コード** | ボトムアップ（コード $\rightarrow$ 現実 $\rightarrow$ 理想） | 現実モデルとの照合・反映 $\rightarrow$ 橋渡しで理想への波及・食い違いを把握 $\rightarrow$ [`classify.md`](classify.md) で A/B 裁定へ |
| **外部実物** | ボトムアップ（実物 $\rightarrow$ 現実 $\rightarrow$ 理想） | 実物の現実モデル更新 $\rightarrow$ 橋渡しで外部仮定 $R$ からの逸脱を確認（一時的対処または外部依存の見直し） |

* **優先順位**：候補が複数あるときは、**利用者に実害のある差**を最優先で人へ諮る。

---

## 6. 立ち止まり確認

次の兆候に気づいたら手を止めて手順へ戻ります。

* Issue がどの作業の組み合わせかを言えないまま作業者へ渡そうとしている
* 作業者への指示に、元の文書にない禁止を足している
* 作業者が埋めた人の判断をそのまま受け取ろうとしている
* 照合の一致やビルドの成功を成果として受け取ろうとしている
* 直す作業で、記録・区切り・引き渡しの提案が続いている