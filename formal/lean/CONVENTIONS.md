# Lean 形式モデルの作業規約

> 置き場、命名、記述、検証、道具の規約を置く。ファイルの一覧は [README.md](README.md)。

## 置き場

dispatch フローの形式モデルを置く。Lean はすべて `formal/lean/` にまとめて置き、Lake project の root も `formal/lean/` である。既存の上層モデルの多くは `formal/lean/Ensemble/Flow/` にあり、shutdown、Issue session の再開、retry budget、dispatch recovery の理想スライスはそれぞれ `formal/lean/Ensemble/Shutdown/`、`formal/lean/Ensemble/SessionResume/`、`formal/lean/Ensemble/RetryBudget/`、`formal/lean/Ensemble/DispatchRecovery/` に切り離している。assistant 入出力と取込みの具体設計モデルは兄弟位置の `formal/lean/OperatorAgent/AssistantIO/` と `formal/lean/OperatorAgent/AssistantIngest/` にあり、独立外形は未分離である。下層の契約は `formal/lean/Packages/` に、TypeScript のソースと同じディレクトリ構造で置く（`packages/xxx/src/yyy/index.ts` に対する下層は `formal/lean/Packages/xxx/src/yyy/` の下）。Lake の library は、共有・上層の `Ensemble`、独立した中層の `Bridges`、独立した operator-agent の上層骨組みと既存モデル `OperatorAgent`、外部の `External`、共有型の `ContractTypes`、下層の `Packages` に分かれる。Lean の project 設定は pnpm workspace には参加せず、`packages/*` の既存 workspace 構成にも影響しない。設計判断と段階は [ADR 0086](../../docs/adr/0086-lean-formal-model-for-dispatch-flow.md) を参照する。契約ベースの三層（上層・下層・中層）の導入と、下層の命名・ビルドは [ADR 0092](../../docs/adr/0092-contract-based-three-layer-formalization.md)（置き場は 2026-12-09 に変更した。ADR 0092 §5 の「ソースの隣・root はリポジトリルート」は現状と合わない。経緯は [revision-notes の N-14](../../docs/contract-layers/revision-notes.md)）、方法論は [方法論の入口](../../docs/contract-layers/README.md)、作業の観点はスキル [`.agents/skills/contract-layers/`](../../.agents/skills/contract-layers/SKILL.md) を参照する。

## 共有と中層

`Ensemble/Vocabulary.lean` は上下に依存しない共有の型だけを置く。batch 台帳の純粋な更新・述語・局所補題は `Ensemble/Shared/BatchLedger.lean` に置き、上層と下層の状態や規則を import しない。既存の ID は抽象的な別名であり、別の ID 名前空間や runtime の永続 ID との同一性は仮定しない。

上層は独立完結した理想システムとその内部の設計・合成・証明を持つ。下層はコードに対応する意図された設計であり、中層は上層を下層の実体で置換・接続する。上層外形は下層に直接依存せず、下層は上層を import しない。比較・合成・観測・検査という形式やモジュール数だけで層を決めない。`Bridges/` には接続以外の歴史的な混在資産もある。その責務と整理先は [配置表](Bridges/PLACEMENT.md) を参照する。`Bridges/Oracle/` は下層モデルと TS 実装の有限 trace 照合を支え、置換証明ではない。`BRIDGE.md` は対応表を持つ。

依存を調べるときは、上層内部の親子・共有型の辺と、比較や置き換えから `Packages/` の下層モデルへの層間接続を区別して記録する。後者は上下を対応づけるための参照であり、それだけを上層内部の階層飛び越しとみなさない。比較・射影と置き換えの証明は役割と範囲を区別する。たとえば RetryBudget の外形は下層を import せず、`ComparisonChecks` は外形と `Packages/core/formal/conductor/transition-core/InboxBudgetChecks.lean` を直接参照する有限比較である。これは全域の依存検査や置き換え成立を意味しない。

## 下層モジュール

Lake 設定は `formal/lean/lakefile.toml` にある。`Packages` library の `srcDir` は `Packages` で、`roots` に下層の module を列挙する。下層に Lean file を追加したら、拡張子を除いた `formal/lean/Packages/` からの相対 path を Lean module 名にし、`Packages.roots` に明示して列挙する。たとえば `formal/lean/Packages/operator-agent/src/Contract.lean` は `«operator-agent».src.Contract` となる。

下層のファイルは、モジュールの `index.ts` があるディレクトリに対応する `formal/lean/Packages/` 配下のディレクトリに `Contract.lean`（外部契約）と `ContractChecks.lean`（局所の検証）の 2 本を置く。3 本目以降の補助ファイルは、パッケージ単位の `formal/lean/Packages/xxx/formal/` に置く（TS 側の `packages/xxx/` に作るディレクトリではない）。モジュールの下層のディレクトリの直下には `formal/` を設けない。たとえば conductor transition core の wire は `core/formal/conductor/transition-core/Wire.lean` にある。名前は PascalCase の単一識別子で、検証ファイルに `Spec` の語は使わない（詳細は ADR 0092 §4）。ファイル名にドットを含めない（Lean 4 / Lake はドットを名前空間の区切りと解釈するため、`index.contract.lean` のような名前は使えない）。

