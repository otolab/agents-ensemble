# adopt（既存システムへの初回導入）

契約照合リファクタリングをまだ使っていない既存システムへ初めて持ち込み、ビルド環境・導入 ADR・作業規約・初期の地図を整えたうえで、**パイロット 1 周**（ズレの分類と人の裁定を 1 件以上得るところ）まで通すオンボーディング作業です。

* **共通ルール**：[contract-reconcile/SKILL.md](SKILL.md)
* **理論の正本**：[ideal-and-real-models.md](../../../docs/contract-reconcile/ideal-and-real-models.md)

---

## 1. 動かすもの・止めるもの

* **動かすもの**：導入 ADR、Lean/Lake ビルド・診断環境、作業規約（`CONVENTIONS.md`）、空の対応表（`BRIDGE.md`）と照合記録（`TRACE-COMPARISON.md`）、パイロット 1 周の成果物
* **止めるもの**：パイロット対象外の既存コード、本番の外部挙動（初回から大規模な書き換えを行わない）

---

## 2. 手順

導入時の具体的な検査・判断の詳細は本手順では固定せず、対象リポジトリの現場規約で決めます。例えば、警告を失敗にする設定が有効かの確認、既存資産や進行中の作業の扱い、失敗時に導入を中止するかの判断が含まれます。

### Step 1：関心事を 1 つに絞り、動機を言語化する

1. システム全体を対象にせず、「いま最もこんがらがっていて直す見通しを立てたい関心事・モジュール」を **1 つだけ** 選ぶ。
2. 親 Issue を立て、冒頭に **「この周は何を直すための材料を得るか」** を明記する。

### Step 2：導入 ADR を `proposed` で起こす

次の 4 点を記した導入 ADR を `proposed` ステータスで作成し、人の合意を取る。

1. 導入の動機とパイロット対象（1 つの関心事）
2. モデルの物理配置と命名規約の方針
3. 最初の検証手段（照合の方法、橋渡しは Phase 1 から始める方針）
4. 成功の見極め（パイロット 1 周で何が得られれば継続するか）

### Step 3：ビルド・診断環境を整える

1. Lake プロジェクトの初期化（または設定）を行い、ビルドコマンドが 1 回でエラー・警告なしに通ることを確認する。
2. `lean-lsp-mcp` 等のエディタ／エージェント向け診断ツールが動作し、型エラーや `#guard` の結果を取得できることを確認する。

### Step 4：作業規約とスキル配置を整える

1. 適用先リポジトリに作業規約（`CONVENTIONS.md` 等）を置き、次を明記する。
   * 理想モデル・現実モデル・橋渡しのファイル配置と命名規約
   * ビルド・検査・照合の実行コマンド
   * `BRIDGE.md`・`TRACE-COMPARISON.md`・ADR のパス
2. スキル文書群をリポジトリの所定の場所へ配置する。

### Step 5：空の対応表と照合記録を置く

1. 空の `BRIDGE.md` と `TRACE-COMPARISON.md` を作成する。
2. CI 設定がある場合、**未接続（`unmapped`）や仮置き（`Placeholder`）が存在しても CI を落とさない**構成にする（ビルドの健全性と実行可能な照合テストのみを検査する）。

### Step 6：パイロット 1 周を小さく回す

対象モジュール 1 箇所に対して、他スキルを組み合わせて小さく 1 周させます（典型例）。

1. [`decide-root.md`](../contract-reconcile-ideal/decide-root.md) / [`outline-ideal.md`](../contract-reconcile-ideal/outline-ideal.md) で理想の外形を薄く置く
2. [`extract-boundary.md`](../contract-reconcile-real/extract-boundary.md) で同期コアを 1 つ切り出す（必要時）
3. [`describe-real.md`](../contract-reconcile-real/describe-real.md) で現実モデルを書き起こす
4. [`compare.md`](../contract-reconcile-real/compare.md) と [`contract-reconcile-bridge`](../contract-reconcile-bridge/SKILL.md)（Phase 1）でズレ・未接続を出す
5. [`classify.md`](classify.md) でズレを分類し、**人の裁定を 1 件以上得る**

### Step 7：振り返りと導入 ADR の確定

1. パイロット 1 周で得た判断材料（分類されたズレ・書きにくさ・対応表）を人と振り返る。
2. 導入 ADR のステータスを確定（`accepted` または見直し）する。
3. 方法論の手順と現場が合わなかった点を記録し、作業規約やスキル改善の材料として残す。

---

## 3. 一区切りと成果物

次が揃った時点で初回導入を完了とします。

1. 確定した **導入 ADR** と **作業規約（`CONVENTIONS.md`）**
2. 1 回で通る **Lake ビルド・診断環境** と、未接続で落ちない CI 設定
3. 初期の **`BRIDGE.md`**・**`TRACE-COMPARISON.md`**
4. パイロット 1 周で得た **1 件以上のズレ分類と人の裁定記録**、および現場との適合メモ