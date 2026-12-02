# CLI / TUI における標準ショートカットキー（Emacs 風）の実装

> **参照:** TUI 入力ショートカットの実装階層・対応状況。本書は実装者向けの参照であり、利用者向け TUI の挙動の正本は [operator-input.md](operator-input.md)、設定の正本は [settings.md](settings.md) です。

オペレータ入力欄や AI CLI プロンプトで期待される **Emacs 風ショートカット**（`Ctrl+a` 行頭、`Ctrl+e` 行末、`Ctrl+k` キル、`Ctrl+y` ヤンク等）が、**どの層で誰が実装するか**、および **リッチ TUI でどう組み込むか** をまとめる。

参考（外部調査メモ）:

- `Emacsキーバインドのサポート階層調査.md`
- `Implementation of Emacs Shortcuts in AI CLI Tools.md`

関連: [operator-input.md](operator-input.md)、[ADR 0015](adr/0015-cli-tui-library.md)、Issue #186（IME）

---

## 1. 結論（実装者向け）

Emacs 風ショートカットは **OS の共通機能ではない**。利用者が「どこでも効く」と感じるのは、各層が **同じデファクト標準を再実装** しているためである。

| 環境 | 誰が Emacs 風を実装するか |
|------|---------------------------|
| シェル 1 行プロンプト | GNU Readline / libedit / Zsh ZLE |
| macOS GUI（Safari textarea 等） | Cocoa Text System（`StandardKeyBinding.dict`） |
| リッチ TUI / AI CLI | **アプリ自身**（Raw モード + 内部テキストバッファ + キーマップ） |

**agents-ensemble** の TTY 経路（Ink + `react-ink-textarea` フォーク）は後者。シェルの Readline 設定（`~/.inputrc`）は **効かない**。

---

## 2. サポート階層（下から上）

```
[キーボード]
    ↓ バイト列 / エスケープシーケンス
[ターミナルエミュレータ]  … 意味解釈はしない。Ctrl+a → 0x01 を PTY へ
    ↓
[OS ターミナルドライバ (termios / Line Discipline)]
    … カノニカルモード: ^H 削除、^U 行頭まで削除、^C SIGINT など **削除系のみ**
    … Ctrl+a / Ctrl+e / 履歴 / キルリング は **提供しない**
    ↓
[ユーザー空間]
    … Readline / libedit / ZLE / prompt_toolkit / Ink / crossterm+textarea
    ↓
[アプリケーション UI]
```

### 2.1 カノニカルモード vs Raw モード

| モード | 入力の渡し方 | Emacs 風カーソル移動 |
|--------|--------------|----------------------|
| **カノニカル（Cooked）** | 改行まで行単位 | OS は不可。Readline 等が Raw に切り替えて自前実装 |
| **非カノニカル（Raw）** | 1 キーずつ即時 | アプリが `termios` で ICANON/ECHO を off にし、全キーを解釈 |

リッチ TUI（`pane` / `stream` レイアウト、非同期 harness 更新、マルチライン入力）は **Raw モードが前提**。Ink も `react-ink-textarea` も内部で stdin を Raw 扱いする。

### 2.2 ターミナルエミュレータの役割

- **やること**: 物理キー → ASCII 制御文字 or エスケープシーケンス（例: `Alt+f` → `ESC` + `f`）
- **やらないこと**: 「行頭へ移動」等の意味付け
- **macOS + iTerm2**: Option を Meta として使うには Profile → Keys で **Left/Right option key acts as: +Esc** が必要（デフォルトは特殊文字入力になり `Alt+b` / `Alt+f` が効かない）

---

## 3. デファクト標準の Emacs 風バインディング

Readline Emacs モードを事実上の共通仕様とみなす。

| キー | 意味 | Readline コマンド名（参考） |
|------|------|---------------------------|
| `Ctrl+a` | 行頭 | `beginning-of-line` |
| `Ctrl+e` | 行末 | `end-of-line` |
| `Ctrl+f` / `Ctrl+b` | 1 文字進む / 戻る | `forward-char` / `backward-char` |
| `Ctrl+d` | カーソル位置の 1 文字を削除 | `delete-char` |
| `Alt+f` / `Alt+b` | 1 単語進む / 戻る | `forward-word` / `backward-word` |
| `Ctrl+k` | カーソル〜行末をキル | `kill-line` |
| `Ctrl+u` | カーソル〜行頭をキル | `unix-line-discard` |
| `Ctrl+w` | 前の単語をキル | `unix-word-rubout` |
| `Ctrl+y` | ヤンク（直近キルを貼る） | `yank` |
| `Alt+y` | キルリングを循環 | `yank-pop` |
| `Ctrl+p` / `Ctrl+n` | 履歴 前 / 次 | `previous-history` / `next-history` |
| `Ctrl+r` | 履歴逆検索 | `reverse-search-history` |

