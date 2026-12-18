# Conductor dispatch lifecycle

> **正本:** Issue workflow の conductor dispatch における状態の所在、遷移、利用者に説明できる契約。ソースから Agent までの基本経路は [conductor-message-flow.md](conductor-message-flow.md)、send failure と recovery inbox の詳細は [conductor-auth-reconnect.md](conductor-auth-reconnect.md)、入力操作は [operator-input.md](operator-input.md)、観測イベントの型と出力先は [harness-events.md](harness-events.md) を参照する。

この文書は現行 TypeScript の transition core と実行層の責務・接続を記録する。Lean の下部契約は [Contract.lean](../formal/lean/Packages/core/src/conductor/transition-core/Contract.lean) の局所射影であり、TypeScript との機械的同値性、追加遷移の検証、上部への trace refinement や外部 provider まで届く性質の証明は主張しない。現行の限定モデル分析は [Composition.md](../formal/lean/Ensemble/Bridges/Composition.md)、共通の抽象的な性質は [Ensemble/Flow/](../formal/lean/Ensemble/Flow/README.md) を参照する。

## 将来契約の参照

[ADR 0088](adr/0088-conductor-durable-inbox-recovery-contract.md) は、Issue workflow の永続 inbox と process 再開後の recovery に関する将来契約を記録する。[ADR 0091](adr/0091-conductor-uncertain-send-retry-budget.md) はそのうち、自動 send の retry budget の計上単位と、3単位相当の閾値で停止・operator 案内を行う意味だけを部分 supersede する。3単位は実 invocation 数の上限ではない。ADR 0088 のその他の batch / inbox / recovery 判断は維持する。いずれも現行 runtime には未実装である。ADR 0091 の durable retry key、marker の保存・commit protocol と restore caller は確定しておらず、現行の process-local recovery を restart recovery とみなさない。本文書の以下の状態・遷移・保証は現行挙動の記述であり、ADR 0072 のうち Issue workflow の durable inbox・restart recovery・batch delivery 境界は ADR 0088 により部分的に supersede された。ADR 0072 の本文は当時の判断記録として維持し、operator-agent の watch report 契約など対象外の範囲も維持する。

## 状態の正本

`ConductorDispatchLifecycle.state` は複数の状態をまとめた表示である。send lease、接続状態、batch と recovery gate の正本を一つの表示値が持つわけではない。selector、dispatch hold、permission、operator 用 recovery snapshot も別の所有者を持つ。

| 状態 | 正本と更新主体 | 範囲・永続性 |
|---|---|---|
| conductor lease・接続状態・normal batch | `ConductorDispatchLifecycle` が transition core の `lease`、`agentStatus`、batch、budget と stop gate を持つ。Driver が attempt / batch を照合して `begin*` / `settle*` を呼ぶ。通常 batch の選択 member は lifecycle owner に保持する | process 内の状態。`state` は導出表示で、queue が空または項目が eligible であることを意味しない。接続状態は provider の次の send 受理を保証しない |
| 受理済み SessionEvent | `SessionEventQueue`。producer が enqueue し、Driver が選択済み batch を send lease 取得後に除去する | process 内の queue。一般的な resume / restart 後の再配送は契約しない。legacy waiter API は matching event を直接返すが、本番 Driver は batch selection を使う |
| dispatch hold と `heldEvents` | `DispatchHoldState`。`set_dispatch_hold` の tool 経路が hold を切り替え、Driver が queue から hold 対象を buffer し、解除後に再選択する | Driver 内のメモリだけにある。SessionResumeStore には保存しない。hold 中も operator message、operator reconnect、permission stall は held buffer を通らない |
| batch の直前 source と continuation 消費状態 | `runConductorSessionDriver` の `dispatchBatchState`。selector の結果後に Driver が更新する | Driver 実行中だけの選択状態。queue や lifecycle の正本ではない |
| permission request の生存 | `PermissionPipeline.pending` | `permission.pending` event の payload だけでは現在も pending か決めない。Driver は dispatch 前に pipeline を参照して stale event を queue / held buffer から除く |
| worker 実行数・worker outcome | `WorkerSession.runtime` と worker inbox / event producer。Driver は runtime の running count を停止判定に使い、outcome event は queue を通す | event の受理と worker の実行状態は別の状態。queue 受理だけでは worker outcome の dispatch を意味しない |
| Open Question | `OpenQuestionRegistry` とその永続化経路 | Driver は未回答数を停止判定に使う。回答を operator message として queue に入れる処理は別の handoff |
| recovery snapshot と send 前 reservation | `ConductorRecoveryInbox` | operator が確認できる対話 TTY 実行では process-local。本文、上限、寿命、shutdown 時の扱いは [ADR 0072](adr/0072-conductor-dispatch-lifecycle-and-recovery-boundary.md) と [conductor-auth-reconnect.md](conductor-auth-reconnect.md) を参照 |
| 未送信 attention の隔離参照 | `unsent-attention` の process-local registry。driver / operator conversation が拒否時に選択参照を渡す | 同一参照を process 終了まで強く保持し、normal core / queue に戻さない。永続化・restart 復元・自動再送はしない。通常の runtime API ではなく隔離専用の entry point |
| turn / send counters | `runConductorSessionDriver` の値。driver は初期値を受け取る option を持つ | 本番 session の process 再開では `SessionResumeStore` に保存・復元せず、0 から数え直す。振り返りの保留状態も持ち越さない。in-flight lease、queue、held buffer も復元しない |
| Cursor bootstrap gate | session / resume state の `cursorBootstrapState` と Driver 内の pending 判定 | `unknown` / `saving` は operator の判断を待ち、`incomplete` は次に選ばれた新しい dispatch へ compiled prompt を添える。送信成功で完了を記録する。詳細は [conductor-auth-reconnect.md](conductor-auth-reconnect.md) を参照 |
| session shutdown | session が所有する `AbortSignal` と operator close / exit の mode。Driver は signal を受け取り、自律 loop の停止とは別に扱う | `shouldStopIssueLoop` の成立は process close を意味しない。shutdown / post-loop の区別は [ADR 0013](adr/0013-process-lifecycle-vs-autonomous-loop.md) を参照 |

### 導出状態の読み方

| 見える状態 | 意味 | 意味しないこと |
|---|---|---|
| lifecycle `ready` / `canDispatch` | active lease、接続状態、batch の停止条件を基に導出する | queue の項目が eligible、dispatch hold が解除済み、turn 上限内、send が開始可能、とは限らない |
| Driver の batch wait | queue / lifecycle / recovery inbox の変化または shutdown を待ち、再選択する | 恒久的な `idle` 状態ではない。wake 後の選択、send、完了も保証しない |
| Issue loop stop | `shouldStopIssueLoop` 等が自律処理の停止を判定した | post-loop 待機を含む session や process の終了とは限らない |
| `conductor.send.started` | `agent.send` の準備中、最終 pre-send 検証前の観測イベント | 実際に `agent.send` が呼ばれたこと、provider が入力を受理したこと、処理が成功したことを示さない |

