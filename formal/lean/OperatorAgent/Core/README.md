# Core：二会話と共有Threadの稼働中対象配線

[OperatorAgent](../README.md) · [共通AgentModule](../AgentModule/README.md) · [共有Thread](../Thread/README.md)

`Interface.lean`の従来の`Core.Interface`と、`Wiring.lean`の`Components`は骨組みとして保存しています。以下の具体接続は別名前空間`Core.Conversation`に置きます。Componentsの旧HarnessスロットがModuleへ接続済みになった、という意味ではありません。

| ファイル | 独立外形／配線／根拠 |
|---|---|
| [Interface.lean](Interface.lean) | `Conversation.Interface`は内部Flowや具体Threadをimportしない親の対象外形。二会話の分離、共有媒体の追記専用性、観測内容の出所 |
| [Wiring.lean](Wiring.lean) | `Conversation.State`・`Step`が同じModuleモデルの二instanceと一つの`Thread.Untimed`を具体配線。`step_guarantees`・`satisfies`が独立外形を満たすことを導く |
| [Formation.lean](Formation.lean) | 成立条件・実read・同じ実使用資源を通る共通Module経路を親の実agent遷移へ投影。他方のAgentとThreadを保持 |
| [Example.lean](Example.lean) | Operator→Thread→Assistantの非空経路、通知なし観測、通知だけでは内容を得ないこと、提示だけでは受付しないこと、別履歴と会話識別の保存 |

## 根拠と区別

- `Connection.step_guarantees`を使って、局所Module操作が他方の会話履歴・Moduleを書き換えず、共有媒体や通知がどちらの会話にも暗黙提示されないことを導きます。
- Threadについては、既存`Thread.Satisfies`とその`assumptions`だけを使用します。親の分離保証や、観測後の一致全体を環境へ仮定しません。`sharedPrefix`はThreadの追記専用性から、`observedContent`は同じlookupの個別履歴と全体履歴の順序付き射影の一致から導きます。
- 書込み・通知・内容観測・会話への提示・Module受付・prompt実行を別にします。`observe`の根拠は同じThreadのlookupであり、通知先行は必須条件ではありません。通知は参照の受領を区別する対象操作で、具体的な通知の生成・配送・Thread参照との実対応は未接続です。
- 内容観測や提示は別の`observed`／`presented`へ入り、LLM履歴そのものには入りません。受付後の同じModuleがpromptを発行し、入力を確定する段階で初めて、そのinstanceの意味的session列が変化します。`Example.notePresentation`は特定noteの本文を要求本文へ構成し、`thread_to_input`がその観測材料・受付要求・Batch・計算された実入力・model contextの相関を非空経路で示します。全ての提示にこの変換を強制せず、一般の意味変換の正確さも主張しません。
- `connection_path`は親経路を共通の二配置経路へ写します。`Example.sessions_distinct`は、その経路の前後で別session／branchが保たれることを示します。`sameLog`を二会話間の非共有の根拠にはしていません。

## 会話履歴と既存の観測slice

履歴の対象は各Runtime instanceの`AgentSession.State.messages`です。modelに渡すcontextは同じinstanceの`AgentSession.State.context`で、確定message列とも区別します。一方、既存`ThreadDialogue.Agents.context`は入力提示・判断を記録する観測sliceです。新しい履歴をその別名にはしておらず、旧sliceへの一般的な対応や実providerの全履歴との一致も主張しません。

分離は全ての親Stepについて`Conversation.step_guarantees`→`Connection.step_guarantees`で示します。局所Module操作は他方の履歴を、Thread操作は両方の履歴を変えません。同じ内容が明示伝達されて両方の履歴へ入ることは許され、履歴値の恒常的な不一致を条件にはしていません。

## 実際の非空例

`Example.normal_path`は、既存`Thread.ThreadDialogue.system`へのOperatorのgeneral追記から、Assistantの内容観測→提示→同じ要求の受付→共通Moduleの実prompt→引渡し→Queue終結までをつなぎます。Operatorの別履歴`[100]`は変わらず、Assistantの履歴は`[]`から`[10,11]`へ進みます。この経路に通知はありません。

`write_is_not_delivery`・`presentation_is_not_acceptance`・`notice_is_not_content`が段階を混ぜない境界例です。`satisfies`は同じ具体配線が独立親外形の対象部分を満たすことを示し、子を並べた型に親外形を呼び換えたものではありません。

これらはモデル内の意味的経路です。実runtime、物理保存、Threadの時刻付き外形、provider全域の履歴非共有、停止／再開越しの復元、AgentUseの四協力条件の実供給・実適合、一般の入力意味変換、通知や応答の配送必達は未検証です。入力別の公開追跡案は取り下げており、内部の相関を公開照会機能に読み替えません。旧inq-4の二択は取り下げています。Moduleの外形に成立条件を含め、HarnessがExternalとの対応を成立・維持・再確認する責任を持ちます。新規の意味的成立と通常維持は[Formation](../AgentModule/Formation.lean)、実create成功→成立条件の導出・resumeの一般再照合根拠は未接続です。

この親の`formation_placement`が共通Moduleの実Runtime経路を既存の配線へ通します。[非空例](../AgentModule/FormationExample.lean)の`core_run`は他会話とThreadを変更しません。全旧親遷移への資源対応の無条件な拡張ではなく、今回のHarness管理を通す経路です。これでAgentの投稿選択や親による発言観測までを完了したとはしません。

共通Moduleの[会話提示](../AgentModule/Presentation.lean)は、実応答とHarness状況を由来別に示す責務です。この提示列とCore親観測の全面統合はまだ示しておらず、Assistant応答を自動でThreadへ投稿する政策も追加していません。

Conductor／kind付きWorkerの別接続環境は、製品固有のCore・席を流用せず、同じModuleモデルを使った[Peer配線](../AgentModule/Peer.lean)と[非空例](../AgentModule/PeerExample.lean)に置きます。人の席にHarnessを適用しません。
