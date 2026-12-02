import type { OpenQuestion } from '@agents-ensemble/core';
import {
  parseInlineMarkdown,
  type InlineMarkdownLine,
  type InlineMarkdownSegment,
} from '../inline-markdown.js';
import {
  truncateInlineMarkdownLineToWidth,
  wrapInlineMarkdownToWidth,
} from './wrap-text-to-width.js';
import {
  OPEN_QUESTIONS_GENERAL_ENTRY_DETAIL,
  OPEN_QUESTIONS_GENERAL_ENTRY_ID,
  OPEN_QUESTIONS_GENERAL_ENTRY_LABEL,
  OPEN_QUESTIONS_PANE_MAX_DISPLAY_LINES,
  OPEN_QUESTIONS_PANE_MAX_HEIGHT_RATIO,
  OPEN_QUESTIONS_PANE_MIN_HEIGHT,
  OPEN_QUESTIONS_PANE_TITLE,
  OPEN_QUESTIONS_SELECTION_HINT,
  PANE_BORDER_ROWS,
} from './tui-layout-constants.js';

export interface OpenQuestionListItemRender {
  id: string;
  lines: InlineMarkdownLine[];
  isSelected: boolean;
  compact: boolean;
  /** 一覧末尾の「自由入力」項目。未回答件数の対象外。 */
  general?: boolean;
}

export interface OpenQuestionsPaneLayout {
  paneHeight: number;
  titleText: string;
  titleSuffix?: string;
  contentLineCount: number;
  items: OpenQuestionListItemRender[];
  selectedIndex: number;
}

export interface OpenQuestionsPaneViewport {
  visibleItems: OpenQuestionListItemRender[];
  linesFromTop: number;
  maxLinesFromTop: number;
  canScrollUp: boolean;
  canScrollDown: boolean;
  contentLineCount: number;
}

const OPEN_QUESTION_COMPACT_MAX_LINES = 2;

/** 端末行数から Open questions 本文の最大表示行数を算出する。 */
export function computeMaxOpenQuestionsDisplayLines(terminalRows: number): number {
  const ratioCap = Math.floor(terminalRows * OPEN_QUESTIONS_PANE_MAX_HEIGHT_RATIO);
  return Math.max(1, Math.min(OPEN_QUESTIONS_PANE_MAX_DISPLAY_LINES, ratioCap));
}

/**
 * Open questions ペインタイトルを組み立てる。
 *
 * 質問を選択中は `(n/N)`、自由入力を選択中は質問総数だけを示す
 * 「未回答 N 件」を表示し、選択中の質問があるように読ませない。
 */
export function formatOpenQuestionsPaneTitle(
  selectedIndex: number,
  totalCount: number,
  generalSelected = false,
): { titleText: string; titleSuffix?: string } {
  if (totalCount === 0) {
    return { titleText: OPEN_QUESTIONS_PANE_TITLE };
  }

  if (generalSelected) {
    return {
      titleText: `${OPEN_QUESTIONS_PANE_TITLE}（未回答 ${totalCount} 件 · Shift+↑↓で質問選択）`,
    };
  }

  const titleText = `${OPEN_QUESTIONS_PANE_TITLE} (${selectedIndex + 1}/${totalCount}${OPEN_QUESTIONS_SELECTION_HINT})`;
  return { titleText };
}

function buildSelectedQuestionItem(
  question: OpenQuestion,
  contentWidth: number,
): OpenQuestionListItemRender {
  return {
    id: question.id,
    lines: buildQuestionDetailLines(
      question,
      `▸ ${question.id} [${question.responseType}] `,
      contentWidth,
    ),
    isSelected: true,
    compact: false,
  };
}

function buildQuestionDetailLines(
  question: OpenQuestion,
  headerPrefix: string,
  contentWidth: number,
): InlineMarkdownLine[] {
  const lines = wrapInlineMarkdownToWidth(
    buildPrefixedSegments(headerPrefix, question.question),
    contentWidth,
  );
  if (question.context) {
    lines.push(
      ...wrapInlineMarkdownToWidth(
        buildPrefixedSegments('    ', question.context),
        contentWidth,
      ),
    );
  }
  return lines;
}