## 現行 lifecycle の遷移

下表は現行コードの責務境界を示す。selector の結果、Driver の状態更新、外部 I/O の結果を同じ「dispatch」イベントとして扱わない。

| 段階 | trigger / guard と処理 | 状態の正本・停止時の所在 |
|---|---|---|
| 受理 | operator / worker / permission / GitHub 等の producer が `SessionEventQueue.enqueue` を呼ぶ。`operator.message.send` の UDS 成功応答は queue に受理されたことを示す | queue が受理後の process-local 項目を持つ。`queued: true` は conductor dispatch receipt ではない |
| 待機・保留 | lifecycle が send 不可なら Driver は待ち、明示 reconnect は別経路で扱う。dispatch hold 中は hold 対象 trigger を `heldEvents` に移す。dispatch 前に stale permission を除く | hold / queue / lifecycle が独立している。held buffer と queue は一般に process restart へ引き継がれない |
| eligible 判定・選択 | `selectDispatchBatch` が dispatch mode、turn policy、idle message gate、source priority、continuation に基づいて純粋に候補 batch を返す | selector 自身は queue / lifecycle を更新せず、選択結果だけを返す。recovery inbox が operator input を保持する場合、Driver は send 前 reservation を試みる。容量不足なら event を queue に残して再選択を待つ |
| send 開始 | `beginSend` が lease を取得し、Driver は選択 event を provisional に不可視化する。`conductor.send.started` callback の後で最終検証と除去確定を行い、core に `send.started` を伝えて `agent.send` へ進む | `ConductorDispatchLifecycle` が active attempt を所有し、取り出した batch は lease payload / Driver の send 処理にある。selection は send 開始と同義ではない |
| send 結果 | `settleConductorDispatch` が result と workflow policy を解釈し、reservation を release または recovery snapshot に commit してから lease を settle する。Issue workflow は `finished` / `completed` / `running` を完了扱いにする | 未完了 normal batch は owner に保持し、照合済み reconnect 後に他の条件を満たせば同じ member を復旧送信する。対象 attempt の `cancelled` は照合済み interrupt として別に扱う。shutdown で結果を得なければ外部 send や副作用は確定しない |
| reconnect | 明示 `/reconnect` は `beginReconnect` 後に外部 adapter を実行し、結果を `settleReconnect` に渡す。自動 reconnect は対象 batch / attempt と相関する | 成功自体は配送確認ではない。条件を満たす通常 batch は同じ member を復旧送信し、hold と他 gate を維持する |
| recovery 照会 | `/recovery list` / `show` / `clear` は snapshot や process-local な保持 batch を照会する | 表示・参照の解除は送信、batch の破棄、ack、gate 解除ではない |
| loop / session 停止 | Issue loop の stop 判定後も TTY post-loop では Driver が待機しうる。shutdown signal は Driver の wait / send wait を中断し、session teardown へ渡す | loop stop、shutdown 要求、provider 側 send の終端、process teardown は別状態。`operator.message` の `interrupt` と session shutdown も別の操作 |

### 選択から send 開始まで

現行 TS では少なくとも次の境界を区別する。

1. `selectDispatchBatch` が queue snapshot から候補を返す。
2. `waitForDispatchBatch` が inbox reservation を確保し、候補を Driver に返す。容量不足なら queue を変更しない。
3. `runConductorSessionDriver` が `beginSend` で lease を取り、reservation を確保できなかった場合や lease を取れなかった場合は queue を消費しない。
4. lease 取得後に選択 event を provisional に不可視化し、同期 callback と `conductor.send.started` 通知を行う。最終検証に成功したら queue / held から選択参照だけを確定除去し、core の `send.started` を経て外部 `agent.send` に進む。通知だけでは最終検証や provider 呼び出しを証明しない。
5. send result を受けて settle / inbox commit / worker outcome acknowledgement を行う。core は caller の共有 payload を再検証せず、保持している attempt 制御に結果を反映する。

この差は「候補が選ばれた」「send を開始する状態を commit した」「外部 agent.send が呼ばれた」「send が完了した」を区別する。`SessionEventQueue` から除いたことだけで provider の受理や完了を推論しない。

選択後、provider 呼出し前に共有値が不正・変更されて安全に準備できない場合は **未送信**として同一参照を通常 queue / held から隔離し、予約を解放し matching lease を abort する。`/recovery list` と対話 TTY の `/recovery held-show <id>` で所在と選択時の operator input を確認できる。隔離入力は requeue / 自動再送せず、process 終了後には復元しない。非 TTY では対話確認できない。隔離の表示を delivery receipt とせず、未送信の保持を normal batch の結果不明 recovery と混同しない。

### 停止・割り込み時の項目の所在

| 停止する位置 | 項目・状態の所在 | そこからは言えないこと |
|---|---|---|
| 選択前、または batch wait 中 | queue / held buffer に残る。shutdown signal は wait を解除する | process が終了すれば、これらの process-local event が resume 後に復元されるとは限らない |
| 選択・reservation 後、`beginSend` 前 | 通常の shutdown では event は queue / held buffer に残り reservation は release される。不正に変化した選択値は未送信 attention registry に隔離する | 選択されたことは lease 取得や send 開始を意味しない |
| `beginSend` と queue / held buffer からの除去後 | lease payload と in-flight send 処理が保持する。send 中に到着した別 event は queue に残る | shutdown / cancel が provider の処理を確実に止めたこと、結果や副作用が確定したこと、除去済み event が再送されることは言えない |
| send result settle 後 | 完了 event は workflow の完了処理へ進む。未完了 normal batch は owner に保持し、対話 TTY では operator input の snapshot も保存する。snapshot commit 例外は所在を通知し、owner の照合済み復旧を妨げない | snapshot は別の送信元や delivery ack ではない。shutdown 中の failure capture は抑止され、process teardown 後の保持は保証しない |

`delivery: 'interrupt'` は operator message が進行中 run の cancel を試す指示で、session shutdown signal ではない。cancel 成否は send result として扱い、queued operator message はその後の選択へ回る。`/close`、`/exit`、SIGINT / SIGTERM は session lifecycle の操作であり、operator message の優先度や `set_dispatch_hold` を変更する操作とは別である。

provisional queue removal は開始時に queue listener を通知し、finish では追加通知しない。held removal は開始直後に Driver が可視件数を通知する。finish の core `dispatchHold.remove` が返す `dispatchHoldChanged` effect は発行せず、既存の通知順序と再入点を維持する。開始と finish の間に別項目が到着すれば、両時点の件数は異なりうる。

