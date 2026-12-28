# セッションメトリクス

> **正本:** `ensemble issue` の終了サマリ、usage、worker 状態などのメトリクス項目。出力チャネルは [session-logging.md](session-logging.md)、イベント型は [harness-events.md](harness-events.md) を参照します。

`ensemble issue` セッションで harness が収集・照会できる **統計・状態の正本一覧**。終了サマリ・TUI テンプレート・オペレータ向けツールが同じ語彙を参照する。

**関連文書**

| 文書 | 内容 |
|------|------|
| [session-logging.md](session-logging.md) | 出力チャネル・SessionLogger・終了 JSON の役割 |
| [harness-events.md](harness-events.md) | SessionLogEvent / SessionEvent・exit JSON との対応 |
| [architecture.md](architecture.md) | `SessionUsageTracker`・`get_session_usage` の配線 |
| [token-usage-semantics.md](token-usage-semantics.md) | LLM usage の source 別の意味、課金との違い、harness 集計の注意 |

**型の正本**

| 領域 | パス |
|------|------|
| 終了レポート | `ConductorSessionResult`（`packages/core/src/conductor/conductor-session.ts`） |
| CLI 終了 JSON | `formatIssueSessionSummaryJson`（`packages/cli/src/format-session-summary.ts`） |
| LLM usage 集計 | `SessionUsageSummary`（`packages/core/src/usage/types.ts`） |
| worker harness 状態 | `WorkerSessionStatusSummary`（`packages/core/src/runtime/worker-status.ts`） |
| SDK 課金 | `AgentUsage` / `UsageCost`（`@cursor/sdk` `usage-types`） |

---

## 1. 出力先の読み方

表の **出力先** 列は次の略称を使う。

