# ADR 0107: 自律ターン上限の計上と非 TUI の graceful down

- Status: accepted
- Date: 2026-12-18
- Related: [Issue #1275](https://github.com/otolab/agents-ensemble/issues/1275), [採用計画](https://github.com/otolab/agents-ensemble/issues/1275#issuecomment-7832162732), [ADR 0008](0008-human-dialogue-open-questions.md), [ADR 0098](0098-reconnect-batch-recovery.md), [ADR 0104](0104-serial-conversation-turns.md)

## Context

`maxTurns` はオペレータの介入なしに conductor が判断を進める区切りである。送信結果を伴わない計上では、失敗や復旧試行も自律判断として数えてしまう。また、非 TUI では上限到達後に次の入力を待ち続けず終了する必要があるが、進行中 worker に副作用や permission 待ちがありうる。

この判断は ADR 0008 の自律ターン上限・入力待ちのうち、計上の境界と**非 TUI の上限到達後**を具体化・一部変更する。TUI の待機・再開や人間対話一般を置き換えない。ADR 0098 の復旧条件と retry budget は変更しない。

以下は合意した設計判断であり、記録時点の runtime で実装済みという意味ではない。実装状況と受け入れ条件は Issue を参照する。

## Decision

### 計上

一つの Agent prompt 全体の正常完了を自律応答なら 1 とする。Pi のイベント数、接続操作や個々の retry はターンではない。直列 send と既存 lease により対象を相関し、計上のためだけの重複排除台帳は設けない。復旧送信は既存の安全条件と budget に従い、先行結果不明を未実行とみなさない。

| 対象・観測 | 自律ターンの更新 |
|---|---|
| 初期メッセージなしの bootstrap が正常完了 | 1 加算。`maxTurns = 1` なら上限に達する |
| 明示 operator 入力を含む応答、他のイベントとの混在を含む | backend invocation の確認時に 0 に戻し、その応答は成功・失敗にかかわらず加算しない |
| 自律 batch の正常完了 | 1 加算。復旧送信の正常完了も対象 |
| error、unknown、cancelled、not-invoked、shutdown で待機を終えた後の遅着 | 加算しない。not-invoked の operator 入力は reset しない |
| reconnect 操作、および reconnect / recovery.report だけの制御通知 | 加算しない |

reset は応答成功とは別である。queue 受付、lease 取得、送信準備や呼出し直前の marker は、それだけで backend invocation の確認ではない。invocation 自体が不明な場合に reset の根拠があるとはみなさない。明示 operator メッセージを含む初回応答も加算しない。初期入力が別 queue に置かれる経路では、初回 bootstrap とその後の operator 応答の実際の包含関係を区別し、入力が未配送なのに配送済みとは扱わない。

### 上限からの移行

CLI `issue` と `run` は実際に TUI を使っているかを session に渡す。有限上限に達した非 TUI は、次の業務や入力を待たず graceful down に移行する。TUI と既存の上限既定値は変えない。one-shot も既定で無制限になりうる。

移行を境界として通常 dispatch、新しい業務指示、残 queue の開始、新規 attach を止める。開始済み attach / init は通常業務へ進ませず期限内に収束させる。init 後に停止 prompt を送ることは必須としない。idle / sleeping worker を停止文のために起動せず、新しい停止 prompt も送らない。

移行時点で ACP にエスカレーション済みの pending と inbox 内の要求、および後着要求はすべて deny する。拒否 option がない場合の ACP `cancelled` も否決である。通常稼働時の permission 判断と worker 内の自動許可は変えない。すでに決定された allow や実行済み副作用は撤回できない。

進行中の**業務ラウンド**には停止文章を preempt で送る。既存方式は旧 prompt を cancel し、その終結後に別 prompt を送る方式であり、実行中の応答への steering ではない。文面は新規業務を始めず現状・未完了事項を報告して終えるよう求めるが、Agent が従うことや片付けを完了することは保証しない。

停止操作は全 worker 並列、移行時から共通 60 秒とし、旧 prompt の終了と停止 prompt の応答を合わせて待つ。worker ごと・段階ごとには延長せず、公開設定は新設しない。検証では期限を差し替えられるようにする。期限超過時は停止未確認を明示して既存 force teardown に進む。EOF / SIGTERM / SIGKILL に要する時間は別であり、CLI 全体が 60 秒以内に終了する保証ではない。通常終了全体は変更しない。

### 確認と表示

停止対象ごとに、要求受付、旧 prompt の終結、停止 prompt の送信とその terminal 結果を区別する。`preempted`、queue 受付、cancel 返却、`waitForIdle()` 一回は停止応答の確認ではない。期限、送信失敗、応答未観測や失敗を未確認として扱い、遅着で確定済みの判断を成功に書き換えない。停止応答の観測と process / 接続の終了確認は別である。

上限による停止確認済みは終了コード 0、未確認は 2。0 は Issue の解決、全入力の配送、外部副作用の完了を意味しない。graceful down 開始後の operator 入力は明示的に拒否し、通常稼働に復帰しない。開始前に受理済みの未配送入力は黙って捨てず、所在・件数・未配送を示す。queued / held / retained も実際の所在と保存状態を区別し、未確認の保存を保証しない。警告に入力本文、permission 入力、停止応答本文を載せない。

停止 prompt の reject / cancelled、送信できなかった場合、応答が unknown または期限後の場合は確認済みとしない。それ以外の terminal 種別と process / 接続の終了観測を、終了コードの確認条件にどう結びつけるかは別途整理する。受付や応答観測だけから process 終了を導かない。

### モデルと caller の適用条件

- **上部:** `formal/lean/Ensemble/Flow/AgentBoundary.lean` の `PromptSucceeded` は prompt の resolve と今回最終応答の正常 stop を区別し、イベント回数では数えないための参照である。Pi がこの契約を満たす証明や、TS の status との同一性はない。`Ensemble/Shutdown/Interface.lean` は通常 shutdown の一 attempt と遅着の区別であり、今回の permission、worker、deadline、process 終了を定めない。今回これらの上部を変更せず、新たな上部も設けない。
- **下部:** `formal/lean/Packages/core/src/conductor/transition-core/formal/Send.lean` の `turnsAfterBatch` は全要素が reconnect / recoveryReport のとき維持、operator を含むと 0、それ以外は +1 とする算術であり、結果の成否・invocation を入力に持たない。空 batch も `all` により維持される。`turnsAfterSend` は operator 以外を +1 し、制御通知を特別扱いしない。bootstrap と制御通知に前者・後者を無条件に流用しない。
- **caller:** operator batch の算術は invocation が確認されたときに適用し、他の非免除 batch の算術は対象 prompt の正常完了が確認されたときだけ適用する。bootstrap は別途上表に従う。unknown、cancelled、not-invoked と shutdown 後の遅着から +1 を作らない。既存算術と免除自体は変えない。
- **未接続:** 上部の成功と backend の結果分類・相関、下部算術への caller の適用条件、非同期の reset / 結果順、graceful down と timeout、実際の permission / worker / UDS / process は Lean の置き換えや runtime 適合として証明されていない。下部の算術を適切な条件で使うには caller に責務が残る。今回の目的には対応表と検証で差を明示する方が小さく、算術のモデルを拡張して非同期全体を証明することや、再開後に再び上限へ達する全体契約は対象としない。

## Consequences

失敗試行は自律判断の上限を消費しない一方、retry budget は独立して保守的に機能する。非 TUI は許可待ちを放置しないが、停止文章が配達・実行される保証や副作用の一回性は得られない。移行と permission 到着、入力受付、attach、旧 prompt と停止 prompt、期限・遅着の競合を実装で扱う必要がある。

次の実装周では契約を固定し、driver の正常・失敗・復旧・operator 混在・遅着、session/runtime の permission 競合・既決 allow・attach / queue・cancel 不応答・停止 prompt 自身の permission・期限、CLI 全プロセスの終了・UDS 境界・socket cleanup・TUI 非退行をそれぞれ検証する。Lean の結果、実装との静的対応、実行試験の根拠を混同しない。
