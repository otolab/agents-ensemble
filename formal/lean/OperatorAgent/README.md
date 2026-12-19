# OperatorAgent の設計

[Lean の入口](../README.md) · [方法論](../../../docs/contract-layers.md) · [ADR 0105](../../../docs/adr/0105-operator-agent-uppermost-structure.md)

人の入口と、二つの独立会話・共有スレッドを持つ本体を扱います。共有 Thread の個別・全体の外形と具体対応は [Thread](Thread/README.md)、既存の具体設計は [ThreadDialogue](ThreadDialogue/README.md)、[AssistantIO](AssistantIO/README.md)、[AssistantIngest](AssistantIngest/README.md) にあります。

### operator-agent の最上部：構造の骨組み（#1277）

`OperatorAgent` は Ensemble Core の席・配線を import しない独立 library。`OperatorAgent.lean` が入口と本体の骨組み、および既存モデルの例を集約 import する。集約は本体への接続ではない。既存 ThreadDialogue・AssistantIO・AssistantIngest は具体設計と性質を持つ。骨組みとの実配線・関係の証明、実 runtime 適合は示していない。

| ファイル | 役割 |
|---|---|
| [`OperatorAgent/Interface.lean`](Interface.lean) | システムの独立した最上部外形の置き場 |
| [`OperatorAgent/Entry/Human.lean`](Entry/Human.lean) | 人の起動・対話・明示操作の入口の置き場 |
| [`OperatorAgent/Core/Interface.lean`](Core/Interface.lean) | 本体の独立した外形の置き場 |
| [`OperatorAgent/Core/Wiring.lean`](Core/Wiring.lean) | 二 instance・役割別接続・共有媒体・外部相手の置き場 |
| [`OperatorAgent/Harness/Interface.lean`](Harness/Interface.lean) | 一会話の受付・送信・引渡し根拠と、意図の保持・制御の対象相関を表す部分外形。対象解釈などは未形式化 |
| [`OperatorAgent/Harness/Example.lean`](Harness/Example.lean) | 正常経路・同内容二受付・遅い制御返却等の有限例。実物への適合や進行の証明ではない |
| [`OperatorAgent/Thread/Interface.lean`](Thread/Interface.lean) | 個別 Thread と全体の独立外形。三群の時刻なし対象部分と時刻付き理想 |
| [`OperatorAgent/Thread/ThreadDialogue.lean`](Thread/ThreadDialogue.lean) | 基底モデルの時刻なし対象部分の条件付き具体充足・有限例。[対応と未接続](Thread/README.md) |
| [`OperatorAgent/Wiring.lean`](Wiring.lean) | 最上部の入口と本体の配線の置き場 |

Harness の草案は [#1312 の構造案](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7864571136) と受付合意を足場に、未引渡しと未終結、前回状態を区別する。内容と受付単位も分け、同内容二件のうち一件に根拠を得ても他方が残る有限例を置く。発行時に未終結 send がなく、前回状態が failed でないことは必要だが、failed からの回復や他の投入条件は未完成である。

発行・根拠観測・未終結・制御返却は論理履歴から導く。新規開始からの `eventOrigin`、`evidenceHasEarlierIssue`、`reportHasEarlierObservation`、`sendReturnHasEarlierIssue`、`controlReturnHasEarlierIssue` は、履歴に現れた事実の生成元と順序を示す。`noRepeatedInput`・`noRepeatedSend`・`noRepeatedControl` は論理 occurrence の再利用を、`serialAcrossRun` は未終結の重複を排除する。`serialAfterRestore` は到達可能な過去との履歴一致を条件とした非重複に限り、復元された全観測の整合や証拠の供給は示さない。論理履歴は実装の台帳、全履歴保持・公開・永続化を要求せず、具体 ID の採番や再利用も定めない。

引渡しの観測・報告には同じ受付単位と発行済み batch の対応を要求する。実際にその send に引き渡されたことを言うには、Agent／runtime と接続からの観測が実際の対象と事実に忠実である必要がある。`EvidenceSoundAt` はその条件の候補を露出するが、外部仮定の採用・充足も実 runtime 適合も示さない。

対象制御は [conductor の採用方針](https://github.com/otolab/agents-ensemble/issues/1312#issuecomment-7864668901)に従い、送信側意図の受付・保持・公開と、一回の発行済み制御の元意図・対象・返却を分ける。遅い返却の元対象保持と別 send の未終結保持は部分外形の性質である。一方、意図が何を指すかと、実際に発行した対象がその意味に適合することは未接続で、対応関係を置いただけでは示せない。評価時点、参照の公開方法・寿命、受付後の参照再利用、送信可否や回復に関わる他の状態更新も未決・未形式化である。有限例はこれらを決定するものではない。

R3〜R5 の読み合わせ用に、failed は `other` だけでは解除しないこと、時点付き状況の処理中・未引渡し、resume 失敗後の停止と人への別の通知入口を追加した。通知入口は失敗 Agent を呼び出す操作と論理的に分けたもので、実際の経路の独立性や配送は未検証。人が始め直しを選ぶまで停止を保つが、選択後の自動復旧や新会話の構造は決めていない。`ControlMatchesAt` は評価時点と解釈を与えた場合の適合で、実際の発行に強制する完成契約ではない。`LateControl.targetRace` は表示時 S1・発行判断時 S2 の解釈例であり、時点の決定ではない。`recheckAfterWithdrawal` の先行記録は説明用の有限例で、実物の記録や全入力に必要な条件ではない。通常入力の最優先化・Esc の操作単位、押し出し入力と send の相関、属性・記録の一般条件と回復根拠は未完成である。

既存 External の import は仮定の参照であり、既存 Agent 契約・実物との接続を意味しない。仮定の内容、外部からの観測供給、実際の二会話の独立性はこの骨組みでは形式化していない。