### 待機・hold・上限の解除

`selectDispatchBatch` の優先順は、eligible な `operator.message`、`permission.pending`、直前 worker source の一度限りの continuation、その後に静的優先度である（[ADR 0014](adr/0014-conductor-dispatch-batch-coalescing.md)）。`idle` operator message は active worker やほかに送信可能な event がある間は候補にしない。`next` は次の選択で operator message を最優先にし、`interrupt` は進行中 run の cancel を試すが、cancel 成功や即時送信を保証しない。

dispatch hold は自動解除しない。`permission.pending` と通常 trigger は hold 対象だが、`permission.stall` は hold を通り抜けて低優先度で選択可能である（[ADR 0056](adr/0056-permission-stall-dispatch-hold.md)）。max-turns は worker / GitHub などの自律 event を抑える一方、operator message、reconnect、permission 回復などの既定例外がある。turn 上限、hold、agent status、batch の stop gate、worker / permission / open question の状態は別々に判定する。

自律ターンは、当該 prompt の正常完了を backend が観測したときだけ加算する。Pi は今回の開始・最終 run の正常 stop・非取消 settle と prompt の resolve を用い、履歴 fallback や `agent_end` 単独から成功を推測しない。Cursor は SDK `run.wait()` の `finished` を用いる。これは既存の lifecycle 完了 status と別の計上用観測であり、provider の副作用や形式的な runtime 適合の証明ではない。結果不明、失敗、取消、未呼出し、shutdown 後の遅着は加算せず、復旧送信も正常完了した場合のみ加算する。reconnect / `conductor.recovery.report` だけの制御通知は従来どおり免除する。

operator 入力を含む batch は、`agent.send` に進んだ場合に結果を問わず reset し、加算しない。明示 `not-invoked` と実 send 前 hook 例外では reset しない。reset は provider による受理・配送成功を示さない。初期入力を含まない bootstrap の正常完了は 1 であり、別 queue の初期入力は次の送信まで未配送のままである。非 TUI の上限後は graceful down に移行する（[ADR 0105](adr/0105-autonomous-turn-limit-graceful-down.md)、[ADR 0106](adr/0106-turn-reset-and-stop-confirmation.md)）。

### 上限到達時の admission と停止境界

`SessionClosingGate` は `running → closing` の一方向状態と monotonic な開始時刻・60秒の期限を所有する。driver は有限上限への到達時、内部計上の反映と同じ同期区間で gate を閉じ、既存の lease settle 後に完了通知を発行する。resume 時点ですでに上限に達していれば bootstrap 判定や queue 選択の前に閉じる。明示的な `useTui: false` にのみ適用し、TUI・無制限・直接呼び出しの未指定は既存動作を維持する。

| 境界 | gate 閉鎖後 |
|---|---|
| driver の bootstrap・通常 send・permission 例外・reconnect / recovery | 現在の lease を settle し、次の選択・送信を開始しない |
| operator binding / UDS の入力・回答 | 明示拒否し、先に受理した queue / held を消費しない |
| conductor tools / worker start・新規指示 | 新たな呼出しを拒否。開始前に別の await を挟む restart / recreate は再確認する |
| ACP に上がった permission | inbox waiter を即時 deny（拒否 option がなければ cancelled）、pending を回収し、後着も deny。同期 decision は fulfill 時に確定し、すでに確定した allow は覆さない。async decision は fulfill 前なら未決として deny |
| 未配送の所在 | session result の `closing` は queue / held の operator 件数、lifecycle 所有 batch の状態・件数、隔離済み未送信 attention の件数、recovery snapshot 数、gate 閉鎖時の resident / attaching の worker 指示件数を本文なしで記録する。所有者間の重複や結果不明を delivery 確認とみなさない |

worker runtime は gate 閉鎖と同じ同期区間で通常業務の再開を禁止し、進行中の業務ラウンドを捕捉する。lease settle 後に対象を並列に cancel し、旧 prompt の終結後に別の停止 prompt を送り、その `end_turn` のみを停止応答の確認とする。idle / sleeping worker に停止 prompt を送らず、新たな attach も起こさない。開始済 attach / init や recovery は通常業務へ進ませず、期限までの収束を待つ。中断された recovery は停止未確認として扱う。

permission の否決対象は、停止 prompt を含め ACP にエスカレーションされた要求である。worker 内で完結する auto allow は変更せず、既決 allow や実行済み副作用を撤回しない。

共通 60 秒は gate 閉鎖から旧 prompt の終結・停止応答・開始済 attach / init の収束を待つ期限であり、全 worker に並列適用する。期限後の応答で判断を成功に変更せず、未確認時は既存の force teardown に進む。接続 close と force teardown に要する時間はこの期限とは別であり、CLI 全体が 60 秒以内に終了する保証はない。

`closing.workerStop` は対象・確認・未確認数、timeout、attach / init 収束を表し、`closing.connectionClose` は接続 close の別結果である。共有 bridge や close 失敗は確認済みとせず、close 失敗で session が例外終了する場合は teardown の AggregateError に `closing` を保持する。`closing.teardownConfirmed` は他の teardown 失敗も区別する。CLI は全停止・収束と接続 close・teardown を確認できた場合に 0、未確認や closing 中の例外では 2 を返す。stderr の `[closing]` は gate 時点と teardown 前の所在・件数を本文なしで示す。closing 中に disposer や observer が失敗しても残りの cleanup を試み、原因を集約する。終了前 snapshot を取得できない場合は件数を推測せず取得不能と表示する。これらは配送保証でも Issue 解決や外部副作用の完了証拠でもない。非 TUI 子 process 検査では config / profile / brief / 一部 GitHub 入力と conductor / ACP が fake であり、実 provider・全子孫 process・TUI PTY の非退行は証明しない。

照合済み reconnect 後の normal recovery も、保持された全 member に既存 turn 条件を適用する。保持順のうち条件を満たす最初の batch を元の ID・member のまま選び、hold / gate / capacity を迂回しない。元 batch が上限で待つ間は通常 selector の既定例外を選べる。復旧も通常候補も選べないときは既存 idle loop policy に従い、継続なら変更通知を待ち、停止なら保持 batch が未配達で process 終了後に復元されないことを警告する。直近 send に由来する loop 結果と、保持 batch の配達は別である。TUI や本文 inspection の有無を turn 条件や停止判定に使わない（既存の capacity 判定は別）。非TUI 全体の終了仕様を新たに定めるものではない。これは Driver の局所実装であり、固定下部が復旧 batch に turn 条件を適用すると証明したものではない。

