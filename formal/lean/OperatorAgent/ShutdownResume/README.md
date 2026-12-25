# OperatorAgent の正常停止と次回再開（#1368）

[OperatorAgent の入口](../README.md) · [元の根拠表](https://github.com/otolab/agents-ensemble/issues/1368#issuecomment-7939713767) · [作業計画](https://github.com/otolab/agents-ensemble/issues/1368#issuecomment-7939769068) · [未終結の切り分け](https://github.com/otolab/agents-ensemble/issues/1368#issuecomment-7940373333)

## 位置づけと対象

独立コマンドの人との対話・監督を、通常の EOF／SIGINT／SIGTERM で一旦停止し、実際に残った材料から元の会話を再開する関心事を扱う。新しい終了コマンドは設けず、Ensemble の `/close` の条件を転用しない。現行 runner は一会話、[ADR 0105](../../../../docs/adr/0105-operator-agent-uppermost-structure.md) の理想は二会話と共有 Thread である。以下の二会話は理想側であり、現行実装に二会話があるとの主張ではない。

| 部分 | ファイルと責務 |
|---|---|
| 親の独立した slice | [Interface.lean](Interface.lean)：子を参照せず、利用側の受付、停止、個別の材料・読取・復元、発行条件、失敗・通知作用、明示的な選択・切断・新規の外形を置く。`Top.Interface` の任意 `Prop` を完成契約と呼ばない。 |
| 本体の子と所有資源 | [Core/ShutdownResume.lean](../Core/ShutdownResume.lean)：会話ごとの既存 Harness、別々の保存対象、会話側と watch 側の資源停止の組。親を import しない。 |
| 親の下側の配線 | [Wiring.lean](Wiring.lean)：`view` が子を独立した親の観測へ写し、`initial`・`step`・`run` が開始・全対象一段・有限経路を対応づける。 |
| 外部の限定接点 | [External.lean](External.lean)：記録から作った理想 AgentSession の resume と、既存 Thread durable への理想 IO 読取を、それぞれ条件付きで子・親の一段へつなぐ。 |
| 正常・負例 | [Example.lean](Example.lean)、[Checks.lean](Checks.lean)：同じ子 relation による指定有限経路と失敗例。網羅探索や実装 trace ではない。 |

`Core/Wiring.lean` と `OperatorAgent/Wiring.lean` からこの slice を辿れるが、既存の `Top.Interface`・`Core.Interface`・`Entry.Human` の空の `Prop` を自動的に置き換えたわけではない。ここで示すのは**この停止・再開 slice の子から独立した親外形への詳細化**であり、骨組み全体の形式的な接続ではない。人の入口の操作は event として見せるが、TTY や通信入口の実装は扱わない。

## 外形と責務

- `stopAccepted` は要求受付、`activitiesStopped` は会話側と watch 側の所有資源を止めた後の観測。受付自体は停止完了ではない。個別の資源停止は `silent` に写るが、受付・入力受付・直接返却・記録／復元成功・失敗・選択・通知作用は可視 event として残す。
- 個々の会話 record、backend transcript、共有 Thread、watch 未 ack report は別の保存対象。`Durable` はそれらをまとめて観測する数学的な組であり、**一括保存・同時読取・原子性を要求しない**。成功した flush は当該 key の実際の記録を更新する。flush 失敗はその key に何が残るかを決めず、別 key の transcript を変更しない。以前の記録が残る例はあるが、全失敗で残る保証ではない。`Data.Aligned` は観測範囲の二会話の論理 ID が異なり、選択 record・assistantKey・読取結果・live が各 role に対応することを要求する。具体 provider ID の発番・大域一意性や、実際の対応供給は示さない。
- 再起動時は `Data.forget` で会話の live・読取等の process-local 状態を捨てる。record が選択された ID に存在する場合だけ `recordRead` がその backend 参照を得る。`conversationResumed` は、読み取った参照に対応する**実際に残った** transcript と同じ論理会話・branch・message／summary を使う。保存材料の有無、読取、会話復元、送信可否は別である。
- `selected` は起動側で選択された論理 ID。明示 `--resume` や選択 UI の結果を表せ、記録がない ID は `selectFailed` となる。`selectConversation` は既に選ばれた ID の確認であり、稼働途中に別 record へ切り替える全 UI をモデル化しない。暗黙選択の件数・config scope・ID の物理的相関は対象外。
- `/exit` は現在の選択 record だけを消し transcript を消さない。`--new` は旧 record と transcript を保持し、**別の論理会話**を作る。新規側の抽象 `id`・`key` が既存対象と違うことは成功した新規操作の意味であって、具体 ID の採番・一意性や backend の新規作成成功を環境へ仮定するものではない。
- 各会話の復元失敗・読取失敗は、当該会話を停止し、その Agent を呼ぶ操作と別に通知作用を提供する。他方の失敗を推論しない。通知の到達や、他方の全面的な継続・回復は示さない。既存の Thread 保存と既読の条件は [Thread](../Thread/README.md) の範囲に留まり、会話全体に流用しない。
- watch の一件は保存済み未 ack report の同一対象への再投入のみ。再投入自体は ack ではなく重複可能。全イベントの観測・exactly-once・登録や scheduler 全体の配線は示さない。Thread 側も保存済み状態の一観測を読み取るだけで、全内容の復元を件数から推論しない。

## 発行と論理過去

`TurnObservation.unsettled` は、親に安全性を記述するための**論理観測**であり、次回 process が読み取れる ledger や `Data.durable` の項目ではない。子の二つの `Queue.State` も既存 Harness の論理状態として保持している。`Data.forget` 後の動作がその値をファイルなどから読み出す実装を与えたものではない。過去・対象・結果を実際に相関して供給する接続は未証明である。

子の `send`／`sendFor` は、それぞれ実際に既存 `Queue.Step` の send 出力を持つ。この既存 Step の `send_guard` は発行前に**未終結ゼロ・previous 非 failed・停止不在**を要求し、`send_active` は同じ発行後に同じ send が未終結であることを示す。`Wiring.step` は両方を親 `Step.issue` に渡し、`issue_safety` が親外形で確認する。自由な Bool／Prop で発行条件をオンにする遷移はない。同じ会話で連続発行するには、その間に対象の終結等と既存条件が必要である。発行前の `Selection` 等も既存 `Queue.Step` に残し、Harness の必要条件がこれですべて完成したとは言わない。

直接返却は `return_facts` で同じ対象に対する未終結解消・他対象の保持・unknown の failed 反映を導く。通常成功の受理は、同じ Queue call・入力・発行時履歴を `Pending` と既存 `PromptSpec.successAdds` に結び、かつその send と現 process の live の対応と発行時履歴の一致を要する。親・子の `success_live_inversion` は、追加の `same_process` 経路仮定なしに、任意の通常成功から同じ入力・応答を含む履歴への live 更新を導く。子側の入力・応答は同定理が返す `PromptSpec` と `PromptSucceeded` から導かれる。論理結果の成長だけではなく、実際の保存対象である live の更新である。

`Local.activeSend` は同じ process の live に対する既存 send の局所観測であり、停止時に `Data.forget` で消える。`issued_live_marker` は実発行からの対応を、`stop_clears_marker`・`marker_absent_run` は停止後に新規発行なしで対応が復活しないことを示す。閉鎖フラグと資源停止は別である。値が同じだけでは停止越しの相関を作らず、対応または live が不足する場合、この正常 slice は通常成功の受理を成立させない。これは backend の成功否定、結果破棄、一律 unknown 化、即時永続化ではない。停止越しの結果供給・反映経路は未接続である。

`Pending` と論理成功は保存材料でも次 process の入力でもない。将来観測を ghost に記述することは発行時の結果既知や返却必達を意味せず、観測開始前の過去の実供給も示さない。

再起動・会話復元・資源停止は、論理的な未終結や previous を自動的に変えない。`serialAfterRestore` は整合する過去を条件とした**高々一つ**の定理であり、未終結ゼロや過去の供給を保証しない。新しい承認操作や返却必達を追加していない。

## 詳細化と例の範囲

`Wiring.initial` は子の観測開始を親の開始へ写す。`Wiring.step` は `Core.ShutdownResume.Step` の**全 constructor・全対象一段**について、同じ可視 event の親一段を示す。内部資源停止のみが同じ親状態の `silent` 一段になる。`Wiring.run` は同じ event 列を保つ有限経路へ拡張する。入力受付は親状態が同じでも `.inputAccepted` event のままであり、stutter に隠さない。これらの定理は子 relation の範囲に限る。旧 Harness 外形全体、通知配送、実装との一致を意味しない。

親の `success_flush_resume` は、任意の受理成功の直後に停止受付・成功 flush が続き、その記録を保持した同一対象の復元が成立するとき、同じ成功履歴が live・実記録・復元に現れることを導く。`Wiring.path_success_flush_resume` は成功と flush の間に対象 live を変更しない任意有限経路を許す。いずれも成功履歴の live 反映を前提にせず、成功の反転から導く。途中に別の成功や会話切替など live を変える出来事がある場合、また記録が変更された場合の一般的な履歴連続性は示さない。保存成功・記録保持・復元成功は条件であり、必達でも一括原子性でもない。

`Example.normal_run` は実際の send 0 → 同じ prompt の成功と live の成長 → 成功 flush → 資源停止 → 実際に残った transcript の復元 → 新入力の受付 → send 1 → 二回目の成功・保存・停止・再復元という二巡の有限経路である。`two_success_flush_resume` は一般定理をこの実経路の両成功に適用し、`success_save_resume` は同じ履歴を live・保存・再復元に結ぶ。`normal_parent` は同じ子経路を親へ写す。実 provider の履歴鮮度や任意過去の供給は示さない。

`External.ideal_resume_from_record`／`ideal_resume_step` は、保存した論理 message・summary から作る既存 `AgentSession.resume` と対象一段の限定関係。`thread_read_step` は既存 `ThreadDialogue.Durable` 型に対する `External.Storage.Laws.read` と同じ状態の射影一致を条件とする。`thread_storage_example` は既存の非空 Thread 値と `exampleIO` の Laws を同時に満たす。射影は entry **件数だけ**で、全内容、Thread 全体の詳細化や実媒体適合ではない。

`Checks` は、受付済み未停止、保存失敗時に古い記録が残る例、材料不足・読取失敗、片会話の復元失敗、未終結／unknown のまま停止・再開しても新規発行できない例、`/exit` の停止後再選択失敗、`--new` の旧 record／transcript 保持を置く。`offline_success_not_accepted` と `marker_without_live_not_accepted`・`marker_with_different_live_not_accepted` は live 不在／不一致の非更新分岐を受理しない。`closed_does_not_erase_live` は会話側の閉鎖だけで live を消さず、成立した返却を取り込める例。`equal_history_restart` と `equal_history_not_correlation` は実発行後に同値の履歴を保存・停止・復元しても、旧 send の通常成功を受理できず、未終結の新規発行もできないことを示す。`equal_history_parent_no_success` は独立親でも受理できないことを示す。`aligned_excludes_alias`・`reachable_distinct` と role 別の他方不変定理は二会話の別性を検査し、成功・失敗 flush の両方で他方 transcript を守る。`actual_unknown_stop` は実発行から unknown 返却と資源停止までをつなぐ。watch 未 ack の再投入は `Example.watch_replay`。`PriorEvidence.idle_is_not_settlement` は以前の二状態の負例を保存し、会話履歴と AgentSession の idle だけでは旧 send の終結を導けないことを示す。正常停止の選択済み子・配線を通った二経路が同条件で発行できるという主張ではなく、全方式の E や正常例の不存在でもない。

## 根拠と未接続

理想保存 IO の従来の要求の採否は [#1314 の最終記録](https://github.com/otolab/agents-ensemble/issues/1314#issuecomment-7878595251)を参照。ここではその `Laws` を明示して条件付きで使用し、**新しい外部条件の採用、別の保存対象への自動拡張、実媒体適合を主張しない**。runtime の成功・復元の方向は ADR 0031／0105 と `External.Runtime.AgentSession` を参照し、理想 model の条件付き関係である。人・LLM の応答、操作成功、通知配送、実相関の必達は仮定しない。

既存 `OperatorAgent/Harness` 全体、未終結 call の過去／対象の実供給、tool 副作用やその結果の復旧、watch 全 scheduler／ack、時刻付き Thread 全体、現行一会話 runner・Pi・保存媒体の適合、上部の親全体との統合は未接続。対象 send の `.resumed` による判明も今回の子 relation には入れていない。未接続をそれだけで E とせず、#1330 の完了も主張しない。