※ ここでの `Ctrl+p/n` は **Readline の 1 行入力における履歴操作**の意味。agents-ensemble の TTY textarea では §6 のとおり、同じキーを履歴ではなく visual row の上下移動に割り当てる（履歴は別経路）。

**キルリング**: 削除した文字列をクリップボードとは別スタックに保持し `Ctrl+y` で復元。連続 `Ctrl+k` はエントリ結合（Emacs / macOS Cocoa Text System と同型）。

---

## 4. 各層での実装方式

### 4.1 シェル・1 行 REPL（Readline / libedit / ZLE）

| 実装 | 設定ファイル | 備考 |
|------|--------------|------|
| GNU Readline | `~/.inputrc` | デフォルト Emacs モード。`set editing-mode vi` で Vi 切替 |
| libedit | `~/.editrc` | `bind -e` / `bind -v` |
| Zsh ZLE | `~/.zshrc` の `bindkey` | Readline 非使用。Emacs モードは `bindkey -e` |

**agents-ensemble の TTY readline 経路**（`bindAsyncOperatorInput` / `promptOperatorInput`）は Node `readline`。Emacs 風は **Node/OS 依存** で、Ink TUI 入力欄とは別系統。非 TTY では対話 readline を開かず、有効な CLI 初回メッセージまたは `ENSEMBLE_OPERATOR_MESSAGE` があれば 1 回注入する。

### 4.2 Python TUI（prompt_toolkit）

- Raw モード + 自前イベントループ
- デフォルト Emacs バインド内蔵
- `KeyBindings` で `@bindings.add('c-a')` 等を追加
- `vi_mode=True` で Vi 切替

### 4.3 Rust TUI（crossterm + tui-textarea 等）

1. `enable_raw_mode()` — termios で ICANON/ECHO off
2. `event::read()` — キーイベント取得
3. `KeyEvent { code, modifiers }` に正規化
4. ウィジェット API へディスパッチ（例: `move_cursor(Head)`, `delete_line_by_end()`）

Codex CLI は Node/Ink から Rust ネイティブ TUI へ移行した例（Raw モード・CI 耐性・描画制御）。

### 4.4 Node.js + React Ink（Claude Code 等）

1. `stdin.setRawMode(true)` または Ink 経由の Raw 化
2. `useInput` / `TextArea` がキーイベントをフック
3. React state（`value`, `cursorOffset`）更新
4. Ink reconciler が ANSI エスケープ（`\x1b[50D`, `\x1b[K` 等）で差分描画

**IME との衝突**: Raw + 1 バイト前提の入力処理は CJK コンポジションと相性が悪い（Claude Code / Ink TextInput で報告多数）。**物理カーソル同期**（Ink `useCursor`）が別途必要 — 本リポジトリは #186 / `react-ink-textarea` フォークで対応。

### 4.5 IDE 統合ターミナル（Cursor CLI 等）

- ホスト IDE（xterm.js）が **フォーカス時に一部キーを先取り**（`terminalFocus` コンテキスト）
- IDE ショートカットと Emacs 風が競合しうる（例: `Ctrl+k` vs AI プロンプト）
- 未登録キーのみ PTY → CLI プロセスへ透過

---

## 5. 実装パイプライン（TUI 共通）

Emacs 風を **自前実装** する場合の最小ループ:

```text
1. Raw モード化（termios / Ink / crossterm）
2. stdin からバイト列受信
3. キーパース
   - 0x01 → Ctrl+a
   - ESC + 文字 → Meta（Alt）— ESC 単体か Meta プレフィックスかは短タイムアウトで判定
4. 内部テキストバッファ + カーソル offset 更新
   - kill → キルリングへ push
   - yank → キルリングから pop
5. 画面更新（ANSI またはフルペイン再描画）
6. （CJK）IME 変換窓用に物理カーソル位置を OS へ通知 — Ink useCursor 等
```

### 5.1 実装方式の選択

| 方式 | 向くケース | agents-ensemble |
|------|------------|-----------------|
| **ライブラリに委譲** | マルチライン入力が主 | ◎ `react-ink-textarea`（フォーク）が Emacs 風を内蔵 |
| **薄いラッパー** | ライブラリ + IME 同期だけ自前 | 現状 `OperatorTextArea` + `cursorStart` |
| **フル自前** | 特殊レイアウト・キーマップ | 非推奨（二重実装・IME リスク） |
| **Readline 直呼び** | 1 行・同期 REPL のみ | TTY の readline 経路（Ink TUI とは別系統） |

### 5.2 テスト観点

