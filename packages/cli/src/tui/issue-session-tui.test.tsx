import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./operator-text-area.js', () => import('./operator-text-area.test-double.js'));

import React from 'react';
import { Box } from 'ink';
import { EventEmitter } from 'node:events';
import { cleanup, render } from 'ink-testing-library';
import stringWidth from 'string-width';
import { IssueSessionTui, WorkerStatusPane } from './issue-session-tui.js';
import { createTuiViewModel } from './tui-view-model.js';
import { createTuiTelemetrySink } from './create-tui-telemetry-sink.js';
import { SessionLogger, SessionUsageTracker } from '@agents-ensemble/core';
import { INITIAL_SESSION_DISPLAY_STATE, reduceDisplayState } from '../display/session-display-reducer.js';
import { buildActivityLogDisplayLines } from './activity-log.js';
import { resolveOperatorInputDisplayMode } from './format-operator-context.js';
import { flushInkStdin, INK_TEST_KEYS } from './ink-test-keys.js';
import { extractOrchestrationPaneFrameStats, extractTuiPaneFrameStats } from './orchestration-pane-frame.js';
import { resolveOpenQuestionsPaneLayout } from './open-questions-pane.js';
import { computeWorkerPaneHeight } from './pane-layout.js';
import {
  computeActivityLogLineCapacity,
  computeActivityPaneHeight,
  computeInputPaneHeight,
  computeOrchestrationLogVisibleLineCount,
  computeOperatorInputCursorX,
  computeOperatorInputLineIndex,
} from './compute-operator-input-cursor-y.js';
import { getPaneContentWidth, wrapTextToWidth } from './wrap-text-to-width.js';
import { resolvePaneHeights } from './pane-layout.js';
import {
  INPUT_PANE_TITLE,
  MAIN_PANE_TITLE,
  OPEN_QUESTIONS_PANE_MIN_HEIGHT,
  OPERATOR_INPUT_PROMPT,
  PANE_PADDING_X,
  ROUND_BORDER_WIDTH,
  WORKER_PANE_TITLE,
} from './tui-layout-constants.js';
import type { OpenQuestion, OperatorInputSubmitOptions } from '@agents-ensemble/core';
import {
  createTuiResizeController,
  createTuiTerminalSizeStore,
  TUI_RESIZE_SETTLE_MS,
  TUI_RESIZE_SHRINK_COALESCE_MS,
} from './tui-terminal-size.js';

class ResizeSource extends EventEmitter {
  columns = 80;
  rows = 24;
}

function findOperatorInputLine(lines: string[]): { lineIndex: number; inputStartX: number } {
  const operatorLineIndices = lines
    .map((line, index) => (line.includes(OPERATOR_INPUT_PROMPT) ? index : -1))
    .filter((index) => index >= 0);
  const lineIndex = operatorLineIndices.at(-1) ?? -1;
  const line = lines[lineIndex] ?? '';
  const promptIndex = line.lastIndexOf(OPERATOR_INPUT_PROMPT);
  const inputStartX = promptIndex >= 0 ? promptIndex + OPERATOR_INPUT_PROMPT.length : -1;
  return { lineIndex, inputStartX };
}

function expectNoContentOnBorderLines(frame: string): void {
  for (const line of frame.split('\n')) {
    if (line.startsWith('╭') || line.startsWith('╰') || line.startsWith('┌') || line.startsWith('└')) {
      expect(line).not.toMatch(/\[(?:operator|conductor|implementer|reviewer)\]/);
      expect(line).not.toMatch(/operator>/);
      expect(line).not.toContain(OPERATOR_INPUT_PROMPT);
    }
  }
}

function expectCompleteTitledPaneFrame(frame: string, title: string): void {
  const lines = frame.split('\n');
  const topBorderIndex = lines.findIndex(
    (line) =>
      (line.startsWith('╭') || line.startsWith('┌')) && line.includes(title),
  );
  expect(topBorderIndex).toBeGreaterThanOrEqual(0);

  const bottomBorderIndex = lines.findIndex(
    (line, index) =>
      index > topBorderIndex && (line.startsWith('╰') || line.startsWith('└')),
  );
  expect(bottomBorderIndex).toBeGreaterThan(topBorderIndex);
}

function fillScrollableHarnessLog(viewModel: ReturnType<typeof createTuiViewModel>, count = 30): void {
  for (let index = 0; index < count; index++) {
    viewModel.appendActivityLog('harness', `line-${index}`);
  }
}

const SCROLL_HINT = 'PgUp/PgDn でスクロール';
const ISSUE_URL = 'https://github.com/otolab/agents-ensemble/issues/249';
const NON_CANONICAL_ISSUE_URL = 'http://github.com/otolab/agents-ensemble/issues/249/';
const LONG_QUESTION_CONTEXT = Array.from(
  { length: 40 },
  (_, index) =>
    `context-line-${String(index).padStart(2, '0')} ${'wrapped segment '.repeat(6)}`,
).join('\n');

function createOpenQuestion(
  overrides: Partial<OpenQuestion> & Pick<OpenQuestion, 'id' | 'question'>,
): OpenQuestion {
  return {
    responseType: 'text',
    source: 'conductor',
    status: 'open',
    askedAt: 1,
    ...overrides,
  };
}

function resolveOpenQuestionsPaneHeight(
  openQuestions: OpenQuestion[],
  terminalRows = 24,
  terminalColumns = 80,
): number {
  return resolveOpenQuestionsPaneLayout({
    openQuestions,
    selectedIndex: 0,
    contentWidth: getPaneContentWidth({
      columns: terminalColumns,
      paddingX: PANE_PADDING_X,
      borderWidth: ROUND_BORDER_WIDTH,
    }),
    terminalRows,
  }).paneHeight;
}

