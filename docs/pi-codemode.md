# Pi codemode の実行・観測境界

> **正本:** ensemble が利用する固定版 Pi の codemode について、実行・ツール仲介・観測・記録の設計前提。builtin Pi worker の承認経路は [動作制限](builtin-pi-worker-restrictions.md)、sandbox の対象と限界は [sandbox の限界](builtin-pi-worker-security-limits.md)、judge 自体は [モデル判定](model-judge.md) を正本とする。

ここでの Pi は `@earendil-works/pi-coding-agent` / `pi-agent-core` / `pi-codemode` **1.11.0**、permission-system は **@otolab/pi-permission-system 46.1.1-otolab.0**、pi-sandbox は **0.5.0**。バージョンは [core の依存](../packages/core/package.json) に固定されている。以下は明記した実測以外、固定版の文書・実装の説明であり、将来のバージョンや任意の拡張に対する保証ではない。共通の Pi の性質と、ensemble の利用構成を分けて読む。

## codemode は何をするか

モデルが直接 `read` / `bash` 等を呼ぶ代わりに、`codemode` を一つの **親 tool call** として呼び、JavaScript の中から複数の tool を呼び出し、並列化・絞込み・集計して結果を返せる。入力はコード本体（対応するモデルでは raw source、内部の tool schema は `code`）で、async 関数の本体として実行されるため、トップレベルの `await` / `return` が使える。直接 tool を呼べないという意味ではなく、公開設定によっては直接呼出しと併用できる。

コードは QuickJS の VM で実行され、Node API・直接の filesystem / network / timer はない。外部への操作は提示された `tools` や `models` などのホスト機能を通る。**VM の制約と、呼び出された tool や外部 MCP server の権限は別物**である。スクリプトが tool に渡した操作は実際に起こり、エラーでロールバックされない。実行前の許可と実行時の制限も別の境界である。原文は [Pi codemode](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/docs/codemode.md)。

```js
const results = await Promise.allSettled([
  tools.read({ path: "README.md" }),
  tools.bash({ command: "git status --short" }),
]);
text(results);
```

`tools.<name>(args)` は呼出し可能な tool を仲介する。`ALL_TOOLS` は候補一覧、`searchTools(query, { limit?, namespace? })` は検索、`describeTool(name)` は宣言、`describeNamespace(name)` は namespace の説明を返す。名前の JS 識別子に使えない文字は `_` に変わる。MCP のように説明へ一覧されない tool も発見できる。検索は権限を付与せず、呼出し可能な集合は登録・exposure・有効化で決まる。`text()` / `image()` / `console` / `return` が親の出力を作り、子の結果は自動的にはモデルに届かない。`store()` / `load()` は小さな JSON 状態を branch ごとに保持し、書込みはスクリプト成功時に保存される。詳しい制限と書式は原文を参照する。

## 有効化と tool の公開

