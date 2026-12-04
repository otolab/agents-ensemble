# ADR 0096: operator の局所コアと send 開始境界

- Status: accepted
- Date: 2026-12-03
- Related: [ADR 0092](0092-contract-based-three-layer-formalization.md), [ADR 0038](0038-operator-agent-conversation-report-hold.md), [ADR 0081](0081-operator-watch-pending-report-handoff.md), [ADR 0082](0082-operator-watch-acknowledgement-retry.md), [Issue #901](https://github.com/otolab/agents-ensemble/issues/901), [開始接続の設計](https://github.com/otolab/agents-ensemble/issues/1010#issuecomment-7372682715)

## Context

operator-agent は会話入力と監視 report を選択し、自身の model へ送る。別の Issue session の conductor とは UDS の制御と watch でやり取りする。operator 自身の model 用 `ConductorDispatchLifecycle` と、その Issue session の lifecycle / queue は別 instance である。同期判断と async / 保存の責務を区別しながら、既存の順序・停止・復元を維持する必要がある。

ack の 1 操作、conversation / report の hold gate、候補の順位選択は、それぞれ小さな同期判断として切り出せる。一方、commit・参照検査・保存・stop race・外部 send は複数の正本や非同期結果にまたがり、全 runner を 1 reducer にすると同じ state の二重所有や未知の結果の確定を招きうる。

operator の send 開始を lifecycle に結ぶにあたり、helper より前に marker を置く案と、helper 内で従来の callback・method・receiver を準備した後の call 直前に置く案を比較した。前者は変更箇所が少ないが、callback や method の取得失敗も marker 後になる。後者は境界を狭めるが、新 API と helper の結果処理の重複、および同期例外・Promise 順序の互換性検査が必要である。どちらも JavaScript call と本体到達を原子的にできない。

## Decision

ADR 0092 の下部契約の対象を、operator の ack / hold / selection の局所同期コアとする。選択は state を持たない関数であり、全体を一つの reducer と見なさない。queue、watch pool、runner、lifecycle が既存の各 state と effect 実行を所有し、必要な順序は実行層がつなぐ。共有 state や新しい event bus は設けない。

operator 専用の `operator.send.started` と `operator.send.startMarker` を用いる。committed batch の全 user / report occurrence を順序と invocation 内 position、source、local lease attempt、report の実 conductorAgentId と任意 reportId で射影する。既存 conductor の `ConductorSessionEvent` に偽装せず、effect は lifecycle から runner へ返して局所消費する。通常 conductor の event / API の意味は変えない。

operator 用 helper は従来どおり callback と method / receiver を準備した後に marker を記録し、捕捉した method を同じ receiver で一回呼ぶ。marker 自体の失敗では agent を呼ばず、先行 commit / user finish を巻き戻したとせず既存の未送信隔離と cleanup を試みる。getter 等の準備 failure や call / Promise rejection は従来の unknown 結果として扱う。reconnect は開始と成否を扱い、内部や失敗 prompt の自動再送をモデル化しない。

別 Issue session との契約は既存 UDS と watch の意味上の handoff であり、local start marker とは別である。queue 受理、選択、marker、実 send 開始、完了、watch report ack を区別し、ID の範囲と状態の正本を [lifecycle 正本](../conductor-dispatch-lifecycle.md) と [中間対応表](../../formal/lean/BRIDGE.md) に記す。上部 #855 の既存性質との対応・未接続を扱い、新しい合成命題や証明を設けない。

## Consequences

局所判断は TS / Lean の有限例で照合でき、queue の実参照、永続 freeze、clock、lock、I/O と外部結果を既存 owner に残せる。通常 conductor helper を変えない代わりに operator helper の reconnect 結果処理には重複があり、今後の変更時には両経路の同期と race 回帰が必要である。

marker と `agent.send` 本体到達は同一ではない。callable proxy / throw / process crash は marker 後にも起こり得るため、marker を #855 や既存 ADR の実 send 開始へ読み替えず、厳密な Flow 対応は未証明とする。provider の受理・完了、SDK 内部の各試行、cross-process の ID 相関、配送完了や exactly-once を保証しない。通常 start の duplicate effect 再生成や `abortUnsent` の開始 field guard の不在は変更しない。

marker 失敗時の cleanup は各処理の一回限りの best effort であり、cleanup failure / crash 下の無条件な保持・解放は保証しない。watch の保存 deadline と queue の再投入 deadline は別の時計で決まり、等値や片方の正本化を決めない。受理済み結果の観測と durable 操作の成否も区別する。

finite guard、局所定理、runtime の有限テストは、全入力・全 trace の TS / Lean 同値性、無限公平性、外部副作用や process 間配信を証明しない。この ADR は既存 accepted ADR や #855 の意味を supersede しない。
