# AGENTS.md

このリポジトリで作業・レビューするエージェント向けの索引。

文書の種類と更新ルールは [docs/documentation-policy.md](docs/documentation-policy.md) を正本とする。

## 文書検索

必要な文書を探す場合は、ローカルのベクトル文書検索エンジンsearch-docsを導入しているのでこれを1st choiceとして利用すること。

## システムの正本

| 文書 | 内容 |
|------|------|
| [docs/architecture.md](docs/architecture.md) | 現行の技術構成 |
| [docs/conductor-dispatch-lifecycle.md](docs/conductor-dispatch-lifecycle.md) | conductor dispatch の状態・遷移・利用者保証 |
| [docs/session-logging.md](docs/session-logging.md) | セッションのログ・表示 |
| [docs/adr/](docs/adr/README.md) | 設計判断の履歴（ADR。本文は不変） |
| [docs/README.md](docs/README.md) | 各テーマの正本マップ |

## 作業手順

| 文書 | 内容 |
|------|------|
| [docs/prompts/pr-review.md](docs/prompts/pr-review.md) | PR レビューの観点・完結性・チェックリスト |
| [docs/prompts/issue-workflow.md](docs/prompts/issue-workflow.md) | Issue 作業フローの参考フレーム |
| [docs/prompts/worker-bootstrap.md](docs/prompts/worker-bootstrap.md) | worker 起動プロンプトのパターン例 |
| [docs/prompts/release.md](docs/prompts/release.md) | changeset・Release PR・npm 公開 |
| [docs/contract-layers.md](docs/contract-layers.md) | 動いているがこんがらがったコードを、Lean の契約（上部・下部・中間）を足場に設計し直し、リファクタリングする方法論（出発点・目的・考え方・進め方）。局面ごとの手順書は [docs/contract-layers/](docs/contract-layers/README.md) |
| [.agents/skills/contract-layers/SKILL.md](.agents/skills/contract-layers/SKILL.md) | 上記を作業ごとの手順に落としたスキル。三層の概念と位置づけを `SKILL.md` に、作業ごとの進め方を個別のファイルに置く |
| [docs/development.md](docs/development.md) | 開発環境・テスト・ブランチ運用の注意 |

作業の記録・受け入れ条件は **GitHub Issue** を正本とする。

## リポジトリのスキル

`.agents/skills/` に、このリポジトリ固有の作業スキルを置いている。該当する作業に入るときは、各スキルの `SKILL.md` を読んでから始める。

| スキル | 使う場面 |
|------|------|
| [contract-layers](.agents/skills/contract-layers/SKILL.md) | 動いているがこんがらがったコードを、Lean の契約（上部・下部・中間）を足場に設計し直し、リファクタリングする作業。最上部を決める、上部を書く、既存の実装から下部を書き起こす、中間でつなぐ、照合する、ズレを分類する、境界を切り出す、設計を組み替える、契約を固定してコードを直す、下部のモデルからコードを書く、契約を移す・整理する、成果をレビューする、それらを conductor として組み合わせて割り振り見届ける、のどれにも使う。`SKILL.md` で三層の位置づけと作業の一覧を読み、作業ごとのファイルへ進む。方法論の原本は [docs/contract-layers.md](docs/contract-layers.md) |

## temporary directory

一時的な作業領域として、 `.tmp/` の下にディレクトリを作成して使うこと。
