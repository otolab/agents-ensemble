# Conductor へのメッセージの流れ

> **正本:** Issue session で情報が発生してから conductor Agent の入力となり、結果を扱うまでの、ソースを横断した基本経路。event 型は [harness-events.md](harness-events.md)、状態・遷移と利用者保証は [conductor-dispatch-lifecycle.md](conductor-dispatch-lifecycle.md) を参照する。

以下の §1・§2 は現行 TypeScript の経路、§3 は別途記録された判断と形式モデルとの対応を扱う。現在の実装を「そうあるべき」と導くものでも、判断や Lean の例を runtime の実装済み保証とするものでもない。Issue と結び付かない `ensemble run` も共通の session driver を使うが、Issue context と GitHub monitor は持たない。以下は主に Issue workflow を扱い、worker や operator-agent 自身への送信は別層として示す。

## 1. 誰から誰へ、何が届くか

```text
Issue context / profile ──► compiled system prompt / 初回 kickoff ────────┐
operator / Open Question ─► operator.message ─────────────┐              │
GitHub monitor ───────────► github.update / 接続復旧 ─────┤              │
worker / permission ──────► SessionEvent ─────────────────┤              │
harness monitor ──────────► permission.stall 等 ──────────┤              │
                                                         ▼              ▼
                                   SessionEventQueue / held → 選択・整形 → conductor.send
                                                                              │
                                                                              ▼
                                                                    Pi session / Cursor Agent
                                                                              │
                                               prompt_worker → worker 別 queue → ACP session/prompt

operator control ──► reconnect / recovery / shutdown（送信とは別の操作）
```

通常 event は conductor に判断材料を渡すためのものだが、queue に入っただけでは Agent に渡ったとは限らない。`operator.reconnect` は queue を使う control で、Agent の user message へ整形しない。図の Agent は Issue session の conductor であり、operator-agent や各 worker の Agent session とは別である。

| 情報の出所 | 現行の生成・受理と、Agent に渡す内容 | 所有・相関・境界 |
|---|---|---|
| 起動材料 | Issue の情報、profile、instructions を compiled prompt にする。Cursor は新規 session の初回 user send に compiled prompt を使い、Pi は native system prompt と別に Issue URL を含む kickoff を送る。resume は初回 send を省く。 | 初回は `initial` の send lease を使うが、通常の event 選択・batch ではない。Cursor bootstrap が `incomplete` のときは後続 event の request に compiled prompt を添える。初回 prompt は operator input の recovery snapshot に入れない。 |
| operator の通常入力 | TTY/TUI、初回 CLI 引数または `ENSEMBLE_OPERATOR_MESSAGE`、live UDS の message が入口。文字列を検査して `operator.message` にし、既定 `next`、または `idle` / `interrupt` を指定する。 | queue 受付は送信完了ではない。CLI/env の初回 operator message は上の初回 prompt と別 event。非 TTY one-shot は継続 TTY 入力や本文を確認できる recovery inbox を持たない。 |
| Open Question の回答 | operator の回答を registry に適用し、回答情報を整形して `operator.message` に載せる経路がある。UDS の通常 message は回答を暗黙に確定しない。 | 回答状態は Open Question registry / 保存経路、送信用 event は queue が所有する。回答の記録、queue 受理、conductor 送信完了は別段階。 |
| GitHub | monitor が Issue comment、PR review / review comment、CI 集約を検知し、summary、URL、本文 preview 等の item を debounce して `github.update` にする。 | item は stable ID を持つ。monitor の cursor と pending updates は resume store の保存対象で、一般の `SessionEventQueue` とは別。`finished` 等の条件を満たした後に item ID を ack する。poll の接続復旧も別 event。 |
| worker の結果・失敗・session 復旧 | worker runtime の結果・失敗を `ConductorInbox` が直列に通知し、session が `worker.completed` / `worker.failed` として enqueue。session 再作成・handoff に関する通知も enqueue される。 | result の worker 名・ACP session ID 等と、process 内の failure ID は別の照合情報。古い session の完了通知を拒む guard がある。worker failure の未確認管理は queue や permission の正本ではない。 |
| worker permission | ACP request を permission pipeline が判断し、defer された request を `permission.pending` にする。表示用に raw の秘匿・brief 等を整える。停滞時には monitor が別の `permission.stall` を生成する。 | request ID と waiter / pending registry が decision を待つ。送信前には現在の pending を確認して stale event を除く。通知の送信は permission の許可・拒否ではない。 |
| harness 内部 context | GitHub 接続復旧の通知は event として選択可能。設定された reflection は既に選択された message に添える。Pi の work-unit reminder は既存 request の context に追加される。 | reflection や Pi reminder は独立した queue member ではない。互換用 `conductor.recovery.report` 型はあるが builtin recovery は model 向け event を生成せず、operator 向け warning を使う。 |
| operator control | `/reconnect` は Agent への本文でなく再接続操作。`/recovery` の確認、`/close` / `/exit` は session 側の操作。`/interrupt` は本文を queue に入れ、進行中の send の cancel を試みる。 | cancel 要求だけでは対象 send の終了を意味しない。cancel 不能・失敗は warning 付き next 相当の扱い。UDS の通常 message と control API は区別する。 |

