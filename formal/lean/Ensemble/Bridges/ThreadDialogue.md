# スレッドを介した対話と既存機能の接点（#1188 草案）

上部 [`ThreadDialogue.lean`](../Flow/ThreadDialogue.lean) は新しい operator-agent の構造の意味上の view。ユーザーと対話・判断する operator と、外部イベント源から届く情報を受動的に整理する assistant が共有スレッドを介して対話し、operator の書き込みから assistant 宛ての内部通知が生成される。conductor は外部送信先であり、その内部状態や dispatch は上部の対象ではない。

受信イベントと送信先は抽象値で、受信元を識別せず、型で外部性を保証しない。二者を独立したプロセスやセッションとしては表さない。下部は現行 operator-agent の局所同期判断であり、そのまま新構成の担い手に割り当てたものではない。ここでの対応は静的な照合候補で、実装の構成・接続、上部への refinement や runtime の配送・保存の証明ではない。

| 上部の関心 | 既存の下部・実装との接点 | 未接続と区別 |
|---|---|---|
| 受信・内容整理・記録 | 現行 watch は snapshot 等を受けて report を作り、queue を通して一つの operator-agent の model に送る。`OperatorSelectionContract.selectPriority` は外部が準備した候補位置を選ぶ | **unmapped**: 二者への分離、スレッドの意味の判断、分割・統合、記録先、履歴の追記・保存。selection の局所優先順位はスレッドへの分類や書込成功ではない。候補の生成、非同期の受信・順序・欠落は下部の外。 |
| 未分類と general | 上部 `GeneralDecisionTargetsGeneral` は、assistant が一般話・未分類と判断した一回の選択とその追記試行を general 宛てに限定する。例は一件の記録と複数イベントの統合を示す | **unmapped**: 上部の判断入力と実際の意味判断・実行層の接続。Lean は判断の正確さ、選択後に試行まで進むこと、追記成功や一般的な最終配送を証明しない。general の常設とアーカイブ禁止を支える実装・保存も **unmapped**。 |
| 保留と通知 | `OperatorHoldContract.step` は会話と手動 report の二つの process-local gate および OR edge を返す。現行 queue が report の移動・通知を担う | **unmapped**: 新しい assistant / operator のどちらが hold を持つか、operator の書き込みから assistant への通知・回復。下部は履歴や通知の配送を保証しない。 |
| watch report の ack | `OperatorAckContract.step` は一回の ack の段階・retry と実行層への effect を返す。現行 runner / watch pool が effect と保存を扱う | **unmapped**: 新しいスレッドへの記録と ack の順序・同一性、失敗・再開時の責務。ack はスレッド記録の証拠でも、conductor への依頼の receipt でもない。 |
| 依頼と conductor 送信 | 既存 `send_operator_message` → UDS `operator.message.send` は相手 queue への受理を返す。`answer_live_open_question` は回答 API を使い、回答保存と dispatch receipt の条件は ADR 0036 にある | **下部契約なし**: これらの UDS 経路を記述する今回対象の局所 Lean 契約はない。現行の実装の担い手がないという意味ではない。依頼との相関、新しい assistant による実行、成功観測の意味と結果不明の記録・再送停止の引継ぎは **unmapped**。一般 message の queue 受理と回答 API の success は同じではない。 |
| スレッド・既読の保存と停止 | 既存 watch state の保存は、別の現行機能に対する実装 | **下部契約なし / unmapped**: 新スレッド本体・定義・アーカイブ・履歴・既読位置の保存と復元。既読の更新は best effort。既存 watch cursor をそのままスレッド既読と同一視しない。新設計の実装の担い手は未確認であり、不在と断定しない。 |
| アーカイブと追記拒否 | 上部は自動記録先を選択するときの除外と、選択後にアーカイブされた場合も含む追記入口の拒否を区別する。現行の三つの局所契約にはスレッドやアーカイブがない | **下部契約なし / unmapped**: general の常設・アーカイブ禁止、選択時のアーカイブ除外、一覧からの除外、手動・自動の追記拒否と理由の返却。選択・追記間の競合を扱う実行層への接続は未検証で、拒否後の再処理は未決。 |

上部 view の `Nat` は抽象名であり、watch report ID、UDS request ID、conductor session ID 等との同一性や重複排除を仮定しない。送信試行・結果不明・成功観測は別の事象で、成功・失敗観測の外部根拠を正しいものとして受ける。結果不明は operator の明示許可まで再送しない論理的責務として残るが、その保存・復元や実行層による遵守は未接続。例の明示許可は唯一の処理方針ではなく、attempt 単位の相関や、別の根拠による結果確定は未モデル化。現行の at-least-once と ack retry は exactly-once を意味しない。既存実行モデルについては [OperatorDispatch.md](OperatorDispatch.md)、局所対応の根拠と境界は [BRIDGE.md](../../BRIDGE.md#operator-の局所コア実行層主体間の対応) を参照。
