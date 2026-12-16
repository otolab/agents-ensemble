# Flow の batch recovery 契約

この文書は、delivery-unknown となった logical batch を、process 再起動後に同じ ID・member で再送開始する抽象契約を説明する。根拠は Issue #918 と accepted ADR 0088 §4 である。

> **範囲:** source は直近の unknown attempt に限る。ADR 0098 / 0099 の reconnect / interrupt による再 dispatch はこの relation では表さず、[`DispatchRecovery/Interface.lean`](../DispatchRecovery/Interface.lean) が扱う。unknown-only の source 条件を reconnect / interrupt の経路に課さない。両者の trace 接続は未証明。対応は [上部スライスの対応表](README.md) を参照。

## ファイル

| ファイル | 内容 |
|---|---|
| [`BatchRecovery.lean`](BatchRecovery.lean) | `BatchRecoveryStep`、状態更新、recovery の coverage 条件 `BatchRecoveryObservationConsistent` とその証明、operator input 一件への event 射影。 |
| [`BatchRecoveryExamples.lean`](BatchRecoveryExamples.lean) | 混在 batch の有限例・負例。 |
| [`BatchRecoveryAxioms.lean`](BatchRecoveryAxioms.lean) | 上の定理の公理確認。`Ensemble.lean` からは読まない。 |

通常 failed 後の再 dispatch を禁じる旧 `NoAutomaticInputReplay`、旧 `ObservationConsistent`、および batch 遷移を input 一件の trace に射影してそれらを証明していた部分（旧 `Legacy/`）は、ADR 0098 / 0099 と衝突するため削除した。recovery observation の並べ替えを許す例は観測列の順序についてであり、元 request の member 順序の変更を許すものではない。

## 抽象 send-start と既存 schedule

既存の `Event.schedule`、`ScheduledDispatches`、`SchedulerFair`、`HoldExemptDelivered`、`ReconnectResumes` は変更していない。これらはこれまでどおり schedule と dispatch observation の関係を表す。ADR 0087 が候補とする concrete selection / send-start への refinement も、この変更では証明しない。

batch 初回送信は `Event.batchSendStarted` で記録する。この event は Flow 上の抽象 send-start を表し、同じ一遷移で batch record、全 member の `.dispatched` observation、`lastAttempt` を更新する。schedule で選んだだけの状態や、選択から send-start までの中間状態は追加していない。従って、event は実際の `ConductorAgent.send()` 呼び出しや永続化を示さない。

## membership・attempt・result

batch の型は `Ensemble/Vocabulary.lean`、台帳の更新と局所補題は `Ensemble/Shared/BatchLedger.lean` にある。上部の遷移と復旧条件は `Flow/` に残る。

`State.batchHistory` は `BatchId` から `BatchRecord` への抽象 ledger である。record には初回 send-start 時の member 列と、時系列順の `BatchAttempt` 列を持たせる。member 列は ID 重複のない非空列で、順序は初回 request の内容として保存する。recovery observation の順序は契約しないため、coverage は `List.Perm` で照合する。欠落・追加・重複・ID 差し替え・attempt 不一致は許さない。

`BatchAttemptHistoryIdsUnique` は、ledger にある各 record の中で attempt ID が重複しないという invariant であり、record 間の一意性までは表さない。`batch_recovery_preserves_attempt_history_unique` が保存を証明するのも、この record 内の一意性である。一方、新 attempt を作る各 transition の `¬ BatchAttemptRecorded` は、現在の ledger の全 record を検索する freshness guard である。`BatchAttemptFreshInFlowState` はさらに `completed` と各 item の `lastAttempt` との衝突を除く。したがって「record 内 invariant」と「新規記録時の ledger 横断 guard」は別の条件であり、前者を後者の証明と読み替えない。

`Event.batchSendResult batch attempt result` は batch と attempt の両方に結果を結び付ける。transition はその attempt が直近の未確定 attempt であること、全 member の `lastAttempt` が一致すること、全 member が同じ kind のまま dispatched であることを要求する。`recordBatchResult_updates_exact_latest` は一意な直近 attempt の結果だけが更新され、過去の attempt は変わらないことを証明する。結果更新後も attempt ID 列と一意性は保たれる。

