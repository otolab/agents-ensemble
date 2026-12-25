# SessionResume

[Ensemble の入口](../README.md) · [Lean の入口](../../README.md)

### 理想スライス：Issue session の停止と再開（#1031）

| ファイル | 役割 |
|---|---|
| [`Ensemble/SessionResume/Interface.lean`](Interface.lean) | 停止・再開に関する独立した理想の条件と条件付き回収可能性 |
| [`Ensemble/SessionResume/Example.lean`](Example.lean) | 充足例、有限 witness と任意 relation に関する条件付き帰結 |

外形と充足例はあるが、子モジュールによる詳細化と下層による置き換えは未接続。例示 relation は下層モデルではない。保存・runtime の適合は未検証。範囲と既存 Flow との未接続は [以下の説明](#sessionresume1031) を参照する。

## SessionResume（#1031）

#1031 の harness 停止・再起動から Issue session 復元までの[理想外形](Interface.lean)。**オペレータによる文面レビューの入口**。一件に注目した抽象 view であり、全 child の開始時追跡や保存形式を定めない。[例示 relation・有限 witness と任意 relation の条件付き帰結](Example.lean)は下層モデルや子の配線ではない。子モジュールによる詳細化と下層による置き換えは未接続で、保存・runtime の適合は未検証。既存モデル・実装との未接続は [BRIDGE.md](../../BRIDGE.md#issue-session-の停止と再開-1031) に記す。

`Example.lean` は定理の完全修飾名との互換性を保つため、移動前の `Ensemble.ToBe.SessionResumeProof` 名前空間を維持している。

### 停止から再開までの読み方

`Interface.lean` は論理 Issue session の同一性、worker outbox commit 後の保持と同一性、send unknown の保全、遅延旧 send result の誤帰属防止、復元と実行権限の分離を、それぞれ別の上層条件として記す。`AuthorityRequiresDecision` は権限なしからの獲得を独立の `authorize` 判断に限定し、判断主体や保存方式は選ばない。`OutcomeRecoveryPossible` は到達状態ごとに環境が受理する経路を選べるという可能性で、最終配送・時間内成功を約束しない。process crash と電源断、通常 teardown と crash を区別する。

`Example.lean` の `exampleSafety` は追加した権限条件を含め例示 relation の全一段を対象とする。`unauthorizedAcrossRun` / `noStartWithoutDecision` は上層条件を満たす任意 relation で、判断なしの有限実行とその後の開始を扱う。観測欠落・旧応答による権限獲得はそれぞれ上層条件に反すると示し、`decisionEnablesResumeWitness` は別の判断後に開始できる例を示す。`retainedUntilInbox` は上層保持条件を仮定した任意の有限実行、`unknownAcrossRun` は例示 relation の根拠なし有限実行を対象とする。`exampleOutcomeRecoveryPossible` は例示 relation でのみ、環境が handoff を受理する経路を示す。`conditionalResumeWitness` と `committedBeforeCrashWitness` は同じ履歴をつないだ有限例である。例示 relation が稼働中に handoff 受理や authorize を選べることは、現実の実行条件の証明ではない。

これらは #855 の `RecoveryPossible`（指定 relation の**全 reachable pending**に対する経路）の代用ではない。Flow の batch / pending・`ConductorRestore`・runtime への trace 接続、保存成功、outbox と inbox の protocol、旧 outcome の相関は未証明。send の結果確定と delivery ack の間に crash した場合などもこの一件 view だけではモデル化しない。実行中 counter の文書・call site の差異は [既報](https://github.com/otolab/agents-ensemble/issues/1031#issuecomment-7407640364)の別問題であり、この条件の前提にしない。
