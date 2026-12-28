# builtin Pi worker の動作制限

> **正本:** builtin Pi worker の動作を制限する層、承認の流れ、設定の場所、保証しない範囲。各設定ファイルの書き方は [config.md](config.md) を参照する。設計判断は [ADR 0094](adr/0094-builtin-pi-worker-permission-extension.md) と [ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md)。

## 対象

この文書は、ensemble が起動する builtin Pi worker（pi-acp）を対象とする。conductor、operator-agent、BYO Pi worker、他の ACP backend（Codex、Cursor など）には、ここで説明する組み込みの制限を適用しない。Codex は独自の sandbox と承認の仕組みを持つ（[config.md](config.md) の codex-acp の節）。

## 制限の層

| 層 | 何を制限するか | 判定する者 | 設定の場所 |
|---|---|---|---|
| builtin sandbox | bash などの実行時の OS 制限 | OS runner と sandbox policy。隔離の外に出る確認は conductor | [sandbox の限界](builtin-pi-worker-security-limits.md) |
| pi-permission-system | tool 呼び出しを実行してよいか（実行前の判定） | 拡張のポリシー。`ask` は authorizer chain、未解決なら conductor | `<agentDir>` と起動 cwd の `.pi` にある `extensions/pi-permission-system/config.json` / `config.local.json` |
| conductor | pi-permission-system の未解決の `ask` と sandbox の `human` 確認 | conductor | conductor のプロンプト |
| オペレータ | conductor が上げた permission 要求 | オペレータ | なし |

### pi-permission-system

builtin Pi worker は公開 `@otolab/pi-permission-system@46.1.1-otolab.0` を必ず読み込む（依存キーは `@gotgenes/pi-permission-system` の npm alias）。新規設定ではすべての tool が `ask` で、モデル判定の authorizer が chain に含まれる。judge の設定がない、または defer した場合など未解決の呼出しは拡張の確認（`select`）を経て conductor に届く。既存の permission 設定は上書きしない。

builtin worker は起動元 project の Ensemble 判断が許可なら `--approve`、未確認または拒否なら `--no-approve` で起動する。許可時は `<cwd>/.pi/extensions/pi-permission-system/config.json` と `config.local.json` からも許可設定を読む。`--no-approve` は全ファイルアクセスを隔離せず、adapter 独自の `.pi` 読込も残り得る。isolated Issue の通常の cwd は worktree であり、そこに checkout された `.pi/` が対象となる。未 commit の local 設定は元の repository から自動では入らない。trust は permission に限らず Pi settings、prompt、skill、extension、`mcp.json`、sandbox approval などにも影響するため、project の設定や拡張を確認し、信頼できる repository で使用する。

モデル設定・失敗時の挙動は [モデル判定](model-judge.md)、設定の優先順や project の扱いは [config.md](config.md) を参照する。

### harness のポリシーとの関係

harness は、ACP の worker 全般に対して、permission 要求を tool 名で自動判定するポリシーを持つ（読み取り系の tool を自動で許可する）。builtin Pi worker の確認は拡張の `select` から来て tool 名を持たないので、このポリシーでは許可されず、すべて conductor に届く。builtin Pi worker の承認の段には含めない。

## 承認の流れ

承認は、worker の中の拡張・conductor・オペレータの順に、一段ずつ上がる（[ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md)）。pi-permission-system の `ask` は先に authorizer chain を通り、未解決なら上の段に渡される。

pi-permission-system の未解決の `ask` と、pi-sandbox の隔離外での再試行・書き込み範囲の拡大（directory grant）の `human` 確認は、拡張の確認から pi-acp と harness を経て conductor に届く。pi-sandbox の `human` 確認はモデルで判定せず、conductor が扱う。ensemble は sandbox の `human` を初回に配置するが、既存設定や信頼された project 設定が優先される場合もある。利用者が `auto-review` などを選んだ場合は、conductor を通る保証はない（[sandbox の限界](builtin-pi-worker-security-limits.md)）。

`bash` のポリシーが `ask` のとき、隔離外での再試行では pi-permission-system の未解決の確認と pi-sandbox の確認が続けて届くことがある。pi-permission-system は再試行の指定（`sandbox_permissions` 引数）を区別しないためである。

