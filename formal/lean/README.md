# Lean 形式モデル

このディレクトリでは、ツールの理想設計、外部への仮定、それをコードの実体へつなぐ設計を Lean で記述します。理想モデルだけで、ツールの外形から内部設計・組み立て・性質までを読みます。外部相手への依存は External の仮定・要求として表します。Packages はコードのモジュールと対になる現実モデルを置き、Bridges は理想モデルを現実モデルで置換・接続する関係を扱います。

## 理想モデル：ツールの理想設計

理想モデルは、各ツールの独立した外形と、その内部設計・組み立て・証明です。

既存モデルには理想の組み立ての証明や一般定理・例があります。一方、Ensemble の骨組みと旧 Flow、OperatorAgent の骨組みと既存の対話モデルなど、各ツールの外形と内部構造としての整理が残っています。それぞれの設計・性質と、骨組みとの関係を各入口から辿れます。

- [Ensemble](Ensemble/README.md)：作業の場と席
- [OperatorAgent](OperatorAgent/README.md)：人との対話と共有スレッド

## 外部：External

[External](External/README.md) は、自前のシステムが依存する意思決定者・runtime・保存などの仮定や要求を扱います。

現在は外部相手の仮定の mock、採用する要求の契約、実物の観測モデルが併存し、それらの関係には整理が残っています。既存の要求・観測とその対応は External の入口から辿れます。

## 橋渡し：Bridges

[Bridges](Bridges/README.md) は、理想モデルのモジュールを現実モデルで置換・接続する関係を扱います。

現在の Bridges には接続だけでなく、コード対応モデル、理想モデルの性質、有限照合道具も混在しています。[配置表](Bridges/PLACEMENT.md)は既存資産と整理先の候補を示し、整理は [#1299](https://github.com/otolab/agents-ensemble/issues/1299) で追跡しています。パスや比較・合成という形式だけでは責務を決めません。

## 現実モデル：Packages

[Packages](Packages/README.md) はコードのモジュールと対になる現実モデルを置きます。主モデルの `src/` は製品の `packages/<package>/src/` と同型の構造に置きます。

現在はコード対応モデルの一部が Bridges に残り、`src/` に対応する配置に揃っていません。既存の対応先と確認範囲は Packages の入口から辿れます。

## 読み方と利用

[三層の方法論](../../docs/contract-layers.md) · [作業スキル](../../.agents/skills/contract-layers/SKILL.md) · [作業規約・ビルド](CONVENTIONS.md) · [理想・現実・実装の対応](BRIDGE.md) · [有限 trace 照合](TRACE-COMPARISON.md) · [棚卸し](INVENTORY.md) · [歴史資料](historical/README.md)

Lake の設定と版は [`lakefile.toml`](lakefile.toml)・[`lean-toolchain`](lean-toolchain)、共通型は [`ContractTypes.lean`](ContractTypes.lean)。入口や target の詳細は各 README と Lake 設定を参照してください。
