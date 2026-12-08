# AGENTS.md

このリポジトリで作業・レビューするエージェント（および人間）向けの索引。

文書の種類と更新ルールは [docs/documentation-policy.md](docs/documentation-policy.md) を正本とする。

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
| [docs/contract-layers.md](docs/contract-layers.md) | 契約ベースの三層（上部・下部・中間）の形式化とリファクタリングの方法論（目的・考え方・進め方）。局面ごとの手順書は [docs/contract-layers/](docs/contract-layers/README.md) |
| [.agents/skills/contract-layers/SKILL.md](.agents/skills/contract-layers/SKILL.md) | 上記の作業スキル。Lean の契約化・ズレの分類で使う |
| [docs/development.md](docs/development.md) | 開発環境・テスト・ブランチ運用の注意 |

作業の記録・受け入れ条件は **GitHub Issue** を正本とする。

## リポジトリのスキル

`.agents/skills/` に、このリポジトリ固有の作業スキルを置いている。該当する作業に入るときは、各スキルの `SKILL.md` を読んでから始める。

| スキル | 使う場面 |
|------|------|
| [contract-layers](.agents/skills/contract-layers/SKILL.md) | Lean の契約（上部・下部・中間）と既存コードの突き合わせ、`Contract.lean` の作成、ズレの分類。方法論の正本は [docs/contract-layers.md](docs/contract-layers.md) |

## PR 完結性と認証統合

PR は受け入れ条件だけでなく、変更が及ぶ利用者向け文書・運用導線まで完結させる。Pi backend の `ensemble auth` 統合は [Issue #356](https://github.com/otolab/agents-ensemble/issues/356) で実装済みであり、この PR は既存の backend 分岐を再利用する。builtin Pi worker の認証 root は `conductor.pi.agentDir` と揃える。現行の未指定時には独自 `ENSEMBLE_USER_ROOT` による既知の不一致があり、保証を満たすための是正は [Issue #1097](https://github.com/otolab/agents-ensemble/issues/1097) で別途扱う。条件と明示設定は [config.md](docs/config.md#pi-resource-root) を参照する。ただし受け入れ条件は Issue の目的のためにある。是正が PR の範囲やコストに見合わないときは、条件を黙って緩めず、オペレータに諮る。レビュー時の判断基準は [PR レビュー手順](docs/prompts/pr-review.md) を参照する。
