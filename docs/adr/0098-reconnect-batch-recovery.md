# ADR 0098: reconnect 後の batch 復旧と再開

- Status: proposed
- Date: 2026-12-07
- Related: [Issue #1057](https://github.com/otolab/agents-ensemble/issues/1057), [Issue #1030](https://github.com/otolab/agents-ensemble/issues/1030), [Issue #1055](https://github.com/otolab/agents-ensemble/issues/1055), [ADR 0072](0072-conductor-dispatch-lifecycle-and-recovery-boundary.md), [ADR 0074](0074-manual-resume-after-close-failure.md), [ADR 0088](0088-conductor-durable-inbox-recovery-contract.md), [ADR 0091](0091-conductor-uncertain-send-retry-budget.md)

## Context

conductor send が完了しなかった後、現行 runtime は接続を戻す `/reconnect` と後続 dispatch の確認 `/recovery continue` を分け、失敗入力は再送しない。operator が二つの操作を行い、必要な入力を打ち直す必要がある。

一方、ADR 0088 / 0091 は Issue workflow の将来契約として、結果不明の logical batch を同じ identity で process restart 後に復旧送信し、保守的な retry budget が3単位相当になれば停止する。これらは同じ process 内の reconnect 成功後に batch を再送する契約ではなく、現行 runtime にも実装されていない。

Issue #1057 の operator の方向は、明示 `/reconnect` の成功後に失敗 batch の復旧送信と後続再開へ進み、再接続結果と送信結果を別々に読めるようにすることである。再送による重複の窓は受け入れ、再接続後の復旧であることを conductor に知らせる。inq-1 では、自動 reconnect 成功後も追加操作なしに復旧 send を開始し、自動経路では budget を reset しない `auto_replay` が選ばれた（[回答の反映](https://github.com/otolab/agents-ensemble/issues/1057#issuecomment-7474613678)、[選択肢の補足](https://github.com/otolab/agents-ensemble/issues/1057#issuecomment-7475220851)）。

inq-2 では、Cursor 初回 send に復旧対象 batch がない場合も、再接続後に未完了 bootstrap を次の event に添える `include_bootstrap` が選ばれた。inq-5 では、非 TTY の Issue one-shot も終了前に残 budget 内で自動復旧を試す `bounded_recovery` が選ばれた（[回答の反映](https://github.com/otolab/agents-ensemble/issues/1057#issuecomment-7475447873)）。

inq-6 では `/recovery` コマンド群を廃止し、interrupt の停止フローを dispatch hold に移す方向が決まった。inq-7 ではデータの不具合と、多くは一時的な接続・送信など処理系の不具合を別に扱う `stop_and_separate` が選ばれた（[決定の記録](https://github.com/otolab/agents-ensemble/issues/1057#issuecomment-7476605677)）。本 ADR は処理系の復旧を中心とし、データ不具合の処置や interrupt の移行詳細は別議論とする。

この ADR は通常の選択済み batch と Cursor 初回 send の復旧を整理する**提案**であり、operator の最終内容確認前である。現行 runtime や Lean の動作を変更したという記録ではない。Issue #1057 では proposed の内容確認までを扱い、採択は別途行う。proposed のままでは旧判断を置き換え済みとしない。

## Decision

### 対象と状態

- Issue workflow の選択済み batch と、operator-agent 自身の model に向けた user batch を対象に、同じ操作体験を提案する。非 TTY Issue one-shot の自動復旧・終了は後述する。operator-agent の EOF / 終了契約は一律に変更しない。両者の queue、selector、hold、状態の所有者は統合しない。operator-agent の watch report の retry / ack は別契約として維持し、user batch の復旧として扱わない。
- Issue workflow の保存・restart は ADR 0088 / 0091 の将来契約のままとする。operator-agent の user input にその durable inbox や restart 復元を移す判断はしない。operator-agent の batch identity と内容の保持はその process 内の復旧に必要な範囲であり、process 終了後の user batch 復元を保証しない。
- 一つの send または reconnect を所有する single lease は維持する。処理系の failed / unknown の選択済み batch は通常 queue に解体して戻さず、復旧対象として保持する。対象 batch は当該送信停止の原因となった batch に一意に結び付け、別 batch や古い attempt の結果と取り違えない。対象を一意に特定できなければ推測して送信・budget reset せず、停止して operator に知らせる。`cancelled` だけから通常の failed 再送対象と判断しない。明示 interrupt との境界は後述する。
- send の failed は operator の操作層まで通知し、過去の attempt とその結果を履歴に残す。reconnect 成功後にいう「未定」は、**これからの復旧送信の結果がまだ定まっていない現在の状態**である。過去の failed を消したり、過去の delivery 結果を unknown に書き換えたりしない。reconnect 失敗時は先行 send の結果と停止状態を保持し、再送しない。先行結果が failed なら failed のまま、unknown なら unknown のまま扱う。

### 通常 batch の reconnect・復旧送信・後続再開

1. operator の `/reconnect` は接続回復を要求する control command であり、接続が生きていて send だけが失敗した場合も、通常の対象 batch の復旧入口として案内する。対象 batch を一意に特定でき、接続が成功した場合、その batch の自動 send budget を一度 reset し、他の条件を満たせば同じ batch の復旧 send を開始する。`/recovery continue` や別の resend 操作は要求しない。通常の対象 batch でない中断・保留を、接続成功だけで復旧対象にしたり budget を reset したりしない。
2. 自動 reconnect が成功した場合も、先行 send の結果と reconnect の成功を対象 batch / attempt に対応づけ、残 budget と他の条件を満たせば、追加の operator 操作なしに復旧 send を開始する。先行 send の結果が確定する前に成功通知だけを根拠として別 send を重ねない。自動 reconnect は budget を reset しない。
3. reconnect の成功と復旧 send の結果をそれぞれ operator に示す。再接続成功は send 開始や成功の receipt ではない。send が待機・開始・成功・failed・結果不明のどこにあるかを区別し、たとえば「再接続成功・送信失敗」と読めるようにする。失敗や停止を成功にまとめない。
4. 復旧 send が完了した場合、Issue workflow は ADR 0088 の delivery ack の保存確定後に、その batch による停止を解消する。ack 保存が未確定の間は再送・破棄せず ack のみを retry する。operator-agent の user batch は既存の `finished` / `completed` を完了とし、Issue workflow の durable delivery ack を新たに要求しない。後続は残る gate、hold、priority、eligibility に従う。reconnect や batch の完了は無関係な hold の解除や、後続 send の完了を意味しない。
5. 復旧 send が failed または unknown なら、その結果を通知し、batch を保持する。自動 reconnect が行われる条件に該当し成功した場合も、残 budget と他の条件を守る。再接続失敗、budget 閾値到達、他の停止条件では対象を保持して停止し、理由と可能な操作を知らせる。成功、一定時間内の再開、provider 側の処理完了は保証しない。

手動 reconnect は ADR 0074 のとおり、close が reject 済みでも再 close せず同じ agent ID の resume を試みる。resume が成功するまで旧 handle への send を再開せず、cleanup が確認できない場合は警告する。close failure 後の成功も上記の復旧対象となるが、旧 resource が解放済みであるとは保証しない。

| 局面 | 状態と operator に伝えること |
|---|---|
| reconnect 前・失敗 | 対象 batch と先行結果を保持。失敗時は接続失敗を通知し、復旧 send を開始しない。 |
| reconnect 成功・send 前 | 接続成功と、対象 batch の送信待ち・待機理由を区別する。成功通知は send 成功を意味しない。 |
| 復旧 send failed / unknown | それぞれの結果を通知し batch を保持。自動経路は残 budget と他 gate に従い、停止時は理由を知らせる。 |
| Issue workflow の send 成功・ack 保存待ち | send 成功と ack 待ちを別に示す。ack だけを retry し、確定まで batch を再送・破棄しない。 |
| batch 完了後 | 当該停止を解消し、後続は残る gate・hold・priority に従う。実際の後続送信や完了は保証しない。 |

表示の時系列例（同じ通常 batch、待機理由がある場合）:

1. 「batch B の送信失敗（attempt 1）」
2. 「再接続成功。batch B の復旧結果は未定、再送待ち（理由: 別 gate）。前回 attempt 1 は失敗」
3. 「batch B の再送開始（attempt 2）。復旧結果は未定」
4. 「再接続成功・batch B の再送失敗（attempt 2）。batch を保持」

この例の「未定」は現在の batch の復旧結果であり、attempt 1 の failed を取り消したり unknown に変えたりしない。待機中は send 開始済みと表示せず、再接続が失敗した場合は先行結果と停止状態を保つ。具体的な表示形式は実装設計に残す。

### interrupt との境界

明示 interrupt は再実行ではなく dispatch の優先度入れ替えであり、停止フローを dispatch hold に移す計画である。interrupt と中断された worker failure 通知の現行確認構造の移行は別設計とし、状態機械、順序、ack、hold の解除、保存・restart や後日の操作をここでは決めない。

通常の reconnect 成功は interrupt 由来の hold / 保留を解除したり、保留 batch を再送したりする許可ではない。ADR 0088 の通常の集中 hold bypass を interrupt 由来の hold に適用しない。`cancelled` だけから operator の意図や通常の failed 再送対象と判断せず、cancel 要求と成功の競合や外部副作用の取消を推測しない。worker failure の未確認を delivery ack や送達成功と同一視しない。

### Cursor 初回 send に batch がない場合

Issue workflow の初回 `initialPrompt` は通常の選択済み event batch ではない。通常の初回 send が失敗し再送対象 batch がない場合、明示 `/reconnect` が成功したら、その初回失敗に由来する確認待ちを解消する。明示 interrupt 由来の保留・hold はこの例外で解除しない。operator には「再接続成功・再送対象 batch なし」と示し、send が行われたとは表示しない。reconnect が失敗した場合は確認待ちを保ち、失敗を通知する。

Cursor bootstrap が確認済みの `incomplete` なら、次に選択される eligible event の request に compiled prompt を添える。旧 Store の `unknown` を `incomplete` と推測してこの経路へ進めない。event がなければ待機し、送信したとは扱わない。初回 CLI / environment の operator message は初回 prompt とは別の queue 項目として扱い、通常の選択・eligibility に従う。初回 prompt や部分実行の結果を batch として推測・再構成しない。

この経路には対象 batch がないため、batch budget の reset や消費は行わない。その後に実際に選択される batch と send は既存の budget・gate に従う。無関係な hold / gate は解除しない。

旧 Store の bootstrap `unknown` は処理系の通常復旧とは別の停止境界である。ADR 0073 の安全条件を維持し、reconnect 成功や旧 `cursorBootstrapRunId` だけから `incomplete` / `complete` を推測せず、判断が保存されるまで dispatch を止める。既に保存済みの判断は尊重し、保存に失敗した判断は適用しない。対象状態を保持し、本文なしで理由を通知する。判断経路が未導入のままなら停止が続き得る。保持の範囲は導入済みの保存基盤に依存する。

0073 の旧 `/recovery bootstrap assume-complete` / `/recovery bootstrap assume-incomplete` もコマンド群の廃止に含み、例外として維持しない。旧 `unknown` の処置・判断経路は新設せず、移行を別設計の依存として残す。判断できる対話 TTY binding がない旧 session の `--continue` は引き続き backend resume 前に停止するが、この条件を満たす新たな判断手段を本 ADR で定めるものではない。

通常 batch を復旧するときも、Cursor bootstrap が確認済みの `incomplete` なら、その復旧 request に当該 workflow の compiled prompt を添える。`complete` なら追加せず、旧 Store の `unknown` では上記の安全条件を満たすまで復旧 send を止める。bootstrap を添えた send が完了するまで `incomplete` を保つ。どちらの経路でも、先行 send で prompt が部分的に処理されていた場合、bootstrap の重複が起こりうる。provider 内の状態を推測せず、重複しないことや副作用の一回性は保証しない。

### budget と対象の相関

- ADR 0091 の保守的な計上と3単位相当の停止目安を維持する。自動 attempt で invocation に至った場合は、failed で終わっても1単位とする。invocation の有無が不明な場合も保守的に1単位とし、実 invocation 数や provider の受理回数を証明する上限とはしない。確実に invocation 前と確認できた一時的失敗は既存どおり計上しない。ack-only retry は send budget に含めない。
- 明示 `/reconnect` の**成功した一操作**につき、対応する一意の batch の budget だけを一度 reset する。要求時や失敗時には reset しない。同じ成功通知の重複、遅延・stale な結果、復旧 send の失敗、自動 reconnect の成功では reset / replenish しない。新たな明示操作が改めて成功した場合は、その操作に対応する batch について新たに一度 reset できる。
- 復旧 send は自動 send として budget を消費しうる。自動 reconnect と再送を繰り返しても枠を回復しないため、3単位相当で自動 send を停止し、batch を保持する。上限による全体停止中に明示 `/reconnect` が成功したときは、上記の対象 batch に限る reset により、他の条件を満たせばその batch の復旧 send へ進む。他の送信は停止したままとし、Issue workflow では成功後も ack 保存確定まで停止を保つ。
- ADR 0088 / 0091 の旧判断では、TTY operator による独立した明示 resend は一操作一送信で、budget を reset / replenish しない。この規則は旧導線の履歴であり、本提案は別の公開 resend コマンドや残存する内部操作を定めない。`/reconnect` 成功時の reset と混同せず、将来別操作を設ける場合の契約は別途判断する。
- 実際の invocation と durable marker の原子性、marker 保存・commit 不明時の動作は ADR 0091 の未決事項のままである。reset の操作単位と batch との相関を process や保存の境界でどう確保するかは後続の実装設計であり、二重 reset を許してよいという意味ではない。

### identity と conductor への通知

- 復旧送信は元の logical batch ID、全 item ID・kind・membership・順序を保ち、新しい attempt として履歴に追加する。ID の付け替えで #855 の規則を迂回しない。operator-agent の ID は process をまたぐ安定性を含意しない。
- 元 batch と同一 request に、再接続後の復旧であること、再送であること、先行 attempt の結果を conductor が判断するために必要な情報を通知する。通知は batch member ではなく request の前置情報であり、全 member の一対一の coverage を変えない。再失敗しても通知を積み重ねず、元 batch と最新の復旧通知を送る。process restart の通知が必要な経路は ADR 0088 の通知要件も維持し、reconnect を process restart と偽らない。
- failed と unknown は区別して伝える。harness は provider の受理、conductor 内の部分実行や tool の副作用を推測しない。再接続通知を添えても、相手側の実行・副作用の一回性、重複排除や最終配信は保証しない。

### コマンド廃止と対象外の停止

- `/recovery` は `continue`、`list`、`show`、`held-show`、`clear`、`hide`、`discard` と `bootstrap assume-complete` / `bootstrap assume-incomplete` を含むコマンド群ごと廃止する。operator に batch や確認用の控えの直接管理を要求せず、代替の CLI / 管理 UI は設けない。以前の `continue` を残す案と `discard` を新設する案は撤回する。
- 専用の本文確認 CLI を廃止しても、recovery の本文を新しい通知・ログ・summary・UDS・UI に露出させない。既存の通常入力・session log 等の別経路は変更せず、0088 の将来の保存対象を現行の新たな表示許可と混同しない。本文を含む同一 batch の conductor への復旧 send は、上記の対象・条件に限る。
- size preflight 超過や送信前の不正参照はデータ側の不具合として通常の処理系復旧から分ける。対象の batch / item や隔離入力を保持し、本文なしで理由を通知して停止する。不正な参照を無検証で再送・通常 queue に戻さない。保持の範囲は導入済みの保存基盤に依存し、process-local の隔離入力は終了時に失われ得る。受理前の size rejection は未受理であり、producer handoff / ack の完了ではない。0088 の将来契約では GitHub pending と commit 済み worker outbox の source を未 ack で保持し、outbox commit 前の欠落窓は残る。size stop は send 前で budget に算入せず、reconnect ではデータを修復せず停止を解除しない。
- これらのデータの処置・解除は別議論とし、通常 message の gate bypass、自動 discard、内部 discard の許可・主体・実現は決めない。停止が永続する可能性を解決済みとはしない。処理系の budget 上限停止もデータ不具合とは区別し、自動 send を停止する。
- reconnect 成功だけで、interrupt 由来の保留・hold、無関係な dispatch / report / conversation hold、ack 待ち、size stop、未送信隔離、その他の gate を解除しない。ADR 0088 の recovery request に対する通常の集中 dispatch hold bypass は維持する。budget 上限停止では上記の対象 batch に限る復旧を認めるが、他の gate や interrupt 由来の hold は迂回しない。停止条件が復旧 send を妨げる場合は、接続成功と送信待機の理由を別々に示す。shutdown 開始後に新たな復旧 send を開始しない。

### Issue workflow の将来保証と依存

以下は ADR 0088 / 0091 と本提案が揃った場合の境界であり、現行 runtime に既に備わる保証ではない。operator-agent user batch の process 内保持とは別である。

| 保証・境界 | 依存と未導入時の限界 |
|---|---|
| restart 越しの保持・復旧 | 0088 の durable inbox、batch / item identity と membership、producer handoff、restart recovery が必要。現行の process-local queue / snapshot は終了後の復元を保証しない。 |
| send 成功後の後続再開 | Issue workflow は 0088 の delivery ack の保存確定を待つ。保存未確定中は再送・破棄せず ack-only retry。現行にこの durable ack はない。 |
| 保持と再取込防止 | 0088 の batch / 全 item の状態と producer item の再取込を防ぐ保存確定が必要。仮に別途 discard を認める場合も、batch / 全 item の破棄と再取込抑止の保存確定後に当該停止だけを解除し、ack や送達成功と混同しない。内部 discard の許可・主体・実現は未決。 |
| restart 越し budget | 0091 の保守的な計上・停止と batch に対応した保存が必要。本提案の明示 reconnect 成功時 reset の操作との相関・二重 reset 防止も必要。現行の process-local な計数だけでは restart 越しに保証できない。 |

0088 / 0091 の保証は電源断後の保持、最終配信、外部副作用の一回性を保証しない。工事の順序と process 内に限る先行 rollout の可否・範囲は後続 Issue の別判断とし、本 ADR は先行導入を約束しない。未導入の機構による保証を既に実現したと見なさない。

### 非 TTY Issue one-shot の自動復旧と終了

現行の Issue 非 TTY one-shot は失敗本文を確認できない旨を通知して error 終了し、process-local queue / snapshot は終了後に復元しない。0088 の将来契約は Issue の TTY / 非 TTY 入力を保存対象とするが、現行 runtime には未実装である。本提案は 0088 の TTY operator による recovery 管理導線を置き換え、別の管理 UI を設けない。

本提案では、非 TTY Issue one-shot も終了前に、適用条件を満たす自動 reconnect と、その成功後の復旧 send を残 budget 内で試みる。接続結果と send の結果は別に示す。budget 上限または自動復旧不能の条件に至った場合は、本文を表示せず結果と停止理由を通知し、error 終了する。手動 `/reconnect` や本文確認を要求しない。他の gate・hold、ack 待ち、interrupt との境界は迂回せず、shutdown 開始後に新たな復旧 send を開始しない。復旧や有限時間内の終了・成功を保証しない。

終了時に process-local の控えは失われ得る。durable 保持・restart 復旧は導入済みの基盤が保証する範囲に限り、未実装の 0088 / 0091 の保証を現行のものとはしない。operator-agent の EOF / 終了契約や保存範囲は Issue one-shot と同一視せず、この判断で一律に変更しない。

### 既存の判断と上部規則への影響

この ADR の採択前は以下を置き換え済みとしない。旧 ADR の本文と Status は提案中に変更しない。

| 対象 | 変更を提案する範囲 | 維持する範囲 |
|---|---|---|
| ADR 0072 Decision の send failure・recovery inbox / コマンド・operator-agent user input | 対象 batch の no-replay、reconnect / confirmation の二段操作と `/recovery` による確認・直接管理。snapshot 予約等の移行は後続設計 | single lease、workflow 固有の queue / hold、watch report の retry、本文の新たな露出を避ける境界。データ不具合と interrupt の処置・移行は別議論 |
| ADR 0074 Decision の最終項と Consequences の no-replay | 手動 resume 成功後も confirmation を残し失敗 input を再送しない部分 | close 一回、手動 resume、旧 resource の cleanup 未確認の警告 |
| ADR 0073 Decision の bootstrap 判断導線・`assume-incomplete` と失敗 input を再投入しない範囲 | 旧 `/recovery bootstrap assume-*` の公開判断コマンドを廃止し、判断経路の移行は別設計。確認済み `incomplete` の対象 batch 復旧では、新規 event に限らず復旧 request にも compiled prompt を添える | 旧 Store の `unknown` を推測せず、判断の保存まで停止する安全条件、保存済み判断の尊重、`complete` では prompt を追加しないこと |
| ADR 0088 §3 の size crash 境界、§4 の復旧・サイズ・状態要約、§5 の停止・容量、§6 の replay 例外、および TTY 管理導線 | 同一 process 内の reconnect 後復旧を追加し、自動再送禁止と上限停止後の TTY 明示 resend / discard、size stop 後の TTY discard 導線を部分置換。データの処置・解除は別議論 | 同一 batch / item、restart recovery、application commit、受理・producer handoff、delivery ack / ack-only retry、停止と他 gate / hold、discard 時の再取込防止。discard の許可・主体は未決 |
| ADR 0091「retry budget と3回の意味」・形式モデル対応 | 明示 reconnect 成功時に対象 batch の budget を一度 reset し復旧する例外。上限後の TTY operator による明示 resend / discard の選択導線を部分置換 | 保守的計上、3単位相当の自動停止目安、marker の未決境界。旧明示 resend の非 reset は歴史上の規則であり、残存操作を仮定しない |
| ADR 0096 Decision 第3段落 | reconnect と失敗 prompt 再送を局所モデルで扱わない旨との関係を後続の形式化で確認する | 現時点では局所モデルの対象外という記述と、marker・未送信隔離・watch ack の境界を変更しない。この記述を runtime の再送禁止と同一視しない |

`formal/lean/Ensemble/Flow/Spec.lean` の `NoAutomaticInputReplay` は、通常 failed 後の同一 input ID の再 dispatch 禁止と unknown 後の例外を変更する必要がある。`ObservationConsistent`、`BatchRecoveryObservationConsistent` と `Flow/BatchRecovery.lean` の source 条件、attempt 履歴、envelope、全 member coverage も新しい reconnect recovery の event / origin に対応させる必要がある。過去 failed を unknown に書き換えて既存 event の前提に合わせない。

`ReleaseIndependent` は reconnect **要求時**の attention 保持を定める。成功結果で対象 batch の復旧状態を進める規則とは区別し、無関係な hold 等の独立性は保つ。`ReconnectRestoresAvailability` は接続可能性の回復、`ReconnectResumes` は条件付き進行性であり、どちらも send 成功や副作用の一回性を示さない。具体的な event・property と証明は後続の形式化で決め、この ADR 自体は Lean を変更しない。

## Consequences

- operator は通常の対象 batch について明示 `/reconnect` 一操作で復旧送信へ進める。自動 reconnect 成功時も残 budget 内では送信を試みるが、別 gate や失敗による停止はありうる。再接続と send の観測を分けることで、接続成功を配信成功と誤認しにくくなる。
- 結果不明の送信や ack 前 crash の後は、前の provider 処理と復旧 send が重なる可能性がある。通知と ID は外部副作用の exactly-once、受信側の dedupe、最終配信を保証しない。ADR 0088 の application commit は電源断後の保持も保証しない。
- 実装には対象 batch と reconnect 操作・結果の相関、budget reset の重複防止、各 workflow の保持・表示・ack、通知とサイズ検査が必要である。旧確認用 snapshot の予約・容量待ちなど、廃止後の移行は後続設計の依存であり、永久停止の解消を保証しない。保存方式、wire schema、具体的な retry 間隔や表示形式も後続設計とする。既存契約の marker 保存失敗時の未決事項を解消済みとはしない。
- #1030 は `packages/core/src/conductor/transition-core/` の対象 TS 4ファイルを凍結中である。reducer の反映は解凍後に行う。上部は #1030 の照合基準であり、変更時期は同 Issue 側と調整する。#1055 は reconnect と attention の独立を現行決定の記録として扱い、将来意図として固定しない。
- Issue #1057 は proposed の内容確認までとし、採択は別途行う。採択時は旧 ADR の Status と ADR 索引を適切に更新し、runtime・Lean・現行挙動の正本は実装・形式化の時期に合わせて更新する。本提案の時点では旧 Status、Lean、runtime、利用者向け文書を変更しない。
