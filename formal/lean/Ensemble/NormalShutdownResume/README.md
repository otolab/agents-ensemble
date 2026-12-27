# Ensemble の正常停止・次回再開

Ensemble の場の独立した外形と、限定された所有資源・席・記録の組、その配線を置く。
OperatorAgent の親を import・継承せず、既存の `Shutdown`（一 attempt）と
`SessionResume`（process crash）を正常停止全体と同一視しない。

## 何を示すか

- `Vocabulary.lean`／`Interface.lean`: 論理場、席、session、対象 send、個別資源、実記録、
  live と ghost の区別。停止受付後の登録・再始動を一律禁止せず、**完了時点**で所有する
  全資源が停止している必要がある。未attach worker は未所有で、停止済み process ではない。
  停止、flush 成否、実記録の読取、復元、再発行、対象付き終結を別に観測する。
- `Core/NormalShutdownResume.lean` と `Wiring.lean`: 資源・席・場の記録を別の子に置き、
  初期・全 constructor 一段・任意有限経路を同じ可視 event の独立親へ射影。`aligned_step`／
  `aligned_run` は席と場・会話・参照・live の対応を保つ。これは既存 Core の入口・配送全体の
  詳細化や実 harness への適合を意味しない。
- conductor の `success_live` は同一発行の起点と現 process の active send・live の一致を
  要し、同じ session・branch の live に入力と応答を反映する。`success_flush_resume` は
  成功後から flush までの live 非変更、flush 後から読取までの**当該鍵の記録非変更**と、
  実際の read・resume を条件に、flush 値と復元値の一致を導く。復元値の一致を仮定しない。
  停止や復元で `activeSend` は消え、論理 `Pending` は次 process の読取材料でない。
- `TwoRounds.lean` は同じ conductor の二回の実発行、Agent `PromptSpec` を伴う成功、live、
  個別 flush、全所有資源停止、残存記録の読取・復元を**一つの有限経路**として構成し、
  親への射影と保存定理の両巡の適用を示す。環境の実成功や停止・書込み・復元の必達ではない。
- `Workers.lean` は親の復元失敗・fallback 例に加え、部品 `Initial` から停止・再起動、
  worker 2 の記録読取・復元、worker 1 の失敗・fallback に至る子の実 Step と親への射影を
  示す。前者の局所 queue 観測は同じ process 内の例で、後者では再起動時に消去される。
  実 worker queue の内部規則や再起動後の台帳ではない。
- `Regression.lean` は未終結のまま停止し同値履歴を復元しても旧成功を受理できず新規発行が
  禁止される到達例、live 不在・不一致・異なる対象の返却、対象付き判明と汎用 resume、
  保存失敗での旧記録残存／欠落を示す。明示 unknown の返却は `unknown_returned` で終結・
  previous=failed、restart／reconnect／汎用 resume は未終結を消さない。
- `Observations.lean` は一 outcome の commit 前・前の損失・outbox commit 後・inbox commit 後、
  permission 記録と live resolver、tool pending と相関済み結果を区別。新台帳や供給機構ではない。
- `External.lean`: conductor に限定した `PromptSpec`・理想 `AgentSession`・`Storage.IO` と
  InputDelivery の対象位置付き `resumeResolved` の条件付き接点。`outcome_committed_retained`
  は一 outcome の抽象観測から既存 crash `SessionResume.CommittedOutcomeRetained` への
  射影であり、ADR 0088 の application commit 後の保持条件に限る。`shutdown_request_projection`
  は要求一段に限る既存 `Shutdown` view との整合で、全 attempt の射影ではない。

## 部品分担と配線の根拠

`Core.State` は場と phase、`Resources.State`、`Seat → Seats.State`、`Records.State` を
保持する。席は選択参照・局所状態・論理 pending／previous を所有し、記録部品は transcript
写像のみを所有する。親 `Data`／`Durable` の写しを子状態に保持しない。conductor の
pending／previous だけが親に見える。

`Core.Initial` は running、absent-or-running の資源、既存記録を許す記録初期条件、
conductor の `Seats.Initial`、全席の `Coherent` を要求する。worker の pending 不在や
会話・実記録の常時存在は要求しない。`Coherent` は席添字・場の一致と各 `Seats.Valid`
だけを外部述語として要求し、各 Step に埋め込まない。`initial_coherent`、
`coherent_step`、`view_aligned` と conductor 初期条件から親の初期対応を導く。

一席更新は `projection_update`／`locals_update`／`selected_update` と対象外不変、
conductor の pending／previous の射影で整理し、`view_update` がまとめる。全席 forget の
locals 全空と selected 不変も補題に切り出す。`Wiring.step` は `Coherent` と子の一段から
親の一段を、`Wiring.run` は `coherent_step` を伝播して同一 event 列を導く。

代表例の `Wiring.readRecord` は、席の `Seats.Step.read` から選択・席所有を反転し、
`Coherent` で席添字に結び、記録の `Records.read_value` から同じ会話の実記録と
記録部品不変を得て親 `Step.readRecord` を組む。席の read 単独は実記録を保証せず、
記録の read 単独は選択・席所有を保証しない。flush は席操作と記録の
`write_ok_effect`／`write_fail_effect`、成功は conductor 専用の `Seats.success_live`、
完了は `Resources.quiescent_no_running` を使う。局所成功の更新全体は `Seats.Step` の
反転で得る。read／resume の観測、資源停止、保存の成否はいずれも必達ではない。

`AntiRepack.lean` は親への代表元を作れる一方、worker の隠れた previous が異なる子が
同じ view を持ち、左逆が存在しないことを示す。親 Initial は資源 stopped を許すため
子 Initial と同値でもない。自己識別を壊した子では親 read が可能でも席部品 read が
成立しない例も示す。これは canonical な代表元からの全逆方向遷移の不可能性を主張しない。
合成の根拠は逆像の有無ではなく、上記の局所関係・法則を配線が使うことである。

## 接続条件と未接続

- Agent の応答・同一 call と対象付き終結の根拠の実供給、実 Pi／worker ACP の契約適合、
  実 provider ID と論理 session の対応、実媒体や個別保存の適合は示していない。conductor
  `PromptSpec` を worker ACP に適用しない。`session/new` は旧会話の復元成功ではない。
- 既存 `Shutdown` の全一 attempt 射影には、終結後も残る同じ attempt の実開始・判断・待機
  終端の観測が必要。ここで `conductorPending` は返却で消えるため、単独ではそれらを供給しない。
- `SessionResume` 側の条件付き outcome 射影は一件の観測の整合であり、場の子資源から実際の
  outbox／inbox 読取・相関を供給する配線、全 worker の回収、commit 前の欠落防止、電源断後の
  耐久性、最終通知配送は未接続。tool の外部副作用、permission の実 resolver 供給も未接続。
- InputDelivery の `HandoffsSafe` 全履歴、既存 recovery・hold・対象付き終結の根拠供給と、実際の
  再送／配送の完全な対応は未接続。unknown や記録値の一致を一律の再送許可／禁止に変えない。
- 個別保存の成功と実残存は別で、未成功保存や他書込みの結果に一括原子性を仮定しない。
  停止必達、結果返却、通知配送、全 watch scheduler や副作用の全面復旧は保証しない。
- GitHub 上の #1330 は CLOSED だが、この固定 worktree の未統合部分を完成 AgentModule と
  して扱わない。製品・下部・中間、既存契約や別 Issue の完了は示さない。

`Checks.lean` は対象定理の公理確認を行う。build と有限例は Lean モデル内の結果であり、
実 runtime や媒体の適合を示さない。
