# @agents-ensemble/operator-agent

## 0.9.18

### Patch Changes

- Updated dependencies [5b25918]
- Updated dependencies [3cdcc54]
  - @agents-ensemble/core@0.32.1

## 0.9.17

### Patch Changes

- fbd5a09: 起動時の project root ごとに信頼判断を保存し、未確認または拒否した project の設定・resource の自動読み込みを抑止する。状態の確認・許可・拒否・リセットと、builtin Pi worker への判断の伝播に対応する。
- Updated dependencies [fbd5a09]
- Updated dependencies [f55ca08]
  - @agents-ensemble/core@0.32.0

## 0.9.16

### Patch Changes

- Updated dependencies [bc3b5eb]
- Updated dependencies [08b87de]
- Updated dependencies [8e6ae4f]
- Updated dependencies [9d13b66]
- Updated dependencies [fdb6118]
- Updated dependencies [721ae95]
- Updated dependencies [5a9b75d]
- Updated dependencies [8bad66a]
- Updated dependencies [c5f4314]
- Updated dependencies [ccaf055]
- Updated dependencies [62c6515]
- Updated dependencies [af1f9ee]
- Updated dependencies [83f5a3c]
- Updated dependencies [8e3ccd3]
- Updated dependencies [e0c3ac2]
- Updated dependencies [15ed87b]
  - @agents-ensemble/core@0.31.0

## 0.9.15

### Patch Changes

- 326b32e: Pi の要約入力で、tool result 一件の本文を既定 2,000 推定 tokens に制限する `toolResultTruncateTokens` を追加しました。さらにモデル窓を超える巨大な通常テキストを送信コピーだけで短縮し、省略と原文の回復方法を明示します。構造化引数や固定部分などで収まらない場合は送信前に停止し、候補のない空 checkpoint の採用を避けます。transcript の原文と Pi 標準への委譲は維持します。
- Updated dependencies [522a6b5]
- Updated dependencies [326b32e]
  - @agents-ensemble/core@0.30.2

## 0.9.14

### Patch Changes

- Updated dependencies [9233a3b]
- Updated dependencies [f4aab61]
- Updated dependencies [ad299be]
  - @agents-ensemble/core@0.30.1

## 0.9.13

### Patch Changes

- 6c7f64b: conductor の再接続後は保持した元の入力を再試行し、二重停止となっていた `/recovery continue` と関連 API を削除する。`/recovery list`・`show`・`clear` は引き続き利用できる。
- Updated dependencies [6c7f64b]
- Updated dependencies [bce7a76]
- Updated dependencies [cf6286a]
  - @agents-ensemble/core@0.30.0

## 0.9.12

### Patch Changes

- Updated dependencies [d1ec1dc]
  - @agents-ensemble/core@0.29.12

## 0.9.11

### Patch Changes

- Updated dependencies [f2048ab]
  - @agents-ensemble/core@0.29.11

## 0.9.10

### Patch Changes

- 9bb9cc9: Pi conductor と operator-agent で、compaction の発動ラインと直近の保持量を token 数で設定できるようにします。
- Updated dependencies [9bb9cc9]
- Updated dependencies [06d1dfe]
  - @agents-ensemble/core@0.29.10

## 0.9.9

### Patch Changes

- Updated dependencies [b6fef37]
- Updated dependencies [8a91bb3]
- Updated dependencies [0c91e23]
  - @agents-ensemble/core@0.29.9

## 0.9.8

### Patch Changes

- Updated dependencies [e1b6e44]
  - @agents-ensemble/core@0.29.8

## 0.9.7

### Patch Changes

- Updated dependencies [695a8c2]
  - @agents-ensemble/core@0.29.7

## 0.9.6

### Patch Changes

- 779f32e: Pi backend の conductor と operator-agent が、選択した MCP server に接続できない場合も warning を出して動作を続けるようにしました。設定エラーは引き続き起動時に報告します。
- Updated dependencies [779f32e]
  - @agents-ensemble/core@0.29.6

## 0.9.5

### Patch Changes

- Updated dependencies [4e4e6f1]
  - @agents-ensemble/core@0.29.5

## 0.9.4

### Patch Changes

- Updated dependencies [85bb54a]
- Updated dependencies [2816230]
  - @agents-ensemble/core@0.29.4

