# スレッドを介した対話と既存機能の接点（#1188 草案）

上部 [`ThreadDialogue.lean`](../Flow/ThreadDialogue.lean) は共有スレッドの意味上の view、[`ThreadDialogueAgents.lean`](../Flow/ThreadDialogueAgents.lean) はその上に二つの Agent の観測文脈を重ねる slice である。operator と assistant は独立した会話履歴を持つ LLM Agent(+harness) で、共有スレッドは各 Agent の外部媒体であり、共通 LLM 履歴ではない。

```text
user ⇄ [operator: LLM + harness] ⇄ 共有スレッド ⇄ [assistant: LLM + harness]
                                                        ↑ 外部イベント
                                                        ↓ 外部 conductor
```

operator は user 対話とスレッド操作、assistant は外部イベントとスレッド内容の入力・整理・記録、および conductor への送信を担う。判断と harness の受理・実行、通知と内容観測、UDS 受付と処理完了を区別する。共通骨格を比較するが、別 OS process、具体的な session 復元方式や統一 harness の実装を決めない。

受信イベントと送信先は抽象値で、受信元を識別せず、型で外部性を保証しない。既存下部は現行 operator-agent の局所同期判断であり、そのまま新構成の担い手に割り当てたものではない。#1207 の新しい下部は対応 TS export がない暫定設計で、実装一致は未検証。ここでの対応は静的な照合候補で、実装の構成・接続、上部への refinement や runtime の配送・保存の証明ではない。

| 区分 | 現行の材料と限界 |
|---|---|
| **現行で再利用済み** | operator-agent と Issue conductor は `ConductorAgent` factory の create / resume / send と `ConductorDispatchLifecycle` を使う（`packages/operator-agent/src/run-operator-agent.ts`、`packages/core/src/conductor/conductor-agent.ts`）。lifecycle はそれぞれ別 instance。factory 共有は同一履歴や同一 dispatch policy の根拠ではない。 |
| **新規の共通骨格** | `AgentHarnessContract` は受理・選択・提示・model send と、別寿命の外部試行を `stepHarness` でつなぐ。対応 TS export はなく実装一致は未検証。共通 API や統一 harness が完成したという意味ではない。hold / selection / ack は政策側の材料である。 |
| **政策差分** | Issue conductor は worker / permission / GitHub 等を扱い、operator-agent は user と複数 session の watch report を扱う。queue、hold、batch と優先順位は別。watch report の model send retry と外部依頼の結果不明後の再送禁止を混同しない。 |
| **unmapped** | 新二者の独立履歴・入力提示・判断と実行、共有スレッド・通知・保存回復、通常文と送信内容の対応、実装と上部の接続。現行 `send_operator_message` → live UDS の成功は相手 queue への受付であり処理・回答の完了ではない。 |

