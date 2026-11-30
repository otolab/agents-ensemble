# ADR 0091: conductor の結果不明 send に対する保守的な retry budget

- Status: proposed
- Date: 2026-11-30
- Related: [Issue #897](https://github.com/otolab/agents-ensemble/issues/897), [Issue #932](https://github.com/otolab/agents-ensemble/issues/932), [#897 ADR work instruction](https://github.com/otolab/agents-ensemble/issues/897#issuecomment-7271359222), [ADR 0088](0088-conductor-durable-inbox-recovery-contract.md), [ADR 0072](0072-conductor-dispatch-lifecycle-and-recovery-boundary.md), [#897 operator agreement: unknown invocation](https://github.com/otolab/agents-ensemble/issues/897#issuecomment-7270322561), [#897 operator agreement: marker and crash boundary](https://github.com/otolab/agents-ensemble/issues/897#issuecomment-7270462264)
- Supersedes in part, if accepted: [ADR 0088](0088-conductor-durable-inbox-recovery-contract.md) の自動 send 回数を実 invocation 数で数える判断と、3 invocation を物理的な上限とする記述に限る

## Context

ADR 0088 は、Issue workflow の未実装の将来契約として、同一 batch の自動 send を実際の `ConductorAgent.send()` invocation 数で数え、初回を含む合計3回を上限とする判断を記録している。また、send 前に一時的失敗と確認できた retry はこの上限に含めない。

Issue #897 では、送信 invocation に到達したか分からない場合は保守的に1回分として扱い、3回は実際の呼び出し数を厳密に証明する上限ではなく、無闇な自動 retry を抑える目安とする方針が確認された。上限相当では batch を保持して状況を報告し、待機・明示 resend・削除の選択肢を operator に示す。これは自動 retry の回数に関する方針であり、provider が request を受理したことや外部副作用の回数を数えるものではない。

この方針は、ADR 0088 の「実 invocation 数による厳密な3回上限」と両立しない。一方で、ADR 0088 の batch identity、結果不明 batch の復旧、重複可能性、inbox と producer の境界などはこの変更の理由とは無関係である。したがって本 ADR は ADR 0088 全体を置き換えず、retry 回数の単位と3回到達時の意味だけを部分的に見直す。

send invocation の直前に出す `conductor.send.started` と既存 `sendCount` は invocation の永続 marker ではない。特に `send.started` は呼び出し前の観測、`sendCount` は完了時に更新する既存カウンターであり、process crash をまたぐ実 invocation 数の証明にはならない。呼び出し前に marker を保存する方式は実 invocation がなかった場合にも予算を消費しうる。呼び出し後にだけ記録する方式は、invocation 後・記録前の crash で回数を少なく見積もりうる。現行 runtime は ADR 0088 の durable inbox 自体を実装しておらず、この ADR も実装済み挙動を記述するものではない。

## Decision

### 適用範囲

- 対象は ADR 0088 の Issue workflow における同一 logical batch の**自動 send retry budget**と、その目安に達したときの自動送信停止・operator 案内である。
- 本 ADR が受け入れられた場合、ADR 0088 §4 の「合計3回まで」「実際の invocation 数で数える」とする retry-count の規則、および同節の `Retry exhausted` が物理的上限到達を意味する部分を本 ADR の規則に置き換える。ADR 0088 §5 のこの停止 gate への参照も、厳密な上限ではなく本 ADR の budget threshold を指すものとして読む。
- ADR 0088 の他の判断は維持する。ADR 0072 への既存の部分 supersede 範囲も変更しない。
- これは将来契約の変更案である。受け入れられるまでは ADR 0088 が現行の承認済み将来契約であり、現行 runtime の挙動は lifecycle 文書の As-Is に従う。

### retry budget と3回の意味

- 自動 send を始めた可能性がある attempt は、結果が不明なら budget を保守的に1単位消費したものとして扱う。これにより記録上の単位数が実際の invocation 数を上回ることはありうる。逆に、3単位を消費した記録から実 invocation が3回あったとは結論しない。
- invocation に至らなかったことを根拠をもって確認できる send 前の一時的失敗は、ADR 0088 の既存判断どおり自動 retry の budget に含めない。invocation 前かどうかを確定できない失敗は結果不明として保守的に扱う。曖昧な error signal や `retriable` 分類だけで「呼び出しなし」と判定しない。
- 3単位は無闇な自動 retry を抑える運用上の目安であり、provider invocation の物理的な hard cap ではない。目安に達したときは自動 send を止め、batch を保持して operator に状況を伝え、待機・明示 resend・batch の明示 discard を選べるようにする。3単位に達する前でも、失敗の確度、保存状態、shutdown などにより自動 send を止めることを妨げない。目安に達した後、明示 resend によって実 invocation が3回を超えることもありうる。
- 明示 resend は ADR 0088 の既存境界を保つ。operator の選択1回につき対象 batch を1回だけ送信し、自動 retry budget を reset / replenish しない。明示 resend の結果が不明なら batch を保持して自動送信を再開せず、次の operator 判断を待つ。明示 resend の物理 invocation を自動 retry budget に合算するか、operator 表示でどう内訳を示すかはこの ADR では定めない。少なくとも、自動 retry の予算と operator が明示した操作を区別する。

### marker、保存失敗、crash の境界

この ADR が選ぶのは「invocation 不明分を保守的に1単位とみなす」という policy であり、永続 marker の形式や commit protocol ではない。次の境界を実装設計で混同してはならない。

| 境界 | 言えること・保守的な扱い | この ADR で未決の点 |
|---|---|---|
| send 前 marker の保存開始前 | 既存の `send.started` と `sendCount` は durable marker の代用にならない。 | marker の形式、batch との結び付け、更新 transaction は未選定。 |
| marker の commit 前後で保存失敗または結果不明 | 保存エラーだけから、旧 snapshot と新 snapshot のどちらが残ったか、また budget が消費済みかを断定しない。 | 保存失敗が確定した場合に invocation を止めるか、commit 結果不明時に再読込・照合する方法、照合不能時の停止・通知を未選定とする。 |
| marker commit 後、invocation 前の crash | pre-invocation marker を使う方式では、実際には呼び出していなくても1 budget unit を消費しうる。これは保守的な計上の帰結である。 | marker がどの crash class まで保持されるかは保存方式に依存する。 |
| invocation 後、結果または記録の確定前の crash | invocation の有無・結果が不明なら1 unit として扱う。provider 処理が続いている可能性があり、restart 後の recovery send と外部副作用が重複しうる。 | provider の処理を照合・取消す共通手段はなく、重複を排除する方法も選定しない。 |
| OS / 電源断 | ADR 0088 の application commit と fsync の境界を維持し、電源断後の marker 保持を追加保証しない。 | fsync や directory sync を導入するかは未選定。 |

保守的な計上を実装で成立させるには、pre-invocation marker または同等の回復可能な記録が候補になる。一方で、marker を invocation より前に確定する方式は invocation が起きなかった attempt も予算に含める。記録を invocation 後にだけ確定する方式は crash によって過少計上しうる。marker 保存に失敗したとき送信を fail-closed にする案、commit 結果を読み直して確定する案、または別の回復手段を設ける案にはそれぞれ異なる利用者影響があるが、operator は現時点でその選択をしていない。本 ADR はいずれも採択せず、実装 PR は具体案と crash trace を示して判断を求める。

ここでいう同一 process 内の二重 invocation 防止は、単一 live lifecycle が同じ attempt を並行して二度開始しない既存 single-flight 境界を指す。process 再起動後に以前の provider 処理が残っている間に recovery send が始まる可能性は別であり、本 ADR はこれを禁止せず、重複の可能性を取り除かない。

### 維持する契約と対象外

| 維持する判断 | この ADR による扱い |
|---|---|
| logical batch と item の identity・membership・順序、結果不明 batch の同一まとまりでの復旧 | 変更しない。通知を分解したり、新 ID で no-replay 性質を回避したりしない。 |
| process 再開時に復旧通知と元 batch を同じ request に含め、再失敗時は元 batch と最新通知だけを保持する | 変更しない。 |
| unknown result と確定した send 前 failure の区別、既知の send 前一時 failure のみ自動 retry 可能とする境界 | 変更しない。既知の no-call を budget から除く既存判断を保つ。 |
| 同一 live process の single-flight、process restart 後に旧 provider 処理が残りうること、結果不明後の外部副作用重複可能性 | 変更しない。atomic send、provider acceptance、exactly-once、重複排除を主張しない。 |
| inbox application commit、producer handoff、delivery ack、ack-only retry、batch discard、集中 hold / gate と GitHub 通知の扱い | ADR 0088 の既存境界を維持する。marker はこれらの ack と同一視しない。 |
| GitHub cursor / pending、worker outbox、operator-agent reports の所有者 | conductor inbox に統合しない。各 producer の既存境界を維持する。 |
| #855 / Flow / Lean の性質と証明範囲 | この ADR だけで変更しない。Lean tag や event は実 invocation、durable marker、retry budget の保存、provider 処理の停止を証明しない。 |
| runtime と As-Is | TypeScript、Flow/Spec、AsIs、Lean To-Be は本 ADR の変更対象ではない。ADR 0088 の将来契約を実装済みと説明しない。 |

## Consequences

- operator が確認する3回相当の数値は、無闇な自動 retry を抑える目安であり、物理 invocation 数の証明や絶対上限ではない。保守的な計上による早めの停止と、明示 resend による実 invocation 数の超過が起こりうる。
- ADR 0088 の受け入れ時に、旧 ADR の本文は履歴として変更しない。新 ADR が受け入れられた時点で ADR 0088 の Status だけを部分 supersede に更新し、ADR index と dispatch lifecycle の将来契約への参照を更新する。現行 runtime の As-Is 記述は実装が変わらない限り維持する。
- durable marker、保存失敗時の送信可否、曖昧な commit の解決、operator status の内訳は実装に影響する。これらは本 ADR で選んだ保証として扱わず、実装案と障害 trace をレビュー可能にしてから決める。
- この判断は provider が request を受理したこと、worker/conductor 内部の処理段階、tool や外部副作用の回数、durable restore、有限時間内の回復を保証しない。ADR 0088 が明示する application commit と power-loss の境界も変えない。
