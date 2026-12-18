# ドキュメント

> **正本:** agents-ensemble の文書索引と、各テーマの正本マップ。

文書の種類・更新ルールは [documentation-policy.md](documentation-policy.md) を参照する。

## 正本マップ

同じテーマを複数の文書で説明する場合も、次の文書を正本とする。

| テーマ | 正本 | 補足 |
|--------|------|------|
| CLI の入口・最小クイックスタート | [cli/README.md](cli/README.md) | npm の `@agents-ensemble/cli` README の生成元 |
| 設定全体・環境変数・解決順 | [settings.md](settings.md) | CLI / env / config / profile / TUI と user-wide instructions |
| `config.yaml` の書き方・MCP | [config.md](config.md) | `.ensemble/config.yaml` と `mcp.json` のスキーマ |
| TUI とオペレータ入力の利用者向け挙動 | [operator-input.md](operator-input.md) | live harness UDS と watch snapshot の利用者向け説明は [live-open-question-control-api.md](live-open-question-control-api.md) |
| TUI scrollback の検出設計・端末制約 | [tui-scrollback-detection.md](tui-scrollback-detection.md) | native viewport 検出、tmux adapter、A+B の設計境界 |
| Pi conductor の初回セットアップ・認証 | [pi-conductor-setup.md](pi-conductor-setup.md) | backend、resource root、provider login、復旧の利用者向け正本。全体設定は [settings.md](settings.md)、resource の詳細は [config.md](config.md) |
| 認証トークンの全体解決 | [settings.md](settings.md) | Pi の利用者向け導線は [pi-conductor-setup.md](pi-conductor-setup.md)、`config.yaml` の認証関連キーは [config.md](config.md) |
| builtin Pi worker sandbox の限界 | [builtin-pi-worker-security-limits.md](builtin-pi-worker-security-limits.md) | 対象・設定・未検証事項 |
| conductor メッセージの基本経路 | [conductor-message-flow.md](conductor-message-flow.md) | ソースから Agent 入力までの流れと判断への入口 |
| conductor dispatch lifecycle | [conductor-dispatch-lifecycle.md](conductor-dispatch-lifecycle.md) | 状態の正本、現行遷移、関数対応、利用者保証、transition core / 実行層、conductor–operator event contract |
| conductor send の再接続・失敗後の recovery 設計 | [conductor-auth-reconnect.md](conductor-auth-reconnect.md) | 認証設定そのものの正本ではない |
| 現行の技術構成 | [architecture.md](architecture.md) | 判断の履歴は ADR |
| builtin Pi worker の動作制限・承認の流れ | [builtin-pi-worker-restrictions.md](builtin-pi-worker-restrictions.md) | 制限の層、harness・conductor・オペレータへのエスカレーション、保証しない範囲。設定ファイルの書き方は [config.md](config.md) |
| モデル判定 | [model-judge.md](model-judge.md) | 独立 API、builtin Pi worker の設定・制限とテスト |
| Pi codemode の実行・観測境界 | [pi-codemode.md](pi-codemode.md) | 固定版 Pi の tool 仲介・記録と ensemble の利用構成 |
| 形式モデル | [索引](../formal/lean/README.md)、[作業規約](../formal/lean/CONVENTIONS.md)、[抽象仕様](../formal/lean/Ensemble/Flow/README.md) | Lean による dispatch フローのモデル |
| 形式化の方法論（契約ベースの三層） | [contract-layers.md](contract-layers.md) | 目的と考え方、上部・下部・中間の定義、循環と次の手の決め方、記録の置き場。局面ごとの手順書（導入、契約の引き上げ）は [contract-layers/](contract-layers/README.md)。導入の判断は [ADR 0092](adr/0092-contract-based-three-layer-formalization.md)、作業の観点はスキル [`.agents/skills/contract-layers/`](../.agents/skills/contract-layers/SKILL.md) |
| テスト分類・実行条件 | [testing-strategy.md](testing-strategy.md) | コマンド、追加条件、fixture と環境変数、CI 範囲 |
| 開発環境・テスト実行 | [development.md](development.md) | worktree・pnpm・ブランチ運用の注意 |
| 文書の更新ルール | [documentation-policy.md](documentation-policy.md) | ADR 不変性・索引の役割 |

## 利用者向け（CLI）

