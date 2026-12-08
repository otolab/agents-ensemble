# ADR 0100: 下部の Lean を `formal/lean/` にまとめ、Lake の root を `formal/lean/` に戻す

- Status: accepted
- Date: 2026-12-09
- Related: [ADR 0092](0092-contract-based-three-layer-formalization.md), [ADR 0086](0086-lean-formal-model-for-dispatch-flow.md), [動かしてみての誤解と修正案 N-14・N-15](../contract-layers/revision-notes.md)

## Context

[ADR 0092](0092-contract-based-three-layer-formalization.md) §5 は、下部の Lean を TypeScript のソースの隣（`packages/<pkg>/src/…/Contract.lean`）に置き、そのために Lake の project root をリポジトリルートにした。動かしてみて、次の 2 つが分かった。

- **一般的でない配置は、agent を迷わせる。** Lean がソースツリーに散っていると、下部がどこに、いくつあるのかを一覧できる場所が `lakefile.toml` の `roots` だけになる。下部を 1 モジュールだけだと思い込んだまま調査が進んだ例があった（revision-notes N-14）。
- **リポジトリルートを Lean の root にすると、関係のないファイルが巻き込まれる。** Lean の道具（検索など）がリポジトリ全体を対象にし、作業用 worktree の複製などが結果に混ざって読みにくくなる。

## Decision

1. **Lean はすべて `formal/lean/` に置く。** Lake の project root（`lakefile.toml`、`lake-manifest.json`、`lean-toolchain`）も `formal/lean/` に置く。
2. **下部は `formal/lean/Packages/` に、ソースと同じディレクトリ構造で置く。** `packages/xxx/src/yyy/index.ts` に対する下部は、`formal/lean/Packages/xxx/src/yyy/` の下に置く。
3. **下部とソースモジュールの対応は変えない。** 下部はソースモジュールごとに 1 つである。変わるのは置き場だけである。
4. **対応を一覧できる索引を置く。** `formal/lean/Packages/README.md` に、下部とソースのディレクトリの対応を書く。

ADR 0092 のうち、置き換えるのは §5 の「ソースの隣に置く」「root はリポジトリルート」の 2 点だけである。命名（`Contract.lean`／`ContractChecks.lean`、PascalCase）、library 名（`Ensemble`、`Packages`）、`roots` の明示列挙、module 名に path を含めること、`lake build --wfail` は、そのまま有効である。module 名は `formal/lean/Packages/` からの相対 path で決まり、これまでの `packages/` からの相対 path と同じになる。

## Consequences

- 下部の一覧が、ディレクトリを見れば分かるようになる。Lean の道具の対象が `formal/lean/` に閉じる。
- ADR 0092 §5 が root をリポジトリルートにした理由（lean-lsp-mcp が `packages/` 配下のファイルを扱えない）は、下部を `packages/` に置かなくなるので当たらなくなる。
- **失うもの**: ソースのディレクトリを見ても、下部があることは分からなくなる。ADR 0092 と方法論の本体が同居の理由としていた「実装を変えるときに仕様を見落とさない」は、配置では支えられなくなる。当面は索引（Decision 4）で補う。ソース側から下部を指す印を置くかどうかは、決めていない。
- `lake` を呼ぶ場所（CI、照合のテスト）は、`formal/lean/` を作業ディレクトリにする。
