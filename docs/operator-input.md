# オペレータ入力（SessionView）

> **正本:** TUI とオペレータ入力の利用者向け挙動および SessionView 契約。conductor dispatch 側の状態・選択・send 境界は [conductor-dispatch-lifecycle.md](conductor-dispatch-lifecycle.md) を参照します。入力ショートカットの実装詳細は [cli-text-input-keybindings.md](cli-text-input-keybindings.md)、設定の正本は [settings.md](settings.md) です。

ConductorSession の **View 層**契約。入力・表示はここに閉じ、オーケストレーション（Driver）とは `bindOperatorInput` で接続する。

関連: [architecture.md](architecture.md) §5、[ADR 0009](adr/0009-conductor-session-event-queue.md)、[ADR 0014](adr/0014-conductor-dispatch-batch-coalescing.md)、[cli-text-input-keybindings.md](cli-text-input-keybindings.md)（Emacs 風ショートカットの実装階層）、[tui-scrollback-detection.md](tui-scrollback-detection.md)（native scrollback 検出の設計）、Issue #54（TUI）

## 3 層の分担

| 層 | 責務 | 主なモジュール |
|----|------|----------------|
| **SessionPolicy** | dispatch 可否・ループ終了・自律ターン数 | `session-policy.ts` |
| **SessionDriver** | イベントキュー消費・max-turns 登録・`agent.send` | `conductor-session-driver.ts` |
| **SessionView** | TTY Ink TUI / CLI 引数 / env からのオペレータ入力 | CLI `createIssueSessionTuiHost` / `bindAsyncOperatorInput` |

データの正本: **イベントキュー**（`SessionEventQueue`）と **OpenQuestionRegistry**。質問を選択して送信した入力はコマンドや配信 prefix より優先して回答として扱う。slash なしの `close` / `exit` / `reconnect` は通常メッセージとして扱う。通常の View 入力は `submit` で `operator.message` をキューへ積む。`/reconnect`、`/recovery`、`/close`、`/exit` は conductor へ送らない専用コマンドとして SessionView の binding で intercept する。TTY の pane / stream は、未回答 open question について `OperatorInputBindingApi.getContext().openQuestions`（Registry の `listOpen()` スナップショット）を表示状態の正本として使う。binding 前の初回描画だけは、イベント reducer の表示 state をフォールバックにする。

## View 契約: `OperatorInputBinding`

`@agents-ensemble/core` が export する型（`operator-input-binding.ts`）。

```typescript
interface OperatorInputContext {
  conductorTurn: number;      // 次の send 番号（1 始まり）
  autonomousTurns: number;
  maxTurns: number | null;    // 無制限時は null
  openQuestions: OpenQuestion[];
  queuedMessages?: Array<{ text: string; delivery: 'idle' | 'next' | 'interrupt'; openQuestionAnswer: boolean; answerPreview?: string }>;
}

interface OperatorInputBindingApi {
  submit: (
    message: string,
    options?: { targetOpenQuestionId?: string; delivery?: 'idle' | 'next' | 'interrupt' },
  ) => boolean;
  getContext: () => OperatorInputContext;
  listRecoverySnapshots?: () => ConductorRecoverySnapshotSummary[];
  // TTY binding のみ。非 TTY では本文を取得できない
  getRecoverySnapshot?: (recoveryId: string) => ConductorRecoverySnapshot | undefined;
  clearRecoverySnapshot?: (recoveryId: string) => boolean;
  getCursorBootstrapStatus?: () => 'unknown' | 'saving' | 'complete' | 'incomplete';
  resolveCursorBootstrapUnknown?: (
    assumption: 'assume-complete' | 'assume-incomplete',
  ) => boolean;
}

type OperatorInputBinding = (
  api: OperatorInputBindingApi,
) => void | (() => void);
```

`listRecoverySnapshots` は本文を含まない metadata を返します。組み込み binding は `/recovery show` で本文を明示表示できる対話 TTY に限り `getRecoverySnapshot` を渡します。旧 Pi-specific accessor は型上 deprecated として残りますが、組み込み workflow では recovery 本文の形式が変わったため設定しません。外部 binding は generic accessor へ移行してください。

### `submit(message)`

- 空文字は無視（`false` を返す）
- 受け付けたら `operator.message` をイベントキューへ enqueue（`true`）
- `/reconnect` は `operator.reconnect` をイベントキューへ enqueue し、conductor へは送らない（`true`）
- `/recovery ...` は binding 内で一覧・表示・削除を行い、`submit` や conductor dispatch には渡さない
- `/recovery bootstrap` は旧 Cursor session の bootstrap 状態を表示し、`assume-complete` / `assume-incomplete` の判断を記録する。対話 TTY でのみ選択できる
- `/close` は専用の終了 signal として扱い、イベントキューへは enqueue しない（`false`）。SessionResumeStore を flush して worker / conductor / GitHub monitor を停止し、worktree を残してプロセスを終了する
- `/exit` は専用の終了 signal として扱い、イベントキューへは enqueue しない（`false`）
- TTY の通常入力は配信モード prefix を付けられる。`/idle ...`、`/next ...`、`/interrupt ...` を本文先頭に置き、prefix 自体は conductor へ送らない。prefix なしは `next`
- TTY（Ink TUI）では選択中の open question への回答として `submit` する（`targetOpenQuestionId` オプション）
- TTY（Ink TUI）では未回答 question があっても、一覧末尾の「自由入力（回答しない）」を選んで送るときは、回答先を指定せず通常の `operator.message` として `submit` する（`general: true` オプション）。`general` は `targetOpenQuestionId` と排他的で、型で相手属性を禁止し、binding の入口でも runtime 拒否する（`targetOpenQuestionId: undefined` 属性を含む併記も拒否し、質問もキューも変更しない）。未回答が 1 件でも回答として自動適用せず、質問は未回答のまま残る
- 非 TTY では未回答 1 件のときはプレーンテキストをその open question への回答として解釈する（この挙動は維持し、`general` は TTY の明示操作からのみ指定する）
- `choice` の選択肢は回答を簡潔にするための候補で、オペレータは自由記述でも回答できる。選択肢 ID / 一意な label / 候補順の 1 始まり番号に一意に解決できる入力には `selectedChoice` を記録し、それ以外は回答全文を保存して `selectedChoice` を付けない。重複する label は自由記述として記録し、候補を推測しない。TTY では選択肢を Operator input の候補として表示し、Open questions ペインには表示しない
- `yes_no` の回答は原文と `assent: yes | no | unclear` を記録する。判定できない回答は否定にせず `unclear` とし、`approved` は permission に関連付けた質問に限って明確な assent から導出する

### 旧 Cursor session の bootstrap 判断

`--continue` した SessionResumeStore に `cursorBootstrapComplete` がなければ、状態は `unknown` です。旧版は bootstrap の成否にかかわらず `cursorBootstrapRunId` を記録し得たため、run ID から完了を推定しません。対話 TTY では `/recovery bootstrap` で状況を確認し、`/recovery bootstrap assume-complete` または `/recovery bootstrap assume-incomplete` を選びます。判断が保存されるまでは queue の dispatch を止めます。

