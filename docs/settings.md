# 設定値リファレンス

> **正本:** `ensemble` の CLI / 環境変数 / config / profile / TUI 設定の対応表と解決順。本書の `config.yaml` スキーマ詳細は [config.md](config.md) を参照します。

## 設定の層

| 層 | 正本 | 用途 |
|----|------|------|
| **CLI フラグ** | `ensemble issue` 等 | invocation 単位の明示上書き |
| **環境変数** | シェル / CI | 一時上書き・秘密情報・自動化注入 |
| **明示 user config** | `--config <path>` | 指定時は標準 user config の代わりに使う |
| **project config** | `<repoRoot>/.ensemble/config.yaml` | リポジトリ単位の既定 |
| **user config** | `~/.ensemble/config.yaml` | マシン全体の既定 |
| **user instructions** | `~/.ensemble/AGENTS.md` | profile に依存しない conductor / worker 共通の運用前提 |
| **team profile** | `profile.yaml`（[elements.md](elements.md)） | worker 構成・workspace（**ACP は含まない → [config.md](config.md)**） |
| **Codex profile** | `~/.codex/config.toml` + `codex --profile` | Codex CLI の profile（ensemble team profile とは無関係） |
| **MCP** | `config.yaml` / `.agents/mcp.json` / `~/.ensemble/mcp.json` | Issue conductor は `conductor.mcp.servers` で選択し、定義を project > user で merge（[config.md § Conductor MCP](config.md#conductor-mcp-設定mcpjson)）。operator-agent は専用 profile から user 定義を明示選択（[config.md](config.md#operator-agent-の-mcp-選択)） |
| **コード default** | `packages/core/src/config/defaults.ts` 等 | config 未作成時のフォールバック |

config は default → 選択された user config → project config（読み込み有効かつ project を許可した場合）の順に **deep merge** します。`--config <path>` を指定した場合は明示ファイルを user config 層として使い、標準 user config は読み込みません。project config は `config.loadProjectConfig` が有効で project が許可済みの場合に適用され、同じキーは project config が優先します。この toggle は選択された user config から解決するため、明示ファイルにも指定できます。秘密情報（token 本体）は **config に平文で書かない**（[config.md](config.md)）。

### project の信頼判断

`ensemble issue` と `ensemble run` は起動時に project root を決め、その project の設定を自動で読み込む前に確認します。`--repo-root` の指定がなければ起動時の cwd が root です。Git の top-level を自動探索せず、保存キーには root の実体パスを使います。親ディレクトリの許可は継承せず、同じ remote の別 clone も別の project です。session が Issue worktree に移っても、元の起動 root の判断を使います。

未確認の対話起動では `y` で許可、`n` で拒否を保存できます。Enter は保存せず user-only で続行します。非対話の未確認も暗黙に許可・保存しません。未確認または拒否時、session は project の `.ensemble` の config・名前による profile・Pi resource と `.agents/mcp.json` などの自動読み込みを行わず、user / bundled 側で続行します。必須 profile が user / bundled にない場合は、その理由を示して停止します。

```sh
ensemble trust status --repo-root /path/to/project
ensemble trust allow  --repo-root /path/to/project
ensemble trust deny   --repo-root /path/to/project
ensemble trust reset  --repo-root /path/to/project
```

`status` は実体パス、直接保存された判断（未確認 / 許可 / 拒否）と実効状態を表示します。`reset` は判断を削除します。保存先は `<Ensemble user root>/project-trust/trust.json` で、Pi 単独の trust store とは別です。変更は次回起動・再開で読み直され、稼働中の process を遡及停止しません。

`--config` などで明示したファイルや user 設定による明示参照は従来の user 層の契約で扱い、自動探索とは区別します。この判断はファイルアクセスの隔離ではありません。Pi builtin worker と adapter の制限は [Pi resource root](config.md#pi-resource-root) を参照してください。

Ensemble の user root は、core API の明示 `userEnsembleRoot` > 明示 `home` の `.ensemble` > 非空の `ENSEMBLE_USER_ROOT` > OS home の `.ensemble` の順です。`HOME` だけを変更しても継承された `ENSEMBLE_USER_ROOT` より優先されません。標準 user config などの配置と merge は [config.md](config.md#配置と解決順)、テストでの注意は [testing-strategy.md](testing-strategy.md#setup-と環境変数) を参照してください。

Issue session の SessionResumeStore、Open Question / session-state YAML、tool-call 履歴、Pi conductor transcript は `<user root>/sessions/github.com/<owner>/<repo>/`（既定 `~/.ensemble/sessions/...`）を正本にします。新規作成・通常 flush は canonical slug 側だけに行います。

ResumeStore の探索は全ローカル canonical slug を `repoRoot` の一致条件なしで調べます。関連する YAML・tool-call・Pi transcript も canonical slug だけを読みます。未移行の path-hash / project-local data は通常の session 操作では見えず、必要に応じて [一括 inventory / copy 手順](session-logging.md#legacy-data-の一括-inventory-copy)で明示移行します。

operator-agent の新規 state は user 層に保存します。既定 config は従来の `operator-agents/<profile>/` を使い、別 config は canonical file path の SHA-256 ごとに workspace / watch / scheduling state と lock を分けます。conversation record / Pi transcript は `operatorAgentId` ごとの global 保存です。暗黙の会話選択は選択中 config の record に限り、`--resume <id>` は config をまたいで明示的に選べます。Issue session list は user root の全 canonical slug を対象にし、profile `include` と `--repo-filter` を適用します。project `.ensemble/` は team profile と repo 固有 config / Pi resources を置く層です。isolated worktree は Git の repo 登録に加え、現行の解決・再利用処理が project-local path を前提とするため `<repoRoot>/.ensemble/worktrees/issue-N` に残します。[ADR 0044](adr/0044-user-scoped-runtime-storage.md) は以前の path-hash 配置を記録しています。

`ensemble issue --resume` / `--continue` は canonical slug の data だけを読みます。path-hash / project-local legacy data は runtime で lazy promotion せず、[migration tool](session-logging.md#legacy-data-の一括-inventory-copy) を使って明示的に inventory / copy します。migration は source を削除せず、異なる destination を上書きしません。

## 解決パターン

すべての項目が同じ順序ではない。実装は `packages/core/src/config/resolve-settings.ts` の `resolve*Setting` か、各機能の専用解決関数に従う。

### パターン A — Phase 1 横断（env あり）

```
CLI > 環境変数 > project config（読み込み有効時） > 選択された user config > コード default
```

`profile.default` / `conductor.model` / `conductor.reasoning` / `acp.defaultPreset` など。設計判断は [ADR 0020](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0020-ensemble-config-setting-resolution.md)。

`conductor.backend` はこの順序の例外で、profile > merged config > `pi` の順に解決します。clone 後の初回利用では `ensemble setup` を実行すると、conductor の backend と Pi の model / 認証をまとめて用意できます。worker の ACP preset は別設定で、既定の Cursor ACP と各 worker CLI の認証をそのまま使います。

`conductor.reasoning` は `ensemble issue` で `--reasoning` > `CONDUCTOR_REASONING` > merged config の順に解決します。operator-agent は専用の `ENSEMBLE_OPERATOR_AGENT_REASONING` > 選択 profile > `common.conductor` を使い、generic 設定は継承しません。値がなければ reasoning を渡さず Pi / Cursor の既定に任せます。Pi は選択 model が対応する native thinking level を検証し、Cursor は SDK model catalog から対応 parameter を一意に特定できる場合に適用します。値・未対応時の扱いは [config.md § Conductor reasoning](config.md#conductor-reasoning) を参照してください。

conductor model は `ensemble issue --model` / `RunConductorSessionOptions.modelId` > `CONDUCTOR_MODEL_ID` > merged config の `conductor.model` > backend default の順で解決します。`runConductorSession` の直接呼び出しでも同じ選択値を conductor factory の create / resume に渡します。コード既定の `conductor.model: default` は Pi では選択値を上書きせず、Pi resource の `settings.json` にある `defaultProvider` / `defaultModel`（互換 alias の `model` / `modelId` を含む）からモデルを選びます。したがって config がない初回利用では `ensemble setup` で保存した Pi settings が推奨経路です。Pi settings と明示 model のどちらにも選択できるモデルがない場合は、Pi が起動前に設定方法を示すエラーを返します。Cursor では `default` は Auto を表します。custom factory では config またはコード上の既定値だけで `default` になった場合、従来どおり `modelId: undefined` を渡して factory 自身の既定値を使います。API の明示値または環境変数が `default` / `auto` を選んだ場合は `'default'` を渡し、その優先順位を保てるようにします。

`ensemble issue` は `--config <path>` を受け付けます。指定したファイルが user config 層を置き換え、標準 user config は読み込みません。project config の読み込みは `config.loadProjectConfig` と上記の信頼判断の両方で制御し、読み込む場合は同一キーで project config が優先されます。明示ファイルに toggle がなければ default の `true` が使われます。operator-agent にも専用の `--config <path>` があり、環境変数では config を選択しません。path は cwd 基準（`~` は home）で解決され、明示した不存在ファイルはエラーです。既定 config と同じ実ファイルを指す場合は従来の state directory を再利用します。詳細は [operator-agent 専用設定](config.md#operator-agent-専用設定)を参照してください。

```sh
ensemble issue 42 --config ~/.ensemble/litellm.config.yaml
```

user 層の差し替えは [ADR 0042](adr/0042-explicit-config-replaces-user-layer.md)、project toggle との組み合わせは [ADR 0043](adr/0043-explicit-user-config-and-project-toggle.md) に記録しています。

`conductor.backend` は、選択した profile の `conductor.backend` を project/user の deep merge 済み config より優先し、どちらも未指定なら `pi` を使います。Cursor SDK を使う場合は config または profile に `cursor` を指定します。`profile.conductor.builtinTools` は profile だけで制御し、省略・未指定は有効、`false` のみ built-in coding tools を無効にします。`profile.conductor.piSkills` は Pi backend のみで、Pi 標準の skill discovery を制御し、省略・未指定は有効、`false` で skill 索引を止めます。`config.yaml` や `settings.json.defaultTools` ではこの制御を行いません。`cursor` は Cursor SDK 経路、`pi` は Pi 1.x `createAgentSession` 経路を選びます。Pi は compiled conductor instructions を native system prompt に載せ、`~/.ensemble/pi` と `<repoRoot>/.ensemble/pi` の `settings.json` / `auth.json` / `models.json` / `extensions/` / `skills/` / `prompts/` / `themes/` を解決します。skills は Pi の `DefaultResourceLoader` で索引し、カタログを system prompt に載せて本文は `read` / `/skill:` で読みます。prompts は `/name args` で展開します。themes は headless conductor のため読み込み・project 同名解決のみ行い、TUI 表示には使いません。Pi user root は `conductor.pi.agentDir` → `PI_CODING_AGENT_DIR` → `~/.ensemble/pi`、project root は `conductor.pi.projectDir` → `<repoRoot>/.ensemble/pi` の順で解決します。`.ensemble/pi/SYSTEM.md` / `APPEND_SYSTEM.md` は無視します。`ensemble auth login|logout|status` は backend に分岐し、Pi では provider 単位に `ModelRuntime` を使います。API key は TTY の secret prompt、または非 TTY の `--api-key-stdin` から user 層へ保存します。OAuth は Pi の OAuth flow を stderr 対話で実行します（SSH でも URL / device code を利用できます）。MCP HTTP OAuth は Pi 公式 MCP extension が別の credential store で扱います。resume 時に保存済みと現在の conductor backend が異なる場合は warning を表示して現在の backend で復元を試み、復元できなければ session の起動失敗として通知します。

Pi backend のモデル定義は、user root の `models-store.json`（Piの自動生成キャッシュ、Ensembleは読むだけで更新しません）を最下層に、user の `models.json`、project の `models.json` の順に重ねてメモリ上でマージします。同じモデルが複数層にある場合は、上の層に書かれた項目だけが上書きされ、残りは下の層から引き継がれます。層にだけあるモデルは残るため、project側でuserのモデルを一覧から落とすことはできません。provider設定は手書き側が優先され、`modelOverrides` も項目単位で効くようになりました。詳しくは [Pi conductor セットアップと認証](pi-conductor-setup.md#skills-pi-標準) を参照してください。

旧 SessionResumeStore に `conductorBackend` がない場合は、従来どおり `cursor` として扱います。Pi の `conductorAgentId` は Pi の session id としても使われ、transcript は `~/.ensemble/sessions/github.com/<owner>/<repo>/pi/` に保存・読取します。未移行の path-hash / project-local transcript は fallback されません。`--continue` / `--resume` では Issue context から compiled `systemPrompt` を毎回再コンパイルし、現在 clone の設定を使って復元を試みます。

SessionResumeStore には `ensembleConfigDigestScheme` と config digest を保存します。新しい session の `resume-feasibility` digest が含むのは merge 後の `session.worktree`、`acp.defaultPreset`、`acp.pi.runtime` です。BYO は既定値として省略するため既存の digest は変わりません。`acp.tags` の mapping 全体は neutral な診断対象です。config digest と worker spawn fingerprint は保存時の backend / preset / runtime / command / args / model / reasoning / Cursor fast / env を説明しますが、その差だけで resume を拒否しません。resume は現在の clone で解決した profile / config / backend / workspace で復元を試み、実際に復元できない場合は具体的な理由を通知します。builtin Pi で upstream の worker 専用 session map を復元できない場合は、新しい session に置き換えず attach を失敗させ、保存済み ID を保ちます（[ADR 0068](adr/0068-builtin-pi-home-and-resume-safety.md)）。resume・再保存後も保存時の scheme と digest は診断記録として保持します。旧 `resume-feasibility` store で ACP model digest が欠ける場合は warning を出しますが、digest はバックフィルしません。scheme 省略 / `full` で digest が欠けていれば warning で比較不能を知らせます。未知の scheme と `resume-feasibility` scheme の digest 欠落は不正な SessionResumeStore として拒否します。config 値や file path は保存しません。詳細は [config.md § resume と config 変更](config.md#resume-と-config-変更)、[ADR 0048](adr/0048-session-resume-feasibility-config-digest.md)、[worker modelTag と resume digest](adr/0062-worker-acp-model-tags.md)、[conductor.reasoning の分類](adr/0051-conductor-reasoning-resume-digest.md)、[Cursor runtime と worker metadata](adr/0054-cursor-acp-runtime-verification.md)、[Pi ACP runtime](adr/0067-pi-acp-upstream-package-wrapper.md)、[Pi の resume 安全性](adr/0068-builtin-pi-home-and-resume-safety.md)、[Cursor model-only CLI 契約](adr/0055-cursor-model-only-cli-contract.md) を参照してください。

新しい `resume-feasibility` digest は `conductor.model` / `conductor.reasoning` を対象外にするため、これらの config 変更だけでは resume を拒否しません。Issue の `--model` / `--reasoning` と `CONDUCTOR_MODEL_ID` / `CONDUCTOR_REASONING` は各 run で再解決します。scheme のない旧 sidecar と `full` sidecar も digest の差だけでは拒否せず、保存時の値は診断情報として扱って現在の config で backend resume を試みます。

### パターン B — Phase 1 横断（env なし）

```
CLI > project config > user config > コード default
```

`session.worktree` / `session.maxTurns.*` / `session.postLoop.wait` / `github.monitor.*` など。

### パターン C — ACP preset 解決

worker spawn 時の ACP preset 解決（[ADR 0019](adr/0019-worker-acp-cli-presets.md)）:

```
CLI --default-acp-* > ENSEMBLE_DEFAULT_ACP_CLI > config acp.defaultPreset > cursor
```

`claude` / `codex` / `pi` preset は core に同梱された adapter を使い、同名の PATH コマンドにはフォールバックしません。解決できない場合は失敗した段階と原因をエラーに表示します。依存関係が欠けている場合は再インストールしてください（Claude / Codex は optional dependency）。Cursor は PATH 上の `agent` を使います。Pi の BYO runtime は同梱 adapter に加えて PATH 上の `pi` CLI を必要とします。

PATH 上の adapter を明示して使う場合は、例えば `--default-acp-command codex-acp` を指定します。これは custom preset として扱われ、built-in preset のモデル注入や認証などの設定は引き継ぎません。

`acp.env` の正本は config（選択された user config → project の順に deep merge）。spawn env のマージ順: builtin preset 既定 → config `acp.env`。SessionResumeStore には env map の digest のみを保存します。新旧 config digest と ACP fingerprint は保存時設定の診断に使い、差だけで resume を拒否しません。環境変数の値は記録しません。詳細は [config.md § ACP spawn env](config.md#acp-spawn-envacpenv)。

worker の `modelTag` は `acp.tags` と `acp.models` を経由して解決します。`high` / `default` / `low` / `lite` は built-in team が推奨する tier 名で、空文字や空白のみを含む任意の文字列も使えます。`lite` は default 相当のモデルに短めの reasoning を指定するなど throughput を優先する慣習で、Cursor ACP fast mode（`cursorFast`）とは別概念です。未登録の明示 tag（空文字・空白のみを含む）は warning を出して `default` mapping を試し、それも無ければ model を注入せず preset の既定に委ねます。worker が `modelTag` を省略した場合は暗黙の `default` から preset の既定へ warning なしで進みます。`modelTag: default` を明示して mapping がない場合は warning を出して preset の既定を使います。catalog は文字列 shorthand と、`reasoning` や Cursor 専用の `cursorFast` を指定できる構造化形式を併用できます。明示 tag の warning 条件は [ADR 0063](adr/0063-explicit-default-model-tag-warning.md)、空文字を含む tag の扱いは [ADR 0064](adr/0064-worker-model-tags-allow-empty-strings.md) を参照してください。

```yaml
acp:
  defaultPreset: codex
  models:
    high: { model: YOUR_MODEL_ID, reasoning: high }
    standard: YOUR_MODEL_ID
  tags:
    high: high
    default: standard
```

`model` / `reasoning` の渡し方は preset ごとに異なります。Cursor の model-only 経路は、公式 CLI option `--model` に解決済み model ID をそのまま渡すことです。この pass-through を ensemble の契約とし、ACP response や内部 runtime model の attestation は求めません。別 field の `reasoning` / `cursorFast` を明示すると spawn 前に fail fast します。省略時は initialize capability や setter を送らず、Cursor CLI の model variant 既定に委ねます。model ID 内の reasoning suffix の扱いは別途確認が必要で、確認済みとは表示しません。`claude` は Claude settings metadata と ACP の `model` / `effort`、`codex` は `CODEX_CONFIG`、`pi` は ACP の `model` / `thought_level` option を使います。ACP option の `currentValue` は Agent の報告値であり runtime model の attestation ではありません。`custom` には汎用の model 注入経路がないため、tag が catalog に解決された場合は spawn 前にエラーになります。詳細は [config.md § ACP model tag と model catalog](config.md#acp-model-tag-と-model-catalog)、[ADR 0055](adr/0055-cursor-model-only-cli-contract.md) を参照してください。

### パターン D — 実行時入力（env / CLI）

config キーなし。CI・スクリプト・端末検出、または 1 回限りのオペレータ入力向け。

| 設定 | 環境変数 | config | CLI / API | コード default | 解決 |
|------|----------|--------|-----------|----------------|------|
| permission 停滞警告閾値 | — | — | `--permission-deadlock-stall-ms` / `RunConductorSessionOptions.permissionDeadlockStallMs` | `300_000ms`（300s） | 明示指定 > core default |
| dispatch hold reminder 間隔 | — | — | `--dispatch-hold-reminder-ms` / `RunConductorSessionOptions.dispatchHoldReminderMs` | `1_800_000ms`（30 分） | 明示指定 > core default |

`permissionDeadlockPollMs` は `5_000ms`（5s）のままで、この実行時設定の対象外です。
dispatch hold reminder の poll 間隔も `5_000ms`（5s）で、この実行時設定の対象外です。

### パターン E — 認証（config は可否のみ）

| 種別 | 解決順 |
|------|--------|
| GitHub API | `GITHUB_TOKEN` > `GH_TOKEN` > （`allowGhAuthTokenFallback: true` 時のみ）`gh auth token` |
| conductor (cursor) | `CURSOR_API_KEY` > `~/.cursor/sdk/auth.json`（`ensemble auth login`） |
| conductor (pi) | project `auth.json`（API key / `!command`。OAuth は拒否）> Pi `ModelRuntime`（非空・非 command の `settings.json.apiKeys[provider]` runtime override > user `auth.json` > 選ばれた settings `!command` > `models.json` provider key / command > Pi provider auth・環境 / ambient auth）> key が返らない場合などの Ensemble fallback（command でない settings 候補 > `models.json` provider key > provider 環境変数）。選ばれた settings command は runtime override / user credential より後、`models.json` provider 設定より前に解決されます。command の解決に失敗すると error で止まり、下位 fallback へ進みません。`ensemble auth` の保存先は user 層。詳細は [Pi conductor セットアップと認証](pi-conductor-setup.md) |
| worker ACP（preset 依存） | **既定は移譲**（harness は ACP `authenticate` を skip）。認証の正本は各 adapter の runtime 設定（Codex: `~/.codex` 等）— [ADR 0028](adr/0028-authentication-delegation-and-ensemble-auth.md) / [ADR 0019](adr/0019-worker-acp-cli-presets.md) |

この Pi の順序は複数の経路を組み合わせたものです。user → project に merge した `settings.json.apiKeys[provider]` の非空・非 command 値は runtime override として登録されるため、同じ provider の user `auth.json` credential より先に使われます。project の `settings.json` が同じ値を持つ場合は project 側が残ります。選ばれた settings `!command` は request 時に provider 設定へ登録されますが、Pi は runtime override と保存済み user credential を先に解決します。そのため、この command は両者より後、`models.json` provider 設定より前に使われます。

scalar `settings.json.apiKey` の通常 key は runtime override ではなく、`ModelRuntime` が key を返さなかった場合の fallback です。`!command` の場合は fallback として返さず、他の settings 候補より先に選んだ provider 設定として request 時に登録します。Ensemble は候補を選ぶ際に scalar `apiKey` を先に見て、なければ `apiKeys[provider]` を選びますが、これは fallback と command の候補を選ぶ規則です。非 command の `apiKeys[provider]` はすでに runtime override として解決されるため、scalar key が同時にあっても runtime override が先です。通常の `models.json` provider key / command と Pi の環境・ambient auth も `ModelRuntime` が先に解決し得るため、scalar `apiKey` より先に使われる場合があります。Pi が key を返さず、command の解決失敗もない場合に限り、Ensemble は command でない settings 候補、`models.json` provider key、provider 環境変数の順に確認します。選ばれた command の解決に失敗した場合は、この下位 fallback を試しません。

status は request の実効 source を常に示すわけではありません。現行の Pi status は、project `auth.json`、Pi `ModelRuntime` の status（runtime override > user `auth.json` > provider 設定 > provider の環境・ambient auth）、Ensemble の settings / models / provider-env fallback の順に確認します。`runtime` は headless conductor では通常 `settings.json.apiKeys[provider]` の非 command 値、`stored` は user `auth.json`、`project_stored` は project `auth.json`、`settings_json` は settings 候補を示します。settings command は `mode=command` と `scope` / `config` path で登録先を示し、別 source が優先される場合は `command-effective=false` を併記します。`fallback` / `models_json_command` は Pi runtime に登録した `models.json` provider の通常 key / command です。Pi status が provider 設定を報告しない場合の `models_json_key` は、Ensemble が直接検出した候補を示し、通常 key と `!command` を区別しない場合があります。`environment` は provider 環境変数のほか、Pi が認識した ambient auth を表すことがあります。request 時に登録される command は status では実行せず、command 本文や解決後の値も表示しません。status の `mode` は auth entry の型を判定できる場合だけ表示し、保存 API key なら `mode=api_key; source=stored` とします。`api_key_stored` は認証 taxonomy の識別子で、status の `mode` や `source` の値には使いません。既存 `source` は credential の出所を表す値として維持します。

空の `settings.json.apiKeys[provider]` は現行 status と request で扱いが異なります。Ensemble は空文字も runtime override として登録するため、Pi status は `runtime` を返します。一方、Pi request resolver は空の override を使わず user `auth.json` の読取りへ進みます。保存 credential がなければ Pi provider 設定や環境・ambient auth を確認しますが、それらから key が得られず scalar `apiKey` もない場合、Ensemble fallback が空の `apiKeys` 値を返して `models.json` / provider-env fallback に進まないことがあります。そのため、この状態で `source=runtime` だけを根拠に実効 credential や login 先を判断せず、user / project の `settings.json` と下位 credential source を確認してください。空 entry を修正・削除するときは、対象 root と、その後に有効になる credential を確かめてください。詳しくは [Pi conductor セットアップと認証](pi-conductor-setup.md) を参照してください。

Pi の `!command` は conductor process の shell / OS 権限で実行され、worker ACP の permission 処理や追加 sandbox を通りません。project の Pi resource も実行可能な設定として扱い、信頼できる repository でのみ使ってください。

`ensemble auth set-command --provider <id> -- '!command'` は command を user `settings.json.apiKeys[provider]` に登録します。project に保存する場合は `--target project` を明示してください。registration と `auth status` は command を実行しません。削除には `ensemble auth clear-command --provider <id>` を使い、通常の `apiKeys[provider]` key を残します。手順の詳細は [Pi conductor セットアップと認証](pi-conductor-setup.md) を参照してください。

以前のバージョンで独自 `ENSEMBLE_USER_ROOT` を設定し、Pi root を明示していなかった場合、builtin worker の認証・resource と新規保存先が変わります。既存データへの影響と対処は [Pi worker runtime](config.md#pi-worker-runtime) を参照してください。

## 一覧 — Phase 1（config.yaml）

| 設定 | config キー | 環境変数 | CLI | コード default | 解決 |
|------|-------------|----------|-----|----------------|------|
| 既定 team profile | `profile.default` | `ENSEMBLE_DEFAULT_PROFILE` | `--profile` | 同梱 `implementer-and-reviewer-v2` | A |
| run 専用の既定 team profile | `profile.runDefault` | `ENSEMBLE_DEFAULT_PROFILE` | `--profile` | `profile.default`、なければ同梱 default | CLI > env > runDefault > default |
| conductor モデル | `conductor.model` | `CONDUCTOR_MODEL_ID` | `ensemble issue --model` | `default` | A |
| conductor reasoning | `conductor.reasoning` | `CONDUCTOR_REASONING` | `ensemble issue --reasoning` | backend 既定（明示値なし） | A |
| conductor 詳細 telemetry | `conductor.verbose` | `CONDUCTOR_VERBOSE` | `--verbose` | `false` | A |
| conductor backend | `conductor.backend` | — | — | `pi` | profile > config > default |
| Pi conductor 接続ヘッダー | `conductor.connection.headers` | — | — | SDK の既定 | user → project で名前を大小文字区別せず項目別にマージ。Cursor は検証後に無視（[詳細](config.md#conductor-connection-headers)） |
| Pi user resource root | `conductor.pi.agentDir` | `PI_CODING_AGENT_DIR` | — | `HOME/.ensemble/pi` | config > environment > default。`ENSEMBLE_USER_ROOT` は既定 Pi root を変えない。builtin worker の新規 storage はこの root 配下。resume は保存済み worker HOME を使い、認証・resource は現在の Pi root を使う |
| Pi project resource root | `conductor.pi.projectDir` | — | — | `<repoRoot>/.ensemble/pi` | config |
| worker ACP preset（全 worker 共通） | `acp.defaultPreset` | `ENSEMBLE_DEFAULT_ACP_CLI` | `--default-acp-cli` 等 | `cursor` | C |
| worker ACP spawn env | `acp.env` | — | — | — | 選択された user config → project deep merge |
| worker model tier / model・reasoning・Cursor fast | `workers[].modelTag` / `acp.tags`・`acp.models` | — | — | `default` tag | 明示された未登録 tag は warning 後に fallback。省略時の暗黙 `default` は warning なし。Cursor fast mode は tier と別設定 |
| Issue worktree | `session.worktree` | — | `--worktree` | `isolated` | B |
| run worktree | — | — | `--worktree` | 新規 run は `in-repo` | 明示指定、再開時は保存モード。`session.worktree` は適用しない |
| worker ACP lazy attach | `session.lazyWorkers` | — | — | `false` | B |
| 自律ターン上限（TTY） | `session.maxTurns.tty` | — | `--max-turns` / `--no-max-turns` | `0`（無制限） | B |
| 自律ターン上限（非 TTY） | `session.maxTurns.nonTty` | — | `--max-turns` / `--no-max-turns` | `5` | B |
| post-loop 待機（TTY） | `session.postLoop.wait` | — | `--no-wait` | `true` | B |
| `gh auth token` フォールバック | `github.auth.allowGhAuthTokenFallback` | — | — | `true` | B |
| GitHub 監視 | `github.monitor.enabled` | — | `--no-github-monitor` | `true` | B |
| 監視 debounce | `github.monitor.debounceMs` | — | `--github-monitor-debounce-ms` | `30000` | B |
| poll 間隔 | `github.monitor.pollIntervalMs` 他 | — | — | 各定数 | B |

テンプレート: [`config.example.yaml`](../config.example.yaml)。`ensemble issue` 起動時（GitHub monitor より前）に `loadEnsembleConfig(repoRoot)` で読み込む。選択された user 設定（標準 user config または `--config` の明示ファイル）の `config.loadProjectConfig: false` で project 層を無効にでき、project config の読み込み・スキップは同 loader を使う起動経路で stderr に表示する。詳細は [config.md](config.md#配置と解決順) を参照。

## 一覧 — operator-agent 専用設定

operator-agent は既定で `~/.ensemble/operator-agents.config.yaml` の profile を読みます。別 config の workspace は config path ごとの namespace に置きます。設定・path identity・会話選択の詳細は [config.md](config.md#operator-agent-専用設定) を参照してください。

| 設定 | 環境変数 | CLI | 解決 |
|------|----------|-----|------|
| operator config | — | `--config` | 明示 path > `~/.ensemble/operator-agents.config.yaml`。relative path は cwd 基準、`~` は home |
| operator profile | `ENSEMBLE_OPERATOR_AGENT_PROFILE` | `--profile` | CLI > env > 現 config の保存会話 profile > `defaultProfile` > 唯一の profile > TTY 選択 |
| backend | `ENSEMBLE_OPERATOR_AGENT_BACKEND` | — | env > profile > `common.conductor` > `pi` |
| model | `ENSEMBLE_OPERATOR_AGENT_MODEL` | — | env > profile > `common.conductor` > `default` |
| reasoning | `ENSEMBLE_OPERATOR_AGENT_REASONING` | — | env > profile > `common.conductor` > backend default |
| MCP server 選択 | — | — | `profiles.<name>.mcp.servers` > `common.mcp.servers`。空配列は無効化 |
| Pi 共通 resource root | `PI_CODING_AGENT_DIR` | — | `common.pi.agentDir` > env > `~/.ensemble/pi`。operator 自身の Pi resources 用 |
| Pi profile resource root | — | — | `profiles.<name>.pi.projectDir` > `<profile workspace>/pi` |
| session scope | — | `--repo-filter`（repeatable） | profile `include` との積集合。filter 同士は OR |
| conversation | — | `--resume <id>` / `--new` | global record を明示再開・新規作成。暗黙選択は現 config のみ |

operator-agent の `common.pi.agentDir` は operator の Pi resources を解決します。builtin worker の HOME・session map・transcript と `list_worker_messages` の探索先は、Issue session の SessionResumeStore に保存した `piWorkerHome` を使うため、この operator 設定からは独立しています。builtin worker の保存先・旧 session の扱いは [config.md § Pi worker runtime](config.md#pi-worker-runtime) を参照してください。

## 一覧 — TUI / オペレータ UI

| 設定 | 環境変数 | config | CLI | コード default | 解決 |
|------|----------|--------|-----|----------------|------|
| TTY レイアウト | `ENSEMBLE_TUI_LAYOUT` | `tui.layout` | — | `stream` | A |
| TUI / Pi OAuth URL の OSC 8 ハイパーリンク | `FORCE_HYPERLINK`（`1`/`0`） | `tui.forceHyperlink`（`auto`/`on`/`off`） | — | `auto` | A |
| オペレータ 1 回注入 | `ENSEMBLE_OPERATOR_MESSAGE` | — | `ensemble issue <ref> [message...]` | — | D |

TUI 設定は `loadEnsembleConfig` 結果を `createIssueSessionTuiHost` へ渡して解決する。Issue リンク表示の詳細は [operator-input.md](https://github.com/otolab/agents-ensemble/blob/main/docs/operator-input.md)。

### 初回オペレータメッセージの CLI / env 関係

`ensemble issue <ref> [message...]` の残り引数をスペース 1 つで結合し、前後を trim して初回メッセージにします。CLI メッセージと `ENSEMBLE_OPERATOR_MESSAGE` は同時に指定できません。両方が trim 後に空でない場合は、優先順位を設けず起動前にエラーにします。

新規セッションでは、指定した値を binding 直後に 1 回だけ `operator.message` として送ります。TTY / 非 TTY の両方に対応します。`--continue` / `--resume` に CLI メッセージを付けた場合は注入せず、stderr に 1 行の警告を出します。

## 一覧 — 自動化・非 TTY

| 設定 | 環境変数 | config | 備考 |
|------|----------|--------|------|
| 人間エスカレーション回答 | `ENSEMBLE_ESCALATION_RESPONSE` | — | 非 TTY で `ask_human` への env フォールバック |

## 一覧 — 認証（秘密情報）

| 設定 | 環境変数 | config で制御できること |
|------|----------|------------------------|
| GitHub API token | `GITHUB_TOKEN` / `GH_TOKEN` | `github.auth.allowGhAuthTokenFallback` のみ |
| conductor API key (cursor) | `CURSOR_API_KEY` | —（`ensemble auth login` は別経路） |
| conductor API key (pi) | provider ごとの環境変数（Pi の env mapping） | TTY: `ensemble auth login --provider <id>`（OAuth 共存 provider は `--api-key-prompt` を追加）、非 TTY: `ensemble auth login --provider <id> --api-key-stdin`、Pi `auth.json` / `settings.json` にも設定可能 |

## 一覧 — 別ファイル

| 設定 | ファイル | 解決順 |
|------|----------|--------|
| Issue conductor MCP | ensemble config の `conductor.mcp.servers` + `.agents/mcp.json` / `~/.ensemble/mcp.json` | 選択は project config > 選択された user config で配列を置換。未指定・`[]` は MCP なし。定義は project > user で名前単位 merge |
| operator-agent MCP | 選択 operator config + `~/.ensemble/mcp.json` | profile の明示選択 > common。起動 repository の MCP 設定は読まない |
| user instructions | `~/.ensemble/AGENTS.md` | user 固定。conductor と worker 全員に適用。project 層なし |
| team profile | `.ensemble/profiles/…` / `--profile` パス | [ADR 0018](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0018-team-profile-four-layer-resolution.md) |

## 一覧 — ランタイム（利用者が「設定」しない）

| 変数 | 用途 |
|------|------|
| `TERM_PROGRAM` / `TERM` / `CI` / `WT_SESSION` 等 | OSC 8 対応端末判定（`supportsOsc8Hyperlinks`） |
| `CURSOR_RIPGREP_PATH` | SDK 起動時に ripgrep パスを設定（内部） |
| `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` | conductor の proxy。既存値を優先し、未設定時は Cursor settings から補完 |

## どこに書くべきか

| やりたいこと | 推奨 |
|--------------|------|
| clone 後の初回設定（conductor backend / Pi model / 認証） | TTY で `ensemble setup` |
| 複数 repo で conductor と worker に共有する短い運用前提 | `~/.ensemble/AGENTS.md`（[modular-prompt の文書の役割](modular-prompt.md)を参照） |
| チーム / 個人の恒久既定（モデル、worktree、monitor） | `~/.ensemble/config.yaml` または project `.ensemble/config.yaml`。conductor は Pi、worker は各自の CLI / runtime を使う |
| CI で 1 ジョブだけ上書き | 環境変数（`CONDUCTOR_MODEL_ID` 等） |
| 1 回限りの実行 | CLI フラグ（初回メッセージは `ensemble issue <ref> [message...]`） |
| token | Cursor: 環境変数 or `ensemble auth login`、Pi: `ensemble auth login --provider <id>` / Pi `auth.json` / provider 環境変数、GitHub: `gh auth login`（いずれも config に書かない） |
| tmux 内で Issue リンクを短縮表示 | `~/.ensemble/config.yaml` に `tui.forceHyperlink: on`（または env `FORCE_HYPERLINK=1`） |
| worker ごとの model tier / workspace cwd | `profile.yaml` |
| conductor の MCP | ensemble config の `conductor.mcp.servers` で名前を選び、定義を `~/.ensemble/mcp.json` または `<repoRoot>/.agents/mcp.json` に置く（[設定方法](config.md#conductor-mcp-設定mcpjson)） |

## env-only の棚卸し

次の値は config 化済みの設定を重複して説明するものではなく、用途上 config キーを持たない、または秘密情報・実行環境に依存するため env-only としています。

| env-only | 理由 |
|----------|------|
| `ENSEMBLE_OPERATOR_MESSAGE` | CLI 引数を使えない自動化などで、1 回だけオペレータ入力を注入する env-only の値。永続設定にはしない |
| `ENSEMBLE_ESCALATION_RESPONSE` | 非 TTY で `ask_human` への回答を 1 回注入する自動化用値。永続設定にはしない |
| `CURSOR_API_KEY` | conductor の秘密情報。config に平文保存しない |
| `GITHUB_TOKEN` / `GH_TOKEN` | GitHub API の秘密情報。config では token 本体を管理しない |
| `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` | SDK 起動時のプロセス環境・既存環境を優先する proxy 設定 |
| `TERM` / `TERM_PROGRAM` / `CI` 等 | TTY / CI の実行環境を検出する値 |
| `CURSOR_RIPGREP_PATH` | SDK 起動時に利用する内部ツールの明示指定 |

`profile.default`、`conductor.model`、`conductor.reasoning`、`conductor.backend`、`acp.defaultPreset`、`session.*`、`github.monitor.*`、`tui.*` のように config キーがある設定は、上の env-only 表ではなく本書の設定一覧と [config.md](config.md) に記載しています。env は invocation 単位の上書きとして残る場合があります。

## 既知のギャップ

| 項目 | 状態 |
|------|------|
| `resolveDefaultAcpPresetSetting` と `resolveDefaultAcpSpawn` の二重実装 | 挙動は一致。将来 refactor 可 |
| Phase 2（`acp.defaultCommand` 等） | [ADR 0020 フォローアップ](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0020-ensemble-config-setting-resolution.md) |

## 関連

- [pi-conductor-setup.md](pi-conductor-setup.md) — Pi conductor の初回セットアップ・認証・復旧（利用者向け正本）
- [config.md](config.md) — `config.yaml` スキーマ・MCP・移行表
- [CLI README](https://github.com/otolab/agents-ensemble/blob/main/docs/cli/README.md) — CLI のインストール・最小クイックスタート
- [operator-input.md](https://github.com/otolab/agents-ensemble/blob/main/docs/operator-input.md) — TUI レイアウト・Issue リンク
- [ADR 0020](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0020-ensemble-config-setting-resolution.md) — Phase 1 解決順
