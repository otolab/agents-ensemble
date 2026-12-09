# #1127: 退役した仮想 restore の保証（歴史資料）

[inq14 承認](https://github.com/otolab/agents-ensemble/issues/1127#issuecomment-7541937456) により、未観測の開始・unknown result・operator resend gate を作る `restoreSelectedUnknown` と `RestoredGeneration` / `RestoreRel` を現行 import から除いた。この文書は履歴索引であり、現行の実行 API、正規 reducer、証明の前提ではない。旧 `State` / `step` を現行に複製しない。

## 旧主張と失う範囲

以下の旧名・定義・完全な証明は、退役直前 commit `e89b5640c6cd0cee36309635bfa14745cf04b0ce` の `formal/lean/Ensemble/ToBe/ConductorRestore.lean` に保存されている。前提・結論の正確な形はその revision を正とする。旧 witness の item は人工 seed であり、正規 accept / commit や runtime からの到達ではない。

| 旧名 | 旧前提と結論／退役理由 |
|---|---|
| `restoreSelectedUnknown` / `RestoredGeneration` / `RestoreRel` | stopped、未開始 scheduled lease、ordered members、freshness 等を仮定し、新 generation で仮想 `recordBatchStart`・unknown result・attention を生成した。operator resend では budget gate も追加した。実開始も結果も観測されていないため正規 restore に適用できず、state writer と relation を除去。 |
| `restoreSelectedUnknownOperatorResendKeepsRetryGate` | 旧 snapshot の cause が operator resend のとき仮想出力に同 batch の retry gate がある。正規の明示 batch / phase / gate 入力とは異なる仮想更新なので除去。 |
| `restoreSelectedUnknownPreservesNextAttempt` / `restoreSelectedUnknownPreservesCompleted` | 仮想 start / unknown result を経た出力で allocator と completed を保つ。仮想 restore の退役により除去。当時、旧 record helper に限る局所性質として `recordBatchStartPreservesNextAttempt` / `recordBatchResultPreservesNextAttempt` / `recordBatchStartPreservesCompleted` / `recordBatchResultUnknownPreservesCompleted` を残したが、後に旧 writer とともに4件とも退役した。正規 restore の保証ではない。経緯は [#1128 の宣言対応表](ConductorRestoreGateTrace1128.md#歴史記録の現行4定理)。 |
| `restoreRelDoesNotAssumeOldProviderStopped` / `restoreRelResetsGenerationLease` / `restoreRelPreservesAttemptOrigin` | relation は provider 停止を要求せず、旧 lease 解放と attempt 起点保持を述べた。仮想 relation の削除に伴い退役。実際の停止・lease 状態・永続性は未証明。 |
| `restoreRelPreservesBatchAndUnknownAttempt` / `restoreRelPreservesEveryBatchMember` / `restoreRelMembersAreNotPending` | 同じ batch、ordered members、attempt を仮想 unknown とし member を dispatched にする帰結。未観測 start を補うため退役し、正規 restore における kind / source / logical history の一般対応ではない。 |
| `restoredUnknownRecoveryContinueClearsAttention` / `restoreRelRecoverySelectionEligible` / `restoreRelConditionalRecoveryPathExists` | 仮想状態、availability true、gate 空等の条件で旧 confirmation・旧 recovery selection・matching start までの有限 path を示した。正規 phase / gate / lease 受理や開始の観測ではないため退役。 |
| `selectedShutdownHasNonemptyRestoreRel` / `selectedShutdownRestoreAndRecoveryTraceFromSeed` | 人工 pending seed → 旧 schedule / shutdown と仮想 restore 後 recovery の具体 witness。旧空 initial、正規 accept / commit、runtime からの到達を主張しない。仮想 relation がなくなるため除去。 |
| `selectedUnknownBeforeStartBridgeNonemptyFromSeed` | before-start bridge の人工 seed witness 自体は仮想 `RestoreRel` の証明を使っていた。これを分離せず retire し、当時一般の before-start item / batch history / identity / observation 保持定理を個別に残した。後続で旧 batch history 保持は退役し、item / identity / observation は明示比較入力の局所性質として残る。具体入力からの正規復元は主張しない。 |
| `restoreCandidateAttention`、`restoreCandidatesPreserveAvailability` / `restoreCandidatesPreserveHold` / `legacyRestoreCandidatesPreserveBudget` | 仮想候補の attention 設定、または仮想候補と before-start の組合せの各欄保持。前者を除去し後者は `beforeStartPreservesAvailability` / `beforeStartPreservesHold` / `beforeStartPreservesBudget` に限定。 |

独立の純粋な `ConductorRestoreCandidates.lean` の identity / key / count / selection と `chargeUnknownAttemptOnce` の局所定理、正規 `recoveryStartCandidate` は保持する。純粋 count は live ledger に適用しない。当時の before-start 試作は旧 `activeMetadata` / `stopped` を更新する比較 state だったが、後続で旧 `State` 依存とその更新を退役した。現行の候補は明示正規入力を変更せず、正規 restore の成功・外部 provider 停止ではない。

## 再現

履歴 revision を一時ディレクトリに展開して実行する。現在の build に import せず、historical を第二 reducer として参照しない。

```sh
tmp=$(mktemp -d)
git archive e89b5640c6cd0cee36309635bfa14745cf04b0ce formal/lean | tar -x -C "$tmp"
(cd "$tmp/formal/lean" && lake build --wfail && \
  lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean)
```