下層をソースツリーに散らさず `formal/lean/Packages/` にまとめるのは、下層がどこにいくつあるかを一覧できるようにするためである（判断の根拠は ADR 0100）。ソースと同じディレクトリ構造に揃えるのは、対応するソースモジュールをpathだけで辿れるようにするためである。TSとLeanはimportのグラフでつながらないため、ソースのディレクトリを見ても下層の有無は分からない。代わりに下層の置き場に索引（[`formal/lean/Packages/README.md`](Packages/README.md)）を置き、下層を足すたびに更新する。`Contract.lean` の `Contract` という名前は歴史的なもので、下層は実装のモデルであり、上層のモジュールの契約とは別物である。

ディレクトリ名にハイフンがある場合、その module name の component は `«operator-agent»` のように guillemets で囲む。`roots` に guillemets を含む module 名を指定できる一方、`globs` ではこの表記を扱えない。また、広い glob は `dist/` や `node_modules/` の Lean file まで拾うおそれがあるため、`globs` による自動探索は使わず `roots` を更新する。空の `roots` でも `Packages` target は build できる。`Packages` は `defaultTargets` に含まれており、今後列挙した module はルートの通常 build で検査される。

## 記述と検証

- mathlib に依存しない。標準ライブラリのほかに依存を追加する場合は Batteries / Plausible までとし、バージョンを固定して manifest を更新する。
- すべての定義・定理に、意図を説明する日本語の docstring を付ける。
- 上層の性質の文面は関心事ごとに置き、子の組による詳細化の証明は外形と分ける。外形と任意 relation だけから導く条件付き帰結は外形の性質であり、外形に置いても子による詳細化を意味しない。既存の多くは `Ensemble/Flow/` にあり、切り離した関心事は各ディレクトリに置く。例ファイルにも任意 relation への条件付き帰結がある場合は索引に明記する。文面の変更は人のレビューを受ける。
- 上層モジュールの標準形は、制約を型の中に埋め込まず、素朴な `structure`／`inductive` と純粋関数で書き、不変条件は外出しの `Prop` とする。外部依存（仮定R）は型クラスではなく、明示的な `structure`（ポート）で渡す。模範は [`Ensemble/RetryBudget/Interface.lean`](Ensemble/RetryBudget/Interface.lean) とし、この構成を型紙にする。満たす例、`#guard`、任意 relation への条件付き帰結は `Ensemble/RetryBudget/Example.lean` に置く構成を併せて参照する。
- 上層を新しく書くときは、スキル `write-upper.md` の段構成で進める。この段のうち外形を薄く置く段の期間中は新規の `theorem` を置かない。外形への条件付き帰結を置いてよいという上の規約は変えない（期間限定の進め方である）。
- `AssistantIO/Model.lean` と `AssistantIngest/Model.lean` は具体モデルと性質が混在し、各 `Proof.lean` はそのモデルの性質の証明であって子による詳細化ではない。Ingest は IO の投稿表現・`resolve`・derive された `BEq Post` を再利用し、型だけの共有でも遷移の組み立てでもない。両 view の `posts` が同じスレッドである接続は未証明。
- `ThreadDialogue/Model.lean` は具体 view・操作と性質が混在する。共有 Thread の三群の独立外形と基底モデルの時刻なし対象部分の具体充足は `OperatorAgent/Thread/` にあり、範囲は同ディレクトリの README に記す。`Examples.lean` は一般定理・有限 witness・判定 instance を含む。`Agents.lean` は基底を再利用する二者の観測モデルと性質、`AgentsExamples.lean` は一般定理・有限 witness・判定 instance を含む。Agents の外部 Agent 側との対応は未決。Agents / Read / Sync は基底を再利用するが親子詳細化ではなく、Examples の fixture や instance に依存する箇所がある。
- `sorry`、`native_decide`、標準外の公理を使わない。

