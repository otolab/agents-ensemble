# ADR 0105: operator-agent を人の入口と二会話の本体に分ける

- Status: proposed
- Date: 2026-12-18
- Related: [Issue #1277](https://github.com/otolab/agents-ensemble/issues/1277), [#1187](https://github.com/otolab/agents-ensemble/issues/1187), [#1207](https://github.com/otolab/agents-ensemble/issues/1207), [#1210](https://github.com/otolab/agents-ensemble/issues/1210), [ADR 0102](0102-uppermost-contract-structure.md), [ADR 0104](0104-serial-conversation-turns.md)

## Context

operator-agent は、人との対話、外部の観測・整理と conductor への送信を担う。二つの独立した会話と共有スレッドを持つ構想は [#1187](https://github.com/otolab/agents-ensemble/issues/1187) と [#1188](https://github.com/otolab/agents-ensemble/issues/1188) で検討され、Agent と harness の共通骨格は [#1207](https://github.com/otolab/agents-ensemble/issues/1207) で暫定的に設計された。その後、[#1210](https://github.com/otolab/agents-ensemble/issues/1210) は Agent の接続面と tool ループの責務を見直した。

新しい最上部の考え方に照らし、operator-agent を Ensemble 自体とは独立したシステムとして捉え直す。既存の二者や共通骨格を廃棄することも、完成品としてそのまま採用することも先に決めない。人と合意した[統合案](https://github.com/otolab/agents-ensemble/issues/1277#issuecomment-7834261875)を、この ADR と Lean mock の骨組みに置く。詳細契約・既存資産との接続・実装の適合は後続である。

## Decision

### 入口と本体

人が起動し TTY で対話・操作する入口と、operator-agent の本体を分ける。人は operator と対話し、operator と assistant は各自の独立した Agent 会話を持ち、共有スレッドを介して協働する。人以外の外部入力は基本的に assistant が受け、conductor への依頼・返答も assistant 側の手段とする。手段を持つことは判断や送信が必ず発生することを意味しない。

人の共有スレッド直接アクセス入口は現時点で設けず、将来の追加も今回検討しない。外部プログラムから operator-agent へ接続する入口の有無は確定していない。watch や Ensemble への外向き接続を、新しい入力入口の存在と混同しない。

本体には、同じ共通ハーネス外形の operator・assistant 用の別 instance、役割別の接続、共有スレッドを置く。Agent は内部の tool ループを担い、各 tool 実装の効果や外部試行の相関は役割別接続側の材料とする。tool の戻り値をすべて新規ターンの入力に変換しない。旧 #1207 の全 tool 仲介を共通コアに戻さない。

operator-agent は Ensemble Core の席や配線を import・変更・再利用せず、自前の外形と配線を設計する。`formal/lean/OperatorAgent/` に独立した上部 mock の置き場を設ける。各外形と親の配線は別に置き、子の組から親の外形を定義しない。

### メッセージと操作の区別

- **message** は属性付き入力の受付単位。**batch** は一回の send に渡す payload の値であり、message 属性から要件を合成する。batch の早期確定・発行時構築や選択・再選択の方式は決めない。操作に指定した message の同一性を保ち、発行済み payload は後から変更しない。
- **予定操作**は `send(batch)`、対象 send への interrupt、resume 等の意図・発行条件・依存を表す。受付順と発行順を分け、対象 send の存在だけでなく実際の発行条件を満たした操作を発行する。未発行予定は取り下げられるが、発行後の外部効果が消えたとは扱わない。
- **観測履歴**は発行・返却・判明・記録確定と、それらの対象・操作 ID の関係を表す。予定操作の列と観測履歴は別であり、いずれも永続 journal や replay と同義ではない。
- 共通外形は会話・現在の対象 send・押し出し可能な待機 message 等の最小の参照と可否／未判明を公開し、操作時点に対象会話・send と押し出し対象 message を固定する受付の置き場を持つ。表示の読取と操作受付の間の競合を隠さない。参照の寿命、snapshot や原子的 capture の具体方式は未決。
- 未終結 send に対する制御操作を扱える一方、同じ会話の send は重ねない。対象 send が自然終了したら未発行の interrupt を取り下げ、押し出し send の条件を再評価する。遅れた interrupt を別 send に適用しない。古い操作の返却を現行 send に誤適用せず、正しい過去の対象に記録することまで一律に禁止しない。

CPU のアウトオブオーダー実行から借りるのは、受付と発行の分離、対象束縛、依存、発行と結果観測、発行前取り下げに限る。全操作の受付順 commit、投機、rollback、自動 replay、特定の queue／scheduler 実装は採らない。

### 人の操作と失敗の境界

人の通常入力は interrupt なし・最優先化とする。Esc は新規送信を伴わない単純キャンセル、queue 待ち入力の押し出しは対象 send への interrupt と operation message send の組である。押し出しの send は interrupt の成功ではなく、対象 send の終結と他の必要条件を待つ。最優先化を次 batch の選択にだけ限定せず、進行中 batch の変更可否もここで決めない。

直前操作結果の3状態と send の未終結を区別する。send が結果 unknown として返却されたときは終結するが、3状態は failed となり、新規 send を止める。返却の有無自体が不明なら未終結を保持し、timeout・restart・reconnect 成功を終結の根拠としない。対象 send の返却または resume による対象ターンの終結と記録有無の判明を照合する。取消操作の返却は対象 send の返却ではない。次 send は終結に加えて3状態、属性・先行記録等の条件を満たす必要がある。引渡し・記録の報告は対応する対象の根拠に支えられる。

通常の再開では二つの元の会話を resume することを基本とする。resume に失敗した会話への新規ターンを止め、失敗した Agent に頼らず人へ知らせる経路を持つ。失敗を成功とせず、黙って新しい会話へ切り替えない。始め直しは人が選ぶ。通知不能やもう片方の会話の扱いは後続で具体化する。

外部 tool 送信試行の unknown は model send の結果や操作結果3状態とは別である。unknown を記録・異常結果として返し、当該試行を自動再送しない。新たな LLM の判断による別試行は一律に止めない。通常 message の受付と OQ 回答の成功条件は別である。

### 外部の仮定と未接続

| 相手 | 依存する考え方と限界 |
|---|---|
| 人・LLM の意思決定者 | 選択・応答の有無、時期、内容には仮定を置かない。手段の提供は選択や成功の保証ではない。 |
| Agent runtime | 既存 `External/Runtime.lean` は send の終了または失敗、成功ターンの記録、resume の復元または失敗を仮定の置き場としている。仮定は未形式化で実物適合は未検証。接続面で返却を観測できない場合を成功・終結と推測せず、cancel の実効性、返却期限、対象相関・終結判明の必ずの供給を追加で仮定しない。 |
| prompt 外形 | `External/Runtime/Prompt/Interface.lean` の `Agent.Prompt.Spec` は成功時の論理記録等の外形であり、runtime mock・#1210 の既存 Agent 契約・本骨組みとの接続、Pi 適合は未証明。 |
| 保存 | `External/Storage.lean` は保存済み記録の停止後の可読性と更新が前後いずれかであることを仮定の置き場とする。具体命題・実保存の適合は未検証。すべての操作履歴を永続化すると決めない。 |
| watch・Ensemble 等 | 外向き接続には接続失敗・応答なし・結果不明がありうる。観測・相関や失敗通知の供給、外部送信の必達・処理完了を仮定しない。必要な個別の外部 mock と仮定は未決。 |

既存 External は変更・緩和せず、import は参照を示すだけで実物適合や本体の詳細化を意味しない。

### ユースケースで照らす

以下は意思決定者が操作を選んだ場合に通りうる道であり、選択・達成の保証ではない。

1. 人が起動し、operator に入力する。operator が必要な応答や共有スレッドの手段を選ぶ。
2. watch で情報を観測できたとき、assistant が整理やスレッドへの記録を選ぶ。記録と ack は別の境界である。
3. operator が問いをスレッドに書き、assistant が内容を参照して conductor へ依頼・回答する手段を選ぶ。受付と後続処理完了は別である。
4. 人が Esc または待機入力の押し出しを選ぶ。対象会話・send と対象 message を固定し、対象の終結と他条件に照らして進む。
5. 結果不明や resume 失敗が起きたとき、観測できた範囲で止め、失敗した Agent に依存せず人へ知らせる。新しい会話で始め直すかは人が選ぶ。

## Consequences

[#1188](https://github.com/otolab/agents-ensemble/issues/1188) の独立会話・共有スレッド、[#1205](https://github.com/otolab/agents-ensemble/issues/1205) の保存、[#1220](https://github.com/otolab/agents-ensemble/issues/1220) の assistant 入出力・取込み、[#1207](https://github.com/otolab/agents-ensemble/issues/1207) の共通骨格、[#1210](https://github.com/otolab/agents-ensemble/issues/1210) の Agent 接続は材料だが、新外形への詳細化・置き換え・実物対応は未接続。#1207 の `AgentState.pending` と harness 側に pending を置く後の方針は資料間の差として再検討し、どちらかを合意違反と断定しない。

自動 interrupt の対象、batch の選択・確定、対象参照の実現方式と寿命、片会話の resume 失敗時の他方の継続、ターン外の未報告遅延結果、外部仮定と通知不能時の具体条件は未決である。詳細 Lean 契約と人の合意、既存資産の引継ぎ・廃棄・未決の最終対応、実 runtime の適合と対処、依存・前提を付けた実装子 Issue の範囲を、骨組み後に詰める。これらを無断で実装へ先送りしない。

この ADR・骨組みだけでは #1277 は完了しない。定理・全遷移・旧モデルの移動統合・TypeScript 実装・子 Issue 起票は今回の範囲外である。
