# AgentModule：独立外形と内部Flowの局所対応

[OperatorAgent](../README.md) · [Issue #1330](https://github.com/otolab/agents-ensemble/issues/1330)

Module外形と、それを成立させるHarness内部Flowを分ける上部記述です。AgentModuleとAgentHarnessを二重wrapperにはしません。この記述は、Module全外形や二環境の接続の完成ではなく、受付・保持・非重複・意図適合の対象部分です。

| ファイル | 内容 |
|---|---|
| [Interface.lean](Interface.lean) | Flowに依存しない観測・局所保証・未終結の不変条件。既存の共有語彙だけをimport |
| [Flow.lean](Flow.lean) | 既存Queueと到達性、モデル内実行記録、元意図の受付・確認・具体対象での制御発行 |
| [Refinement.lean](Refinement.lean) | Queueの既存証明と内部記録から局所保証を導く。実行の知識保存・再実行禁止 |
| [Example.lean](Example.lean) | 同じFlow上の受付・準備・実行・意図受付・確認・制御・正常終結。異なる対象の代用禁止、終結後の古い対象の発行禁止 |

## 示した保証と根拠

- `Flow.satisfies`は、`Interface.Invariant`と`LocalGuarantees`への具体充足です。Queueの到達性から未終結の非重複・failed時の未終結不在を、既存の`boundary_step`・`boundary_provenance`等から受付保持・send出力条件・包含・unknown反映を導きます。外形にQueue.Inputや内部Stateを埋め込んでいません。
- `prepared`は作用出力の相関であり、モデル内実発行・引渡しとは別です。実行遷移は既知の未終結callを指定し、`executions`を更新します。`execution_correlated`と`no_reexecution`はこのモデル内事象の相関と同じcallの再実行禁止を示します。実I/Oのexactly-once保証ではありません。
- 意図を受付した後、具体的な意味適合を確認した証拠を内部に保持し、その証拠を制御発行に使います。一般の`LocalGuarantees`全体を前提にするのではなく、`control_matches`は確認で得た適合と同じQueue制御遷移から導きます。固定した`Interpretation.evaluation`は各意図受付に対応する状況を表し、一般の評価時点政策や実状況への忠実性を証明するものではありません。
- 保持の外形保証は、後続でも保持するか、引渡し根拠を持つcallとの包含があることです。内部の要求列が単調であることを、公開APIの無期限の全履歴保持要求にはしていません。

`Example.control_path`と`normal_ending`は、同じ内部Flow上の非空な有限経路です。例専用の既存Policyと、明示対象0・評価状況7という具体的な解釈を使います。`wrong_target_forbidden`は同じ元意図をcall1で代用できないこと、`stale_after_normal`は正常終結後の古いcall0へ新たな制御を発行できないことを示します。網羅探索・実runtime再現ではありません。

## 対象外・未接続

- 開始／resumeの公開要求と、call単位の本文応答・包含要求への結果提供は、この局所外形に含めていません。未採用案を完成仕様にするものではありません。
- External Agentの`PromptSpec`等と、内部の実行・返却・応答事象の対応は未接続です。現在のQueue由来の返却・handoffは相関済み論理入力であり、生観測の忠実性や実行事象からの生成まで示していません。Module利用条件とAgentUseの導出も対象外です。
- 元意図と実際の表示・評価状況の忠実対応、一般selector・参照寿命・回復政策、実Agentの適合は未検証です。
- 二会話履歴とThreadによる明示伝達、Conductor／kind付きWorkerとOperator／Assistantの親配線は、この局所充足からは導けません。

検証結果・対象head・人の判断はIssueに記録します。既存Harness、下部、中間、製品TypeScriptは変更していません。