inq-11/12 を踏まえ、元書き込み単位を含む同一依頼の規則は確定せず、各境界の from / to / 内容の識別・重複・attempt / retry / 結果相関は [#1193](https://github.com/otolab/agents-ensemble/issues/1193) に分離する。上部は元スレッドとその書き込み、書き込みの author、送信する Agent、送信先 conductor と構成された内容を区別する。スレッド、Agent と conductor 宛先を同一視せず、出所と構成内容の対応を記すことと、意味理解の正しさ・同一依頼の判定を保証することを分ける。

`Agents.ContextIsolation` は観測層の各段で他 role の文脈を暗黙に変えない性質。この slice は operator 追記と assistant の LLM 呼び出しに基づく送信を判断と照合し、送信判断は一回消費する。出所・判断の照合を harness 全送信の gate にする意味ではなく、元書き込み ID は任意の追跡・表示用である。例は通常文から送信内容を構成する判断と送信試行、および不明後の新たな LLM 呼び出しをモデル内で示す。実行層との接続、意味の正確さや配送方式は保証しない。

| 上部の関心 | 既存の下部・実装との接点 | 未接続と区別 |
|---|---|---|
| 受信・内容整理・記録 | 現行 watch は snapshot 等を受けて report を作り、queue を通して一つの operator-agent の model に送る。`OperatorSelectionContract.selectPriority` は外部が準備した候補位置を選ぶ | **unmapped**: 二者への分離、スレッドの意味の判断、分割・統合、記録先、履歴の追記・保存。selection の局所優先順位はスレッドへの分類や書込成功ではない。候補の生成、非同期の受信・順序・欠落は下部の外。 |
| 未分類と general | 上部 `GeneralDecisionTargetsGeneral` は、assistant が一般話・未分類と判断した一回の選択とその追記試行を general 宛てに限定する。例は一件の記録と複数イベントの統合を示す | **unmapped**: 上部の判断入力と実際の意味判断・実行層の接続。Lean は判断の正確さ、選択後に試行まで進むこと、追記成功や一般的な最終配送を証明しない。general の常設とアーカイブ禁止を支える実装・保存も **unmapped**。 |
| 保留と通知 | `OperatorHoldContract.step` は会話と手動 report の二つの process-local gate および OR edge を返す。現行 queue が report の移動・通知を担う | **unmapped**: 新しい assistant / operator のどちらが hold を持つか、operator の書き込みから assistant への通知・回復。下部は履歴や通知の配送を保証しない。 |
| watch report の ack | `OperatorAckContract.step` は一回の ack の段階・retry と実行層への effect を返す。現行 runner / watch pool が effect と保存を扱う | **unmapped**: 新しいスレッドへの記録と ack の順序・同一性、失敗・再開時の責務。ack はスレッド記録の証拠でも、conductor への依頼の receipt でもない。 |
| 依頼と conductor 送信 | 既存 `send_operator_message` → UDS `operator.message.send` は相手 queue への受理を返す。`answer_live_open_question` は回答 API を使い、回答保存と dispatch receipt の条件は ADR 0036 にある | 新規下部の `stepHarness` は抽象的な試行と初回結果の取込みをつなぐが、UDS 実行を記述しない。実 ID・結果・自動操作の対応、新しい assistant による実行、不明の記録・異常結果返却と再送禁止の実行層接続は **unmapped**。一般 message の queue 受理と回答 API の success は同じではない。 |
| スレッド・既読の保存と停止 | 既存 watch state の保存は、別の現行機能に対する実装 | この tree では **下部契約なし / unmapped**。#1205 / PR #1206 で新スレッドの保存と既読を別途設計中。稼働中の pull による既読化と既読保存の best effort は別である。既存 watch cursor をスレッド既読と同一視せず、実装の担い手が不在とも断定しない。 |
| アーカイブと追記拒否 | 上部は自動記録先を選択するときの除外と、選択後にアーカイブされた場合も含む追記入口の拒否を区別する。現行の三つの局所契約にはスレッドやアーカイブがない | この tree では **下部契約なし / unmapped**。#1205 / PR #1206 の別途設計と実行層との接続、選択時のアーカイブ除外は未接続。選択・追記間の競合を扱う実行層への接続は未検証で、拒否後の再処理は未決。 |

## 共通骨格と各 Agent の政策（#1207）

[`AgentHarnessContract`](../../Packages/core/src/agent-harness/Contract.lean) は #1207 限定で了承された仮の責務 path にある新規設計。対応する TS export はなく、将来の TS 配置・public API は決めない。`stepHarness` は Agent の受理 → 政策が指定する候補の選択 → 提示 → model send 要求 → 受付 → 結果を別段にし、外部 tool 試行の登録・相関・初回結果取込みをつなぐ。policy の候補生成・順序・batch・hold・ack は内蔵しない。context は provider 全履歴ではない。

| 主体 | 骨格で表す接点 | 政策・未接続 |
|---|---|---|
| operator | user と明示的なスレッド入力、model と tool の進行 | ユーザー対話、pull、スレッド操作。既読・保存・通知、実履歴への接続は未接続。 |
| assistant | 外部イベントと明示的なスレッド入力、model の tool 要求 | 意味判断・整理・宛先と内容。watch の取込み、記録・ack の順序、通知経路、実 tool 呼出と相関は未接続。 |
| Issue conductor | 外部入力の選択・提示、model と tool の進行 | worker・permission・GitHub 等、優先順位・batch・hold。現行 lifecycle / 実行層への接続は未接続。 |

各 Agent の文脈を独立に保持するのは外側の責務である。`AgentState` は一つの model 呼出を観測する slice であり、Agent 全体の同時呼出数を定めない。複数の進行と文脈を実際に管理する接続は未モデル化。上部 `ContextIsolation` と似た意図だが全履歴や接続の証明ではない。`OperatorHoldContract` / `OperatorSelectionContract` / `OperatorAckContract` は局所政策の材料であり、スレッド・新骨格へ接続済みではない。#1205 / PR #1206 は保存と既読の別の作業で、pull で稼働中に既読化する変更が進んでいる。ここはその実装や保証を先取りしない。

### model send と外部試行

`requestModel` の effect と `modelAccepted` / `modelRejected`、`modelFinished` は model 側の段階。`CallId` は一 model 内の tool 呼出識別子である。`stepHarness` の新規要求は phase と現 model の使用済み call を検査し、抽象 ID 割当、waiting 記録、`(call, attempt)` 対応、使用済み call の登録、ID 付き送信要求を一同期遷移で返す。拒否は新状態も送信 effect も返さない。実 I/O と保存の atomicity は含まない。`stepAgent` / `beginAttempt` は補助であり、通常入口を外側で連結する前提ではない。model send lease と外部試行 ID は別である。

初回結果は ID と観測だけを受け、記録から owner・call を取り出す。元の未返却 `(call, attempt)` が現 model にあれば実行中 context に、model 終了後なら同 Agent の後続入力に取り込む。結果返却は未返却対応だけを消し、使用済み call は model 終了まで残す。同 model で同じ call の再要求は返却後も拒否する。model 終了は両者を消すが試行記録・allocator は保持し、次の model では同番号を fresh attempt で使える。新 model の同じ call 番号へ古い attempt の結果は混ぜない。実 ID・結果の対応と根拠の真正性、実送信や結果の到着・処理完了は外側に残る。

再送判定は waiting（結果待ち）・unknown（自動再送禁止）・failed（retry の政策判断）・accepted（受付済み）・missing（未知 ID）を区別し、送信 effect は出さない。missing を未送信の証拠にしない。外側が実操作を新規要求か既存試行の再送か正しく分類する必要があり、内容一致で新判断の別試行を拒否しない。確実な送信前失敗の retry 実行は未モデル化であり、禁止や全 tool API の完成を意味しない。

不明を既に返した後の遅延確定は元記録だけを更新し、Agent へ再提示しない意識的な判断で、model 終了後の初回結果とは別。未知 ID の結果、既知結果への重複・矛盾は拒否する（診断・保管は未決）。抽象 ID は owner と単調連番の組で、一 owner あたり一つの初期 harness と allocator を使う範囲を表す。複数 harness の所有・名前空間の実管理、実 ID への対応、再起動後の衝突回避、記録上限・失敗・欠落、結果の到着・回収は未接続。#1193 の旧 client、非同期取消し、記録の詳細、実装着手範囲はここで決定しない。

上部 view の `Nat` は抽象名であり、watch report ID、UDS request ID、試行 ID 等との同一性や重複排除を仮定しない。[inq-13](https://github.com/otolab/agents-ensemble/issues/1188#issuecomment-7690860435) は inq-5 を変更し、harness は結果不明を記録して異常結果として assistant に返し、当該試行を自動再送しない。operator への相談は LLM の方針であり強制しない。新しい LLM 呼び出しを不明・内容一致・元書き込み ID のために一律拒否しない。`autoReplayUnknown` と実試行・自動操作の対応、試行 ID 発行・ack / 不明 / 遅延結果の相関、実際の記録・返却・復元は #1193 に未接続。受付成功は UDS queue への受付までで処理完了ではない。watch report の at-least-once と ack retry は別境界であり exactly-once を意味しない。既存実行モデルについては [OperatorDispatch.md](OperatorDispatch.md)、局所対応の根拠と境界は [BRIDGE.md](../../BRIDGE.md#operator-の局所コア実行層主体間の対応) を参照。