## 0.9.3

### Patch Changes

- Updated dependencies [cca2209]
- Updated dependencies [7ec3fd6]
  - @agents-ensemble/core@0.29.3

## 0.9.2

### Patch Changes

- 20dce5a: Align Pi compaction checkpoints with the cut boundary, carry forward prior summaries, and add configurable work references and diagnostics.
- Updated dependencies [20dce5a]
- Updated dependencies [01df60d]
  - @agents-ensemble/core@0.29.2

## 0.9.1

### Patch Changes

- 82dc002: Increase work-state compaction budgets and allow per-stage output limits to be configured.
- 73a3f10: Pi の履歴抽出と work-state compaction のモデルを設定できるようにします。抽出ツールの `model` 引数を削除し、旧 `chunkedCompaction` 設定は `compaction` への移行を要求します。
- 0b4aca4: Pi の compaction で生成段が失敗しても、可能な途中結果と原文確認の案内を checkpoint に残して処理を完了します。不完全な checkpoint は活動ログで分かるようにします。
- 6bca2c1: Compaction の各段に出力目標を伝え、目標を超えた場合は直前の結果を踏まえて再生成します。再生成が目標に届かない場合も、最後の採用可能な候補と先行段を不完全 checkpoint に残し、回復を案内します。試行ごとの計測値・計測元と採用候補をログに表示します。
- 6093e6e: Windows で workspace の path が長い場合も、workspace lock の SQLite DB を開いて maintenance やファイル操作を行えるようにします。
- Updated dependencies [82dc002]
- Updated dependencies [d7da4c6]
- Updated dependencies [04a5b5d]
- Updated dependencies [29da8d0]
- Updated dependencies [47fe163]
- Updated dependencies [73a3f10]
- Updated dependencies [0b4aca4]
- Updated dependencies [4ad153e]
- Updated dependencies [b2c52e3]
- Updated dependencies [09646e2]
- Updated dependencies [3bbd773]
- Updated dependencies [6bca2c1]
  - @agents-ensemble/core@0.29.1

## 0.9.0

### Minor Changes

- 9e2732e: Pi conductor と operator-agent の compaction を、直近の履歴を保持する 3 段階の work-state 更新に変更します。旧 `chunkTokens` は互換性のため受理しますが適用されないため、設定から削除してください。`enabled: false` は Pi 標準の compaction を使います。段ごとの推定・provider usage を診断表示します。

### Patch Changes

- e10b080: 失敗を観測した時点の retry 期限を保存・再照合・再起動後も共有し、保存待ちによる期限のずれを解消します。
- Updated dependencies [210cec2]
- Updated dependencies [2600cf0]
- Updated dependencies [1816ee1]
- Updated dependencies [0709177]
- Updated dependencies [2250b14]
- Updated dependencies [8680be1]
- Updated dependencies [c420a1f]
- Updated dependencies [d548ac8]
- Updated dependencies [5961b38]
- Updated dependencies [b2a2050]
- Updated dependencies [de73207]
- Updated dependencies [d4327d3]
- Updated dependencies [9e2732e]
  - @agents-ensemble/core@0.29.0

## 0.8.8

### Patch Changes

- 3a326d4: Record an operator-specific local send-start marker immediately before invoking the agent, while retaining the existing unknown-outcome and recovery boundaries.
- Updated dependencies [c2654b1]
- Updated dependencies [4fe4539]
- Updated dependencies [4d244e1]
- Updated dependencies [3a326d4]
- Updated dependencies [00c5689]
- Updated dependencies [6ff8a53]
- Updated dependencies [e16cbfc]
- Updated dependencies [abc7710]
- Updated dependencies [4fc39b8]
- Updated dependencies [a5229ea]
  - @agents-ensemble/core@0.28.0

## 0.8.7

### Patch Changes

- 6ce351c: conductor transition core の入出力を検証し、`undefined`、`-0` と object prototype などを保持する専用 wire codec を追加した。許容値は通常経路で元の参照と挙動を維持する。

  互換性への影響: conductor dispatch payload の型が制限され、従来は型上通った `unknown` や関数等は利用前の絞り込みが必要になる。非有限数、循環、Proxy、accessor や特殊 prototype 等の表現不能な値は、暗黙に欠落・変換されず境界で拒否される。operator-agent は送信開始時の拒否で予約を解放し、未送信イベントを保持する。

