# conductor 下部契約：有限 trace の再生とズレ

[Issue #899 の方針](https://github.com/otolab/agents-ensemble/issues/899#issuecomment-7332034767)に従い、期待する境界と TS の観測を、既存 `Packages` 下部契約が実際に計算できる射影と分けて記録する。対象契約に記述がないことは、Lean 言語で記述できないことを意味しない。この文書と fixture は契約の変更や新しい裁定ではない。

## 固定点と実行

- 基準 commit は `64ebef70fae16a14015a035ffa3ad4c8ba16495c`。`fixtures/conductor/manifest.json` は fixture v1、adapter v2 と source / adapter / fixture の SHA-256 を固定する。TS reducer 2本、その runtime import、Lean 下部契約、runner、Lake 設定を検査する。過去の #898 snapshot や `Ensemble.ToBe` を fallback にしない。
- `fixtures/conductor/traces.json` は初期状態、イベント、各段の **TS の完全な state と順序付き effects の固定 snapshot** を持つ。snapshot は baseline の実行から作成した観測値であり、単独で期待契約の根拠ではない。下表の正本・既存テストと照合して読む。
- Lean executable `Ensemble/Oracle/ConductorTrace.lean` は JSON を読んで `ConductorTransitionContract.stepConductor` / `stepInbox` を呼ぶ。各 fixture の初期状態から独立して開始する。途中の TS 状態を Lean に注入したり、未対応 event を no-op にしたりしない。未対応後は同一 trace の後続を `unmapped` とする。
- `ids` は **各 fixture 内**の string → Nat の一対一表で、adapter は値の重複・非整数を拒否する。これは一般の ID の一意性・変換規則を証明しない。payload は JSON 値として手渡すが、Lean の `True` は `unknown` の JSON 互換性の証明ではない。#956 と [BRIDGE.md](BRIDGE.md) の C を参照。
- send は lease の attempt / payload、availability・attention・shutdown・inbox blocked と `startSend` action を比較する。inbox accept は pending acceptance / item の ID・payload と `persistInboxItem` action を比較する。tombstone / batch membership がある accept は比較対象にしない。
- restart recovery は **単一 batch、hold なし、budget が3未満、他の stop gate なし、available / attention なし / shutdown なし**の fixture に限り、batch ID・notice と start action の attempt・notice を比較する。restored pending item、membership、status、budget、lease、reason、実送信は比較しない。`stepInbox.restoreDeliveryUnknown` は TS restore 全体を表さない。action 配列は射影後も元の順序を保つ。射影外に action が出た場合は比較不能とする。

```sh
# 通常の src unit suite / CI には組み込まない、歴史的固定点の明示 suite。
# baseline lock と一致するインストール済み依存、および Lean 4.36.0 が必要。
CONDUCTOR_TRACE_REPORT=./conductor-trace-report.json \
  node packages/core/scripts/run-conductor-trace-baseline.mjs
```

### #956 統合後の固定点再生

#956 では core の境界検証と Lean / Lake 設定が基準点から変わるため、統合 tree で旧 Vitest コマンドを直接実行すると `source drift: lakefile.toml` で停止する。これは guard の正常な失敗であり、成功ではない。guard を飛ばしたり hash の更新だけで回避したりしない。

正規 script は #899 統合時の commit `1cbbd89745f1051a1f947d5f209773c87f7d4396` の **tree 全体**を専用 temp に展開し、元の manifest・guard・adapter・fixture と依存するプロジェクトソースで元 suite を実行する。manifest の基準 core commit は従来どおり `64ebef70fae16a14015a035ffa3ad4c8ba16495c`。固定点成功は現行 core や #956 wire の検証ではなく、wire tests は別途実行する。

package script から実行する場合は `pnpm --config.verify-deps-before-run=false --filter @agents-ensemble/core test:conductor-trace` を使う。option は script 実行前の pnpm 自動 install を禁止する。runner 自体は fetch / install しない。既定 root は workspace で、現行 lock が baseline と異なる場合は、別途準備済みの歴史的 dependency root を `CONDUCTOR_TRACE_BASELINE_DEPENDENCY_ROOT` に指定する。

root の `pnpm-lock.yaml` と `node_modules/.pnpm/lock.yaml` は baseline lock とバイト単位で一致しなければならない。さらに `packages/core/package.json` も baseline と一致し、root の `node_modules`、`.pnpm`、`packages/core/node_modules` と scoped importer directory の実体は root 内に必要。core importer の必須 direct dependency / devDependency は実解決先の package 名と固定 version を baseline manifest と照合し、optional dependency は存在する場合に照合する。npm alias も実 package 名と version で照合する。個別 package の通常の pnpm shared store link は使えるが、importer や package link が現 workspace を経由する構成は拒否する。lock 2枚だけ用意して現 workspace の `packages/core/node_modules` を丸ごと指す構成は install と見なさない。

historical trace の source は固定 commit の tree だけで、runtime import は relative TS source と Node builtin、外部 direct import は Vitest。Vitest は core importer の lock にある version と実際の Vite / peer context（`@types/node`、`jiti`、`tsx`、`yaml`）も解決先で照合する。これは対象 suite のための限定検査であり、全 transitive dependency の lock 対応、package 内容の暗号学的完全性、汎用 install verifier を保証しない。source を現 workspace に差し替えず、manifest / adapter / fixture / guard も更新しない。

commit がない浅い clone、lock / importer 不一致、依存不足、Lean 不在、build 失敗、guard 違反、suite の skip は理由付き失敗。必要な履歴・依存の取得は別途行う。Lean 4.36.0 のインストール済み実バイナリを使い、elan proxy の自動取得は使わない。既定の `~/.elan/toolchains/leanprover--lean4---v4.36.0/bin` 以外なら `CONDUCTOR_TRACE_LEAN_BIN` にその bin directory を指定する。scratch 外の cache を使わないよう HOME / XDG / temp を分離する。report の相対パスは起動元の cwd 基準で、成功後に保存する。実行時は [開発時の安全手順](../../docs/development.md) の書き込み・ネットワーク隔離にも従う。wrapper 自体の成功・失敗経路は、同じ dependency root を指定したうえで `pnpm --config.verify-deps-before-run=false --filter @agents-ensemble/core test:conductor-trace-wrapper` で検証する。

直接実行の drift は次のコマンドで引き続き確認できる（成功扱いにしない）。

```sh
pnpm --config.verify-deps-before-run=false --filter @agents-ensemble/core exec vitest run --config test/conductor-trace/vitest.config.ts --configLoader=runner
```

2026-12-02 の固定点 suite は 4 tests 成功、統合 tree の直接実行は 2 tests が drift で失敗した。

プロトコルの対応 domain は、conductor の `send.requested`、inbox の `inbox.accept` / `inbox.restore` / `inbox.batch.start`（`restartRecovery`）に限る。未対応より前は、対応 event に `calculated`、それ以外に `unsupported` を要求し、未対応以後は event に関わらず `unmapped` を要求する。不正な status は出力破損であり、意味上の未接続ではない。出力 action の型は conductor では `startSend`、inbox では `persistInboxItem` / `startInboxBatchSend` に限り、ID・field も検査する。一方、特定遷移がどの action や状態値を返すべきかはプロトコルとして再実装せず、型が合う値の違いは `different` として扱う。この domain は既存 Lean adapter の範囲であり、下部契約一般の全域的な性質ではない。

元の Vitest suite は `lake` が PATH にない場合だけ Lean 比較を理由付き skip するが、正規 script は Lean の欠落・skip を失敗とする。toolchain・build・起動の失敗も失敗にする。JSON 破損、source drift、fixture の ID 対応不備、Lean の出力形式違反もインフラ失敗。意味上の不一致・未接続は非失敗で全行を標準出力し、上記環境変数を使えば同じ JSON を保存する。`tsExpected` は TS と固定 snapshot、`comparison` は TS 射影と Lean 計算の**別々の比較**。`equal` / `different` は比較実行済み、`unsupported` は対象契約に対応遷移がない、`unmapped` は対応関係または連続性がない。Lean 不在時は `lean-unavailable` であり、一致とはしない。

`different`・`unsupported`・`unmapped` を広義の再現不一致として報告し、原因分類は別軸とする。新しい行は分類保留、理由と確認先を付ける。出力を保存し、下表と Issue に fixture ID・段、期待と出典、TS / Lean 値、前提、原因候補と確認先を記録する。新規 A/B は人の裁定前に修正しない。C / D も根拠が揃わなければ断定しない。固定点を更新する場合は対象ソースと fixture / adapter をレビューし、各内容 hash と baseline commit を意図的に更新する。hash の更新だけを挙動の承認としない。

## 今回の観測と後続確認

TS の出典は `packages/core/src/conductor/transition-core/` の reducer と既存同名 test。利用者に説明できる現行 lifecycle は [`docs/conductor-dispatch-lifecycle.md`](../../docs/conductor-dispatch-lifecycle.md) の「現行 lifecycle の遷移」「停止・割り込み時の項目の所在」「待機・hold・上限の解除」「Transition core と実行層」。inbox の将来境界は [ADR 0088](../../docs/adr/0088-conductor-durable-inbox-recovery-contract.md) / [ADR 0091](../../docs/adr/0091-conductor-uncertain-send-retry-budget.md) と TS inbox core の局所設計であり、durable runtime の実装済み保証ではない。下部側の範囲と既知の分類は [BRIDGE.md](BRIDGE.md)。

2026-12-02、上記固定点・fixture v1 の実行では、TS snapshot は全29段が一致。Lean 側は比較済み equal 9、different 0、unsupported 6、unmapped 14。値は有限ケースの観測であり、全域等価性・runtime 接続・環境進行性を意味しない。

| fixture / 段 | 期待する境界と出典 | 今回の TS 観測 | Lean 定義・再生状態、仮定、次の確認先 |
|---|---|---|---|
| `send-lease-and-rejected-second-send` 1–2 | single lease、lease 後の送信要求拒否。現行 lifecycle「send 開始」と core test | 最初は lease と `startSend`、次は追加 effect なし | `stepConductor` / `canDispatch`: equal。payload・ID の限定前提の下でのみ比較。後続は #900 の配線検証 |
| `send-blocked-by-initial-shutdown` 1 | shutdown 中に新規 lease を取得しない。現行 lifecycle「停止・割り込み時」 | 初期 shutdown で要求を拒否 | `stepConductor`: equal。ただし shutdown **遷移**ではなく初期 gate の確認 |
| `shutdown-after-lease-before-start` 1–4 | 発行済み lease / effect は shutdown で取り消さず、その後の matching start / result を受け付ける。現行 lifecycle「Transition core と実行層」 | 1 で lease、2 の signal 後も保持、3 で dispatched、4 で result / lease 解放 | 1 equal、2 unsupported、3–4 unmapped。対象契約は shutdown / start / result の入力を持たない。#900 で実行層・外部 send を別途検証。原因は保留 |
| `selection-shutdown-before-send` 1–3 | selection は開始ではない。shutdown が lease 前なら queue に残り後続要求を拒否。現行 lifecycle「選択から send 開始まで」 | scheduled 観測後、close 後も queue は残り、send 要求は effect なし | 1 unsupported、2–3 unmapped。`stepConductor` は selection / shutdown を持たず、後続の send を独立初期化して比較したとは扱わない。#900 の実行層と reservation 解放を確認。原因は保留 |
| `reconnect-success-and-failure` 1–4 | 明示 reconnect の結果で availability を変え、attention を解除しない。現行 lifecycle「reconnect」 | reconnect lease、成功で true、その後失敗で false。全段で既存 attention を維持 | 1 unsupported、2–4 unmapped。対象下部契約に reconnect 遷移なし。#900 で確認。原因は保留 |
| `dispatch-hold-set-release` 1–2 | hold は独立して明示操作で解除する。現行 lifecycle「待機・hold・上限の解除」 | hold true→false と `dispatchHoldChanged` | 1 unsupported、2 unmapped。対象契約に hold 遷移なし。#900 で確認。原因は保留 |
| `held-item-release-and-reselection` 1–4 | hold 中の対象を buffer し、解除後に再選択する。現行 lifecycle「待機・hold・上限の解除」 | worker event を buffer、解除後に `dispatch-hold` として selection。開始・配信は未観測 | 1 unsupported、2–4 unmapped。下部契約に hold / selection 遷移なし。#900 の実行層で確認。原因は保留 |
| `failure-and-stale-confirmation` 1–5 | send failure は attention を立て、ID 不一致 confirmation は解除せず一致時だけ解除。現行 lifecycle「send 結果」「利用者確認」 | 1 lease、2 dispatched、3 attention、4 維持、5 解除 | 1 equal、2 unsupported、3–5 unmapped。対象契約に started / result / confirmation 遷移なし。replay・外部送信の有無は証明しない。#900 で確認。原因は保留 |
| `inbox-accept-and-duplicate` 1–2 | 新規 item の保存要求後、同一 pending ID は重複拒否。inbox core test / ADR 0088 | 保存 action、次は effect なし | `stepInbox.accept`: equal。tombstone と batch membership が空という前提。#956 の ID / JSON 境界、後続の inbox 契約検討を参照 |
| `restore-and-restart-recovery` 1–2 | delivery-unknown batch に再開通知を保持し、restart recovery action に渡す。ADR 0088、inbox core test | restore 後に batch 保持、start action に notice | `stepInbox.restoreDeliveryUnknown` / `startRestartRecovery`: notice 射影のみ equal。上記の gate 前提、他フィールド・durable store は比較外。実行層の呼出・保存は #900 と durable inbox の後続で確認 |

上表の unsupported / unmapped は分類保留。下部契約への追加や修正の要否・担当は #899 の記録をもとに人が判断し、#900 に契約拡張が承認済みだとは読み替えない。局所契約に event がない事実だけでは D（引き受け手不在）を導けない。`inbox.accept` の discard tombstone による重複拒否は別途 [#955 の operator 裁定](https://github.com/otolab/agents-ensemble/issues/955#issuecomment-7306330534)で B と確定済みだが、現契約に tombstone はなく、今回の fixture はその差を比較したものではない。batch membership 単独の到達可能差は未確認。C の ID と `unknown` に関する未接続は #956 で追う。

## 未カバー

他の初期値・ID・event の組合せ、hold 中の permission stall、stale reconnect、retry threshold・discard・ack、複数 batch と再 crash、TS production producer と reducer の配線は未検証。fixture は I/O、clock、queue / inbox 永続化、provider 側の受理・完了・副作用、実行層の event 順を再現しない。全域等価性、上部 Flow / #855 の性質、operator core は対象外。CI への組み込みは別途判断する。