| 文書 | 内容 |
|------|------|
| [cli/README.md](cli/README.md) | インストール・認証準備・最小クイックスタート・利用者向け doc 索引 |
| [pi-conductor-setup.md](pi-conductor-setup.md) | Pi conductor の backend 選択、resource root、provider 認証、`auth/models` CLI、障害復旧 |
| [builtin-pi-worker-security-limits.md](builtin-pi-worker-security-limits.md) | builtin Pi worker の sandbox の対象・既定・限界 |
| [settings.md](settings.md) | CLI / 環境変数 / config / profile / TUI の設定一覧と解決順（設定全体の正本） |
| [config.md](config.md) | `.ensemble/config.yaml` の配置・書き方・スキーマ・MCP 設定（config の正本） |
| [operator-input.md](operator-input.md) | TUI のレイアウト、オペレータ入力、post-loop の利用者向け契約 |
| [conductor-dispatch-lifecycle.md](conductor-dispatch-lifecycle.md) | conductor dispatch の状態・遷移・利用者保証と operator event contract |
| [live-open-question-control-api.md](live-open-question-control-api.md) | 稼働中 harness の Open Question / watch `session.observe` / operator message UDS API と最後の成功応答取得（未応答は `message: null`）。watch は保存 snapshot に fallback し、直接 live control は fallback しない |
| [tui-terminal-compatibility.md](tui-terminal-compatibility.md) | TUI の端末 × layout × resize / IME / scrollback の確認マトリクスと更新手順 |
| [tui-scrollback-detection.md](tui-scrollback-detection.md) | scrollback 閲覧検出の設計・端末別 C 可否・副作用 |
| [cli-text-input-keybindings.md](cli-text-input-keybindings.md) | TUI 入力ショートカットの実装階層・対応状況（参照） |
| [user-teams.md](user-teams.md) | `~/.ensemble/teams/` の user team profile の配置・解決順 |
| [conductor-auth-reconnect.md](conductor-auth-reconnect.md) | reconnect、失敗後の入力確認と再開（設計正本） |

## 運用・可観測性

| 文書 | 内容 |
|------|------|
| [session-logging.md](session-logging.md) | stdout / stderr / TUI / 終了 JSON の出力チャネルと SessionLogger |
| [session-metrics.md](session-metrics.md) | 終了サマリ、usage、worker 状態などのメトリクス |
| [token-usage-semantics.md](token-usage-semantics.md) | LLM usage の意味、外部ツールとの対応、TTY / export 整形、provider 課金との違い |

## 設計・アーキテクチャ

| 文書 | 内容 |
|------|------|
| [architecture.md](architecture.md) | operator-agent、Cursor SDK / Pi conductor、ACP worker の現行技術アーキテクチャ |
| [pi-codemode.md](pi-codemode.md) | 固定版 Pi の codemode の実行・観測境界と ensemble の利用構成 |
| [conductor-message-flow.md](conductor-message-flow.md) | 情報の発生から conductor Agent に渡すまでの基本経路 |
| [conductor-dispatch-lifecycle.md](conductor-dispatch-lifecycle.md) | conductor dispatch の状態所有者・関数対応・利用者保証・core / execution 境界 |
| [contract-layers.md](contract-layers.md) | 契約ベースの三層（上部・下部・中間）による形式化とリファクタリングの方法論 |
| [elements.md](elements.md) | skill、worker、profile、Issue、PR などの構成要素 |
| [orchestrator.md](orchestrator.md) | conductor / orchestrator の責務の整理 |
| [harness-events.md](harness-events.md) | harness の SessionLogEvent / SessionEvent と出力語彙 |
| [builtin-pi-worker-restrictions.md](builtin-pi-worker-restrictions.md) | builtin Pi worker の制限の層、承認の流れ、保証しない範囲 |
| [adr/](adr/README.md) | 設計判断の履歴（ADR）と不変性ルール |

## 開発者向け

| 文書 | 内容 |
|------|------|
| [development.md](development.md) | ローカル開発・テスト・worktree・ブランチ運用の注意 |
| [testing-strategy.md](testing-strategy.md) | テストコマンド・追加条件・fixture と環境変数・CI 範囲 |
| [tui-ink-upgrade.md](tui-ink-upgrade.md) | Ink / React / `ink-testing-library` 更新時の TUI resize 回帰ゲート |
| [modular-prompt.md](modular-prompt.md) | modular-prompt のセクション分担と実装との一致 |
| [../AGENTS.md](../AGENTS.md) | エージェント向け索引 |

## 作業手順（prompts）

システム仕様の正本ではない。手順の索引は [prompts/README.md](prompts/README.md)。

| 文書 | 内容 |
|------|------|
| [prompts/pr-review.md](prompts/pr-review.md) | PR レビューの観点・完結性 |
| [prompts/issue-workflow.md](prompts/issue-workflow.md) | Issue 作業フローの参考フレーム |
| [prompts/worker-bootstrap.md](prompts/worker-bootstrap.md) | worker 起動プロンプトのパターン例 |
| [prompts/release.md](prompts/release.md) | changeset・Release PR・npm 公開 |
| [../.agents/skills/contract-layers/SKILL.md](../.agents/skills/contract-layers/SKILL.md) | 契約ベースの三層リファクタリングの作業スキル（三層の位置づけと、作業ごとの進め方） |

## 参考

| 文書 | 内容 |
|------|------|
| [design.md](design.md) | 設計の大原則、resume で引き継ぐもの、固くしないもの（参照） |
