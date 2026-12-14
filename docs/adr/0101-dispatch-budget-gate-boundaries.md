# ADR 0101: dispatch budget 訂正と gate の終了境界

- Status: proposed
- Date: 2026-12-11
- Related: [Issue #1172](https://github.com/otolab/agents-ensemble/issues/1172), [ADR 0098](0098-reconnect-batch-recovery.md), [ADR 0099](0099-interrupt-dispatch-reordering.md)

## Context

中断による順番入替は retry budget を消費しない一方、既に計上した対象 attempt の訂正と gate の寿命が上部契約で区別できなかった。通常 batch の完了による gate 除去も、中断の計上除外や明示 reconnect の reset とは異なる。これは将来契約の判断であり、現行 runtime の実装を意味しない。

## Decision

- [inq-1](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7609895438): budget は訂正後の有効消費。因果確認済みの対象 attempt に同一世代の未訂正計上があれば１単位だけ除外し、未計上・訂正済みは減らさず、先行消費や他 batch を保持する。
- [inq-2](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7609937314): 対象１単位の訂正によって閾値条件が成立しなくなった対象 budget gate を解除し、必要な通知訂正を要求する。確認だけでは解除しない。他の停止・hold・順序を保つ。通知要求は訂正完了ではない。訂正前から閾値未満で残る別の復旧停止はこの解除根拠と同一視しない。
- [inq-3: finish_release](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7610121851): 相関済み正常完了で normal batch が終了するとき、対象の budget gate だけを除去する。計上・世代・charge・結果履歴は減らさず、他 batch と他の停止を保持する。durable の ack 待ち、failed / unknown には適用しない。これは reset や計上除外ではない。
- [#1180 セッション inq-2](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7684442582): 照合済み `cancelled` により normal batch が終了するときも、その寿命終了を別の根拠として対象 budget gate のみを除去する。未計上や訂正が閾値を跨がない場合も同じ。計上訂正は上記 inq-1 / inq-2 の条件のままで、未計上を減らさず、明示 resend の補充や通知訂正を新たに行わない。他 batch の budget gate と size・ack・recovery 等の独立した停止を保持する。durable はこの寿命終了の対象でなく、適用される復旧停止と ack 待ちは ack 保存確定まで保つ。不一致や stale は照合済み終了ではない。
- [inq-4 `active_operation`](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7610380312): 現行の send lease 中に始まる automatic reconnect を対象・attempt・generation・operation に相関し、send と reconnect の結果を別々に受理する。未完了なら send 決着時に lease を引き継ぐ。自動成功で budget を明示 reset せず、開始登録を新たな開始 action として二重実行しない。独立・明示 reconnect は維持する。
- [inq-5 `typed_restore`](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7610615572): 保存 I/O・確認・検証・各 owner への組立と完了までの dispatch 抑止は実行層の調整役が担う。各 owner に必要な確認済み型付き情報を渡し、未知と空を区別する。不足時は再開せず、snapshot の再適用と stale 世代を拒否する。正本を重複させず、保存成功を仮定しない。
- [inq-6 `conservative`](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7610721918): cancel 成功 return だけでは因果を確認しない。因果の根拠は、cancel を呼んだ時点で記録した対象 attempt と、その send の terminal 結果 `cancelled` の照合とする（2026-12-11 の ADR 0099 書き直しに合わせて根拠を明記）。照合できるまで charge・lease を保持して terminal 結果を待つ。API 不在 / rejection と照合不能は区別し、照合できない cancelled は unknown として recovery / 停止を保つ。正常完了は受理し、遅い fallback で既受理結果を上書きしない。新 timeout を設けない。この照合は対象の特定と計上の除外のためであり、provider 内の副作用の有無は確かめない（ADR 0099 のとおり許容する）。
- [inq-7 `separate_recovery`](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7611235537): 有効消費の budget 停止と、durable の対象限定復旧を ack / discard 確定まで保つ停止を、既存 inbox owner の理由として区別する。明示 reconnect 成功の reset は対象 budget を除き、durable で budget 停止があれば復旧停止を保持する。対象１単位訂正による budget 解除・通知訂正要求は inq-2 の閾値跨ぎのみ。reset 後の 1→0 は復旧停止を除かない。他停止・hold・順序は維持する。新 owner / 保存基盤は設けない。
- [interrupt 先行の意図と因果範囲](https://github.com/otolab/agents-ensemble/issues/1172#issuecomment-7611945925)（**2026-12-11 取り下げ**）：ADR 0099 の書き直しで中断 batch を保留しなくなったため、保留 batch より trigger を先に開始する台帳と確認済みの因果鎖は不要になった。また「復旧中」は reconnect の操作と、その後の送信を区別せずに捉えていた。復旧は reconnect の操作そのものであり、その後の送信（復旧送信を含む）は通常の send として interrupt で取り消せる。backend agent の状態は直前の操作の結果の記録（`succeeded` / `failed` / `unknown`）であり、「正常に戻るまで」を復旧の期間とはしない。reconnect の操作中は LLM 処理がなく、interrupt 入力は通常の入力として reconnect 終了後に各 gate・hold に従う。復旧のための interrupt の例外は設けない。以下は取り下げ前の判断の記録である。復旧中も、既存台帳で直接または確認済み中間 trigger の実開始・再中断を介して対象に対応する未開始 trigger を対象 batch より先に開始できる。例外は recovery の開始対象制約のみ、各 gate を独立照合し、budget / size / ack / unknown・hold・lease・他対象 / 世代 / operation は越えない。停止自体は保持し、選択・要求・hold 解除で順序を消さない。実行済み trigger の履歴参照は再開始権限でなく、trigger 開始は ack / discard / reset / 計上除外ではない。

## Consequences

上部は normal / durable の寿命を区別し、相関済み完了の履歴を保持する。ADR 0098 の Issue workflow 全般に関する ack 記述と、ここでの scope / workflow の具体的対応は未接続であり、durable ack の省略は認めない。計上 owner からの根拠と中断の因果確認は別であり、正しい根拠の供給・一回性と実行層への接続が必要。保存・通知受領・外部副作用や最終配信は保証しない。inq-4 の実行時 ID 供給・実開始との整合・両結果の配送と観測は未接続。inq-5 の部分的な Lean 組立候補は owner への実 commit・保存確認・通常再開を実装しない。ADR 0099 書き直しにより interrupt 由来の保留・barrier 復元は廃止した。freshness の保存と部分失敗後の回復も未接続。process 内 Map / TTL を永続 snapshot と見なさない。inq-6 の照合（cancel を呼んだ対象 attempt と terminal 結果 `cancelled`）は、現行の backend adapter が返す send の終わり方で足り、adapter の変更は要らない。照合と warning の実受領は実行層へ未接続で、照合不能や結果未着では停止し得る。

以下の trigger 先行に関する記述は、取り下げ前の判断に対する当時の評価として残す。inq-7 の理由分離と trigger 先行は Lean 内の変更であり runtime の停止・保存へは未接続。既存 restore はこの理由を復元できず、確認済み復元と dispatch 抑止を整合させる必要がある。対応 trigger が実開始・正常完了し他の条件も満たす場合、元 batch を replay できる有限例がある。直接１段限定の旧案では再中断時に新 trigger が拒否されたが、当時の Lean は確認済みの中間実開始・再中断を辿る有限例を追加していた。欠落・stale・循環・無関係 gate は拒否し、履歴の真正性や実供給を仮定しない。有限例は任意長の証明、runtime 到達性や進行保証を示さない。
