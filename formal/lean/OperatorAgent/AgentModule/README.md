# AgentModule：独立外形・内部実行接続・二環境の配線

[OperatorAgent](../README.md) · [Coreの配線](../Core/README.md) · [Issue #1330](https://github.com/otolab/agents-ensemble/issues/1330)

AgentModuleの外形と、それを成立させるHarness内部Flowを分ける上部記述です。ModuleとHarnessは二重wrapperではありません。対象は**局所安全性と稼働中の意味的実行接続・二環境の接続**です。開始／resumeと公開結果粒度は未採用であり、Module全外形・Issue全体の完成ではありません。

| ファイル | 内容 |
|---|---|
| [Interface.lean](Interface.lean) | Flowに依存しない局所外形。受付・保持・非重複・意図適合 |
| [Flow.lean](Flow.lean) / [Refinement.lean](Refinement.lean) | 既存Queueと意図の確認・発行・実行記録、その局所外形への具体充足 |
| [Example.lean](Example.lean) | 制御まで含む非空経路。不適合対象・終結済み対象の発行禁止 |
| [Runtime.lean](Runtime.lean) | 同じcallのQueue実発行とAgentSession操作、完了記録、返却・handoffの接続 |
| [RuntimeProperties.lean](RuntimeProperties.lean) | 局所外形へのstep/stutter対応、実prompt非重複、発行・完了・返却の生成元、最終応答の帰属、会話識別の保存 |
| [RuntimeExample.lean](RuntimeExample.lean) | 受付から入力確定・実prompt・正常終結までの非空経路と、未記録返却の拒否・rejectからunknown返却・利用条件違反による停止経路 |
| [ConnectionInterface.lean](ConnectionInterface.lean) | 子に依存しない二会話の分離・提示／受付・通知の対象外形。Peerの依頼元・応答元保証 |
| [Connections.lean](Connections.lean) | 同じModuleモデルの別instance。内容観測・提示・受付・局所実行を分けた具体充足 |
| [Peer.lean](Peer.lean) / [PeerExample.lean](PeerExample.lean) | Conductor↔kind付きWorkerの親配線・生成元保証・依頼／返答の非空経路 |

## 局所外形の保証

`Flow.satisfies`は未終結不変条件と`LocalGuarantees`への具体充足です。Queueの到達性・`boundary_step`・`boundary_provenance`等から受付保持・send条件・包含・unknown反映を導きます。外形にQueue.Inputや内部Stateは埋め込んでいません。保持は「保持継続、または引渡し根拠を持つcallへの包含」であり、内部要求列の単調性を公開APIの無期限の全履歴保持要求にはしません。

元意図を受け、具体化・意味適合を確認した証拠を内部に保持し、発行はその証拠を使います。`control_matches`は保証全体を仮定せず、その確認と同じQueue制御から導きます。固定した`Interpretation.evaluation`だけで実表示・実状況への忠実性や一般の評価時点政策を示したとはしません。

`Example.control_path`・`normal_ending`は非空な同じFlowの経路です。`wrong_target_forbidden`・`stale_after_normal`は別対象への代用と古い終結対象への新たな発行を禁止します。解釈・投入規則は例専用で、網羅探索ではありません。

## External契約との対応：どこまで閉じたか

`Runtime`は、既存Flowをそのまま生観測の入口にはせず、意味的実行を接続した対象モデルです。

1. `invoke`が同じQueue callのBatch・入力・前列・利用宣言を保持し、Queueのissuedと同じinstanceのAgentSession.sendを共に進めます。`invoke_session`はそのsendが有効であることを導きます。
2. `progress`が同じsessionの非終端操作を通し、`settle`だけがfinish／reject／abortの後状態からPromptAttemptを作ります。終端後のidleは`terminal_idle`で既存AgentSession.stepから導き、環境に再要求しません。
3. その**同じ記録**の所属に既存`AdoptedAgentContract.prompt`を適用します。`provided`は独立に受けた値のままで、actualFinalと同じ値に定義して逃げません。`receipt_response`は`observesFinal`と`finalGenerated`から応答の帰属を導きます。
4. 返却は同じcallの完了台帳を、handoffはその台帳の正常成功と同じBatchを必要とします。`returned_from_completion`・`completion_has_invocation`は空台帳から、経路中の同じcall／Batchのsession sendと終端操作へ生成元を遡ります。`completion_history`は発行前・終端後の同じ列と選択を既存`PromptHistorySpec`へ接続します。無関係なraw通知を直接returned/handoffへ渡す構成子はありません。
5. `step_refines`と`step_guarantees`は、意味的接続の一段が局所Flowの一段かstutterへ写り、局所保証を保つことを示します。

**前提の種類**：AgentSessionの既存の理想操作と、指定記録集合に対する既存の採用Agent契約を使います。実providerやログreducerの適合は使っていません。`SessionRecords`自体が実記録の所属・フィールドの忠実性を未接続としているため、実観測からこの意味的操作への一般的対応は未証明です。名前だけのFaithful述語や新しいExternal公理では埋めていません。

入力は発行時に用いた純粋関数`encode : Batch → Nat`から作り、同じcallへの対応を保持します。一般の符号化が実内容を欠落なく表すこと、自然文の意味や属性の忠実な変換は未証明です。この相関を、全Batchの意味上の処理成功・物理保存・実I/Oのexactly-onceへ拡張しません。

`RuntimeExample.unknown_path`は同じ発行から入力確定後のrejectを経てunknownを返す別経路です。`unknown_is_not_pending`は実prompt決着後にもQueue返却反映前の未終結が残ることと、unknown返却済みでは未終結が消えprevious=failedとなることを区別します。全rejectの公開分類政策ではありません。

## AgentUse：同じPromptAttemptへの条件付き導出と契約適用

- `execute_has_no_prompt`・`issued_serial`は、Queueの未終結直列性と、同じcallの実行印・再実行禁止から実prompt発行前の非重複を導きます。AgentUse.validやserialPrompt=trueを前提にしません。
- `invoke`は受取宣言のserial値をコピーせず、発行前の`current.isNone`から`callUse`を構成して**同じInvocation.useへ保存**します。`callUse_valid`が、内部の非重複証明と残る四条件の協力からそのvalidを導きます。単に定数trueを置くのではなく、内部不変条件を外すと発行前のisNone=trueを導けません。
- `InvocationAt`に発行前状態と同じuseの対応を保持し、`completion_use_valid`が経路を遡って**当該Receipt.prompt.use.valid**を導きます。`completion_preserves`は、この結果と決着を`receipt.spec.preserves`に実際に渡します。別のvalid useや、応答の存在を使う証明ではありません。
- `UseRemainder`はmanagedExtensions・sameLog・listenerSafe・persistentSessionという既存四条件の協力です。当該callの適用区間に必要な条件であり、開始時の設定確認だけで全区間を検証したことにはしません。serial条件をここへ渡しておらず、5条件を丸ごとModule利用者に課すものでもありません。内部extension／listener管理とsession manager・writer・branch等の具体的な協力の実供給・実適合は未検証です。

sameLogは既存どおり、同じ列・排他的な外部writer・branch変更や旧記録の破壊的変更がないことを意味します。**同一managerに直列化された注入／extension追記を許します。Module以外の追記禁止・queue空・注入禁止は追加していません。** AgentSessionのこのsliceが全ての注入操作を列挙しないことを、実Agentにそれらを禁じる条件へ読み替えません。

既存PromptSpecの前提は分けて使います。preservesは同じuse.valid＋決着を、observesFinal／finalGeneratedはvalidなしで応答帰属を、successAddsはresolve＋提供正常stopから順序付き追加を導きます。`receipt_response`と`receipt_success`は後二者の経路のままで、利用条件と応答帰属を相互に導きません。

`RuntimeExample.rejected_use_and_preserves`は正常応答がない同じreject記録でvalid導出→preserves適用を実行します。`annotation_supplied`は受取宣言のserial=falseを信用せず、同じ実発行へ入れたuseが内部根拠からvalidになる例です。`failure_path`・`stopped_no_issue`は残る協力条件が破れた際の別の停止経路を示します。停止は既存promptや履歴を消さず、違反時の必ずの停止・自動検出実装・一般回復政策を保証しません。

## 二環境と履歴非共有

`Connection.State.agents`は同じRuntimeモデルの二つの別instanceです。`Connection.step_guarantees`は、局所操作が他方の履歴・Moduleを変えず、媒体操作・通知・内容観測・提示がprompt実行や受付を暗黙に起こさないことを示します。`acceptance_is_not_prompt`は明示提示した同じ要求の受付も、まだprompt実行ではないことを示します。

履歴は各instanceの`AgentSession.State.messages`で、既存`ThreadDialogue.Agents.context`の入力／判断の観測リストの別名ではありません。新しい`observed`／`presented`も履歴とは別であり、旧観測sliceとの等値・一般的な対応は主張しません。`Core.Conversation.Example.thread_to_input`は特定note本文→観測材料→同じ本文の要求→Module受付→Batchから計算した入力の確定→その入力を含むmodel contextでの実行までを追います。一般の自然文意味変換の正しさは別です。

`selection_preserved`・`distinct_selections`は、初期に別のsession／branch選択を持つ二会話が、稼働中の有限経路でも別のままであることを示します。履歴の値が一致しないという要求ではありません。明示提示によって同じ情報を渡すことは許し、provider全域の物理的非共有や停止／resume越しの独立性は示しません。

- **Conductor↔kind付きWorker**：`Peer.step_guarantees`・`Peer.satisfies`が独立した親外形の接続保証を満たします。依頼観測の元はConductor Moduleが保持した要求、応答観測の元は同じWorker callの完了記録です。`Peer.Example.request_reply_path`は観測→提示→受付→実prompt終結→相手による応答観測を実際につなぎ、`no_fabricated_reply`が未記録の返答を禁止します。返信観測はConductorの履歴や次promptへ自動投入されません。
- **Operator→Thread→Assistant**：[Core](../Core/README.md)に独立親外形と配線を置きます。同じRuntimeモデルとThreadの既存Untimed契約から、追記・内容観測・提示・受付・実行をつなぎます。通知なしの観測経路もあり、通知先行を唯一の必須順序にしません。

## 残る未接続・未決

- 開始／resumeの公開要求・結果・拒否、およびModuleの公開結果粒度は未採用です。内部の発行台帳・最終応答の帰属・相手観測は、その政策の採用ではありません。
- 実呼出し・観測と意味的なAgentSession操作／記録集合への対応、実作用の実行回数、provider適合、一般の入力変換・表示／評価状況の忠実性。
- Module公開利用条件全体と、四条件を満たす内部管理・環境協力の具体的供給／実適合。同じPromptAttempt.use.validの条件付き導出とpreserves適用は上記の範囲で証明しています。制御作用とExternal AbortSpec／InjectionSpecの実行対応も未接続です。
- 新モデルの公開再開・履歴復元、一般selector・参照寿命・全回復政策、通知の配送や提示・受付・応答の必達。旧保証は削除していません。

検証結果・固定head・人の判断はIssueを正本として記録します。既存Harness、下部、中間、Bridges、製品TypeScriptは変更していません。
