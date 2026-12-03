# builtin Pi worker の動作制限

> **正本:** builtin Pi worker の動作を制限する層、承認の流れ、設定の場所、保証しない範囲。各設定ファイルの書き方は [config.md](config.md) を参照する。設計判断は [ADR 0094](adr/0094-builtin-pi-worker-permission-extension.md) と [ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md)。

## 対象

この文書は、ensemble が起動する builtin Pi worker（pi-acp）を対象とする。conductor、operator-agent、BYO Pi worker、他の ACP backend（Codex、Cursor など）には、ここで説明する組み込みの制限を適用しない。Codex は独自の sandbox と承認の仕組みを持つ（[config.md](config.md) の codex-acp の節）。

## 制限の層

| 層 | 何を制限するか | 判定する者 | 設定の場所 |
|---|---|---|---|
| pi-permission-system | tool 呼び出しを実行してよいか（実行前の判定） | 拡張のポリシー。`ask` は conductor | `<agentDir>/extensions/pi-permission-system/config.json` |
| harness のポリシー | ACP の permission 要求を自動で許可・拒否するか | harness | 設定項目なし（既定の判定だけ） |
| conductor | harness が自動で判定しなかった permission 要求 | conductor | conductor のプロンプト |
| オペレータ | conductor が上げた permission 要求 | オペレータ | なし |

### pi-permission-system

builtin Pi worker は `@gotgenes/pi-permission-system` の固定版を必ず読み込む。既定ではすべての tool が `ask` で、`ask` になった呼び出しは拡張の確認（`select`）を経て conductor に届く。ポリシーの編集方法、project ポリシーの扱い、利用者側に同じ拡張がある場合の注意は [config.md](config.md) を参照する。

### harness のポリシー

harness は、ACP の permission 要求を tool 名で自動判定する。既定では、読み取り系の tool（`read`、`grep`、`glob`、`semanticsearch`、`listmcpresources`、`fetchmcpresource`）を自動で許可し、それ以外は conductor に渡す。この判定を変える設定項目はない。

## 承認の流れ

承認は、worker の中の拡張・harness のポリシー・conductor・オペレータの順に、一段ずつ上がる（[ADR 0095](adr/0095-builtin-pi-worker-restriction-layers-and-escalation.md)）。各段は `allow` / `deny` / `ask` のどれかを返し、`ask` は一つ上の段に渡す。判断によって `deny` を返すのは明らかなミスか攻撃に類する操作に限り、それ以外は拒否が妥当と考えた場合でも `ask` で上に渡す。ポリシーファイルに明示した `deny` は設定による確定で、この限りではない。

1. **worker の中の拡張**：pi-permission-system がポリシーで判定する。`allow` / `deny` はその場で確定し、`ask` は確認（`select`）を出す。
2. **pi-acp**：拡張の確認を ACP の permission 要求に変換して harness に送る。選択肢はすべて `allow_once` kind になり、各選択肢の意味は名前（`Yes`、`Yes, for this session`、`No` など）でしか区別できない。
3. **harness のポリシー**：自動で判定できるものは許可して返す。それ以外は `permission.pending` として conductor に届ける（[harness-events.md](harness-events.md)）。
4. **conductor**：`resolve_permission` で `allow` か `deny` を返す。判断できないときは、`ask_human` の Open Question（`yes_no`、`relatedPermissionId` に pending の ID）でオペレータに上げる。
5. **オペレータ**：Open Question に答える。`yes_no` の回答は permission の `approved` として記録され、conductor に返る。permission を実際に解決するのは、回答を受けた conductor の `resolve_permission` である。

### 拡張の確認に対する答え方

harness は選択肢を kind で選ぶ。拡張の確認では選択肢がすべて `allow_once` kind なので、次のようになる。

- **許可**：先頭の選択肢を選ぶ。pi-permission-system では先頭が `Yes` なので、1 回だけの許可になる。`Yes, for this session` などは選べない。
- **拒否**：reject 系の kind がないため、存在しない optionId を返す。pi-acp はこれをキャンセルとして拡張に返し、拡張はキャンセルを拒否として扱う。

### 保留と停滞

- conductor が dispatch hold 中は、`permission.pending` も保留される。
- pending のまま 300 秒たつと、conductor に `permission.stall` が届く。
- worker が失敗・終了すると、その worker の pending はすべて拒否で解消される。

## 保証しない範囲

- **OS による隔離はない。** worker の bash と子プロセスは、OS の制限なしに worker と同じ OS ユーザーの権限で動く。pi-permission-system は実行前の判定で、実行中の振る舞いは制限しない。
- **env は子プロセスに継承される。** harness から継承した環境変数（`PI_CODING_AGENT_DIR` など）は、bash の子プロセスにそのまま渡る。
- **ネットワークは制限しない。**
- **他の拡張は隔離しない。** agentDir や project に追加した拡張は、利用者の権限で動く。
- **`!command` は permission 処理を通らない。** Pi の設定に書いた `!command` は、conductor のプロセスの shell で実行される（[settings.md](settings.md)）。
- **MCP server が行う操作は制限しない。** MCP server は server 側の権限で動く（[config.md](config.md)）。
