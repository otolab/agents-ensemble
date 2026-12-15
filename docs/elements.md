# 構成要素

> **参照:** skill、worker、profile、Issue、PR などの概念と関係の概要。user team profile の配置・解決順の正本は [user-teams.md](user-teams.md)、config の詳細は [config.md](config.md) です。

## skill（作業スキル）

- 基本的にこれに沿って進む
- 改善フローは**最後**（SKILL / CASE_STUDIES 更新）
- レビュー用 Skill を独立して作る場合あり（例: `config-checker-fix` + `config-checker-fix-review`）

| 文書 | 役割 |
|------|------|
| `SKILL.md` | 手順・原則（作業中） |
| `CASE_STUDIES.md` | 過去の型（作業後に読み返す） |

## worker

- **思い込みを減らす**ため、種別ごとに独立 session で起動する
- 共有は **Issue / PR / ファイル**
- conductor が種別・Skill・起動文書を与えて制御する

| 種別（例） | 役割 | worktree |
|-----------|------|----------|
| implementer | 実装・Issue・PR・対応・依頼・クローズ | Issue worktree（既定） |
| reviewer | 独立検証 | 既存に入る |
| librarian | ドキュメント整備・所在調査 | profile の `workspace` で別 cwd 可 |
| architect | 設計の相談（助言のみ。コードを書かない・探索しない） | Issue worktree（参照のみ） |

種別はプロファイルで定義する。Skill と worker 用システムプロンプトを返す。

## プロファイル（team-profile）

team-profile は **チーム体制・役割分担・起動文書**の正本（Skill の `skills/` に相当する概念は `teams/`）。スキーマは現行 `Profile`（`workers` / `agents` / `materials` / 任意 `meta`）をそのまま使う。

### 4 層の配置

| 層 | パス | 優先度 |
|----|------|--------|
| プロジェクト | `<repo>/.ensemble/teams/<name>/profile.yaml` | 最高 |
| ユーザ | `~/.ensemble/teams/<name>/profile.yaml` | ↑ |
| 同梱 | `profiles/<name>/profile.yaml`（`build` で `dist/profiles/` にコピー） | ↑ |
| レガシー | `<repo>/profiles/<name>/profile.yaml`（非推奨） | 最低 |

`--profile <name>` の名前解決は上記優先順。パス指定（`.yaml` / `/` / 絶対パス）は従来どおり。

デフォルト profile の優先順位（全設定の正本は [settings.md](settings.md)）:

| 順 | ソース |
|----|--------|
| 1 | CLI `--profile <ref>` |
| 2 | 環境変数 `ENSEMBLE_DEFAULT_PROFILE`（空文字は未設定扱い） |
| 3 | `.ensemble/config.yaml` の `profile.default`（project > user merge） |
| 4 | 同梱 `profiles/implementer-and-reviewer-v2/`（`default` エイリアス） |

`ENSEMBLE_DEFAULT_PROFILE` の値は `--profile` と同じ解釈（名前またはパス）。
- 一覧: `ensemble profiles list`（`id` は `name@source` 形式。workspace 欠損の profile は `unusable`）
- 同梱 profile: 既定の `implementer-and-reviewer-v2` のほか、v1 の `implementer-and-reviewer`、設計相談役 architect を加えた `with-architect`、`ensemble run` 向けの `workspace-research`
- ユーザ層の規約と同梱 profile の説明: [user-teams.md](user-teams.md)
- 設計判断: [ADR 0018](adr/0018-team-profile-four-layer-resolution.md)

### ensemble 共通設定（config.yaml）

harness 横断設定（profile 既定・**ACP（preset・env・model catalog / tag mapping）**・session 既定・GitHub 認証 / monitor 等）の正本。team-profile とは別ファイル。解決順と全キー: [config.md](config.md)、設計判断: [ADR 0020](adr/0020-ensemble-config-setting-resolution.md)。

**Codex profile**（`codex --profile litellm` 等）は Codex CLI の世界の用語であり、ensemble の team profile とは無関係。LiteLLM 等の worker ACP 設定は `config.yaml` の `acp` 系に書く（[config.md § ACP spawn env](config.md#acp-spawn-envacpenv)）。

### フィールド

- `meta` … 任意。一覧・選択 UI 向け（`id` / `title` / `summary` / `modes`）。未指定時はディレクトリ名等でフォールバック
- `meta.modes` … 任意。対象とする入口を `[issue]`、`[run]`、`[issue, run]` のように宣言する。空配列、重複、未知の値は無効。省略は対応範囲が未指定であり、両対応を意味しない。`ensemble profiles list` は text と JSON で宣言済み・未指定・不正を区別する（JSON は `modesStatus`）。これは選択の目安であり、宣言と異なる入口からの起動を制限しない。既存 profile の省略時の起動動作も変わらない。
- `agents.<kind>` … agent の modular-prompt 拡張（`prompt` インライン / `promptFile` 外部 YAML）。未指定時は ensemble base のみ
- `workers` … セッションに登録する worker（`name` + `kind`）。ACP attach は `session.lazyWorkers` によりセッション開始時または初回指示時に行う。`- ping` は name=kind の省略形
- `workers[].workspace` … **任意**。その worker の ACP 起動 cwd（`agent acp` の `session/new` / `session/load`）。**Issue worktree（`--repo-root` + Issue から導出）とは別概念**。省略時はセッション共通の Issue worktree を使う。`~` / `~/...` は homedir() で展開。相対パスは profile ディレクトリ（`./` / `../`）または repo-root 基準
- `workers[].modelTag` … **任意**。その worker インスタンスが使う ACP model tier。組み込み team の推奨語は `high` / `default` / `low` / `lite` で、それ以外の文字列（空文字・空白のみを含む）も使えます。省略時と kind 文字列 shorthand は `default`。worker 名や kind ごとの model ID は profile に書かない
- team profile に preset / spawn env / model ID の直書きはない。旧 `acp` / `workers[].acp` は引き続きエラー。ACP preset・spawn env・model catalog・tag mapping の正本は [ensemble config](config.md) の `acp` 設定
- `conductor` … **任意**。`backend`（`cursor` | `pi`）、`builtinTools`、`piSkills`（Pi backend のみ）を指定。`builtinTools` / `piSkills` は省略・未指定は有効、`false` のみ無効。制御の正本は profile であり、`config.yaml` や worker ACP には同キーを設けない
- `conductor.reflection` … **任意**。一定の自律ターンごとに conductor に振り返りを促す。設定と再開時の扱いは [user-teams.md](user-teams.md#conductor-の定期的な振り返り) を参照
- Skill は profile に固定しない。materials で自然言語指示し、worker が必要に応じて読み込む

`materials` の各項目は `kinds` を省略すると全 agent に同梱され、`kinds: [conductor, reviewer]` のように指定すると列挙した kind の compile 結果だけに同梱されます。指定した kind は `agents` のキーまたは `workers[].kind` に存在する必要があります。

## issue

- 調査・検討・結果を**簡潔に、頻繁に**コメント
- description は checkbox の check 以外は基本触らない

## PR

- 差分 + レビューと対応の履歴
- description も Issue と同様

## auto-docs

- 汎用ナレッジのレジストリ（例: `karte-auto-docs`）
- `search-docs` 活用。作業時にも読める
- ケースによって更新（別 PR もあり）

## レビューの注意

- 味見で終わらない。背景・波及の調査が本筋
