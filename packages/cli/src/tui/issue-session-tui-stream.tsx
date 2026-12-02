import { Box, Static, Text, useInput } from 'ink';
import stringWidth from 'string-width';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { OperatorInputSubmitOptions } from '@agents-ensemble/core';
import { getTuiOpenQuestions, type TuiViewModel } from './tui-view-model.js';
import {
  advanceOpenQuestionEntrySelection,
  advanceOpenQuestionsScrollOffset,
  adjustOpenQuestionSelectionOnListChange,
  areOpenQuestionIdListsEqual,
  resolveOpenQuestionsPaneViewport,
  resolveOpenQuestionsPaneLayout,
  type OpenQuestionEntrySelection,
} from './open-questions-pane.js';
import {
  INPUT_PANE_TITLE,
  INPUT_PANE_BORDER_COLOR,
  INPUT_PANE_HINT_COLOR,
  OPERATOR_INPUT_PROMPT,
  PANE_BORDER_ROWS,
  PANE_PADDING_X,
  ROUND_BORDER_WIDTH,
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
import {
  ActivityLogDisplayLineRow,
  OpenQuestionsPane,
  WorkerStatusPane,
} from './issue-session-tui.js';
import {
  computeInputPaneHeight,
  computeOperatorInputCursorX,
  computeStreamOperatorInputCursorY,
} from './compute-operator-input-cursor-y.js';
import {
  computeMaxInputDisplayLines,
  computeTextAreaDisplayLineCount,
  getVisibleOperatorPrompt,
  isCursorAtVisualBoundary,
  trimBlankLinesOnly,
} from './operator-input-layout.js';
import { OperatorInputHistory } from './operator-input-history.js';
import {
  resolveOperatorInputDisplayMode,
  type IssueLinkMode,
} from './format-operator-context.js';
import {
  advanceActivityLogScrollOffset,
  buildActivityLogDisplayLines,
  type ActivityLogEntry,
} from './activity-log.js';
import { getPaneContentWidth, wrapTextToWidth } from './wrap-text-to-width.js';
import { computeWorkerPaneHeight } from './pane-layout.js';
import { resolveStreamPaneHeights } from './stream-layout.js';
import { TitledBorderPane } from './titled-border-pane.js';
import {
  buildRecoveryInspectionLines,
  RecoveryInspectionPane,
} from './recovery-inspection-pane.js';
import { messageQueueLines, messageQueuePageSize } from './message-queue-lines.js';
import { resolveInputContentLayout } from './input-content-layout.js';
import {
  useTuiTerminalSize,
  type TuiTerminalSizeStore,
} from './tui-terminal-size.js';
import {
  createStreamScrollbackState,
  reduceStreamScrollback,
  type StreamScrollbackEvent,
} from './stream-scrollback.js';

export interface IssueSessionTuiStreamProps {
  viewModel: TuiViewModel;
  onSubmit: (text: string, options?: OperatorInputSubmitOptions) => void;
  onRecoveryInspectionDismiss?: () => void;
  issueUrl?: string;
  issueLinkMode?: IssueLinkMode;
  terminalSizeStore?: TuiTerminalSizeStore;
  /** Optional event injection point for a future terminal scrollback adapter. */
  scrollbackEvent?: StreamScrollbackEvent;
}

function useStreamContentWidth(columns: number): number {
  return getPaneContentWidth({
    columns,
    paddingX: PANE_PADDING_X,
    borderWidth: ROUND_BORDER_WIDTH,
  });
}

function useStreamActivityLogWidth(columns: number): number {
  return Math.max(1, columns);
}

function StaticActivityLog({
  activityLog,
  contentWidth,
  replayGeneration,
  issueLinkMode,
}: {
  activityLog: ActivityLogEntry[];
  contentWidth: number;
  replayGeneration: number;
  issueLinkMode: IssueLinkMode;
}) {
  return (
    <Static<ActivityLogEntry> key={replayGeneration} items={activityLog}>
      {(entry, index) => (
        <Box key={`activity-log-${index}`} flexDirection="column">
          {buildActivityLogDisplayLines([entry], contentWidth).map((line, lineIndex) => (
            <ActivityLogDisplayLineRow
              key={`activity-line-${index}-${lineIndex}`}
              line={line}
              issueLinkMode={issueLinkMode}
            />
          ))}
        </Box>
      )}
    </Static>
  );
}

export function IssueSessionTuiStream({
  viewModel,
  onSubmit,
  onRecoveryInspectionDismiss,
  issueUrl,
  issueLinkMode = 'osc8',
  terminalSizeStore,
  scrollbackEvent,
}: IssueSessionTuiStreamProps) {
  const snapshot = useSyncExternalStore(
    viewModel.subscribe,
    viewModel.getSnapshot,
    viewModel.getSnapshot,
  );
  const statusClockEnabled =
    snapshot.conductorStatus !== undefined && snapshot.recoveryInspection === undefined;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!statusClockEnabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [statusClockEnabled]);
  const [inputValue, setInputValue] = useState('');
  const [queueOffset, setQueueOffset] = useState(0);
  const [inputCursorPosition, setInputCursorPosition] = useState<[number, number]>([0, 0]);
  const inputHistoryRef = useRef(new OperatorInputHistory());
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
  const [scrollbackState, setScrollbackState] = useState(() =>
    createStreamScrollbackState(snapshot.activityLog.length),
  );
  const terminalSize = useTuiTerminalSize(terminalSizeStore);
  const { columns: terminalColumns, rows: terminalRows } = terminalSize;
  const contentWidth = useStreamContentWidth(terminalColumns);
  const activityLogContentWidth = useStreamActivityLogWidth(terminalColumns);
  const operatorPrompt = OPERATOR_INPUT_PROMPT;
  const maxInputDisplayLines = computeMaxInputDisplayLines(terminalRows);
  const openQuestions = getTuiOpenQuestions(snapshot);
  const openQuestionIds = openQuestions.map((question) => question.id);
  // 質問集合の変化に合わせて選択を調整する。effect の commit 後更新だと
  // 新着描画直後の Enter が古い選択を読む窓がありうるため、render 中に同じ
  // commit で確定させる（React の state 調整パターン）。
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
        terminalRows,
        generalSelected,
      }),
    [openQuestions, selectedQuestionIndex, contentWidth, terminalRows, generalSelected],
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
  const committedActivityCount = Math.min(
    scrollbackState.detached
      ? scrollbackState.committedActivityCount
      : snapshot.activityLog.length,
    snapshot.activityLog.length,
  );
  const pendingActivityCount = scrollbackState.detached
    ? Math.max(0, snapshot.activityLog.length - committedActivityCount)
    : 0;
  const pendingActivityLabel = pendingActivityCount > 999 ? '999+' : String(pendingActivityCount);
  const scrollbackHint =
    pendingActivityCount > 0
      ? `${pendingActivityCount} 件の新着 · Ctrl+L で最新へ`
      : undefined;
  const contextHintLines = scrollbackHint
    ? [scrollbackHint, ...operatorInputDisplay.hintLines]
    : operatorInputDisplay.hintLines;
  const queuedMessages = snapshot.operatorContext?.queuedMessages ?? [];
  const desiredQueueRows = queuedMessages.length === 0 ? 0 :
    1 + Math.min(queuedMessages.length, Math.max(1, Math.floor(terminalRows / 4) - 2));
  const hintLines = contextHintLines.flatMap((line) => wrapTextToWidth(line, contentWidth));
  const suggestionLines = [...commandSuggestionLines, ...answerSuggestionLines];
  const inputDisplayLineCount = computeTextAreaDisplayLineCount(
    inputValue, contentWidth, stringWidth(getVisibleOperatorPrompt(operatorPrompt, contentWidth)),
    inputCursorPosition, !snapshot.shuttingDown,
  );
  const desiredInputLines = Math.min(inputDisplayLineCount, maxInputDisplayLines);
  const desiredInputPaneHeight = computeInputPaneHeight({
    hintLineCount: hintLines.length + suggestionLines.length + desiredQueueRows,
    inputDisplayLineCount: desiredInputLines,
  });
  const openQuestionsPaneHeight =
    operatorInputDisplay.mode === 'withQuestions' ? openQuestionsLayout.paneHeight : 0;
  const workerPaneHeight = computeWorkerPaneHeight(
    Object.keys(snapshot.displayState.workers).length + (snapshot.conductorStatus && !snapshot.displayState.workers.conductor ? 1 : 0),
  );
  const compactRecoveryInspection =
    snapshot.recoveryInspection !== undefined &&
    terminalRows - 1 < PANE_BORDER_ROWS * 2 + 2;
  const streamPaneHeights = useMemo(
    () =>
      resolveStreamPaneHeights({
        terminalRows,
        workerPaneHeight: snapshot.recoveryInspection ? 0 : workerPaneHeight,
        openQuestionsPaneHeight: snapshot.recoveryInspection
          ? 0
          : openQuestionsPaneHeight,
        inputPaneHeight: desiredInputPaneHeight,
      }),
    [
      terminalRows,
      workerPaneHeight,
      openQuestionsPaneHeight,
      desiredInputPaneHeight,
      snapshot.recoveryInspection,
    ],
  );
  const recoveryPaneHeight = snapshot.recoveryInspection
    ? compactRecoveryInspection
      ? Math.max(0, terminalRows - 1)
      : Math.max(0, terminalRows - 1 - streamPaneHeights.inputPaneHeight)
    : 0;
  const dynamicFrameHeight = snapshot.recoveryInspection
    ? recoveryPaneHeight +
      (compactRecoveryInspection ? 0 : streamPaneHeights.inputPaneHeight)
    : streamPaneHeights.dynamicFrameHeight;
  const inputLayout = resolveInputContentLayout({
    paneHeight: streamPaneHeights.inputPaneHeight,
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
  const cursorStart = {
    x: computeOperatorInputCursorX(operatorPrompt),
    y: computeStreamOperatorInputCursorY({
      openQuestionsPaneHeight: streamPaneHeights.openQuestionsPaneHeight,
      hintLineCount,
    }),
  };
  const streamOpenQuestionsLayout = useMemo(
    () => ({
      ...openQuestionsLayout,
      paneHeight: snapshot.recoveryInspection
        ? 0
        : streamPaneHeights.openQuestionsPaneHeight,
    }),
    [
      openQuestionsLayout,
      streamPaneHeights.openQuestionsPaneHeight,
      snapshot.recoveryInspection,
    ],
  );
  const openQuestionViewport = resolveOpenQuestionsPaneViewport({
    items: openQuestionsLayout.items,
    selectedIndex: generalSelected
      ? openQuestionsLayout.items.length - 1
      : openQuestionsLayout.selectedIndex,
    visibleLineCount: Math.max(
      1,
      streamOpenQuestionsLayout.paneHeight - PANE_BORDER_ROWS,
    ),
    linesFromTop: openQuestionLinesFromTop,
  });

  useEffect(() => {
    setOpenQuestionLinesFromTop(0);
  }, [selectedQuestion?.id]);

  useEffect(() => {
    setSelectedAnswerSuggestionIndex(0);
  }, [selectedQuestion?.id]);

  useEffect(() => {
    setRecoveryLinesFromBottom(0);
  }, [snapshot.recoveryInspection?.title, snapshot.recoveryInspection?.text]);

  useEffect(() => {
    if (!scrollbackEvent) {
      return;
    }

    // The prop is an edge-triggered event. A future adapter should replace it
    // when it observes another viewport transition.
    setScrollbackState((current) =>
      reduceStreamScrollback(current, scrollbackEvent, snapshot.activityLog.length),
    );
  }, [scrollbackEvent]);

  const dispatchScrollbackEvent = (event: StreamScrollbackEvent) => {
    setScrollbackState((current) =>
      reduceStreamScrollback(current, event, snapshot.activityLog.length),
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
    if (snapshot.recoveryInspection && key.escape) {
      if (onRecoveryInspectionDismiss) {
        onRecoveryInspectionDismiss();
      } else {
        viewModel.setRecoveryInspection(undefined);
      }
      setRecoveryLinesFromBottom(0);
      return;
    }
    if (snapshot.recoveryInspection && (key.pageUp || key.pageDown)) {
      const recoveryLineCount = buildRecoveryInspectionLines(
        snapshot.recoveryInspection,
        contentWidth,
      ).length;
      const visibleLineCount = Math.max(
        1,
        recoveryPaneHeight - PANE_BORDER_ROWS,
      );
      setRecoveryLinesFromBottom((current) =>
        advanceActivityLogScrollOffset(
          current,
          key.pageUp ? 'pageUp' : 'pageDown',
          visibleLineCount,
          Math.max(0, recoveryLineCount - visibleLineCount),
        ),
      );
      return;
    }
    if (compactRecoveryInspection) {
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

    if (key.ctrl && !key.shift && !key.meta && input === 'l') {
      dispatchScrollbackEvent({ type: 'follow', source: 'keyboard' });
      return;
    }

    const scrollWithModifier = key.ctrl;
    const scrollWithoutModifier = inputValue.length === 0;
    if (!scrollWithModifier && !scrollWithoutModifier) {
      return;
    }

    if (key.pageUp) {
      dispatchScrollbackEvent({ type: 'detached', source: 'keyboard' });
      return;
    }

    if (key.end) {
      dispatchScrollbackEvent({ type: 'follow', source: 'keyboard' });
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
    <>
      <StaticActivityLog
        activityLog={snapshot.activityLog.slice(0, committedActivityCount)}
        contentWidth={activityLogContentWidth}
        replayGeneration={snapshot.activityLogGeneration}
        issueLinkMode={issueLinkMode}
      />
      <Box
        flexDirection="column"
        width={terminalColumns}
        height={dynamicFrameHeight}
        overflowX="visible"
        overflowY="hidden"
      >
        {snapshot.recoveryInspection ? (
          <RecoveryInspectionPane
            inspection={snapshot.recoveryInspection}
            height={recoveryPaneHeight}
            terminalColumns={terminalColumns}
            visibleLineCount={Math.max(
              1,
              recoveryPaneHeight - PANE_BORDER_ROWS,
            )}
            linesFromBottom={recoveryLinesFromBottom}
          />
        ) : operatorInputDisplay.mode === 'withQuestions' ? (
          <OpenQuestionsPane
            layout={streamOpenQuestionsLayout}
            viewport={openQuestionViewport}
            terminalColumns={terminalColumns}
            issueLinkMode={issueLinkMode}
          />
        ) : null}
        {compactRecoveryInspection ? null : (
          <TitledBorderPane
            title={terminalColumns < 44 && pendingActivityCount > 0 &&
              queuedMessages.length > messageQueuePageSize(inputLayout.queueRows)
              ? 'Input' : INPUT_PANE_TITLE}
            titleSuffix={`${pendingActivityCount > 0 ? ` 新着${pendingActivityLabel} ^L` : ''}${
              queuedMessages.length > messageQueuePageSize(inputLayout.queueRows)
                ? ' Q:^T< ^O>' : ''
            }`}
            borderStyle="single"
            borderColor={INPUT_PANE_BORDER_COLOR}
            paddingX={PANE_PADDING_X}
            height={streamPaneHeights.inputPaneHeight}
            terminalColumns={terminalColumns}
          >
            {visibleHints.map((line, index) => (
              <Text key={`context-hint-${index}`} color={INPUT_PANE_HINT_COLOR}>{line}</Text>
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
        )}
        {snapshot.recoveryInspection ? null : (
          <WorkerStatusPane
            now={now}
            workers={snapshot.displayState.workers}
            dispatchHold={snapshot.displayState.dispatchHold}
            conductorStatus={snapshot.conductorStatus}
            height={streamPaneHeights.workerPaneHeight}
            terminalColumns={terminalColumns}
            issueUrl={issueUrl}
            issueLinkMode={issueLinkMode}
          />
        )}
      </Box>
    </>
  );
}
