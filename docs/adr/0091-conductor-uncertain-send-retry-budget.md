# ADR 0091: conductor の結果不明 send に対する保守的な retry budget

- Status: accepted
- Date: 2026-11-30
- Related: [Issue #855](https://github.com/otolab/agents-ensemble/issues/855), [Issue #896](https://github.com/otolab/agents-ensemble/issues/896), [Issue #897](https://github.com/otolab/agents-ensemble/issues/897), [Issue #918](https://github.com/otolab/agents-ensemble/issues/918), [Issue #932](https://github.com/otolab/agents-ensemble/issues/932), [#897 ADR work instruction](https://github.com/otolab/agents-ensemble/issues/897#issuecomment-7271359222), [ADR 0088](0088-conductor-durable-inbox-recovery-contract.md), [ADR 0087](0087-conductor-dispatch-transition-core.md), [ADR 0072](0072-conductor-dispatch-lifecycle-and-recovery-boundary.md), [#897 operator agreement: unknown invocation](https://github.com/otolab/agents-ensemble/issues/897#issuecomment-7270322561), [#897 operator agreement: marker and crash boundary](https://github.com/otolab/agents-ensemble/issues/897#issuecomment-7270462264)
- Supersedes in part: [ADR 0088](0088-conductor-durable-inbox-recovery-contract.md) の自動 send 回数を実 invocation 数で数える判断と、3 invocation を物理的な上限とする記述に限る
- 後続判断: [ADR 0098](0098-reconnect-batch-recovery.md) は明示 reconnect 成功時の対象 batch の budget reset と reconnect 後復旧を定める。[ADR 0099](0099-interrupt-dispatch-reordering.md) は対象 attempt と照合できた interrupt の取り消しを計上しないと定める。保守的計上・停止目安と明示 resend 自体の非 reset は維持する。

## Context

ADR 0088 は、Issue workflow の未実装の将来契約として、同一 batch の自動 send を実際の `ConductorAgent.send()` invocation 数で数え、初回を含む合計3回を上限とする判断を記録している。また、send 前に一時的失敗と確認できた retry はこの上限に含めない。

Issue #897 では、送信 invocation に到達したか分からない場合は保守的に1回分として扱い、3回は実際の呼び出し数を厳密に証明する上限ではなく、無闇な自動 retry を抑える目安とする方針が確認された。上限相当では batch を保持して状況を報告し、待機・明示 resend・削除の選択肢を operator に示す。これは自動 retry の回数に関する方針であり、provider が request を受理したことや外部副作用の回数を数えるものではない。

この方針は、ADR 0088 の「実 invocation 数による厳密な3回上限」と両立しない。一方で、ADR 0088 の batch identity、結果不明 batch の復旧、重複可能性、inbox と producer の境界などはこの変更の理由とは無関係である。したがって本 ADR は ADR 0088 全体を置き換えず、retry 回数の単位と3回到達時の意味だけを部分的に見直す。

send invocation の直前に出す `conductor.send.started` と既存 `sendCount` は invocation の永続 marker ではない。特に `send.started` は呼び出し前の観測、`sendCount` は完了時に更新する既存カウンターであり、process crash をまたぐ実 invocation 数の証明にはならない。呼び出し前に marker を保存する方式は実 invocation がなかった場合にも予算を消費しうる。呼び出し後にだけ記録する方式は、invocation 後・記録前の crash で回数を少なく見積もりうる。現行 runtime は ADR 0088 の durable inbox 自体を実装しておらず、この ADR も実装済み挙動を記述するものではない。

## Decision

### 適用範囲

- 対象は ADR 0088 の Issue workflow における同一 logical batch の**自動 send retry budget**と、その目安に達したときの自動送信停止・operator 案内である。
- 本 ADR により、ADR 0088 §4 の「合計3回まで」「実際の invocation 数で数える」とする retry-count の規則、および同節の `Retry exhausted` が物理的上限到達を意味する部分を置き換える。ADR 0088 §5 のこの停止 gate への参照も、厳密な上限ではなく本 ADR の budget threshold を指すものとして読む。
- ADR 0088 の他の判断は維持する。ADR 0072 への既存の部分 supersede 範囲も変更しない。
- これは Issue workflow の将来契約であり、durable inbox 等の実装済み挙動を記述するものではない。現行 runtime の挙動は lifecycle 文書の As-Is に従う。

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

保存失敗と commit 結果不明には、少なくとも次の実装上の選択肢がある。表は利用者への帰結を比較するものであり、いずれかを本 ADR で選んだものではない。

| 選択肢 | 利用者への帰結 | retry budget との関係・限界 |
|---|---|---|
| marker 保存の失敗が分かった時点で fail-closed にし、send を始めない | batch を保持して停止・通知する。保存が直るまで dispatch の可用性が下がり、長時間または無期限に待つ可能性がある。 | invocation 前に止められるため、その試行を実 invocation と誤認しない。ただし commit の成否が不明なら、永続状態を確認するまで再開できない。 |
| commit 不明時に保存先を読み直して照合する | 読み直しが確定すれば停止時間を短くできる。照合中は send を待たせ、読み直しも失敗・不明なら停止と operator 通知が続く。 | marker が存在すれば invocation がなくても1単位を消費しうる。存在しないと確認できれば未消費として扱える。読み直しだけで電源断耐性や provider 状態は保証しない。 |
| commit 不明を保守的に消費済みとして扱い、耐久記録が確認できるまで停止する | 早めに予算目安へ達し、明示選択を求める可能性がある。永続状態を確認できない間は自動送信を再開しないため、可用性が下がる。 | 過少計上を避ける方針と整合しやすいが、保存先が不明のまま process が再起動すれば消費記録自体を失うおそれがある。再起動後にも保守的な扱いを保つ durable な記録方式が別途要る。 |
| 保存エラー後も send を続ける、または invocation 後にだけ記録する | 直ちに停止しないため短期の可用性は高い。一方、crash 後に同じ batch が再送されれば、利用者から見える副作用と記録上の retry 数が食い違う可能性がある。 | invocation が起きたのに記録が残らず、合意した保守的な計上を下回るおそれがある。現 ADR 案の方針を保証する実装にはならない。 |

保存エラーの返却だけでは、旧 snapshot と新 snapshot のどちらが commit 済みか決められない。読み直し不能時に停止を続けるか、明示 resend / discard を可能にするか、停止状態を再起動後どう保持するかは未決である。operator は保存失敗時の具体動作を選んでいない。実装案では、各選択肢について保存開始・commit・応答喪失・読み直し・invocation・crash の順を示し、利用者に何を約束するかを改めて判断できるようにする。

ここでいう同一 process 内の二重 invocation 防止は、単一 live lifecycle が同じ attempt を並行して二度開始しない既存 single-flight 境界を指す。process 再起動後に以前の provider 処理が残っている間に recovery send が始まる可能性は別であり、本 ADR はこれを禁止せず、重複の可能性を取り除かない。

### #896 / #855 / #918 の形式モデルとの対応

本節は retry budget の新しい Lean 保証を追加しない。#896 の conductor transition core と実行層の境界、#855 の合意済み性質、#918 / ADR 0088 の batch 契約を、この retry 方針がどこまで参照するかを明確にする。

| 根拠 | 既存の意味 | 本 ADR 案との関係 |
|---|---|---|
| Issue #896 と ADR 0087 | To-Be conductor core は状態と event に対する一段遷移を扱い、外部 send、永続化、process lifecycle は実行層に残す。 | retry unit / marker は実 invocation や durable commit そのものを core event から証明しない。Lean 上の attempt/tag があっても、永続保存・provider 呼び出し・外部副作用の証明にはならない。 |
| Issue #855 `RecoveryPossible` | Flow の到達可能な state に pending item があるとき、`RecoveryEvent` だけから `Eligible` へ至る有限経路が**存在する**という性質。環境が成功すること、その経路が実行されること、配信や期限を保証しない。 | この性質だけでは stopped state、durable restore、marker commit、retry count を扱わない。停止を含む concrete state から直接 RecoveryPossible を主張する根拠にはしない。 |
| Issue #855 `NoAutomaticInputReplay` / scheduler properties | `NoAutomaticInputReplay` は同一 abstract operator-input ID の再 dispatch を対象にする。#918 が承認した restart recovery 等の例外も Flow の event domain に従う。scheduler fairness は eligibility が継続する場合の条件付き性質であり、実行層の send 応答を保証しない。 | `Flow/Spec.lean` の `.operatorResend` は、3回の invocation 上限ではなく、ADR 0091 の自動 retry budget が3単位相当に達した場合などの operator 選択を表す抽象 event tag と読む。明示 resend が失敗確定した後の再選択も同じ tag で表す。Flow state は budget count を保持せず、event は呼び出し元から与えられるため、遷移・property は閾値への到達や retry count を検証しない。これは property の条件を増やさず、実 invocation 数も保証しない。 |
| Issue #918 / `Flow/BatchRecovery`、ADR 0088 | `BatchRecoveryObservationConsistent` は recovery 開始 event の観測と全 member の状態更新を対応づける。batch の membership・attempt・result を保ち、結果不明後の recovery を同じ batch のまとまりで表す。batch recovery の性質と operator-input の `NoAutomaticInputReplay` は別の対象を持つ。 | 本 ADR は同一 batch の identity・membership・再送境界を変えず、retry count の記録単位だけの変更案を示す。Flow の batch event は実 invocation や durable marker の存在を示さない。 |

`RestoreRel` は、durable store から復元された concrete state と Flow state の間に置く**候補の関係名**であり、現行 Flow / Lean に定義済みの関係ではない。#897 がこの bridge を証明する場合、少なくとも次を示す必要がある。

- 復元後の concrete pending item が対応する Flow item と同じ ID / kind を持ち、同一 batch の membership・attempt・結果分類・履歴を保つ。
- concrete state に対する Flow state が初期 state から正当な event trace で到達可能であり、関係が core の対象 transition と観測について保たれる。単に任意の Flow state を選んで `RecoveryPossible` を適用しない。
- Flow の有限 `RecoveryEvent` path を concrete core の有限経路へ持ち上げられる。これは回復環境がその経路を実行すること、send / provider が成功すること、外部副作用が一度だけ起きることを意味しない。
- marker の存在は「invocation が確実に起きた」と読み替えない。commit 前後のどちらの concrete state から復元した場合も、その不確定さを対応関係が保持する。retry budget や保存成否まで Flow state に写さない場合、それらについて Flow theorem を主張しない。

以上を満たす `RestoreRel` と有限経路の lifting が得られれば、Flow 自体に stopped state や durable store を追加せず、復元後に対応する reachable Flow state 上で既存 property を使える可能性がある。これは relation の定義・simulation・lifting の証明が必要な条件付き案であり、現時点で成立済みではない。次の場合は Flow の変更が必要かを再判断する。

1. 要求が「復元後の対応 Flow state」ではなく、shutdown 直後の concrete state 自体に対する `RecoveryPossible` を直接含める場合。現行 Flow には stop / restore / 未開始 lease の状態・event がなく、停止後も正当な concrete trace を表現できない。
2. batch、marker の不確定性、未開始 lease の解放を隠さず写す `RestoreRel` と有限経路 lifting が成立せず、Flow の現在の state / event domain で concrete trace を意味保存できない場合。

Flow 変更が必要となった場合も、Flow 更新は新しい契約判断そのものを代替しない。停止後の保持・再開・lease 解放・不確定 marker の意味を先行判断し、#897 の受け入れ条件と既存性質を保った更新案を示す。いずれの条件も満たさないまま、停止 trace を前提から除くことや「全到達可能 state」と称する範囲を狭めることはしない。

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
- この PR の merge により本 ADR の retry-count 判断が採択される。ADR 0088 は Status 行のみを本 ADR による部分 supersede とし、本文は変更しない。ADR index と [conductor dispatch lifecycle](../conductor-dispatch-lifecycle.md) の将来契約参照も同じ PR で更新する。lifecycle の As-Is 記述は現行 runtime が変わらないため維持する。
- merge 後の正本は分担する。retry unit と3回相当での停止案内は ADR 0091、その他の batch / inbox / recovery 契約は ADR 0088、現在の実装説明は lifecycle の As-Is である。ADR index は両 ADR の状態と部分 supersede の範囲を示す。
- durable marker、保存失敗時の送信可否、曖昧な commit の解決、operator status の内訳は実装に影響する。これらは本 ADR で選んだ保証として扱わず、実装案と障害 trace をレビュー可能にしてから決める。
- この判断は provider が request を受理したこと、worker/conductor 内部の処理段階、tool や外部副作用の回数、durable restore、有限時間内の回復を保証しない。ADR 0088 が明示する application commit と power-loss の境界も変えない。
