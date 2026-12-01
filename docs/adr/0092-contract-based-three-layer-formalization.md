# ADR 0092: dispatch フローの形式化に、契約ベースの三層（上部・下部・中間）を導入する

- Status: accepted
- Date: 2026-12-01
- Supersedes: [ADR 0087](0087-conductor-dispatch-transition-core.md)
- Related: [ADR 0086](0086-lean-formal-model-for-dispatch-flow.md), [Issue #848](https://github.com/otolab/agents-ensemble/issues/848), [Issue #942](https://github.com/otolab/agents-ensemble/issues/942), [Issue #943](https://github.com/otolab/agents-ensemble/issues/943), [Issue #947](https://github.com/otolab/agents-ensemble/issues/947), [Issue #948](https://github.com/otolab/agents-ensemble/issues/948)

## Context

### 何が困っているか

conductor / operator-agent の dispatch は、停止・再開・エラー復帰が不安定である。個別の Issue で対処を重ねても収束しておらず、停止の要因と解除の経路が複数の状態に分散している。状態の組み合わせ全体として何を満たすべきかが定義されていない（[ADR 0086](0086-lean-formal-model-for-dispatch-flow.md) の Context）。

形式化を持ち込むには、システム全体を一つのモデルに閉じ込める方法では足りない。複数のプロセス、非同期処理、観測の欠落を含むため、全体の理想モデルと個々のソースコードを 1 対 1 で結べない。

### これまでの形式化と、足りないもの

ADR 0086 は Lean 4 を `formal/lean/` に置き、抽象仕様（`Flow/Spec.lean`）と、現行 TypeScript を写した集約モデル（`Ensemble/AsIs/`）を進めた。ADR 0087 は transition core と実行層の分離を定め、Lean と TS の対応を To-Be Lean（`Ensemble/ToBe/`）の theorem による全域証明と、state / event trace の照合で確かめる進め方を採った。この進め方は、To-Be の定義が固まるまで TS 側の作業の完了を判定できず、上部から下部へ落とす直列の流れになっていた。

足りないのは、下から積む層の置き場と作業の意味である。現行 TypeScript は、`index.ts` の export 境界と、Lean で素直に書ける同期コアが一致していない（長寿命のループ、副作用、主体をまたぐ処理）。集約モデルを忠実に写す作業だけでは、リファクタリングの判断に使える契約が下部に残らない。また、上部から下部を導出する直列の進め方（ADR 0086 §6 の Phase）は、稼働中のシステムのリファクタリングでは機能しにくいと判断した。

### 目的としないもの

- 実装を拘束する、凍結した「完成設計書」を先に作ること
- システム全体が単一の写像に閉じること（confluence のような厳密な合流性）を、短期のうちに証明すること
- 抽象仕様と実装が、すぐに一つの正本へ融合する前提で設計すること

## Decision

### 1. 方法論を採用する

[契約を軸にした三層の形式化とリファクタリング](../contract-layers.md)を採用する。上部（システム契約）、下部（モジュール契約）、中間（接続と責務の引き受け）に分け、上下を並行して進める。上部から下部を導出する流れは採らない。

各層の定義と書き方は[ガイド](../contract-layers.md)を正とし、本 ADR には写さない。進め方の循環は[ガイド 5 章](../contract-layers.md#5-循環で現実を寄せる)、結果の読み方は[ガイド 6 章](../contract-layers.md#6-結果の読み方)にある。

### 2. 上部の置き場と切り方

| 項目 | 決定 |
|---|---|
| 置き場 | `formal/lean/Ensemble/Flow/` |
| 切る単位 | 関心事のスライス: 「dispatch の完了」「プロセス停止からのセッション再開」「子エージェントのログ追跡」。`conductor` や `operator-agent` のような部品名では切らない |
| 性質の文面と証明の分離 | 文面は `Flow/Spec.lean` に置き、証明は別ファイルにする（ADR 0086 §5 を引き継ぐ） |

### 3. 下部のモジュール単位

- **モジュールの定義**: `packages/**/src/**/` の配下で `index.ts` を持ち、その export が public API になるディレクトリ。
- **契約の対象**: `index.ts` から export される API。境界が `index.ts` で切られていないディレクトリは、`index.ts` の追加と export の整理をリファクタリングに含めてよい。
- **契約化に着手する最低ライン**: 副作用と非同期の制御を境界の外へ押し出し、同期的なコアロジック（入力・状態 → 出力・次状態）を少なくとも 1 つ export できていること。
- **境界の制約**: [ガイド 3 章](../contract-layers.md#3-下部モジュール契約)の制約（同期・純粋、ロガー非注入、途中の I/O を持ち込まない、シリアライズできる型）に従う。

### 4. 下部のファイル配置と命名

各モジュールでは、`index.ts` と同じディレクトリに Lean を 2 本置く。

| ファイル | 役割 |
|---|---|
| `Contract.lean` | 外部契約（export との対応、モジュールが更新する状態、境界上の同期遷移、外部入力、未モデル化範囲の docstring 明示） |
| `ContractChecks.lean` | モジュール局所の検証（`#guard`、小さな定理） |

- 2 本のあいだはサブディレクトリを切らない。3 本目以降が要るときに限り、モジュール直下に `formal/` を切ってよい。
- ファイル名は PascalCase の単一識別子とする。Lake がファイル名中のドットを名前空間の区切りと解釈するため、`index.contract.lean` のような名前は使えない。
- 下部の検証ファイルに `Spec` の語を使わない。上部の `Flow/Spec.lean` と意味が衝突するためである。

### 5. ビルドと検証

| 項目 | 決定 |
|---|---|
| ビルドの入口 | リポジトリルートの `lakefile.toml`（Lake パッケージは 1 つ） |
| ビルド対象に含めるパス | 上部は `Ensemble` library（`srcDir = "formal/lean"`）。下部は `Packages` library（`srcDir = "packages"`）で、モジュールを `roots` に 1 つずつ列挙する。`globs` は使わない |
| 通すコマンド | リポジトリルートで `lake build --wfail` |
| 記述の規約 | ADR 0086 §5 を引き継ぐ（mathlib に依存しない、`sorry`・`native_decide`・標準外の公理を使わない、定義と定理に日本語の docstring を付ける） |
| CI への組み込み時期 | 本 ADR では決めない。パイロットの結果を見て、別途決める（ADR 0086 §6 の Phase 2 の CI 組み込みと同じ扱い） |

現状の事実は次のとおり。

- ルートの `lakefile.toml` はすでに main にある。`Ensemble` と `Packages` の 2 library で、`Packages.roots` は現在空である。下部の Lean を置いたら、`roots` に module 名を足す。
- 下部の module 名は `packages/` からの相対 path で決まる（例: `packages/operator-agent/src/Contract.lean` → `«operator-agent».src.Contract`）。ハイフンを含む component は guillemets で囲む。
- `roots` で明示列挙し `globs` を使わない理由: `globs` は guillemets を扱えない。広い glob は `dist/` や `node_modules/` の Lean file まで拾う。
- module 名にパスを含めて一意にする理由: 同名の `Contract` を別のライブラリに分けて置くと、`Contract.olean` が 1 つしか作られず、後からビルドした側が上書きする。エラーも警告も出ない。
- ルートに置く理由: `formal/lean` を project root にしたままだと、lean-lsp-mcp が `packages/` 配下のファイルを「`lean-toolchain` の祖先がない」として扱い、診断が取れない（#947 の比較）。
- 警告の失敗扱いは `lake build --wfail` と書く。`lake build -- --wfail` では `--` より後ろが Lake に無視される（#948）。
- lean-lsp-mcp は、プロジェクト単位の MCP サーバーとして登録済みである（[formal/lean/README.md](../../formal/lean/README.md)）。

**確認済みの範囲と残り**: 仮の下部ファイル（`packages/core/src/workspace/` に置き、`import Ensemble.Flow.Spec` を含むもの）を `roots` に足した状態で、ルートの `lake build --wfail` が警告なしで通ることを確かめた（確認後に取り除いたため、`Packages.roots` は空のまま）。lean-lsp-mcp で `packages/` 配下のファイルの診断が取れることは、まだ確かめていない。最初の下部モジュールを置く作業で確かめる。

### 6. 中間の扱い

中間の表現言語と正本の置き場は、本 ADR では決めない。

上下を並行して進めるあいだの最小ルールとして、次を置く。

| 圧力 | このシステムでの実体 |
|---|---|
| 未接続の可視化 | 対応表を `formal/lean/BRIDGE.md` に 1 枚置く。対応先のない項目は `unmapped` として残す。ファイルの作成はフォローアップとする |
| ズレの観測記録 | 下部の `Contract.lean` を追加・変更する PR の本文と、該当する定義の docstring に、数行で書く。ズレは[ガイド 5 章](../contract-layers.md#5-循環で現実を寄せる)の A〜D に分類する。A か B かは人が裁定する |
| 端点の型の共有（任意） | 同名異義になりやすい識別子や終端状態だけを共有する場合は、`formal/lean/Ensemble/Vocabulary.lean` に置く。振る舞いは持ち込まない。必要になるまで作らない |
| 実行事実の射影 | 導入の時期と入力にするログは本 ADR では決めない。conductor の state / event trace の照合（[Issue #899](https://github.com/otolab/agents-ensemble/issues/899)）は、この圧力の手段として位置づける |

**ハードゲート化の禁止（過渡期）**: 未接続（`unmapped`）や上下のズレを、CI の失敗条件にしない。つながらないとマージできない強制をかけると、ビルドを通すためだけの辻褄合わせが生まれる。

### 7. 進め方

パイロットのモジュール 1 つについて、次の順で進める。

1. 対象の `index.ts` のパスを、作業記録の上で固定する
2. 同期コアを 1 つ以上 export できる形へ、実装を整理する
3. `Contract.lean` と `ContractChecks.lean` を追加する
4. `lake build --wfail` を通す
5. 対応表に、パイロット対象と上部の対応、`unmapped` の箇所を記入する

- パイロットの対象: Issue を正本とする。
- 各段階の受け入れ条件と進捗は Issue を正本とする。

### 8. 過渡期に保証する範囲

差分テスト（Oracle/DRT）を入れる前は、ビルドが保証するのは Lean 側の型と論理の整合までとする。実装と `Contract.lean` の一致は機械保証の対象外であり、PR のレビューと、`ContractChecks.lean` の `#guard` に対応するケースを TS 側のテストへ並記することで保つ。

### 9. 既存の資産と ADR の扱い

| 既存のもの | 扱い |
|---|---|
| `Ensemble/AsIs/`（集約モデル） | 移行期の資産とする。下部の正本は `index.ts` と同居する Lean に移す。全面移行の完了は条件にしない |
| `Ensemble/AsIs/Composition`（合成の試作） | 中間への早い試作であり、中間の正本とはみなさない |
| `Ensemble/AsIs/Composition.md`、`OperatorDispatch.md`、`ConductorQueue.lean` 先頭の表 | 現状のまま残す。`BRIDGE.md` との役割分担は、`BRIDGE.md` を作る時点で整理する |
| ADR 0086 | 置き換えない。§1（位置づけ）、§2（配置）、§4（方式）、§5（規約）、§7（適用範囲の限界）は引き継ぐ。§3 と §6 の一部を、下記のとおり本 ADR で上書きする |
| ADR 0087 | 本 ADR で発展的に置き換える（supersede）。引き継ぐ判断と置き換える判断は §10 に書く |
| `Ensemble/ToBe/`（To-Be Lean） | 移行期の資産とする。上部から下部を導出する本線とはみなさない。得られた定義・trace・論点は、下部の契約と中間の対応表の材料として使う |

**ADR 0086 のうち、本 ADR で上書きする節**

- **§3 構成**: `AsIs/` を「現行 TS の忠実な写し」とし、仕様に反してもモデルを直さず反例として残す、という位置づけを上書きする。`AsIs/` は移行期の資産とする。下部は「保証しようとしている意図」を書く。実装との差はズレとして分類し、直す先を決める。構成図のうち、`packages/<package>/src/` に下部契約を置くことは本 ADR §4 で補う。
- **§6 段階**: Phase の直列順（As-Is → To-Be → Oracle → テストのテスト）と、Phase 0 の判断点（反例一覧と日本語説明を最初の成果物とし、ここで導入の継続を判断する）を上書きする。本 ADR §7 の 1 関心事・1 モジュールの小さな循環に置き換える。継続の判断は、パイロットの結果をもとにした本 ADR の accepted への更新で行う。

§2（配置）は、現行の本文がすでにルートの Lake project を前提にしており、上書きしない。

### 10. ADR 0087 の置き換え

[ADR 0087](0087-conductor-dispatch-transition-core.md) を、本 ADR で発展的に置き換える。0087 の設計判断のうち、transition core の形と意味は三層の下部・中間の考え方とそのまま整合するため引き継ぐ。Lean と TS の対応の進め方（0087 §3）は、本 ADR の方針で置き換える。

**引き継ぐもの**

- **0087 §1 transition core と実行層**: 純粋な一段関数 `step(state, event) -> (nextState, effects)` と、非同期・I/O を実行層に置く分離。`schedule(selection)` と `sendStarted(attempt)` を別の event とし、#855 の `Observation.dispatched` を実 send 開始の意味のまま保つこと。reconnect を開始要求と成功 / 失敗結果だけのモックとすること。transition core は、本 ADR §3 でいう下部のモジュールにあたる。
- **0087 §2 二つの core と event contract**: conductor と operator を別の core / state owner とし、意味を定めた event contract でつなぐこと。event contract の正本は引き続き [conductor dispatch lifecycle](../conductor-dispatch-lifecycle.md) とする。
- **0087 §4 既存の意味**: ADR 0056、ADR 0072、Issue #855 の意味と保証を変えないこと。変える必要が出たら、現行挙動との差分を示して operator の判断と ADR を得ること。

**置き換えるもの（0087 §3）**

| 0087 §3 | 本 ADR |
|---|---|
| Lean と TS で二重に記述するのは transition core に限り、To-Be Lean（`Ensemble/ToBe/`）と対応させる | transition core の契約は下部として、TS モジュールと同じディレクトリの `Contract.lean` / `ContractChecks.lean` に書く（§4）。To-Be Lean は移行期の資産とする（§9） |
| As-Is Lean は参照用に凍結し、新規の Lean は To-Be に置く | As-Is は移行期の資産とする（§9）。新たに書く下部の Lean は、TS が保証しようとしている意図を書く |
| To-Be の性質は theorem による全域証明を求める | 証明の要求は層ごとに置く。上部の性質は `Flow/` に置き、下部は局所の検証から積む。上下の対応は中間の課題とし、証明済みでないことはガイド 6 章の根拠の区分で示す |
| state / event trace の照合で Lean と TS の対応を調べる | trace の照合は、中間の圧力「実行事実の射影」の手段とする（§6）。上下のズレは記録して A〜D に分類し、過渡期にはマージや CI の条件にしない |

0087 の Consequences にあるリスク・制約（抽象 `.schedule` と具体遷移列の対応が未証明であること、trace 照合が非同期 interleaving や外部副作用を網羅しないこと、#855 の記録差が未解決であること）は、本 ADR の下でもそのまま残る。

## Consequences

### 良い点

- 形式化が、リファクタリングと結びついたモジュール契約として進む。
- 上下を並行して進められ、中間が未整備でも下部を始められる。
- 実装を変えるとき、`index.ts` と同じディレクトリに契約があるため、人も AI も仕様を見落としにくい。
- ズレが PR と docstring に記録され、中間の設計材料が溜まる。

### 悪い点・コスト

- 既存の集約モデルと、同居の Lean の二重保守が一時的に生じる。
- 差分テストの導入前は、実装と契約の乖離を、レビューと対応テストで抑える負荷が残る。
- 契約を更新するたびに、関連する上部の契約の確認と、ズレの言語化が要る。
- 公開境界が巨大なモジュールは、契約化の前に export の分割が要る。
- ADR 0086 の一部を上書きするため、0086 と 0092 を併せて読む必要がある。

### フォローアップ

- 下部の Lean を置いた状態で、`lake build --wfail` と lean-lsp-mcp の診断を確認し、本 ADR を accepted に進める。
- `formal/lean/README.md` に、下部の命名と昇格の規則を、ADR 0092 を参照する形で保つ。
- パイロットのモジュールを選び、リファクタリングと 2 本の Lean を入れる。
- `formal/lean/BRIDGE.md` を作り、初回の対応表を書く。
- 中間の形式が固まったら、接続の ADR か Issue を起こす。

## 参考

- [契約を軸にした三層の形式化とリファクタリング（方法論ガイド）](../contract-layers.md)
- 作業スキル: [`.agents/skills/contract-layers/`](../../.agents/skills/contract-layers/SKILL.md)
- [Lean 形式モデルの作業規約](../../formal/lean/README.md)
- Carloni & Sangiovanni-Vincentelli, [Platform-Based Design for Embedded Systems](https://www.cs.columbia.edu/~luca/research/pbdes.pdf)（meet-in-the-middle の出典）
- AWS, [How We Built Cedar: A Verification-Guided Approach](https://arxiv.org/abs/2407.01688)