- 単体: キー列 → バッファ / offset 変換の純関数
- Ink: `ink-testing-library` + `stdin.write`（[ink-test-keys.ts](../packages/cli/src/tui/ink-test-keys.ts)）
- IME: 自動テスト限界。**TTY + 日本語 IME 実機** をマージ前ゲートに（ADR 0015）

---

## 6. agents-ensemble の現状

| 経路 | 入力実装 | Emacs 風 |
|------|----------|----------|
| TTY + Ink TUI | `OperatorTextArea` → 公開 fork `@otolab/react-ink-textarea`（キルリング / Readline 整合を内蔵） | **ライブラリ内蔵**。`Ctrl+a/e/f/b/d`（`Ctrl+d` はカーソル位置の 1 文字削除）、`Ctrl+p/n`（visual row の上 / 下移動、上端 / 下端は no-op）、`Ctrl+k/u/w/y`、`Alt+b/f/y` をサポート。`Ctrl+r`（履歴逆検索）は **非対応**。 |
| TTY スクロール | `issue-session-tui.tsx` / `issue-session-tui-stream.tsx` の `useInput` | Open questions 表示中の Ctrl/Meta なし `Shift+PgUp/PgDn` または Ctrl なし `Alt+PgUp/PgDn`（Ink では Alt を Meta に正規化）は選択中本文を 1 表示行ずつスクロール。pane 活動ログは `PgUp/PgDn` / `Home`/`End`、stream scrollback は `PgUp` / `End` を使う（入力空時 or Ctrl 修飾） |
| TTY + readline 経路 | Node `readline`（`bindAsyncOperatorInput` / `promptOperatorInput`）。Ink TUI の入力欄とは別系統 | Node / OS 依存 |
| 非 TTY | 有効な CLI 初回メッセージ（新規セッション） / `ENSEMBLE_OPERATOR_MESSAGE` | 有効な CLI 初回メッセージは 1 回だけ注入。`--continue` / `--resume` で無視された CLI メッセージは注入せず、非 TTY では interactive binding なし |

**`useInput` と TextArea の関係**: `useInput` は活動ログのスクロール操作を扱います。Open questions が表示されている間、Ctrl / Meta を付けない `Shift+PgUp/PgDn` または Ctrl を付けない `Alt+PgUp/PgDn`（Ink では Alt を `key.meta` に正規化）は候補や活動ログ操作より優先して、選択中の question detail を折り返し表示 1 行分ずつスクロールします。recovery inspection 表示中は、stream では質問が隠れ、ページキーは recovery をスクロールします。pane では通常サイズなら質問と recovery を併せて表示し、Shift/Alt+PgUp/PgDn は質問本文に、plain PgUp/PgDn（入力欄が空のとき）または Ctrl+PgUp/PgDn は recovery に使います。端末の高さが 6 行以下の pane では recovery だけを表示し、修飾キーの有無にかかわらずページキーを recovery に使います。質問本文を操作できる間、同キーは活動ログのページスクロールや stream scrollback の detach より優先され、質問を `Shift+↑/↓` で切り替えると本文 offset は先頭に戻ります。`Shift+↑/↓` の選択軸は未回答 question と一覧末尾の「自由入力（回答しない）」を含みます。入力欄に内容がある状態で最初の question が届くと自由入力が選ばれ、書きかけの内容は回答として送られません。recovery を表示していない pane の plain `PgUp/PgDn` は入力欄が空のとき、`Ctrl+PgUp/PgDn` は入力欄の内容を問わず活動ログ用です。stream は空入力の `PgUp` または `Ctrl+PgUp` で scrollback を離れ、空入力の `End` または `Ctrl+End` で最新へ戻ります。

slash 候補が表示されている単一行入力では、plain `↑/↓` を候補選択に使い、その間 TextArea の `Up` / `Down` action を無効にして二重処理を防ぎます。slash 候補がなく回答候補が表示されている場合、plain `↑/↓` は回答候補を選びます。それ以外は TextArea の既存カーソル移動を保ち、visual row の上下端では plain `↑/↓` を送信履歴の移動に使います。候補選択、Open questions 表示中の `Shift+↑/↓` による質問選択（末尾の自由入力を含む）は履歴操作より優先です。Tab は TextArea の `onTab` callback から候補補完へ渡し、Enter は既存の submit / 補完動作に残します。行編集ショートカット（`Ctrl+a/e/f/b/d/p/n` 等）は引き続き TextArea 内 `useKeyboardInput` が処理します。入力欄に文字がある場合、Orchestration と stream scrollback の操作には `Ctrl` 修飾を使います。

### Slash command 候補のキー操作

