# Conductor send の再接続と recovery

> **正本:** conductor send の再接続、失敗した入力の保持・照会と復旧。状態の所有者と遷移は [conductor-dispatch-lifecycle.md](conductor-dispatch-lifecycle.md)、入力操作は [operator-input.md](operator-input.md)、認証情報は [settings.md](settings.md) と [config.md](config.md) を参照します。

## 再接続と send 結果

認証系または transport error と判定された send 結果に対して、共通 helper は同じ `agentId` の close → resume を一度試みます。判定には明示的な auth code、認証・401 message、bare `status: error`、既知の connection stall / reset / timeout などを使います。明示的な非 auth code は bare error として扱いません。Pi の provider 内部 retry や要約 retry は、この harness の reconnect と別です。

自動 reconnect では close の reject 後に resume を試しません。手動 `/reconnect` は close が reject 済みでも同じ agent ID の resume を試し、旧 resource の解放が確認できないことを通知します。close は同一 agent instance につき一度です。resume 失敗後に閉じた handle へ後続入力を送りません。shutdown 後に戻った新 handle は install せず close します。

`send()` の reject は `send_rejected`、結果不明として扱い、raw error を recovery data に保存しません。明確に provider を呼び出す前の `not-invoked` は、結果不明の send ではなく matching lease の未送信 abort です。send 結果や reconnect の成功だけで provider の受領、処理、外部副作用の有無を確定できません。`toolCallStarted: false` は callback を観測しなかったことだけを意味します。

## Issue workflow の通常 batch

Issue session の queue、selector、priority、hold、permission、turn 上限と Cursor bootstrap 判断はそれぞれ従来の所有者が持ちます。共通 lifecycle は一つの send / reconnect lease と process-local の通常 batch owner を持ちます。未完了の通常 batch は通常 queue に戻さず、元の batch・member identity と内容を owner が保持します。matching な自動または手動 reconnect が成功し、他の dispatch 条件を満たせば、driver は owner の同じ members を復旧送信します。snapshot は送信元ではありません。

reconnect 自体は再送や配送 ack ではありません。復旧送信が完了した場合に既存の完了処理へ進み、後着入力を処理します。結果不明の復旧送信には、先行 send の外部副作用が重複する可能性があります。再接続成功後も hold、turn policy、bootstrap 判断、budget やその他の gate が残る場合があります。確認専用の追加 gate はありません。

進行中の send に interrupt した場合、記録した対象 attempt と同じ send の `cancelled` 結果を照合します。`cancel()` の完了・成否だけで terminal result や配送完了としません。未送信の不正な選択参照は通常 batch とは別の process-local registry に隔離し、`/recovery held-show <id>` で照会します。隔離入力の自動再送や restart 復元はありません。

## 初回 prompt と operator input の分離

Issue の初回 send に復旧対象 batch はありません。新規 Pi session では初回 `initialPrompt` は Issue 資料と kickoff です。送信前の中断、または backend 未実行が明確な `not-invoked` では資料は会話に入らず、通常 resume は自動補充しません。一方、送信開始後の provider 失敗では user 入力が transcript に残る場合があります。記録の有無と provider の受理・処理、外部副作用は別々に確認し、失敗だけから未受理と断定しないでください。initialPrompt は operator recovery inbox に保存されず、process 終了後の自動 replay もありません。

Cursor の bootstrap が `incomplete` なら、次に eligible な新規 event が選ばれたとき **initialPrompt 全体**（役割の compiled prompt と Issue 資料）をその event に添えます。これは通常 resume で初回 send を繰り返さない挙動の既存例外です。旧 Store の bootstrap 状態が `unknown` なら、TTY で `/recovery bootstrap assume-complete` または `assume-incomplete` を選び、保存が完了するまで待ちます。`unknown` を run ID から推測しません。判断できる binding がない場合は backend resume 前に停止します。先行 send の外部受理が不明なら initialPrompt は重複する可能性があります。

具体的な履歴確認と不足時の操作、Pi transcript がなく resume できない場合は [operator input の初回資料の復旧](operator-input.md#初回-issue-資料の確認と復旧) を参照してください。

## operator-agent と watch

operator-agent の queue、hold、selector、user batch と watch report は Issue session と別の所有者を持ちます。watch report の未完了時は元の report ID・frozen batch と観測時に決めた retry deadline を保ち、既存の report retry に従います。成功後の watch acknowledgment は保存済み report ID の処理であり、Issue conductor の配送 receipt ではありません。report retry は at-least-once で、外部副作用の重複防止は保証しません。

Cursor の operator bootstrap が未完了なら、次の対象 dispatch に compiled operator prompt を添えます。operator-agent の user input snapshot は選択された user input だけを含み、compiled prompt や watch report 本文を含みません。workflow ごとの完了判定は Issue が `finished` / `completed` / `running`、operator-agent が `finished` / `completed` です。

## operator 専用 recovery inbox

対話 TTY の `/recovery list` は snapshot、保持 batch や未送信参照の metadata を示し、`/recovery show <id>` は operator-authored input のみを明示表示します。`/recovery clear <id>` はその照会参照を外し、`/recovery hide` は表示を閉じます。表示・clear は batch の破棄、送信、配送 ack、budget や gate の解除を意味しません。`/recovery held-show <id>` は未送信参照の operator input を照合する別の操作です。

snapshot の commit 例外では `not-installed`、`installed`、`indeterminate` を所在情報として示します。例外後も lifecycle owner と attempt の照合ができれば driver loop を継続し、既存 reconnect / retry 経路へ進みます。snapshot の保存、表示、clear を provider の受領や send の成否に読み替えません。release または notification 自体の失敗は別に報告します。

snapshot 本文を保存・表示できるのは対話 TTY の実行だけです。process 終了後には復元しません。最大4 snapshot、TTL 30分、合計4 MiB、1 dispatch の operator-authored text は最大1 MiB（UTF-8）です。send 前に容量を予約し、容量不足なら待ちます。復旧 retry も予約を取得するため、既存 snapshot が容量を占める場合があります。非 TTY は snapshot 用の予約を取得しません。既存容量 gate は、snapshot の clear または TTL によって空きが戻るまで適用します。非 TTY と同一の容量挙動は要求しません。古い snapshot の自動 eviction や本文の切り詰めはしません。

本文には secret が含まれ得ます。raw error、compiled prompt、formatted dispatch 全体、worker / permission / GitHub 本文は snapshot に含めません。表示時は terminal control / bidi 制御文字を可視表記にしますが、一般的な secret redaction、scrollback、画面共有や memory zeroization は保証しません。recovery 本文を SessionLogEvent、SessionSummary、SessionResumeStore、UDS、conductor-facing message に新たに複製しません。既存の operator input や worker result のログ契約は別です。

shutdown と operator interrupt は別操作です。process 終了時に process-local queue、owner、snapshot は失われ、restart 後の復元は保証しません。永続 inbox、restart recovery と durable delivery ack は別契約・未決 scope であり、この process-local 機能の実装済み保証ではありません。

関連: [ADR 0072](adr/0072-conductor-dispatch-lifecycle-and-recovery-boundary.md)、[ADR 0074](adr/0074-manual-resume-after-close-failure.md)、[ADR 0098](adr/0098-reconnect-batch-recovery.md)、[operator input](operator-input.md)、[session logging](session-logging.md)。
