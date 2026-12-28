# @agents-ensemble/cli

## 0.32.1

### Patch Changes

- 5b25918: js-yaml を 4.1.0 から 5.6.1 に更新しました。config・profile の YAML では merge key（`<<`）が展開されなくなるため、使っている場合は必要な値を明示的に書いてください。タグなしのタイムスタンプ形式の値は文字列として読み込まれ、複雑な mapping key や `!!set` などの明示タグは拒否される場合があります。詳しくは [設定の YAML 互換性](https://github.com/otolab/agents-ensemble/blob/main/docs/config.md#yaml-の互換性) を参照してください。
- 3cdcc54: tier 付きモデルの worker コストをベース単価で推定し、TUI に `*` を付けて表示する。tier 単価は適用せず、cache write があるラウンドは引き続き推定しない。
- Updated dependencies [5b25918]
- Updated dependencies [3cdcc54]
  - @agents-ensemble/core@0.32.1
  - @agents-ensemble/operator-agent@0.9.18

## 0.32.0

### Minor Changes

- 51a0805: `ensemble doctor check` の実効確認を拡充しました。judge モデルが worker の registry で実際に引けるかの確認、空テンプレートの judge 設定の検出、config 読み込み警告の分類表示、agentDir の解決根拠と経路別実効値の表示、Node / pnpm バージョンと対象ディレクトリの stat 確認、cached auth の権限確認（stat のみ）を追加します。設定された Pi の `!command` 参照は既定で実際に起動して応答を確認します（値は表示しません）。実行させたくない場合は `--no-exec` でこのチェックだけを無効化できます。spawn スモークと LLM 実行は行いません。
- fbd5a09: 起動時の project root ごとに信頼判断を保存し、未確認または拒否した project の設定・resource の自動読み込みを抑止する。状態の確認・許可・拒否・リセットと、builtin Pi worker への判断の伝播に対応する。
- f55ca08: Pi の `ensemble auth status` で provider の設定有無とローカルのモデル定義有無を一覧し、認証受付は未確認であることを明示します。

### Patch Changes

- Updated dependencies [fbd5a09]
- Updated dependencies [f55ca08]
  - @agents-ensemble/core@0.32.0
  - @agents-ensemble/operator-agent@0.9.17

## 0.31.0

### Minor Changes

- 8e6ae4f: Pi conductor が user root の `models-store.json` を最下層に読み取り、user / project の `models.json` とモデル ID 単位でマージするようになりました。書かれた項目だけが上書きされ、残りは下位層から引き継がれます。`modelOverrides` も効くようになります。
- 9d13b66: TUI の worker 行／conductor 行の `in … / out …` 表示にコストを表示する。単価と token 内訳がそろう場合に推定コスト（`~$…`）を round 時点で固定して表示し、Cursor conductor では round 完了時に取得した実課金スナップショットを `$…` として表示する。`sessionUsage.cost` の定義と終了サマリは変更しない。
- fdb6118: Add a custom Pi provider declaration flow to `ensemble setup`: declare a provider (protocol type `api`, optional `baseUrl`/`name`) in the user `models.json` and log in by API key, without overwriting handwritten entries.
- 721ae95: Separate Pi setup, authentication, and model management. Setup offers cached and built-in providers, while `models select`, `remove`, and `sync` manage user model settings and the Pi store. `models sync` now manually triggers the usual Pi store refresh instead of comparing or importing model definitions, including settings API key and command credentials; refresh may also happen automatically and is not guaranteed to complete immediately. Models commands no longer write project resources.
- 8bad66a: models／models-store の解決を Pi 1.6.1 の `ModelRuntime.create` に統一しました。setup 一覧・conductor 実行時・worker cost 推定が同じ前提では同じ定義集合（provider ＋ id）を得るようになり、`models.json` のみの custom provider も一覧に出るようになります。project 層は Pi 解決の上に定義単位で重ねる形に寄せ、上位定義に無い項目が下位層から引き継がれる挙動は無くなります。worker cost 推定はセッション開始時に解決して固定します。`api` などを別レイヤーの設定に依存する定義は、従来どおりマージ済みの定義で解決されます。
- c5f4314: judge の独自 config を `acp.pi.autoReview`（user 層固定）へ統一し、builtin worker 起動時に env 注入して extension 用 `config.json` より優先する。未設定時は従来の `config.json` フォールバックを維持し、不正な `acp.pi.autoReview` は警告＋ defer（本体起動は止めない）。
- ccaf055: Pi model の user / project 定義を定義単位で合成し、組み込み・store・手書きモデルを同じ runtime で解決します。store-only custom provider は保存 credential があり、Pi の availability check を通る場合にモデル一覧へ表示します。provider command は readiness では実行せず、保存 credential command は Pi 標準の availability refresh に従います。形式不正な `models.json` は Pi の schema error を返します。

  破壊的変更: `mergePiModelLayers` の公開 API を削除しました。`hasConductorAuth` / `hasPiConductorAuth` は Promise を返します。

- 62c6515: `--config` を ensemble 本体のトップレベルオプションとして新設し、従来のサブコマンド位置とも両対応にした。`doctor` / `doctor check` / `auth` 系 / `models` 系 / `setup` でも代替 config を読取解決できるよう配線を統一し、両位置に指定がある場合はサブコマンド位置を優先する。`doctor` と `setup` の書込先は標準 user config のままで、`operator-agent` 系の `--config` の意味は変えていない。

### Patch Changes

- af1f9ee: Pi dependencies (`pi-agent-core`, `pi-ai`, `pi-codemode`, `pi-coding-agent`) を 1.6.1 から 1.11.0 へ上げました。UA 版ゲート付き catalog で ember-1.1 系が解決できるようになります。Pi 1.7.0 で削除された install telemetry 設定を headless 設定の定義と文書から取り除き、推奨版の表示とドキュメントを 1.11.0 へ追随させています。
- 15ed87b: `ensemble run` で brief の省略と初期メッセージの直接指定に対応し、run 専用の既定 profile を設定できるようにする。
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
  - @agents-ensemble/operator-agent@0.9.16

## 0.30.2

### Patch Changes

- Updated dependencies [522a6b5]
- Updated dependencies [326b32e]
  - @agents-ensemble/core@0.30.2
  - @agents-ensemble/operator-agent@0.9.15

## 0.30.1

### Patch Changes

- 9233a3b: Count completed autonomous turns and gracefully close non-TUI sessions at finite limits, reporting unconfirmed stops and retained input locations without their contents.
- ad299be: `ensemble run --worktree isolated` で worker を専用 worktree に隔離できるようにします。既定の動作は変わりません。
- Updated dependencies [9233a3b]
- Updated dependencies [f4aab61]
- Updated dependencies [ad299be]
  - @agents-ensemble/core@0.30.1
  - @agents-ensemble/operator-agent@0.9.14

## 0.30.0

### Minor Changes

- 6c7f64b: conductor の再接続後は保持した元の入力を再試行し、二重停止となっていた `/recovery continue` と関連 API を削除する。`/recovery list`・`show`・`clear` は引き続き利用できる。

### Patch Changes

- add4b91: Pi の cached-auth で、指定した TTL をキャッシュ再利用の上限として扱い、未指定時は JWT の有効期限を基準にする。
- Updated dependencies [6c7f64b]
- Updated dependencies [bce7a76]
- Updated dependencies [cf6286a]
  - @agents-ensemble/core@0.30.0
  - @agents-ensemble/operator-agent@0.9.13

## 0.29.12

### Patch Changes

- Updated dependencies [d1ec1dc]
  - @agents-ensemble/core@0.29.12
  - @agents-ensemble/operator-agent@0.9.12

## 0.29.11

### Patch Changes

- f2048ab: Workers ペインに conductor の実測 token 累計を表示し、in に報告された cache read / write を含める。
- Updated dependencies [f2048ab]
  - @agents-ensemble/core@0.29.11
  - @agents-ensemble/operator-agent@0.9.11

## 0.29.10

### Patch Changes

- 9bb9cc9: Pi conductor と operator-agent で、compaction の発動ラインと直近の保持量を token 数で設定できるようにします。
- 06d1dfe: Show each worker's recorded ACP input and output token totals in the Workers pane during an issue session.
- Updated dependencies [9bb9cc9]
- Updated dependencies [06d1dfe]
  - @agents-ensemble/core@0.29.10
  - @agents-ensemble/operator-agent@0.9.10

## 0.29.9

### Patch Changes

- Updated dependencies [b6fef37]
- Updated dependencies [8a91bb3]
- Updated dependencies [0c91e23]
  - @agents-ensemble/core@0.29.9
  - @agents-ensemble/operator-agent@0.9.9

## 0.29.8

### Patch Changes

- 8f3b858: TUI の活動ログで open question の回答が observation と operator の二重に表示される問題を修正しました。
- Updated dependencies [e1b6e44]
  - @agents-ensemble/core@0.29.8
  - @agents-ensemble/operator-agent@0.9.8

## 0.29.7

### Patch Changes

- Updated dependencies [695a8c2]
  - @agents-ensemble/core@0.29.7
  - @agents-ensemble/operator-agent@0.9.7

## 0.29.6

### Patch Changes

- Updated dependencies [779f32e]
  - @agents-ensemble/core@0.29.6
  - @agents-ensemble/operator-agent@0.9.6

## 0.29.5

### Patch Changes

- Updated dependencies [4e4e6f1]
  - @agents-ensemble/core@0.29.5
  - @agents-ensemble/operator-agent@0.9.5

## 0.29.4

### Patch Changes

- 2816230: 保存済み Pi worker の model judge 実績を `ensemble session workers judge` で調べられるようにする。
- Updated dependencies [85bb54a]
- Updated dependencies [2816230]
  - @agents-ensemble/core@0.29.4
  - @agents-ensemble/operator-agent@0.9.4

## 0.29.3

### Patch Changes

- Updated dependencies [cca2209]
- Updated dependencies [7ec3fd6]
  - @agents-ensemble/core@0.29.3
  - @agents-ensemble/operator-agent@0.9.3

## 0.29.2

### Patch Changes

- 20dce5a: Align Pi compaction checkpoints with the cut boundary, carry forward prior summaries, and add configurable work references and diagnostics.
- Updated dependencies [20dce5a]
- Updated dependencies [01df60d]
  - @agents-ensemble/core@0.29.2
  - @agents-ensemble/operator-agent@0.9.2

## 0.29.1

### Patch Changes

- d7da4c6: Make workspace session history discoverable and list Pi compaction entry IDs and preceding ranges for transcript inspection. Clarify work-unit message counts.
- 47fe163: Report configured conductor, extraction, compaction, worker mapping, and model-judge selections and known local configuration errors in `ensemble doctor check`, and honor its `--repo-root` option.
- 0b4aca4: Pi の compaction で生成段が失敗しても、可能な途中結果と原文確認の案内を checkpoint に残して処理を完了します。不完全な checkpoint は活動ログで分かるようにします。
- 5ad2afd: Extract the session timeline command action and reorganize its invalid-summary tests to exercise the real reader and formatter in process, retaining representative CLI checks.
- 6bca2c1: Compaction の各段に出力目標を伝え、目標を超えた場合は直前の結果を踏まえて再生成します。再生成が目標に届かない場合も、最後の採用可能な候補と先行段を不完全 checkpoint に残し、回復を案内します。試行ごとの計測値・計測元と採用候補をログに表示します。
- 637568d: Import available model output limits into `models.json` when adding models, and fill missing limits on metadata refresh without overwriting explicit settings.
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
- Updated dependencies [6093e6e]
  - @agents-ensemble/core@0.29.1
  - @agents-ensemble/operator-agent@0.9.1

## 0.29.0

### Minor Changes

- d4327d3: Add CLI access to Pi conductor work units and snapshot transcript ranges, including same-snapshot multi-page output. Reuse the core transcript parsing path while preserving existing session export and messages behavior.
- 9e2732e: Pi conductor と operator-agent の compaction を、直近の履歴を保持する 3 段階の work-state 更新に変更します。旧 `chunkTokens` は互換性のため受理しますが適用されないため、設定から削除してください。`enabled: false` は Pi 標準の compaction を使います。段ごとの推定・provider usage を診断表示します。

### Patch Changes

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
- Updated dependencies [e10b080]
- Updated dependencies [9e2732e]
  - @agents-ensemble/core@0.29.0
  - @agents-ensemble/operator-agent@0.9.0

## 0.28.0

### Patch Changes

- e16cbfc: Record bounded ACP worker process diagnostics for startup failures and unexpected exits. Stderr tails are saved only when explicitly enabled for debugging.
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
  - @agents-ensemble/operator-agent@0.8.8

## 0.27.0

### Patch Changes

- f681b55: TTY（pane / stream）で入力欄に内容がある状態のまま open question が新しく届いても、回答モードへ自動で切り替えず、書きかけの通常メッセージを自由入力として送れるようにしました。質問が無いところへ最初の question が届いたときに入力を自由入力として保持し、質問ペインには新着を表示します。既存の回答先への入力や、質問が既にあるときの追加到着では選択を変えません。選択中の question が消えた場合は、同じ ID が存続していれば回答先を維持し、下書きがあるまま対象が消失したときは自由入力へ退避します。
- 1dda516: 未回答の open question があるときも、TTY（pane / stream）で回答ではない自由入力を通常の `operator.message` として送れるようにしました。Open questions 一覧の末尾に「自由入力（回答しない）」を Shift+↑/↓ の選択対象として加え、選択中は回答候補を出さず、質問を解決せずに送信します。`OperatorInputSubmitOptions` に排他的な `general` を追加し、既存の非解決送信経路を再利用します。非 TTY の単独質問への自動回答は従来どおりです。
- Updated dependencies [a04968d]
- Updated dependencies [1dda516]
- Updated dependencies [f78c9dc]
- Updated dependencies [6ce351c]
  - @agents-ensemble/core@0.27.0
  - @agents-ensemble/operator-agent@0.8.7

## 0.26.0

### Minor Changes

- eda401f: Record Issue session run usage and include a recorded-runs-only token estimate in session exports.

### Patch Changes

- Updated dependencies [99ed26a]
- Updated dependencies [eda401f]
  - @agents-ensemble/core@0.26.0
  - @agents-ensemble/operator-agent@0.8.6

## 0.25.5

### Patch Changes

- Updated dependencies [f47ee6f]
- Updated dependencies [f32b6fa]
  - @agents-ensemble/core@0.25.5
  - @agents-ensemble/operator-agent@0.8.5

## 0.25.4

### Patch Changes

- 44e36b5: `ensemble session list` で保存済み worker failure history の最新概要を確認できるようにし、current ID と失敗記録の ID を区別します。
- bb044d5: worker session の current ID と失敗履歴を分けて保存し、session show とログから旧 ID・失敗理由を追跡できるようにします。
- dc8e02e: Pi conductor の compaction 前入力規模と、共通イベントで取得できる結果・成功時 usage を活動ログに記録します。
- Updated dependencies [bb044d5]
- Updated dependencies [10bacb3]
- Updated dependencies [8307124]
- Updated dependencies [2f30f10]
- Updated dependencies [dc8e02e]
- Updated dependencies [431b77c]
- Updated dependencies [c7ac53b]
  - @agents-ensemble/core@0.25.4
  - @agents-ensemble/operator-agent@0.8.4

## 0.25.3

### Patch Changes

- 2046265: `operator-agent --config` と同じ config namespace を使う管理コマンドを追加します。既定 config の保存先互換性を保ちながら、別 config の workspace・watch・scheduling state を分離します。
- Updated dependencies [2046265]
- Updated dependencies [c722e1e]
- Updated dependencies [6319b03]
- Updated dependencies [18b5be4]
  - @agents-ensemble/operator-agent@0.8.3
  - @agents-ensemble/core@0.25.3

## 0.25.2

### Patch Changes

- db7fc0d: 設計相談役の worker `architect` を置いた team profile `with-architect` を同梱します。`ensemble issue <N> --profile with-architect` で起動できます。architect は conductor から渡された情報をもとに設計上の助言を返し、コードの変更や探索的な調査、判定は行いません。
- Updated dependencies [a1953a8]
- Updated dependencies [db7fc0d]
- Updated dependencies [eecff94]
  - @agents-ensemble/core@0.25.2
  - @agents-ensemble/operator-agent@0.8.2

## 0.25.1

### Patch Changes

- b2c34d6: Align the pane IME cursor with the rendered input caret.
- 54dacdf: Keep conductor elapsed-time updates in the TUI parent so each status redraw also refreshes the operator input cursor.
- Updated dependencies [2e955c5]
- Updated dependencies [0d04485]
  - @agents-ensemble/core@0.25.1
  - @agents-ensemble/operator-agent@0.8.1

## 0.25.0

### Minor Changes

- 8d1f0e6: Add `ensemble run` for workspace-scoped conductor sessions without GitHub Issue context. Persist harness state under `~/.ensemble/workspaces/<slug-key>/`, workspace Notes tools, and `ensemble run list`.
- 7c7d0f8: Add a bundled workspace-research team profile for `ensemble run` and display declared profile modes in `ensemble profiles list`.

### Patch Changes

- 3bef545: Fix the operator input layout when the cursor is at the end of a full-width line.
- 9f13880: Add workspace renaming with recoverable session migration and worker recreation.
- a031efd: Record operator scheduling events and expose read-only scheduling statistics.
- ee24180: Separate Issue-specific prompts from workspace worker prompts, including worker session resume.
- 4a65c18: Prevent concurrent session writers from overwriting each other. Core persistence callers must acquire the appropriate session or resource ownership and pass a write lease.
- 9106fb7: 表示中の harness 状態を更新し、conductor の compaction と retry を観測できるようにする。
- 71d793e: Open questions の本文を Alt+PgUp/PgDn でもスクロールできるようにする。
- 131237f: Track worker session generations, preserve handoff state across recovery, and allow prior transcripts to be inspected.
- 89d6b1a: Add workspace Notes CLI access for operators and run workers, sharing the core Notes store and memo size limit.
- Updated dependencies [3a0d819]
- Updated dependencies [8d1f0e6]
- Updated dependencies [c6d42cc]
- Updated dependencies [559cb99]
- Updated dependencies [559601b]
- Updated dependencies [cc40fd0]
- Updated dependencies [9f13880]
- Updated dependencies [a031efd]
- Updated dependencies [ee24180]
- Updated dependencies [4a65c18]
- Updated dependencies [7d3e990]
- Updated dependencies [10bae92]
- Updated dependencies [22ea40c]
- Updated dependencies [9106fb7]
- Updated dependencies [fbda69a]
- Updated dependencies [64d1d09]
- Updated dependencies [131237f]
- Updated dependencies [dbd179b]
- Updated dependencies [89d6b1a]
- Updated dependencies [7c7d0f8]
  - @agents-ensemble/core@0.25.0
  - @agents-ensemble/operator-agent@0.8.0

## 0.24.2

### Patch Changes

- a4d58df: `implementer-and-reviewer-v2` プロファイルの conductor 向け materials を、進行のフェーズと横断ルールに分けて整理します。引き渡しを独立した章にし、Issue / PR へのまとめ投稿と、open question による引き渡し可否の確認を終了条件に含めます。あわせて、実装中に implementer が conductor へ報告を返す目安を、conductor が初回指示で伝えるよう明記します。共通 materials には、system prompt・共通 materials・役割ごとの materials の正本の分担を追記し、プロファイル内では materials が system prompt より優先されることを明示します。
- Updated dependencies [a4d58df]
- Updated dependencies [38e7993]
- Updated dependencies [9f8999e]
  - @agents-ensemble/core@0.24.2
  - @agents-ensemble/operator-agent@0.7.2

## 0.24.1

### Patch Changes

- 73c2e20: Pi を 1.5.2 に更新し、出力上限からの回復時に tool result が孤立して会話を続けられなくなる問題を修正します。Pi の要件に合わせ、Node.js の最低バージョンを 22.19.0 に引き上げます。従来の公開要件は core が 22.0 以上、CLI / operator-agent が 22.13 以上でした。22.19 未満を使用している場合は Node.js を更新してください。
- 43cd568: Serialize cooperating operator workspace operations and provide a maintenance command for interrupted moves.
- Updated dependencies [73c2e20]
- Updated dependencies [43cd568]
  - @agents-ensemble/core@0.24.1
  - @agents-ensemble/operator-agent@0.7.1

## 0.24.0

### Minor Changes

- 7525904: conductor の MCP server は `conductor.mcp.servers` で明示的に選択するようになりました。`mcp.json` に定義しただけでは起動しません。従来利用していた server は名前を設定してください。

### Patch Changes

- 325ccd0: Open question の回答をコマンドより優先し、Issue セッションの終了・再接続は slash 付きコマンドに限定します。slash なしの close / exit / reconnect は通常メッセージとして送られます。
- Updated dependencies [68acfc0]
- Updated dependencies [f960533]
- Updated dependencies [7525904]
- Updated dependencies [7828080]
- Updated dependencies [75f3fb8]
- Updated dependencies [027936d]
- Updated dependencies [c4278cd]
- Updated dependencies [325ccd0]
  - @agents-ensemble/core@0.24.0
  - @agents-ensemble/operator-agent@0.7.0

## 0.23.3

### Patch Changes

- Updated dependencies [824dbc8]
- Updated dependencies [ebaf4ca]
- Updated dependencies [ad1b5f8]
- Updated dependencies [1e4140b]
  - @agents-ensemble/operator-agent@0.6.3
  - @agents-ensemble/core@0.23.3

## 0.23.2

### Patch Changes

- Updated dependencies [5a0ab61]
- Updated dependencies [f4385f0]
- Updated dependencies [84bc071]
- Updated dependencies [2588712]
- Updated dependencies [83b45f7]
  - @agents-ensemble/operator-agent@0.6.2
  - @agents-ensemble/core@0.23.2

## 0.23.1

### Patch Changes

- 372f42a: Add `ensemble models show` with resolved local Pi model details and JSON output.
- Updated dependencies [372f42a]
- Updated dependencies [13b3576]
- Updated dependencies [7cad569]
  - @agents-ensemble/core@0.23.1
  - @agents-ensemble/operator-agent@0.6.1

## 0.23.0

### Minor Changes

- 2a94481: Add non-interactive `ensemble doctor check` diagnostics with an optional one-turn read-only agent mode.
- c7ae0ef: `session workers messages` で Cursor Agent CLI が保存した ACP transcript を読み取れるようになりました。
- 9f7fe53: Add one-time operator-approved secret input for worker commands.

### Patch Changes

- bfee2d4: Batch related watch reports without losing event order, recover pending reports in active peers, retry completed-report acknowledgements without replaying the conductor turn, and preserve unresolved watch state for safe recovery.
- Updated dependencies [c7ae0ef]
- Updated dependencies [bfee2d4]
- Updated dependencies [feedf32]
- Updated dependencies [9f7fe53]
  - @agents-ensemble/core@0.23.0
  - @agents-ensemble/operator-agent@0.6.0

## 0.22.0

### Minor Changes

- 30a07c0: operator-agent を専用 profile と global conversation に分離し、user session の repository scope とページングを追加します。Issue session data と旧 watch state は保全を確認できる read fallback と copy-only migration を使います。
- 2b1a160: Add an interactive `ensemble setup` wizard for the conductor, with Pi/OpenAI or Cursor selection and existing authentication flows.
- 10a39b6: Make Pi the default conductor backend and resolve its default model from Pi resource settings.
- 5f7d35c: Add Pi command credential registration through `settings.json.apiKeys`.
- c2e039e: Improve Pi OAuth terminal login with copyable URLs, cancellable hidden-code prompts, and provider method selection.
- 1d92b67: Conductor send の失敗後に operator-authored input を TTY で確認できるようにし、両 workflow の dispatch lifecycle と再送境界を共通化します。
- b86cabc: Add explicit API-key login modes for Pi, including secure stdin input, and expose known auth modes in status.
- 9acad5f: Retire legacy Issue-session read fallbacks and stale repoKey-based operator-agent path helpers, keep public session path helpers canonical-only, and document the explicit copy-only migration workflow.
- 9813d57: Discover and resume saved Issue sessions by canonical GitHub repository slug across clones.
- 568746a: Export saved sessions as raw offline-analysis bundles with a manifest and SHA-256 file inventory.
- 28b94c9: 認証済み conductor を使う TTY 対話 configurator `ensemble doctor` を追加する。secret を含まない allowlist の設定確認と、同意後の user config / 明示 opt-in による project config への書き込みに対応する。

### Patch Changes

- 22d4f2f: Store Issue session state under canonical GitHub slugs and preserve legacy data as read-only resume fallbacks.
- 5179242: Allow session timeline to use summaries from another clone of the same GitHub session.
- b54a7e7: Resolve Pi conductor history from the repository-scoped user session directory while preserving the conductor cwd and legacy fallback.
- Updated dependencies [30a07c0]
- Updated dependencies [a161f16]
- Updated dependencies [2b1a160]
- Updated dependencies [10a39b6]
- Updated dependencies [feac6a4]
- Updated dependencies [9f5864d]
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
  - @agents-ensemble/operator-agent@0.5.0

## 0.21.0

### Minor Changes

- 93378b2: Add read-only saved-session path discovery and `ensemble session list`, `show`, and `messages` commands.
- 4a34739: Add `ensemble session timeline` to correlate saved provider history, an optional SessionSummary, and a captured harness log.
- 13f137f: Pi ACP worker の保存 transcript を CLI から読み取れるようにします。

### Patch Changes

- 85dba07: `ensemble session workers messages` が Codex ACP worker のローカル transcript を読み取れるようになりました。
- 14ccd1d: Pi の API key 認証失敗を分類し、失敗 dispatch の内容を TTY で確認できる recovery inbox と、失敗 dispatch を再送しない安全な recovery report を追加します。
- Updated dependencies [93378b2]
- Updated dependencies [85dba07]
- Updated dependencies [870b7ff]
- Updated dependencies [50312e7]
- Updated dependencies [14ccd1d]
- Updated dependencies [13f137f]
  - @agents-ensemble/core@0.21.0
  - @agents-ensemble/operator-agent@0.4.7

## 0.20.0

### Minor Changes

- d8cb433: Import reasoning metadata from Pi model catalogs and add an opt-in metadata refresh for existing models.

### Patch Changes

- 40b0d22: choice 型 open question の選択肢表示を Operator input に集約
  - @agents-ensemble/core@0.20.0
  - @agents-ensemble/operator-agent@0.4.6

## 0.19.0

### Minor Changes

- 02744e3: conductor.reasoning を設定・実行時に解決し、Pi / Cursor backend の対応状況に応じて適用または fail fast する機能を追加します。operator-agent にも共通の config / 環境変数を適用します。

### Patch Changes

- Updated dependencies [76ca1ec]
- Updated dependencies [02744e3]
- Updated dependencies [44aec4a]
- Updated dependencies [031392d]
- Updated dependencies [11244d9]
- Updated dependencies [8043c1b]
- Updated dependencies [a8e1c32]
- Updated dependencies [f1966ef]
  - @agents-ensemble/core@0.19.0
  - @agents-ensemble/operator-agent@0.4.5

## 0.18.0

### Minor Changes

- f22a92a: worker の ACP model catalog で Codex の reasoning effort を指定できるようにする。

### Patch Changes

- Updated dependencies [f22a92a]
  - @agents-ensemble/core@0.18.0
  - @agents-ensemble/operator-agent@0.4.4

## 0.17.2

### Patch Changes

- 2941523: モデルカタログの操作を `models remote`、`diff`、`add` に分け、従来の `sync` を非推奨の互換入口として維持します。モデル追加先は省略時に user 層になります。
- 3f3055f: Show pending operator messages and delivery modes above the TUI input, and log messages when dispatched to the conductor.
- Updated dependencies [75b87d3]
- Updated dependencies [3f3055f]
  - @agents-ensemble/core@0.17.2
  - @agents-ensemble/operator-agent@0.4.3

## 0.17.1

### Patch Changes

- Updated dependencies [3c0c02d]
- Updated dependencies [4ff353f]
  - @agents-ensemble/core@0.17.1
  - @agents-ensemble/operator-agent@0.4.2

## 0.17.0

### Patch Changes

- Updated dependencies [26a133c]
- Updated dependencies [5299f44]
  - @agents-ensemble/core@0.17.0
  - @agents-ensemble/operator-agent@0.4.1

## 0.16.0

### Minor Changes

- 9841ba8: repo 単位のセッション状態、operator-agent 状態、Pi transcript を `~/.ensemble/` 配下へ保存します。旧 project 保存先からの再開・読み取り互換と、`resolveEnsemblePaths` API を追加しました。
- d771eb8: `ensemble issue` と `ensemble operator-agent` で `--config <path>` を指定し、標準 user config を指定ファイルに差し替えて起動できるようにしました。project config は独立した層として引き続き適用され、同じ項目では project 側が優先されます。

  session sidecar には解決済み config の digest を記録し、resume 時に設定変更を検出します。
  worker ACP fingerprint は env の digest のみを保持し、環境変数の値を sidecar に残しません。

### Patch Changes

- Updated dependencies [f97b815]
- Updated dependencies [9841ba8]
- Updated dependencies [dc3db7b]
- Updated dependencies [d771eb8]
- Updated dependencies [3bbabef]
- Updated dependencies [2462261]
- Updated dependencies [5e92c4c]
- Updated dependencies [f90e0f1]
- Updated dependencies [3ec2925]
  - @agents-ensemble/operator-agent@0.4.0
  - @agents-ensemble/core@0.16.0

## 0.15.0

### Minor Changes

- f8af5dd: Persist harness activity phases and project session resume state separately from live connectivity. `--continue` now prefers close/abort sessions and skips exit sessions.

### Patch Changes

- 87ccff0: dispatch hold が続くとき、operator 向けに held event 件数を含む定期 reminder を表示する。
- 8163ff0: user config から project config の読み込みを無効化できるようにし、読み込み状況を起動時に表示します。
- Updated dependencies [87ccff0]
- Updated dependencies [4b0c8aa]
- Updated dependencies [6e0ebd8]
- Updated dependencies [e798a83]
- Updated dependencies [bff70e9]
- Updated dependencies [f8af5dd]
- Updated dependencies [8163ff0]
- Updated dependencies [58a37ce]
  - @agents-ensemble/core@0.15.0
  - @agents-ensemble/operator-agent@0.3.0

## 0.14.2

### Patch Changes

- Updated dependencies [4f4088f]
  - @agents-ensemble/core@0.14.2
  - @agents-ensemble/operator-agent@0.2.2

## 0.14.1

### Patch Changes

- 435c319: TTY pane / stream の Operator input に送信履歴と未送信ドラフトの復元を追加します。
- 68b7551: TTY 活動ログでラベルが切り替わる境界に空行を入れ、conductor ブロックの余白も保つようにします。
- be0891b: TTY Workers ペインの高さを conductor と worker の状態行数に合わせて調整します。
- 1362632: operator-agent の会話を既定で再開し、`/exit` と `--new` で連続性を切れるようにします。
- 78b2987: Add operator message delivery modes and live UDS message sending.
- d5823e2: TTY の pane / stream で、選択中 Open Question の本文を `Shift+PgUp/PgDn` でスクロールできるようにしました。質問の切り替えは従来どおり `Shift+↑/↓` です。
- b29f801: TTY Workers ペインの状態行を表示幅に合わせて切り詰め・パディングし、状態更新後に前の表示が残らないようにします。
- Updated dependencies [126a304]
- Updated dependencies [adf9833]
- Updated dependencies [1362632]
- Updated dependencies [7a2fdb0]
- Updated dependencies [e5a39d9]
- Updated dependencies [78b2987]
- Updated dependencies [8f21a0e]
- Updated dependencies [b187554]
- Updated dependencies [6de3ba6]
  - @agents-ensemble/core@0.14.1
  - @agents-ensemble/operator-agent@0.2.1

## 0.14.0

### Minor Changes

- a35de08: セッション終了サマリに開始時刻と経過時間を追加し、TTY 表示にも経過時間を表示します。
- c3d6c83: 稼働中の Issue harness にセッション単位 UDS control API を追加し、operator-agent から Open Question の一覧取得と回答を行えるようにしました。終了時の dispatch drain は最大 5 秒とし、回答が保存済み・dispatch 未確認の場合は outcome unknown を返し、停止後の再送で二重回答が起きないようにします。
- 7b32d52: TTY の Open Question（choice / yes_no）で回答候補を表示し、最初の Enter で補完、次の Enter で送信できるようにします。

### Patch Changes

- 6cfb401: TTY の Ink TUI（pane / stream）の Operator input 欄に限り、行頭を `> ` に統一します。Ink を使わない TTY 継続入力（`bindAsyncOperatorInput`）の `operator> ` と、非 TUI の stdout 対話ログに付く `operator>` / `conductor>` の話者ラベルは従来どおりです。
- 56ec2b5: 利用者向けドキュメントに LLM usage の source 別の意味と、集計・課金上の注意を追加します。
- 853372e: TTY 終了サマリに記録範囲の短い脚注を追加します。
- 838c964: TTY 終了サマリで agent ごとの token usage と cache 指標を同じ行にまとめます。
- 10199e1: Workers ペインで worker 名と kind が同じ場合に重複表示を省きます。
- Updated dependencies [a35de08]
- Updated dependencies [c3d6c83]
- Updated dependencies [c4906d7]
  - @agents-ensemble/core@0.14.0
  - @agents-ensemble/operator-agent@0.2.0

## 0.13.0

### Minor Changes

- 05168a8: `ensemble operator-agent` と独立した operator-agent package を追加しました。TTY 対話では conductor と同じ backend・model・profile・認証設定を使い、保存済み sidecar を読み取り専用ツールから参照できます。

### Patch Changes

- 7862403: TTY の question なし Operator input pane から固定案内をなくし、入力欄だけを表示します。
- aefb82f: Add keyboard selection and Tab completion to TTY slash command suggestions.
- 55d2729: Expose per-agent token and cache details in session summaries, mark token totals as recorded usage only, and report reliable Pi compaction counts. Billing scope is conductor-only; its additive metadata remains optional in the public type for source compatibility.
- 5715bc8: Open Question の context への permission summary の自動追記をなくしました。必要な説明は conductor が質問と context に記述します。
- 9eb66ba: ADR 0031 で operator-agent 層を採用し、Phase 1 は conductor の config・backend・認証を流用して `ConductorAgent`（SDK / Pi、ACP 非採用）で動かす方針を architecture / modular-prompt に追記しました。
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
  - @agents-ensemble/operator-agent@0.1.0

## 0.12.0

### Minor Changes

- faa55f5: TTY に `/close` を追加し、Pi conductor の resumable close では stdio MCP 子プロセスを停止してから session を dispose する
- 86a53d2: TTY に `/close` コマンドを追加し、sidecar と worktree を残してセッションを閉じ、同じ Issue を `--continue` で再開できるようにします。

### Patch Changes

- 87fc4d8: Pi `cached-auth` の Node.js entrypoint を追加し、既存キャッシュとの互換を保ったまま cache hit の起動・判定を軽量化する。
- 822b7e2: 長時間の TTY Issue セッションで User Timing の measure / mark を定期的に整理し、Node の performance entry buffer が肥大化するのを防ぎます。
- b9c0e1f: Operator input の slash コマンド候補を表示し、候補表示と既存コマンド判定で同じカタログを使う
- Updated dependencies [faa55f5]
- Updated dependencies [c175013]
- Updated dependencies [e621fb0]
- Updated dependencies [b9c0e1f]
- Updated dependencies [721341b]
- Updated dependencies [cad3ca8]
  - @agents-ensemble/core@0.12.0

## 0.11.0

### Minor Changes

- 3191159: TTY TUI の既定レイアウトを `pane` から `stream` に変更します。従来のペイン分割を使う場合は `tui.layout: pane` または `ENSEMBLE_TUI_LAYOUT=pane` を指定してください。stream では scrollback 閲覧中に新着ログで末尾へ戻る場合があり、通常の幅変更では既追記行は再折り返しされません（[operator-input.md](https://github.com/otolab/agents-ensemble/blob/main/docs/operator-input.md)、[ADR 0015](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0015-cli-tui-library.md)）。

### Patch Changes

- 49a7e49: Add an explicit Pi model catalog comparison and import command for OpenAI-compatible providers.
- 76ce635: Make `implementer-and-reviewer-v2` the bundled default team profile.
- 1685822: Record open-question `yes_no` answers as three-way assent and add choice questions with a canonical selected option id. Existing sidecars remain readable, and legacy `approved` values are restored unchanged rather than recalculated; new `approved` values are derived only for permission-linked `yes_no` questions.
- 93fff85: Add opt-in lazy ACP worker attach with sleeping worker status and preserve eager startup by default.
- 09e7baa: Pi `cached-auth.sh` の既定キャッシュキーを `default` にし、既定 cache-dir を~/.ensemble/pi/cache/auth に変更。macOS 向け mkdir ロックを追加。
- dbe0a2d: Pi conductor の `models.json` `!command` 向けに `scripts/pi/cached-auth.sh` を同梱し、gcloud identity token 等の連続取得を抑えるキャッシュ運用をドキュメントに追記する。
- c190760: Support profile-independent user instructions for conductor sessions.
- 4b34c5f: Keep isolated worktree cleanup failures as warnings without changing the session exit code.
- c1da931: Preserve multiline activity posts and show compact Open Questions details with explicit truncation.
- Updated dependencies [76ce635]
- Updated dependencies [1685822]
- Updated dependencies [8ee983a]
- Updated dependencies [93fff85]
- Updated dependencies [fd97be2]
- Updated dependencies [c190760]
- Updated dependencies [4b34c5f]
- Updated dependencies [3191159]
  - @agents-ensemble/core@0.11.0

## 0.10.1

### Patch Changes

- e5c859d: Pi 依存（`pi-agent-core` / `pi-ai` / `pi-coding-agent` / `pi-codemode`）を 1.2.0 に揃え、npm global install 時に `pi-codemode@1.2` と `pi-coding-agent@1.0` が混在して CLI 起動できなくなる問題を解消する（#426）。
- Updated dependencies [e5c859d]
  - @agents-ensemble/core@0.10.1

## 0.10.0

### Patch Changes

- 915c6b0: ADR 0028 を追加し、worker ACP 認証の既定を移譲、conductor は ensemble auth 標準と `!command` 移譲を明文化する（実装は #421）。
- fda0b73: Extend the permission deadlock warning threshold to five minutes and notify the conductor with a low-priority stall event while preserving the operator warning.
- Updated dependencies [915c6b0]
- Updated dependencies [a4f121d]
- Updated dependencies [fda0b73]
- Updated dependencies [a83dbf9]
  - @agents-ensemble/core@0.10.0

## 0.9.3

### Patch Changes

- 9fd9d71: 既定の harness telemetry を conductor 境界・障害系の要約に絞り、`--verbose` / `CONDUCTOR_VERBOSE` / `conductor.verbose` で詳細表示を復活します。
- Updated dependencies [9fd9d71]
- Updated dependencies [140e8ff]
- Updated dependencies [dac599b]
  - @agents-ensemble/core@0.9.3

## 0.9.2

### Patch Changes

- Updated dependencies [eb5a039]
- Updated dependencies [498b1b8]
- Updated dependencies [5b9ee96]
- Updated dependencies [b049653]
  - @agents-ensemble/core@0.9.2

## 0.9.1

### Patch Changes

- Updated dependencies [4ee10c6]
  - @agents-ensemble/core@0.9.1

## 0.9.0

### Patch Changes

- Updated dependencies [1b908ef]
  - @agents-ensemble/core@0.9.0

## 0.8.0

### Minor Changes

- c4d9ec5: Pi conductor を `AuthStorage` / `ModelRegistry` と統合し、`ensemble auth login|logout|status`、実行時 OAuth refresh、`ensemble models list` を provider 単位で利用できるようにする。

### Patch Changes

- 5d9199b: worker failure や teardown 後に残った stale な `permission.pending` の dispatch を防ぎ、cleanup の発生順と対象 requestId を観測できるようにする。
- Updated dependencies [f81ccc2]
- Updated dependencies [4485f04]
- Updated dependencies [5d9199b]
- Updated dependencies [c4d9ec5]
- Updated dependencies [78c2461]
  - @agents-ensemble/core@0.8.0

## 0.7.0

### Patch Changes

- 4bbfd69: Add configurable Cursor/Pi conductor backend selection, sidecar backend persistence, and resume mismatch validation. Pi selection remains an explicit unsupported stub until #352.
- 9305ca9: Open questions ペインを内容駆動で拡大し、長文 question + context を通常端末で読めるようにした。非選択 question の compact 行も常に表示する。
- f3ec576: TUI と端末出力の inline Markdown で、リスト・GFM テーブル内のスタイルと通常リンク表示に対応しました。
- 6d6af3f: TTY TUI の `stream` で keyboard detached 中の新着 activity log を保留し、`End` で最新へ追従できるようにしました。`pane` では detached 中の新着追記後も同じログ行を維持します。
- 715a438: Coalesce terminal-width decreases during TUI resize so pane and stream live frames are redrawn once at the final width.
- ef7db30: Recover the stream TUI after a settled terminal-width shrink by resetting the display and replaying retained activity history.
- a1b685b: Warn when isolated worktree cleanup is skipped or fails, and retry transient cleanup failures after `/exit`.
- Updated dependencies [72e21fd]
- Updated dependencies [30378d8]
- Updated dependencies [4bbfd69]
- Updated dependencies [c1ed2be]
- Updated dependencies [d35e885]
- Updated dependencies [2497e75]
- Updated dependencies [c499139]
- Updated dependencies [b23cbb0]
- Updated dependencies [1cd7865]
- Updated dependencies [a1b685b]
  - @agents-ensemble/core@0.7.0

## 0.6.5

### Patch Changes

- 0d47974: `conductor.send` の SDK/transport 失敗を conductor 対話チャンネルへ合成表示せず、harness 障害として分類済みの日本語要約と診断情報を表示する。
- 882e3f9: conductor の Connection stalled 時に in-process transport 再接続を試行し、オペレータの `/reconnect` コマンドを追加する。
- 46b836c: Keep TTY issue sessions alive for post-loop permission requests and reject late teardown requests safely.
- 367105f: TTY で CLI または `ENSEMBLE_OPERATOR_MESSAGE` の初回メッセージを指定しても、`/exit` まで post-loop 待機と追加オペレータ入力を維持するようにしました。
- b630488: TTY TUI のリサイズを settle してから pane / stream の live frame を同じ terminal size snapshot で再配置し、stream の Static activity log を再送しないようにする。
- Updated dependencies [882e3f9]
- Updated dependencies [46b836c]
  - @agents-ensemble/core@0.6.5

## 0.6.4

### Patch Changes

- Updated dependencies [e1bba76]
- Updated dependencies [dbe70a4]
  - @agents-ensemble/core@0.6.4

## 0.6.3

### Patch Changes

- 800ca6f: TUI と端末出力で inline Markdown の bold / code 表示に対応しました。
- Updated dependencies [c7bfa82]
- Updated dependencies [8a6c457]
- Updated dependencies [cca77ad]
  - @agents-ensemble/core@0.6.3

## 0.6.2

### Patch Changes

- Updated dependencies [e69df17]
- Updated dependencies [612c94b]
  - @agents-ensemble/core@0.6.2

## 0.6.1

### Patch Changes

- a11ce11: Switch the CLI to the published `@otolab/react-ink-textarea@0.4.1-otolab.3` fork and remove the local patch override.
- 36285a9: CLI 利用者向け README、設定ドキュメント、設定例を npm パッケージに同梱します。
- 9e953db: `ensemble issue` が CLI 引数から初回のオペレータメッセージを受け取り、conductor へ 1 回送信できるようにしました。
- Updated dependencies [13b6026]
- Updated dependencies [e8503b2]
- Updated dependencies [075b9a6]
- Updated dependencies [c652456]
- Updated dependencies [5f56e40]
  - @agents-ensemble/core@0.6.1

## 0.6.0

### Patch Changes

- aac4ba4: Improve operator-facing `permission.pending` representations for ACP payload variants and share the renderer through core between CLI output paths.
- 16c8871: Normalize TUI Issue hyperlinks to canonical GitHub Issue URLs in pane and stream layouts.
- 9aef597: Add the conductor `set_dispatch_hold` tool to batch trigger events while keeping operator and permission dispatch immediate, with TUI visibility in both layouts.
- 2c77f65: Use canonical Issue URLs when the terminal does not support OSC 8 hyperlinks.
- 4162269: Keep truncated TUI Issue hyperlinks closed before the surrounding border is rendered.
- b9a34dc: Add an opt-in `stream` TTY layout with scrollback activity logs via `ENSEMBLE_TUI_LAYOUT=stream` while keeping the existing `pane` layout as the default.
- 400afca: Separate operator input prompts from session status: show Issue links in the Workers pane header and keep Operator input prompt-only across pane and stream layouts.
- 41ba1f2: Add `tui.layout` and `tui.forceHyperlink` to `.ensemble/config.yaml`, resolved with the same env-over-config precedence as other Phase 1 settings.
- Updated dependencies [aac4ba4]
- Updated dependencies [966e3c6]
- Updated dependencies [9aef597]
- Updated dependencies [7f8aa67]
- Updated dependencies [41ba1f2]
  - @agents-ensemble/core@0.6.0

## 0.5.3

### Patch Changes

- 9c2f97e: TTY オペレータ入力欄の Emacs 風 `Ctrl+f/b` の実キー経路を CI で検証し、`Ctrl+d` の 1 文字削除を追加。
- 26f4dd9: TTY の Issue コンテキスト表示に OSC 8 リンクと非対応端末向けフォールバックを追加。
  - @agents-ensemble/core@0.5.3

## 0.5.2

### Patch Changes

- Updated dependencies [ced9195]
- Updated dependencies [299fce5]
- Updated dependencies [a231f12]
- Updated dependencies [04625ce]
  - @agents-ensemble/core@0.5.2

## 0.5.1

### Patch Changes

- 54540a6: worker ACP attach 時の `authenticate` を preset 別に解決する。`codex` は `chat-gpt` で Codex CLI ログインを再利用、`claude` / `pi` は skip、`cursor` は `cursor_login` 維持。
- Updated dependencies [54540a6]
  - @agents-ensemble/core@0.5.1

## 0.5.0

### Minor Changes

- 1c2df6e: `.ensemble/config.yaml` を Phase 1 キー（profile / conductor / acp / session / github.monitor）まで拡張し、解決順 `CLI > env > project config > user config > コード default` を `resolve*Setting` とテストで統一。`ensemble issue` が config 既定を参照する。ドキュメント・ADR 0020 追加。
- 825ddb6: GitHub 情報取得を `gh` CLI から REST / GraphQL API 直接呼び出しへ移行。`GITHUB_TOKEN` / `GH_TOKEN` 設定時は `gh` 未インストールでも Issue 取得・GitHub 監視が動作する。認証フォールバックとして `gh auth token` のみ残す。GitHub 認証失敗時は conductor 認証と区別された `[github-auth]` 復旧ヒントを表示する。

### Patch Changes

- 07ce6c8: built-in ACP preset（`claude` / `codex` / `pi`）の `npx` 起動を廃止し、`optionalDependencies` 同梱 bin → PATH → 明示エラーの順で spawn する。spawn 前に外部 CLI（`agent` / `pi` 等）の存在チェックと install 手順付き fail fast を追加。
- Updated dependencies [07ce6c8]
- Updated dependencies [1c2df6e]
- Updated dependencies [8b8fbaf]
- Updated dependencies [825ddb6]
- Updated dependencies [c90fe10]
  - @agents-ensemble/core@0.5.0

## 0.4.1

### Patch Changes

- 913e629: AGENTS.md にリリース・ブランチ運用（通常 PR は main、release/\* への直接マージ禁止、main merge/push は明示指示時のみ）を追記する。
- c29f893: Orchestration ペインでオペレータ入力の段落間空行が潰れないよう活動ログの空 body 行を可視化する
- ae34447: CLI/TUI 標準ショートカット（Emacs 風）のサポート階層と実装方針を `docs/cli-text-input-keybindings.md` に追加する（#210）。
- e57a7a5: `/exit` 後のプロセス残留を解消（GitHub monitor poll タイムアウト・teardown 段階表示・Ctrl+C ガイダンス）
- 6b6d1fb: オペレータ入力欄の Emacs 風ショートカットを Readline デファクトに整合（`@otolab/react-ink-textarea` パッチ: キルリング、`Ctrl+f/b`、`Ctrl+y` ヤンク、`Alt+y`）。CI 向けキーマップ監査テストを追加。
- 778f4a4: 同梱 team profile（implementer-and-reviewer）の conductor / implementer プロンプトを更新。マージ可否判断・未解決問題のエスカレーション・人間への引き渡し手順を明確化し、implementer に「手順の正本」への疑念の報告指針を追加する。
- Updated dependencies [e57a7a5]
- Updated dependencies [778f4a4]
  - @agents-ensemble/core@0.4.1

## 0.4.0

### Minor Changes

- f730b16: worker ACP built-in preset に `pi`（`npx -y pi-acp`）を追加。profile / `--default-acp-cli` / `ENSEMBLE_DEFAULT_ACP_CLI` から選択可能。制限事項は ADR 0019 参照。
- d467dc9: worker ACP spawn を profile / CLI / 環境変数で切り替え可能にした。built-in preset（cursor / claude / codex）、custom command、resume 時の spawn 不一致検知を追加。

### Patch Changes

- 942274f: Issue セッション TUI の 4 ペイン（Orchestration / Workers / Open questions / Operator input）タイトルを上枠線に埋め込み、内側タイトル専用行を廃止して表示行数を節約する。
- Updated dependencies [d263bf4]
- Updated dependencies [f730b16]
- Updated dependencies [d467dc9]
  - @agents-ensemble/core@0.4.0

## 0.3.2

### Patch Changes

- e6f8dbc: 同梱 team profile（implementer-and-reviewer）の conductor プロンプトを更新。人間へのエスカレーション表にシステム外境界の行を追加し、終了判断と引き継ぎ手順を明確化する。
- c163a10: post-loop 待機時の observation 文言を「自律作業が一段落しました。」に短縮する（`/exit` 案内は入力欄ヒント等に委譲）。
- 5a23c1d: `react-ink-textarea` を otolab フォーク（commit pin）へ切り替え、IME 物理カーソルをフォーク `TextArea` の `cursorStart` に委譲した（#196）。GitHub 依存は `dist` 未同梱のため `postinstall` でビルドする。
- Updated dependencies [e6f8dbc]
- Updated dependencies [c163a10]
  - @agents-ensemble/core@0.3.2

## 0.3.1

### Patch Changes

- c9baa35: workspace が存在しない（またはディレクトリでない）team profile を `unusable` として一覧表示し、`loadProfile` / `--profile` 起動前に拒否する。`ensemble profiles list` は `[unusable]` と issues を表示し、`--json` に `availability` / `issues` を含める。
- Updated dependencies [c9baa35]
- Updated dependencies [08fba5f]
  - @agents-ensemble/core@0.3.1

## 0.3.0

### Minor Changes

- febd6b9: `--profile` 未指定時に環境変数 `ENSEMBLE_DEFAULT_PROFILE` でデフォルト team profile（名前またはパス）を指定できる。CLI `--profile` が環境変数より優先される。
- 1ca6c84: team-profile の 4 層名前解決を追加（project `.ensemble/teams/` > user `~/.ensemble/teams/` > bundled > legacy）。`listTeamProfiles` / `resolveTeamProfilePath` API、組み込み default の内部名 `implementer-and-reviewer`（`default` エイリアス維持）、CLI `ensemble profiles list` を追加。

### Patch Changes

- 126a34d: `ensemble --version` の出力を `package.json` の version に連動させる（ハードコード `0.0.0` を廃止）
- 2089a6a: `/exit` 入力後の応答性を改善（fast path teardown・即時 UI フィードバック・worker cancel）
- ddbd826: セッション終了サマリを統計中心に変更。TTY はテキスト（stderr）、非 TTY は JSON（stdout）。`sessionUsage`・`responsePreview`・`--summary-format` / `--include-full-response-text` を追加。conductor `getUsage().cost` は取得時のみ `sessionUsage` にマージ。
- Updated dependencies [61e2aa4]
- Updated dependencies [febd6b9]
- Updated dependencies [2089a6a]
- Updated dependencies [ddbd826]
- Updated dependencies [1ca6c84]
- Updated dependencies [aebe79e]
  - @agents-ensemble/core@0.3.0

## 0.2.1

### Patch Changes

- 2bde484: ACP `session/update` の `harness.worker.acp.update` と `conductor.send.progress` を活動ログ / stderr から除外し、Workers ペインにフェーズ変化時のみ活動ヒントを表示（#161）
- Updated dependencies [2bde484]
- Updated dependencies [4a8088f]
- Updated dependencies [0c366f6]
  - @agents-ensemble/core@0.2.1

## 0.2.0

### Minor Changes

- facc478: ACP `session/update` を harness テレメトリ（`harness.worker.acp.update`）と TUI Workers 欄に配線。`dispatchMode` 型骨格を追加（#148 フェーズ 1）
- c74fe5f: `agents.<kind>` の system prompt 拡張を modular-prompt YAML（`prompt` / `promptFile`）に統一。`systemPrompt` / `systemPromptFile`（markdown 含む）を削除。

### Patch Changes

- be3891d: TUI Workers 欄を `list_workers` と整合させるため `harness.session.workers` / `harness.worker.state` を追加し reducer を強化（#147）
- Updated dependencies [facc478]
- Updated dependencies [6ffaf55]
- Updated dependencies [42c9bc1]
- Updated dependencies [c74fe5f]
- Updated dependencies [be3891d]
- Updated dependencies [badab66]
  - @agents-ensemble/core@0.2.0

## 0.1.1

### Patch Changes

- 9d2863c: `js-yaml` を core の runtime dependencies に移し、グローバル install 後の `ensemble` 起動を修正
- Updated dependencies [9d2863c]
  - @agents-ensemble/core@0.1.1

## 0.1.0

### Minor Changes

- d5ce3ef: npm 公開と changeset ベースのリリースフロー（modular-prompt 踏襲）を整備

### Patch Changes

- 124bdba: publish 時に prepublishOnly が dist を再生成するよう tsc --build --force を使う
- Updated dependencies [d5ce3ef]
- Updated dependencies [124bdba]
  - @agents-ensemble/core@0.1.0