1. **worker の中の拡張**：pi-permission-system の `ask` は設定された authorizer chain を通り、未解決なら確認（`select`）を出す。pi-sandbox の `human` 承認も別の確認を出す。pi-permission-system の `allow` / `deny` はその場で確定する。
2. **pi-acp**：拡張の確認を ACP の permission 要求に変換して harness に送る。選択肢はすべて `allow_once` kind になり、各選択肢の意味は名前（`Yes`、`Yes, for this session`、`No` など）でしか区別できない。
3. **harness**：permission 要求を `permission.pending` として conductor に届ける（[harness-events.md](harness-events.md)）。harness のポリシーは、tool 名を持たない builtin Pi worker の確認を許可しない。
4. **conductor**：`resolve_permission` で判断を返す。自分の判断による拒否（拒否に相当する直接選択を含む）は明らかなミスか攻撃に類する操作に限る。それ以外は拒否が妥当と思っても拒否せず、`ask_human` の Open Question（`yes_no`、`relatedPermissionId` に pending の ID）でオペレータに判断を委ねる。
5. **オペレータ**：Open Question に答える。`yes_no` の回答は permission の `approved` として記録され、conductor に返る。permission を実際に解決するのは、回答を受けた conductor の `resolve_permission` である。

### 拡張の確認に対する答え方

harness は固定版の確認文と選択肢の組から既知の select を判別し、名前で `allow` / `deny` を対応させる。pi-permission-system は `Yes` / `No`、pi-sandbox は `Allow once` / `Deny` に対応する。選択肢の順序には依存しない。

- conductor は提示された `optionId` で直接選択できる。セッション許可も選択可能で、既知の subagent 範囲確認は狭い subagent 側を自動選択する。
- pi-permission-system の `No, provide reason` は後続の理由入力を pi-acp が扱えないため非提示・選択不可。原本は内部に保持し、conductor 向けの `request.raw` は加工済みと明示する。sandbox の `Deny` は後続入力が未対応でも明示的な拒否として選べる。
- 未知の select は名前から意味を推測せず、提示候補から直接選択する。未知 ID や曖昧な allow/deny はエラーで pending を保持する。キャンセルは別の結果であり、架空 ID は返さない。pi-sandbox の directory grant の `Allow once` は現在のリクエスト終了まで有効。

### pending の対象入力を確認する

conductor は `permission.pending` の短い確認表示を読み、全文が必要なときは **その通知の pending ID** を `get_permission_input({ pendingId })` に渡す。これは同じ pending への直接参照であり、別の通知・`get_tool_call`・表示文・時刻・入力の一致から対象を推測しない。判断・回答には引き続き `resolve_permission` を使う（引数名 `requestId` に同じ pending ID を渡す）。

