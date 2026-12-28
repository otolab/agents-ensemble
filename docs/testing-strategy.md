# テスト戦略

> **正本:** agents-ensemble のテスト分類・配置・実行条件と、CI が常時実行する範囲。

テストレベルはファイル名と配置で明示する。Vitest の include/exclude、package scripts、CI コマンドもこの分類に合わせる。レベルごとの目的を分け、同じ振る舞いの重複は、低レベルの詳細検証と上位レベルの少数の契約 smoke のように、境界を確認する理由がある場合に限る。

## テストレベルと命名

| レベル | 命名・配置 | 主な境界 |
|--------|------------|----------|
| **unit** | `packages/*/src/**/*.test.ts[x]` | モジュールや package 内の状態・変換。Fake / mock を使い、実 ACP・Cursor SDK・GitHub API には接続しない |
| **integration** | `packages/core/test/integration/**/*.integration.test.ts` | core API、複数モジュール、Fake ACP、または設定された実 ACP / Cursor SDK の接続 |
| **e2e** | `packages/cli/test/e2e/**/*.e2e.test.ts` | `ensemble` CLI を入口にしたユーザー操作とプロセス終了までの確認 |
| **補助 Node test** | `.github/scripts/*.test.mjs`、`scripts/pi/*.test.mjs` | Vitest workspace 外の Node.js スクリプトの検証。実行コマンドとCI範囲は個別に記録する |

`*.integration.test.ts` と `*.e2e.test.ts` は `src/` に置かない。unit 設定は両 suffix を明示的に除外し、integration / e2e 設定はそれぞれのディレクトリと suffix の組だけを含める。

少数の unit test は、process 管理関数を確かめるために `process.execPath` で短命な Node fixture を起動する。また CLI の version / TTY 前提チェックはビルド済み CLI を子プロセスで呼ぶ。対象が単一の process helper または CLI gate で、実ACP・外部サービス・Issue workflow を通さないため unit suite に含める。実ACPを起動するもの、PTY 上で実 CLI のセッションを動かすものは integration / e2e に置く。

`packages/cli/src/issue-command-session.test.ts` と `packages/core/src/conductor/conductor-session.test.ts` は複数モジュールを接続するが、Fake ACP / conductor / TUI を注入して package 内の session orchestration を直接検証するため unit suite に含める。前者は一時 Git repository と Git worktree、後者はローカル UDS を使う。実 executable・ACP backend・外部 service まで通すテストとの境界は e2e / integration に置き、これらは「in-process orchestration smoke」としての明示的な例外とする。

## Workspace と実行コマンド

