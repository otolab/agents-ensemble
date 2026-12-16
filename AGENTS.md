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
| [docs/contract-layers.md](docs/contract-layers.md) | 動いているがこんがらがったコードを、Lean の契約（上部・下部・中間）を足場に設計し直し、リファクタリングする方法論（出発点・目的・考え方・進め方）。局面ごとの手順書は [docs/contract-layers/](docs/contract-layers/README.md) |
| [.agents/skills/contract-layers/SKILL.md](.agents/skills/contract-layers/SKILL.md) | 上記の作業スキル。契約を書く・組み替える作業と、契約を固定してコードを直す作業で使う |
| [docs/development.md](docs/development.md) | 開発環境・テスト・ブランチ運用の注意 |

作業の記録・受け入れ条件は **GitHub Issue** を正本とする。

## リポジトリのスキル

`.agents/skills/` に、このリポジトリ固有の作業スキルを置いている。該当する作業に入るときは、各スキルの `SKILL.md` を読んでから始める。

| スキル | 使う場面 |
|------|------|
| [contract-layers](.agents/skills/contract-layers/SKILL.md) | 動いているがこんがらがったコードを、Lean の契約を足場に設計し直し、リファクタリングする作業。formal/lean/ に契約（上部・下部・中間）を書く・組み替える作業も、その契約を固定して TypeScript の実装を直す・テストの期待値を決める・レビューする作業も含む。方法論の正本は [docs/contract-layers.md](docs/contract-layers.md) |
| [contract-layers-conductor](.agents/skills/contract-layers-conductor/SKILL.md) | contract-layers の方法論に基づく Issue を conductor として割り振り・見届けるとき。Issue がどの周（契約を書く周か、契約を固定してコードを直す周か）の作業かを読み、作業者に求める成果、人へ返す判断、成果の読み方と確かめ方、大きな移行の段階の進め方を扱う |

## PR 完結性と認証統合

PR は受け入れ条件だけでなく、変更が及ぶ利用者向け文書・運用導線まで完結させる。Pi backend の `ensemble auth` 統合は [Issue #356](https://github.com/otolab/agents-ensemble/issues/356) で実装済みであり、この PR は既存の backend 分岐を再利用する。builtin Pi worker の認証 root は `conductor.pi.agentDir` と揃える。実効 Pi root と旧保存先からの移行は [config.md](docs/config.md#pi-worker-runtime) を参照する。ただし受け入れ条件は Issue の目的のためにある。是正が PR の範囲やコストに見合わないときは、条件を黙って緩めず、オペレータに諮る。レビュー時の判断基準は [PR レビュー手順](docs/prompts/pr-review.md) を参照する。
