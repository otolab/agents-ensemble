import { Box, Text, useBoxMetrics, useInput } from 'ink';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import stringWidth from 'string-width';
import {
  getTuiOpenQuestions,
  type TuiViewModel,
  type TuiViewSnapshot,
} from './tui-view-model.js';
import type { WorkerDisplayState, WorkerDisplayStatus } from '../display/session-display-state.js';
import { formatWorkerDisplayName } from './worker-display-name.js';
import {
  formatIssueLabel,
  formatOsc8Link,
  formatIssueReference,
  resolveOperatorInputDisplayMode,
  type IssueLinkMode,
} from './format-operator-context.js';
import {
  ACTIVITY_LOG_LABEL_COLORS,
  advanceActivityLogScrollOffset,
  buildActivityLogDisplayLines,
  preserveActivityLogScrollOffset,
  sliceActivityLogDisplayLines,
  type ActivityLogDisplayLine,
  type ActivityLogEntry,
  type ActivityLogLabel,
  type ActivityLogScrollAction,
} from './activity-log.js';
import type { OperatorInputSubmitOptions } from '@agents-ensemble/core';
import {
  advanceOpenQuestionEntrySelection,
  advanceOpenQuestionsScrollOffset,
  adjustOpenQuestionSelectionOnListChange,
  areOpenQuestionIdListsEqual,
  resolveOpenQuestionsPaneViewport,
  resolveOpenQuestionsPaneLayout,
  type OpenQuestionEntrySelection,
  type OpenQuestionsPaneLayout,
  type OpenQuestionsPaneViewport,
} from './open-questions-pane.js';
import {
  INPUT_PANE_TITLE,
  INPUT_PANE_BORDER_COLOR,
  INPUT_PANE_HINT_COLOR,
  MAIN_PANE_TITLE,
  OPERATOR_INPUT_PROMPT,
  PANE_BORDER_ROWS,
  PANE_PADDING_X,
  ROUND_BORDER_WIDTH,
  WORKER_PANE_TITLE,
} from './tui-layout-constants.js';
import { OperatorTextArea } from './operator-text-area.js';
import {
  advanceOperatorCommandSelection,
  getOperatorCommandSuggestionLines,
  getOperatorCommandSuggestions,
} from './operator-command-suggestions.js';
import {
  advanceOpenQuestionAnswerSuggestionSelection,
  getOpenQuestionAnswerSuggestionLines,
  getOpenQuestionAnswerSuggestions,
} from './open-question-answer-suggestions.js';
import { TitledBorderPane } from './titled-border-pane.js';
import { messageQueueLines, messageQueuePageSize } from './message-queue-lines.js';
import { resolveInputContentLayout } from './input-content-layout.js';
import {
  computeInputPaneHeight,
  computeOperatorInputCursorX,
  computeOperatorInputCursorY,
  computeOrchestrationLogVisibleLineCount,
} from './compute-operator-input-cursor-y.js';
import { computeWorkerPaneHeight, resolvePaneHeights } from './pane-layout.js';
import {
  computeMaxInputDisplayLines,
  computeTextAreaDisplayLineCount,
  getVisibleOperatorPrompt,
  isCursorAtVisualBoundary,
  trimBlankLinesOnly,
} from './operator-input-layout.js';
import { OperatorInputHistory } from './operator-input-history.js';
import { getPaneContentWidth, wrapTextToWidth } from './wrap-text-to-width.js';
import {
  buildRecoveryInspectionLines,
  RecoveryInspectionPane,
} from './recovery-inspection-pane.js';
import type { InlineMarkdownSegment } from '../inline-markdown.js';
import {
  useTuiTerminalSize,
  type TuiTerminalSizeStore,
} from './tui-terminal-size.js';

const workerTextGraphemeSegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
const workerAnsiSequencePattern =
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-_])|\u009B[0-?]*[ -/]*[@-~]|\u009D[^\u0007\u009C]*(?:\u0007|\u009C)/g;

export interface IssueSessionTuiProps {
  viewModel: TuiViewModel;
  onSubmit: (text: string, options?: OperatorInputSubmitOptions) => void;
  onRecoveryInspectionDismiss?: () => void;
  issueUrl?: string;
  issueLinkMode?: IssueLinkMode;
  terminalSizeStore?: TuiTerminalSizeStore;
}

function usePaneContentWidth(columns: number): number {
  return getPaneContentWidth({
    columns,
    paddingX: PANE_PADDING_X,
    borderWidth: ROUND_BORDER_WIDTH,
  });
}

export function WrappedTextLines({
  text,
  width,
  dimColor = false,
  color,
  issueUrl,
  issueLinkMode = 'label',
}: {
  text: string;
  width: number;
  dimColor?: boolean;
  color?: string;
  issueUrl?: string;
  issueLinkMode?: IssueLinkMode;
}) {
  const lines = wrapTextToWidth(text, width);
  const issueLabel = issueUrl ? formatIssueLabel(issueUrl) : undefined;
  const issueLink =
    issueUrl && issueLabel && issueLinkMode === 'osc8'
      ? formatIssueReference(issueUrl, 'osc8')
      : undefined;
  return (
    <>
      {lines.map((line, index) => (
        <Text key={`${index}-${line}`} color={color} dimColor={dimColor}>
          {index === 0 && issueLink && issueLabel && line.startsWith(issueLabel) ? (
            <>
              <Text>{issueLink}</Text>
              <Text>{line.slice(issueLabel.length)}</Text>
            </>
          ) : (
            line
          )}
        </Text>
      ))}
    </>
  );
}