| workspace / 領域 | 種別 | 実行コマンド | PR / main CI 常時実行 | 追加条件 |
|------------------|------|--------------|----------------------|----------|
| `@agents-ensemble/core` | unit | `pnpm --filter @agents-ensemble/core test:run` | はい。root の `pnpm test:run` に含まれる | Node.js 22、Git、一時ディレクトリ、ローカル UDS。子プロセスは制御された Node fixture のみ。Lean wire test は環境変数がなければ skip |
| Lean / TS wire | 形式モデル build / 有限例照合 | [Lean の検証手順](../formal/lean/CONVENTIONS.md#記述と検証) | はい。Ubuntu の独立 job | elan と `lean-toolchain` の版、Node.js / pnpm。通常の unit suite と別に wire test を opt-in し、未実行を失敗とする |
| `@agents-ensemble/core` | integration | `pnpm --filter @agents-ensemble/core test:integration` | 一部のみ。下記「CI 常時実行範囲」を参照 | fake / in-process、実 ACP、実 Cursor SDK で条件が異なる。[実行環境と fixture](#実行環境と-fixture) を参照 |
| `@agents-ensemble/core` | e2e | なし | なし | 現在 core に e2e suite はない。Vitest e2e config と package script は設けない |
| `@agents-ensemble/cli` | unit | `pnpm --filter @agents-ensemble/cli test:run` | はい。root の `pnpm test:run` に含まれる | Node.js 22.19 以上、Git、一時ディレクトリ、ローカル UDS。ビルド済み CLI を起動するテストがあるため、単独実行前に `pnpm build` が必要 |
| `@agents-ensemble/cli` | e2e | `pnpm --filter @agents-ensemble/cli test:e2e` | 一部のみ。PTY suites を個別に実行 | 先に `pnpm build` が必要。PTY suites は POSIX と Python 3 の標準 `pty` モジュールが必要。Pi TTY suites は localhost bind と Git も使う。Issue workflow suite は `test-acp.yaml`、Issue URL、repo、conductor 認証、利用可能な ACP 実行環境が必要 |
| `@agents-ensemble/operator-agent` | unit | `pnpm --filter @agents-ensemble/operator-agent test:run` | はい。root の `pnpm test:run` に含まれる | Node.js 22.19 以上、事前の core と operator-agent の build、書き込み可能な repository `.tmp/`、ローカル UDS。watch-state の stale owner / pending handoff は別 Node process fixture で検証し、外部 agent / service は不要 |
| Builtin Pi storage ACL (Windows) | unit / filesystem smoke | `pnpm --filter @agents-ensemble/core exec vitest run src/acp/pi-session-map.test.ts` | はい。`windows-latest` の専用 job | `icacls.exe` による現在の account の ACL 更新と .NET での読み戻し、temp directory。実 Pi CLI / provider は起動しない |
| Builtin Pi runtime (Windows) | unit | `pnpm --filter @agents-ensemble/core exec vitest run src/acp/pi-runtime.test.ts` | はい。`windows-latest` の専用 job | 空白を含むパスの `.cmd` 実行と引数転送を確認。POSIX 実行ビットは検査しない |
| `.github/scripts` | Node test | `pnpm test:release-workflow` | はい | Node.js 22 と Git。一時 Git repository を使い、GitHub には接続しない。POSIX では pnpm pack・tar と一時領域を使い、core tarball の launcher の mode、manifest の bin 不在、HOME / 引数の受け渡しを検証する |
| `scripts/remote-ensemble-issue.test.mjs` | 補助 Node test | `node --test scripts/remote-ensemble-issue.test.mjs` | はい。root の `pnpm test:run` に含まれる | Node.js 22、Bash 3.2+、POSIX shell、fake SSH / gcloud / tmux fixture。TTY 経路には Python 3 の標準 `pty` module と疑似端末の確保が必要。実 SSH / gcloud 接続・認証は行わない |
| `scripts/pi` | Node test | `node --test scripts/pi/cached-auth.test.mjs` | いいえ | Node.js。Linux 固有の PID namespace / procfs を検証する2ケースは非Linuxで skip。CI 対応は Issue #475 の範囲 |

`remote-ensemble-issue.test.mjs` は、引用符付き gcloud argv、`--project` などの値、remote command / TTY option と `--` separator の位置、TTY attach、session の再利用、同時起動、実行ファイルの欠落・実行権限不足、remote PATH に `ensemble` がない場合の失敗、Node が PATH にない tmux pane での起動失敗と runtime PATH を戻す wrapper、pane command の即時終了、tmux が dead pane と報告する状態を確認する。fake gcloud は受け取った argv を検査してから生成された remote command をローカル shell で実行し、認証や SSH 接続を行わない。fake tmux は pane command の process 生存を追跡し、起動失敗時に session が残らない動きを模擬する。実 gcloud の option parser、認証、接続先固有の tmux / TTY 設定の確認は、この suite の範囲外。

TTY ケースには Python 3 の標準 `pty` に加え、実行環境が疑似端末を確保できることが必要。Python または `pty` がない場合は理由を表示して skip するので、Python 3 を用意して再実行する。PTY 取得が拒否された場合は失敗として、`os.openpty()` のエラー（取得できた場合）と `pty.openpty()` の最終エラーを表示する。Python の fallback による `out of pty devices` だけでは、端末資源の枯渇とは判断できない。実行環境の制約や端末資源を確認し、PTY を確保できる環境（通常のターミナルなど）から次を実行する。実際に確保できるかは環境によって異なる。

```bash
python3 -c 'import os; master, slave = os.openpty(); os.close(master); os.close(slave)'
node --test --test-name-pattern='^requests a gcloud TTY and attaches when the local input and output are TTYs$' scripts/remote-ensemble-issue.test.mjs
```

前者は `os.openpty()` を直接確認する診断であり、単体テストの代わりではない。単体ケースの通過後、suite 全体も上記のコマンドで確認する。

Root scripts:

```bash
pnpm test              # core の Vitest watch
pnpm test:run          # 各 workspace の test:run を一括実行（CI の unit suite）
pnpm test:release-workflow
pnpm test:integration  # core integration 全体。設定済み実依存 suite を含む
pnpm test:e2e          # CLI e2e 全体。Issue workflow suite は設定・認証時のみ実行
pnpm test:all          # test:run → test:integration → test:e2e
```

## 実行環境と fixture

通常はローカルで上記コマンドを実行する。テストのために `ENSEMBLE_USER_ROOT` や `HOME`、認証変数を一律に追加・変更する必要はない。`ENSEMBLE_USER_ROOT` は製品の保存先指定であり、HOME を変える fixture に外から追加すると保存先を上書きする。テストの前提が環境と衝突する場合は、fixture 側で該当値を unset または検査し、変更した値を復元する。優先順位を検証するテストでは専用値を明示する。

### 追加条件が必要な対象

- `session-resume` / `pi-conductor` の fake smoke は追加の ACP 設定・Cursor 認証なしで実行できる。`session-resume` は先に `pnpm build` が必要。一部の他の fake ACP suite（`open-question-operator` の一部、`prompt-worker-roundtrip`、`worker-status-operator`）は既定 Cursor preset の起動前チェックにより PATH 上の `agent` を要求する。
- 実 ACP の `acp-bridge` は `test-acp.yaml` と実行可能な agent command が必要。初回は `cp packages/core/test/integration/test-acp.yaml.example packages/core/test/integration/test-acp.yaml` し、対象環境に合わせて設定する。CLI の Issue e2e はさらに Issue / repository と認証が必要。
- 実 Cursor SDK の `conductor-agent` / `issue-session` は Cursor の保存済みログインまたは `CURSOR_API_KEY` とネットワークが必要。認証不足または `ENSEMBLE_CURSOR_SDK_INTEGRATION_SKIP` 指定時は理由付きで skip する。Codex の設定検証は optional dependency とダミー認証を使い、モデルへの問い合わせはしない。
- その他の個別条件・skip と CI の実行範囲は [外部環境を使うテスト](#外部環境を使うテスト) と [skip の記録](#明示的な-skip-の記録) を参照する。

### setup と環境変数

core integration の Vitest global setup は実行単位の一時領域を作り、通常の teardown 時に削除する。各 test file の setup はその下に HOME を作り、モジュール import 前に `ENSEMBLE_USER_ROOT` を unset する。明示 skip がなければ元 HOME の SDK 認証ファイルがある場合にコピーし、`CURSOR_API_KEY` は維持する。明示 skip 時は認証ファイルをコピーしない。認証不足時も fake suite は一時 HOME で動く。HOME の準備・コピー失敗は test 実行前のエラーとする。テスト中の env 変更は fixture が復元し、ケース固有の HOME / root が必要な suite は自分で用意する。

以前の `ENSEMBLE_INTEGRATION_HOME` はバイパスとして使えなくなった。保存済み Cursor 認証の読取元を変える場合は実行前の `HOME`（Windows は `USERPROFILE`）を設定し、または `CURSOR_API_KEY` を使う。指定 HOME 自体を test 用の書き込み先にする必要はない。

| 対象・設定主体 | 役割とテスト時の制御 |
|----------------|----------------------|
| 製品 `ENSEMBLE_USER_ROOT`（利用者） | user config・session・notes の保存先。明示 `userEnsembleRoot` > 明示 `home` > 非空 env > OS home の順。HOME 依存 fixture は env を unset し復元する。[設定の層](settings.md#設定の層) |
| `HOME` / `USERPROFILE`（利用者・fixture） | 既定 user root と外部ツールの home に影響。integration setup / 対象 unit fixture は一時 HOME を設定し、通常のテスト終了時に復元する |
| `PI_CODING_AGENT_DIR` / `conductor.pi.agentDir`（利用者・Pi fixture） | Pi resource / auth の保存先。関連テストは自身の明示設定・env を使う。既定 Pi root は `ENSEMBLE_USER_ROOT` で変わらない。[config.md](config.md#pi-resource-root) |
| `TMPDIR`（Windows は `TEMP` / `TMP` 等）（利用者・OS） | `tmpdir()` を使う fixture の保存先。integration setup は変更しない。operator-agent の user root / scratch probe は `<repository>/.tmp/operator-agent-vitest/` だが、他 suite 共通の保存先ではない |
| XDG ４変数、Windows `APPDATA` / `LOCALAPPDATA`（利用者・integration setup） | 外部ツールの探索先。integration は一時 HOME 配下に設定し、通常のテスト終了時に復元する |
| `PATH`、`CODEX_HOME`、`GH_CONFIG_DIR`（利用者・各 fixture） | agent / Git / CLI とその設定・認証に影響。各 suite の必要条件・子プロセス env を参照する |
| `CURSOR_API_KEY`、`GITHUB_TOKEN` / `GH_TOKEN`、provider 固有 env（利用者） | 実 SDK・e2e・provider の認証。integration setup は値を消さない。対象 suite だけに必要 |
| `ENSEMBLE_CURSOR_SDK_INTEGRATION_SKIP`（利用者・integration setup） | 実 Cursor SDK の skip 理由。指定時も HOME の準備は行い、setup が作った理由は終了時に復元する |
| `ENSEMBLE_TEST_FIXTURE_ROOT` / `ENSEMBLE_TEST_CORE_STAGE`（利用者・CI） | 実 OS sandbox / worker 試験の opt-in と専用 fixture / stage。必要条件は skip 表を参照 |

継承環境や書き込み拒否を再現する特殊な検証は使い捨て Docker と専用 fixture を使い、実ユーザーの保存先や credential を持ち込まない。通常のテストと区別する。環境変数だけで子 process の書き込みや通信を制限できるわけではない。

project trust や Pi の保存先を実際に使う検証では、試験 process に限って `ENSEMBLE_USER_ROOT`、`PI_CODING_AGENT_DIR`、`PI_CODING_AGENT_SESSION_DIR`、`HOME` / `USERPROFILE` と外部ツールの探索先を専用の一時領域に揃える。明示 `userEnsembleRoot` / `home` / `agentDir` が環境変数より優先される fixture も、その領域内または専用の一時ディレクトリを使う。実ユーザーの設定・認証・resource はコピーしない。Unix socket を使う場合はパス長を避けるため短い OS 一時パスを使い、親の harness の保存先は変更しない。

### builtin Pi user root の process 検証（隔離環境・手動）

`pi-shared-user-root.integration.test.ts` は `ENSEMBLE_PI_ROOT_PROCESS_TEST=1` のときだけ実行する。事前に core を build し、HOME・環境変数・一時領域を開発環境から隔離した container などで実行する。

```bash
pnpm --filter @agents-ensemble/core build
ENSEMBLE_PI_ROOT_PROCESS_TEST=1 pnpm --filter @agents-ensemble/core exec vitest run --config vitest.config.integration.ts test/integration/pi-shared-user-root.integration.test.ts
```

conductor factory と prompt 応答は fake だが、worker の ACP adapter・wrapper・Pi CLI は実 process で起動する。ダミー credential と user extension marker、session map と別々の保存先を確認し、model request は送らない。実 provider 認証、生成結果、resume の実 process 動作は検証しない。テスト自体は OS レベルの network sandbox ではない。

### 公開 tarball の builtin Pi CLI smoke（手動）

POSIX、Node.js 22.19 以上、Git、ローカル TCP bind、pnpm 10.33.4 と npm が必要。repository root で以下を実行する。npm cache に全依存がある場合は `--offline` を追加できる。実行後は表示された一時ディレクトリを削除する。

```bash
pnpm build
repo="$PWD"
d="$(mktemp -d)"
for pkg in core operator-agent cli; do
  (cd "$repo/packages/$pkg" && pnpm pack --pack-destination "$d")
done
mkdir "$d/install"
(cd "$d/install" && npm init -y && npm install --ignore-scripts --omit=optional "$d"/*.tgz)
node "$repo/packages/cli/test/e2e/fixtures/packed-pi-smoke.mjs" "$d/install"
echo "一時 tarball/install: $d"
```

スクリプトは一時 Git repo・HOME と GitHub GET fixture・loopback model fixture を使い、インストール済 CLI の issue 起動から実 pi-acp / Pi CLI の worker attach、終了、resume、session map・transcript と HOME / 内部環境変数を確認する。fixture の fetch は GitHub と指定 loopback 以外を拒否するが、OS レベルの network sandbox ではない。実 GitHub、provider、認証は使わない。これは手動 smoke であり CI の pack regression とは別。失敗時に一時データを調べるには `SMOKE_KEEP_TMP=1` を指定する。

`pnpm test:all` にはビルドが含まれない。CLI の dist を使う unit / e2e も通す場合は、先に `pnpm build` を実行する。
`session-resume.integration.test.ts` も CLI の run command と core harness を接続するため、単独実行前に `pnpm build` が必要。

`@agents-ensemble/operator-agent` は `@agents-ensemble/core` の package export を通じて `dist` を読み込む。また、テスト中の scheduling event writer は operator-agent の `dist` から起動され、子 process fixture も同じ `dist` を import する。package 単独でテストする前に、現在の source を次の順序で build する。

```bash
pnpm --filter @agents-ensemble/core build
pnpm --filter @agents-ensemble/operator-agent build
pnpm --filter @agents-ensemble/operator-agent test:run
```

operator-agent の Vitest setup は `ENSEMBLE_USER_ROOT` と scratch filesystem probe を `<repository>/.tmp/operator-agent-vitest/` 以下へ分離する。これは全 suite 共通の temp root ではない。Node の `TMPDIR` は上書きせず、各 fixture の `tmpdir()` と UDS probe は OS が解決する一時領域を使う。深い worktree の下へ UDS を移すと socket path が長さ制限を超える場合がある。

operator-agent のテスト間で共有する fixture は `packages/operator-agent/test/support/` に置く。テスト本体は従来どおり `src/` または `test/` の Vitest の収集対象に置く。
watch-pool の機能別テストは `packages/operator-agent/src/watch/` に置く。`operator-watch-reports.test.ts` は report の順序と cursor（旧形式を含む）を、`operator-watch-state.test.ts` は state の merge・partition と session 削除を検証する。pool の統合テストは `operator-watch-pool-{registration,observation,persistence,poll,messages}.test.ts` に分け、登録、観測、永続化・複数 process、poll、message 配送を検証する。共通の setup / teardown は `test/support/watch-pool-suite.ts` に置く。いずれも既存の `src/**/*.test.ts` で収集する。
`operator-watch-repository.test.ts` は refresh で state が置き換わった後も repository 処理が最新の state を参照することを検証する。正しい Open Question report の共通 fixture は `test/support/watch-state-fixture.ts` に置き、旧形式や不正な state は検証対象となる形を各テストに明示する。
`operator-watch-tools.test.ts` は同じ `src/watch/` にあり、6つの watch tool factory の既存 export、入力検証、pool への委譲と結果を検証する。UDS 観測や message の配送経路は pool の統合テストで検証する。
`watch-state-store.test.ts` は同じ `src/watch/` にあり、watch state の同期・非同期保存、旧形式の読み込み、SQLite transaction の commit / rollback を検証する。
runner のテストは `src/run/` に置き、起動設定、TTY、watch 配送、recovery、ack retry に分ける。共通の一時環境と終了処理は `test/support/runner-suite.ts` で管理する。
dispatch queue の時刻依存は、既定では実時計を使い、テストでは clock を注入して期限とタイマーを制御できる。共有の待ち helper は期限切れを報告するものであり、待機対象の処理を停止するものではない。

## Vitest 設定

| 設定 | include | exclude / 補足 |
|------|---------|----------------|
| `packages/core/vitest.config.ts` | `src/**/*.test.ts` | `*.integration.test.ts`、`*.e2e.test.ts` と `test/integration/**`、`test/e2e/**` を除外 |
| `packages/core/vitest.config.integration.ts` | `test/integration/**/*.integration.test.ts` | e2e suffix を除外。直列実行、60 秒 timeout |
| `packages/cli/vitest.config.ts` | `src/**/*.test.ts`、`src/**/*.test.tsx` | integration / e2e suffix と `test/e2e/**` を除外 |
| `packages/cli/vitest.config.e2e.ts` | `test/e2e/**/*.e2e.test.ts` | 直列実行、最大5分 timeout |
| `packages/operator-agent/vitest.config.ts` | `src/**/*.test.ts`、`test/**/*.test.ts` | integration / e2e suffix を除外 |

operator-agent の setup file は、テスト開始前に core package export が `ENSEMBLE_USER_ROOT` を反映すること、scratch filesystem への書き込み、Unix domain socket の listen / close を確認する。UDS または filesystem の確認に失敗した場合は必要条件と `TMPDIR` / `ENSEMBLE_USER_ROOT` の場所をエラーに含めて suite を止める。core の export がない、または古い build が環境変数を反映しない場合は `pnpm --filter @agents-ensemble/core build` を案内する。これらの失敗は test assertion の実行前に報告される。

integration / e2e は副作用のあるプロセスや共有状態を避けるため直列実行する。unit suite 内の子プロセス fixture は各テストが自分で起動・終了し、ネットワークサービスや認証状態を共有しない。

## 外部環境を使うテスト

| 対象 | 分類 | 前提と実行範囲 |
|------|------|----------------|
| `packages/core/src/acp/acp-client.test.ts`、`process-stream-capture.test.ts` | unit の process-helper fixture | Node.js 子プロセスをテスト自身が起動する。agent / ACP / network は不要。unit suite としてPR / main CIで実行 |
| `packages/cli/src/cli-version.test.ts`、`operator-agent-command.test.ts` | unit の CLI gate smoke | ビルド済み `packages/cli/dist/index.js` を起動する。CI は先に `pnpm build` を実行。GitHub / ACP 接続は不要 |
| core / cli / operator-agent の session orchestration tests | unit の in-process orchestration smoke | Fake ACP / conductor / TUI と一時 repository、ローカル UDS を使う。Git と UDS が使えるCI環境で常時実行し、実 ACP / 外部 service には接続しない |
| core `test/integration` の Fake / in-process suites | integration | 一時ファイル、Fake ACP、または Node の ACP fixture を利用する。外部認証なしでローカル実行可能。CI では指定 suite のみ常時実行 |
| `codex-model-reasoning.integration.test.ts` | integration | 固定版 codex-acp と Codex 本体を一時 HOME で起動する。ダミー認証と接続不能なローカル provider を使い、モデルへの問い合わせは行わない。optional dependency がない場合は理由付きで skip。CI でも実行 |
| `acp-bridge.integration.test.ts` | integration | `test-acp.yaml` と、そこに指定する実行可能な `agentCommand` / ACP backend が必要。設定ファイルがない場合、または agent command が見つからない・実行できない場合は理由を表示して suite を skip。前提が揃った状態で backend 接続に失敗した場合は失敗として扱う |
| `conductor-agent.integration.test.ts`、`issue-session.integration.test.ts` | integration | 実 Cursor SDK、認証（`CURSOR_API_KEY` または SDK login）、ネットワーク、隔離 HOME 用の一時書き込み領域が必要。認証なしは skip、隔離 HOME の準備失敗はエラー |
| `packages/cli/test/e2e/conductor-auth-login.e2e.test.ts` | e2e | 実 `ensemble auth login` CLI を起動し、Pi login は PTY と fake Pi runtime、Cursor login は fake SDK login を使う。外部認証・ネットワークは不要。Pi TTY ケースには POSIX と Python 3 の標準 `pty` が必要 |
| `packages/cli/test/e2e/issue.e2e.test.ts` | e2e | `packages/core/test/integration/test-acp.yaml` に有効な `issueUrl` と `repoRoot` があり、conductor 認証と GitHub API 認証（`GITHUB_TOKEN` / `GH_TOKEN` または設定済み `gh` fallback）が使える場合に実行。agent / ACP backend とネットワークも必要 |
| CLI の TTY process / Pi TTY e2e | e2e | Python 3 の標準 `pty`、POSIX process group、localhost bind、Git が必要。PTY 非対応の Windows では該当テストを skip。PR / main のUbuntu runnerでは実行 |
| `scripts/pi/cached-auth.test.mjs` | 補助 Node test | Linux PID namespace と procfs に関する2ケースだけ非Linuxで skip。スクリプト suite 自体は明示コマンドで実行し、CI では実行しない（Issue #475 の範囲） |

PTY e2e は外部認証や `test-acp.yaml` を必要としない。`conductor-auth-login.e2e.test.ts` は実 CLI を起動し、Pi の `ModelRuntime.login` と Cursor の `Cursor.auth.login` だけを preload fixture で置き換える。Pi 経路では表示された OAuth URL を確認してから PTY に authorization code を入力し、fake runtime が受け取った値と CLI の完了表示を検証する。Cursor 経路は非TTYで CLI の既存 SDK login dispatch を通し、credential-free な戻り値を確認する。どちらもネットワークを使わない。Pi TTY ケースには Python 3 の `pty` と POSIX process group が必要。既存の Pi TTY suites はモデル応答と GitHub API に localhost の fixture server を使い、Git で一時 repository を用意する。`tty-close-process.e2e.test.ts` は fake GitHub / ACP 応答と一時 Git repository を使う。`issue-pi-tty-exit.e2e.test.ts` は `/exit` 後の自然終了と stdio MCP child 回収、`issue-pi-tty-close.e2e.test.ts` は `/close`・child 回収・保存済み Pi session の `--continue`、稼働中の別 CLI による同時再開拒否と SIGKILL 後の保存済み session からの再開、`tty-close-process.e2e.test.ts` は CLI session teardown・worker child 終了・worktree 保持を確認する。

## builtin Pi の両拡張：検証対応

以下は [Issue #1000](https://github.com/otolab/agents-ensemble/issues/1000) の対象と fixture の対応。OS 不要ケースは macOS ローカルで実行済み。過去の Ubuntu / macOS の CI 実行結果は各 run を参照する。macOS job は停止中であり、実 macOS の sandbox / ACP retry と judge の bash / codemode を CI で検証していない。Ubuntu の OS 不要テストは代替にならない。再有効化の評価は [#1418](https://github.com/otolab/agents-ensemble/issues/1418) で追跡する。macOS ローカルの実 OS 試験は `sandbox-exec: sandbox_apply: Operation not permitted` で runner 起動前に失敗しており、OS 拒否・retry の実測には含めない。

| 項目 | 実行済みの OS 不要確認 | 実 OS / 未検証の範囲 |
|------|-------------------------|------------------------|
| 1 確認回数 | cwd 内の write / edit は各1回、bash は permission 拒否まで1回。cwd 外 write → grant → write の7確認は [動作制限](builtin-pi-worker-restrictions.md#同梱拡張の組合せと確認の実測) に操作と surface を分けて記載 | 任意の操作・設定での回数は保証しない |
| 2 拒否から retry | — | 停止中の macOS job は OS 拒否後の ask / bash allow 各々の retry 許可・拒否を検証していた。ローカルでは未実測 |
| 3 grant / retry 引数 | grant は初回 ask の permission-system 2確認と sandbox human 確認を通し、許可・拒否の副作用を確認 | bash `sandbox_permissions` の OS 拒否後 retry は停止中の macOS job が対象。ローカルでは未実測 |
| 4 所有者 / 競合 | 通常構成で3 tool の sandbox 所有者を確認。明示的な同名 tool 競合3種は `session/new` を失敗させる | 任意の不一致に対する汎用ガードは [#1022](https://github.com/otolab/agents-ensemble/issues/1022) |
| 5 子セッション | **非該当**：現製品には worker 内の子セッションを生成する同梱・公式案内の経路がない。手動接続した2つの実 ACP process による転送・所有者・セッション許可分離の試験は補助検証 | 任意拡張による実子生成、子への拡張適用と実 conductor への承認到達は保証対象外。手動 fixture はそれらを証明しない |
| 6 broker | 通常 worker の permission-system Yes / No と sandbox grant Allow once / Deny を実 ACP・inbox / pipeline / resolve tool で検証 | 停止中の macOS job は実 `ConductorSession` で permission Yes、実 OS 拒否後の sandbox retry 許可・拒否と grant 許可を検証していた。permission No と grant 拒否は実 `ConductorSession` では検証していない。ローカルの実 OS retry は未実測 |
| 7 モデル審査 | human grant fixture では sandbox の `ModelRegistry.complete` の呼出しが0回で、worker の scripted model 呼出しは4回 | human の他の全経路や authorizer との接続後の組合せは未検証（[#1003](https://github.com/otolab/agents-ensemble/issues/1003)） |

実行する CI job の結果 JSON は指定ケース数と各 status を確認する。前提未設定で全 skip しても成功にはしない。実 OS fixture は `SANDBOX_UNAVAILABLE` を対象操作の拒否と区別し、runner 起動不能を失敗として診断に残す。

## 明示的な skip の記録

環境条件による `skip` / `skipIf` は、テストまたはこの表に次の3点を残す。

1. **必要条件** — 環境変数、設定ファイル、認証、OS / 実行環境
2. **理由** — 条件が欠けたときに実行できない外部境界
3. **解除方法** — 条件を満たして再実行する手順。恒常的に解消できない依存なら追跡 Issue

| skip / guard | 必要条件・理由 | 解除方法 / 追跡 |
|--------------|----------------|------------------|
| `boundary-wire-lean.test.ts` の `describe.skipIf` | `ENSEMBLE_LEAN_WIRE_LAKE` が未設定なら Lean を起動できないため skip。通常の TS テストに Lean を必須にしない | [Lean の検証手順](../formal/lean/CONVENTIONS.md#記述と検証)に従い build 後、`lake` のパスを設定して実行。CI の Lean job では実行を必須とする |
| Cursor SDK integration の `describe.skipIf` | Cursor 認証がない、または `ENSEMBLE_CURSOR_SDK_INTEGRATION_SKIP` が指定された場合は実 SDK suite を skip | 認証とネットワークを用意し、skip override を unset。HOME 準備失敗は skip せずエラー |
| `codex-model-reasoning.integration.test.ts` の `describe.skipIf` | codex-acp または Codex の optional dependency がなければ、実 adapter と app-server への設定適用を確認できない | optional dependency を含めて `pnpm install` し、対象 suite を再実行 |
| `acp-bridge.integration.test.ts` の `describe.skipIf` | `test-acp.yaml` がない場合、または設定された `agentCommand`（省略時は PATH 上の `agent`）を見つけられない・実行できない場合、実 ACP backend を起動できない。skip 時は不足条件を suite 名に表示する | example からローカル設定を作り、`agentCommand` を PATH 上に用意するか実行可能なパスに設定して、該当 suite を実行 |
| `issue.e2e.test.ts` の `describe.skipIf` | Issue / repository 設定または conductor 認証がない場合、Issue workflow を実行できない | `test-acp.yaml` と認証を設定して `pnpm test:e2e` を実行 |
| `conductor-auth-login.e2e.test.ts` の Pi PTY test | Python 3 の標準 `pty` と POSIX process group を使えない Windows では Pi の hidden input を実端末上で確認できない。Cursor mock test は全OSで実行する | Python 3 `pty` を備えた POSIX 環境で実行。CI は Ubuntu |
| `cli-version.test.ts` の `describe.skipIf` | package 単独の unit 実行時に build artifact がない場合、dist CLI を起動できない | `pnpm build` 後に再実行。CI は build 済みのためこの skip に入らない |
| `resolve-bundled-acp-bin.test.ts` の Claude / Codex optional preset ごとの `describe.skipIf` | 対応する ACP optional dependency がインストールされていない場合、その package 内の実行ファイル解決だけは確認できない。Pi adapter は通常 dependency のため常時検証する | optional dependency を含めて `pnpm install` し、対象 workspace の unit suite を再実行 |
| CLI TTY e2e の Windows `skipIf` | Python 標準 `pty` と POSIX process group に依存し、Windows では同じ PTY 条件を提供できない | Python 3 `pty` を備えた POSIX 環境で実行。CI は Ubuntu |
| `pi-permission-worker.integration.test.ts` の Windows `skipIf` | 固定 fixture は POSIX shell の `printf` とリダイレクトを使って marker 副作用を検証するため、Windows では同じ前提を提供できない | POSIX 環境で `pnpm --filter @agents-ensemble/core exec vitest run --config vitest.config.integration.ts test/integration/pi-permission-worker.integration.test.ts` を実行。CI は Ubuntu。loader suite は Windows skip しない |
| `pi-acp-title-metadata-copy.integration.test.ts` の SDK wire case の Windows `skipIf` | fake Pi launcher を POSIX shebang 付き実行ファイルとして起動するため | POSIX 環境で `pnpm --filter @agents-ensemble/core exec vitest run --config vitest.config.integration.ts test/integration/pi-acp-title-metadata-copy.integration.test.ts` を実行。CI は Ubuntu で実行を必須とする |
| `pi-acp-prompt-failure.integration.test.ts` の Windows `skipIf` | fake Pi launcher を POSIX shebang 付き実行ファイルとして起動するため | POSIX 環境で `pnpm --filter @agents-ensemble/core exec vitest run --config vitest.config.integration.ts test/integration/pi-acp-prompt-failure.integration.test.ts` を実行。CI の Ubuntu adapter step で実行する |
| `pi-sandbox-permission.integration.test.ts` / `pi-subagent-forwarding.integration.test.ts` / `pi-sandbox-owner-probe.integration.test.ts` の Windows `skipIf` | 実拡張・子 process の fixture は POSIX 環境で検証する。subagent suite は heartbeat の PID 生存確認を行う | POSIX 環境で対象 suite を実行。CI は Ubuntu で12ケースの実行・成功を必須とする |
| `export-session-bundle.test.ts` の symlink source test | Windows では file symlink 作成に Developer Mode または symlink privilege が必要な環境がある。権限がない場合は `EPERM` / `EACCES` で fixture を作れず、その場合だけ test が理由付きで skip する | POSIX では `pnpm --filter @agents-ensemble/core exec vitest run src/session/export-session-bundle.test.ts -t "does not follow symlink sources"`。Windows では Developer Mode を有効にするか symlink privilege のある account で同じコマンドを実行 |
| `pi-sandbox.integration.test.ts` の Windows / fixture 未指定 skip | 原版 bash の直接 OS 試験は POSIX と、共有 tmp の外に書込み拒否対象を持つ専用 fixture が必要 | `ENSEMBLE_TEST_FIXTURE_ROOT` に専用親 directory、`TMPDIR` にその `tmp` を設定し、兄弟の `external` を用意して実行。実 OS runner が必要 |
| `pi-permission-worker.integration.test.ts` の sandbox / linked worktree case の fixture・stage 未指定 skip | ACP 実 worker 試験は共有 tmp の外に専用 Git repo・agentDir と、未変更 asset を含む実行可能な core stage が必要 | `ENSEMBLE_TEST_FIXTURE_ROOT`、`ENSEMBLE_TEST_CORE_STAGE`、専用 `TMPDIR` を設定して POSIX で実行。実 OS runner が必要 |
| `pi-sandbox-conductor.integration.test.ts` の macOS / fixture・stage 未指定 skip | 実 builtin worker と ConductorSession の retry・grant・runner 不可には、共有 tmp の外の専用 repo・agentDir と実行可能な core stage が必要 | macOS で `ENSEMBLE_TEST_FIXTURE_ROOT`、`ENSEMBLE_TEST_CORE_STAGE` を設定して実行。worker の `TMPDIR` は process の共有 tmp を使い、拒否対象はその外に置く。macOS job は停止中で、8ケースは CI で実行されない。再評価は [#1418](https://github.com/otolab/agents-ensemble/issues/1418) |
| `pi-model-judge-product.integration.test.ts` の OS bash / ACP reload 探査 skip | bash は OS sandbox が使える環境を要する。ACP の reload コマンド完了は現状未確認 | `ENSEMBLE_TEST_REAL_OS=1` で実 OS bash を実行できるが、macOS CI job は停止中。再評価は [#1418](https://github.com/otolab/agents-ensemble/issues/1418)。ACP reload は `ENSEMBLE_TEST_RELOAD_PROBE=1` で再現できるが成功扱いしない。Pi RPC reload 自体は別の `pi-judge-reload` で検証する |
| `pi-model-judge-product.integration.test.ts` の Windows シナリオ skip と judge の POSIX probe | 主な追加 fixture は POSIX の拡張・シェル条件を使う | Windows CI は product wrapper の write と Pi RPC reload を個別に実行し、POSIX の登録失敗通知・取消し等は Ubuntu で実行する |
| `.github/scripts/pack-executable-wrapper.test.mjs` の POSIX 条件 skip | POSIX の実行ビットと `.sh` launcher の検証は Windows に適用できず、Windows runtime は `.cmd` を使う | POSIX 環境で `pnpm test:release-workflow` を実行。CI は Ubuntu |
| `scripts/pi/cached-auth.test.mjs` の Linux 条件 skip | PID namespace / procfs の Linux 挙動を直接検証する2ケース | Linux 上で `node --test scripts/pi/cached-auth.test.mjs` を実行。CI 導入・対応は Issue #475 |

棚卸し時点で、前提と再実行方法が上記のように定まった skip は意図的なものだった。不要な skip は見つからなかった。新しい環境 skip を加える場合、理由のない恒久 skip にせず、前提・理由・解除方法と必要なら追跡 Issue を同じ変更で記録する。

## CI 常時実行範囲

`.github/workflows/ci.yml` は pull request と `main` push で次を実行する。

| CI step | 実行対象 |
|---------|----------|
| Lean | `lake build --wfail` で既定 target の `Ensemble`・`Packages`・`conductorTrace` を build し、`boundary-wire-lean.test.ts` の有限例を実行。Lean 側の整合と wire の有限例を検査し、TS と Lean の全域一致は保証しない。未接続・上下のズレや過去の固定点 trace suite は失敗条件にしない |
| Build | `pnpm build` |
| Unit tests | `pnpm test:run` — core / cli / operator-agent の全 unit suite |
| Release workflow tests | `pnpm test:release-workflow` — `.github/scripts` の Node test |
| Session resume integration | `test/integration/session-resume.integration.test.ts` |
| Codex model reasoning integration | `test/integration/codex-model-reasoning.integration.test.ts` |
| Claude and Pi worker ACP adapter integration tests | `test/integration/worker-model-reasoning-adapters.integration.test.ts`、`test/integration/pi-acp-prompt-failure.integration.test.ts`（Claude ACP 0.70.0 / BYO・builtin `@otolab/pi-acp@0.0.35-otolab.4` と core wrapper、Pi 確定失敗・取消・retry・preempt） |
| Published Pi sender / adapter permission-input boundary and conductor | `test/integration/pi-acp-title-metadata-copy.integration.test.ts` / `test/integration/permission-system-v2-worker.integration.test.ts` / `test/integration/permission-system-v2-conductor.integration.test.ts`（公開 sender / adapter、実 ACP SDK、未変更 Pi / conductor。モデル応答と ask 設定は fixture） |
| Operator usage integration | `test/integration/usage-operator.integration.test.ts` |
| Conductor auth login e2e | `test/e2e/conductor-auth-login.e2e.test.ts` — 実 CLI から Pi OAuth URL / hidden manual-code 入力 / login 完了までを fake runtime で検証し、Cursor login SDK dispatch も credential-free fake で確認 |
| Pi conductor integration | `pi-conductor.integration.test.ts`、`pi-headless-settings.integration.test.ts`、`pi-conductor-agent-registry.integration.test.ts` |
| Pi local provider tool integration | `test/integration/pi-local-provider-tool.integration.test.ts` — 127.0.0.1 限定の固定応答 fixture で conductor と builtin / BYO Pi ACP worker の tool round trip、usage・partial metadata・取消・失敗・session load を確認。usage の値は fixture の既知値であり、実 provider の実測ではない。外部 provider・認証情報は使わない。worker 縦切りは実行可能な `pi` の symlink を使うため Windows で skip（POSIX CI で実行） |
| Builtin Pi permission integration | `test/integration/pi-permission-worker.integration.test.ts`、`test/integration/pi-permission-loader.integration.test.ts`、`test/integration/pi-permission-cleanup.integration.test.ts` — 実 builtin adapter / Pi CLI / ensemble permission と loopback model を用いた ask・deny・副作用、直接指定 extension の loader 失敗、cleanup の retry・診断と失敗報告を検証。認証や実 provider は不要。worker suite は Windows で skip、loader と cleanup suite は skip しない。CI は Ubuntu で3 suite を実行 |
| Builtin Pi sandbox coexistence | Ubuntu: `pi-sandbox-owner-probe` / `pi-sandbox-permission` / `pi-subagent-forwarding` の12ケースと worker の OS 不要5ケース。実 OS 8ケースの macOS job は停止中で、CI では実行されない。Ubuntu job は対象ケースの全 skip を含む未実行を失敗とする。loopback model を使い、外部認証は不要 |
| Builtin model judge | Ubuntu: 固定応答による product wrapper・実 conductor への登録失敗通知と明示解消／取消し・親の foreign 先行占有と child relay の実測・Pi RPC reload / session 世代切替・実 conductor 取消し。RPC の `new_session` は進行中の旧観測を abort して再利用 ID を defer、新 ID を新 dispatch として判定することを確認する。親の先行占有時には foreign link の defer と allow の両方を試し、正規 judge の保証と他者の判定を区別する。ACP slash-command reload の完了や reload 後の judge 操作は保証しない。OS bash と ACP reload 探査の skip は明示検査し、それ以外の対象は実行必須。macOS の実 OS bash と judge 併存 retry / grant は job 停止中のため CI では実行されない。Windows は wrapper write と Pi RPC reload / session 世代切替を実行。固定応答はモデル品質を測らない |
| CLI TTY e2e | `tty-close-process.e2e.test.ts`、`issue-pi-tty-exit.e2e.test.ts`、`issue-pi-tty-close.e2e.test.ts` |

固定版の実 select と forwarding を個別検証するときは、`pnpm --filter @agents-ensemble/core exec vitest run --config vitest.config.integration.ts test/integration/pi-sandbox-permission.integration.test.ts test/integration/pi-subagent-forwarding.integration.test.ts` を POSIX 環境で実行する。前者は directory grant の select と後続の write を、後者は idle 親への実転送、待機中の終了、subagent 単位の session grant を検証する。どちらも loopback model を使い、外部 provider 認証や OS sandbox の実効性は検証しない。CI の Ubuntu job でも実行する。

常時実行の integration / e2e は Fake、ローカル fixture、または隔離された Codex を使い、Cursor / GitHub 認証や `test-acp.yaml` を要求しない。PTY suite には Ubuntu runner 上の Python 3 `pty`、POSIX process group、Git が必要であり、Pi TTY suites は localhost bind も使う。Issue workflow 全体、外部サービスへ接続する実 ACP、実 Cursor SDK の suite は通常 CI の対象外。`.github/scripts` の Node tests は対象だが、`scripts/pi/cached-auth.test.mjs` は対象外である。

Claude / Pi worker adapter suite は、依存関係 install 後に core workspace から Claude の optional adapter `@agentclientprotocol/claude-agent-acp/dist/index.js` と Pi fork の両 alias を解決できることを CI step が確認してから実行する。BYO と builtin は `0.0.35-otolab.4` を使う。suite は実 adapter と fake Claude SDK / Pi CLI を使い、`session/new`・`session/load` 時に model と推論レベル（Claude の `effortLevel` / Pi の `thinkingLevel`）が適用されることを確かめる。Pi builtin fixture は別 Issue の同名 worker を同時に起動し、それぞれの map entry が残って `session/load` できることを確認する。さらに fork の `session/list` が `settings.json.sessionDir` 側の transcript を返し、`PI_CODING_AGENT_SESSION_DIR` 側の worker transcript を返さないことも確かめる。map と transcript の POSIX mode が directory `0700` / file `0600` になること、worker map がある状態で process を停止・再起動して `session/load` できること、map を削除して resume した場合は transcript が残っていても失敗し新しい session map を作らないことも検証する。さらに fake Pi CLI の shell child から fixture の `~/.gitconfig`、`~/.ssh/config`、GitHub CLI 設定を読み、wrapper が利用者 home を復元することを確認する。BYO fixture は従来の PATH と home-based session map を確認する。Pi は fake CLI のため provider 認証や実リクエストは不要です。通常利用時の Pi provider 認証条件は [Pi worker runtime](config.md#pi-worker-runtime) を参照してください。CI は Ubuntu / Node.js 22 で adapter / POSIX tests を、Windows の専用 job で実 ACL tests を実行します。Windows ACL test は DACL を設定した後に owner・ACE 数・identity・権限・inheritance を読み戻して確認します。Claude suite は optional adapter がないローカル環境で skip し、実 adapter integration suite は Windows で skip します。

Builtin Pi worker の保存 root に関する unit / session tests は、既定 user root と custom `conductor.pi.agentDir`、config 変更後も保存済み HOME から resume すること、SessionResumeStore generation ごとの root、旧 Store の default fallback、Issue / workspace の旧 map 移行を確認します。migration は指定 ID / cwd と transcript header を照合し、対象 entry だけを新 map に書きます。既存 map の競合、未完了 transcript の retry、同 HOME の lock 競合、旧データ保持も確認します。共通 reader の core / CLI / operator-agent tests は保存済み HOME を使い、現在の Pi resource root 変更や `common.pi.agentDir` から独立して履歴を読みます。

## 参照

- [development.md](development.md) — 開発環境・テスト実行
- [architecture.md §4](architecture.md) — ACP 起動パターン
- [modular-prompt: TESTING_STRATEGY.md](https://github.com/otolab/modular-prompt/blob/main/docs/TESTING_STRATEGY.md)
- [modular-prompt: vitest.config.ts](https://github.com/otolab/modular-prompt/blob/main/packages/driver/vitest.config.ts)