- Updated dependencies [a04968d]
- Updated dependencies [1dda516]
- Updated dependencies [f78c9dc]
- Updated dependencies [6ce351c]
  - @agents-ensemble/core@0.27.0

## 0.8.6

### Patch Changes

- Updated dependencies [99ed26a]
- Updated dependencies [eda401f]
  - @agents-ensemble/core@0.26.0

## 0.8.5

### Patch Changes

- Updated dependencies [f47ee6f]
- Updated dependencies [f32b6fa]
  - @agents-ensemble/core@0.25.5

## 0.8.4

### Patch Changes

- 2f30f10: Pi conductor と operator-agent の大きな compaction 要約を、設定可能な token 予算で逐次分割できるようにしました。
- dc8e02e: Pi conductor の compaction 前入力規模と、共通イベントで取得できる結果・成功時 usage を活動ログに記録します。
- 431b77c: Pi の agentDir に MCP のログと OAuth 認証情報を保存し、HOME による設定 path の解決を揃えます。
- Updated dependencies [bb044d5]
- Updated dependencies [10bacb3]
- Updated dependencies [8307124]
- Updated dependencies [2f30f10]
- Updated dependencies [dc8e02e]
- Updated dependencies [431b77c]
- Updated dependencies [c7ac53b]
  - @agents-ensemble/core@0.25.4

## 0.8.3

### Patch Changes

- 2046265: `operator-agent --config` と同じ config namespace を使う管理コマンドを追加します。既定 config の保存先互換性を保ちながら、別 config の workspace・watch・scheduling state を分離します。
- 6319b03: operator-agent の IME カーソルを、表示中の harness status 行を含めた入力欄の位置に合わせます。
- Updated dependencies [c722e1e]
- Updated dependencies [18b5be4]
  - @agents-ensemble/core@0.25.3

## 0.8.2

### Patch Changes

- Updated dependencies [a1953a8]
- Updated dependencies [db7fc0d]
- Updated dependencies [eecff94]
  - @agents-ensemble/core@0.25.2

## 0.8.1

### Patch Changes

- Updated dependencies [2e955c5]
- Updated dependencies [0d04485]
  - @agents-ensemble/core@0.25.1

## 0.8.0

### Minor Changes

- 559cb99: operator-agent の runner と内部モジュール、テストを責務ごとに整理しました。

### Patch Changes

- c6d42cc: Refactor watch observation and tool factories into internal modules.
- cc40fd0: Refactor watch state persistence and locking into an internal store.
- a031efd: Record operator scheduling events and expose read-only scheduling statistics.
- 7d3e990: watch-pool の型定義を整理し、型だけを利用するモジュールの依存を分離します。
- 10bae92: dispatch の時刻とタイマーを差し替え可能にし、既定では従来どおり実時間を使用します。
- 9106fb7: 表示中の harness 状態を更新し、conductor の compaction と retry を観測できるようにする。
- fbda69a: operator-agent の共通処理と watch state path の重複を整理しました。既存の動作と公開 API は維持しています。
- 64d1d09: Refactor watch report and state logic into internal modules.
- dbd179b: watch pool の内部処理とテストを責務ごとに整理しました。
- Updated dependencies [3a0d819]
- Updated dependencies [8d1f0e6]
- Updated dependencies [559601b]
- Updated dependencies [9f13880]
- Updated dependencies [a031efd]
- Updated dependencies [ee24180]
- Updated dependencies [4a65c18]
- Updated dependencies [22ea40c]
- Updated dependencies [9106fb7]
- Updated dependencies [131237f]
- Updated dependencies [89d6b1a]
- Updated dependencies [7c7d0f8]
  - @agents-ensemble/core@0.25.0

## 0.7.2

### Patch Changes

- Updated dependencies [a4d58df]
- Updated dependencies [38e7993]
- Updated dependencies [9f8999e]
  - @agents-ensemble/core@0.24.2

## 0.7.1

### Patch Changes

