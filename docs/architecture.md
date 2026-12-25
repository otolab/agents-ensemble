# アーキテクチャ

> **正本:** `ensemble` の現行技術構成（operator-agent、Cursor SDK / Pi conductor + ACP worker）。利用者向け CLI の入口は [cli/README.md](cli/README.md)、設定の正本は [settings.md](settings.md) と [config.md](config.md) です。

`ensemble` の技術構成。conductor は Pi（既定）または Cursor SDK を選択し、worker は **ACP** で接続する。operator-agent は同じ埋め込み backend を使う独立プロセスで、複数の Issue session を watch pool で監督する。watch は稼働中 harness の UDS snapshot を使い、observe 不能時は SessionResumeStore と YAML に保存された情報を読む。最後の conductor 応答取得など個別の live control は稼働中 harness の UDS を直接使い、停止・接続不能時に保存 snapshot へ fallback しない。複数 worker は **conductor を中心とするスター型**で接続する。

設計の大原則（スター型・Issue 紐づけ・遷移の非機械化など）は [design.md](design.md) を正本とする。本文はプロセス分離と通信経路を記述する。

関連: CONDUCTOR_MODE（`mode-controller` の `conductor` モード）

---

## 1. 目的とスコープ

### 何をするシステムか

手順が明確な GitHub Issue を起点に、**conductor が演奏せず** worker を起動・制御し、作業を進める CLI（`ensemble`）。作業とプロセスは **1 Issue + worktree** に紐づく。

- **最小ユースケース**: `ensemble issue <url>` → worker 起動 → Issue / PR 上で作業
- **Issue 非連動**: `ensemble run [brief]` → brief またはオペレータ指示に従い、永続化は `~/.ensemble/workspaces/<slug-key>/`（GitHub monitor / Issue context なし、[ADR 0085](adr/0085-ensemble-run-workspaces-and-notes.md)）
- **backend 選択**: `conductor.backend` は `pi`（既定）または `cursor`。backend によって system prompt・認証・resume の扱いは異なるが、選択後も harness → worker ACP の経路と `ensemble issue <url>` の利用フローは共通（設計の経緯は [ADR 0025](adr/0025-conductor-agent-backend-sdk-and-pi.md) / [ADR 0075](adr/0075-pi-conductor-default-and-model-selection.md)、設定は [settings.md](settings.md)）。ADR 0025 の resume 差分拒否は現行動作と異なり、現在は差分を通知して復元を試みる。
- **スコープ**: 小さな作業単位の Issue ベースフロー
- **対象外（初期）**: 汎用タスクオーケ、IDE 内 Agent の代替

### `ensemble run` の conductor backend

`run` の既定は ADR 0075 と同じ Pi で、Cursor SDK conductor は **experimental** とする。Cursor にも共通 session の実装経路はあるが、実 Cursor SDK を使った run の Notes・MCP・再開を通常 CI で縦断検証していないため、Pi と同等の動作保証は置かない。この位置付けは conductor に限り、worker の ACP preset 選択とは独立する。

- **Notes**: workspace session は Notes tools を共通 registry に登録し、Cursor SDK の `local.customTools` に渡す。登録経路のテストはあるが、実 SDK とモデルによる Notes 操作の成功を保証するものではない。
- **MCP**: 選択された server map を Cursor SDK に渡す。接続・tool discovery・認証や利用可能な transport は SDK と各 server に依存し、run での組み合わせは通常 CI で検証していない。
- **resume**: `--continue` は workspace の最新 run を選び、現在の設定で backend の復元を試みる。保存時と backend または MCP 設定が異なる場合は通知するが、差分だけでは拒否しない。Cursor の保存 session を別 backend で復元できる保証はなく、復元失敗は失敗として扱う。Notes は workspace 単位で残るが、conductor の会話復元とは別である。

Cursor 実接続 suite は認証・ネットワーク・隔離 HOME を必要とし、通常 CI の対象外である。run 専用の実 Cursor smoke も常時実行していない（[テスト戦略](testing-strategy.md)）。Pi の compaction 設定や動作を Cursor に適用できるという保証はない。

### CONDUCTOR_MODE との関係

| CONDUCTOR_MODE | agents-ensemble |
|----------------|-----------------|
| スコアを深く理解するが演奏しない | conductor プロセスは **実作業ツールを持たない** |
| 理解・判断・指示・検証 | GitHub API / Issue / PR を読み、dispatch・エスカレーション |
| エージェントへ委任 | ACP で **独立 session** の worker |
| 結果を鵜呑みにしない | reviewer 種別の worker + Issue / PR 上の履歴 |

CONDUCTOR_MODE は **行動原則**、agents-ensemble はその **Issue フロー専用の強制版**（プロセス・権限で補強）。

---

## 2. 全体像

### 構造の前提

- **スター型** — 複数の worker が **conductor 1 点**に接続する。worker 同士は直接つながらない。
- **worker は役割を持ち自律的に動く** — 各 session は独立プロセス。Skill に沿って作業する。
- **制御は conductor** — dispatch、permission の自動許諾・拒否・エスカレーションを含め、conductor が worker をコントロールする。
- **共有は Issue / PR** — 作業報告・状態は Issue と PR に記録し、worker 間で共有される（会話履歴は使わない）。
- **作業単位は Issue（+ worktree）** — プロセス全体が 1 Issue（とその worktree）に紐づく。

```
                    worker (implementer)
                           │
                           │ ACP
                           │
    worker (reviewer) ─────┼───── conductor (Cursor SDK / Pi)
                           │         │
                           │         │ GitHub API
                           │         ▼
    worker (librarian) ────┘    Issue ◄──► PR
                                     │
                              worktree（作業ツール）
```

```
┌─────────────────────────────────────────────────────────────┐
│  ensemble CLI (packages/cli)                               │
│  ユーザー入口・引数・終了コード                               │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│  conductor (@agents-ensemble/core + Cursor SDK / Pi)           │
│  スター型の中心。長寿命 Agent 1 本                              │
│  ・Issue / PR / CI の読取（GitHub REST / GraphQL）              │
│  ・次の worker 種別の判断（LLM。ルール表は固定しない）          │
│  ・worker の dispatch・制御（種別・Skill・起動文書）            │
│  ・permission の集約（自動許諾含む）→ 必要時に人間へ            │
│  ・実作業ツールは backend 別の ConductorTool adapter で制限     │
└───────┬─────────────────┬─────────────────┬───────────────────┘
        │ spawn           │ spawn           │ spawn
        ▼                 ▼                 ▼
   worker ACP         worker ACP         worker ACP
   (implementer)      (reviewer)         (librarian) …
        │                 │                 │
        └─────────────────┴─────────────────┘
                          │ read / write
                          ▼
              Issue ◄────────────► PR
              worktree（同一 Issue に紐づく作業ツリー）
```

**worker 同士の連携は conductor 経由の dispatch と、Issue / PR 上の記録で行う。**

### Operator 層と Issue セッション

[ADR 0031](adr/0031-operator-agent-layer.md) で合意した **4 層**は次のとおり。複数 session watch と dispatch の役割対応は [ADR 0037](adr/0037-operator-agent-session-watch-and-dispatch.md)、operator-agent の会話 hold は [ADR 0038](adr/0038-operator-agent-conversation-report-hold.md) に記録する。

```
user  →  operator（ロール）  →  conductor  →  workers
```