| 略称 | 意味 |
|------|------|
| **TTY テキスト** | セッション終了時の人間向けサマリ（`formatIssueSessionSummaryText` → **stderr**。`--summary-format auto` で TTY 時に選択） |
| **終了 JSON** | プロセス終了時 **stdout** の JSON（非 TTY / `--summary-format auto` 既定。`formatIssueSessionSummaryJson`） |
| **`get_session_usage`** | conductor ツール（YAML 返却。`SessionUsageTracker.getSessionSummary()` と同型） |
| **`get_usage`** | conductor ツール（YAML。直近 1 ラウンド） |
| **`list_workers`** | conductor ツール（YAML。セッション worker 状態サマリ） |
| **`get_worker_status`** | conductor ツール（YAML。単一 worker 詳細） |
| **活動ログ** | TTY Ink Orchestration ペイン（`[harness]` / `[observation]` 等） |
| **SessionResumeStore** | `~/.ensemble/sessions/github.com/<owner>/<repo>/{agentId}.json`（resume 用 harness 状態。exit report ではない） |
| **open question YAML** | `~/.ensemble/sessions/github.com/<owner>/<repo>/{agentId}/open-questions.yaml`（Registry の正本。SessionResumeStore との移行仕様は [session-logging.md](session-logging.md#4-sessionresumestore-と-open-question-yaml)） |

**未取得時** 列: フィールド省略・`null`・エラー・推定のいずれか。終了 JSON と `get_session_usage` の tokens / cache stats / compaction count は同じ `SessionUsageTracker` のスナップショットを使い、conductor cost は同一の `enrichSessionUsageWithCost` 経路で揃える。

---

## 2. 終了レポート（`ConductorSessionResult`）

`SessionLogger.snapshot()` → `runConductorSession` の戻り値。CLI（`writeIssueSessionSummary`）は `--summary-format` に従い整形する。

| `--summary-format` | TTY | 非 TTY |
|--------------------|-----|--------|
| `auto`（既定） | テキスト → **stderr** | JSON → **stdout** |
| `text` | テキスト → stderr | テキスト → stderr |
| `json` | JSON → stdout | JSON → stdout |

### 2.1 識別・セッション結果

| フィールド | 型 | ソース | 出力先 | 未取得時 |
|-----------|-----|--------|--------|----------|
| `agentId` | `string` | SDK `ConductorAgent` | 終了 JSON・TTY テキスト（resume 用） | なし（常に設定） |
| `issueUrl` | `string` | セッション開始引数 | 終了 JSON | なし |
| `repoRoot` | `string` | worktree 解決後 | 終了 JSON | なし |
| `startedAt` | `number` | `SessionLogger` 生成時の `Date.now()`（Unix epoch ms） | 終了 JSON | なし |
| `durationMs` | `number` | 終了 snapshot 生成時の `Date.now() - startedAt` | 終了 JSON・TTY テキスト | なし。snapshot 以後の teardown は含まない |
| `stopReason` | `IssueLoopStopReason` | `session.stop`（`completed` / `error` / `cancelled` / `max_turns` / `interrupted`） | 終了 JSON・TTY テキスト | なし |
| `sendCount` | `number` | `conductor.send` 完了回数 | 終了 JSON・TTY テキスト・活動ログ（イベント本文） | `0` |
| `lastRunStatus` | `string` | 直近 `conductor.send` の SDK status | 終了 JSON | 最終 send 無し時は `'finished'` |
| `lastResult` | `string?` | 直近 `conductor.send` の応答末尾 | 終了 JSON | 省略 |
| `lastError` | `{ message, code? }?` | 直近 `conductor.send` 失敗 | 終了 JSON | 省略 |

shutdown 後の観測専用 `conductor.send`（`late: true`）は上記の終了 summary や固定済み usage / model snapshot を変更しない。

### 2.2 worker ラウンド・失敗

| フィールド | 型 | ソース | 出力先 | 未取得時 |
|-----------|-----|--------|--------|----------|
| `workerDispatches` | `WorkerDispatchResult[]` | 各 `worker.round` | 終了 JSON 内 `workerResponses`（CLI 整形） | `[]` |
| `workerFailures` | `WorkerFailureRecord[]` | 各 `worker.failed` | 終了 JSON の `workerFailureCount` のみ（配列本体は CLI 未出力） | `[]` |
| `workerDispatchCount` | `number` | `workerDispatches.length`（CLI 導出） | 終了 JSON・TTY テキスト | `0` |
| `workerFailureCount` | `number` | `workerFailures.length`（CLI 導出） | 終了 JSON・TTY テキスト | `0` |

`WorkerDispatchResult` の主フィールド（終了 JSON `workerResponses` 要素）:

| フィールド | 型 | ソース | 終了 JSON | 未取得時 |
|-----------|-----|--------|-----------|----------|
| `name` | `string` | profile worker 名 | ○ | — |
| `kind` | `string` | profile kind | ○ | — |
| `source` | `'harness' \| 'conductor'` | init / instruction 区別 | ○ | 既定 `'conductor'` |
| `stopReason` | `string` | ACP `session/prompt` | ○ | — |
| `responseText` | `string?` | ACP 応答全文 | `--include-full-response-text` 時のみ | 省略 |
| `responsePreview` | `string?` | `responseText` 先頭 N 文字（既定 240） | ○（既定） | 省略 |

### 2.3 オペレータ対話・エスカレーション

| フィールド | 型 | ソース | 出力先 | 未取得時 |
|-----------|-----|--------|--------|----------|
| `escalations` | `EscalationRecord[]` | `escalation.recorded` 蓄積 | 終了 JSON の `escalationCount` のみ | `[]` |
| `openQuestions` | `OpenQuestion[]` | `OpenQuestionRegistry` 終了スナップショット | 終了 JSON の `openQuestionCount` のみ | `[]` |
| `escalationCount` | `number` | CLI 導出 | 終了 JSON・TTY テキスト | `0` |
| `openQuestionCount` | `number` | CLI 導出（未回答は別途フィルタ可） | 終了 JSON・TTY テキスト | `0` |

### 2.3.1 モデル構成（`sessionModels`）

| フィールド | 型 | ソース | 出力先 | 未取得時 |
|-----------|-----|--------|--------|----------|
| `sessionModels` | `SessionModelsSummary` | 終了時 `buildSessionModelsSummary` | 終了 JSON・TTY テキスト | なし（常に設定） |
| `sessionModels.conductor` | `{ backend, configuredModelId, configuredReasoning?, lastUsedModelId? }` | CLI / API / config / env / 最後の conductor send | 同上 | reasoning 未指定時は省略 |
| `sessionModels.workers[]` | `{ name, kind, modelTag, acpPreset, model?, reasoning?, cursorFast? }` | profile + ACP spawn fingerprint | 同上 | worker 無し時 `[]` |

`configuredModelId` は CLI / API の明示値、環境変数、ensemble config、backend default の優先順で解決した値です。CLI と `runConductorSession` はこの値を conductor factory の create / resume に渡します。Pi の `settings.json` にある既定モデルは含みません。

直接 API でも `modelId` > `CONDUCTOR_MODEL_ID` > `ensembleConfig.conductor.model` > backend default の順に解決します。`default` / `auto` は backend の既定選択を表し、Cursor は Auto、Pi は Pi resource の `settings.json` にある既定モデルを使います。custom factory では config またはコード上の既定値だけで `default` になった場合、従来どおり `modelId: undefined` を渡して factory 自身の既定値を選べるようにします。API の明示値または環境変数が `default` / `auto` を選んだ場合は `'default'` を渡し、上位の選択を保ちます。いずれの場合も `configuredModelId: "default"` だけでは custom factory が選んだ具体的な model ID までは分かりません。

`configuredReasoning` は Issue 起動と直接 API では明示した `--reasoning` / `RunConductorSessionOptions.reasoning` > `CONDUCTOR_REASONING` > merged config、operator-agent では `ENSEMBLE_OPERATOR_AGENT_REASONING` > 選択 profile > `common.conductor` で解決した指定値です。未指定なら省略します。これは SDK / provider が最終的に適用した値の報告ではありません。Pi は選択 model が対応する値か確認し、Cursor は利用者の model catalog から parameter を解決してから conductor を起動します。

resume では `modelId` と `reasoning` を invocation ごとに再解決します。新しい `resume-feasibility` digest は保存時の `session.worktree` / `acp.defaultPreset` / `acp.pi.runtime` を示し、`conductor.model` / `conductor.reasoning` は対象外です。Pi runtime marker の違いも事前拒否には使わず、現在の設定で backend restore を試みます。scheme 省略 / `full` の旧 digest を含め、config digest と worker fingerprint の差だけでは resume を拒否しません。worker の model / reasoning / Cursor fast / env 情報は保存時設定の診断に使います。

`lastUsedModelId` は、今回の `runConductorSession` 呼び出し内で最後の conductor send が model ID を報告した場合だけ含む。最後の send が報告しなければ、それ以前の値は使わず省略し、TTY には「報告なし」と表示する。resume 前の run の報告は引き継がないため、再開後に send せず終了した場合も省略する。Pi は失敗時にも選択済みの model ID を報告することがあるため、報告値だけではモデルが実際に使用されたとは判断できない。

worker は未 attach の lazy worker も含め、セッションに登録された順に出力する。`model` は `modelTag` から解決して ACP 起動時に渡した要求値で、注入しない場合は省略する。Cursor では公式 CLI `--model` option へ渡す値で、この pass-through が ensemble の model-only 契約です。`reasoning` と明示した `cursorFast` も preset に渡した設定値です。ACP option の `currentValue` は adapter の報告値であり、実際に推論に使われた model / variant の記録ではありません。サマリは runtime model の attestation を示さず、その attestation も model-only 契約の条件にしません。TTY では `model` を「起動設定」、`reasoning` を「推論設定」、`cursorFast` を Cursor の fast mode として表示する。Cursor の明示 reasoning / fast、存在しない model key、モデル注入に未対応の preset は起動前にエラーとなり、終了サマリは生成されない。

---

`modelTag: lite` は team tier の慣習であり、Cursor fast mode を指定しません。Cursor の fast mode を表すのは別設定の `cursorFast` です。

### 2.4 TTY 終了サマリ例

`sessionUsage` があるときは、agent ごとに input / output tokens、取得できた cache 値、hit rate を同じ行に表示し、最後に `totals.tokens` の input / output だけを合計行として表示する。cache / hit rate の全体行は出さない。worker の ACP usage がない完了ラウンドは応答文からの推定を行末の `推定` で示す。失敗などで usage round が残らなかった消費分は含まれないが、usage ブロック末尾に記録範囲の脚注を出す。cache rate は取得できる項目だけ表示し、式は [token-usage-semantics.md §3.2](token-usage-semantics.md#32-集計値の読み方) のとおり。cost / compaction も取得できる項目だけ表示する。

```text
セッション終了 (completed)
  経過時間: 2分15秒
  conductor ターン: 3
  worker ラウンド: 3 完了 / 0 失敗
  モデル:
    conductor (pi): 設定 default · reasoning high · 報告 fixture-model
    worker implementer (implementer, codex): modelTag high · 起動設定 gpt-6.1-terra
    worker reviewer (reviewer, codex): modelTag default · モデル注入なし
  usage（記録済み）:
    conductor: 新規 input 2k · output 600 · cache read 400 · cache write 20 · hit 20%
    worker implementer: 新規 input 500 · output 120 · cache read 100 · cache write 0 · hit 33.3% · 推定
    worker reviewer: input 300 · output 200
    合計: input 3k · output 920
    ※ 記録分のみ。失敗などで未記録の usage は含みません。
  コンテキスト: 1% (100,000 上限)
  課金（取得できた conductor 実課金。worker 分は未算出）: $0.42 (raw $0.51)
  コンテキスト圧縮: 2 回
  未回答 open question: 0
  agentId: agent-1
```

cost 行は conductor から取得できた実課金だけを示す。worker が成功して token usage が記録された場合も、失敗して usage が残らなかった場合も、worker cost は取得できないため、セッション全体の金額として conductor cost を表示しない。cost 未取得時は行を省略する。

worker がモデル要求後に切断され、token usage が記録されない場合の表示例:

```text
セッション終了 (completed)
  経過時間: 8秒
  conductor ターン: 1
  worker ラウンド: 0 完了 / 1 失敗
  モデル:
    conductor (cursor): 設定 default · 報告なし
    worker implementer (implementer, codex): modelTag high · 起動設定 gpt-6.1-terra
  usage（記録済み）:
    conductor: input 1k · output 100
    合計: input 1k · output 100
    ※ 記録分のみ。失敗などで未記録の usage は含みません。
  課金（取得できた conductor 実課金。worker 分は未算出）: $0.42 (raw $0.51)
  未回答 open question: 0
  agentId: agent-1
```

## 3. LLM usage（`SessionUsageTracker`）

正本: `packages/core/src/usage/session-usage-tracker.ts`。conductor 各 `agent.send` は SDK `RunResult.usage`、worker 各 prompt は ACP `usage` または **推定**（`estimateTokenUsageFromText`）。

input / output / cache の source ごとの意味、provider 課金との違い、cache rate と context utilization の読み方は [token-usage-semantics.md §3](token-usage-semantics.md#3-harness-集計の読み方) と [§4.1](token-usage-semantics.md#41-cachehitrate-はトークン比) を参照してください。外部ツールとの field 対応は [§8](token-usage-semantics.md#8-外部ツールとの対応)、TTY / export の整形は [§9](token-usage-semantics.md#9-表示とexportの整形) が正本です。

### 3.1 セッションサマリ（`SessionUsageSummary`）

`get_session_usage` と `ConductorSessionResult.sessionUsage` は **同一形状**（`enrichSessionUsageWithCost` 適用後）。`buildResult` では usage round、cost、または信頼できる compaction counter があるときだけ `sessionUsage` を載せる（それ以外はフィールド自体を省略）。

| フィールド | 型 | ソース | 出力先 | 未取得時 |
|-----------|-----|--------|--------|----------|
| `tokenScope` | `SessionUsageTokenScope?` | tracker 固定値 `recorded-usage-only` | 終了 JSON・`get_session_usage` YAML / structured content・TTY 表示 | tracker の実出力では常に存在。利用側が構築する既存 summary では省略可 |
| `totals.rounds` | `number` | 記録ラウンド総数 | `get_session_usage`・終了 JSON | `0` |
| `totals.roundsWithUsage` | `number` | `usage != null` のラウンド数 | 同上 | `0` |
| `totals.tokens` | `LlmTokenCounts \| null` | usage が記録されたラウンドの合算 | 同上・TTY テキスト | `null` |
| `byAgent.conductor` | `SessionUsageAgentTotals` | conductor ラウンドのみ | 同上 | rounds `0`, tokens `null` |
| `byAgent.workers` | `Record<string, SessionUsageAgentTotals>` | worker 名別 | 同上 | `{}` |
| `byAgent.*.estimated` | `boolean?` | 各 agent の記録 usage に推定値が含まれるか | 同上・TTY | 旧形式では省略可。tracker は常に真偽値を返す |
| `context` | `SessionContextUtilization` | 下表 | 同上・TTY（limit 既知時） | 下表 |
| `cacheStats` | `SessionUsageCacheSummary?` | cache counters を報告した round から算出 | 同上・TTY（agent ごとの cache read / write 値があれば表示。hit rate は算出可能な場合のみ表示） | 全 round で cache fields が無ければ省略 |
| `compactionCount` | `number?` | 下記の backend 固有イベント | 同上・TTY | 信頼できる counter が無い backend では省略。Pi では `0` も counter 利用可能を表す値として返す |
| `cost` | `SessionUsageCost?` | conductor が報告した実課金。`scope: 'conductor-only'` | 同上・TTY・`get_session_usage` | 未取得時は省略 |
| `latestRound` | `SessionUsageRound \| null` | 最終ラウンド | `get_session_usage`・終了 JSON | `null` |

`tokenScope: 'recorded-usage-only'` は合計が実際の全消費量を保証せず、usage を取得・記録できたラウンドだけを集計することを示す。worker が正常に完了して ACP usage を返さない場合は応答文からの推定 usage が含まれる一方、usage round が残らない失敗 worker の消費分は含まれない。`totals` と `byAgent` は同じ scope に従う。

`SessionUsageSummary` の `tokenScope` と cost の `scope` は、以前の object literal を構築する TypeScript 利用者との互換性のため公開型では optional とする。`SessionUsageTracker` は `tokenScope` を、`enrichSessionUsageWithCost` は cost がある場合の `scope: 'conductor-only'` を、いずれも runtime 出力に常に含める。

`LlmTokenCounts`（合算・1 ラウンド共通）:

| フィールド | 型 | ソース | 備考 |
|-----------|-----|--------|------|
| `inputTokens` | `number` | SDK / ACP / 推定 | 常に存在 |
| `outputTokens` | `number` | 同上 | 常に存在 |
| `totalTokens` | `number` | 同上 | 常に存在 |
| `reasoningTokens` | `number?` | いずれかのラウンドにあれば合算に含める | 全ラウンド欠如時は省略 |
| `cacheReadTokens` | `number?` | 同上 | 同上 |
| `cacheWriteTokens` | `number?` | 同上 | 同上 |

`cacheStats` は全体・conductor・worker 名別に、cache counters を得られた round の値を集約する。cache hit rate の定義は次のとおり。

```text
sum(cacheReadTokens) / sum(inputTokens + cacheReadTokens)
```

この合計は `cacheReadTokens` が報告された round に限る。`inputTokens` は同じ round の値を使い、cache counter が無い round の input は分母に含めない。分母が 0 の scope では `cacheHitRate` を省略する。全 round で cache fields が無い場合は `cacheStats` 自体を省略し、0% と扱わない。`cacheWriteTokens` は報告された round のみを加算し、hit rate の式には含めない。比率は `0..1` の値で JSON / YAML に載り、TTY は百分率で表示する。

集計 token 数は SDK / ACP の usage と応答文から推定した worker usage が混在することがある。worker の ACP usage が無いラウンドでは `estimateTokenUsageFromText` の値を使う。

`SessionContextUtilization`:

| フィールド | 型 | ソース | 未取得時 |
|-----------|-----|--------|----------|
| `limit` | `number \| null` | `RunConductorSessionOptions.contextLimitTokens`（テスト・将来 SDK） | `null` + `limitUnavailableReason` |
| `usedInputTokens` | `number` | 全ラウンド `inputTokens` 累計 | 常に数値（`0` 可） |
| `percent` | `number \| null` | `usedInputTokens / limit`（上限既知時のみ） | `null` |
| `limitUnavailableReason` | `string?` | SDK 1.0.27 に context limit API 無し | limit 指定時は省略 |

### 3.2 ラウンド詳細（`SessionUsageRound`）

| フィールド | 型 | ソース | 出力先 | 未取得時 |
|-----------|-----|--------|--------|----------|
| `roundId` | `string` | harness 採番 | `get_usage` | — |
| `agentKind` | `'conductor' \| 'worker'` | 記録経路 | `get_usage` | — |
| `agentName` | `string?` | worker 名 | `get_usage` | conductor は省略 |
| `workerKind` | `string?` | profile kind | `get_usage` | 省略可 |
| `source` | `'harness' \| 'conductor'?` | worker prompt 由来 | `get_usage` | 省略 |
| `runId` | `string?` | SDK run ID（conductor のみ） | `get_usage` | 省略 |
| `modelId` | `string?` | SDK（conductor のみ） | `get_usage` | 省略 |
| `stopReason` | `string?` | send status / ACP stopReason | `get_usage` | 省略 |
| `usage` | `LlmUsageRecord \| null` | 下表 | `get_usage` | `null` |
| `recordedAt` | `number` | `Date.now()` | `get_usage` | — |

`LlmUsageRecord` = `LlmTokenCounts` + `source` + optional `piAcp`。Pi fork の部分 message 報告時は `piAcp: { usageComplete: false, measuredMessages, unmeasuredMessages }` が入る。metadata の不在は完全報告を意味しない。round は実行中のメモリにあり、終了 summary の round 詳細は最新のみ。Issue session の run 単位の集計 group は best effort で保存されるが、個別 round や `piAcp` は保存・復元されないため、保存履歴・export から部分報告の有無を特定できない。合計や TTY は metadata を集約・表示しない。詳細と制約は [token-usage-semantics.md](token-usage-semantics.md) を参照。

| `source` | 意味 | いつ |
|----------|------|------|
| `sdk` | `@cursor/sdk` `TokenUsage` | conductor `agent.send` で usage 報告あり |
| `acp` | ACP `session/prompt` の `usage` | worker で ACP が usage を返した |
| `estimated` | `estimateTokenUsageFromText` | worker で ACP usage 無し |

### 3.3 Conductor 課金コスト

`ConductorAgent.getUsage()` → `cost`。終了時と `get_session_usage` は `enrichSessionUsageWithCost` でマージ。

| フィールド | 型 | ソース | 出力先 | 未取得時 |
|-----------|-----|--------|--------|----------|
| `cost.scope` | `'conductor-only'?` | `enrichSessionUsageWithCost` が runtime で明示。worker cost を含まない | 終了 JSON・`get_session_usage`・TTY テキスト | cost ごと省略。公開型では後方互換のため optional |
| `cost.rawCostCents` | `number` | Cursor `AgentUsage.cost.rawCostCents` のセッション累計 | 同上 | **フィールド省略**（エラーにしない） |
| `cost.chargedCents` | `number` | Cursor `AgentUsage.cost.chargedCents`（割引・Cursor Token Fee 込み） | 同上 | 同上 |
| `runs[].cost` | `UsageCost?` | run 単位（`getUsage({ runId })`） | `get_usage` | 省略 |

Pi の `AssistantMessage.usage.cost` には `calculateCost` が `model.cost` の token 単価と usage から算出した推定値が含まれる場合がある。Pi 1.11.0 は provider が報告した合計を区別する `totalFromProvider` も持つが、ensemble は Pi の cost を `ConductorAgent.getUsage()` / `enrichSessionUsageWithCost` に渡さず、`sessionUsage.cost`・`get_session_usage`・TTY に載せない（[Pi v1.11.0 `calculateCost`](https://github.com/earendil-works/pi/blob/v1.11.0/packages/ai/src/models.ts)）。コスト欄は実課金を報告する backend 値がある場合だけ表示する。

worker cost は **表示しない（Issue #469 の方針 A）**。ACP の `PromptResult.usage` は token counts のみで、現行の worker usage record に model ID が無い。Pi の `models.json` にモデル単価を設定できる場合も、それを任意の ACP worker の provider / model に安全に対応付けられないため、単価を当てはめた推定は行わない。

補足（#1374）: TUI の `in … / out …` 行だけは、この方針の例外として表示用の推定コストを別概念で出す場合がある（仕様は [token-usage-semantics.md §4](token-usage-semantics.md#4-token-数と-provider-課金は別の情報) と [operator-input.md](operator-input.md)）。worker 推定では tiers は未対応で、tier付き worker は tier 単価を当てはめずベース単価で推定し `~$1.23*` と表示します。`*` は tier 単価を当てはめずベース単価で推定したことを示す注記マークです。実際に高単価 tier が適用されると過少になり得る参考値です。対象 round の推定が全て揃う場合だけ合算し、一つでも tier を無視した推定があれば合計にも `*` を付けます。cache write は保持時間別の内訳を取得できないため、5分・1時間を区別せず、全量にモデルの cache write 単価を当てて推定します。1時間保持分の単価が高い場合は過少になり得ますが、常に下振れするわけではなく、下限額ではありません。cache write に専用マークは付けず、tier を無視した round の `estimatedCostIgnoresTiers` は従来どおり `true` です。これは `sessionUsage.cost` には含まれず、終了サマリの課金行の意味も変えません。実使用モデルが確実に言える場合（builtin Pi worker、conductor）に限り、内訳と単価が全区分そろえば round 時点の推定額を固定して表示します。`sessionUsage.cost.scope` は常に `conductor-only` で、JSON / YAML 利用者にも cost が conductor 分だけであることを伝える。TTY も取得できた conductor 実課金を worker 分未算出と併記し、セッション全体の金額とは呼ばない。worker failure で usage round が残らない場合も同じ scope を保つ。

**注意**

- `RunResult.usage` / per-round tracker は **トークンのみ**。実課金 cost は backend が請求記録として報告する場合に限り `getUsage()` から取得する。モデル料金率による計算値は実課金 cost に含めない。
- billing 反映 lag のため **run 終了直後は cost が無い**ことがある（SDK 型コメント）。
- worker ACP は現状 cost 無し（TUI 行の表示用推定は上記補足のとおり別概念）。

### 3.4 Context compaction 回数

TTY の `コンテキスト圧縮: N 回` は、**組み込み Pi conductor で harness が観測した成功 compaction の件数**。`0` は「このカウンターが成功した Pi `compaction_end` を 1 件も受け取らなかった」という意味で、圧縮の試行が無かったことや、失敗・中断を含め圧縮イベントが一切起きなかったことの証明ではない。

Pi v1.11.0 の `AgentSessionEvent.compaction_end` は成功時に `result` を含み、失敗時は `result: undefined`、中断時は `aborted: true` を通知する（[event type](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/src/core/agent-session.ts)、[manual compaction](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/src/core/agent-session.ts)、[auto compaction](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/src/core/agent-session.ts)）。組み込み Pi backend は `result` があり、`aborted` でなく、`errorMessage` も無い `compaction_end` を受け取るたびにカウンターを 1 増やす。

**この件数に含めないもの**

- `entry_appended` の `compaction` entry。通常の成功通知ではなく、成功判定には `compaction_end` を使う。
- `compaction_end` に `result` が無い失敗、中断 (`aborted: true`)、エラー (`errorMessage` あり)。
- イベントが発生しなかった場合。たとえば自動圧縮が無効、設定された条件に未到達、または試行自体が無かった場合。イベントが harness に届かなかった場合も、このカウンターからは判別できない。
- **worker ACP** 内部のコンテキスト整理。これは conductor の Pi compaction counter とは別の backend / セッションであり、ここには集計しない。

この項目を計測するのは、`conductorBackend === 'pi'` かつ `conductorAgentFactory` の差し替えが無い場合だけ。したがって、カウンターが有効な組み込み Pi backend では成功イベントが 0 件でも `compactionCount: 0` が summary に残り、TTY に `コンテキスト圧縮: 0 回` を表示する。一方、**Cursor SDK とカスタム factory は計測対象外**で、`compactionCount` と TTY 行を出さない。Pi を選択していても factory を注入したセッションは対象外である。行が無いことは 0 回を表すのではなく、このサマリに利用可能なカウンターが無いことを表す。

**「0 回」の自己確認**

1. セッションの `~/.ensemble/sessions/github.com/<owner>/<repo>/<agentId>.json` にある `conductorBackend`（古い SessionResumeStore で省略されている場合は Cursor 扱い）と起動時の設定を確認する。Pi 選択でもカスタム `conductorAgentFactory` を使う構成なら、このカウンターは有効にならない。Cursor conductor では行が出ないのが想定どおり。
2. Pi の有効な設定で `compaction.enabled` を確認する。Pi headless conductor が SettingsManager に適用する `compaction.*` は [Pi headless 設定の対応範囲](config.md) の許可項目に限られる。無効なら自動圧縮イベントは期待できない。設定が有効でも、実際に条件へ達したことまではサマリで分からない。
3. `conductor ターン` と `コンテキスト: N%` を併せて見る。後者は記録された各ラウンドの `inputTokens` 累計を指定 context limit と比べた値で、現在の Pi prompt の占有率や圧縮閾値への到達を表さない（[§3.1 context utilization](#31-セッションサマリ-sessionusagesummary)）。ターンが少ない、または累計が低いなら未到達の可能性があるが、これだけで圧縮の有無は断定できない。
4. 試行の内容は TTY の活動ログで確認する。`conductor.compaction input` 行には `session_before_compact` から得た要約対象メッセージ数、`estimateTokens` による推定合計、`tokensBefore`、`isSplitTurn`、`reason` が出る。終了行には成功／失敗／中断が出て、成功時は Pi の `compaction_end.result` が公開する `usage` と `estimatedTokensAfter` も表示する。失敗時は入力診断の行に続いて Pi の `reason` と `errorMessage` が出る。

   Pi 1.11.0 は要約生成が失敗すると response の usage を共通 compaction event に含めない。また、`compaction_end` / `CompactionResult` に `stopReason` はありません。したがって、失敗時は入力規模とエラー文面までは確認できますが、失敗応答の usage / `stopReason` を使った原因の切り分けはできません。TTY の活動ログは保存されません。非 TTY では harness 行が stderr に出ます。終了 summary と `conductor-failures.jsonl` にこれらの compaction 詳細は含まれないため、必要な行は外部ログなどに残してください。

   LiteLLM などの proxy が出力を途中で制限していないか調べる場合は、次の順に確認する。

   1. 対象セッションで選択された provider / model ID を確認する。設定済み resource root の `models.json`（既定は user の `~/.ensemble/pi/models.json` と project の `<repoRoot>/.ensemble/pi/models.json`）で、`providers.<provider>.models[].id` または適用中の `modelOverrides` を確認する（[Pi resource root](config.md#pi-resource-root)）。
   2. proxy の管理画面・設定・運用担当者への確認を通じて、対象 model / route / deployment で実際に適用される出力上限を調べる。共通の default だけでなく model 別・route / deployment 側の上限と、上流 model 自体の最大値も確認し、そのうち最も小さい値を実効上限として扱う。
   3. 同じ provider / model 定義にある `maxTokens` と実効上限を照合する。値が異なる場合は `maxTokens` を実効上限に合わせる。`contextWindow` は入力窓の設定なので、出力上限の代わりにはならない。
   4. 設定反映後に同じ経路で compaction を再現し、成功時の usage と compaction 結果、または失敗時の入力推定値と `errorMessage` を見比べる。これらのログだけで失敗応答の `stopReason` や usage が得られるわけではない。

---

### 3.5 再開をまたぐ usage 履歴

`ensemble issue` は run（起動から終了まで）ごとに、従来の終了サマリ生成時点の token・source・モデル情報を固定し、停止処理後に session の `usage.json` へ best effort で保存する。既存 ownership の下で atomic に置換し、run ID が同じ場合は重複させない。保存先は `~/.ensemble/sessions/github.com/<owner>/<repo>/<conductorAgentId>/usage.json`（`ENSEMBLE_USER_ROOT` 設定時はその配下）で、POSIX では directory `0700` / file `0600`。Windows では利用者が ACL を制限する。`--resume` / `--continue` は新しい run として追加される。保存できなければ警告し、終了や所有権解放を妨げない。

`ensemble session export <conductorAgentId> --output <dir>` の `session/usage.json` に、保存済み run 履歴とそこから導出した agent 別・全体の input / output 合計を出力する。`status: not-recorded` は履歴がない旧 session であり、記録されたゼロと異なる。記録 run に token がなければ `totals: null`、ゼロ値の usage が記録された場合は数値のゼロとなる。

この累計は**保存された分のみの概算**。正常停止中でも snapshot 後に届いた usage や、保存失敗・異常終了で失われた run は含まれない。`includesEstimated` は推定値を含むかを別途示し、各 run の `groups` は source と conductor の報告モデルごとに分ける。報告がないモデルを補完しない。worker の `requestedModel` は設定上の要求で、実際の使用モデルを証明しない。新しい累計の `cost.status: unsupported` は cost 非対応を示し、ゼロを意味しない。既存終了サマリの conductor 実課金は変更しない。workspace session の履歴は対象外。

## 4. Harness worker 状態（runtime）

正本: `WorkerRuntime` + `list_workers` / `get_worker_status`（`packages/core/src/dispatch/worker-status-tool.ts`）。**終了 JSON には載らない**（TUI テンプレートパラメータとして参照）。

### 4.1 セッション集計（`WorkerSessionStatusSummary`）

| フィールド | 型 | ソース | 出力先 | 未取得時 |
|-----------|-----|--------|--------|----------|
| `runningCount` | `number` | lifecycle `processing` 相当 | `list_workers` | `0` |
| `attachedCount` | `number` | ACP 接続済み worker | `list_workers` | `0` |
| `attachInFlight` | `number` | attach 中 | `list_workers` | `0` |
| `workerFailureCount` | `number` | 失敗 worker | `list_workers` | `0` |
| `workers` | `WorkerStatusSummary[]` | 各 worker 状態 | `list_workers` | `[]` |

### 4.2 単一 worker（`WorkerStatusSummary` / `WorkerStatusDetail`）

| フィールド | 型 | ソース | `list_workers` | `get_worker_status` | 未取得時 |
|-----------|-----|--------|----------------|---------------------|----------|
| `name` | `string` | profile | ○ | ○ | — |
| `kind` | `string` | profile | ○ | ○ | — |
| `state` | `WorkerLifecycleState` | harness FSM | ○ | ○ | — |
| `queueDepth` | `number` | 待ち prompt 数 | ○ | ○ | `0` |
| `worktreePath` | `string?` | Issue worktree | ○ | ○ | 省略 |
| `workspacePath` | `string?` | ACP cwd | ○ | ○ | 省略 |
| `acpSessionId` | `string?` | ACP セッション | ○ | ○ | 省略 |
| `error` | `string?` | attach 失敗 | ○ | ○ | 省略 |
| `queuePreview` | `string[]` | キュー先頭 | — | ○ | `[]` |
| `preemptPending` | `boolean` | プリエンプト待ち | — | ○ | `false` |
| `cancelInFlight` | `boolean` | キャンセル中 | — | ○ | `false` |
| `lastFailure.error` | `string?` | `workerFailures` から結合 | — | ○ | 省略 |

TUI 表示語彙 `WorkerDisplayStatus`（`sleep` / `idle` / `running` / `failed`）は **別層**。runtime `sleeping` は未 attach、`idle` は attach 済みで prompt 待ち。reducer が lifecycle から導出（[harness-events.md §6](harness-events.md)）。

---

## 5. セッションポリシー・自律ループ（driver 内部）

| 名前 | 型 | ソース | 終了 JSON | ツール / TTY | 備考 |
|------|-----|--------|-----------|--------------|------|
| `autonomousTurns` | `number` | `ConductorSessionDriver` | **未出力** | `SessionView`（TTY 入力バインド） | オペレータ入力でリセット |
| `maxTurns` | `number` | `resolveMaxTurns(options.maxTurns)` | **未出力** | `SessionView`（`null` = 無制限） | `<= 0` は無制限 |
| `DEFAULT_MAX_ISSUE_TURNS` | `5` | `session-policy.ts` | — | — | CLI 未指定時の既定 |

`stopReason: 'max_turns'` は終了 JSON に載るが、**`autonomousTurns` / `maxTurns` の数値自体は exit report に含まれない**。

---

## 6. GitHub 監視

| 名前 | 型 | ソース | 終了 JSON | 活動ログ / イベント | 備考 |
|------|-----|--------|-----------|---------------------|------|
| `harness.github.update` | `itemCount: number` | poll 差分件数 | **未集計** | SessionEvent・活動ログ | セッション累計カウンタ **無し** |
| `harness.github.monitor_error` | `message: string`, `phase?`, `prNumber?`, `cause?`, `retryable?` | API 失敗（フェーズ単位） | **未集計** | 同上 | stderr は `message` のみ 1 行（後方互換） |
| `githubMonitor` cursor | `GitHubMonitorCursor` | SessionResumeStore のみ | — | — | exit report 対象外 |

終了サマリへの「GitHub 監視 N 件」は **現状取れない**（poll 差分はイベント単位のみ）。

---

## 7. resume 状態（メトリクス正本ではない）

| 保存先 / フィールド | 用途 | exit JSON との関係 |
|--------------------|------|-------------------|
| SessionResumeStore `conductorAgentId` | resume キー | 終了 JSON `agentId` と同値コピー |
| YAML `openQuestions` | Registry の正本 | 終了 JSON はスナップショット件数のみ |
| YAML `sequence` | 次の question ID を復元 | 終了 JSON には載せない |
| SessionResumeStore `openQuestions` / `sequence` | YAML 導入前後の互換コピー | 終了 JSON には載せない |
| SessionResumeStore `workers.*.acpSessionId` | worker 再開 | 終了 JSON には載せない |
| SessionResumeStore `githubMonitor` | poll カーソル | 終了 JSON には載せない |
| SessionResumeStore `updatedAt` | `--continue` のセッション選択 | 終了 JSON には載せない |

---

## 8. 関連コード

| パス | 内容 |
|------|------|
| `packages/core/src/usage/session-usage-tracker.ts` | ラウンド記録・`getSessionSummary()` |
| `packages/core/src/dispatch/session-usage-tool.ts` | `get_session_usage` / `get_usage` |
| `packages/core/src/dispatch/worker-status-tool.ts` | `list_workers` / `get_worker_status` |
| `packages/core/src/conductor/conductor-session.ts` | `sessionUsage` を `buildResult` に載せる |
| `packages/core/src/conductor/session/session-logger.ts` | exit report 蓄積 |
| `packages/cli/src/format-session-summary.ts` | 終了 JSON / テキスト整形 |
| `packages/cli/src/write-issue-session-summary.ts` | stdout / stderr への書き込み |

## 9. operator-agent の scheduling

`ensemble session scheduling-stats [--config <path>] --profile default --since 2026-01-01 --until 2026-02-01 --json` は選択 config namespace の `operator-agents/<profile>/scheduling-events.jsonl` と、その一世代前の `.1` を読みます。`--config` を省略すると従来の default namespace を読み、relative path は cwd 基準、`~` は home 基準です。profile を省略すると選択 namespace 内の全 profile が対象です。期間はイベント時刻の `--since` 以上、`--until` 未満です。期間外の report / batch も期間内の send との照合には使います。ファイルや不正行の修復は行いません。

記録は report の queue / ack、batch の commit / send、focus の設定・解除・保留を扱い、本文を含みません。ファイルは 5 MiB を超える前に一世代だけローテーションします。記録失敗や buffer の上限、プロセス停止、ローテーションにより欠落し得るため、集計は完全な監査ログではありません。イベントは最大 1000 件の送信待ちを持つ別プロセスへ渡し、専用の SQLite lock で複数 process の追記とローテーションを直列化します。profile の状態 lock は使用しないため、記録先の遅延や障害が scheduler の状態 lock や commit から send までの処理を待たせることはありません。通常終了時は最大 500 ms 待ってから writer を終了するため、遅延中のイベントも失われ得ます。writer の異常終了、強制終了、buffer の上限、専用 lock の取得失敗でも欠落します。

queued は期間内の queue 件数、sends は期間内の送信試行件数です。`initial` は選択時に frozen ID を持たなかった送信、`frozenReplay` は既存の frozen batch の送信です。後者は失敗後の retry と再起動・peer 回収後の replay を区別できず、送信前に停止した batch の初回送信も含みます。送信イベント自体に種別を持つため、それ以前の記録がローテーションされても分類できます。旧形式など種別がない記録は `unknown` です。再試行と複数 process の重複は別々に数えます。同一 ID の queue / commit 記録が重複した場合、照合には最初の記録を使い、重複件数を表示します。集約率は照合できた batch の report 件数の合計を全 send 件数で割るため、照合不能な send があると過小になります。待ち時間は照合できた各 send と report の `startedAt - firstQueuedAt` で、report type と focus による保留の観測有無ごとに nearest-rank の p50 / p95 / max を表示します。focus 保留は、その process の選択時点で focus を除くと別の report batch が選ばれる場合に記録します。watch pool の起動ごとに異なる識別子を保留と送信の両方へ付け、同じ profile・識別子・report ID の観測だけを送信に照合します。再起動や peer 回収では識別子が変わるため、以前の process の保留を引き継ぎません。識別子や判定根拠のない旧形式の保留は `focus.unverified` に数えます。対応する保留が見つからない送信は、旧形式・記録欠落・再起動を含め `unknown_deferred` とし、focus の影響なしとは断定しません。選択されなかった他の候補や別 process の状態も推測しません。欠落・不正行は `correlation` に示します。

`latencyByFocus` は送信開始時の状態を使い、report type ごとに `focused_session`（その report の session が focus 対象）、`other_session`（別 session が focus 対象）、`off`、`unknown` の p50 / p95 / max を示します。`latencyByFocusPresence` は前二者を `on` にまとめ、`off`・`unknown` と比較します。送信開始直前にその process の状態を snapshot し、送信中の focus 変更は遡及しません。旧形式や起動識別子・状態のない記録は `unknown` です。送信イベント自体が欠落した場合は集計できず、queue / commit の照合に必要な記録が欠けた待ち時間も除外されます。期間の選択には send イベントの完了記録時刻 `ts` を使い、待ち時間は `startedAt - firstQueuedAt` です。これは上記の focus による保留の観測とは別の軸であり、保留の未観測を focus off と見なすものではありません。

eligibility（threshold / 明示要求 / retry）、deadline（quiet / cap）、選択経路（focus / OQ / continuation / FIFO / idle aging）は別の判断です。理由が復元できない場合は `unknown` とします。cap の割合は期間内に commit された重複のない batch を対象とし、cap と quiet が判明した batch のみを分母とします。再送回数は割合に影響せず、同時成立・unknown は別に数えます。commit が期間外または保存対象から消えた batch は分母に入りません。分母がない場合は null です。focus timeout の割合は期間内の focus clear を分母とし、idle は候補数と記録された phase・経過時間・threshold を示します。