[elan の公式手順](https://lean-lang.org/install/)で elan を導入し、`formal/lean/` で次を実行する。`formal/lean/lean-toolchain` に固定した版が使われる。

```sh
lake build
lake build --wfail
```

PR と main push の CI は独立した Lean job で `lake build --wfail` を実行し、既定 target の `Ensemble`・`OperatorAgent`・`External`・`Bridges`・`ContractTypes`・`Packages`・`conductorTrace` を検査する。コンパイル、`#guard`、警告を検出するものであり、TS 実装と Lean 契約の一般的な一致は保証しない。`BRIDGE.md` の `unmapped` や上下のズレは失敗条件にしない。現在の tree で TS と下層契約を照合する有限 trace suite は通常 CI の対象外である。実行方法と比較範囲は [TRACE-COMPARISON.md](TRACE-COMPARISON.md) を参照する。

transition core の JSON wire を TypeScript と Lean の間で往復する fixture test は、CI の Lean job でも実行する。ローカルでは上記 build 後に次のように明示して実行する（通常の Vitest 実行では Lean が必須にならないよう skip される）。これは有限例の照合であり、全域証明ではない。値域・保証範囲と未証明事項は [BRIDGE.md](BRIDGE.md) を参照する。

```sh
ENSEMBLE_LEAN_WIRE_LAKE="$(command -v lake)" \
  pnpm --filter @agents-ensemble/core exec vitest run src/conductor/transition-core/boundary-wire-lean.test.ts
```

証明した各定理について、対象モジュールを import する Lean file に `#print axioms 定理名` を書いて、`formal/lean/` から `lake env lean 確認用ファイル.lean` を実行する。出力に含まれる公理が `propext`、`Classical.choice`、`Quot.sound` のみであることを確認する。公理への依存がない場合も許される。`sorryAx` を含むその他の公理は許されない。警告なしのビルドだけでは `native_decide` や標準外の公理を十分に検出できないため、ソースと公理の両方を確認する。


## TypeScript との対応

実装との対応は、利用する下層契約、モデルが補う順序や状態、未接続・抽象化を区別する。合成・観測・検査は内容と責務によって上層・下層・中層、または外部に置く。複数モジュールを扱うだけで中層とはしない。TS 関数との対応・抽象化・未判定の性質は [`Composition.md`](Bridges/Composition.md) に記録する。

実装対応の変更には、対象モデルの文書または Issue に次の形式で対応表を残す。パスはリポジトリルートから記し、関数と定義を個別に対応させる。対応しない部分や抽象化も表の近くに説明する。

| TypeScript のファイル | 関数 | Lean の定義 |
|---|---|---|
| `packages/.../example.ts` | `example` | 対応する Lean 定義 |

## lean-lsp-mcp

エージェントは [lean-lsp-mcp](https://github.com/project-numina/lean-lsp-mcp) を使う。プロジェクト単位の MCP サーバー `lean-lsp` として、次の 2 か所に登録してある（どちらも `uvx lean-lsp-mcp==0.33.0`。版は固定する）。

- Claude Code: リポジトリルートの `.mcp.json`。初回起動時にこのサーバーの利用を承認する。
- Codex: リポジトリルートの `.codex/config.toml`。Codex はプロジェクトが trusted のときにだけこのファイルを読む（`~/.codex/config.toml` の `[projects."<リポジトリのパス>"]` に `trust_level = "trusted"`）。`codex mcp list` に `lean-lsp` が出ることで確認できる。

使い方の前提は次のとおり。

- 事前に elan と [uv](https://docs.astral.sh/uv/) を導入し、`formal/lean/` で `lake build` を実行しておく。未ビルドだと初回の診断が遅く、タイムアウトしやすい。
- `LEAN_PROJECT_PATH` は設定しない。lean-lsp-mcp は対象ファイルの祖先にある `lean-toolchain`（`formal/lean/`）からプロジェクトを見つける。上層（`Ensemble/`）・下層（`Packages/`）とも同じ project root になる。
- 版を上げるときは `.mcp.json` と `.codex/config.toml` の両方を書き換える。ほかのクライアントでは、同じコマンドと引数をクライアントの設定に書く（[上流の設定例](https://github.com/project-numina/lean-lsp-mcp#setup)）。

編集後は `lean_diagnostic_messages` に対象ファイルを指定してエラー・警告を確認する。証明中は `lean_goal` にファイルと行・列を指定してその位置の証明状態を確認し、必要に応じて `lean_hover_info` で定義や型を調べる。MCP の診断に加え、上記のビルドと公理の確認を行う。

### 大きいファイルを読むとき

数千行のファイル（旧 revision の `Ensemble/ToBe/ConductorCore.lean` など）をまるごと読むと、エージェントのコンテキストがあふれる。次のように使い分ける（2026-12-08、版 0.33.0 で確かめた範囲）。

| したいこと | 使うもの | 注意 |
|---|---|---|
| ファイルが通っているかを見る | `lean_diagnostic_messages`（`severity: "error"`、`timeout_s` を指定） | 応答は短い。`partial: false` なら最後まで elaboration 済み。warning と `sorry` は、絞り込みを外さないと見えない |
| 何が定義されているかを見る | `lean_file_outline`（`max_declarations` で絞る） | |
| 定義の行番号を引く | `lean_declaration_file`（`context_lines` を小さく） | `def` の本体は返らない。返る宣言の範囲は先頭の 1 行だった。本体は、引いた行番号から通常のファイル読みで行範囲を指定して読む |
| ある語彙を探す | `lean_local_search`（`project_root` に `formal/lean` の絶対パスを渡す） | root が `formal/lean/` なので、リポジトリ直下の作業用 worktree（`.ensemble/worktrees/`、`.claude/worktrees/`）の複製は混ざらない（2026-12-09 に確認）。`index` が `consulted` でない空の結果は、不在の証明にならない。無いことを確かめるときは、該当する `inductive`／`structure` の定義を直接読む |

`lean_references`（変更の及ぶ範囲を見る）は、まだ試していない。