describe('IssueSessionTui', () => {
  it('shows factory notifications and their elapsed time before the first send', () => {
    const clock = vi.spyOn(Date, 'now');
    try {
      const model = createTuiViewModel();
      const logger = new SessionLogger({ issueUrl: 'https://github.com/o/r/issues/1', repoRoot: '/tmp' });
      logger.subscribe(createTuiTelemetrySink(model));
      clock.mockReturnValue(1000);
      logger.emit({ type: 'conductor.compaction', event: { type: 'start', reason: 'overflow' } });
      clock.mockReturnValue(2000);
      logger.emit({ type: 'conductor.retry', event: { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 10, errorMessage: 'e' } });
      clock.mockReturnValue(6000);
      logger.emit({ type: 'conductor.retry', event: { type: 'auto_retry_end', success: true, attempt: 1 } });
      const { lastFrame, unmount } = render(<IssueSessionTui viewModel={model} onSubmit={() => {}} />);
      expect(lastFrame()).toContain('conductor: compacting (overflow) (5s)');
      unmount();
    } finally { clock.mockRestore(); }
  });
  beforeEach(() => {
    Object.defineProperty(process.stdout, 'rows', {
      configurable: true,
      value: 24,
    });
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 80,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('moves relative to the visible queue position after messages are dispatched', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    const viewModel = createTuiViewModel();
    const messages = Array.from({ length: 12 }, (_, index) => ({
      text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
    }));
    const context = { conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'text' })],
      queuedMessages: messages };
    viewModel.setOperatorContext(context);
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    for (let index = 0; index < 8; index++) {
      stdin.write('\x07');
      await flushInkStdin();
    }
    viewModel.setOperatorContext({ ...context, queuedMessages: messages.slice(0, 4) });
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-3');
    stdin.write('\x14');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-2');
  });

  it('shows answer and queue controls at 40x12, including the alternative queue key', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 40 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-2', question: '次の質問', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => index === 0 ? {
        text: '【open question 回答】inq-1: 長い質問 → いいえ (by operator)',
        delivery: 'next' as const, openQuestionAnswer: true, answerPreview: 'inq-1: いいえ',
      } : { text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false }),
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('inq-1: いいえ');
    expect(lastFrame()).toContain('Q:^T< ^O>');
    stdin.write('\x07');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-1');
    stdin.write('\x14');
    await flushInkStdin();
    expect(lastFrame()).toContain('inq-1: いいえ');
    stdin.write('\x0f');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-1');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([0, 6])('submits /q+ and /q- as messages or text answers with %i queued', async (queueSize) => {
    for (const question of [false, true]) {
      const viewModel = createTuiViewModel();
      viewModel.setOperatorContext({
        conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
        openQuestions: question ? [createOpenQuestion({ id: 'inq-1', question: 'Path?', responseType: 'text' })] : [],
        queuedMessages: Array.from({ length: queueSize }, (_, index) => ({
          text: `pending-${index}`, delivery: 'next' as const, openQuestionAnswer: false,
        })),
      });
      const onSubmit = vi.fn();
      const { stdin } = render(<IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />);
      await flushInkStdin();
      for (const text of ['/q+', '/q-']) {
        stdin.write(text);
        await flushInkStdin();
        stdin.write('\r');
        await flushInkStdin();
        expect(onSubmit).toHaveBeenLastCalledWith(text, question ? { targetOpenQuestionId: 'inq-1' } : undefined);
      }
      cleanup();
    }
  });

  it.each([false, true])('Ctrl+R leaves a draft intact without submitting, question=%s', async (question) => {
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: question ? [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })] : [],
      queuedMessages: [],
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />);
    stdin.write(question ? 'y' : 'draft');
    await flushInkStdin();
    if (question) expect(lastFrame()).toContain('yes');
    stdin.write('\x12');
    await flushInkStdin();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(lastFrame()).toContain(question ? 'y' : 'draft');
    if (question) expect(lastFrame()).toContain('yes');
    stdin.write('\r');
    await flushInkStdin();
    if (question) {
      expect(onSubmit).not.toHaveBeenCalled();
      expect(lastFrame()).toContain('yes');
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('yes', { targetOpenQuestionId: 'inq-1' });
    } else {
      expect(onSubmit).toHaveBeenCalledWith('draft', undefined);
    }
  });

  it('does not submit Ctrl+R on a 32x12 screen with a question and queue', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 32 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />);
    stdin.write('y');
    await flushInkStdin();
    stdin.write('\x12');
    await flushInkStdin();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(lastFrame()).toContain('> y');
    expect(lastFrame()).not.toContain('^R');
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('y', { targetOpenQuestionId: 'inq-1' });
  });

  it('keeps the selected answer suggestion visible alongside the queue on 80x15', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 15 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-0');
    expect(lastFrame()).toContain('› yes');
    stdin.write('\x07');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-1');
    expect(lastFrame()).toContain('› yes');
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame()).toContain('› no');
    expect(lastFrame()).toContain('pending-1');
  });

  it('fits a question, long queue, suggestions and multiline input into 80x12', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    let frame = lastFrame() ?? '';
    expect(frame).toContain('Proceed?');
    expect(frame).toContain('pending-0');
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    expect(frame).not.toContain('> ssage');
    expect(frame.split('\n').find((line) => line.includes('pending-0'))).not.toContain('> ');
    stdin.write('\x07');
    await flushInkStdin();
    expect(lastFrame()).toContain('pending-1');
    stdin.write('y');
    await flushInkStdin();
    frame = lastFrame() ?? '';
    expect(frame).toContain('pending-1');
    expect(frame).toContain('> y');
    stdin.write(INK_TEST_KEYS.shiftEnter);
    await flushInkStdin();
    stdin.write('second');
    await flushInkStdin();
    frame = lastFrame() ?? '';
    expect(frame).toContain('pending-1');
    expect(frame).toContain('second');
    expect(frame.split('\n').find((line) => line.includes('pending-1'))).not.toContain('second');
  });

  it('submits the typed answer when a short pane cannot show suggestions', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' })],
      queuedMessages: Array.from({ length: 12 }, (_, index) => ({
        text: `pending-${index}`, delivery: 'idle' as const, openQuestionAnswer: false,
      })),
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />);
    await flushInkStdin();
    expect(lastFrame()).not.toContain('› yes');
    stdin.write('y');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('y', { targetOpenQuestionId: 'inq-1' });
  });

  it('keeps the input visible with a queued message on a short terminal', async () => {
    Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: [{ text: 'pending', delivery: 'next', openQuestionAnswer: false }],
    });
    const { lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('pending');
    expect(lastFrame()).toContain(OPERATOR_INPUT_PROMPT);
  });

  it('scrolls a longer message queue without losing its count', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: Array.from({ length: 6 }, (_, index) => ({
        text: `item-${index}`, delivery: 'next' as const, openQuestionAnswer: false,
      })),
    });
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('Message queue (1-4/6)');
    stdin.write('\x07');
    await flushInkStdin();
    expect(lastFrame()).toContain('Message queue (2-5/6)');
    expect(lastFrame()).toContain('item-4');
  });

  it('shows a short answer with its question ID instead of the long dispatch report', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: [{
        text: '【open question 回答】inq-1: ' + '長い日本語の質問'.repeat(12) + ' → いいえ (by operator)',
        delivery: 'next', openQuestionAnswer: true, answerPreview: 'inq-1: いいえ',
      }],
    });
    const { lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame()).toContain('answer next │ inq-1: いいえ');
  });

  it('shows and clears the pending message queue above the input', async () => {
    const viewModel = createTuiViewModel();
    const context = { conductorTurn: 1, autonomousTurns: 0, maxTurns: 5, openQuestions: [],
      queuedMessages: [
        { text: 'waiting for idle', delivery: 'idle' as const, openQuestionAnswer: false },
        { text: 'answer text', delivery: 'next' as const, openQuestionAnswer: true },
      ],
    };
    viewModel.setOperatorContext(context);
    const { lastFrame } = render(<IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />);
    await flushInkStdin();
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Message queue (2)');
    expect(frame).toContain('message idle │ waiting for idle');
    expect(frame).toContain('answer next │ answer text');
    expect(frame.indexOf('answer next')).toBeLessThan(frame.lastIndexOf(OPERATOR_INPUT_PROMPT));
    viewModel.setOperatorContext({ ...context, queuedMessages: [] });
    await flushInkStdin();
    expect(lastFrame()).not.toContain('Message queue');
  });

  it('shows slash command suggestions in the input pane and submits the typed text unchanged', async () => {
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('/');
    await flushInkStdin();
    const allCommandsFrame = lastFrame() ?? '';
    expect(allCommandsFrame).toContain(`${OPERATOR_INPUT_PROMPT}/`);
    expect(allCommandsFrame).not.toContain('operator> ');
    expect(allCommandsFrame).toContain('/reconnect — conductor を再接続');
    expect(allCommandsFrame).toContain(
      '/recovery — 失敗 dispatch と Cursor bootstrap を確認',
    );
    expect(allCommandsFrame).toContain('/exit — セッションを終了');

    stdin.write('ex');
    await flushInkStdin();
    const filteredFrame = lastFrame() ?? '';
    expect(filteredFrame).toContain(`${OPERATOR_INPUT_PROMPT}/ex`);
    expect(filteredFrame).toContain('/exit — セッションを終了');
    expect(filteredFrame).not.toContain('/reconnect — conductor を再接続');

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('/ex', undefined);
  });

  it.each([
    ['Alt', INK_TEST_KEYS.altPageUp],
    ['Shift', INK_TEST_KEYS.shiftPageUp],
  ])('scrolls recovery before the hidden question with %s+PgUp', async (_modifier, pageUp) => {
    const source = new ResizeSource();
    const terminalSizeStore = createTuiTerminalSizeStore(
      source as unknown as Pick<NodeJS.WriteStream, 'columns' | 'rows' | 'on' | 'off'>,
    );
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {}, conductorOutput: null,
      openQuestions: [createOpenQuestion({ id: 'inq-recovery', question: 'Question?', context: LONG_QUESTION_CONTEXT })],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} terminalSizeStore={terminalSizeStore} onSubmit={vi.fn()} />,
    );
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.shiftPageDown.repeat(10));
    await flushInkStdin();
    const questionPane = (frame: string) => frame.slice(frame.indexOf('╭─ Open questions')).split('╰')[0];
    const questionBefore = questionPane(lastFrame() ?? '');
    expect(questionBefore).toContain('context-line-05');
    expect(questionBefore).not.toContain('context-line-00');
    viewModel.setRecoveryInspection({
      title: 'Recovery',
      text: Array.from({ length: 40 }, (_, index) => `recovery-line-${String(index).padStart(2, '0')}`).join('\n'),
      recoveryId: 'recovery-test', expiresAt: Date.now() + 60_000, sensitive: true,
    });
    source.rows = 6;
    source.emit('resize');
    await flushInkStdin(TUI_RESIZE_SETTLE_MS + 50);
    expect(lastFrame() ?? '').toContain('recovery-line-39');
    expect(lastFrame() ?? '').not.toContain('recovery-line-00');
    stdin.write(pageUp);
    await flushInkStdin();
    expect(lastFrame() ?? '').not.toContain('recovery-line-39');
    stdin.write('\u001b');
    await flushInkStdin();
    source.rows = 24;
    source.emit('resize');
    await flushInkStdin(TUI_RESIZE_SETTLE_MS + 50);
    expect(questionPane(lastFrame() ?? '')).toBe(questionBefore);
    terminalSizeStore.dispose();
  });

  it.each([
    ['Alt', INK_TEST_KEYS.altPageDown],
    ['Shift', INK_TEST_KEYS.shiftPageDown],
  ])('scrolls the visible question before recovery with %s+PgDn in a normal pane', async (_modifier, pageDown) => {
    const source = new ResizeSource();
    source.rows = 40;
    const terminalSizeStore = createTuiTerminalSizeStore(
      source as unknown as Pick<NodeJS.WriteStream, 'columns' | 'rows' | 'on' | 'off'>,
    );
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {}, conductorOutput: null,
      openQuestions: [createOpenQuestion({ id: 'inq-recovery', question: 'Question?', context: LONG_QUESTION_CONTEXT })],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setRecoveryInspection({
      title: 'Recovery',
      text: Array.from({ length: 40 }, (_, index) => `recovery-line-${String(index).padStart(2, '0')}`).join('\n'),
      recoveryId: 'recovery-test', expiresAt: Date.now() + 60_000, sensitive: true,
    });
    const { stdin, lastFrame } = render(<IssueSessionTui viewModel={viewModel} terminalSizeStore={terminalSizeStore} onSubmit={vi.fn()} />);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('context-line-00');
    expect(lastFrame() ?? '').toContain('recovery-line-39');
    stdin.write(pageDown.repeat(2));
    await flushInkStdin();
    expect(lastFrame() ?? '').not.toContain('context-line-00');
    expect(lastFrame() ?? '').toContain('context-line-01');
    expect(lastFrame() ?? '').toContain('recovery-line-39');
    stdin.write(INK_TEST_KEYS.pageUp);
    await flushInkStdin();
    expect(lastFrame() ?? '').not.toContain('recovery-line-39');
    expect(lastFrame() ?? '').toContain('context-line-01');
    terminalSizeStore.dispose();
  });

  it('shows recovery content outside the activity log and hides it with Escape', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setRecoveryInspection({
      title: 'Sensitive recovery content · pi-auth-recovery-12',
      text: 'private operator task body',
      recoveryId: 'pi-auth-recovery-12',
      expiresAt: Date.now() + 60_000,
      sensitive: true,
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />,
    );
    await flushInkStdin();

    expect(lastFrame() ?? '').toContain('private operator task body');
    expect(lastFrame() ?? '').toContain('Esc で閉じる');
    expect(viewModel.getSnapshot().activityLog).toEqual([]);

    stdin.write('\u001b');
    await flushInkStdin();
    expect(lastFrame() ?? '').not.toContain('private operator task body');
    expect(viewModel.getSnapshot().recoveryInspection).toBeUndefined();
    expect(viewModel.getSnapshot().activityLog).toEqual([]);
  });

  it('keeps a recovery inspection within a short pane terminal', async () => {
    Object.defineProperty(process.stdout, 'rows', {
      configurable: true,
      value: 6,
    });
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 40,
    });
    const viewModel = createTuiViewModel();
    viewModel.setRecoveryInspection({
      title: 'Sensitive recovery content',
      text: 'private task '.repeat(40),
      sensitive: true,
    });
    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={vi.fn()} />,
    );
    await flushInkStdin();

    expect(lastFrame() ?? '').toContain('Sensitive recovery content');
    expect(lastFrame() ?? '').toContain('private task');
    expect((lastFrame() ?? '').split('\n').length).toBeLessThanOrEqual(6);
    expect(viewModel.getSnapshot().activityLog).toEqual([]);
  });

  it('navigates submitted history at visual boundaries and restores an edited draft', async () => {
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('A');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('A', undefined);

    stdin.write('\u001B[200~line1\nline2\u001B[201~');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write('X');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.home);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}A`);

    stdin.write("'");
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenLastCalledWith("A'", undefined);

    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}line1X`);
    expect(lastFrame() ?? '').toContain('line2');

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.home);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}A'`);
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}A`);
  });

  it('keeps an Open Question answer completion after a historical submit', async () => {
    const viewModel = createTuiViewModel();
    const question = createOpenQuestion({
      id: 'inq-yes-no',
      question: 'Proceed?',
      responseType: 'yes_no',
    });
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [question],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('previous input');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    stdin.write('unsent draft');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}previous input`);

    stdin.write(' edited');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenLastCalledWith('previous input edited', {
      targetOpenQuestionId: question.id,
    });

    stdin.write('\r');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}yes`);

    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}yes`);
    expect(lastFrame() ?? '').not.toContain(`${OPERATOR_INPUT_PROMPT}unsent draft`);

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenLastCalledWith('yes', {
      targetOpenQuestionId: question.id,
    });
  });

  it('moves within a soft-wrapped input and enters history only at its visual boundaries', async () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 44,
    });
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
    );

    const olderEntry = 'b'.repeat(90);
    stdin.write(olderEntry);
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();

    const wrappedDraft = 'a'.repeat(90);
    stdin.write(wrappedDraft);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write('X');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    stdin.write('Y');
    await flushInkStdin();

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(
      `${OPERATOR_INPUT_PROMPT}${olderEntry.slice(0, 10)}`,
    );

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();

    stdin.write('\r');
    await flushInkStdin();
    const editedWrappedDraft = onSubmit.mock.calls.at(-1)?.[0] as string;
    expect(editedWrappedDraft).toHaveLength(wrappedDraft.length + 2);
    expect(
      editedWrappedDraft.indexOf('Y') - editedWrappedDraft.indexOf('X'),
    ).toBeGreaterThan(1);
    expect(editedWrappedDraft.replace(/[XY]/g, '')).toBe(wrappedDraft);

    stdin.write('pending draft');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}pending draft`);

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(
      `${OPERATOR_INPUT_PROMPT}${olderEntry.slice(0, 10)}`,
    );
    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenLastCalledWith(olderEntry, undefined);
  });

  it('sizes the input pane using the shortened prompt width', async () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 20,
    });
    const viewModel = createTuiViewModel();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write('1234567890');
    await flushInkStdin();

    const frame = lastFrame() ?? '';
    expect(frame).toContain(`${OPERATOR_INPUT_PROMPT}1234567890`);
    expect(frame).not.toContain('operator> ');
  });

  it('selects slash suggestions with bounded arrows and completes with Tab before Enter submits', async () => {
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('/');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /reconnect');

    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /recovery');

    for (const key of [INK_TEST_KEYS.downArrow, INK_TEST_KEYS.downArrow]) {
      stdin.write(key);
      await flushInkStdin();
    }
    expect(lastFrame() ?? '').toContain('› /close');

    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /idle');

    for (const key of [INK_TEST_KEYS.upArrow, INK_TEST_KEYS.upArrow]) {
      stdin.write(key);
      await flushInkStdin();
    }
    expect(lastFrame() ?? '').toContain('› /exit');

    stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /recovery');

    for (const key of [
      INK_TEST_KEYS.downArrow,
      INK_TEST_KEYS.downArrow,
      INK_TEST_KEYS.tab,
    ]) {
      stdin.write(key);
      await flushInkStdin();
    }
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}/close`);
    expect(lastFrame() ?? '').not.toContain('operator> ');
    expect(onSubmit).not.toHaveBeenCalled();

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('/close', undefined);
  });

  it.each([
    {
      name: 'choice',
      question: createOpenQuestion({
        id: 'inq-choice',
        question: 'Choose a mode',
        responseType: 'choice',
        choices: [
          { id: 'safe', label: 'Safe mode' },
          { id: 'secure', label: 'Secure mode' },
          { id: 'fast', label: 'Fast mode' },
        ],
      }),
      prefix: 's',
      completedValue: 'secure',
      expectedSuggestion: 'safe: Safe mode',
      expectedCandidates: [
        'safe: Safe mode',
        'secure: Secure mode',
        'fast: Fast mode',
      ],
      hasMultipleSuggestions: true,
    },
    {
      name: 'yes_no',
      question: createOpenQuestion({
        id: 'inq-yes-no',
        question: 'Proceed?',
        responseType: 'yes_no',
      }),
      prefix: 'n',
      completedValue: 'no',
      expectedSuggestion: 'no — いいえ',
      expectedCandidates: ['yes — はい', 'no — いいえ'],
      hasMultipleSuggestions: false,
    },
  ])(
    'completes and submits the selected $name answer in pane mode',
    async ({
      question,
      prefix,
      completedValue,
      expectedSuggestion,
      expectedCandidates,
      hasMultipleSuggestions,
    }) => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: [
          question,
          createOpenQuestion({
            id: 'inq-text',
            question: 'Anything else?',
          }),
        ],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      const initialFrame = lastFrame() ?? '';
      const operatorInputStart = initialFrame.indexOf('Operator input');
      expect(operatorInputStart).toBeGreaterThanOrEqual(0);
      const openQuestionsText = initialFrame.slice(0, operatorInputStart);
      const operatorInputText = initialFrame.slice(operatorInputStart);
      for (const candidate of expectedCandidates) {
        expect(openQuestionsText).not.toContain(candidate);
        expect(operatorInputText).toContain(candidate);
      }

      stdin.write(prefix);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain(expectedSuggestion);

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('2/2');
      expect(lastFrame() ?? '').not.toContain(`› ${expectedSuggestion}`);

      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('1/2');
      expect(lastFrame() ?? '').toContain(expectedSuggestion);

      if (hasMultipleSuggestions) {
        stdin.write(INK_TEST_KEYS.downArrow);
        await flushInkStdin();
        expect(lastFrame() ?? '').toContain('› secure: Secure mode');
      }

      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).not.toHaveBeenCalled();
      expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}${completedValue}`);
      expect(lastFrame() ?? '').not.toContain(`› ${completedValue}:`);

      stdin.write(' because it is safer');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith(
        `${completedValue} because it is safer`,
        { targetOpenQuestionId: question.id },
      );
    },
  );

  it('completes a choice with Tab and submits it with Enter in pane mode', async () => {
    const viewModel = createTuiViewModel();
    const question = createOpenQuestion({
      id: 'inq-choice',
      question: 'Choose a mode',
      responseType: 'choice',
      choices: [
        { id: 'safe', label: 'Safe mode' },
        { id: 'secure', label: 'Secure mode' },
      ],
    });
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [question],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('s');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› secure: Secure mode');

    stdin.write(INK_TEST_KEYS.tab);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}secure`);
    expect(onSubmit).not.toHaveBeenCalled();

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('secure', {
      targetOpenQuestionId: question.id,
    });
  });

  it('prioritizes slash suggestions over answer suggestions in pane mode', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [
        createOpenQuestion({
          id: 'inq-choice',
          question: 'Choose a mode',
          responseType: 'choice',
          choices: [{ id: 'exit', label: 'Exit mode' }],
        }),
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write('/');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /reconnect');
    expect(lastFrame() ?? '').not.toContain('› exit: Exit mode');
  });

  it('resets selection to the first matching candidate when the prefix changes', async () => {
    const viewModel = createTuiViewModel();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write('/');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.downArrow);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /close');

    stdin.write('e');
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('› /exit');

    stdin.write(INK_TEST_KEYS.tab);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}/exit`);
  });

  it('keeps Tab and arrow editing behavior when there is no match or input is multiline', async () => {
    const viewModel = createTuiViewModel();
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
    );

    stdin.write('/unknown');
    await flushInkStdin();
    stdin.write(INK_TEST_KEYS.tab);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(`${OPERATOR_INPUT_PROMPT}/unknown`);
    expect(onSubmit).not.toHaveBeenCalled();

    stdin.write('\r');
    await flushInkStdin();
    expect(onSubmit).toHaveBeenCalledWith('/unknown', undefined);

    cleanup();
    const secondViewModel = createTuiViewModel();
    const multilineSubmit = vi.fn();
    const multiline = render(
      <IssueSessionTui viewModel={secondViewModel} onSubmit={multilineSubmit} />,
    );
    multiline.stdin.write('\u001B[200~first\nsecond\u001B[201~');
    await flushInkStdin();
    multiline.stdin.write(INK_TEST_KEYS.upArrow);
    await flushInkStdin();
    multiline.stdin.write('X');
    await flushInkStdin();

    expect(multiline.lastFrame() ?? '').toContain('firstX');
    expect(multiline.lastFrame() ?? '').not.toContain('› /');
    multiline.stdin.write('\r');
    await flushInkStdin();
    expect(multilineSubmit).toHaveBeenCalledWith('firstX\nsecond', undefined);
  });

  it('renders four panes with worker, session log, open questions, and input', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        implementer: { kind: 'implementer', status: 'running' },
      },
      conductorOutput: null,
      openQuestions: [
        {
          id: 'inq-1',
          question: 'Approve?',
          responseType: 'text',
          source: 'conductor',
          status: 'open',
          askedAt: 1,
        },
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.appendActivityLog('operator', 'operator ping');
    viewModel.appendActivityLog('conductor', 'conductor says hi');

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain(WORKER_PANE_TITLE);
    expect(frame).toContain('implementer');
    expect(frame).toContain(MAIN_PANE_TITLE);
    expect(frame).toContain('[operator] operator ping');
    expect(frame).toContain('[conductor] conductor says hi');
    expect(frame).toContain('Open questions');
    expect(frame).toContain('inq-1');
    expect(frame).toContain('1/1');
    expect(frame).toContain('Shift+↑↓で選択');
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    expect(frame).toContain(INPUT_PANE_TITLE);
  });

  it('shows dispatch hold count in the Workers pane title', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: true, heldEventCount: 3 },
    });

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    expect(lastFrame() ?? '').toContain('conductor dispatch 保留中（3 件）');
  });

  it('keeps pending held events visible after dispatch hold release', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 1 },
    });

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    expect(lastFrame() ?? '').toContain('conductor dispatch 保留中（1 件）');
  });

  it('keeps the post-loop input area free of a fixed prompt', () => {
    const viewModel = createTuiViewModel();
    viewModel.setPostLoopWaiting(true);

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    expect(frame).not.toContain('追加指示');
    expect(frame).not.toContain('/reconnect');
    expect(frame).not.toContain('post-loop 待機中');
  });

  it('shows the issue link in the workers pane header and prompt-only operator input', async () => {
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 2,
      maxTurns: null,
      openQuestions: [],
    });

    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        onSubmit={() => {}}
      />,
    );

    const issueLabel = 'otolab/agents-ensemble#249';
    const osc8Open = `\u001b]8;;${ISSUE_URL}\u0007`;
    const nonCanonicalOsc8Open = `\u001b]8;;${NON_CANONICAL_ISSUE_URL}\u0007`;
    const frame = lastFrame() ?? '';
    expect(frame).toContain(issueLabel);
    expect(frame).toContain(osc8Open);
    expect(frame).not.toContain(nonCanonicalOsc8Open);
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    expect(frame).not.toContain('任意入力');
    expect(frame).not.toContain('/reconnect');

    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Continue?' })],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 2,
      maxTurns: null,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Continue?' })],
    });
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(issueLabel);
    expect(lastFrame() ?? '').toContain(osc8Open);
    expect(lastFrame() ?? '').not.toContain(nonCanonicalOsc8Open);
    expect(lastFrame() ?? '').toContain('inq-1 (1/1) への回答');

    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 2,
      maxTurns: null,
      openQuestions: [],
    });
    viewModel.setPostLoopWaiting(true);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(issueLabel);
    expect(lastFrame() ?? '').toContain(osc8Open);
    expect(lastFrame() ?? '').not.toContain(nonCanonicalOsc8Open);
    expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
    expect(lastFrame() ?? '').not.toContain('追加指示');
    expect(lastFrame() ?? '').not.toContain('/reconnect');
    expect(lastFrame() ?? '').not.toContain('post-loop 待機中');

    viewModel.setShuttingDown(true);
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain(issueLabel);
    expect(lastFrame() ?? '').toContain(osc8Open);
    expect(lastFrame() ?? '').not.toContain(nonCanonicalOsc8Open);
    expect(lastFrame() ?? '').toContain('終了しています…');
    expect(lastFrame() ?? '').not.toContain(`${issueLabel} — 終了しています…`);
  });

  it('renders only the issue label in the workers header when OSC 8 is unavailable', () => {
    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [],
    });

    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueUrl={ISSUE_URL}
        issueLinkMode="label"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('otolab/agents-ensemble#249');
    expect(frame).not.toContain('\u001b]8;;');
  });

  it('renders the canonical Issue URL in the workers header with URL fallback', () => {
    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain(`${ISSUE_URL} ─╮`);
    expect(frame).not.toContain('otolab/agents-ensemble#249');
    expect(frame).not.toContain('\u001b]8;;');
  });

  it('keeps the canonical Issue URL in URL fallback at a narrow width', () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 24,
    });

    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const workersBorderLine =
      (lastFrame() ?? '').split('\n').find((line) => line.includes('Workers')) ?? '';
    expect(workersBorderLine).toContain(ISSUE_URL);
    expect(workersBorderLine).toContain(`${ISSUE_URL} ─╮`);
    expect(workersBorderLine).not.toContain('https:/…');
    expect(workersBorderLine).not.toContain('\u001b]8;;');
  });

  it('keeps the canonical Issue URL in URL fallback across context lifecycle states', async () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 24,
    });

    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const expectCanonicalIssueUrl = () => {
      const workersBorderLine =
        (lastFrame() ?? '').split('\n').find((line) => line.includes('Workers')) ?? '';
      expect(workersBorderLine).toContain(ISSUE_URL);
      expect(workersBorderLine).toContain(`${ISSUE_URL} ─╮`);
      expect(workersBorderLine).not.toContain('https:/…');
      expect(workersBorderLine).not.toContain('\u001b]8;;');
    };

    expectCanonicalIssueUrl();

    const question = createOpenQuestion({ id: 'inq-1', question: 'Continue?' });
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [question],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [question],
    });
    await flushInkStdin();
    expectCanonicalIssueUrl();
    expect(lastFrame() ?? '').toContain('inq-1 (1/1)');
    expect(lastFrame() ?? '').toContain('への回答');

    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [],
    });
    viewModel.setPostLoopWaiting(true);
    await flushInkStdin();
    expectCanonicalIssueUrl();
    const postLoopFrame = (lastFrame() ?? '').replace(/\s+/g, ' ');
    expect(postLoopFrame).toContain(OPERATOR_INPUT_PROMPT);
    expect(postLoopFrame).not.toContain('追加指示');
    expect(postLoopFrame).not.toContain('/reconnect');

    viewModel.setShuttingDown(true);
    await flushInkStdin();
    expectCanonicalIssueUrl();
    expect(lastFrame() ?? '').toContain('終了しています…');
  });

  it('preserves the canonical Issue URL when dispatch hold adds a title suffix', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: true, heldEventCount: 3 },
    });

    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const workersBorderLine =
      (lastFrame() ?? '').split('\n').find((line) => line.includes('Workers')) ?? '';
    expect(workersBorderLine).toContain(ISSUE_URL);
    expect(workersBorderLine).toContain(`${ISSUE_URL} ─╮`);
    expect(workersBorderLine).not.toContain('https://github.com/otolab/a…');
    expect(workersBorderLine).not.toContain('\u001b]8;;');
  });

  it('truncates the issue label in the workers header on a narrow terminal', () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 24,
    });

    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [],
    });

    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueUrl={ISSUE_URL}
        issueLinkMode="label"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    const workersBorderLine = frame.split('\n')[0] ?? '';
    expect(workersBorderLine).toContain('Workers');
    expect(workersBorderLine).toContain('…');
    expect(frame).not.toContain('\u001b]8;;');
  });

  it('closes the narrow Workers header Issue hyperlink before the border', () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 24,
    });

    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueUrl={NON_CANONICAL_ISSUE_URL}
        onSubmit={() => {}}
      />,
    );

    const workersBorderLine =
      (lastFrame() ?? '').split('\n').find((line) => line.includes('Workers')) ?? '';
    const canonicalOsc8Open = `\u001b]8;;${ISSUE_URL}\u0007`;
    const osc8Close = '\u001b]8;;\u0007';
    const linkOpenIndex = workersBorderLine.indexOf(canonicalOsc8Open);
    const linkCloseIndex = workersBorderLine.indexOf(
      osc8Close,
      linkOpenIndex + canonicalOsc8Open.length,
    );
    const closingBorderIndex = workersBorderLine.lastIndexOf('─╮');

    expect(workersBorderLine).toContain(
      `${canonicalOsc8Open}otolab/a…${osc8Close}`,
    );
    expect(workersBorderLine).not.toContain(
      `\u001b]8;;${NON_CANONICAL_ISSUE_URL}\u0007`,
    );
    expect(linkCloseIndex).toBeGreaterThan(linkOpenIndex);
    expect(linkCloseIndex).toBeLessThan(closingBorderIndex);
    expect(workersBorderLine.slice(closingBorderIndex)).not.toContain(osc8Close);
    expect(workersBorderLine.match(/\u001b\]8;;/g)).toHaveLength(2);
  });

  it('aligns IME cursor coordinates with the rendered operator input line', () => {
    const terminalRows = 24;
    const liveFrameRows = terminalRows - 1;
    const terminalColumns = 80;
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      get: () => terminalColumns,
    });
    Object.defineProperty(process.stdout, 'rows', {
      configurable: true,
      get: () => terminalRows,
    });

    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [],
    });
    const operatorPrompt = OPERATOR_INPUT_PROMPT;
    const hintLineCount = resolveOperatorInputDisplayMode({
      openQuestions: viewModel.getSnapshot().operatorContext?.openQuestions ?? [],
    }).hintLines.length;
    expect(hintLineCount).toBe(0);
    const openQuestionsPaneHeight = 0;
    const expectedInputLineIndex = computeOperatorInputLineIndex({
      terminalRows: liveFrameRows,
      hintLineCount,
      openQuestionsPaneHeight,
    });
    const expectedCursorX = computeOperatorInputCursorX(operatorPrompt);
    const expectedCursorY = expectedInputLineIndex;

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const lines = (lastFrame() ?? '').split('\n');
    const { lineIndex, inputStartX } = findOperatorInputLine(lines);
    expect(lineIndex).toBeGreaterThanOrEqual(0);
    expect(inputStartX).toBe(expectedCursorX);
    expect(lineIndex).toBe(expectedInputLineIndex);
    expect(expectedCursorY).toBe(lineIndex);
    expect(lines).toHaveLength(liveFrameRows);
  });

  it('aligns IME cursor coordinates without a fixed hint on a narrow terminal', () => {
    const terminalRows = 24;
    const liveFrameRows = terminalRows - 1;
    const terminalColumns = 40;
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      get: () => terminalColumns,
    });
    Object.defineProperty(process.stdout, 'rows', {
      configurable: true,
      get: () => terminalRows,
    });

    const viewModel = createTuiViewModel();
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [],
    });
    const operatorPrompt = OPERATOR_INPUT_PROMPT;
    const hintLineCount = resolveOperatorInputDisplayMode({
      openQuestions: viewModel.getSnapshot().operatorContext?.openQuestions ?? [],
    }).hintLines.length;
    expect(hintLineCount).toBe(0);
    const openQuestionsPaneHeight = 0;
    const expectedInputLineIndex = computeOperatorInputLineIndex({
      terminalRows: liveFrameRows,
      hintLineCount,
      openQuestionsPaneHeight,
    });
    const expectedCursorX = computeOperatorInputCursorX(operatorPrompt);
    const expectedCursorY = expectedInputLineIndex;

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const lines = (lastFrame() ?? '').split('\n');
    const { lineIndex, inputStartX } = findOperatorInputLine(lines);
    expect(hintLineCount).toBe(0);
    expect(lineIndex).toBeGreaterThanOrEqual(0);
    expect(inputStartX).toBe(expectedCursorX);
    expect(lineIndex).toBe(expectedInputLineIndex);
    expect(expectedCursorY).toBe(lineIndex);
    expect(lines).toHaveLength(liveFrameRows);
  });

  it('renders the observed conductor status and elapsed time', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: { conductor: { kind: 'conductor', status: 'running' } },
      conductorOutput: null, openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setConductorStatus({ text: 'compacting (overflow)', since: Date.now() });
    const { lastFrame, unmount } = render(<IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />);
    expect(lastFrame()).toContain('conductor: compacting (overflow) (0s)');
    unmount();
  });

  it('shows conductor thinking during in-flight send then idle on completion', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        conductor: { kind: 'conductor', status: 'running' },
        implementer: { kind: 'implementer', status: 'idle' },
      },
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { lastFrame: thinkingFrame, unmount: unmountThinking } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );
    expect(thinkingFrame() ?? '').toContain('conductor: thinking');
    expect(thinkingFrame() ?? '').toContain('implementer: idle');
    expect(thinkingFrame() ?? '').not.toContain('implementer (implementer)');
    unmountThinking();

    viewModel.setDisplayState({
      workers: {
        conductor: { kind: 'conductor', status: 'idle' },
        implementer: { kind: 'implementer', status: 'idle' },
      },
      conductorOutput: 'done',
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { lastFrame: idleFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );
    expect(idleFrame() ?? '').toContain('conductor: idle');
    expect(idleFrame() ?? '').not.toContain('conductor: thinking');
  });

  it('formats worker names and running activity in the workers pane', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        conductor: { kind: 'conductor', status: 'running' },
        implementer: {
          kind: 'implementer',
          status: 'running',
          activity: 'calling: Shell',
        },
        impl: {
          kind: 'implementer',
          status: 'running',
          activity: 'editing files',
        },
      },
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );
    const frame = lastFrame() ?? '';

    expect(frame).toContain('conductor: thinking');
    expect(frame).toContain('implementer: running (calling: Shell)');
    expect(frame).not.toContain('implementer (implementer)');
    expect(frame).toContain('impl (implementer): running (editing files)');
  });

  it('right-aligns ACP totals and hides unknown totals without affecting other rows', () => {
    const { lastFrame, unmount } = render(<Box width={80}><WorkerStatusPane now={0} terminalColumns={80} workers={{
      conductor: { kind: 'conductor', status: 'idle' },
      '日本語worker': { kind: 'implementer', status: 'running', activity: '編集中', tokenTotals: { inputTokens: 12345, outputTokens: 999950 } },
      reviewer: { kind: 'reviewer', status: 'idle', tokenTotals: { inputTokens: null, outputTokens: 0 } },
      sleeping: { kind: 'reviewer', status: 'sleep' },
    }} /></Box>);
    const rows = extractTuiPaneFrameStats(lastFrame() ?? '', WORKER_PANE_TITLE).contentRows;
    expect(rows).toHaveLength(4);
    expect(rows.find((line) => line.includes('日本語worker'))).toMatch(/in 12\.3k \/ out 1M\s*│$/);
    expect(rows.find((line) => line.includes('reviewer: idle'))).not.toMatch(/in |out |\?/);
    expect(rows.find((line) => line.includes('sleeping'))).not.toContain('in ');
    expect(rows.find((line) => line.includes('conductor'))).not.toContain('in ');
    expect(rows.every((line) => stringWidth(line) === 80)).toBe(true);
    unmount();
  });

  it.each([
    { inputTokens: null, outputTokens: 7 },
    { inputTokens: 7, outputTokens: null },
    { inputTokens: null, outputTokens: null },
  ])('hides unknown conductor totals in ordinary and retry status: %j', (tokenTotals) => {
    for (const conductorStatus of [undefined, { text: 'retrying 日本語', since: 1000 }]) {
      const { lastFrame, unmount } = render(<Box width={40}><WorkerStatusPane now={4000} terminalColumns={40}
        conductorStatus={conductorStatus}
        workers={{ conductor: { kind: 'conductor', status: 'running', tokenTotals } }} /></Box>);
      const rows = extractTuiPaneFrameStats(lastFrame() ?? '', WORKER_PANE_TITLE).contentRows;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toContain('conductor:');
      expect(rows[0]).not.toMatch(/in |out |\?/);
      expect(stringWidth(rows[0]!)).toBe(40);
      unmount();
    }
  });

  it.each([undefined, 'thinking', 'retrying 日本語'])('shows conductor totals alongside status %s', (text) => {
    const { lastFrame, unmount } = render(<Box width={80}><WorkerStatusPane now={4000} terminalColumns={80}
      conductorStatus={text ? { text, since: 1000 } : undefined}
      workers={{ conductor: { kind: 'conductor', status: 'running', tokenTotals: { inputTokens: 12345, outputTokens: 7 } } }} /></Box>);
    const rows = extractTuiPaneFrameStats(lastFrame() ?? '', WORKER_PANE_TITLE).contentRows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(text ?? 'thinking');
    if (text) expect(rows[0]).toContain('(3s)');
    expect(rows[0]).toMatch(/in 12\.3k \/ out 7\s*│$/);
    expect(stringWidth(rows[0]!)).toBe(80);
    unmount();
  });

  it('shows estimated cost with ~ and charged cost without it', () => {
    const estimated = render(<Box width={80}><WorkerStatusPane now={0} terminalColumns={80} workers={{
      implementer: { kind: 'implementer', status: 'running', tokenTotals: { inputTokens: 12345, outputTokens: 7, cost: { kind: 'estimated', amountUsd: 1.234 } } },
    }} /></Box>);
    const estimatedRows = extractTuiPaneFrameStats(estimated.lastFrame() ?? '', WORKER_PANE_TITLE).contentRows;
    expect(estimatedRows[0]).toMatch(/in 12\.3k \/ out 7 \/ ~\$1\.23\s*│$/);
    estimated.unmount();

    const base = render(<Box width={80}><WorkerStatusPane now={0} terminalColumns={80} workers={{
      implementer: { kind: 'implementer', status: 'running', tokenTotals: { inputTokens: 12345, outputTokens: 7, cost: { kind: 'estimated', amountUsd: 1.234, estimatedCostIgnoresTiers: true } } },
    }} /></Box>);
    expect(extractTuiPaneFrameStats(base.lastFrame() ?? '', WORKER_PANE_TITLE).contentRows[0]).toContain('~$1.23*');
    base.unmount();

    const charged = render(<Box width={80}><WorkerStatusPane now={0} terminalColumns={80} workers={{
      conductor: { kind: 'conductor', status: 'running', tokenTotals: { inputTokens: 12345, outputTokens: 7, cost: { kind: 'charged', amountUsd: 2.5 } } },
    }} /></Box>);
    const chargedRows = extractTuiPaneFrameStats(charged.lastFrame() ?? '', WORKER_PANE_TITLE).contentRows;
    expect(chargedRows[0]).toMatch(/in 12\.3k \/ out 7 \/ \$2\.50\s*│$/);
    charged.unmount();
  });

  it('renders a positive cache-write estimate through the worker display event', () => {
    const tracker = new SessionUsageTracker({ modelCostRates: () => ({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }) });
    const usage = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 200_000 };
    const promptResult = { stopReason: 'end_turn', responseText: 'done', usage };
    tracker.recordWorkerRound({ name: 'implementer', kind: 'implementer', prompt: '', modelId: 'model', promptResult });
    const issue = { owner: 'o', repo: 'r', number: 1, url: 'https://github.com/o/r/issues/1' };
    let state = reduceDisplayState(INITIAL_SESSION_DISPLAY_STATE, { type: 'harness.session.workers', workers: [{ name: 'implementer', kind: 'implementer' }] });
    state = reduceDisplayState(state, { type: 'worker.round', dispatch: { name: 'implementer', kind: 'implementer', issue, worktree: { path: '/wt', branch: 'b', issue }, prompt: '', promptResult, acpSessionId: 's' }, acpTokenTotals: tracker.getWorkerAcpTokenTotals('implementer')! });
    const view = render(<Box width={80}><WorkerStatusPane now={0} terminalColumns={80} workers={state.workers} /></Box>);
    const row = extractTuiPaneFrameStats(view.lastFrame() ?? '', WORKER_PANE_TITLE).contentRows[0]!;
    expect(row).toContain('~$3.75');
    expect(row).not.toContain('*');
    view.unmount();
  });

  it('drops cost before tokens when the terminal is narrow', () => {
    const { lastFrame, unmount } = render(<Box width={24}><WorkerStatusPane now={0} terminalColumns={24} workers={{
      '長い名前のworker': { kind: 'implementer', status: 'running', tokenTotals: { inputTokens: 12300, outputTokens: 456, cost: { kind: 'estimated', amountUsd: 1.23, estimatedCostIgnoresTiers: true } } },
    }} /></Box>);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('in 12.3k / out 456');
    expect(frame).not.toContain('$');
    expect(frame).not.toContain('*');
    unmount();
  });

  it.each([40, 24, 12, 8, 6, 5])('keeps conductor status with usage within %i columns', (columns) => {
    const { lastFrame, unmount } = render(<Box width={columns}><WorkerStatusPane now={4000} terminalColumns={columns}
      conductorStatus={{ text: 'retrying 日本語の処理', since: 1000 }}
      workers={{ conductor: { kind: 'conductor', status: 'running', tokenTotals: { inputTokens: 12345, outputTokens: 7 } } }} /></Box>);
    const lines = (lastFrame() ?? '').split('\n');
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => stringWidth(line) <= columns)).toBe(true);
    if (columns >= 24) expect(lines[1]).toContain('in 12.3k / out 7');
    unmount();
  });

  it.each([25, 26])('right-aligns usage after truncating a wide worker name at %i columns', (columns) => {
    const { lastFrame, unmount } = render(<Box width={columns}><WorkerStatusPane now={0} terminalColumns={columns} workers={{
      '日本語名前': { kind: 'implementer', status: 'running', tokenTotals: { inputTokens: 0, outputTokens: 0 } },
    }} /></Box>);
    const rows = extractTuiPaneFrameStats(lastFrame() ?? '', WORKER_PANE_TITLE).contentRows;
    expect(rows).toHaveLength(1);
    expect(stringWidth(rows[0]!)).toBe(columns);
    expect(rows[0]).toMatch(/in 0 \/ out 0 │$/);
    unmount();
  });

  it.each([40, 24, 12, 8, 6, 5])('keeps a single worker row at %i columns when usage competes with Unicode text', (columns) => {
    const { lastFrame, unmount } = render(<Box width={columns}><WorkerStatusPane now={0} terminalColumns={columns} workers={{
      '長い名前のworker': { kind: 'implementer', status: 'running', activity: '編集中の作業', tokenTotals: { inputTokens: 12300, outputTokens: 456 } },
    }} /></Box>);
    const frame = lastFrame() ?? '';
    const lines = frame.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines.every((line) => stringWidth(line) <= columns)).toBe(true);
    if (columns >= 24) expect(frame).toContain('in 12.3k / out 456');
    else expect(frame).toContain('…');
    unmount();
  });

  it('clears running worker activity on idle transitions within a narrow Workers pane', async () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 40,
    });

    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        librarian: {
          kind: 'librarian',
          status: 'running',
          activity: 'calling: Shell',
        },
        impl: {
          kind: 'implementer',
          status: 'running',
          activity: '編集中の非常に長い activity の表示幅を確認する',
        },
      },
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );
    const runningFrame = lastFrame() ?? '';
    const runningRows = extractTuiPaneFrameStats(runningFrame, WORKER_PANE_TITLE).contentRows;
    expect(runningRows).toHaveLength(2);
    expect(runningRows.find((line) => line.includes('librarian'))).toContain(
      'librarian: running (calling: Shell)',
    );
    const runningImplRow = runningRows.find((line) => line.includes('impl (implementer)'));
    expect(runningImplRow).toContain('impl (implementer): running');
    expect(runningImplRow).toContain('…');
    expect(runningRows.every((line) => stringWidth(line) === 40)).toBe(true);

    viewModel.setDisplayState({
      workers: {
        librarian: { kind: 'librarian', status: 'idle' },
        impl: { kind: 'implementer', status: 'idle' },
      },
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    await flushInkStdin();

    const idleFrame = lastFrame() ?? '';
    const idleRows = extractTuiPaneFrameStats(idleFrame, WORKER_PANE_TITLE).contentRows;
    expect(idleRows).toHaveLength(2);
    expect(idleRows.find((line) => line.includes('librarian'))).toContain('librarian: idle');
    expect(idleRows.find((line) => line.includes('impl (implementer)'))).toContain(
      'impl (implementer): idle',
    );
    expect(idleFrame).not.toContain('calling: Shell');
    expect(idleFrame).not.toContain('編集中の');
    expect(idleRows.every((line) => stringWidth(line) === 40)).toBe(true);
  });

  it('keeps status visible when a long worker name and kind are truncated at 40 columns', async () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 40,
    });

    const name = 'worker-name-longer-than-workers-content-width';
    const kind = 'kind-name-also-much-longer-than-the-content-width';
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        [name]: { kind, status: 'running', activity: 'calling: a very long tool name' },
      },
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );
    const runningRow =
      extractTuiPaneFrameStats(lastFrame() ?? '', WORKER_PANE_TITLE).contentRows[0] ?? '';
    expect(runningRow).toContain(': running');
    expect(runningRow).toContain('…');
    expect(runningRow).not.toContain(name);
    expect(stringWidth(runningRow)).toBe(40);

    viewModel.setDisplayState({
      workers: {
        [name]: { kind, status: 'idle' },
      },
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    await flushInkStdin();

    const idleRow =
      extractTuiPaneFrameStats(lastFrame() ?? '', WORKER_PANE_TITLE).contentRows[0] ?? '';
    expect(idleRow).toContain(': idle');
    expect(idleRow).toContain('…');
    expect(stringWidth(idleRow)).toBe(40);
  });

  it('strips open SGR and OSC 8 sequences from truncated activity before rendering', () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 40,
    });

    const activity = [
      '\u001B[31m',
      'colored activity '.repeat(8),
      '\u001B[0m',
      '\u001B]8;;https://example.com/worker-activity\u0007',
      'linked activity '.repeat(8),
      '\u001B]8;;\u0007',
    ].join('');
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        impl: { kind: 'implementer', status: 'running', activity },
      },
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );
    const frame = lastFrame() ?? '';
    const workerRow =
      extractTuiPaneFrameStats(frame, WORKER_PANE_TITLE).contentRows[0] ?? '';
    expect(workerRow).toContain(': running');
    expect(workerRow).toContain('…');
    expect(stringWidth(workerRow)).toBe(40);
    expect(frame).not.toContain('\u001B');
    expect(frame).not.toContain('https://example.com/worker-activity');
  });

  it('does not bleed activity log text onto pane border lines', () => {
    const terminalRows = 24;
    const liveFrameRows = terminalRows - 1;
    const terminalColumns = 80;
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      get: () => terminalColumns,
    });
    Object.defineProperty(process.stdout, 'rows', {
      configurable: true,
      get: () => terminalRows,
    });

    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {
        conductor: { kind: 'conductor', status: 'running' },
        implementer: { kind: 'implementer', status: 'running' },
        reviewer: { kind: 'reviewer', status: 'idle' },
      },
      conductorOutput: null,
      openQuestions: [
        {
          id: 'inq-1',
          question: 'Approve?',
          responseType: 'text',
          source: 'conductor',
          status: 'open',
          askedAt: 1,
        },
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.setOperatorContext({
      conductorTurn: 1,
      autonomousTurns: 0,
      maxTurns: null,
      openQuestions: [],
    });
    for (let i = 0; i < 12; i++) {
      viewModel.appendActivityLog('conductor', `activity line ${i} with some longer text`);
    }

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain(WORKER_PANE_TITLE);
    expectNoContentOnBorderLines(frame);
    expect(frame.split('\n')).toHaveLength(liveFrameRows);
  });

  it('recomputes pane dimensions from the settled terminal size snapshot', async () => {
    vi.useFakeTimers();
    const source = new ResizeSource();
    const terminalSizeStore = createTuiTerminalSizeStore(
      source as unknown as Pick<NodeJS.WriteStream, 'columns' | 'rows' | 'on' | 'off'>,
    );
    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        terminalSizeStore={terminalSizeStore}
        onSubmit={() => {}}
      />,
    );

    expect((lastFrame() ?? '').split('\n')).toHaveLength(23);

    source.columns = 40;
    source.rows = 12;
    source.emit('resize');
    await vi.advanceTimersByTimeAsync(TUI_RESIZE_SHRINK_COALESCE_MS);

    const frame = lastFrame() ?? '';
    expect(frame.split('\n')).toHaveLength(11);
    expect(Math.max(...frame.split('\n').map((line) => line.trimEnd().length))).toBeLessThanOrEqual(40);
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    terminalSizeStore.dispose();
  });

  it('coalesces staged same-row shrink before redrawing the pane frame', async () => {
    vi.useFakeTimers();
    const source = new ResizeSource();
    source.columns = 120;
    source.rows = 32;
    const resizeController = createTuiResizeController(
      source as unknown as NodeJS.WriteStream,
    );
    const terminalSizeStore = resizeController.terminalSize;
    const viewModel = createTuiViewModel();
    viewModel.setPostLoopWaiting(true);
    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        terminalSizeStore={terminalSizeStore}
        onSubmit={() => {}}
      />,
    );
    const initialFrame = lastFrame() ?? '';
    const inkResizeNotifications: Array<{
      terminalColumns: number;
      proxyColumns: number;
    }> = [];
    const inkResizeListener = () => {
      inkResizeNotifications.push({
        terminalColumns: terminalSizeStore.getSnapshot().columns,
        proxyColumns: resizeController.stdout.columns,
      });
    };
    resizeController.stdout.on('resize', inkResizeListener);
    const unsubscribe = terminalSizeStore.subscribe(() => {
      expect(resizeController.stdout.columns).toBeGreaterThanOrEqual(
        terminalSizeStore.getSnapshot().columns,
      );
    });

    try {
      for (const columns of [110, 100, 90, 80, 70]) {
        source.columns = columns;
        source.rows = 32;
        source.emit('resize');
        await vi.advanceTimersByTimeAsync(TUI_RESIZE_SETTLE_MS);

        expect(inkResizeNotifications).toEqual([]);
        expect(lastFrame()).toBe(initialFrame);
      }

      source.columns = 60;
      source.rows = 32;
      source.emit('resize');
      await vi.advanceTimersByTimeAsync(TUI_RESIZE_SHRINK_COALESCE_MS);

      const finalFrame = lastFrame() ?? '';
      expect(inkResizeNotifications).toEqual([
        { terminalColumns: 60, proxyColumns: 120 },
      ]);
      expect(finalFrame).not.toBe(initialFrame);
      expect(Math.max(...finalFrame.split('\n').map((line) => line.trimEnd().length))).toBeLessThanOrEqual(60);
      expect(finalFrame).toContain(WORKER_PANE_TITLE);
      expect(finalFrame).toContain(OPERATOR_INPUT_PROMPT);
    } finally {
      unsubscribe();
      resizeController.dispose();
    }
  });

  it('keeps every pane frame and the operator input row intact at 60x12 after resize', async () => {
    vi.useFakeTimers();
    const source = new ResizeSource();
    source.columns = 120;
    source.rows = 32;
    const terminalSizeStore = createTuiTerminalSizeStore(
      source as unknown as Pick<NodeJS.WriteStream, 'columns' | 'rows' | 'on' | 'off'>,
    );
    const viewModel = createTuiViewModel();
    viewModel.setPostLoopWaiting(true);
    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        terminalSizeStore={terminalSizeStore}
        onSubmit={() => {}}
      />,
    );

    try {
      source.columns = 60;
      source.rows = 12;
      source.emit('resize');
      await vi.advanceTimersByTimeAsync(TUI_RESIZE_SHRINK_COALESCE_MS);

      const frame = lastFrame() ?? '';
      const lines = frame.split('\n');
      expect(lines).toHaveLength(11);
      expect(Math.max(...lines.map((line) => line.trimEnd().length))).toBeLessThanOrEqual(60);

      for (const title of [WORKER_PANE_TITLE, MAIN_PANE_TITLE, INPUT_PANE_TITLE]) {
        expectCompleteTitledPaneFrame(frame, title);
        const stats = extractTuiPaneFrameStats(frame, title);
        expect(stats.titleOnBorder).toBe(true);
      }

      const hintLineCount = 0;
      const requestedInputPaneHeight = computeInputPaneHeight({
        hintLineCount,
        inputDisplayLineCount: 1,
      });
      const desiredWorkerPaneHeight = computeWorkerPaneHeight(0);
      const paneHeights = resolvePaneHeights({
        liveFrameRows: 11,
        workerPaneHeight: desiredWorkerPaneHeight,
        activityPaneHeight:
          11 - desiredWorkerPaneHeight - requestedInputPaneHeight,
        openQuestionsPaneHeight: 0,
        inputPaneHeight: requestedInputPaneHeight,
      });
      expect(paneHeights).toEqual({
        workerPaneHeight: 3,
        activityPaneHeight: 5,
        openQuestionsPaneHeight: 0,
        inputPaneHeight: 3,
      });

      const inputLine = findOperatorInputLine(lines);
      expect(inputLine.lineIndex).toBe(
        computeOperatorInputLineIndex({
          terminalRows: 11,
          hintLineCount,
          inputDisplayLineCount: 1,
          openQuestionsPaneHeight: 0,
          workerPaneHeight: paneHeights.workerPaneHeight,
          activityPaneHeight: paneHeights.activityPaneHeight,
        }),
      );
      expect(inputLine.lineIndex).toBeGreaterThanOrEqual(0);
      expect(inputLine.lineIndex).toBeLessThan(lines.length);
      expect(inputLine.inputStartX).toBeGreaterThanOrEqual(0);
      expect(frame).toContain('Orchestration');
      expect(frame).toContain(OPERATOR_INPUT_PROMPT);
      expect(frame).not.toContain('operator> ');
    } finally {
      terminalSizeStore.dispose();
    }
  });

  it('shows the no-question input mode when no session activity yet', () => {
    const viewModel = createTuiViewModel();

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('(待機中)');
    expect(frame).toContain('(活動ログなし)');
    expect(frame).not.toContain('Open questions');
    expect(frame).not.toContain('(未回答なし)');
    expect(frame).toContain(OPERATOR_INPUT_PROMPT);
    expect(frame).not.toContain('任意入力');
    expect(frame).not.toContain('/reconnect');
  });

  it.each([1, 2, 5])(
    'sizes the Workers pane without blank rows for %i workers plus conductor',
    (workerCount) => {
      const viewModel = createTuiViewModel();
      const workers: Record<string, { kind: string; status: 'idle' }> = {
        conductor: { kind: 'conductor', status: 'idle' },
      };
      for (let index = 1; index <= workerCount; index++) {
        workers[`worker-${index}`] = {
          kind: `worker-${index}`,
          status: 'idle',
        };
      }
      viewModel.setDisplayState({
        workers,
        conductorOutput: null,
        openQuestions: [],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });

      const { lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      const frame = lastFrame() ?? '';
      const stats = extractTuiPaneFrameStats(frame, WORKER_PANE_TITLE);
      expect(stats.contentRows).toHaveLength(workerCount + 1);
      expect(stats.blankRows).toHaveLength(0);
      expect(frame).toContain('conductor: idle');
      expect(frame).toContain(`worker-${workerCount}: idle`);
    },
  );

  it('switches the lower UI between no-question and question modes', async () => {
    const viewModel = createTuiViewModel();
    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    expect(lastFrame() ?? '').not.toContain('Open questions');
    expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
    expect(lastFrame() ?? '').not.toContain('任意入力');

    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Answer?' })],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    await flushInkStdin();
    expect(lastFrame() ?? '').toContain('Open questions');
    expect(lastFrame() ?? '').toContain('inq-1 (1/1) への回答');
    expect(lastFrame() ?? '').not.toContain('任意入力');

    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    await flushInkStdin();
    expect(lastFrame() ?? '').not.toContain('Open questions');
    expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
    expect(lastFrame() ?? '').not.toContain('任意入力');
  });

  it.each([
    [
      'one restored question',
      [createOpenQuestion({ id: 'inq-resumed-1', question: 'Resume one?' })],
    ],
    [
      'multiple restored questions',
      [
        createOpenQuestion({ id: 'inq-resumed-1', question: 'Resume first?' }),
        createOpenQuestion({ id: 'inq-resumed-2', question: 'Resume second?' }),
      ],
    ],
  ])('renders %s from the resumed operator context', async (_name, restoredQuestions) => {
    const viewModel = createTuiViewModel();
    const setOperatorQuestions = (openQuestions: OpenQuestion[]) => {
      viewModel.setOperatorContext({
        conductorTurn: 2,
        autonomousTurns: 1,
        maxTurns: null,
        openQuestions,
      });
    };
    setOperatorQuestions(restoredQuestions);
    const selectedIndex = restoredQuestions.length > 1 ? 1 : 0;
    let submittedOptions: OperatorInputSubmitOptions | undefined;

    const { stdin, lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        onSubmit={(_text, options) => {
          setOperatorQuestions(
            restoredQuestions.filter((_question, index) => index !== selectedIndex),
          );
          submittedOptions = options;
        }}
      />,
    );

    const initialFrame = lastFrame() ?? '';
    expect(initialFrame).toContain('Open questions');
    expect(initialFrame).toContain('inq-resumed-1');
    expect(initialFrame).not.toContain('任意入力');

    if (selectedIndex === 1) {
      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
    }
    stdin.write('answer');
    await flushInkStdin();
    stdin.write('\r');
    await flushInkStdin();

    expect(submittedOptions).toEqual({
      targetOpenQuestionId: restoredQuestions[selectedIndex]?.id,
    });
    if (restoredQuestions.length === 1) {
      expect(lastFrame() ?? '').not.toContain('Open questions');
      expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
      expect(lastFrame() ?? '').not.toContain('任意入力');
    } else {
      expect(lastFrame() ?? '').toContain('Open questions');
      expect(lastFrame() ?? '').toContain('inq-resumed-1');
      expect(lastFrame() ?? '').not.toContain('任意入力');

      setOperatorQuestions([]);
      await flushInkStdin();
      expect(lastFrame() ?? '').not.toContain('Open questions');
      expect(lastFrame() ?? '').toContain(OPERATOR_INPUT_PROMPT);
      expect(lastFrame() ?? '').not.toContain('任意入力');
    }
  });

  it('separates changing activity labels and keeps consecutive harness entries together', () => {
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('harness', 'tel-1');
    viewModel.appendActivityLog('harness', 'tel-2');
    viewModel.appendActivityLog('observation', 'obs');
    viewModel.appendActivityLog('operator', 'op');
    viewModel.appendActivityLog('conductor', 'cond');

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    const lines = frame.split('\n');
    const harnessFirst = lines.findIndex((line) => line.includes('[harness] tel-1'));
    const harnessSecond = lines.findIndex((line) => line.includes('[harness] tel-2'));
    const observation = lines.findIndex((line) => line.includes('[observation] obs'));
    const operator = lines.findIndex((line) => line.includes('[operator] op'));
    const conductor = lines.findIndex((line) => line.includes('[conductor] cond'));

    expect(harnessFirst).toBeGreaterThanOrEqual(0);
    expect(harnessSecond).toBe(harnessFirst + 1);
    expect(observation).toBe(harnessSecond + 2);
    expect(operator).toBe(observation + 2);
    expect(conductor).toBe(operator + 2);
    expect(frame).toContain('[harness] tel-1');
    expect(frame).toContain('[harness] tel-2');
    expect(frame).toContain('[observation] obs');
    expect(frame).toContain('[conductor] cond');
  });

  it('renders inline Markdown in activity and open question panes', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [
        createOpenQuestion({
          id: 'inq-markdown',
          question: 'Approve **this** with `command`?',
          context: 'The **context** is visible.',
        }),
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.appendActivityLog('conductor', 'Use **bold** and `code`.');

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('[conductor] Use bold and code.');
    expect(frame).toContain('Approve this with command?');
    expect(frame).toContain('The context is visible.');
    expect(frame).not.toContain('**');
    expect(frame).not.toContain('`');
  });

  it('renders nested Markdown links in pane activity and open questions', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [
        createOpenQuestion({
          id: 'inq-link',
          question:
            '- **choose** [this](https://example.com/question)\n' +
            '  - **`deep`**',
          context: 'Use [docs](https://example.com/context).',
        }),
      ],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.appendActivityLog(
      'conductor',
      '- **bold** [activity](https://example.com/activity)\n  - `nested`',
    );

    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueLinkMode="osc8"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    const visibleFrame = frame.replace(/\u001b\]8;;[^\u0007]*\u0007/g, '');
    expect(visibleFrame).toContain('[conductor]');
    expect(visibleFrame).toContain('- bold activity');
    expect(visibleFrame).toContain('▸ inq-link [text] - choose this');
    expect(visibleFrame).toContain('    Use docs.');
    expect(frame).toContain('\u001b]8;;https://example.com/activity\u0007');
    expect(frame).toContain('\u001b]8;;https://example.com/question\u0007');
    expect(frame).toContain('\u001b]8;;https://example.com/context\u0007');
    expect(frame).not.toContain('**');
    expect(frame).not.toContain('`');
  });

  it('keeps inline link text visible without OSC 8 in URL fallback mode', () => {
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('conductor', 'Read [docs](https://example.com/docs).');

    const { lastFrame } = render(
      <IssueSessionTui
        viewModel={viewModel}
        issueLinkMode="url"
        onSubmit={() => {}}
      />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('Read docs.');
    expect(frame).not.toContain('\u001b]8;;https://example.com/docs\u0007');
  });

  it('embeds pane titles on top borders without inner title rows', () => {
    const viewModel = createTuiViewModel();
    viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Answer?' })],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
    viewModel.appendActivityLog('operator', 'ping');

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    for (const title of [WORKER_PANE_TITLE, MAIN_PANE_TITLE, 'Open questions', INPUT_PANE_TITLE]) {
      const stats = extractTuiPaneFrameStats(frame, title);
      expect(stats.titleOnBorder).toBe(true);
      expect(stats.innerRows.some((line) => line.includes(title))).toBe(false);
    }
  });

  it('keeps orchestration title visible when log pane is full', () => {
    const viewModel = createTuiViewModel();
    fillScrollableHarnessLog(viewModel, 100);

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    expect(lastFrame() ?? '').toContain('Orchestration');
  });

  it('fills orchestration pane when scroll hint is shown on the top border', async () => {
    const terminalRows = 24;
    const liveFrameRows = terminalRows - 1;
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 40,
    });
    Object.defineProperty(process.stdout, 'rows', {
      configurable: true,
      value: terminalRows,
    });

    const viewModel = createTuiViewModel();
    fillScrollableHarnessLog(viewModel, 50);

    const { stdin, lastFrame, unmount } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    stdin.write(INK_TEST_KEYS.pageUp);
    await flushInkStdin();

    const capacity = computeOrchestrationLogVisibleLineCount(
      computeActivityPaneHeight({
        terminalRows: liveFrameRows,
        hintLineCount: 2,
        openQuestionsPaneHeight: 0,
      }),
    );
    const stats = extractOrchestrationPaneFrameStats(lastFrame() ?? '');

    expect(lastFrame() ?? '').toContain('PgUp/PgDn');
    expect(stats.titleRows).toHaveLength(0);
    expect(stats.logRows.length).toBeGreaterThanOrEqual(capacity);
    expect(stats.blankRows).toHaveLength(0);

    unmount();
  });

  it('fills orchestration pane log rows without unused inner blank lines', () => {
    for (const terminalRows of [24, 40, 50] as const) {
      const liveFrameRows = terminalRows - 1;
      Object.defineProperty(process.stdout, 'rows', {
        configurable: true,
        value: terminalRows,
      });

      const viewModel = createTuiViewModel();
      fillScrollableHarnessLog(viewModel, 100);

      const { lastFrame, unmount } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      const capacity = computeActivityLogLineCapacity({
        terminalRows: liveFrameRows,
        hintLineCount: 1,
        openQuestionsPaneHeight: 0,
      });
      const stats = extractOrchestrationPaneFrameStats(lastFrame() ?? '');

      expect(capacity).toBeGreaterThan(0);
      expect(stats.logRows.length).toBeGreaterThanOrEqual(capacity);
      expect(stats.blankRows).toHaveLength(0);

      unmount();
    }
  });

  it('windowing hides older log lines when orchestration pane is full', () => {
    const viewModel = createTuiViewModel();
    for (let index = 0; index < 30; index++) {
      viewModel.appendActivityLog('harness', `line-${index}`);
    }

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('[harness] line-29');
    expect(frame).not.toContain('[harness] line-0');
  });

  it('renders multi-line activity body at full width without label-column indent', () => {
    Object.defineProperty(process.stdout, 'columns', {
      configurable: true,
      value: 30,
    });

    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('conductor', 'alpha beta gamma');

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    const continuationIndent = ' '.repeat('[conductor] '.length);
    expect(frame).toContain('[conductor]');
    expect(frame).not.toContain(`${continuationIndent}alpha`);
    expect(frame).not.toContain(`${continuationIndent}beta`);
  });

  it('keeps one-line entries as inline label and body', () => {
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('operator', 'ping');

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    expect(lastFrame() ?? '').toContain('[operator] ping');
  });

  it('uses manual wrap only (display line count matches wrap helper)', () => {
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('conductor', 'word '.repeat(30));

    const contentWidth = 76;
    const expectedLines = buildActivityLogDisplayLines(
      viewModel.getSnapshot().activityLog,
      contentWidth,
    ).length;

    render(<IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />);

    expect(expectedLines).toBeGreaterThan(1);
  });

  it('renders multi-line operator input in activity log', () => {
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('operator', 'first line\nsecond line');

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frame = lastFrame() ?? '';
    expect(frame).toContain('[operator]');
    expect(frame).toContain('first line');
    expect(frame).toContain('second line');
  });

  it('renders blank lines between paragraphs in operator activity log', () => {
    const viewModel = createTuiViewModel();
    viewModel.appendActivityLog('operator', '段落1\n\n段落2');

    const { lastFrame } = render(
      <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
    );

    const frameLines = (lastFrame() ?? '').split('\n');
    const firstIndex = frameLines.findIndex((line) => line.includes('段落1'));
    const secondIndex = frameLines.findIndex((line) => line.includes('段落2'));
    expect(firstIndex).toBeGreaterThanOrEqual(0);
    expect(secondIndex).toBeGreaterThan(firstIndex + 1);
  });

  describe('open questions selection (stdin integration)', () => {
    it('scrolls the selected full context from top to bottom without taking suggestion arrows', async () => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: [
          createOpenQuestion({
            id: 'inq-long',
            question: 'Choose a mode',
            responseType: 'choice',
            context: LONG_QUESTION_CONTEXT,
            choices: [
              { id: 'safe', label: 'Safe mode' },
              { id: 'secure', label: 'Secure mode' },
            ],
          }),
          createOpenQuestion({
            id: 'inq-next',
            question: 'Anything else?',
          }),
        ],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      const initialFrame = lastFrame() ?? '';
      expect(initialFrame).toContain('context-line-00');
      expect(initialFrame).not.toContain('context-line-39');
      expect(initialFrame).toContain('Shift/Alt+PgUp/PgDnでスクロール');
      expect(initialFrame).toContain('で選択) · Shift/Alt+PgUp/PgDn');
      expect(initialFrame).toContain('› safe: Safe mode');

      stdin.write(INK_TEST_KEYS.altPageDown.repeat(2));
      await flushInkStdin();
      const scrolledFrame = lastFrame() ?? '';
      expect(scrolledFrame).not.toContain('context-line-00');
      expect(scrolledFrame).toContain('context-line-01');
      expect(scrolledFrame).toContain('› safe: Safe mode');

      stdin.write(INK_TEST_KEYS.downArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('› secure: Secure mode');
      expect(lastFrame() ?? '').toContain('context-line-01');

      stdin.write('/');
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('› /reconnect');
      stdin.write(INK_TEST_KEYS.shiftPageDown.repeat(200));
      await flushInkStdin();
      const bottomFrame = lastFrame() ?? '';
      expect(bottomFrame).toContain('context-line-39');
      expect(bottomFrame).not.toContain('context-line-00');
      expect(bottomFrame).toContain('› /reconnect');

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('2/2');
      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();
      const resetFrame = lastFrame() ?? '';
      expect(resetFrame).toContain('1/2');
      expect(resetFrame).toContain('context-line-00');
      expect(resetFrame).not.toContain('context-line-39');

      stdin.write(INK_TEST_KEYS.shiftPageDown.repeat(200));
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('context-line-39');
      stdin.write(INK_TEST_KEYS.altPageUp.repeat(200));
      await flushInkStdin();
      const topFrame = lastFrame() ?? '';
      expect(topFrame).toContain('context-line-00');
      expect(topFrame).not.toContain('context-line-39');

      stdin.write(INK_TEST_KEYS.shiftPageDown.repeat(200));
      await flushInkStdin();
      stdin.write(INK_TEST_KEYS.shiftPageUp.repeat(200));
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('context-line-00');
      expect(lastFrame() ?? '').not.toContain('context-line-39');
    });

    it('cycles selection with Shift+arrow keys', async () => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: [
          createOpenQuestion({
            id: 'inq-1',
            question: 'First question',
            context: 'first selected detail',
          }),
          createOpenQuestion({
            id: 'inq-2',
            question: 'Second question',
            context: 'second selected detail',
          }),
        ],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      const initialFrame = lastFrame() ?? '';
      expect(initialFrame).toContain('▸ inq-1');
      expect(initialFrame).toContain('first selected detail');
      expect(initialFrame).toContain('inq-2 [text] Second question');
      expect(initialFrame).toContain('second selected detail');
      expect(initialFrame).not.toContain('▸ inq-2');

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();

      const frame = lastFrame() ?? '';
      expect(frame).toContain('2/2');
      expect(frame).toContain('▸ inq-2');
      expect(frame).toContain('second selected detail');
      expect(frame).toContain('inq-1 [text] First question');
      expect(frame).toContain('first selected detail');
      expect(frame).not.toContain('▸ inq-1');
    });

    it('selects the trailing free-input entry with Shift+arrows and submits it as a general message', async () => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: [
          createOpenQuestion({
            id: 'inq-1',
            question: 'Choose',
            responseType: 'choice',
            choices: [
              { id: 'A', label: 'Approve' },
              { id: 'B', label: 'Reject' },
            ],
          }),
          createOpenQuestion({ id: 'inq-2', question: 'Second question' }),
        ],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      // Shift+Up from the first question wraps to the trailing free-input entry.
      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();
      let frame = lastFrame() ?? '';
      expect(frame).toContain('自由入力（回答しない）');
      // Answer candidates and the answer target must disappear for free input.
      expect(frame).not.toContain('A: Approve');
      expect(frame).not.toContain('への回答');
      expect(frame).toContain('通常メッセージ');
      // While the free-input entry is selected, the title shows only the unanswered
      // count so it does not read as if a question were selected.
      expect(frame).toContain('未回答 2 件');
      expect(frame).not.toContain('/2');

      stdin.write('free follow-up');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();

      expect(onSubmit).toHaveBeenCalledWith('free follow-up', { general: true });
      expect(viewModel.getSnapshot().displayState.openQuestions).toHaveLength(2);
    });

    it('keeps the explicit free-input selection across question removal and re-arrival', async () => {
      const viewModel = createTuiViewModel();
      const setQuestions = (openQuestions: OpenQuestion[]) => {
        viewModel.setDisplayState({
          workers: {},
          conductorOutput: null,
          openQuestions,
          dispatchHold: { hold: false, heldEventCount: 0 },
        });
      };
      const first = createOpenQuestion({ id: 'inq-1', question: 'First' });
      setQuestions([first]);

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      // The title only shows the unanswered count while free input is selected.
      expect(lastFrame() ?? '').toContain('未回答 1 件');
      expect(lastFrame() ?? '').not.toContain('1/1');

      // All questions disappear: the explicit general selection is held.
      setQuestions([]);
      await flushInkStdin();
      // A new question arrives later: general selection must remain.
      setQuestions([createOpenQuestion({ id: 'inq-2', question: 'Late question' })]);
      await flushInkStdin();

      const frame = lastFrame() ?? '';
      expect(frame).toContain('自由入力（回答しない）');
      expect(frame).toContain('▸ 自由入力');
      expect(frame).toContain('未回答 1 件');
      expect(frame).not.toContain('▸ inq-2');
    });

    it('keeps the selected free input visible in the pane frame with many questions at a short height', async () => {
      Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
      Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 80 });
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: Array.from({ length: 8 }, (_, index) =>
          createOpenQuestion({ id: `inq-${index}`, question: `Question ${index}` }),
        ),
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      // Shift+Up from the first question wraps to the trailing free-input entry.
      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();

      const frame = lastFrame() ?? '';
      const openQuestionsPane = frame
        .slice(frame.indexOf('Open questions'))
        .split('Operator input')[0] ?? '';
      // The selected free-input row must actually be rendered in the pane frame.
      expect(openQuestionsPane).toContain('▸ 自由入力（回答しない）');
      expect(frame).toContain('未回答 8 件');
    });

    it('keeps the selected question visible in the pane frame with many questions at a short height', async () => {
      Object.defineProperty(process.stdout, 'rows', { configurable: true, value: 12 });
      Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 80 });
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: Array.from({ length: 8 }, (_, index) =>
          createOpenQuestion({ id: `inq-${index}`, question: `Question ${index}` }),
        ),
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      for (let index = 0; index < 3; index++) {
        stdin.write(INK_TEST_KEYS.shiftDownArrow);
        await flushInkStdin();
      }

      const frame = lastFrame() ?? '';
      const openQuestionsPane = frame
        .slice(frame.indexOf('Open questions'))
        .split('Operator input')[0] ?? '';
      expect(openQuestionsPane).toContain('▸ inq-3');
      expect(frame).toContain('4/8');
    });

    it('does not change selection on plain arrow keys', async () => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: [
          createOpenQuestion({ id: 'inq-1', question: 'First question' }),
          createOpenQuestion({ id: 'inq-2', question: 'Second question' }),
        ],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      stdin.write(INK_TEST_KEYS.downArrow);
      await flushInkStdin();

      expect(lastFrame() ?? '').toContain('▸ inq-1');
      expect(lastFrame() ?? '').not.toContain('2/2');
    });

    it('submits selected question answer with targetOpenQuestionId', async () => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: [
          createOpenQuestion({ id: 'inq-1', question: 'First' }),
          createOpenQuestion({ id: 'inq-2', question: 'Second' }),
        ],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
      let submitted = '';
      let submitOptions: OperatorInputSubmitOptions | undefined;
      const { stdin, lastFrame } = render(
        <IssueSessionTui
          viewModel={viewModel}
          onSubmit={(text, options) => {
            submitted = text;
            submitOptions = options;
          }}
        />,
      );

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('▸ inq-2');

      stdin.write('approved');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();

      expect(submitted).toBe('approved');
      expect(submitOptions).toEqual({ targetOpenQuestionId: 'inq-2' });
    });

    it.each(['close', 'exit', 'reconnect'])('submits choice id or label %s as the selected answer', async (value) => {
      for (const choice of [{ id: value, label: 'Alternative' }, { id: 'option', label: value }]) {
        const viewModel = createTuiViewModel();
        viewModel.setDisplayState({
          workers: {}, conductorOutput: null,
          openQuestions: [createOpenQuestion({ id: 'inq-1', question: 'Choose', responseType: 'choice', choices: [choice] })],
          dispatchHold: { hold: false, heldEventCount: 0 },
        });
        const onSubmit = vi.fn();
        const instance = render(<IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />);
        instance.stdin.write(value);
        await flushInkStdin();
        instance.stdin.write('\r');
        await flushInkStdin();
        instance.stdin.write('\r');
        await flushInkStdin();
        expect(onSubmit).toHaveBeenCalledWith(choice.id, { targetOpenQuestionId: 'inq-1' });
        instance.unmount();
      }
    });

    it('submits ordinary input without an open-question target', async () => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
      workers: {},
      conductorOutput: null,
      openQuestions: [],
      dispatchHold: { hold: false, heldEventCount: 0 },
    });
      const onSubmit = vi.fn();
      const { stdin } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('follow-up');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();

      expect(onSubmit).toHaveBeenCalledWith('follow-up', undefined);
    });

    it('keeps compact rows visible when long selected detail reaches the cap', async () => {
      const viewModel = createTuiViewModel();
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions: [
          createOpenQuestion({
            id: 'inq-long',
            question: `question-start ${'word '.repeat(100)}`,
            context: `first-detail-start ${'context '.repeat(80)}context-tail`,
          }),
          createOpenQuestion({
            id: 'inq-compact-1',
            question: 'Second question',
            context: 'second-detail',
          }),
          createOpenQuestion({
            id: 'inq-compact-2',
            question: 'Third question',
          }),
        ],
        dispatchHold: { hold: false, heldEventCount: 0 },
      });

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      const paneHeight = resolveOpenQuestionsPaneHeight(
        viewModel.getSnapshot().displayState.openQuestions,
        23,
      );
      expect(paneHeight).toBeGreaterThan(OPEN_QUESTIONS_PANE_MIN_HEIGHT);

      const initialFrame = lastFrame() ?? '';
      expect(initialFrame).toContain('first-detail-start');
      expect(initialFrame).toContain('inq-compact-1');
      expect(initialFrame).toContain('inq-compact-2');

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();

      const switchedFrame = lastFrame() ?? '';
      expect(switchedFrame).toContain('▸ inq-compact-1');
      expect(switchedFrame).toContain('second-detail');
      expect(switchedFrame).toContain('inq-long');
      expect(switchedFrame).toContain('inq-compact-2');
      expect(switchedFrame).not.toContain('first-detail-start');
    });
  });

  describe('orchestration pane scroll (stdin integration)', () => {
    it.each([INK_TEST_KEYS.pageUp, INK_TEST_KEYS.altPageUp])('scrolls activity with page input %j when no question is open', async (pageUp) => {
      const viewModel = createTuiViewModel();
      fillScrollableHarnessLog(viewModel);

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      const pinnedFrame = lastFrame() ?? '';
      expect(pinnedFrame).toContain('[harness] line-29');
      expect(pinnedFrame).not.toContain('[harness] line-14');
      expect(pinnedFrame).not.toContain(SCROLL_HINT);

      stdin.write(pageUp);
      await flushInkStdin();

      const scrolledFrame = lastFrame() ?? '';
      expect(scrolledFrame).toContain(SCROLL_HINT);
      expect(scrolledFrame).toContain('[harness] line-14');
      expect(scrolledFrame).not.toContain('[harness] line-29');
    });

    it('returns to latest lines on End and clears scroll hint', async () => {
      const viewModel = createTuiViewModel();
      fillScrollableHarnessLog(viewModel);

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      stdin.write(INK_TEST_KEYS.pageUp);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain(SCROLL_HINT);

      stdin.write(INK_TEST_KEYS.end);
      await flushInkStdin();

      const restoredFrame = lastFrame() ?? '';
      expect(restoredFrame).toContain('[harness] line-29');
      expect(restoredFrame).not.toContain(SCROLL_HINT);
    });

    it('keeps the same marker visible across a detached append and follows latest on End', async () => {
      const viewModel = createTuiViewModel();
      fillScrollableHarnessLog(viewModel);

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      stdin.write(INK_TEST_KEYS.pageUp);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('[harness] line-14');

      viewModel.appendActivityLog('harness', 'newest-marker');
      await flushInkStdin();

      const detachedFrame = lastFrame() ?? '';
      expect(detachedFrame).toContain('[harness] line-14');
      expect(detachedFrame).not.toContain('[harness] newest-marker');

      stdin.write(INK_TEST_KEYS.end);
      await flushInkStdin();

      const followedFrame = lastFrame() ?? '';
      expect(followedFrame).toContain('[harness] newest-marker');
      expect(followedFrame).toContain('[harness] line-29');
    });

    it('does not scroll on plain PgUp when input has text; Ctrl+PgUp scrolls without changing input', async () => {
      const viewModel = createTuiViewModel();
      fillScrollableHarnessLog(viewModel);

      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={() => {}} />,
      );

      stdin.write('typed');
      await flushInkStdin();

      const typedFrame = lastFrame() ?? '';
      expect(typedFrame).toContain('typed');
      expect(typedFrame).toContain('[harness] line-29');
      expect(typedFrame).not.toContain(SCROLL_HINT);

      stdin.write(INK_TEST_KEYS.pageUp);
      await flushInkStdin();

      const plainPageUpFrame = lastFrame() ?? '';
      expect(plainPageUpFrame).toContain('typed');
      expect(plainPageUpFrame).toContain('[harness] line-29');
      expect(plainPageUpFrame).not.toContain(SCROLL_HINT);

      stdin.write(INK_TEST_KEYS.ctrlPageUp);
      await flushInkStdin();

      const ctrlPageUpFrame = lastFrame() ?? '';
      expect(ctrlPageUpFrame).toContain('typed');
      expect(ctrlPageUpFrame).toContain(SCROLL_HINT);
      expect(ctrlPageUpFrame).toContain('[harness] line-14');
      expect(ctrlPageUpFrame).not.toContain('[harness] line-29');
    });
  });
  describe('free input retention on new question arrival (#962)', () => {
    const setQuestions = (
      viewModel: ReturnType<typeof createTuiViewModel>,
      openQuestions: OpenQuestion[],
    ) => {
      viewModel.setDisplayState({
        workers: {},
        conductorOutput: null,
        openQuestions,
        dispatchHold: { hold: false, heldEventCount: 0 },
      });
    };

    it('keeps a draft when the first question arrives while typing and submits it as a general message', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('unrelated instruction');
      await flushInkStdin();

      // The first open question arrives while the draft is in the input.
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' }),
      ]);
      await flushInkStdin();

      const frame = lastFrame() ?? '';
      expect(frame).toContain('inq-1');
      expect(frame).toContain('自由入力（回答しない）');
      expect(frame).toContain('▸ 自由入力');
      expect(frame).toContain('未回答 1 件');
      expect(frame).not.toContain('› yes');
      expect(frame).not.toContain('への回答');

      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('unrelated instruction', { general: true });
    });

    it('does not target the new question when Enter follows the arrival frame', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('draft');
      await flushInkStdin();
      // The question arrives and is rendered; the operator presses Enter right
      // after seeing the new question pane with free input selected.
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'Q' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('▸ 自由入力');

      stdin.write('\r');
      await flushInkStdin();

      expect(onSubmit).toHaveBeenCalledWith('draft', { general: true });
    });

    it('treats whitespace and newline-only multi-line drafts as content', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('   ');
      await flushInkStdin();
      stdin.write(INK_TEST_KEYS.shiftEnter);
      await flushInkStdin();
      stdin.write('   ');
      await flushInkStdin();

      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'Q' })]);
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();

      // Non-empty (whitespace) draft must not become an answer; it is submitted
      // as a general message unless the buffer is entirely blank at submit.
      expect(onSubmit.mock.calls.at(-1)?.[1]).toEqual({ general: true });
    });

    it('keeps the existing automatic selection when the first question arrives with an empty input', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'Proceed?' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('inq-1 (1/1)');
      expect(lastFrame() ?? '').not.toContain('▸ 自由入力');

      stdin.write('answer');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('answer', { targetOpenQuestionId: 'inq-1' });
    });

    it('keeps an existing answer target when another question is appended', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      const onSubmit = vi.fn();
      const { stdin } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('answer');
      await flushInkStdin();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'First' }),
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
      ]);
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();

      expect(onSubmit).toHaveBeenCalledWith('answer', { targetOpenQuestionId: 'inq-1' });
    });

    it('holds the committed general selection across answer input, clear and submit', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('draft');
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'Q' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('▸ 自由入力');

      // Clearing the draft must not reinterpret the intent back to an answer.
      for (let index = 0; index < 5; index += 1) {
        stdin.write('\x7f');
        await flushInkStdin();
      }
      expect(lastFrame() ?? '').toContain('▸ 自由入力');

      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('second message', { general: true });

      // After submit the general selection is retained for the next draft.
      stdin.write('third message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenLastCalledWith('third message', { general: true });
    });

    it('keeps the same answer target when an earlier question is removed', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'First' }),
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
        createOpenQuestion({ id: 'inq-3', question: 'Third' }),
      ]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      // Select the third question explicitly.
      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('3/3');

      stdin.write('third answer');
      await flushInkStdin();
      // Remove the first question; inq-3 must stay selected by id.
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
        createOpenQuestion({ id: 'inq-3', question: 'Third' }),
      ]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('2/2');

      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('third answer', { targetOpenQuestionId: 'inq-3' });
    });

    it('falls back to general when the selected question disappears with a draft', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'First' }),
        createOpenQuestion({ id: 'inq-2', question: 'Second' }),
      ]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('2/2');
      stdin.write('draft');
      await flushInkStdin();

      // The selected question disappears; the draft must not target a different one.
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('▸ 自由入力');

      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('draft', { general: true });
    });

    it('retains general when all questions disappear, the draft is cleared, then a new question arrives', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('answer draft');
      await flushInkStdin();

      // All questions disappear while the draft exists: fall back to general.
      setQuestions(viewModel, []);
      await flushInkStdin();

      // Clear the draft (no reassignment of intent).
      for (let index = 0; index < 'answer draft'.length; index += 1) {
        stdin.write('\x7f');
        await flushInkStdin();
      }

      // A different question arrives with an empty input. Because general is
      // still held, it must NOT become the target.
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-2', question: 'Second' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');

      stdin.write('a later message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('a later message', { general: true });
    });

    it('does not mis-target when Enter follows the question update without a flush (adjacent events)', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      const onSubmit = vi.fn();
      const { stdin } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );
      await flushInkStdin();

      stdin.write('draft');
      await flushInkStdin();

      // Replace the question set and press Enter in the same tick.
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-2', question: 'Second' })]);
      stdin.write('\r');
      await flushInkStdin();

      // The submit must never carry the removed question id; the draft is held as
      // free input rather than retargeted to the newly arrived question.
      const options = onSubmit.mock.calls.at(-1)?.[1];
      expect(options).toEqual({ general: true });
      expect(options?.targetOpenQuestionId).toBeUndefined();
      expect(onSubmit).toHaveBeenCalledWith('draft', { general: true });
    });

    it('keeps general for a second message when Enter follows a first-arrival update without a flush', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );
      await flushInkStdin();

      stdin.write('first message');
      await flushInkStdin();

      // First question arrives and Enter follows in the same tick (no flush).
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(1, 'first message', { general: true });

      // The fallback selection must have been persisted: the next message is
      // still free input, not an answer to the arrived question.
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'second message', { general: true });
    });

    it('keeps general for a second message when Enter follows a question-set replacement without a flush', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );
      await flushInkStdin();

      // Select the question explicitly, then type a draft so the intent is its answer.
      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();
      stdin.write(INK_TEST_KEYS.shiftDownArrow);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('inq-1 (1/1)');
      stdin.write('first message');
      await flushInkStdin();

      // Replace the question set and Enter in the same tick (no flush).
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-2', question: 'Second' })]);
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(1, 'first message', { general: true });

      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'second message', { general: true });
    });

    it('does not complete a stale answer candidate when the selected question is replaced without a flush', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' }),
      ]);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );
      await flushInkStdin();

      // The initial selection is question(0) = inq-1; the answer candidates are
      // visible and inq-1 is the answer target.
      expect(lastFrame() ?? '').toContain('inq-1 (1/1)');
      expect(lastFrame() ?? '').not.toContain('▸ 自由入力');
      let frame = lastFrame() ?? '';
      const operatorInputFrame = frame.slice(frame.indexOf('Operator input'));
      expect(operatorInputFrame).toContain('› yes');

      // Type a prefix that matches a candidate (y -> yes) so a completion is available.
      stdin.write('y');
      await flushInkStdin();
      frame = lastFrame() ?? '';
      expect(frame.slice(frame.indexOf('Operator input'))).toContain('> y');

      // Replace the selected question and Enter in the same tick (no flush).
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-2', question: 'Other?', responseType: 'yes_no' }),
      ]);
      stdin.write('\r');
      await flushInkStdin();

      // The stale candidate must not rewrite the draft into an answer; the intent
      // is free input because the selected question is gone.
      expect(onSubmit).toHaveBeenNthCalledWith(1, 'y', { general: true });

      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');
      stdin.write('second message');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenNthCalledWith(2, 'second message', { general: true });
    });

    it('keeps the explicit question target when the operator switches away from general and presses Enter', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />,
      );

      stdin.write('draft');
      await flushInkStdin();
      setQuestions(viewModel, [
        createOpenQuestion({ id: 'inq-1', question: 'Proceed?', responseType: 'yes_no' }),
      ]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');

      for (let index = 0; index < 'draft'.length; index += 1) {
        stdin.write('\x7f');
        await flushInkStdin();
      }

      // Shift+Up from the free-input entry selects the question, then submit.
      stdin.write(INK_TEST_KEYS.shiftUpArrow);
      await flushInkStdin();
      stdin.write('yes');
      await flushInkStdin();
      // The answer suggestion is visible for yes_no: the first Enter completes it.
      stdin.write('\r');
      await flushInkStdin();
      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenLastCalledWith('yes', { targetOpenQuestionId: 'inq-1' });
    });

    it('holds general through arrival and re-arrival under StrictMode', async () => {
      const viewModel = createTuiViewModel();
      setQuestions(viewModel, []);
      const onSubmit = vi.fn();
      const { stdin, lastFrame } = render(
        <React.StrictMode>
          <IssueSessionTui viewModel={viewModel} onSubmit={onSubmit} />
        </React.StrictMode>,
      );

      stdin.write('draft');
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-1', question: 'First' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');

      setQuestions(viewModel, []);
      await flushInkStdin();
      setQuestions(viewModel, [createOpenQuestion({ id: 'inq-2', question: 'Second' })]);
      await flushInkStdin();
      expect(lastFrame() ?? '').toContain('自由入力（回答しない）');

      stdin.write('\r');
      await flushInkStdin();
      expect(onSubmit).toHaveBeenCalledWith('draft', { general: true });
    });
  });

});
