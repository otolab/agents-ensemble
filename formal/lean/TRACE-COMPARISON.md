# conductor 下部契約：有限 trace の再生とズレ

[Issue #899 の方針](https://github.com/otolab/agents-ensemble/issues/899#issuecomment-7332034767)に従い、期待する境界と TS の観測を、既存 `Packages` 下部契約が実際に計算できる射影と分けて記録する。対象契約に記述がないことは、Lean 言語で記述できないことを意味しない。この文書と fixture は契約の変更や新しい裁定ではない。

## 凍結と実行

- 凍結開始 commit は `266ff40a30b9e667baf3a7c6e3e961ff0050d66f`。対象は `packages/core/src/conductor/transition-core/` の reducer 2 本、`boundary-value.ts`、`index.ts` の4ファイル。実行層、照合基盤テスト、Lean 契約と adapter は凍結しない。意図を読み取る既存 reducer テストは凍結中に書き換えず、解凍後に扱う。guard はこの4ファイルだけを SHA-256 で照合する。
- #1030 の契約引き上げを一巡した後にオペレータが解凍を判断する。一巡で自動的に解凍されない。A / B の裁定は人が行い、凍結中に A と裁定された差は直さず #1030 に蓄積する。利用者への実害があるものだけ、オペレータに例外を諮る。
- `fixtures/conductor/traces.json` は初期状態・イベントと、凍結 commit の TS を実行して取り直した各段の完全な state と順序付き effects を持つ。snapshot は #956 の `encodeBoundaryValue` による tagged wire（undefined / 不在、-0、prototype、UTF-16 を保持）で保存する。これは実行時観測であり、単独では期待契約の根拠にならない。wire 復元後の参照同一性は保証しない。
- Lean oracle が読む初期状態・イベントと比較射影は従来の通常 JSON であり、TS snapshot の wire を Lean に渡すものではない。Lean 側では指定 fixture の JSON payload を opaque として扱う。wire 全域の往復や TS / Lean の全域同値をこの trace で検証したとはしない。#956 と [BRIDGE.md](BRIDGE.md) の C を参照。
- `Ensemble/Oracle/ConductorTrace.lean` は `stepConductor` / `stepInbox` を fixture ごとに初期状態から再生する。途中の TS 状態を注入せず、未対応 event を no-op にしない。未対応後の段は `unmapped`。inbox の item / batch ID は型引数だが、この oracle は `Nat` を選ぶ。`ids` は各 fixture に現れる比較対象の string ID → Nat の一対一表で、四つの ID 集合を含め同じ表を使う。これは当該 fixture の等値・非等値を保つための前提であり、実際の ID の一意性や一般的な TS / Lean 間の対応を証明しない。
- conductor は send lease の attempt / payload、reconnect lease の種類 / attempt、availability・attention attempt・started・shutdown mode・実行停止観測・共通 shutdown gate・inbox blocked と、`startSend` / `startReconnect` / `stopExecution` / `dispatched` / `send.result` / `reconnect.result` の局所射影を比較する。dispatched の source / events、result attempt・完了 / 非完了・不透明な failureClass も比較する。oracle wrapper は lastFailureClass を観測情報として別に保持・比較し、保証の根拠にしない。通常 JSON 射影では不在と undefined は null に縮約する。failed / unknown の分類は TS から確定できず、未接続のまま候補を表示する。
- inbox accept は pending acceptance / item の ID・payload、discarded ID、各 batch の member ID、および `persistInboxItem` action を比較する。非空 inbox 初期状態を明示する fixture は accept のみを再生し、初期状態の実到達・生成・保存は仮定しない。restore は従来どおり通知だけの射影であり、restore 後の tombstone / membership を同期しない。このため、同一 trace の restore 後の accept は `unmapped` とし、古い Lean state との比較結果を不一致と誤報しない。
- restart recovery は **単一 batch、hold なし、budget が3未満、他の stop gate なし、available / attention なし / shutdown なし**の fixture に限り、batch ID・notice と start action の attempt・notice を比較する。restored pending item、membership、status、budget、lease、reason、実送信は比較しない。射影外に action が出た場合は比較不能とする。

`packages/core` の Vitest と Lean 4.36.0 の実バイナリを用意し、リポジトリルートから実行する。通常の unit suite / CI には組み込まない。

```sh
CONDUCTOR_TRACE_REPORT=./conductor-trace-report.json \
  node packages/core/scripts/run-conductor-trace-baseline.mjs
```

現在 tree の TS・adapter・Lean を使う。runner は過去 tree の展開や歴史的 lock の照合、install / fetch を行わない。Lean の実バイナリが既定の `~/.elan/toolchains/leanprover--lean4---v4.36.0/bin` 以外にある場合は `CONDUCTOR_TRACE_LEAN_BIN` で bin directory を指定する。HOME / XDG / temp は作業 tree 内の一時領域に分離する。report の相対 path は起動元基準で、成功後に保存する。実行時は [開発時の安全手順](../../docs/development.md) に従う。

#899 の旧固定点は `64ebef70…` と統合 tree `1cbbd897…` に基づく。旧 tree を展開する runner と歴史的依存の照合は廃止したため、現在のコマンドでは旧固定点を再現しない。旧記録は #899 と当時の commit を参照する。

プロトコルの対応 domain は、conductor の `send.requested` / `send.started` / `send.result` / `session.shutdown` / `session.executionShutdownObserved` / ID 指定の `recovery.confirm` / `reconnect.requested` / `reconnect.result` / `agent.availability`、対応表付き fixture の `dispatchHold.set` / `dispatchHold.buffer` と後述の狭い `dispatch.schedule`、inbox の `inbox.accept` / `inbox.restore` / `inbox.batch.start`（`restartRecovery`）に限る。対応 event の oracle 出力は候補別射影を含む `calculated`、未対応は `unsupported`、その後の連続性喪失は `unmapped` とする。adapter は候補射影が異なる段を `unmapped` と報告するが、候補自体は後続に進める。理由文字列だけで `calculated` を `unmapped` に変更することは認めない。不正な status は出力破損であり、意味上の未接続ではない。conductor は `startSend` / `startReconnect` action と `dispatched` / `send.result` / `reconnect.result` observation、inbox は `persistInboxItem` / `startInboxBatchSend` action の型・ID・field を検査する。型が合う値の違いは `different` として扱う。この domain は adapter の範囲であり、下部契約一般の全域的な性質ではない。

【仮定・指定範囲の有限検査】非完了の TS result は failed / unknown のどちらとも確定せず、Lean oracle は受理時に両方の次状態を保持し、後続 event をそれぞれ適用する。未受理 result は分岐しない。各候補の ID・前段の親 ID・lastResult attempt / outcome・state / effect を出力し、親を辿って履歴を確認する。ID の位置や大小を意味上の対応に使わず、attempt は fixture の ID 表で対応させる。adapter は TS の result observation から最後に観測した attempt と完了 / 非完了を候補と比べ、分類そのものは推測しない。前段にあった候補に後継がない場合は意味差として報告し、存在しない親への参照は形式エラーにする。`candidateContinuity` は親に後継があるかだけを示し、候補分類の完全性や親子の結果保持の証明ではない。

候補の射影が共通で TS と一致し、直近結果が非完了の場合、機械出力の `comparisonScope` は「共通観測一致／結果分類未接続」、`resultClassification` は `unmapped`。候補と分類は各段に表示する。共通射影がない場合は該当段の射影を `unmapped` とし、後続も候補を進める。候補の完全性と親ごとの継続は fixture の独立試験で検査するが、任意 trace の健全性の証明ではない。

元の Vitest suite は `lake` が PATH にない場合だけ Lean 比較を理由付き skip するが、正規 script は Lean の欠落・skip を失敗とする。toolchain・build・起動の失敗も失敗にする。JSON 破損、source drift、fixture の ID 対応不備、Lean の出力形式違反もインフラ失敗。意味上の不一致・未接続は非失敗で全行を標準出力し、上記環境変数を使えば同じ JSON を保存する。`tsExpected` は TS と固定 snapshot、`comparison` は TS 射影と Lean 計算の**別々の比較**。`equal` / `different` は比較実行済み、`unsupported` は対象契約に対応遷移がない、`unmapped` は対応関係または連続性がない。Lean 不在時は `lean-unavailable` であり、一致とはしない。

`different`・`unsupported`・`unmapped` を広義の再現不一致として報告し、原因分類は別軸とする。新しい行は分類保留、理由と確認先を付ける。出力を保存し、下表と Issue に fixture ID・段、期待と出典、TS / Lean 値、前提、原因候補と確認先を記録する。新規 A/B は人の裁定前に修正しない。C / D も根拠が揃わなければ断定しない。凍結中は hash の更新だけで drift を消さない。解凍や例外には上記の判断が必要である。

## 固定点の観測と後続確認

TS の出典は `packages/core/src/conductor/transition-core/` の reducer と既存同名 test。利用者に説明できる現行 lifecycle は [`docs/conductor-dispatch-lifecycle.md`](../../docs/conductor-dispatch-lifecycle.md) の「現行 lifecycle の遷移」「停止・割り込み時の項目の所在」「待機・hold・上限の解除」「Transition core と実行層」。inbox の将来境界は [ADR 0088](../../docs/adr/0088-conductor-durable-inbox-recovery-contract.md) / [ADR 0091](../../docs/adr/0091-conductor-uncertain-send-retry-budget.md) と TS inbox core の局所設計であり、durable runtime の実装済み保証ではない。下部側の範囲と既知の分類は [BRIDGE.md](BRIDGE.md)。

【指定範囲の有限検査】#1045 固定点では TS snapshot 全29段が一致、Lean 射影は equal 9 / different 0 / unsupported 6 / unmapped 14。#1046 は非空初期 inbox に対する tombstone と batch membership の拒否・fresh 受理を各2段追加し、33/33 一致、Lean 側は 13 / 0 / 6 / 14 となった。equal の増加4は新規 fixture によるもので、旧29段の unmapped が解消されたわけではない。下表は既存29段について #1045 変更前の記録と、#1046 で追加した4段を併記する。値は有限ケースの観測であり、全域等価性・runtime 接続・環境進行性を意味しない。

| fixture / 段 | 期待する境界と出典 | 今回の TS 観測 | Lean 定義・再生状態、仮定、次の確認先 |
|---|---|---|---|
| `send-lease-and-rejected-second-send` 1–2 | single lease、lease 後の送信要求拒否。現行 lifecycle「send 開始」と core test | 最初は lease と `startSend`、次は追加 effect なし | `stepConductor` / `canDispatch`: equal。payload・ID の限定前提の下でのみ比較。後続は #900 の配線検証 |
| `send-blocked-by-initial-shutdown` 1 | shutdown 中に新規 lease を取得しない。現行 lifecycle「停止・割り込み時」 | 初期 shutdown で要求を拒否 | `stepConductor`: equal。ただし shutdown **遷移**ではなく初期 gate の確認 |
| `shutdown-after-lease-before-start` 1–4 | 発行済み lease / effect は shutdown で取り消さず、その後の matching start / result を受け付ける。現行 lifecycle「Transition core と実行層」 | 1 で lease、2 の signal 後も保持、3 で dispatched、4 で result / lease 解放 | 1 equal、2 unsupported、3–4 unmapped。変更前の契約は shutdown / start / result の入力を持たなかった。今回 start / result は追加したが、shutdown 段が未対応のため後続は連続比較できない。原因は保留 |
| `selection-shutdown-before-send` 1–3 | selection は開始ではない。shutdown が lease 前なら queue に残り後続要求を拒否。現行 lifecycle「選択から send 開始まで」 | scheduled 観測後、close 後も queue は残り、send 要求は effect なし | 1 unsupported、2–3 unmapped。`stepConductor` は selection / shutdown を持たず、後続の send を独立初期化して比較したとは扱わない。#900 の実行層と reservation 解放を確認。原因は保留 |
| `reconnect-success-and-failure` 1–4 | 明示 reconnect の結果で availability を変え、attention を解除しない。現行 lifecycle「reconnect」 | reconnect lease、成功で true、その後失敗で false。全段で既存 attention を維持 | 1 unsupported、2–4 unmapped。対象下部契約に reconnect 遷移なし。#900 で確認。原因は保留 |
| `dispatch-hold-set-release` 1–2 | hold は独立して明示操作で解除する。現行 lifecycle「待機・hold・上限の解除」 | hold true→false と `dispatchHoldChanged` | 1 unsupported、2 unmapped。対象契約に hold 遷移なし。#900 で確認。原因は保留 |
| `held-item-release-and-reselection` 1–4 | hold 中の対象を buffer し、解除後に再選択する。現行 lifecycle「待機・hold・上限の解除」 | worker event を buffer、解除後に `dispatch-hold` として selection。開始・配信は未観測 | 1 unsupported、2–4 unmapped。下部契約に hold / selection 遷移なし。#900 の実行層で確認。原因は保留 |
| `failure-and-stale-confirmation` 1–5 | send failure は attention を立て、ID 不一致 confirmation は解除せず一致時だけ解除。現行 lifecycle「send 結果」「利用者確認」 | 1 lease、2 dispatched、3 attention、4 維持、5 解除 | 1 equal、2 unsupported、3–5 unmapped。対象契約に started / result / confirmation 遷移なし。replay・外部送信の有無は証明しない。#900 で確認。原因は保留 |
| `inbox-accept-and-duplicate` 1–2 | 新規 item の保存要求後、同一 pending ID は重複拒否。inbox core test / ADR 0088 | 保存 action、次は effect なし | `stepInbox.accept`: equal。tombstone と batch membership は空。#956 の ID / JSON 境界、後続の inbox 契約検討を参照 |
| `inbox-tombstone-reject-and-fresh-accept` 1–2 | tombstone の ID を拒否し、別の fresh ID を受理する。#955 の B 裁定と inbox core test | 対象 ID で effect なし、fresh ID で保存 action | 非空初期 state を与えた `stepInbox.accept`: 2段とも equal。discard / 保存 / 復元の実行は含まない |
| `inbox-batch-member-reject-and-fresh-accept` 1–2 | pending / tombstone が空でも batch 内 ID を拒否し、別の fresh ID を受理する。TS `hasItemId` | member ID で effect なし、fresh ID で保存 action | 非空初期 state を与えた `stepInbox.accept`: 2段とも equal。この初期 state 自体の runtime 到達性は未確認 |
| `restore-and-restart-recovery` 1–2 | delivery-unknown batch に再開通知を保持し、restart recovery action に渡す。ADR 0088、inbox core test | restore 後に batch 保持、start action に notice | `stepInbox.restoreDeliveryUnknown` / `startRestartRecovery`: notice 射影のみ equal。上記の gate 前提、他フィールド・durable store は比較外。実行層の呼出・保存は #900 と durable inbox の後続で確認 |

上表の unsupported / unmapped は分類保留。局所契約への拡張をもって #900 に実行層の検証が完了したとは読み替えない。局所契約に event がない事実だけでは D（引き受け手不在）を導けない。`inbox.accept` の discard tombstone による重複拒否は [#955 の operator 裁定](https://github.com/otolab/agents-ensemble/issues/955#issuecomment-7306330534)で B と確定し、指定初期 state の有限 trace に反映した。batch membership 単独の拒否は別途 TS reducer を直接呼ぶ restore → accept の有限例でも観測したが、永続 snapshot や本番 producer からの到達性は未確認。詳細と C 候補は [BRIDGE.md](BRIDGE.md#inbox-の重複-id-判定--blean-契約側の見落とし) と [#1030](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7471959047) を参照。C の ID と `unknown` に関する未接続は #956 で追う。

## #1047 の照合結果と未対応

【指定範囲の有限検査・main 統合前の #1047】正規コマンド全体は成功し、29段の TS snapshot はすべて一致。Lean の限定射影は equal 13 / different 0 / unsupported 5 / unmapped 11。`failure-and-stale-confirmation` は5段とも共通射影 equal だが、3〜5段は「共通観測一致／結果分類未接続」で、attempt 1 の failed / unknown 両候補を stale / matching confirmation 後も親に沿って保持する。failureClass と lastFailureClass は観測として比較する。これらは結果分類の正しさ、unknown の回復、実行層、全域同値の検査ではない。

【指定範囲の有限検査・#1046 統合後】正規コマンドは6テスト成功、TS snapshot 33/33 一致、Lean の限定射影は equal 17 / different 0 / unsupported 5 / unmapped 11。#1047 の29段からの増加は #1046 の新規4段で、`inbox-tombstone-reject-and-fresh-accept` の1段目（tombstone 拒否）・2段目（fresh 受理）と `inbox-batch-member-reject-and-fresh-accept` の1段目（member 拒否）・2段目（fresh 受理）がそれぞれ equal。既存29段の比較 status は変化しない。#1046 の33段 13 / 0 / 6 / 14 との比較では、`failure-and-stale-confirmation` の2段目が unsupported → equal、3〜5段が unmapped → 共通観測 equal に変わるが、3〜5段の結果分類は未接続。これらは共通射影の範囲に限る。

是正前の途中計測も同じ数だったが、旧出力は failureClass と候補の attempt / 分類を比較・報告から落とし、プロトコル試験も失敗していたため、同じ範囲の成功とは言えない。旧 adapter は2段目で unsupported になり、新 adapter はそれ以降を新たに比較するため、旧 adapter が見ていた情報を一律に失ったとはしない。経緯は [途中報告](https://github.com/otolab/agents-ensemble/issues/1047#issuecomment-7472032754) と [conductor の訂正](https://github.com/otolab/agents-ensemble/issues/1047#issuecomment-7472209130)。

以下は今回の unsupported で、対象契約に対応する遷移を**まだ書いていない**段である。後続の unmapped は trace の連続性を失った段であり、別の仕分けとする。

| fixture | 段 | event |
|---|---:|---|
| `shutdown-after-lease-before-start` | 2 | `session.shutdown` |
| `selection-shutdown-before-send` | 1 | `dispatch.schedule` |
| `reconnect-success-and-failure` | 1 | `reconnect.requested` |
| `dispatch-hold-set-release` | 1 | `dispatchHold.set` |
| `held-item-release-and-reselection` | 1 | `dispatchHold.set` |

### 対象外と決めた段

対象外にする場合は人の承認が必要。

| fixture | 段 | event |
|---|---:|---|

## #1055：reconnect の変更前後

attention 維持と reconnect 自体が send action を返さない局所検査は、現行の決定との対応であり、将来の意図を固定しない。独立性の見直しは [#1057](https://github.com/otolab/agents-ensemble/issues/1057) で議論中である。詳細は [BRIDGE.md](BRIDGE.md#reconnect1055) を参照。

【指定範囲の有限検査】変更前 report `/tmp/issue-1055-before.json` と変更後 `/tmp/issue-1055-after.json` は同じ凍結4 TS・同じ33段で取得した。TS snapshot は両方 33/33。Lean の限定射影は **17 / 0 / 5 / 11 → 21 / 0 / 4 / 8**（equal / different / unsupported / unmapped）。増加した4段は既存 `reconnect-success-and-failure` のみで、他の29段の status は変わらない。

| 段 | 入力 | 前 → 後 | 比較した局所観測 |
|---:|---|---|---|
| 1 | 明示要求 a | unsupported → equal | reconnect lease と ID、start action、availability・attention 等 |
| 2 | a 成功 | unmapped → equal | lease 解放、availability true、attention、成功結果観測 |
| 3 | 明示要求 b | unmapped → equal | reconnect lease と ID、start action、直前の availability・attention |
| 4 | b 失敗 | unmapped → equal | lease 解放、availability false、attention、失敗結果観測 |

新しく比較する4段それぞれで、実装側の射影の availability を反転すると `different` になる人工検査を添えた。さらに要求段は lease attempt、結果段は結果観測の成否を差し替える負例も置いた。人工的な一致を作って比較器の感度を検査したもので、実際の一致を合格条件にしていない。固定 fixture に ID 対応2件だけを追加し、初期 state・event・固定 TS snapshot は変更していない。

【有限例】別の短い入力列で、明示失敗前後の availability 更新、明示成功後の別更新、新しい reconnect 中の古い結果、send／reconnect lease 中の外部更新と拒否を検査する。人工初期状態 `executionShutdownObserved = true` での拒否も検査する。この人工例の両段では shutdown gate 自体の値差し替えでも `different` を検出する。これら追加列の各段にも availability 値の差し替え負例を置く。TS の state・effect と Lean guard は別々に見る。入力は人工的に与えており runtime の反例ではない。report は要求受理／拒否、結果受理／matching lease 不在、外部更新の変化／不変を表示する。reconnect の pending queue は未モデル化であり、lease から pending 全体の保持を導かない。

【射影で落とす観測】固定 TS snapshot は完全な state・順序付き effect を wire で保持するが、比較射影は queue・pending reconnect・hold・retry・時計・token・数値 lease ID・通知・実行層を表さない。shutdown gate は `shutdownMode` の有無と `executionShutdownObserved` の OR であり、二つの理由・観測の違いは失う。従来は後者を初期・比較射影から落としていたため、[不足を記録](https://github.com/otolab/agents-ensemble/issues/1055#issuecomment-7474604150)したうえで、reconnect 要求の拒否条件を正しく比較できるよう射影を訂正した。これは照合器の入力不足であり、契約と実装の意味差ではない。shutdown の遷移や runtime 接続を追加したのではない。通常 JSON は不在と undefined を null にまとめ、payload の参照同一性を表さない。ID は fixture 内の一対一表に限る。send の failureClass・lastFailureClass・候補の親／attempt／三値は引き続き保持する。今回の send 共通射影・分類未接続、inbox の限定射影は変更していない。これらの区別は一致の根拠に含めない。

## #1071：hold の変更前後

【指定範囲の有限検査】変更前 `/tmp/issue-1071-before.json` と変更後 `/tmp/issue-1071-after.json` は凍結4 TS・既存33段を共有する。TS snapshot は **33/33 → 33/33**、Lean 射影の equal / different / unsupported / unmapped は **21 / 0 / 4 / 8 → 27 / 0 / 2 / 4**。ID・段ごとの比較で変化したのは次の6段だけ。追加 `hold-permission-stall` は別集計で **TS snapshot 3/3、Lean 3 / 0 / 0 / 0**。これらは局所観測の有限例であり、進行性・配送・全域同値を示さない。

| fixture / 段 | 前 → 後 | 入力、状態・effect の比較、領域と未接続 |
|---|---|---|
| `dispatch-hold-set-release` 1 | unsupported → equal | hold ON、queue / held 空。flag・所在・enabled 通知を比較。選択なし。 |
| 同 2 | unmapped → equal | hold OFF。flag・空の所在・released 通知と flushed 0 を比較。 |
| `held-item-release-and-reselection` 1 | unsupported → equal | hold ON、初期 queue に ID 1。flag・ID 1 の所在と通知を比較。選択なし。 |
| 同 2 | unmapped → equal | caller が別参照 ID 2 を含む queue を buffer に渡す。queue 空・held `[2]`・updated / 件数を比較。初期の ID 1 と ID 2 を同一視しない。driver の呼び順自体は未接続。 |
| 同 3 | unmapped → equal | hold OFF。held `[2]` は残り、released の held / flushed count 1 を比較。解除は消費・配送ではない。 |
| 同 4 | unmapped → equal | hold OFF・queue 空・held `[2]` worker・turn 0 / max 5・停止 gate なしという事前 D に入る。held `[2]` の保持、選択 action の ID・source・remaining・fromHeld と、scheduled observation の ID・source を別々に比較。開始・消費・配信は未接続。 |

追加 stall 3段は hold ON、worker と stall の buffer、hold ON のまま通常 queue の単独 stall を選択。worker は held に残り、選択結果と scheduled observation の stall ID を別々に比較する。単独 trigger stall の局所選択であり、他の通常 queue 競合・複数 stall や無限実行での配送を示さない。

【入力・領域・結果を分離】`holdRefs` は初期 queue / held と buffer 入力位置ごとの fixture ローカル Nat ID を指定し、adapter は TS object 参照と ID の一対一性と列長を検査する。同じ内容の別 object を別 ID とし、再生後の位置・選択で同じ参照を追う。Lean は状態を独立再生し、TS 中間状態や選択結果を注入しない。まず写像可能な非負安全整数 `maxTurns` と既知の種類を要求し、事前状態から [BRIDGE の D](BRIDGE.md#dispatch-hold-と狭い選択領域1071) または単独 stall 領域を判定し、その後に結果を比較する。範囲外の部分選択は理由付き `unsupported`、後続は `unmapped`。選択入力の数値を写せない場合や buffer 項目の種類をまだ写せない場合も理由付き `unsupported`。初期状態の項目・turn 数を写せない場合は初段から理由付き `unmapped`。領域内なのに Lean が unsupported、または TS の選択対象・順序・source・観測が異なる場合は `different` とし、結果の一部だけを見て領域外にはしない。通常 queue の hold 対象除去は driver の buffer 順序に依存し、selector 単体の保証ではない。

【負例】新規に比較する既存6段と追加3段それぞれで、TS 射影の hold flag を Lean 候補と反対にする単一値変異を加え `different` を検出する。さらに queue ID、buffer 後の held ID、解除後の held 有無、選択 action と scheduled observation の ID を別々に変え、同内容の異なる object に同一 ID を割り当てる表は拒否する。2件の held が事前 D に入る人工例で、選択 action を1件だけに変えると `different` になる。turn 上限到達・負の max の人工例は、選択結果でなく事前条件 / 写像不能により `unsupported` となることを確認する。負の初期 turn は最初から `unmapped`、未記述の buffer 項目はその段が `unsupported`、以降が `unmapped` になることも検査する。単一値変異は観測の網羅性を証明しない。意味上の一致自体はテスト合格条件にしない。

【射影で落とす観測】各項目の内容全体は ID / 種類 / trigger に縮約し、比較する state は hold、queue / held の ID 列、turn、既存 send / reconnect gate のみ。通知の reminder 時刻・interval・実行層・実 send・永続化、全 source / priority / byte 数・continuation・item 内容の変化は比較しない。固定 TS snapshot は state / effects の値を wire で比較するが、wire 間の参照同一性を保証せず、ID 対応も fixture と runtime object に限定される。shutdown と execution shutdown は OR、inbox gate は空か否かに縮約する。旧6段の入力・期待 snapshot は不変で、対応表だけを追加した。上部 `Eligible` と held の直接射影は意味上の未接続であり、driver の順序合成は中間の未接続である。いずれも C と分類せず、D・A / B や runtime 不具合とも断定しない。[#1030 の元の分類案](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7507083184)は[訂正](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7507524849)で撤回済み。ToBe 草案との差は [#1032](https://github.com/otolab/agents-ensemble/issues/1032#issuecomment-7507083631) に記録した。

## #1079：shutdown の変更前後

【指定範囲の有限検査】同じ凍結4ファイルと既存33段について、旧射影／旧契約の report `/tmp/issue-1079-before.json` は TS snapshot 33/33、equal / different / unsupported / unmapped **27 / 0 / 2 / 4**。新射影／新契約の report `/tmp/issue-1079-after.json` は TS snapshot 33/33、**33 / 0 / 0 / 0**。別集計の `hold-permission-stall` は前後とも TS 3/3、3 / 0 / 0 / 0。変化は下記6段だけで、既存27段と追加3段の status は変わらない。これは比較可能な局所射影の数であり、全域同値・分類・runtime 到達性ではない。

| fixture / 段 | 前 → 後 | 比較したもの |
|---|---|---|
| `shutdown-after-lease-before-start` 2 | unsupported → equal | mode `signal`、実行観測 false、gate、既発行 lease と空 effect |
| 同 3 | unmapped → equal | 停止後の matching start、started と dispatched の attempt / source / events |
| 同 4 | unmapped → equal | matching result、lease 解放、started と完了観測 |
| `selection-shutdown-before-send` 1 | unsupported → equal | 単独 operator の選択 action と scheduled observation、queue / held の参照 ID |
| 同 2 | unmapped → equal | mode `close`、観測 false、gate と queue 保持 |
| 同 3 | unmapped → equal | 停止 gate 下の send 要求、空 effect と queue 保持 |

【比較項目の増減】既存の `shutdown` OR gate は保持し、`shutdownMode`（null / close / exit / signal）と `executionShutdownObserved`、`stopExecution` effect を追加した。`selection-shutdown-before-send` は fixture の `holdRefs` だけを追加し、queue / held / hold / turn と、選択 action / scheduled 観測を新たに比較する。固定 TS snapshot・入力は変更していない。旧射影の比較項目を意図的に削除していないが、項目本文・参照の一般的な同一性など下記の射影外は残る。mode の不在と undefined は通常 JSON では null に畳む。

旧契約には二つの停止状態も停止入力もないため、新射影／旧契約で mode・観測・effect の計算を成立させることはできない。adapter と契約を一緒に広げた結果であり、その中間段階の数は測定していない。33段の旧・新の各状態と比較項目を上記のように分け、数の増加を契約変更だけの効果とはみなさない。

【選択領域】追加領域は hold OFF・held 空・queue が trigger の operator message 1件・shutdown / inbox gate が開いている事前状態で、非 idle、ASCII 本文（`operatorInput` 優先）、既定 byte 上限内、明示 byte 上限なしの入力に限る。ASCII 制約は fixture 射影の安全な限定で、一般の文字列の不適格を意味しない。本文・idle の適格性は項目入力から caller が下部へ渡し、byte option は event から判定する。選択済みの結果は入力にしない。2件目、held の別候補、idle、明示上限は領域外として `unsupported` を検査する。hold と gate による全般的な競合、一般の byte 上限、実行層の reservation は未接続。

【負例と区別】新しく比較する6段それぞれで、人工的に一致させた射影の availability を一つ反転すると `different` になる。さらに単独 operator 選択の action ID と scheduled observation ID、要求のみ・観測のみ・両方について mode / 観測 flag / `stopExecution` を別々に変えた負例を検査する。異 mode 再要求、要求→観測、観測→要求、再観測は人工入力列で Lean と TS を別々に再生し、再観測でも action が出るという現行局所決定を記録する。変異検査は観測の完全性や runtime 到達性を証明しない。意味上の未接続・差はテストの合格条件にしない。

【引き続き落とす観測】queue / held item の内容は種類・trigger・参照 ID と選択条件の限定的な判定に縮約する。通知の時計、queue 以外の実行層、provider、永続化、参照 ID の一般的対応、結果の failed / unknown 分類とその根拠は比較しない。開始履歴・待機終端・遅延観測も下部にはなく、上部 `StartFactPreserved` 等の成立とは区別する。

## 未カバー

他の初期値・ID・event の組合せ、hold 中の stall の一般的な競合や配送、stale reconnect の runtime 到達性、retry threshold・discard・ack、複数 batch と再 crash、TS production producer と reducer の配線は未検証。fixture は I/O、clock、queue / inbox 永続化、provider 側の受理・完了・副作用、実行層の event 順を再現しない。全域等価性、上部 Flow / #855 の性質、operator core は対象外。CI への組み込みは別途判断する。