TTY の pane / stream では単一行の slash command prefix に一致する候補がある間、候補の先頭を初期選択します。plain `↑/↓` で移動し、先頭・末尾では循環しません。Open questions 表示中の `Shift/Alt+PgUp/PgDn` はこの候補操作より優先し、選択中 question の本文をスクロールします。`Shift+↑/↓` は質問選択に使い、末尾の「自由入力（回答しない）」も選択対象に含みます。自由入力を選んでいるときは回答候補を表示しません。候補を編集すると先頭選択へ戻ります。Tab は選択中の候補名で入力全体を置き換え、入力カーソルを末尾へ移しますが submit はしません。続けて Enter を押すと、補完後の入力が従来の Operator input submit 経路へ進みます。

### 通常の上下矢印と送信履歴

候補がない通常入力では、複数行の行内・行間移動を維持し、先頭 visual row の `↑` を履歴の older、末尾 visual row の `↓` を newer に割り当てます。履歴をたどり始める前に未送信バッファを退避し、最新側から `↓` でそのドラフトへ戻します。呼び出した過去入力を編集して送信した場合は新しい履歴行として先頭に積み、元の行と退避中のドラフトを保ちます。候補中の矢印、Open questions があるときの `Shift+↑/↓` による質問選択（末尾の自由入力を含む）が履歴より優先です。

`Ctrl+p/n` は公開フォークの既存 keymap とテストどおり、visual row の上下移動を維持し、上端 / 下端では no-op のままです。履歴用には通常の `↑/↓` を使います。これは複数行編集の既存操作と Readline 風の履歴期待を両立し、従来テストの `Ctrl+p/n` 契約も保つためです。候補表示と折り返し行数は pane の高さ・IME カーソル座標計算に含めます。利用者向けの全体説明は [operator-input.md](operator-input.md) を参照してください。

**テスト**: `packages/cli/src/tui/operator-text-area-emacs-keys.test.tsx` でフォークキーマップ監査と `useKillRing` 挙動に加え、`operator-text-area-keyboard-harness.tsx` を介した実キー列（`Ctrl+a/e/f/b/d`、`Ctrl+p/n`、`Ctrl+k` + `Ctrl+y`、`Alt+b/f`）を CI で担保する。`Ctrl+p/n` はフォークの `buildVisualRows` を使った multiline 入力で visual row 移動と上下端 no-op を検証する。`ink-testing-library` では実 `TextArea` の measureElement 連鎖が stdin の縦切りを不安定にするため、TextArea 内部の `useKeyboardInput` 配線を再現した React ハーネスで検証する。TTY + 日本語 IME はマージ前の実機ゲート（#186 / #196）。

**やるべきでないこと**

- `~/.inputrc` を TUI 入力欄に効かせようとすること（プロセスが Raw で Readline を使っていない）
- Ink ペイン全体の `useInput` に行編集ショートカットを足すこと（TextArea と二重バインドになる）

**IDE 内ターミナル（Cursor 等）**: macOS では **Option を Meta（+Esc）** に設定しないと `Alt+b` / `Alt+f` が効かない（特殊文字入力になる）。IDE が `Ctrl+k` 等を先取りする場合は、フォーカスがターミナルにあること・IDE キーバインド設定を確認する。TUI の利用者向け挙動は [operator-input.md](operator-input.md) を参照。

**今後 Emacs 風を拡張する場合**

1. まず **フォーク `react-ink-textarea` のキーマップ** を確認・拡張（単一ソース）。上流還流は #195
2. Vi モードが必要ならライブラリ / ADR で明示（デフォルトは Emacs 維持が業界標準）
3. CJK ではキー処理より **IME 物理カーソル** を優先（表示カーソルと OS IME 窓の一致）

---

## 7. 参考: 設定ファイル一覧

| 層 | ファイル | 用途 |
|----|----------|------|
| Readline | `~/.inputrc` | シェル・Readline リンクアプリ |
| libedit | `~/.editrc` | BSD/macOS 系 CLI |
| Zsh | `~/.zshrc` (`bindkey`) | ZLE |
| macOS GUI | `~/Library/KeyBindings/DefaultKeyBinding.dict` | Cocoa テキスト全般 |
| iTerm2 | Profiles → Keys | Option を Meta (+Esc) に |
| GTK3（レガシー） | `gtk-key-theme 'Emacs'` | GTK4 以降は削除済み |

---

## 8. 関連リンク（外部）

- [GNU Readline — Key Bindings](https://tiswww.case.edu/php/chet/readline/readline.html)
- [prompt_toolkit — Key bindings](https://python-prompt-toolkit.readthedocs.io/en/stable/pages/advanced_topics/key_bindings.html)
- [rhysd/tui-textarea](https://github.com/rhysd/tui-textarea) — Rust 向け Emacs 内蔵 textarea
- [Ink useCursor](https://github.com/vadimdemedes/ink/pull/866) — TUI での IME 物理カーソル