function renderActivityLogLabel(label: ActivityLogLabel): ReactNode {
  if (label === 'harness') {
    return (
      <Text color="yellow" dimColor>
        [{label}]
      </Text>
    );
  }

  const color = ACTIVITY_LOG_LABEL_COLORS[label];
  return color ? <Text color={color}>[{label}]</Text> : <Text>[{label}]</Text>;
}

/** 共通 segment 列を Ink のネスト Text に変換する。 */
export function renderInlineMarkdownSegments(
  segments: InlineMarkdownSegment[],
  issueLinkMode: IssueLinkMode = 'label',
): ReactNode {
  if (segments.length === 0) {
    return <Text> </Text>;
  }

  return segments.map((segment, index) => (
    <Text
      key={`${index}-${segment.text}-${segment.href ?? ''}`}
      bold={segment.bold}
      color={segment.code ? 'yellow' : segment.href !== undefined ? 'blue' : undefined}
      underline={segment.href !== undefined}
    >
      {segment.href !== undefined && issueLinkMode === 'osc8'
        ? formatOsc8Link(segment.text, segment.href)
        : segment.text}
    </Text>
  ));
}

export function ActivityLogDisplayLineRow({
  line,
  issueLinkMode = 'label',
}: {
  line: ActivityLogDisplayLine;
  issueLinkMode?: IssueLinkMode;
}) {
  if (line.layout === 'separator') {
    return <Text> </Text>;
  }

  if (line.layout === 'body-row') {
    // Ink は空 <Text> の行高 0 になる。separator と同様スペース 1 文字で可視の空行にする。
    return <Text>{renderInlineMarkdownSegments(line.segments, issueLinkMode)}</Text>;
  }

  if (line.layout === 'label-row') {
    if (line.label === 'separator') {
      return <Text> </Text>;
    }
    return <Text>{renderActivityLogLabel(line.label)}</Text>;
  }

  if (line.label === 'separator') {
    return <Text> </Text>;
  }

  return (
    <Text>
      {renderActivityLogLabel(line.label)}
      <Text> {renderInlineMarkdownSegments(line.segments, issueLinkMode)}</Text>
    </Text>
  );
}

function formatConductorWorkerStatusLine(
  name: string,
  worker: { kind: string; status: WorkerDisplayStatus; activity?: string },
): string {
  if (worker.kind === 'conductor') {
    if (worker.status === 'running') {
      const label = worker.activity ?? 'thinking';
      return `conductor: ${label}`;
    }
    return `conductor: ${worker.status}`;
  }
  const displayName = formatWorkerDisplayName(name, worker.kind);
  if (worker.status === 'running' && worker.activity) {
    return `${displayName}: running (${worker.activity})`;
  }
  return `${displayName}: ${worker.status}`;
}

function truncateWorkerStatusLine(line: string, width: number): string {
  if (stringWidth(line) <= width) {
    return line;
  }

  const ellipsis = '…';
  const contentWidth = Math.max(0, width - stringWidth(ellipsis));
  let visibleWidth = 0;
  let truncated = '';

  for (const { segment } of workerTextGraphemeSegmenter.segment(line)) {
    const segmentWidth = stringWidth(segment);
    if (visibleWidth + segmentWidth > contentWidth) {
      break;
    }
    truncated += segment;
    visibleWidth += segmentWidth;
  }
  return `${truncated}${ellipsis}`;
}

