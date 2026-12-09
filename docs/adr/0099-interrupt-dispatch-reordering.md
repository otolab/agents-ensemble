# ADR 0099: interrupt を dispatch の順番入替として扱う

- Status: proposed
- Date: 2026-12-08
- Related: [Issue #1066](https://github.com/otolab/agents-ensemble/issues/1066), [Issue #1030](https://github.com/otolab/agents-ensemble/issues/1030), [ADR 0056](0056-permission-stall-dispatch-hold.md), [ADR 0072](0072-conductor-dispatch-lifecycle-and-recovery-boundary.md), [ADR 0088](0088-conductor-durable-inbox-recovery-contract.md), [ADR 0091](0091-conductor-uncertain-send-retry-budget.md), [ADR 0098](0098-reconnect-batch-recovery.md)

## Context

現行の Issue workflow では、operator の `interrupt` は進行中の conductor run の cancel を試す。`cancelled` と queue 上の明示 interrupt が揃うと確認待ちを立てず interrupt 入力を次に処理するが、中断した batch は通常 queue に戻らない。worker failure 通知が含まれる場合は、interrupt の処理後に `/recovery continue` で未確認の attempt を確認する。

operator の意図は、失敗した指示を自動的に再実行することではなく、進行中の dispatch より interrupt 入力を先に扱うことである。中断した batch と後続の停止を dispatch hold に移し、順番の前後関係が分かる形で保留分を戻す。send 失敗後の reconnect を扱う ADR 0098 は proposed であり、interrupt を対象外としている。

本 ADR は Issue workflow の判断を記し、現行 runtime の変更を意味しない。Status は proposed のままであり、形式的な採択は別途扱う。[Issue #1117 の判断](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7533661978)により、旧 ADR と衝突する範囲では本 ADR の判断を優先し、上部 Lean の将来契約を形式化する。operator は、operator-agent と run についても長期的には統一していきたいという意向を示している。

## Decision

### 順番入替と hold

- `interrupt` は dispatch の順番を入れ替える操作であり、失敗復旧や指示の自動再実行ではない。順番入替を開始する時点から、後続と中断 batch の再 dispatch を dispatch hold で止め、interrupt 入力を先に扱う。
- 処理中の send を cancel し、**対象 attempt と interrupt による中断結果の対応を確認してから**、その batch を保留する。queue に interrupt があるだけでは対応の根拠にならない。完了済み batch は再送せず、結果不明・対応不明を interrupt による中断と推定しない。同じ logical batch を重複して保留しない。
- cancel が使えない、または失敗した場合は、現行の警告付き `next` fallback を維持する。進行中 batch は継続し、中断・保留扱いにしない。interrupt 入力はその終了後に処理し、その間の後続は hold で止める。
- すでに有効な hold は維持する。interrupt の処理完了を解除の合図にせず、既存の明示解除手段を使う。自動解除や新しい確認操作は設けない。既存の hold 例外は維持する。hold の継続は既存の operator 向け reminder で通知する（既定では開始から約 30 分後以降であり、conductor への通知ではない）。
- 処理中の interrupt 入力も後続の interrupt で中断対象になる。中断された入力は破棄せず、その batch を保留する。明示解除後は保留 batch 同士の元の順序を維持し、通常の後続 batch より先に戻す。選択と送信は残る gate や hold に従う。

例えば、batch A の処理中に interrupt B が入り、B の処理中に interrupt C が入った場合、C を先に扱う。A と B は保留し、hold の明示解除後は **A → B → 通常の後続**の順に戻す。これは C が A や B を取り消すという意味ではない。この順序は保留 batch と hold 対象の後続についてのものであり、hold 中に新着する通常の `next` を含む operator message は既存の例外として hold を通る。一方、すでに中断・保留した operator message batch は明示解除まで待つ。

#### 先行解除と短い整合更新（Issue #1117）

[短時間の interrupt 禁止期間の許容](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7535414084)を踏まえた [conductor の設計判断](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7535436109)として、順番入替の開始時の対象相関・hold・順序責務の登録を一つの整合した論理更新とする。対応確認後の結果確定・処遇・lease の更新も別の整合した論理更新とする。cancel の結果を待つ間全体を禁止期間にしない。具体的な lock 方式や時間値は定めない。

cancel 待ち中に既存の明示手段で hold が解除された場合、その解除は有効であり、後から中断を確認したことを理由に hold を再設定・再解除しない。hold の状態と B を A より先に扱う順序責務は別に保持する。既に解除済みの中断 batch と後から確認された中断 batch は、双方を保持して元順に統合し、通常後続より先に戻す。順序責務は対応する interrupt 入力の開始など、根拠ある処理で解消する。これらは具体的な race trace への operator の個別承認を意味しない。

[inq-6 の operator 判断](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7535446173)により、短い整合区間中に届いた interrupt は受理・保持し、区間終了後に適用する（`defer_application`）。受理は即時中断ではなく、そのように表示しない。到着時の記録と、適用時の対象 attempt の相関を分ける。適用前に状態が変わった場合はその時点の send を対象とし、古い attempt を無条件に cancel しない。進行中 send がないときは古い send を cancel せず既存の選択に渡す。受付順について新しい LIFO / FIFO 規則は設けない。

#### 保存済み interrupt 保留の restart（inq-7）

[operator 判断](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7535501981)により、保存上確認できる interrupted batch の保留・元順序・hold を restart 後に復元し、明示解除まで再 dispatch を待つ。未 ack という理由だけで保存済みの中断結果を unknown に読み替え、通常の delivery-unknown recovery による hold bypass に移さない。保存済みの明示解除は有効なまま保ち、保存された interrupt 先行責務も復元する。

中断確認が保存されず、unknown としてしか復元できない場合は別であり、通常の結果不明復旧に従う。これは保存された状態の処遇であって、durable inbox の実装済み、保存成功・電源断耐久性、provider の停止や副作用の一回性を保証するものではない。

### 保留 batch の再 dispatch

- 再 dispatch は元の batch の identity、全 item の identity・kind・membership・内容・順序を保ち、新しい send attempt として履歴に残す。reconnect は要求しない。
- 同じ request に、interrupt による中断後の送信であること、先行 attempt の結果、後続 interrupt によって処理順が前後したことを受信側が判断できる情報を添える。これは batch の中身ではなく、その経緯を伝える情報である。中断された古い指示を経緯なしに新しい指示として送らない。
- 対象 attempt との対応を確認できた interrupt による中断は異常ではなく、failed / unknown と区別する。中断と順番入替を理由に retry budget を消費せず、既存の消費も reset しない。通常の send 失敗・結果不明は中断に読み替えず、通常の復旧規則に従う。この区別は、送信先の処理や副作用がなかったことを意味しない（[判断の記録](https://github.com/otolab/agents-ensemble/issues/1117#issuecomment-7534461486)）。
- worker failure 通知を含む batch も保留し、interrupt 専用の `/recovery continue` による後日確認は不要にする。保留や送信開始だけでは通知を確認済みにしない。通知を含む send が Issue workflow の既存の完了判定に該当したときに未処理状態を整理する。この判定は `running` を含む。通常の失敗・結果不明の扱いは変更しない。

cancel の結果だけで provider 内の処理や tool の副作用がなかったとは分からない。経緯を添えても副作用の重複防止や一回性、古い指示の無条件の再実行、最終配信を保証しない。

### 対象外

operator-agent と run はこの ADR では扱わない。初回 `initialPrompt` も扱わない。

### 既存の判断への影響

以下の範囲では本 ADR の判断を優先する。旧 ADR の本文は当時の判断として残し、後続判断への参照を付ける。ADR 0098 も proposed であり、Status の形式的な扱いは別途決める。

| 対象 | 変更する判断 | 維持する判断 |
|---|---|---|
| ADR 0072 Decision | Issue workflow の interrupt により中断した batch を通常 queue に戻さず再送しない扱いと、その通知に対する後日確認 | single lease、通常の send 失敗・結果不明の扱い |
| ADR 0056 Decision | interrupt の順番入替にも dispatch hold を使い、中断 batch と後続を保留する | 明示解除まで hold を維持すること、`permission.stall` の hold 例外と既存の優先順位 |
| ADR 0088 §4〜§6 | interrupt で中断した batch の再 dispatch は hold の解放まで待つ。保存上確認できる interrupt 保留は restart 後も保持し、未 ack だけで unknown に読み替えて通常 recovery の hold bypass に移さない | batch / item の identity と membership、中断を確認できず unknown としてしか復元できない場合の通常の delivery-unknown 復旧、delivery ack・ack-only retry と他の hold / gate |
| ADR 0091「retry budget と3回の意味」 | interrupt による中断と順番入替を理由に retry budget を消費しない | 通常の結果不明に対する保守的な計上、3単位相当の停止目安、既存消費 |
| ADR 0098「対象外」「通常 batch の reconnect・復旧送信・後続再開」 | 対象外としていた interrupt の停止フローを本 ADR で定める | 通常の send 失敗後の reconnect 復旧と、その明示 reconnect 成功時の budget reset |

### 上部の規則への影響

`formal/lean/Ensemble/Flow/Spec.lean` の `SendResult` は `completed` / `failed` / `unknown` であり、interrupt による中断を直接区別できない。hold の理由、複数の保留 batch の元の順序、interrupt 入力による順番入替も現行の上部では表現できない。これらの区別を設計に応じて表し、完了済み batch を戻さないことと、保留・明示解除・順番入替の対応を読めるようにする必要がある。

同じ item を新たな attempt で dispatch するため、`NoAutomaticInputReplay` の許容経路と、`ObservationConsistent`、`BatchRecoveryObservationConsistent` の観測・履歴・全 member coverage は見直しが必要である。interrupt と通常の failed / unknown を同一視せず、先行結果を上書きしない。`Eligible` と保留・回復の性質も、hold 解放後の順序を表現できるか検討する。

`HoldExemptDelivered` の permission stall に対する条件付きの性質と、`ReleaseIndependent` の無関係な停止要因の独立性は維持する。`NoEventLoss` / `AcceptedEventRetained` は pending item の保持を述べるもので、send 済み batch の interrupt 保留をそれだけで保証しない。これらの性質を、provider 停止・副作用の一回性・最終配信の証明とは扱わない。具体的な event や証明方式は後続の形式化で決める。

## Consequences

- operator は進行中の作業より interrupt 入力を先に扱わせられる。中断された入力は interrupt を理由に破棄せず、後続より先に元の順序で戻す。一方、受信側の部分実行や副作用は重複しうる。
- #1030 で `packages/core/src/conductor/transition-core/` の TS 4 ファイルは凍結中であり、実装は解凍後に行う。上部 `Spec.lean` は同 Issue の照合基準であり、変更時期は #1030 と調整する。
- ADR の形式的な採択と Status の扱いは別途判断する。#1117 は本 ADR を上部 Lean の将来契約として形式化する。runtime と現行挙動の正本は実装時に更新し、形式化を実装済みとは扱わない。
