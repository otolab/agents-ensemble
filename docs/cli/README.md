# agents-ensemble CLI

> **正本:** npm の `@agents-ensemble/cli` と GitHub の CLI 利用者向け入口。インストール・最小クイックスタート・doc 索引を掲載します。

`@agents-ensemble/cli` は、GitHub Issue を起点に conductor が worker を起動・制御する CLI です。conductor は Pi（既定）または Cursor SDK を使います。worker は ACP preset に従って、それぞれの CLI / runtime と認証を使います。

GitHub を正本にしない作業には **`ensemble run [brief]`** を使います。brief はプロンプト用ファイルのパスです。省略すると `(empty)` を placeholder とし、TTY ではオペレータの指示を待ちます。`ensemble run --message "指示"` で初期メッセージを渡すこともできます。従来の `ensemble run brief.md 指示` と `ENSEMBLE_OPERATOR_MESSAGE` も使えます。初期メッセージの併用制限や非 TTY の終了条件は [オペレータ入力](../operator-input.md#cli-からの初回オペレータメッセージ)を参照してください。

`--conductor-cwd` で slug をアンカーする cwd を指定し、状態は `~/.ensemble/workspaces/<slug-key>/` に保存します。`ensemble run list` で workspace 一覧、`--continue` で同一 slug の最新 run を再開します。詳細は [ADR 0085](../adr/0085-ensemble-run-workspaces-and-notes.md)。

`run` の conductor は Pi が既定で、Cursor SDK は **experimental** です。Cursor は Notes tools と選択した MCP 設定を SDK に渡しますが、実 Cursor を使う Notes・MCP・resume の一連の動作は通常 CI で検証していません。MCP は SDK と接続先に依存し、resume は現在の設定で backend 側の復元を試みるため、設定変更や保存 session の状態によって失敗し得ます。Notes は会話の復元とは別に workspace に残ります。詳細は [architecture の run backend](../architecture.md#ensemble-run-の-conductor-backend) を参照してください。

`ensemble setup` で Cursor を選べても、この run の位置付けは変わりません。`ensemble doctor check` の通常の設定・認証チェックも run の動作確認ではなく、自然言語 request は Cursor backend に対応していません。profile の対応入口の宣言は backend の動作保証ではありません。

同じ session は一度に一つのプロセスで実行します。別プロセスが同じ session を `--resume` / `--continue` しようとするとエラーになります。実行中のプロセスを終了してから再試行してください。異常終了した場合も、プロセス終了時に OS が lock を解放します。SQLite の file locking が機能するローカル filesystem が必要です。

ライブラリから実行する場合、後始末や保存の完了を確認できなかった session の lock は、そのプロセスが終了するまで保持されます。強制停止時に worker の接続・load・再作成や close が進行中、または close が失敗した場合も、旧 worker の停止を確認できないため保持します。強制停止時の close は最長 1 秒で待機を打ち切り、完了を確認できない場合は同様に保持します。同じ session を再開するにはプロセスを再起動してください。旧バージョンや直接ファイルを書き換える外部ツールは lock に参加しません。これらのツールは session の停止中に実行してください。

調査と資料整理には同梱の team profile を `ensemble run brief.md --profile workspace-research` で指定できます。conductor が調整と Notes への記録を担い、explore と librarian が作業します。同名の profile がある場合、project、user、bundled の順に優先されます。`ensemble profiles list` では対応する入口の宣言と未指定・不正を区別できます。宣言は選択の目安であり、起動を制限しません。

`ensemble run brief.md --name investigation` は指定名を cwd の `.ensemble/workspace.json` に記録します。以後は同じ cwd から `ensemble run --continue` で再開できます。すでに別の slug が記録された cwd では別名を指定できません。

名前を変更するときは、すべての Ensemble セッションと対象 workspace の Notes などの操作を停止し、その cwd で `ensemble workspace-rename investigation new-name` を実行します。別の cwd を指定する場合は `--conductor-cwd <path>` を使います。保存ディレクトリとセッションの参照先を移行し、アンカーを更新します。移動先が存在する場合は空ディレクトリでも拒否します。未対応の session resume store や引き継ぎ確認待ちの worker がある場合も、変更前に拒否します。外部ツールが独自に保存した slug の参照は移行できません。

変更後の `ensemble run --continue` では保存済み worker を直接読み込まず、再作成待ちにします。conductor が新しい worker session を作り、引き継ぎ報告を確認するまで次の指示は受け付けません。以前の session ID と保存先は世代履歴に残りますが、以前の会話自体が新しい session に復元されるわけではありません。保存元と現在の workspace が異なる builtin Pi worker は、旧 HOME を元の workspace identity で検証し、新 session を現在の workspace 用 HOME で起動します。

rename 中のエラーでは元に戻すことを試みます。強制終了や巻き戻し失敗後は、すべての操作を停止したまま `ensemble workspace-rename-recover` を実行してください。記録された内容と実際のファイルが異なる場合は自動復旧を拒否するため、データを保全してから状況を確認してください。復旧記録が残っている間はセッションの起動も拒否します。

復旧前には journal の SHA-256 と、保存前後の session・アンカーの形式と対応関係を検査します。SHA-256 は偶発的な破損の検出用であり、journal とハッシュをともに書き換えられる相手に対する認証ではありません。破損した journal や checksum のない旧形式は自動復旧できません。削除や編集をせず保全して調査してください。

対応するバージョンのセッションと rename は排他しますが、旧バージョンや外部プロセス、Notes などの非協調操作は排他できません。移行中はそれらを起動しないでください。移行後のセッション記録は旧バージョンでは読めません。journal はプロセスの中断に備えるもので、電源断やストレージ障害後の整合性は保証しません。

新規 run の worker は既定で conductor cwd を共有します。`session.worktree` の設定値は run の既定を変えません。`ensemble run brief.md --worktree isolated` を指定すると、worker 全員を `<repo-root>/.ensemble/worktrees/run-<slug>` に隔離します。`--worktree in-repo` は既定と同じ動作です。isolated では profile の `workers[].workspace` は指定できません。conductor cwd は変わらず、worktree は OS sandbox ではありません。GitHub Issue の取得や monitor は使いません。

isolated の新規 branch は、Issue と同じく origin の既定 branch を fetch して使い、remote がない、または fetch が失敗した場合はローカル HEAD を使います。元の未コミット変更はコピーしません。再利用・再開時には fetch しません。Git repo でない場合や作成・照合できない場合は理由を示して失敗し、in-repo へ切り替えません。

worktree と branch の対応は workspace に保存します。`--continue` / `--resume` は保存モードを引き継ぎ、指定が矛盾すれば失敗します。旧 session は in-repo として再開します。`workspace-rename` 後も元の path・branch を再利用し、旧 slug の worktree を別 workspace が勝手に採用することはありません。worktree が削除・変更されて照合できない場合は別名で作り直さず失敗します。

run の isolated worktree は `/exit` を含め、いずれの終了時にも自動削除しません。不要になったら変更と branch の内容を確認したうえで利用者が管理してください。worktree 作成後に workspace の対応情報を保存できなければ起動は失敗し、worktree は残ります。対応情報とは別の session store には mode を含む初回 snapshot を保存します。これに失敗した場合も worker と conductor の作業を開始せず、worktree と対応情報を残します。開始後の通常の session store flush は引き続き best effort で、必須の更新には個別の失敗処理があります。詳細は [ADR 0106](../adr/0106-run-isolated-worktree.md) を参照してください。

旧バージョンで保存された prompt 世代不明の workspace worker は、初回再開時に新しい ACP session へ一度切り替わります。旧 session と履歴は保持されますが、会話は新 session に自動継承されません。conductor が handoff を確認するまで新しい作業指示は保留されます。切替後は通常の session 再開を使います。切替の初期化に失敗した場合は旧 session の保存情報から再試行します。保存結果が不明な場合は停止し、保存された session ID と履歴を確認してから再開します。

conductor は `create_note` で summary 必須のノートを作り、`push_memo` でメモを追加できます。`list_notes` は summary と最新メモの冒頭を一覧し、`read_note` は既定で最新メモを返します。履歴は `includeHistory` と `historyOffset` / `historyLimit`、archive 済みメモは `includeArchived` で読めます。`archive_note` / `archive_memo` で非表示にした内容も読取可能です。Notes は workspace ごとに共有され、再開後も残ります。

`ensemble notes` は operator や run worker から同じ workspace Notes を操作します。例えば、operator は slug を明示し、worker は harness が渡す環境変数を利用できます。

```bash
# create の出力から得た ID を NOTE_ID に設定する
ensemble notes create --slug investigation --summary '調査の記録' --json
printf '%s\n' '確認した内容' | ensemble notes push --slug investigation --note "$NOTE_ID"
# ensemble run の worker 内（slug、repo root、conductor cwd は harness が注入）
printf '%s\n' 'worker の調査結果' | ensemble notes push --note "$NOTE_ID"
ensemble notes list --include-archived
ensemble notes show "$NOTE_ID" --history --offset 0 --limit 20
ensemble notes show "$NOTE_ID" --history --include-archived
ensemble notes archive "$NOTE_ID"
ensemble notes archive-memo --note "$NOTE_ID" --memo "$MEMO_ID" --archived false
```

各コマンドは `--repo-root`、`--slug`、`--conductor-cwd`、`--json` を受け付けます。slug は明示指定、`ENSEMBLE_WORKSPACE_SLUG`、conductor cwd の `.ensemble/workspace.json` の順に解決します。暗黙解決では既存 anchor だけを読み、新しい anchor は作りません。anchor がない場合は終了コード 2 です。Issue session 向けの Notes はなく、Issue worker には workspace 環境変数を注入しません。明示 slug での手動利用はセッション外でも可能です。repo root は明示指定、注入された `ENSEMBLE_WORKSPACE_REPO_ROOT`、git root の順に解決します。conductor cwd は明示指定、注入された `ENSEMBLE_WORKSPACE_CONDUCTOR_CWD`、現在の cwd の順です。

本文は前後の空白を除いて非空、UTF-8 で最大 512 KiB です。終了コードは成功 0、実行エラー 1、引数やコンテキストのエラー 2 です。`--json` 指定時、stdout には JSON のみを出力します。store は同じ note の更新をファイルロックで直列化し、一時ファイルから rename して保存します。ロックに参加しない外部の直接編集や、ファイルシステムのロック・rename の信頼性は保証しません。更新途中のプロセス終了では、完了前の更新は失われる場合があります。電源断やストレージ障害後の保存も保証されません。同じ slug を使う人は誰でも読み書きできます。

`ensemble run` の共通プロンプトには Issue / PR を正本とする既定は含まれません。ただし、同梱の既定 team profile は Issue / PR を前提とする materials を含むため、run では上記の `workspace-research` など、run に適した profile を指定してください。`config.yaml` の `profile.runDefault` に設定すれば run 専用の既定にできます。優先順は `--profile` > `ENSEMBLE_DEFAULT_PROFILE` > `profile.runDefault` > `profile.default` > 同梱 default です。

## project の信頼判断

`ensemble issue` / `ensemble run` は起動時の project root を確認し、未確認・拒否では project 定義を自動読込せず user / bundled 側で続行します。状態は `ensemble trust status`、変更は `ensemble trust allow` / `deny` / `reset` で行います（各コマンドで `--repo-root` を指定可能）。対話・非対話の動作と保存対象は [project の信頼判断](../settings.md#project-の信頼判断) を参照してください。

## インストール

Node.js 22.19.0 以上を用意し、npm または pnpm でインストールします。Pi 依存の要件に合わせて最低バージョンを引き上げたため、22.13〜22.18 を使用している場合は Node.js を更新してください。

```bash
npm install -g @agents-ensemble/cli
# または
pnpm add -g @agents-ensemble/cli

ensemble --help
```

## Conductor backend の選択

既定の backend は Pi です。TTY の `ensemble setup` で backend と認証を用意し、`ensemble models select <provider>/<model>` で既定モデルを選択できます。Cursor SDK を使う場合は setup で Cursor を選ぶか、config / profile で `conductor.backend: cursor` を指定します。

```yaml
conductor:
  backend: cursor
```

Pi backend の初回セットアップ、resource root、provider 認証、モデル管理、missing key / 401 からの復旧は [Pi conductor セットアップと認証](https://github.com/otolab/agents-ensemble/blob/main/docs/pi-conductor-setup.md) が正本です。`models sync` は Pi store の明示更新で、以前の比較・追加操作ではありません。Pi の user root は `conductor.pi.agentDir`、`PI_CODING_AGENT_DIR`、`~/.ensemble/pi/` の順、project root は `conductor.pi.projectDir`、`<repoRoot>/.ensemble/pi/` の順で解決します。

clone 後、TTY で `ensemble setup` を実行します。Pi では store と組み込み候補から provider を選ぶか、独自 provider を宣言できます。API key は user `auth.json`、command は user `settings.json` に登録し、OAuth は既存 `auth login --provider` を案内します。setup は既定モデルを選びません。`ensemble models select <provider>/<model>` を使ってください。設定と認証は user 層に保存し、既存 project 設定は変更しません。project/profile 設定は user 設定より優先される場合があります。CI / headless では設定と認証を手動で用意できます。

Pi の認証 CLI は backend に分岐します。Cursor は Cursor SDK のログイン、Pi は provider 単位のログインです。Pi OAuth は SSH / tmux の TTY から進められ、URL は OSC 8 非対応端末でもコピーできる形で表示します。貼り付ける authorization code は入力中に表示しません。TTY の動作、OAuth の stderr 出力、project OAuth の制約、認証優先順、復旧手順は [Pi conductor セットアップと認証](https://github.com/otolab/agents-ensemble/blob/main/docs/pi-conductor-setup.md) を参照してください。

Pi は headless の `createAgentSession` を使い、Pi CLI の `<cwd>/.pi/` 設定とは独立しています。resource discovery、`settings.json` の headless 対応範囲、`models.json`、MCP の制約は [config.md](https://github.com/otolab/agents-ensemble/blob/main/docs/config.md) と [ADR 0025](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0025-conductor-agent-backend-sdk-and-pi.md) を参照してください。

headless conductor の設定キーと create / reload / resume の適用範囲は [config.md の headless 対応範囲](https://github.com/otolab/agents-ensemble/blob/main/docs/config.md#settingsjson-の-headless-対応範囲) を参照してください。

Pi の MCP transport、OAuth、resource tools と現行の resume 動作は [architecture](../architecture.md) を参照してください。

resume は現在の backend 設定で復元を試みます。保存時と backend が異なる場合は通知されますが、backend 間の session 互換性は保証されません。system prompt と認証の設計経緯は [ADR 0025](../adr/0025-conductor-agent-backend-sdk-and-pi.md) を参照してください。同 ADR の resume 差分拒否は現行動作と異なります。現行の resume 動作は [architecture](../architecture.md#ensemble-run-の-conductor-backend) を参照してください。

backend を選んだ後の主経路は共通です。リポジトリのディレクトリで、対象 Issue を同じ `ensemble issue <url>` コマンドに渡します。

## 認証後の設定調整 — `ensemble doctor`

`ensemble setup` は conductor backend の選択と conductor 認証を準備する入口です。認証後の `ensemble doctor` は、同じ conductor backend を使う独立した対話 configurator として、worker preset や Issue 実行時の設定を確認・提案します。Issue session、team profile の実行、worker の起動は行いません。doctor が読める・変更できるのは、secret を含まない許可済み config 項目だけです。Pi backend では Pi user/project の prompt template と skill 本文を読み込まず、`/name`・`/skill:name` の展開も無効にします。doctor 専用の role/materials は引き続き system prompt として使います。書き込み前には変更内容と保存先を TTY に表示して同意を確認します。

`ensemble doctor check` は設定ファイルを変更せず、診断でファイルを作成しない非対話診断です。ただし設定された `!command` 参照は実際に実行します（後述の信頼境界を参照）。team profile や Issue session を読み込まず、conductor backend / 認証情報の有無、worker adapter / CLI の PATH 前提、secret を含まない許可済み config 項目を確認します。merged config の `acp.tags` と `acp.models` も表示し、参照先が存在しない mapping は失敗として報告します。profile は読まないため、どの worker がその mapping を選ぶかは未確認です。未対応 tag は `default` mapping、なければ preset native default へ委譲されます。ACP model ID の外部 runtime での存在や worker CLI の認証、GitHub のログイン状態は検証しません。

Pi conductor と extraction / compaction の各モデルは settings / models のローカル選択を検査し、専用設定か継承かを表示します。extraction の未指定時は起動時に解決された conductor model を継承します。compaction の未指定時は直近 assistant 履歴のモデル、なければ live session model に委ねるため、静的に実効モデルは確定しません。`conductor.pi.compaction.enabled: false` は ensemble の専用 compaction を無効にし Pi 標準へ委譲します。専用 auxiliary model の不存在、virtual、custom model の明示上限不足や不正な上限は確定できれば失敗として報告します。extraction では `contextWindow` が `maxTokens` 以下で入力予算がない場合も失敗です。Pi user 定義の一部は実行時 registry の既定値が必要で未確認になります。`skipped` は無効・対象外・実行時依存・情報不足を含み、すべて正常という意味ではありません。

builtin Pi worker の model judge は別設定の形式とローカル catalog の手掛かりを確認しますが、authorizer の有効化は保証しません。設定ファイルが未作成の場合は skipped、空テンプレート（provider / model が空）のまま作成されている場合は設定されていないものとして失敗と報告します。さらに、judge が指す provider / model が worker の registry（builtin catalog、models-store overlay、models.json 定義）で実際に引けるかを、network も stream も伴わずに確認します。引けない場合は、判断が defer されることと併せて失敗と報告します。静的な成功は実認証・モデル呼出しや、抽出入力・compaction 履歴が収まることを保証しません。追加のモデル静的調査は credential や theme を読み取らず、extension を実行しません（従来の認証チェックは別です）。

あわせて、config 読み込み警告（`config.warnings`、警告分類と件数のみで常時 ok）、agentDir の解決根拠と経路別実効値（`config.agentDir`。builtin worker が引けない解決になっている場合のみ失敗）、実行環境前提（`environment.prerequisites`。Node / pnpm バージョンの照合と、対象ディレクトリの stat による mode / owner 確認。書き込みテストは行いません）、cached auth の権限（`credentials.cachedAuth`。`~/.ensemble/pi/cache/auth` 配下のディレクトリ 700 / ファイル 600 からの逸脱を stat のみで確認し、本文は読みません）を確認します。models-store の鮮度は独立チェックとして出しません。judge の registry 解決に内包されるためです。custom 定義の cost 欠落も検査しません。Pi の合成後は欠落した cost がゼロ埋めされて区別できず、合成前の定義を直接パースすると Pi の設定解決仕様の二重実装になるためです。

`credentials.commandExec` は、設定された Pi の `!command` 参照（settings.json の apiKeys、models.json の apiKey、auth.json の command 型）を既定で実際に起動し、エラーなく応答を返すかだけを検証します。対象は agentDir と projectDir の両方で、projectDir の `!command` も Pi 本体が実行可能な設定として扱うため含めます（参照元識別子で由来を区別します）。実行は Pi 本体の `!command` 経路（隔離 provider ＋ `getAuth`）をそのまま使い、cwd / env も本体と同じです。このため doctor check はユーザーが設定した command を実行します。とくに projectDir の設定はリポジトリ側に置かれるため、信頼できるリポジトリでのみ実行してください。結果は参照元識別子（どの設定ファイルのどのスロット由来か）と成功／失敗の分類のみを示し、コマンド文字列・引数・解決値はレポートに一切含みません。診断でファイルを作成しないよう、runtime 生成時は store を作成しない設定で読み取ります。実行させたくない場合は `--no-exec` を付けてください。その場合このチェックだけが skipped になり、終了コードには影響しません。LLM への実呼出しや judge の推論判定は行いません。worker の起動（spawn スモーク）も行わず、spawn 前提は従来どおり静的に確認します。

```bash
# 引数なし: harness が把握できる基本情報のみ。agent / model は起動しない
# ただし設定された !command 参照は実際に起動する（--no-exec で無効化できる）
ensemble doctor check
ensemble doctor check --json
ensemble doctor check --no-exec

# 自然言語の依頼を指定した場合だけ、read-only diagnostic agent が1 turn動く
ensemble doctor check "why is the worker preset unavailable?"
ensemble doctor check --json "review the effective worker and GitHub config"
```

自然言語 request は positional arguments を空白で結合して渡します。option のように始まる request は `--` の後ろに置いてください。`--repo-root <path>` で対象 repository を指定できます。request を省略すると、agent/model の起動は行わず、model catalog を含む追加 network 操作も行いません（registry 解決はオフラインのローカル解決のみ）。ただし設定された `!command` 参照は上記のとおり実際に起動します。request がある経路は Pi backend のみで受け付け、既存 conductor auth context を使って read-only 診断 agent を1 turnだけ実行します。Cursor backend では認証の有無にかかわらず agent を起動せず、`backend_unsupported` / exit code 2 を返します。auth がない場合も、report には auth failure と `ensemble auth` / `ensemble setup` の next action を残したうえで exit code 2 を優先します。どちらの backend でも、設定ファイルの書き込み、診断によるファイル作成、TTY prompt、worker 起動は行いません。Pi backend では Pi user/project prompt、skill、extension、internal MCP、Codemode、Tool Search を診断 agent に渡しません。

`--json` は harness が組み立てる固定 schema の report を出力します。`schemaVersion`、`mode`、機械診断の `checks`、agent の `started` / `turns` / `answerCode` / `answer` / `answerStatus`、`nextActions`、`exitCode` を含みます。agent は最終応答として有限な診断コードを1つだけ返します。harness はコードを完全一致で検証し、チェック状態または secret を含まない allowlist 設定値から固定文を生成します。モデル出力を JSON schema や check status として解釈せず、自由文を直接出力することもありません。未知・不正な応答は固定の generic 診断文に置き換えます。`answerStatus` は、request なしなら `not_requested`、request を実行できないか完了できなければ `unavailable`、既知コードから診断文を生成した場合は `mapped`、未知・不正な応答を generic 文に置き換えた場合は `generic` です。自然言語 request 自体は report に含めず、credential、token、`acp.env` などの secret-bearing 値も出力しません。終了コードは `0` が確定した check failure や report error なし（未確認・skipped を含む場合あり）、`1` が check failure（Pi backend の auth 不在を含む）、`2` が CLI usage error、Cursor backend の自然言語 request、または診断を完了できない実行エラーです。`schemaVersion: 1` は維持しますが、`checks` には ID や details が追加されるため、厳格な consumer は未知の項目を許容してください。認証がない場合は非ゼロで終了し、`ensemble auth status` / `ensemble auth login` / `ensemble setup` を次の action として示します。

例えば request が worker preset の値を尋ね、agent が `config.acp.defaultPreset` を選ぶと、harness は allowlist snapshot から実際の値と source を取り出して固定文にします。自由文やモデルが返した設定値をそのまま表示することはありません。

設定の保存先は user config が既定です。対象 repository の `.ensemble/config.yaml` に保存する場合だけ `--project` を明示します。doctor は secret を尋ねたり表示・保存したりしません。worker CLI の認証は [ADR 0028](../adr/0028-authentication-delegation-and-ensemble-auth.md) に従って各 CLI に移譲されるため、必要な場合はその CLI 側で準備してください。

```bash
# 対話 configurator（user config への保存が既定）
ensemble doctor

# 対象 repository の project config に保存することを許可
ensemble doctor --repo-root /path/to/repository --project
```

設定項目と解決順は [設定値リファレンス](../settings.md) と [ensemble 共通設定](../config.md) を参照してください。

## permission 停滞警告の閾値

`ensemble issue` の `--permission-deadlock-stall-ms <n>` で、worker の permission が停滞したときに警告・conductor 通知を出すまでの時間を上書きできます。既定値は **`300_000ms`（300 秒）**です。設定値の解決順と API 名は [設定値リファレンス](https://github.com/otolab/agents-ensemble/blob/main/docs/settings.md) を参照してください。poll 間隔と worker UI の挙動はこのオプションでは変更しません。

## dispatch hold reminder の間隔

dispatch hold が続く間、harness は既定 **30 分ごと**に、held buffer の件数と解除を促す reminder を operator 向け telemetry として表示します。`ensemble issue` の `--dispatch-hold-reminder-ms <n>` で間隔を上書きできます。通知のみで、自動解除はしません。詳細と API 名は [設定値リファレンス](https://github.com/otolab/agents-ensemble/blob/main/docs/settings.md) を参照してください。

## 最小クイックスタート

初回だけ、worker・選択した conductor backend・GitHub API の認証を準備します。

既定の worker ACP preset は引き続き `cursor` です。npm パッケージに含まれない Cursor Agent CLI の `agent` コマンドを使うため、先に [Cursor Agent CLI の公式インストール手順](https://cursor.com/docs/cli) に従ってインストールしてください。これは conductor の既定 backend Pi とは別の設定です。

| 対象 | 準備 |
|------|------|
| conductor（Pi、既定。clone 後の初期設定） | `ensemble setup`、続けて `ensemble models select <provider>/<model>` |
| worker（既定の Cursor ACP） | `agent login` |
| worker（Pi BYO） | PATH 上の Pi CLI と、その Pi runtime の provider 認証。[CLI 更新手順](../config.md#pi-worker-runtime)を参照。新 adapter 向けの検証・推奨版は 1.11.0 |
| worker（Pi builtin） | `acp.defaultPreset: pi` と `acp.pi.runtime: builtin` を設定。Pi CLI の追加 install は不要。provider credential は Pi user config または provider 環境変数で用意。`ensemble auth login --provider <id>` を使う場合は、選択中の conductor backend / profile も Pi にする |
| conductor（Cursor SDK、明示選択） | `ensemble auth login` |
| conductor（Pi、OpenAI API key） | TTY: `ensemble auth login --provider openai --api-key-prompt`、非 TTY: `ensemble auth login --provider openai --api-key-stdin`。user `auth.json` に保存し、`ensemble setup` でも選択可能 |
| conductor（Pi、他 provider の API key） | TTY: API-key-only provider は `ensemble auth login --provider <id>`、OAuth 共存 provider は `ensemble auth login --provider <id> --api-key-prompt`。非 TTY: `ensemble auth login --provider <id> --api-key-stdin` |
| conductor（Pi、既存 command credential） | `ensemble auth set-command --provider <id> -- '!command'`。既定で user `settings.json` に保存。project 保存は `--target project` を明示 |
| conductor（Pi、OAuth の再 login） | `ensemble auth login --provider <id>`（TTY。URL / device code は stderr、authorization code は非表示 prompt。OpenAI は既定で OAuth） |
| GitHub API（gh CLI を使う場合） | `gh auth login` |

```bash
# worker（既定の Cursor ACP。conductor backend とは独立）
agent login

# clone 後の conductor 初期設定（TTY。Pi/OpenAI または Cursor を選択）
ensemble setup

# conductor（Cursor SDK を選択した場合の再 login）
ensemble auth login

# conductor（Pi provider を再ログイン。OpenAI は既定で OAuth）
ensemble auth login --provider <provider-id>

# conductor（OpenAI API key を TTY の非表示 prompt で保存）
ensemble auth login --provider openai --api-key-prompt

# conductor（API key を stdin から非対話で保存）
secret-manager read <secret-name> | ensemble auth login --provider <provider-id> --api-key-stdin

# Pi の既存 command credential を user settings.json に登録・確認・削除
ensemble auth set-command --provider <provider-id> -- '!printf token'
ensemble auth status --provider <provider-id>
ensemble auth clear-command --provider <provider-id>

ensemble auth status
ensemble models list
ensemble models show

# GitHub API（gh CLI を使う場合）
gh auth login
```

Pi の `auth status` は provider ごとに認証情報または参照の設定有無（configured）とローカル registry のモデル定義の有無を独立に表示します。無指定では対象を一覧し、`--provider` では指定先に絞ります。認証受付の有効性・到達性は確認せず、終了コード 0 は認証成功を意味しません。configured 判定自体は settings / `models.json` の command 参照を実行せず、設定の存在を確認します。ただし、既存 runtime の初期化では user `auth.json` の保存 command が availability refresh 中に実行される場合があり、user / project の extension も読み込まれ実行される場合があります。そのため status の副作用がないことは保証しません。Cursor backend では従来どおり SDK のログイン状態と環境変数の set/unset を表示します。詳細は [Pi conductor の認証状態](../pi-conductor-setup.md) を参照してください。

GitHub API トークンを直接渡す場合は、`gh auth login` の代わりに `GITHUB_TOKEN` または `GH_TOKEN` を設定してください。

Pi builtin worker は Pi conductor と同じ user resource root（`conductor.pi.agentDir` > `PI_CODING_AGENT_DIR` > 既定 `~/.ensemble/pi/`）にある `auth.json` と Pi の provider 環境変数を使います。worker の新規 session map と transcript もこの実効 root の `worker/<repoKey>/issue-<issueNumber>/<workerKey>/` に分離され、workspace は `worker/<repoKey>/workspace/<slugKey>/<workerKey>/` を使います。既定の Pi root は `ENSEMBLE_USER_ROOT` ではなく HOME 基準です。各 session の worker HOME は SessionResumeStore に記録されるため、設定変更後の resume も保存済み HOME を使い、認証・user resource は現在の Pi root から解決します。以前のバージョンで独自 `ENSEMBLE_USER_ROOT` を使っていた場合の保存先変更と対処は [Pi worker runtime](../config.md#pi-worker-runtime) を参照してください。operator-agent の `common.pi.agentDir` は operator 自身の Pi resources 用で、worker の保存先には影響しません。Pi CLI とその shell command には利用者の `HOME` / `USERPROFILE` が渡るため、Git identity、SSH 設定・key、GitHub CLI 設定などは通常の user home から読み込まれます。別の home を使う場合は `acp.env.HOME` または `acp.env.USERPROFILE` を指定してください。`ensemble auth login --provider <id>` は選択中の conductor backend に従います。Cursor を config / profile で選んでいる場合、`--provider` だけでは Pi login に切り替わらないため、Pi backend を選ぶか Pi CLI の provider 環境変数を設定してください。Pi worker に使える credential がない場合、初回 attach は `AUTH_REQUIRED` で失敗します。

Pi CLI child の user / project resources、HOME 由来 skills、adapter が読む prompt command の経路と trust の扱いは、[Pi worker runtime の説明](../config.md#pi-worker-runtime)を参照してください。

リポジトリを clone したディレクトリで、対象 Issue を指定して起動します。

```bash
cd /path/to/your/repository
ensemble issue https://github.com/OWNER/REPOSITORY/issues/123
```

Issue セッションで conductor に reasoning / thinking level を明示する場合は `--reasoning <level>` を指定します。選択した backend と model が値に対応しないと起動前にエラーになります。config・環境変数を含む優先順位と backend ごとの対応値は [設定値リファレンス](../settings.md) と [ensemble 共通設定](../config.md#conductor-reasoning) を参照してください。

```bash
ensemble issue https://github.com/OWNER/REPOSITORY/issues/123 --reasoning high
```

起動時だけ user config を差し替える場合は `--config <path>` を指定します。指定時は `~/.ensemble/config.yaml` を読み込まず、指定ファイルを user 層として扱います。project config は引き続き別層で適用され、同じ項目は project 側が優先されます。`~` は home に展開されます。

```bash
ensemble issue https://github.com/OWNER/REPOSITORY/issues/123 --config ~/.ensemble/litellm.config.yaml
```

## worker の Bash command に一度だけ secret を渡す

Issue session 中、worker の Bash から待機 command を起動します。secret 値は worker や conductor への指示に書かず、`ENSEMBLE_SECRET_*` の実行 helper から target process の環境変数へ渡します。

```bash
# worker が実行する command。値を含めず、対象だけを指定する
"$ENSEMBLE_SECRET_NODE" "$ENSEMBLE_SECRET_CLI" secret exec \
  --label staging-api --env API_TOKEN -- \
  curl -fsS https://api.example.test/
```

harness の `[harness] secret.request` 行に worker、secret の表示名、環境変数名、実行 command と引数、cwd、有効期限、socket path、request ID が出ます。全項目を確認した上で、オペレータ自身が管理する信頼済み credential source の stdin を `ensemble secret push` へ接続してください。

```bash
credential-source-command | ensemble secret push '<socket path>' '<request ID>'
```

`secret push` は `/dev/tty` に対象情報を再表示し、`y` の入力を受けるまで stdin を読みません。worker が渡した表示値は harness log と同じ terminal control / bidi escape を適用してから出すため、制御文字で項目順や画面表示を偽装できません。この操作が worker、secret の表示名、env 名、command / argv、cwd と、一回だけの投入を承認します。`y` 以外で断ると待機 request も消費し、worker の command は実行されません。もう一度試す場合は worker に新しい `secret exec` request を作らせてください。これは secret の投入に対する明示的な operator approval です。Bash command 自体には、既存 ACP backend の permission 処理も引き続き適用されます。TTY が使えない場合は失敗し、予約済み request を消費します。値を shell argument、Issue、PR、モデルへの指示、通常の shell variable や `SEC=$(...)` の出力へ置かないでください。

この保証は push CLI が stdin を読む時点についてのものです。shell は pipeline を作るときに上流の `credential-source-command` も起動するため、TTY 承認より先に値を取得・出力したり、副作用を起こしたりする場合があります。承認前の起動や pipe buffer への出力を避ける必要がある source command は、この形で実行しないでください。上流 source の実行時期と副作用を理解し、信頼できるものだけを使ってください。

入力は **空でない UTF-8、最大 64 KiB、NUL byte なし**に限ります。改行や末尾改行はそのまま保持し、trim しません。binary 値、NUL、空値、上限超過、期限切れ、不正 ID、二重投入、worker 切断時は command を実行しません。request は120秒で失効し、同じ worker の待機は同時に一件まで、session 全体では最大8件です。secret の投入後に起動確認が届かない場合は結果が不明です。その場合は再投入せず、target の状態を調べてください。起動前の失敗は固定の generic error として表示し、backend の例外本文は出しません。

承認画面・stdin 読取中に SIGINT / SIGTERM で中断すると、CLI は予約を abort して待機 request を消費してから終了します。abort の応答を確認できない場合はその旨を表示し、request は最大120秒の期限切れまで残る可能性があります。submit を始めた後は安全に取り消せません。中断や接続切断で応答が得られない場合は「結果不明」と表示します。target がすでに起動している可能性があるため、再投入せず target の状態を確認してください。submit 開始後に起動確認を受け取れた場合は、その確認を優先して起動成功を表示します。

この機能は macOS / Linux 上の組み込み `cursor` / `claude` / `codex` / `pi` ACP preset を対象にし、custom ACP と Windows / 他 OS では有効にしません。harness は Issue worker の ACP process に CLI と Node の絶対 path、worker token、owner-only Unix socket を設定します。Pi BYO / builtin はどちらも ACP process の environment から Pi CLI の child process へ継承します。Claude ACP / Codex ACP の現行 adapter も process environment を child に継承します。Cursor は外部 `agent acp` CLI の内部実装に依存します。Bash tool が helper 用 environment を引き継がない環境では helper は target を起動せず失敗します。`ensemble` が worker の Bash `PATH` にあることには依存しません。custom backend で動かすために環境を手動追加する設定はありません。

対象は、利用者が環境変数で credential を受け取ると確認できる信頼済み command 一回分です。credential を argv / stdin で受け取る CLI、対話的なログイン、長時間または複数 command にまたがる credential 利用には使わず、それぞれの既存の認証経路を使ってください。特に command が credential を標準出力・標準エラーへ書くと worker の会話に漏れるため、その動作をしない target を選びます。

### 選択肢と信頼境界

| 方式 | secret の流れ | 向いている用途 / 残る制約 |
|------|----------------|----------------------------|
| `SEC=$(ensemble secret ...)` | 値が CLI stdout、shell command substitution と変数を通る | 採用しません。Bash tool の出力・trace・後続展開へ値が混ざり、モデルやログへ出る可能性があります。CLI が Bash 内にある保証にも依存します |
| harness が各 Bash 呼び出しの env に直接注入 | 値を ACP backend ごとの Bash 起動時に注入 | 理想的ですが、現行 ACP API と `cursor` / `claude` / `codex` / `pi` の組み込み adapter に共通する per-command spawn hook がありません。adapter ごとの fork / hook が必要になり、現時点では実装できません |
| `secret exec` helper | オペレータ stdin → harness の一時 IPC → helper process → 指定 target child の env | 上の例のように、固定 command 一回だけに secret を渡す用途。Bash runtime 自体へ値を返さず、absolute CLI path で backend Bash の PATH に依存しません。target とその子孫は値を読めます |

socket directory / socket の mode は `0700` / `0600`、request ID と worker token はそれぞれ暗号学的乱数 256 bit です。ID は request を照会する locator であり、単独では人間の承認や OS 身元の証明になりません。request 作成時は per-worker token を検証し、label / env / command / argv / cwd をその request に固定します。Node の portable Unix socket API は peer PID / UID を検証しないため、同じ OS user の process は trust boundary 内です。同じ user の悪意ある process は socket に直接接続し、`secret push` の TTY 確認を経ずに任意値を submit して待機 command を起動したり、request を先取り・失効させたりできます。また worker は同一 user の権限で動くため、process environment / memory を調べて値を漏らす可能性があります。したがって `y` 確認は通常の operator workflow を守るゲートであり、同一 UID の敵対 process に対する認証ではありません。この機能は OS sandbox ではなく、そのような process から値や実行権限を隔離する保証はありません。

secret byte 列を SessionResumeStore、SessionSummary、SessionLogEvent、Issue / PR、command argument へ保存・出力しません。session log には request metadata、socket path、request ID が出るため、session 中に収集した stderr / TUI capture は有効中の request へ接続可能な情報を含みます。harness は secret を JavaScript memory、IPC message、target environment に一時的に保持します。IPC の受信 fragment、連結前の application-owned Buffer、応答 body Buffer は、連結・close・timeout・error 時に best-effort で上書きします。socket から Node が渡す chunk、JSON parse が作る string、Node / OS 内部のコピーを完全消去する保証はありません。Buffer の上書きも OS process memory まで及ぶ保証ではありません。target program は secret を保存・出力・送信でき、target の stdout / stderr は worker の Bash 経由でモデルに見えることがあります。子孫 process は通常 target の environment を継承します。信頼できる target と credential source に限って使い、secret を表示しない target を選んでください。

### operator-agent

複数の Issue session を TTY から監督する場合は `ensemble operator-agent` を使います。起動元 directory、repository の `.ensemble/`、generic team profile、`~/.ensemble/config.yaml` には依存せず、既定 config は `~/.ensemble/operator-agents.config.yaml` です。`--config <path>` で別の operator config を選べます。operator-agent は `--repo-root` を受け付けません。`ensemble issue --repo-root` と `ensemble issue --config` は従来どおりです。

```bash
ensemble operator-agent
ensemble operator-agent --config ~/.ensemble/operator-agents-work.yaml
ensemble operator-agent --profile work
ensemble operator-agent --repo-filter otolab/agents-ensemble --repo-filter 'example/*'
ensemble operator-agent --resume operator-<id>
ensemble operator-agent --new
```

`--config` の relative path は起動 cwd 基準、`~` / `~/...` は home 基準です。指定ファイルがなければエラーになります。既定 config と同じ実ファイルを指す path（symlink を含む）は既定 workspace を再利用します。それ以外の config は canonical file path の SHA-256 ごとに `~/.ensemble/operator-agents/.config-scopes/<hash>/<profile>/` 以下へ workspace、watch / scheduling state、lock を分離します。同一内容でも別ファイルなら別 namespace です。設定選択用の環境変数はありません。

profile は `--profile` > `ENSEMBLE_OPERATOR_AGENT_PROFILE` > 現 config の保存会話 profile > `defaultProfile` > profile が一つだけならその profile > TTY 選択の順で決まります。暗黙の保存会話選択では現 config の record のみを候補にし、`--resume <operatorAgentId>` は global record を明示的に選べます。backend / model / reasoning は、それぞれ専用の `ENSEMBLE_OPERATOR_AGENT_BACKEND` / `ENSEMBLE_OPERATOR_AGENT_MODEL` / `ENSEMBLE_OPERATOR_AGENT_REASONING` > profile > `common.conductor` > 既定値の順です。MCP は profile の `mcp.servers` > `common.mcp.servers` の順で選択し、profile に空配列を指定すると MCP を無効にします。選択された名前の定義だけを `~/.ensemble/mcp.json` から読み、起動 repository の `.agents/mcp.json` や `.ensemble/` は参照しません。generic `CONDUCTOR_*` は参照しません。以前 project config や team profile にだけ設定していた operator 用 backend / model / prompt / Pi resources は自動変換されないため、専用 config へ手動で移してください。Pi は共通 user resource root と選択 profile の明示 root だけを読み、起動元 repository の `.ensemble/pi/` や Pi の cwd 自動探索は使いません。設定例は [operator-agent 専用設定](../config.md#operator-agent-専用設定)、Pi の詳細は [Pi resources](../pi-conductor-setup.md#operator-agent-の-pi-resources) を参照してください。

session list は user store 内の全 canonical GitHub slug group を既定 scope とし、GitHub API で repository を列挙しません。profile の `include` と複数の `--repo-filter <owner/repo|owner/*>` を指定すると、両者の一致を取り、同じ項目内ではいずれかの filter に合う repository を対象にします。list tool は `limit` / `cursor` / `nextCursor` で続きのページを返し、件数上限で結果を黙って捨てません。

選択 profile の workspace 直下に `AGENTS.md` を置くと、起動時に `prompt.instructions` に続けて読み込みます。実行中の編集は次回起動・resume 時に反映されます。読み込みエラーは起動を失敗させます。Pi と Cursor の resume 時の違いや読み込み条件は [operator-agent 専用設定](../config.md#operator-agent-専用設定) を参照してください。

会話 record は repository、profile、config namespace に結び付けず、`operatorAgentId` ごとに `~/.ensemble/operator-agents/conversations/<operatorAgentId>/conversation.json` へ保存します。Pi transcript も会話 ID ごとに同じ directory の `pi-sessions/` に保存します。`--resume <operatorAgentId>` は別 config の global ID も選べ、その起動では現在選択中の設定で復元を試します。別 config から同じ ID を同時に再開すると record / transcript / provider session を共有するため、config 別 lock はこの競合を防ぎません。同じ ID の並行 resume は避けてください。`--new` は別の会話を作り、既存 record を消しません。起動 cwd が変わっただけでは再開を拒否しません。再現できない context / resource は通知した上で選択中設定による再開を試し、backend が復元できない場合は失敗します。その場合も既存 record は保持します。`/exit` は現在の record だけを削除し、Pi transcript を削除しません。

明示的に同じ Pi `agentDir` / `projectDir` を指定した config 同士も Pi resource を共有します。config の既定 `projectDir` は namespace ごとに分かれますが、共通 `agentDir` の既定値・`PI_CODING_AGENT_DIR`・利用者が同じ場所を指定した場合は共有 root になります。共有 root 内の設定や resource の同時更新は config scope では直列化されません。

Pi の古いバージョンで tool call が省略され、その結果だけが残った会話は、更新後も自動修復されません。再開後の発話で `No tool call found for function call output` が繰り返される場合は、operator-agent を終了して `ensemble operator-agent --new` で新しい会話を始めてください。元の会話は保持されますが、新しい会話には履歴が引き継がれません。必要な情報は別途引き継いでください。

#### profile workspace のファイル操作

以下の `operator-agents/<profile>/` path と、`ensemble operator-workspace-maintain --profile <name>` の例は既定 config の場合です。別 config で使った workspace を保守するときは `--config <path>` も指定し、operator-agent と同じ namespace を選んでください。省略時は従来の default namespace が対象です。

operator-agent は `read_operator_workspace_file` / `write_operator_workspace_file` custom tool で、選択中 profile の workspace（`~/.ensemble/operator-agents/<profile>/`）内にある UTF-8 file を読み書きできます。path は workspace からの相対 path に限られ、directory 構造が操作中に変わらない通常の状態では、絶対 path、`..`、symlink の解決先が workspace 外になる path は拒否されます。write は workspace 内に必要な親 directory を作成し、既存 file を置き換えます。read / write とも 1 file あたりの上限は 1 MiB です。`list_operator_workspace_files` は指定 directory（省略時は root）を一覧し、entry の種類・size・mtime を返します。再帰は任意で、深さは既定 3・最大 10、件数は既定 100・最大 1000 です。再帰時に symlink は辿りません。`move_operator_workspace_file` は file / directory を移動し、親 directory を必要に応じて作成します。移動先が存在する場合は既定で拒否し、`overwrite: true` で置き換えます。最終 symlink の移動・上書き、directory の自己配下への移動は拒否します。異なる filesystem 間では移動先側にコピーしてから元を削除します。協調する operator-agent の workspace 操作は profile ごとに直列化します。workspace lock を取得できない場合は約 1 秒で失敗します。watch は workspace lock の後に watch lock を取得します。move の前に workspace 外の親 directory に記録を作り、中断・失敗時は通常の workspace file tool を停止します。`get_operator_workspace_move_status` は source / destination / staging の相対 path と記録のファイル名を返します。staging の `backup` は旧移動先、`copy` はコピー途中の可能性があるデータです。source も削除途中の場合があります。自動で復元・採用はしません。operator は全 agent を停止し、`ensemble operator-workspace-maintain --profile <name>` を実行してください。コマンドは workspace lock を保持し、記録と各 path を表示します。コマンドを開いたまま別端末でデータを安全な場所に保全し、完了後に `COMPLETE` と入力すると記録を削除して lock を解放します。それ以外の入力や中断では記録を残します。記録が破損している場合も自動で取り除かず、周辺の staging を手動で調べてください。停電・kernel crash に対する永続性と、旧版・外部 process・MCP・直接の filesystem 操作など共通 lock に参加しない操作は保証しません。network filesystem での lock の信頼性も保証しません。workspace の親 directory にある `.ensemble-workspace-lock-*.sqlite` とその補助ファイルは、agent や保守コマンドの稼働中に削除・移動・置換しないでください。lock DB が削除・交換されると、別 process が別の DB に lock を取得し、同時操作によるデータ損失が起こり得ます。破損した DB は操作を拒否する場合があります。保全中に外部から記録を削除しないでください。watch の管理データを守るため、workspace 直下の `watch/` とその内部は write / move / delete できません。workspace 内 symlink 経由で watch の解決先を変更する操作や、その解決先の親 directory の移動も拒否します。利用者が watch 内に置いたファイルも変更できません。read / list は可能です。事前に外部で作られた hard link や複雑な symlink の別名は保護の対象外です。write は既存 file を更新するため、hard link の共有先にも変更が反映されます。`delete_operator_workspace_file` は file または symlink 自体を削除し、directory は空でも削除しません。root および root 直下の `AGENTS.md` は move / delete できません。

各 file 操作は realpath などで path を検査してから、path-based filesystem 操作を行います。その間に同一ユーザーの別 process が workspace root や親 directory を差し替える競合（TOCTOU）は防止できず、競合時に workspace 外へのアクセスを防ぐ保証はありません。この機能は OS-level sandbox ではなく、同一ユーザーで動く任意 process を保護対象にしていません。信頼できない同一ユーザー process と profile workspace を共有しないでください。

directory 構造が変わらない通常の状態では、path 検査により Issue worktree、別 profile、`~/.ensemble/sessions/` へのアクセスを拒否します。operator-agent は backend の built-in coding tools と Pi の user extensions を無効にします。明示選択した MCP server は別経路で接続され、その tool が server process と外部サービス側で持つ権限は workspace file tool の path 制限を受けません。MCP の選択や `builtinTools: false` は OS sandbox ではありません。信頼できる server だけを選び、server process が実行する command、環境変数、接続先サービスの権限を確認してください。

file の内容は redaction されず、読み出した内容はそのまま選択中 backend に渡ります。API key、token、password、credential などを workspace file に保存したり、秘密情報を含む file を agent に読ませたりしないでください。

旧 profile-less operator conversation log は新しい record へ自動移行せず、resume も保証しません。#698 の copy-only migration は Issue session data と watch state の inventory / copy に利用できます。全 checkout を列挙してから dry-run manifest を確認し、必要な場合に `--apply` で移行してください。migration は source を削除・rename せず、異なる destination を上書きしません。手順と保全条件は [session data の migration 手順](../session-logging.md#legacy-data-の一括-inventory-copy) を参照してください。

## 保存済み session の閲覧

`ensemble session` は、保存済み conductor / worker session をローカルから読み取る CLI です。agent との会話、harness や ACP の起動、session への再接続は行いません。`operator-agent` が LLM と対話し、複数 session の監視や conductor への操作を担うのに対し、`ensemble session` は保存データを表示するだけです。

```bash
# ローカルに保存された全 repository の session を一覧する
ensemble session list

# repository / Issue で絞り込む（--github-repo も指定可能）
ensemble session list --issue-url https://github.com/OWNER/REPOSITORY/issues/123

# session ID で読むコマンドは repository scope を明示する
ensemble session show <conductorAgentId> --github-repo OWNER/REPOSITORY
ensemble session show <conductorAgentId> --issue-url https://github.com/OWNER/REPOSITORY/issues/123

# session をまとめてオフライン調査する
ensemble session export <conductorAgentId> --github-repo OWNER/REPOSITORY --output ./session-bundle

# 終了時 summary も bundle に保存し、その summary で timeline を確認する
ensemble session export <conductorAgentId> --github-repo OWNER/REPOSITORY \
  --summary ./session-summary.json --output ./session-bundle-with-summary
ensemble session timeline <conductorAgentId> --github-repo OWNER/REPOSITORY \
  --summary ./session-bundle-with-summary/inputs/session-summary.json

# Pi / Cursor の conductor 会話履歴を見る
ensemble session messages <conductorAgentId> --github-repo OWNER/REPOSITORY

# Pi conductor の作業単位を一覧し、開始 entry ID を使って区間を読む
ensemble session work-units <conductorAgentId> --github-repo OWNER/REPOSITORY --json
ensemble session transcript <conductorAgentId> --github-repo OWNER/REPOSITORY \
  --work-unit <start-entry-id> --limit 20 --json

# entry ID の両端を指定し、同じ snapshot の全ページを JSONL で出力する
ensemble session transcript <conductorAgentId> --github-repo OWNER/REPOSITORY \
  --start <start-entry-id> --end <end-entry-id> --all-pages --page-size 20 --json

# worker の既知の session 世代を古い順に確認する
ensemble session workers generations <conductorAgentId> \
  --github-repo OWNER/REPOSITORY --worker implementer

# 世代番号を指定して旧 session の会話履歴を見る
ensemble session workers messages <conductorAgentId> \
  --github-repo OWNER/REPOSITORY --worker implementer --generation 1

# workspace session も URL を指定して世代を選べる
ensemble session workers generations <conductorAgentId> \
  --issue-url <workspace-session-url> --worker implementer

# Pi ACP worker の会話履歴を見る
ensemble session workers messages <conductorAgentId> \
  --github-repo OWNER/REPOSITORY --worker implementer

# 保存済み model judge 実績を、指定した review log から調べる
ensemble session workers judge <conductorAgentId> \
  --github-repo OWNER/REPOSITORY --review-log /path/to/pi-permission-system-permission-review.jsonl

# 保存データ・終了サマリ・captured stderr を send 番号で照合する
ensemble session timeline <conductorAgentId> \
  --github-repo OWNER/REPOSITORY \
  --summary session-summary.json \
  --harness-log harness.log
```

`session list` は省略時に全てのローカル canonical GitHub slug group を対象にし、GitHub API で repository を探索しません。`--github-repo <owner/repo>`、`--issue-url <url>`、`--conductor-agent-id <id>` で絞り込めます。`--limit <n>`（1〜500）と返された `nextCursor` を使ってページを取得できます。session ID を受け取る `show` / `export` / `messages` / `work-units` / `compactions` / `transcript` / `workers generations` / `workers messages` / `workers judge` / `timeline` は、`--github-repo` または `--issue-url` が必須です。ID だけから repository を推測しません。両方を指定でき、異なる scope を指す場合はエラーになります。

### run の保存 session を読む

`ensemble run list` の各行には slug、更新時刻、最新の conductor session ID が表示されます。slug を `workspace://<slug>` の形にして `--issue-url` に渡してください。引数なしの `session list` と `--github-repo` では workspace を選べません。最新以外の session は、その workspace を指定した `session list` から選びます。

```bash
ensemble run list
ensemble session list --issue-url workspace://investigation
ensemble session show <conductorAgentId> --issue-url workspace://investigation
ensemble session messages <conductorAgentId> --issue-url workspace://investigation
ensemble session work-units <conductorAgentId> --issue-url workspace://investigation
ensemble session transcript <conductorAgentId> --issue-url workspace://investigation \
  --work-unit <作業単位の開始ID> --all-pages --json

# Pi conductor の compaction と、それより前の原文を確認する
ensemble session compactions <conductorAgentId> --issue-url workspace://investigation
ensemble session transcript <conductorAgentId> --issue-url workspace://investigation \
  --start <compactionのID> --end <compactionのID> --all-pages --json
ensemble session transcript <conductorAgentId> --issue-url workspace://investigation \
  --start <firstのID> --end <previousのID> --all-pages --json
```

`compactions` の `first` は active branch の先頭、`previous` はその compaction の直前の entry ID です。compaction が先頭の場合、`previous` はありません。原文の範囲が長いときも `--all-pages` で取得できます。作業単位のない古い session でも ID を探せます。これらは Pi conductor 向けで、Cursor conductor や worker の transcript には使えません。`messages` は user inbound と最終応答の quick peek です。tool output や thinking を含む原文は `transcript` で確認してください。

workspace でも `session export <conductorAgentId> --issue-url workspace://investigation --output <新しいディレクトリ>` を使えます。ただし workspace の usage 履歴は未対応で、bundle の `session/usage.json` に `unsupported` と記録されます。出力は秘密値を含み得ます。

`--repo-root <path>` は各 subcommand で指定できます（既定値は現在のディレクトリ）。session data の保存・通常読み取りは canonical slug を使い、`--repo-root` は clone 固有の実行 context / Pi の transcript 内 CWD 判定に使います。path-hash や project-local legacy data は通常読み取りません。各 subcommand の `--json` は JSON を出力します。例外として `transcript --all-pages --json` はページごとの JSONL です。テキスト表示は `NO_COLOR` が空でない値に設定されていると色を使いません。

`list` は user root の canonical GitHub slug に保存された SessionResumeStore の要約を更新時刻の新しい順に返します。slug 配下では保存時の `repoRoot` が現在 clone と一致するかを条件にしません。path-hash / project-local Store は通常の列挙対象ではありません。保存済み failure history がある worker については、worker 名、current / restart 対象 ID、履歴件数、最新の失敗時刻・段階・ACP session ID・restart 対象 ID・理由を表示します。JSON の `workerSummaries` はこの要約を返し、`latestFailure.error` は全文です。text の理由は160文字まで表示し、長い場合は末尾に `…` を付けます。`latestFailure.acpSessionId` だけでは restart 対象と判断できません。restart の根拠は SessionResumeStore にある current ID のみです。`restartSessionId` があれば失敗時に確認されていた restart 対象を示しますが、再起動の選択規則は変わりません。list は SessionResumeStore の `workerFailures` だけを読み、保存結果が不明な event / log は失敗履歴として扱いません。`show` は全 failure history、worker ごとの restart 対象 current ID（未確定なら「なし」）、成功した切替の generation、関連 YAML のパスと件数・時刻を表示し、理由全文も確認できます。保存された ACP worker の process 診断（終了コード・signal・起動分類など）も表示し、idle 終了も確認できます。debug opt-in 時は保存された stderr 本文も表示されます。設定・保存形式・mask の限界は [session logging](../session-logging.md#4-sessionresumestore-と-open-question-yaml) を参照してください。失敗履歴には ACP error message が含まれます。worker ごとに保存 preset と transcript reader の対応状況も表示します。ここで示すのは preset に対する reader の有無で、transcript file が現在読み取れるかまでは確認しません。

長い session の横断調査・共有・スクリプト化では `session export` を使い、bundle をオフライン調査の正本にしてください。`list` / `show` と live の `messages` / `workers messages` / `timeline` は必要な箇所を素早く確かめる quick peek 用です。

`export` は `--output <dir>` に新しい bundle directory を作ります。既存の出力先は上書きせず、エラーにします。`manifest.json` は session ID・Issue URL・`repoRoot`・`conductorCwd`・backend・worker / preset・ensemble / CLI version を記録し、入力ごとの状態、bundle 内相対 path、byte size、SHA-256 を一覧します。manifest 自体は自己参照を避けるため hash 一覧から除外します。

bundle には SessionResumeStore の raw JSON、ハーネスの `session-state.yaml` / `open-questions.yaml`、各 worker の全文 reader 結果 JSON（`messages` の 100 件制限なし）を収録します。Issue session の `session/usage.json` は、再開をまたぐ保存済み run の履歴と agent 別 token 概算を示します。終了サマリ生成後に届いた usage や保存できなかった run は、正常停止中でも含まれません。推定値の混在は `includesEstimated` で示し、worker の `requestedModel` は実使用でなく要求設定です。履歴がない旧 session は `not-recorded` でゼロとは異なり、この累計の cost は非対応です。workspace session は対象外です。worker JSON には元 transcript の絶対 path も含まれます。conductor の失敗ログがあれば `harness/conductor-failures.jsonl` として含めます。Pi conductor は Issue の canonical slug または workspace の確定済み Pi transcript を raw JSONL としてコピーします。旧 v1 transcript は原本を残して移行済みコピーを作成し、履歴・再開でも共有します。Cursor conductor は SDK から取得できた run metadata と conversation snapshot を `conductor/cursor-runs.json` に収録します。`--include-tool-calls` を指定すると `.tool-calls` もコピーし、`--summary <path>` / `--harness-log <path>` を指定すると、それぞれの入力を bundle に含めます。これらの相対 path は CLI を実行した directory 基準です。

export した summary は `inputs/session-summary.json` に置かれ、上の例のように `timeline --summary` へ渡せます。timeline は summary file を bundle から読みますが、SessionResumeStore と provider history は実行環境から別途読み取ります。bundle だけを渡して timeline を完全にオフライン再生する機能ではありません。

export は raw のままコピーし、API key・token・password、会話中の秘密値や tool 出力を自動 redaction しません。bundle と manifest の絶対 source path は機密情報として扱ってください。Issue / PR・ログ・集計先へ載せる前に利用者側でサニタイズしてください。

出力 directory と file の権限は OS によって異なります。POSIX では directory に `0700`、file に `0600` の mode bits を設定します。Windows では Node.js の `fs` mode で変更できるのは書き込み権限だけで、owner / group / others を区別できません。exporter も Windows ACL を設定・検証しません。新しく作成する bundle は親 directory から継承される ACL に従うため、owner-only は保証されません。Windows で使う場合は、意図した利用者だけにアクセスを許す ACL を設定した保存先を選び、必要に応じて ACL を確認してください（[Node.js `fs` の file modes](https://nodejs.org/download/release/latest-jod/docs/api/fs.html#file-modes)、[Windows file security](https://learn.microsoft.com/en-us/windows/win32/fileio/file-security-and-access-rights)）。

raw copy では symlink と通常 file 以外の source を追いません。任意 source、補助 YAML、Pi / Cursor / worker transcript が見つからない・読めない場合も bundle は作成し、manifest に status と warning を残します。ResumeStore が見つからない場合は export error です。harness phase が `running` / `idle` の session は process が稼働中の best-effort snapshot として warning を記録し、export 結果の status は `partial` になります。ファイル間の同時点性や Pi JSONL の書き込み競合がないことは保証しません。

`messages` は保存 session の `conductorAgentId` と明示した repository scope を使い、operator-agent の `list_conductor_messages` と同じ core provider-history API を使う quick peek 用コマンドです。Pi transcript は Issue の `~/.ensemble/sessions/github.com/<owner>/<repo>/pi/`、または workspace の `~/.ensemble/workspaces/<slug>/pi/` から読みます（user root を変更している場合はその配下）。再開・履歴・export は同じ確定済み transcript を参照します。Pi `SessionManager` の cwd には保存済み `conductorCwd` を使います。未移行の path-hash / project-local transcript は履歴に現れません。必要なデータは [legacy data の一括 inventory / copy 手順](../session-logging.md#legacy-data-の一括-inventory-copy)で移行してください。既定では新しい履歴から20件、最大100件を表示します。`--limit <n>`、`--order asc|desc`、`--cursor <providerId>` でページを指定できます。返すのは user inbound と conductor の最終応答で、tool output や thinking は含みません。本文は保存値のまま出力し、テキスト表示も `--json` もサニタイズしません。API key・token・password などを会話に入力していた場合、その値も出力されます。`messages` は raw debug 経路を保ち、sanitizer の CLI option は設けていません。アプリから core API を使う場合は、返却前に `inbound` / `text` へ利用側の sanitizer を渡せます。適用境界、エラー時の動作、秘密値保護の限界は [provider history list の API 契約](../live-open-question-control-api.md#operator-agent-の-provider-history-list)を参照してください。

### Pi conductor の作業単位と区間

`work-units` は Pi conductor transcript の active branch にある作業単位を一覧します。開始 ID・終端 ID・開始時刻・statusLine・message 件数を返し、`--json` では `conductorAgentId` と `workUnits` を持つ JSON object です。`messageCount` は作業単位の論理範囲内にある `message` と `custom_message` entry の件数です。user / assistant / tool result も含みますが、`custom` や `compaction` は含みません。`report_session_state` の成功 result が開始点です。旧データに開始点がなければ空の一覧になります。Cursor conductor と worker transcript は対象外です。

`compactions` は作業単位の有無にかかわらず active branch の compaction を古い順に一覧します。`--json` の `compactions` には `entryId`、`timestamp`、`firstEntryId`、直前 entry がある場合は `previousEntryId` が入ります。別 branch の entry は表示しません。各一覧と transcript は別 snapshot のため、間に branch が変わると ID を読めない場合があります。

`transcript` は `--work-unit <開始ID>` または `--start <ID> --end <ID>` のいずれかで指定します。entry ID は両端を含み、最初の作業単位より前の範囲も取得できます。通常は1ページを返し、`--limit` の既定は100です。`--all-pages` を指定すると開始時に開いた同一 snapshot の全ページを順に出力し、ページごとの上限は `--page-size`（既定100）で指定します。`--limit` と `--all-pages`、`--page-size` 単独は使えません。上限は message 件数の soft 上限で、call/result を分断しないため超過することがあります。

各ページには `logicalRange`、組を保つために拡張された `actualRange`、そのページの `pageRange`、生の `messages` と `records`、snapshot 全体の `diagnostics`、`hasMore` と `complete` が含まれます。記録順は `branchIndex` で復元できます。`--json` の通常出力は JSON object、`--all-pages --json` は1行1ページの JSONL です。`hasMore: true` は同じ snapshot に続きがあることを示し、別の CLI 実行で再開できることは意味しません。通常の1ページ取得で残りを読みたい場合は `--all-pages` で最初から取得し直します。最後のページだけが `complete: true` です。途中で出力が失敗・中断した場合は完全な結果ではないため、終了コードと最後の `complete` を確認してください。

一覧と区間取得はそれぞれ別の snapshot を開きます。間に追記や branch の変更があれば一覧時と結果が異なる、または ID を取得できないことがあります。`--all-pages` は live 追従や別プロセスからの再開ではありません。隣接単位を別々に取得すると、call/result 保全のため実取得範囲が重なる場合があります。snapshot は初期読込時に transcript 全体をメモリに読みます。ページサイズはそのメモリ使用量を制限しません。

text・JSON とも本文、thinking、tool 引数・結果、画像や metadata を含む生の記録を出力し、自動 redaction は行いません。秘密値や非公開情報が含まれ得るため、pipe / 保存先も含めて適切に保護し、共有前にサニタイズしてください。境界の詳細、曖昧な toolCall ID のエラー、context_edit と診断の扱いは [session logging](../session-logging.md#pi-conductor-の作業単位と記録区間を-core-api-で読む)を参照してください。

`workers generations` は保存済みの世代を古い順に JSON で表示します。番号は 1 から始まり、最後が現在の session です。`workers messages --generation <番号>` で表示された世代を指定でき、省略時は現在の session を読みます。旧形式の store に記録がない過去世代は推測できません。選択した世代の provider データが欠落している場合や reader が非対応の場合は理由を表示します。世代と参照先の詳細は [session logging](../session-logging.md) を参照してください。

`workers judge` は保存済み Pi worker transcript と、`--review-log` で指定した permission-system review log を読みます。worker の起動やモデル呼出しはしません。省略時は保存済み profile と worker 情報にある worker 群の current 世代を対象とし、`--worker <name>` で絞れます。`--generation <番号>` は `--worker` と併用します。log は通常 `<agentDir>/extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl` にありますが、resume 時に agentDir が変わっていても worker HOME は引き継がれるため、保存済み HOME からログの実際の場所は確定できません。対象の記録があるファイルを指定してください。指定外のログは読みません。

集計は **permission request 単位の識別できた記録**であり、実際の judge 呼出し総数ではありません。同じ request で defer と allow が観測されれば両方に数えます。defer 分類と不正応答の内訳は request ごとに集計し、決着経路は judge outcome と分けます。judge 決定行の event と verdict が矛盾する場合は、矛盾の内容を一覧と診断に表示し、その行を allow / deny として数えず、決着も `contradictory` とします。他に確実な defer 等がない request は実績件数に含めません。矛盾行以外の defer 等は保持し、その request は実績件数に含めます。対象に結びついた矛盾は終了コード 1 になります。`user/select` は確認経路であり、conductor 本人の判断とは限りません。モデル自身の defer で保存された理由は、JSON・text の各 `history` 行の `rationale` に表示します。複数回の defer は単一の理由へまとめません。旧ログ・システム defer・未記録の理由は `null` です。既存 review の有効／無効・マスク・幅 cap・書込失敗を継承するため、理由全文や記録の存在は保証しません。所要時間・出力トークン等の欠落は text の `not-recorded` / JSON の `null` とし、0 と区別します。reasoning は output の内数で、加算しません。

対象は active branch に残った tool call と `nestedCalls` の子です。record の上限や未完了の親、ログの無効化・書込失敗、異なるログへの保存、切詰めや旧形式の ID によって記録が欠け得ます。ID は複数 session で再利用されないという保証もなく、完全な実績や監査証跡ではありません。曖昧な一致は時刻や行順で補わず、診断します。読めない log は集計 `null`、読めない worker や不完全な transcript は個別状態を示します。一部のみ読めた場合も集計はその部分の識別済み記録に限られます。

共有ログの診断は、不正行、requestId 不正・欠落の judge 行、完全な requestId があるものの waiting がない judge 行、waiting の toolCallId が欠落・切詰められた judge 行を区別します。これらの行は対象 session に属すると推測せず、集計にも加えません。toolCallId が記録されていて選択した transcript に一致しない場合は、証拠不足の件数には加えません。別 session の記録か、選択 transcript の欠落かは断定できません。共有ログ全体の診断だけでは対象 session への影響を特定できないため、それ自体では終了コードを変えません。読取不能・不完全な対象 worker や log、選択対象に関わる曖昧な一致・request 内の曖昧さがあれば終了コード 1 を返します。稼働中のファイル間の同時点性は保証しません。

入力要約・ID・モデル理由は機密情報を含み得ます。text と `--json` は自動 redaction せず、共有前に利用者が確認・サニタイズしてください。詳細は [モデル判定](../model-judge.md#動作確認と-defer-の調査)を参照してください。

`workers messages` は保存済み ACP session を `--worker <name>` で指定します。現在オフラインで読めるのは Pi ACP（`pi`）、Codex ACP（`codex`）、Cursor Agent CLI（`cursor`）です。Pi は保存 session ID に対応する JSONL transcript を runtime に応じた session map から解決し、active branch の user / assistant 本文を出します。

Pi worker の runtime は SessionResumeStore の fingerprint から判定します。BYO と runtime marker のない旧 session は従来どおり閲覧 CLI の home にある `~/.pi/pi-acp/session-map.json` を読みます。builtin session の reader は SessionResumeStore に記録された worker HOME の map を使い、履歴は Issue / workspace の session scope を保って読み取ります。旧 Store には worker HOME がないため、従来の user root 配下を使います。旧 shared map からの移行は、resume 対象の session ID / cwd と transcript header が一致する entry だけを新 map に copy し、旧 map と transcript は残します。新 map にすでに対象 entry がある場合は新 map を使い、対象 session がない・identity が一致しない場合は別 map と merge せず `unavailable` / resume failure にします。移行された entry は旧 transcript path を保持するため、既存 session は元 transcript のまま `session/load` と `workers messages` で参照できます。同一 worker HOME の adapter が並行起動した場合は lock 競合として後続を拒否します。BYO と builtin は同じ同梱 `@otolab/pi-acp@0.0.35-otolab.4` を使います。詳細は [Pi worker runtime](../config.md#pi-worker-runtime) と [ADR 0089](../adr/0089-builtin-pi-worker-storage-root-per-session.md) を参照してください。

POSIX では builtin worker の session directory は `0700`、map / transcript file は `0600` で保存し、wrapper が既存データも起動前に同じ mode へ直します。Windows では wrapper が専用 parent と repository storage tree の DACL を現在の account SID のみに設定し、owner と ACL を読み戻して確認します。設定または確認に失敗すると builtin adapter を起動しません。upstream が指定された map / transcript 保存先内に通常の方法で作るデータには、この ACL が継承されます。対象は worker の map / transcript で、共有 Pi settings / auth root には適用しません。同じ OS account の別 process、管理者 / SYSTEM / backup privilege、ACL を無視する storage、指定先外への書込みや upstream の権限拡大までは保護しません（詳細は [Pi worker runtime](../config.md#pi-worker-runtime)）。

同梱 fork の ACP `session/list` は worker 用 `PI_CODING_AGENT_SESSION_DIR` を見ず、共有 Pi settings の `sessionDir` を探索します。これは BYO / builtin の両方に当てはまります。map がある通常の session は `session/load` で復元できます。map が失われた場合の upstream discovery は builtin transcript を見つけられないことがあります。その場合の builtin resume は失敗として通知し、新しい session に旧 session の resume prompt を送ることはありません。ResumeStore の session ID は保持されます。`workers messages` も map がなければ `unavailable` を返します。

Codex ACP の `sessionId` は Codex thread ID です。Codex CLI は `$CODEX_HOME`（未設定なら `~/.codex`）の `sessions/YYYY/MM/DD/rollout-<timestamp>-<thread-id>[_<rollout-id>].jsonl` に rollout を保存し、archive 済みの rollout は `archived_sessions/` に置きます。相対 `CODEX_HOME` は Codex ACP process と同じく、SessionResumeStore に保存された worker の `acpCwd` を基準に解決します。reader はファイル名から候補を探し、先頭の `session_meta.payload.id` と `cwd` を SessionResumeStore の session ID / cwd に照合します。同一 basename の `.jsonl` と `.jsonl.zst` がある場合は `.jsonl` を優先します。本文には `response_item` の user / assistant message にある `input_text` / `output_text` だけを出し、tool、reasoning、event などは含めません。revert 等で同じ thread ID の rollout が複数見つかった場合は、履歴を誤選択しないよう `unavailable` にします。`.jsonl.zst` の圧縮 rollout は Node.js 22.15.0 で experimental として追加された `node:zlib.createZstdDecompress()` が使える場合に読めます。ACP process の起動、`session/load`、Codex の state DB 参照は行いません。

Cursor Agent CLI の transcript reader は `<cursor-config>/acp-sessions/<sessionId>/meta.json` と `store.db` を探索します。探索 root は `CURSOR_CONFIG_DIR` があればそれを優先し（相対 path は保存済み worker `acpCwd` 基準）、Linux / BSD では `XDG_CONFIG_HOME/cursor`（`XDG_CONFIG_HOME` 設定時）、macOS / Linux / Windows では閲覧 CLI の home 配下 `.cursor` です。Cursor の [configuration docs](https://cursor.com/docs/cli/reference/configuration) は CLI 設定ファイルの既定 root を macOS / Linux で `~/.cursor`、Windows で `%USERPROFILE%\.cursor` とし、`XDG_CONFIG_HOME` は Linux / BSD 向けに案内しています。この公式 root 情報は CLI 設定ファイルのもので、ACP transcript の保存場所や形式を保証するものではありません。reader はこれらの root を探索先として用い、実際の ACP store が別 root にある場合は閲覧 CLI に `CURSOR_CONFIG_DIR` を設定してください。`meta.json` の schema version / cwd と SQLite store 内の session ID を照合し、protobuf の会話データから user / assistant 本文だけを返します。tool call と thinking は含めません。store は read-only で開き、ACP process の起動や `session/load` は行いません。core reader と CLI の統合テストでは、operator から提供された scrubbed Cursor ACP store fixture も読み取ります。この fixture で確認できるのは含まれる保存形式のケースに限られます。内部 SQLite / protobuf 形式は公式に保証されず、Cursor の更新で変わる可能性があります。SQLite 読み取りに必要な `node:sqlite` は Node.js 22.13.0 以降なら標準で利用でき、22.5.0〜22.12.x では `--experimental-sqlite` を付けて起動する必要があります。Node.js 22.0.0〜22.4.x では利用できません（詳細は [Node.js v22 の SQLite API](https://nodejs.org/download/release/v22.23.0/docs/api/sqlite.html)を参照）。

未対応 preset（`claude`、`custom` など）または preset が保存されていない旧 SessionResumeStore は `unsupported` と理由を表示し、終了コード 2 を返します。Pi / Codex の保存 map・rollout、Cursor の `meta.json` / `store.db` の欠落、session ID / cwd の不一致、破損、候補の曖昧さは `unavailable` と理由を返し、終了コード 1 で終了します。JSON では `status` と `reason` を確認できます。`session show` が示す `supported` は preset に対応する reader があることを表し、保存ファイルが現在読めることまでは確認しません。

reader は閲覧 CLI の現在の環境から `CODEX_HOME` / `CURSOR_CONFIG_DIR` を読み、Linux / BSD では `XDG_CONFIG_HOME` も参照します。相対値は保存済み worker `acpCwd` を基準に解決します。未設定時の `~/.codex` / `.cursor` は閲覧 CLI の home（Windows の `.cursor` は `%USERPROFILE%\.cursor` 相当）を使います。worker 起動時だけ別の `HOME` や config directory を指定していた場合、ResumeStore には spawn env の digest しか残らず、元の値や保存先は復元できません。閲覧 CLI に同じ環境を設定しないと、rollout や Cursor store が存在していても `unavailable` になることがあります。

`timeline` は SessionResumeStore、conductor provider history、および任意の SessionSummary JSON / 保存済み harness stderr log を読みます。SessionSummary は `ensemble issue --summary-format json` の終了出力をファイルへ保存したものを `--summary <path>` で指定します。`--harness-log <path>` には、`[harness] conductor.send n=... status=...` と `[harness] conductor.transport.reconnect status=...` を含む stderr log を指定できます。これらのファイルは harness が自動保存するものではありません。summary は `agentId` と `issueUrl` で保存 session を識別し、`repoRoot` は実行時 clone の情報として文字列形式だけを検証します。同じ session を別 clone から resume した場合、summary と Store の `repoRoot` が異なっても読み込み、その差を JSON / text の source 診断に表示します。別 session / Issue の summary と不正な schema は引き続き拒否します。データ源の未指定・読取不能・不正な JSON / schema・session 不一致は JSON / text に source 状態と理由を表示し、対象行がない log は認識件数 0 として示します。

Pi の provider history には `sendCount` がありますが、番号は harness process ごとに 0 から始まるため、resume をまたぐと再利用されます。誤った対応付けを避けるため、対象 session と一致する SessionSummary が読めた場合だけ、summary が表すその run の `startedAt` より後、`startedAt + durationMs` より前に完了した Pi history を send 番号で照合します。clone が異なる summary も、その summary 自身の時間窓で履歴を絞ります。開始・終了時刻と同じミリ秒の履歴は隣接 run と区別できないため照合せず、別枠に表示します。時間窓は生成元 SessionLogger の契約（開始が `Date.now()`、`durationMs` が終了時の `Date.now() - startedAt`）と照合します。相関に使うのは、`startedAt` と導出した終了時刻が `Date.now()` で表せる整数 Unix epoch ms で、`durationMs` が非負の安全な整数としてミリ秒精度を保てる場合だけです。契約や精度に合わない値は理由付きで `unavailable` とし、send 番号では照合しません。Cursor history には同じ番号がないので、時間と provider ID を別々に表示します。provider history は最大100件で、さらに古い履歴は表示されません。

この時間相関は、同じ session の process が重ならず、実行中にシステム時計が大きく変わらない前提です。SessionSummary と provider history には run / process ID や単調時計の時刻がないため、CLI は process の重複や時計の変更を検出できません。負の duration や表現できない時刻は相関を止めますが、前向きの時計変更で生じた範囲内の時間窓は判別できないことがあります。重複実行や時計変更の可能性がある調査では、時間相関を同一 run の証明として扱わないでください。

`--harness-log` には対象 run 1 回分の stderr を指定してください。log に run ID や時刻はないため、指定したログが summary と同じ process のものか CLI は検証できません。reconnect 行は直前に記録された send 行とのファイル内の順序を示すだけで、共通 event ID による対応付けや因果関係を表すものではありません。

Timeline の provider history は成功した user inbound / final response の組を返します。sendCount に対応する組が見つからなくても、raw provider transcript に未対応 entry がないことや、その原因が error / reconnect であることまでは断定できません。通常の保存先には全 SessionLogEvent の履歴がないため、captured log を指定していない場合、reconnect の実行状況は `not-provided` / `not-persisted` として示されます。

`timeline` は provider history と SessionSummary の `lastError` を出力する場合があります。`messages` / `workers messages` と同じく秘密値の redaction はしないため、ローカルの信頼できる端末で使い、結果を共有する前にサニタイズしてください。

`messages` はローカルの信頼できる端末でのデバッグに使ってください。stdout の pipe / redirect 先も生データを受け取ります。結果を Issue / PR、ログ、集計・蓄積先へ転記・保存する前に、利用側でサニタイズしてください。機密値を会話へ入力しない既存の運用方針も引き続き有効ですが、過去の入力を出力時に保護する保証ではありません。

`list` / `show` は保存済みデータの構造化ビューです。failure history がある worker では `list` も current ID と最新 failure record の ID / error を表示します。`show` は追跡のために current / historical ACP session ID と failure error message を表示するため、秘密値の redaction はしません。text 表示では端末制御文字を可視化します。list の text 理由は160文字までに短縮しますが、JSON と `show` には failure record の理由全文が含まれます。`show` の text / JSON と SessionResumeStore を raw copy する `export` にも process 診断が含まれ、debug opt-in 時に保存した stderr 本文が含まれ得ます。mask は完全ではないため、出力や bundle を共有する前に確認・サニタイズしてください。質問・statusLine・profile 本文は表示しません。旧形式に残る ACP 環境変数の平文値も SessionResumeStore の読取 API が除外します。この保護は `messages` と `workers messages` の会話本文には適用されません。

会話画面は Ink TUI で、入力欄が画面下端に固定され、会話・活動ログはその上へ追記されます。入力欄では `ensemble issue` と同じキー操作を使い、`Enter` で送信、`Shift+Enter` で改行します。複数行貼り付けは一つの下書きとして入り、明示的に Enter を押すまで送信されません。ログが増えても編集中の本文とカーソル位置は維持され、agent の応答中も入力できます。端末サイズを変更すると画面とスクロールバックを消去し、会話の活動ログを再描画します。起動前の端末履歴は復元されません。終了時にサイズ変更が続く場合は最大1秒待ち、収束しなければ最後に取得したサイズで画面とスクロールバックを消去し、保持した会話・活動ログを順に再描画して端末を復元します。その後もサイズが変わると最終画面が折り返されることがあります。`user>` / `operator>` は対話、`[harness]` は watch・dispatch・hold の状態と障害、`[observation]` は起動・終了・再接続などの運用通知です。`user>` は控えめに、`operator>` はシアンで表示し、operator の本文は次の行から表示します。監視報告 hold は理由と保留件数を `[harness]` の同じ形式で、状態が変わったときに更新します。`NO_COLOR` が設定されている場合は色を使いません。チャネルの詳細は [セッションロギング](../session-logging.md)、共通の編集キーは [TTY 入力ショートカット](../cli-text-input-keybindings.md) を参照してください。

canonical slug 配下の SessionResumeStore から得られる情報はスナップショットとして読み取り専用です。複数 session の watch は稼働中 harness の `session.observe` を使い、接続不能または未対応時には保存済み Open Questions YAML / session-state YAML / SessionResumeStore を poll して観測元を示します。`list_live_open_questions`、`answer_live_open_question`、`send_operator_message`、`get_last_conductor_message` は稼働中 session の直接 UDS control であり、停止・接続不能時にエラーとなり snapshot へ fallback しません。`get_last_conductor_message` は最後の応答だけを返します。`list_conductor_messages` は provider session history を直接読み、稼働中・停止後とも user inbound と final response の直近100件を上限に返します。Pi は active branch の entry ID と send 完了時刻を使い、Cursor は SDK run order / run ID / 作成時刻を使います。provider store を読めない場合は error になります。発言を継続受信する場合は `register_conductor_message_listen` / `unregister_conductor_message_listen` を使います。listen は稼働中 UDS の新着通知で、停止後 replay はしません。送った指示の後は `get_last_conductor_message` で最後の conductor 成功応答を確認でき、まだ成功応答がなければ `message: null` です。`send_operator_message` は `next`（既定）・`idle`・`interrupt` を指定できます。成功応答はキュー受理を示し、処理完了の確認ではありません。詳細は [稼働中 harness control API reference](../live-open-question-control-api.md)、セキュリティとログの扱いは [session logging](../session-logging.md#4-sessionresumestore-と-open-question-yaml) を参照してください。

初回の作業指示は、Issue 参照の後ろに CLI 引数として渡せます。複数の引数はスペース 1 つで結合され、前後の空白は除かれます。

```bash
ensemble issue https://github.com/OWNER/REPOSITORY/issues/123 受け入れ条件を確認して実装してください
ensemble issue https://github.com/OWNER/REPOSITORY/issues/123 "まずテストから始めてください"
```

これは TTY / 非 TTY の両方で、セッション開始後に 1 回だけ `operator.message` として受理されます。受付は配送確認ではなく、非 TUI の有限上限では bootstrap と別 queue のまま未配送になり得ます。CLI メッセージと `ENSEMBLE_OPERATOR_MESSAGE` は併用できず、両方が空でない場合は起動エラーになります。`--continue` / `--resume` では CLI メッセージは注入されず、stderr に警告が出ます。詳細は [オペレータ入力](https://github.com/otolab/agents-ensemble/blob/main/docs/operator-input.md) と [設定値リファレンス](https://github.com/otolab/agents-ensemble/blob/main/docs/settings.md) を参照してください。

有限上限に達した非 TUI の `issue` / `run` は停止・収束と接続 close・teardown の確認済みなら exit 0、未確認なら 2 を返します。`[closing]` に本文なしの所在・件数を示します。60秒は停止応答等の共通期限で、接続 close と force teardown は別です。0 は全入力の配送や Issue 解決を意味しません。

TTY で worktree とセッション状態を残してプロセスを閉じるには `/close` を入力します。正常に閉じると exit code 0 で終了し、再開するときは同じ Issue に `--continue` を付けます。同じ Issue に複数の保存 session がある場合、`--continue` は `close` / `abort` を優先し、`exit` は候補から除外します。選択規則の詳細は [SessionResumeStore の記録](../session-logging.md#4-sessionresumestore-と-open-question-yaml) を参照してください。`/exit` は isolated worktree の cleanup を試みて終了します（cleanup に失敗しても warning のみで exit code は 0、[#448](https://github.com/otolab/agents-ensemble/issues/448)）。Ctrl+C / SIGINT は `interrupted` として中断し、worktree cleanup を行いません。詳しくは [オペレータ入力](https://github.com/otolab/agents-ensemble/blob/main/docs/operator-input.md) を参照してください。

Conductor send が未完了になった際、TTY では `/recovery list` と `/recovery show <recoveryId>` で、dispatch した operator-authored input を確認できます。対象は Pi API-key resolver failure に限りません。表示内容は再送されず、secret を含む可能性があります。worker / worktree の状態と副作用を確認し、必要な続きを新しい指示として送ってください。非 TTY では本文を確認できず、その旨が内容を含めず通知されます。保持期間と上限は [オペレータ入力](https://github.com/otolab/agents-ensemble/blob/main/docs/operator-input.md) に記載しています。

## 利用者向け doc

設定・TUI・認証の詳細は README に重複させず、次の正本を参照してください。

| 文書 | 内容 |
|------|------|
| [Pi conductor セットアップと認証](https://github.com/otolab/agents-ensemble/blob/main/docs/pi-conductor-setup.md) | Pi backend の resource root、provider 認証、`auth/models` CLI、障害復旧 |
| [設定値リファレンス](https://github.com/otolab/agents-ensemble/blob/main/docs/settings.md) | CLI / 環境変数 / config / profile / TUI と user-wide instructions |
| [ensemble 共通設定](https://github.com/otolab/agents-ensemble/blob/main/docs/config.md) | `.ensemble/config.yaml` の書き方・スキーマ・MCP 設定 |
| [オペレータ入力](https://github.com/otolab/agents-ensemble/blob/main/docs/operator-input.md) | TUI レイアウトと入力の利用者向け挙動 |
| [TUI ショートカット](https://github.com/otolab/agents-ensemble/blob/main/docs/cli-text-input-keybindings.md) | 入力ショートカットの対応状況と実装方針 |
| [ユーザ定義 team profile](https://github.com/otolab/agents-ensemble/blob/main/docs/user-teams.md) | `~/.ensemble/teams/` の profile 配置と解決順 |
| [conductor 認証再接続](https://github.com/otolab/agents-ensemble/blob/main/docs/conductor-auth-reconnect.md) | reconnect、失敗後の入力確認、再開の設計 |
| [Session usage と終了サマリ](https://github.com/otolab/agents-ensemble/blob/main/docs/session-metrics.md) | 終了時のモデル構成・開始時刻・経過時間と、TTY / JSON の token・cache・cost・compaction 表示および取得範囲 |

GitHub 上の全ドキュメントは [docs/README.md](https://github.com/otolab/agents-ensemble/blob/main/docs/README.md) から参照できます。

`ensemble session scheduling-stats [--config <path>] [--profile <name>] [--since <date>] [--until <date>] [--json]` は選択 config の operator-agent scheduling 記録を読み取り専用で集計します。`--config` を省略すると従来の default namespace を対象にします。集計方法と記録の制約は [session metrics](../session-metrics.md#9-operator-agent-の-scheduling) を参照してください。