- 73c2e20: Pi を 1.5.2 に更新し、出力上限からの回復時に tool result が孤立して会話を続けられなくなる問題を修正します。Pi の要件に合わせ、Node.js の最低バージョンを 22.19.0 に引き上げます。従来の公開要件は core が 22.0 以上、CLI / operator-agent が 22.13 以上でした。22.19 未満を使用している場合は Node.js を更新してください。
- 43cd568: Serialize cooperating operator workspace operations and provide a maintenance command for interrupted moves.
- Updated dependencies [73c2e20]
  - @agents-ensemble/core@0.24.1

## 0.7.0

### Minor Changes

- 68acfc0: Pi operator-agent の compaction の開始と結果を活動ログに表示する。
- 027936d: Automatically discover live sessions and let the operator agent request queued reports while controlling automatic delivery with configurable weights.
- c4278cd: Add workspace listing, file moving, and deletion tools for operator agents.

### Patch Changes

- f960533: Show Pi provider and summarization retry activity in operator-agent.
- 7828080: operator-agent の入力欄に現在の処理状態と経過時間を表示します。
- 75f3fb8: operator-agent のシステムプロンプトを整理しました。tool の使い方は各 tool の description に任せ、プロンプトには役割（user / operator / conductor / worker と、ensemble harness / operator harness）、情報の流れ、判断の原則だけを書きます。
- Updated dependencies [68acfc0]
- Updated dependencies [f960533]
- Updated dependencies [7525904]
- Updated dependencies [7828080]
- Updated dependencies [325ccd0]
  - @agents-ensemble/core@0.24.0

## 0.6.3

### Patch Changes

- 824dbc8: Add keyword search and Issue-grouped pagination to operator session listings.
- ebaf4ca: 一覧で harness のライブ接続を確認し、接続状態・保存 phase・Open Question・報告時刻で絞り込めるようにする。
- ad1b5f8: Load profile workspace AGENTS.md as operator-agent instructions on startup and resume.
- 1e4140b: Expose conservative live harness work status in operator session listings.
- Updated dependencies [ebaf4ca]
- Updated dependencies [1e4140b]
  - @agents-ensemble/core@0.23.3

## 0.6.2

### Patch Changes

- 5a0ab61: Add session report batching, priority scheduling, persisted retry batches, and focus controls.
- f4385f0: Fix operator-agent terminal activity visibility and IME cursor positioning.
- 84bc071: Add evidence-based idle and stale-running session check candidates.
- 2588712: Allow operator messages to prepare or reuse a persistent conductor message listener before sending.
- 83b45f7: Fix session report batching so reports already in the local queue while the state lock is contested join the batch before its durable freeze.
  - @agents-ensemble/core@0.23.2

## 0.6.1

### Patch Changes

- 13b3576: Add repository-scoped run discovery and watch management to operator-agent, with timestamped per-run summaries and bounded GitHub pull-request details.
- 7cad569: Replace the operator-agent readline prompt with a fixed-bottom multiline TUI.
- Updated dependencies [372f42a]
- Updated dependencies [13b3576]
  - @agents-ensemble/core@0.23.1

## 0.6.0

### Minor Changes

- feedf32: Allow operator-agent profiles to explicitly select MCP servers from the user MCP config.

### Patch Changes

- c7ae0ef: `session workers messages` で Cursor Agent CLI が保存した ACP transcript を読み取れるようになりました。
- bfee2d4: Batch related watch reports without losing event order, recover pending reports in active peers, retry completed-report acknowledgements without replaying the conductor turn, and preserve unresolved watch state for safe recovery.
- Updated dependencies [c7ae0ef]
- Updated dependencies [feedf32]
- Updated dependencies [9f7fe53]
  - @agents-ensemble/core@0.23.0

## 0.5.0

### Minor Changes

- 30a07c0: operator-agent を専用 profile と global conversation に分離し、user session の repository scope とページングを追加します。Issue session data と旧 watch state は保全を確認できる read fallback と copy-only migration を使います。
- 9acad5f: Retire legacy Issue-session read fallbacks and stale repoKey-based operator-agent path helpers, keep public session path helpers canonical-only, and document the explicit copy-only migration workflow.
- 876e215: Add live remote close and exit controls for Issue sessions through the operator-agent.

### Patch Changes