Pi の CLI では codemode は組込み extension に**登録されるが既定では inactive**。`--tools +codemode`、`settings.json` の `"defaultTools": ["+codemode"]`、extension の `setActiveTools()` などで有効にできる。MCP の exposure が必要とする場合も自動有効化される。`defaultTools` の通常名は既定を置換し、`+` / `-` は追加・除外である。`--tools` 等に上書きされる場合がある。SDK 利用では codemode extension の登録と有効化を利用側が用意する。詳細は [Pi CLI](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/docs/cli.md#tools) と [settings](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/docs/settings.md#tools)。

有効時の `codemode.mode` は `on`（既定。直接宣言も維持）または `only`（直接 tool の宣言を隠し、codemode から呼ぶ）。宣言を隠すことと、実行できなくすることは異なる。Pi の [tool exposure](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/docs/extensions.md#tool-exposure) は次を区別する。

| exposure | モデルへの直接宣言と codemode からの到達 |
|---|---|
| `direct` | active なら直接宣言され、codemode からも呼べる |
| `model-only` | active なら直接宣言されるが、他 tool からは呼べない。codemode 自体はこれで、再帰実行できない |
| `codemode` | 登録中は codemode から呼べ、codemode の説明に載る。明示有効化しない限り直接宣言されない |
| `deferred` | codemode から呼べるが、その説明には載らない。検索等で発見できる |
| `hidden` | 登録されても到達不能 |

MCP の既定 exposure は `codemode` で、Pi はその tool を通常の codemode 説明に列挙せず discovery で探す。`tool_search` による直接宣言も別経路としてある。`--tools` は MCP を単純に全除外する設定ではない。server 別・tool 別の上書きや例外は [Pi MCP](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/docs/mcp.md#control-tool-exposure) を参照する。

## 親子イベントと引数

固定版の session では、`tools` の子呼出しは `ctx.executeTool()` から `runToolCall` に入り、直接 tool と同じ引数検証・hook・実行処理を通る。親自体も一つの tool call であり、親が許可されたことは子の許可を意味しない。概略は次の順序である（[nested runner](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/src/core/nested-tool-calls.ts)、[agent loop](https://github.com/earendil-works/pi/blob/v1.11.0/packages/agent/src/agent-loop.ts)、[session](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/src/core/agent-session.ts)）。

1. 子の ID `<parent id>/<n>` を作り、**要求引数**で記録を開始して `tool_execution_start` を出す。深いネストも同様に直接の親 ID が付く。
2. tool の `prepareArguments`、schema 検証を行い、成功した場合に `tool_call` hook を呼ぶ。その `event.input` は検証後の入力であり、`parentToolCallId` と子 `toolCallId` を持つ。検証失敗・未登録・abort などでは hook に到達しない場合がある。
3. hook が block しなければ tool を実行し、`tool_result` hook と `tool_execution_end` に進む。実装は hook handler を順に await し、途中 block なら後続 handler は呼ばれない。複数の子全体で hook の観測順と実行完了順が一致する保証ではない。

`tool_execution_start.args` / 保存済み record は検証前の要求、`tool_call.input` は準備・検証後の入力であり、同じとは限らない。子は transcript に独立した assistant tool call / tool result として追加されない。live event の ID、保存記録の ID、外部 UI / ACP の request ID は用途が異なり、同一視しない。

## 並列・結果・記録

スクリプトは `Promise.all` / `Promise.allSettled` を使えるが、Pi の実行設定または tool の `executionMode` が sequential の場合は子の実行が直列化される。並列の場合、発行順・完了順・承認応答順は一致するとは限らない。呼出しが失敗・拒否・引数不正の場合、通常は JS の promise が `Error` で reject する。一方、tool が output schema を持ち `structuredContent` を返す場合、**エラー結果でも structured 値に resolve する**実装である。`bash` の non-zero exit のように結果値側に失敗情報を持つ tool もある。成功扱いを一律に promise の resolve だけで判断しない。詳細は [codemode の executor](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/src/extensions/codemode/execute.ts)。

スクリプト失敗時も途中出力と error が返る。完了時に未完了の呼出しはキャンセルされ、await されない promise は捨てられるが、既に起きた副作用は戻らない。取消しが任意の外部操作の副作用を取り消す保証ではない。

### `nestedCalls` が残すもの

Pi は親の tool result message に、`ctx.executeTool()` による子・孫の **開始順の bounded record** を `nestedCalls` として保存する。項目は ID・名前・要求引数・status・duration・error 等であり、子の result 本文は保存しない。呼出しがなければ record は未設定。上限は [固定版実装](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/src/core/nested-tool-calls.ts) で以下のとおり。

| 制限 | 超過した場合 |
|---|---|
| 最大 256 call | 以降の record を落とし `complete: false` |
| 要求引数 1 call 8 KiB、合計 32 KiB | 該当引数を省き byte 数を記録し `complete: false` |
| error 500 文字 | error を切り詰める。これ自体は `complete: false` の条件ではない |
| 未完了 call | snapshot の `complete: false` |

`complete: true` はこの recorder が扱う call の件数・引数・完了状態に関する値であり、子結果全文、実行入力への変換後の値、親の表示出力、すべての内部処理や副作用を網羅した証明ではない。記録は操作の**要求**であり、実行されたこと自体や成功した効果を単独で証明しない。進行中の親には完成した `nestedCalls` はまだない。

### 親の出力と tool-call 外

親の出力はスクリプトが選んだ出力で、子の全結果の transcript ではない。既定 `max_output_tokens: 10000` は実装上 1 token を 4 文字とみなすテキスト予算で、超過時は先頭と末尾を残し警告を付ける。全文の一時ファイル保存に成功すれば本文にパスが示され、`details.fullOutputPath` も設定される。保存失敗時は失敗が本文に示され、全文パスは保証されない。これは実 tokenizer による厳密上限ではない。子 tool 自身も別途出力を切り詰め得る。

`models.classify` / `models.generateImages` は利用可能な場合、session の資格情報で非 LLM モデルを呼ぶホスト経路であり、`ctx.executeTool()` の nested tool call ではない。provider error は通常 `stopReason` / `errorMessage` で表される。codemode の `details.calls` はこれらの call 等を表示するための情報だが、引数 preview などに限られ、完全な transcript ではない。`nestedCalls` が complete でも `models.*` や tool の内部処理まで網羅しない。`searchTools`、`store` 等もすべてを子 tool call とみなさない。

## permission と sandbox の境界

Pi の子 `tools.*` は同じ tool pipeline を通るため、構成された `tool_call` hook は直接呼出しと同様に適用される。ただし hook があることは、すべての操作が ask になることや、すべての JS 内の処理が同じ制限を通ることを意味しない。`models.*` は上記の別経路で、MCP server の内部動作はその server 側の権限で行われる。tool が別のプロセス・ネットワーク等で行う動作まで、子 hook や VM が仲介する保証はない。

builtin Pi worker では permission-system が `tool_call` を受け、設定・gate に応じて allow / deny / ask を処理する。固定版は hook の `toolCallId` と tool 名を gate 情報に渡すが、常に ask が発生するわけではなく、複数 gate や転送もある。sandbox は対応する tool の実行時制限であり、permission とは独立する。対象・例外・実測は [動作制限](builtin-pi-worker-restrictions.md) と [sandbox の限界](builtin-pi-worker-security-limits.md) を参照。これらの builtin worker 固有の構成を conductor / operator-agent に一般化しない。

限定的な実測として、Pi 1.11.0・旧 permission-system 46.1.0 の実 Pi ACP fixture で、親 `fixture-codemode` と並列 write 子 `fixture-codemode/1`・`/2` の hook ID とローカル authorizer の ID・tool 名が一致し、応答を逆順にしても各 allow / deny に対応する副作用を確認した（[調査記録](https://github.com/otolab/agents-ensemble/issues/1037#issuecomment-7453034403)）。これは一時 authorizer と fixture の結果であり、任意の extension 構成、全 tool、UI の request ID、製品 model judge による並列判定の保証ではない。

## ensemble の適用

| 利用箇所 | 現行の接続 | 上記共通説明の適用範囲 |
|---|---|---|
| Pi conductor | internal extensions 有効時に MCP、`mode: 'on'` の codemode、tool search を登録。MCP での自動有効化を許す。headless 設定は `defaultTools` / `codemode` を無視する | 実際に有効化・公開された tool にのみ適用。利用者の Pi settings がそのまま conductor の有効化を決めるとは限らない |
| Pi operator-agent | builtin tools と user extensions を無効化し、MCP を `direct` で公開。ensemble は codemode extension を登録せず、MCP による codemode の自動有効化もしない | 現行の operator-agent に codemode が存在すると仮定しない。共通説明は Pi が codemode を提供する構成での設計参照 |
| builtin Pi worker | pi-acp を通じた Pi CLI と同梱の permission / sandbox / judge extensions を使う。初回配置 settings は `defaultTools` で codemode を有効化していない | CLI の既定、利用者の既存設定、MCP 等に応じ有効化が変わる。judge の現行制約は [モデル判定](model-judge.md) |

根拠は [conductor の session 作成](../packages/core/src/conductor/pi-conductor-agent.ts)、[headless 設定](../packages/core/src/conductor/pi-headless-settings.ts)、[operator-agent の設定](../packages/operator-agent/src/run-operator-agent.ts)、[builtin 初期設定](../packages/core/assets/pi/settings.json) と [配置処理](../packages/core/src/acp/pi-builtin-config.ts)。conductor の extension や tool の選択は構成に依存し、上記は任意の利用者拡張や BYO worker の制限を定義しない。

## 更新時の再確認点

Pi や permission-system の更新時は、上記原文と実装について、tool exposure・active 判定、子 ID / hook と検証の順序、並列化・取消し、`nestedCalls` の対象と制限、出力保存、`models.*` の経路を再確認する。ensemble 側の extension 登録・実効設定・sandbox / permission の適用範囲も確認し、実測を更新版の保証に流用しない。一般的な使用方法の詳細・VM のリソース上限は Pi 原文を優先する。
