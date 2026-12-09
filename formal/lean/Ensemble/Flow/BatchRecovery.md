# Flow の batch recovery 契約

この文書は、delivery-unknown となった logical batch を同じ ID・member で再送開始する旧 Flow view の抽象契約を説明する。根拠は Issue #918、accepted ADR 0088 §4、#855 の Flow property である。`BatchRecovery.lean` は互換入口として旧 relation・証明・例を集約する。

> **旧 relation の範囲:** 本文の unknown-only source や通常 failed 後の no-replay は ADR 0098 / 0099 を含まない。#1117 の reconnect / interrupt の照合では [`DispatchRecovery.lean`](DispatchRecovery.lean) を入口とし、この旧禁止を同じ新経路に同時に課さない。維持する既存条件と未接続は [上部スライスの対応表](README.md) を参照。本文は旧 relation の説明として残す。

## 旧 batch recovery の読み順

| ファイル | 内容 |
|---|---|
| [`Legacy/Batch/Step.lean`](Legacy/Batch/Step.lean) | 旧 `BatchRecoveryStep`、状態更新と一段の補題。 |
| [`Legacy/Batch/ReplayCore.lean`](Legacy/Batch/ReplayCore.lean) | input 射影、owner・prefix の基盤と初回送信の対応。 |
| [`Legacy/Batch/ReplayCorrespondence.lean`](Legacy/Batch/ReplayCorrespondence.lean) | trace / 台帳の対応と prefix invariant の保存。 |
| [`Legacy/Batch/ReplayResults.lean`](Legacy/Batch/ReplayResults.lean) | 結果・origin ごとの旧 relation における帰結。 |
| [`Legacy/Batch/ReplayProof.lean`](Legacy/Batch/ReplayProof.lean) | 旧 `NoAutomaticInputReplay` の全体証明。 |
| [`Legacy/Batch/Observation.lean`](Legacy/Batch/Observation.lean) | 旧 relation の観測・coverage と射影の補題。 |
| [`Legacy/Batch/Examples.lean`](Legacy/Batch/Examples.lean) | 旧 relation の有限例・負例。 |

