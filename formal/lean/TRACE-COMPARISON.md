# conductor 下部契約：有限 trace の再生とズレ

**#1238 移行中:** 以下の過去の比較件数と attention / confirmation の射影は現行の一致を示さない。固定下部の基点は `d9dd044626654e0b6f85aa8cf69b6c2b8926db7b`。manifest は元の TS 凍結開始 commit を履歴として残し、現作業ツリーの reducer 4ファイルと adapter 3ファイルの hash を別途 pin する。固定下部・ADR の差分はなく、hash の一致は Lean / TS の振る舞いの一致を意味しない。

【#1238 比較の途中結果と限界】正規 runner は21テスト成功。移行済み fixture 106段の局所射影は equal 94 / different 0 / unsupported 4 / unmapped 8。一方、保存された**旧 TS snapshot は106段すべて different** で、期待値の移行・原因分類は未完了。snapshot を取り直して一致を作ってはいない。旧 fixture の confirmation 入力は reconnect 入力へ変更しており、同じ段の旧 snapshot を新しい動作の仕様とは扱えない。equal は確認済みの production 全体の正しさを意味せず、旧 snapshot の差が全て契約移行によるとも断定しない。

比較の入力は同一 fixture の初期状態・イベントで、期待側は固定 Lean 下部を独立に実行し、TS 側は現行 reducer の結果を別に射影する。TS の旧 snapshot は別軸の履歴観測で、期待契約の独立した根拠ではない。fixture の reconnect 変更、結果分類と effect 順序の対応、hold の未対応明示、旧 budget の scoped ledger 初期化を行った。

`budget-multiple-gates-pending-discard` の初期 active attempt は generation を記録していない。固定 Lean の `Attempt.generation` は旧 snapshot で `none`、一方 TS adapter は `generation: 0` を補って空 ledger の既定値 0 と一致させる。これは仮定であり、旧 attempt が現在世代である証拠ではない。製品の `generation` は adapter 専用ではない。空 ledger の未登録値 0 を初期値として使い、normal batch の選択で対象世代を進め、send 開始時の世代を invocation・reconnect・matching interrupt と照合する。`inbox-budget-migration.test.ts` は normal の選択後世代 1、stale 世代拒否、matching の計上除外と保持を検査するが、これらは旧 snapshot の active attempt に 0 を補う根拠ではない。固定 Lean adapter はその attempt の invoked（3段）を unsupported、後続を unmapped とする。`budget-ack-clear-reasons` の5段も同じ制約で unsupported。固定 adapter の初期化で generation を指定できず、元の初期 active attempt → invocation → discard の同一 trace はそのまま比較できない。比較可能な別段へ移した budget 変異検査は、その区別を置き換えた証拠ではない。hold buffer の2箇所も unsupported で、後続は unmapped。

旧 snapshot 差の代表例は、`send-lease-and-rejected-second-send` 1段では `agentAvailable` と confirmation field の除去、`agentStatus` と ledger の追加という shape の差。`failure-and-stale-reconnect` 5段は旧 matching confirmation の snapshot が空 effect だが、変更後の入力は reconnect 要求で `startReconnect` が出るため、異なる操作の比較。`budget-threshold-prefix-and-resend` 3段は旧 snapshot の dispatched のみと異なり、現 TS は threshold 到達時に retryExhausted gate と notify も出す意味差で、固定 Lean `.invoked` の charge / notice と対応する。局所一致を超える影響や他の差の分類は別途確認する。テストの固定 snapshot 検査は行数のみを検査し、意味差は report に出す設計。mutation と protocol の負例は検出感度を検査するが、21 pass は 106段の一致を assert しない。generation の妥当性と失った区別、旧 snapshot との差の分類は残件であり、件数だけで完了としない。