- 9f5864d: Add profile-scoped workspace file tools with path containment and size limits.
- 1d92b67: Conductor send の失敗後に operator-authored input を TTY で確認できるようにし、両 workflow の dispatch lifecycle と再送境界を共通化します。
- 22d4f2f: Store Issue session state under canonical GitHub slugs and preserve legacy data as read-only resume fallbacks.
- 0d8f7f5: Expose saved Issue run history and worker transcripts in operator-agent with explicit run selection.
- b54a7e7: Resolve Pi conductor history from the repository-scoped user session directory while preserving the conductor cwd and legacy fallback.
- Updated dependencies [30a07c0]
- Updated dependencies [a161f16]
- Updated dependencies [2b1a160]
- Updated dependencies [10a39b6]
- Updated dependencies [feac6a4]
- Updated dependencies [5f7d35c]
- Updated dependencies [b3b7f40]
- Updated dependencies [c2e039e]
- Updated dependencies [1d92b67]
- Updated dependencies [b86cabc]
- Updated dependencies [9acad5f]
- Updated dependencies [9813d57]
- Updated dependencies [876e215]
- Updated dependencies [568746a]
- Updated dependencies [28b94c9]
- Updated dependencies [22d4f2f]
- Updated dependencies [0d8f7f5]
- Updated dependencies [b54a7e7]
  - @agents-ensemble/core@0.22.0

## 0.4.7

### Patch Changes

- 93378b2: Add read-only saved-session path discovery and `ensemble session list`, `show`, and `messages` commands.
- Updated dependencies [93378b2]
- Updated dependencies [85dba07]
- Updated dependencies [870b7ff]
- Updated dependencies [50312e7]
- Updated dependencies [14ccd1d]
- Updated dependencies [13f137f]
  - @agents-ensemble/core@0.21.0

## 0.4.6

### Patch Changes

- @agents-ensemble/core@0.20.0

## 0.4.5

### Patch Changes

- 02744e3: conductor.reasoning を設定・実行時に解決し、Pi / Cursor backend の対応状況に応じて適用または fail fast する機能を追加します。operator-agent にも共通の config / 環境変数を適用します。
- Updated dependencies [76ca1ec]
- Updated dependencies [02744e3]
- Updated dependencies [44aec4a]
- Updated dependencies [031392d]
- Updated dependencies [11244d9]
- Updated dependencies [8043c1b]
- Updated dependencies [a8e1c32]
- Updated dependencies [f1966ef]
  - @agents-ensemble/core@0.19.0

## 0.4.4

### Patch Changes

- Updated dependencies [f22a92a]
  - @agents-ensemble/core@0.18.0

## 0.4.3

### Patch Changes

- Updated dependencies [75b87d3]
- Updated dependencies [3f3055f]
  - @agents-ensemble/core@0.17.2

## 0.4.2

### Patch Changes

- 3c0c02d: 一括移行で ResumeStore と sidecar を canonical slug 側へ非破壊で複製し、移行済み session では slug を正本として選びます。YAML と operator state も選択 location に沿って読み書きし、重複診断と UDS watch / live tool の経路を保ちます。
- 4ff353f: TTY の operator-agent に応答生成中と tool 開始時の活動表示を追加します。
- Updated dependencies [3c0c02d]
  - @agents-ensemble/core@0.17.1

## 0.4.1

### Patch Changes

- Updated dependencies [26a133c]
- Updated dependencies [5299f44]
  - @agents-ensemble/core@0.17.0

## 0.4.0

### Minor Changes

- 9841ba8: repo 単位のセッション状態、operator-agent 状態、Pi transcript を `~/.ensemble/` 配下へ保存します。旧 project 保存先からの再開・読み取り互換と、`resolveEnsemblePaths` API を追加しました。
- d771eb8: `ensemble issue` と `ensemble operator-agent` で `--config <path>` を指定し、標準 user config を指定ファイルに差し替えて起動できるようにしました。project config は独立した層として引き続き適用され、同じ項目では project 側が優先されます。

  session sidecar には解決済み config の digest を記録し、resume 時に設定変更を検出します。
  worker ACP fingerprint は env の digest のみを保持し、環境変数の値を sidecar に残しません。

- 3bbabef: Build operator-agent conductor message history from saved provider sessions and keep it available after process restarts.
- 3ec2925: Report Open Question answers and disappearance from watched sessions.