function buildGeneralEntryItem(
  contentWidth: number,
  selected: boolean,
): OpenQuestionListItemRender {
  const prefix = selected ? '▸ ' : '  ';
  const lines = wrapInlineMarkdownToWidth(
    [
      { text: `${prefix}${OPEN_QUESTIONS_GENERAL_ENTRY_LABEL}` },
      { text: ' ' },
    ],
    contentWidth,
  );
  if (selected) {
    lines.push(
      ...wrapInlineMarkdownToWidth(
        [{ text: `    ${OPEN_QUESTIONS_GENERAL_ENTRY_DETAIL}` }],
        contentWidth,
      ),
    );
  }
  return {
    id: OPEN_QUESTIONS_GENERAL_ENTRY_ID,
    lines,
    isSelected: selected,
    compact: !selected,
    general: true,
  };
}

export interface BuildOpenQuestionListItemsOptions {
  /** 明示的に「自由入力」を選択しているか。 */
  generalSelected?: boolean;
  /** 一覧末尾に「自由入力」項目を加えるか。通常は未回答が 1 件以上のとき true。 */
  includeGeneral?: boolean;
}

export function buildOpenQuestionListItems(
  openQuestions: OpenQuestion[],
  selectedIndex: number,
  contentWidth: number,
  options: BuildOpenQuestionListItemsOptions = {},
): OpenQuestionListItemRender[] {
  const generalSelected = options.generalSelected === true;
  const includeGeneral = options.includeGeneral === true;
  const items = openQuestions.map((question, index) => {
    if (index === selectedIndex && !generalSelected) {
      return buildSelectedQuestionItem(question, contentWidth);
    }

    const lines = buildQuestionDetailLines(
      question,
      `  ${question.id} [${question.responseType}] `,
      contentWidth,
    );
    const compactLines = lines.slice(0, OPEN_QUESTION_COMPACT_MAX_LINES);
    if (lines.length > compactLines.length) {
      const lastIndex = compactLines.length - 1;
      const lastLine = compactLines[lastIndex];
      if (lastLine) {
        compactLines[lastIndex] = truncateInlineMarkdownLineToWidth(
          lastLine,
          contentWidth,
        );
      }
    }

    return {
      id: question.id,
      lines: compactLines,
      isSelected: false,
      compact: true,
    };
  });

  if (includeGeneral) {
    items.push(buildGeneralEntryItem(contentWidth, generalSelected));
  }

  return items;
}

function buildPrefixedSegments(
  prefix: string,
  text: string,
): InlineMarkdownSegment[] {
  return [{ text: prefix }, ...parseInlineMarkdown(text)];
}

export function countOpenQuestionsDisplayLines(items: OpenQuestionListItemRender[]): number {
  return items.reduce((sum, item) => sum + item.lines.length, 0);
}

/**
 * Window the selected entry's full wrapped lines while keeping other
 * entries in their compact form. Selection is the item flagged
 * `isSelected` (question or the trailing general entry).
 *
 * 合計行数は `visibleLineCount` を超えない。選択項目は必ず 1 行以上残し、
 * 収まらない compact 項目は選択位置から遠いものから省く。
 */