`assume-complete` は initialPrompt を追加送信しない選択です。provider session に必要な文脈がない可能性は残ります。`assume-incomplete` は次に選ばれた新しい event に initialPrompt 全体（役割 prompt と Issue 資料）を添える選択です。どちらも失敗した operator input を再送しません。非 TTY では判断できないため、backend resume 前に案内付きで停止します。保存済みの選択と再開時の prompt 挙動は [conductor send の recovery 契約](conductor-auth-reconnect.md#初回-prompt-と-operator-input-の分離) を参照してください。

### オペレータメッセージの配信モード

`operator.message` は `delivery?: 'idle' | 'next' | 'interrupt'` を持ち、省略時は `next` として扱います。SessionLogEvent の `operator.input` は enqueue 時に解決後のモードを記録します。TTY の活動ログは conductor への dispatch 時に本文を表示し、delivery は付けません。

| モード | 動作 |
|--------|------|
| `next`（既定） | 現行どおり、次に選ばれる dispatch で最優先に送る。進行中の `agent.send` は完了を待つ |
| `idle` | キューには積むが、conductor の send 中、worker が動作中、または送信可能な自律イベントが残っている間は選ばない。dispatch hold 自体は待機理由にならず、hold 中は held buffer のイベントがあっても送信できる。hold 解放後に送信可能な held event が残っている場合は、その flush / dispatch を先に行う |
| `interrupt` | 進行中の conductor run の cancel を試してから送る。cancel が使えない・失敗した場合は警告を記録し、`next` と同じ次回 dispatch にフォールバックする（[#86](https://github.com/otolab/agents-ensemble/issues/86) の最小経路） |

`idle` はセッション終了まで保留する指定ではありません。TTY の post-loop 待機中は Driver が動作を続けており、worker や送信可能なイベントがなければ dispatch されます。max-turns 到達後も operator 入力は dispatch 可能です。実行中 worker があればその終了を待ち、worker event が max-turns で送れない状態まで来たら operator message を先に届けて上限をリセットします。dispatch hold 中も operator message は held buffer に入らず、hold の有効中であること自体は `idle` を止めません。そのため、worker と通常 queue の送信可能イベントがなければ、held buffer に自律イベントが残っていても `idle` message は hold を貫通して送られます。hold 解放後は送信可能な held event を先に flush / dispatch し、残った `idle` message はその処理後に送ります。UDS の Open Question 回答と、binding の `targetOpenQuestionId` を指定した回答は `next` 固定です。binding では、対象 ID と併記された `delivery` の値も無視します。一方、対象 ID のない通常入力が単独の未回答質問に自動適用された場合は、通常入力で解決された delivery を使います。明示的な通常メッセージ（binding の `general: true`）は単独質問に自動適用されず、指定した `delivery`（本文先頭の mode prefix を含む。省略時は `next`）をそのまま使います。

operator-agent は `send_operator_message` tool から稼働中 session の UDS control API へ `text` と任意の `delivery` を渡せます。省略時は `next` です。wire schema とエラー応答は [稼働中 harness control API reference](live-open-question-control-api.md) を参照してください。

返答を求め、今後の conductor 発言を監視する送信では `listen: true` を指定できます。対象 session の persistent message listen があれば設定と cursor を保って再利用し、なければ live baseline を確立して保存してから送信します。準備に失敗した場合は送信しません。準備後に送信結果が不明になった場合は自動再送せず、履歴を確認してください。通知は通常の listen report と同じ hold・debounce・再起動時の扱いに従い、focus は変えません。特定の送信と発言を対応付けたり、返答の到着や不在を判定したりはしません。UDS 切断中の offline replay も保証されません。

### 稼働中 harness の UDS control

稼働中 harness の UDS interface は、Open Question の一覧・回答、watch 用 `session.observe` snapshot、conductor 宛て `operator.message.send`、最後の conductor 成功応答の取得、稼働中 process 内の bounded message list を提供します。`get_last_conductor_message` は inbound を含まない最後の1件を返します。operator-agent の `list_conductor_messages` は別経路で provider session history を読み、稼働中も停止後も直近100件の user inbound / final response を返します。取得不能は空一覧にせず error です。Pi は active branch の順序と harness 完了時刻、Cursor は SDK run order と作成時刻を使い、Cursor の `providerId` は run ID、Pi は assistant entry ID です。`sendCount` / `dispatchSource` は Pi でのみ利用できます。listen は引き続き稼働中 UDS による新着通知で、停止後 replay はしません。watch pool は `session.observe` が到達不能または旧 harness で未対応なら、Open Questions YAML / session-state YAML / SessionResumeStore に保存された情報を読みます。一方、Open Question の個別操作、message 送信、`get_last_conductor_message`、発言 listen は SessionResumeStore に記録された `harnessSocketPath` へ直接接続し、停止・接続不能時はエラーで、保存済み情報へ fallback しません。最後の成功応答がまだなければ `message: null` です。通常 message は Open Question の回答から独立し、queue acknowledgment は処理完了を意味しません。wire schema、answer semantics、response、error / unknown outcome、security と運用時の対処は [稼働中 harness control API reference](live-open-question-control-api.md) を参照してください。

View は **ブロックしない**。ループの待機は Driver が `waitForDispatchBatch`（内部で `selectDispatchBatch` + `SessionEventQueue.waitForEvent`）で行う。到着済みの同一メンバーイベントは [ADR 0014](adr/0014-conductor-dispatch-batch-coalescing.md) に従い 1 束にまとめてから `agent.send` する。

### `getContext()`

未回答 Open Question と、harness の event queue に残る未 dispatch の operator message を返す。TTY の pane / stream では入力欄の直上に読み取り専用の Message queue を表示し、空なら隠す。各行は `message` または Open Question の `answer` と delivery を示す。本文は改行を畳み、幅を超えた部分は省略する。回答は質問 ID と回答本文を優先して表示する。行数が多いときは表示範囲と件数を示し、Ctrl+T（前）/ Ctrl+G（次）で一覧を移動する。Ctrl+O でも次へ進み、末尾から先頭へ戻れる。入力枠の `Q:^T< ^O>` は Ctrl+T と Ctrl+O を表す。操作中も下書きと候補は保持する。`/q-` / `/q+` はキュー操作として予約せず、通常の本文や自由回答として送信できる。VS Code の Windows / Linux では Ctrl+G が端末側に使われることがあり、Ctrl+O または VS Code の Ctrl+Alt+G を使える。Windows の Ctrl+End も端末側に使われるため、stream の復帰には Ctrl+L を使える。これらの代替キーも端末や拡張機能の設定によって横取りされる場合がある。TTY と UDS / operator-agent からの enqueue、dispatch に合わせて更新する。

画面が短いときは入力行とキューを優先し、案内や候補の表示行を減らす。候補を表示できない場合、候補の選択操作は無効になり、入力した内容をそのまま送信する。

### 戻り値

購読解除関数を返せる（readline close 等）。省略可。

## CLI からの初回オペレータメッセージ

`ensemble issue <ref> [message...]` の残り引数をスペース 1 つで結合し、前後を trim した値を初回メッセージとして扱います。値が空文字または空白だけの場合は、メッセージ未指定として扱います。

```bash
ensemble issue 42 受け入れ条件を確認して実装してください
ensemble issue https://github.com/org/repo/issues/42 "まずテストから始めてください"
```

セッションの operator input binding 直後に `api.submit(message)` を 1 回だけ呼ぶため、TTY（Ink TUI）と非 TTY のどちらでも、手入力を待たずに `operator.message` として queue に受理されます。受付は配送確認ではなく、有限上限に達した非 TUI では初回 bootstrap と別 queue に残る場合があります。TTY では初回メッセージの有無に関わらず通常の binding として扱い、`session.post_loop_wait` から `/close` または `/exit` まで待機します（`--no-wait` または `session.postLoop.wait: false` を除く）。メッセージ未指定時の TTY 入力の挙動も変わりません。

非 TTY の単発注入は追加入力を提供しないため、終了契約も通常の TTY 入力と異なります。初回メッセージを処理した conductor の `error` は再入力を待たずにエラー終了し、SDK の `cancelled` も terminal status（`stopReason: cancelled`）として終了します。`ask_human` による未回答 open question、または未解決の permission が残った場合も、回答を待つ post-loop へは移らず、その時点でセッションを終了します。dispatch hold 中にこれらの停止条件へ到達した場合も release を待ちません。未回答 question は終了結果と canonical slug 配下の Open Question YAML / SessionResumeStore に保存します。未解決 permission は終了処理で拒否されます。TTY の初回メッセージはこの単発終了契約を使わず、post-loop 待機中に追加入力で処理できます。

`ensemble run` では `ensemble run brief.md 指示` のほか、brief を省略して `ensemble run --message "指示"` と指定できます。`--message` は brief と併用できますが、非空の位置 message と同時には指定できません。brief を省略した新規 run は `(empty)` を placeholder とし、作業を推測せずオペレータの指示を待ちます。通常の TTY は入力を待ちますが、非 TTY や `--no-wait` の終了条件は変わりません。

CLI メッセージと `ENSEMBLE_OPERATOR_MESSAGE` は同時に指定できません。両方が trim 後に空でない場合は、セッション開始前にエラーになります。これは優先順位ではなく併用禁止です。`--continue` または `--resume` で CLI メッセージを指定した場合は注入せず、stderr に 1 行の警告を出します。`ENSEMBLE_OPERATOR_MESSAGE` は従来どおりそのセッションの binding で解決されます。

`--continue` / `--resume` では、Issue URL と canonical GitHub slug を使って SessionResumeStore を選び、保存時の `repoRoot` と現在 clone が違っても現在 clone の backend・config・workspace で復元を試みます。root / config digest の差だけでは拒否せず、保存時の cwd や状態を現在の環境で再現できない場合は具体的な警告を出します。Store に commit SHA は記録されないため、保存時 clone / worktree にだけある commit や未コミット変更は照合・復元できません。現在 clone に Issue worktree がなければ警告して安全な branch/base から再生成を試みます。既存 directory・worktree・branch は変更せず、安全な復旧先がなければ理由を示して失敗します。conductor backend の resume が失敗した場合は session 起動も失敗します。worker の ACP restore failure も通知し、古い prompt や tool call を自動再送しません。

保存済み conductor agent は `Agent.resume` で復元するため、新規セッション用の initial conductor send（system prompt + Issue ブリーフィング）は行いません。復元中の worker から届く `permission.pending` などのイベントはキューに保持され、復元済み conductor への最初の入力として通常どおり dispatch されます。これにより、再開直後に worker が許可待ちになっても、initial send の完了を待たずに `resolve_permission` の判断へ進めます。

## operator-agent の会話中の監視 hold

operator-agent は Issue TUI と別の会話 runtime です。既定では `~/.ensemble/operator-agents.config.yaml` を使い、`--config <path>` で別 config を選べます。workspace / watch state は config namespace と profile に属し、会話は global `operatorAgentId` を選択して再開します。CLI option、profile、会話の選び方は [CLI README の operator-agent 節](cli/README.md#operator-agent)を参照してください。

TTY では各 `agent.send` の開始時に `[harness] operator: 処理中` を表示し、backend から tool 開始 callback が届いた場合は `[harness] operator: calling <tool>` を追加します。thinking / reasoning 本文や tool 引数は表示しません。`NO_COLOR` が有効な場合も活動表示は残し、色だけを抑制します。operator-agent は stdin と stdout の TTY を必要とするため、非 TTY では起動せず、活動表示も行いません。

入力欄の直上には operator-agent 自身の状態と、その状態に入ってからの経過秒数を表示します。状態行はその場で更新され、活動ログには追加されません。端末幅が足りない場合は状態名を省略し、経過秒数を優先して表示します。send 中はまず「処理中」、Pi の thinking / 本文出力の開始・出力通知で `thinking` / `writing`、tool 開始通知で `calling <tool>`、Pi の compaction 中は `compacting`、再試行中は `retrying`（通知に試行回数と上限があれば併記）、再接続中は `reconnecting`、処理終了後は「待機中」と表示します。tool が並行している場合は最後に開始した未完了の tool を表示し、終了すると残る tool のうち最後に開始したものに戻ります。最後の tool が終了すると「処理中」に戻り、次の出力通知を待ちます。同名の tool も呼び出しごとに経過時間を数えます。Cursor は thinking と本文出力の開始を観測できないため、tool 実行中以外は「処理中」と表示します。状態が重なる場合は再接続、再試行、compaction の順で表示します。終了後は観測済みの状態を表示し、通知のない期間を推測しません。既存の send 開始・tool 開始の活動ログは履歴として残します。`NO_COLOR` でも文字で状態を確認できます。

Pi backend では operator-agent 自身の compaction の開始理由と、成功・失敗・中断を活動ログに表示します。要約の準備段階では理由・対象メッセージ数・`estimateTokens` による入力 token 数の推定合計・`tokensBefore`・`isSplitTurn` を表示します。成功時はこのプロセスでの成功回数と圧縮前 token 数に加え、Pi が公開する usage（input / output / total、および取得できる reasoning / cache 項目）と `estimatedTokensAfter`（圧縮後の推定 token 数）を表示します。resume 時も成功回数は 0 から数えます。

失敗時は、先行する入力診断に加えて compaction の理由と既存の `errorMessage` を確認できます。ただし Pi 1.11.0 の共通 API は失敗した要約の usage と `stopReason` を公開しないため、これらは記録・表示されません。provider 固有の応答解析も行いません。ログは観測専用で、compaction の判断や処理は変えません。表示は入力や report の保留・配送を止めません。

Cursor backend は compaction を観測できないため表示しません。表示がないことは compaction が起きていないことを意味しません。watch 対象の Issue session の compaction は表示対象外です。

会話画面は Ink のシンプルな TUI です。会話と活動ログは上側に順に追記され、端末のスクロールバックからも確認できます。入力欄は画面下端に固定されます。入力中や operator-agent の応答中にログが増えても、下書きとカーソル位置は保たれます。端末サイズを変えると画面と端末のスクロールバックを消去し、この会話の活動ログを順に再描画して入力欄を下端に戻します。operator-agent 起動前の端末履歴は復元されません。終了時には raw mode とカーソル表示を復元します。終了時にサイズ変更が続く場合は最大1秒待ち、収束しなければ最後に取得したサイズで画面とスクロールバックを消去し、保持した会話・活動ログを順に再描画して端末を復元します。その後もサイズが変わると最終画面が折り返されることがあります。

Pi backend では provider 内部の再試行を `[pi retry]` として活動ログに表示します。開始時は試行回数・上限、待ち時間、エラー、終了時は成否と失敗時の最終エラーを示します。compaction などの要約生成の再試行は `[pi summarization retry]` で表示します。この終了通知には成否が含まれません。これらは harness が行う `[auth]` / `[transport]` の再接続とは別です。再試行が尽きて send が失敗した場合は、後続の再接続・recovery の案内も確認してください。Cursor backend では同等の通知を取得できず、表示されないことは再試行が起きていないことを意味しません。

入力欄では `ensemble issue` と同じ textarea のキー操作を使います。`Enter` で送信し、`Shift+Enter` で改行を挿入します。複数行を貼り付けた場合は一つの下書きとして挿入され、貼り付けだけでは送信されません。送信本文の途中にある改行はそのまま agent に渡します。共通の編集キーは [TTY 入力ショートカット](cli-text-input-keybindings.md)を参照してください。

`ensemble operator-agent` では、空でない通常の TTY 入力を受け取った時点で会話 hold を有効にし、登録済み session の自動 watch report が operator-agent の LLM に割り込まないようにします。watch pool の登録や polling は止めず、会話中に得た report は queue に保留します。user 入力は通常どおり最優先で dispatch され、明示的な `send_operator_message` もこの hold の対象外です。既に開始した `agent.send` は取り消しません。

operator-agent の応答が `finished` / `completed` で返り、次の user 入力が queue に残っていなければ会話 hold を自動解除します。応答中に次の user 入力が届いている場合は hold を維持し、その入力への応答が完了して queue が空になった時点で解除します。send が完了扱いにならなかった場合は自動解除せず、TTY の `/resume-watch` で会話 hold だけを手動解除できます。このコマンドは agent に送られず、解除後の次の通常入力で会話 hold が再び有効になります。

`set_report_hold({ hold: true })` / `release_reports` による手動 report hold は会話 hold と独立しています。どちらか一方が有効なら report を保留し、両方が解除されたときに保留分を既存の batching 規則で dispatch queue に戻します。`/resume-watch` は手動 report hold を解除しません。TTY では入力欄上の `harness:` 状態行に hold の状態・理由・保留件数を表示します。会話 hold / 手動 hold の有効状態、理由、保留件数が変わるとその場で更新し、活動ログには追記しません。失敗や警告は `[harness]` の活動ログに残します。

会話 hold と手動 report hold は process-local です。operator-agent を再起動すると、どちらも解除状態から始まります。hold 中に永続化された pending report（idle candidate を含む）と idle evidence fingerprint は watch state に残ります。未 ack report は restart 後に同じ report ID で replay されることがあり、配送は at-least-once です。したがって、再起動後は pending report が送信可能になり、すでに処理済みの report が再送される可能性もあります。

### operator-agent の session focus

focus は既定で off です。TTY では `/focus <conductorAgentId>` で対象を選び、`/focus` で現在の対象を確認し、`/focus-off` で解除できます。`set_session_focus` tool でも設定・解除でき、`conductorAgentId` を指定すると対象を設定し、省略すると解除します。focus 中は対象内外を問わず、Open Question を含む report の自動配送を停止します。明示的な配送要求は利用できます。TTY の user input が先に処理される契約は維持されます。

`list_pending_reports` は、この process の queue にある session ごとの report 件数を返します。`request_session_reports` に `conductorAgentId` を指定すると、要求時点でこの process の queue にある、その session の未配送 report の通常配送を要求します。先行 batch の送信中や ack 再試行中に後着 report を要求した場合も、先行 batch の完了では後着 report の要求は解除されません。tool の応答は受付結果であり、配送完了ではありません。手動 hold と会話 hold は解除せず、両方が解除されてから配送します。要求は process 内で保持し、再起動時は失われますが、未 ack report は保存されるため再要求できます。commit 後の失敗時は凍結済み batch を同じ ID と内容で再試行し、ack 保存失敗時は ack だけを再試行します。結果不明や ack 保存前の停止後には同じ report が再送され得ます。

focus は「今、認知リソースを割いて解決する対象」を示す短期の操作です。focus 対象との対話ターンを終え、その session が Open Question など人間応答待ちに入るときは、focus を手動で切り替えるか解除してください。live Open Question を観測しただけでは自動解除しません。また、一般的な worker wait や長時間処理を推測して自動解除することもありません。

focus は最後の operator / user 入力から10分の sliding inactivity timeout を持ちます。TTYで `/focus` を入力したときなど、人間の入力を operator-agent が受け取るたびに時計が更新されます。`set_session_focus` のtool invocation、worker report、watch update などの自動イベントでは更新されません。この timeout は手動解除を忘れた場合の failsafe です。既定10分は調整可能で、初期設定範囲は3〜30分です。focus は再起動後 off になります。scheduler の値と profile override は [`operator-agents.config.yaml` の scheduler 設定](config.md#operator-agent-専用設定) を参照してください。

同一 session の report は到着順を保ち、一つの batch / send にまとめます。Open Question は同一 session 内の先行 report を追い越しません。focus が off のとき、session 間では TTY input、Open Question を含む session、直前 session の一回限りの continuation、通常 FIFO の順で選びます。focus 中の明示要求は focus session の選択優先を維持します。ready 化した batch は agent send の期限を保証せず、hold・停止・優先通知などで待つ場合があります。

### 稼働 session の idle 確認候補

operator-agent は自動発見または明示 watch された session のうち、live UDS に到達でき、保存 phase と観測時刻が整合するものを再評価します。終了・停止 phase、重複した SessionResumeStore、UDS 到達不能、観測の stale / 欠落 / 矛盾は候補にしません。live observation は watch の poll interval の2倍以内（最低10秒以内）のものを使います。poll の前後で保存 phase / `modifiedAt` / lifecycle を照合し、読み取り中の変化があればその回の状態は unknown として扱います。

保存された `harnessPhase=idle` と、最後の harness state update を示す `modifiedAt` が30分以上前の session は「確認候補」として report します。`modifiedAt` は phase transition 専用時刻ではなく、直近の harness activity / phase transition 時刻です。これは保存 phase の観測であり、worker の完了・停止・作業未完了を示しません。現在 `running` と確認でき、最後の statusLine 報告が60分以上前の session も「60分以上更新なし・要確認」として候補にします。worker progress heartbeat は取れないため、statusLine と `reportedAt` は最終 status update の proxy です。実作業の進捗と statusLine を対応づける正確な signal mapping は未解決で、statusLine は進捗そのものではありません。通知には最終報告時刻を含めますが、長時間の正常処理を異常・停滞と断定せず、statusLine 欠落時は候補を作りません。idle phase の30分、stale-running の60分は調整可能な初期 default です。値・範囲・trade-off は [scheduler 設定](config.md#operator-agent-専用設定)を参照してください。

候補の再評価は既定1分間隔です。候補評価 cadence は threshold を再確認する時計で、idle-only batch の5分 aging や `batchMaxWaitMs` とは別です。候補が generation gate を通過し、shared scheduler に永続化された時点から idle aging が始まります。manual report hold 中もこの時計は進みますが、hold 中は送信しません。未 dispatch 候補の retry / restart / ack は他の watch report と同じ report ID lifecycle を使い、独立 queue は作りません。

候補生成を止める observable gate は、operator dispatch の freeze / `agent.send` 中、送信済み operator input の queue / conversation hold、active focus です。gate 中は候補を生成・scheduler に登録しません。解除時は watch 対象ごとに freshness boundary を取り、境界後に完了した通常 watch poll があればその observation を再利用します。進行中 poll がなければ candidate 用 UDS read を一度行います。後者は UDS を読む間 profile state lock を保持しません。

fresh observation の取得と candidate admission を合わせた待機上限は、session 数にかかわらず pass 全体で1秒です。上限内に admission が終われば OQ と同じ batch / send にまとめられます。refresh pass が失敗するか、上限までに終わらなければ、ready な OQ をそれ以上 refresh 待ちさせません。続行中の refresh はキャンセルせず、後から得た観測を一度評価します。OQ が先に commit / send された後なら candidate は後続 batch に載ります。commit 前に shared scheduler に届いた場合は同じ batch に入ることもあり、cap 後の同一 send は保証されません。

この上限は idle 再評価 cadence や #741 の `batchMaxWaitMs` とは別の時計で、OQ の end-to-end 配送期限でもありません。別の profile lock 操作、hold、retry、agent 処理などが続けば送信は遅れ得ます。busy 中だけ条件を満たした一時候補は後から追いつき通知しません。手動 report hold は別の dispatch gate なので候補評価を止めません。live Open Question だけでも候補を抑止せず、候補を OQ 解決や focus 解除の代わりに扱いません。入力欄に typed-but-unsubmitted の文字や一般的な worker wait は観測できず、gate signal として使いません。現行 observation には一般的な user-wait signal がなく、OQ は未回答 question の有無だけを示します。

idle candidate は evidence fingerprint を durable に保持し、同じ根拠の定期的な再通知はしません。`modifiedAt` / statusLine の根拠が変わると新候補を作る場合があります。ack 後・再起動後も fingerprint は保持しますが、pending report の retry / restart replay は既存の at-least-once 契約に従い、同じ report ID が再送される可能性があります。

同一 session の pending OQ と idle candidate が選択前に shared queue に揃った場合、到着順を保って同じ batch / send に載せ、batch は OQ の priority を保ちます。profile lock 待ち中に local queue へ届いた report も、lock 取得後の successful `commitBatch` までに queue にあれば同じ frozen batch に含まれます。共有 state に保存済みでも、その process の queue に未同期の peer report は次 batch に残ります。通常 report と idle candidate の混在 batch は通常 priority なので、idle candidate が通常 report に同梱されて早く届く場合があります。idle-only 候補は5分後に通常 FIFO 帯へ昇格しますが、TTY input、active focus、OQ、continuation を追い越しません。focus 中に新しい idle candidate は生成しません。OQ により focus は自動解除されないので、人間応答待ちへ移るときは operator が手動で切り替えるか解除します。

## TTY TUI レイアウト

端末ごとの確認済み・未確認・既知制限と、実端末確認結果の更新手順は [TUI 端末互換性マトリクス](tui-terminal-compatibility.md) に記載します。

TTY の既定は `stream` レイアウトです。従来のペイン分割を使う場合は `.ensemble/config.yaml` に `tui.layout: pane`、または `ENSEMBLE_TUI_LAYOUT=pane` を指定します。環境変数は config より優先されます（[settings.md](settings.md)）。非 TTY は常に `pane` 経路です。

長時間 TTY セッションでは Ink / React の再描画に伴って Node の User Timing（measure / mark）が蓄積し、約 100 万件に達すると `MaxPerformanceEntryBufferExceededWarning` が出ることがあります。pane / stream 共通の TUI host は稼働中 30 秒ごとに `performance.clearMeasures()` と `performance.clearMarks()` を呼び、終了時にタイマーを解除します。クリアに失敗しても描画は継続します。Node の performance バッファはプロセス共通のため、この処理では同じプロセス内の他の measure / mark も消去されます。

既定の `stream` レイアウトでは、活動ログ（operator / conductor / harness / observation）は Ink の `<Static>` で枠なしに上へ追記され、下部は上から **Open questions（未回答時のみ独立表示）→ Operator input → Workers** の順に固定されます。未回答の open question がないときは独立枠も空状態本文も描画しません。入力欄は `pane` と同じ `react-ink-textarea` の IME 物理カーソル同期を使い、stream の下部 live frame を座標原点として変換窓の位置を計算します。`stream` では活動ログ用のアプリ内スクロールを持たず、端末の scrollback を使います。scrollback 閲覧中に新着ログで末尾へ戻る場合があり、通常の幅変更では既追記行は再折り返しされません（詳細は [ADR 0015](adr/0015-cli-tui-library.md)）。

question がないときの pane / stream の Operator input は、通常時・post-loop 待機中とも固定案内を出さず入力欄を表示します。TTY の pane / stream では `/` 入力時にコマンド候補を表示します。stream の scrollback 閲覧中に保留した新着がある場合は、その件数と `End` による復帰案内を引き続き表示します。question があるときの選択・回答案内と、終了処理中の `終了しています…` も表示します。この変更は TTY の pane / stream に限り、readline 経路の1行案内にあるコマンド一覧は維持します。非 TTY では対話入力を開かず、CLI / env の初回メッセージがあれば従来どおり1回だけ送信します。

`pane` では Workers / Orchestration / Operator input を固定表示し、未回答の open question があるときだけ Open questions ペインをその上に追加します。Orchestration はアプリ内の windowing と `PgUp` / `PgDn` / `End` で操作します。`PgUp` 中に新着 activity log が追記された場合は、表示行数の差分を detached offset に反映して同じログ行を維持します。`End` で最新へ追従します。

conductor の状態行は通知を受けて処理中・tool 実行・Pi の compaction / retry と経過秒数を表示します。compaction / retry の失敗は活動ログにも残ります。Pi compaction が3回続けて失敗すると、活動ログに `[harness]` 警告を1度表示します。成功または中断で連続失敗の状態を解除し、その後あらためて3回続けて失敗した場合は再度警告します。状態は通知に基づいて更新します。進行中の provider retry、summarization retry、compaction の順で優先表示し、重なった状態から復帰しても元の開始時刻から経過時間を数えます。失敗後も別の処理が進行中ならその状態を表示し、進行中の処理がなくなると直近の失敗を表示します。send 終了時には待機中に戻ります。

Workers ペインの conductor と各 worker 行の右端には、実測 token の累計を `in 12.3k / out 4.5k` のように表示します。conductor は SDK、worker は ACP が報告した完了ラウンド（init を含む）が対象で、推定値は含めません。`in` は `inputTokens` と、報告された `cacheReadTokens` / `cacheWriteTokens` の和、`out` は `outputTokens` です。reasoning や cache の内訳は表示しません。この和は backend ごとの重複を取り除かないため、常に重複のない読み込み総量とは限りません。実測の報告がなければ欄を出さず、報告されたゼロは `0` と表示します。token 内訳と単価がそろう場合は、その末尾にコストも表示します。推定コストは `~$1.23` のように `~` を付け、取得できた実課金は `$1.23` と区別して表示します。worker 推定では tiers は未対応で、tier付き worker は tier 単価を当てはめないベース単価の推定として `~$1.23*` と表示します。`*` は tier 単価を当てはめずベース単価で推定したことを示す注記マークです。請求額ではない参考値で、実際に高単価 tier が適用されれば過少になり得ます。対象 round の推定額が全て揃う場合だけ合算し、一つでも tier を無視した推定があれば合計にも `*` を付けます。worker の cache write は保持時間別の内訳を取得できないため、5分・1時間を区別せず、全量にモデルの cache write 単価を当てて推定します。1時間保持分の単価が高い場合は過少になり得ますが、常に下振れするわけではなく、下限額ではありません。cache write に専用マークは付けません。推定は round 確定時点で固定され、単価の揃わないモデルや内訳の欠ける round には金額を出しません（0 円とも表示しません）。端末幅が足りない場合は、token 表示より先にコスト表示を落とします。未報告の cache 項目は和に含めず、必要な値の欠落や不正値などで in / out のいずれかを累計できない場合は、token 欄全体を表示しません。端末幅が足りなければ右側を優先して左側を省略し、さらに狭いときは右側も省略します。行は折り返しません。表示は現在の実行開始後の記録分に限り、resume 前の履歴や失敗などで未記録の消費は含みません。報告が部分的な場合もあり、実際の全消費量は保証されません。値の意味と制約は [token-usage-semantics.md](token-usage-semantics.md) を参照してください。

Workers ペインの高さは内容駆動です。conductor と登録 worker の各状態行、または worker 未登録時の待機表示に合わせて高さを取り、端末内では Open questions・Operator input と Orchestration の最低高さを保てる範囲が上限になります。短い端末や worker 数が多い場合、枠に収まらない状態行はクリップされます。Workers ペイン内のスクロールは行いません。

活動ログは投稿本文の明示的な改行と段落間の空行を表示行として保ち、端末幅に合わせて各行を折り返します。複数行の投稿ではラベルを独立行に置き、本文を次の行から表示します。これは pane と stream の両方に適用されます。pane は可視行数を超えた過去ログをスクロールで確認でき、stream は端末 scrollback に追記します。

Open questions は内容駆動で高さを決めます。選択中 question の `question` / `context` は、それぞれ明示的な改行・段落・リスト構造を保って折り返し、全表示行を保持します。非選択 question は question、context の順に最大 2 行まで表示し、続きがある場合は 2 行目の末尾に `…` を付けます。pane / stream とも、まず compact 行を確保し、残りを選択中の detail に割り当てます。表示行数の合計は本文の表示上限を超えず、選択中の項目は 1 行以上を残します。収まらない non-selected の compact 行は選択位置から遠いものから省きます。通常の 80×24 程度では質問本文と compact 行を読める範囲を確保します。選択中の detail が表示領域を超える場合は、本文を表示行単位で windowing します。Ctrl と Meta を付けない `Shift+PgUp/PgDn` または Ctrl を付けない `Alt+PgUp/PgDn` で選択中 question の本文を 1 表示行ずつ上下にスクロールし、タイトルに操作キーと上下の続きがある方向を示します（Ink の `key.meta` には Alt も正規化されます）。このキーは通常、活動ログ操作や入力候補の操作より優先します。recovery inspection を表示中の扱いは画面によって異なります。stream では Open questions を隠し、ページキーを recovery のスクロールに使います。pane では通常サイズなら Open questions を併せて表示し、Shift/Alt+PgUp/PgDn は質問本文に、plain PgUp/PgDn（入力欄が空のとき）または Ctrl+PgUp/PgDn は recovery に使います。pane が極小サイズ（端末の高さが 6 行以下）では recovery だけを表示し、修飾キーの有無にかかわらずページキーを recovery に使います。recovery を表示していない pane では plain `PgUp/PgDn`（入力欄が空のとき）と `Ctrl+PgUp/PgDn`（入力欄の内容を問わず）が活動ログ用に残ります。stream では `PgUp`（入力欄が空のとき）または `Ctrl+PgUp` で scrollback を離れ、`End`（入力欄が空のとき）、`Ctrl+End` または `Ctrl+L` で最新へ戻ります。質問を `Shift+↑/↓` で切り替えると本文 offset は先頭へ戻ります。質問が 1 件以上あるときの `Shift+↑/↓` の選択対象には、一覧末尾の「自由入力（回答しない）」も含みます。端点での循環は質問選択と同じ規則です。自由入力には回答候補を出さず、入力欄の案内も回答先ではなく「通常メッセージ」であることを示します。自由入力を選んで送った内容は回答先 ID を付けず、質問は未回答のまま残ります。未回答 question があるときは、一覧の末尾に「自由入力（回答しない）」の操作項目を加えます。この項目は未回答件数に含めず、タイトルの `(n/N)` は question だけを数えます。自由入力を選んでいるときは、質問を選んでいるように読めないよう `(n/N)` ではなく未回答件数だけを表示します。質問の増減・全件消失・その後の再到着があっても、明示的に選んだ自由入力の選択は保持します。入力欄に内容がある状態で質問が 1 件も無いところへ最初の question が届いたときは、その到着で自由入力を選び、書きかけの内容が新着への回答として送られないようにします（質問ペインには新着を表示します）。以降はこの自由入力の選択を保持し、下書きの消去や送信だけでは質問選択へ戻しません。質問が既にあるときに追加の question が届く場合や、既存の回答先へ入力している場合は選択を変えません。質問が 1 件も無い状態からの初回到着で、保持すべき自由入力の選択が無く、入力欄が空のときは、従来どおり先頭の question を選択します。質問集合が変化したときの選択の扱いは次のとおりです。選択中 question の ID が新しい集合にも存続していれば、その ID を回答先として維持します（前方の question が消えて index がずれても転用しません）。下書きがあるまま選択中 question が消失した場合は、他の question が残っていても全消失であっても、別の question へ下書きを転用せず自由入力へ退避します。iTerm2 の tmux 連携（`tmux -CC`）で Shift の修飾が落ちる場合は、実測で修飾が届いた Alt+PgUp/PgDn を使えます。iTerm2 の Key Bindings で Shift+PgUp/PgDn に Send Escape Sequence の `[5;2~` / `[6;2~` を割り当てる方法は、この tmux 連携経路では未検証です。

`stream` では、入力欄が空のときの `PgUp`、または入力中の `Ctrl+PgUp` で keyboard detached を宣言します。detached 中の新着 activity log は `<Static>` へ渡さず pending として保持し、Operator input の枠に `新着N ^L`（Ctrl+L）を表示します。余裕があれば本文にも新着件数と案内を表示します。入力欄が空のときの `End`、または下書きの有無にかかわらず `Ctrl+L` / `Ctrl+End` で pending を到着順に一度だけ追記して follow に戻ります。通常の detached 経路では既に Static へ渡した prefix の再送・remount・replay は行いません。settled columns shrink の scrollback recovery だけは [ADR 0026](adr/0026-tui-stream-shrink-recovery.md) に従って terminal reset 後に保持済み activity を再出力します。

TTY の pane / stream では、入力が単一行の slash コマンド prefix の間、Operator input ペイン内に候補と短い説明を表示します。先頭の空白またはタブは無視し、`/` に続く名前を大文字小文字を区別せず prefix 一致で絞り込みます（例: `/ex` は `/exit`、`/cl` は `/close`）。オペレータ入力で専用処理されるコマンドだけを候補に出し、別名は表示しません。

TTY の Ink pane / stream にある Operator input 欄の行頭には `> ` を表示します。ペインタイトルで入力者が分かるため、行頭に `operator` は重ねて表示しません。Ink を使わない TTY 継続入力（`bindAsyncOperatorInput`）では `operator> ` を維持します。非 TTY では対話 readline を開きません。また、非 TUI の stdout 対話ログに付く `operator>` / `conductor>` は入力プロンプトではなく話者ラベルのため、この変更の対象外です。

候補が出ると先頭の候補が選択状態になり、`›` と強調表示で分かります。plain `↑/↓` で選択を移動し、一覧の先頭・末尾ではそれ以上移動しません。入力内容を編集すると先頭候補が選び直されます。Open questions が表示されているとき、`Shift/Alt+PgUp/PgDn` は上記の優先順位に従って本文スクロールに使い、`Shift+↑/↓` は質問選択に使います。これらの操作は slash 候補・回答候補の表示中も同じです。修飾なしの上下矢印は slash 候補、回答候補、textarea のカーソル操作の順に扱います。slash 候補の Tab は選択中のコマンド名で入力欄全体を置き換え、入力カーソルを末尾へ移しますが、送信はしません。Enter を押すと入力欄の内容を従来どおり submit します。Shift+Tab は補完しません。

候補がない入力、通常の入力、複数行入力では、上下矢印を含む既存の textarea 操作を使います。候補は、候補名の prefix として一致しない slash 付き本文や複数行入力には表示しません。IME 物理カーソルは従来どおり入力欄の caret に追従します。

モード A では、選択中の Open Question が `choice`（選択肢が 1 件以上）または `yes_no` のとき、入力欄が単一行であれば回答候補も表示します。この候補は質問を選択しているときだけで、一覧末尾の「自由入力（回答しない）」を選んでいるときは表示しません。入力が空なら全候補を表示し、入力があれば大文字小文字を区別せず prefix で絞り込みます。`choice` は ID・label・候補順の 1 始まり番号で絞り込み、Enter で補完すると ID が入力欄に入ります。`yes_no` は `yes — はい` / `no — いいえ` を表示し、英語または日本語の prefix で絞り込みます。補完値は `yes` / `no` です。`text` の質問と非 TTY 入力には回答候補を表示しません。

回答候補の plain `↑/↓` は候補選択に使い、`Shift+↑/↓` は従来どおり質問選択に使います。`Shift+↑/↓` の選択軸は一覧末尾の「自由入力（回答しない）」を含みます。`Shift/Alt+PgUp/PgDn` は候補より優先して選択中本文をスクロールします。slash 入力では slash 候補を優先し、回答候補と同時には表示しません。回答候補が表示中の Enter は選択候補を入力欄へ補完するだけで送信しません。候補を補完した後の Enter は、従来どおり選択中の質問 ID を付けて送信します。自由入力を選んでいるときの Enter は回答先を付けずに送信します。Tab も回答候補の補完に使えます。補完後は候補表示を閉じ、追記で入力が変わると prefix に応じて再表示します。

回答の意味付けは既存 core の規則に従います。choice の `selectedChoice` は回答全文が ID・一意な label・候補順の番号に解決できる場合だけ記録され、理由などを追記した回答は従来どおり自由記述として扱われます。yes/no も回答全文から assent を判定し、判定できない追記付き回答は `unclear` になります。

### TTY Operator input の送信履歴

TTY の pane / stream では、Enter で送信した入力をセッション中の履歴として保持します。入力欄の先頭 visual row にカーソルがあるときの `↑` で古い履歴を呼び出し、末尾 visual row にあるときの `↓` で新しい履歴へ進みます。いちばん新しい履歴からさらに `↓` を押すと、履歴を呼び出す前に書いていた未送信ドラフトへ戻ります。

履歴から呼び出した入力を編集して Enter で送信すると、その内容を新しい履歴として先頭に追加します。元の履歴行は変更されず、送信後に `↓` を押せば呼び出し前のドラフトへ戻れます。履歴はその TTY セッション内だけで有効です。

候補表示中の `↑` / `↓` は slash コマンドまたは回答候補の選択を優先し、未回答 open question があるときの `Shift+↑/↓` は質問選択（末尾の自由入力を含む）を優先します。複数行入力では、先頭・末尾 visual row に達するまでは `↑` / `↓` でカーソルを移動します。`Ctrl+p/n` は従来どおり visual row の上下移動で、履歴には使いません。キーごとの優先順位は [CLI / TUI の標準ショートカット](cli-text-input-keybindings.md) を参照してください。

### 表示出力の inline Markdown subset

活動ログと Open questions の `question` / `context`、および dialogue / observation の端末出力では、次の inline Markdown だけを表示スタイルへ変換します。

| 記法 | TUI | 端末出力 |
|------|-----|----------|
| `**text**` / `__text__` | 太字 | 太字（端末が対応する場合） |
| `` `code` `` | code 風の色 | code 風の色（端末が対応する場合） |
| `[text](url)` | 表示テキストをリンク風に表示。OSC 8 対応時はクリック可能 | 表示テキストだけを表示（URL は出さない） |
| `\*` / `\_` / `` \` `` など | エスケープ後のプレーン文字 | 同左 |

`**`、`` ` ``、リンク表示テキストは相互にネストできます（例: `` **`flag`** ``、`[**bold**](url)`）。明示的な改行と段落間の空行は表示行に保たれます。箇条書き・番号付きリストは任意段を再帰的に辿り、リスト記号と簡易インデントを保ったまま item 内の inline style を適用します。GFM テーブルも列揃えを変更せず、セル内の inline style だけを適用します。表示幅で折り返された場合も、各行の style とリンク先は `string-width` に合わせて維持されます。

リンクは通常の `[text](url)` 形式だけに対応し、表示テキストから URL を省略します。TTY TUI では、Workers ペインの Issue リンクと同じ `issueLinkMode`（端末判定、`FORCE_HYPERLINK`、`tui.forceHyperlink`）を使い、OSC 8 が有効な場合だけ表示テキストを OSC 8 で包みます。参照リンク `[text][ref]`、自動リンク `<url>`、未対応の見出しなどスコープ外のブロック構造、コードブロックは Markdown として解釈せず、そのまま表示します。HTML を含む入力全体も Markdown として解釈せず、未閉じの code span もプレーン文字列として表示します。

### Operator input の2モード

pane / stream とも、下部の表示は open question の有無で次の2モードに解決されます。

| モード | 条件 | 表示と入力 |
|--------|------|------------|
| **A: question あり** | `getContext().openQuestions.length > 0` | Open questions ペインを表示。Operator input には選択中 question への回答、`Shift+↑↓`、Enter 送信の prompt を表示し、Issue 参照と自律ターン数は表示しない。choice / yes_no の回答候補が表示中は最初の Enter で補完し、次の Enter で `targetOpenQuestionId` 付き送信を行う。 |
| **B: question なし** | `getContext().openQuestions.length === 0` | Open questions ペインを高さ 0 として省略。Operator input は固定案内を出さず、入力欄だけを表示する。通常の submit は operator メッセージとして送信する。 |

`--continue` / `--resume` では、`open-questions.yaml` があればその YAML を正本として Registry を復元し、YAML がまだない旧形式の session に限って SessionResumeStore の `openQuestions` / `sequence` から復元して YAML をバックフィルします。YAML が存在する場合に読み取り・検証に失敗したら resume を中止し、SessionResumeStore にはフォールバックしません。復元後は `getContext()` が同じ Registry から未回答 question の一覧を返すため、binding 後の pane / stream はモード A として表示します。表示 reducer の `openQuestions` は live event と binding 前フォールバック用の投影であり、resume 後の判定・選択・submit target は Registry スナップショットと一致する binding context を使います。

post-loop 待機中も Operator input はモード B と同じく入力欄だけを表示します。終了中は入力を無効化し、`終了しています…` を表示します。Operator input には session status（Issue 参照、post-loop 待機など）を載せず、Workers ペイン上枠の右端に Issue リンクを表示します。

`stream` の mouse-only scrollbar / native scrollback 操作は、terminal host から viewport state が TTY へ通知されないため keyboard detached として自動検出できません。保護が必要な場合は `PgUp` / `Ctrl+PgUp` で detached を宣言し、`End` / `Ctrl+End` / `Ctrl+L` で復帰します。通常の幅変更では既に Static として追記された行は再折り返しされませんが、settled columns shrink では [ADR 0026](adr/0026-tui-stream-shrink-recovery.md) に従って scrollback を reset し、保持済み activity history を新幅で再出力します。

TTY の pane / stream は、Ink の resize 通知を通常 100ms の settle window にまとめ、columns の連続した縮小では**最後の縮小イベントから 250ms**の quiet-period が終わるまで中間幅の live frame 更新を保留します。この時間は最初の縮小イベントからの絶対上限ではありません。TUI の `terminalSizeStore` は settled した実際の端末幅を使って幅・高さ・live frame と IME cursor の座標を再計算します。一方、Ink に渡す stdout proxy の `columns` は縮小中の high-water mark を保ち、幅が増えたときに更新します（`rows` も既存どおり high-water mark）。そのため、縮小後は Ink の viewport と TUI の実幅が意図的に異なることがあります。pane は Ink の fullscreen clear 分岐を避けるため live frame の末尾 1 行を安全余白として予約し、最終サイズで再レイアウトします。固定ペインの余剰行は短い端末で先に縮め、Orchestration はタイトル上枠と下枠を保てる最小 2 行まで compact します。これにより 60×12（live frame 11 行）への resize でも、no-question モードは各ペインのタイトル・上下枠と Operator input 行を維持します。さらに短い端末ではログ・Worker 状態・open question 本文がクリップされることがあり、全ペインの本文表示は保証しません。

stream の settled な columns shrink では、Ink の論理フレームと端末/tmux の物理折り返しを再同期するため、端末の primary screen と scrollback を CSI 3J / CSI 2J / CSI H で一度 reset し、view model に保持した activity history を Static から一度だけ書き直します。通常の activity append、grow、height change では reset や replay を行いません。stream の activity history は全件保持されるため内容は再表示されますが、reset 前の native scrollback の位置・連続性は失われます。pane は bounded activity window を使うためこの recovery を適用せず、既追記行の再折り返しと mouse-only native scrollback の自動保護は引き続き非対応です。

この resize workaround の意図、Ink upstream との関係、撤去条件は [ADR 0024](adr/0024-tui-shrink-coalesce.md) と [ADR 0026](adr/0026-tui-stream-shrink-recovery.md) に、Ink / React 更新時の回帰確認は [Ink / React アップグレード回帰手順](tui-ink-upgrade.md) に記載します。従来の settle と rows high-water mark の判断履歴は [ADR 0022](adr/0022-tui-resize-workaround.md) に残しています。

## 実装例

| 環境 | 実装 | ファイル |
|------|------|----------|
| TTY（本番 CLI） | `createIssueSessionTuiHost`（Ink `pane` / `stream` + 入力欄） | `packages/cli/src/tui/create-issue-session-tui-host.tsx` |
| TTY + 有効な CLI 初回メッセージ（新規セッション） | `createIssueSessionTuiHost`（CLI メッセージを 1 回 submit） | `packages/cli/src/tui/create-issue-session-tui-host.tsx` |
| 非 TTY + 有効な CLI 初回メッセージ（新規セッション） / `ENSEMBLE_OPERATOR_MESSAGE` | `bindAsyncOperatorInput`（指定値を 1 回 submit） | `packages/cli/src/async-operator-input.ts` |
| テスト | `createTestOperatorInputBinding` | `packages/core/src/conductor/testing/test-operator-input-binding.ts` |

## `runConductorSession` への接続

```typescript
runConductorSession({
  // ...
  bindOperatorInput: bindAsyncOperatorInput, // View
});
```

`runConductorSession`（ファサード）が View を Driver へ配線する。Driver の public API を View 実装が知る必要はない。

## Policy との境界

View が決めないこと（SessionPolicy / Driver の責務）:

- max-turns 到達後に worker イベントを送るか（`maxTurns <= 0` のときは常に可）
- 次に送るイベント束の選び方（`operator.message` 最優先 → `permission` → worker continuation 1 回 → 静的優先度 — [ADR 0014](adr/0014-conductor-dispatch-batch-coalescing.md)）
- 未回答 open question があるときのループ継続（TTY の通常 binding では open question がある間は停止しない。非 TTY の単発注入では回答を待たずに停止する）
- ループ終了条件

## CLI: 自律ターン上限

| 条件 | デフォルト |
|------|-----------|
| TTY、または有効な CLI 初回メッセージ / `ENSEMBLE_OPERATOR_MESSAGE` あり | 無制限 |
| 非 TTY / CI で有効な単発メッセージなし（`--continue` / `--resume` で CLI メッセージだけを指定した場合を含む。binding なし） | 5 |

明示指定:

```bash
ensemble issue <url> --max-turns 10   # 上限 10
ensemble issue <url> --max-turns 0    # 無制限
ensemble issue <url> --no-max-turns   # 無制限
```

有限上限に達した非 TUI は追加入力を拒否して停止へ移行します。旧 prompt・停止応答・開始済 attach/init に共通60秒を適用し、接続 close と force teardown は別に待ちます。停止・収束と接続 close・teardown を確認できれば exit 0、未確認や closing 中の例外は 2 です。0 は全入力の配送や Issue 解決を意味しません。受付済み入力の所在は本文なしで stderr に表示され、process-local な queue / held は終了後に失われ得ます。

無制限時は `OperatorInputContext.maxTurns` が `null` となります。`autonomousTurns` / `maxTurns` は View がコンテキストとして受け取りますが、現在の Operator input hint には自律ターン数を表示しません。

View は `getContext()` で状態を**読む**だけ。dispatch 判断は Driver が Policy を参照して行う。

### Issue リンク

TTY の Ink TUI では、Workers ペイン上枠の右端に作業中 Issue の
`owner/repo#number` を表示する。対応端末では OSC 8 リンクとして表示され、Cmd+クリック
（または端末の同等操作）で canonical な `https://github.com/{owner}/{repo}/issues/{number}`
をブラウザで開ける。Operator input の prompt には Issue 参照を載せない。OSC 8 が
非対応・無効、または端末を判定できない場合は、`owner/repo#number` を端末の自動リンクに
誤認識させないため canonical URL 全文を省略せず表示する（OSC 8 制御文字は出力しない）。
URL が端末幅を超える場合も URL は省略せず、上枠の title / suffix を先に省略する。
`TERM_PROGRAM=vscode` は統合端末ごとの挙動差があるため自動的には OSC 8 対応とみなさず、
必要な場合は `FORCE_HYPERLINK=1` または config の `tui.forceHyperlink: on` で明示的に有効化できる（tmux 経由で `TERM_PROGRAM=tmux` になる場合も同様）。非 TTY では既存の
フォールバック出力を維持する。

## post-loop 待機（プロセス維持）

自律ループ停止後、CLI TTY デフォルトでは harness が **post-loop 待機** に入る（[ADR 0013](adr/0013-process-lifecycle-vs-autonomous-loop.md)、初回メッセージの分類は [ADR 0023](adr/0023-tty-initial-message-post-loop.md)）。この間も SessionDriver は停止せず、イベントキューで次の dispatch を待つ。`session.post_loop_wait` は待機 UX の開始通知であり、イベント配送を止める合図ではない。

### stdin EOF の扱い（現行実装の記録）

CLI の通常 TTY 経路は Ink の Operator input で、そこから送信された `/close` / `/exit` が session shutdown を要求します。現行コードは stdin の EOF をこの要求に結び付けていません。`bindAsyncOperatorInput` は別の binding 経路で、readline の `line` event は処理しますが、readline の `close` から session shutdown を要求する処理はありません。通常の CLI TTY では `useTui` が有効になるため、この readline binding ではなく Ink を使います。

したがって、TTY の post-loop 待機中に入力 stream が EOF になっても、それだけで session が閉じるとは限りません。EOF 後はその stream から追加の operator command を送れず、Driver は別の終了要求や event を待ち続ける場合があります。これは現行コードの観測であり、EOF を graceful exit とする利用者保証ではありません。明示終了には入力可能な間に `/close` または `/exit` を使ってください。非 TTY one-shot と `--no-wait` は post-loop 待機をしない別経路です。

| 条件 | 動作 |
|------|------|
| TTY + デフォルト（有効な初回メッセージの有無に関わらず。`--continue` / `--resume` で CLI メッセージを無視した場合を含む） | 自律ループ停止後も Ink pane / stream の入力欄に `> ` を表示。`/close` または `/exit` で teardown 後にプロセス終了 |
| 非 TTY / CI + 有効な CLI 初回メッセージ（新規セッション） / `ENSEMBLE_OPERATOR_MESSAGE` | binding 直後に 1 回注入し、post-loop 待機なしで終了 |
| `--no-wait` | 自律ループ停止後に即終了（従来動作） |
| 非 TTY / CI かつ有効な単発メッセージなし（`--continue` / `--resume` で CLI メッセージだけを指定した場合を含む） | `waitForOperatorExit` なし → 即終了 |
| post-loop 中の TTY 追加入力 | `operator.message` としてキューに積み、継続中の SessionDriver が処理 |
| post-loop 中の GitHub 更新 | `issue.comment` / `pr.review` / `pr.review_comment` / `ci.completed` を `github.update` として enqueue し、継続中の SessionDriver が処理（[harness-events.md](harness-events.md) §3） |

**post-loop 中の dispatch と max-turns**

| イベント | ターン残あり | max-turns 到達後 |
|----------|------------|----------------|
| `operator.message` | dispatch。オペレータ入力として自律ターン数をリセット | dispatch（`operator.message` は常に許可） |
| `operator.reconnect` | dispatch 制御。コマンド自体は prompt にせず、直近の send 完了後に conductor を close → `resume(sameId)` | max-turns 到達後も許可。対象が特定された未完了 batch は、既存の hold や gate 等を満たせば同じ member で復旧送信される場合がある |
| `permission.pending` | dispatch | dispatch（permission 判断を優先） |
| `permission.stall` | dispatch（低優先度。`operator.message` / `permission.pending` を先に選択） | dispatch（permission 回復用の例外。`operator.message` / `permission.pending` の後） |
| `github.update` | dispatch。状況把握ターンとして自律ターンを 1 消費 | enqueue のみ。dispatch しない |

自律ループ稼働中（post-loop 前）も同じ経路で処理する。GitHub 更新の種類による `notifyResume` 条件分岐は持たない（#160）。復旧対象の normal batch も既存 turn 条件を満たすまで保持し、通常 selector の例外を先に処理できる。実行可能な候補がないときは既存の loop 停止・継続判定に従う。停止時は、直近 send の loop 結果とは別に、未配達 batch と process 終了後の保持喪失を警告する。この共通経路は非TUI 全体の終了仕様を確定するものではない。

### `/reconnect` — conductor transport の手動再接続

`/reconnect`（大文字小文字無視・前後空白トリム）は、conductor に送らない control command です。通常は現在の agent を一度 `close` してから、同じ `agentId` で `resume` します。close が reject した場合、自動 reconnect はそこで止まります。手動 `/reconnect` は明示的な置き換え操作として `resume` を試み、close を再実行しません。cleanup の完了が確認できない場合はその旨を知らせます。コマンド自体は prompt を送りません。

agent が unavailable の場合は reconnect 成功まで通常 dispatch を止めます。resume に失敗した場合、次の `/reconnect` は旧 agent を再 close せず resume を再試行します。Issue の通常 batch は reconnect 後、対象を照合し他の条件を満たせば、元の member と復旧通知を含めて送信する場合があります。これは provider 側の先行処理や副作用がなかった証拠ではなく、重複し得ます。別の hold、gate、turn policy は reconnect だけでは解除されません。初回 prompt に対応 batch はありません。

auth / transport の reconnect attempt と成否は、`source=automatic|manual`、failure class とともに operator に表示します。auth failure には既存の backend 固有 hint も表示します。認証を直す方法は [Pi conductor セットアップ](pi-conductor-setup.md) を参照してください。

operator-agent の watch report は user input とは別に扱います。send が未完了なら既存の report ID と frozen batch を保持して再試行し、user input を同じ batch に混ぜたり再キューしたりしません。失敗を観測した runner と保存済み期限を引き継いだ再送は、失敗観測から5秒未満では行いません。保存待ちは5秒に加算せず、期限後も hold や他 batch により遅れることがあります。再起動後も保存期限を使い、期限を過ぎていれば5秒を待ち直しません。保存前の crash と期限をまだ引き継いでいない独立 peer はこの下限の対象外です。send 完了後に ack 保存だけが失敗した場合は、完了済み turn の重複を避けるため同じ batch の ack だけを5秒間隔で最大3回 retry します。全 retry に失敗すると pending state を保持し、明示 error で runner を停止します。保存済み pending report は稼働中 peer からも最大2秒周期で回収し、queue refresh の重複 enqueue は report ID で抑えます。再起動後の replay や複数 process の同時 send では重複配送がありうる at-least-once であり、report 本文の dedupe や tool side effect の idempotency は提供しません（[ADR 0037](adr/0037-operator-agent-session-watch-and-dispatch.md)、[ADR 0081](adr/0081-operator-watch-pending-report-handoff.md)、[ADR 0082](adr/0082-operator-watch-acknowledgement-retry.md)）。

### `/recovery` — 失敗した operator input の確認

send が完了を確認できなかったとき、失敗した batch を通常 dispatch queue に戻しません。対話 TTY の場合は、実際に dispatch された batch に含まれる operator-authored input だけを process-local inbox に保持します。Issue の初回 `initialPrompt`（Cursor は役割 prompt と Issue 資料、Pi は Issue 資料と kickoff）、worker result、permission raw payload、GitHub update、raw error、formatted prompt 全体は保存しません。初回 CLI / environment message は独立した `operator.message` なので、dispatch された場合だけ通常入力として対象になります。

TTY operator input binding で次を実行します。

```text
/recovery list
/recovery show <recoveryId>
/recovery held-show <unsentId>
/recovery clear <recoveryId>
/recovery hide
```

`list` は本文を表示せず、workflow / backend、failure class、send・event metadata、byte 数、reconnect の結果、tool 開始 callback の観測有無、期限を示します。`show` は operator が明示したときだけ本文を表示し、conductor send / replay を起こしません。`clear` は inbox から該当 snapshot の参照を外します。`hide` / TUI の Escape は表示 pane を閉じます。これらは再接続や send 成功の確認ではありません。明示 interrupt で中断された worker failure 通知は未処理として残り、取消だけから配信成功を推定しません。

snapshot の commit に失敗した場合、lifecycle が所有する normal batch を `batch-recovery-<attempt>` として `list` に表示します。batch / attempt / item identity、source、snapshot の所在 (`not-installed` / `installed` / `indeterminate`) は本文なしで示します。`show` は operator-authored input のみを機密表示し、worker の本文や raw error は表示しません。`clear` はこの検査表示への参照のみを外し、所有 batch の破棄・配送確認・gate の解除はしません。既に設置された snapshot がある場合、その snapshot は別の recovery ID として残ります。検査は reconnect や復旧の条件ではなく、復旧 send は元 batch owner から行います。結果不明の再送には重複の可能性があります。process 終了後はこの検査を復元できません。

送信前検証で拒否された選択値は未送信として通常 queue から隔離し、process 終了まで同一参照を保持します。`list` に `unsent-…` ID・理由・所在・attempt を表示し、対話 TTY の `held-show <unsentId>` は変更前に確保した operator input を表示します。不正な参照そのものは表示・JSON 化・ログ出力しません。operator user input に frozen batch はありません。watch report は表示された frozen batch と照合してください。隔離入力の requeue / 再送は行いません。process 終了時に隔離参照は失われ、Issue driver の restart 復元はありません。非 TTY では本文を表示できません。

watch report の send 未完了後は、retry 時刻の保存と requeue を行います。agent が unavailable のときは reconnect が必要です。commit 時の report ID・参照・frozen batch が変わった場合は、自動 retry を進めず runner を停止します。エラーに示された frozen batch と実際の送信結果・外部副作用を照合してから再開してください。保存済み frozen report は残るため、再起動後の配送は重複する可能性があります。成功済み send の ack は確保済み ID にだけ行い、変更後の ID には適用しません。

snapshot は stdin / stdout / stderr がすべて TTY の対話実行に限り保存・取得できます。非 TTY では本文を保存・表示せず、この実行環境では同一 process 内でも本文を確認できないことを本文なしで知らせます。非 TTY one-shot は未確定 send の後に error 終了し、inbox 本文をログや summary に退避しません。

inbox は最大4件・failure から30分・合計4 MiB、1 dispatch あたり最大1 MiB（UTF-8 の operator-authored text）です。個別入力が1 MiBを超える場合は enqueue 前に拒否し、短縮または分割を案内します。同一 source の operator batch は容量内に分割して到着順を保ちます。send 前に snapshot 数と byte 数を予約します。空きがなければ入力を既存 queue に残して dispatch を待ち、`/recovery clear <id>` または TTL によって空きができてから再開します。failure 後の FIFO eviction と本文切り詰めは行いません。この byte budget は inbox の追加 copy を制限するもので、queue や process memory 全体の上限ではありません。

本文は secret を含み得るため、一般的な redaction は行いません。表示時には terminal control / bidi 制御文字を可視表記に変換しますが、terminal recording、画面共有、terminal capture からは保護されません。`clear`、expiry、process teardown は store から参照を外すだけで、JavaScript memory の zeroization は保証しません。

recovery snapshot 本文を新しい SessionLogEvent、終了 summary、SessionResumeStore、UDS response、conductor-facing report に複製しません。既存の `operator.input` / `operator.dispatched` / `worker.round` の経路は従来契約どおり残ります。ここでいう「新たな複製をしない」は既存の operator 入力記録や worker 結果まで消す意味ではありません。`conductor.recovery.report` の型は互換性のため残しますが、組み込み recovery workflow では生成せず、operator 向け local warning に置き換えます。

`/close`、`/exit`、Ctrl+C、crash で process が終わると snapshot と未送信 queue は失われます。`--continue` / `--resume` で復元・自動 replay しません。operator は worker / worktree の現在状態と実行済み副作用を確認し、必要なら確認できた未完了分だけを新しい入力として渡してください。`toolCallStarted: false` は副作用がなかった証拠ではありません。

### 初回 Issue 資料の確認と復旧

新規 Pi Issue session の初回送信前に中断した場合、または初回 send が backend 未実行 (`not-invoked`) と明示された場合、Issue 資料は会話に入っていません。SessionResumeStore が残っていても通常 resume は初回 send を省略し、自動補充しません。送信開始後の provider 失敗は異なり、資料を含む user 入力が保存されている場合があります。保存の有無は provider の受理・処理や外部副作用の有無の証明ではありません。

1. 停止した session の ID を `ensemble session list --issue-url <Issue URL>` で確認し、`ensemble session messages <conductorAgentId> --issue-url <Issue URL> --order asc` で初回 user 入力の `# Issue 資料（起動時）` を探します。これは完了した応答との組の quick peek なので、送信途中の入力や古い履歴を表示しない場合があります。見つからなくても未送信とは断定できません。Pi の `ensemble session work-units <conductorAgentId> --issue-url <Issue URL>` で範囲を確認し、表示された開始 ID を `ensemble session transcript <conductorAgentId> --issue-url <Issue URL> --work-unit <開始ID> --all-pages --json` に渡すと active branch の原文を確認できます。範囲を特定できない場合は `ensemble session export <conductorAgentId> --issue-url <Issue URL> --output ./recovery-bundle` で保存 transcript を保全し、manifest と branch を確認してください。raw 会話と bundle には秘密情報が含まれ得ます。読取不能・対象不明は「存在しない」証明ではありません。詳細は [保存済み session の閲覧](cli/README.md#保存済み-session-の閲覧) を参照してください。
2. worker / worktree、Issue / PR と外部副作用を確認します。資料がないと確認でき、同じ session が resume できるなら `ensemble issue <Issue URL> --resume <conductorAgentId>` で再開し、TTY の通常入力で例えば「Issue の本文と全コメントを取得して重要条件と現在の状態を確認してから続けてください。取得できなければ停止して報告してください」と明示します。必要な本文・コメントを operator が確認して入力することもできます。resume 時の CLI メッセージ引数は注入されないため、再開後に入力してください。
3. transcript が存在せず Pi の resume が失敗する場合があります（新規 session で会話が一度も始まらなかった場合など）。履歴や状態を保全し、実行済み副作用を確認した上で、継続せず `ensemble issue <Issue URL>` で新規 session を始めてください。旧会話は引き継がれません。履歴を確認できないときも無条件に再送せず、状況を調べてから必要な文脈を与えます。

Cursor の `incomplete` bootstrap は次の event に役割と資料を添える既存例外であり、先行 send の受理が不明なら重複し得ます。判断手順は [初回 prompt と operator input の分離](conductor-auth-reconnect.md#初回-prompt-と-operator-input-の分離) を参照してください。

### `/close` — worktree を残してセッションを閉じる

`/close`（大文字小文字無視・前後空白トリム）は、conductor に送らない一時終了コマンドです。入力直後に `session.operator_close` を emit し、force teardown で処理中 worker prompt を停止して未解決 permission を deny します。通常の attach 済み worker は、初回 prompt の完了前でも ACP session ID と cwd を runtime から snapshot します。ただし復旧 bootstrap 中の置換 session は未初期化なので snapshot から除外し、直前に保存した ID を保ちます。GitHub monitor を停止して最新 cursor と未配送 outbox を SessionResumeStore に flush した後、worker と conductor を force stop し、TUI を dispose してプロセスを終了します。正常に完了した `/close` は exit code 0 です。

この flush に conductor send 中の batch、SessionDriver の状態、recovery candidate / report は含まれません。Ctrl+C / SIGINT も同じく event queue を保存しません（SessionResumeStore の flush は best effort）。再開後に失敗 batch や report は自動再生されないため、状態を確認して新しい operator message で未完了分を伝えてください。

SessionResumeStore には conductor agent ID、worker ACP session ID / cwd、profile、GitHub monitor cursor / pending update などを保存します。canonical slug 配下（`~/.ensemble/sessions/github.com/<owner>/<repo>/`）の `{conductorAgentId}.json` と `{conductorAgentId}/open-questions.yaml` を正本として使います。version 1 の YAML に `sequence` と open / answered を含む全 `openQuestions` を保存します。flush は YAML を先に保存してから SessionResumeStore を更新するため、2 ファイルをまたぐ transaction ではありません。YAML の保存に失敗した場合は SessionResumeStore も更新せず、warning を表示します。runtime は SessionResumeStore / YAML を canonical slug からだけ読みます。YAML の内容が mirror と異なる場合は YAML を採用します。YAML がまだない旧形式の session に限り SessionResumeStore から復元して YAML を生成し、不正な YAML は古い保存状態へ fallback せず resume を失敗させます。worktree path は保存せず、現在 clone にある対象 Issue の worktree から解決します。見つからない場合は警告して安全に再生成を試み、既存 path / worktree / branch を変更せず復旧先がなければ理由を示して失敗します。`--continue` は Issue URL と slug から選んだ既存 conductor ID を使い、現在 clone の config / backend / profile / workspace で復元を試みます。保存済み worker ACP cwd と異なる場合も現在の workspace で `session/load` し、saved root / config digest の違いだけで拒否しません。builtin Pi の `session/load` 失敗時は新しい session を作らず worker failure とし、保存済み ID を保ちます（[ADR 0068](adr/0068-builtin-pi-home-and-resume-safety.md)）。builtin Pi 以外で通常の `session/load` が失敗した場合は新しい ACP session に切り替えて bootstrap prompt を送り、bootstrap 成功後に新 ID と旧世代の履歴を同じ SessionResumeStore に保存し、保存後に切り替えます。保存の結果が不明な場合は session を停止し、保存された ID と世代を確認してから再開してください。古い instruction は再送しません。旧 transcript は世代を指定して参照できます。resume 時に model / reasoning 等の ACP config option を検証・適用できない場合は attach を失敗させ、新しい session や bootstrap prompt へは進みません。

`~/.ensemble/sessions/<repoKey>/` と project-local `.ensemble/sessions/` / `.ensemble/pi/sessions/` は通常の read / resume 対象ではありません。移行が必要な場合は [legacy data の一括 inventory / copy 手順](session-logging.md#legacy-data-の一括-inventory-copy)を使います。migration tool は source を削除・rename せず、異なる destination を上書きしません。

同じ conductor ID の session は user root 内の SQLite lock により一つの process だけが所有します。競合時は先に起動した process を確認し、終了後に再試行してください。migration の apply は同じ user root の session が一つでも稼働中なら失敗し、実行中は新しい session を開始できません。lock は同じ user root と、SQLite の process 間ロックをサポートする filesystem を使う協調 process 間で有効です。lock DB の削除・交換や古い非対応バージョンとの同時実行は避けてください。

ACP session の作成と Store 保存は一つの transaction ではありません。確定前に process が強制終了すると、旧 ID は保存されたまま候補 session が孤立する場合があります。初回 attach で current ID の Store 保存が失敗した場合、failure log には候補 ID を追跡用に残しますが、restart 対象とは示しません。保存結果が不明な同一 process では restart / recreate を拒否し、failure history も保存済みとは扱いません。結果が不明なときは、他の process が停止していることを確かめ、`ensemble session workers generations` で保存 snapshot の current ID と履歴を確認してから再開してください。新しい process は実際に読み込んだ snapshot の current ID だけを restart 根拠とし、実 provider が失敗後の候補 session を保持して load できることは保証しません。候補を推測して自動採用しません。保存は一時ファイルから rename しますが、電源断や OS crash に対する fsync の耐久性は保証しません。

`session/load` が成功しても、provider / account の暗号化履歴を読めない場合は新 session を bootstrap します。切替の保存後に operator と conductor へ通知し、中断した instruction と復旧中の待機指示は自動実行しません。worktree と外部操作の結果を確認し、不足する情報を揃えてから新しい指示を送ってください。idle または failed worker は `restart_worker` で ACP process を再起動し、保存済み ID の履歴を strict load できます。load に失敗した場合は新 session を作らず、旧 ID を保持して failed のまま再試行できます。processing 中・attach 中・queue が残る場合と、session ID を確認できない場合は拒否します。旧 session ID の履歴を引き継がない選択をする場合は `recreate_worker` を使います。これは別 session を作る操作で、中断した作業と副作用を調べてから指示を再開してください。builtin Pi の予期しない load failure も自動再作成せず、`restart_worker` の strict load が失敗したことを報告します。

`restart_worker` は、元の owned ACP bridge を閉じて直下 ACP child process の exit を確認した後に、新しい process から同じ ID を読み込みます。close または終了確認に失敗した場合は新しい process を起動しません。終了処理は stdin EOF、猶予後の SIGTERM、さらに SIGKILL の順で直下 child に行います。spawn は独立した process group を作らないため、adapter が起動した MCP server / tool subprocess などの子孫 process については終了を確認せず、停止も保証しません。残留 process は再起動後も動作し続ける可能性があり、この制約は [Issue #802](https://github.com/otolab/agents-ensemble/issues/802) で追跡しています。再起動成功をもって子孫まで停止したとは判断しないでください。

切替後は引き継ぎ確認待ちになり、worker は新しい指示を受け付けません。worker の確認用 prompt が正常に完了し、内容のある報告が届くまでは `confirm_worker_handoff` を受け付けません。conductor は `inspect_worker_handoff` で報告と確認 token を取得し、その報告、中断操作の結果、不足情報を確認して token とともに呼ぶと解除されます。attach や確認用 prompt が失敗・中断した場合は確認待ちを維持し、session を再開して確認をやり直します。再作成を試みると、それまでの確認 token は失効します。切替の保存後に旧接続の close が失敗した場合は、保存された新 session の報告を改めて取得し、旧接続の状態も確認してください。保存結果が不明な場合は session を停止して保存状態を確認し、再開してから報告を取得し直します。この確認待ちは保存され、process を再開しても引き継がれます。

中断した instruction が conductor に返す failure は、worker session の bootstrap が成功した場合も消しません。worker の新しい session に旧履歴はないため、operator は worktree の現在状態を確認し、新しい instruction で続きを指定してください。切替の保存結果を確認できない場合は session を停止し、保存された ID と履歴を確認してから再開します。共有 ACP bridge には session 単位の close API がないため、切り替え前の session は bridge 自体の teardown まで残ることがあります。

`report_session_state` の最新 1 行は `~/.ensemble/sessions/github.com/<owner>/<repo>/{conductorAgentId}/session-state.yaml` に報告時刻とともに atomic rename で保存し、過去の報告も最大 50 件・ファイル全体 16 KiB まで保持します。`list_operator_sessions` と watch snapshot polling は canonical slug の保存値を読み、到達可能な harness では live 観測も使います。最新値のほか `statusLineHistory` を古い順に返します。異なる conductor agent ID は、同じ Issue の session でも別の状態として一覧に残ります。

operator-agent は profile の include と `--repo-filter` の範囲にある保存 session を起動時と30秒ごとに走査します。socket path が記録された session に `session.observe` を試し、応答があれば watch します。接続不可なら自動 watch を停止し、後の走査で再接続します。timeout や未対応は未確認として、すでに接続している自動 watch を維持します。自動 watch は process 内で管理し、手動 watch や repository watch の登録状態を変更しません。

SessionResumeStore は、conductor send / worker prompt の in-flight がある間 `harnessPhase: running`、両方が idle の状態を250ms保った後 `idle` を保存します。phase 開始は即時に flush し、idle だけ debounce します。`/close` は teardown 完了後に `close`、`/exit` は worktree cleanup 試行後に `exit`、SIGINT / SIGTERM は `abort` を最終 flush します。terminal phase は後続 flush で上書きしません。従来の `lifecycle` も移行期の読み取り互換のため書き続け、`closed` / `exited` / `interrupted` / `unknown` の値を保ちます。旧形式は `closed→close`、`exited→exit`、`interrupted→abort` と読み替えます。通常の非TTY終了は `harnessPhase` / `modifiedAt` を持たず、`lifecycle: unknown` として扱います。

`modifiedAt` は harness が SessionResumeStore を保存するたび `updatedAt` と同じ時刻へ更新します。operator 向け statusLine の `reportedAt` は別の報告時刻です。`list_operator_sessions` は watch pool の直近10秒の観測を再利用し、それ以外の socket path 記録済み run に `session.observe` を行います。接続可能は作業中を意味しません。時間切れ・未対応の `unknown` は未確認を示し、停止中を意味しません。投影では `live.checkedAt < persisted.modifiedAt` の観測を保存phaseより古いものとして扱い、coherence 判定では `unknown` 相当にします。同じ時刻か新しい観測なら現在のphaseとの整合判定に使います。`running` / `idle` の到達不能がwatch上で30秒続くと `coherence: conflict` にし、それより短い場合やlive未観測・phaseより古い場合は `insufficient_data` とします。`close` / `abort` は `resume`、`exit` は `purge` の候補ですが、自動削除はしません。terminal phaseより新しい（または同時刻の）`reachable` 観測は conflict として扱います。

`workStatus` は live `session.observe` の harness 状態から得た `working` / `waiting` / `unknown` と、出典 `uds` / `unavailable`、観測時刻 `observedAt` を示します。`workStatus` filter で同じ値を指定できます。`working` は permission 待ちとして識別されない worker の処理中 round がある状態です。`waiting` は conductor send がなく、worker が idle / sleeping または識別済み permission 待ちで、処理待ち queue がない状態です。conductor send だけでは処理中か応答待ちか分からないため `unknown` です。attach、失敗、queue は、他に処理中と判定できる worker がない場合は `unknown` とします。permission の dispatch 中と終了処理中は常に `unknown` です。worker round の失敗は通知を conductor に送信成功するまで未処理として保持し、ほかに処理中の worker がいなければ `unknown` とします。送信結果が不確定な場合や照合済み取消の場合も未処理のまま保持します。復旧送信が同じ通知を含み、完了結果が得られた場合に対象の通知を整理します。別の未処理通知は残り、送信完了だけで外部副作用の一回性は保証されません。旧 harness・接続失敗・未対応・10秒超の古い観測も `unknown` です。古い観測は出典と時刻を残します。観測時刻には UDS 問い合わせ開始時刻を使い、応答やその後の I/O の遅延によって鮮度を過大評価しません。

この判定は harness が把握する round の状態であり、進捗や健全性を保証しません。permission 以外の外部待ちや worker 内部の処理状況は観測できないため、`working` は CPU 実行中や進捗更新を意味しません。#745 の idle / stale-running 候補は別の保存 phase と statusLine の経過時間に基づく確認喚起です。`working` と stale-running 候補が同時に出ても、後者は停止を断定しません。

`list_operator_sessions` は保存済み run を1 run 1行で返し、`statusLine` / `reportedAt`、保存 phase、live connectivity と最終観測時刻をそれぞれ分けて示します。watch 観測は採用時に10秒以内か確認します。採用した質問・報告はその観測時刻とともに保持し、接続の `freshness` / `ageMs` は GitHub 情報の取得後、応答直前の `dataAsOf` で再評価します。その時点で10秒を超えた観測は `freshness: stale`、`connectivity: unknown` とし、`lastKnownConnectivity` に結果を残します。`liveConnectivity` filter も同じ判定を使います。観測自体がなければ `not_observed` です。保存済み phase は live probe に失敗しても別項目として残ります。

既存 SessionResumeStore の `updatedAt` は作成時刻ではなく flush 時刻です。その値から新着 run を推測しません。新着順は repository watch が保存する `firstObservedAt`（初めて一覧で確認した時刻）を使い、記録がまだない legacy run は時刻不明として既知時刻の後に並べます。repository watch は operator-agent の `register_repository_watch` で有効化します。登録時に存在する run はその時点で baseline 化し、それ以降を scan interval（既定30秒、5〜300秒）で検出します。登録・初回観測時刻・停止抑制状態は選択 config namespace 内の `<profile>/watch/repository-watch-state.json`（既定 config は `~/.ensemble/operator-agents/<profile>/watch/repository-watch-state.json`）に保存され、再起動後の初回 scan で停止中に追加された run も補います。重複登録は設定を更新し、既存の観測時刻を上書きしません。`unregister_repository_watch` は repository scan とその管理下の自動 session watch を止めます。明示登録した個別 session watch と別経路の live 自動発見は維持します。履歴は再登録に備えて残します。

repository watch の登録数は選択中 profile あたり最大20 repository です。登録対象は `owner/repo` 形式の個別 repository で、profile の include 設定と起動時の `--repo-filter` の両方が許可範囲を決めます。21件目以降の新規登録は「At most 20 repositories can be watched in one profile.」というエラーで拒否され、登録済み watch はそのままです。同じ repository の再登録は枠を追加消費せず、上限到達後も scan / poll 設定を更新できます。`unregister_repository_watch` で登録を解除すると枠が空きます。登録と解除は profile の保存状態に反映され、再起動時も登録済み repository 数として上限に数えます。解除後も発見履歴は再登録時の新着判定用に保持します。

この repository 登録数の上限とは別に、repository watch による自動 watch は選択中 profile 全体で最大20 run です。候補は初回観測が新しい順に選び直し、上限を外れた run は `watch.reason: auto_watch_capacity` として一覧に残します。live session の自動発見と明示 session watch はこの上限とは別です。repository watch の poll interval は既定10秒です。repository scan 失敗は `repositoryScan.status: stale` / `error: scan_failed` とし、最後に成功した時刻を保持します。初回観測時刻は作成時刻ではないため、watch が有効になる前に作成・保存された run 同士の正確な新旧は判定できません。

`openQuestionObservation` は watch pool の直近 snapshot にある未回答（`status: open`）の Open Question 件数を返します。回答済みは数えません。前回の値がある場合は `previous` と `comparedAt`、増減を `delta` に示し、回答による件数の減少も反映します。`openQuestionCount` は一覧の live 優先の件数で、`openQuestions` / `openQuestionHistory` は保存された質問一覧・履歴です。このため両者の件数は異なり得ます。`openQuestionCountSource` / `openQuestionCountObservedAt` と `openQuestionHistorySource` で出典を確認してください。statusLine も live 優先で、`hasStatusLine` は選択された値を対象とします。従来の保存値のみの意味から変わっています。PR head / 個別 CI / review decision は GitHub API の結果です。GitHub API は1ページにつき最大5つの異なる Issue へ問い合わせ、成功結果を30秒 cache します。問い合わせ中に filter の結果が変化して別の Issue がページに入った場合、その Issue は `not_checked` / `page_changed_during_lookup` です。1 Issue では最大5件の PR、各 PR は最大20件の check context です。`pullRequests.status: none` は Issue と timeline を確認でき PR reference がなかった状態、`unavailable` は repository / Issue / timeline の欠損などで確認できなかった状態です。ほかの上限超過、認証・rate limit・timeout 等も `status` / `reason` / `refreshFailure` で明示し、古い成功結果を更新失敗時に使う場合は `stale` とします。

`sort` の既定は `firstObservedAtDesc` で、`firstObservedAtAsc`、`updatedAtDesc`、`updatedAtAsc`、`reportedAtDesc`、`reportedAtAsc` も指定できます。報告時刻や初回観測時刻が不明の run は末尾に置き、Issue key と run ID を tie-breaker にします。`reportedBefore` の経過時間と全 filter は同じ `dataAsOf` を基準に評価します。`limit` は1〜50件、既定20件です。`nextCursor` は filter / sort と結び付き、次ページの境界を示します。ライブ観測や報告はページ間で変わり得るため、重複や欠落が起こり得ます。各ページの PR 情報取得は上記5 Issue上限に従います。`includeGithub: false` を指定すると GitHub API を呼ばず、PR欄は `not_requested` になります。

`list_operator_sessions` の run 行にある、ここまでで説明していない項目の意味は次のとおりです。

- **`agentId` / `lifecycle`:** `agentId` は `conductorAgentId` と同じ値で、旧形式の呼び出し元のために残しています。`lifecycle` は旧 SessionResumeStore の `closed` / `exited` / `interrupted` / `unknown` を保つ互換項目で、`harnessPhase` を持たない旧 run は `persisted.source: legacy_lifecycle` として `lifecycle` から読み替えます。`lifecycle` filter も互換用です。
- **`updatedAt` / `updatedAtMeaning`:** `updatedAtMeaning` は常に `resume_store_flush_time` で、`updatedAt` が SessionResumeStore の flush 時刻であることを示します。作成時刻や新着の判定には使いません。
- **`liveControlPathRecorded`:** SessionResumeStore に UDS の `harnessSocketPath` が記録されているかどうかだけを示す boolean です。記録があっても稼働の確認ではなく、稼働状態は `live.connectivity` で別に観測します。
- **`workers` / `configuredWorkers` / `workersWithoutSavedSession`:** `workers` は SessionResumeStore に session record がある worker 名、`configuredWorkers` は保存された profile 上の worker 構成（`name` と `kind`）です。`workersWithoutSavedSession` は構成にあって session record がない worker 名で、worker の失敗を示す証拠ではありません。
- **`watch`:** `enabled` はその run の session watch が有効かどうか、`source` は `manual`（`register_session_watch`）または `repository_auto`（repository watch の自動 watch）、無効なら `null` です。`reason` は `watching` / `auto_watch_capacity`（自動 watch の上限20 run に入らなかった）/ `suppressed`（明示停止後の再登録抑制）/ `repository_watch_stopped`（repository watch の解除後）/ `not_registered` のいずれかです。`pollIntervalMs` は有効な watch の poll 間隔、`repositoryEnabled` は repository watch の有効状態です。
- **`posture` / `coherence` / `coherenceReasons`:** `coherence` は保存 phase と live 観測の整合性で、`ok`、観測の矛盾を示す `conflict`、判断材料が足りない `insufficient_data` のいずれかです。`posture` は保存 phase と観測から導く「次に取り得る関わり方」の目安です。`running` で `reachable` なら `interact`、`idle` で `reachable` なら `watch`、`close` / `abort` で `reachable` でなければ `resume`、`exit` で `reachable` でなければ `purge` です。それ以外は `indeterminate` で、保存 phase がない run、`running` / `idle` で live 観測が `reachable` でない run（30秒継続して `unreachable` なら `conflict`、それ以外は `insufficient_data`）、終了 phase なのに `reachable` な run（`conflict`）が該当します。終了 phase で接続状態が `unknown` の run は `resume` / `purge` を返しますが `coherence` は `insufficient_data` です。`coherenceReasons` は `phase_unavailable`、`active_but_unreachable`、`active_connectivity_grace`、`live_connectivity_unknown`、`live_observation_predates_phase`、`terminal_but_live_control`、`terminal_live_connectivity_unknown` のいずれかで根拠を示します。`posture` は作業の指示ではなく、`indeterminate` を確定した作業判断として扱いません。

`--continue` は同じ Issue の `close` / `abort` を優先し、`exit` を候補から外します。優先候補がなければ `exit` 以外で `updatedAt` が最新の SessionResumeStore を選びます。これは `--resume` で exit 済み instance を明示指定する挙動は変更しません。

`tool_call` / `tool_call_update` から累積した snapshot は、SessionResumeStore とは別の `~/.ensemble/sessions/github.com/<owner>/<repo>/{conductorAgentId}.tool-calls` に保存し、`--continue` / `--resume` 後の permission brief と `get_tool_call` で再利用します。読み取りは canonical slug のみです。履歴が無い session、読めないファイル、不正な entry は履歴なしとして扱うため、tool-call 履歴の問題だけで session resume が失敗することはありません。履歴は最終更新から 30 日、最大 1,000 件かつ 8 MiB まで保持し、上限時は古い snapshot を削除します。1 件で上限を超える snapshot は保存しません。終了時に flush しますが、予期しないプロセス終了では最後の flush 以降が失われる場合があります。

履歴ファイルはローカルに平文で置かれ、path、command、tool input などを含む可能性があります。user-scoped directory は Issue / PR や終了 JSON に含めませんが、再開後に permission brief や `get_tool_call` で conductor へ渡した内容は、選択中 backend の会話に含まれる場合があります。履歴を早期削除するには `~/.ensemble/sessions/github.com/<owner>/<repo>/{conductorAgentId}.tool-calls` を削除してください。

GitHub update は conductor send が `finished` で完了した後に限って outbox から ack します。`/close` と send 完了が競合すると、send が完了しても close 中は ack せず、`--continue` 後に再配送します。ack 後に cursor を SessionResumeStore へ flush する前の crash でも重複することがあり、配送は at-least-once です。終了時の YAML / SessionResumeStore の flush は best effort で、失敗時は終了経路にかかわらず warning を表示して終了を続けます。直近の更新や Open Question が保存されず、以前の状態から再開するか、有効な SessionResumeStore がなければ再開できない場合があります。in-flight conductor send と teardown で deny した permission は保存・再開しません（[ADR 0011](adr/0011-session-sidecar-resume.md)、[ADR 0017](adr/0017-conductor-send-lifecycle-events.md)）。

### `/exit` の即時フィードバック（#170）

`/exit`（大文字小文字無視・前後空白トリム）を受け付けた直後、harness は `session.operator_exit` を **同期** emit する。

| 表示経路 | 内容 |
|----------|------|
| TTY（Ink） | 活動ログに「終了しています…」（`session.post_loop_wait` と同様 observation ラベル）。入力欄は二重 submit を防ぐため無効化 |
| 非 TTY interactive | stderr に `\n終了しています…\n`（`createObservationSink`） |

その後、worker へ `session/cancel`、明示 exit 時は fast path teardown（`waitForIdle` スキップ・並列 close）が走る。終了後、isolated worktree の cleanup を試みます。詳細は [harness-events.md](harness-events.md) の `harness.teardown`。

cleanup はセッションが使用したパスを Git の worktree 一覧で確認してから削除します。resume 時の別パスも対象です。dirty worktree のためスキップされた場合、一覧に対象がない場合、削除に失敗した場合は warning と復旧方法を表示します。cleanup の失敗はセッション結果を error にせず、CLI exit code に影響しません（[#448](https://github.com/otolab/agents-ensemble/issues/448)）。

### `/close` の即時フィードバック

`/close` を受け付けた直後は `session.operator_close` を同期 emit します。TTY の活動ログには「セッションを保存して閉じています…」と表示し、入力欄を無効化します。teardown 後に終了 JSON を出し、worktree cleanup を行わず exit code 0 でプロセスを終了します。YAML / SessionResumeStore の flush failure は warning として扱い、`/close`・`/exit`・割り込み・通常終了など、どの終了経路でも終了を続けます。`/exit` の cleanup failure を warning のみ・exit 0 とする [#448](https://github.com/otolab/agents-ensemble/issues/448) の契約とは別の条件です。

### operator-agent からの remote close / exit

operator-agent は `shutdown_issue_session` tool で `conductorAgentId` と `mode: close | exit` を指定し、稼働中 harness に終了を要求できます。専用 UDS method `operator.session.shutdown` は TTY と同じ内部経路を通ります。`close` は worktree を残して再開できる状態で終了し、`exit` は通常の teardown と isolated worktree cleanup を試みます。成功応答は要求の受付を示し、teardown 完了は示しません。

終了がすでに始まっている場合や UDS に接続できない場合は error になります。停止中 session への YAML fallback はありません。`send_operator_message({ text: "/close" })` は通常の conductor message として扱われます。終了には専用 tool を使ってください。

#### post-loop 開始直後の `/exit`（#200）

`session.post_loop_wait` の通知後も SessionDriver がイベント待機を継続する。`/close` と `/exit` は専用の終了 signal で Driver の待機を中断するため、通知と待機 API の間に終了入力が失われるレースはない。

#### teardown が長引く場合（#200）

| 段階 | 通常の挙動 | 利用者への表示 |
|------|------------|----------------|
| `/exit` / `/close` 直後 | 専用イベントで TUI は終了フィードバック・入力無効化 | 活動ログ / 入力ヒント |
| `buildResult` | 明示 `/exit` / `/close` / interrupt 時は `getUsage().cost` 取得をスキップ（SDK 応答待ちで teardown を止めない） | なし |
| `finally` teardown（停止フェーズ） | `/close` は処理中 worker prompt を cancel し、permission を deny する。復旧 bootstrap 中でない attach 済み ACP session ID / cwd を snapshot し、復旧中の置換 session は除外して以前の保存 ID を保ってから monitor を停止し、その cursor / outbox を SessionResumeStore に flush する。続いて worker と conductor を force stop する。Pi は MCP を無効にして reload し、stdio MCP child を閉じてから session を dispose する。worker ACP child は stdin EOF 後 500ms 待ち、SIGTERM 後 5s、SIGKILL 後最大 2s の回収を試みる。`/exit` は cursor を flush してから worker / conductor / monitor を停止する | `harness.teardown.phase` で段階表示。完了時 `harness.teardown`（1s 超または force 時） |
| GitHub monitor `stop`（停止フェーズ内・accepted risk） | poll 実行中に `/exit` または `/close` すると `stop()` は完了を待つ | 5s まで待ち、超過時 poll を abort。その後最大 500ms 待って teardown を続ける（#209） |
| isolated worktree 削除（停止フェーズ後） | 正常 `/exit` のみ clean worktree の削除を試みる。`/close` と Ctrl+C/SIGINT は削除しない。未コミット変更時は削除を拒否し、一時的な失敗は初回＋100ms／250ms の最大 3 回まで再試行 | `/exit` では成功時 `harness.worktree.removed`。dirty / 最終失敗時は診断と手動復旧方法を表示 |

worktree 削除の再試行は、一時的に ACP / worker の終了処理が git worktree の lock を保持しているケースを対象にした限定的な改善です。`git worktree remove --force` は使わず、dirty worktree の自動破棄や SIGINT 時の削除も行いません。全試行が失敗した場合は最後の git エラーを `harness.worktree.remove_failed` と warning の両方に残します。warning には、変更を commit または stash した後に `git worktree remove <path>` を手動実行する復旧ヒントを含めます。post-loop の worktree cleanup failure は warning として記録し、CLI exit code には影響しません。CLI は `stopReason === 'error'` の場合だけ exit 2 で終了します。

正常に `/exit` が完了すれば Pi の stdio MCP 子プロセスと worker ACP 子プロセスを停止・回収して CLI は自然終了します。サマリー表示後に Ctrl+C で終了させる回避操作は不要です。

worker ACP は stdin EOF 後 500ms の自然終了猶予を持ちます。終了しない場合は SIGTERM を送り、5 秒後も残っていれば SIGKILL で終了を求め、最大 2 秒回収を待ちます。それでも終了を確認できなければ teardown error になります。

**GitHub monitor poll ハング（accepted risk, #200）**

| 項目 | 内容 |
|------|------|
| 発生条件 | GitHub 監視が有効（デフォルト）で、GitHub API による poll が進行中に `/exit` または `/close` |
| 症状 | UI は即「終了しています…」になるが、teardown が `githubMonitor.stop()` で `pollInFlight` 待ちになりプロセスが長時間残る（5s 超は abort） |
| 回避策 | `--no-github-monitor` で監視を無効化（[cli/README.md](cli/README.md)・[harness-events.md](harness-events.md)） |
| 実装 | poll / `stop()` のタイムアウト 5s（#209）。超過時は進行中 API リクエストを abort して teardown 継続 |

自律ループ実行中の `/exit` は `shutdownSignal` abort で driver を抜ける。conductor `send` 進行中でも abort を優先し、完了待ちで固まらない（#200）。

終了 JSON はプロセス終了時のみ stdout（変更なし）。
