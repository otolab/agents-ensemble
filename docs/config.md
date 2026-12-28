# ensemble 共通設定（config.yaml）

> **正本:** `.ensemble/config.yaml` の配置・書き方・スキーマと conductor MCP 設定。本書以外の設定層の一覧・解決パターンは [settings.md](settings.md) を参照します。

`.ensemble/config.yaml` は `ensemble issue` harness の設定の正本。team-profile（`profile.yaml`）や conductor backend の認証とは別系統です。`ensemble operator-agent` はこの設定・team profile を読み込まず、専用の `~/.ensemble/operator-agents.config.yaml` を使います（本書の [operator-agent 設定](#operator-agent-専用設定) を参照）。

conductor の MCP server はこの config.yaml で選択し、定義は別の JSON ファイルで管理する（下記の [Conductor MCP 設定](#conductor-mcp-設定mcpjson) を参照）。

## YAML の互換性

config と team profile の YAML では、merge key（`<<`）は展開されません。既存ファイルで使っている場合は、必要な値を明示的に書いてください。

例えば `conductor: {<<: {backend: cursor}}` はエラーにならず、`backend` が設定されません。ほかの設定層や profile に指定がなければ、`cursor` ではなく既定の `pi` が使われます。`conductor: {backend: cursor}` のように書き換えてください。

## 配置と解決順

| 層 | パス | 優先度 |
|----|------|--------|
| プロジェクト | `<repoRoot>/.ensemble/config.yaml` | 読み込み有効時に選択された user config を上書き |
| user config（明示指定時） | `--config <path>` | 標準 user config の代わりに user 層として読み込む |
| user config（標準） | `~/.ensemble/config.yaml` | `--config` 未指定時に user 層として読み込む |

- 設定層は **deep merge**（コード内 default → 選択された user config → project config）。project config の読み込みが有効な場合、同一キーは project 側が優先
- `--config` 指定時は `~/.ensemble/config.yaml` を読み込まず、指定ファイルを user 層の代替として扱う。`--config` は ensemble 本体のトップレベルオプションであり、config を読むコマンドでは `ensemble --config <path> <command>` の形でも指定できる。サブコマンド位置（`ensemble <command> --config <path>`）にも指定でき、両方ある場合はサブコマンド位置が優先される。`doctor` / `doctor check` / `setup` では `--config` は読取・解決文脈にだけ効き、書込先は標準 user config のまま（doctor の `--project` 時は project config）。`operator-agent` / `operator-workspace-maintain` / `session scheduling-stats` ではトップレベルの `--config` は無視され、サブコマンド位置の指定が従来どおり operator-agent 用 config の意味を持つ
- project config は project が許可済みで、選択された user config の `config.loadProjectConfig` が有効な場合だけ読み込む。`--config` は標準 user config の値を引き継がないため、明示ファイルにこのキーがなければ default の `true` が使われる
- `--config` の相対パスはコマンドを実行したディレクトリを基準に解決し、`~` / `~/...` は home に展開する。指定先が存在しない場合は起動エラー
- config ファイルが無い場合は **コード内デフォルト**
- CLI・環境変数と config の優先順位は項目ごとに異なる。例外を含む一覧は [settings.md](settings.md) を参照

表の `~/.ensemble` は既定の Ensemble user root です。非空の `ENSEMBLE_USER_ROOT` を指定すると標準 user config もその root 配下の `config.yaml` になります。core API の明示 root / home を含む解決順とテスト時の注意は [settings.md](settings.md#設定の層)、[testing-strategy.md](testing-strategy.md#setup-と環境変数) を参照してください。

選択された user config の `config.loadProjectConfig: false` を指定すると、project config を読み込まず user 層までで解決します。既定値は `true` です。この制御キーは user 層でのみ有効で、project 側に同じキーを書いても無視されます。`--config` を使う場合は明示ファイル内の値が有効になり、標準 `~/.ensemble/config.yaml` の toggle は読み込まれません。project config を読み込んだ場合は絶対パスを、user 設定でスキップした場合はその旨を起動時に stderr へ表示します。project config が無く、読み込みが有効な場合は表示しません。

`config.loadProjectConfig` は project 層を読むかどうかを選び、`--config <path>` は user 層に使うファイルを選びます。project が未確認・拒否の場合は toggle にかかわらず project config を読みません。明示ファイル自体は user 層として読みます。root・状態確認・判断の変更方法は [project の信頼判断](settings.md#project-の信頼判断) を参照してください。

### 設定項目ごとの解決順（Phase 1）

すべての Phase 1 キーで次の順序を **実装・テストで固定**している:

```
CLI 明示指定 > 環境変数 > project .ensemble/config.yaml（読み込み有効時） > 選択された user config > コード内デフォルト
```

project 層が無効な場合は、CLI 明示指定 > 環境変数 > 選択された user config > コード内デフォルトで解決します。

一回の起動で user config を切り替える場合は、任意の YAML ファイルを指定します。指定ファイルは標準 user config の代わりに読み込みます。project config は別層として適用され、同じ項目があれば project の値が優先されます（project 層を無効にする場合は、選択された user config で `config.loadProjectConfig: false` を指定します）。

```yaml
# ~/.ensemble/litellm.config.yaml
conductor:
  model: YOUR_LITELLM_MODEL_ID

acp:
  defaultPreset: codex
  env:
    MODEL_PROVIDER: litellm
```

```sh
ensemble issue 42 --config ~/.ensemble/litellm.config.yaml
# トップレベル形でも同じ代替 config を解決できる
ensemble --config ~/.ensemble/litellm.config.yaml doctor check
```

token などの秘密情報はこのファイルへ平文で書かず、provider が参照する環境変数や認証ストアで管理します。

`loadEnsembleConfig(repoRoot, { configPath })` はコード内 default → 選択された user config → project config（読み込み有効時）の順で merge した `EnsembleConfig` を返します。`configPath` がなければ標準 user config を user 層として使います。明示指定ファイルにない項目はコード内 default から引き継ぐため、標準 user config の値は漏れません。`config.loadProjectConfig` は選択された user config から解決し、明示ファイルにも指定できます。project config 内の同名キーは無視されます。各 `resolve*Setting` はその merged config を **config 層**として参照します。

`conductor.backend` はこの共通順序の例外です。CLI / 環境変数による上書きはなく、選択した profile の `profile.conductor.backend` > merged config（project > 選択された user config）> `pi` の順で解決します。Cursor SDK を使う場合は config または profile に `backend: cursor` を指定してください。

`ensemble issue` は GitHub monitor / Issue コンテキスト取得より前に config を読み込みます。`ensemble operator-agent` は専用 config を読み、`--config <path>` で選択できます。この指定に対応する環境変数は設けていません。`--profile` は選択した config 内の profile を選びます。

## operator-agent 専用設定

operator-agent は既定で `~/.ensemble/operator-agents.config.yaml` を読みます。`--config <path>` を指定すると、そのファイルだけを読み込みます。path は起動時の current working directory を基準に解決し、`~` / `~/...` はユーザ home に展開します。明示したファイルが存在しない場合は起動エラーです。

既定 config の state は従来どおり `~/.ensemble/operator-agents/<profile>/` に保存します。明示指定した config が既定 config と同じ実ファイル（相対・絶対 path や symlink の別名を含む）なら、この legacy directory を共有します。それ以外の config は、`realpath` で得た config file path の SHA-256 を識別子にして `~/.ensemble/operator-agents/.config-scopes/<hash>/<profile>/` を使います。識別はファイル内容ではなく canonical path に基づきます。同じ内容の別ファイルは別 namespace になり、hard link も別 path なら別 namespace です。namespace directory は profile 名として使えない隠し名にしており、既存の有効な profile 名と衝突しません。workspace、watch state、scheduling events、およびそれらの lock はこの namespace に属します。profile 名は安全な単一 path segment でなければなりません。

相対 Pi path は共通設定なら `~/.ensemble/`、profile の `pi.projectDir` なら選択 workspace を基準にします。既定 config の path と namespace は従来のままなので、既存 workspace の内容も同じ場所から引き続き利用されます。

Pi conductor の `conductor.pi.extraction.model` は、履歴抽出に使う物理 `provider/model` です。省略時は conductor 起動時に実際に解決されたモデルを継承します。conductor 自身が抽出先を選ぶことはできません。既定モデルが virtual、または custom model で `contextWindow` / `maxTokens` が明示されていない場合は抽出できません。別モデルへの自動切り替えは行いません。抽出時の条件と認証は [セッション記録](session-logging.md#pi-conductor-の記録区間から情報を抽出する) を参照してください。

`stageMaxTokens` は各段の出力要求の安全上限を指定します。既定値は段目標の約3倍の `topics: 15000`、`continuation: 9000`、`instructions: 6000` です。正の安全な整数を指定し、指定しない段には既定値を使います。不正な値や未知の段名は設定エラーになります。conductor の user / project 設定、operator-agent の common / profile 設定はいずれも段ごとに上書きします。明示値が目標より低い場合もその要求値を尊重するため、出力が早く切れる可能性があります。

これらは SDK への要求値であり、モデルの `maxTokens`・context window・provider adapter の thinking の扱いにより、実際の要求上限や本文に使える余地は変わります。上限を上げても必要情報の保持や checkpoint の品質は保証されず、生成時間やコストが増える可能性があります。段別診断の `sdkRequestedMaxTokens`、`requestMaxTokens`、`providerOutput`、`stopReason` は利用可能な情報に応じて表示されます。

Ensemble 設定は選択された user config → project config の順に読み、project が同じ項目を上書きできます（project 読み込みは user の `config.loadProjectConfig` で無効化できます）。抽出のモデル ID は起動時に決まりますが、各新規抽出は Pi の user/project resources を読み直します。同じ ID の `models.json` の `baseUrl` や認証設定が変われば、実際の接続先も変わり得ます。モデル ID の固定は URL や認証先の固定ではありません。

conductor の `conductor.pi.compaction` と operator-agent の `common.pi.compaction` で、ensemble の compaction を設定します。operator-agent は `profiles.<name>.pi.compaction` で項目ごとに上書きできます。`model` に物理 `provider/model` を指定すると、3段すべての fork にそのモデルを使います。省略時は直近 assistant 履歴のモデル、履歴に該当する応答がなければ live session のモデルを使います。実行時の状態によって解決できない場合や virtual model の場合は失敗します。指定モデルの custom 定義には `contextWindow` と `maxTokens` を明示してください。fork の thinking level は対象モデルに合わせて Pi が調整します。モデルの指定や呼び出しに失敗しても、本体モデルへ自動で切り替えません。

compaction の量とタイミングは、次の3つの値で調整できます。いずれも token 数です。

| 設定 | 意味 |
|---|---|
| Pi `settings.json` の `compaction.reserveTokens` | context window の残り余白。Pi 標準の壁として run の途中にも適用される。ensemble は値を変換しない |
| `compaction.thresholds.highMark` | run 終端の context がこの値を**超えた**ときに圧縮するライン |
| `compaction.thresholds.lowMark` | Pi の `keepRecentTokens` に渡す、直近の履歴を残す基準 |

thresholds は conductor では `conductor.pi.compaction.thresholds`、operator-agent では `common.pi.compaction.thresholds` または `profiles.<name>.pi.compaction.thresholds` に置きます。各値は 0 以上の安全な整数で、片方だけの指定もできます。user → project、common → profile で値ごとに上書きし、解決後に `lowMark >= highMark` なら設定エラーです。両方未指定なら従来どおりです。

`highMark` は Pi の `agent_end` 内では圧縮せず、retry、標準 compaction、queued continuation が終わった `agent_settled` で最新 usage を確認します。値が一致した場合や、直前の圧縮後など usage が不明の場合は発動しません。同じ終端で Pi の標準 compaction が試行された場合も重ねて発動しません。Pi の `ctx.compact()` を使うため reason は `manual` と記録されますが、開始時に `highMark` による自動発動であることも表示します。圧縮が失敗しても同じ終端では再試行せず、次の run 終端では改めて判定します。`highMark` が小さすぎる場合、次の応答でも超過して run ごとに圧縮されることがあります。

`highMark >= contextWindow - reserveTokens` の場合は、実効モデルと値を示す警告を出します。モデル切替や virtual model の routing 後も評価し、同じ組み合わせの警告は繰り返しません。virtual model の窓は直近の routed model、reserve は Pi と同じ selected model の設定を使います。

`lowMark` は settings.json の通常 `keepRecentTokens` と `modelOverrides` 内の同項目より優先され、highMark による圧縮だけでなく、Pi の標準自動・手動 compaction にも適用されます。`reserveTokens` や model override の他の値は変えません。ensemble の要約が実行される場合、保持原文の Pi と同じ token 見積りは、実効 `keepRecentTokens` が正ならその値未満、0 なら保持なしになります。tool call と結果を分けない境界で調整するため、残る量は指定値より少なくなることがあり、見積りと実際の token 数も一致するとは限りません。`compaction.enabled: false` は ensemble の要約を Pi 標準に委譲し、保持位置は Pi 標準に従いますが、thresholds は有効です。Pi settings の `compaction.enabled` は Pi 標準の自動圧縮を制御し、highMark からの manual API の発動とは別です。

`maxWorkReferences` は checkpoint の Work References に載せる作業単位の上限です。既定は 5 件、0 は非表示で、0 以上の安全な整数を指定します。conductor は `conductor.pi.compaction.maxWorkReferences`、operator-agent は `common.pi.compaction.maxWorkReferences` および `profiles.<name>.pi.compaction.maxWorkReferences` に設定します。project / profile は対応する user / common の値を上書きします。cut より前に開始した単位から新しい順に選び、開始 entry ID と開始時の `statusLine` を載せます。これは cut 時点の最新状態ではありません。曖昧な tool call ID のため一覧を特定できないときは参照を推測せず compaction を続け、参照不能と表示します。state 診断では `disabled` / `empty` / `unavailable` / `included` と件数を区別します。それ以外の参照生成エラーは compaction の失敗として扱います。

`toolResultTruncateTokens` は各 tool result 一件の本文合計に対する推定上限です。既定は **2,000 tokens**、省略マーカーを収めるため **32 以上の安全な整数**を指定します。0・負数・非整数・文字列は設定エラーです。conductor は `conductor.pi.compaction.toolResultTruncateTokens`、operator-agent は `common.pi.compaction.toolResultTruncateTokens` と `profiles.<name>.pi.compaction.toolResultTruncateTokens` を使い、project / profile の明示値が user / common に優先します。複数 text block と省略マーカーを合算し、画像は既存の compaction 用予約（1枚1,200 tokens）で見積もります。上限内の結果は変更せず、超える場合は通常テキストの先頭・末尾を残して中間に省略マーカーを入れます。画像など変更できない部分だけで上限を超える場合は送信前に停止します。provider の実 token 数の上限ではありません。この前処理は要約方式と独立しており、通常の本体送信には適用せず、ensemble の要約拡張が有効な利用先に適用します。

既定の有効時は、Pi の cut と直近保持を使い、前回 checkpoint と新しい履歴から Topics・最新 Continuation・明示指示を更新します。checkpoint 全体の約10,000 tokens を目安に、段ごとの出力目標を Topics 5,000、Continuation 3,000、明示指示 2,000 tokens とします。段の判定値が目標を超えたら、元入力と初回指示を保ったまま、過去の結果と縮小指示を末尾に積んで再生成します。初回を含め最大3回です。3回目も超過した場合は後続段を止め、最後の採用可能な候補を不完全 checkpoint に残します。

ensemble 側の compaction 入力・state 診断と `extract_session_range` の分割予算には `gpt-tokenizer` の `o200k_base` による共通の文字列推定を使います。compaction の出力予約にはこの入力推定と Pi 既存の context margin / clamp を使い、利用可能な過去の assistant usage は Pi の基準に従って優先します。画像は Pi の既存予約を用いた概算です。provider 固有の framing・tokenizer・画像 token は一致を保証せず、provider usage の実測値とは別です。Pi 標準の compaction 発動条件と adapter 内部の推定・thinking 調整は変更しないため、送信時の上限が ensemble の入力推定だけで決まるわけではありません。ensemble の要約時は Pi の cut を出発点に上記の保持量を満たす境界まで進めます。usage がない場合の他 backend の UTF-8 byte 近似も変更しません。

公開の `compaction.mode` 設定はなく、指定すると設定エラーです。現在は truncate のみを実装し、tool result の共通前処理と方式選択の境界を内部で分けています。旧 `chunkedCompaction` は受理しません。`enabled` と `stageMaxTokens` を `compaction` に移し、無効だった `chunkTokens` は削除してください。3段は同じ前 checkpoint と cut 前の新しい原文を読み、保持 suffix は読みません。Topics は自由文で、旧形式の Topics を含む前 checkpoint の有用な内容を引き継ぎます。旧 checkpoint に過去に混入した時点の修復・破棄・巻き戻しは行いません。そのため旧要約に混入済みの情報は引き続き残り得ます。新しく読む原文は cut より前に限定し、保持部分の後の完了・取消・指示変更は checkpoint に先取りせず、保持原文で確認します。履歴は保持し、`keepRecentTokens` の独自既定値は設けません。`lowMark` 未指定時も Pi の実効設定・既定値を保持量の基準にします。3段の共通 prefix は cache に利用できますが、cache hit は保証せず段ごとに観測します。checkpoint の見出しはコードが生成し、Topics と Continuation の下に Work References・Explicit Instructions・Files を配置します。Files の累積と既存の上限は変更しません。

大きさの判定には取得できた provider の output usage を優先します。これは reasoning を含む場合があり、保存される本文の token 数とは限りません。取得できない場合は ASCII 4文字を1 token、それ以外の Unicode code point を1 token とする近似を使います。モデル固有の tokenizer や非表示の reasoning は数えないため、いずれも本文の厳密な上限は保証しません。判定値と計測元は段別ログで確認できます。

各段の入力は指示・tools を含む選択後の fork context と出力要求に対し、モデルの context window、共通推定と Pi SDK の余裕を使って調整します。選択前の全文 usage は編集後の入力には流用しません。推定は provider の実測や上限保証ではありません。tool result の前処理後も入力推定がモデル窓に達する場合は、巨大な通常テキストを truncate します。判定は message 単位で、system・段の指示・再生成の draft 等を固定部分とし、既存 SDK margin と出力予約を確保した残りの会話枠より、**一件の message 内の編集可能な text 合計**が大きいものだけを対象にします。block 一件ごとではありません。署名付き text、thinking、tool call 引数、画像は切りません。対象 message の通常 text は先頭・末尾を残し、中間に省略を明示します。複数の巨大 message がある場合は、変更しない内容とマーカーを残した後の余地を均等に割り当てます。多数の小 message を一般的に間引くことはしません。

この処理は初回・各段・再生成の最終送信 context のコピーに適用し、原文の transcript は変更しません。省略マーカーも最終入力推定に含みます。モデル窓未満の通常入力では、承認済みの tool result 上限以外は従来の output clamp を維持します。出力予約は段の要求値とモデル上限を使い、budget-based Anthropic thinking では thinking 分を一度だけ加えてモデル上限までとします。margin は既存 SDK clamp の判定を使い、入力推定から重ねて差し引きません。provider adapter はさらに送信値を調整し得ます。

固定部分・巨大な構造化引数・非テキスト・多数の小 message などにより収まらない場合は、原因を示す `input-budget` として送信前に停止します。採用可能な候補も先行成功段もなければ新 checkpoint を保存せず、その compaction による overflow 継続もしません。現在段の候補や先行成功があれば既存の不完全 checkpoint として残します。再生成 draft だけで窓を使い切った場合は従来の `context-exhausted` を使います。候補なしの停止では同じ終端での自動再試行は行いません。不完全 checkpoint を採用した overflow は既存どおり一度だけ中断応答を再試行します。原因に応じて固定入力を減らすか compaction model を変更して再試行してください。新しい send や次の run 終端で再発動することはあります。

生成段が失敗した場合（3回目の超過や再生成の context 不足を含む）は後続を呼ばず、先に成功した結果と現在段の最後の採用可能な候補を不完全 checkpoint に残して compaction を完了します。正常完了した draft は目標超過でも候補です。どの段でも `length` 出力は最新の切れた文章を不完全と明示して残します。Topics の形式や参照 ID は厳密検証せず、provider error や tool call の部分本文は候補を更新しません。現在段に候補がなくても先行成功を残し、生成できなかった節は利用不能と表示します。別モデルや別の要約方式には自動で切り替えません。checkpoint と活動ログには失敗を表示し、現在の依頼や継続に必要な指示も欠落し得るため、作業再開前に原文を確認するよう案内します。Pi conductor は `list_work_units` と `read_session_range` で必要な範囲を読み戻せます。これらのツールがない利用先ではオペレータに回復を求めます。手順は [セッション記録](session-logging.md#pi-conductor-から作業単位と記録区間を読む)を参照してください。

原文の保存・履歴取得・抽出・resume は、既存の会話記録機能を使います。truncate はその仕組みを変更せず、送信コピーだけを短縮して省略を明示します。入力省略は生成段の失敗ではありません。省略後の内容にはマーカーを入れ、当該 checkpoint には「一部原文を読まずに要約した」旨と既存機能による回復案内を機械生成します。checkpoint を resume してもこの案内と原文の履歴は残りますが、次回以降の省略台帳は管理しません。必要なら既存の履歴取得・`extract_session_range` で対象を絞り、全断片を会話へ積み直すことは避けてください。巨大 entry の内部の任意 offset へ直接移動する読取 API はなく、cursor は順送りです。取得・抽出が難しい、または利用できない場合はオペレータに原文確認と必要事項の再提示を求めます。原文保存は、完全な自力回復や指示保持の保証ではありません。

明示的な中断、branch・cut の整合性エラー、確定処理そのものの失敗は、生成段の失敗とは区別します。保持位置は上記の上限に応じて調整しますが、compaction 後の context 全体が本体モデルの window に必ず収まるとは保証しません。

`enabled: false` は従来どおり Pi 標準の compaction に委譲します。この場合、専用の `compaction.model` と `stageMaxTokens`、`toolResultTruncateTokens`、入力 truncate、ensemble のプロンプトと prefix のマージは適用されません。これは既存の設定との互換性を保つため、[Issue #1004](https://github.com/otolab/agents-ensemble/issues/1004) で明示的に選んだ扱いです。有効時の拡張による compaction 後に `enabled: false` に切り替えた場合、Pi 標準は前回の拡張由来ファイル一覧を次の compaction に引き継ぎません。これはオペレータが承認した既知の制約です。

```yaml
version: 1
defaultProfile: personal
common:
  conductor:
    backend: pi
    model: default
    reasoning: high
  pi:
    agentDir: ~/.ensemble/pi
    compaction:
      enabled: true
      # model: provider/summary-model
      stageMaxTokens:
        continuation: 9000
      thresholds:
        highMark: 100000
        lowMark: 40000
profiles:
  personal:
    include:
      - otolab/*
    conductor:
      model: YOUR_MODEL_ID
    prompt:
      instructions:
        - Review saved sessions across the selected repositories.
    pi:
      projectDir: pi
      skills: true
      # common の設定を項目ごとに上書きする
      compaction:
        enabled: false
        thresholds:
          lowMark: 30000
        stageMaxTokens:
          topics: 15000
    mcp:
      servers:
        - github-read-only
```

profile workspace 直下の `AGENTS.md` は起動時に読み、system prompt の基本指示、profile の `prompt.instructions` に続けて追加します。両方とも指示として扱い、後者だけが前者を置き換えることはありません。起動元 repository・cwd・`~/.ensemble/AGENTS.md` は読みません。ファイルがない場合や空白だけの場合は追加せず、`AGENTS.md` の symlink はリンク先にかかわらず拒否します。読み込みエラーや不正な UTF-8 は path を示して起動を失敗させます。

実行中の変更は反映されず、再起動または resume 時に読み直します。Pi の resume では system prompt を差し替えます。Cursor の resume では起動後の最初の送信の先頭に現在の system prompt を付けるため、会話履歴に残ります。

#### operator-agent の scheduler 設定

report の集約・選択・focus 用設定は `common.scheduling` に置き、profile で上書きする場合は `profiles.<name>.scheduling` に同じ項目を指定します。profile の値は項目ごとに common の値を上書きします。watch の `pollIntervalMs` / `debounceMs` や conductor message listener の `messageDebounceMs` は、それぞれの watch / listener に属する既存設定で、scheduler の設定とは独立しています。

```yaml
version: 1
common:
  scheduling:
    batchMaxWaitMs: 30000
    pushThreshold: 10
    sessionStateWeight: 1
    openQuestionWeight: 10
    conductorMessageWeight: 5
    idleCandidateWeight: 1
    idlePhaseThresholdMs: 1800000
    staleRunningThresholdMs: 3600000
    idleAgingMs: 300000
    focusInactivityTimeoutMs: 600000
    idleReevaluationIntervalMs: 60000
profiles:
  personal:
    scheduling:
      batchMaxWaitMs: 45000 # この profile だけ 45 秒にする
```

時間の値は整数ミリ秒です。重みと閾値は単位のない整数です。batch max-wait の default / 範囲、focus timeout の10分 default、idle aging の5分 default、idle-phase の30分 threshold、running の60分 threshold は operator が決めた試用条件です。

| 項目 | default / 許容範囲 | 意味と調整した場合の効果 |
|------|--------------------|--------------------------|
| `batchMaxWaitMs` | 30,000 / 10,000–120,000 ms | 重みの閾値到達後、quiet window と比較する待機上限。閾値未満の batch は経過時間だけでは自動配送されない。send / dispatch の期限ではない。 |
| `pushThreshold` | 10 / 1–10,000 | 同一 session の batch を自動配送する累積重みの閾値。 |
| `sessionStateWeight` / `openQuestionWeight` / `conductorMessageWeight` / `idleCandidateWeight` | 1 / 10 / 5 / 1、各 0–10,000 | report 種別ごとの重み。値を増やすと閾値に早く達する。 |
| `idlePhaseThresholdMs` | 1,800,000 / 600,000–7,200,000 ms | `harnessPhase=idle` かつ最後の harness state update からの経過時間。`modifiedAt` は idle phase の開始時刻そのものではなく、直近の harness activity / phase transition 時刻。30 分 default は operator 決定。短いと候補が早まり、長いと通知頻度が下がる。 |
| `staleRunningThresholdMs` | 3,600,000 / 1,800,000–14,400,000 ms | 現在 `running` の session で、最後の statusLine 報告からこの時間以上たった場合の確認候補。statusLine の時刻を最終 status update の proxy として使う。候補は異常・停止の判定ではない。 |
| `idleAgingMs` | 300,000 / 60,000–1,800,000 ms | eligible な idle-only batch が通常 FIFO 帯へ昇格するまでの時間。短いと通常 report の後に早く選ばれ、長いと低 priority の期間が延びる。上位 priority、hold、停止を越える dispatch deadline ではない。 |
| `focusInactivityTimeoutMs` | 600,000 / 180,000–1,800,000 ms | 最後の operator / user 入力から測る focus の sliding failsafe timeout。短いと focus が早く解除され、長いと人間入力が止まった focus が続く。通常は人間応答待ちに入る際に手動で切り替える / 解除する。 |
| `idleReevaluationIntervalMs` | 60,000 / 30,000–300,000 ms | idle candidate の再評価 cadence。短いと条件成立後の候補化が早まるが評価回数が増え、長いと評価負荷が減る一方で候補化が遅れる。gate 解除時の一回再評価とは別の時計。 |
| gate-clear candidate refresh wait cap | 1,000 ms / 固定 | gate 解除後、fresh observation と candidate admission を待つ上限。全 watch session を順に調べる pass 全体で1秒。境界後に完了する通常 watch poll があれば再利用し、なければ candidate-only UDS read を行う。上限内に候補が scheduler に入れば OQ と同じ send にまとめられる。上限到達または refresh failure 後は ready OQ をそれ以上 refresh 待ちさせず、遅い candidate は後続 batch に残す。調整可能な設定ではない。 |

`batchMaxWaitMs` は閾値到達時から測ります。#745 の候補 cadence や idle aging とは別の時計です。

idle candidate の評価時計、gate-clear refresh wait cap、`batchMaxWaitMs` は別です。`idleReevaluationIntervalMs` は watch pool の観測値から候補条件を再評価する間隔、`idlePhaseThresholdMs` / `staleRunningThresholdMs` は候補条件を満たすまでの時間です。gate-clear cap は OQ を fresh candidate observation と admission のために待たせる最長時間で、watch session 数にかかわらず一 pass に一度だけ適用します。gate clear 時点で freshness boundary を取り、後から完了する通常 poll があればその結果を再利用し、なければ candidate-only UDS read を行います。cap 後も進行中の refresh は続き、candidate は後から shared scheduler に admission され得ます。同一 send は保証されず、cap は end-to-end 配送期限でもありません。既存の通常 poll が profile state lock を保持している場合、refresh cap とは別に `commitBatch` の lock 待ちが OQ を遅らせることがあります。候補が共有 scheduler に durable に受け入れられた時点で `eligibleAt` が記録され、idle-only batch の5分 aging が始まります。`batchMaxWaitMs` は重みが閾値に達した session batch の ready 待機上限で、候補を作る時刻や実際の `agent.send` を保証しません。手動 report hold 中も idle aging は進みますが、hold 中は送信しません。

候補の対象は選択中 profile で自動発見または明示 watch された session です。現在の候補評価には一意な SessionResumeStore、reachable な live UDS observation、観測時点と矛盾しない保存 `harnessPhase` / `modifiedAt` が必要です。poll 時に phase state を再読込し、観測前後で phase / timestamp / lifecycle が変わっていた場合はその回を unknown として候補を作りません。live observation は watch ごとの polling 間隔の2倍以内（最低10秒以内）を fresh とします。UDS が到達不能、状態が stale / 欠落 / 矛盾、phase が terminal または不明の場合は安全側に候補を出しません。

`harnessPhase=idle` は保存された harness phase であり、worker の完了・停止・作業未完了を示しません。idle candidate は「確認候補」として扱います。idle threshold は `harnessPhase=idle` と確認できた状態で `modifiedAt`（最後の harness activity / phase transition 時刻）から測ります。これは phase transition 専用時刻ではないため、別の harness state write があれば起点が新しくなることがあります。`running` candidate は live UDS observation で現在の保存 phase が `running` と確認でき、statusLine の `reportedAt` が stale-running threshold 以上前の場合に作ります。statusLine が現在の running phase より前の報告でも「最後の statusLine 報告」として扱います。worker progress heartbeat は取得できないため、通知には最後の statusLine と時刻を示し、worker progress の直接観測ではないことを明記します。実作業の進捗を statusLine に対応づける正確な signal mapping は未解決で、この機能では最終 status update の proxy としてのみ使います。statusLine 欠落や future timestamp は候補根拠として使いません。正常な長時間処理や user / worker の一般的な待ちを停滞と推定せず、live Open Question があることだけでは candidate を抑止しません。現行 observation に一般的な user-wait signal はなく、OQ は live question の有無だけを示します。

observable conversation / focus gate は operator dispatch の freeze / `agent.send` 中、送信済み operator input の pending、operator conversation hold、active focus です。gate 中は候補を生成・scheduler に登録せず、解除時は watch 対象ごとに freshness boundary を取り、境界後に完了する通常 poll があれば再利用し、なければ candidate-only UDS read を一度行って現在条件を再評価します。gate-clear refresh wait cap は1秒を pass 全体に適用し、idle 再評価 cadence と `batchMaxWaitMs` とは別です。上限後の OQ と candidate の同一 send は保証されず、この cap は配送期限でもありません。gate 中に threshold を越えた session は蓄積せず、解除後の確認時点で条件を満たすものだけが候補になります。typed-but-unsubmitted TTY input や一般的な worker wait は観測できません。手動 report hold は別の dispatch gate で、候補の生成・scheduler admission と aging を止めません。Open Question だけでも candidate は抑止しません。

idle phase の fingerprint は session と `modifiedAt`、stale-running fingerprint は session・現在の harness state update 時刻・statusLine text / `reportedAt` から作り、durable watch state に保持します。同じ根拠の周期的な再通知は行いません。根拠が変われば新しい candidate が作られる場合があります。ack 後や operator-agent の再起動後も fingerprint は維持し、pending report の ID / retry / ack は既存の shared scheduler lifecycle を使います。process 停止・ack retry exhaustion・restart replay では既存契約どおり at-least-once により同じ report ID が再配送される可能性があります。

candidate は既存の session report queue / batch / hold / retry / ack 経路を使います。live OQ report と idle candidate が dispatch 前に同一 session の queue に揃っている場合、到着順を保った同じ batch / send に含み、batch priority は Open Question を保ちます。通常 report と idle candidate の混在 batch は通常 priority となり、idle candidate が早く同梱される場合があります。OQ は focus 解除 signal には使いません。

`commitBatch` は profile lock を取得してから dispatch eligibility を再確認し、ローカル queue に届いた同一 session report を含めて batch を凍結します。ローカル queue への到着が lock 待ち中であっても、成功する commit より前なら batch に含まれます。共有 state に保存されていても、この process の queue にまだ同期されていない peer report は次 batch に残ります。その場合も report を保持し、後続 batch で session 内の順序を守ります。

#### 検証範囲と待ち時間の比較

[場面別の比較 test](../packages/operator-agent/src/dispatch/operator-idle-candidate-scenarios.test.ts) は、同じ fake-clock timeline を baseline（idle candidate なし）と統合後（条件を満たす candidate を登録）で再生します。実 `OperatorDispatchQueue` と fake `agent.send` を使います。ここで dispatch は選択された user/report batch、report batch は distinct な frozen `batchId`、turn は fake `agent.send` 呼び出しです。失敗した send retry も turn proxy に数えます。重要通知の待ち時間は OQ の投入から、それを含む最初の成功 send までです。

この場面表は `OperatorDispatchQueue` の実 `selectBatch` / `commitBatch` を直接呼ぶ synthetic harness で、`agent.send` は fake です。selector の規則を同じ fake-clock timeline で比較しますが、watch pool や run loop の非同期競合を再現するものではありません。実 `runOperatorAgent` を通す比較は別の [run-loop integration test](../packages/operator-agent/src/dispatch/operator-idle-run-loop.test.ts) で行います。後者は手動 watch の比較条件を保つため自動発見を無効にし、push 閾値を1に設定しています。どちらも実 provider の待ち時間・turn 数を測るものではありません。

状態不変の行は実 watch pool も通します。同じ stale-running evidence を4回 UDS observation し、実 `enqueueIdleCandidate` の durable fingerprint gate が candidate を一度だけ受け付けることを確認します。OQ のみの baseline と統合後は、ともに1 dispatch / 1 report batch / 1 fake turn、OQ 待ち3,000 msです。

| シナリオ | baseline dispatch / report batch / fake turn・OQ 待ち | idle 統合 dispatch / report batch / fake turn・OQ 待ち | 観測した差 |
|---|---:|---:|---|
| 複数 session。別 session の OQ と、通常 report に同梱できる idle candidate | 2 / 2 / 2・0 ms | 2 / 2 / 2・0 ms | candidate が同じ session の通常 report に hitchhike し、turn は増えない |
| 50分動いているが statusLine は5分前の正常処理 | 1 / 1 / 1・0 ms | 1 / 1 / 1・0 ms | stale-running candidate を作らず、turn は増えない |
| 同じ stale-running evidence を4回再評価し、状態が変わらない | 1 / 1 / 1・3,000 ms | 1 / 1 / 1・3,000 ms | fingerprint が同一のため candidate は1件だけ OQ と同梱され、追加 turn / OQ 待ちはない |
| pending operator input の gate 中に到着した OQ | 2 / 1 / 2・1,000 ms | 2 / 1 / 2・1,000 ms | input を先に送り、gate 解除後の candidate は OQ batch に同梱 |
| gate-clear refresh が1秒を超え、OQ send 後に candidate が届く | 2 / 1 / 2・10,050 ms | 3 / 2 / 3・10,050 ms（fake clock） | baseline は refresh failure、統合後は cap で OQ-only を先に送り、candidate の独立 batch で1 turn増。wait-cap timer の1秒は fake `Date.now()` を進めないため表の待ち時間には含めない |
| focus session を処理し、focus を切り替えてから解除 | 2 / 2 / 2・2,000 ms | 2 / 2 / 2・2,000 ms | focus 中は candidate を入れず、解除後に OQ と同じ batch へ追加 |
| 5分間の manual hold | 1 / 1 / 1・300,000 ms | 1 / 1 / 1・300,000 ms | hold による遅延は両方に等しく、解除後は OQ と同梱 |
| 通常 report が続く5分 aging 境界。idle 候補2件と OQ・通常 report が同時 ready | 6 / 6 / 6・0 ms | 8 / 8 / 8・0 ms | OQ は先に送り、aged idle は arrival order で通常 FIFO 帯へ進む。2件分の追加 turn が発生するが OQ 待ちは増えない |
| OQ + candidate の send retry、restart replay、ack retry | 2 / 1 / 2・5,000 ms | 2 / 1 / 2・5,000 ms | 同じ frozen batch を再送。ack retry では send / turn を追加しない |
| profile-lock wait 中に local OQ が到着し、peer report は未同期 | 2 / 2 / 2・50 ms | 2 / 2 / 2・50 ms | local OQ は commit 時の同じ send、peer report は次 batch。dispatch 数は同じ |
| stale-running candidate が OQ と別 session にあり、同梱できない | 1 / 1 / 1・0 ms | 2 / 2 / 2・0 ms | candidate の独立 send で1 turn増えるが、OQ の待ちは増えない |

lock-wait の比較は選択から commit まで100 ms、OQ 到着から commit まで50 msに固定しています。peer report は commit 時点で process-local queue に未同期として扱い、次 batch に残します。これらの数値は queue / fake-send harness による再現可能な合成比較であり、実 provider の send / turn 数や実環境の通知時間ではありません。別の `operator-watch-pool` integration test は SQLite profile lock の待機中 append、durable frozen batch、未同期 peer の後続 batch、retry / restart / ack を検証しますが、実運用レイテンシを測りません。

複数 session、同じ evidence の反復評価、focus 切替、user input と conversation gate、正常な長時間処理、stale-running、manual hold、retry / restart / ack、#755 commit boundary を fixture / scheduler / integration test で確認します。実 provider / 複数 conductor / TTY の運用計測は行っていません。agent の処理時間、人間の応答、process 停止や上位 priority の継続に対する有限通知時間も保証しません。

`runOperatorAgent` を通す fake-clock / fake-agent 比較の通常完了ケースでは、3 session を同じ user-send gate 中に watch し、baseline / idle 統合後とも 4 dispatch（user input と3 report batch）、3 report batch、4 fake turns、OQ 待ち10,050 msでした。OQ は10秒の user-send gate 中に到着し、gate 解除後の fresh UDS refresh に合成50 msを加えています。統合後は OQ と同一 session の idle candidate、および別 session の通常 `session_state` report と idle candidate が、それぞれ同じ batch に入りました。OQ は一度だけ到着順どおりに含まれ、OQ priority を維持しました。最後の statusLine が5分前の `running` session には stale-running candidate を作らず、baseline と同じ通常 report だけを送りました。idle candidate 2件は既存 report に同梱されたため追加 turn はありません。

同じ run-loop harness で question session の gate-clear UDS read を barrier で cap 後まで止めると、OQ-only batch が先に send され、barrier 解除後の同 session candidate は後続 batch に一度だけ入りました。late fixture は1 sessionだけを watch し、baseline は refresh failure で2 dispatch / 1 report batch / 2 fake turns、統合後は3 / 2 / 3です。後者は candidate の追加 turn が1回あります。両方の `openQuestionWaitMs=10,050` は fake clock 上の値で、user gate 10秒と合成50ms read-start までを表し、実 timer の1秒 cap は含みません。別の fake-timer test は、3 watched session の順次 poll のうち先頭 failure と後続二つの700ms readを再現し、全 pass の待機が1,000msで切れ、残りの candidate が1,400ms時点で一度ずつ admission されることを確認します。run-loop test は OQ が barrier 解放前に send される順序を確認しますが、provider latency や実運用の壁時計計測はしていません。

もう一つの run-loop regression は、OQ が live / pending のまま同一 session の通常 watch poll が gate clear をまたいで進行中の場面です。進行中の poll と合流し、その開始時刻が10秒を超えて古い場合は完了後に重複しない追加 read を行います。candidate を一度 admission し、OQ と同じ batch/send にまとめます。比較 fixture の値は2 dispatch / 1 report batch / 2 fake turns、OQ 待ち10,150msです（user gate 10秒 + 合成100ms + 追加 read の50ms）。実 UDS latency の測定ではありません。

これらの run-loop 比較も再現可能な合成試験です。50ms は固定した fake refresh delay、1秒は policy timer を使う上限です。実 provider の latency、複数 conductor の同時負荷、OS scheduling、TTY 操作時間は測定していません。fresh candidate read は UDS 待ちの間 profile state lock を保持しないため、#741 の `commitBatch` / append cutoff は変更しません。ただし他の profile lock owner、ready batch の commit、hold、retry、agent.send、停止が OQ を遅らせる可能性は残り、gate-clear cap は OQ の global delivery deadline ではありません。状態が unknown、refresh が失敗、または fresh evidence が候補条件を満たさない場合は候補を作らず、古い observation のまま待ち続けません。aging 境界での継続する通常 report に対する非飢餓、同順位の FIFO、gate refresh / append / retry / restart をまたぐ `eligibleAt` と到着順の保持は selector / watch-pool integration tests で確認します。上位 priority、hold、停止、provider の長い処理が続けば通知は遅れ得ます。5分 aging は通常 FIFO 帯へ昇格させますが、有限時間内の送信を保証しません。

profile は `--profile` > `ENSEMBLE_OPERATOR_AGENT_PROFILE` > 再開対象 conversation に記録された profile > `defaultProfile` > 唯一の profile の順に選びます。暗黙の保存 conversation 選択では現在の config namespace に属する record だけを候補にし、旧 record（config scope の記録がないもの）は既定 config のものとして扱います。`--resume <operatorAgentId>` は明示選択なので config をまたいで global record を指定でき、その起動では現在選択した config / profile で復元を試します。record の再保存後は選択中 namespace に属します。まだ複数 profile 候補が残る場合は TTY で選択します。保存 conversation の profile が config から消えていて選び直す場合は、その差を表示します。

`backend` / `model` / `reasoning` は `ENSEMBLE_OPERATOR_AGENT_BACKEND` / `ENSEMBLE_OPERATOR_AGENT_MODEL` / `ENSEMBLE_OPERATOR_AGENT_REASONING` > 選択 profile > `common.conductor` > 既定値の順です。operator-agent は `CONDUCTOR_*`、generic config、project config、team profile から値を継承しません。Pi 共通 root は `common.pi.agentDir` > `PI_CODING_AGENT_DIR` > `~/.ensemble/pi`、profile root は `profiles.<name>.pi.projectDir` > `<profile workspace>/pi` の順です。相対 `common.pi.agentDir` は `${ENSEMBLE_USER_ROOT}`（既定 `~/.ensemble`）基準です。config 既定の profile root は config ごとに分かれますが、明示した absolute root や同じ relative `common.pi.agentDir`、`PI_CODING_AGENT_DIR` は config 間で共有されます。Pi がその root 内の設定・認証・resource file を更新する場合、異なる config の実行同士は同じ Pi root を共有し競合し得ます。Pi は指定した user root と選択 profile root のみを読み、launch cwd や profile workspace から `.ensemble/pi` を自動探索しません。

会話 record と Pi transcript は引き続き `operatorAgentId` ごとの global 保存です。別 config から同じ ID を同時に `--resume` すると transcript や provider session の共有資源を並行利用し得ます。config namespace の watch / workspace lock は会話 ID や明示共有した Pi root を直列化しないため、同じ会話 ID の同時 resume は避けてください。

#### operator-agent の MCP 選択

operator-agent は profile ごとに `mcp.servers` で MCP server 名を選びます。定義は `~/.ensemble/mcp.json` から選択名の分だけ読み込み、起動した repository の `.agents/mcp.json` や `.ensemble/` は参照しません。profile の `mcp.servers` があれば `common.mcp.servers` 全体を置き換え、未指定なら common の選択を使います。profile に `servers: []` を指定すると common の選択も無効になります。どちらにも選択がなければ `mcp.json` 自体を読みません。

この operator-agent 固有の選択方針は [ADR 0077](adr/0077-operator-agent-mcp-server-selection.md) に記録しています。Issue conductor の MCP 解決には適用しません。

```yaml
version: 1
common:
  mcp:
    servers:
      - coeiro-operator
profiles:
  personal:
    mcp:
      servers:
        - github-read-only
```

この例では `personal` profile は GitHub server だけを使い、それ以外の profile は common の `coeiro-operator` を使います。`~/.ensemble/mcp.json` に定義しただけでは MCP server は起動しません。選択された定義だけが operator conductor の起動・resume・reconnect 時に backend へ渡されます。選択名が定義されていない場合は、server 名と設定ファイルの場所を含むエラーで起動を止めます。

Cursor SDK backend は SDK が受け付ける stdio / HTTP / SSE を使います。Cursor には `local.settingSources: []` を渡すため、SDK は明示した inline MCP server のみを読み込みます（[Cursor SDK の設定 source](https://cursor.com/docs/sdk/typescript#what-gets-loaded)）。Pi backend は stdio と Streamable HTTP を使い、Pi 公式 MCP extension が未対応の SSE は server 名を含むエラーにします。`${env:NAME}` は operator process の環境変数、`${workspaceFolder}` と `${workspaceFolderBasename}` は選択 profile の workspace（既定 config では `~/.ensemble/operator-agents/<profile>/`）へ展開します。未定義の環境変数は、値をそのまま渡さず server 名・項目名とともにエラーにします。トークンなどの値は config に直接書かず、権限を絞った環境変数で渡してください。

Pi backend の operator-agent は、選択した各 server の MCP tool を [Pi 1.11.0 の MCP extension](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/docs/mcp.md) の `direct` exposure で公開します。server が提示する tool は `mcp__<server>__<tool>` 名（名前の変換後に衝突または長さ制限がある場合は hash suffix 付き）でモデル向け tool declaration に載り、Pi の通常の tool call 経路で実行されます。server が提示する全 tool が対象なので、read-only が必要なら server 側の read-only mode と認証権限を設定してください。operator-agent の Pi 経路では Codemode extension を登録しないため、JavaScript 実行 tool と `models.*` API は利用できません。Pi の MCP `resources` は server が提供していれば `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource` で公開されます。Pi 1.11.0 の MCP extension は MCP `prompts` を公開しません。Pi 1.6.0 では resume / reload 後に MCP extension の tool が失われる問題も修正されています。

Pi backend は接続できない server があっても warning を出して起動・send を続けます。その server の tool は接続できるまで利用できません。未定義の選択名、未定義の環境変数、未対応の SSE などの設定エラーは起動を止めます。warning は Pi が接続試行の結果を通知した時点で記録されます。

ensemble はセッション生成時に tool の登録を最大2秒観測します。これとは別に、Pi は初回 prompt の前に direct tool server の接続を最大10秒待ちます。direct MCP text result が 20 KiB を超えると、Pi はモデル向け本文を中央で切り詰め、全体を一時ファイルに保存した path を結果へ含めます。operator-agent には一般的な filesystem reader がなく、workspace file tool も active profile workspace 内に限定されるため、その一時ファイルを必ず読み戻せるとは限りません。大きな結果は server 側で検索・ページングして取得してください。

MCP server は接続先の認証情報と server process / service が持つ権限で処理します。profile で選択した server の限定は server 単位で、Pi の direct exposure 自体は tool の副作用を制限せず、workspace file tool の path 検査も MCP server には適用されません。ローカル stdio server は operator と同じ OS user で動き、HTTP server は渡された token の権限で操作します。MCP は一般的な OS sandbox ではないため、信頼できる server と最小権限の認証情報を選んでください。

##### GitHub official MCP server（read-only）

GitHub official MCP server は stdio で起動し、Issue と Pull Request の read/list/search を使えるよう `issues,pull_requests` toolset を選びます。`GITHUB_READ_ONLY=1` は toolset に書き込み系 tool が含まれる場合も read-only で除外する server 側の制御です。

`~/.ensemble/mcp.json`:

```json
{
  "mcpServers": {
    "github-read-only": {
      "type": "stdio",
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-e",
        "GITHUB_PERSONAL_ACCESS_TOKEN",
        "-e",
        "GITHUB_TOOLSETS",
        "-e",
        "GITHUB_READ_ONLY",
        "ghcr.io/github/github-mcp-server"
      ],
      "env": {
        "GITHUB_PERSONAL_ACCESS_TOKEN": "${env:GITHUB_PERSONAL_ACCESS_TOKEN}",
        "GITHUB_TOOLSETS": "issues,pull_requests",
        "GITHUB_READ_ONLY": "1"
      }
    }
  }
}
```

利用する profile に `mcp.servers: [github-read-only]` を設定し、起動環境に token を用意します。token は対象 repository だけに限定した fine-grained PAT を推奨します。Issue と Pull Request を読むだけなら、対象 repository に対して `Issues: read` と `Pull requests: read` を付与し、書き込み権限は追加しません。GitHub MCP server の read-only mode は tool の公開を絞りますが、GitHub 側の token 権限も同じ範囲に絞ってください。詳細は [GitHub MCP server の read-only 設定](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md#read-only-mode)、[toolset 設定](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md#enabling-specific-toolsets)、[fine-grained PAT の権限と制限](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)を参照してください。

##### coeiro-operator

[coeiro-operator の MCP server](https://github.com/otolab/coeiro-operator/blob/main/packages/mcp/src/server.ts) は `StdioServerTransport` で接続する実装です。MCP 接続自体に HTTP token や OAuth は要求せず、`npx -y --package @coeiro-operator/mcp coeiro-operator` で起動できます。音声合成は別途ローカル COEIROINK を必要とし、公開設定ガイドでは `localhost:50032` を接続先、`~/.coeiro-operator/config.json` を利用者設定として案内しています。利用可能な tool には `say`、operator の割当・解放、辞書登録などが含まれます。書き込みや音声出力を伴う操作もあるため、使う tool とローカルサービスの権限を確認して選択してください。詳細は [coeiro-operator README](https://github.com/otolab/coeiro-operator) と[設定ガイド](https://github.com/otolab/coeiro-operator/blob/main/docs/user-guide/configuration-guide.md)を参照してください。

```json
{
  "mcpServers": {
    "coeiro-operator": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "--package", "@coeiro-operator/mcp", "coeiro-operator"]
    }
  }
}
```

この経路はローカルの模擬 stdio MCP server で tool discovery / call / close を確認しています。COEIROINK の実機と coeiro-operator package を使った接続・音声出力はこの作業環境では未確認です。

profile の `include` は `owner/repo` または `owner/*` の repository pattern 配列です。未指定または空なら scope を狭めません。CLI の複数 `--repo-filter` は OR で照合し、指定した `include` との AND を取ります。対象は user store にある session data で、GitHub API から repository を列挙しません。

#### resume と config 変更

新しい session は SessionResumeStore に `ensembleConfigDigestScheme: resume-feasibility` と digest を記録します。この digest が要約するのは merge 後の `session.worktree`、`acp.defaultPreset`、`acp.pi.runtime` です。BYO は既定値として省略し、従来の設定 digest を変えません。resume は保存時の clone / config / profile を復元せず、現在 clone で解決した設定を使います。digest 差だけで resume を拒否しません。実際の backend / ACP が session を復元できない場合は、その失敗を通知します。Pi runtime の切り替え後に builtin Pi の保存 session を読み込めない場合は、新規 session へ黙って置き換えず worker attach を失敗させます（[ADR 0048](adr/0048-session-resume-feasibility-config-digest.md)、[ADR 0067](adr/0067-pi-acp-upstream-package-wrapper.md)）。

`acpModelConfigDigest` は `acp.env` / `acp.models` / `acp.tags` を hash し、worker の ACP spawn fingerprint は `piRuntime`、`modelTag`、解決済み model ID、reasoning、明示値の `cursorFast`、spawn env digest と Codex の実効 `MODEL_PROVIDER` digest を記録します。秘密の環境値は平文で保存しません。これらは保存時の設定を説明する診断情報です。resume 時は現在の preset / runtime / command / args を使って `session/load` を試み、保存 fingerprint の差だけで先に拒否しません。load failure 後に新しい ACP session へ復旧する runtime では、旧 session の文脈を復元できなかったことを operator と conductor に通知します。中断した古い instruction は自動再送しません（[ADR 0054](adr/0054-cursor-acp-runtime-verification.md)、[ADR 0067](adr/0067-pi-acp-upstream-package-wrapper.md)）。

`conductor.model` と `conductor.reasoning` は `resume-feasibility` digest の対象外です。これらの config 値を変えても Issue session の resume は拒否されず、再開時に現在の merged config を使います。Issue session の `--model` / `--reasoning` と `CONDUCTOR_MODEL_ID` / `CONDUCTOR_REASONING` は digest に含めず、resume ごとに再解決します。operator-agent は別の専用 config と `ENSEMBLE_OPERATOR_AGENT_MODEL` / `ENSEMBLE_OPERATOR_AGENT_REASONING` を使います。

conductor model の優先順は `--model` / `RunConductorSessionOptions.modelId` > `CONDUCTOR_MODEL_ID` > merged config の `conductor.model` > backend default です。直接 API でも同じ優先順で選択し、Cursor / Pi の組み込み factory には解決値を create / resume 時に渡します。既定の `model: default` は Pi では特別なモデル ID として送らず、Pi resource settings の `defaultProvider` / `defaultModel`（`model` / `modelId` alias も可）に選択を委ねます。設定がなければ明示 model を指定するか、初回導線の `ensemble setup` で Pi model settings を用意してください。custom factory では互換性を保つため、config または code default から `default` が選ばれた場合は `modelId: undefined` を渡し、factory 自身の既定値に委ねます。一方、CLI / API の明示値または `CONDUCTOR_MODEL_ID` が `default` / `auto` を選んだ場合は `'default'` を渡し、その invocation override を保ちます。詳しくは[設定全体の解決順](settings.md)を参照してください。

resume では model / reasoning を保存値に固定せず、CLI / 環境変数の invocation override と最新の merged config から毎回解決します。保存時に `full` scheme を使っていた旧 sidecar も、config digest の違いだけでは拒否しません。比較できる場合は差を診断情報として扱い、現在の clone の設定で backend resume を試みます。

保存時と現在の conductor backend / MCP digest / profile / worker `acpCwd` が異なる場合も、保存値へ戻したり digest 不一致だけで拒否したりせず、現在の設定で復元を試みます。worker は現在の workspace cwd で `session/load` し、保存時 cwd が無い・読めない場合や保存時 clone にだけ残るローカル状態を引き継げない場合は具体的な warning を出します。conductor backend の `resume` が失敗した場合、session の起動を成功扱いしません。

resume・再保存では旧 scheme と digest をそのまま記録情報として保持し、自動で新しい scheme に読み替えません。scheme 省略 / `full` で digest がない旧 store は比較できない旨を warning で知らせ、欠如したまま保存します。旧 `resume-feasibility` store に `acpModelConfigDigest` がない場合も診断情報がない旨を warning で知らせますが、digest はバックフィルしません。`resume-feasibility` digest がない sidecar と未知の scheme は不正データとして拒否します。

hash には merge 後の値を使い、設定ファイルのパスや秘密値を sidecar に保存しません。旧 sidecar の平文 ACP env は読み込み時に digest へ置き換えて書き戻します。保存時と現在の設定差があっても、新しい session を開始する前に現在の backend で復元を試みます（[ADR 0048](adr/0048-session-resume-feasibility-config-digest.md)、[`conductor.reasoning` の分類](adr/0051-conductor-reasoning-resume-digest.md)、[Cursor runtime と worker metadata](adr/0054-cursor-acp-runtime-verification.md)）。

## テンプレート

リポジトリ直下の [`config.example.yaml`](../config.example.yaml) をコピーして使う。実運用の config は `.ensemble/` 配下のため **gitignore 対象**（方針 A）。チームで共有したい非秘密項目だけ example を更新する。

```bash
mkdir -p .ensemble
cp config.example.yaml .ensemble/config.yaml
# またはユーザ全体
mkdir -p ~/.ensemble
cp config.example.yaml ~/.ensemble/config.yaml
```

## スキーマ（Phase 1）

```yaml
profile:
  default: implementer-and-reviewer-v2 # ENSEMBLE_DEFAULT_PROFILE 相当
  # runDefault: workspace-research     # run 専用。省略時は default

config:
  loadProjectConfig: true              # 選択された user config で制御。false で project config を無視

conductor:
  backend: pi                        # pi（既定） | cursor
  model: default                      # CONDUCTOR_MODEL_ID 相当
  # reasoning: high                  # 任意。選択した backend / model により対応値が異なる
  verbose: false                      # CONDUCTOR_VERBOSE / --verbose 相当
  pi:
    # 任意。省略時は ~/.ensemble/pi と <repoRoot>/.ensemble/pi
    agentDir: ~/.ensemble/pi
    projectDir: .ensemble/pi
    # 省略時は conductor のモデル設定で抽出する。条件は session-logging.md を参照。
    # extraction:
    #   model: provider/extraction-model
    # ensemble の作業状態を更新する compaction（既定: 有効）。
    # enabled: false は Pi 標準に委譲し、model は適用しない。
    # compaction:
    #   enabled: true
    #   model: provider/summary-model
    #   stageMaxTokens:
    #     continuation: 9000

acp:
  defaultPreset: codex                # ENSEMBLE_DEFAULT_ACP_CLI 相当
  pi:
    runtime: byo                      # byo（既定）| builtin
  env:                                # codex-acp 子プロセス spawn に渡す env（選択された user config → project deep merge）
    MODEL_PROVIDER: litellm           # Codex provider ID。接続設定は Codex config 側
  models:                             # 環境固有の model catalog
    opus:
      model: YOUR_OPUS_MODEL_ID
      reasoning: high                 # 任意。対応する ACP preset に渡す
    sonnet: YOUR_SONNET_MODEL_ID
    haiku: YOUR_HAIKU_MODEL_ID
    sonnet-lite:
      model: YOUR_SONNET_MODEL_ID
      reasoning: low
  tags:                               # profile の modelTag → models key
    high: opus
    default: sonnet
    low: haiku
    lite: sonnet-lite

session:
  worktree: isolated                  # --worktree 既定（isolated | in-repo）
  lazyWorkers: false                  # true: 初回 prompt_worker まで worker ACP attach を遅延
  maxTurns:
    tty: 0                            # 0 = 無制限
    nonTty: 5
  postLoop:
    wait: true                        # TTY 時 post-loop 待機（--no-wait で上書き）

github:
  auth:
    allowGhAuthTokenFallback: true
  monitor:
    enabled: true
    debounceMs: 60000
    pollIntervalMs: 120000
    activePollIntervalMs: 60000
    stopPollWaitMs: 5000

tui:
  layout: stream                      # TTY での既定（pane に戻す場合は明示）
  forceHyperlink: auto                # FORCE_HYPERLINK 相当（auto | on | off）
```

`ensemble run` の profile は `--profile` > `ENSEMBLE_DEFAULT_PROFILE` > `profile.runDefault` > `profile.default` > 同梱 default の順で選びます。user / project の config は先にキーごとに merge します。run 以外は `profile.runDefault` を使いません。

### キー一覧

| キー | 意味 | CLI 上書き | env 上書き |
|------|------|-----------|-----------|
| `config.loadProjectConfig` | project `.ensemble/config.yaml` を読み込むか（既定: `true`、選択された user config のみ有効） | — | — |
| `profile.default` | 既定 team profile（名前またはパス） | `--profile` | `ENSEMBLE_DEFAULT_PROFILE` |
| `profile.runDefault` | `ensemble run` 専用の既定 team profile（省略時は `profile.default`） | `--profile` | `ENSEMBLE_DEFAULT_PROFILE` |
| `conductor.model` | conductor モデル id | `ensemble issue --model` | `CONDUCTOR_MODEL_ID` |
| `conductor.reasoning` | conductor reasoning / thinking level | `ensemble issue --reasoning` | `CONDUCTOR_REASONING` |
| `conductor.verbose` | harness 詳細 telemetry の表示 | `--verbose` | `CONDUCTOR_VERBOSE` |
| `conductor.backend` | conductor LLM backend（`cursor` / `pi`） | — | — |
| `conductor.connection.headers` | Pi conductor の provider リクエストに追加するヘッダー | — | — |
| `conductor.pi.agentDir` | Pi user resource root のパス上書き | `PI_CODING_AGENT_DIR`（config 未指定時） | — |
| `conductor.pi.projectDir` | Pi project resource root のパス上書き | — | — |
| `acp.defaultPreset` | worker ACP built-in preset | `--default-acp-cli` 等 | `ENSEMBLE_DEFAULT_ACP_CLI` |
| `acp.pi.runtime` | Pi worker の runtime（`byo` / `builtin`、既定 `byo`） | — | — |
| `acp.pi.autoReview` | builtin Pi worker の model judge 設定（`provider`／`model`／`timeoutMs`／`maxTokens`／`reasoning`）。**user層固定**でproject層は無視。builtin時のみ有効 | — | — |
| `acp.env` | codex-acp 等 spawn 時の env（string map） | — | — |
| `acp.models` | model key → model ID または `{ model, reasoning?, cursorFast? }` | — | — |
| `acp.tags` | model tag → `acp.models` key（全 worker 共通） | — | — |
| `session.worktree` | worker workspace モード | `--worktree` | — |
| `session.lazyWorkers` | 初回 `prompt_worker` まで worker ACP attach を遅延 | — | — |
| `session.maxTurns.tty` / `nonTty` | 自律ターン上限 | `--max-turns` / `--no-max-turns` | — |
| `session.postLoop.wait` | post-loop 待機（TTY） | `--no-wait` | — |
| `tui.layout` | TTY レイアウト（`pane` / `stream`） | — | `ENSEMBLE_TUI_LAYOUT` |
| `tui.forceHyperlink` | Issue リンク・Pi OAuth URL の OSC 8（`auto` / `on` / `off`） | — | `FORCE_HYPERLINK`（`1`/`0`） |
| `github.auth.allowGhAuthTokenFallback` | `gh auth token` フォールバック | — | — |
| `github.monitor.enabled` | Issue / PR 監視 | `--no-github-monitor` | — |
| `github.monitor.debounceMs` | 更新 debounce | `--github-monitor-debounce-ms` | — |
| `github.monitor.pollIntervalMs` 他 | poll 間隔（コード内既定のみ） | — | — |

`config.loadProjectConfig` は config の merge 対象を決めるメタ設定です。project YAML の値は、設定結果にも project config の読み込み判断にも使われません。`--config` 指定時は、その明示ファイルが選択された user config なので、このキーもそこから解決します。

### Conductor connection headers

Pi conductor の provider 通信を識別するには、例えば次のように指定します。

```yaml
conductor:
  connection:
    headers:
      User-Agent: "my-ensemble/1.0"
      originator: "my-ensemble"
```

値は文字列 map です。HTTP ヘッダーとして不正な名前・値や、同一ファイル内の大小文字違いの重複は設定エラーです。名前を小文字として扱い、user → project で項目ごとにマージします。project の空 map は user の値を消しません。Cursor では設定を検証した上で無視します。

Pi の通常推論・compaction・履歴抽出でリクエストに指定します。operator-agent、worker、MCP、OAuth ログインには適用しません。未指定なら SDK や `models.json` の既定動作を変えません。Codex の SSE と WebSocket handshake では指定した `User-Agent` / `originator` が Pi の既定値や `models.json` の同名値より優先されます。provider や transport が最終的に管理するヘッダーは上書きされることがあります。Codex は認証用 `Authorization` / `chatgpt-account-id` と transport 用の `OpenAI-Beta` 等を設定し、WebSocket では `accept` / `content-type` を削除します。Codex 以外の adapter や拡張での全ヘッダーの優先順位は保証しません。

設定値を Ensemble が意図的に診断へ出すことはありませんが、provider がエラーなどに反射する場合は保護を保証できません。秘密情報はこのファイルではなく provider の認証ストアなどで管理してください。

### Conductor reasoning

`conductor.reasoning` は空でない文字列です。`ensemble issue` と直接 API では `--reasoning` / `RunConductorSessionOptions.reasoning` > `CONDUCTOR_REASONING` > merged config の順で解決します。operator-agent は専用 config の `profiles.<name>.conductor.reasoning` / `common.conductor.reasoning` と `ENSEMBLE_OPERATOR_AGENT_REASONING` を使い、`CONDUCTOR_REASONING` は参照しません。どちらも値は固定 enum にせず、選択した backend と model が受け付けるかを起動時に検証します。未指定なら reasoning を渡さず、backend の既定に任せます。reasoning の優先順位は [ADR 0050](adr/0050-operator-agent-conductor-reasoning.md)、operator-agent config の identity と state namespace は [ADR 0090](adr/0090-operator-agent-config-identity-and-state.md) を参照してください。

- **Pi**: 指定値を Pi 1.x `createAgentSession({ thinkingLevel })` に渡します。Pi の native level は `off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max` です。選択 model の対応 level を session 作成前に確認し、未知・未対応値はエラーにします。provider 固有のリクエスト値への変換は Pi model の `thinkingLevelMap` と Pi の provider adapter に委ねます。ensemble の互換性ガードにより、`google-generative-ai` / `google-vertex` の Gemini 4 model に reasoning を明示した場合も session 作成前にエラーにします。値を省略した場合、`settings.json` の `defaultThinkingLevel` は従来どおり headless conductor / operator-agent で読みません。
- **Cursor**: [Cursor SDK の model parameter catalog](https://cursor.com/docs/sdk/typescript#model-parameters) を照会し、選択 model の reasoning / thinking / effort parameter と値を特定して `ModelSelection.params` に渡します。parameter ID と値は model / account ごとに異なるため、catalog 上で一意に対応しない値や候補は agent の create / resume 前にエラーにします。値を省略したときは catalog を照会せず、SDK の既定に任せます。

終了サマリの `sessionModels.conductor.configuredReasoning` は優先順位解決後の指定値です。provider が実際に適用した値を読み戻した結果ではありません。型・表示の詳細は [session-metrics.md](session-metrics.md#231-モデル構成sessionmodels) を参照してください。

### Pi worker runtime

`claude` / `codex` / `pi` preset は core 同梱の adapter を使います。欠落時はエラーになり、PATH 上の同名コマンドには切り替わりません。別の adapter を使うには `--default-acp-command codex-acp` のように明示します。これは custom preset となり、built-in 固有のモデル注入や認証設定は適用されません。詳細は [ACP preset の解決](settings.md#パターン-c--acp-preset-解決)を参照してください。

builtin Pi worker の model judge は、user の ensemble config の `acp.pi.autoReview` が最優先です。解決済み設定は worker 起動時に env 注入され、extension の `config.json` より優先されます。`acp.pi.autoReview` は user層固定で、project の `.ensemble/config.yaml` に書いても無視されます（警告が出ます）。未設定時は従来どおり `<agentDir>/extensions/ensemble-model-judge/config.json` を使います。`acp.pi.autoReview` が存在するが不正な場合（provider／model の片方だけ、型誤り、未知の reasoning 等）は警告が出て、judge は `config.json` へフォールバックせず defer します。本体の起動は止まりません。詳細は [モデル判定](model-judge.md) を参照してください。

Pi worker は `acp.pi.runtime` で実行環境を選びます。省略時と `byo` は core 同梱の `@otolab/pi-acp@0.0.35-otolab.4` と PATH 上の `pi` CLI を使い、Pi の `~/.pi` 設定・認証・session map・transcript を読み書きします。既存の SessionResumeStore に runtime marker がない Pi session も BYO として読み、BYO の既定値や保存済み fingerprint は変えません。

> **BYO CLI 更新:** この adapter は旧 Pi CLI 0.80.6 にない RPC を要求します。BYO 利用者は Pi CLI を更新してください。Pi CLI 1.11.0 は実 adapter で検証した推奨版です。0.81.0 は RPC の存在のみ確認しており、最低対応版とは断定していません（[ADR 0093](adr/0093-pi-acp-usage-and-byo-cli-upgrade.md)）。usage の既知制約は [token usage semantics](token-usage-semantics.md) を参照してください。

npm の global install で Pi を管理している場合は次のように更新し、PATH 上で実際に選ばれる版を確認します。別の package manager や Node version manager で管理している場合は、その環境の手順で更新してください。

```sh
npm install --global @earendil-works/pi-coding-agent@1.11.0
```

Pi 1.7.0 で install telemetry（`enableInstallTelemetry` 設定など）は削除されました。`settings.json` に残っていても読まれなくなるだけなので、削除の必要はありません。`models.json` で OpenRouter の chat-completions 用 image API に旧名 `openrouter-images` を使っている場合は、Pi 1.8.0 で `openrouter-chat-images` へ改名されたため、こちらへの書き換えが必要です（`openrouter-images` は `POST /images` 用の意味に変わりました）。

```sh
command -v pi  # Windows PowerShell: where.exe pi
pi --version
```

複数の `pi` がある場合は、ensemble を起動する環境の PATH で更新済みの実行ファイルが先に解決されることを確認してください。provider 認証は別途必要です。

```yaml
acp:
  defaultPreset: pi
  pi:
    runtime: builtin
```

`builtin` は core に別名 dependency として同梱する同じ `@otolab/pi-acp@0.0.35-otolab.4` を core 内の wrapper から起動し、core dependency に含まれる Pi CLI を adapter へ渡します。Pi CLI の global install、PATH 設定、`~/.pi` の事前準備は不要です。この runtime は Node.js **22.19.0 以上**を要求します。builtin を選んだときだけ起動前に fork adapter、Pi CLI、Node.js の版を検証します。旧版分割の経緯は [ADR 0069](adr/0069-pi-acp-version-split-for-byo-compatibility.md)、新方針は [ADR 0093](adr/0093-pi-acp-usage-and-byo-cli-upgrade.md) を参照してください。

POSIX 用 launcher は、core の `publishConfig.executableFiles` により公開 tarball で実行権を保ちます。bin に登録しないため、この launcher 用の `.bin` link や PATH 上のコマンドは作られず、インストール時の bin 補正もありません。runtime は core 内の launcher を直接解決します。実行権がない場合は起動前にパスを含むエラーを出します。インストール状態と filesystem の実行権を確認してください。Windows は従来どおり `.cmd` を使います。

builtin の user settings と認証は conductor と同じ Pi user resource root を使います。同梱する `defaultThinkingLevel: medium` と `enableSkillCommands: true` は初回のみ `settings.json` へコピーし、既存の設定を上書きしません。認証済み provider がない場合、Pi ACP は `AUTH_REQUIRED` で attach を拒否します。Pi CLI を別途用意する必要はありませんが、provider の認証は必要です。Pi backend が選択されている場合、`ensemble auth login --provider <provider-id>` は実効 user root の `auth.json` に credential を保存し、worker と共有します。Cursor backend が選択中なら `--provider` だけでは Pi 認証へ切り替わらず、Pi credential は設定されません。provider 環境変数も利用できます。`acp.env.PI_CODING_AGENT_DIR` ではなく `conductor.pi.agentDir`（または `PI_CODING_AGENT_DIR`）で user root を設定してください。認証手順は [Pi conductor セットアップ](pi-conductor-setup.md)を参照してください。

builtin Pi worker は未改変の `@yuru7/pi-sandbox` 0.5.0、同梱の model judge、公開 `@otolab/pi-permission-system@46.1.1-otolab.0`（依存キーは `@gotgenes/pi-permission-system` の npm alias）をこの順に CLI の `-e` で必ず読み込みます。起動時に `<agentDir>/pi-sandbox.json` がなければ `{"approvalMode":"human"}` のみを配置し、既存ファイルは上書きしません。原版の設定優先順位によって既存 `sandbox.json` の approval が変わる場合や、信頼された project の approval 設定が優先される場合があります。詳細は [builtin Pi worker の sandbox の限界](builtin-pi-worker-security-limits.md) を参照してください。利用者の `settings.json` に登録する必要はなく、他の拡張の探索も無効にはしません。permission extension の既定ではすべての tool が `ask` です。起動時に `<agentDir>/extensions/pi-permission-system/config.json`（既定 `~/.ensemble/pi/extensions/pi-permission-system/config.json`）がなければ同梱の `{"permission":{"*":"ask"},"authorizerChain":["ensemble-model-judge"]}` を配置し、既存ファイルは上書きしません。このファイルを編集してポリシーを変更できます。起動時に `<agentDir>/extensions/ensemble-model-judge/config.json` がなければ、空の provider・model を持つ雛形を配置し、既存ファイルは上書きしません。利用者が provider・model を設定するまでは judge は defer します。defer の理由は、有効で書き込み可能な permission review log に種別だけを記録しますが、同じログの他の行には操作内容が含まれ得ます。新規・既存環境での有効化と動作確認、送信データ、登録衝突と dispatch・入力相関の前提は [モデル判定](model-judge.md) を参照してください。judge 実行中の取消し後に通常の操作確認が残った場合は、[対象 pending の明示解消](builtin-pi-worker-restrictions.md#取消し後の通常-permission) を参照してください。

`ask` は authorizer chain の後、未解決なら ACP の permission 要求として conductor に渡され、ensemble の permission フローで判断されます。自動判断される場合もあり、毎回オペレータに確認するわけではありません。

builtin worker は起動時の Ensemble 判断が許可なら Pi に `--approve`、未確認または拒否なら `--no-approve` を渡します。許可時は `<cwd>/.pi/extensions/pi-permission-system/config.json` と、その隣の `config.local.json` を project の許可設定として読みます。project 設定は agentDir の設定より後に、local ファイルは同じ場所の `config.json` より後に評価されます。isolated Issue では通常 worktree が cwd なので、そこに checkout された `.pi/` が対象です。未 commit の `config.local.json` は元の repository から自動では入りません。workspace を指定した場合は実際の起動 cwd を確認してください。

**trust は許可設定だけに限りません。** project の Pi settings、prompt、skill、extension、`mcp.json`、sandbox の approval などにも影響します。project の設定や拡張を確認し、信頼できる repository で使用してください。project の sandbox approval によっては conductor を通る保証もありません。agentDir や project の任意の拡張は隔離されません。必須拡張を読み込まずに使いたい場合は BYO Pi runtime を選んでください。conductor と BYO にはこの組み込みを適用しません。制限の層全体、承認の流れ、保証しない範囲は [builtin Pi worker の動作制限](builtin-pi-worker-restrictions.md) を参照してください。

利用者側にも同じ拡張を別パスで install している場合、自動 dedup はせず両方を読み込みます。旧版 46.1.0 の2コピーを試したときは、両方を承認する場合に確認が2回発生し、command 名も `permission-system:1` / `permission-system:2`（auto-approve も同様）に変わることを確認しています。確認重複を避けるには worker を停止し、`<agentDir>/settings.json` や project の `.pi/settings.json` の `packages` / `extensions`、または利用者が追加した拡張の配置先を確認して、**利用者側の重複登録・コピーだけ**を自分で外してください。Pi CLI を利用する場合は `PI_CODING_AGENT_DIR` を同じ agentDir に合わせ、対応する source を指定した `pi remove <source>`（project 登録は `--local`）でも package 登録を外せます。policy の `config.json` や他の拡張は削除しないでください。ensemble は利用者のファイルを自動削除せず、必須同梱版も省略せず、`-ne` は付けません。任意の異版の二重読み込みについて互換性は保証しません。

builtin Pi ACP adapter の `HOME` / `USERPROFILE` は、実効 Pi user root の下にある Issue・worker 別 directory に設定します。実効 root は `conductor.pi.agentDir` > `PI_CODING_AGENT_DIR` > `HOME/.ensemble/pi` です。conductor が Pi 以外でも、この順で builtin worker の Pi root を解決します。新規保存先は `<agentDir>/worker/<repoKey>/issue-<issueNumber>/<workerKey>/` です。`ENSEMBLE_USER_ROOT` はこの既定 Pi root を変更しません。workspace は `<agentDir>/worker/<repoKey>/workspace/<slugKey>/<workerKey>/` です。`workerKey` は worker 名を安全に符号化した識別子です。同じ repository で別 Issue の同名 worker を同時に処理しても、upstream adapter の map 全体の read-modify-write は交差しません。Pi CLI とその shell command には wrapper が起動時の利用者 `HOME` / `USERPROFILE` を戻すので、Git identity や SSH / GitHub CLI 設定は通常の home から参照できます。`acp.env.HOME` / `acp.env.USERPROFILE` は Pi CLI と shell command に渡す home を変更します。Pi の settings / auth root は別に `conductor.pi.agentDir` で指定します。shell command からその root の設定・credential を利用できるため、worker に許可する操作と併せて管理してください。home の解決方法は子ツールごとに異なります。たとえば macOS の OpenSSH は `HOME` ではなく OS account の home を使います。

以前のバージョンでは `conductor.pi.agentDir` と `PI_CODING_AGENT_DIR` が未指定で、`ENSEMBLE_USER_ROOT` が `HOME/.ensemble` と異なる場合、worker は `${ENSEMBLE_USER_ROOT}/pi` を使っていました。修正後は worker の認証・user resource と新規 HOME / map / transcript の参照先が `HOME/.ensemble/pi` に変わります。旧 root にだけ credential や設定がある場合は、現在の root を確認して再ログインするか、必要な設定を安全に移してください。旧 root を使い続けるには `conductor.pi.agentDir` または `PI_CODING_AGENT_DIR` に `${ENSEMBLE_USER_ROOT}/pi` の実 path を明示します。この場合 conductor と Pi backend の `ensemble auth` も同じ旧 root を使います。credential や設定を自動コピー・削除せず、旧 credential の存在による fallback も行いません。

各 builtin Pi session の `HOME` は SessionResumeStore と worker generation に記録します。設定変更後も既存 session の resume と履歴 reader は保存済み root を使います。Pi の resource / auth root は現在の設定で別途解決します。旧 Store に root がない場合は旧 user-root 配下へ戻ります。resume 時に旧 shared map を移行するときは、保存 session ID と cwd、transcript header を照合して対象 entry だけを新しい map へ copy します。旧 map と transcript は消さず、map entry の旧 transcript path もそのまま使います。移行先 map がすでにある場合はそれを優先し、対象 session が見つからない・identity が合わないときは旧 map を混ぜず resume を失敗させます。map がない場合に限り、reader は保存済み worker HOME と既知の旧 HOME の map を参照します。選択された map に対象 session がなければ別 map へ fallback しません。Issue / workspace の各 worker HOME は lock し、同じ HOME の adapter が並行起動した場合は後続を失敗させます。保存 root の移設・改名は自動追跡せず、保存先が見つからない場合は fail-closed です。詳細は [ADR 0089](adr/0089-builtin-pi-worker-storage-root-per-session.md) を参照してください。BYO と builtin の間で既存 session を切り替えて resume することはできません。operator-agent の `common.pi.agentDir` は operator 自身の Pi resource root であり、worker の保存 root や履歴 reader の探索先は変更しません。

workspace rename 後、保存元と現在の workspace が異なる builtin Pi worker は、保存済み HOME を元の workspace identity で検証し、ACP cwd が保存されていることも確認します。再作成までは起動・指示を保留します。新 session には現在の workspace 用 HOME を使い、旧 session ID と HOME は generation に残します。旧 session の会話は新 session に引き継がれません。

POSIX では wrapper が `<agentDir>/worker` と起動した repository の worker storage tree にある既存 directory を `0700`、map・transcript file を `0600` に直します。新規 file は wrapper の `umask 077` を継承します。保存 tree 内に symlink または通常 file / directory 以外がある場合は、誤った場所を chmod しないよう builtin の起動を失敗させます。Windows では Node.js の mode 指定を ACL の代わりにせず、`icacls.exe` で専用 parent と repository storage tree の owner を現在の account SID に揃え、DACL をその account だけに制限します。Windows PowerShell の .NET ACL API で owner と ACE を読み戻して検証し、PowerShell / `icacls.exe` / ACL の設定・検証に失敗した場合は builtin adapter を起動しません。map / transcript が指定先内に通常の方法で作られる限り、既存と新規の directory / file にこの ACL が適用されます。対象は worker の map / transcript 保存先だけで、共有 Pi settings / auth root、BYO、同じ OS account の別 process、管理者 / SYSTEM / backup privilege、ACL を無視する storage、upstream が指定先外へ書く・ACL を明示的に広げる場合は対象外です。固定 upstream の更新時に保存先と permission の振る舞いを再確認してください（[ADR 0070](adr/0070-issue-scoped-builtin-pi-storage.md)、[ADR 0071](adr/0071-builtin-pi-storage-windows-acl.md)）。

同梱 fork の `session/list` は `PI_CODING_AGENT_SESSION_DIR` を参照せず、Pi user root の `settings.json.sessionDir`（未指定なら `agentDir/sessions`）を探索します（BYO / builtin 共通）。そのため worker map が失われると、transcript が残っていても upstream の discovery fallback からは見つかりません。builtin の保存 session を `session/load` できない場合、resume は worker failure として終了し、新しい session の作成や resume prompt の送信は行いません。ResumeStore の旧 session ID は保持されます。reader も map なしでは transcript を推測せず `unavailable` を返します。map がない場合の自動復旧は行わない、という制約は [ADR 0068](adr/0068-builtin-pi-home-and-resume-safety.md) に記録しています。

### ACP model tag と model catalog

model ID・任意の reasoning と tag mapping は環境ごとの `.ensemble/config.yaml` に置きます。team profile は `workers[]` の各 worker インスタンスに `modelTag` だけを指定します。

```yaml
# config.yaml
acp:
  defaultPreset: codex
  models:
    opus:
      model: YOUR_OPUS_MODEL_ID
      reasoning: high
    sonnet: YOUR_SONNET_MODEL_ID
    haiku: YOUR_HAIKU_MODEL_ID
    lite:
      model: YOUR_SONNET_MODEL_ID
      reasoning: low
  tags:
    high: opus
    default: sonnet
    low: haiku
    lite: lite
    urgent: opus
```

```yaml
# profile.yaml
workers:
  - name: implementer
    kind: implementer
    modelTag: high
  - name: reviewer
    kind: reviewer
    modelTag: default
  - name: researcher
    kind: researcher
    modelTag: urgent
  - analyst # 文字列 shorthand も default tag
```

model catalog は従来どおり model ID の文字列で指定できます。構造化エントリには `model` と任意の `reasoning` を指定し、Cursor preset 用に任意の `cursorFast` も指定できます。`model` と `reasoning` は空でない文字列、`cursorFast` は boolean です。Codex の `reasoning` には `low`、`medium`、`high`、`xhigh`、`max`、`ultra` などがありますが、対応値は model と client に依存します（[Codex 設定リファレンス](https://developers.openai.com/codex/config-reference/)）。ensemble は値の一覧を固定せず Codex に渡します。設定として受け付けられても、利用する model がその値に対応するとは限りません。

`models` と `tags` は user config → project config の順に deep merge します。構造化エントリの `model`、`reasoning`、`cursorFast` も個別にマージします。例えば user 側の `opus: YOUR_OPUS_MODEL_ID` に対して project 側で `opus: { reasoning: high }` と書くと、model ID を引き継いで reasoning を追加できます。逆に project 側で文字列 shorthand を指定すると、user 側のエントリ全体を置き換え、user 側の属性も消します。`model`、`reasoning`、`cursorFast` のいずれかを指定した構造化エントリの最終結果に `model` がない場合や、指定した値の型が合わない場合はエラーです。Cursor の別設定経路がない `cursorFast` は Cursor 用 field として parse しますが、明示すると spawn 前に fail fast します。model-only の `model` は公式 CLI の `--model` option にそのまま渡します。

profile の `workers[].modelTag` と config の `acp.tags` key は任意の文字列で、空文字や空白だけの文字列もそのまま照合します。YAML では `modelTag: ""` のように書き、空 tag key は `"": blank`、空白 tag key は `"  ": spaced` のように引用符で囲みます。`high` / `default` / `low` / `lite` は組み込み team 向けに意味を定めた推奨 tier で、詳しくは [user team の modelTag](user-teams.md#worker-modeltag-と-tier-の慣習) を参照してください。`lite` は default 相当の model と短めの reasoning などで throughput を優先する tier で、Cursor ACP の fast mode（`cursorFast`）とは別概念です。`default` 以外の選択 tag（空文字・空白のみを含む）の mapping がなければ harness warning を出して `acp.tags.default` を試し、それもなければ model を注入せず ACP preset の既定を使います。`modelTag` を省略した worker が内部で選ぶ `default` は warning なしで preset の既定を使います。`modelTag: default` を明示した worker で mapping がなければ warning を出して preset の既定を使います。mapping があるのに参照先 key が `models` にない場合は起動前にエラーにします。tag mapping と resume digest の判断は [ADR 0062](adr/0062-worker-acp-model-tags.md)、[ADR 0063](adr/0063-explicit-default-model-tag-warning.md)、[ADR 0064](adr/0064-worker-model-tags-allow-empty-strings.md) に記録しています。

worker 名・kind ごとの model 表は設けません。profile の `modelTag` は組み込み語を含む任意の文字列を受け付けます。preset・spawn env・model ID は引き続き config 側が正本です。

model と reasoning の渡し方は preset ごとに異なります。Cursor model-only の ensemble 契約は、公式 CLI option に model ID をそのまま渡すことです。ACP の応答やサマリ値は上流内部の runtime attestation ではありませんが、その attestation を毎回要求しません。

| preset | model の渡し方 | reasoning / model variant |
|--------|----------------|--------------------------|
| `cursor` | 公式 CLI の `agent --model <model-id> acp` に model ID をそのまま渡す | 別 field の `reasoning` / `cursorFast` は spawn 前に fail fast。省略時は capability / setter を送らず Cursor CLI の既定に委ねる |
| `claude` | session metadata の Claude settings に加え、`model` config option を session 作成・load 後に設定 | `reasoning` は ACP config option `effort` |
| `codex` | `CODEX_CONFIG` JSON の `model` | `reasoning` は同じ JSON の `model_reasoning_effort` |
| `pi` | ACP config option `model`。値は `provider/model-id` 形式 | `reasoning` は ACP config option `thought_level` |
| `custom` | 汎用の注入契約なし。tag が model ID に解決された場合は spawn 前にエラー | model 注入と同様に非対応 |

Cursor の公式 CLI reference は `--model <model>` を使用モデルの指定として掲載し、ACP docs は `agent acp` を advanced integration 向けの起動方法として案内しています（[CLI parameters](https://prod.cursor.com/docs/cli/reference/parameters)、[ACP docs](https://prod.cursor.com/docs/cli/acp)）。そのため model-only の ensemble 経路は、解決した ID をこの option にそのまま渡すところまでを契約とします。内部 runtime の model を各 session で独立に証明することは要件にしません。

一方、[forum #159748](https://forum.cursor.com/t/cursor-cli-agent-model-ignores-reasoning-thinking-level-suffix/159748) は、CLI の reasoning suffix が落ちたという別個の報告です。Cursor 担当者は後日、最新版で再確認するよう依頼しましたが、現在の作業では対象 model を使った認証付き再現をしていません。model ID に suffix がある場合も値はそのまま `--model` に渡しますが、suffix の個別挙動を確認済みとはしません。この再現は [Issue #638](https://github.com/otolab/agents-ensemble/issues/638) で引き渡し後に確認します。

[forum #174835](https://forum.cursor.com/t/cursor-cli-acp-reports-grok-4-6-fast-despite-explicitly-selecting-the-listed-non-fast-model/174835) では、picker capability がない ACP session で non-Fast ID が Fast に置き換わり、実 request も Fast variant になった例を Cursor 担当者が説明しています。picker と setter 後の ACP `currentValue` は session option の報告であり、runtime model の attestation ではありません。[別の報告](https://forum.cursor.com/t/document-and-stabilize-non-fast-model-selection-for-acp-stdio-sessions/165622) にも ACP 応答と内部 session slug の食い違いがあります。これらの報告を踏まえ、現在は別 field の `reasoning` / `cursorFast` を明示した場合は spawn 前に失敗させ、`cursorFast` 省略時は capability / setter を送らず CLI default に委ねます。実際の default variant は未確認です（[ADR 0054](adr/0054-cursor-acp-runtime-verification.md)、[ADR 0055](adr/0055-cursor-model-only-cli-contract.md)）。

`claude` と `pi` の model ID は各 ACP session config option が広告する値を指定します。Pi ACP の同梱 fork adapter は `provider/model-id` を広告し、model と thinking level を session 単位で設定します（[ADR 0067](adr/0067-pi-acp-upstream-package-wrapper.md)）。この `model` / `thought_level` は worker の Pi ACP session 用で、Pi conductor の `conductor.backend: pi` が読む `settings.json` / `models.json` や `ModelRuntime` の設定とは別経路です。Pi conductor の設定・認証は [専用ガイド](pi-conductor-setup.md)を参照してください。ACP の thinking level は model が対応する範囲に限られます。Pi 0.85.1 の issue #9768 では、`set_thinking_level` が成功を返しても `get_state` が古い値を返し続ける事例が報告されています。投稿では非同期の設定更新を待たずに RPC 応答する実装が原因候補に挙がり、maintainer は model が level を clamp する可能性にも触れています。この issue は completed で閉じられていますが、harness は成功応答だけを信用せず、設定後の値が一致しない場合は最初の prompt より前に attach を失敗させます（[Pi issue #9768](https://github.com/earendil-works/pi/issues/9768)）。Claude は model metadata だけでは SDK 側の設定で値が戻る可能性があるため、session 作成・load 後にも `model` と必要な `effort` を設定します（[`claude-agent-acp` 0.70.0](https://github.com/agentclientprotocol/claude-agent-acp/blob/v0.70.0/src/acp-agent.ts)）。

ACP v1 の session config option は Agent が session setup 時に現在値と候補を返し、`session/set_config_option` の response で設定後の option を返します（[ACP v1 仕様](https://agentclientprotocol.com/protocol/v1/session-config-options)）。`claude` / `pi` では harness が候補に指定値があることと、設定後に Agent が報告した `currentValue` が要求値と一致することを確かめてから最初の prompt を許可します。これは ACP adapter が報告する session configuration の確認であり、backend が実際に使う model / effort の attestation ではありません。Cursor の model-only 経路はこの setter を使わず、公式 CLI `--model` option に値を渡す契約です。option 不在、候補不一致、setter error、報告値不一致は対応する ACP config-option 経路の attach error とします。resume 時、builtin Pi の `session/load` 失敗は新しい session に fallback せず attach を失敗させ、保存済み ID を保ちます（[ADR 0068](adr/0068-builtin-pi-home-and-resume-safety.md)）。builtin Pi 以外で通常の `session/load` が失敗した場合は新しい session に切り替えます。一方、ACP config-option の検証・適用エラーは attach を失敗させ、新しい session への切り替えでは隠しません。

tag mapping がない場合は従来どおり各 preset の native default に委ねるため、段階的に tag を割り当てられます。`codex` の model mapping では、既存の `CODEX_CONFIG` があれば JSON object 文字列である必要があります。`acp.env` の値は親プロセスの同名環境変数より優先されます。Codex ACP では `MODEL_PROVIDER` が `CODEX_CONFIG.model_provider` より優先され、どちらもなければ Codex の設定に委ねられます。harness は `model` と、指定された場合だけ `model_reasoning_effort` を上書きし、他の JSON キーを保持します。catalog に `reasoning` がない場合、既存の `CODEX_CONFIG` にある値も保持し、そこにもなければ Codex の既定に委ねます。`MODEL_PROVIDER` の値そのものは保存せず、resume fingerprint には hash のみを保持します。

`reasoning` は空でない文字列として扱い、preset 間で共通の enum は設けません。`claude` / `pi` では advertised option と報告された値を確認し、Codex では `CODEX_CONFIG` に渡します。Cursor の公式 model-only 経路は `model` を `--model` に渡すことです。別 field の `reasoning` / `cursorFast` に対応する安定した公式注入経路は確認できないため、明示時は spawn 前に失敗します。model ID に含まれる suffix は値の一部としてそのまま渡しますが、その suffix が上流で適用されたと主張しません。`custom` は command 任意のため汎用経路を仮定せず、tag が model catalog に解決された場合は [model catalog の設定](#acp-model-tag-と-model-catalog) と [ADR 0052](adr/0052-acp-model-injection-by-preset.md) を示して spawn 前に失敗します。`acp.env` は引き続き custom command に渡せます。

### ACP spawn env（`acp.env`）

`acp.env` は codex-acp 等の子プロセス spawn 時に渡す環境変数の正本です。team profile に preset / env の直書きはありません（`acp` / `workers[].acp` を YAML に書くと load 時エラー）。worker ごとのモデル tier は profile `workers[].modelTag` で選びますが、model ID と mapping は `acp.models` / `acp.tags` に置きます。

#### 設定レイヤーの用語（混同防止）

| レイヤー | 正本 | 扱うもの |
|----------|------|----------|
| **team profile** | `profile.yaml` / `--profile` | conductor と workers（kind・workspace・`modelTag`・Skill 素材など）。modelTag は worker の tier 選択のみ |
| **ensemble config** | `.ensemble/config.yaml` | ACP（preset・`env`・model ID catalog・tag mapping）、session・GitHub・conductor model 等 |
| **Codex profile** | `~/.codex/config.toml` + `codex --profile <name>` | Codex CLI の世界の profile（ensemble team profile とは無関係） |

#### env のマージ順（後勝ち）

spawn 解決時、子プロセスへ渡す env は次の順でマージされます。

1. **builtin preset 既定** — 例: codex の `INITIAL_AGENT_MODE: agent`
2. **config `acp.env`** — 選択された user config（`--config` 指定時は標準 user config を置換）→ project の deep merge 済み

`acp.env` は他キーと同様に deep merge し、project 層が user 層の値を上書きします。`--config` 指定時は明示ファイルが user 層となり、標準 user config は読み込みません。CLI / 環境変数による `acp.env` の個別キー上書きは Phase 1 では未提供。spawn 時は `process.env` を基底に `spawn.env` が上書きする（[ADR 0028](adr/0028-authentication-delegation-and-ensemble-auth.md)）。

#### LiteLLM（OpenAI 互換ゲートウェイ）向け config 例

Codex worker の接続先は Codex の provider 設定で定義し、`acp.env.MODEL_PROVIDER` で使う provider ID を選びます。ensemble はこの環境変数を `codex-acp` に渡すだけで、TOML ファイルを選んだり読み込んだりはしません。

`@agentclientprotocol/codex-acp` は `packages/core/package.json` で **2.12.0** に pin されています。`CODEX_CONFIG` は Codex session config に merge する **JSON オブジェクト文字列**として `JSON.parse` されます。TOML のパスを設定すると JSON parse に失敗します。`MODEL_PROVIDER` は新しい session に渡す **provider ID** で、設定ファイルの選択には使われません。`INITIAL_AGENT_MODE` は初期の承認・sandbox mode を選びます。有効な mode ID は `read-only`、`workspace-write`、`agent`、`agent-full-access`、`permission-profile:<profile-id>` です。

`INITIAL_AGENT_MODE` が未設定または空文字列の場合、Codex が現在利用可能な mode として返した permission profile のうち、config の active profile に一致するものがあればそれを選びます。一致する profile がなければ既定の `agent` を選びます。一方、未知の**非空**値が指定された場合は active profile を調べず、`agent` に戻ります。したがって、空文字列は未設定と同じ扱いですが、未知の値とは fallback の経路が異なります。ensemble は値を解釈せず、`acp.env` から子プロセスへ渡します。

2.12.0 では、ACP session から渡された MCP server と Codex config の `mcp_servers` を併せて扱います。同名 server が Codex config にすでに定義されている場合は、既定で ACP 側の重複を除き、Codex config の定義を使います。そのため `CODEX_CONFIG` に置いた server / tool 単位の設定（`output_token_limit` など）を保持できます。`DISABLE_MCP_CONFIG_FILTERING=true` はこの重複除去を無効にします。この変更は MCP server 設定の解決方法に関するもので、Codex 本体の応答上限や切り詰め動作が変わることを意味しません。

以下は **2.3.0 時点の実測記録**です。2.3.0 の既定 `agent` と明示的な `workspace-write` は、どちらも `approvalPolicy=on-request` かつ `workspaceWrite` sandbox ですが、approval reviewer が異なります。`agent` は `auto_review` で Codex 側が審査し、明示 `workspace-write` は `user` で client 側に判断を求めます。そのため `on-request` だけから、すべての確認が ACP `session/request_permission` として harness に届くとは限りません。`user` reviewer は client に review を委ねますが、ACP permission request が実際に発生するかは個別の操作・審査によります。当時の `workspace-write` 試行では ACP request が届き、`auto_review` の `agent` 試行では届きませんでした。これは approval の振り分けの違いであり、両 mode の sandbox policy はどちらも `workspaceWrite` です。詳細は [codex-acp 2.3.0 の mode 定義](https://github.com/agentclientprotocol/codex-acp/blob/v2.3.0/src/AgentMode.ts)を参照してください。

当時の 2.3.0 / ACP v1 harness smoke では、既定 `agent` は ACP permission request なしで tool update 4 件を返し、marker file の作成まで観測しました。session log は `on-request` / `auto_review` / `workspace-write` でした。この request の不在は `auto_review` reviewer の経路と矛盾せず、それ自体は承認処理の bypass を示しません。ただし、個別の auto-review 判断は記録されていません。また probe path が Codex の writable roots 外だったことも確認できていないため、marker 作成が sandbox 境界の内外どちらで起きたかも、この結果だけでは結論づけられません。一方、`INITIAL_AGENT_MODE=workspace-write` を明示した試行では ACP permission request 1 件を受け、harness が `reject_once` を返すと prompt は `cancelled` となり、marker は作成されませんでした。これはその試行で ACP 経由の拒否を確認した結果であり、他 mode・path の sandbox 挙動まで証明するものではありません。

Codex の model ID はトップレベルの `model`、provider は `model_provider` で指定し、provider IDに対応する `[model_providers.<id>]` から接続先・API形式・認証方法を読みます。worker では Codex が通常の設定レイヤー（主に `~/.codex/config.toml`）を読み、必要であれば `CODEX_CONFIG` の JSON が session config に加わります。`MODEL_PROVIDER=litellm` だけでは、Codex は別ファイル `litellm.config.toml` を探さず、model IDも選びません。

`CODEX_CONFIG` の JSON には `model`、`model_provider`、`model_providers` などCodex session configのキーを含められます。ただし `MODEL_PROVIDER` を設定した場合は、codex-acp が新しいsessionの provider IDとしてその値を別途渡し、JSON内の `model_provider` より優先します。model IDとprovider IDに対応する定義は、それぞれCodexの通常configかJSON設定に必要です。model IDはLiteLLM側で提供されるものを指定してください。

以下の例では秘密値を記載せず、環境変数名を使います。実際の `LITELLM_API_KEY` はシェル等で設定してください。

#### A. provider 設定を正本 config にまとめる（推奨）

provider 定義を `~/.codex/config.toml` に置き、ensemble config では provider ID だけを指定します。Codex CLI と worker が同じ provider 定義を参照し、worker の接続先は `MODEL_PROVIDER` で切り替えられます。

```toml
# ~/.codex/config.toml
model = "YOUR_LITELLM_MODEL_ID"
model_provider = "litellm"

[model_providers.litellm]
name = "LiteLLM"
base_url = "https://litellm.example/v1"
wire_api = "responses"
env_key = "LITELLM_API_KEY"
```

```yaml
# ~/.ensemble/config.yaml または <repo>/.ensemble/config.yaml
acp:
  defaultPreset: codex
  env:
    MODEL_PROVIDER: litellm
```

`model` にはLiteLLM側で提供する実際のmodel IDを指定します。Codex CLI とworkerの両方がこのmodel設定を使います。`MODEL_PROVIDER` はworker sessionで使うproviderだけを選び、model IDは変更しません。別providerへ切り替える場合は、そのproviderでも同じmodel IDが利用できることを確認してください。Codex CLIで別の既定providerを使う場合は、`model_provider` をそのprovider IDにします。認証値は設定ファイルに書かず、Codexが参照する環境変数で渡してください。

#### B. Codex CLI のprofile overlayを使う

Codex CLI の `codex --profile litellm` は、まず `~/.codex/config.toml` を読み、その上に `~/.codex/litellm.config.toml` を重ねます。profile ファイルには `[profiles.litellm]` ではなく通常のトップレベル設定を書きます。Codex 0.134.0 以降、`config.toml` 内の `[profiles.litellm]` と `profile = "litellm"` による指定は使われません。

```toml
# ~/.codex/litellm.config.toml — Codex CLI 用 overlay
model = "YOUR_LITELLM_MODEL_ID"
model_provider = "litellm"

[model_providers.litellm]
name = "LiteLLM"
base_url = "https://litellm.example/v1"
wire_api = "responses"
env_key = "LITELLM_API_KEY"
```

このprofile overlayは **Codex CLI 用**です。ensemble worker は `codex-acp` から Codex `app-server` を起動する経路であり、`codex --profile` を指定できません。worker にはAのように provider 定義を `~/.codex/config.toml` に置くか、Cのように `CODEX_CONFIG` でsession設定を渡してください。Codex の `config.toml` に別TOMLを読み込む公式include機能はありません。CLI profileとworkerで別ファイルを正本にする場合、worker側の設定にも同じprovider定義が必要です。手動で同期するか、設定生成で両方を作成してください。

#### C. worker 用 JSON 設定を別ファイルで管理する

小規模な設定や検証では、worker 専用の JSON ファイルを用意し、その**内容**を `CODEX_CONFIG` に渡せます。`CODEX_CONFIG` 自体にはファイルパスではなくJSON文字列を設定します。例えば、次のファイルを作成します。

```json
{
  "model": "YOUR_LITELLM_MODEL_ID",
  "model_providers": {
    "litellm": {
      "name": "LiteLLM",
      "base_url": "https://litellm.example/v1",
      "wire_api": "responses",
      "env_key": "LITELLM_API_KEY"
    }
  }
}
```

そのファイルの内容を環境変数に読み込み、`acp.env` では `CODEX_CONFIG` を上書きしないで起動します。

```sh
export CODEX_CONFIG="$(jq -c . "$HOME/.codex/ensemble-worker.json")"
ensemble issue 123
```

```yaml
# ~/.ensemble/config.yaml または <repo>/.ensemble/config.yaml
acp:
  defaultPreset: codex
  env:
    MODEL_PROVIDER: litellm
```

`jq -c` は JSON を1行に整形して環境変数へ渡します。`acp.env` に `CODEX_CONFIG` を設定した場合は、親プロセスから継承した値より `acp.env` の値が優先されます。設定を別ファイルで保ちたい場合は、ファイル内容を起動前に環境変数へ変換してください。CではCodex CLIのprovider設定は変わらず、JSONはworker sessionにのみ適用されます。

#### Codex CLI と ensemble worker の違い

| 起動方法 | 設定の選択・読み込み | LiteLLM の指定 |
|----------|--------------------|----------------|
| `codex --profile litellm` | Codex CLI が `~/.codex/config.toml` に `~/.codex/litellm.config.toml` をoverlay | profileファイルに `model`、`model_provider`、provider 定義を記述 |
| ensemble の Codex worker | `codex-acp` → Codex `app-server`。`--profile` は渡せない。Codex の通常 config とsession設定を利用 | `MODEL_PROVIDER` でprovider IDを選択し、`model` は通常config（A）または `CODEX_CONFIG` JSON（C）で指定 |

`CODEX_CONFIG_PROFILE` によるprofile名指定は Codex 側で未実装です（[openai/codex#38104](https://github.com/openai/codex/issues/38104)）。したがって worker のprofile選択手段としては使えません。

#### resume と `acp.env` 変更

config digest と ACP spawn fingerprint の差は、`resume-feasibility` / 旧 `full` scheme のどちらでも resume を事前拒否する条件にしません。保存時の preset / runtime / command / args / model / reasoning / env は診断情報として保持し、resume は現在 clone の config と profile で `session/load` を試みます。保存 session を実際に復元できない場合は、backend / runtime の復旧方針に従って失敗を通知します。古い prompt や tool call は再送しません。詳細は [ADR 0048](adr/0048-session-resume-feasibility-config-digest.md)、[ADR 0054](adr/0054-cursor-acp-runtime-verification.md)、[ADR 0067](adr/0067-pi-acp-upstream-package-wrapper.md) を参照してください。

### Pi resource root

`conductor.backend: pi` のとき、Pi 1.x の標準ファイル名・ディレクトリを次の 2 層から解決します。project が許可済みならプロジェクト層がユーザ層を上書きし、未確認・拒否なら user 層のみを使います。

| 層 | 既定パス |
|----|----------|
| ユーザ | `~/.ensemble/pi/` |
| プロジェクト | `<repoRoot>/.ensemble/pi/` |

`conductor.pi.agentDir` / `conductor.pi.projectDir` は resource root のパスだけを上書きします。相対パスは `<repoRoot>` 基準、`~` はユーザ home 基準です。

builtin Pi worker は conductor と同じ実効 user resource / auth root を使います。既定 Pi root は `HOME/.ensemble/pi` であり、`ENSEMBLE_USER_ROOT` では変わりません。旧保存先からの移行は [Pi worker runtime](#pi-worker-runtime) を参照してください。conductor transcript は Ensemble user root の sessions 配下、worker map / transcript は worker 専用 HOME 配下であり、resource / auth root と区別します。resume では保存済み worker HOME を再利用し、resource / auth は現在の Pi root を使います。

各 root の Pi 標準 resource を次のように解決します。

- `settings.json` / `auth.json`: user → project の deep merge。credential は provider 単位で project entry を優先します。
- `models.json`: Pi 標準の `providers` / `models` / built-in `modelOverrides` / request headers を model 解決へ反映します。Google Gemini 3+ を model ID に世代が現れない名前で提供する場合は、`google-generative-ai` / `google-vertex` model の `compat.supportsStrictMode: true` で strict tool schema 対応を明示できます。
- `extensions/`: ExtensionAPI の tool を読み込み、fixed harness tools と local extension tools を conductor の custom tools として追加します。同名の harness tool は上書きしません。MCP は下記の Pi 公式 extension が担当します。
- `skills/`: Pi 標準の skill discovery（`DefaultResourceLoader`）で索引します。system prompt には name / description / location のカタログを載せ、本文は `read` または `/skill:<name>` で読みます。Pi SDK は resource root の `skills/` と設定で追加した path に加え、`$HOME/.agents/skills/` と trust 済み cwd の祖先にある `.agents/skills/` も discovery します。これら `.agents/skills` の探索先は `agentDir` では変わりません。`settings.json` の `skills` 配列で `.claude/skills` 等の追加パスを指定できます。profile の `conductor.piSkills`（省略時は有効）で無効化できます。
- `prompts/`: Markdown template を読み込み、`/name args` の user prompt を Pi 標準の引数置換で展開します。
- `themes/`: Pi 標準 JSON として読み込み、project 同名を優先します。conductor は headless `AgentSession` のため TUI renderer がなく、theme の色・表示設定はモデル入出力には適用しません。
- MCP の `mcp.log`、OAuth credential の `mcp-auth.json`、OAuth refresh lock は user resource root（`conductor.pi.agentDir`）の配下に置きます。Pi SDK の標準 `getAgentDir()` が参照する `PI_CODING_AGENT_DIR` / `~/.pi/agent/` の既定先には依存しません。Ensemble が設定・認証情報の read-modify-write を直列化する lock は `${agentDir}.lock` として sibling に置きます。これは Pi/MCP の保存データではなく、旧版・新版 Ensemble 間でも同じ lock を使い続けるための意図的な例外です。

Pi builtin worker では、同梱 `@otolab/pi-acp@0.0.35-otolab.4` が Pi CLI child に実効 user resource root を `PI_CODING_AGENT_DIR` として渡します。Pi SDK 1.11.0 は user resources として `agentDir/prompts/`、`agentDir/extensions/`、`agentDir/skills/` を読みます。prompt は child の `get_commands` RPC で公開され、adapter が ACP の `available_commands_update` に変換します。`agentDir/extensions/` の extension code は worker の Pi session 内で実行されるため、信頼できるものだけを置いてください。

Pi SDK は user root とは別に、worker cwd の `.pi/` も project resource root として扱います。builtin worker の launcher は Ensemble の起動時判断に応じて `--approve` / `--no-approve` を渡します。未確認・拒否時は Pi SDK の project resource と cwd 祖先の `.agents/skills` の探索が制限されます。許可時は project settings や extension なども信頼できる内容にしてください。Pi 単独の trust store は変更しません。明示的な trust override がない Pi CLI では、`project_trust` handler や Pi の trust store、次に `defaultProjectTrust`（`always` / `never` / `ask`）で判断します。対話 UI のない RPC mode で `ask` まで進んだ場合は未 trust です。未 trust の project extension は実行されず、project settings / skill / prompt も Pi SDK の resource としては読み込まれません。Pi SDK の同名 prompt は project 側が user 側（`agentDir/prompts/`）より優先されます。

同梱 `@otolab/pi-acp@0.0.35-otolab.4` には Pi SDK の resource loader とは別に file-based slash command の経路があります。adapter は adapter 専用 HOME の `~/.pi/agent/prompts/` と worker cwd の `.pi/prompts/` を読み、同名 command は先に走査する adapter HOME 側を優先します。ACP の `session/prompt` で該当 command が呼ばれると、adapter が template と引数を展開してから Pi CLI child へ送ります。そのため、adapter file command は同名の Pi SDK RPC prompt より先に解決されます。worker cwd の `.pi/prompts/` は Pi SDK の project prompt でもありますが、adapter の file command scan 自体は Pi SDK の project-trust 判定とは別に行われます。

HOME 由来の resource も別経路です。Pi CLI child の HOME は通常の host HOME が既定で、`acp.env.HOME`（Windows では `acp.env.USERPROFILE` も）を指定すると Pi CLI child と shell command の HOME が変わります。Pi SDK は child HOME の `.agents/skills/` を user skill として読み、trust 済み worker cwd の祖先にある `.agents/skills/` も project skill として探索します。どちらも `agentDir` の外です。

さらに `pi-acp-builtin` adapter 自身には worker ごとの HOME を設定します。この HOME は session map / transcript の保存に使われ、adapter の `~/.pi/agent/prompts/` と worker cwd の `.pi/prompts/` は上記 file command 経路で参照されます。adapter HOME の `~/.pi/agent/extensions/` と `~/.agents/skills/` は startup info に path が案内されますが、Pi CLI child の extension / skill resource root ではありません。child が実行する extension は `agentDir/extensions/` と、trust 済みの場合の worker cwd `.pi/extensions/` から読み込まれます。`acp.env.HOME` は Pi CLI child の HOME を変えますが、adapter 専用 HOME は変えません（[Pi worker runtime](#pi-worker-runtime)）。

このように `agentDir` は Pi user resources の root であり、builtin worker が参照する全 resource や入力を隔離する設定ではありません。`--no-approve` も `.pi` 全体の遮断やファイルアクセスの隔離ではありません。adapter 独自の `.pi/prompts` 等の読込や、明示した設定・symlink 経由のアクセスは残り得ます。

Pi conductor transcript と operator-agent の会話記録・state は Pi resource root とは別の保存先を使います。`agentDir` の切替だけではそれらの path は移動しません。各保存先は [session logging](session-logging.md) と [operator-agent の構成](architecture.md#operator-agent-の設定会話状態)を参照してください。

`ensemble models show [model]` は Pi の組み込み model 情報と、同じ user → project resource から解決した `models.json` / `modelOverrides` を使って `contextWindow` などを表示します。認証情報や headers の解決、remote catalog access は行いません。表示値は Pi の組み込み情報またはローカル定義に由来し、provider の実上限を検証した値ではありません。Cursor SDK など Pi 以外の backend では `contextWindow` を取得できないことを明示します。CLI の設定優先順、provider の選択、custom model の既定値は [Pi conductor セットアップと認証](pi-conductor-setup.md)を参照してください。

Pi の初回セットアップ、provider 認証、認証優先順、TTY / stderr の login、project OAuth の制約、`ensemble models list`、missing key / 401 の復旧は [Pi conductor セットアップと認証](pi-conductor-setup.md)を正本とします。この config reference では、headless conductor が `settings.json.apiKeys[provider]` の非 command 値を runtime override として使い、scalar `settings.json.apiKey` は別の fallback 経路で扱うこと、`models.json` の provider `apiKey` と `!command` も Pi resource として解決することを定義します。`!command` は conductor process の shell と OS user / 環境で実行され、worker permission 処理や harness の sandbox を通りません。repository の project resource も実行可能な設定として扱い、信頼できる設定でのみ使用してください。`gcloud auth print-identity-token` 等を連続実行しないためのキャッシュ付きヘルパーは harness では提供せず、[pi-conductor-setup.md の `!command` とトークン取得](pi-conductor-setup.md#command-とトークン取得の連続実行litellm--gcloud-等) と Node 実装の [scripts/pi/cached-auth.mjs](../scripts/pi/cached-auth.mjs) を参照してください。`@agents-ensemble/cli` の配布物には `scripts/pi/cached-auth.mjs` と、これへ委譲する非推奨の `.sh` wrapper が含まれます。既存 `~/.ensemble/pi/cached-auth.sh` コピーからの移行と p50 測定手順も Pi セットアップガイドに記載しています。Pi の MCP HTTP OAuth は provider OAuth とは別に、公式 MCP extension が管理します。

#### `settings.json` の headless 対応範囲

conductor は Pi 1.x の `createAgentSession` / `DefaultResourceLoader` を headless で使います。TUI と package manager は起動しないため、`settings.json` は Pi 標準のファイル名と resource path の意味を保ちますが、headless conductor が実際に参照するキーだけを契約とします。

この契約のコード正本は [`pi-headless-settings.ts`](../packages/core/src/conductor/pi-headless-settings.ts) の `PI_HEADLESS_SETTING_DEFINITIONS` です。各キーには、conductor 内の `model-selection` / `auth-fallback` / `resource-path`、Pi SDK の `settings-manager-override` のいずれかの適用チャネル、または `ignored` が定義されています。表はコード正本を利用者向けに説明したものです。表にないキーも `ignored` と同じ扱いです。

実際に効くキーは次のとおりです。

| キー | 適用チャネル | headless conductor での意味 |
|------|--------------|----------------------------|
| `defaultProvider` / `defaultModel` | `model-selection` | 明示的な `provider/model` がない場合のモデル選択。`model` / `modelId` は conductor の互換 alias として同じ選択に使います。 |
| `apiKey` | `auth-fallback` | 通常の scalar 値は Pi `ModelRuntime` が key を返さなかった場合の最終 fallback です。`!command` は settings 候補として `apiKeys[provider]` より先に選ばれ、request 用の provider 設定として Pi runtime に登録されます。ただし、非 command の `apiKeys[provider]` がある場合は、その runtime override が先に解決されます。 |
| `apiKeys` | `auth-fallback` | `apiKeys[provider]` の非 command 値は `ModelRuntime.setRuntimeApiKey` で runtime override として登録し、user `auth.json` より先に使います。`!command` は runtime override ではなく、scalar `apiKey` がない場合に settings 候補として選ばれ、request 用の provider 設定として登録されます。 |
| `extensions` / `skills` / `prompts` / `themes` | `resource-path` | 各 resource root を基準に追加で読む path。通常の `extensions/` 等の discovery と併用します。 |
| `compaction.*` | `settings-manager-override` | Pi の `AgentSession` が行う manual / automatic compaction。`enabled`、`reserveTokens`、`keepRecentTokens`、`modelOverrides` だけを user → project の deep merge 結果から `SettingsManager` へ渡します。config の `lowMark` は通常値と model override の `keepRecentTokens` に優先します。 |
| `branchSummary.*` | `settings-manager-override` | Pi の branch summary。`reserveTokens` / `skipPrompt` だけを `compaction.*` と同じ merge 結果から `SettingsManager` へ渡します。 |

`settings.json` の `compaction.modelOverrides` は、Pi の `SettingsManager` が参照するモデル別の token 設定です。キーは `provider/id` 形式で、たとえば `"myprovider/my-model"` のように指定します。`"my-model"` のように provider を省いたキーは一致せず、設定は適用されません。既知の Pi model に一致しないキーがあると、conductor 起動時に警告します。

これは `models.json` の `providers.<provider>.modelOverrides` とは別の設定です。前者は全 provider 共通の `compaction` 設定で、キーに `provider/id` を使い、`reserveTokens` / `keepRecentTokens` を調整します。後者は特定 provider の model 定義を補正するもので、provider の内側では model ID だけをキーにします。たとえば `models.json` では `"my-model"` のように記述し、`contextWindow` や `maxTokens` などの model metadata を設定します。

#### Pi 標準の `<cwd>/.pi/settings.json` との関係

Pi SDK の file-backed `SettingsManager` は通常、`agentDir/settings.json` と `<cwd>/.pi/settings.json` を自動的に読み込みます。しかし headless conductor はこの経路を使わず、**`SettingsManager.inMemory()` にコード正本で allowlist した settings-manager チャネルだけを渡します**。したがって、`<cwd>/.pi/settings.json`（および Pi 標準の `agentDir/settings.json`）に書いた値が headless conductor へ漏れることはありません。

headless conductor の設定正本は常に `~/.ensemble/pi/settings.json` と `<repoRoot>/.ensemble/pi/settings.json` です。Pi CLI 用の `<cwd>/.pi/settings.json` とのコピー・symlink・自動マイグレーション・書き換えは行いません。`.pi` の設定を使う別の Pi CLI と、`ensemble issue` の Pi backend は独立しています。

#### create / reload / resume の適用ポリシー

- **create**: `loadPiResources` が `.ensemble/pi` の user → project を deep merge し、モデル選択・認証・resource path は各チャネルで使い、`compaction.*` / `branchSummary.*` は allowlist 後に in-memory `SettingsManager` へ適用します。
- **reload**: Pi `AgentSession.reload()` の後に、create 時に解決した同じ settings-manager スナップショットを再適用します。実行中の `.ensemble/pi/settings.json` の変更を hot reload する契約ではないため、設定変更を反映するには `resume` または新しい create が必要です。`AgentSession.reload()` または snapshot の再適用が失敗した場合は、snapshot の復元を試みた後、session を close / dispose して unusable とします。失敗が 1 つだけで close / dispose が成功した場合はその元のエラーを reject し、reload と snapshot 復元の両方、または close / dispose の cleanup error も発生した場合は `AggregateError` を reject します。`AggregateError.errors` には発生した元の reload / snapshot エラーと cleanup error が含まれます。失敗した session は send で再利用せず、同じ transcript を続ける場合も `resume`、新しい作業なら create で再作成してください。
- **resume**: 新しい Pi session を作るため `.ensemble/pi` を再読込し、create と同じチャネル適用を行ってから既存 transcript を開きます。resume でも `<cwd>/.pi/settings.json` は読みません。

Pi の `settings.md` にあるが headless conductor / operator-agent が適用しないキーは、Pi SDK の SettingsManager へ渡さず、拒否せず警告なしで無視します。`defaultThinkingLevel` を無視する契約は Pi settings に対するものです。Issue conductor の reasoning は ensemble config の `conductor.reasoning`、operator-agent の reasoning は専用 config の profile / `common.conductor.reasoning` から指定します。

| 無視するキー（または prefix） | 適用されない挙動 |
|------------------------------|------------------|
| `defaultThinkingLevel` / `modelThinkingLevels` / `thinkingBudgets` / `enabledModels` | thinking level、budget、model cycling の設定 |
| `hideThinkingBlock` / `showCacheMissNotices` / `notices.*` / `cacheWarming` / `steeringMode` / `followUpMode` | transcript 表示、cache、対話キューの設定 |
| `defaultTools` / `codemode.*` | `defaultTools` は headless conductor では無視します。built-in coding tools は profile の `conductor.builtinTools`（省略・未指定は有効、`false` のみ無効）で制御し、`config.yaml` には同キーを設けません。 |
| `packages` | Pi package の install・解決。package が提供する resource は自動導入しません。 |
| `enableSkillCommands` | skill command の登録 toggle。読み込んだ skill の `/skill:<name>` 展開可否はこのキーで変更できません。 |
| `sessionDir` | Pi の settings にある session 保存先は conductor では変更できません。Issue transcript は `~/.ensemble/sessions/github.com/<owner>/<repo>/pi/`、workspace transcript は `~/.ensemble/workspaces/<slug>/pi/` に保存し、再開・履歴・export はそれぞれの保存先を参照します。未移行の path-hash / project-local transcript は [一括 inventory / copy tool](session-logging.md#legacy-data-の一括-inventory-copy) で明示的に移行します。 |
| `theme` / `quietStartup` / `tuiMode` / `fullscreen*` / `terminal.*` / `images.*` / `markdown.*` | headless conductor の TUI・terminal 表示 |
| `transport` / `httpProxy` / `httpIdleTimeoutMs` / `websocketConnectTimeoutMs` / `retry.*` / `shellPath` / `shellCommandPrefix` / `npmCommand` | Pi coding-agent の network、shell、package runtime |
| `collapseChangelog` / `enableAnalytics` / `warnings.*` | coding-agent の update、UI warning |

表にない未対応キーも同じく無視します。`models.json`、`auth.json`、`extensions/`、`skills/`、`prompts/`、`themes/` の対応範囲は上記 resource の説明どおりです。

conductor の system prompt の基底は modular-prompt のコンパイル結果です。`.ensemble/pi/SYSTEM.md` / `APPEND_SYSTEM.md`（または resource root の同名ファイル）は conductor には読み込みません。

`.ensemble/` は既存のリポジトリ共通 gitignore 方針で無視されるため、Pi のローカル設定・認証・extension はコミットしません。

### GitHub 認証トークンの解決順

`resolveGitHubAuthToken({ config })`（`@agents-ensemble/core`）:

1. 環境変数 `GITHUB_TOKEN`
2. 環境変数 `GH_TOKEN`
3. `config.github.auth.allowGhAuthTokenFallback: true` のときのみ `gh auth token`

`allowGhAuthTokenFallback: false` のときは **`gh auth token` を呼ばない**。CI 等では `GH_TOKEN` / `GITHUB_TOKEN` を明示設定すること。

## 移行

### env / コード default → config

| 従来（env / コード default） | config キー | 備考 |
|------------------------------|-------------|------|
| `ENSEMBLE_DEFAULT_PROFILE` | `profile.default` | env は CI 上書き用として維持 |
| `CONDUCTOR_MODEL_ID` | `conductor.model` | 同上 |
| `ENSEMBLE_DEFAULT_ACP_CLI` | `acp.defaultPreset` | 同上 |
| CLI `--worktree` 既定 `isolated` | `session.worktree` | |
| eager worker attach | `session.lazyWorkers: false` | 未指定も eager（後方互換） |
| TTY 無制限 / 非 TTY 5 | `session.maxTurns.tty` / `nonTty` | |
| TTY post-loop 待機 ON | `session.postLoop.wait` | |
| monitor 各種定数 | `github.monitor.*` | |
| `ENSEMBLE_TUI_LAYOUT` | `tui.layout` | env は invocation 上書き用として維持 |
| `FORCE_HYPERLINK` | `tui.forceHyperlink` | `1`/`0` ↔ `on`/`off`。未設定 ↔ `auto` |

**config 未作成時**は従来どおり env とコード default のみが効く（後方互換）。

`session.lazyWorkers` は既定 `false` です。`true` にすると profile の全 worker を session に登録して TUI / `list_workers` に `sleeping` と表示し、初回の通常 `prompt_worker` で対象 worker だけを attach / init します。init prompt 完了後に最初の instruction を別ラウンドで送り、その後はセッション終了まで常駐します。resume は SessionResumeStore に保存した設定を使い、ACP session のある worker は再 attach、まだ使っていない worker は sleeping のままにします。lazy 設定のない旧 SessionResumeStore は eager として扱います。

### team profile `acp` の削除

team profile の `acp` / `workers[].acp` は **削除済み**。YAML に残すと profile load 時にエラーになる。

1. `acp.defaultPreset` → `.ensemble/config.yaml` の `acp.defaultPreset`
2. `acp.env` / `workers[].acp.env` → `acp.env`（user / project の適切な層へ）
3. profile 側の `acp` ブロックを削除

worker 単位の ACP preset 切り替えは対象外です。tier 配分は profile の `workers[].modelTag`、環境固有の model ID は config の `acp.models` / `acp.tags` で設定します。

## Conductor MCP 設定（mcp.json）

conductor が使う server を ensemble config の `conductor.mcp.servers` に名前で指定する。標準 user config またはその代替の `--config` を読み、project config が有効ならその設定を後から適用する。project の配列は user の配列を追加せず置き換える。`servers: []` または両層で未指定なら MCP なしで起動する。team profile は選択に関与しない。

```yaml
conductor:
  mcp:
    servers: [example]
```

選択した名前の定義を次の 2 層から読み込み、`mcpServers` のサーバー名単位でマージする。

| 層 | パス | 優先度 |
|----|------|--------|
| プロジェクト | `<repoRoot>/.agents/mcp.json` | 高（同名を上書き） |
| ユーザ | `~/.ensemble/mcp.json` | 低（既定） |

プロジェクト設定が同名サーバーを定義した場合は、ユーザ設定の定義全体を置き換える。選択名が定義されていない場合は server 名と両方の定義ファイルの場所を示して起動を止める。定義を書くだけでは server は起動しない。従来の全 server 自動選択は廃止されたため、使い続ける server は明示的に選択する。

ファイル形式は Cursor SDK の `mcp.json` 形式（`mcpServers` オブジェクト）を使う。

```json
{
  "mcpServers": {
    "example": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "some-mcp-server"],
      "env": {
        "API_KEY": "${env:API_KEY}"
      }
    }
  }
}
```

選択後の設定だけを conductor の両 backend に同じ map として渡す。Cursor SDK では `Agent.create` / `Agent.resume` の inline MCP として、Pi では Pi 1.x の `DefaultResourceLoader` に `createMcpExtension({ loadConfig })` を extension factory として登録し、`createAgentSession` の起動時に注入する。Pi 側で `.pi/mcp.json` へ同期・コピー・symlink は行わず、resume 時は現在 clone で解決した map を使う。SessionResumeStore にはこの map の canonical SHA-256 digest を診断情報として保存するが、digest の差だけで resume を拒否しない。digest に秘密値そのものは保存しない。MCP 接続の管理、tool discovery、OAuth、resource tools は Pi 公式 extension に委ね、core は MCP client/transport を実装しない。

`command` / `args` / `env` / `cwd` / `url` / `headers` / `auth` は harness 境界で Cursor 形式の placeholder を解決してから Pi 公式 extension に渡す。`${env:VAR}` は現在の process environment の値、`${workspaceFolder}` / `${workspaceFolderBasename}` は conductor の cwd へ変換し、値が見つからない placeholder は literal のまま渡さず明確なエラーにする。Pi 標準の `$VAR` / `${VAR}` は公式 resolver に委ねる。Pi は `stdio` と Streamable HTTP (`http`) をサポートするが、shared `mcp.json` の `sse` 定義は Pi 1.x ではサポートしないため、Pi conductor の起動時に明確なエラーにする。HTTP の `auth` (`CLIENT_ID` / `CLIENT_SECRET` / `scopes`) は Pi の MCP OAuth 設定へ渡され、認可フローと credential 保存は公式 extension が管理する。`.cursor/mcp.json` や `.pi/mcp.json` へのコピー・symlink、`settings.json` の書き換えは行わず、ACP worker にはこの設定を渡さない。MCP server tool は公式名 `mcp__<server>__<tool>`（長すぎる・衝突する場合は Pi の hash suffix）で公開される。resources がある場合は公式の `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource` が提供される。`codemode` / `tool_search` の exposure は公式 extension の設定に従う。

Pi backend は `@earendil-works/pi-coding-agent@1.11.0` の公式 MCP extension を使う。接続できない server があっても、server 名と理由を含む warning を出して起動・send を続ける。接続できない server の tool は利用できない。warning は Pi が接続試行の結果を通知した時点で記録される。一方、未定義の選択名、未定義の環境変数、未対応の SSE など、Pi に渡す前の設定エラーは起動を止める。セッション生成時には、初回 prompt に tool を揃えるため最大2秒登録を観測する。MCP 未設定時は extension に空の解決結果を渡し、conductor は harness tools と local extension tools だけで起動する。

JSON が不正、または `mcpServers` / サーバー定義の形式が不正な場合は、そのファイルを `[mcp]` 警告とともにスキップする。もう一方の層が有効ならそちらは引き続き読み込み、両方をスキップした場合は MCP なしで起動する。MCP のホットリロードは行いません。実行中の session の設定を変更した場合、再開時は現在 clone の MCP config で復元を試み、backend が復元できない場合はその失敗を通知します。

## 秘密情報を config に書かない

**token 本体を config に平文で保存しない。** 認証は環境変数、`gh auth login`、Cursor の `ensemble auth login`、または Pi の provider 単位 `ensemble auth login` / `ModelRuntime` を使う。MCP HTTP OAuth の credential は Pi 公式 extension の管理領域に保存する。

## スキーマ外キー

YAML に未知のキーがあっても **無視する**（警告なし）。将来のスキーマ拡張用に残してよい。既知キーで型が合わない値も原則 **該当キーのみ**無視し、下位層またはデフォルトにフォールバックする。ただし `conductor.reasoning` は空文字・空白のみ・非文字列をエラーにし、構造化した `acp.models` エントリの `model` / `reasoning` も、明示された値が無効ならエラーにする。

## 関連

- [pi-conductor-setup.md](pi-conductor-setup.md) — Pi conductor の初回セットアップ・認証・復旧（利用者向け正本）
- [settings.md](settings.md) — 全設定層の一覧・解決パターン（本書は config.yaml 詳細）
- [ADR 0028](adr/0028-authentication-delegation-and-ensemble-auth.md) — worker の認証移譲とCodex runtime設定
- [Codex profiles / custom model providers](https://developers.openai.com/codex/config-advanced#profiles) — Codex CLI profile overlay、`model`、`model_provider` の現行仕様
- [codex-acp 2.12.0 runtime options](https://github.com/agentclientprotocol/codex-acp/blob/v2.12.0/README.md#runtime-options) — `INITIAL_AGENT_MODE` / `CODEX_CONFIG` / `MODEL_PROVIDER` などの説明
- [codex-acp 2.12.0 起動処理](https://github.com/agentclientprotocol/codex-acp/blob/v2.12.0/src/index.ts) — 環境変数の parse と Codex app-server 設定への受け渡し
- [codex-acp 2.12.0 mode 定義](https://github.com/agentclientprotocol/codex-acp/blob/v2.12.0/src/AgentMode.ts) — permission profile を含む mode と reviewer の定義
- [codex-acp 2.12.0 MCP config 解決](https://github.com/agentclientprotocol/codex-acp/blob/v2.12.0/src/CodexAcpClient.ts) — Codex config と ACP session の MCP server 定義の扱い
- [ADR 0020](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0020-ensemble-config-setting-resolution.md) — 解決順の設計判断
- [ADR 0018](https://github.com/otolab/agents-ensemble/blob/main/docs/adr/0018-team-profile-four-layer-resolution.md) — `.ensemble/` 配下の規約（team-profile）
- [#223](https://github.com/otolab/agents-ensemble/issues/223) — config 基盤
- [#228](https://github.com/otolab/agents-ensemble/issues/228) — Phase 1 拡張
