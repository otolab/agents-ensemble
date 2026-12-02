/**
 * Ink `Box` の `height` は Yoga border-box（枠線を含む総行数）。
 * `borderStyle` 指定時は上下各 1 行が枠線として height 内に収まる。
 */

/** 枠線ありペインの上下枠線行数（`borderStyle` 指定時）。 */
export const PANE_BORDER_ROWS = 2;

/** round 枠線の表示幅（左右各 1 列）。 */
export const ROUND_BORDER_WIDTH = 2;

/** メインペイン（Orchestration）の UI ラベル。conductor 対話とオーケストレーション状況の統合表示。 */
export const MAIN_PANE_TITLE = 'Orchestration';

/** Workers ペインの UI ラベル。 */
export const WORKER_PANE_TITLE = 'Workers';

/** Open questions ペインの UI ラベル（件数・選択ヒントは呼び出し側で付与）。 */
export const OPEN_QUESTIONS_PANE_TITLE = 'Open questions';

/** Operator input ペインの UI ラベル。 */
export const INPUT_PANE_TITLE = 'Operator input';

/** Operator input の入力行先頭に表示するプロンプト。 */
export const OPERATOR_INPUT_PROMPT = '> ';

/** Operator input ペイン枠線・タイトル色（他ペインと区別し視認性を確保）。 */
export const INPUT_PANE_BORDER_COLOR = 'blue';

/** Operator input コンテキストヒント行の色。 */
export const INPUT_PANE_HINT_COLOR = 'blue';

/** Operator input の `> ` プロンプト色。 */
export const INPUT_PANE_PROMPT_COLOR = 'blue';

/** Worker 状態ペインの既定高さ（枠線込み。動的な高さを渡さない利用箇所向け）。 */
export const WORKER_PANE_HEIGHT = 6;

/**
 * Open questions ペインの最小高さ（枠線込み。タイトルは上枠線埋め込み + 本文 1 行）。
 * 未回答 0 件時や本文が短いときの下限。
 */
export const OPEN_QUESTIONS_PANE_MIN_HEIGHT = 3;

/**
 * Open questions ペイン本文の表示行数上限（端末行数に対する比率）。
 *
 * 選択中 question の折り返し行と非選択 question の compact 行を
 * 80x24 程度の端末で同時に表示できるよう、従来の 35% から引き上げる。
 */
export const OPEN_QUESTIONS_PANE_MAX_HEIGHT_RATIO = 0.6;

/** Open questions ペイン本文の表示行数の絶対上限（通常端末の本文行数に合わせる）。 */
export const OPEN_QUESTIONS_PANE_MAX_DISPLAY_LINES = 14;

/** Open questions ペインタイトルに付与する選択操作ヒント。 */
export const OPEN_QUESTIONS_SELECTION_HINT = ' — Shift+↑↓で選択';

/**
 * Open questions 一覧末尾に出す「自由入力」項目の表示ラベル。
 * 質問への回答ではなく通常の operator.message を送る選択肢。
 */
export const OPEN_QUESTIONS_GENERAL_ENTRY_ID = '__general__';

/** 自由入力項目の 1 行目。 */
export const OPEN_QUESTIONS_GENERAL_ENTRY_LABEL = '自由入力（回答しない）';

/** 選択中の自由入力項目に添える説明。回答にならず通常メッセージとして届く。 */
export const OPEN_QUESTIONS_GENERAL_ENTRY_DETAIL =
  'この内容は open question を解決せず、通常メッセージとして conductor に届きます';

/** 自由入力選択中に Operator input へ表示する案内。 */
export const OPERATOR_INPUT_GENERAL_HINT =
  '通常メッセージを送信 — open question は解決しません · Shift+↑↓で質問選択へ';

/** 自由入力選択中に Operator input へ表示する案内（選択解除できない場合の短縮形）。 */
export const OPERATOR_INPUT_GENERAL_HINT_COMPACT =
  '通常メッセージを送信 — open question は解決しません';

/** 終了処理中に Operator input へ表示する prompt。 */
export const OPERATOR_INPUT_SHUTTING_DOWN_HINT = '終了しています…';

/** 入力ペインの枠線（上下）行数。`PANE_BORDER_ROWS` と同値。 */
export const INPUT_PANE_BORDER_ROWS = PANE_BORDER_ROWS;

/** ペイン内水平 padding（`paddingX`）。 */
export const PANE_PADDING_X = 1;

/** 入力ペイン左枠線の列幅（`borderStyle="single"` の左 `│`）。 */
export const INPUT_PANE_LEFT_BORDER_COLUMNS = 1;

/**
 * 入力ペイン左端からテキストコンテンツ開始までの列数（左枠線 + `paddingX`）。
 * `useCursor` の X は Ink 出力原点からの絶対列であり、このオフセットを含める。
 */
export const INPUT_PANE_LEFT_COLUMNS = INPUT_PANE_LEFT_BORDER_COLUMNS + PANE_PADDING_X;

/** 入力ペインの表示行数上限（端末行数に対する比率）。 */
export const INPUT_PANE_MAX_HEIGHT_RATIO = 0.35;

/** 入力ペインの表示行数の絶対上限。 */
export const INPUT_PANE_MAX_DISPLAY_LINES = 10;

/** 入力ペインの最小表示行数（空入力時）。 */
export const INPUT_PANE_MIN_DISPLAY_LINES = 1;