| 単位 | 実装の置き場 | 説明 |
|------|----------------|------|
| **Issue セッション** | `ensemble issue`（`@agents-ensemble/core` harness） | 1 Issue あたり conductor + workers。スター型は [ADR 0002](adr/0002-star-topology-sdk-conductor-acp-worker.md) のまま |
| **operator ロール** | 人間（SessionView）または **operator-agent** | conductor 群の監督・エスカレーション・横断判断。**誰がロールを実行するか**が設計上の焦点 |
| **operator-agent** | `packages/operator-agent`（[#488](https://github.com/otolab/agents-ensemble/issues/488)） | operator ロールの LLM。**ACP ではなく** conductor 同型の **`ConductorAgent`**（`@cursor/sdk` または Pi）。CLI は `ensemble operator-agent`（TTY） |

**接続密度**: **user ↔ operator-agent は密**（同期対話）。**operator-agent ↔ conductor は疎**（GitHub、`~/.ensemble/sessions/github.com/<owner>/<repo>/`、session ごとの UDS control API と provider history）。UDS は Open Question の一覧・回答、watch 用 `session.observe` snapshot、明示的な `operator.message.send`、最後の成功応答、稼働中 process 内の bounded message list を提供します。watch pool は短い UDS request を定期実行し、live observation が使えないときは保存済み snapshot へ切り替えます。一方、Open Question の個別操作、operator message 送信、`get_last_conductor_message` と発言 listen は稼働中 harness へ直接接続し、停止・接続不能時に fallback しません。`get_last_conductor_message` は inbound を含まない最後の1件です。`list_conductor_messages` は provider session history から user inbound と final response の履歴を直近100件まで読み、稼働中・停止後とも使えます。Pi は active branch / assistant entry ID / harness 完了時刻、Cursor は SDK run order / run ID / 作成時刻を使います。失敗・空応答等は除外され、取得不能は error です。listen は `register_conductor_message_listen` / `unregister_conductor_message_listen` で登録し、OQ watch と独立した cursor で稼働中 UDS の新着を通知します。停止後 replay はしません。常時接続や worker への直接指示は行いません（詳細は [稼働中 harness control API reference](live-open-question-control-api.md)）。

`session.observe` は worker runtime の状態と permission registry、conductor send の有無を基にした作業状況も返す。一覧は新鮮な観測のみ `working` / `waiting` とし、それ以外は `unknown` とする。詳細な判定と限界は [operator input reference](operator-input.md) を参照する。保存 phase に基づく idle / stale-running の確認候補は別の観測である。

operator-agent の `list_operator_sessions` は保存済み SessionResumeStore と状態 YAML を読み、セッションインスタンスごとの statusLine 履歴 / lifecycle で絞り込める。さらに `persisted.harnessPhase` / `modifiedAt`、`live.connectivity`、`posture`、`coherence` を返す。一覧取得時は watch pool の直近10秒以内の観測を再利用し、それ以外の socket path 記録済み run を `session.observe` で確認する。時間切れや未対応は `live.connectivity: unknown` とし、停止中とは断定しない。`harnessSocketPath` は SessionResumeStore に記録する接続先の索引であり、値があるだけでは harness の稼働確認にならない。watch pool は `session.observe` を使い、UDS 到達不能時は Open Questions YAML / session-state YAML / SessionResumeStore から情報を読みながら、接続失敗を別の live connectivity として保持する。30 秒の継続した到達不能を確認した `running` / `idle` は coherence conflict とする。`list_live_open_questions`、`answer_live_open_question`、`send_operator_message`、`get_last_conductor_message` は同じ path を使う直接 live control であり、停止中・到達不能ならエラーを返して保存済み情報へ fallback しない。`list_conductor_messages` は provider session history を読み、stop / restart 後も直近100件を返す。発言 listen は live UDS polling のみで、保存 snapshot へ fallback しない。listen は個別に読めない oversized message を切り捨てず cursor を進めて警告し、後続の読める発言を報告する。resume 時は `harnessPhase: running` と新しい `modifiedAt` を再開処理より先に保存し、新しい socket path を記録する。

operator ロールは人間が Issue TTY / TUI で直接担う場合と、user との対話を通じて LLM の operator-agent に委ねる場合がある。watch report は質問の追加・回答・一覧消失とその観測根拠を operator-agent に渡し、状況を把握した上で operator として判断できる材料を整える。operator-agent はその状況を user に説明し、判断に必要な情報が欠ける場合は推測せず明示する。

現行の `ensemble issue` では、人間が TTY / CLI 経由で conductor を監督する（プロンプト terms の「オペレータ」）。operator-agent はその **代替・補助の実行者**として足す。Open Question の外部連携（[#481](https://github.com/otolab/agents-ensemble/issues/481)）は operator 層の入出力として扱う。

**operator-agent の設定・会話・状態**: Issue session と同じ `ConductorAgent` factory を使いますが、MCP 設定の解決経路は異なります。Issue conductor は `conductor.mcp.servers` の選択名だけを、`<repoRoot>/.agents/mcp.json` を `~/.ensemble/mcp.json` より優先して解決し、backend に渡します。選択がなければ MCP は使いません（[Conductor MCP 設定](config.md#conductor-mcp-設定mcpjson)）。一方 operator-agent は選択中 config の profile にある `mcp.servers`（未指定なら common）で選んだ名前だけを `~/.ensemble/mcp.json` から読み込みます。既定 config は `~/.ensemble/operator-agents.config.yaml`、別 config は `--config <path>` で選びます。どちらにも選択がなければ `mcp.json` 自体を読みません。起動 repository の `.agents/mcp.json` や `.ensemble/`、launch cwd は MCP の選択に影響しません（[operator-agent の MCP 選択](config.md#operator-agent-の-mcp-選択)）。そのほかの設定も operator profile から解決し、既定 config の workspace は `~/.ensemble/operator-agents/<profile>/`、別 config は canonical config path ごとの namespace に置きます。起動時に workspace root を実 path へ正規化し、read / write custom tool は path を検査します。directory 構造が変わらない通常の状態では `..`、絶対 path、realpath 解決後に root 外となる symlink path を拒否し、file size は read / write とも 1 MiB に制限します。一方、検査から path-based `open()` までに同一ユーザーの別 process が root や親 directory を差し替える TOCTOU は防止しません。この path 検査は OS-level sandbox ではなく、信頼できない同一ユーザー process と profile workspace を共有しない前提です。backend built-in coding tools は無効で、Pi の user extensions は読み込みません。generic config、team profile は参照しません。conversation record と Pi transcript は `operatorAgentId` ごとに global 保存し、起動 cwd の差だけでは再開を拒否しません。暗黙の会話選択は config namespace ごとに行い、明示 `--resume` は global ID を選べます。watch state / scheduling event / lock は config namespace、profile、canonical repository slug で分けます。明示共有した Pi root と同じ ID の同時 resume は config 別 lock の対象外です。詳細は [CLI README](cli/README.md#operator-agent) と [ADR 0090](adr/0090-operator-agent-config-identity-and-state.md)。

### レイヤー

| レイヤー | 技術 | 役割 |
|---------|------|------|
| **CLI** | Node.js (`packages/cli`) | コマンド解析、環境、終了処理 |
| **Core** | TypeScript (`packages/core`) | ACP ブリッジ、dispatch、型の共有 |
| **Operator** | `@agents-ensemble/operator-agent` | TTY 対話、operator prompt、複数 session watch pool、稼働中 UDS client、observe 不能時の保存 snapshot polling |
| **Conductor** | `@cursor/sdk` または Pi 1.x (`pi-coding-agent` / `pi-ai`) | 設定された backend による判断・dispatch 制御の主体 |
| **Worker** | `agent acp` | Skill に沿った実作業（種別ごとに起動文書・Skill が異なる） |
| **共有媒体** | GitHub Issue / PR | セッション会話に依存しない状態と履歴 |
| **手順の正本** | Skill（dispatch 先の clone / worktree 上） | worker が読む手順 |

### Conductor harness と operator-agent の対応

operator-agent は ADR 0014 の dispatch 原則を operator 側の報告に適用する。Issue harness 全体を operator-agent に依存させず、ConductorSession には UDS の小さな observation / message handler だけを置く。

| 関心 | Conductor harness（Issue session） | operator-agent（複数 session 横断） |
|------|--------------------------------------|-------------------------------------|
| 対象 | 1 Issue の worker・permission・GitHub event | watch pool に登録した複数 conductor session |
| 入力と queue | `SessionEventQueue` が `SessionEvent` を保持 | operator-agent queue が TTY user input と session / Open Question report を保持 |
| 観測入口 | worker runtime、permission pipeline、GitHub monitor | 稼働中は session UDS `session.observe`、到達不能時は Open Questions YAML・session-state YAML・SessionResumeStore に保存した情報 |
| cursor / 永続化 | session sequence、GitHub monitor cursor、SessionResumeStore | default config は `~/.ensemble/operator-agents/<profile>/watch/github.com/<owner>/<repo>/watch-state.json`、別 config は `operator-agents/.config-scopes/<config-hash>/<profile>/watch/...` に watch 設定・per-session cursor・未 dispatch report を保存。同じ config scope / profile の process は `watch-state-lock.sqlite` の SQLite transaction lock 内で最新 state を読み直し、poll / ack / 登録変更 / 保存を直列化する。lock は時間で失効せず、取得できない操作は有限 retry 後に error となり、state を更新しない。旧 user hash / slug-keyed watch data と project-local watch data は明示 migration の source で、runtime は読まない |
| 束ね dispatch | [ADR 0014](adr/0014-conductor-dispatch-batch-coalescing.md) の source key・到着順・優先度で 1 束を 1 `agent.send` | user を最優先し、同一 Issue session の watch report（Open Question / status / conductor message）を到着順に1束へまとめる。Open Question のある session を先に選び、直前 session の一回継続、その後は到着順 |
| hold | `set_dispatch_hold` が conductor 向け trigger を保留し `operator.message` を通す。閾値後の低優先度 `permission.stall` は回復通知として hold 中も届く | 会話 hold と `set_report_hold` による手動 hold の OR で自動 report を保留し、TTY user input と `operator.message.send` を通す |
| 通信方向 | harness queue から conductor へ送る | harness の UDS から operator-agent へ snapshot を報告し、逆方向の `operator.message.send` は既存 conductor queue に enqueue |
| 実行中 TTY | Issue TUI が `dispatch 保留中（N 件）` を表示 | operator-agent は hold の理由（会話 / 手動）と保留件数を表示 |

watch は既定 2000ms 間隔、`debounceMs` は既定 250ms（0〜10000ms）で監視ごとに調整できる。conductor message listen は別の既定 2000ms poll と `messageDebounceMs` 既定 10000ms（0〜120000ms）を持つ。message listen が有効な session では watch report も大きい方の debounce に合わせ、あとから観測された conductor message は同一 session の未 dispatch report の期限を quiet window の終わりへ延長する。これにより poll 間隔の異なる Open Question / status / message をまとめる機会を作る。新しい message が続く間は watch report も遅れるため、通知の速さを優先する場合は `messageDebounceMs` を短く設定する。

session ごとの UDS path が記録されているだけでは稼働中と判断せず、接続できた snapshot を live Registry observation として扱う。watch に cursor がない場合、最初の snapshot を通知なしで baseline に記録する。その後は新しく加わった `status: open` の質問に加え、既知の質問の `open → answered` と、前回 open だった ID が snapshot から消えた変化を検知する。回答済み遷移では question ID・質問・取得できた answer / assent / selectedChoice・`answeredBy`・`answeredAt` を報告する。`answeredBy: operator` は operator ロールでの記録を示すが、人間と operator-agent のどちらが操作したかまでは示さない。`answeredBy: conductor` は conductor 側の操作を示す。単に一覧から消えた場合は解決や回答者を推測せず、消失として報告する。追加・回答・消失が同じ poll で観測された場合、質問 ID 順の番号付き report とし、同じ ID の回答済み遷移を新規追加に重ねて数えない。同じ質問の後続 YAML flush は per-session cursor で重複排除する。UDS が使えない間は `open-questions.yaml` と session-state YAML を poll するため、停止中セッションの変更も次回 poll で取り込む。

Open Question / session-state / conductor-message report は、個別の report ID と到着順を保ったまま、同じ `conductorAgentId` の dispatch source にまとめる。異なる質問や実際の status 更新を捨てず、1 batch 内では種別ごとの番号付き section で内容を区別する。dispatch はその session の全 report が ready になってから行い、Open Question を含む session は他 session の通常 report より先に選ぶ。会話 hold と手動 hold は独立し、`release_reports` は手動 hold だけを解除する。両方が解除された時点で held report を到着順へ戻す。poll cursor と未 dispatch report は operator-agent state に保存する。各 state refresh と2秒間隔の pending refresh で、稼働中 peer も disk 上の未 ack report を report ID で queue と照合し、未 dispatch の重複を作らず取り込む。保存した `readyAt` で元の debounce deadline を保ち、hold 中の report は queue 内で保留する。別 process が同じ report をすでに dispatch 中なら取り消せないため、重複配送はありうる。send 後・ack 保存前の終了も含め delivery は at-least-once である（[ADR 0037](adr/0037-operator-agent-session-watch-and-dispatch.md)、[ADR 0038](adr/0038-operator-agent-conversation-report-hold.md)、[ADR 0078](adr/0078-operator-agent-session-report-coalescing.md)、[ADR 0081](adr/0081-operator-watch-pending-report-handoff.md)）。

同一 profile を複数 process が使う場合、watch state の更新は `watch-state-lock.sqlite` の SQLite transaction lock で直列化する。lock は時間で失効せず、OS suspend 中も生きた process が保持する。競合側は有限 retry 後に error となり、その回の state は変えない。watch/message poll は次周期、pending queue refresh は2秒周期で再試行する。lock 内で全 state file を読み直してから cursor と pending report を同じ更新として保存するため、stale snapshot が後勝ちして session state を上書きしない。poll 中も lock を保持し、同じ profile の別 session や別 repository の poll は直列に進む。oversized message warning は隣り合う warning 同士だけをまとめ、間に readable message や別 report がある場合は分けて表示順を保つ（[ADR 0079](adr/0079-operator-watch-state-serialization.md)、[ADR 0080](adr/0080-operator-watch-state-lock-transaction.md)、[ADR 0081](adr/0081-operator-watch-pending-report-handoff.md)）。

TTY user input が始まると自動の会話 hold が有効になり、watch polling を続けながら report dispatch を保留する。operator の応答が `finished` / `completed` で戻り、次の user input が queue に無い場合に自動解除する。連続入力が queue に残る間は hold を維持し、`/resume-watch` は会話 hold だけを手動解除する。手動 report hold と会話 hold は独立しており、いずれかが有効なら保留する。

watch pool は選択 profile の watch state だけを読みます。旧 user hash / slug-keyed watch state と project-local watch state は runtime read fallback ではありません。migration tool が Issue URL / profile を確実に特定できないものは unresolved または checksum archive として保全します。canonical state の JSON / schema が不正なら初期化は失敗し、state を空へリセットしません。手動・会話 report hold は永続化されず、再起動後はどちらも解除状態です。

watch report を含む `agent.send` は `finished` / `completed` のときだけ成功として acknowledge し、永続 pending から削除する。`cancelled`、`error`、その他完了を確認できない status では、失敗観測時に決めた絶対期限を保存し、同じ ID と frozen batch で再試行する。失敗を観測した runner と保存期限を引き継いだ再送は観測から5秒未満では行わない。保存待ちは加算せず、期限後も hold 等で遅れうる。再起動後は保存期限を使い、過ぎていれば待ち直さない。保存前 crash と期限をまだ引き継がない独立 peer はこの下限の対象外である。一方、send 完了後の ack 保存だけが失敗した場合は、完了済み turn を再送せず、同じ batch の ack を5秒間隔で最大3回 retry する。全 retry が失敗した場合は pending を保持したまま明示 error で runner を停止し、再起動時に同じ ID が再送される可能性を伝える。終了・再起動をまたぐ重複もありうるため delivery は at-least-once であり、受け手は対象 session の現在状態を確認する（設計判断は [ADR 0037](adr/0037-operator-agent-session-watch-and-dispatch.md)、[ADR 0038](adr/0038-operator-agent-conversation-report-hold.md)、[ADR 0082](adr/0082-operator-watch-acknowledgement-retry.md)）。

送信前の batch 確定と未完了 send の再送時刻保存は、workspace / watch lock を取得できなかった場合に限り、通知を出して1秒後に再試行する。保守が長引けば報告の送信も待機する。終了操作があれば待機を中断し、永続 pending は次回起動時に再投入する。lock 取得後の書き込みや解放に失敗した場合は結果が不確かなため、この自動再試行の対象にしない。未完了 send や ack 前の終了を挟む再送では、受け手が既に処理している可能性がある。

Issue harness 側では `session.observe` が全 Open Question と sequence、完了済み `report_session_state` の保存値を返す。`operator.message.send` は通常の operator message として既存 queue に入り、`{ queued: true, delivery }` は queue 受付を示す。dispatch 完了 ack ではない。`delivery` は `idle | next | interrupt` で、省略時は `next`（詳細は [Issue #525](https://github.com/otolab/agents-ensemble/issues/525)）。

Issue session の SessionResumeStore、Open Questions / session-state YAML、tool-call 履歴、Pi transcript は canonical GitHub slug（`~/.ensemble/sessions/github.com/<owner>/<repo>/`）だけを通常読み取り・保存先にします。ResumeStore は `repoRoot` の一致を条件にせず全ローカル slug を調べます。path-hash と project-local data は明示 migration の source として残り、runtime は読まず、変更・削除・rename もしません。

operator-agent の新規 state は user root 配下で管理します。global conversation record は `~/.ensemble/operator-agents/conversations/<operatorAgentId>/conversation.json`、Pi transcript は同じ ID の `pi-sessions/` に保存し、旧 record に config scope がなければ default config の record として扱います。watch state は default config なら `~/.ensemble/operator-agents/<profile>/watch/github.com/<owner>/<repo>/watch-state.json`、別 config なら canonical config path の hash を含む namespace に保存します。session list はローカルの canonical slug session だけを読み、profile `include` と `--repo-filter` で対象を絞ります。list tool は `limit` / `cursor` / `nextCursor` による pagination を提供し、GitHub API による repository 列挙は行いません。#691 の worker history や harness event projection はこの session index の対象ではありません。project `.ensemble/` には Issue 用 team profile、repo config、Pi project resources が残り、`ensemble issue --repo-root` は従来どおりです。isolated Git worktree は元 repo に登録され、`.ensemble/worktrees/issue-N` に置きます（[ADR 0044](adr/0044-user-scoped-runtime-storage.md)、[ADR 0076](adr/0076-retire-legacy-issue-session-read-fallbacks.md)）。

---

## 3. Conductor（SDK / Pi）

conductor の LLM backend は Cursor SDK と Pi 1.x (`createAgentSession`) から起動時に選択できます。既定は Pi で、Cursor SDK は config / profile で選べます。両 backend とも同じ harness / worker ACP 経路を使います。方針の記録は [ADR 0025](adr/0025-conductor-agent-backend-sdk-and-pi.md)（**proposed**）と [ADR 0075](adr/0075-pi-conductor-default-and-model-selection.md) を参照してください。

### 責務

1. **状態把握** — Issue コメント、PR、CI、ラベル等（GitHub REST / GraphQL API）
2. **遷移判断** — 次にどの worker 種別を起動するか、人間へ聞くか（**機械ルール表に固定しない**）
3. **dispatch・制御** — worker を起動し、実行中も permission 応答等で制御する（自動許諾ポリシーを含む）
4. **承認集約** — 各 worker の `session/request_permission` を conductor が受け、ポリシー or 人間へ
5. **エスカレーション** — 判断不能・マージ前等をユーザーへ（CLI 問い合わせ）

### 演奏しないことの担保

| 手段 | 内容 |
|------|------|
| `mode: "agent"` | SDK 実行モード（[adr/0006-conductor-agent-mode.md](adr/0006-conductor-agent-mode.md)）。振る舞いの正本は下記プロンプト / materials |
| `customTools` | conductor 用: `ask_human`, `answer_open_question`, `list_open_questions`, `get_open_question`, `resolve_permission`, `register_github_watch`, `unregister_github_watch`, `report_session_state`。最後の tool は 80 文字以内の状態一文と報告時刻をセッションごとの `session-state.yaml` に atomic 保存し、その場で結果も返す。worker は profile に登録され、ACP attach は eager または初回 `prompt_worker` 時 |
| プロンプト / materials | PromptModule と profile materials で指揮専任・委任方針を明示（conductor の正本） |

conductor は **理解と dispatch に専念**し、ファイル編集・テスト実行は worker の domain とする。

**agents-ensemble リポジトリに `.cursor/` は置かない。** 開発用 IDE 設定と混同し、hooks がローカル作業を阻害する。conductor / worker のツール方針はコードと起動オプションで与える。

### modular-prompt と SDK の分担

| レイヤ | 役割 |
|--------|------|
| **modular-prompt** | conductor の **system prompt 文**（persona / guidelines / materials）。`compile` → 初回または reload 時に適用 |
| **`agent.send(message)`** | 会話への **user ターン 1 本**。オペレータ発話・自律ターンの状態通知 |
| **SDK 会話** | LLM 会話履歴の正本 |

Issue session の新規起動では、Issue 本文とコメントを初回 user 入力の資料として渡す。資料は最大 60,000 Unicode code point（token 数ではない）で、本文とコメントにそれぞれ 16,000 / 36,000 の枠を設け、先頭から掲載する。コメントは総件数と完全・部分・未掲載の内訳を示し、省略部分は Issue を参照できる。コメント本文は Markdown に一度だけ載せ、YAML は metadata のみとする。Pi では役割・ルールなどの compiled prompt は native system に残し、資料と kickoff を初回 user send に渡す。Cursor SDK には native system 受け口を使わず、従来どおり役割 prompt を初回 user send に置き、その後に区切って資料を続ける。変更後に作成した session の通常 resume では資料を再投入しない。旧 session / snapshot の移行・補正は行わない。

worker（ACP）は `session/prompt` でターン更新全体を渡す。conductor（SDK）は **`send` = user 行の append** であり、毎ターン CompiledPrompt 相当を渡すモデルではない。

### SDK の使い方（想定）

```typescript
// apiKey 省略時は SDK が CURSOR_API_KEY → ~/.cursor/sdk/auth.json の順で解決
// model 省略時は resolveConductorModelId() → default（Auto）
await using conductor = await Agent.create({
  model: { id: "default" },
  mode: "agent",
  local: {
    cwd: orchestratorWorkspace,
    customTools: { ask_human, answer_open_question, list_open_questions, get_open_question, resolve_permission, register_github_watch, unregister_github_watch, report_session_state },
  },
});

// Cursor SDK 初回: modular-prompt の役割 prompt + Issue 初回資料
await conductor.send(buildConductorSessionStart(context));

// 以降: オペレータ発話は user ターンとして直接送る
await conductor.send(operatorMessage);

// 自律ターン: worker 状態など短い user 通知（設計は #28 参照）
await conductor.send(workerStatusUpdate);
```

`conductor.reasoning` は `ensemble issue` で `--reasoning` > `CONDUCTOR_REASONING` > merged config の順、operator-agent は `ENSEMBLE_OPERATOR_AGENT_REASONING` > 選択 operator profile > `common.conductor` の順に解決します。両経路とも同じ backend adapter を使います。Pi は指定値を `createAgentSession` の `thinkingLevel` として渡し、選択 model の対応 level と `thinkingLevelMap` を確認します。Google API 経由の Gemini 4 に reasoning を明示指定した場合は、ensemble の互換性ガードにより create / resume 前に失敗します。Cursor は `Cursor.models.list()` の model-specific parameter から一意に設定できる場合だけ `ModelSelection.params` に渡し、特定できなければ create / resume 前に失敗します。未指定時は backend の既定に任せます（[config.md § Conductor reasoning](config.md#conductor-reasoning)、[ADR 0049](adr/0049-conductor-reasoning-backends.md)、[ADR 0050](adr/0050-operator-agent-conductor-reasoning.md)、[ADR 0051](adr/0051-conductor-reasoning-resume-digest.md)）。

`runConductorSession` は `<repoRoot>/.agents/mcp.json` と `~/.ensemble/mcp.json` を user → project の順で解決し、`conductor.mcp.servers` で明示的に選んだ server のみを backend 中立な `mcpServers` map として conductor factory に渡す。選択がなければ MCP は使わず、未定義名はエラーとする。Cursor SDK はそれを `Agent.create` / `Agent.resume` のトップレベル inline MCP として使い、Pi は `.ensemble/pi` の `settings.json` / `auth.json` / `models.json` / `extensions/` / `skills/` / `prompts/` / `themes/` を user → project で解決したうえで、Pi 1.x の `DefaultResourceLoader` に `createMcpExtension({ loadConfig })` を登録し、`createAgentSession` へ注入する。Pi へ渡す直前に Cursor 形式の `${env:VAR}` / `${workspaceFolder}` placeholder を conductor cwd / process environment へ解決する。SessionResumeStore には選択後の canonical MCP map digest を診断情報として保存する。resume 時に digest が違っても保存時の設定へ戻さず、現在 clone の MCP config を使って復元を試みる（digest に秘密値は保存しない）。Pi の自前 MCP client / transport は持たず、接続・tool discovery・OAuth・resource tools は公式 extension に委ねる。Pi は stdio / Streamable HTTP を使え、SSE は未対応である。Pi の settings.json は `pi-headless-settings.ts` のコード正本にある対応キーだけを参照し、`.ensemble/pi` の user → project deep merge 結果をチャネル別に適用する。`SettingsManager` は in-memory で作り、Pi 標準の `<cwd>/.pi/settings.json` を読み込まない。`compaction.*` / `branchSummary.*` は create 時と resume 時に適用し、reload 後は起動時スナップショットを再適用する。reload または snapshot 復元に失敗した session は close / dispose して unusable とし、cleanup が成功した単一の元エラーはそのまま返すが、元エラーと cleanup error が併発した場合は `AggregateError.errors` に両方を含めて返す。失敗後は再利用せず resume/create する。`sessionDir` は無視し、Issue transcript は `~/.ensemble/sessions/github.com/<owner>/<repo>/pi/`、workspace transcript は `~/.ensemble/workspaces/<slug>/pi/` に保存する。再開・履歴・export は同じ確定済み transcript を参照し、legacy path-hash / project transcript は明示 migration の source とする。Pi `settings.json` の `defaultThinkingLevel` など未対応キーは無視し、明示的な conductor reasoning は `conductor.reasoning` / `--reasoning` / `CONDUCTOR_REASONING` で指定する。package・TUI など未対応キーも無視する。Pi の skills は `DefaultResourceLoader` で索引し、system prompt にカタログを載せる（`profile.conductor.piSkills`、省略時は有効）。prompts は headless user prompt の `/name args` 展開へ接続する。themes は JSON resource として解決するが、conductor に TUI renderer はないため表示へ適用しない。Pi では compiled modular prompt を native system prompt として使い、resource root の `SYSTEM.md` / `APPEND_SYSTEM.md` は読み込まない。`local.settingSources` や Pi の `.pi/mcp.json` への同期は行わず、resume 時も現在 clone の解決結果を適用する。MCP 設定は conductor 専用で、ACP worker の `session/new` には渡さない。

**Conductor backend にチャット UI はない。** CLI（TTY）では Ink TUI（`createIssueSessionTuiHost`）が非ブロッキング入力と `pane` / `stream` レイアウト表示を担い、`submitOperatorInput` 経由で `operator.message` をキューへ積む。非 TTY は `bindAsyncOperatorInput` / CLI 初回メッセージ / `ENSEMBLE_OPERATOR_MESSAGE`。ConductorSession はキューから dispatch するだけ。テストは `bindOperatorInput` にフェイクを渡す（`createTestOperatorInputBinding`）。ConductorSession がイベント列経由で backend の agent に渡す（[ADR 0008](adr/0008-human-dialogue-open-questions.md)、[ADR 0009](adr/0009-conductor-session-event-queue.md)）。**観測と表示の分離**（TUI / stdout 対話 / stderr harness / 終了 JSON）は [session-logging.md](session-logging.md)。

`stream` の settled columns shrink は端末の physical reflow と Ink の論理フレームを再同期するため、保持済み activity history を replay する recovery transaction を持つ（[ADR 0026](adr/0026-tui-stream-shrink-recovery.md)）。通常の native scrollback / `alternateScreen: false` モデルと `pane` の bounded activity window は維持する。

clone 後の初回利用では `ensemble setup` が conductor backend、Pi model、認証を user 層にまとめて用意します。以後の個別 login は選択中 backend を使い、Cursor conductor は `ensemble auth login`（`Cursor.auth.login()` 相当）、Pi conductor は `ensemble auth login --provider <id>` から Pi 1.x の `ModelRuntime` に API key または OAuth credential を保存します。Pi の project `auth.json` は読取専用の優先層で、login の書込み先は user root（`conductor.pi.agentDir` > `PI_CODING_AGENT_DIR` > 既定 `~/.ensemble/pi`）の `auth.json` です。project 層の明示的な OAuth credential は refresh 経路を持たないため実行時に拒否し、OAuth は user 層の runtime へ保存します。MCP HTTP OAuth は Pi の MCP extension が別の credential store と対話フローで管理します。`ensemble auth status` / `ensemble models list` は選択 backend の認証・モデルを表示します。Pi builtin worker は conductor と同じ user resource root の `auth.json` と Pi provider 環境変数を使います。既定 Pi root は `ENSEMBLE_USER_ROOT` ではなく HOME 基準です。旧保存先からの移行は [config.md](config.md#pi-worker-runtime) を参照してください。BYO は同梱 `@otolab/pi-acp@0.0.35-otolab.4` と PATH 上の Pi CLI（1.11.0 を検証・推奨）を使い、builtin は core wrapper から同じ fork と同梱 Pi CLI を起動します。builtin adapter の `HOME` / `USERPROFILE` と新規 transcript 保存先は実効 Pi user root 配下に置きます。同じ Issue session の resume は SessionResumeStore に記録した worker HOME を使うため、Pi resource root の設定を変更しても既存 session の map / transcript root は変わりません。Pi CLI と shell child process には利用者の home を戻し、`acp.env.HOME` / `USERPROFILE` でそちらを変更できます。builtin `session/load` が失敗したときは新規 session に切り替えず、worker failure として返して保存済み session ID を保持します。operator-agent の `common.pi.agentDir` は operator 自身の Pi resources 用で、worker storage と履歴 reader には適用しません。`ensemble auth` は選択中の conductor backend に従うため、Cursor backend では `--provider` だけで Pi login には切り替わりません。Cursor worker の ACP 認証は `agent login` を使います。

builtin Pi worker は同梱 permission 拡張を CLI の `-e` で読み込み、既定の全 tool `ask` を ACP の permission フローへ渡します。同一版の利用者側コピーとの自動 dedup は行わず、利用者のファイルを自動削除せず、同梱版を省略せず、`-ne` も付けません。2コピーによる確認の重複・command 名変更と利用者自身で重複を外す手順、policy・project trust・BYO の境界は [config.md](config.md) を参照してください。任意の異版との互換性は保証せず、拡張は sandbox ではありません（[ADR 0094](adr/0094-builtin-pi-worker-permission-extension.md)）。制限の層と承認の流れは [builtin Pi worker の動作制限](builtin-pi-worker-restrictions.md) を正本とします。

Pi builtin worker の HOME・session map・transcript は `<agentDir>/worker/<repoKey>/issue-<issueNumber>/<workerKey>/`、workspace では `<agentDir>/worker/<repoKey>/workspace/<slugKey>/<workerKey>/` に分離します。`<agentDir>` は `conductor.pi.agentDir` > `PI_CODING_AGENT_DIR` > 既定の Pi user root です。Issue 番号と workspace slug を含めることで、同じ repository の worker map read-modify-write が異なる作業単位で交差しません。worker session と各 generation は使用した絶対 HOME を SessionResumeStore に保持し、共通 reader はその root の map を読みます。旧 Store は従来の user root を使います。旧 shared map からの移行は、resume 対象の ID / cwd と transcript header を確認した一 entry だけを新 map に書き、元 map と transcript は残します。既存 map と旧 map は merge せず、既存 map に対象 session がない・identity が合わない場合は fail-closed です。同一 HOME の adapter は lock で排他し、同時起動は後続を拒否します。保存 root の移設は自動追跡しません。POSIX では wrapper が `<agentDir>/worker` と repository storage tree 内の既存 directory を `0700`、map / transcript file を `0600` にし、新規 file は `umask 077` で制限します。Windows では wrapper が同じ専用 parent と repository storage tree の DACL を現在の account SID のみに制限して読み戻し検証し、upstream が指定先内に作る file / directory にも ACL を継承させます。設定または検証に失敗した場合、builtin adapter は起動しません。対象は worker の map / transcript 保存先で、Pi settings / auth root と BYO は含みません。同じ OS account の別 process、管理者 / SYSTEM / backup privilege、ACL 非対応の storage、指定先の外への書込みや upstream による明示的な権限拡大までは防ぎません（[ADR 0070](adr/0070-issue-scoped-builtin-pi-storage.md)、[ADR 0071](adr/0071-builtin-pi-storage-windows-acl.md)、[ADR 0089](adr/0089-builtin-pi-worker-storage-root-per-session.md)）。

- **長寿命**: 1 Issue あたり 1 conductor session（`agent.send` でターンを重ねる）
- **resume**: 別プロセスから現在 clone の設定で backend 固有の `resume(conductorAgentId)` を試みる。Issue URL と canonical slug で SessionResumeStore を特定し、保存時 `repoRoot` / config digest / backend / MCP digest の差だけでは拒否しない。Pi は `conductorAgentId` を Pi session id として `~/.ensemble/sessions/github.com/<owner>/<repo>/pi/` の JSONL transcript から復元する。harness の SessionResumeStore（`~/.ensemble/sessions/github.com/<owner>/<repo>/{conductorAgentId}.json`）には profile・worker `acpSessionId`・診断用 config digest・teardown lifecycle・`harnessPhase` / `modifiedAt` を保存し、OpenQuestionRegistry の snapshot と operator status は同じ slug 配下の `{conductorAgentId}/` に保存する。ResumeStore、YAML、tool-call history、Pi transcript は canonical slug だけから読みます。resume 時は conductor 再開処理の前に `running` と新しい `modifiedAt` を保存する。YAML の質問一覧を優先し、YAML がない旧形式の session は SessionResumeStore から復元して YAML を生成する。worker の累積 tool-call snapshot は `{conductorAgentId}.tool-calls` に保存し、resume 時は stable worker name で新しい runtime `workerId` に結び直して ACP `sessionId` を保持する。tool-call history の欠損・破損は resume を妨げない。resume 時に保存済み cwd / commit / local state を現在 clone で再現できない場合は具体的に通知し、Issue worktree がなければ安全な branch/base から再生成を試みる。既存 directory / worktree / branch は変更せず、安全な復旧先がなければ理由を示して失敗する。backend restore failure は成功扱いせず、古い prompt / tool call を自動再送しない（[ADR 0011](adr/0011-session-sidecar-resume.md)、[ADR 0025](adr/0025-conductor-agent-backend-sdk-and-pi.md)、[ADR 0031](adr/0031-operator-agent-layer.md)、[ADR 0032](adr/0032-tool-call-snapshot-history.md)、[ADR 0039](adr/0039-session-resume-state-and-operator-projection.md)、[session-logging.md](session-logging.md#4-sessionresumestore-と-open-question-yaml)）。
- **legacy session data**: path-hash / project-local legacy は通常読まず、自動 promotion もしません。残る data は #698 migration tool の明示 inventory / copy で扱い、manifest で source・checksum・collision・unresolved を確認します。
- **live harness control**: `runConductorSession` はセッションごとの UDS listener を所有し、接続先の path を SessionResumeStore の `harnessSocketPath` に記録する。socket は短い owner-only runtime directory に置く。回答状態の正本は Open Questions YAML で、SessionResumeStore 内の JSON は mirror として更新する。operator message は event queue で扱い、回答 YAML には保存しない。shutdown 時は受理済み request を最大 5 秒 drain し、期限超過時は driver を abort する。API の schema、ack/error、security と運用手順は [live harness control API reference](live-open-question-control-api.md)、設計判断は [ADR 0033](adr/0033-live-open-question-control-uds.md)、[ADR 0035](adr/0035-open-question-shutdown-commit-order.md)、[ADR 0036](adr/0036-live-open-question-answer-contract.md) を参照。
- **ripgrep**: local agent の ignore scan 用。`ConductorAgent` 起動前に `ensureCursorSdkRipgrepPath()` が `@cursor/sdk-<platform>-<arch>/bin/rg` または PATH の `rg` を `CURSOR_RIPGREP_PATH` に設定する（[#43](https://github.com/otolab/agents-ensemble/issues/43)）。設定の利用者向け入口は [settings.md](settings.md) のランタイム設定を参照してください。
- **proxy**: `ConductorAgent` 起動前に `ensureCursorSdkProxy()` が Cursor の `settings.json` を読み、フラット形式の `http.proxy` / `http.noProxy` を `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` へ不足分だけ反映する。ネスト形式も互換入力として扱うが、両方に同じ設定がある場合はフラット形式を優先する。解決順は既存の環境変数 → Cursor settings → 未設定で、標準パスは macOS / Linux / Windows ごとに異なる。`cursor.general.disableHttp2: true` は SDK の `local.useHttp1ForAgent: true` に変換する。`http.proxyStrictSSL` と `http.proxySupport: "override"` は SDK に対応する公開設定がなく未対応。設定の利用者向け入口は [settings.md](settings.md) のランタイム設定を参照してください。

### conductor が読む入力

| 入力 | 必須 | 説明 |
|------|------|------|
| Issue / PR | ○ | 事実・履歴の正本 |
| 作業 Skill | ○ | worker が実行する手順（参照用に conductor も知る） |
| 作業基準文書 | 任意 | フロー / Issue ごとの自然言語メモ（形式固定しない） |
| `SCORE_*.md` 等 | 任意 | conductor の理解メモ（CONDUCTOR_MODE の SCORE 相当） |

**WORKFLOW ファイルのスキーマは固定しない**（[design.md](design.md)）。状態は Issue / PR と conductor の判断材料に分散する。

---

## 4. Worker（ACP）

conductor が制御する実行単位。**種別（kind）** によって読む Skill と起動時のシステムプロンプトが変わる。各 worker は **独立 session で自律的に** Skill に沿って動く。team profile（`profiles/`）が種別ごとの定義を返す。

| 種別（例） | 役割の例 |
|-----------|---------|
| **implementer** | 実装・Issue 更新・PR・対応 |
| **reviewer** | 独立検証（コンテキスト 0） |
| **librarian** | ドキュメント整備・所在調査 |

種別は固定列挙にしない。プロファイルが **Skill 名** と **worker 用システムプロンプト（起動文書）** を conductor に渡し、dispatch 時に worker へ与える。

### なぜ ACP か

| 要件 | SDK サブ | ACP（タスク単位 spawn） |
|------|---------|-------------------------|
| 親会話からの分離 | 弱い | **session 独立** |
| Skill 追加直後の反映 | `reload` + 再 spawn | **新プロセスで再発見** |
| permission の仲介 | ほぼ不可 | **conductor がクライアント** |
| reviewer のコンテキスト 0 | 難しい | 新 session + 種別用起動文書のみ |

### 起動パターン

`session.lazyWorkers`（既定 `false`）で attach 時期を選ぶ。どちらの設定でも profile worker はセッション開始時に登録され、worktree は harness が解決する。

- **eager（既定）**: セッション開始時に各 worker について ACP process を spawn し、attach / init prompt を実行する。
- **lazy**: profile 名と kind を登録し、初期状態を `sleeping` とする。対象への通常の初回 `prompt_worker` が ACP attach / init prompt を始め、その init prompt が終わってから元の instruction を別の `session/prompt` ラウンドとして送る。専用 wake 操作はない。

実際の attach 時:

1. `spawn(command, args, { cwd, env, ... })` — **ツール・環境は起動オプションで明示**（既定は `agent acp` = preset `cursor`）
2. JSON-RPC: `initialize` → `authenticate` → `session/new`（または SessionResumeStore に記録された ACP session ID を使う `session/load`）
3. `session/prompt` に **種別用起動プロンプト** + Skill 名 / Issue URL（resume では resume prompt）
4. `session/update` を conductor が購読（進捗）
5. `session/request_permission` → conductor が応答
6. init 完了後は ACP session を保持し、後続 `prompt_worker` を同じ session に送る。終了時に bridge を閉じる。

catalog による model / reasoning / Cursor fast 指定では、harness は `session/new` / `session/load` の後、最初の prompt より前に preset ごとの対応経路を使う。`claude` / `pi` の ACP option は候補と Agent が返す `currentValue` を確認するが、これは backend が実際に使う model の attestation ではない。Cursor の model-only 経路では、解決した model ID を公式 CLI option `--model` にそのまま渡し、この受け渡しを ensemble の契約とする。Cursor 内部の runtime model の attestation は取得せず、model-only 指定の条件にも含めない。別 field の `reasoning` / `cursorFast` は spawn 前に失敗させ、model ID 内の suffix の実際の扱いを保証しない。resume state には model / reasoning / 明示した Cursor fast 値と秘密値を含まない spawn fingerprint を保存する。model metadata の差は resume 拒否に使わない。resume 時の `session/load` 失敗は preset / runtime ごとに扱う。builtin Pi では upstream の worker 専用 session map を `session/list` から復元できる保証がないため、新しい session へ切り替えず attach を失敗させ、保存済み ID を保つ（[ADR 0068](adr/0068-builtin-pi-home-and-resume-safety.md)）。それ以外の通常の load failure は `session/new` と bootstrap prompt に切り替える。一方、model / reasoning 等の ACP config-option 検証・適用エラーは attach を失敗させ、新しい session への fallback では隠さない（[ADR 0055](adr/0055-cursor-model-only-cli-contract.md)）。

通常の `session/load` 失敗（builtin Pi を除く）や特定の履歴読取エラーでは、新 session を bootstrap し、旧 ID・新 ID・理由・時刻・当時の参照情報を新しい current ID と同じ SessionResumeStore snapshot に保存してから切り替える。

`restart_worker` は idle または、再開対象の ACP session ID が確定している failed worker の ACP process を閉じ、SessionResumeStore の current ID だけを strict に `session/load` する。conductor が Store の current ID を restart 対象として runtime に渡し、runtime が保持する ID はその一致確認に使う。不一致ならどちらも選ばず restart を拒否する。Store に current ID がない場合も、runtime の失敗候補 ID や `generations` / `workerFailures` に残る過去 ID へ fallback しない。旧 bridge の close が完了し、管理対象の ACP 直下 process の終了を確認してから新 process を起動する。`session/load` が失敗しても `session/new` へ進まず、worker は failed のまま current ID と保存済み接続情報を保つため、`restart_worker` を再試行できる。processing、attaching、queue が残る状態、sleeping、ID 不明、process 終了を確認できない状態は拒否する。再起動中は新しい指示を受け付けない。成功時は同じ ID のまま cwd / spawn 情報を SessionResumeStore に反映し、session generation は増やさない。初回 lazy attach でも、init prompt より先に session ID を保存する。

worker ごとに、SessionResumeStore の `workers[name].acpSessionId` が現在の restart 対象です。`generations`（#849）は保存まで完了した session 切替の旧 ID と次の ID を記録し、`reason` はその成功した切替の理由を示します。トップレベルの `workerFailures[name]` は失敗した試行ごとに、関与した ID・確認できた場合の失敗時点の restart 対象・段階・エラー理由・時刻を記録します。同じ ID が両方に現れる場合も、それぞれ「成功した切替」と「失敗した試行」の記録です。初回 attach で current ID がない場合も、失敗履歴を current session entry から分けることで、候補 ID と理由を trace-only で保存できます。失敗した候補 ID は current を置き換えません。これにより、複数回の再作成失敗を経て新 ID へ切り替えても、成功済み世代と失敗候補の両方を追跡できます。通常の prompt round の失敗も `scope: round` として Store とログに残しますが、worker 自体の failed 状態や worker failure count には含めません。

成功した再作成では、新しい current ID、旧 ID からの generation、既存の failure history を含む一つの SessionResumeStore snapshot を保存してから runtime を切り替えます。失敗した試行の記録は current / generation を変えずに追記されます。Store は一時ファイルから rename して更新するため、保存エラー後に読み直せるのは更新前の snapshot または更新後の snapshot です。エラーが rename の前か後か分からない場合、どちらが残ったかを実行中の処理から断定せず、後続の上書きを止めます。再作成 snapshot の保存結果が不明な場合は、failure event / log に候補 ID を残しても、旧 ID を確定済み `restartSessionId` としては出しません。failure history の保存も確定した扱いにせず、同じ process の restart / recreate は既存 guard で拒否します。新しい process では読み直した snapshot の current のみを restart 根拠にします。`ensemble session list` は SessionResumeStore に保存された worker failure history の最新記録を要約し、current ID と失敗記録の ACP ID / 失敗時 restart 対象 ID を分けて表示します。`ensemble session show` は保存 snapshot の current ID と全履歴を表示し、SessionLogger にだけ残った失敗イベントを永続済み履歴としては表示しません。

`session/new` が session ID を返した後に ACP config option の検証・適用が失敗した場合、その ID は failure history に記録します。確定済み current がない初回 attach では trace-only entry とし、候補 ID を current / restart 対象へ昇格させません。`onWorkerSessionAttached` の Store 保存が失敗した場合も、failure event / log には候補 ID を `acpSessionId` として残しますが、保存結果が不明なため `restartSessionId` は付けず、failure history を Store に記録済みとは扱いません。その process では `restart_worker` / `recreate_worker` と後続の上書きを止めます。次の process が Store を読み直した後は、その snapshot にある current ID のみを restart 根拠にします。`restart_worker` は確定済み current がない場合に拒否し、`recreate_worker` も候補 ID を旧 ID として暗黙に選びません。fake ACP provider では、発行された ID を次の process の `session/load` に渡せることを確認していますが、実 provider が失敗後の session を保持し、再 load できるかは保証しません。Store の保存失敗と警告は SessionLog sink へ best effort で出します。SessionLogEvent 自体も永続化保証ではなく、sink が保存しない限りプロセス終了後には残りません。

ACP process の停止確認は直下の child process までに限る。harness は stdin EOF を送り、終了を待ち、必要ならその child に SIGTERM、SIGKILL を送り、OS から exit を観測してから戻る。spawn 時に独立 process group を作らないため、adapter が起動した MCP server や tool subprocess などの子孫 process の終了は確認せず、停止も保証しない。子孫 process の残留と繰り返し再起動時の増加リスクは [Issue #802](https://github.com/otolab/agents-ensemble/issues/802) の対象であり、`restart_worker` を成功しても解消したとは扱わない。

`recreate_worker` は idle または failed worker を別の新 session として明示的に作り直す。旧会話は引き継がれないため、worker は Notes / Issue、作業ディレクトリ、open questions と中断操作の副作用を確認し、不足時は停止して conductor に報告する。旧指示は再送せず、復旧中に待機した指示も破棄して通知する。初期化・保存失敗や shutdown では未確定の候補を公開しない。session ID の切替保存結果が不明な場合は後続 flush を止め、保存状態を確認してから再開する。builtin Pi の予期しない `session/load` 失敗は ADR 0068 に従って新 session を自動作成しない。

lazy mode の初回 instruction は init prompt と別ラウンドにする。これにより `source: harness` の init と `source: conductor` の指示が区別され、各 `worker.round` と prompt lifecycle event の対称性を維持する。初回 instruction は init / permission 待ちの間 runtime queue に保持する。

`list_workers` / `get_worker_status` は登録済み worker 全員を返し、runtime state `sleeping` は未 attach、`idle` は attach 済みで prompt を実行していない状態を表す。TUI は `sleep` / `idle` と表示を分ける。resume は SessionResumeStore の attach policy を復元し、ACP session ID を持つ worker だけを先に `session/load` する。未使用 worker は sleeping のまま。旧 SessionResumeStore に policy がない場合は eager とする。

worker は **agents-ensemble の `.cursor/` を読まない**。Skill 名と起動文書は conductor が与え、手順の正本は dispatch 先の worktree（`cwd`）上の Skill ファイルとする。

| 種別 | Issue worktree | ACP cwd（`workers[].workspace`） | 備考 |
|------|----------------|----------------------------------|------|
| **implementer** | 作成・共有（規約） | 省略時は Issue worktree | 実装作業の主役 |
| **reviewer** | 既存に参加 | 省略時は Issue worktree | レビュー Skill |
| **librarian** | Issue worktree（正本は Issue） | 別 repo を指定可 | ドキュメント整備等 |

起動プロンプトのパターン例は [prompts/worker-bootstrap.md](prompts/worker-bootstrap.md)。**どの種別をいつ dispatch するか、どの Skill・起動文書を渡すかはプロファイルが決める。** profile の `workers[].workspace` で worker ごとに ACP cwd を上書きできる（[elements.md](elements.md)）。

### 一回限りの secret を target process に渡す

`ensemble secret exec --label <表示名> --env <ENV> -- <command> [args...]` は worker の Bash から呼び出し、harness が作る一時 Unix socket 上で値を待ちます。operator はログの request metadata を確認してから、別の operator terminal で credential source の stdin を `ensemble secret push <socket> <request-id>` へ接続します。push CLI は TTY で同じ metadata を表示し、明示的な `y` の後にだけ stdin を読みます。受理した byte 列は helper process を経由し、指定 env 名を追加した target child だけに渡します。Bash output へ値を返す経路はありません。

harness は macOS / Linux 上の既知 builtin ACP preset（Cursor / Claude / Codex / Pi）の process environment に absolute Node / CLI path と per-worker token を渡します。ACP 接続後の各 Bash spawn に共通して割り込む API はなく、secret 値は worker process の environment へは置きません。backend adapter から coding CLI への起動経路と helper environment の扱いは次のとおりです。

| preset / adapter | ACP → coding CLI の起動経路 | Bash までの確認 |
|------------------|----------------------------|-----------------|
| Cursor `agent acp` | harness が外部 CLI を `spawn(command, args, { cwd, env })` で起動。[公式 ACP docs](https://cursor.com/docs/cli/acp) は stdio の ACP server として起動することを説明しています | Shell tool が任意の parent environment を保持する契約は公開 docs で確認できません。helper が `ENSEMBLE_SECRET_ACTIVE` を受け取れない場合、target 起動前に「unavailable」で失敗します |
| Claude `@agentclientprotocol/claude-agent-acp@0.70.0` | adapter が Claude CLI を `spawn(..., { stdio: 'inherit' })` し、Node の既定どおり親 `process.env` を継承 | Bash child 内で marker が欠ければ target 起動前に失敗します |
| Codex `@agentclientprotocol/codex-acp@2.12.0` | adapter が Codex CLI を `spawn(..., { env: process.env })` で起動 | Bash child 内で marker が欠ければ target 起動前に失敗します |
| Pi BYO / builtin `@otolab/pi-acp@0.0.35-otolab.4` | どちらの `PiRpcProcess.spawn` も Pi CLI に `env: process.env` を設定 | Pi の Bash tool child 内で marker が欠ければ target 起動前に失敗します |

Claude / Codex / Pi の確認は現在 lock されている adapter package の起動コードに基づき、live backend を使った end-to-end 実行ではありません。Cursor は外部 `agent acp` CLI の内部動作に依存します。custom ACP、Windows、他 OS は対象外で、CLI から直接 Bash に使える機能ではありません。全 preset で helper 自身が必要な環境値を検査し、欠けていれば target は spawn しません。詳細な利用手順、方式比較、脅威モデル、残余リスクは [CLI の secret exec](cli/README.md#worker-の-bash-command-に一度だけ-secret-を渡す) を参照してください。

### Worker の前提

profile の worker modelTag は `high` / `default` / `low` / `lite` の推奨 tier 名のほか、空文字・空白のみを含む任意の文字列を受け付ける。tag は trim せずそのまま照合する。`default` 以外の未登録 tag は harness warning を出して `default` mapping を試し、そこにも mapping がなければ model を注入せず ACP preset の既定に委ねる。worker が `modelTag` を省略した場合は暗黙の `default` から warning なしで preset 既定を使う。`modelTag: default` を明示して mapping がない場合は warning を出して preset 既定を使う。`lite` は team tier 名で、Cursor ACP fast mode の `cursorFast` とは別概念である。

- **自律実行** — session 内では Skill に沿って自走する。worker 同士は直接通信しない
- **Issue / PR に報告** — 作業報告・状態は Issue コメント / PR に書き、他 worker が読む
- **Issue worktree に紐づく** — implementer は worktree を作成し、**未指定 worker** は同じ Issue worktree を ACP cwd として共有する（規約）
- **per-worker ACP cwd** — profile の `workers[].workspace` で worker ごとに ACP の cwd を上書き可能（Issue worktree とは別。外部 repo では isolated worktree を自動作成しない）。`run --worktree isolated` では、この上書きを拒否する
- **worker ACP spawn** — preset / runtime / env / model ID・reasoning と tag mapping の正本は ensemble config の `acp.defaultPreset` / `acp.pi.runtime` / `acp.env` / `acp.models` / `acp.tags`。team profile は `workers[].modelTag` で worker ごとの tag を選び、空文字・空白のみを含む任意の文字列も使える。未登録 tag の warning と fallback は [config.md](config.md) に従う。worker 名・kind ごとの model 表や profile への preset / env / model ID 直書きは行わない。config digest と spawn fingerprint は保存時の設定を説明する診断情報であり、差だけを理由に resume を拒否しない。resume では現在 clone の preset / runtime / env / model・reasoning / tag mapping と profile を使い、現在の設定で `session/load` を試みる。load failure は worker / runtime の recovery policy に従って通知し、復元できなかった古い instruction を自動再送しない。builtin Pi で upstream の worker 専用 session map を復元できない場合は attach を失敗させ、保存済み ID を保つ（[ADR 0068](adr/0068-builtin-pi-home-and-resume-safety.md)）。config-option の検証・適用エラーも attach failure とし、新しい session への fallback では隠さない（[ADR 0055](adr/0055-cursor-model-only-cli-contract.md)）。preset 解決・runtime・resume の詳細は [config.md](config.md)、[settings.md](settings.md)、[ADR 0019](adr/0019-worker-acp-cli-presets.md)、[ADR 0045](adr/0045-worker-acp-model-tags.md)、[ADR 0047](adr/0047-worker-acp-model-reasoning.md)、[ADR 0048](adr/0048-session-resume-feasibility-config-digest.md)、[ADR 0052](adr/0052-acp-model-injection-by-preset.md)、[ADR 0053](adr/0053-worker-acp-cursor-fast-option.md)、[ADR 0054](adr/0054-cursor-acp-runtime-verification.md)、[ADR 0062](adr/0062-worker-acp-model-tags.md)、[ADR 0063](adr/0063-explicit-default-model-tag-warning.md)、[ADR 0064](adr/0064-worker-model-tags-allow-empty-strings.md)、[ADR 0067](adr/0067-pi-acp-upstream-package-wrapper.md)、[ADR 0068](adr/0068-builtin-pi-home-and-resume-safety.md)、[ADR 0069](adr/0069-pi-acp-version-split-for-byo-compatibility.md)、[ADR 0093](adr/0093-pi-acp-usage-and-byo-cli-upgrade.md)、[ADR 0070](adr/0070-issue-scoped-builtin-pi-storage.md) を参照。
- **worktree のライフサイクル** — isolated モードではセッション開始時に `.ensemble/worktrees/issue-N` を作成（既存なら再利用）。TTY + post-loop の `/exit` 正常終了時は、セッションが使用したパスを Git の worktree 一覧で確認して cleanup を試みる。対象が一覧にない場合は警告し、未コミット変更がある場合は削除を拒否する。`/close` は attach 済み worker ACP session ID / cwd を runtime から snapshot し、初回 prompt が完了イベントを出す前でも SessionResumeStore に再開情報を残す。ただし復旧 bootstrap 中の置換 session は初期化未完了のため snapshot から除外し、以前の保存 ID を維持する。monitor の pending outbox を含む SessionResumeStore を best effort で flush してから worker / conductor を force teardown し、usage cost collection を待たずに TTY プロセスを正常終了（exit 0）する。worktree cleanup は行わず、同じ Issue の `--continue` は Issue URL を基準に現在 clone の worktree を探す。対象 worktree がない場合は警告して安全な branch/base から再生成を試みる。使用中 branch や占有 path を変更せず、安全な復旧先がなければ理由を示して失敗する（[ADR 0030](adr/0030-tty-close-lifecycle.md)）。`in-repo` では削除しない。ローカルブランチ `ensemble/issue-N` は残す
  core の公開 API `removeWorkerWorktree(repoRoot, issue)` は Issue の既定パスを対象とする。第 2 引数にパスを渡した場合はそのパスだけを対象とし、いずれも Git の worktree 一覧との照合後に削除する。
- **run の worktree** — 新規 run の既定は `in-repo`。`--worktree isolated` では workspace に保存した repo・path・branch と Git 登録を照合し、全 worker が同じ worktree を使う。対応情報の保存失敗は起動失敗とし、作成済み worktree を残す。これと別に、worker 起動・conductor driver 開始前に mode を含む初回 session store snapshot の保存を必須とし、失敗時は worktree と対応情報を保持して起動を中止する。開始後の通常の session store flush は best effort で、必須の更新には個別の失敗処理がある。再開は保存モードを引き継ぎ、照合できなければ別名で作り直さず失敗する。終了時は変更の有無にかかわらず自動削除しない。rename 後も保存した旧 path・branch を使う（[ADR 0106](adr/0106-run-isolated-worktree.md)）
- **新規 worktree のベース** — Issue と run は共通の解決処理を使い、可能なら `git fetch` 後の `origin` 既定 branch から新規 branch を切る。remote なし・fetch 失敗時はローカル HEAD にフォールバックする。再利用・再開時には fetch しない
- 手順は **Skill が正本**（`SKILL.md`、必要なら `CASE_STUDIES.md`）— worktree の `cwd` から解決
- ツール可否・MCP 等は **`spawn` / `session/new` のオプションで明示**
- description 本文は checkbox の check 以外は基本触らない

---

## 5. 承認フロー・worker 制御・オペレータ対話

### 双方向フロー（常駐 worker・数往復）

[ADR 0012](adr/0012-conductor-worker-prompt-roundtrip.md) を参照。

```
セッション開始 ──登録──► worker roster ──lazyWorkers=true──► sleeping（ACP 未起動）
eager または初回 prompt_worker ──attach / init──► worker 常駐（agent acp プロセス + ACP session）
conductor ──prompt_worker──► WorkerOutboundQueue ──sendWorkerMessage──► 初回は attach / init 後に instruction、以降 session/prompt
conductor ──list_workers / get_worker_status──► WorkerRuntime（読み取り専用・イベント列に積まない）
conductor ──register/unregister_github_watch──► GitHubMonitor cursor（明示 PR watch）──► 即時 bootstrap poll（register 時）
conductor ──get_session_usage / get_usage──────► SessionUsageTracker（読み取り専用・イベント列に積まない）
worker    ──permission──────► ConductorInbox ──► SessionEventQueue ──► agent.send
worker    ──Issue / PR 報告──► （非同期正本。harness 非経由）
worker    ──ラウンド終了──────► worker.completed ──► SessionEventQueue ──► agent.send
ensemble 終了 ──stop────────► 全 worker bridge close
```

- GitHub monitor は Search で後から初めて見つけた PR にも CI bootstrap を適用する。CI は GraphQL の CheckRun `checkSuite.commit.oid` / StatusContext `commit.oid` を使って check を commit SHA ごとに集約し、SessionResumeStore の `lastAggregateBySha[sha]` に `running` / `failed` / `completed` を保存する。集約状態が変わったときだけ既存 kind `ci.completed` を通知し、SHA を解決できない check は除外する。status poll が失敗した場合は `ciBootstrapPending` を保存し、次回の成功まで初期化を完了扱いにしない
- **常駐** = ensemble 中 `agent acp` プロセスを殺さない（attach / init prompt 後も bridge 保持）。
- **sendWorkerMessage** = 既存 session への `session/prompt`（dispatch ではない）。
- **worker 登録と attach** = profile worker 名はセッション開始時にすべて登録される。`session.lazyWorkers: true` のとき sleeping worker への通常の初回 `prompt_worker` が attach / init を起動し、init 後に instruction を送る。起動済み worker はセッション終了まで常駐する。
- **`list_workers` / `get_worker_status`** = harness 上の worker 状態照会（読み取り専用）。`prompt_worker` は作業指示専用。オペレータの状態質問には状態照会ツールを使い、Issue / PR を読まず tool 結果で答える。返却は YAML。セッションイベント列には積まない（[Issue #70](https://github.com/otolab/agents-ensemble/issues/70)）。
- **`get_session_usage` / `get_usage`** = harness が蓄積した LLM トークン使用量照会（読み取り専用）。conductor 各 backend の agent send、worker 各 prompt は usage（無い場合は prompt/response から推定、`source: estimated`）を使う。コンテキスト上限は SDK 1.0.27 時点で取得不可のため既定は `limit: null`（[Issue #102](https://github.com/otolab/agents-ensemble/issues/102)）。返却は YAML。イベント列には積まない。
- 同一 worker は ACP 制約により prompt **直列**（per-worker キュー）。worker 間は並行可。
- **`worker.completed` は 1 ラウンドの終了**。進捗の正本は Issue / PR。

### permission（conductor 制御）

```
worker (ACP)                    conductor (Cursor SDK / Pi)  オペレータ
     │                               │                          │
     │ session/request_permission    │                          │
     │ ─────────────────────────────>│  段1: policy 自明 allow/deny → 即応答
     │                               │  段2: pending → イベント列 + resolve_permission
     │                               │  段3: 要確認 → ask_human（登録のみ・非ブロック）
     │                               │         OpenQuestionRegistry に enqueue
     │                               │  operator.message（任意タイミング）◄──────│
     │                               │  （選択中への回答 or 自由チャット）          │
     │                               │  answer_open_question（チャット済み代行記録）│
     │                               │  resolve_permission                      │
     │ permission response           │                          │
     │ <─────────────────────────────│                          │
```

- **worker → ユーザー直結はしない**。人間への出口は conductor 経由のみ（[ADR 0007](adr/0007-permission-pipeline.md)、pending 通知は [ADR 0010](adr/0010-permission-pending-event-delivery.md)）。ACP request には提示済み `optionId` または明示的な cancelled を返す。未知・曖昧な候補から架空の ID は作らない。
- **段1 自明許可** — `PermissionPipeline` + policy（read-only allowlist 等）
- **段2 conductor** — 非自明は pending。`resolve_permission` で選択肢の `optionId` を直接指定するか、意味が一意な場合は allow/deny、または cancelled を指定する。未知 ID・曖昧な判断はエラーになり、pending は再回答できる。**init prompt ラウンド中も同様**（[ADR 0016](adr/0016-bootstrap-permission-conductor-wait.md)）
- **段3 human** — conductor が `ask_human` で **質問を登録**（非ブロッキング）。オペレータ回答は **別ターンのチャット入力**（[ADR 0008](adr/0008-human-dialogue-open-questions.md)）
- builtin Pi 拡張の既知 select は固定版の確認文と選択肢の組で判別し、`Yes` / `No` または `Allow once` / `Deny` を allow/deny に対応させる。未知の確認は名前を推測せず conductor が選ぶ。識別された pi-permission-system の `No, provide reason` は選べない。原本は内部に保持し、conductor 向け raw は選択肢を除外した表示と明示する。sandbox の `Deny` は選択可能だが、後続の理由入力は pi-acp 未対応である。
- セッション許可の後、固定版の subagent 範囲確認と判別できた場合は狭い subagent 側を選ぶ。sandbox の `Allow once` による directory grant は現在のリクエストが終わるまで有効。これらは broker の回答仕様であり、層間の承認権限や優先順位を定めるものではない。
- 並列 worker 時は request id / workerId で correlation
- conductor は harness 状態を **ポーリング待機してはならない**（外部 `Await` 等）。変化は `SessionEventQueue` のみが通知する（[ADR 0016](adr/0016-bootstrap-permission-conductor-wait.md)）。worker prompt ライフサイクルは [harness-events.md](harness-events.md) §2.2（#133: bootstrap 廃止・`source` 統一）

### オペレータ対話（watch、open question、メッセージ）

Issue session 内で worker に指示し、ユーザへ結果を返す agent は引き続き **conductor**。operator-agent は稼働中 harness の session UDS を介して Open Question の一覧取得・回答、watch 用 snapshot の取得、明示的な outbound `operator.message.send` の送信、最後の conductor 成功応答の読み取り、専用 method `operator.session.shutdown` による remote close / exit を行う。停止後の一覧では `issueUrl` と `conductorAgentId` で run を絞り込み、保存済み Open Questions YAML の全履歴と worker transcript も確認できる。worker transcript は保存された ACP session ID / cwd を使って読む。watch pool は `session.observe` が使えないと保存済み YAML / SessionResumeStore の情報を読むが、最後の応答取得や shutdown など個別の live control は停止・接続不能時にエラーとなり、保存済み情報へ fallback しない。Open Question 回答は回答 API で記録し、通常 message は回答から独立した既存 operator message queue に入り、operator-agent が worker を直接 dispatch することはない。

同じ Issue に複数 run がある場合、一覧で各 `conductorAgentId` を見て対象を選び、履歴照会にはその ID を指定する。worker prompt lifecycle telemetry と `worker.failed` event は SessionLogger の sink に best effort で出力されますが、event 自体は SessionResumeStore に保存されず、sink による永続化も保証されません。一方、失敗試行の詳細履歴は SessionResumeStore の `workerFailures[name]` に別途保存され、`ensemble session show` から確認できます。終了 JSON の `workerFailureCount` は集計件数のみで、worker 名や理由は含みません。Store の保存結果が不確かな経路では新しい failure history の永続化を保証できず、event / log も best effort の記録にとどまります。`session show` は読み込んだ Store snapshot を示すため、session record や transcript の欠如だけを失敗の証拠にしてはいけません。

operator-agent は `register_repository_watch` で完全一致の `owner/repo` を登録すると、既存 run を baseline として記録し、以後の run を定期発見して自動 watch します。発見時刻は profile の `repository-watch-state.json` に保持され、再起動後の scan でも引き継がれます。`SessionResumeStore.updatedAt` は flush 時刻であり、新着順には使いません。repository watch による自動 watch は profile 全体で最大20 run です。live session の自動発見による watch と個別の手動 watch はそれぞれ別枠です。設計履歴は [ADR 0083](adr/0083-operator-agent-session-report-scheduling.md) を参照し、現行の動作はこの文書と参照先に従います。`list_operator_sessions` は既定で1 run 1行、指定時は Issue ごとに run をまとめ、保存 phase と live connectivity / 観測時刻、statusLine / 報告時刻、未回答 Open Question 件数と比較時刻、GitHub API 由来の PR head / 個別 CI / review decision を区別して返します。GitHub 情報は1ページ最大5 Issueへ問い合わせ、30秒 cache します。scan・live probe・GitHub API の未知、stale、失敗はそれぞれ別の status で示します。運用契約と page/filter は [operator input reference](operator-input.md)、watch state と観測項目は [live control API reference](live-open-question-control-api.md) を参照してください。

| レイヤ | 役割 |
|--------|------|
| **modular-prompt** | system prompt 文（指揮方針・materials） |
| **オペレータメッセージ** | `agent.send` の user ターン（CLI TTY / CLI 初回引数 / `ENSEMBLE_OPERATOR_MESSAGE` / operator-agent UDS） |
| **OpenQuestionRegistry** | TODO リスト（`inq-N`）。tool で読む |
| **UDS control API** | Open Question の一覧・回答、watch 用 `session.observe` snapshot、`operator.message.send`、`operator.session.shutdown`、`session.last_conductor_message.get`、`session.conductor_messages.list` を扱う。回答・通常 message・shutdown は独立し、message は既存 `submitOperatorInput` 経由で event queue に入る |
| **SDK 会話** | LLM 会話履歴の正本（オペレータ発話・tool 結果を含む） |

**ツール使い分け**

| 状況 | tool |
|------|------|
| まだ答えていない | `ask_human`（登録のみ） |
| チャットですでに答えている | `answer_open_question` |
| 一覧・詳細が必要 | `list_open_questions` / `get_open_question` |
| permission 判断 | `resolve_permission`（要確認時は open question を先に処理） |

`ask_human` の `responseType` は `text`、`yes_no`、`choice` を指定できます。`yes_no` の回答は全文を保持し、共通パーサーの結果を `assent: yes | no | unclear` として記録します。`approved` は `relatedPermissionId` を持つ `yes_no` に限り、`yes` / `no` から導出します。`choice` は `choices: [{ id, label }]` を回答候補として登録します。オペレータは候補以外の自由記述でも回答でき、回答全文は常に保存されます。ID / 一意な label / 1 始まり番号で一意に解決できた場合だけ option id を `selectedChoice` に記録し、重複 label など曖昧な入力は自由記述として扱います。conductor が `answer_open_question` で代行記録する場合も、候補に解決できない回答を自由記述として記録できます。

稼働中 harness は Open Question の live list / answer、watch pool 用 `session.observe` snapshot、`operator.message.send`、`operator.session.shutdown`、`session.last_conductor_message.get`、`session.conductor_messages.list` を UDS で提供します。operator-agent は SessionResumeStore から path を得て live control client として接続します。`shutdown_issue_session` は TTY と同じ close / exit 経路を呼び、受付だけを同期 response します。`send_operator_message` の本文 `/close` は通常 message として扱います。`get_last_conductor_message` は最後の成功応答だけを返します。

operator-agent の `list_conductor_messages` は UDS の list method ではなく、SessionResumeStore の `issueUrl` / `repoRoot` / `conductorCwd` を使って provider session history を再構成します。Issue URL がある Pi session は canonical slug の user transcript だけを読みます。Pi `SessionManager` には保存された `conductorCwd` を渡します。履歴は直近100件で、Pi では `sendCount` / `dispatchSource`、Cursor では run ID / `requestId` が provider ごとの識別情報です。

発言 listen は独立した cursor で新しい発言を polling します。watch pool は observe の接続失敗や旧 harness での未対応時に保存 snapshot へ fallback します。個別の live control と発言 listen は停止・接続不能時にエラーとなり、fallback しません。通常 message は Open Question の回答として記録されず、watch snapshot の取得とも独立しています。wire format、request/result schema、回答 acknowledgement と `{ queued: true, delivery }` response、shutdown の受付応答と error、停止時の unknown outcome、security / privacy は [live harness control API reference](live-open-question-control-api.md) を参照してください。

オペレータメッセージは `delivery: 'idle' | 'next' | 'interrupt'` を指定でき、省略時は `next` です。TTY は `/idle ...` / `/next ...` / `/interrupt ...` prefix、operator-agent は `send_operator_message` tool から指定します。`idle` は実行中 worker や送信可能な自律イベントの処理が落ち着くまでキューに残り、post-loop でも Driver が送ります。max-turns 後も operator message は送信可能で、dispatch hold は配送可能になった operator message を保留しません。`interrupt` は backend の run cancel を試し、失敗時は `next` と同じ次回 dispatch に戻ります（[#86](https://github.com/otolab/agents-ensemble/issues/86)）。

**ConductorSession ループ**（[ADR 0009](adr/0009-conductor-session-event-queue.md)）

Driver / Policy / View の 3 層（Issue #62）:

| 層 | 責務 | モジュール |
|----|------|------------|
| **SessionPolicy** | `canDispatchConductorSend`, `shouldStopIssueLoop`, `autonomousTurnsAfterConductorSend` / `autonomousTurnsAfterConductorBatch` | `session-policy.ts` |
| **SessionDriver** | イベントキュー消費・max-turns 登録・`agent.send` 呼び出し | `conductor-session-driver.ts` |
| **SessionView** | TTY Ink TUI / CLI 初回引数 / `ENSEMBLE_OPERATOR_MESSAGE` | CLI `createIssueSessionTuiHost` / `bindAsyncOperatorInput`（[operator-input.md](operator-input.md)） |

```
operator (View) ──submit──► operator.message ──► SessionEventQueue
                                                      │
worker / harness ──enqueue──►─────────────────────────┤
                                                      ▼
                                            SessionDriver (ループ)
                                                      │
                                            SessionPolicy (dispatch / stop)
                                                      ▼
                                              conductor.agent.send
```

ソースごとの生成・保持から Agent への送信までの詳細は [conductor メッセージの基本経路](conductor-message-flow.md) を参照する。

- `WorkerSession` / `ConductorSession` が対。worker 由来・operator 由来のイベントは **1 本の列** に集約し、[ADR 0014](adr/0014-conductor-dispatch-batch-coalescing.md) に従い **1 束 = 1 `agent.send`**（束は 1 件のこともある。新規セッションの初回のみ system + ブリーフィング）
- **resume の初回 dispatch**: backend の `resume(conductorAgentId)` が conductor transcript を復元するため、`--continue` / `--resume` では新規セッション用の initial send を行わない。Pi は毎回 compiled `systemPrompt` を再コンパイルして native system prompt に設定する。`WorkerSession` の attach 中に到着した `permission.pending` や `worker.completed` は `SessionEventQueue` に残り、復元後の最初のイベント束として SessionDriver が dispatch する。SessionResumeStore に driver のターン状態は保存せず、再起動時のカウンタは 0 から始める。
- **conductor dispatch lifecycle と失敗後の recovery**: Issue の `SessionEventQueue` / selector と operator-agent の `OperatorDispatchQueue` / selector は分けたまま、各 workflow の priority・batching・hold・watch report retry を維持する。両者は `ConductorDispatchLifecycle` を共有し、send / reconnect の単一 lease、agent の結果状態、settle を管理する。Issue の通常 batch は失敗・結果不明時も同じ members を保持し、対象に相関した reconnect 成功後、残る gate・hold・budget が許せば復旧送信する。接続成功と send 結果は別であり、再送による副作用の重複は防げない。`send()` reject は outcome unknown とし、raw error を recovery data に保持せず agent を unavailable にする。shutdown signal は初回 `initialPrompt` を含む send の driver 待機を中断する。Issue Driver は lease 後の同期 callback による shutdown 再入を send 前に再確認しないため、その lease は送信開始へ進みうる。send 自体が後から settle しても、再接続や後続 dispatch は始めない。shutdown 中に resume が遅れて完了した場合は新 handle を install せず close する。
- **transition core と実行層**: 共通 lifecycle は send attempt の制御を TypeScript の主 reducer に委ね、payload / token と async I/O は実行層に保持する。Issue Driver の shutdown 観測、queue / held の provisional removal、hold reminder の時刻判断も core と接続する。詳細と Lean 契約の未接続範囲は [conductor dispatch lifecycle](conductor-dispatch-lifecycle.md) を参照する。durable recovery の実装や外部 provider までの保証ではない。
- **recovery input**: TTY 実行に限る process-local inbox は、実際に dispatch された operator-authored input だけを最大4件・30分・合計4 MiB（1 dispatch 1 MiB）保持する。容量は send 前に予約し、不足時は選択 input を workflow queue に残して待つ。failure 後の eviction / truncation はしない。Issue の初回 `initialPrompt`（Cursor の compiled system prompt、Pi の kickoff）は operator input ではなく保存対象外。CLI / env の初回 operator message は別の queue event として扱い、dispatch 時だけ対象にする。Issue の Cursor `cursorBootstrapComplete` は SessionResumeStore に boolean だけを記録し、bootstrap 未完了時は選択された event を含む request に compiled prompt を添える。旧 Store で field が欠けていれば `unknown` とし、TTY で明示判断が保存されるまで dispatch を止める。この状態の保存は queue の restart 復元を意味しない。operator-agent の first send も system prompt ではなく user event の本文だけを保存し、watch report は既存 retry と分離する。
- `/recovery show` は operator の明示操作による確認だけで send / replay を起こさない。非 TTY は本文を保存・表示せず、同一 process 内でも確認できない旨を本文なしで知らせる。snapshot 本文を SessionLogEvent / SessionSummary / SessionResumeStore / UDS / conductor send に新たに複製しない。既存 operator input / worker result のログ契約は維持する。recovery 通知は model-facing `conductor.recovery.report` ではなく local `harness.warning` とする。既存 event type / formatter は互換性のため残すが、組み込み recovery path は生成しない。operator-agent の watch report は user input と分けて従来の at-least-once retry を保つ。独立 queue、一時ファイル、内容 dedupe は導入しない（[ADR 0072](adr/0072-conductor-dispatch-lifecycle-and-recovery-boundary.md)、[ADR 0074](adr/0074-manual-resume-after-close-failure.md)、[conductor reconnect](conductor-auth-reconnect.md)、[operator input](operator-input.md)）。
- **permission cleanup と dispatch**: worker failure / teardown で `PermissionPipeline.pending` から除去された requestId の `permission.pending` は、SessionDriver が dispatch 直前に queue と dispatch-hold の held buffer から prune する。live な pending は通常どおり dispatch し、cleanup の順序と対象は `permission.cleanup` の SessionLogEvent に残す。
- **permission 停滞通知と優先度**: `PermissionPipeline.pending` に permission がある状態が `permissionDeadlockStallMs` の閾値まで続くと、worker / attach が idle でも operator 向け `harness.warning` と conductor 向け `permission.stall` を同じ停滞エピソードで 1 回だけ出す。既定閾値は `300_000ms`（300s）、poll 間隔は `5_000ms`。同時に dispatch 可能なイベント間では operator input / `permission.pending` / worker outcome / `github.update` を stall より先に選び、単独の `harness.connectivity.recovered` は stall より後に置く。復旧 poll に GitHub 更新もあれば recovery inform は `github.update` に同梱され、その優先度に従う。max-turns 到達後も permission 回復用の例外として dispatch できるが、worker UI は更新しない。詳細は [ADR 0027](adr/0027-permission-stall-notification.md)、[ADR 0057](adr/0057-permission-stall-idle-detection.md)。
- **dispatch hold 中の permission 回復**: `permission.pending` と通常の worker / GitHub trigger は hold 中に保留する。`permission.stall` は設定された閾値後に届く低優先度の回復通知として hold 中も dispatch し、held buffer の件数には含めない。通知に permission request の詳細はないため、必要なら conductor が hold を解除して `permission.pending` を受け取る。hold は自動解除しない。max-turns の permission 回復例外と通常の優先順位は維持する（[ADR 0056](adr/0056-permission-stall-dispatch-hold.md)）。
- **dispatch hold reminder**: hold が続く間、既定 `1_800_000ms`（30 分）ごとに held buffer の最新件数を含む `harness.warning` を TTY 活動ログ / 非 TTY stderr に出す。これは `permission.stall` とは別の operator 向け通知で、`operator.message` の配送には介入せず、conductor の `SessionEvent` には載せず、自動解除もしない。hold release で reminder episode をリセットする。

- `maxTurns` = 直近オペレータ入力からの conductor **自律ターン上限**（入力でリセット）。`maxTurns <= 0` または CLI `--no-max-turns` で無制限（上限チェック・max-turns open question 登録なし）
- **CLI デフォルト**: TTY、または有効な CLI 初回メッセージ / `ENSEMBLE_OPERATOR_MESSAGE` あり → 無制限。非 TTY / CI で単発メッセージがない場合 → 5（暴走防止）。`--continue` / `--resume` で無視された CLI メッセージは interactive 判定と無制限化の対象外
- **通常の binding（TTY 本番 CLI）**: `bindOperatorInput` 使用時はループをブロックせず、未回答 open question があっても worker イベント等を処理し続ける。オペレータ入力は `operator.message` としてキューに載る。自律ループ停止後の post-loop 待機でも SessionDriver は停止せず、同じキューを消費する
- **初回メッセージ binding（CLI 初回メッセージ / `ENSEMBLE_OPERATOR_MESSAGE`）**: binding 直後に `operator.message` を 1 回だけ注入する。TTY では通常の binding と同じく conductor error の継続を有効にし、`postLoopWait` が有効なら `waitForOperatorExit` も有効にして、未回答 open question / 未解決 permission を post-loop の追加入力で処理できる。非 TTY では追加入力を提供しない one-shot として `waitForOperatorExit` を無効にし、conductor error / `cancelled` / 未回答 open question / 未解決 permission で入力待ちへ移らず終了する。dispatch hold が残っていても、非 TTY one-shot の停止条件より hold を優先して release を待つことはない
- **`--continue` / `--resume`**: CLI 引数の初回メッセージだけを注入せず、stderr に警告する（その分の interactive 判定・無制限 `maxTurns`・binding も有効にしない）。`ENSEMBLE_OPERATOR_MESSAGE` は従来どおり環境変数の経路で解決する
- 自律ターン上限到達（**リミット有効時のみ**）→ orchestrator が「次どうする？」（`source: max_turns`）を自動登録。オペレータは `bindOperatorInput` 経由で回答
- **GitHub 更新**（`issue.comment` / `pr.review` / `pr.review_comment` / `ci.completed`）は自律中・post-loop 中とも `github.update` として同じ経路で処理する。ターン残ありなら通常 dispatch して状況把握ターンを 1 消費し、max-turns 到達後は `operator.message` / `permission.pending` / `permission.stall` / legacy `conductor.recovery.report` 以外を dispatch しない（組み込み recovery はこの report を生成しない）
- 終了条件: 通常の binding（TTY の初回メッセージ注入を含む）では error / 実行中 worker / pending permission / **未回答 open question** がある間は継続する。SDK の `cancelled` は terminal status として `stopReason: cancelled` に解決する。非 TTY の単発 binding では未回答 question / permission や dispatch hold の release を待たずに終了する
- **自律ループ停止**（`shouldStopIssueLoop`）と **プロセス終了** は別概念（[ADR 0013](adr/0013-process-lifecycle-vs-autonomous-loop.md)、初回メッセージの分類は [ADR 0023](adr/0023-tty-initial-message-post-loop.md)、TTY の `/close` 契約は [ADR 0030](adr/0030-tty-close-lifecycle.md)）。TTY は初回メッセージの有無にかかわらず自律ループ停止後も通常の post-loop 待機を続ける。`/close` と `/exit` はそこから終了する明示操作で、Ctrl+C / SIGINT は `interrupted` の割り込みである。`/close` は pending permission を deny し、monitor outbox を SessionResumeStore に保存して worker / conductor を teardown した後に exit 0 で終了するが、in-flight conductor send は再開しない。`/exit` は isolated worktree cleanup を試み、cleanup failure は warning のみで exit 0 を保つ（#448）。非 TTY one-shot と `--no-wait` の契約は変わらない

CLI: 通常の TTY は Ink TUI（非ブロッキング入力 + `pane` / `stream` レイアウト）。CLI 初回メッセージ / `ENSEMBLE_OPERATOR_MESSAGE` は TTY・非 TTY 共通で binding 直後に 1 回注入するが、TTY では通常の post-loop 待機を維持し、非 TTY では one-shot として終了する。メッセージなしの非 TTY は `bindAsyncOperatorInput`。`--continue` / `--resume` で CLI メッセージを指定した場合は単発注入せず警告する。ログ・表示の正本は [session-logging.md](session-logging.md)。対話モデルは [ADR 0008](adr/0008-human-dialogue-open-questions.md)。

---

## 6. 情報の流れ（Issue + worktree 中心）

```
Issue URL ──► worktree 作成（implementer dispatch 時）
     │
     ├── Skill（手順）     conductor が dispatch 時に指定
     │
     ▼
worker（種別ごと）──write──► Issue コメント
     │                       PR / レビューコメント
     │                       コード差分（worktree）
     ▼
他 worker ──read──► Issue / PR から状態を復元
     │
     ▼
conductor ──read──► 次の worker 種別の判断
```

- **会話の resume** — worker ACP は `session/load` + SessionResumeStore の `acpSessionId` と `acpCwd`（[ADR 0011](adr/0011-session-sidecar-resume.md)）。Issue / PR は作業報告の共有バスとして引き続き正本
- **Issue worktree** — 1 Issue あたり 1 つを規約（`--worktree`）。worker ごとの ACP cwd は profile `workspace` で別指定可

---

## 7. パッケージ構成

```
agents-ensemble/
├── packages/
│   ├── cli/          # ensemble コマンド（ユーザー入口）
│   └── core/         # conductor ループ、ACP ブリッジ、共有型
├── docs/
└── package.json      # pnpm workspace
```

| パッケージ | 依存（想定） | 責務 |
|-----------|-------------|------|
| `@agents-ensemble/cli` | `core`, `commander` | `ensemble issue` 等 |
| `@agents-ensemble/core` | `@cursor/sdk`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent` | ConductorAgent, AcpWorkerBridge, dispatch |

CLI は薄く、オーケストレーション本体は core に集約する。

---

## 8. 典型シーケンス（参考）

固定フローではない。conductor が文脈で省略・繰り返す。参考フレームは [prompts/issue-workflow.md](prompts/issue-workflow.md)。

```
ensemble issue https://github.com/org/repo/issues/123
  → conductor 起動（Pi 既定 / Cursor SDK は設定で選択）
  → Issue / Skill を読む
  → dispatch implementer（ACP, worktree 作成）
  → implementer: 実装 → Issue 更新 → PR 作成
  → conductor: register_github_watch で PR を明示登録 → PR / CI を読む
  → dispatch reviewer（ACP, 既存 worktree）
  → reviewer: PR コメント（Issue / PR に記録）
  → （ループ）dispatch implementer（レビュー対応）
  → dispatch implementer（人間レビュー依頼）
  → 人間: マージ
  → dispatch implementer（Issue クローズ・報告）
```

---

## 9. 既存資産との境界

| 資産 | agents-ensemble との関係 |
|------|---------------------------|
| CONDUCTOR_MODE | conductor の行動原則の正本 |
| periodic-checker | GH 通知のトリガー入力の一つ |
| 作業 / レビュー Skill（dispatch 先） | worker が実行する手順の正本 |
| `karte-auto-docs` / search-docs | worker（特に librarian 種別）の参照先 |

---

## 10. 非目標・制約

- IDE サイドパネル Agent へのメッセージ注入
- 汎用マルチエージェントフレームワーク
- WORKFLOW ファイルのスキーマ標準化
- conductor によるファイル直接編集
- Cloud Agent 前提の設計（初期は **local SDK + local ACP**）

---

## 11. 関連ドキュメント

| 文書 | 内容 |
|------|------|
| [design.md](design.md) | 大原則・固くしないもの |
| [orchestrator.md](orchestrator.md) | conductor の責務（運用寄り） |
| [elements.md](elements.md) | skill, worker, issue 等 |
| [prompts/issue-workflow.md](prompts/issue-workflow.md) | フェーズ参考（手順） |
| [prompts/worker-bootstrap.md](prompts/worker-bootstrap.md) | 起動プロンプト例（手順） |
| [documentation-policy.md](documentation-policy.md) | 文書の種類と更新ルール |
| [testing-strategy.md](testing-strategy.md) | unittest / integration / e2e の分離 |
| [session-logging.md](session-logging.md) | SessionLogger・stdout/stderr・終了 JSON |
| [conductor-dispatch-lifecycle.md](conductor-dispatch-lifecycle.md) | conductor dispatch の状態所有者・遷移・core / execution 境界 |
| [adr/0008-human-dialogue-open-questions.md](adr/0008-human-dialogue-open-questions.md) | open question / オペレータ対話 |
| [adr/0031-operator-agent-layer.md](adr/0031-operator-agent-layer.md) | operator 層・operator-agent・接続密度 |