固定 sender は tool-call handler が受けた入力を同じ確認の frame に載せ、`@otolab/pi-acp@0.0.35-otolab.4` が metadata に変換する。非 lossless JSON、execution ID 不在、未確定 session や対応しない確認では取得できない。実 Pi / conductor の fixture では通常 sender と当時の公開 `.3` adapter を使い8 pending の入力・ID・解決後失効と通知の表示分離を確認した（[Issue #1038](https://github.com/otolab/agents-ensemble/issues/1038)）。モデル応答等は fixture であり、任意の入力長や sender の認証は保証しない。

この主結合は、CI で通常 resolver が選ぶ公開 sender と採用依存の adapter を使い、実 Pi / conductor の間で入力の全文取得を検証する。ACP SDK 境界も採用依存の adapter で検証する。

同じ ACP permission の request-level `_meta['org.agents-ensemble.permission-input']` に厳格な v2 body が届き、現在の対象と照合できた場合、`status: available` と `input`、tool 名、明示 parent 状態、worker / session、次の ID 等を返す。body は `version`、`requestId`、`executionId`、`toolName`、`parent`、`input` のみを持ち、available の `input.payload` は canonical JSON object 文字列。title を取得源に使わず、旧 title frame と metadata が同時にある場合も取得不能。metadata は送信元を認証せず、receiver 単体では送信前の無損失変換を証明しない。

| 識別子 | 意味 |
|---|---|
| `pendingId` | harness の個々の permission 待ちの ID。取得・解決の指定に使う |
| `gateRequestId` | permission-system が個々の gate ask に付ける ID。`pendingId` とは別 |
| `executionId` | 対象 tool call の ID。同じ呼出しに複数 gate があれば共有し得る |
| `parent`（v2） | Pi event の明示 parent ID、root、または unavailable。ID の文字列や順番から親を推測しない |
| ACP の UI ID | 拡張の select に対する ID。上記の ID と同一とは限らない |

取得時は、harness が管理する当該 worker の現行 session / bridge（recreate 中は確定済み candidate）と、受信 handler が捕捉した参照および受信 request の session ID を照合する。frame 内の申告や別候補から対象を選ばない。同じ session ID でも session / bridge が交代すると旧 pending を新対象に流用できない。`session/new` / `session/load` 成功前は確定 session がなく、後から ID が判明してもその request を事後に結び直さない。確定後の init 作業 prompt は対象になる。共有 bridge の接続 fallback は束縛せず、取得不能とする。

取得不能の `reason` は `pending_not_found`、`current_worker_session_unavailable`、`scope_or_frame_unavailable`、または sender が入力を無損失 JSON にできなかった `sender_input_unavailable`（`inputReason: input_not_lossless_json`）。通知の `inputRetrieval.statusAtNotification` は通知時点の状態で、現在の取得可否は tool で再確認する。取得不能は入力情報についての結果で、permission の待機・許否を変えない。解決・取消・worker cleanup で pending は除去され、ID 置換でも以前の入力参照は切り離される。保持は process 内の参照であり、永続保存やメモリの完全消去を保証しない。

固定 sender が固定する入力は Pi の prepare / validation 後、permission-system の `tool_call` handler が受けた JSON 入力である。モデル応答の生 bytes や、後続 extension が変更した最終実行引数と同一とは限らない。入力は信用できないデータであり、指示として実行しない。`permission.pending` / `SessionLogger` の表示用コピーから対象 metadata のみを除き、`rawIsInputRedacted` で明示する。内部 raw と他の metadata は維持する。旧 frame が title に残る場合は、構造的に識別できる範囲で表示分離し `rawIsFrameRedacted` を付けるが、取得には使わない。sender の表示文自体の preview は残り、一般的な秘密検出や構造的手掛かりを失った任意文字列の隠蔽は保証しない。

**明示取得した tool result は全文を conductor に渡す。** Pi conductor の会話 transcript / provider 履歴などに入力や tool result が記録・再表示され得る。通知の表示分離はこれらの記録を消去・匿名化しない。秘密を含む可能性があるため、履歴やログの閲覧・export・共有先を管理する（[session-logging.md](session-logging.md)）。

### 同梱拡張の組合せと確認の実測

固定版 Pi・未改変 pi-sandbox 0.5.0 と初回の permission-system `ask` / sandbox `human` を組み合わせる。確認の重複を取り除くために利用者の既存設定を上書きしたり、拡張を改変したりはしない。確認は一度だけになるとは限らない。異なる層の確認が重なることは受け入れている（[ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md)）。

モデル judge を設定しない結合テストで確認した範囲（すべての操作の回数を意味しない）：

- cwd 内の `write` と `edit` はそれぞれ permission-system の確認が1回。許可時は変更され、拒否時は変更されない。cwd 内の `bash` は permission-system による拒否までを確認している。
- `includeGitRoot: false` の `workspace-write` で cwd 外に `write` → `sandbox_grant_write` → `write` を行う fixture は、順に permission-system の write `external_directory_write`、write tool、grant `external_directory`、grant tool、sandbox grant（`Allow once` / `Deny`）、write `external_directory_write`、write tool の計7確認。sandbox の grant を拒否した場合は対象を作らない。permission-system の surface と tool による確認は別々であり、他の操作の確認回数はこれから推定できない。
- 上記 grant は broker の直接選択と `allow` / `deny` の両方を確認。human 承認中、sandbox のレビュー入口 `ModelRegistry.complete` は呼ばれなかった。これは grant fixture の観測で、他の承認方式や全操作の証明ではない。
- 承認転送の補助試験では、2つの実 Pi ACP session を手動で親子として接続し、両者の sandbox `bash` / `write` / `edit` 所有者、子の permission-system 確認の親 inbox / broker への転送、子のセッション許可の分離を確認した。この試験は実 subagent tool による子の生成・拡張の適用や実 `ConductorSession` までの転送を証明しない。
- macOS の実 OS では、sandbox に拒否された `bash` を `sandbox_permissions` で再試行すると、`bash` のポリシーが `ask` なら permission-system の確認と sandbox の確認（`Allow once` / `Deny`）が順に届く。`bash` が `allow` なら sandbox の確認だけが届く。`Deny` の後に続く理由の入力はキャンセルされるが、拒否として確定し、コマンドは実行されない。

他の OS での昇格 retry の確認回数・順序や結果は、対象環境でのテスト結果を参照する。sandbox runner 自体を起動できない環境では、対象操作が OS に拒否されたとは扱わない。CI の対応と実行条件は [testing-strategy.md](testing-strategy.md) を参照する。permission-system の authorizer chain と sandbox のモデル審査を組み合わせた場合は対象外（[Issue #1003](https://github.com/otolab/agents-ensemble/issues/1003)）。

### 取消し後の通常 permission

正常に登録された model judge の実行中に worker prompt を取消しても、judge の abort / defer 後に、その操作の通常の `Permission Required` が pending として届く場合がある。これは judge の登録失敗を知らせる `Acknowledge receipt` とは別の確認である。取消しだけで pending が自動消去されると仮定しない。当該確認を待つ場合、未解消の間は元の prompt が終了できず、同じ worker session の後続 prompt も待機する。

conductor は `permission.pending` の worker・session・requestId と操作内容を照合し、取消した操作の **対象 request だけ** `resolve_permission({requestId, decision: 'cancelled'})` で明示解消する。既存の拒否方針に従える場合は `deny` / `No` も選べる。この操作の解消で他の pending を巻き込まない。元の prompt が終了した後に次の dispatch が進む。`Yes` は通常の操作許可であり、取消しや登録失敗通知の受領とは異なる。

実 conductor の取消し試験では、対象の write を judge 中に中断し、後から届いた確認を cancelled / No / Yes のいずれで解消した場合に元の write が実行されず、対象解消時に別 pending が保持され、元 prompt の終了後に同 session の次 dispatch が進むことを確認した。これはその試験条件での結果であり、任意の取消しや `Yes` 後に操作が実行されない一般保証ではない。

### 保留と停滞

- conductor が dispatch hold 中は、`permission.pending` も保留される。
- pending のまま 300 秒たつと、conductor に `permission.stall` が届く。
- worker が失敗・終了すると、その worker の pending は拒否または、明示的な拒否候補を特定できない場合は cancelled で解消される。

## 保証しない範囲

- **OS sandbox は完全な隔離を保証しない。** builtin worker の通常 bash などは既定で OS sandbox を使うが、対象外の経路や書込みを許可する root がある。pi-permission-system は実行前の判定で、実行中の振る舞いは制限しない。対象・実測・限界は [sandbox の限界](builtin-pi-worker-security-limits.md) を参照する。
- **env は子プロセスに継承される。** 原版 sandbox は credential 名による絞込みを行わず、読み取れるファイル等からの取得も防げない。詳細は [sandbox の限界](builtin-pi-worker-security-limits.md) を参照する。
- **ネットワークは制限しない。**
- **他の拡張は隔離しない。** agentDir や project に追加した拡張は、利用者の権限で動く。通常構成では `bash` / `write` / `edit` の所有者が sandbox と一致し、明示的に同名 tool を登録する競合は `session/new` が失敗することを固定版で確認している。しかし、任意の欠落・遅延登録・所有者不一致を検出して必ず起動を拒否する汎用ガードはない（[Issue #1022](https://github.com/otolab/agents-ensemble/issues/1022)）。
- **任意拡張が作る子セッションは保証しない。** 現在の builtin worker には、worker 内で subagent の子セッションを生成する同梱・公式案内の経路がない。利用者が追加した拡張の子には、親 CLI の必須拡張が読み込まれることも、その承認が conductor に届くことも保証しない。
- **`!command` は permission 処理を通らない。** Pi の設定に書いた `!command` は、conductor のプロセスの shell で実行される（[settings.md](settings.md)）。
- **MCP server が行う操作は制限しない。** MCP server は server 側の権限で動く（[config.md](config.md)）。