function stripWorkerAnsiSequences(text: string): string {
  return text
    .replace(workerAnsiSequencePattern, '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '');
}

function fitWorkerStatusLine(
  name: string,
  worker: { kind: string; status: WorkerDisplayStatus; activity?: string },
  width: number,
): string {
  const safeName = stripWorkerAnsiSequences(name);
  const safeWorker = {
    ...worker,
    kind: stripWorkerAnsiSequences(worker.kind),
    ...(worker.activity !== undefined
      ? { activity: stripWorkerAnsiSequences(worker.activity) }
      : {}),
  };
  const line = formatConductorWorkerStatusLine(safeName, safeWorker);
  if (stringWidth(line) <= width) {
    return `${line}${' '.repeat(width - stringWidth(line))}`;
  }

  if (safeWorker.kind === 'conductor') {
    const truncated = truncateWorkerStatusLine(line, width);
    return `${truncated}${' '.repeat(Math.max(0, width - stringWidth(truncated)))}`;
  }

  const statusSuffix = `: ${safeWorker.status}`;
  if (width <= stringWidth(statusSuffix)) {
    const truncated = truncateWorkerStatusLine(line, width);
    return `${truncated}${' '.repeat(Math.max(0, width - stringWidth(truncated)))}`;
  }
  const displayName = formatWorkerDisplayName(safeName, safeWorker.kind);
  const displayNameWidth = width - stringWidth(statusSuffix);
  let fittedLine = `${truncateWorkerStatusLine(displayName, displayNameWidth)}${statusSuffix}`;

  if (safeWorker.status === 'running' && safeWorker.activity) {
    const activityWidth = width - stringWidth(fittedLine) - stringWidth(' ()');
    if (activityWidth > 0) {
      fittedLine += ` (${truncateWorkerStatusLine(safeWorker.activity, activityWidth)})`;
    }
  }

  const fittedWidth = stringWidth(fittedLine);
  return `${fittedLine}${' '.repeat(Math.max(0, width - fittedWidth))}`;
}

function formatWorkerTokenCount(value: number): string {
  const units = ['', 'k', 'M', 'B', 'T'];
  let scaled = value;
  let unit = 0;
  while (scaled >= 1000 && unit < units.length - 1) {
    scaled /= 1000;
    unit++;
  }
  // Do not show 1000k at a rounding boundary.
  if (unit > 0 && scaled >= 999.95 && unit < units.length - 1) {
    scaled /= 1000;
    unit++;
  }
  return unit === 0 ? String(scaled) : `${scaled.toFixed(1).replace(/\.0$/, '')}${units[unit]}`;
}

function formatDisplayCost(amountUsd: number): string {
  return amountUsd < 10 ? amountUsd.toFixed(2) : amountUsd.toFixed(1).replace(/\.0$/, '');
}

function fitWorkerLineWithUsage(worker: WorkerDisplayState, width: number, fitStatus: (width: number) => string): string {
  if (!worker.tokenTotals || worker.tokenTotals.inputTokens === null || worker.tokenTotals.outputTokens === null) return fitStatus(width);
  const baseUsage = `in ${formatWorkerTokenCount(worker.tokenTotals.inputTokens)} / out ${formatWorkerTokenCount(worker.tokenTotals.outputTokens)}`;
  // Cost is the first segment dropped when the terminal is narrow.
  const costSuffix = worker.tokenTotals.cost
    ? ` / ${worker.tokenTotals.cost.kind === 'estimated' ? '~' : ''}$${formatDisplayCost(worker.tokenTotals.cost.amountUsd)}${worker.tokenTotals.cost.kind === 'estimated' && worker.tokenTotals.cost.estimatedCostIgnoresTiers ? ' (base)' : ''}`
    : '';
  const usage = stringWidth(baseUsage) + stringWidth(costSuffix) <= width
    ? `${baseUsage}${costSuffix}`
    : baseUsage;
  if (stringWidth(usage) > width) {
    return width <= 1 ? '…' : `…${usage.slice(-(width - 1))}`;
  }
  const leftWidth = width - stringWidth(usage);
  if (leftWidth <= 1) return `${' '.repeat(leftWidth)}${usage}`;
  const status = fitStatus(leftWidth - 1);
  return `${status}${' '.repeat(Math.max(0, leftWidth - 1 - stringWidth(status)))} ${usage}`;
}

function sortWorkerEntries(
  entries: [string, { kind: string; status: WorkerDisplayStatus }][],
): [string, { kind: string; status: WorkerDisplayStatus }][] {
  return [...entries].sort(([nameA], [nameB]) => {
    if (nameA === 'conductor') {
      return -1;
    }
    if (nameB === 'conductor') {
      return 1;
    }
    return nameA.localeCompare(nameB);
  });
}

export function WorkerStatusPane({
  now,
  workers,
  dispatchHold,
  conductorStatus,
  height,
  terminalColumns,
  issueUrl,
  issueLinkMode = 'label',
}: {
  now: number;
  workers: TuiViewSnapshot['displayState']['workers'];
  dispatchHold?: TuiViewSnapshot['displayState']['dispatchHold'];
  conductorStatus?: TuiViewSnapshot['conductorStatus'];
  height?: number;
  terminalColumns?: number;
  issueUrl?: string;
  issueLinkMode?: IssueLinkMode;
}) {
  const visibleWorkers = conductorStatus && !workers.conductor
    ? { ...workers, conductor: { kind: 'conductor', status: 'idle' as const } }
    : workers;
  const entries = sortWorkerEntries(Object.entries(visibleWorkers));
  const paneHeight = height ?? computeWorkerPaneHeight(entries.length);
  const statusLineWidth = usePaneContentWidth(terminalColumns ?? process.stdout.columns ?? 80);
  const issueTitleRight = issueUrl ? formatIssueLabel(issueUrl) : undefined;
  const dispatchHoldSuffix =
    dispatchHold && (dispatchHold.hold || dispatchHold.heldEventCount > 0)
      ? ` — conductor dispatch 保留中（${dispatchHold.heldEventCount} 件）`
      : undefined;
  return (
    <TitledBorderPane
      title={WORKER_PANE_TITLE}
      titleSuffix={dispatchHoldSuffix}
      titleRight={issueTitleRight}
      titleRightIssueUrl={issueUrl}
      titleRightLinkMode={issueLinkMode}
      borderStyle="round"
      borderColor="cyan"
      paddingX={PANE_PADDING_X}
      height={paneHeight}
      terminalColumns={terminalColumns}
    >
      {entries.length === 0 ? (
        <Text dimColor>(待機中)</Text>
      ) : (
        entries.map(([name, worker]) => (
          <Text key={name}>{fitWorkerLineWithUsage(worker, statusLineWidth, (width) => {
            if (name !== 'conductor' || !conductorStatus) return fitWorkerStatusLine(name, worker, width);
            const elapsed = ` (${Math.max(0, Math.floor((now - conductorStatus.since) / 1000))}s)`;
            const label = `conductor: ${stripWorkerAnsiSequences(conductorStatus.text)}`;
            return width > stringWidth(elapsed)
              ? `${truncateWorkerStatusLine(label, width - stringWidth(elapsed))}${elapsed}`
              : truncateWorkerStatusLine(`${label}${elapsed}`, width);
          })}</Text>
        ))
      )}
    </TitledBorderPane>
  );
}

function OrchestrationPane({
  activityLog,
  contentWidth,
  paneHeight,
  linesFromBottom,
  terminalColumns,
  issueLinkMode,
}: {
  activityLog: ActivityLogEntry[];
  contentWidth: number;
  paneHeight: number;
  linesFromBottom: number;
  terminalColumns: number;
  issueLinkMode: IssueLinkMode;
}) {
  const logAreaRef = useRef(null);
  const { height: measuredLogAreaHeight, hasMeasured } = useBoxMetrics(logAreaRef);
  const pinnedToBottom = linesFromBottom === 0;
  const scrollHint = pinnedToBottom
    ? undefined
    : ' (PgUp/PgDn でスクロール · 最新へは End · 入力中は Ctrl+PgUp/PgDn)';
  const estimatedLogLineCount = computeOrchestrationLogVisibleLineCount(paneHeight);
  const visibleCount =
    hasMeasured && measuredLogAreaHeight > 0
      ? Math.max(1, Math.floor(measuredLogAreaHeight))
      : estimatedLogLineCount;
  const displayLines = useMemo(
    () => buildActivityLogDisplayLines(activityLog, contentWidth),
    [activityLog, contentWidth],
  );
  const visibleLines = sliceActivityLogDisplayLines(
    displayLines,
    visibleCount,
    linesFromBottom,
  );

  return (
    <TitledBorderPane
      title={MAIN_PANE_TITLE}
      titleSuffix={scrollHint}
      borderStyle="round"
      borderColor="green"
      paddingX={PANE_PADDING_X}
      height={paneHeight}
      terminalColumns={terminalColumns}
    >
      <Box ref={logAreaRef} flexGrow={1} flexDirection="column" overflow="hidden">
        {activityLog.length === 0 ? (
          <Text dimColor>(活動ログなし)</Text>
        ) : (
          visibleLines.map((line, index) => (
            <ActivityLogDisplayLineRow
              key={`log-line-${index}`}
              line={line}
              issueLinkMode={issueLinkMode}
            />
          ))
        )}
      </Box>
    </TitledBorderPane>
  );
}

export function OpenQuestionsPane({
  layout,
  viewport,
  terminalColumns,
  issueLinkMode = 'label',
}: {
  layout: OpenQuestionsPaneLayout;
  viewport: OpenQuestionsPaneViewport;
  terminalColumns?: number;
  issueLinkMode?: IssueLinkMode;
}) {
  if (layout.paneHeight === 0 || layout.items.length === 0) {
    return null;
  }

  const scrollIndicators = `${viewport.canScrollUp ? '↑' : ''}${viewport.canScrollDown ? '↓' : ''}`;
  const scrollHint =
    viewport.maxLinesFromTop > 0
      ? `Shift/Alt+PgUp/PgDnでスクロール ${scrollIndicators}`
      : undefined;
  const titleSuffixParts = [layout.titleSuffix, scrollHint].filter(Boolean);
  const titleSuffix =
    titleSuffixParts.length > 0
      ? ` · ${titleSuffixParts.join(' · ')}`
      : undefined;

  return (
    <TitledBorderPane
      title={layout.titleText}
      titleSuffix={titleSuffix}
      borderStyle="round"
      borderColor="magenta"
      paddingX={PANE_PADDING_X}
      height={layout.paneHeight}
      terminalColumns={terminalColumns}
      titleBold={false}
    >
      {viewport.visibleItems.flatMap((item) =>
        item.lines.map((line, lineIndex) => (
          <Text
            key={`${item.id}-${lineIndex}`}
            dimColor={item.compact && !item.isSelected}
          >
            {renderInlineMarkdownSegments(line, issueLinkMode)}
          </Text>
        )),
      )}
    </TitledBorderPane>
  );
}

export function IssueSessionTui({
  viewModel,
  onSubmit,
  onRecoveryInspectionDismiss,
  issueUrl,
  issueLinkMode = 'osc8',
  terminalSizeStore,
}: IssueSessionTuiProps) {
  const snapshot = useSyncExternalStore(
    viewModel.subscribe,
    viewModel.getSnapshot,
    viewModel.getSnapshot,
  );
  const [inputValue, setInputValue] = useState('');
  const [queueOffset, setQueueOffset] = useState(0);
  const [inputCursorPosition, setInputCursorPosition] = useState<[number, number]>([0, 0]);
  const inputHistoryRef = useRef(new OperatorInputHistory());
  const [linesFromBottom, setLinesFromBottom] = useState(0);
  const [recoveryLinesFromBottom, setRecoveryLinesFromBottom] = useState(0);
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
  const [selectedAnswerSuggestionIndex, setSelectedAnswerSuggestionIndex] = useState(0);
  const [selection, setSelection] = useState<OpenQuestionEntrySelection>({ kind: 'question', index: 0 });
  // 質問 ID 列の前回値は ref で保持する。render 中の state 調整と、送信時の
  // 再計算の両方から同じ「前回値」を参照するため。
  const seenIdsRef = useRef<string[]>([]);
  // 送信ハンドラは直近 commit の closure を掴むため、新着到着など同じ render で
  // Enter が届くと古い選択を読みうる。render 中に確定した実効選択を ref に置き、
  // 送信時は最新 snapshot の ID 列と突き合わせて再計算する。
  const effectiveSelectionRef = useRef<OpenQuestionEntrySelection>({ kind: 'question', index: 0 });
  const selectedQuestionIndex = selection.kind === 'question' ? selection.index : 0;
  const generalSelected = selection.kind === 'general';
  const [openQuestionLinesFromTop, setOpenQuestionLinesFromTop] = useState(0);
  const [hiddenAnswerSuggestionQuestionId, setHiddenAnswerSuggestionQuestionId] =
    useState<string>();
  const previousActivityLogRef = useRef(snapshot.activityLog);
  const previousDisplayLineCountRef = useRef(0);
  const terminalSize = useTuiTerminalSize(terminalSizeStore);
  const { columns: terminalColumns, rows: terminalRows } = terminalSize;
  // Keep one row outside the live frame. Ink clears the whole terminal when
  // leaving a fullscreen frame; reserving a row avoids that scrollback-clearing
  // branch while preserving the main-screen layout.
  const liveFrameRows = Math.max(1, terminalRows - 1);
  const statusClockEnabled =
    snapshot.conductorStatus !== undefined &&
    !(snapshot.recoveryInspection && liveFrameRows < PANE_BORDER_ROWS * 2 + 2);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!statusClockEnabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [statusClockEnabled]);
  const contentWidth = usePaneContentWidth(terminalColumns);
  const operatorPrompt = OPERATOR_INPUT_PROMPT;
  const maxInputDisplayLines = computeMaxInputDisplayLines(liveFrameRows);
  const openQuestions = getTuiOpenQuestions(snapshot);
  const openQuestionIds = openQuestions.map((question) => question.id);
  // 質問集合の変化に合わせて選択を調整する。effect の commit 後更新だと
  // 新着描画直後の Enter が古い選択を読む窓がありうるため、render 中に同じ
  // commit で確定させる（React の state 調整パターン）。下書き有無はこの時点の
  // `inputValue` を使う。
  let effectiveSelection = selection;
  if (!areOpenQuestionIdListsEqual(seenIdsRef.current, openQuestionIds)) {
    effectiveSelection = adjustOpenQuestionSelectionOnListChange({
      current: selection,
      previousIds: seenIdsRef.current,
      nextIds: openQuestionIds,
      hasDraft: inputValue.length > 0,
    });
    seenIdsRef.current = openQuestionIds;
    setSelection(effectiveSelection);
  }
  effectiveSelectionRef.current = effectiveSelection;
  const openQuestionsLayout = useMemo(
    () =>
      resolveOpenQuestionsPaneLayout({
        openQuestions,
        selectedIndex: selectedQuestionIndex,
        contentWidth,
        terminalRows: liveFrameRows,
        generalSelected,
      }),
    [openQuestions, selectedQuestionIndex, contentWidth, liveFrameRows, generalSelected],
  );
  const selectedQuestion = generalSelected
    ? undefined
    : openQuestions[openQuestionsLayout.selectedIndex];
  const commandSuggestions = getOperatorCommandSuggestions(inputValue);
  const commandSuggestionLines = getOperatorCommandSuggestionLines(
    inputValue,
    contentWidth,
    selectedCommandIndex,
  );
  const operatorInputDisplay = resolveOperatorInputDisplayMode({
    openQuestions,
    selection: selectedQuestion
      ? {
          id: selectedQuestion.id,
          index: openQuestionsLayout.selectedIndex,
          total: openQuestions.length,
        }
      : undefined,
    shuttingDown: snapshot.shuttingDown,
    generalSelected,
  });
  const isSlashInput = /^[\t ]*\//u.test(inputValue);
  const answerSuggestions =
    operatorInputDisplay.mode === 'withQuestions' &&
    !snapshot.shuttingDown &&
    !generalSelected &&
    !isSlashInput &&
    selectedQuestion?.id !== hiddenAnswerSuggestionQuestionId
      ? getOpenQuestionAnswerSuggestions(inputValue, selectedQuestion)
      : [];
  const answerSuggestionLines = getOpenQuestionAnswerSuggestionLines(
    answerSuggestions,
    contentWidth,
    selectedAnswerSuggestionIndex,
  );
  const openQuestionsPaneHeight =
    operatorInputDisplay.mode === 'withQuestions' ? openQuestionsLayout.paneHeight : 0;
  const workerPaneHeight = computeWorkerPaneHeight(
    Object.keys(snapshot.displayState.workers).length + (snapshot.conductorStatus && !snapshot.displayState.workers.conductor ? 1 : 0),
  );
  const queuedMessages = snapshot.operatorContext?.queuedMessages ?? [];
  const desiredQueueRows = queuedMessages.length === 0 ? 0 :
    1 + Math.min(queuedMessages.length, Math.max(1, Math.floor(terminalRows / 4) - 2));
  const hintLines = operatorInputDisplay.hintLines.flatMap((line) =>
    wrapTextToWidth(line, contentWidth));
  const suggestionLines = [...commandSuggestionLines, ...answerSuggestionLines];
  const inputDisplayLineCount = computeTextAreaDisplayLineCount(
    inputValue, contentWidth, stringWidth(getVisibleOperatorPrompt(operatorPrompt, contentWidth)),
    inputCursorPosition, !snapshot.shuttingDown,
  );
  const desiredInputLines = Math.min(inputDisplayLineCount, maxInputDisplayLines);
  const inputPaneHeight = computeInputPaneHeight({
    hintLineCount: hintLines.length + suggestionLines.length + desiredQueueRows,
    inputDisplayLineCount: desiredInputLines,
  });
  const paneHeights = resolvePaneHeights({
    liveFrameRows,
    workerPaneHeight,
    activityPaneHeight:
      liveFrameRows -
      workerPaneHeight -
      openQuestionsPaneHeight -
      inputPaneHeight,
    openQuestionsPaneHeight,
    inputPaneHeight,
  });
  const inputLayout = resolveInputContentLayout({
    paneHeight: paneHeights.inputPaneHeight,
    inputLines: desiredInputLines,
    hasQueue: queuedMessages.length > 0,
    desiredQueueRows,
    hintLines: hintLines.length,
    suggestionLines: suggestionLines.length,
  });
  const queueLines = messageQueueLines(
    queuedMessages, contentWidth, inputLayout.queueRows, queueOffset,
  );
  const visibleHints = hintLines.slice(0, inputLayout.hintLines);
  const selectedSuggestion = suggestionLines.findIndex((line) => line.isSelected);
  const suggestionStart = Math.max(0, Math.min(
    selectedSuggestion, suggestionLines.length - inputLayout.suggestionLines,
  ));
  const visibleSuggestions = suggestionLines.slice(
    suggestionStart, suggestionStart + inputLayout.suggestionLines,
  );
  const suggestionsVisible = visibleSuggestions.length > 0;
  const hintLineCount = visibleHints.length + visibleSuggestions.length + queueLines.length;
  const visibleInputDisplayLineCount = inputLayout.inputLines;
  const openQuestionViewport = resolveOpenQuestionsPaneViewport({
    items: openQuestionsLayout.items,
    selectedIndex: generalSelected
      ? openQuestionsLayout.items.length - 1
      : openQuestionsLayout.selectedIndex,
    visibleLineCount: Math.max(
      1,
      paneHeights.openQuestionsPaneHeight - PANE_BORDER_ROWS,
    ),
    linesFromTop: openQuestionLinesFromTop,
  });
  const { activityPaneHeight } = paneHeights;
  const visibleLineCount = computeOrchestrationLogVisibleLineCount(activityPaneHeight);
  const recoveryPaneHeight = snapshot.recoveryInspection
    ? liveFrameRows < PANE_BORDER_ROWS * 2 + 2
      ? liveFrameRows
      : activityPaneHeight
    : activityPaneHeight;
  const recoveryVisibleLineCount =
    computeOrchestrationLogVisibleLineCount(recoveryPaneHeight);
  const displayLineCount = useMemo(
    () => buildActivityLogDisplayLines(snapshot.activityLog, contentWidth).length,
    [snapshot.activityLog, contentWidth],
  );
  const maxLinesFromBottom = Math.max(0, displayLineCount - visibleLineCount);
  const cursorStart = {
    x: computeOperatorInputCursorX(operatorPrompt),
    y: computeOperatorInputCursorY({
      terminalRows: liveFrameRows,
      hintLineCount,
      inputDisplayLineCount: visibleInputDisplayLineCount,
      openQuestionsPaneHeight: paneHeights.openQuestionsPaneHeight,
      workerPaneHeight: paneHeights.workerPaneHeight,
      activityPaneHeight,
      cursorLineOffset: 0,
    }),
  };

  useEffect(() => {
    const previousActivityLog = previousActivityLogRef.current;
    const previousDisplayLineCount = previousDisplayLineCountRef.current;
    const activityLogAppended = snapshot.activityLog !== previousActivityLog;
    previousActivityLogRef.current = snapshot.activityLog;
    previousDisplayLineCountRef.current = displayLineCount;

    setLinesFromBottom((current) => {
      if (!activityLogAppended) {
        return Math.min(Math.max(0, current), maxLinesFromBottom);
      }
      return preserveActivityLogScrollOffset(
        current,
        previousDisplayLineCount,
        displayLineCount,
        maxLinesFromBottom,
      );
    });
  }, [displayLineCount, maxLinesFromBottom, snapshot.activityLog]);

  useEffect(() => {
    setOpenQuestionLinesFromTop(0);
  }, [selectedQuestion?.id]);

  useEffect(() => {
    setRecoveryLinesFromBottom(0);
  }, [snapshot.recoveryInspection?.title, snapshot.recoveryInspection?.text]);

  useEffect(() => {
    setSelectedAnswerSuggestionIndex(0);
  }, [selectedQuestion?.id]);

  const applyScrollAction = (action: ActivityLogScrollAction) => {
    if (snapshot.recoveryInspection) {
      const recoveryLineCount = buildRecoveryInspectionLines(
        snapshot.recoveryInspection,
        contentWidth,
      ).length;
      setRecoveryLinesFromBottom((current) =>
        advanceActivityLogScrollOffset(
          current,
          action,
          recoveryVisibleLineCount,
          Math.max(0, recoveryLineCount - recoveryVisibleLineCount),
        ),
      );
      return;
    }
    setLinesFromBottom((current) =>
      advanceActivityLogScrollOffset(
        current,
        action,
        visibleLineCount,
        maxLinesFromBottom,
      ),
    );
  };

  const moveQueue = (direction: 'previous' | 'next', wrap = false) => {
    const maxOffset = Math.max(0, queuedMessages.length - messageQueuePageSize(inputLayout.queueRows));
    setQueueOffset((current) => {
      const visibleOffset = Math.max(0, Math.min(current, maxOffset));
      if (wrap && direction === 'next' && visibleOffset === maxOffset) return 0;
      return Math.max(0, Math.min(
        visibleOffset + (direction === 'previous' ? -1 : 1), maxOffset,
      ));
    });
  };

  useInput((input, key) => {
    if (
      snapshot.recoveryInspection &&
      liveFrameRows < PANE_BORDER_ROWS * 2 + 2
    ) {
      if (key.escape) {
        if (onRecoveryInspectionDismiss) {
          onRecoveryInspectionDismiss();
        } else {
          viewModel.setRecoveryInspection(undefined);
        }
        setRecoveryLinesFromBottom(0);
      } else if (key.pageUp) {
        applyScrollAction('pageUp');
      } else if (key.pageDown) {
        applyScrollAction('pageDown');
      } else if (key.home) {
        applyScrollAction('home');
      } else if (key.end) {
        applyScrollAction('end');
      }
      return;
    }
    if (snapshot.recoveryInspection && key.escape) {
      if (onRecoveryInspectionDismiss) {
        onRecoveryInspectionDismiss();
      } else {
        viewModel.setRecoveryInspection(undefined);
      }
      setRecoveryLinesFromBottom(0);
      return;
    }
    if (
      key.ctrl && !key.shift && !key.meta && (input === 't' || input === 'g' || input === 'o') &&
      queuedMessages.length > messageQueuePageSize(inputLayout.queueRows)
    ) {
      moveQueue(input === 't' ? 'previous' : 'next', input === 'o');
      return;
    }
    if (openQuestions.length > 0 && !key.ctrl && (key.meta || key.shift)) {
      if (key.pageUp) {
        setOpenQuestionLinesFromTop((current) =>
          advanceOpenQuestionsScrollOffset(
            current,
            'up',
            openQuestionViewport.maxLinesFromTop,
          ),
        );
        return;
      }
      if (key.pageDown) {
        setOpenQuestionLinesFromTop((current) =>
          advanceOpenQuestionsScrollOffset(
            current,
            'down',
            openQuestionViewport.maxLinesFromTop,
          ),
        );
        return;
      }
    }

    if (openQuestions.length > 0 && key.shift) {
      if (key.upArrow) {
        setSelection((current) =>
          advanceOpenQuestionEntrySelection(current, 'up', openQuestions.length),
        );
        setOpenQuestionLinesFromTop(0);
        return;
      }
      if (key.downArrow) {
        setSelection((current) =>
          advanceOpenQuestionEntrySelection(current, 'down', openQuestions.length),
        );
        setOpenQuestionLinesFromTop(0);
        return;
      }
    }

    if (suggestionsVisible && commandSuggestions.length > 0 && !key.ctrl && !key.shift && !key.meta) {
      if (key.upArrow) {
        setSelectedCommandIndex((current) =>
          advanceOperatorCommandSelection(current, 'up', commandSuggestions.length),
        );
        return;
      }
      if (key.downArrow) {
        setSelectedCommandIndex((current) =>
          advanceOperatorCommandSelection(current, 'down', commandSuggestions.length),
        );
        return;
      }
    }

    if (suggestionsVisible && answerSuggestions.length > 0 && !key.ctrl && !key.shift && !key.meta) {
      if (key.upArrow) {
        setSelectedAnswerSuggestionIndex((current) =>
          advanceOpenQuestionAnswerSuggestionSelection(
            current,
            'up',
            answerSuggestions.length,
          ),
        );
        return;
      }
      if (key.downArrow) {
        setSelectedAnswerSuggestionIndex((current) =>
          advanceOpenQuestionAnswerSuggestionSelection(
            current,
            'down',
            answerSuggestions.length,
          ),
        );
        return;
      }
    }

    if (
      !snapshot.shuttingDown &&
      !key.shift &&
      !key.ctrl &&
      !key.meta &&
      key.upArrow &&
      isCursorAtVisualBoundary(
        inputValue,
        inputCursorPosition,
        contentWidth,
        stringWidth(operatorPrompt),
        'up',
      )
    ) {
      const olderValue = inputHistoryRef.current.older(inputValue);
      if (olderValue !== undefined) {
        setInputValue(olderValue);
        const lines = olderValue.split('\n');
        setInputCursorPosition([lines.length - 1, lines.at(-1)?.length ?? 0]);
        setSelectedCommandIndex(0);
        setSelectedAnswerSuggestionIndex(0);
        setHiddenAnswerSuggestionQuestionId(undefined);
      }
      return;
    }

    if (
      !snapshot.shuttingDown &&
      !key.shift &&
      !key.ctrl &&
      !key.meta &&
      key.downArrow &&
      isCursorAtVisualBoundary(
        inputValue,
        inputCursorPosition,
        contentWidth,
        stringWidth(operatorPrompt),
        'down',
      )
    ) {
      const newerValue = inputHistoryRef.current.newer();
      if (newerValue !== undefined) {
        setInputValue(newerValue);
        const lines = newerValue.split('\n');
        setInputCursorPosition([lines.length - 1, lines.at(-1)?.length ?? 0]);
        setSelectedCommandIndex(0);
        setSelectedAnswerSuggestionIndex(0);
        setHiddenAnswerSuggestionQuestionId(undefined);
      }
      return;
    }

    const scrollWithModifier = key.ctrl;
    const scrollWithoutModifier = inputValue.length === 0;
    if (!scrollWithModifier && !scrollWithoutModifier) {
      return;
    }

    if (key.pageUp) {
      applyScrollAction('pageUp');
      return;
    }
    if (key.pageDown) {
      applyScrollAction('pageDown');
      return;
    }
    if (key.home) {
      applyScrollAction('home');
      return;
    }
    if (key.end) {
      applyScrollAction('end');
    }
  });

  const applyAnswerSuggestion = () => {
    const selectedSuggestion = answerSuggestions[selectedAnswerSuggestionIndex];
    if (!selectedQuestion || !selectedSuggestion) {
      return;
    }

    inputHistoryRef.current.abandonDeferredDraftOnInput();
    setInputValue(selectedSuggestion.value);
    setInputCursorPosition([0, selectedSuggestion.value.length]);
    setHiddenAnswerSuggestionQuestionId(selectedQuestion.id);
    setSelectedAnswerSuggestionIndex(0);
  };

  const handleSubmit = (value: string) => {
    if (snapshot.shuttingDown) {
      return;
    }

    // 候補補完の判定より先に、送信時点の最新の質問集合と選択を解決する。
    // 選択対象が消えていれば（general へ退避すべき場合）古い候補で本文を
    // 書き換えないよう、補完せずそのまま送信する。
    const currentOpenQuestions = getTuiOpenQuestions(viewModel.getSnapshot());
    const currentIds = currentOpenQuestions.map((question) => question.id);
    const submitSelection = areOpenQuestionIdListsEqual(seenIdsRef.current, currentIds)
      ? effectiveSelectionRef.current
      : adjustOpenQuestionSelectionOnListChange({
          current: effectiveSelectionRef.current,
          previousIds: seenIdsRef.current,
          nextIds: currentIds,
          hasDraft: value.length > 0,
        });
    // 送信時再計算した選択を、入力クリアより前に保存する。保存しないと次 render
    // で空入力として同じ集合変化を再処理し、回答モードへ戻ってしまう。
    if (submitSelection !== effectiveSelectionRef.current) {
      seenIdsRef.current = currentIds;
      effectiveSelectionRef.current = submitSelection;
      setSelection(submitSelection);
    }
    const targetQuestionId =
      submitSelection.kind === 'question'
        ? currentOpenQuestions[submitSelection.index]?.id
        : undefined;
    // 回答候補は、解決後の回答先が現在も回答モードで、候補の持ち主と一致する
    // ときだけ補完する。対象が消えた・変わった場合は古い候補で本文を変えない。
    // 空入力でも先頭候補を補完できるよう、空入力の early return より前に置く。
    if (
      targetQuestionId !== undefined &&
      targetQuestionId === selectedQuestion?.id &&
      suggestionsVisible &&
      answerSuggestions.length > 0
    ) {
      applyAnswerSuggestion();
      return;
    }

    const trimmed = trimBlankLinesOnly(value);
    if (!trimmed) {
      return;
    }

    onSubmit(
      trimmed,
      submitSelection.kind === 'general'
        ? { general: true }
        : targetQuestionId !== undefined
          ? { targetOpenQuestionId: targetQuestionId }
          : undefined,
    );
    inputHistoryRef.current.submit(trimmed);
    setInputValue('');
    setInputCursorPosition([0, 0]);
    setSelectedCommandIndex(0);
    setSelectedAnswerSuggestionIndex(0);
    setHiddenAnswerSuggestionQuestionId(undefined);
  };

  const handleInputChange = (value: string) => {
    inputHistoryRef.current.abandonDeferredDraftOnInput();
    setInputValue(value);
    setSelectedCommandIndex(0);
    setSelectedAnswerSuggestionIndex(0);
    setHiddenAnswerSuggestionQuestionId(undefined);
  };

  const handleSuggestionTab = (shift: boolean) => {
    if (shift) {
      return;
    }

    if (commandSuggestions.length > 0) {
      const selectedCommand = commandSuggestions[selectedCommandIndex];
      if (!selectedCommand) {
        return;
      }
      setInputValue(selectedCommand.name);
      setInputCursorPosition([0, selectedCommand.name.length]);
      setSelectedCommandIndex(0);
      return;
    }

    applyAnswerSuggestion();
  };

  return (
    <Box flexDirection="column" width={terminalColumns} height={liveFrameRows}>
      {snapshot.recoveryInspection &&
      liveFrameRows < PANE_BORDER_ROWS * 2 + 2 ? (
        <RecoveryInspectionPane
          inspection={snapshot.recoveryInspection}
          height={liveFrameRows}
          terminalColumns={terminalColumns}
          visibleLineCount={recoveryVisibleLineCount}
          linesFromBottom={recoveryLinesFromBottom}
        />
      ) : (
        <>
          <WorkerStatusPane
            now={now}
            workers={snapshot.displayState.workers}
            dispatchHold={snapshot.displayState.dispatchHold}
            conductorStatus={snapshot.conductorStatus}
            height={paneHeights.workerPaneHeight}
            terminalColumns={terminalColumns}
            issueUrl={issueUrl}
            issueLinkMode={issueLinkMode}
          />
          {snapshot.recoveryInspection ? (
            <RecoveryInspectionPane
              inspection={snapshot.recoveryInspection}
              height={recoveryPaneHeight}
              terminalColumns={terminalColumns}
              visibleLineCount={recoveryVisibleLineCount}
              linesFromBottom={recoveryLinesFromBottom}
            />
          ) : (
            <OrchestrationPane
              activityLog={snapshot.activityLog}
              contentWidth={contentWidth}
              paneHeight={paneHeights.activityPaneHeight}
              linesFromBottom={linesFromBottom}
              terminalColumns={terminalColumns}
              issueLinkMode={issueLinkMode}
            />
          )}
          {operatorInputDisplay.mode === 'withQuestions' ? (
            <OpenQuestionsPane
              layout={{
                ...openQuestionsLayout,
                paneHeight: paneHeights.openQuestionsPaneHeight,
              }}
              viewport={openQuestionViewport}
              terminalColumns={terminalColumns}
              issueLinkMode={issueLinkMode}
            />
          ) : null}
          <TitledBorderPane
            title={INPUT_PANE_TITLE}
            titleSuffix={queuedMessages.length > messageQueuePageSize(inputLayout.queueRows)
              ? ' Q:^T< ^O>' : undefined}
            borderStyle="single"
            borderColor={INPUT_PANE_BORDER_COLOR}
            paddingX={PANE_PADDING_X}
            height={paneHeights.inputPaneHeight}
            terminalColumns={terminalColumns}
          >
            {visibleHints.map((hintLine, index) => (
              <Text key={`context-hint-${index}`} color={INPUT_PANE_HINT_COLOR}>{hintLine}</Text>
            ))}
            {visibleSuggestions.map((line) => (
              <Text
                key={`suggestion-${line.id}`}
                color={line.isSelected ? 'cyan' : INPUT_PANE_HINT_COLOR}
                bold={line.isSelected}
              >
                {line.text}
              </Text>
            ))}
            {queueLines.map((line, index) => (
              <Text key={`message-queue-${index}`} color={INPUT_PANE_HINT_COLOR}>
                {line}
              </Text>
            ))}
            <OperatorTextArea
              value={inputValue}
              onChange={handleInputChange}
              onSubmit={handleSubmit}
              focus={!snapshot.shuttingDown}
              contentWidth={contentWidth}
              promptPrefix={operatorPrompt}
              maxDisplayLines={visibleInputDisplayLineCount}
              suggestionsActive={
                suggestionsVisible
              }
              onTab={
                suggestionsVisible
                  ? handleSuggestionTab
                  : undefined
              }
              cursorPosition={inputCursorPosition}
              onCursorChange={setInputCursorPosition}
              cursorStart={cursorStart}
            />
          </TitledBorderPane>
        </>
      )}
    </Box>
  );
}