実装の入口は [`conductor-session.ts`](../packages/core/src/conductor/conductor-session.ts)、[`submit-operator-input.ts`](../packages/core/src/conductor/submit-operator-input.ts)、[`session-event.ts`](../packages/core/src/conductor/session/events/session-event.ts)、[`github-monitor.ts`](../packages/core/src/github/github-monitor.ts) と [`runtime/conductor-inbox.ts`](../packages/core/src/runtime/conductor-inbox.ts)。CLI と live UDS の利用条件・receipt は [operator-input.md](operator-input.md) と [live control API](live-open-question-control-api.md) を参照する。

conductor の `prompt_worker` は worker 名と instruction を **worker 側の** runtime に渡す。worker ごとの attach・queue・preempt・ACP `session/prompt` と、その結果を conductor に通知する `ConductorInbox` は上図の `SessionEventQueue` と別である（[`prompt-worker-tool.ts`](../packages/core/src/dispatch/prompt-worker-tool.ts)、[`worker-runtime.ts`](../packages/core/src/runtime/worker-runtime.ts)）。operator-agent も独立した Agent と queue を持ち、watch report と user input を自身の Agent に送る。そこから Issue conductor に UDS で message を送る操作は更に別の handoff である（[architecture](architecture.md#operator-層と-issue-セッション)、[lifecycle の operator-agent 節](conductor-dispatch-lifecycle.md#operator-agent-の局所判断と実行層)）。

## 2. 受理から結果まで

次は通常の Issue session event の経路であり、初回 send や reconnect control を選択済み event batch と同一視しない。細かな状態と停止条件は [lifecycle](conductor-dispatch-lifecycle.md) を正本とする。

1. **受理・保持。** producer が `SessionEventQueue` に event を入れる。queue と `DispatchHoldState.heldEvents` は session driver の process 内にあり、一般的な restart 後の復元を保証しない。GitHub cursor、Open Question、permission pending、worker runtime は各々別の所有者を持つ。`queued: true` は queue 受理であり、選択や Agent の処理完了ではない。
2. **選択・束ね。** driver は pending permission を照合し、stale 通知を除く。hold 中の対象は held buffer に移すが、operator message、reconnect、permission stall は hold を通る。selector は eligible な operator、permission、worker continuation、その他の優先順位と source key を用いて選び、通常 queue では同じ source の event をまとめる。hold 解除後の held buffer は別に裁定し、条件により異なる source を一束にする。`inform` は同じ source の trigger に同梱され、単独では trigger にならない。`idle` 入力は worker や送信可能な自律 event が落ち着くまで待つ。hold、turn 上限、availability、attention は独立しており、priority が他の gate を解除するわけではない。
3. **容量予約・lease。** 対話 TTY の recovery inbox が、選択された operator 原文に必要な容量を予約する。容量不足や lease を取得できない場合、選択だけで queue を消費しない。lifecycle は send / reconnect の単一 lease を所有し、attempt ID と caller 側の token で結果を照合する。source key は選択上の分類であり、永続 batch ID ではない。
4. **整形・最終検証。** 選択済み event を仮に不可視化し、operator text または YAML などを一つの user message に整形する。driver は選択参照や内容を再検証し、送信前の失敗を通常の送信成功とは扱わない。`conductor.inbound` や `conductor.send.started` は観測であり、provider が入力を受理した証拠ではない。
5. **除去・送信。** 仮除去を確定し、開始 marker の後に `ConductorAgent.send` を呼ぶ。Pi は `session.prompt`、Cursor は SDK の `agent.send` と結果待ちへ渡す。選択と送信呼出し、provider の受理、Agent による処理は異なる段階である。別の event が待っている間に追加されても、同じ送信に入るとは限らない。
6. **結果・後処理。** driver は結果を lease に settle し、履歴・観測・必要な recovery を扱う。Issue lifecycle の完了判定は `finished` / `completed` / `running` を扱う一方、GitHub pending item の ack は `finished` 等の別条件を使う。送信や ack の観測は tool の外部副作用の一回性を保証しない。shutdown 後の遅延結果は観測だけで、既に終結した lease を再 settle しない。

現行 runtime では未完了の選択済み入力を通常 queue に戻して自動再送せず、auth / transport error では同じ agent ID への reconnect を試みるが、元 prompt は自動再送しない。reconnect 成功だけでは confirmation や他の gate は解除されず、後続の queue 項目も条件を満たすまで待つ。対話 TTY の recovery inbox は実際に送った operator 原文だけを制限付きで process 内に保持し、初回 prompt や worker / GitHub payload 全体を保存しない。非 TTY one-shot は本文を確認できず、終了後の process-local queue は復元されない。`/recovery` の確認は保存された本文の再投入操作ではない。interrupt の要求と実際の send 結果は区別する。

経路の実装は [`conductor-session-driver.ts`](../packages/core/src/conductor/conductor-session-driver.ts)、[`session-event-queue.ts`](../packages/core/src/conductor/session/session-event-queue.ts)、[`format-session-event.ts`](../packages/core/src/conductor/session/format-session-event.ts)、[`conductor-send-reconnect.ts`](../packages/core/src/conductor/conductor-send-reconnect.ts) を参照する。event として観測されたこと、provider への到達、session log への記録、モデルが内容を判断に使ったこと、外部副作用の結果は互いに別であり、上記の各段階だけで後者を保証しない。

## 3. 判断と形式モデルとの対応

この節の「判断」は、コードから導く規範ではなく、既存の ADR と operator の回答に基づく。ADR 0098 / 0099 の形式上の Status は `proposed` だが、旧 ADR と衝突する範囲で新しい判断を優先する [#1117 の指示](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7533661978)と、各 ADR の現行本文を読む。0099 の 2026-12-11 の書き直しは中断 batch を保留・再送する初版を変更している。**判断の効力、形式的 Status、上部規則、下部モデル、現行 runtime は独立した軸**であり、一つから他を推定しない。

### 未完了 batch と reconnect

[ADR 0098](adr/0098-reconnect-batch-recovery.md) の判断では、通常 send の `failed` / `unknown` に対応する選択済み batch を、通常 queue に解体せず復旧対象として保持する。対象 batch・先行 attempt・reconnect の結果を照合し、一意に特定できなければ推測して送信・reset しない。対象を特定した明示 reconnect 成功では、その一操作につき対象 budget だけを一度 reset する。自動 reconnect は reset しない。残 budget と他の条件を満たすとき、同一 batch・同じ member と順序を保ち、新 attempt の request に復旧の経緯を添える。再接続の結果と復旧 send の結果は別で、接続成功は send 成功や有限時間内の進行を保証しない。

上部の [`ReconnectRedispatch` / `ReconnectOpportunity` / `ExplicitReconnectReset`](../formal/lean/Ensemble/DispatchRecovery/Interface.lean) はこの相関と条件付きの開始機会を記す。現行 TS は §2 のとおり元 prompt を自動再送せず、TTY の失敗控えも operator 原文に限る。下部の `stepConductor` の `inboxEvent.start` は対象 recovery gate のみの reconnect に限定した外側例外を持つが、内側の phase・attempt・hold 等の判定も必要であり、別入口 `batchSendRequested` と同一視しない。この inbox start 例外は現行 TS には未実装で、有限検査や静的対応は runtime 到達性・全域同値を示さない（[BRIDGE の下部形状](../formal/lean/BRIDGE.md#1118-の下部形状と未接続)）。

### batch のない初回 send

[ADR 0098 の初回経路](adr/0098-reconnect-batch-recovery.md#cursor-初回-send-に-batch-がない場合)では、通常の初回 send 失敗に復旧対象 batch がない場合、明示 reconnect 成功でその初回失敗に由来する confirmation を解除する。batch budget は変えず、送信が行われたとは表示しない。確認済み Cursor bootstrap が `incomplete` なら、次に eligible event があるときその request に compiled prompt を添える。event がなければ待ち、旧 Store の `unknown` は `incomplete` と推測しない。上部の [`NoBatchReconnect` / `NoBatchNextRequest`](../formal/lean/Ensemble/DispatchRecovery/Interface.lean) はこれらの条件を別々に表す。

現行 TS は reconnect 成功だけでは confirmation を解除せず、`/recovery continue` などの確認を別に扱う。下部には matching completed result と confirmation による attention 解除の遷移があるが、初回失敗後の対象に到達することや上部の no-batch 経路との一般的な接続は検証していない。attention に出口がないとは結論しない（[Send.lean](../formal/lean/Packages/core/src/conductor/transition-core/formal/Send.lean)、[BRIDGE](../formal/lean/BRIDGE.md#reconnect1055)）。

### interrupt の要求と取消の終結

[ADR 0099](adr/0099-interrupt-dispatch-reordering.md) の現行判断では、cancel 要求や API の成功 return だけで send 結果を確定せず、lease も終了したことにしない。要求時の対象 attempt と terminal `cancelled` を照合できた場合、それは正常成功とは別の取消終結であり、batch を送り直さない。normal は終結し、durable は ack 保存待ちとなる。適用される対象の復旧停止は ack 保存確定まで維持する（[#1180 の回答記録](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7616382782)）。取消の budget 訂正と gate の終了根拠は [ADR 0101](adr/0101-dispatch-budget-gate-boundaries.md) を参照する。

cancel 不能・失敗は警告付き `next` fallback とし、`failed` / `unknown` または照合不能は取消と推定せず通常の復旧に従う。interrupt 専用の新たな hold は設けず、既存 hold と gate は維持する。短い整合区間中の入力は受理・保持して区間後に適用し、その時点の send を対象とする。reconnect 操作自体は cancel 対象ではない。

この判断は backend が入力を LLM 処理前に conductor の session log に記録し、cancel で消さないことに依存する。ensemble が各 send で検証済みという保証ではない。部分実行や tool の副作用は残りうる。上部の [`ResultCorrelation` / `CancelTermination` / `StartCorrelation`](../formal/lean/Ensemble/DispatchRecovery/Interface.lean) と下部の局所遷移は、実行層による対象・結果の相関供給や backend の前提を証明しない。

### 受理・結果・通知整理・ack

queue の受理、send 結果、worker failure 通知の整理、GitHub item の ack、durable batch の delivery ack は異なる。GitHub monitor の pending 保存を、一般の durable batch 保存と呼ばない。上部の [`WorkerFailureNotification`](../formal/lean/Ensemble/DispatchRecovery/Interface.lean) は、対象 batch member の pending failure を同じ attempt の `finished` / `running` で整理し、`failed` / `unknown`、照合済み取消、送信開始では保持する条件を記す。これは durable ack の条件ではない。

現行 TS は Issue send の完了判定に `finished` / `completed` / `running` を用い、対象 worker failure を整理する一方、未確認 attempt は operator の `/recovery continue` でも整理する。この process-local 管理を上部条件と同一視せず、一般的な runtime 到達性も推定しない。下部の batch send 結果は `completed` 時に選択 member の failure ID を `workerFailuresDelivered` として出すが、inbox result 入口は同じ出力を生成せず、TS の管理との対応は未確認である。最新 0099 の「取消後に通知の後日確認を不要にする」という判断は、上記 backend の入力記録前提に依存する。通知整理、session log の記録、delivery ack の保存確定は別であり、前提が満たされることや通知が最終的に届くことは証明されていない。

下部では、内側が batch と理由を照合して受理した committed discard に基づき、外側の対象 recovery stop のみを解除する局所規則もある。driver が保存確定を正しく入力し、不明時に結果入力を抑止することが前提であり、上記 reconnect の inbox gate と同じ stop lifecycle の証明ではない。restart と budget の詳細な判断は [ADR 0088](adr/0088-conductor-durable-inbox-recovery-contract.md)、[ADR 0091](adr/0091-conductor-uncertain-send-retry-budget.md)、対応・未接続は [BRIDGE](../formal/lean/BRIDGE.md) を参照する。
