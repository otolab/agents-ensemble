# @agents-ensemble/core

## 0.32.1

### Patch Changes

- 5b25918: js-yaml を 4.1.0 から 5.6.1 に更新しました。config・profile の YAML では merge key（`<<`）が展開されなくなるため、使っている場合は必要な値を明示的に書いてください。タグなしのタイムスタンプ形式の値は文字列として読み込まれ、複雑な mapping key や `!!set` などの明示タグは拒否される場合があります。詳しくは [設定の YAML 互換性](https://github.com/otolab/agents-ensemble/blob/main/docs/config.md#yaml-の互換性) を参照してください。
- 3cdcc54: tier 付きモデルの worker コストをベース単価で推定し、TUI に `*` を付けて表示する。tier 単価は適用せず、cache write があるラウンドは引き続き推定しない。

## 0.32.0

### Minor Changes

- fbd5a09: 起動時の project root ごとに信頼判断を保存し、未確認または拒否した project の設定・resource の自動読み込みを抑止する。状態の確認・許可・拒否・リセットと、builtin Pi worker への判断の伝播に対応する。
- f55ca08: Pi の `ensemble auth status` で provider の設定有無とローカルのモデル定義有無を一覧し、認証受付は未確認であることを明示します。

## 0.31.0

### Minor Changes

- bc3b5eb: Allow Pi conductors to identify provider requests using `conductor.connection.headers`.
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

- 08b87de: Report builtin Pi worker prompt failures, including their available diagnostics, instead of treating them as successful turns. Failed-round usage may be unrecorded; missing usage does not mean zero. See [#1362](https://github.com/otolab/agents-ensemble/issues/1362).
- 5a9b75d: setup / auth / models の書込み前チェックが、project `.ensemble` 全体を再帰走査していたのをやめ、書込み先とそのアンセスターの実体解決だけで project root との重なりを判定する形に変更しました。ツリーの肥大に比例する遅延がなくなります。project 配下の symlink のリンク先である外部ファイルを user 書込み先にしている構成は、従来検出していた保護の対象外になります（`docs/pi-conductor-setup.md` 参照）。
- af1f9ee: Pi dependencies (`pi-agent-core`, `pi-ai`, `pi-codemode`, `pi-coding-agent`) を 1.6.1 から 1.11.0 へ上げました。UA 版ゲート付き catalog で ember-1.1 系が解決できるようになります。Pi 1.7.0 で削除された install telemetry 設定を headless 設定の定義と文書から取り除き、推奨版の表示とドキュメントを 1.11.0 へ追随させています。
- 83f5a3c: Issue セッションの新規起動時、Issue 本文とコメントを固定 system ではなく会話の資料として渡します。長文は先頭を掲載し、コメント件数と省略を明示します。
- 8e3ccd3: builtin Pi worker のモデル defer の rationale を既存 permission review ログへ記録し、既存 workers judge の各履歴行で表示する。既存のログ設定・幅制限・マスク・保存失敗時の判定を維持する。
- e0c3ac2: workspace rename 後の builtin Pi worker で、旧 HOME を保存元の identity で検証し、新しい workspace の HOME を使って再作成できるようにします。
- 15ed87b: `ensemble run` で brief の省略と初期メッセージの直接指定に対応し、run 専用の既定 profile を設定できるようにする。

## 0.30.2

### Patch Changes

- 522a6b5: conductor の共通プロンプトに、permission の仕組みと自明な許可確認を減らす方針を明記しました。worker への指示で必要な許可の対象・操作・寿命を明示し、継続して必要な外部ディレクトリの読取は、提示範囲全体の影響を判断したうえで必要な範囲の読取 session 許可を選びます。judge と delegation envelope の既存の許可上限は変更していません。
- 326b32e: Pi の要約入力で、tool result 一件の本文を既定 2,000 推定 tokens に制限する `toolResultTruncateTokens` を追加しました。さらにモデル窓を超える巨大な通常テキストを送信コピーだけで短縮し、省略と原文の回復方法を明示します。構造化引数や固定部分などで収まらない場合は送信前に停止し、候補のない空 checkpoint の採用を避けます。transcript の原文と Pi 標準への委譲は維持します。

## 0.30.1

### Patch Changes

- 9233a3b: Count completed autonomous turns and gracefully close non-TUI sessions at finite limits, reporting unconfirmed stops and retained input locations without their contents.
- f4aab61: Resume now reuses a verified Issue worktree after a branch switch or detached HEAD, retaining its files and session history. Observed resume differences are retained and attached, within bounded input limits, to a normally selected conductor input. Recovery from missing or replaced worktrees and mismatched cwd identities remains a separate limitation.
- ad299be: `ensemble run --worktree isolated` で worker を専用 worktree に隔離できるようにします。既定の動作は変わりません。

## 0.30.0

### Minor Changes

- 6c7f64b: conductor の再接続後は保持した元の入力を再試行し、二重停止となっていた `/recovery continue` と関連 API を削除する。`/recovery list`・`show`・`clear` は引き続き利用できる。

### Patch Changes

- bce7a76: Accumulate explicit session permissions from conductor dispatches for builtin Pi worker model judgment, with nonblocking fallback when updates are unavailable.
- cf6286a: Keep the retained conversation below the effective Pi compaction token target, including when a recent tool result is unusually large.

## 0.29.12

### Patch Changes

- d1ec1dc: Keep judging codemode child calls after a long parent permission wait, and explicitly mark an unavailable child dispatch instead of discarding the operation.

## 0.29.11

### Patch Changes

- f2048ab: Workers ペインに conductor の実測 token 累計を表示し、in に報告された cache read / write を含める。

## 0.29.10

### Patch Changes

- 9bb9cc9: Pi conductor と operator-agent で、compaction の発動ラインと直近の保持量を token 数で設定できるようにします。
- 06d1dfe: Show each worker's recorded ACP input and output token totals in the Workers pane during an issue session.

## 0.29.9

### Patch Changes

- b6fef37: with-architect profile で、architect が設計資料を自分で読んで把握できるようにし、conductor が architect に設計レビューを相談し、回答が不十分なら補足して問い直すよう改める
- 8a91bb3: Allow team profiles to add periodic reflection messages to the conductor's next input. The default and with-architect profiles prompt the conductor to reassess the Issue and consider operator escalation every 50 autonomous turns.
- 0c91e23: Update the model judge prompt to consider risk and authorization together, and pass deny rationales to the worker. The public judge result now includes a required `rationale`, accepts `unknown` risk, and no longer rejects a valid outcome based on risk alone.

## 0.29.8

### Patch Changes

- e1b6e44: model judge の同時観測上限を引き上げ、codemode の並列 tool 呼び出しを判定しやすくします。

## 0.29.7

### Patch Changes

- 695a8c2: builtin Pi worker が起動 cwd の project を trust し、project の permission 設定を読み込むようにします。Pi の他の project 設定や拡張にも trust が適用されます。

## 0.29.6

### Patch Changes

- 779f32e: Pi backend の conductor と operator-agent が、選択した MCP server に接続できない場合も warning を出して動作を続けるようにしました。設定エラーは引き続き起動時に報告します。

## 0.29.5

### Patch Changes

- 4e4e6f1: Clarify Pi conductor history tool call shapes and provide actionable errors for empty cursors and conflicting range selections.

## 0.29.4

### Patch Changes

- 85bb54a: conductor の base プロンプトを整理しました。作業単位（work unit）の用語と、作業単位を区切る場面を明記しました。記録が増えたときの案内も、作業のまとまりの切れ目を見つけるよう促す文言に変更しました。permission の節は、通知の読み方と判断の手順に絞りました。ツールの結果の読み方は、`get_permission_input`、`get_tool_call`、`ask_human` の説明に移しました。
- 2816230: 保存済み Pi worker の model judge 実績を `ensemble session workers judge` で調べられるようにする。

## 0.29.3

### Patch Changes

- cca2209: model judge のプロンプトと応答形式を変更。

  - 判定規則・入力データ・出力 schema を 1 つの system メッセージにまとめ、user メッセージは JSON オブジェクトをそのまま出力させる固定の一文にした。操作の JSON はコードフェンスで囲む。
  - 応答から `rationale` を外した。有効な応答は `{ risk_level, user_authorization, outcome }` で、`judgeModelOperation` の戻り値にも `rationale` は含まれない。
  - 判断基準は「その tool 呼び出しの実行を許容できるか」であり、worker の作業の出来や手順の妥当性は評価しないことを明記した。
  - `ensemble-model-judge/config.json` と `judgeModelOperation` の引数に `reasoning`（Pi の thinking level）を追加。省略時は指定しない。

- 7ec3fd6: Avoid using a builtin Pi worker's initial prompt as model judge authorization evidence.

## 0.29.2

### Patch Changes

- 20dce5a: Align Pi compaction checkpoints with the cut boundary, carry forward prior summaries, and add configurable work references and diagnostics.
- 01df60d: Fix builtin Pi model judge dispatch selection after compaction and ignore later user messages for direct tool calls.

## 0.29.1

### Patch Changes

- 82dc002: Increase work-state compaction budgets and allow per-stage output limits to be configured.
- d7da4c6: Make workspace session history discoverable and list Pi compaction entry IDs and preceding ranges for transcript inspection. Clarify work-unit message counts.
- 04a5b5d: conductor のプロンプトで、Issue そのものではなくシステムの問題を解く立場を明記し、目指す解決の水準を「システムにとって必要十分な最小手順の解決」に改める
- 29da8d0: conductor のプロンプトで、状況理解のための情報収集を随時行うことを明記し、レビュー往復では共有 worktree 上の作業が重ならないよう指示を調整する形に改める
- 47fe163: Report configured conductor, extraction, compaction, worker mapping, and model-judge selections and known local configuration errors in `ensemble doctor check`, and honor its `--repo-root` option.
- 73a3f10: Pi の履歴抽出と work-state compaction のモデルを設定できるようにします。抽出ツールの `model` 引数を削除し、旧 `chunkedCompaction` 設定は `compaction` への移行を要求します。
- 0b4aca4: Pi の compaction で生成段が失敗しても、可能な途中結果と原文確認の案内を checkpoint に残して処理を完了します。不完全な checkpoint は活動ログで分かるようにします。
- 4ad153e: Pi conductor の作業単位が長くなったとき、予定済みのモデル呼び出しで自然な区切りを案内します。
- b2c52e3: Add configurable model judge output limits and safe, bounded defer diagnostics for builtin Pi workers.
- 09646e2: builtin Pi worker が conductor と同じ実効 user resource root を使うように修正しました。独自 `ENSEMBLE_USER_ROOT` を使い Pi root を明示していなかった環境では、worker の認証・resource の参照先と新規 worker の保存先が `HOME/.ensemble/pi` に変わります。保存済み worker HOME の resume は維持し、旧 credential や設定の自動移行は行いません。
- 3bbd773: Use a shared tokenizer estimate for Pi compaction diagnostics and output reservation and session range extraction, improving handling of Japanese text. Estimates remain approximate and do not replace provider usage or Pi's internal compaction rules.
- 6bca2c1: Compaction の各段に出力目標を伝え、目標を超えた場合は直前の結果を踏まえて再生成します。再生成が目標に届かない場合も、最後の採用可能な候補と先行段を不完全 checkpoint に残し、回復を案内します。試行ごとの計測値・計測元と採用候補をログに表示します。

## 0.29.0

### Minor Changes

- 210cec2: Connect the standalone model judge to builtin Pi worker permission checks. New Pi agent directories include the judge in the default authorizer chain; existing permission settings are preserved. Configure a provider and model in the Pi agent directory to enable model review. Registration conflicts are escalated to the conductor as an actionable receipt request; acknowledgement does not mean the judge is connected or authorize an operation.
- b2a2050: Add independent Pi conductor session-range extraction with evidence entry IDs and replayable bounded result fragments. Fix project static API key precedence over settings credentials in the shared Pi runtime.
- 9e2732e: Pi conductor と operator-agent の compaction を、直近の履歴を保持する 3 段階の work-state 更新に変更します。旧 `chunkTokens` は互換性のため受理しますが適用されないため、設定から削除してください。`enabled: false` は Pi 標準の compaction を使います。段ごとの推定・provider usage を診断表示します。

### Patch Changes

- 2600cf0: builtin Pi worker の model judge が codemode の子操作を個別に判定し、過去の大きな tool result や nestedCalls によって後続操作を一律 defer しないようにします。
- 1816ee1: conductor の base プロンプトに、compaction 時の指示と要約に関する補足を追加します。
- 0709177: conductor のプロンプトで、目標の理解を立場の中心に据え、目指す解決の水準（よく検討された必要十分な最小手順の解決）と worker 間に直接対話手段がない前提を明記する
- 2250b14: conductor のプロンプトで、Issue の把握時に親 Issue・前提 Issue や暗黙の前提、理解に要る知識を調べるよう補足し、with-architect profile にも Issue の目的と進行確認の整理を反映する
- 8680be1: conductor のプロンプトで、permission を自分で判定するか人に渡すかの基準を、影響の場所（worktree の内外）ではなく操作の性質とリスクで書き直す
- c420a1f: 開発用の conductor 有限 trace 照合を現在の tree で実行できるようにし、凍結中の transition-core の変更を drift として検出します。
- d548ac8: builtin Pi worker に model judge の設定雛形を配置し、defer の理由を permission review log で確認できるようにします。
- 5961b38: Expose Pi conductor work-unit listing and cursor-based transcript range reading, including bounded fragments for large entries.
- de73207: Add scoped `get_permission_input` retrieval for pending permission requests carrying supported request metadata, and keep that metadata out of the automatic pending presentation. Update both Pi adapter aliases to `@otolab/pi-acp@0.0.35-otolab.3`, which can convert compatible frames to metadata. Pin the builtin sender to the published `@otolab/pi-permission-system@46.1.1-otolab.0` through the existing dependency alias. Retrieval remains unavailable for unsupported requests, non-lossless inputs, or unbound sessions.
- d4327d3: Add CLI access to Pi conductor work units and snapshot transcript ranges, including same-snapshot multi-page output. Reuse the core transcript parsing path while preserving existing session export and messages behavior.

## 0.28.0

### Minor Changes

- 6ff8a53: Record the start of a work unit in session state and guide conductors to combine status reports with other tool calls when possible.
- abc7710: Add a snapshot-based Pi conductor transcript API for listing work units and reading call/result-safe ranges.
- 4fc39b8: Preserve extension select choices in conductor permission decisions, including explicit selections and cancellation.

### Patch Changes

- c2654b1: Connect conductor send lifecycle, shutdown observation, provisional removal, and hold reminder decisions to the transition core while preserving existing execution-layer ordering and recovery boundaries.
- 4fe4539: When chunked compaction is enabled, improve Pi checkpoints by distilling earlier summaries and merging split-turn context into a single summary. When disabled, continue to use Pi's standard compaction.
- 4d244e1: conductor のプロンプトで、Issue の目的と探索的な Issue の扱いを明確にする
- 3a326d4: Record an operator-specific local send-start marker immediately before invoking the agent, while retaining the existing unknown-outcome and recovery boundaries.
- 00c5689: Load the unmodified @yuru7/pi-sandbox 0.5.0 extension for builtin Pi workers and install an initial human-approval setting when pi-sandbox.json is absent. Existing settings are preserved; configuration and approval modes can permit unconfined execution.
- e16cbfc: Record bounded ACP worker process diagnostics for startup failures and unexpected exits. Stderr tails are saved only when explicitly enabled for debugging.
- a5229ea: Add a standalone model-judge API with Pi registry integration, conservative failure handling, and reusable mock evaluation cases. The API is not connected to builtin Pi workers or permission-system authorizer chains.

## 0.27.0

### Minor Changes

- a04968d: builtin Pi worker に tool permission 拡張を同梱し、既定ですべての tool 呼び出しを確認対象にします。ポリシーは Pi agentDir 内の設定ファイルで調整できます。
- 6ce351c: conductor transition core の入出力を検証し、`undefined`、`-0` と object prototype などを保持する専用 wire codec を追加した。許容値は通常経路で元の参照と挙動を維持する。

  互換性への影響: conductor dispatch payload の型が制限され、従来は型上通った `unknown` や関数等は利用前の絞り込みが必要になる。非有限数、循環、Proxy、accessor や特殊 prototype 等の表現不能な値は、暗黙に欠落・変換されず境界で拒否される。operator-agent は送信開始時の拒否で予約を解放し、未送信イベントを保持する。

### Patch Changes

- 1dda516: 未回答の open question があるときも、TTY（pane / stream）で回答ではない自由入力を通常の `operator.message` として送れるようにしました。Open questions 一覧の末尾に「自由入力（回答しない）」を Shift+↑/↓ の選択対象として加え、選択中は回答候補を出さず、質問を解決せずに送信します。`OperatorInputSubmitOptions` に排他的な `general` を追加し、既存の非解決送信経路を再利用します。非 TTY の単独質問への自動回答は従来どおりです。
- f78c9dc: プロンプトの調整

## 0.26.0

### Minor Changes

- eda401f: Record Issue session run usage and include a recorded-runs-only token estimate in session exports.

### Patch Changes

- 99ed26a: Pi worker の builtin / BYO adapter を usage 報告に対応した `@otolab/pi-acp@0.0.35-otolab.2` に統一します。BYO には新しい PATH 上の Pi CLI が必要で、1.6.1 が検証・推奨版です。Pi 0.80.6 は必要な RPC がないため利用できません。更新手順は Pi worker runtime の設定ガイドを参照してください。custom ACP adapter の指定は変わりません。

  全 0 の報告は未報告と同様に推定され、部分報告の合計は過少になる場合があります。部分 message 報告 metadata は実行中の usage record に保持しますが、集計表示は変わりません。

## 0.25.5

### Patch Changes

- f47ee6f: `implementer-and-reviewer-v2` と `with-architect` の implementer の `modelTag` を `default` から `fast` に変更した。
- f32b6fa: 公開パッケージで builtin Pi worker が `permission denied` で起動しない問題を修正した。POSIX 用の Pi CLI 環境ラッパーを `publishConfig.executableFiles` に指定して tarball でも実行ビットを保ち、起動前に実行権を確認して不可なら対象パスを明示するエラーにした。

## 0.25.4

### Patch Changes

- bb044d5: worker session の current ID と失敗履歴を分けて保存し、session show とログから旧 ID・失敗理由を追跡できるようにします。
- 10bacb3: Pi conductor の `compaction.modelOverrides` が既知モデルに一致しない場合に警告し、compaction が 3 回続けて失敗した場合はオペレータへ通知します。
- 8307124: Issue の条件を字面どおりに追い続けてレビューの往復が伸びる問題に対処するため、プロンプトを調整した。Issue セッションの共通プロンプトに「Issue は正だが絶対ではなく、優先するのは Issue の目的」であることと、条件の調整をオペレータに諮る出口を加えた。conductor のエスカレーション条件には、枠の中で見合ったコストで解決できない場合を加えた。`implementer-and-reviewer-v2` と `with-architect` には、conductor の「ハードルの点検」と、reviewer の出力区分「是正が見合わないもの」を加えた。`with-architect` には着手前の作業計画の合意も加えた。
- 2f30f10: Pi conductor と operator-agent の大きな compaction 要約を、設定可能な token 予算で逐次分割できるようにしました。
- dc8e02e: Pi conductor の compaction 前入力規模と、共通イベントで取得できる結果・成功時 usage を活動ログに記録します。
- 431b77c: Pi の agentDir に MCP のログと OAuth 認証情報を保存し、HOME による設定 path の解決を揃えます。
- c7ac53b: `implementer-and-reviewer-v2` に、着手前の作業計画の合意を加えた。conductor と implementer は実装に入る前に作業計画を合意し、計画の粒度は Issue の複雑さに応じて conductor が決める。合意前の implementer は読む・調べるに留める。

## 0.25.3

### Patch Changes

- c722e1e: builtin Pi worker の HOME・session map・transcript を Pi user root に揃え、session ごとの保存先を resume と履歴 reader で引き継ぎます。
- 18b5be4: conductor から worker の ACP session を同じ ID で安全に再起動できるようにします。

## 0.25.2

### Patch Changes

- a1953a8: Pi SDK を 1.6.1 に更新し、builtin worker の pi-acp を 0.0.35 に更新します。BYO の pi-acp は Pi CLI 0.80.6 との互換性を保つため 0.0.33 のままです。
- db7fc0d: 設計相談役の worker `architect` を置いた team profile `with-architect` を同梱します。`ensemble issue <N> --profile with-architect` で起動できます。architect は conductor から渡された情報をもとに設計上の助言を返し、コードの変更や探索的な調査、判定は行いません。
- eecff94: codex-acp を 2.12.0 に更新し、Codex worker の mode・MCP 設定・token usage の互換性を整える。

## 0.25.1

### Patch Changes

- 2e955c5: run セッションの worker と conductor に Notes CLI の利用方法を案内する。
- 0d04485: `ensemble run` の worker プロンプトで、`ensemble notes` が権限エラーになったときの手順を示すようにした。サンドボックス外で再試行し、それでも書き込めなければ conductor に記録を依頼する。conductor プロンプトにも、依頼を受けたら `push_memo` で代わりに記録することを追加した。

## 0.25.0

### Minor Changes

- 8d1f0e6: Add `ensemble run` for workspace-scoped conductor sessions without GitHub Issue context. Persist harness state under `~/.ensemble/workspaces/<slug-key>/`, workspace Notes tools, and `ensemble run list`.
- 4a65c18: Prevent concurrent session writers from overwriting each other. Core persistence callers must acquire the appropriate session or resource ownership and pass a write lease.
- 7c7d0f8: Add a bundled workspace-research team profile for `ensemble run` and display declared profile modes in `ensemble profiles list`.

### Patch Changes

- 3a0d819: Avoid temporary file collisions when resume store writes overlap.
- 559601b: Pi conductor の workspace session を起動・再開できるようにし、履歴と export が同じ transcript を参照するようにする。
- 9f13880: Add workspace renaming with recoverable session migration and worker recreation.
- a031efd: Record operator scheduling events and expose read-only scheduling statistics.
- ee24180: Separate Issue-specific prompts from workspace worker prompts, including worker session resume.
- 22ea40c: Separate shared session prompts from Issue-specific conductor guidance, and keep workspace worker recovery prompts independent of tickets.
- 9106fb7: 表示中の harness 状態を更新し、conductor の compaction と retry を観測できるようにする。
- 131237f: Track worker session generations, preserve handoff state across recovery, and allow prior transcripts to be inspected.
- 89d6b1a: Add workspace Notes CLI access for operators and run workers, sharing the core Notes store and memo size limit.

## 0.24.2

### Patch Changes

- a4d58df: `implementer-and-reviewer-v2` プロファイルの conductor 向け materials を、進行のフェーズと横断ルールに分けて整理します。引き渡しを独立した章にし、Issue / PR へのまとめ投稿と、open question による引き渡し可否の確認を終了条件に含めます。あわせて、実装中に implementer が conductor へ報告を返す目安を、conductor が初回指示で伝えるよう明記します。共通 materials には、system prompt・共通 materials・役割ごとの materials の正本の分担を追記し、プロファイル内では materials が system prompt より優先されることを明示します。
- 38e7993: Resolve bundled Claude, Codex and Pi ACP adapters from core in monorepo and installed layouts, without silently falling back to PATH.
- 9f8999e: 既存の Issue 指定 API との互換性を維持し、セッション終了時に、resume 用の別パスを含めて実際に使った worktree を削除し、Git の管理一覧に見つからない場合は警告します。

## 0.24.1

### Patch Changes

- 73c2e20: Pi を 1.5.2 に更新し、出力上限からの回復時に tool result が孤立して会話を続けられなくなる問題を修正します。Pi の要件に合わせ、Node.js の最低バージョンを 22.19.0 に引き上げます。従来の公開要件は core が 22.0 以上、CLI / operator-agent が 22.13 以上でした。22.19 未満を使用している場合は Node.js を更新してください。

## 0.24.0

### Minor Changes

- 68acfc0: Pi operator-agent の compaction の開始と結果を活動ログに表示する。
- 7525904: conductor の MCP server は `conductor.mcp.servers` で明示的に選択するようになりました。`mcp.json` に定義しただけでは起動しません。従来利用していた server は名前を設定してください。

### Patch Changes

- f960533: Show Pi provider and summarization retry activity in operator-agent.
- 7828080: operator-agent の入力欄に現在の処理状態と経過時間を表示します。
- 325ccd0: Open question の回答をコマンドより優先し、Issue セッションの終了・再接続は slash 付きコマンドに限定します。slash なしの close / exit / reconnect は通常メッセージとして送られます。

## 0.23.3

### Patch Changes

- ebaf4ca: 一覧で harness のライブ接続を確認し、接続状態・保存 phase・Open Question・報告時刻で絞り込めるようにする。
- 1e4140b: Expose conservative live harness work status in operator session listings.

## 0.23.2

## 0.23.1

### Patch Changes

- 372f42a: Add `ensemble models show` with resolved local Pi model details and JSON output.
- 13b3576: Add repository-scoped run discovery and watch management to operator-agent, with timestamped per-run summaries and bounded GitHub pull-request details.

## 0.23.0

### Minor Changes

- c7ae0ef: `session workers messages` で Cursor Agent CLI が保存した ACP transcript を読み取れるようになりました。
- feedf32: Allow operator-agent profiles to explicitly select MCP servers from the user MCP config.
- 9f7fe53: Add one-time operator-approved secret input for worker commands.

## 0.22.0

### Minor Changes

- 30a07c0: operator-agent を専用 profile と global conversation に分離し、user session の repository scope とページングを追加します。Issue session data と旧 watch state は保全を確認できる read fallback と copy-only migration を使います。
- a161f16: Use separate upstream pi-acp versions for BYO compatibility and the builtin Pi worker runtime, with configured Pi resources, worker-scoped session storage, preserved shell home settings, and fail-closed resume behavior.
- 2b1a160: Add an interactive `ensemble setup` wizard for the conductor, with Pi/OpenAI or Cursor selection and existing authentication flows.
- 10a39b6: Make Pi the default conductor backend and resolve its default model from Pi resource settings.
- feac6a4: worker ACP modelTag に任意 tag と warning 付き default fallback を追加し、組み込み tier の fast を lite に変更します。
- 5f7d35c: Add Pi command credential registration through `settings.json.apiKeys`.
- c2e039e: Improve Pi OAuth terminal login with copyable URLs, cancellable hidden-code prompts, and provider method selection.
- 1d92b67: Conductor send の失敗後に operator-authored input を TTY で確認できるようにし、両 workflow の dispatch lifecycle と再送境界を共通化します。
- b86cabc: Add explicit API-key login modes for Pi, including secure stdin input, and expose known auth modes in status.
- 9acad5f: Retire legacy Issue-session read fallbacks and stale repoKey-based operator-agent path helpers, keep public session path helpers canonical-only, and document the explicit copy-only migration workflow.
- 9813d57: Discover and resume saved Issue sessions by canonical GitHub repository slug across clones.
- 876e215: Add live remote close and exit controls for Issue sessions through the operator-agent.
- 568746a: Export saved sessions as raw offline-analysis bundles with a manifest and SHA-256 file inventory.
- 28b94c9: 認証済み conductor を使う TTY 対話 configurator `ensemble doctor` を追加する。secret を含まない allowlist の設定確認と、同意後の user config / 明示 opt-in による project config への書き込みに対応する。

### Patch Changes

- b3b7f40: Recover workers onto a fresh ACP session when a resumed thread's encrypted history is unreadable.
- 22d4f2f: Store Issue session state under canonical GitHub slugs and preserve legacy data as read-only resume fallbacks.
- 0d8f7f5: Expose saved Issue run history and worker transcripts in operator-agent with explicit run selection.
- b54a7e7: Resolve Pi conductor history from the repository-scoped user session directory while preserving the conductor cwd and legacy fallback.

## 0.21.0

### Minor Changes

- 93378b2: Add read-only saved-session path discovery and `ensemble session list`, `show`, and `messages` commands.
- 870b7ff: `listConductorProviderHistory` に、自由文の利用側 sanitizer を差し込める契約を追加しました。
- 50312e7: 新規 Issue session の SessionResumeStore に、作成時の CLI package version を記録します。
- 13f137f: Pi ACP worker の保存 transcript を CLI から読み取れるようにします。

### Patch Changes

- 85dba07: `ensemble session workers messages` が Codex ACP worker のローカル transcript を読み取れるようになりました。
- 14ccd1d: Pi の API key 認証失敗を分類し、失敗 dispatch の内容を TTY で確認できる recovery inbox と、失敗 dispatch を再送しない安全な recovery report を追加します。

## 0.20.0

## 0.19.0

### Minor Changes

- 76ca1ec: Codex・Claude・Pi の worker ACP preset では、model catalog の model / reasoning を各 adapter の経路に渡します。Cursor の model-only 指定は、公式 CLI option `--model <model>` に catalog の値をそのまま渡すところまでを ensemble の契約とします。これは Cursor 内部で実際に選ばれた推論先を attestation するものではなく、その確認を毎回の受け入れ条件にはしません。model ID に reasoning suffix が含まれる場合の具体的な挙動は未検証で、forum #159748 の確認を [Issue #638](https://github.com/otolab/agents-ensemble/issues/638) に残しています。Cursor で別の `reasoning` または `cursorFast` を明示すると、独立した設定経路がないため worker の起動前に失敗します。`cursorFast` を省略した場合は picker capability と `fast` setter を送らず、Cursor CLI の既定選択に任せます。実際に選ばれる variant は未確認です。
- 02744e3: conductor.reasoning を設定・実行時に解決し、Pi / Cursor backend の対応状況に応じて適用または fail fast する機能を追加します。operator-agent にも共通の config / 環境変数を適用します。
- a8e1c32: セッション終了サマリに `sessionModels` を追加し、conductor / 各 worker の model 構成を TTY テキストと終了 JSON に出力します。

### Patch Changes

- 44aec4a: `runConductorSession` が CLI と同じ優先順で conductor model を解決し、factory の create / resume に適用します。
- 031392d: 同梱 profile implementer-and-reviewer-v2 の implementer worker を default model tier に揃える。
- 11244d9: dispatch hold 中や worker が idle になった後も、長時間停滞した permission の回復通知を conductor へ届けます。
- 8043c1b: conductor / worker の base プロンプトと team-conductor materials を調整する。
- f1966ef: Session resume は worktree mode と ACP preset の変更を検出し、model や env の変更は resume 拒否理由にしないようにします。旧 sidecar は従来の digest scheme を保ちます。

## 0.18.0

### Minor Changes

- f22a92a: worker の ACP model catalog で Codex の reasoning effort を指定できるようにする。

## 0.17.2

### Patch Changes

- 75b87d3: Pi の ChatGPT OAuth login に user `settings.json` の device ID を渡します。
- 3f3055f: Show pending operator messages and delivery modes above the TUI input, and log messages when dispatched to the conductor.

## 0.17.1

### Patch Changes

- 3c0c02d: 一括移行で ResumeStore と sidecar を canonical slug 側へ非破壊で複製し、移行済み session では slug を正本として選びます。YAML と operator state も選択 location に沿って読み書きし、重複診断と UDS watch / live tool の経路を保ちます。

## 0.17.0

### Minor Changes

- 5299f44: Add per-worker ACP model tags and config-backed model ID mappings.

### Patch Changes

- 26a133c: Update the bundled Codex ACP adapter to 2.3.0.

## 0.16.0

### Minor Changes

- 9841ba8: repo 単位のセッション状態、operator-agent 状態、Pi transcript を `~/.ensemble/` 配下へ保存します。旧 project 保存先からの再開・読み取り互換と、`resolveEnsemblePaths` API を追加しました。
- d771eb8: `ensemble issue` と `ensemble operator-agent` で `--config <path>` を指定し、標準 user config を指定ファイルに差し替えて起動できるようにしました。project config は独立した層として引き続き適用され、同じ項目では project 側が優先されます。

  session sidecar には解決済み config の digest を記録し、resume 時に設定変更を検出します。
  worker ACP fingerprint は env の digest のみを保持し、環境変数の値を sidecar に残しません。

- 3bbabef: Build operator-agent conductor message history from saved provider sessions and keep it available after process restarts.

### Patch Changes

- f97b815: operator-agent が Pi の認証エラー後に同じ入力を一度再試行し、TTY の `/reconnect` を専用の再接続操作として扱うようになりました。
- dc3db7b: `ENSEMBLE_USER_ROOT` で user 層の設定と session storage の保存先を指定できるようにしました。未指定時の既定値と、呼び出し側から明示された user root はこれまでどおりです。
- 2462261: `permission.pending` の判断では `request.raw` を第一ソースとして扱うよう conductor 向けの指示を明確にし、`get_tool_call` が snapshot 未登録時に参照先を返すようにしました。
- 5e92c4c: Fix resolution of bundled ACP binaries when the core package exposes only ESM entry points.

## 0.15.0

### Minor Changes

- 4b0c8aa: 稼働中 harness の conductor 成功応答と対応する inbound を一覧・listen できる API を追加します。
- 6e0ebd8: `SessionResumeStore` 名の resume API を追加します。旧 sidecar API は deprecation を明記し、1 リリース限り alias として維持します。
- f8af5dd: Persist harness activity phases and project session resume state separately from live connectivity. `--continue` now prefers close/abort sessions and skips exit sessions.

### Patch Changes

- 87ccff0: dispatch hold が続くとき、operator 向けに held event 件数を含む定期 reminder を表示する。
- e798a83: Pi conductor が 1 回の send 内の assistant usage を合算して返すようにしました。
- 8163ff0: user config から project config の読み込みを無効化できるようにし、読み込み状況を起動時に表示します。
- 58a37ce: worker 共通プロンプトに git add/commit のサンドボックス外実行と conductor 代行依頼の指針を追記する。

## 0.14.2

### Patch Changes

- 4f4088f: worker 共通プロンプトに codex-acp サンドボックスと gh 等の実行切り替えの指針を追記する。

## 0.14.1

### Patch Changes

- 126a304: operator-agent に複数 Issue session の watch pool、報告 batching / hold、live UDS observation と operator.message 連携を追加。
- 7a2fdb0: GitHub monitor の API レート制限を認証エラーと分類し、既定の poll 間隔を延長する。
- e5a39d9: Codex ACP usage の取り込みに合わせて、依存と usage の説明を更新します。
- 78b2987: Add operator message delivery modes and live UDS message sending.
- b187554: 稼働中 session の UDS から最後の conductor 成功応答を取得する API と operator-agent tool を追加します。
- 6de3ba6: Include `~/.ensemble/AGENTS.md` in worker system prompts.

## 0.14.0

### Minor Changes

- a35de08: セッション終了サマリに開始時刻と経過時間を追加し、TTY 表示にも経過時間を表示します。
- c3d6c83: 稼働中の Issue harness にセッション単位 UDS control API を追加し、operator-agent から Open Question の一覧取得と回答を行えるようにしました。終了時の dispatch drain は最大 5 秒とし、回答が保存済み・dispatch 未確認の場合は outcome unknown を返し、停止後の再送で二重回答が起きないようにします。
- c4906d7: セッションインスタンスごとの statusLine と上限付き履歴・終了 lifecycle を保存し、operator-agent の一覧取得・絞り込みに対応します。

## 0.13.0

### Minor Changes

- a19ab4a: Add structured permission briefs and tool-call snapshot lookup for the conductor.
- 05168a8: `ensemble operator-agent` と独立した operator-agent package を追加しました。TTY 対話では conductor と同じ backend・model・profile・認証設定を使い、保存済み sidecar を読み取り専用ツールから参照できます。
- 993b66e: Persist cumulative worker tool-call snapshots across session resume.
- 4ef2ec7: Dispatch GitHub monitor recovery to the conductor, coalescing recovery details with updates from the same poll.
- e24cb1b: Add a conductor tool for reporting a concise session status line.

### Patch Changes

- 55d2729: Expose per-agent token and cache details in session summaries, mark token totals as recorded usage only, and report reliable Pi compaction counts. Billing scope is conductor-only; its additive metadata remains optional in the public type for source compatibility.
- 5715bc8: Open Question の context への permission summary の自動追記をなくしました。必要な説明は conductor が質問と context に記述します。
- 9eb66ba: ADR 0031 で operator-agent 層を採用し、Phase 1 は conductor の config・backend・認証を流用して `ConductorAgent`（SDK / Pi、ACP 非採用）で動かす方針を architecture / modular-prompt に追記しました。
- c7ab17a: Persist OpenQuestionRegistry snapshots in YAML and restore them from the YAML store when resuming sessions.

## 0.12.0

### Patch Changes

- faa55f5: TTY に `/close` を追加し、Pi conductor の resumable close では stdio MCP 子プロセスを停止してから session を dispose する
- c175013: GitHub 監視の連続 retryable poll エラーを抑止し、復旧時に抑止件数を記録する
- e621fb0: Pi MCP と worker ACP の終了処理で子プロセスを停止・回収する
- b9c0e1f: Operator input の slash コマンド候補を表示し、候補表示と既存コマンド判定で同じカタログを使う
- 721341b: `permission.pending` と関連する Open Question に、ACP payload から抽出した操作概要を表示します。
- cad3ca8: `choice` の open question で自由記述回答を受け付け、選択肢に一意に解決できた場合だけ `selectedChoice` を記録します。

## 0.11.0

### Minor Changes

- 3191159: TTY TUI の既定レイアウトを `pane` から `stream` に変更します。従来のペイン分割を使う場合は `tui.layout: pane` または `ENSEMBLE_TUI_LAYOUT=pane` を指定してください。stream では scrollback 閲覧中に新着ログで末尾へ戻る場合があり、通常の幅変更では既追記行は再折り返しされません（[operator-input.md](https://github.com/otolab/agents-ensemble/blob/main/docs/operator-input.md)、[ADR 0015](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0015-cli-tui-library.md)）。

### Patch Changes

- 76ce635: Make `implementer-and-reviewer-v2` the bundled default team profile.
- 1685822: Record open-question `yes_no` answers as three-way assent and add choice questions with a canonical selected option id. Existing sidecars remain readable, and legacy `approved` values are restored unchanged rather than recalculated; new `approved` values are derived only for permission-linked `yes_no` questions.
- 8ee983a: conductor 基底プロンプトで自律性とオペレータコミュニケーションの方針、harness イベント、GitHub 監視、permission の記述を整理する。
- 93fff85: Add opt-in lazy ACP worker attach with sleeping worker status and preserve eager startup by default.
- fd97be2: エージェント向けプロンプト・team materials の「正本」表現を source of truth 等に置き換える。
- c190760: Support profile-independent user instructions for conductor sessions.
- 4b34c5f: Keep isolated worktree cleanup failures as warnings without changing the session exit code.

## 0.10.1

### Patch Changes

- e5c859d: Pi 依存（`pi-agent-core` / `pi-ai` / `pi-coding-agent` / `pi-codemode`）を 1.2.0 に揃え、npm global install 時に `pi-codemode@1.2` と `pi-coding-agent@1.0` が混在して CLI 起動できなくなる問題を解消する（#426）。

## 0.10.0

### Minor Changes

- a4f121d: ensemble config の `acp.env` を追加し、codex-acp 等 spawn 時に env をマージ（builtin preset → config `acp.env`）。team profile の `acp` / `workers[].acp` は削除（YAML に残すと load 時エラー）。resume フィンガープリントに `env` を含め、legacy sidecar（env なし）は env 比較をスキップ。

### Patch Changes

- 915c6b0: ADR 0028 を追加し、worker ACP 認証の既定を移譲、conductor は ensemble auth 標準と `!command` 移譲を明文化する（実装は #421）。
- fda0b73: Extend the permission deadlock warning threshold to five minutes and notify the conductor with a low-priority stall event while preserving the operator warning.
- a83dbf9: worker ACP の codex 既定 authenticate を skip（移譲）に変更し、profile / worker `acp.authenticate` で管理モードを opt-in 可能にする（ADR 0028）。

## 0.9.3

### Patch Changes

- ensemble config の `acp.env`（string map）を追加。codex-acp 等 spawn 時に builtin preset env → config `acp.env` の順でマージ。resume フィンガープリントに `env` を含め、legacy sidecar（env なし）は env 比較をスキップ。**破壊的変更**: team profile の `acp` / `workers[].acp` を削除（YAML に残すと load 時エラー）。移行は [config.md](../../docs/config.md#team-profile-acp-の削除)。
- 9fd9d71: 既定の harness telemetry を conductor 境界・障害系の要約に絞り、`--verbose` / `CONDUCTOR_VERBOSE` / `conductor.verbose` で詳細表示を復活します。
- 140e8ff: conductor 基底プロンプトを調整（進行・引き渡しの objective、open question の位置、状態照会 subsection の整理）。
- dac599b: Pi conductor の skill を Pi 標準の `DefaultResourceLoader` discovery に載せ替え、profile の `conductor.piSkills`（既定有効）で無効化できるようにします。

## 0.9.2

### Patch Changes

- eb5a039: Issue 文脈に GitHub オペレータ login（`@me` の実体）を載せ、conductor プロンプトでオペレータ本人の GitHub 投稿を TTY 入力同等と扱う旨を明記します。
- 498b1b8: Pi conductor の headless 経路で、`.ensemble/pi/settings.json` の `compaction.*` と `branchSummary.*` を user / project 層から解決して適用します。transcript の保存先は引き続き harness が管理します。
- 5b9ee96: Pi conductor の headless 設定をコード上の allowlist に基づいて適用し、`.ensemble/pi` と Pi SDK の project settings の境界を明確化します。`compaction` / `branchSummary` の再適用ポリシーも create / reload / resume のライフサイクルに合わせて統一します。
- b049653: Profile の `conductor.builtinTools` で Pi / Cursor conductor の built-in coding tools を制御できるようにします。省略・未指定は有効で、`false` のときだけ無効になります。

## 0.9.1

### Patch Changes

- 4ee10c6: Pi conductor now resolves `!command` API keys in `models.json` and `settings.json` using Pi's standard configuration behavior.

## 0.9.0

### Minor Changes

- 1b908ef: Migrate the Pi conductor backend to the Pi 1.x AgentSession SDK and its official MCP extension. This is a breaking change for Pi conductor MCP configuration: SSE servers are no longer supported, MCP tools use Pi's `mcp__<server>__<tool>` names, and HTTP OAuth/resource tools are handled by the official extension.

## 0.8.0

### Minor Changes

- c4d9ec5: Pi conductor を `AuthStorage` / `ModelRegistry` と統合し、`ensemble auth login|logout|status`、実行時 OAuth refresh、`ensemble models list` を provider 単位で利用できるようにする。

### Patch Changes

- f81ccc2: GitHub CI 通知を commit SHA ごとの `running` / `failed` / `completed` 集約状態の遷移として扱う。
- 4485f04: conductor プロンプトでオペレータ対話の優先条件と Open Question 経由のエスカレーションを明記する。
- 5d9199b: worker failure や teardown 後に残った stale な `permission.pending` の dispatch を防ぎ、cleanup の発生順と対象 requestId を観測できるようにする。
- 78c2461: conductor が明示登録した GitHub PR の監視を解除できる `unregister_github_watch` ツールを追加する。

## 0.7.0

### Minor Changes

- 30378d8: Extract the backend-neutral ConductorAgent interface and factory, and move the default implementation behind the Cursor SDK backend.
- 4bbfd69: Add configurable Cursor/Pi conductor backend selection, sidecar backend persistence, and resume mismatch validation. Pi selection remains an explicit unsupported stub until #352.
- c1ed2be: Add the backend-neutral ConductorTool registry and Cursor SDK adapter for conductor harness tools.
- d35e885: Add the Pi conductor backend with native system prompts, harness-tool adapters, and Pi file-based model/auth configuration.
- 2497e75: Load the resolved ensemble MCP configuration into the Pi conductor through a pinned MCP bridge, alongside the existing Cursor SDK path.
- c499139: Wire the Pi conductor to user/project `.ensemble/pi` resources, including local extensions, while retaining the fixed harness and MCP tool loadout.

### Patch Changes

- 72e21fd: Detect GitHub CI completions from normalized check-state differences instead of run identities, while preserving bootstrap and retry behavior.
- b23cbb0: Persist Pi conductor transcripts and restore them for `--continue` / `--resume` with the existing sidecar agent id.
- 1cd7865: Ensure dispatchable worker completion and failure events are delivered before a conductor session stops, regardless of which event source triggered the preceding send.
- a1b685b: Warn when isolated worktree cleanup is skipped or fails, and retry transient cleanup failures after `/exit`.

## 0.6.5

### Patch Changes

- 882e3f9: conductor の Connection stalled 時に in-process transport 再接続を試行し、オペレータの `/reconnect` コマンドを追加する。
- 46b836c: Keep TTY issue sessions alive for post-loop permission requests and reject late teardown requests safely.

## 0.6.4

### Patch Changes

- e1bba76: GitHub monitor の CI 完了通知で、CheckRun の弱い runKey（URL / 名前フォールバック）が poll ごとに揺れて同じ完了を毎回 `github.update` として再送する問題を修正。
- dbe70a4: base-module のチーム運用 instructions を profile materials に移し、worktree 解決（isolated / in_repo）を terms に追記。同梱 `implementer-and-reviewer-v2` profile を追加（kind 別 materials 分割）。

## 0.6.3

### Patch Changes

- c7bfa82: conductor が `prompt_worker` で worker を dispatch した直後に自律ループが停止し teardown が始まる問題を修正しました。outbound dispatch 件数の追跡と `runningCount` の同期更新により、worker 完了を待ってから停止判定します。
- 8a6c457: profile materials に `kinds` を指定し、agent kind ごとに Prepared Materials を絞り込めるようにしました。
- cca77ad: ACP の pipe 切断時に JSON-RPC write error が未処理例外にならず、進行中の worker ラウンドへ伝播するようにしました。

## 0.6.2

### Patch Changes

- e69df17: base-module の methodology / instructions を整理し、harness 経由の worker 往復と常駐を明文化。conductor-base の harness 定義重複を解消。
- 612c94b: `--continue` 再開時に initial conductor send が `permission.pending` を塞ぎ calling/thinking で固まる問題を修正しました。resume 時は `skipInitialSend` を配線し、worker イベントを即時 dispatch します。

## 0.6.1

### Patch Changes

- 13b6026: conductor の Cursor SDK local agent が Cursor settings.json の proxy 設定を利用するようにしました。
- e8503b2: conductor プロンプトに open question の一問一答形式を明記し、作業開始前に Issue へ作業方針をまとめる手順を team profile に追加しました。
- 075b9a6: dispatch hold 中の `permission.pending` を held buffer に積み、release 時に他の trigger とまとめて conductor へ dispatch するようにしました。
- c652456: GitHub PR 監視で CI の再実行を run 単位で検知し、登録直後の bootstrap poll でカーソルを初期化するようにしました。
- 5f56e40: ACP worker の失敗時に pending permission を deny して inbox waiter を解消するようにしました。

## 0.6.0

### Minor Changes

- 966e3c6: Add the `register_github_watch` conductor tool for explicitly monitoring pull requests that GitHub Search has not indexed yet.
- 9aef597: Add the conductor `set_dispatch_hold` tool to batch trigger events while keeping operator and permission dispatch immediate, with TUI visibility in both layouts.

### Patch Changes

- aac4ba4: Improve operator-facing `permission.pending` representations for ACP payload variants and share the renderer through core between CLI output paths.
- 7f8aa67: Allow conductor sessions to receive MCP config options for test isolation.
- 41ba1f2: Add `tui.layout` and `tui.forceHyperlink` to `.ensemble/config.yaml`, resolved with the same env-over-config precedence as other Phase 1 settings.

## 0.5.3

## 0.5.2

### Patch Changes

- ced9195: conductor（Cursor SDK）向け MCP 設定の user / project 読み込みと inline 配線を追加。
- 299fce5: Use Codex ACP's normal Agent mode by default, preserve backend permission options, and return their semantic allow/deny option IDs.
- a231f12: post-loop 待機中も GitHub 更新を conductor へ配送し、状況把握ターンとして処理できるようにする。
- 04625ce: 同梱 team profile（implementer-and-reviewer）の conductor 向けに、引き渡し時の心得を追加。Issue / PR を conductor の成果物として扱い、達成不可と判明したときのオペレータへの説明責務を明記する。

## 0.5.1

### Patch Changes

- 54540a6: worker ACP attach 時の `authenticate` を preset 別に解決する。`codex` は `chat-gpt` で Codex CLI ログインを再利用、`claude` / `pi` は skip、`cursor` は `cursor_login` 維持。

## 0.5.0

### Minor Changes

- 07ce6c8: built-in ACP preset（`claude` / `codex` / `pi`）の `npx` 起動を廃止し、`optionalDependencies` 同梱 bin → PATH → 明示エラーの順で spawn する。spawn 前に外部 CLI（`agent` / `pi` 等）の存在チェックと install 手順付き fail fast を追加。
- 1c2df6e: `.ensemble/config.yaml` を Phase 1 キー（profile / conductor / acp / session / github.monitor）まで拡張し、解決順 `CLI > env > project config > user config > コード default` を `resolve*Setting` とテストで統一。`ensemble issue` が config 既定を参照する。ドキュメント・ADR 0020 追加。
- 8b8fbaf: `.ensemble/config.yaml` の 2 層解決（user → project deep merge）と `loadEnsembleConfig` API を追加。GitHub 認証解決 API（`resolveGitHubAuthToken`）が `github.auth.allowGhAuthTokenFallback` を参照する。`ensemble issue` 起動時に config を読み込む。
- 825ddb6: GitHub 情報取得を `gh` CLI から REST / GraphQL API 直接呼び出しへ移行。`GITHUB_TOKEN` / `GH_TOKEN` 設定時は `gh` 未インストールでも Issue 取得・GitHub 監視が動作する。認証フォールバックとして `gh auth token` のみ残す。GitHub 認証失敗時は conductor 認証と区別された `[github-auth]` 復旧ヒントを表示する。

### Patch Changes

- c90fe10: GitHub 監視 poll のパース防御・フェーズ単位エラー分離・`monitor_error` 構造化（`phase` / `prNumber` / `cause` / `retryable`）を追加。`runGh` の認証・rate limit・リポジトリアクセスエラー分類を改善。

## 0.4.1

### Patch Changes

- e57a7a5: `/exit` 後のプロセス残留を解消（GitHub monitor poll タイムアウト・teardown 段階表示・Ctrl+C ガイダンス）
- 778f4a4: 同梱 team profile（implementer-and-reviewer）の conductor / implementer プロンプトを更新。マージ可否判断・未解決問題のエスカレーション・人間への引き渡し手順を明確化し、implementer に「手順の正本」への疑念の報告指針を追加する。

## 0.4.0

### Minor Changes

- f730b16: worker ACP built-in preset に `pi`（`npx -y pi-acp`）を追加。profile / `--default-acp-cli` / `ENSEMBLE_DEFAULT_ACP_CLI` から選択可能。制限事項は ADR 0019 参照。
- d467dc9: worker ACP spawn を profile / CLI / 環境変数で切り替え可能にした。built-in preset（cursor / claude / codex）、custom command、resume 時の spawn 不一致検知を追加。

### Patch Changes

- d263bf4: `/exit` 後にプロセスが固まる問題を修正。post-loop 開始直後の `/exit` レース、自律ループ中の in-flight conductor send 待ち、明示終了時の `getUsage` 待ちを解消。

## 0.3.2

### Patch Changes

- e6f8dbc: 同梱 team profile（implementer-and-reviewer）の conductor プロンプトを更新。人間へのエスカレーション表にシステム外境界の行を追加し、終了判断と引き継ぎ手順を明確化する。
- c163a10: post-loop 待機時の observation 文言を「自律作業が一段落しました。」に短縮する（`/exit` 案内は入力欄ヒント等に委譲）。

## 0.3.1

### Patch Changes

- c9baa35: workspace が存在しない（またはディレクトリでない）team profile を `unusable` として一覧表示し、`loadProfile` / `--profile` 起動前に拒否する。`ensemble profiles list` は `[unusable]` と issues を表示し、`--json` に `availability` / `issues` を含める。
- 08fba5f: profile の `workers[].workspace` で `~` / `~/...` を homedir() で展開するようにした。

## 0.3.0

### Minor Changes

- febd6b9: `--profile` 未指定時に環境変数 `ENSEMBLE_DEFAULT_PROFILE` でデフォルト team profile（名前またはパス）を指定できる。CLI `--profile` が環境変数より優先される。
- 1ca6c84: team-profile の 4 層名前解決を追加（project `.ensemble/teams/` > user `~/.ensemble/teams/` > bundled > legacy）。`listTeamProfiles` / `resolveTeamProfilePath` API、組み込み default の内部名 `implementer-and-reviewer`（`default` エイリアス維持）、CLI `ensemble profiles list` を追加。
- aebe79e: profile の `workers[]` に optional な `workspace` を追加し、worker ごとの ACP 起動 cwd（`agent acp` の `session/new` / `session/load`）を指定可能にした。未指定時は従来どおりセッション共通の Issue worktree を使用する。

### Patch Changes

- 61e2aa4: default プロフィールと ensemble base モジュールのプロンプト分担を調整（persona / objective / instructions の整理）
- 2089a6a: `/exit` 入力後の応答性を改善（fast path teardown・即時 UI フィードバック・worker cancel）
- ddbd826: セッション終了サマリを統計中心に変更。TTY はテキスト（stderr）、非 TTY は JSON（stdout）。`sessionUsage`・`responsePreview`・`--summary-format` / `--include-full-response-text` を追加。conductor `getUsage().cost` は取得時のみ `sessionUsage` にマージ。

## 0.2.1

### Patch Changes

- 2bde484: ACP `session/update` の `harness.worker.acp.update` と `conductor.send.progress` を活動ログ / stderr から除外し、Workers ペインにフェーズ変化時のみ活動ヒントを表示（#161）
- 4a8088f: post-loop 待機中に GitHub Issue コメント（`issue.comment`）で SessionDriver を再開し、conductor ターンを起動できるようにする
- 0c366f6: `gh pr view` の `statusCheckRollup` に含まれる `StatusContext` を正規化し、CI 監視 poll の `monitor_error`（`toUpperCase`）を修正

## 0.2.0

### Minor Changes

- facc478: ACP `session/update` を harness テレメトリ（`harness.worker.acp.update`）と TUI Workers 欄に配線。`dispatchMode` 型骨格を追加（#148 フェーズ 1）
- c74fe5f: `agents.<kind>` の system prompt 拡張を modular-prompt YAML（`prompt` / `promptFile`）に統一。`systemPrompt` / `systemPromptFile`（markdown 含む）を削除。

### Patch Changes

- 6ffaf55: イベント型を `conductor/session/events/` に分割。`SessionLogEvent` / `SessionEvent` の正本モジュールを追加し、共有 payload 型・型グループ定数（`ALL_SESSION_LOG_EVENT_TYPES` 等）を公開 export。内部の `isConductorSendEvent` を削除（公開 API には含まれていなかった）。
- 42c9bc1: `index.ts` をドメイン別 barrel に分割。`WorkerSession.startWorkers()` を追加し `bootstrap()` を deprecated に。GitHub monitor の `bootstrapOnly` を `initialCursorPoll` に rename。`@agents-ensemble/core/testing` subpath を追加。`SessionSummary` とテスト API のルート export に deprecated 注記。
- be3891d: TUI Workers 欄を `list_workers` と整合させるため `harness.session.workers` / `harness.worker.state` を追加し reducer を強化（#147）
- badab66: `WorkerLifecycleState` / `WorkerDisplayStatus` と `mapHarnessToDisplayStatus` を公開 export。`WorkerHarnessState` は deprecated alias として維持。

## 0.1.1

### Patch Changes

- 9d2863c: `js-yaml` を core の runtime dependencies に移し、グローバル install 後の `ensemble` 起動を修正

## 0.1.0

### Minor Changes

- d5ce3ef: npm 公開と changeset ベースのリリースフロー（modular-prompt 踏襲）を整備

### Patch Changes

- 124bdba: publish 時に prepublishOnly が dist を再生成するよう tsc --build --force を使う