export function resolveOpenQuestionsPaneViewport(params: {
  items: OpenQuestionListItemRender[];
  selectedIndex: number;
  visibleLineCount: number;
  linesFromTop: number;
}): OpenQuestionsPaneViewport {
  const { items } = params;
  const visibleLineCount = Math.max(1, Math.floor(params.visibleLineCount));
  const clampedIndex = clampOpenQuestionSelectionIndex(
    params.selectedIndex,
    items.length,
  );
  const flaggedIndex = items.findIndex((item) => item.isSelected);
  const activeIndex = flaggedIndex >= 0 ? flaggedIndex : clampedIndex;
  const selectedItem = items[activeIndex];

  // 選択項目を除く compact 項目を、選択位置から近い順に予算へ詰める。
  // 全体が予算に収まるときは従来どおりすべて残し、選択 detail に残りを割り当てる。
  const compactIndexes: number[] = [];
  for (let distance = 1; distance < items.length; distance += 1) {
    for (const candidateIndex of [activeIndex - distance, activeIndex + distance]) {
      if (candidateIndex < 0 || candidateIndex >= items.length) continue;
      if (candidateIndex === activeIndex) continue;
      compactIndexes.push(candidateIndex);
    }
  }
  const keptCompactIndexes = new Set<number>();
  let compactLineTotal = 0;
  for (const index of compactIndexes) {
    const lineCount = items[index]!.lines.length;
    // 選択項目のために最低 1 行を残す。
    if (compactLineTotal + lineCount > visibleLineCount - 1) {
      continue;
    }
    keptCompactIndexes.add(index);
    compactLineTotal += lineCount;
  }

  const selectedLineBudget = Math.max(1, visibleLineCount - compactLineTotal);
  const maxLinesFromTop = Math.max(
    0,
    (selectedItem?.lines.length ?? 0) - selectedLineBudget,
  );
  const linesFromTop = Math.max(
    0,
    Math.min(Math.floor(params.linesFromTop), maxLinesFromTop),
  );
  const slicedActiveLines = selectedItem
    ? selectedItem.lines.slice(linesFromTop, linesFromTop + selectedLineBudget)
    : [];

  const visibleItems = items
    .map((item, index) =>
      index === activeIndex
        ? { ...item, lines: slicedActiveLines }
        : item,
    )
    .filter((_item, index) => index === activeIndex || keptCompactIndexes.has(index));

  return {
    visibleItems,
    linesFromTop,
    maxLinesFromTop,
    canScrollUp: linesFromTop > 0,
    canScrollDown: linesFromTop < maxLinesFromTop,
    contentLineCount: countOpenQuestionsDisplayLines(visibleItems),
  };
}

export function advanceOpenQuestionsScrollOffset(
  linesFromTop: number,
  direction: 'up' | 'down',
  maxLinesFromTop: number,
): number {
  const current = Math.max(0, Math.min(Math.floor(linesFromTop), maxLinesFromTop));
  const delta = direction === 'up' ? -1 : 1;
  return Math.max(0, Math.min(current + delta, maxLinesFromTop));
}

export function resolveOpenQuestionsPaneLayout(params: {
  openQuestions: OpenQuestion[];
  selectedIndex: number;
  contentWidth: number;
  terminalRows: number;
  /** 明示的に「自由入力」を選択しているか。 */
  generalSelected?: boolean;
}): OpenQuestionsPaneLayout {
  const totalCount = params.openQuestions.length;
  const selectedIndex = clampOpenQuestionSelectionIndex(params.selectedIndex, totalCount);
  const { titleText, titleSuffix } = formatOpenQuestionsPaneTitle(
    selectedIndex,
    totalCount,
    params.generalSelected === true,
  );
  const generalSelected = params.generalSelected === true;

  if (totalCount === 0) {
    return {
      paneHeight: 0,
      titleText,
      titleSuffix,
      contentLineCount: 0,
      items: [],
      selectedIndex: 0,
    };
  }

  const maxContentLines = computeMaxOpenQuestionsDisplayLines(params.terminalRows);
  const fullItems = buildOpenQuestionListItems(
    params.openQuestions,
    selectedIndex,
    params.contentWidth,
    { generalSelected, includeGeneral: true },
  );
  const viewport = resolveOpenQuestionsPaneViewport({
    items: fullItems,
    selectedIndex: generalSelected ? fullItems.length - 1 : selectedIndex,
    visibleLineCount: maxContentLines,
    linesFromTop: 0,
  });
  const contentLineCount = Math.max(1, viewport.contentLineCount);

  const paneHeight = Math.max(
    OPEN_QUESTIONS_PANE_MIN_HEIGHT,
    PANE_BORDER_ROWS + contentLineCount,
  );

  return {
    paneHeight,
    titleText,
    titleSuffix,
    contentLineCount,
    items: fullItems,
    selectedIndex,
  };
}

