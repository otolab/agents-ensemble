# builtin Pi worker の動作制限

> **正本:** builtin Pi worker の動作を制限する層、承認の流れ、設定の場所、保証しない範囲。各設定ファイルの書き方は [config.md](config.md) を参照する。設計判断は [ADR 0094](adr/0094-builtin-pi-worker-permission-extension.md) と [ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md)。

## 対象

この文書は、ensemble が起動する builtin Pi worker（pi-acp）を対象とする。conductor、operator-agent、BYO Pi worker、他の ACP backend（Codex、Cursor など）には、ここで説明する組み込みの制限を適用しない。Codex は独自の sandbox と承認の仕組みを持つ（[config.md](config.md) の codex-acp の節）。

## 制限の層

| 層 | 何を制限するか | 判定する者 | 設定の場所 |
|---|---|---|---|
| builtin sandbox | bash などの実行時の OS 制限 | OS runner と sandbox policy。隔離の外に出る確認は conductor | [sandbox の限界](builtin-pi-worker-security-limits.md) |
| pi-permission-system | tool 呼び出しを実行してよいか（実行前の判定） | 拡張のポリシー。`ask` は conductor | `<agentDir>/extensions/pi-permission-system/config.json` |
| conductor | pi-permission-system が `ask` にした tool 呼び出し | conductor | conductor のプロンプト |
| オペレータ | conductor が上げた permission 要求 | オペレータ | なし |

### pi-permission-system

builtin Pi worker は `@gotgenes/pi-permission-system` の固定版を必ず読み込む。既定ではすべての tool が `ask` で、`ask` になった呼び出しは拡張の確認（`select`）を経て conductor に届く。ポリシーの編集方法、project ポリシーの扱い、利用者側に同じ拡張がある場合の注意は [config.md](config.md) を参照する。

### harness のポリシーとの関係

harness は、ACP の worker 全般に対して、permission 要求を tool 名で自動判定するポリシーを持つ（読み取り系の tool を自動で許可する）。builtin Pi worker の確認は拡張の `select` から来て tool 名を持たないので、このポリシーでは許可されず、すべて conductor に届く。builtin Pi worker の承認の段には含めない。

## 承認の流れ

承認は、worker の中の拡張・conductor・オペレータの順に、一段ずつ上がる（[ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md)）。各段は `allow` / `deny` / `ask` のどれかを返し、`ask` は一つ上の段に渡す。

pi-permission-system の `ask` と、pi-sandbox の隔離外での再試行・書き込み範囲の拡大（directory grant）の `human` 確認は、どちらも拡張の確認から pi-acp と harness を経て conductor に届く。pi-sandbox の確認はモデルで判定せず、必ず conductor が扱う。ensemble は sandbox の `human` を初回に配置するが、既存設定や信頼された project 設定が優先される場合もある。利用者が `auto-review` などを選んだ場合は、conductor を通る保証はない（[sandbox の限界](builtin-pi-worker-security-limits.md)）。

`bash` のポリシーが `ask` のとき、隔離外での再試行では pi-permission-system の確認と pi-sandbox の確認が続けて届くことがある。pi-permission-system は再試行の指定（`sandbox_permissions` 引数）を区別しないためである。

1. **worker の中の拡張**：pi-permission-system の `ask` や pi-sandbox の `human` 承認は確認（`select`）を出す。pi-permission-system の `allow` / `deny` はその場で確定する。
2. **pi-acp**：拡張の確認を ACP の permission 要求に変換して harness に送る。選択肢はすべて `allow_once` kind になり、各選択肢の意味は名前（`Yes`、`Yes, for this session`、`No` など）でしか区別できない。
3. **harness**：permission 要求を `permission.pending` として conductor に届ける（[harness-events.md](harness-events.md)）。harness のポリシーは、tool 名を持たない builtin Pi worker の確認を許可しない。
4. **conductor**：`resolve_permission` で判断を返す。自分の判断による拒否（拒否に相当する直接選択を含む）は明らかなミスか攻撃に類する操作に限る。それ以外は拒否が妥当と思っても拒否せず、`ask_human` の Open Question（`yes_no`、`relatedPermissionId` に pending の ID）でオペレータに判断を委ねる。
5. **オペレータ**：Open Question に答える。`yes_no` の回答は permission の `approved` として記録され、conductor に返る。permission を実際に解決するのは、回答を受けた conductor の `resolve_permission` である。

### 拡張の確認に対する答え方

harness は固定版の確認文と選択肢の組から既知の select を判別し、名前で `allow` / `deny` を対応させる。pi-permission-system は `Yes` / `No`、pi-sandbox は `Allow once` / `Deny` に対応する。選択肢の順序には依存しない。

- conductor は提示された `optionId` で直接選択できる。セッション許可も選択可能で、既知の subagent 範囲確認は狭い subagent 側を自動選択する。
- pi-permission-system の `No, provide reason` は後続の理由入力を pi-acp が扱えないため非提示・選択不可。原本は内部に保持し、conductor 向けの `request.raw` は加工済みと明示する。sandbox の `Deny` は後続入力が未対応でも明示的な拒否として選べる。
- 未知の select は名前から意味を推測せず、提示候補から直接選択する。未知 ID や曖昧な allow/deny はエラーで pending を保持する。キャンセルは別の結果であり、架空 ID は返さない。pi-sandbox の directory grant の `Allow once` は現在のリクエスト終了まで有効。

### 保留と停滞

- conductor が dispatch hold 中は、`permission.pending` も保留される。
- pending のまま 300 秒たつと、conductor に `permission.stall` が届く。
- worker が失敗・終了すると、その worker の pending は拒否または、明示的な拒否候補を特定できない場合は cancelled で解消される。

## 保証しない範囲

- **OS sandbox は完全な隔離を保証しない。** builtin worker の通常 bash などは既定で OS sandbox を使うが、対象外の経路や書込みを許可する root がある。pi-permission-system は実行前の判定で、実行中の振る舞いは制限しない。対象・実測・限界は [sandbox の限界](builtin-pi-worker-security-limits.md) を参照する。
- **env は子プロセスに継承される。** 原版 sandbox は credential 名による絞込みを行わず、読み取れるファイル等からの取得も防げない。詳細は [sandbox の限界](builtin-pi-worker-security-limits.md) を参照する。
- **ネットワークは制限しない。**
- **他の拡張は隔離しない。** agentDir や project に追加した拡張は、利用者の権限で動く。
- **`!command` は permission 処理を通らない。** Pi の設定に書いた `!command` は、conductor のプロセスの shell で実行される（[settings.md](settings.md)）。
- **MCP server が行う操作は制限しない。** MCP server は server 側の権限で動く（[config.md](config.md)）。
