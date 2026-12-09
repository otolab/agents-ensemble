# inq17: 旧 shutdown / tick の退役

`14b10517` までの旧定義と証明を対象に、mode のない旧 `Event.shutdown`、`State.stopped`、旧 `Event.tick` / `State.now` を実除去した。旧要求を適当な mode に写す adapter や stutter event は置かない。時刻は比較 caller の `FlowComparison.now` として明示され、正規実行 clock ではない。停止の唯一の正規境界は明示 mode の `shutdownRequested` と別入力の `executionShutdownObserved`。

| 旧名・仮定 | 元の結論・退役理由・部分代替 |
|---|---|
| `Event.shutdown` / `State.stopped` | mode のない入力で `stopped := true`、effect 空。旧 reconnect 要求 guard は既に退役。要求なのか停止観測なのか判断できず旧入口と独立欄を除去。正規の mode と観測 flag / action は異なり完全一致ではない。 |
| `shutdownPreservesExistingLease` | 旧 shutdown の stopped と旧 active lease 保持。前者は mode / 観測から一般に復元できない。正規 `Shutdown.requested_preserves` / `observed_preserves` は実入力ごとに既存正規 lease / started / lastResult / gate を保持。 |
| `matchingSendStartedAfterShutdown`（さらに前の旧名） | 人工旧未開始 lease と旧停止入力後に旧 matching start が受理され dispatch を観測する。旧 start は inq16 で既に退役。正規の実在 lease で既存 event が受理され得ることと、runtime の実開始保証を混同しない。 |
| `Event.tick` / `State.now` | 任意時刻へ代入する無 effect の実行入口。guard は使わず、後退も可能。比較時刻を `FlowComparison.now` の明示入力へ切り、実 clock・単調性を仮定しない。 |
| `recoveryPossibleProbeStoppedStateFacts` / `recoveryPossibleProbeStoppedBeforeSelectionFacts` | 人工旧 lease / item と旧停止状態について Flow 射影の eligibility を観測。旧停止欄とイベントの退役により削除。正規 shutdown と Flow state の完全対応や到達保証はない。 |
| `selectedThenInfiniteTickRun_valid` / `selectedThenInfiniteTickRun_neverDispatches` / `selectedThenInfiniteTickRun_keepsPendingLease` | 人工旧 lease の不変 tick suffix について CoreRun・dispatch 不在・pending と旧 stopped の保持。tick 入口の退役で削除。正規 fairness・runtime 到達の保証ではなかった。 |
| before-start の `core.stopped := false` / 再 snapshot の `stopped := true` | 旧比較 state の仮想更新を除去。分類・identity / budget の純粋候補は保持し、旧 state 全体への依存と active metadata の仮想更新も後続区切りで除去した。正規 shutdown / restore の受理や provider 停止は生成しない。 |

正規定理 `requested_gates` / `observed_gates` / `shutdown_blocks_new_requests` は要求または観測で新規 send / reconnect / inbox select・start / hold selection を gate する局所性質。既存 lease の開始・結果を禁止しない。停止観測は毎回 `stopExecution` action を返し、mode を作らない。最初の要求 mode を保持する。固定検査は `formal/ShutdownChecks.lean` と既存 `ContractChecks.lean`。

TS session の mode 付き要求 caller は未接続。`conductor-session-driver.ts` の停止観測 caller は abort signal を確認し新規一時 state で action を消費するものであり、共有正規 state の連続実行や provider 停止完了を示さない。

旧 revision 再現: repository root で `git archive 14b10517 formal/lean | tar -x -C <temp>`、その `formal/lean` で `lake build --wfail` と `lake env lean Ensemble/ToBe/ConductorCoreAxioms.lean`。旧 Lean 証明の再現であり runtime 到達や一般同値ではない。