旧 view の共通基盤と性質は [Flow の索引](README.md#旧-flow-と-batch-recovery)にある。証明に使う coverage や履歴の局所補題は旧側に残すが、新 view にそのまま適用できることは示していない。recovery observation の並べ替えを許す例は観測列の順序についてであり、元 request の member 順序の変更を許すものではない。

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

## operator input と `NoAutomaticInputReplay`

既存の `NoAutomaticInputReplay` 定義は変更していない。`BatchInputReplayStep id` は batch transition を operator input ID `id` に射影する Flow transition であり、accepted event から send-start・result・restart recovery・operator resend までを同じ有限 trace に含める。

| batch transition | input trace での event / observation |
|---|---|
| operator input の受理 | `.operation (.input id)` / `.accepted id .operatorInput` |
| 初回 batch send-start | `.schedule id` / batch observation から当該 ID の `.dispatched` だけを射影 |
| batch result | 同じ attempt / result の `.sendResult` / observation なし |
| process restart recovery | `.restartRecoveryDispatch id newAttempt` / 同じ ID・attempt の `.dispatched` |
| operator resend | `.operatorResend id newAttempt` / 同じ ID・attempt の `.dispatched` |
| worker member | operator input 射影には含めない |

`mixed_input_replay_trace_reachable` は、operator input と worker を含む非空 batch を受理、初回 send-start、unknown result、restart recovery の順で通す。`mixed_input_restart_and_operator_resend_trace_reachable` は同じ accepted batch から `.operatorResend` までを含む trace を構成する。従って accepted、初回 send-start の抽象記録、元 attempt の結果、復旧 attempt と結果の対応、operator resend が、一つの batch 記録とその input 射影で結び付く。

全域性は witness とは別に示す。`BatchInputReplayPrefixInvariant` は、owner の一意性、各 ledger record 内の attempt ID 一意性、input trace と ledger attempt の双方向対応をまとめる。record 間の ID 再利用をこの invariant が直接表すわけではない。各 send-start transition の `¬ BatchAttemptRecorded` guard が、その時点で ledger 内のどの record にもない ID だけを新規記録させる。`batchInputReplayRun_prefixInvariant_initial` は `BatchReplayInitial` の空 history から全ての `BatchInputReplayStep` を帰納し、上記 invariant を任意の有限 trace prefix で保つ。初期 history が空で、試行追加時に横断 freshness guard を毎回満たすことと、prefix invariant に含める record 内一意性は、それぞれ別の役割を持つ。`BatchReplayInitial` が要求する他の初期条件は対象 item が未受理、全 ID の `lastAttempt` が空、全 attempt が未完了である。別 batch の更新は owner record を書き換えず、初回 batch 作成は target input が pending であることを要求するため、既存 owner と競合しない。

`batchInputReplayPrefix_resendRecorded_iff_latestResend` は、結果 event が指す最新 attempt について、prefix trace に `.operatorResend` dispatch が記録されていることと、同じ owner record の最新 attempt origin が operator resend であることを同値にする。reverse 側では owner の一意性と、その record 内の attempt ID 一意性を使い、古い resend event を後続 attempt の source と取り違えない。result 更新が正確に最新 entry だけを書き換えることは `recordBatchResult_updates_exact_latest` が支える。

既存 property の replay 条件との対応は次のとおり。

| 直近 attempt の結果・origin | 許される後続 dispatch |
|---|---|
| 通常送信の `failed` | recovery は unknown source 条件で拒否される。operator resend も unknown または failed operator resend を source に要求するため拒否される。 |
| `unknown`（operator resend 以外） | process restart recovery または明示 operator resend。input projection はそれぞれ既存の `.restartRecoveryDispatch` / `.operatorResend` に写す。 |
| operator resend 起点の `unknown` | restart recovery は `LastUnknownBatchAttemptNotOperatorResend` が拒否する。次に許されるのは、operator が再度選択したことを表す `.operatorResend` event のみ。Lean は選択者や実操作を検証しない。 |
| operator resend の `failed` | restart recovery は origin 条件により拒否される。次の resend を開始できる source は `LastFailedOperatorResendBatchAttempt` に限られ、その event は `.operatorResend` に写る。既存 `NoAutomaticInputReplay` の operator-only 例外に対応する。 |
| `completed` | attempt は recovery / operator resend の source にならない。`batchInputReplayRun_completed_no_dispatch` は completed record を保つ任意有限 suffix で対象 input の dispatch がないことを示す。既存 Flow の ack-only 境界を維持する。 |

`batchInputReplay_noAutomaticInputReplay` は既存 `NoAutomaticInputReplay` 定義を変更せず、`BatchReplayInitial` と `BatchInputReplayStep` に対して契約全体を証明する。property 自体の unknown 例外は `.restartRecoveryDispatch` と `.operatorResend` の event 種別を許す。遷移 relation はさらに source origin を検査するため、operator resend 起点 unknown では restart recovery を除き、再度明示 resend する event だけを許す。この追加条件は property の意味変更ではなく、ADR 0088 §6 に沿う遷移側の制約である。通常 failed の suffix 補題は、failed record が後続遷移でも保たれ、その最新結果が unknown / failed operator resend の source 条件を満たせないことから dispatch 不在を示す。operator resend failed の suffix 補題は、最新 resend origin の保存と recovery source の排除を帰納し、後続の dispatch event を `.operatorResend` に限る。unknown branch は `batchInputReplayRun_unknown_dispatch_only` と `batchInputReplay_unknown_NoAutomaticInputReplay_clause` で property が許す二 event 種別と接続する。どの branch でも result event 自体の observation は空である。

既存 `NoAutomaticInputReplay` は completed result を前提から除く（`result ≠ .completed`）。completed をその property の範囲に含めたとは解釈しない。completed 後の非再送は別に、`batchInputReplayStep_completedResult_owner` が ledger の最終結果を記録し、`batchInputReplayRun_completed_no_dispatch` が任意有限 suffix の dispatch 不在を証明する。

これらは `BatchInputReplayStep` 上の抽象契約である。event tag は process restart や TTY operator の実際の選択を検証しない。結果分類、環境準備、operator 操作の実装もモデル化しない。

## 観測の整合性と証明例

`batch_observation_consistent` は generic `ObservationConsistent BatchRecoveryStep` を証明する。各遷移の accepted・dispatched・discarded・requeued observation と状態変化、completion、attempt 対応の整合性を扱う。

`BatchRecoveryObservationConsistent` と `batch_recovery_observation_consistent` は recovery 専用の companion であり、generic property を置き換えるものではない。generic property に加え、保存済み batch record、unknown source、全 member の状態保持、batch 全体の observation coverage をまとめて要求する、より強い recovery 契約である。

到達可能な混在 witness は異なる kind の operator input ID 10 と worker ID 20 を含み、両 member を同じ batch attempt で記録・dispatch する。recovery では同一 batch の attempt 1 unknown から attempt 2 へ進み、両 ID を一度ずつ観測する。別証明では観測順を逆にしても coverage が成立する。負例は member の欠落・追加・ID 差し替え・attempt 不一致、誤った source、kind 不一致、通常 failed / completed を扱う。

`prefix_before_recovery_is_incomplete` は、この witness の recovery event より前で終わる具体 prefix の例であり、任意の prefix 全体についての定理ではない。全域性は transition property と各補題で示し、witness は正の到達例として使う。

## 保証の境界

atomicity は Flow の一段遷移における論理上の一括更新を指す。process が途中で落ちても record が復元されること、実際の provider invocation、provider の受領、agent の部分実行、外部副作用の重複排除、電源断後の保持、producer outbox handoff、ack、最終配信は証明しない。`BatchId` / `EventId` はこの model 内の識別子であり、runtime の永続 ID と同一だとは主張しない。

初回 selection から send-start までの crash 境界も表現しない。#897 の To-Be core がこの契約を使う際の state/event refinement と、ADR 0088 が要求する永続 store / recovery 実装は別途検証が必要である。fairness、有限時間内の再開、eventual dispatch / delivery もこの Issue では追加しない。
