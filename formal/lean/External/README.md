# External：外部の仮定・要求・観測

[Lean の入口](../README.md) · [方法論の外部モジュール](../../../docs/contract-layers.md#外部モジュール)

自前の独立システムが依存する意思決定者、runtime、対象と環境、保存を扱います。mock や採用する要求を置いたことは、実物が満たす証明ではありません。

| 場所 | 内容 |
|---|---|
| [DecisionMaker.lean](DecisionMaker.lean) / [Runtime.lean](Runtime.lean) / [TargetAndEnvironment.lean](TargetAndEnvironment.lean) / [Storage.lean](Storage.lean) | 外部相手の mock と仮定の置き場。Storage は状態型を引数とする同期保存条件の初稿と既存 Mock への変換を含む。採用は別途示す。 |
| [Ensemble/](Ensemble/) | Operator-Agent が稼働中 Ensemble に要求・観測できる七操作の外部契約と非空例（#1338）。実装適合と親への接続は未検証。 |
| [Runtime/Prompt/](Runtime/Prompt/) | 成功時の記録の外形と充足例 |
| [Runtime/AgentBoundary.lean](Runtime/AgentBoundary.lean) | 採用する Agent の prompt・abort・注入の契約と旧観測候補 |
| [Runtime/AgentSession.lean](Runtime/AgentSession.lean) / [Checks](Runtime/AgentSessionChecks.lean) | 履歴と再開の理想モデル、定理・有限例 |
| [Runtime/ToolProtocol.lean](Runtime/ToolProtocol.lean) | #1330：設定された理想AgentのTool提供/識別/引数/対応結果の語彙、旧遷移への条件付き対応、単一slot環境mock |
| [Ensemble/Agent/Pi/Contract.lean](../Ensemble/Agent/Pi/Contract.lean) / [Bridges/PiAgentChecks.lean](../Bridges/PiAgentChecks.lean) | Pi の外部観測モデルと比較・例。観測モデル本体の最終所属は未決 |
| [Ensemble/Agent/Pi/Contract.lean](../Ensemble/Agent/Pi/Contract.lean) / [Pi/Projection.lean](Runtime/Pi/Projection.lean) / [ProjectionChecks.lean](Runtime/Pi/ProjectionChecks.lean) | Pi 1.6.1 の外部観測、旧 View への部分射影・採用仕様用試行と有限例。観測モデル本体の最終所属は未決。旧 Bridges 2入口・namespace は維持 |

## 設定されたTool対象部分（#1330・4.1）

`ToolProtocol.AgentView.tools`は**同じ理想Agentへ提供した一覧**で、Harnessのdecoderだけの設定ではありません。`Calling`は同じ提供一覧・固定部分解釈・有効な既存`callTool`、`Returning`は同じAgentの`toolResult`を述べます。既存AgentSession/AgentBoundaryの意味は変更せず、任意の既存External/providerがこの規約に従うという振る舞い仮定も追加しません。実SDKのTool提供/行為/結果対応は未検証です。

`Environment`は要求を同じ私的routeのslotへ受領してから、事前固定した部分bodyが値を返した場合だけそのslotの結果を生成するmockです。payloadの同値を呼出し相関に使わず、操作成功・必達・必終結や未決失敗政策を規定しません。実送出の前後経路と同Invocationへの返却をつなぐ証明・非空例は[AgentModule/Tools](../OperatorAgent/AgentModule/Tools.lean)に置きます。Worker/Threadの実操作からこの結果源を得る接続は4.2/4.3へ残します。

## 保存の外部条件（#1314）

`Storage.IO` / `Laws` は投稿や既読を知らない状態全体の保存条件であり、`toMock` は既存 `Mock` の型を変えない。完了した同期成功は指定状態を確定し、既知失敗は確定状態を変えない。確定状態を返す読取りを関係として提供し、完了した読取りはその状態を返す。他の更新を含まない通常停止は状態を保ち、一回の更新途中の停止は前か指定した後のいずれかとなる。関係の提供は期限内の応答や実媒体の回収必達ではなく、途中停止のどちらかを選ぶ保証でもない。理想保存 IO に対する従来の要求の採否は [#1314 の記録](https://github.com/otolab/agents-ensemble/issues/1314#issuecomment-7878595251)を参照。これは新たな外部条件や他の対象への適用の承認ではなく、実物の適合は未確認。書込みは法則だけでは空でもよく、Thread 側に非空な有限例を置く。条件の親スロットとの接点、Thread の解釈と既決との差は [Thread/README.md](../OperatorAgent/Thread/README.md#保存既読と-external-の接点1314) を参照する。Ensemble にはこの具体条件を自動的に適用しない。

## Pi への送信（#1210）

[`AgentBoundary.lean`](Runtime/AgentBoundary.lean) は ensemble が採用する `PromptSpec` / `AbortSpec`、論理永続列と注入の契約を、Pi の観測モデルと独立に宣言する。成功は prompt resolve と接続面に提供された今回最終応答の正常 stop であり、成功時の旧列保持・今回入力と応答の追記、応答提供の正確さは Agent の義務。注入でも免責せず、run 全体の最後の assistant を今回応答と無条件に同一視しない。abort の両決着後 idle と処理された注入の報告・保存を別に扱う。旧 Q0–Q2 の観測候補も残す。Pi の一般適合や観測供給は未接続。旧 Q0–Q2 View と採用仕様用 PromptAttempt は [Projection](Runtime/Pi/Projection.lean) で別々に構築し、[Checks](Runtime/Pi/ProjectionChecks.lean) は Pi の有限観測と採用仕様・queue の人工例を一体保持する。外部から与える chain・帰属・完全性・usage は実供給の証明ではない。旧 `Bridges.PiAgent` / `Bridges.PiAgentChecks` module は import shim、同名 namespace を保持する。観測本体の候補・必要根拠・決定者は [配置表](../Bridges/PLACEMENT.md) を参照。列の取得・再開・context は、下記の #1213 の理想モデルに重ねる。部分射影と限界は [BRIDGE](../BRIDGE.md#pi-との接続面1210) を参照する。

## Agent session の履歴（#1213）

[`AgentSession.lean`](Runtime/AgentSession.lean) は、`ensemble session` 等で履歴を読める理由を Agent に求める理想の流れとして記述する。送信された入力を同じ session の選択 branch に確定し、その入力を含む context で LLM のターンを開始する。assistant の tool 呼出し、tool 結果と応答を順に確定列へ追加し、利用側がその列を取得できる。介在変更がなく、対象を完全に読める条件では、同じ選択を再開して同じ履歴を読める。選択違いや読取不能は空の履歴とは区別する。対象は確定 message で、管理 entry や compaction 要約は通常 message と混ぜない。

理想モデルでは、入力確定前の abort / reject は今回の入力を追加せず、確定後は入力と途中の確定済み message を保持する。`abort` は要求ではなく対象 prompt の終了時点であり、中断応答があれば終了前に追加する。#1210 の `AbortSpec` は対象の最終 aborted 応答の保存を別に要求する。注入・extension の独立操作はこの局所モデルに含めず、#1210 の注入契約を変更・禁止しない。既存の `PromptSpec` と同じ前後の列を `PromptHistorySpec` で参照するが、上下の一般的な一致や実記録の供給は証明しない。

retry と compaction は確定列を消さずに model context を変えられる。保存要約は message 列とは別に保持する。理想モデルでは、列からの項目・編集・要約はそれぞれ確定記録を参照し、system prompt 等の外部項目は区別する。context の各項目の取得 API や、全 message を model に必ず渡す規則は定めない。[有限例](Runtime/AgentSessionChecks.lean)は通常の送信から取得・再開までを一続きで示し、停止と context の差も検査する。`abortKeepsMessages` / `rejectKeepsMessages` は理想の一段での保持、`readAfterResume` は同じ選択を完全に読める場合の帰結である。

この具体モデルと Checks は外部 Agent/runtime の内部として `External/Runtime/` に置く。Checks には一般定理と有限例が混在する。

これは実装全経路や物理的な durability の証明ではない。理想モデルの段階を現実に常に識別できること、未保存なら未処理であること、厳密な重複排除や再送方法は要求しない。現実の障害と Pi の限定的な根拠は [対応表](../BRIDGE.md#agent-session-の履歴1213) に分ける。
