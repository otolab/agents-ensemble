# Lean 形式モデルの作業規約

dispatch フローの形式モデルを置く。Lean の Lake project はリポジトリルートにあり、上部モデルは `formal/lean/`、下部の契約は各 TypeScript package の `packages/*/src/` に置く。Lake の library 名は上部が `Ensemble`、下部が `Packages`。Lean の project 設定は pnpm workspace には参加せず、`packages/*` の既存 workspace 構成にも影響しない。設計判断と段階は [ADR 0086](../../docs/adr/0086-lean-formal-model-for-dispatch-flow.md) を参照する。契約ベースの三層（上部・下部・中間）の導入と、下部の置き場・命名・ビルドは [ADR 0092](../../docs/adr/0092-contract-based-three-layer-formalization.md)、方法論は [契約ベースの三層ガイド](../../docs/contract-layers.md)、作業の観点はスキル [`.agents/skills/contract-layers/`](../../.agents/skills/contract-layers/SKILL.md) を参照する。

## 構成と役割

- `Ensemble.lean`: 各モジュールを読み込む入口。
- `Ensemble/Flow/Spec.lean`: As-Is と To-Be に共通する抽象仕様と性質の文面。人がレビューする中心。
- `Ensemble/AsIs/`: 現行 TypeScript の状態と遷移を忠実に写すモデル。ADR 0092 の方針では移行期の資産であり、下部の正本は `packages/*/src/` に置く契約（`Contract.lean` / `ContractChecks.lean`）に移していく。仕様に反する場合もモデルを直さず、具体的なイベント列と日本語の説明を `Counterexamples.lean` に記録する。TS 関数との対応・抽象化・未判定の性質は [`Composition.md`](Ensemble/AsIs/Composition.md) に整理する。
- `Ensemble/ToBe/`: 再設計案と性質の証明。
- `Ensemble/Oracle/`: 差分テスト用の JSON-lines オラクルを置く場所。

`AsIs.lean` と `ToBe.lean` は各ディレクトリの入口として使う。モデルやオラクルの実装は必要になった段階で追加する。

## 下部モジュール

Lake 設定はリポジトリルートの `lakefile.toml` にある。`Packages` library の `srcDir` は `packages` で、`roots` は初期状態では空である。下部に Lean file を追加したら、拡張子を除いた `packages/` からの相対 path を Lean module 名にし、`Packages.roots` に明示して列挙する。たとえば `packages/operator-agent/src/Contract.lean` は `«operator-agent».src.Contract` となる。

下部のファイルは、モジュールの `index.ts` と同じディレクトリに `Contract.lean`（外部契約）と `ContractChecks.lean`（局所の検証）の 2 本を置く。名前は PascalCase の単一識別子で、検証ファイルに `Spec` の語は使わない（詳細は ADR 0092 §4）。

ディレクトリ名にハイフンがある場合、その module name の component は `«operator-agent»` のように guillemets で囲む。`roots` に guillemets を含む module 名を指定できる一方、`globs` ではこの表記を扱えない。また、広い glob は `dist/` や `node_modules/` の Lean file まで拾うおそれがあるため、`globs` による自動探索は使わず `roots` を更新する。空の `roots` でも `Packages` target は build できる。`Packages` は `defaultTargets` に含まれており、今後列挙した module はルートの通常 build で検査される。

## 記述と検証

- mathlib に依存しない。標準ライブラリのほかに依存を追加する場合は Batteries / Plausible までとし、バージョンを固定して manifest を更新する。
- すべての定義・定理に、意図を説明する日本語の docstring を付ける。
- 性質の文面は `Flow/Spec.lean` に置き、証明は別ファイルに置く。Lean で文面を独立させる際は命題を定義し、別ファイルの定理でその命題を証明する。文面の変更は人のレビューを受ける。
- `sorry`、`native_decide`、標準外の公理を使わない。

[elan の公式手順](https://lean-lang.org/install/)で elan を導入し、リポジトリルートで次を実行する。ルートの `lean-toolchain` に固定した版が使われる。

```sh
lake build
lake build --wfail
```

証明した各定理について、対象モジュールを import する Lean file に `#print axioms 定理名` を書いて、リポジトリルートから `lake env lean formal/lean/確認用ファイル.lean` を実行する。出力に含まれる公理が `propext`、`Classical.choice`、`Quot.sound` のみであることを確認する。公理への依存がない場合も許される。`sorryAx` を含むその他の公理は許されない。警告なしのビルドだけでは `native_decide` や標準外の公理を十分に検出できないため、ソースと公理の両方を確認する。

## TypeScript との対応

As-Is の変更には、対象モデルの文書または Issue に次の形式で対応表を残す。パスはリポジトリルートから記し、関数と定義を個別に対応させる。対応しない部分や抽象化も表の近くに説明する。

| TypeScript のファイル | 関数 | Lean の定義 |
|---|---|---|
| `packages/.../example.ts` | `example` | `Ensemble.AsIs.example` |

## lean-lsp-mcp

エージェントは [lean-lsp-mcp](https://github.com/project-numina/lean-lsp-mcp) を使う。プロジェクト単位の MCP サーバー `lean-lsp` として、次の 2 か所に登録してある（どちらも `uvx lean-lsp-mcp==0.33.0`。版は固定する）。

- Claude Code: リポジトリルートの `.mcp.json`。初回起動時にこのサーバーの利用を承認する。
- Codex: リポジトリルートの `.codex/config.toml`。Codex はプロジェクトが trusted のときにだけこのファイルを読む（`~/.codex/config.toml` の `[projects."<リポジトリのパス>"]` に `trust_level = "trusted"`）。`codex mcp list` に `lean-lsp` が出ることで確認できる。

使い方の前提は次のとおり。

- 事前に elan と [uv](https://docs.astral.sh/uv/) を導入し、リポジトリルートで `lake build` を実行しておく。未ビルドだと初回の診断が遅く、タイムアウトしやすい。
- `LEAN_PROJECT_PATH` は設定しない。lean-lsp-mcp は対象ファイルの祖先にある `lean-toolchain`（リポジトリルート）からプロジェクトを見つける。上部（`formal/lean/`）・下部（`packages/`）とも同じ project root になる。
- 版を上げるときは `.mcp.json` と `.codex/config.toml` の両方を書き換える。ほかのクライアントでは、同じコマンドと引数をクライアントの設定に書く（[上流の設定例](https://github.com/project-numina/lean-lsp-mcp#setup)）。

編集後は `lean_diagnostic_messages` に対象ファイルを指定してエラー・警告を確認する。証明中は `lean_goal` にファイルと行・列を指定してその位置の証明状態を確認し、必要に応じて `lean_hover_info` で定義や型を調べる。MCP の診断に加え、上記のビルドと公理の確認を行う。
