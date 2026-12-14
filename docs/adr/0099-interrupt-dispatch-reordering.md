# ADR 0099: interrupt は送信中 batch の LLM 処理を取り消し、interrupt 入力を先に送る

- Status: proposed
- Date: 2026-12-08（2026-12-11 書き直し）
- Related: [Issue #1066](https://github.com/otolab/agents-ensemble/issues/1066), [Issue #1030](https://github.com/otolab/agents-ensemble/issues/1030), [Issue #1172](https://github.com/otolab/agents-ensemble/issues/1172), [ADR 0056](0056-permission-stall-dispatch-hold.md), [ADR 0072](0072-conductor-dispatch-lifecycle-and-recovery-boundary.md), [ADR 0088](0088-conductor-durable-inbox-recovery-contract.md), [ADR 0091](0091-conductor-uncertain-send-retry-budget.md), [ADR 0098](0098-reconnect-batch-recovery.md), [ADR 0101](0101-dispatch-budget-gate-boundaries.md)

## Context

現行の Issue workflow では、operator の `interrupt` は進行中の conductor run の cancel を試す。`cancelled` と queue 上の明示 interrupt が揃うと確認待ちを立てず interrupt 入力を次に処理するが、中断した batch は通常 queue に戻らない。worker failure 通知が含まれる場合は、interrupt の処理後に `/recovery continue` で未確認の attempt を確認する。

本 ADR の初版（2026-12-08）は、interrupt を「順番入替」とし、中断した batch を dispatch hold で保留して、明示解除後に元の順序で再 dispatch するとしていた。#1172 の照合で、この案は保留 batch の順序台帳、中断の因果鎖、restart 時の保留の復元を必要とし、harness の負担の大半を占めることが分かった。

一方で、中断した batch の入力は conductor の session log にすでに入っている。送り直すと同じ入力が二度並ぶ。operator が割り込む意図は「いまの処理をやめて、こちらを先に」であり、中断した処理を続けたい場合は interrupt 入力にそう書けば、conductor が session log を見て判断できる。harness が中断 batch を送り直すより、取り消しとして扱うほうが操作の意図に合う。このため 2026-12-11 に、Status が proposed のまま本文を書き直した。ファイル名は参照を保つため初版のままとする。

本 ADR は Issue workflow の判断を記し、現行 runtime の変更を意味しない。形式的な採択は別途扱う。

## Decision

### interrupt は LLM 処理の取り消し

- `interrupt` は、送信中の batch に対する conductor の LLM 処理を cancel し、interrupt 入力を次に送る操作である。中断した batch は保留せず、送り直さない。
- 取り消すのは LLM 処理だけである。batch の入力は、次項の契約により conductor の session log に残る。
- cancel が使えない、または失敗した場合は、現行の警告付き `next` fallback を維持する。進行中 batch は継続し、中断扱いにしない。interrupt 入力はその終了後に処理する。
- 処理中の interrupt 入力も、後続の interrupt で同じく取り消しの対象になる。順序の台帳は持たない。

### interrupt の対象は LLM 処理中の send だけ

- interrupt が取り消せるのは、backend agent が LLM 処理をしている send だけである。reconnect（close → resume）の操作中は LLM 処理がないため、取り消す対象がない。このとき interrupt 入力は通常の入力として、reconnect の終了後に各 gate・hold に従って扱う。reconnect の操作は取り消さない。
- 「復旧」は reconnect の操作そのものを指し、その後の送信を含まない。
- backend agent の状態は「正常かどうか」ではなく、直前に受理した操作結果や後述の相関済み報告の記録である。`succeeded` / `failed` / `unknown` の 3 状態で表す。agent が動けるかは本来、操作の結果でしか分からない。`succeeded` は「直前は動いていた」ことを示すだけで、次の send が成功することを意味しない。この記録を「正常」に戻すことを、復旧の完了とみなさない。遷移は次のとおりとする（[ADR 0098](0098-reconnect-batch-recovery.md) の reconnect にも共通する）。

| 現在 | 操作と結果 | 次 |
|---|---|---|
| `succeeded` / `unknown` | send が正常に完了 | `succeeded` |
| `succeeded` / `unknown` | send が失敗・結果不明 | `failed` |
| 任意 | send が interrupt で取り消された（対象 attempt と照合済み） | 変えない |
| 任意 | reconnect が成功 | `unknown`（`succeeded` にはしない。動くかは次の send で分かる） |
| 任意 | reconnect が失敗 | `failed` |
| 任意 | 受理された相関済み availability 報告 `true` / `false` | それぞれ `unknown` / `failed` |
| （起動・restart 直後） | — | `unknown` |

送信してよいのは `succeeded` か `unknown` のときである。`failed` のときは送れず、後続の受理入力で状態が変わり得る。[#1180 セッション inq-3](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7684512612) により、自動 reconnect 結果は全起点で表のとおり記録し、send / reconnect の結果を両順で受理し、後着を反映する。[同 inq-4](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7684927891) により、相関済み availability 報告は既存 batch / attempt / generation / lease の guard と受理ごとの履歴追加を維持して表のとおり記録する。正規結果と同一の通知かの判定や新しい重複排除は行わず、後から受理した更新入力を反映する。重複の無害性は保証しない。send result の `available` は独立の上書き根拠に使わず、send の結果を記録する。照合済み取消自体は状態を変えない。相関供給・通知同一性・実行経路への接続は未検証。
- reconnect 後の送信（[ADR 0098](0098-reconnect-batch-recovery.md) の復旧送信を含む）は通常の send であり、ほかの send と同じく interrupt で取り消せる。取り消した場合は送り直さない。復旧のための interrupt の例外は設けない。

### ensemble が依存する backend の契約

conductor backend について、ensemble は次の規則を前提とする。backend のセッションは ensemble の conductor の session log である（worker にも各自の session log があるが、ここでは扱わない）。ensemble はこれを send ごとに検証しない。

- send した入力は、LLM 処理の前に conductor の session log に記録される。
- cancel は LLM 処理だけを止め、記録済みの入力を取り除かない。

この契約により、中断した batch に含まれる worker の通知も conductor の session log に残る。interrupt を理由とする通知の後日確認（`/recovery continue`）は不要にする。backend がこの契約を満たさない場合、中断した batch の通知は conductor に届かないことがある。新しい backend を加えるときは、この契約を満たすかを確かめる。

### harness が確かめること

- harness は、cancel を呼んだ時点の対象 attempt を記録し、その send の終わりと照合する。
  - send が `cancelled` で終わり、記録した対象 attempt と一致した場合：interrupt による取り消しとして batch を終える。retry budget を消費しない（計上の訂正は [ADR 0101](0101-dispatch-budget-gate-boundaries.md) に従う）。
  - send が正常に完了していた場合：通常の完了として受理する。cancel は何もしなかったことになる。
  - send が failed / unknown で終わった場合、または照合できない場合：interrupt による取り消しと推定せず、通常の send 失敗・結果不明の復旧に従う。
- cancel が成功して返ったことだけを、取り消しの根拠にしない。根拠は send の終わり方と対象 attempt の照合である。
- この照合は、どの batch を終えるかと、budget に数えるかを決めるためのものである。provider 内の処理や tool の副作用がなかったことは確かめない。

照合済みの durable batch の取消は、LLM の正常完了ではない独立した終結として、既存の delivery ack の保存へ進む。入力の session log 記録と delivery ack の保存確定は別である。ack の保存が確定するまで対象の停止（存在する復旧停止を含む）を維持し、保存失敗時は既存の ack retry に従う（[判断記録](https://github.com/otolab/agents-ensemble/issues/1180#issuecomment-7616382782)）。

### 副作用と経緯の伝達

- cancel の結果だけでは、provider 内の処理や tool の副作用がなかったとは分からない。ensemble は他モジュールの動作を制御しない前提に立ち、途中までの副作用を許容する。
- harness は interrupt 入力を送るとき、直前の処理が interrupt で取り消されたことを添える。途中の結果をどう扱うかは conductor が session log を見て判断する。

### hold と短い整合区間

- interrupt のために新しい hold は設けない。すでに有効な hold や gate、既存の hold 例外はそのまま適用する。
- [inq-6 の operator 判断](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7535446173)の `defer_application` は維持する。短い整合区間中に届いた interrupt は受理・保持し、区間終了後に適用する。適用時点の send を対象とし、古い attempt を無条件に cancel しない。進行中 send がないときは既存の選択に渡す。

### restart

保留する中断 batch がないため、restart で中断の保留を復元する必要はない。取り消しの確認が保存されず、unknown としてしか復元できない場合は、通常の結果不明の復旧に従う。

### 対象外

operator-agent と run はこの ADR では扱わない。初回 `initialPrompt` も扱わない。

### 既存の判断への影響

以下の範囲では本 ADR の判断を優先する。旧 ADR の本文は当時の判断として残す。

| 対象 | 変更する判断 | 維持する判断 |
|---|---|---|
| ADR 0072 Decision | interrupt で中断した batch の通知に対する後日確認（`/recovery continue`）を不要にする | 中断した batch を通常 queue に戻さず再送しないこと、single lease、通常の send 失敗・結果不明の扱い |
| ADR 0056 Decision | 変更しない（初版は interrupt にも hold を使うとしていたが、書き直しで取り下げた） | 明示解除まで hold を維持すること、`permission.stall` の hold 例外と既存の優先順位 |
| ADR 0088 §4〜§6 | 変更しない（初版の中断保留の restart 復元は取り下げた） | 中断を確認できず unknown としてしか復元できない場合の通常の delivery-unknown 復旧 |
| ADR 0091「retry budget と3回の意味」 | 対象 attempt と照合できた interrupt の取り消しを理由に retry budget を消費しない | 通常の結果不明に対する保守的な計上、3単位相当の停止目安、既存消費 |
| ADR 0098「対象外」 | 対象外としていた interrupt の停止フローを本 ADR で定める | 通常の send 失敗後の reconnect 復旧と、その明示 reconnect 成功時の budget reset |

### 上部の規則への影響

上部 `Ensemble/Flow/DispatchRecovery.lean` と下部 `transition-core` は、interrupt 専用の保留・順序台帳・先行因果鎖・restart 復元を外し、対象 attempt と照合した `cancelled` の終結と budget 訂正を表す。通常 hold、failed / unknown の復旧、独立した gate と durable ack は別に維持する。有限例や局所対応は上下の一般適合、runtime の対象照合、保存・通知成功を証明しない。三状態は正規下部にも接続するが、有限例は runtime の接続・一般適合を示さない。詳細は [Lean の対応表](../../formal/lean/BRIDGE.md) を参照する。

## Consequences

- operator は進行中の処理を取り消し、interrupt 入力を先に扱わせられる。取り消した batch は送り直さない。続けたい場合は interrupt 入力で conductor に指示する。
- interrupt の後に `/recovery continue` は要らなくなる。ただし backend の契約（入力を LLM 処理前に conductor の session log へ記録し、cancel は LLM 処理だけを止める）に依存する。
- interrupt は backend agent が LLM 処理中の send にだけ効く。reconnect の操作中は通常の入力として待つ。
- 受信側の部分実行や副作用は残りうる。conductor は経緯を受け取って判断する。
- 上部と下部の Lean は書き直しに合わせて縮める必要がある。runtime と現行挙動の正本は実装時に更新し、形式化を実装済みとは扱わない。