### Patch Changes

- f97b815: operator-agent が Pi の認証エラー後に同じ入力を一度再試行し、TTY の `/reconnect` を専用の再接続操作として扱うようになりました。
- f90e0f1: TTY の入力プロンプトと出力チャネルを整理し、対話・harness 状態・運用通知を見分けやすくしました。
- Updated dependencies [f97b815]
- Updated dependencies [9841ba8]
- Updated dependencies [dc3db7b]
- Updated dependencies [d771eb8]
- Updated dependencies [3bbabef]
- Updated dependencies [2462261]
- Updated dependencies [5e92c4c]
  - @agents-ensemble/core@0.16.0

## 0.3.0

### Minor Changes

- 4b0c8aa: 稼働中 harness の conductor 成功応答と対応する inbound を一覧・listen できる API を追加します。
- bff70e9: operator-agent が user との会話中に watch report の dispatch を自動保留し、会話 hold と手動 report hold を独立して管理するようにしました。

### Patch Changes

- 6e0ebd8: `SessionResumeStore` 名の resume API を追加します。旧 sidecar API は deprecation を明記し、1 リリース限り alias として維持します。
- f8af5dd: Persist harness activity phases and project session resume state separately from live connectivity. `--continue` now prefers close/abort sessions and skips exit sessions.
- Updated dependencies [87ccff0]
- Updated dependencies [4b0c8aa]
- Updated dependencies [6e0ebd8]
- Updated dependencies [e798a83]
- Updated dependencies [f8af5dd]
- Updated dependencies [8163ff0]
- Updated dependencies [58a37ce]
  - @agents-ensemble/core@0.15.0

## 0.2.2

### Patch Changes

- Updated dependencies [4f4088f]
  - @agents-ensemble/core@0.14.2

## 0.2.1

### Patch Changes

- 126a304: operator-agent に複数 Issue session の watch pool、報告 batching / hold、live UDS observation と operator.message 連携を追加。
- adf9833: TTY の operator-agent 表示に余白とラベル色を加え、長い応答を読みやすくします。
- 1362632: operator-agent の会話を既定で再開し、`/exit` と `--new` で連続性を切れるようにします。
- 78b2987: Add operator message delivery modes and live UDS message sending.
- 8f21a0e: operator-agent の session watch が新規 open Open Question を検知し、重複を避けて operator へ報告する。
- b187554: 稼働中 session の UDS から最後の conductor 成功応答を取得する API と operator-agent tool を追加します。
- Updated dependencies [126a304]
- Updated dependencies [7a2fdb0]
- Updated dependencies [e5a39d9]
- Updated dependencies [78b2987]
- Updated dependencies [b187554]
- Updated dependencies [6de3ba6]
  - @agents-ensemble/core@0.14.1

## 0.2.0

### Minor Changes

- c3d6c83: 稼働中の Issue harness にセッション単位 UDS control API を追加し、operator-agent から Open Question の一覧取得と回答を行えるようにしました。終了時の dispatch drain は最大 5 秒とし、回答が保存済み・dispatch 未確認の場合は outcome unknown を返し、停止後の再送で二重回答が起きないようにします。
- c4906d7: セッションインスタンスごとの statusLine と上限付き履歴・終了 lifecycle を保存し、operator-agent の一覧取得・絞り込みに対応します。

### Patch Changes

- Updated dependencies [a35de08]
- Updated dependencies [c3d6c83]
- Updated dependencies [c4906d7]
  - @agents-ensemble/core@0.14.0

## 0.1.0

### Minor Changes

- 05168a8: `ensemble operator-agent` と独立した operator-agent package を追加しました。TTY 対話では conductor と同じ backend・model・profile・認証設定を使い、保存済み sidecar を読み取り専用ツールから参照できます。

### Patch Changes

- Updated dependencies [a19ab4a]
- Updated dependencies [05168a8]
- Updated dependencies [993b66e]
- Updated dependencies [55d2729]
- Updated dependencies [5715bc8]
- Updated dependencies [4ef2ec7]
- Updated dependencies [9eb66ba]
- Updated dependencies [c7ab17a]
- Updated dependencies [e24cb1b]
  - @agents-ensemble/core@0.13.0
