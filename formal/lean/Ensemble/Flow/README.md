# 上部スライスの読み方

> `Flow/` のスライスごとに、何を述べ、何を述べないかを置く。一覧は [formal/lean/README.md](../../README.md)。

## SessionResume（#1031）

#1031 の harness 停止・再起動から Issue session 復元までの性質文面。**オペレータによる文面レビューの入口**。一件に注目した抽象 view であり、全 child の開始時追跡や保存形式を定めない。対応する例示 relation と証明は [`../ToBe/SessionResumeProof.lean`](../ToBe/SessionResumeProof.lean)、既存モデル・実装との未接続は [BRIDGE.md](../../BRIDGE.md#issue-session-の停止と再開-1031) に記す。

### 停止から再開までの読み方

`SessionResume.lean` は論理 Issue session の同一性、worker outbox commit 後の保持と同一性、send unknown の保全、遅延旧 send result の誤帰属防止、復元と実行権限の分離を、それぞれ別の上部条件として記す。`AuthorityRequiresDecision` は権限なしからの獲得を独立の `authorize` 判断に限定し、判断主体や保存方式は選ばない。`OutcomeRecoveryPossible` は到達状態ごとに環境が受理する経路を選べるという可能性で、最終配送・時間内成功を約束しない。process crash と電源断、通常 teardown と crash を区別する。

`SessionResumeProof.lean` の `exampleSafety` は追加した権限条件を含め例示 relation の全一段を対象とする。`unauthorizedAcrossRun` / `noStartWithoutDecision` は上部条件を満たす任意 relation で、判断なしの有限実行とその後の開始を扱う。観測欠落・旧応答による権限獲得はそれぞれ上部条件に反すると示し、`decisionEnablesResumeWitness` は別の判断後に開始できる例を示す。`retainedUntilInbox` は上部保持条件を仮定した任意の有限実行、`unknownAcrossRun` は例示 relation の根拠なし有限実行を対象とする。`exampleOutcomeRecoveryPossible` は例示 relation でのみ、環境が handoff を受理する経路を示す。`conditionalResumeWitness` と `committedBeforeCrashWitness` は同じ履歴をつないだ有限例である。例示 relation が稼働中に handoff 受理や authorize を選べることは、現実の実行条件の証明ではない。

これらは #855 の `RecoveryPossible`（指定 relation の**全 reachable pending**に対する経路）の代用ではない。Flow の batch / pending・`ConductorRestore`・runtime への trace 接続、保存成功、outbox と inbox の protocol、旧 outcome の相関は未証明。send の結果確定と delivery ack の間に crash した場合などもこの一件 view だけではモデル化しない。実行中 counter の文書・call site の差異は [既報](https://github.com/otolab/agents-ensemble/issues/1031#issuecomment-7407640364)の別問題であり、この条件の前提にしない。

## Shutdown（#1073）

#1073 の shutdown と dispatch に関する性質文面。既存 `Spec.lean` を変更せず関心事を分けたスライスで、選択と実開始、要求と判断の根拠、遅延結果の観測と反映を区別する。新規開始禁止の境界は未決。例示 relation・有限履歴・負例は [`../ToBe/ShutdownExamples.lean`](../ToBe/ShutdownExamples.lean) に置き、実装の適合や `RecoveryPossible` の成立を示さない。既存 Flow、下部、runtime との接続も未検証。process 終了・owned resource teardown は既存 ADR に従う。

## RetryBudget（#1093）

#1093 の自動 send budget と inbox 停止に関する上部条件。ADR 0088 / 0091 の**将来契約**であり、durable inbox は現行 runtime に未実装。閾値は抽象化し、ADR の目安3単位は停止規則の docstring と有限例に記す。既計上 attempt に後から未呼び出しの根拠が得られる場合は、禁止せず未決の再分類関係に渡す。通常分類と境界の非干渉、未決関係への前提を分け、全履歴の `Safety` はこれらの前提の下でのみ述べる。再分類を安全な回復と証明したものではなく、その関係が未呼び出し除外を支えることも未証明。[`../ToBe/RetryBudgetExamples.lean`](../ToBe/RetryBudgetExamples.lean) の例はモデル内の有限履歴・負例であり、実装との対応、通知受領、選択後の必須実行、保存方式や crash をまたぐ保持を示さない。既存 Flow・#855・下部との接続も未検証。