export function clampOpenQuestionSelectionIndex(
  selectedIndex: number,
  questionCount: number,
): number {
  if (questionCount <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(selectedIndex, questionCount - 1));
}

/** 質問 ID 列の内容が等しいか（順序込み）。 */
export function areOpenQuestionIdListsEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export interface AdjustOpenQuestionSelectionParams {
  /** 直前の選択。 */
  current: OpenQuestionEntrySelection;
  /** 直前 render の質問 ID 列（順序込み）。 */
  previousIds: readonly string[];
  /** 今回 render の質問 ID 列。 */
  nextIds: readonly string[];
  /** 入力欄に下書きがあるか（`inputValue.length > 0`。trim しない）。 */
  hasDraft: boolean;
}

/**
 * 質問集合の変化に合わせて選択を調整する（#962）。
 *
 * - general は集合の増減で崩さず保持する。
 * - 質問なしから最初の質問が届いたとき、下書きがあれば general を確定し、
 *   書きかけの通常メッセージが新着への回答になるのを防ぐ。
 * - 選択中質問が存続するなら同じ ID を回答先として維持する（index ずれ防止）。
 * - 下書きありで選択中質問が消失したら general へ退避し、別質問へ下書きを転用しない。
 */
export function adjustOpenQuestionSelectionOnListChange(
  params: AdjustOpenQuestionSelectionParams,
): OpenQuestionEntrySelection {
  const { current, previousIds, nextIds, hasDraft } = params;

  // 明示・自動を問わず general は集合変化で保持する。
  if (current.kind === 'general') {
    return current;
  }

  const arrival = previousIds.length === 0 && nextIds.length > 0;
  if (arrival && hasDraft) {
    return { kind: 'general' };
  }

  const previousSelectedId = previousIds[current.index];

  // 選択中 question の消失（全消失を含む）。下書きは別質問へ転用せず general へ退避する。
  if (previousSelectedId !== undefined && !nextIds.includes(previousSelectedId)) {
    if (hasDraft) {
      return { kind: 'general' };
    }
    return { kind: 'question', index: 0 };
  }

  if (nextIds.length === 0) {
    return current;
  }

  if (previousSelectedId !== undefined) {
    const remappedIndex = nextIds.indexOf(previousSelectedId);
    return { kind: 'question', index: remappedIndex };
  }

  return {
    kind: 'question',
    index: clampOpenQuestionSelectionIndex(current.index, nextIds.length),
  };
}

export function advanceOpenQuestionSelection(
  selectedIndex: number,
  direction: 'up' | 'down',
  questionCount: number,
): number {
  if (questionCount <= 0) {
    return 0;
  }
  if (direction === 'up') {
    return selectedIndex <= 0 ? questionCount - 1 : selectedIndex - 1;
  }
  return selectedIndex >= questionCount - 1 ? 0 : selectedIndex + 1;
}

/**
 * 質問一覧末尾の「自由入力」を含めた選択軸。
 *
 * 未回答が 1 件以上あるとき、エントリは `[質問..., 自由入力]` の
 * `questionCount + 1` 個。質問 index と「自由入力」は排他的な union で表し、
 * 組み合わせの矛盾を型で防ぐ。端点の循環は `advanceOpenQuestionSelection`
 * と同規則。
 */
export type OpenQuestionEntrySelection =
  | { kind: 'question'; index: number }
  | { kind: 'general' };

export function advanceOpenQuestionEntrySelection(
  selection: OpenQuestionEntrySelection,
  direction: 'up' | 'down',
  questionCount: number,
): OpenQuestionEntrySelection {
  if (questionCount <= 0) {
    return selection;
  }
  const entryCount = questionCount + 1;
  const current =
    selection.kind === 'general'
      ? questionCount
      : Math.max(0, Math.min(selection.index, questionCount - 1));
  const next = advanceOpenQuestionSelection(current, direction, entryCount);
  return next >= questionCount
    ? { kind: 'general' }
    : { kind: 'question', index: next };
}