fake agent と barrier により、再接続と同じ batch の復旧 send、後続 queue、hold と snapshot 所在の一部経路を検査している。接続成功後も他の gate により待つ場合がある。有限テストは実 provider の全障害、無期限の公平性や再開期限を証明しない。[#847](https://github.com/otolab/agents-ensemble/issues/847) の operator watch pool orchestration 境界、[#839](https://github.com/otolab/agents-ensemble/issues/839) の operator clock 注入境界は別の責務であり、conductor の配線で再分解・再実装しない。

## TypeScript の関数対応

C-1 の責務表として、現行の読み書きと外部境界を対応づける。core の snapshot は各 owner の値の射影であり、queue・inbox・外部 service の第二の正本ではない。

| 現行関数 / 型 | 現行の責務 | core / 実行層の境界 |
|---|---|---|
| [`packages/core/src/conductor/conductor-dispatch-lifecycle.ts`](../packages/core/src/conductor/conductor-dispatch-lifecycle.ts) — `ConductorDispatchLifecycle.beginSend` | guard を満たす場合に単一 send lease を作り listener を起こす | reducer が扱う lease 状態の更新 |
| 同ファイル — `ConductorDispatchLifecycle.beginReconnect` | 他の lease がない場合に reconnect lease を作る。send の dispatch gate は使わない | reducer の reconnect 開始 |
| 同ファイル — `ConductorDispatchLifecycle.settleSend` | lease を検査して解放し、完了・failure class・agent status・batch 状態を更新 | reducer が扱う send result |
| 同ファイル — `ConductorDispatchLifecycle.settleReconnect` | lease を検査して解放し、availability を成功結果に合わせる | mock reconnect result の reducer 入力 |
| 同ファイル — `ConductorDispatchLifecycle.automaticReconnectSucceeded` | 成功した自動 reconnect を batch / attempt / generation に照合 | 復旧可能性を更新し、無関係な budget reset はしない |
| 同ファイル — `ConductorDispatchLifecycle.inspectNormalBatch` | owner の batch と attempt に一致する metadata と operator input を取得 | 照会のみ。batch や gate を変更しない |
| 同ファイル — `ConductorDispatchLifecycle.wake` | 状態変更なしで listener に通知 | 実行層の wake 通知。domain state ではない |
| 同ファイル — `settleConductorDispatch` | workflow ごとの完了判定、recovery reservation の release / commit、lifecycle settle をまとめる | reducer の result rule と inbox effect を切り分ける |
| [`packages/core/src/conductor/session/dispatch-hold.ts`](../packages/core/src/conductor/session/dispatch-hold.ts) — `createDispatchHoldState` | driver-local hold state を作る | core state 初期化 |
| 同ファイル — `bufferDispatchHoldEvents` | hold 対象 event を到着順に held buffer へ移す | queue / hold state transition |
| 同ファイル — `pruneStalePermissionEvents` | `PermissionPipeline.pending` を正本として stale permission を queue と held から除く | permission liveness を入力 event として明示 |
| [`packages/core/src/conductor/session/session-event-queue.ts`](../packages/core/src/conductor/session/session-event-queue.ts) — `SessionEventQueue.enqueue` / `snapshot` / `removeEvents` / `replaceQueue` / `subscribe` | event の受理、選択用 snapshot、選択済み項目の除去、change notification。legacy waiter も提供する | event storage adapter。永続 queue ではない |
| [`packages/core/src/conductor/session/select-dispatch-batch.ts`](../packages/core/src/conductor/session/select-dispatch-batch.ts) — `selectDispatchBatch` | policy を満たす event の source と batch を純関数で選ぶ | selector / scheduling decision。送信を実行しない |
| 同ファイル — `dispatchBatchStateAfterSend` | 直前 source と次の continuation を記録 | scheduler state transition |
| 同ファイル — `markContinuationConsumed` | worker continuation の一回分を消費済みにする | scheduler state transition |
| [`packages/core/src/conductor/conductor-session-driver.ts`](../packages/core/src/conductor/conductor-session-driver.ts) — `runConductorSessionDriver` | turn / stop 判断、選択、reservation、lease、queue 除去、非同期 send、result settle、wait を束ねる | policy・attempt・実行層 shutdown 観測は core step に渡し、Promise / wait / I/O と既存 callback は実行層に残す |
| 同ファイル — `waitForDispatchBatch` | lifecycle / hold / permission を見て選択し、inbox reservation を確保または wait する | selection と reservation effect。timer / subscription wait は実行層 |
| 同ファイル — `runEventConductorSend` | `conductor.send.started` 通知、最終検証、provider 呼び出し、reject の `send_rejected` への変換 | callback と I/O は実行層。検証後の `send.started` と最終 `send.result` は lifecycle を介して core に戻す |
| [`packages/core/src/conductor/conductor-send-reconnect.ts`](../packages/core/src/conductor/conductor-send-reconnect.ts) — `sendConductorWithReconnect` / `reconnectConductorAgent` | agent send、close / resume と callback、失敗 prompt の非再送 | 実行層。手動 reconnect の開始・結果と自動 reconnect の availability は lifecycle の core step に渡す。transport 内部は core に持たない |
| [`packages/core/src/conductor/session/dispatch-hold-reminder-monitor.ts`](../packages/core/src/conductor/session/dispatch-hold-reminder-monitor.ts) — `createDispatchHoldReminderMonitor` | snapshot・時計の採取、poll timer、通知と shutdown cleanup | hold / deadline / tick の判断は core。timer と callback は実行層 |
| [`packages/core/src/conductor/session/dispatch-mode.ts`](../packages/core/src/conductor/session/dispatch-mode.ts) — `DispatchMode` / `sessionEventDispatchMode` / `canTriggerConductorDispatch` / `isTriggerSessionEvent` | telemetry / inform / trigger の分類。inform は単独 batch を起こさない | event normalization / eligibility input |
| [`packages/core/src/conductor/session-policy.ts`](../packages/core/src/conductor/session-policy.ts) — `shouldStopIssueLoop` | SDK result、worker / permission / open question 等から Issue 自律 loop の停止を判定 | pure policy。process shutdown とは別 |
| 同ファイル — `canDispatchConductorSend` | turn 上限到達後も送れる event type の例外を判定 | pure eligibility rule |
| 同ファイル — `autonomousTurnsAfterConductorBatch` | operator message を含む batch で reset、reconnect / recovery report のみの batch では維持、それ以外で increment する turn counter を計算 | pure counter transition |

`runConductorSessionDriver` 全体は pure reducer ではない。`Promise`、`AbortSignal`、listener、外部 agent、reconnect、event logging、recovery inbox I/O と session shutdown を含む。選択や reservation を実際の send・結果・外部副作用と同一視しない。

## operator-agent の開始 marker

`runTtyConversation` は選択・reservation・send lease の後、watch commit と最終検証を行い、committed batch の user / report 全 occurrence を位置付き DTO にする。user の provisional finish 後、`sendOperatorWithReconnect` は callbacks と `agent.send` の method / receiver を準備し、`markOperatorSendStarted` を呼んでから捕捉した method を一回呼ぶ。marker の observation は runner の local return であり、外部通知や delivery receipt ではない。attempt は lifecycle instance 内、position は batch 内の名前であり、reportId は存在する場合の実値を保持する。

marker と agent 本体到達の間には call の throw、callable proxy、process crash 等の隙間がある。marker は provider の受理・処理・完了、SDK 内部の各試行、UDS 受理を意味せず、#855 / ADR の実 send 開始との厳密な対応も未証明。最終検証前の `conductor.send.started` ログや結果後の `batch.sent` と同一視しない。同一 attempt の重複 start は effect を再生成し、既存 `abortUnsent` は開始 field を guard しない。runner の一回の呼出し構造は API 全体の exactly-once / pre-start-only 保証ではない。型と対応の限界は [BRIDGE](../formal/lean/BRIDGE.md#operator-の-send-開始-marker) を参照する。

marker 自体が失敗した場合は agent を呼ばず、finish 済み user を rollback せず参照を未送信 registry に隔離し、予約 release・matching lease の `abortUnsent` を既存 `holdUnsent` で試みる。report の durable freeze は巻き戻さない。cleanup は best effort であり、process crash や cleanup failure 時の無条件の保持・解放は保証しない。helper 準備の getter 失敗と send の同期 throw / reject は従来の `send_rejected` unknown として扱う。

## 入力 EOF と session 停止の現行実装

以下は現行 CLI のコード経路を記したもので、EOF 時の終了を利用者に約束する契約ではない。

`ensemble issue` / `ensemble run` の通常 TTY 実行は `useTui = interactive && tty` により `createIssueSessionTuiHost` を選び、Ink の入力欄から submit する。host は submit を `OperatorInputBindingApi.submit` へ渡し、`/close` と `/exit` は `conductor-session.ts` の submit 分岐から `requestOperatorShutdown` を呼ぶ。一方、TUI host / view には stdin の `end` を session shutdown に結ぶ処理がない。

別の binding `bindAsyncOperatorInput` は readline の `line` event を処理するが、readline の `close` を shutdown 要求へ変換する listener は登録しない。通常の CLI TTY 経路はこの binding ではなく上記の Ink TUI を使う。返す disposer が readline を閉じるのは session teardown 時であり、入力 stream の EOF を teardown に結び付けるものではない。

そのため、TTY の post-loop 待機が有効なときは、stdin EOF だけでは `requestOperatorShutdown` や Driver の shutdown signal は発生しない。`waitForOperatorExit` が有効なら、Issue 自律 loop が止まった後も Driver は event を待ちうる。EOF 後はその入力経路から追加操作を送れないが、EOF 自体が session を閉じるわけではなく、他の event や UDS / process signal による終了経路は別に残る。プロセスが必ず終了する、または無期限に残るとはここから断定しない。非 TTY の one-shot は継続入力 binding と post-loop 待機を持たず、別の停止条件で動く。

`operator-agent` の `runTtyConversation` は stdin `end` を `inputEnded` に反映する別プロセスの経路である。その挙動を Issue CLI の conductor session の EOF 処理と同一視しない。

## 利用者に説明できる保証と限界

| 契約 | 利用者に言えること | 言えないこと・根拠 |
|---|---|---|
| operator message の受理 | UDS の `queued: true` は event queue への受理を示す。通常入力は選択されるまで queue に残る | dispatch / conductor の読了 / 完了 receipt ではない。queue と held buffer の一般的な restart durability はない |
| failure 後の再送 | Issue の未完了 normal batch は通常 queue に戻さず、照合済み reconnect 後に条件を満たせば同じ member を復旧送信する。watch report は別契約で、失敗を観測した runner と保存期限を引き継いだ再送では、観測から5秒未満は当該 frozen batch を再送しない | hold 等による遅延に上限はない。保存前の crash や期限をまだ引き継いでいない独立 peer はこの下限の対象外。at-least-once であり内容 dedupe や外部副作用の重複防止は保証しない |
| reconnect と recovery | reconnect 成功と復旧 send の結果は別に扱う。確認専用の二重 gate はない | reconnect 成功だけで後続 dispatch が可能・成功とは限らない。他の hold、turn policy、gate が残りうる |
| 失敗内容の保持 | 対話 TTY の recovery inbox は実際に dispatch した batch の operator-authored input を制限付きで保持する | 非 TTY での本文確認、process 終了後の復元、queue 全体の永続化、任意 event の保持は保証しない |
| dispatch hold / 待機 | hold と各 gate は独立している。permission stall は hold 中も回復判断の契機になりうる | hold の自動解除、即時 dispatch、固定時間内の解除は保証しない |
| #855 の回復可能性 | `RecoveryPossible` は回復操作に加えて send / reconnect の環境結果や時刻を含む有限経路の**存在**を述べる | 環境が成功すること、その経路を実行すること、配信または有限時間内の回復を保証しない |
| #855 の進行性 | `SchedulerFair` は対象が以後ずっと eligible な無限実行を前提に、scheduler がいつか選ぶ条件付き性質。`ReconnectResumes` / `HoldExemptDelivered` にも他の停止要因が介入しない条件がある | 実時間期限、無条件の公平性、有限実行での進行、send 完了や tool effect 成功は保証しない。有限実行だけでは無限実行の性質が空虚になりうる |
| #855 の重複・保持性 | 再 dispatch は、最新の結果に対応した明示的な経路に限る（`DispatchRecovery/Interface.lean` の `NoUnjustifiedReplay`）。結果不明後の、process 再開時の `restartRecoveryDispatch` と、自動 retry budget が3単位相当の閾値に達したときに TTY operator が選ぶ `operatorResend` は、同じ ID を使う別 event として `Flow/BatchRecovery.lean` の `BatchRecoveryStep` に表す。明示 resend が失敗確定した後、operator が改めて選ぶ場合も同じ tag を使う。両経路とも Issue #909 で承認された To-Be であり、現行 runtime は未実装。失敗確定後の同一 abstract ID の再 dispatch を一律に禁じていた `NoAutomaticInputReplay` は、reconnect 成功時に失敗 batch を再送する ADR 0098 / 0099 と衝突するため、上部から削除した | abstract `EventId` はモデル内の受理項目を追う名前で、現行 `SessionEvent` の永続 ID でも本文 equality でもない。event tag は呼び出し元が与える前提であり、実際の process 再開・budget 閾値への到達・TTY 操作を検証しない。形式性質は batch identity・永続化・実 invocation 数の上限・operator 操作の実装・外部副作用重複防止を証明せず、現行 TypeScript 全体への実行可能性も示さない。`BatchRecovery.lean` と `DispatchRecovery/Interface.lean` の接続は未証明 |

上表は現行 runtime の限定的な保証であり、有効な判断の全体を示すものではない。[ADR 0098](adr/0098-reconnect-batch-recovery.md) は通常 batch の相関済み reconnect 後の復旧送信を定め、[上部規則](../formal/lean/Ensemble/DispatchRecovery/Interface.lean)はその条件を記す。ADR の Status、判断の効力、実装状況は別である。旧判断との優先関係は [#1117 の記録](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7533661978)、局所的な下部と実装の対応・未接続は [BRIDGE](../formal/lean/BRIDGE.md#reconnect1055) を参照する。上部規則や下部の有限検査は runtime の到達性・一般適合を証明しない。

Issue #855 は元の `NoAutomaticInputReplay` を含む性質文面への operator 合意を記録した。この性質は ADR 0098 / 0099 と衝突するため、その後 Lean から削除した。Issue #909 は、process 再開時の delivery-unknown recovery と、retry budget の閾値に達した後に operator が選ぶ明示 resend をそれぞれ承認した。`Flow/Core.lean` の `Event` の docstring にある「3回上限到達後」は、ADR 0091 に沿った3 budget 単位相当の閾値を示す抽象的な説明として読む。Flow の状態は budget や count を持たず、`operatorResend` は呼び出し元が与える event tag なので、遷移や property は閾値に達したことも実 invocation 数も検証しない。明示 resend 後に operator が改めて選ぶ経路も従来どおり含む。この読み替えは文書間の意味をそろえるもので、property の条件や theorem は変更しない。これは他の性質の合意や、現行 runtime での restart recovery・operator 明示 resend の実装を意味しない。

## Transition core と実行層

Transition core は純粋な一段遷移として、概念上 `step(state, event) -> (nextState, effects)` の形を持つ。`effects` には外部 action と trace observation を別々に含める。Lean と TypeScript は構文を揃える必要はないが、state の意味、step の入力・出力、観測対象の振る舞いを揃え、event trace を照合できる形にする。core の遷移だけを Lean / TS の二重記述対象にする。

### State / Event / Effect の形

| 型 | 含める値 | 役割 |
|---|---|---|
| `State` | lifecycle lease / agent status / stop gate、抽象 queue item と status、dispatch hold / held、selector continuation、turn policy、eligible / stop guard に必要な permission・worker・Open Question・bootstrap の投影、時刻サンプルと hold reminder の次回期限 | core が所有する決定的な状態。実際の queue object や service instance ではなく、遷移に必要な値だけを含める。投影の入力源は現行 owner のままとする |
| `Event` | `arrival`、operator operation / shutdown input、scheduler の `schedule(selection)`、実行層から戻る `sendStarted(attempt)` / `sendResult(attempt, outcome)` / `reconnectResult(outcome)`、明示 `tick(time)` | core への一回の入力。`tick(time)` は実行層が取得した時刻を渡し、hold reminder の期限到達を判断する。ID は trace 内の項目 / attempt の対応づけに使い、現行 wire API の安定 ID を意味しない |
| `Effect.actions` | `startSend(attempt, payload)`、`startReconnect(attempt)`、operator notification、hold reminder 通知 | reducer が実行層に依頼する作用。外部 I/O が実行・成功したこととは区別する |
| `Effect.observations` | `accepted`、`scheduled`、`dispatched`、`discarded`、recovery 等の状態変化を trace で照合する観測 | action の実行とは別の出力。#855 の `Observation.dispatched` は実 send 開始を指す意味のまま保つ |

上表は意味上の形であり、具体的な union 名とは一致しない。選択の観測と `send.started` は別である。現行 Driver は `startSend` を確認し、最終 pre-send 検証・provisional removal 確定後、`agent.send` 呼び出し直前に `send.started` を core へ渡す。実行層の `conductor.send.started` callback はそれより前である。返却 / reject は `send.result` として戻す。`reconnect` も core は開始要求と成功 / 失敗結果だけを扱い、close / resume や transport の内部過程を表現しない。

現行の dispatch hold reminder は、hold が始まった時刻から interval 後に通知し、通知後はその時点から次の interval を数える。monitor は poll ごとに実際の `visibleHeldEvents` の件数を採取し、core の `tick(time, heldEventCount)` に渡す。件数は非負の安全整数として検証し、架空 event や別の件数 state は作らない。clock / poll timer / shutdown listener と callback は実行層に残る。hold の再設定では期限を延ばさず、解除で期限を消す。callback 成功後に期限を更新し、callback の例外・再入と timer cleanup は従来順序を維持する。

通常の有限値は検証付き core wrapper を使う。公開 monitor が従来受け付けた非有限 clock / interval / deadline、および有限加算の overflow では、同じ主 reducer を wrapper なしで呼ぶ互換経路を使う。非有限 state が残る間は互換経路を続け、有限に戻れば通常 wrapper に戻る。件数検証は両経路で行う。これは非有限値を wire boundary の一般的な有効値にするものではない。

TypeScript core の `session.shutdown` は原因を知る入力として mode（`close` / `exit` / `signal`）を記録するが、現行 session からこの event への接続はない。Driver が受けるのは drain 後の合成 shutdown signal であり、原因を推測せず `session.executionShutdownObserved` の cause-independent `stopExecution` action を既存の安全点で扱う。session 側の shutdown intent、Open Question drain、Driver の停止観測は別である。選択・reservation 後、lease 取得前に signal を観測した場合は reservation を解放し、項目を queue / held に残す。reservation は inbox が所有し reducer state には含めない。

lease を取得した後は別の境界になる。core の `startSend` は元 payload を参照のまま渡し、その直後、callback / await を挟まず core lease を payload-free control に移す。caller の lease が payload と token を保持し、結果 / 未送信 abort は共有 payload の後からの mutation に依存せず attempt を処理する。Driver は選択項目を provisional に不可視化し、同期 callback・通知・最終検証・除去確定の後に `send.started` を core に伝え `agent.send` を呼ぶ。同期 callback が再入して shutdown を要求しても、Driver はその間に shutdown を再確認せず send 呼び出しへ進む。shutdown で待機を打ち切った結果は unknown として終端し、遅延結果は observation のみとする。provider 側の受理・完了は保証しない。

architect との相談を踏まえ、具体実装の複数遷移（選択、reservation、lease 取得、実 send 開始）を抽象 `.schedule` に写す案を候補として残す。この案では `Observation.dispatched` を実 send 開始として保ち、選択時の観測へ読み替えない。ただし、この抽象化が成り立つことや Lean / TS の整合は現時点で証明されていない。中断・停止・無限待機を含む全 trace の対応と、必要となる公平性条件の検証が別途必要である。今回、公平性条件も #855 の性質も追加・変更しない。次の Lean / TS モデルでこの対応を前提にする前に、差分と未証明条件を conductor / operator が確認する。ここに挙げた型は契約の初版であり、具体的なコード union や wire format の確定ではない。

| core に属する値 | execution layer に属する値・処理 |
|---|---|
| lease / agent status / stop gate、queue 上の抽象項目、hold、turn counter、明示された event と result | Promise、`AbortSignal`、listener、timer、実時間 clock、agent / provider API、reconnect 内部処理、queue / inbox I/O、永続化、TTY / UDS、SessionLogEvent emission |
| 到着・operator operation・send / reconnect result・明示 tick・選択に関する遷移と guard | 実際の到着順、イベント通知、timer 発火、SDK call の開始・完了、cancel / shutdown race を core の外部入力へ変換する |
| 遷移で生じる effect の種類と payload の意味 | effect を実行し、得られた結果だけを対応する result event として core に戻す |

reconnect はモックとして開始と成功 / 失敗の結果だけを表す。認証、close / resume の内部段階、transport の retry、成功確率はモデル化しない。

選択 / schedule と実 send 開始は別段階として扱い、選択だけで provider send の成功や完了を意味させない。一方、#855 の `ScheduledDispatches` は `.schedule id` の遷移内に、実 send 開始を指す `Observation.dispatched` を要求する。具体遷移列を一つの抽象 `.schedule` に対応づける案はあるが、中断・停止・無限待機を含む全 trace と公平性を検証していないため、現時点で同値性や整合を証明したとは言えない。#855 の性質や `dispatched` の意味を変えず、この抽象化候補と未証明条件を明示する。operator 合意の記録差も未解決であり、どちらの記録も書き換えない。

形式化の方法論は [ADR 0092](adr/0092-contract-based-three-layer-formalization.md) と [contract-layers.md](contract-layers.md) を正本とする。下部 `Contract.lean` は send の要求・開始・結果・確認、明示 reconnect と外部 availability 更新、inbox、operator 開始 marker の局所射影を扱う。reconnect 成功直後と後続の availability 維持は別であり、自動 callback の相関の引き受け手は未確認である。詳しい対応と未接続は [BRIDGE](../formal/lean/BRIDGE.md#reconnect1055) を参照する。下部は mode 付き shutdown 要求と実行停止観測を別の入力・状態として扱い、後者の `stopExecution` action を表す。ただし payload-free control 移行、実 send 開始と marker の厳密対応、未送信 abort、実行層からの shutdown 観測の配線、reminder snapshot / timer 実行との接続は検証していない。上部から下部を導出せず、未接続はそれだけで失敗条件にしない。trace 照合は個別 trace の比較であり、全 trace・公平性・Lean / TS の全域一致、I/O 成功、配送期限、外部 effect の exactly-once を証明しない。

## Conductor と operator のイベント契約

この契約は主体間の意味上の境界であり、新たな wire schema や共有 mutable state ではない。Issue session の conductor core はその dispatch state の正本であり、operator 側が代わりに所有しない。以下の表は Issue session の operator binding・ログを含む。operator-agent 自身の model send と、別 Issue session との実 handoff は後の表で区別する。

| 向き・事象 | 生成者 | 受け渡す意味 | 状態の正本 / acknowledgment の限界 |
|---|---|---|---|
| operator → conductor: message | TTY / operator binding / `operator.message.send` が `operator.message` を生成 | text と `delivery` (`next` / `idle` / `interrupt`) を入力として渡す | 受理後は `SessionEventQueue`。UDS の `queued: true` は queue acceptance のみ |
| operator → observer: `operator.input` | input binding が受理時に `SessionLogEvent` を記録 | 解決後の delivery と入力を operator-facing log / activity view に示す | observation であり、queue item の ID や dispatch receipt ではない |
| operator → conductor: reconnect | `/reconnect` command が `operator.reconnect` を生成 | prompt を送らず reconnect 操作を要求する | queued request は event queue、進行中 lease / availability は lifecycle。結果は実行層が返す |
| operator → conductor: recovery 照会 | operator が `/recovery list` / `show` / `clear` を実行 | process 内に残る snapshot または保持 batch の内容・所在を確認する | 照会・clear は batch の配送、ack、破棄、gate 解除ではない |
| conductor tool → conductor core: hold change | conductor の `set_dispatch_hold` tool が driver-local hold を変更する | hold の ON / OFF を通知し、hold 対象 event の buffer / flush を促す | `DispatchHoldState`。SessionLogEvent は観測であり state の正本ではない |
| operator → session: shutdown | TTY `/close` / `/exit`、または UDS `operator.session.shutdown` | session shutdown mode を要求する | session の shutdown flags / signal。受付応答は shutdown の完了 receipt ではない |
| conductor → operator: queue / selection observation | session logger が `operator.queue.changed`、`operator.dispatched`、`conductor.inbound` を発行 | UI queue refresh、operator message の dispatch 表示、send 前の trigger/source summary を伝える | いずれも観測。`operator.dispatched` / `conductor.inbound` は provider の受理・完了を示さない |
| conductor → operator: send lifecycle | session logger が `conductor.send.started` / `conductor.send.progress` / `conductor.send` を発行 | 開始直前、tool progress、send result を観測可能にする | event stream は観測記録。queue / lifecycle state を置き換えず、`started` は成功を意味しない |
| conductor → operator: reconnect lifecycle | reconnect adapter callback が `conductor.auth.reconnect` / `conductor.transport.reconnect` の attempt / succeeded / failed を発行 | `source` と reconnect 結果を伝える | 接続状態の正本は lifecycle。成功 event 自体は復旧 send や配送完了を意味しない |
| conductor → operator: recovery warning | send settle 後に `harness.warning` を発行 | attempt / failure class と復旧・照会情報を伝える。本文・raw error は通常 warning に含めない | snapshot 本文の正本は TTY の recovery inbox。warning は ack や復旧成功 receipt ではない |

Core 間の abstract event identity は trace 上で受理項目を結び付けるために使えるが、現行 SessionEvent / UDS の安定 ID・再起動を跨ぐ ID として公開しない。各主体は自分の state を所有し、相手側の全 state を共有しない。以下の実行層による受け渡しを、両主体の core が直接一つの event stream を交換する実装とは見なさない。

### operator-agent の局所判断と実行層

operator-agent 自身の model handle に付く `ConductorDispatchLifecycle` は、別 Issue session の conductor lifecycle / queue とは別 instance である。同期コアは [ack](../packages/operator-agent/src/watch/ack-transition-core/index.ts)、[hold](../packages/operator-agent/src/dispatch/hold-transition-core/index.ts)、[selection](../packages/operator-agent/src/dispatch/selection-transition-core/index.ts) の三つの局所境界で、selection は stateless 関数である。一つの包括 reducer や新しい event bus ではない。

| 局所判断・結果 | 実際の consumer と state の正本 | 次の境界と限界 |
|---|---|---|
| `stepHold` の2 gate と OR edge | `createOperatorDispatchQueue` が conversation / report hold と pending / held queue の唯一の process-local owner。queue が実 report の移動と同期通知を行う | `/resume-watch` は conversation gate だけを解除。手動 report gate は残る。release は配信完了ではない |
| `selectPriority` の user / candidate 位置・理由 | `selectOperatorDispatchBatch` / queue が既存の候補構築、分岐別 filter / sort、実参照、ready latch、session FIFO、frozen retry と時計を持つ | runner は選択を受け reservation と `beginSend` を試す。選択は commit / 開始ではない。位置はその選択の配列内だけ |
| lease と commit | lifecycle が lease / agent status / stop gate、recovery inbox が reservation、watch pool が lock と durable pending / frozen batch / report ID・payload を所有。runner が順序と実行を担う | `retryWatchLock(commitBatch)` の成功を runner が受けた後、実参照・ID・payload を再検証し全 occurrence DTO を用意してから user provisional finish、marker / call へ進む。停止時は provisional rollback / release / `abortUnsent` を試みる。操作後にも `stopped` を返し得て、保存の成否と caller の観測は別 |
| local marker と send 結果 | `markOperatorSendStarted` は matching non-inbox lease に start field と局所 observation を作り、runner が返却 effect の source を結果処理に使う。実行層が agent / Promise / stop race を所有 | marker は [開始 marker の節](#operator-agent-の開始-marker) のとおり実本体到達と原子的でない。結果が先なら settle、停止が先なら reservation release と unknown 結果の `settleSend` を試み、遅れた結果で同 lease を再 settle / ack しない。外部効果は unknown |
| send 完了 → ack | `retryOperatorWatchAcknowledgement` が `stepAck` の effect を解釈。watch pool が commit 時に捕捉した report ID で pending を lock 下で削除・保存し、queue の該当 report を discard | 初回を含め最大4回、失敗後5秒待って ack のみ retry。成功済み turn を再 send しない。ack は watch pending の保存処理であり Issue conductor の回答 receipt ではない |
| report 未完了 → retry | runner は未完了の観測時に共有 clock で `retryReadyAt = now + 5_000` を一度決め、同じ絶対期限を `recordRetry` の保存と queue の `requeue` に渡す。選択・起床・refresh と再起動後も期限を使う | 保存待ちは加算せず、期限後も hold や他 batch で遅れうる。期限をまだ引き継がない独立 peer や保存前 crash は対象外。frozen ID / membership / payload を保持し、user は通常 queue に自動再送しない。保存中の stop の観測は実際の保存成功・未実行を確定しない |

committed batch の DTO は filter / dedup せず、user と report の全 occurrence を 0 始まり position で表す。report は実 `conductorAgentId` と、あれば `reportId`（空文字も保持）を持ち、本文や実参照を DTO に複製しない。attempt はその lifecycle instance 内、position はその invocation 内の値であり、durable batch ID や Flow `EventId` ではない。実 ack は捕捉した有効な report ID を使用するため、DTO に optional / 空値を保持することとは別である。

`requestStop` は signal / interrupt 等で send 抑止と `stopping` を発火する。stdin EOF と `/exit` の入力終了は `inputEnded` / wake の経路であり、stop signal と同一ではない。manual reconnect は `beginReconnect` / `settleReconnect`、automatic auth / transport reconnect は callback を使う。成功 callback 自体は送信や配送完了ではない。reconnect の内部 close / resume と provider の処理は局所 core の対象外である。

### operator-agent と Issue session の実 handoff

| 方向 / producer → consumer | 識別と受理 | 未保証・別の境界 |
|---|---|---|
| operator-agent → Issue conductor | `send_operator_message(conductorAgentId, text, delivery)` → 対象の live UDS `operator.message.send` → `sendOperatorMessage` → `SessionEventQueue`。JSON-RPC request ID はその要求 / 応答の相関 | `{queued:true, delivery}` は queue 受理で、選択・send 開始・読了・完了や返信ではない。operator 自身の model send がこの UDS 呼出しを自動生成するわけではない。接続断の結果は unknown、live control は停止時に保存値へ fallback しない |
| Issue session → operator-agent | `session.observe` 等の live snapshot / 対応する保存 snapshot → watch pool の cursor / pending report 保存 → operator queue → commit / model send → captured report ID の ack | `conductorAgentId` は対象 session、`reportId` は watch report の識別。Open Question ID、JSON-RPC request ID、local attempt、Flow `EventId` と無条件に同一ではない。再起動後の未 ack replay や複数 process の同時 send は重複しうる既存 at-least-once 契約であり、cross-process correlation / exactly-once を保証しない。発言 listen は通常 snapshot fallback と別 |

[UDS / watch の利用者向け正本](live-open-question-control-api.md) と [operator 入力](operator-input.md) は具体的な fallback・hold・retry の範囲を記す。[BRIDGE](../formal/lean/BRIDGE.md) は各局所コアから実行層・上部性質への対応と未接続、有限 test の根拠を分ける。

## 関連 ADR

- [ADR 0056](adr/0056-permission-stall-dispatch-hold.md): dispatch hold 中の permission stall。
- [ADR 0072](adr/0072-conductor-dispatch-lifecycle-and-recovery-boundary.md): single lease、no replay、recovery inbox、confirmation gate。
- [ADR 0088](adr/0088-conductor-durable-inbox-recovery-contract.md): Issue workflow の durable inbox と restart recovery の将来契約。自動 retry の計上単位と3単位相当の budget 閾値は ADR 0091 で部分 supersede。現行未実装。
- [ADR 0091](adr/0091-conductor-uncertain-send-retry-budget.md): invocation 不明分を保守的に数える retry budget と、3単位相当の閾値での停止・operator 案内。実 invocation 数の上限ではない将来契約。marker の保存方式・commit 不明時の動作は未決。
- [ADR 0086](adr/0086-lean-formal-model-for-dispatch-flow.md): Lean を中間言語とする Phase 0 / Phase 1 の位置づけ。
- [ADR 0087](adr/0087-conductor-dispatch-transition-core.md): transition core と execution layer の分離、trace 接続（[ADR 0092](adr/0092-contract-based-three-layer-formalization.md) が引き継いで置き換え）。
- [ADR 0096](adr/0096-operator-local-cores-and-send-boundary.md): operator の局所コア、near-call marker と主体間 handoff の境界。