[Issue #899 の方針](https://github.com/otolab/agents-ensemble/issues/899#issuecomment-7332034767)に従い、期待する境界と TS の観測を、既存 `Packages` 下部契約が実際に計算できる射影と分けて記録する。対象契約に記述がないことは、Lean 言語で記述できないことを意味しない。この文書と fixture は契約の変更や新しい裁定ではない。

## 凍結と実行

- 凍結開始 commit は `266ff40a30b9e667baf3a7c6e3e961ff0050d66f`。対象は `packages/core/src/conductor/transition-core/` の reducer 2 本、`boundary-value.ts`、`index.ts` の4ファイル。実行層、照合基盤テスト、Lean 契約と adapter は凍結しない。意図を読み取る既存 reducer テストは凍結中に書き換えず、解凍後に扱う。guard はこの4ファイルだけを SHA-256 で照合する。
- #1030 の契約引き上げを一巡した後にオペレータが解凍を判断する。一巡で自動的に解凍されない。A / B の裁定は人が行い、凍結中に A と裁定された差は直さず #1030 に蓄積する。利用者への実害があるものだけ、オペレータに例外を諮る。
- `fixtures/conductor/traces.json` は初期状態・イベントと、凍結 commit の TS を実行して取り直した各段の完全な state と順序付き effects を持つ。snapshot は #956 の `encodeBoundaryValue` による tagged wire（undefined / 不在、-0、prototype、UTF-16 を保持）で保存する。これは実行時観測であり、単独では期待契約の根拠にならない。wire 復元後の参照同一性は保証しない。
- Lean oracle が読む初期状態・イベントと比較射影は従来の通常 JSON であり、TS snapshot の wire を Lean に渡すものではない。Lean 側では指定 fixture の JSON payload を opaque として扱う。wire 全域の往復や TS / Lean の全域同値をこの trace で検証したとはしない。#956 と [BRIDGE.md](BRIDGE.md) の C を参照。
- `Ensemble/Oracle/ConductorTrace.lean` は `stepConductor`、notice 構築の局所 helper、#1105 の `InboxBudget.step` を fixture ごとに初期状態から再生する。途中の TS 状態を注入せず、未対応 event を no-op にしない。未対応後の段は `unmapped`。oracle は `Nat` を選び、attempt / item / batch は型別 lookup を経て共通の `ids` 表を参照する。hold の object 参照は別表。定義域、同一 owner、restore、UTF-16、Lean 直呼び、Nat 消去後の限界は [BRIDGE の対応条件](BRIDGE.md#fixture-id-の対応と条件1152) を参照。これは実際の ID の生成時 freshness や任意 trace の対応を証明しない。
- 【#1152 の有限検査】既存 fixture の wire は変更せず、同種の一致・不一致、同文字列の異種、非 ASCII、restore、stale attempt、欠落・表の衝突・不正文字と hold 参照を試験する。型取り違えは `pnpm exec tsc --noEmit --module esnext --moduleResolution bundler --target es2022 --skipLibCheck --strict --types node packages/core/test/conductor-trace/trace-replay.test.ts packages/core/test/conductor-trace/trace-identities.typecheck.ts` で検査する。Lean 側の条件付き等値定理はモデル内の証明である。これらは実 runtime の freshness・restart・全履歴の証明ではない。
- 現在の `stepConductor` は inbox budget helper を内側で呼び、accept / payload / notice も同じ state で受け渡す。既存の inboxBudget fixture は引き続き helper を直接再生し、外側 lease を含む合成 trace ではない。別の `ComposedInboxExample.lean` と Vitest は restore → recovery start → invoked → unknown → blocked normal send の5段の有限射影を TS / Lean で比較する。
- conductor mode は初期 gate の中身を要求せず、従来どおり配列の空 / 非空だけを保持する。具体的な batch ID や理由を仮定しない。下部の共通実装にその射影を渡して gate 判定を再生し、この mode は inbox event を対応させないためその値を途中で更新しない。正規 `stepConductor` は実際の inbox state の gate 列から判定する。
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

プロトコルの対応 domain は、conductor の `send.requested` / `send.started` / `send.result` / `session.shutdown` / `session.executionShutdownObserved` / ID 指定の `recovery.confirm` / `reconnect.requested` / `reconnect.result` / `agent.availability`、対応表付き fixture の `dispatchHold.set` / `dispatchHold.buffer` と後述の狭い `dispatch.schedule`、従来の inbox 射影の `inbox.accept` / `inbox.restore` / `inbox.batch.start`（`restartRecovery`）と、#1105 の別 mode の10 inbox 入力に限る。対応 event の oracle 出力は候補別射影を含む `calculated`、未対応は `unsupported`、その後の連続性喪失は `unmapped` とする。adapter は候補射影が異なる段を `unmapped` と報告するが、候補自体は後続に進める。理由文字列だけで `calculated` を `unmapped` に変更することは認めない。不正な status は出力破損であり、意味上の未接続ではない。conductor は `startSend` / `startReconnect` action と `dispatched` / `send.result` / `reconnect.result` observation、inbox は `persistInboxItem` / `startInboxBatchSend` action の型・ID・field を検査する。型が合う値の違いは `different` として扱う。この domain は adapter の範囲であり、下部契約一般の全域的な性質ではない。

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
| `inbox-accept-and-duplicate` 1–2 | 新規 item の保存要求後、同一 pending ID は重複拒否。inbox core test / ADR 0088 | 保存 action、次は effect なし | `stepConductor` の inbox accept: equal。tombstone と batch membership は空。#956 の ID / JSON 境界、後続の inbox 契約検討を参照 |
| `inbox-tombstone-reject-and-fresh-accept` 1–2 | tombstone の ID を拒否し、別の fresh ID を受理する。#955 の B 裁定と inbox core test | 対象 ID で effect なし、fresh ID で保存 action | 非空初期 state を与えた `stepConductor` の inbox accept: 2段とも equal。discard / 保存 / 復元の実行は含まない |
| `inbox-batch-member-reject-and-fresh-accept` 1–2 | pending / tombstone が空でも batch 内 ID を拒否し、別の fresh ID を受理する。TS `hasItemId` | member ID で effect なし、fresh ID で保存 action | 非空初期 state を与えた `stepConductor` の inbox accept: 2段とも equal。この初期 state 自体の runtime 到達性は未確認 |
| `restore-and-restart-recovery` 1–2 | delivery-unknown batch に再開通知を保持し、restart recovery action に渡す。ADR 0088、inbox core test | restore 後に batch 保持、start action に notice | `recoveryStartCandidate`: notice 構築射影のみ equal。上記の gate 前提、他フィールド・durable store は比較外。実行層の呼出・保存は #900 と durable inbox の後続で確認 |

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
| 該当 fixture なし | — | `tick` の dispatch hold reminder の時刻と通知のみ。[#1030 のオペレータ承認](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7510787627) |

これは入力全体の除外ではない。時刻保持と `heldEventCount` の入力検証には承認を広げない。除外部分の通知時機・回数は下部契約で検査しない。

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

## 解凍に向けた残りの見取り図（#1094）

[19入力の調査と根拠](https://github.com/otolab/agents-ensemble/issues/1094#issuecomment-7514555254)では、ADR 0098 / 0099 の提案について、入力の部分ごとに遷移変更の見込み・前提としての依存・関係を確認できない部分を分けた。両 ADR は proposed であり、実装箇所の確定や現行 runtime の保証ではない。

- 順序7後半の #1105 は既存の retry budget / inbox gate を扱う。#1093 の上部は将来契約で、0098 の reset と 0099 の変更は対象外。局所契約がある入力の未対応部分全体まで順序7に割り当てたわけではない。
- 一般選択・保持と send の境界、interrupt の batch 順序、reconnect 復旧と loop、bootstrap には、順序1〜7と別に引き受け先を決める部分がある。上部にない規則は先に薄く書く案であり、特に既存上部は interrupt 中断と batch 間順序、failed 後の reconnect 復旧を直接表さない。提案と現行上部の変更時期は #1030 で調整する。
- `tick` の reminder の時刻と通知だけは承認済み対象外。`heldEventCount` の入力検証は未承認の対象外候補で、除外すると不正 count の拒否を検査しない。`cursorBootstrap.*` 3入力は対象外にせず保留する。
- 詳細には 19入力の根拠、一般の `dispatch.schedule` 等の残り、順序案と接続の限界を記載した。新しい担当・対象外・解凍の判断はこれらの記録だけでは確定しない。

## reducer の入力イベントの仕分け（#1085）

### 読み方と残りの範囲

- 母集団は `ConductorCoreEvent` の **44種**。conductor 固有32種と、その union に内包される inbox 12種であり、inbox を二重に数えない。入力の種類の網羅であって、状態・分岐・意味の網羅ではない。
- 下表では **17種に下部契約の局所的な記述があり、残る27種には対応遷移を確認できなかった**。17種も各行の「入った部分」に限る。残りは「まだ」であり、対象外の決定ではない。特に `dispatch.schedule`、`inbox.restore`、`inbox.batch.start` をイベント全体の完了と数えない。対応の有無は静的な読解であり、契約の妥当性、実装との同値、上部との接続を示さない。
- 順序7の既定範囲は **retry budget と inbox の gate**。下表の「7」はその部分に直接関わる10入力を示し、各入力のすべてを引き受けると決めたものではない。`dispatch.schedule` と `send.requested` は inbox gate を消費するため関連するが、残りを7が引き受けるかは未確定（「7?」）。inbox の選択・復元・ack・discard などにも gate / budget 以外の意味があり、その部分の担当は未確定。
- 「外」は、親 #1030 の決定した順序1〜7と完了済み子 Issue の記述に、**その未対応部分の担当を確認できない**ことを示す。順序5の hold と関係する reminder や permission、順序3の send と関係する abort も、関係があるだけでは担当済みとはしない。表中の「外」と各部分対応行の残りが、次に範囲を決めるための地図である。
- 対象外候補は後述するが、いずれも人の承認前の「まだ」。対象外候補がない部分も含め、残りを契約へ入れる作業、差の分類と裁定は #1085 では行わない。

### 根拠と照らす先

【実装と下部の静的対応】TS は [`conductor-transition-core.ts`](../../packages/core/src/conductor/transition-core/conductor-transition-core.ts) の `ConductorCoreEvent` / `stepConductorCore` と [`conductor-inbox-transition-core.ts`](../../packages/core/src/conductor/transition-core/conductor-inbox-transition-core.ts) の `ConductorInboxCoreEvent` / `stepConductorInboxCore`。下部は [`Contract.lean`](Packages/core/src/conductor/transition-core/Contract.lean) の `stepOperatorMarker`、[`formal/Send.lean`](Packages/core/src/conductor/transition-core/formal/Send.lean) の `stepConductor`、[`formal/Hold.lean`](Packages/core/src/conductor/transition-core/formal/Hold.lean) の helper を読む。各行の `入` はこの下部に記述された局所部分、`まだ` はその外に残る部分を示す。後者には下部にまだ記述のない遷移と、実行層・上部への接続が未検証の部分の両方を具体的に記す。未検証の実行層をすべて下部契約に入れるべきだという意味ではない。既存の [`BRIDGE.md`](BRIDGE.md) は接続と制限の根拠であり、表はこれを置き換えない。

上部欄は**照らす候補**であり、下部がその性質を満たすという主張ではない。`S` は調査時点の `Flow/Spec.lean`（旧 Flow の性質の入口。いまは [`Flow/Properties.lean`](Ensemble/Flow/Properties.lean) と [`Flow/BatchRecovery.lean`](Ensemble/Flow/BatchRecovery.lean)）、`H` は [`Ensemble/Shutdown/Interface.lean`](Ensemble/Shutdown/Interface.lean)、`R` は [`Ensemble/SessionResume/Interface.lean`](Ensemble/SessionResume/Interface.lean)、`A88` は [ADR 0088](../../docs/adr/0088-conductor-durable-inbox-recovery-contract.md)、`A91` は [ADR 0091](../../docs/adr/0091-conductor-uncertain-send-retry-budget.md) を指す。ADR の durable inbox / retry は将来契約で、runtime 実装済みを意味しない。A88 の retry 回数は A91 により部分 supersede されている。`なし` は、この5つと `BRIDGE.md`、親 #1030 の順序表を確認した範囲で当該部分に直接照らせる規則を確認できなかったことを意味し、全上部に規則がないという断定ではない。関連はあっても具体的な規則との対応を確認できないときもその旨を記す。

出力は入力ごとの補助情報として、特に判断材料になる action / observation を挙げる。`A:` は action、`O:` は observation、`—` はその入力で effect がないことを示す。出力が条件付きであることや、実行層で実際に実行・観測されることは別問題。出力全体の独立した網羅表ではなく、同名の `send.result` なども入力とは別に数える。

表中の S `ObservationConsistent` と S `NoAutomaticInputReplay` は調査時点の候補であり、後に削除した旧規則の歴史的な記録である。現在の候補は reconnect / interrupt が [`DispatchRecovery/Interface.lean`](Ensemble/DispatchRecovery/Interface.lean)、項目の受理・破棄・watch report 再投入と attempt 完了記録が [`Flow/ItemObservations.lean`](Ensemble/Flow/ItemObservations.lean)。後者は旧 dispatch 節や包括枠を復活させず、batch 破棄・保存・interrupt 順序も扱わない。各候補は状態・観測・ID の射影や実行層との接続を示さない。詳細は [BRIDGE.md](BRIDGE.md#conductor-transition-core) を参照。

順序欄の `2`〜`6` は親の順序との対応、`7` は上記の gate / budget 部分、`7?` は関連するが担当未確定、`外` は上記の意味での空白。複数の記号は部分ごとに異なる対応を持つことを示す。順序1は凍結と固定点であり、個々の遷移の契約化ではない。

### conductor 固有の入力（32種）

この表は #1094 時点の仕分けである。#1119 で一般選択や queue 等を下部に追加した範囲と残りは [現行の停止と解除](BRIDGE.md#現行の停止と解除-1119) を参照する。既存 trace adapter の比較範囲は変更していない。

| 入力 | 入った部分／まだ残る部分と主要出力 | 照らす先 | 順序 |
|---|---|---|---|
| `queue.arrival` | まだ: waiter との一致、queue 格納と `O: accepted`。inbox accept とは別 | 現在の候補 `AcceptanceConsistent`。waiter 直渡しと pending 化の射影は未接続 | 外 |
| `queue.remove` | まだ: 参照に基づく queue 除去。出力 — | `PendingDiscardConsistent` の破棄とは限らず、選択済み項目の除去にも使う。射影未接続 | 外 |
| `tick` | 対象外と決めた: reminder の時刻・通知。まだ: `currentTime` の保持と `heldEventCount` の検証。詳細は [#1094](https://github.com/otolab/agents-ensemble/issues/1094#issuecomment-7514555254) | S `HoldExemptDelivered` は公平性を条件とする配送の規則で、時刻・通知は扱わない | 外 |
| `session.shutdown` | 入: `shutdownRequested` の最初の mode と lease 等の保持。まだ: 現行 session からの mode 入力、上部の開始履歴・判断との対応。出力 — | H `RequestPreservesFacts`、`StartFactPreserved` | 6 |
| `session.executionShutdownObserved` | 入: 別 flag と `A: stopExecution`。まだ: 観測と上部 view / 実行層の接続、停止完了 | H `StartFactPreserved` は関連するが、要求と実行停止観測は別 | 6 |
| `dispatch.schedule` | 入: `holdSelect` の停止 / inbox gate、全 held worker・単独 stall・単独 operator の狭い領域。まだ: 一般選択・競合・部分選択・byte / source / continuation、driver の buffer 順序。`A: dispatchSelection`、`O: scheduled` は開始ではない | S `Eligible` / `HoldExemptDelivered`、H `StartNeedsStartEvent`。射影・配送は未接続 | 5・6・7?・外 |
| `send.requested` | 入: `sendRequested` の局所 gate、lease と `A: startSend` payload。まだ: ID・実行層、inbox gate が成立するまでの接続 | H `StartNeedsStartEvent`、S `NoAutomaticInputReplay` は履歴・再送の接続未済 | 3・6・7? |
| `send.transferControl` | まだ: payload の所有権移譲と control-only lease。出力 — | H `StartNeedsStartEvent` は選択と開始の区別に関連するが、所有権は扱わない | 外 |
| `send.abortUnsent` | まだ: matching non-inbox lease の解除。出力 — | H `StartExcludesNotInvoked` / `JudgmentNeedsEvidence` は関連するが、abort の意味・根拠との対応未接続 | 外 |
| `send.started` | 入: `sendStarted` の matching lease、started と `O: dispatched` の data 射影。まだ: 実開始との接続・開始履歴、参照と ID | H `StartNeedsStartEvent` / `StartFactPreserved`、S `ObservationConsistent` | 3・6 |
| `operator.send.started` | 入: `stepOperatorMarker` の non-inbox lease guard と marker 射影。これは operator の別の局所契約であり、順序3・6で追加された conductor send そのものではない。まだ: 実 agent 呼出し、Flow の実開始との接続。`O: operator.send.startMarker` は外部 receipt ではない | H `StartNeedsStartEvent`、S `ObservationConsistent` は実開始との対応未接続 | 外 |
| `send.result` | 入: `sendResult` の matching lease 解放、結果・availability・attention、`O: send.result` の局所射影。まだ: failed / unknown の分類根拠、開始履歴・遅延結果 | H `JudgmentNeedsEvidence` / `LateObservationPreservesJudgment`、完了記録の候補 `CompletionRecordConsistent`。受理分類・相関・状態の射影未接続 | 3・6 |
| `reconnect.requested` | 入: `reconnectRequested` の停止 / lease guard と `A: startReconnect`。まだ: 待機 reconnect queue・実行層 | S `ReconnectRestoresAvailability` / `ReconnectResumes` は結果・進行まで含む | 4・6 |
| `reconnect.result` | 入: `reconnectResult` の matching lease、availability と `O: reconnect.result`。まだ: callback 相関・実行層、後続の進行 | S `ReconnectRestoresAvailability` / `ReconnectResumes` | 4 |
| `agent.availability` | 入: `availabilityUpdated` の値更新と lease / attention 保持。まだ: 外部入力の相関・正当性と後続の進行。出力 — | S `ReconnectRestoresAvailability` / `ReconnectResumes` との射影は未接続 | 4 |
| `recovery.confirm` | 入: `recoveryConfirm` の ID 一致時の解除。まだ: TS の ID 省略時、履歴と再送制御。出力 — | S `NoAutomaticInputReplay` / `RecoveryPossible` は全経路の接続未済 | 3 |
| `dispatchHold.set` | 入: `holdSet` の flag、`A: dispatchHoldChanged` の局所射影。まだ: reminder 時刻・実行層 | S `ReleaseIndependent` / `HoldExemptDelivered` | 5・外 |
| `dispatchHold.buffer` | 入: `holdBuffer` の holdable と queue / held 射影、`A: dispatchHoldChanged`。まだ: 実参照の一般対応、driver の呼出し順 | S `HoldExemptDelivered` / `Eligible`。保持集合と阻害集合の射影未接続 | 5 |
| `dispatchHold.remove` | 入: `holdRemove` の指定 ID 除去と通知射影。まだ: TS 参照と ID の一般対応・caller の除去順。`A: dispatchHoldChanged` | S `ReleaseIndependent` / `Eligible` は保持との射影未接続 | 5 |
| `permissions.prune` | まだ: pending permission にない項目を queue / held から除去し、必要なら `A: dispatchHoldChanged` | S `Eligible` / `HoldExemptDelivered` は関連するが stale permission の除去規則との対応未接続 | 外 |
| `dispatch.continuationConsumed` | まだ: 選択に伴う continuation 状態。出力 — | S `Eligible` / `ScheduledDispatches` は関連、continuation の規則との対応未接続 | 外 |
| `dispatch.batchSettled` | まだ: 最終 source と continuation の更新。出力 — | S `ScheduledDispatches` は関連、source 履歴の規則との対応未接続 | 外 |
| `dispatch.turnsAfterBatch` | まだ: batch 後の autonomous turns と `A: turnsUpdated` | S `ScheduledDispatches` は関連、turn 算定は確認範囲に直接規則なし | 外 |
| `dispatch.turnsAfterSend` | まだ: send 後の autonomous turns と `A: turnsUpdated` | S `ScheduledDispatches` は関連、turn 算定は確認範囲に直接規則なし | 外 |
| `dispatch.canSend` | まだ: event と turn 上限による `A: dispatchGate` | S `Eligible` は関連、turn gate との対応未接続 | 外 |
| `dispatch.idleOperatorMessageGate` | まだ: idle message の判定と `A: idleOperatorMessageGate` | S `Eligible` は関連、idle 判定との対応未接続 | 外 |
| `cursorBootstrap.status` | まだ: backend 固有の status 更新。出力 — | 確認範囲に直接規則なし | 外 |
| `cursorBootstrap.check` | まだ: bootstrap 判断・pending の `A: cursorBootstrapDecision` | 確認範囲に直接規則なし | 外 |
| `cursorBootstrap.dispatchResult` | まだ: bootstrap を含む完了結果の反映。出力 — | `CompletionRecordConsistent` は attempt の完了記録を扱い、bootstrap 判定との対応は未接続 | 外 |
| `issueLoop.stopCheck` | まだ: loop stop 判定と `A: issueLoopStop` | 確認範囲に loop 停止判定の直接規則なし。H は process 終了を扱わない | 外 |
| `issueLoop.confirmationGate` | まだ: operator の確認可否による `A: issueLoopConfirmationGate` | S `RecoveryPossible` は関連、loop 停止との対応未接続 | 外 |
| `issueLoop.driverStopCheck` | まだ: 停止・継続・worker inbox drain の `A: issueLoopDecision` | S `RecoveryPossible` / `HoldExemptDelivered` は関連、driver の判断順・進行との対応未接続 | 外 |

### inbox 入力（12種、上記44種の内数）

以下の仕分けは #1094 時点の記録である。#1105 で追加した10入力の局所担当と残りは [最新の対応表](BRIDGE.md#retry-budget-と-inbox-gate1105) を参照し、この時点の「まだ」を現状と読み替えない。

各行は `stepConductorCore` と `stepConductorInboxCore` の両方を対象とする。外側は `inbox.restore` で hold を更新し、select / start に共通 gate を置く。invoked / preInvocation failure / result は durable-inbox の matching lease を確認し、開始・解除や lifecycle も更新する。他の6入力は内側の結果を受け渡す。内側を直接呼ぶ場合に外側 guard があるとは扱わない。

| 入力 | 入った部分／まだ残る部分と主要出力 | 照らす先 | 順序 |
|---|---|---|---|
| `inbox.accept` | 入: `stepConductor` の4集合での重複拒否と `A: persistInboxItem`。まだ: 実保存、ID の一般対応 | `AcceptanceConsistent` は受理観測の候補、A88 §3。受理前要求と commit 後の観測は別 | 2 |
| `inbox.accept.result` | 入: 分類済み item の commit 成否、pending 移動と `O: inbox.accepted`。属性不明の局所射影では commit を再生しない | `AcceptanceConsistent` は候補、A88 §3、R `HandoffPreservesOrigin`。ID・観測・永続化・producer との接続未済 | 外 |
| `inbox.restore` | 入: 以前からある `restoreDeliveryUnknown` の単一 batch ID と notice 射影。まだ: pending・membership・tombstone・複数 batch、budget による gate 復元、外側 hold 更新。出力 — | A88 §§3–5、A91 retry budget、S `BatchRecoveryObservationConsistent` | 7・外 |
| `inbox.batch.select` | まだ: 外側共通 gate、内側の stop gate / hold、membership と size check 開始。`A: preflightInboxBatchSize`、`O: inbox.scheduled` | A88 §§4–5 の batch / gate、S `Eligible` | 7・外 |
| `inbox.batch.start` | 入: 以前からある `startRestartRecovery` の batch ID・attempt・notice 受け渡し。まだ: initial / operator resend、内外 gate・hold・lease、membership・budget。`A: startInboxBatchSend` | A88 §§4–5、A91 retry / 明示 resend、S `BatchRecoveryObservationConsistent` | 7・外 |
| `inbox.send.invoked` | まだ: 外側 matching lease と started、内側 invocation / budget 更新、`O: inbox.dispatched` | A91 の保守的 budget、S `BatchRecoveryObservationConsistent`。入力と実 invocation の接続未済 | 7・外 |
| `inbox.send.preInvocationTransientFailure` | まだ: 外側 lease 解放、内側の未 invocation guard / budget 非消費と `A: retryInboxSendBeforeInvocation` | A91 の根拠ある send 前一時失敗。根拠の取得・実 retry は未接続 | 7・外 |
| `inbox.send.result` | まだ: 外側 matching lease・lifecycle と `O: send.result`、内側の結果不明・budget / gate・ack 要求・通知 | A91 の結果不明と budget、A88 §§3–4 の ack / recovery、H `JudgmentNeedsEvidence`、`CompletionRecordConsistent` は相関・記録の射影未接続 | 7・外 |
| `inbox.sizePreflight.result` | まだ: size gate の設定と `A: notifyInboxOperator`。外側は内側へ委譲 | A88 §§4–5 の size preflight と停止 | 7・外 |
| `inbox.deliveryAck.result` | まだ: ack 失敗の retry / 通知、commit 後の batch・item 除去と gate 更新。外側は内側へ委譲 | A88 §3 の delivery ack・ack-only retry | 7・外 |
| `inbox.batch.discard` | まだ: 対象 gate / batch の検査、pending discard と `A: persistInboxBatchDiscard`。外側は内側へ委譲 | A88 §§4–5 の明示 discard と gate | 7・外 |
| `inbox.batch.discard.result` | まだ: 保存結果、tombstone 生成・gate 解除と `O: inbox.discarded`。外側は内側へ委譲 | A88 §§4–5、`DiscardAfterCommit` は batch 全体、`PendingDiscardConsistent` は pending item に限定。状態・観測の射影は未接続 | 7・外 |

### 対象外の候補（未承認）

- `tick` の `heldEventCount` 入力が非負の安全な整数かの検証: reminder 用の呼出し入力に対する例外であり、保持・選択や batch 復旧の判断とは別の境界である。ADR 0098 / 0099 に不正 count に対する `TypeError` の規則は確認できない。除外すれば不正 count の拒否をこの下部契約で検査しない。reminder 通知そのものの承認とは別の候補であり、通知の値・件数の正しさまで除外したと決めるものではない。

候補は **「まだ」**であり、上部の規則が見つからないことだけを対象外の根拠にはしない。候補と失う検査範囲は [#1094 の調査](https://github.com/otolab/agents-ensemble/issues/1094#issuecomment-7514555254)に記録し、承認・対象境界は人が判断する。

#1085 が挙げた `tick` の reminder 時刻・通知は、上記「対象外と決めた段」のとおり承認済み。`cursorBootstrap.status` / `check` / `dispatchResult` の旧候補は、[同じ決定](https://github.com/otolab/agents-ensemble/issues/1030#issuecomment-7510787627)により対象外にせず保留する。初回 send の判断を契約から除くとその判断の検査が残らない。

### 母集団の検査

型は `ConductorCoreEvent` 内の固有 union と `ConductorCoreInboxEvent`（`ConductorInboxCoreEvent` の `inbox.send.result` を追加フィールド付きで置換）を展開する。両 `step` の `switch (event.type)` の case と、上記表の入力をそれぞれ集合として照合した。固有32 + inbox12 = 44、外側 case 44、内側 case 12、表 44。外側と union、内側と inbox、表と union の各差集合は空、表の重複もない。これは現 tree の型と分岐の種類の静的照合であり、実行時到達性や意味上の網羅ではない。リポジトリルートからの再確認方法は次のとおり。抽出は現在のソース形状に依存するため、型や switch の書き方が変わった場合は見直す。

```sh
python3 - <<'PY'
from collections import Counter
from pathlib import Path
import re
p = Path('packages/core/src/conductor/transition-core')
a = (p / 'conductor-transition-core.ts').read_text()
b = (p / 'conductor-inbox-transition-core.ts').read_text()
d = Path('formal/lean/TRACE-COMPARISON.md').read_text()
def types(text, start, end):
    return set(re.findall(r"\btype: '([^']+)'", text.split(start, 1)[1].split(end, 1)[0]))
def cases(text, fn):
    body = text.split('export function ' + fn + '(', 1)[1].split('\n}\n', 1)[0]
    return set(re.findall(r"case '([^']+)'", body))
core = types(a, 'export type ConductorCoreEvent =', 'const EMPTY_EFFECTS')
inbox = types(b, 'export type ConductorInboxCoreEvent =', '// Operational stop threshold')
outer, inner = cases(a, 'stepConductorCore'), cases(b, 'stepConductorInboxCore')
part = d.split('### conductor 固有の入力（32種）', 1)[1].split('### 対象外の候補', 1)[0]
table = Counter(re.findall(r'^\| `([^`]+)` \|', part, re.M))
print('core / inbox / union / outer / inner / table:',
      len(core), len(inbox), len(core | inbox), len(outer), len(inner), sum(table.values()))
for label, left, right in [('union / outer', core | inbox, outer),
                           ('inbox / inner', inbox, inner),
                           ('union / table', core | inbox, set(table))]:
    print(label, 'left only:', sorted(left - right), 'right only:', sorted(right - left))
print('duplicate table rows:', {k: v for k, v in table.items() if v != 1})
assert not core & inbox and core | inbox == outer == set(table) and inbox == inner
assert all(v == 1 for v in table.values())
PY
```

## #1105：inbox gate / budget の独立再生

【指定範囲の有限検査】変更前 `/tmp/issue-1105-before.json`、変更後 `/tmp/issue-1105-after.json` を同じ凍結4 TS で取得した。元33段は TS snapshot **33/33 → 33/33**、Lean equal / different / unsupported / unmapped **33 / 0 / 0 / 0 → 33 / 0 / 0 / 0**。既存33段の各 case・入力・初期値・snapshot は構造的に不変。別集計 `hold-permission-stall` は前後とも TS 3/3、Lean 3 / 0 / 0 / 0。今回の新規70段は **TS 70/70、Lean 70 / 0 / 0 / 0**。元33段の射影や比較項目を削除して得た数字ではない。新規 mode は従来の recovery notice 射影とは独立で、互いを上書きしない。数は有限局所比較であり上部規則の充足数ではない。

新 mode `inboxBudget` は fixture の同じ初期値と入力を凍結 `stepConductorInboxCore` と Lean `InboxBudget.step` が**別々に**読み、判定 helper を共有しない。TS の途中 state、選択済み結果、gate / 通知 / 保持の補完を Lean に渡さない。各段は TS 全 state / ordered effects の固定 wire snapshot との一致と、両者の局所射影との比較を別々に出す。初期 hold と restore 後の hold は fixture 入力に基づく内側呼出し条件で、外側 conductor の実行可能性とは別である。domain は非負安全整数の ID / count と既知の holdClass・型付き event を写せる fixture に限る。型・写像の破損は infrastructure error、未対応 event は `unsupported`、後続は `unmapped`。数値の全域同値や一対一表の実 runtime 対応は主張しない。

| 新規 fixture | 段数 | 入力・比較対象・限界 |
|---|---:|---|
| `budget-threshold-prefix-and-resend` | 13 | unknown batch 1 / item 1 / count 2 の restore → recovery → invoked → 同一 invoked → pre-call → unknown → 明示 resend → discard。invoked の count 3・gate なし、result 後 gate / 通知、重複を別段にする。実 invocation と restore ledger は未接続。 |
| `budget-pre-call-and-unknown` | 8 | count 1 の復旧、未 invoked の pre-call / 重複と、別 attempt の未確認 unknown の加算。根拠の真実性は未接続。 |
| `budget-hold-select-and-size` | 14 | hold true、普通 / exempt item、重複・不存在・許可 selection、size 超過、gate 下の selection 拒否、誤対象 / 失敗 / 成功 / 重複 discard。局所 hold は外側実行停止の証明ではない。 |
| `budget-multiple-gates-pending-discard` | 8 | 人工初期 state: 3 batch、同一 A に budget / size、B に budget と active attempt、C に ack、hold true。A discard pending 中に B invoked・誤結果・C ack を挟み、A 確定時の他 gate・B units / attempt / items を比較。初期 state の runtime 到達性は未確認。 |
| `budget-ack-clear-reasons` | 5 | 人工初期 state: A に ack / budget / size、B に budget と active attempt。ack 失敗 / 誤対象 / commit / 重複で A の ack・budget のみ除き、A size と B gate / state を観測。 |
| `budget-discard-correlation` | 6 | restore budget 3 → discard → 失敗 → 同組の再要求 → committed → 重複。新旧結果の因果は入力に現れない。 |
| `budget-initial-send` | 9 | 複数 pending item の select / within-size / initial start / pre-call / 未確認 unknown、および member 競合と別 batch の size 超過。 |
| `budget-discard-pending-resend-ack` | 7 | restore budget 3 → discard 要求 → 明示 resend / invoked / finished → discard 確定 → ack 確定。pending 中に ack が立ち、discard 後は batch / item がなく ack gate が残り、後続 ack result は無操作。外側の到達性・保存確定は未確認。 |

【負例】新規70段それぞれの TS 比較射影で hold 一値を反転し、元が equal の段は `different` となることを確認する。さらに invoked 直後の gate、重複 invoked の attempt flag、同一 attempt の result 後 units、通知 reason、gate 所有者・理由、他 batch の units / attempt / member、他 gate と pending item を個別に変える。これは比較器の感度の検査で、意味上の一致をテスト合格条件にせず、観測の網羅性も証明しない。

【射影外】新 mode の gate list は順序と重複を保持し、全 batch の ID・ordered item ID・phase・units・active attempt・recovery・免除区分、pending item ID・免除区分、hold・pending discard、関連 action / observation の順序を比較する。item payload、holdClass の免除種別間の差、restart notice、discard tombstone、外側 lease / attention / shutdown、実 persistence・実通知・実送信は比較しない。通知 action は選択肢付き通知の存在や受領を示さない。TS snapshot はこれらを含む完全な内側 state / effects を別途 wire で比較するが、上部との比較ではない。

【上部との差と分類】fresh attempt / 実 invocation の対応仮定つきで、threshold 到達の invoked 直後は upper `ExhaustionStops` が gate 不在により false。後段の result で gate を立てても中間の差は消えない。Lean の `exhaustedInvocationWithoutGate` は通知一覧・選択肢・将来 result を任意としてその一段を検査する。A は**候補**で人の裁定前。また discard pending 中に明示 resend が finished となり ack gate が立った後の discard committed result は batch / item と budget gate を除去し ack gate を残す。これを上部の保存確定・再取込防止を含む `discardCommitted` に写す仮定の下、`ResolutionIsolation` の ack 保護との A 候補であり、実行層の到達性・保存確定は未検証。別途、discard result の `(batchId, gateKind)` 相関では同組再要求中の古い result を区別できず、上部 `discardCommitted` の保存確定との対応は未接続。runtime 到達性・結果の因果は未観測で、欠陥と断定しない。上部の許可解除集合と TS の実解除集合、6規則の適用 / 自明 true / 仮定 / 未接続は [BRIDGE.md](BRIDGE.md#retry-budget-と-inbox-gate1105)。

## 未カバー

他の初期値・ID・event の組合せ、hold 中の stall の一般的な競合や配送、stale reconnect の runtime 到達性、retry threshold・discard・ack の一般条件、複数 batch と再 crash、TS production producer と reducer の配線は未検証。fixture は I/O、clock、queue / inbox 永続化、provider 側の受理・完了・副作用、実行層の event 順を再現しない。全域等価性、上部 Flow / #855 の性質、operator core は対象外。CI への組み込みは別途判断する。
