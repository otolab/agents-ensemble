# セッションロギング

> **正本:** `ensemble issue` の出力チャネル、SessionLogger、終了 JSON の役割分担。イベント型・発火条件の正本は [harness-events.md](harness-events.md)、メトリクスの正本は [session-metrics.md](session-metrics.md) です。

`ensemble issue` における **観測（ログ）** と **永続化**、**対話表示** の役割分担。実装の正本は `SessionLogger`（`packages/core/src/conductor/session/session-logger.ts`）。

関連 Issue: [#44](https://github.com/otolab/agents-ensemble/issues/44)

イベント型の一覧・SessionEvent との対応・init prompt 方針は [harness-events.md](harness-events.md) を正本とする。利用可能な統計・トークン・コスト・worker 状態のフィールド一覧は [session-metrics.md](session-metrics.md) を正本とする。

---

## 1. なぜ分けるか

conductor セッションには性質の異なる出力が混在する。

| 種類 | 読者 | 例 |
|------|------|-----|
| **対話** | オペレータ（人間） | `operator>` / `conductor>` のやりとり |
| **harness テレメトリ** | 開発者・運用者 | worktree 解決、worker ラウンド完了、send 回数 |
| **exit report** | e2e / CI / スクリプト | 終了時 JSON（`stopReason`, `workerResponses` 等） |
| **resume 状態** | 次回 `ensemble issue --resume` | SessionResumeStore JSON と open question YAML |
| **operator 状態** | `list_operator_sessions` | Issue / run で絞り込んだ SessionResumeStore、session-state YAML、Open Questions YAML |
| **保存 session の CLI 閲覧** | `ensemble session list/show` | SessionResumeStore の要約、list の worker current ID / 最新失敗要約、show の全 ID・失敗履歴、関連 YAML の件数・時刻 |
| **conductor 履歴の CLI 閲覧** | `ensemble session messages` | provider session history |
| **worker 履歴の閲覧** | `ensemble session workers messages` / operator-agent `list_worker_messages` | Pi / Codex / Cursor ACP transcript |
| **障害調査 timeline** | `ensemble session timeline` | ResumeStore / provider history と、任意の終了サマリ・captured harness log の send 番号照合 |

これらを 1 本の stderr に混ぜると、TTY 利用時に **会話相手が worker に見える**・**conductor の応答が終了まで見えない** といった UX 問題が起きる（#44）。

**原則**: 観測は `SessionLogger` に集約し、**sink** で出力先・フォーマットを分離する。resume に必要な harness 状態は SessionResumeStore（JSON）と open question YAML に永続化し、operator 向けの statusLine は session-state YAML に保存する（会話本文は SDK / ACP 側）。

shutdown により in-flight send を結果不明として停止した後、provider の結果が届けば `late: true` の `conductor.send` を観測用に通知する。これは best effort で、lease の再決済、入力や GitHub 更新の acknowledgement、確定済み usage / model snapshot や終了 summary の更新、再送は行わない。worker 件数は shutdown 時点の値であり、それ以後の活動を含まない。process 終了後の通知は保証しない。

`conductor.send` は status によって表示チャネルが分かれる。`status=finished` の `result` は
conductor が実際に返した応答なので対話チャネル（`conductor>` / TUI 活動ログの
`conductor`）に表示する。一方、`status=error` は SDK / transport が応答を返せなかった
障害であり、conductor の発話ではない。これは対話チャネルへ合成せず、harness チャネル
（非 TTY の `[harness]` stderr、TTY の TUI 活動ログ `harness`）に障害種別・復旧ヒント・
`n` / worker 件数 / `error` の診断を表示する。

人間向けの `[harness]` テレメトリは、既定では conductor 境界の要約
（`conductor.deliver` / `worker.prompt`）と障害・permission・warning・認証・worktree 警告に
絞る。正常な worker state、prompt lifecycle、`conductor.send` 成功行などの細行は
`conductor.verbose: true`、`CONDUCTOR_VERBOSE=true`、または `ensemble issue --verbose`
で復活する。この切り替えは sink の表示だけに適用し、`SessionLogger.emit()`、TUI Workers
ペイン、終了 JSON には適用しない。

---

## 2. 出力チャネル（CLI）

```
┌─────────────────────────────────────────────────────────────┐
│  ConductorSession                                           │
│    emit(SessionLogEvent) ──► SessionLogger                  │
│                                  │                          │
│         ┌────────────────────────┼────────────────────┐   │
│         ▼                        ▼                    ▼   │
│   HarnessSink            DisplaySink          ObservationSink│
│   (stderr)          reducer → backend         (stderr)    │
│                     (Ink TUI or stdout)                   │
│   TTY 時は Harness/Observation を stderr に出さず、      │
│   TuiTelemetrySink → 活動ログ（pane / stream）へ         │
│                                  │                          │
│                                  └────► snapshot()          │
│                                        → 終了 JSON          │
└─────────────────────────────────────────────────────────────┘

  別経路（SessionLogger 外）:
    SessionResumeStore への flush → ~/.ensemble/sessions/github.com/<owner>/<repo>/{agentId}.json
    tool-call history flush → ~/.ensemble/sessions/github.com/<owner>/<repo>/{agentId}.tool-calls
    question flush → ~/.ensemble/sessions/github.com/<owner>/<repo>/{agentId}/open-questions.yaml
    operator status → ~/.ensemble/sessions/github.com/<owner>/<repo>/{agentId}/session-state.yaml
```

### stdout

| 内容 | 条件 |
|------|------|
| `operator> …` / `conductor> …` | 非 TTY + 有効な CLI 初回メッセージ（新規セッション） / env: string backend。非 TUI の対話ログに付く話者ラベル |
| **SessionSummary** JSON | 非 TTY 終了時（`--summary-format auto` 既定）。e2e / パイプ向け |

TTY の Ink TUI では Operator input 欄の入力プロンプトを pane / stream 内に `> ` と表示します。これは対話ログの `operator>` / `conductor>` という話者ラベルとは別の表示です。非 TTY では DisplaySink は noop backend（または有効な CLI 初回メッセージ（新規セッション） / env 時のみ string backend）です。`--continue` / `--resume` で無視された CLI メッセージは単発メッセージに数えず、message なしと同じ noop backend になります。stdout は **終了サマリ JSON**（`--summary-format auto` 既定）。TTY では Ink TUI が対話を表示する（stdout への逐次 `write` は行わない）。

### stderr

| prefix | 内容 | 条件 |
|--------|------|------|
| `[harness]` | `SessionLogger` → HarnessSink（既定は境界要約・障害系。`conductor.send` の error は障害種別・復旧ヒント付き） | **非 TTY のみ**（TTY + Ink 時は活動ログへ） |
| `[open question]` | `open.question.enqueued` → ObservationSink | **非 TTY のみ** |
| `[operator answer]` | `escalation.recorded` → ObservationSink | **非 TTY のみ** |
| `[worktree]` | `session.worktree.notice` → ObservationSink | **非 TTY のみ** |
| `[continue]` | `session.continue` → ObservationSink | **非 TTY のみ** |
| `[closing]` | 上限停止の結果と gate / teardown 前の所在・件数（本文なし） | 非 TUI の有限上限到達時 |
| （終了サマリ） | `formatIssueSessionSummaryText`（`writeIssueSessionSummary`） | **TTY のみ**（`--summary-format auto` または `text`）。Ink unmount 後 |

非 TTY の open question の回答観測は回答全文を残し、`yes_no` には `assent=yes|no|unclear`、`choice` には回答から一意に解決できた場合だけ `selectedChoice` を付けます。自由記述や曖昧な label では `selectedChoice` を付けません。`approved` は permission に関連付いた yes/no のみ出力します。choice 質問の登録観測には ID と label を表示します。

稼働中 UDS control server は JSON-RPC request / response body をアクセスログへ書きません。ただし回答・operator message は既存の operator 入力経路を通るため、CLI は質問本文・回答本文・メッセージ本文を stderr または TUI 活動ログに表示します。配信モード（`idle` / `next` / `interrupt`）は `operator.input` と TTY の未 dispatch キューに表示します。TTY 活動ログには dispatch 時に本文のみを operator 行として表示し、`escalation.recorded` は observation として表示しません。conductor が `answer_open_question` で回答を代行記録した場合も同様です。イベント自体は SessionLogger から通知されます。質問・context・回答は SessionResumeStore と YAML にも保存され、UDS list response では保存値のまま返します。任意文面の secret や repository 外情報を確実に検出する redaction はありません。機密値を質問・context・回答・メッセージに含めない運用としてください。

operator-agent の watch polling 警告には例外本文を含めず、Open Question の質問・context・回答本文をログへ出しません。watch report は新規 open、回答、または一覧からの消失を operator-agent への入力として渡し、観測できた質問・context・回答情報を含む場合があります。未 dispatch report の永続化先は owner-only (`0700` directory / `0600` file) です。既定 config の watch state は `~/.ensemble/operator-agents/<profile>/watch/github.com/<owner>/<repo>/watch-state.json`、別 config は canonical config path の hash を含む namespace に保存します。旧 user path-hash / slug-keyed watch source と project-local watch source は明示的な migration tool の source であり、runtime は読みません。通常のログとは別ですが、一般的な secret redaction は行いません。

`~/.ensemble/sessions/github.com/<owner>/<repo>/` と session ごとの data directory は owner-only (`0700`)、SessionResumeStore の JSON / YAML / socket file は owner read/write (`0600`) にします。Issue-session の保存・通常読み取りは canonical slug 側だけです。user path-hash (`~/.ensemble/sessions/<repoKey>/`) と project-local legacy (`<repoRoot>/.ensemble/sessions/`、`<repoRoot>/.ensemble/pi/sessions/`) は runtime fallback ではなく、必要な場合に利用者が明示的な migration tool で調べる source です。未移行データは通常の一覧・resume・history read には現れませんが、自動削除もされません。operator-agent state は別の保存 path を使います。UDS socket は短い owner-only runtime directory (`0700`) に置き、同じ OS user のプロセスからのみ利用できます。token 認証は行わないため、同じ OS user の別プロセスも接続可能です。path の記録だけでは listener の稼働を保証せず、停止後の接続はエラーになります。

一回限りの secret control socket も owner-only (`0700` directory / `0600` socket) に作られ、secret 値は SessionLogEvent / SessionSummary / SessionResumeStore へ含めません。`worker.secret.requested` は worker、label、env 名、command / argv、cwd、有効期限、socket path、request ID だけを stderr / TUI の harness event として出します。worker 由来の metadata は表示前に terminal control / bidi escape を適用します。この metadata と ID は session 中の captured log に残る可能性があります。秘密値を含む stdin は一般の UDS access log を通しません。IPC の application-owned Buffer は連結・close・timeout・error 時に best-effort で上書きしますが、JSON string、Node / OS 内部コピーや process memory の完全消去は保証できません。peer PID / UID の検証はなく、同一 OS user process を敵対者から守りません。詳細は [CLI の secret exec](cli/README.md#worker-の-bash-command-に一度だけ-secret-を渡す) を参照してください。

Builtin Pi worker の session map と transcript は、実効 Pi user root の `worker/` 以下に保存します。POSIX では専用 parent と worker storage tree の directory を `0700`、既存 file を `0600` にし、wrapper の `umask 077` で新規 file も owner read/write に制限します。Windows では wrapper が標準の `icacls.exe` で専用 parent と起動した repository の storage tree を現在の account SID だけに許可する DACL にし、PowerShell の .NET ACL API で owner と ACE を読み戻して検証します。upstream が指定された map / transcript directory 内に通常の方法で作る file / directory は、その ACL を継承します。PowerShell / `icacls.exe` の起動、ACL 設定、検証のいずれかに失敗した場合は adapter を起動しません。対象は builtin worker の map / transcript 保存先であり、共有 Pi settings / auth root や BYO 保存先には適用しません。同じ OS account の別 process、管理者 / SYSTEM / backup privilege、ACL を無視する storage、または将来の upstream が対象 directory の外へ書く・権限を明示的に広げる動作は保護しません。権限を書き換えられない既存データがある場合も起動は失敗します。POSIX の builtin storage 内に symlink / reparse point または特殊 file がある場合は wrapper が起動を拒否します。

Pi conductor の compaction 前入力診断と結果、および retry 通知は SessionLogger に流し、`[harness]` の活動ログに表示します。成功時は Pi が公開する usage と圧縮後の推定 token 数も確認できます。失敗時は入力診断と既存の reason / errorMessage を表示します。compaction が3回連続で失敗すると、通常の失敗記録に加えてオペレータ向けの `[harness]` warning を一度表示します。成功または中断で連続失敗の状態を解除します。TTY 活動ログ自体はファイルに保存されません。取得項目と失敗時の制約は [session metrics §3.4](session-metrics.md#34-context-compaction-回数)を参照してください。

既定の work-state 3段 compaction は、段別の `conductor.compaction stage` と保存された state の `conductor.compaction state` イベントを出します。段別イベントは本文を含まず、SDK に設定した要求値、実際の fork context の共通 tokenizer による入力推定、adapter が送信前に組み立てた既知 field と provider が実際に報告した usage を区別します。活動ログの既存 field 名 `piAiEstimatedInput` は共通 tokenizer による入力推定を表します。送信前の request 制約違反は `request-constraint` として記録します。生成段が失敗しても、確定可能な branch・cut であれば不完全な checkpoint を保存します。先行して成功した段は残しますが、provider error や tool call の部分本文は採用しません。Topics は自由文として扱い、参照 ID や構造は厳密検証しません。完了時は活動ログに `completed with incomplete checkpoint` と失敗段を表示し、compaction の成功回数には含めます。checkpoint は現在の依頼や指示が欠ける可能性を示し、作業再開前に原文を確認するよう案内します。state イベントの `workReferences` と `workReferencesCount` は、それぞれ参照の `disabled` / `empty` / `unavailable` / `included` と件数を示します。参照は開始時の status であり、後の状態を表すものではありません。取得できない field は省略し、cap field の省略は強制上限ではありません。Anthropic の thinking 枠を使い切った場合の回答余地は request の差分として示しますが、実際の思考量や可視出力量の保証ではありません。各試行の `attempt`、`targetTokens`、`outputTokens`、`outputTokensSource` と `outcome` で再生成を確認できます。段が終了すると、採用候補があれば `candidateAttempt`、`candidateState`（`complete` または `truncated`）、`candidateOutputTokens`、`candidateOutputTokensSource` も表示します。候補の計測が欠ける場合は値を省略します。候補が完全でも `oversize` や `context-exhausted` で止まった checkpoint 全体は不完全です。最新の採用可能な候補を残し、文章段の `length` では旧完全 draft より最新の切れた文章を選びます。`provider` は取得できた生の output usage、`estimate` は可視テキストの近似です。provider output には reasoning が含まれる場合があり、取得できた内訳は `providerReasoning` に示します。Anthropic の開始時の初期 output は最終値として使いません。判定値は本文 token 数の厳密な保証ではありません。`streamInvoked` は SDK の stream 関数を呼んだかを表し、実際の通信や生成の完了を保証しません。巨大入力は送信コピーで truncate し、tool result の一件ごとの本文上限も適用します。省略自体は生成段の失敗ではなく、本文マーカーと保存 checkpoint の短い案内で示します。詳細と回復の限界は [compaction 設定](config.md)を参照してください。固定部分や扱えない構造のため予算に収まらない場合は `input-budget`・`streamInvoked=false` として区別し、候補も先行成功もなければ checkpoint を保存せず失敗を通知します。ユーザー中断ではありません。再生成 draft だけで context window を使い切った場合は `context-exhausted`・`streamInvoked=false` として区別します。合算の `providerStages` と usage は採用候補だけでなく実行した全試行が対象で、stream 呼び出し前の停止は含みません。未観測の usage を実測ゼロと扱わず、欠けた field は表示しません。state token 数は保存された summary の推定値で、target は保証ではなく目標です。段別 usage は診断であり、既存の compaction 合算 usage に再加算しません。各段は同じ cut 前の prefix を使いますが、後段の cache hit は保証されず、段ごとに観測します。

compaction の失敗と retry の開始・最終失敗は、TTY / 非 TTY を問わず `~/.ensemble/sessions/github.com/<owner>/<repo>/<conductorAgentId>/conductor-failures.jsonl` に追記します（`ENSEMBLE_USER_ROOT` が設定されていればその配下）。各行は時刻、固定のイベント種別、既知の reason / source、検証済みの試行回数だけを持ちます。未知の reason は `unknown`、不正な回数は `null` にし、エラー本文は保存しません。このためファイルだけでは provider の具体的なエラー原因を復元できません。詳細が必要な場合は活動ログを確認し、共有前に機密情報を取り除いてください。

同じ session の resume は同じファイルに追記し、自動削除はしません。不要になったらこのファイルを削除できます。失敗通知がなければファイルは作成されません。POSIX では session directory を `0700`、ファイルを `0600` にします。Windows では Node の mode によって owner-only ACL を保証できないため、保存先の ACL を利用者が制限してください。書き込みに失敗すると一度だけ `[harness]` に警告し、その process では以後の保存を停止します。`ensemble session export` は存在するログを `harness/conductor-failures.jsonl` として bundle に含めます。

自動保存は、設定された user root（既定の `~/.ensemble`、または `ENSEMBLE_USER_ROOT`）とその親階層、および保存中にその配下を変更できる主体を信頼できることを前提とします。user root 自体やその親の symlink は既存の配置として許容します。root より下の保存経路では、既存の symlink や通常の directory でない要素を検出すると保存を停止して警告します。ただし検査と作成・追記は別操作であり、同時に path を差し替えられた場合の防止は保証しません。信頼できない主体が経路を変更できると、リンク先の既存ログへの追記や directory・file の権限変更が起こり得ます。共有領域を避け、user root と親階層の所有者・権限を確認し、Windows では適切な ACL を設定してください。Windows の reparse point と競合時の挙動は実機で検証していません。

TTY + Ink 時は harness / observation イベントを **stderr に書かず**、`createTuiTelemetrySink` 経由で Ink の活動ログに `[harness]` / `[observation]` ラベル付きで追記する。operator / conductor の**成功応答**は DisplaySink → Ink backend が `[operator]` / `[conductor]` として同じ活動ログへ追記する。`conductor.send` の error は conductor 活動ログへ追記せず、harness 活動ログだけに障害として追記する。既定の `stream` レイアウトでは `<Static>` と端末 scrollback を使い、`tui.layout: pane` または `ENSEMBLE_TUI_LAYOUT=pane` で Orchestration ペイン内の windowing に戻せる。stream の活動ログは端末表示用で、SessionResumeStore や活動ログファイルには永続化しない。scrollback 閲覧中に新着ログで末尾へ戻る場合があり、通常の幅変更では既追記行は再折り返しされない（詳細は [operator-input.md](operator-input.md) と [ADR 0015](adr/0015-cli-tui-library.md)）。

`ensemble operator-agent` の会話 TTY も同じチャネルの読み方を使う。対話は `user>` / `operator>`、監視・dispatch の状態や障害は `[harness]`、起動・終了・再接続などの運用通知は `[observation]` として stdout に表示する。監視報告 hold の有効状態・理由・保留件数は入力欄上の `harness:` 状態行で更新し、活動ログには追記しない。失敗や警告は従来どおり `[harness]` に残す。会話画面は Ink TUI で、追記型の活動ログを画面上部に表示し、複数行対応の入力欄を下端に固定する。ログ更新中も下書きとカーソルを保ち、応答中も入力を受け付ける。これは SessionLogger の sink ではなく、operator-agent 専用の表示経路である。

活動ログでは直前の内容エントリとラベルが変わるときに separator を 1 つ挿入し、同じラベルが続くときは自動挿入しない。conductor ブロックの前後には従来どおり separator を置き、境界処理と重なった連続 separator は 1 つに畳む。エントリ本文の段落空行（`\n\n`）は separator と独立して保持する。pane の bounded history では separator も他のエントリと同じく window の件数に含め、stream では活動ログ全体を append-only で保持する。

### 終了 JSON（SessionSummary）

型名は互換のため `ConductorSessionResult` と同一（`SessionSummary` は deprecated alias）。

**会話ログではない。** exit report として次を載せる。

| 分類 | フィールド |
|------|-----------|
| メトリクス | `startedAt`（Unix epoch ms）, `durationMs`（`SessionLogger` 生成から終了 snapshot 生成まで）, `sendCount`, `stopReason`, `lastRunStatus` |
| 末尾のみ | `lastResult`, `lastError` |
| 蓄積（全履歴） | `workerDispatches` / CLI 出力では `workerResponses` に要約 |
| harness 参照用 | `agentId`, `issueUrl`, `repoRoot`（run ごとの実行 context） |
| 終了時スナップショット | `escalations`, `openQuestions` |
| LLM usage | `sessionUsage`（`get_session_usage` と同型。cache stats / compaction count は計測可能な場合のみ、cost は conductor の実課金データがある場合のみ `scope: conductor-only` でマージ） |
| モデル構成 | `sessionModels`（conductor の backend・設定 model ID / reasoning・最後の send が報告した model ID、各 worker の名前・kind・`modelTag`・ACP preset・起動設定に注入した model ID / reasoning / 明示した Cursor fast 値） |
| worker 応答要約 | `workerResponses[].responsePreview`（全文は `--include-full-response-text`） |

フィールドごとの型・ソース・ツールとの対応・未取得時の扱いは [session-metrics.md](session-metrics.md) を正本とする。
`sessionModels` は usage が取得できない場合も出力する。TTY の終了テキストは stderr に conductor の設定値・最終 send の報告値と、各 worker のモデル・推論・Cursor fast 設定を表示する。conductor の reasoning は CLI / API 明示値・env / config の優先順位で解決した指定値で、provider が実際に適用した値の読み戻しではありません。send の報告値は失敗時にも含まれることがあります。worker の `model` / `reasoning` / `cursorFast` は preset の設定経路に渡した値で、ACP option の `currentValue` も adapter が報告する session option です。これらは実際の runtime model や推論動作を証明するものではありません。
`durationMs` は終了 snapshot を作る時点で算出するため、その後に実行する resource teardown や worktree cleanup の時間は含みません。teardown の所要時間は `harness.teardown.durationMs` として別に記録します。

`repoRoot` はその run を実行した clone の path です。同じ session を別 clone から resume すると run ごとに値が異なり得ます。`session timeline` は `agentId` / `issueUrl` で session を照合し、summary の `repoRoot` は文字列形式だけを検証します。保存 Store と path が異なる場合も読み込み、その差は source 診断に表示します。Pi history の send 相関には各 summary の `startedAt` と `durationMs` が示す run の時間窓を使い、境界時刻は隣接 run と区別できないため対象外です。

resume 用の harness 状態は SessionResumeStore と open question YAML に保存します。open question の正本は canonical slug 配下の YAML で、同じ canonical SessionResumeStore JSON にも `openQuestions` / `sequence` を保存します。YAML がまだない場合は JSON 内の snapshot から復元して YAML を作成します。既存 YAML の読み取り・schema 検証に失敗した場合は resume を止め、JSON 内の古い可能性がある snapshot に切り替えません。operator 向け statusLine は別の session-state YAML に保存します。終了 JSON の `agentId` は参照用コピーです。

resume 時に観測した差異は、出自・観測時刻とともに SessionResumeStore の `resumeNotices` に保存します。同じ内容を別の resume で再観測したときも、それぞれの時刻を残します。最初の activation 保存に到達せず起動が失敗した場合は旧比較基準を変更しませんが、その前の新観測が保存されたとも conductor に届いたとも扱えません。保存の成否が不明な場合も、保存や配送の成功は保証しません。保存した通知は通常選択された次の conductor 入力に添付し、通知だけの turn は作りません。入力には今回の worktree 差異を先に、残りは今回の観測・直近の記録の順で最大50件、約16,000文字まで添付します。省略件数と完全な記録の保存 path を示し、長い個別 record は省略文字数を示して抜粋します。Store の記録自体はこの上限で削除しません。入力機会がなければ通知は待機し、送信結果が不明なら受領とはみなしません。後の resume でも再送されるため重複し得ます。

CLI の JSON 形状は `packages/cli/src/format-session-summary.ts` が定義（e2e 互換）。`--summary-format` / `--include-full-response-text` で終了出力を制御する。

---

## 3. SessionLogger

`ConductorSession` がセッション中に `emit()` し、sink に配信する。同時に `snapshot()` 用の状態を蓄積する。

```typescript
const logger = new SessionLogger({ issueUrl, repoRoot });
logger.subscribe(createHarnessSink());
logger.subscribe(createObservationSink());
logger.subscribe(createSessionDisplaySink({
  backend: selectSessionDisplayBackend({ interactive }),
}));

await runIssueSession({ sessionLogger: logger, ... });
```

`sessionLogger` を渡さない場合、core は内部で生成する（レガシー callback 用の `attachLegacySessionCallbacks` あり）。

### SessionLogEvent 一覧

[harness-events.md](harness-events.md) に全イベント・SessionEvent 対応・init prompt 方針を記載。概要:

| type | 発火タイミング | snapshot への影響 |
|------|----------------|-------------------|
| `harness.worktree` | worktree resolve 直後 | なし（sink のみ） |
| `harness.worker.prompt.*` | worker prompt 開始 / 完了 / 失敗（init / instruction 対称） | なし（sink のみ） |
| `harness.worker.state` / `harness.session.workers` | worker harness 状態遷移 / セッション開始時 seed（#147） | なし（sink のみ） |
| `operator.input` | オペレータ発話をキューに受理したとき | なし（sink のみ） |
| `operator.queue.changed` | waiter から operator message をキューへ戻したとき | なし（TUI 更新） |
| `operator.dispatched` | operator message を conductor へ dispatch するとき | なし（TUI 活動ログ） |
| `conductor.inbound` | harness が conductor へ渡す trigger 束の直前 | なし（sink のみ。既定は `conductor.deliver` 要約） |
| `conductor.send.started` | 各 `agent.send` 開始直前 | なし（sink のみ） |
| `conductor.send.progress` | conductor ターン中の SDK ツール開始 | なし（log 相当。活動ログ / stderr には出さない。Workers ペイン活動ヒントのみ #161） |
| `conductor.output_phase` | Pi conductor の thinking / writing 通知 | 状態行のみ |
| `conductor.compaction` | Pi conductor の compaction 開始・終了 | 状態行、失敗時は活動ログと失敗ログ |
| `conductor.retry` | Pi conductor の provider / summarization retry | 状態行、最終失敗は活動ログ、retry 開始と provider 最終失敗は失敗ログ |
| `conductor.send` | 各 `agent.send` 完了後 | `sendCount`, `lastRunStatus`, `lastResult`, `lastError` を更新。成功 result は conductor 対話、error は harness 障害表示 |
| `conductor.outbound` | `prompt_worker` による conductor → worker prompt を send 完了時に集約 | なし（sink のみ。既定は `worker.prompt` 要約） |
| `harness.worker.bootstrap` | eager はセッション開始時の init prompt 群、lazy は初回 instruction 時に attach する worker を要約 | なし（sink のみ。既定は `worker.prompt` 要約） |
| `conductor.dispatch_hold` | `set_dispatch_hold` の切替、または held trigger 件数の変化 | なし（TUI の保留表示と observation のみ） |
| `worker.round` | worker 1 ラウンド完了（init prompt 含む） | `workerDispatches` に追記 |
| `worker.failed` | worker failure または通常 round の失敗（`scope` で区別） | `workerFailures` に段階・ID・理由を追記 |
| `permission.cleanup` | worker failure / teardown で pending permission を deny・解消した直後 | なし（sink のみ） |
| `worker.process.stderr` | worker 子プロセス（`agent acp`）の stderr 1 行 | なし（sink のみ） |
| `session.stop` | セッション終了直前 | `stopReason` を確定 |

Conductor recovery inbox は `SessionLogger` と別の process-local store です。対話 TTY に限り、失敗した
dispatch に含まれる operator-authored input を保持します。snapshot 本文を持つ新しい `SessionLogEvent` は
発行せず、SessionSummary、SessionResumeStore、UDS response、conductor send にも追加しません。未完了 send の
`harness.warning` は status / failure class / attempt ID / snapshot ID と操作案内だけを示し、本文や raw error
を含めません。非 TTY では本文を保存せず、同一 process 内でも確認できない旨を本文なしで知らせます。

これは既存 event の扱いを変えるものではありません。`operator.input` / `operator.dispatched` は従来どおり
operator message の本文を扱い、`worker.round` の worker result は従来どおり SessionLogger / session summary に
蓄積されます。ここで防ぐのは recovery snapshot を新たな保存先へ複製することです。明示的な
`/recovery show` は TTY に内容を表示するため、terminal capture / recording からは保護されません。snapshot の
保持条件と確認手順は [operator-input.md](operator-input.md) を参照してください。

### 組み込み sink（CLI）

| 関数 | ファイル | 役割 |
|------|----------|------|
| `createHarnessSink()` | `packages/cli/src/session-sinks.ts` | stderr `[harness]`（非 TTY、`verbose` で細行） |
| `createObservationSink()` | 同上 | stderr 観測（非 TTY） |
| `createTuiTelemetrySink()` | `packages/cli/src/tui/` | TTY Ink 活動ログ（harness + observation） |
| `createSessionDisplaySink()` | `packages/cli/src/display/` | `SessionLogEvent` → reducer → `SessionDisplayBackend` |
| `selectSessionDisplayBackend()` | 同上 | interactive かつ非 TTY 時は string backend、TTY は Ink host、非 interactive は noop |
| `createDialogueSink()` | `session-sinks.ts` | 低レベル stdout 整形（string backend が `operator.input` / `conductor.send` で利用） |

Harness の human-readable な 1 行表現は、出力先ごとに重複させず core の
`renderSessionLogEvent()`（`packages/core/src/representation/`）を共有する。
CLI の `formatHarnessLogBody()` はこの representation の thin wrapper であり、
現在は `permission.pending` renderer が登録されている。未登録イベントは既存の
CLI formatter で診断情報を保つ。通常は境界要約・障害系だけを返し、`verbose: true` で
従来の細行を返す。`conductor.send` の error は CLI formatter で
障害種別・復旧ヒント・`n` / worker 件数 / `error` を付与し、harness チャネルへ出す。
permission の ACP variant と抽出優先順位は
[harness-events.md §2.1.1](harness-events.md#211-オペレータ向け-representation) を参照。

表示 state（`SessionDisplayState`）は worker 状態・conductor 直近出力・未回答 open question・dispatch 保留状態のイベント投影を保持する。TTY の Ink TUI（`packages/cli/src/tui/`）は `pane` / `stream` とも、operator binding 後は `getContext().openQuestions`（`OpenQuestionRegistry` の `listOpen()` スナップショット）を未回答一覧の正本として使い、binding 前だけ display state をフォールバックにする。これにより SessionResumeStore から再開した後も復元済み question を表示できる（#94、#257、#263）。

---

## 4. SessionResumeStore と open question YAML

SessionResumeStore は、harness がセッション再開に必要な情報を保存する JSON ファイル（`~/.ensemble/sessions/github.com/<owner>/<repo>/{conductorAgentId}.json`）です。会話 transcript の保存先ではなく、記録された socket path だけでは harness の稼働や接続可能性も分かりません。

同一 session の書き手は SQLite の lock で排他します。通常終了時は新しい書き込みを封鎖し、受理済みの書き込みを待ってから解放します。`/close` を含め、書き込みの封鎖と受理済み操作の完了を確認できた場合は解放します。後始末を確認できない場合はプロセス終了まで保持します。lock は SQLite の file locking が機能するローカル filesystem を前提とし、旧版や直接ファイルを編集するツールは参加しません。親 directory の symlink は実体に解決して同一視します。保存ファイル自体の symlink・hard link は使用しないでください。lock ファイルを稼働中に削除・移動しないでください。複数ファイル間のクラッシュ時の原子性や、別々にコピーした保存先の同期は保証しません。

`@agents-ensemble/core` の公開保存 API は `SessionOwnership` と、その `runWrite` が渡す lease を受け取ります。所有権を取得してから読み直し、変更と保存を同じ操作内で行ってください。所有権を共有した独立の stale snapshot を自動で統合する機能はありません。

```typescript
const owner = await SessionOwnership.acquire(storePath);
try {
  await owner.runWrite(async (lease) => {
    const store = await loadSessionResumeStore(storePath);
    if (!store) throw new Error('Session not found');
    await saveSessionResumeStore(storePath, store, owner, lease);
  });
} finally {
  await owner.closeWritesAndDrain();
  owner.release();
}
```

`saveOpenQuestionsStore` と `saveSessionStatusLine` は対象 ID の store path を `SessionOwnership.acquireProvider(storePath)` に渡して resource 所有権を取得し、その `runWrite` の lease を渡します。resume store と YAML を一つの操作で更新する場合は、session 所有権の `runJointWrite(resourceOwner, async (sessionLease, resourceLease) => ...)` を使います。両所有権を取得後、同じ操作内で読み直して保存し、両 gate を閉じて drain してから解放します。`acquire` は resume store 用、`acquireProvider` は YAML・history 用です。

resume 時に legacy 情報を除去する `requireSessionResumeStoreForResume` / `requireLocatedSessionResumeStoreForResume` にも所有権と lease が必要です。旧 `saveSessionSidecar` と `requireSessionSidecarForResume` も同じ契約です。

`ensemble session list/show` は core の SessionResumeStore / YAML 読取 API を使う読み取り専用 CLI です。`list` は省略時に全てのローカル canonical GitHub slug group を対象とし、`githubRepo` / `issueUrl` / `conductorAgentId` と `limit` / `cursor` で絞り込み・ページングできます。GitHub API による repository 探索はしません。session ID を受け取る `show` / `export` / `messages` / `work-units` / `transcript` / `workers messages` / `timeline` は `githubRepo` または `issueUrl` の scope を必須とし、ID だけで repository を推測しません。両方の filter が異なる slug を指す場合はエラーです。harness への接続や agent 起動は行いません。`list` は保存済み `workerFailures` がある worker に限って current ID と最新の failure record の要約を表示します。failure record の ACP ID と、記録があれば失敗時の restart 対象 ID は別項目です。restart は SessionResumeStore の current ID のみを根拠にし、失敗候補や過去世代へ fallback しません。text の理由は160文字までに短縮します。JSON と `show` では理由全文を確認できます。SessionLogger にだけ残る event / log や保存結果が不明な失敗は履歴として表示しません。`show` は worker ごとの restart 対象 current ID、保存済み generation と failure history 全件を表示します。失敗理由には provider の error message が含まれ、秘密値の redaction はしません。旧形式の SessionResumeStore に残る ACP 環境変数の平文値は読取 API が除外します。`show` の `workerReaders` は、保存 preset に対応する transcript reader の有無と未対応理由を worker ごとに示します。transcript の保存先が現在読めるかどうかは、この表示では確認しません。

`ensemble session messages` は operator-agent の `list_conductor_messages` と同じ `listConductorProviderHistory` を使い、provider が保存した user inbound / final response の本文をそのまま返すローカルデバッグ表示です。Pi conductor transcript は Issue の canonical repository slug または workspace の保存先を読みます。`Pi SessionManager` に渡す cwd は保存済み `conductorCwd` です。旧 path-hash / project-local transcript を移行していない場合、履歴は見つからず利用できません。テキストと JSON の両方で redaction は行いません。会話本文に秘密値や repository 内の非公開情報があれば、そのまま stdout に出ます。pipe / redirect 先も生データとして扱い、集計・蓄積・共有する前に利用側でサニタイズしてください。構造化された SessionResumeStore の秘密値保護は、この会話本文には適用されません。core API から後段へ渡す前に sanitizer を適用する契約は [provider history list API](live-open-question-control-api.md#operator-agent-の-provider-history-list)を参照してください。

### Pi conductor の作業単位と記録区間を core API で読む

利用者は `ensemble session work-units`、`compactions`、`transcript` からも同じ API を使えます。run session は `ensemble run list` で slug と最新 session ID を見つけ、`--issue-url workspace://<slug>` で選びます。既定の session list や `--github-repo` では workspace は選べません。workspace の export は対応していますが、usage 履歴は未対応です。手順、単発取得と同一 snapshot 内の全ページ取得、出力形式、秘密値の注意は [CLI の使い方](cli/README.md#run-の保存-session-を読む)を参照してください。CLI のページ分割は snapshot 初期読込のメモリ使用量を制限しません。

`work-units` の `messageCount` は、各作業単位の論理範囲にある `message` と `custom_message` を数え、`custom` や `compaction` は含みません。`compactions` は作業単位の有無にかかわらず active branch の compaction ID、branch 先頭 ID、直前 entry ID を一覧します。これらを使って compaction 自体やその前の原文を範囲指定できます。

`@agents-ensemble/core` の `openPiTranscriptHistorySnapshot` は、Issue または workspace の Pi conductor transcript を一度読み、active branch の不変 snapshot を返します。既存の履歴・export と同じ検証を使うため、追記中の変更や不完全な entry を検出した場合は失敗します。再試行してください。これは観測できた時点の prefix であり、最新の追記まで含む保証はありません。Cursor conductor や worker transcript は対象外です。

```typescript
import { openPiTranscriptHistorySnapshot } from '@agents-ensemble/core';

const snapshot = await openPiTranscriptHistorySnapshot({
  conductorAgentId, cwd, repoRoot, issueUrl,
});
const units = snapshot.listWorkUnits();
if (units[0]) {
  let page = snapshot.readRange({
    selection: { kind: 'workUnit', startEntryId: units[0].startEntryId },
    limit: 100,
  });
  // messages と records を利用する。branchIndex で記録順に並べられる。
  while (page.cursor) {
    page = snapshot.readRange({ cursor: page.cursor, limit: 100 });
    // 続きの messages と records を利用する。
  }
}
```

作業単位は `report_session_state` の call が `workUnitStart: true` を持ち、対応する toolResult が成功した場合に、その result entry から始まります。時刻は result entry、statusLine は call の引数から取得します。失敗・未着・成功か不明な result や、不正な statusLine は開始点ではありません。同じ assistant message 内の複数の宣言も、それぞれの成功 result で区別します。各単位の `startEntryId` / `endEntryId` は開始 result から次の開始 result の直前までの論理区間です。`messageCount` はその区間内の `message` と `custom_message` entry の数で、`context_edit` などは含めません。境界がない旧データでは一覧は空です。最初の境界より前も entry ID で取得できます。

Pi の Issue / run conductor は、最後の成功した開始宣言から `messageCount` が 100 件を超えた場合、予定済みの次のモデル呼び出しに harness の案内を添えます。開始宣言がない場合は、active branch の先頭から同じ基準で数え、宣言のない履歴として案内します。これは原文を読み戻しやすくするための目安で、作業単位を自動で登録・分割するものではありません。100 件は内部定数であり、設定項目や厳密な上限ではありません。曖昧な toolCall ID により開始点を確定できない場合は案内を控えます。

案内はモデル入力のみに追加し、transcript には保存しません。案内自体は件数に加わらず、通知だけの呼び出しも発生しません。実行中なら次のモデル呼び出し、待機中なら次の通常ラウンドが配送機会です。次の呼び出しがなければ届かず、hold・max-turns・終了を迂回しません。同じ開始点への案内はプロセス内で原則1回とし、応答が失敗した場合は次の機会に再試行します。再開後は同じ開始点について再び案内されることがあります。

`readRange` の selection は作業単位の開始 ID または `{ kind: 'entries', startEntryId, endEntryId }` です。entry ID 範囲は両端を含み、非 message entry も指定できます。未知 ID、active branch 外の ID、逆順の範囲はエラーです。snapshot 中に存在する toolCall と result を分断しないよう、実際に返す `actualRange` は `logicalRange` の外へ広がることがあります。複数の組の範囲が交差する場合は連鎖して広がります。隣接する作業単位の取得結果が重複することもあります。`pageRange` は今回のページで返した実範囲です。正の `limit` は message 件数の soft 上限で、不可分の組が大きければ超過します。メタ記録だけでページングが停止することはありません。result が snapshot にない call は `toolCalls` に `absentInSnapshot` と表示し、結果を待たずに返します。

同じ toolCall ID が逐次再利用された場合は、未解決の call が一つのときに result を対応づけます。同じ ID の未解決 call が複数あるときに result が届いた場合、対応先を推測しません。その snapshot の `listWorkUnits` と作業単位指定の取得は、関係する ID を持つ `PiTranscriptAmbiguousToolCallError` になります。entry ID 指定の取得は引き続き可能です。曖昧な ID の全 call / result を含む範囲と、その範囲に交差する他の組を一括で返すため、soft 上限を超えることがあります。`toolCalls` は `present` / `absentInSnapshot` / `ambiguous`、`toolResult` は `matched` / `ambiguous` / `orphanResult` / `duplicateResult` を区別します。`diagnostics` には孤立 result・重複 result・曖昧な result の entry ID と toolCall ID が含まれ、各ページで snapshot 全体の診断を返します。

`messages` は通常の `message` と `custom_message` の生 entry です。`records` は `context_edit` を含むその他の entry で、両配列の `branchIndex` から記録順を復元できます。内容は画像などの非テキストも含め、記録された JSON のまま返します。これは履歴閲覧であり、`context_edit` による過去の本文の置換・除外や、compaction を適用したモデル入力の再構成ではありません。cursor は発行元の snapshot と範囲にだけ有効で、最後のページにはありません。追記を見るには新しい snapshot を開き直してください。古い cursor は使えません。

本文、tool 引数・結果、画像、メタ記録などに対する自動 redaction はありません。返却値を共有・保存する前に利用者側でサニタイズしてください。

### Pi conductor から作業単位と記録区間を読む

Pi conductor には `list_work_units` と `read_session_range` を公開します。Cursor conductor と worker の transcript は対象外です。`list_work_units` は作業単位を記録順に返し、`limit` は既定20・最大100件で一覧取得全体に固定されます。一覧は境界のない旧データでは空です。巨大な ID を含む一覧も取得できるよう、一覧ページも以下と同じ JSON 文字列断片で配送します。`pageComplete` まで結合して `JSON.parse` すると `units` が得られ、`listComplete` が false なら cursor を同ツールに渡すと次ページに進めます。

一覧の `snapshotId` と要素の `startEntryId` を、それぞれ `read_session_range` の `snapshotId` と `workUnitStartEntryId` に渡すと、一覧と同じ snapshot の単位を取得できます。代わりに `startEntryId` / `endEntryId` の両方を指定すれば両端を含む entry 区間を読めます。両方の指定方法を混ぜることはできません。最初の境界より前も指定できます。`snapshotId` を省略した新規範囲指定は新しい snapshot を開きます。未知の作業単位や entry、逆順、曖昧な toolCall ID はエラーになります。曖昧な場合も entry ID 指定は可能です。

一覧・範囲とも初回は `cursor` を省略します。継続時は返された cursor を変更せずに渡し、範囲読取では `snapshotId` や範囲を再指定しません。空文字の cursor は省略扱いにはなりません。空文字または空白だけの cursor には修正方法を返します。使わない任意文字列も空文字にせず省略してください。範囲読取の entry ID は空文字を拒否しますが、空白だけの ID も含め、指定された文字列をそのまま使います。

両ツールの応答は完成した一覧や messages ではなく、1ページを JSON にした **文字列断片** `fragment` です。`offset` / `endOffset` と `totalLength` の単位は JavaScript の UTF-16 code unit です。各ページで offset 0 から順に断片を結合し、`pageComplete: true` になったら `JSON.parse` します。範囲ページからは `messages`・`records`・範囲・診断を取り出せます。JSON escape の途中で分かれることもありますが、Unicode のサロゲートペアは分割しません。範囲の `pageComplete: true` でも `rangeComplete: false` なら cursor は次の core ページを指します。次ページの offset は0に戻ります。`rangeComplete: true` で範囲全体の終端です。

```javascript
// call は conductor ツールを呼び、JSON text を parse して返す関数。
let listPart = await call('list_work_units', {});
const snapshotId = listPart.snapshotId;
let listJson = '';
while (true) {
  if (listPart.offset !== listJson.length) throw new Error('missing list fragment');
  listJson += listPart.fragment;
  if (listPart.pageComplete) break; // 必要なら listComplete まで次ページも読む
  listPart = await call('list_work_units', { cursor: listPart.cursor });
}
const units = JSON.parse(listJson).units;
if (units.length) {
  let part = await call('read_session_range', {
    snapshotId,
    workUnitStartEntryId: units[0].startEntryId,
    limit: 20,
  });
  let json = '';
  while (true) {
    if (part.offset !== json.length) throw new Error('missing fragment');
    json += part.fragment;
    if (part.pageComplete) {
      const page = JSON.parse(json); // page.messages / page.records を利用する
      json = '';
    }
    if (part.rangeComplete) break;
    part = await call('read_session_range', { cursor: part.cursor });
  }
}
```

範囲の `limit` は既定20・最大100の message 件数の soft 上限で、指定範囲の取得全体で固定されます。いずれのツールも cursor を渡すときは limit を省略するか同じ値を指定してください。core の call/result はページ間で分けませんが、配送断片はそのページの JSON の途中で分かれます。論理範囲と拡張後の実範囲、record 順序、診断の意味は上記 core API と同じです。後からの `context_edit` を適用したモデル入力の再構成ではありません。

一覧と範囲の text 応答自体、および text の JSON escape と cursor を含む Pi adapter の結果全体を各16 KiB以下にします。呼び出し側が追加する出力、provider の制限やモデルの context window まで保証するものではありません。codemode 経由で結果を大量にまとめて表示すると、codemode 自体の出力制限により切り詰められることがあります。

snapshot は conductor session ごとに最大4個、無使用10分で失効し、容量が必要なときは10分前でも LRU 順に退避します。期限の整理はアクセス時に行います。終了・再起動後も利用できません。失効後は一覧から選び直すか、entry 区間を新しい snapshot で最初から取り直してください。古い cursor で続きを別 snapshot に移すことはできません。直近以外のページへの再試行は固定 snapshot の先頭から再生するため、深いページほど時間と core 内の cursor 数が増えます。最大4個は snapshot 数の制限であり、巨大な snapshot や一時ページを含む厳密なメモリ使用量の上限ではありません。

### Pi conductor の記録区間から情報を抽出する

`extract_session_range` は、上記の固定 snapshot の作業単位または両端を含む entry ID 区間について、自然文の `focus` に沿う情報を独立したモデル呼び出しで抽出します。Pi conductor ツールだけに公開し、CLI、Cursor conductor、worker の履歴は対象外です。例えば上の一覧で得た `snapshotId` と `units[0].startEntryId` を使います。

```javascript
let part = await call('extract_session_range', {
  snapshotId, // 省略すると新しい snapshot
  workUnitStartEntryId: units[0].startEntryId,
  focus: '決定事項とその根拠',
});
let json = '';
while (true) {
  if (part.offset !== json.length) throw new Error('missing extraction fragment');
  json += part.fragment;
  if (part.complete) break;
  part = await call('extract_session_range', { cursor: part.cursor });
}
const { snapshotId: evidenceSnapshotId, logicalRange, actualRange, findings } = JSON.parse(json);
// findings は { text, entryIds }[]。entryIds は snapshot 中の根拠 entry ID。
// evidenceSnapshotId と entry ID を read_session_range に渡して読み戻せる。
```

初回は `cursor` を省略し、作業単位か entry ID の両端のどちらか一方と `focus` を指定します。`focus` には「安全性の懸念と対応結果」「認証方式についての決定と未解決点」のように、取り出したい内容を自然文で具体的に指定します。抽出の文字列引数は空文字や空白だけの値を受け付けません。使わない任意引数は省略してください。継続・再試行では返された cursor を変更せず、他の引数を付けずに渡します。entry ID はモデルが参照した入力片の存在を検証したもので、記述の正確さや意味的な根拠を保証するものではありません。

作業単位の代わりに `startEntryId` と `endEntryId` を両方指定できます。`actualRange` は call/result を保つため `logicalRange` より広がることがあります。巨大な entry も含め、system instruction・focus・出力予約を考慮した推定 token 予算で分割し、各 chunk の自由文 findings を順に返します。各 finding は同じ chunk から検証した entry ID を少なくとも一つ持ちます。結果の `snapshotId` は入力で指定したもの、または新規に開いた snapshot の ID です（snapshot の失効・退避条件は上記と同じです）。意味的な重複排除や全体再要約は行いません。入力予算は共通 tokenizer の概算であり provider の厳密な tokenizer 上限を保証しません。context window / max output が不明・0・不足の場合は生成前にエラーです。`models.json` の custom model には両値を model 定義または `modelOverrides` で明示してください。

抽出先は `conductor.pi.extraction.model` の物理 `provider/model` で決めます。省略時は conductor 起動時に実際に解決されたモデルを継承し、ツール呼び出しで変更できません。既定モデルが virtual または custom model の `contextWindow` / `maxTokens` を欠く場合、抽出はエラーになり、別モデルへ自動で切り替えません。組み込み catalog と user/project `models.json` の model・override を専用 context で解決します。extension を抽出のために再実行しないため、extension のみが登録する model は専用 catalog に入りません。catalog 内で virtual と確認できる model は説明付きで拒否し、catalog にない指定はモデル解決エラーです。virtual routing とその認証は [#1063](https://github.com/otolab/agents-ensemble/issues/1063) の対象です。

各新規抽出は conductor と同じ user/project 設定・auth file・環境と認証解決を使いますが、実行中 conductor の可変 runtime と key を共有しません。各抽出で Pi resource を読み直すため、固定されたモデル ID でも `models.json` の `baseUrl` や認証設定の変更によって実際の接続先は変わり得ます。Ensemble と Pi の project 設定はそれぞれ user 設定を上書きできます。conductor 起動時だけに渡された明示 API key は同じ provider でも引き継がれません。必要な認証は通常の Pi user/project 設定やログインで用意してください。project OAuth は既存 conductor と同様に拒否し、user OAuth は Pi が必要に応じ refresh します。Pi の `openai-codex` OAuth-only provider に project API key / command を指定した fixture では、通常 conductor と抽出の両方が request auth を解決できませんでした。これは実 provider・OAuth refresh の検証結果ではなく、他の OAuth-only provider や全設定への一般化でもありません。

全 chunk の成功と根拠検査、専用 context の credential write 終結後にだけ結果を保持します。abort・session 終了・cleanup 失敗では部分結果を配送しません。同期 credential command は既存 timeout まで実行され得るため、即時中断は保証しません。session 終了は進行中の抽出に中断を伝え、その応答と cleanup を待ちます。provider が中断に応じない場合は終了が遅れることがあります。結果は session-local に最大4件、無使用10分で失効し、必要なら LRU で早期退避します。これは件数制限であり結果のメモリ量上限ではありません。`fragment` は結果全体の JSON 文字列で、UTF-16 offset 順に連結後に parse します。各応答は JSON escape と Pi adapter envelope を含めて16 KiB以下です。`cursor` は次の断片、`replayCursor` は同じ断片の再試行に使い、cursor の呼び出しには他の引数を混ぜません。再試行は runtime、credential command、LLM を再実行しません。失効・終了後は新しく抽出が必要です。

**機密と費用:** 範囲の生 entry（tool 引数・結果や画像などを含む JSON）を redaction せず指定 provider に送信し、複数 request の料金が発生し得ます。抽出結果も機密情報を含み得るため、provider・保存・共有先を確認してください。

`ensemble session export <conductorAgentId> --output <dir>` は、保存 session をオフライン調査向けの bundle にまとめます。出力先は新規 directory に限り、既存 directory や file を上書きしません。`manifest.json` には session の識別情報と ensemble / CLI version、入力 source の状態、bundle 内相対 path、byte size、SHA-256 を記録します。manifest 自身は hash の一覧から除外します。SessionResumeStore は元 JSON を raw copy し、登録 worker ごとに上限なし reader 結果 JSON と元 transcript path を出力します。Issue session の `session/usage.json` には記録済み run 履歴とその概算累計を出力します（[usage の読み方](session-metrics.md#35-再開をまたぐ-usage-履歴)）。旧 session は `not-recorded` で、ゼロ消費とは区別します。workspace session はこの履歴に未対応です。`session-state.yaml` / `open-questions.yaml`、必要なら `--include-tool-calls` の `.tool-calls` も収録します。指定した `--summary` / `--harness-log` はそのままコピーします。

Pi conductor history は Issue の canonical slug または workspace の保存先を読み、resume・history list・export で同じ確定済み transcript を参照します。legacy hash / project transcript は runtime で探索・コピーせず、migration tool が特定できたものだけを明示的に copy します。

Pi conductor の workspace transcript は `~/.ensemble/workspaces/<slug>/pi/` に保存します（`ENSEMBLE_USER_ROOT` 指定時はその配下）。Issue の保存先は従来どおりです。旧 v1 transcript は最初の履歴取得・export・再開時に原本を残して移行済みコピーを確定し、以後の履歴 cursor と再開で同じ entry ID を使います。再開の初期化が失敗した場合は、原本と直前の確定先を維持します。保存先に同じ session ID が重複する場合や、対象の破損・cwd 不一致を検出した場合は処理を中止します。Pi 標準の timestamp と session ID を含むファイル名から別 session と識別できる破損ファイルは、正常な session の処理を妨げません。header が破損したファイルは名前に含まれる session ID を手掛かりにするため、標準名が手動で別の ID に変更されていた場合、その中身の ID や重複は確認できません。破損ファイルが標準外の名前などでどの session に属するか判別できない場合は、安全のため処理を中止します。表示された path の原本を保全し、バックアップを取ってから保存先の外へ退避し、必要な session の再開・履歴・export を再試行してください。退避前のファイル名と内容から session を特定できない場合は、自動的に別 session と判断せず調査してください。

中断後は次の操作時に既知の一時 staging を片付けます。確定済み・未参照の generation と想定外のファイルは自動削除しません。稼働中の履歴・export は検証できた時点の snapshot です。追記中の不完全な状態や読み取り中の変更を検出した場合は失敗するため、再試行してください。workspace rename は協調ロックで再開・snapshot と排他します。旧バージョンや外部プロセスとの非協調競合、電源断時の耐久性は保証しません。

Cursor conductor は SDK の local run API から取得できた全ページの metadata と conversation snapshot を JSON に保存します。raw copy は symlink や通常 file 以外を追いません。出力 directory / file には POSIX で `0700` / `0600` の mode bits を設定しますが、Windows では Node.js の `fs` mode で変更できるのは書き込み権限だけで、owner / group / others を区別できません。exporter も Windows ACL を設定・検証しないため、新しい bundle は親 directory から継承される ACL に従い、owner-only は保証されません。Windows では ACL が意図した範囲に制限された保存先を使用してください（詳細は [CLI 利用者向け説明](cli/README.md)を参照）。harness phase が `running` / `idle` の session は harness process が稼働中の best-effort snapshot として扱い、export 結果の status は `partial` になります。warning は manifest と result に記録します。全ファイルが同じ瞬間の状態であることは保証しません。Pi transcript の読み取り中に更新を検出した場合、該当 source は unavailable になります。

export は `messages` / `workers messages` と同水準の raw data です。API key・token・password、tool 出力、repository 内の非公開情報を自動 redaction しません。manifest に source の絶対 path が記録される場合もあるため、bundle と manifest を機密情報として扱い、Issue / PR・log・蓄積先へ載せる前に利用者側でサニタイズしてください。任意入力や補助 YAML、各 provider transcript の欠落・読取不能は黙って省かず、manifest の source status と warning に記録します。ResumeStore が見つからない場合は bundle を作らず error にします。

`ensemble session workers generations <conductorAgentId> --worker <name> --issue-url <url>` は確認済み世代を古い順に表示します。`workers messages` に `--generation <番号>` を渡すと当時の cwd / preset / runtime と repository / workspace identity を使って旧 transcript を参照します。番号を省略すると現在の session を読みます。世代履歴に本文を複製せず、保存件数の上限は設けていません。旧形式に履歴がない場合、それ以前の世代は推測しません。provider のデータが消えている場合や reader が非対応の場合は理由を表示します。

各 worker の `workers[name].acpSessionId` は現在の strict restart 対象です。conductor はこの Store current ID を runtime に渡し、runtime-held ID は一致確認に使います。不一致ならどちらも選ばず、current がない場合も失敗候補や過去世代を `session/load` に暗黙に使いません。`generations` は成功した session 切替の履歴で、`reason` は切替理由を示します。トップレベルの `workerFailures[name]` は失敗した attach / 初期化 / restart / 再作成と通常 prompt round の履歴です。各記録には関与した ACP ID、確認できた場合の失敗時点の restart 対象、失敗理由を残します。同じ ID が両方に現れても、generation は成功した切替、failure record は失敗した試行を表します。current がまだない初回 attach failure も、current session entry を作らず trace-only で保存できます。通常 prompt round は `scope: round` として残りますが、worker の lifecycle state や `workerFailureCount` を failed にはしません。失敗履歴は複数回分を残します。`session/new` 後に config option の適用が失敗した場合も返された ID を記録しますが、current へは昇格させません。fake provider で `session/load` に渡せることは確認済みでも、実 provider がその session を保持するかは保証しません。

ACP worker の起動失敗や子プロセスの自然終了は、同じ SessionResumeStore の `workerProcessDiagnostics` に保存します。`ensemble session show <conductorAgentId> --issue-url <Issue URL>` または同コマンドの JSON 出力で確認できます。実際の attach / round failure は従来どおり `workerFailures` に残し、対応する process 診断があれば `processAttemptId` で参照します。idle 中の終了は診断だけを保存し、架空の failure stage は作りません。参照先が未保存の場合も、残った記録から失われた情報を推測しません。

process 診断には終了コード・signal・固定分類の起動識別情報と stderr の取得状態を記録し、コマンド本文・argv・環境変数値は追加しません。保存は failure history と同じく best effort です。既定では stderr 本文を保存しません。新しい Store は旧版でも通常の show / resume 読み取りを拒否されませんが、旧版は追加された診断と参照を表示せず、旧版で再保存するとそれらは失われます。旧版の workspace rename は未知の root key を拒否します。新版では `workerFailures` と `workerProcessDiagnostics` を含む Store も rename できます。

一時的な調査には、起動時に `ENSEMBLE_WORKER_FAILURE_STDERR_DEBUG=1` を明示すると、stderr の末尾を最大 16 KiB まで保存します。環境変数に含まれる既知の値や一般的な credential パターンをマスキングしますが、任意の秘密情報を完全に除去することはできません。途中で切り詰めた場合や drain が終わらなかった場合は診断に状態を記録します。保存された本文と `session show` / export の出力は機密情報を含み得るため、共有前に確認してください。既存の `worker.process.stderr` sink は別経路であり、この設定やマスキングを適用しません。

`get_worker_status` の process 診断は本文を含まず、lifecycle 状態とは別に表示します。idle 中の自然終了は履歴へ記録しますが、従来どおり lifecycle の変更や conductor への failure 通知は行いません。そのため `idle` は子プロセスの生存を保証しません。子孫が pipe を保持した場合も待機を制限し、終了済みの子の pipe が harness の終了を妨げないよう参照を解除します。子孫プロセス自体は停止しません。

成功した再作成は、新 current ID・旧 ID からの generation・既存 failure history を含む一つの SessionResumeStore snapshot を保存してから切り替わります。失敗した試行の record は current / generation を変えずに追記します。初回 attach の `onWorkerSessionAttached` 保存と再作成 snapshot の保存が失敗したときは、best-effort failure event / log に候補 ID を残しますが、保存結果が不明なので `restartSessionId` は省きます。再作成では旧 ID も restart 根拠としては示しません。failure history の後続 Store flush も既存の不確定状態 guard に拒否され、記録済みとは扱いません。同じ process の restart / recreate は拒否します。Store の更新は一時ファイルからの rename で行うため、保存結果が不明なときは旧 snapshot または新 snapshot のどちらかを次回読み込むことになります。どちらが残ったかを処理中に断定せず、後続 Store 上書きを停止します。新しい process が再開する場合は読み込んだ snapshot の current だけを restart 根拠にします。`ensemble session show` は保存済み snapshot を読むため、SessionLogger にだけ出たイベントを保存済み failure history としては表示しません。また current ID には、実際に読み込んだ snapshot の値を表示します。保存エラーと警告は log sink へ best effort で出します。SessionLogEvent は sink が保存しない限り永続化されないため、保存記録として扱わないでください。

`ensemble session workers messages <conductorAgentId> --worker <name>` と operator-agent の `list_worker_messages` は、共通の `WorkerSessionHistoryReader` を使います。SessionResumeStore に保存された ACP session ID / cwd からローカルの worker transcript を読みます。ACP process の起動、`session/load` による再接続、Codex state DB の参照は行いません。共通 message 形は `source` / `providerId` / `role` / `at` / `text` です。

Pi ACP（`pi`）の BYO runtime と runtime marker のない旧 session は、CLI process の home にある `~/.pi/pi-acp/session-map.json` から transcript を解決します。builtin runtime は SessionResumeStore の `piRuntime: builtin` marker と worker identity を使い、session の HOME は Store の `piWorkerHome`、各 generation では generation ごとの `piWorkerHome` から読みます。新規 HOME は `conductor.pi.agentDir` > `PI_CODING_AGENT_DIR` > 従来の user root を基準にします。Issue は `<agentDir>/worker/<repoKey>/issue-<issueNumber>/<workerKey>/`、workspace は `<agentDir>/worker/<repoKey>/workspace/<slugKey>/<workerKey>/` です。旧 Store は従来の user root を使います。これにより、同じ repository で同名 worker が別 Issue の session map を並行更新しても互いの entry を上書きしません。旧 shared map からの移行は、resume 対象の session ID / cwd と transcript header を検証した entry 一件だけを新 map に書きます。元の map と transcript は保持し、map entry が指す transcript path も変えないため、既存 session の `session/load` と reader は元の path を引き続き使います。移行先に map がある場合はその map が authoritative で、対象が欠ける・不一致の場合に旧 map を merge / fallback しません。移行先がまだなく、既知の旧 map がある場合だけ互換 source を読みます。map は worker HOME ごとに lock し、同一 HOME の adapter 並行起動は fail-closed です。保存先の移設・改名は自動追跡しません。BYO の map と保存先は変わりません。operator-agent の `common.pi.agentDir` は operator 自身の Pi resources 用で、worker reader の保存先とは独立です。詳細は [ADR 0070](adr/0070-issue-scoped-builtin-pi-storage.md) と [ADR 0089](adr/0089-builtin-pi-worker-storage-root-per-session.md) を参照してください。Codex ACP（`codex`）は `$CODEX_HOME`（未設定なら `~/.codex`）の `sessions/YYYY/MM/DD/rollout-<timestamp>-<thread-id>[_<rollout-id>].jsonl` と `archived_sessions/` を探索します。相対 `CODEX_HOME` は保存済み worker `acpCwd` を基準に解決し、Codex ACP process の cwd とそろえます。Codex ACP の session ID は thread ID であり、rollout の `session_meta.payload.id` と `cwd` を保存値に照合します。同一 basename の `.jsonl` と `.jsonl.zst` がある場合は `.jsonl` を優先し、圧縮 rollout は Node.js の zstd 解凍 API が使える場合に読みます。

Pi / Codex / Cursor は user / assistant の本文だけを共通形へ正規化し、tool result、reasoning、thinking など会話本文以外の entry は含めません。同じ Codex thread ID の rollout が複数見つかる場合は、履歴を誤選択しないよう `unavailable` とします。未対応の `claude` / `custom` preset と preset 欠落の旧 Store は `unsupported`、保存データの欠落・破損・session ID / cwd の不一致・保存先の曖昧さは `unavailable` になります。

Cursor ACP（`cursor`）の reader は、`<cursor-config>/acp-sessions/<sessionId>/meta.json` と `store.db` を探索します。metadata の schema version / cwd と SQLite store 内の session ID を照合し、会話データから user / assistant 本文を正規化します。探索 root は閲覧 CLI の `CURSOR_CONFIG_DIR`（相対値は保存済み worker `acpCwd` 基準）を優先し、未設定なら Linux / BSD で `XDG_CONFIG_HOME/cursor`（`XDG_CONFIG_HOME` 設定時）、macOS / Linux / Windows で閲覧 CLI の home 配下 `.cursor` を使います。Cursor の [Agent CLI configuration docs](https://cursor.com/docs/cli/reference/configuration) は CLI 設定ファイルの既定 root を macOS / Linux で `~/.cursor`、Windows で `%USERPROFILE%\.cursor` とし、XDG は Linux / BSD 向けに記載しています。この公式 root 情報は CLI 設定ファイルのもので、ACP transcript の保存場所や形式を保証するものではありません。reader はこれらの root を探索先として用い、実際の ACP store が別 root にある場合は閲覧 CLI に `CURSOR_CONFIG_DIR` を指定してください。core reader と CLI の統合テストでは、operator から提供された scrubbed Cursor ACP store fixture も読み取ります。この fixture で確認できるのは含まれる保存形式のケースに限られます。内部 SQLite / protobuf 形式は公式に保証されず、Cursor の更新で変わる可能性があります。SQLite 読み取りに必要な `node:sqlite` は Node.js 22.13.0 以降なら標準で利用でき、22.5.0〜22.12.x では `--experimental-sqlite` を付けて起動します。Node.js 22.0.0〜22.4.x では利用できません。

Codex reader は閲覧 CLI の `CODEX_HOME` を読み、相対値は保存済み worker `acpCwd` を基準に解決します。未設定時の `~/.codex` / `.cursor`（Windows の `.cursor` は `%USERPROFILE%\.cursor` 相当）と BYO Pi の `~/.pi/pi-acp/session-map.json` は閲覧 CLI の home を使います。Cursor は `CURSOR_CONFIG_DIR`、または Linux / BSD で設定された `XDG_CONFIG_HOME` を参照します。builtin Pi は SessionResumeStore に保存された worker HOME を優先し、旧 Store では従来の `ENSEMBLE_USER_ROOT`（未設定なら `~/.ensemble`）と repository / worker identity から default root を解決します。operator-agent の `common.pi.agentDir` はこの探索に使いません。保存済み root の directory が見つからない、map identity が一致しない、または transcript が既知の worker HOME 外にある場合は `unavailable` になります。保存先を別の root に移した場合は自動探索せず、元の path を復元してください。旧 Store で worker 起動時だけ別の `HOME`、Codex / Cursor の config directory、または `ENSEMBLE_USER_ROOT` を使っていた場合は情報が残らず、transcript が存在していても reader で見つけられないことがあります。

worker 履歴も保存された本文をそのまま返します。text / JSON のいずれも redaction しないため、秘密値や repository 内の非公開情報が stdout に出る可能性があります。pipe / redirect 先を含め、生データとして扱ってください。

`ensemble session timeline` は SessionResumeStore と最大100件の conductor provider history を読みます。任意の `--summary <path>` は `ensemble issue --summary-format json` で保存した SessionSummary JSON、`--harness-log <path>` は保存済み stderr log を追加します。log reader は `conductor.send` と `conductor.transport.reconnect` の行を認識します。Pi の `sendCount` は harness process ごとにリセットされ、resume 前後で再利用されます。そのため、対象 SessionSummary の `startedAt` より後、`startedAt + durationMs` より前に完了した provider history だけを send 番号で照合します。開始・終了時刻ちょうどの履歴は隣接 run と区別できないため相関せず、別枠に表示します。相関前に、SessionLogger の生成側契約（開始が `Date.now()`、`durationMs` が終了時の `Date.now() - startedAt`）と整合するか検査します。相関に必要なミリ秒精度を保つため、開始と導出した終了時刻が整数 Unix epoch ms として表せ、`durationMs` が非負の安全な整数である場合だけ有効です。契約や精度に合わない値は理由を示して `unavailable` とし、provider history を send 番号で結び付けません。Cursor も共通の send 番号を持たないため別表示します。

上記の conductor 失敗ログを除き、通常の SessionLogEvent 履歴は永続化されません。summary / log が未指定・読取不能・不正な JSON / schema・保存 session との不一致なら source 状態と理由を示し、reconnect を補って表示しません。Pi の provider history reader が返すのは成功した inbound / response pair です。対応する pair がない表示は gap の存在を示すだけで、raw transcript に未対応 entry があるかや欠落の原因は証明しません。captured log に run ID や時刻はないため、summary と同じ process の stderr を指定してください。reconnect 行には provider history と共有する event ID や時刻がなく、send 行に対する配置はファイル内の行順だけを示します。

SessionSummary と provider history の時刻だけでは run / process を一意に識別できません。時間相関は同じ session の process が重ならず、実行中にシステム時計が大きく変わらない前提ですが、この条件を CLI は検証できません。特に前向きの時計変更は妥当な時刻範囲に見える duration を作ることがあり、単調時計や run ID の記録がない現状では判別できません。その可能性がある調査では、send 番号の時間相関を同一 run の証明として扱わないでください。

新規の `ensemble issue` は、初回 flush から `createdHarnessCliVersion` に `@agents-ensemble/cli` の package version を記録します。`--continue` / `--resume` は作成時の値を保持し、旧 Store で値が欠けている場合は欠落したまま扱います。この値は SessionResumeStore の schema version とは別です。

Issue session の保存・通常読み取りは `packages/core` の `resolveEnsemblePaths({ repoRoot })` が解決する GitHub owner/repo の canonical slug だけを使います。`repoKey` は migration source を照合するときに用いる識別情報として残りますが、runtime の Issue data fallback key ではありません。operator-agent の新規 state は conversation ID または profile / repository slug で user root に保存します。旧 user hash / slug-keyed watch と列挙 checkout の project-local Issue / watch data は、利用者が明示的に実行する copy-only migration の source です。

```text
~/.ensemble/sessions/github.com/<owner>/<repo>/
  {conductorAgentId}.json
  {conductorAgentId}/
    open-questions.yaml
    session-state.yaml
  {conductorAgentId}.tool-calls
  pi/

~/.ensemble/sessions/<repoKey>/  # legacy migration source; runtime does not read it
  {conductorAgentId}.json
  {conductorAgentId}/
    open-questions.yaml
    session-state.yaml
  {conductorAgentId}.tool-calls
  pi/

~/.ensemble/operator-agents/conversations/<operatorAgentId>/
  conversation.json
  pi-sessions/  # Pi backend の provider transcript

~/.ensemble/operator-agents/<profile>/watch/github.com/<owner>/<repo>/  # 既定 config
  watch-state.json

~/.ensemble/operator-agents/.config-scopes/<config-hash>/<profile>/watch/github.com/<owner>/<repo>/
  watch-state.json  # --config で選択した別 config

~/.ensemble/operator-agent/<repoKey>/watch-state.json  # legacy migration source; runtime does not read it
~/.ensemble/operator-agent/github.com/<owner>/<repo>/watch-state.json  # legacy migration source

<repoRoot>/.ensemble/sessions/  # project-local Issue-session migration source
<repoRoot>/.ensemble/operator-agent/watch-state.json  # project-local watch migration source
<repoRoot>/.ensemble/pi/sessions/  # project-local Issue transcript migration source
```

Pi の Issue conductor transcript は slug 配下の `pi/` に保存します。Pi の Issue project settings や skills などの project resources は引き続き現在 clone の `<repoRoot>/.ensemble/pi/` から読みます。operator-agent の conversation record と Pi transcript は `operatorAgentId` で global に保存し、watch state は config namespace、選択 profile、Issue URL 由来の canonical repository slug で分けます。operator-agent は launch cwd や project `.ensemble/` を Issue session discovery に使いません。

conversation record は `operatorAgentId` ごとの global 保存です。暗黙選択では現在の config namespace の会話だけを候補にし、一件なら自動で再開、複数なら TTY で選びます。`--resume <operatorAgentId>` は別 config の ID も明示でき、選択中 config で復元を試します。別 config から同じ ID を並行 resume した場合、record / Pi transcript / provider session を共有し、config namespace ごとの lock はその競合を防ぎません。`--new` は別 record を追加し、既存会話を消しません。旧 profile-less conversation log はこの record へ移行せず、再開対象にも含めません。`/exit` が削除するのは選択中 record だけで、Pi transcript は残ります。

ResumeStore は user root の canonical slug だけを探索します。保存時 clone の `repoRoot` は作成時の実行 context として記録し、slug discovery の除外条件にはしません。path-hash と project-local ResumeStore は migration source に限られ、通常の list / read / resume では探索しません。

core の `sessionResumeStorePath()` / `sessionResumeStoreDir()` は `repoRoot` と `issueUrl` を受け取り、canonical slug の user store を返します。Open Questions / session-state の path helper も Issue URL を必須とし、同じ slug 配下を使います。Pi conductor adapter は `sessionDir` を省略した場合、`issueUrl` から canonical transcript directory を解決します。Issue identity も明示 `sessionDir` もない場合は失敗し、path-hash / project-local location を既定値にしません。`resolveEnsemblePaths()` が公開する `legacyHash*` path は移行元の調査用です。

Store 選択後の関連データは、種類ごとに次の順で読みます。

- Open Questions / session-state YAML: canonical slug のみ
- tool-call history: canonical slug のみ
- Pi transcript: canonical slug のみ。保存済み `conductorCwd` は、その canonical directory 内の Pi session を照合するために使います。

legacy location に残る session data は読み取り対象にせず、runtime resume 時に copy もしません。既存 source は変更・削除・rename しません。

`<repoRoot>/.ensemble/sessions/` と `<repoRoot>/.ensemble/pi/sessions/` は Issue-session data の runtime read fallback ではありません。列挙 checkout に残る Issue session data / watch state は、利用者が明示的に実行する copy-only migration で調査・保全します。Issue 用 Git worktree は clone ごとの `<repoRoot>/.ensemble/worktrees/issue-N` を使います。resume では、元 worktree が利用可能なら branch が想定と異なる場合や detached HEAD でも確認のうえ再利用し、現在の branch・ファイルを戻しません。保存されていた過去の branch は不明なため、想定 branch との差を過去からの変更と断定せず conductor に知らせます。一意の保存済み復旧 cwd が確認できる場合も再利用します。現在 clone に resume 対象 worktree がない場合は警告して、安全な branch/base から従来の再生成を試みます。元 worktree の消失・置換や別 clone への移行について、元の local 変更や履歴の復旧は保証しません。使用中 branch や占有 directory を移動・削除・reset・上書きせず、安全な path / branch を確保できない場合は理由を示して失敗します。配置判断の詳細は [ADR 0044](adr/0044-user-scoped-runtime-storage.md) を参照してください。

新規 Issue session と resume 後の SessionResumeStore / YAML / tool-call history / Pi transcript の flush は slug 側だけに行います。operator-agent の session list も user root の canonical slug Store だけを列挙し、profile include と `--repo-filter` で絞り込みます。session list tool は `limit` / `cursor` / `nextCursor` を返すため、上限で黙って結果を切りません。Pi operator resource は共通 user root と明示 profile root に限り、Pi transcript は conversation ID ごとです。

operator-agent の `list_operator_sessions` は `issueUrl` / `conductorAgentId` でも絞り込めます。同一 Issue の複数 run は別々の Store として返し、各行の `conductorAgentId` を後続照会に使います。`openQuestionHistory` は Open Questions YAML を正本として全状態の質問・回答を返します。YAML が見つからない旧 session だけは `SessionResumeStore.openQuestions` の互換コピーを使い、出力元を明示します。YAML が壊れている場合は履歴を `unavailable` とし、古い互換コピーへ黙って切り替えません。保存 worker 名と profile 上の worker 構成も別々に示し、構成にあるのに session record がない worker を識別できます。

`list_worker_messages` は Issue URL、run の `conductorAgentId`、worker 名を使って保存 ACP transcript を読みます。対応 preset でも保存 session record や transcript が見つからない場合は `unavailable` と理由を返します。worker prompt lifecycle telemetry と `worker.failed` event は SessionLogger の sink へ best effort で出力されますが、event 自体は SessionResumeStore に保存されず、sink が永続化する保証もありません。これとは別に、SessionResumeStore の `workerFailures[name]` には worker ごとの失敗試行の詳細履歴が保存され、`ensemble session show` で確認できます。終了 JSON の `workerFailureCount` は集計件数だけを示し、worker 名や失敗理由は含みません。Store の保存結果が不確かな場合は新しい履歴の永続化を保証できず、出力済みの event / log も best effort の記録にとどまります。`session show` は読み込んだ Store snapshot の内容を表示します。session record や transcript がないことを prompt failure と解釈してはいけません。

### legacy data の一括 inventory / copy

`scripts/migrate-project-ensemble-runtime-to-user.mjs` は user path-hash に残る Issue session data と旧 operator watch state に加え、operator が指定した checkout の `.ensemble/sessions/`・`.ensemble/pi/sessions/`・`.ensemble/operator-agent/watch-state.json` を inventory し、安全に対応づけられる data を user storage へ copy します。これは明示的に実行する migration です。起動時・継続実行の自動 migration は行いません。release 前にこのマシンや全利用者の実データを移行・照合することも条件ではありません。

この release で legacy read fallback を外した後、未移行データは通常の session list / show / resume / provider history / watch から見えません。legacy source はディスクに残り、自動削除・rename は行いません。後から移行して通常の reader から使いたい場合は、migration tool を含む repository checkout から次の手順を実行してください。

**実行前の停止:** この tool の apply は現行 CLI の session と排他しますが、dry-run や旧版・公開保存 API の直接利用は同じ排他に参加しません。dry-run を含め inventory から apply の完了まで、対象 checkout と移行先 user root に関係する session、operator watch、旧版を含むすべての writer と直接編集ツールを停止してください。各 CLI の `/close` などで通常終了し、別 terminal・clone・常駐サービスを含めて対象 process が終了したことを確認します。ライブラリ組み込みの場合はそのホスト process も停止してください。停止を確認できない場合は実行しないでください。apply 後に manifest と checksum を確認してから session や watch を再開します。稼働中の lock ファイルを削除して停止の代わりにしてはいけません。

**manifest / archive の取り扱い:** tool は manifest を既定の user root、または `--manifest` で指定した filesystem path に書き、watch archive は user root 配下へ保存します。これらはローカルのファイル出力で、自動で外部へ upload しません。manifest には source / destination などのローカル path、Issue URL / ID、`conductorAgentId`、SHA-256 checksum、provenance、filesystem error details が含まれることがあります。watch archive には pending report の本文も含まれます。公開 Issue / PR や共有先へ渡す前に内容を確認し、必要な箇所を redact してください。tool は directory `0700` / file `0600` の権限を設定しようとしますが、chmod が使えない場合は失敗を許容します。filesystem や platform の ACL / mode の違いもあるため、この制限は best-effort であり、他ユーザーからのアクセスを防ぐ保証ではありません。必要な ACL が設定された保存先を選び、共有前に実際の権限を確認してください。

1. **対象 checkout を選ぶ。** Issue を実行した clone、worktree の元 repository、ほかに使った clone を確認します。checkout inventory が網羅的だと確認できる場合にだけ、全 root を `--checkout-root` で指定して `--checkout-roots-complete` を付けます。完全性に確信がなければ complete を申告せず、manifest に未確認として残します。
2. **dry-run する。** `--dry-run` は既定値です。migration manifest は新規作成されますが、source / destination data は変更しません。watch state を通常の profile path へ移すなら、正しい `--profile` を指定します。profile を指定しない watch bundle は archive 候補になります。
3. **manifest を確認する。** `checkoutInventory.complete` だけで判断せず、`declaredRoots` の `inventoryConfirmed`、`unconfirmedRoots`、`unresolvedRoots` / `unresolvedSources` を確認します。各 entry の source / destination、`disposition`、SHA-256、evidence、collision / archive reason、`recovery` を見ます。Issue data は有効な SessionResumeStore の `issueUrl` が slug を一意に示す場合だけ移行できます。watch data は cursor・listener・pending report を一体で扱い、Issue / profile を安全に特定できないものは推測で割り当てません。異なる destination、破損、競合、曖昧な Pi transcript は unresolved / collision / archive として残します。
4. **必要な整理をする。** manifest が示す不明な checkout、Issue URL、profile、checksum、collision を確認します。destination に異なるデータがある場合は、どちらも保持して内容を人が判断してください。どちらかを自動選択したり上書きしたりしません。source と destination の内容が一致しない場合や所属を判断できない場合は、曖昧さが解消するまでその項目を保全します。
5. **apply する。** dry-run と同じ checkout roots / profile を指定し、`--apply` を付けて再実行します。tool は dry-run manifest を入力にして実行するのではなく、その時点で inventory をやり直し、新しい manifest を作ります。既存 manifest は上書きしないため、必要なら `--manifest <新しいパス>` を指定します。
6. **apply 後に確認・復旧する。** 新しい manifest の全 entry と checksum を確認し、`unresolvedSources`、collision、copy failure、archive の有無を確認します。同じ checksum の destination は no-op、異なる内容の destination は上書きされません。watch bundle の archive は checksum 付きで `~/.ensemble/operator-agents/legacy/watch/` に保存され、manifest の `recovery` に復元条件が記録されます。復元先 profile と Issue URL を確定できる場合だけ、記録された bundle 全体をその宛先へ戻してください。曖昧さが残る場合は archive と source を保持し、推測で復元しません。失敗後に再試行する場合は原因を確認し、新しい manifest path で dry-run からやり直してください。すでにコピー済みの destination は削除せず、再実行時に checksum で照合します。

```bash
node scripts/migrate-project-ensemble-runtime-to-user.mjs \
  --checkout-root /path/to/checkout \
  --checkout-root /path/to/another-clone \
  --checkout-roots-complete \
  --profile personal \
  --dry-run

node scripts/migrate-project-ensemble-runtime-to-user.mjs \
  --checkout-root /path/to/checkout \
  --checkout-root /path/to/another-clone \
  --checkout-roots-complete \
  --profile personal \
  --apply
```

`--checkout-root` は対象 checkout ごとに指定します。`--checkout-roots-complete` は operator が列挙の網羅性を申告する flag です。root が 0 件の場合、この flag だけでは完全 inventory とみなされず、manifest に `complete: false` と `<no checkout roots declared>` が残ります。各実行は既定で `~/.ensemble/migration/issue-session-migration-<timestamp>-<id>.json` を新規作成します。`--user-root <path>` で user data root、`--manifest <path>` で manifest の保存先を指定できます。manifest は既存 file を上書きしません。

旧 slug-keyed watch の path component または source file が symlink で、解決先が userRoot 外になる場合は、source 内容を読まずに unresolved として記録し、copy / archive を行いません。失敗箇所と理由は manifest に残ります。

Issue session data は、有効な schema の SessionResumeStore にある `issueUrl` が canonical slug を一意に証明する場合だけ割り当てます。同じ `conductorAgentId` から異なる Issue URL が見つかった場合や、Store / sidecar の schema が不正な場合は成功扱いにせず、source を保全して manifest に unresolved と recovery を記録します。`repoRoot` の一致は条件にしません。Pi transcript は transcript header の session ID と一意な Store evidence が対応する場合だけ copy し、Issue data の可能性を排除できない共有 transcript は source を保全したまま未解決として記録します。

watch state は `conductorAgentId` ごとに watches・cursors・message listeners・message cursors・pending reports を一体の bundle として扱います。旧 slug-keyed source では source path の slug も一意な SessionResumeStore の `issueUrl` と一致しなければなりません。Store の `issueUrl` が一意で、pending report の Issue URL も一致し、`--profile` で operator が移行先 profile を選んだ場合だけ profile / slug 配下へ copy します。根拠不足、破損、または移行先との衝突がある bundle は checksum 付きで `~/.ensemble/operator-agents/legacy/watch/` に保全します。profile を指定しない場合も watch bundle は同じ archive に保全します。

旧 slug-keyed `operator-agent/github.com/<owner>/<repo>/watch-state.json` が migration source です。親 path component または source file が symlink で userRoot 外へ解決される場合、migration は source 内容を読まずに unresolved と記録し、copy / archive しません。

archive-only の watch 登録・cursor・pending report は archive から自動復元されません。cursor を戻さず手動登録または live 自動発見で watch を再開すると、最初に成功した snapshot は silent baseline になります。その時点ですでに存在する Open Question は report として再通知されません。復旧時は Issue の現在状態を別途確認してください。Open Question の重複排除は質問文ではなく ID 単位です。同じ ID の繰り返し観測は cursor が残っている間は重複排除されますが、同じ質問文でも ID が違えば別の質問として扱われます。また report 配送は at-least-once のため、送信後に ack が保存される前に終了すると同じ report が再送されることがあります。`--accept-watch-archive-limitations` を指定すると、この制約への operator acceptance と archive 対象・checksum を manifest の `watchArchiveAcceptance` に記録できます。

manifest は source / destination、data kind、disposition、source / destination SHA-256、collision / archive の理由、recovery 手順、checkout inventory の完全性と unresolved source を記録します。scan 中に `lstat` / `readdir` などの filesystem error が起きた場合は、`error` に `code`・`errno`・`syscall`・path・message を含め、reason・provenance・recovery とともに `unresolvedSources` に残します。operator が指定した全 root は scan 前に `declaredRoots` へ記録され、未走査 root も abort の原因と recovery を示して残ります。migration は安全に移せる項目ごとに進み、未解決 item があっても source を削除せず、別項目を上書きしません。

checkout inventory の `operatorAssertedComplete` は、operator が root 一覧を網羅的と申告したかを示します。`scanCompleted` は migration inventory の scan が最後まで完了したかを示し、`complete` は root が 1 件以上あり、この申告と scan 完了の両方が揃った場合だけ `true` になります。これは全 inventory の状態です。一方、root の `inventoryConfirmed` は operator の網羅申告に加え、その root 自身の scan が unresolved error なく完了したことを表します。したがって scan が途中で fatal error になっても、先に scan を完了した root は確認済みのままです。`unconfirmedRoots` は `inventoryConfirmed: false` の declared root だけを列挙し、global の `scanCompleted` / `complete` とは別です。fatal error の root と未走査 root は未確認として残ります。recoverable filesystem error があって全 scan が終わった場合は `complete: true` になり得ますが、その root は未確認のまま `unconfirmedRoots` に残ります。`unresolvedRoots` / `unresolvedSources` は個別の問題を示すため、あわせて確認してください。project-local source の `provenance.checkoutRootInventoryConfirmed` は、関連 root の `inventoryConfirmed` と同じ値です。`complete` だけで個々の root / source の確認済みとは判断できません。

同じ checksum の destination は no-op とし、異なる destination は上書きしません。source の削除・rename は行いません。旧 operator conversation record とそれに一意に結び付く provider transcript は inventory と migration の対象外です。

`session-state.yaml` は `report_session_state` が登録した最新の statusLine と過去の報告をセッションインスタンスごとに保存します。statusLine（80 文字以内）を報告するたびに YAML を同じディレクトリ内の一時ファイルから atomic rename で更新します。`current` が最新値、`history` は過去の値を古い順に並べた一覧です。履歴は最大 50 件、current を含むファイル全体は最大 16 KiB で、上限を超える場合は古い履歴から削除します。作業単位の開始を示す `workUnitStart` は任意 boolean で、既定は false です。true の場合だけ報告に保存します。旧データには開始点の情報がなく、欠落を過去の起点ではなかった証拠にはできません。フラグ付き報告も保持上限の対象です。

```yaml
version: 2
current:
  statusLine: "レビュー中：CIテスト待ち"
  reportedAt: 1735689600000
history:
  - statusLine: "調査中：失敗を再現"
    reportedAt: 1735689500000
    workUnitStart: true
```

一覧ツールは `statusLine` / `reportedAt` に加え、`statusLineHistory` として保存済みの履歴も返します。`session.observe` はフラグを含む保存値を返しますが、statusLine の表示は変わりません。旧 version 1 ファイルは読み取り時に `current` として扱い、次の報告時に version 2 へ移行します。旧版が新しい version 2 ファイルを再保存すると、未知フィールドの `workUnitStart` は失われます。異なる `conductorAgentId` は同じ Issue を扱っていても別々のファイルです。

`open-questions.yaml` は OpenQuestionRegistry 全体のスナップショットです。質問の登録・回答後と終了時に atomic rename で保存します。YAML の形は次のとおりです。

```yaml
version: 1
sequence: 3
openQuestions:
  - id: inq-1
    question: "Which release approach?"
    responseType: choice
    status: answered
    source: conductor
    askedAt: 1735689600000
    choices:
      - id: staging
        label: Staging
    answer: "Ship to staging first."
    answeredAt: 1735689700000
    answeredBy: operator
    selectedChoice: staging
```

`responseType` は `yes_no` / `text` / `choice`、`status` は `open` / `answered`、`source` は `conductor` / `max_turns` です。`context`、選択肢、回答時刻、回答者、yes/no の `assent` / permission 関連時の `approved` などは該当する場合に保存します。`sequence` は次に割り当てる `inq-N` ID を復元するために使います。

`--continue` は同じ Issue の候補から `close` / `abort` を優先し、`exit` は候補から除外します。優先候補が複数ある場合は `updatedAt` が新しいものを選びます。候補がなければ `exit` 以外から最新を選びます。旧 SessionResumeStore は `lifecycle` の `closed→close`、`interrupted→abort`、`exited→exit` を読み替えます。`--resume` / `--continue` の復元時は、canonical slug の YAML があれば質問一覧と sequence にその内容を使います。YAML がない場合に限り、同じ canonical slug の SessionResumeStore に保存された `openQuestions` / `sequence` から復元し、YAML を作成します。既存 YAML の読み取りまたは schema 検証に失敗した場合は resume を中止し、古い可能性がある SessionResumeStore 内の質問一覧へ黙って切り替えません。path-hash や project-local Store / YAML はこの復元経路には含まれません。

Issue の Cursor session は、compiled prompt の bootstrap 完了状態を SessionResumeStore の `cursorBootstrapComplete`（boolean）に記録します。値は prompt や event 本文を含まない文脈メタデータです。`false` の状態で `--continue` した場合、失敗した send を復元せず、workflow selector が次に選んだ新しい event に compiled prompt を添えて送ります。古い Store でこの field が欠落している場合は `unknown` とし、旧版では bootstrap の成否にかかわらず記録され得た `cursorBootstrapRunId` から結果を推定しません。対話 TTY では `/recovery bootstrap assume-complete` または `/recovery bootstrap assume-incomplete` の判断が SessionResumeStore に保存されるまで event dispatch を止めます。前者は prompt を追加送信しないため文脈が欠ける可能性を残し、後者は失敗 input を再送せず次の新しい event に prompt を添えるため provider transcript で prompt が重複する可能性を残します。判断を入力できる対話 TTY がなければ `--continue` は backend resume 前に案内付きで停止します。保存した判断は boolean として次回再開にも引き継ぎます。

`harnessPhase` は harness が最後に保存した位相です。conductor send または worker prompt の in-flight があれば `running`、両方が idle の状態を 250ms 保つと `idle` を保存します。開始時は即時に `running` を flush し、短い作業の間に phase が頻繁に揺れないよう `idle` のみ debounce します。`close` / `abort` / `exit` は teardown 完了後に最終 flush し、terminal phase は後続 flush で上書きしません。通常の非TTY終了は旧 `unknown` 相当として `harnessPhase` / `modifiedAt` を持たず、`lifecycle: unknown` を記録します。新旧クライアントの移行中は JSON に `lifecycle` も書き続け、teardown 区分は `closed` / `exited` / `interrupted` / `unknown` の従来値を保ちます。旧形式の `lifecycle` は `closed→close`、`exited→exit`、`interrupted→abort` と読み替え、`unknown` は位相不明として扱います。

`modifiedAt` は SessionResumeStore を harness が保存するたびに更新し、同じ書き込みの `updatedAt` と同じ Unix ms にします。これにより resume 用状態の flush と phase 遷移の鮮度を表します。`session-state.yaml` の `reportedAt` は conductor が operator 向け statusLine を報告した時刻であり、別の情報です。SessionResumeStore の `modifiedAt` / `updatedAt` は `/close`・`/exit`・signal teardown の最終 flush でも揃います。operator-agent の一覧は watch pool の直近10秒以内の観測を再利用し、それ以外は記録された socket path に UDS probe を行います。`live.checkedAt < persisted.modifiedAt` の古い観測は保存phaseとの整合判定に使わず、`coherence: insufficient_data` とします。同じ時刻か新しい観測なら現在のphaseとの判定に使い、terminal phaseと `reachable` は `conflict` です。watch で `running` / `idle` の接続失敗が30秒続く場合も `coherence: conflict`、30秒未満またはlive未観測なら `insufficient_data` とします。通常一覧の `unknown` は未確認を意味し、停止中とは限りません。

| | SessionSummary（終了 JSON） | SessionResumeStore / session YAML |
|--|---------------------------|---------|
| **目的** | 1 回の実行結果の報告 | セッション再開用の harness 状態 |
| **タイミング** | プロセス終了時に 1 回 | 状態変化時に best-effort flush + 終了時 |
| **会話本文** | 載せない（worker 応答の要約のみ） | 載せない |
| **open question** | 終了時の一覧スナップショット | YAML が正本。移行中は SessionResumeStore にも同じ一覧を保存 |
| **operator 状態** | 載せない | `session-state.yaml` に最新 statusLine と上限付き履歴、SessionResumeStore に `harnessPhase` / `modifiedAt` と互換用 `lifecycle` を保存 |
| **worker session** | 載せない | `acpSessionId` を保持 |
| **tool-call snapshot** | 載せない | 別ファイル `.tool-calls` に保持（TTL / サイズ上限あり） |

稼働中 harness の UDS method `session.conductor_messages.list` は、bootstrap send を除く成功応答と対応する formatted inbound を最大 100 件、プロセスメモリ内だけに保持します。Cursor の初回 bootstrap が未完了のまま後続 dispatch へ進む場合、実際の send には compiled prompt を付けますが、この local projection には event text だけを記録します。停止後は参照できません。operator-agent tool の `list_conductor_messages` は provider session history から user inbound / final assistant response を再構成し、稼働中・停止後とも直近100件を返します。Cursor では compiled prompt を添えた実際の user turn が inbound に含まれる場合があります。Pi は active branch と entry ID、Cursor は local run history を使い、provider store の retention / deletion を保証しません。最後の応答だけを返す `session.last_conductor_message.get` / `get_last_conductor_message` は従来どおりの単独 projection です。

tool-call history は SessionResumeStore とは別に読み書きし、履歴ファイルの欠損や破損で resume を妨げません。
保持期限・上限・プライバシー上の扱いは [harness-events.md](harness-events.md) を参照してください。
詳細は [ADR 0011](adr/0011-session-sidecar-resume.md)、[ADR 0032](adr/0032-tool-call-snapshot-history.md)、[ADR 0039](adr/0039-session-resume-state-and-operator-projection.md)、
[operator-input.md](operator-input.md) の post-loop / 終了動作を参照してください。SessionResumeStore JSON のスキーマと他の復元状態は ADR 0011 を参照してください。

---

## 5. SDK / ACP の会話ログ

| 主体 | 正本 | harness が載せるもの |
|------|------|---------------------|
| conductor（SDK） | SDK store（`agentId`） | `conductor.send` の status / 末尾 result のみ |
| worker（ACP） | ACP セッション | `worker.round` のメタデータ（name, stopReason, path）。**応答全文は対話 stdout に出さない** |

オペレータが読むべき conductor 発話は、成功応答に限り DisplaySink → string backend
（内部で `createDialogueSink`）経由。`conductor.send` の error は conductor 発話では
ないため、この経路を通らず harness チャネルに出す。worker の `responseText` は終了 JSON
の `workerResponses` に載るが、TTY セッション中の会話 UI には混ぜない。

### worker 子プロセスの stdio

`spawnAcpProcess`（`packages/core/src/acp/acp-process.ts`）は worker の `agent acp` を子プロセスとして起動する。

| fd | 扱い | 理由 |
|----|------|------|
| stdin | pipe → ACP プロトコル | harness が JSON-RPC を書き込む |
| stdout | pipe → AcpClient / JsonRpcPeer | ACP プロトコル専用。対話 stdout には出さない |
| stderr | **pipe → capture** | 子の警告（例: `shell-parser`）を TTY の `operator>` 行に混ぜない |

stderr は行バッファで読み、`SessionLogger` の `worker.process.stderr` として sink へ配信する。CLI の HarnessSink は `[harness] worker.stderr name=…` を **stderr** に出す（対話 stdout には出さない）。

stdout へのプロトコル外出力は JsonRpc 層でパース失敗として検知される。現状は stderr capture を優先し、stdout 漏れの二重読みは行わない。

ACP の writable pipe が `EPIPE` / `ECONNRESET` などで切断された場合、JsonRpc 層は write error を harness の未処理例外に漏らさず、進行中の JSON-RPC request を失敗させる。`session/request_permission` の返信中に切断された場合も同じ worker ラウンドが失敗し、`worker.failed` 経由で pending permission を deny して harness 側の待機状態を解消する。

readable pipe の `end/error` は writable pipe の切断とは分離して扱う。readable 側で応答待ちの request は失敗するが、writable が利用可能な間は既に受信した agent request への `respond`（permission の deny を含む）を継続できる。readable 切断後に新しい request は開始しない。

conductor（SDK）子プロセスの stdio は本 Issue のスコープ外（follow-up）。

---

## 6. カスタム sink

`SessionLogSink = (event: SessionLogEvent) => void` を `subscribe()` で追加できる。

用途例:

- 構造化ログ（JSON Lines）をファイルへ
- CI で harness のみ収集し stdout は JSON だけパース
- 将来の Web UI へのイベントストリーム

レガシー API（`onSendComplete`, `onWorkerDispatched`, `onWorkerFailed`）は内部で同じイベントから呼ばれる。新規コードは `SessionLogger.subscribe` を推奨。

---

## 7. 関連コード

| パス | 内容 |
|------|------|
| `packages/core/src/conductor/session/session-logger.ts` | `SessionLogger`, 型定義 |
| `packages/core/src/representation/session-log-representation.ts` | operator 向け SessionLogEvent renderer registry |
| `packages/core/src/acp/acp-process.ts` | worker 子プロセス spawn・stderr capture |
| `packages/core/src/conductor/conductor-session.ts` | `emit` 配線、`snapshot()` で終了 |
| `packages/cli/src/session-sinks.ts` | Harness / Observation / Dialogue sink |
| `packages/cli/src/display/` | 表示 state・reducer・DisplaySink |
| `packages/cli/src/format-session-summary.ts` | 終了 JSON / テキスト整形 |
| `packages/cli/src/resolve-summary-format.ts` | `--summary-format` 解決 |
| `packages/cli/src/issue-command.ts` | sink 購読と interactive 判定 |

テスト: `session-logger.test.ts`, `session-sinks.test.ts`, `session-display-reducer.test.ts`, `select-session-display-backend.test.ts`, `acp-process.test.ts`

operator-agent の scheduling イベントと統計の保存先、欠落や期間境界の扱いは [session metrics](session-metrics.md#9-operator-agent-の-scheduling) を参照してください。
