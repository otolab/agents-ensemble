# 入力配送の外形と下部との差：分類候補

下部の静的読解と [`InputDelivery.lean`](InputDelivery.lean) の比較である。`P` は `formal/lean/Packages/core/src/conductor/transition-core/`、`F` はその `formal/`。分類は**候補**であり、仕様の裁定、実装の不具合、置き換えの成立ではない。二つの候補が並ぶ行は、どちらを残すべきか未決を意味する。operator-agent 側の hold / selection は材料にも共有対象にもしない。

| 下部の要素と根拠 | 上部との差 | 候補と理由・残る判断 |
|---|---|---|
| `F/Wire.lean` `Table` / `fromJson`、`F/Base.lean` `BoundaryPayload` | 上部は入力・宛先・属性を抽象化し、JSON の node、UTF-16、JS の値を扱わない | **偶然候補**：wire 形式は境界の手段。ただし内容が変わらないことと不正入力の拒否は**本質候補**。内容の同一性や codec の実接続は未記述 |
| `F/Hold.lean` `holdExempt` / `bufferHold` / `selectDispatch` | 下部は種別に応じ queue / held を移し、上部は各入力の属性から引渡し条件を決める | **偶然候補**：種別ごとの分岐と二つの置き場。**本質候補**：保留に従う入力を保留中に渡さないこと。属性の実割当て、混在時の分割か待機は未決 |
| `F/Selection.lean` `source` / `priority` / `selectBatch`、`F/Send.lean` `dispatchSchedule` / `dispatchCommit` | 下部は source・continuation・byte/turn 上限で選択し、上部は選択の発生を保証せず引渡しの安全性だけを見る | **偶然候補**：現行の source 名、優先値、byte/turn 計算。**本質候補**：入力を失わず選択・引渡しを区別する必要。公平性・順序・取扱いの保証範囲は未決 |
| `F/InboxPayload.lean` `knownInboxItemId` / `recoveryStartCandidate`、`F/Send.lean` `inboxAccept` / `inboxAcceptResult` | 下部は受付候補と保存結果、payload table を分ける。上部は必要な場合の先行記録にだけ注目 | **本質候補**：要求だけで保存確定とみなさない。**偶然候補**：table の表現。受理の時点、重複の定義、下部 commit と上部事実の対応は未決 |
| `F/InboxBudget.lean` `BatchScope` / `Gate` / `stepDetailed` / `Accepted`、`F/InboxBudgetChecks.lean` | 下部は normal/durable、ack、discard、budget、復旧 gate を記述。上部は batch の属性条件であり、それらを模した状態機械を持たない | **本質候補**：未確定の消費や結果不明を成功と混同しないこと。**偶然候補**：scope 名・閾値・具体 ledger。ack/discard の持続性や自動再送限度がどこまで不可欠か未決。上部は完了時の保存条件を定めていない |
| `F/AttemptAllocator.lean` `allocate`、`F/History.lean` `start_seen` | 下部は局所 ID の候補と局所 seen を持つ。上部は返却と引渡しを履歴位置で照合するが、実物の試行や restart 越しの ID は定めない | **偶然候補**：単調な自然数採番。**本質候補**：古い結果・異なる入力の取り違えを避ける相関。重複する同一 message の発生単位、永続 ID と鮮度は未決 |
| `F/Send.lean` `ConductorLease` / `ConductorState.lease`、ADR 0098 の先行結果確定 | 上部は先の引渡しに対応する返却または resume での終結判明まで次を渡さない。下部の single lease はその直列性を実現する手段であり、3状態とは別 | **本質候補**：一会話一ターンの直列性。**偶然候補**：lease の具体表現。下部との射影・置き換えは未証明。budget / ack は独立した条件として残す |
| `F/Send.lean` `sendStarted` / `sendResult`、`P/Contract.lean` `stepOperatorMarker` | 下部は開始・結果・marker を扱い、上部は引渡し、操作結果、報告を分ける | **本質候補**：開始要求・観測・結果の区別。**偶然候補**：marker の具体表現。marker と上部の `handedOff` の対応は未接続 |
| `F/History.lean` `Knowledge` / `applyInbox` / `start_records_request_only` / `result_preserves_ackResults`、`F/HistoryChecks.lean` | 下部は受理後の部分履歴、上部は引渡し前の `recordCommitted` を用いた事実列を扱う | **本質候補**：未知を既知の空にしないことと結果・保存確定の区別。部分履歴の entry 形式は**偶然候補**。誰が事実を保存・供給し、どの範囲が場の記録かは未接続 |
| `F/Recovery.lean` `matchingConfirmation` / `staleReconnectResult`、`F/Send.lean` `agentAfterSend` / `agentAfterReconnect` / `interruptConfirmed` | 下部は相関付き結果と取消を扱い、上部は受理順の3状態を引渡しに反映する。同一対象の send 返却と resume 判明は先着の終結のみ受理し、独立した reconnect / availability は受理順に更新する | **本質候補**：操作結果不明、相関、照合済み取消の区別。**偶然候補**：generation の具体表現。終結判明・相関の実物供給と復旧 send の条件は未接続 |
| `F/TypedRestore.lean` `Input` / `consistent` / `prepare` / `mayResume`、`F/TypedRestoreChecks.lean` | 下部は unknown batch の部分候補を組み立て、caller の確認値を受ける。上部は先行記録を扱うが、現在有効や再開成功を定義しない | **本質候補**：候補・適用・保存確定と不足の区別。**偶然候補**：snapshot / generation の形式。全 phase、owner commit、実際の有効性および再開成功の条件は未接続 |
| `F/Shutdown.lean` `requested_gates` / `observed_preserves` / `shutdown_blocks_new_requests`、`F/ShutdownChecks.lean` | 下部は要求・観測と新規要求の局所 gate を分ける。上部は履歴の前後と引渡し時の状態を区別し、停止完了をモデル化しない | **本質候補**：停止要求を停止完了や保存確定にしないこと。**偶然候補**：mode / gate の具体構造。停止後の既存試行と再開材料の扱いは未決 |
| `P/ContractChecks.lean` `verticalAccept` 以降、`SelectionChecks`、`F/GateTraceChecks.lean` `failedDiscard` / `discarded`、`F/RecoveryChecks.lean` | 下部の有限例は一 reducer 内の受理・送信等を通す。上部の例は引渡し・報告の安全性を対象とする | **本質候補**：失敗・未知・保存未確定の区別。fixture の ID や局所 state の形は**偶然候補**。有限例同士の類似は射影・置き換え・実 runtime 到達性を示さない |

履歴への出来事の入力境界と未接続は [README](README.md#限界と未決) にまとめる。