recovery は同じ batch の直近 unknown attempt だけを source にできる。record に保存された同じ membership を使い、各 member を新しい共通 attempt で一段に dispatch する。process restart recovery の遷移は `envelope = .processRestartNotice` を必須条件とし、通知を元 batch と同じ recovery request の前置情報として表す。`batchRecoveryStep_processRestartNotice_separate_from_members` は、任意の recovery 遷移で通知 envelope が指定され、観測 coverage が保存済み member だけに一致することを示す。通知 envelope は `BatchRecord.members` と別の型・event field であり、member として数えない。正例 `mixed_batch_recovery_started` は通知付きの非空混在 batch recovery を構成し、`.none` envelope の具体的な recovery は `recovery_rejects_missing_process_restart_notice` が拒否する。これは抽象 Flow の event / coverage 契約であり、formatter が実際の request 本文の先頭に通知を出力することまでは証明しない。

operator resend の unknown には origin に応じた追加制約がある。`LastUnknownBatchAttemptNotOperatorResend` により operator resend 以外を origin とする unknown は process restart recovery の source になれる。operator resend 自体が unknown になった場合は restart recovery に進めず、`batchOperatorResendStarted` が受け付ける次の明示 resend のみ可能である。後者は新しい `.operatorResend` event としてモデル化するが、Lean は実際に operator が選んだことを検査しない。通常 send の failed と completed はどちらの再送 source にもならない。

## operator input 一件への射影

`BatchInputReplayProjection` は、batch event 一つを operator input member 一件の event に写す関数である。trace 全体の射影や、射影した trace についての性質は置いていない。

| batch event | 射影した event / observation |
|---|---|
| 初回 batch send-start | 同じ event / batch observation から当該 ID の `.dispatched` だけを残す |
| batch result | 同じ attempt / result の `.sendResult` / observation なし |
| process restart recovery | `.restartRecoveryDispatch id newAttempt` / 同じ ID・attempt の `.dispatched` |
| operator resend | `.operatorResend id newAttempt` / 同じ ID・attempt の `.dispatched` |
| worker member | 射影しない |

`batch_recovery_input_projection_preserves_existing_exception` は、任意の recovery 遷移で operator input member が `.restartRecoveryDispatch` に写ることを示す。event tag は process restart や TTY operator の実際の選択を検証しない。

再送の source は relation の側で決まる。

| 直近 attempt の結果・origin | この relation が許す後続 |
|---|---|
| 通常送信の `failed` | restart recovery も operator resend も source 条件で拒否される（`failedNonOperatorResend_no_replay_source`）。reconnect 後の再 dispatch はこの relation の対象外。 |
| `unknown`（operator resend 以外） | process restart recovery または明示 operator resend。 |
| operator resend 起点の `unknown` | restart recovery は `LastUnknownBatchAttemptNotOperatorResend` が拒否する。明示 operator resend のみ。 |
| operator resend の `failed` | restart recovery は拒否される（`failedOperatorResend_not_restart_source`）。明示 operator resend のみ。 |
| `completed` | どちらの source にもならない（例 `completed_attempt_cannot_start_recovery`）。 |

## 観測の coverage と証明例

`BatchRecoveryObservationConsistent` と `batch_recovery_observation_consistent` は、recovery 遷移が保存済み batch record、unknown source、全 member の状態保持、batch 全体の observation coverage を満たすことを述べる。operator resend と初回 send-start の同種の条件は `batch_operator_resend_observation_consistent` と `batch_send_started_records_exact_batch` が示す。

到達可能な混在 witness は異なる kind の operator input ID 10 と worker ID 20 を含み、両 member を同じ batch attempt で記録・dispatch する。recovery では同一 batch の attempt 1 unknown から attempt 2 へ進み、両 ID を一度ずつ観測する。別証明では観測順を逆にしても coverage が成立する。負例は member の欠落・追加・ID 差し替え・attempt 不一致、誤った source、kind 不一致、通常 failed / completed を扱う。

`prefix_before_recovery_is_incomplete` は、この witness の recovery event より前で終わる具体 prefix の例であり、任意の prefix 全体についての定理ではない。全域性は transition property と各補題で示し、witness は正の到達例として使う。

## 保証の境界

atomicity は Flow の一段遷移における論理上の一括更新を指す。process が途中で落ちても record が復元されること、実際の provider invocation、provider の受領、agent の部分実行、外部副作用の重複排除、電源断後の保持、producer outbox handoff、ack、最終配信は証明しない。`BatchId` / `EventId` はこの model 内の識別子であり、runtime の永続 ID と同一だとは主張しない。

初回 selection から send-start までの crash 境界も表現しない。下部の conductor core とこの契約の state/event refinement と、ADR 0088 が要求する永続 store / recovery 実装は別途検証が必要である。fairness、有限時間内の再開、eventual dispatch / delivery もこの Issue では追加しない。
